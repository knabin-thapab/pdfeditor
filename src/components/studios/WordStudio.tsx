import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Collaboration from '@tiptap/extension-collaboration';
import TextAlign from '@tiptap/extension-text-align';
import Highlight from '@tiptap/extension-highlight';
import Image from '@tiptap/extension-image';
import { TextStyle } from '@tiptap/extension-text-style';
import { Color } from '@tiptap/extension-color';
import { FontFamily } from '@tiptap/extension-font-family';
import { Table } from '@tiptap/extension-table';
import { TableRow } from '@tiptap/extension-table-row';
import { TableHeader } from '@tiptap/extension-table-header';
import { TableCell } from '@tiptap/extension-table-cell';
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  BookOpen,
  BookText,
  ChevronDown,
  ChevronLeft,
  Columns3,
  Download,
  Eye,
  FilePlus2,
  FileUp,
  Heading1,
  Heading2,
  Highlighter,
  History,
  ImagePlus,
  Italic,
  List,
  ListOrdered,
  PanelLeft,
  Printer,
  Redo2,
  Rows3,
  Share2,
  SlidersHorizontal,
  Strikethrough,
  Table2,
  Trash2,
  Underline as UnderlineIcon,
  Undo2,
  Users,
  WifiOff,
} from 'lucide-react';
import type { CoverPageData, DocumentRecord, WordCollabMeta, WordDocState } from '../../types';
import { saveDocument, saveVersionSnapshot } from '../../lib/db';
import { exportWordToDocx, importDocxToHtml } from '../../lib/docxEngine';
import { exportWordToEpub } from '../../lib/epubEngine';
import { PageBreakNode } from '../../lib/wordPageBreak';
import { FontSize } from '../../lib/wordFontSize';
import { downloadBlob, formatBytes, processImageFile, sanitizeFileName } from '../../lib/utils';
import {
  createLiveblocksYjsConnection,
  getSavedDisplayName,
  type CollabSessionInfo,
  type CollabSyncStatus,
  type LiveblocksYjsConnection,
} from '../../lib/collabClient';
import { useAutosave } from '../../hooks/useAutosave';
import { SaveStatusIndicator } from '../ui/SaveStatusIndicator';
import { Modal } from '../ui/Modal';
import { PageThumbnailDrawer, type DrawerPageItem } from '../ui/PageThumbnailDrawer';
import { CoverPageEditor, CoverPagePreview } from '../CoverPageEditor';
import { WordShareModal } from '../WordShareModal';

const PAGE_BREAK_MARKER = '<div data-page-break="true"></div>';

function splitHtmlPages(html: string): string[] {
  const parser = new DOMParser();
  const parsed = parser.parseFromString(html || '<p></p>', 'text/html');
  const pages: string[] = [];
  let current: string[] = [];

  for (const node of Array.from(parsed.body.childNodes)) {
    if (
      node.nodeType === Node.ELEMENT_NODE &&
      (node as HTMLElement).getAttribute('data-page-break') === 'true'
    ) {
      pages.push(current.join('') || '<p></p>');
      current = [];
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      current.push((node as HTMLElement).outerHTML);
    } else if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) {
      current.push(`<p>${node.textContent}</p>`);
    }
  }
  pages.push(current.join('') || '<p></p>');
  return pages;
}

function joinHtmlPages(pages: string[]): string {
  return (pages.length > 0 ? pages : ['<p></p>']).join(PAGE_BREAK_MARKER);
}

function extractPageSnippet(pageHtml: string): string {
  const parsed = new DOMParser().parseFromString(pageHtml, 'text/html');
  return (parsed.body.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 140);
}

interface WordStudioProps {
  doc: DocumentRecord;
  collabSession?: CollabSessionInfo;
  onBack: () => void;
  onDocUpdated: (next: DocumentRecord) => void;
  onNotify: (msg: string, type?: 'info' | 'success' | 'error') => void;
}

const FONT_FAMILIES = [
  { label: 'DM Sans', value: 'DM Sans, sans-serif' },
  { label: 'Georgia', value: 'Georgia, serif' },
  { label: 'Calibri', value: 'Calibri, Arial, sans-serif' },
  { label: 'Times New Roman', value: '"Times New Roman", serif' },
  { label: 'JetBrains Mono', value: '"JetBrains Mono", monospace' },
];

export const WordStudio: React.FC<WordStudioProps> = ({
  doc,
  collabSession,
  onBack,
  onDocUpdated,
  onNotify,
}) => {
  const isSharedGuest = Boolean(collabSession && collabSession.mode === 'shared');
  const [ownerCollab, setOwnerCollab] = useState<WordCollabMeta | undefined>(
    () => (doc.state as WordDocState | undefined)?.collab
  );
  const [shareOpen, setShareOpen] = useState(false);
  const [collabConn, setCollabConn] = useState<LiveblocksYjsConnection | null>(null);
  const [collabStatus, setCollabStatus] = useState<CollabSyncStatus>('offline');
  const [collabError, setCollabError] = useState<string | null>(null);
  const [onlineCount, setOnlineCount] = useState(1);

  const activeSession = useMemo<CollabSessionInfo | null>(() => {
    if (collabSession) return collabSession;
    if (ownerCollab?.enabled && ownerCollab.roomId && ownerCollab.editToken) {
      return {
        mode: 'owner',
        docId: doc.id,
        docTitle: doc.title,
        roomId: ownerCollab.roomId,
        role: 'editor',
        token: ownerCollab.editToken,
        version: ownerCollab.version,
        expiresAt: ownerCollab.expiresAt,
        displayName: getSavedDisplayName(),
      };
    }
    return null;
  }, [collabSession, doc.id, doc.title, ownerCollab]);

  const activeRoomId = activeSession?.roomId ?? null;
  const activeToken = activeSession?.token ?? null;
  const activeDisplayName = activeSession?.displayName ?? 'Guest';

  useEffect(() => {
    if (!activeRoomId || !activeToken) {
      setCollabConn(null);
      setCollabStatus('offline');
      setCollabError(null);
      setOnlineCount(1);
      return;
    }

    setCollabError(null);
    const conn = createLiveblocksYjsConnection({
      roomId: activeRoomId,
      token: activeToken,
      displayName: activeDisplayName,
      onStatusChange: (status, msg) => {
        setCollabStatus(status);
        setCollabError(status === 'error' ? msg || 'Sync error' : null);
      },
      onOnlineCount: setOnlineCount,
    });
    setCollabConn(conn);

    return () => {
      conn.destroy();
      setCollabConn((prev) => (prev === conn ? null : prev));
    };
  }, [activeDisplayName, activeRoomId, activeToken]);

  const handleCollabUpdated = (next: WordCollabMeta) => {
    setOwnerCollab(next);
    if (!isSharedGuest) {
      const currentState = (doc.state as WordDocState) || {
        html: '<p></p>',
        fontFamily: 'DM Sans, sans-serif',
        fontSize: 12,
        lineSpacing: 1.5,
        margins: { top: 20, right: 20, bottom: 20, left: 20 },
        headerText: '',
        footerText: '',
        showPageNumbers: true,
        pageSize: 'A4',
      };
      const updatedDoc: DocumentRecord = {
        ...doc,
        state: { ...currentState, collab: next },
        updatedAt: Date.now(),
      };
      void saveDocument(updatedDoc).then(onDocUpdated).catch(() => undefined);
    }
  };

  const editorKey = activeSession && collabConn
    ? `collab:${activeSession.roomId}:${activeSession.role}`
    : activeSession
      ? `collab-init:${activeSession.roomId}`
      : `local:${doc.id}`;

  return (
    <>
      <WordStudioInner
        key={editorKey}
        doc={doc}
        activeSession={activeSession}
        collabConn={collabConn}
        collabStatus={collabStatus}
        collabError={collabError}
        onlineCount={onlineCount}
        isSharedGuest={isSharedGuest}
        ownerCollab={ownerCollab}
        onOpenShare={() => setShareOpen(true)}
        onBack={onBack}
        onDocUpdated={onDocUpdated}
        onNotify={onNotify}
      />

      <WordShareModal
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        docId={doc.id}
        docTitle={doc.title}
        collab={ownerCollab}
        isSharedGuest={isSharedGuest}
        onCollabUpdated={handleCollabUpdated}
        onNotify={onNotify}
      />
    </>
  );
};

interface WordStudioInnerProps extends Omit<WordStudioProps, 'collabSession'> {
  activeSession: CollabSessionInfo | null;
  collabConn: LiveblocksYjsConnection | null;
  collabStatus: CollabSyncStatus;
  collabError: string | null;
  onlineCount: number;
  isSharedGuest: boolean;
  ownerCollab?: WordCollabMeta;
  onOpenShare: () => void;
}

const WordStudioInner: React.FC<WordStudioInnerProps> = ({
  doc,
  activeSession,
  collabConn,
  collabStatus,
  collabError,
  onlineCount,
  isSharedGuest,
  ownerCollab,
  onOpenShare,
  onBack,
  onDocUpdated,
  onNotify,
}) => {
  const initialState: WordDocState = (doc.state as WordDocState) || {
    html: isSharedGuest
      ? '<p></p>'
      : '<h1>Untitled Document</h1><p>Start writing here. Changes save automatically to your device.</p>',
    fontFamily: 'DM Sans, sans-serif',
    fontSize: 12,
    lineSpacing: 1.5,
    margins: { top: 20, right: 20, bottom: 20, left: 20 },
    headerText: '',
    footerText: '',
    showPageNumbers: true,
    pageSize: 'A4',
  };

  const isReadOnly = activeSession?.role === 'viewer';
  const isCollab = Boolean(activeSession && collabConn);

  const [state, setState] = useState<WordDocState>(initialState);
  const [title, setTitle] = useState(doc.title);
  const [pageSetupOpen, setPageSetupOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [coverOpen, setCoverOpen] = useState(false);
  const [activePageIdx, setActivePageIdx] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportSheetOpen, setExportSheetOpen] = useState(false);
  const imgInputRef = useRef<HTMLInputElement>(null);
  const docxInputRef = useRef<HTMLInputElement>(null);
  const scrollAreaRef = useRef<HTMLDivElement>(null);
  const bodySheetRef = useRef<HTMLDivElement>(null);
  const savedSelRef = useRef<{ from: number; to: number } | null>(null);
  const seededOnceRef = useRef(false);

  const extensions = useMemo(
    () => [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        ...(collabConn ? { undoRedo: false } : {}),
      }),
      ...(collabConn
        ? [
            Collaboration.configure({
              document: collabConn.ydoc,
            }),
          ]
        : []),
      TextStyle,
      FontSize,
      Color,
      FontFamily,
      Highlight.configure({ multicolor: true }),
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Image.configure({ inline: false, allowBase64: true }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      PageBreakNode,
    ],
    [collabConn]
  );

  const editor = useEditor({
    extensions,
    editable: !isReadOnly,
    ...(collabConn ? {} : { content: initialState.html }),
    editorProps: {
      attributes: {
        class: 'nabin-prose',
      },
    },
    onSelectionUpdate: ({ editor: ed }) => {
      savedSelRef.current = { from: ed.state.selection.from, to: ed.state.selection.to };
    },
    onUpdate: ({ editor: ed }) => {
      const html = ed.getHTML();
      setState((prev) => ({ ...prev, html }));
    },
  });

  // Enforce editable flag whenever role changes
  useEffect(() => {
    if (editor) {
      editor.setEditable(!isReadOnly);
    }
  }, [editor, isReadOnly]);

  // Seed owner's existing local HTML into an empty Yjs room once (never overwrite remote/shared docs)
  useEffect(() => {
    if (!collabConn || !editor || isSharedGuest || isReadOnly || seededOnceRef.current) return;
    let cancelled = false;
    const seed = async () => {
      await collabConn.idbReady;
      // Give Liveblocks a short window to deliver remote state when online
      if (navigator.onLine && !collabConn.getRemoteSynced()) {
        await new Promise<void>((resolve) => {
          const t = window.setTimeout(resolve, 1400);
          const check = window.setInterval(() => {
            if (collabConn.getRemoteSynced() || cancelled) {
              window.clearTimeout(t);
              window.clearInterval(check);
              resolve();
            }
          }, 120);
        });
      }
      if (cancelled || seededOnceRef.current) return;
      const meta = collabConn.ydoc.getMap('nabin_meta');
      if (meta.get('seeded')) {
        seededOnceRef.current = true;
        return;
      }
      if (editor.isEmpty && initialState.html && initialState.html.replace(/<[^>]+>/g, '').trim()) {
        collabConn.ydoc.transact(() => {
          meta.set('seeded', true);
        });
        editor.commands.setContent(initialState.html);
        seededOnceRef.current = true;
      } else if (!editor.isEmpty) {
        collabConn.ydoc.transact(() => {
          meta.set('seeded', true);
        });
        seededOnceRef.current = true;
      }
    };
    void seed();
    return () => {
      cancelled = true;
    };
  }, [collabConn, editor, initialState.html, isReadOnly, isSharedGuest]);

  const keepSelectionChain = () => {
    if (!editor) return null;
    const saved = savedSelRef.current;
    const chain = editor.chain().focus();
    if (saved) {
      return chain.setTextSelection(saved);
    }
    return chain;
  };

  const autosave = useAutosave<{ state: WordDocState; title: string }>({
    value: { state, title },
    onSave: async (payload) => {
      if (isSharedGuest || isReadOnly) return;
      const updated: DocumentRecord = {
        ...doc,
        title: payload.title.trim() || 'Untitled Document',
        state: {
          ...payload.state,
          ...(ownerCollab ? { collab: ownerCollab } : {}),
        },
        updatedAt: Date.now(),
        hasLocalChanges: true,
      };
      const saved = await saveDocument(updated);
      onDocUpdated(saved);
    },
    onAutoSnapshot: async (payload) => {
      if (isSharedGuest || isReadOnly) return;
      await saveVersionSnapshot(doc.id, payload.state, 'Auto snapshot', true);
    },
  });

  const handleInsertImage = async (file: File) => {
    try {
      const processed = await processImageFile(file, 1200, 0.84);
      editor?.chain().focus().setImage({ src: processed.dataUrl, alt: file.name }).run();
      onNotify('Image inserted into document.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to insert image.', 'error');
    }
  };

  const handleImportDocx = async (file: File) => {
    try {
      const { html, warnings } = await importDocxToHtml(file);
      editor?.commands.setContent(html);
      setState((prev) => ({ ...prev, html }));
      onNotify(
        warnings.length > 0
          ? `Imported DOCX with ${warnings.length} formatting notes.`
          : 'DOCX imported successfully.',
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to import DOCX.', 'error');
    }
  };

  const handleExportDocx = async () => {
    setExporting(true);
    try {
      await autosave.saveNow();
      const blob = await exportWordToDocx(state, title);
      downloadBlob(blob, `${sanitizeFileName(title)}.docx`);
      onNotify('DOCX exported successfully.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'DOCX export failed.', 'error');
    } finally {
      setExporting(false);
    }
  };

  const handleExportEpub = async () => {
    setExporting(true);
    try {
      await autosave.saveNow();
      const blob = await exportWordToEpub(state, title, {
        author: state.coverPage?.author || undefined,
      });
      downloadBlob(blob, `${sanitizeFileName(title)}.epub`);
      onNotify('EPUB ebook exported — ready for Kindle, ReadEra, or Apple Books.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'EPUB export failed.', 'error');
    } finally {
      setExporting(false);
    }
  };

  const handlePrintPdf = async () => {
    await autosave.saveNow();
    window.print();
  };

  const handleSaveCheckpoint = async () => {
    await autosave.saveNow();
    await saveVersionSnapshot(doc.id, state, 'Document checkpoint');
    onNotify('Version checkpoint saved locally.', 'success');
  };

  const wordCount = useMemo(() => {
    const text = state.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return text ? text.split(' ').length : 0;
  }, [state.html]);

  const bodyPages = useMemo(() => splitHtmlPages(state.html), [state.html]);
  const hasCover = Boolean(state.coverPage?.enabled);
  const coverOffset = hasCover ? 1 : 0;
  const totalPages = bodyPages.length + coverOffset;

  const drawerPages: DrawerPageItem[] = useMemo(() => {
    const items: DrawerPageItem[] = [];
    if (state.coverPage?.enabled) {
      items.push({
        id: 'word-cover-page',
        label: 'Cover Page',
        badge: 'Front',
        isCover: true,
        snippetText: state.coverPage.title,
      });
    }
    bodyPages.forEach((pageHtml, i) => {
      items.push({
        id: `word-page-${i}`,
        label: `Page ${i + 1 + coverOffset}`,
        snippetText: extractPageSnippet(pageHtml) || 'Blank page',
      });
    });
    return items;
  }, [bodyPages, coverOffset, state.coverPage]);

  const applyBodyPages = (nextPages: string[]) => {
    const nextHtml = joinHtmlPages(nextPages);
    editor?.commands.setContent(nextHtml);
    setState((prev) => ({ ...prev, html: nextHtml }));
  };

  const handleSelectDrawerPage = (idx: number) => {
    setActivePageIdx(idx);
    if (hasCover && idx === 0) {
      scrollAreaRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    const bodyIdx = idx - coverOffset;
    if (bodyIdx <= 0) {
      bodySheetRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }
    const breaks = editor?.view.dom.querySelectorAll('div[data-page-break="true"]');
    const targetBreak = breaks?.[bodyIdx - 1] as HTMLElement | undefined;
    if (targetBreak) {
      targetBreak.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const handleReorderDrawerPage = (fromIdx: number, toIdx: number) => {
    const fromBody = fromIdx - coverOffset;
    const toBody = toIdx - coverOffset;
    if (fromBody < 0 || toBody < 0 || fromBody === toBody) return;
    if (fromBody >= bodyPages.length || toBody >= bodyPages.length) return;
    const next = [...bodyPages];
    const [moved] = next.splice(fromBody, 1);
    next.splice(toBody, 0, moved);
    applyBodyPages(next);
    setActivePageIdx(toIdx);
    onNotify('Page order updated.', 'success');
  };

  const handleDuplicateDrawerPage = (idx: number) => {
    const bodyIdx = idx - coverOffset;
    if (bodyIdx < 0 || bodyIdx >= bodyPages.length) return;
    const next = [...bodyPages];
    next.splice(bodyIdx + 1, 0, next[bodyIdx]);
    applyBodyPages(next);
    setActivePageIdx(idx + 1);
    onNotify('Page duplicated.', 'success');
  };

  const handleDeleteDrawerPage = (idx: number) => {
    const bodyIdx = idx - coverOffset;
    if (bodyIdx < 0 || bodyIdx >= bodyPages.length) return;
    if (bodyPages.length <= 1) {
      onNotify('Keep at least one content page.', 'info');
      return;
    }
    const next = bodyPages.filter((_, i) => i !== bodyIdx);
    applyBodyPages(next);
    setActivePageIdx(Math.max(coverOffset, Math.min(idx, next.length + coverOffset - 1)));
    onNotify('Page deleted.', 'info');
  };

  const handleInsertBlankDrawerPage = () => {
    const next = [...bodyPages, '<p></p>'];
    applyBodyPages(next);
    setActivePageIdx(next.length + coverOffset - 1);
    onNotify('Blank page inserted.', 'success');
  };

  const handleApplyCover = (cover: CoverPageData) => {
    setState((prev) => ({ ...prev, coverPage: cover }));
    setActivePageIdx(0);
    onNotify('Cover page updated.', 'success');
    setTimeout(() => {
      scrollAreaRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    }, 60);
  };

  const handleRemoveCover = () => {
    setState((prev) => ({ ...prev, coverPage: undefined }));
    setActivePageIdx(0);
    onNotify('Cover page removed.', 'info');
  };

  const isInTable = editor?.isActive('table') ?? false;

  const pageWidthPx = state.pageSize === 'Letter' ? 816 : 794;
  const mmToPx = 3.78;

  return (
    <div className="studio-shell flex flex-col bg-[#ECEEF2] text-[#111827] dark:bg-[#0B0E13] dark:text-[#F1F5F9]">
      <input
        ref={imgInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleInsertImage(f);
          e.target.value = '';
        }}
      />
      <input
        ref={docxInputRef}
        type="file"
        accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleImportDocx(f);
          e.target.value = '';
        }}
      />

      {/* Top Header */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-2.5 dark:border-slate-800 dark:bg-[#131720] md:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <button
            type="button"
            onClick={async () => {
              await autosave.saveNow();
              onBack();
            }}
            aria-label="Back to workspace"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            aria-label="Open pages sidebar"
            title="Pages sidebar"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <PanelLeft className="h-4.5 w-4.5" />
          </button>
          <div className="min-w-0 flex-1 max-w-sm">
            <input
              type="text"
              value={title}
              readOnly={isReadOnly || isSharedGuest}
              onChange={(e) => setTitle(e.target.value)}
              aria-label="Document title"
              className="w-full truncate rounded bg-transparent px-1 text-sm font-semibold text-slate-900 focus:bg-slate-100 focus:outline-none dark:text-slate-100 dark:focus:bg-slate-800"
            />
            <div className="flex items-center gap-2 px-1">
              {!isSharedGuest && (
                <SaveStatusIndicator
                  status={autosave.status}
                  errorMessage={autosave.errorMessage}
                  onRetry={() => void autosave.saveNow()}
                />
              )}
              {isCollab && (
                <span
                  title={collabError || undefined}
                  className={`inline-flex items-center gap-1 text-[11px] font-medium whitespace-nowrap ${
                    isReadOnly
                      ? 'text-emerald-700 dark:text-emerald-300'
                      : collabStatus === 'synced'
                        ? 'text-emerald-700 dark:text-emerald-300'
                        : collabStatus === 'error'
                          ? 'text-red-600 dark:text-red-400'
                          : collabStatus === 'offline'
                            ? 'text-amber-700 dark:text-amber-300'
                            : 'text-blue-700 dark:text-blue-300'
                  }`}
                >
                  {isReadOnly ? (
                    <>
                      <Eye className="h-3 w-3" />
                      <span>View only</span>
                    </>
                  ) : collabStatus === 'offline' ? (
                    <>
                      <WifiOff className="h-3 w-3" />
                      <span>Offline · sync later</span>
                    </>
                  ) : collabStatus === 'error' ? (
                    <span>Sync error</span>
                  ) : collabStatus === 'synced' ? (
                    <>
                      <Users className="h-3 w-3" />
                      <span>Live · {onlineCount}</span>
                    </>
                  ) : (
                    <span>Syncing...</span>
                  )}
                </span>
              )}
              {!isCollab && doc.sizeBytes > 0 && (
                <span className="text-[11px] text-slate-400 tabular-nums">
                  {formatBytes(doc.sizeBytes)}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onOpenShare}
            title="Share link"
            aria-label="Share link"
            className={`flex h-10 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors active:scale-95 whitespace-nowrap ${
              isCollab
                ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
                : 'border-slate-300 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800'
            }`}
          >
            <Share2 className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Share</span>
          </button>
          {!isReadOnly && (
            <button
              type="button"
              onClick={() => setCoverOpen(true)}
              title="Cover Page Editor"
              aria-label={hasCover ? 'Edit Cover' : 'Cover'}
              className={`flex h-10 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors active:scale-95 whitespace-nowrap ${
                hasCover
                  ? 'border-blue-300 bg-blue-50 text-blue-800 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-200'
                  : 'border-slate-300 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800'
              }`}
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{hasCover ? 'Edit Cover' : 'Cover'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setExportSheetOpen(true)}
            className="flex min-h-[40px] items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-blue-800 active:scale-95 whitespace-nowrap"
          >
            <Download className="h-4 w-4" />
            <span>Export</span>
          </button>
        </div>
      </header>

      {/* Quota recovery banner (keeps work safe in memory if browser storage fills up) */}
      {autosave.quotaExceeded && !isSharedGuest && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200">
          <span className="min-w-0 truncate">
            Storage full — your edits are kept in memory. Export DOCX now to avoid losing work.
          </span>
          <button
            type="button"
            onClick={() => void handleExportDocx()}
            className="shrink-0 rounded-lg bg-amber-700 px-3 py-1.5 font-medium text-white"
          >
            Export Copy
          </button>
        </div>
      )}

      {/* Read-only notice for viewers */}
      {isReadOnly && (
        <div className="flex shrink-0 items-center justify-center gap-2 border-b border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200">
          <Eye className="h-3.5 w-3.5" />
          <span>View-only link — editing is blocked on the Liveblocks server.</span>
        </div>
      )}

      {/* Rich-Text Formatting Toolbar */}
      {!isReadOnly && (
      <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-slate-200 bg-white px-2 py-1.5 dark:border-slate-800 dark:bg-[#131720] md:justify-center">
        <button
          type="button"
          onClick={() => editor?.chain().focus().undo().run()}
          aria-label="Undo"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <Undo2 className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => editor?.chain().focus().redo().run()}
          aria-label="Redo"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <Redo2 className="h-4 w-4" />
        </button>

        <div className="mx-1 h-5 w-px shrink-0 bg-slate-200 dark:bg-slate-700" />

        <select
          aria-label="Heading style"
          value={
            editor?.isActive('heading', { level: 1 })
              ? 'h1'
              : editor?.isActive('heading', { level: 2 })
                ? 'h2'
                : editor?.isActive('heading', { level: 3 })
                  ? 'h3'
                  : 'p'
          }
          onChange={(e) => {
            const v = e.target.value;
            if (v === 'p') editor?.chain().focus().setParagraph().run();
            else editor?.chain().focus().toggleHeading({ level: Number(v[1]) as 1 | 2 | 3 }).run();
          }}
          className="h-9 shrink-0 rounded border border-slate-200 bg-white px-2 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
        >
          <option value="p">Normal</option>
          <option value="h1">Heading 1</option>
          <option value="h2">Heading 2</option>
          <option value="h3">Heading 3</option>
        </select>

        <select
          aria-label="Font family"
          value={
            (editor?.getAttributes('textStyle').fontFamily as string | undefined) || state.fontFamily
          }
          onPointerDown={() => {
            if (editor) {
              savedSelRef.current = {
                from: editor.state.selection.from,
                to: editor.state.selection.to,
              };
            }
          }}
          onChange={(e) => {
            const ff = e.target.value;
            const chain = keepSelectionChain();
            if (chain) chain.setFontFamily(ff).run();
          }}
          className="h-10 shrink-0 rounded border border-slate-200 bg-white px-2 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
        >
          {FONT_FAMILIES.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>

        <select
          aria-label="Selection font size"
          title="Font size (selected text or newly typed)"
          value={(() => {
            const attr = editor?.getAttributes('textStyle').fontSize as string | undefined;
            const parsed = attr ? parseInt(attr, 10) : NaN;
            return Number.isFinite(parsed) ? parsed : state.fontSize;
          })()}
          onPointerDown={() => {
            if (editor) {
              savedSelRef.current = {
                from: editor.state.selection.from,
                to: editor.state.selection.to,
              };
            }
          }}
          onChange={(e) => {
            const pt = Number(e.target.value);
            if (!Number.isFinite(pt)) return;
            const chain = keepSelectionChain();
            if (chain) chain.setFontSize(`${pt}pt`).run();
          }}
          className="h-10 w-18 shrink-0 rounded border border-slate-200 bg-white px-1.5 text-xs tabular-nums text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
        >
          {[9, 10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 36, 48].map((s) => (
            <option key={s} value={s}>
              {s} pt
            </option>
          ))}
        </select>

        <div className="mx-1 h-5 w-px shrink-0 bg-slate-200 dark:bg-slate-700" />

        {(
          [
            {
              label: 'Bold',
              active: editor?.isActive('bold'),
              run: () => editor?.chain().focus().toggleBold().run(),
              icon: Bold,
            },
            {
              label: 'Italic',
              active: editor?.isActive('italic'),
              run: () => editor?.chain().focus().toggleItalic().run(),
              icon: Italic,
            },
            {
              label: 'Underline',
              active: editor?.isActive('underline'),
              run: () => editor?.chain().focus().toggleUnderline().run(),
              icon: UnderlineIcon,
            },
            {
              label: 'Strike',
              active: editor?.isActive('strike'),
              run: () => editor?.chain().focus().toggleStrike().run(),
              icon: Strikethrough,
            },
          ] as const
        ).map((b) => {
          const Icon = b.icon;
          return (
            <button
              key={b.label}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                if (e.pointerType === 'touch') e.preventDefault();
              }}
              onClick={b.run}
              aria-label={b.label}
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded ${
                b.active
                  ? 'bg-blue-100 text-blue-800 dark:bg-blue-900/60 dark:text-blue-200'
                  : 'hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Icon className="h-4 w-4" />
            </button>
          );
        })}

        <label
          title="Text color (selected text or newly typed)"
          onPointerDown={() => {
            if (editor) {
              savedSelRef.current = {
                from: editor.state.selection.from,
                to: editor.state.selection.to,
              };
            }
          }}
          className="relative flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <span
            className="text-xs font-bold underline decoration-2"
            style={{
              textDecorationColor:
                (editor?.getAttributes('textStyle').color as string | undefined) || '#1D4ED8',
            }}
          >
            A
          </span>
          <input
            type="color"
            aria-label="Text color"
            value={(editor?.getAttributes('textStyle').color as string | undefined) || '#0F172A'}
            onChange={(e) => {
              const chain = keepSelectionChain();
              if (chain) chain.setColor(e.target.value).run();
            }}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
        </label>

        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onPointerDown={(e) => {
            if (e.pointerType === 'touch') e.preventDefault();
          }}
          onClick={() => editor?.chain().focus().toggleHighlight({ color: '#FEF08A' }).run()}
          aria-label="Highlight text"
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded ${
            editor?.isActive('highlight')
              ? 'bg-yellow-200 text-slate-900'
              : 'hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <Highlighter className="h-4 w-4" />
        </button>

        <div className="mx-1 h-5 w-px shrink-0 bg-slate-200 dark:bg-slate-700" />

        {(
          [
            { align: 'left', icon: AlignLeft },
            { align: 'center', icon: AlignCenter },
            { align: 'right', icon: AlignRight },
            { align: 'justify', icon: AlignJustify },
          ] as const
        ).map(({ align, icon: Icon }) => (
          <button
            key={align}
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={(e) => {
              if (e.pointerType === 'touch') e.preventDefault();
            }}
            onClick={() => editor?.chain().focus().setTextAlign(align).run()}
            aria-label={`Align ${align}`}
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded ${
              editor?.isActive({ textAlign: align })
                ? 'bg-blue-100 text-blue-800 dark:bg-blue-900/60 dark:text-blue-200'
                : 'hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <Icon className="h-4 w-4" />
          </button>
        ))}

        <button
          type="button"
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
          aria-label="Bullet list"
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded ${
            editor?.isActive('bulletList')
              ? 'bg-blue-100 text-blue-800 dark:bg-blue-900/60 dark:text-blue-200'
              : 'hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <List className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => editor?.chain().focus().toggleOrderedList().run()}
          aria-label="Numbered list"
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded ${
            editor?.isActive('orderedList')
              ? 'bg-blue-100 text-blue-800 dark:bg-blue-900/60 dark:text-blue-200'
              : 'hover:bg-slate-100 dark:hover:bg-slate-800'
          }`}
        >
          <ListOrdered className="h-4 w-4" />
        </button>

        <div className="mx-1 h-5 w-px shrink-0 bg-slate-200 dark:bg-slate-700" />

        <button
          type="button"
          onClick={() =>
            editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
          }
          aria-label="Insert table"
          title="Insert 3x3 table"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <Table2 className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => imgInputRef.current?.click()}
          aria-label="Insert image"
          title="Insert image"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <ImagePlus className="h-4 w-4" />
        </button>
        <button
          type="button"
          onClick={() => {
            editor?.chain().focus().insertPageBreak().run();
            onNotify('New page added below cursor.', 'success');
          }}
          aria-label="Add new page"
          title="Insert page break (starts a new page)"
          className="flex h-9 shrink-0 items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2.5 text-xs font-medium text-blue-800 hover:bg-blue-100 active:scale-95 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-200"
        >
          <FilePlus2 className="h-3.5 w-3.5" />
          <span className="whitespace-nowrap">+ Page</span>
        </button>
        <button
          type="button"
          onClick={() => setPageSetupOpen(true)}
          aria-label="Page setup"
          title="Margins, header, footer & spacing"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <SlidersHorizontal className="h-4 w-4" />
        </button>
      </div>
      )}

      {/* Table Context Bar */}
      {isInTable && (
        <div className="flex shrink-0 items-center justify-center gap-2 border-b border-slate-200 bg-blue-50 px-3 py-1.5 text-xs dark:border-slate-800 dark:bg-blue-950/40">
          <button
            type="button"
            onClick={() => editor?.chain().focus().addRowAfter().run()}
            className="flex h-8 items-center gap-1 rounded border border-slate-300 bg-white px-2.5 dark:border-slate-600 dark:bg-slate-800"
          >
            <Rows3 className="h-3.5 w-3.5" />
            <span>Add row</span>
          </button>
          <button
            type="button"
            onClick={() => editor?.chain().focus().addColumnAfter().run()}
            className="flex h-8 items-center gap-1 rounded border border-slate-300 bg-white px-2.5 dark:border-slate-600 dark:bg-slate-800"
          >
            <Columns3 className="h-3.5 w-3.5" />
            <span>Add column</span>
          </button>
          <button
            type="button"
            onClick={() => editor?.chain().focus().deleteTable().run()}
            className="flex h-8 items-center gap-1 rounded bg-red-600 px-2.5 text-white"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Delete table</span>
          </button>
        </div>
      )}

      {/* Document Page Canvas */}
      <div ref={scrollAreaRef} className="scroll-touch-both min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain p-3 pb-24 md:p-8 md:pb-12">
        <div id="nabin-print-area" className="mx-auto space-y-6" style={{ maxWidth: `${pageWidthPx}px` }}>
          {state.coverPage?.enabled && (
            <div className="group relative break-after-page print:break-after-page">
              <CoverPagePreview data={state.coverPage} />
              <button
                type="button"
                onClick={() => setCoverOpen(true)}
                className="print:hidden absolute right-3 top-3 flex min-h-[36px] items-center gap-1.5 rounded-lg bg-slate-900/80 px-3 text-xs font-medium text-white shadow-md backdrop-blur-xs hover:bg-slate-900"
              >
                <BookOpen className="h-3.5 w-3.5" />
                <span>Edit Cover</span>
              </button>
            </div>
          )}

          <div
            ref={bodySheetRef}
            className="flex min-h-[760px] flex-col rounded-sm bg-white text-slate-900 shadow-md ring-1 ring-slate-200 dark:ring-slate-700 print:shadow-none print:ring-0"
            style={{
              fontFamily: state.fontFamily,
              fontSize: `${state.fontSize}pt`,
              lineHeight: state.lineSpacing,
              paddingTop: `${Math.max(18, Math.round(state.margins.top * mmToPx * 0.65))}px`,
              paddingRight: `${Math.max(18, Math.round(state.margins.right * mmToPx * 0.65))}px`,
              paddingBottom: `${Math.max(18, Math.round(state.margins.bottom * mmToPx * 0.65))}px`,
              paddingLeft: `${Math.max(18, Math.round(state.margins.left * mmToPx * 0.65))}px`,
            }}
          >
            {state.headerText && (
              <div className="mb-4 border-b border-slate-200 pb-2 text-right text-xs text-slate-500">
                {state.headerText}
              </div>
            )}

            <div className="flex-1">
              <EditorContent editor={editor} />
            </div>

            {(state.footerText || state.showPageNumbers) && (
              <div className="mt-6 flex items-center justify-between border-t border-slate-200 pt-2 text-xs text-slate-500">
                <span>{state.footerText}</span>
                {state.showPageNumbers && (
                  <span>{totalPages === 1 ? 'Page 1' : `${totalPages} pages`}</span>
                )}
              </div>
            )}
          </div>
        </div>

        {!isReadOnly && (
          <div className="mx-auto mt-4 flex justify-center print:hidden" style={{ maxWidth: `${pageWidthPx}px` }}>
            <button
              type="button"
              onClick={() => {
                editor?.chain().focus('end').insertPageBreak().run();
                onNotify('New page added at bottom of document.', 'success');
              }}
              className="flex min-h-[42px] items-center gap-2 rounded-lg border border-dashed border-slate-300 bg-white/80 px-4 py-2 text-xs font-medium text-slate-700 hover:border-blue-500 hover:text-blue-700 active:scale-95 dark:border-slate-700 dark:bg-slate-900/70 dark:text-slate-300"
            >
              <FilePlus2 className="h-4 w-4" />
              <span>Add New Page</span>
            </button>
          </div>
        )}
      </div>

      {/* Mobile Contextual Keyboard Toolbar — stays anchored above Android/iOS virtual keyboards */}
      {!isReadOnly && (
      <div
        className="flex shrink-0 items-center gap-1 overflow-x-auto border-t border-slate-200 bg-white px-2 py-1 pb-safe shadow-[0_-2px_10px_rgba(15,23,42,0.06)] dark:border-slate-800 dark:bg-[#131720] md:hidden print:hidden"
        aria-label="Quick formatting toolbar"
      >
        {(
          [
            {
              label: 'Bold',
              active: editor?.isActive('bold'),
              run: () => editor?.chain().focus().toggleBold().run(),
              icon: Bold,
            },
            {
              label: 'Italic',
              active: editor?.isActive('italic'),
              run: () => editor?.chain().focus().toggleItalic().run(),
              icon: Italic,
            },
            {
              label: 'Underline',
              active: editor?.isActive('underline'),
              run: () => editor?.chain().focus().toggleUnderline().run(),
              icon: UnderlineIcon,
            },
            {
              label: 'Heading 1',
              active: editor?.isActive('heading', { level: 1 }),
              run: () => editor?.chain().focus().toggleHeading({ level: 1 }).run(),
              icon: Heading1,
            },
            {
              label: 'Heading 2',
              active: editor?.isActive('heading', { level: 2 }),
              run: () => editor?.chain().focus().toggleHeading({ level: 2 }).run(),
              icon: Heading2,
            },
            {
              label: 'Bullet list',
              active: editor?.isActive('bulletList'),
              run: () => editor?.chain().focus().toggleBulletList().run(),
              icon: List,
            },
            {
              label: 'Numbered list',
              active: editor?.isActive('orderedList'),
              run: () => editor?.chain().focus().toggleOrderedList().run(),
              icon: ListOrdered,
            },
          ] as const
        ).map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.label}
              type="button"
              onPointerDown={(e) => {
                e.preventDefault();
                item.run();
              }}
              aria-label={item.label}
              aria-pressed={Boolean(item.active)}
              className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-lg transition-colors active:scale-95 ${
                item.active
                  ? 'bg-blue-100 text-blue-800 dark:bg-blue-900/70 dark:text-blue-200'
                  : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800'
              }`}
            >
              <Icon className="h-[18px] w-[18px]" />
            </button>
          );
        })}

        <div className="mx-0.5 h-6 w-px shrink-0 bg-slate-200 dark:bg-slate-700" />

        <button
          type="button"
          onPointerDown={(e) => {
            e.preventDefault();
            editor?.chain().focus().insertPageBreak().run();
            onNotify('New page added below cursor.', 'success');
          }}
          aria-label="Insert page break"
          className="flex h-11 shrink-0 items-center gap-1 rounded-lg bg-blue-50 px-2.5 text-xs font-medium text-blue-800 active:scale-95 dark:bg-blue-950/70 dark:text-blue-200"
        >
          <FilePlus2 className="h-4 w-4" />
          <span className="whitespace-nowrap">Page</span>
        </button>

        <button
          type="button"
          onPointerDown={(e) => {
            e.preventDefault();
            editor?.commands.blur();
          }}
          aria-label="Hide keyboard"
          title="Hide keyboard"
          className="ml-auto flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
        >
          <ChevronDown className="h-5 w-5" />
        </button>
      </div>
      )}

      {/* Quiet Footer Info (Desktop) */}
      <footer className="hidden h-9 shrink-0 items-center justify-between border-t border-slate-200 bg-white px-4 text-xs text-slate-500 dark:border-slate-800 dark:bg-[#131720] dark:text-slate-400 md:flex print:hidden">
        <span className="tabular-nums">
          {wordCount} words · {totalPages} {totalPages === 1 ? 'page' : 'pages'}
        </span>
        <span>
          {state.pageSize} · Spacing {state.lineSpacing}
        </span>
      </footer>

      {/* Page Setup Modal */}
      <Modal
        open={pageSetupOpen}
        onClose={() => setPageSetupOpen(false)}
        title="Page Setup"
        subtitle="Applies to editor preview, print/PDF, and DOCX export"
        maxWidth="max-w-md"
        footer={
          <button
            type="button"
            onClick={() => setPageSetupOpen(false)}
            className="min-h-[40px] rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white"
          >
            Done
          </button>
        }
      >
        <div className="space-y-4 text-sm">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-medium text-slate-600 dark:text-slate-400">Page Size</label>
              <select
                value={state.pageSize}
                onChange={(e) =>
                  setState((prev) => ({ ...prev, pageSize: e.target.value as 'A4' | 'Letter' }))
                }
                className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 dark:border-slate-600 dark:bg-slate-900"
              >
                <option value="A4">A4 (210 × 297 mm)</option>
                <option value="Letter">Letter (8.5 × 11 in)</option>
              </select>
            </div>
            <div>
              <label className="text-xs font-medium text-slate-600 dark:text-slate-400">Line Spacing</label>
              <select
                value={String(state.lineSpacing)}
                onChange={(e) =>
                  setState((prev) => ({ ...prev, lineSpacing: Number(e.target.value) }))
                }
                className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-2.5 dark:border-slate-600 dark:bg-slate-900"
              >
                <option value="1.15">1.15</option>
                <option value="1.35">1.35</option>
                <option value="1.5">1.5</option>
                <option value="1.8">1.8</option>
                <option value="2">2.0</option>
              </select>
            </div>
          </div>

          <div>
            <label className="text-xs font-medium text-slate-600 dark:text-slate-400">
              Margins (mm)
            </label>
            <div className="mt-1 grid grid-cols-4 gap-2">
              {(['top', 'right', 'bottom', 'left'] as const).map((side) => (
                <div key={side}>
                  <span className="text-[11px] capitalize text-slate-500">{side}</span>
                  <input
                    type="number"
                    min={5}
                    max={50}
                    value={state.margins[side]}
                    onChange={(e) =>
                      setState((prev) => ({
                        ...prev,
                        margins: { ...prev.margins, [side]: Number(e.target.value) || 15 },
                      }))
                    }
                    className="mt-0.5 h-9 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs tabular-nums dark:border-slate-600 dark:bg-slate-900"
                  />
                </div>
              ))}
            </div>
          </div>

          <div>
            <label className="text-xs font-medium text-slate-600 dark:text-slate-400">Header Text</label>
            <input
              type="text"
              value={state.headerText}
              onChange={(e) => setState((prev) => ({ ...prev, headerText: e.target.value }))}
              placeholder="Optional running header"
              className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm dark:border-slate-600 dark:bg-slate-900"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-600 dark:text-slate-400">Footer Text</label>
            <input
              type="text"
              value={state.footerText}
              onChange={(e) => setState((prev) => ({ ...prev, footerText: e.target.value }))}
              placeholder="Optional running footer"
              className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm dark:border-slate-600 dark:bg-slate-900"
            />
          </div>

          <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={state.showPageNumbers}
              onChange={(e) =>
                setState((prev) => ({ ...prev, showPageNumbers: e.target.checked }))
              }
              className="h-4 w-4 accent-blue-700"
            />
            <span>Include page numbers in exported DOCX footer</span>
          </label>
        </div>
      </Modal>

      {/* Slide-out Reorderable Page Thumbnail Drawer */}
      <PageThumbnailDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="Document Pages"
        pages={drawerPages}
        activeIndex={activePageIdx}
        onSelectPage={handleSelectDrawerPage}
        onReorderPage={handleReorderDrawerPage}
        onDuplicatePage={handleDuplicateDrawerPage}
        onDeletePage={handleDeleteDrawerPage}
        onInsertBlankPage={handleInsertBlankDrawerPage}
      />

      {/* Dedicated Cover Page Editor Mode */}
      <CoverPageEditor
        open={coverOpen}
        initialCover={state.coverPage}
        defaultTitle={title}
        applyLabel={hasCover ? 'Update Cover Page' : 'Add Cover Page'}
        onClose={() => setCoverOpen(false)}
        onApply={handleApplyCover}
        onRemove={hasCover ? handleRemoveCover : undefined}
      />

      {/* Unified Export & Import Bottom Sheet (all actions visible at 360px) */}
      <Modal
        open={exportSheetOpen}
        onClose={() => setExportSheetOpen(false)}
        title="Export & Import"
        subtitle="DOCX, EPUB ebook, PDF print, import, and checkpoints"
        maxWidth="max-w-md"
      >
        <div className="space-y-2.5">
          <button
            type="button"
            disabled={exporting}
            onClick={() => {
              setExportSheetOpen(false);
              void handleExportDocx();
            }}
            className="flex min-h-[48px] w-full items-center justify-between rounded-xl bg-blue-700 px-4 py-3 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60"
          >
            <span className="flex items-center gap-2.5">
              <Download className="h-4 w-4" />
              <span>{exporting ? 'Exporting DOCX...' : 'Export DOCX'}</span>
            </span>
            <span className="text-xs text-blue-100">.docx</span>
          </button>

          <button
            type="button"
            disabled={exporting}
            onClick={() => {
              setExportSheetOpen(false);
              void handleExportEpub();
            }}
            className="flex min-h-[48px] w-full items-center justify-between rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm font-medium text-indigo-900 hover:bg-indigo-100 disabled:opacity-60 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-100 dark:hover:bg-indigo-900/70"
          >
            <span className="flex items-center gap-2.5">
              <BookText className="h-4 w-4" />
              <span>Export EPUB Ebook</span>
            </span>
            <span className="text-xs text-indigo-600 dark:text-indigo-300">.epub</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setExportSheetOpen(false);
              void handlePrintPdf();
            }}
            className="flex min-h-[48px] w-full items-center justify-between rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-medium text-slate-900 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
          >
            <span className="flex items-center gap-2.5">
              <Printer className="h-4 w-4" />
              <span>Print / Save as PDF</span>
            </span>
            <span className="text-xs text-slate-500">.pdf</span>
          </button>

          {!isReadOnly && !isSharedGuest && (
            <button
              type="button"
              onClick={() => {
                setExportSheetOpen(false);
                void handleSaveCheckpoint();
              }}
              className="flex min-h-[48px] w-full items-center justify-between rounded-xl border border-slate-300 bg-white px-4 py-3 text-sm font-medium text-slate-900 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
            >
              <span className="flex items-center gap-2.5">
                <History className="h-4 w-4" />
                <span>Save Version Checkpoint</span>
              </span>
              <span className="text-xs text-slate-500">Local</span>
            </button>
          )}

          {!isReadOnly && (
            <div className="border-t border-slate-200 pt-2.5 dark:border-slate-700">
              <button
                type="button"
                onClick={() => {
                  setExportSheetOpen(false);
                  docxInputRef.current?.click();
                }}
                className="flex min-h-[48px] w-full items-center justify-between rounded-xl border border-dashed border-slate-300 px-4 py-3 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <span className="flex items-center gap-2.5">
                  <FileUp className="h-4 w-4" />
                  <span>Import DOCX</span>
                </span>
                <span className="text-xs text-slate-500">Replace doc</span>
              </button>
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
};
