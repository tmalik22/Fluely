<div align="center">

# Fluely

### The open-source AI meeting copilot. Your model, your keys, your computer.

A free, open-source alternative to Cluely. Live transcript of both sides of any call, suggested answers when someone asks you something, and notes when it ends.<br>
Use **any AI**: Claude, OpenAI, Groq, NanoGPT, or free local models with Ollama or LM Studio.

[![by Trapped Ion Systems](https://img.shields.io/badge/by-Trapped%20Ion%20Systems-7dd3e8?labelColor=070809)](https://trappedionsystems.com)
[![Tip on Ko-fi](https://img.shields.io/badge/tip-Ko--fi-FF5E5B?logo=kofi&logoColor=white)](https://ko-fi.com/timmalik)
[![CI](https://github.com/tmalik22/Fluely/actions/workflows/ci.yml/badge.svg)](https://github.com/tmalik22/Fluely/actions/workflows/ci.yml)
![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)
![macOS · Windows · Linux](https://img.shields.io/badge/macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-desktop-555)
![Node 22.12+](https://img.shields.io/badge/node-22.12%2B-339933?logo=node.js&logoColor=white)

<br><br>

<img src="docs/images/demo.gif" alt="Fluely on a video call: the other person asks about pricing and a suggested answer streams in" width="860">

<sub>The other person asks a question, and a suggested answer appears before you've said a word. (Demo with made-up data.)</sub>

</div>

> **🤖 The quickest way to set up:** open **[SETUP_WITH_AI.md](SETUP_WITH_AI.md)** and copy the prompt into any AI assistant (Claude, ChatGPT, Cursor, Claude Code…). It takes you through setup one step at a time. If the assistant can run commands, it does the setup for you.

---

Fluely sits in a small floating pill over any call: Zoom, Meet, Teams, Slack huddles, or a phone call through your speakers. It writes a live transcript of both sides, suggests what to say when someone asks you a question, answers anything you ask about the conversation, and writes notes and a follow-up email when the call ends.

No account, no subscription, no server of ours. With local models and the included local Whisper server, **nothing leaves your computer**.

## ✨ What it does

- **Live transcript of both sides.** Your microphone is "me" and the call audio is "them". Only speech is sent for transcription, never silence.
- **Suggested answers.** When the other person asks you something, a reply appears, written to be said out loud. Press `⌘↵` with an empty box any time for "what should I say?"
- **Ask about the call.** "What did she say the budget was?" "Summarise the last five minutes." Optionally attach a screenshot. Fluely's own windows are left out of it.
- **Notes when the call ends.** A title, summary, action items and a draft follow-up email, saved on your computer.
- **Answers in your voice.** Add your product, pricing and objection handling ("call context") and a few samples of how you talk. Answers use your facts and sound like you.
- **Copy or Type it.** Copy an answer, or paste it straight into the app you were using.
- **Hidden from screen sharing.** Turn it on and the pill and chat don't show up when you share or record your screen. [What it does and doesn't hide](docs/HOW_IT_WORKS.md#hide-from-screen-sharing)
- **Bring your own AI.** Claude, OpenAI, Groq, NanoGPT, Ollama, LM Studio, or anything else with an OpenAI-compatible API. Transcription: free local Whisper, Groq or OpenAI.
- **Private by design.** No telemetry. API keys are encrypted with your OS keychain. Transcripts and notes stay on your computer.

## 📸 Screenshots

<table>
  <tr>
    <td width="50%" valign="top"><img src="docs/images/chat-ask.png" alt="Asking Fluely about the call during a live session"><br><b>Ask about the call.</b> The live transcript of both sides, with answers you can copy or type straight into another app.</td>
    <td width="50%" valign="top"><img src="docs/images/notes.png" alt="Notes generated after a call: summary, action items and a follow-up email"><br><b>Notes when it ends.</b> Summary, action items and a ready-to-send follow-up email.</td>
  </tr>
  <tr>
    <td width="50%" valign="top"><img src="docs/images/setup.png" alt="The Get set up checklist in Fluely's dashboard"><br><b>Set up in minutes.</b> A checklist shows exactly what's left: an AI key, transcription, permissions.</td>
    <td width="50%" valign="top"><img src="docs/images/hero.png" alt="Fluely's pill and chat floating over a video call"><br><b>Floats over any call.</b> A small pill and chat panel that you can hide from screen sharing.</td>
  </tr>
</table>

<sub>All screenshots come from the real app with a made-up call. Regenerate them with <code>npm run shots</code>.</sub>

## 🧭 Pick a setup

You need two things: an **AI model** (answers questions) and **transcription** (turns call audio into text). Pick one row:

| Setup | AI model | Transcription | Cost | Privacy |
|---|---|---|---|---|
| **Easiest** | Claude key | Groq key | Pay per use. Groq has a free tier. | Text and audio go to those providers |
| **One key** | OpenAI key | The same OpenAI key | Pay per use | Text and audio go to OpenAI |
| **Free & private** | [Ollama](https://ollama.com) (local) | Local Whisper (included) | $0 | Nothing leaves your computer |

Get keys at: [Anthropic](https://console.anthropic.com/settings/keys) · [OpenAI](https://platform.openai.com/api-keys) · [Groq](https://console.groq.com/keys) · [NanoGPT](https://nano-gpt.com). Keys go into the app's dashboard, never into files.

## 🚀 Quick start

**You need:** macOS (best supported), Windows or Linux, [Node.js 22.12+](https://nodejs.org) and [git](https://git-scm.com).

```bash
git clone https://github.com/tmalik22/Fluely.git
cd Fluely
npm run setup
```

`npm run setup` installs everything, then checks your machine and tells you what's missing, if anything. Then start Fluely:

```bash
npm start
```

Using **free local transcription**? Use this instead. It starts the local Whisper server along with Fluely. You need [uv](https://docs.astral.sh/uv/) (on a Mac: `brew install uv`):

```bash
npm run start:local
```

On a Mac you can also double-click **`Launch Fluely.command`**.

### First run

1. **Allow permissions.** The welcome screen asks for:
   - **Microphone**, to hear you.
   - **Screen & system audio**, to hear the other side. On macOS, tick the app in *System Settings → Privacy & Security → Screen Recording*, then **quit and reopen Fluely**.
   - **Accessibility** (optional), only needed for *Type it*.

   With `npm start`, macOS lists the app as **"Electron"**. To get a real **Fluely.app**, see [Make a Mac app](#-make-a-mac-app).
2. **Follow the "Get set up" checklist** at the top of the dashboard:
   - **AI provider:** pick Claude, or pick *OpenAI-compatible* and click a preset (OpenAI, Groq, NanoGPT, Ollama, LM Studio). Paste your key, choose a model (*Load models* lists them) and press **Test**.
   - **Transcription:** click a preset (Local Whisper, Groq or OpenAI). Paste a key if it needs one.
3. **Start a session.** Click the record button on the pill, or press `⌘⇧\` (`Ctrl+Shift+\` on Windows and Linux). Talk, play a video or join a call. Lines appear as **me** and **them**.

Not working? Run `npm run doctor` and see [Troubleshooting](#-troubleshooting).

## 🎛️ Using it

| Do this | How |
|---|---|
| Start / stop a session | Record button on the pill · `⌘⇧\` |
| Show / hide the chat | `⌘\` |
| "What should I say?" | `⌘↵` with an empty box, or the **Answer** button |
| Ask about the call | Type in the chat and press Enter |
| Paste the latest answer into the app you're in | `⌘⇧↵` or **Type it** |
| Slower, more thorough answers | **Deep** toggle in the chat |
| Attach your screen to a question | **Screen** toggle in the chat |
| Past sessions, notes, settings | Dashboard |

On Windows and Linux, use `Ctrl` where it says `⌘`.

**Tips**

- **Fill in "Your call context"** in the dashboard: what you sell, pricing, common objections. Without it, answers put placeholders like `[confirm pricing]` where facts about you go, instead of making them up.
- **Fill in "How you talk"** with a few real messages or things you've said, so suggestions sound like you.
- **Wearing headphones?** Turn off *Pause my mic while they talk* (Preferences) so both voices are kept when you talk over each other.
- **Auto-answer** is on by default. It only reacts to real questions, waits until they've finished talking, and stops once you start answering. Turn it off with **Auto** in the chat toolbar.

## 🍎 Make a Mac app

```bash
npm run package     # creates release/Fluely-darwin-arm64/Fluely.app
```

Move it to Applications. It isn't signed, so the first time you open it, right-click it and choose **Open**. Then give the permissions to **Fluely**. Every rebuild changes the app, so macOS may ask for Screen Recording permission again.

## 🩺 Troubleshooting

| Problem | Fix |
|---|---|
| Not sure what's wrong | Run `npm run doctor`. It checks everything and tells you what to do. |
| Only **me** lines, never **them** | The app doesn't have Screen Recording permission. Grant it (to "Electron" with `npm start`, "Fluely" for the packaged app), then **quit and reopen**. To check: `npm run selftest:audio` with your speakers on. |
| Transcription errors or nothing transcribed | Local Whisper: is it running? (`npm run start:local`, or `npm run whisper` in a second terminal.) Cloud: check the key and base URL under *Transcription*. |
| **Test** fails under AI provider | Check the key and model name. Click **Load models** to see what your key can use. For Ollama, run `ollama pull llama3.1` first. |
| Screenshot questions fail | The model has to accept images. Pick a vision model, or turn **Screen** off. |
| The window shows up in your screen share | Turn on *Hide from screen sharing* in Preferences. A few capture methods get around it: see [the limits](docs/HOW_IT_WORKS.md#hide-from-screen-sharing). |
| `npm install` fails on Electron | Check your Node version is 22.12+ (`node -v`), delete `node_modules` and run `npm run setup` again. |
| Local Whisper is slow | Use a smaller model: `WHISPER_MODEL=base.en npm run whisper`. Or switch to Groq, which is fast. |

Still stuck? Paste the prompt from [SETUP_WITH_AI.md](SETUP_WITH_AI.md) into an AI assistant along with the error, or [open an issue](https://github.com/tmalik22/Fluely/issues) and include the output of `npm run doctor`.

## 🔒 Privacy

- **Stays on your computer:** settings, transcripts, notes and past sessions. API keys are encrypted with your OS keychain (Electron `safeStorage`) and only the app's main process ever uses them.
- **Goes to the providers you choose:** speech clips go to your transcription provider. Chat messages, transcript excerpts and screenshots (only when Screen is on) go to your AI provider.
- **Comes to us:** nothing. Fluely has no server, no accounts and no analytics.
- **Fully offline:** use Ollama or LM Studio together with local Whisper.

## ⚖️ Responsible use

Fluely is a general-purpose tool and you're responsible for how you use it. Follow the law where you and the people you talk to are (some places require everyone's consent before a conversation is recorded or transcribed), and follow the rules of any meeting, interview or exam you take part in.

## 🧠 How it works

Fluely is an Electron app written in TypeScript and React. The main process holds all state and makes every AI call. The windows only display that state.

```
mic ─────────► voice detection ─► speech clips ─┐
                                                 ├─► transcription ─► live transcript
call audio ──► voice detection ─► speech clips ─┘   (Whisper/Groq/OpenAI)     │
                                                                              ▼
  your question · auto-answer · ⌘↵ ─────► AI model (Claude/OpenAI/Ollama…) ─► streamed answer
                                                                              │
                                 end of call ─► notes, action items, follow-up email
```

The full details are in **[docs/HOW_IT_WORKS.md](docs/HOW_IT_WORKS.md)**: the audio pipeline, provider adapters, auto-answer rules, screen-share hiding and the file layout.

## 🛠️ Development

```bash
npm run typecheck              # TypeScript, all three targets
npm run build                  # compile main + preload, bundle the renderer
npm run selftest:providers     # keys encrypted at rest, provider resolution
npm run selftest:session       # session lifecycle with a fake transcriber
npm run selftest:phase1        # windows, shared state, IPC
npm run selftest:invisibility  # hidden-from-capture check (needs Screen Recording)
npm run selftest:audio         # real call-audio path (speakers on, local Whisper running)
npm run selftest:assist        # auto-answer driven like a real call (best in a quiet room)
npm run shots                  # regenerate the README images in docs/images (made-up data, no mic)
```

Self-tests run a real Electron process with a throwaway profile, so they never touch your settings or sessions.

Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Coding agents should start with [AGENTS.md](AGENTS.md).

## ☕ Support the project

Fluely is free and stays free. If it saves you time, **[a tip on Ko-fi](https://ko-fi.com/timmalik)** keeps it going. Stars, bug reports and pull requests help a lot too.

<a href="https://ko-fi.com/timmalik"><img src="https://img.shields.io/badge/%E2%98%95%20Tip%20on%20Ko--fi-FF5E5B?style=for-the-badge&logo=kofi&logoColor=white" alt="Tip on Ko-fi"></a>

## 📄 License

[MIT](LICENSE). Use it, fork it, ship it.

<div align="center">
<br>

<a href="https://trappedionsystems.com"><img src="docs/brand/tis-maker.svg" alt="Built by Trapped Ion Systems" width="390"></a>

Fluely is an open-source project from **[Trapped Ion Systems](https://trappedionsystems.com)**, built by **[tmalik22](https://github.com/tmalik22)**.<br>
If it's useful to you, a ⭐ helps others find it, and a [tip on Ko-fi](https://ko-fi.com/timmalik) helps keep it going.

<sub>Not affiliated with Cluely or any AI provider. Product names are trademarks of their respective owners.</sub>

</div>
