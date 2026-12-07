// Resolve the active chat provider from config + the encrypted key store.
import { secretName, type ProvidersConfig } from "../../shared/providers.js";
import { getSecret } from "../secrets.js";
import { makeAnthropicProvider } from "./anthropic.js";
import { listOpenAICompatModels, makeOpenAICompatProvider } from "./openaiCompat.js";
import type { ChatProvider } from "./types.js";

export class ProviderConfigError extends Error {}

/**
 * `deep` picks the slower, more thorough model (the Deep toggle, and meeting notes);
 * otherwise the fast model that answers live questions.
 */
export function resolveChatProvider(cfg: ProvidersConfig, opts: { deep?: boolean } = {}): ChatProvider {
  if (cfg.activeChat === "anthropic") {
    const key = getSecret(secretName("anthropic"));
    if (!key) {
      throw new ProviderConfigError("No Claude API key set. Add it in the dashboard under AI provider.");
    }
    const model = (opts.deep && cfg.anthropic.deepModel.trim()) || cfg.anthropic.model;
    return makeAnthropicProvider(key, model);
  }

  const { label, baseUrl } = cfg.openaiCompat;
  const model = (opts.deep && cfg.openaiCompat.deepModel.trim()) || cfg.openaiCompat.model;
  if (!baseUrl.trim()) throw new ProviderConfigError("Set a base URL for the OpenAI-compatible provider.");
  if (!model.trim()) throw new ProviderConfigError("Set a model name for the OpenAI-compatible provider.");
  // Key is optional here — a local Ollama/LM Studio endpoint needs none.
  const key = getSecret(secretName("openaiCompat"));
  return makeOpenAICompatProvider({ label, baseUrl, model, apiKey: key });
}

/** Model ids offered by the configured OpenAI-compatible endpoint (for the dashboard's picker). */
export async function listCompatModels(cfg: ProvidersConfig): Promise<string[]> {
  const { baseUrl } = cfg.openaiCompat;
  if (!baseUrl.trim()) throw new ProviderConfigError("Set a base URL first.");
  return listOpenAICompatModels(baseUrl, getSecret(secretName("openaiCompat")));
}

export type { ChatMessage, ChatProvider, Effort, ImageAttachment } from "./types.js";
