'use client';

import { ReactNode, useEffect, useId, useRef } from 'react';

type ConfirmDialogProps = {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel?: string;
  cancelLabel: string;
  tone?: 'danger' | 'neutral';
  busy?: boolean;
  /** Keeps the confirm button disabled, e.g. until a required checkbox is ticked. */
  confirmDisabled?: boolean;
  onConfirm?: () => void;
  onClose: () => void;
};

/**
 * Native <dialog> opened with showModal(): the browser traps focus, makes the
 * page behind it inert and closes on Escape. Focus returns to the opener.
 */
export default function ConfirmDialog({
  open, title, children, confirmLabel, cancelLabel, tone = 'danger', busy = false, confirmDisabled = false, onConfirm, onClose,
}: ConfirmDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const bodyId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      const opener = document.activeElement as HTMLElement | null;
      dialog.showModal();
      return () => {
        if (dialog.open) dialog.close();
        opener?.focus?.();
      };
    }
    return undefined;
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
      className="w-[min(32rem,calc(100vw-2rem))] rounded-xl border border-zinc-700 bg-zinc-900 p-0 text-zinc-200 shadow-2xl backdrop:bg-black/70"
    >
      {open ? (
        <div className="p-6">
          <h2 id={titleId} className="text-lg font-semibold text-zinc-100">{title}</h2>
          <div id={bodyId} className="mt-3 space-y-2 text-sm leading-6 text-zinc-300">{children}</div>
          <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <button
              type="button"
              autoFocus
              onClick={onClose}
              disabled={busy}
              className="inline-flex min-h-11 items-center justify-center rounded-lg border border-zinc-600 px-4 text-sm font-medium text-zinc-100 hover:border-zinc-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 disabled:opacity-60"
            >
              {cancelLabel}
            </button>
            {confirmLabel && onConfirm ? (
              <button
                type="button"
                onClick={onConfirm}
                disabled={busy || confirmDisabled}
                className={`inline-flex min-h-11 items-center justify-center rounded-lg px-4 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 disabled:opacity-60 ${tone === 'danger'
                  ? 'bg-red-500 text-zinc-950 hover:bg-red-400 focus-visible:ring-red-300'
                  : 'bg-amber-500 text-zinc-950 hover:bg-amber-400 focus-visible:ring-amber-300'}`}
              >
                {busy ? 'Working…' : confirmLabel}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </dialog>
  );
}
