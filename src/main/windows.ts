// Window creation, positioning and visibility. Windows are created once and then
// only shown/hidden from shared state; UI actions never create or destroy them.
import { BrowserWindow, app, screen, type BrowserWindowConstructorOptions, type Display } from "electron";
import { APP_ORIGIN } from "../shared/ipc.js";
import type { SharedState, SharedStatePatch } from "../shared/state.js";
import { PRELOAD_PATH } from "./paths.js";
import type { SharedStateStore } from "./store.js";

export type WindowKey = "control" | "chat" | "dashboard" | "notification" | "onboarding" | "splash";

// ---- Sizes (DIP) ----
export const CONTROL_SIZE = { width: 163, height: 50 } as const;
export const CONTROL_TOP_OFFSET = 25;
export const CHAT_WIDTH = 540;
export const CHAT_HEIGHT_COLLAPSED = 140;
export const CHAT_HEIGHT_COLLAPSED_INVISIBLE = 152;
// Expanded, the chat is one fixed size; the transcript and the messages scroll inside it.
export const CHAT_HEIGHT_EXPANDED = 420;
export const CHAT_GAP = 6;
export const DASHBOARD_SIZE = { width: 1050, height: 700, minWidth: 800, minHeight: 600 } as const;
export const NOTIFICATION_SIZE = { width: 360, height: 300 } as const;
export const NOTIFICATION_MARGIN = 15;
export const ONBOARDING_SIZE = { width: 1100, height: 720 } as const;
export const SPLASH_SIZE = { width: 320, height: 400 } as const;
export const DISPLAY_CHANGE_DEBOUNCE_MS = 50;

const LOADED_FLAG: Partial<Record<WindowKey, "isControlWindowLoaded" | "isChatWindowLoaded" | "isDashboardWindowLoaded">> = {
  control: "isControlWindowLoaded",
  chat: "isChatWindowLoaded",
  dashboard: "isDashboardWindowLoaded",
};

const isMac = process.platform === "darwin";

function baseWebPreferences(): BrowserWindowConstructorOptions["webPreferences"] {
  return {
    preload: PRELOAD_PATH,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    spellcheck: false,
    backgroundThrottling: false,
  };
}

/** Flags shared by the overlay windows (pill, chat). */
function stealthOptions(): BrowserWindowConstructorOptions {
  return {
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    alwaysOnTop: true,
    ...(isMac ? { type: "panel" } : {}),
    skipTaskbar: true,
    hiddenInMissionControl: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    closable: false,
    hasShadow: false,
  };
}

export class WindowManager {
  readonly windows: Partial<Record<WindowKey, BrowserWindow>> = {};
  quitting = false;
  /** Called right after any window is created, so invisibility is reapplied on recreation. */
  postCreate?: (key: WindowKey, win: BrowserWindow) => void;
  private dragOffset: { x: number; y: number } | null = null;
  private displayTimer: NodeJS.Timeout | null = null;

  constructor(private readonly store: SharedStateStore) {}

  get(key: WindowKey): BrowserWindow | undefined {
    const w = this.windows[key];
    return w && !w.isDestroyed() ? w : undefined;
  }

  all(): BrowserWindow[] {
    return (Object.keys(this.windows) as WindowKey[]).map((k) => this.get(k)).filter((w): w is BrowserWindow => !!w);
  }

  /** Create the window if it doesn't exist yet. Never recreates a live window. */
  ensure(key: WindowKey): BrowserWindow {
    const existing = this.get(key);
    if (existing) return existing;
    const win = new BrowserWindow({ show: false, ...this.optionsFor(key), webPreferences: baseWebPreferences() });
    this.windows[key] = win;
    this.wire(key, win);
    void win.loadURL(`${APP_ORIGIN}/#/${key}`);
    if (key === "control") this.positionControl(this.primaryDisplay());
    if (key === "chat") this.positionChat();
    if (key === "notification") this.positionNotification();
    this.postCreate?.(key, win);
    return win;
  }

  /** Iterate every live window with its key. */
  forEach(fn: (key: WindowKey, win: BrowserWindow) => void): void {
    for (const key of Object.keys(this.windows) as WindowKey[]) {
      const win = this.get(key);
      if (win) fn(key, win);
    }
  }

  createInitial(state: SharedState): void {
    this.ensure("control");
    this.ensure("chat");
    this.ensure("dashboard");
    this.ensure("notification");
    if (!state.finishedOnboarding) this.ensure("onboarding");
    else this.ensure("splash");

    screen.on("display-added", () => this.onDisplaysChanged());
    screen.on("display-removed", () => this.onDisplaysChanged());
    screen.on("display-metrics-changed", () => this.onDisplaysChanged());
  }

  private optionsFor(key: WindowKey): BrowserWindowConstructorOptions {
    switch (key) {
      case "control":
        // min = max: the pill has one size. Its page fills the window, so a resized window
        // shows as a bigger pill.
        return {
          ...stealthOptions(),
          width: CONTROL_SIZE.width,
          height: CONTROL_SIZE.height,
          minWidth: CONTROL_SIZE.width,
          maxWidth: CONTROL_SIZE.width,
          minHeight: CONTROL_SIZE.height,
          maxHeight: CONTROL_SIZE.height,
        };
      case "chat":
        return {
          ...stealthOptions(),
          movable: false,
          width: CHAT_WIDTH,
          height: CHAT_HEIGHT_COLLAPSED,
          minWidth: CHAT_WIDTH,
          maxWidth: CHAT_WIDTH,
          minHeight: CHAT_HEIGHT_COLLAPSED,
          maxHeight: CHAT_HEIGHT_EXPANDED,
        };
      case "dashboard":
        return {
          width: DASHBOARD_SIZE.width,
          height: DASHBOARD_SIZE.height,
          minWidth: DASHBOARD_SIZE.minWidth,
          minHeight: DASHBOARD_SIZE.minHeight,
          center: true,
          title: "Fluely",
          ...(isMac ? { titleBarStyle: "hiddenInset" as const } : {}),
        };
      case "notification":
        return {
          width: NOTIFICATION_SIZE.width,
          height: NOTIFICATION_SIZE.height,
          frame: false,
          transparent: true,
          backgroundColor: "#00000000",
          alwaysOnTop: true,
          ...(isMac ? { type: "panel" } : {}),
          skipTaskbar: true,
          hiddenInMissionControl: true,
          resizable: false,
          minimizable: false,
          maximizable: false,
          fullscreenable: false,
          hasShadow: false,
        };
      case "onboarding":
        return { width: ONBOARDING_SIZE.width, height: ONBOARDING_SIZE.height, resizable: false, center: true, title: "Welcome to Fluely" };
      case "splash":
        return {
          width: SPLASH_SIZE.width,
          height: SPLASH_SIZE.height,
          frame: false,
          alwaysOnTop: true,
          resizable: false,
          center: true,
          transparent: true,
          backgroundColor: "#00000000",
        };
    }
  }

  private wire(key: WindowKey, win: BrowserWindow): void {
    // Forward renderer console to main stdout, so capture/VAD errors are visible in logs.
    win.webContents.on("console-message", (e: unknown, level?: unknown, message?: unknown) => {
      const text =
        e && typeof e === "object" && "message" in e ? (e as { message: string }).message : (message as string);
      if (text) console.log(`[renderer:${key}] ${text}`);
    });

    const flag = LOADED_FLAG[key];
    if (flag) {
      // The renderer reports "loaded" once it has state; any full reload or crash un-reports it.
      win.webContents.on("did-start-navigation", (details) => {
        if (details.isMainFrame && !details.isSameDocument) this.store.patch({ [flag]: false } as SharedStatePatch);
      });
      win.webContents.on("render-process-gone", () => {
        this.store.patch({ [flag]: false } as SharedStatePatch);
        if (!this.quitting) void win.webContents.reload();
      });
    }

    if (key === "control" || key === "chat" || key === "notification") {
      // Overlays are sized by this class only. Refuse a resize by hand (macOS reports those
      // here even for a window created with resizable: false)…
      win.on("will-resize", (e, to) => {
        e.preventDefault();
        console.warn(`[window:${key}] refused a manual resize to ${to.width}x${to.height}`);
      });
    }
    if (key === "control") {
      // …and undo one that got through some other way (another app, the system).
      win.on("resize", () => {
        const b = win.getBounds();
        if (b.width === CONTROL_SIZE.width && b.height === CONTROL_SIZE.height) return;
        console.warn(`[window:control] was resized to ${b.width}x${b.height} (dragging: ${this.dragOffset !== null}); restoring`);
        win.setBounds({ x: b.x, y: b.y, width: CONTROL_SIZE.width, height: CONTROL_SIZE.height });
        this.positionChat();
      });
    }

    win.on("close", (e) => {
      if (this.quitting) return;
      if (key === "dashboard") {
        e.preventDefault();
        this.store.patch({ showDashboard: false });
      } else if (key === "onboarding" || key === "splash") {
        app.quit();
      } else {
        e.preventDefault();
      }
    });
  }

  // ---- Positioning ----

  private primaryDisplay(): Display {
    return screen.getPrimaryDisplay();
  }

  positionControl(display: Display): void {
    const control = this.get("control");
    if (!control) return;
    const x = Math.round(display.bounds.x + (display.bounds.width - CONTROL_SIZE.width) / 2);
    const y = display.workArea.y + CONTROL_TOP_OFFSET;
    control.setBounds({ x, y, width: CONTROL_SIZE.width, height: CONTROL_SIZE.height });
    this.positionChat();
  }

  positionChat(): void {
    const control = this.get("control");
    const chat = this.get("chat");
    if (!control || !chat) return;
    const c = control.getBounds();
    const [, h = CHAT_HEIGHT_COLLAPSED] = chat.getSize();
    const wa = screen.getDisplayMatching(c).workArea;
    let y = c.y + c.height + CHAT_GAP;
    // No room under the pill (it sits near the bottom edge): open the chat above it instead.
    if (y + h > wa.y + wa.height && c.y - CHAT_GAP - h >= wa.y) y = c.y - CHAT_GAP - h;
    const at = clampToArea({ x: Math.round(c.x + (CONTROL_SIZE.width - CHAT_WIDTH) / 2), y, width: CHAT_WIDTH, height: h }, wa);
    chat.setPosition(at.x, at.y);
  }

  positionNotification(): void {
    const win = this.get("notification");
    if (!win) return;
    const wa = this.primaryDisplay().workArea;
    win.setPosition(wa.x + wa.width - NOTIFICATION_SIZE.width - NOTIFICATION_MARGIN, wa.y + NOTIFICATION_MARGIN);
  }

  private onDisplaysChanged(): void {
    if (this.displayTimer) clearTimeout(this.displayTimer);
    this.displayTimer = setTimeout(() => {
      this.displayTimer = null;
      const control = this.get("control");
      const display = control ? screen.getDisplayMatching(control.getBounds()) : this.primaryDisplay();
      this.positionControl(display);
      this.positionNotification();
    }, DISPLAY_CHANGE_DEBOUNCE_MS);
  }

  // ---- Dragging the pill (chat follows) ----

  dragControl(start: boolean): void {
    const control = this.get("control");
    if (!control) return;
    const cursor = screen.getCursorScreenPoint();
    const [wx = 0, wy = 0] = control.getPosition();
    if (start || !this.dragOffset) {
      this.dragOffset = { x: cursor.x - wx, y: cursor.y - wy };
      return;
    }
    this.moveControlTo(cursor.x - this.dragOffset.x, cursor.y - this.dragOffset.y);
  }

  endDrag(): void {
    this.dragOffset = null;
  }

  moveControlTo(x: number, y: number): void {
    const control = this.get("control");
    if (!control) return;
    // Keep the whole pill inside the work area. It floats below the Dock and the menu bar,
    // so a pill dragged under either can't be clicked or dragged back.
    const want = { x: Math.round(x), y: Math.round(y), width: CONTROL_SIZE.width, height: CONTROL_SIZE.height };
    const at = clampToArea(want, screen.getDisplayMatching(want).workArea);
    control.setBounds({ x: at.x, y: at.y, width: CONTROL_SIZE.width, height: CONTROL_SIZE.height });
    this.positionChat();
  }

  // ---- Chat height ----

  chatHeightFor(state: SharedState): number {
    if (state.chatWindowIsExpanded) return CHAT_HEIGHT_EXPANDED;
    return state.isInvisible ? CHAT_HEIGHT_COLLAPSED_INVISIBLE : CHAT_HEIGHT_COLLAPSED;
  }

  applyChatSize(state: SharedState): void {
    const chat = this.get("chat");
    if (!chat) return;
    const height = this.chatHeightFor(state);
    const [w, h] = chat.getSize();
    if (w === CHAT_WIDTH && h === height) return;
    chat.setResizable(true);
    chat.setSize(CHAT_WIDTH, height);
    chat.setResizable(false);
    // A taller chat may no longer fit where it was (and one above the pill grows upward).
    this.positionChat();
  }

  // ---- Visibility ----

  setVisible(key: WindowKey, visible: boolean, opts: { focus?: boolean } = {}): void {
    const win = visible ? this.ensure(key) : this.get(key);
    if (!win) return;
    if (visible && !win.isVisible()) {
      if (opts.focus) win.show();
      else win.showInactive();
    } else if (!visible && win.isVisible()) {
      win.hide();
    }
  }

  broadcast(channel: string, ...args: unknown[]): void {
    for (const w of this.all()) w.webContents.send(channel, ...args);
  }

  send(key: WindowKey, channel: string, ...args: unknown[]): void {
    this.get(key)?.webContents.send(channel, ...args);
  }
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

type Rect = { x: number; y: number; width: number; height: number };

/** The top-left that keeps `rect` wholly inside `area` (pinned to its top-left if it can't fit). */
function clampToArea(rect: Rect, area: Rect): { x: number; y: number } {
  return {
    x: clamp(rect.x, area.x, Math.max(area.x, area.x + area.width - rect.width)),
    y: clamp(rect.y, area.y, Math.max(area.y, area.y + area.height - rect.height)),
  };
}
