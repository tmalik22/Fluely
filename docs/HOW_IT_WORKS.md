# How Fluely works

Electron + TypeScript + React 19 + Vite. The **main process owns all state and does all the work** (provider calls, keys, sessions, persistence). The windows are views: they mirror a shared state object and send requests over IPC.

## Contents

- [Sessions](#sessions)
- [Audio capture](#audio-capture)
- [Transcription](#transcription)
- [Local Whisper server](#local-whisper-server)
- [Answering on the call](#answering-on-the-call)
- [AI providers](#ai-providers)
- [Hide from screen sharing](#hide-from-screen-sharing)
- [Windows, state and IPC](#windows-state-and-ipc)
- [File layout](#file-layout)

## Sessions

A session captures both sides of a call, transcribes them, lets you ask about the meeting live, and writes notes when it ends. `src/main/session.ts` owns it.

- **Start/stop:** the record button on the pill, or `Cmd/Ctrl+Shift+\`. While a session runs, the chat toolbar also has a **Stop** button. After you stop, the pill shows "Ending…" until the last speech is transcribed and saved. A second press during that time, or just after, is ignored.
- **Lifecycle:** start → ongoing → analyzing → finished. Finished sessions are saved as `userData/sessions/<id>.json`.
- **Notes:** the Deep model turns the transcript into a title, summary, action items and a follow-up email, shown on the session's dashboard page. Long transcripts on models with small context windows (OpenAI-compatible) are condensed in parts first. If notes fail, the page shows why and a **Generate notes** button.
- **Crash recovery:** if a session never ended, the dashboard offers to **Resume recording** or to **End it and make notes**. Older unfinished sessions are closed with notes at launch, and starting a new session closes one that's on offer. A resumed session continues the old timeline. A session left "analyzing" by a crash gets its notes written again at the next launch.
- **Inactivity:** after 10 minutes with no new transcript lines, Fluely asks whether you're still in the meeting. Chat turns don't count as activity.

## Audio capture

`src/renderer/lib/audio.ts` captures audio in the renderer, with no external binaries.

- **Roles:** `me` is the microphone (`getUserMedia`). `them` is system/call audio (`getDisplayMedia`; main grants loopback audio). The two roles stay separate end to end.
- **Voice activity detection first:** each role runs Silero VAD (`@ricky0123/vad-web`, the real-time `MicVAD` with a custom `getStream` per role). Only speech segments leave the renderer. Raw audio is never streamed. The worklet and the ONNX wasm are served **same-origin**, so the CSP stays locked down.
- **Tuning:** `preSpeechPadMs: 300`, `redemptionMs: 300`, a 20 s cap per segment, and at most 4 segments in flight per role (main applies backpressure).
- **Cutting a segment** (20 s cap, echo guard, session end) *submits* the speech so far and keeps the same stream alive. The library's defaults would drop that audio, and on resume would reopen the *mic*, which would turn `them` into a second mic.
- **Echo guard** (Preferences → "Pause my mic while they talk", on by default): the mic stops listening while `them` is talking, so their voice leaking into your mic isn't transcribed as you. What you were already saying is still submitted, unless it started less than 500 ms before they did (then it's probably bleed). Turn it off with headphones so crosstalk is kept.
- **Ending a session** tells the chat window to flush any speech in progress, then waits (up to a limit) for transcriptions in flight. That way the last words make it into the transcript and the notes.
- **Capture status is visible:** if either side fails to start, its bar on the pill turns red (hover over it for the reason) and the expanded chat says what to fix. If call audio is live but has been silent for 30 s, the chat says so.
- **Missing Screen Recording permission** is the usual reason call audio fails on macOS. Chromium reports it as `AbortError: Invalid capture constraints`, and the app translates that into the real cause. The unsigned packaged app loses the permission on every `npm run package`.
- **Diagnose:** `npm run selftest:audio` (speakers on, local Whisper running) plays a spoken clip and checks each stage: system-audio stream → it carries sound → a live session turns it into a "them" line.

## Transcription

`src/main/providers/transcription.ts` sends each speech segment (16 kHz WAV) to any OpenAI-compatible `/audio/transcriptions` endpoint:

| Provider | Base URL | Model | Key |
|---|---|---|---|
| Local Whisper (included) | `http://localhost:8000/v1` | ignored (set `WHISPER_MODEL`) | none |
| Groq | `https://api.groq.com/openai/v1` | `whisper-large-v3-turbo` | yes |
| OpenAI | `https://api.openai.com/v1` | `whisper-1` | yes |

Whisper invents lines on silence ("you", "thank you"…). Those are dropped when the clip is shorter than 2 s. Each chat turn includes the transcript lines that haven't been sent yet, tracked by line ID because lines can finish out of order.

## Local Whisper server

`tools/whisper-server/` is a small OpenAI-compatible speech-to-text server built on faster-whisper. It decodes WAV itself, so it doesn't depend on PyAV. It needs [uv](https://docs.astral.sh/uv/) and nothing else: uv fetches Python 3.12 and the dependencies.

```bash
npm run whisper          # just the server
npm run start:local      # the server + Fluely, stopped together
```

| Variable | Default | Notes |
|---|---|---|
| `WHISPER_MODEL` | `small.en` | `base.en` is faster, `medium.en` / `large-v3` more accurate. Use `small` or `large-v3` for languages other than English. |
| `WHISPER_PORT` | `8000` | Matches Fluely's default transcription URL. |
| `WHISPER_DEVICE` | `auto` | Apple Silicon: GPU for short clips, CPU for long ones. `cpu` turns the GPU off. |
| `WHISPER_GPU_MAX_SEC` | `12` | Longest clip sent to the GPU. |
| `WHISPER_COMPUTE` | `int8` | CTranslate2 compute type on the CPU. |

The first run downloads the model (~0.5 GB for `small.en`). On an Apple Silicon Mac, the GPU roughly halves the time for short clips. The GPU backend is experimental, so on any failure the server falls back to the CPU. The server prints how long each clip took. `GET /health` reports whether it's ready.

## Answering on the call

The rules are in `src/shared/assist.ts`; the loop is in `src/renderer/routes/Chat.tsx`.

- **Auto-answer** (the **Auto** button in the toolbar, or Preferences; on by default): when the other side finishes a turn that asks something, the chat sends a turn on its own and the suggested reply appears in a highlighted bubble. It waits **700 ms** after their last line. It never fires while they're still talking, while a line is still being transcribed, or once you've started replying. Each question fires once. A follow-up before you reply fires again with just the new line.
- **What counts as a question:** a line with a `?` (but not a bare tag like "…, right?"), or one that starts with what / how / can you / walk me through / tell me…, and is at least three words long.
- **`⌘↵` with an empty box** (or the **Answer** button) asks "what should I say?" about whatever was just said. Use it for objections and statements, which auto-answer deliberately ignores.
- **Your call context** (dashboard) is added to the system prompt as ground truth. Without it, answers use placeholders like `[confirm pricing]` instead of inventing facts.
- **How you talk** (dashboard): suggested answers copy its style, not its content. Without it, they follow your own lines from the call.
- **Prompt shape:** turns carry a `[Meeting transcript]` block followed by a `[Fluely: …]` cue. The system prompt tells the model to answer cues with words you can say out loud: first person, 1–3 sentences, then up to three bullets.
- **Copy / Type it** (`src/main/insert.ts`): *Type it* pastes into the app you were using, at its cursor, and then restores your clipboard. It pastes rather than typing, so it's instant and keeps Unicode and newlines. macOS needs Accessibility permission. Windows uses PowerShell `SendKeys`. Linux needs `xdotool`.
- **Screen:** with Screen on, main attaches one screenshot of the pill's display to that turn, with the app's own windows excluded. Only the current turn carries the image. The image is PNG, or JPEG when a busy screen would go over vision size limits.

## AI providers

`src/main/providers/` has two adapters behind one switch. Keys and all provider calls stay in the **main process**. The renderer only learns *whether* a key is set, never its value.

- **Claude (Anthropic):** official SDK, streaming, prompt caching on the conversation. **Model** answers live questions (default `claude-haiku-5-5`, low effort). **Deep model** handles answers when Deep is on, and notes (default `claude-opus-5-5`, high effort).
- **OpenAI-compatible:** one implementation covers OpenAI, Groq, NanoGPT, Ollama, LM Studio and anything else that speaks `/v1/chat/completions`. It sends only `model`, `stream` and `messages`, so it works with strict endpoints. The **presets** fill in the base URL and load that endpoint's model list. Switching hosts clears a model name from the old one, and a name that isn't in the list is flagged. Screenshots need a vision model.
- **Keys at rest:** encrypted with Electron `safeStorage` (the macOS Keychain, DPAPI on Windows, libsecret/kwallet on Linux) and stored as ciphertext in `userData/secrets.json`. See `src/main/secrets.ts`.
- **Turn size** (`src/shared/chatLimits.ts`): each turn resends the conversation, cut from the oldest end once it outgrows the provider's budget (400,000 characters on Claude, 60,000 on OpenAI-compatible, which may be a small local model). New transcript in one message is capped the same way and keeps the newest lines. Main validates against the same limits.
- **Streaming:** main → renderer over IPC (`chat-delta` / `chat-done` / `chat-error`). The renderer sends `chat-start` / `chat-abort`. Payloads are Zod-validated and their sender origin is checked.

## Hide from screen sharing

`src/main/invisibility.ts` applies these to every window, and applies them again whenever a window is recreated:

- `setContentProtection(true)`, which does the real work. On macOS it sets `NSWindowSharingType = none`; on Windows, `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)`. Both take the window out of the OS **capture pipeline**, so screen sharing and screen recording that go through it (Zoom, Meet, Teams, QuickTime, most recorders) don't show it.
- `setSkipTaskbar`, `setAlwaysOnTop("screen-saver")`, `setVisibleOnAllWorkspaces`, and, with "Don't take focus while hidden", `setFocusable(false)` on the overlay windows. The dock icon and tray icon are hidden too.
- **Screenshots exclude Fluely itself:** before capturing, it turns protection on for every window, waits for the compositor, then captures. It retries 3 times at 500 ms, caps the longest edge at 1920 px, and encodes PNG (JPEG if the PNG would be too large).

**This hides windows from capture, not from the computer.** Fluely is still visible to: other apps that list windows, the process list, a hardware capture card or HDMI splitter, and a camera pointed at the screen. On Linux there's no OS support for capture exclusion.

Prove it on your machine: `npm run selftest:invisibility` paints a red probe window, captures the screen with protection off and then on, and checks that the region goes from red to not red. It needs Screen Recording permission. Without it, the test says so instead of passing on a black frame.

## Windows, state and IPC

- **One renderer bundle**, hash routes: `/control` (the pill), `/chat`, `/dashboard`, `/notification`, `/onboarding`, `/splash`. Windows load `https://app.localhost/#/<route>`. Main serves that origin from `dist/renderer` with `protocol.handle`, and other origins pass through.
- **Windows are created once** and shown or hidden from state, never created or destroyed by UI actions.
- **Shared state** (`src/shared/state.ts`): a Zod schema, written atomically to `userData/shared-state.json` (`.tmp` + rename). Main is the only writer. It's parsed on load, or reset if it doesn't parse. New settings get their defaults on load (`withPersistedDefaults`). Don't use Zod `.default()` in the state schema: in Zod 4 it fires inside `.partial()` and would overwrite the setting on every patch.
- **Renderer writes are allowlisted:** renderers may only patch keys in `RENDERER_WRITABLE_KEYS`. The live session, key presence and capture flags are owned by main.
- **App phase:** `onboarding` until `finishedOnboarding`, then `splash` until all three app windows report they've loaded, then `app`.
- **Global shortcuts:** toggle chat (`Cmd/Ctrl+\`) and toggle session (`Cmd/Ctrl+Shift+\`) are always on in the app phase. Submit, clear, scroll and type-answer (`Cmd/Ctrl+Shift+Enter`) are registered only while the chat is visible.
- **Security:** `contextIsolation` on, `nodeIntegration` off, sandboxed preload exposing only `{ on, send, invoke, platform }`. Every IPC channel checks the sender's origin and validates its payload with Zod.

## File layout

```
src/shared/state.ts       Zod schema, defaults, sanitize(), derived predicates (phase, shouldShow*)
src/shared/ipc.ts         channel names + payload types, APP_ORIGIN
src/shared/providers.ts   provider config schema + defaults (non-secret), key slot names
src/shared/session.ts     persisted session record + notes schema
src/shared/assist.ts      auto-answer rules (is this a question? which lines are pending?)
src/shared/chatLimits.ts  per-provider turn budgets
src/main/index.ts         boot: protocol, store, windows, IPC, effects, capture permissions
src/main/store.ts         shared state store: load → parse-or-reset, atomic write, patch()
src/main/effects.ts       after every change: theme, dock, tray, inactivity timer, windows, invisibility, shortcuts
src/main/windows.ts       window options/sizes, positioning, drag, chat height
src/main/ipc.ts           sender checks + Zod on every channel; renderer patch allowlist
src/main/session.ts       session lifecycle, transcription fan-in, persistence, recovery, notes
src/main/chat.ts          streaming chat turns (+ screenshot attach), provider Test
src/main/providers/       Anthropic SDK, OpenAI-compatible chat, OpenAI-compatible STT
src/main/secrets.ts       safeStorage-encrypted API keys (main only)
src/main/invisibility.ts  content protection per window, self-excluding screenshots
src/main/insert.ts        Copy / Type it: clipboard + paste into the focused app
src/main/protocol.ts      https://app.localhost → dist/renderer
src/main/*-selftest.ts    self-tests (run with --selftest=<name>, throwaway profile)
src/main/demo-shots.ts    npm run shots: README images from a scripted, made-up call
src/preload/index.cts     sandboxed bridge
src/renderer/             React UI: routes/ (Chat, Control, Dashboard, Popups) and lib/ (audio, IPC clients)
scripts/                  setup, doctor, start-local, package, VAD asset copy
tools/whisper-server/     local OpenAI-compatible Whisper server
```
