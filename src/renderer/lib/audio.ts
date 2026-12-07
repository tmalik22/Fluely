// Audio capture + VAD, renderer side. Two roles captured independently:
//   me   = microphone (getUserMedia)
//   them = system / call audio (getDisplayMedia -> main grants loopback)
// Each stream runs through Silero VAD (@ricky0123/vad-web, Web Worklet + ONNX wasm, all
// served same-origin). On speech end the 16 kHz segment is WAV-encoded and sent to main,
// which transcribes it with the configured STT provider. The API key stays in main.
//
// Pausing a VAD is how we cut a segment early (20 s cap, echo guard, end of session).
// Two library defaults make that lossy, so both are overridden below:
//   - submitUserSpeechOnPause (default false) throws away the speech buffered so far;
//     we set it true so a pause *submits* the segment instead.
//   - pauseStream/resumeStream (default) stop the tracks and re-open the *microphone*
//     on resume, which would silently turn the "them" role into a second mic. We keep
//     the original stream alive and hand it back on resume.
import { MicVAD, utils } from "@ricky0123/vad-web";
import { RendererToMain } from "../../shared/ipc.js";
import type { CaptureRoleStatus, CaptureStatus } from "../../shared/state.js";
import { bridge } from "./bridge.js";
import { patchState } from "./sharedState.js";

type Role = "me" | "them";

// Tuned numbers: change them with care. Silero via vad-web uses ms options directly.
const PRE_SPEECH_PAD_MS = 300;
const REDEMPTION_MS = 300;
const FORCE_END_MS = 20_000; // hard cap on a single speech segment
// Echo guard: when the other side starts talking, the mic segment in progress is
// flushed. If "me" only started this close before "them", it is almost certainly their
// voice bleeding into the mic, so it is dropped rather than transcribed as you.
const ECHO_LEAD_MS = 500;

async function micStream(): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
}

// Electron's display-media handler returns a screen source with loopback audio.
// Electron needs a video track requested to deliver loopback audio; we stop it below.
// Loose constraints — exact 1x1 dims are rejected as "Invalid capture constraints".
function requestDisplayMedia(): Promise<MediaStream> {
  return navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
}

// getDisplayMedia requires a user gesture (transient activation) in this window. A
// session usually starts from the pill (another window) or a global shortcut, so there
// is none here. When the direct call is refused for that reason, main re-runs the
// request through webContents.executeJavaScript(…, userGesture=true), which calls this.
let gestureStream: MediaStream | null = null;
declare global {
  interface Window {
    __fluelyAcquireSystemAudio?: () => Promise<string | null>;
  }
}
window.__fluelyAcquireSystemAudio = async () => {
  try {
    gestureStream = await requestDisplayMedia();
    return null;
  } catch (e) {
    return describeError(e);
  }
};

function needsGesture(e: unknown): boolean {
  const err = e as { name?: string; message?: string };
  return err?.name === "InvalidStateError" || /gesture|activation/i.test(err?.message ?? "");
}

function describeError(e: unknown): string {
  const err = e as { name?: string; message?: string };
  return `${err?.name ?? "Error"}: ${err?.message ?? String(e)}`;
}

/** Turn a capture error into something a user can act on. */
function explain(role: Role, e: unknown): string {
  const err = e as { name?: string; message?: string };
  if (role === "me" && err?.name === "NotAllowedError") {
    return "Microphone access is off for Fluely. Turn it on in System Settings → Privacy & Security → Microphone.";
  }
  // Without Screen Recording permission main's source lookup fails, and Chromium reports
  // that as "AbortError: Invalid capture constraints" rather than a permission error.
  if (role === "them" && ["NotAllowedError", "NotFoundError", "AbortError"].includes(err?.name ?? "")) {
    return (
      "macOS isn't letting Fluely record call audio. Turn on Fluely in System Settings → Privacy & Security → " +
      "Screen & System Audio Recording, then quit and reopen Fluely. (Rebuilding the unsigned app resets this.)"
    );
  }
  return err?.message || describeError(e);
}

async function systemStream(): Promise<MediaStream> {
  let stream: MediaStream;
  try {
    stream = await requestDisplayMedia();
  } catch (e) {
    if (!needsGesture(e)) throw e;
    console.log("[audio] getDisplayMedia needs a gesture; retrying through main");
    gestureStream = null;
    const failure = await bridge.invoke<string | null>(RendererToMain.acquireSystemAudio);
    if (failure || !gestureStream) throw new Error(failure ?? "System audio request failed");
    stream = gestureStream;
    gestureStream = null;
  }
  for (const track of stream.getVideoTracks()) track.stop(); // we only want the audio
  if (stream.getAudioTracks().length === 0) {
    throw new Error("The system didn't provide call audio (no audio track). Check Screen & System Audio Recording permission.");
  }
  return stream;
}

const HEARD_THRESHOLD = 1e-4; // any real sound; digital silence is exactly 0

/** Calls onHeard once the stream carries any non-silent sample. */
function watchForAudio(stream: MediaStream, onHeard: () => void): () => void {
  const ctx = new AudioContext();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  ctx.createMediaStreamSource(stream).connect(analyser);
  const buf = new Float32Array(analyser.fftSize);
  void ctx.resume();
  const timer = window.setInterval(() => {
    analyser.getFloatTimeDomainData(buf);
    for (const v of buf) {
      if (Math.abs(v) > HEARD_THRESHOLD) {
        stop();
        onHeard();
        return;
      }
    }
  }, 250);
  const stop = () => {
    window.clearInterval(timer);
    void ctx.close().catch(() => {});
  };
  return stop;
}

export class AudioCapture {
  private vads: Partial<Record<Role, MicVAD>> = {};
  private streams: Partial<Record<Role, MediaStream>> = {};
  private forceEndTimers: Partial<Record<Role, number>> = {};
  private speechStartedAt: Partial<Record<Role, number>> = {};
  // Pause/start on one VAD are serialized so overlapping triggers can't interleave.
  private ops: Record<Role, Promise<void>> = { me: Promise.resolve(), them: Promise.resolve() };
  private themActive = false;
  private guardFlushing = false; // "me" is being flushed because "them" started
  private running = false;
  private status: CaptureStatus = {
    me: { state: "off", heardAudio: false },
    them: { state: "off", heardAudio: false },
  };
  private stopWatchers: (() => void)[] = [];

  constructor(
    private readonly startedAtMs: number,
    private readonly echoGuard: boolean,
  ) {}

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    console.log("[audio] starting capture…");
    // Each role is independent: one failing (e.g. no system-audio permission) leaves the
    // other running, and the failure is reported to state for the pill/chat to show.
    for (const [role, getStream] of [["me", micStream], ["them", systemStream]] as const) {
      this.setStatus(role, { state: "starting", heardAudio: false });
      try {
        await this.startRole(role, getStream);
        if (!this.running) return;
        console.log(`[audio] ${role} capture ready`);
        this.setStatus(role, { state: "live", heardAudio: false });
        const stream = this.streams[role];
        if (stream) this.stopWatchers.push(watchForAudio(stream, () => this.setStatus(role, { ...this.status[role], heardAudio: true })));
      } catch (e) {
        console.warn(`[audio] ${role} capture FAILED:`, describeError(e));
        this.setStatus(role, { state: "failed", detail: explain(role, e), heardAudio: false });
      }
    }
  }

  private setStatus(role: Role, next: CaptureRoleStatus): void {
    this.status = { ...this.status, [role]: next };
    void patchState({ captureStatus: this.status });
  }

  private async startRole(role: Role, getStream: () => Promise<MediaStream>): Promise<void> {
    const vad = await MicVAD.new({
      model: "v5",
      baseAssetPath: "/vad/",
      onnxWASMBasePath: "/ort/",
      // Single-threaded ORT avoids spawning pthread workers (simpler, CSP-friendly).
      ortConfig: (ort) => {
        ort.env.wasm.numThreads = 1;
      },
      preSpeechPadMs: PRE_SPEECH_PAD_MS,
      redemptionMs: REDEMPTION_MS,
      submitUserSpeechOnPause: true,
      startOnLoad: false,
      getStream: async () => {
        const s = await getStream();
        this.streams[role] = s;
        return s;
      },
      pauseStream: async () => {}, // keep the tracks running while paused
      resumeStream: async (s) => s, // …and reuse the same stream on resume
      onSpeechStart: () => this.onSpeechStart(role),
      onSpeechEnd: (audio) => this.onSpeechEnd(role, audio),
      onVADMisfire: () => this.onSpeechEnd(role, null),
    });
    this.vads[role] = vad;
    await vad.start();
  }

  private queue(role: Role, fn: (vad: MicVAD) => Promise<void>): Promise<void> {
    const next = this.ops[role].then(async () => {
      const vad = this.vads[role];
      if (vad) await fn(vad);
    });
    this.ops[role] = next.catch((e) => console.warn(`[audio] ${role} vad op failed:`, e));
    return this.ops[role];
  }

  private onSpeechStart(role: Role): void {
    this.speechStartedAt[role] = Date.now();
    patchState(role === "me" ? { meHasVoiceActivity: true } : { themHasVoiceActivity: true });
    this.armForceEnd(role);
    if (role === "them" && this.echoGuard) {
      this.themActive = true;
      // Echo guard: stop listening to the mic while the other side talks so their
      // voice bleeding into it isn't transcribed as yours. Pausing flushes whatever you
      // were saying up to now (see onSpeechEnd for the bleed check).
      void this.queue("me", async (vad) => {
        this.guardFlushing = true;
        try {
          await vad.pause();
        } finally {
          this.guardFlushing = false;
        }
      });
    }
  }

  private onSpeechEnd(role: Role, audio: Float32Array | null): void {
    this.clearForceEnd(role);
    const startedAt = this.speechStartedAt[role];
    this.speechStartedAt[role] = undefined;
    patchState(role === "me" ? { meHasVoiceActivity: false } : { themHasVoiceActivity: false });

    if (role === "them" && this.themActive) {
      this.themActive = false;
      if (this.running) void this.queue("me", (vad) => vad.start()); // resume mic detection
    }
    if (!audio || audio.length === 0) return;

    if (role === "me" && this.guardFlushing) {
      const themStartedAt = this.speechStartedAt.them ?? Date.now();
      if (startedAt === undefined || themStartedAt - startedAt < ECHO_LEAD_MS) return; // likely bleed
    }
    this.sendSegment(role, audio);
  }

  private sendSegment(role: Role, audio: Float32Array): void {
    const wav = utils.encodeWAV(audio, 1, 16000, 1, 16);
    const wavBase64 = utils.arrayBufferToBase64(wav);
    console.log(`[audio] ${role} segment -> transcribe (${audio.length} samples)`);
    bridge.send(RendererToMain.transcribeSegment, {
      role,
      wavBase64,
      relativeMs: Math.max(0, Date.now() - this.startedAtMs - Math.round((audio.length / 16000) * 1000)),
    });
  }

  private armForceEnd(role: Role): void {
    this.clearForceEnd(role);
    this.forceEndTimers[role] = window.setTimeout(() => {
      // A segment running past the cap is cut: pausing submits what we have so far,
      // then detection resumes on the same stream and picks up the rest.
      void this.queue(role, async (vad) => {
        await vad.pause();
        if (this.running && !(role === "me" && this.themActive)) await vad.start();
      });
    }, FORCE_END_MS);
  }

  private clearForceEnd(role: Role): void {
    const t = this.forceEndTimers[role];
    if (t) window.clearTimeout(t);
    this.forceEndTimers[role] = undefined;
  }

  /**
   * End of session: stop detection and submit any speech still in progress, so the
   * last thing said makes it into the transcript. Segments are sent before this resolves.
   */
  async flush(): Promise<void> {
    this.running = false;
    this.themActive = false;
    await Promise.all(
      (["me", "them"] as Role[]).map((role) => {
        this.clearForceEnd(role);
        return this.queue(role, (vad) => vad.pause());
      }),
    );
  }

  async destroy(): Promise<void> {
    this.running = false;
    for (const stop of this.stopWatchers) stop();
    this.stopWatchers = [];
    for (const role of ["me", "them"] as Role[]) {
      this.clearForceEnd(role);
      await this.ops[role];
      try {
        await this.vads[role]?.destroy();
      } catch {
        /* ignore */
      }
      for (const track of this.streams[role]?.getTracks() ?? []) track.stop();
    }
    this.vads = {};
    this.streams = {};
    patchState({ meHasVoiceActivity: false, themHasVoiceActivity: false });
  }
}
