'use client';

import { FormEvent, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import useSWR from 'swr';
import { AlertTriangle, ArrowLeft } from '@/components/SeemplifyIcons';

import { BusyMark } from '@/components/BusyMark';
import CompanyForm from '@/components/payTemplates/CompanyForm';
import { fieldClass } from '@/components/payTemplates/draft';
import TaxYearFields from '@/components/payTemplates/TaxYearFields';
import {
  clonePayTemplate, countryName, createPayTemplate, FREQUENCY_LABELS, listCompanies, listPayTemplates, PayFrequency, TaxYear, toApiError,
} from '@/lib/payTemplates';

const NO_COMPANY = 'none';
const ADD_COMPANY = 'add';

/** The questions a new pay template needs answered, then the editor opens. */
export default function NewPayTemplatePage() {
  const router = useRouter();
  const { data: companies, error: companiesError, mutate } = useSWR('pay-templates:companies', listCompanies);
  const { data: templates } = useSWR('pay-templates:active', () => listPayTemplates(false));
  const [chosenCompany, setChosenCompany] = useState('');
  const [name, setName] = useState('');
  const [start, setStart] = useState('');
  const [copyOf, setCopyOf] = useState('');
  const [payFrequency, setPayFrequency] = useState<PayFrequency>('monthly');
  const [taxYear, setTaxYear] = useState<TaxYear>({ startMonth: 1 });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const problemRef = useRef<HTMLDivElement>(null);

  // "Pay template" on the Companies page opens this for one company.
  useEffect(() => {
    const linked = new URLSearchParams(window.location.search).get('company');
    if (linked) setChosenCompany(linked);
  }, []);

  const active = (companies || []).filter((company) => company.status === 'active');
  const companyId = chosenCompany || active[0]?.id || NO_COMPANY;
  const company = active.find((item) => item.id === companyId) || null;
  const nigeria = !company || company.countryCode === 'NG';
  const starts = [
    ...(nigeria ? [
      { key: 'ng-standard', title: 'Nigeria, full-time staff', hint: 'PAYE, pension, NHF, NSITF and ITF are already set up. Check the rates before you use them.' },
      { key: 'ng-contract', title: 'Nigeria, contract staff', hint: 'With no PAYE, pension or NHF.' },
    ] : []),
    { key: 'simple', title: 'Any country', hint: 'Basic pay, allowance, bonus and an income tax line. You enter your country’s tax bands and contributions.' },
    ...(templates?.length ? [{ key: 'copy', title: 'Copy one of your templates', hint: 'Keeps its pay lines and tax rules. You can change them afterwards.' }] : []),
  ];
  const starter = starts.some((item) => item.key === start) ? start : starts[0].key;

  const fail = (message: string) => {
    setProblem(message);
    setBusy(false);
    requestAnimationFrame(() => problemRef.current?.focus());
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!name.trim()) { fail('Enter a name for this template.'); return; }
    const source = copyOf || templates?.[0]?.id || '';
    setBusy(true);
    setProblem('');
    try {
      const settings = { name: name.trim(), employerEntityId: company?.id || null, payFrequency, taxYear };
      const template = starter === 'copy' ? await clonePayTemplate(source, settings) : await createPayTemplate({ starter, ...settings });
      router.push(`/admin/settings/pay-templates/${template.id}`);
    } catch (error) {
      const failure = toApiError(error, 'The template could not be created.');
      fail(failure.fieldErrors[0]?.message || failure.message);
    }
  };

  return (
    <main className="min-h-screen bg-zinc-950 px-6 py-8 text-zinc-200">
      <div className="mx-auto max-w-3xl">
        <Link href="/admin/settings/pay-templates" className="mb-2 inline-flex min-h-11 items-center gap-2 text-sm text-zinc-400 hover:text-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Pay templates
        </Link>
        <h1 className="text-2xl font-semibold text-zinc-100">New pay template</h1>
        <p className="mt-1 text-sm text-zinc-400">Use one template for each group of staff who are paid the same way.</p>

        {problem || companiesError ? (
          <div ref={problemRef} tabIndex={-1} role="alert" className="mt-5 flex items-start gap-2 rounded-lg border border-red-500/40 pt-tone-error bg-red-950/30 px-4 py-3 text-sm text-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /> {problem || toApiError(companiesError, 'Companies could not be loaded.').message}
          </div>
        ) : null}

        {!companies && !companiesError ? (
          <div className="flex min-h-48 items-center justify-center" role="status"><BusyMark className="h-6 w-6 text-amber-400" aria-hidden="true" /><span className="sr-only">Loading</span></div>
        ) : companyId === ADD_COMPANY ? (
          <div className="mt-6">
            <CompanyForm onSaved={(added) => { void mutate(); setChosenCompany(added.id); }} onCancel={() => setChosenCompany('')} />
          </div>
        ) : (
          <form onSubmit={submit} noValidate className="mt-6 space-y-6">
            <section aria-label="Who it is for" className="grid gap-4 rounded-xl border border-zinc-800 bg-zinc-900/40 p-5 sm:grid-cols-2">
              <label className="text-sm text-zinc-300">
                Company
                <select value={companyId} onChange={(event) => setChosenCompany(event.target.value)} className={`${fieldClass} mt-1 min-h-11`}>
                  {active.map((item) => <option key={item.id} value={item.id}>{item.name} ({countryName(item.countryCode)})</option>)}
                  <option value={NO_COMPANY}>Not linked to a company</option>
                  <option value={ADD_COMPANY}>Add a company…</option>
                </select>
                <span className="mt-1 block text-xs text-zinc-400">{company ? `Paid in ${company.currency}.` : 'Payslips show your organisation’s name.'}</span>
              </label>
              <label className="text-sm text-zinc-300">
                Template name
                <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Full-time staff" className={`${fieldClass} mt-1 min-h-11`} />
              </label>
              <label className="text-sm text-zinc-300">
                How often people are paid
                <select value={payFrequency} onChange={(event) => setPayFrequency(event.target.value as PayFrequency)} className={`${fieldClass} mt-1 min-h-11`}>
                  {(Object.keys(FREQUENCY_LABELS) as PayFrequency[]).map((key) => <option key={key} value={key}>{FREQUENCY_LABELS[key]}</option>)}
                </select>
              </label>
              <TaxYearFields value={taxYear} onChange={setTaxYear} />
            </section>

            <fieldset className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-5">
              <legend className="sr-only">Start from</legend>
              <h2 aria-hidden="true" className="text-base font-semibold text-zinc-100">Start from</h2>
              <div className="mt-3 space-y-2">
                {starts.map((item) => (
                  <label key={item.key} className={`flex cursor-pointer gap-3 rounded-lg border px-3 py-2.5 ${starter === item.key ? 'border-amber-500/70 bg-amber-500/10' : 'border-zinc-700'}`}>
                    <input type="radio" name="starter" value={item.key} checked={starter === item.key} onChange={() => setStart(item.key)} className="mt-1 h-6 w-6 shrink-0 accent-amber-500" />
                    <span><span className="block text-sm font-medium text-zinc-100">{item.title}</span><span className="block text-xs text-zinc-400">{item.hint}</span></span>
                  </label>
                ))}
              </div>
              {starter === 'copy' ? (
                <label className="mt-4 block text-sm text-zinc-300">
                  Template to copy
                  <select value={copyOf || templates?.[0]?.id} onChange={(event) => setCopyOf(event.target.value)} className={`${fieldClass} mt-1 min-h-11`}>
                    {(templates || []).map((item) => <option key={item.id} value={item.id}>{item.name}{item.company ? ` (${item.company.name})` : ''}</option>)}
                  </select>
                </label>
              ) : null}
            </fieldset>

            <p className="text-sm text-zinc-400">Your organisation is responsible for the tax rules and rates it uses. If you are unsure, ask your tax adviser.</p>
            <button type="submit" aria-disabled={busy} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-amber-500 px-5 text-sm font-semibold text-zinc-950 hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 aria-disabled:cursor-progress aria-disabled:opacity-80">
              {busy ? <BusyMark className="h-4 w-4" aria-hidden="true" /> : null} Create template
            </button>
          </form>
        )}
      </div>
    </main>
  );
}
