import React from 'react';
import {
  AlertTriangle,
  Check,
  CloudOff,
  Loader2,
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
      label: 'Ready',
      shortLabel: 'Ready',
      icon: <Check className="h-3.5 w-3.5 shrink-0" />,
      cls: 'text-slate-500 dark:text-slate-400',
    },
    saving: {
      label: 'Saving...',
      shortLabel: 'Saving',
      icon: <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />,
      cls: 'text-blue-700 dark:text-blue-400',
    },
    saved: {
      label: 'Saved locally',
      shortLabel: 'Saved',
      icon: <Check className="h-3.5 w-3.5 shrink-0" />,
      cls: 'text-emerald-700 dark:text-emerald-400',
    },
    offline_saved: {
      label: 'Offline — changes saved',
      shortLabel: 'Offline',
      icon: <CloudOff className="h-3.5 w-3.5 shrink-0" />,
      cls: 'text-amber-700 dark:text-amber-400',
    },
    waiting_sync: {
      label: 'Waiting to sync',
      shortLabel: 'Syncing',
      icon: <RefreshCw className="h-3.5 w-3.5 shrink-0" />,
      cls: 'text-slate-600 dark:text-slate-300',
    },
    sync_complete: {
      label: 'Sync complete',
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
