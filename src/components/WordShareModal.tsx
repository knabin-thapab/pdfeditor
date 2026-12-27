import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Eye,
  Link2,
  Pencil,
  RefreshCw,
  ShieldCheck,
  Users,
  WifiOff,
} from 'lucide-react';
import type { WordCollabMeta } from '../types';
import {
  buildShareUrl,
  createShareLinks,
  fetchCollabStatus,
  getSavedDisplayName,
  revokeShareLinks,
  saveDisplayName,
  type CollabStatusResponse,
} from '../lib/collabClient';
import { Modal } from './ui/Modal';

interface WordShareModalProps {
  open: boolean;
  onClose: () => void;
  docId: string;
  docTitle: string;
  collab?: WordCollabMeta;
  isSharedGuest?: boolean;
  onCollabUpdated: (next: WordCollabMeta) => void;
  onNotify: (msg: string, type?: 'info' | 'success' | 'error') => void;
}

export const WordShareModal: React.FC<WordShareModalProps> = ({
  open,
  onClose,
  docId,
  docTitle,
  collab,
  isSharedGuest = false,
  onCollabUpdated,
  onNotify,
}) => {
  const [status, setStatus] = useState<CollabStatusResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copiedRole, setCopiedRole] = useState<'viewer' | 'editor' | null>(null);
  const [displayName, setDisplayName] = useState(() => getSavedDisplayName());

  useEffect(() => {
    if (!open) return;
    setCopiedRole(null);
    setStatusError(null);
    setLoadingStatus(true);
    fetchCollabStatus()
      .then((res) => setStatus(res))
      .catch((err) => {
        setStatusError(
          err instanceof Error ? err.message : 'Unable to reach sharing server.'
        );
      })
      .finally(() => setLoadingStatus(false));
  }, [open]);

  const handleSaveName = (val: string) => {
    setDisplayName(val);
    saveDisplayName(val);
  };

  const handleCreateLinks = async () => {
    setBusy(true);
    try {
      const res = await createShareLinks({
        docId,
        docTitle,
        roomId: collab?.roomId,
        expiresInDays: 30,
      });
      onCollabUpdated({
        enabled: true,
        roomId: res.roomId,
        version: res.version,
        expiresAt: res.expiresAt,
        viewToken: res.viewToken,
        editToken: res.editToken,
      });
      onNotify('Share links ready. Live sync enabled.', 'success');
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Unable to create share links.',
        'error'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async () => {
    if (!collab?.editToken) return;
    setBusy(true);
    try {
      const res = await revokeShareLinks(collab.editToken);
      onCollabUpdated({
        enabled: true,
        roomId: res.roomId,
        version: res.version,
        expiresAt: res.expiresAt,
        viewToken: res.viewToken,
        editToken: res.editToken,
      });
      onNotify('Old links revoked. Fresh share links created.', 'success');
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Unable to revoke old links.',
        'error'
      );
    } finally {
      setBusy(false);
    }
  };

  const copyLink = async (token: string, role: 'viewer' | 'editor') => {
    const url = buildShareUrl(token);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedRole(role);
      onNotify(
        role === 'viewer' ? 'View-only link copied.' : 'Edit link copied.',
        'success'
      );
      window.setTimeout(() => setCopiedRole(null), 1800);
    } catch {
      onNotify('Could not copy automatically. Select and copy the link.', 'info');
    }
  };

  const configured = Boolean(status?.configured);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Share Word Document"
      subtitle="Liveblocks + Yjs real-time sync with offline recovery"
      maxWidth="max-w-md"
      footer={
        <button
          type="button"
          onClick={onClose}
          className="min-h-[40px] rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white dark:bg-slate-100 dark:text-slate-900"
        >
          Done
        </button>
      }
    >
      <div className="space-y-4 text-sm">
        {/* Display Name */}
        <div>
          <label className="text-xs font-medium text-slate-600 dark:text-slate-400">
            Your display name
          </label>
          <input
            type="text"
            value={displayName}
            maxLength={40}
            onChange={(e) => handleSaveName(e.target.value)}
            placeholder="Your name"
            className="mt-1 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          />
        </div>

        {/* Status Check */}
        {loadingStatus ? (
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-900/60 dark:text-slate-300">
            Checking Liveblocks server configuration...
          </div>
        ) : statusError ? (
          <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200">
            <WifiOff className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-semibold">Offline or server unavailable</p>
              <p className="mt-0.5">
                Offline editing still works on this device. Connect to the server to create or
                manage share links.
              </p>
            </div>
          </div>
        ) : !configured ? (
          <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="space-y-1.5">
              <p className="font-semibold">Server setup needed: LIVEBLOCKS_SECRET_KEY</p>
              <p>
                For security, secret keys are never entered in the app UI. Add{' '}
                <code className="rounded bg-amber-100 px-1 py-0.5 font-mono text-[11px] dark:bg-amber-900/70">
                  LIVEBLOCKS_SECRET_KEY
                </code>{' '}
                in your platform <strong>Secrets / Environment Variables</strong> panel (or server{' '}
                <code className="rounded bg-amber-100 px-1 py-0.5 font-mono text-[11px] dark:bg-amber-900/70">
                  .env
                </code>
                ), then restart the server.
              </p>
              <p className="text-[11px] opacity-80">
                Until then, your Word document continues saving locally and works offline.
              </p>
            </div>
          </div>
        ) : isSharedGuest ? (
          <div className="flex items-start gap-2.5 rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs text-blue-900 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-200">
            <Users className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p className="font-semibold">Opened via shared link</p>
              <p className="mt-0.5">
                Only the document owner can generate or revoke access links. Offline changes stay
                saved locally and sync back when online.
              </p>
            </div>
          </div>
        ) : !collab?.enabled ? (
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-700 dark:bg-slate-900/50">
            <div className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-300">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-blue-700 dark:text-blue-400" />
              <p>
                Creates separate <strong>View only</strong> and <strong>Can edit</strong> links.
                Permissions are enforced on the Liveblocks server via signed tokens — viewers
                cannot write even if they modify client code.
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleCreateLinks()}
              className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-60"
            >
              <Link2 className="h-4 w-4" />
              <span>{busy ? 'Creating links...' : 'Create Share Links'}</span>
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {/* View-only link */}
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-900/60">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100">
                  <Eye className="h-3.5 w-3.5 text-emerald-600" />
                  <span>View only (server read-only)</span>
                </span>
                <button
                  type="button"
                  onClick={() => void copyLink(collab.viewToken, 'viewer')}
                  className="flex min-h-[34px] items-center gap-1 rounded-lg bg-white px-2.5 text-xs font-medium text-slate-800 ring-1 ring-slate-300 hover:bg-slate-100 dark:bg-slate-800 dark:text-slate-100 dark:ring-slate-600"
                >
                  {copiedRole === 'viewer' ? (
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copiedRole === 'viewer' ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <input
                type="text"
                readOnly
                value={buildShareUrl(collab.viewToken)}
                onFocus={(e) => e.currentTarget.select()}
                aria-label="View-only share link"
                className="mt-2 h-9 w-full truncate rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-[11px] text-slate-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300"
              />
            </div>

            {/* Edit link */}
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-900/60">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100">
                  <Pencil className="h-3.5 w-3.5 text-blue-600" />
                  <span>Can edit (live co-editing)</span>
                </span>
                <button
                  type="button"
                  onClick={() => void copyLink(collab.editToken, 'editor')}
                  className="flex min-h-[34px] items-center gap-1 rounded-lg bg-blue-700 px-2.5 text-xs font-medium text-white hover:bg-blue-800"
                >
                  {copiedRole === 'editor' ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  <span>{copiedRole === 'editor' ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
              <input
                type="text"
                readOnly
                value={buildShareUrl(collab.editToken)}
                onFocus={(e) => e.currentTarget.select()}
                aria-label="Edit share link"
                className="mt-2 h-9 w-full truncate rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-[11px] text-slate-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300"
              />
            </div>

            {/* Revoke / rotate */}
            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                Room v{collab.version} · expires{' '}
                {new Date(collab.expiresAt).toLocaleDateString()}
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleRevoke()}
                className="flex min-h-[36px] items-center gap-1.5 rounded-lg border border-red-200 px-2.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-60 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950/40"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                <span>Revoke old links</span>
              </button>
            </div>
          </div>
        )}

        <div className="flex items-start gap-2 rounded-lg bg-slate-100 px-3 py-2 text-[11px] text-slate-600 dark:bg-slate-800/70 dark:text-slate-300">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" />
          <span>
            Liveblocks Free tier: 3,000 collab mins/mo · max 10 online users/room · 10 MB/room.
            Offline edits stay in IndexedDB and sync automatically on reconnect. Revocation list is
            kept in server memory (resets on restart).
          </span>
        </div>
      </div>
    </Modal>
  );
};
