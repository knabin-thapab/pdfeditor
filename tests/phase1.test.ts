import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { PDFDocument } from 'pdf-lib';
import {
  PPTX_PT_PER_STAGE_PX,
  SLIDE_STAGE_HEIGHT,
  SLIDE_STAGE_WIDTH,
  computeAlignedLineX,
  computeRotatedCenterOrigin,
  exportSlidesToPdf,
  exportSlidesToPptx,
  rotatePointAroundCenter,
} from '../src/lib/pptxEngine';
import { containsDevanagari, isWinAnsiEncodable, wrapTextToLines } from '../src/lib/pdfGeometry';
import type { SlidesDocState } from '../src/types';

async function runPhase1Tests() {
  // 1. Verify Noto Sans Devanagari font is bundled locally for offline use
  const fontDir = path.resolve('node_modules/@fontsource/noto-sans-devanagari/files');
  assert.ok(fs.existsSync(fontDir), 'Noto Sans Devanagari font directory must exist locally');
  const woff2Files = fs.readdirSync(fontDir).filter((f) => f.includes('devanagari') && f.endsWith('.woff2'));
  assert.ok(
    woff2Files.some((f) => f.includes('400')) && woff2Files.some((f) => f.includes('700')),
    'Must bundle both 400 and 700 weights of Noto Sans Devanagari'
  );
  const mainTsx = fs.readFileSync(path.resolve('src/main.tsx'), 'utf8');
  assert.ok(
    mainTsx.includes('@fontsource/noto-sans-devanagari/devanagari-400.css') &&
      mainTsx.includes('@fontsource/noto-sans-devanagari/devanagari-700.css'),
    'src/main.tsx must import local Noto Sans Devanagari 400 & 700 CSS'
  );
  const coverEngine = fs.readFileSync(path.resolve('src/lib/coverPdfEngine.ts'), 'utf8');
  assert.ok(
    !coverEngine.includes('${DEVANAGARI_FONT_FAMILY}'),
    'coverPdfEngine.ts must not contain uninterpolated ${DEVANAGARI_FONT_FAMILY}'
  );
  console.log('✓ Test 1: Local Noto Sans Devanagari font bundling verified');

  // 2. Verify Devanagari detection routes Nepali text through shaped canvas renderer
  const nepaliSamples = [
    'नमस्ते नेपाल',
    'नेपाल सरकार',
    'विद्यालय शिक्षा',
    'प्रविधि तथा विज्ञान',
    'क्षेत्रीय कार्यालय',
    'द्धन्द्ध समाधान',
  ];
  for (const sample of nepaliSamples) {
    assert.equal(containsDevanagari(sample), true, `Must detect Devanagari in: ${sample}`);
    assert.equal(
      isWinAnsiEncodable(sample),
      false,
      `Must treat Nepali text as non-WinAnsi so pdf-lib uses shaped canvas: ${sample}`
    );
  }
  assert.equal(containsDevanagari('Hello World 123'), false);
  assert.equal(isWinAnsiEncodable('Hello World 123!'), true);
  console.log('✓ Test 2: Devanagari detection and canvas fallback routing verified');

  // 3. Verify 960x540 WYSIWYG stage math, alignment, and rotation helpers
  assert.equal(SLIDE_STAGE_WIDTH, 960);
  assert.equal(SLIDE_STAGE_HEIGHT, 540);
  assert.equal(PPTX_PT_PER_STAGE_PX, 0.75);

  assert.equal(computeAlignedLineX(100, 400, 100, 'left'), 100);
  assert.equal(computeAlignedLineX(100, 400, 100, 'center'), 250);
  assert.equal(computeAlignedLineX(100, 400, 100, 'right'), 400);

  // Rotating a rectangle 0 deg keeps bottom-left at (cx - w/2, cy - h/2)
  const unrot = computeRotatedCenterOrigin(200, 100, 80, 40, 0);
  assert.ok(Math.abs(unrot.x - 160) < 1e-6 && Math.abs(unrot.y - 80) < 1e-6);

  // Rotating 90 deg clockwise in CSS = -90 deg in PDF math around center (200, 100)
  // Unrotated bottom-left (-40, -20) rotated by -90 deg becomes (-20, +40) => (180, 140)
  const rot90 = computeRotatedCenterOrigin(200, 100, 80, 40, 90);
  assert.ok(
    Math.abs(rot90.x - 180) < 1e-6 && Math.abs(rot90.y - 140) < 1e-6 && rot90.pdfAngleDeg === -90,
    `Expected (180, 140, -90), got (${rot90.x}, ${rot90.y}, ${rot90.pdfAngleDeg})`
  );

  // Rotating a point 180 deg mirrors across center
  const p180 = rotatePointAroundCenter(100, 100, 150, 120, 180);
  assert.ok(Math.abs(p180.x - 50) < 1e-6 && Math.abs(p180.y - 80) < 1e-6);

  // Word wrap splits long lines accurately
  const wrapped = wrapTextToLines('Alpha Beta Gamma Delta Epsilon Zeta', 100, (s) => s.length * 8);
  assert.ok(wrapped.length >= 3, `Expected >= 3 wrapped lines, got ${wrapped.length}`);
  console.log('✓ Test 3: Stage scale, alignment, center-pivot rotation, and word wrap math verified');

  // 4. Verify exportSlidesToPdf supports line, italic, bold, boldItalic, alignment, rotation, real word wrap
  const deckState: SlidesDocState = {
    template: 'minimal',
    aspectRatio: '16:9',
    slides: [
      {
        id: 's1',
        background: '#FFFFFF',
        elements: [
          {
            id: 'e_rect',
            type: 'rect',
            x: 5,
            y: 5,
            w: 15,
            h: 10,
            fill: '#1D4ED8',
            stroke: '#0F172A',
            strokeWidth: 2,
            rotation: 15,
          },
          {
            id: 'e_ellipse',
            type: 'ellipse',
            x: 75,
            y: 8,
            w: 12,
            h: 16,
            fill: '#10B981',
            stroke: 'transparent',
            strokeWidth: 0,
          },
          {
            id: 'e_line_h',
            type: 'line',
            x: 10,
            y: 25,
            w: 80,
            h: 3,
            stroke: '#EF4444',
            strokeWidth: 4,
            rotation: 0,
          },
          {
            id: 'e_line_rot',
            type: 'line',
            x: 20,
            y: 50,
            w: 60,
            h: 3,
            stroke: '#0F172A',
            strokeWidth: 3,
            rotation: -30,
          },
          {
            id: 'e_left',
            type: 'text',
            x: 8,
            y: 32,
            w: 35,
            h: 20,
            text: 'Left aligned italic text that definitely wraps across multiple lines inside the box.',
            fontSize: 16,
            fontWeight: 'normal',
            fontStyle: 'italic',
            textAlign: 'left',
            color: '#0F172A',
          },
          {
            id: 'e_center',
            type: 'text',
            x: 32,
            y: 56,
            w: 36,
            h: 14,
            text: 'Centered Bold Italic',
            fontSize: 20,
            fontWeight: 'bold',
            fontStyle: 'italic',
            textAlign: 'center',
            color: '#1D4ED8',
            rotation: 10,
          },
          {
            id: 'e_right',
            type: 'text',
            x: 55,
            y: 74,
            w: 38,
            h: 14,
            text: 'Right aligned rotated footer',
            fontSize: 14,
            fontWeight: 'bold',
            textAlign: 'right',
            color: '#334155',
            rotation: -12,
          },
        ],
      },
      {
        id: 's2',
        background: '#0F172A',
        elements: [
          {
            id: 'e_rot90',
            type: 'text',
            x: 40,
            y: 40,
            w: 30,
            h: 12,
            text: 'Rotated 90°',
            fontSize: 18,
            fontWeight: 'bold',
            textAlign: 'center',
            color: '#F8FAFC',
            rotation: 90,
          },
        ],
      },
    ],
  };

  const pdfBytes = await exportSlidesToPdf(deckState);
  assert.ok(pdfBytes.byteLength > 1000, 'Exported PDF must be non-empty');

  const reparsed = await PDFDocument.load(pdfBytes);
  assert.equal(reparsed.getPageCount(), 2, 'PDF must preserve all slides');
  const p0 = reparsed.getPage(0).getSize();
  assert.equal(p0.width, 960, 'PDF page width must match 960 stage px');
  assert.equal(p0.height, 540, 'PDF page height must match 540 stage px');

  // Inspect real pdf-lib Font dictionary (handles object streams cleanly)
  const fontBaseNames = new Set<string>();
  const { PDFDict, PDFName, PDFRawStream } = await import('pdf-lib');
  const zlib = await import('node:zlib');
  for (const [, obj] of reparsed.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFDict) {
      const type = obj.get(PDFName.of('Type'));
      if (type === PDFName.of('Font')) {
        const baseFont = obj.get(PDFName.of('BaseFont'));
        if (baseFont) fontBaseNames.add(baseFont.toString());
      }
    }
  }
  assert.ok(
    fontBaseNames.has('/Helvetica-Oblique') && fontBaseNames.has('/Helvetica-BoldOblique'),
    `PDF must embed Helvetica-Oblique and Helvetica-BoldOblique, found: ${Array.from(fontBaseNames).join(', ')}`
  );
  assert.ok(
    fontBaseNames.has('/Helvetica-Bold'),
    `PDF must embed Helvetica-Bold, found: ${Array.from(fontBaseNames).join(', ')}`
  );

  // Decompress page 0 content stream to verify vector lines, wrapped lines, and rotation operators
  const p0Contents = reparsed.getPage(0).node.Contents();
  let pageStreamText = '';
  const collectStream = (ref: unknown) => {
    const obj = reparsed.context.lookup(ref as never);
    if (obj instanceof PDFRawStream) {
      const filter = obj.dict.get(PDFName.of('Filter'));
      const raw = Buffer.from(obj.contents);
      pageStreamText +=
        filter?.toString() === '/FlateDecode'
          ? zlib.inflateSync(raw).toString('latin1')
          : raw.toString('latin1');
    }
  };
  if (p0Contents && 'asArray' in (p0Contents as object)) {
    for (const r of (p0Contents as { asArray: () => unknown[] }).asArray()) collectStream(r);
  } else if (p0Contents) {
    collectStream(p0Contents);
  }
  assert.ok(pageStreamText.includes(' l\n') || pageStreamText.includes(' l '), 'PDF must draw vector line segments');
  assert.ok(pageStreamText.includes('Tm'), 'PDF must emit text matrix operators for wrapped/rotated text');
  const tjMatches = pageStreamText.match(/Tj|TJ/g) || [];
  assert.ok(tjMatches.length >= 4, `Expected >= 4 text draw ops (with word wrap), got ${tjMatches.length}`);
  console.log('✓ Test 4: exportSlidesToPdf verified (960x540, lines, italic, bold, boldItalic, align, rotation, wrap)');

  // 5. Verify exportSlidesToPptx preserves text, italic, bold, align, rotation, and Devanagari fontFace
  const pptxState: SlidesDocState = {
    template: 'minimal',
    aspectRatio: '16:9',
    slides: [
      {
        id: 'p1',
        background: '#FFFFFF',
        elements: [
          ...deckState.slides[0].elements,
          {
            id: 'e_deva',
            type: 'text',
            x: 10,
            y: 12,
            w: 50,
            h: 12,
            text: 'नमस्ते नेपाल सरकार',
            fontSize: 24,
            fontWeight: 'bold',
            textAlign: 'center',
            color: '#0F172A',
          },
        ],
      },
    ],
  };

  const pptxBlob = await exportSlidesToPptx(pptxState, 'Phase 1 Test Deck');
  const pptxZip = await JSZip.loadAsync(await pptxBlob.arrayBuffer());
  const slide1Xml = await pptxZip.files['ppt/slides/slide1.xml']?.async('text');
  assert.ok(slide1Xml, 'PPTX must contain slide1.xml');
  assert.ok(slide1Xml.includes('Centered Bold Italic'), 'PPTX must include slide text');
  assert.ok(slide1Xml.includes('नमस्ते नेपाल सरकार'), 'PPTX must preserve Nepali Devanagari text');
  assert.ok(slide1Xml.includes('Noto Sans Devanagari'), 'PPTX must set Noto Sans Devanagari fontFace');
  assert.ok(slide1Xml.includes('rot='), 'PPTX must include rotation attribute');
  assert.ok(slide1Xml.includes('i="1"'), 'PPTX must preserve italic formatting');
  assert.ok(slide1Xml.includes('b="1"'), 'PPTX must preserve bold formatting');
  assert.ok(slide1Xml.includes('algn="ctr"') && slide1Xml.includes('algn="r"'), 'PPTX must preserve center/right alignment');
  console.log('✓ Test 5: exportSlidesToPptx verified (Devanagari fontFace, italic, bold, align, rotation)');

  // 6. Verify no studio hides export/import actions behind sm:flex / md:flex
  for (const relPath of [
    'src/components/studios/SlidesStudio.tsx',
    'src/components/studios/WordStudio.tsx',
    'src/components/studios/ImageStudio.tsx',
    'src/components/studios/PdfStudio.tsx',
  ]) {
    const src = fs.readFileSync(path.resolve(relPath), 'utf8');
    assert.ok(
      !src.includes('hidden h-9 items-center gap-1 rounded-lg border') &&
        !src.includes('hidden h-9 items-center gap-1.5 rounded-lg border') &&
        !src.includes('hidden min-h-[38px] items-center'),
      `${relPath} must not hide export/import buttons on 360px screens`
    );
  }
  console.log('✓ Test 6: All 4 studios expose export/import actions on 360px screens');

  console.log('\nALL 6 PHASE 1 TEST SUITES PASSED.');
}

runPhase1Tests().catch((err) => {
  console.error('PHASE 1 TESTS FAILED:', err);
  process.exit(1);
});
