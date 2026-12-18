// useOpQueue owns the state of the backend operation queue: the snapshot of
// queued/running/finished operations, per-operation progress, and the prompt
// (conflict or locked file) of the single running operation. App renders the
// OpsQueue panel from this state and registers completion callbacks through
// register/whenDone.

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, onCopyConflict, onCopyError, onDeleteError, onProgress, onQueue } from '../api';
import type { CopyConflictEvent, CopyErrorEvent, DeleteErrorEvent, OpResult, Progress, QueuedOp } from '../types';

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

export interface UseOpQueueOptions {
  /** Fired once when an operation reaches a finished state. */
  onFinished?: (op: QueuedOp, previous: QueuedOp | undefined) => void;
}

export function useOpQueue({ onFinished }: UseOpQueueOptions = {}) {
  const [ops, setOps] = useState<QueuedOp[]>([]);
  const [progress, setProgress] = useState<Record<string, Progress>>({});
  const [prompt, setPrompt] = useState<OpPrompt | null>(null);

  const opsRef = useRef<QueuedOp[]>([]);
  const prevRef = useRef<Map<string, QueuedOp>>(new Map());
  const waitersRef = useRef<Map<string, ((res: OpResult) => void)[]>>(new Map());
  const finishedRef = useRef(onFinished);
  finishedRef.current = onFinished;

  // Queue snapshots: store them, detect finished transitions, resolve waiters.
  useEffect(() => {
    return onQueue((items) => {
      opsRef.current = items;
      setOps(items);

      const prev = prevRef.current;
      const next = new Map(items.map((i) => [i.opId, i]));
      for (const item of items) {
        const before = prev.get(item.opId);
        const wasFinished = before ? isFinishedState(before.state) : false;
        if (!isFinishedState(item.state) || wasFinished) {
          continue;
        }
        const res: OpResult =
          item.result ?? {
            ok: item.state === 'done',
            canceled: item.state === 'canceled',
            error: item.state === 'error' ? undefined : undefined,
            conflict: item.state === 'conflict' ? item.dest : undefined,
          };
        finishedRef.current?.(item, before);
        const waiters = waitersRef.current.get(item.opId);
        if (waiters) {
          waitersRef.current.delete(item.opId);
          for (const w of waiters) {
            w(res);
          }
        }
      }
      prevRef.current = next;

      // Drop the prompt once its operation is no longer running.
      setPrompt((p) => {
        if (!p) {
          return null;
        }
        const opId =
          p.kind === 'conflict' || p.kind === 'copyError' ? p.event.opId : p.event.opId;
        const still = items.find((i) => i.opId === opId);
        return still && still.state === 'running' ? p : null;
      });
    });
  }, []);

  // Auto-close the docked panel: once no operation is queued or running, drop
  // the finished entries after a short delay so the panel disappears on its
  // own. Queueing a new operation clears the timer and keeps the panel open.
  useEffect(() => {
    const active = ops.some((o) => o.state === 'queued' || o.state === 'running');
    if (active || ops.length === 0) {
      return;
    }
    const timer = setTimeout(() => {
      void api.clearFinishedOps();
    }, AUTO_CLOSE_MS);
    return () => clearTimeout(timer);
  }, [ops]);

  // Per-operation progress, merged by opId.
  useEffect(() => {
    return onProgress((p) => {
      setProgress((m) => (m[p.opId] === p ? m : { ...m, [p.opId]: p }));
    });
  }, []);

  // Prompts arrive only for the single running operation.
  useEffect(() => {
    return onCopyConflict((event) => {
      setPrompt({ kind: 'conflict', event });
    });
  }, []);

  useEffect(() => {
    return onCopyError((event) => {
      setPrompt({ kind: 'copyError', event });
    });
  }, []);

  useEffect(() => {
    return onDeleteError((event) => {
      setPrompt({ kind: 'deleteError', event });
    });
  }, []);

  const progressOf = useCallback(
    (opId: string): Progress | undefined => progress[opId],
    [progress],
  );

  // register attaches a completion callback to an operation. It fires even
  // when the operation has already finished (the result comes from the
  // current snapshot).
  const register = useCallback((opId: string, cb: (res: OpResult) => void) => {
    const current = opsRef.current.find((i) => i.opId === opId);
    if (current && isFinishedState(current.state)) {
      cb(current.result ?? { ok: current.state === 'done', canceled: current.state === 'canceled' });
      return;
    }
    const list = waitersRef.current.get(opId) ?? [];
    list.push(cb);
    waitersRef.current.set(opId, list);
  }, []);

  // whenDone resolves with the operation's result once it finishes.
  const whenDone = useCallback(
    (opId: string): Promise<OpResult> =>
      new Promise<OpResult>((resolve) => {
        register(opId, resolve);
      }),
    [register],
  );

  return { ops, progressOf, prompt, setPrompt, register, whenDone };
}
