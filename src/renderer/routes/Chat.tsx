// Chat panel under the pill. Answers stream from the active LLM provider (Claude or an
// OpenAI-compatible endpoint); the provider and key live in the main process.
import { useCallback, useEffect, useRef, useState } from "react";
import { MainToRenderer, RendererToMain, type ChatScrollPayload, type TypeTextResult } from "../../shared/ipc.js";
import { AudioCapture } from "../lib/audio.js";
import { bridge } from "../lib/bridge.js";
import { AUTO_ANSWER_SETTLE_MS, pendingQuestion } from "../../shared/assist.js";
import { CHAT_INPUT_MAX, historyBudget, historyCut, transcriptBlock, transcriptBlockMax } from "../../shared/chatLimits.js";
import type { TranscriptLine } from "../../shared/state.js";
import { startChat, type ChatMessage } from "../lib/chatClient.js";
import { IconCollapse, IconEyeOff, IconExpand, IconScreen, IconSend } from "../lib/icons.js";
import { endSession } from "../lib/sessionsClient.js";
import { patchState, useChannel, useReportLoaded, useSharedState } from "../lib/sharedState.js";

type LocalMessage = {
  id: string;
  role: "user" | "assistant";
  text: string; // what's shown in the bubble
  sent?: string; // what was actually sent to the model (user turns include transcript context)
  pending?: boolean;
  error?: boolean;
  kind?: TurnKind; // user turns: typed question, ⌘↵ assist, or auto-answer to their question
  suggestion?: boolean; // assistant turns answering an assist/auto cue: shown prominently
  screen?: "attached" | "failed"; // user turns: whether a screenshot went with it
  screenDetail?: string;
};

// Feedback on the last Copy / Type it, shown under that answer.
type OutputNote = { id: string; text: string; error?: boolean };
const TYPE_SHORTCUT_LABEL = window.bridge.platform === "darwin" ? "⌘⇧↵" : "Ctrl+Shift+Enter";

const SYSTEM_PROMPT =
  "You are Fluely, a desktop meeting copilot. You are listening to a live call: the app " +
  "transcribes it for you and delivers it inline as blocks marked [Meeting transcript], where " +
  "'Me:' is the user you're helping and 'Them:' is the other side. Treat those lines as what you " +
  "heard on the call — never tell the user you can't hear audio or ask them to paste what was " +
  "said; the transcript arrives on its own. If no transcript has come through yet and there's no " +
  "screenshot to work from, say you're not " +
  "picking up any call audio yet (the user may need to grant Screen & System Audio Recording " +
  "permission) rather than claiming you can't hear calls at all. The transcript is machine-made " +
  "and may be garbled; answer the most likely meaning. The speaker labels can be wrong too: when " +
  "the call is heard through the user's microphone, the other side's words show up under 'Me:'. " +
  "A 'Me:' line that is plainly the other person (it asks the user a question, say) is theirs.\n\n" +
  "When the latest message has an image attached, it is a screenshot of the user's screen taken " +
  "the moment they asked (Fluely's own windows are hidden from it). Read it closely: a question, " +
  "task, code, document, slide or chat visible there is often exactly what they need help with, " +
  "even when nobody has said it out loud. Use it together with the transcript, and point at things " +
  "plainly ('the second function', 'the error at the bottom') instead of describing the screenshot " +
  "or mentioning that you were sent one. Only the visible part of the screen is captured: if what " +
  "they need is cut off, answer from what you can see and say briefly what's missing so they can " +
  "scroll and ask again.\n\n" +
  "Your main job is helping the user answer in the moment. A user message that ends with a line " +
  "starting '[Fluely:' means: tell them what to say next. Reply with the words themselves, as the " +
  "user, first person, ready to say out loud right now. Start with the answer: no preamble, no " +
  "'You could say', no quotation marks. One to three sentences is usually right; when they've " +
  "been asked to explain something (an interview or technical question), go up to five or six " +
  "so the answer is complete. Then, only if it helps, add up to three terse bullets for the " +
  "user's eyes only: a supporting fact or number, or a question to ask back. Never invent " +
  "prices, numbers, customer names, features, or commitments that aren't in the user's context " +
  "or the conversation — where one is needed, put a short placeholder like [confirm pricing]. " +
  "When the user types a question instead, answer it briefly and plainly, the way a sharp " +
  "colleague would lean over and tell them, and say so when you're unsure rather than guessing.\n\n" +
  "The words to say have to sound like this person talking, not like an assistant writing. " +
  "Write for the ear: contractions, everyday words, short sentences that follow on from each " +
  "other the way speech does. It's fine to open with 'Yeah', 'So', 'Right' or 'Honestly' when " +
  "that's how the moment would go. Make the point and stop. Take vocabulary, formality, sentence " +
  "length and habitual phrases from how the user actually talks: their voice sample when one is " +
  "given below, and their own 'Me:' lines on this call. Be no more polished, formal or " +
  "enthusiastic than they are. To explain something technical, say the plain idea first and " +
  "then one concrete example, as you would to someone across a table, rather than reciting a " +
  "definition. Leave out everything that makes text read as machine-written: openers such as " +
  "'Great question', 'Certainly', 'Absolutely' or 'I'd be happy to'; filler such as 'it's worth " +
  "noting', 'essentially', 'in terms of' or 'at the end of the day'; showy words such as " +
  "'leverage', 'robust', 'seamless', 'crucial' or 'delve'; 'it's not just X, it's Y' and other " +
  "set-piece contrasts; groups of three for rhythm; rhetorical questions; a closing line that " +
  "sums up or offers more help. No markdown, headings, bold or dashes in the words to say.";

function systemPrompt(callContext: string, voiceSample: string): string {
  let prompt = SYSTEM_PROMPT;
  const voice = voiceSample.trim();
  if (voice) {
    prompt +=
      "\n\nHow the user talks, in their own words. Copy the style (word choice, rhythm, how formal, " +
      `how long), never the content:\n<voice_sample>\n${voice}\n</voice_sample>`;
  }
  const ctx = callContext.trim();
  if (ctx) {
    prompt += `\n\nAbout the user and what they sell, written by the user — treat it as ground truth:\n<user_context>\n${ctx}\n</user_context>`;
  }
  return prompt;
}

type SharedStateLines = readonly TranscriptLine[] | undefined;

// What a turn was for. "typed": the user asked something. "assist": they asked what to say
// (⌘↵ with an empty box). "auto": the other side asked a question and Fluely answered.
type TurnKind = "typed" | "assist" | "auto";
const ASSIST_CUE = "[Fluely: help me respond to what's happening on the call right now — what should I say next?]";
const AUTO_CUE = "[Fluely: they just asked me something — what should I say back?]";

function CaptureWarning(props: { state: NonNullable<ReturnType<typeof useSharedState>>; silentTooLong: boolean }) {
  const { me, them } = props.state.captureStatus;
  const lines: string[] = [];
  if (them.state === "failed") lines.push(`Not hearing the call: ${them.detail ?? "capture failed"}`);
  else if (props.silentTooLong)
    lines.push(
      "No call audio yet. If the other side has been talking, check System Settings → Privacy & Security → Screen & System Audio Recording for Fluely.",
    );
  if (me.state === "failed") lines.push(`Not hearing you: ${me.detail ?? "capture failed"}`);
  if (!lines.length) return null;
  return (
    <div className="capture-warning" role="status">
      {lines.map((l) => (
        <p key={l}>{l}</p>
      ))}
    </div>
  );
}

export function Chat() {
  const state = useSharedState();
  useReportLoaded("isChatWindowLoaded", state);

  const [draft, setDraft] = useState("");
  const [messages, setMessages] = useState<LocalMessage[]>([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const messagesRef = useRef<LocalMessage[]>([]);
  const abortRef = useRef<(() => void) | null>(null);
  // Transcript lines already sent to the model, so each message carries only new speech.
  // Tracked by id, not time: lines finish transcribing out of order, so a line that
  // started earlier can become ready after a later one was already sent.
  const sentLineIdsRef = useRef<Set<string>>(new Set());
  // Id of the oldest message still sent to the model; null while the whole conversation fits.
  const historyFromRef = useRef<string | null>(null);
  const captureRef = useRef<AudioCapture | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [outputNote, setOutputNote] = useState<OutputNote | null>(null);
  messagesRef.current = messages;

  const expanded = state?.chatWindowIsExpanded ?? false;

  // showChat false closes menus.
  useEffect(() => {
    if (state && !state.showChat) setMenuOpen(false);
  }, [state?.showChat]);

  // Capture + transcribe while a session is active. Runs only in the chat window, so a
  // single capture instance exists. Keyed on session id so resume/restart re-arms it.
  const sessionId = state?.session?.id ?? null;
  const sessionStartedAt = state?.session?.createdOrResumedAt;
  const transcriptLen = state?.session?.transcript.length ?? 0;
  const transcriptBodyRef = useRef<HTMLDivElement>(null);
  // "Call audio is live but silent" is only worth flagging after a while: nobody may
  // have spoken yet.
  const [silentTooLong, setSilentTooLong] = useState(false);
  const themLive = state?.captureStatus.them.state === "live" && !state.captureStatus.them.heardAudio;
  useEffect(() => {
    setSilentTooLong(false);
    if (!themLive) return;
    const t = window.setTimeout(() => setSilentTooLong(true), 30_000);
    return () => window.clearTimeout(t);
  }, [themLive]);
  useEffect(() => {
    const el = transcriptBodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [transcriptLen]);
  useEffect(() => {
    if (!sessionId || !sessionStartedAt) return;
    // Open + expand the chat so the live transcript is visible when a session starts.
    void patchState({ showChat: true, chatWindowIsExpanded: true });
    // Echo-guard setting is read when capture starts; a change applies to the next session.
    const capture = new AudioCapture(new Date(sessionStartedAt).getTime(), state?.echoGuard ?? true);
    captureRef.current = capture;
    void capture.start();
    return () => {
      if (captureRef.current === capture) captureRef.current = null;
      void capture.destroy();
    };
  }, [sessionId, sessionStartedAt]);

  // Session ending: submit any speech still in progress, then tell main it can finish.
  useChannel(MainToRenderer.audioFlush, () => {
    void (captureRef.current?.flush() ?? Promise.resolve())
      .catch((e) => console.warn("[audio] flush failed:", e))
      .finally(() => bridge.send(RendererToMain.audioFlushed));
  });

  const patchMsg = (id: string, fn: (m: LocalMessage) => LocalMessage) =>
    setMessages((list) => list.map((m) => (m.id === id ? fn(m) : m)));

  /**
   * Send one turn. `text` is the user's typed question, or the shown label for an assist
   * or auto turn (whose sent content is the transcript plus an "[Fluely: …]" cue).
   */
  const sendTurn = useCallback((kind: TurnKind, text: string) => {
    if (streaming || !state) return;
    const userId = crypto.randomUUID();
    const replyId = `${userId}-r`;
    const budget = historyBudget(state.providers.activeChat);

    // Prepend any transcript lines spoken since the last message, so the model has the
    // new context without re-sending the whole meeting each turn.
    const ready = (state?.session?.transcript ?? []).filter((t) => t.status === "ready" && t.text);
    const sentIds = sentLineIdsRef.current;
    const fresh = ready.filter((t) => !sentIds.has(t.id));
    const contextBlock = transcriptBlock(
      fresh.map((t) => ({ role: t.role, text: t.text ?? "" })),
      transcriptBlockMax(budget),
    );
    for (const t of fresh) sentIds.add(t.id);

    const cue = kind === "auto" ? AUTO_CUE : kind === "assist" ? ASSIST_CUE : null;
    const sent = contextBlock + (cue ?? text);

    // Conversation sent to the model: prior turns (minus any error bubbles) + this one,
    // starting where it did last turn unless it has outgrown the provider's budget.
    const turns = [
      ...messagesRef.current
        .filter((m) => !m.error && !m.pending)
        .map((m) => ({ id: m.id, role: m.role, content: m.sent ?? m.text })),
      { id: userId, role: "user" as const, content: sent },
    ];
    const from = Math.max(0, turns.findIndex((m) => m.id === historyFromRef.current));
    const cut = historyCut(turns, from, budget);
    historyFromRef.current = cut > 0 ? turns[cut]!.id : null;
    const history: ChatMessage[] = turns.slice(cut).map(({ role, content }) => ({ role, content }));

    setMessages((m) => [
      ...m,
      { id: userId, role: "user", text, sent, kind },
      { id: replyId, role: "assistant", text: "", pending: true, suggestion: cue !== null },
    ]);
    if (kind === "typed") setDraft(""); // an auto answer mustn't wipe what they're typing
    setStreaming(true);
    if (!expanded) void patchState({ chatWindowIsExpanded: true });

    const { abort } = startChat(
      { system: systemPrompt(state.callContext, state.voiceSample), messages: history },
      {
        onMeta: ({ screenshot, detail }) =>
          patchMsg(userId, (m) => ({ ...m, screen: screenshot, screenDetail: detail })),
        onText: (delta) =>
          patchMsg(replyId, (m) => ({ ...m, text: m.text + delta, pending: false })),
        onDone: (aborted) => {
          setStreaming(false);
          abortRef.current = null;
          patchMsg(replyId, (m) => ({
            ...m,
            pending: false,
            text: m.text || (aborted ? "(stopped)" : "(no response)"),
          }));
        },
        onError: (message) => {
          setStreaming(false);
          abortRef.current = null;
          patchMsg(replyId, (m) => ({ ...m, pending: false, error: true, text: message }));
        },
      },
    );
    abortRef.current = abort;
  }, [expanded, streaming, state]);

  // Enter / ⌘↵: send what's typed; with an empty box during a call, ask what to say.
  const submit = useCallback(() => {
    const text = draft.trim();
    if (text) sendTurn("typed", text);
    else if (state?.session) sendTurn("assist", "What should I say?");
  }, [draft, sendTurn, state?.session]);

  // Auto-answer: once the other side finishes a turn that asks something, suggest a reply.
  // Lines from before this chat saw the session (a resume, or a cleared conversation) are
  // skipped so an old question doesn't fire.
  const autoSkipRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    autoSkipRef.current = new Set((state?.session?.transcript ?? []).map((t) => t.id));
  }, [sessionId]); // seed once per session
  // Through a ref: sendTurn changes with every shared-state update (voice activity flips
  // constantly during a call), which would keep restarting the settle timer below.
  const sendTurnRef = useRef(sendTurn);
  sendTurnRef.current = sendTurn;
  // Every state update is a fresh copy, so key the timer on *which* lines are pending,
  // not on the transcript array, or unrelated updates would keep restarting it.
  const findPending = (lines: SharedStateLines) =>
    pendingQuestion(lines ?? [], new Set([...sentLineIdsRef.current, ...autoSkipRef.current]));
  const transcriptRef = useRef<SharedStateLines>(undefined);
  transcriptRef.current = state?.session?.transcript;
  const pendingKey = state?.autoAnswer ? (findPending(state.session?.transcript)?.lineIds.join(",") ?? null) : null;
  const themTalking = state?.themHasVoiceActivity ?? false;
  useEffect(() => {
    if (!pendingKey || streaming || themTalking) return;
    // New speech, a new line, a stream starting, or the setting flipping cancels this.
    const t = window.setTimeout(() => {
      const q = findPending(transcriptRef.current); // re-check: a session switch reseeds the skip set
      if (q && q.lineIds.join(",") === pendingKey) sendTurnRef.current("auto", `They asked: “${q.question}”`);
    }, AUTO_ANSWER_SETTLE_MS);
    return () => window.clearTimeout(t);
  }, [pendingKey, streaming, themTalking]);

  const stop = useCallback(() => abortRef.current?.(), []);

  // Copy an answer, or type it into the app the user is in (main pastes it there).
  const noteTimer = useRef<number | undefined>(undefined);
  const showNote = (note: OutputNote) => {
    setOutputNote(note);
    window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(() => setOutputNote(null), note.error ? 6000 : 1800);
  };
  const copyAnswer = (m: LocalMessage) => {
    void bridge
      .invoke(RendererToMain.copyText, m.text)
      .then(() => showNote({ id: m.id, text: "Copied" }))
      .catch((e) => showNote({ id: m.id, text: String(e), error: true }));
  };
  const typeAnswer = (m: LocalMessage) => {
    void bridge
      .invoke<TypeTextResult>(RendererToMain.typeText, m.text)
      .then((r) => showNote(r.ok ? { id: m.id, text: "Typed" } : { id: m.id, text: r.message, error: true }))
      .catch((e) => showNote({ id: m.id, text: String(e), error: true }));
  };
  // Shortcut: type the newest finished answer.
  useChannel(MainToRenderer.chatTypeAnswer, () => {
    const latest = [...messagesRef.current].reverse().find((m) => m.role === "assistant" && !m.pending && !m.error && m.text);
    if (latest) typeAnswer(latest);
  });

  useChannel(MainToRenderer.chatSubmit, submit);
  useChannel(MainToRenderer.chatFocusInput, () => inputRef.current?.focus());
  useChannel(MainToRenderer.chatBlurInput, () => inputRef.current?.blur());
  useChannel(MainToRenderer.chatClearInput, () => setDraft(""));
  useChannel<ChatScrollPayload>(MainToRenderer.chatScroll, ({ deltaY }) =>
    listRef.current?.scrollBy({ top: deltaY, behavior: "smooth" }),
  );

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages.length]);
  // Follow an answer as it streams in, unless the user has scrolled up to read.
  const followRef = useRef(true);
  const lastTextLen = messages.at(-1)?.text.length ?? 0;
  useEffect(() => {
    const el = listRef.current;
    if (el && followRef.current) el.scrollTo({ top: el.scrollHeight });
  }, [lastTextLen]);

  if (!state) return null;

  return (
    <div className={`chat ${expanded ? "is-expanded" : ""}`}>
      <div className="chat-toolbar">
        <button
          className={`chip ${state.screenUse === "required" ? "is-on" : ""}`}
          title="Attach a screenshot to each message"
          onClick={() => void patchState({ screenUse: state.screenUse === "required" ? "off" : "required" })}
        >
          <IconScreen /> Screen {state.screenUse === "required" ? "on" : "off"}
        </button>
        <button
          className={`chip ${state.smartMode ? "is-on" : ""}`}
          title="Slower, more thorough answers"
          onClick={() => void patchState({ smartMode: !state.smartMode })}
        >
          Deep {state.smartMode ? "on" : "off"}
        </button>
        <button
          className={`chip ${state.autoAnswer ? "is-on" : ""}`}
          title="Suggest an answer as soon as they ask you a question"
          onClick={() => void patchState({ autoAnswer: !state.autoAnswer })}
        >
          Auto {state.autoAnswer ? "on" : "off"}
        </button>
        {state.session && (
          <button
            className="chip chip-stop"
            title={state.sessionEnding ? "Saving the last of the transcript…" : "Stop listening and end this session"}
            disabled={state.sessionEnding}
            onClick={() => void endSession()}
          >
            <i className={!state.sessionEnding && (state.meHasVoiceActivity || state.themHasVoiceActivity) ? "live" : ""} />
            {state.sessionEnding ? "Ending…" : "Stop"}
          </button>
        )}
        <div className="chat-toolbar-spacer" />
        <div className="menu-anchor">
          <button className="chip" onClick={() => setMenuOpen((o) => !o)} aria-expanded={menuOpen}>
            •••
          </button>
          {menuOpen && (
            <div className="menu" role="menu">
              <button
                role="menuitem"
                onClick={() => {
                  setMessages([]);
                  // The model forgets the conversation, so the next message resends the
                  // whole transcript so far.
                  sentLineIdsRef.current = new Set();
                  historyFromRef.current = null;
                  // ...but don't auto-answer questions from before the clear.
                  for (const t of state.session?.transcript ?? []) autoSkipRef.current.add(t.id);
                  setMenuOpen(false);
                }}
              >
                Clear conversation
              </button>
              <button role="menuitem" onClick={() => { void patchState({ showDashboard: true }); setMenuOpen(false); }}>
                Open dashboard
              </button>
            </div>
          )}
        </div>
        <button
          className="chip icon-only"
          title={expanded ? "Collapse" : "Expand"}
          onClick={() => void patchState({ chatWindowIsExpanded: !expanded })}
        >
          {expanded ? <IconCollapse /> : <IconExpand />}
        </button>
      </div>

      {/* Collapsed, the chat is a fixed 140 px; the red mark on the pill covers that case. */}
      {state.session && expanded && <CaptureWarning state={state} silentTooLong={silentTooLong} />}

      {state.session && expanded && (
        <div className="live-transcript">
          <div className="live-transcript-head">
            <span className={`rec-dot ${state.meHasVoiceActivity || state.themHasVoiceActivity ? "live" : ""}`} />
            Live transcript
          </div>
          <div ref={transcriptBodyRef} className="live-transcript-body">
            {state.session.transcript.length === 0 ? (
              <p className="tline-empty">Listening… speak and lines will appear here.</p>
            ) : (
              state.session.transcript.map((t) => (
                <div key={t.id} className={`tline ${t.role}`}>
                  <b>{t.role === "me" ? "You" : "Them"}</b>{" "}
                  {t.status === "transcribing" ? <i className="tline-pending">…</i> : t.text}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      <div
        ref={listRef}
        className="chat-list"
        onScroll={(e) => {
          const el = e.currentTarget;
          followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {expanded &&
          (messages.length === 0 ? (
            <p className="chat-empty">
              {!(state.providerKeyPresent.anthropic || state.providers.activeChat === "openai-compat")
                ? "Add a Claude API key in the dashboard (AI provider) to start."
                : state.session
                  ? state.autoAnswer
                    ? "When they ask you something, a suggested answer appears here. ⌘↵ anytime for what to say."
                    : "Press ⌘↵ for what to say next, or ask anything about the call."
                  : "Ask anything about the meeting."}
            </p>
          ) : (
            messages.map((m) => (
              <div
                key={m.id}
                className={`bubble ${m.role} ${m.error ? "is-error" : ""} ${m.kind && m.kind !== "typed" ? "is-cue" : ""} ${m.suggestion ? "is-suggestion" : ""}`}
              >
                {m.pending && !m.text ? <span className="typing" aria-label="Thinking">●●●</span> : m.text}
                {m.role === "assistant" && !m.pending && !m.error && m.text && (
                  <span className="bubble-actions">
                    <button type="button" onClick={() => copyAnswer(m)} title="Copy this answer">
                      Copy
                    </button>
                    <button
                      type="button"
                      onClick={() => typeAnswer(m)}
                      title={`Type this into the app you were in (${TYPE_SHORTCUT_LABEL} types the latest answer)`}
                    >
                      Type it
                    </button>
                    {outputNote?.id === m.id && (
                      <span className={`bubble-note ${outputNote.error ? "is-error" : ""}`}>{outputNote.text}</span>
                    )}
                  </span>
                )}
                {m.screen && (
                  <span
                    className={`bubble-tag ${m.screen === "failed" ? "is-failed" : ""}`}
                    title={m.screen === "failed" ? `Screenshot failed: ${m.screenDetail ?? "unknown error"}` : "Your screen was attached"}
                  >
                    <IconScreen width={10} height={10} /> {m.screen === "failed" ? "screen not attached" : "screen"}
                  </span>
                )}
              </div>
            ))
          ))}
      </div>

      <form
        className="chat-input"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <textarea
          ref={inputRef}
          rows={1}
          value={draft}
          maxLength={CHAT_INPUT_MAX}
          placeholder={state.session ? "Ask, or ⌘↵ for what to say…" : "Ask about the call…"}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
        />
        {streaming ? (
          <button type="button" className="send is-stop" onClick={stop} title="Stop">
            <span className="stop-glyph" aria-hidden />
          </button>
        ) : !draft.trim() && state.session ? (
          <button type="submit" className="assist-btn" title="What should I say? (⌘↵)">
            Answer
          </button>
        ) : (
          <button type="submit" className="send" disabled={!draft.trim()} title="Send">
            <IconSend />
          </button>
        )}
      </form>

      {state.isInvisible && (
        <div className="chat-invisible-note">
          <IconEyeOff width={11} height={11} /> Hidden from screen sharing
        </div>
      )}
    </div>
  );
}
