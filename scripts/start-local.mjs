// `npm run start:local`: starts the free on-device Whisper server and Fluely together, and stops
// the server when Fluely quits. If something already answers on the Whisper port, it is reused.
// Needs uv (https://docs.astral.sh/uv/). First run downloads the model (~0.5 GB).
import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = process.env.WHISPER_PORT ?? "8000";
const isWin = process.platform === "win32";

async function whisperUp() {
  try {
    return (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) })).ok;
  } catch {
    return false;
  }
}

let whisper = null;
if (await whisperUp()) {
  console.log(`[start:local] Whisper is already running on port ${port}; using it.`);
} else if (spawnSync(isWin ? "where" : "which", ["uv"], { stdio: "ignore" }).status !== 0) {
  console.error("[start:local] uv isn't installed, so the local Whisper server can't start.");
  console.error("  Install it: https://docs.astral.sh/uv/getting-started/installation/  (macOS: brew install uv)");
  console.error("  Or use a cloud transcription key (Groq/OpenAI) and run `npm start` instead.");
  process.exit(1);
} else {
  console.log("[start:local] Starting local Whisper (first run downloads the model, ~0.5 GB)…");
  // Same command as tools/whisper-server/run.sh, spawned directly so it also works on Windows.
  whisper = spawn(
    "uv",
    [
      "run", "--python", "3.12",
      "--with", "faster-whisper", "--with", "fastapi", "--with", "uvicorn[standard]",
      "--with", "python-multipart", "--with", "numpy",
      "server.py",
    ],
    { cwd: path.join(root, "tools", "whisper-server"), stdio: ["ignore", "inherit", "inherit"], env: { ...process.env, PYTHONUNBUFFERED: "1" } },
  );
  whisper.on("exit", (code) => {
    if (code) console.error(`[start:local] Whisper stopped (exit ${code}). Transcription won't work until it's running.`);
    whisper = null;
  });
}

const app = spawn(isWin ? "npm.cmd" : "npm", ["start"], { cwd: root, stdio: "inherit", shell: isWin });

const stopWhisper = () => {
  if (whisper) whisper.kill();
};
app.on("exit", (code) => {
  stopWhisper();
  process.exit(code ?? 0);
});
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    stopWhisper();
    app.kill(sig);
  });
}
