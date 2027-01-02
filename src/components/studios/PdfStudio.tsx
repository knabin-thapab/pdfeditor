import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bold,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  Circle,
  Copy,
  Crop,
  Download,
  Eraser,
  FileImage,
  FilePenLine,
  FilePlus,
  FlipHorizontal2,
  FlipVertical2,
  Highlighter,
  History,
  ImagePlus,
  Italic,
  Layers,
  Minus,
  MousePointer2,
  PanelLeft,
  PenTool,
  Plus,
  Redo2,
  RefreshCw,
  RotateCcw,
  RotateCw,
  ScanText,
  Scissors,
  Signature,
  Square,
  Trash2,
  Type,
  Underline,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { CoverPageData, DocumentRecord, PdfAnnotation, PdfDocState, PdfPageMeta, RichTextRun } from '../../types';
import { loadBlob, saveBlob, saveDocument, saveVersionSnapshot } from '../../lib/db';
import {
  closePdfDoc,
  exportEditedPdf,
  extractPdfImageBlocks,
  extractPdfTextBlocks,
  generatePdfThumbnail,
  isRenderingCancelledError,
  openPdfFromBlob,
  renderPdfPageToCanvas,
  type ExtractedPdfImageBlock,
  type ExtractedPdfTextBlock,
  type LoadedPdfDoc,
  type PdfRenderTask,
  type RenderedPageMetrics,
} from '../../lib/pdfEngine';
import {
  buildCssImageFilter,
  extractCanvasRegionAsDataUrl,
  isCropActive,
  normalizeImageCrop,
} from '../../lib/imageEditUtils';
import {
  buildSmoothSvgPath,
  pdfHistoryReducer,
  pickMedianColorHex,
  pickTextInkHex,
  resolveAnnotationFontSizePt,
  simplifyPointerPoints,
  visualFontSizeToCssPx,
} from '../../lib/pdfGeometry';
import { normalizeRuns } from '../../lib/richText';
import { buildCoverPagePdfBlob } from '../../lib/coverPdfEngine';
import { renderPageForOcr } from '../../lib/ocrEngine';
import { downloadBlob, processImageFile, sanitizeFileName, uid } from '../../lib/utils';
import { useAutosave } from '../../hooks/useAutosave';
import { SaveStatusIndicator } from '../ui/SaveStatusIndicator';
import { Modal } from '../ui/Modal';
import { PageThumbnailDrawer, type DrawerPageItem } from '../ui/PageThumbnailDrawer';
import {
  RichTextRunEditor,
  RichTextRunsView,
  type RichTextRunEditorHandle,
} from '../ui/RichTextRunEditor';
import { CoverPageEditor } from '../CoverPageEditor';
import { OcrScannerModal } from '../OcrScannerModal';
import { PdfImageEditorModal, type PdfImageEditorSavePayload } from '../PdfImageEditorModal';

type PdfTool =
  | 'select'
  | 'edit-text'
  | 'edit-image'
  | 'text'
  | 'highlight'
  | 'underline'
  | 'draw'
  | 'rect'
  | 'ellipse'
  | 'arrow';

interface PdfStudioProps {
  doc: DocumentRecord;
  onBack: () => void;
  onDocUpdated: (next: DocumentRecord) => void;
  onNotify: (msg: string, type?: 'info' | 'success' | 'error') => void;
}

const COLORS = ['#1D4ED8', '#DC2626', '#059669', '#D97706', '#111827', '#FACC15'];

function parsePageSelection(input: string, maxPages: number): number[] {
  const out = new Set<number>();
  const parts = input.split(',').map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    if (p.includes('-')) {
      const [aStr, bStr] = p.split('-');
      const a = parseInt(aStr, 10);
      const b = parseInt(bStr, 10);
      if (Number.isFinite(a) && Number.isFinite(b)) {
        const lo = Math.max(1, Math.min(a, b));
        const hi = Math.min(maxPages, Math.max(a, b));
        for (let i = lo; i <= hi; i++) out.add(i - 1);
      }
    } else {
      const n = parseInt(p, 10);
      if (Number.isFinite(n) && n >= 1 && n <= maxPages) out.add(n - 1);
    }
  }
  return Array.from(out).sort((a, b) => a - b);
}

function cssFamilyForAnnotation(ann: PdfAnnotation): string {
  if (ann.fontFamily === 'times') {
    return '"Times New Roman", Times, Georgia, serif';
  }
  if (ann.fontFamily === 'courier') {
    return '"JetBrains Mono", "Courier New", Courier, monospace';
  }
  return '"DM Sans", "Helvetica Neue", Helvetica, Arial, sans-serif';
}

interface PendingTextEdit {
  annId: string;
  isNew: boolean;
  isReplacement: boolean;
  originalText: string;
  snapshotBeforeEdit: PdfDocState;
}

export const PdfStudio: React.FC<PdfStudioProps> = ({
  doc,
  onBack,
  onDocUpdated,
  onNotify,
}) => {
  const initialState: PdfDocState = (doc.state as PdfDocState) || {
    pages: [],
    annotations: [],
    extraBlobIds: [],
    ocrTextByPage: {},
    zoom: 1,
    currentPage: 0,
  };

  // Atomic Undo/Redo history reducer — immune to stale closures, duplicates, and page switching
  const [history, dispatchHistory] = useReducer(pdfHistoryReducer, {
    past: [],
    present: initialState,
    future: [],
  });
  const state = history.present;
  const canUndo = history.past.length > 0;
  const canRedo = history.future.length > 0;

  const [currentPageIdx, setCurrentPageIdx] = useState<number>(
    Math.min(initialState.currentPage || 0, Math.max(0, initialState.pages.length - 1))
  );
  const [zoom, setZoom] = useState<number>(initialState.zoom || 1);
  const [pinchPreviewScale, setPinchPreviewScale] = useState<number>(1);
  const [containerWidth, setContainerWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? Math.min(window.innerWidth - 24, 900) : 760
  );

  const [tool, setTool] = useState<PdfTool>('select');
  const [color, setColor] = useState<string>('#1D4ED8');
  const [strokeWidth, setStrokeWidth] = useState<number>(3);
  const [selectedAnnId, setSelectedAnnId] = useState<string | null>(null);
  const [editingTextId, setEditingTextId] = useState<string | null>(null);

  const [loadingPdf, setLoadingPdf] = useState(true);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [canvasMetrics, setCanvasMetrics] = useState<RenderedPageMetrics>({
    width: 595,
    height: 842,
    pageWidthPt: 595.28,
    pageHeightPt: 841.89,
    rotation: 0,
    scale: 1,
  });
  const [exporting, setExporting] = useState(false);

  // Modals & Drawers
  const [pagesModalOpen, setPagesModalOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [coverOpen, setCoverOpen] = useState(false);
  const [pageThumbs, setPageThumbs] = useState<Record<string, string>>({});
  const thumbsInFlightRef = useRef<Set<string>>(new Set());
  const pageThumbsRef = useRef<Record<string, string>>({});
  pageThumbsRef.current = pageThumbs;

  const [signModalOpen, setSignModalOpen] = useState(false);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [extractRange, setExtractRange] = useState('1');
  const [ocrModalOpen, setOcrModalOpen] = useState(false);
  const [imageEditorOpen, setImageEditorOpen] = useState(false);
  const [showInfoBar, setShowInfoBar] = useState(true);
  const [detectedTextBlocks, setDetectedTextBlocks] = useState<ExtractedPdfTextBlock[]>([]);
  const [scanningText, setScanningText] = useState(false);
  const [detectedImageBlocks, setDetectedImageBlocks] = useState<ExtractedPdfImageBlock[]>([]);
  const [scanningImages, setScanningImages] = useState(false);

  const stateRef = useRef<PdfDocState>(state);
  stateRef.current = state;

  const pendingEditRef = useRef<PendingTextEdit | null>(null);
  const replaceTargetAnnIdRef = useRef<string | null>(null);
  const runEditorRef = useRef<RichTextRunEditorHandle>(null);
  const [activeRunStyle, setActiveRunStyle] = useState<{
    bold: boolean;
    italic: boolean;
    color: string;
    fontSize: number;
    hasSelection: boolean;
  }>({ bold: false, italic: false, color: '#111827', fontSize: 12, hasSelection: false });

  const loadedPdfsRef = useRef<Map<string, LoadedPdfDoc>>(new Map());
  const activeRenderTaskRef = useRef<PdfRenderTask | null>(null);
  const scrollViewportRef = useRef<HTMLDivElement>(null);
  const pdfCanvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const replaceImageInputRef = useRef<HTMLInputElement>(null);
  const mergeInputRef = useRef<HTMLInputElement>(null);
  const sigCanvasRef = useRef<HTMLCanvasElement>(null);
  const sigDrawingRef = useRef(false);

  // Active interaction refs
  const dragRef = useRef<{
    mode: 'draw-new' | 'move' | 'resize';
    startX: number;
    startY: number;
    annId?: string;
    origX?: number;
    origY?: number;
    origW?: number;
    origH?: number;
    moved?: boolean;
    wasSelectedText?: boolean;
    snapshotBeforeGesture?: PdfDocState;
    draftAnn?: PdfAnnotation;
    pointerId?: number;
  } | null>(null);
  const [draftAnn, setDraftAnn] = useState<PdfAnnotation | null>(null);
  const pinchStateRef = useRef<{ initialDist: number; initialZoom: number; currentScale: number } | null>(null);

  const autosave = useAutosave<PdfDocState>({
    value: state,
    onSave: async (nextState) => {
      const updated: DocumentRecord = {
        ...doc,
        state: { ...nextState, zoom, currentPage: currentPageIdx },
        pageCount: nextState.pages.length,
        updatedAt: Date.now(),
        hasLocalChanges: true,
      };
      const saved = await saveDocument(updated);
      onDocUpdated(saved);
    },
    onAutoSnapshot: async (nextState) => {
      await saveVersionSnapshot(doc.id, { ...nextState, zoom, currentPage: currentPageIdx }, 'Auto-save', true);
    },
  });

  const pushState = useCallback((updater: (prev: PdfDocState) => PdfDocState) => {
    dispatchHistory({ type: 'UPDATE', updater });
  }, []);

  /**
   * Commits the currently open text edit cleanly.
   * - If it's a brand-new replacement and the user didn't change the text (or emptied it),
   *   restores the exact pre-edit state so ZERO unwanted white patches are left behind!
   * - If it's a brand-new Add Text box left blank, removes it cleanly!
   * - If text actually changed, keeps the single atomic history entry from before editing started!
   */
  const commitActiveTextEdit = useCallback((mode: 'commit' | 'cancel' = 'commit') => {
    const pending = pendingEditRef.current;
    if (!pending) {
      setEditingTextId(null);
      return;
    }
    pendingEditRef.current = null;
    setEditingTextId(null);

    const current = stateRef.current;
    const editedAnn = current.annotations.find((a) => a.id === pending.annId);

    if (mode === 'cancel') {
      dispatchHistory({ type: 'REPLACE_PRESENT', next: pending.snapshotBeforeEdit });
      if (pending.isNew) setSelectedAnnId(null);
      return;
    }

    if (!editedAnn) return;

    const trimmed = (editedAnn.text || '').trim();
    const unchanged = editedAnn.text === pending.originalText;

    if (pending.isNew) {
      if ((pending.isReplacement && unchanged) || (!pending.isReplacement && trimmed.length === 0)) {
        // Restore cleanly with zero orphaned overlay or history entry
        dispatchHistory({ type: 'REPLACE_PRESENT', next: pending.snapshotBeforeEdit });
        setSelectedAnnId(null);
        return;
      }
      // If replacement text was cleared entirely, delete the replacement? No, allow deliberate text deletion
      // (clearing original PDF text intentionally keeps the cover mask!).
      dispatchHistory({
        type: 'FINALIZE_GESTURE',
        snapshotBeforeGesture: pending.snapshotBeforeEdit,
      });
      return;
    }

    // Existing annotation edited
    if (!pending.isReplacement && trimmed.length === 0) {
      // Deleting all text of a non-replacement Add Text box removes it cleanly
      const withoutEmpty: PdfDocState = {
        ...current,
        annotations: current.annotations.filter((a) => a.id !== pending.annId),
      };
      dispatchHistory({ type: 'REPLACE_PRESENT', next: withoutEmpty });
      dispatchHistory({
        type: 'FINALIZE_GESTURE',
        snapshotBeforeGesture: pending.snapshotBeforeEdit,
      });
      setSelectedAnnId(null);
      return;
    }
    // FINALIZE_GESTURE compares full annotation state (including text, runs, fontSizePt, color, bold, italic)
    // so both text edits and formatting-only edits are recorded atomically with zero duplicate entries.
    dispatchHistory({
      type: 'FINALIZE_GESTURE',
      snapshotBeforeGesture: pending.snapshotBeforeEdit,
    });
  }, []);

  const switchTool = useCallback(
    (nextTool: PdfTool) => {
      if (pendingEditRef.current) {
        commitActiveTextEdit('commit');
      }
      if (nextTool !== 'select') {
        setSelectedAnnId(null);
      }
      setTool(nextTool);
    },
    [commitActiveTextEdit]
  );

  const handleUndo = useCallback(() => {
    if (pendingEditRef.current) {
      commitActiveTextEdit('cancel');
      return;
    }
    dispatchHistory({ type: 'UNDO' });
    setSelectedAnnId(null);
    setEditingTextId(null);
  }, [commitActiveTextEdit]);

  const handleRedo = useCallback(() => {
    if (pendingEditRef.current) {
      commitActiveTextEdit('commit');
    }
    dispatchHistory({ type: 'REDO' });
    setSelectedAnnId(null);
    setEditingTextId(null);
  }, [commitActiveTextEdit]);

  // Track real scroll viewport width with ResizeObserver (works across desktop, tablet, mobile resize)
  useEffect(() => {
    const el = scrollViewportRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const updateSize = () => {
      const style = window.getComputedStyle(el);
      const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const avail = Math.max(240, Math.min(el.clientWidth - padX, 920));
      setContainerWidth(avail);
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Keyboard shortcuts on desktop (never hijack Backspace/Delete/typing inside contentEditable!)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const targetEl = e.target as HTMLElement | null;
      const tag = targetEl?.tagName?.toLowerCase();
      const isEditingEditable =
        Boolean(targetEl?.isContentEditable) ||
        Boolean(targetEl?.closest?.('[contenteditable="true"]')) ||
        Boolean(pendingEditRef.current) ||
        Boolean(editingTextId);
      if (e.key === 'Escape' && pendingEditRef.current) {
        e.preventDefault();
        commitActiveTextEdit('cancel');
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void autosave.saveNow();
        onNotify('Saved locally', 'success');
        return;
      }
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || isEditingEditable) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedAnnId) {
        e.preventDefault();
        pushState((prev) => ({
          ...prev,
          annotations: prev.annotations.filter((a) => a.id !== selectedAnnId),
        }));
        setSelectedAnnId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [autosave, commitActiveTextEdit, editingTextId, handleRedo, handleUndo, onNotify, pushState, selectedAnnId]);

  // Load original & extra PDF blobs via PDF.js
  useEffect(() => {
    let cancelled = false;
    const loadSources = async () => {
      setLoadingPdf(true);
      setPdfError(null);
      try {
        if (doc.originalBlobKey && !loadedPdfsRef.current.has('original')) {
          const blob = await loadBlob(doc.originalBlobKey);
          if (blob) {
            const pdf = await openPdfFromBlob(blob);
            if (!cancelled) {
              loadedPdfsRef.current.set('original', pdf);
            } else {
              void closePdfDoc(pdf);
            }
          } else if (stateRef.current.pages.some((p) => p.sourceDocKey === 'original')) {
            throw new Error('Original PDF file could not be found in local storage.');
          }
        }
        for (const extraId of stateRef.current.extraBlobIds || []) {
          if (!loadedPdfsRef.current.has(extraId)) {
            const blob = await loadBlob(extraId);
            if (blob) {
              const pdf = await openPdfFromBlob(blob);
              if (!cancelled) {
                loadedPdfsRef.current.set(extraId, pdf);
              } else {
                void closePdfDoc(pdf);
              }
            }
          }
        }
        if (!cancelled) setLoadingPdf(false);
      } catch (err) {
        if (!cancelled) {
          setPdfError(err instanceof Error ? err.message : 'Unable to open PDF file.');
          setLoadingPdf(false);
        }
      }
    };
    void loadSources();
    return () => {
      cancelled = true;
    };
  }, [doc.originalBlobKey, state.extraBlobIds?.length]);

  // Cleanup PDF.js proxies & render tasks on unmount
  useEffect(() => {
    const cache = loadedPdfsRef.current;
    return () => {
      try {
        activeRenderTaskRef.current?.cancel();
      } catch {
        // Ignore cancel errors
      }
      activeRenderTaskRef.current = null;
      cache.forEach((pdf) => {
        void closePdfDoc(pdf);
      });
      cache.clear();
    };
  }, []);

  const currentPageMeta: PdfPageMeta | undefined = state.pages[currentPageIdx];

  // Render active page with strict cancellation so concurrent zoom/switch never corrupts canvas
  useEffect(() => {
    let active = true;
    // Cancel any previous in-flight render task immediately
    if (activeRenderTaskRef.current) {
      try {
        activeRenderTaskRef.current.cancel();
      } catch {
        // Ignore
      }
      activeRenderTaskRef.current = null;
    }

    const render = async () => {
      if (loadingPdf || !pdfCanvasRef.current || !currentPageMeta) return;
      const canvas = pdfCanvasRef.current;

      // Determine true visual unscaled dimensions accounting for rotation
      const isSwapped = ((currentPageMeta.rotation || 0) % 180) !== 0;
      const rawW = currentPageMeta.width || 595.28;
      const rawH = currentPageMeta.height || 841.89;
      const approxVisualW = isSwapped ? rawH : rawW;
      const fitScale = Math.max(0.35, containerWidth / Math.max(1, approxVisualW));
      const effectiveScale = Math.min(3.5, fitScale * zoom);

      if (currentPageMeta.sourceDocKey === 'blank') {
        const pageW = isSwapped ? rawH : rawW;
        const pageH = isSwapped ? rawW : rawH;
        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        const cssW = Math.max(1, Math.round(pageW * effectiveScale));
        const cssH = Math.max(1, Math.round(pageH * effectiveScale));
        canvas.width = Math.max(1, Math.round(cssW * dpr));
        canvas.height = Math.max(1, Math.round(cssH * dpr));
        canvas.style.width = `${cssW}px`;
        canvas.style.height = `${cssH}px`;
        const ctx = canvas.getContext('2d', { alpha: false });
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, cssW, cssH);
        }
        if (active) {
          setCanvasMetrics({
            width: cssW,
            height: cssH,
            pageWidthPt: pageW,
            pageHeightPt: pageH,
            rotation: currentPageMeta.rotation || 0,
            scale: cssW / Math.max(1, pageW),
          });
        }
        return;
      }

      const pdfDoc = loadedPdfsRef.current.get(currentPageMeta.sourceDocKey);
      if (!pdfDoc) return;
      try {
        const metrics = await renderPdfPageToCanvas(
          pdfDoc,
          currentPageMeta.sourcePageIndex + 1,
          canvas,
          effectiveScale,
          currentPageMeta.rotation || 0,
          (task) => {
            if (!active) {
              try {
                task.cancel();
              } catch {
                // Ignore
              }
            } else {
              activeRenderTaskRef.current = task;
            }
          }
        );
        if (active) {
          activeRenderTaskRef.current = null;
          setCanvasMetrics(metrics);
        }
      } catch (err) {
        if (!active || isRenderingCancelledError(err)) return;
        setPdfError(err instanceof Error ? err.message : 'Failed to render page.');
      }
    };
    void render();
    return () => {
      active = false;
      if (activeRenderTaskRef.current) {
        try {
          activeRenderTaskRef.current.cancel();
        } catch {
          // Ignore
        }
        activeRenderTaskRef.current = null;
      }
    };
  }, [loadingPdf, currentPageMeta, zoom, currentPageIdx, containerWidth]);

  // Extract real embedded text blocks whenever user activates "Edit Text" mode or switches/rotates page
  useEffect(() => {
    if (tool !== 'edit-text' || loadingPdf || !currentPageMeta) {
      setDetectedTextBlocks([]);
      return;
    }
    if (currentPageMeta.sourceDocKey === 'blank') {
      setDetectedTextBlocks([]);
      onNotify('Blank page has no existing text yet. Use Add Text to place text.', 'info');
      return;
    }
    const pdfDoc = loadedPdfsRef.current.get(currentPageMeta.sourceDocKey);
    if (!pdfDoc) return;
    let cancelled = false;
    setScanningText(true);
    setDetectedTextBlocks([]);
    extractPdfTextBlocks(pdfDoc, currentPageMeta.sourcePageIndex + 1, currentPageMeta.rotation || 0)
      .then((blocks) => {
        if (cancelled) return;
        setDetectedTextBlocks(blocks);
        if (blocks.length === 0) {
          onNotify(
            'This page appears scanned or image-based with no selectable text. Use Add Text + Cover BG or run OCR.',
            'info'
          );
        }
      })
      .catch(() => {
        if (!cancelled) setDetectedTextBlocks([]);
      })
      .finally(() => {
        if (!cancelled) setScanningText(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tool, loadingPdf, currentPageMeta?.id, currentPageMeta?.sourceDocKey, currentPageMeta?.sourcePageIndex, currentPageMeta?.rotation, onNotify]);

  // Detect real embedded PDF raster images whenever "Edit Img" mode is active
  useEffect(() => {
    if (tool !== 'edit-image' || loadingPdf || !currentPageMeta) {
      setDetectedImageBlocks([]);
      return;
    }
    if (currentPageMeta.sourceDocKey === 'blank') {
      setDetectedImageBlocks([]);
      onNotify('Blank page has no embedded images yet. Tap Image to insert one.', 'info');
      return;
    }
    const pdfDoc = loadedPdfsRef.current.get(currentPageMeta.sourceDocKey);
    if (!pdfDoc) return;
    let cancelled = false;
    setScanningImages(true);
    setDetectedImageBlocks([]);
    extractPdfImageBlocks(pdfDoc, currentPageMeta.sourcePageIndex + 1, currentPageMeta.rotation || 0)
      .then((blocks) => {
        if (cancelled) return;
        setDetectedImageBlocks(blocks);
        if (blocks.length === 0) {
          onNotify('No embedded raster images detected on this page. Tap Image to add one.', 'info');
        }
      })
      .catch(() => {
        if (!cancelled) setDetectedImageBlocks([]);
      })
      .finally(() => {
        if (!cancelled) setScanningImages(false);
      });
    return () => {
      cancelled = true;
    };
  }, [tool, loadingPdf, currentPageMeta?.id, currentPageMeta?.sourceDocKey, currentPageMeta?.sourcePageIndex, currentPageMeta?.rotation, onNotify]);

  /**
   * Samples the true paper/background color just outside the tight text box using a
   * multi-point median so stray rules/borders/glyphs don't corrupt the sampled color.
   */
  const sampleBgHexAt = useCallback((nx: number, ny: number, nw: number, nh: number): string => {
    const canvas = pdfCanvasRef.current;
    if (!canvas) return '#FFFFFF';
    const ctx = canvas.getContext('2d');
    if (!ctx) return '#FFFFFF';
    const cw = canvas.width;
    const ch = canvas.height;
    const offX = Math.max(2, Math.min(8, Math.round(cw * 0.004)));
    const offY = Math.max(2, Math.min(6, Math.round(ch * 0.003)));
    const leftX = Math.max(0, Math.floor(nx * cw) - offX);
    const rightX = Math.min(cw - 1, Math.ceil((nx + nw) * cw) + offX);
    const topY = Math.max(0, Math.floor(ny * ch) - offY);
    const botY = Math.min(ch - 1, Math.ceil((ny + nh) * ch) + offY);
    const midX = Math.min(cw - 1, Math.max(0, Math.floor((nx + nw / 2) * cw)));
    const q1X = Math.min(cw - 1, Math.max(0, Math.floor((nx + nw * 0.25) * cw)));
    const q3X = Math.min(cw - 1, Math.max(0, Math.floor((nx + nw * 0.75) * cw)));
    const midY = Math.min(ch - 1, Math.max(0, Math.floor((ny + nh / 2) * ch)));

    const coords = [
      [leftX, midY],
      [rightX, midY],
      [leftX, topY],
      [rightX, topY],
      [leftX, botY],
      [rightX, botY],
      [q1X, topY],
      [midX, topY],
      [q3X, topY],
      [q1X, botY],
      [midX, botY],
      [q3X, botY],
    ];
    const samples: Array<[number, number, number, number]> = [];
    for (const [px, py] of coords) {
      try {
        const d = ctx.getImageData(px, py, 1, 1).data;
        samples.push([d[0], d[1], d[2], d[3]]);
      } catch {
        // Ignore read errors
      }
    }
    return pickMedianColorHex(samples);
  }, []);

  /**
   * Samples the real ink color of the text glyphs inside the tight bounding box.
   */
  const sampleInkHexAt = useCallback(
    (nx: number, ny: number, nw: number, nh: number, bgHex: string): string => {
      const canvas = pdfCanvasRef.current;
      if (!canvas) return '#111827';
      const ctx = canvas.getContext('2d');
      if (!ctx) return '#111827';
      const cw = canvas.width;
      const ch = canvas.height;
      const sx = Math.max(0, Math.floor(nx * cw));
      const sy = Math.max(0, Math.floor(ny * ch));
      const sw = Math.max(1, Math.min(cw - sx, Math.ceil(nw * cw)));
      const sh = Math.max(1, Math.min(ch - sy, Math.ceil(nh * ch)));
      try {
        const data = ctx.getImageData(sx, sy, sw, sh).data;
        const step = Math.max(1, Math.floor((sw * sh) / 600));
        const pixels: Array<[number, number, number, number]> = [];
        for (let i = 0; i < sw * sh; i += step) {
          const o = i * 4;
          pixels.push([data[o], data[o + 1], data[o + 2], data[o + 3]]);
        }
        return pickTextInkHex(pixels, bgHex);
      } catch {
        return '#111827';
      }
    },
    []
  );

  const openExistingTextForEdit = useCallback((ann: PdfAnnotation) => {
    const basePt = resolveAnnotationFontSizePt(ann, canvasMetrics.pageWidthPt);
    setActiveRunStyle({
      bold: ann.fontWeight === 'bold',
      italic: ann.fontStyle === 'italic',
      color: ann.color || '#111827',
      fontSize: basePt,
      hasSelection: false,
    });
    pendingEditRef.current = {
      annId: ann.id,
      isNew: false,
      isReplacement: Boolean(ann.isReplacement || ann.coverRect),
      originalText: ann.text || '',
      snapshotBeforeEdit: stateRef.current,
    };
    setSelectedAnnId(ann.id);
    setEditingTextId(ann.id);
  }, [canvasMetrics.pageWidthPt]);

  const replaceDetectedTextBlock = useCallback(
    (block: ExtractedPdfTextBlock) => {
      if (pendingEditRef.current) {
        commitActiveTextEdit('commit');
      }

      // If this exact block was already replaced on this page, reopen it instead of stacking duplicates!
      const existing = stateRef.current.annotations.find(
        (a) =>
          a.pageIndex === currentPageIdx &&
          a.type === 'text' &&
          (a.sourceBlockId === block.id ||
            (a.coverRect &&
              Math.abs(a.coverRect.x - block.coverRect.x) < 0.005 &&
              Math.abs(a.coverRect.y - block.coverRect.y) < 0.005))
      );
      if (existing) {
        openExistingTextForEdit(existing);
        setTool('select');
        return;
      }

      const bgHex = sampleBgHexAt(block.coverRect.x, block.coverRect.y, block.coverRect.w, block.coverRect.h);
      const inkColor = sampleInkHexAt(block.x, block.y, block.w, block.h, bgHex);

      const snapshotBefore = stateRef.current;
      const id = uid('ann');
      const newAnn: PdfAnnotation = {
        id,
        pageIndex: currentPageIdx,
        type: 'text',
        // Exact tight coordinates matching original PDF glyphs — ZERO bloat into neighbors!
        x: block.x,
        y: block.y,
        w: block.w,
        h: block.h,
        baselineY: block.baselineY,
        coverRect: { ...block.coverRect },
        sourceBlockId: block.id,
        isReplacement: true,
        originalText: block.str,
        text: block.str,
        fontSizePt: block.fontSizePt,
        fontSize: block.fontSize,
        fontFamily: block.fontFamily,
        fontWeight: block.fontWeight,
        fontStyle: block.fontStyle,
        lineHeight: block.lineHeight,
        rotation: block.rotationDeg || 0,
        color: inkColor,
        fillColor: bgHex,
      };

      pendingEditRef.current = {
        annId: id,
        isNew: true,
        isReplacement: true,
        originalText: block.str,
        snapshotBeforeEdit: snapshotBefore,
      };
      // Sync toolbar style immediately to the original PDF text's exact size, weight, style & ink color
      setActiveRunStyle({
        bold: block.fontWeight === 'bold',
        italic: block.fontStyle === 'italic',
        color: inkColor,
        fontSize: block.fontSizePt,
        hasSelection: false,
      });

      dispatchHistory({
        type: 'LIVE_PATCH',
        updater: (prev) => ({ ...prev, annotations: [...prev.annotations, newAnn] }),
      });
      setSelectedAnnId(id);
      setEditingTextId(id);
      setTool('select');
    },
    [commitActiveTextEdit, currentPageIdx, openExistingTextForEdit, sampleBgHexAt, sampleInkHexAt]
  );

  const getNormalizedPoint = (clientX: number, clientY: number) => {
    const rect = overlayRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    };
  };

  const handleOverlayPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.target !== overlayRef.current) return;
    if (pendingEditRef.current) {
      commitActiveTextEdit('commit');
      return;
    }

    const pt = getNormalizedPoint(e.clientX, e.clientY);

    if (tool === 'select' || tool === 'edit-text' || tool === 'edit-image') {
      setSelectedAnnId(null);
      return;
    }

    if (tool === 'text') {
      const snapshotBefore = stateRef.current;
      const id = uid('ann');
      const defaultPt = 12;
      const boxW = Math.min(0.42, Math.max(0.18, 0.97 - pt.x));
      const safeX = Math.max(0.02, Math.min(pt.x, 0.97 - boxW));
      const boxH = Math.max(0.028, (defaultPt * 1.45) / Math.max(1, canvasMetrics.pageHeightPt));
      const newAnn: PdfAnnotation = {
        id,
        pageIndex: currentPageIdx,
        type: 'text',
        x: safeX,
        y: Math.min(pt.y, 0.94),
        w: boxW,
        h: boxH,
        text: '',
        fontSizePt: defaultPt,
        fontSize: Math.round((defaultPt / Math.max(1, canvasMetrics.pageWidthPt)) * 600),
        fontFamily: 'helvetica',
        fontWeight: 'normal',
        fontStyle: 'normal',
        lineHeight: 1.2,
        color,
        fillColor: 'transparent',
      };
      pendingEditRef.current = {
        annId: id,
        isNew: true,
        isReplacement: false,
        originalText: '',
        snapshotBeforeEdit: snapshotBefore,
      };
      setActiveRunStyle({
        bold: false,
        italic: false,
        color,
        fontSize: defaultPt,
        hasSelection: false,
      });
      dispatchHistory({
        type: 'LIVE_PATCH',
        updater: (prev) => ({ ...prev, annotations: [...prev.annotations, newAnn] }),
      });
      setSelectedAnnId(id);
      setEditingTextId(id);
      setTool('select');
      return;
    }

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore pointer capture errors on synthetic events
    }

    const id = uid('ann');
    const ann: PdfAnnotation = {
      id,
      pageIndex: currentPageIdx,
      type: tool,
      x: pt.x,
      y: pt.y,
      w: tool === 'underline' ? 0.001 : 0.001,
      h: tool === 'underline' ? 0.002 : 0.001,
      color: tool === 'highlight' && color === '#1D4ED8' ? '#FACC15' : color,
      strokeWidth: tool === 'underline' ? Math.max(2, strokeWidth) : strokeWidth,
      opacity: tool === 'highlight' ? 0.34 : 1,
      points: tool === 'draw' ? [pt] : undefined,
    };
    dragRef.current = {
      mode: 'draw-new',
      startX: pt.x,
      startY: pt.y,
      draftAnn: ann,
      pointerId: e.pointerId,
    };
    setDraftAnn(ann);
  };

  const handleOverlayPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const pt = getNormalizedPoint(e.clientX, e.clientY);

    if (drag.mode === 'draw-new' && drag.draftAnn) {
      let next: PdfAnnotation;
      if (drag.draftAnn.type === 'draw') {
        const existing = drag.draftAnn.points || [];
        const last = existing[existing.length - 1];
        if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 0.0018) return;
        next = { ...drag.draftAnn, points: [...existing, pt] };
      } else if (drag.draftAnn.type === 'arrow') {
        next = { ...drag.draftAnn, w: pt.x - drag.startX, h: pt.y - drag.startY };
      } else if (drag.draftAnn.type === 'underline') {
        const x = Math.min(drag.startX, pt.x);
        const w = Math.abs(pt.x - drag.startX);
        next = { ...drag.draftAnn, x, y: drag.startY, w, h: 0.001 };
      } else {
        const x = Math.min(drag.startX, pt.x);
        const y = Math.min(drag.startY, pt.y);
        const w = Math.abs(pt.x - drag.startX);
        const h = Math.abs(pt.y - drag.startY);
        next = { ...drag.draftAnn, x, y, w, h };
      }
      drag.draftAnn = next;
      setDraftAnn(next);
      return;
    }

    if (drag.mode === 'move' && drag.annId) {
      const dx = pt.x - drag.startX;
      const dy = pt.y - drag.startY;
      if (Math.hypot(dx, dy) < 0.004 && !drag.moved) return;
      drag.moved = true;
      dispatchHistory({
        type: 'LIVE_PATCH',
        updater: (prev) => ({
          ...prev,
          annotations: prev.annotations.map((a) =>
            a.id === drag.annId
              ? {
                  ...a,
                  x: Math.max(0, Math.min(0.98, (drag.origX || 0) + dx)),
                  y: Math.max(0, Math.min(0.98, (drag.origY || 0) + dy)),
                }
              : a
          ),
        }),
      });
      return;
    }

    if (drag.mode === 'resize' && drag.annId) {
      const dx = pt.x - drag.startX;
      const dy = pt.y - drag.startY;
      dispatchHistory({
        type: 'LIVE_PATCH',
        updater: (prev) => ({
          ...prev,
          annotations: prev.annotations.map((a) =>
            a.id === drag.annId
              ? {
                  ...a,
                  w: Math.max(0.02, Math.min(1 - a.x, (drag.origW || 0.1) + dx)),
                  h: Math.max(0.014, Math.min(1 - a.y, (drag.origH || 0.03) + dy)),
                }
              : a
          ),
        }),
      });
    }
  };

  const finishOverlayPointer = (cancelled = false) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.pointerId !== undefined && overlayRef.current) {
      try {
        if (overlayRef.current.hasPointerCapture(drag.pointerId)) {
          overlayRef.current.releasePointerCapture(drag.pointerId);
        }
      } catch {
        // Ignore
      }
    }

    if (drag.mode === 'draw-new' && drag.draftAnn) {
      if (!cancelled) {
        const d = drag.draftAnn;
        const simplified =
          d.type === 'draw' && d.points ? { ...d, points: simplifyPointerPoints(d.points) } : d;
        const valid =
          simplified.type === 'draw'
            ? (simplified.points?.length || 0) > 1
            : simplified.type === 'underline'
              ? simplified.w > 0.008
              : Math.abs(simplified.w) > 0.006 || Math.abs(simplified.h) > 0.006;
        if (valid) {
          pushState((prev) => ({ ...prev, annotations: [...prev.annotations, simplified] }));
          setSelectedAnnId(simplified.id);
        }
      }
      setDraftAnn(null);
    } else if ((drag.mode === 'move' || drag.mode === 'resize') && drag.snapshotBeforeGesture) {
      if (cancelled) {
        dispatchHistory({ type: 'REPLACE_PRESENT', next: drag.snapshotBeforeGesture });
      } else if (drag.mode === 'move' && !drag.moved && drag.wasSelectedText && drag.annId) {
        // Short second tap on already-selected text opens it for editing (mobile-friendly!)
        const tapped = stateRef.current.annotations.find((a) => a.id === drag.annId);
        dragRef.current = null;
        if (tapped && tapped.type === 'text') {
          openExistingTextForEdit(tapped);
        }
        return;
      } else {
        dispatchHistory({
          type: 'FINALIZE_GESTURE',
          snapshotBeforeGesture: drag.snapshotBeforeGesture,
        });
      }
    }
    dragRef.current = null;
  };

  const startMoveAnn = (e: React.PointerEvent, ann: PdfAnnotation) => {
    if (tool !== 'select') return;
    e.stopPropagation();
    if (editingTextId === ann.id) return;
    if (pendingEditRef.current) {
      commitActiveTextEdit('commit');
    }
    const wasSelectedText = selectedAnnId === ann.id && ann.type === 'text';
    setSelectedAnnId(ann.id);
    const pt = getNormalizedPoint(e.clientX, e.clientY);
    try {
      overlayRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    dragRef.current = {
      mode: 'move',
      startX: pt.x,
      startY: pt.y,
      annId: ann.id,
      origX: ann.x,
      origY: ann.y,
      moved: false,
      wasSelectedText,
      snapshotBeforeGesture: stateRef.current,
      pointerId: e.pointerId,
    };
  };

  const startResizeAnn = (e: React.PointerEvent, ann: PdfAnnotation) => {
    e.stopPropagation();
    if (pendingEditRef.current) {
      commitActiveTextEdit('commit');
    }
    const pt = getNormalizedPoint(e.clientX, e.clientY);
    try {
      overlayRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // Ignore
    }
    dragRef.current = {
      mode: 'resize',
      startX: pt.x,
      startY: pt.y,
      annId: ann.id,
      origW: ann.w,
      origH: ann.h,
      snapshotBeforeGesture: stateRef.current,
      pointerId: e.pointerId,
    };
  };

  // Smooth CSS-preview pinch-to-zoom — avoids thrashing PDF.js canvas during gesture
  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchStateRef.current = {
        initialDist: Math.max(10, Math.hypot(dx, dy)),
        initialZoom: zoom,
        currentScale: 1,
      };
    }
  };
  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchStateRef.current) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const rawRatio = dist / pinchStateRef.current.initialDist;
      const clampedTarget = Math.max(0.5, Math.min(2.6, pinchStateRef.current.initialZoom * rawRatio));
      const previewScale = clampedTarget / pinchStateRef.current.initialZoom;
      pinchStateRef.current.currentScale = previewScale;
      setPinchPreviewScale(previewScale);
    }
  };
  const handleTouchEnd = (e: React.TouchEvent) => {
    if (pinchStateRef.current && e.touches.length < 2) {
      const finalZoom = Math.max(
        0.5,
        Math.min(2.6, Number((pinchStateRef.current.initialZoom * pinchStateRef.current.currentScale).toFixed(2)))
      );
      pinchStateRef.current = null;
      setPinchPreviewScale(1);
      if (Math.abs(finalZoom - zoom) >= 0.02) {
        setZoom(finalZoom);
      }
    }
  };

  // Insert Image
  const handleInsertImage = async (file: File) => {
    try {
      const processed = await processImageFile(file, 1400, 0.85);
      const ratio = processed.height / Math.max(1, processed.width);
      const w = 0.34;
      const h = Math.min(0.45, w * ratio * (canvasMetrics.width / Math.max(1, canvasMetrics.height)));
      const newAnn: PdfAnnotation = {
        id: uid('ann'),
        pageIndex: currentPageIdx,
        type: 'image',
        x: 0.33,
        y: 0.25,
        w,
        h,
        rotation: 0,
        imageDataUrl: processed.dataUrl,
      };
      pushState((prev) => ({ ...prev, annotations: [...prev.annotations, newAnn] }));
      setSelectedAnnId(newAnn.id);
      setTool('select');
      onNotify('Image inserted. Select it to crop, replace, flip, or rotate.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to insert image.', 'error');
    }
  };

  // Replace an existing image annotation (inserted or extracted embedded PDF image)
  const handleReplaceImageFile = async (file: File) => {
    const targetId = replaceTargetAnnIdRef.current || selectedAnnId;
    if (!targetId) return;
    try {
      const processed = await processImageFile(file, 1400, 0.88);
      const target = stateRef.current.annotations.find((a) => a.id === targetId);
      if (!target) return;
      const ratio = processed.height / Math.max(1, processed.width);
      // Keep the same slot width & origin; adjust height smoothly while keeping inside page bounds
      const maxH = Math.max(0.05, 0.98 - target.y);
      const nextH = target.coverRect
        ? target.h
        : Math.min(maxH, Math.max(0.04, target.w * ratio * (canvasMetrics.width / Math.max(1, canvasMetrics.height))));
      pushState((prev) => ({
        ...prev,
        annotations: prev.annotations.map((a) =>
          a.id === targetId
            ? {
                ...a,
                imageDataUrl: processed.dataUrl,
                imageCrop: undefined,
                flipX: false,
                flipY: false,
                h: nextH,
              }
            : a
        ),
      }));
      setSelectedAnnId(targetId);
      onNotify('Image replaced cleanly.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to replace image.', 'error');
    } finally {
      replaceTargetAnnIdRef.current = null;
    }
  };

  const triggerReplaceImage = (annId: string) => {
    replaceTargetAnnIdRef.current = annId;
    replaceImageInputRef.current?.click();
  };

  // Turn a detected embedded PDF image into a fully editable annotation (crop / replace / move / flip / erase)
  const selectEmbeddedPdfImage = useCallback(
    (block: ExtractedPdfImageBlock) => {
      const existing = stateRef.current.annotations.find(
        (a) =>
          a.pageIndex === currentPageIdx &&
          a.type === 'image' &&
          (a.sourceBlockId === block.id ||
            (a.coverRect &&
              Math.abs(a.coverRect.x - block.coverRect.x) < 0.01 &&
              Math.abs(a.coverRect.y - block.coverRect.y) < 0.01))
      );
      if (existing) {
        setSelectedAnnId(existing.id);
        setTool('select');
        return;
      }

      const canvas = pdfCanvasRef.current;
      if (!canvas) {
        onNotify('Page canvas is still loading. Try again in a moment.', 'info');
        return;
      }
      const extractedUrl = extractCanvasRegionAsDataUrl(canvas, block.x, block.y, block.w, block.h, 1500);
      if (!extractedUrl) {
        onNotify('Unable to extract this embedded image region.', 'error');
        return;
      }
      const bgHex = sampleBgHexAt(block.coverRect.x, block.coverRect.y, block.coverRect.w, block.coverRect.h);
      const id = uid('ann');
      const newAnn: PdfAnnotation = {
        id,
        pageIndex: currentPageIdx,
        type: 'image',
        x: block.x,
        y: block.y,
        w: block.w,
        h: block.h,
        rotation: 0,
        isReplacement: true,
        sourceBlockId: block.id,
        coverRect: { ...block.coverRect },
        fillColor: bgHex,
        imageDataUrl: extractedUrl,
      };
      pushState((prev) => ({ ...prev, annotations: [...prev.annotations, newAnn] }));
      setSelectedAnnId(id);
      setTool('select');
      onNotify('Image selected. Use Crop, Replace, Flip, or Erase in the toolbar.', 'success');
    },
    [currentPageIdx, onNotify, pushState, sampleBgHexAt]
  );

  const handleApplyImageEditor = (payload: PdfImageEditorSavePayload) => {
    if (!selectedAnnId) return;
    pushState((prev) => ({
      ...prev,
      annotations: prev.annotations.map((a) => {
        if (a.id !== selectedAnnId) return a;
        let nextH = a.h;
        if (payload.visibleAspect && Number.isFinite(payload.visibleAspect) && payload.visibleAspect > 0) {
          const pageRatio = canvasMetrics.width / Math.max(1, canvasMetrics.height);
          const computedH = (a.w * pageRatio) / payload.visibleAspect;
          nextH = Math.max(0.03, Math.min(Math.max(0.05, 0.98 - a.y), computedH));
        }
        return {
          ...a,
          imageCrop: payload.imageCrop,
          flipX: payload.flipX,
          flipY: payload.flipY,
          rotation: payload.rotation,
          opacity: payload.opacity,
          imageFilters: payload.imageFilters,
          h: nextH,
        };
      }),
    }));
    setImageEditorOpen(false);
    onNotify('Image edits applied.', 'success');
  };

  const duplicateSelectedImage = (ann: PdfAnnotation) => {
    const copy: PdfAnnotation = {
      ...ann,
      id: uid('ann'),
      x: Math.min(0.95 - ann.w, ann.x + 0.03),
      y: Math.min(0.95 - ann.h, ann.y + 0.03),
      coverRect: undefined,
      sourceBlockId: undefined,
      isReplacement: false,
      fillColor: 'transparent',
    };
    pushState((prev) => ({ ...prev, annotations: [...prev.annotations, copy] }));
    setSelectedAnnId(copy.id);
    onNotify('Duplicated image.', 'info');
  };

  // Signature pad
  const sigStart = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = sigCanvasRef.current;
    if (!c) return;
    const rect = c.getBoundingClientRect();
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const scaleX = c.width / Math.max(1, rect.width);
    const scaleY = c.height / Math.max(1, rect.height);
    sigDrawingRef.current = true;
    ctx.strokeStyle = color;
    ctx.lineWidth = 3 * scaleX;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo((e.clientX - rect.left) * scaleX, (e.clientY - rect.top) * scaleY);
  };
  const sigMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!sigDrawingRef.current || !sigCanvasRef.current) return;
    const c = sigCanvasRef.current;
    const rect = c.getBoundingClientRect();
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const scaleX = c.width / Math.max(1, rect.width);
    const scaleY = c.height / Math.max(1, rect.height);
    ctx.lineTo((e.clientX - rect.left) * scaleX, (e.clientY - rect.top) * scaleY);
    ctx.stroke();
  };
  const sigEnd = () => {
    sigDrawingRef.current = false;
  };
  const applySignature = () => {
    if (!sigCanvasRef.current) return;
    const dataUrl = sigCanvasRef.current.toDataURL('image/png');
    const newAnn: PdfAnnotation = {
      id: uid('ann'),
      pageIndex: currentPageIdx,
      type: 'signature',
      x: 0.3,
      y: 0.72,
      w: 0.32,
      h: 0.12,
      rotation: 0,
      imageDataUrl: dataUrl,
    };
    pushState((prev) => ({ ...prev, annotations: [...prev.annotations, newAnn] }));
    setSelectedAnnId(newAnn.id);
    setSignModalOpen(false);
    setTool('select');
  };

  // Page navigation cleanly commits pending text edit first
  const goToPage = (idx: number) => {
    if (pendingEditRef.current) commitActiveTextEdit('commit');
    setSelectedAnnId(null);
    setCurrentPageIdx(Math.max(0, Math.min(state.pages.length - 1, idx)));
  };

  // Page management helpers
  const insertBlankPage = () => {
    if (pendingEditRef.current) commitActiveTextEdit('commit');
    const blank: PdfPageMeta = {
      id: uid('pg'),
      sourceDocKey: 'blank',
      sourcePageIndex: 0,
      rotation: 0,
      width: 595.28,
      height: 841.89,
    };
    pushState((prev) => {
      const nextPages = [...prev.pages];
      nextPages.splice(currentPageIdx + 1, 0, blank);
      const nextAnns = prev.annotations.map((a) =>
        a.pageIndex > currentPageIdx ? { ...a, pageIndex: a.pageIndex + 1 } : a
      );
      return { ...prev, pages: nextPages, annotations: nextAnns };
    });
    setCurrentPageIdx((p) => p + 1);
    onNotify('Blank page inserted.', 'success');
  };

  const duplicatePage = (idx: number) => {
    if (pendingEditRef.current) commitActiveTextEdit('commit');
    pushState((prev) => {
      const target = prev.pages[idx];
      if (!target) return prev;
      const nextPages = [...prev.pages];
      nextPages.splice(idx + 1, 0, { ...target, id: uid('pg') });
      const shifted = prev.annotations.map((a) =>
        a.pageIndex > idx ? { ...a, pageIndex: a.pageIndex + 1 } : a
      );
      const cloned = prev.annotations
        .filter((a) => a.pageIndex === idx)
        .map((a) => ({ ...a, id: uid('ann'), pageIndex: idx + 1 }));
      return { ...prev, pages: nextPages, annotations: [...shifted, ...cloned] };
    });
    onNotify('Page duplicated.', 'success');
  };

  const deletePage = (idx: number) => {
    if (state.pages.length <= 1) {
      onNotify('A PDF must keep at least one page.', 'info');
      return;
    }
    if (pendingEditRef.current) commitActiveTextEdit('commit');
    pushState((prev) => {
      const nextPages = prev.pages.filter((_, i) => i !== idx);
      const nextAnns = prev.annotations
        .filter((a) => a.pageIndex !== idx)
        .map((a) => (a.pageIndex > idx ? { ...a, pageIndex: a.pageIndex - 1 } : a));
      return { ...prev, pages: nextPages, annotations: nextAnns };
    });
    setCurrentPageIdx((p) => Math.max(0, Math.min(p, state.pages.length - 2)));
    onNotify('Page removed.', 'info');
  };

  const reorderPage = (fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0) return;
    if (fromIdx >= state.pages.length || toIdx >= state.pages.length) return;
    if (pendingEditRef.current) commitActiveTextEdit('commit');
    const origOrder = state.pages.map((_, i) => i);
    const [movedOrig] = origOrder.splice(fromIdx, 1);
    origOrder.splice(toIdx, 0, movedOrig);
    const newIndexForOld = new Map<number, number>();
    origOrder.forEach((oldI, newI) => newIndexForOld.set(oldI, newI));

    pushState((prev) => {
      const nextPages = [...prev.pages];
      const [moved] = nextPages.splice(fromIdx, 1);
      nextPages.splice(toIdx, 0, moved);
      const nextAnns = prev.annotations.map((a) => ({
        ...a,
        pageIndex: newIndexForOld.get(a.pageIndex) ?? a.pageIndex,
      }));
      return { ...prev, pages: nextPages, annotations: nextAnns };
    });
    setCurrentPageIdx((prevIdx) => newIndexForOld.get(prevIdx) ?? prevIdx);
  };

  const movePage = (idx: number, dir: -1 | 1) => {
    const dest = idx + dir;
    if (dest < 0 || dest >= state.pages.length) return;
    reorderPage(idx, dest);
  };

  // Lazily generate page thumbnails without infinite re-trigger loops
  useEffect(() => {
    if (!drawerOpen || loadingPdf) return;
    let cancelled = false;

    (async () => {
      for (const page of stateRef.current.pages) {
        if (cancelled) return;
        const cacheKey = `${page.id}_${page.rotation || 0}`;
        if (
          page.sourceDocKey === 'blank' ||
          pageThumbsRef.current[cacheKey] ||
          thumbsInFlightRef.current.has(cacheKey)
        ) {
          continue;
        }
        const pdfDoc = loadedPdfsRef.current.get(page.sourceDocKey);
        if (!pdfDoc) continue;
        thumbsInFlightRef.current.add(cacheKey);
        try {
          const pdfPage = await pdfDoc.getPage(page.sourcePageIndex + 1);
          const baseRot = pdfPage.rotate || 0;
          const rot = (baseRot + (page.rotation || 0)) % 360;
          const baseVp = pdfPage.getViewport({ scale: 1, rotation: rot });
          const scale = Math.min(0.4, 180 / Math.max(1, baseVp.width));
          const vp = pdfPage.getViewport({ scale, rotation: rot });
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(vp.width));
          canvas.height = Math.max(1, Math.round(vp.height));
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            await pdfPage.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
            const url = canvas.toDataURL('image/jpeg', 0.68);
            if (!cancelled) {
              setPageThumbs((prev) => ({ ...prev, [cacheKey]: url }));
            }
          }
        } catch {
          // skip failed thumbnail gracefully
        } finally {
          thumbsInFlightRef.current.delete(cacheKey);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [drawerOpen, loadingPdf, state.pages]);

  const handleApplyCover = async (cover: CoverPageData) => {
    try {
      const { blob, thumbnailDataUrl, width, height } = await buildCoverPagePdfBlob(cover);
      const blobKey = uid('blob');
      await saveBlob(blobKey, blob);
      const loaded = await openPdfFromBlob(blob);
      loadedPdfsRef.current.set(blobKey, loaded);

      const newCoverId = uid('cover');
      const coverMeta: PdfPageMeta = {
        id: newCoverId,
        sourceDocKey: blobKey,
        sourcePageIndex: 0,
        rotation: 0,
        width,
        height,
      };
      setPageThumbs((prev) => ({ ...prev, [`${newCoverId}_0`]: thumbnailDataUrl }));

      pushState((prev) => {
        const replacingExisting = prev.pages[0]?.id.startsWith('cover_');
        if (replacingExisting) {
          const nextPages = [coverMeta, ...prev.pages.slice(1)];
          return {
            ...prev,
            pages: nextPages,
            extraBlobIds: [...(prev.extraBlobIds || []), blobKey],
            coverPage: cover,
          };
        }
        const nextPages = [coverMeta, ...prev.pages];
        const nextAnns = prev.annotations.map((a) => ({ ...a, pageIndex: a.pageIndex + 1 }));
        return {
          ...prev,
          pages: nextPages,
          annotations: nextAnns,
          extraBlobIds: [...(prev.extraBlobIds || []), blobKey],
          coverPage: cover,
        };
      });
      setCurrentPageIdx(0);
      onNotify('Cover page applied to PDF.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to create cover page.', 'error');
    }
  };

  const handleRemoveCover = () => {
    if (!state.pages[0]?.id.startsWith('cover_')) {
      pushState((prev) => ({ ...prev, coverPage: undefined }));
      return;
    }
    if (state.pages.length <= 1) {
      onNotify('Cannot remove the only page in the PDF.', 'info');
      return;
    }
    pushState((prev) => {
      const nextPages = prev.pages.slice(1);
      const nextAnns = prev.annotations
        .filter((a) => a.pageIndex !== 0)
        .map((a) => ({ ...a, pageIndex: a.pageIndex - 1 }));
      return { ...prev, pages: nextPages, annotations: nextAnns, coverPage: undefined };
    });
    setCurrentPageIdx(0);
    onNotify('Cover page removed.', 'info');
  };

  const hasPdfCover = Boolean(state.coverPage?.enabled && state.pages[0]?.id.startsWith('cover_'));

  const drawerPages: DrawerPageItem[] = state.pages.map((p, idx) => {
    const isCover = p.id.startsWith('cover_');
    return {
      id: p.id,
      label: isCover ? 'Cover Page' : `Page ${idx + 1}`,
      badge: isCover ? 'Front' : p.sourceDocKey === 'blank' ? 'Blank' : undefined,
      thumbnailUrl: pageThumbs[`${p.id}_${p.rotation || 0}`],
      snippetText: isCover ? state.coverPage?.title : p.sourceDocKey === 'blank' ? 'Blank page' : undefined,
      isCover,
    };
  });

  const rotatePage = (idx: number, delta: number) => {
    pushState((prev) => ({
      ...prev,
      pages: prev.pages.map((p, i) =>
        i === idx ? { ...p, rotation: ((p.rotation || 0) + delta + 360) % 360 } : p
      ),
    }));
  };

  const setCropPage = (idx: number, frac: number) => {
    pushState((prev) => ({
      ...prev,
      pages: prev.pages.map((p, i) =>
        i === idx
          ? {
              ...p,
              crop: frac > 0 ? { top: frac, right: frac, bottom: frac, left: frac } : undefined,
            }
          : p
      ),
    }));
  };

  const handleMergePdf = async (file: File) => {
    try {
      const meta = await generatePdfThumbnail(file, 200);
      const blobKey = uid('blob');
      await saveBlob(blobKey, file);
      const loaded = await openPdfFromBlob(file);
      loadedPdfsRef.current.set(blobKey, loaded);

      const newPages: PdfPageMeta[] = meta.pageSizes.map((ps, i) => ({
        id: uid('pg'),
        sourceDocKey: blobKey,
        sourcePageIndex: i,
        rotation: 0,
        width: ps.width,
        height: ps.height,
      }));
      pushState((prev) => ({
        ...prev,
        pages: [...prev.pages, ...newPages],
        extraBlobIds: [...(prev.extraBlobIds || []), blobKey],
      }));
      onNotify(`Merged ${newPages.length} pages from ${file.name}.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to merge PDF.', 'error');
    }
  };

  const handleExportPdf = async (compress: boolean, extractOnly = false) => {
    if (pendingEditRef.current) commitActiveTextEdit('commit');
    setExporting(true);
    try {
      await autosave.saveNow();
      let selectedPageIndices: number[] | undefined;
      if (extractOnly) {
        selectedPageIndices = parsePageSelection(extractRange, stateRef.current.pages.length);
        if (selectedPageIndices.length === 0) {
          onNotify('Enter valid page numbers (for example: 1, 3-5).', 'error');
          return;
        }
      }
      const bytes = await exportEditedPdf(doc.originalBlobKey, stateRef.current, {
        compress,
        selectedPageIndices,
      });
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' });
      const suffix = extractOnly ? '-extracted' : compress ? '-compressed' : '-edited';
      downloadBlob(blob, `${sanitizeFileName(doc.title)}${suffix}.pdf`);
      onNotify('PDF exported successfully.', 'success');
      setExportModalOpen(false);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'PDF export failed.', 'error');
    } finally {
      setExporting(false);
    }
  };

  const handleDownloadOriginal = async () => {
    if (!doc.originalBlobKey) return;
    const orig = await loadBlob(doc.originalBlobKey);
    if (!orig) {
      onNotify('Original PDF blob not available.', 'error');
      return;
    }
    downloadBlob(orig, doc.originalFileName || `${doc.title}-original.pdf`);
  };

  const handleExportCurrentPagePng = async () => {
    if (pendingEditRef.current) commitActiveTextEdit('commit');
    setExporting(true);
    let tempPdf: LoadedPdfDoc | null = null;
    try {
      await autosave.saveNow();
      const bytes = await exportEditedPdf(doc.originalBlobKey, stateRef.current, {
        selectedPageIndices: [currentPageIdx],
      });
      const pdfBlob = new Blob([bytes.buffer as ArrayBuffer], { type: 'application/pdf' });
      tempPdf = await openPdfFromBlob(pdfBlob);
      const canvas = document.createElement('canvas');
      await renderPdfPageToCanvas(tempPdf, 1, canvas, 2, 0);
      const pngBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('Failed to encode page image.'))),
          'image/png'
        );
      });
      downloadBlob(pngBlob, `${sanitizeFileName(doc.title)}-page-${currentPageIdx + 1}.png`);
      setExportModalOpen(false);
      onNotify(`Page ${currentPageIdx + 1} exported as PNG.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Image export failed.', 'error');
    } finally {
      if (tempPdf) await closePdfDoc(tempPdf);
      setExporting(false);
    }
  };

  const handleSaveCheckpoint = async () => {
    if (pendingEditRef.current) commitActiveTextEdit('commit');
    await autosave.saveNow();
    await saveVersionSnapshot(doc.id, stateRef.current, `Checkpoint · ${stateRef.current.pages.length} pages`);
    onNotify('Version checkpoint saved locally.', 'success');
  };

  const getPageCanvasForOcr = useCallback(
    async (pageIndex: number, enhanceContrast: boolean): Promise<HTMLCanvasElement | null> => {
      const page = stateRef.current.pages[pageIndex];
      if (!page) return null;
      if (page.sourceDocKey === 'blank') {
        return pageIndex === currentPageIdx ? pdfCanvasRef.current : null;
      }
      const pdfDoc = loadedPdfsRef.current.get(page.sourceDocKey);
      if (!pdfDoc) {
        if (pageIndex === currentPageIdx && pdfCanvasRef.current) return pdfCanvasRef.current;
        return null;
      }
      return renderPageForOcr(pdfDoc, page.sourcePageIndex, page.rotation || 0, enhanceContrast);
    },
    [currentPageIdx]
  );

  const handleSaveOcrResults = useCallback(
    async (updates: Record<string, string>) => {
      const cur = stateRef.current;
      const nextState: PdfDocState = {
        ...cur,
        ocrTextByPage: {
          ...(cur.ocrTextByPage || {}),
          ...updates,
        },
      };
      dispatchHistory({ type: 'REPLACE_PRESENT', next: nextState });
      const updated: DocumentRecord = {
        ...doc,
        state: { ...nextState, zoom, currentPage: currentPageIdx },
        pageCount: nextState.pages.length,
        updatedAt: Date.now(),
        hasLocalChanges: true,
      };
      await saveDocument(updated);
      onDocUpdated(updated);
    },
    [doc, zoom, currentPageIdx, onDocUpdated]
  );

  const handleClearPageOcr = useCallback(
    async (pageKey: string) => {
      const cur = stateRef.current;
      const nextMap = { ...(cur.ocrTextByPage || {}) };
      delete nextMap[pageKey];
      const nextState: PdfDocState = {
        ...cur,
        ocrTextByPage: nextMap,
      };
      dispatchHistory({ type: 'REPLACE_PRESENT', next: nextState });
      const updated: DocumentRecord = {
        ...doc,
        state: { ...nextState, zoom, currentPage: currentPageIdx },
        pageCount: nextState.pages.length,
        updatedAt: Date.now(),
        hasLocalChanges: true,
      };
      await saveDocument(updated);
      onDocUpdated(updated);
      onNotify('Cleared saved OCR text for this page.', 'info');
    },
    [doc, zoom, currentPageIdx, onDocUpdated, onNotify]
  );

  const ocrIndexedCount = Object.values(state.ocrTextByPage || {}).filter((t) => t?.trim()).length;

  const pageAnnotations = state.annotations.filter((a) => a.pageIndex === currentPageIdx);
  const selectedAnn = pageAnnotations.find((a) => a.id === selectedAnnId) || null;
  const visibleAnnotations = draftAnn ? [...pageAnnotations, draftAnn] : pageAnnotations;

  // Map a reference strokeWidth (defined relative to 600px width) to exact rendered CSS pixels
  const cssStroke = (sw?: number) =>
    Math.max(1, ((sw ?? 3) / 600) * Math.max(1, canvasMetrics.width));

  return (
    <div className="studio-shell flex flex-col bg-[#ECEEF2] text-[#111827] dark:bg-[#0B0E13] dark:text-[#F1F5F9]">
      <input
        ref={imageInputRef}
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
        ref={replaceImageInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleReplaceImageFile(f);
          e.target.value = '';
        }}
      />
      <input
        ref={mergeInputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleMergePdf(f);
          e.target.value = '';
        }}
      />

      {/* Top Studio Header */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-1.5 border-b border-slate-200 bg-white px-2 dark:border-slate-800 dark:bg-[#131720] sm:gap-2 sm:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-0.5 sm:gap-1.5">
          <button
            type="button"
            onClick={async () => {
              if (pendingEditRef.current) commitActiveTextEdit('commit');
              await autosave.saveNow();
              onBack();
            }}
            aria-label="Back to workspace"
            className="flex h-10 w-9 shrink-0 items-center justify-center rounded-lg hover:bg-slate-100 active:scale-95 dark:hover:bg-slate-800 sm:w-10"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label="Open pages sidebar"
            title="Pages sidebar"
            className="flex h-10 w-9 shrink-0 items-center justify-center rounded-lg hover:bg-slate-100 active:scale-95 dark:hover:bg-slate-800 sm:w-10"
          >
            <PanelLeft className="h-4.5 w-4.5" />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">{doc.title}</h1>
            <SaveStatusIndicator
              status={autosave.status}
              errorMessage={autosave.errorMessage}
              onRetry={() => void autosave.saveNow()}
            />
          </div>
        </div>

        <div className="flex items-center gap-0.5 shrink-0 sm:gap-1">
          <button
            type="button"
            onClick={() => setCoverOpen(true)}
            title="Cover Page Editor"
            aria-label={hasPdfCover ? 'Edit Cover' : 'Cover'}
            className={`flex h-9 items-center gap-1.5 rounded-lg border px-2 text-xs font-medium transition-colors active:scale-95 whitespace-nowrap sm:px-2.5 ${
              hasPdfCover
                ? 'border-blue-300 bg-blue-50 text-blue-800 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-200'
                : 'border-slate-300 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800'
            }`}
          >
            <BookOpen className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{hasPdfCover ? 'Edit Cover' : 'Cover'}</span>
          </button>
          <button
            type="button"
            onClick={handleUndo}
            disabled={!canUndo && !editingTextId}
            aria-label="Undo"
            className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-slate-100 active:scale-95 disabled:opacity-30 dark:hover:bg-slate-800 sm:h-10 sm:w-10"
          >
            <Undo2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={!canRedo}
            aria-label="Redo"
            className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-slate-100 active:scale-95 disabled:opacity-30 dark:hover:bg-slate-800 sm:h-10 sm:w-10"
          >
            <Redo2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              if (pendingEditRef.current) commitActiveTextEdit('commit');
              setExtractRange(`1-${state.pages.length}`);
              setExportModalOpen(true);
            }}
            className="ml-0.5 flex min-h-[38px] items-center gap-1 rounded-lg bg-blue-700 px-2.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-blue-800 active:scale-95 whitespace-nowrap sm:gap-1.5 sm:px-3"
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
            Storage full — edits are kept safely in memory. Export PDF now to avoid losing work.
          </span>
          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExportPdf(false, false)}
            className="shrink-0 rounded bg-amber-700 px-2.5 py-1 font-medium text-white hover:bg-amber-800 disabled:opacity-50"
          >
            Export PDF
          </button>
        </div>
      )}

      {/* Info Notice Bar (hidden while an element is selected to keep screen spacious) */}
      {showInfoBar && !selectedAnn && (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-1.5 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
          <span className="truncate">
            {tool === 'edit-text'
              ? scanningText
                ? 'Scanning PDF page for editable text...'
                : `Edit Text: tap any outlined line (${detectedTextBlocks.length} found) to edit in place.`
              : tool === 'edit-image'
                ? scanningImages
                  ? 'Scanning PDF page for embedded images...'
                  : `Edit Img: tap any outlined image (${detectedImageBlocks.length} found) to crop, replace, flip, or erase.`
                : 'Tip: Use "Edit Text" or "Edit Img" to modify existing PDF content, or insert new items below.'}
          </span>
          <button
            type="button"
            onClick={() => setShowInfoBar(false)}
            className="shrink-0 font-medium text-slate-500 hover:text-slate-900 dark:hover:text-slate-200"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Selected Element Quick Inspector — single sleek horizontal row on mobile so PDF stays large */}
      {selectedAnn && (
        <div className="flex h-12 shrink-0 items-center gap-1.5 border-b border-slate-200 bg-white px-2 text-xs dark:border-slate-800 dark:bg-[#161B22] md:justify-center md:px-3">
          {/* Pinned Done / Cancel while typing text so they never scroll out of reach */}
          {editingTextId === selectedAnn.id && (
            <div className="flex shrink-0 items-center gap-1 border-r border-slate-200 pr-1.5 dark:border-slate-700">
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onPointerDown={(e) => {
                  if (e.pointerType === 'touch') e.preventDefault();
                }}
                onClick={() => commitActiveTextEdit('commit')}
                className="flex h-9 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 font-medium text-white transition-colors hover:bg-emerald-700 active:scale-95 whitespace-nowrap"
              >
                <Check className="h-3.5 w-3.5" />
                <span>Done</span>
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onPointerDown={(e) => {
                  if (e.pointerType === 'touch') e.preventDefault();
                }}
                onClick={() => commitActiveTextEdit('cancel')}
                aria-label="Cancel edit"
                title="Cancel edit"
                className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-300 bg-white font-medium text-slate-700 transition-colors hover:bg-slate-100 active:scale-95 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 sm:w-auto sm:gap-1 sm:px-2"
              >
                <X className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                <span className="hidden sm:inline">Cancel</span>
              </button>
            </div>
          )}

          {/* Horizontally scrollable single-row tool controls */}
          <div className="scroll-touch-x flex min-w-0 flex-1 flex-nowrap items-center gap-1 overflow-x-auto py-1 md:flex-initial">
            {editingTextId !== selectedAnn.id && (
              <span className="hidden shrink-0 pr-1 text-[11px] font-medium text-slate-500 capitalize dark:text-slate-400 sm:inline whitespace-nowrap">
                {selectedAnn.isReplacement ? 'Edited' : selectedAnn.type}
              </span>
            )}

            {(selectedAnn.type === 'image' || selectedAnn.type === 'signature') && (
              <>
                {selectedAnn.imageDataUrl && (
                  <button
                    type="button"
                    onClick={() => setImageEditorOpen(true)}
                    className="flex h-9 shrink-0 items-center gap-1 rounded-lg bg-blue-700 px-2.5 text-xs font-medium text-white hover:bg-blue-800 active:scale-95 whitespace-nowrap"
                  >
                    <Crop className="h-3.5 w-3.5" />
                    <span>Crop &amp; Edit</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => triggerReplaceImage(selectedAnn.id)}
                  className="flex h-9 shrink-0 items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 text-xs font-medium text-blue-700 hover:bg-blue-100 active:scale-95 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-200 whitespace-nowrap"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Replace</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    pushState((prev) => ({
                      ...prev,
                      annotations: prev.annotations.map((a) =>
                        a.id === selectedAnn.id ? { ...a, rotation: ((a.rotation || 0) - 90 + 360) % 360 } : a
                      ),
                    }))
                  }
                  aria-label="Rotate left 90 degrees"
                  className="flex h-9 shrink-0 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 text-xs dark:border-slate-600 dark:bg-slate-800 whitespace-nowrap"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>-90°</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    pushState((prev) => ({
                      ...prev,
                      annotations: prev.annotations.map((a) =>
                        a.id === selectedAnn.id ? { ...a, rotation: ((a.rotation || 0) + 90) % 360 } : a
                      ),
                    }))
                  }
                  aria-label="Rotate right 90 degrees"
                  className="flex h-9 shrink-0 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 text-xs dark:border-slate-600 dark:bg-slate-800 whitespace-nowrap"
                >
                  <RotateCw className="h-3.5 w-3.5" />
                  <span>+90°</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    pushState((prev) => ({
                      ...prev,
                      annotations: prev.annotations.map((a) =>
                        a.id === selectedAnn.id ? { ...a, flipX: !a.flipX } : a
                      ),
                    }))
                  }
                  aria-label="Flip horizontal"
                  title="Flip horizontal"
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border transition-colors active:scale-95 ${
                    selectedAnn.flipX
                      ? 'border-blue-600 bg-blue-600 text-white'
                      : 'border-slate-300 bg-white text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200'
                  }`}
                >
                  <FlipHorizontal2 className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    pushState((prev) => ({
                      ...prev,
                      annotations: prev.annotations.map((a) =>
                        a.id === selectedAnn.id ? { ...a, flipY: !a.flipY } : a
                      ),
                    }))
                  }
                  aria-label="Flip vertical"
                  title="Flip vertical"
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border transition-colors active:scale-95 ${
                    selectedAnn.flipY
                      ? 'border-blue-600 bg-blue-600 text-white'
                      : 'border-slate-300 bg-white text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200'
                  }`}
                >
                  <FlipVertical2 className="h-3.5 w-3.5" />
                </button>
                {selectedAnn.imageDataUrl && (
                  <button
                    type="button"
                    onClick={() => duplicateSelectedImage(selectedAnn)}
                    aria-label="Duplicate image"
                    title="Duplicate"
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-700 active:scale-95 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                )}
                {selectedAnn.coverRect && selectedAnn.imageDataUrl && (
                  <button
                    type="button"
                    onClick={() =>
                      pushState((prev) => ({
                        ...prev,
                        annotations: prev.annotations.map((a) =>
                          a.id === selectedAnn.id ? { ...a, imageDataUrl: undefined } : a
                        ),
                      }))
                    }
                    title="Erase original image with background cover"
                    className="flex h-9 shrink-0 items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 text-xs font-medium text-amber-800 active:scale-95 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200 whitespace-nowrap"
                  >
                    <Eraser className="h-3.5 w-3.5" />
                    <span>Erase</span>
                  </button>
                )}
              </>
            )}

            {selectedAnn.type === 'text' && (
              <>
                <select
                  aria-label="Font family"
                  value={selectedAnn.fontFamily || 'helvetica'}
                  onMouseDown={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    const nextFamily = e.target.value as 'helvetica' | 'times' | 'courier';
                    pushState((prev) => ({
                      ...prev,
                      annotations: prev.annotations.map((a) =>
                        a.id === selectedAnn.id ? { ...a, fontFamily: nextFamily } : a
                      ),
                    }));
                    if (editingTextId === selectedAnn.id) {
                      requestAnimationFrame(() => runEditorRef.current?.restoreSelection());
                    }
                  }}
                  className="h-9 shrink-0 rounded-lg border border-slate-300 bg-white px-2 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                >
                  <option value="helvetica">Sans</option>
                  <option value="times">Serif</option>
                  <option value="courier">Mono</option>
                </select>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onPointerDown={(e) => {
                    if (e.pointerType === 'touch') e.preventDefault();
                  }}
                  onClick={() => {
                    if (editingTextId === selectedAnn.id && runEditorRef.current) {
                      runEditorRef.current.applyFormat({ bold: !activeRunStyle.bold });
                      return;
                    }
                    pushState((prev) => ({
                      ...prev,
                      annotations: prev.annotations.map((a) =>
                        a.id === selectedAnn.id
                          ? {
                              ...a,
                              fontWeight: a.fontWeight === 'bold' ? 'normal' : 'bold',
                              runs: a.runs?.map((r) => ({ ...r, bold: a.fontWeight !== 'bold' })),
                            }
                          : a
                      ),
                    }));
                  }}
                  aria-label="Toggle bold"
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border transition-colors active:scale-95 ${
                    (editingTextId === selectedAnn.id ? activeRunStyle.bold : selectedAnn.fontWeight === 'bold')
                      ? 'border-blue-600 bg-blue-600 text-white'
                      : 'border-slate-300 bg-white text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200'
                  }`}
                >
                  <Bold className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onPointerDown={(e) => {
                    if (e.pointerType === 'touch') e.preventDefault();
                  }}
                  onClick={() => {
                    if (editingTextId === selectedAnn.id && runEditorRef.current) {
                      runEditorRef.current.applyFormat({ italic: !activeRunStyle.italic });
                      return;
                    }
                    pushState((prev) => ({
                      ...prev,
                      annotations: prev.annotations.map((a) =>
                        a.id === selectedAnn.id
                          ? {
                              ...a,
                              fontStyle: a.fontStyle === 'italic' ? 'normal' : 'italic',
                              runs: a.runs?.map((r) => ({ ...r, italic: a.fontStyle !== 'italic' })),
                            }
                          : a
                      ),
                    }));
                  }}
                  aria-label="Toggle italic"
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border transition-colors active:scale-95 ${
                    (editingTextId === selectedAnn.id ? activeRunStyle.italic : selectedAnn.fontStyle === 'italic')
                      ? 'border-blue-600 bg-blue-600 text-white'
                      : 'border-slate-300 bg-white text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200'
                  }`}
                >
                  <Italic className="h-3.5 w-3.5" />
                </button>
                <div className="flex shrink-0 items-center rounded-lg border border-slate-300 bg-white dark:border-slate-600 dark:bg-slate-800">
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onPointerDown={(e) => {
                      if (e.pointerType === 'touch') e.preventDefault();
                    }}
                    onClick={() => {
                      if (editingTextId === selectedAnn.id && runEditorRef.current) {
                        const nextPt = Math.max(5, Number((activeRunStyle.fontSize - 1).toFixed(1)));
                        runEditorRef.current.applyFormat({ fontSize: nextPt });
                        return;
                      }
                      pushState((prev) => ({
                        ...prev,
                        annotations: prev.annotations.map((a) => {
                          if (a.id !== selectedAnn.id) return a;
                          const curPt = resolveAnnotationFontSizePt(a, canvasMetrics.pageWidthPt);
                          const nextPt = Math.max(5, Number((curPt - 1).toFixed(1)));
                          return {
                            ...a,
                            fontSizePt: nextPt,
                            fontSize: Math.round((nextPt / canvasMetrics.pageWidthPt) * 600),
                            runs: a.runs?.map((r) => ({ ...r, fontSize: nextPt })),
                          };
                        }),
                      }));
                    }}
                    className="flex h-8.5 w-8 items-center justify-center rounded-l-lg text-slate-700 hover:bg-slate-100 active:scale-95 dark:text-slate-200 dark:hover:bg-slate-700"
                    aria-label="Decrease font size"
                  >
                    <Minus className="h-3.5 w-3.5" />
                  </button>
                  <span className="min-w-[30px] text-center text-[11px] font-medium tabular-nums text-slate-800 dark:text-slate-100">
                    {Math.round(
                      editingTextId === selectedAnn.id
                        ? activeRunStyle.fontSize
                        : resolveAnnotationFontSizePt(selectedAnn, canvasMetrics.pageWidthPt)
                    )}
                    pt
                  </span>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onPointerDown={(e) => {
                      if (e.pointerType === 'touch') e.preventDefault();
                    }}
                    onClick={() => {
                      if (editingTextId === selectedAnn.id && runEditorRef.current) {
                        const nextPt = Math.min(72, Number((activeRunStyle.fontSize + 1).toFixed(1)));
                        runEditorRef.current.applyFormat({ fontSize: nextPt });
                        return;
                      }
                      pushState((prev) => ({
                        ...prev,
                        annotations: prev.annotations.map((a) => {
                          if (a.id !== selectedAnn.id) return a;
                          const curPt = resolveAnnotationFontSizePt(a, canvasMetrics.pageWidthPt);
                          const nextPt = Math.min(72, Number((curPt + 1).toFixed(1)));
                          return {
                            ...a,
                            fontSizePt: nextPt,
                            fontSize: Math.round((nextPt / canvasMetrics.pageWidthPt) * 600),
                            runs: a.runs?.map((r) => ({ ...r, fontSize: nextPt })),
                          };
                        }),
                      }));
                    }}
                    className="flex h-8.5 w-8 items-center justify-center rounded-r-lg text-slate-700 hover:bg-slate-100 active:scale-95 dark:text-slate-200 dark:hover:bg-slate-700"
                    aria-label="Increase font size"
                  >
                    <Plus className="h-3.5 w-3.5" />
                  </button>
                </div>
                <input
                  type="color"
                  aria-label="Text color"
                  value={editingTextId === selectedAnn.id ? activeRunStyle.color : selectedAnn.color || '#111827'}
                  onPointerDown={() => {
                    if (editingTextId === selectedAnn.id) {
                      runEditorRef.current?.restoreSelection();
                    }
                  }}
                  onChange={(e) => {
                    const nextColor = e.target.value;
                    if (editingTextId === selectedAnn.id && runEditorRef.current) {
                      runEditorRef.current.applyFormat({ color: nextColor });
                      return;
                    }
                    pushState((prev) => ({
                      ...prev,
                      annotations: prev.annotations.map((a) =>
                        a.id === selectedAnn.id
                          ? {
                              ...a,
                              color: nextColor,
                              runs: a.runs?.map((r) => ({ ...r, color: nextColor })),
                            }
                          : a
                      ),
                    }));
                  }}
                  className="h-9 w-9 shrink-0 cursor-pointer rounded-lg border border-slate-300 bg-white p-0.5 dark:border-slate-600 dark:bg-slate-800"
                />
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() =>
                    pushState((prev) => ({
                      ...prev,
                      annotations: prev.annotations.map((a) => {
                        if (a.id !== selectedAnn.id) return a;
                        const turningOff = Boolean(a.fillColor && a.fillColor !== 'transparent');
                        const mask = a.coverRect ?? { x: a.x, y: a.y, w: a.w, h: a.h };
                        return {
                          ...a,
                          fillColor: turningOff
                            ? 'transparent'
                            : sampleBgHexAt(mask.x, mask.y, mask.w, mask.h),
                          coverRect: turningOff ? a.coverRect : mask,
                        };
                      }),
                    }))
                  }
                  className={`flex h-9 shrink-0 items-center rounded-lg border px-2.5 text-xs font-medium transition-colors active:scale-95 whitespace-nowrap ${
                    selectedAnn.fillColor && selectedAnn.fillColor !== 'transparent'
                      ? 'border-blue-600 bg-blue-600 text-white'
                      : 'border-slate-300 bg-white text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200'
                  }`}
                >
                  Cover BG
                </button>
                {editingTextId !== selectedAnn.id && (
                  <button
                    type="button"
                    onClick={() => openExistingTextForEdit(selectedAnn)}
                    className="flex h-9 shrink-0 items-center rounded-lg border border-blue-300 bg-blue-50 px-2.5 text-xs font-medium text-blue-700 dark:border-blue-700 dark:bg-blue-950/60 dark:text-blue-200 whitespace-nowrap"
                  >
                    Edit
                  </button>
                )}
              </>
            )}

            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                pendingEditRef.current = null;
                setEditingTextId(null);
                pushState((prev) => ({
                  ...prev,
                  annotations: prev.annotations.filter((a) => a.id !== selectedAnn.id),
                }));
                setSelectedAnnId(null);
              }}
              aria-label="Delete selected element"
              title="Delete"
              className="flex h-9 w-9 shrink-0 items-center justify-center gap-1 rounded-lg bg-red-600 text-white transition-colors hover:bg-red-700 active:scale-95 sm:w-auto sm:px-2.5"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Delete</span>
            </button>
          </div>
        </div>
      )}

      {/* Main Canvas Viewport — seamless touch & mouse scroll in both directions */}
      <div
        ref={scrollViewportRef}
        className="scroll-touch-both relative min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain p-3 pb-8 md:p-6"
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
      >
        {loadingPdf ? (
          <div className="flex h-full items-center justify-center text-sm text-slate-500">
            Rendering PDF page locally...
          </div>
        ) : pdfError ? (
          <div className="mx-auto max-w-md rounded-xl border border-red-200 bg-red-50 p-5 text-center text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
            <p className="font-semibold">Unable to display PDF</p>
            <p className="mt-1">{pdfError}</p>
          </div>
        ) : (
          <div className="mx-auto flex w-fit min-w-full flex-col items-center gap-3">
            <div
              className="relative shrink-0 origin-top bg-white shadow-lg ring-1 ring-slate-300/70 dark:ring-slate-700"
              style={{
                width: canvasMetrics.width,
                height: canvasMetrics.height,
                transform: pinchPreviewScale !== 1 ? `scale(${pinchPreviewScale})` : undefined,
                transition: pinchPreviewScale !== 1 ? 'none' : undefined,
              }}
            >
              <canvas ref={pdfCanvasRef} className="block" />

              {/* Visual crop overlay mask */}
              {currentPageMeta?.crop && (
                <div
                  className="pointer-events-none absolute inset-0 border-2 border-dashed border-blue-500"
                  style={{
                    top: `${currentPageMeta.crop.top * 100}%`,
                    right: `${currentPageMeta.crop.right * 100}%`,
                    bottom: `${currentPageMeta.crop.bottom * 100}%`,
                    left: `${currentPageMeta.crop.left * 100}%`,
                  }}
                />
              )}

              {/* Interactive Annotation Overlay */}
              <div
                ref={overlayRef}
                onPointerDown={handleOverlayPointerDown}
                onPointerMove={handleOverlayPointerMove}
                onPointerUp={() => finishOverlayPointer(false)}
                onPointerCancel={() => finishOverlayPointer(true)}
                style={{ WebkitTextSizeAdjust: 'none', textSizeAdjust: 'none' }}
                className={`absolute inset-0 ${
                  tool === 'select' || tool === 'edit-text' || tool === 'edit-image'
                    ? 'cursor-default touch-pan-x touch-pan-y'
                    : 'cursor-crosshair touch-none'
                }`}
              >
                {/* LAYER 1: Exact, tight coverRect masks for replaced PDF text AND replaced/erased PDF images.
                    Decoupled from the editable box so resizing/cropping/moving NEVER hides neighbors! */}
                {pageAnnotations.map((ann) => {
                  if (
                    (ann.type !== 'text' && ann.type !== 'image' && ann.type !== 'signature') ||
                    !ann.coverRect ||
                    !ann.fillColor ||
                    ann.fillColor === 'transparent'
                  ) {
                    return null;
                  }
                  return (
                    <div
                      key={`mask_${ann.id}`}
                      aria-hidden="true"
                      style={{
                        left: `${ann.coverRect.x * 100}%`,
                        top: `${ann.coverRect.y * 100}%`,
                        width: `${ann.coverRect.w * 100}%`,
                        height: `${ann.coverRect.h * 100}%`,
                        backgroundColor: ann.fillColor,
                      }}
                      className="pointer-events-none absolute"
                    />
                  );
                })}

                {/* LAYER 2: Proportional SVG layer for highlight, underline, draw, rect, ellipse, arrow */}
                <svg
                  className="pointer-events-none absolute inset-0 h-full w-full"
                  viewBox={`0 0 ${Math.max(1, canvasMetrics.width)} ${Math.max(1, canvasMetrics.height)}`}
                >
                  {visibleAnnotations.map((ann) => {
                    const cw = canvasMetrics.width;
                    const ch = canvasMetrics.height;
                    const sw = cssStroke(ann.strokeWidth);

                    if (ann.type === 'highlight') {
                      return (
                        <rect
                          key={ann.id}
                          x={ann.x * cw}
                          y={ann.y * ch}
                          width={Math.max(2, ann.w * cw)}
                          height={Math.max(2, ann.h * ch)}
                          fill={ann.color || '#FACC15'}
                          opacity={ann.opacity ?? 0.34}
                          style={{ mixBlendMode: 'multiply' }}
                        />
                      );
                    }
                    if (ann.type === 'underline') {
                      return (
                        <line
                          key={ann.id}
                          x1={ann.x * cw}
                          y1={(ann.y + ann.h) * ch}
                          x2={(ann.x + ann.w) * cw}
                          y2={(ann.y + ann.h) * ch}
                          stroke={ann.color || '#DC2626'}
                          strokeWidth={Math.max(1.5, sw)}
                          strokeLinecap="round"
                        />
                      );
                    }
                    if (ann.type === 'rect') {
                      return (
                        <rect
                          key={ann.id}
                          x={ann.x * cw}
                          y={ann.y * ch}
                          width={Math.max(1, ann.w * cw)}
                          height={Math.max(1, ann.h * ch)}
                          fill="transparent"
                          stroke={ann.color || '#1D4ED8'}
                          strokeWidth={sw}
                        />
                      );
                    }
                    if (ann.type === 'ellipse') {
                      return (
                        <ellipse
                          key={ann.id}
                          cx={(ann.x + ann.w / 2) * cw}
                          cy={(ann.y + ann.h / 2) * ch}
                          rx={Math.abs(ann.w / 2) * cw}
                          ry={Math.abs(ann.h / 2) * ch}
                          fill="transparent"
                          stroke={ann.color || '#1D4ED8'}
                          strokeWidth={sw}
                        />
                      );
                    }
                    if (ann.type === 'arrow') {
                      const sx = ann.x * cw;
                      const sy = ann.y * ch;
                      const ex = (ann.x + ann.w) * cw;
                      const ey = (ann.y + ann.h) * ch;
                      const ang = Math.atan2(ey - sy, ex - sx);
                      const head = Math.max(8, sw * 4.2);
                      return (
                        <g
                          key={ann.id}
                          stroke={ann.color || '#DC2626'}
                          strokeWidth={sw}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <line x1={sx} y1={sy} x2={ex} y2={ey} />
                          <line
                            x1={ex}
                            y1={ey}
                            x2={ex - head * Math.cos(ang - Math.PI / 6)}
                            y2={ey - head * Math.sin(ang - Math.PI / 6)}
                          />
                          <line
                            x1={ex}
                            y1={ey}
                            x2={ex - head * Math.cos(ang + Math.PI / 6)}
                            y2={ey - head * Math.sin(ang + Math.PI / 6)}
                          />
                        </g>
                      );
                    }
                    if (ann.type === 'draw' && ann.points && ann.points.length > 1) {
                      const d = buildSmoothSvgPath(ann.points, cw, ch);
                      return (
                        <path
                          key={ann.id}
                          d={d}
                          fill="none"
                          stroke={ann.color || '#1D4ED8'}
                          strokeWidth={sw}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      );
                    }
                    return null;
                  })}
                </svg>

                {/* LAYER 3: Interactive HTML hitboxes for text, image, signature, and selecting shapes */}
                {pageAnnotations.map((ann) => {
                  const selected = selectedAnnId === ann.id;
                  const isEditing = editingTextId === ann.id;

                  // Arrow hitbox covers the bounding box between start and end points
                  const isArrow = ann.type === 'arrow';
                  const isUnderline = ann.type === 'underline';
                  const hitLeft = isArrow ? Math.min(ann.x, ann.x + ann.w) : ann.x;
                  const hitTop = isArrow
                    ? Math.min(ann.y, ann.y + ann.h)
                    : isUnderline
                      ? Math.max(0, ann.y + ann.h - 0.01)
                      : ann.y;
                  const hitWidth = Math.max(ann.type === 'text' ? 0.015 : 0.025, Math.abs(ann.w));
                  const hitHeight = isUnderline
                    ? 0.02
                    : Math.max(ann.type === 'text' ? 0.01 : 0.02, Math.abs(ann.h));

                  const fontSizePx =
                    ann.type === 'text'
                      ? visualFontSizeToCssPx(ann, canvasMetrics.width, canvasMetrics.pageWidthPt)
                      : 12;

                  const boxStyle: React.CSSProperties = {
                    left: `${hitLeft * 100}%`,
                    top: `${hitTop * 100}%`,
                    width: `${hitWidth * 100}%`,
                    height: isEditing && ann.type === 'text' ? 'auto' : `${hitHeight * 100}%`,
                    minHeight: isEditing && ann.type === 'text' ? `${hitHeight * 100}%` : undefined,
                    minWidth:
                      isEditing && ann.type === 'text'
                        ? `${Math.min(Math.max(hitWidth * 100, 14), Math.max(12, (0.98 - hitLeft) * 100))}%`
                        : undefined,
                    maxWidth:
                      isEditing && ann.type === 'text'
                        ? `${Math.max(12, (0.98 - hitLeft) * 100)}%`
                        : undefined,
                    transform: ann.rotation ? `rotate(${ann.rotation}deg)` : undefined,
                    transformOrigin:
                      ann.type === 'image' || ann.type === 'signature' ? 'center center' : 'top left',
                    zIndex: isEditing ? 30 : selected ? 20 : ann.type === 'text' ? 10 : 5,
                  };

                  // Only use background color on the text box itself if it has NO separate coverRect
                  const inlineBg =
                    !ann.coverRect && ann.fillColor && ann.fillColor !== 'transparent'
                      ? ann.fillColor
                      : 'transparent';

                  return (
                    <div
                      key={ann.id}
                      style={boxStyle}
                      onPointerDown={(e) => startMoveAnn(e, ann)}
                      onDoubleClick={(e) => {
                        if (ann.type === 'text') {
                          e.stopPropagation();
                          openExistingTextForEdit(ann);
                        }
                      }}
                      className={`absolute ${
                        tool === 'select'
                          ? isEditing
                            ? 'cursor-text'
                            : selected
                              ? 'cursor-move touch-none'
                              : 'cursor-pointer touch-pan-x touch-pan-y'
                          : 'pointer-events-none'
                      } ${selected && !isEditing ? 'outline-1 outline-blue-600 outline-offset-1' : ''}`}
                    >
                      {ann.type === 'text' &&
                        (() => {
                          const basePt = resolveAnnotationFontSizePt(ann, canvasMetrics.pageWidthPt);
                          const ptToCssPx = fontSizePx / Math.max(1, basePt);
                          const baseStyle = {
                            bold: ann.fontWeight === 'bold',
                            italic: ann.fontStyle === 'italic',
                            color: ann.color || '#111827',
                            fontSize: basePt,
                          };
                          return isEditing ? (
                            <div
                              onPointerDown={(e) => e.stopPropagation()}
                              onFocus={(e) => {
                                const vp = scrollViewportRef.current;
                                if (!vp) return;
                                const elRect = e.currentTarget.getBoundingClientRect();
                                const vpRect = vp.getBoundingClientRect();
                                // Only scroll if the edited line is clipped outside the visible viewport
                                // so selecting an already-visible line never jumps upward!
                                if (elRect.bottom > vpRect.bottom - 24 || elRect.top < vpRect.top + 12) {
                                  e.currentTarget.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                                }
                              }}
                              style={{
                                fontSize: `${fontSizePx}px`,
                                fontFamily: cssFamilyForAnnotation(ann),
                                fontWeight: ann.fontWeight === 'bold' ? 700 : 400,
                                fontStyle: ann.fontStyle === 'italic' ? 'italic' : 'normal',
                                lineHeight: ann.lineHeight || 1.2,
                                WebkitTextSizeAdjust: 'none',
                                textSizeAdjust: 'none',
                                backgroundColor:
                                  ann.fillColor && ann.fillColor !== 'transparent'
                                    ? ann.fillColor
                                    : 'rgba(255,255,255,0.94)',
                              }}
                              className="block w-full min-h-full rounded-[2px] p-0 ring-1 ring-blue-500 ring-offset-0"
                            >
                              <RichTextRunEditor
                                ref={runEditorRef}
                                autoFocus
                                runs={normalizeRuns(ann.runs, ann.text || '', baseStyle)}
                                baseStyle={baseStyle}
                                fontSizeScale={ptToCssPx}
                                fontFamily={cssFamilyForAnnotation(ann)}
                                lineHeight={ann.lineHeight || 1.2}
                                placeholder="Type text..."
                                ariaLabel="Edit PDF text"
                                onSelectionStyleChange={(st, hasSelection) => {
                                  setActiveRunStyle({ ...st, hasSelection });
                                }}
                                onChange={(nextRuns: RichTextRun[], nextText: string) => {
                                  dispatchHistory({
                                    type: 'LIVE_PATCH',
                                    updater: (prev) => ({
                                      ...prev,
                                      annotations: prev.annotations.map((a) =>
                                        a.id === ann.id ? { ...a, text: nextText, runs: nextRuns } : a
                                      ),
                                    }),
                                  });
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Escape') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    commitActiveTextEdit('cancel');
                                  } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    commitActiveTextEdit('commit');
                                  }
                                }}
                                className="min-h-full w-full"
                              />
                            </div>
                          ) : (
                            <div
                              style={{
                                fontSize: `${fontSizePx}px`,
                                fontFamily: cssFamilyForAnnotation(ann),
                                fontWeight: ann.fontWeight === 'bold' ? 700 : 400,
                                fontStyle: ann.fontStyle === 'italic' ? 'italic' : 'normal',
                                lineHeight: ann.lineHeight || 1.2,
                                color: ann.color || '#111827',
                                backgroundColor: inlineBg,
                                WebkitTextSizeAdjust: 'none',
                                textSizeAdjust: 'none',
                              }}
                              className="h-full w-full whitespace-pre-wrap break-words overflow-visible"
                            >
                              <RichTextRunsView
                                runs={ann.runs}
                                fallbackText={ann.text || ''}
                                baseStyle={baseStyle}
                                fontSizeScale={ptToCssPx}
                              />
                            </div>
                          );
                        })()}

                      {(ann.type === 'image' || ann.type === 'signature') &&
                        ann.imageDataUrl &&
                        (() => {
                          const crop = normalizeImageCrop(ann.imageCrop);
                          const cropped = isCropActive(crop);
                          const visW = Math.max(0.1, 1 - crop.left - crop.right);
                          const visH = Math.max(0.1, 1 - crop.top - crop.bottom);
                          const filterCss = buildCssImageFilter(ann.imageFilters);
                          const flipCss =
                            ann.flipX || ann.flipY
                              ? `scale(${ann.flipX ? -1 : 1}, ${ann.flipY ? -1 : 1})`
                              : undefined;
                          return (
                            <div
                              style={{ opacity: ann.opacity ?? 1, transform: flipCss }}
                              className="relative h-full w-full overflow-hidden pointer-events-none"
                            >
                              {cropped ? (
                                <img
                                  src={ann.imageDataUrl}
                                  alt={ann.type === 'signature' ? 'Signature' : 'Inserted image'}
                                  draggable={false}
                                  style={{
                                    position: 'absolute',
                                    left: `${(-crop.left / visW) * 100}%`,
                                    top: `${(-crop.top / visH) * 100}%`,
                                    width: `${(1 / visW) * 100}%`,
                                    height: `${(1 / visH) * 100}%`,
                                    maxWidth: 'none',
                                    maxHeight: 'none',
                                    filter: filterCss !== 'none' ? filterCss : undefined,
                                  }}
                                />
                              ) : (
                                <img
                                  src={ann.imageDataUrl}
                                  alt={ann.type === 'signature' ? 'Signature' : 'Inserted image'}
                                  draggable={false}
                                  style={{
                                    filter: filterCss !== 'none' ? filterCss : undefined,
                                  }}
                                  className="h-full w-full object-fill"
                                />
                              )}
                            </div>
                          );
                        })()}

                      {(ann.type === 'image' || ann.type === 'signature') && !ann.imageDataUrl && ann.coverRect && (
                        <div className="flex h-full w-full items-center justify-center rounded-[2px] border border-dashed border-amber-500/60 text-[10px] font-medium text-amber-700/80 pointer-events-none">
                          {selected ? 'Image erased' : ''}
                        </div>
                      )}

                      {selected && !isEditing && tool === 'select' && ann.type !== 'draw' && ann.type !== 'arrow' && (
                        <button
                          type="button"
                          onPointerDown={(e) => startResizeAnn(e, ann)}
                          aria-label="Resize annotation"
                          className="absolute -bottom-2.5 -right-2.5 h-5 w-5 rounded-full border-2 border-white bg-blue-600 shadow cursor-nwse-resize"
                        />
                      )}
                    </div>
                  );
                })}

                {/* LAYER 4: Clickable real embedded PDF text lines when Edit Text mode is active */}
                {tool === 'edit-text' &&
                  detectedTextBlocks.map((block) => {
                    const alreadyEdited = pageAnnotations.some(
                      (a) => a.type === 'text' && a.sourceBlockId === block.id
                    );
                    return (
                      <button
                        key={block.id}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          replaceDetectedTextBlock(block);
                        }}
                        title={alreadyEdited ? `Re-edit "${block.str}"` : `Edit "${block.str}"`}
                        style={{
                          left: `${block.coverRect.x * 100}%`,
                          top: `${block.coverRect.y * 100}%`,
                          width: `${block.coverRect.w * 100}%`,
                          height: `${block.coverRect.h * 100}%`,
                          touchAction: 'pan-x pan-y',
                        }}
                        className={`absolute rounded-[2px] border transition-colors ${
                          alreadyEdited
                            ? 'border-emerald-500/90 bg-emerald-500/10 hover:bg-emerald-500/20'
                            : 'border-dashed border-blue-500/75 bg-blue-500/8 hover:border-blue-700 hover:bg-blue-500/20'
                        }`}
                      />
                    );
                  })}

                {/* LAYER 4B: Clickable real embedded PDF images when Edit Img mode is active */}
                {tool === 'edit-image' &&
                  detectedImageBlocks.map((block) => {
                    const alreadyEdited = pageAnnotations.some(
                      (a) => a.type === 'image' && a.sourceBlockId === block.id
                    );
                    return (
                      <button
                        key={block.id}
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          selectEmbeddedPdfImage(block);
                        }}
                        title={alreadyEdited ? 'Edit this PDF image again' : 'Tap to crop, replace, flip, or erase this image'}
                        style={{
                          left: `${block.coverRect.x * 100}%`,
                          top: `${block.coverRect.y * 100}%`,
                          width: `${block.coverRect.w * 100}%`,
                          height: `${block.coverRect.h * 100}%`,
                          touchAction: 'pan-x pan-y',
                        }}
                        className={`absolute rounded-[3px] border-2 transition-colors ${
                          alreadyEdited
                            ? 'border-emerald-500 bg-emerald-500/10 hover:bg-emerald-500/20'
                            : 'border-dashed border-purple-500 bg-purple-500/10 hover:border-purple-700 hover:bg-purple-500/20'
                        }`}
                      >
                        <span className="absolute left-1 top-1 rounded bg-slate-900/75 px-1.5 py-0.5 text-[10px] font-medium text-white shadow">
                          {alreadyEdited ? 'Edited' : 'Edit Img'}
                        </span>
                      </button>
                    );
                  })}
              </div>
            </div>

            {/* Page Nav, Quick +Page & Zoom Strip */}
            <div className="flex flex-wrap items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs shadow-sm dark:border-slate-700 dark:bg-[#161B22]">
              <button
                type="button"
                disabled={currentPageIdx === 0}
                onClick={() => goToPage(currentPageIdx - 1)}
                aria-label="Previous page"
                className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-slate-100 disabled:opacity-30 dark:hover:bg-slate-800"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="min-w-[58px] text-center font-medium tabular-nums">
                {state.pages.length > 0 ? `${currentPageIdx + 1} / ${state.pages.length}` : '0 / 0'}
              </span>
              <button
                type="button"
                disabled={currentPageIdx >= state.pages.length - 1}
                onClick={() => goToPage(currentPageIdx + 1)}
                aria-label="Next page"
                className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-slate-100 disabled:opacity-30 dark:hover:bg-slate-800"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
              <div className="mx-0.5 h-5 w-px bg-slate-200 dark:bg-slate-700" />
              <button
                type="button"
                onClick={insertBlankPage}
                className="flex h-9 items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 font-medium text-blue-800 hover:bg-blue-100 active:scale-95 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-200"
              >
                <FilePlus className="h-3.5 w-3.5" />
                <span>+ Page</span>
              </button>
              <div className="mx-0.5 h-5 w-px bg-slate-200 dark:bg-slate-700" />
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
                aria-label="Zoom out"
                className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <ZoomOut className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => setZoom(1)}
                title="Reset zoom to 100%"
                className="w-11 text-center font-mono tabular-nums hover:text-blue-700"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(2.6, Number((z + 0.25).toFixed(2))))}
                aria-label="Zoom in"
                className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <ZoomIn className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Contextual Tool Dock (hidden on mobile while actively typing text so keyboard has room) */}
      <footer
        className={`mobile-bottom-nav shrink-0 border-t border-slate-200 bg-white pb-safe dark:border-slate-800 dark:bg-[#131720] ${
          editingTextId ? 'hidden md:block' : ''
        }`}
      >
        <div className="flex items-center gap-1 overflow-x-auto px-2 py-2 md:justify-center">
          {(
            [
              { id: 'select', label: 'Select', icon: MousePointer2 },
              { id: 'edit-text', label: 'Edit Text', icon: FilePenLine },
              { id: 'edit-image', label: 'Edit Img', icon: Crop },
              { id: 'text', label: 'Add Text', icon: Type },
              { id: 'highlight', label: 'Highlight', icon: Highlighter },
              { id: 'underline', label: 'Underline', icon: Underline },
              { id: 'draw', label: 'Draw', icon: PenTool },
              { id: 'rect', label: 'Rect', icon: Square },
              { id: 'ellipse', label: 'Circle', icon: Circle },
              { id: 'arrow', label: 'Arrow', icon: ArrowRight },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tool === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => switchTool(item.id)}
                className={`flex min-h-[44px] min-w-[50px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[10px] font-medium transition-colors ${
                  active
                    ? 'bg-blue-700 text-white'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                <Icon className="h-4 w-4" />
                <span>{item.label}</span>
              </button>
            );
          })}

          <div className="mx-1 h-8 w-px shrink-0 bg-slate-200 dark:bg-slate-700" />

          <button
            type="button"
            onClick={() => imageInputRef.current?.click()}
            className="flex min-h-[44px] min-w-[50px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[10px] font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <ImagePlus className="h-4 w-4" />
            <span>Image</span>
          </button>
          <button
            type="button"
            onClick={() => setSignModalOpen(true)}
            className="flex min-h-[44px] min-w-[50px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[10px] font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Signature className="h-4 w-4" />
            <span>Sign</span>
          </button>
          <button
            type="button"
            onClick={insertBlankPage}
            className="flex min-h-[44px] min-w-[54px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[10px] font-medium text-blue-700 hover:bg-blue-50 active:scale-95 dark:text-blue-400 dark:hover:bg-blue-950/40"
          >
            <FilePlus className="h-4 w-4" />
            <span>+ Page</span>
          </button>
          <button
            type="button"
            onClick={() => setPagesModalOpen(true)}
            className="flex min-h-[44px] min-w-[50px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[10px] font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Layers className="h-4 w-4" />
            <span>Pages</span>
          </button>
          <button
            type="button"
            onClick={() => setOcrModalOpen(true)}
            title={
              ocrIndexedCount > 0
                ? `OCR Scanner (${ocrIndexedCount} pages indexed for offline search)`
                : 'Scan page text with OCR for offline search'
            }
            className={`relative flex min-h-[44px] min-w-[50px] shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[10px] font-medium transition-colors ${
              ocrIndexedCount > 0
                ? 'text-blue-700 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/40'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <ScanText className="h-4 w-4" />
            <span>{ocrIndexedCount > 0 ? `OCR (${ocrIndexedCount})` : 'OCR'}</span>
          </button>
        </div>

        {/* Color & Stroke row (only shown when drawing/marking tools are active) */}
        {tool !== 'select' && tool !== 'edit-text' && tool !== 'edit-image' && (
        <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-3 py-1.5 dark:border-slate-800/70 md:justify-center">
          <div className="flex items-center gap-2">
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setColor(c);
                  if (selectedAnnId) {
                    pushState((prev) => ({
                      ...prev,
                      annotations: prev.annotations.map((a) =>
                        a.id === selectedAnnId ? { ...a, color: c } : a
                      ),
                    }));
                  }
                }}
                aria-label={`Select color ${c}`}
                style={{ backgroundColor: c }}
                className={`h-6 w-6 rounded-full border-2 transition-transform ${
                  color === c ? 'scale-110 border-slate-900 dark:border-white' : 'border-transparent'
                }`}
              />
            ))}
          </div>
          <div className="flex items-center gap-1.5 text-xs text-slate-500">
            <span>Size</span>
            <input
              type="range"
              min={1}
              max={10}
              value={strokeWidth}
              onChange={(e) => setStrokeWidth(Number(e.target.value))}
              className="w-20 accent-blue-700"
            />
          </div>
        </div>
        )}
      </footer>

      {/* Pages Organizer Modal */}
      <Modal
        open={pagesModalOpen}
        onClose={() => setPagesModalOpen(false)}
        title="Manage Pages"
        subtitle={`${state.pages.length} pages · Reorder, rotate, crop, insert blank, or merge PDFs`}
        maxWidth="max-w-lg"
      >
        <div className="mb-4 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={insertBlankPage}
            className="flex min-h-[40px] items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white dark:bg-slate-100 dark:text-slate-900"
          >
            <FilePlus className="h-4 w-4" />
            <span>Insert Blank</span>
          </button>
          <button
            type="button"
            onClick={() => mergeInputRef.current?.click()}
            className="flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
          >
            <Layers className="h-4 w-4" />
            <span>Merge PDF</span>
          </button>
        </div>

        <div className="divide-y divide-slate-200 dark:divide-slate-700">
          {state.pages.map((p, idx) => (
            <div key={p.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
              <button
                type="button"
                onClick={() => {
                  goToPage(idx);
                  setPagesModalOpen(false);
                }}
                className="text-left"
              >
                <p className="text-sm font-semibold text-slate-900 dark:text-slate-100 tabular-nums">
                  Page {idx + 1}{' '}
                  {p.sourceDocKey === 'blank' ? '(Blank)' : p.sourceDocKey !== 'original' ? '(Merged)' : ''}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Rotation: {p.rotation || 0}° · Crop: {p.crop ? `${Math.round(p.crop.left * 100)}%` : 'None'}
                </p>
              </button>

              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  disabled={idx === 0}
                  onClick={() => movePage(idx, -1)}
                  aria-label="Move page up"
                  className="flex h-8 w-8 items-center justify-center rounded border border-slate-200 disabled:opacity-30 dark:border-slate-700"
                >
                  <ArrowLeft className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  disabled={idx === state.pages.length - 1}
                  onClick={() => movePage(idx, 1)}
                  aria-label="Move page down"
                  className="flex h-8 w-8 items-center justify-center rounded border border-slate-200 disabled:opacity-30 dark:border-slate-700"
                >
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => rotatePage(idx, 90)}
                  aria-label="Rotate page 90 degrees"
                  className="flex h-8 w-8 items-center justify-center rounded border border-slate-200 dark:border-slate-700"
                >
                  <RotateCw className="h-3.5 w-3.5" />
                </button>
                <select
                  aria-label="Crop margins"
                  value={p.crop ? String(p.crop.left) : '0'}
                  onChange={(e) => setCropPage(idx, Number(e.target.value))}
                  className="h-8 rounded border border-slate-200 bg-white px-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                >
                  <option value="0">No crop</option>
                  <option value="0.05">Crop 5%</option>
                  <option value="0.1">Crop 10%</option>
                  <option value="0.15">Crop 15%</option>
                </select>
                <button
                  type="button"
                  onClick={() => duplicatePage(idx)}
                  aria-label="Duplicate page"
                  className="flex h-8 w-8 items-center justify-center rounded border border-slate-200 dark:border-slate-700"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => deletePage(idx)}
                  aria-label="Delete page"
                  className="flex h-8 w-8 items-center justify-center rounded border border-red-200 text-red-600 dark:border-red-900"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </Modal>

      {/* Signature Pad Modal */}
      <Modal
        open={signModalOpen}
        onClose={() => setSignModalOpen(false)}
        title="Draw Signature"
        subtitle="Sign inside the box below using finger or mouse"
        maxWidth="max-w-md"
        footer={
          <>
            <button
              type="button"
              onClick={() => {
                const c = sigCanvasRef.current;
                c?.getContext('2d')?.clearRect(0, 0, c.width, c.height);
              }}
              className="mr-auto min-h-[40px] rounded-lg px-3 py-2 text-sm text-slate-600 dark:text-slate-300"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={() => setSignModalOpen(false)}
              className="min-h-[40px] rounded-lg px-4 py-2 text-sm text-slate-600 dark:text-slate-300"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={applySignature}
              className="min-h-[40px] rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white"
            >
              Insert Signature
            </button>
          </>
        }
      >
        <canvas
          ref={sigCanvasRef}
          width={600}
          height={240}
          onPointerDown={sigStart}
          onPointerMove={sigMove}
          onPointerUp={sigEnd}
          onPointerCancel={sigEnd}
          onPointerLeave={sigEnd}
          className="w-full touch-none rounded-xl border border-dashed border-slate-300 bg-white cursor-crosshair"
        />
      </Modal>

      {/* Export / Split / Compress Modal */}
      <Modal
        open={exportModalOpen}
        onClose={() => setExportModalOpen(false)}
        title="Export PDF"
        subtitle="Original uploaded file remains safely preserved"
        maxWidth="max-w-md"
      >
        <div className="space-y-3">
          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExportPdf(false, false)}
            className="flex min-h-[48px] w-full items-center justify-between rounded-xl bg-blue-700 px-4 py-3 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60"
          >
            <span>{exporting ? 'Exporting...' : 'Export Edited PDF'}</span>
            <Download className="h-4 w-4" />
          </button>

          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExportPdf(true, false)}
            className="flex min-h-[48px] w-full items-center justify-between rounded-xl border border-slate-300 px-4 py-3 text-sm font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-100 dark:hover:bg-slate-800"
          >
            <span>Export Compressed PDF</span>
            <span className="text-xs text-slate-500">Object streams</span>
          </button>

          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExportCurrentPagePng()}
            className="flex min-h-[48px] w-full items-center justify-between rounded-xl border border-slate-300 px-4 py-3 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:text-slate-100 dark:hover:bg-slate-800"
          >
            <span className="flex items-center gap-2">
              <FileImage className="h-4 w-4" />
              <span>Export Page {currentPageIdx + 1} as Image</span>
            </span>
            <span className="text-xs text-slate-500">.png</span>
          </button>

          <button
            type="button"
            disabled={exporting}
            onClick={() => {
              setExportModalOpen(false);
              void handleSaveCheckpoint();
            }}
            className="flex min-h-[48px] w-full items-center justify-between rounded-xl border border-slate-300 px-4 py-3 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:text-slate-100 dark:hover:bg-slate-800"
          >
            <span className="flex items-center gap-2">
              <History className="h-4 w-4" />
              <span>Save Version Checkpoint</span>
            </span>
            <span className="text-xs text-slate-500">Local</span>
          </button>

          <div className="rounded-xl border border-slate-200 p-3.5 dark:border-slate-700">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              Split / Extract Selected Pages (e.g. 1, 3-5)
            </label>
            <div className="mt-2 flex gap-2">
              <input
                type="text"
                value={extractRange}
                onChange={(e) => setExtractRange(e.target.value)}
                className="h-10 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
              />
              <button
                type="button"
                disabled={exporting}
                onClick={() => void handleExportPdf(false, true)}
                className="flex min-h-[40px] items-center gap-1.5 rounded-lg bg-slate-900 px-3 text-xs font-medium text-white dark:bg-slate-100 dark:text-slate-900"
              >
                <Scissors className="h-3.5 w-3.5" />
                <span>Extract</span>
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setExportModalOpen(false);
              mergeInputRef.current?.click();
            }}
            className="flex min-h-[48px] w-full items-center justify-between rounded-xl border border-dashed border-slate-300 px-4 py-3 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <span className="flex items-center gap-2">
              <Layers className="h-4 w-4" />
              <span>Merge / Import PDF</span>
            </span>
            <span className="text-xs text-slate-500">Append pages</span>
          </button>

          {doc.originalBlobKey && (
            <button
              type="button"
              onClick={() => void handleDownloadOriginal()}
              className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg border border-slate-200 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <span>Download Untouched Original File</span>
            </button>
          )}
        </div>
      </Modal>

      {/* OCR Scanning & Offline Search Modal */}
      <OcrScannerModal
        open={ocrModalOpen}
        docTitle={doc.title}
        pages={state.pages}
        currentPageIdx={currentPageIdx}
        ocrTextByPage={state.ocrTextByPage || {}}
        getPageCanvas={getPageCanvasForOcr}
        onSaveOcrResults={handleSaveOcrResults}
        onClearPageOcr={handleClearPageOcr}
        onJumpToPage={(idx) => goToPage(idx)}
        onClose={() => setOcrModalOpen(false)}
        onNotify={onNotify}
      />

      {/* Slide-out Reorderable Page Thumbnail Drawer */}
      <PageThumbnailDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="PDF Pages"
        pages={drawerPages}
        activeIndex={currentPageIdx}
        onSelectPage={(idx) => goToPage(idx)}
        onReorderPage={reorderPage}
        onDuplicatePage={duplicatePage}
        onDeletePage={deletePage}
        onInsertBlankPage={insertBlankPage}
      />

      {/* Dedicated Cover Page Editor Mode */}
      <CoverPageEditor
        open={coverOpen}
        initialCover={state.coverPage}
        defaultTitle={doc.title}
        applyLabel={hasPdfCover ? 'Update Cover Page' : 'Insert Cover Page'}
        onClose={() => setCoverOpen(false)}
        onApply={handleApplyCover}
        onRemove={hasPdfCover ? handleRemoveCover : undefined}
      />

      {/* Interactive PDF Image Crop / Replace / Adjust Editor Modal */}
      <PdfImageEditorModal
        open={imageEditorOpen && Boolean(selectedAnn && (selectedAnn.type === 'image' || selectedAnn.type === 'signature'))}
        annotation={selectedAnn}
        onClose={() => setImageEditorOpen(false)}
        onApply={handleApplyImageEditor}
        onReplaceFile={() => {
          if (selectedAnn) triggerReplaceImage(selectedAnn.id);
        }}
      />
    </div>
  );
};
