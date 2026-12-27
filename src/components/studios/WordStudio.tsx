import React, { useMemo, useRef, useState } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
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
  ChevronLeft,
  Columns3,
  Download,
  FilePlus2,
  FileUp,
  Highlighter,
  History,
  ImagePlus,
  Italic,
  List,
  ListOrdered,
  Printer,
  Redo2,
  Rows3,
  SlidersHorizontal,
  Strikethrough,
  Table2,
  Trash2,
  Underline as UnderlineIcon,
  Undo2,
} from 'lucide-react';
import type { DocumentRecord, WordDocState } from '../../types';
import { saveDocument, saveVersionSnapshot } from '../../lib/db';
import { exportWordToDocx, importDocxToHtml } from '../../lib/docxEngine';
import { PageBreakNode } from '../../lib/wordPageBreak';
import { downloadBlob, processImageFile, sanitizeFileName } from '../../lib/utils';
import { useAutosave } from '../../hooks/useAutosave';
import { SaveStatusIndicator } from '../ui/SaveStatusIndicator';
import { Modal } from '../ui/Modal';

interface WordStudioProps {
  doc: DocumentRecord;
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
  onBack,
  onDocUpdated,
  onNotify,
}) => {
  const initialState: WordDocState = (doc.state as WordDocState) || {
    html: '<h1>Untitled Document</h1><p>Start writing here. Changes save automatically to your device.</p>',
    fontFamily: 'DM Sans, sans-serif',
    fontSize: 12,
    lineSpacing: 1.5,
    margins: { top: 20, right: 20, bottom: 20, left: 20 },
    headerText: '',
    footerText: '',
    showPageNumbers: true,
    pageSize: 'A4',
  };

  const [state, setState] = useState<WordDocState>(initialState);
  const [title, setTitle] = useState(doc.title);
  const [pageSetupOpen, setPageSetupOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const imgInputRef = useRef<HTMLInputElement>(null);
  const docxInputRef = useRef<HTMLInputElement>(null);

  const extensions = useMemo(
    () => [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
      }),
      TextStyle,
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
    []
  );

  const editor = useEditor({
    extensions,
    content: initialState.html,
    editorProps: {
      attributes: {
        class: 'nabin-prose',
      },
    },
    onUpdate: ({ editor: ed }) => {
      const html = ed.getHTML();
      setState((prev) => ({ ...prev, html }));
    },
  });

  const autosave = useAutosave<{ state: WordDocState; title: string }>({
    value: { state, title },
    onSave: async (payload) => {
      const updated: DocumentRecord = {
        ...doc,
        title: payload.title.trim() || 'Untitled Document',
        state: payload.state,
        sizeBytes: new Blob([payload.state.html]).size,
        updatedAt: Date.now(),
        hasLocalChanges: true,
      };
      await saveDocument(updated);
      onDocUpdated(updated);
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

  const pageBreakCount = useMemo(() => {
    const matches = state.html.match(/data-page-break="true"/g);
    return matches ? matches.length : 0;
  }, [state.html]);
  const totalPages = pageBreakCount + 1;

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
          <div className="min-w-0 flex-1 max-w-sm">
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              aria-label="Document title"
              className="w-full truncate rounded bg-transparent px-1 text-sm font-semibold text-slate-900 focus:bg-slate-100 focus:outline-none dark:text-slate-100 dark:focus:bg-slate-800"
            />
            <div className="px-1">
              <SaveStatusIndicator
                status={autosave.status}
                errorMessage={autosave.errorMessage}
                onRetry={() => void autosave.saveNow()}
              />
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => docxInputRef.current?.click()}
            title="Import DOCX"
            className="hidden h-9 items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800 sm:flex"
          >
            <FileUp className="h-3.5 w-3.5" />
            <span>Import DOCX</span>
          </button>
          <button
            type="button"
            onClick={() => void handleSaveCheckpoint()}
            aria-label="Save checkpoint"
            title="Save checkpoint"
            className="hidden h-10 w-10 items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 sm:flex"
          >
            <History className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => void handlePrintPdf()}
            aria-label="Print or save PDF"
            title="Print / Export PDF"
            className="flex h-10 w-10 items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Printer className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={exporting}
            onClick={() => void handleExportDocx()}
            className="flex min-h-[38px] items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap"
          >
            <Download className="h-4 w-4" />
            <span className="hidden sm:inline">{exporting ? 'Exporting...' : 'Export DOCX'}</span>
          </button>
        </div>
      </header>

      {/* Rich-Text Formatting Toolbar */}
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
          value={state.fontFamily}
          onChange={(e) => {
            const ff = e.target.value;
            setState((prev) => ({ ...prev, fontFamily: ff }));
            editor?.chain().focus().setFontFamily(ff).run();
          }}
          className="h-9 shrink-0 rounded border border-slate-200 bg-white px-2 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
        >
          {FONT_FAMILIES.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>

        <select
          aria-label="Font size"
          value={state.fontSize}
          onChange={(e) => setState((prev) => ({ ...prev, fontSize: Number(e.target.value) }))}
          className="h-9 w-16 shrink-0 rounded border border-slate-200 bg-white px-1.5 text-xs tabular-nums text-slate-800 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
        >
          {[10, 11, 12, 13, 14, 16, 18, 20, 24].map((s) => (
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
              onClick={b.run}
              aria-label={b.label}
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded ${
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
          title="Text color"
          className="relative flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-slate-100 dark:hover:bg-slate-800"
        >
          <span className="text-xs font-bold underline decoration-2 decoration-blue-600">A</span>
          <input
            type="color"
            aria-label="Text color"
            onChange={(e) => editor?.chain().focus().setColor(e.target.value).run()}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
        </label>

        <button
          type="button"
          onClick={() => editor?.chain().focus().toggleHighlight({ color: '#FEF08A' }).run()}
          aria-label="Highlight text"
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded ${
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
            onClick={() => editor?.chain().focus().setTextAlign(align).run()}
            aria-label={`Align ${align}`}
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded ${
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
      <div className="flex-1 overflow-auto p-3 pb-28 md:p-8 md:pb-12">
        <div
          id="nabin-print-area"
          className="mx-auto flex min-h-[760px] flex-col rounded-sm bg-white text-slate-900 shadow-md ring-1 ring-slate-200 dark:ring-slate-700"
          style={{
            maxWidth: `${pageWidthPx}px`,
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

        <div className="mx-auto mt-4 flex justify-center" style={{ maxWidth: `${pageWidthPx}px` }}>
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
      </div>

      {/* Quiet Footer Info */}
      <footer className="flex h-9 shrink-0 items-center justify-between border-t border-slate-200 bg-white px-4 text-xs text-slate-500 dark:border-slate-800 dark:bg-[#131720] dark:text-slate-400">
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
    </div>
  );
};
