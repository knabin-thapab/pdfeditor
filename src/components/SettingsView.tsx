import React, { useEffect, useRef, useState } from 'react';
import {
  ArchiveRestore,
  Download,
  FolderPlus,
  HardDrive,
  Moon,
  ShieldCheck,
  Sun,
  Trash2,
} from 'lucide-react';
import type {
  DocStorageBreakdown,
  StorageQuotaInfo,
  ThemeMode,
  TrashRetentionKey,
} from '../types';
import { TRASH_RETENTION_LABEL, downloadBlob, formatBytes } from '../lib/utils';
import { exportWorkspaceBackup, restoreWorkspaceBackup } from '../lib/backupEngine';
import {
  MAX_AUTO_VERSIONS,
  cleanupUnusedStorage,
  getDetailedStorageReport,
  getStorageBreakdown,
  requestPersistentStorage,
  type DetailedStorageReport,
} from '../lib/db';
import { PWAInstallButton } from './ui/PWAInstallButton';

interface SettingsViewProps {
  theme: ThemeMode;
  onToggleTheme: (next: ThemeMode) => void;
  quota: StorageQuotaInfo;
  trashRetention: TrashRetentionKey;
  onChangeTrashRetention: (next: TrashRetentionKey) => void;
  onRefreshData: () => Promise<void>;
  onSeedBctFolders: () => void;
  onNotify: (msg: string, type?: 'info' | 'success' | 'error') => void;
  docCount: number;
  folderCount: number;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  theme,
  onToggleTheme,
  quota,
  trashRetention,
  onChangeTrashRetention,
  onRefreshData,
  onSeedBctFolders,
  onNotify,
  docCount,
  folderCount,
}) => {
  const [busy, setBusy] = useState<'backup' | 'restore' | 'persist' | 'cleanup' | 'ocr-clean' | null>(null);
  const [breakdown, setBreakdown] = useState<{
    items: DocStorageBreakdown[];
    totalAssetBytes: number;
    dedupAssetCount: number;
    totalBlobBytes: number;
  } | null>(null);
  const [report, setReport] = useState<DetailedStorageReport | null>(null);
  const restoreInputRef = useRef<HTMLInputElement>(null);

  const loadReports = async () => {
    try {
      const [b, r] = await Promise.all([
        getStorageBreakdown(),
        getDetailedStorageReport(),
      ]);
      setBreakdown(b);
      setReport(r);
    } catch {
      // Keep UI responsive even if storage inspection fails
    }
  };

  useEffect(() => {
    void loadReports();
  }, [docCount, quota.usage]);

  const handleCleanup = async (clearOcr: boolean) => {
    setBusy(clearOcr ? 'ocr-clean' : 'cleanup');
    try {
      const res = await cleanupUnusedStorage({
        clearAppCache: !clearOcr,
        clearOcrCache: clearOcr,
        clearFontCache: false,
        clearAutoVersions: !clearOcr,
      });
      await onRefreshData();
      await loadReports();
      const parts: string[] = [];
      if (res.removedCaches > 0) parts.push(`${res.removedCaches} cache${res.removedCaches > 1 ? 's' : ''}`);
      if (res.removedOrphans > 0) parts.push(`${res.removedOrphans} unused file${res.removedOrphans > 1 ? 's' : ''}`);
      if (res.removedAutoVersions > 0) parts.push(`${res.removedAutoVersions} auto version${res.removedAutoVersions > 1 ? 's' : ''}`);
      onNotify(
        parts.length > 0
          ? `Cleaned ${parts.join(', ')}. Live documents kept safe.`
          : 'Storage is already clean. Remaining MB is reserved by your browser/OS.',
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Cleanup failed.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const handleExportBackup = async () => {
    setBusy('backup');
    try {
      const { blob, manifest } = await exportWorkspaceBackup();
      const dateStr = new Date().toISOString().slice(0, 10);
      downloadBlob(blob, `nabin-workspace-backup-${dateStr}.zip`);
      onNotify(
        `Backup exported (${manifest.documentCount} files, ${manifest.folderCount} folders).`,
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Backup export failed.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const handleRestoreFile = async (file: File) => {
    setBusy('restore');
    try {
      const res = await restoreWorkspaceBackup(file);
      await onRefreshData();
      onNotify(
        `Restored ${res.restoredDocs} documents and ${res.restoredFolders} folders safely.`,
        'success'
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Backup restore failed.', 'error');
    } finally {
      setBusy(null);
    }
  };

  const handleRequestPersist = async () => {
    setBusy('persist');
    try {
      const granted = await requestPersistentStorage();
      await onRefreshData();
      onNotify(
        granted
          ? 'Browser persistent storage granted.'
          : 'Persistent storage request was declined by the browser. Keep regular ZIP backups.',
        granted ? 'success' : 'info'
      );
    } finally {
      setBusy(null);
    }
  };

  const pct = Math.round(quota.percentUsed);

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <input
        ref={restoreInputRef}
        type="file"
        accept=".zip,application/zip"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleRestoreFile(f);
          e.target.value = '';
        }}
      />

      <div className="mb-1">
        <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">
          Settings &amp; Storage
        </h2>
        <p className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
          Manage appearance, device storage, backups, and automatic Trash cleanup.
        </p>
      </div>

      {/* Appearance */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-[#161B22]">
        <h3 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">Appearance</h3>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Choose light or dark interface contrast for comfortable reading.
        </p>
        <div className="mt-4 grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => onToggleTheme('light')}
            className={`flex min-h-[48px] items-center justify-center gap-2 rounded-lg border text-sm font-medium transition-colors ${
              theme === 'light'
                ? 'border-blue-600 bg-blue-50 text-blue-800'
                : 'border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <Sun className="h-4 w-4" />
            <span>Light</span>
          </button>
          <button
            type="button"
            onClick={() => onToggleTheme('dark')}
            className={`flex min-h-[48px] items-center justify-center gap-2 rounded-lg border text-sm font-medium transition-colors ${
              theme === 'dark'
                ? 'border-blue-500 bg-blue-950/60 text-blue-300'
                : 'border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <Moon className="h-4 w-4" />
            <span>Dark</span>
          </button>
        </div>
      </section>

      {/* Storage & Offline Safety */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#161B22]">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Offline Storage
            </h2>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Browser storage can be cleared or evicted by the OS. Export backups regularly for important files.
            </p>
          </div>
          <HardDrive className="h-5 w-5 shrink-0 text-slate-400" />
        </div>

        <div className="mt-4 space-y-2">
          <div className="flex items-center justify-between text-sm">
            <span className="text-slate-600 dark:text-slate-400">Used on this device</span>
            <span className="font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
              {formatBytes(quota.usage)}
              {quota.quota > 0 ? ` / ${formatBytes(quota.quota)}` : ''}
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800">
            <div
              className={`h-full rounded-full ${pct >= 85 ? 'bg-amber-600' : 'bg-blue-700 dark:bg-blue-500'}`}
              style={{ width: `${Math.max(pct, quota.usage > 0 ? 2 : 0)}%` }}
            />
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            {docCount} documents · {folderCount} folders ·{' '}
            {quota.opfsSupported ? 'OPFS enabled for large files' : 'IndexedDB storage active'} ·{' '}
            {quota.persisted ? 'Persistent storage granted' : 'Standard browser storage'}
          </p>
        </div>

        <div className="mt-4 flex flex-wrap gap-2.5">
          {!quota.persisted && (
            <button
              type="button"
              disabled={busy === 'persist'}
              onClick={() => void handleRequestPersist()}
              className="flex min-h-[44px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 active:scale-[0.98] disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
            >
              <ShieldCheck className="h-4 w-4" />
              <span>Request Persistent Storage</span>
            </button>
          )}
          <button
            type="button"
            disabled={busy === 'cleanup'}
            onClick={() => void handleCleanup(false)}
            className="flex min-h-[44px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 active:scale-[0.98] disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
          >
            <Trash2 className="h-4 w-4" />
            <span>{busy === 'cleanup' ? 'Cleaning...' : 'Free Up Cache & Unused Files'}</span>
          </button>
          {report && report.ocrCacheBytes > 0 && (
            <button
              type="button"
              disabled={busy === 'ocr-clean'}
              onClick={() => void handleCleanup(true)}
              className="flex min-h-[44px] items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm font-medium text-amber-900 transition-colors hover:bg-amber-100 active:scale-[0.98] disabled:opacity-60 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200"
            >
              <span>{busy === 'ocr-clean' ? 'Clearing...' : `Clear OCR Cache (${formatBytes(report.ocrCacheBytes)})`}</span>
            </button>
          )}
          <PWAInstallButton compact />
        </div>

        {/* Where the browser quota usage actually lives */}
        {report && (
          <div className="mt-4 grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-3 text-[11px] text-slate-600 dark:bg-slate-900/60 dark:text-slate-400 sm:grid-cols-3">
            <div>
              <p className="text-slate-400">App cache ({report.cacheEntryCount} files)</p>
              <p className="font-mono font-medium text-slate-900 tabular-nums dark:text-slate-100">
                {formatBytes(report.browserCacheBytes ?? report.appCacheBytes + report.ocrCacheBytes + report.fontCacheBytes)}
              </p>
            </div>
            <div>
              <p className="text-slate-400">Orphaned / leftover</p>
              <p className="font-mono font-medium text-slate-900 tabular-nums dark:text-slate-100">
                {formatBytes(report.orphanBlobBytes + report.orphanOpfsBytes + report.orphanAssetBytes)}
                {report.orphanBlobCount + report.orphanOpfsCount + report.orphanAssetCount + report.orphanVersionCount > 0
                  ? ` (${report.orphanBlobCount + report.orphanOpfsCount + report.orphanAssetCount + report.orphanVersionCount})`
                  : ''}
              </p>
            </div>
            <div>
              <p className="text-slate-400">Browser DB / OPFS</p>
              <p className="font-mono font-medium text-slate-900 tabular-nums dark:text-slate-100">
                {report.browserIdbBytes !== null || report.browserFileSystemBytes !== null
                  ? formatBytes((report.browserIdbBytes ?? 0) + (report.browserFileSystemBytes ?? 0))
                  : formatBytes(breakdown?.totalBlobBytes ?? 0)}
              </p>
            </div>
          </div>
        )}

        {/* Per-document storage breakdown */}
        {breakdown && (
          <div className="mt-5 border-t border-slate-200 pt-4 dark:border-slate-800">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                Space used per document
              </span>
              <span className="tabular-nums">
                {breakdown.dedupAssetCount} shared images ({formatBytes(breakdown.totalAssetBytes)}) · max {MAX_AUTO_VERSIONS} auto versions/doc
              </span>
            </div>
            {breakdown.items.length === 0 ? (
              <p className="mt-2 text-xs text-slate-500">No documents saved yet.</p>
            ) : (
              <div className="mt-2.5 max-h-60 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-700">
                {breakdown.items.map((item) => (
                  <div
                    key={item.docId}
                    className="flex items-center justify-between gap-3 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-slate-900 dark:text-slate-100">
                        {item.title}
                        {item.deleted ? ' (Trash)' : ''}
                      </p>
                      <p className="text-[11px] text-slate-500 tabular-nums">
                        {item.type.toUpperCase()} · {item.versionCount}{' '}
                        {item.versionCount === 1 ? 'version' : 'versions'}
                      </p>
                    </div>
                    <span className="shrink-0 font-mono font-medium tabular-nums text-slate-700 dark:text-slate-300">
                      {formatBytes(item.bytes)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Trash Auto-Empty Retention */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#161B22]">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Trash Auto-Empty
            </h2>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Deleted items are permanently removed after{' '}
              <strong>{TRASH_RETENTION_LABEL[trashRetention]}</strong> to free up device storage.
            </p>
          </div>
          <Trash2 className="h-5 w-5 shrink-0 text-slate-400" />
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {(
            [
              { key: '24h', label: '24 hours' },
              { key: '3d', label: '3 days' },
              { key: '7d', label: '7 days' },
              { key: '30d', label: '30 days' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => onChangeTrashRetention(opt.key)}
              className={`min-h-[44px] rounded-lg border px-3 text-xs font-medium transition-colors ${
                trashRetention === opt.key
                  ? 'border-blue-600 bg-blue-50 text-blue-800 dark:border-blue-500 dark:bg-blue-950/60 dark:text-blue-200'
                  : 'border-slate-200 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </section>

      {/* Backup & Restore */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#161B22]">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Backup & Restore
        </h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Exports a complete ZIP containing all documents, uploaded originals, folders, and version history. Restore never overwrites newer local edits.
        </p>
        <div className="mt-4 flex flex-wrap gap-3">
          <button
            type="button"
            disabled={busy === 'backup'}
            onClick={() => void handleExportBackup()}
            className="flex min-h-[44px] items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60"
          >
            <Download className="h-4 w-4" />
            <span>{busy === 'backup' ? 'Exporting...' : 'Export Backup ZIP'}</span>
          </button>
          <button
            type="button"
            disabled={busy === 'restore'}
            onClick={() => restoreInputRef.current?.click()}
            className="flex min-h-[44px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          >
            <ArchiveRestore className="h-4 w-4" />
            <span>{busy === 'restore' ? 'Restoring...' : 'Restore from ZIP'}</span>
          </button>
        </div>
      </section>

      {/* Study Folder Pack */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#161B22]">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Personal Study Organization
        </h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Create the optional starter folder structure: BCT First Semester (Electronics, C Programming, Workshop, Lab Reports, Assignments, Lecture Notes).
        </p>
        <button
          type="button"
          onClick={onSeedBctFolders}
          className="mt-4 flex min-h-[42px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
        >
          <FolderPlus className="h-4 w-4" />
          <span>Create BCT First Semester Folders</span>
        </button>
      </section>

      {/* Cloud privacy notice */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-[#161B22]">
        <h3 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">
          Privacy &amp; Data Safety
        </h3>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Nabin Workspace is local-first by default: PDFs, Slides, Images, and private Word documents stay on this device. Only Word documents where you explicitly create a Share link sync through Liveblocks (with View-only or Edit permissions enforced on the server).
        </p>
      </section>
    </div>
  );
};
