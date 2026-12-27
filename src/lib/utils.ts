export function uid(prefix = 'id'): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return `${prefix}_${crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const idx = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const val = bytes / Math.pow(1024, idx);
  return `${val >= 100 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

export function formatRelativeTime(timestamp: number): string {
  const diff = Date.now() - timestamp;
  const sec = Math.floor(diff / 1000);
  if (sec < 45) return 'Just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d ago`;
  return new Date(timestamp).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: new Date(timestamp).getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined,
  });
}

export function sanitizeFileName(name: string, fallback = 'document'): string {
  const cleaned = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  return cleaned.length > 0 ? cleaned.slice(0, 120) : fallback;
}

export function stripExtension(name: string): string {
  return name.replace(/\.[^.]+$/, '') || name;
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = sanitizeFileName(fileName);
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 1500);
}

export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Unable to decode image'));
    img.src = src;
  });
}

export async function dataUrlToUint8Array(dataUrl: string): Promise<Uint8Array> {
  const res = await fetch(dataUrl);
  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
}

export async function processImageFile(
  file: File,
  maxDimension = 1800,
  quality = 0.85
): Promise<{ dataUrl: string; width: number; height: number; sizeBytes: number }> {
  const rawUrl = await readFileAsDataUrl(file);
  const img = await loadImage(rawUrl);
  let w = img.naturalWidth;
  let h = img.naturalHeight;
  if (w > maxDimension || h > maxDimension) {
    const scale = maxDimension / Math.max(w, h);
    w = Math.round(w * scale);
    h = Math.round(h * scale);
  }
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  // Preserve PNG transparency if small PNG, else JPEG
  const isPng = file.type === 'image/png';
  if (!isPng) {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);
  }
  ctx.drawImage(img, 0, 0, w, h);
  const mime = isPng ? 'image/png' : 'image/jpeg';
  const dataUrl = canvas.toDataURL(mime, quality);
  const sizeBytes = Math.round((dataUrl.length * 3) / 4);
  return { dataUrl, width: w, height: h, sizeBytes };
}

export async function renderCroppedRotatedImage(
  dataUrl: string,
  rotation: number,
  cropAspect: 'original' | '1:1' | '4:3' | '3:4' | '16:9',
  quality = 0.85,
  maxDim = 1800
): Promise<{ dataUrl: string; width: number; height: number }> {
  const img = await loadImage(dataUrl);
  let sx = 0;
  let sy = 0;
  let sw = img.naturalWidth;
  let sh = img.naturalHeight;

  const targetRatio =
    cropAspect === '1:1'
      ? 1
      : cropAspect === '4:3'
        ? 4 / 3
        : cropAspect === '3:4'
          ? 3 / 4
          : cropAspect === '16:9'
            ? 16 / 9
            : null;

  if (targetRatio) {
    const currentRatio = sw / sh;
    if (currentRatio > targetRatio) {
      const nextW = sh * targetRatio;
      sx = (sw - nextW) / 2;
      sw = nextW;
    } else if (currentRatio < targetRatio) {
      const nextH = sw / targetRatio;
      sy = (sh - nextH) / 2;
      sh = nextH;
    }
  }

  const normRot = ((rotation % 360) + 360) % 360;
  const swapped = normRot === 90 || normRot === 270;
  let outW = swapped ? sh : sw;
  let outH = swapped ? sw : sh;
  if (outW > maxDim || outH > maxDim) {
    const s = maxDim / Math.max(outW, outH);
    outW = Math.round(outW * s);
    outH = Math.round(outH * s);
  }

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(outW));
  canvas.height = Math.max(1, Math.round(outH));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((normRot * Math.PI) / 180);
  const drawW = swapped ? canvas.height : canvas.width;
  const drawH = swapped ? canvas.width : canvas.height;
  ctx.drawImage(img, sx, sy, sw, sh, -drawW / 2, -drawH / 2, drawW, drawH);

  return {
    dataUrl: canvas.toDataURL('image/jpeg', quality),
    width: canvas.width,
    height: canvas.height,
  };
}

export function hexToRgbNormalized(hex: string): { r: number; g: number; b: number } {
  const clean = hex.replace('#', '').trim();
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = parseInt(full || '000000', 16);
  return {
    r: ((num >> 16) & 255) / 255,
    g: ((num >> 8) & 255) / 255,
    b: (num & 255) / 255,
  };
}

export function validateUploadFile(file: File, maxMb = 100): string | null {
  if (file.size === 0) return `"${file.name}" is empty.`;
  if (file.size > maxMb * 1024 * 1024) {
    return `"${file.name}" exceeds the ${maxMb} MB safety limit.`;
  }
  const lower = file.name.toLowerCase();
  const allowed = ['.pdf', '.docx', '.pptx', '.jpg', '.jpeg', '.png', '.webp', '.txt'];
  if (!allowed.some((ext) => lower.endsWith(ext))) {
    return `"${file.name}" is not a supported format (PDF, DOCX, PPTX, JPG, PNG, WebP, TXT).`;
  }
  return null;
}

export function estimateJsonBytes(val: unknown): number {
  try {
    return new Blob([JSON.stringify(val)]).size;
  } catch {
    return 0;
  }
}
