// Small windows: meeting notification, onboarding, splash.
import { useEffect, useState } from "react";
import { RendererToMain, type PermissionKind } from "../../shared/ipc.js";
import type { SharedState } from "../../shared/state.js";
import { bridge } from "../lib/bridge.js";
import { IconLogo } from "../lib/icons.js";
import { startSession } from "../lib/sessionsClient.js";
import { patchState, useSharedState } from "../lib/sharedState.js";

export function Notification() {
  const state = useSharedState();
  const n = state?.notification;
  if (!state || !n) return null;
  const dismiss = () =>
    void patchState({ notification: null, handledNotificationIds: [...state.handledNotificationIds, n.id] });
  return (
    <div className="toast">
      <div className="toast-head">
        <IconLogo width={14} height={14} />
        <span className="muted">Upcoming</span>
      </div>
      <h3>{n.title}</h3>
      <p>{n.body}</p>
      <div className="toast-actions">
        <button className="btn" onClick={dismiss}>
          Dismiss
        </button>
        <button
          className="btn primary"
          disabled={state.session !== null}
          title={state.session ? "A session is already running" : undefined}
          onClick={() => {
            dismiss();
            void startSession();
          }}
        >
          Start session
        </button>
      </div>
    </div>
  );
}

const PERMISSION_COPY: Record<PermissionKind, { title: string; why: string }> = {
  microphone: { title: "Microphone", why: "Hear your side of the conversation." },
  screen: { title: "Screen & system audio", why: "Hear the other side and read what's on screen when you ask." },
  accessibility: { title: "Accessibility", why: "Type answers into other apps (Type it / ⌘⇧↵)." },
};

export function Onboarding() {
  const state = useSharedState();
  const [busy, setBusy] = useState<PermissionKind | null>(null);

  useEffect(() => {
    void bridge.invoke(RendererToMain.permissionsCheck);
  }, []);

  if (!state) return null;

  const ask = async (kind: PermissionKind) => {
    setBusy(kind);
    try {
      await bridge.invoke<SharedState["permissions"]>(RendererToMain.permissionsAskForAccess, kind);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="onboarding">
      <div className="onboarding-hero">
        <IconLogo width={40} height={40} />
        <h1>Fluely</h1>
        <p className="muted">A quiet second brain for your calls. It listens to both sides, keeps a transcript, and answers when you ask.</p>
      </div>
      <div className="card onboarding-perms">
        {(Object.keys(PERMISSION_COPY) as PermissionKind[]).map((k) => (
          <div className="row" key={k}>
            <span>
              <span className="row-label">{PERMISSION_COPY[k].title}</span>
              <span className="row-hint">{PERMISSION_COPY[k].why}</span>
            </span>
            {state.permissions[k] === "granted" ? (
              <span className="badge ok">Allowed</span>
            ) : (
              <button className="btn" disabled={busy !== null} onClick={() => void ask(k)}>
                {busy === k ? "Waiting…" : "Allow"}
              </button>
            )}
          </div>
        ))}
      </div>
      <button className="btn primary large" onClick={() => void patchState({ finishedOnboarding: true })}>
        Get started
      </button>
      <p className="muted small">
        You can grant these later; capture features stay off until you do. Next, the dashboard opens: connect an AI
        model there and a checklist shows anything still missing.
      </p>
    </div>
  );
}

export function Splash() {
  return (
    <div className="splash">
      <IconLogo width={48} height={48} />
      <p>Starting Fluely…</p>
    </div>
  );
}
