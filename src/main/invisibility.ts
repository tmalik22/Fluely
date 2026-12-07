// Invisibility as a per-window property. Content protection is the real
// mechanism: on macOS it sets NSWindowSharingType = none; on Windows it sets
// SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE). Both exclude the window from
// the OS capture pipeline, so screen-share and screen-recording that go through
// that pipeline don't see it. This is capture-exclusion, not stealth from the
// machine: window enumeration, process lists, hardware capture cards and a camera
// pointed at the screen all still see it. See README.
import { desktopCapturer, screen, type BrowserWindow } from "electron";
import type { SharedState } from "../shared/state.js";
import type { SharedStateStore } from "./store.js";
import type { WindowKey } from "./windows.js";

const isMac = process.platform === "darwin";

/** Windows that behave as always-on-top overlays (vs. the normal app windows). */
const OVERLAY_KEYS: ReadonlySet<WindowKey> = new Set(["control", "chat", "notification", "splash"]);

/** Protection is on while the user is invisible, and always during a screenshot. */
export function protectionActive(s: SharedState): boolean {
  return s.isInvisible || s.isCapturingScreenshot;
}

/** Apply the invisibility-related flags to one window. Idempotent; safe to re-run. */
export function applyWindowInvisibility(key: WindowKey, win: BrowserWindow, s: SharedState): void {
  if (win.isDestroyed()) return;
  const protect = protectionActive(s);

  // The core: exclude from capture.
  win.setContentProtection(protect);

  // Keep the whole app out of the taskbar/switcher while hidden.
  win.setSkipTaskbar(s.isInvisible || OVERLAY_KEYS.has(key));

  if (OVERLAY_KEYS.has(key)) {
    // Float above full-screen apps and follow the user across spaces.
    win.setAlwaysOnTop(true, "screen-saver");
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    // When asked, don't steal key focus from the meeting app while hidden.
    win.setFocusable(!(s.isInvisible && s.noFocusWhenInvisible));
    if (isMac) win.setHiddenInMissionControl(true);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const MAX_EDGE = 1920;
const CAPTURE_RETRIES = 3;
const RETRY_DELAY_MS = 500;

// Vision APIs cap a single image at ~5 MB. A busy full-resolution screen can blow past
// that as PNG, so those fall back to JPEG.
const MAX_PNG_BYTES = 3_500_000;
const JPEG_QUALITY = 85;

export type Screenshot = { dataBase64: string; contentType: "image/png" | "image/jpeg"; width: number; height: number };

/**
 * Capture a screen with the app's own windows excluded. The caller must have set
 * `isCapturingScreenshot` first (so effects turned content protection on for every
 * window) and waited for the compositor to settle; this just grabs and encodes.
 */
export async function captureScreenExcludingSelf(displayId?: number): Promise<Screenshot> {
  const display =
    (displayId != null && screen.getAllDisplays().find((d) => d.id === displayId)) || screen.getPrimaryDisplay();
  const sf = display.scaleFactor || 1;
  const full = { width: Math.round(display.size.width * sf), height: Math.round(display.size.height * sf) };

  let lastErr: unknown;
  for (let attempt = 0; attempt < CAPTURE_RETRIES; attempt++) {
    try {
      const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: full });
      const src = sources.find((s) => String(s.display_id) === String(display.id)) ?? sources[0];
      if (!src || src.thumbnail.isEmpty()) {
        throw new Error("empty capture — grant Screen Recording permission (System Settings → Privacy & Security)");
      }
      let img = src.thumbnail;
      let { width, height } = img.getSize();
      const longest = Math.max(width, height);
      if (longest > MAX_EDGE) {
        const scale = MAX_EDGE / longest;
        width = Math.round(width * scale);
        height = Math.round(height * scale);
        img = img.resize({ width, height });
      }
      const png = img.toPNG();
      if (png.length <= MAX_PNG_BYTES) return { dataBase64: png.toString("base64"), contentType: "image/png", width, height };
      return { dataBase64: img.toJPEG(JPEG_QUALITY).toString("base64"), contentType: "image/jpeg", width, height };
    } catch (err) {
      lastErr = err;
      await sleep(RETRY_DELAY_MS);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("screenshot failed");
}

/** How long to let the compositor apply the protection change before capturing. */
export const COMPOSITOR_SETTLE_MS = 600;

let capturesInProgress = 0;

/**
 * Screenshot with every app window excluded: forces content protection on (via the
 * `isCapturingScreenshot` flag, which effects apply to all windows), waits for the
 * compositor when protection wasn't already on, captures, then restores.
 */
export async function captureWithAppExcluded(store: SharedStateStore, displayId?: number): Promise<Screenshot> {
  const alreadyProtected = store.get().isInvisible;
  capturesInProgress++;
  store.patch({ isCapturingScreenshot: true });
  try {
    if (!alreadyProtected) await sleep(COMPOSITOR_SETTLE_MS);
    return await captureScreenExcludingSelf(displayId);
  } finally {
    if (--capturesInProgress === 0) store.patch({ isCapturingScreenshot: false });
  }
}
