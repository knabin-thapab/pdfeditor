import PptxGenJS from 'pptxgenjs';
import JSZip from 'jszip';
import { LineCapStyle, PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib';
import type { SlideElement, SlideItem, SlidesDocState } from '../types';
import {
  DEVANAGARI_FONT_FAMILY,
  ensureDevanagariFontsLoaded,
  renderShapedRichTextBlockToPng,
} from './devanagariFont';
import { containsDevanagari, isWinAnsiEncodable } from './pdfGeometry';
import {
  getPlainTextFromRuns,
  resolveRunsWithDefaults,
  wrapRichLines,
} from './richText';
import { dataUrlToUint8Array, hexToRgbNormalized, loadImage, uid } from './utils';

/** Fixed logical stage dimensions shared by editor, thumbnails, present mode, PDF, and PNG exports. */
export const SLIDE_STAGE_WIDTH = 960;
export const SLIDE_STAGE_HEIGHT = 540;
/** Exact point-per-stage-pixel ratio for PowerPoint 16:9 layout (10" x 5.625" = 720pt x 405pt). */
export const PPTX_PT_PER_STAGE_PX = 720 / SLIDE_STAGE_WIDTH; // 0.75

/** Computes aligned horizontal start X inside a box in PDF points. */
export function computeAlignedLineX(
  boxX: number,
  boxW: number,
  lineWidth: number,
  align: 'left' | 'center' | 'right' = 'left'
): number {
  if (align === 'center') return boxX + (boxW - lineWidth) / 2;
  if (align === 'right') return boxX + boxW - lineWidth;
  return boxX;
}

/**
 * Given a rectangle's center (cx, cy), unrotated size (w, h), and CSS clockwise rotation in degrees,
 * returns the bottom-left anchor point needed by pdf-lib's rotate: degrees(-rotDeg) so rotation
 * pivots around the exact center (matching CSS transform-origin: center).
 */
export function computeRotatedCenterOrigin(
  cx: number,
  cy: number,
  w: number,
  h: number,
  rotationDegCss: number
): { x: number; y: number; pdfAngleDeg: number } {
  const pdfAngleDeg = -rotationDegCss;
  const rad = (pdfAngleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = -w / 2;
  const dy = -h / 2;
  return {
    x: cx + dx * cos - dy * sin,
    y: cy + dx * sin + dy * cos,
    pdfAngleDeg,
  };
}

/**
 * Transforms a local offset (lx, ly) measured relative to a box's unrotated bottom-left
 * corner into rotated PDF page coordinates around center (cx, cy).
 */
export function rotatePointAroundCenter(
  cx: number,
  cy: number,
  px: number,
  py: number,
  rotationDegCss: number
): { x: number; y: number } {
  if (!rotationDegCss) return { x: px, y: py };
  const rad = (-rotationDegCss * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = px - cx;
  const dy = py - cy;
  return {
    x: cx + dx * cos - dy * sin,
    y: cy + dx * sin + dy * cos,
  };
}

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
  pptx.layout = 'LAYOUT_16x9'; // 10 x 5.625 inches (720 x 405 pt)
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
      const rotate = el.rotation ? ((el.rotation % 360) + 360) % 360 : 0;

      if (el.type === 'text') {
        const plain = getPlainTextFromRuns(el.runs, el.text || '');
        const resolved = resolveRunsWithDefaults(el.runs, el.text || '', {
          bold: el.fontWeight === 'bold',
          italic: el.fontStyle === 'italic',
          color: el.color || '#0F172A',
          fontSize: el.fontSize || 18,
        });
        const runProps = resolved.map((run) => ({
          text: run.text,
          options: {
            fontSize: Math.max(
              6,
              Math.round((run.fontSize || el.fontSize || 18) * PPTX_PT_PER_STAGE_PX * 10) / 10
            ),
            fontFace: containsDevanagari(run.text) || containsDevanagari(plain)
              ? 'Noto Sans Devanagari'
              : 'Arial',
            bold: Boolean(run.bold),
            italic: Boolean(run.italic),
            color: (run.color || el.color || '#0F172A').replace('#', ''),
          },
        }));
        s.addText(runProps.length > 0 ? runProps : '', {
          x,
          y,
          w,
          h,
          align: el.textAlign || 'left',
          valign: 'top',
          margin: 0,
          lineSpacingMultiple: 1.25,
          rotate,
        });
      } else if (el.type === 'rect') {
        s.addShape(pptx.ShapeType.rect, {
          x,
          y,
          w,
          h,
          rotate,
          fill: el.fill && el.fill !== 'transparent' ? { color: el.fill.replace('#', '') } : undefined,
          line:
            el.stroke && el.stroke !== 'transparent' && (el.strokeWidth ?? 0) > 0
              ? { color: el.stroke.replace('#', ''), width: (el.strokeWidth ?? 1) * PPTX_PT_PER_STAGE_PX }
              : { type: 'none' },
        });
      } else if (el.type === 'ellipse') {
        s.addShape(pptx.ShapeType.ellipse, {
          x,
          y,
          w,
          h,
          rotate,
          fill: el.fill && el.fill !== 'transparent' ? { color: el.fill.replace('#', '') } : undefined,
          line:
            el.stroke && el.stroke !== 'transparent' && (el.strokeWidth ?? 0) > 0
              ? { color: el.stroke.replace('#', ''), width: (el.strokeWidth ?? 1) * PPTX_PT_PER_STAGE_PX }
              : { type: 'none' },
        });
      } else if (el.type === 'line') {
        const strokeHex = (el.stroke || el.fill || el.color || '#1D4ED8').replace('#', '');
        const lineW = Math.max(0.75, (el.strokeWidth ?? 3) * PPTX_PT_PER_STAGE_PX);
        s.addShape(pptx.ShapeType.line, {
          x,
          y: y + h / 2,
          w,
          h: 0,
          rotate,
          line: { color: strokeHex, width: lineW },
        });
      } else if (el.type === 'image' && el.imageDataUrl) {
        s.addImage({ data: el.imageDataUrl, x, y, w, h, rotate });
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
  const [fontNormal, fontBold, fontItalic, fontBoldItalic] = await Promise.all([
    pdfDoc.embedFont(StandardFonts.Helvetica),
    pdfDoc.embedFont(StandardFonts.HelveticaBold),
    pdfDoc.embedFont(StandardFonts.HelveticaOblique),
    pdfDoc.embedFont(StandardFonts.HelveticaBoldOblique),
  ]);

  const W = SLIDE_STAGE_WIDTH;
  const H = SLIDE_STAGE_HEIGHT;
  const lineHeightFactor = 1.25;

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
      const cx = x + w / 2;
      const cy = yBottom + h / 2;
      const rot = el.rotation || 0;

      if (el.type === 'rect') {
        const fill = el.fill && el.fill !== 'transparent' ? hexToRgbNormalized(el.fill) : null;
        const stroke =
          el.stroke && el.stroke !== 'transparent' && (el.strokeWidth ?? 0) > 0
            ? hexToRgbNormalized(el.stroke)
            : null;
        const origin = computeRotatedCenterOrigin(cx, cy, w, h, rot);
        page.drawRectangle({
          x: origin.x,
          y: origin.y,
          width: w,
          height: h,
          color: fill ? rgb(fill.r, fill.g, fill.b) : undefined,
          borderColor: stroke ? rgb(stroke.r, stroke.g, stroke.b) : undefined,
          borderWidth: stroke ? el.strokeWidth ?? 0 : 0,
          rotate: rot ? degrees(origin.pdfAngleDeg) : undefined,
        });
      } else if (el.type === 'ellipse') {
        const fill = el.fill && el.fill !== 'transparent' ? hexToRgbNormalized(el.fill) : null;
        const stroke =
          el.stroke && el.stroke !== 'transparent' && (el.strokeWidth ?? 0) > 0
            ? hexToRgbNormalized(el.stroke)
            : null;
        // pdf-lib drawEllipse supports border/fill centered directly at (cx, cy)
        page.drawEllipse({
          x: cx,
          y: cy,
          xScale: Math.max(0.5, w / 2),
          yScale: Math.max(0.5, h / 2),
          color: fill ? rgb(fill.r, fill.g, fill.b) : undefined,
          borderColor: stroke ? rgb(stroke.r, stroke.g, stroke.b) : undefined,
          borderWidth: stroke ? el.strokeWidth ?? 0 : 0,
        });
      } else if (el.type === 'line') {
        const strokeColor = hexToRgbNormalized(el.stroke || el.fill || el.color || '#1D4ED8');
        const thickness = Math.max(1, el.strokeWidth ?? 3);
        const start = rotatePointAroundCenter(cx, cy, x, cy, rot);
        const end = rotatePointAroundCenter(cx, cy, x + w, cy, rot);
        page.drawLine({
          start,
          end,
          thickness,
          color: rgb(strokeColor.r, strokeColor.g, strokeColor.b),
          lineCap: LineCapStyle.Butt,
        });
      } else if (el.type === 'text' && (el.text || el.runs?.length)) {
        const baseFs = el.fontSize || 18;
        const baseColor = el.color || '#0F172A';
        const align = el.textAlign || 'left';
        const isBold = el.fontWeight === 'bold';
        const isItalic = el.fontStyle === 'italic';
        const plain = getPlainTextFromRuns(el.runs, el.text || '');
        if (!plain) continue;
        const resolved = resolveRunsWithDefaults(el.runs, el.text || '', {
          bold: isBold,
          italic: isItalic,
          color: baseColor,
          fontSize: baseFs,
        });

        if (!isWinAnsiEncodable(plain)) {
          // Nepali Devanagari / non-WinAnsi Unicode: render rich runs with full HarfBuzz shaping
          const raster = await renderShapedRichTextBlockToPng({
            runs: resolved,
            baseFontSizePt: baseFs,
            boxWidthPt: Math.max(baseFs, w),
            boxHeightPt: h,
            lineHeight: lineHeightFactor,
            fontFamily: `"DM Sans", ${DEVANAGARI_FONT_FAMILY}, sans-serif`,
            baseBold: isBold,
            baseItalic: isItalic,
            textAlign: align,
            baseColor,
            scale: 3,
            padPt: 2,
          });
          const png = await pdfDoc.embedPng(raster.pngBytes);
          const drawW = raster.widthPt;
          const drawH = raster.heightPt;
          const unrotLeft = x - raster.padPt;
          const unrotTop = yTop + raster.padPt;
          const unrotBottom = unrotTop - drawH;
          const origin = rotatePointAroundCenter(cx, cy, unrotLeft, unrotBottom, rot);
          page.drawImage(png, {
            x: origin.x,
            y: origin.y,
            width: drawW,
            height: drawH,
            rotate: rot ? degrees(-rot) : undefined,
          });
        } else {
          const pickFont = (bold?: boolean, italic?: boolean) =>
            bold && italic
              ? fontBoldItalic
              : bold
                ? fontBold
                : italic
                  ? fontItalic
                  : fontNormal;

          const wrappedLines = wrapRichLines(
            resolved,
            Math.max(baseFs, w),
            (txt, run) => {
              const f = pickFont(run.bold, run.italic);
              return f.widthOfTextAtSize(txt, run.fontSize || baseFs);
            },
            baseFs
          );

          let cursorTopY = yTop;
          for (const line of wrappedLines) {
            const maxFs = line.maxFontSize || baseFs;
            const lineStep = maxFs * lineHeightFactor;
            const baselineY = cursorTopY - maxFs * 0.88 - (lineStep - maxFs) / 2;
            let runX = computeAlignedLineX(x, w, line.totalWidth, align);

            for (const run of line.runs) {
              if (!run.text) continue;
              const runFs = run.fontSize || baseFs;
              const runFont = pickFont(run.bold, run.italic);
              const rc = hexToRgbNormalized(run.color || baseColor);
              const pt = rotatePointAroundCenter(cx, cy, runX, baselineY, rot);
              page.drawText(run.text, {
                x: pt.x,
                y: pt.y,
                size: runFs,
                font: runFont,
                color: rgb(rc.r, rc.g, rc.b),
                rotate: rot ? degrees(-rot) : undefined,
              });
              runX += run.width;
            }
            cursorTopY -= lineStep;
          }
        }
      } else if (el.type === 'image' && el.imageDataUrl) {
        try {
          const bytes = await dataUrlToUint8Array(el.imageDataUrl);
          const img = el.imageDataUrl.includes('png')
            ? await pdfDoc.embedPng(bytes)
            : await pdfDoc.embedJpg(bytes);
          // Match object-contain rendering inside element box
          const imgRatio = img.width / Math.max(1, img.height);
          const boxRatio = w / Math.max(1, h);
          let drawW = w;
          let drawH = h;
          if (imgRatio > boxRatio) {
            drawH = w / imgRatio;
          } else {
            drawW = h * imgRatio;
          }
          const origin = computeRotatedCenterOrigin(cx, cy, drawW, drawH, rot);
          page.drawImage(img, {
            x: origin.x,
            y: origin.y,
            width: drawW,
            height: drawH,
            rotate: rot ? degrees(origin.pdfAngleDeg) : undefined,
          });
        } catch {
          // Skip invalid image safely
        }
      }
    }
  }

  return pdfDoc.save();
}

/**
 * Renders a single SlideItem onto a high-DPI 960x540 PNG Blob using the exact same
 * font sizes, word wrap, alignment, rotation, shapes, lines, and Devanagari shaping
 * as the editor stage and PDF export.
 */
export async function exportSlideToPngBlob(slide: SlideItem, scale = 2): Promise<Blob> {
  await ensureDevanagariFontsLoaded();
  const W = SLIDE_STAGE_WIDTH;
  const H = SLIDE_STAGE_HEIGHT;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(W * scale);
  canvas.height = Math.round(H * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable for PNG export.');

  ctx.scale(scale, scale);
  ctx.fillStyle = slide.background || '#FFFFFF';
  ctx.fillRect(0, 0, W, H);

  for (const el of slide.elements) {
    const x = (el.x / 100) * W;
    const y = (el.y / 100) * H;
    const w = (el.w / 100) * W;
    const h = (el.h / 100) * H;
    const cx = x + w / 2;
    const cy = y + h / 2;

    ctx.save();
    if (el.rotation) {
      ctx.translate(cx, cy);
      ctx.rotate((el.rotation * Math.PI) / 180);
      ctx.translate(-cx, -cy);
    }

    if (el.type === 'rect') {
      if (el.fill && el.fill !== 'transparent') {
        ctx.fillStyle = el.fill;
        ctx.fillRect(x, y, w, h);
      }
      if (el.stroke && el.stroke !== 'transparent' && (el.strokeWidth ?? 0) > 0) {
        ctx.strokeStyle = el.stroke;
        ctx.lineWidth = el.strokeWidth ?? 1;
        ctx.strokeRect(x, y, w, h);
      }
    } else if (el.type === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.max(0.5, w / 2), Math.max(0.5, h / 2), 0, 0, Math.PI * 2);
      if (el.fill && el.fill !== 'transparent') {
        ctx.fillStyle = el.fill;
        ctx.fill();
      }
      if (el.stroke && el.stroke !== 'transparent' && (el.strokeWidth ?? 0) > 0) {
        ctx.strokeStyle = el.stroke;
        ctx.lineWidth = el.strokeWidth ?? 1;
        ctx.stroke();
      }
    } else if (el.type === 'line') {
      ctx.strokeStyle = el.stroke || el.fill || el.color || '#1D4ED8';
      ctx.lineWidth = Math.max(1, el.strokeWidth ?? 3);
      ctx.beginPath();
      ctx.moveTo(x, cy);
      ctx.lineTo(x + w, cy);
      ctx.stroke();
    } else if (el.type === 'text' && (el.text || el.runs?.length)) {
      const baseFs = el.fontSize || 18;
      const baseColor = el.color || '#0F172A';
      const align = el.textAlign || 'left';
      const resolved = resolveRunsWithDefaults(el.runs, el.text || '', {
        bold: el.fontWeight === 'bold',
        italic: el.fontStyle === 'italic',
        color: baseColor,
        fontSize: baseFs,
      });

      const makeFont = (bold?: boolean, italic?: boolean, size?: number) =>
        `${italic ? 'italic' : 'normal'} ${bold ? '700' : '400'} ${size || baseFs}px "DM Sans", ${DEVANAGARI_FONT_FAMILY}, sans-serif`;

      ctx.textBaseline = 'alphabetic';
      ctx.textAlign = 'left';

      const wrappedLines = wrapRichLines(
        resolved,
        Math.max(baseFs, w),
        (txt, run) => {
          ctx.font = makeFont(run.bold, run.italic, run.fontSize);
          return ctx.measureText(txt).width;
        },
        baseFs
      );

      let cursorY = y;
      for (const line of wrappedLines) {
        const maxFs = line.maxFontSize || baseFs;
        const lineStep = maxFs * 1.25;
        const baselineY = cursorY + maxFs * 0.88 + (lineStep - maxFs) / 2;
        let runX =
          align === 'center'
            ? x + (w - line.totalWidth) / 2
            : align === 'right'
              ? x + w - line.totalWidth
              : x;

        for (const run of line.runs) {
          if (!run.text) continue;
          ctx.font = makeFont(run.bold, run.italic, run.fontSize);
          ctx.fillStyle = run.color || baseColor;
          ctx.fillText(run.text, runX, baselineY);
          runX += run.width;
        }
        cursorY += lineStep;
      }
    } else if (el.type === 'image' && el.imageDataUrl) {
      try {
        const img = await loadImage(el.imageDataUrl);
        const imgRatio = img.naturalWidth / Math.max(1, img.naturalHeight);
        const boxRatio = w / Math.max(1, h);
        let drawW = w;
        let drawH = h;
        if (imgRatio > boxRatio) {
          drawH = w / imgRatio;
        } else {
          drawW = h * imgRatio;
        }
        ctx.drawImage(img, x + (w - drawW) / 2, y + (h - drawH) / 2, drawW, drawH);
      } catch {
        // Skip invalid image
      }
    }

    ctx.restore();
  }

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Failed to encode slide PNG.'))),
      'image/png'
    );
  });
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
