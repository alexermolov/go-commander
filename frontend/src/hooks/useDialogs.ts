// useDialogs owns the modal dialog state and the archive password prompts.
// Password prompts (7z/rar) arrive from the backend while a read operation is
// blocked; they are answered through a modal rendered above everything else,
// without disturbing any dialog that is already open.

import { useCallback, useEffect, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { api, isWails, onPasswordRequest } from '../api';
import type { Dialog } from '../components/DialogHost';
import type { PasswordPromptEvent } from '../types';

export interface Dialogs {
  dialog: Dialog | null;
  setDialog: Dispatch<SetStateAction<Dialog | null>>;
  passwordPrompt: PasswordPromptEvent | null;
  submitPassword: (password: string) => void;
  cancelPassword: () => void;
}

export function useDialogs(): Dialogs {
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [passwordPrompt, setPasswordPrompt] =
    useState<PasswordPromptEvent | null>(null);

  useEffect(() => {
    if (!isWails()) {
      return;
    }
    return onPasswordRequest((e) => setPasswordPrompt(e));
  }, []);

  const submitPassword = useCallback((password: string) => {
    setPasswordPrompt((cur) => {
      if (cur) {
        void api.resolvePassword(cur.id, password);
      }
      return null;
    });
  }, []);

  const cancelPassword = useCallback(() => {
    setPasswordPrompt((cur) => {
      if (cur) {
        void api.resolvePassword(cur.id, '');
      }
      return null;
    });
  }, []);

  return { dialog, setDialog, passwordPrompt, submitPassword, cancelPassword };
}
