import React, { useEffect, useRef, useState } from 'react';
import { ImagePlus, Trash2, X } from 'lucide-react';
import type { CoverPageData, CoverPageTemplate } from '../types';
import { processImageFile } from '../lib/utils';

export function createDefaultCoverPage(docTitle?: string): CoverPageData {
  return {
    enabled: true,
    template: 'academic',
    kicker: 'BCT First Semester · Lab Report',
    title: docTitle || 'Document Title',
    subtitle: 'Short description or experiment summary',
    author: 'Prepared by: Student Name',
    institution: 'Tribhuvan University · Institute of Engineering',
    date: new Date().toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' }),
    accentColor: '#1D4ED8',
    scrimOpacity: 0.52,
  };
}

const ACCENT_SWATCHES = ['#1D4ED8', '#0F172A', '#0F766E', '#B45309', '#991B1B', '#334155'];

const TEMPLATES: Array<{ id: CoverPageTemplate; label: string }> = [
  { id: 'academic', label: 'Academic' },
  { id: 'editorial', label: 'Editorial' },
  { id: 'modern-split', label: 'Modern Split' },
  { id: 'photo-backdrop', label: 'Photo Backdrop' },
];

interface CoverPagePreviewProps {
  data: CoverPageData;
  editable?: boolean;
  onChange?: (patch: Partial<CoverPageData>) => void;
  className?: string;
}

export const CoverPagePreview: React.FC<CoverPagePreviewProps> = ({
  data,
  editable = false,
  onChange,
  className = '',
}) => {
  const accent = data.accentColor || '#1D4ED8';
  const inputCls =
    'w-full bg-transparent outline-none focus:ring-2 focus:ring-blue-500/40 rounded px-1 -mx-1 transition-shadow resize-none';

  const renderField = (
    field: keyof Pick<CoverPageData, 'kicker' | 'title' | 'subtitle' | 'author' | 'institution' | 'date'>,
    styleCls: string,
    multiline = false,
    placeholder = ''
  ) => {
    const val = data[field] || '';
    if (!editable || !onChange) {
      return <div className={styleCls}>{val}</div>;
    }
    if (multiline) {
      return (
        <textarea
          value={val}
          placeholder={placeholder}
          rows={field === 'title' ? 2 : 2}
          onChange={(e) => onChange({ [field]: e.target.value })}
          className={`${styleCls} ${inputCls}`}
        />
      );
    }
    return (
      <input
        type="text"
        value={val}
        placeholder={placeholder}
        onChange={(e) => onChange({ [field]: e.target.value })}
        className={`${styleCls} ${inputCls}`}
      />
    );
  };

  if (data.template === 'photo-backdrop') {
    return (
      <div
        className={`relative aspect-[1/1.414] w-full overflow-hidden rounded-lg bg-slate-900 text-white shadow-lg ${className}`}
      >
        {data.backgroundImageUrl ? (
          <img
            src={data.backgroundImageUrl}
            alt="Cover background"
            className="absolute inset-0 h-full w-full object-cover"
          />
        ) : (
          <div
            className="absolute inset-0"
            style={{ background: `linear-gradient(135deg, #0F172A 0%, ${accent} 100%)` }}
          />
        )}
        <div
          className="absolute inset-0"
          style={{ backgroundColor: `rgba(15, 23, 42, ${data.scrimOpacity})` }}
        />
        <div className="relative z-10 flex h-full flex-col justify-between p-[9%]">
          <div className="pt-[14%]">
            {renderField(
              'kicker',
              'text-xs sm:text-sm font-semibold tracking-wide text-white/85',
              false,
              'Category or course'
            )}
            <div className="my-3 h-1 w-14" style={{ backgroundColor: accent }} />
            {renderField(
              'title',
              'font-display text-2xl sm:text-4xl font-bold leading-tight text-white',
              true,
              'Enter document title'
            )}
            {renderField(
              'subtitle',
              'mt-3 text-sm sm:text-base text-slate-100/90 leading-relaxed',
              true,
              'Enter subtitle'
            )}
          </div>
          <div className="space-y-1 border-t border-white/30 pt-4 text-xs sm:text-sm">
            {renderField('author', 'font-semibold text-white', false, 'Author name')}
            {renderField('institution', 'text-white/85', false, 'Institution')}
            {renderField('date', 'text-white/75', false, 'Date')}
          </div>
        </div>
      </div>
    );
  }

  if (data.template === 'modern-split') {
    return (
      <div
        className={`relative flex aspect-[1/1.414] w-full flex-col overflow-hidden rounded-lg bg-white text-slate-900 shadow-lg ring-1 ring-slate-200 ${className}`}
      >
        <div
          className="relative flex h-[56%] flex-col justify-between p-[9%] text-white"
          style={{ backgroundColor: accent }}
        >
          {data.backgroundImageUrl && (
            <>
              <img
                src={data.backgroundImageUrl}
                alt="Cover hero background"
                className="absolute inset-0 h-full w-full object-cover"
              />
              <div
                className="absolute inset-0"
                style={{ backgroundColor: `rgba(15, 23, 42, ${data.scrimOpacity})` }}
              />
            </>
          )}
          <div className="relative z-10 pt-2">
            {renderField('kicker', 'text-xs sm:text-sm font-semibold text-white/85', false, 'Course or label')}
          </div>
          <div className="relative z-10">
            {renderField(
              'title',
              'font-display text-2xl sm:text-4xl font-bold leading-tight text-white',
              true,
              'Document Title'
            )}
          </div>
        </div>
        <div className="flex flex-1 flex-col justify-between p-[9%]">
          {renderField(
            'subtitle',
            'text-sm sm:text-base text-slate-600 leading-relaxed',
            true,
            'Subtitle or summary'
          )}
          <div className="space-y-1 text-xs sm:text-sm">
            {renderField('author', 'font-semibold text-slate-900', false, 'Author')}
            {renderField('institution', 'text-slate-600', false, 'Institution')}
            {renderField('date', 'text-slate-500', false, 'Date')}
          </div>
        </div>
      </div>
    );
  }

  if (data.template === 'editorial') {
    return (
      <div
        className={`relative aspect-[1/1.414] w-full overflow-hidden rounded-lg bg-white text-slate-900 shadow-lg ring-1 ring-slate-200 ${className}`}
      >
        {data.backgroundImageUrl && (
          <img
            src={data.backgroundImageUrl}
            alt="Cover background"
            style={{ opacity: Math.max(0.12, 1 - data.scrimOpacity) }}
            className="absolute inset-0 h-full w-full object-cover"
          />
        )}
        <div className="absolute bottom-0 left-0 top-0 w-2.5" style={{ backgroundColor: accent }} />
        <div className="relative z-10 flex h-full flex-col justify-between p-[10%] pl-[12%]">
          <div className="pt-[12%]">
            {renderField('kicker', 'text-xs sm:text-sm font-semibold text-slate-600', false, 'Course / Label')}
            {renderField(
              'title',
              'mt-4 font-display text-2xl sm:text-4xl font-bold leading-tight text-slate-900',
              true,
              'Document Title'
            )}
            <div className="my-4 h-0.5 w-20" style={{ backgroundColor: accent }} />
            {renderField(
              'subtitle',
              'text-sm sm:text-base text-slate-600 leading-relaxed',
              true,
              'Subtitle'
            )}
          </div>
          <div className="space-y-1 text-xs sm:text-sm">
            {renderField('author', 'font-semibold text-slate-900', false, 'Author')}
            {renderField('institution', 'text-slate-600', false, 'Institution')}
            {renderField('date', 'text-slate-500', false, 'Date')}
          </div>
        </div>
      </div>
    );
  }

  // Academic (default)
  return (
    <div
      className={`relative aspect-[1/1.414] w-full overflow-hidden rounded-lg bg-white text-slate-900 shadow-lg ring-1 ring-slate-200 ${className}`}
    >
      {data.backgroundImageUrl && (
        <img
          src={data.backgroundImageUrl}
          alt="Cover background"
          style={{ opacity: Math.max(0.1, 1 - data.scrimOpacity) }}
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}
      <div className="absolute left-0 right-0 top-0 h-2.5" style={{ backgroundColor: accent }} />
      <div className="relative z-10 flex h-full flex-col justify-between p-[8%]">
        <div className="flex h-full flex-col justify-between border border-slate-300/90 px-[8%] py-[9%] text-center">
          <div>
            {renderField(
              'institution',
              'text-center text-xs sm:text-sm font-semibold text-slate-700',
              false,
              'Institution / University'
            )}
            <div className="mt-6">
              {renderField(
                'kicker',
                'text-center text-xs font-semibold',
                false,
                'Course / Report Type'
              )}
            </div>
          </div>

          <div>
            {renderField(
              'title',
              'text-center font-display text-2xl sm:text-3xl font-bold leading-tight text-slate-900',
              true,
              'Document Title'
            )}
            <div className="mx-auto my-4 h-0.5 w-20" style={{ backgroundColor: accent }} />
            {renderField(
              'subtitle',
              'text-center text-xs sm:text-sm text-slate-600',
              true,
              'Subtitle'
            )}
          </div>

          <div className="space-y-1 text-xs sm:text-sm">
            {renderField('author', 'text-center font-semibold text-slate-900', false, 'Author Name')}
            {renderField('date', 'text-center text-slate-500', false, 'Date')}
          </div>
        </div>
      </div>
    </div>
  );
};

interface CoverPageEditorProps {
  open: boolean;
  initialCover?: CoverPageData;
  defaultTitle: string;
  applyLabel?: string;
  onClose: () => void;
  onApply: (cover: CoverPageData) => Promise<void> | void;
  onRemove?: () => void;
}

export const CoverPageEditor: React.FC<CoverPageEditorProps> = ({
  open,
  initialCover,
  defaultTitle,
  applyLabel = 'Apply Cover Page',
  onClose,
  onApply,
  onRemove,
}) => {
  const [draft, setDraft] = useState<CoverPageData>(
    () => initialCover || createDefaultCoverPage(defaultTitle)
  );
  const [saving, setSaving] = useState(false);
  const bgInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setDraft(initialCover || createDefaultCoverPage(defaultTitle));
    }
  }, [open, initialCover, defaultTitle]);

  if (!open) return null;

  const patch = (next: Partial<CoverPageData>) => {
    setDraft((prev) => ({ ...prev, ...next }));
  };

  const handleUploadBg = async (file: File) => {
    try {
      const processed = await processImageFile(file, 1600, 0.85);
      patch({ backgroundImageUrl: processed.dataUrl });
    } catch {
      // ignore invalid image
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onApply({ ...draft, enabled: true });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="studio-shell fixed inset-0 z-[75] flex flex-col bg-[#F1F3F6] text-slate-900 dark:bg-[#0B0E13] dark:text-slate-100"
      role="dialog"
      aria-modal="true"
      aria-label="Cover Page Editor"
    >
      <input
        ref={bgInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleUploadBg(f);
          e.target.value = '';
        }}
      />

      {/* Top Bar */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 dark:border-slate-800 dark:bg-[#131720]">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close cover page editor"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="h-5 w-5" />
          </button>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold">Cover Page Editor</h2>
            <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
              Tap directly on any text on the page preview to edit
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {onRemove && initialCover && (
            <button
              type="button"
              onClick={() => {
                onRemove();
                onClose();
              }}
              className="hidden min-h-[38px] items-center rounded-lg border border-red-200 px-3 text-xs font-medium text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-400 sm:flex"
            >
              Remove
            </button>
          )}
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="flex min-h-[38px] items-center rounded-lg bg-blue-700 px-4 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap"
          >
            {saving ? 'Applying...' : applyLabel}
          </button>
        </div>
      </header>

      {/* Main Split Workspace */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden lg:flex-row">
        {/* Visual Editable Front Page Preview */}
        <div className="scroll-touch flex min-h-0 min-w-0 flex-1 flex-col items-center overflow-y-auto overscroll-y-contain p-4 pb-10 md:p-8">
          <div className="my-auto w-full max-w-[460px]">
            <CoverPagePreview data={draft} editable onChange={patch} />
          </div>
        </div>

        {/* Template & Styling Controls */}
        <aside className="scroll-touch max-h-[45%] min-h-0 shrink-0 overflow-y-auto overscroll-y-contain border-t border-slate-200 bg-white p-4 pb-safe dark:border-slate-800 dark:bg-[#131720] lg:max-h-none lg:w-80 lg:border-l lg:border-t-0">
          <div className="space-y-5 text-sm">
            <div>
              <h3 className="mb-2 text-xs font-semibold text-slate-600 dark:text-slate-400">
                Cover Template
              </h3>
              <div className="grid grid-cols-2 gap-2">
                {TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => patch({ template: tpl.id })}
                    className={`min-h-[42px] rounded-lg border px-3 text-xs font-medium transition-colors ${
                      draft.template === tpl.id
                        ? 'border-blue-600 bg-blue-50 text-blue-800 dark:bg-blue-950/60 dark:text-blue-200'
                        : 'border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
                    }`}
                  >
                    {tpl.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <h3 className="mb-2 text-xs font-semibold text-slate-600 dark:text-slate-400">
                Accent Color
              </h3>
              <div className="flex items-center gap-2.5">
                {ACCENT_SWATCHES.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    aria-label={`Accent color ${hex}`}
                    onClick={() => patch({ accentColor: hex })}
                    style={{ backgroundColor: hex }}
                    className={`h-8 w-8 rounded-full border-2 transition-transform ${
                      draft.accentColor === hex
                        ? 'scale-110 border-slate-900 dark:border-white'
                        : 'border-transparent'
                    }`}
                  />
                ))}
              </div>
            </div>

            <div>
              <h3 className="mb-2 text-xs font-semibold text-slate-600 dark:text-slate-400">
                Background Image
              </h3>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => bgInputRef.current?.click()}
                  className="flex min-h-[42px] flex-1 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-xs font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                >
                  <ImagePlus className="h-4 w-4" />
                  <span>{draft.backgroundImageUrl ? 'Change Image' : 'Upload Image'}</span>
                </button>
                {draft.backgroundImageUrl && (
                  <button
                    type="button"
                    onClick={() => patch({ backgroundImageUrl: undefined })}
                    aria-label="Remove background image"
                    className="flex h-[42px] w-[42px] items-center justify-center rounded-lg border border-red-200 text-red-600 hover:bg-red-50 dark:border-red-900"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
              <label className="mt-3 flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
                <span>Overlay contrast</span>
                <span className="tabular-nums">{Math.round(draft.scrimOpacity * 100)}%</span>
              </label>
              <input
                type="range"
                min={15}
                max={85}
                value={Math.round(draft.scrimOpacity * 100)}
                onChange={(e) => patch({ scrimOpacity: Number(e.target.value) / 100 })}
                className="mt-1 w-full accent-blue-700"
              />
            </div>

            {onRemove && initialCover && (
              <button
                type="button"
                onClick={() => {
                  onRemove();
                  onClose();
                }}
                className="flex min-h-[42px] w-full items-center justify-center rounded-lg border border-red-200 text-xs font-medium text-red-700 hover:bg-red-50 sm:hidden"
              >
                Remove Cover Page
              </button>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
};
