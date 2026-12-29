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
const BookIcon = () => (
    <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M11.63 5.1Q7.83 2.44 2.99 4.38A1.1 1.1 0 0 0 2.3 5.4L2.3 19A1.1 1.1 0 0 0 2.38 19.41A1.1 1.1 0 0 0 2.97 20.01A1.1 1.1 0 0 0 3.81 20.02Q7.55 18.53 10.37 20.5A1.1 1.1 0 0 0 11 20.7A1.1 1.1 0 0 0 12 20.06A1.1 1.1 0 0 0 13 20.7A1.1 1.1 0 0 0 13.63 20.5Q16.45 18.53 20.19 20.02A1.1 1.1 0 0 0 21.62 19.41A1.1 1.1 0 0 0 21.7 19L21.7 5.4A1.1 1.1 0 0 0 21.01 4.38Q16.17 2.44 12.37 5.1A1.1 1.1 0 0 0 12 5.54A1.1 1.1 0 0 0 11.63 5.1Z" /></svg>
)

const PlayIcon = () => (
    <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M5.6 5.4A2 2 0 0 1 5.89 4.36A2 2 0 0 1 8.64 3.69L19.44 10.29A2 2 0 0 1 20.11 10.96A2 2 0 0 1 19.44 13.71L8.64 20.31A2 2 0 0 1 7.6 20.6A2 2 0 0 1 5.6 18.6L5.6 5.4Z" /></svg>
)

const QuizIcon = () => (
    <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M2 12A10 10 0 0 0 12 22A10 10 0 0 0 22 12A10 10 0 0 0 12 2A10 10 0 0 0 2 12ZM12 5.75Q8.15 5.75 8.15 9.4A1.05 1.05 0 0 0 9.2 10.45A1.05 1.05 0 0 0 10.25 9.4Q10.25 7.85 12 7.85Q13.75 7.85 13.75 9.3Q13.75 9.83 12.75 10.56Q10.95 11.88 10.95 13.4A1.05 1.05 0 0 0 11.26 14.14A1.05 1.05 0 0 0 12 14.45A1.05 1.05 0 0 0 13.05 13.4Q13.05 12.94 13.99 12.25Q15.85 10.9 15.85 9.3Q15.85 5.75 12 5.75ZM13.05 17L13.05 16.9A1.05 1.05 0 0 0 12 15.85A1.05 1.05 0 0 0 10.95 16.9L10.95 17A1.05 1.05 0 0 0 12 18.05A1.05 1.05 0 0 0 13.05 17Z" /></svg>
)

const AwardIcon = () => (
    <svg viewBox="0 0 24 24" fill="currentColor" className="suite-glyph w-5 h-5"><path fillRule="evenodd" d="M16.4 2.9L7.6 2.9A1.1 1.1 0 0 0 6.5 4L6.5 5.1A.95 .95 0 0 0 5.6 4.45L3.6 4.45A.95 .95 0 0 0 2.65 5.34Q2.29 11.18 6.84 11.94A.95 .95 0 0 0 6.93 11.95Q7.86 14.42 10.8 14.82L10.8 18A1.2 1.2 0 0 0 11.52 19.1L8 19.1A1.3 1.3 0 0 0 6.7 20.4A1.3 1.3 0 0 0 8 21.7L16 21.7A1.3 1.3 0 0 0 17.3 20.4A1.3 1.3 0 0 0 16 19.1L12.48 19.1A1.2 1.2 0 0 0 13.2 18L13.2 14.82Q16.14 14.42 17.07 11.95A.95 .95 0 0 0 17.16 11.94Q21.71 11.18 21.35 5.34A.95 .95 0 0 0 20.4 4.45L18.4 4.45A.95 .95 0 0 0 17.5 5.1L17.5 4A1.1 1.1 0 0 0 16.4 2.9ZM5.6 6.35A.95 .95 0 0 0 6.5 5.7L6.5 9.2Q6.5 9.56 6.52 9.9Q4.6 9.2 4.53 6.35L5.6 6.35ZM19.47 6.35Q19.4 9.2 17.48 9.9Q17.5 9.56 17.5 9.2L17.5 5.7A.95 .95 0 0 0 18.4 6.35L19.47 6.35Z" /></svg>
)

const LearningNode = ({ data }: { data: { label: string; subtext: string; color: string; icon: React.ReactNode } }) => {
    return (
        <motion.div
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.5, ease: "backOut" }}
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
    learning: LearningNode,
}

const initialNodes: Node[] = [
    {
        id: '1',
        type: 'learning',
        position: { x: 0, y: 80 },
        data: { label: 'Enroll', subtext: 'Auto-assigned', color: 'border-zinc-200 dark:border-zinc-700', icon: <BookIcon /> },
    },
    {
        id: '2',
        type: 'learning',
        position: { x: 200, y: 80 },
        data: { label: 'Modules', subtext: 'Interactive video', color: 'border-zinc-200 dark:border-zinc-700', icon: <PlayIcon /> },
    },
    {
        id: '3',
        type: 'learning',
        position: { x: 400, y: 80 },
        data: { label: 'Assessment', subtext: '80% pass rate', color: 'border-zinc-200 dark:border-zinc-700', icon: <QuizIcon /> },
    },
    {
        id: '4',
        type: 'learning',
        position: { x: 600, y: 80 },
        data: { label: 'Certified', subtext: 'Compliance met', color: 'border-sky-300 dark:border-sky-800/50', icon: <AwardIcon /> },
    },
]

const initialEdges: Edge[] = [
    { id: 'e1-2', source: '1', target: '2', animated: true, style: { stroke: '#0ea5e9', strokeWidth: 1.5 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#0ea5e9', width: 16, height: 16 } },
    { id: 'e2-3', source: '2', target: '3', animated: true, style: { stroke: '#0ea5e9', strokeWidth: 1.5 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#0ea5e9', width: 16, height: 16 } },
    { id: 'e3-4', source: '3', target: '4', animated: true, style: { stroke: '#0ea5e9', strokeWidth: 1.5 }, markerEnd: { type: MarkerType.ArrowClosed, color: '#0ea5e9', width: 16, height: 16 } },
]

export default function LearningFlow() {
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
                <Background color="#0ea5e9" gap={30} size={1} className="opacity-10" />
            </ReactFlow>
        </div>
    )
}
