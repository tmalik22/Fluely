// Main process entry. Owns all state and windows, and is the local backend: providers,
// keys, sessions and notes. Audio capture runs in the chat renderer (renderer/lib/audio.ts).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { app } from "electron";
import { APP_ORIGIN, MainToRenderer } from "../shared/ipc.js";
import { desktopCapturer, session as electronSession } from "electron";
import { ChatController } from "./chat.js";
import { Effects } from "./effects.js";
import { refreshKeyPresence, registerIpc } from "./ipc.js";
import { SessionManager } from "./session.js";
import { registerAppProtocol } from "./protocol.js";
import { SharedStateStore, stateFilePath } from "./store.js";
import { WindowManager } from "./windows.js";

// Name the app before anything reads it (menu bar, dock, About panel, and the
// packaged bundle). In dev the macOS permission dialogs still read the Electron.app
// bundle, so they only say "Fluely" once you run a packaged Fluely.app.
app.setName("Fluely");

const selftest = process.argv.find((a) => a.startsWith("--selftest="))?.split("=")[1] ?? null;

if (selftest) {
  // Self-tests run against a throwaway profile so they never touch real prefs.
  app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "copilot-selftest-")));
}

if (!selftest && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  void boot();
}

async function boot(): Promise<void> {
  // Lock navigation down for every webContents: no popups, no leaving the app origin.
  app.on("web-contents-created", (_e, contents) => {
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event, url) => {
      if (!URL.canParse(url) || new URL(url).origin !== APP_ORIGIN) event.preventDefault();
    });
  });

  await app.whenReady();
  registerAppProtocol();

  const store = new SharedStateStore(stateFilePath(app.getPath("userData")));
  const wm = new WindowManager(store);
  const effects = new Effects(store, wm);
  // Reapply invisibility to every window the moment it is (re)created.
  wm.postCreate = effects.reapplyInvisibility;

  const chat = new ChatController(store, wm);
  // Capture runs in the chat window, so that's the renderer asked to flush on session end.
  const sessions = new SessionManager(store, () => wm.send("chat", MainToRenderer.audioFlush));
  registerIpc(store, wm, chat, sessions);

  // Auto-grant the renderer's getDisplayMedia so it can capture system (call) audio.
  // Returns a screen source with loopback audio; the app's own windows are content-
  // protected during capture, so they're excluded from the grab.
  electronSession.defaultSession.setDisplayMediaRequestHandler(
    (_req, callback) => {
      // Denying (an empty answer) makes Electron throw "Video was requested, but no video
      // stream was provided" even though the renderer correctly gets the rejection.
      const deny = () => {
        try {
          callback({});
        } catch {
          /* expected: see above */
        }
      };
      // 0×0 thumbnails: we only need the source id, not a rendered preview.
      desktopCapturer
        .getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } })
        .then(
          ([screenSource]) => {
            if (!screenSource) {
              console.warn("[capture] no screen source (Screen Recording permission?)");
              return deny();
            }
            callback({ video: screenSource, audio: "loopback" });
          },
          (err) => {
            console.warn("[capture] getSources failed:", err instanceof Error ? err.message : err);
            deny();
          },
        );
    },
    { useSystemPicker: false },
  );

  // Electron denies getUserMedia/getDisplayMedia by default — grant media + capture for
  // our own origin (the OS TCC prompt still governs actual hardware access).
  const allowCapture = (permission: string): boolean =>
    permission === "media" || permission === "audioCapture" || permission === "display-capture";
  electronSession.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
    const url = wc?.getURL?.() ?? "";
    callback(allowCapture(permission) && url.startsWith(APP_ORIGIN));
  });
  electronSession.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    return allowCapture(permission) && requestingOrigin === APP_ORIGIN;
  });

  wm.createInitial(store.get());
  effects.apply(store.get(), null);
  store.subscribe(effects.apply);
  // Reflect any stored API keys into state so the dashboard shows "key set".
  refreshKeyPresence(store);
  // A session cut off by a crash/quit: offer the latest for resume, close older ones.
  if (!selftest) sessions.recoverOnBoot();

  app.on("second-instance", () => store.patch({ showDashboard: true }));
  app.on("activate", () => store.patch({ showDashboard: true }));
  app.on("before-quit", () => {
    // Quitting mid-session: save the transcript so it's offered for resume next launch.
    sessions.persistNow();
    wm.quitting = true;
    // Overlay windows are closable:false, which also blocks the close that quit relies on.
    for (const w of wm.all()) w.destroy();
  });
  app.on("will-quit", () => effects.dispose());
  // The app lives in the tray/pill; closing windows never quits it.
  app.on("window-all-closed", () => {});

  if (selftest === "phase1") {
    const { runPhase1SelfTest } = await import("./selftest.js");
    await runPhase1SelfTest({ store, wm, effects });
  } else if (selftest === "invisibility") {
    const { runInvisibilitySelfTest } = await import("./invisibility-selftest.js");
    await runInvisibilitySelfTest({ store, wm, effects });
  } else if (selftest === "providers") {
    const { runProvidersSelfTest } = await import("./providers-selftest.js");
    await runProvidersSelfTest();
  } else if (selftest === "session") {
    const { runSessionSelfTest } = await import("./session-selftest.js");
    await runSessionSelfTest({ store, wm, effects });
  } else if (selftest === "audio") {
    const { runAudioSelfTest } = await import("./audio-selftest.js");
    await runAudioSelfTest({ store, wm, sessions });
  } else if (selftest === "assist") {
    const { runAssistSelfTest } = await import("./assist-selftest.js");
    await runAssistSelfTest({ store, wm, sessions, chat });
  } else if (selftest === "shots") {
    const { runDemoShots } = await import("./demo-shots.js");
    await runDemoShots({ store, wm, sessions, chat });
  }
}
