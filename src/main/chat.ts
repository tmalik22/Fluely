// Runs a streaming chat turn in the main process and forwards tokens to the renderer
// over IPC. The provider (and therefore the API key) lives here, never in the renderer.
import { screen } from "electron";
import { MainToRenderer, type ChatMetaPayload } from "../shared/ipc.js";
import { captureWithAppExcluded } from "./invisibility.js";
import { ProviderConfigError, resolveChatProvider, type ChatMessage, type ImageAttachment } from "./providers/index.js";
import type { SharedStateStore } from "./store.js";
import type { WindowManager } from "./windows.js";

export type ChatStartPayload = { streamId: string; system?: string; messages: ChatMessage[] };

// A provider error that likely means "this model doesn't take images" (text-only models on
// OpenAI-compatible endpoints answer a screenshot with a 400/415/422), as opposed to a bad key,
// a rate limit or an outage, where retrying without the image wouldn't help.
const IMAGE_REFUSAL = /\b(400|415|422)\b|image|vision|multimodal|modalit|content type/i;

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

export class ChatController {
  private active = new Map<string, AbortController>();

  constructor(
    private readonly store: SharedStateStore,
    private readonly wm: WindowManager,
    // Swappable so a self-test can attach a known image without screen access.
    private readonly capture: typeof captureWithAppExcluded = captureWithAppExcluded,
  ) {}

  /** Begin streaming an answer. Emits chat-meta?, chat-delta*, then chat-done or chat-error. */
  async start(payload: ChatStartPayload): Promise<void> {
    const { streamId, system } = payload;
    const ac = new AbortController();
    this.active.set(streamId, ac);
    try {
      const state = this.store.get();
      // Deep on → the thorough model at high effort; off → the fast model at low effort.
      const deep = state.smartMode;
      const provider = resolveChatProvider(state.providers, { deep });

      // Screen on → this turn carries one screenshot of the display the pill is on, with
      // the app's own windows excluded. Only the current turn gets the image; past
      // turns are resent as text so the conversation doesn't grow by a screen per message.
      let messages = payload.messages;
      if (state.screenUse === "required") {
        const image = await this.screenshot(streamId);
        if (image) {
          const last = messages[messages.length - 1]!;
          messages = [...messages.slice(0, -1), { ...last, images: [image] }];
        }
      }
      if (ac.signal.aborted) throw new Error("aborted");

      let gotText = false;
      const run = (msgs: ChatMessage[]) =>
        provider.streamChat({
          system,
          messages: msgs,
          signal: ac.signal,
          effort: deep ? "high" : "low",
          onText: (delta) => {
            gotText = true;
            this.wm.broadcast(MainToRenderer.chatDelta, { streamId, delta });
          },
        });
      try {
        await run(messages);
      } catch (err) {
        // A text-only model refused the screenshot: answer without it rather than not at all,
        // and mark the message so the user knows the screen wasn't seen.
        const withImage = messages !== payload.messages;
        if (!withImage || gotText || ac.signal.aborted || err instanceof ProviderConfigError || !IMAGE_REFUSAL.test(errorMessage(err))) throw err;
        console.warn("[chat] the model refused the screenshot; answering without it:", errorMessage(err));
        this.wm.broadcast(MainToRenderer.chatMeta, {
          streamId,
          screenshot: "failed",
          detail: `${provider.label} doesn't accept images, so it answered without your screen. (${errorMessage(err).slice(0, 160)})`,
        });
        await run(payload.messages);
      }
      this.wm.broadcast(MainToRenderer.chatDone, { streamId });
    } catch (err) {
      if (ac.signal.aborted) {
        this.wm.broadcast(MainToRenderer.chatDone, { streamId, aborted: true });
      } else {
        this.wm.broadcast(MainToRenderer.chatError, {
          streamId,
          message: errorMessage(err),
          kind: err instanceof ProviderConfigError ? "config" : "runtime",
        });
      }
    } finally {
      this.active.delete(streamId);
    }
  }

  /** Capture for a chat turn. A failure doesn't block the answer; the renderer is told. */
  private async screenshot(streamId: string): Promise<ImageAttachment | null> {
    const meta = (p: Omit<ChatMetaPayload, "streamId">) => this.wm.broadcast(MainToRenderer.chatMeta, { streamId, ...p });
    try {
      const control = this.wm.get("control");
      const displayId = control ? screen.getDisplayMatching(control.getBounds()).id : undefined;
      const started = Date.now();
      const shot = await this.capture(this.store, displayId);
      const kb = Math.round((shot.dataBase64.length * 3) / 4 / 1024);
      console.log(`[chat] screenshot attached: ${shot.width}x${shot.height} ${shot.contentType}, ${kb} KB, ${Date.now() - started} ms`);
      meta({ screenshot: "attached" });
      return { mediaType: shot.contentType, dataBase64: shot.dataBase64 };
    } catch (err) {
      console.warn("[chat] screenshot failed:", errorMessage(err));
      meta({ screenshot: "failed", detail: errorMessage(err) });
      return null;
    }
  }

  abort(streamId: string): void {
    this.active.get(streamId)?.abort();
  }

  /** Minimal end-to-end check used by the settings "Test" button. */
  async test(): Promise<{ ok: true; sample: string } | { ok: false; message: string; kind: "config" | "runtime" }> {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 30_000);
    let sample = "";
    try {
      const provider = resolveChatProvider(this.store.get().providers);
      await provider.streamChat({
        messages: [{ role: "user", content: "Reply with the single word: ready" }],
        signal: ac.signal,
        effort: "low",
        onText: (delta) => {
          sample += delta;
          if (sample.length > 40) ac.abort(); // enough to prove the stream works
        },
      });
      return { ok: true, sample: sample.trim() || "(empty response)" };
    } catch (err) {
      if (ac.signal.aborted && sample) return { ok: true, sample: sample.trim() };
      return {
        ok: false,
        message: errorMessage(err),
        kind: err instanceof ProviderConfigError ? "config" : "runtime",
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
