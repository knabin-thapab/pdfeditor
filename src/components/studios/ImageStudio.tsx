import React, { useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  Download,
  ImagePlus,
  RotateCw,
  Save,
  Trash2,
} from 'lucide-react';
import type { DocumentRecord, ImagePdfState, ImageStudioItem } from '../../types';
import { saveDocument, saveVersionSnapshot } from '../../lib/db';
import { buildPdfFromImages } from '../../lib/pdfEngine';
import {
  downloadBlob,
  formatBytes,
  processImageFile,
  sanitizeFileName,
  uid,
} from '../../lib/utils';
import { useAutosave } from '../../hooks/useAutosave';
import { SaveStatusIndicator } from '../ui/SaveStatusIndicator';
import { Modal } from '../ui/Modal';

interface ImageStudioProps {
  doc: DocumentRecord;
  onBack: () => void;
  onDocUpdated: (next: DocumentRecord) => void;
  onSaveGeneratedPdfToWorkspace: (blob: Blob, title: string) => Promise<void>;
  onNotify: (msg: string, type?: 'info' | 'success' | 'error') => void;
}

export const ImageStudio: React.FC<ImageStudioProps> = ({
  doc,
  onBack,
  onDocUpdated,
  onSaveGeneratedPdfToWorkspace,
  onNotify,
}) => {
  const initialState: ImagePdfState = (doc.state as ImagePdfState) || {
    items: [],
    pageSize: 'A4',
    marginMm: 12,
    quality: 0.82,
    perPage: 1,
  };

  const [state, setState] = useState<ImagePdfState>(initialState);
  const [title, setTitle] = useState(doc.title);
  const [building, setBuilding] = useState(false);
  const [exportSheetOpen, setExportSheetOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const autosave = useAutosave<{ state: ImagePdfState; title: string }>({
    value: { state, title },
    onSave: async (payload) => {
      const totalBytes = payload.state.items.reduce((acc, it) => acc + it.sizeBytes, 0);
      const updated: DocumentRecord = {
        ...doc,
        title: payload.title.trim() || 'Images to PDF',
        state: payload.state,
        sizeBytes: totalBytes,
        thumbnailDataUrl: payload.state.items[0]?.dataUrl || doc.thumbnailDataUrl,
        pageCount: Math.max(1, Math.ceil(payload.state.items.length / payload.state.perPage)),
        updatedAt: Date.now(),
        hasLocalChanges: true,
      };
      const saved = await saveDocument(updated);
      onDocUpdated(saved);
    },
    onAutoSnapshot: async (payload) => {
      await saveVersionSnapshot(doc.id, payload.state, 'Auto-save', true);
    },
  });

  const handleAddImages = async (files: FileList | File[]) => {
    const arr = Array.from(files);
    const added: ImageStudioItem[] = [];
    for (const file of arr) {
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
        onNotify(`Skipped unsupported file "${file.name}".`, 'info');
        continue;
      }
      try {
        const res = await processImageFile(file, 1600, state.quality);
        added.push({
          id: uid('img'),
          name: file.name,
          dataUrl: res.dataUrl,
          width: res.width,
          height: res.height,
          rotation: 0,
          cropAspect: 'original',
          scale: 1,
          fitMode: 'contain',
          sizeBytes: res.sizeBytes,
        });
      } catch {
        onNotify(`Could not decode "${file.name}".`, 'error');
      }
    }
    if (added.length > 0) {
      setState((prev) => ({ ...prev, items: [...prev.items, ...added] }));
      onNotify(`Added ${added.length} image${added.length > 1 ? 's' : ''}.`, 'success');
    }
  };

  const updateItem = (id: string, patch: Partial<ImageStudioItem>) => {
    setState((prev) => ({
      ...prev,
      items: prev.items.map((it) => (it.id === id ? { ...it, ...patch } : it)),
    }));
  };

  const moveItem = (idx: number, dir: -1 | 1) => {
    const dest = idx + dir;
    if (dest < 0 || dest >= state.items.length) return;
    setState((prev) => {
      const next = [...prev.items];
      const [moved] = next.splice(idx, 1);
      next.splice(dest, 0, moved);
      return { ...prev, items: next };
    });
  };

  const handleExportPdf = async (saveToWorkspace: boolean) => {
    if (state.items.length === 0) {
      onNotify('Upload at least one image first.', 'info');
      return;
    }
    setBuilding(true);
    try {
      await autosave.saveNow();
      const bytes = await buildPdfFromImages(state);
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' });
      const fileName = `${sanitizeFileName(title)}.pdf`;
      if (saveToWorkspace) {
        await onSaveGeneratedPdfToWorkspace(blob, title);
      } else {
        downloadBlob(blob, fileName);
        onNotify(`PDF created (${formatBytes(blob.size)}).`, 'success');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to build PDF.', 'error');
    } finally {
      setBuilding(false);
    }
  };

  const estimatedPages = Math.max(1, Math.ceil(state.items.length / state.perPage));

  return (
    <div className="studio-shell flex flex-col bg-[#F7F8FA] text-[#111827] dark:bg-[#0E1116] dark:text-[#F1F5F9]">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) void handleAddImages(e.target.files);
          e.target.value = '';
        }}
      />

      <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-2.5 dark:border-slate-800 dark:bg-[#131720] md:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <button
            type="button"
            onClick={async () => {
              await autosave.saveNow();
              onBack();
            }}
            aria-label="Back to workspace"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <div className="min-w-0 flex-1 max-w-xs">
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              aria-label="PDF project title"
              className="w-full truncate rounded bg-transparent px-1 text-sm font-semibold focus:bg-slate-100 focus:outline-none dark:focus:bg-slate-800"
            />
            <div className="px-1">
              <SaveStatusIndicator
                status={autosave.status}
                errorMessage={autosave.errorMessage}
                onRetry={() => void autosave.saveNow()}
              />
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setExportSheetOpen(true)}
            className="flex min-h-[40px] items-center gap-1.5 rounded-lg bg-emerald-700 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-emerald-800 active:scale-95 whitespace-nowrap"
          >
            <Download className="h-4 w-4" />
            <span>{building ? 'Building...' : 'Export'}</span>
          </button>
        </div>
      </header>

      {/* Quota recovery banner */}
      {autosave.quotaExceeded && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200">
          <span className="min-w-0 truncate">
            Storage full — edits are kept safely in memory. Export PDF now to avoid losing work.
          </span>
          <button
            type="button"
            disabled={state.items.length === 0 || building}
            onClick={() => void handleExportPdf(false)}
            className="shrink-0 rounded bg-amber-700 px-2.5 py-1 font-medium text-white hover:bg-amber-800 disabled:opacity-50"
          >
            Export PDF
          </button>
        </div>
      )}

      <main className="scroll-touch min-h-0 min-w-0 w-full flex-1 overflow-y-auto overscroll-y-contain px-4 py-5 pb-16">
        <div className="mx-auto w-full max-w-5xl">
        {/* PDF Output Controls */}
        <section className="mb-5 grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#161B22] sm:grid-cols-4">
          <div>
            <label className="text-xs font-medium text-slate-600 dark:text-slate-400">Page Size</label>
            <select
              value={state.pageSize}
              onChange={(e) =>
                setState((p) => ({ ...p, pageSize: e.target.value as ImagePdfState['pageSize'] }))
              }
              className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs dark:border-slate-600 dark:bg-slate-900"
            >
              <option value="A4">A4</option>
              <option value="Letter">Letter</option>
              <option value="Fit">Fit to Image</option>
            </select>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 dark:text-slate-400">
              Images / Page
            </label>
            <select
              value={String(state.perPage)}
              onChange={(e) =>
                setState((p) => ({ ...p, perPage: Number(e.target.value) as 1 | 2 | 4 }))
              }
              className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs dark:border-slate-600 dark:bg-slate-900"
            >
              <option value="1">1 per page</option>
              <option value="2">2 per page</option>
              <option value="4">4 per page</option>
            </select>
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 dark:text-slate-400 tabular-nums">
              Margin ({state.marginMm} mm)
            </label>
            <input
              type="range"
              min={0}
              max={30}
              value={state.marginMm}
              onChange={(e) => setState((p) => ({ ...p, marginMm: Number(e.target.value) }))}
              className="mt-3 w-full accent-emerald-700"
            />
          </div>
          <div>
            <label className="text-xs font-medium text-slate-600 dark:text-slate-400 tabular-nums">
              Compression ({Math.round(state.quality * 100)}%)
            </label>
            <input
              type="range"
              min={30}
              max={95}
              value={Math.round(state.quality * 100)}
              onChange={(e) =>
                setState((p) => ({ ...p, quality: Number(e.target.value) / 100 }))
              }
              className="mt-3 w-full accent-emerald-700"
            />
          </div>
        </section>

        {/* Action Strip */}
        <div className="mb-4 flex items-center justify-between gap-2">
          <p className="text-sm text-slate-600 dark:text-slate-400 tabular-nums">
            {state.items.length} images · {estimatedPages} PDF {estimatedPages === 1 ? 'page' : 'pages'}
          </p>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex min-h-[42px] items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
          >
            <ImagePlus className="h-4 w-4" />
            <span>Add Images</span>
          </button>
        </div>

        {state.items.length === 0 ? (
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex w-full flex-col items-center justify-center rounded-2xl border-2 border-dashed border-slate-300 bg-white px-6 py-16 text-center hover:border-emerald-500 dark:border-slate-700 dark:bg-[#161B22]"
          >
            <ImagePlus className="mb-3 h-8 w-8 text-emerald-700 dark:text-emerald-400" />
            <p className="text-base font-semibold">Select JPG, PNG, or WebP images</p>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Reorder, rotate, crop, compress, and export into a single PDF offline.
            </p>
          </button>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {state.items.map((item, idx) => (
              <div
                key={item.id}
                className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#161B22]"
              >
                <div className="relative flex h-52 items-center justify-center overflow-hidden bg-slate-100 p-3 dark:bg-slate-900">
                  <img
                    src={item.dataUrl}
                    alt={item.name}
                    style={{
                      transform: `rotate(${item.rotation}deg) scale(${item.scale})`,
                    }}
                    className={`max-h-full max-w-full transition-transform ${
                      item.fitMode === 'cover' ? 'object-cover' : 'object-contain'
                    }`}
                  />
                </div>
                <div className="space-y-2.5 p-3.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-semibold text-slate-900 dark:text-slate-100">
                      {idx + 1}. {item.name}
                    </span>
                    <span className="shrink-0 text-slate-500 tabular-nums">
                      {formatBytes(item.sizeBytes)}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <select
                      aria-label="Crop ratio"
                      value={item.cropAspect}
                      onChange={(e) =>
                        updateItem(item.id, {
                          cropAspect: e.target.value as ImageStudioItem['cropAspect'],
                        })
                      }
                      className="h-9 rounded border border-slate-200 bg-white px-2 dark:border-slate-700 dark:bg-slate-900"
                    >
                      <option value="original">Original</option>
                      <option value="1:1">Square 1:1</option>
                      <option value="4:3">4:3</option>
                      <option value="3:4">3:4</option>
                      <option value="16:9">16:9</option>
                    </select>
                    <select
                      aria-label="Fit mode"
                      value={item.fitMode}
                      onChange={(e) =>
                        updateItem(item.id, {
                          fitMode: e.target.value as ImageStudioItem['fitMode'],
                        })
                      }
                      className="h-9 rounded border border-slate-200 bg-white px-2 dark:border-slate-700 dark:bg-slate-900"
                    >
                      <option value="contain">Fit (Contain)</option>
                      <option value="cover">Fill (Cover)</option>
                    </select>
                  </div>

                  <label className="flex items-center gap-2 text-slate-600 dark:text-slate-400">
                    <span>Scale</span>
                    <input
                      type="range"
                      min={40}
                      max={100}
                      value={Math.round(item.scale * 100)}
                      onChange={(e) => updateItem(item.id, { scale: Number(e.target.value) / 100 })}
                      className="flex-1 accent-emerald-700"
                    />
                    <span className="w-8 text-right tabular-nums">
                      {Math.round(item.scale * 100)}%
                    </span>
                  </label>

                  <div className="flex items-center justify-between gap-1 pt-1">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => moveItem(idx, -1)}
                        aria-label="Move earlier"
                        className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 transition-colors hover:bg-slate-50 active:scale-95 disabled:opacity-30 dark:border-slate-700 dark:hover:bg-slate-800 sm:h-9 sm:w-9"
                      >
                        <ArrowLeft className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        disabled={idx >= state.items.length - 1}
                        onClick={() => moveItem(idx, 1)}
                        aria-label="Move later"
                        className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 transition-colors hover:bg-slate-50 active:scale-95 disabled:opacity-30 dark:border-slate-700 dark:hover:bg-slate-800 sm:h-9 sm:w-9"
                      >
                        <ArrowRight className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => updateItem(item.id, { rotation: (item.rotation + 90) % 360 })}
                        aria-label="Rotate 90 degrees"
                        className="flex h-10 w-10 items-center justify-center rounded-lg border border-slate-200 transition-colors hover:bg-slate-50 active:scale-95 dark:border-slate-700 dark:hover:bg-slate-800 sm:h-9 sm:w-9"
                      >
                        <RotateCw className="h-4 w-4" />
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setState((p) => ({ ...p, items: p.items.filter((x) => x.id !== item.id) }))
                      }
                      aria-label="Remove image"
                      className="flex h-10 w-10 items-center justify-center rounded-lg border border-red-200 text-red-600 transition-colors hover:bg-red-50 active:scale-95 dark:border-red-900 dark:hover:bg-red-950/40 sm:h-9 sm:w-9"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
        </div>
      </main>
      {/* Unified Export & Import Bottom Sheet (all actions visible at 360px) */}
      <Modal
        open={exportSheetOpen}
        onClose={() => setExportSheetOpen(false)}
        title="Export & Import"
        subtitle={`${state.items.length} images · ${estimatedPages} PDF ${estimatedPages === 1 ? 'page' : 'pages'}`}
        maxWidth="max-w-md"
      >
        <div className="space-y-2.5">
          <button
            type="button"
            disabled={building || state.items.length === 0}
            onClick={() => {
              setExportSheetOpen(false);
              void handleExportPdf(false);
            }}
            className="flex min-h-[48px] w-full items-center justify-between rounded-xl bg-emerald-700 px-4 py-3 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-50"
          >
            <span className="flex items-center gap-2.5">
              <Download className="h-4 w-4" />
              <span>{building ? 'Building PDF...' : 'Export PDF'}</span>
            </span>
            <span className="text-xs text-emerald-100">.pdf</span>
          </button>

          <button
            type="button"
            disabled={building || state.items.length === 0}
            onClick={() => {
              setExportSheetOpen(false);
              void handleExportPdf(true);
            }}
            className="flex min-h-[48px] w-full items-center justify-between rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
          >
            <span className="flex items-center gap-2.5">
              <Save className="h-4 w-4" />
              <span>Save PDF to Workspace</span>
            </span>
            <span className="text-xs text-slate-500">Edit later</span>
          </button>

          <div className="border-t border-slate-200 pt-2.5 dark:border-slate-700">
            <button
              type="button"
              onClick={() => {
                setExportSheetOpen(false);
                fileInputRef.current?.click();
              }}
              className="flex min-h-[48px] w-full items-center justify-between rounded-xl border border-dashed border-slate-300 px-4 py-3 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <span className="flex items-center gap-2.5">
                <ImagePlus className="h-4 w-4" />
                <span>Add Images</span>
              </span>
              <span className="text-xs text-slate-500">JPG, PNG, WebP</span>
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
