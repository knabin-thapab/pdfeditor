import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Crop,
  FlipHorizontal2,
  FlipVertical2,
  ImagePlus,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Undo2,
} from 'lucide-react';
import type { PdfAnnotation } from '../types';
import {
  EMPTY_IMAGE_CROP,
  buildCssImageFilter,
  computeAspectCrop,
  normalizeImageCrop,
  type ImageCropBox,
} from '../lib/imageEditUtils';
import { Modal } from './ui/Modal';

export interface PdfImageEditorSavePayload {
  imageCrop: ImageCropBox;
  flipX: boolean;
  flipY: boolean;
  rotation: number;
  opacity: number;
  imageFilters: {
    brightness: number;
    contrast: number;
    grayscale: boolean;
  };
  /** Optional new natural aspect ratio (width/height) after crop/rotation so the PDF box updates cleanly */
  visibleAspect?: number;
}

interface PdfImageEditorModalProps {
  open: boolean;
  annotation: PdfAnnotation | null;
  onClose: () => void;
  onApply: (payload: PdfImageEditorSavePayload) => void;
  onReplaceFile: () => void;
}

type DragHandle = 'tl' | 'tr' | 'bl' | 'br' | 'move';

const ASPECT_OPTIONS: Array<{ id: 'original' | '1:1' | '4:3' | '3:4' | '16:9'; label: string }> = [
  { id: 'original', label: 'Full' },
  { id: '1:1', label: '1:1' },
  { id: '4:3', label: '4:3' },
  { id: '3:4', label: '3:4' },
  { id: '16:9', label: '16:9' },
];

export const PdfImageEditorModal: React.FC<PdfImageEditorModalProps> = ({
  open,
  annotation,
  onClose,
  onApply,
  onReplaceFile,
}) => {
  const [tab, setTab] = useState<'crop' | 'adjust'>('crop');
  const [crop, setCrop] = useState<ImageCropBox>({ ...EMPTY_IMAGE_CROP });
  const [flipX, setFlipX] = useState(false);
  const [flipY, setFlipY] = useState(false);
  const [rotation, setRotation] = useState(0);
  const [opacity, setOpacity] = useState(1);
  const [brightness, setBrightness] = useState(1);
  const [contrast, setContrast] = useState(1);
  const [grayscale, setGrayscale] = useState(false);
  const [natSize, setNatSize] = useState<{ w: number; h: number }>({ w: 1, h: 1 });

  const frameRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    handle: DragHandle;
    startX: number;
    startY: number;
    startCrop: ImageCropBox;
  } | null>(null);

  useEffect(() => {
    if (!open || !annotation) return;
    setTab('crop');
    setCrop(normalizeImageCrop(annotation.imageCrop));
    setFlipX(Boolean(annotation.flipX));
    setFlipY(Boolean(annotation.flipY));
    setRotation(annotation.rotation || 0);
    setOpacity(typeof annotation.opacity === 'number' ? annotation.opacity : 1);
    setBrightness(
      typeof annotation.imageFilters?.brightness === 'number' ? annotation.imageFilters.brightness : 1
    );
    setContrast(
      typeof annotation.imageFilters?.contrast === 'number' ? annotation.imageFilters.contrast : 1
    );
    setGrayscale(Boolean(annotation.imageFilters?.grayscale));
  }, [open, annotation?.id, annotation?.imageDataUrl]);

  if (!annotation || !annotation.imageDataUrl) return null;

  const filterCss = buildCssImageFilter({ brightness, contrast, grayscale });

  const startHandleDrag = (e: React.PointerEvent, handle: DragHandle) => {
    e.stopPropagation();
    e.preventDefault();
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events
    }
    dragRef.current = {
      handle,
      startX: e.clientX,
      startY: e.clientY,
      startCrop: { ...crop },
    };
  };

  const moveHandleDrag = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    const frame = frameRef.current;
    if (!drag || !frame) return;
    const rect = frame.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;

    const dx = (e.clientX - drag.startX) / rect.width;
    const dy = (e.clientY - drag.startY) / rect.height;
    const sc = drag.startCrop;
    const minSize = 0.1;

    if (drag.handle === 'move') {
      const visW = Math.max(minSize, 1 - sc.left - sc.right);
      const visH = Math.max(minSize, 1 - sc.top - sc.bottom);
      const nextLeft = Math.max(0, Math.min(1 - visW, sc.left + dx));
      const nextTop = Math.max(0, Math.min(1 - visH, sc.top + dy));
      setCrop({
        left: Number(nextLeft.toFixed(4)),
        top: Number(nextTop.toFixed(4)),
        right: Number(Math.max(0, 1 - nextLeft - visW).toFixed(4)),
        bottom: Number(Math.max(0, 1 - nextTop - visH).toFixed(4)),
      });
      return;
    }

    let nextLeft = sc.left;
    let nextRight = sc.right;
    let nextTop = sc.top;
    let nextBottom = sc.bottom;

    if (drag.handle === 'tl' || drag.handle === 'bl') {
      nextLeft = Math.max(0, Math.min(1 - nextRight - minSize, sc.left + dx));
    }
    if (drag.handle === 'tr' || drag.handle === 'br') {
      nextRight = Math.max(0, Math.min(1 - nextLeft - minSize, sc.right - dx));
    }
    if (drag.handle === 'tl' || drag.handle === 'tr') {
      nextTop = Math.max(0, Math.min(1 - nextBottom - minSize, sc.top + dy));
    }
    if (drag.handle === 'bl' || drag.handle === 'br') {
      nextBottom = Math.max(0, Math.min(1 - nextTop - minSize, sc.bottom - dy));
    }

    setCrop(
      normalizeImageCrop({
        left: nextLeft,
        right: nextRight,
        top: nextTop,
        bottom: nextBottom,
      })
    );
  };

  const endHandleDrag = () => {
    dragRef.current = null;
  };

  const handleResetAll = () => {
    setCrop({ ...EMPTY_IMAGE_CROP });
    setFlipX(false);
    setFlipY(false);
    setRotation(0);
    setOpacity(1);
    setBrightness(1);
    setContrast(1);
    setGrayscale(false);
  };

  const handleApply = () => {
    const cleanCrop = normalizeImageCrop(crop);
    const visW = Math.max(0.1, 1 - cleanCrop.left - cleanCrop.right) * natSize.w;
    const visH = Math.max(0.1, 1 - cleanCrop.top - cleanCrop.bottom) * natSize.h;
    onApply({
      imageCrop: cleanCrop,
      flipX,
      flipY,
      rotation,
      opacity,
      imageFilters: { brightness, contrast, grayscale },
      visibleAspect: visW > 0 && visH > 0 ? visW / visH : undefined,
    });
  };

  const cropVisW = Math.max(10, (1 - crop.left - crop.right) * 100);
  const cropVisH = Math.max(10, (1 - crop.top - crop.bottom) * 100);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={annotation.type === 'signature' ? 'Edit Signature' : 'Edit Image'}
      subtitle="Crop, replace, flip, rotate, or adjust appearance"
      maxWidth="max-w-lg"
    >
      <div className="space-y-4">
        {/* Mode Tabs + Replace */}
        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1 dark:border-slate-700 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => setTab('crop')}
              className={`flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors ${
                tab === 'crop'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-white'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              <Crop className="h-3.5 w-3.5" />
              <span>Crop</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('adjust')}
              className={`flex h-9 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors ${
                tab === 'adjust'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-white'
                  : 'text-slate-600 dark:text-slate-300'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>Adjust</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onReplaceFile}
            className="flex h-9 items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 text-xs font-medium text-blue-700 hover:bg-blue-100 active:scale-95 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-200"
          >
            <ImagePlus className="h-3.5 w-3.5" />
            <span>Replace</span>
          </button>
        </div>

        {/* Interactive Image Preview Stage */}
        <div className="flex min-h-[220px] max-h-[300px] items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-[repeating-conic-gradient(#f1f5f9_0%_25%,#e2e8f0_0%_50%)] bg-[length:16px_16px] p-4 dark:border-slate-700 dark:bg-[repeating-conic-gradient(#1e293b_0%_25%,#0f172a_0%_50%)]">
          {tab === 'crop' ? (
            <div
              ref={frameRef}
              onPointerMove={moveHandleDrag}
              onPointerUp={endHandleDrag}
              onPointerCancel={endHandleDrag}
              className="relative inline-block max-h-[260px] max-w-full select-none touch-none"
            >
              <img
                src={annotation.imageDataUrl}
                alt="Crop preview"
                draggable={false}
                onLoad={(e) => {
                  const im = e.currentTarget;
                  setNatSize({
                    w: Math.max(1, im.naturalWidth),
                    h: Math.max(1, im.naturalHeight),
                  });
                }}
                style={{
                  filter: filterCss,
                  opacity,
                }}
                className="block max-h-[256px] max-w-full object-contain pointer-events-none"
              />

              {/* Dimmed masks outside active crop */}
              <div
                className="pointer-events-none absolute inset-x-0 top-0 bg-slate-950/55"
                style={{ height: `${crop.top * 100}%` }}
              />
              <div
                className="pointer-events-none absolute inset-x-0 bottom-0 bg-slate-950/55"
                style={{ height: `${crop.bottom * 100}%` }}
              />
              <div
                className="pointer-events-none absolute left-0 bg-slate-950/55"
                style={{
                  top: `${crop.top * 100}%`,
                  bottom: `${crop.bottom * 100}%`,
                  width: `${crop.left * 100}%`,
                }}
              />
              <div
                className="pointer-events-none absolute right-0 bg-slate-950/55"
                style={{
                  top: `${crop.top * 100}%`,
                  bottom: `${crop.bottom * 100}%`,
                  width: `${crop.right * 100}%`,
                }}
              />

              {/* Active Crop Box with Rule-of-Thirds grid + 4 large corner drag handles */}
              <div
                onPointerDown={(e) => startHandleDrag(e, 'move')}
                style={{
                  left: `${crop.left * 100}%`,
                  top: `${crop.top * 100}%`,
                  width: `${cropVisW}%`,
                  height: `${cropVisH}%`,
                }}
                className="absolute cursor-move border-2 border-white shadow-[0_0_0_1px_rgba(37,99,235,0.9)]"
              >
                {/* Rule of thirds guide */}
                <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
                  <div className="border-r border-b border-white/35" />
                  <div className="border-r border-b border-white/35" />
                  <div className="border-b border-white/35" />
                  <div className="border-r border-b border-white/35" />
                  <div className="border-r border-b border-white/35" />
                  <div className="border-b border-white/35" />
                  <div className="border-r border-white/35" />
                  <div className="border-r border-white/35" />
                  <div />
                </div>

                {/* 4 corner touch-friendly drag handles */}
                {(
                  [
                    { id: 'tl', cls: '-left-3 -top-3 cursor-nwse-resize' },
                    { id: 'tr', cls: '-right-3 -top-3 cursor-nesw-resize' },
                    { id: 'bl', cls: '-left-3 -bottom-3 cursor-nesw-resize' },
                    { id: 'br', cls: '-right-3 -bottom-3 cursor-nwse-resize' },
                  ] as const
                ).map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    aria-label={`Crop corner ${h.id}`}
                    onPointerDown={(e) => startHandleDrag(e, h.id)}
                    className={`absolute flex h-7 w-7 touch-none items-center justify-center rounded-full ${h.cls}`}
                  >
                    <span className="h-3.5 w-3.5 rounded-full border-2 border-white bg-blue-600 shadow" />
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="relative overflow-hidden rounded shadow-sm">
              <div
                style={{
                  width: `${Math.min(280, 240 * ((1 - crop.left - crop.right) * natSize.w) / Math.max(1, (1 - crop.top - crop.bottom) * natSize.h))}px`,
                  aspectRatio: `${Math.max(0.1, (1 - crop.left - crop.right) * natSize.w) / Math.max(0.1, (1 - crop.top - crop.bottom) * natSize.h)}`,
                  transform: `rotate(${rotation}deg) scale(${flipX ? -1 : 1}, ${flipY ? -1 : 1})`,
                  opacity,
                }}
                className="relative max-h-[220px] max-w-full overflow-hidden"
              >
                <img
                  src={annotation.imageDataUrl}
                  alt="Adjusted preview"
                  draggable={false}
                  style={{
                    position: 'absolute',
                    left: `${(-crop.left / Math.max(0.1, 1 - crop.left - crop.right)) * 100}%`,
                    top: `${(-crop.top / Math.max(0.1, 1 - crop.top - crop.bottom)) * 100}%`,
                    width: `${(1 / Math.max(0.1, 1 - crop.left - crop.right)) * 100}%`,
                    height: `${(1 / Math.max(0.1, 1 - crop.top - crop.bottom)) * 100}%`,
                    maxWidth: 'none',
                    maxHeight: 'none',
                    filter: filterCss,
                  }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Tab Controls */}
        {tab === 'crop' ? (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {ASPECT_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setCrop(computeAspectCrop(opt.id, natSize.w, natSize.h))}
                  className="flex h-9 items-center rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-700 hover:bg-slate-100 active:scale-95 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Drag the blue corner handles to crop freely, or drag inside the box to reposition.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {/* Quick Rotate & Flip */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setRotation((r) => (r - 90 + 360) % 360)}
                className="flex h-9 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium dark:border-slate-600 dark:bg-slate-800"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>-90°</span>
              </button>
              <button
                type="button"
                onClick={() => setRotation((r) => (r + 90) % 360)}
                className="flex h-9 items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium dark:border-slate-600 dark:bg-slate-800"
              >
                <RotateCw className="h-3.5 w-3.5" />
                <span>+90°</span>
              </button>
              <button
                type="button"
                onClick={() => setFlipX((v) => !v)}
                className={`flex h-9 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium ${
                  flipX
                    ? 'border-blue-600 bg-blue-600 text-white'
                    : 'border-slate-300 bg-white dark:border-slate-600 dark:bg-slate-800'
                }`}
              >
                <FlipHorizontal2 className="h-3.5 w-3.5" />
                <span>Flip H</span>
              </button>
              <button
                type="button"
                onClick={() => setFlipY((v) => !v)}
                className={`flex h-9 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium ${
                  flipY
                    ? 'border-blue-600 bg-blue-600 text-white'
                    : 'border-slate-300 bg-white dark:border-slate-600 dark:bg-slate-800'
                }`}
              >
                <FlipVertical2 className="h-3.5 w-3.5" />
                <span>Flip V</span>
              </button>
              <button
                type="button"
                onClick={() => setGrayscale((v) => !v)}
                className={`flex h-9 items-center gap-1 rounded-lg border px-2.5 text-xs font-medium ${
                  grayscale
                    ? 'border-slate-900 bg-slate-900 text-white dark:border-slate-100 dark:bg-slate-100 dark:text-slate-900'
                    : 'border-slate-300 bg-white dark:border-slate-600 dark:bg-slate-800'
                }`}
              >
                <span>B&amp;W</span>
              </button>
            </div>

            {/* Sliders */}
            <label className="block text-xs">
              <div className="mb-1 flex justify-between font-medium text-slate-700 dark:text-slate-300">
                <span>Brightness</span>
                <span className="tabular-nums">{Math.round(brightness * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.5}
                max={1.6}
                step={0.05}
                value={brightness}
                onChange={(e) => setBrightness(Number(e.target.value))}
                className="w-full accent-blue-700"
              />
            </label>

            <label className="block text-xs">
              <div className="mb-1 flex justify-between font-medium text-slate-700 dark:text-slate-300">
                <span>Contrast</span>
                <span className="tabular-nums">{Math.round(contrast * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.5}
                max={1.6}
                step={0.05}
                value={contrast}
                onChange={(e) => setContrast(Number(e.target.value))}
                className="w-full accent-blue-700"
              />
            </label>

            <label className="block text-xs">
              <div className="mb-1 flex justify-between font-medium text-slate-700 dark:text-slate-300">
                <span>Opacity</span>
                <span className="tabular-nums">{Math.round(opacity * 100)}%</span>
              </div>
              <input
                type="range"
                min={0.15}
                max={1}
                step={0.05}
                value={opacity}
                onChange={(e) => setOpacity(Number(e.target.value))}
                className="w-full accent-blue-700"
              />
            </label>
          </div>
        )}

        {/* Footer Actions */}
        <div className="flex items-center justify-between gap-2 border-t border-slate-200 pt-3 dark:border-slate-700">
          <button
            type="button"
            onClick={handleResetAll}
            className="flex h-10 items-center gap-1.5 rounded-lg px-3 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            <Undo2 className="h-3.5 w-3.5" />
            <span>Reset</span>
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-10 rounded-lg border border-slate-300 px-4 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleApply}
              className="flex h-10 items-center gap-1.5 rounded-lg bg-blue-700 px-4 text-xs font-medium text-white hover:bg-blue-800 active:scale-95"
            >
              <Check className="h-4 w-4" />
              <span>Apply</span>
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
};
