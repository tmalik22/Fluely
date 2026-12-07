// `npm run shots`: renders the README / marketing images from the real app, driven by a
// scripted, made-up sales call ("Acme Insights"). Safe by construction:
//   - throwaway profile (like every self-test), so no real settings, keys or sessions;
//   - microphone and screen access are denied and any audio segment is discarded, so
//     nothing real can be heard or transcribed;
//   - the AI is stubbed with scripted answers: no keys, no network;
//   - only the app's own windows are captured (webContents.capturePage), never the screen.
// Writes PNGs (and a GIF if ffmpeg is installed) to docs/images/, or FLUELY_SHOTS_DIR.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { app, BrowserWindow, session as electronSession, type NativeImage } from "electron";
import type { ChatController, ChatStartPayload } from "./chat.js";
import { APP_ROOT } from "./paths.js";
import type { SessionManager } from "./session.js";
import type { SharedStateStore } from "./store.js";
import type { WindowManager } from "./windows.js";
import { MainToRenderer } from "../shared/ipc.js";
import type { SessionRecord } from "../shared/session.js";
import { appReady, type TranscriptLine } from "../shared/state.js";

type Ctx = { store: SharedStateStore; wm: WindowManager; sessions: SessionManager; chat: ChatController };

const run = promisify(execFile);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, timeoutMs: number): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (pred()) return true;
    await sleep(50);
  }
  return pred();
}

// ---- The script (all fictional) ----

const CALL_CONTEXT = `I'm Alex, account executive at Acme. We sell Acme Insights: call analytics for sales teams.
Pricing: Team plan $49/seat/month, billed annually, 10-seat minimum. 14-day free trial.
Volume discount from 50 seats. Integrations: Salesforce, HubSpot, Zoom, Google Meet.`;

const LINES_BEFORE: [TranscriptLine["role"], string][] = [
  ["me", "Thanks for making time today. I know you're looking at a few tools."],
  ["them", "Yeah, three right now. Our reps spend way too long re-listening to calls."],
  ["me", "That's exactly what we fix. Most teams cut review time by more than half."],
];
const QUESTION = "Makes sense. So how would pricing work for a team of about forty reps?";

const AUTO_ANSWER =
  "For forty reps it's our Team plan: $49 a seat per month, billed annually, so about $1,960 a month. " +
  "And there's a 14-day free trial for the whole team.\n" +
  "• Volume pricing starts at 50 seats\n" +
  "• Salesforce and HubSpot included";

const TYPED_QUESTION = "What have they pushed back on so far?";
const TYPED_ANSWER =
  "Nothing yet. Their pain is reps re-listening to calls, and they're comparing three tools. " +
  "Pricing is the first real question, so confirm it's in budget before the demo.";

const NOTES_SESSION: SessionRecord = {
  id: "demo-acme-intro",
  agentName: "local-demo",
  audioInputLanguage: "en",
  createdAt: "",
  endedAt: "",
  status: "finished",
  transcript: [],
  notes: {
    title: "Intro call: call analytics for a 40-rep sales team",
    summary:
      "The prospect's sales team (about 40 reps) spends too long re-listening to calls and is comparing three tools. " +
      "We walked through how Acme Insights cuts review time, then covered pricing: Team plan at $49/seat/month billed " +
      "annually, with a 14-day free trial. They liked the Salesforce integration and want a demo with their sales ops lead.",
    actionItems: [
      "Send pricing for 40 seats (annual) and the trial link today",
      "Book a 30-minute demo with their sales ops lead next week",
      "Share the Salesforce integration guide",
      "Follow up on budget timing before the demo",
    ],
    followUpEmail:
      "Hi there,\n\nThanks for the time today. As promised, here's a summary:\n\n" +
      "• Team plan: $49/seat/month billed annually (about $1,960/month for 40 reps)\n" +
      "• 14-day free trial for the whole team\n" +
      "• Salesforce and HubSpot integrations included\n\n" +
      "Would Tuesday or Wednesday next week work for a 30-minute demo with your sales ops lead?\n\nBest,\nAlex",
  },
  notesError: null,
};

const OTHER_SESSIONS: { id: string; title: string; day: number }[] = [
  { id: "demo-product-sync", title: "Weekly product sync", day: 9 },
  { id: "demo-renewal", title: "Renewal check-in: usage review and next steps", day: 6 },
];

// The rest of the intro call, after the question, for the finished session's transcript.
const LINES_AFTER: [TranscriptLine["role"], string][] = [
  ["me", "For forty reps it's our Team plan, $49 a seat a month billed annually. And there's a 14-day free trial."],
  ["them", "Okay, that's within range. Does it work with Salesforce?"],
  ["me", "Yes, natively. Notes and action items sync straight to the opportunity."],
  ["them", "Great. Could we set up a demo with our sales ops lead next week?"],
  ["me", "Absolutely. I'll send over a couple of times today."],
];

/**
 * A fixed wall-clock time on a made-up date. Built from local fields, so it renders as the
 * same time on any machine and the images don't reveal when, or in which time zone, they were made.
 */
const at = (day: number, hour: number, minute = 0) => new Date(2026, 2, day, hour, minute);

// ---- Helpers ----

export async function runDemoShots({ store, wm, sessions, chat }: Ctx): Promise<void> {
  const out = process.env.FLUELY_SHOTS_DIR ?? path.join(APP_ROOT, "docs", "images");
  fs.mkdirSync(out, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "fluely-shots-"));
  const save = (name: string, img: NativeImage) => {
    fs.writeFileSync(path.join(out, name), img.toPNG());
    const { width, height } = img.getSize();
    console.log(`SHOT  ${name}  ${width}×${height}`);
  };
  const shoot = async (key: "control" | "chat" | "dashboard") => {
    const img = await wm.get(key)?.webContents.capturePage();
    if (!img || img.isEmpty()) throw new Error(`could not capture the ${key} window`);
    return img;
  };

  try {
    // 1. Nothing real gets in: no mic, no screen, no transcription.
    const ses = electronSession.defaultSession;
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
    ses.setDisplayMediaRequestHandler((_req, cb) => {
      try {
        cb({});
      } catch {
        /* an empty answer is a denial; Electron throws while delivering it */
      }
    });
    sessions.addSegment = async () => {};

    // 2. Scripted AI: streams word by word like a fast model.
    let streaming = false;
    chat.start = async (p: ChatStartPayload) => {
      const last = p.messages.at(-1);
      const text = typeof last?.content === "string" ? last.content : JSON.stringify(last?.content ?? "");
      const reply = text.includes("[Fluely: they just asked") ? AUTO_ANSWER : TYPED_ANSWER;
      streaming = true;
      await sleep(450); // "thinking"
      for (const word of reply.split(/(?<=\s)/)) {
        wm.broadcast(MainToRenderer.chatDelta, { streamId: p.streamId, delta: word });
        await sleep(38);
      }
      wm.broadcast(MainToRenderer.chatDone, { streamId: p.streamId });
      streaming = false;
    };

    // 3. Fresh install look: the setup checklist.
    store.patch({ finishedOnboarding: true, theme: "dark", autoAnswer: true, screenUse: "off", smartMode: false });
    if (!(await waitFor(() => appReady(store.get()), 20_000))) throw new Error("app windows never became ready");
    await sleep(1500);
    store.patch({ permissions: { microphone: "granted", screen: "unknown", accessibility: "unknown" } });
    await sleep(600);
    save("setup.png", await shoot("dashboard"));

    // 4. A configured app with past sessions.
    const dir = path.join(app.getPath("userData"), "sessions");
    fs.mkdirSync(dir, { recursive: true });
    const start = at(10, 10);
    const script = [...LINES_BEFORE, ["them", QUESTION] as [TranscriptLine["role"], string], ...LINES_AFTER];
    const transcript: TranscriptLine[] = script.map(([role, text], i) => ({
      id: `notes-${i}`,
      createdAt: new Date(start.getTime() + i * 21_000).toISOString(),
      relativeMs: i * 21_000,
      role,
      status: "ready",
      text,
    }));
    const notesRec: SessionRecord = {
      ...NOTES_SESSION,
      createdAt: start.toISOString(),
      endedAt: at(10, 10, 28).toISOString(),
      transcript,
    };
    fs.writeFileSync(path.join(dir, `${notesRec.id}.json`), JSON.stringify(notesRec));
    for (const s of OTHER_SESSIONS) {
      const rec: SessionRecord = {
        ...NOTES_SESSION,
        id: s.id,
        createdAt: at(s.day, 14).toISOString(),
        endedAt: at(s.day, 14, 30).toISOString(),
        notes: { ...NOTES_SESSION.notes!, title: s.title },
      };
      fs.writeFileSync(path.join(dir, `${rec.id}.json`), JSON.stringify(rec));
    }
    store.patch({
      callContext: CALL_CONTEXT,
      providerKeyPresent: { anthropic: true, openaiCompat: false, transcription: false },
      permissions: { microphone: "granted", screen: "granted", accessibility: "granted" },
    });

    // 5. A live call.
    sessions.start({ language: "en" });
    if (!(await waitFor(() => store.get().session !== null, 5_000))) throw new Error("session didn't start");
    await sleep(2500); // the chat expands; capture start fails quietly (access denied above)
    const live = { state: "live" as const, heardAudio: true };
    store.patch({ captureStatus: { me: live, them: live } });

    let n = 0;
    const line = (role: TranscriptLine["role"], text: string, status: TranscriptLine["status"] = "ready"): TranscriptLine => ({
      id: `demo-${++n}`,
      createdAt: new Date().toISOString(),
      relativeMs: n * 4000,
      role,
      status,
      text,
    });
    const setLines = (lines: TranscriptLine[]) => {
      const s = store.get().session;
      if (s) store.patch({ session: { ...s, transcript: lines } });
    };
    const lines = LINES_BEFORE.map(([role, text]) => line(role, text));
    setLines(lines);
    await sleep(800);

    // Record frames of the chat window from the question to the finished answer (for the GIF).
    const frames: string[] = [];
    let recording = true;
    const recorder = (async () => {
      while (recording) {
        const t = Date.now();
        const img = await wm.get("chat")?.webContents.capturePage();
        if (img && !img.isEmpty()) {
          const f = path.join(work, `chat-${String(frames.length).padStart(4, "0")}.png`);
          fs.writeFileSync(f, img.toPNG());
          frames.push(f);
        }
        await sleep(Math.max(0, 100 - (Date.now() - t)));
      }
    })();

    await sleep(600);
    store.patch({ themHasVoiceActivity: true });
    const q = line("them", QUESTION, "transcribing");
    setLines([...lines, q]);
    await sleep(1200);
    save("pill.png", await shoot("control"));
    store.patch({ themHasVoiceActivity: false });
    setLines([...lines, { ...q, status: "ready" }]);
    lines.push({ ...q, status: "ready" });
    if (!(await waitFor(() => streaming, 6_000))) throw new Error("auto-answer didn't fire");
    await waitFor(() => !streaming, 15_000);
    await sleep(1800);
    recording = false;
    await recorder;
    save("chat-auto-answer.png", await shoot("chat"));

    // A typed question about the call.
    await wm.get("chat")?.webContents.executeJavaScript(
      `(() => {
        const ta = document.querySelector(".chat-input textarea");
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
        set.call(ta, ${JSON.stringify(TYPED_QUESTION)});
        ta.dispatchEvent(new Event("input", { bubbles: true }));
        setTimeout(() => ta.form.requestSubmit(), 50);
      })()`,
      true,
    );
    if (!(await waitFor(() => streaming, 4_000))) throw new Error("typed question didn't send");
    await waitFor(() => !streaming, 15_000);
    await sleep(800);
    save("chat-ask.png", await shoot("chat"));

    // 6. Notes for a finished call.
    const dash = wm.get("dashboard");
    dash?.setSize(1050, 1040);
    await dash?.webContents.executeJavaScript(`location.hash = "#/dashboard/session/${notesRec.id}"`, true);
    await sleep(1200);
    save("notes.png", await shoot("dashboard"));

    // 7. Composites: hero, social preview, animated demo.
    const assets = {
      chat: path.join(out, "chat-auto-answer.png"),
      pill: path.join(out, "pill.png"),
    };
    save("hero.png", await composite(work, heroHtml(assets.pill, assets.chat), 1280, 800));
    save("social-preview.png", await composite(work, socialHtml(assets.pill, assets.chat), 1280, 640));
    await makeGif(work, out, frames, assets.pill);

    console.log(`\nImages written to ${out}`);
  } catch (err) {
    console.error(`FAIL  ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    app.quit();
  }
}

// ---- Composites: plain HTML rendered in a hidden window, then captured ----

/** A hidden window at the scene's size; it renders at the display's scale (2x on Retina). */
function sceneWindow(width: number, height: number): BrowserWindow {
  return new BrowserWindow({
    width,
    height,
    show: false,
    frame: false,
    useContentSize: true,
    paintWhenInitiallyHidden: true,
    backgroundColor: "#07090c",
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
}

async function composite(work: string, html: string, width: number, height: number): Promise<NativeImage> {
  const file = path.join(work, `scene-${Date.now()}.html`);
  fs.writeFileSync(file, html);
  const win = sceneWindow(width, height);
  try {
    await win.loadFile(file);
    await win.webContents.executeJavaScript(
      "Promise.all([...document.images].map((i) => i.decode().catch(() => {}))).then(() => document.fonts.ready)",
      true,
    );
    await sleep(300);
    return await win.webContents.capturePage();
  } finally {
    win.destroy();
  }
}

const fileUrl = (p: string) => `file://${p.split(path.sep).map(encodeURIComponent).join("/")}`;

const SCENE_CSS = `
  * { box-sizing: border-box; margin: 0; }
  html, body { background: #07090c; overflow: hidden; }
  body { font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Inter, system-ui, sans-serif; color: #e5e7eb; }
  .stage { position: relative; transform-origin: 0 0; overflow: hidden;
    background:
      radial-gradient(900px 500px at 78% -10%, rgba(125,211,232,.20), transparent 60%),
      radial-gradient(700px 500px at 0% 110%, rgba(132,94,247,.18), transparent 60%),
      linear-gradient(160deg, #0b0e13 0%, #0d1218 55%, #090b0f 100%); }
  .call { position: absolute; border-radius: 18px; background: #12161c; border: 1px solid #222a33;
    box-shadow: 0 40px 120px rgba(0,0,0,.55); overflow: hidden; }
  .call-bar { height: 38px; display: flex; align-items: center; gap: 8px; padding: 0 16px; background: #161b22; border-bottom: 1px solid #222a33; }
  .call-bar i { width: 12px; height: 12px; border-radius: 50%; display: inline-block; }
  .call-bar span { margin-left: 10px; font-size: 13px; color: #8b95a1; }
  .grid { position: absolute; inset: 38px 0 64px 0; display: grid; grid-template-columns: 1fr 1fr; gap: 10px; padding: 12px; }
  .tile { border-radius: 12px; position: relative; display: flex; align-items: center; justify-content: center; }
  .tile b { width: 96px; height: 96px; border-radius: 50%; display: flex; align-items: center; justify-content: center;
    font-size: 34px; font-weight: 600; color: rgba(255,255,255,.92); background: rgba(255,255,255,.12); }
  .tile small { position: absolute; left: 12px; bottom: 10px; font-size: 13px; color: rgba(255,255,255,.75);
    background: rgba(0,0,0,.35); padding: 3px 8px; border-radius: 6px; }
  .tile.speaking { box-shadow: inset 0 0 0 3px #7dd3e8; }
  .controls { position: absolute; left: 0; right: 0; bottom: 0; height: 64px; display: flex; align-items: center; justify-content: center; gap: 14px; background: #161b22; border-top: 1px solid #222a33; }
  .controls i { width: 40px; height: 40px; border-radius: 50%; background: #262e38; display: inline-block; }
  .controls i.end { background: #e5484d; width: 56px; border-radius: 20px; }
  .overlay { position: absolute; }
  .glass { position: absolute; backdrop-filter: blur(22px) saturate(115%); background: rgba(9,11,15,.45);
    box-shadow: 0 30px 80px rgba(0,0,0,.55), 0 0 0 1px rgba(255,255,255,.04); }
`;

function callWindow(x: number, y: number, w: number, h: number, title: string): string {
  const tiles: [string, string, string, boolean][] = [
    ["AK", "Prospect", "linear-gradient(135deg,#1f3b4d,#2b5d73)", true],
    ["You", "You", "linear-gradient(135deg,#2a2440,#3d3361)", false],
    ["MJ", "Sales ops", "linear-gradient(135deg,#21382c,#2f5640)", false],
    ["RL", "Team lead", "linear-gradient(135deg,#3b2a22,#5a3d2f)", false],
  ];
  return `
  <div class="call" style="left:${x}px;top:${y}px;width:${w}px;height:${h}px">
    <div class="call-bar"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i><span>${title}</span></div>
    <div class="grid">${tiles
      .map(([ini, name, bg, sp]) => `<div class="tile${sp ? " speaking" : ""}" style="background:${bg}"><b>${ini}</b><small>${name}</small></div>`)
      .join("")}</div>
    <div class="controls"><i></i><i></i><i></i><i class="end"></i></div>
  </div>`;
}

/** The pill and the chat as they sit on screen: pill centred, chat 6 px below. */
function overlay(pill: string, chat: string, cx: number, top: number, scale = 1): string {
  const w = 540 * scale;
  const pillBox = `left:${cx - (163 * scale) / 2}px;top:${top}px;width:${163 * scale}px;height:${50 * scale}px`;
  const chatBox = `left:${cx - w / 2}px;top:${top + (50 + 6) * scale}px;width:${w}px;height:${420 * scale}px`;
  return `
  <div class="glass" style="${pillBox};border-radius:${25 * scale}px"></div>
  <img class="overlay" src="${fileUrl(pill)}" style="${pillBox}">
  <div class="glass" style="${chatBox};border-radius:${16 * scale}px"></div>
  <img class="overlay" id="chat" src="${fileUrl(chat)}" style="${chatBox}">`;
}

function heroHtml(pill: string, chat: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><style>${SCENE_CSS}</style></head><body>
  <div class="stage" style="width:1280px;height:800px">
    ${callWindow(70, 56, 1140, 700, "Intro call · 40-rep sales team")}
    ${overlay(pill, chat, 640, 84)}
  </div></body></html>`;
}

function socialHtml(pill: string, chat: string): string {
  const chip = (t: string) =>
    `<span style="display:inline-block;padding:7px 14px;border-radius:999px;border:1px solid #2a3440;background:rgba(255,255,255,.04);font-size:17px;color:#cbd5e1;margin:0 8px 10px 0">${t}</span>`;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${SCENE_CSS}</style></head><body>
  <div class="stage" style="width:1280px;height:640px">
    <div style="position:absolute;left:72px;top:118px;width:560px">
      <div style="font-size:84px;font-weight:700;letter-spacing:-2.5px;color:#f3f4f6">Fluely</div>
      <div style="font-size:30px;line-height:1.25;font-weight:500;color:#cbd5e1;margin:10px 0 30px">The open-source AI meeting copilot.<br><span style="color:#7dd3e8">Your model. Your keys. Your computer.</span></div>
      <div>${["Live transcript", "Answers on the call", "Notes after", "Bring your own AI", "Runs locally"].map(chip).join("")}</div>
      <div style="margin-top:34px;font-size:16px;color:#7b8794;font-family:ui-monospace,SFMono-Regular,Menlo,monospace">github.com/tmalik22/Fluely · by Trapped Ion Systems</div>
    </div>
    ${overlay(pill, chat, 960, 70, 0.95)}
  </div></body></html>`;
}

/** Animated hero: each recorded chat frame placed in the scene, then encoded with ffmpeg. */
async function makeGif(work: string, out: string, frames: string[], pill: string): Promise<void> {
  if (frames.length === 0) return;
  try {
    await run("ffmpeg", ["-version"]);
  } catch {
    console.log("SKIP  demo.gif (ffmpeg not installed)");
    return;
  }
  const file = path.join(work, "gif-scene.html");
  fs.writeFileSync(file, heroHtml(pill, frames[0]!));
  const win = sceneWindow(1280, 800);
  const sceneFrames: string[] = [];
  try {
    await win.loadFile(file);
    for (const f of frames) {
      await win.webContents.executeJavaScript(
        `new Promise((res) => { const i = document.getElementById("chat"); i.onload = () => i.decode().then(res, res); i.src = ${JSON.stringify(fileUrl(f))}; })`,
        true,
      );
      await sleep(40);
      const img = await win.webContents.capturePage();
      const p = path.join(work, `scene-${String(sceneFrames.length).padStart(4, "0")}.png`);
      fs.writeFileSync(p, img.toPNG());
      sceneFrames.push(p);
    }
  } finally {
    win.destroy();
  }
  // Hold the finished answer for 3 s before looping.
  const last = sceneFrames.at(-1)!;
  for (let i = 0; i < 30; i++) {
    const p = path.join(work, `scene-${String(sceneFrames.length).padStart(4, "0")}.png`);
    fs.copyFileSync(last, p);
    sceneFrames.push(p);
  }
  const gif = path.join(out, "demo.gif");
  await run("ffmpeg", [
    "-y", "-loglevel", "error",
    "-framerate", "10",
    "-i", path.join(work, "scene-%04d.png"),
    "-vf", "scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=160:stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle",
    "-loop", "0",
    gif,
  ]);
  console.log(`SHOT  demo.gif  ${(fs.statSync(gif).size / 1e6).toFixed(1)} MB, ${sceneFrames.length} frames`);
}
