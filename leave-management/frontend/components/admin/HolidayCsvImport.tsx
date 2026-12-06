'use client';

import { useId, useState } from 'react';
import axios from 'axios';
import { Button } from '@/components/ui/button';
import { leavePoliciesApi } from '@/lib/api';
import type { HolidayImportRow } from '@/types';

type Preview = { csv: string; rows: HolidayImportRow[] };

export default function HolidayCsvImport({ year, onSaved }: { year: number; onSaved: (count: number) => void }) {
  const inputId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState<'preview' | 'save' | null>(null);
  const [error, setError] = useState('');
  const invalidCount = preview?.rows.filter(row => row.errors.length > 0).length ?? 0;

  async function previewFile() {
    if (!file || busy) return;
    setError('');
    setPreview(null);
    if (file.size > 64 * 1024) {
      setError('Choose a CSV file up to 64 KB.');
      return;
    }

    setBusy('preview');
    try {
      const csv = await file.text();
      const { rows } = await leavePoliciesApi.previewHolidayImport(year, csv);
      setPreview({ csv, rows });
    } catch (requestError) {
      setError(axios.isAxiosError(requestError) && requestError.response?.data?.error
        || 'The CSV could not be previewed. Try again.');
    } finally {
      setBusy(null);
    }
  }

  async function saveFile() {
    if (!preview || invalidCount || busy) return;
    setError('');
    setBusy('save');
    try {
      const { added } = await leavePoliciesApi.importHolidays(year, preview.csv);
      onSaved(added.length);
    } catch (requestError) {
      const response = axios.isAxiosError(requestError) ? requestError.response : undefined;
      if (response?.status === 422 && Array.isArray(response.data?.rows)) {
        setPreview({ ...preview, rows: response.data.rows });
      } else if (response?.status === 409) {
        setPreview(null);
      }
      setError(response?.data?.error || 'The holidays could not be saved. Try again.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby={`${inputId}-title`} className="space-y-4 rounded-lg border border-border bg-card p-4">
      <h3 id={`${inputId}-title`} className="font-semibold">Import public holidays for {year}</h3>
      <p id={`${inputId}-help`} className="text-sm text-muted-foreground">
        Use the columns <strong>date</strong> and <strong>name</strong> in that order. Enter dates as YYYY-MM-DD.
        Imported dates apply to {year} only. You can edit a holiday afterward to make it repeat.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0">
          <label htmlFor={inputId} className="mb-1 block text-sm font-medium">Holiday CSV file</label>
          <input
            id={inputId}
            aria-describedby={`${inputId}-help`}
            type="file"
            accept=".csv,text/csv"
            disabled={busy !== null}
            onChange={event => {
              setFile(event.target.files?.[0] ?? null);
              setPreview(null);
              setError('');
            }}
            className="block w-full max-w-full rounded-md border border-input text-sm file:mr-3 file:border-0 file:bg-muted file:px-3 file:py-2 file:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
        <Button type="button" variant="outline" onClick={previewFile} disabled={!file || busy !== null}>
          {busy === 'preview' ? 'Previewing…' : 'Preview CSV'}
        </Button>
      </div>
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
      {preview && (
        <>
          <p role="status" className="text-sm">
            {invalidCount > 0
              ? `Correct ${invalidCount} ${invalidCount === 1 ? 'row' : 'rows'} in your file, then preview it again.`
              : `${preview.rows.length} ${preview.rows.length === 1 ? 'holiday is' : 'holidays are'} ready to save.`}
          </p>
          <div className="overflow-x-auto rounded-md border border-border" tabIndex={0} role="region" aria-label="CSV preview">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border bg-muted/40">
                <tr>
                  <th scope="col" className="px-3 py-2">Line</th>
                  <th scope="col" className="px-3 py-2">Date</th>
                  <th scope="col" className="px-3 py-2">Name</th>
                  <th scope="col" className="px-3 py-2">Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {preview.rows.map(row => (
                  <tr key={row.line}>
                    <td className="px-3 py-2">{row.line}</td>
                    <td className="px-3 py-2">{row.date || '—'}</td>
                    <td className="break-words px-3 py-2">{row.name || '—'}</td>
                    <td className={row.errors.length ? 'px-3 py-2 text-red-700 dark:text-red-300' : 'px-3 py-2'}>{row.errors.join('. ') || 'Ready'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Button type="button" onClick={saveFile} disabled={invalidCount > 0 || busy !== null}>
            {busy === 'save' ? 'Saving…' : 'Save holidays'}
          </Button>
        </>
      )}
    </section>
  );
}
