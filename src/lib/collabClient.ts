import { createClient } from '@liveblocks/client';
import { LiveblocksYjsProvider } from '@liveblocks/yjs';
import * as Y from 'yjs';
import { IndexeddbPersistence } from 'y-indexeddb';

export type ShareRole = 'viewer' | 'editor';

export type CollabSyncStatus =
  | 'offline'
  | 'connecting'
  | 'syncing'
  | 'synced'
  | 'error';

export interface CollabStatusResponse {
  configured: boolean;
  provider: 'liveblocks';
  freeTier?: {
    collabMinutesPerMonth: number;
    maxConcurrentPerRoom: number;
    maxStoragePerRoomMb: number;
  };
}

export interface ShareLinksResponse {
  configured: boolean;
  provider: 'liveblocks';
  docId: string;
  docTitle: string;
  roomId: string;
  version: number;
  expiresAt: number;
  viewToken: string;
  editToken: string;
}

export interface VerifyShareResponse {
  valid: boolean;
  configured?: boolean;
  docId: string;
  docTitle: string;
  roomId: string;
  role: ShareRole;
  version: number;
  expiresAt: number;
}

export interface CollabSessionInfo {
  mode: 'owner' | 'shared';
  docId: string;
  docTitle: string;
  roomId: string;
  role: ShareRole;
  token: string;
  version: number;
  expiresAt: number;
  displayName: string;
}

const DISPLAY_NAME_KEY = 'nabin_collab_display_name';

export function getSavedDisplayName(): string {
  try {
    const existing = window.localStorage.getItem(DISPLAY_NAME_KEY);
    if (existing && existing.trim()) return existing.trim().slice(0, 40);
  } catch {
    // ignore storage access issues
  }
  return 'Guest';
}

export function saveDisplayName(name: string): string {
  const clean = name.trim().slice(0, 40) || 'Guest';
  try {
    window.localStorage.setItem(DISPLAY_NAME_KEY, clean);
  } catch {
    // ignore storage access issues
  }
  return clean;
}

export function buildShareUrl(token: string): string {
  const url = new URL(window.location.origin + '/');
  url.searchParams.set('share', token);
  return url.toString();
}

export function getShareTokenFromUrl(): string | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('share')?.trim();
    return token || null;
  } catch {
    return null;
  }
}

export function clearShareTokenFromUrl(): void {
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete('share');
    window.history.replaceState({}, '', url.pathname + url.search + url.hash);
  } catch {
    // ignore
  }
}

export async function fetchCollabStatus(): Promise<CollabStatusResponse> {
  const res = await fetch('/api/collab/status', { cache: 'no-store' });
  if (!res.ok) {
    throw new Error('Could not reach collaboration server.');
  }
  return (await res.json()) as CollabStatusResponse;
}

export async function createShareLinks(params: {
  docId: string;
  docTitle: string;
  roomId?: string;
  expiresInDays?: number;
}): Promise<ShareLinksResponse> {
  const res = await fetch('/api/shares/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<ShareLinksResponse> & {
    error?: string;
  };
  if (!res.ok) {
    throw new Error(data.error || 'Unable to create share links.');
  }
  return data as ShareLinksResponse;
}

export async function verifyShareToken(token: string): Promise<VerifyShareResponse> {
  const res = await fetch(`/api/shares/verify?token=${encodeURIComponent(token)}`, {
    cache: 'no-store',
  });
  const data = (await res.json().catch(() => ({}))) as Partial<VerifyShareResponse> & {
    error?: string;
  };
  if (!res.ok || !data.valid) {
    throw new Error(data.error || 'Share link is invalid or expired.');
  }
  return data as VerifyShareResponse;
}

export async function revokeShareLinks(editToken: string): Promise<{
  revoked: boolean;
  docId: string;
  roomId: string;
  version: number;
  expiresAt: number;
  viewToken: string;
  editToken: string;
}> {
  const res = await fetch('/api/shares/revoke', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: editToken }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    revoked?: boolean;
    docId?: string;
    roomId?: string;
    version?: number;
    expiresAt?: number;
    viewToken?: string;
    editToken?: string;
    error?: string;
  };
  if (!res.ok || !data.revoked) {
    throw new Error(data.error || 'Unable to revoke share links.');
  }
  return {
    revoked: true,
    docId: data.docId!,
    roomId: data.roomId!,
    version: data.version!,
    expiresAt: data.expiresAt!,
    viewToken: data.viewToken!,
    editToken: data.editToken!,
  };
}

export interface LiveblocksYjsConnection {
  ydoc: Y.Doc;
  idbReady: Promise<void>;
  getRemoteSynced: () => boolean;
  destroy: () => void;
}

/**
 * Sets up Yjs backed by:
 * 1) y-indexeddb for immediate offline persistence & auto-merge on reconnect
 * 2) Liveblocks Yjs provider authorized server-side via /api/liveblocks-auth
 */
export function createLiveblocksYjsConnection(params: {
  roomId: string;
  token: string;
  displayName: string;
  onStatusChange: (status: CollabSyncStatus, message?: string) => void;
  onOnlineCount: (count: number) => void;
}): LiveblocksYjsConnection {
  const { roomId, token, displayName, onStatusChange, onOnlineCount } = params;
  const ydoc = new Y.Doc();
  const idb = new IndexeddbPersistence(`nabin-yjs:${roomId}`, ydoc);

  let destroyed = false;
  let remoteSynced = false;
  let leaveRoom: (() => void) | null = null;
  let provider: LiveblocksYjsProvider | null = null;
  const unsubs: Array<() => void> = [];

  const idbReady = new Promise<void>((resolve) => {
    if (idb.synced) {
      resolve();
      return;
    }
    const timer = window.setTimeout(resolve, 1500);
    idb.once('synced', () => {
      window.clearTimeout(timer);
      resolve();
    });
  });

  const startStatus = typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'connecting';
  onStatusChange(startStatus);

  const client = createClient({
    authEndpoint: async (room) => {
      const res = await fetch('/api/liveblocks-auth', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          room: room || roomId,
          token,
          displayName,
        }),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        const message = errBody.error || `Authorization failed (${res.status})`;
        if (!destroyed) {
          onStatusChange(res.status === 503 ? 'offline' : 'error', message);
        }
        return { error: 'forbidden', reason: message };
      }
      return (await res.json()) as { token: string };
    },
  });

  const entered = client.enterRoom(roomId, { initialPresence: {} });
  const room = entered.room;
  leaveRoom = entered.leave;

  provider = new LiveblocksYjsProvider(room, ydoc);

  const updateOnline = () => {
    if (destroyed) return;
    onOnlineCount(1 + room.getOthers().length);
  };
  updateOnline();

  unsubs.push(
    room.subscribe('others', () => updateOnline()),
    room.subscribe('status', (s) => {
      if (destroyed) return;
      if (s === 'connected') {
        onStatusChange(remoteSynced ? 'synced' : 'syncing');
        updateOnline();
      } else if (s === 'reconnecting' || s === 'connecting') {
        onStatusChange(navigator.onLine ? 'connecting' : 'offline');
      } else if (s === 'disconnected') {
        onStatusChange('offline');
        onOnlineCount(1);
      }
    }),
    room.subscribe('error', (err) => {
      if (destroyed) return;
      const msg = err?.message || 'Collaboration connection error';
      onStatusChange(navigator.onLine ? 'error' : 'offline', msg);
    })
  );

  const handleProviderSync = (synced: boolean) => {
    if (destroyed) return;
    remoteSynced = synced;
    if (synced) {
      onStatusChange('synced');
    } else if (navigator.onLine) {
      onStatusChange('syncing');
    } else {
      onStatusChange('offline');
    }
  };
  provider.on('synced', handleProviderSync);

  const handleOnline = () => {
    if (!destroyed) {
      onStatusChange('connecting');
      provider?.connect();
    }
  };
  const handleOffline = () => {
    if (!destroyed) {
      onStatusChange('offline');
      onOnlineCount(1);
    }
  };
  window.addEventListener('online', handleOnline);
  window.addEventListener('offline', handleOffline);

  return {
    ydoc,
    idbReady,
    getRemoteSynced: () => remoteSynced,
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      for (const unsub of unsubs) {
        try {
          unsub();
        } catch {
          // ignore
        }
      }
      try {
        provider?.off('synced', handleProviderSync);
        provider?.destroy();
      } catch {
        // ignore
      }
      try {
        leaveRoom?.();
      } catch {
        // ignore
      }
      try {
        void idb.destroy();
      } catch {
        // ignore
      }
      try {
        ydoc.destroy();
      } catch {
        // ignore
      }
    },
  };
}
