import React, { useState } from 'react';
import type { User } from 'firebase/auth';
import {
  Check,
  Cloud,
  Layers,
  Link2,
  LogIn,
  LogOut,
  Plug,
  SlidersHorizontal,
} from 'lucide-react';

export type WorkflowStepId = 'addons' | 'catalogs' | 'filters' | 'profiles' | 'deploy';

export interface WorkflowStepItem {
  id: WorkflowStepId;
  index: string;
  label: string;
  shortLabel: string;
  summary: string;
  completed: boolean;
  warning?: boolean;
}

interface WorkflowSidebarProps {
  steps: WorkflowStepItem[];
  activeStep: WorkflowStepId;
  onSelectStep: (step: WorkflowStepId) => void;
  user: User | null;
  authLoading: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  renderMode?: 'rail' | 'mobile' | 'both';
}

function getStepIcon(id: WorkflowStepId) {
  switch (id) {
    case 'addons':
      return Plug;
    case 'catalogs':
      return Layers;
    case 'filters':
      return SlidersHorizontal;
    case 'profiles':
      return Cloud;
    case 'deploy':
      return Link2;
  }
}

function getUserInitials(user: User): string {
  const source = user.displayName || user.email || 'US';
  const parts = source.trim().split(/[\s@]+/).filter(Boolean);
  if (parts.length === 0) return 'US';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export const WorkflowSidebar: React.FC<WorkflowSidebarProps> = ({
  steps,
  activeStep,
  onSelectStep,
  user,
  authLoading,
  onSignIn,
  onSignOut,
  renderMode = 'both',
}) => {
  const [avatarFailed, setAvatarFailed] = useState(false);
  const showRail = renderMode === 'both' || renderMode === 'rail';
  const showMobile = renderMode === 'both' || renderMode === 'mobile';

  return (
    <>
      {/* Desktop Left Workflow Rail */}
      {showRail && (
      <aside
        aria-label="Etapas do fluxo"
        className="hidden lg:flex lg:w-[268px] lg:shrink-0 lg:flex-col border-r border-white/[0.08] bg-[#0C1018]"
      >
        {/* Brand */}
        <div className="flex h-16 items-center border-b border-white/[0.07] px-5">
          <a
            href="/configure"
            className="flex items-center gap-2.5 font-display text-lg font-semibold tracking-tight text-white whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded-md"
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
              className="text-blue-500 shrink-0"
            >
              <rect x="3" y="4" width="18" height="16" rx="3" stroke="currentColor" strokeWidth="1.75" />
              <path d="M10 9.25L15.5 12L10 14.75V9.25Z" fill="currentColor" />
            </svg>
            <span>StreamHub Lite</span>
          </a>
        </div>

        {/* Vertical Stepper */}
        <nav aria-label="Etapas de configuração" className="flex-1 overflow-y-auto px-3 py-5">
          <p className="px-2.5 text-xs font-medium text-slate-500 mb-3">
            Fluxo de configuração
          </p>

          <ol className="relative space-y-1">
            {steps.map((step, idx) => {
              const Icon = getStepIcon(step.id);
              const isActive = step.id === activeStep;
              const isLast = idx === steps.length - 1;

              return (
                <li key={step.id} className="relative">
                  {!isLast && (
                    <span
                      aria-hidden="true"
                      className={`pointer-events-none absolute left-[23px] top-[40px] bottom-[-6px] w-px ${
                        step.completed ? 'bg-blue-500/35' : 'bg-white/[0.07]'
                      }`}
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => onSelectStep(step.id)}
                    aria-current={isActive ? 'step' : undefined}
                    className={`group relative flex w-full items-start gap-3 rounded-lg px-2.5 py-2.5 text-left transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                      isActive
                        ? 'bg-blue-500/[0.11] text-white'
                        : 'text-slate-400 hover:bg-white/[0.03] hover:text-slate-200'
                    }`}
                  >
                    <span
                      className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border text-xs font-mono transition-colors ${
                        isActive
                          ? 'border-blue-500/60 bg-blue-600 text-white'
                          : step.completed
                            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                            : 'border-white/[0.1] bg-[#121826] text-slate-400 group-hover:border-white/20 group-hover:text-slate-200'
                      }`}
                    >
                      {step.completed && !isActive ? (
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </span>

                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-medium leading-tight">
                          {step.label}
                        </span>
                        <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
                          {step.index}
                        </span>
                      </span>
                      <span
                        className={`mt-0.5 block truncate text-xs tabular-nums ${
                          step.warning
                            ? 'text-amber-300/90'
                            : isActive
                              ? 'text-blue-200/80'
                              : 'text-slate-500'
                        }`}
                      >
                        {step.summary}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>

        {/* Account Anchor */}
        <div className="border-t border-white/[0.07] p-4">
          {authLoading ? (
            <p className="text-xs text-slate-500 px-1">Verificando sessão...</p>
          ) : !user ? (
            <button
              type="button"
              onClick={onSignIn}
              className="flex min-h-[40px] w-full items-center justify-center gap-2 rounded-lg border border-white/[0.12] bg-[#121826] px-3.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-blue-500/50 hover:bg-blue-600/15 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 whitespace-nowrap cursor-pointer"
            >
              <LogIn className="h-3.5 w-3.5 text-blue-400 shrink-0" aria-hidden="true" />
              <span>Entrar com Google</span>
            </button>
          ) : (
            <div className="flex items-center justify-between gap-2.5">
              <button
                type="button"
                onClick={() => onSelectStep('profiles')}
                className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg p-1 text-left hover:bg-white/[0.03] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                <div className="h-8 w-8 shrink-0 overflow-hidden rounded-md border border-white/[0.1] bg-[#121826] flex items-center justify-center">
                  {user.photoURL && !avatarFailed ? (
                    <img
                      src={user.photoURL}
                      alt={user.displayName || 'Avatar do usuário'}
                      referrerPolicy="no-referrer"
                      onError={() => setAvatarFailed(true)}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span className="font-display text-xs font-semibold text-slate-200">
                      {getUserInitials(user)}
                    </span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium text-slate-100">
                    {user.displayName || 'Minha Conta'}
                  </p>
                  <p className="truncate text-[11px] text-slate-500">
                    {user.email}
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={onSignOut}
                aria-label="Sair da conta"
                title="Sair da conta"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-transparent text-slate-400 hover:border-white/[0.1] hover:bg-white/[0.04] hover:text-white transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </aside>
      )}

      {/* Mobile / Tablet Compact Horizontal Stepper */}
      {showMobile && (
      <nav
        aria-label="Etapas do fluxo"
        className="lg:hidden border-b border-white/[0.08] bg-[#0C1018] px-3 py-2 overflow-x-auto"
      >
        <ol className="flex items-center gap-1.5 min-w-max">
          {steps.map((step) => {
            const isActive = step.id === activeStep;
            return (
              <li key={step.id}>
                <button
                  type="button"
                  onClick={() => onSelectStep(step.id)}
                  aria-current={isActive ? 'step' : undefined}
                  className={`flex min-h-[38px] items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                    isActive
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-200'
                  }`}
                >
                  <span className="font-mono text-[11px] opacity-80">{step.index}</span>
                  <span>{step.shortLabel}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>
      )}
    </>
  );
};
