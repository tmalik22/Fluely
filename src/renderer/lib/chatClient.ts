// Renderer-side streaming client. Starts a turn in main and routes delta/done/error
// events (keyed by streamId) to callbacks. The API key never touches the renderer.
import {
  MainToRenderer,
  RendererToMain,
  type ChatDeltaPayload,
  type ChatDonePayload,
  type ChatErrorPayload,
  type ChatMetaPayload,
  type ChatStartResult,
  type ListModelsResult,
} from "../../shared/ipc.js";
import type { ProviderKeySlot } from "../../shared/providers.js";
import { bridge } from "./bridge.js";

export type ChatMessage = { role: "user" | "assistant"; content: string };

export type StreamHandlers = {
  onText: (delta: string) => void;
  onDone: (aborted: boolean) => void;
  onError: (message: string, kind: "config" | "runtime") => void;
  onMeta?: (meta: Omit<ChatMetaPayload, "streamId">) => void;
};

const handlers = new Map<string, StreamHandlers>();

bridge.on(MainToRenderer.chatDelta, (p) => {
  const { streamId, delta } = p as ChatDeltaPayload;
  handlers.get(streamId)?.onText(delta);
});
bridge.on(MainToRenderer.chatMeta, (p) => {
  const { streamId, ...meta } = p as ChatMetaPayload;
  handlers.get(streamId)?.onMeta?.(meta);
});
bridge.on(MainToRenderer.chatDone, (p) => {
  const { streamId, aborted } = p as ChatDonePayload;
  handlers.get(streamId)?.onDone(!!aborted);
  handlers.delete(streamId);
});
bridge.on(MainToRenderer.chatError, (p) => {
  const { streamId, message, kind } = p as ChatErrorPayload;
  handlers.get(streamId)?.onError(message, kind);
  handlers.delete(streamId);
});

export function startChat(
  args: { system?: string; messages: ChatMessage[] },
  h: StreamHandlers,
): { streamId: string; abort: () => void } {
  const streamId = crypto.randomUUID();
  handlers.set(streamId, h);
  // If main refuses the turn (or the call itself fails), no done/error event will ever arrive
  // for this stream, so report it here instead of leaving the caller waiting on it.
  const refused = (message: string) => {
    if (handlers.delete(streamId)) h.onError(message, "runtime");
  };
  bridge.invoke<ChatStartResult>(RendererToMain.chatStart, { streamId, ...args }).then(
    (r) => {
      if (!r.ok) refused(r.message);
    },
    (err) => refused(err instanceof Error ? err.message : String(err)),
  );
  return {
    streamId,
    abort: () => bridge.send(RendererToMain.chatAbort, { streamId }),
  };
}

export function setProviderKey(slot: ProviderKeySlot, key: string): Promise<{ ok: boolean }> {
  return bridge.invoke(RendererToMain.setProviderKey, { slot, key });
}
export function clearProviderKey(slot: ProviderKeySlot): Promise<{ ok: boolean }> {
  return bridge.invoke(RendererToMain.clearProviderKey, slot);
}
export function listProviderModels(): Promise<ListModelsResult> {
  return bridge.invoke(RendererToMain.listProviderModels);
}
export function testProvider(): Promise<
  { ok: true; sample: string } | { ok: false; message: string; kind: "config" | "runtime" }
> {
  return bridge.invoke(RendererToMain.testProvider);
}
