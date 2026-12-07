// IPC channel names and payloads shared by main and renderer.

export const APP_HOST = "app.localhost";
export const APP_ORIGIN = `https://${APP_HOST}`;

/** Renderer -> main. */
export const RendererToMain = {
  getSharedState: "get-shared-state",
  patchSharedState: "patch-shared-state",
  captureScreenshot: "capture-screenshot",
  quitApp: "quit-app",
  openDashboardSession: "open-dashboard-session",
  controlWindowDrag: "control-window-drag",
  controlWindowDragEnd: "control-window-drag-end",
  permissionsCheck: "permissions-check",
  permissionsAskForAccess: "permissions-ask-for-access",
  // LLM provider + keys (keys are write-only; main never returns a key value)
  setProviderKey: "set-provider-key",
  clearProviderKey: "clear-provider-key",
  testProvider: "test-provider",
  listProviderModels: "list-provider-models",
  chatStart: "chat-start",
  chatAbort: "chat-abort",
  // session lifecycle + transcription
  sessionStart: "session-start",
  sessionEnd: "session-end",
  sessionResume: "session-resume",
  transcribeSegment: "transcribe-segment",
  sessionList: "session-list",
  sessionGet: "session-get",
  sessionRegenerateNotes: "session-regenerate-notes",
  // Close a session left unfinished by a crash/quit and generate its notes.
  sessionFinishRecovered: "session-finish-recovered",
  // getDisplayMedia needs a user gesture; main re-runs the request with one (see audio.ts).
  acquireSystemAudio: "acquire-system-audio",
  // Ack for MainToRenderer.audioFlush: every in-progress segment has been sent.
  audioFlushed: "audio-flushed",
  // Put an answer to use: copy it, or type (paste) it into the focused app.
  copyText: "copy-text",
  typeText: "type-text",
} as const;

/** Main -> renderer broadcasts. */
export const MainToRenderer = {
  sharedStateUpdated: "shared-state-updated",
  chatFocusInput: "chat-focus-input",
  chatBlurInput: "chat-blur-input",
  chatSubmit: "chat-submit",
  chatClearInput: "chat-clear-input",
  chatScroll: "chat-scroll",
  controlStartSession: "control-start-session",
  controlEndSession: "control-end-session",
  notificationChanged: "notification-changed",
  // streaming chat responses
  chatDelta: "chat-delta",
  chatDone: "chat-done",
  chatError: "chat-error",
  // Per-turn info about what was attached (e.g. whether the screenshot made it).
  chatMeta: "chat-meta",
  // Session is ending: submit any speech still in progress, then ack with audioFlushed.
  audioFlush: "audio-flush",
  // Shortcut: type the latest answer into the focused app (chat replies with typeText).
  chatTypeAnswer: "chat-type-answer",
} as const;

export type ControlWindowDragPayload = { start?: boolean };
export type ChatScrollPayload = { deltaY: number };
export type ChatAudioDataPayload = { role: "me" | "them"; chunk: Uint8Array };
export type PermissionKind = "microphone" | "screen" | "accessibility";

export type ChatDeltaPayload = { streamId: string; delta: string };
export type ChatDonePayload = { streamId: string; aborted?: boolean };
export type ChatMetaPayload = { streamId: string; screenshot: "attached" | "failed"; detail?: string };
export type ChatErrorPayload = { streamId: string; message: string; kind: "config" | "runtime" };
/** chat-start's answer. Not ok: main refused the turn, and no done/error event will follow. */
export type ChatStartResult = { ok: true } | { ok: false; message: string };
export type ListModelsResult ={ ok: true; models: string[] } | { ok: false; message: string };
export type TypeTextResult = { ok: true } | { ok: false; message: string };

/** What the preload exposes on `window.bridge`. */
export interface Bridge {
  platform: string;
  on(channel: string, listener: (...args: unknown[]) => void): () => void;
  send(channel: string, ...args: unknown[]): void;
  invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T>;
}
