'use client';

import { ProductMark } from '@/components/ProductMark';
import { BusyMark } from '@/components/BusyMark';
import { useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/context/AuthContext';
import { getApiUrl, getIdpUrl } from '@/lib/env';
import { motion } from 'framer-motion';
import {
  ArrowRight,
  Shield,
  LayoutGrid,
  Calendar,
  Clock,
  Users,
  BarChart,
  CheckCircle,
} from '@/components/SeemplifyIcons';
import { cn } from '@/lib/utils';

export default function LoginPage() {
    const router = useRouter();
    // Using custom hook logic or standard search params if useSearchParams might be buggy in some next versions without Suspense, 
    // but standard hook is fine here.
    const searchParams = useSearchParams();
    const { isLoading, user } = useAuth();
    const hubUrl = getIdpUrl();
    const [isProcessing, setIsProcessing] = useState(false);
    const [signInTimedOut, setSignInTimedOut] = useState(false);

    const error = searchParams.get('error');

    // Handle immediate redirect if already logged in
    useEffect(() => {
        // If we have a user, redirect to dashboard or the redirect URL
        if (user) {
            const redirectUrl = searchParams.get('redirect') || '/dashboard';
            router.replace(redirectUrl);
            return;
        }

        if (!isLoading && !error && !isProcessing) {
            setIsProcessing(true);
            const apiUrl = getApiUrl();
            window.location.href = `${apiUrl}/auth/oidc/start?returnTo=${encodeURIComponent(window.location.origin)}`;
        }
    }, [error, isLoading, isProcessing, user, router, searchParams]);

    const handleLogin = () => {
        setSignInTimedOut(false);
        setIsProcessing(true);
        // Use centralized environment detection to prevent localhost in production
        const apiUrl = getApiUrl();
        // Redirect to backend login endpoint which handles OIDC
        window.location.href = `${apiUrl}/auth/login`;
    };

    useEffect(() => {
        if (!isProcessing || signInTimedOut) return;

        const timeoutId = window.setTimeout(() => {
            setSignInTimedOut(true);
        }, 15_000);

        return () => window.clearTimeout(timeoutId);
    }, [isProcessing, signInTimedOut]);

    if (isProcessing) {
        return (
            <div className="min-h-screen bg-zinc-900 relative overflow-hidden flex items-center justify-center">

                <motion.div
                    initial={{ opacity: 0, scale: 0.8 }}
                    animate={{ opacity: 1, scale: 1 }}
                    transition={{ duration: 0.5 }}
                    className="relative z-10 text-center"
                >
                    <div className="w-[min(92vw,420px)] rounded-2xl border border-white/10 bg-zinc-950 p-8 shadow-2xl sm:p-10">
                        {signInTimedOut ? (
                            <div role="alert">
                                <div className="mx-auto mb-5 flex h-12 w-12 items-center justify-center rounded-full border border-amber-400/40 bg-amber-400/10 text-xl font-semibold text-amber-300">
                                    !
                                </div>
                                <h2 className="mb-3 text-2xl font-bold text-white">Sign-in is taking too long</h2>
                                <p className="mx-auto max-w-sm text-sm leading-6 text-zinc-400">
                                    Time &amp; Attendance could not finish the identity handoff. Retry safely or return to the App Hub.
                                </p>
                                <div className="mt-7 flex flex-col gap-3 sm:flex-row sm:justify-center">
                                    <button type="button" onClick={handleLogin} className="rounded-lg bg-teal-500 px-5 py-2.5 text-sm font-semibold text-zinc-950 transition-colors hover:bg-teal-400">
                                        Try again
                                    </button>
                                    <a href={hubUrl} className="rounded-lg border border-white/15 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-white/5">
                                        Back to App Hub
                                    </a>
                                </div>
                            </div>
                        ) : (
                            <div role="status">
                <BusyMark className="mx-auto mb-5 h-14 w-14 text-teal-400" />
                <p className="text-lg font-semibold text-white">Signing you in to Time &amp; Attendance</p>
              </div>
                        )}
                    </div>
                </motion.div>
            </div>
        );
    }

    return (
        <div className="h-screen bg-zinc-900 relative overflow-hidden">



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
                                <h1 className="text-xl lg:text-2xl xl:text-3xl font-bold text-white">Time & Attendance</h1>
                                <p className="text-zinc-400 text-xs lg:text-sm">Smart Workforce Management</p>
                            </div>
                        </div>

                        <div className="max-w-md">
                            <h2 className="text-2xl lg:text-3xl xl:text-4xl 2xl:text-5xl font-bold text-white mb-3 lg:mb-4 leading-tight">
                                Track time
                                <span className="block text-teal-400">
                                    effortlessly
                                </span>
                            </h2>
                            <p className="text-zinc-400 text-sm lg:text-base xl:text-lg leading-relaxed">
                                Streamline your workforce management with intelligent clocking, timesheets, and reporting.
                            </p>
                        </div>
                    </div>

                    {/* Feature Cards */}
                    <div className="space-y-2 lg:space-y-3 xl:space-y-4">
                        {[
                            {
                                icon: <Clock className="w-5 h-5" />,
                                title: "Smart Clocking",
                                description: "Seamless check-ins with location tracking"
                            },
                            {
                                icon: <Calendar className="w-5 h-5" />,
                                title: "Digital Timesheets",
                                description: "Automated week-view and submission flows"
                            },
                            {
                                icon: <BarChart className="w-5 h-5" />,
                                title: "Real-time Insights",
                                description: "Monitor attendance and overtime instantly"
                            }
                        ].map((feature, index) => (
                            <div
                                key={index}
                                className="flex items-center p-2 lg:p-3 xl:p-4 bg-zinc-800/30 rounded-lg lg:rounded-xl border border-white/5 hover:bg-zinc-800/50 transition-all duration-300 group"
                            >
                                <div className="flex-shrink-0 w-8 h-8 lg:w-9 lg:h-9 xl:w-10 xl:h-10 bg-teal-600 rounded-lg flex items-center justify-center text-white group-hover:scale-110 transition-transform duration-300 shadow-lg ">
                                    {feature.icon}
                                </div>
                                <div className="ml-2 lg:ml-3 xl:ml-4">
                                    <h3 className="text-white font-semibold text-sm lg:text-base">{feature.title}</h3>
                                    <p className="text-zinc-400 text-xs lg:text-sm">{feature.description}</p>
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
                            <div className="w-14 h-14 bg-teal-400 rounded-xl flex items-center justify-center shadow-2xl">
                                <Clock className="w-8 h-8 text-white" />
                            </div>
                        </div>

                        {/* Enhanced Login Card */}
                        <motion.div
                            initial={{ opacity: 0, y: 20, scale: 0.95 }}
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            transition={{ duration: 0.5, type: "spring", stiffness: 100 }}
                        >
                            {/* Card Component Inline */}
                            <div className="bg-zinc-900/50 border border-white/10 shadow-2xl overflow-hidden relative rounded-xl">
                                {/* Subtle Animated Border */}
                                <div className="absolute inset-0 bg-teal-500/10 rounded-lg animate-pulse opacity-30 pointer-events-none"></div>

                                <div className="p-6 space-y-1 text-center pb-6 relative z-10">
                                    <motion.div
                                        initial={{ opacity: 0, y: -10 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        transition={{ delay: 0.2, duration: 0.5 }}
                                    >
                                        <div className="text-2xl font-bold text-white flex items-center justify-center gap-2">
                                            Welcome back
                                        </div>
                                    </motion.div>
                                    <motion.div
                                        initial={{ opacity: 0 }}
                                        animate={{ opacity: 1 }}
                                        transition={{ delay: 0.4, duration: 0.5 }}
                                    >
                                        <div className="text-zinc-400 text-base mt-2">
                                            Sign in to Time & Attendance
                                        </div>
                                    </motion.div>
                                </div>

                                <div className="relative z-10 p-6 pt-0 space-y-6">
                                    {/* Error Display */}
                                    {error && (
                                        <motion.div
                                            initial={{ opacity: 0, y: -10 }}
                                            animate={{ opacity: 1, y: 0 }}
                                            className="bg-red-500/10 border border-red-500/20 text-red-200 px-4 py-3 rounded-lg text-sm flex items-center gap-2"
                                        >
                                            <Shield className="h-4 w-4 text-red-400" />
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
                                        <p className="text-zinc-500 text-sm">
                                            Use your Seemplify Identity to access the workforce portal
                                        </p>
                                    </motion.div>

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
                                            <button
                                                type="button"
                                                onClick={handleLogin}
                                                className="w-full bg-teal-600 hover:bg-teal-400 text-white font-semibold h-12 rounded-xl transition-all duration-300 shadow-lg border-0 focus:ring-2 focus:ring-teal-500/50 focus:outline-none flex items-center justify-center space-x-3"
                                            >
                                                <span>Login with Identity Provider</span>
                                                <motion.div
                                                >
                                                    <ArrowRight className="w-5 h-5" />
                                                </motion.div>
                                            </button>
                                        </motion.div>
                                    </motion.div>
                                </div>
                            </div>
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
                                className="group flex w-full items-center gap-3 rounded-xl border border-white/10 bg-zinc-900/50 px-4 py-3 text-left text-white shadow-lg transition-all hover:border-white/20 hover:bg-zinc-800/50 focus:outline-none focus:ring-2 focus:ring-teal-500/50"
                            >
                                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-500/20 ring-1 ring-white/10">
                                    <LayoutGrid className="h-5 w-5 text-teal-400" />
                                </span>
                                <span className="min-w-0 flex-1">
                                    <span className="block text-sm font-semibold leading-5 text-zinc-200 group-hover:text-white transition-colors">Open App Hub</span>
                                    <span className="block truncate text-xs text-zinc-500 group-hover:text-zinc-400 transition-colors">View all Seemplify apps and tools</span>
                                </span>
                                <ArrowRight className="h-4 w-4 shrink-0 text-zinc-600 transition-colors group-hover:text-zinc-400" />
                            </motion.a>
                        </motion.div>

                        {/* Security Notice */}
                        <motion.div
                            className="mt-3 sm:mt-4 lg:mt-6 flex items-center justify-center space-x-2 text-zinc-600 text-xs"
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
