'use client';

import { ProductMark } from '@/components/ProductMark';
import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { handleAuthCallback, isAuthenticated, authApi } from '@/lib/api';
import PageGuide from '@/components/PageGuide';
import { resolveIdpUrl } from '@/lib/runtimeConfig';
import { BusyMark } from '@/components/BusyMark';

function LoginContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const hubUrl = resolveIdpUrl();
  const [isProcessing, setIsProcessing] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [signInTimedOut, setSignInTimedOut] = useState(false);

  const error = searchParams.get('error');

  // Check for auth callback (access token in URL hash) or existing session
  useEffect(() => {
    const hasNewToken = handleAuthCallback();
    if (hasNewToken) {
      router.push('/');
      return;
    }
    if (isAuthenticated()) {
      router.replace('/');
      return;
    }
    if (!error) {
      setIsProcessing(true);
      authApi.login();
      return;
    }
    setIsLoading(false);
  }, [error, router]);

  const handleLogin = () => {
    setSignInTimedOut(false);
    setIsProcessing(true);
    authApi.login();
  };

  const signInPending = isLoading || isProcessing;

  useEffect(() => {
    if (!signInPending || signInTimedOut) return;

    const timeoutId = window.setTimeout(() => {
      setSignInTimedOut(true);
    }, 15_000);

    return () => window.clearTimeout(timeoutId);
  }, [signInPending, signInTimedOut]);

  // Loading/Processing State
  if (signInPending) {
    return (
      <div className="min-h-screen relative overflow-hidden flex items-center justify-center" style={{ background: '#0a0a0f' }}>

        <div className="relative z-10 text-center">
          <div className="w-[min(92vw,420px)] rounded-2xl border border-white/[0.08] bg-[#111114] p-8 shadow-2xl sm:p-10">
            {signInTimedOut ? (
              <div role="alert">
                <div className="mx-auto mb-5 flex h-12 w-12 items-center justify-center rounded-full border border-amber-500/40 bg-amber-500/10 text-xl font-semibold text-amber-400">
                  !
                </div>
                <h2 className="mb-3 text-2xl font-semibold tracking-tight text-white">Sign-in is taking too long</h2>
                <p className="mx-auto max-w-sm text-sm leading-6 text-white/60">
                  Payroll could not finish the identity handoff. Retry safely or return to the App Hub.
                </p>
                <div className="mt-7 flex flex-col gap-3 sm:flex-row sm:justify-center">
                  <button type="button" onClick={handleLogin} className="rounded-lg bg-amber-500 px-5 py-2.5 text-sm font-semibold text-black transition-colors hover:bg-amber-400">
                    Try again
                  </button>
                  <a href={hubUrl} className="rounded-lg border border-white/15 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-white/[0.06]">
                    Back to App Hub
                  </a>
                </div>
              </div>
            ) : (
              <div role="status">
                <BusyMark className="mx-auto mb-5 h-14 w-14 text-amber-500" />
                <p className="text-lg font-semibold text-white">
                  {isProcessing ? 'Opening the sign-in page' : 'Signing you in to Payroll'}
                </p>
              </div>
            )}
          </div>
        </div>

        <style jsx>{`
          @keyframes shimmer {
            0% { transform: translateX(-100%); }
            100% { transform: translateX(350%); }
          }
        `}</style>
        <PageGuide />
      </div>
    );
  }

  // Main Login Page
  return (
    <div className="min-h-screen relative overflow-hidden" style={{ background: '#0a0a0f' }}>
      {/* ===== BACKGROUND LAYERS ===== */}
      
      
      {/* Interactive spotlight following mouse */}
      
      {/* Floating ambient orbs */}
      
      

      {/* ===== MAIN CONTENT ===== */}
      <div className="relative z-10 flex min-h-screen">
        
        {/* Left Side - Brand & Features */}
        <div className="hidden lg:flex lg:w-[55%] flex-col justify-center px-12 xl:px-20 2xl:px-28">
          
          {/* Brand Header */}
          <div className="mb-12">
            <div className="flex items-center gap-4 mb-10">
              <div className="relative group">
                <ProductMark size={52} tone="dark" />
              </div>
              <div>
                <h1 className="text-2xl font-bold text-white tracking-tight">SmartHR Payroll</h1>
                <p className="text-white/40 text-sm font-medium">Compensation Management</p>
              </div>
            </div>

            <h2 className="text-4xl xl:text-5xl 2xl:text-6xl font-bold text-white leading-[1.1] tracking-tight mb-6">
              Effortless payroll,
              <br />
              <span className="text-amber-400">
                accurate results.
              </span>
            </h2>
            <p className="text-white/50 text-lg xl:text-xl leading-relaxed max-w-xl font-medium">
              Streamline salary processing, generate detailed payslips, and manage compensation — all in one secure platform.
            </p>
          </div>

          {/* Feature Cards */}
          <div className="grid gap-4">
            {[
              {
                icon: (
                  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M8.55 1.8L15.45 1.8C18.77 1.8 20.2 3.23 20.2 6.55L20.2 17.45C20.2 20.77 18.77 22.2 15.45 22.2L8.55 22.2C5.22 22.2 3.8 20.77 3.8 17.45L3.8 6.55C3.8 3.23 5.22 1.8 8.55 1.8ZM8 5.65L16 5.65A1.15 1.15 0 0 1 17.15 6.8A1.15 1.15 0 0 1 16 7.95L8 7.95A1.15 1.15 0 0 1 6.85 6.8A1.15 1.15 0 0 1 8 5.65ZM14.92 12.88A1.25 1.25 0 0 1 14.55 12A1.25 1.25 0 0 1 14.92 11.12A1.25 1.25 0 0 1 15.8 10.75A1.25 1.25 0 0 1 16.68 11.12A1.25 1.25 0 0 1 17.05 12A1.25 1.25 0 0 1 16.68 12.88A1.25 1.25 0 0 1 15.8 13.25A1.25 1.25 0 0 1 14.92 12.88ZM8.2 13.25A1.25 1.25 0 0 1 6.95 12A1.25 1.25 0 0 1 8.2 10.75A1.25 1.25 0 0 1 9.45 12A1.25 1.25 0 0 1 8.2 13.25ZM10.75 12A1.25 1.25 0 0 0 12 13.25A1.25 1.25 0 0 0 13.25 12A1.25 1.25 0 0 0 12 10.75A1.25 1.25 0 0 0 10.75 12ZM14.55 16.8A1.25 1.25 0 0 0 14.92 17.68A1.25 1.25 0 0 0 15.8 18.05A1.25 1.25 0 0 0 16.68 17.68A1.25 1.25 0 0 0 17.05 16.8A1.25 1.25 0 0 0 16.68 15.92A1.25 1.25 0 0 0 15.8 15.55A1.25 1.25 0 0 0 14.92 15.92A1.25 1.25 0 0 0 14.55 16.8ZM6.95 16.8A1.25 1.25 0 0 0 8.2 18.05A1.25 1.25 0 0 0 9.45 16.8A1.25 1.25 0 0 0 8.2 15.55A1.25 1.25 0 0 0 6.95 16.8ZM12 18.05A1.25 1.25 0 0 1 10.75 16.8A1.25 1.25 0 0 1 12 15.55A1.25 1.25 0 0 1 13.25 16.8A1.25 1.25 0 0 1 12 18.05Z" /></svg>
                ),
                title: "Automated Payroll",
                description: "Process salaries with automatic tax calculations"
              },
              {
                icon: (
                  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M8.5 2L15.5 2C18.65 2 20 3.35 20 6.5L20 17.5C20 20.65 18.65 22 15.5 22L8.5 22C5.35 22 4 20.65 4 17.5L4 6.5C4 3.35 5.35 2 8.5 2ZM15.6 6.45L8.4 6.45A.95 .95 0 0 0 7.45 7.4A.95 .95 0 0 0 8.4 8.35L15.6 8.35A.95 .95 0 0 0 16.55 7.4A.95 .95 0 0 0 15.6 6.45ZM15.6 11.05L8.4 11.05A.95 .95 0 0 0 7.45 12A.95 .95 0 0 0 8.4 12.95L15.6 12.95A.95 .95 0 0 0 16.55 12A.95 .95 0 0 0 15.6 11.05ZM12.2 15.65L8.4 15.65A.95 .95 0 0 0 7.45 16.6A.95 .95 0 0 0 8.4 17.55L12.2 17.55A.95 .95 0 0 0 13.15 16.6A.95 .95 0 0 0 12.2 15.65Z" /></svg>
                ),
                title: "Digital Payslips",
                description: "Detailed breakdowns of earnings & deductions"
              },
              {
                icon: (
                  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M19.42 4.48L12.42 1.88A1.2 1.2 0 0 0 11.58 1.88L4.58 4.48A1.2 1.2 0 0 0 3.8 5.6L3.8 11.4Q3.8 18.43 11.51 21.89A1.2 1.2 0 0 0 12.49 21.89Q20.2 18.43 20.2 11.4L20.2 5.6A1.2 1.2 0 0 0 19.42 4.48ZM10.96 12.87L9.14 11.06A1.05 1.05 0 0 0 7.66 11.06A1.05 1.05 0 0 0 7.66 12.54L10.26 15.14A1.05 1.05 0 0 0 11.74 15.14A1.05 1.05 0 0 0 11.78 15.1L16.58 9.7A1.05 1.05 0 0 0 16.85 8.94A1.05 1.05 0 0 0 16.5 8.22A1.05 1.05 0 0 0 15.74 7.95A1.05 1.05 0 0 0 15.02 8.3L10.96 12.87Z" /></svg>
                ),
                title: "Role-Based Access",
                description: "Secure permissions for HR, managers & employees"
              }
            ].map((feature, index) => (
              <div
                key={index}
                className="group flex items-center gap-5 p-5 rounded-2xl bg-white/[0.02] border border-white/[0.05] hover:bg-white/[0.04] hover:border-white/[0.1] transition-all duration-300"
              >
                <div className="flex-shrink-0 w-12 h-12 rounded-xl bg-amber-500/20 border border-amber-500/20 flex items-center justify-center text-amber-500 group-hover:scale-105 transition-transform duration-300">
                  {feature.icon}
                </div>
                <div>
                  <h3 className="text-white font-semibold text-base mb-1">{feature.title}</h3>
                  <p className="text-white/40 text-sm">{feature.description}</p>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Right Side - Login Form */}
        <div className="flex-1 flex flex-col items-center justify-center px-6 lg:px-12">
          
          {/* Mobile Logo */}
          <div className="lg:hidden flex flex-col items-center mb-10">
            <div className="relative mb-4">
              <ProductMark size={60} tone="dark" />
            </div>
            <h1 className="text-xl font-bold text-white">SmartHR Payroll</h1>
          </div>

          <div className="w-full max-w-[400px]">
            
            {/* Login Card */}
            <div className="relative">
              <div className="absolute -inset-px bg-gradient-to-b from-amber-500/20 via-transparent to-transparent rounded-3xl blur-sm" />
              
              <div className="relative bg-white/[0.03] border border-white/[0.08] rounded-3xl p-8 shadow-2xl">
                
                {/* Header */}
                <div className="text-center mb-8">
                  <h2 className="text-2xl font-bold text-white mb-2 tracking-tight">
                    Welcome back
                  </h2>
                  <p className="text-white/40 text-sm">
                    Sign in to access your payroll dashboard
                  </p>
                </div>

                {/* Error Display */}
                {error && (
                  <div className="mb-6 bg-red-500/10 border border-red-500/20 text-red-400 px-4 py-3 rounded-xl text-sm font-medium">
                    {decodeURIComponent(error)}
                  </div>
                )}

                {/* SSO Info */}
                <div className="mb-6 p-4 rounded-xl bg-white/[0.02] border border-white/[0.05]">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-lg bg-amber-500/10 flex items-center justify-center">
                      <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5 text-amber-500"><path fillRule="evenodd" d="M11.01 10.36L18.69 2.87A1.3 1.3 0 0 1 19.62 2.5A1.3 1.3 0 0 1 20.53 2.89A1.3 1.3 0 0 1 20.51 4.73L17.8 7.37L20.32 9.88A1.3 1.3 0 0 1 20.32 11.72A1.3 1.3 0 0 1 18.48 11.72L15.94 9.18L12.8 12.25A5.8 5.8 0 0 1 13.6 15.2A5.8 5.8 0 0 1 11.9 19.3A5.8 5.8 0 0 1 7.8 21A5.8 5.8 0 0 1 3.7 19.3A5.8 5.8 0 0 1 2 15.2A5.8 5.8 0 0 1 3.7 11.1A5.8 5.8 0 0 1 7.8 9.4A5.8 5.8 0 0 1 11.01 10.36ZM5.3 15.8A1.9 1.9 0 0 0 7.2 17.7A1.9 1.9 0 0 0 9.1 15.8A1.9 1.9 0 0 0 7.2 13.9A1.9 1.9 0 0 0 5.3 15.8Z" /></svg>
                    </div>
                    <div>
                      <p className="text-white/70 text-sm font-medium">Single Sign-On</p>
                      <p className="text-white/40 text-xs">Secure authentication via your IdP</p>
                    </div>
                  </div>
                </div>

                {/* Login Button */}
                <button
                  onClick={handleLogin}
                  className="group relative w-full overflow-hidden rounded-xl py-4 px-6 font-semibold text-white transition-all duration-300"
                >
                  <div className="absolute inset-0 bg-amber-700" />
                  <div className="absolute inset-0 bg-amber-800 opacity-0 group-hover:opacity-100 transition-opacity" />
                  
                  {/* Button content */}
                  <span className="relative flex items-center justify-center gap-3">
                    <span>Continue with Identity Provider</span>
                    <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5 group-hover:translate-x-1 transition-transform"><path fillRule="evenodd" d="M20.61 11.19L14.21 4.79A1.15 1.15 0 0 0 12.59 4.79A1.15 1.15 0 0 0 12.59 6.41L17.02 10.85L4 10.85A1.15 1.15 0 0 0 2.85 12A1.15 1.15 0 0 0 4 13.15L17.02 13.15L12.59 17.59A1.15 1.15 0 0 0 12.59 19.21A1.15 1.15 0 0 0 13.4 19.55A1.15 1.15 0 0 0 14.21 19.21L20.61 12.81A1.15 1.15 0 0 0 20.95 12A1.15 1.15 0 0 0 20.61 11.19Z" /></svg>
                  </span>
                </button>
              </div>
            </div>

            {/* App Hub Link */}
            <a
              href={hubUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="group mt-6 flex items-center gap-4 w-full rounded-2xl border border-white/[0.06] bg-white/[0.02] px-5 py-4 transition-all hover:bg-white/[0.04] hover:border-white/[0.1]"
            >
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/[0.05]">
                <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph h-5 w-5 text-white/60"><path fillRule="evenodd" d="M6.1 2.6L7.7 2.6C10.15 2.6 11.2 3.65 11.2 6.1L11.2 7.7C11.2 10.15 10.15 11.2 7.7 11.2L6.1 11.2C3.65 11.2 2.6 10.15 2.6 7.7L2.6 6.1C2.6 3.65 3.65 2.6 6.1 2.6ZM17.9 2.6L16.3 2.6C13.85 2.6 12.8 3.65 12.8 6.1L12.8 7.7C12.8 10.15 13.85 11.2 16.3 11.2L17.9 11.2C20.35 11.2 21.4 10.15 21.4 7.7L21.4 6.1C21.4 3.65 20.35 2.6 17.9 2.6ZM6.1 12.8L7.7 12.8C10.15 12.8 11.2 13.85 11.2 16.3L11.2 17.9C11.2 20.35 10.15 21.4 7.7 21.4L6.1 21.4C3.65 21.4 2.6 20.35 2.6 17.9L2.6 16.3C2.6 13.85 3.65 12.8 6.1 12.8ZM16.3 12.8L17.9 12.8C20.35 12.8 21.4 13.85 21.4 16.3L21.4 17.9C21.4 20.35 20.35 21.4 17.9 21.4L16.3 21.4C13.85 21.4 12.8 20.35 12.8 17.9L12.8 16.3C12.8 13.85 13.85 12.8 16.3 12.8Z" /></svg>
              </span>
              <span className="flex-1 min-w-0">
                <span className="block text-sm font-semibold text-white/80">SmartHR Hub</span>
                <span className="block text-xs text-white/40">Access all applications</span>
              </span>
              <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph h-4 w-4 text-white/30 group-hover:text-white/60 group-hover:translate-x-0.5 transition-all"><path fillRule="evenodd" d="M16.21 11.19L10.01 4.99A1.15 1.15 0 0 0 9.2 4.65A1.15 1.15 0 0 0 8.39 4.99A1.15 1.15 0 0 0 8.39 6.61L13.77 12L8.39 17.39A1.15 1.15 0 0 0 8.39 19.01A1.15 1.15 0 0 0 9.2 19.35A1.15 1.15 0 0 0 10.01 19.01L16.21 12.81A1.15 1.15 0 0 0 16.21 11.19Z" /></svg>
            </a>

            {/* Security Badge */}
            <div className="mt-8 flex items-center justify-center gap-2 text-white/30 text-xs">
              <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-4 h-4"><path fillRule="evenodd" d="M19.42 4.48L12.42 1.88A1.2 1.2 0 0 0 11.58 1.88L4.58 4.48A1.2 1.2 0 0 0 3.8 5.6L3.8 11.4Q3.8 18.43 11.51 21.89A1.2 1.2 0 0 0 12.49 21.89Q20.2 18.43 20.2 11.4L20.2 5.6A1.2 1.2 0 0 0 19.42 4.48ZM10.96 12.87L9.14 11.06A1.05 1.05 0 0 0 7.66 11.06A1.05 1.05 0 0 0 7.66 12.54L10.26 15.14A1.05 1.05 0 0 0 11.74 15.14A1.05 1.05 0 0 0 11.78 15.1L16.58 9.7A1.05 1.05 0 0 0 16.85 8.94A1.05 1.05 0 0 0 16.5 8.22A1.05 1.05 0 0 0 15.74 7.95A1.05 1.05 0 0 0 15.02 8.3L10.96 12.87Z" /></svg>
              <span>Enterprise-grade security & encryption</span>
            </div>
          </div>
        </div>
      </div>

      {/* CSS Animations */}
      <style jsx>{`
        @keyframes float1 {
          0%, 100% { transform: translate(0, 0); }
          50% { transform: translate(30px, -30px); }
        }
        @keyframes float2 {
          0%, 100% { transform: translate(0, 0); }
          50% { transform: translate(-20px, 20px); }
        }
        @keyframes float3 {
          0%, 100% { transform: translate(-50%, -50%) scale(1); }
          50% { transform: translate(-50%, -50%) scale(1.1); }
        }
      `}</style>
      <PageGuide />
    </div>
  );
}

// Reading the address query needs a Suspense boundary when the page is built ahead of time.
export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginContent />
    </Suspense>
  );
}
