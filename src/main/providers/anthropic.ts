// Anthropic (Claude) provider — uses the official SDK. The API key stays in the main
// process; it is read from the encrypted secret store and never sent to a renderer.
import Anthropic from "@anthropic-ai/sdk";
import type { ChatMessage, ChatProvider, StreamChatArgs } from "./types.js";

// Streaming, so a generous cap costs nothing unless the model actually uses it.
const MAX_TOKENS = 64_000;

// The model is whatever the user typed, so request features are gated on what that
// model supports instead of assuming the defaults.
// `output_config.effort`: Claude 4.6+ (Haiku 4.5 and older reject it).
const SUPPORTS_EFFORT = /^claude-(fable|mythos|opus|sonnet|haiku)-(5|4-[678])/;
// Server-side refusal fallback (`fallbacks: "default"`): if the model declines on a
// safety classifier, the API re-runs the turn on a fallback model in the same call.
const SUPPORTS_FALLBACK = /^claude-(fable-5-1|mythos-5-1|opus-5-5|opus-5|sonnet-5-5)$/;
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

function toParam(m: ChatMessage): Anthropic.Beta.BetaMessageParam {
  if (!m.images?.length) return { role: m.role, content: m.content };
  return {
    role: m.role,
    content: [
      ...m.images.map(
        (img): Anthropic.Beta.BetaImageBlockParam => ({
          type: "image",
          source: { type: "base64", media_type: img.mediaType, data: img.dataBase64 },
        }),
      ),
      { type: "text", text: m.content },
    ],
  };
}

export function makeAnthropicProvider(apiKey: string, model: string): ChatProvider {
  const client = new Anthropic({ apiKey });
  const fallback = SUPPORTS_FALLBACK.test(model);
  return {
    label: `Claude (${model})`,
    async streamChat({ system, messages, signal, effort, onText }: StreamChatArgs): Promise<void> {
      const stream = client.beta.messages.stream(
        {
          model,
          max_tokens: MAX_TOKENS,
          // Each chat turn resends the whole conversation; caching the prefix makes
          // follow-up questions cheaper and faster to first token.
          cache_control: { type: "ephemeral" },
          ...(system ? { system } : {}),
          ...(effort && SUPPORTS_EFFORT.test(model) ? { output_config: { effort } } : {}),
          ...(fallback ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
          messages: messages.map(toParam),
        },
        { signal },
      );
      stream.on("text", (delta) => onText(delta));
      const final = await stream.finalMessage();
      if (final.stop_reason === "refusal") {
        throw new Error("Claude declined to respond to that request.");
      }
    },
  };
}
