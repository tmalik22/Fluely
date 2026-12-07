# Contributing to Fluely

Thanks for helping! Bug reports, provider reports ("works with X / breaks with Y") and pull requests are all welcome.

## Getting started

```bash
git clone https://github.com/tmalik22/Fluely.git
cd Fluely
npm run setup
npm start
```

Read [AGENTS.md](AGENTS.md) for the commands and conventions, and [docs/HOW_IT_WORKS.md](docs/HOW_IT_WORKS.md) for the architecture. Both apply whether you're a person or an AI agent.

## Pull requests

- Keep each PR to one change, and say how you tested it.
- Run `npm run typecheck` and the self-test closest to your change (`npm run selftest:session`, `selftest:providers`, …).
- For UI changes, include a screenshot. If the change shows up in the README images, run `npm run shots` to regenerate them. It uses made-up data and never touches your mic, screen or settings.
- Ask in an issue before adding a dependency or a large feature.

## Never commit secrets or personal data

- API keys belong in the app's dashboard, never in code, `.env` files, tests or screenshots. Use obviously fake values in tests.
- Don't paste real transcripts, notes, names or customer details into issues, tests or fixtures. Make up examples ("Alex at Acme").
- Before attaching `npm run doctor` output or logs to an issue, check them for anything private.

## Adding a provider

Most providers already work through the OpenAI-compatible adapter: add a preset to `COMPAT_PRESETS` (chat) or `STT_PRESETS` (transcription) in `src/renderer/routes/Dashboard.tsx`. A provider with its own API gets an adapter in `src/main/providers/`, next to `anthropic.ts`.
