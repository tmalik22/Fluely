// "What should I say?" — when Fluely offers an answer on its own. Pure functions so the
// trigger rules can be tested without a call.
import type { TranscriptLine } from "./state.js";

/** Wait this long after their last line before answering, in case they keep talking. */
export const AUTO_ANSWER_SETTLE_MS = 700;

/** Upper bound for the "about you / what you sell" context, in characters. */
export const CALL_CONTEXT_MAX = 20_000;

/** Upper bound for the "how you talk" sample, in characters. */
export const VOICE_SAMPLE_MAX = 6_000;

// Openers that make a sentence a question or a request even when the transcriber
// leaves off the question mark ("walk me through pricing").
const QUESTION_OPENER =
  /^(?:(?:so|and|but|okay|ok|well|also|now|then|right|yeah|alright|um|uh)[,.]?\s+)*(?:what|what's|whats|how|how's|why|when|where|who|whose|which|can you|could you|would you|will you|do you|does (?:it|that|this|your)|did you|is (?:it|there|that|this)|are (?:you|there|they)|have you|has (?:it|your)|should (?:we|i)|tell me|walk me through|talk me through|explain|help me understand|i'?m curious|i'?d (?:like|love) to (?:know|hear|understand)|i want to (?:know|understand))\b/i;

// A trailing check-in like ", right?" on a statement isn't a question worth answering.
const TAG_ONLY = /^[^?]*[,.]?\s*(?:right|you know|okay|ok|yeah|huh|correct|no|yes)\?\s*$/i;

/** Whether a transcribed line is the other side asking something. */
export function isLikelyQuestion(text: string): boolean {
  const t = text.trim();
  if (t.split(/\s+/).filter(Boolean).length < 3) return false; // "Sorry?" "You there?"
  // Check each sentence: a question can come mid-line ("Got it. How does it scale? Anyway…").
  const sentences = t.split(/(?<=[.?!])\s+/);
  return sentences.some((s) => {
    const words = s.split(/\s+/).filter(Boolean).length;
    if (QUESTION_OPENER.test(s)) return words >= 3;
    return s.includes("?") && words >= 3 && !TAG_ONLY.test(s);
  });
}

export type PendingQuestion = { lineIds: string[]; question: string };

/**
 * The newest stretch of the other side talking, if it asked something: their lines since
 * the user last spoke, minus any already handled (`done`: sent to the model, or skipped
 * because they predate this chat). Null while a line is still transcribing — their turn,
 * or the user's reply, isn't complete — so a half-heard question doesn't fire.
 */
export function pendingQuestion(transcript: readonly TranscriptLine[], done: ReadonlySet<string>): PendingQuestion | null {
  const run: TranscriptLine[] = [];
  for (let i = transcript.length - 1; i >= 0; i--) {
    const t = transcript[i]!;
    if (t.status !== "ready") return null;
    if (!t.text) continue;
    // The user spoke (they're answering, or already did), or everything earlier was
    // already answered: the fresh part of their turn ends here.
    if (t.role === "me" || done.has(t.id)) break;
    run.unshift(t);
  }
  if (!run.length) return null;
  const asked = run.filter((t) => isLikelyQuestion(t.text!));
  if (!asked.length) return null;
  return { lineIds: run.map((t) => t.id), question: asked.at(-1)!.text!.trim() };
}
