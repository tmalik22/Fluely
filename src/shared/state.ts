// Shared-state schema. The main process is the only writer; renderers receive
// a mirror via `shared-state-updated` and request changes via `patch-shared-state`.
import { z } from "zod";
import { CALL_CONTEXT_MAX, VOICE_SAMPLE_MAX } from "./assist.js";
import { DEFAULT_PROVIDERS, ProvidersConfigSchema } from "./providers.js";

export const PermissionStatus = z.enum(["unknown", "granted", "denied"]);
export type PermissionStatus = z.infer<typeof PermissionStatus>;

export const SHORTCUT_ACTIONS = [
  "toggleChat",
  "submitChat",
  "clearChat",
  "scrollChatUp",
  "scrollChatDown",
  "toggleSession",
  "typeAnswer",
] as const;
export const ShortcutAction = z.enum(SHORTCUT_ACTIONS);
export type ShortcutAction = z.infer<typeof ShortcutAction>;

export const DEFAULT_SHORTCUTS: Record<ShortcutAction, string> = {
  toggleChat: "CommandOrControl+\\",
  submitChat: "CommandOrControl+Enter",
  clearChat: "CommandOrControl+Shift+Backspace",
  scrollChatUp: "CommandOrControl+Up",
  scrollChatDown: "CommandOrControl+Down",
  toggleSession: "CommandOrControl+Shift+\\",
  typeAnswer: "CommandOrControl+Shift+Enter",
};

export const TranscriptLineSchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  relativeMs: z.number(),
  role: z.enum(["me", "them"]),
  status: z.enum(["transcribing", "ready"]),
  text: z.string().optional(),
});
export type TranscriptLine = z.infer<typeof TranscriptLineSchema>;

export const SessionSchema = z.object({
  id: z.string(),
  agentName: z.string(), // session label, "local-<id>"
  audioInputLanguage: z.string(),
  transcript: z.array(TranscriptLineSchema),
  createdOrResumedAt: z.string(),
  isResumed: z.boolean(),
});
export type Session = z.infer<typeof SessionSchema>;

// What each audio role is doing, reported by the chat window that runs capture, so a
// failure (e.g. a missing permission) is visible instead of only in the dev console.
export const CaptureRoleStatusSchema = z.object({
  state: z.enum(["off", "starting", "live", "failed"]),
  detail: z.string().optional(), // why it failed
  heardAudio: z.boolean(), // any non-silent sample since it went live
});
export type CaptureRoleStatus = z.infer<typeof CaptureRoleStatusSchema>;
export const CaptureStatusSchema = z.object({ me: CaptureRoleStatusSchema, them: CaptureRoleStatusSchema });
export type CaptureStatus = z.infer<typeof CaptureStatusSchema>;
export const CAPTURE_OFF: CaptureStatus = Object.freeze({
  me: Object.freeze({ state: "off", heardAudio: false }),
  them: Object.freeze({ state: "off", heardAudio: false }),
}) as CaptureStatus;

export const NotificationSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  meetingId: z.string().optional(),
  startsAt: z.string().optional(),
});
export type AppNotification = z.infer<typeof NotificationSchema>;

// ---- Persisted subset (written to userData/shared-state.json) ----
export const PersistedStateSchema = z.object({
  finishedOnboarding: z.boolean(),
  permissions: z.object({
    microphone: PermissionStatus,
    screen: PermissionStatus,
    accessibility: PermissionStatus,
  }),
  isInvisible: z.boolean(),
  noFocusWhenInvisible: z.boolean(),
  // Pause mic transcription while the other side talks, so their voice bleeding into the
  // mic isn't transcribed as yours. Turn off with headphones (no bleed, keeps crosstalk).
  echoGuard: z.boolean(),
  screenUse: z.enum(["off", "required"]),
  smartMode: z.boolean(),
  // Suggest what to say as soon as the other side asks a question (no typing needed).
  autoAnswer: z.boolean(),
  // Who the user is and what they sell, so suggestions use real facts. Not a secret, but
  // stays on this machine (and in the prompt sent to the chosen provider).
  callContext: z.string().max(CALL_CONTEXT_MAX),
  // Things the user has said or written, so suggested answers copy how they talk.
  voiceSample: z.string().max(VOICE_SAMPLE_MAX),
  theme: z.enum(["system", "light", "dark"]),
  shortcuts: z.record(ShortcutAction, z.string()),
  // Which LLM provider answers the chat, plus models/endpoints (non-secret). Keys live
  // encrypted in main/secrets.ts, never here.
  providers: ProvidersConfigSchema,
  // Persisted (although it is runtime data) so a crashed session can be offered for resume.
  lastSessionId: z.string().nullable(),
});
export type PersistedState = z.infer<typeof PersistedStateSchema>;

// ---- Runtime subset (reset on every launch) ----
export const RuntimeStateSchema = z.object({
  isControlWindowLoaded: z.boolean(),
  isChatWindowLoaded: z.boolean(),
  isDashboardWindowLoaded: z.boolean(),
  showChat: z.boolean(),
  showDashboard: z.boolean(),
  chatWindowIsExpanded: z.boolean(),
  session: SessionSchema.nullable(),
  // Stop was pressed: the last speech is still being transcribed and saved. The session
  // is still set, so the pill and chat show "ending" instead of looking unresponsive.
  sessionEnding: z.boolean(),
  showSessionInactivityModal: z.boolean(),
  notification: NotificationSchema.nullable(),
  handledNotificationIds: z.array(z.string()),
  isCapturingScreenshot: z.boolean(),
  meHasVoiceActivity: z.boolean(),
  themHasVoiceActivity: z.boolean(),
  // Whether each provider slot has an API key stored (main computes this from the
  // encrypted store; the key value itself never reaches the renderer).
  providerKeyPresent: z.object({ anthropic: z.boolean(), openaiCompat: z.boolean(), transcription: z.boolean() }),
  captureStatus: CaptureStatusSchema,
  // A session left unfinished by a crash or quit, offered for resume on the dashboard.
  recoverableSessionId: z.string().nullable(),
});

export const SharedStateSchema = PersistedStateSchema.extend(RuntimeStateSchema.shape);
export type SharedState = z.infer<typeof SharedStateSchema>;

/** Patches applied inside main: any subset of keys. */
export const SharedStatePatchSchema = SharedStateSchema.partial().strict();
export type SharedStatePatch = z.infer<typeof SharedStatePatchSchema>;

/**
 * Keys a renderer may change via `patch-shared-state`. Everything else (the live
 * session and transcript, key presence, screenshot/permission flags) is
 * owned by main, so a renderer working from a stale mirror can't overwrite it.
 */
export const RENDERER_WRITABLE_KEYS = [
  "finishedOnboarding",
  "isInvisible",
  "noFocusWhenInvisible",
  "echoGuard",
  "screenUse",
  "smartMode",
  "autoAnswer",
  "callContext",
  "voiceSample",
  "theme",
  "providers",
  "isControlWindowLoaded",
  "isChatWindowLoaded",
  "isDashboardWindowLoaded",
  "showChat",
  "showDashboard",
  "chatWindowIsExpanded",
  "showSessionInactivityModal",
  "notification",
  "handledNotificationIds",
  "meHasVoiceActivity",
  "themHasVoiceActivity",
  "captureStatus",
] as const satisfies readonly (keyof SharedState)[];

const writableMask = Object.fromEntries(RENDERER_WRITABLE_KEYS.map((k) => [k, true])) as {
  [K in (typeof RENDERER_WRITABLE_KEYS)[number]]: true;
};
export const RendererPatchSchema = SharedStateSchema.pick(writableMask).partial().strict();
export type RendererPatch = z.infer<typeof RendererPatchSchema>;

export const PERSISTED_KEYS = Object.keys(PersistedStateSchema.shape) as (keyof PersistedState)[];

export const DEFAULT_PERSISTED: PersistedState = {
  finishedOnboarding: false,
  permissions: { microphone: "unknown", screen: "unknown", accessibility: "unknown" },
  isInvisible: false,
  noFocusWhenInvisible: false,
  echoGuard: true,
  screenUse: "required",
  smartMode: false,
  autoAnswer: true,
  callContext: "",
  voiceSample: "",
  theme: "system",
  shortcuts: { ...DEFAULT_SHORTCUTS },
  providers: structuredClone(DEFAULT_PROVIDERS),
  lastSessionId: null,
};

export const DEFAULT_RUNTIME: z.infer<typeof RuntimeStateSchema> = {
  isControlWindowLoaded: false,
  isChatWindowLoaded: false,
  isDashboardWindowLoaded: false,
  showChat: false,
  showDashboard: false,
  chatWindowIsExpanded: false,
  session: null,
  sessionEnding: false,
  showSessionInactivityModal: false,
  notification: null,
  handledNotificationIds: [],
  isCapturingScreenshot: false,
  meHasVoiceActivity: false,
  themHasVoiceActivity: false,
  providerKeyPresent: { anthropic: false, openaiCompat: false, transcription: false },
  captureStatus: CAPTURE_OFF,
  recoverableSessionId: null,
};

/**
 * Fill keys missing from an older state file with today's defaults before validating,
 * so adding a setting doesn't reset everyone's prefs (parse-or-reset would otherwise
 * reject the file). Plain objects merge recursively; arrays and scalars are taken as-is.
 * Defaults live here, not as Zod `.default()`: in Zod 4 a default inside `.partial()`
 * fires on every patch and would silently overwrite the setting.
 */
export function withPersistedDefaults(json: unknown): unknown {
  return mergeDefaults(DEFAULT_PERSISTED, json);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function mergeDefaults(defaults: unknown, value: unknown): unknown {
  if (!isPlainObject(defaults) || !isPlainObject(value)) return value === undefined ? defaults : value;
  const out: Record<string, unknown> = { ...value };
  for (const [k, d] of Object.entries(defaults)) out[k] = mergeDefaults(d, value[k]);
  return out;
}

export function defaultState(persisted: PersistedState = DEFAULT_PERSISTED): SharedState {
  return { ...structuredClone(persisted), ...structuredClone(DEFAULT_RUNTIME) };
}

export function pickPersisted(s: SharedState): PersistedState {
  const out: Record<string, unknown> = {};
  for (const k of PERSISTED_KEYS) out[k] = s[k];
  return out as PersistedState;
}

// ---- Derived predicates ----

/**
 * Pill visibility knobs. Not part of the state schema: with `ambient` the pill is
 * shown even without a session; `hideChatHidesControl` hides the pill with the chat.
 */
export const CONTROL_POLICY = { ambient: true, hideChatHidesControl: false } as const;

export type Phase = "onboarding" | "splash" | "app";

export function appReady(s: SharedState): boolean {
  return s.isControlWindowLoaded && s.isChatWindowLoaded && s.isDashboardWindowLoaded;
}

export function phase(s: SharedState): Phase {
  if (!s.finishedOnboarding) return "onboarding";
  if (!appReady(s)) return "splash";
  return "app";
}

export function shouldShowControl(s: SharedState): boolean {
  return (
    phase(s) === "app" &&
    (s.session !== null || CONTROL_POLICY.ambient) &&
    (s.showChat || !CONTROL_POLICY.hideChatHidesControl)
  );
}

export function shouldShowChat(s: SharedState): boolean {
  return shouldShowControl(s) && s.showChat;
}

export function shouldShowDashboard(s: SharedState): boolean {
  return phase(s) === "app" && s.showDashboard;
}

export function shouldShowNotification(s: SharedState): boolean {
  return phase(s) === "app" && s.notification !== null;
}

/** Applied to every candidate state before it is committed. */
export function sanitize(s: SharedState): SharedState {
  let next = s;
  if (!appReady(next)) {
    next = { ...next, showChat: false, showDashboard: false, chatWindowIsExpanded: false, session: null };
  }
  if (next.session === null) {
    next = { ...next, sessionEnding: false, meHasVoiceActivity: false, themHasVoiceActivity: false, showSessionInactivityModal: false };
    // Same constant every time, so the shallow change check doesn't see a "new" value.
    if (next.captureStatus !== CAPTURE_OFF) next = { ...next, captureStatus: CAPTURE_OFF };
  }
  // "showChat false closes menus": menus are renderer-local UI and close when the chat
  // route sees showChat flip to false. Expansion is reset too so the chat reopens compact.
  if (!next.showChat && next.chatWindowIsExpanded) {
    next = { ...next, chatWindowIsExpanded: false };
  }
  return next;
}
