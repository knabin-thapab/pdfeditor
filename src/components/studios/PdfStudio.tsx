import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Circle,
  Copy,
  Download,
  FilePenLine,
  FilePlus,
  Highlighter,
  History,
  ImagePlus,
  Layers,
  Minus,
  MousePointer2,
  PanelLeft,
  PenTool,
  Plus,
  Redo2,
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
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { CoverPageData, DocumentRecord, PdfAnnotation, PdfDocState, PdfPageMeta } from '../../types';
import { loadBlob, saveBlob, saveDocument, saveVersionSnapshot } from '../../lib/db';
import {
  closePdfDoc,
  exportEditedPdf,
  extractPdfTextBlocks,
  generatePdfThumbnail,
  openPdfFromBlob,
  renderPdfPageToCanvas,
  type ExtractedPdfTextBlock,
  type LoadedPdfDoc,
} from '../../lib/pdfEngine';
import { buildCoverPagePdfBlob } from '../../lib/coverPdfEngine';
import { renderPageForOcr } from '../../lib/ocrEngine';
import { downloadBlob, processImageFile, sanitizeFileName, uid } from '../../lib/utils';
import { useAutosave } from '../../hooks/useAutosave';
import { SaveStatusIndicator } from '../ui/SaveStatusIndicator';
import { Modal } from '../ui/Modal';
import { PageThumbnailDrawer, type DrawerPageItem } from '../ui/PageThumbnailDrawer';
import { CoverPageEditor } from '../CoverPageEditor';
import { OcrScannerModal } from '../OcrScannerModal';

type PdfTool =
  | 'select'
  | 'edit-text'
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

  const [state, setState] = useState<PdfDocState>(initialState);
  const [undoStack, setUndoStack] = useState<PdfDocState[]>([]);
  const [redoStack, setRedoStack] = useState<PdfDocState[]>([]);
  const [currentPageIdx, setCurrentPageIdx] = useState<number>(
    Math.min(initialState.currentPage || 0, Math.max(0, initialState.pages.length - 1))
  );
  const [zoom, setZoom] = useState<number>(initialState.zoom || 1);
  const [tool, setTool] = useState<PdfTool>('select');
  const [color, setColor] = useState<string>('#1D4ED8');
  const [strokeWidth, setStrokeWidth] = useState<number>(3);
  const [selectedAnnId, setSelectedAnnId] = useState<string | null>(null);
  const [editingTextId, setEditingTextId] = useState<string | null>(null);

  const [loadingPdf, setLoadingPdf] = useState(true);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [canvasSize, setCanvasSize] = useState<{ width: number; height: number }>({ width: 595, height: 842 });
  const [exporting, setExporting] = useState(false);

  // Modals & Drawers
  const [pagesModalOpen, setPagesModalOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [coverOpen, setCoverOpen] = useState(false);
  const [pageThumbs, setPageThumbs] = useState<Record<string, string>>({});
  const [signModalOpen, setSignModalOpen] = useState(false);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [extractRange, setExtractRange] = useState('1');
  const [ocrModalOpen, setOcrModalOpen] = useState(false);
  const [showInfoBar, setShowInfoBar] = useState(true);
  const [detectedTextBlocks, setDetectedTextBlocks] = useState<ExtractedPdfTextBlock[]>([]);
  const [scanningText, setScanningText] = useState(false);
  const stateRef = useRef<PdfDocState>(state);
  stateRef.current = state;

  const loadedPdfsRef = useRef<Map<string, LoadedPdfDoc>>(new Map());
  const pdfCanvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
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
    draftAnn?: PdfAnnotation;
  } | null>(null);
  const [draftAnn, setDraftAnn] = useState<PdfAnnotation | null>(null);
  const pinchDistRef = useRef<number | null>(null);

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
      await saveDocument(updated);
      onDocUpdated(updated);
    },
  });

  const pushState = useCallback(
    (updater: (prev: PdfDocState) => PdfDocState) => {
      setState((prev) => {
        const next = updater(prev);
        setUndoStack((u) => [...u.slice(-24), prev]);
        setRedoStack([]);
        return next;
      });
    },
    []
  );

  const handleUndo = useCallback(() => {
    setUndoStack((u) => {
      if (u.length === 0) return u;
      const previous = u[u.length - 1];
      setRedoStack((r) => [...r, state]);
      setState(previous);
      setSelectedAnnId(null);
      return u.slice(0, -1);
    });
  }, [state]);

  const handleRedo = useCallback(() => {
    setRedoStack((r) => {
      if (r.length === 0) return r;
      const next = r[r.length - 1];
      setUndoStack((u) => [...u, state]);
      setState(next);
      setSelectedAnnId(null);
      return r.slice(0, -1);
    });
  }, [state]);

  // Keyboard shortcuts on desktop
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea') return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void autosave.saveNow();
        onNotify('Saved locally', 'success');
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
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
  }, [autosave, handleRedo, handleUndo, onNotify, pushState, selectedAnnId]);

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
            if (!cancelled) loadedPdfsRef.current.set('original', pdf);
          } else if (state.pages.some((p) => p.sourceDocKey === 'original')) {
            throw new Error('Original PDF file could not be found in local storage.');
          }
        }
        for (const extraId of state.extraBlobIds || []) {
          if (!loadedPdfsRef.current.has(extraId)) {
            const blob = await loadBlob(extraId);
            if (blob) {
              const pdf = await openPdfFromBlob(blob);
              if (!cancelled) loadedPdfsRef.current.set(extraId, pdf);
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
  }, [doc.originalBlobKey, state.extraBlobIds]);

  // Cleanup PDF.js proxies on unmount
  useEffect(() => {
    const cache = loadedPdfsRef.current;
    return () => {
      cache.forEach((pdf) => {
        void closePdfDoc(pdf);
      });
      cache.clear();
    };
  }, []);

  const currentPageMeta: PdfPageMeta | undefined = state.pages[currentPageIdx];

  // Render active page
  useEffect(() => {
    let active = true;
    const render = async () => {
      if (loadingPdf || !pdfCanvasRef.current || !currentPageMeta) return;
      const canvas = pdfCanvasRef.current;
      const containerW = Math.min(window.innerWidth - 32, 860);
      const baseW = currentPageMeta.width || 595;
      const fitScale = Math.max(0.4, containerW / baseW);
      const effectiveScale = Math.min(3.2, fitScale * zoom);

      if (currentPageMeta.sourceDocKey === 'blank') {
        const w = Math.round((currentPageMeta.width || 595) * effectiveScale);
        const h = Math.round((currentPageMeta.height || 842) * effectiveScale);
        canvas.width = w;
        canvas.height = h;
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, w, h);
        }
        if (active) setCanvasSize({ width: w, height: h });
        return;
      }

      const pdfDoc = loadedPdfsRef.current.get(currentPageMeta.sourceDocKey);
      if (!pdfDoc) return;
      try {
        const size = await renderPdfPageToCanvas(
          pdfDoc,
          currentPageMeta.sourcePageIndex + 1,
          canvas,
          effectiveScale,
          currentPageMeta.rotation || 0
        );
        if (active) setCanvasSize(size);
      } catch (err) {
        if (active) setPdfError(err instanceof Error ? err.message : 'Failed to render page.');
      }
    };
    void render();
    return () => {
      active = false;
    };
  }, [loadingPdf, currentPageMeta, zoom, currentPageIdx]);

  // Extract real embedded text blocks whenever user activates "Edit Text" mode or switches page
  useEffect(() => {
    if (tool !== 'edit-text' || loadingPdf || !currentPageMeta) {
      setDetectedTextBlocks([]);
      return;
    }
    if (currentPageMeta.sourceDocKey === 'blank') {
      setDetectedTextBlocks([]);
      onNotify('Blank page has no existing text yet. Use the Text tool to add text.', 'info');
      return;
    }
    const pdfDoc = loadedPdfsRef.current.get(currentPageMeta.sourceDocKey);
    if (!pdfDoc) return;
    let cancelled = false;
    setScanningText(true);
    extractPdfTextBlocks(pdfDoc, currentPageMeta.sourcePageIndex + 1, currentPageMeta.rotation || 0)
      .then((blocks) => {
        if (cancelled) return;
        setDetectedTextBlocks(blocks);
        if (blocks.length === 0) {
          onNotify(
            'This page looks like a scanned/flat image with no selectable text. Use Text + Cover BG or run OCR.',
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
  }, [tool, loadingPdf, currentPageMeta, currentPageIdx, onNotify]);

  const sampleBgHexAt = (nx: number, ny: number, nw: number, nh: number): string => {
    const canvas = pdfCanvasRef.current;
    if (!canvas) return '#FFFFFF';
    const ctx = canvas.getContext('2d');
    if (!ctx) return '#FFFFFF';
    const cw = canvas.width;
    const ch = canvas.height;
    // Sample pixels just outside the text line bounds so we match white or colored cover pages
    const candidates = [
      [Math.max(0, Math.floor((nx - 0.008) * cw)), Math.floor((ny + nh / 2) * ch)],
      [Math.min(cw - 1, Math.floor((nx + nw + 0.008) * cw)), Math.floor((ny + nh / 2) * ch)],
      [Math.floor((nx + nw / 2) * cw), Math.max(0, Math.floor((ny - 0.008) * ch))],
    ];
    for (const [px, py] of candidates) {
      try {
        const d = ctx.getImageData(px, py, 1, 1).data;
        if (d[3] > 200) {
          return `#${[d[0], d[1], d[2]].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
        }
      } catch {
        // Ignore security/read errors
      }
    }
    return '#FFFFFF';
  };

  const replaceDetectedTextBlock = (block: ExtractedPdfTextBlock) => {
    const bgHex = sampleBgHexAt(block.x, block.y, block.w, block.h);
    // Pick dark or light contrasting ink automatically based on sampled background brightness
    const r = parseInt(bgHex.slice(1, 3), 16);
    const g = parseInt(bgHex.slice(3, 5), 16);
    const b = parseInt(bgHex.slice(5, 7), 16);
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    const inkColor = luminance < 0.45 ? '#FFFFFF' : '#111827';

    const id = uid('ann');
    const newAnn: PdfAnnotation = {
      id,
      pageIndex: currentPageIdx,
      type: 'text',
      x: block.x,
      y: block.y,
      w: Math.max(block.w + 0.04, 0.12),
      h: Math.max(block.h + 0.01, 0.032),
      text: block.str,
      fontSize: block.fontSize,
      color: inkColor,
      fillColor: bgHex,
    };
    pushState((prev) => ({ ...prev, annotations: [...prev.annotations, newAnn] }));
    setSelectedAnnId(id);
    setEditingTextId(id);
    setTool('select');
  };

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
    const pt = getNormalizedPoint(e.clientX, e.clientY);

    if (tool === 'select' || tool === 'edit-text') {
      setSelectedAnnId(null);
      setEditingTextId(null);
      return;
    }

    if (tool === 'text') {
      const id = uid('ann');
      const newAnn: PdfAnnotation = {
        id,
        pageIndex: currentPageIdx,
        type: 'text',
        x: Math.min(pt.x, 0.72),
        y: Math.min(pt.y, 0.9),
        w: 0.28,
        h: 0.08,
        text: 'Double-tap to edit',
        fontSize: 16,
        color,
      };
      pushState((prev) => ({ ...prev, annotations: [...prev.annotations, newAnn] }));
      setSelectedAnnId(id);
      setEditingTextId(id);
      setTool('select');
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    const id = uid('ann');
    const ann: PdfAnnotation = {
      id,
      pageIndex: currentPageIdx,
      type: tool,
      x: pt.x,
      y: pt.y,
      w: 0.001,
      h: 0.001,
      color: tool === 'highlight' && color === '#1D4ED8' ? '#FACC15' : color,
      strokeWidth: tool === 'underline' ? 3 : strokeWidth,
      opacity: tool === 'highlight' ? 0.35 : 1,
      points: tool === 'draw' ? [pt] : undefined,
    };
    dragRef.current = { mode: 'draw-new', startX: pt.x, startY: pt.y, draftAnn: ann };
    setDraftAnn(ann);
  };

  const handleOverlayPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const pt = getNormalizedPoint(e.clientX, e.clientY);

    if (drag.mode === 'draw-new' && drag.draftAnn) {
      let next: PdfAnnotation;
      if (drag.draftAnn.type === 'draw') {
        next = { ...drag.draftAnn, points: [...(drag.draftAnn.points || []), pt] };
      } else if (drag.draftAnn.type === 'arrow') {
        next = { ...drag.draftAnn, w: pt.x - drag.startX, h: pt.y - drag.startY };
      } else {
        const x = Math.min(drag.startX, pt.x);
        const y = Math.min(drag.startY, pt.y);
        const w = Math.abs(pt.x - drag.startX);
        const h = drag.draftAnn.type === 'underline' ? 0.015 : Math.abs(pt.y - drag.startY);
        next = { ...drag.draftAnn, x, y, w, h };
      }
      drag.draftAnn = next;
      setDraftAnn(next);
      return;
    }

    if (drag.mode === 'move' && drag.annId) {
      const dx = pt.x - drag.startX;
      const dy = pt.y - drag.startY;
      setState((prev) => ({
        ...prev,
        annotations: prev.annotations.map((a) =>
          a.id === drag.annId
            ? {
                ...a,
                x: Math.max(0, Math.min(0.96, (drag.origX || 0) + dx)),
                y: Math.max(0, Math.min(0.96, (drag.origY || 0) + dy)),
              }
            : a
        ),
      }));
      return;
    }

    if (drag.mode === 'resize' && drag.annId) {
      const dx = pt.x - drag.startX;
      const dy = pt.y - drag.startY;
      setState((prev) => ({
        ...prev,
        annotations: prev.annotations.map((a) =>
          a.id === drag.annId
            ? {
                ...a,
                w: Math.max(0.04, (drag.origW || 0.1) + dx),
                h: Math.max(0.03, (drag.origH || 0.06) + dy),
              }
            : a
        ),
      }));
    }
  };

  const handleOverlayPointerUp = () => {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.mode === 'draw-new' && drag.draftAnn) {
      const d = drag.draftAnn;
      const valid =
        d.type === 'draw'
          ? (d.points?.length || 0) > 1
          : Math.abs(d.w) > 0.01 || Math.abs(d.h) > 0.01;
      if (valid) {
        pushState((prev) => ({ ...prev, annotations: [...prev.annotations, d] }));
        setSelectedAnnId(d.id);
      }
      setDraftAnn(null);
    }
    dragRef.current = null;
  };

  const startMoveAnn = (e: React.PointerEvent, ann: PdfAnnotation) => {
    if (tool !== 'select') return;
    e.stopPropagation();
    setSelectedAnnId(ann.id);
    if (editingTextId === ann.id) return;
    const pt = getNormalizedPoint(e.clientX, e.clientY);
    overlayRef.current?.setPointerCapture(e.pointerId);
    setUndoStack((u) => [...u.slice(-24), state]);
    dragRef.current = {
      mode: 'move',
      startX: pt.x,
      startY: pt.y,
      annId: ann.id,
      origX: ann.x,
      origY: ann.y,
    };
  };

  const startResizeAnn = (e: React.PointerEvent, ann: PdfAnnotation) => {
    e.stopPropagation();
    const pt = getNormalizedPoint(e.clientX, e.clientY);
    overlayRef.current?.setPointerCapture(e.pointerId);
    setUndoStack((u) => [...u.slice(-24), state]);
    dragRef.current = {
      mode: 'resize',
      startX: pt.x,
      startY: pt.y,
      annId: ann.id,
      origW: ann.w,
      origH: ann.h,
    };
  };

  // Pinch-to-zoom handler
  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      if (pinchDistRef.current !== null) {
        const delta = dist / pinchDistRef.current;
        setZoom((z) => Math.max(0.5, Math.min(2.6, Number((z * delta).toFixed(2)))));
      }
      pinchDistRef.current = dist;
    }
  };
  const handleTouchEnd = () => {
    pinchDistRef.current = null;
  };

  // Insert Image
  const handleInsertImage = async (file: File) => {
    try {
      const processed = await processImageFile(file, 1400, 0.85);
      const ratio = processed.height / processed.width;
      const w = 0.34;
      const h = Math.min(0.45, w * ratio * (canvasSize.width / canvasSize.height));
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
      onNotify('Image inserted. Drag to position or resize.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to insert image.', 'error');
    }
  };

  // Signature pad
  const sigStart = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = sigCanvasRef.current;
    if (!c) return;
    const rect = c.getBoundingClientRect();
    const ctx = c.getContext('2d');
    if (!ctx) return;
    sigDrawingRef.current = true;
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(e.clientX - rect.left, e.clientY - rect.top);
  };
  const sigMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!sigDrawingRef.current || !sigCanvasRef.current) return;
    const rect = sigCanvasRef.current.getBoundingClientRect();
    const ctx = sigCanvasRef.current.getContext('2d');
    if (!ctx) return;
    ctx.lineTo(e.clientX - rect.left, e.clientY - rect.top);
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

  // Page management helpers
  const insertBlankPage = () => {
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

  // Lazily generate small page thumbnails when the slide-out drawer is opened
  useEffect(() => {
    if (!drawerOpen || loadingPdf) return;
    let cancelled = false;

    (async () => {
      for (const page of state.pages) {
        if (cancelled) return;
        if (page.sourceDocKey === 'blank' || pageThumbs[page.id]) continue;
        const pdfDoc = loadedPdfsRef.current.get(page.sourceDocKey);
        if (!pdfDoc) continue;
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
              setPageThumbs((prev) => ({ ...prev, [page.id]: url }));
            }
          }
        } catch {
          // skip failed thumbnail gracefully
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [drawerOpen, loadingPdf, state.pages, pageThumbs]);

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
      setPageThumbs((prev) => ({ ...prev, [newCoverId]: thumbnailDataUrl }));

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
      thumbnailUrl: pageThumbs[p.id],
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
    setExporting(true);
    try {
      await autosave.saveNow();
      let selectedPageIndices: number[] | undefined;
      if (extractOnly) {
        selectedPageIndices = parsePageSelection(extractRange, state.pages.length);
        if (selectedPageIndices.length === 0) {
          onNotify('Enter valid page numbers (for example: 1, 3-5).', 'error');
          return;
        }
      }
      const bytes = await exportEditedPdf(doc.originalBlobKey, state, {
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

  const handleSaveCheckpoint = async () => {
    await autosave.saveNow();
    await saveVersionSnapshot(doc.id, state, `Checkpoint · ${state.pages.length} pages`);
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
      stateRef.current = nextState;
      setState(nextState);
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
      stateRef.current = nextState;
      setState(nextState);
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
      <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-2.5 dark:border-slate-800 dark:bg-[#131720] md:px-4">
        <div className="flex min-w-0 items-center gap-1.5">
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
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label="Open pages sidebar"
            title="Pages sidebar"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <PanelLeft className="h-4.5 w-4.5" />
          </button>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold">{doc.title}</h1>
            <SaveStatusIndicator
              status={autosave.status}
              errorMessage={autosave.errorMessage}
              onRetry={() => void autosave.saveNow()}
            />
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setCoverOpen(true)}
            title="Cover Page Editor"
            className={`flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors whitespace-nowrap ${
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
            disabled={undoStack.length === 0}
            aria-label="Undo"
            className="flex h-10 w-10 items-center justify-center rounded-lg hover:bg-slate-100 disabled:opacity-30 dark:hover:bg-slate-800"
          >
            <Undo2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={redoStack.length === 0}
            aria-label="Redo"
            className="flex h-10 w-10 items-center justify-center rounded-lg hover:bg-slate-100 disabled:opacity-30 dark:hover:bg-slate-800"
          >
            <Redo2 className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => void handleSaveCheckpoint()}
            aria-label="Save version checkpoint"
            title="Save checkpoint"
            className="hidden h-10 w-10 items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 sm:flex"
          >
            <History className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              setExtractRange(`1-${state.pages.length}`);
              setExportModalOpen(true);
            }}
            className="flex min-h-[38px] items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
          >
            <Download className="h-4 w-4" />
            <span className="hidden sm:inline">Export PDF</span>
          </button>
        </div>
      </header>

      {/* Honest Annotation vs Original Text Notice */}
      {showInfoBar && (
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-1.5 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
          <span className="truncate">
            {tool === 'edit-text'
              ? scanningText
                ? 'Scanning PDF page for editable text...'
                : `Edit Text mode: tap any outlined line (${detectedTextBlocks.length} found) to edit it in place with matching background cover.`
              : 'Tip: Tap "Edit Text" in the bottom bar to replace existing text inside this PDF, or use Text + Cover BG on scanned images.'}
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

      {/* Selected Element Quick Inspector */}
      {selectedAnn && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-blue-50/70 px-3 py-1.5 text-xs dark:border-slate-800 dark:bg-blue-950/30">
          <span className="font-medium text-blue-900 dark:text-blue-200 capitalize">
            Selected: {selectedAnn.type}
          </span>
          <div className="flex items-center gap-1.5">
            {(selectedAnn.type === 'image' || selectedAnn.type === 'signature') && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    pushState((prev) => ({
                      ...prev,
                      annotations: prev.annotations.map((a) =>
                        a.id === selectedAnn.id ? { ...a, rotation: (a.rotation || 0) - 15 } : a
                      ),
                    }))
                  }
                  className="flex h-8 items-center gap-1 rounded border border-slate-300 bg-white px-2 dark:border-slate-600 dark:bg-slate-800"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>-15°</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    pushState((prev) => ({
                      ...prev,
                      annotations: prev.annotations.map((a) =>
                        a.id === selectedAnn.id ? { ...a, rotation: (a.rotation || 0) + 15 } : a
                      ),
                    }))
                  }
                  className="flex h-8 items-center gap-1 rounded border border-slate-300 bg-white px-2 dark:border-slate-600 dark:bg-slate-800"
                >
                  <RotateCw className="h-3.5 w-3.5" />
                  <span>+15°</span>
                </button>
              </>
            )}
            {selectedAnn.type === 'text' && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() =>
                    pushState((prev) => ({
                      ...prev,
                      annotations: prev.annotations.map((a) =>
                        a.id === selectedAnn.id
                          ? { ...a, fontSize: Math.max(10, (a.fontSize || 16) - 2) }
                          : a
                      ),
                    }))
                  }
                  className="flex h-8 w-8 items-center justify-center rounded border border-slate-300 bg-white dark:border-slate-600 dark:bg-slate-800"
                  aria-label="Decrease font size"
                >
                  <Minus className="h-3.5 w-3.5" />
                </button>
                <span className="w-7 text-center tabular-nums">{selectedAnn.fontSize || 16}</span>
                <button
                  type="button"
                  onClick={() =>
                    pushState((prev) => ({
                      ...prev,
                      annotations: prev.annotations.map((a) =>
                        a.id === selectedAnn.id
                          ? { ...a, fontSize: Math.min(48, (a.fontSize || 16) + 2) }
                          : a
                      ),
                    }))
                  }
                  className="flex h-8 w-8 items-center justify-center rounded border border-slate-300 bg-white dark:border-slate-600 dark:bg-slate-800"
                  aria-label="Increase font size"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    pushState((prev) => ({
                      ...prev,
                      annotations: prev.annotations.map((a) =>
                        a.id === selectedAnn.id
                          ? {
                              ...a,
                              fillColor:
                                a.fillColor && a.fillColor !== 'transparent'
                                  ? 'transparent'
                                  : sampleBgHexAt(a.x, a.y, a.w, a.h),
                            }
                          : a
                      ),
                    }))
                  }
                  className={`ml-1 flex h-8 items-center rounded border px-2 text-xs font-medium ${
                    selectedAnn.fillColor && selectedAnn.fillColor !== 'transparent'
                      ? 'border-blue-600 bg-blue-600 text-white'
                      : 'border-slate-300 bg-white text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200'
                  }`}
                >
                  Cover BG
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={() => {
                pushState((prev) => ({
                  ...prev,
                  annotations: prev.annotations.filter((a) => a.id !== selectedAnn.id),
                }));
                setSelectedAnnId(null);
              }}
              className="flex h-8 items-center gap-1 rounded bg-red-600 px-2.5 text-white hover:bg-red-700"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Delete</span>
            </button>
          </div>
        </div>
      )}

      {/* Main Canvas Viewport */}
      <div
        className="relative min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain p-3 md:p-6"
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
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
          <div className="mx-auto flex w-fit flex-col items-center gap-3">
            <div
              className="relative bg-white shadow-lg ring-1 ring-slate-300/70 dark:ring-slate-700"
              style={{ width: canvasSize.width, height: canvasSize.height }}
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
                onPointerUp={handleOverlayPointerUp}
                className={`absolute inset-0 ${
                  tool === 'select' || tool === 'edit-text' ? 'cursor-default touch-auto' : 'cursor-crosshair touch-none'
                }`}
              >
                {/* Clickable real embedded PDF text lines when Edit Text mode is active */}
                {tool === 'edit-text' &&
                  detectedTextBlocks.map((block) => (
                    <button
                      key={block.id}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        replaceDetectedTextBlock(block);
                      }}
                      title={`Edit "${block.str}"`}
                      style={{
                        left: `${block.x * 100}%`,
                        top: `${block.y * 100}%`,
                        width: `${block.w * 100}%`,
                        height: `${block.h * 100}%`,
                      }}
                      className="absolute rounded-[2px] border border-dashed border-blue-500/80 bg-blue-500/10 transition-colors hover:border-blue-700 hover:bg-blue-500/20"
                    />
                  ))}

                {/* SVG layer for freehand, arrow, rect, ellipse, highlight, underline */}
                <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 1000 1000" preserveAspectRatio="none">
                  {visibleAnnotations.map((ann) => {
                    if (ann.type === 'highlight') {
                      return (
                        <rect
                          key={ann.id}
                          x={ann.x * 1000}
                          y={ann.y * 1000}
                          width={Math.max(4, ann.w * 1000)}
                          height={Math.max(6, ann.h * 1000)}
                          fill={ann.color || '#FACC15'}
                          opacity={ann.opacity ?? 0.35}
                        />
                      );
                    }
                    if (ann.type === 'underline') {
                      return (
                        <line
                          key={ann.id}
                          x1={ann.x * 1000}
                          y1={(ann.y + ann.h) * 1000}
                          x2={(ann.x + ann.w) * 1000}
                          y2={(ann.y + ann.h) * 1000}
                          stroke={ann.color || '#DC2626'}
                          strokeWidth={(ann.strokeWidth || 3) * 1.4}
                        />
                      );
                    }
                    if (ann.type === 'rect') {
                      return (
                        <rect
                          key={ann.id}
                          x={ann.x * 1000}
                          y={ann.y * 1000}
                          width={ann.w * 1000}
                          height={ann.h * 1000}
                          fill="transparent"
                          stroke={ann.color || '#1D4ED8'}
                          strokeWidth={(ann.strokeWidth || 3) * 1.2}
                        />
                      );
                    }
                    if (ann.type === 'ellipse') {
                      return (
                        <ellipse
                          key={ann.id}
                          cx={(ann.x + ann.w / 2) * 1000}
                          cy={(ann.y + ann.h / 2) * 1000}
                          rx={Math.abs(ann.w / 2) * 1000}
                          ry={Math.abs(ann.h / 2) * 1000}
                          fill="transparent"
                          stroke={ann.color || '#1D4ED8'}
                          strokeWidth={(ann.strokeWidth || 3) * 1.2}
                        />
                      );
                    }
                    if (ann.type === 'arrow') {
                      const sx = ann.x * 1000;
                      const sy = ann.y * 1000;
                      const ex = (ann.x + ann.w) * 1000;
                      const ey = (ann.y + ann.h) * 1000;
                      const ang = Math.atan2(ey - sy, ex - sx);
                      const head = 22;
                      return (
                        <g key={ann.id} stroke={ann.color || '#DC2626'} strokeWidth={(ann.strokeWidth || 3) * 1.2}>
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
                      const d = ann.points
                        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x * 1000} ${p.y * 1000}`)
                        .join(' ');
                      return (
                        <path
                          key={ann.id}
                          d={d}
                          fill="none"
                          stroke={ann.color || '#1D4ED8'}
                          strokeWidth={(ann.strokeWidth || 3) * 1.2}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      );
                    }
                    return null;
                  })}
                </svg>

                {/* Interactive HTML hitboxes for text, image, signature, and selecting shapes */}
                {pageAnnotations.map((ann) => {
                  const selected = selectedAnnId === ann.id;
                  const boxStyle: React.CSSProperties = {
                    left: `${Math.min(ann.x, ann.x + (ann.type === 'arrow' ? ann.w : 0)) * 100}%`,
                    top: `${Math.min(ann.y, ann.y + (ann.type === 'arrow' ? ann.h : 0)) * 100}%`,
                    width: `${Math.max(4, Math.abs(ann.w) * 100)}%`,
                    height: `${Math.max(3, Math.abs(ann.h) * 100)}%`,
                    transform: ann.rotation ? `rotate(${ann.rotation}deg)` : undefined,
                  };

                  return (
                    <div
                      key={ann.id}
                      style={boxStyle}
                      onPointerDown={(e) => startMoveAnn(e, ann)}
                      onDoubleClick={() => {
                        if (ann.type === 'text') setEditingTextId(ann.id);
                      }}
                      className={`absolute ${tool === 'select' ? (selected ? 'cursor-move touch-none' : 'cursor-pointer touch-auto') : 'pointer-events-none'} ${
                        selected ? 'outline-2 outline-blue-600 outline-offset-1' : ''
                      }`}
                    >
                      {ann.type === 'text' &&
                        (editingTextId === ann.id ? (
                          <textarea
                            autoFocus
                            value={ann.text || ''}
                            onChange={(e) =>
                              setState((prev) => ({
                                ...prev,
                                annotations: prev.annotations.map((a) =>
                                  a.id === ann.id ? { ...a, text: e.target.value } : a
                                ),
                              }))
                            }
                            onFocus={(e) => {
                              e.currentTarget.scrollIntoView({ block: 'center', behavior: 'smooth' });
                            }}
                            onBlur={() => setEditingTextId(null)}
                            style={{
                              fontSize: `${Math.max(14, ((ann.fontSize || 16) / 600) * canvasSize.width)}px`,
                              color: ann.color || '#111827',
                              backgroundColor:
                                ann.fillColor && ann.fillColor !== 'transparent'
                                  ? ann.fillColor
                                  : 'rgba(255,255,255,0.96)',
                            }}
                            className="h-full w-full resize-none rounded border border-blue-500 p-0.5 leading-tight shadow-sm outline-none"
                          />
                        ) : (
                          <div
                            style={{
                              fontSize: `${((ann.fontSize || 16) / 600) * canvasSize.width}px`,
                              color: ann.color || '#111827',
                              backgroundColor:
                                ann.fillColor && ann.fillColor !== 'transparent'
                                  ? ann.fillColor
                                  : 'transparent',
                            }}
                            className="h-full w-full whitespace-pre-wrap rounded-[2px] px-0.5 leading-tight"
                          >
                            {ann.text}
                          </div>
                        ))}

                      {(ann.type === 'image' || ann.type === 'signature') && ann.imageDataUrl && (
                        <img
                          src={ann.imageDataUrl}
                          alt={ann.type === 'signature' ? 'Signature' : 'Inserted image'}
                          draggable={false}
                          className="h-full w-full object-contain pointer-events-none"
                        />
                      )}

                      {selected && tool === 'select' && ann.type !== 'draw' && ann.type !== 'arrow' && (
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
              </div>
            </div>

            {/* Page Nav, Quick +Page & Zoom Strip */}
            <div className="flex flex-wrap items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs shadow-sm dark:border-slate-700 dark:bg-[#161B22]">
              <button
                type="button"
                disabled={currentPageIdx === 0}
                onClick={() => setCurrentPageIdx((p) => Math.max(0, p - 1))}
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
                onClick={() => setCurrentPageIdx((p) => Math.min(state.pages.length - 1, p + 1))}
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
                onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.2).toFixed(2))))}
                aria-label="Zoom out"
                className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <ZoomOut className="h-4 w-4" />
              </button>
              <span className="w-10 text-center font-mono tabular-nums">{Math.round(zoom * 100)}%</span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(2.6, Number((z + 0.2).toFixed(2))))}
                aria-label="Zoom in"
                className="flex h-9 w-9 items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <ZoomIn className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Contextual Tool Dock (auto-hides while typing with soft keyboard on mobile) */}
      <footer className="mobile-bottom-nav shrink-0 border-t border-slate-200 bg-white pb-safe dark:border-slate-800 dark:bg-[#131720]">
        <div className="flex items-center gap-1 overflow-x-auto px-2 py-2 md:justify-center">
          {(
            [
              { id: 'select', label: 'Select', icon: MousePointer2 },
              { id: 'edit-text', label: 'Edit Text', icon: FilePenLine },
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
                onClick={() => setTool(item.id)}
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

        {/* Color & Stroke row */}
        <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-3 py-1.5 dark:border-slate-800/70 md:justify-center">
          <div className="flex items-center gap-2">
            {COLORS.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setColor(c)}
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
                  setCurrentPageIdx(idx);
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
          width={380}
          height={160}
          onPointerDown={sigStart}
          onPointerMove={sigMove}
          onPointerUp={sigEnd}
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
        onJumpToPage={(idx) => setCurrentPageIdx(idx)}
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
        onSelectPage={(idx) => setCurrentPageIdx(idx)}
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
    </div>
  );
};
