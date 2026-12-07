// Main window: AI provider + transcription settings, call context, sessions and their
// notes, preferences, and a live state inspector for debugging.
import { useEffect, useRef, useState } from "react";
import { CALL_CONTEXT_MAX, VOICE_SAMPLE_MAX } from "../../shared/assist.js";
import { Link, Outlet, useParams } from "@tanstack/react-router";
import { RendererToMain, type PermissionKind } from "../../shared/ipc.js";
import type { ProviderKeySlot, ProvidersConfig } from "../../shared/providers.js";
import type { SessionRecord, SessionSummary } from "../../shared/session.js";
import type { RendererPatch, SharedState } from "../../shared/state.js";
import { bridge } from "../lib/bridge.js";
import { clearProviderKey, listProviderModels, setProviderKey, testProvider } from "../lib/chatClient.js";
import { endSession, finishRecoveredSession, getSession, listSessions, regenerateNotes, resumeSession } from "../lib/sessionsClient.js";
import { IconLogo } from "../lib/icons.js";
import { patchState, useReportLoaded, useSharedState } from "../lib/sharedState.js";

export function DashboardLayout() {
  const state = useSharedState();
  useReportLoaded("isDashboardWindowLoaded", state);
  if (!state) return null;

  return (
    <div className="dash">
      <aside className="dash-nav">
        <div className="dash-brand">
          <IconLogo width={18} height={18} /> Fluely
        </div>
        <Link to="/dashboard" activeOptions={{ exact: true }} className="nav-link">
          Home
        </Link>
        <Link to="/dashboard/about" className="nav-link">
          About
        </Link>
        <div className="dash-nav-spacer" />
        <button className="nav-link" onClick={() => bridge.send(RendererToMain.quitApp)}>
          Quit
        </button>
      </aside>
      <main className="dash-main">
        <Outlet />
      </main>
      {state.showSessionInactivityModal && <InactivityModal />}
    </div>
  );
}

function InactivityModal() {
  return (
    <div className="modal-backdrop">
      <div className="modal">
        <h3>Still in the meeting?</h3>
        <p>Nothing has been said for ten minutes. End the session to generate notes, or keep it running.</p>
        <div className="modal-actions">
          <button className="btn" onClick={() => void patchState({ showSessionInactivityModal: false })}>
            Keep going
          </button>
          <button
            className="btn primary"
            onClick={() => {
              void patchState({ showSessionInactivityModal: false });
              void endSession();
            }}
          >
            End session
          </button>
        </div>
      </div>
    </div>
  );
}

function Toggle(props: {
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className={`row ${props.disabled ? "is-disabled" : ""}`}>
      <span>
        <span className="row-label">{props.label}</span>
        {props.hint && <span className="row-hint">{props.hint}</span>}
      </span>
      <input
        type="checkbox"
        className="switch"
        checked={props.checked}
        disabled={props.disabled}
        onChange={(e) => props.onChange(e.target.checked)}
      />
    </label>
  );
}

function KeyField(props: { slot: ProviderKeySlot; present: boolean; optional?: boolean }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="row">
      <span>
        <span className="row-label">API key {props.optional ? "(optional)" : ""}</span>
        <span className="row-hint">
          {props.present ? "A key is stored (encrypted in your OS keychain)." : "Stored encrypted on this machine; never shown again."}
        </span>
      </span>
      <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
        {props.present && <span className="badge ok">Key set</span>}
        <input
          type="password"
          placeholder={props.present ? "Replace key…" : "Paste key"}
          value={value}
          autoComplete="off"
          onChange={(e) => setValue(e.target.value)}
          style={{ width: 150 }}
        />
        <button
          className="btn"
          disabled={!value.trim() || busy}
          onClick={async () => {
            setBusy(true);
            try {
              await setProviderKey(props.slot, value.trim());
              setValue("");
            } finally {
              setBusy(false);
            }
          }}
        >
          Save
        </button>
        {props.present && (
          <button className="btn" onClick={() => void clearProviderKey(props.slot)}>
            Clear
          </button>
        )}
      </span>
    </div>
  );
}

function TextRow(props: {
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  list?: string;
  warn?: string; // shown under the label in the error colour
}) {
  return (
    <label className="row">
      <span>
        <span className="row-label">{props.label}</span>
        {props.hint && <span className="row-hint">{props.hint}</span>}
        {props.warn && (
          <span className="row-hint" style={{ color: "var(--danger)" }}>
            {props.warn}
          </span>
        )}
      </span>
      <input
        type="text"
        value={props.value}
        placeholder={props.placeholder}
        list={props.list}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => props.onChange(e.target.value)}
        style={{ width: 230 }}
      />
    </label>
  );
}

/**
 * One-click setups for the OpenAI-compatible provider. NanoGPT's /api/subscription/v1 serves
 * only the models your subscription includes, so requests use the plan rather than balance.
 * (Setting the key's Billing mode to "Subscription only" on nano-gpt.com makes that strict.)
 */
const COMPAT_PRESETS = [
  { name: "OpenAI", label: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  { name: "Groq", label: "Groq", baseUrl: "https://api.groq.com/openai/v1" },
  { name: "NanoGPT subscription", label: "NanoGPT", baseUrl: "https://api.nano-gpt.com/api/subscription/v1" },
  { name: "NanoGPT pay-as-you-go", label: "NanoGPT", baseUrl: "https://api.nano-gpt.com/api/v1" },
  { name: "Ollama", label: "Ollama", baseUrl: "http://localhost:11434/v1" },
  { name: "LM Studio", label: "LM Studio", baseUrl: "http://localhost:1234/v1" },
] as const;

/** One-click setups for speech-to-text. */
const STT_PRESETS = [
  { name: "Local Whisper (free)", baseUrl: "http://localhost:8000/v1", model: "whisper-1" },
  { name: "Groq", baseUrl: "https://api.groq.com/openai/v1", model: "whisper-large-v3-turbo" },
  { name: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "whisper-1" },
] as const;

function isLocalUrl(u: string): boolean {
  if (!URL.canParse(u)) return false;
  const h = new URL(u).hostname;
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]";
}

/**
 * First-run checklist: what's still missing before a call works. It disappears once every
 * item is done, and comes back if something is removed (a key cleared, a permission revoked).
 */
function SetupChecklist(props: { state: SharedState }) {
  const { state } = props;
  const prov = state.providers;
  const [busy, setBusy] = useState<PermissionKind | null>(null);
  useEffect(() => {
    void bridge.invoke(RendererToMain.permissionsCheck);
  }, []);

  const compat = prov.openaiCompat;
  const compatLocal = isLocalUrl(compat.baseUrl);
  const ai =
    prov.activeChat === "anthropic"
      ? {
          done: state.providerKeyPresent.anthropic && prov.anthropic.model.trim() !== "",
          keepHint: false,
          hint: "Paste a Claude API key under AI provider (get one at console.anthropic.com), or switch to OpenAI-compatible for OpenAI, Groq, NanoGPT or a free local model.",
        }
      : {
          done: compat.model.trim() !== "" && (compatLocal || state.providerKeyPresent.openaiCompat),
          keepHint: compatLocal,
          hint: compatLocal
            ? `Using ${compat.label || "a local model"} at ${compat.baseUrl}. Keep it running, and pick a model under AI provider.`
            : "Pick a model and paste your key under AI provider.",
        };
  const sttLocal = isLocalUrl(prov.transcription.baseUrl);
  const stt = {
    done: prov.transcription.baseUrl.trim() !== "" && (sttLocal || state.providerKeyPresent.transcription),
    keepHint: sttLocal,
    hint: sttLocal
      ? "Uses the free on-device Whisper server. Start it with npm run whisper, or launch everything with npm run start:local."
      : "Paste your transcription key under Transcription.",
  };

  const ask = async (kind: PermissionKind) => {
    setBusy(kind);
    try {
      await bridge.invoke(RendererToMain.permissionsAskForAccess, kind);
    } finally {
      setBusy(null);
    }
  };
  const perm = (kind: PermissionKind, label: string, why: string) => ({
    label,
    done: state.permissions[kind] === "granted",
    keepHint: false,
    hint: why,
    action: (
      <button className="btn" disabled={busy !== null} onClick={() => void ask(kind)}>
        {busy === kind ? "Waiting…" : "Allow"}
      </button>
    ),
  });

  const items = [
    { label: "Connect an AI model", ...ai, action: undefined },
    { label: "Turn on transcription", ...stt, action: undefined },
    perm("microphone", "Microphone", "Hears your side of the call."),
    perm("screen", "Screen & system audio", "Hears the other side of the call. macOS: tick Fluely (or Electron) in Settings, then restart the app."),
  ];
  if (items.every((i) => i.done)) return null;

  return (
    <section className="card">
      <h2>Get set up</h2>
      {items.map((i) => (
        <div className="row" key={i.label}>
          <span>
            <span className="row-label">
              {i.done ? "✓ " : "○ "}
              {i.label}
            </span>
            {(!i.done || i.keepHint) && <span className="row-hint">{i.hint}</span>}
          </span>
          {i.done ? <span className="badge ok">Done</span> : (i.action ?? null)}
        </div>
      ))}
      <p className="row-hint" style={{ padding: "8px 0 2px" }}>
        Stuck? Paste the prompt from SETUP_WITH_AI.md (in the project folder) into any AI assistant and it will walk you
        through it. Then press the record button on the pill to start a session.
      </p>
    </section>
  );
}

function sameHost(a: string, b: string): boolean {
  return URL.canParse(a) && URL.canParse(b) && new URL(a).host === new URL(b).host;
}

function ProviderSettings(props: { state: SharedState }) {
  const { state } = props;
  const prov = state.providers;
  const setProv = (next: ProvidersConfig) => void patchState({ providers: next });
  const [test, setTest] = useState<{ status: "idle" | "running" | "ok" | "err"; text?: string }>({ status: "idle" });
  const [models, setModels] = useState<{ status: "idle" | "running" | "ok" | "err"; list: string[]; text?: string }>({
    status: "idle",
    list: [],
  });

  const loadModels = async () => {
    setModels((m) => ({ ...m, status: "running" }));
    const r = await listProviderModels();
    if (r.ok) setModels({ status: "ok", list: r.models, text: `${r.models.length} models available` });
    else setModels({ status: "err", list: [], text: r.message });
  };

  const applyPreset = async (p: (typeof COMPAT_PRESETS)[number]) => {
    const cur = prov.openaiCompat;
    // A model name belongs to the endpoint it came from ("llama3.1" means nothing to NanoGPT),
    // so moving to a different host clears it instead of carrying it over.
    const cleared = sameHost(cur.baseUrl, p.baseUrl) ? {} : { model: "", deepModel: "" };
    setModels({ status: "idle", list: [] });
    await patchState({ providers: { ...prov, openaiCompat: { ...cur, label: p.label, baseUrl: p.baseUrl, ...cleared } } });
    await loadModels(); // main reads the base URL from saved state, so only after the patch lands
  };

  // Set once the endpoint's list is loaded and the typed model isn't in it.
  const notOffered = (model: string) =>
    models.status === "ok" && model.trim() && !models.list.includes(model.trim())
      ? "Not in this endpoint's model list."
      : undefined;

  const runTest = async () => {
    setTest({ status: "running" });
    const r = await testProvider();
    if (r.ok) setTest({ status: "ok", text: r.sample });
    else setTest({ status: "err", text: r.message });
  };

  return (
    <section className="card">
      <h2>AI provider</h2>
      <label className="row">
        <span>
          <span className="row-label">Provider</span>
          <span className="row-hint">Which model answers the chat. Switching takes effect immediately.</span>
        </span>
        <select
          value={prov.activeChat}
          onChange={(e) => setProv({ ...prov, activeChat: e.target.value as ProvidersConfig["activeChat"] })}
        >
          <option value="anthropic">Claude (Anthropic)</option>
          <option value="openai-compat">OpenAI-compatible (OpenAI, Groq, NanoGPT, Ollama, LM Studio…)</option>
        </select>
      </label>

      {prov.activeChat === "anthropic" ? (
        <>
          <TextRow
            label="Model"
            hint="Answers live questions. Fast is best here."
            value={prov.anthropic.model}
            placeholder="claude-haiku-5-5"
            onChange={(v) => setProv({ ...prov, anthropic: { ...prov.anthropic, model: v } })}
          />
          <TextRow
            label="Deep model"
            hint="Used when Deep is on, and for meeting notes."
            value={prov.anthropic.deepModel}
            placeholder="claude-opus-5-5"
            onChange={(v) => setProv({ ...prov, anthropic: { ...prov.anthropic, deepModel: v } })}
          />
          <KeyField slot="anthropic" present={state.providerKeyPresent.anthropic} />
        </>
      ) : (
        <>
          <div className="row">
            <span>
              <span className="row-label">Preset</span>
              <span className="row-hint">
                Fills in the label and base URL and loads that endpoint's models. A model name from a different
                endpoint is cleared; pick one from the list.
              </span>
            </span>
            <span style={{ display: "flex", flexWrap: "wrap", gap: 6, justifyContent: "flex-end", maxWidth: 300 }}>
              {COMPAT_PRESETS.map((p) => (
                <button
                  key={p.name}
                  className="btn"
                  aria-pressed={prov.openaiCompat.baseUrl === p.baseUrl}
                  onClick={() => void applyPreset(p)}
                >
                  {p.name}
                </button>
              ))}
            </span>
          </div>
          <TextRow
            label="Label"
            value={prov.openaiCompat.label}
            placeholder="NanoGPT"
            onChange={(v) => setProv({ ...prov, openaiCompat: { ...prov.openaiCompat, label: v } })}
          />
          <TextRow
            label="Base URL"
            value={prov.openaiCompat.baseUrl}
            placeholder="http://localhost:11434/v1"
            onChange={(v) => setProv({ ...prov, openaiCompat: { ...prov.openaiCompat, baseUrl: v } })}
          />
          <TextRow
            label="Model"
            value={prov.openaiCompat.model}
            placeholder={models.list.length ? "Pick from the list" : "llama3.1"}
            warn={notOffered(prov.openaiCompat.model)}
            list="compat-models"
            onChange={(v) => setProv({ ...prov, openaiCompat: { ...prov.openaiCompat, model: v } })}
          />
          <TextRow
            label="Deep model"
            hint="Used when Deep is on, and for notes. Blank = same as Model."
            value={prov.openaiCompat.deepModel}
            placeholder="(same as Model)"
            warn={notOffered(prov.openaiCompat.deepModel)}
            list="compat-models"
            onChange={(v) => setProv({ ...prov, openaiCompat: { ...prov.openaiCompat, deepModel: v } })}
          />
          <datalist id="compat-models">
            {models.list.map((id) => (
              <option key={id} value={id} />
            ))}
          </datalist>
          <KeyField slot="openaiCompat" present={state.providerKeyPresent.openaiCompat} optional />
          <div className="row">
            <span>
              <span className="row-label">Available models</span>
              <span className="row-hint" style={models.status === "err" ? { color: "var(--danger)" } : undefined}>
                {models.text ?? "Loads the endpoint's model list into the Model fields. Save your key first."}
              </span>
            </span>
            <button className="btn" disabled={models.status === "running"} onClick={() => void loadModels()}>
              {models.status === "running" ? "Loading…" : "Load models"}
            </button>
          </div>
        </>
      )}

      <div className="row">
        <span>
          <span className="row-label">Test connection</span>
          {test.status === "ok" && <span className="row-hint">Replied: “{test.text}”</span>}
          {test.status === "err" && <span className="row-hint" style={{ color: "var(--danger)" }}>{test.text}</span>}
        </span>
        <button className="btn" disabled={test.status === "running"} onClick={() => void runTest()}>
          {test.status === "running" ? "Testing…" : "Test"}
        </button>
      </div>
    </section>
  );
}

/** Speech-to-text: any OpenAI-compatible /audio/transcriptions endpoint. */
function TranscriptionSettings(props: { state: SharedState }) {
  const { state } = props;
  const prov = state.providers;
  const setStt = (next: Partial<ProvidersConfig["transcription"]>) =>
    void patchState({ providers: { ...prov, transcription: { ...prov.transcription, ...next } } });
  return (
    <section className="card">
      <h2>Transcription</h2>
      <div className="row">
        <span>
          <span className="row-label">Preset</span>
          <span className="row-hint">Turns call audio into text. Local Whisper is free and private; Groq and OpenAI need a key.</span>
        </span>
        <span style={{ display: "flex", flexWrap: "wrap", gap: 6, justifyContent: "flex-end", maxWidth: 300 }}>
          {STT_PRESETS.map((p) => (
            <button
              key={p.name}
              className="btn"
              aria-pressed={prov.transcription.baseUrl === p.baseUrl}
              onClick={() => setStt({ baseUrl: p.baseUrl, model: p.model })}
            >
              {p.name}
            </button>
          ))}
        </span>
      </div>
      <TextRow
        label="Base URL"
        hint="Local Whisper (npm run whisper): http://localhost:8000/v1. Groq: https://api.groq.com/openai/v1. OpenAI: https://api.openai.com/v1."
        value={prov.transcription.baseUrl}
        placeholder="http://localhost:8000/v1"
        onChange={(v) => setStt({ baseUrl: v })}
      />
      <TextRow
        label="Model"
        hint="Groq: whisper-large-v3-turbo. OpenAI: whisper-1. The bundled local server ignores this (set WHISPER_MODEL)."
        value={prov.transcription.model}
        placeholder="whisper-1"
        onChange={(v) => setStt({ model: v })}
      />
      <TextRow
        label="Language"
        hint="ISO code like en or de. Blank = auto-detect. Applies from the next session."
        value={prov.transcription.language}
        placeholder="en"
        onChange={(v) => setStt({ language: v.trim() })}
      />
      <KeyField slot="transcription" present={state.providerKeyPresent.transcription} optional />
    </section>
  );
}

/** A session cut off by a crash or quit: resume it, or close it out and make notes. */
function RecoveryCard(props: { id: string; liveSession: boolean }) {
  const [rec, setRec] = useState<SessionRecord | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void getSession(props.id).then(setRec);
  }, [props.id]);
  if (!rec) return null;
  const last = rec.transcript.at(-1);
  return (
    <section className="card">
      <h2>Unfinished session</h2>
      <p className="row-hint" style={{ padding: "4px 0 8px" }}>
        A session from {new Date(rec.createdAt).toLocaleString()} didn't end (the app quit or crashed during it).{" "}
        {rec.transcript.length} lines were saved{last ? `, the last at ${fmtTime(last.relativeMs)}` : ""}.
      </p>
      <div className="row" style={{ border: 0, justifyContent: "flex-end", gap: 8 }}>
        <button
          className="btn"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await finishRecoveredSession(rec.id);
            setBusy(false);
          }}
        >
          End it and make notes
        </button>
        <button
          className="btn primary"
          disabled={busy || props.liveSession}
          title={props.liveSession ? "End the current session first" : undefined}
          onClick={async () => {
            setBusy(true);
            await resumeSession(rec.id);
            setBusy(false);
          }}
        >
          Resume recording
        </button>
      </div>
    </section>
  );
}

function RecentSessions() {
  const [sessions, setSessions] = useState<SessionSummary[] | null>(null);
  const state = useSharedState();
  // Refresh when a session ends (session goes back to null).
  const live = state?.session?.id ?? "none";
  useEffect(() => {
    void listSessions().then(setSessions);
  }, [live]);
  // Notes are written after the session ends: re-list until no session is still analyzing,
  // so its title and status update without leaving the page.
  const analyzing = sessions?.some((s) => s.status === "analyzing") ?? false;
  useEffect(() => {
    if (!analyzing) return;
    const timer = window.setInterval(() => void listSessions().then(setSessions), 3000);
    return () => window.clearInterval(timer);
  }, [analyzing]);

  return (
    <section className="card">
      <h2>Sessions</h2>
      {sessions === null ? (
        <p className="row-hint" style={{ padding: "8px 0" }}>Loading…</p>
      ) : sessions.length === 0 ? (
        <p className="row-hint" style={{ padding: "8px 0" }}>
          No sessions yet. Click the record button on the pill to start one.
        </p>
      ) : (
        sessions.map((s) => (
          <Link key={s.id} to="/dashboard/session/$sessionId" params={{ sessionId: s.id }} className="session-row">
            <span>
              <span className="row-label">{s.title}</span>
              <span className="row-hint">{new Date(s.createdAt).toLocaleString()}</span>
            </span>
            <span className={`badge ${s.status === "finished" ? "ok" : ""}`}>{s.status}</span>
          </Link>
        ))
      )}
    </section>
  );
}

const CALL_CONTEXT_PLACEHOLDER = `Who you are and what you sell — suggested answers use this as fact. For example:

I'm Alex, founder at Acme. We sell Acme Insights: call analytics for sales teams.
Pricing: $49/seat/month, annual billing, 10-seat minimum. 14-day free trial.
Integrations: Salesforce, HubSpot, Zoom, Google Meet.
vs. Gong: lighter setup, a third of the price, no long contract.
Common objections: "too expensive" → ROI from 2 extra deals/quarter; "we use Gong" → run both for a month.`;

const VOICE_SAMPLE_PLACEHOLDER = `A few things you've really said or written, pasted as they are: a couple of messages, an email, how you'd explain your work to a friend. Fluely copies the style, not the content. For example:

Yeah so basically we take the call recordings and pull out the bits that matter, so reps aren't scrubbing through an hour of audio.
Honestly I'd push back on that. Two weeks is tight but it's doable if we cut the reporting piece.
Not sure off the top of my head, let me check and come back to you today.`;

/** A free-text setting sent with every answer: saved after a pause in typing, or on blur. */
function NotesCard(props: {
  field: "callContext" | "voiceSample";
  saved: string;
  title: string;
  hint: string;
  placeholder: string;
  emptyNote: string;
  max: number;
  rows: number;
}) {
  const [text, setText] = useState(props.saved);
  const [status, setStatus] = useState<"saved" | "editing" | "error">("saved");
  const timer = useRef<number | undefined>(undefined);
  // Pick up a change from elsewhere (e.g. state reset) when not mid-edit.
  useEffect(() => {
    if (status === "saved") setText(props.saved);
  }, [props.saved]);
  const save = (v: string) => {
    window.clearTimeout(timer.current);
    patchState({ [props.field]: v })
      .then(() => setStatus("saved"))
      .catch(() => setStatus("error"));
  };
  return (
    <section className="card">
      <h2>{props.title}</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        {props.hint} Sent with every answer to your AI provider; kept on this machine otherwise.
      </p>
      <textarea
        className="context-box"
        value={text}
        maxLength={props.max}
        placeholder={props.placeholder}
        spellCheck={false}
        rows={props.rows}
        onChange={(e) => {
          const v = e.target.value;
          setText(v);
          setStatus("editing");
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => save(v), 800);
        }}
        onBlur={() => status === "editing" && save(text)}
      />
      <p className="row-hint" style={{ marginTop: 4 }}>
        {status === "error" ? "Couldn't save — try again." : status === "editing" ? "Saving…" : text ? "Saved." : props.emptyNote}
        {" "}
        {text.length.toLocaleString()} / {props.max.toLocaleString()}
      </p>
    </section>
  );
}

export function DashboardHome() {
  const state = useSharedState();
  if (!state) return null;
  const p = (patch: RendererPatch) => void patchState(patch);

  return (
    <div className="dash-page">
      <header className="dash-header">
        <h1>Home</h1>
        <p className="muted">Your AI and transcription providers, call context, past sessions, and preferences.</p>
      </header>

      {state.recoverableSessionId && <RecoveryCard id={state.recoverableSessionId} liveSession={state.session !== null} />}
      <SetupChecklist state={state} />
      <ProviderSettings state={state} />
      <TranscriptionSettings state={state} />
      <NotesCard
        field="callContext"
        saved={state.callContext}
        title="Your call context"
        hint="Your product, pricing, and how you handle common objections."
        placeholder={CALL_CONTEXT_PLACEHOLDER}
        emptyNote="Empty: answers will use [placeholders] for facts about you."
        max={CALL_CONTEXT_MAX}
        rows={9}
      />
      <NotesCard
        field="voiceSample"
        saved={state.voiceSample}
        title="How you talk"
        hint="Paste a few things you've actually said or written, so suggested answers sound like you."
        placeholder={VOICE_SAMPLE_PLACEHOLDER}
        emptyNote="Empty: answers copy how you speak on the call itself."
        max={VOICE_SAMPLE_MAX}
        rows={7}
      />
      <RecentSessions />

      <section className="card">
        <h2>Windows</h2>
        <Toggle label="Chat panel" hint="Global shortcut: Ctrl/Cmd + \" checked={state.showChat} onChange={(v) => p({ showChat: v })} />
        <Toggle label="Chat expanded" checked={state.chatWindowIsExpanded} onChange={(v) => p({ chatWindowIsExpanded: v })} />
        <Toggle label="Dashboard" hint="Closing this window hides it" checked={state.showDashboard} onChange={(v) => p({ showDashboard: v })} />
        <Toggle
          label="Test notification"
          checked={state.notification !== null}
          onChange={(v) =>
            p({
              notification: v
                ? { id: `demo-${Date.now()}`, title: "Design review", body: "Starts in 2 minutes · 4 people" }
                : null,
            })
          }
        />
      </section>

      <section className="card">
        <h2>Preferences</h2>
        <Toggle
          label="Attach screen to each message"
          hint="Needs Screen Recording permission and a model that accepts images"
          checked={state.screenUse === "required"}
          onChange={(v) => p({ screenUse: v ? "required" : "off" })}
        />
        <Toggle label="Deep answers" hint="Use the Deep model at high effort (slower, more thorough)" checked={state.smartMode} onChange={(v) => p({ smartMode: v })} />
        <Toggle
          label="Auto-answer their questions"
          hint="When the other side asks you something, suggest what to say without typing. ⌘↵ with an empty box asks anytime."
          checked={state.autoAnswer}
          onChange={(v) => p({ autoAnswer: v })}
        />
        <Toggle
          label="Pause my mic while they talk"
          hint="Stops their voice leaking into your mic being transcribed as you. Turn off with headphones so crosstalk is kept. Applies from the next session."
          checked={state.echoGuard}
          onChange={(v) => p({ echoGuard: v })}
        />
        <Toggle
          label="Hide from screen sharing"
          hint="Excludes every app window from the capture pipeline"
          checked={state.isInvisible}
          onChange={(v) => p({ isInvisible: v })}
        />
        <Toggle
          label="Don't take focus while hidden"
          hint="Interact with the overlay without pulling focus from the meeting app"
          checked={state.noFocusWhenInvisible}
          onChange={(v) => p({ noFocusWhenInvisible: v })}
        />
        <label className="row">
          <span className="row-label">Theme</span>
          <select value={state.theme} onChange={(e) => p({ theme: e.target.value as SharedState["theme"] })}>
            <option value="system">System</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
        <div className="row">
          <span className="row-label">Onboarding</span>
          <button className="btn" onClick={() => p({ finishedOnboarding: false })}>
            Run again
          </button>
        </div>
      </section>

      <section className="card">
        <h2>Shared state</h2>
        <pre className="state-dump">{JSON.stringify(state, null, 2)}</pre>
      </section>
    </div>
  );
}

function fmtTime(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

export function DashboardSession() {
  const { sessionId } = useParams({ from: "/dashboard/session/$sessionId" });
  const [rec, setRec] = useState<SessionRecord | null | "loading">("loading");
  const [regenerating, setRegenerating] = useState(false);
  const live = useSharedState()?.session?.id === sessionId;

  useEffect(() => {
    let active = true;
    void getSession(sessionId).then((r) => active && setRec(r));
    // While analysis is still running, poll until notes arrive.
    const timer = setInterval(async () => {
      const r = await getSession(sessionId);
      if (active) setRec(r);
      if (r && r.status === "finished") clearInterval(timer);
    }, 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [sessionId]);

  if (rec === "loading") return <div className="dash-page"><p className="muted">Loading…</p></div>;
  if (!rec) return <div className="dash-page"><p className="muted">Session not found.</p></div>;

  return (
    <div className="dash-page">
      <header className="dash-header">
        <h1>{rec.notes?.title ?? (rec.status === "analyzing" ? "Analyzing…" : "Session")}</h1>
        <p className="muted">
          {new Date(rec.createdAt).toLocaleString()} · {rec.transcript.length} lines · {rec.status}
        </p>
      </header>

      {rec.notes ? (
        <>
          <section className="card">
            <h2>Summary</h2>
            <p style={{ lineHeight: 1.5, whiteSpace: "pre-wrap" }}>{rec.notes.summary || "—"}</p>
          </section>
          {rec.notes.actionItems.length > 0 && (
            <section className="card">
              <h2>Action items</h2>
              <ul style={{ margin: "8px 0 12px", lineHeight: 1.6 }}>
                {rec.notes.actionItems.map((a, i) => (
                  <li key={i}>{a}</li>
                ))}
              </ul>
            </section>
          )}
          {rec.notes.followUpEmail && (
            <section className="card">
              <h2>Follow-up email</h2>
              <pre className="state-dump" style={{ whiteSpace: "pre-wrap" }}>{rec.notes.followUpEmail}</pre>
            </section>
          )}
        </>
      ) : (
        <section className="card">
          <p className="row-hint" style={{ padding: "10px 0" }}>
            {regenerating || (rec.status === "analyzing" && !live)
              ? "Generating notes from the transcript…"
              : rec.notesError
                ? `Notes failed: ${rec.notesError}`
                : "No notes."}
          </p>
        </section>
      )}

      {!live && rec.transcript.length > 0 && (rec.status === "finished" || rec.status === "analyzing") && (
        <div className="row" style={{ border: 0 }}>
          <span className="row-hint">
            {rec.status === "analyzing"
              ? "If notes never arrive (e.g. the app quit while analyzing), generate them again."
              : "Uses your current Deep model."}
          </span>
          <button
            className="btn"
            disabled={regenerating}
            onClick={async () => {
              setRegenerating(true);
              try {
                const r = await regenerateNotes(rec.id);
                if (r) setRec(r);
              } finally {
                setRegenerating(false);
              }
            }}
          >
            {regenerating ? "Generating…" : rec.notes ? "Regenerate notes" : "Generate notes"}
          </button>
        </div>
      )}

      <section className="card">
        <h2>Transcript</h2>
        {rec.transcript.length === 0 ? (
          <p className="row-hint" style={{ padding: "8px 0" }}>No speech was transcribed.</p>
        ) : (
          <div style={{ padding: "8px 0 12px", display: "flex", flexDirection: "column", gap: 6 }}>
            {rec.transcript.map((t) => (
              <div key={t.id} style={{ display: "flex", gap: 10 }}>
                <span className="muted" style={{ fontVariantNumeric: "tabular-nums", minWidth: 42 }}>{fmtTime(t.relativeMs)}</span>
                <span style={{ fontWeight: 600, minWidth: 48, color: t.role === "me" ? "var(--accent)" : "var(--text)" }}>
                  {t.role === "me" ? "You" : "Them"}
                </span>
                <span style={{ lineHeight: 1.5 }}>{t.text}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

export function DashboardAbout() {
  return (
    <div className="dash-page">
      <header className="dash-header">
        <h1>About</h1>
        <p className="muted">Fluely is free and open source (MIT). No account, no subscription, no server of ours in the middle.</p>
      </header>
      <section className="card">
        <h2>Where your data goes</h2>
        <p className="row-hint" style={{ padding: "4px 0" }}>
          Transcripts, notes and settings stay on this computer. API keys are encrypted with your OS keychain. Audio and
          chat go only to the providers you pick: use Ollama or LM Studio plus the local Whisper server and nothing leaves
          your machine.
        </p>
      </section>
      <section className="card">
        <h2>Costs</h2>
        <p className="row-hint" style={{ padding: "4px 0" }}>
          Fluely costs nothing. If you use a cloud provider (Claude, OpenAI, Groq, NanoGPT), it bills you directly for what
          you use.
        </p>
      </section>
    </div>
  );
}
