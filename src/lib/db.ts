import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type {
  DocEditorState,
  DocStorageBreakdown,
  DocumentRecord,
  StorageQuotaInfo,
  TrashRetentionKey,
  VersionSnapshot,
  WorkspaceFolder,
} from '../types';
import {
  collectAssetRefsFromValue,
  dehydrateImagesDeep,
  hydrateImagesDeep,
} from './assetDedup';
import {
  TRASH_RETENTION_MS,
  estimateJsonBytes,
  isQuotaExceededError,
  uid,
} from './utils';

const DB_NAME = 'nabin_workspace_db';
const DB_VERSION = 2;
const OPFS_THRESHOLD_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_AUTO_VERSIONS = 5;
export const MAX_MANUAL_VERSIONS = 15;

interface NabinDBSchema extends DBSchema {
  documents: {
    key: string;
    value: DocumentRecord;
    indexes: { 'by-updated': number; 'by-folder': string; 'by-type': string };
  };
  folders: {
    key: string;
    value: WorkspaceFolder;
    indexes: { 'by-parent': string };
  };
  blobs: {
    key: string;
    value: {
      key: string;
      blob: Blob;
      storage: 'idb' | 'opfs';
      opfsName?: string;
      sizeBytes: number;
      createdAt: number;
    };
  };
  assets: {
    key: string;
    value: {
      hash: string;
      dataUrl: string;
      sizeBytes: number;
      createdAt: number;
    };
  };
  versions: {
    key: string;
    value: VersionSnapshot;
    indexes: { 'by-doc': string };
  };
  settings: {
    key: string;
    value: { key: string; value: unknown };
  };
}

let dbPromise: Promise<IDBPDatabase<NabinDBSchema>> | null = null;
// Lightweight in-memory read cache so hydrating images across docs/versions is instant
const assetMemoryCache = new Map<string, string>();

export function getDB(): Promise<IDBPDatabase<NabinDBSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<NabinDBSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('documents')) {
          const docs = db.createObjectStore('documents', { keyPath: 'id' });
          docs.createIndex('by-updated', 'updatedAt');
          docs.createIndex('by-folder', 'folderId');
          docs.createIndex('by-type', 'type');
        }
        if (!db.objectStoreNames.contains('folders')) {
          const folders = db.createObjectStore('folders', { keyPath: 'id' });
          folders.createIndex('by-parent', 'parentId');
        }
        if (!db.objectStoreNames.contains('blobs')) {
          db.createObjectStore('blobs', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('assets')) {
          db.createObjectStore('assets', { keyPath: 'hash' });
        }
        if (!db.objectStoreNames.contains('versions')) {
          const versions = db.createObjectStore('versions', { keyPath: 'id' });
          versions.createIndex('by-doc', 'docId');
        }
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'key' });
        }
      },
    });
  }
  return dbPromise;
}

export function isOpfsSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.storage && 'getDirectory' in navigator.storage)
  );
}

async function writeOpfsBlob(fileName: string, blob: Blob): Promise<void> {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('nabin-files', { create: true });
  const handle = await dir.getFileHandle(fileName, { create: true });
  const writable = await handle.createWritable();
  await writable.write(blob);
  await writable.close();
}

async function readOpfsBlob(fileName: string): Promise<Blob | null> {
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('nabin-files', { create: false });
    const handle = await dir.getFileHandle(fileName, { create: false });
    return await handle.getFile();
  } catch {
    return null;
  }
}

async function deleteOpfsBlob(fileName: string): Promise<void> {
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('nabin-files', { create: false });
    await dir.removeEntry(fileName);
  } catch {
    // Ignore if already absent
  }
}

// --- Deduplicated Image Assets ---
export async function storeAssetOnce(hash: string, dataUrl: string): Promise<void> {
  const db = await getDB();
  assetMemoryCache.set(hash, dataUrl);
  const existing = await db.get('assets', hash);
  if (existing) return;
  const sizeBytes = Math.round((dataUrl.length * 3) / 4);
  await db.put('assets', {
    hash,
    dataUrl,
    sizeBytes,
    createdAt: Date.now(),
  });
}

export async function loadAsset(hash: string): Promise<string | null> {
  const cached = assetMemoryCache.get(hash);
  if (cached) return cached;
  const db = await getDB();
  const rec = await db.get('assets', hash);
  if (!rec) return null;
  assetMemoryCache.set(hash, rec.dataUrl);
  return rec.dataUrl;
}

/** Deletes any deduplicated image assets not referenced by any document or version snapshot. */
export async function garbageCollectAssets(): Promise<number> {
  const db = await getDB();
  const [docs, versions, allAssetKeys] = await Promise.all([
    db.getAll('documents'),
    db.getAll('versions'),
    db.getAllKeys('assets'),
  ]);

  const liveRefs = new Set<string>();
  for (const d of docs) {
    if (d.state) collectAssetRefsFromValue(d.state, liveRefs);
    if (d.thumbnailDataUrl) collectAssetRefsFromValue(d.thumbnailDataUrl, liveRefs);
  }
  for (const v of versions) {
    collectAssetRefsFromValue(v.state, liveRefs);
  }

  const orphans = (allAssetKeys as string[]).filter((h) => !liveRefs.has(h));
  if (orphans.length === 0) return 0;

  const tx = db.transaction('assets', 'readwrite');
  for (const h of orphans) {
    await tx.objectStore('assets').delete(h);
    assetMemoryCache.delete(h);
  }
  await tx.done;
  return orphans.length;
}

/** Attempts to reclaim space by trimming oldest auto versions and unreferenced assets. */
export async function reclaimStorageSpace(): Promise<{ removedVersions: number; removedAssets: number }> {
  const db = await getDB();
  const allVersions = await db.getAll('versions');
  const autoVersions = allVersions
    .filter((v) => v.isAuto)
    .sort((a, b) => a.createdAt - b.createdAt);

  // Drop the oldest half of auto versions (at least 1 if any exist)
  const dropCount = autoVersions.length > 0 ? Math.max(1, Math.ceil(autoVersions.length / 2)) : 0;
  if (dropCount > 0) {
    const toDrop = autoVersions.slice(0, dropCount);
    const tx = db.transaction('versions', 'readwrite');
    for (const v of toDrop) {
      await tx.objectStore('versions').delete(v.id);
    }
    await tx.done;
  }

  const removedAssets = await garbageCollectAssets();
  return { removedVersions: dropCount, removedAssets };
}

async function runWithQuotaRecovery<T>(op: () => Promise<T>): Promise<T> {
  try {
    return await op();
  } catch (err) {
    if (!isQuotaExceededError(err)) throw err;
    // Try reclaiming space from old auto versions & orphaned assets, then retry once
    try {
      await reclaimStorageSpace();
      return await op();
    } catch (retryErr) {
      if (isQuotaExceededError(retryErr)) {
        const quotaErr = new Error(
          'Browser storage is full. Your unsaved edits are safe in memory — export a copy or delete old files to free space.'
        );
        quotaErr.name = 'QuotaExceededError';
        throw quotaErr;
      }
      throw retryErr;
    }
  }
}

export async function saveBlob(key: string, blob: Blob): Promise<'idb' | 'opfs'> {
  return runWithQuotaRecovery(async () => {
    const db = await getDB();
    let storage: 'idb' | 'opfs' = 'idb';
    let opfsName: string | undefined;

    if (blob.size >= OPFS_THRESHOLD_BYTES && isOpfsSupported()) {
      try {
        opfsName = `${key.replace(/[^a-zA-Z0-9_-]/g, '_')}.bin`;
        await writeOpfsBlob(opfsName, blob);
        storage = 'opfs';
        await db.put('blobs', {
          key,
          blob: new Blob([]),
          storage: 'opfs',
          opfsName,
          sizeBytes: blob.size,
          createdAt: Date.now(),
        });
        return storage;
      } catch {
        storage = 'idb';
        opfsName = undefined;
      }
    }

    await db.put('blobs', {
      key,
      blob,
      storage: 'idb',
      sizeBytes: blob.size,
      createdAt: Date.now(),
    });
    return storage;
  });
}

export async function loadBlob(key: string): Promise<Blob | null> {
  const db = await getDB();
  const entry = await db.get('blobs', key);
  if (!entry) return null;
  if (entry.storage === 'opfs' && entry.opfsName && isOpfsSupported()) {
    const opfsBlob = await readOpfsBlob(entry.opfsName);
    if (opfsBlob) return opfsBlob;
  }
  return entry.blob.size > 0 ? entry.blob : null;
}

export async function deleteBlob(key: string): Promise<void> {
  const db = await getDB();
  const entry = await db.get('blobs', key);
  if (entry?.storage === 'opfs' && entry.opfsName && isOpfsSupported()) {
    await deleteOpfsBlob(entry.opfsName);
  }
  await db.delete('blobs', key);
}

export async function getAllBlobKeys(): Promise<string[]> {
  const db = await getDB();
  return (await db.getAllKeys('blobs')) as string[];
}

async function computeExactDocBytes(
  db: IDBPDatabase<NabinDBSchema>,
  storedDoc: DocumentRecord
): Promise<number> {
  let total = estimateJsonBytes(storedDoc.state || {});
  if (storedDoc.thumbnailDataUrl) {
    total += Math.round((storedDoc.thumbnailDataUrl.length * 3) / 4);
  }
  if (storedDoc.originalBlobKey) {
    const b = await db.get('blobs', storedDoc.originalBlobKey);
    if (b) total += b.sizeBytes;
  }
  const pdfState = storedDoc.state as { extraBlobIds?: string[] } | undefined;
  if (pdfState?.extraBlobIds) {
    for (const bid of pdfState.extraBlobIds) {
      const b = await db.get('blobs', bid);
      if (b) total += b.sizeBytes;
    }
  }
  if (storedDoc.state) {
    const refs = collectAssetRefsFromValue(storedDoc.state);
    for (const h of refs) {
      const a = await db.get('assets', h);
      if (a) total += a.sizeBytes;
    }
  }
  return total;
}

// --- Documents ---
export async function listDocuments(): Promise<DocumentRecord[]> {
  const db = await getDB();
  const all = await db.getAll('documents');
  const hydrated = await Promise.all(
    all.map(async (d) => ({
      ...d,
      state: d.state ? await hydrateImagesDeep(d.state, loadAsset) : undefined,
      thumbnailDataUrl: d.thumbnailDataUrl
        ? await hydrateImagesDeep(d.thumbnailDataUrl, loadAsset)
        : undefined,
    }))
  );
  return hydrated.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getDocument(id: string): Promise<DocumentRecord | undefined> {
  const db = await getDB();
  const d = await db.get('documents', id);
  if (!d) return undefined;
  return {
    ...d,
    state: d.state ? await hydrateImagesDeep(d.state, loadAsset) : undefined,
    thumbnailDataUrl: d.thumbnailDataUrl
      ? await hydrateImagesDeep(d.thumbnailDataUrl, loadAsset)
      : undefined,
  };
}

export async function saveDocument(doc: DocumentRecord): Promise<DocumentRecord> {
  return runWithQuotaRecovery(async () => {
    const db = await getDB();
    // Deduplicate embedded images into content-addressed `assets` store before writing
    const dehydratedState = doc.state
      ? await dehydrateImagesDeep(doc.state, storeAssetOnce)
      : undefined;
    const dehydratedThumb = doc.thumbnailDataUrl
      ? await dehydrateImagesDeep(doc.thumbnailDataUrl, storeAssetOnce)
      : undefined;

    const recordToStore: DocumentRecord = {
      ...doc,
      state: dehydratedState,
      thumbnailDataUrl: dehydratedThumb,
    };
    const exactBytes = await computeExactDocBytes(db, recordToStore);
    recordToStore.sizeBytes = exactBytes;

    await db.put('documents', recordToStore);
    // Return hydrated version with updated exact sizeBytes so callers keep live UI state intact
    return { ...doc, sizeBytes: exactBytes };
  });
}

export async function permanentlyDeleteDocument(id: string): Promise<void> {
  const db = await getDB();
  const doc = await db.get('documents', id);
  if (doc) {
    if (doc.originalBlobKey) await deleteBlob(doc.originalBlobKey);
    const pdfState = doc.state as { extraBlobIds?: string[] } | undefined;
    if (pdfState?.extraBlobIds) {
      for (const bid of pdfState.extraBlobIds) {
        await deleteBlob(bid);
      }
    }
  }
  const versions = await db.getAllFromIndex('versions', 'by-doc', id);
  const tx = db.transaction(['documents', 'versions'], 'readwrite');
  for (const v of versions) {
    await tx.objectStore('versions').delete(v.id);
  }
  await tx.objectStore('documents').delete(id);
  await tx.done;

  await garbageCollectAssets();
}

/** Permanently removes trashed documents older than the configured retention period. */
export async function purgeExpiredTrash(retentionKey: TrashRetentionKey): Promise<number> {
  const db = await getDB();
  const maxAgeMs = TRASH_RETENTION_MS[retentionKey] ?? TRASH_RETENTION_MS['30d'];
  const now = Date.now();
  const allDocs = await db.getAll('documents');
  const expired = allDocs.filter((d) => d.deletedAt !== null && now - d.deletedAt >= maxAgeMs);
  for (const d of expired) {
    await permanentlyDeleteDocument(d.id);
  }
  return expired.length;
}

// --- Folders ---
export async function listFolders(): Promise<WorkspaceFolder[]> {
  const db = await getDB();
  const all = await db.getAll('folders');
  return all.sort((a, b) => a.name.localeCompare(b.name));
}

export async function saveFolder(folder: WorkspaceFolder): Promise<WorkspaceFolder> {
  const db = await getDB();
  await db.put('folders', folder);
  return folder;
}

export async function deleteFolder(folderId: string): Promise<void> {
  const db = await getDB();
  const allFolders = await db.getAll('folders');
  const toDelete = new Set<string>([folderId]);
  let added = true;
  while (added) {
    added = false;
    for (const f of allFolders) {
      if (f.parentId && toDelete.has(f.parentId) && !toDelete.has(f.id)) {
        toDelete.add(f.id);
        added = true;
      }
    }
  }

  const allDocs = await db.getAll('documents');
  const tx = db.transaction(['folders', 'documents'], 'readwrite');
  for (const fid of toDelete) {
    await tx.objectStore('folders').delete(fid);
  }
  for (const doc of allDocs) {
    if (doc.folderId && toDelete.has(doc.folderId)) {
      await tx.objectStore('documents').put({ ...doc, folderId: null, updatedAt: Date.now() });
    }
  }
  await tx.done;
}

export async function createBctStarterFolders(): Promise<WorkspaceFolder[]> {
  const existing = await listFolders();
  const rootName = 'BCT First Semester';
  let root = existing.find((f) => f.parentId === null && f.name === rootName);
  const created: WorkspaceFolder[] = [];
  const now = Date.now();

  if (!root) {
    root = {
      id: uid('fld'),
      name: rootName,
      parentId: null,
      createdAt: now,
      updatedAt: now,
    };
    await saveFolder(root);
    created.push(root);
  }

  const subNames = [
    'Electronics',
    'C Programming',
    'Workshop',
    'Lab Reports',
    'Assignments',
    'Lecture Notes',
  ];

  for (const name of subNames) {
    const exists = existing.some((f) => f.parentId === root!.id && f.name === name);
    if (!exists) {
      const sub: WorkspaceFolder = {
        id: uid('fld'),
        name,
        parentId: root.id,
        createdAt: now,
        updatedAt: now,
      };
      await saveFolder(sub);
      created.push(sub);
    }
  }
  return created;
}

// --- Version History (deduplicated image refs + max 5 auto versions) ---
export async function saveVersionSnapshot(
  docId: string,
  state: DocEditorState,
  label: string,
  isAuto = false
): Promise<VersionSnapshot> {
  return runWithQuotaRecovery(async () => {
    const db = await getDB();
    // Deduplicate embedded images into shared `assets` store so versions only store references
    const dehydratedState = await dehydrateImagesDeep(state, storeAssetOnce);

    const snapshot: VersionSnapshot = {
      id: uid('ver'),
      docId,
      label,
      createdAt: Date.now(),
      state: dehydratedState,
      sizeBytes: estimateJsonBytes(dehydratedState),
      isAuto,
    };
    await db.put('versions', snapshot);

    const existing = await db.getAllFromIndex('versions', 'by-doc', docId);
    const autoList = existing
      .filter((v) => v.isAuto)
      .sort((a, b) => a.createdAt - b.createdAt);
    const manualList = existing
      .filter((v) => !v.isAuto)
      .sort((a, b) => a.createdAt - b.createdAt);

    const toDelete: VersionSnapshot[] = [];
    if (autoList.length > MAX_AUTO_VERSIONS) {
      toDelete.push(...autoList.slice(0, autoList.length - MAX_AUTO_VERSIONS));
    }
    if (manualList.length > MAX_MANUAL_VERSIONS) {
      toDelete.push(...manualList.slice(0, manualList.length - MAX_MANUAL_VERSIONS));
    }

    if (toDelete.length > 0) {
      const tx = db.transaction('versions', 'readwrite');
      for (const e of toDelete) {
        await tx.objectStore('versions').delete(e.id);
      }
      await tx.done;
      await garbageCollectAssets();
    }

    const nextCount = existing.length - toDelete.length;
    const doc = await db.get('documents', docId);
    if (doc) {
      await db.put('documents', { ...doc, versionCount: nextCount });
    }
    return snapshot;
  });
}

export async function listVersions(docId: string): Promise<VersionSnapshot[]> {
  const db = await getDB();
  const all = await db.getAllFromIndex('versions', 'by-doc', docId);
  return all.sort((a, b) => b.createdAt - a.createdAt);
}

export async function listAllVersions(): Promise<VersionSnapshot[]> {
  const db = await getDB();
  return db.getAll('versions');
}

export async function restoreVersionSnapshot(
  docId: string,
  versionId: string
): Promise<DocEditorState | null> {
  const db = await getDB();
  const ver = await db.get('versions', versionId);
  if (!ver || ver.docId !== docId) return null;
  const doc = await db.get('documents', docId);
  if (doc) {
    await db.put('documents', {
      ...doc,
      state: structuredClone(ver.state),
      updatedAt: Date.now(),
      hasLocalChanges: true,
    });
  }
  return hydrateImagesDeep(ver.state, loadAsset);
}

// --- Per-Document Storage Breakdown ---
export async function getStorageBreakdown(): Promise<{
  items: DocStorageBreakdown[];
  totalAssetBytes: number;
  dedupAssetCount: number;
  totalBlobBytes: number;
}> {
  const db = await getDB();
  const [docs, versions, assets, blobs] = await Promise.all([
    db.getAll('documents'),
    db.getAll('versions'),
    db.getAll('assets'),
    db.getAll('blobs'),
  ]);

  const assetSizeMap = new Map(assets.map((a) => [a.hash, a.sizeBytes]));
  const blobSizeMap = new Map(blobs.map((b) => [b.key, b.sizeBytes]));
  const versionsByDoc = new Map<string, VersionSnapshot[]>();
  for (const v of versions) {
    const arr = versionsByDoc.get(v.docId) || [];
    arr.push(v);
    versionsByDoc.set(v.docId, arr);
  }

  const items: DocStorageBreakdown[] = docs.map((d) => {
    const docVersions = versionsByDoc.get(d.id) || [];
    let bytes = estimateJsonBytes(d.state || {});
    if (d.thumbnailDataUrl) bytes += Math.round((d.thumbnailDataUrl.length * 3) / 4);
    if (d.originalBlobKey) bytes += blobSizeMap.get(d.originalBlobKey) || 0;
    const pdfState = d.state as { extraBlobIds?: string[] } | undefined;
    if (pdfState?.extraBlobIds) {
      for (const bid of pdfState.extraBlobIds) bytes += blobSizeMap.get(bid) || 0;
    }
    const refs = new Set<string>();
    if (d.state) collectAssetRefsFromValue(d.state, refs);
    for (const v of docVersions) {
      bytes += v.sizeBytes || 0;
      collectAssetRefsFromValue(v.state, refs);
    }
    for (const h of refs) bytes += assetSizeMap.get(h) || 0;

    return {
      docId: d.id,
      title: d.title,
      type: d.type,
      bytes,
      versionCount: docVersions.length,
      deleted: Boolean(d.deletedAt),
    };
  });

  items.sort((a, b) => b.bytes - a.bytes);

  return {
    items,
    totalAssetBytes: assets.reduce((sum, a) => sum + a.sizeBytes, 0),
    dedupAssetCount: assets.length,
    totalBlobBytes: blobs.reduce((sum, b) => sum + b.sizeBytes, 0),
  };
}

// --- Settings ---
export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const db = await getDB();
  const rec = await db.get('settings', key);
  return rec ? (rec.value as T) : fallback;
}

export async function setSetting<T>(key: string, value: T): Promise<void> {
  const db = await getDB();
  await db.put('settings', { key, value });
}

// --- Storage Quota ---
export async function getStorageQuotaInfo(): Promise<StorageQuotaInfo> {
  let usage = 0;
  let quota = 0;
  let persisted = false;
  if (typeof navigator !== 'undefined' && navigator.storage) {
    try {
      if (navigator.storage.estimate) {
        const est = await navigator.storage.estimate();
        usage = est.usage ?? 0;
        quota = est.quota ?? 0;
      }
      if (navigator.storage.persisted) {
        persisted = await navigator.storage.persisted();
      }
    } catch {
      // Ignore quota estimation failure
    }
  }
  const percentUsed = quota > 0 ? Math.min(100, (usage / quota) * 100) : 0;
  return {
    usage,
    quota,
    percentUsed,
    opfsSupported: isOpfsSupported(),
    persisted,
  };
}

export async function requestPersistentStorage(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
    try {
      return await navigator.storage.persist();
    } catch {
      return false;
    }
  }
  return false;
}

export interface DetailedStorageReport {
  appCacheBytes: number;
  ocrCacheBytes: number;
  fontCacheBytes: number;
  cacheEntryCount: number;
  orphanBlobCount: number;
  orphanBlobBytes: number;
  orphanOpfsCount: number;
  orphanOpfsBytes: number;
  orphanVersionCount: number;
  orphanAssetCount: number;
  orphanAssetBytes: number;
  browserCacheBytes: number | null;
  browserIdbBytes: number | null;
  browserFileSystemBytes: number | null;
}

async function measureCacheBytes(cacheName: string): Promise<{ bytes: number; count: number }> {
  if (typeof caches === 'undefined') return { bytes: 0, count: 0 };
  try {
    const cache = await caches.open(cacheName);
    const reqs = await cache.keys();
    let bytes = 0;
    for (const req of reqs) {
      const res = await cache.match(req);
      if (!res) continue;
      const cl = Number(res.headers.get('content-length') || 0);
      if (cl > 0) {
        bytes += cl;
      } else {
        try {
          const blob = await res.clone().blob();
          bytes += blob.size;
        } catch {
          // Opaque response size unavailable
        }
      }
    }
    return { bytes, count: reqs.length };
  } catch {
    return { bytes: 0, count: 0 };
  }
}

async function getLiveRefsAndOpfsNames(db: IDBPDatabase<NabinDBSchema>) {
  const [docs, blobs, versions, assets] = await Promise.all([
    db.getAll('documents'),
    db.getAll('blobs'),
    db.getAll('versions'),
    db.getAll('assets'),
  ]);

  const liveDocIds = new Set(docs.map((d) => d.id));
  const liveBlobKeys = new Set<string>();
  const liveAssetRefs = new Set<string>();

  for (const d of docs) {
    if (d.originalBlobKey) liveBlobKeys.add(d.originalBlobKey);
    const pdfState = d.state as { extraBlobIds?: string[] } | undefined;
    if (pdfState?.extraBlobIds) {
      for (const bid of pdfState.extraBlobIds) liveBlobKeys.add(bid);
    }
    if (d.state) collectAssetRefsFromValue(d.state, liveAssetRefs);
    if (d.thumbnailDataUrl) collectAssetRefsFromValue(d.thumbnailDataUrl, liveAssetRefs);
  }
  const liveVersions = versions.filter((v) => liveDocIds.has(v.docId));
  for (const v of liveVersions) {
    collectAssetRefsFromValue(v.state, liveAssetRefs);
  }

  const liveOpfsNames = new Set(
    blobs
      .filter((b) => liveBlobKeys.has(b.key) && b.storage === 'opfs' && b.opfsName)
      .map((b) => b.opfsName!)
  );

  return { docs, blobs, versions, assets, liveDocIds, liveBlobKeys, liveAssetRefs, liveOpfsNames };
}

async function scanOpfsDirectory(): Promise<Array<{ name: string; size: number }>> {
  if (!isOpfsSupported()) return [];
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle('nabin-files', { create: false });
    const out: Array<{ name: string; size: number }> = [];
    const iterable = dir as unknown as {
      entries?: () => AsyncIterable<[string, FileSystemHandle]>;
    };
    if (typeof iterable.entries !== 'function') return [];
    for await (const [name, handle] of iterable.entries()) {
      if (handle.kind === 'file') {
        try {
          const f = await (handle as FileSystemFileHandle).getFile();
          out.push({ name, size: f.size });
        } catch {
          out.push({ name, size: 0 });
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

export async function getDetailedStorageReport(): Promise<DetailedStorageReport> {
  const db = await getDB();
  const [{ blobs, versions, assets, liveDocIds, liveBlobKeys, liveAssetRefs, liveOpfsNames }, opfsFiles] =
    await Promise.all([getLiveRefsAndOpfsNames(db), scanOpfsDirectory()]);

  const orphanBlobs = blobs.filter((b) => !liveBlobKeys.has(b.key));
  const orphanVersions = versions.filter((v) => !liveDocIds.has(v.docId));
  const orphanAssets = assets.filter((a) => !liveAssetRefs.has(a.hash));
  const orphanOpfs = opfsFiles.filter((f) => !liveOpfsNames.has(f.name));

  let appCacheBytes = 0;
  let ocrCacheBytes = 0;
  let fontCacheBytes = 0;
  let cacheEntryCount = 0;

  if (typeof caches !== 'undefined') {
    try {
      const keys = await caches.keys();
      for (const k of keys) {
        const res = await measureCacheBytes(k);
        cacheEntryCount += res.count;
        if (k.includes('ocr')) ocrCacheBytes += res.bytes;
        else if (k.includes('font')) fontCacheBytes += res.bytes;
        else appCacheBytes += res.bytes;
      }
    } catch {
      // Ignore cache API errors
    }
  }

  let browserCacheBytes: number | null = null;
  let browserIdbBytes: number | null = null;
  let browserFileSystemBytes: number | null = null;
  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    try {
      const est = (await navigator.storage.estimate()) as StorageEstimate & {
        usageDetails?: Record<string, number>;
      };
      if (est.usageDetails) {
        if (typeof est.usageDetails.caches === 'number') browserCacheBytes = est.usageDetails.caches;
        if (typeof est.usageDetails.indexedDB === 'number') browserIdbBytes = est.usageDetails.indexedDB;
        if (typeof est.usageDetails.fileSystem === 'number') {
          browserFileSystemBytes = est.usageDetails.fileSystem;
        }
      }
    } catch {
      // Ignore
    }
  }

  return {
    appCacheBytes,
    ocrCacheBytes,
    fontCacheBytes,
    cacheEntryCount,
    orphanBlobCount: orphanBlobs.length,
    orphanBlobBytes: orphanBlobs.reduce((s, b) => s + (b.sizeBytes || 0), 0),
    orphanOpfsCount: orphanOpfs.length,
    orphanOpfsBytes: orphanOpfs.reduce((s, f) => s + f.size, 0),
    orphanVersionCount: orphanVersions.length,
    orphanAssetCount: orphanAssets.length,
    orphanAssetBytes: orphanAssets.reduce((s, a) => s + (a.sizeBytes || 0), 0),
    browserCacheBytes,
    browserIdbBytes,
    browserFileSystemBytes,
  };
}

/**
 * Safely deletes ONLY orphaned files/caches/versions — live documents & folders are untouched.
 */
export async function cleanupUnusedStorage(options: {
  clearAppCache?: boolean;
  clearOcrCache?: boolean;
  clearFontCache?: boolean;
  clearAutoVersions?: boolean;
}): Promise<{
  removedOrphans: number;
  removedAutoVersions: number;
  removedCaches: number;
}> {
  const db = await getDB();
  let removedOrphans = 0;
  let removedAutoVersions = 0;
  let removedCaches = 0;

  // 1. Delete orphaned versions (and optionally auto-saved versions)
  const { blobs, versions, liveDocIds, liveBlobKeys, liveOpfsNames } = await getLiveRefsAndOpfsNames(db);
  const versionsToDelete = versions.filter(
    (v) => !liveDocIds.has(v.docId) || (options.clearAutoVersions && v.isAuto)
  );
  if (versionsToDelete.length > 0) {
    const tx = db.transaction('versions', 'readwrite');
    for (const v of versionsToDelete) {
      await tx.objectStore('versions').delete(v.id);
      if (!liveDocIds.has(v.docId)) removedOrphans++;
      else removedAutoVersions++;
    }
    await tx.done;
  }

  // 2. Delete orphaned blobs (and their OPFS files)
  const orphanBlobs = blobs.filter((b) => !liveBlobKeys.has(b.key));
  for (const b of orphanBlobs) {
    await deleteBlob(b.key);
    removedOrphans++;
  }

  // 3. Delete orphaned OPFS files not tracked in IndexedDB
  const opfsFiles = await scanOpfsDirectory();
  for (const f of opfsFiles) {
    if (!liveOpfsNames.has(f.name)) {
      await deleteOpfsBlob(f.name);
      removedOrphans++;
    }
  }

  // 4. Garbage collect unreferenced deduplicated image assets
  removedOrphans += await garbageCollectAssets();

  // 5. Delete requested Cache Storage buckets
  if (typeof caches !== 'undefined') {
    try {
      const keys = await caches.keys();
      for (const k of keys) {
        const isOcr = k.includes('ocr');
        const isFont = k.includes('font');
        const isApp = !isOcr && !isFont;
        if (
          (isApp && options.clearAppCache) ||
          (isOcr && options.clearOcrCache) ||
          (isFont && options.clearFontCache)
        ) {
          const ok = await caches.delete(k);
          if (ok) removedCaches++;
        }
      }
    } catch {
      // Ignore Cache API errors
    }
  }

  return { removedOrphans, removedAutoVersions, removedCaches };
}

