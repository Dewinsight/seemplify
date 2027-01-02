'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { ArrowLeft, Building2, Pencil, Plus } from '@/components/SeemplifyIcons';

import { BusyMark } from '@/components/BusyMark';
import CompanyForm from '@/components/payTemplates/CompanyForm';
import { Company, countryName, listCompanies, saveCompany, toApiError } from '@/lib/payTemplates';

const smallButton = 'inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-zinc-700 px-3 text-xs font-medium text-zinc-200 hover:border-zinc-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 aria-disabled:opacity-60';

/** The companies this organisation pays staff from, each in its own country. */
export default function CompaniesPage() {
  const { data: companies, error, isLoading, mutate } = useSWR('pay-templates:companies', listCompanies);
  const [editing, setEditing] = useState<Company | 'new' | null>(null);
  const [notice, setNotice] = useState('');
  const [problem, setProblem] = useState('');
  const [busyId, setBusyId] = useState('');
  const headingRef = useRef<HTMLHeadingElement>(null);

  const open = (target: Company | 'new') => { setNotice(''); setProblem(''); setEditing(target); };
  const saved = async (company: Company) => {
    const added = editing === 'new';
    setEditing(null);
    setNotice(added ? `“${company.name}” is added. Next, give it a pay template.` : `“${company.name}” is saved.`);
    await mutate();
    headingRef.current?.focus();
  };
  const setStatus = async (company: Company, status: 'active' | 'inactive') => {
    if (busyId) return;
    setBusyId(company.id);
    setNotice('');
    setProblem('');
    try {
      await saveCompany(company.id, { status });
      setNotice(`“${company.name}” is ${status === 'active' ? 'active again' : 'turned off. Its past payslips are kept'}.`);
      await mutate();
    } catch (statusError) {
      setProblem(toApiError(statusError, 'The company could not be changed.').message);
    } finally {
      setBusyId('');
    }
  };

  return (
    <main className="min-h-screen bg-zinc-950 px-6 py-8 text-zinc-200">
      <div className="mx-auto max-w-6xl">
        <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <Link href="/dashboard" className="mb-2 inline-flex min-h-11 items-center gap-2 text-sm text-zinc-400 hover:text-amber-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400">
              <ArrowLeft className="h-4 w-4" aria-hidden="true" /> Dashboard
            </Link>
            <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-semibold text-zinc-100 focus:outline-none">Companies</h1>
            <p className="mt-1 max-w-3xl text-sm text-zinc-400">Add each company you pay staff from, in any country. Each one has its own currency, tax rules and staff, and its name goes on their payslips.</p>
          </div>
          {editing === null && companies?.length ? (
            <button type="button" onClick={() => open('new')} className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-lg bg-amber-500 px-4 text-sm font-semibold text-zinc-950 hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300">
              <Plus className="h-4 w-4" aria-hidden="true" /> Add company
            </button>
          ) : null}
        </div>

        {problem || error ? <div role="alert" className="mb-5 rounded-lg border border-red-500/40 pt-tone-error bg-red-950/30 p-4 text-sm text-red-200">{problem || toApiError(error, 'Companies could not be loaded.').message}</div> : null}
        <div role="status" aria-live="polite" className={notice ? 'mb-5 rounded-lg border border-emerald-500/40 pt-tone-success bg-emerald-950/30 p-4 text-sm text-emerald-200' : 'sr-only'}>{notice}</div>

        {editing ? (
          <div className="mb-6">
            <CompanyForm key={editing === 'new' ? 'new' : editing.id} company={editing === 'new' ? undefined : editing} onSaved={(company) => void saved(company)} onCancel={() => { setEditing(null); headingRef.current?.focus(); }} />
          </div>
        ) : null}

        {isLoading ? (
          <div className="flex min-h-48 items-center justify-center" role="status"><BusyMark className="h-6 w-6 text-amber-400" aria-hidden="true" /><span className="sr-only">Loading companies</span></div>
        ) : companies?.length ? (
          <div className="relative overflow-x-auto rounded-xl border border-zinc-800">
            <table className="block w-full text-left text-sm lg:table">
              <caption className="sr-only">Companies</caption>
              <thead className="hidden bg-zinc-900 text-zinc-400 lg:table-header-group">
                <tr>
                  <th scope="col" className="px-4 py-3 font-medium">Company</th>
                  <th scope="col" className="px-4 py-3 font-medium">Country</th>
                  <th scope="col" className="px-4 py-3 font-medium">Currency</th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">Pay templates</th>
                  <th scope="col" className="px-4 py-3 text-right font-medium">Employees</th>
                  <th scope="col" className="px-4 py-3"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="block divide-y divide-zinc-800 lg:table-row-group">
                {companies.map((company) => (
                  <tr key={company.id} className="flex flex-wrap gap-x-4 gap-y-1 bg-zinc-950 p-4 lg:table-row">
                    <td className="w-full lg:table-cell lg:px-4 lg:py-4 lg:w-auto"><span className="font-medium text-zinc-100">{company.name}</span>{company.status === 'inactive' ? <span className="ml-2 text-xs text-zinc-400">Turned off</span> : null}</td>
                    <td className="lg:table-cell lg:px-4 lg:py-4">{countryName(company.countryCode)}</td>
                    <td className="lg:table-cell lg:px-4 lg:py-4">{company.currency}</td>
                    <td className="lg:table-cell lg:px-4 lg:py-4 lg:text-right lg:font-mono lg:tabular-nums">{company.templates}<span className="lg:hidden"> {company.templates === 1 ? 'pay template' : 'pay templates'}</span></td>
                    <td className="lg:table-cell lg:px-4 lg:py-4 lg:text-right lg:font-mono lg:tabular-nums">{company.employees}<span className="lg:hidden"> {company.employees === 1 ? 'employee' : 'employees'}</span></td>
                    <td className="w-full pt-2 lg:table-cell lg:px-4 lg:py-4 lg:w-auto">
                      <div className="flex flex-wrap gap-2 lg:justify-end">
                        {company.status === 'active' ? (
                          <>
                            <Link href={`/admin/settings/pay-templates/new?company=${company.id}`} aria-label={`New pay template for ${company.name}`} className={smallButton}><Plus className="h-3.5 w-3.5" aria-hidden="true" /> Pay template</Link>
                            <button type="button" onClick={() => open(company)} aria-label={`Edit ${company.name}`} className={smallButton}><Pencil className="h-3.5 w-3.5" aria-hidden="true" /> Edit</button>
                          </>
                        ) : null}
                        <button type="button" aria-disabled={busyId === company.id} onClick={() => void setStatus(company, company.status === 'active' ? 'inactive' : 'active')} aria-label={`Turn ${company.status === 'active' ? 'off' : 'on'} ${company.name}`} className={smallButton}>{company.status === 'active' ? 'Turn off' : 'Turn on'}</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : error || editing ? null : (
          <section className="rounded-xl border border-dashed border-zinc-700 bg-zinc-900/40 px-6 py-12 text-center">
            <Building2 className="mx-auto h-8 w-8 text-zinc-400" aria-hidden="true" />
            <h2 className="mt-3 text-base font-semibold text-zinc-100">No companies yet</h2>
            <p className="mx-auto mt-2 max-w-md text-sm text-zinc-400">Add the company your staff work for. If you have companies in other countries, add those too.</p>
            <button type="button" onClick={() => open('new')} className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-lg bg-amber-500 px-4 text-sm font-semibold text-zinc-950 hover:bg-amber-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300">
              <Plus className="h-4 w-4" aria-hidden="true" /> Add company
            </button>
          </section>
        )}
      </div>
    </main>
  );
}
