'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useOrganization } from '@/context/OrganizationContext';
import { useAuth } from '@/context/AuthContext';
import { BusyMark } from '@/components/BusyMark';

export default function OrganizationCheckPage() {
  const router = useRouter();
  const { isAuthenticated, isLoading: authLoading } = useAuth();
  const { 
    currentOrganization, 
    organizations, 
    needsOrganizationSetup, 
    isLoading: orgLoading,
    hasInitialized
  } = useOrganization();
  const [loadingMessage, setLoadingMessage] = useState('Setting up your workspace');
  const [error, setError] = useState(false);

  // Main organization check flow
  useEffect(() => {
    const checkOrganizationStatus = async () => {
      // Wait until auth and organization data is loaded
      if (authLoading || orgLoading || !hasInitialized) {
        setLoadingMessage('Loading your account');
        return;
      }

      // If not authenticated, redirect to login
      if (!isAuthenticated) {
        console.log('🔒 Not authenticated, redirecting to login');
        router.push('/login');
        return;
      }

      try {
        console.log('🏢 Checking organization status...');
        console.log('Organizations:', organizations);
        console.log('Current organization:', currentOrganization);

        // If user has an organization, go straight to dashboard
        if (organizations.length > 0 && currentOrganization) {
          console.log('User has organization, redirecting to dashboard');
          setLoadingMessage('Loading your dashboard');
          await new Promise(resolve => setTimeout(resolve, 500));
          router.push('/dashboard');
          return;
        }

        // No organization yet — go to the local create/join screen (no IDP).
        console.log('No organization found, routing to local organization setup...');
        setLoadingMessage('Setting up your workspace');
        router.push('/organization/setup');
        return;

      } catch (err) {
        console.error('❌ Error during organization check:', err);
        setError(true);
      }
    };

    checkOrganizationStatus();
  }, [
    authLoading,
    orgLoading,
    hasInitialized,
    isAuthenticated,
    currentOrganization,
    organizations,
    needsOrganizationSetup,
    router
  ]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-900 px-6 text-center">
      {error ? (
        <div role="alert">
          <h1 className="text-2xl font-semibold text-white">We could not load your organization</h1>
          <p className="mt-2 text-slate-300">Check your connection, then try again.</p>
          <button
            onClick={() => window.location.reload()}
            className="mt-6 rounded-lg bg-[#754BE5] px-6 py-3 font-medium text-white hover:bg-[#6935CF]"
          >
            Try again
          </button>
        </div>
      ) : (
        <div role="status" className="flex flex-col items-center gap-4 text-slate-200">
          <BusyMark className="h-14 w-14 text-blue-400" />
          <p>{loadingMessage}</p>
        </div>
      )}
    </main>
  );
}
