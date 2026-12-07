// The single source of truth. Main is the only writer of state and of the state file.
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_PERSISTED,
  PersistedStateSchema,
  appReady,
  withPersistedDefaults,
  defaultState,
  pickPersisted,
  sanitize,
  type PersistedState,
  type SharedState,
  type SharedStatePatch,
} from "../shared/state.js";

export type StateListener = (next: SharedState, prev: SharedState) => void;

const FILE_NAME = "shared-state.json";

export function stateFilePath(userDataDir: string): string {
  return path.join(userDataDir, FILE_NAME);
}

/** Load → JSON.parse → Zod safeParse. Any failure resets to defaults; never throws. */
export function loadPersisted(file: string, log: (msg: string) => void = console.warn): PersistedState {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") log(`[state] could not read ${file}: ${String(err)}`);
    return structuredClone(DEFAULT_PERSISTED);
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (err) {
    log(`[state] state file is not valid JSON, resetting to defaults: ${String(err)}`);
    return structuredClone(DEFAULT_PERSISTED);
  }
  const parsed = PersistedStateSchema.safeParse(withPersistedDefaults(json));
  if (!parsed.success) {
    log(`[state] state file failed validation, resetting to defaults: ${parsed.error.message}`);
    return structuredClone(DEFAULT_PERSISTED);
  }
  return parsed.data;
}

/** Atomic write: write `<file>.tmp`, then rename over the original. */
export function writePersisted(file: string, data: PersistedState): void {
  const tmp = `${file}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

export class SharedStateStore {
  private state: SharedState;
  private listeners = new Set<StateListener>();
  private lastWritten: string;
  private everReady = false;

  constructor(private readonly file: string) {
    const persisted = loadPersisted(file);
    this.state = sanitize(defaultState(persisted));
    this.lastWritten = JSON.stringify(persisted);
    // Make sure a reset (or first run) lands on disk immediately.
    this.persistIfChanged(true);
  }

  get(): SharedState {
    return this.state;
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Apply a (pre-validated) patch. Returns the committed state. */
  patch(patch: SharedStatePatch | ((s: SharedState) => SharedStatePatch)): SharedState {
    const prev = this.state;
    const delta = typeof patch === "function" ? patch(prev) : patch;
    let next: SharedState = { ...prev, ...delta };

    // Windows just finished loading: open the chat (and, on first launch of this
    // process, the dashboard). Sanitize clears these while the app isn't ready.
    if (!appReady(prev) && appReady(next)) {
      next = { ...next, showChat: true, showDashboard: this.everReady ? next.showDashboard : true };
      this.everReady = true;
    }

    next = sanitize(next);
    if (shallowEqual(prev, next)) return prev;

    this.state = next;
    this.persistIfChanged(false);
    for (const l of this.listeners) {
      try {
        l(next, prev);
      } catch (err) {
        console.error("[state] listener failed", err);
      }
    }
    return next;
  }

  private persistIfChanged(force: boolean): void {
    const persisted = pickPersisted(this.state);
    const serialized = JSON.stringify(persisted);
    if (!force && serialized === this.lastWritten) return;
    try {
      writePersisted(this.file, persisted);
      this.lastWritten = serialized;
    } catch (err) {
      console.error("[state] failed to write state file", err);
    }
  }
}

function shallowEqual(a: SharedState, b: SharedState): boolean {
  for (const k of Object.keys(b) as (keyof SharedState)[]) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}
