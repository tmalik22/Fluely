// OpenAI-compatible provider: one implementation for NanoGPT, Ollama, LM Studio, and
// anything else that speaks the OpenAI /chat/completions streaming API. The API key
// (when the endpoint needs one — Ollama doesn't) stays in the main process.
import { joinUrl, type ChatMessage, type ChatProvider, type StreamChatArgs } from "./types.js";

// Images go in the OpenAI vision shape. Endpoints/models without vision support reject
// or ignore them; the chat's Screen toggle is how the user turns them off.
function toWire(m: ChatMessage) {
  if (!m.images?.length) return { role: m.role, content: m.content };
  return {
    role: m.role,
    content: [
      { type: "text", text: m.content },
      ...m.images.map((img) => ({ type: "image_url", image_url: { url: `data:${img.mediaType};base64,${img.dataBase64}` } })),
    ],
  };
}

export function makeOpenAICompatProvider(opts: {
  label: string;
  baseUrl: string;
  model: string;
  apiKey: string | null;
}): ChatProvider {
  return {
    label: `${opts.label} (${opts.model})`,
    async streamChat({ system, messages, signal, onText }: StreamChatArgs): Promise<void> {
      const body = {
        model: opts.model,
        stream: true,
        messages: [...(system ? [{ role: "system", content: system }] : []), ...messages.map(toWire)],
      };
      const res = await fetch(joinUrl(opts.baseUrl, "/chat/completions"), {
        method: "POST",
        signal,
        headers: {
          "content-type": "application/json",
          ...(opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {}),
        },
        body: JSON.stringify(body),
      });

      if (!res.ok || !res.body) {
        const detail = await res.text().catch(() => "");
        throw new Error(`Provider returned ${res.status}${detail ? `: ${detail.slice(0, 300)}` : ""}`);
      }

      // Parse the SSE stream: lines of `data: {json}`, terminated by `data: [DONE]`.
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data === "[DONE]") return;
          try {
            const json = JSON.parse(data) as {
              choices?: { delta?: { content?: string } }[];
              error?: { message?: string };
            };
            if (json.error?.message) throw new Error(json.error.message);
            const delta = json.choices?.[0]?.delta?.content;
            if (delta) onText(delta);
          } catch (err) {
            // A JSON parse failure on a keep-alive/comment line is fine to skip; a thrown
            // provider error above is a real Error and should surface.
            if (err instanceof Error && err.message && !/JSON/i.test(err.message)) throw err;
          }
        }
      }
    },
  };
}

/** GET {baseUrl}/models: the model ids the endpoint (and, for NanoGPT, the key's plan) offers. */
export async function listOpenAICompatModels(baseUrl: string, apiKey: string | null): Promise<string[]> {
  const res = await fetch(joinUrl(baseUrl, "/models"), {
    headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Provider returned ${res.status}${detail ? `: ${detail.slice(0, 300)}` : ""}`);
  }
  const json = (await res.json()) as { data?: { id?: unknown }[] };
  const ids = (json.data ?? []).map((m) => m.id).filter((id): id is string => typeof id === "string");
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}
