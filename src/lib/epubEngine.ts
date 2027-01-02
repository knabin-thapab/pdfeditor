import JSZip from 'jszip';
import type { WordDocState } from '../types';

function splitHtmlOnPageBreaks(html: string): string[] {
  const parts = (html || '').split(/<div[^>]*data-page-break=["']true["'][^>]*>(?:<\/div>)?/i);
  const nonEmpty = parts.map((p) => p.trim()).filter((p) => p.length > 0);
  return nonEmpty.length > 0 ? nonEmpty : ['<p></p>'];
}

export interface EpubChapter {
  id: string;
  href: string;
  title: string;
  xhtmlBody: string;
}

export interface EpubExportOptions {
  author?: string;
  language?: string;
  identifier?: string;
}

interface ExtractedImageAsset {
  id: string;
  href: string;
  mediaType: string;
  bytes: Uint8Array;
}

function escapeXml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stripTags(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeBase64(b64: string): Uint8Array {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

/**
 * Converts HTML into valid XHTML 1.1 / EPUB 3.0 markup:
 * - strips unsafe script/iframe tags
 * - closes void tags (<br>, <hr>, <img>, <col>)
 * - replaces common HTML named entities (&nbsp;) with numeric entities
 * - extracts embedded data:image/... URLs into OEBPS/images/* files
 */
export function sanitizeHtmlForXhtml(
  rawHtml: string,
  images: ExtractedImageAsset[],
  imageIndexStart = 0
): string {
  let html = (rawHtml || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/&nbsp;/gi, '&#160;')
    .replace(/&mdash;/gi, '&#8212;')
    .replace(/&ndash;/gi, '&#8211;')
    .replace(/&hellip;/gi, '&#8230;')
    .replace(/&rsquo;/gi, '&#8217;')
    .replace(/&lsquo;/gi, '&#8216;')
    .replace(/&rdquo;/gi, '&#8221;')
    .replace(/&ldquo;/gi, '&#8220;')
    .replace(/&copy;/gi, '&#169;')
    .replace(/&reg;/gi, '&#174;')
    .replace(/&trade;/gi, '&#8482;');

  // Ensure stray bare ampersands are XML-safe
  html = html.replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;');

  // Extract inline base64 data images into bundled EPUB image assets
  let imgCounter = imageIndexStart;
  html = html.replace(
    /<img\b([^>]*?)src=(["'])(data:image\/(png|jpeg|jpg|webp|gif);base64,([^"']+))\2([^>]*?)\/?\s*>/gi,
    (_match, before, _q, _fullUrl, rawExt, b64Data, after) => {
      try {
        const extNorm = rawExt.toLowerCase() === 'jpeg' ? 'jpg' : rawExt.toLowerCase();
        const mediaType = extNorm === 'jpg' ? 'image/jpeg' : `image/${extNorm}`;
        const bytes = decodeBase64(b64Data);
        imgCounter += 1;
        const id = `img_${imgCounter}`;
        const href = `images/img_${imgCounter}.${extNorm}`;
        images.push({ id, href, mediaType, bytes });
        const attrs = `${before} src="${href}" ${after}`.replace(/\s+/g, ' ').trim();
        const withAlt = /\balt=/i.test(attrs) ? attrs : `${attrs} alt="Document image"`;
        return `<img ${withAlt} />`;
      } catch {
        return '';
      }
    }
  );

  // Drop non-bundled remote or broken empty <img> tags to keep offline e-readers happy
  html = html.replace(/<img\b(?![^>]*src=["']images\/)[^>]*>/gi, '');

  // Self-close void HTML tags for strict XHTML compliance
  html = html
    .replace(/<br\s*\/?>/gi, '<br />')
    .replace(/<hr\s*\/?>/gi, '<hr />')
    .replace(/<col\b([^>]*?)(?<!\/)>/gi, '<col$1 />');

  // Normalize boolean attributes like contenteditable / colspan without quotes if any
  html = html.replace(/\scontenteditable(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, '');
  html = html.replace(/\sdata-page-break(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, '');

  return html.trim();
}

/**
 * Splits a Word document HTML string into logical EPUB chapters at <h1> headings
 * (or explicit manual page breaks when no headings exist).
 */
export function splitHtmlIntoChapters(
  rawHtml: string,
  fallbackTitle: string,
  images: ExtractedImageAsset[]
): EpubChapter[] {
  const safeHtml = (rawHtml || '').trim() || '<p></p>';
  const h1Regex = /<h1\b[^>]*>([\s\S]*?)<\/h1>/gi;
  const h1Matches: Array<{ index: number; title: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = h1Regex.exec(safeHtml)) !== null) {
    const clean = stripTags(m[1]) || `Chapter ${h1Matches.length + 1}`;
    h1Matches.push({ index: m.index, title: clean });
  }

  const rawSections: Array<{ title: string; html: string }> = [];
  if (h1Matches.length >= 2 || (h1Matches.length === 1 && h1Matches[0].index > 80)) {
    if (h1Matches[0].index > 0) {
      const lead = safeHtml.slice(0, h1Matches[0].index).trim();
      if (stripTags(lead).length > 0 || /<img\b/i.test(lead)) {
        rawSections.push({ title: fallbackTitle || 'Introduction', html: lead });
      }
    }
    for (let i = 0; i < h1Matches.length; i++) {
      const start = h1Matches[i].index;
      const end = i + 1 < h1Matches.length ? h1Matches[i + 1].index : safeHtml.length;
      rawSections.push({ title: h1Matches[i].title, html: safeHtml.slice(start, end) });
    }
  } else {
    const pages = splitHtmlOnPageBreaks(safeHtml);
    if (pages.length > 1) {
      pages.forEach((p: string, idx: number) => {
        const headingMatch = p.match(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i);
        const heading = headingMatch ? stripTags(headingMatch[1]) : '';
        rawSections.push({
          title: heading || (idx === 0 ? fallbackTitle : `Section ${idx + 1}`),
          html: p,
        });
      });
    } else {
      const firstTitle = h1Matches[0]?.title || fallbackTitle || 'Document';
      rawSections.push({ title: firstTitle, html: safeHtml });
    }
  }

  return rawSections.map((sec, idx) => {
    const num = idx + 1;
    const xhtmlBody = sanitizeHtmlForXhtml(sec.html, images, images.length) || '<p></p>';
    return {
      id: `chapter_${num}`,
      href: `chapter_${num}.xhtml`,
      title: sec.title || `Chapter ${num}`,
      xhtmlBody,
    };
  });
}

function buildChapterXhtml(title: string, bodyContent: string, language: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeXml(language)}" lang="${escapeXml(language)}">
<head>
  <meta charset="UTF-8" />
  <title>${escapeXml(title)}</title>
  <link rel="stylesheet" type="text/css" href="styles.css" />
</head>
<body>
${bodyContent}
</body>
</html>`;
}

function buildCoverXhtml(state: WordDocState, docTitle: string, language: string): string {
  const c = state.coverPage;
  const title = c?.title?.trim() || docTitle;
  const kicker = c?.kicker?.trim() || '';
  const subtitle = c?.subtitle?.trim() || '';
  const author = c?.author?.trim() || '';
  const institution = c?.institution?.trim() || '';
  const date = c?.date?.trim() || '';
  const accent = c?.accentColor || '#1D4ED8';

  const body = `  <section class="cover" style="border-top: 6px solid ${escapeXml(accent)};">
    ${kicker ? `<p class="cover-kicker" style="color: ${escapeXml(accent)};">${escapeXml(kicker)}</p>` : ''}
    <h1 class="cover-title">${escapeXml(title)}</h1>
    ${subtitle ? `<p class="cover-subtitle">${escapeXml(subtitle)}</p>` : ''}
    <div class="cover-meta">
      ${author ? `<p><strong>${escapeXml(author)}</strong></p>` : ''}
      ${institution ? `<p>${escapeXml(institution)}</p>` : ''}
      ${date ? `<p>${escapeXml(date)}</p>` : ''}
    </div>
  </section>`;
  return buildChapterXhtml(title, body, language);
}

const EPUB_STYLES_CSS = `body {
  font-family: Georgia, "Times New Roman", "Noto Sans Devanagari", serif;
  line-height: 1.65;
  margin: 1.2em;
  color: #111827;
}
h1, h2, h3, h4 {
  font-family: "Helvetica Neue", Helvetica, Arial, "Noto Sans Devanagari", sans-serif;
  line-height: 1.25;
  margin-top: 1.3em;
  margin-bottom: 0.45em;
  page-break-after: avoid;
}
h1 { font-size: 1.7em; border-bottom: 1px solid #cbd5e1; padding-bottom: 0.2em; }
h2 { font-size: 1.35em; }
h3 { font-size: 1.15em; }
p { margin: 0 0 0.85em 0; }
blockquote {
  margin: 1em 0;
  padding: 0.4em 0.9em;
  border-left: 3px solid #64748b;
  color: #334155;
  font-style: italic;
}
ul, ol { margin: 0.5em 0 0.9em 1.4em; padding: 0; }
li { margin-bottom: 0.3em; }
img { max-width: 100%; height: auto; display: block; margin: 1em auto; }
table { width: 100%; border-collapse: collapse; margin: 1em 0; font-size: 0.95em; }
th, td { border: 1px solid #94a3b8; padding: 0.45em 0.6em; text-align: left; }
th { background-color: #f1f5f9; font-weight: bold; }
.cover { padding: 2.5em 1.5em; text-align: center; }
.cover-kicker { text-transform: uppercase; letter-spacing: 0.12em; font-size: 0.8em; font-weight: bold; }
.cover-title { font-size: 2.1em; border: none; margin: 0.6em 0 0.4em; }
.cover-subtitle { font-size: 1.15em; color: #475569; margin-bottom: 2em; }
.cover-meta { margin-top: 3em; font-size: 0.95em; color: #334155; }
`;

/**
 * Generates a valid, offline-ready EPUB 3.0 archive (with EPUB 2 NCX fallback)
 * directly in the browser using JSZip. Compatible with Kindle, Calibre, Apple Books,
 * Google Play Books, and Android readers like ReadEra.
 */
export async function buildWordEpubZip(
  state: WordDocState,
  docTitle: string,
  options?: EpubExportOptions
): Promise<JSZip> {
  const zip = new JSZip();
  const title = docTitle.trim() || 'Untitled Document';
  const author = options?.author?.trim() || state.coverPage?.author?.trim() || 'Nabin Workspace';
  const language = options?.language?.trim() || 'en';
  const identifier = options?.identifier?.trim() || `urn:uuid:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const modifiedIso = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

  // EPUB spec requires `mimetype` as the FIRST entry, strictly UNCOMPRESSED
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });

  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml" />
  </rootfiles>
</container>`
  );

  zip.file('OEBPS/styles.css', EPUB_STYLES_CSS);

  const images: ExtractedImageAsset[] = [];
  const chapters = splitHtmlIntoChapters(state.html, title, images);
  const hasCover = Boolean(state.coverPage?.enabled);

  if (hasCover) {
    zip.file('OEBPS/cover.xhtml', buildCoverXhtml(state, title, language));
  }

  for (const ch of chapters) {
    zip.file(`OEBPS/${ch.href}`, buildChapterXhtml(ch.title, ch.xhtmlBody, language));
  }

  for (const img of images) {
    zip.file(`OEBPS/${img.href}`, img.bytes);
  }

  const navItems = [
    ...(hasCover ? [{ title: 'Cover', href: 'cover.xhtml' }] : []),
    ...chapters.map((c) => ({ title: c.title, href: c.href })),
  ];

  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeXml(language)}" lang="${escapeXml(language)}">
<head>
  <meta charset="UTF-8" />
  <title>Table of Contents</title>
  <link rel="stylesheet" type="text/css" href="styles.css" />
</head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>Contents</h1>
    <ol>
${navItems.map((it) => `      <li><a href="${it.href}">${escapeXml(it.title)}</a></li>`).join('\n')}
    </ol>
  </nav>
</body>
</html>`;
  zip.file('OEBPS/nav.xhtml', navXhtml);

  const tocNcx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="${escapeXml(identifier)}" />
    <meta name="dtb:depth" content="1" />
    <meta name="dtb:totalPageCount" content="0" />
    <meta name="dtb:maxPageNumber" content="0" />
  </head>
  <docTitle><text>${escapeXml(title)}</text></docTitle>
  <navMap>
${navItems
  .map(
    (it, idx) => `    <navPoint id="navPoint-${idx + 1}" playOrder="${idx + 1}">
      <navLabel><text>${escapeXml(it.title)}</text></navLabel>
      <content src="${it.href}" />
    </navPoint>`
  )
  .join('\n')}
  </navMap>
</ncx>`;
  zip.file('OEBPS/toc.ncx', tocNcx);

  const manifestItems = [
    `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav" />`,
    `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml" />`,
    `<item id="css" href="styles.css" media-type="text/css" />`,
    ...(hasCover ? [`<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml" />`] : []),
    ...chapters.map((c) => `<item id="${c.id}" href="${c.href}" media-type="application/xhtml+xml" />`),
    ...images.map((im) => `<item id="${im.id}" href="${im.href}" media-type="${im.mediaType}" />`),
  ];

  const spineItems = [
    ...(hasCover ? [`<itemref idref="cover" />`] : []),
    ...chapters.map((c) => `<itemref idref="${c.id}" />`),
  ];

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${escapeXml(identifier)}</dc:identifier>
    <dc:title>${escapeXml(title)}</dc:title>
    <dc:language>${escapeXml(language)}</dc:language>
    <dc:creator>${escapeXml(author)}</dc:creator>
    <meta property="dcterms:modified">${modifiedIso}</meta>
  </metadata>
  <manifest>
${manifestItems.map((l) => `    ${l}`).join('\n')}
  </manifest>
  <spine toc="ncx">
${spineItems.map((l) => `    ${l}`).join('\n')}
  </spine>
</package>`;
  zip.file('OEBPS/content.opf', contentOpf);

  return zip;
}

export async function exportWordToEpub(
  state: WordDocState,
  docTitle: string,
  options?: EpubExportOptions
): Promise<Blob> {
  const zip = await buildWordEpubZip(state, docTitle, options);
  return zip.generateAsync({
    type: 'blob',
    mimeType: 'application/epub+zip',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}
