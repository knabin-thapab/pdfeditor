import mammoth from 'mammoth';
import {
  AlignmentType,
  Document,
  Footer,
  Header,
  HeadingLevel,
  ImageRun,
  Packer,
  PageBreak,
  PageNumber,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import type { WordDocState } from '../types';
import { dataUrlToUint8Array, downscaleDataUrlIfLarge } from './utils';

export async function importDocxToHtml(file: File): Promise<{ html: string; warnings: string[] }> {
  const arrayBuffer = await file.arrayBuffer();
  const result = await mammoth.convertToHtml(
    { arrayBuffer },
    {
      convertImage: mammoth.images.imgElement(async (image) => {
        const base64 = await image.read('base64');
        const raw = `data:${image.contentType};base64,${base64}`;
        const optimized = await downscaleDataUrlIfLarge(raw, 1400, 0.82);
        return { src: optimized };
      }),
    }
  );
  return {
    html: result.value || '<p></p>',
    warnings: result.messages.map((m) => m.message),
  };
}

function parseAlignment(align?: string): (typeof AlignmentType)[keyof typeof AlignmentType] {
  switch (align) {
    case 'center':
      return AlignmentType.CENTER;
    case 'right':
      return AlignmentType.RIGHT;
    case 'justify':
      return AlignmentType.JUSTIFIED;
    default:
      return AlignmentType.LEFT;
  }
}

async function parseInlineRuns(
  node: ChildNode,
  defaults: {
    bold?: boolean;
    italics?: boolean;
    underline?: boolean;
    strike?: boolean;
    color?: string;
    highlight?: string;
    font?: string;
    sizeHalfPt?: number;
  }
): Promise<Array<TextRun | ImageRun>> {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent || '';
    if (!text) return [];
    const cleanColor = defaults.color?.replace('#', '');
    const highlightMap: Record<string, 'yellow' | 'green' | 'cyan' | 'magenta' | 'lightGray'> = {
      '#fef08a': 'yellow',
      '#fde047': 'yellow',
      '#bbf7d0': 'green',
      '#bae6fd': 'cyan',
      '#fbcfe8': 'magenta',
      '#e2e8f0': 'lightGray',
    };
    const hl = defaults.highlight ? highlightMap[defaults.highlight.toLowerCase()] : undefined;
    return [
      new TextRun({
        text,
        bold: defaults.bold,
        italics: defaults.italics,
        underline: defaults.underline ? {} : undefined,
        strike: defaults.strike,
        color: cleanColor && /^[0-9a-fA-F]{6}$/.test(cleanColor) ? cleanColor : undefined,
        highlight: hl,
        font: defaults.font,
        size: defaults.sizeHalfPt,
      }),
    ];
  }

  if (node.nodeType !== Node.ELEMENT_NODE) return [];
  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();

  if (tag === 'br') {
    return [new TextRun({ break: 1 })];
  }

  if (tag === 'img') {
    const src = el.getAttribute('src') || '';
    if (src.startsWith('data:image/')) {
      try {
        const bytes = await dataUrlToUint8Array(src);
        const type = src.includes('png') ? 'png' : 'jpg';
        return [
          new ImageRun({
            data: bytes,
            transformation: { width: 420, height: 280 },
            type,
          }),
        ];
      } catch {
        return [];
      }
    }
    return [];
  }

  const next = { ...defaults };
  if (tag === 'strong' || tag === 'b') next.bold = true;
  if (tag === 'em' || tag === 'i') next.italics = true;
  if (tag === 'u') next.underline = true;
  if (tag === 's' || tag === 'del' || tag === 'strike') next.strike = true;
  if (tag === 'mark') next.highlight = el.style.backgroundColor || el.getAttribute('data-color') || '#fef08a';
  if (el.style.color) {
    const rgbMatch = el.style.color.match(/rgb\((\d+),\s*(\d+),\s*(\d+)\)/);
    if (rgbMatch) {
      const hex = [rgbMatch[1], rgbMatch[2], rgbMatch[3]]
        .map((n) => Number(n).toString(16).padStart(2, '0'))
        .join('');
      next.color = `#${hex}`;
    } else if (el.style.color.startsWith('#')) {
      next.color = el.style.color;
    }
  }
  if (el.style.fontFamily) {
    next.font = el.style.fontFamily.replace(/['"]/g, '').split(',')[0].trim();
  }
  if (el.style.fontSize) {
    const rawFs = el.style.fontSize.trim().toLowerCase();
    const num = parseFloat(rawFs);
    if (Number.isFinite(num) && num > 0) {
      // docx library expects half-points (1pt = 2 half-pt; 1px ≈ 0.75pt = 1.5 half-pt)
      const pt = rawFs.endsWith('px') ? num * 0.75 : rawFs.endsWith('rem') || rawFs.endsWith('em') ? num * 12 : num;
      next.sizeHalfPt = Math.max(8, Math.round(pt * 2));
    }
  }

  const out: Array<TextRun | ImageRun> = [];
  for (const child of Array.from(el.childNodes)) {
    const childRuns = await parseInlineRuns(child, next);
    out.push(...childRuns);
  }
  return out;
}

export async function exportWordToDocx(state: WordDocState, title: string): Promise<Blob> {
  const parser = new DOMParser();
  const docHtml = parser.parseFromString(state.html || '<p></p>', 'text/html');
  const children: Array<Paragraph | Table> = [];
  const baseFont = state.fontFamily || 'Calibri';
  const baseHalfPt = Math.round((state.fontSize || 12) * 2);
  const lineMult = Math.round((state.lineSpacing || 1.4) * 240);

  if (state.coverPage?.enabled) {
    const cover = state.coverPage;
    const accentHex = (cover.accentColor || '#1D4ED8').replace('#', '');
    const isCentered = cover.template === 'academic';
    const coverAlign = isCentered ? AlignmentType.CENTER : AlignmentType.LEFT;

    if (cover.institution) {
      children.push(
        new Paragraph({
          alignment: coverAlign,
          spacing: { before: 480, after: 160 },
          children: [
            new TextRun({
              text: cover.institution,
              font: baseFont,
              size: 24,
              bold: true,
              color: '334155',
            }),
          ],
        })
      );
    }

    if (cover.kicker) {
      children.push(
        new Paragraph({
          alignment: coverAlign,
          spacing: { before: cover.institution ? 120 : 600, after: 1200 },
          children: [
            new TextRun({
              text: cover.kicker,
              font: baseFont,
              size: 22,
              bold: true,
              color: /^[0-9a-fA-F]{6}$/.test(accentHex) ? accentHex : '1D4ED8',
            }),
          ],
        })
      );
    }

    if (cover.title) {
      children.push(
        new Paragraph({
          alignment: coverAlign,
          spacing: { before: 960, after: 280 },
          children: [
            new TextRun({
              text: cover.title,
              font: baseFont,
              size: 64,
              bold: true,
              color: '0F172A',
            }),
          ],
        })
      );
    }

    if (cover.subtitle) {
      children.push(
        new Paragraph({
          alignment: coverAlign,
          spacing: { before: 120, after: 1800 },
          children: [
            new TextRun({
              text: cover.subtitle,
              font: baseFont,
              size: 28,
              color: '475569',
            }),
          ],
        })
      );
    }

    if (cover.author) {
      children.push(
        new Paragraph({
          alignment: coverAlign,
          spacing: { before: 960, after: 80 },
          children: [
            new TextRun({
              text: cover.author,
              font: baseFont,
              size: 24,
              bold: true,
              color: '0F172A',
            }),
          ],
        })
      );
    }

    if (cover.date) {
      children.push(
        new Paragraph({
          alignment: coverAlign,
          spacing: { after: 120 },
          children: [
            new TextRun({
              text: cover.date,
              font: baseFont,
              size: 22,
              color: '64748B',
            }),
          ],
        })
      );
    }

    children.push(new Paragraph({ children: [new PageBreak()] }));
  }

  const processBlock = async (el: HTMLElement) => {
    const tag = el.tagName.toLowerCase();
    const align = parseAlignment(el.style.textAlign);

    if (el.getAttribute('data-page-break') === 'true') {
      children.push(
        new Paragraph({
          children: [new PageBreak()],
        })
      );
      return;
    }

    if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
      const runs = await parseInlineRuns(el, {
        bold: true,
        font: baseFont,
        sizeHalfPt: tag === 'h1' ? 36 : tag === 'h2' ? 28 : 24,
      });
      children.push(
        new Paragraph({
          heading: tag === 'h1' ? HeadingLevel.HEADING_1 : tag === 'h2' ? HeadingLevel.HEADING_2 : HeadingLevel.HEADING_3,
          alignment: align,
          spacing: { before: 240, after: 120, line: lineMult },
          children: runs,
        })
      );
      return;
    }

    if (tag === 'ul' || tag === 'ol') {
      const items = Array.from(el.querySelectorAll(':scope > li'));
      for (let i = 0; i < items.length; i++) {
        const li = items[i] as HTMLElement;
        const runs = await parseInlineRuns(li, { font: baseFont, sizeHalfPt: baseHalfPt });
        children.push(
          new Paragraph({
            alignment: parseAlignment(li.style.textAlign),
            bullet: tag === 'ul' ? { level: 0 } : undefined,
            numbering: tag === 'ol' ? { reference: 'nabin-numbered', level: 0 } : undefined,
            spacing: { after: 80, line: lineMult },
            children: runs,
          })
        );
      }
      return;
    }

    if (tag === 'table') {
      const trNodes = Array.from(el.querySelectorAll('tr'));
      const rows: TableRow[] = [];
      for (const tr of trNodes) {
        const cells: TableCell[] = [];
        const cellNodes = Array.from(tr.querySelectorAll('th, td'));
        for (const td of cellNodes) {
          const isHeader = td.tagName.toLowerCase() === 'th';
          const runs = await parseInlineRuns(td, {
            bold: isHeader,
            font: baseFont,
            sizeHalfPt: baseHalfPt,
          });
          cells.push(
            new TableCell({
              shading: isHeader ? { fill: 'F1F5F9' } : undefined,
              children: [new Paragraph({ children: runs })],
            })
          );
        }
        if (cells.length > 0) rows.push(new TableRow({ children: cells }));
      }
      if (rows.length > 0) {
        children.push(
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows,
          })
        );
      }
      return;
    }

    if (tag === 'blockquote') {
      const runs = await parseInlineRuns(el, { italics: true, color: '#475569', font: baseFont, sizeHalfPt: baseHalfPt });
      children.push(
        new Paragraph({
          indent: { left: 480 },
          spacing: { before: 120, after: 120, line: lineMult },
          children: runs,
        })
      );
      return;
    }

    const runs = await parseInlineRuns(el, { font: baseFont, sizeHalfPt: baseHalfPt });
    children.push(
      new Paragraph({
        alignment: align,
        spacing: { after: 120, line: lineMult },
        children: runs.length > 0 ? runs : [new TextRun({ text: '' })],
      })
    );
  };

  for (const node of Array.from(docHtml.body.children)) {
    await processBlock(node as HTMLElement);
  }
  if (children.length === 0) {
    children.push(new Paragraph({ children: [new TextRun({ text: '' })] }));
  }

  // Convert mm to twips (1 mm = 56.6929 twips)
  const mmToTwips = (mm: number) => Math.round(mm * 56.6929);

  const footerChildren: TextRun[] = [];
  if (state.footerText) {
    footerChildren.push(new TextRun({ text: state.footerText + (state.showPageNumbers ? '  —  Page ' : ''), size: 18, color: '64748B' }));
  } else if (state.showPageNumbers) {
    footerChildren.push(new TextRun({ text: 'Page ', size: 18, color: '64748B' }));
  }
  if (state.showPageNumbers) {
    footerChildren.push(new TextRun({ children: [PageNumber.CURRENT], size: 18, color: '64748B' }));
    footerChildren.push(new TextRun({ text: ' of ', size: 18, color: '64748B' }));
    footerChildren.push(new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 18, color: '64748B' }));
  }

  const doc = new Document({
    title,
    numbering: {
      config: [
        {
          reference: 'nabin-numbered',
          levels: [{ level: 0, format: 'decimal', text: '%1.', alignment: AlignmentType.LEFT }],
        },
      ],
    },
    sections: [
      {
        properties: {
          page: {
            size:
              state.pageSize === 'Letter'
                ? { width: 12240, height: 15840 }
                : { width: 11906, height: 16838 },
            margin: {
              top: mmToTwips(state.margins.top),
              right: mmToTwips(state.margins.right),
              bottom: mmToTwips(state.margins.bottom),
              left: mmToTwips(state.margins.left),
            },
          },
        },
        headers: state.headerText
          ? {
              default: new Header({
                children: [
                  new Paragraph({
                    alignment: AlignmentType.RIGHT,
                    children: [new TextRun({ text: state.headerText, size: 18, color: '64748B' })],
                  }),
                ],
              }),
            }
          : undefined,
        footers:
          footerChildren.length > 0
            ? {
                default: new Footer({
                  children: [
                    new Paragraph({
                      alignment: AlignmentType.CENTER,
                      children: footerChildren,
                    }),
                  ],
                }),
              }
            : undefined,
        children,
      },
    ],
  });

  return Packer.toBlob(doc);
}
