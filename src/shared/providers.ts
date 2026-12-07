// Provider configuration (non-secret). API keys never live here — they're stored
// encrypted by the main process (see main/secrets.ts). This is just which provider
// is active and its model / endpoint, safe to keep in shared state and on disk.
import { z } from "zod";

export const CHAT_PROVIDERS = ["anthropic", "openai-compat"] as const;
export const ChatProviderId = z.enum(CHAT_PROVIDERS);
export type ChatProviderId = z.infer<typeof ChatProviderId>;

export const ProvidersConfigSchema = z.object({
  activeChat: ChatProviderId,
  anthropic: z.object({
    model: z.string().min(1), // live answers (Deep off)
    deepModel: z.string().min(1), // Deep answers (Deep on) and meeting notes
  }),
  // One generic OpenAI-compatible slot covers NanoGPT, Ollama, LM Studio, etc.
  openaiCompat: z.object({
    label: z.string(),
    baseUrl: z.string(),
    model: z.string(),
    deepModel: z.string(), // "" = use `model` for Deep answers and notes too
  }),
  // Speech-to-text (OpenAI /audio/transcriptions shape): local Whisper, Groq, OpenAI.
  transcription: z.object({
    baseUrl: z.string(),
    model: z.string(),
    language: z.string(), // ISO code, or "" for auto-detect
  }),
});
export type ProvidersConfig = z.infer<typeof ProvidersConfigSchema>;

export const DEFAULT_PROVIDERS: ProvidersConfig = {
  activeChat: "anthropic",
  anthropic: {
    // Haiku answers live questions (fast + cheap); the Deep toggle and meeting notes use
    // deepModel. Both are editable in the dashboard.
    model: "claude-haiku-5-5",
    deepModel: "claude-opus-5-5",
  },
  openaiCompat: {
    // Defaults to a local Ollama, which keeps everything on-device and needs no key.
    // For NanoGPT use its OpenAI-compatible base URL + your key; LM Studio: http://localhost:1234/v1
    label: "Local (Ollama)",
    baseUrl: "http://localhost:11434/v1",
    model: "llama3.1",
    deepModel: "",
  },
  transcription: {
    // Defaults to a local OpenAI-compatible Whisper server (e.g. faster-whisper-server / speaches).
    // Groq: https://api.groq.com/openai/v1 + model whisper-large-v3-turbo. OpenAI: https://api.openai.com/v1 + whisper-1.
    baseUrl: "http://localhost:8000/v1",
    model: "whisper-1",
    language: "en",
  },
};

/** Slots that can hold an API key, for the key-presence map in shared state. */
export const PROVIDER_KEY_SLOTS = ["anthropic", "openaiCompat", "transcription"] as const;
export type ProviderKeySlot = (typeof PROVIDER_KEY_SLOTS)[number];

/** Secret name under which each slot's key is stored. */
export function secretName(slot: ProviderKeySlot): string {
  return `provider:${slot}:key`;
}
