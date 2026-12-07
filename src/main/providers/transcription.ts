// Speech-to-text via an OpenAI-compatible /audio/transcriptions endpoint. Works with a
// local Whisper server (faster-whisper-server, speaches), Groq, or OpenAI. The key (if
// the endpoint needs one) stays in the main process.
import { secretName } from "../../shared/providers.js";
import type { ProvidersConfig } from "../../shared/providers.js";
import { getSecret } from "../secrets.js";
import { joinUrl } from "./types.js";

export class TranscriptionConfigError extends Error {}

export type TranscribeResult = { text: string };

/**
 * Transcribe a 16 kHz mono WAV (base64). Returns trimmed text ("" when the segment held
 * no speech). `languageOverride` wins over the configured default when set.
 */
export async function transcribe(
  cfg: ProvidersConfig,
  wavBase64: string,
  opts: { languageOverride?: string; signal?: AbortSignal } = {},
): Promise<TranscribeResult> {
  const { baseUrl, model } = cfg.transcription;
  if (!baseUrl.trim()) throw new TranscriptionConfigError("Set a transcription base URL in the dashboard.");
  if (!model.trim()) throw new TranscriptionConfigError("Set a transcription model in the dashboard.");

  const key = getSecret(secretName("transcription"));
  const language = opts.languageOverride ?? cfg.transcription.language;

  const form = new FormData();
  const bytes = Buffer.from(wavBase64, "base64");
  form.append("file", new Blob([bytes], { type: "audio/wav" }), "audio.wav");
  form.append("model", model);
  form.append("response_format", "json");
  if (language) form.append("language", language);

  const res = await fetch(joinUrl(baseUrl, "/audio/transcriptions"), {
    method: "POST",
    signal: opts.signal,
    headers: { ...(key ? { authorization: `Bearer ${key}` } : {}) },
    body: form,
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`Transcription returned ${res.status}${detail ? `: ${detail.slice(0, 300)}` : ""}`);
  }
  const json = (await res.json()) as { text?: string };
  return { text: (json.text ?? "").trim() };
}
