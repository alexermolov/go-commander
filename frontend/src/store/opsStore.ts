// The backend operation queue as a global Zustand store: the snapshot of
// queued/running/finished operations, per-operation progress, and the prompt
// (conflict or locked file) of the single running operation. Components read
// the slices they need directly, so the queue no longer has to be threaded
// through App as props.
//
// Event subscriptions are installed once by initOpsStore(). Completion waiters
// and finished-transition bookkeeping live outside React state (module-level
// maps) so register/whenDone stay stable and callable from plain callbacks.

import { create } from 'zustand';
import { api, onCopyConflict, onCopyError, onDeleteError, onProgress, onQueue } from '../api';
import type {
  CopyConflictEvent,
  CopyErrorEvent,
  DeleteErrorEvent,
  OpResult,
  Progress,
  QueuedOp,
} from '../types';

// How long finished operations linger in the panel once nothing is active
// before the panel clears itself and closes.
const AUTO_CLOSE_MS = 5000;

// The prompt of the running operation, waiting for a user decision.
export type OpPrompt =
  | { kind: 'conflict'; event: CopyConflictEvent }
  | { kind: 'copyError'; event: CopyErrorEvent }
  | { kind: 'deleteError'; event: DeleteErrorEvent };

export function isFinishedState(state: QueuedOp['state']): boolean {
  return state === 'done' || state === 'error' || state === 'canceled' || state === 'conflict';
}

type FinishedListener = (op: QueuedOp, previous: QueuedOp | undefined) => void;

interface OpsState {
  ops: QueuedOp[];
  progress: Record<string, Progress>;
  prompt: OpPrompt | null;
  setPrompt: (prompt: OpPrompt | null) => void;
  /** Attaches a completion callback; fires immediately if the op is finished. */
  register: (opId: string, cb: (res: OpResult) => void) => void;
  /** Resolves with the operation's result once it finishes. */
  whenDone: (opId: string) => Promise<OpResult>;
}

// Non-reactive bookkeeping shared with the event handlers.
let opsSnapshot: QueuedOp[] = [];
const waiters = new Map<string, ((res: OpResult) => void)[]>();
const prevByOp = new Map<string, QueuedOp>();
const finishedListeners = new Set<FinishedListener>();
let autoCloseTimer: ReturnType<typeof setTimeout> | undefined;

export const useOpsStore = create<OpsState>((set, get) => ({
  ops: [],
  progress: {},
  prompt: null,

  setPrompt: (prompt) => set({ prompt }),

  register: (opId, cb) => {
    const current = opsSnapshot.find((i) => i.opId === opId);
    if (current && isFinishedState(current.state)) {
      cb(
        current.result ?? {
          ok: current.state === 'done',
          canceled: current.state === 'canceled',
        },
      );
      return;
    }
    const list = waiters.get(opId) ?? [];
    list.push(cb);
    waiters.set(opId, list);
  },

  whenDone: (opId) =>
    new Promise<OpResult>((resolve) => {
      get().register(opId, resolve);
    }),
}));

// onOpFinished subscribes to finished transitions (used by App to toast the
// outcome and resync the panels). Returns an unsubscribe function.
export function onOpFinished(cb: FinishedListener): () => void {
  finishedListeners.add(cb);
  return () => {
    finishedListeners.delete(cb);
  };
}

function scheduleAutoClose(items: QueuedOp[]): void {
  if (autoCloseTimer) {
    clearTimeout(autoCloseTimer);
    autoCloseTimer = undefined;
  }
  const active = items.some((o) => o.state === 'queued' || o.state === 'running');
  if (active || items.length === 0) {
    return;
  }
  autoCloseTimer = setTimeout(() => {
    void api.clearFinishedOps();
  }, AUTO_CLOSE_MS);
}

let started = false;

// Installs the queue/progress/prompt subscriptions exactly once.
export function initOpsStore(): void {
  if (started) {
    return;
  }
  started = true;

  onQueue((items) => {
    opsSnapshot = items;
    useOpsStore.setState({ ops: items });

    // Detect finished transitions, notify listeners and resolve waiters.
    for (const item of items) {
      const before = prevByOp.get(item.opId);
      const wasFinished = before ? isFinishedState(before.state) : false;
      if (!isFinishedState(item.state) || wasFinished) {
        continue;
      }
      const res: OpResult =
        item.result ?? {
          ok: item.state === 'done',
          canceled: item.state === 'canceled',
          conflict: item.state === 'conflict' ? item.dest : undefined,
        };
      for (const listener of finishedListeners) {
        listener(item, before);
      }
      const opWaiters = waiters.get(item.opId);
      if (opWaiters) {
        waiters.delete(item.opId);
        for (const w of opWaiters) {
          w(res);
        }
      }
    }
    prevByOp.clear();
    for (const item of items) {
      prevByOp.set(item.opId, item);
    }

    // Drop the prompt once its operation is no longer running.
    useOpsStore.setState((s) => {
      if (!s.prompt) {
        return {};
      }
      const opId = s.prompt.event.opId;
      const still = items.find((i) => i.opId === opId);
      return still && still.state === 'running' ? {} : { prompt: null };
    });

    scheduleAutoClose(items);
  });

  // Per-operation progress, merged by opId.
  onProgress((p) => {
    useOpsStore.setState((s) =>
      s.progress[p.opId] === p ? {} : { progress: { ...s.progress, [p.opId]: p } },
    );
  });

  // Prompts arrive only for the single running operation.
  onCopyConflict((event) => useOpsStore.setState({ prompt: { kind: 'conflict', event } }));
  onCopyError((event) => useOpsStore.setState({ prompt: { kind: 'copyError', event } }));
  onDeleteError((event) => useOpsStore.setState({ prompt: { kind: 'deleteError', event } }));
}
