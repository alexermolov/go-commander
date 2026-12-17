// DOM helpers for focusing panels and anchoring native menus to table rows.

import type { Side } from '../types';

// cursorRowClientPoint returns the physical-pixel client coordinates of the
// active row, used to anchor the native context menu when invoked by keyboard.
export function cursorRowClientPoint(side: Side, cursor: number): { x: number; y: number } {
  const dpr = window.devicePixelRatio || 1;
  const panelEl = document.querySelector(`.panel[data-side="${side}"]`);
  const rowEl = panelEl?.querySelector<HTMLElement>(`[data-row-index="${cursor}"]`);
  if (rowEl) {
    const r = rowEl.getBoundingClientRect();
    return {
      x: Math.round((r.left + 24) * dpr),
      y: Math.round((r.top + r.height / 2) * dpr),
    };
  }
  return { x: -1, y: -1 };
}

// focusPanelBody moves keyboard focus back onto a panel's table body.
export function focusPanelBody(side: Side): void {
  requestAnimationFrame(() => {
    document.querySelector<HTMLElement>(`.panel[data-side="${side}"] .panel-body`)?.focus();
  });
}
