// Copy the Silero VAD model/worklet and the ONNX Runtime wasm into the renderer's public
// dir, so they're served same-origin (keeps the CSP locked to 'self', no CDN fetches).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pub = path.join(root, "src", "renderer", "public");

const vadDir = path.join(pub, "vad");
const ortDir = path.join(pub, "ort");
fs.mkdirSync(vadDir, { recursive: true });
fs.mkdirSync(ortDir, { recursive: true });

const vadSrc = path.join(root, "node_modules", "@ricky0123", "vad-web", "dist");
for (const f of ["vad.worklet.bundle.min.js", "silero_vad_v5.onnx"]) {
  fs.copyFileSync(path.join(vadSrc, f), path.join(vadDir, f));
}

const ortSrc = path.join(root, "node_modules", "onnxruntime-web", "dist");
for (const f of fs.readdirSync(ortSrc)) {
  if (f.endsWith(".wasm") || f.endsWith(".mjs")) fs.copyFileSync(path.join(ortSrc, f), path.join(ortDir, f));
}

console.log(`Copied VAD + ORT assets into ${path.relative(root, pub)}`);
