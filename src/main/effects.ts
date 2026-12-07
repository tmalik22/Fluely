// After every state change: recompute and apply theme, dock, tray, session timer, windows,
// invisibility and shortcuts, then broadcast the new state to every window. (Audio capture
// follows `session` too, but in the chat renderer: see renderer/routes/Chat.tsx.)
import { app, globalShortcut, nativeTheme } from "electron";
import { MainToRenderer } from "../shared/ipc.js";
import {
  SHORTCUT_ACTIONS,
  phase,
  shouldShowChat,
  shouldShowControl,
  shouldShowDashboard,
  shouldShowNotification,
  type SharedState,
  type ShortcutAction,
} from "../shared/state.js";
import { applyWindowInvisibility } from "./invisibility.js";
import type { SharedStateStore } from "./store.js";
import { TrayController } from "./tray.js";
import type { WindowKey, WindowManager } from "./windows.js";
import type { BrowserWindow } from "electron";

export const SESSION_INACTIVITY_MS = 600_000;
/** Scroll step for the chat scroll shortcuts (one wheel notch). */
export const CHAT_SCROLL_STEP = 120;

/** Shortcuts that only make sense while the chat is on screen. */
const CHAT_ONLY: ReadonlySet<ShortcutAction> = new Set(["submitChat", "clearChat", "scrollChatUp", "scrollChatDown", "typeAnswer"]);

export class Effects {
  readonly tray: TrayController;
  private registered = new Map<string, ShortcutAction>();
  private dockVisible: boolean | null = null;
  private inactivityTimer: NodeJS.Timeout | null = null;
  private inactivityKey: string | null = null;

  constructor(
    private readonly store: SharedStateStore,
    private readonly wm: WindowManager,
  ) {
    this.tray = new TrayController({
      openDashboard: () => this.store.patch({ showDashboard: true }),
      toggleChat: () => this.toggleChat(),
      quit: () => app.quit(),
    });
  }

  apply = (next: SharedState, prev: SharedState | null): void => {
    nativeTheme.themeSource = next.theme;
    this.applyDock(next);
    this.tray.setVisible(phase(next) === "app" && !next.isInvisible);
    this.applySessionTimer(next);
    this.applyWindows(next, prev);
    this.applyInvisibility(next);
    this.applyShortcuts(next);

    this.wm.broadcast(MainToRenderer.sharedStateUpdated, next);
    if (prev && prev.notification?.id !== next.notification?.id) {
      this.wm.broadcast(MainToRenderer.notificationChanged, next.notification);
    }
  };

  // ---- dock (macOS) ----
  private applyDock(s: SharedState): void {
    if (!app.dock) return;
    const visible = !s.isInvisible && (phase(s) === "onboarding" || shouldShowDashboard(s));
    if (visible === this.dockVisible) return;
    this.dockVisible = visible;
    if (visible) void app.dock.show();
    else app.dock.hide();
  }

  // ---- inactivity timer ----
  private applySessionTimer(s: SharedState): void {
    if (!s.session) {
      this.clearInactivity();
      return;
    }
    // Only transcript lines count as activity: chat turns live in the chat renderer, not
    // in shared state, so typing questions alone doesn't hold the session open.
    const key = `${s.session.id}|${s.session.transcript.length}`;
    if (key === this.inactivityKey) return;
    this.clearInactivity();
    this.inactivityKey = key;
    this.inactivityTimer = setTimeout(() => {
      this.inactivityTimer = null;
      this.store.patch({ showChat: false, showDashboard: true, showSessionInactivityModal: true });
    }, SESSION_INACTIVITY_MS);
  }

  private clearInactivity(): void {
    if (this.inactivityTimer) clearTimeout(this.inactivityTimer);
    this.inactivityTimer = null;
    this.inactivityKey = null;
  }

  // ---- windows ----
  private applyWindows(s: SharedState, prev: SharedState | null): void {
    const p = phase(s);
    this.wm.applyChatSize(s);
    this.wm.setVisible("onboarding", p === "onboarding", { focus: true });
    this.wm.setVisible("splash", p === "splash");
    this.wm.setVisible("control", shouldShowControl(s));
    this.wm.setVisible("chat", shouldShowChat(s));
    this.wm.setVisible("dashboard", shouldShowDashboard(s), { focus: !!prev && !prev.showDashboard });
    this.wm.setVisible("notification", shouldShowNotification(s));
  }

  // ---- invisibility: applied to every window, every change ----
  private applyInvisibility(s: SharedState): void {
    this.wm.forEach((key, win) => applyWindowInvisibility(key, win, s));
  }

  /** Reapply to a single window right after it is (re)created. */
  reapplyInvisibility = (key: WindowKey, win: BrowserWindow): void => {
    applyWindowInvisibility(key, win, this.store.get());
  };

  // ---- global shortcuts ----
  private applyShortcuts(s: SharedState): void {
    const want = new Map<string, ShortcutAction>();
    if (phase(s) === "app") {
      for (const action of SHORTCUT_ACTIONS) {
        if (CHAT_ONLY.has(action) && !shouldShowChat(s)) continue;
        const accel = s.shortcuts[action];
        if (accel) want.set(accel, action);
      }
    }
    for (const [accel, action] of this.registered) {
      if (want.get(accel) !== action) {
        globalShortcut.unregister(accel);
        this.registered.delete(accel);
      }
    }
    for (const [accel, action] of want) {
      if (this.registered.has(accel)) continue;
      try {
        const ok = globalShortcut.register(accel, () => this.runShortcut(action));
        if (ok) this.registered.set(accel, action);
        else console.warn(`[shortcuts] ${accel} is taken by another app`);
      } catch (err) {
        console.warn(`[shortcuts] invalid accelerator ${accel}`, err);
      }
    }
  }

  isShortcutRegistered(action: ShortcutAction): boolean {
    return [...this.registered.values()].includes(action);
  }

  runShortcut(action: ShortcutAction): void {
    const s = this.store.get();
    switch (action) {
      case "toggleChat":
        return this.toggleChat();
      case "submitChat":
        return this.wm.send("chat", MainToRenderer.chatSubmit);
      case "clearChat":
        return this.wm.send("chat", MainToRenderer.chatClearInput);
      case "scrollChatUp":
        return this.wm.send("chat", MainToRenderer.chatScroll, { deltaY: -CHAT_SCROLL_STEP });
      case "scrollChatDown":
        return this.wm.send("chat", MainToRenderer.chatScroll, { deltaY: CHAT_SCROLL_STEP });
      case "toggleSession":
        return this.wm.broadcast(s.session ? MainToRenderer.controlEndSession : MainToRenderer.controlStartSession);
      case "typeAnswer":
        return this.wm.send("chat", MainToRenderer.chatTypeAnswer);
    }
  }

  toggleChat(): void {
    const next = this.store.patch((s) => ({ showChat: !s.showChat }));
    if (shouldShowChat(next)) {
      const canFocus = !(next.isInvisible && next.noFocusWhenInvisible);
      if (canFocus) this.wm.get("chat")?.focus();
      this.wm.send("chat", MainToRenderer.chatFocusInput);
    } else {
      this.wm.send("chat", MainToRenderer.chatBlurInput);
    }
  }

  dispose(): void {
    globalShortcut.unregisterAll();
    this.registered.clear();
    this.clearInactivity();
  }
}
