import React, { useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  Copy,
  FileImage,
  FilePlus2,
  FileText,
  FileUp,
  Folder,
  FolderInput,
  FolderPlus,
  Grid2x2,
  HardDrive,
  History,
  Home,
  Images,
  List,
  MoreVertical,
  Presentation,
  RotateCcw,
  Search,
  Settings,
  Star,
  Trash2,
  Upload,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  DocumentRecord,
  DocumentType,
  PdfDocState,
  StorageQuotaInfo,
  ThemeMode,
  TrashRetentionKey,
  VersionSnapshot,
  WorkspaceFolder,
} from '../types';
import { findOcrSnippet } from '../lib/ocrEngine';
import {
  TRASH_RETENTION_LABEL,
  TRASH_RETENTION_MS,
  formatBytes,
  formatRelativeTime,
  formatTimeRemaining,
} from '../lib/utils';
import { Modal } from './ui/Modal';
import { PWAInstallButton } from './ui/PWAInstallButton';

export type NavSection = 'recent' | 'favorites' | 'offline' | 'trash' | 'folders' | 'settings';

interface DashboardProps {
  documents: DocumentRecord[];
  folders: WorkspaceFolder[];
  quota: StorageQuotaInfo;
  trashRetention: TrashRetentionKey;
  onChangeTrashRetention: (next: TrashRetentionKey) => void;
  isOnline: boolean;
  theme: ThemeMode;
  activeNav: NavSection;
  activeFolderId: string | null;
  onChangeNav: (nav: NavSection) => void;
  onSelectFolder: (folderId: string | null) => void;
  onOpenDocument: (doc: DocumentRecord) => void;
  onCreateWord: () => void;
  onCreateSlides: () => void;
  onCreateImagePdf: () => void;
  onUploadFiles: (files: FileList | File[]) => void;
  onCreateFolder: (name: string, parentId: string | null) => void;
  onRenameFolder: (folderId: string, name: string) => void;
  onDeleteFolder: (folderId: string) => void;
  onSeedBctFolders: () => void;
  onToggleFavorite: (docId: string) => void;
  onRenameDoc: (docId: string, title: string) => void;
  onDuplicateDoc: (docId: string) => void;
  onMoveDoc: (docId: string, folderId: string | null) => void;
  onSoftDeleteDoc: (docId: string) => void;
  onRestoreDoc: (docId: string) => void;
  onPermanentDeleteDoc: (docId: string) => void;
  onLoadVersions: (docId: string) => Promise<VersionSnapshot[]>;
  onRestoreVersion: (docId: string, versionId: string) => void;
  onOpenSettings: () => void;
  children?: React.ReactNode;
}

const TYPE_LABEL: Record<DocumentType, string> = {
  pdf: 'PDF',
  word: 'Word',
  slides: 'Slides',
  'image-pdf': 'Images',
};

const TYPE_ACCENT: Record<DocumentType, string> = {
  pdf: 'text-red-700 bg-red-50 dark:text-red-300 dark:bg-red-950/60',
  word: 'text-blue-700 bg-blue-50 dark:text-blue-300 dark:bg-blue-950/60',
  slides: 'text-amber-700 bg-amber-50 dark:text-amber-300 dark:bg-amber-950/60',
  'image-pdf': 'text-emerald-700 bg-emerald-50 dark:text-emerald-300 dark:bg-emerald-950/60',
};

function docTypeIcon(type: DocumentType, className = 'h-5 w-5') {
  if (type === 'pdf') return <FileText className={className} />;
  if (type === 'word') return <FilePlus2 className={className} />;
  if (type === 'slides') return <Presentation className={className} />;
  return <FileImage className={className} />;
}

/**
 * Clean miniature document preview rendered when no bitmap thumbnail exists yet.
 * Gives Word, Slides, PDF, and Image cards an authentic, tactile library feel.
 */
function DocumentMiniPreview({ type }: { type: DocumentType }) {
  if (type === 'word') {
    return (
      <div className="flex h-[108px] w-[82px] flex-col gap-1.5 rounded-sm border border-slate-200 bg-white p-2.5 shadow-sm transition-transform duration-200 group-hover:-translate-y-0.5 dark:border-slate-700 dark:bg-slate-800">
        <div className="h-2 w-10 rounded-[2px] bg-blue-600/80 dark:bg-blue-400/80" />
        <div className="mt-0.5 h-1.5 w-full rounded-[1px] bg-slate-200 dark:bg-slate-600" />
        <div className="h-1.5 w-11/12 rounded-[1px] bg-slate-200 dark:bg-slate-600" />
        <div className="h-1.5 w-9/12 rounded-[1px] bg-slate-200 dark:bg-slate-600" />
        <div className="mt-1 h-1.5 w-full rounded-[1px] bg-slate-100 dark:bg-slate-700" />
        <div className="h-1.5 w-10/12 rounded-[1px] bg-slate-100 dark:bg-slate-700" />
        <div className="mt-auto flex items-center justify-between pt-1">
          <span className="text-[8px] font-semibold tracking-wide text-blue-700 dark:text-blue-300">
            DOC
          </span>
          <div className="h-1 w-4 rounded-[1px] bg-slate-200 dark:bg-slate-600" />
        </div>
      </div>
    );
  }
  if (type === 'slides') {
    return (
      <div className="flex h-[82px] w-[142px] flex-col justify-between rounded-sm border border-slate-200 bg-white p-3 shadow-sm transition-transform duration-200 group-hover:-translate-y-0.5 dark:border-slate-700 dark:bg-slate-800">
        <div className="flex items-start justify-between gap-2">
          <div className="space-y-1.5">
            <div className="h-2 w-16 rounded-[2px] bg-amber-500/85 dark:bg-amber-400/85" />
            <div className="h-1.5 w-12 rounded-[1px] bg-slate-200 dark:bg-slate-600" />
          </div>
          <div className="h-7 w-7 rounded-[3px] bg-amber-50 dark:bg-amber-950/60" />
        </div>
        <div className="flex items-center justify-between">
          <div className="h-1 w-14 rounded-[1px] bg-slate-100 dark:bg-slate-700" />
          <span className="text-[8px] font-semibold tracking-wide text-amber-700 dark:text-amber-300">
            16:9
          </span>
        </div>
      </div>
    );
  }
  if (type === 'pdf') {
    return (
      <div className="flex h-[108px] w-[82px] flex-col gap-1.5 rounded-sm border border-slate-200 bg-white p-2.5 shadow-sm transition-transform duration-200 group-hover:-translate-y-0.5 dark:border-slate-700 dark:bg-slate-800">
        <div className="flex items-center justify-between">
          <div className="h-2 w-8 rounded-[2px] bg-red-600/80 dark:bg-red-400/80" />
          <span className="text-[8px] font-semibold text-red-700 dark:text-red-300">PDF</span>
        </div>
        <div className="mt-1 h-8 w-full rounded-[2px] bg-slate-100 dark:bg-slate-700/80" />
        <div className="h-1.5 w-full rounded-[1px] bg-slate-200 dark:bg-slate-600" />
        <div className="h-1.5 w-8/12 rounded-[1px] bg-slate-200 dark:bg-slate-600" />
      </div>
    );
  }
  return (
    <div className="relative h-[90px] w-[108px] transition-transform duration-200 group-hover:-translate-y-0.5">
      <div className="absolute left-2 top-0 h-[76px] w-[92px] -rotate-3 rounded-sm border border-slate-200 bg-slate-100 dark:border-slate-700 dark:bg-slate-700/70" />
      <div className="absolute left-1 top-2 flex h-[76px] w-[94px] rotate-1 flex-col items-center justify-center rounded-sm border border-slate-200 bg-white shadow-sm dark:border-slate-600 dark:bg-slate-800">
        <FileImage className="h-6 w-6 text-emerald-600 dark:text-emerald-400" />
        <span className="mt-1 text-[8px] font-semibold tracking-wide text-emerald-700 dark:text-emerald-300">
          IMAGES
        </span>
      </div>
    </div>
  );
}

export const Dashboard: React.FC<DashboardProps> = ({
  documents,
  folders,
  quota,
  trashRetention,
  onChangeTrashRetention,
  isOnline,
  activeNav,
  activeFolderId,
  onChangeNav,
  onSelectFolder,
  onOpenDocument,
  onCreateWord,
  onCreateSlides,
  onCreateImagePdf,
  onUploadFiles,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  onSeedBctFolders,
  onToggleFavorite,
  onRenameDoc,
  onDuplicateDoc,
  onMoveDoc,
  onSoftDeleteDoc,
  onRestoreDoc,
  onPermanentDeleteDoc,
  onLoadVersions,
  onRestoreVersion,
  onOpenSettings,
  children,
}) => {
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | DocumentType>('all');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [isDragOver, setIsDragOver] = useState(false);

  // Modals
  const [createSheetOpen, setCreateSheetOpen] = useState(false);
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renameTarget, setRenameTarget] = useState<DocumentRecord | null>(null);
  const [renameText, setRenameText] = useState('');
  const [renameFolderTarget, setRenameFolderTarget] = useState<WorkspaceFolder | null>(null);
  const [moveTarget, setMoveTarget] = useState<DocumentRecord | null>(null);
  const [actionMenuDoc, setActionMenuDoc] = useState<DocumentRecord | null>(null);
  const [versionsTarget, setVersionsTarget] = useState<DocumentRecord | null>(null);
  const [versionList, setVersionList] = useState<VersionSnapshot[]>([]);
  const [confirmDeleteDoc, setConfirmDeleteDoc] = useState<DocumentRecord | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);

  const activeFolder = useMemo(
    () => folders.find((f) => f.id === activeFolderId) || null,
    [folders, activeFolderId]
  );

  const subFolders = useMemo(() => {
    if (activeNav !== 'folders') return [];
    return folders.filter((f) => f.parentId === activeFolderId);
  }, [folders, activeNav, activeFolderId]);

  const folderBreadcrumb = useMemo(() => {
    const chain: WorkspaceFolder[] = [];
    let cur = activeFolder;
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      chain.unshift(cur);
      cur = folders.find((f) => f.id === cur?.parentId) || null;
    }
    return chain;
  }, [activeFolder, folders]);

  const counts = useMemo(() => {
    const live = documents.filter((d) => !d.deletedAt);
    return {
      all: live.length,
      favorites: live.filter((d) => d.favorite).length,
      offline: live.length,
      trash: documents.filter((d) => d.deletedAt).length,
    };
  }, [documents]);

  const ocrMatchesByDocId = useMemo(() => {
    const q = search.trim();
    const map = new Map<string, { snippet: string; pageCount: number }>();
    if (!q) return map;
    for (const d of documents) {
      if (d.type !== 'pdf' || !d.state) continue;
      const ocrMap = (d.state as PdfDocState).ocrTextByPage;
      if (!ocrMap) continue;
      let firstSnippet: string | null = null;
      let matchingPages = 0;
      for (const text of Object.values(ocrMap)) {
        if (!text) continue;
        const snippet = findOcrSnippet(text, q, 42);
        if (snippet) {
          matchingPages += 1;
          if (!firstSnippet) firstSnippet = snippet;
        }
      }
      if (firstSnippet && matchingPages > 0) {
        map.set(d.id, { snippet: firstSnippet, pageCount: matchingPages });
      }
    }
    return map;
  }, [documents, search]);

  const filteredDocs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return documents.filter((d) => {
      if (activeNav === 'trash') {
        if (!d.deletedAt) return false;
      } else {
        if (d.deletedAt) return false;
      }
      if (activeNav === 'favorites' && !d.favorite) return false;
      if (activeNav === 'folders' && d.folderId !== activeFolderId) return false;
      if (typeFilter !== 'all' && d.type !== typeFilter) return false;
      if (q) {
        const hay = `${d.title} ${d.originalFileName || ''} ${TYPE_LABEL[d.type]}`.toLowerCase();
        if (!hay.includes(q) && !ocrMatchesByDocId.has(d.id)) return false;
      }
      return true;
    });
  }, [documents, activeNav, activeFolderId, typeFilter, search, ocrMatchesByDocId]);

  const openVersionModal = async (doc: DocumentRecord) => {
    setActionMenuDoc(null);
    setVersionsTarget(doc);
    const list = await onLoadVersions(doc.id);
    setVersionList(list);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onUploadFiles(e.dataTransfer.files);
    }
  };

  const sectionHeading =
    activeNav === 'recent'
      ? 'Recent Documents'
      : activeNav === 'favorites'
        ? 'Favorites'
        : activeNav === 'offline'
          ? 'Offline Files'
          : activeNav === 'trash'
            ? 'Recently Deleted'
            : activeNav === 'settings'
              ? 'Settings'
              : activeFolder
                ? activeFolder.name
                : 'Folders';

  const hasBctPack = folders.some((f) => f.name === 'BCT First Semester');

  const navItems: Array<{ id: NavSection; label: string; icon: React.ReactNode; count?: number }> = [
    { id: 'recent', label: 'Recent', icon: <Home className="h-4 w-4" />, count: counts.all },
    { id: 'folders', label: 'Folders', icon: <Folder className="h-4 w-4" />, count: folders.length },
    { id: 'favorites', label: 'Favorites', icon: <Star className="h-4 w-4" />, count: counts.favorites },
    { id: 'offline', label: 'Offline Files', icon: <HardDrive className="h-4 w-4" />, count: counts.offline },
    { id: 'trash', label: 'Deleted Files', icon: <Trash2 className="h-4 w-4" />, count: counts.trash },
  ];

  const storagePct = Math.round(quota.percentUsed);

  return (
    <div
      className="studio-shell flex w-full bg-[#F7F8FA] text-[#111827] dark:bg-[#0E1116] dark:text-[#F1F5F9]"
      onDragOver={(e) => {
        e.preventDefault();
        if (!isDragOver) setIsDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node)) return;
        setIsDragOver(false);
      }}
      onDrop={handleDrop}
    >
      {/* Hidden native pickers (Android Storage + Desktop) */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".pdf,.docx,.pptx,.jpg,.jpeg,.png,.webp,.txt"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) onUploadFiles(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={pdfInputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) onUploadFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Desktop Drop Overlay */}
      {isDragOver && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-blue-700/12 backdrop-blur-[2px] pointer-events-none">
          <div className="flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-blue-600 bg-white px-10 py-8 shadow-xl dark:bg-slate-900">
            <Upload className="h-8 w-8 text-blue-600" />
            <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Drop files to add to Nabin Workspace
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              PDF, DOCX, PPTX, JPG, PNG, WebP, TXT
            </p>
          </div>
        </div>
      )}

      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:h-full lg:w-64 lg:shrink-0 lg:flex-col lg:border-r lg:border-slate-200 lg:bg-white dark:lg:border-slate-800 dark:lg:bg-[#131720]">
        <div className="flex h-14 items-center gap-2.5 border-b border-slate-200 px-5 dark:border-slate-800">
          <img
            src="/icon.svg"
            alt="Nabin Workspace logo"
            className="h-7 w-7 rounded-lg shrink-0"
          />
          <span className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap truncate">
            Nabin Workspace
          </span>
        </div>

        <div className="p-3.5">
          <button
            type="button"
            onClick={() => setCreateSheetOpen(true)}
            className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-800 dark:bg-blue-600 dark:hover:bg-blue-500 whitespace-nowrap"
          >
            <FilePlus2 className="h-4 w-4 shrink-0" />
            <span>Create New</span>
          </button>
        </div>

        <nav className="scroll-touch min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-3 pb-4" aria-label="Workspace navigation">
          <div className="space-y-0.5">
            {navItems.map((item) => {
              const active = activeNav === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    onChangeNav(item.id);
                    if (item.id === 'folders') onSelectFolder(null);
                  }}
                  className={`flex min-h-[40px] w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-blue-50 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300'
                      : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <span className="flex items-center gap-2.5 truncate">
                    {item.icon}
                    <span className="truncate">{item.label}</span>
                  </span>
                  {typeof item.count === 'number' && item.count > 0 && (
                    <span className="text-xs font-normal text-slate-400 tabular-nums dark:text-slate-500">
                      {item.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="mt-6 border-t border-slate-200 pt-4 dark:border-slate-800">
            <div className="mb-2 flex items-center justify-between px-3">
              <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                Folders
              </span>
              <button
                type="button"
                onClick={() => {
                  setNewFolderName('');
                  setFolderModalOpen(true);
                }}
                aria-label="Create folder"
                className="flex h-7 w-7 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
              >
                <FolderPlus className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-0.5">
              {folders
                .filter((f) => f.parentId === null)
                .map((folder) => {
                  const selected = activeNav === 'folders' && activeFolderId === folder.id;
                  return (
                    <button
                      key={folder.id}
                      type="button"
                      onClick={() => {
                        onChangeNav('folders');
                        onSelectFolder(folder.id);
                      }}
                      className={`flex min-h-[36px] w-full items-center gap-2 rounded-lg px-3 py-1.5 text-sm transition-colors ${
                        selected
                          ? 'bg-slate-100 font-medium text-slate-900 dark:bg-slate-800 dark:text-slate-100'
                          : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800/60'
                      }`}
                    >
                      <Folder className="h-4 w-4 shrink-0 text-slate-400" />
                      <span className="truncate">{folder.name}</span>
                    </button>
                  );
                })}
              {!hasBctPack && (
                <button
                  type="button"
                  onClick={onSeedBctFolders}
                  className="mt-1 flex min-h-[36px] w-full items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-950/40"
                >
                  <FolderPlus className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">Add BCT First Semester pack</span>
                </button>
              )}
            </div>
          </div>
        </nav>

        <div className="space-y-3 border-t border-slate-200 p-4 dark:border-slate-800">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
              <span>Local storage</span>
              <span className="font-mono tabular-nums">{formatBytes(quota.usage)}</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
              <div
                className={`h-full rounded-full transition-all ${
                  storagePct >= 85 ? 'bg-amber-600' : 'bg-blue-700 dark:bg-blue-500'
                }`}
                style={{ width: `${Math.max(storagePct, quota.usage > 0 ? 3 : 0)}%` }}
              />
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-500 tabular-nums">
              {quota.quota > 0
                ? `${storagePct}% of ${formatBytes(quota.quota)} browser quota`
                : 'Stored on this device'}
            </p>
          </div>

          <PWAInstallButton compact />

          <button
            type="button"
            onClick={onOpenSettings}
            className={`flex min-h-[38px] w-full items-center gap-2.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
              activeNav === 'settings'
                ? 'bg-blue-50 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300'
                : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <Settings className="h-4 w-4 shrink-0" />
            <span>Settings & Backup</span>
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Compact Top Bar (<= 56px) */}
        <header className="z-30 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-slate-200 bg-white/95 px-4 backdrop-blur-sm dark:border-slate-800 dark:bg-[#131720]/95 lg:px-8">
          <div className="flex min-w-0 items-center gap-2.5">
            <img
              src="/icon.svg"
              alt="Nabin Workspace"
              className="h-7 w-7 rounded-lg shrink-0 lg:hidden"
            />
            <span className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 truncate lg:hidden">
              Nabin Workspace
            </span>
            <h1 className="hidden font-display text-lg font-semibold text-slate-900 dark:text-slate-100 truncate lg:block">
              {sectionHeading}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {!isOnline && (
              <span className="flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400 whitespace-nowrap shrink-0">
                <WifiOff className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Offline</span>
              </span>
            )}
            <div className="lg:hidden">
              <PWAInstallButton compact />
            </div>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex min-h-[40px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700 whitespace-nowrap shrink-0"
            >
              <Upload className="h-4 w-4 shrink-0" />
              <span className="hidden sm:inline">Upload Files</span>
            </button>
          </div>
        </header>

        {/* Main Scrollable Content — dedicated viewport scroller works seamlessly on mobile & desktop */}
        <main className="scroll-touch min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-y-contain">
          <div className="mx-auto w-full max-w-6xl px-4 pb-28 pt-5 lg:px-8 lg:pb-12">
          {activeNav === 'settings' ? (
            children
          ) : (
            <>
              {/* Mobile Title */}
              <div className="mb-4 flex items-center justify-between gap-3 lg:hidden">
                <h1 className="font-display text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100 truncate">
                  {sectionHeading}
                </h1>
                <button
                  type="button"
                  onClick={() => setCreateSheetOpen(true)}
                  className="flex min-h-[40px] items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap shrink-0"
                >
                  <FilePlus2 className="h-4 w-4" />
                  <span>New</span>
                </button>
              </div>

              {/* Search + Filter Toolbar */}
              <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="relative flex-1 sm:max-w-sm">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search files or scanned OCR text..."
                    className="h-11 w-full rounded-lg border border-slate-200 bg-white pl-9 pr-8 text-base text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20 sm:text-sm dark:border-slate-700 dark:bg-[#161B22] dark:text-slate-100"
                  />
                  {search && (
                    <button
                      type="button"
                      onClick={() => setSearch('')}
                      aria-label="Clear search"
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 sm:justify-end">
                  <div className="scroll-touch-x flex items-center gap-1 overflow-x-auto rounded-lg bg-slate-200/70 p-1 dark:bg-slate-800/80">
                    {(['all', 'pdf', 'word', 'slides', 'image-pdf'] as const).map((t) => (
                      <button
                        key={t}
                        type="button"
                        onClick={() => setTypeFilter(t)}
                        className={`min-h-[34px] rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                          typeFilter === t
                            ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-900 dark:text-slate-100'
                            : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                        }`}
                      >
                        {t === 'all' ? 'All' : TYPE_LABEL[t]}
                      </button>
                    ))}
                  </div>

                  <div className="hidden items-center gap-0.5 rounded-lg border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-[#161B22] sm:flex">
                    <button
                      type="button"
                      onClick={() => setViewMode('grid')}
                      aria-label="Grid view"
                      className={`flex h-8 w-8 items-center justify-center rounded-md ${
                        viewMode === 'grid'
                          ? 'bg-slate-100 text-slate-900 dark:bg-slate-700 dark:text-slate-100'
                          : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                      }`}
                    >
                      <Grid2x2 className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode('list')}
                      aria-label="List view"
                      className={`flex h-8 w-8 items-center justify-center rounded-md ${
                        viewMode === 'list'
                          ? 'bg-slate-100 text-slate-900 dark:bg-slate-700 dark:text-slate-100'
                          : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                      }`}
                    >
                      <List className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Quick Create Strip on Recent */}
              {activeNav === 'recent' && !search && (
                <section className="mb-7 grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Create new">
                  <button
                    type="button"
                    onClick={onCreateWord}
                    className="group flex min-h-[86px] flex-col items-start justify-between rounded-xl border border-slate-200 bg-white p-4 text-left shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-all duration-150 hover:border-blue-400 hover:shadow-sm active:scale-[0.98] dark:border-slate-800 dark:bg-[#161B22] dark:hover:border-blue-500"
                  >
                    <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-50 text-blue-700 transition-colors group-hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300">
                      <FilePlus2 className="h-4.5 w-4.5" />
                    </div>
                    <div className="mt-3">
                      <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Word Doc
                      </span>
                      <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                        Write, share &amp; DOCX
                      </span>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => pdfInputRef.current?.click()}
                    className="group flex min-h-[86px] flex-col items-start justify-between rounded-xl border border-slate-200 bg-white p-4 text-left shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-all duration-150 hover:border-red-400 hover:shadow-sm active:scale-[0.98] dark:border-slate-800 dark:bg-[#161B22] dark:hover:border-red-500"
                  >
                    <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-red-50 text-red-700 transition-colors group-hover:bg-red-100 dark:bg-red-950/60 dark:text-red-300">
                      <FileUp className="h-4.5 w-4.5" />
                    </div>
                    <div className="mt-3">
                      <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Import PDF
                      </span>
                      <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                        Edit, sign &amp; OCR
                      </span>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={onCreateSlides}
                    className="group flex min-h-[86px] flex-col items-start justify-between rounded-xl border border-slate-200 bg-white p-4 text-left shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-all duration-150 hover:border-amber-400 hover:shadow-sm active:scale-[0.98] dark:border-slate-800 dark:bg-[#161B22] dark:hover:border-amber-500"
                  >
                    <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-amber-50 text-amber-700 transition-colors group-hover:bg-amber-100 dark:bg-amber-950/60 dark:text-amber-300">
                      <Presentation className="h-4.5 w-4.5" />
                    </div>
                    <div className="mt-3">
                      <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Slides
                      </span>
                      <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                        16:9 deck &amp; PPTX
                      </span>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={onCreateImagePdf}
                    className="group flex min-h-[86px] flex-col items-start justify-between rounded-xl border border-slate-200 bg-white p-4 text-left shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-all duration-150 hover:border-emerald-400 hover:shadow-sm active:scale-[0.98] dark:border-slate-800 dark:bg-[#161B22] dark:hover:border-emerald-500"
                  >
                    <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 transition-colors group-hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300">
                      <Images className="h-4.5 w-4.5" />
                    </div>
                    <div className="mt-3">
                      <span className="block text-sm font-semibold text-slate-900 dark:text-slate-100">
                        Images to PDF
                      </span>
                      <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                        Combine &amp; compress
                      </span>
                    </div>
                  </button>
                </section>
              )}

              {/* Folders View Controls */}
              {activeNav === 'folders' && (
                <section className="mb-6 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1 text-sm text-slate-600 dark:text-slate-400">
                      <button
                        type="button"
                        onClick={() => onSelectFolder(null)}
                        className="font-medium hover:text-slate-900 dark:hover:text-slate-100"
                      >
                        All Folders
                      </button>
                      {folderBreadcrumb.map((crumb) => (
                        <React.Fragment key={crumb.id}>
                          <ChevronRight className="h-4 w-4 text-slate-400" />
                          <button
                            type="button"
                            onClick={() => onSelectFolder(crumb.id)}
                            className="font-medium hover:text-slate-900 dark:hover:text-slate-100"
                          >
                            {crumb.name}
                          </button>
                        </React.Fragment>
                      ))}
                    </div>
                    <div className="flex items-center gap-2">
                      {!hasBctPack && !activeFolder && (
                        <button
                          type="button"
                          onClick={onSeedBctFolders}
                          className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                        >
                          Add BCT First Semester
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setNewFolderName('');
                          setFolderModalOpen(true);
                        }}
                        className="flex min-h-[38px] items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
                      >
                        <FolderPlus className="h-3.5 w-3.5" />
                        <span>New Folder</span>
                      </button>
                    </div>
                  </div>

                  {subFolders.length > 0 && (
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                      {subFolders.map((folder) => {
                        const docCount = documents.filter(
                          (d) => !d.deletedAt && d.folderId === folder.id
                        ).length;
                        const childCount = folders.filter((f) => f.parentId === folder.id).length;
                        return (
                          <div
                            key={folder.id}
                            className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 transition-colors hover:border-slate-300 dark:border-slate-800 dark:bg-[#161B22] dark:hover:border-slate-700"
                          >
                            <button
                              type="button"
                              onClick={() => onSelectFolder(folder.id)}
                              className="flex min-w-0 flex-1 items-center gap-3 text-left"
                            >
                              <Folder className="h-5 w-5 shrink-0 text-blue-700 dark:text-blue-400" />
                              <div className="min-w-0">
                                <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                                  {folder.name}
                                </p>
                                <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                                  {childCount > 0 ? `${childCount} folders · ` : ''}
                                  {docCount} {docCount === 1 ? 'file' : 'files'}
                                </p>
                              </div>
                            </button>
                            <div className="flex items-center gap-0.5 shrink-0">
                              <button
                                type="button"
                                onClick={() => {
                                  setRenameFolderTarget(folder);
                                  setNewFolderName(folder.name);
                                }}
                                aria-label={`Rename ${folder.name}`}
                                className="flex h-8 w-8 items-center justify-center rounded-md text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                              >
                                <MoreVertical className="h-4 w-4" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              )}

              {/* Documents List / Grid */}
              <section aria-label="Documents">
                {activeNav === 'trash' && (
                  <div className="mb-4 flex flex-col gap-2.5 rounded-xl border border-amber-200 bg-amber-50/90 p-3.5 text-xs text-amber-950 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200 sm:flex-row sm:items-center sm:justify-between">
                    <p className="leading-relaxed">
                      <strong>Auto-empty notice:</strong> Items in Recently Deleted are permanently
                      removed after <strong>{TRASH_RETENTION_LABEL[trashRetention]}</strong>. Restore
                      any file before it expires.
                    </p>
                    <label className="flex shrink-0 items-center gap-2">
                      <span className="font-medium whitespace-nowrap">Empty after:</span>
                      <select
                        aria-label="Empty trash after"
                        value={trashRetention}
                        onChange={(e) => onChangeTrashRetention(e.target.value as TrashRetentionKey)}
                        className="h-9 rounded-lg border border-amber-300 bg-white px-2 text-xs font-medium text-slate-900 dark:border-amber-700 dark:bg-slate-900 dark:text-slate-100"
                      >
                        <option value="24h">24 hours</option>
                        <option value="3d">3 days</option>
                        <option value="7d">7 days</option>
                        <option value="30d">30 days</option>
                      </select>
                    </label>
                  </div>
                )}

                {filteredDocs.length === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white/60 px-6 py-14 text-center dark:border-slate-700 dark:bg-[#161B22]/50">
                    <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                      {activeNav === 'trash' ? (
                        <Trash2 className="h-6 w-6" />
                      ) : activeNav === 'favorites' ? (
                        <Star className="h-6 w-6" />
                      ) : (
                        <FileText className="h-6 w-6" />
                      )}
                    </div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                      {search
                        ? 'No matching documents'
                        : activeNav === 'trash'
                          ? 'Trash is empty'
                          : activeNav === 'favorites'
                            ? 'No favorite documents yet'
                            : 'No documents here yet'}
                    </h2>
                    <p className="mt-1 max-w-sm text-sm text-slate-500 dark:text-slate-400">
                      {search
                        ? 'Try a different keyword or clear your filter.'
                        : activeNav === 'trash'
                          ? 'Deleted files appear here so you can recover them anytime.'
                          : 'Upload a PDF, DOCX, PPTX, or image from your device, or create a new document to work offline.'}
                    </p>
                    {!search && activeNav !== 'trash' && (
                      <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="min-h-[42px] rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
                        >
                          Upload Files
                        </button>
                        <button
                          type="button"
                          onClick={onCreateWord}
                          className="min-h-[42px] rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                        >
                          Create Document
                        </button>
                      </div>
                    )}
                  </div>
                ) : viewMode === 'grid' ? (
                  <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
                    {filteredDocs.map((doc) => (
                      <article
                        key={doc.id}
                        className="group flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.03)] transition-all duration-150 hover:border-slate-300 hover:shadow-sm dark:border-slate-800 dark:bg-[#161B22] dark:hover:border-slate-700"
                      >
                        <button
                          type="button"
                          onClick={() => (doc.deletedAt ? onRestoreDoc(doc.id) : onOpenDocument(doc))}
                          className="relative flex h-36 w-full items-center justify-center overflow-hidden border-b border-slate-100 bg-slate-50/90 dark:border-slate-800 dark:bg-slate-900/60"
                        >
                          {doc.thumbnailDataUrl ? (
                            <img
                              src={doc.thumbnailDataUrl}
                              alt={`Preview of ${doc.title}`}
                              referrerPolicy="no-referrer"
                              className="h-full w-full object-contain p-2 transition-transform duration-200 group-hover:scale-[1.02]"
                            />
                          ) : (
                            <DocumentMiniPreview type={doc.type} />
                          )}
                        </button>

                        <div className="flex items-start justify-between gap-2 p-3.5">
                          <button
                            type="button"
                            onClick={() => (doc.deletedAt ? onRestoreDoc(doc.id) : onOpenDocument(doc))}
                            className="min-w-0 flex-1 text-left"
                          >
                            <h3 className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                              {doc.title}
                            </h3>
                            <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                              <span>{TYPE_LABEL[doc.type]}</span>
                              <span aria-hidden="true">·</span>
                              <span>{formatRelativeTime(doc.updatedAt)}</span>
                              <span aria-hidden="true">·</span>
                              <span>{formatBytes(doc.sizeBytes)}</span>
                            </p>
                            <p className="mt-0.5 text-[11px] text-slate-400 dark:text-slate-500">
                              {doc.deletedAt
                                ? `Deletes automatically (${formatTimeRemaining(
                                    TRASH_RETENTION_MS[trashRetention] - (Date.now() - doc.deletedAt)
                                  )}) — tap to recover`
                                : doc.storageBackend === 'opfs'
                                  ? 'Local file storage (OPFS)'
                                  : 'Saved locally'}
                              {doc.pageCount ? ` · ${doc.pageCount}p` : ''}
                            </p>
                            {ocrMatchesByDocId.has(doc.id) && (
                              <p className="mt-1 line-clamp-2 rounded bg-blue-50/80 px-2 py-1 text-[11px] text-blue-900 dark:bg-blue-950/50 dark:text-blue-200">
                                OCR ({ocrMatchesByDocId.get(doc.id)!.pageCount}p):{' '}
                                {ocrMatchesByDocId.get(doc.id)!.snippet}
                              </p>
                            )}
                          </button>

                          <div className="flex items-center gap-0.5 shrink-0">
                            {!doc.deletedAt && (
                              <button
                                type="button"
                                onClick={() => onToggleFavorite(doc.id)}
                                aria-label={doc.favorite ? 'Remove from favorites' : 'Add to favorites'}
                                className={`flex h-10 w-10 items-center justify-center rounded-lg transition-colors hover:bg-slate-100 active:scale-95 dark:hover:bg-slate-800 ${
                                  doc.favorite
                                    ? 'text-amber-500'
                                    : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                                }`}
                              >
                                <Star className="h-4 w-4" fill={doc.favorite ? 'currentColor' : 'none'} />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setActionMenuDoc(doc)}
                              aria-label={`More actions for ${doc.title}`}
                              className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 active:scale-95 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                            >
                              <MoreVertical className="h-4 w-4" />
                            </button>
                          </div>
                        </div>
                      </article>
                    ))}
                  </div>
                ) : (
                  <div className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-[#161B22]">
                    {filteredDocs.map((doc) => (
                      <div
                        key={doc.id}
                        className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/40"
                      >
                        <button
                          type="button"
                          onClick={() => (doc.deletedAt ? onRestoreDoc(doc.id) : onOpenDocument(doc))}
                          className="flex min-w-0 flex-1 items-center gap-3 text-left"
                        >
                          <div
                            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${TYPE_ACCENT[doc.type]}`}
                          >
                            {docTypeIcon(doc.type, 'h-5 w-5')}
                          </div>
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                              {doc.title}
                            </p>
                            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                              {TYPE_LABEL[doc.type]} · {formatRelativeTime(doc.updatedAt)} ·{' '}
                              {formatBytes(doc.sizeBytes)} ·{' '}
                              {doc.deletedAt
                                ? formatTimeRemaining(
                                    TRASH_RETENTION_MS[trashRetention] - (Date.now() - doc.deletedAt)
                                  )
                                : 'Local'}
                            </p>
                            {ocrMatchesByDocId.has(doc.id) && (
                              <p className="mt-0.5 truncate text-[11px] text-blue-700 dark:text-blue-300">
                                OCR match ({ocrMatchesByDocId.get(doc.id)!.pageCount}p):{' '}
                                {ocrMatchesByDocId.get(doc.id)!.snippet}
                              </p>
                            )}
                          </div>
                        </button>
                        <div className="flex items-center gap-1 shrink-0">
                          {!doc.deletedAt && (
                            <button
                              type="button"
                              onClick={() => onToggleFavorite(doc.id)}
                              aria-label="Toggle favorite"
                              className={`flex h-10 w-10 items-center justify-center rounded-lg ${
                                doc.favorite ? 'text-amber-500' : 'text-slate-400'
                              }`}
                            >
                              <Star className="h-4 w-4" fill={doc.favorite ? 'currentColor' : 'none'} />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setActionMenuDoc(doc)}
                            aria-label="Document actions"
                            className="flex h-10 w-10 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                          >
                            <MoreVertical className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}
          </div>
        </main>
      </div>

      {/* Mobile Bottom Tab Bar (safe-area friendly so gesture bar never clips labels) */}
      <nav
        className="mobile-bottom-nav fixed bottom-0 left-0 right-0 z-40 grid min-h-[64px] grid-cols-5 items-stretch border-t border-slate-200/90 bg-white/95 pt-1 pb-safe backdrop-blur-md dark:border-slate-800 dark:bg-[#131720]/95 lg:hidden"
        aria-label="Bottom navigation"
      >
        {(
          [
            { id: 'recent', label: 'Recent', icon: Home },
            { id: 'folders', label: 'Folders', icon: Folder },
            { id: 'favorites', label: 'Favorites', icon: Star },
            { id: 'trash', label: 'Deleted', icon: Trash2 },
            { id: 'settings', label: 'Settings', icon: Settings },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeNav === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                if (tab.id === 'settings') onOpenSettings();
                else {
                  onChangeNav(tab.id);
                  if (tab.id === 'folders') onSelectFolder(null);
                }
              }}
              aria-current={active ? 'page' : undefined}
              className={`relative flex min-h-[48px] flex-col items-center justify-center gap-0.5 text-[10px] font-medium transition-colors active:scale-95 ${
                active
                  ? 'text-blue-700 dark:text-blue-400'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              <Icon className="h-[21px] w-[21px]" strokeWidth={active ? 2.25 : 1.75} />
              <span className="leading-tight whitespace-nowrap">{tab.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Create New Modal / Sheet */}
      <Modal
        open={createSheetOpen}
        onClose={() => setCreateSheetOpen(false)}
        title="Create New"
        subtitle="Files are saved automatically on this device"
        maxWidth="max-w-md"
      >
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => {
              setCreateSheetOpen(false);
              onCreateWord();
            }}
            className="flex min-h-[56px] w-full items-center gap-3.5 rounded-xl border border-slate-200 p-3 text-left hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800/70"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-50 text-blue-700 dark:bg-blue-950/70 dark:text-blue-300">
              <FilePlus2 className="h-5 w-5" />
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">Blank Document</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">Rich text, tables, images & DOCX export</p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setCreateSheetOpen(false);
              pdfInputRef.current?.click();
            }}
            className="flex min-h-[56px] w-full items-center gap-3.5 rounded-xl border border-slate-200 p-3 text-left hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800/70"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-red-50 text-red-700 dark:bg-red-950/70 dark:text-red-300">
              <FileUp className="h-5 w-5" />
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">Import PDF</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">Annotate, sign, rearrange & export</p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setCreateSheetOpen(false);
              onCreateSlides();
            }}
            className="flex min-h-[56px] w-full items-center gap-3.5 rounded-xl border border-slate-200 p-3 text-left hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800/70"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-amber-50 text-amber-700 dark:bg-amber-950/70 dark:text-amber-300">
              <Presentation className="h-5 w-5" />
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">New Presentation</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">Slides, shapes, templates & PPTX export</p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setCreateSheetOpen(false);
              onCreateImagePdf();
            }}
            className="flex min-h-[56px] w-full items-center gap-3.5 rounded-xl border border-slate-200 p-3 text-left hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800/70"
          >
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 dark:bg-emerald-950/70 dark:text-emerald-300">
              <Images className="h-5 w-5" />
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">Images to PDF</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">Arrange, crop, compress & combine photos</p>
            </div>
          </button>
        </div>
      </Modal>

      {/* Document Actions Modal */}
      <Modal
        open={Boolean(actionMenuDoc)}
        onClose={() => setActionMenuDoc(null)}
        title={actionMenuDoc?.title || 'Document actions'}
        subtitle={
          actionMenuDoc
            ? `${TYPE_LABEL[actionMenuDoc.type]} · ${formatBytes(actionMenuDoc.sizeBytes)}`
            : undefined
        }
        maxWidth="max-w-sm"
      >
        {actionMenuDoc && (
          <div className="space-y-1">
            {actionMenuDoc.deletedAt ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    onRestoreDoc(actionMenuDoc.id);
                    setActionMenuDoc(null);
                  }}
                  className="flex min-h-[46px] w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/40"
                >
                  <RotateCcw className="h-4 w-4" />
                  <span>Restore document</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDeleteDoc(actionMenuDoc);
                    setActionMenuDoc(null);
                  }}
                  className="flex min-h-[46px] w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
                >
                  <Trash2 className="h-4 w-4" />
                  <span>Delete permanently</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setRenameTarget(actionMenuDoc);
                    setRenameText(actionMenuDoc.title);
                    setActionMenuDoc(null);
                  }}
                  className="flex min-h-[46px] w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-slate-800 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <FileText className="h-4 w-4" />
                  <span>Rename</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onDuplicateDoc(actionMenuDoc.id);
                    setActionMenuDoc(null);
                  }}
                  className="flex min-h-[46px] w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-slate-800 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Copy className="h-4 w-4" />
                  <span>Duplicate</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoveTarget(actionMenuDoc);
                    setActionMenuDoc(null);
                  }}
                  className="flex min-h-[46px] w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-slate-800 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <FolderInput className="h-4 w-4" />
                  <span>Move to folder</span>
                </button>
                <button
                  type="button"
                  onClick={() => void openVersionModal(actionMenuDoc)}
                  className="flex min-h-[46px] w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-slate-800 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <History className="h-4 w-4" />
                  <span>Version history</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onSoftDeleteDoc(actionMenuDoc.id);
                    setActionMenuDoc(null);
                  }}
                  className="flex min-h-[46px] w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
                >
                  <Trash2 className="h-4 w-4" />
                  <span>Move to deleted</span>
                </button>
              </>
            )}
          </div>
        )}
      </Modal>

      {/* Create Folder Modal */}
      <Modal
        open={folderModalOpen}
        onClose={() => setFolderModalOpen(false)}
        title="New Folder"
        subtitle={activeFolder ? `Inside ${activeFolder.name}` : 'At workspace root'}
        maxWidth="max-w-sm"
        footer={
          <>
            <button
              type="button"
              onClick={() => setFolderModalOpen(false)}
              className="min-h-[40px] rounded-lg px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                if (!newFolderName.trim()) return;
                onCreateFolder(newFolderName.trim(), activeNav === 'folders' ? activeFolderId : null);
                setFolderModalOpen(false);
              }}
              className="min-h-[40px] rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
            >
              Create
            </button>
          </>
        }
      >
        <input
          type="text"
          value={newFolderName}
          onChange={(e) => setNewFolderName(e.target.value)}
          placeholder="Folder name"
          autoFocus
          onKeyDown={(e) => {
            if (e.key === 'Enter' && newFolderName.trim()) {
              onCreateFolder(newFolderName.trim(), activeNav === 'folders' ? activeFolderId : null);
              setFolderModalOpen(false);
            }
          }}
          className="h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
        />
      </Modal>

      {/* Rename / Delete Folder Modal */}
      <Modal
        open={Boolean(renameFolderTarget)}
        onClose={() => setRenameFolderTarget(null)}
        title="Manage Folder"
        maxWidth="max-w-sm"
        footer={
          <>
            <button
              type="button"
              onClick={() => {
                if (renameFolderTarget) onDeleteFolder(renameFolderTarget.id);
                setRenameFolderTarget(null);
              }}
              className="mr-auto min-h-[40px] rounded-lg px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40"
            >
              Delete
            </button>
            <button
              type="button"
              onClick={() => setRenameFolderTarget(null)}
              className="min-h-[40px] rounded-lg px-4 py-2 text-sm font-medium text-slate-600 dark:text-slate-300"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                if (renameFolderTarget && newFolderName.trim()) {
                  onRenameFolder(renameFolderTarget.id, newFolderName.trim());
                }
                setRenameFolderTarget(null);
              }}
              className="min-h-[40px] rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white"
            >
              Save
            </button>
          </>
        }
      >
        <input
          type="text"
          value={newFolderName}
          onChange={(e) => setNewFolderName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && renameFolderTarget && newFolderName.trim()) {
              onRenameFolder(renameFolderTarget.id, newFolderName.trim());
              setRenameFolderTarget(null);
            }
          }}
          className="h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
        />
        <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
          Deleting a folder keeps its files safe at the workspace root.
        </p>
      </Modal>

      {/* Rename Document Modal */}
      <Modal
        open={Boolean(renameTarget)}
        onClose={() => setRenameTarget(null)}
        title="Rename Document"
        maxWidth="max-w-sm"
        footer={
          <>
            <button
              type="button"
              onClick={() => setRenameTarget(null)}
              className="min-h-[40px] rounded-lg px-4 py-2 text-sm font-medium text-slate-600 dark:text-slate-300"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                if (renameTarget && renameText.trim()) {
                  onRenameDoc(renameTarget.id, renameText.trim());
                }
                setRenameTarget(null);
              }}
              className="min-h-[40px] rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white"
            >
              Save
            </button>
          </>
        }
      >
        <input
          type="text"
          value={renameText}
          onChange={(e) => setRenameText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && renameTarget && renameText.trim()) {
              onRenameDoc(renameTarget.id, renameText.trim());
              setRenameTarget(null);
            }
          }}
          autoFocus
          className="h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
        />
      </Modal>

      {/* Move to Folder Modal */}
      <Modal
        open={Boolean(moveTarget)}
        onClose={() => setMoveTarget(null)}
        title="Move to Folder"
        subtitle={moveTarget?.title}
        maxWidth="max-w-sm"
      >
        <div className="space-y-1">
          <button
            type="button"
            onClick={() => {
              if (moveTarget) onMoveDoc(moveTarget.id, null);
              setMoveTarget(null);
            }}
            className="flex min-h-[44px] w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-slate-800 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Home className="h-4 w-4 text-slate-400" />
            <span>Workspace Root</span>
          </button>
          {folders.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => {
                if (moveTarget) onMoveDoc(moveTarget.id, f.id);
                setMoveTarget(null);
              }}
              className={`flex min-h-[44px] w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm hover:bg-slate-100 dark:hover:bg-slate-800 ${
                moveTarget?.folderId === f.id
                  ? 'font-semibold text-blue-700 dark:text-blue-400'
                  : 'text-slate-800 dark:text-slate-200'
              }`}
            >
              <Folder className="h-4 w-4 text-slate-400" />
              <span className="truncate">{f.name}</span>
            </button>
          ))}
        </div>
      </Modal>

      {/* Version History Modal */}
      <Modal
        open={Boolean(versionsTarget)}
        onClose={() => setVersionsTarget(null)}
        title="Version History"
        subtitle={versionsTarget?.title}
        maxWidth="max-w-md"
      >
        {versionList.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-500 dark:text-slate-400">
            No saved checkpoints yet. Save a checkpoint inside the editor to create a restore point.
          </p>
        ) : (
          <div className="divide-y divide-slate-200 dark:divide-slate-700">
            {versionList.map((v) => (
              <div key={v.id} className="flex items-center justify-between gap-3 py-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                    {v.label}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    {new Date(v.createdAt).toLocaleString()} · {formatBytes(v.sizeBytes)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (versionsTarget) onRestoreVersion(versionsTarget.id, v.id);
                    setVersionsTarget(null);
                  }}
                  className="min-h-[36px] rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-100 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-800 shrink-0"
                >
                  Restore
                </button>
              </div>
            ))}
          </div>
        )}
      </Modal>

      {/* Confirm Permanent Delete Modal */}
      <Modal
        open={Boolean(confirmDeleteDoc)}
        onClose={() => setConfirmDeleteDoc(null)}
        title="Delete Permanently?"
        subtitle="This removes the document and its local backup copy from this browser."
        maxWidth="max-w-sm"
        footer={
          <>
            <button
              type="button"
              onClick={() => setConfirmDeleteDoc(null)}
              className="min-h-[40px] rounded-lg px-4 py-2 text-sm font-medium text-slate-600 dark:text-slate-300"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                if (confirmDeleteDoc) onPermanentDeleteDoc(confirmDeleteDoc.id);
                setConfirmDeleteDoc(null);
              }}
              className="min-h-[40px] rounded-lg bg-red-700 px-4 py-2 text-sm font-medium text-white hover:bg-red-800"
            >
              Delete Forever
            </button>
          </>
        }
      >
        <p className="text-sm text-slate-700 dark:text-slate-300">
          Are you sure you want to permanently delete <strong>{confirmDeleteDoc?.title}</strong>?
          This action cannot be undone unless you have an exported backup archive.
        </p>
      </Modal>
    </div>
  );
};
