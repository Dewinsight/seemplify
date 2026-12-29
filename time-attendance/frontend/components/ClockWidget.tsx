'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { CheckCircle2, Clock3, Coffee, Play, Square } from '@/components/SeemplifyIcons';
import { clockApi } from '@/lib/api';
import { getApiErrorMessage } from '@/lib/apiError';
import { BusyMark } from '@/components/BusyMark';

interface ClockStatus {
    isClockedIn: boolean;
    isOnBreak: boolean;
    lastEntry?: any;
    timeWorked?: { hours: number; minutes: number; seconds?: number };
    policy?: { requireNote?: boolean; locationEnabled?: boolean; locationRequired?: boolean; maximumLocationAccuracyMeters?: number };
    pendingMissedClockOut?: MissedClockOut | null;
    unresolvedMissedClockOuts?: MissedClockOut[];
    missedClockOutApproval?: {
        pending: { date: string; reviewer?: string } | null;
        pendingList?: { date: string; reviewer?: string }[];
        rejected?: { date: string; note: string; reviewedBy: string | null } | null;
        completed: { date: string; hours: number; approvedBy: string | null } | null;
    };
    _receivedAt?: number;
}

interface MissedClockOut {
    entryId: string;
    clockInAt: string;
    localDate?: string;
    timezone?: string;
    latestAllowed?: string;
}

// The end-time picker shows and accepts wall-clock time in the organisation's
// attendance timezone, not the browser's. The value is sent without a zone and
// the server reads it in that same timezone.
function toZonedInputValue(value: string | number | Date | undefined, timeZone: string) {
    if (value === undefined || value === null) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    try {
        const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
            timeZone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hourCycle: 'h23',
        }).formatToParts(date).map(part => [part.type, part.value]));
        return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
    } catch {
        return '';
    }
}

const DAY_FORMAT: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric' };
const formatDay = (date: string) => {
    const day = new Date(`${date}T12:00:00`);
    return Number.isNaN(day.getTime()) ? date : day.toLocaleDateString(undefined, DAY_FORMAT);
};
const formatHours = (hours: number) => `${Number(hours.toFixed(2))} ${hours === 1 ? 'hour' : 'hours'}`;
const describeMissedDay = (value: string | number | Date, timeZone: string) => {
    const day = new Date(value);
    if (Number.isNaN(day.getTime())) return 'an earlier day';
    try {
        return day.toLocaleDateString(undefined, { ...DAY_FORMAT, timeZone });
    } catch {
        // Unknown timezone name: fall back to the browser's.
        return day.toLocaleDateString(undefined, DAY_FORMAT);
    }
};

interface ClockWidgetProps {
    initialStatus?: ClockStatus;
    onStatusChange?: () => void;
}

const NOTE_REQUIRED_ERROR = 'Add a clock-in note before continuing.';

export default function ClockWidget({ initialStatus, onStatusChange }: ClockWidgetProps) {
    const noteId = useId();
    const noteHelpId = `${noteId}-help`;
    const [status, setStatus] = useState<ClockStatus>(initialStatus || {
        isClockedIn: false,
        isOnBreak: false,
        timeWorked: { hours: 0, minutes: 0 },
    });
    const [policyLoaded, setPolicyLoaded] = useState(Boolean(initialStatus?.policy));
    const [clockInNote, setClockInNote] = useState('');
    const [loading, setLoading] = useState(false);
    const [elapsedTime, setElapsedTime] = useState('00:00:00');
    const [message, setMessage] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [fixingMissed, setFixingMissed] = useState(false);
    const [missedReason, setMissedReason] = useState('');
    const missedEndId = useId();
    const missedErrorId = `${missedEndId}-error`;
    const missedEndRef = useRef<HTMLInputElement>(null);
    const fixButtonRef = useRef<HTMLButtonElement>(null);
    const fixOpened = useRef(false);
    const [missedEnd, setMissedEnd] = useState('');

    const refreshStatus = useCallback(async () => {
        try {
            const next = await clockApi.getStatus();
            setStatus({ ...next, _receivedAt: Date.now() });
            setPolicyLoaded(true);
        } catch (refreshError) {
            console.error('Failed to refresh status', refreshError);
        }
    }, []);

    useEffect(() => {
        refreshStatus();
        return clockApi.subscribe(refreshStatus);
    }, [refreshStatus]);

    useEffect(() => {
        let interval: NodeJS.Timeout | undefined;
        const update = () => {
            const baseSeconds = status.timeWorked?.seconds ?? (status.timeWorked?.minutes || 0) * 60;
            const liveSeconds = status.isClockedIn && !status.isOnBreak
                ? Math.max(0, Math.floor((Date.now() - (status._receivedAt || Date.now())) / 1000))
                : 0;
            const total = baseSeconds + liveSeconds;
            const hours = Math.floor(total / 3600);
            const minutes = Math.floor((total % 3600) / 60);
            const seconds = total % 60;
            setElapsedTime(`${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`);
        };
        update();
        if (status.isClockedIn && !status.isOnBreak) interval = setInterval(update, 1000);
        return () => { if (interval) clearInterval(interval); };
    }, [status]);

    const getLocation = () => new Promise<{ latitude: number; longitude: number; accuracy: number } | null>((resolve) => {
        if (!navigator.geolocation) return resolve(null);
        navigator.geolocation.getCurrentPosition(
            ({ coords }) => resolve({ latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy }),
            () => resolve(null),
            { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
        );
    });

    const run = async (label: string, action: (location: any) => Promise<any>, success: string) => {
        try {
            setLoading(true);
            setError(null);
            setMessage(label);
            // Location recording is independent from geofence enforcement.
            // A disabled geofence must not stop us from retaining the location
            // snapshot that employees and reviewers expect on the timesheet.
            const location = await getLocation();
            await action(location);
            await refreshStatus();
            setMessage(location ? success : `${success} Location was not available.`);
            onStatusChange?.();
            setTimeout(() => setMessage(null), 2400);
            return true;
        } catch (actionError: any) {
            setError(getApiErrorMessage(actionError, 'The clock could not be updated.'));
            setMessage(null);
            return false;
        } finally {
            setLoading(false);
        }
    };

    const noteRequired = Boolean(status.policy?.requireNote);
    const clockIn = async () => {
        const note = clockInNote.trim();
        if (noteRequired && !note) {
            setMessage(null);
            setError(NOTE_REQUIRED_ERROR);
            return;
        }

        const succeeded = await run(
            'Recording your location…',
            (location) => clockApi.clockIn(note || undefined, location),
            'You are clocked in.',
        );
        if (succeeded) setClockInNote('');
    };
    const clockOut = async () => {
        const succeeded = await run('Recording your location…', (location) => clockApi.clockOut(undefined, location), 'You are clocked out.');
        // The server refuses to close a session from an earlier day at "now";
        // the refreshed status then shows the end-time prompt instead.
        if (!succeeded) await refreshStatus();
    };

    // A session left open from an earlier day (still open, or already flagged
    // when the employee clocked in today) needs the time they actually left.
    const missedSession = status.pendingMissedClockOut || status.unresolvedMissedClockOuts?.[0] || null;
    const missedSessionIsOpen = Boolean(status.pendingMissedClockOut);
    const missedTimeZone = missedSession?.timezone || 'UTC';
    useEffect(() => {
        if (fixingMissed) {
            fixOpened.current = true;
            missedEndRef.current?.focus();
        } else if (fixOpened.current) {
            fixButtonRef.current?.focus();
        }
    }, [fixingMissed]);

    const reportMissedClockOut = async () => {
        if (!missedSession) return;
        if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(missedEnd)) {
            setMessage(null);
            setError('Enter the date and time you stopped working.');
            return;
        }
        if (missedReason.trim().length < 5) {
            setMessage(null);
            setError('Add a short reason for your manager.');
            return;
        }
        try {
            setLoading(true);
            setError(null);
            setMessage('Sending to your manager…');
            const result = await clockApi.reportMissedClockOut(missedSession.entryId, missedEnd, missedReason.trim());
            setMissedEnd('');
            setMissedReason('');
            setFixingMissed(false);
            await refreshStatus();
            setMessage(result?.message || 'Sent to your manager for approval.');
            onStatusChange?.();
            setTimeout(() => setMessage(null), 4000);
        } catch (actionError: any) {
            setError(getApiErrorMessage(actionError, 'The clock-out time could not be saved.'));
            setMessage(null);
        } finally {
            setLoading(false);
        }
    };
    const toggleBreak = async () => {
        try {
            setLoading(true);
            setError(null);
            setMessage(status.isOnBreak ? 'Ending break…' : 'Starting break…');
            if (status.isOnBreak) await clockApi.endBreak(); else await clockApi.startBreak();
            await refreshStatus();
            setMessage(status.isOnBreak ? 'Break ended.' : 'Break started.');
            onStatusChange?.();
            setTimeout(() => setMessage(null), 2400);
        } catch (actionError: any) {
            setError(getApiErrorMessage(actionError, 'The break status could not be updated.'));
        } finally {
            setLoading(false);
        }
    };

    const approval = status.missedClockOutApproval;
    const pendingFixes = (approval?.pendingList || (approval?.pending ? [approval.pending] : []))
        .filter((fix) => fix.date !== missedSession?.localDate);

    const statusLabel = status.isOnBreak ? 'On break' : status.isClockedIn ? 'Currently working' : 'Not clocked in';

    return (
        <div className="suite-panel flex min-h-[410px] flex-col p-6 sm:p-7">
            <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-2.5">
                    <span className="h-2.5 w-2.5 rounded-full" style={{ background: status.isOnBreak ? 'var(--suite-warning)' : status.isClockedIn ? 'var(--suite-positive)' : 'var(--suite-subtle)' }} />
                    <p className="text-sm font-semibold">{statusLabel}</p>
                </div>
                <p className="text-xs" style={{ color: 'var(--suite-muted)' }}>
                    {new Date().toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}
                </p>
            </div>

            <div className="flex flex-1 flex-col items-center justify-center py-10">
                <p className="font-mono text-[clamp(2.65rem,5vw,4.25rem)] font-semibold tracking-[-0.06em]" style={{ color: status.isClockedIn ? 'var(--suite-accent)' : 'var(--suite-ink)' }}>
                    {elapsedTime}
                </p>
                <p className="mt-2 text-sm" style={{ color: 'var(--suite-muted)' }}>Recorded today</p>
            </div>

            {!status.isClockedIn && noteRequired && (
                <div className="mb-4">
                    <div className="mb-2 flex items-baseline justify-between gap-3">
                        <label htmlFor={noteId} className="text-sm font-medium" style={{ color: 'var(--suite-ink)' }}>
                            Clock-in note
                        </label>
                        <span className="text-xs tabular-nums" style={{ color: 'var(--suite-subtle)' }}>
                            {clockInNote.length}/500
                        </span>
                    </div>
                    <textarea
                        id={noteId}
                        value={clockInNote}
                        onChange={(event) => {
                            setClockInNote(event.target.value);
                            if (error === NOTE_REQUIRED_ERROR) setError(null);
                        }}
                        maxLength={500}
                        rows={2}
                        required
                        disabled={loading}
                        aria-describedby={noteHelpId}
                        aria-invalid={error === NOTE_REQUIRED_ERROR}
                        placeholder="What are you working on today?"
                        className="block w-full resize-none rounded-lg border px-3 py-2.5 text-sm leading-5 outline-none transition-colors focus:ring-2 focus:ring-[var(--suite-accent)] disabled:cursor-wait disabled:opacity-60"
                        style={{
                            borderColor: error === NOTE_REQUIRED_ERROR ? 'var(--suite-danger)' : 'var(--suite-line-strong)',
                            background: 'var(--suite-surface-muted)',
                            color: 'var(--suite-ink)',
                        }}
                    />
                    <p id={noteHelpId} className="mt-1.5 text-xs" style={{ color: 'var(--suite-muted)' }}>
                        Required by your attendance policy.
                    </p>
                </div>
            )}

            {missedSession && (
                <div className="mb-4 rounded-lg border px-3 py-3 text-sm" style={{ borderColor: 'var(--suite-warning)', background: 'var(--suite-surface-muted)' }}>
                    <p className="font-medium" style={{ color: 'var(--suite-ink)' }}>
                        You didn&apos;t clock out on {describeMissedDay(missedSession.clockInAt, missedTimeZone)}.
                    </p>
                    <p className="mt-1 text-xs" style={{ color: 'var(--suite-muted)' }}>
                        {missedSessionIsOpen
                            ? 'Tell us when you actually stopped working. If you clock in for today instead, that day is marked as a missed clock-out.'
                            : 'That day is marked as a missed clock-out and counts no hours until you add the time you stopped working.'}
                    </p>
                    {status.missedClockOutApproval?.rejected && status.missedClockOutApproval.rejected.date === missedSession.localDate && (
                        <p role="alert" className="mt-2 text-xs" style={{ color: 'var(--suite-danger)' }}>
                            Your earlier fix was not approved{status.missedClockOutApproval.rejected.reviewedBy ? ` by ${status.missedClockOutApproval.rejected.reviewedBy}` : ''}{status.missedClockOutApproval.rejected.note ? `: ${status.missedClockOutApproval.rejected.note}` : '.'}
                        </p>
                    )}
                    {!fixingMissed ? (
                        <button ref={fixButtonRef} type="button" onClick={() => setFixingMissed(true)} className="suite-button-secondary mt-3 h-9 px-3 text-sm">Fix it</button>
                    ) : (<>
                    <label htmlFor={missedEndId} className="mt-3 block text-xs font-medium" style={{ color: 'var(--suite-ink)' }}>
                        Time you stopped working <span className="font-normal" style={{ color: 'var(--suite-muted)' }}>(times in {missedTimeZone})</span>
                    </label>
                    <div className="mt-1.5 flex gap-2">
                        <input
                            id={missedEndId}
                            ref={missedEndRef}
                            type="datetime-local"
                            aria-describedby={error ? missedErrorId : undefined}
                            aria-invalid={Boolean(error) && !missedEnd}
                            value={missedEnd}
                            min={toZonedInputValue(missedSession.clockInAt, missedTimeZone)}
                            max={toZonedInputValue(missedSession.latestAllowed || Date.now(), missedTimeZone)}
                            onChange={(event) => setMissedEnd(event.target.value)}
                            disabled={loading}
                            className="min-w-0 flex-1 rounded-lg border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-[var(--suite-accent)] disabled:opacity-60"
                            style={{ borderColor: 'var(--suite-line-strong)', background: 'var(--suite-surface)', color: 'var(--suite-ink)' }}
                        />
                    </div>
                    <label htmlFor={`${missedEndId}-reason`} className="mt-3 block text-xs font-medium" style={{ color: 'var(--suite-ink)' }}>
                        Reason for your manager
                    </label>
                    <textarea
                        id={`${missedEndId}-reason`}
                        aria-describedby={error ? missedErrorId : undefined}
                        aria-invalid={Boolean(error) && missedReason.trim().length < 5}
                        value={missedReason}
                        onChange={(event) => setMissedReason(event.target.value)}
                        rows={2}
                        maxLength={500}
                        disabled={loading}
                        placeholder="For example: I left at 5pm and forgot to clock out."
                        className="mt-1.5 block w-full resize-none rounded-lg border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-[var(--suite-accent)] disabled:opacity-60"
                        style={{ borderColor: 'var(--suite-line-strong)', background: 'var(--suite-surface)', color: 'var(--suite-ink)' }}
                    />
                    <div className="mt-3 flex justify-end gap-2">
                        <button type="button" onClick={() => setFixingMissed(false)} disabled={loading} className="suite-button-secondary h-10 px-4 disabled:opacity-50">Cancel</button>
                        <button onClick={reportMissedClockOut} disabled={loading || !missedEnd} className="suite-button h-10 px-4 disabled:opacity-50">
                            Send to manager
                        </button>
                    </div>
                    </>)}
                </div>
            )}
            {pendingFixes.length > 0 && (
                <ul role="status" className="mb-4 space-y-1.5 rounded-lg border px-3 py-2.5 text-sm" style={{ borderColor: 'var(--suite-line)', background: 'var(--suite-surface-muted)', color: 'var(--suite-muted)' }}>
                    {pendingFixes.map((fix) => (
                        <li key={fix.date} className="flex items-center gap-2">
                            <Clock3 className="h-4 w-4 shrink-0" />Your fix for {formatDay(fix.date)} is awaiting approval from {fix.reviewer || 'your manager'}
                        </li>
                    ))}
                </ul>
            )}
            {!missedSession && !status.missedClockOutApproval?.pending && status.missedClockOutApproval?.completed && (
                <div role="status" className="mb-4 flex items-center gap-2 rounded-lg border px-3 py-2.5 text-sm" style={{ borderColor: 'var(--suite-positive)', background: 'var(--suite-surface-muted)', color: 'var(--suite-ink)' }}>
                    <CheckCircle2 className="h-4 w-4 shrink-0" style={{ color: 'var(--suite-positive)' }} />Your attendance for {formatDay(status.missedClockOutApproval.completed.date)} is complete: {formatHours(status.missedClockOutApproval.completed.hours)}
                </div>
            )}

            {(message || error) && (
                <div id={missedErrorId} role={error ? 'alert' : 'status'} className="mb-4 rounded-lg border px-3 py-2.5 text-sm" style={{ borderColor: error ? 'var(--suite-danger)' : 'var(--suite-line)', color: error ? 'var(--suite-danger)' : 'var(--suite-muted)', background: 'var(--suite-surface-muted)' }}>
                    {loading && <BusyMark className="mr-2 inline h-4 w-4" />}{error || message}
                </div>
            )}

            {!status.isClockedIn ? (
                <button onClick={clockIn} disabled={loading || !policyLoaded} className="suite-button h-11 w-full disabled:cursor-wait disabled:opacity-50">
                    {loading || !policyLoaded ? <BusyMark className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                    {policyLoaded ? 'Clock in' : 'Checking policy'}
                </button>
            ) : (
                <div className="grid grid-cols-2 gap-3">
                    <button onClick={clockOut} disabled={loading} className="suite-button h-11 disabled:opacity-50">
                        <Square className="h-4 w-4" /> Clock out
                    </button>
                    <button onClick={toggleBreak} disabled={loading} className="suite-button-secondary h-11 disabled:opacity-50">
                        {status.isOnBreak ? <Play className="h-4 w-4" /> : <Coffee className="h-4 w-4" />}
                        {status.isOnBreak ? 'Resume' : 'Take break'}
                    </button>
                </div>
            )}
        </div>
    );
}
