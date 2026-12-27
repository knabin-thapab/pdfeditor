import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument, rgb, degrees, StandardFonts } from 'pdf-lib';
import type { ImagePdfState, PdfAnnotation, PdfDocState, PdfPageMeta } from '../types';
import { loadBlob } from './db';
import { dataUrlToUint8Array, hexToRgbNormalized, renderCroppedRotatedImage } from './utils';

// Always use locally hosted worker copied to /public so PDF rendering works 100% offline
pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

export type LoadedPdfDoc = pdfjsLib.PDFDocumentProxy;

export async function openPdfFromBlob(blob: Blob): Promise<LoadedPdfDoc> {
  const data = new Uint8Array(await blob.arrayBuffer());
  const task = pdfjsLib.getDocument({
    data,
    useSystemFonts: true,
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

export async function generatePdfThumbnail(blob: Blob, maxWidth = 360): Promise<{
  thumbnailDataUrl: string;
  pageCount: number;
  pageSizes: Array<{ width: number; height: number }>;
}> {
  const pdf = await openPdfFromBlob(blob);
  const pageCount = pdf.numPages;
  const pageSizes: Array<{ width: number; height: number }> = [];
  let thumbnailDataUrl = '';

  for (let i = 1; i <= pageCount; i++) {
    const page = await pdf.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    pageSizes.push({ width: vp.width, height: vp.height });
    if (i === 1) {
      const scale = Math.min(1, maxWidth / vp.width);
      const thumbVp = page.getViewport({ scale });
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

export async function renderPdfPageToCanvas(
  pdf: LoadedPdfDoc,
  pageNumber1Based: number,
  canvas: HTMLCanvasElement,
  scale: number,
  extraRotation = 0
): Promise<{ width: number; height: number }> {
  const page = await pdf.getPage(pageNumber1Based);
  const baseRotation = page.rotate || 0;
  const viewport = page.getViewport({ scale, rotation: (baseRotation + extraRotation) % 360 });
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  canvas.style.width = `${Math.floor(viewport.width)}px`;
  canvas.style.height = `${Math.floor(viewport.height)}px`;

  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, viewport.width, viewport.height);

  await page.render({ canvasContext: ctx, viewport, canvas }).promise;
  return { width: viewport.width, height: viewport.height };
}

export interface ExtractedPdfTextBlock {
  id: string;
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
  fontSize: number;
}

/**
 * Extracts real embedded PDF text items grouped cleanly into editable lines
 * using PDF.js coordinates normalized to [0..1] top-down page space.
 */
export async function extractPdfTextBlocks(
  pdf: LoadedPdfDoc,
  pageNumber1Based: number,
  extraRotation = 0
): Promise<ExtractedPdfTextBlock[]> {
  const page = await pdf.getPage(pageNumber1Based);
  const baseRotation = page.rotate || 0;
  const viewport = page.getViewport({ scale: 1, rotation: (baseRotation + extraRotation) % 360 });
  const content = await page.getTextContent();

  interface RawItem {
    str: string;
    x: number;
    y: number;
    w: number;
    h: number;
  }
  const raws: RawItem[] = [];

  for (const raw of content.items) {
    if (!('str' in raw)) continue;
    const text = raw.str;
    if (!text || !text.trim()) continue;
    const tx = pdfjsLib.Util.transform(viewport.transform, raw.transform);
    const fontH = Math.max(6, Math.hypot(tx[2], tx[3]) || Math.abs(tx[0]) || 12);
    const x = tx[4] / viewport.width;
    const baselineY = tx[5] / viewport.height;
    const h = (fontH * 1.18) / viewport.height;
    const y = Math.max(0, baselineY - (fontH * 0.96) / viewport.height);
    const w = Math.max(0.02, (raw.width || text.length * fontH * 0.5) / viewport.width);
    raws.push({ str: text, x, y, w, h });
  }

  // Sort top-to-bottom then left-to-right and merge segments on the same line
  raws.sort((a, b) => (Math.abs(a.y - b.y) < 0.012 ? a.x - b.x : a.y - b.y));

  const lines: ExtractedPdfTextBlock[] = [];
  for (const item of raws) {
    const prev = lines[lines.length - 1];
    const sameLine =
      prev &&
      Math.abs(prev.y - item.y) < Math.max(0.012, prev.h * 0.6) &&
      item.x - (prev.x + prev.w) < 0.045;

    if (sameLine && prev) {
      const gap = item.x - (prev.x + prev.w);
      prev.str += (gap > 0.004 && !prev.str.endsWith(' ') && !item.str.startsWith(' ') ? ' ' : '') + item.str;
      const right = Math.max(prev.x + prev.w, item.x + item.w);
      const bottom = Math.max(prev.y + prev.h, item.y + item.h);
      prev.w = Math.min(1 - prev.x, right - prev.x);
      prev.h = Math.min(1 - prev.y, bottom - prev.y);
    } else {
      const approxFontPx = Math.max(10, Math.min(48, Math.round(item.h * 600 * (viewport.height / viewport.width) * 0.72)));
      lines.push({
        id: `tb_${lines.length}`,
        str: item.str.trim(),
        x: Math.max(0, Math.min(0.98, item.x)),
        y: Math.max(0, Math.min(0.98, item.y)),
        w: Math.max(0.03, Math.min(1 - Math.max(0, item.x), item.w)),
        h: Math.max(0.018, Math.min(1 - Math.max(0, item.y), item.h)),
        fontSize: approxFontPx,
      });
    }
  }

  return lines.filter((l) => l.str.length > 0);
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

function drawAnnotationOnPdfPage(
  page: ReturnType<PDFDocument['getPage']>,
  ann: PdfAnnotation,
  font: Awaited<ReturnType<PDFDocument['embedFont']>>,
  embeddedImages: Map<string, Awaited<ReturnType<PDFDocument['embedPng']>>>
) {
  const { width, height } = page.getSize();
  const px = ann.x * width;
  const pw = ann.w * width;
  const ph = ann.h * height;
  // Convert top-down screen normalized Y to bottom-up PDF coordinate Y
  const pyTop = height - ann.y * height;
  const pyBottom = pyTop - ph;
  const c = hexToRgbNormalized(ann.color || '#1D4ED8');
  const color = rgb(c.r, c.g, c.b);
  const strokeWidth = ann.strokeWidth ?? 2;

  if (ann.type === 'text' && ann.text) {
    // Draw solid cover mask behind text when replacing existing PDF text or using Cover BG
    if (ann.fillColor && ann.fillColor !== 'transparent') {
      const bg = hexToRgbNormalized(ann.fillColor);
      page.drawRectangle({
        x: Math.max(0, px - 2),
        y: Math.max(0, pyBottom - 2),
        width: pw + 4,
        height: ph + 4,
        color: rgb(bg.r, bg.g, bg.b),
        borderWidth: 0,
      });
    }
    const fontSize = ann.fontSize ? Math.max(8, (ann.fontSize / 600) * width) : 14;
    const lines = ann.text.split('\n');
    let cursorY = pyTop - fontSize * 0.92;
    for (const line of lines) {
      page.drawText(line, {
        x: px,
        y: cursorY,
        size: fontSize,
        font,
        color,
        maxWidth: Math.max(40, pw + 24),
        opacity: ann.opacity ?? 1,
      });
      cursorY -= fontSize * 1.25;
    }
    return;
  }

  if (ann.type === 'highlight') {
    page.drawRectangle({
      x: px,
      y: pyBottom,
      width: Math.max(4, pw),
      height: Math.max(6, ph),
      color,
      opacity: ann.opacity ?? 0.32,
      borderWidth: 0,
    });
    return;
  }

  if (ann.type === 'underline') {
    page.drawLine({
      start: { x: px, y: pyBottom + 1 },
      end: { x: px + pw, y: pyBottom + 1 },
      thickness: Math.max(1.5, strokeWidth),
      color,
      opacity: ann.opacity ?? 0.95,
    });
    return;
  }

  if (ann.type === 'rect') {
    const fill = ann.fillColor && ann.fillColor !== 'transparent' ? hexToRgbNormalized(ann.fillColor) : null;
    page.drawRectangle({
      x: px,
      y: pyBottom,
      width: pw,
      height: ph,
      borderColor: color,
      borderWidth: strokeWidth,
      color: fill ? rgb(fill.r, fill.g, fill.b) : undefined,
      opacity: fill ? 0.2 : undefined,
      borderOpacity: ann.opacity ?? 1,
    });
    return;
  }

  if (ann.type === 'ellipse') {
    const fill = ann.fillColor && ann.fillColor !== 'transparent' ? hexToRgbNormalized(ann.fillColor) : null;
    page.drawEllipse({
      x: px + pw / 2,
      y: pyBottom + ph / 2,
      xScale: Math.max(2, Math.abs(pw) / 2),
      yScale: Math.max(2, Math.abs(ph) / 2),
      borderColor: color,
      borderWidth: strokeWidth,
      color: fill ? rgb(fill.r, fill.g, fill.b) : undefined,
      opacity: fill ? 0.2 : undefined,
      borderOpacity: ann.opacity ?? 1,
    });
    return;
  }

  if (ann.type === 'arrow') {
    const sx = px;
    const sy = pyTop;
    const ex = px + pw;
    const ey = pyTop - ph;
    page.drawLine({
      start: { x: sx, y: sy },
      end: { x: ex, y: ey },
      thickness: strokeWidth,
      color,
    });
    const angle = Math.atan2(ey - sy, ex - sx);
    const headLen = Math.max(10, strokeWidth * 4.5);
    page.drawLine({
      start: { x: ex, y: ey },
      end: {
        x: ex - headLen * Math.cos(angle - Math.PI / 6),
        y: ey - headLen * Math.sin(angle - Math.PI / 6),
      },
      thickness: strokeWidth,
      color,
    });
    page.drawLine({
      start: { x: ex, y: ey },
      end: {
        x: ex - headLen * Math.cos(angle + Math.PI / 6),
        y: ey - headLen * Math.sin(angle + Math.PI / 6),
      },
      thickness: strokeWidth,
      color,
    });
    return;
  }

  if (ann.type === 'draw' && ann.points && ann.points.length > 1) {
    for (let i = 1; i < ann.points.length; i++) {
      const a = ann.points[i - 1];
      const b = ann.points[i];
      page.drawLine({
        start: { x: a.x * width, y: height - a.y * height },
        end: { x: b.x * width, y: height - b.y * height },
        thickness: strokeWidth,
        color,
        opacity: ann.opacity ?? 1,
      });
    }
    return;
  }

  if ((ann.type === 'image' || ann.type === 'signature') && ann.imageDataUrl) {
    const img = embeddedImages.get(ann.id);
    if (img) {
      page.drawImage(img, {
        x: px,
        y: pyBottom,
        width: pw,
        height: ph,
        rotate: ann.rotation ? degrees(-ann.rotation) : undefined,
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
  const font = await outDoc.embedFont(StandardFonts.Helvetica);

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

  // Pre-embed all images & signatures
  const embeddedImages = new Map<string, Awaited<ReturnType<PDFDocument['embedPng']>>>();
  for (const ann of state.annotations) {
    if ((ann.type === 'image' || ann.type === 'signature') && ann.imageDataUrl) {
      try {
        embeddedImages.set(ann.id, await embedAnyImage(outDoc, ann.imageDataUrl));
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
        page = outDoc.addPage([595.28, 841.89]);
      } else {
        const [copied] = await outDoc.copyPages(src, [meta.sourcePageIndex]);
        page = outDoc.addPage(copied);
      }
    }

    if (meta.rotation) {
      const existingRot = page.getRotation().angle;
      page.setRotation(degrees((existingRot + meta.rotation) % 360));
    }

    if (meta.crop) {
      const { x, y, width, height } = page.getMediaBox();
      const l = meta.crop.left * width;
      const r = meta.crop.right * width;
      const t = meta.crop.top * height;
      const b = meta.crop.bottom * height;
      page.setCropBox(
        x + l,
        y + b,
        Math.max(40, width - l - r),
        Math.max(40, height - t - b)
      );
    }

    const pageAnns = state.annotations.filter((a) => a.pageIndex === logicalIdx);
    for (const ann of pageAnns) {
      drawAnnotationOnPdfPage(page, ann, font, embeddedImages);
    }
  }

  if (options?.compress) {
    // Re-serialize with object streams enabled for smaller file size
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

    // Determine page dimensions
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
