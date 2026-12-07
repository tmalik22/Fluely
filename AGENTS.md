# AGENTS.md

Instructions for AI coding agents (Claude Code, Cursor, Codex, Copilot…) working in this repo.

**If the user just wants Fluely installed and running**, follow the step-by-step guide in the prompt in [SETUP_WITH_AI.md](SETUP_WITH_AI.md). The short version is below.

## Setup runbook

1. Check that `node -v` is 22.12 or newer and that git is installed.
2. Run `npm run setup`. It installs dependencies, then runs `npm run doctor`, which exits non-zero if something blocking is missing.
3. Start the app:
   - `npm run start:local` when transcription runs on the local Whisper server (needs `uv`).
   - `npm start` otherwise.
4. The user finishes setup **in the app**: they grant permissions on the welcome screen, then complete the dashboard's "Get set up" card (AI provider + key, transcription preset + key).

**Never ask for API keys in chat, and never write them to files, env vars or commits.** Keys are entered in the dashboard and encrypted with the OS keychain. The app does not read keys from env or `.env`.

On macOS, call audio needs Screen Recording permission for "Electron" (`npm start`) or "Fluely" (packaged), and the app must be restarted after it's granted. If there are "me" lines but no "them" lines, that's the cause.

## Commands

| Command | What it does |
|---|---|
| `npm run setup` / `npm run doctor` | install + check / check only (read-only) |
| `npm start` | build, then launch Electron |
| `npm run start:local` | local Whisper server + app, stopped together |
| `npm run whisper` | local Whisper server only (`tools/whisper-server`, port 8000) |
| `npm run typecheck` | `tsc --noEmit` for main, preload and renderer |
| `npm run build` | compile main/preload to `dist-electron/`, bundle the renderer to `dist/` |
| `npm run package` | unsigned `release/Fluely-<platform>-<arch>/Fluely.app` |
| `npm run selftest:<name>` | real Electron self-tests, throwaway profile (see below) |
| `npm run shots` | regenerate `docs/images/` from the real app with a scripted, made-up call (mic/screen denied, AI stubbed) |

Self-tests: `providers` and `session` run anywhere. `phase1` opens windows. `invisibility` needs Screen Recording. `audio` needs Screen Recording, speakers and local Whisper. `assist` uses the real microphone, so noise in the room can fail some checks; re-run it in a quiet room before blaming the code.

## Architecture in one minute

- **Main owns everything.** State (`src/shared/state.ts`, Zod) lives in main and is written atomically to `userData/shared-state.json`. Renderers mirror it and may only patch keys in `RENDERER_WRITABLE_KEYS`.
- **Keys and provider calls never touch the renderer.** `src/main/secrets.ts` (safeStorage) and `src/main/providers/` (the Anthropic SDK plus one OpenAI-compatible adapter for chat and one for speech-to-text).
- **Audio** is captured in the renderer (`src/renderer/lib/audio.ts`): mic = `me`, system loopback = `them`, Silero VAD, 16 kHz WAV segments sent to main.
- **Sessions** (`src/main/session.ts`): lifecycle, transcription fan-in, persistence, crash recovery, notes.
- **Auto-answer rules** are in `src/shared/assist.ts`; the chat loop and system prompt are in `src/renderer/routes/Chat.tsx`.
- More detail: [docs/HOW_IT_WORKS.md](docs/HOW_IT_WORKS.md).

## Conventions

- TypeScript strict, ESM. Main compiles with `tsc`; the renderer builds with Vite. Validate every IPC payload with Zod and check its sender (`assertSender`).
- Don't use Zod `.default()` in the state schema. It fires inside `.partial()` and overwrites settings on every patch. Add new settings to the defaults instead; `withPersistedDefaults` fills them in on load.
- Windows are created once and shown or hidden from state. Don't create or destroy them in UI handlers.
- Ask before adding a dependency. Keep the renderer free of secrets and model names.
- Run `npm run typecheck`, plus the self-test closest to your change, before calling it done.
