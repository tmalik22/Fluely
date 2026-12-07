import path from "node:path";
import { fileURLToPath } from "node:url";

// dist-electron/main/paths.js -> project root
const here = path.dirname(fileURLToPath(import.meta.url));
export const APP_ROOT = path.resolve(here, "..", "..");
export const RENDERER_DIR = path.join(APP_ROOT, "dist", "renderer");
export const PRELOAD_PATH = path.join(APP_ROOT, "dist-electron", "preload", "index.cjs");
