// `npm run selftest:assist` — does the real chat window answer the other side's question
// on its own? Drives the shared state the way a call would (their speech, then a
// transcribed line) and records the chat turns the window sends to main. No audio, mic
// or LLM needed: the chat controller is stubbed to capture the request.
import fs from "node:fs";
import { app, ipcMain } from "electron";
import type { ChatStartPayload, ChatController } from "./chat.js";
import { MainToRenderer, RendererToMain } from "../shared/ipc.js";
import { appReady, type TranscriptLine } from "../shared/state.js";
import type { SessionManager } from "./session.js";
import type { SharedStateStore } from "./store.js";
import type { WindowManager } from "./windows.js";

type Ctx = { store: SharedStateStore; wm: WindowManager; sessions: SessionManager; chat: ChatController };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: { name: string; ok: boolean; detail?: string }[] = [];
function check(name: string, ok: boolean, detail?: string): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}
async function waitFor(pred: () => boolean, timeoutMs: number): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (pred()) return true;
    await sleep(50);
  }
  return pred();
}

export async function runAssistSelfTest({ store, wm, sessions, chat }: Ctx): Promise<void> {
  // Capture each turn and answer it at once, like a fast model would.
  const turns: ChatStartPayload[] = [];
  chat.start = async (p: ChatStartPayload) => {
    turns.push(p);
    wm.broadcast(MainToRenderer.chatDelta, { streamId: p.streamId, delta: "It's $49 a seat." });
    wm.broadcast(MainToRenderer.chatDone, { streamId: p.streamId });
  };
  const lastUser = () => {
    const m = turns.at(-1)?.messages.at(-1);
    return typeof m?.content === "string" ? m.content : "";
  };

  let n = 0;
  const say = (role: "me" | "them", text: string, status: "ready" | "transcribing" = "ready"): TranscriptLine => ({
    id: `assist-${++n}`,
    createdAt: new Date().toISOString(),
    relativeMs: n * 1000,
    role,
    status,
    text,
  });
  const setLines = (lines: TranscriptLine[]) => {
    const s = store.get().session;
    if (s) store.patch({ session: { ...s, transcript: lines } });
  };

  try {
    store.patch({ finishedOnboarding: true, callContext: "We sell Acme Insights at $49/seat/month." });
    check("app windows ready", await waitFor(() => appReady(store.get()), 15_000));
    sessions.start({ language: "en" });
    check("session started", await waitFor(() => store.get().session !== null, 5_000));
    await sleep(1500); // chat window mounts the session

    // 1. They ask a question → one auto turn, after the settle delay.
    const lines = [say("me", "Thanks for taking the call."), say("them", "Sure. How much does it cost per seat?")];
    const t0 = Date.now();
    setLines(lines);
    const fired = await waitFor(() => turns.length === 1, 5_000);
    const ms = Date.now() - t0;
    check("their question triggers a suggestion without typing", fired, `${ms} ms`);
    check("it waits for them to finish (settle delay)", ms >= 600, `${ms} ms`);
    check("the turn carries their question in the transcript", lastUser().includes("Them: Sure. How much does it cost per seat?"));
    check("the turn asks what to say back", lastUser().includes("[Fluely: they just asked me something"));
    check("your call context is in the system prompt", (turns[0]?.system ?? "").includes("Acme Insights at $49/seat/month"));

    // 2. The same question doesn't fire again.
    setLines([...lines]);
    await sleep(1500);
    check("an answered question doesn't fire twice", turns.length === 1, `${turns.length} turns`);

    // 3. They keep talking: nothing fires until they stop.
    store.patch({ themHasVoiceActivity: true });
    lines.push(say("them", "And do you integrate with Salesforce?"));
    setLines([...lines]);
    await sleep(1500);
    check("no suggestion while they're still talking", turns.length === 1, `${turns.length} turns`);
    store.patch({ themHasVoiceActivity: false });
    check("follow-up question answered once they stop", await waitFor(() => turns.length === 2, 5_000));
    check("follow-up turn carries only the new line", lastUser().includes("Salesforce") && !lastUser().includes("per seat"));

    // 4. Statements don't fire.
    lines.push(say("me", "Yes, natively."), say("them", "Great, we're a team of fifty."));
    setLines([...lines]);
    await sleep(1500);
    check("a statement from them doesn't fire", turns.length === 2, `${turns.length} turns`);

    // 5. ⌘↵ with an empty box asks what to say, anytime.
    wm.send("chat", MainToRenderer.chatSubmit);
    check("⌘↵ with an empty box asks what to say", await waitFor(() => turns.length === 3, 3_000) && lastUser().includes("[Fluely: help me respond"));
    check("…and includes what they just said", lastUser().includes("team of fifty"));
    const shotPath = process.env.ASIDE_ASSIST_SHOT;
    if (shotPath) {
      await sleep(300);
      const img = await wm.get("chat")?.webContents.capturePage();
      if (img) fs.writeFileSync(shotPath, img.toPNG());
      console.log(`INFO  chat screenshot: ${shotPath}`);
    }

    // 6. Auto off → questions don't fire.
    store.patch({ autoAnswer: false });
    await sleep(200);
    lines.push(say("them", "What's your contract length?"));
    setLines([...lines]);
    await sleep(1500);
    check("auto-answer off: questions don't fire", turns.length === 3, `${turns.length} turns`);
    store.patch({ autoAnswer: true });

    // 7. A turn main refuses shows an error and frees the chat (it used to sit on ●●●
    //    with typing and auto-answer dead until restart).
    const chatWeb = wm.get("chat")?.webContents;
    const inChat = async <T>(js: string): Promise<T | undefined> => (await chatWeb?.executeJavaScript(js, true)) as T | undefined;
    const malformed = await inChat<{ ok: boolean; message?: string }>(
      `window.bridge.invoke(${JSON.stringify(RendererToMain.chatStart)}, { streamId: "selftest-bad", messages: [] })`,
    );
    check("main answers a malformed turn instead of throwing", malformed?.ok === false && !!malformed.message, malformed?.message);

    ipcMain.removeHandler(RendererToMain.chatStart);
    ipcMain.handle(RendererToMain.chatStart, () => {
      throw new Error("refused for the self-test");
    });
    wm.send("chat", MainToRenderer.chatSubmit);
    let sawError = false;
    for (let i = 0; i < 60 && !sawError; i++) {
      await sleep(50);
      sawError = (await inChat<boolean>(`!!document.querySelector(".bubble.is-error")`)) === true;
    }
    check("a refused turn shows an error instead of hanging", sawError);

    ipcMain.removeHandler(RendererToMain.chatStart);
    ipcMain.handle(RendererToMain.chatStart, (_e, payload) => {
      void chat.start(payload as ChatStartPayload);
      return { ok: true };
    });
    const before = turns.length;
    wm.send("chat", MainToRenderer.chatSubmit);
    check("the chat still answers after a refused turn", await waitFor(() => turns.length === before + 1, 3_000));

    await sessions.end();
  } catch (err) {
    check("assist self-test crashed", false, err instanceof Error ? err.stack : String(err));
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
