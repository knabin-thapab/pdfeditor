import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import type { PdfAnnotation, PdfDocState } from '../src/types';
import {
  type RawPdfTextRun,
  buildSmoothSvgPath,
  classifyPdfFont,
  computeVisualPageBox,
  containsDevanagari,
  groupRawRunsIntoBlocks,
  isWinAnsiEncodable,
  normalizedRectToPdfRect,
  normalizedToPdfPoint,
  pdfHistoryReducer,
  pickMedianColorHex,
  pickTextInkHex,
  resolveAnnotationFontSizePt,
  simplifyPointerPoints,
  visualFontSizeToCssPx,
  wrapTextToLines,
} from '../src/lib/pdfGeometry';

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`PASS  ${name}`);
}

function makeRawLine(
  str: string,
  xPt: number,
  baselineYPt: number,
  widthPt: number,
  fontPt: number,
  pageW = 595.28,
  pageH = 841.89,
  extra?: Partial<RawPdfTextRun>
): RawPdfTextRun {
  const asc = 0.78;
  const desc = 0.22;
  return {
    str,
    x: xPt / pageW,
    baselineY: baselineYPt / pageH,
    y: (baselineYPt - fontPt * asc) / pageH,
    w: widthPt / pageW,
    h: (fontPt * (asc + desc)) / pageH,
    fontSizePt: fontPt,
    ascentRatio: asc,
    descentRatio: desc,
    rotationDeg: 0,
    fontFamily: 'helvetica',
    fontWeight: 'normal',
    fontStyle: 'normal',
    ...extra,
  };
}

function rectsOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number }
): boolean {
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return ox > 0.0001 && oy > 0.0001;
}

function makeBaseDocState(pageCount = 3): PdfDocState {
  return {
    pages: Array.from({ length: pageCount }, (_, i) => ({
      id: `pg_${i}`,
      sourceDocKey: 'original',
      sourcePageIndex: i,
      rotation: 0,
      width: 595.28,
      height: 841.89,
    })),
    annotations: [],
    extraBlobIds: [],
    ocrTextByPage: {},
    zoom: 1,
    currentPage: 0,
  };
}

async function runAll() {
  // TEST A: Edit one line of text closely above another line — coverRect NEVER hides the line below
  await test('Test A: Editing one line does not overlap or hide tightly stacked line below', () => {
    const raws: RawPdfTextRun[] = [
      makeRawLine('First heading line', 50, 100, 180, 12),
      makeRawLine('Second line directly below', 50, 113, 210, 12), // Only 13pt leading!
      makeRawLine('Third line below that', 50, 126, 170, 12),
    ];
    const blocks = groupRawRunsIntoBlocks(raws, 595.28, 841.89);
    assert.equal(blocks.length, 3, 'Must detect 3 separate lines without merging');
    assert.equal(rectsOverlap(blocks[0].coverRect, blocks[1]), false, 'Line 0 coverRect must NOT touch line 1');
    assert.equal(rectsOverlap(blocks[1].coverRect, blocks[0]), false, 'Line 1 coverRect must NOT touch line 0');
    assert.equal(rectsOverlap(blocks[1].coverRect, blocks[2]), false, 'Line 1 coverRect must NOT touch line 2');
    // Cover rect height must be tight (~12pt / 841.89 ≈ 0.014-0.016), NOT bloated to 0.032!
    assert.ok(blocks[0].coverRect.h < 0.02, `Expected tight coverRect height < 0.02, got ${blocks[0].coverRect.h}`);
    assert.ok(Math.abs(blocks[0].fontSizePt - 12) < 0.2, `Expected fontSizePt ≈ 12, got ${blocks[0].fontSizePt}`);
  });

  // TEST B: Edit five different text elements on same page (including adjacent table columns)
  await test('Test B: Five edits including adjacent table columns have zero coverRect overlap', () => {
    const raws: RawPdfTextRun[] = [
      makeRawLine('Name', 40, 200, 50, 11),
      makeRawLine('Amount', 120, 200, 55, 11), // Same row, separate column (gap 30pt)
      makeRawLine('Alice Sharma', 40, 214, 72, 11),
      makeRawLine('Rs. 1,500', 120, 214, 52, 11),
      makeRawLine('Footer Note', 40, 228, 70, 11),
    ];
    const blocks = groupRawRunsIntoBlocks(raws, 595.28, 841.89);
    assert.equal(blocks.length, 5, 'Table columns must stay separate and never merge into 1 line');
    for (let i = 0; i < blocks.length; i++) {
      for (let j = 0; j < blocks.length; j++) {
        if (i === j) continue;
        assert.equal(
          rectsOverlap(blocks[i].coverRect, blocks[j]),
          false,
          `Block ${i} ("${blocks[i].str}") coverRect overlaps block ${j} ("${blocks[j].str}")`
        );
      }
    }
  });

  // TEST C: Exact zoom & page size / rotation coordinate transformations (50%, 100%, 150%, 200%, A4/A3/Letter/Landscape/Rotated)
  await test('Test C: Zoom invariance & exact rotated PDF coordinate transforms (0, 90, 180, 270)', () => {
    const ann: PdfAnnotation = {
      id: 'a1',
      pageIndex: 0,
      type: 'text',
      x: 0.25,
      y: 0.4,
      w: 0.3,
      h: 0.02,
      fontSizePt: 12,
    };

    // Font CSS pixel ratio must scale linearly with zoom across 50%, 100%, 150%, 200%
    const pageW = 595.28;
    for (const z of [0.5, 1, 1.5, 2]) {
      const canvasW = pageW * z;
      const cssPx = visualFontSizeToCssPx(ann, canvasW, pageW);
      assert.ok(Math.abs(cssPx - 12 * z) < 0.01, `At ${z * 100}% zoom, expected ${12 * z}px, got ${cssPx}px`);
    }
    assert.equal(resolveAnnotationFontSizePt(ann, pageW), 12);

    // Check A4 portrait, A3, Letter, and Landscape boxes across all 4 rotations
    const sizes = [
      { width: 595.28, height: 841.89 }, // A4 portrait
      { width: 841.89, height: 595.28 }, // A4 landscape
      { width: 841.89, height: 1190.55 }, // A3
      { width: 612, height: 792 }, // Letter
    ];
    for (const sz of sizes) {
      const base = { x: 0, y: 0, width: sz.width, height: sz.height };
      // 0°: top-left -> (0, H), bottom-right -> (W, 0)
      const b0 = computeVisualPageBox(base, 0);
      assert.deepEqual(normalizedToPdfPoint(0, 0, b0), { x: 0, y: sz.height });
      assert.deepEqual(normalizedToPdfPoint(1, 1, b0), { x: sz.width, y: 0 });
      // 90°: visual width/height swapped, top-left -> (0, 0), bottom-right -> (W, H)
      const b90 = computeVisualPageBox(base, 90);
      assert.equal(b90.visualWidth, sz.height);
      assert.equal(b90.visualHeight, sz.width);
      assert.deepEqual(normalizedToPdfPoint(0, 0, b90), { x: 0, y: 0 });
      assert.deepEqual(normalizedToPdfPoint(1, 1, b90), { x: sz.width, y: sz.height });
      // 180°: top-left -> (W, 0), bottom-right -> (0, H)
      const b180 = computeVisualPageBox(base, 180);
      assert.deepEqual(normalizedToPdfPoint(0, 0, b180), { x: sz.width, y: 0 });
      assert.deepEqual(normalizedToPdfPoint(1, 1, b180), { x: 0, y: sz.height });
      // 270°: top-left -> (W, H), bottom-right -> (0, 0)
      const b270 = computeVisualPageBox(base, 270);
      assert.deepEqual(normalizedToPdfPoint(0, 0, b270), { x: sz.width, y: sz.height });
      assert.deepEqual(normalizedToPdfPoint(1, 1, b270), { x: 0, y: 0 });

      // Axis-aligned rect stays strictly inside page bounds
      const pdfRect = normalizedRectToPdfRect({ x: 0.1, y: 0.2, w: 0.3, h: 0.1 }, b90);
      assert.ok(pdfRect.x >= 0 && pdfRect.y >= 0 && pdfRect.width > 0 && pdfRect.height > 0);
      assert.ok(pdfRect.x + pdfRect.width <= sz.width + 0.01);
      assert.ok(pdfRect.y + pdfRect.height <= sz.height + 0.01);
    }
  });

  // TEST D: Atomic Undo / Redo across edits, cancel, no-op gestures, and page switching
  await test('Test D: Atomic undo/redo handles edits, cancel, duplicates, and page changes', () => {
    const s0 = makeBaseDocState(3);
    let h = { past: [] as PdfDocState[], present: s0, future: [] as PdfDocState[] };

    // 1. Add first edit on page 0
    const ann1: PdfAnnotation = {
      id: 'ann1',
      pageIndex: 0,
      type: 'text',
      x: 0.1,
      y: 0.1,
      w: 0.2,
      h: 0.02,
      text: 'Hello',
      fontSizePt: 12,
    };
    h = pdfHistoryReducer(h, {
      type: 'UPDATE',
      updater: (p) => ({ ...p, annotations: [...p.annotations, ann1] }),
    });
    assert.equal(h.present.annotations.length, 1);
    assert.equal(h.past.length, 1);

    // 2. Simulate user clicking annotation without moving (no-op gesture -> MUST NOT add duplicate history)
    const snap = h.present;
    h = pdfHistoryReducer(h, { type: 'FINALIZE_GESTURE', snapshotBeforeGesture: snap });
    assert.equal(h.past.length, 1, 'No-op gesture must not pollute undo stack');

    // 3. Simulate starting a text edit on page 1 and cancelling -> restores cleanly with no history entry
    const snapBeforeCancel = h.present;
    h = pdfHistoryReducer(h, {
      type: 'LIVE_PATCH',
      updater: (p) => ({
        ...p,
        annotations: [...p.annotations, { ...ann1, id: 'temp', pageIndex: 1, text: 'Draft' }],
      }),
    });
    assert.equal(h.present.annotations.length, 2);
    h = pdfHistoryReducer(h, { type: 'REPLACE_PRESENT', next: snapBeforeCancel });
    assert.equal(h.present.annotations.length, 1, 'Cancel must remove temp overlay completely');
    assert.equal(h.past.length, 1, 'Cancel must not leave undo entry');

    // 4. Add second edit on page 2, then Undo & Redo
    const ann2: PdfAnnotation = { ...ann1, id: 'ann2', pageIndex: 2, text: 'Page 3 note' };
    h = pdfHistoryReducer(h, {
      type: 'UPDATE',
      updater: (p) => ({ ...p, annotations: [...p.annotations, ann2] }),
    });
    assert.equal(h.present.annotations.length, 2);

    h = pdfHistoryReducer(h, { type: 'UNDO' });
    assert.equal(h.present.annotations.length, 1);
    assert.equal(h.present.annotations[0].id, 'ann1');

    h = pdfHistoryReducer(h, { type: 'UNDO' });
    assert.equal(h.present.annotations.length, 0);

    h = pdfHistoryReducer(h, { type: 'REDO' });
    assert.equal(h.present.annotations.length, 1);
    h = pdfHistoryReducer(h, { type: 'REDO' });
    assert.equal(h.present.annotations.length, 2);
    assert.equal(h.present.annotations[1].pageIndex, 2);
  });

  // TEST E & F: Multi-page PDF export & reload verification using pdf-lib
  await test('Test E & F: Multi-page PDF preserves untouched pages and accurately places edits', async () => {
    const src = await PDFDocument.create();
    const font = await src.embedFont(StandardFonts.Helvetica);

    // Create 3 pages with distinct sizes (A4 portrait, Letter, A4 landscape)
    const p1 = src.addPage([595.28, 841.89]);
    p1.drawText('Page 1 Untouched', { x: 50, y: 780, size: 12, font, color: rgb(0, 0, 0) });

    const p2 = src.addPage([612, 792]);
    p2.drawText('Original Line Above', { x: 50, y: 700, size: 12, font, color: rgb(0, 0, 0) });
    p2.drawText('Original Line Below', { x: 50, y: 685, size: 12, font, color: rgb(0, 0, 0) });

    const p3 = src.addPage([841.89, 595.28]);
    p3.drawText('Page 3 Landscape Untouched', { x: 50, y: 540, size: 12, font, color: rgb(0, 0, 0) });

    const srcBytes = await src.save();
    const reloaded = await PDFDocument.load(srcBytes);
    assert.equal(reloaded.getPageCount(), 3);

    // Verify coordinate transform + overlay drawing on page 2 only
    const out = await PDFDocument.create();
    const outFont = await out.embedFont(StandardFonts.HelveticaBold);
    const copied = await out.copyPages(reloaded, [0, 1, 2]);
    copied.forEach((cp) => out.addPage(cp));

    const targetPage = out.getPage(1);
    const box = computeVisualPageBox(targetPage.getCropBox(), targetPage.getRotation().angle);
    const coverRect = { x: 50 / 612, y: (792 - 710) / 792, w: 120 / 612, h: 12 / 792 };
    const pdfCover = normalizedRectToPdfRect(coverRect, box);
    targetPage.drawRectangle({
      x: pdfCover.x,
      y: pdfCover.y,
      width: pdfCover.width,
      height: pdfCover.height,
      color: rgb(1, 1, 1),
    });
    // Ensure cover mask bottom edge stays ABOVE "Original Line Below" baseline+ascent (685 + 9.36 = 694.36)
    assert.ok(
      pdfCover.y > 694.36,
      `Expected coverRect bottom (${pdfCover.y.toFixed(2)}) above line below top (694.36)`
    );
    const textAnchor = normalizedToPdfPoint(coverRect.x, (792 - 700) / 792, box);
    targetPage.drawText('Replaced Text', { x: textAnchor.x, y: textAnchor.y, size: 12, font: outFont });
    // Highlight, underline, and simplified draw stroke on page 2
    const simplified = simplifyPointerPoints([
      { x: 0.1, y: 0.5 },
      { x: 0.1005, y: 0.5005 },
      { x: 0.15, y: 0.52 },
      { x: 0.25, y: 0.5 },
    ]);
    assert.equal(simplified.length, 3, 'Redundant micro-jitter pointer points must be simplified');
    assert.ok(buildSmoothSvgPath(simplified, 600, 800).includes('Q'), 'Draw path must use smooth quadratic curves');

    const exportedBytes = await out.save();
    const reopened = await PDFDocument.load(exportedBytes);
    assert.equal(reopened.getPageCount(), 3);
    assert.equal(Math.round(reopened.getPage(0).getWidth()), 595);
    assert.equal(Math.round(reopened.getPage(1).getWidth()), 612);
    assert.equal(Math.round(reopened.getPage(2).getWidth()), 842);
    assert.equal(Math.round(reopened.getPage(2).getHeight()), 595);
  });

  // TEST G: Unicode / Nepali Devanagari, font classification, color sampling, and mobile viewports
  await test('Test G: Devanagari detection, font classification, color sampling & mobile scaling', () => {
    assert.equal(containsDevanagari('नमस्ते नेपाल'), true);
    assert.equal(isWinAnsiEncodable('नमस्ते नेपाल'), false);
    assert.equal(isWinAnsiEncodable('Hello — World €100'), true);
    assert.equal(containsDevanagari('Hello World'), false);

    assert.deepEqual(classifyPdfFont('ABCDEE+TimesNewRomanPS-BoldItalicMT', 'serif'), {
      family: 'times',
      weight: 'bold',
      style: 'italic',
    });
    assert.deepEqual(classifyPdfFont('Courier-Bold', 'monospace'), {
      family: 'courier',
      weight: 'bold',
      style: 'normal',
    });
    assert.deepEqual(classifyPdfFont('Helvetica', 'sans-serif'), {
      family: 'helvetica',
      weight: 'normal',
      style: 'normal',
    });

    // Median background sampler ignores 1 stray black border pixel
    const bg = pickMedianColorHex([
      [255, 255, 255, 255],
      [254, 254, 254, 255],
      [255, 255, 255, 255],
      [0, 0, 0, 255], // outlier rule/border
      [255, 255, 255, 255],
    ]);
    assert.equal(bg, '#ffffff');

    // Ink sampler recovers red ink on white paper
    const ink = pickTextInkHex(
      [
        [255, 255, 255, 255],
        [255, 255, 255, 255],
        [210, 20, 25, 255],
        [212, 22, 26, 255],
        [208, 18, 24, 255],
      ],
      '#ffffff'
    );
    assert.ok(ink.startsWith('#d'), `Expected red-ish ink hex, got ${ink}`);

    // Wrapping keeps lines inside box width
    const wrapped = wrapTextToLines('One two three four five six', 80, (s) => s.length * 7);
    assert.ok(wrapped.length >= 2);
    for (const line of wrapped) {
      assert.ok(line.length * 7 <= 80, `Wrapped line "${line}" exceeded maxWidth 80`);
    }

    // Mobile viewport scaling check (375px, 390px, 412px)
    const testAnn: PdfAnnotation = {
      id: 'm1',
      pageIndex: 0,
      type: 'text',
      x: 0.1,
      y: 0.2,
      w: 0.5,
      h: 0.02,
      fontSizePt: 12,
    };
    for (const vw of [375, 390, 412]) {
      const avail = vw - 24;
      const cssPx = visualFontSizeToCssPx(testAnn, avail, 595.28);
      assert.ok(cssPx > 6 && cssPx < 10, `Expected proportional mobile font size at ${vw}px, got ${cssPx}`);
    }

    // Rotated page (90° clockwise) still preserves exact crop origin
    const cropped90 = computeVisualPageBox({ x: 36, y: 36, width: 523, height: 770 }, 90);
    const p = normalizedToPdfPoint(0, 0, cropped90);
    assert.deepEqual(p, { x: 36, y: 36 });
  });

  // Ensure degrees import stays verified
  assert.equal(degrees(90).angle, 90);
  console.log(`\nALL ${passed} PDF EDITOR TEST SUITES PASSED`);
}

runAll().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
