import type { RichTextRun } from '../types';
import { wrapTextToLines } from './pdfGeometry';
import { resolveRunsWithDefaults, wrapRichLines } from './richText';
import { dataUrlToUint8Array } from './utils';

export const DEVANAGARI_FONT_FAMILY = '"Noto Sans Devanagari"';

let fontsLoadPromise: Promise<void> | null = null;

/**
 * Ensures the locally bundled Noto Sans Devanagari font weights (400 & 700)
 * are loaded into document.fonts before canvas rendering/PDF export runs.
 * Safe to call repeatedly — caches the resolved promise.
 */
export function ensureDevanagariFontsLoaded(): Promise<void> {
  if (typeof document === 'undefined' || !('fonts' in document)) {
    return Promise.resolve();
  }
  if (!fontsLoadPromise) {
    fontsLoadPromise = Promise.allSettled([
      document.fonts.load(`400 24px ${DEVANAGARI_FONT_FAMILY}`),
      document.fonts.load(`700 24px ${DEVANAGARI_FONT_FAMILY}`),
      document.fonts.ready,
    ]).then(() => undefined);
  }
  return fontsLoadPromise;
}

export interface CanvasTextBlockOptions {
  text: string;
  fontSizePt: number;
  boxWidthPt: number;
  boxHeightPt?: number;
  lineHeight?: number;
  fontFamily?: string;
  fontWeight?: 'normal' | 'bold';
  fontStyle?: 'normal' | 'italic';
  textAlign?: 'left' | 'center' | 'right';
  color?: string;
  opacity?: number;
  /** Render resolution multiplier for crisp print output (default 3 = ~216 DPI) */
  scale?: number;
  /** Padding inside the rendered PNG in PDF points */
  padPt?: number;
}

export interface CanvasRichTextBlockOptions {
  runs: RichTextRun[];
  baseFontSizePt: number;
  boxWidthPt: number;
  boxHeightPt?: number;
  lineHeight?: number;
  fontFamily?: string;
  baseBold?: boolean;
  baseItalic?: boolean;
  textAlign?: 'left' | 'center' | 'right';
  baseColor?: string;
  opacity?: number;
  scale?: number;
  padPt?: number;
}

export interface RasterizedTextBlock {
  pngBytes: Uint8Array;
  widthPt: number;
  heightPt: number;
  padPt: number;
  lineCount: number;
  /** Offset in PDF points from top of PNG to the first line's alphabetic baseline. */
  firstBaselineFromTopPt: number;
}

/**
 * Renders rich-text character runs (with mixed bold, italic, color, font size,
 * and full HarfBuzz Nepali/Devanagari matra & conjunct shaping) onto a high-DPI
 * transparent PNG for exact PDF export parity.
 */
export async function renderShapedRichTextBlockToPng(
  opts: CanvasRichTextBlockOptions
): Promise<RasterizedTextBlock> {
  await ensureDevanagariFontsLoaded();

  const scale = opts.scale ?? 3;
  const lineHeightFactor = opts.lineHeight ?? 1.25;
  const fam =
    opts.fontFamily ||
    `"DM Sans", "Helvetica Neue", Helvetica, Arial, ${DEVANAGARI_FONT_FAMILY}, sans-serif`;
  const resolved = resolveRunsWithDefaults(opts.runs, '', {
    bold: opts.baseBold ?? false,
    italic: opts.baseItalic ?? false,
    color: opts.baseColor || '#0F172A',
    fontSize: opts.baseFontSizePt,
  });

  const makeFontCss = (run: RichTextRun) => {
    const fs = (run.fontSize || opts.baseFontSizePt) * scale;
    const weight = run.bold ? '700' : '400';
    const style = run.italic ? 'italic' : 'normal';
    return `${style} ${weight} ${fs}px ${fam}`;
  };

  const padPt = opts.padPt ?? opts.baseFontSizePt * 0.2;
  const padPx = Math.ceil(padPt * scale);

  const measureCanvas = document.createElement('canvas');
  const mCtx = measureCanvas.getContext('2d');
  if (!mCtx) throw new Error('Canvas unavailable for text rendering.');

  const usableWidthPx = Math.max(opts.baseFontSizePt * scale, opts.boxWidthPt * scale);
  const lines = wrapRichLines(
    resolved,
    usableWidthPx,
    (text, run) => {
      mCtx.font = makeFontCss(run);
      return mCtx.measureText(text).width;
    },
    opts.baseFontSizePt * scale
  );

  // Convert maxFontSize stored in scale units back to px cleanly
  const lineHeightsPx = lines.map((line) => {
    const maxFsPt = line.runs.reduce(
      (m, r) => Math.max(m, r.fontSize || opts.baseFontSizePt),
      opts.baseFontSizePt
    );
    return maxFsPt * lineHeightFactor * scale;
  });
  const totalTextHeightPx = lineHeightsPx.reduce((acc, h) => acc + h, 0);

  const isAlignedWide = opts.textAlign === 'center' || opts.textAlign === 'right';
  const maxLinePx = Math.max(
    opts.baseFontSizePt * scale,
    ...lines.map((l) => l.totalWidth)
  );
  const contentWidthPx = isAlignedWide ? Math.max(usableWidthPx, maxLinePx) : maxLinePx;
  const contentHeightPx = Math.max(opts.baseFontSizePt * lineHeightFactor * scale, totalTextHeightPx);
  const targetHeightPx =
    typeof opts.boxHeightPt === 'number'
      ? Math.max(contentHeightPx, opts.boxHeightPt * scale)
      : contentHeightPx;

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(4, Math.ceil(contentWidthPx + padPx * 2));
  canvas.height = Math.max(4, Math.ceil(targetHeightPx + padPx * 2));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable for text rendering.');

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  ctx.globalAlpha = opts.opacity ?? 1;

  const align = opts.textAlign || 'left';
  let cursorY = padPx;
  let firstBaselinePx = padPx + opts.baseFontSizePt * 0.85 * scale;

  lines.forEach((line, idx) => {
    const lineH = lineHeightsPx[idx];
    const maxFsPt = line.runs.reduce(
      (m, r) => Math.max(m, r.fontSize || opts.baseFontSizePt),
      opts.baseFontSizePt
    );
    const baselineY = cursorY + maxFsPt * 0.88 * scale + (lineH - maxFsPt * scale) / 2;
    if (idx === 0) firstBaselinePx = baselineY;

    let runX =
      align === 'center'
        ? padPx + (contentWidthPx - line.totalWidth) / 2
        : align === 'right'
          ? padPx + contentWidthPx - line.totalWidth
          : padPx;

    for (const run of line.runs) {
      if (!run.text) continue;
      ctx.font = makeFontCss(run);
      ctx.fillStyle = run.color || opts.baseColor || '#0F172A';
      ctx.fillText(run.text, runX, baselineY);
      runX += run.width;
    }

    cursorY += lineH;
  });

  const dataUrl = canvas.toDataURL('image/png');
  const pngBytes = await dataUrlToUint8Array(dataUrl);

  return {
    pngBytes,
    widthPt: canvas.width / scale,
    heightPt: canvas.height / scale,
    padPt,
    lineCount: lines.length,
    firstBaselineFromTopPt: firstBaselinePx / scale,
  };
}

/**
 * Renders a plain uniform text block (including Nepali Devanagari with full HarfBuzz
 * matra/conjunct shaping) onto a high-DPI transparent PNG using the bundled
 * Noto Sans Devanagari font.
 */
export async function renderShapedTextBlockToPng(
  opts: CanvasTextBlockOptions
): Promise<RasterizedTextBlock> {
  await ensureDevanagariFontsLoaded();

  const scale = opts.scale ?? 3;
  const lineHeightFactor = opts.lineHeight ?? 1.25;
  const weight = opts.fontWeight === 'bold' ? '700' : '400';
  const style = opts.fontStyle === 'italic' ? 'italic' : 'normal';
  const fam =
    opts.fontFamily ||
    `"DM Sans", "Helvetica Neue", Helvetica, Arial, ${DEVANAGARI_FONT_FAMILY}, sans-serif`;
  const fontCss = `${style} ${weight} ${opts.fontSizePt * scale}px ${fam}`;
  const padPt = opts.padPt ?? opts.fontSizePt * 0.2;
  const padPx = Math.ceil(padPt * scale);

  const measureCanvas = document.createElement('canvas');
  const mCtx = measureCanvas.getContext('2d');
  if (!mCtx) throw new Error('Canvas unavailable for text rendering.');
  mCtx.font = fontCss;

  const usableWidthPx = Math.max(opts.fontSizePt * scale, opts.boxWidthPt * scale);
  const lines = wrapTextToLines(opts.text, usableWidthPx, (s) => mCtx.measureText(s).width);
  const linePx = opts.fontSizePt * lineHeightFactor * scale;

  const isAlignedWide = opts.textAlign === 'center' || opts.textAlign === 'right';
  const maxLinePx = Math.max(
    opts.fontSizePt * scale,
    ...lines.map((l) => mCtx.measureText(l || ' ').width)
  );
  const contentWidthPx = isAlignedWide ? Math.max(usableWidthPx, maxLinePx) : maxLinePx;
  const contentHeightPx = Math.max(linePx, lines.length * linePx);
  const targetHeightPx =
    typeof opts.boxHeightPt === 'number'
      ? Math.max(contentHeightPx, opts.boxHeightPt * scale)
      : contentHeightPx;

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(4, Math.ceil(contentWidthPx + padPx * 2));
  canvas.height = Math.max(4, Math.ceil(targetHeightPx + padPx * 2));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable for text rendering.');

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = fontCss;
  ctx.fillStyle = opts.color || '#0F172A';
  ctx.textBaseline = 'alphabetic';
  ctx.globalAlpha = opts.opacity ?? 1;

  const align = opts.textAlign || 'left';
  ctx.textAlign = align;

  const anchorX =
    align === 'center'
      ? padPx + contentWidthPx / 2
      : align === 'right'
        ? padPx + contentWidthPx
        : padPx;

  const firstBaselinePx = padPx + opts.fontSizePt * 0.85 * scale;
  lines.forEach((line, idx) => {
    const y = firstBaselinePx + idx * linePx;
    ctx.fillText(line, anchorX, y);
  });

  const dataUrl = canvas.toDataURL('image/png');
  const pngBytes = await dataUrlToUint8Array(dataUrl);

  return {
    pngBytes,
    widthPt: canvas.width / scale,
    heightPt: canvas.height / scale,
    padPt,
    lineCount: lines.length,
    firstBaselineFromTopPt: firstBaselinePx / scale,
  };
}
