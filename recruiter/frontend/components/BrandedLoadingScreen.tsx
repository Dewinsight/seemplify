'use client';

import Image from 'next/image';
import { CircleAlert, RefreshCw } from '@/components/SeemplifyIcons';

import { BusyMark } from '@/components/BusyMark';
import { useBrandConfig } from '@/context/BrandContext';
import { cn } from '@/lib/utils';

interface BrandedLoadingScreenProps {
  /** What is really happening now. Say only what the page knows to be true. */
  message?: string;
  inAppShell?: boolean;
  error?: string | null;
  onRetry?: () => void;
  className?: string;
}

export function BrandedLoadingScreen({
  message = 'Loading your account…',
  inAppShell = false,
  error = null,
  onRetry,
  className,
}: BrandedLoadingScreenProps) {
  const brand = useBrandConfig();

  return (
    <div
      className={cn(
        'flex w-full items-center justify-center bg-background px-5 py-10 text-foreground',
        inAppShell ? 'min-h-[calc(100dvh-5rem)]' : 'min-h-dvh',
        className
      )}
    >
      <section
        aria-live="polite"
        aria-busy={!error}
        role={error ? 'alert' : 'status'}
        className="flex w-full max-w-sm flex-col items-center text-center"
      >
        {error ? (
          <CircleAlert className="h-10 w-10 text-destructive" aria-hidden="true" />
        ) : (
          <BusyMark size={56} style={{ color: brand.colors.primary }} />
        )}

        {error ? <h1 className="mt-5 text-lg font-semibold">We could not finish loading</h1> : null}
        <p className={cn('text-sm text-muted-foreground', error ? 'mt-2' : 'mt-5')}>{error || message}</p>

        {error && onRetry ? (
          <button
            type="button"
            onClick={onRetry}
            className="mt-6 inline-flex h-10 items-center justify-center gap-2 rounded-md border border-border bg-card px-4 text-sm font-medium text-card-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            Try again
          </button>
        ) : null}

        {!inAppShell && brand.useImageLogo && brand.logo ? (
          <Image src={brand.logo} alt={brand.name} width={120} height={40} className="mt-10 h-8 w-auto rounded bg-white object-contain px-2 py-1" priority />
        ) : null}
      </section>
    </div>
  );
}
