import React, { useRef, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowLeft,
  ArrowRight,
  Bold,
  ChevronLeft,
  Circle,
  Copy,
  Download,
  FileUp,
  ImagePlus,
  Italic,
  LayoutTemplate,
  Minus,
  Play,
  Plus,
  Square,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import type { DocumentRecord, SlideElement, SlideItem, SlidesDocState } from '../../types';
import { saveDocument } from '../../lib/db';
import {
  createTemplateSlides,
  exportSlidesToPdf,
  exportSlidesToPptx,
  importPptxBasic,
} from '../../lib/pptxEngine';
import { downloadBlob, processImageFile, sanitizeFileName, uid } from '../../lib/utils';
import { useAutosave } from '../../hooks/useAutosave';
import { SaveStatusIndicator } from '../ui/SaveStatusIndicator';
import { Modal } from '../ui/Modal';

interface SlidesStudioProps {
  doc: DocumentRecord;
  onBack: () => void;
  onDocUpdated: (next: DocumentRecord) => void;
  onNotify: (msg: string, type?: 'info' | 'success' | 'error') => void;
}

const SLIDE_BGS = ['#FFFFFF', '#F8FAFC', '#F1F5F9', '#0F172A', '#1E3A8A', '#FEFCE8', '#ECFDF5'];

export const SlidesStudio: React.FC<SlidesStudioProps> = ({
  doc,
  onBack,
  onDocUpdated,
  onNotify,
}) => {
  const initialState: SlidesDocState = (doc.state as SlidesDocState) || {
    slides: createTemplateSlides('minimal'),
    template: 'minimal',
    aspectRatio: '16:9',
  };

  const [state, setState] = useState<SlidesDocState>(initialState);
  const [title, setTitle] = useState(doc.title);
  const [activeSlideIdx, setActiveSlideIdx] = useState(0);
  const [selectedElId, setSelectedElId] = useState<string | null>(null);
  const [presenting, setPresenting] = useState(false);
  const [presentIdx, setPresentIdx] = useState(0);
  const [templateModalOpen, setTemplateModalOpen] = useState(false);
  const [exporting, setExporting] = useState<'pptx' | 'pdf' | null>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const imgInputRef = useRef<HTMLInputElement>(null);
  const pptxInputRef = useRef<HTMLInputElement>(null);
  const dragRef = useRef<{
    mode: 'move' | 'resize';
    elId: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
  } | null>(null);

  const autosave = useAutosave<{ state: SlidesDocState; title: string }>({
    value: { state, title },
    onSave: async (payload) => {
      const updated: DocumentRecord = {
        ...doc,
        title: payload.title.trim() || 'Untitled Presentation',
        state: payload.state,
        pageCount: payload.state.slides.length,
        updatedAt: Date.now(),
        hasLocalChanges: true,
      };
      await saveDocument(updated);
      onDocUpdated(updated);
    },
  });

  const activeSlide: SlideItem | undefined = state.slides[activeSlideIdx] || state.slides[0];
  const selectedEl = activeSlide?.elements.find((e) => e.id === selectedElId) || null;

  const updateSlide = (idx: number, fn: (s: SlideItem) => SlideItem) => {
    setState((prev) => ({
      ...prev,
      slides: prev.slides.map((s, i) => (i === idx ? fn(s) : s)),
    }));
  };

  const updateEl = (elId: string, patch: Partial<SlideElement>) => {
    updateSlide(activeSlideIdx, (s) => ({
      ...s,
      elements: s.elements.map((e) => (e.id === elId ? { ...e, ...patch } : e)),
    }));
  };

  const addSlide = () => {
    const newSlide: SlideItem = {
      id: uid('sld'),
      background: activeSlide?.background || '#FFFFFF',
      elements: [
        {
          id: uid('el'),
          type: 'text',
          x: 7,
          y: 12,
          w: 86,
          h: 12,
          text: 'Slide Title',
          fontSize: 28,
          fontWeight: 'bold',
          textAlign: 'left',
          color: activeSlide?.background === '#0F172A' ? '#F8FAFC' : '#0F172A',
        },
        {
          id: uid('el'),
          type: 'text',
          x: 7,
          y: 30,
          w: 86,
          h: 48,
          text: 'Tap to add content',
          fontSize: 18,
          fontWeight: 'normal',
          textAlign: 'left',
          color: activeSlide?.background === '#0F172A' ? '#CBD5E1' : '#334155',
        },
      ],
    };
    setState((prev) => {
      const next = [...prev.slides];
      next.splice(activeSlideIdx + 1, 0, newSlide);
      return { ...prev, slides: next };
    });
    setActiveSlideIdx((i) => i + 1);
    setSelectedElId(null);
  };

  const duplicateSlide = () => {
    if (!activeSlide) return;
    const copy: SlideItem = {
      ...structuredClone(activeSlide),
      id: uid('sld'),
      elements: activeSlide.elements.map((e) => ({ ...structuredClone(e), id: uid('el') })),
    };
    setState((prev) => {
      const next = [...prev.slides];
      next.splice(activeSlideIdx + 1, 0, copy);
      return { ...prev, slides: next };
    });
    setActiveSlideIdx((i) => i + 1);
  };

  const deleteSlide = () => {
    if (state.slides.length <= 1) {
      onNotify('A presentation needs at least one slide.', 'info');
      return;
    }
    setState((prev) => ({
      ...prev,
      slides: prev.slides.filter((_, i) => i !== activeSlideIdx),
    }));
    setActiveSlideIdx((i) => Math.max(0, i - 1));
    setSelectedElId(null);
  };

  const reorderSlide = (dir: -1 | 1) => {
    const dest = activeSlideIdx + dir;
    if (dest < 0 || dest >= state.slides.length) return;
    setState((prev) => {
      const next = [...prev.slides];
      const [moved] = next.splice(activeSlideIdx, 1);
      next.splice(dest, 0, moved);
      return { ...prev, slides: next };
    });
    setActiveSlideIdx(dest);
  };

  const addElement = (type: SlideElement['type']) => {
    const darkBg = activeSlide?.background === '#0F172A' || activeSlide?.background === '#1E3A8A';
    const el: SlideElement =
      type === 'text'
        ? {
            id: uid('el'),
            type: 'text',
            x: 15,
            y: 35,
            w: 50,
            h: 16,
            text: 'New text box',
            fontSize: 22,
            fontWeight: 'normal',
            textAlign: 'left',
            color: darkBg ? '#FFFFFF' : '#0F172A',
          }
        : {
            id: uid('el'),
            type,
            x: 32,
            y: 32,
            w: 24,
            h: type === 'line' ? 2 : 24,
            fill: type === 'line' ? 'transparent' : '#1D4ED8',
            stroke: '#1D4ED8',
            strokeWidth: type === 'line' ? 3 : 0,
          };
    updateSlide(activeSlideIdx, (s) => ({ ...s, elements: [...s.elements, el] }));
    setSelectedElId(el.id);
  };

  const handleInsertImage = async (file: File) => {
    try {
      const processed = await processImageFile(file, 1400, 0.85);
      const el: SlideElement = {
        id: uid('el'),
        type: 'image',
        x: 24,
        y: 22,
        w: 44,
        h: 48,
        imageDataUrl: processed.dataUrl,
      };
      updateSlide(activeSlideIdx, (s) => ({ ...s, elements: [...s.elements, el] }));
      setSelectedElId(el.id);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to insert image.', 'error');
    }
  };

  const handleImportPptx = async (file: File) => {
    try {
      const { state: imported, warnings } = await importPptxBasic(file);
      setState(imported);
      setActiveSlideIdx(0);
      setSelectedElId(null);
      onNotify(warnings[0] || 'PPTX imported.', 'info');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'PPTX import failed.', 'error');
    }
  };

  const handleExportPptx = async () => {
    setExporting('pptx');
    try {
      await autosave.saveNow();
      const blob = await exportSlidesToPptx(state, title);
      downloadBlob(blob, `${sanitizeFileName(title)}.pptx`);
      onNotify('PPTX exported successfully.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'PPTX export failed.', 'error');
    } finally {
      setExporting(null);
    }
  };

  const handleExportPdf = async () => {
    setExporting('pdf');
    try {
      await autosave.saveNow();
      const bytes = await exportSlidesToPdf(state);
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' });
      downloadBlob(blob, `${sanitizeFileName(title)}.pdf`);
      onNotify('Presentation PDF exported.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'PDF export failed.', 'error');
    } finally {
      setExporting(null);
    }
  };

  const onStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    const rect = stageRef.current?.getBoundingClientRect();
    if (!drag || !rect) return;
    const dxPct = ((e.clientX - drag.startX) / rect.width) * 100;
    const dyPct = ((e.clientY - drag.startY) / rect.height) * 100;
    if (drag.mode === 'move') {
      updateEl(drag.elId, {
        x: Math.max(0, Math.min(92, drag.origX + dxPct)),
        y: Math.max(0, Math.min(92, drag.origY + dyPct)),
      });
    } else {
      updateEl(drag.elId, {
        w: Math.max(6, Math.min(100, drag.origW + dxPct)),
        h: Math.max(4, Math.min(100, drag.origH + dyPct)),
      });
    }
  };

  const onStagePointerUp = () => {
    dragRef.current = null;
  };

  const renderSlidePreview = (slide: SlideItem, interactive: boolean) => (
    <div
      style={{ backgroundColor: slide.background || '#FFFFFF' }}
      className="relative aspect-video w-full overflow-hidden rounded-lg shadow-md ring-1 ring-slate-300/70 dark:ring-slate-700"
    >
      {slide.elements.map((el) => {
        const selected = interactive && selectedElId === el.id;
        return (
          <div
            key={el.id}
            style={{
              left: `${el.x}%`,
              top: `${el.y}%`,
              width: `${el.w}%`,
              height: `${el.h}%`,
            }}
            onPointerDown={
              interactive
                ? (e) => {
                    e.stopPropagation();
                    setSelectedElId(el.id);
                    stageRef.current?.setPointerCapture(e.pointerId);
                    dragRef.current = {
                      mode: 'move',
                      elId: el.id,
                      startX: e.clientX,
                      startY: e.clientY,
                      origX: el.x,
                      origY: el.y,
                      origW: el.w,
                      origH: el.h,
                    };
                  }
                : undefined
            }
            className={`absolute ${interactive ? 'cursor-move touch-none' : ''} ${
              selected ? 'outline-2 outline-blue-500 outline-offset-1' : ''
            }`}
          >
            {el.type === 'text' && (
              <div
                style={{
                  color: el.color || '#0F172A',
                  fontSize: interactive ? `${Math.max(11, (el.fontSize || 18) * 0.85)}px` : `${(el.fontSize || 18) * 1.15}px`,
                  fontWeight: el.fontWeight || 'normal',
                  fontStyle: el.fontStyle || 'normal',
                  textAlign: el.textAlign || 'left',
                  lineHeight: 1.25,
                }}
                className="h-full w-full whitespace-pre-wrap break-words overflow-hidden"
              >
                {el.text}
              </div>
            )}
            {el.type === 'rect' && (
              <div
                style={{
                  backgroundColor: el.fill || '#1D4ED8',
                  border: el.strokeWidth ? `${el.strokeWidth}px solid ${el.stroke || '#1D4ED8'}` : 'none',
                }}
                className="h-full w-full"
              />
            )}
            {el.type === 'ellipse' && (
              <div
                style={{
                  backgroundColor: el.fill || '#1D4ED8',
                  border: el.strokeWidth ? `${el.strokeWidth}px solid ${el.stroke || '#1D4ED8'}` : 'none',
                }}
                className="h-full w-full rounded-full"
              />
            )}
            {el.type === 'line' && (
              <div
                style={{
                  backgroundColor: el.stroke || el.fill || '#1D4ED8',
                  height: `${Math.max(2, el.strokeWidth || 3)}px`,
                }}
                className="w-full"
              />
            )}
            {el.type === 'image' && el.imageDataUrl && (
              <img
                src={el.imageDataUrl}
                alt="Slide image"
                draggable={false}
                className="h-full w-full object-contain pointer-events-none"
              />
            )}

            {selected && (
              <button
                type="button"
                aria-label="Resize element"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  stageRef.current?.setPointerCapture(e.pointerId);
                  dragRef.current = {
                    mode: 'resize',
                    elId: el.id,
                    startX: e.clientX,
                    startY: e.clientY,
                    origX: el.x,
                    origY: el.y,
                    origW: el.w,
                    origH: el.h,
                  };
                }}
                className="absolute -bottom-2.5 -right-2.5 h-5 w-5 rounded-full border-2 border-white bg-blue-600 shadow cursor-nwse-resize"
              />
            )}
          </div>
        );
      })}
    </div>
  );

  return (
    <div className="studio-shell flex flex-col bg-[#ECEEF2] text-[#111827] dark:bg-[#0B0E13] dark:text-[#F1F5F9]">
      <input
        ref={imgInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleInsertImage(f);
          e.target.value = '';
        }}
      />
      <input
        ref={pptxInputRef}
        type="file"
        accept=".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleImportPptx(f);
          e.target.value = '';
        }}
      />

      {/* Top Header */}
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
              aria-label="Presentation title"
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
            onClick={() => pptxInputRef.current?.click()}
            title="Import PPTX (text extraction)"
            className="hidden h-9 items-center gap-1 rounded-lg border border-slate-300 px-2.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800 md:flex"
          >
            <FileUp className="h-3.5 w-3.5" />
            <span>Import PPTX</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setPresentIdx(activeSlideIdx);
              setPresenting(true);
            }}
            className="flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            <Play className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Present</span>
          </button>
          <button
            type="button"
            disabled={Boolean(exporting)}
            onClick={() => void handleExportPdf()}
            className="hidden min-h-[38px] items-center gap-1 rounded-lg border border-slate-300 px-2.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800 sm:flex"
          >
            <span>PDF</span>
          </button>
          <button
            type="button"
            disabled={Boolean(exporting)}
            onClick={() => void handleExportPptx()}
            className="flex min-h-[38px] items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-60"
          >
            <Download className="h-4 w-4" />
            <span className="hidden sm:inline">
              {exporting === 'pptx' ? 'Exporting...' : 'Export PPTX'}
            </span>
          </button>
        </div>
      </header>

      {/* Canvas & Inspector Area */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden lg:flex-row">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-start overflow-auto overscroll-contain p-3 md:p-6">
          <div
            ref={stageRef}
            onPointerDown={() => setSelectedElId(null)}
            onPointerMove={onStagePointerMove}
            onPointerUp={onStagePointerUp}
            className="w-full max-w-4xl"
          >
            {activeSlide && renderSlidePreview(activeSlide, true)}
          </div>

          {/* Element Inspector */}
          {selectedEl && (
            <div className="mt-4 flex w-full max-w-4xl flex-col gap-2.5 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-[#161B22]">
              {selectedEl.type === 'text' && (
                <textarea
                  value={selectedEl.text || ''}
                  onChange={(e) => updateEl(selectedEl.id, { text: e.target.value })}
                  onFocus={(e) => e.currentTarget.scrollIntoView({ block: 'center', behavior: 'smooth' })}
                  rows={2}
                  aria-label="Edit slide text"
                  className="w-full rounded-lg border border-slate-300 bg-white p-2 text-base text-slate-900 sm:text-sm dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
                />
              )}
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {selectedEl.type === 'text' && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        updateEl(selectedEl.id, {
                          fontWeight: selectedEl.fontWeight === 'bold' ? 'normal' : 'bold',
                        })
                      }
                      className={`flex h-9 w-9 items-center justify-center rounded border ${
                        selectedEl.fontWeight === 'bold'
                          ? 'border-blue-600 bg-blue-50 text-blue-700'
                          : 'border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      <Bold className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateEl(selectedEl.id, {
                          fontStyle: selectedEl.fontStyle === 'italic' ? 'normal' : 'italic',
                        })
                      }
                      className={`flex h-9 w-9 items-center justify-center rounded border ${
                        selectedEl.fontStyle === 'italic'
                          ? 'border-blue-600 bg-blue-50 text-blue-700'
                          : 'border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      <Italic className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => updateEl(selectedEl.id, { textAlign: 'left' })}
                      className="flex h-9 w-9 items-center justify-center rounded border border-slate-200 dark:border-slate-700"
                    >
                      <AlignLeft className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => updateEl(selectedEl.id, { textAlign: 'center' })}
                      className="flex h-9 w-9 items-center justify-center rounded border border-slate-200 dark:border-slate-700"
                    >
                      <AlignCenter className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => updateEl(selectedEl.id, { textAlign: 'right' })}
                      className="flex h-9 w-9 items-center justify-center rounded border border-slate-200 dark:border-slate-700"
                    >
                      <AlignRight className="h-4 w-4" />
                    </button>
                    <input
                      type="number"
                      min={10}
                      max={64}
                      value={selectedEl.fontSize || 18}
                      onChange={(e) =>
                        updateEl(selectedEl.id, { fontSize: Number(e.target.value) || 18 })
                      }
                      className="h-9 w-16 rounded border border-slate-200 px-2 tabular-nums dark:border-slate-700 dark:bg-slate-900"
                    />
                    <input
                      type="color"
                      aria-label="Text color"
                      value={selectedEl.color || '#0F172A'}
                      onChange={(e) => updateEl(selectedEl.id, { color: e.target.value })}
                      className="h-9 w-10 cursor-pointer rounded border border-slate-200"
                    />
                  </>
                )}
                {(selectedEl.type === 'rect' || selectedEl.type === 'ellipse' || selectedEl.type === 'line') && (
                  <label className="flex items-center gap-1.5">
                    <span>Color</span>
                    <input
                      type="color"
                      value={selectedEl.type === 'line' ? selectedEl.stroke || '#1D4ED8' : selectedEl.fill || '#1D4ED8'}
                      onChange={(e) =>
                        updateEl(
                          selectedEl.id,
                          selectedEl.type === 'line' ? { stroke: e.target.value } : { fill: e.target.value }
                        )
                      }
                      className="h-8 w-10 cursor-pointer rounded border border-slate-200"
                    />
                  </label>
                )}
                <button
                  type="button"
                  onClick={() => {
                    updateSlide(activeSlideIdx, (s) => ({
                      ...s,
                      elements: s.elements.filter((e) => e.id !== selectedEl.id),
                    }));
                    setSelectedElId(null);
                  }}
                  className="ml-auto flex h-9 items-center gap-1 rounded-lg bg-red-600 px-3 text-white"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Delete</span>
                </button>
              </div>
            </div>
          )}

          {/* Speaker Notes */}
          {activeSlide && (
            <div className="mt-3 w-full max-w-4xl">
              <input
                type="text"
                value={activeSlide.notes || ''}
                onChange={(e) =>
                  updateSlide(activeSlideIdx, (s) => ({ ...s, notes: e.target.value }))
                }
                onFocus={(e) => e.currentTarget.scrollIntoView({ block: 'center', behavior: 'smooth' })}
                placeholder="Speaker notes for this slide..."
                className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-base text-slate-700 placeholder:text-slate-400 sm:text-xs dark:border-slate-800 dark:bg-[#161B22] dark:text-slate-300"
              />
            </div>
          )}

          {/* Mobile Horizontal Slide Strip with 1-tap + Slide */}
          <div className="mt-3 flex w-full items-center gap-2 overflow-x-auto pb-1 lg:hidden">
            {state.slides.map((s, idx) => (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  setActiveSlideIdx(idx);
                  setSelectedElId(null);
                }}
                className={`relative w-24 shrink-0 rounded-lg border-2 p-0.5 text-left transition-colors ${
                  idx === activeSlideIdx
                    ? 'border-blue-600 bg-blue-50/40 dark:bg-blue-950/30'
                    : 'border-slate-200 dark:border-slate-700'
                }`}
              >
                <span className="absolute left-1.5 top-1 z-10 rounded bg-slate-900/75 px-1 text-[9px] font-medium text-white tabular-nums">
                  {idx + 1}
                </span>
                <div className="pointer-events-none">{renderSlidePreview(s, false)}</div>
              </button>
            ))}
            <button
              type="button"
              onClick={addSlide}
              aria-label="Add new slide"
              className="flex aspect-video w-20 shrink-0 flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed border-slate-300 bg-white text-[10px] font-medium text-slate-700 active:scale-95 dark:border-slate-700 dark:bg-[#161B22] dark:text-slate-300"
            >
              <Plus className="h-4 w-4" />
              <span>Slide</span>
            </button>
          </div>
        </div>

        {/* Desktop Right Slide Rail */}
        <aside className="hidden lg:flex lg:w-56 lg:shrink-0 lg:flex-col lg:border-l lg:border-slate-200 lg:bg-white dark:lg:border-slate-800 dark:lg:bg-[#131720]">
          <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2.5 dark:border-slate-800">
            <span className="text-xs font-semibold text-slate-600 dark:text-slate-400 tabular-nums">
              Slides ({state.slides.length})
            </span>
            <button
              type="button"
              onClick={addSlide}
              className="flex h-7 w-7 items-center justify-center rounded bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
              aria-label="Add slide"
            >
              <Plus className="h-4 w-4" />
            </button>
          </div>
          <div className="flex-1 space-y-2.5 overflow-y-auto p-3">
            {state.slides.map((s, idx) => (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  setActiveSlideIdx(idx);
                  setSelectedElId(null);
                }}
                className={`block w-full rounded-lg border-2 p-1 text-left transition-colors ${
                  idx === activeSlideIdx
                    ? 'border-blue-600 bg-blue-50/40 dark:bg-blue-950/30'
                    : 'border-transparent hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <span className="mb-1 block text-[10px] font-medium text-slate-500 tabular-nums">
                  {idx + 1}
                </span>
                <div className="pointer-events-none">{renderSlidePreview(s, false)}</div>
              </button>
            ))}
          </div>
        </aside>
      </div>

      {/* Bottom Toolbar (auto-hides while soft keyboard is open on mobile) */}
      <footer className="mobile-bottom-nav shrink-0 border-t border-slate-200 bg-white pb-safe dark:border-slate-800 dark:bg-[#131720]">
        <div className="flex items-center gap-1 overflow-x-auto px-2 py-2 md:justify-center">
          <button
            type="button"
            onClick={() => addElement('text')}
            className="flex min-h-[44px] min-w-[48px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[10px] font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Type className="h-4 w-4" />
            <span>Text</span>
          </button>
          <button
            type="button"
            onClick={() => imgInputRef.current?.click()}
            className="flex min-h-[44px] min-w-[48px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[10px] font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <ImagePlus className="h-4 w-4" />
            <span>Image</span>
          </button>
          <button
            type="button"
            onClick={() => addElement('rect')}
            className="flex min-h-[44px] min-w-[48px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[10px] font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Square className="h-4 w-4" />
            <span>Rect</span>
          </button>
          <button
            type="button"
            onClick={() => addElement('ellipse')}
            className="flex min-h-[44px] min-w-[48px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[10px] font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Circle className="h-4 w-4" />
            <span>Circle</span>
          </button>
          <button
            type="button"
            onClick={() => addElement('line')}
            className="flex min-h-[44px] min-w-[48px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[10px] font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Minus className="h-4 w-4" />
            <span>Line</span>
          </button>

          <div className="mx-1 h-8 w-px shrink-0 bg-slate-200 dark:bg-slate-700" />

          <button
            type="button"
            onClick={addSlide}
            className="flex min-h-[44px] min-w-[52px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[10px] font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" />
            <span>Add</span>
          </button>
          <button
            type="button"
            onClick={duplicateSlide}
            className="flex min-h-[44px] min-w-[52px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[10px] font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Copy className="h-4 w-4" />
            <span>Copy</span>
          </button>
          <button
            type="button"
            disabled={activeSlideIdx === 0}
            onClick={() => reorderSlide(-1)}
            className="flex min-h-[44px] min-w-[44px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-1.5 text-[10px] font-medium text-slate-700 disabled:opacity-30 dark:text-slate-300"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Left</span>
          </button>
          <button
            type="button"
            disabled={activeSlideIdx >= state.slides.length - 1}
            onClick={() => reorderSlide(1)}
            className="flex min-h-[44px] min-w-[44px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-1.5 text-[10px] font-medium text-slate-700 disabled:opacity-30 dark:text-slate-300"
          >
            <ArrowRight className="h-4 w-4" />
            <span>Right</span>
          </button>
          <button
            type="button"
            onClick={deleteSlide}
            className="flex min-h-[44px] min-w-[48px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[10px] font-medium text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
          >
            <Trash2 className="h-4 w-4" />
            <span>Delete</span>
          </button>
          <button
            type="button"
            onClick={() => setTemplateModalOpen(true)}
            className="flex min-h-[44px] min-w-[54px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[10px] font-medium text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <LayoutTemplate className="h-4 w-4" />
            <span>Theme</span>
          </button>
        </div>

        <div className="flex items-center justify-between border-t border-slate-100 px-3 py-1.5 text-xs dark:border-slate-800 md:justify-center md:gap-4">
          <div className="flex items-center gap-1.5">
            {SLIDE_BGS.map((bg) => (
              <button
                key={bg}
                type="button"
                aria-label={`Slide background ${bg}`}
                onClick={() => updateSlide(activeSlideIdx, (s) => ({ ...s, background: bg }))}
                style={{ backgroundColor: bg }}
                className={`h-5 w-5 rounded-full border ${
                  activeSlide?.background === bg ? 'border-blue-600 ring-2 ring-blue-600/30' : 'border-slate-300'
                }`}
              />
            ))}
          </div>
          <span className="tabular-nums text-slate-500">
            Slide {activeSlideIdx + 1} / {state.slides.length}
          </span>
        </div>
      </footer>

      {/* Templates Modal */}
      <Modal
        open={templateModalOpen}
        onClose={() => setTemplateModalOpen(false)}
        title="Apply Basic Template"
        subtitle="Replaces slides with a clean starting layout"
        maxWidth="max-w-sm"
      >
        <div className="grid grid-cols-2 gap-2.5">
          {(['minimal', 'executive', 'slate', 'academic'] as const).map((tpl) => (
            <button
              key={tpl}
              type="button"
              onClick={() => {
                setState({
                  slides: createTemplateSlides(tpl),
                  template: tpl,
                  aspectRatio: '16:9',
                });
                setActiveSlideIdx(0);
                setSelectedElId(null);
                setTemplateModalOpen(false);
              }}
              className="flex min-h-[56px] items-center justify-center rounded-xl border border-slate-200 bg-white text-sm font-medium capitalize hover:border-blue-500 dark:border-slate-700 dark:bg-slate-800"
            >
              {tpl}
            </button>
          ))}
        </div>
      </Modal>

      {/* Fullscreen Presentation Mode */}
      {presenting && (
        <div className="fixed inset-0 z-[100] flex flex-col items-center justify-center bg-slate-950 p-4">
          <button
            type="button"
            onClick={() => setPresenting(false)}
            aria-label="Exit presentation"
            className="absolute right-4 top-4 flex h-11 w-11 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20"
          >
            <X className="h-5 w-5" />
          </button>
          <div className="w-full max-w-5xl">
            {state.slides[presentIdx] && renderSlidePreview(state.slides[presentIdx], false)}
          </div>
          <div className="mt-6 flex items-center gap-4 text-sm text-white">
            <button
              type="button"
              disabled={presentIdx === 0}
              onClick={() => setPresentIdx((i) => Math.max(0, i - 1))}
              className="min-h-[42px] rounded-lg bg-white/10 px-4 py-2 disabled:opacity-30"
            >
              Previous
            </button>
            <span className="tabular-nums">
              {presentIdx + 1} / {state.slides.length}
            </span>
            <button
              type="button"
              disabled={presentIdx >= state.slides.length - 1}
              onClick={() => setPresentIdx((i) => Math.min(state.slides.length - 1, i + 1))}
              className="min-h-[42px] rounded-lg bg-white/10 px-4 py-2 disabled:opacity-30"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
