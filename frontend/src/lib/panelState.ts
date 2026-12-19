// Pure helpers for the dual-panel session model: creating tabs and panels,
// rebuilding them from persisted state, locating the active tab and deriving
// the visible table rows.

import type { Row } from '../components/FileTable';
import type { PanelState, Session, SessionTab, Side, TabState } from '../types';
import { parentOf, sortEntries, uid } from '../utils';

export function makeTab(path: string): TabState {
  return {
    id: uid(),
    path,
    history: [path],
    histIndex: 0,
    cursor: 0,
    cursorMem: {},
    selected: [],
    filter: '',
    sort: { key: 'name', dir: 1 },
    entries: [],
    error: '',
    loading: true,
    showHidden: false,
    computing: false,
    sizeInfo: null,
  };
}

export function makePanel(path: string): PanelState {
  return { tabs: [makeTab(path)], active: 0 };
}

// tabFromSession rebuilds a tab from persisted state. The cursor is an index
// into the (sorted) rows, seeded into cursorMem so load() restores it once the
// directory listing arrives.
export function tabFromSession(st: SessionTab, fallbackPath: string): TabState {
	  const path = st.path || fallbackPath;
  const tab = makeTab(path);
  if (st.sort) {
    tab.sort = st.sort;
  }
  if (st.showHidden) {
    tab.showHidden = true;
  }
  if (typeof st.cursor === 'number' && st.cursor > 0) {
    tab.cursor = st.cursor;
    tab.cursorMem[path] = st.cursor;
  }
  return tab;
}

export function buildPanel(sessTabs: SessionTab[], fallbackPath: string): PanelState {
  const valid = sessTabs.filter((t) => t.path);
  const tabs = (valid.length > 0 ? valid : [{ path: fallbackPath }]).map((t) =>
    tabFromSession(t, fallbackPath),
  );
  return { tabs, active: 0 };
}

export function buildSession(panels: Record<Side, PanelState>): Session {
	  const tabToSession = (t: TabState): SessionTab => ({
    path: t.path,
    sort: t.sort,
    cursor: t.cursor,
    showHidden: t.showHidden,
  });
  return {
    left: panels.left.tabs.map(tabToSession),
    right: panels.right.tabs.map(tabToSession),
    activeLeft: panels.left.active,
    activeRight: panels.right.active,
  };
}

export function updateTabIn(
  prev: PanelState,
  tabId: string,
  fn: (t: TabState) => TabState,
): PanelState {
  return {
    ...prev,
    tabs: prev.tabs.map((t) => (t.id === tabId ? fn(t) : t)),
  };
}

// rowsForTab derives the table rows for a single tab: filtered entries, sorted,
// with a synthetic ".." parent row prepended when the location has a parent.
// It depends only on entries/filter/sort/path, not on the cursor, so callers can
// memoize it on those fields and skip re-sorting on cursor moves.
export function rowsForTab(tab: TabState | undefined): Row[] {
  if (!tab) {
    return [];
  }
  const lower = tab.filter.toLowerCase();
  const filtered = lower
    ? tab.entries.filter((e) => e.name.toLowerCase().includes(lower))
    : tab.entries;
  const sorted = sortEntries(filtered, tab.sort.key, tab.sort.dir);
  const rows: Row[] = sorted.map((entry) => ({ entry, parent: false }));
  if (parentOf(tab.path)) {
    rows.unshift({ entry: null, parent: true });
  }
  return rows;
}

// rowsFor derives the table rows for a panel's active tab.
export function rowsFor(panel: PanelState | undefined): Row[] {
  if (!panel) {
    return [];
  }
  return rowsForTab(panel.tabs[panel.active]);
}

export function activeTabOf(panel: PanelState | undefined): TabState | undefined {
  return panel?.tabs[panel.active];
}
