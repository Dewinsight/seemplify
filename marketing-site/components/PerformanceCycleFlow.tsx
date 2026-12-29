'use client'

import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'

// Icon components
const TargetIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M2 12A10 10 0 0 0 12 22A10 10 0 0 0 22 12A10 10 0 0 0 12 2A10 10 0 0 0 2 12ZM13.05 10.95L13.05 7.6A1.05 1.05 0 0 0 12 6.55A1.05 1.05 0 0 0 10.95 7.6L10.95 10.95L7.6 10.95A1.05 1.05 0 0 0 6.55 12A1.05 1.05 0 0 0 7.6 13.05L10.95 13.05L10.95 16.4A1.05 1.05 0 0 0 12 17.45A1.05 1.05 0 0 0 13.05 16.4L13.05 13.05L16.4 13.05A1.05 1.05 0 0 0 17.45 12A1.05 1.05 0 0 0 16.4 10.95L13.05 10.95Z" /></svg>
)

const ChartIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M14.3 5.3C14.3 3.69 13.61 3 12 3C10.39 3 9.7 3.69 9.7 5.3L9.7 18.7C9.7 20.31 10.39 21 12 21C13.61 21 14.3 20.31 14.3 18.7L14.3 5.3ZM18.7 8C20.31 8 21 8.69 21 10.3L21 18.7C21 20.31 20.31 21 18.7 21C17.09 21 16.4 20.31 16.4 18.7L16.4 10.3C16.4 8.69 17.09 8 18.7 8ZM7.6 14.3C7.6 12.69 6.91 12 5.3 12C3.69 12 3 12.69 3 14.3L3 18.7C3 20.31 3.69 21 5.3 21C6.91 21 7.6 20.31 7.6 18.7L7.6 14.3Z" /></svg>
)

const ChatBubbleIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M12 2.7Q2.7 2.7 2.7 9.6L2.7 11.4Q2.7 14.93 5.34 16.91L5.5 19.87A1.3 1.3 0 0 0 5.75 20.57A1.3 1.3 0 0 0 6.61 21.09A1.3 1.3 0 0 0 7.57 20.85L11.03 18.3L12 18.3Q21.3 18.3 21.3 11.4L21.3 9.6Q21.3 6.24 18.61 4.38Q16.18 2.7 12 2.7ZM8 7.65A.95 .95 0 0 0 7.05 8.6A.95 .95 0 0 0 8 9.55L16 9.55A.95 .95 0 0 0 16.95 8.6A.95 .95 0 0 0 16 7.65L8 7.65ZM12.8 11.45L8 11.45A.95 .95 0 0 0 7.05 12.4A.95 .95 0 0 0 8 13.35L12.8 13.35A.95 .95 0 0 0 13.75 12.4A.95 .95 0 0 0 12.8 11.45Z" /></svg>
)

const ArrowTrendingIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M21 5.4L14.6 5.4A1.2 1.2 0 0 0 13.4 6.6A1.2 1.2 0 0 0 14.6 7.8L18.3 7.8L13 13.1L9.85 9.95A1.22 1.22 0 0 0 8.14 9.97L2.14 16.17A1.2 1.2 0 0 0 1.8 17.02A1.2 1.2 0 0 0 2.17 17.86A1.2 1.2 0 0 0 3.86 17.83L9.01 12.51L12.15 15.65A1.2 1.2 0 0 0 13 16A1.2 1.2 0 0 0 13.85 15.65L19.8 9.7L19.8 13A1.2 1.2 0 0 0 21 14.2A1.2 1.2 0 0 0 22.2 13L22.2 6.6A1.2 1.2 0 0 0 21 5.4Z" /></svg>
)

export default function PerformanceCycleFlow() {
  const [activeIndex, setActiveIndex] = useState(0)

  const stages = [
    { label: 'Set Goals', icon: <TargetIcon />, color: 'bg-indigo-500' },
    { label: 'Track Progress', icon: <ChartIcon />, color: 'bg-violet-500' },
    { label: 'Get Feedback', icon: <ChatBubbleIcon />, color: 'bg-purple-500' },
    { label: 'Review & Grow', icon: <ArrowTrendingIcon />, color: 'bg-fuchsia-500' },
  ]

  useEffect(() => {
    const interval = setInterval(() => {
      setActiveIndex(prev => (prev + 1) % stages.length)
    }, 3000)
    return () => clearInterval(interval)
  }, [])

  return (
    <div className="relative w-full max-w-sm mx-auto py-8">
      {/* Center circle */}
      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-20 h-20 rounded-full bg-violet-600 flex items-center justify-center z-10">
        <span className="text-lg font-semibold text-white">360°</span>
      </div>

      {/* Rotating stages */}
      <svg viewBox="0 0 300 300" className="w-full h-auto">
        {/* Connection circle - subtle */}
        <circle
          cx="150"
          cy="150"
          r="90"
          fill="none"
          className="stroke-zinc-200 dark:stroke-zinc-800"
          strokeWidth="1"
        />

        {/* Animated progress arc */}
        <motion.circle
          cx="150"
          cy="150"
          r="90"
          fill="none"
          stroke="url(#progressGradient)"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray="565"
          initial={{ strokeDashoffset: 565 }}
          animate={{ strokeDashoffset: 565 - (activeIndex + 1) * 141.25 }}
          transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }}
          style={{ transform: 'rotate(-90deg)', transformOrigin: 'center' }}
        />

        <defs>
          <linearGradient id="progressGradient" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#6366f1" />
            <stop offset="50%" stopColor="#8b5cf6" />
            <stop offset="100%" stopColor="#a855f7" />
          </linearGradient>
        </defs>
      </svg>

      {/* Stage nodes positioned around the circle */}
      {stages.map((stage, index) => {
        const angle = (index * 90 - 90) * (Math.PI / 180)
        const x = 50 + 36 * Math.cos(angle)
        const y = 50 + 36 * Math.sin(angle)
        const isActive = index === activeIndex

        return (
          <motion.div
            key={stage.label}
            className="absolute"
            style={{ left: `${x}%`, top: `${y}%`, transform: 'translate(-50%, -50%)' }}
            animate={{ scale: isActive ? 1.05 : 1 }}
            transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
          >
            <div className={`
              px-4 py-3 rounded-xl border shadow-sm dark:shadow-none
              ${isActive ? `border-zinc-400 dark:border-zinc-600 ${stage.color} shadow-lg` : 'border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900/90'}
              transition-all duration-300
            `}>
              <div className="flex items-center gap-2.5">
                <div className={`${isActive ? 'text-white' : 'text-zinc-500 dark:text-zinc-500'} transition-colors duration-300`}>
                  {stage.icon}
                </div>
                <span className={`text-sm font-medium ${isActive ? 'text-white' : 'text-zinc-700 dark:text-zinc-400'} transition-colors duration-300`}>
                  {stage.label}
                </span>
              </div>
            </div>
          </motion.div>
        )
      })}
    </div>
  )
}
