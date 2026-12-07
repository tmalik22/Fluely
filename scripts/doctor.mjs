// `npm run doctor`: checks everything Fluely needs and says what to do about anything missing.
// Uses only Node built-ins, so it works before `npm install` too. Read-only: it changes nothing.
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const ok = (s) => console.log(`  ${paint(32, "✓")} ${s}`);
const bad = (s, fix) => console.log(`  ${paint(31, "✗")} ${s}${fix ? `\n      ${paint(2, "→ " + fix)}` : ""}`);
const opt = (s, fix) => console.log(`  ${paint(33, "○")} ${s}${fix ? `\n      ${paint(2, "→ " + fix)}` : ""}`);
const head = (s) => console.log(`\n${paint(1, s)}`);

let blocking = 0;

function has(cmd) {
  const r = spawnSync(process.platform === "win32" ? "where" : "which", [cmd], { stdio: "ignore" });
  return r.status === 0;
}

async function reachable(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

console.log(paint(1, "Fluely doctor") + paint(2, `  (${process.platform} ${process.arch})`));

// ---- Required ----
head("Required");
const [major, minor] = process.versions.node.split(".").map(Number);
if (major > 22 || (major === 22 && minor >= 12)) ok(`Node.js ${process.versions.node}`);
else {
  blocking++;
  bad(`Node.js ${process.versions.node} is too old (need 22.12 or newer)`, "Install the LTS from https://nodejs.org, then reopen your terminal.");
}

const electronPkg = path.join(root, "node_modules", "electron", "package.json");
if (existsSync(electronPkg)) ok("Dependencies installed");
else {
  blocking++;
  bad("Dependencies not installed", "Run: npm run setup   (or npm install)");
}

if (process.platform === "darwin") ok("macOS: fully supported");
else if (process.platform === "win32") opt("Windows: works, less tested than macOS");
else opt("Linux: works, least tested. Typing answers into other apps needs xdotool.");

// ---- AI model (chat) ----
head("AI model (answers your questions) — you need ONE of these");
const ollama = await reachable("http://127.0.0.1:11434/api/tags");
const lmstudio = await reachable("http://127.0.0.1:1234/v1/models");
opt("Cloud key (Claude, OpenAI, Groq, NanoGPT): paste it in the app's dashboard → AI provider");
if (ollama) ok("Ollama is running on localhost:11434 (free, on-device). Pick the Ollama preset in the dashboard.");
else if (has("ollama")) opt("Ollama is installed but not running", "Open the Ollama app, or run: ollama serve");
else opt("Ollama not found (optional: free local models)", "https://ollama.com, then: ollama pull llama3.1");
if (lmstudio) ok("LM Studio server is running on localhost:1234");

// ---- Transcription ----
head("Transcription (turns call audio into text) — you need ONE of these");
const whisper = await reachable("http://127.0.0.1:8000/health");
opt("Cloud key (Groq or OpenAI): pick its preset in the dashboard → Transcription and paste the key");
if (whisper) ok("Local Whisper server is running on localhost:8000 (free, on-device)");
else if (has("uv")) opt("Local Whisper is ready to start (uv found)", "Run: npm run start:local   (starts Whisper + Fluely together)");
else
  opt(
    "Local Whisper needs uv (optional: free, private transcription)",
    process.platform === "win32"
      ? 'Install uv: powershell -c "irm https://astral.sh/uv/install.ps1 | iex"'
      : process.platform === "darwin" && has("brew")
        ? "Install uv: brew install uv"
        : "Install uv: curl -LsSf https://astral.sh/uv/install.sh | sh",
  );

// ---- Permissions ----
head("Permissions (granted inside the app on first run)");
if (process.platform === "darwin") {
  opt("Microphone, Screen Recording (for call audio), Accessibility (only for Type it)");
  console.log(
    paint(
      2,
      "      With `npm start` they're listed as \"Electron\"; after `npm run package` as \"Fluely\".\n" +
        "      After ticking Screen Recording, quit and reopen the app.",
    ),
  );
} else opt("Microphone access, if your OS asks");

// ---- Summary ----
console.log("");
if (blocking) {
  console.log(paint(31, `${blocking} thing(s) to fix before Fluely can run (see ✗ above).`));
  process.exitCode = 1;
} else {
  console.log(paint(32, "Ready. Start Fluely with one of:"));
  if (!whisper && has("uv")) console.log(`  ${paint(1, "npm run start:local")}   also starts the free local transcription server`);
  console.log(`  ${paint(1, "npm start")}             ${whisper ? "(local Whisper is already running)" : "if you use a cloud transcription key"}`);
  console.log(paint(2, "Then follow the \"Get set up\" checklist at the top of the dashboard."));
}
