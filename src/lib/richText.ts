import type { RichTextRun } from '../types';

export interface RunBaseStyle {
  bold?: boolean;
  italic?: boolean;
  color?: string;
  fontSize?: number;
}

export interface WrappedRichLine {
  runs: Array<RichTextRun & { width: number }>;
  totalWidth: number;
  maxFontSize: number;
}

function sameStyle(a: RichTextRun, b: RichTextRun): boolean {
  return (
    Boolean(a.bold) === Boolean(b.bold) &&
    Boolean(a.italic) === Boolean(b.italic) &&
    (a.color || '') === (b.color || '') &&
    (a.fontSize ?? null) === (b.fontSize ?? null)
  );
}

/** Ensures a valid normalized array of runs with adjacent identical styles merged. */
export function normalizeRuns(
  runs: RichTextRun[] | undefined,
  fallbackText = '',
  baseStyle?: RunBaseStyle
): RichTextRun[] {
  const source: RichTextRun[] =
    runs && runs.length > 0
      ? runs
      : fallbackText
        ? [
            {
              text: fallbackText,
              bold: baseStyle?.bold,
              italic: baseStyle?.italic,
              color: baseStyle?.color,
              fontSize: baseStyle?.fontSize,
            },
          ]
        : [];

  const merged: RichTextRun[] = [];
  for (const r of source) {
    if (!r.text) continue;
    const cleaned: RichTextRun = { text: r.text };
    if (r.bold) cleaned.bold = true;
    if (r.italic) cleaned.italic = true;
    if (r.color) cleaned.color = r.color;
    if (typeof r.fontSize === 'number' && Number.isFinite(r.fontSize) && r.fontSize > 0) {
      cleaned.fontSize = r.fontSize;
    }
    const prev = merged[merged.length - 1];
    if (prev && sameStyle(prev, cleaned)) {
      prev.text += cleaned.text;
    } else {
      merged.push(cleaned);
    }
  }
  return merged;
}

export function getPlainTextFromRuns(runs: RichTextRun[] | undefined, fallback = ''): string {
  if (!runs || runs.length === 0) return fallback;
  return runs.map((r) => r.text).join('');
}

/** Returns true if any run overrides the element's base style. */
export function hasPerRunFormatting(
  runs: RichTextRun[] | undefined,
  baseStyle: RunBaseStyle
): boolean {
  if (!runs || runs.length === 0) return false;
  if (runs.length > 1) return true;
  const r = runs[0];
  return (
    Boolean(r.bold) !== Boolean(baseStyle.bold) ||
    Boolean(r.italic) !== Boolean(baseStyle.italic) ||
    (r.color && baseStyle.color ? r.color.toLowerCase() !== baseStyle.color.toLowerCase() : Boolean(r.color)) ||
    (typeof r.fontSize === 'number' && typeof baseStyle.fontSize === 'number'
      ? Math.abs(r.fontSize - baseStyle.fontSize) > 0.1
      : typeof r.fontSize === 'number')
  );
}

/** Materializes effective runs where every run carries explicit resolved bold/italic/color/fontSize. */
export function resolveRunsWithDefaults(
  runs: RichTextRun[] | undefined,
  fallbackText: string,
  baseStyle: Required<Pick<RunBaseStyle, 'fontSize' | 'color'>> & {
    bold?: boolean;
    italic?: boolean;
  }
): RichTextRun[] {
  const norm = normalizeRuns(runs, fallbackText, baseStyle);
  return norm.map((r) => ({
    text: r.text,
    bold: r.bold ?? baseStyle.bold ?? false,
    italic: r.italic ?? baseStyle.italic ?? false,
    color: r.color || baseStyle.color,
    fontSize: typeof r.fontSize === 'number' ? r.fontSize : baseStyle.fontSize,
  }));
}

/**
 * Applies a partial style patch strictly to character indices [start, end).
 * Characters outside the range keep their exact formatting.
 */
export function applyStyleToRange(
  runs: RichTextRun[],
  start: number,
  end: number,
  patch: Partial<RunBaseStyle>,
  baseStyle?: RunBaseStyle
): RichTextRun[] {
  const s = Math.max(0, Math.min(start, end));
  const e = Math.max(s, Math.max(start, end));
  if (s === e) return normalizeRuns(runs, '', baseStyle);

  const out: RichTextRun[] = [];
  let cursor = 0;

  for (const run of runs) {
    const rStart = cursor;
    const rEnd = cursor + run.text.length;
    cursor = rEnd;

    if (rEnd <= s || rStart >= e) {
      out.push({ ...run });
      continue;
    }

    if (rStart < s) {
      out.push({ ...run, text: run.text.slice(0, s - rStart) });
    }

    const midStart = Math.max(rStart, s) - rStart;
    const midEnd = Math.min(rEnd, e) - rStart;
    const updated: RichTextRun = {
      ...run,
      text: run.text.slice(midStart, midEnd),
    };
    if ('bold' in patch) updated.bold = patch.bold;
    if ('italic' in patch) updated.italic = patch.italic;
    if ('color' in patch) updated.color = patch.color;
    if ('fontSize' in patch) updated.fontSize = patch.fontSize;
    out.push(updated);

    if (rEnd > e) {
      out.push({ ...run, text: run.text.slice(e - rStart) });
    }
  }

  return normalizeRuns(out, '', baseStyle);
}

/** Reads the effective formatting at a selection range or caret position. */
export function getStyleAtRange(
  runs: RichTextRun[],
  start: number,
  end: number,
  baseStyle: RunBaseStyle
): Required<Pick<RunBaseStyle, 'bold' | 'italic' | 'color' | 'fontSize'>> {
  const fallback = {
    bold: Boolean(baseStyle.bold),
    italic: Boolean(baseStyle.italic),
    color: baseStyle.color || '#0F172A',
    fontSize: baseStyle.fontSize || 16,
  };
  if (runs.length === 0) return fallback;

  const s = Math.max(0, Math.min(start, end));
  const e = Math.max(s, Math.max(start, end));
  const probeStart = s === e ? Math.max(0, s - 1) : s;
  const probeEnd = s === e ? probeStart + 1 : e;

  let cursor = 0;
  let first: RichTextRun | null = null;
  for (const run of runs) {
    const rStart = cursor;
    const rEnd = cursor + run.text.length;
    cursor = rEnd;
    if (rEnd <= probeStart || rStart >= probeEnd) continue;
    if (!first) {
      first = run;
      break;
    }
  }

  if (!first) return fallback;
  return {
    bold: first.bold ?? fallback.bold,
    italic: first.italic ?? fallback.italic,
    color: first.color || fallback.color,
    fontSize: typeof first.fontSize === 'number' ? first.fontSize : fallback.fontSize,
  };
}

/**
 * Splits rich text runs into character-level style slices, diffs oldText -> newText,
 * and ensures newly inserted characters inherit `activeStyle` while untouched characters
 * retain their original styles.
 */
export function reconcileTextEditWithRuns(
  prevRuns: RichTextRun[],
  newText: string,
  activeStyle: RunBaseStyle
): RichTextRun[] {
  const prevText = getPlainTextFromRuns(prevRuns, '');
  if (prevText === newText) return normalizeRuns(prevRuns, newText, activeStyle);

  // Common prefix length
  let prefix = 0;
  const minLen = Math.min(prevText.length, newText.length);
  while (prefix < minLen && prevText[prefix] === newText[prefix]) prefix++;

  // Common suffix length (without overlapping prefix)
  let suffix = 0;
  const maxSuffix = minLen - prefix;
  while (
    suffix < maxSuffix &&
    prevText[prevText.length - 1 - suffix] === newText[newText.length - 1 - suffix]
  ) {
    suffix++;
  }

  const inserted = newText.slice(prefix, newText.length - suffix);
  const prevTailStart = prevText.length - suffix;

  const out: RichTextRun[] = [];
  let cursor = 0;

  // Keep prefix runs intact
  for (const run of prevRuns) {
    const rStart = cursor;
    const rEnd = cursor + run.text.length;
    cursor = rEnd;
    if (rStart >= prefix) break;
    const take = Math.min(rEnd, prefix) - rStart;
    if (take > 0) out.push({ ...run, text: run.text.slice(0, take) });
  }

  // Inserted text inherits activeStyle (from toolbar / caret)
  if (inserted) {
    out.push({
      text: inserted,
      bold: activeStyle.bold,
      italic: activeStyle.italic,
      color: activeStyle.color,
      fontSize: activeStyle.fontSize,
    });
  }

  // Keep suffix runs intact
  if (suffix > 0) {
    cursor = 0;
    for (const run of prevRuns) {
      const rStart = cursor;
      const rEnd = cursor + run.text.length;
      cursor = rEnd;
      if (rEnd <= prevTailStart) continue;
      const from = Math.max(0, prevTailStart - rStart);
      if (from < run.text.length) out.push({ ...run, text: run.text.slice(from) });
    }
  }

  return normalizeRuns(out, newText, activeStyle);
}

/**
 * Word-wraps rich-text runs into lines while preserving per-run bold/italic/color/fontSize.
 * Properly breaks on explicit newlines and spaces, and breaks oversized unspaced tokens.
 */
export function wrapRichLines(
  runs: RichTextRun[],
  maxWidth: number,
  measureRun: (text: string, run: RichTextRun) => number,
  fallbackFontSize = 16
): WrappedRichLine[] {
  const safeMaxW = Math.max(fallbackFontSize, maxWidth);
  const lines: WrappedRichLine[] = [];
  let curRuns: Array<RichTextRun & { width: number }> = [];
  let curWidth = 0;
  let curMaxFs = fallbackFontSize;

  const pushLine = () => {
    // Trim trailing spaces on wrapped line end for clean center/right alignment
    while (curRuns.length > 0 && curRuns[curRuns.length - 1].text === ' ') {
      const popped = curRuns.pop()!;
      curWidth = Math.max(0, curWidth - popped.width);
    }
    const maxFs = curRuns.reduce((m, r) => Math.max(m, r.fontSize || fallbackFontSize), fallbackFontSize);
    lines.push({ runs: curRuns, totalWidth: curWidth, maxFontSize: curRuns.length ? maxFs : curMaxFs });
    curRuns = [];
    curWidth = 0;
    curMaxFs = fallbackFontSize;
  };

  const appendAtom = (atomText: string, style: RichTextRun, width: number) => {
    if (!atomText) return;
    const prev = curRuns[curRuns.length - 1];
    if (prev && sameStyle(prev, style)) {
      prev.text += atomText;
      prev.width += width;
    } else {
      curRuns.push({ ...style, text: atomText, width });
    }
    curWidth += width;
    curMaxFs = Math.max(curMaxFs, style.fontSize || fallbackFontSize);
  };

  // Tokenize runs into explicit newlines, whitespace, and words preserving style
  interface Atom {
    kind: 'newline' | 'space' | 'word';
    segments: Array<{ text: string; style: RichTextRun; width: number }>;
    totalWidth: number;
  }

  const atoms: Atom[] = [];
  let pendingWord: Array<{ text: string; style: RichTextRun; width: number }> = [];
  let pendingWordW = 0;

  const flushWord = () => {
    if (pendingWord.length > 0) {
      atoms.push({ kind: 'word', segments: pendingWord, totalWidth: pendingWordW });
      pendingWord = [];
      pendingWordW = 0;
    }
  };

  for (const run of runs) {
    if (!run.text) continue;
    const parts = run.text.split(/(\n|\s+)/);
    for (const part of parts) {
      if (!part) continue;
      if (part === '\n') {
        flushWord();
        atoms.push({ kind: 'newline', segments: [], totalWidth: 0 });
      } else if (/^\s+$/.test(part)) {
        flushWord();
        // Handle multi-line whitespace tokens safely
        const subLines = part.split('\n');
        subLines.forEach((sl, idx) => {
          if (idx > 0) atoms.push({ kind: 'newline', segments: [], totalWidth: 0 });
          if (sl) {
            const w = measureRun(sl, run);
            atoms.push({ kind: 'space', segments: [{ text: sl, style: run, width: w }], totalWidth: w });
          }
        });
      } else {
        const w = measureRun(part, run);
        pendingWord.push({ text: part, style: run, width: w });
        pendingWordW += w;
      }
    }
  }
  flushWord();

  if (atoms.length === 0) {
    return [{ runs: [], totalWidth: 0, maxFontSize: fallbackFontSize }];
  }

  for (const atom of atoms) {
    if (atom.kind === 'newline') {
      pushLine();
      continue;
    }

    if (atom.kind === 'space') {
      if (curRuns.length === 0) continue; // Don't start wrapped line with leading space
      if (curWidth + atom.totalWidth <= safeMaxW) {
        for (const seg of atom.segments) appendAtom(seg.text, seg.style, seg.width);
      } else {
        pushLine();
      }
      continue;
    }

    // Word atom
    if (curRuns.length > 0 && curWidth + atom.totalWidth > safeMaxW) {
      pushLine();
    }

    if (atom.totalWidth <= safeMaxW) {
      for (const seg of atom.segments) appendAtom(seg.text, seg.style, seg.width);
    } else {
      // Break oversized unspaced word character-by-character preserving styles
      for (const seg of atom.segments) {
        for (const ch of Array.from(seg.text)) {
          const cw = measureRun(ch, seg.style);
          if (curRuns.length > 0 && curWidth + cw > safeMaxW) {
            pushLine();
          }
          appendAtom(ch, seg.style, cw);
        }
      }
    }
  }

  if (curRuns.length > 0 || lines.length === 0) {
    pushLine();
  }

  return lines;
}

/** Converts a CSS color string (`rgb(...)`, `#abc`, `#aabbcc`) to normalized `#RRGGBB`. */
export function normalizeCssColorToHex(color: string | undefined, fallback = '#0F172A'): string {
  if (!color) return fallback;
  const trimmed = color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const r = trimmed[1];
    const g = trimmed[2];
    const b = trimmed[3];
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  const rgbMatch = trimmed.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/i);
  if (rgbMatch) {
    const hex = [rgbMatch[1], rgbMatch[2], rgbMatch[3]]
      .map((n) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0'))
      .join('');
    return `#${hex}`.toUpperCase();
  }
  return fallback;
}
