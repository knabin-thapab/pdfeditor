import * as pdfjsLib from 'pdfjs-dist';
import {
  LineCapStyle,
  PDFDocument,
  StandardFonts,
  degrees,
  rgb,
} from 'pdf-lib';
import type { ImagePdfState, PdfAnnotation, PdfDocState, PdfPageMeta } from '../types';
import { loadBlob } from './db';
import {
  type ExtractedPdfImageBlock,
  type ExtractedPdfTextBlock,
  type PdfMatrix2D,
  type RawPdfTextRun,
  type VisualPageBox,
  classifyPdfFont,
  computeEmbeddedImageRect,
  computeVisualPageBox,
  dedupeImageBlocks,
  groupRawRunsIntoBlocks,
  isWinAnsiEncodable,
  multiplyPdfMatrices,
  normalizeRotation,
  normalizedRectToPdfRect,
  normalizedToPdfPoint,
  resolveAnnotationFontSizePt,
  wrapTextToLines,
} from './pdfGeometry';
import {
  bakeImageEditsToDataUrl,
  computeRotatedPdfImageOrigin,
  hasActiveImageEdits,
} from './imageEditUtils';
import {
  DEVANAGARI_FONT_FAMILY,
  renderShapedRichTextBlockToPng,
} from './devanagariFont';
import {
  getPlainTextFromRuns,
  resolveRunsWithDefaults,
  wrapRichLines,
} from './richText';
import { dataUrlToUint8Array, hexToRgbNormalized, renderCroppedRotatedImage } from './utils';

export type { ExtractedPdfImageBlock, ExtractedPdfTextBlock } from './pdfGeometry';

// Always use locally hosted worker copied to /public so PDF rendering works 100% offline
pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

export type LoadedPdfDoc = pdfjsLib.PDFDocumentProxy;
export type PdfRenderTask = pdfjsLib.RenderTask;

export async function openPdfFromBlob(blob: Blob): Promise<LoadedPdfDoc> {
  const data = new Uint8Array(await blob.arrayBuffer());
  const task = pdfjsLib.getDocument({
    data,
    useSystemFonts: true,
    cMapPacked: true,
  });
  return task.promise;
}

export async function closePdfDoc(pdf: LoadedPdfDoc): Promise<void> {
  try {
    await pdf.cleanup();
  } catch {
    // Ignore cleanup errors on already-closed documents
  }
  const maybeDestroy = (pdf as unknown as { destroy?: () => Promise<void> }).destroy;
  if (typeof maybeDestroy === 'function') {
    try {
      await maybeDestroy.call(pdf);
    } catch {
      // Ignore destroy errors
    }
  }
}

export function isRenderingCancelledError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: string }).name || '';
  const msg = (err as { message?: string }).message || '';
  return name === 'RenderingCancelledException' || msg.includes('Rendering cancelled');
}

export async function generatePdfThumbnail(blob: Blob, maxWidth = 360): Promise<{
  thumbnailDataUrl: string;
  pageCount: number;
  pageSizes: Array<{ width: number; height: number; rotation: number }>;
}> {
  const pdf = await openPdfFromBlob(blob);
  const pageCount = pdf.numPages;
  const pageSizes: Array<{ width: number; height: number; rotation: number }> = [];
  let thumbnailDataUrl = '';

  for (let i = 1; i <= pageCount; i++) {
    const page = await pdf.getPage(i);
    const baseRotation = page.rotate || 0;
    const vp = page.getViewport({ scale: 1, rotation: baseRotation });
    pageSizes.push({ width: vp.width, height: vp.height, rotation: baseRotation });
    if (i === 1) {
      const scale = Math.min(1, maxWidth / Math.max(1, vp.width));
      const thumbVp = page.getViewport({ scale, rotation: baseRotation });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(thumbVp.width));
      canvas.height = Math.max(1, Math.round(thumbVp.height));
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: thumbVp, canvas }).promise;
        thumbnailDataUrl = canvas.toDataURL('image/jpeg', 0.72);
      }
    }
  }
  await closePdfDoc(pdf);
  return { thumbnailDataUrl, pageCount, pageSizes };
}

export interface RenderedPageMetrics {
  /** Displayed CSS width in pixels */
  width: number;
  /** Displayed CSS height in pixels */
  height: number;
  /** Visual PDF page width in points (after rotation) */
  pageWidthPt: number;
  /** Visual PDF page height in points (after rotation) */
  pageHeightPt: number;
  /** Effective PDF rotation in degrees */
  rotation: number;
  /** Exact render scale used (cssPx / pdfPt) */
  scale: number;
}

export async function renderPdfPageToCanvas(
  pdf: LoadedPdfDoc,
  pageNumber1Based: number,
  canvas: HTMLCanvasElement,
  scale: number,
  extraRotation = 0,
  onTaskCreated?: (task: PdfRenderTask) => void
): Promise<RenderedPageMetrics> {
  const page = await pdf.getPage(pageNumber1Based);
  const baseRotation = page.rotate || 0;
  const totalRotation = normalizeRotation(baseRotation + extraRotation);
  const unscaledVp = page.getViewport({ scale: 1, rotation: totalRotation });
  const viewport = page.getViewport({ scale, rotation: totalRotation });
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

  const cssWidth = Math.max(1, Math.round(viewport.width));
  const cssHeight = Math.max(1, Math.round(viewport.height));

  canvas.width = Math.max(1, Math.round(cssWidth * dpr));
  canvas.height = Math.max(1, Math.round(cssHeight * dpr));
  canvas.style.width = `${cssWidth}px`;
  canvas.style.height = `${cssHeight}px`;

  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, cssWidth, cssHeight);

  const renderTask = page.render({ canvasContext: ctx, viewport, canvas });
  onTaskCreated?.(renderTask);
  await renderTask.promise;

  return {
    width: cssWidth,
    height: cssHeight,
    pageWidthPt: unscaledVp.width,
    pageHeightPt: unscaledVp.height,
    rotation: totalRotation,
    scale: cssWidth / Math.max(1, unscaledVp.width),
  };
}

/**
 * Extracts real embedded PDF text items grouped cleanly into tightly bounded editable lines
 * using exact PDF.js transform matrices, font ascent/descent metrics, rotation, and style hints.
 * Guarantees neighboring lines and table columns are never merged or overlapped by coverRect.
 */
export async function extractPdfTextBlocks(
  pdf: LoadedPdfDoc,
  pageNumber1Based: number,
  extraRotation = 0
): Promise<ExtractedPdfTextBlock[]> {
  const page = await pdf.getPage(pageNumber1Based);
  const baseRotation = page.rotate || 0;
  const totalRotation = normalizeRotation(baseRotation + extraRotation);
  const viewport = page.getViewport({ scale: 1, rotation: totalRotation });
  const content = await page.getTextContent({ includeMarkedContent: false });
  const styles = (content.styles || {}) as Record<
    string,
    { fontFamily?: string; ascent?: number; descent?: number; vertical?: boolean }
  >;

  const raws: RawPdfTextRun[] = [];
  const vpW = Math.max(1, viewport.width);
  const vpH = Math.max(1, viewport.height);

  for (const raw of content.items) {
    if (!('str' in raw)) continue;
    const text = raw.str;
    if (!text || !text.trim()) continue;

    // Transform PDF text matrix into top-down visual viewport coordinates
    const tx = pdfjsLib.Util.transform(viewport.transform, raw.transform);
    const scaleX = Math.hypot(tx[0], tx[1]);
    const scaleY = Math.hypot(tx[2], tx[3]);
    const fontSizePt = Math.max(4, Math.min(144, scaleY || scaleX || raw.height || 12));

    // Clockwise text angle in visual top-down coordinates
    const rotationDeg = (Math.atan2(tx[1], tx[0]) * 180) / Math.PI;

    const style = raw.fontName ? styles[raw.fontName] : undefined;
    const ascentRatio =
      style && typeof style.ascent === 'number' && style.ascent > 0.3 && style.ascent < 1.2
        ? style.ascent
        : 0.78;
    const descentRatio =
      style && typeof style.descent === 'number' && style.descent < 0 && style.descent > -0.5
        ? Math.abs(style.descent)
        : 0.22;

    const fontMeta = classifyPdfFont(raw.fontName || '', style?.fontFamily || '');

    // Compute exact bounding width along the text baseline
    const widthPt =
      typeof raw.width === 'number' && raw.width > 0
        ? raw.width
        : text.length * fontSizePt * 0.5;

    const baselineXPt = tx[4];
    const baselineYPt = tx[5];

    const isRotated = Math.abs(rotationDeg) > 1.5;
    let xPt: number;
    let yPt: number;
    let wPt: number;
    let hPt: number;

    if (!isRotated) {
      xPt = baselineXPt;
      yPt = baselineYPt - fontSizePt * ascentRatio;
      wPt = widthPt;
      hPt = fontSizePt * (ascentRatio + descentRatio);
    } else {
      // Compute tight axis-aligned bounding box of rotated glyph quad
      const rad = (rotationDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const asc = fontSizePt * ascentRatio;
      const desc = fontSizePt * descentRatio;
      const corners = [
        { x: baselineXPt + asc * sin, y: baselineYPt - asc * cos },
        { x: baselineXPt - desc * sin, y: baselineYPt + desc * cos },
        { x: baselineXPt + widthPt * cos + asc * sin, y: baselineYPt + widthPt * sin - asc * cos },
        { x: baselineXPt + widthPt * cos - desc * sin, y: baselineYPt + widthPt * sin + desc * cos },
      ];
      const xs = corners.map((c) => c.x);
      const ys = corners.map((c) => c.y);
      xPt = Math.min(...xs);
      yPt = Math.min(...ys);
      wPt = Math.max(...xs) - xPt;
      hPt = Math.max(...ys) - yPt;
    }

    // Ignore elements completely outside the visible page bounds
    if (xPt + wPt < 0 || xPt > vpW || yPt + hPt < 0 || yPt > vpH) continue;

    raws.push({
      str: text,
      x: xPt / vpW,
      baselineY: baselineYPt / vpH,
      y: yPt / vpH,
      w: Math.max(0.002, wPt / vpW),
      h: Math.max(0.004, hPt / vpH),
      fontSizePt,
      ascentRatio,
      descentRatio,
      rotationDeg,
      fontFamily: fontMeta.family,
      fontWeight: fontMeta.weight,
      fontStyle: fontMeta.style,
      fontName: raw.fontName,
    });
  }

  return groupRawRunsIntoBlocks(raws, vpW, vpH);
}

/**
 * Detects real embedded raster images on a PDF page by walking PDF.js operator lists
 * and tracking the 2D graphics state CTM matrix stack (save / restore / transform).
 * Enables selecting, cropping, replacing, rotating, flipping, or erasing existing PDF images.
 */
export async function extractPdfImageBlocks(
  pdf: LoadedPdfDoc,
  pageNumber1Based: number,
  extraRotation = 0
): Promise<ExtractedPdfImageBlock[]> {
  const page = await pdf.getPage(pageNumber1Based);
  const baseRotation = page.rotate || 0;
  const totalRotation = normalizeRotation(baseRotation + extraRotation);
  const viewport = page.getViewport({ scale: 1, rotation: totalRotation });
  const opList = await page.getOperatorList();
  const vpW = Math.max(1, viewport.width);
  const vpH = Math.max(1, viewport.height);
  const vpTransform = viewport.transform as unknown as PdfMatrix2D;

  const OPS = pdfjsLib.OPS;
  const stack: PdfMatrix2D[] = [];
  let ctm: PdfMatrix2D = [1, 0, 0, 1, 0, 0];
  const found: ExtractedPdfImageBlock[] = [];

  for (let i = 0; i < opList.fnArray.length; i++) {
    const fn = opList.fnArray[i];
    const args = opList.argsArray[i];

    if (fn === OPS.save) {
      stack.push([...ctm] as PdfMatrix2D);
    } else if (fn === OPS.restore) {
      ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    } else if (fn === OPS.transform && Array.isArray(args) && args.length >= 6) {
      const m: PdfMatrix2D = [args[0], args[1], args[2], args[3], args[4], args[5]];
      ctm = multiplyPdfMatrices(ctm, m);
    } else if (
      fn === OPS.paintImageXObject ||
      fn === OPS.paintInlineImageXObject ||
      fn === OPS.paintImageMaskXObject ||
      fn === OPS.paintImageXObjectRepeat
    ) {
      const rect = computeEmbeddedImageRect(ctm, vpTransform, vpW, vpH, i);
      if (rect) found.push(rect);
    }
  }

  return dedupeImageBlocks(found);
}

type FontMap = Record<
  'helvetica' | 'times' | 'courier',
  {
    normal: Awaited<ReturnType<PDFDocument['embedFont']>>;
    bold: Awaited<ReturnType<PDFDocument['embedFont']>>;
    italic: Awaited<ReturnType<PDFDocument['embedFont']>>;
    boldItalic: Awaited<ReturnType<PDFDocument['embedFont']>>;
  }
>;

async function embedStandardFontMap(pdfDoc: PDFDocument): Promise<FontMap> {
  const [
    h,
    hB,
    hI,
    hBI,
    t,
    tB,
    tI,
    tBI,
    c,
    cB,
    cI,
    cBI,
  ] = await Promise.all([
    pdfDoc.embedFont(StandardFonts.Helvetica),
    pdfDoc.embedFont(StandardFonts.HelveticaBold),
    pdfDoc.embedFont(StandardFonts.HelveticaOblique),
    pdfDoc.embedFont(StandardFonts.HelveticaBoldOblique),
    pdfDoc.embedFont(StandardFonts.TimesRoman),
    pdfDoc.embedFont(StandardFonts.TimesRomanBold),
    pdfDoc.embedFont(StandardFonts.TimesRomanItalic),
    pdfDoc.embedFont(StandardFonts.TimesRomanBoldItalic),
    pdfDoc.embedFont(StandardFonts.Courier),
    pdfDoc.embedFont(StandardFonts.CourierBold),
    pdfDoc.embedFont(StandardFonts.CourierOblique),
    pdfDoc.embedFont(StandardFonts.CourierBoldOblique),
  ]);
  return {
    helvetica: { normal: h, bold: hB, italic: hI, boldItalic: hBI },
    times: { normal: t, bold: tB, italic: tI, boldItalic: tBI },
    courier: { normal: c, bold: cB, italic: cI, boldItalic: cBI },
  };
}

function pickEmbeddedFont(fontMap: FontMap, ann: PdfAnnotation) {
  const fam = ann.fontFamily || 'helvetica';
  const group = fontMap[fam] || fontMap.helvetica;
  if (ann.fontWeight === 'bold' && ann.fontStyle === 'italic') return group.boldItalic;
  if (ann.fontWeight === 'bold') return group.bold;
  if (ann.fontStyle === 'italic') return group.italic;
  return group.normal;
}

function cssFontStack(ann: PdfAnnotation): string {
  const base =
    ann.fontFamily === 'times'
      ? '"Times New Roman", Times, Georgia, serif'
      : ann.fontFamily === 'courier'
        ? '"JetBrains Mono", "Courier New", Courier, monospace'
        : '"DM Sans", "Helvetica Neue", Helvetica, Arial, sans-serif';
  return `${base}, ${DEVANAGARI_FONT_FAMILY}, "Nirmala UI", "Mangal", "Kohinoor Devanagari", sans-serif`;
}

/**
 * Renders non-WinAnsi Unicode text (e.g., Nepali Devanagari, Hindi, symbols)
 * onto a high-DPI transparent canvas PNG via the shared HarfBuzz-shaped renderer
 * so pdf-lib exports matras and conjuncts cleanly with zero crashes.
 */
async function rasterizeUnicodeTextToPng(
  text: string,
  fontSizePt: number,
  maxWidthPt: number,
  ann: PdfAnnotation
): Promise<{
  pngBytes: Uint8Array;
  widthPt: number;
  heightPt: number;
  padPt: number;
  firstBaselineFromTopPt: number;
}> {
  const resolved = resolveRunsWithDefaults(ann.runs, text, {
    bold: ann.fontWeight === 'bold',
    italic: ann.fontStyle === 'italic',
    color: ann.color || '#111827',
    fontSize: fontSizePt,
  });
  const raster = await renderShapedRichTextBlockToPng({
    runs: resolved,
    baseFontSizePt: fontSizePt,
    boxWidthPt: maxWidthPt,
    lineHeight: ann.lineHeight || 1.2,
    fontFamily: cssFontStack(ann),
    baseBold: ann.fontWeight === 'bold',
    baseItalic: ann.fontStyle === 'italic',
    textAlign: 'left',
    baseColor: ann.color || '#111827',
    opacity: ann.opacity ?? 1,
    scale: 3,
    padPt: fontSizePt * 0.25,
  });
  return {
    pngBytes: raster.pngBytes,
    widthPt: raster.widthPt,
    heightPt: raster.heightPt,
    padPt: raster.padPt,
    firstBaselineFromTopPt: raster.firstBaselineFromTopPt,
  };
}

async function embedAnyImage(pdfDoc: PDFDocument, dataUrl: string) {
  const bytes = await dataUrlToUint8Array(dataUrl);
  if (dataUrl.startsWith('data:image/png')) {
    return pdfDoc.embedPng(bytes);
  }
  try {
    return await pdfDoc.embedJpg(bytes);
  } catch {
    return pdfDoc.embedPng(bytes);
  }
}

async function drawAnnotationOnPdfPage(
  outDoc: PDFDocument,
  page: ReturnType<PDFDocument['getPage']>,
  ann: PdfAnnotation,
  fontMap: FontMap,
  embeddedImages: Map<string, Awaited<ReturnType<PDFDocument['embedPng']>>>,
  box: VisualPageBox
) {
  const c = hexToRgbNormalized(ann.color || '#1D4ED8');
  const color = rgb(c.r, c.g, c.b);
  // Stroke width defined in CSS-like reference space (600px width) scaled to visual PDF width
  const strokeWidth = Math.max(0.75, ((ann.strokeWidth ?? 2) / 600) * box.visualWidth);
  // Compensate rotation so annotations drawn in visual top-down space appear upright on rotated pages
  const pageRotDeg = box.rotation;
  const userRotDeg = ann.rotation || 0;
  const pdfRotateAngle = (pageRotDeg + userRotDeg) % 360;

  if (ann.type === 'text') {
    const hasCover =
      Boolean(ann.fillColor && ann.fillColor !== 'transparent') &&
      Boolean(ann.coverRect || ann.isReplacement);

    // 1. Draw the exact, tight, neighbor-clipped coverRect ONLY where original PDF text sits.
    //    NEVER bloat it with extra padding or tie it to an expanded textarea!
    if (hasCover) {
      const bg = hexToRgbNormalized(ann.fillColor!);
      const mask = ann.coverRect ?? { x: ann.x, y: ann.y, w: ann.w, h: ann.h };
      const pdfMask = normalizedRectToPdfRect(mask, box);
      page.drawRectangle({
        x: Math.max(box.x, pdfMask.x),
        y: Math.max(box.y, pdfMask.y),
        width: Math.max(1, pdfMask.width),
        height: Math.max(1, pdfMask.height),
        color: rgb(bg.r, bg.g, bg.b),
        borderWidth: 0,
      });
    }

    const content = getPlainTextFromRuns(ann.runs, ann.text ?? '');
    if (!content.trim()) return;

    const fontSizePt = resolveAnnotationFontSizePt(ann, box.visualWidth);
    const lineHeightFactor = ann.lineHeight || 1.2;
    const maxWidthPt = Math.max(
      fontSizePt * 2,
      Math.min(box.visualWidth * (1 - ann.x), ann.w * box.visualWidth)
    );

    const resolvedRuns = resolveRunsWithDefaults(ann.runs, content, {
      bold: ann.fontWeight === 'bold',
      italic: ann.fontStyle === 'italic',
      color: ann.color || '#111827',
      fontSize: fontSizePt,
    });

    // Anchor baseline accurately: if baselineY was captured from original PDF text, use it directly!
    const topLeftVisualY =
      typeof ann.baselineY === 'number' && Math.abs(ann.y - (ann.coverRect?.y ?? ann.y)) < 0.008
        ? ann.baselineY
        : ann.y + (fontSizePt * 0.82) / Math.max(1, box.visualHeight);

    if (!isWinAnsiEncodable(content)) {
      // Crisp high-DPI raster fallback for Nepali Devanagari & non-WinAnsi Unicode
      const raster = await rasterizeUnicodeTextToPng(content, fontSizePt, maxWidthPt, ann);
      const pngImg = await outDoc.embedPng(raster.pngBytes);
      const padPt = raster.padPt;
      const drawTopOffset = raster.firstBaselineFromTopPt;
      const imgOrigin = normalizedToPdfPoint(
        ann.x - padPt / Math.max(1, box.visualWidth),
        topLeftVisualY - drawTopOffset / Math.max(1, box.visualHeight) + raster.heightPt / Math.max(1, box.visualHeight),
        box
      );
      page.drawImage(pngImg, {
        x: imgOrigin.x,
        y: imgOrigin.y,
        width: raster.widthPt,
        height: raster.heightPt,
        rotate: pdfRotateAngle ? degrees(pdfRotateAngle) : undefined,
        opacity: ann.opacity ?? 1,
      });
      return;
    }

    const fam = ann.fontFamily || 'helvetica';
    const fontGroup = fontMap[fam] || fontMap.helvetica;
    const pickRunFont = (bold?: boolean, italic?: boolean) =>
      bold && italic
        ? fontGroup.boldItalic
        : bold
          ? fontGroup.bold
          : italic
            ? fontGroup.italic
            : fontGroup.normal;

    const wrappedLines = wrapRichLines(
      resolvedRuns,
      maxWidthPt,
      (txt, run) => {
        const f = pickRunFont(run.bold, run.italic);
        return f.widthOfTextAtSize(txt, run.fontSize || fontSizePt);
      },
      fontSizePt
    );

    let cursorVisualY = topLeftVisualY;
    wrappedLines.forEach((line, idx) => {
      const maxFs = line.maxFontSize || fontSizePt;
      if (idx > 0) {
        cursorVisualY += (maxFs * lineHeightFactor) / Math.max(1, box.visualHeight);
      }
      let runNormX = ann.x;
      for (const run of line.runs) {
        if (!run.text) continue;
        const rFont = pickRunFont(run.bold, run.italic);
        const rSize = run.fontSize || fontSizePt;
        const rc = hexToRgbNormalized(run.color || ann.color || '#111827');
        const runAnchor = normalizedToPdfPoint(runNormX, cursorVisualY, box);
        page.drawText(run.text, {
          x: runAnchor.x,
          y: runAnchor.y,
          size: rSize,
          font: rFont,
          color: rgb(rc.r, rc.g, rc.b),
          opacity: ann.opacity ?? 1,
          rotate: pdfRotateAngle ? degrees(pdfRotateAngle) : undefined,
        });
        runNormX += run.width / Math.max(1, box.visualWidth);
      }
    });
    return;
  }

  if (ann.type === 'highlight') {
    const pdfRect = normalizedRectToPdfRect(ann, box);
    page.drawRectangle({
      x: pdfRect.x,
      y: pdfRect.y,
      width: Math.max(2, pdfRect.width),
      height: Math.max(2, pdfRect.height),
      color,
      opacity: ann.opacity ?? 0.32,
      borderWidth: 0,
    });
    return;
  }

  if (ann.type === 'underline') {
    const start = normalizedToPdfPoint(ann.x, ann.y + ann.h, box);
    const end = normalizedToPdfPoint(ann.x + ann.w, ann.y + ann.h, box);
    page.drawLine({
      start,
      end,
      thickness: Math.max(1, strokeWidth),
      color,
      opacity: ann.opacity ?? 0.95,
      lineCap: LineCapStyle.Round,
    });
    return;
  }

  if (ann.type === 'rect') {
    const pdfRect = normalizedRectToPdfRect(ann, box);
    const fill =
      ann.fillColor && ann.fillColor !== 'transparent'
        ? hexToRgbNormalized(ann.fillColor)
        : null;
    page.drawRectangle({
      x: pdfRect.x,
      y: pdfRect.y,
      width: Math.max(1, pdfRect.width),
      height: Math.max(1, pdfRect.height),
      borderColor: color,
      borderWidth: strokeWidth,
      color: fill ? rgb(fill.r, fill.g, fill.b) : undefined,
      opacity: fill ? 0.2 : undefined,
      borderOpacity: ann.opacity ?? 1,
    });
    return;
  }

  if (ann.type === 'ellipse') {
    const center = normalizedToPdfPoint(ann.x + ann.w / 2, ann.y + ann.h / 2, box);
    const pdfRect = normalizedRectToPdfRect(ann, box);
    const fill =
      ann.fillColor && ann.fillColor !== 'transparent'
        ? hexToRgbNormalized(ann.fillColor)
        : null;
    page.drawEllipse({
      x: center.x,
      y: center.y,
      xScale: Math.max(1, pdfRect.width / 2),
      yScale: Math.max(1, pdfRect.height / 2),
      borderColor: color,
      borderWidth: strokeWidth,
      color: fill ? rgb(fill.r, fill.g, fill.b) : undefined,
      opacity: fill ? 0.2 : undefined,
      borderOpacity: ann.opacity ?? 1,
    });
    return;
  }

  if (ann.type === 'arrow') {
    const start = normalizedToPdfPoint(ann.x, ann.y, box);
    const end = normalizedToPdfPoint(ann.x + ann.w, ann.y + ann.h, box);
    page.drawLine({
      start,
      end,
      thickness: strokeWidth,
      color,
      lineCap: LineCapStyle.Round,
      opacity: ann.opacity ?? 1,
    });
    const angle = Math.atan2(end.y - start.y, end.x - start.x);
    const headLen = Math.max(8, strokeWidth * 4.2);
    page.drawLine({
      start: end,
      end: {
        x: end.x - headLen * Math.cos(angle - Math.PI / 6),
        y: end.y - headLen * Math.sin(angle - Math.PI / 6),
      },
      thickness: strokeWidth,
      color,
      lineCap: LineCapStyle.Round,
      opacity: ann.opacity ?? 1,
    });
    page.drawLine({
      start: end,
      end: {
        x: end.x - headLen * Math.cos(angle + Math.PI / 6),
        y: end.y - headLen * Math.sin(angle + Math.PI / 6),
      },
      thickness: strokeWidth,
      color,
      lineCap: LineCapStyle.Round,
      opacity: ann.opacity ?? 1,
    });
    return;
  }

  if (ann.type === 'draw' && ann.points && ann.points.length > 1) {
    for (let i = 1; i < ann.points.length; i++) {
      const a = normalizedToPdfPoint(ann.points[i - 1].x, ann.points[i - 1].y, box);
      const b = normalizedToPdfPoint(ann.points[i].x, ann.points[i].y, box);
      page.drawLine({
        start: a,
        end: b,
        thickness: strokeWidth,
        color,
        opacity: ann.opacity ?? 1,
        lineCap: LineCapStyle.Round,
      });
    }
    return;
  }

  if (ann.type === 'image' || ann.type === 'signature') {
    // Draw exact coverRect behind replaced/erased embedded PDF images so originals never bleed through
    if (ann.coverRect && ann.fillColor && ann.fillColor !== 'transparent') {
      const bg = hexToRgbNormalized(ann.fillColor);
      const pdfMask = normalizedRectToPdfRect(ann.coverRect, box);
      page.drawRectangle({
        x: Math.max(box.x, pdfMask.x),
        y: Math.max(box.y, pdfMask.y),
        width: Math.max(1, pdfMask.width),
        height: Math.max(1, pdfMask.height),
        color: rgb(bg.r, bg.g, bg.b),
        borderWidth: 0,
      });
    }
    if (!ann.imageDataUrl) return;
    const img = embeddedImages.get(ann.id);
    if (img) {
      const pdfRect = normalizedRectToPdfRect(ann, box);
      const drawW = Math.max(1, pdfRect.width);
      const drawH = Math.max(1, pdfRect.height);
      const rot = computeRotatedPdfImageOrigin(pdfRect.x, pdfRect.y, drawW, drawH, userRotDeg);
      page.drawImage(img, {
        x: rot.x,
        y: rot.y,
        width: drawW,
        height: drawH,
        rotate: rot.pdfRotateDeg ? degrees(rot.pdfRotateDeg) : undefined,
        opacity: ann.opacity ?? 1,
      });
    }
  }
}

export async function exportEditedPdf(
  originalBlobKey: string | undefined,
  state: PdfDocState,
  options?: { selectedPageIndices?: number[]; compress?: boolean }
): Promise<Uint8Array> {
  const outDoc = await PDFDocument.create();
  const fontMap = await embedStandardFontMap(outDoc);

  // Cache loaded source PDFDocuments
  const sourceDocs = new Map<string, PDFDocument>();
  if (originalBlobKey) {
    const origBlob = await loadBlob(originalBlobKey);
    if (origBlob) {
      const bytes = new Uint8Array(await origBlob.arrayBuffer());
      sourceDocs.set('original', await PDFDocument.load(bytes, { ignoreEncryption: true }));
    }
  }
  for (const extraKey of state.extraBlobIds || []) {
    const blob = await loadBlob(extraKey);
    if (blob) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      sourceDocs.set(extraKey, await PDFDocument.load(bytes, { ignoreEncryption: true }));
    }
  }

  // Pre-embed all images & signatures (baking non-destructive crop, flip, and adjustments cleanly)
  const embeddedImages = new Map<string, Awaited<ReturnType<PDFDocument['embedPng']>>>();
  for (const ann of state.annotations) {
    if ((ann.type === 'image' || ann.type === 'signature') && ann.imageDataUrl) {
      try {
        let finalUrl = ann.imageDataUrl;
        if (hasActiveImageEdits(ann)) {
          const baked = await bakeImageEditsToDataUrl(ann.imageDataUrl, {
            imageCrop: ann.imageCrop,
            flipX: ann.flipX,
            flipY: ann.flipY,
            imageFilters: ann.imageFilters,
            preserveAlpha: ann.type === 'signature' || ann.imageDataUrl.startsWith('data:image/png'),
          });
          finalUrl = baked.dataUrl;
        }
        embeddedImages.set(ann.id, await embedAnyImage(outDoc, finalUrl));
      } catch {
        // Skip invalid image safely
      }
    }
  }

  const indices = options?.selectedPageIndices
    ? options.selectedPageIndices
    : state.pages.map((_, idx) => idx);

  for (const logicalIdx of indices) {
    const meta: PdfPageMeta | undefined = state.pages[logicalIdx];
    if (!meta) continue;

    let page: ReturnType<PDFDocument['getPage']>;
    if (meta.sourceDocKey === 'blank') {
      page = outDoc.addPage([meta.width || 595.28, meta.height || 841.89]);
    } else {
      const src = sourceDocs.get(meta.sourceDocKey);
      if (!src || meta.sourcePageIndex < 0 || meta.sourcePageIndex >= src.getPageCount()) {
        page = outDoc.addPage([meta.width || 595.28, meta.height || 841.89]);
      } else {
        const [copied] = await outDoc.copyPages(src, [meta.sourcePageIndex]);
        page = outDoc.addPage(copied);
      }
    }

    const baseRot = page.getRotation().angle;
    const totalRot = normalizeRotation(baseRot + (meta.rotation || 0));
    if (meta.rotation) {
      page.setRotation(degrees(totalRot));
    }

    if (meta.crop) {
      const mb = page.getMediaBox();
      const l = meta.crop.left * mb.width;
      const r = meta.crop.right * mb.width;
      const t = meta.crop.top * mb.height;
      const b = meta.crop.bottom * mb.height;
      page.setCropBox(
        mb.x + l,
        mb.y + b,
        Math.max(40, mb.width - l - r),
        Math.max(40, mb.height - t - b)
      );
    }

    const pageAnns = state.annotations.filter((a) => a.pageIndex === logicalIdx);
    if (pageAnns.length === 0) continue; // Untouched page remains 100% intact!

    // Compute exact visual coordinate space using active CropBox (falls back to MediaBox)
    const activeBox = page.getCropBox() || page.getMediaBox();
    const visualBox = computeVisualPageBox(activeBox, totalRot);

    for (const ann of pageAnns) {
      await drawAnnotationOnPdfPage(outDoc, page, ann, fontMap, embeddedImages, visualBox);
    }
  }

  if (options?.compress) {
    return outDoc.save({ useObjectStreams: true, addDefaultPage: false });
  }
  return outDoc.save({ useObjectStreams: false });
}

export async function buildPdfFromImages(state: ImagePdfState): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  const ptPerMm = 72 / 25.4;
  const marginPt = state.marginMm * ptPerMm;
  const perPage = state.perPage;

  for (let i = 0; i < state.items.length; i += perPage) {
    const chunk = state.items.slice(i, i + perPage);
    if (chunk.length === 0) continue;

    let pageW = 595.28; // A4
    let pageH = 841.89;
    if (state.pageSize === 'Letter') {
      pageW = 612;
      pageH = 792;
    }

    const processed = await Promise.all(
      chunk.map((item) =>
        renderCroppedRotatedImage(item.dataUrl, item.rotation, item.cropAspect, state.quality, 1600)
      )
    );

    if (state.pageSize === 'Fit' && perPage === 1) {
      const p0 = processed[0];
      pageW = p0.width + marginPt * 2;
      pageH = p0.height + marginPt * 2;
    }

    const page = pdfDoc.addPage([pageW, pageH]);
    const availW = Math.max(40, pageW - marginPt * 2);
    const availH = Math.max(40, pageH - marginPt * 2);

    const cols = perPage === 4 ? 2 : 1;
    const rows = perPage === 1 ? 1 : 2;
    const gap = perPage > 1 ? 12 : 0;
    const cellW = (availW - gap * (cols - 1)) / cols;
    const cellH = (availH - gap * (rows - 1)) / rows;

    for (let j = 0; j < processed.length; j++) {
      const imgData = processed[j];
      const item = chunk[j];
      const col = j % cols;
      const row = Math.floor(j / cols);
      const cellX = marginPt + col * (cellW + gap);
      const cellY = pageH - marginPt - (row + 1) * cellH - row * gap;

      const bytes = await dataUrlToUint8Array(imgData.dataUrl);
      const embedded = await pdfDoc.embedJpg(bytes);

      const scaleFactor = Math.max(0.25, Math.min(1, item.scale || 1));
      const boxW = cellW * scaleFactor;
      const boxH = cellH * scaleFactor;
      const imgRatio = imgData.width / imgData.height;
      const boxRatio = boxW / boxH;

      let drawW = boxW;
      let drawH = boxH;
      if (item.fitMode === 'contain') {
        if (imgRatio > boxRatio) {
          drawW = boxW;
          drawH = boxW / imgRatio;
        } else {
          drawH = boxH;
          drawW = boxH * imgRatio;
        }
      }

      const drawX = cellX + (cellW - drawW) / 2;
      const drawY = cellY + (cellH - drawH) / 2;
      page.drawImage(embedded, {
        x: drawX,
        y: drawY,
        width: drawW,
        height: drawH,
      });
    }
  }

  return pdfDoc.save({ useObjectStreams: true });
}
