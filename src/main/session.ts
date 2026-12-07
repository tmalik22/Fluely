// Local session lifecycle (no remote server): start → capture/transcribe → end → notes.
// The main process owns the session and its transcript; the renderer only feeds it audio
// segments to transcribe. Finished sessions are persisted for the dashboard, and an
// unfinished one on disk lets a crashed session be resumed.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { app } from "electron";
import type { ProvidersConfig } from "../shared/providers.js";
import { SessionRecordSchema, type SessionNotes, type SessionRecord, type SessionSummary } from "../shared/session.js";
import type { Session, TranscriptLine } from "../shared/state.js";
import { resolveChatProvider, type ChatProvider } from "./providers/index.js";
import { TranscriptionConfigError, transcribe } from "./providers/transcription.js";
import type { SharedStateStore } from "./store.js";

const MAX_IN_FLIGHT = 4; // per role
// Ending a session waits for the renderer to submit the speech still in progress, then
// for the transcriptions already in flight, so the last thing said isn't lost. Both waits
// are capped so a dead renderer or a hung STT endpoint can't block the end forever.
const FLUSH_ACK_TIMEOUT_MS = 3_000;
const DRAIN_TIMEOUT_MS = 30_000;
// A second press of Stop that lands just after the session closed must not start a new one.
const RESTART_GUARD_MS = 1_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Whisper writes these for silence, breathing or noise. Dropped only when the segment is
// short, so a real "Thank you." at the end of a longer clip is kept. Also keeps the
// 10-minute inactivity check honest (phantom lines were resetting it).
const SILENCE_HALLUCINATIONS = new Set([
  "you",
  "thank you",
  "thanks",
  "thank you for watching",
  "thanks for watching",
  "bye",
  "okay",
  "so",
  "uh",
  "um",
  "hmm",
  "",
]);
const HALLUCINATION_MAX_SEC = 2;

/** Seconds of 16-bit mono 16 kHz audio in a base64 WAV (44-byte header). */
function wavSeconds(wavBase64: string): number {
  const bytes = Math.floor((wavBase64.length * 3) / 4);
  return Math.max(0, bytes - 44) / (16_000 * 2);
}

export function isLikelyHallucination(text: string, seconds: number): boolean {
  const norm = text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/g, " ").trim();
  return seconds <= HALLUCINATION_MAX_SEC && SILENCE_HALLUCINATIONS.has(norm);
}

function sessionsDir(): string {
  const dir = path.join(app.getPath("userData"), "sessions");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
function recordPath(id: string): string {
  return path.join(sessionsDir(), `${id}.json`);
}

function writeRecord(rec: SessionRecord): void {
  const file = recordPath(rec.id);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(rec, null, 2));
  fs.renameSync(tmp, file);
}

function readRecord(id: string): SessionRecord | null {
  try {
    const parsed = SessionRecordSchema.safeParse(JSON.parse(fs.readFileSync(recordPath(id), "utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class SessionManager {
  private inFlight: Record<"me" | "them", number> = { me: 0, them: 0 };
  private persistTimer: NodeJS.Timeout | null = null;
  private ending: Promise<void> | null = null;
  private flushAck: (() => void) | null = null;
  private regenerating = new Set<string>();
  private endedAtMs = 0;
  // The live session's original start (a resumed session keeps it) and how far its
  // timeline already ran, so lines recorded after a resume don't restart at 00:00.
  private createdAt = "";
  private timeOffsetMs = 0;

  constructor(
    private readonly store: SharedStateStore,
    /** Ask the capturing renderer to submit in-progress speech (it acks via audioFlushed). */
    private readonly requestAudioFlush: (() => void) | null = null,
  ) {}

  /**
   * Whether a start request from the UI should be honoured. Not while a session is being
   * closed, nor right after: Stop pressed twice would otherwise end one session and start
   * the next.
   */
  canStart(): boolean {
    return !this.ending && Date.now() - this.endedAtMs >= RESTART_GUARD_MS;
  }

  /** Begin a new session. Returns the live session object now in shared state. */
  start(opts: { language?: string } = {}): Session {
    const now = new Date().toISOString();
    const id = randomUUID();
    const session: Session = {
      id,
      agentName: `local-${id.slice(0, 8)}`,
      audioInputLanguage: opts.language ?? this.store.get().providers.transcription.language ?? "",
      transcript: [],
      createdOrResumedAt: now,
      isResumed: false,
    };
    this.inFlight = { me: 0, them: 0 };
    this.createdAt = now;
    this.timeOffsetMs = 0;
    // Starting fresh while an unfinished one is still offered: close that one out.
    this.finishPendingRecovery();
    this.store.patch({ session, lastSessionId: id });
    this.persistLive("ongoing");
    return session;
  }

  /**
   * At launch: a session still marked "ongoing" on disk was cut off by a crash or quit.
   * The most recent one (lastSessionId) is offered for resume; older ones are closed and
   * get notes, so nothing stays "ongoing" forever. One left "analyzing" was cut off
   * while its notes were being written, so they're written again.
   */
  recoverOnBoot(): void {
    const lastId = this.store.get().lastSessionId;
    for (const summary of this.list()) {
      if (summary.status === "finished") continue;
      const rec = readRecord(summary.id);
      if (!rec) continue;
      if (rec.status === "ongoing" && rec.id === lastId && rec.transcript.length > 0) {
        this.store.patch({ recoverableSessionId: rec.id });
      } else {
        void this.regenerateNotes(rec.id);
      }
    }
  }

  /** Close the offered unfinished session and generate its notes. */
  async finishRecovered(id: string): Promise<SessionRecord | null> {
    if (this.store.get().recoverableSessionId === id) this.store.patch({ recoverableSessionId: null });
    return this.regenerateNotes(id);
  }

  private finishPendingRecovery(): void {
    const pending = this.store.get().recoverableSessionId;
    if (pending) void this.finishRecovered(pending);
  }

  /** Write the live transcript now (on quit), so a resume has everything. */
  persistNow(): void {
    this.persistLive("ongoing");
  }

  /** End the session: flush capture, drain transcription, persist, then generate notes. */
  end(): Promise<void> {
    // A second click / shortcut while ending joins the same end instead of racing it.
    if (!this.ending) this.ending = this.doEnd().finally(() => (this.ending = null));
    return this.ending;
  }

  /** The renderer has sent every segment it was holding (reply to audioFlush). */
  onAudioFlushed(): void {
    this.flushAck?.();
  }

  private async doEnd(): Promise<void> {
    if (!this.store.get().session) return;
    this.store.patch({ sessionEnding: true }); // shown at once; cleared with the session

    // 1. Have the renderer submit the speech in progress. IPC from one renderer is
    //    ordered, so its last segments arrive before the ack.
    if (this.requestAudioFlush) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, FLUSH_ACK_TIMEOUT_MS);
        this.flushAck = () => {
          clearTimeout(timer);
          resolve();
        };
        this.requestAudioFlush!();
      });
      this.flushAck = null;
    }

    // 2. Let transcriptions already in flight land in the transcript.
    const deadline = Date.now() + DRAIN_TIMEOUT_MS;
    while (this.inFlight.me + this.inFlight.them > 0 && Date.now() < deadline) await sleep(100);

    const s = this.store.get().session;
    if (!s) return;
    const ready = s.transcript.filter((t) => t.status === "ready" && t.text);

    // 3. Persist an "analyzing" snapshot first so a crash during note generation is recoverable.
    const base: SessionRecord = {
      id: s.id,
      agentName: s.agentName,
      audioInputLanguage: s.audioInputLanguage,
      createdAt: this.createdAt || s.createdOrResumedAt,
      endedAt: new Date().toISOString(),
      status: "analyzing",
      transcript: ready,
      notes: null,
      notesError: null,
    };
    writeRecord(base);
    this.endedAtMs = Date.now();
    this.store.patch({ session: null });

    // Marked as regenerating so a "Generate notes" click meanwhile doesn't run a second pass.
    this.regenerating.add(base.id);
    try {
      await this.writeNotes(base);
    } finally {
      this.regenerating.delete(base.id);
    }
  }

  /** Re-run note generation for a saved session (after a failure or a crash mid-analysis). */
  async regenerateNotes(id: string): Promise<SessionRecord | null> {
    const rec = readRecord(id);
    if (!rec || this.store.get().session?.id === id || this.regenerating.has(id)) return rec;
    this.regenerating.add(id);
    try {
      const analyzing: SessionRecord = { ...rec, status: "analyzing", notesError: null, endedAt: rec.endedAt ?? new Date().toISOString() };
      writeRecord(analyzing);
      return await this.writeNotes(analyzing);
    } finally {
      this.regenerating.delete(id);
    }
  }

  private async writeNotes(base: SessionRecord): Promise<SessionRecord> {
    let notes: SessionNotes | null = null;
    let notesError: string | null = null;
    try {
      notes = await generateNotes(this.store.get().providers, base.transcript);
    } catch (err) {
      notesError = errorMessage(err);
      console.warn("[session] note generation failed:", notesError);
    }
    const done: SessionRecord = { ...base, status: "finished", notes, notesError };
    writeRecord(done);
    return done;
  }

  /** Rehydrate a persisted session as a live, resumed one (all lines ready). */
  resume(id: string): Session | null {
    const rec = readRecord(id);
    if (!rec || this.store.get().session) return null;
    const session: Session = {
      id: rec.id,
      agentName: rec.agentName,
      audioInputLanguage: rec.audioInputLanguage,
      transcript: rec.transcript.map((t) => ({ ...t, status: "ready" as const })),
      createdOrResumedAt: new Date().toISOString(),
      isResumed: true,
    };
    this.inFlight = { me: 0, them: 0 };
    this.createdAt = rec.createdAt;
    const lastMs = rec.transcript.at(-1)?.relativeMs ?? 0;
    this.timeOffsetMs = rec.transcript.length ? lastMs + 5_000 : 0;
    this.store.patch({
      session,
      lastSessionId: id,
      ...(this.store.get().recoverableSessionId === id ? { recoverableSessionId: null } : {}),
    });
    this.persistLive("ongoing");
    return session;
  }

  /** Transcribe one speech segment and fold the result into the live transcript. */
  async addSegment(role: "me" | "them", wavBase64: string, relativeMs: number): Promise<void> {
    const s = this.store.get().session;
    if (!s) return;
    if (this.inFlight[role] >= MAX_IN_FLIGHT) return; // backpressure: drop when saturated

    const id = randomUUID();
    const line: TranscriptLine = {
      id,
      createdAt: new Date().toISOString(),
      relativeMs: relativeMs + this.timeOffsetMs,
      role,
      status: "transcribing",
    };
    this.patchTranscript((lines) => [...lines, line]);
    this.inFlight[role]++;

    try {
      const { text } = await transcribe(this.store.get().providers, wavBase64, {
        languageOverride: s.audioInputLanguage || undefined,
      });
      if (text && !isLikelyHallucination(text, wavSeconds(wavBase64))) this.patchTranscript((lines) => lines.map((l) => (l.id === id ? { ...l, status: "ready", text } : l)));
      else this.patchTranscript((lines) => lines.filter((l) => l.id !== id)); // empty / phantom → drop
    } catch (err) {
      if (err instanceof TranscriptionConfigError) {
        this.patchTranscript((lines) =>
          lines.map((l) => (l.id === id ? { ...l, status: "ready", text: `[${err.message}]` } : l)),
        );
      } else {
        console.warn("[session] transcribe failed:", errorMessage(err));
        this.patchTranscript((lines) => lines.filter((l) => l.id !== id)); // transient error → drop
      }
    } finally {
      this.inFlight[role]--;
      this.schedulePersist();
    }
  }

  /** Dashboard: list finished/ongoing sessions, newest first. */
  list(): SessionSummary[] {
    let ids: string[];
    try {
      ids = fs.readdirSync(sessionsDir()).filter((f) => f.endsWith(".json") && !f.endsWith(".tmp"));
    } catch {
      return [];
    }
    const records = ids.map((f) => readRecord(f.replace(/\.json$/, ""))).filter((r): r is SessionRecord => !!r);
    records.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return records.map((r) => ({
      id: r.id,
      title: r.notes?.title || "Untitled session",
      createdAt: r.createdAt,
      endedAt: r.endedAt,
      status: r.status,
    }));
  }

  get(id: string): SessionRecord | null {
    return readRecord(id);
  }

  private patchTranscript(fn: (lines: TranscriptLine[]) => TranscriptLine[]): void {
    this.store.patch((st) => (st.session ? { session: { ...st.session, transcript: fn(st.session.transcript) } } : {}));
  }

  private schedulePersist(): void {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.persistLive("ongoing");
    }, 2000);
  }

  private persistLive(status: SessionRecord["status"]): void {
    const s = this.store.get().session;
    if (!s) return;
    writeRecord({
      id: s.id,
      agentName: s.agentName,
      audioInputLanguage: s.audioInputLanguage,
      createdAt: this.createdAt || s.createdOrResumedAt,
      endedAt: null,
      status,
      transcript: s.transcript.filter((t) => t.status === "ready"),
      notes: null,
    });
  }
}

// ---- Notes ----

// How much transcript text fits in one notes request. Claude models take very long
// inputs; local OpenAI-compatible models often run with 8k-token contexts, so long
// meetings are condensed in parts first (map), then turned into notes (reduce).
const NOTES_INPUT_CHARS: Record<ProvidersConfig["activeChat"], number> = {
  anthropic: 600_000,
  "openai-compat": 20_000,
};
const MAX_CONDENSE_ROUNDS = 3;

async function collect(provider: ChatProvider, system: string, user: string): Promise<string> {
  let out = "";
  await provider.streamChat({
    system,
    messages: [{ role: "user", content: user }],
    signal: new AbortController().signal,
    effort: "medium",
    onText: (d) => (out += d),
  });
  return out;
}

/** Split text on line boundaries into chunks of at most `max` characters. */
function chunkLines(text: string, max: number): string[] {
  const chunks: string[] = [];
  let cur = "";
  for (const line of text.split("\n")) {
    // A single line longer than the limit is split hard rather than dropped.
    for (let i = 0; i < Math.max(line.length, 1); i += max) {
      const piece = line.slice(i, i + max);
      if (cur && cur.length + piece.length + 1 > max) {
        chunks.push(cur);
        cur = "";
      }
      cur = cur ? `${cur}\n${piece}` : piece;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

/** Ask the chat provider to turn a transcript into structured notes. Throws on provider errors. */
async function generateNotes(cfg: ProvidersConfig, transcript: TranscriptLine[]): Promise<SessionNotes | null> {
  let body = transcript.map((t) => `${t.role === "me" ? "Me" : "Them"}: ${t.text}`).join("\n");
  if (!body.trim()) return null;

  const provider = resolveChatProvider(cfg, { deep: true });
  const limit = NOTES_INPUT_CHARS[cfg.activeChat];
  let condensed = false;

  for (let round = 0; body.length > limit && round < MAX_CONDENSE_ROUNDS; round++) {
    const parts = chunkLines(body, limit);
    const out: string[] = [];
    for (const [i, part] of parts.entries()) {
      out.push(
        await collect(
          provider,
          "You condense one part of a longer meeting record. Keep every decision, commitment, action item " +
            "(with who owns it), number, date and open question. Keep who said what (Me / Them). " +
            "Plain text, dense bullet points, no preamble.",
          `Part ${i + 1} of ${parts.length}:\n${part}`,
        ),
      );
    }
    body = out.map((o, i) => `[Part ${i + 1}]\n${o.trim()}`).join("\n\n");
    condensed = true;
  }
  if (body.length > limit) {
    throw new Error("The transcript is too long for this model's context, even after condensing. Try a model with a larger context.");
  }

  const system =
    "You write meeting notes. Given a two-speaker meeting record, reply with ONLY a JSON object: " +
    '{"title": short title, "summary": 2-4 sentence summary, "actionItems": [strings], "followUpEmail": a short email}. ' +
    "No markdown, no code fences, just the JSON.";
  const out = await collect(provider, system, `${condensed ? "Condensed meeting notes, in order" : "Transcript"}:\n${body}`);

  try {
    const start = out.indexOf("{");
    const end = out.lastIndexOf("}");
    const json = JSON.parse(out.slice(start, end + 1)) as Partial<SessionNotes>;
    return {
      title: String(json.title ?? "Untitled session"),
      summary: String(json.summary ?? ""),
      actionItems: Array.isArray(json.actionItems) ? json.actionItems.map(String) : [],
      followUpEmail: String(json.followUpEmail ?? ""),
    };
  } catch {
    return { title: "Untitled session", summary: out.slice(0, 2000), actionItems: [], followUpEmail: "" };
  }
}
