// Builds a standalone Fluely.app so macOS shows "Fluely" (not "Electron") in the
// permission lists, the dock, and the menu bar. Run via `npm run package`.
import packager from "@electron/packager";
import { readFileSync, rmSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const out = "release";
rmSync(out, { recursive: true, force: true });

const paths = await packager({
  dir: ".",
  out,
  name: "Fluely",
  appBundleId: "com.fluely.desktop",
  appVersion: pkg.version,
  appCategoryType: "public.app-category.productivity",
  overwrite: true,
  prune: true, // drop devDependencies; keeps runtime deps (zod)
  asar: true,
  // The app only needs the compiled main (dist-electron) and the renderer (dist).
  ignore: [
    /^\/src($|\/)/,
    /^\/scripts($|\/)/,
    /^\/release($|\/)/,
    /^\/\.git($|\/)/,
    /\.md$/,
    /^\/tsconfig.*\.json$/,
    /^\/vite\.config\.ts$/,
    /^\/Launch Fluely\.command$/,
    /^\/tools($|\/)/,
    /^\/docs($|\/)/,
    /^\/\.github($|\/)/,
  ],
});

console.log(`\nPackaged: ${paths.join(", ")}`);
console.log("Open it once with right-click → Open (it's unsigned), then grant permissions to \"Fluely\".");
