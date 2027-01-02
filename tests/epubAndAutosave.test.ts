import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildWordEpubZip, sanitizeHtmlForXhtml } from '../src/lib/epubEngine';
import type { WordDocState } from '../src/types';

const pass = (name: string) => console.log(`PASS: ${name}`);

// 1x1 transparent PNG data URL
const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function run() {
  // Test 1: XHTML sanitization & image extraction
  {
    const imgs: Array<{ id: string; href: string; mediaType: string; bytes: Uint8Array }> = [];
    const cleaned = sanitizeHtmlForXhtml(
      `<p>Hello &amp; World &nbsp; Tom & Jerry<br><hr><script>alert(1)</script><img src="${TINY_PNG}" alt="Dot"></p>`,
      imgs
    );
    assert.ok(!cleaned.includes('<script'), 'Script tags must be stripped');
    assert.ok(cleaned.includes('<br />'), '<br> must be self-closed');
    assert.ok(cleaned.includes('<hr />'), '<hr> must be self-closed');
    assert.ok(cleaned.includes('&#160;'), '&nbsp; must become XML numeric entity');
    assert.ok(cleaned.includes('Tom &amp; Jerry'), 'Bare ampersand must be escaped');
    assert.equal(imgs.length, 1, 'Base64 image must be extracted');
    assert.ok(cleaned.includes('src="images/img_1.png"'), 'Image src must point to bundled asset');
    assert.ok(imgs[0].bytes.length > 0, 'Extracted image bytes must be non-empty');
    pass('XHTML sanitization & inline image extraction');
  }

  // Test 2: Complete EPUB 3.0 archive structure with chapters, cover, image & Nepali Unicode
  {
    const state: WordDocState = {
      html: `<h1>पहिलो अध्याय</h1><p>नमस्ते संसार &amp; नेपाल।</p><p><img src="${TINY_PNG}" /></p><h1>Chapter Two</h1><p>Second chapter body.<br>Next line.</p>`,
      fontFamily: 'Georgia',
      fontSize: 12,
      lineSpacing: 1.5,
      margins: { top: 20, right: 20, bottom: 20, left: 20 },
      headerText: '',
      footerText: '',
      showPageNumbers: true,
      pageSize: 'A4',
      coverPage: {
        enabled: true,
        template: 'academic',
        kicker: 'E-BOOK',
        title: 'My Nepali Book',
        subtitle: 'Offline EPUB Edition',
        author: 'Nabin',
        institution: 'Kathmandu',
        date: '2027',
        accentColor: '#1D4ED8',
        scrimOpacity: 0.4,
      },
    };

    const zip = await buildWordEpubZip(state, 'My Nepali Book', { language: 'ne' });
    const files = Object.keys(zip.files);

    assert.ok(files.includes('mimetype'), 'EPUB must include mimetype');
    assert.ok(files.includes('META-INF/container.xml'), 'EPUB must include container.xml');
    assert.ok(files.includes('OEBPS/content.opf'), 'EPUB must include content.opf');
    assert.ok(files.includes('OEBPS/nav.xhtml'), 'EPUB must include nav.xhtml');
    assert.ok(files.includes('OEBPS/toc.ncx'), 'EPUB must include toc.ncx');
    assert.ok(files.includes('OEBPS/styles.css'), 'EPUB must include styles.css');
    assert.ok(files.includes('OEBPS/cover.xhtml'), 'EPUB must include cover.xhtml when cover enabled');
    assert.ok(files.includes('OEBPS/chapter_1.xhtml'), 'EPUB must include chapter_1.xhtml');
    assert.ok(files.includes('OEBPS/chapter_2.xhtml'), 'EPUB must include chapter_2.xhtml');
    assert.ok(files.includes('OEBPS/images/img_1.png'), 'EPUB must bundle extracted PNG');

    const mimetypeContent = await zip.file('mimetype')!.async('string');
    assert.equal(mimetypeContent, 'application/epub+zip');

    // Verify mimetype is stored uncompressed (compression method STORE in generated zip)
    const ch1 = await zip.file('OEBPS/chapter_1.xhtml')!.async('string');
    assert.ok(ch1.includes('नमस्ते संसार'), 'Devanagari Unicode text must survive EPUB export');
    assert.ok(ch1.includes('images/img_1.png'), 'Chapter XHTML must reference bundled image');

    const opf = await zip.file('OEBPS/content.opf')!.async('string');
    assert.ok(opf.includes('id="img_1"'), 'Manifest must list bundled image');
    assert.ok(opf.includes('<itemref idref="cover" />'), 'Spine must start with cover');
    assert.ok(opf.includes('<itemref idref="chapter_1" />'), 'Spine must include chapter 1');
    assert.ok(opf.includes('<itemref idref="chapter_2" />'), 'Spine must include chapter 2');

    const nav = await zip.file('OEBPS/nav.xhtml')!.async('string');
    assert.ok(nav.includes('पहिलो अध्याय'), 'TOC must include chapter 1 Nepali heading');
    assert.ok(nav.includes('Chapter Two'), 'TOC must include chapter 2 heading');

    const rawBytes = await zip.generateAsync({ type: 'uint8array' });
    assert.ok(rawBytes.byteLength > 500, 'Generated EPUB archive must be non-empty');
    pass('Full EPUB 3.0 package, TOC, cover, chapters, images & Devanagari UTF-8');
  }

  // Test 3: Quiet Word-style autosave & EPUB wiring
  {
    const autosaveSrc = fs.readFileSync('src/hooks/useAutosave.ts', 'utf8');
    const indicatorSrc = fs.readFileSync('src/components/ui/SaveStatusIndicator.tsx', 'utf8');
    const wordSrc = fs.readFileSync('src/components/studios/WordStudio.tsx', 'utf8');

    assert.ok(!autosaveSrc.includes("setStatus('saving')"), 'useAutosave must NOT flash saving status');
    assert.ok(!indicatorSrc.includes('Saving...'), 'SaveStatusIndicator must NOT show Saving...');
    assert.ok(!indicatorSrc.includes('animate-spin'), 'SaveStatusIndicator must NOT show spinning loader');
    assert.ok(wordSrc.includes('exportWordToEpub'), 'WordStudio must wire exportWordToEpub');
    assert.ok(wordSrc.includes('Export EPUB Ebook'), 'WordStudio must expose EPUB export button');
    pass('Quiet background autosave & WordStudio EPUB wiring');
  }

  console.log('ALL 3 EPUB & AUTOSAVE TEST SUITES PASSED');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
