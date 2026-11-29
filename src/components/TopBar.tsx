import React from 'react';
import { Save } from 'lucide-react';

interface TopBarProps {
  stepTitle: string;
  activeProfileName?: string | null;
  canQuickSaveProfile: boolean;
  savingProfile: boolean;
  hasUnsavedProfileChanges: boolean;
  onQuickSaveProfile: () => void;
  onGenerateClick: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  stepTitle,
  activeProfileName,
  canQuickSaveProfile,
  savingProfile,
  hasUnsavedProfileChanges,
  onQuickSaveProfile,
  onGenerateClick,
}) => {
  return (
    <header className="flex h-16 shrink-0 items-center justify-between gap-4 border-b border-white/[0.08] bg-[#0C1018] px-4 sm:px-6 lg:px-8">
      {/* Contextual Breadcrumb (Mobile shows brand + step; Desktop shows workspace breadcrumb) */}
      <div className="flex min-w-0 items-center gap-2 text-sm">
        <a
          href="/configure"
          className="lg:hidden font-display text-base font-semibold tracking-tight text-white whitespace-nowrap shrink-0"
        >
          StreamHub Lite
        </a>
        <span aria-hidden="true" className="lg:hidden text-slate-600">/</span>

        <span className="hidden lg:inline text-slate-500 whitespace-nowrap">
          Workspace
        </span>
        <span aria-hidden="true" className="hidden lg:inline text-slate-600">/</span>

        {activeProfileName && (
          <>
            <span className="hidden sm:inline max-w-[180px] truncate text-slate-400">
              {activeProfileName}
            </span>
            <span aria-hidden="true" className="hidden sm:inline text-slate-600">/</span>
          </>
        )}

        <span className="truncate font-medium text-slate-100">
          {stepTitle}
        </span>
      </div>

      {/* Primary Workspace Actions (max 2, single-line) */}
      <div className="flex items-center gap-2.5 shrink-0">
        {canQuickSaveProfile && (
          <button
            type="button"
            disabled={savingProfile}
            onClick={onQuickSaveProfile}
            className={`flex min-h-[38px] items-center gap-1.5 rounded-lg border px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
              hasUnsavedProfileChanges
                ? 'border-amber-500/45 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                : 'border-white/[0.12] bg-[#121826] text-slate-200 hover:border-white/25 hover:text-white'
            }`}
          >
            <Save className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{savingProfile ? 'Salvando...' : 'Salvar Perfil'}</span>
          </button>
        )}

        <button
          type="button"
          onClick={onGenerateClick}
          className="min-h-[38px] rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0C1018] whitespace-nowrap shrink-0 cursor-pointer"
        >
          Gerar Link
        </button>
      </div>
    </header>
  );
};
