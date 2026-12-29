'use client';

import { ProductMark } from '@/components/ProductMark';
import { BusyMark } from '@/components/BusyMark';
import { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { motion } from 'framer-motion';
import {
  ArrowRight,
  Shield,
  LayoutGrid,
  Calendar,
  Clock,
  Users,
} from '@/components/SeemplifyIcons';

function LoginContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { isAuthenticated, isLoading, login } = useAuth();
  const hubUrl = process.env.NEXT_PUBLIC_IDP_URL || 'http://localhost:4000';
  const [isProcessing, setIsProcessing] = useState(false);
  const [signInTimedOut, setSignInTimedOut] = useState(false);

  const error = searchParams.get('error');

  useEffect(() => {
    if (!isLoading && isAuthenticated) {
      router.replace('/dashboard');
      return;
    }

    if (!isLoading && !isAuthenticated && !error && !isProcessing) {
      setIsProcessing(true);
      login();
    }
  }, [error, isAuthenticated, isLoading, isProcessing, login, router]);

  const signInPending = isLoading || isProcessing;

  useEffect(() => {
    if (!signInPending || signInTimedOut) return;

    const timeoutId = window.setTimeout(() => {
      setSignInTimedOut(true);
    }, 15_000);

    return () => window.clearTimeout(timeoutId);
  }, [signInPending, signInTimedOut]);

  const retrySignIn = () => {
    setSignInTimedOut(false);
    setIsProcessing(true);
    login();
  };

  if (signInPending) {
    return (
      <div className="min-h-screen bg-slate-900 relative overflow-hidden flex items-center justify-center">

        <motion.div
          initial={{ opacity: 0, scale: 0.8 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.5 }}
          className="relative z-10 text-center"
        >
          <div className="w-[min(92vw,420px)] rounded-2xl border border-white/20 bg-slate-950/90 p-8 shadow-2xl sm:p-10">
            {signInTimedOut ? (
              <div role="alert">
                <div className="mx-auto mb-5 flex h-12 w-12 items-center justify-center rounded-full border border-amber-400/40 bg-amber-400/10 text-xl font-semibold text-amber-300">
                  !
                </div>
                <h2 className="mb-3 text-2xl font-bold text-white">Sign-in is taking too long</h2>
                <p className="mx-auto max-w-sm text-sm leading-6 text-slate-300">
                  The identity handoff did not finish. You can retry safely or return to the App Hub.
                </p>
                <div className="mt-7 flex flex-col gap-3 sm:flex-row sm:justify-center">
                  <Button type="button" onClick={retrySignIn} className="bg-blue-500 text-white hover:bg-blue-600">
                    Try again
                  </Button>
                  <a href={hubUrl} className="inline-flex h-10 items-center justify-center rounded-md border border-white/20 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-white/10">
                    Back to App Hub
                  </a>
                </div>
              </div>
            ) : (
              <div role="status">
                <BusyMark className="mx-auto mb-5 h-14 w-14 text-blue-400" />
                <p className="text-lg font-semibold text-white">Signing you in to Leave Management</p>
              </div>
            )}
          </div>
        </motion.div>
      </div>
    );
  }

  return (
    <div className="h-screen bg-slate-900 relative overflow-hidden">
      


      <div className="relative z-10 flex h-screen">
        {/* Left Side - Brand & Features */}
        <div className="hidden lg:flex lg:w-1/2 flex-col justify-center p-6 lg:p-8 xl:p-12 2xl:p-16">
          {/* Logo and Brand */}
          <div className="mb-6 lg:mb-8 xl:mb-12">
            <div className="flex items-center mb-6">
              <div className="relative">
                <ProductMark size={48} tone="dark" />
              </div>
              <div className="ml-3 lg:ml-4">
                <h1 className="text-xl lg:text-2xl xl:text-3xl font-bold text-white">Leave Management</h1>
                <p className="text-slate-300 text-xs lg:text-sm">AI-Powered Leave Tracking</p>
              </div>
            </div>
            
            <div className="max-w-md">
              <h2 className="text-2xl lg:text-3xl xl:text-4xl 2xl:text-5xl font-bold text-white mb-3 lg:mb-4 leading-tight">
                Manage your
                <span className="block text-blue-400">
                  leave requests
                </span>
              </h2>
              <p className="text-slate-300 text-sm lg:text-base xl:text-lg leading-relaxed">
                Streamline your leave management with intelligent tracking, approvals, and insights.
              </p>
            </div>
          </div>

          {/* Feature Cards */}
          <div className="space-y-2 lg:space-y-3 xl:space-y-4">
            {[
              {
                icon: <Calendar className="w-5 h-5" />,
                title: "Smart Leave Tracking",
                description: "Automated balance calculations and accruals"
              },
              {
                icon: <Clock className="w-5 h-5" />,
                title: "Real-time Approvals",
                description: "Instant notifications and workflow management"
              },
              {
                icon: <Users className="w-5 h-5" />,
                title: "Team Management",
                description: "Hierarchical approvals and team insights"
              }
            ].map((feature, index) => (
              <div 
                key={index} 
                className="flex items-center p-2 lg:p-3 xl:p-4 bg-white/5 rounded-lg lg:rounded-xl border border-white/10 hover:bg-white/10 transition-all duration-300 group"
              >
                <div className="flex-shrink-0 w-8 h-8 lg:w-9 lg:h-9 xl:w-10 xl:h-10 bg-blue-600 rounded-lg flex items-center justify-center text-white group-hover:scale-110 transition-transform duration-300">
                  {feature.icon}
                </div>
                <div className="ml-2 lg:ml-3 xl:ml-4">
                  <h3 className="text-white font-semibold text-sm lg:text-base">{feature.title}</h3>
                  <p className="text-slate-300 text-xs lg:text-sm">{feature.description}</p>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Right Side - Login Form */}
        <div className="flex-1 flex items-center justify-center p-6 lg:p-12">
          <div className="w-full max-w-md">
            {/* Mobile Logo */}
            <div className="lg:hidden flex justify-center mb-8">
              <div className="w-14 h-14 bg-blue-400 rounded-xl flex items-center justify-center shadow-2xl">
                <Calendar className="w-8 h-8 text-white" />
              </div>
            </div>

            {/* Enhanced Login Card */}
            <motion.div
              initial={{ opacity: 0, y: 20, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ duration: 0.5, type: "spring", stiffness: 100 }}
            >
              <Card className="bg-white/15 border-white/30 shadow-2xl overflow-hidden relative">
                {/* Subtle Animated Border */}
                <div className="absolute inset-0 bg-blue-500/10 rounded-lg animate-pulse opacity-30"></div>
                
                <CardHeader className="space-y-1 text-center pb-6 relative z-10">
                  <motion.div
                    initial={{ opacity: 0, y: -10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.2, duration: 0.5 }}
                  >
                    <CardTitle className="text-2xl font-bold text-white flex items-center justify-center gap-2">
                      Welcome back
                    </CardTitle>
                  </motion.div>
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ delay: 0.4, duration: 0.5 }}
                  >
                    <CardDescription className="text-slate-300 text-base">
                      Sign in to your Leave Management account
                    </CardDescription>
                  </motion.div>
                </CardHeader>

                <div className="relative z-10">
                  <CardContent className="space-y-6 px-6">
                    {error && (
                      <motion.div
                        initial={{ opacity: 0, y: -10 }}
                        animate={{ opacity: 1, y: 0 }}
                        className="bg-red-500/20 border border-red-500/50 text-red-200 px-4 py-3 rounded-lg text-sm"
                      >
                        {error}
                      </motion.div>
                    )}

                    {/* IDP Login Description */}
                    <motion.div
                      className="text-center space-y-3"
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: 0.6, duration: 0.5 }}
                    >
                      <p className="text-slate-300 text-sm">
                        Sign in securely using your Identity Provider account
                      </p>
                    </motion.div>
                  </CardContent>

                  <CardFooter className="px-6 pb-6 pt-4">
                    <motion.div
                      className="w-full"
                      initial={{ opacity: 0, y: 20 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ delay: 0.8, duration: 0.5 }}
                    >
                      <motion.div
                        whileHover={{ scale: 1.02 }}
                        whileTap={{ scale: 0.98 }}
                        transition={{ type: "spring", stiffness: 400 }}
                      >
                        <Button
                          type="button"
                          size="lg"
                          className="w-full bg-blue-600 hover:bg-blue-700 text-white font-semibold h-12 rounded-xl transition-all duration-300 shadow-lg hover:shadow-2xl border-0 focus:ring-2 focus:ring-blue-400/50 focus:outline-none"
                          onClick={() => {
                            setIsProcessing(true);
                            login();
                          }}
                        >
                          <div className="flex items-center justify-center space-x-3">
                            <span>Login with Identity Provider</span>
                            <motion.div
                            >
                              <ArrowRight className="w-5 h-5" />
                            </motion.div>
                          </div>
                        </Button>
                      </motion.div>
                    </motion.div>
                  </CardFooter>
                </div>
              </Card>
            </motion.div>

            {/* App Hub (View All Apps) */}
            <motion.div
              className="mt-4 sm:mt-5 lg:mt-7"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 1.35, duration: 0.5 }}
            >
              <motion.a
                whileHover={{ scale: 1.01 }}
                whileTap={{ scale: 0.99 }}
                href={hubUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="group flex w-full items-center gap-3 rounded-xl border border-white/20 bg-white/10 px-4 py-3 text-left text-white shadow-lg shadow-black/10 transition-all hover:border-white/30 hover:bg-white/15 focus:outline-none focus:ring-2 focus:ring-blue-400/50"
              >
                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-500/30 ring-1 ring-white/15">
                  <LayoutGrid className="h-5 w-5 text-white" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold leading-5">Open App Hub</span>
                  <span className="block truncate text-xs text-slate-300">View all SmartHR apps and tools</span>
                </span>
                <ArrowRight className="h-4 w-4 shrink-0 text-slate-300 transition-colors group-hover:text-white" />
              </motion.a>
            </motion.div>

            {/* Security Notice */}
            <motion.div 
              className="mt-3 sm:mt-4 lg:mt-6 flex items-center justify-center space-x-2 text-slate-400 text-xs"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 1.6, duration: 0.5 }}
            >
              <motion.div
              >
                <Shield className="w-3 h-3 sm:w-4 sm:h-4" />
              </motion.div>
              <motion.span 
                className="text-center"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: 1.8, duration: 0.5 }}
              >
                Your data is protected with enterprise-grade security
              </motion.span>
            </motion.div>
          </div>
        </div>
      </div>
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
