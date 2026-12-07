// `npm run selftest:phase1` — checks the phase-1 acceptance criteria in a real Electron
// process against a throwaway profile, then exits non-zero on any failure.
import fs from "node:fs";
import path from "node:path";
import { BrowserWindow, app, screen } from "electron";
import { RendererToMain } from "../shared/ipc.js";
import { DEFAULT_PERSISTED, appReady, phase } from "../shared/state.js";
import type { Effects } from "./effects.js";
import { PRELOAD_PATH } from "./paths.js";
import { loadPersisted, stateFilePath, type SharedStateStore } from "./store.js";
import {
  CHAT_GAP,
  CHAT_HEIGHT_COLLAPSED,
  CHAT_HEIGHT_COLLAPSED_INVISIBLE,
  CHAT_HEIGHT_EXPANDED,
  CHAT_WIDTH,
  CONTROL_SIZE,
  CONTROL_TOP_OFFSET,
  type WindowManager,
} from "./windows.js";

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

const IPC_PROBE = `window.bridge.invoke(${JSON.stringify(RendererToMain.getSharedState)}).then(() => "accepted", (e) => "rejected: " + e.message)`;

export async function runPhase1SelfTest({ store, wm, effects }: Ctx): Promise<void> {
  const vis = (k: Parameters<WindowManager["get"]>[0]) => !!wm.get(k)?.isVisible();

  try {
    const ready = await waitFor(() => appReady(store.get()), 15_000);
    check("control, chat and dashboard renderers report loaded", ready);
    await sleep(200);

    check("fresh profile starts in onboarding", phase(store.get()) === "onboarding" && vis("onboarding") && !vis("control"));

    store.patch({ finishedOnboarding: true });
    await sleep(300);
    check("phase becomes app after onboarding", phase(store.get()) === "app");
    check("onboarding window hidden", !vis("onboarding"));
    check("control pill visible", vis("control"));
    check("chat visible", vis("chat"));
    check("dashboard visible", vis("dashboard"));

    // Geometry
    const display = screen.getPrimaryDisplay();
    const cb = wm.get("control")!.getBounds();
    const expectX = Math.round(display.bounds.x + (display.bounds.width - CONTROL_SIZE.width) / 2);
    const expectY = display.workArea.y + CONTROL_TOP_OFFSET;
    check(
      "control is 163x50 centred at workArea.y + 25",
      cb.width === CONTROL_SIZE.width && cb.height === CONTROL_SIZE.height && cb.x === expectX && cb.y === expectY,
      JSON.stringify(cb),
    );
    const chatAt = () => wm.get("chat")!.getBounds();
    const chatFollows = () => {
      const c = wm.get("control")!.getBounds();
      const h = chatAt();
      return h.x === Math.round(c.x + (CONTROL_SIZE.width - CHAT_WIDTH) / 2) && h.y === c.y + c.height + CHAT_GAP;
    };
    check("chat is 540x140 below the pill", chatAt().width === CHAT_WIDTH && chatAt().height === CHAT_HEIGHT_COLLAPSED && chatFollows(), JSON.stringify(chatAt()));

    // Shortcut toggles chat
    check("toggle-chat shortcut registered", effects.isShortcutRegistered("toggleChat"));
    effects.runShortcut("toggleChat");
    await sleep(150);
    check("toggle-chat hides chat, pill stays", !store.get().showChat && !vis("chat") && vis("control"));
    effects.runShortcut("toggleChat");
    await sleep(150);
    check("toggle-chat shows chat again", store.get().showChat && vis("chat"));

    // Dragging the pill moves the chat with it
    wm.moveControlTo(cb.x + 40, cb.y + 30);
    check("chat follows the pill when dragged", chatFollows(), JSON.stringify(chatAt()));

    // Dragging past an edge keeps the pill reachable, and the chat stays on screen
    const wa = display.workArea;
    const inside = (r: { x: number; y: number; width: number; height: number }) =>
      r.x >= wa.x && r.y >= wa.y && r.x + r.width <= wa.x + wa.width && r.y + r.height <= wa.y + wa.height;
    wm.moveControlTo(cb.x, wa.y + wa.height + 500);
    const low = wm.get("control")!.getBounds();
    check("pill dragged below the screen stops at the bottom of the work area", low.y === wa.y + wa.height - CONTROL_SIZE.height, JSON.stringify(low));
    check("chat opens above a pill at the bottom", inside(chatAt()) && chatAt().y + chatAt().height + CHAT_GAP === low.y, JSON.stringify(chatAt()));
    wm.moveControlTo(wa.x - 500, wa.y - 500);
    check("pill dragged off the top-left stays on screen", inside(wm.get("control")!.getBounds()) && inside(chatAt()), JSON.stringify(chatAt()));
    wm.positionControl(display);

    // Nothing can leave the pill at another size
    const pill = wm.get("control")!;
    pill.setBounds({ ...pill.getBounds(), width: 199, height: 305 });
    await sleep(150);
    const kept = pill.getBounds();
    check("the pill keeps its size when something resizes its window", kept.width === CONTROL_SIZE.width && kept.height === CONTROL_SIZE.height, JSON.stringify(kept));
    check("the pill can't be resized by hand", !pill.isResizable() && pill.getMinimumSize().join() === pill.getMaximumSize().join(), `${pill.getMinimumSize()} / ${pill.getMaximumSize()}`);

    // Chat sizing
    store.patch({ chatWindowIsExpanded: true });
    check("expanded chat is a fixed 540x420", chatAt().height === CHAT_HEIGHT_EXPANDED && chatAt().width === CHAT_WIDTH, JSON.stringify(chatAt()));
    store.patch({ chatWindowIsExpanded: false, isInvisible: true });
    check("collapsed chat is 152 while invisible", chatAt().height === CHAT_HEIGHT_COLLAPSED_INVISIBLE);
    store.patch({ isInvisible: false });
    check("collapsed chat is 140 otherwise", chatAt().height === CHAT_HEIGHT_COLLAPSED);

    // Dashboard close hides
    wm.get("dashboard")!.close();
    await sleep(150);
    const dash = wm.get("dashboard");
    check("closing dashboard hides it (window kept, app alive)", !!dash && !dash.isDestroyed() && !dash.isVisible() && !store.get().showDashboard);
    store.patch({ showDashboard: true });
    await sleep(150);
    check("showDashboard=true shows it again", vis("dashboard"));

    // Optional: SELFTEST_SHOTS_DIR=<dir> saves a PNG of each visible window for eyeballing.
    const shotsDir = process.env.SELFTEST_SHOTS_DIR;
    if (shotsDir) {
      fs.mkdirSync(shotsDir, { recursive: true });
      store.patch({ notification: { id: "shot", title: "Design review", body: "Starts in 2 minutes · 4 people" } });
      await sleep(400);
      for (const key of ["control", "chat", "dashboard", "notification"] as const) {
        const img = await wm.get(key)!.webContents.capturePage();
        fs.writeFileSync(path.join(shotsDir, `${key}.png`), img.toPNG());
      }
      store.patch({ notification: null });
    }

    // Persistence
    store.patch({ theme: "dark", smartMode: true, screenUse: "off" });
    const file = stateFilePath(app.getPath("userData"));
    const reloaded = loadPersisted(file);
    check(
      "state file round-trips prefs",
      reloaded.finishedOnboarding && reloaded.theme === "dark" && reloaded.smartMode && reloaded.screenUse === "off",
    );
    check("no leftover .tmp after atomic write", !fs.existsSync(`${file}.tmp`));
    const bad = path.join(app.getPath("userData"), "corrupt.json");
    fs.writeFileSync(bad, "{ not json");
    const reset1 = loadPersisted(bad, () => {});
    fs.writeFileSync(bad, JSON.stringify({ theme: "purple" }));
    const reset2 = loadPersisted(bad, () => {});
    check(
      "bad JSON / bad schema reset to defaults",
      JSON.stringify(reset1) === JSON.stringify(DEFAULT_PERSISTED) && JSON.stringify(reset2) === JSON.stringify(DEFAULT_PERSISTED),
    );

    // Dashboard presets: moving to a different endpoint must not carry the old model name
    // along ("llama3.1" from the Ollama default means nothing to another server).
    store.patch({ providers: { ...store.get().providers, activeChat: "openai-compat" } });
    await sleep(300); // the dashboard re-renders with the OpenAI-compatible fields
    const clickedPreset = await wm
      .get("dashboard")!
      .webContents.executeJavaScript(
        `(() => { const b = [...document.querySelectorAll("button")].find((x) => x.textContent === "LM Studio"); b?.click(); return !!b; })()`,
        true,
      );
    await waitFor(() => store.get().providers.openaiCompat.label === "LM Studio", 3_000);
    const oc = store.get().providers.openaiCompat;
    check(
      "a preset for another endpoint fills in the URL and clears the old model",
      clickedPreset === true && oc.baseUrl === "http://localhost:1234/v1" && oc.model === "" && oc.deepModel === "",
      JSON.stringify(oc),
    );

    // IPC origin check
    const fromApp = await wm.get("chat")!.webContents.executeJavaScript(IPC_PROBE);
    check("IPC from app origin accepted", fromApp === "accepted", String(fromApp));

    const badPatch = await wm
      .get("chat")!
      .webContents.executeJavaScript(
        `window.bridge.invoke(${JSON.stringify(RendererToMain.patchSharedState)}, { bogus: 1 }).then(() => "accepted", (e) => "rejected: " + e.message)`,
      );
    check("patch with unknown keys rejected", String(badPatch).includes("Invalid state patch"), String(badPatch).slice(0, 80));

    const foreign = new BrowserWindow({
      show: false,
      webPreferences: { preload: PRELOAD_PATH, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    await foreign.loadURL("data:text/html,<p>foreign</p>");
    const fromForeign = await foreign.webContents.executeJavaScript(IPC_PROBE);
    check("IPC from a foreign origin throws", String(fromForeign).includes("Rejected IPC sender"), String(fromForeign));
    foreign.destroy();
  } catch (err) {
    check("self-test crashed", false, err instanceof Error ? err.stack : String(err));
  }

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);

  // Quitting must work even with closable:false overlay windows.
  const fallback = setTimeout(() => {
    console.log("FAIL  app.quit() did not finish within 5 s");
    app.exit(1);
  }, 5_000);
  app.once("will-quit", (e) => {
    e.preventDefault();
    clearTimeout(fallback);
    console.log("PASS  app.quit() closes every window");
    app.exit(failed ? 1 : 0);
  });
  app.quit();
}
