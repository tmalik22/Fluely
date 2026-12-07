// `npm run selftest:session` — exercises the main-side pipeline end to end against a
// fake OpenAI-compatible transcription + chat server: start → transcribe a segment → the
// line goes ready → end (flushing the speech still in progress) → a finished record with
// notes is persisted. Also covers long-transcript notes, state-file migration and the
// renderer patch allowlist. No audio hardware involved.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { app } from "electron";
import { isLikelyQuestion, pendingQuestion } from "../shared/assist.js";
import type { SessionRecord } from "../shared/session.js";
import { DEFAULT_PERSISTED, RendererPatchSchema, appReady } from "../shared/state.js";
import { loadPersisted } from "./store.js";
import type { Effects } from "./effects.js";
import { SessionManager, isLikelyHallucination } from "./session.js";
import type { SharedStateStore } from "./store.js";
import type { WindowManager } from "./windows.js";

type Ctx = { store: SharedStateStore; wm: WindowManager; effects: Effects };

const results: { name: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail?: string): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, timeoutMs: number): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (pred()) return true;
    await sleep(25);
  }
  return pred();
}

const NOTES = { title: "Selftest notes", summary: "s", actionItems: ["a"], followUpEmail: "e" };

export async function runSessionSelfTest({ store }: Ctx): Promise<void> {
  // Fake endpoints. STT returns text per `sttMode` and reports whether it got a multipart
  // file; chat streams SSE: condensed bullets for a condense request, else notes JSON.
  let sawFile = false;
  let sttMode: "text" | "empty" | "slow" = "text";
  const chatCalls: string[] = [];
  const server = http.createServer((req, res) => {
    let got = "";
    req.on("data", (c) => (got += c));
    req.on("end", async () => {
      if (req.url?.endsWith("/chat/completions")) {
        chatCalls.push(got);
        const content = got.includes("condense one part") ? "- condensed point" : JSON.stringify(NOTES);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`);
        return;
      }
      sawFile = /filename="audio\.wav"/.test(got) || got.includes("audio.wav");
      if (sttMode === "slow") await sleep(400);
      res.writeHead(200, { "content-type": "application/json" });
      const text = sttMode === "empty" ? "   " : sttMode === "slow" ? "final words" : "hello from the transcript";
      res.end(JSON.stringify({ text }));
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  const port = (server.address() as { port: number }).port;

  // Simulates the chat renderer on session end: it submits the segment it was holding,
  // then acks. The segment's transcription is still in flight when the ack arrives.
  let flushRequested = false;
  const sessions: SessionManager = new SessionManager(store, () => {
    flushRequested = true;
    void sessions.addSegment("me", Buffer.from("tail").toString("base64"), 9000);
    sessions.onAudioFlushed();
  });

  try {
    store.patch({ finishedOnboarding: true });
    await waitFor(() => appReady(store.get()), 15_000);

    const base = `http://localhost:${port}/v1`;
    store.patch((s) => ({
      providers: {
        ...s.providers,
        activeChat: "openai-compat",
        openaiCompat: { label: "fake", baseUrl: base, model: "fake-model", deepModel: "" },
        transcription: { baseUrl: base, model: "whisper-1", language: "en" },
      },
    }));

    const session = sessions.start({ language: "en" });
    check("session starts and lands in state", store.get().session?.id === session.id);
    check("session id persisted as lastSessionId", store.get().lastSessionId === session.id);

    await sessions.addSegment("them", Buffer.from("fake-wav").toString("base64"), 1200);
    const line = store.get().session?.transcript.at(-1);
    check("transcribed line is ready with provider text", line?.status === "ready" && line?.text === "hello from the transcript", JSON.stringify(line));
    check("segment was POSTed as a WAV file", sawFile);
    check("line keeps role and relative time", line?.role === "them" && line?.relativeMs === 1200);

    // Empty transcription should drop the line.
    sttMode = "empty";
    const before = store.get().session!.transcript.length;
    await sessions.addSegment("me", Buffer.from("x").toString("base64"), 2000);
    check("empty transcription drops the line", store.get().session!.transcript.length === before);

    sttMode = "slow";
    const ending = sessions.end();
    check("pressing stop shows 'ending' at once, session still set", store.get().sessionEnding && store.get().session !== null);
    check("no new session can start while one is ending", !sessions.canStart());
    await ending;
    check("end asks the renderer to flush in-progress speech", flushRequested);
    check("session cleared after end", store.get().session === null && !store.get().sessionEnding);
    check("a second stop press right after the end can't start a session", !sessions.canStart());
    await new Promise((r) => setTimeout(r, 1_100));
    check("a session can start again a moment later", sessions.canStart());

    const rec = sessions.get(session.id);
    check("finished record persisted", rec?.status === "finished", rec?.status);
    check("record keeps the ready transcript", !!rec && rec.transcript.some((t) => t.text === "hello from the transcript"));
    check("speech flushed at end (still transcribing) is kept", !!rec && rec.transcript.some((t) => t.text === "final words"), JSON.stringify(rec?.transcript.map((t) => t.text)));
    check("notes generated on end", rec?.notes?.title === NOTES.title, JSON.stringify(rec?.notes ?? rec?.notesError));

    const listed = sessions.list().some((s) => s.id === session.id);
    check("session appears in the list", listed);

    // Long transcript on a small-context provider: condensed in parts, then notes.
    const longId = "selftest-long";
    const longLine = "Them: " + "we agreed to ship the beta on Friday and Sam owns the rollout plan. ".repeat(20);
    const longRec: SessionRecord = {
      ...rec!,
      id: longId,
      status: "finished",
      notes: null,
      notesError: "earlier failure",
      transcript: Array.from({ length: 60 }, (_, i) => ({ id: `l${i}`, createdAt: rec!.createdAt, relativeMs: i * 1000, role: "them" as const, status: "ready" as const, text: longLine })),
    };
    fs.writeFileSync(path.join(app.getPath("userData"), "sessions", `${longId}.json`), JSON.stringify(longRec));
    chatCalls.length = 0;
    const regen = await sessions.regenerateNotes(longId);
    const condenseCalls = chatCalls.filter((c) => c.includes("condense one part")).length;
    check("long transcript is condensed in parts before notes", condenseCalls >= 2 && chatCalls.length === condenseCalls + 1, `${condenseCalls} condense / ${chatCalls.length} total`);
    check("regenerate writes notes and clears the old error", regen?.notes?.title === NOTES.title && !regen?.notesError && regen?.status === "finished");

    // Note failure is recorded on the record (shown next to "Regenerate" on the dashboard).
    store.patch((s) => ({ providers: { ...s.providers, openaiCompat: { ...s.providers.openaiCompat, baseUrl: "" } } }));
    const failed = await sessions.regenerateNotes(longId);
    check("note failure is recorded with a reason", failed?.notes === null && !!failed?.notesError, failed?.notesError ?? "");

    // Whisper's silence phantoms are dropped only on short clips.
    check(
      "silence phantoms dropped, real speech kept",
      isLikelyHallucination("You", 1) && isLikelyHallucination("Thank you.", 1.5) &&
        !isLikelyHallucination("Thank you.", 6) && !isLikelyHallucination("you know what", 1),
    );

    // Crash recovery: an "ongoing" record left on disk. The latest is offered for resume;
    // an older one is closed out so nothing stays ongoing forever.
    store.patch((s) => ({ providers: { ...s.providers, openaiCompat: { ...s.providers.openaiCompat, baseUrl: base } } }));
    const dir = path.join(app.getPath("userData"), "sessions");
    const orphan = (id: string, lastMs: number): SessionRecord => ({
      ...rec!,
      id,
      status: "ongoing",
      endedAt: null,
      notes: null,
      notesError: null,
      transcript: [{ id: `${id}-1`, createdAt: rec!.createdAt, relativeMs: lastMs, role: "them", status: "ready", text: "before the crash" }],
    });
    fs.writeFileSync(path.join(dir, "crashed-latest.json"), JSON.stringify(orphan("crashed-latest", 60_000)));
    fs.writeFileSync(path.join(dir, "crashed-older.json"), JSON.stringify(orphan("crashed-older", 1000)));
    store.patch({ lastSessionId: "crashed-latest" });
    sessions.recoverOnBoot();
    check("latest unfinished session is offered for resume", store.get().recoverableSessionId === "crashed-latest");
    const olderClosed = await waitFor(() => sessions.get("crashed-older")?.status === "finished", 10_000);
    check("older unfinished session is closed with notes", olderClosed && sessions.get("crashed-older")?.notes?.title === NOTES.title);

    sttMode = "text";
    const resumed = sessions.resume("crashed-latest");
    check("resume brings the old transcript back live", !!resumed && store.get().session?.transcript[0]?.text === "before the crash");
    check("resume clears the offer", store.get().recoverableSessionId === null);
    await sessions.addSegment("them", Buffer.from("after").toString("base64"), 500);
    const after = store.get().session?.transcript.at(-1);
    check("lines after a resume continue the old timeline", (after?.relativeMs ?? 0) >= 65_000, String(after?.relativeMs));
    await sessions.end();
    const resumedRec = sessions.get("crashed-latest");
    check(
      "resumed session ends with its original start time and all lines",
      resumedRec?.status === "finished" && resumedRec.createdAt === rec!.createdAt && resumedRec.transcript.some((t) => t.text === "before the crash"),
      `${resumedRec?.status} ${resumedRec?.createdAt}`,
    );

    // Starting a new session while one is still offered closes the offered one.
    fs.writeFileSync(path.join(dir, "crashed-again.json"), JSON.stringify(orphan("crashed-again", 1000)));
    store.patch({ lastSessionId: "crashed-again" });
    sessions.recoverOnBoot();
    sessions.start({ language: "en" });
    const autoClosed = await waitFor(() => sessions.get("crashed-again")?.status === "finished", 10_000);
    check("starting a new session closes the offered one", autoClosed && store.get().recoverableSessionId === null);
    await sessions.end();

    // An older state file without newer settings keeps the user's prefs and gains defaults.
    const legacyFile = path.join(app.getPath("userData"), "legacy-state.json");
    const legacy = structuredClone(DEFAULT_PERSISTED) as Record<string, unknown>;
    delete legacy.echoGuard;
    legacy.theme = "dark";
    legacy.providers = { ...DEFAULT_PERSISTED.providers, anthropic: { model: "claude-sonnet-5-5" }, openaiCompat: { label: "x", baseUrl: "u", model: "m" } };
    fs.writeFileSync(legacyFile, JSON.stringify(legacy));
    const migrated = loadPersisted(legacyFile, () => {});
    check(
      "older state file keeps prefs and gains new defaults",
      migrated.theme === "dark" && migrated.echoGuard === true && migrated.providers.anthropic.model === "claude-sonnet-5-5" &&
        migrated.providers.anthropic.deepModel === "claude-opus-5-5" && migrated.providers.openaiCompat.deepModel === "",
      JSON.stringify({ theme: migrated.theme, echoGuard: migrated.echoGuard, anthropic: migrated.providers.anthropic }),
    );

    // Renderers can change prefs/UI flags but not main-owned state.
    check("renderer patch of a UI flag is allowed", RendererPatchSchema.safeParse({ showChat: true, echoGuard: false }).success);
    check("renderer patch of the session is rejected", !RendererPatchSchema.safeParse({ session: null }).success);
    check("renderer patch of key presence is rejected", !RendererPatchSchema.safeParse({ providerKeyPresent: { anthropic: true, openaiCompat: true, transcription: true } }).success);
    const roundTrip = RendererPatchSchema.parse({ showChat: true });
    check("renderer patch doesn't inject other keys", Object.keys(roundTrip).join() === "showChat", Object.keys(roundTrip).join());
    check("renderer can set auto-answer and call context", RendererPatchSchema.safeParse({ autoAnswer: false, callContext: "We sell X" }).success);
    check("renderer can set the voice sample but not the ending flag", RendererPatchSchema.safeParse({ voiceSample: "yeah so basically" }).success && !RendererPatchSchema.safeParse({ sessionEnding: true }).success);
    check("an older state file gains an empty voice sample", migrated.voiceSample === "");
    check("an older state file gains auto-answer on", migrated.autoAnswer === true && migrated.callContext === "");

    // Auto-answer: which lines count as the other side asking something.
    const asks = [
      "How does your pricing work?",
      "Can you walk me through the onboarding process",
      "Got it. And what does implementation look like?",
      "Tell me about your integrations with Salesforce.",
      "So how is this different from Gong",
      "I'm curious how you handle security reviews",
    ];
    const notAsks = ["Sorry?", "You there?", "That's a big budget, right?", "We've been using Gong for two years.", "Okay, sounds good.", "Yeah."];
    const wrongYes = asks.filter((t) => !isLikelyQuestion(t));
    const wrongNo = notAsks.filter((t) => isLikelyQuestion(t));
    check("questions and requests are recognised", wrongYes.length === 0, wrongYes.join(" | "));
    check("statements, tags and one-word checks are not", wrongNo.length === 0, wrongNo.join(" | "));

    let n = 0;
    const L = (role: "me" | "them", text: string, status: "ready" | "transcribing" = "ready") => ({
      id: `l${++n}`, createdAt: new Date(n * 1000).toISOString(), relativeMs: n * 1000, role, status, text,
    });
    const none = new Set<string>();
    const q1 = [L("me", "Thanks for joining."), L("them", "Sure. So how much does it cost?")];
    check("their question after you spoke is pending", pendingQuestion(q1, none)?.question === "Sure. So how much does it cost?");
    check("nothing pending while their next line is transcribing", pendingQuestion([...q1, L("them", "", "transcribing")], none) === null);
    check("nothing pending once you've started answering", pendingQuestion([...q1, L("me", "", "transcribing")], none) === null);
    check("nothing pending after you've answered", pendingQuestion([...q1, L("me", "It's forty-nine a seat.")], none) === null);
    check("a question already answered doesn't fire again", pendingQuestion(q1, new Set(q1.map((t) => t.id))) === null);
    const q2 = [...q1, L("them", "And is there a free trial?")];
    const p2 = pendingQuestion(q2, new Set(q1.map((t) => t.id)));
    check("a follow-up question before you reply fires on its own", p2?.question === "And is there a free trial?" && p2.lineIds.length === 1);
    const multi = pendingQuestion([L("me", "Hi."), L("them", "What's the price"), L("them", "for a team of fifty people.")], none);
    check("a question split across lines is answered as one turn", multi?.lineIds.length === 2 && multi.question === "What's the price");
    check("small talk doesn't fire", pendingQuestion([L("me", "Hi."), L("them", "We're a team of fifty.")], none) === null);
  } catch (err) {
    check("session self-test crashed", false, err instanceof Error ? err.stack : String(err));
  } finally {
    server.close();
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  const fallback = setTimeout(() => app.exit(1), 5_000);
  app.once("will-quit", (e) => {
    e.preventDefault();
    clearTimeout(fallback);
    app.exit(failed ? 1 : 0);
  });
  app.quit();
}
