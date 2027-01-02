import React from 'react';
import {
  AlertTriangle,
  Check,
  CloudOff,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import type { SaveStatus } from '../../types';

interface SaveStatusIndicatorProps {
  status: SaveStatus;
  errorMessage?: string | null;
  onRetry?: () => void;
}

export const SaveStatusIndicator: React.FC<SaveStatusIndicatorProps> = ({
  status,
  errorMessage,
  onRetry,
}) => {
  const config: Record<
    SaveStatus,
    { label: string; shortLabel: string; icon: React.ReactNode; cls: string }
  > = {
    idle: {
      label: 'Saved',
      shortLabel: 'Saved',
      icon: <Check className="h-3.5 w-3.5 shrink-0" />,
      cls: 'text-slate-400 dark:text-slate-500',
    },
    saving: {
      label: 'Saved',
      shortLabel: 'Saved',
      icon: <Check className="h-3.5 w-3.5 shrink-0" />,
      cls: 'text-slate-400 dark:text-slate-500',
    },
    saved: {
      label: 'Saved',
      shortLabel: 'Saved',
      icon: <Check className="h-3.5 w-3.5 shrink-0" />,
      cls: 'text-slate-500 dark:text-slate-400',
    },
    offline_saved: {
      label: 'Offline',
      shortLabel: 'Offline',
      icon: <CloudOff className="h-3.5 w-3.5 shrink-0" />,
      cls: 'text-amber-700 dark:text-amber-400',
    },
    waiting_sync: {
      label: 'Offline',
      shortLabel: 'Offline',
      icon: <RefreshCw className="h-3.5 w-3.5 shrink-0" />,
      cls: 'text-slate-500 dark:text-slate-400',
    },
    sync_complete: {
      label: 'Synced',
      shortLabel: 'Synced',
      icon: <Check className="h-3.5 w-3.5 shrink-0" />,
      cls: 'text-emerald-700 dark:text-emerald-400',
    },
    storage_warning: {
      label: 'Storage warning',
      shortLabel: 'Storage',
      icon: <AlertTriangle className="h-3.5 w-3.5 shrink-0" />,
      cls: 'text-amber-700 dark:text-amber-400',
    },
    error: {
      label: 'Save failed',
      shortLabel: 'Error',
      icon: <XCircle className="h-3.5 w-3.5 shrink-0" />,
      cls: 'text-red-700 dark:text-red-400',
    },
  };

  const current = config[status];

  return (
    <div
      className={`flex items-center gap-1 text-[11px] font-medium whitespace-nowrap shrink-0 sm:text-xs ${current.cls}`}
      title={errorMessage || current.label}
      aria-live="polite"
    >
      {current.icon}
      <span className="sm:hidden">{current.shortLabel}</span>
      <span className="hidden sm:inline">{current.label}</span>
      {status === 'error' && onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="ml-1 underline hover:no-underline"
        >
          Retry
        </button>
      )}
    </div>
  );
};
