import { Command as CommandIcon } from 'lucide-react';
import { useI18n } from '../i18n';

// The bottom shortcut strip. Purely presentational; App supplies the command
// palette opener.

interface HotkeyBarProps {
  onOpenCommands: () => void;
}

export default function HotkeyBar({ onOpenCommands }: HotkeyBarProps) {
  const { t } = useI18n();
  return (
    <footer className="hotkey-bar">
      <span>
        <kbd>F3</kbd> {t('hotkey.view')}
      </span>
      <span>
        <kbd>F4</kbd> {t('hotkey.edit')}
      </span>
      <span>
        <kbd>F5</kbd> {t('hotkey.copy')}
      </span>
      <span>
        <kbd>F6</kbd> {t('hotkey.move')}
      </span>
      <span>
        <kbd>F7</kbd> {t('hotkey.mkdir')}
      </span>
      <span>
        <kbd>F8</kbd> <kbd>Del</kbd> {t('hotkey.delete')}
      </span>
      <span>
        <kbd>Alt+F9</kbd> {t('hotkey.extract')}
      </span>
      <span>
        <kbd>Shift+F10</kbd> {t('hotkey.contextMenu')}
      </span>
      <span>
        <kbd>Ctrl+D</kbd> {t('hotkey.bookmarks')}
      </span>
      <span>
        <kbd>Ctrl+T</kbd> {t('hotkey.tab')}
      </span>
      <span>
        <kbd>Ctrl+`</kbd> {t('hotkey.terminal')}
      </span>
      <span className="hotkey-spacer" />
      <span className="hotkey-note">{t('hotkey.note')}</span>
      <button className="cmdk-btn" onClick={onOpenCommands} title={t('app.commands')}>
        <CommandIcon size={12} />
        <span>{t('app.commands')}</span>
        <kbd>Ctrl+P</kbd>
      </button>
    </footer>
  );
}
