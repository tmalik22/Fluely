// Serves the renderer bundle at https://app.localhost/ from local files.
// Every other https origin passes through untouched.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { net, protocol } from "electron";
import { APP_HOST } from "../shared/ipc.js";
import { RENDERER_DIR } from "./paths.js";

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

export function registerAppProtocol(): void {
  const indexHtml = pathToFileURL(path.join(RENDERER_DIR, "index.html")).toString();

  protocol.handle("https", (request) => {
    const url = new URL(request.url);
    if (url.host !== APP_HOST) {
      return net.fetch(request, { bypassCustomProtocolHandlers: true });
    }
    let rel: string;
    try {
      rel = decodeURIComponent(url.pathname);
    } catch {
      return net.fetch(indexHtml);
    }
    const candidate = path.resolve(RENDERER_DIR, `.${rel}`);
    const inside = candidate.startsWith(RENDERER_DIR + path.sep);
    if (inside && isFile(candidate)) {
      return net.fetch(pathToFileURL(candidate).toString());
    }
    return net.fetch(indexHtml);
  });
}
