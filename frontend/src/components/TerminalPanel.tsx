import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RotateCcw, Terminal as TerminalIcon, X } from 'lucide-react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { api, onTermExit, onTermOutput } from '../api';
import type { TerminalOutput } from '../types';
import { useI18n } from '../i18n';
import { baseName } from '../utils';

interface Props {
  open: boolean;
  /** Directory the shell is started in when the panel is opened. */
  cwd: string;
  /** Bumped by the "terminal here" command to restart the shell in cwd. */
  restartTick: number;
  onClose: () => void;
  onToast: (text: string, kind?: 'info' | 'error') => void;
}

// termTheme derives the xterm palette from the active CSS theme so the panel
// follows the app theme (slate, Total Commander, midnight…).
function termTheme() {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const bg = v('--term-bg', '#1b1b20');
  const fg = v('--text', '#d7d7de');
  return {
    background: bg,
    foreground: fg,
    cursor: v('--accent', '#4c8dff'),
    cursorAccent: bg,
    selectionBackground: v('--selected-strong', '#2b4171'),
    black: '#1b1b20',
    red: v('--danger', '#e05555'),
    green: v('--ok', '#4caf72'),
    yellow: v('--warning', '#e0a33e'),
    blue: v('--accent', '#4c8dff'),
    magenta: '#b389e0',
    cyan: '#7ad0b0',
    white: fg,
    brightBlack: v('--text-faint', '#62626e'),
    brightRed: v('--danger-text', '#e88b8b'),
    brightGreen: '#6fd39a',
    brightYellow: '#f0c060',
    brightBlue: '#7aa2f7',
    brightMagenta: '#c9a6f0',
    brightCyan: '#9ce3c8',
    brightWhite: '#ffffff',
  };
}

// decodeBase64 turns the base64 payload of an output event into bytes that
// xterm can write directly, so UTF-8 sequences split across chunks survive.
function decodeBase64(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export default function TerminalPanel({ open, cwd, restartTick, onClose, onToast }: Props) {
  const { t } = useI18n();
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const sessionRef = useRef(0);
  const sessionDirRef = useRef('');
  const startingRef = useRef(false);
  const pendingRef = useRef<TerminalOutput[]>([]);
  const cwdRef = useRef(cwd);
  const toastRef = useRef(onToast);
  const tRef = useRef(t);
  const prevRef = useRef({ open: false, tick: restartTick });
  const [shell, setShell] = useState('');
  const [title, setTitle] = useState('');

  cwdRef.current = cwd;
  toastRef.current = onToast;
  tRef.current = t;

  const writeIfCurrent = useCallback((out: TerminalOutput) => {
    const term = termRef.current;
    if (!term) {
      return;
    }
    if (out.sessionId === sessionRef.current && sessionRef.current !== 0) {
      term.write(decodeBase64(out.data));
    } else if (startingRef.current) {
      // Output can arrive before Start() returns; keep it until the id is known.
      // Buffering only happens during the start window so chunks belonging to
      // another panel's session are not accumulated forever.
      pendingRef.current.push(out);
    }
  }, []);

  // Xterm is created lazily on the first open: a terminal opened inside a
  // hidden container measures its cells as 0×0 and never recovers.
  const ensureTerminal = useCallback(() => {
    if (termRef.current) {
      return;
    }
    const host = hostRef.current;
    if (!host) {
      return;
    }
    const term = new XTerm({
      fontFamily: "'Cascadia Mono', 'Consolas', 'JetBrains Mono', ui-monospace, monospace",
      fontSize: 12.5,
      lineHeight: 1.2,
      cursorBlink: true,
      scrollback: 5000,
      theme: termTheme(),
      allowProposedApi: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    termRef.current = term;
    fitRef.current = fit;

    term.onData((data) => {
      if (sessionRef.current === 0) {
        return;
      }
      void api.termWrite(sessionRef.current, data).catch(() => undefined);
    });

    // Ctrl+` belongs to the app (it toggles the panel), so xterm must not
    // swallow it and the event keeps bubbling up to the window handler.
    term.attachCustomKeyEventHandler((ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.code === 'Backquote') {
        return false;
      }
      return true;
    });

    term.onTitleChange((value) => setTitle(value.trim().slice(0, 60)));
  }, []);

  // Shell output and exits are subscribed once; a session survives panel
  // toggling, so the terminal keeps its scrollback.
  useEffect(() => {
    const offOutput = onTermOutput(writeIfCurrent);
    const offExit = onTermExit((e) => {
      if (e.sessionId !== sessionRef.current) {
        return;
      }
      sessionRef.current = 0;
      const term = termRef.current;
      term?.write(
        `\r\n\x1b[90m${tRef.current('terminal.exited')}${e.error ? `: ${e.error}` : ''}\x1b[0m\r\n`,
      );
    });
    return () => {
      offOutput();
      offExit();
    };
  }, [writeIfCurrent]);

  // Repaint the palette when the app theme changes.
  useEffect(() => {
    const observer = new MutationObserver(() => {
      const term = termRef.current;
      if (term) {
        term.options.theme = termTheme();
      }
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    return () => {
      const id = sessionRef.current;
      sessionRef.current = 0;
      termRef.current?.dispose();
      termRef.current = null;
      fitRef.current = null;
      if (id !== 0) {
        void api.termStop(id).catch(() => undefined);
      }
    };
  }, []);

  const start = useCallback(async (dir: string) => {
    const term = termRef.current;
    const fit = fitRef.current;
    if (!term || !fit) {
      return;
    }
    fit.fit();
    const cols = term.cols || 80;
    const rows = term.rows || 24;
    // Backend.Start no longer stops the previous shell, so retire this panel's
    // old session before opening a new one (restart / "terminal here").
    if (sessionRef.current !== 0) {
      const old = sessionRef.current;
      sessionRef.current = 0;
      void api.termStop(old).catch(() => undefined);
    }
    pendingRef.current = [];
    startingRef.current = true;
    let res;
    try {
      res = await api.termStart(dir, cols, rows);
    } catch (err) {
      startingRef.current = false;
      toastRef.current(String(err), 'error');
      return;
    }
    startingRef.current = false;
    if (res.error) {
      pendingRef.current = [];
      toastRef.current(res.error, 'error');
      return;
    }
    sessionRef.current = res.sessionId;
    sessionDirRef.current = res.dir;
    setShell(res.shell ? baseName(res.shell) : '');
    setTitle('');
    term.reset();
    for (const out of pendingRef.current) {
      if (out.sessionId === res.sessionId) {
        term.write(decodeBase64(out.data));
      }
    }
    pendingRef.current = [];
    term.focus();
  }, []);

  // Start the shell when the panel opens, reattach to a live session when the
  // directory did not change, and restart it on an explicit "terminal here".
  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = { open, tick: restartTick };
    if (!open) {
      return;
    }
    const opened = !prev.open;
    const restarted = restartTick !== prev.tick;
    if (!opened && !restarted) {
      return;
    }
    // Wait a frame so the container has its final size after being shown.
    const frame = requestAnimationFrame(() => {
      ensureTerminal();
      const term = termRef.current;
      const fit = fitRef.current;
      if (!term || !fit) {
        return;
      }
      fit.fit();
      const stale = sessionRef.current === 0 || sessionDirRef.current !== cwdRef.current;
      if (restarted || stale) {
        void start(cwdRef.current);
      } else {
        term.focus();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [open, restartTick, start, ensureTerminal]);

  // Keep the pseudo-terminal in sync with the panel size (also while the panel
  // is resized by dragging its top edge).
  useEffect(() => {
    const host = hostRef.current;
    if (!open || !host) {
      return;
    }
    let frame = 0;
    const apply = () => {
      frame = 0;
      const term = termRef.current;
      const fit = fitRef.current;
      if (!term || !fit || host.clientWidth === 0 || host.clientHeight === 0) {
        return;
      }
      fit.fit();
      if (sessionRef.current !== 0) {
        void api.termResize(sessionRef.current, term.cols, term.rows).catch(() => undefined);
      }
    };
    const observer = new ResizeObserver(() => {
      if (frame) {
        return;
      }
      frame = requestAnimationFrame(apply);
    });
    observer.observe(host);
    // The first layout after showing the panel needs an explicit pass.
    apply();
    return () => {
      observer.disconnect();
      if (frame) {
        cancelAnimationFrame(frame);
      }
    };
  }, [open]);

  const restart = () => {
    void start(cwdRef.current);
  };

  const heading = title || baseName(sessionDirRef.current) || t('terminal.title');

  return (
    <section className={`terminal-panel ${open ? '' : 'terminal-hidden'}`} aria-hidden={!open}>
      <header className="terminal-head">
        <span className="terminal-dot" />
        <TerminalIcon size={12} className="terminal-icon" />
        <span className="terminal-title" title={sessionDirRef.current || cwd}>
          {heading}
        </span>
        {shell ? <span className="terminal-shell">{shell}</span> : null}
        <span className="terminal-spacer" />
        <button className="terminal-btn" onClick={restart} title={t('terminal.restart')} tabIndex={-1}>
          <RotateCcw size={12} />
        </button>
        <button className="terminal-btn" onClick={onClose} title={t('terminal.close')} tabIndex={-1}>
          <X size={13} />
        </button>
      </header>
      <div className="terminal-body">
        <div className="terminal-host" ref={hostRef} />
      </div>
    </section>
  );
}
