// Transient toast notifications live in their own store so any module can push a
// toast without subscribing App to the list. The exported `addToast` is a stable
// module-level function, which keeps every memoized callback and component that
// takes a toast handler from re-rendering just because toast state changed.

import { create } from 'zustand';

export interface ToastItem {
  id: number;
  text: string;
  kind: 'info' | 'error';
}

interface ToastsState {
  items: ToastItem[];
  push: (text: string, kind?: 'info' | 'error') => void;
}

let counter = 0;

export const useToastsStore = create<ToastsState>((set) => ({
  items: [],

  push: (text, kind = 'info') => {
    const id = ++counter;
    set((s) => ({ items: [...s.items, { id, text, kind }] }));
    setTimeout(() => {
      set((s) => ({ items: s.items.filter((t) => t.id !== id) }));
    }, kind === 'error' ? 6000 : 3000);
  },
}));

// addToast has a stable identity for the lifetime of the app, so it can be a
// dependency of memoized callbacks without invalidating them.
export const addToast = (text: string, kind?: 'info' | 'error'): void =>
  useToastsStore.getState().push(text, kind);
