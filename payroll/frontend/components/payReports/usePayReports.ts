'use client';

import { useRef, useState } from 'react';
import useSWR from 'swr';

import { toApiError } from '@/lib/payTemplates';
import {
  defaultFilters, downloadPayReport, getPayReport, getPayReportOptions, missingFilter, PayReport, PayReportFilters, PayReportKey, PayReportOptions,
} from '@/lib/payReports';
import { saveDownload } from '@/lib/payRuns';

/**
 * State of the pay template reports section: which report, its filters, the
 * report itself (SWR, keyed on the filters, so changing a filter re-reads it
 * and the last answer stays on screen meanwhile) and the CSV/XLSX download.
 */
export function usePayReports() {
  const [key, setKey] = useState<PayReportKey>('payments');
  const [filtersByReport, setFiltersByReport] = useState<Partial<Record<PayReportKey, PayReportFilters>>>({});
  const filters = filtersByReport[key] ?? defaultFilters(key);
  const missing = missingFilter(key, filters);

  const options = useSWR<PayReportOptions, unknown>('pay-report-options', getPayReportOptions, { revalidateOnFocus: false, shouldRetryOnError: false });
  const report = useSWR<PayReport, unknown>(missing ? null : ['pay-report', key, JSON.stringify(filters)], () => getPayReport(key, filters), {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
    keepPreviousData: true,
  });

  const [downloading, setDownloading] = useState<'csv' | 'xlsx' | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const inFlight = useRef(false);

  function setFilter(name: string, value: string) {
    setDownloadError(null);
    setFiltersByReport((current) => ({ ...current, [key]: { ...(current[key] ?? defaultFilters(key)), [name]: value } }));
  }

  function choose(next: PayReportKey) {
    setDownloadError(null);
    setKey(next);
  }

  async function download(format: 'csv' | 'xlsx') {
    if (inFlight.current || missing) return;
    inFlight.current = true;
    setDownloading(format);
    setDownloadError(null);
    try {
      saveDownload(await downloadPayReport(key, filters, format));
    } catch (caught) {
      setDownloadError(toApiError(caught, 'The report could not be downloaded. Try again.').message);
    } finally {
      inFlight.current = false;
      setDownloading(null);
    }
  }

  const loadError = report.error ? toApiError(report.error, 'The report could not be loaded.') : null;
  // An answer for another report (kept while the new one loads) is not shown as this one.
  const current = report.data && report.data.key === key ? report.data : null;

  return {
    key, choose, filters, setFilter, missing,
    options: options.data ?? null,
    optionsError: options.error ? toApiError(options.error, 'The report pickers could not be loaded.').message : null,
    report: current,
    loading: Boolean(!missing && report.isLoading),
    refreshing: Boolean(!missing && report.isValidating && current),
    loadError: missing ? null : loadError,
    downloading, downloadError, download,
  };
}

export type PayReportsController = ReturnType<typeof usePayReports>;
