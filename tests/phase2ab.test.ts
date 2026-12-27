import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { PDFDocument, PDFDict, PDFName } from 'pdf-lib';
import {
  applyStyleToRange,
  getPlainTextFromRuns,
  getStyleAtRange,
  normalizeRuns,
  reconcileTextEditWithRuns,
  resolveRunsWithDefaults,
  wrapRichLines,
} from '../src/lib/richText';
import {
  ASSET_PREFIX,
  collectAssetRefsFromValue,
  dehydrateImagesDeep,
  hydrateImagesDeep,
} from '../src/lib/assetDedup';
import {
  TRASH_RETENTION_LABEL,
  TRASH_RETENTION_MS,
  formatTimeRemaining,
  isQuotaExceededError,
} from '../src/lib/utils';
import { exportSlidesToPdf, exportSlidesToPptx } from '../src/lib/pptxEngine';
import { MAX_AUTO_VERSIONS } from '../src/lib/db';
import type { RichTextRun, SlidesDocState } from '../src/types';

async function runTests() {
  let passed = 0;
  const test = async (name: string, fn: () => Promise<void> | void) => {
    try {
      await fn();
      passed++;
      console.log(`PASS  ${name}`);
    } catch (err) {
      console.error(`FAIL  ${name}`);
      throw err;
    }
  };

  // 1. Rich-text per-character selection formatting
  await test('applyStyleToRange modifies ONLY selected characters and keeps untouched styles', () => {
    const base = { bold: false, italic: false, color: '#111827', fontSize: 16 };
    const initial: RichTextRun[] = [{ text: 'Hello World Again', ...base }];

    const afterBold = applyStyleToRange(initial, 6, 11, { bold: true }, base);
    assert.equal(getPlainTextFromRuns(afterBold), 'Hello World Again');
    assert.equal(afterBold.length, 3);
    assert.equal(Boolean(afterBold[0].bold), false);
    assert.equal(afterBold[0].text, 'Hello ');
    assert.equal(afterBold[1].bold, true);
    assert.equal(afterBold[1].text, 'World');
    assert.equal(Boolean(afterBold[2].bold), false);
    assert.equal(afterBold[2].text, ' Again');

    const afterColorSize = applyStyleToRange(
      afterBold,
      12,
      17,
      { color: '#DC2626', fontSize: 28, italic: true },
      base
    );
    assert.equal(afterColorSize[0].color, '#111827');
    assert.equal(afterColorSize[1].bold, true);
    assert.equal(afterColorSize[1].color, '#111827');
    assert.equal(afterColorSize[1].fontSize, 16);
    const lastRun = afterColorSize[afterColorSize.length - 1];
    assert.equal(lastRun.text, 'Again');
    assert.equal(lastRun.color, '#DC2626');
    assert.equal(lastRun.fontSize, 28);
    assert.equal(lastRun.italic, true);

    const styleMid = getStyleAtRange(afterColorSize, 6, 11, base);
    assert.equal(styleMid.bold, true);
    assert.equal(styleMid.color, '#111827');
  });

  // 2. Typing new text inherits active style without corrupting neighbors
  await test('reconcileTextEditWithRuns gives newly typed characters the pending style', () => {
    const base = { bold: false, italic: false, color: '#0F172A', fontSize: 18 };
    const before = applyStyleToRange([{ text: 'Hi there', ...base }], 0, 2, { bold: true }, base);
    const after = reconcileTextEditWithRuns(before, 'Hi big there', {
      bold: false,
      italic: true,
      color: '#2563EB',
      fontSize: 24,
    });
    assert.equal(getPlainTextFromRuns(after), 'Hi big there');
    assert.equal(after[0].text, 'Hi');
    assert.equal(after[0].bold, true);
    const bigRun = after.find((r) => r.text.includes('big'));
    assert.ok(bigRun, 'Expected inserted text run');
    assert.equal(bigRun.italic, true);
    assert.equal(bigRun.color, '#2563EB');
    assert.equal(bigRun.fontSize, 24);
    const tailRun = after.find((r) => r.text.includes('there'));
    assert.ok(tailRun);
    assert.equal(Boolean(tailRun.italic), false);
    assert.equal(tailRun.fontSize, 18);
  });

  // 3. Adjacent identical runs merge cleanly & wrapRichLines preserves mixed styles
  await test('normalizeRuns merges identical neighbors and wrapRichLines wraps mixed runs', () => {
    const merged = normalizeRuns([
      { text: 'He', bold: true, color: '#000000', fontSize: 14 },
      { text: 'llo', bold: true, color: '#000000', fontSize: 14 },
      { text: '!', bold: false, color: '#FF0000', fontSize: 20 },
    ]);
    assert.equal(merged.length, 2);
    assert.equal(merged[0].text, 'Hello');

    const resolved = resolveRunsWithDefaults(merged, 'Hello!', {
      bold: false,
      italic: false,
      color: '#000000',
      fontSize: 14,
    });
    const wrapped = wrapRichLines(
      resolved,
      100,
      (txt, run) => txt.length * (run.fontSize || 14) * 0.55
    );
    assert.ok(wrapped.length >= 1);
    assert.equal(
      wrapped.map((l) => l.runs.map((r) => r.text).join('')).join(''),
      'Hello!'
    );
    const allWrapped = wrapped.flatMap((l) => l.runs);
    assert.ok(allWrapped.some((r) => r.color === '#FF0000' && r.fontSize === 20));
  });

  // 4. PPTX & PDF export preserve per-run formatting
  await test('exportSlidesToPptx and exportSlidesToPdf preserve mixed-style rich text runs', async () => {
    const deck: SlidesDocState = {
      template: 'minimal',
      aspectRatio: '16:9',
      slides: [
        {
          id: 's1',
          background: '#FFFFFF',
          elements: [
            {
              id: 't1',
              type: 'text',
              x: 10,
              y: 15,
              w: 80,
              h: 25,
              text: 'Normal Bold Red',
              fontSize: 24,
              fontWeight: 'normal',
              fontStyle: 'normal',
              color: '#111827',
              textAlign: 'left',
              runs: [
                { text: 'Normal ', bold: false, italic: false, color: '#111827', fontSize: 20 },
                { text: 'Bold ', bold: true, italic: false, color: '#111827', fontSize: 24 },
                { text: 'Red', bold: false, italic: true, color: '#DC2626', fontSize: 32 },
              ],
            },
          ],
        },
      ],
    };

    const pptxBlob = await exportSlidesToPptx(deck, 'Rich Runs Test');
    const zip = await JSZip.loadAsync(await pptxBlob.arrayBuffer());
    const slideXml = await zip.file('ppt/slides/slide1.xml')?.async('text');
    assert.ok(slideXml, 'Expected ppt/slides/slide1.xml');
    assert.ok(slideXml.includes('Normal '), 'Missing normal run text');
    assert.ok(slideXml.includes('Bold '), 'Missing bold run text');
    assert.ok(slideXml.includes('Red'), 'Missing red italic run text');
    assert.ok(slideXml.includes('b="1"'), 'Expected bold run attribute b="1"');
    assert.ok(slideXml.includes('i="1"'), 'Expected italic run attribute i="1"');
    assert.ok(slideXml.includes('DC2626'), 'Expected red srgbClr DC2626');
    // Stage 32px * 0.75 = 24pt = 2400 hundredths of a point
    assert.ok(slideXml.includes('sz="2400"'), 'Expected scaled run font size sz="2400"');

    const pdfBytes = await exportSlidesToPdf(deck);
    const pdf = await PDFDocument.load(pdfBytes);
    assert.equal(pdf.getPageCount(), 1);
    const baseFonts = new Set<string>();
    for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
      if (obj instanceof PDFDict) {
        const bf = obj.get(PDFName.of('BaseFont'));
        if (bf) baseFonts.add(bf.toString());
      }
    }
    assert.ok(
      Array.from(baseFonts).some((f) => f.includes('Bold')),
      `Expected embedded bold font, got: ${Array.from(baseFonts).join(', ')}`
    );
    assert.ok(
      Array.from(baseFonts).some((f) => f.includes('Oblique') || f.includes('Italic')),
      `Expected embedded italic font, got: ${Array.from(baseFonts).join(', ')}`
    );
  });

  // 5. Content-addressed image deduplication
  await test('dehydrateImagesDeep stores duplicate images once and hydrateImagesDeep restores them', async () => {
    const store = new Map<string, string>();
    const dupImg = 'data:image/png;base64,' + 'A'.repeat(700);
    const uniqueImg = 'data:image/jpeg;base64,' + 'B'.repeat(700);

    const payload = {
      thumb: dupImg,
      nested: [{ img: dupImg }, { img: uniqueImg }],
      html: `<p>Pic:</p><img src="${dupImg}" /><img src="${uniqueImg}" />`,
    };

    const dehydrated = await dehydrateImagesDeep(payload, async (hash, dataUrl) => {
      store.set(hash, dataUrl);
    });

    assert.equal(store.size, 2, 'Duplicate image must be stored only once');
    assert.ok(dehydrated.thumb.startsWith(ASSET_PREFIX));
    assert.equal(dehydrated.thumb, dehydrated.nested[0].img);
    assert.notEqual(dehydrated.nested[0].img, dehydrated.nested[1].img);
    assert.ok(!dehydrated.html.includes('AAAA'), 'HTML data URL should be replaced with asset ref');

    const refs = new Set<string>();
    collectAssetRefsFromValue(dehydrated, refs);
    assert.equal(refs.size, 2, 'Should collect both referenced hashes including HTML src');

    const restored = await hydrateImagesDeep(dehydrated, async (hash) => store.get(hash) ?? null);
    assert.equal(restored.thumb, dupImg);
    assert.equal(restored.nested[0].img, dupImg);
    assert.equal(restored.nested[1].img, uniqueImg);
    assert.equal(restored.html, payload.html);
  });

  // 6. Trash retention & quota error helpers
  await test('trash retention constants, countdown formatting, quota detection, and MAX_AUTO_VERSIONS', () => {
    assert.equal(MAX_AUTO_VERSIONS, 5);
    assert.equal(TRASH_RETENTION_MS['24h'], 24 * 60 * 60 * 1000);
    assert.equal(TRASH_RETENTION_MS['3d'], 3 * 24 * 60 * 60 * 1000);
    assert.equal(TRASH_RETENTION_MS['7d'], 7 * 24 * 60 * 60 * 1000);
    assert.equal(TRASH_RETENTION_MS['30d'], 30 * 24 * 60 * 60 * 1000);
    assert.equal(TRASH_RETENTION_LABEL['30d'], '30 days');
    assert.equal(formatTimeRemaining(5 * 60 * 60 * 1000), '5h left');
    assert.equal(formatTimeRemaining(4 * 24 * 60 * 60 * 1000), '4d left');
    assert.equal(formatTimeRemaining(-1000), 'Scheduled for removal');

    const err = new Error('Storage quota exceeded');
    err.name = 'QuotaExceededError';
    assert.equal(isQuotaExceededError(err), true);
    assert.equal(isQuotaExceededError({ code: 22 }), true);
    assert.equal(isQuotaExceededError(new Error('Network offline')), false);
  });

  // 7. UI & backup wiring verification
  await test('studios, trash notice, storage breakdown, and backups are wired cleanly', () => {
    const root = process.cwd();
    const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

    const word = read('src/components/studios/WordStudio.tsx');
    assert.ok(word.includes('FontSize'), 'WordStudio must register TipTap FontSize');
    assert.ok(word.includes('setFontSize'), 'WordStudio must call setFontSize on selection');
    assert.ok(word.includes('quotaExceeded'), 'WordStudio must handle quota recovery banner');

    const slides = read('src/components/studios/SlidesStudio.tsx');
    assert.ok(slides.includes('RichTextRunEditor'), 'SlidesStudio must use RichTextRunEditor');
    assert.ok(slides.includes('onPointerDown'), 'SlidesStudio must preserve selection on touch');
    assert.ok(slides.includes('quotaExceeded'), 'SlidesStudio must handle quota recovery banner');

    const pdf = read('src/components/studios/PdfStudio.tsx');
    assert.ok(pdf.includes('RichTextRunEditor'), 'PdfStudio must use RichTextRunEditor');
    assert.ok(pdf.includes('quotaExceeded'), 'PdfStudio must handle quota recovery banner');

    const dash = read('src/components/Dashboard.tsx');
    assert.ok(dash.includes('Auto-empty notice'), 'Dashboard must show visible trash notice');
    assert.ok(dash.includes('TRASH_RETENTION_LABEL'), 'Dashboard must reflect active retention');

    const settings = read('src/components/SettingsView.tsx');
    assert.ok(settings.includes('getStorageBreakdown'), 'SettingsView must show per-doc storage');
    assert.ok(settings.includes('trashRetention'), 'SettingsView must let users choose retention');

    const backup = read('src/lib/backupEngine.ts');
    assert.ok(backup.includes("db.getAll('assets')"), 'Backup must export deduplicated assets');
    assert.ok(backup.includes("startsWith('assets/')"), 'Restore must restore deduplicated assets');
  });

  console.log(`\nALL ${passed} PHASE 2 A/B TESTS PASSED`);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
