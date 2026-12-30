import { Alert } from '@mui/material';

export interface ScorecardSource { used: string | null; pending: string | null }

/** Tells the reviewer when a scorecard exists but is not final, so it is not counted. */
export default function ScorecardNotice({ scorecard }: { scorecard?: ScorecardSource | null }) {
  if (!scorecard?.pending) return null;
  return (
    <Alert severity="warning" sx={{ mb: 2 }}>
      The scorecard for {scorecard.pending} is not final, so it is not counted. The goals part uses {scorecard.used ? `the scorecard for ${scorecard.used}` : 'approved goals'} instead. To count it, make the scorecard final before you finalize this appraisal.
    </Alert>
  );
}
