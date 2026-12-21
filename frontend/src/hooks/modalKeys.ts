// Shared keyboard handling for modal dialogs. Every dialog uses this so the
// same keys work everywhere: Escape closes (unless a guard blocks it), Tab and
// the arrow keys move focus between controls, including checkboxes, while
// staying inside the dialog. Text fields keep the horizontal arrows for the
// caret, while the vertical arrows still jump to the next/previous control.

import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** True for controls where Left/Right should move a caret or value instead of focus. */
function isTextEntry(el: HTMLElement | null): boolean {
  if (!el) {
    return false;
  }
  if (el.isContentEditable || el.tagName === 'TEXTAREA') {
    return true;
  }
  if (el.tagName === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return (
      type !== 'checkbox' && type !== 'radio' && type !== 'button' && type !== 'submit' && type !== 'reset'
    );
  }
  return el.tagName === 'SELECT';
}

export interface ModalKeyOptions {
  /** Called on Escape; omit to ignore Escape. */
  onClose?: () => void;
  /** When false, Escape is swallowed without closing (e.g. while an op runs). */
  canClose?: boolean;
  /** Set to false to disable arrow-key focus movement (defaults to true). */
  arrowNav?: boolean;
}

/**
 * Handles Escape and arrow-key focus navigation for a modal. Attach it to the
 * modal container via `onKeyDown` and pass the container element as `modal`.
 */
export function handleModalKeyDown(
  e: ReactKeyboardEvent,
  modal: HTMLElement | null,
  { onClose, canClose = true, arrowNav = true }: ModalKeyOptions = {},
): void {
  if (e.key === 'Escape') {
    if (onClose && canClose) {
      e.stopPropagation();
      e.preventDefault();
      onClose();
    }
    return;
  }
  if (!modal) {
    return;
  }
  if (e.key === 'Tab') {
    // Keep keyboard focus cycling inside the dialog instead of escaping to the
    // panel behind it.
    const list = Array.from(modal.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
    if (list.length === 0) {
      return;
    }
    const current = document.activeElement as HTMLElement | null;
    const idx = current ? list.indexOf(current) : -1;
    const next =
      idx >= 0
        ? (idx + (e.shiftKey ? -1 : 1) + list.length) % list.length
        : e.shiftKey
          ? list.length - 1
          : 0;
    e.preventDefault();
    e.stopPropagation();
    list[next]?.focus();
    return;
  }
  if (!arrowNav) {
    return;
  }
  const forward = e.key === 'ArrowDown' || e.key === 'ArrowRight';
  const backward = e.key === 'ArrowUp' || e.key === 'ArrowLeft';
  if (!forward && !backward) {
    return;
  }
  const target = e.target as HTMLElement | null;
  // Inside text fields the horizontal arrows belong to the caret; the vertical
  // arrows are still free to move focus out to the neighbouring control.
  if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && isTextEntry(target)) {
    return;
  }

  const list = Array.from(modal.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  if (list.length === 0) {
    return;
  }
  const idx = target ? list.indexOf(target) : -1;
  const next =
    idx >= 0
      ? (idx + (forward ? 1 : -1) + list.length) % list.length
      : forward
        ? 0
        : list.length - 1;
  e.preventDefault();
  e.stopPropagation();
  list[next]?.focus();
}
