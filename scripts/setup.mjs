// `npm run setup`: one command from a fresh clone to "ready to start".
// Installs dependencies, then runs the doctor, which says what (if anything) is left.
// Uses only Node built-ins, so it runs before `npm install`.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const npm = process.platform === "win32" ? "npm.cmd" : "npm";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 12)) {
  console.error(`Fluely needs Node.js 22.12 or newer; this is ${process.versions.node}.`);
  console.error("Install the LTS from https://nodejs.org, reopen your terminal, and run `npm run setup` again.");
  process.exit(1);
}

console.log("Installing dependencies (first time: a couple of minutes, it downloads Electron)…\n");
const install = spawnSync(npm, ["install", "--no-audit", "--no-fund"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
if (install.status !== 0) {
  console.error("\nnpm install failed. Scroll up for the first error, or run `npm run doctor`.");
  process.exit(install.status ?? 1);
}

console.log("");
const doctor = spawnSync(process.execPath, [path.join(root, "scripts", "doctor.mjs")], { cwd: root, stdio: "inherit" });
process.exit(doctor.status ?? 0);
