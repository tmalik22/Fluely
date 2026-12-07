import { RendererToMain } from "../../shared/ipc.js";
import type { SessionRecord, SessionSummary } from "../../shared/session.js";
import { bridge } from "./bridge.js";

export function listSessions(): Promise<SessionSummary[]> {
  return bridge.invoke(RendererToMain.sessionList);
}
export function getSession(id: string): Promise<SessionRecord | null> {
  return bridge.invoke(RendererToMain.sessionGet, id);
}
export function startSession(): Promise<unknown> {
  return bridge.invoke(RendererToMain.sessionStart, {});
}
export function endSession(): Promise<unknown> {
  return bridge.invoke(RendererToMain.sessionEnd);
}
export function resumeSession(id: string): Promise<unknown> {
  return bridge.invoke(RendererToMain.sessionResume, id);
}
export function finishRecoveredSession(id: string): Promise<SessionRecord | null> {
  return bridge.invoke(RendererToMain.sessionFinishRecovered, id);
}
export function regenerateNotes(id: string): Promise<SessionRecord | null> {
  return bridge.invoke(RendererToMain.sessionRegenerateNotes, id);
}
