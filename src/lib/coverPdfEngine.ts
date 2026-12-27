import { PDFDocument } from 'pdf-lib';
import type { CoverPageData } from '../types';
import { ensureDevanagariFontsLoaded } from './devanagariFont';
import { dataUrlToUint8Array, loadImage } from './utils';

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const paragraphs = text.split('\n');
  const lines: string[] = [];
  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let current = words[0];
    for (let i = 1; i < words.length; i++) {
      const candidate = `${current} ${words[i]}`;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        lines.push(current);
        current = words[i];
      }
    }
    lines.push(current);
  }
  return lines;
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number
) {
  const imgRatio = img.naturalWidth / img.naturalHeight;
  const boxRatio = w / h;
  let sx = 0;
  let sy = 0;
  let sw = img.naturalWidth;
  let sh = img.naturalHeight;
  if (imgRatio > boxRatio) {
    sw = img.naturalHeight * boxRatio;
    sx = (img.naturalWidth - sw) / 2;
  } else {
    sh = img.naturalWidth / boxRatio;
    sy = (img.naturalHeight - sh) / 2;
  }
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

/**
 * Renders a styled CoverPageData object onto a crisp 2x A4 canvas and embeds
 * it into a genuine single-page PDF Blob via pdf-lib.
 */
export async function buildCoverPagePdfBlob(cover: CoverPageData): Promise<{
  blob: Blob;
  thumbnailDataUrl: string;
  width: number;
  height: number;
}> {
  await ensureDevanagariFontsLoaded();
  const W = 1240; // ~150 DPI A4 width
  const H = 1754; // ~150 DPI A4 height
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  const accent = cover.accentColor || '#1D4ED8';
  let bgImg: HTMLImageElement | null = null;
  if (cover.backgroundImageUrl) {
    try {
      bgImg = await loadImage(cover.backgroundImageUrl);
    } catch {
      bgImg = null;
    }
  }

  // Base white page
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, W, H);

  if (cover.template === 'photo-backdrop') {
    if (bgImg) {
      drawCoverImage(ctx, bgImg, 0, 0, W, H);
    } else {
      const grad = ctx.createLinearGradient(0, 0, W, H);
      grad.addColorStop(0, '#0F172A');
      grad.addColorStop(1, accent);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);
    }
    ctx.fillStyle = `rgba(15, 23, 42, ${cover.scrimOpacity ?? 0.55})`;
    ctx.fillRect(0, 0, W, H);

    // Kicker
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.font = '600 30px "Plus Jakarta Sans", "Noto Sans Devanagari", system-ui, sans-serif';
    ctx.textAlign = 'left';
    if (cover.kicker) ctx.fillText(cover.kicker, 110, 420);

    // Accent bar
    ctx.fillStyle = accent;
    ctx.fillRect(110, 455, 110, 10);

    // Title
    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 84px "Plus Jakarta Sans", "Noto Sans Devanagari", system-ui, sans-serif';
    const titleLines = wrapCanvasText(ctx, cover.title || 'Document Title', W - 220);
    let y = 570;
    for (const line of titleLines.slice(0, 4)) {
      ctx.fillText(line, 110, y);
      y += 98;
    }

    // Subtitle
    ctx.fillStyle = 'rgba(241,245,249,0.92)';
    ctx.font = '400 38px "DM Sans", "Noto Sans Devanagari", system-ui, sans-serif';
    const subLines = wrapCanvasText(ctx, cover.subtitle || '', W - 220);
    y += 18;
    for (const line of subLines.slice(0, 3)) {
      ctx.fillText(line, 110, y);
      y += 52;
    }

    // Footer divider & meta
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(110, H - 290);
    ctx.lineTo(W - 110, H - 290);
    ctx.stroke();

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '600 30px "DM Sans", "Noto Sans Devanagari", system-ui, sans-serif';
    if (cover.author) ctx.fillText(cover.author, 110, H - 225);
    ctx.fillStyle = 'rgba(226,232,240,0.9)';
    ctx.font = '400 28px "DM Sans", "Noto Sans Devanagari", system-ui, sans-serif';
    if (cover.institution) ctx.fillText(cover.institution, 110, H - 175);
    if (cover.date) ctx.fillText(cover.date, 110, H - 125);
  } else if (cover.template === 'modern-split') {
    const heroH = Math.round(H * 0.56);
    if (bgImg) {
      drawCoverImage(ctx, bgImg, 0, 0, W, heroH);
      ctx.fillStyle = `rgba(15, 23, 42, ${cover.scrimOpacity ?? 0.5})`;
      ctx.fillRect(0, 0, W, heroH);
    } else {
      ctx.fillStyle = accent;
      ctx.fillRect(0, 0, W, heroH);
    }

    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.font = '600 28px "Plus Jakarta Sans", "Noto Sans Devanagari", system-ui, sans-serif';
    ctx.textAlign = 'left';
    if (cover.kicker) ctx.fillText(cover.kicker, 110, 200);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = '700 82px "Plus Jakarta Sans", "Noto Sans Devanagari", system-ui, sans-serif';
    const titleLines = wrapCanvasText(ctx, cover.title || 'Document Title', W - 220);
    let y = 390;
    for (const line of titleLines.slice(0, 4)) {
      ctx.fillText(line, 110, y);
      y += 96;
    }

    // Bottom clean area
    ctx.fillStyle = '#334155';
    ctx.font = '400 40px "DM Sans", "Noto Sans Devanagari", system-ui, sans-serif';
    const subLines = wrapCanvasText(ctx, cover.subtitle || '', W - 220);
    let sy = heroH + 140;
    for (const line of subLines.slice(0, 3)) {
      ctx.fillText(line, 110, sy);
      sy += 56;
    }

    ctx.fillStyle = '#0F172A';
    ctx.font = '600 32px "DM Sans", "Noto Sans Devanagari", system-ui, sans-serif';
    if (cover.author) ctx.fillText(cover.author, 110, H - 250);
    ctx.fillStyle = '#64748B';
    ctx.font = '400 28px "DM Sans", "Noto Sans Devanagari", system-ui, sans-serif';
    if (cover.institution) ctx.fillText(cover.institution, 110, H - 195);
    if (cover.date) ctx.fillText(cover.date, 110, H - 140);
  } else if (cover.template === 'editorial') {
    if (bgImg) {
      ctx.save();
      ctx.globalAlpha = Math.max(0.12, 1 - (cover.scrimOpacity ?? 0.55));
      drawCoverImage(ctx, bgImg, 0, 0, W, H);
      ctx.restore();
    }
    ctx.fillStyle = accent;
    ctx.fillRect(0, 0, 26, H);

    ctx.fillStyle = '#475569';
    ctx.font = '600 28px "Plus Jakarta Sans", "Noto Sans Devanagari", system-ui, sans-serif';
    ctx.textAlign = 'left';
    if (cover.kicker) ctx.fillText(cover.kicker, 130, 310);

    ctx.fillStyle = '#0F172A';
    ctx.font = '700 88px "Plus Jakarta Sans", "Noto Sans Devanagari", system-ui, sans-serif';
    const titleLines = wrapCanvasText(ctx, cover.title || 'Document Title', W - 240);
    let y = 450;
    for (const line of titleLines.slice(0, 4)) {
      ctx.fillText(line, 130, y);
      y += 104;
    }

    ctx.strokeStyle = accent;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(130, y + 10);
    ctx.lineTo(360, y + 10);
    ctx.stroke();

    ctx.fillStyle = '#475569';
    ctx.font = '400 38px "DM Sans", "Noto Sans Devanagari", system-ui, sans-serif';
    const subLines = wrapCanvasText(ctx, cover.subtitle || '', W - 240);
    let sy = y + 90;
    for (const line of subLines.slice(0, 3)) {
      ctx.fillText(line, 130, sy);
      sy += 54;
    }

    ctx.fillStyle = '#0F172A';
    ctx.font = '600 30px "DM Sans", "Noto Sans Devanagari", system-ui, sans-serif';
    if (cover.author) ctx.fillText(cover.author, 130, H - 240);
    ctx.fillStyle = '#64748B';
    ctx.font = '400 28px "DM Sans", "Noto Sans Devanagari", system-ui, sans-serif';
    if (cover.institution) ctx.fillText(cover.institution, 130, H - 188);
    if (cover.date) ctx.fillText(cover.date, 130, H - 136);
  } else {
    // Academic (centered formal cover ideal for reports, assignments, theses)
    if (bgImg) {
      ctx.save();
      ctx.globalAlpha = Math.max(0.1, 1 - (cover.scrimOpacity ?? 0.6));
      drawCoverImage(ctx, bgImg, 0, 0, W, H);
      ctx.restore();
    }
    ctx.fillStyle = accent;
    ctx.fillRect(0, 0, W, 24);
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 2;
    ctx.strokeRect(70, 74, W - 140, H - 148);

    ctx.textAlign = 'center';
    ctx.fillStyle = '#334155';
    ctx.font = '600 30px "Plus Jakarta Sans", "Noto Sans Devanagari", system-ui, sans-serif';
    if (cover.institution) ctx.fillText(cover.institution, W / 2, 230);

    ctx.fillStyle = accent;
    ctx.font = '600 26px "DM Sans", "Noto Sans Devanagari", system-ui, sans-serif';
    if (cover.kicker) ctx.fillText(cover.kicker, W / 2, 410);

    ctx.fillStyle = '#0F172A';
    ctx.font = '700 76px "Plus Jakarta Sans", "Noto Sans Devanagari", system-ui, sans-serif';
    const titleLines = wrapCanvasText(ctx, cover.title || 'Document Title', W - 260);
    let y = 620;
    for (const line of titleLines.slice(0, 4)) {
      ctx.fillText(line, W / 2, y);
      y += 92;
    }

    ctx.strokeStyle = accent;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(W / 2 - 120, y + 10);
    ctx.lineTo(W / 2 + 120, y + 10);
    ctx.stroke();

    ctx.fillStyle = '#475569';
    ctx.font = '400 36px "DM Sans", "Noto Sans Devanagari", system-ui, sans-serif';
    const subLines = wrapCanvasText(ctx, cover.subtitle || '', W - 260);
    let sy = y + 86;
    for (const line of subLines.slice(0, 3)) {
      ctx.fillText(line, W / 2, sy);
      sy += 50;
    }

    ctx.fillStyle = '#0F172A';
    ctx.font = '600 32px "DM Sans", "Noto Sans Devanagari", system-ui, sans-serif';
    if (cover.author) ctx.fillText(cover.author, W / 2, H - 270);
    ctx.fillStyle = '#64748B';
    ctx.font = '400 28px "DM Sans", "Noto Sans Devanagari", system-ui, sans-serif';
    if (cover.date) ctx.fillText(cover.date, W / 2, H - 210);
  }

  const jpegUrl = canvas.toDataURL('image/jpeg', 0.9);
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = 240;
  thumbCanvas.height = Math.round((H / W) * 240);
  thumbCanvas.getContext('2d')?.drawImage(canvas, 0, 0, thumbCanvas.width, thumbCanvas.height);
  const thumbnailDataUrl = thumbCanvas.toDataURL('image/jpeg', 0.72);

  const pdfDoc = await PDFDocument.create();
  const pageW = 595.28;
  const pageH = 841.89;
  const page = pdfDoc.addPage([pageW, pageH]);
  const bytes = await dataUrlToUint8Array(jpegUrl);
  const jpg = await pdfDoc.embedJpg(bytes);
  page.drawImage(jpg, { x: 0, y: 0, width: pageW, height: pageH });
  const pdfBytes = await pdfDoc.save();

  return {
    blob: new Blob([pdfBytes.buffer as ArrayBuffer], { type: 'application/pdf' }),
    thumbnailDataUrl,
    width: pageW,
    height: pageH,
  };
}
