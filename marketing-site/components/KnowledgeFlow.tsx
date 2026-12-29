'use client'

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

// Icons
const DraftIcon = () => (
    <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M4.23 14.93L3.23 19.33A1.2 1.2 0 0 0 3.23 19.87A1.2 1.2 0 0 0 3.76 20.62A1.2 1.2 0 0 0 4.67 20.77L9.07 19.77A1.2 1.2 0 0 0 9.65 19.45L19.65 9.45Q20.6 8.5 20.6 7.4Q20.6 6.3 19.65 5.35L18.65 4.35Q16.6 2.3 14.55 4.35L4.55 14.35A1.2 1.2 0 0 0 4.23 14.93ZM17.2 10L14 6.8A.85 .85 0 0 0 12.8 6.8A.85 .85 0 0 0 12.8 8L16 11.2A.85 .85 0 0 0 17.2 11.2A.85 .85 0 0 0 17.2 10Z" /></svg>
)

const CollabIcon = () => (
    <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M13.82 8.93A3.44 3.44 0 0 0 16.2 9.88A3.44 3.44 0 0 0 18.63 8.87A3.44 3.44 0 0 0 19.64 6.44A3.44 3.44 0 0 0 18.63 4.01A3.44 3.44 0 0 0 16.2 3A3.44 3.44 0 0 0 13.77 4.01A3.44 3.44 0 0 0 13.38 4.47Q14.09 5.68 14.09 7.19Q14.09 8.11 13.82 8.93ZM8.6 11.18A3.99 3.99 0 0 1 4.61 7.19A3.99 3.99 0 0 1 8.6 3.2A3.99 3.99 0 0 1 12.59 7.19A3.99 3.99 0 0 1 8.6 11.18ZM18.41 18.74L16.97 18.74Q17.13 17.94 17.13 16.98Q17.13 14.01 15.63 12.51Q14.57 11.45 12.77 11.14C13.13 11.07 13.54 11.04 13.99 11.04L18.41 11.04C21.11 11.04 22.27 12.19 22.27 14.89C22.27 17.59 21.11 18.74 18.41 18.74ZM6.03 12.51L11.16 12.51C14.29 12.51 15.63 13.85 15.63 16.98C15.63 20.1 14.29 21.44 11.16 21.44L6.03 21.44C2.91 21.44 1.57 20.1 1.57 16.98C1.57 13.85 2.91 12.51 6.03 12.51Z" /></svg>
)

const CloudIcon = () => (
    <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M11.19 2.39L6.19 7.39A1.15 1.15 0 0 0 5.85 8.2A1.15 1.15 0 0 0 6.19 9.01A1.15 1.15 0 0 0 7.81 9.01L10.85 5.98L10.85 15.4A1.15 1.15 0 0 0 12 16.55A1.15 1.15 0 0 0 13.15 15.4L13.15 5.98L16.19 9.01A1.15 1.15 0 0 0 17.81 9.01A1.15 1.15 0 0 0 18.15 8.2A1.15 1.15 0 0 0 17.81 7.39L12.81 2.39A1.15 1.15 0 0 0 12 2.05A1.15 1.15 0 0 0 11.19 2.39ZM5.15 18L5.15 16.4A1.15 1.15 0 0 0 4 15.25A1.15 1.15 0 0 0 2.85 16.4L2.85 18Q2.85 21.75 6.6 21.75L17.4 21.75Q19.18 21.75 20.16 20.76Q21.15 19.78 21.15 18L21.15 16.4A1.15 1.15 0 0 0 20 15.25A1.15 1.15 0 0 0 18.85 16.4L18.85 18Q18.85 19.45 17.4 19.45L6.6 19.45Q5.78 19.45 5.46 19.14Q5.15 18.82 5.15 18Z" /></svg>
)

const GlobeIcon = () => (
    <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M2.03 11.2A10 10 0 0 1 10.92 2.06Q7.97 5.89 7.77 11.2L2.03 11.2ZM13.08 2.06A10 10 0 0 1 21.97 11.2L16.23 11.2Q16.03 5.89 13.08 2.06ZM14.63 11.2L9.37 11.2Q9.56 6.61 12 3.29Q14.44 6.61 14.63 11.2ZM10.92 21.94A10 10 0 0 1 2.03 12.8L7.77 12.8Q7.97 18.11 10.92 21.94ZM9.37 12.8Q9.56 17.39 12 20.71Q14.44 17.39 14.63 12.8L9.37 12.8ZM21.97 12.8A10 10 0 0 1 13.08 21.94Q16.03 18.11 16.23 12.8L21.97 12.8Z" /></svg>
)

const KnowledgeNode = ({ data }: { data: { label: string; subtext: string; color: string; icon: React.ReactNode } }) => {
    return (
        <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, ease: "easeOut" }}
            className={`px-5 py-3.5 rounded-xl border ${data.color} bg-white dark:bg-zinc-900 min-w-[140px] shadow-sm dark:shadow-none`}
        >
            <div className="flex items-center gap-3">
                <div className="text-zinc-500 dark:text-zinc-400 p-1.5 bg-zinc-100 dark:bg-zinc-800 rounded-lg">{data.icon}</div>
                <div>
                    <div className="font-medium text-zinc-900 dark:text-white text-sm">{data.label}</div>
                    <div className="text-xs text-zinc-500">{data.subtext}</div>
                </div>
            </div>
        </motion.div>
    )
}

const nodeTypes = {
    knowledge: KnowledgeNode,
}

const initialNodes: Node[] = [
    {
        id: '1',
        type: 'knowledge',
        position: { x: 0, y: 80 },
        data: { label: 'Draft', subtext: 'Private mode', color: 'border-zinc-200 dark:border-zinc-700', icon: <DraftIcon /> },
    },
    {
        id: '2',
        type: 'knowledge',
        position: { x: 200, y: 80 },
        data: { label: 'Collaborate', subtext: 'Multi-player', color: 'border-zinc-200 dark:border-zinc-700', icon: <CollabIcon /> },
    },
    {
        id: '3',
        type: 'knowledge',
        position: { x: 400, y: 80 },
        data: { label: 'Approve', subtext: 'Version lock', color: 'border-zinc-200 dark:border-zinc-700', icon: <CloudIcon /> },
    },
    {
        id: '4',
        type: 'knowledge',
        position: { x: 600, y: 80 },
        data: { label: 'Publish', subtext: 'Team accessible', color: 'border-blue-300 dark:border-blue-800/50', icon: <GlobeIcon /> },
    },
]

// Animated edges with blue color
const initialEdges: Edge[] = [
    { id: 'e1-2', source: '1', target: '2', animated: true, style: { stroke: '#3b82f6', strokeWidth: 1.5 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#3b82f6', width: 16, height: 16 } },
    { id: 'e2-3', source: '2', target: '3', animated: true, style: { stroke: '#3b82f6', strokeWidth: 1.5 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#3b82f6', width: 16, height: 16 } },
    { id: 'e3-4', source: '3', target: '4', animated: true, style: { stroke: '#3b82f6', strokeWidth: 1.5 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#3b82f6', width: 16, height: 16 } },
]

export default function KnowledgeFlow() {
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
                <Background color="#3b82f6" gap={30} size={1} className="opacity-10" />
            </ReactFlow>
        </div>
    )
}
