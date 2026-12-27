import React, { useEffect } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

export interface ToastItem {
  id: string;
  message: string;
  type?: 'info' | 'success' | 'error';
}

interface ToastContainerProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

export const ToastContainer: React.FC<ToastContainerProps> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;

  return (
    <div
      className="fixed bottom-20 left-4 right-4 z-[80] flex flex-col items-center gap-2 pointer-events-none md:bottom-6 md:left-auto md:right-6 md:items-end"
      role="status"
      aria-live="polite"
    >
      {toasts.map((t) => (
        <ToastCard key={t.id} toast={t} onDismiss={onDismiss} />
      ))}
    </div>
  );
};

const ToastCard: React.FC<{ toast: ToastItem; onDismiss: (id: string) => void }> = ({
  toast,
  onDismiss,
}) => {
  useEffect(() => {
    const id = window.setTimeout(() => onDismiss(toast.id), 3800);
    return () => window.clearTimeout(id);
  }, [toast.id, onDismiss]);

  const icon =
    toast.type === 'success' ? (
      <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
    ) : toast.type === 'error' ? (
      <AlertCircle className="h-4 w-4 text-red-600 dark:text-red-400 shrink-0" />
    ) : (
      <Info className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
    );

  return (
    <div className="animate-nw-toast pointer-events-auto flex max-w-sm items-center gap-3 rounded-xl border border-slate-200/90 bg-white/95 px-4 py-3 text-sm text-slate-900 shadow-lg backdrop-blur-sm dark:border-slate-700 dark:bg-slate-800/95 dark:text-slate-100">
      {icon}
      <span className="leading-snug">{toast.message}</span>
      <button
        type="button"
        onClick={() => onDismiss(toast.id)}
        aria-label="Dismiss notification"
        className="ml-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 active:scale-95 dark:hover:bg-slate-700 dark:hover:text-slate-200"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
};
