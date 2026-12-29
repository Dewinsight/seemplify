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
const UserIcon = () => (
    <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M8.97 9.51A4.28 4.28 0 0 1 7.72 6.48A4.28 4.28 0 0 1 8.97 3.45A4.28 4.28 0 0 1 12 2.2A4.28 4.28 0 0 1 15.03 3.45A4.28 4.28 0 0 1 16.28 6.48A4.28 4.28 0 0 1 15.03 9.51A4.28 4.28 0 0 1 12 10.76A4.28 4.28 0 0 1 8.97 9.51ZM14.75 12.2C18.11 12.2 19.55 13.63 19.55 16.99C19.55 20.35 18.11 21.78 14.75 21.78L9.25 21.78C5.89 21.78 4.45 20.35 4.45 16.99C4.45 13.63 5.89 12.2 9.25 12.2L14.75 12.2Z" /></svg>
)

const BrainIcon = () => (
    <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M10 2.8L10 5L14 5L14 2.8A1 1 0 0 1 15 1.8A1 1 0 0 1 16 2.8L16 5A1 1 0 0 1 16 5.09C17.71 5.37 18.63 6.29 18.91 8A1 1 0 0 1 19 8L21.2 8A1 1 0 0 1 22.2 9A1 1 0 0 1 21.2 10L19 10L19 14L21.2 14A1 1 0 0 1 22.2 15A1 1 0 0 1 21.2 16L19 16A1 1 0 0 1 18.91 16C18.63 17.71 17.71 18.63 16 18.91A1 1 0 0 1 16 19L16 21.2A1 1 0 0 1 15 22.2A1 1 0 0 1 14 21.2L14 19L10 19L10 21.2A1 1 0 0 1 9 22.2A1 1 0 0 1 8 21.2L8 19A1 1 0 0 1 8 18.91C6.29 18.63 5.37 17.71 5.09 16A1 1 0 0 1 5 16L2.8 16A1 1 0 0 1 1.8 15A1 1 0 0 1 2.8 14L5 14L5 10L2.8 10A1 1 0 0 1 1.8 9A1 1 0 0 1 2.8 8L5 8A1 1 0 0 1 5.09 8C5.37 6.3 6.3 5.37 8 5.09A1 1 0 0 1 8 5L8 2.8A1 1 0 0 1 9 1.8A1 1 0 0 1 10 2.8ZM10.85 14L10.85 10A1.05 1.05 0 0 0 9.8 8.95A1.05 1.05 0 0 0 8.75 10L8.75 14A1.05 1.05 0 0 0 9.8 15.05A1.05 1.05 0 0 0 10.85 14ZM15.25 14L15.25 10A1.05 1.05 0 0 0 14.2 8.95A1.05 1.05 0 0 0 13.15 10L13.15 14A1.05 1.05 0 0 0 14.2 15.05A1.05 1.05 0 0 0 15.25 14Z" /></svg>
)

const DataIcon = () => (
    <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M4 6C4 3.6 7.4 2.4 12 2.4C16.6 2.4 20 3.6 20 6L20 8.15A.85 .85 0 0 0 19.4 8.4Q17.05 10.75 12 10.75Q6.95 10.75 4.6 8.4A.85 .85 0 0 0 4 8.15L4 6ZM12 12.45Q17.17 12.45 20 10.14L20 13.95A.85 .85 0 0 0 19.4 14.2Q17.05 16.55 12 16.55Q6.95 16.55 4.6 14.2A.85 .85 0 0 0 4 13.95L4 10.14Q6.83 12.45 12 12.45ZM12 18.25Q17.17 18.25 20 15.94L20 18C20 20.4 16.6 21.6 12 21.6C7.4 21.6 4 20.4 4 18L4 15.94Q6.83 18.25 12 18.25Z" /></svg>
)

const SparklesIcon = () => (
    <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M17.29 4.16Q15.22 2.1 12 2.1Q8.78 2.1 6.71 4.16Q4.7 6.18 4.7 9.2Q4.7 11.91 7.17 14.8Q7.96 15.72 8.1 16.84A.3 .3 0 0 0 8.4 17.1L15.6 17.1A.3 .3 0 0 0 15.9 16.84Q16.04 15.72 16.83 14.8Q19.3 11.91 19.3 9.2Q19.3 6.18 17.29 4.16ZM14.2 19.15A1.25 1.25 0 0 1 15.45 20.4A1.25 1.25 0 0 1 14.2 21.65L9.8 21.65A1.25 1.25 0 0 1 8.55 20.4A1.25 1.25 0 0 1 9.8 19.15L14.2 19.15Z" /></svg>
)

const ChatNode = ({ data }: { data: { label: string; subtext: string; color: string; icon: React.ReactNode } }) => {
    return (
        <motion.div
            initial={{ opacity: 0, scale: 0.5 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.4, ease: "backOut" }}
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
    chat: ChatNode,
}

const initialNodes: Node[] = [
    {
        id: '1',
        type: 'chat',
        position: { x: 0, y: 80 },
        data: { label: 'Query', subtext: 'Natural language', color: 'border-zinc-200 dark:border-zinc-700', icon: <UserIcon /> },
    },
    {
        id: '2',
        type: 'chat',
        position: { x: 200, y: 80 },
        data: { label: 'LLM Processor', subtext: 'Intent analysis', color: 'border-zinc-200 dark:border-zinc-700', icon: <BrainIcon /> },
    },
    {
        id: '3',
        type: 'chat',
        position: { x: 400, y: 80 },
        data: { label: 'Retrieval', subtext: 'Internal docs', color: 'border-zinc-200 dark:border-zinc-700', icon: <DataIcon /> },
    },
    {
        id: '4',
        type: 'chat',
        position: { x: 600, y: 80 },
        data: { label: 'Response', subtext: 'Actionable insight', color: 'border-violet-300 dark:border-violet-800/50', icon: <SparklesIcon /> },
    },
]

// Animated edges with violet color
const initialEdges: Edge[] = [
    { id: 'e1-2', source: '1', target: '2', animated: true, style: { stroke: '#a78bfa', strokeWidth: 1.5 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#a78bfa', width: 16, height: 16 } },
    { id: 'e2-3', source: '2', target: '3', animated: true, style: { stroke: '#a78bfa', strokeWidth: 1.5 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#a78bfa', width: 16, height: 16 } },
    { id: 'e3-4', source: '3', target: '4', animated: true, style: { stroke: '#a78bfa', strokeWidth: 1.5 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#a78bfa', width: 16, height: 16 } },
]

export default function ChatFlow() {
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
                <Background color="#a78bfa" gap={30} size={1} className="opacity-10" />
            </ReactFlow>
        </div>
    )
}
