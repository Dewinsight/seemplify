'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Box, Typography } from '@mui/material';
import { BusyMark } from '@/components/BusyMark';

export default function NewOneOnOneRedirect() {
  const router = useRouter();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    params.set('compose', 'true');
    router.replace(`/one-on-ones?${params.toString()}`);
  }, [router]);

  return (
    <Box sx={{ py: 8, textAlign: 'center' }}>
      <BusyMark size={24} />
      <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>Opening scheduling form…</Typography>
    </Box>
  );
}
