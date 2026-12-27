import React, { useRef, useState } from 'react';
import {
  ArchiveRestore,
  Download,
  FolderPlus,
  HardDrive,
  Moon,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import type { StorageQuotaInfo, ThemeMode } from '../types';
import { formatBytes, downloadBlob } from '../lib/utils';
import { exportWorkspaceBackup, restoreWorkspaceBackup } from '../lib/backupEngine';
import { requestPersistentStorage } from '../lib/db';
import { PWAInstallButton } from './ui/PWAInstallButton';

interface SettingsViewProps {
  theme: ThemeMode;
  onToggleTheme: (next: ThemeMode) => void;
  quota: StorageQuotaInfo;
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
  onRefreshData,
  onSeedBctFolders,
  onNotify,
  docCount,
  folderCount,
}) => {
  const [busy, setBusy] = useState<'backup' | 'restore' | 'persist' | null>(null);
  const restoreInputRef = useRef<HTMLInputElement>(null);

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

      {/* Appearance */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#161B22]">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">Appearance</h2>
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
              className="flex min-h-[42px] items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            >
              <ShieldCheck className="h-4 w-4" />
              <span>Request Persistent Storage</span>
            </button>
          )}
          <PWAInstallButton compact />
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
      <section className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#161B22]">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Privacy & Data Safety
        </h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Nabin Workspace operates completely locally. Your uploaded PDFs, Word documents, presentations, and images stay on this device and are never uploaded to any external server.
        </p>
      </section>
    </div>
  );
};
