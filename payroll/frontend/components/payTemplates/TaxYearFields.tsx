'use client';

import { MONTH_NAMES, TaxYear } from '@/lib/payTemplates';
import { fieldClass } from './draft';

type TaxYearFieldsProps = { value: TaxYear; onChange: (value: TaxYear) => void; disabled?: boolean };

/** The day and month a country's tax year starts: 1 January, 6 April, 1 July. */
export default function TaxYearFields({ value, onChange, disabled }: TaxYearFieldsProps) {
  const day = value.startDay || 1;
  const set = (startMonth: number, startDay: number) => onChange(startDay === 1 ? { startMonth } : { startMonth, startDay });
  return (
    <fieldset disabled={disabled} className="text-sm text-zinc-300">
      <legend>Tax year starts on</legend>
      <div className="mt-1 flex gap-2">
        <select aria-label="Tax year start day" value={day} onChange={(event) => set(value.startMonth, Number(event.target.value))} className={`${fieldClass} min-h-11 max-w-20 shrink-0`}>
          {Array.from({ length: 28 }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1}</option>)}
        </select>
        <select aria-label="Tax year start month" value={value.startMonth} onChange={(event) => set(Number(event.target.value), day)} className={`${fieldClass} min-h-11 min-w-0`}>
          {MONTH_NAMES.map((month, index) => <option key={month} value={index + 1}>{month}</option>)}
        </select>
      </div>
    </fieldset>
  );
}
