import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  FilePlus2,
  GripVertical,
  Trash2,
  X,
} from 'lucide-react';

export interface DrawerPageItem {
  id: string;
  label: string;
  badge?: string;
  thumbnailUrl?: string;
  snippetText?: string;
  isCover?: boolean;
}

interface PageThumbnailDrawerProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  pages: DrawerPageItem[];
  activeIndex: number;
  onSelectPage: (index: number) => void;
  onReorderPage: (fromIndex: number, toIndex: number) => void;
  onDuplicatePage: (index: number) => void;
  onDeletePage: (index: number) => void;
  onInsertBlankPage: () => void;
}

export const PageThumbnailDrawer: React.FC<PageThumbnailDrawerProps> = ({
  open,
  onClose,
  title = 'Pages',
  pages,
  activeIndex,
  onSelectPage,
  onReorderPage,
  onDuplicatePage,
  onDeletePage,
  onInsertBlankPage,
}) => {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropTargetIndex, setDropTargetIndex] = useState<number | null>(null);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[65] flex bg-slate-950/45 backdrop-blur-[1px]"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Page thumbnails sidebar"
    >
      <aside
        className="flex h-full w-72 max-w-[84vw] flex-col border-r border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-[#131720]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 px-4 dark:border-slate-800">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{title}</h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
              {pages.length} {pages.length === 1 ? 'page' : 'pages'} · Drag to reorder
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close pages sidebar"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Instant Add Blank Page CTA */}
        <div className="border-b border-slate-200 p-3 dark:border-slate-800">
          <button
            type="button"
            onClick={onInsertBlankPage}
            className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-blue-700 px-3 py-2 text-xs font-medium text-white hover:bg-blue-800 active:scale-[0.98]"
          >
            <FilePlus2 className="h-4 w-4" />
            <span>Insert New Blank Page</span>
          </button>
        </div>

        {/* Scrollable Reorderable Thumbnail List */}
        <div className="scroll-touch min-h-0 flex-1 space-y-2.5 overflow-y-auto overscroll-y-contain p-3 pb-safe">
          {pages.map((page, idx) => {
            const isActive = idx === activeIndex;
            const isDragging = dragIndex === idx;
            const isOver = dropTargetIndex === idx && dragIndex !== null && dragIndex !== idx;

            return (
              <div
                key={page.id}
                draggable={!page.isCover}
                onDragStart={() => {
                  if (page.isCover) return;
                  setDragIndex(idx);
                }}
                onDragOver={(e) => {
                  if (page.isCover) return;
                  e.preventDefault();
                  setDropTargetIndex(idx);
                }}
                onDragLeave={() => {
                  if (dropTargetIndex === idx) setDropTargetIndex(null);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (dragIndex !== null && dragIndex !== idx && !page.isCover) {
                    onReorderPage(dragIndex, idx);
                  }
                  setDragIndex(null);
                  setDropTargetIndex(null);
                }}
                onDragEnd={() => {
                  setDragIndex(null);
                  setDropTargetIndex(null);
                }}
                className={`rounded-xl border-2 p-2 transition-all ${
                  isDragging ? 'opacity-40' : ''
                } ${
                  isOver
                    ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/50'
                    : isActive
                      ? 'border-blue-600 bg-blue-50/40 dark:bg-blue-950/30'
                      : 'border-slate-200 bg-slate-50/60 dark:border-slate-800 dark:bg-slate-900/50'
                }`}
              >
                <div className="flex items-start gap-2">
                  {/* Drag Grip */}
                  <div
                    className={`mt-1 flex h-6 w-5 shrink-0 items-center justify-center text-slate-400 ${
                      page.isCover ? 'opacity-25' : 'cursor-grab active:cursor-grabbing'
                    }`}
                    title={page.isCover ? 'Cover stays first' : 'Drag to reorder'}
                  >
                    <GripVertical className="h-4 w-4" />
                  </div>

                  {/* Clickable Thumbnail */}
                  <button
                    type="button"
                    onClick={() => {
                      onSelectPage(idx);
                      onClose();
                    }}
                    className="flex min-w-0 flex-1 flex-col text-left"
                  >
                    <div className="relative flex aspect-[3/4] w-full items-center justify-center overflow-hidden rounded-md border border-slate-200 bg-white shadow-xs dark:border-slate-700">
                      {page.thumbnailUrl ? (
                        <img
                          src={page.thumbnailUrl}
                          alt={page.label}
                          draggable={false}
                          className="h-full w-full object-contain"
                        />
                      ) : (
                        <div className="flex h-full w-full flex-col p-2 text-[9px] leading-snug text-slate-600 overflow-hidden">
                          <span className="font-semibold text-slate-800">
                            {page.isCover ? 'Cover Page' : page.label}
                          </span>
                          {page.snippetText && (
                            <p className="mt-1 line-clamp-6 text-slate-500">{page.snippetText}</p>
                          )}
                        </div>
                      )}
                    </div>
                    <div className="mt-1.5 flex items-center justify-between gap-1 text-[11px]">
                      <span className="truncate font-medium text-slate-800 dark:text-slate-200 tabular-nums">
                        {page.label}
                      </span>
                      {page.badge && (
                        <span className="shrink-0 text-[10px] text-slate-500 dark:text-slate-400">
                          {page.badge}
                        </span>
                      )}
                    </div>
                  </button>
                </div>

                {/* Touch-friendly Reorder / Duplicate / Delete Actions */}
                {!page.isCover && (
                  <div className="mt-2 flex items-center justify-end gap-1 border-t border-slate-200/70 pt-1.5 dark:border-slate-700/70">
                    <button
                      type="button"
                      disabled={idx === 0 || (idx === 1 && pages[0]?.isCover)}
                      onClick={() => onReorderPage(idx, idx - 1)}
                      aria-label={`Move ${page.label} up`}
                      className="flex h-8 w-8 items-center justify-center rounded border border-slate-200 bg-white text-slate-600 disabled:opacity-30 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx >= pages.length - 1}
                      onClick={() => onReorderPage(idx, idx + 1)}
                      aria-label={`Move ${page.label} down`}
                      className="flex h-8 w-8 items-center justify-center rounded border border-slate-200 bg-white text-slate-600 disabled:opacity-30 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDuplicatePage(idx)}
                      aria-label={`Duplicate ${page.label}`}
                      className="flex h-8 w-8 items-center justify-center rounded border border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeletePage(idx)}
                      aria-label={`Delete ${page.label}`}
                      className="flex h-8 w-8 items-center justify-center rounded border border-red-200 bg-white text-red-600 dark:border-red-900 dark:bg-slate-800 dark:text-red-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </aside>
    </div>
  );
};
