import type { LoadedPdfDoc } from './pdfEngine';

export interface OcrLanguageOption {
  code: string;
  label: string;
}

export const OCR_LANGUAGES: OcrLanguageOption[] = [
  { code: 'eng', label: 'English' },
  { code: 'nep', label: 'Nepali (नेपाली)' },
  { code: 'hin', label: 'Hindi (हिन्दी)' },
  { code: 'spa', label: 'Spanish' },
  { code: 'fra', label: 'French' },
  { code: 'deu', label: 'German' },
];

export interface OcrProgressUpdate {
  status: string;
  progress: number; // 0..1
}

export interface OcrPageResult {
  text: string;
  confidence: number; // 0..100
  wordCount: number;
}

export interface OcrSession {
  recognizeCanvas: (
    canvas: HTMLCanvasElement,
    onProgress?: (update: OcrProgressUpdate) => void
  ) => Promise<OcrPageResult>;
  terminate: () => Promise<void>;
}

/**
 * Renders a PDF page into an offscreen high-resolution canvas tailored for OCR accuracy.
 * Applies optional grayscale + mild contrast stretch to sharpen faint scans.
 */
export async function renderPageForOcr(
  pdfDoc: LoadedPdfDoc,
  sourcePageIndex0Based: number,
  extraRotation = 0,
  enhanceContrast = true
): Promise<HTMLCanvasElement> {
  const page = await pdfDoc.getPage(sourcePageIndex0Based + 1);
  const baseRotation = page.rotate || 0;
  const rotation = (baseRotation + extraRotation) % 360;
  const baseVp = page.getViewport({ scale: 1, rotation });

  // Target ~1600px wide for crisp glyph recognition without exhausting mobile RAM
  const targetWidth = 1600;
  const scale = Math.max(1.25, Math.min(2.6, targetWidth / Math.max(1, baseVp.width)));
  const viewport = page.getViewport({ scale, rotation });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const ctx = canvas.getContext('2d', { willReadFrequently: enhanceContrast });
  if (!ctx) throw new Error('Canvas 2D context unavailable for OCR.');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport, canvas }).promise;

  if (enhanceContrast) {
    try {
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const data = imgData.data;
      const contrast = 1.28;
      for (let i = 0; i < data.length; i += 4) {
        const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        const stretched = Math.max(0, Math.min(255, (lum - 128) * contrast + 132));
        data[i] = stretched;
        data[i + 1] = stretched;
        data[i + 2] = stretched;
      }
      ctx.putImageData(imgData, 0, 0);
    } catch {
      // Leave original pixels if getImageData fails on low-memory devices
    }
  }

  return canvas;
}

/**
 * Opens a reusable Tesseract.js worker session so multi-page PDF OCR downloads
 * language data and initializes WASM only once per batch.
 */
export async function createOcrSession(
  language = 'eng',
  onStatus?: (update: OcrProgressUpdate) => void
): Promise<OcrSession> {
  let progressCallback: ((update: OcrProgressUpdate) => void) | undefined = onStatus;
  const { createWorker } = await import('tesseract.js');

  const worker = await createWorker(language, 1, {
    logger: (m) => {
      if (progressCallback && m.status) {
        progressCallback({
          status: m.status,
          progress: typeof m.progress === 'number' ? m.progress : 0,
        });
      }
    },
  });

  return {
    async recognizeCanvas(canvas, onProgress) {
      progressCallback = onProgress || onStatus;
      const result = await worker.recognize(canvas);
      const text = (result.data.text || '').replace(/\r\n/g, '\n').trim();
      const confidence = Math.round(result.data.confidence || 0);
      const wordCount = text ? text.split(/\s+/).filter(Boolean).length : 0;
      return { text, confidence, wordCount };
    },
    async terminate() {
      await worker.terminate();
    },
  };
}

/**
 * Extracts a short single-line excerpt surrounding the first match of query inside text.
 */
export function findOcrSnippet(text: string, query: string, radius = 44): string | null {
  const cleanQuery = query.trim();
  if (!cleanQuery || !text) return null;
  const normalized = text.replace(/\s+/g, ' ').trim();
  const idx = normalized.toLowerCase().indexOf(cleanQuery.toLowerCase());
  if (idx === -1) return null;

  const start = Math.max(0, idx - radius);
  const end = Math.min(normalized.length, idx + cleanQuery.length + radius);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < normalized.length ? '…' : '';
  return `${prefix}${normalized.slice(start, end)}${suffix}`;
}

export function countOccurrences(text: string, query: string): number {
  const cleanQuery = query.trim().toLowerCase();
  if (!cleanQuery || !text) return 0;
  const hay = text.toLowerCase();
  let count = 0;
  let pos = 0;
  while ((pos = hay.indexOf(cleanQuery, pos)) !== -1) {
    count += 1;
    pos += cleanQuery.length;
  }
  return count;
}
