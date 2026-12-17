// Builds the command palette entries from a set of action callbacks and the
// current UI state (language, theme, terminal). Keeping this separate from App
// leaves the palette purely data-driven while App stays the owner of behavior.

import {
  ArrowLeftRight,
  ArrowUp,
  ArrowUpDown,
  Bookmark as BookmarkIcon,
  Check,
  ChevronLeft,
  Clock,
  ChevronRight,
  ClipboardCopy,
  Copy,
  Eye,
  FileArchive,
  FileDiff,
  FilePlus,
  FolderPlus,
  Globe as GlobeIcon,
  HardDrive,
  Info,
  Languages,
  Menu,
  Palette as PaletteIcon,
  PackageOpen,
  Pencil,
  Plus,
  RefreshCw,
  Scissors,
  Search,
  Star,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from 'lucide-react';
import type { Language } from '../i18n';
import type { I18nValue } from '../i18n';
import { THEMES } from '../theme';
import type { Theme } from '../theme';
import type { SortKey } from '../types';
import type { Command as PaletteCommand } from '../components/CommandPalette';

// Every palette entry delegates to one of these callbacks, so App only wires
// handlers and never builds UI nodes inline.
export interface CommandActions {
  goUp: () => void;
  editPath: () => void;
  switchPanel: () => void;
  focusLeft: () => void;
  focusRight: () => void;
  refresh: () => void;
  refreshBoth: () => void;
  find: () => void;
  drivesLeft: () => void;
  drivesRight: () => void;
  newTab: () => void;
  closeTab: () => void;
  nextTab: () => void;
  prevTab: () => void;
  view: () => void;
  edit: () => void;
  copy: () => void;
  move: () => void;
  archive: () => void;
  extractAll: () => void;
  extractHere: () => void;
  newFolder: () => void;
  newFile: () => void;
  rename: () => void;
  bulkRename: () => void;
  del: () => void;
  properties: () => void;
  copyPath: () => void;
  copyName: () => void;
  contextMenu: () => void;
  toggleTerminal: () => void;
  terminalHere: () => void;
  selectAll: () => void;
  clearSelection: () => void;
  sort: (key: SortKey) => void;
  showBookmarks: () => void;
  addBookmark: () => void;
  showNetwork: () => void;
  setLang: (lang: Language) => void;
  setTheme: (theme: Theme) => void;
  calcSize: () => void;
  toggleHidden: () => void;
  selectForCompare: () => void;
  compareForSelected: () => void;
  syncDirs: () => void;
  toggleDirCompare: () => void;
  toggleHighlightNew: () => void;
  setNewItemHours: () => void;
}

export interface CommandsState {
  lang: Language;
  theme: Theme;
  terminalOpen: boolean;
}

export function buildCommands(
  t: I18nValue['t'],
  state: CommandsState,
  a: CommandActions,
): PaletteCommand[] {
  const { lang, theme, terminalOpen } = state;
  return [
    {
      id: 'go-up',
      group: t('palette.group.navigation'),
      label: t('cmd.goUp'),
      shortcut: 'Backspace',
      icon: <ArrowUp size={14} />,
      action: a.goUp,
    },
    {
      id: 'go-to-path',
      group: t('palette.group.navigation'),
      label: t('cmd.editPath'),
      shortcut: 'Ctrl+Shift+L',
      icon: <Pencil size={14} />,
      action: a.editPath,
    },
    {
      id: 'switch-panel',
      group: t('palette.group.navigation'),
      label: t('cmd.switchPanel'),
      shortcut: 'Tab',
      icon: <ArrowLeftRight size={14} />,
      action: a.switchPanel,
    },
    {
      id: 'focus-left',
      group: t('palette.group.navigation'),
      label: t('cmd.focusLeft'),
      icon: <ChevronLeft size={14} />,
      action: a.focusLeft,
    },
    {
      id: 'focus-right',
      group: t('palette.group.navigation'),
      label: t('cmd.focusRight'),
      icon: <ChevronRight size={14} />,
      action: a.focusRight,
    },
    {
      id: 'refresh',
      group: t('palette.group.navigation'),
      label: t('cmd.refresh'),
      shortcut: 'F2',
      icon: <RefreshCw size={14} />,
      action: a.refresh,
    },
    {
      id: 'refresh-both',
      group: t('palette.group.navigation'),
      label: t('cmd.refreshBoth'),
      icon: <RefreshCw size={14} />,
      action: a.refreshBoth,
    },
    {
      id: 'find',
      group: t('palette.group.navigation'),
      label: t('cmd.find'),
      shortcut: 'Alt+F7',
      icon: <Search size={14} />,
      action: a.find,
    },
    {
      id: 'drives-left',
      group: t('palette.group.navigation'),
      label: t('cmd.drivesLeft'),
      shortcut: 'Alt+F1',
      icon: <HardDrive size={14} />,
      action: a.drivesLeft,
    },
    {
      id: 'drives-right',
      group: t('palette.group.navigation'),
      label: t('cmd.drivesRight'),
      shortcut: 'Alt+F2',
      icon: <HardDrive size={14} />,
      action: a.drivesRight,
    },
    {
      id: 'new-tab',
      group: t('palette.group.tabs'),
      label: t('cmd.newTab'),
      shortcut: 'Ctrl+T',
      icon: <Plus size={14} />,
      action: a.newTab,
    },
    {
      id: 'close-tab',
      group: t('palette.group.tabs'),
      label: t('cmd.closeTab'),
      shortcut: 'Ctrl+W',
      icon: <X size={14} />,
      action: a.closeTab,
    },
    {
      id: 'next-tab',
      group: t('palette.group.tabs'),
      label: t('cmd.nextTab'),
      shortcut: 'Ctrl+Tab',
      icon: <ChevronRight size={14} />,
      action: a.nextTab,
    },
    {
      id: 'prev-tab',
      group: t('palette.group.tabs'),
      label: t('cmd.prevTab'),
      shortcut: 'Ctrl+Shift+Tab',
      icon: <ChevronLeft size={14} />,
      action: a.prevTab,
    },
    {
      id: 'view',
      group: t('palette.group.view'),
      label: t('cmd.view'),
      shortcut: 'F3',
      icon: <Eye size={14} />,
      action: a.view,
    },
    {
      id: 'edit',
      group: t('palette.group.view'),
      label: t('cmd.edit'),
      shortcut: 'F4',
      icon: <Pencil size={14} />,
      action: a.edit,
    },
    {
      id: 'select-for-compare',
      group: t('palette.group.view'),
      label: t('cmd.selectForCompare'),
      icon: <FileDiff size={14} />,
      action: a.selectForCompare,
    },
    {
      id: 'compare-for-selected',
      group: t('palette.group.view'),
      label: t('cmd.compareForSelected'),
      icon: <FileDiff size={14} />,
      action: a.compareForSelected,
    },
    {
      id: 'sync-dirs',
      group: t('palette.group.files'),
      label: t('cmd.syncDirs'),
      icon: <RefreshCw size={14} />,
      action: a.syncDirs,
    },
    {
      id: 'compare-dirs',
      group: t('palette.group.files'),
      label: t('cmd.compareDirs'),
      icon: <FileDiff size={14} />,
      action: a.toggleDirCompare,
    },
    {
      id: 'copy',
      group: t('palette.group.files'),
      label: t('cmd.copy'),
      shortcut: 'F5',
      icon: <Copy size={14} />,
      action: a.copy,
    },
    {
      id: 'move',
      group: t('palette.group.files'),
      label: t('cmd.move'),
      shortcut: 'F6',
      icon: <Scissors size={14} />,
      action: a.move,
    },
    {
      id: 'archive',
      group: t('palette.group.files'),
      label: t('cmd.archive'),
      shortcut: 'Alt+F5',
      icon: <FileArchive size={14} />,
      action: a.archive,
    },
    {
      id: 'extract-all',
      group: t('palette.group.files'),
      label: t('cmd.extractAll'),
      shortcut: 'Alt+F9',
      icon: <PackageOpen size={14} />,
      action: a.extractAll,
    },
    {
      id: 'extract-here',
      group: t('palette.group.files'),
      label: t('cmd.extractHere'),
      icon: <PackageOpen size={14} />,
      action: a.extractHere,
    },
    {
      id: 'new-folder',
      group: t('palette.group.files'),
      label: t('cmd.newFolder'),
      shortcut: 'F7',
      icon: <FolderPlus size={14} />,
      action: a.newFolder,
    },
    {
      id: 'new-file',
      group: t('palette.group.files'),
      label: t('cmd.newFile'),
      shortcut: 'Shift+F4',
      icon: <FilePlus size={14} />,
      action: a.newFile,
    },
    {
      id: 'rename',
      group: t('palette.group.files'),
      label: t('cmd.rename'),
      shortcut: 'Shift+F6',
      icon: <Pencil size={14} />,
      action: a.rename,
    },
    {
      id: 'bulk-rename',
      group: t('palette.group.files'),
      label: t('cmd.bulkRename'),
      icon: <Pencil size={14} />,
      action: a.bulkRename,
    },
    {
      id: 'delete',
      group: t('palette.group.files'),
      label: t('cmd.delete'),
      shortcut: 'F8 / Del',
      icon: <Trash2 size={14} />,
      action: a.del,
    },
    {
      id: 'copy-path',
      group: t('palette.group.files'),
      label: t('cmd.copyPath'),
      shortcut: 'Ctrl+Shift+C',
      icon: <ClipboardCopy size={14} />,
      action: a.copyPath,
    },
    {
      id: 'copy-name',
      group: t('palette.group.files'),
      label: t('cmd.copyName'),
      icon: <ClipboardCopy size={14} />,
      action: a.copyName,
    },
    {
      id: 'calc-size',
      group: t('palette.group.files'),
      label: t('cmd.calcSize'),
      shortcut: 'Ctrl+L',
      icon: <Info size={14} />,
      action: a.calcSize,
    },
    {
      id: 'toggle-hidden',
      group: t('palette.group.view'),
      label: t('cmd.toggleHidden'),
      shortcut: 'Ctrl+H',
      icon: <Eye size={14} />,
      action: a.toggleHidden,
    },
    {
      id: 'toggle-highlight-new',
      group: t('palette.group.view'),
      label: t('cmd.toggleHighlightNew'),
      icon: <Star size={14} />,
      action: a.toggleHighlightNew,
    },
    {
      id: 'set-new-item-hours',
      group: t('palette.group.view'),
      label: t('cmd.setNewItemHours'),
      icon: <Clock size={14} />,
      action: a.setNewItemHours,
    },
    {
      id: 'properties',
      group: t('palette.group.view'),
      label: t('cmd.properties'),
      shortcut: 'Alt+Enter',
      icon: <Info size={14} />,
      action: a.properties,
    },
    {
      id: 'context-menu',
      group: t('palette.group.view'),
      label: t('cmd.contextMenu'),
      shortcut: 'Shift+F10',
      icon: <Menu size={14} />,
      action: a.contextMenu,
    },
    {
      id: 'toggle-terminal',
      group: t('palette.group.view'),
      label: t('cmd.toggleTerminal'),
      shortcut: 'Ctrl+`',
      icon: <TerminalIcon size={14} />,
      hint: terminalOpen ? t('palette.current') : undefined,
      action: a.toggleTerminal,
    },
    {
      id: 'terminal-here',
      group: t('palette.group.view'),
      label: t('cmd.terminalHere'),
      icon: <TerminalIcon size={14} />,
      action: a.terminalHere,
    },
    {
      id: 'select-all',
      group: t('palette.group.files'),
      label: t('cmd.selectAll'),
      shortcut: 'Ctrl+A',
      icon: <Check size={14} />,
      action: a.selectAll,
    },
    {
      id: 'clear-selection',
      group: t('palette.group.files'),
      label: t('cmd.clearSelection'),
      shortcut: 'Esc',
      icon: <X size={14} />,
      action: a.clearSelection,
    },
    {
      id: 'sort-name',
      group: t('palette.group.files'),
      label: t('cmd.sortName'),
      icon: <ArrowUpDown size={14} />,
      action: () => a.sort('name'),
    },
    {
      id: 'sort-ext',
      group: t('palette.group.files'),
      label: t('cmd.sortExt'),
      icon: <ArrowUpDown size={14} />,
      action: () => a.sort('ext'),
    },
    {
      id: 'sort-size',
      group: t('palette.group.files'),
      label: t('cmd.sortSize'),
      icon: <ArrowUpDown size={14} />,
      action: () => a.sort('size'),
    },
    {
      id: 'sort-date',
      group: t('palette.group.files'),
      label: t('cmd.sortDate'),
      icon: <ArrowUpDown size={14} />,
      action: () => a.sort('date'),
    },
    {
      id: 'show-bookmarks',
      group: t('palette.group.bookmarks'),
      label: t('cmd.showBookmarks'),
      shortcut: 'Ctrl+D',
      icon: <BookmarkIcon size={14} />,
      action: a.showBookmarks,
    },
    {
      id: 'add-bookmark',
      group: t('palette.group.bookmarks'),
      label: t('cmd.addBookmark'),
      shortcut: 'Ctrl+Shift+D',
      icon: <Star size={14} />,
      action: a.addBookmark,
    },
    {
      id: 'network-locations',
      group: t('palette.group.bookmarks'),
      label: t('cmd.networkLocations'),
      icon: <GlobeIcon size={14} />,
      action: a.showNetwork,
    },
    {
      id: 'lang-ru',
      group: t('palette.group.lang'),
      label: t('cmd.langRu'),
      hint: lang === 'ru' ? t('palette.current') : undefined,
      icon: <Languages size={14} />,
      action: () => a.setLang('ru'),
    },
    {
      id: 'lang-en',
      group: t('palette.group.lang'),
      label: t('cmd.langEn'),
      hint: lang === 'en' ? t('palette.current') : undefined,
      icon: <Languages size={14} />,
      action: () => a.setLang('en'),
    },
    ...THEMES.map(
      (opt): PaletteCommand => ({
        id: `theme-${opt.id}`,
        group: t('palette.group.theme'),
        label: t(opt.labelKey),
        hint: theme === opt.id ? t('palette.current') : undefined,
        icon: <PaletteIcon size={14} />,
        action: () => a.setTheme(opt.id),
      }),
    ),
  ];
}
