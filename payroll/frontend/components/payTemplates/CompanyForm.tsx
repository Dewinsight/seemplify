'use client';

import { FormEvent, useEffect, useId, useRef, useState } from 'react';
import useSWR from 'swr';

import { BusyMark } from '@/components/BusyMark';
import { Company, FieldError, getCompanyOptions, saveCompany, toApiError } from '@/lib/payTemplates';
import { fieldClass } from './draft';

type CompanyFormProps = {
  /** Leave out to add a new company. */
  company?: Company;
  onSaved: (company: Company) => void;
  onCancel?: () => void;
};

/** Name, country and currency: all a company needs to have its own payroll. */
export default function CompanyForm({ company, onSaved, onCancel }: CompanyFormProps) {
  const id = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(company?.name || '');
  const [countryCode, setCountryCode] = useState(company?.countryCode || '');
  const [currency, setCurrency] = useState(company?.currency || '');
  const [errors, setErrors] = useState<FieldError[]>([]);
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const { data: options, error: optionsError } = useSWR('pay-templates:company-options', getCompanyOptions, { revalidateOnFocus: false });

  useEffect(() => { nameRef.current?.focus(); }, []);

  const errorOf = (field: string) => errors.find((error) => error.field === field)?.message;
  const described = (field: string) => (errorOf(field) ? `${id}-${field}-error` : undefined);
  const problem = (field: string) => (errorOf(field) ? <span id={`${id}-${field}-error`} className="mt-1 block text-xs text-red-300">{errorOf(field)}</span> : null);

  const chooseCountry = (code: string) => {
    setCountryCode(code);
    const known = options?.countries.find((country) => country.code === code)?.currency;
    setCurrency(known || (code === company?.countryCode ? company.currency : ''));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setErrors([]);
    setMessage('');
    try {
      onSaved(await saveCompany(company?.id || null, { name, currency, ...(company && !company.canChangeCountry ? {} : { countryCode }) }));
    } catch (error) {
      const failure = toApiError(error, 'The company could not be saved.');
      setErrors(failure.fieldErrors);
      setMessage(failure.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate aria-label={company ? `Edit ${company.name}` : 'Add a company'} className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-5">
      <h2 className="text-base font-semibold text-zinc-100">{company ? 'Edit company' : 'Add a company'}</h2>
      {message || optionsError ? <p role="alert" className="mt-3 rounded-lg border border-red-500/40 pt-tone-error bg-red-950/30 px-3 py-2 text-sm text-red-200">{message || 'The country list could not be loaded. Reload the page.'}</p> : null}
      <div className="mt-4 grid gap-4 md:grid-cols-3">
        <label className="text-sm text-zinc-300">
          Company name
          <input ref={nameRef} value={name} onChange={(event) => setName(event.target.value)} aria-invalid={Boolean(errorOf('name'))} aria-describedby={described('name')} className={`${fieldClass} mt-1 min-h-11`} />
          {problem('name') || <span className="mt-1 block text-xs text-zinc-400">As it should appear on payslips.</span>}
        </label>
        <label className="text-sm text-zinc-300">
          Country
          <select value={countryCode} onChange={(event) => chooseCountry(event.target.value)} disabled={!options || (company && !company.canChangeCountry)} aria-invalid={Boolean(errorOf('countryCode'))} aria-describedby={described('countryCode')} className={`${fieldClass} mt-1 min-h-11`}>
            <option value="">{options ? 'Choose a country' : 'Loading countries'}</option>
            {(options?.countries || []).map((country) => <option key={country.code} value={country.code}>{country.name}</option>)}
          </select>
          {problem('countryCode') || (company && !company.canChangeCountry ? <span className="mt-1 block text-xs text-zinc-400">Fixed, because this company has pay templates.</span> : null)}
        </label>
        <label className="text-sm text-zinc-300">
          Currency staff are paid in
          <select value={currency} onChange={(event) => setCurrency(event.target.value)} disabled={!options} aria-invalid={Boolean(errorOf('currency'))} aria-describedby={described('currency')} className={`${fieldClass} mt-1 min-h-11`}>
            <option value="">{options ? 'Choose a currency' : 'Loading currencies'}</option>
            {(options?.currencies || []).map((item) => <option key={item.code} value={item.code}>{item.name} ({item.code})</option>)}
          </select>
          {problem('currency')}
        </label>
      </div>
      <div className="mt-5 flex flex-wrap gap-3">
        <button type="submit" aria-disabled={saving} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-amber-500 px-4 text-sm font-semibold text-zinc-950 hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 aria-disabled:opacity-80">
          {saving ? <BusyMark className="h-4 w-4" aria-hidden="true" /> : null} {company ? 'Save company' : 'Add company'}
        </button>
        {onCancel ? <button type="button" onClick={onCancel} className="inline-flex min-h-11 items-center rounded-lg px-3 text-sm font-medium text-zinc-300 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">Cancel</button> : null}
      </div>
    </form>
  );
}
