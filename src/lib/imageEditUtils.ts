import type { PdfAnnotation } from '../types';
import { loadImage } from './utils';

export type ImageCropBox = { top: number; right: number; bottom: number; left: number };

export const EMPTY_IMAGE_CROP: ImageCropBox = { top: 0, right: 0, bottom: 0, left: 0 };

/** Clamps crop fractions so the visible image region always stays valid (at least 10% wide & tall). */
export function normalizeImageCrop(crop?: Partial<ImageCropBox> | null): ImageCropBox {
  if (!crop) return { ...EMPTY_IMAGE_CROP };
  let top = Math.max(0, Math.min(0.45, Number.isFinite(crop.top) ? (crop.top as number) : 0));
  let bottom = Math.max(0, Math.min(0.45, Number.isFinite(crop.bottom) ? (crop.bottom as number) : 0));
  let left = Math.max(0, Math.min(0.45, Number.isFinite(crop.left) ? (crop.left as number) : 0));
  let right = Math.max(0, Math.min(0.45, Number.isFinite(crop.right) ? (crop.right as number) : 0));

  if (top + bottom > 0.9) {
    const s = 0.9 / (top + bottom);
    top *= s;
    bottom *= s;
  }
  if (left + right > 0.9) {
    const s = 0.9 / (left + right);
    left *= s;
    right *= s;
  }
  return {
    top: Number(top.toFixed(4)),
    right: Number(right.toFixed(4)),
    bottom: Number(bottom.toFixed(4)),
    left: Number(left.toFixed(4)),
  };
}

export function isCropActive(crop?: Partial<ImageCropBox> | null): boolean {
  if (!crop) return false;
  return (crop.top || 0) > 0.002 || (crop.right || 0) > 0.002 || (crop.bottom || 0) > 0.002 || (crop.left || 0) > 0.002;
}

export function computeAspectCrop(
  aspect: 'original' | '1:1' | '4:3' | '3:4' | '16:9',
  natW: number,
  natH: number
): ImageCropBox {
  if (aspect === 'original' || natW <= 0 || natH <= 0) {
    return { ...EMPTY_IMAGE_CROP };
  }
  const targetRatio =
    aspect === '1:1' ? 1 : aspect === '4:3' ? 4 / 3 : aspect === '3:4' ? 3 / 4 : 16 / 9;
  const currentRatio = natW / natH;
  if (Math.abs(currentRatio - targetRatio) < 0.005) {
    return { ...EMPTY_IMAGE_CROP };
  }
  if (currentRatio > targetRatio) {
    const visibleFrac = targetRatio / currentRatio;
    const inset = (1 - visibleFrac) / 2;
    return normalizeImageCrop({ left: inset, right: inset, top: 0, bottom: 0 });
  }
  const visibleFrac = currentRatio / targetRatio;
  const inset = (1 - visibleFrac) / 2;
  return normalizeImageCrop({ top: inset, bottom: inset, left: 0, right: 0 });
}

export function buildCssImageFilter(filters?: PdfAnnotation['imageFilters']): string {
  if (!filters) return 'none';
  const parts: string[] = [];
  const brightness = typeof filters.brightness === 'number' ? filters.brightness : 1;
  const contrast = typeof filters.contrast === 'number' ? filters.contrast : 1;
  if (Math.abs(brightness - 1) > 0.01) {
    parts.push(`brightness(${Math.max(0.4, Math.min(1.8, brightness)).toFixed(2)})`);
  }
  if (Math.abs(contrast - 1) > 0.01) {
    parts.push(`contrast(${Math.max(0.4, Math.min(1.8, contrast)).toFixed(2)})`);
  }
  if (filters.grayscale) {
    parts.push('grayscale(1)');
  }
  return parts.length > 0 ? parts.join(' ') : 'none';
}

export function hasActiveImageEdits(ann: Pick<PdfAnnotation, 'imageCrop' | 'flipX' | 'flipY' | 'imageFilters'>): boolean {
  if (isCropActive(ann.imageCrop)) return true;
  if (ann.flipX || ann.flipY) return true;
  if (buildCssImageFilter(ann.imageFilters) !== 'none') return true;
  return false;
}

/**
 * Copies a normalized [0..1] top-down rectangular region directly from a rendered
 * PDF.js canvas (accounting for devicePixelRatio / backing store dimensions) as a PNG data URL.
 */
export function extractCanvasRegionAsDataUrl(
  canvas: HTMLCanvasElement,
  nx: number,
  ny: number,
  nw: number,
  nh: number,
  maxDim = 1600
): string {
  const cw = canvas.width;
  const ch = canvas.height;
  const sx = Math.max(0, Math.min(cw - 1, Math.floor(nx * cw)));
  const sy = Math.max(0, Math.min(ch - 1, Math.floor(ny * ch)));
  const sw = Math.max(1, Math.min(cw - sx, Math.ceil(nw * cw)));
  const sh = Math.max(1, Math.min(ch - sy, Math.ceil(nh * ch)));

  let outW = sw;
  let outH = sh;
  if (outW > maxDim || outH > maxDim) {
    const s = maxDim / Math.max(outW, outH);
    outW = Math.max(1, Math.round(outW * s));
    outH = Math.max(1, Math.round(outH * s));
  }

  const off = document.createElement('canvas');
  off.width = outW;
  off.height = outH;
  const ctx = off.getContext('2d');
  if (!ctx) return '';
  ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, outW, outH);
  return off.toDataURL('image/png');
}

/**
 * Bakes non-destructive image edits (crop, flip, brightness/contrast/grayscale)
 * into a fresh data URL suitable for lossless pdf-lib export. Preserves PNG transparency
 * for signatures and transparent PNG assets.
 */
export async function bakeImageEditsToDataUrl(
  srcDataUrl: string,
  options: {
    imageCrop?: Partial<ImageCropBox> | null;
    flipX?: boolean;
    flipY?: boolean;
    imageFilters?: PdfAnnotation['imageFilters'];
    preserveAlpha?: boolean;
    maxDim?: number;
  }
): Promise<{ dataUrl: string; width: number; height: number }> {
  const img = await loadImage(srcDataUrl);
  const natW = Math.max(1, img.naturalWidth);
  const natH = Math.max(1, img.naturalHeight);
  const crop = normalizeImageCrop(options.imageCrop);

  const sx = Math.round(crop.left * natW);
  const sy = Math.round(crop.top * natH);
  const sw = Math.max(1, Math.round((1 - crop.left - crop.right) * natW));
  const sh = Math.max(1, Math.round((1 - crop.top - crop.bottom) * natH));

  const maxDim = options.maxDim ?? 1800;
  let outW = sw;
  let outH = sh;
  if (outW > maxDim || outH > maxDim) {
    const s = maxDim / Math.max(outW, outH);
    outW = Math.max(1, Math.round(outW * s));
    outH = Math.max(1, Math.round(outH * s));
  }

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');

  const isPng = options.preserveAlpha || srcDataUrl.startsWith('data:image/png');
  if (!isPng) {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, outW, outH);
  }

  const cssFilter = buildCssImageFilter(options.imageFilters);
  if (cssFilter !== 'none' && 'filter' in ctx) {
    ctx.filter = cssFilter;
  }

  ctx.save();
  ctx.translate(outW / 2, outH / 2);
  ctx.scale(options.flipX ? -1 : 1, options.flipY ? -1 : 1);
  ctx.drawImage(img, sx, sy, sw, sh, -outW / 2, -outH / 2, outW, outH);
  ctx.restore();

  const dataUrl = isPng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.9);
  return { dataUrl, width: outW, height: outH };
}

/**
 * Computes exact PDF.js center-pivot image placement so rotating an image around
 * its visual center matches CSS `transformOrigin: 'center center'`.
 */
export function computeRotatedPdfImageOrigin(
  x: number,
  y: number,
  width: number,
  height: number,
  clockwiseDeg: number
): { x: number; y: number; pdfRotateDeg: number } {
  const norm = ((clockwiseDeg % 360) + 360) % 360;
  if (norm === 0) {
    return { x, y, pdfRotateDeg: 0 };
  }
  // pdf-lib rotates counter-clockwise around (x, y) bottom-left corner
  const pdfRotateDeg = -norm;
  const rad = (pdfRotateDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = x + width / 2;
  const cy = y + height / 2;
  // Offset from (0,0) to center (w/2, h/2) after rotation
  const rx = (width / 2) * cos - (height / 2) * sin;
  const ry = (width / 2) * sin + (height / 2) * cos;
  return {
    x: cx - rx,
    y: cy - ry,
    pdfRotateDeg,
  };
}
