import React, { useEffect } from 'react';
import { X } from 'lucide-react';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  maxWidth?: string;
  footer?: React.ReactNode;
}

export const Modal: React.FC<ModalProps> = ({
  open,
  onClose,
  title,
  subtitle,
  children,
  maxWidth = 'max-w-lg',
  footer,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="animate-nw-fade fixed inset-0 z-[70] flex items-end justify-center bg-slate-950/50 backdrop-blur-[2px] md:items-center md:p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        className={`animate-nw-sheet flex max-h-[min(90dvh,var(--vvh,90dvh))] w-full ${maxWidth} flex-col rounded-t-3xl border border-slate-200/90 bg-white shadow-2xl dark:border-slate-700/90 dark:bg-[#161B22] md:rounded-2xl`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mt-3 mb-0.5 h-1.5 w-10 rounded-full bg-slate-300 dark:bg-slate-600 md:hidden" />
        <div className="flex items-start justify-between gap-4 border-b border-slate-200/80 px-5 py-3.5 dark:border-slate-700/80">
          <div className="min-w-0">
            <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100 truncate">
              {title}
            </h2>
            {subtitle && (
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 active:scale-95 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="scroll-touch min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-5 py-4">{children}</div>
        {footer && (
          <div className="flex items-center justify-end gap-2 border-t border-slate-200/80 px-5 py-3.5 pb-safe dark:border-slate-700/80">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
};
