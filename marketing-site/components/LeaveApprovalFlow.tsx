'use client'

import { useEffect, useState } from 'react'
import {
  ReactFlow,
  Node,
  Edge,
  Background,
  useNodesState,
  useEdgesState,
  MarkerType,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { motion } from 'framer-motion'

// Icon components
const PencilIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M4.23 14.93L3.23 19.33A1.2 1.2 0 0 0 3.23 19.87A1.2 1.2 0 0 0 3.76 20.62A1.2 1.2 0 0 0 4.67 20.77L9.07 19.77A1.2 1.2 0 0 0 9.65 19.45L19.65 9.45Q20.6 8.5 20.6 7.4Q20.6 6.3 19.65 5.35L18.65 4.35Q16.6 2.3 14.55 4.35L4.55 14.35A1.2 1.2 0 0 0 4.23 14.93ZM17.2 10L14 6.8A.85 .85 0 0 0 12.8 6.8A.85 .85 0 0 0 12.8 8L16 11.2A.85 .85 0 0 0 17.2 11.2A.85 .85 0 0 0 17.2 10Z" /></svg>
)

const EyeIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M12 5Q5.34 5 1.7 11.61A.8 .8 0 0 0 1.7 12.39Q5.34 19 12 19Q18.66 19 22.3 12.39A.8 .8 0 0 0 22.3 11.61Q18.66 5 12 5ZM8.3 12Q8.3 13.53 9.38 14.62Q10.47 15.7 12 15.7Q13.53 15.7 14.62 14.62Q15.7 13.53 15.7 12Q15.7 10.47 14.62 9.38Q13.53 8.3 12 8.3Q10.47 8.3 9.38 9.38Q8.3 10.47 8.3 12ZM10.8 13.2Q10.3 12.7 10.3 12Q10.3 11.3 10.8 10.8Q11.3 10.3 12 10.3Q12.7 10.3 13.2 10.8Q13.7 11.3 13.7 12Q13.7 12.7 13.2 13.2Q12.7 13.7 12 13.7Q11.3 13.7 10.8 13.2Z" /></svg>
)

const CheckIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M9.56 15.99L5.48 11.92A1.25 1.25 0 0 0 3.72 11.92A1.25 1.25 0 0 0 3.72 13.68L8.72 18.68A1.25 1.25 0 0 0 10.48 18.68A1.25 1.25 0 0 0 10.52 18.64L20.52 7.64A1.25 1.25 0 0 0 20.85 6.74A1.25 1.25 0 0 0 20.44 5.88A1.25 1.25 0 0 0 18.68 5.96L9.56 15.99Z" /></svg>
)

const CalendarIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M6.8 4.05C4.01 4.32 2.8 5.85 2.8 9L2.8 16.6C2.8 20.1 4.3 21.6 7.8 21.6L16.2 21.6C19.7 21.6 21.2 20.1 21.2 16.6L21.2 9C21.2 5.85 19.99 4.32 17.2 4.05L17.2 2.9A1.2 1.2 0 0 0 16 1.7A1.2 1.2 0 0 0 14.8 2.9L14.8 4L9.2 4L9.2 2.9A1.2 1.2 0 0 0 8 1.7A1.2 1.2 0 0 0 6.8 2.9L6.8 4.05ZM6.6 8.7L17.4 8.7A.9 .9 0 0 1 18.3 9.6A.9 .9 0 0 1 17.4 10.5L6.6 10.5A.9 .9 0 0 1 5.7 9.6A.9 .9 0 0 1 6.6 8.7Z" /></svg>
)

const LeaveNode = ({ data }: { data: { label: string; sublabel: string; color: string; icon: React.ReactNode; active?: boolean } }) => {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
      className={`px-5 py-3.5 rounded-xl border ${data.color} ${data.active ? 'ring-1 ring-violet-500/50 ring-offset-1 ring-offset-white dark:ring-offset-zinc-950' : ''} bg-white dark:bg-zinc-900 transition-all duration-300 shadow-sm dark:shadow-none`}
    >
      <div className="flex items-center gap-3">
        <div className={`${data.active ? 'text-violet-500 dark:text-violet-400' : 'text-zinc-500 dark:text-zinc-400'} transition-colors duration-300`}>{data.icon}</div>
        <div>
          <div className="font-medium text-zinc-900 dark:text-white text-sm">{data.label}</div>
          <div className="text-xs text-zinc-500">{data.sublabel}</div>
        </div>
      </div>
    </motion.div>
  )
}

const nodeTypes = {
  leave: LeaveNode,
}

export default function LeaveApprovalFlow() {
  const [activeStep, setActiveStep] = useState(0)

  useEffect(() => {
    const interval = setInterval(() => {
      setActiveStep(prev => (prev + 1) % 4)
    }, 2500)
    return () => clearInterval(interval)
  }, [])

  const nodes: Node[] = [
    {
      id: '1',
      type: 'leave',
      position: { x: 0, y: 50 },
      data: { label: 'Request', sublabel: 'Submit Leave', color: 'border-zinc-200 dark:border-zinc-700', icon: <PencilIcon />, active: activeStep === 0 },
    },
    {
      id: '2',
      type: 'leave',
      position: { x: 170, y: 50 },
      data: { label: 'Review', sublabel: 'Manager', color: 'border-zinc-200 dark:border-zinc-700', icon: <EyeIcon />, active: activeStep === 1 },
    },
    {
      id: '3',
      type: 'leave',
      position: { x: 340, y: 50 },
      data: { label: 'Approve', sublabel: 'One Click', color: 'border-zinc-200 dark:border-zinc-700', icon: <CheckIcon />, active: activeStep === 2 },
    },
    {
      id: '4',
      type: 'leave',
      position: { x: 510, y: 50 },
      data: { label: 'Synced', sublabel: 'Calendar Updated', color: 'border-zinc-200 dark:border-zinc-700', icon: <CalendarIcon />, active: activeStep === 3 },
    },
  ]

  const edges: Edge[] = [
    {
      id: 'e1-2',
      source: '1',
      target: '2',
      style: { stroke: activeStep >= 1 ? '#8b5cf6' : '#3f3f46', strokeWidth: 1.5, transition: 'stroke 0.3s ease' },
      markerEnd: { type: MarkerType.ArrowClosed, color: activeStep >= 1 ? '#8b5cf6' : '#3f3f46', width: 16, height: 16 }
    },
    {
      id: 'e2-3',
      source: '2',
      target: '3',
      style: { stroke: activeStep >= 2 ? '#8b5cf6' : '#3f3f46', strokeWidth: 1.5, transition: 'stroke 0.3s ease' },
      markerEnd: { type: MarkerType.ArrowClosed, color: activeStep >= 2 ? '#8b5cf6' : '#3f3f46', width: 16, height: 16 }
    },
    {
      id: 'e3-4',
      source: '3',
      target: '4',
      style: { stroke: activeStep >= 3 ? '#8b5cf6' : '#3f3f46', strokeWidth: 1.5, transition: 'stroke 0.3s ease' },
      markerEnd: { type: MarkerType.ArrowClosed, color: activeStep >= 3 ? '#8b5cf6' : '#3f3f46', width: 16, height: 16 }
    },
  ]

  return (
    <div className="w-full h-[160px] rounded-xl overflow-hidden bg-white/80 dark:bg-zinc-900/40 border border-zinc-200 dark:border-zinc-800/60">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        fitView
        panOnDrag={false}
        zoomOnScroll={false}
        zoomOnPinch={false}
        preventScrolling={false}
        nodesDraggable={false}
        nodesConnectable={false}
        proOptions={{ hideAttribution: true }}
      >
        <Background color="#27272a" gap={20} size={1} />
      </ReactFlow>
    </div>
  )
}
