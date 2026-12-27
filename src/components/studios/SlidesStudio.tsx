import React, { useEffect, useRef, useState } from 'react';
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
  FileImage,
  FileText,
  FileUp,
  ImagePlus,
  Images,
  Italic,
  LayoutTemplate,
  Minus,
  Play,
  Plus,
  RotateCcw,
  RotateCw,
  Square,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import type { DocumentRecord, RichTextRun, SlideElement, SlideItem, SlidesDocState } from '../../types';
import { saveDocument, saveVersionSnapshot } from '../../lib/db';
import {
  SLIDE_STAGE_HEIGHT,
  SLIDE_STAGE_WIDTH,
  createTemplateSlides,
  exportSlideToPngBlob,
  exportSlidesToPdf,
  exportSlidesToPptx,
  importPptxBasic,
} from '../../lib/pptxEngine';
import { DEVANAGARI_FONT_FAMILY } from '../../lib/devanagariFont';
import { normalizeRuns } from '../../lib/richText';
import { downloadBlob, processImageFile, sanitizeFileName, uid } from '../../lib/utils';
import { useAutosave } from '../../hooks/useAutosave';
import { SaveStatusIndicator } from '../ui/SaveStatusIndicator';
import { Modal } from '../ui/Modal';
import {
  RichTextRunEditor,
  RichTextRunsView,
  type RichTextRunEditorHandle,
} from '../ui/RichTextRunEditor';

interface SlidesStudioProps {
  doc: DocumentRecord;
  onBack: () => void;
  onDocUpdated: (next: DocumentRecord) => void;
  onNotify: (msg: string, type?: 'info' | 'success' | 'error') => void;
}

const SLIDE_BGS = ['#FFFFFF', '#F8FAFC', '#F1F5F9', '#0F172A', '#1E3A8A', '#FEFCE8', '#ECFDF5'];

interface ScaledSlideStageProps {
  slide: SlideItem;
  interactive?: boolean;
  selectedElId?: string | null;
  onSelectEl?: (elId: string | null) => void;
  onStartDrag?: (
    e: React.PointerEvent,
    el: SlideElement,
    mode: 'move' | 'resize',
    stageScale: number
  ) => void;
  onPointerMove?: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerUp?: () => void;
  className?: string;
}

/**
 * Fixed 960×540 logical slide canvas scaled cleanly via CSS transform.
 * Used identically in the editor, mobile thumbnails, desktop rail, and present mode
 * so font sizes, wrapping, alignment, lines, and rotation are 100% WYSIWYG with PDF/PNG/PPTX.
 */
const ScaledSlideStage: React.FC<ScaledSlideStageProps> = ({
  slide,
  interactive = false,
  selectedElId = null,
  onSelectEl,
  onStartDrag,
  onPointerMove,
  onPointerUp,
  className = '',
}) => {
  const outerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);

  useEffect(() => {
    const node = outerRef.current;
    if (!node) return;
    const update = () => {
      const w = node.clientWidth;
      if (w > 0) setScale(w / SLIDE_STAGE_WIDTH);
    };
    update();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(update);
      ro.observe(node);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  const effectiveScale = scale || 1;
  // Keep resize handle visually ~20px on screen regardless of stage scale
  const handleSizePx = Math.max(16, Math.round(22 / effectiveScale));

  return (
    <div
      ref={outerRef}
      className={`relative aspect-video w-full overflow-hidden rounded-lg shadow-md ring-1 ring-slate-300/70 dark:ring-slate-700 ${className}`}
      style={{ backgroundColor: slide.background || '#FFFFFF' }}
    >
      <div
        onPointerDown={interactive ? () => onSelectEl?.(null) : undefined}
        onPointerMove={interactive ? onPointerMove : undefined}
        onPointerUp={interactive ? onPointerUp : undefined}
        onPointerCancel={interactive ? onPointerUp : undefined}
        style={{
          width: `${SLIDE_STAGE_WIDTH}px`,
          height: `${SLIDE_STAGE_HEIGHT}px`,
          transform: `scale(${scale || 0.001})`,
          transformOrigin: 'top left',
          backgroundColor: slide.background || '#FFFFFF',
          visibility: scale > 0 ? 'visible' : 'hidden',
        }}
        className="relative select-none"
      >
        {slide.elements.map((el) => {
          const selected = interactive && selectedElId === el.id;
          const x = (el.x / 100) * SLIDE_STAGE_WIDTH;
          const y = (el.y / 100) * SLIDE_STAGE_HEIGHT;
          const w = (el.w / 100) * SLIDE_STAGE_WIDTH;
          const h = (el.h / 100) * SLIDE_STAGE_HEIGHT;
          const rot = el.rotation || 0;

          return (
            <div
              key={el.id}
              style={{
                left: `${x}px`,
                top: `${y}px`,
                width: `${w}px`,
                height: `${h}px`,
                transform: rot ? `rotate(${rot}deg)` : undefined,
                transformOrigin: 'center center',
                outline: selected ? `${Math.max(2, 2 / effectiveScale)}px solid #3B82F6` : undefined,
                outlineOffset: selected ? `${Math.max(1, 1 / effectiveScale)}px` : undefined,
              }}
              onPointerDown={
                interactive
                  ? (e) => {
                      e.stopPropagation();
                      onSelectEl?.(el.id);
                      onStartDrag?.(e, el, 'move', effectiveScale);
                    }
                  : undefined
              }
              className={`absolute ${interactive ? 'cursor-move touch-none' : ''}`}
            >
              {el.type === 'text' && (
                <div
                  style={{
                    color: el.color || '#0F172A',
                    fontFamily: `"DM Sans", ${DEVANAGARI_FONT_FAMILY}, sans-serif`,
                    fontSize: `${el.fontSize || 18}px`,
                    fontWeight: el.fontWeight || 'normal',
                    fontStyle: el.fontStyle || 'normal',
                    textAlign: el.textAlign || 'left',
                    lineHeight: 1.25,
                    wordBreak: 'break-word',
                    overflowWrap: 'break-word',
                  }}
                  className="h-full w-full whitespace-pre-wrap overflow-hidden"
                >
                  <RichTextRunsView
                    runs={el.runs}
                    fallbackText={el.text || ''}
                    baseStyle={{
                      bold: el.fontWeight === 'bold',
                      italic: el.fontStyle === 'italic',
                      color: el.color || '#0F172A',
                      fontSize: el.fontSize || 18,
                    }}
                  />
                </div>
              )}
              {el.type === 'rect' && (
                <div
                  style={{
                    backgroundColor: el.fill && el.fill !== 'transparent' ? el.fill : 'transparent',
                    border:
                      el.stroke && el.stroke !== 'transparent' && (el.strokeWidth ?? 0) > 0
                        ? `${el.strokeWidth}px solid ${el.stroke}`
                        : 'none',
                  }}
                  className="h-full w-full box-border"
                />
              )}
              {el.type === 'ellipse' && (
                <div
                  style={{
                    backgroundColor: el.fill && el.fill !== 'transparent' ? el.fill : 'transparent',
                    border:
                      el.stroke && el.stroke !== 'transparent' && (el.strokeWidth ?? 0) > 0
                        ? `${el.strokeWidth}px solid ${el.stroke}`
                        : 'none',
                  }}
                  className="h-full w-full rounded-full box-border"
                />
              )}
              {el.type === 'line' && (
                <div className="flex h-full w-full items-center">
                  <div
                    style={{
                      backgroundColor: el.stroke || el.fill || el.color || '#1D4ED8',
                      height: `${Math.max(1, el.strokeWidth ?? 3)}px`,
                    }}
                    className="w-full"
                  />
                </div>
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
                    onStartDrag?.(e, el, 'resize', effectiveScale);
                  }}
                  style={{
                    width: `${handleSizePx}px`,
                    height: `${handleSizePx}px`,
                    right: `-${handleSizePx / 2}px`,
                    bottom: `-${handleSizePx / 2}px`,
                    borderWidth: `${Math.max(2, 2 / effectiveScale)}px`,
                  }}
                  className="absolute rounded-full border-white bg-blue-600 shadow cursor-nwse-resize"
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};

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
  const [exportSheetOpen, setExportSheetOpen] = useState(false);
  const [exporting, setExporting] = useState<'pptx' | 'pdf' | 'png' | 'all-png' | null>(null);
  const [activeRunStyle, setActiveRunStyle] = useState<{
    bold: boolean;
    italic: boolean;
    color: string;
    fontSize: number;
    hasSelection: boolean;
  }>({ bold: false, italic: false, color: '#0F172A', fontSize: 18, hasSelection: false });

  const imgInputRef = useRef<HTMLInputElement>(null);
  const pptxInputRef = useRef<HTMLInputElement>(null);
  const runEditorRef = useRef<RichTextRunEditorHandle>(null);
  const dragRef = useRef<{
    mode: 'move' | 'resize';
    elId: string;
    startX: number;
    startY: number;
    stageScale: number;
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
      const saved = await saveDocument(updated);
      onDocUpdated(saved);
    },
    onAutoSnapshot: async (payload) => {
      await saveVersionSnapshot(doc.id, payload.state, 'Auto-save', true);
    },
  });

  const activeSlide: SlideItem | undefined = state.slides[activeSlideIdx] || state.slides[0];
  const selectedEl = activeSlide?.elements.find((e) => e.id === selectedElId) || null;

  useEffect(() => {
    if (selectedEl && selectedEl.type === 'text') {
      setActiveRunStyle({
        bold: selectedEl.fontWeight === 'bold',
        italic: selectedEl.fontStyle === 'italic',
        color: selectedEl.color || '#0F172A',
        fontSize: selectedEl.fontSize || 18,
        hasSelection: false,
      });
    }
    // Reset active run indicator only when switching selected element
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEl?.id]);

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
            h: type === 'line' ? 3 : 24,
            fill: type === 'line' ? 'transparent' : '#1D4ED8',
            stroke: '#1D4ED8',
            strokeWidth: type === 'line' ? 4 : 0,
            rotation: 0,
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
        rotation: 0,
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
      setExportSheetOpen(false);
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
      setExportSheetOpen(false);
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
      setExportSheetOpen(false);
      onNotify('Presentation PDF exported.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'PDF export failed.', 'error');
    } finally {
      setExporting(null);
    }
  };

  const handleExportCurrentSlidePng = async () => {
    if (!activeSlide) return;
    setExporting('png');
    try {
      const blob = await exportSlideToPngBlob(activeSlide, 2);
      downloadBlob(blob, `${sanitizeFileName(title)}-slide-${activeSlideIdx + 1}.png`);
      setExportSheetOpen(false);
      onNotify(`Slide ${activeSlideIdx + 1} exported as PNG.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'PNG export failed.', 'error');
    } finally {
      setExporting(null);
    }
  };

  const handleExportAllSlidesPng = async () => {
    setExporting('all-png');
    try {
      const base = sanitizeFileName(title);
      for (let i = 0; i < state.slides.length; i++) {
        const blob = await exportSlideToPngBlob(state.slides[i], 2);
        downloadBlob(blob, `${base}-slide-${i + 1}.png`);
      }
      setExportSheetOpen(false);
      onNotify(`Exported ${state.slides.length} slide PNG images.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'PNG export failed.', 'error');
    } finally {
      setExporting(null);
    }
  };

  const handleStartDrag = (
    e: React.PointerEvent,
    el: SlideElement,
    mode: 'move' | 'resize',
    stageScale: number
  ) => {
    try {
      (e.currentTarget.parentElement as HTMLElement | null)?.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture errors
    }
    dragRef.current = {
      mode,
      elId: el.id,
      startX: e.clientX,
      startY: e.clientY,
      stageScale: Math.max(0.05, stageScale),
      origX: el.x,
      origY: el.y,
      origW: el.w,
      origH: el.h,
    };
  };

  const onStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dxStage = (e.clientX - drag.startX) / drag.stageScale;
    const dyStage = (e.clientY - drag.startY) / drag.stageScale;
    const dxPct = (dxStage / SLIDE_STAGE_WIDTH) * 100;
    const dyPct = (dyStage / SLIDE_STAGE_HEIGHT) * 100;
    if (drag.mode === 'move') {
      updateEl(drag.elId, {
        x: Math.max(0, Math.min(95, drag.origX + dxPct)),
        y: Math.max(0, Math.min(95, drag.origY + dyPct)),
      });
    } else {
      updateEl(drag.elId, {
        w: Math.max(4, Math.min(100, drag.origW + dxPct)),
        h: Math.max(2, Math.min(100, drag.origH + dyPct)),
      });
    }
  };

  const onStagePointerUp = () => {
    dragRef.current = null;
  };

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

      {/* Top Header — all export/import actions live in the always-visible Export bottom sheet */}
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
            onClick={() => {
              setPresentIdx(activeSlideIdx);
              setPresenting(true);
            }}
            aria-label="Present slides"
            className="flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 text-xs font-medium transition-colors hover:bg-slate-50 active:scale-95 dark:border-slate-700 dark:hover:bg-slate-800"
          >
            <Play className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Present</span>
          </button>
          <button
            type="button"
            onClick={() => setExportSheetOpen(true)}
            className="flex min-h-[40px] items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-amber-700 active:scale-95 whitespace-nowrap"
          >
            <Download className="h-4 w-4" />
            <span>Export</span>
          </button>
        </div>
      </header>

      {/* Quota recovery banner */}
      {autosave.quotaExceeded && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200">
          <span className="min-w-0 truncate">
            Storage full — edits are kept safely in memory. Export a copy to avoid losing work.
          </span>
          <button
            type="button"
            onClick={() => void handleExportPptx()}
            className="shrink-0 rounded bg-amber-700 px-2.5 py-1 font-medium text-white hover:bg-amber-800"
          >
            Export PPTX
          </button>
        </div>
      )}

      {/* Canvas & Inspector Area */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden lg:flex-row">
        <div className="scroll-touch-both min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain p-3 pb-8 md:p-6">
          <div className="mx-auto flex w-full max-w-4xl flex-col items-center">
            {activeSlide && (
              <ScaledSlideStage
                slide={activeSlide}
                interactive
                selectedElId={selectedElId}
                onSelectEl={setSelectedElId}
                onStartDrag={handleStartDrag}
                onPointerMove={onStagePointerMove}
                onPointerUp={onStagePointerUp}
              />
            )}

            {/* Element Inspector */}
            {selectedEl && (
              <div className="mt-4 flex w-full max-w-4xl flex-col gap-2.5 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-700 dark:bg-[#161B22]">
                {selectedEl.type === 'text' && (
                  <div
                    onFocus={(e) =>
                      e.currentTarget.scrollIntoView({ block: 'center', behavior: 'smooth' })
                    }
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 dark:border-slate-600 dark:bg-slate-900"
                  >
                    <RichTextRunEditor
                      ref={runEditorRef}
                      runs={normalizeRuns(selectedEl.runs, selectedEl.text || '', {
                        bold: selectedEl.fontWeight === 'bold',
                        italic: selectedEl.fontStyle === 'italic',
                        color: selectedEl.color || '#0F172A',
                        fontSize: selectedEl.fontSize || 18,
                      })}
                      baseStyle={{
                        bold: selectedEl.fontWeight === 'bold',
                        italic: selectedEl.fontStyle === 'italic',
                        color: selectedEl.color || '#0F172A',
                        fontSize: selectedEl.fontSize || 18,
                      }}
                      // Normalize preview scale so mobile editing stays readable without overflowing
                      fontSizeScale={Math.min(1, 22 / Math.max(18, selectedEl.fontSize || 18))}
                      fontFamily={`"DM Sans", ${DEVANAGARI_FONT_FAMILY}, sans-serif`}
                      textAlign={selectedEl.textAlign || 'left'}
                      ariaLabel="Edit slide text"
                      placeholder="Select text to format individual characters..."
                      className="min-h-[48px] max-h-36 overflow-y-auto text-slate-900 dark:text-slate-100"
                      onSelectionStyleChange={(st, hasSelection) => {
                        setActiveRunStyle({ ...st, hasSelection });
                      }}
                      onChange={(nextRuns: RichTextRun[], nextText: string) => {
                        updateEl(selectedEl.id, { runs: nextRuns, text: nextText });
                      }}
                    />
                    <p className="mt-1 text-[10px] text-slate-400">
                      {activeRunStyle.hasSelection
                        ? 'Formatting applies to selected characters only'
                        : 'Select characters to format them, or pick a style for new typing'}
                    </p>
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {selectedEl.type === 'text' && (
                    <>
                      <button
                        type="button"
                        aria-label="Bold"
                        onMouseDown={(e) => e.preventDefault()}
                        onPointerDown={(e) => {
                          if (e.pointerType === 'touch') e.preventDefault();
                        }}
                        onClick={() => {
                          const nextBold = !activeRunStyle.bold;
                          runEditorRef.current?.applyFormat({ bold: nextBold });
                        }}
                        className={`flex h-10 w-10 items-center justify-center rounded border ${
                          activeRunStyle.bold
                            ? 'border-blue-600 bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-200'
                            : 'border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        <Bold className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        aria-label="Italic"
                        onMouseDown={(e) => e.preventDefault()}
                        onPointerDown={(e) => {
                          if (e.pointerType === 'touch') e.preventDefault();
                        }}
                        onClick={() => {
                          const nextItalic = !activeRunStyle.italic;
                          runEditorRef.current?.applyFormat({ italic: nextItalic });
                        }}
                        className={`flex h-10 w-10 items-center justify-center rounded border ${
                          activeRunStyle.italic
                            ? 'border-blue-600 bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-200'
                            : 'border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        <Italic className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        aria-label="Align left"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => updateEl(selectedEl.id, { textAlign: 'left' })}
                        className={`flex h-10 w-10 items-center justify-center rounded border ${
                          (selectedEl.textAlign || 'left') === 'left'
                            ? 'border-blue-600 bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-200'
                            : 'border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        <AlignLeft className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        aria-label="Align center"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => updateEl(selectedEl.id, { textAlign: 'center' })}
                        className={`flex h-10 w-10 items-center justify-center rounded border ${
                          selectedEl.textAlign === 'center'
                            ? 'border-blue-600 bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-200'
                            : 'border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        <AlignCenter className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        aria-label="Align right"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => updateEl(selectedEl.id, { textAlign: 'right' })}
                        className={`flex h-10 w-10 items-center justify-center rounded border ${
                          selectedEl.textAlign === 'right'
                            ? 'border-blue-600 bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-200'
                            : 'border-slate-200 dark:border-slate-700'
                        }`}
                      >
                        <AlignRight className="h-4 w-4" />
                      </button>
                      <select
                        aria-label="Font size"
                        value={Math.round(activeRunStyle.fontSize)}
                        onPointerDown={() => runEditorRef.current?.restoreSelection()}
                        onChange={(e) => {
                          const nextSize = Number(e.target.value) || 18;
                          runEditorRef.current?.applyFormat({ fontSize: nextSize });
                        }}
                        className="h-10 rounded border border-slate-200 bg-white px-2 tabular-nums dark:border-slate-700 dark:bg-slate-900"
                      >
                        {[10, 12, 14, 16, 18, 20, 22, 24, 28, 32, 36, 40, 48, 56, 64, 72].map((sz) => (
                          <option key={sz} value={sz}>
                            {sz}px
                          </option>
                        ))}
                      </select>
                      <input
                        type="color"
                        aria-label="Text color"
                        value={activeRunStyle.color || '#0F172A'}
                        onPointerDown={() => runEditorRef.current?.restoreSelection()}
                        onChange={(e) => {
                          const nextColor = e.target.value;
                          runEditorRef.current?.applyFormat({ color: nextColor });
                        }}
                        className="h-10 w-10 cursor-pointer rounded border border-slate-200"
                      />
                    </>
                  )}
                  {(selectedEl.type === 'rect' ||
                    selectedEl.type === 'ellipse' ||
                    selectedEl.type === 'line') && (
                    <label className="flex items-center gap-1.5">
                      <span>Color</span>
                      <input
                        type="color"
                        value={
                          selectedEl.type === 'line'
                            ? selectedEl.stroke || '#1D4ED8'
                            : selectedEl.fill || '#1D4ED8'
                        }
                        onChange={(e) =>
                          updateEl(
                            selectedEl.id,
                            selectedEl.type === 'line'
                              ? { stroke: e.target.value }
                              : { fill: e.target.value }
                          )
                        }
                        className="h-8 w-10 cursor-pointer rounded border border-slate-200"
                      />
                    </label>
                  )}

                  {/* Rotation control for WYSIWYG parity across editor/PDF/PPTX/PNG */}
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label="Rotate counter-clockwise 15 degrees"
                      onClick={() =>
                        updateEl(selectedEl.id, {
                          rotation: (((selectedEl.rotation || 0) - 15 + 540) % 360) - 180,
                        })
                      }
                      className="flex h-9 w-9 items-center justify-center rounded border border-slate-200 dark:border-slate-700"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                    </button>
                    <input
                      type="number"
                      aria-label="Rotation angle in degrees"
                      min={-180}
                      max={180}
                      value={Math.round(selectedEl.rotation || 0)}
                      onChange={(e) =>
                        updateEl(selectedEl.id, { rotation: Number(e.target.value) || 0 })
                      }
                      className="h-9 w-14 rounded border border-slate-200 px-1.5 text-center tabular-nums dark:border-slate-700 dark:bg-slate-900"
                    />
                    <button
                      type="button"
                      aria-label="Rotate clockwise 15 degrees"
                      onClick={() =>
                        updateEl(selectedEl.id, {
                          rotation: (((selectedEl.rotation || 0) + 15 + 540) % 360) - 180,
                        })
                      }
                      className="flex h-9 w-9 items-center justify-center rounded border border-slate-200 dark:border-slate-700"
                    >
                      <RotateCw className="h-3.5 w-3.5" />
                    </button>
                  </div>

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
                  onFocus={(e) =>
                    e.currentTarget.scrollIntoView({ block: 'center', behavior: 'smooth' })
                  }
                  placeholder="Speaker notes for this slide..."
                  className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-base text-slate-700 placeholder:text-slate-400 sm:text-xs dark:border-slate-800 dark:bg-[#161B22] dark:text-slate-300"
                />
              </div>
            )}

            {/* Mobile Horizontal Slide Strip with 1-tap + Slide */}
            <div className="scroll-touch-x mt-3 flex w-full items-center gap-2 overflow-x-auto pb-1 lg:hidden">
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
                  <div className="pointer-events-none">
                    <ScaledSlideStage slide={s} />
                  </div>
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
                <div className="pointer-events-none">
                  <ScaledSlideStage slide={s} />
                </div>
              </button>
            ))}
          </div>
        </aside>
      </div>

      {/* Bottom Toolbar */}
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
                  activeSlide?.background === bg
                    ? 'border-blue-600 ring-2 ring-blue-600/30'
                    : 'border-slate-300'
                }`}
              />
            ))}
          </div>
          <span className="tabular-nums text-slate-500">
            Slide {activeSlideIdx + 1} / {state.slides.length}
          </span>
        </div>
      </footer>

      {/* Unified Export / Import Bottom Sheet (works on 360px phones) */}
      <Modal
        open={exportSheetOpen}
        onClose={() => setExportSheetOpen(false)}
        title="Export & Import"
        subtitle="960×540 WYSIWYG output with offline Devanagari shaping"
        maxWidth="max-w-md"
      >
        <div className="space-y-2.5">
          <button
            type="button"
            disabled={Boolean(exporting)}
            onClick={() => void handleExportPdf()}
            className="flex min-h-[48px] w-full items-center justify-between rounded-xl bg-amber-600 px-4 py-3 text-sm font-medium text-white hover:bg-amber-700 disabled:opacity-60"
          >
            <span className="flex items-center gap-2.5">
              <FileText className="h-4 w-4" />
              <span>{exporting === 'pdf' ? 'Exporting PDF...' : 'Export PDF'}</span>
            </span>
            <span className="text-xs text-amber-100">.pdf</span>
          </button>

          <button
            type="button"
            disabled={Boolean(exporting)}
            onClick={() => void handleExportPptx()}
            className="flex min-h-[48px] w-full items-center justify-between rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
          >
            <span className="flex items-center gap-2.5">
              <Download className="h-4 w-4" />
              <span>{exporting === 'pptx' ? 'Exporting PPTX...' : 'Export PowerPoint'}</span>
            </span>
            <span className="text-xs text-slate-500">.pptx</span>
          </button>

          <button
            type="button"
            disabled={Boolean(exporting)}
            onClick={() => void handleExportCurrentSlidePng()}
            className="flex min-h-[48px] w-full items-center justify-between rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
          >
            <span className="flex items-center gap-2.5">
              <FileImage className="h-4 w-4" />
              <span>
                {exporting === 'png'
                  ? 'Rendering PNG...'
                  : `Export Slide ${activeSlideIdx + 1} as Image`}
              </span>
            </span>
            <span className="text-xs text-slate-500">.png</span>
          </button>

          <button
            type="button"
            disabled={Boolean(exporting)}
            onClick={() => void handleExportAllSlidesPng()}
            className="flex min-h-[48px] w-full items-center justify-between rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
          >
            <span className="flex items-center gap-2.5">
              <Images className="h-4 w-4" />
              <span>
                {exporting === 'all-png'
                  ? 'Rendering Slides...'
                  : `Export All ${state.slides.length} Slides as PNG`}
              </span>
            </span>
            <span className="text-xs text-slate-500">PNG</span>
          </button>

          <div className="border-t border-slate-200 pt-2.5 dark:border-slate-700">
            <button
              type="button"
              disabled={Boolean(exporting)}
              onClick={() => pptxInputRef.current?.click()}
              className="flex min-h-[48px] w-full items-center justify-between rounded-xl border border-dashed border-slate-300 px-4 py-3 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <span className="flex items-center gap-2.5">
                <FileUp className="h-4 w-4" />
                <span>Import PPTX</span>
              </span>
              <span className="text-xs text-slate-500">Replace deck</span>
            </button>
          </div>
        </div>
      </Modal>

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
            {state.slides[presentIdx] && <ScaledSlideStage slide={state.slides[presentIdx]} />}
          </div>
          <div className="mt-6 flex items-center gap-4 text-sm text-white">
            <button
              type="button"
              disabled={presentIdx === 0}
              onClick={() => setPresentIdx((i) => Math.max(0, i - 1))}
              className="min-h-[44px] rounded-lg bg-white/10 px-4 py-2 disabled:opacity-30"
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
              className="min-h-[44px] rounded-lg bg-white/10 px-4 py-2 disabled:opacity-30"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
