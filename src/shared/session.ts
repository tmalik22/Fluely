// Persisted record of a finished (or in-progress) session, shown on the dashboard.
import { z } from "zod";
import { TranscriptLineSchema } from "./state.js";

export const SessionNotesSchema = z.object({
  title: z.string(),
  summary: z.string(),
  actionItems: z.array(z.string()),
  followUpEmail: z.string(),
});
export type SessionNotes = z.infer<typeof SessionNotesSchema>;

export const SessionRecordSchema = z.object({
  id: z.string(),
  agentName: z.string(),
  audioInputLanguage: z.string(),
  createdAt: z.string(),
  endedAt: z.string().nullable(),
  status: z.enum(["ongoing", "analyzing", "finished"]),
  transcript: z.array(TranscriptLineSchema),
  notes: SessionNotesSchema.nullable(),
  // Why note generation failed, so the dashboard can show it next to "Regenerate".
  notesError: z.string().nullable().optional(),
});
export type SessionRecord = z.infer<typeof SessionRecordSchema>;

export type SessionSummary = { id: string; title: string; createdAt: string; endedAt: string | null; status: SessionRecord["status"] };
