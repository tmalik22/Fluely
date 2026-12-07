// `npm run selftest:audio` — does Fluely hear the other side of a call on this Mac?
// Plays a spoken clip through the speakers (that's "the call") and checks each step:
// permissions → system-audio stream → it carries sound → a live session turns it into a
// "them" transcript line via the real capture code and the configured STT endpoint.
// Needs: speakers not muted, and a transcription endpoint (default: `npm run whisper`).
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { app, systemPreferences } from "electron";
import { appReady } from "../shared/state.js";
import type { SessionManager } from "./session.js";
import type { SharedStateStore } from "./store.js";
import type { WindowManager } from "./windows.js";

type Ctx = { store: SharedStateStore; wm: WindowManager; sessions: SessionManager };

const run = promisify(execFile);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: { name: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail?: string): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
function info(msg: string): void {
  console.log(`INFO  ${msg}`);
}
async function waitFor(pred: () => boolean, timeoutMs: number): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (pred()) return true;
    await sleep(100);
  }
  return pred();
}

const PHRASE = "The quarterly numbers look strong. Let's review the hiring plan next week.";

// Runs in the chat window: request system audio exactly like the app does, then measure
// the loudest sample over a few seconds while main plays the clip.
const PROBE = `(async () => {
  const r = {};
  try {
    const s = await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true });
    s.getVideoTracks().forEach((t) => t.stop());
    const a = s.getAudioTracks();
    r.audioTracks = a.length;
    r.label = a[0] ? a[0].label : "";
    if (a.length) {
      const ctx = new AudioContext();
      await ctx.resume();
      const an = ctx.createAnalyser();
      an.fftSize = 2048;
      ctx.createMediaStreamSource(s).connect(an);
      const buf = new Float32Array(an.fftSize);
      let peak = 0;
      const t0 = performance.now();
      while (performance.now() - t0 < 7000) {
        an.getFloatTimeDomainData(buf);
        for (const v of buf) peak = Math.max(peak, Math.abs(v));
        await new Promise((res) => setTimeout(res, 50));
      }
      r.peak = peak;
      await ctx.close();
    }
    s.getTracks().forEach((t) => t.stop());
    r.ok = true;
  } catch (e) {
    r.ok = false;
    r.error = (e && e.name ? e.name + ": " : "") + (e && e.message ? e.message : String(e));
  }
  return r;
})()`;

type Probe = { ok: boolean; error?: string; audioTracks?: number; label?: string; peak?: number };

export async function runAudioSelfTest({ store, wm, sessions }: Ctx): Promise<void> {
  const clip = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fluely-audio-")), "clip.aiff");
  const play = async (times: number) => {
    for (let i = 0; i < times; i++) await run("afplay", [clip]).catch((e) => info(`afplay failed: ${e}`));
  };

  try {
    store.patch({ finishedOnboarding: true });
    check("app windows ready", await waitFor(() => appReady(store.get()), 15_000));
    await run("say", ["-o", clip, PHRASE]);

    // 1. Permissions (informational: macOS reports some of these loosely).
    info(`macOS ${process.getSystemVersion()}, Electron ${process.versions.electron}`);
    info(`microphone permission: ${systemPreferences.getMediaAccessStatus("microphone")}`);
    info(`screen recording permission: ${systemPreferences.getMediaAccessStatus("screen")}`);

    const chat = wm.get("chat");
    if (!chat) throw new Error("chat window missing");

    // 2. The request the app makes first (no user gesture in the chat window).
    const noGesture = (await chat.webContents.executeJavaScript(PROBE.replace("7000", "1500"), false)) as Probe;
    info(`without a user gesture: ${noGesture.ok ? "stream obtained" : noGesture.error}`);

    // 3. With a gesture (the app's fallback), while the clip plays.
    const playing = play(2);
    const probe = (await chat.webContents.executeJavaScript(PROBE, true)) as Probe;
    await playing;
    check("system-audio stream obtained", probe.ok, probe.error ?? `${probe.audioTracks} audio track(s) "${probe.label}"`);
    if (probe.ok) {
      check("stream has an audio track", (probe.audioTracks ?? 0) > 0);
      check(
        "call audio carries sound while the clip plays",
        (probe.peak ?? 0) > 1e-4,
        `peak ${(probe.peak ?? 0).toFixed(5)}${(probe.peak ?? 0) === 0 ? " — pure silence: system-audio permission, or speakers muted" : ""}`,
      );
    }

    // 4. Transcription endpoint.
    const stt = store.get().providers.transcription.baseUrl;
    const sttUp = await fetch(stt.replace(/\/+$/, "") + "/models", { signal: AbortSignal.timeout(3000) })
      .then(() => true)
      .catch(() => false);
    check(`transcription endpoint reachable (${stt})`, sttUp, sttUp ? undefined : "start it with `npm run whisper`, or set another STT in the dashboard");

    // 5. Full pipeline through the real capture code: session → VAD → STT → "them" line.
    sessions.start({ language: "en" });
    const settled = await waitFor(() => {
      const st = store.get().captureStatus.them.state;
      return st === "live" || st === "failed";
    }, 20_000);
    const them = store.get().captureStatus.them;
    check("session capture of call audio is live", settled && them.state === "live", them.detail ?? them.state);
    info(`mic capture: ${store.get().captureStatus.me.state}${store.get().captureStatus.me.detail ? ` — ${store.get().captureStatus.me.detail}` : ""}`);

    if (them.state === "live" && sttUp) {
      await play(3);
      const gotLine = await waitFor(
        () => !!store.get().session?.transcript.some((t) => t.role === "them" && t.status === "ready" && t.text),
        20_000,
      );
      const lines = store.get().session?.transcript ?? [];
      const themText = lines.filter((t) => t.role === "them" && t.text).map((t) => t.text);
      check("clip transcribed as a \"them\" line", gotLine, themText.join(" | ").slice(0, 200) || "no line");
      check("call audio reached the speech detector", store.get().captureStatus.them.heardAudio);
      info(`"me" lines during the test: ${lines.filter((t) => t.role === "me").length} (speaker bleed into the mic; 0 is ideal)`);
    }
    await sessions.end();
  } catch (err) {
    check("audio self-test crashed", false, err instanceof Error ? err.stack : String(err));
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  if (failed) {
    console.log(
      "\nIf the stream or sound checks failed: System Settings → Privacy & Security → Screen & System Audio Recording,\n" +
        "turn on the app this ran as (Electron in dev; Fluely for the packaged app), quit it fully, and re-run.",
    );
  }
  const fallback = setTimeout(() => app.exit(1), 5_000);
  app.once("will-quit", (e) => {
    e.preventDefault();
    clearTimeout(fallback);
    app.exit(failed ? 1 : 0);
  });
  app.quit();
}
