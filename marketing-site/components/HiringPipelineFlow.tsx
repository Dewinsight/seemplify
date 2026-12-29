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

// Icon components for professional look
const InboxIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M17.6 2.9L6.4 2.9A1.3 1.3 0 0 0 5.19 3.73L1.99 11.93A1.3 1.3 0 0 0 1.9 12.4L1.9 17.8Q1.9 21.1 5.2 21.1L18.8 21.1Q22.1 21.1 22.1 17.8L22.1 12.4A1.3 1.3 0 0 0 22.01 11.93L18.81 3.73A1.3 1.3 0 0 0 17.6 2.9ZM8.2 11.65L4.6 11.65A.95 .95 0 0 0 3.65 12.6A.95 .95 0 0 0 4.6 13.55L7.45 13.55Q8.42 16.95 12 16.95Q15.58 16.95 16.55 13.55L19.4 13.55A.95 .95 0 0 0 20.35 12.6A.95 .95 0 0 0 19.4 11.65L15.8 11.65A.95 .95 0 0 0 14.87 12.43Q14.39 15.05 12 15.05Q9.61 15.05 9.13 12.43A.95 .95 0 0 0 8.2 11.65Z" /></svg>
)

const SearchIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M2.75 10.6Q2.75 7.35 5.05 5.05Q7.35 2.75 10.6 2.75Q13.85 2.75 16.15 5.05Q18.45 7.35 18.45 10.6Q18.45 13.13 17.06 15.08L21.19 19.21A1.4 1.4 0 0 1 21.19 21.19A1.4 1.4 0 0 1 19.21 21.19L15.08 17.06Q13.13 18.45 10.6 18.45Q7.35 18.45 5.05 16.15Q2.75 13.85 2.75 10.6ZM5.25 10.6Q5.25 12.82 6.82 14.38Q8.38 15.95 10.6 15.95Q12.82 15.95 14.38 14.38Q15.95 12.82 15.95 10.6Q15.95 8.38 14.38 6.82Q12.82 5.25 10.6 5.25Q8.38 5.25 6.82 6.82Q5.25 8.38 5.25 10.6Z" /></svg>
)

const ChatIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M11 2.3L18 2.3Q21.9 2.3 21.9 6.2L21.9 9.4Q21.9 12.43 19.5 13.12L19.5 14.4A1.1 1.1 0 0 1 18.4 15.5A1.1 1.1 0 0 1 17.96 15.41Q18 15.02 18 14.6L18 11.6Q18 9.12 16.54 7.66Q15.08 6.2 12.6 6.2L7.1 6.2Q7.1 4.34 8.12 3.32Q9.14 2.3 11 2.3ZM6 7.7L12.6 7.7Q16.5 7.7 16.5 11.6L16.5 14.6Q16.5 18.5 12.6 18.5L9.41 18.5L6.72 20.83A1.1 1.1 0 0 1 5.17 20.72A1.1 1.1 0 0 1 4.9 20L4.9 18.35Q2.1 17.7 2.1 14.6L2.1 11.6Q2.1 9.74 3.12 8.72Q4.14 7.7 6 7.7Z" /></svg>
)

const DocumentIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M8.5 2L15.5 2C18.65 2 20 3.35 20 6.5L20 17.5C20 20.65 18.65 22 15.5 22L8.5 22C5.35 22 4 20.65 4 17.5L4 6.5C4 3.35 5.35 2 8.5 2ZM15.6 6.45L8.4 6.45A.95 .95 0 0 0 7.45 7.4A.95 .95 0 0 0 8.4 8.35L15.6 8.35A.95 .95 0 0 0 16.55 7.4A.95 .95 0 0 0 15.6 6.45ZM15.6 11.05L8.4 11.05A.95 .95 0 0 0 7.45 12A.95 .95 0 0 0 8.4 12.95L15.6 12.95A.95 .95 0 0 0 16.55 12A.95 .95 0 0 0 15.6 11.05ZM12.2 15.65L8.4 15.65A.95 .95 0 0 0 7.45 16.6A.95 .95 0 0 0 8.4 17.55L12.2 17.55A.95 .95 0 0 0 13.15 16.6A.95 .95 0 0 0 12.2 15.65Z" /></svg>
)

const CheckCircleIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M2 12A10 10 0 0 0 12 22A10 10 0 0 0 22 12A10 10 0 0 0 12 2A10 10 0 0 0 2 12ZM10.65 13.89L8.38 11.62A1.1 1.1 0 0 0 7.6 11.3A1.1 1.1 0 0 0 6.82 11.62A1.1 1.1 0 0 0 6.82 13.18L9.92 16.28A1.1 1.1 0 0 0 10.7 16.6A1.1 1.1 0 0 0 11.48 16.28A1.1 1.1 0 0 0 11.53 16.23L17.23 9.73A1.1 1.1 0 0 0 17.5 8.93A1.1 1.1 0 0 0 17.13 8.17A1.1 1.1 0 0 0 15.57 8.27L10.65 13.89Z" /></svg>
)

// Custom node component for pipeline stages
const PipelineNode = ({ data }: { data: { label: string; count: number; color: string; icon: React.ReactNode } }) => {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
      className={`px-5 py-3.5 rounded-xl border ${data.color} bg-white dark:bg-zinc-900 min-w-[130px] shadow-sm dark:shadow-none`}
    >
      <div className="flex items-center gap-3">
        <div className="text-zinc-500 dark:text-zinc-400">{data.icon}</div>
        <div>
          <div className="font-medium text-zinc-900 dark:text-white text-sm">{data.label}</div>
          <div className="text-xs text-zinc-500">{data.count} candidates</div>
        </div>
      </div>
    </motion.div>
  )
}

const nodeTypes = {
  pipeline: PipelineNode,
}

const initialNodes: Node[] = [
  {
    id: '1',
    type: 'pipeline',
    position: { x: 0, y: 80 },
    data: { label: 'Applied', count: 156, color: 'border-zinc-200 dark:border-zinc-700', icon: <InboxIcon /> },
  },
  {
    id: '2',
    type: 'pipeline',
    position: { x: 180, y: 80 },
    data: { label: 'Screening', count: 48, color: 'border-zinc-200 dark:border-zinc-700', icon: <SearchIcon /> },
  },
  {
    id: '3',
    type: 'pipeline',
    position: { x: 360, y: 80 },
    data: { label: 'Interview', count: 24, color: 'border-zinc-200 dark:border-zinc-700', icon: <ChatIcon /> },
  },
  {
    id: '4',
    type: 'pipeline',
    position: { x: 540, y: 80 },
    data: { label: 'Offer', count: 8, color: 'border-zinc-200 dark:border-zinc-700', icon: <DocumentIcon /> },
  },
  {
    id: '5',
    type: 'pipeline',
    position: { x: 720, y: 80 },
    data: { label: 'Hired', count: 5, color: 'border-violet-300 dark:border-violet-800/50', icon: <CheckCircleIcon /> },
  },
]

const initialEdges: Edge[] = [
  { id: 'e1-2', source: '1', target: '2', style: { stroke: '#3f3f46', strokeWidth: 1.5 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#3f3f46', width: 16, height: 16 } },
  { id: 'e2-3', source: '2', target: '3', style: { stroke: '#3f3f46', strokeWidth: 1.5 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#3f3f46', width: 16, height: 16 } },
  { id: 'e3-4', source: '3', target: '4', style: { stroke: '#3f3f46', strokeWidth: 1.5 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#3f3f46', width: 16, height: 16 } },
  { id: 'e4-5', source: '4', target: '5', style: { stroke: '#3f3f46', strokeWidth: 1.5 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#3f3f46', width: 16, height: 16 } },
]

export default function HiringPipelineFlow() {
  const [nodes] = useNodesState(initialNodes)
  const [edges] = useEdgesState(initialEdges)

  return (
    <div className="w-full h-[220px] rounded-xl overflow-hidden bg-white/80 dark:bg-zinc-900/40 border border-zinc-200 dark:border-zinc-800/60">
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
        <Background color="#27272a" gap={24} size={1} />
      </ReactFlow>
    </div>
  )
}
