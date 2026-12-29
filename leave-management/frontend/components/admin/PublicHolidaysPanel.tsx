'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CalendarPlus, Pencil, Plus, Trash2, Upload } from '@/components/SeemplifyIcons';

import { Button } from '@/components/ui/button';
import HolidayCsvImport from './HolidayCsvImport';
import { leavePoliciesApi } from '@/lib/api';
import { cn } from '@/lib/utils';
import { HolidayPresetResult, PublicHoliday } from '@/types';

// Holidays are UTC calendar dates (YYYY-MM-DD). Every label below is formatted
// in UTC so a viewer's own timezone never shifts a holiday to another day.
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_NAME_LENGTH = 100;

// The shared primary and destructive colours fall just under 4.5:1 with
// white text (destructive in light mode, primary in dark mode). These
// overrides darken them for this panel only, without touching the tokens.
// The shared hover (primary at 90% opacity) also drops to 4.45:1 in light
// mode, so the hover here darkens the primary instead of fading it.
const PRIMARY_CONTRAST = 'hover:bg-[color:color-mix(in_srgb,hsl(var(--primary))_88%,black)] dark:bg-[hsl(239_84%_60%)] dark:hover:bg-[hsl(239_84%_55%)]';

// Dialogs must fit a short viewport (200% zoom, a phone held sideways): the
// panel never grows past the screen, the title and buttons stay put and only
// the middle scrolls.
const DIALOG_OVERLAY = 'fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4';
const DIALOG_PANEL = 'flex max-h-full w-full max-w-md flex-col rounded-lg border border-border bg-background shadow-xl outline-none';
const DIALOG_HEADER = 'shrink-0 px-5 pt-5 sm:px-6 sm:pt-6';
const DIALOG_BODY = 'min-h-0 flex-1 overflow-y-auto px-5 pb-1 sm:px-6';
// How long after the replace warning appears a pointer click on Replace is
// still treated as part of the click that submitted the form.
const REPLACE_ARMING_MS = 500;
const DIALOG_FOOTER = 'flex shrink-0 flex-wrap justify-end gap-2 border-t border-border px-5 py-3 sm:px-6 sm:py-4';
const DESTRUCTIVE_CONTRAST = 'bg-red-700 text-white hover:bg-red-800 dark:bg-destructive dark:hover:bg-destructive/90';

function utcDate(date: string) {
  return new Date(`${date}T00:00:00.000Z`);
}

function formatHolidayDate(date: string, options: Intl.DateTimeFormatOptions) {
  return utcDate(date).toLocaleDateString('en-GB', { ...options, timeZone: 'UTC' });
}

function isRealDate(date: string) {
  return DATE_ONLY.test(date) && utcDate(date).toISOString().slice(0, 10) === date;
}

// The server refuses a change with 409 POLICY_CHANGED when another admin
// changed the holidays between this request reading and saving them. Nothing
// was saved; the panel reloads the list so HR can check it and try again.
const POLICY_CHANGED_MESSAGE = 'Someone else changed the public holidays at the same time, so this wasn’t saved. We’ve reloaded the list. Check it, then try again.';

function apiError(error: unknown, fallback: string) {
  const response = (error as { response?: { status?: number; data?: { error?: string; code?: string; conflicts?: PublicHoliday[] } } })?.response;
  if (response?.status === 403) return { message: 'You need permission to manage leave policies to change public holidays.', code: 'PERMISSION_DENIED', conflicts: undefined };
  if (response?.data?.code === 'POLICY_CHANGED') return { message: POLICY_CHANGED_MESSAGE, code: 'POLICY_CHANGED', conflicts: undefined };
  return { message: response?.data?.error || fallback, code: response?.data?.code, conflicts: response?.data?.conflicts };
}

const longDate = (date: string) => formatHolidayDate(date, { day: 'numeric', month: 'long', year: 'numeric' });

function joinNames(names: string[]) {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

// Modal focus handling: focus the first field on open, keep Tab inside the
// dialog, close on Escape, and return focus to whatever opened it.
// returnFocusRef can name another target when the opener is going away.
// If focus ever ends up outside the dialog (the focused element was removed,
// or something outside was clicked), it is pulled back in.
function useModalFocus(onClose: () => void) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const initialFocusRef = useRef<HTMLElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const dialog = dialogRef.current;
    (initialFocusRef.current || dialog)?.focus();

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !dialog) return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'
      ));
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!dialog.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    function onFocusIn(event: FocusEvent) {
      if (dialog && !dialog.contains(event.target as Node)) dialog.focus();
    }

    // Removing or hiding the focused element moves focus to <body> without
    // a focusin event, so check again shortly after anything inside blurs.
    // So does an element that stops being focusable, such as the delete
    // dialog's scroll region once the window is tall enough. Focus then goes
    // to the dialog's first control (Keep holiday) rather than the dialog.
    let refocusFrame = 0;
    function onFocusOut() {
      cancelAnimationFrame(refocusFrame);
      refocusFrame = requestAnimationFrame(() => {
        if (!dialog || !dialog.isConnected || dialog.contains(document.activeElement)) return;
        const fallback = initialFocusRef.current;
        (fallback && fallback.isConnected ? fallback : dialog).focus();
      });
    }

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('focusin', onFocusIn);
    dialog?.addEventListener('focusout', onFocusOut);
    return () => {
      cancelAnimationFrame(refocusFrame);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', onFocusIn);
      dialog?.removeEventListener('focusout', onFocusOut);
      const target = returnFocusRef.current || opener;
      if (target && document.contains(target)) target.focus();
    };
  }, []);

  return { dialogRef, initialFocusRef, returnFocusRef };
}

// Whether an element's content is taller than the element, kept up to date as
// the window or the content changes size. A scrolling area with no focusable
// content inside must itself be focusable, or keyboard users can't scroll it.
// The element's content should sit in one wrapper child, which is watched so
// that content appearing later (an error message) is noticed too.
function useOverflowsVertically<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => setOverflows(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  }, []);
  return [ref, overflows] as const;
}

type FormErrors = { name?: string; date?: string; form?: string };

function HolidayFormDialog({
  holiday,
  year,
  onClose,
  onSaved,
  onPolicyChanged,
}: {
  holiday: PublicHoliday | null;
  year: number;
  onClose: () => void;
  onSaved: (message: string) => void;
  // Called after a 409 POLICY_CHANGED with the message to show.
  onPolicyChanged: (message: string) => void;
}) {
  const [name, setName] = useState(holiday?.name || '');
  const [date, setDate] = useState(holiday?.date || '');
  const [isRecurring, setIsRecurring] = useState(holiday?.isRecurring || false);
  const [errors, setErrors] = useState<FormErrors>({});
  const [saving, setSaving] = useState(false);
  // A ref as well as state, so a quick second click can't send twice.
  const savingRef = useRef(false);
  // One-off holidays a yearly holiday would replace, once the server asks.
  const [conflicts, setConflicts] = useState<PublicHoliday[] | null>(null);
  const replaceArmedAtRef = useRef(0);
  const { dialogRef, initialFocusRef } = useModalFocus(() => { if (!saving) onClose(); });
  const nameRef = useRef<HTMLInputElement | null>(null);
  const dateRef = useRef<HTMLInputElement | null>(null);
  const conflictRef = useRef<HTMLDivElement | null>(null);
  const ids = useId();
  const titleId = `${ids}-title`;
  const nameErrorId = `${ids}-name-error`;
  const dateErrorId = `${ids}-date-error`;
  const dateHintId = `${ids}-date-hint`;
  const repeatHintId = `${ids}-repeat-hint`;

  function validate(): FormErrors {
    const next: FormErrors = {};
    if (!name.trim()) next.name = 'Enter a holiday name.';
    else if (name.trim().length > MAX_NAME_LENGTH) next.name = `Keep the name to ${MAX_NAME_LENGTH} characters or fewer.`;
    if (!date) next.date = 'Enter a date.';
    else if (!isRealDate(date)) next.date = 'Enter a real date, for example 2027-03-26.';
    else if (isRecurring && date.slice(5) === '02-29') next.date = '29 February can’t repeat every year, because most years don’t have one. Turn off Repeat every year and add it for each leap year.';
    return next;
  }

  function clearConflicts() {
    if (conflicts) setConflicts(null);
  }

  function showConflicts() {
    const callout = conflictRef.current;
    if (!callout) return;
    // Start at the heading: on a short screen the callout can be taller than
    // the scroll area, and plain focus would show its end.
    callout.focus({ preventScroll: true });
    callout.scrollIntoView({ block: 'start' });
  }

  // Runs after React has put the callout on the page, every time it appears.
  useEffect(() => {
    if (!conflicts) return;
    replaceArmedAtRef.current = performance.now() + REPLACE_ARMING_MS;
    showConflicts();
  }, [conflicts]);

  // Replacing deletes HR's one-off holidays, so it must be a fresh, deliberate
  // action. Pointer clicks that belong to the submit gesture are ignored: a
  // second click of a double click (detail > 1), or any click in the first
  // moments after the warning appears. Keyboard activation (detail 0) is
  // always accepted, because focus has to be moved to the button first.
  function isSubmitGestureClick(event: React.MouseEvent<HTMLButtonElement>) {
    return event.detail > 1 || (event.detail > 0 && performance.now() < replaceArmedAtRef.current);
  }

  function confirmReplace(event: React.MouseEvent<HTMLButtonElement>) {
    if (isSubmitGestureClick(event)) return;
    void save(true);
  }

  // Enter in a field submits the form. While the replace warning shows there
  // is no submit button, and if a submit still arrives it only brings the
  // warning back into view: replacing takes the button.
  function onFormSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (savingRef.current) return;
    if (conflicts) { showConflicts(); return; }
    void save(false);
  }

  async function save(replaceOneOffs: boolean) {
    if (savingRef.current) return;
    const found = validate();
    setErrors(found);
    if (found.name) { nameRef.current?.focus(); return; }
    if (found.date) { dateRef.current?.focus(); setConflicts(null); return; }

    savingRef.current = true;
    setSaving(true);
    try {
      const payload = { name: name.trim(), date, isRecurring };
      // A yearly holiday is listed in the year being viewed. If HR kept its
      // day, send the date it was saved with, so a rename doesn't move it.
      const keepsYearlyDate = holiday?.isRecurring && isRecurring && date === holiday.date && holiday.storedDate;
      const result = holiday
        ? await leavePoliciesApi.updateHoliday(holiday.id, { ...payload, ...(keepsYearlyDate ? { date: holiday.storedDate } : {}), ...(replaceOneOffs ? { replaceOneOffs } : {}) })
        : await leavePoliciesApi.addHoliday(payload.date, payload.name, payload.isRecurring, { replaceOneOffs });
      const replacedCount = result.replaced?.length || 0;
      const replacedNote = replacedCount ? ` It replaces ${replacedCount} ${replacedCount === 1 ? 'holiday' : 'holidays'} that were set for one year only.` : '';
      savingRef.current = false;
      onSaved(`${payload.name} ${holiday ? 'saved' : 'added'}.${replacedNote}`);
    } catch (requestError) {
      savingRef.current = false;
      const { message, code, conflicts: found } = apiError(requestError, holiday ? 'We couldn’t save this holiday. Try again.' : 'We couldn’t add this holiday. Try again.');
      if (code === 'ONE_OFF_CONFLICT' && found?.length) {
        setErrors({});
        setConflicts(found);
        setSaving(false);
        return;
      }
      setConflicts(null);
      if (code === 'POLICY_CHANGED') {
        // An edit holds a copy of the holiday from before the reload. Saving it
        // again could undo the other admin's change, so the parent closes the
        // dialog and shows the message over the reloaded list. A new holiday
        // has no old copy, so Add stays open with the message.
        onPolicyChanged(message);
        if (holiday) return;
      }
      if (code === 'DUPLICATE_HOLIDAY' || code === 'LEAP_DAY_NOT_YEARLY') {
        setErrors({ date: `${message}. Choose another date, or edit that holiday instead.` });
        dateRef.current?.focus();
      } else {
        setErrors({ form: message });
      }
      setSaving(false);
    }
  }

  const dateInYear = date && date.slice(0, 4) !== String(year) && !isRecurring;

  // Rendered on <body> so no parent spacing or overflow can shift the overlay.
  return createPortal(
    <div className={DIALOG_OVERLAY}>
      <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId} className={DIALOG_PANEL}>
        <div className={DIALOG_HEADER}>
          <h3 id={titleId} className="text-lg font-semibold">{holiday ? 'Edit public holiday' : 'Add public holiday'}</h3>
        </div>
        {/* Always on the page, so screen readers notice when text arrives. */}
        <p className="sr-only" aria-live="assertive">
          {conflicts ? 'Not saved yet. This would replace holidays set for single years. Check the list, then choose Replace with yearly holiday or Go back.' : ''}
        </p>
        <form onSubmit={onFormSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
          <div className={DIALOG_BODY}>
            {holiday?.needsConfirmation && (
              <p className="mt-2 text-sm text-muted-foreground">This date is an estimate. Check it against the Federal Government’s announcement. Saving confirms it.</p>
            )}
            {errors.form && <p role="alert" className="mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">{errors.form}</p>}
            <div className="mt-4 space-y-4">
              <div>
                <label htmlFor={`${ids}-name`} className="text-sm font-medium">Name</label>
                <input
                  id={`${ids}-name`}
                  ref={(node) => { nameRef.current = node; initialFocusRef.current = node; }}
                  value={name}
                  maxLength={MAX_NAME_LENGTH}
                  onChange={(event) => { setName(event.target.value); if (errors.name) setErrors({ ...errors, name: undefined }); }}
                  aria-invalid={Boolean(errors.name)}
                  aria-describedby={errors.name ? nameErrorId : undefined}
                  autoComplete="off"
                  className={cn('mt-2 h-10 w-full rounded-md border bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2', errors.name ? 'border-red-600 dark:border-red-400' : 'border-input')}
                  placeholder="Democracy Day"
                />
                {errors.name && <p id={nameErrorId} className="mt-1 text-sm text-red-700 dark:text-red-300">{errors.name}</p>}
              </div>
              <div>
                <label htmlFor={`${ids}-date`} className="text-sm font-medium">Date</label>
                <input
                  id={`${ids}-date`}
                  ref={dateRef}
                  type="date"
                  value={date}
                  onChange={(event) => { setDate(event.target.value); clearConflicts(); if (errors.date) setErrors({ ...errors, date: undefined }); }}
                  aria-invalid={Boolean(errors.date)}
                  aria-describedby={[errors.date ? dateErrorId : '', dateInYear ? dateHintId : ''].filter(Boolean).join(' ') || undefined}
                  className={cn('mt-2 h-10 w-full rounded-md border bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2', errors.date ? 'border-red-600 dark:border-red-400' : 'border-input')}
                />
                {errors.date && <p id={dateErrorId} className="mt-1 text-sm text-red-700 dark:text-red-300">{errors.date}</p>}
                {dateInYear && !errors.date && <p id={dateHintId} className="mt-1 text-xs text-muted-foreground">This date is outside {year}, so it won’t show in the {year} list.</p>}
              </div>
              <div className="flex items-start gap-3 rounded-md border border-border p-3">
                <input
                  id={`${ids}-repeat`}
                  type="checkbox"
                  checked={isRecurring}
                  onChange={(event) => { setIsRecurring(event.target.checked); clearConflicts(); if (errors.date) setErrors({ ...errors, date: undefined }); }}
                  aria-describedby={repeatHintId}
                  className="mt-0.5 h-4 w-4 rounded border-input focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                />
                <div>
                  <label htmlFor={`${ids}-repeat`} className="text-sm font-medium">Repeat every year</label>
                  <p id={repeatHintId} className="mt-0.5 text-xs text-muted-foreground">For fixed dates such as Christmas Day. Leave it off for dates that move, such as Easter or Eid.</p>
                </div>
              </div>
            </div>
            {conflicts && (
              <div ref={conflictRef} tabIndex={-1} role="group" aria-labelledby={`${ids}-conflict-title`} aria-describedby={`${ids}-conflict-list ${ids}-conflict-body`} className="mt-5 min-w-0 rounded-md [overflow-wrap:anywhere] border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950 outline-none focus-visible:ring-2 focus-visible:ring-ring dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100">
                <p id={`${ids}-conflict-title`} className="font-medium">
                  {conflicts.length === 1 ? 'This day already has a holiday for one year only' : `This day already has ${conflicts.length} holidays for single years`}
                </p>
                <ul id={`${ids}-conflict-list`} className="mt-2 list-disc space-y-0.5 pl-5">
                  {conflicts.map((conflict) => <li key={conflict.id}>{conflict.name || 'Holiday'}, {longDate(conflict.date)}</li>)}
                </ul>
                <p id={`${ids}-conflict-body`} className="mt-2">
                  A holiday that repeats every year replaces {conflicts.length === 1 ? 'it, so that year stays a holiday' : 'them, so those years stay holidays'}.
                </p>
              </div>
            )}
          </div>
          <div className={cn(DIALOG_FOOTER, 'mt-4')}>
            {/* The same two buttons in every state (keyed, so React moves
                rather than remounts them), and aria-disabled rather than
                disabled while saving, so the focused button never disappears
                from under the keyboard. While the warning shows, Replace
                moves first, so on a one-row footer Go back sits where Add
                holiday was. On narrow screens the footer wraps and Replace
                can cover part of that spot; isSubmitGestureClick stops the
                rest of the submitting click or double click from using it. */}
            {(conflicts ? ['primary', 'secondary'] : ['secondary', 'primary']).map((slot) => slot === 'secondary' ? (
              <Button
                key="secondary"
                type="button"
                variant="outline"
                aria-disabled={saving}
                className={cn(saving && 'cursor-not-allowed opacity-50')}
                onClick={(event) => {
                  if (savingRef.current) return;
                  // The rest of the submitting click or double click
                  // shouldn't dismiss the warning.
                  if (conflicts) { if (!isSubmitGestureClick(event)) { setConflicts(null); dateRef.current?.focus(); } } else onClose();
                }}
              >
                {conflicts ? 'Go back' : 'Cancel'}
              </Button>
            ) : (
              <Button
                key="primary"
                type={conflicts ? 'button' : 'submit'}
                aria-disabled={saving}
                onClick={conflicts ? confirmReplace : undefined}
                className={cn(PRIMARY_CONTRAST, saving && 'cursor-not-allowed opacity-50')}
              >
                {saving ? 'Saving…' : conflicts ? 'Replace with yearly holiday' : holiday ? 'Save changes' : 'Add holiday'}
              </Button>
            ))}
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
}

function DeleteHolidayDialog({
  holiday,
  onClose,
  onDeleted,
  onPolicyChanged,
}: {
  holiday: PublicHoliday;
  onClose: () => void;
  onDeleted: (message: string) => void;
  onPolicyChanged: () => void;
}) {
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);
  const [error, setError] = useState('');
  const { dialogRef, initialFocusRef, returnFocusRef } = useModalFocus(() => { if (!deleting) onClose(); });
  const ids = useId();
  const [bodyRef, bodyScrolls] = useOverflowsVertically<HTMLDivElement>();
  const when = holiday.isRecurring
    ? `${formatHolidayDate(holiday.date, { day: 'numeric', month: 'long' })} every year`
    : formatHolidayDate(holiday.date, { day: 'numeric', month: 'long', year: 'numeric' });

  async function confirmDelete() {
    if (deletingRef.current) return;
    deletingRef.current = true;
    setDeleting(true);
    setError('');
    try {
      await leavePoliciesApi.deleteHoliday(holiday.id);
      // The row that opened this dialog is about to disappear.
      returnFocusRef.current = document.getElementById('public-holidays-title');
      onDeleted(`${holiday.name} deleted.`);
    } catch (requestError) {
      const { message, code } = apiError(requestError, 'We couldn’t delete this holiday. Try again.');
      if (code === 'POLICY_CHANGED') onPolicyChanged();
      setError(message);
      deletingRef.current = false;
      setDeleting(false);
    }
  }

  return createPortal(
    <div className={DIALOG_OVERLAY}>
      <div ref={dialogRef} tabIndex={-1} role="alertdialog" aria-modal="true" aria-labelledby={`${ids}-title`} aria-describedby={`${ids}-body`} className={DIALOG_PANEL}>
        {/* The title holds the holiday name, which can be long, so it scrolls
            with the body and the buttons below always stay on screen. When
            the body has to scroll it joins the Tab order (before Keep
            holiday) so the arrow and Page keys can scroll it. On short
            screens the title is smaller so there is less to scroll. */}
        <div
          ref={bodyRef}
          {...(bodyScrolls ? { tabIndex: 0, role: 'region', 'aria-labelledby': `${ids}-title` } : {})}
          className={cn(DIALOG_BODY, 'pt-5 sm:pt-6 [@media(max-height:480px)]:pt-4 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring')}
        >
          <div>
            <h3 id={`${ids}-title`} className="text-lg font-semibold [overflow-wrap:anywhere] [@media(max-height:480px)]:text-base">Delete {holiday.name}?</h3>
            <p id={`${ids}-body`} className="mt-2 text-sm text-muted-foreground">New leave requests will count {when} as a working day. Requests already made keep the days they were charged.</p>
            {error && <p role="alert" className="mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">{error}</p>}
          </div>
        </div>
        <div className={cn(DIALOG_FOOTER, 'mt-4')}>
          <Button ref={(node) => { initialFocusRef.current = node; }} type="button" variant="outline" onClick={() => { if (!deletingRef.current) onClose(); }} aria-disabled={deleting} className={cn(deleting && 'cursor-not-allowed opacity-50')}>Keep holiday</Button>
          <Button type="button" variant="destructive" onClick={confirmDelete} aria-disabled={deleting} className={cn(DESTRUCTIVE_CONTRAST, deleting && 'cursor-not-allowed opacity-50')}>{deleting ? 'Deleting…' : 'Delete holiday'}</Button>
        </div>
      </div>
    </div>,
    document.body
  );
}

// One summary per run. The headline answers "did anything change?"; each
// line after it covers one thing HR may need to act on.
function PresetSummary({ result, onDismiss }: { result: HolidayPresetResult; onDismiss: () => void }) {
  const { year, added, skipped, manualEntryRequired } = result;
  const thisYearOnly = result.addedThisYearOnly || [];
  const eidMissing = manualEntryRequired.length > 0;
  const headline = added.length > 0
    ? `Added ${added.length} Nigeria public ${added.length === 1 ? 'holiday' : 'holidays'} for ${year}.`
    : eidMissing
      ? `Nothing new to add for ${year}. Only the Eid dates are missing.`
      : `Nothing new to add. Nigeria’s public holidays for ${year} are already here.`;

  return (
    <div className="rounded-md border border-border bg-muted/30 px-4 py-3 text-sm">
      <div className="flex items-start justify-between gap-4">
        <p className="font-medium">{headline}</p>
        <Button type="button" size="sm" variant="ghost" onClick={onDismiss} className="-my-1 h-8">Dismiss</Button>
      </div>
      {added.length > 0 && <p className="mt-1 text-muted-foreground">{joinNames(added.map((holiday) => holiday.name))}.</p>}
      {thisYearOnly.length > 0 && (
        <p className="mt-2">
          {joinNames(thisYearOnly.map(({ holiday }) => holiday.name))} {thisYearOnly.length === 1 ? 'was' : 'were'} added for {year} only, because {thisYearOnly.length === 1 ? 'that day has' : 'those days have'} holidays set for single years ({joinNames(thisYearOnly.flatMap(({ conflicts }) => conflicts.map((conflict) => `${conflict.name || 'Holiday'}, ${longDate(conflict.date)}`)))}). To make one repeat every year, edit it and turn on <span className="font-medium">Repeat every year</span>.
        </p>
      )}
      {added.some((holiday) => holiday.needsConfirmation) && (
        <p className="mt-2">Eid dates are estimates until the Federal Government announces them. Check each one marked <span className="font-medium">Confirm date</span> and edit it if it changes.</p>
      )}
      {eidMissing && (
        <p className="mt-2">
          {added.length > 0 ? 'Still to add by hand: ' : 'Add by hand: '}{joinNames(manualEntryRequired)}. We don’t have their {year} dates, so add them with <span className="font-medium">Add holiday</span> once the Federal Government announces them.
        </p>
      )}
      {skipped.length > 0 && (
        <p className="mt-2 text-muted-foreground">
          Already on the list, so not added again: {joinNames(skipped.map((item) => item.existingHoliday.name && item.existingHoliday.name !== item.name ? `${item.name} (as ${item.existingHoliday.name})` : item.name))}.
        </p>
      )}
    </div>
  );
}

type DialogState = { kind: 'add' } | { kind: 'edit'; holiday: PublicHoliday } | { kind: 'delete'; holiday: PublicHoliday } | null;

export default function PublicHolidaysPanel({ onOpenHolidayCorrections }: { onOpenHolidayCorrections?: () => void }) {
  const currentYear = new Date().getUTCFullYear();
  const [year, setYear] = useState(currentYear);
  const [holidays, setHolidays] = useState<PublicHoliday[]>([]);
  const [loading, setLoading] = useState(true);
  // Two kinds of error. loadError comes from loading the list and is cleared by
  // every reload. actionError comes from an action such as the preset; it must
  // survive the reload that a 409 POLICY_CHANGED starts, or the message would be
  // gone before anyone saw it.
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [message, setMessage] = useState('');
  const [presetResult, setPresetResult] = useState<HolidayPresetResult | null>(null);
  const [applyingPreset, setApplyingPreset] = useState(false);
  // Blocks a second click before React re-renders, like savingRef and deletingRef.
  const applyingRef = useRef(false);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [showImport, setShowImport] = useState(false);
  const presetButtonRef = useRef<HTMLButtonElement>(null);
  const importButtonRef = useRef<HTMLButtonElement>(null);
  const yearOptions = [currentYear - 1, currentYear, currentYear + 1, currentYear + 2];

  useEffect(() => {
    let ignore = false;
    setLoading(true);
    setLoadError('');
    leavePoliciesApi.getHolidays(year)
      .then((response) => {
        if (ignore) return;
        setHolidays((response.holidays || []).map((holiday) => ({
          id: holiday.id || '',
          name: holiday.name || '',
          date: String(holiday.date).slice(0, 10),
          storedDate: holiday.storedDate,
          isRecurring: Boolean(holiday.isRecurring),
          needsConfirmation: Boolean(holiday.needsConfirmation),
        })));
      })
      .catch((requestError) => {
        if (!ignore) setLoadError(apiError(requestError, 'We couldn’t load public holidays. Refresh the page to try again.').message);
      })
      .finally(() => { if (!ignore) setLoading(false); });
    return () => { ignore = true; };
  }, [year, reloadKey]);

  function changeYear(next: number) {
    setYear(next);
    setActionError('');
    setMessage('');
    setPresetResult(null);
  }

  function reloadHolidays() {
    setReloadKey((key) => key + 1);
  }

  function finishDialog(nextMessage: string) {
    setDialog(null);
    setActionError('');
    setMessage(nextMessage);
    setPresetResult(null);
    setReloadKey((key) => key + 1);
  }

  const presetBusy = applyingPreset || loading;

  async function applyNigeriaPreset() {
    // aria-disabled, not disabled: a disabled button loses keyboard focus.
    if (presetBusy || applyingRef.current) return;
    applyingRef.current = true;
    setApplyingPreset(true);
    setActionError('');
    setMessage('');
    setPresetResult(null);
    try {
      const result = await leavePoliciesApi.applyNigeriaPreset(year);
      setPresetResult(result);
      setReloadKey((key) => key + 1);
    } catch (requestError) {
      const { message: failure, code } = apiError(requestError, 'We couldn’t add Nigeria’s public holidays. Try again.');
      if (code === 'POLICY_CHANGED') reloadHolidays();
      setActionError(failure);
    } finally {
      applyingRef.current = false;
      setApplyingPreset(false);
    }
  }

  const toConfirm = holidays.filter((holiday) => holiday.needsConfirmation).length;

  return (
    <section aria-labelledby="public-holidays-title" className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-2xl">
          <h2 id="public-holidays-title" tabIndex={-1} className="text-lg font-semibold outline-none">Public holidays</h2>
          <p className="mt-1 text-sm text-muted-foreground">Leave requests don’t use up days on these dates. Yearly holidays apply every year; other dates apply only to their own year.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button ref={presetButtonRef} type="button" variant="outline" onClick={applyNigeriaPreset} aria-disabled={presetBusy} className={cn(presetBusy && 'cursor-not-allowed opacity-50')}>
            <CalendarPlus className="h-4 w-4" aria-hidden="true" />
            {applyingPreset ? 'Adding holidays…' : `Add Nigeria public holidays for ${year}`}
          </Button>
          <Button ref={importButtonRef} type="button" variant="outline" onClick={() => setShowImport(value => !value)} aria-expanded={showImport}>
            <Upload className="h-4 w-4" aria-hidden="true" /> Import CSV
          </Button>
          <Button type="button" onClick={() => setDialog({ kind: 'add' })} className={PRIMARY_CONTRAST}><Plus className="h-4 w-4" aria-hidden="true" /> Add holiday</Button>
        </div>
      </div>

      <p className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
        {/* Approval recounts a pending request and lowers the charge if a holiday was added
            (findHolidayOvercharges in leaveRequests.js). Approved requests need a manual correction. */}
        Holiday changes apply to new leave requests. If you add a holiday, pending requests are corrected when approved.{' '}
        {onOpenHolidayCorrections
          ? <>For approved requests, give the days back in{' '}<a href="/admin?tab=holiday-corrections" onClick={(event) => { event.preventDefault(); onOpenHolidayCorrections(); }} className="font-medium underline underline-offset-2">Holiday corrections</a>.</>
          : 'For approved requests, someone who can manage leave can give the days back in Holiday corrections.'}
      </p>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm">
          <label htmlFor="public-holiday-year" className="text-muted-foreground">Year</label>
          <select id="public-holiday-year" value={year} onChange={(event) => changeYear(Number(event.target.value))} className="h-10 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
            {yearOptions.map((option) => <option key={option} value={option}>{option}</option>)}
          </select>
        </div>
        {!loading && !loadError && holidays.length > 0 && (
          <p className="text-sm text-muted-foreground">
            <span className="font-medium text-foreground">{holidays.length} {holidays.length === 1 ? 'holiday' : 'holidays'}</span> in {year}
            {toConfirm > 0 && <> · {toConfirm} {toConfirm === 1 ? 'date needs' : 'dates need'} confirming</>}
          </p>
        )}
      </div>

      {showImport && (
        <HolidayCsvImport key={year} year={year} onSaved={(count) => {
          setShowImport(false);
          finishDialog(`Imported ${count} ${count === 1 ? 'holiday' : 'holidays'} for ${year}.`);
          importButtonRef.current?.focus();
        }} />
      )}

      <div aria-live="polite" className="space-y-3">
        {message && <p className="rounded-md border border-border bg-muted/30 px-4 py-3 text-sm">{message}</p>}
        {presetResult && <PresetSummary result={presetResult} onDismiss={() => { setPresetResult(null); presetButtonRef.current?.focus(); }} />}
      </div>
      {([['load', loadError], ['action', actionError]] as const).filter(([, text]) => text).map(([kind, text]) => (
        <p key={kind} role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-300">{text}</p>
      ))}

      {/* relative: keeps the sr-only header inside this scroll box on narrow screens */}
      <div className="relative overflow-x-auto rounded-lg border border-border bg-card">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Public holidays in {year}</caption>
          <thead className="border-b border-border bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
            <tr>
              <th scope="col" className="px-4 py-3">Date</th>
              <th scope="col" className="px-4 py-3">Day</th>
              <th scope="col" className="px-4 py-3">Holiday</th>
              <th scope="col" className="px-4 py-3">Repeats</th>
              <th scope="col" className="px-4 py-3 text-right"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {holidays.map((holiday) => (
              <tr key={holiday.id || `${holiday.date}-${holiday.name}`}>
                <td className="px-4 py-3">
                  <time dateTime={holiday.date} className="flex items-center gap-3">
                    <span aria-hidden="true" className="flex h-11 w-11 flex-col items-center justify-center overflow-hidden rounded-md border border-border bg-background text-center leading-none">
                      <span className="w-full bg-muted py-0.5 text-[11px] font-semibold uppercase tracking-wide text-foreground/80">{formatHolidayDate(holiday.date, { month: 'short' })}</span>
                      <span className="flex-1 pt-1 text-base font-semibold tabular-nums">{formatHolidayDate(holiday.date, { day: 'numeric' })}</span>
                    </span>
                    <span className="whitespace-nowrap">{formatHolidayDate(holiday.date, { day: 'numeric', month: 'long', year: 'numeric' })}</span>
                  </time>
                </td>
                <td className="whitespace-nowrap px-4 py-3 text-muted-foreground">{formatHolidayDate(holiday.date, { weekday: 'long' })}</td>
                <td className="px-4 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{holiday.name || 'Holiday'}</span>
                    {holiday.needsConfirmation && (
                      <span className="inline-flex items-center rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                        Confirm date<span className="sr-only">: estimated until the government announces it</span>
                      </span>
                    )}
                  </div>
                </td>
                <td className="whitespace-nowrap px-4 py-3">{holiday.isRecurring ? 'Every year' : 'This year only'}</td>
                <td className="px-4 py-3">
                  <div className="flex justify-end gap-2">
                    <Button type="button" size="sm" variant="outline" onClick={() => setDialog({ kind: 'edit', holiday })} aria-label={`Edit ${holiday.name}`}>
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" /> Edit
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setDialog({ kind: 'delete', holiday })} aria-label={`Delete ${holiday.name}`}>
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> Delete
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
            {!loading && !loadError && holidays.length === 0 && (
              <tr><td colSpan={5} className="px-4 py-10 text-center text-muted-foreground">No public holidays for {year} yet. Add one, or add Nigeria’s public holidays to start.</td></tr>
            )}
            {loading && <tr><td colSpan={5} className="px-4 py-10 text-center text-muted-foreground">Loading public holidays…</td></tr>}
          </tbody>
        </table>
      </div>

      {(dialog?.kind === 'add' || dialog?.kind === 'edit') && (
        <HolidayFormDialog
          key={dialog.kind === 'edit' ? dialog.holiday.id : 'new'}
          holiday={dialog.kind === 'edit' ? dialog.holiday : null}
          year={year}
          onClose={() => setDialog(null)}
          onSaved={finishDialog}
          onPolicyChanged={(policyMessage) => {
            if (dialog.kind === 'edit') {
              setDialog(null);
              setMessage('');
              setActionError(policyMessage);
            }
            reloadHolidays();
          }}
        />
      )}
      {dialog?.kind === 'delete' && (
        <DeleteHolidayDialog holiday={dialog.holiday} onClose={() => setDialog(null)} onDeleted={finishDialog} onPolicyChanged={reloadHolidays} />
      )}
    </section>
  );
}
