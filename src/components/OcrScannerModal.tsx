import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ScanText,
  Search,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type { PdfPageMeta } from '../types';
import {
  countOccurrences,
  createOcrSession,
  findOcrSnippet,
  OCR_LANGUAGES,
  type OcrSession,
} from '../lib/ocrEngine';
import { downloadBlob, sanitizeFileName } from '../lib/utils';

interface OcrScannerModalProps {
  open: boolean;
  docTitle: string;
  pages: PdfPageMeta[];
  currentPageIdx: number;
  ocrTextByPage: Record<string, string>;
  getPageCanvas: (pageIndex: number, enhanceContrast: boolean) => Promise<HTMLCanvasElement | null>;
  onSaveOcrResults: (updates: Record<string, string>) => Promise<void>;
  onClearPageOcr: (pageKey: string) => Promise<void>;
  onJumpToPage: (pageIndex: number) => void;
  onClose: () => void;
  onNotify: (msg: string, type?: 'info' | 'success' | 'error') => void;
}

function getPageKey(pages: PdfPageMeta[], idx: number): string {
  return pages[idx]?.id || String(idx);
}

function HighlightedText({ text, query }: { text: string; query: string }) {
  const cleanQuery = query.trim();
  if (!cleanQuery) return <>{text}</>;

  const lower = text.toLowerCase();
  const qLower = cleanQuery.toLowerCase();
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let matchIdx = lower.indexOf(qLower, cursor);
  let key = 0;

  while (matchIdx !== -1) {
    if (matchIdx > cursor) {
      parts.push(text.slice(cursor, matchIdx));
    }
    parts.push(
      <mark
        key={key++}
        className="rounded-xs bg-amber-200 px-0.5 text-slate-900 dark:bg-amber-400/40 dark:text-amber-100"
      >
        {text.slice(matchIdx, matchIdx + cleanQuery.length)}
      </mark>
    );
    cursor = matchIdx + cleanQuery.length;
    matchIdx = lower.indexOf(qLower, cursor);
  }
  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return <>{parts}</>;
}

export const OcrScannerModal: React.FC<OcrScannerModalProps> = ({
  open,
  docTitle,
  pages,
  currentPageIdx,
  ocrTextByPage,
  getPageCanvas,
  onSaveOcrResults,
  onClearPageOcr,
  onJumpToPage,
  onClose,
  onNotify,
}) => {
  const [tab, setTab] = useState<'scan' | 'search'>('scan');
  const [language, setLanguage] = useState('eng');
  const [enhanceContrast, setEnhanceContrast] = useState(true);
  const [selectedIdx, setSelectedIdx] = useState(currentPageIdx);
  const [draftText, setDraftText] = useState('');
  const [confidenceByKey, setConfidenceByKey] = useState<Record<string, number>>({});

  // Running scan state
  const [running, setRunning] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [progress, setProgress] = useState(0); // 0..1
  const [batchLabel, setBatchLabel] = useState('');
  const [errorText, setErrorText] = useState<string | null>(null);
  const cancelRef = useRef(false);
  const sessionRef = useRef<OcrSession | null>(null);

  // In-PDF offline search state
  const [searchQuery, setSearchQuery] = useState('');

  useEffect(() => {
    if (open) {
      setSelectedIdx(currentPageIdx);
      setErrorText(null);
    }
  }, [open, currentPageIdx]);

  const selectedKey = getPageKey(pages, selectedIdx);
  const savedSelectedText = ocrTextByPage[selectedKey] || '';

  useEffect(() => {
    setDraftText(savedSelectedText);
  }, [selectedKey, savedSelectedText]);

  // Terminate worker cleanly if modal unmounts mid-scan
  useEffect(() => {
    return () => {
      cancelRef.current = true;
      if (sessionRef.current) {
        void sessionRef.current.terminate();
        sessionRef.current = null;
      }
    };
  }, []);

  const scannedCount = useMemo(() => {
    return pages.reduce((acc, p, idx) => {
      const key = p.id || String(idx);
      return ocrTextByPage[key]?.trim() ? acc + 1 : acc;
    }, 0);
  }, [pages, ocrTextByPage]);

  const totalWords = useMemo(() => {
    return pages.reduce((acc, p, idx) => {
      const key = p.id || String(idx);
      const t = ocrTextByPage[key]?.trim();
      return t ? acc + t.split(/\s+/).filter(Boolean).length : acc;
    }, 0);
  }, [pages, ocrTextByPage]);

  const searchMatches = useMemo(() => {
    const q = searchQuery.trim();
    if (!q) return [];
    const results: Array<{
      pageIndex: number;
      snippet: string;
      count: number;
    }> = [];
    pages.forEach((p, idx) => {
      const key = p.id || String(idx);
      const text = ocrTextByPage[key] || '';
      const count = countOccurrences(text, q);
      if (count > 0) {
        const snippet = findOcrSnippet(text, q, 64) || '';
        results.push({ pageIndex: idx, snippet, count });
      }
    });
    return results;
  }, [pages, ocrTextByPage, searchQuery]);

  if (!open) return null;

  const isDirty = draftText !== savedSelectedText;
  const draftWordCount = draftText.trim() ? draftText.trim().split(/\s+/).filter(Boolean).length : 0;

  const runScanBatch = async (indices: number[]) => {
    if (indices.length === 0 || running) return;
    cancelRef.current = false;
    setRunning(true);
    setErrorText(null);
    setProgress(0);
    setBatchLabel(indices.length === 1 ? `Page ${indices[0] + 1}` : `0 / ${indices.length} pages`);
    setStatusText('Loading OCR engine...');

    const accumulatedUpdates: Record<string, string> = {};
    const confUpdates: Record<string, number> = {};
    let completed = 0;

    try {
      const session = await createOcrSession(language, (u) => {
        if (cancelRef.current) return;
        setStatusText(u.status);
        if (indices.length === 1) {
          setProgress(u.progress);
        }
      });
      sessionRef.current = session;

      for (let i = 0; i < indices.length; i++) {
        if (cancelRef.current) break;
        const pageIdx = indices[i];
        const key = getPageKey(pages, pageIdx);
        setSelectedIdx(pageIdx);
        setBatchLabel(
          indices.length === 1 ? `Page ${pageIdx + 1}` : `Page ${i + 1} of ${indices.length}`
        );
        setStatusText(`Rendering page ${pageIdx + 1}...`);

        const canvas = await getPageCanvas(pageIdx, enhanceContrast);
        if (!canvas) {
          continue;
        }
        if (cancelRef.current) break;

        const res = await session.recognizeCanvas(canvas, (u) => {
          if (cancelRef.current) return;
          setStatusText(u.status);
          const overall = (i + u.progress) / indices.length;
          setProgress(overall);
        });

        if (cancelRef.current) break;
        accumulatedUpdates[key] = res.text;
        confUpdates[key] = res.confidence;
        completed += 1;
        setProgress((i + 1) / indices.length);

        // Save incrementally after each page so progress persists offline even if interrupted
        await onSaveOcrResults({ [key]: res.text });
        setConfidenceByKey((prev) => ({ ...prev, [key]: res.confidence }));
        if (pageIdx === selectedIdx || indices.length === 1) {
          setDraftText(res.text);
        }
      }

      if (cancelRef.current) {
        setStatusText(`Stopped after ${completed} ${completed === 1 ? 'page' : 'pages'}.`);
        onNotify(
          completed > 0
            ? `OCR stopped. Saved ${completed} scanned ${completed === 1 ? 'page' : 'pages'} offline.`
            : 'OCR scan cancelled.',
          'info'
        );
      } else {
        setStatusText('Scan complete — saved locally for offline search');
        setProgress(1);
        const totalScannedWords = Object.values(accumulatedUpdates).reduce(
          (sum, t) => sum + (t.trim() ? t.trim().split(/\s+/).filter(Boolean).length : 0),
          0
        );
        onNotify(
          `OCR saved ${completed} ${completed === 1 ? 'page' : 'pages'} (${totalScannedWords} words) for offline search.`,
          'success'
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'OCR failed.';
      setErrorText(
        navigator.onLine
          ? `OCR error: ${msg}`
          : 'OCR engine language data is not cached offline yet. Connect once to download the language pack, then OCR will work offline.'
      );
      setStatusText('Unable to complete scan');
    } finally {
      if (sessionRef.current) {
        try {
          await sessionRef.current.terminate();
        } catch {
          // ignore
        }
        sessionRef.current = null;
      }
      setRunning(false);
    }
  };

  const handleCancel = () => {
    cancelRef.current = true;
    setStatusText('Stopping...');
  };

  const handleSaveManualEdit = async () => {
    await onSaveOcrResults({ [selectedKey]: draftText.trim() });
    onNotify(`Saved OCR text for Page ${selectedIdx + 1}.`, 'success');
  };

  const handleExportTxt = () => {
    const sections = pages
      .map((p, idx) => {
        const key = p.id || String(idx);
        const text = ocrTextByPage[key]?.trim();
        if (!text) return null;
        return `--- Page ${idx + 1} ---\n${text}`;
      })
      .filter(Boolean);

    if (sections.length === 0) {
      onNotify('No extracted OCR text to export yet.', 'info');
      return;
    }
    const blob = new Blob([sections.join('\n\n')], { type: 'text/plain;charset=utf-8' });
    downloadBlob(blob, `${sanitizeFileName(docTitle)}-ocr.txt`);
    onNotify('Exported OCR text as .txt file.', 'success');
  };

  const handleClose = () => {
    if (running) {
      cancelRef.current = true;
    }
    onClose();
  };

  const allIndices = pages.map((_, i) => i);

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end justify-center bg-slate-950/50 backdrop-blur-[1px] sm:items-center sm:p-4"
      onClick={handleClose}
      role="dialog"
      aria-modal="true"
      aria-label="OCR Scanning Tool"
    >
      <div
        className="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border border-slate-200 bg-white text-slate-900 shadow-2xl dark:border-slate-700 dark:bg-[#131720] dark:text-slate-100 sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
              <ScanText className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-semibold">OCR Text Scanner</h2>
              <p className="truncate text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {scannedCount} of {pages.length} {pages.length === 1 ? 'page' : 'pages'} indexed ·{' '}
                {totalWords} words saved offline
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close OCR scanner"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
        </header>

        {/* Tabs */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2 dark:border-slate-800 dark:bg-slate-900/50">
          <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-0.5 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => setTab('scan')}
              className={`flex min-h-[34px] items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors ${
                tab === 'scan'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <ScanText className="h-3.5 w-3.5" />
              <span>Scan Pages</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('search')}
              className={`flex min-h-[34px] items-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors ${
                tab === 'search'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Search className="h-3.5 w-3.5" />
              <span>Search Text</span>
              {scannedCount > 0 && (
                <span className="ml-0.5 text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                  ({scannedCount})
                </span>
              )}
            </button>
          </div>

          {scannedCount > 0 && (
            <button
              type="button"
              onClick={handleExportTxt}
              className="flex min-h-[34px] items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Export .txt</span>
            </button>
          )}
        </div>

        {/* Scrollable Body */}
        <div className="scroll-touch min-h-0 flex-1 overflow-y-auto overscroll-y-contain p-4 pb-safe">
          {tab === 'scan' ? (
            <div className="space-y-4">
              {/* Controls */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="ocr-lang"
                    className="block text-xs font-medium text-slate-600 dark:text-slate-400"
                  >
                    Recognition Language
                  </label>
                  <select
                    id="ocr-lang"
                    disabled={running}
                    value={language}
                    onChange={(e) => setLanguage(e.target.value)}
                    className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 text-sm text-slate-900 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  >
                    {OCR_LANGUAGES.map((opt) => (
                      <option key={opt.code} value={opt.code}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <label className="flex items-center gap-2.5 self-end rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-900/60 dark:text-slate-300">
                  <input
                    type="checkbox"
                    disabled={running}
                    checked={enhanceContrast}
                    onChange={(e) => setEnhanceContrast(e.target.checked)}
                    className="h-4 w-4 accent-blue-700"
                  />
                  <span>Enhance contrast for faint scans</span>
                </label>
              </div>

              {/* Action Buttons */}
              <div className="flex flex-wrap items-center gap-2">
                {running ? (
                  <button
                    type="button"
                    onClick={handleCancel}
                    className="flex min-h-[42px] items-center gap-2 rounded-lg bg-red-600 px-4 py-2 text-xs font-medium text-white hover:bg-red-700"
                  >
                    <Square className="h-3.5 w-3.5 fill-current" />
                    <span>Cancel Scan</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => void runScanBatch([selectedIdx])}
                      className="flex min-h-[42px] items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 active:scale-[0.98]"
                    >
                      <ScanText className="h-4 w-4" />
                      <span>
                        {ocrTextByPage[selectedKey]?.trim()
                          ? `Re-scan Page ${selectedIdx + 1}`
                          : `Scan Page ${selectedIdx + 1}`}
                      </span>
                    </button>
                    {pages.length > 1 && (
                      <button
                        type="button"
                        onClick={() => void runScanBatch(allIndices)}
                        className="flex min-h-[42px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
                      >
                        <span>Scan All Pages ({pages.length})</span>
                      </button>
                    )}
                  </>
                )}
              </div>

              {/* Progress Bar */}
              {(running || progress > 0) && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-900/70">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="truncate font-medium text-slate-700 dark:text-slate-200">
                      {batchLabel ? `${batchLabel} · ` : ''}
                      {statusText}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-slate-500 tabular-nums">
                      {Math.round(progress * 100)}%
                    </span>
                  </div>
                  <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
                    <div
                      className="h-full rounded-full bg-blue-700 transition-all duration-150"
                      style={{ width: `${Math.max(2, Math.round(progress * 100))}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Honest Error Banner */}
              {errorText && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200">
                  {errorText}
                </div>
              )}

              {/* Page Selector Strip */}
              {pages.length > 1 && (
                <div>
                  <div className="mb-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    Select page to inspect or edit saved text
                  </div>
                  <div className="flex gap-1.5 overflow-x-auto pb-1">
                    {pages.map((p, idx) => {
                      const key = p.id || String(idx);
                      const hasText = Boolean(ocrTextByPage[key]?.trim());
                      const active = idx === selectedIdx;
                      return (
                        <button
                          key={key}
                          type="button"
                          disabled={running}
                          onClick={() => setSelectedIdx(idx)}
                          className={`flex h-9 min-w-[42px] shrink-0 items-center justify-center gap-1 rounded-lg border px-2 text-xs font-medium tabular-nums transition-colors ${
                            active
                              ? 'border-blue-700 bg-blue-700 text-white'
                              : hasText
                                ? 'border-blue-300 bg-blue-50 text-blue-800 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-200'
                                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                          }`}
                        >
                          <span>{idx + 1}</span>
                          {hasText && !active && <Check className="h-3 w-3" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Extracted Editable Text */}
              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-slate-700 dark:text-slate-200">
                    Page {selectedIdx + 1} Extracted Text
                    {confidenceByKey[selectedKey] !== undefined && (
                      <span className="ml-2 font-normal text-slate-500 tabular-nums">
                        {confidenceByKey[selectedKey]}% confidence
                      </span>
                    )}
                  </span>
                  <span className="text-slate-500 tabular-nums">{draftWordCount} words</span>
                </div>
                <textarea
                  value={draftText}
                  onChange={(e) => setDraftText(e.target.value)}
                  disabled={running}
                  rows={8}
                  placeholder="Tap 'Scan Page' to extract text from this scanned PDF page. You can edit any recognition mistakes before saving."
                  className="w-full rounded-lg border border-slate-300 bg-white p-3 font-mono text-xs leading-relaxed text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-500/20 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={!isDirty || running}
                      onClick={() => void handleSaveManualEdit()}
                      className="flex min-h-[38px] items-center gap-1.5 rounded-lg bg-blue-700 px-3 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-40"
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>Save Edits</span>
                    </button>
                    <button
                      type="button"
                      disabled={!draftText.trim()}
                      onClick={() => {
                        void navigator.clipboard.writeText(draftText);
                        onNotify('OCR text copied to clipboard.', 'success');
                      }}
                      className="flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-300 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy</span>
                    </button>
                  </div>
                  {savedSelectedText && (
                    <button
                      type="button"
                      disabled={running}
                      onClick={() => void onClearPageOcr(selectedKey)}
                      className="flex min-h-[38px] items-center gap-1 rounded-lg px-2.5 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-40 dark:text-red-400 dark:hover:bg-red-950/40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Clear Page</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Offline In-PDF Search Input */}
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  autoFocus
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search inside scanned OCR text..."
                  className="h-11 w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                />
              </div>

              {scannedCount === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 py-10 text-center dark:border-slate-700">
                  <ScanText className="mx-auto h-7 w-7 text-slate-400" />
                  <p className="mt-2 text-sm font-medium text-slate-700 dark:text-slate-300">
                    No pages scanned yet
                  </p>
                  <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                    Run OCR from the Scan Pages tab to extract and search text offline.
                  </p>
                  <button
                    type="button"
                    onClick={() => setTab('scan')}
                    className="mt-4 min-h-[40px] rounded-lg bg-blue-700 px-4 text-xs font-medium text-white hover:bg-blue-800"
                  >
                    Go to Scan Pages
                  </button>
                </div>
              ) : !searchQuery.trim() ? (
                <div className="space-y-2">
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Type any word or phrase above to search across {scannedCount} indexed{' '}
                    {scannedCount === 1 ? 'page' : 'pages'} offline.
                  </p>
                  <div className="divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                    {pages.map((p, idx) => {
                      const key = p.id || String(idx);
                      const text = ocrTextByPage[key]?.trim();
                      if (!text) return null;
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => {
                            onJumpToPage(idx);
                            onClose();
                          }}
                          className="flex w-full items-start justify-between gap-3 px-3 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/60"
                        >
                          <div className="min-w-0 flex-1">
                            <span className="text-xs font-semibold text-blue-700 dark:text-blue-400">
                              Page {idx + 1}
                            </span>
                            <p className="mt-0.5 line-clamp-2 text-xs text-slate-600 dark:text-slate-400">
                              {text}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : searchMatches.length === 0 ? (
                <p className="py-8 text-center text-sm text-slate-500 dark:text-slate-400">
                  No matches found for &ldquo;{searchQuery}&rdquo; across {scannedCount} scanned{' '}
                  {scannedCount === 1 ? 'page' : 'pages'}.
                </p>
              ) : (
                <div className="space-y-2">
                  <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    Found matches on {searchMatches.length}{' '}
                    {searchMatches.length === 1 ? 'page' : 'pages'}
                  </p>
                  <div className="divide-y divide-slate-200 overflow-hidden rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                    {searchMatches.map((m) => (
                      <button
                        key={m.pageIndex}
                        type="button"
                        onClick={() => {
                          onJumpToPage(m.pageIndex);
                          onClose();
                        }}
                        className="block w-full px-3.5 py-3 text-left transition-colors hover:bg-blue-50/50 dark:hover:bg-blue-950/30"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-blue-700 dark:text-blue-400">
                            Page {m.pageIndex + 1}
                          </span>
                          <span className="text-[11px] text-slate-500 tabular-nums">
                            {m.count} {m.count === 1 ? 'match' : 'matches'}
                          </span>
                        </div>
                        <p className="mt-1 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
                          <HighlightedText text={m.snippet} query={searchQuery} />
                        </p>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
