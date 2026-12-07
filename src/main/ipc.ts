// IPC surface. Every listener checks that the calling frame is the app origin, and every
// payload is Zod-validated before it reaches the session, chat or key store.
import { app, desktopCapturer, ipcMain, shell, systemPreferences, type IpcMainEvent, type IpcMainInvokeEvent, type WebFrameMain } from "electron";
import { z } from "zod";
import { CHAT_MAX_MESSAGES, CHAT_MESSAGE_MAX, CHAT_SYSTEM_MAX } from "../shared/chatLimits.js";
import { APP_ORIGIN, RendererToMain, type ChatStartResult, type ListModelsResult, type PermissionKind } from "../shared/ipc.js";
import { RendererPatchSchema, type PermissionStatus, type SharedState } from "../shared/state.js";
import { PROVIDER_KEY_SLOTS, secretName, type ProviderKeySlot } from "../shared/providers.js";
import type { ChatController } from "./chat.js";
import type { SessionManager } from "./session.js";
import { copyText, typeIntoFocusedApp } from "./insert.js";
import { captureWithAppExcluded } from "./invisibility.js";
import { listCompatModels } from "./providers/index.js";
import { deleteSecret, hasSecret, setSecret } from "./secrets.js";
import type { SharedStateStore } from "./store.js";
import type { WindowManager } from "./windows.js";

/** Recompute which provider slots have a key and mirror it into shared state. */
export function refreshKeyPresence(store: SharedStateStore): void {
  store.patch({
    providerKeyPresent: {
      anthropic: hasSecret(secretName("anthropic")),
      openaiCompat: hasSecret(secretName("openaiCompat")),
      transcription: hasSecret(secretName("transcription")),
    },
  });
}

export function assertSender(frame: WebFrameMain | null | undefined): void {
  if (!frame || !URL.canParse(frame.url)) throw new Error("Rejected IPC sender");
  if (new URL(frame.url).origin !== APP_ORIGIN) throw new Error("Rejected IPC sender");
}

type InvokeHandler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;
type SendHandler = (event: IpcMainEvent, ...args: unknown[]) => void;

function handle(channel: string, fn: InvokeHandler): void {
  ipcMain.handle(channel, (event, ...args) => {
    assertSender(event.senderFrame);
    return fn(event, ...args);
  });
}

function on(channel: string, fn: SendHandler): void {
  ipcMain.on(channel, (event, ...args) => {
    try {
      assertSender(event.senderFrame);
      fn(event, ...args);
    } catch (err) {
      console.warn(`[ipc] ${channel}:`, err instanceof Error ? err.message : err);
    }
  });
}

const DragPayload = z.object({ start: z.boolean().optional() }).optional();
const PermissionKindSchema = z.enum(["microphone", "screen", "accessibility"]);
const SessionIdSchema = z.string().min(1).max(200);
const DisplayIdSchema = z.number().int().optional();
const ProviderSlotSchema = z.enum(PROVIDER_KEY_SLOTS);
const SetKeySchema = z.object({ slot: ProviderSlotSchema, key: z.string().min(1).max(500) });
const ChatRoleSchema = z.enum(["user", "assistant"]);
const ChatStartSchema = z.object({
  streamId: z.string().min(1).max(200),
  system: z.string().max(CHAT_SYSTEM_MAX).optional(),
  messages: z
    .array(z.object({ role: ChatRoleSchema, content: z.string().max(CHAT_MESSAGE_MAX) }))
    .min(1)
    .max(CHAT_MAX_MESSAGES),
});
const StreamIdSchema = z.object({ streamId: z.string().min(1).max(200) });
const SessionStartSchema = z.object({ language: z.string().max(20).optional() }).optional();
const InsertTextSchema = z.string().min(1).max(100_000);
const TranscribeSegmentSchema = z.object({
  role: z.enum(["me", "them"]),
  wavBase64: z.string().min(1).max(20_000_000),
  relativeMs: z.number().finite().nonnegative(),
});

const isMac = process.platform === "darwin";

function mapMediaStatus(status: string): PermissionStatus {
  if (status === "granted") return "granted";
  if (status === "denied" || status === "restricted") return "denied";
  return "unknown";
}

function readPermissions(): SharedState["permissions"] {
  if (isMac) {
    return {
      microphone: mapMediaStatus(systemPreferences.getMediaAccessStatus("microphone")),
      screen: mapMediaStatus(systemPreferences.getMediaAccessStatus("screen")),
      accessibility: systemPreferences.isTrustedAccessibilityClient(false) ? "granted" : "denied",
    };
  }
  if (process.platform === "win32") {
    return {
      microphone: mapMediaStatus(systemPreferences.getMediaAccessStatus("microphone")),
      screen: "granted",
      accessibility: "granted",
    };
  }
  return { microphone: "granted", screen: "granted", accessibility: "granted" };
}

async function askForAccess(kind: PermissionKind): Promise<void> {
  if (!isMac) return;
  if (kind === "microphone") {
    await systemPreferences.askForMediaAccess("microphone");
  } else if (kind === "screen") {
    // Requesting sources registers the app with the OS prompt; the user flips the switch in Settings.
    await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } }).catch(() => []);
    if (systemPreferences.getMediaAccessStatus("screen") !== "granted") {
      await shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture");
    }
  } else {
    systemPreferences.isTrustedAccessibilityClient(true);
  }
}

export function registerIpc(store: SharedStateStore, wm: WindowManager, chat: ChatController, sessions: SessionManager): void {
  handle(RendererToMain.getSharedState, () => store.get());

  // ---- session lifecycle + transcription ----
  handle(RendererToMain.sessionStart, (_e, payload) => {
    const opts = SessionStartSchema.parse(payload) ?? {};
    return sessions.canStart() ? sessions.start(opts) : null;
  });
  handle(RendererToMain.sessionEnd, () => sessions.end());
  handle(RendererToMain.sessionResume, (_e, id) => (sessions.canStart() ? sessions.resume(SessionIdSchema.parse(id)) : null));
  handle(RendererToMain.sessionList, () => sessions.list());
  handle(RendererToMain.sessionGet, (_e, id) => sessions.get(SessionIdSchema.parse(id)));
  handle(RendererToMain.sessionRegenerateNotes, (_e, id) => sessions.regenerateNotes(SessionIdSchema.parse(id)));
  on(RendererToMain.audioFlushed, () => sessions.onAudioFlushed());
  handle(RendererToMain.sessionFinishRecovered, (_e, id) => sessions.finishRecovered(SessionIdSchema.parse(id)));
  // Re-run the renderer's getDisplayMedia with a user gesture (it has none when the session
  // was started from the pill or a shortcut). Resolves to null on success, else the error.
  handle(RendererToMain.acquireSystemAudio, (e) =>
    e.sender.executeJavaScript("window.__fluelyAcquireSystemAudio ? window.__fluelyAcquireSystemAudio() : 'capture not loaded'", true),
  );
  // Fire-and-forget from the renderer (bridge.send), so this is `on`, not `handle`.
  on(RendererToMain.transcribeSegment, (_e, payload) => {
    const { role, wavBase64, relativeMs } = TranscribeSegmentSchema.parse(payload);
    void sessions.addSegment(role, wavBase64, relativeMs);
  });

  // ---- LLM provider keys (write-only) + chat streaming ----
  handle(RendererToMain.setProviderKey, (_e, payload) => {
    const { slot, key } = SetKeySchema.parse(payload);
    setSecret(secretName(slot as ProviderKeySlot), key.trim());
    refreshKeyPresence(store);
    return { ok: true };
  });

  handle(RendererToMain.clearProviderKey, (_e, slot) => {
    deleteSecret(secretName(ProviderSlotSchema.parse(slot) as ProviderKeySlot));
    refreshKeyPresence(store);
    return { ok: true };
  });

  handle(RendererToMain.testProvider, () => chat.test());
  handle(RendererToMain.listProviderModels, async (): Promise<ListModelsResult> => {
    try {
      return { ok: true, models: await listCompatModels(store.get().providers) };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  });

  // ---- put an answer to use ----
  handle(RendererToMain.copyText, async (_e, text) => {
    await copyText(InsertTextSchema.parse(text));
    return { ok: true };
  });
  handle(RendererToMain.typeText, (_e, text) => typeIntoFocusedApp(wm, InsertTextSchema.parse(text)));

  // A refused turn is answered, not thrown: the renderer is waiting on this stream, and
  // nothing else would tell it the turn never started.
  handle(RendererToMain.chatStart, (_e, payload): ChatStartResult => {
    const parsed = ChatStartSchema.safeParse(payload);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue?.path.join(".") || "turn";
      return { ok: false, message: `Couldn't send that turn (${where}: ${issue?.message ?? "invalid"}).` };
    }
    void chat.start(parsed.data);
    return { ok: true };
  });

  on(RendererToMain.chatAbort, (_e, payload) => {
    chat.abort(StreamIdSchema.parse(payload).streamId);
  });

  handle(RendererToMain.patchSharedState, (_e, patch) => {
    // Renderers may only change the keys in RENDERER_WRITABLE_KEYS; main owns the rest.
    const parsed = RendererPatchSchema.safeParse(patch);
    if (!parsed.success) throw new Error(`Invalid state patch: ${parsed.error.message}`);
    return store.patch(parsed.data);
  });

  handle(RendererToMain.permissionsCheck, () => {
    const permissions = readPermissions();
    store.patch({ permissions });
    return permissions;
  });

  handle(RendererToMain.permissionsAskForAccess, async (_e, kind) => {
    await askForAccess(PermissionKindSchema.parse(kind));
    const permissions = readPermissions();
    store.patch({ permissions });
    return permissions;
  });

  handle(RendererToMain.captureScreenshot, (_e, displayId) => captureWithAppExcluded(store, DisplayIdSchema.parse(displayId)));

  on(RendererToMain.quitApp, () => app.quit());

  on(RendererToMain.openDashboardSession, (_e, id) => {
    const sessionId = SessionIdSchema.parse(id);
    store.patch({ showDashboard: true });
    navigateDashboard(wm, `/dashboard/session/${encodeURIComponent(sessionId)}`);
  });

  on(RendererToMain.controlWindowDrag, (_e, payload) => {
    const p = DragPayload.parse(payload);
    wm.dragControl(p?.start ?? false);
  });

  on(RendererToMain.controlWindowDragEnd, () => wm.endDrag());
}

/** Same-document hash navigation, so the dashboard renderer isn't reloaded. */
function navigateDashboard(wm: WindowManager, route: string): void {
  const win = wm.get("dashboard");
  if (!win) return;
  void win.webContents.executeJavaScript(`location.hash = ${JSON.stringify(`#${route}`)}`);
}

