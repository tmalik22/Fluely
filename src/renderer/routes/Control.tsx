// The always-on-top pill. Drag anywhere that isn't a button; the chat follows.
import { useRef, type PointerEvent } from "react";
import { MainToRenderer, RendererToMain } from "../../shared/ipc.js";
import { bridge } from "../lib/bridge.js";
import { IconChat, IconGrip, IconPanel, IconStart, IconStop } from "../lib/icons.js";
import { endSession, startSession } from "../lib/sessionsClient.js";
import { patchState, useChannel, useReportLoaded, useSharedState } from "../lib/sharedState.js";

export function Control() {
  const state = useSharedState();
  useReportLoaded("isControlWindowLoaded", state);
  const dragging = useRef(false);

  const inSession = state?.session != null;
  const ending = state?.sessionEnding ?? false;
  // Global shortcut (toggle session) is routed through main as these broadcasts.
  useChannel(MainToRenderer.controlStartSession, () => void startSession());
  useChannel(MainToRenderer.controlEndSession, () => void endSession());

  if (!state) return null;

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    dragging.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    bridge.send(RendererToMain.controlWindowDrag, { start: true });
  };
  const onPointerMove = () => {
    if (dragging.current) bridge.send(RendererToMain.controlWindowDrag, {});
  };
  const endDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    dragging.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    bridge.send(RendererToMain.controlWindowDragEnd);
  };

  return (
    <div
      className="pill"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <span className="pill-grip" aria-hidden>
        <IconGrip />
      </span>
      <button
        className={`pill-btn pill-session ${inSession ? "is-live" : ""} ${ending ? "is-ending" : ""}`}
        title={ending ? "Ending session…" : inSession ? "End session" : "Start session"}
        disabled={ending}
        onClick={() => void (inSession ? endSession() : startSession())}
      >
        {inSession ? <IconStop /> : <IconStart />}
      </button>
      <span className="pill-voice" aria-hidden>
        <i
          className={state.captureStatus.me.state === "failed" ? "failed" : state.meHasVoiceActivity ? "on" : ""}
          title={state.captureStatus.me.detail ?? "You"}
        />
        <i
          className={state.captureStatus.them.state === "failed" ? "failed" : state.themHasVoiceActivity ? "on" : ""}
          title={state.captureStatus.them.detail ?? "Them"}
        />
      </span>
      <button
        className={`pill-btn ${state.showChat ? "is-on" : ""}`}
        title="Show / hide chat"
        onClick={() => void patchState({ showChat: !state.showChat })}
      >
        <IconChat />
      </button>
      <button
        className={`pill-btn ${state.showDashboard ? "is-on" : ""}`}
        title="Dashboard"
        onClick={() => void patchState({ showDashboard: !state.showDashboard })}
      >
        <IconPanel />
      </button>
    </div>
  );
}
