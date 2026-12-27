import PptxGenJS from 'pptxgenjs';
import JSZip from 'jszip';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { SlideElement, SlideItem, SlidesDocState } from '../types';
import { dataUrlToUint8Array, hexToRgbNormalized, uid } from './utils';

export function createTemplateSlides(template: SlidesDocState['template']): SlideItem[] {
  const palette: Record<
    SlidesDocState['template'],
    { bg: string; altBg: string; primary: string; muted: string; accent: string }
  > = {
    minimal: { bg: '#FFFFFF', altBg: '#F8FAFC', primary: '#0F172A', muted: '#475569', accent: '#1D4ED8' },
    executive: { bg: '#0F172A', altBg: '#FFFFFF', primary: '#F8FAFC', muted: '#CBD5E1', accent: '#3B82F6' },
    slate: { bg: '#F1F5F9', altBg: '#FFFFFF', primary: '#1E293B', muted: '#475569', accent: '#0F766E' },
    academic: { bg: '#FFFEFC', altBg: '#FFFFFF', primary: '#18181B', muted: '#52525B', accent: '#B45309' },
  };
  const p = palette[template];

  return [
    {
      id: uid('sld'),
      background: p.bg,
      elements: [
        {
          id: uid('el'),
          type: 'rect',
          x: 7,
          y: 26,
          w: 8,
          h: 1.5,
          fill: p.accent,
          stroke: 'transparent',
          strokeWidth: 0,
        },
        {
          id: uid('el'),
          type: 'text',
          x: 7,
          y: 31,
          w: 84,
          h: 22,
          text: 'Presentation Title',
          fontSize: 40,
          fontWeight: 'bold',
          textAlign: 'left',
          color: p.primary,
        },
        {
          id: uid('el'),
          type: 'text',
          x: 7,
          y: 55,
          w: 72,
          h: 14,
          text: 'Subtitle or presenter name · Date',
          fontSize: 18,
          fontWeight: 'normal',
          textAlign: 'left',
          color: p.muted,
        },
      ],
    },
    {
      id: uid('sld'),
      background: p.altBg,
      elements: [
        {
          id: uid('el'),
          type: 'text',
          x: 7,
          y: 10,
          w: 86,
          h: 12,
          text: 'Key Points',
          fontSize: 28,
          fontWeight: 'bold',
          textAlign: 'left',
          color: '#0F172A',
        },
        {
          id: uid('el'),
          type: 'text',
          x: 7,
          y: 28,
          w: 86,
          h: 54,
          text: '• First main idea or finding\n• Supporting observation or data point\n• Recommended next step',
          fontSize: 19,
          fontWeight: 'normal',
          textAlign: 'left',
          color: '#334155',
        },
      ],
    },
  ];
}

export async function exportSlidesToPptx(state: SlidesDocState, title: string): Promise<Blob> {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_16x9'; // 10 x 5.625 inches
  pptx.title = title;

  const W = 10;
  const H = 5.625;

  for (const slide of state.slides) {
    const s = pptx.addSlide();
    const bgHex = (slide.background || '#FFFFFF').replace('#', '');
    if (/^[0-9a-fA-F]{6}$/.test(bgHex)) {
      s.background = { color: bgHex };
    }

    for (const el of slide.elements) {
      const x = (el.x / 100) * W;
      const y = (el.y / 100) * H;
      const w = (el.w / 100) * W;
      const h = (el.h / 100) * H;

      if (el.type === 'text') {
        s.addText(el.text || '', {
          x,
          y,
          w,
          h,
          fontSize: el.fontSize ? Math.max(8, el.fontSize * 0.72) : 16,
          bold: el.fontWeight === 'bold',
          italic: el.fontStyle === 'italic',
          align: el.textAlign || 'left',
          color: (el.color || '#0F172A').replace('#', ''),
          valign: 'top',
          margin: 4,
        });
      } else if (el.type === 'rect') {
        s.addShape(pptx.ShapeType.rect, {
          x,
          y,
          w,
          h,
          fill: el.fill && el.fill !== 'transparent' ? { color: el.fill.replace('#', '') } : undefined,
          line:
            el.stroke && el.stroke !== 'transparent' && (el.strokeWidth ?? 0) > 0
              ? { color: el.stroke.replace('#', ''), width: el.strokeWidth ?? 1 }
              : { type: 'none' },
        });
      } else if (el.type === 'ellipse') {
        s.addShape(pptx.ShapeType.ellipse, {
          x,
          y,
          w,
          h,
          fill: el.fill && el.fill !== 'transparent' ? { color: el.fill.replace('#', '') } : undefined,
          line:
            el.stroke && el.stroke !== 'transparent' && (el.strokeWidth ?? 0) > 0
              ? { color: el.stroke.replace('#', ''), width: el.strokeWidth ?? 1 }
              : { type: 'none' },
        });
      } else if (el.type === 'line') {
        s.addShape(pptx.ShapeType.line, {
          x,
          y,
          w,
          h: 0,
          line: { color: (el.stroke || el.color || '#1D4ED8').replace('#', ''), width: el.strokeWidth ?? 2 },
        });
      } else if (el.type === 'image' && el.imageDataUrl) {
        s.addImage({ data: el.imageDataUrl, x, y, w, h });
      }
    }

    if (slide.notes) {
      s.addNotes(slide.notes);
    }
  }

  return (await pptx.write({ outputType: 'blob' })) as Blob;
}

export async function exportSlidesToPdf(state: SlidesDocState): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const boldFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const W = 960;
  const H = 540;

  for (const slide of state.slides) {
    const page = pdfDoc.addPage([W, H]);
    const bg = hexToRgbNormalized(slide.background || '#FFFFFF');
    page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: rgb(bg.r, bg.g, bg.b) });

    for (const el of slide.elements) {
      const x = (el.x / 100) * W;
      const w = (el.w / 100) * W;
      const h = (el.h / 100) * H;
      const yTop = H - (el.y / 100) * H;
      const yBottom = yTop - h;

      if (el.type === 'rect') {
        const fill = el.fill && el.fill !== 'transparent' ? hexToRgbNormalized(el.fill) : null;
        const stroke = el.stroke && el.stroke !== 'transparent' ? hexToRgbNormalized(el.stroke) : null;
        page.drawRectangle({
          x,
          y: yBottom,
          width: w,
          height: h,
          color: fill ? rgb(fill.r, fill.g, fill.b) : undefined,
          borderColor: stroke ? rgb(stroke.r, stroke.g, stroke.b) : undefined,
          borderWidth: el.strokeWidth ?? 0,
        });
      } else if (el.type === 'ellipse') {
        const fill = el.fill && el.fill !== 'transparent' ? hexToRgbNormalized(el.fill) : null;
        const stroke = el.stroke && el.stroke !== 'transparent' ? hexToRgbNormalized(el.stroke) : null;
        page.drawEllipse({
          x: x + w / 2,
          y: yBottom + h / 2,
          xScale: w / 2,
          yScale: h / 2,
          color: fill ? rgb(fill.r, fill.g, fill.b) : undefined,
          borderColor: stroke ? rgb(stroke.r, stroke.g, stroke.b) : undefined,
          borderWidth: el.strokeWidth ?? 0,
        });
      } else if (el.type === 'text' && el.text) {
        const c = hexToRgbNormalized(el.color || '#0F172A');
        const fs = el.fontSize ? el.fontSize * 0.96 : 18;
        const chosenFont = el.fontWeight === 'bold' ? boldFont : font;
        const lines = el.text.split('\n');
        let cy = yTop - fs;
        for (const line of lines) {
          page.drawText(line, {
            x,
            y: cy,
            size: fs,
            font: chosenFont,
            color: rgb(c.r, c.g, c.b),
            maxWidth: Math.max(40, w),
          });
          cy -= fs * 1.3;
        }
      } else if (el.type === 'image' && el.imageDataUrl) {
        try {
          const bytes = await dataUrlToUint8Array(el.imageDataUrl);
          const img = el.imageDataUrl.includes('png')
            ? await pdfDoc.embedPng(bytes)
            : await pdfDoc.embedJpg(bytes);
          page.drawImage(img, { x, y: yBottom, width: w, height: h });
        } catch {
          // Skip invalid image
        }
      }
    }
  }

  return pdfDoc.save();
}

export async function importPptxBasic(file: File): Promise<{
  state: SlidesDocState;
  warnings: string[];
}> {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const slideFiles = Object.keys(zip.files)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k))
    .sort((a, b) => {
      const na = parseInt(a.match(/slide(\d+)/)?.[1] || '0', 10);
      const nb = parseInt(b.match(/slide(\d+)/)?.[1] || '0', 10);
      return na - nb;
    });

  const parser = new DOMParser();
  const slides: SlideItem[] = [];

  for (const sf of slideFiles) {
    const xmlStr = await zip.files[sf].async('text');
    const xml = parser.parseFromString(xmlStr, 'application/xml');
    const textBoxes: string[] = [];
    const spNodes = Array.from(xml.getElementsByTagName('p:sp'));
    for (const sp of spNodes) {
      const paras = Array.from(sp.getElementsByTagName('a:p'));
      const lines = paras
        .map((p) =>
          Array.from(p.getElementsByTagName('a:t'))
            .map((t) => t.textContent || '')
            .join('')
            .trim()
        )
        .filter(Boolean);
      if (lines.length > 0) textBoxes.push(lines.join('\n'));
    }

    const elements: SlideElement[] = [];
    if (textBoxes.length > 0) {
      elements.push({
        id: uid('el'),
        type: 'text',
        x: 7,
        y: 12,
        w: 86,
        h: 18,
        text: textBoxes[0],
        fontSize: 28,
        fontWeight: 'bold',
        color: '#0F172A',
        textAlign: 'left',
      });
    }
    if (textBoxes.length > 1) {
      elements.push({
        id: uid('el'),
        type: 'text',
        x: 7,
        y: 34,
        w: 86,
        h: 54,
        text: textBoxes.slice(1).join('\n\n'),
        fontSize: 17,
        fontWeight: 'normal',
        color: '#334155',
        textAlign: 'left',
      });
    }

    slides.push({
      id: uid('sld'),
      background: '#FFFFFF',
      elements,
    });
  }

  return {
    state: {
      slides: slides.length > 0 ? slides : createTemplateSlides('minimal'),
      template: 'minimal',
      aspectRatio: '16:9',
    },
    warnings: [
      'Basic PPTX import extracts slide order and text content. Complex animations, SmartArt, charts, master layouts, and embedded media may not transfer cleanly.',
    ],
  };
}
