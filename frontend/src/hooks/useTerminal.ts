// useTerminal owns the embedded terminal panels: per-side open state, the
// restart counters and the working directory each terminal starts in.

import { useCallback, useState } from 'react';
import type { Side } from '../types';
import { useSessionStore } from '../store/sessionStore';
import { activeTabOf } from '../lib/panelState';
import { focusPanelBody } from '../lib/dom';
import { hostDirOf, isRemotePath } from '../utils';

export interface Terminals {
  terminalOpen: Record<Side, boolean>;
  terminalTick: Record<Side, number>;
  cursorDir: (s: Side) => string;
  closeTerminal: (s: Side) => void;
  toggleTerminal: () => void;
  terminalHere: () => void;
}

export function useTerminal(): Terminals {
  const panels = useSessionStore((s) => s.panels);
  const side = useSessionStore((s) => s.side);
  const [terminalOpen, setTerminalOpen] = useState<Record<Side, boolean>>({
    left: false,
    right: false,
  });
  const [terminalTick, setTerminalTick] = useState<Record<Side, number>>({
    left: 0,
    right: 0,
  });

  // cursorDir is the real directory the terminal should start in: the panel's
  // current folder (network locations and virtual paths fall back accordingly).
  const cursorDir = useCallback(
    (s: Side) => {
      const panel = panels[s];
      const current = activeTabOf(panel);
      if (!current) {
        return '';
      }
      const host = hostDirOf(current.path);
      if (host) {
        return host;
      }
      return isRemotePath(current.path) ? '' : current.path;
    },
    [panels],
  );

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
    cursorDir,
    closeTerminal,
    toggleTerminal,
    terminalHere,
  };
}
