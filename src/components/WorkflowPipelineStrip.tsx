import React from 'react';
import { ChevronRight, Layers, Link2, Plug, SlidersHorizontal } from 'lucide-react';
import type { WorkflowStepId } from './WorkflowSidebar.tsx';

export interface PipelineNodeSummary {
  id: WorkflowStepId;
  title: string;
  primaryMetric: string;
  secondaryMeta: string;
  state: 'ready' | 'attention' | 'idle';
}

interface WorkflowPipelineStripProps {
  nodes: PipelineNodeSummary[];
  activeStep: WorkflowStepId;
  onSelectStep: (step: WorkflowStepId) => void;
}

function getNodeIcon(id: WorkflowStepId) {
  switch (id) {
    case 'addons':
      return Plug;
    case 'catalogs':
      return Layers;
    case 'filters':
      return SlidersHorizontal;
    default:
      return Link2;
  }
}

export const WorkflowPipelineStrip: React.FC<WorkflowPipelineStripProps> = ({
  nodes,
  activeStep,
  onSelectStep,
}) => {
  return (
    <div
      aria-label="Visão geral do pipeline"
      className="hidden md:grid md:grid-cols-2 gap-2.5 xl:flex xl:items-stretch xl:gap-0"
    >
      {nodes.map((node, idx) => {
        const Icon = getNodeIcon(node.id);
        const isActive = node.id === activeStep;
        const isLast = idx === nodes.length - 1;

        return (
          <React.Fragment key={node.id}>
            <button
              type="button"
              onClick={() => onSelectStep(node.id)}
              className={`group flex flex-1 min-w-0 items-center gap-3 rounded-xl border px-4 py-3 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                isActive
                  ? 'border-blue-500/60 bg-[#121A2B]'
                  : 'border-white/[0.08] bg-[#10151F] hover:border-white/[0.18] hover:bg-[#131926]'
              }`}
            >
              <span
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border transition-colors ${
                  isActive
                    ? 'border-blue-500/50 bg-blue-500/15 text-blue-300'
                    : node.state === 'ready'
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                      : node.state === 'attention'
                        ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                        : 'border-white/[0.08] bg-[#0B0F17] text-slate-400'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
              </span>

              <span className="min-w-0 flex-1">
                <span className="block text-xs text-slate-400 truncate">
                  {node.title}
                </span>
                <span className="mt-0.5 block text-sm font-semibold text-white truncate tabular-nums">
                  {node.primaryMetric}
                </span>
                <span className="block text-[11px] text-slate-500 truncate tabular-nums">
                  {node.secondaryMeta}
                </span>
              </span>
            </button>

            {!isLast && (
              <div
                aria-hidden="true"
                className="hidden xl:flex items-center px-1.5 text-slate-600 shrink-0"
              >
                <span className="h-px w-3 bg-white/[0.12]" />
                <ChevronRight className="h-3.5 w-3.5 -mx-0.5 text-slate-500" />
                <span className="h-px w-2 bg-white/[0.12]" />
              </div>
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
};
