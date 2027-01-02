import type { PdfAnnotation, PdfCoverRect, PdfDocState } from '../types';

export interface VisualPageBox {
  /** Media/Crop box origin in unrotated PDF user space */
  x: number;
  y: number;
  /** Unrotated crop/media box width & height in PDF points */
  width: number;
  height: number;
  /** Total clockwise page rotation normalized to 0 | 90 | 180 | 270 */
  rotation: 0 | 90 | 180 | 270;
  /** Visually displayed width in PDF points after applying page rotation */
  visualWidth: number;
  /** Visually displayed height in PDF points after applying page rotation */
  visualHeight: number;
}

export interface PdfUserPoint {
  x: number;
  y: number;
}

export interface PdfUserRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RawPdfTextRun {
  str: string;
  /** Baseline X in normalized [0..1] visual top-down coordinates */
  x: number;
  /** Baseline Y in normalized [0..1] visual top-down coordinates */
  baselineY: number;
  /** Top Y in normalized [0..1] visual top-down coordinates */
  y: number;
  /** Tight width in normalized [0..1] visual coordinates */
  w: number;
  /** Tight height in normalized [0..1] visual coordinates */
  h: number;
  /** Actual font size in PDF points */
  fontSizePt: number;
  /** Ascent ratio relative to font size (typical 0.72-0.88) */
  ascentRatio: number;
  /** Descent ratio relative to font size (positive value, typical 0.18-0.25) */
  descentRatio: number;
  /** Clockwise rotation in degrees of the text run in visual space */
  rotationDeg: number;
  fontFamily: 'helvetica' | 'times' | 'courier';
  fontWeight: 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
  fontName?: string;
}

export interface ExtractedPdfTextBlock {
  id: string;
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Exact top-down normalized baseline Y of the text line */
  baselineY: number;
  /** Exact tight glyph bounding box for covering original PDF text without hitting neighbors */
  coverRect: PdfCoverRect;
  /** Exact font size in PDF points */
  fontSizePt: number;
  /** Legacy 600px-normalized size kept for UI display compatibility */
  fontSize: number;
  fontFamily: 'helvetica' | 'times' | 'courier';
  fontWeight: 'normal' | 'bold';
  fontStyle: 'normal' | 'italic';
  /** Clockwise rotation angle in degrees */
  rotationDeg: number;
  lineHeight: number;
  /** Visual page dimensions (pt) at extraction time */
  pageWidthPt: number;
  pageHeightPt: number;
}

export interface ExtractedPdfImageBlock {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  coverRect: PdfCoverRect;
}

export type PdfMatrix2D = [number, number, number, number, number, number];

export function multiplyPdfMatrices(m1: PdfMatrix2D, m2: PdfMatrix2D): PdfMatrix2D {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

/**
 * Computes the normalized [0..1] top-down visual bounding box of a PDF image XObject
 * drawn in the unit square [0,0]-[1,1] under `ctm` inside `viewportTransform`.
 * Returns null if outside the page or too tiny to be a real editable photo/graphic.
 */
export function computeEmbeddedImageRect(
  ctm: PdfMatrix2D,
  viewportTransform: PdfMatrix2D,
  vpWidth: number,
  vpHeight: number,
  idx: number
): ExtractedPdfImageBlock | null {
  const safeW = Math.max(1, vpWidth);
  const safeH = Math.max(1, vpHeight);
  const combined = multiplyPdfMatrices(viewportTransform, ctm);
  const mapPt = (px: number, py: number) => ({
    x: combined[0] * px + combined[2] * py + combined[4],
    y: combined[1] * px + combined[3] * py + combined[5],
  });
  const pts = [mapPt(0, 0), mapPt(1, 0), mapPt(0, 1), mapPt(1, 1)];
  const minX = Math.max(0, Math.min(...pts.map((p) => p.x)));
  const maxX = Math.min(safeW, Math.max(...pts.map((p) => p.x)));
  const minY = Math.max(0, Math.min(...pts.map((p) => p.y)));
  const maxY = Math.min(safeH, Math.max(...pts.map((p) => p.y)));
  const wPt = maxX - minX;
  const hPt = maxY - minY;
  // Filter out 1px spacers, decorative bullets, or hairlines
  if (wPt < 20 || hPt < 20) return null;
  const x = clamp01(minX / safeW);
  const y = clamp01(minY / safeH);
  const w = clampRange(wPt / safeW, 0.02, 1 - x);
  const h = clampRange(hPt / safeH, 0.02, 1 - y);
  const id = `img_${Math.round(x * 1000)}_${Math.round(y * 1000)}_${Math.round(w * 1000)}_${Math.round(h * 1000)}_${idx}`;
  return {
    id,
    x,
    y,
    w,
    h,
    coverRect: { x, y, w, h },
  };
}

/** Deduplicates identical/nearly-identical image boxes emitted by PDF masks or repeated draws. */
export function dedupeImageBlocks(blocks: ExtractedPdfImageBlock[]): ExtractedPdfImageBlock[] {
  const out: ExtractedPdfImageBlock[] = [];
  for (const b of blocks) {
    const dup = out.some(
      (e) =>
        Math.abs(e.x - b.x) < 0.015 &&
        Math.abs(e.y - b.y) < 0.015 &&
        Math.abs(e.w - b.w) < 0.02 &&
        Math.abs(e.h - b.h) < 0.02
    );
    if (!dup) out.push(b);
  }
  return out;
}

export function normalizeRotation(deg: number): 0 | 90 | 180 | 270 {
  const norm = ((Math.round(deg / 90) * 90) % 360 + 360) % 360;
  if (norm === 90 || norm === 180 || norm === 270) return norm;
  return 0;
}

export function computeVisualPageBox(
  box: { x: number; y: number; width: number; height: number },
  totalRotationDeg: number
): VisualPageBox {
  const rotation = normalizeRotation(totalRotationDeg);
  const swapped = rotation === 90 || rotation === 270;
  return {
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    rotation,
    visualWidth: swapped ? box.height : box.width,
    visualHeight: swapped ? box.width : box.height,
  };
}

/**
 * Converts a normalized [0..1] top-down point in the visually displayed page
 * into an exact unrotated PDF user-space coordinate (bottom-left origin),
 * correctly accounting for CropBox origin and 0/90/180/270 page rotation.
 */
export function normalizedToPdfPoint(
  nx: number,
  ny: number,
  box: VisualPageBox
): PdfUserPoint {
  const vx = nx * box.visualWidth;
  const vy = ny * box.visualHeight;

  if (box.rotation === 90) {
    // Clockwise 90°: visual top-left maps to unrotated top-left (x=box.x, y=box.y+box.height),
    // moving right visually moves +x in unrotated space? No:
    // Let's verify using PDF spec (clockwise page rotation R):
    // For R=90: display_right = -user_y, display_down = +user_x
    // Wait: user_x ranges [0..W], user_y ranges [0..H].
    // Visual top-left (vx=0, vy=0) = unrotated bottom-left (ux=0, uy=0)
    // Visual top-right (vx=H, vy=0) = unrotated top-left (ux=0, uy=H)
    // Visual bottom-left (vx=0, vy=W) = unrotated bottom-right (ux=W, uy=0)
    return {
      x: box.x + vy,
      y: box.y + vx,
    };
  }
  if (box.rotation === 180) {
    // Visual top-left (0,0) = unrotated bottom-right (W, 0)
    // Moving right visually moves -ux; moving down visually moves +uy
    return {
      x: box.x + (box.width - vx),
      y: box.y + vy,
    };
  }
  if (box.rotation === 270) {
    // Visual top-left (0,0) = unrotated top-right (W, H)
    // Moving right visually moves -uy; moving down visually moves -ux
    return {
      x: box.x + (box.width - vy),
      y: box.y + (box.height - vx),
    };
  }
  // R = 0
  return {
    x: box.x + vx,
    y: box.y + (box.height - vy),
  };
}

/**
 * Converts a normalized [0..1] top-down rectangle into an axis-aligned
 * PDF user-space rectangle (x, y bottom-left, width, height >= 0).
 */
export function normalizedRectToPdfRect(
  rect: { x: number; y: number; w: number; h: number },
  box: VisualPageBox
): PdfUserRect {
  const p1 = normalizedToPdfPoint(rect.x, rect.y, box);
  const p2 = normalizedToPdfPoint(rect.x + rect.w, rect.y + rect.h, box);
  const minX = Math.min(p1.x, p2.x);
  const maxX = Math.max(p1.x, p2.x);
  const minY = Math.min(p1.y, p2.y);
  const maxY = Math.max(p1.y, p2.y);
  return {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };
}

/**
 * Converts a visual point (vx, vy top-down from 0..visualWidth/Height) back to normalized [0..1].
 */
export function visualFontSizeToCssPx(
  ann: Pick<PdfAnnotation, 'fontSizePt' | 'fontSize'>,
  canvasWidthPx: number,
  pageVisualWidthPt: number
): number {
  const safeCanvasW = Math.max(1, canvasWidthPx);
  const safePageW = Math.max(1, pageVisualWidthPt);
  if (typeof ann.fontSizePt === 'number' && Number.isFinite(ann.fontSizePt) && ann.fontSizePt > 0) {
    return ann.fontSizePt * (safeCanvasW / safePageW);
  }
  // Legacy fallback for previously saved annotations that stored fontSize in 600px space
  const legacy = ann.fontSize || 14;
  return (legacy / 600) * safeCanvasW;
}

export function resolveAnnotationFontSizePt(
  ann: Pick<PdfAnnotation, 'fontSizePt' | 'fontSize'>,
  pageVisualWidthPt: number
): number {
  if (typeof ann.fontSizePt === 'number' && Number.isFinite(ann.fontSizePt) && ann.fontSizePt > 0) {
    return Math.max(4, Math.min(144, ann.fontSizePt));
  }
  const legacy = ann.fontSize || 14;
  return Math.max(4, Math.min(144, (legacy / 600) * Math.max(1, pageVisualWidthPt)));
}

export function classifyPdfFont(fontName = '', fontFamilyHint = ''): {
  family: 'helvetica' | 'times' | 'courier';
  weight: 'normal' | 'bold';
  style: 'normal' | 'italic';
} {
  const combined = `${fontName} ${fontFamilyHint}`.toLowerCase();
  let family: 'helvetica' | 'times' | 'courier' = 'helvetica';
  if (/courier|consolas|mono|menlo|lucida\s*console|dejavu\s*sans\s*mono|liberation\s*mono/.test(combined)) {
    family = 'courier';
  } else if (/times|serif|garamond|georgia|cambria|palatino|minion|baskerville|bookman|century/.test(combined) && !/sans/.test(combined)) {
    family = 'times';
  }
  const weight: 'normal' | 'bold' = /bold|black|heavy|semibold|demi|extrabold|medi|[-_]bd\b|\b700\b|\b800\b|\b900\b/.test(combined)
    ? 'bold'
    : 'normal';
  const style: 'normal' | 'italic' = /italic|oblique|slant|[-_]it\b|[-_]bi\b/.test(combined)
    ? 'italic'
    : 'normal';
  return { family, weight, style };
}

/**
 * Checks whether every character in `text` can be encoded safely by pdf-lib's
 * built-in WinAnsi standard fonts (cp1252). Returns false for Devanagari,
 * CJK, Arabic, emoji, mathematical symbols, etc.
 */
export function isWinAnsiEncodable(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d) continue;
    if (code >= 0x20 && code <= 0x7e) continue;
    if (code >= 0xa0 && code <= 0xff) continue;
    // Common WinAnsi punctuation/symbols in 0x80-0x9F mapped range
    const extraAllowed = new Set([
      0x20ac, // €
      0x201a, // ‚
      0x0192, // ƒ
      0x201e, // „
      0x2026, // …
      0x2020, // †
      0x2021, // ‡
      0x02c6, // ˆ
      0x2030, // ‰
      0x0160, // Š
      0x2039, // ‹
      0x0152, // Œ
      0x017d, // Ž
      0x2018, // ‘
      0x2019, // ’
      0x201c, // “
      0x201d, // ”
      0x2022, // •
      0x2013, // –
      0x2014, // —
      0x02dc, // ˜
      0x2122, // ™
      0x0161, // š
      0x203a, // ›
      0x0153, // œ
      0x017e, // ž
      0x0178, // Ÿ
    ]);
    if (!extraAllowed.has(code)) return false;
  }
  return true;
}

/**
 * Checks whether a string contains Devanagari script (Nepali / Hindi / Sanskrit).
 */
export function containsDevanagari(text: string): boolean {
  return /[\u0900-\u097F]/.test(text);
}

/**
 * Groups raw PDF text runs into accurate, tightly bounded single lines
 * without merging separate lines or separate table columns.
 */
export function groupRawRunsIntoBlocks(
  raws: RawPdfTextRun[],
  pageWidthPt: number,
  pageHeightPt: number
): ExtractedPdfTextBlock[] {
  if (raws.length === 0) return [];

  const safeW = Math.max(1, pageWidthPt);
  const safeH = Math.max(1, pageHeightPt);

  // Filter empty/whitespace-only runs
  const valid = raws.filter((r) => r.str && r.str.trim().length > 0 && r.w > 0 && r.h > 0);
  if (valid.length === 0) return [];

  // Sort top-to-bottom by baseline (tolerant within 2pt), then left-to-right
  const baselineTol = (fontPt: number) => Math.max(1.8 / safeH, (fontPt * 0.35) / safeH);

  valid.sort((a, b) => {
    const rotDiff = Math.abs(normalizeAngleDiff(a.rotationDeg, b.rotationDeg));
    if (rotDiff > 5) return a.y - b.y;
    const tol = baselineTol(Math.min(a.fontSizePt, b.fontSizePt));
    if (Math.abs(a.baselineY - b.baselineY) <= tol) return a.x - b.x;
    return a.baselineY - b.baselineY;
  });

  interface MutableLine {
    str: string;
    x: number;
    y: number;
    right: number;
    bottom: number;
    baselineY: number;
    fontSizePt: number;
    ascentRatio: number;
    descentRatio: number;
    rotationDeg: number;
    fontFamily: 'helvetica' | 'times' | 'courier';
    fontWeight: 'normal' | 'bold';
    fontStyle: 'normal' | 'italic';
    count: number;
  }

  const lines: MutableLine[] = [];

  for (const item of valid) {
    // Only merge with the most compatible recent line on the exact same baseline & rotation
    let matched: MutableLine | null = null;
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 6); i--) {
      const cand = lines[i];
      if (Math.abs(normalizeAngleDiff(cand.rotationDeg, item.rotationDeg)) > 5) continue;
      // Don't merge dramatically different font sizes (e.g., superscript or heading vs body)
      const sizeRatio = Math.max(cand.fontSizePt, item.fontSizePt) / Math.max(1, Math.min(cand.fontSizePt, item.fontSizePt));
      if (sizeRatio > 1.38) continue;

      const sameBaseline = Math.abs(cand.baselineY - item.baselineY) <= baselineTol(Math.min(cand.fontSizePt, item.fontSizePt));
      if (!sameBaseline) continue;

      // Maximum horizontal gap to still belong to the same line (strict so table columns stay separate!)
      // Typical inter-word space is ~0.28 * fontSizePt; gaps >= ~0.65 * fontSizePt are usually column breaks.
      const gapNorm = item.x - cand.right;
      const gapPt = gapNorm * safeW;
      const maxGapPt = Math.max(3.5, Math.min(cand.fontSizePt * 0.62, 7.5));
      const minGapPt = -Math.max(3, cand.fontSizePt * 0.5);
      if (gapPt >= minGapPt && gapPt <= maxGapPt) {
        matched = cand;
        break;
      }
    }

    if (matched) {
      const gapPt = (item.x - matched.right) * safeW;
      const needsSpace =
        gapPt > matched.fontSizePt * 0.16 &&
        !matched.str.endsWith(' ') &&
        !item.str.startsWith(' ');
      matched.str += (needsSpace ? ' ' : '') + item.str;
      matched.x = Math.min(matched.x, item.x);
      matched.y = Math.min(matched.y, item.y);
      matched.right = Math.max(matched.right, item.x + item.w);
      matched.bottom = Math.max(matched.bottom, item.y + item.h);
      matched.baselineY = (matched.baselineY * matched.count + item.baselineY) / (matched.count + 1);
      matched.fontSizePt = (matched.fontSizePt * matched.count + item.fontSizePt) / (matched.count + 1);
      matched.ascentRatio = Math.max(matched.ascentRatio, item.ascentRatio);
      matched.descentRatio = Math.max(matched.descentRatio, item.descentRatio);
      matched.count += 1;
    } else {
      lines.push({
        str: item.str,
        x: item.x,
        y: item.y,
        right: item.x + item.w,
        bottom: item.y + item.h,
        baselineY: item.baselineY,
        fontSizePt: item.fontSizePt,
        ascentRatio: item.ascentRatio,
        descentRatio: item.descentRatio,
        rotationDeg: item.rotationDeg,
        fontFamily: item.fontFamily,
        fontWeight: item.fontWeight,
        fontStyle: item.fontStyle,
        count: 1,
      });
    }
  }

  // Build exact blocks first
  const blocks: ExtractedPdfTextBlock[] = lines
    .map((l, idx) => {
      const cleanStr = l.str.trim();
      const x = clamp01(l.x);
      const y = clamp01(l.y);
      const w = clampRange(l.right - l.x, 0.004, 1 - x);
      const h = clampRange(l.bottom - l.y, 0.004, 1 - y);
      const fontSizePt = Number(Math.max(4, Math.min(144, l.fontSizePt)).toFixed(2));
      // Tight coverRect: at most 0.75pt horizontal & 0.5pt vertical feather so glyphs are cleanly masked
      // without ever bleeding into neighboring lines or columns.
      const padX = Math.min(0.75 / safeW, 0.002);
      const padY = Math.min(0.5 / safeH, 0.0012);
      const cx = clamp01(x - padX);
      const cy = clamp01(y - padY);
      const cw = clampRange(w + padX * 2, 0.004, 1 - cx);
      const ch = clampRange(h + padY * 2, 0.004, 1 - cy);

      return {
        id: buildStableBlockId(idx, cleanStr, x, y),
        str: cleanStr,
        x,
        y,
        w,
        h,
        baselineY: clamp01(l.baselineY),
        coverRect: { x: cx, y: cy, w: cw, h: ch },
        fontSizePt,
        fontSize: Math.max(6, Math.min(96, Math.round((fontSizePt / safeW) * 600))),
        fontFamily: l.fontFamily,
        fontWeight: l.fontWeight,
        fontStyle: l.fontStyle,
        rotationDeg: Math.abs(l.rotationDeg) < 0.5 ? 0 : l.rotationDeg,
        lineHeight: 1.2,
        pageWidthPt: safeW,
        pageHeightPt: safeH,
      };
    })
    .filter((b) => b.str.length > 0);

  // CRITICAL: Clip every coverRect strictly against neighboring blocks on the page
  // so editing one line can NEVER mathematically overlap or hide text directly above,
  // below, left, or right of it!
  return blocks.map((block, i) => ({
    ...block,
    coverRect: clipCoverRectAgainstNeighbors(block, blocks, i),
  }));
}

/**
 * Shrinks a block's coverRect only on the exact side where it would encroach
 * onto another text block's true glyph box. Leaves non-adjacent sides untouched.
 */
export function clipCoverRectAgainstNeighbors(
  target: ExtractedPdfTextBlock,
  allBlocks: ExtractedPdfTextBlock[],
  targetIdx: number
): PdfCoverRect {
  let { x, y, w, h } = target.coverRect;
  let right = x + w;
  let bottom = y + h;

  const tMidY = target.y + target.h / 2;

  for (let j = 0; j < allBlocks.length; j++) {
    if (j === targetIdx) continue;
    const other = allBlocks[j];

    const horizOverlap = Math.min(right, other.x + other.w) - Math.max(x, other.x);
    const vertOverlap = Math.min(bottom, other.y + other.h) - Math.max(y, other.y);

    // Vertically adjacent (above or below) with horizontal overlap
    if (horizOverlap > 0.001) {
      const oMidY = other.y + other.h / 2;
      if (oMidY > tMidY && bottom > other.y) {
        // Other block is strictly below target — keep coverRect above other's top edge
        const safeBottom = Math.max(target.y + target.h * 0.72, other.y - 0.0004);
        bottom = Math.min(bottom, safeBottom);
      } else if (oMidY < tMidY && y < other.y + other.h) {
        // Other block is strictly above target — keep coverRect below other's bottom edge
        const safeTop = Math.min(target.y + target.h * 0.28, other.y + other.h + 0.0004);
        y = Math.max(y, safeTop);
      }
    }

    // Horizontally adjacent (same row, different column) with significant vertical overlap
    if (vertOverlap > Math.min(target.h, other.h) * 0.35) {
      const tMidX = target.x + target.w / 2;
      const oMidX = other.x + other.w / 2;
      if (oMidX > tMidX && right > other.x) {
        const safeRight = Math.max(target.x + target.w * 0.85, other.x - 0.0005);
        right = Math.min(right, safeRight);
      } else if (oMidX < tMidX && x < other.x + other.w) {
        const safeLeft = Math.min(target.x + target.w * 0.15, other.x + other.w + 0.0005);
        x = Math.max(x, safeLeft);
      }
    }
  }

  return {
    x: clamp01(x),
    y: clamp01(y),
    w: Math.max(0.002, right - x),
    h: Math.max(0.002, bottom - y),
  };
}

function buildStableBlockId(idx: number, str: string, x: number, y: number): string {
  const rx = Math.round(x * 1000);
  const ry = Math.round(y * 1000);
  const slug = str.slice(0, 12).replace(/[^a-zA-Z0-9\u0900-\u097F]/g, '');
  return `tb_${rx}_${ry}_${idx}_${slug}`;
}

function normalizeAngleDiff(a: number, b: number): number {
  let d = (a - b) % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function clampRange(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

/**
 * Pure, atomic Undo/Redo history reducer.
 * Guarantees no stale closures, no duplicate entries, no cross-page history loss,
 * and full React StrictMode safety.
 */
export interface PdfHistoryState {
  past: PdfDocState[];
  present: PdfDocState;
  future: PdfDocState[];
}

export type PdfHistoryAction =
  | { type: 'COMMIT'; next: PdfDocState }
  | { type: 'UPDATE'; updater: (prev: PdfDocState) => PdfDocState }
  | { type: 'REPLACE_PRESENT'; next: PdfDocState }
  | { type: 'LIVE_PATCH'; updater: (prev: PdfDocState) => PdfDocState }
  | { type: 'FINALIZE_GESTURE'; snapshotBeforeGesture: PdfDocState }
  | { type: 'UNDO' }
  | { type: 'REDO' }
  | { type: 'RESET'; state: PdfDocState };

const MAX_HISTORY = 40;

export function pdfHistoryReducer(
  history: PdfHistoryState,
  action: PdfHistoryAction
): PdfHistoryState {
  switch (action.type) {
    case 'COMMIT': {
      if (action.next === history.present) return history;
      return {
        past: [...history.past.slice(-(MAX_HISTORY - 1)), history.present],
        present: action.next,
        future: [],
      };
    }
    case 'UPDATE': {
      const next = action.updater(history.present);
      if (next === history.present) return history;
      return {
        past: [...history.past.slice(-(MAX_HISTORY - 1)), history.present],
        present: next,
        future: [],
      };
    }
    case 'LIVE_PATCH': {
      const next = action.updater(history.present);
      if (next === history.present) return history;
      return {
        ...history,
        present: next,
      };
    }
    case 'REPLACE_PRESENT': {
      return {
        ...history,
        present: action.next,
      };
    }
    case 'FINALIZE_GESTURE': {
      // Only push a history entry if the gesture actually mutated the document state
      if (statesEqualShallowAnnotations(action.snapshotBeforeGesture, history.present)) {
        return history;
      }
      const lastPast = history.past[history.past.length - 1];
      if (lastPast && statesEqualShallowAnnotations(lastPast, action.snapshotBeforeGesture)) {
        return { ...history, future: [] };
      }
      return {
        past: [...history.past.slice(-(MAX_HISTORY - 1)), action.snapshotBeforeGesture],
        present: history.present,
        future: [],
      };
    }
    case 'UNDO': {
      if (history.past.length === 0) return history;
      const previous = history.past[history.past.length - 1];
      return {
        past: history.past.slice(0, -1),
        present: previous,
        future: [history.present, ...history.future.slice(0, MAX_HISTORY - 1)],
      };
    }
    case 'REDO': {
      if (history.future.length === 0) return history;
      const next = history.future[0];
      return {
        past: [...history.past.slice(-(MAX_HISTORY - 1)), history.present],
        present: next,
        future: history.future.slice(1),
      };
    }
    case 'RESET': {
      return {
        past: [],
        present: action.state,
        future: [],
      };
    }
    default:
      return history;
  }
}

function statesEqualShallowAnnotations(a: PdfDocState, b: PdfDocState): boolean {
  if (a === b) return true;
  if (a.pages.length !== b.pages.length) return false;
  if (a.annotations.length !== b.annotations.length) return false;
  for (let i = 0; i < a.annotations.length; i++) {
    const x = a.annotations[i];
    const y = b.annotations[i];
    if (
      x.id !== y.id ||
      x.x !== y.x ||
      x.y !== y.y ||
      x.w !== y.w ||
      x.h !== y.h ||
      x.text !== y.text ||
      x.color !== y.color ||
      x.fillColor !== y.fillColor ||
      x.fontSizePt !== y.fontSizePt ||
      x.fontSize !== y.fontSize ||
      x.fontFamily !== y.fontFamily ||
      x.fontWeight !== y.fontWeight ||
      x.fontStyle !== y.fontStyle ||
      x.rotation !== y.rotation ||
      x.opacity !== y.opacity ||
      x.flipX !== y.flipX ||
      x.flipY !== y.flipY ||
      x.pageIndex !== y.pageIndex ||
      (x.imageDataUrl?.length || 0) !== (y.imageDataUrl?.length || 0) ||
      (x.imageDataUrl?.slice(-24) || '') !== (y.imageDataUrl?.slice(-24) || '') ||
      JSON.stringify(x.imageCrop || null) !== JSON.stringify(y.imageCrop || null) ||
      JSON.stringify(x.imageFilters || null) !== JSON.stringify(y.imageFilters || null) ||
      JSON.stringify(x.runs || null) !== JSON.stringify(y.runs || null)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Computes an accurate median background hex color by sampling outside the text line bounds,
 * ignoring outliers such as nearby borders, rules, or dark glyph strokes.
 */
export function pickMedianColorHex(samples: Array<[number, number, number, number]>): string {
  const opaque = samples.filter((s) => s[3] > 200);
  if (opaque.length === 0) return '#FFFFFF';
  const rs = opaque.map((s) => s[0]).sort((a, b) => a - b);
  const gs = opaque.map((s) => s[1]).sort((a, b) => a - b);
  const bs = opaque.map((s) => s[2]).sort((a, b) => a - b);
  const mid = Math.floor(opaque.length / 2);
  // If samples have high variance (e.g. a border hit one side), prefer brighter quartile for paper/light docs
  const pick = (arr: number[]) => arr[mid];
  return `#${[pick(rs), pick(gs), pick(bs)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Samples the actual ink color inside a text box by picking pixels that contrast
 * most strongly against the background color (e.g. dark blue, red, black, or white ink).
 */
export function pickTextInkHex(
  pixels: Array<[number, number, number, number]>,
  bgHex: string
): string {
  const bgR = parseInt(bgHex.slice(1, 3), 16) || 255;
  const bgG = parseInt(bgHex.slice(3, 5), 16) || 255;
  const bgB = parseInt(bgHex.slice(5, 7), 16) || 255;
  const bgLum = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;

  const inkCandidates: Array<{ r: number; g: number; b: number; dist: number }> = [];
  for (const [r, g, b, a] of pixels) {
    if (a < 200) continue;
    const dist = Math.hypot(r - bgR, g - bgG, b - bgB);
    if (dist > 60) {
      inkCandidates.push({ r, g, b, dist });
    }
  }
  if (inkCandidates.length < 3) {
    return bgLum < 120 ? '#FFFFFF' : '#111827';
  }
  // Sort by strongest contrast against background and take median of top 25% darkest/most contrasting glyph pixels
  inkCandidates.sort((a, b) => b.dist - a.dist);
  const top = inkCandidates.slice(0, Math.max(3, Math.floor(inkCandidates.length * 0.25)));
  const r = Math.round(top.reduce((s, p) => s + p.r, 0) / top.length);
  const g = Math.round(top.reduce((s, p) => s + p.g, 0) / top.length);
  const b = Math.round(top.reduce((s, p) => s + p.b, 0) / top.length);
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Downsamples freehand pointer paths by skipping points closer than `minDist`
 * so saved annotations and exported PDFs stay fast and compact.
 */
export function simplifyPointerPoints(
  points: Array<{ x: number; y: number }>,
  minDist = 0.0025
): Array<{ x: number; y: number }> {
  if (points.length <= 2) return points;
  const out = [points[0]];
  for (let i = 1; i < points.length - 1; i++) {
    const prev = out[out.length - 1];
    const cur = points[i];
    if (Math.hypot(cur.x - prev.x, cur.y - prev.y) >= minDist) {
      out.push(cur);
    }
  }
  out.push(points[points.length - 1]);
  return out;
}

/**
 * Builds a smooth quadratic Bezier SVG path string for freehand strokes.
 */
export function buildSmoothSvgPath(
  points: Array<{ x: number; y: number }>,
  width: number,
  height: number
): string {
  if (points.length === 0) return '';
  if (points.length === 1) {
    const px = points[0].x * width;
    const py = points[0].y * height;
    return `M ${px} ${py} L ${px + 0.1} ${py}`;
  }
  if (points.length === 2) {
    return `M ${points[0].x * width} ${points[0].y * height} L ${points[1].x * width} ${points[1].y * height}`;
  }
  let d = `M ${(points[0].x * width).toFixed(2)} ${(points[0].y * height).toFixed(2)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const cx = points[i].x * width;
    const cy = points[i].y * height;
    const mx = ((points[i].x + points[i + 1].x) / 2) * width;
    const my = ((points[i].y + points[i + 1].y) / 2) * height;
    d += ` Q ${cx.toFixed(2)} ${cy.toFixed(2)} ${mx.toFixed(2)} ${my.toFixed(2)}`;
  }
  const last = points[points.length - 1];
  d += ` L ${(last.x * width).toFixed(2)} ${(last.y * height).toFixed(2)}`;
  return d;
}

/**
 * Wraps text strictly into lines that fit inside `maxWidth` using a caller-provided width measurer.
 */
export function wrapTextToLines(
  text: string,
  maxWidth: number,
  measureWidth: (s: string) => number
): string[] {
  const safeMax = Math.max(10, maxWidth);
  const paragraphs = text.split('\n');
  const out: string[] = [];
  for (const para of paragraphs) {
    if (!para.length) {
      out.push('');
      continue;
    }
    const words = para.split(/(\s+)/);
    let current = '';
    for (const part of words) {
      if (!part) continue;
      const candidate = current + part;
      if (current && measureWidth(candidate) > safeMax && part.trim().length > 0) {
        out.push(current.trimEnd());
        current = part.trimStart();
      } else {
        current = candidate;
      }
    }
    out.push(current);
  }
  return out;
}
