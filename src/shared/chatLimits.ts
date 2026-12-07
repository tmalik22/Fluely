// Size limits for a chat turn. The renderer builds the turn and main validates it; both read
// the limits from here so the renderer never builds something main will refuse.
import { CALL_CONTEXT_MAX, VOICE_SAMPLE_MAX } from "./assist.js";
import type { ProvidersConfig } from "./providers.js";

/** Most messages main accepts in one turn. */
export const CHAT_MAX_MESSAGES = 200;
/** Longest single message main accepts, in characters. */
export const CHAT_MESSAGE_MAX = 100_000;
/** Longest system prompt main accepts: a full call context and voice sample plus the built-in instructions. */
export const CHAT_SYSTEM_MAX = CALL_CONTEXT_MAX + VOICE_SAMPLE_MAX + 8_000;
/** Longest question the chat box takes. */
export const CHAT_INPUT_MAX = 20_000;

export type HistoryBudget = { maxChars: number; maxMessages: number };

/**
 * How much conversation one turn may carry. Claude has a large window and caches the prefix.
 * An OpenAI-compatible endpoint may be a small local model, so it gets a tighter budget
 * (60,000 characters is roughly 15,000 tokens).
 */
export function historyBudget(activeChat: ProvidersConfig["activeChat"]): HistoryBudget {
  return activeChat === "anthropic" ? { maxChars: 400_000, maxMessages: 160 } : { maxChars: 60_000, maxMessages: 160 };
}

/** Room for transcript in one message: half the budget, and never past main's per-message cap. */
export function transcriptBlockMax(budget: HistoryBudget): number {
  return Math.min(Math.floor(budget.maxChars / 2), CHAT_MESSAGE_MAX - CHAT_INPUT_MAX - 1_000);
}

/**
 * The "[Meeting transcript …]" block that carries new speech to the model. When there is more
 * than fits (a long call before the first question, or the first turn after Clear
 * conversation), the newest lines are kept and the block says how many were left out.
 */
export function transcriptBlock(lines: readonly { role: "me" | "them"; text: string }[], maxChars: number): string {
  if (!lines.length) return "";
  const rendered = lines.map((t) => `${t.role === "me" ? "Me" : "Them"}: ${t.text}`);
  let first = rendered.length - 1;
  let used = rendered[first]!.length;
  while (first > 0 && used + rendered[first - 1]!.length + 1 <= maxChars) {
    first--;
    used += rendered[first]!.length + 1;
  }
  const head =
    first === 0
      ? "[Meeting transcript — new since my last message]"
      : `[Meeting transcript — latest part; ${first} earlier line${first === 1 ? "" : "s"} left out to fit]`;
  return `${head}\n${rendered.slice(first).join("\n")}\n[End transcript]\n\n`;
}

/** Once over budget, cut down to this share of it, so the cut holds for several turns. */
const TRIM_TO = 0.6;

/**
 * Index of the first message to send. `from` is where the conversation started last turn; it
 * stays there while everything from it on fits the budget. Once it doesn't, the start jumps
 * forward far enough to leave headroom (moving it a little every turn would throw away the
 * provider's prompt cache, or a local model's, on every turn) and lands on a user turn. The
 * newest message is always kept.
 */
export function historyCut(
  messages: readonly { role: "user" | "assistant"; content: string }[],
  from: number,
  budget: HistoryBudget,
): number {
  const last = messages.length - 1;
  if (last <= 0) return 0;
  const start = Math.min(Math.max(from, 0), last);
  let chars = 0;
  for (let i = start; i <= last; i++) chars += messages[i]!.content.length;
  if (chars <= budget.maxChars && last - start + 1 <= budget.maxMessages) return start;

  const charTarget = budget.maxChars * TRIM_TO;
  const countTarget = Math.max(1, Math.floor(budget.maxMessages * TRIM_TO));
  let cut = last;
  let kept = messages[last]!.content.length;
  while (cut > start && last - cut + 2 <= countTarget && kept + messages[cut - 1]!.content.length <= charTarget) {
    cut--;
    kept += messages[cut]!.content.length;
  }
  while (cut < last && messages[cut]!.role !== "user") cut++;
  return cut;
}
