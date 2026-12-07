'use client';

// Manager/HR view of an employee's recent missed clock-outs (SS-1).
export type MissedClockOutItem = {
    entryId?: string;
    clockInAt: string;
    localDate?: string;
    timezone?: string;
    state?: 'open' | 'awaiting_end_time' | 'employee_reported' | 'corrected';
    endTime?: string | null;
    reportedAt?: string | null;
};

function formatInZone(value: string | null | undefined, timeZone: string | undefined, withDate = false) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const options: Intl.DateTimeFormatOptions = withDate
        ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }
        : { hour: '2-digit', minute: '2-digit' };
    try {
        return date.toLocaleString(undefined, { ...options, timeZone });
    } catch {
        return date.toLocaleString(undefined, options);
    }
}

export function describeMissedClockOut(item: MissedClockOutItem) {
    const day = item.localDate || formatInZone(item.clockInAt, item.timezone, true);
    switch (item.state) {
        case 'employee_reported': {
            const reported = item.reportedAt ? `, reported ${formatInZone(item.reportedAt, item.timezone, true)}` : '';
            return `Missed clock-out (${day}): employee-reported end ${formatInZone(item.endTime, item.timezone)}${reported}`;
        }
        case 'corrected':
            return `Missed clock-out (${day}): corrected`;
        case 'awaiting_end_time':
            return `Missed clock-out (${day}): awaiting end time, counts 0h`;
        case 'open':
        default:
            return `Missed clock-out (${day}): still open, counts 0h`;
    }
}

export default function MissedClockOutNotes({ items, className }: { items?: MissedClockOutItem[] | null; className?: string }) {
    if (!items?.length) return null;
    return (
        <ul className={className || 'space-y-0.5'} aria-label="Missed clock-outs">
            {items.map(item => (
                <li
                    key={`${item.entryId || item.clockInAt}-${item.state || 'open'}`}
                    className="text-[11px] text-amber-700 dark:text-amber-300"
                >
                    {describeMissedClockOut(item)}
                </li>
            ))}
        </ul>
    );
}
