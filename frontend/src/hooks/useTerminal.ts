// useTerminal owns the embedded terminal panels: per-side open state, the
// restart counters and the toggle/here actions. The working directory each
// terminal starts in is derived from the panel itself inside PanelColumn, so
// this hook does not subscribe to the session and never re-renders App on a
// cursor move.

import { useCallback, useState } from 'react';
import type { Side } from '../types';
import { useSessionStore } from '../store/sessionStore';
import { focusPanelBody } from '../lib/dom';

export interface Terminals {
  terminalOpen: Record<Side, boolean>;
  terminalTick: Record<Side, number>;
  closeTerminal: (s: Side) => void;
  toggleTerminal: () => void;
  terminalHere: () => void;
}

export function useTerminal(): Terminals {
  const side = useSessionStore((s) => s.side);
  const [terminalOpen, setTerminalOpen] = useState<Record<Side, boolean>>({
    left: false,
    right: false,
  });
  const [terminalTick, setTerminalTick] = useState<Record<Side, number>>({
    left: 0,
    right: 0,
  });

  const closeTerminal = useCallback((s: Side) => {
    setTerminalOpen((prev) => (prev[s] ? { ...prev, [s]: false } : prev));
    focusPanelBody(s);
  }, []);

  const toggleTerminal = useCallback(() => {
    if (terminalOpen[side]) {
      setTerminalOpen((prev) => ({ ...prev, [side]: false }));
      focusPanelBody(side);
    } else {
      setTerminalOpen((prev) => ({ ...prev, [side]: true }));
    }
  }, [side, terminalOpen]);

  const terminalHere = useCallback(() => {
    setTerminalTick((prev) => ({ ...prev, [side]: prev[side] + 1 }));
    setTerminalOpen((prev) => ({ ...prev, [side]: true }));
  }, [side]);

  return {
    terminalOpen,
    terminalTick,
    closeTerminal,
    toggleTerminal,
    terminalHere,
  };
}
