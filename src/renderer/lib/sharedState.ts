// Read-only mirror of main's shared state. Renderers never write it directly;
// they request changes with `patchState`, and main broadcasts the result.
import { useEffect, useRef, useSyncExternalStore } from "react";
import { MainToRenderer, RendererToMain } from "../../shared/ipc.js";
import type { RendererPatch, SharedState } from "../../shared/state.js";
import { bridge } from "./bridge.js";

let current: SharedState | null = null;
const listeners = new Set<() => void>();

function set(next: SharedState) {
  current = next;
  for (const l of listeners) l();
}

bridge.on(MainToRenderer.sharedStateUpdated, (s) => set(s as SharedState));
void bridge.invoke<SharedState>(RendererToMain.getSharedState).then(set);

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useSharedState(): SharedState | null {
  return useSyncExternalStore(subscribe, () => current);
}

/** Main accepts only RENDERER_WRITABLE_KEYS; the type says so, so a bad patch fails to compile. */
export function patchState(patch: RendererPatch): Promise<SharedState> {
  return bridge.invoke<SharedState>(RendererToMain.patchSharedState, patch);
}

type LoadedFlag = "isControlWindowLoaded" | "isChatWindowLoaded" | "isDashboardWindowLoaded";

/** Tell main this window has mounted and received state (once per page load). */
let reportedLoaded = false;
export function useReportLoaded(flag: LoadedFlag | null, state: SharedState | null): void {
  const hasState = state !== null;
  useEffect(() => {
    if (!flag || !hasState || reportedLoaded) return;
    reportedLoaded = true;
    void patchState({ [flag]: true });
  }, [flag, hasState]);
}

/** Subscribe to a main → renderer channel for the lifetime of a component. */
export function useChannel<T = unknown>(channel: string, handler: (payload: T) => void): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => bridge.on(channel, (p) => ref.current(p as T)), [channel]);
}
