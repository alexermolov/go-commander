// Modal dialog state as a global Zustand store. Any callback (file actions,
// drag-and-drop, the command palette) can open or close a dialog without the
// setDialog setter being threaded through each hook. Archive password prompts
// (7z/rar) arrive from the backend while a read operation is blocked and are
// answered through a modal rendered above everything else.

import { create } from 'zustand';
import { api, isWails, onPasswordRequest } from '../api';
import type { Dialog } from '../components/DialogHost';
import type { PasswordPromptEvent } from '../types';

// A dialog can be set from a value or from the current one (functional update).
type DialogInput = Dialog | null | ((cur: Dialog | null) => Dialog | null);

interface DialogsState {
  dialog: Dialog | null;
  passwordPrompt: PasswordPromptEvent | null;
  setDialog: (next: DialogInput) => void;
  closeDialog: () => void;
  submitPassword: (password: string) => void;
  cancelPassword: () => void;
}

export const useDialogsStore = create<DialogsState>((set) => ({
  dialog: null,
  passwordPrompt: null,

  setDialog: (next) =>
    set((s) => ({
      dialog:
        typeof next === 'function'
          ? (next as (cur: Dialog | null) => Dialog | null)(s.dialog)
          : next,
    })),

  closeDialog: () => set({ dialog: null }),

  submitPassword: (password) =>
    set((s) => {
      if (s.passwordPrompt) {
        void api.resolvePassword(s.passwordPrompt.id, password);
      }
      return { passwordPrompt: null };
    }),

  cancelPassword: () =>
    set((s) => {
      if (s.passwordPrompt) {
        void api.resolvePassword(s.passwordPrompt.id, '');
      }
      return { passwordPrompt: null };
    }),
}));

let started = false;

// Installs the archive password-prompt subscription exactly once.
export function initDialogsStore(): void {
  if (started) {
    return;
  }
  started = true;
  if (!isWails()) {
    return;
  }
  onPasswordRequest((e) => useDialogsStore.setState({ passwordPrompt: e }));
}
