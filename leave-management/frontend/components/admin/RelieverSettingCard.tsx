'use client';

import { useEffect, useState } from 'react';

import { leavePoliciesApi } from '@/lib/api';

type Requirement = 'off' | 'optional' | 'required';

const OPTIONS: Array<{ value: Requirement; label: string }> = [
  { value: 'off', label: 'Off: employees do not choose a reliever' },
  { value: 'optional', label: 'Optional: employees may choose a reliever' },
  { value: 'required', label: 'Required: employees must choose a reliever' },
];

// HR/admin setting for relievers on leave requests (SS-5). Saving needs the
// manage_policies permission, which the backend enforces.
export default function RelieverSettingCard() {
  const [requirement, setRequirement] = useState<Requirement>('optional');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    leavePoliciesApi.get()
      .then((response) => setRequirement(response.policy?.relieverRequirement || 'optional'))
      .catch((requestError) => setError(requestError.response?.data?.error || 'Unable to load the reliever setting.'))
      .finally(() => setLoading(false));
  }, []);

  async function save(next: Requirement) {
    const previous = requirement;
    setRequirement(next);
    setSaving(true);
    setMessage('');
    setError('');
    try {
      await leavePoliciesApi.update({ relieverRequirement: next });
      setMessage('Saved.');
    } catch (requestError: any) {
      setRequirement(previous);
      setError(requestError.response?.data?.error || 'Unable to save the reliever setting.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby="reliever-setting-title" className="mb-6 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 id="reliever-setting-title" className="text-sm font-semibold">Reliever on leave requests</h2>
          <p className="mt-1 text-sm text-muted-foreground">Whether employees name a colleague to cover their work while they are away.</p>
        </div>
        <select
          aria-labelledby="reliever-setting-title"
          value={requirement}
          disabled={loading || saving}
          onChange={(event) => save(event.target.value as Requirement)}
          className="h-10 min-w-[280px] rounded-md border border-input bg-background px-3 text-sm"
        >
          {OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </div>
      {message && <p role="status" className="mt-3 text-sm text-muted-foreground">{message}</p>}
      {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
    </section>
  );
}
