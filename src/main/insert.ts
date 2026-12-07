// Put an answer where the user needs it: copy it, or type it into the app they're in.
// "Type" goes through the clipboard (paste) rather than one keystroke per character: it's
// instant, keeps Unicode and newlines intact, and works in any text field. The clipboard
// is restored afterwards.
import { execFile } from "node:child_process";
import { clipboard, systemPreferences, type ClipboardItem } from "electron";
import type { WindowManager } from "./windows.js";

const isMac = process.platform === "darwin";
const isWin = process.platform === "win32";

/** Give focus back to the app under the overlay before pasting. */
const REFOCUS_MS = 150;
/** Wait for the target app to read the clipboard before restoring the old contents. */
const RESTORE_MS = 600;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type InsertResult = { ok: true } | { ok: false; message: string };

export function copyText(text: string): Promise<void> {
  return clipboard.writeText(text);
}

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: 10_000 }, (err, _stdout, stderr) => {
      if (err) reject(new Error(stderr.trim() || err.message));
      else resolve();
    });
  });
}

/** Send the platform's paste keystroke to whatever app has keyboard focus. */
async function sendPaste(): Promise<void> {
  if (isMac) {
    // Release modifiers first: when this runs from ⌘⇧↵ the user may still be holding
    // Shift, which would turn ⌘V into ⌘⇧V (a different command in many apps).
    await run("osascript", [
      "-e",
      'tell application "System Events"\nkey up {shift, option, control}\nkeystroke "v" using command down\nend tell',
    ]);
  } else if (isWin) {
    await run("powershell", [
      "-NoProfile",
      "-Command",
      "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^v')",
    ]);
  } else {
    await run("xdotool", ["key", "--clearmodifiers", "ctrl+v"]);
  }
}

/**
 * Type `text` into the focused field of the app the user is in. On macOS this needs the
 * Accessibility permission (System Events sends the keystroke on Fluely's behalf); without
 * it the OS prompt is shown and an explanation returned.
 */
export async function typeIntoFocusedApp(wm: WindowManager, text: string): Promise<InsertResult> {
  if (isMac && !systemPreferences.isTrustedAccessibilityClient(false)) {
    systemPreferences.isTrustedAccessibilityClient(true); // shows the macOS prompt
    return {
      ok: false,
      message: "Allow Fluely in System Settings → Privacy & Security → Accessibility, then try again.",
    };
  }

  // The overlay may hold keyboard focus (the user just clicked it). Drop it so the paste
  // lands in the app underneath.
  for (const key of ["chat", "control"] as const) {
    const win = wm.get(key);
    if (win?.isFocused()) win.blur();
  }
  await sleep(REFOCUS_MS);

  // Saved whole (text, images, rich formats) so the user's clipboard comes back intact.
  const previous: ClipboardItem[] = await clipboard.read().catch(() => []);
  await clipboard.writeText(text);
  try {
    await sendPaste();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      message: isMac || isWin ? `Couldn't type it: ${detail}` : `Couldn't type it (needs xdotool): ${detail}`,
    };
  } finally {
    await sleep(RESTORE_MS);
    // Only restore if nothing else replaced the clipboard in the meantime.
    if ((await clipboard.readText().catch(() => "")) === text) {
      try {
        if (previous.length) await clipboard.write(previous);
        else clipboard.clear();
      } catch {
        /* the answer stays on the clipboard; harmless */
      }
    }
  }
  return { ok: true };
}
