import React, { useEffect, useRef, useState } from "react";
import { File as FileIcon, Folder, Loader2, Search, X } from "lucide-react";
import { api, onFindDone, onFindResults } from "../api";
import { useI18n } from "../i18n";
import type { FoundEntry, FindRequest } from "../types";
import { formatSize } from "../utils";

interface Props {
  initialRoot: string;
  selectedRoots?: string[];
  onClose: () => void;
  onOpen: (entry: FoundEntry) => void;
  onOpenFile: (
    entry: FoundEntry,
    edit: boolean,
    searchText?: string,
    caseSensitive?: boolean,
    regexp?: boolean,
  ) => void;
  focusSignal?: number;
}

function parentDir(p: string): string {
  const idx = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return idx > 0 ? p.slice(0, idx) : p;
}

function parseSize(s: string): number {
  s = s.trim().toUpperCase();
  if (!s) return -1;
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(K|M|G|T)?B?$/);
  if (!m) return -1;
  let n = parseFloat(m[1]);
  switch (m[2]) {
    case 'K': n *= 1024; break;
    case 'M': n *= 1024 * 1024; break;
    case 'G': n *= 1024 * 1024 * 1024; break;
    case 'T': n *= 1024 * 1024 * 1024 * 1024; break;
  }
  return Math.floor(n);
}

function dateToMillis(d: string, endOfDay = false): number {
  if (!d) return 0;
  const date = new Date(d);
  if (endOfDay) {
    date.setHours(23, 59, 59, 999);
  }
  return date.getTime();
}

interface Size {
  width: number;
  height: number;
}

const DEFAULT_SIZE: Size = { width: 720, height: 520 };
const MIN_WIDTH = 480;
const MIN_HEIGHT = 320;
const SIZE_KEY = "finder.size";

function loadSize(): Size {
  try {
    const raw = localStorage.getItem(SIZE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Size> | null;
      if (
        parsed &&
        typeof parsed.width === "number" &&
        typeof parsed.height === "number"
      ) {
        return {
          width: Math.max(MIN_WIDTH, parsed.width),
          height: Math.max(MIN_HEIGHT, parsed.height),
        };
      }
    }
  } catch {
    // ignore malformed storage
  }
  return DEFAULT_SIZE;
}

// Finder is a recursive file search by name mask and text contents (Alt+F7 in
// Total Commander). Results are produced by FS.Find; Enter reveals a hit in the
// active panel, while F3/F4 open it in the viewer (view / edit).
export default function Finder({
  initialRoot,
  selectedRoots,
  onClose,
  onOpen,
  onOpenFile,
  focusSignal = 0,
}: Props) {
  const { t } = useI18n();
  const [root, setRoot] = useState(initialRoot);
  const [mask, setMask] = useState("*");
  const [text, setText] = useState("");
  const [recursive, setRecursive] = useState(true);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regex, setRegex] = useState(false);
  const [searchArchives, setSearchArchives] = useState(false);
  const [minSize, setMinSize] = useState("");
  const [maxSize, setMaxSize] = useState("");
  const [minDate, setMinDate] = useState("");
  const [maxDate, setMaxDate] = useState("");
  const [useSelected, setUseSelected] = useState(!!selectedRoots && selectedRoots.length > 0);
  const [running, setRunning] = useState(false);
  const [started, setStarted] = useState(false);
  const [entries, setEntries] = useState<FoundEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [canceled, setCanceled] = useState(false);
  const [active, setActive] = useState(0);
  const [size, setSize] = useState<Size>(loadSize);

  const rootRef = useRef<HTMLInputElement>(null);
  const maskRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLInputElement>(null);
  const recursiveRef = useRef<HTMLInputElement>(null);
  const caseRef = useRef<HTMLInputElement>(null);
  const regexRef = useRef<HTMLInputElement>(null);
  const archivesRef = useRef<HTMLInputElement>(null);
  const minSizeRef = useRef<HTMLInputElement>(null);
  const maxSizeRef = useRef<HTMLInputElement>(null);
  const minDateRef = useRef<HTMLInputElement>(null);
  const maxDateRef = useRef<HTMLInputElement>(null);
  const useSelectedRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchBtnRef = useRef<HTMLButtonElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const searchIdRef = useRef<string | null>(null);
  const cancelRequestedRef = useRef(false);
  const focusSignalRef = useRef(focusSignal);

  useEffect(() => {
    const input = maskRef.current;
    if (input) {
      input.focus();
      input.select();
    }
  }, []);

  // Streamed results arrive as events; ignore anything from a stale search.
  useEffect(() => {
    const offResults = onFindResults((batch) => {
      if (batch.searchId !== searchIdRef.current) {
        return;
      }
      setEntries((prev) => prev.concat(batch.entries));
    });
    const offDone = onFindDone((done) => {
      if (done.searchId !== searchIdRef.current) {
        return;
      }
      searchIdRef.current = null;
      setRunning(false);
      setCanceled(done.canceled);
      setTruncated(done.truncated);
      if (done.error) {
        setError(done.error);
      }
      // Move focus to the hits so arrow keys work right away, but only if
      // the user has not already tabbed somewhere else.
      const activeEl = document.activeElement;
      if (
        activeEl === rootRef.current ||
        activeEl === maskRef.current ||
        activeEl === textRef.current
      ) {
        listRef.current?.focus();
      }
    });
    return () => {
      offResults();
      offDone();
      const id = searchIdRef.current;
      if (id) {
        void api.findCancel(id);
      }
    };
  }, []);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(
      `[data-index="${active}"]`,
    );
    el?.scrollIntoView({ block: "nearest" });
  }, [active]);

  // Return focus to the hits after the viewer closes, so the dialog stays
  // fully keyboard-driven.
  useEffect(() => {
    if (focusSignal !== focusSignalRef.current) {
      focusSignalRef.current = focusSignal;
      listRef.current?.focus();
    }
  }, [focusSignal]);

  const run = async () => {
    if (running) {
      return;
    }
    const query = root.trim();
    if (!useSelected && !query) {
      return;
    }
    const previous = searchIdRef.current;
    if (previous) {
      void api.findCancel(previous);
    }
    searchIdRef.current = null;
    cancelRequestedRef.current = false;
    setRunning(true);
    setStarted(true);
    setEntries([]);
    setError(null);
    setTruncated(false);
    setCanceled(false);
    setActive(0);
    try {
      const req: FindRequest = {
        root: query,
        roots: useSelected && selectedRoots ? selectedRoots : [],
        mask: mask.trim(),
        text: text.trim(),
        recursive,
        caseSensitive,
        regex,
        minSize: parseSize(minSize),
        maxSize: parseSize(maxSize),
        minDate: dateToMillis(minDate),
        maxDate: dateToMillis(maxDate, true),
        searchArchives,
        limit: 0,
      };
      const res = await api.findStart(req);
      if (res.error) {
        setError(res.error);
        setRunning(false);
        return;
      }
      searchIdRef.current = res.searchId;
      if (cancelRequestedRef.current) {
        void api.findCancel(res.searchId);
      }
    } catch (err) {
      setError(String(err));
      setRunning(false);
    }
  };

  const cancelSearch = () => {
    const id = searchIdRef.current;
    if (id) {
      void api.findCancel(id);
    } else {
      cancelRequestedRef.current = true;
    }
  };

  const closeModal = () => {
    const id = searchIdRef.current;
    if (id) {
      void api.findCancel(id);
    }
    onClose();
  };

  const moveActive = (delta: number) => {
    if (entries.length === 0) {
      return;
    }
    setActive((i) => Math.max(0, Math.min(entries.length - 1, i + delta)));
  };

  const setActiveIndex = (index: number) => {
    if (entries.length === 0) {
      return;
    }
    setActive(Math.max(0, Math.min(entries.length - 1, index)));
  };

  // Focusable controls in visual order; used to trap Tab inside the dialog
  // and to move between fields with the arrow keys.
  const focusOrder = (): HTMLElement[] =>
    (
      [
        rootRef.current,
        useSelectedRef.current,
        maskRef.current,
        textRef.current,
        recursiveRef.current,
        caseRef.current,
        regexRef.current,
        archivesRef.current,
        minSizeRef.current,
        maxSizeRef.current,
        minDateRef.current,
        maxDateRef.current,
        listRef.current,
        searchBtnRef.current,
        closeBtnRef.current,
      ] as (HTMLElement | null)[]
    ).filter(
      (el): el is HTMLElement =>
        el !== null && !el.hasAttribute("disabled"),
    );

  const moveFocus = (delta: number) => {
    const order = focusOrder();
    if (order.length === 0) {
      return;
    }
    const current = document.activeElement as HTMLElement | null;
    const idx = current ? order.indexOf(current) : -1;
    if (idx === -1) {
      order[delta > 0 ? 0 : order.length - 1]?.focus();
      return;
    }
    const next = (idx + delta + order.length) % order.length;
    order[next]?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      if (running) {
        cancelSearch();
      } else {
        closeModal();
      }
      return;
    }

    // F3/F4 open the highlighted hit in the viewer (view / edit), like TC.
    if (e.key === "F3" || e.key === "F4") {
      e.preventDefault();
      e.stopPropagation();
      const hit = entries[active];
      if (hit && !hit.isDir) {
        onOpenFile(hit, e.key === "F4", text.trim(), caseSensitive, regex);
      }
      return;
    }

    const target = e.target as HTMLElement | null;

    // Keep focus inside the dialog and cycle through fields.
    if (e.key === "Tab") {
      e.preventDefault();
      moveFocus(e.shiftKey ? -1 : 1);
      return;
    }

    // When the results list has focus, arrows/page keys navigate hits.
    if (target === listRef.current) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        moveActive(1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        moveActive(-1);
      } else if (e.key === "PageDown") {
        e.preventDefault();
        moveActive(10);
      } else if (e.key === "PageUp") {
        e.preventDefault();
        moveActive(-10);
      } else if (e.key === "Home") {
        e.preventDefault();
        setActiveIndex(0);
      } else if (e.key === "End") {
        e.preventDefault();
        setActiveIndex(entries.length - 1);
      } else if (e.key === "Enter") {
        const hit = entries[active];
        if (hit) {
          e.preventDefault();
          onOpen(hit);
        }
      }
      return;
    }

    // In text inputs use Up/Down to jump between fields; Enter submits.
    if (target?.tagName === "INPUT") {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        moveFocus(1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        moveFocus(-1);
      }
    }
  };

  const submitOnEnter = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void run();
    }
  };

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const handle = e.currentTarget;
    const startX = e.clientX;
    const startY = e.clientY;
    const startWidth = size.width;
    const startHeight = size.height;
    const maxWidth = Math.max(MIN_WIDTH, window.innerWidth - 40);
    const maxHeight = Math.max(MIN_HEIGHT, window.innerHeight - 40);

    handle.setPointerCapture(e.pointerId);

    const onMove = (ev: PointerEvent) => {
      const width = Math.min(
        maxWidth,
        Math.max(MIN_WIDTH, startWidth + (ev.clientX - startX)),
      );
      const height = Math.min(
        maxHeight,
        Math.max(MIN_HEIGHT, startHeight + (ev.clientY - startY)),
      );
      setSize({ width: Math.round(width), height: Math.round(height) });
    };

    const onUp = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      setSize((current) => {
        try {
          localStorage.setItem(SIZE_KEY, JSON.stringify(current));
        } catch {
          // ignore storage failures
        }
        return current;
      });
    };

    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  };

  return (
    <div className="modal-backdrop">
      <div
        className="modal finder-modal"
        style={{ width: size.width, height: size.height }}
        onKeyDown={onKeyDown}
      >
        <header className="modal-header">
          <span>{t("finder.title")}</span>
          <button
            className="icon-btn"
            onClick={closeModal}
            title={t("common.close")}
          >
            <X size={15} />
          </button>
        </header>
        <div className="modal-body">
          <label className="field">
            <span>{t("finder.root")}</span>
            <input
              ref={rootRef}
              value={root}
              onChange={(e) => setRoot(e.target.value)}
              onKeyDown={submitOnEnter}
              spellCheck={false}
              disabled={useSelected}
            />
          </label>
          {selectedRoots && selectedRoots.length > 0 ? (
            <label className="check">
              <input
                ref={useSelectedRef}
                type="checkbox"
                checked={useSelected}
                onChange={(e) => setUseSelected(e.target.checked)}
              />
              <span>{t("finder.selectedRoots", { n: selectedRoots.length })}</span>
            </label>
          ) : null}
          <label className="field">
            <span>{t("finder.mask")}</span>
            <input
              ref={maskRef}
              value={mask}
              onChange={(e) => setMask(e.target.value)}
              onKeyDown={submitOnEnter}
              placeholder="*.txt; *.md"
              spellCheck={false}
            />
          </label>
          <label className="field">
            <span>{t("finder.text")}</span>
            <input
              ref={textRef}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={submitOnEnter}
              placeholder={t("finder.textPlaceholder")}
              spellCheck={false}
            />
          </label>

          <div className="finder-options">
            <label className="check">
              <input
                ref={recursiveRef}
                type="checkbox"
                checked={recursive}
                onChange={(e) => setRecursive(e.target.checked)}
              />
              <span>{t("finder.recursive")}</span>
            </label>
            <label className="check">
              <input
                ref={caseRef}
                type="checkbox"
                checked={caseSensitive}
                onChange={(e) => setCaseSensitive(e.target.checked)}
              />
              <span>{t("finder.caseSensitive")}</span>
            </label>
            <label className="check">
              <input
                ref={regexRef}
                type="checkbox"
                checked={regex}
                onChange={(e) => setRegex(e.target.checked)}
              />
              <span>{t("finder.regex")}</span>
            </label>
            <label className="check">
              <input
                ref={archivesRef}
                type="checkbox"
                checked={searchArchives}
                onChange={(e) => setSearchArchives(e.target.checked)}
              />
              <span>{t("finder.searchArchives")}</span>
            </label>
          </div>

          <div className="finder-filters">
            <label className="field field-inline">
              <span>{t("finder.minSize")}</span>
              <input
                ref={minSizeRef}
                value={minSize}
                onChange={(e) => setMinSize(e.target.value)}
                onKeyDown={submitOnEnter}
                placeholder="0"
                spellCheck={false}
              />
            </label>
            <label className="field field-inline">
              <span>{t("finder.maxSize")}</span>
              <input
                ref={maxSizeRef}
                value={maxSize}
                onChange={(e) => setMaxSize(e.target.value)}
                onKeyDown={submitOnEnter}
                placeholder="∞"
                spellCheck={false}
              />
            </label>
            <label className="field field-inline">
              <span>{t("finder.minDate")}</span>
              <input
                ref={minDateRef}
                type="date"
                value={minDate}
                onChange={(e) => setMinDate(e.target.value)}
                onKeyDown={submitOnEnter}
              />
            </label>
            <label className="field field-inline">
              <span>{t("finder.maxDate")}</span>
              <input
                ref={maxDateRef}
                type="date"
                value={maxDate}
                onChange={(e) => setMaxDate(e.target.value)}
                onKeyDown={submitOnEnter}
              />
            </label>
          </div>

          <div
            className="finder-results"
            ref={listRef}
            tabIndex={0}
            aria-label={t("finder.results")}
          >
            {running ? (
              <div className="finder-status dim">
                <Loader2 size={14} className="spin" /> {t("finder.searching")}
              </div>
            ) : null}
            {!running && error ? (
              <div className="modal-error">{error}</div>
            ) : null}
            {!running && !error && started && entries.length === 0 ? (
              <div className="finder-status dim">
                {canceled ? t("finder.canceled") : t("finder.empty")}
              </div>
            ) : null}
            {entries.map((entry, index) => (
              <div
                key={entry.path}
                data-index={index}
                className={`finder-row${index === active ? " active" : ""}`}
                onMouseDown={() => setActive(index)}
                onDoubleClick={() => onOpen(entry)}
              >
                <span className="finder-icon">
                  {entry.isDir ? (
                    <Folder size={15} className="icon icon-dir" />
                  ) : (
                    <FileIcon size={15} className="icon" />
                  )}
                </span>
                <div className="finder-main">
                  <div className="finder-name">{entry.name}</div>
                  <div className="finder-path dim">
                    {parentDir(entry.path)}
                  </div>
                </div>
                <span className="finder-size dim">
                  {entry.isDir ? "" : formatSize(entry.size)}
                </span>
              </div>
            ))}
          </div>
        </div>
        <footer className="modal-footer">
          <div className="finder-footer-info">
            <span className="finder-count dim">
              {started
                ? t("finder.count", { n: entries.length })
                : t("finder.hint")}
              {canceled ? ` · ${t("finder.canceled")}` : ""}
              {truncated ? ` · ${t("finder.truncated")}` : ""}
            </span>
            <span className="finder-keys dim">{t("finder.keys")}</span>
          </div>
          <span className="finder-spacer" />
          <button
            ref={searchBtnRef}
            className="btn btn-primary"
            onClick={() => void run()}
            disabled={running}
          >
            <Search size={13} />
            {running ? t("finder.searching") : t("finder.search")}
          </button>
          <button ref={closeBtnRef} className="btn" onClick={closeModal}>
            {t("common.close")}
          </button>
        </footer>
        <div
          className="modal-resize-handle"
          onPointerDown={startResize}
          title={t("finder.resize")}
          aria-label={t("finder.resize")}
        />
      </div>
    </div>
  );
}
