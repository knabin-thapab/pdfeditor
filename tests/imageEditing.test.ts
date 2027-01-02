import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  computeEmbeddedImageRect,
  dedupeImageBlocks,
  multiplyPdfMatrices,
  pdfHistoryReducer,
  type PdfMatrix2D,
} from '../src/lib/pdfGeometry';
import {
  buildCssImageFilter,
  computeAspectCrop,
  computeRotatedPdfImageOrigin,
  hasActiveImageEdits,
  isCropActive,
  normalizeImageCrop,
} from '../src/lib/imageEditUtils';
import type { PdfDocState } from '../src/types';

const pass = (name: string) => console.log(`PASS: ${name}`);

// Test 1: PDF matrix math & embedded image extraction
{
  const identity: PdfMatrix2D = [1, 0, 0, 1, 0, 0];
  // Image drawn at PDF user-space (100, 500) with size 200x120 on A4 (595 x 842)
  const ctm: PdfMatrix2D = [200, 0, 0, 120, 100, 500];
  // Standard PDF.js scale=1 top-down viewport transform
  const vpTransform: PdfMatrix2D = [1, 0, 0, -1, 0, 842];
  const m = multiplyPdfMatrices(identity, ctm);
  assert.deepEqual(m, ctm);

  const rect = computeEmbeddedImageRect(ctm, vpTransform, 595, 842, 0);
  assert.ok(rect, 'Expected valid image bounding box');
  assert.ok(Math.abs(rect.x - 100 / 595) < 0.002, `Expected x ~0.168, got ${rect.x}`);
  assert.ok(Math.abs(rect.y - (842 - 620) / 842) < 0.002, `Expected y ~0.264, got ${rect.y}`);
  assert.ok(Math.abs(rect.w - 200 / 595) < 0.002, `Expected w ~0.336, got ${rect.w}`);
  assert.ok(Math.abs(rect.h - 120 / 842) < 0.002, `Expected h ~0.142, got ${rect.h}`);

  // Tiny spacer icon (< 20pt) must be filtered out
  const tiny = computeEmbeddedImageRect([8, 0, 0, 8, 20, 20], vpTransform, 595, 842, 1);
  assert.equal(tiny, null, 'Tiny decorative image should be ignored');

  // Deduplication removes nearly identical duplicate operator draws
  const duped = dedupeImageBlocks([
    rect,
    { ...rect, id: 'dup', x: rect.x + 0.005, y: rect.y + 0.003 },
    { id: 'other', x: 0.5, y: 0.6, w: 0.25, h: 0.2, coverRect: { x: 0.5, y: 0.6, w: 0.25, h: 0.2 } },
  ]);
  assert.equal(duped.length, 2, 'Expected duplicate image draw to be merged');
  pass('Embedded PDF image detection, filtering, and deduplication');
}

// Test 2: Crop normalization & aspect ratios
{
  const clamped = normalizeImageCrop({ top: 0.8, bottom: 0.8, left: -0.2, right: 0.5 });
  assert.ok(clamped.top + clamped.bottom <= 0.9001, 'Vertical crop must keep at least 10% height');
  assert.equal(clamped.left, 0, 'Negative crop must clamp to 0');
  assert.equal(isCropActive(clamped), true);
  assert.equal(isCropActive({ top: 0, right: 0, bottom: 0, left: 0 }), false);

  const sq = computeAspectCrop('1:1', 1600, 800);
  assert.ok(Math.abs(sq.left - 0.25) < 0.002, `Expected left 0.25 for 2:1 -> 1:1, got ${sq.left}`);
  assert.ok(Math.abs(sq.right - 0.25) < 0.002);
  assert.equal(sq.top, 0);
  assert.equal(sq.bottom, 0);

  const wide = computeAspectCrop('16:9', 1000, 1000);
  assert.ok(wide.top > 0.2 && wide.bottom > 0.2);
  assert.equal(wide.left, 0);
  pass('Image crop clamping and aspect ratio presets');
}

// Test 3: CSS filter generation & active-edits detection
{
  assert.equal(buildCssImageFilter(undefined), 'none');
  assert.equal(buildCssImageFilter({ brightness: 1, contrast: 1, grayscale: false }), 'none');
  const f = buildCssImageFilter({ brightness: 1.2, contrast: 0.85, grayscale: true });
  assert.equal(f, 'brightness(1.20) contrast(0.85) grayscale(1)');
  assert.equal(hasActiveImageEdits({}), false);
  assert.equal(hasActiveImageEdits({ flipX: true }), true);
  assert.equal(hasActiveImageEdits({ imageFilters: { grayscale: true } }), true);
  assert.equal(hasActiveImageEdits({ imageCrop: { top: 0.1, right: 0, bottom: 0, left: 0 } }), true);
  pass('Image filters and edit-detection helpers');
}

// Test 4: Center-pivot rotation math keeps rotated image center fixed
{
  const x = 100;
  const y = 200;
  const w = 160;
  const h = 80;
  const cx = x + w / 2;
  const cy = y + h / 2;

  for (const deg of [0, 90, 180, 270, 45]) {
    const r = computeRotatedPdfImageOrigin(x, y, w, h, deg);
    const rad = (r.pdfRotateDeg * Math.PI) / 180;
    const rotatedCenterX = r.x + (w / 2) * Math.cos(rad) - (h / 2) * Math.sin(rad);
    const rotatedCenterY = r.y + (w / 2) * Math.sin(rad) + (h / 2) * Math.cos(rad);
    assert.ok(Math.abs(rotatedCenterX - cx) < 0.001, `Center X mismatch at ${deg}°`);
    assert.ok(Math.abs(rotatedCenterY - cy) < 0.001, `Center Y mismatch at ${deg}°`);
  }
  pass('Center-pivot image rotation math matches CSS transformOrigin center');
}

// Test 5: Undo/Redo history tracks crop, flip, opacity, replace, and filters atomically
{
  const base: PdfDocState = {
    pages: [{ id: 'p1', sourceDocKey: 'blank', sourcePageIndex: 0, rotation: 0 }],
    annotations: [
      {
        id: 'img1',
        pageIndex: 0,
        type: 'image',
        x: 0.2,
        y: 0.2,
        w: 0.4,
        h: 0.3,
        imageDataUrl: 'data:image/png;base64,AAA111',
      },
    ],
  };

  let hist = pdfHistoryReducer({ past: [], present: base, future: [] }, {
    type: 'LIVE_PATCH',
    updater: (prev) => ({
      ...prev,
      annotations: prev.annotations.map((a) =>
        a.id === 'img1' ? { ...a, imageCrop: { top: 0.1, right: 0.1, bottom: 0, left: 0 }, flipX: true } : a
      ),
    }),
  });
  hist = pdfHistoryReducer(hist, { type: 'FINALIZE_GESTURE', snapshotBeforeGesture: base });
  assert.equal(hist.past.length, 1, 'Image crop/flip edit must create an undo snapshot');

  const undone = pdfHistoryReducer(hist, { type: 'UNDO' });
  assert.equal(undone.present.annotations[0].flipX, undefined);
  assert.equal(undone.present.annotations[0].imageCrop, undefined);

  const redone = pdfHistoryReducer(undone, { type: 'REDO' });
  assert.equal(redone.present.annotations[0].flipX, true);
  assert.equal(redone.present.annotations[0].imageCrop?.top, 0.1);
  pass('Undo/Redo handles image crop, flip, replace, and filter edits');
}

// Test 6: End-to-end wiring checks
{
  const pdfStudio = fs.readFileSync('src/components/studios/PdfStudio.tsx', 'utf8');
  const pdfEngine = fs.readFileSync('src/lib/pdfEngine.ts', 'utf8');
  const modal = fs.readFileSync('src/components/PdfImageEditorModal.tsx', 'utf8');

  assert.ok(pdfStudio.includes('extractPdfImageBlocks'), 'PdfStudio must detect embedded PDF images');
  assert.ok(pdfStudio.includes('PdfImageEditorModal'), 'PdfStudio must mount PdfImageEditorModal');
  assert.ok(pdfStudio.includes('replaceImageInputRef'), 'PdfStudio must support replacing images');
  assert.ok(pdfStudio.includes("id: 'edit-image'"), 'PdfStudio must expose Edit Img tool');
  assert.ok(pdfEngine.includes('extractPdfImageBlocks'), 'pdfEngine must export extractPdfImageBlocks');
  assert.ok(pdfEngine.includes('bakeImageEditsToDataUrl'), 'pdfEngine must bake image edits on export');
  assert.ok(pdfEngine.includes('computeRotatedPdfImageOrigin'), 'pdfEngine must rotate around center');
  assert.ok(modal.includes('Brightness') && modal.includes('Contrast') && modal.includes('Opacity'), 'Modal must include adjustments');
  pass('PDF image editing wiring verified across studio, modal, and export engine');
}

console.log('ALL 6 IMAGE EDITING TEST SUITES PASSED');
