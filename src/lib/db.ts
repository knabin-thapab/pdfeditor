import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type {
  DocEditorState,
  DocumentRecord,
  StorageQuotaInfo,
  VersionSnapshot,
  WorkspaceFolder,
} from '../types';
import { estimateJsonBytes, uid } from './utils';

const DB_NAME = 'nabin_workspace_db';
const DB_VERSION = 1;
const OPFS_THRESHOLD_BYTES = 2 * 1024 * 1024; // 2 MB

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
    value: { key: string; blob: Blob; storage: 'idb' | 'opfs'; opfsName?: string; sizeBytes: number; createdAt: number };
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
  return typeof navigator !== 'undefined' && Boolean(navigator.storage && 'getDirectory' in navigator.storage);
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

export async function saveBlob(key: string, blob: Blob): Promise<'idb' | 'opfs'> {
  const db = await getDB();
  let storage: 'idb' | 'opfs' = 'idb';
  let opfsName: string | undefined;

  if (blob.size >= OPFS_THRESHOLD_BYTES && isOpfsSupported()) {
    try {
      opfsName = `${key.replace(/[^a-zA-Z0-9_-]/g, '_')}.bin`;
      await writeOpfsBlob(opfsName, blob);
      storage = 'opfs';
      // Store only lightweight pointer in IndexedDB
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

// --- Documents ---
export async function listDocuments(): Promise<DocumentRecord[]> {
  const db = await getDB();
  const all = await db.getAll('documents');
  return all.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function getDocument(id: string): Promise<DocumentRecord | undefined> {
  const db = await getDB();
  return db.get('documents', id);
}

export async function saveDocument(doc: DocumentRecord): Promise<DocumentRecord> {
  const db = await getDB();
  await db.put('documents', doc);
  return doc;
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
  // Move documents inside deleted folders back to root so nothing is accidentally lost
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

// --- Version History ---
export async function saveVersionSnapshot(
  docId: string,
  state: DocEditorState,
  label: string
): Promise<VersionSnapshot> {
  const db = await getDB();
  const snapshot: VersionSnapshot = {
    id: uid('ver'),
    docId,
    label,
    createdAt: Date.now(),
    state: structuredClone(state),
    sizeBytes: estimateJsonBytes(state),
  };
  await db.put('versions', snapshot);

  // Keep latest 15 snapshots per document to control quota usage
  const existing = await db.getAllFromIndex('versions', 'by-doc', docId);
  if (existing.length > 15) {
    const sorted = existing.sort((a, b) => a.createdAt - b.createdAt);
    const excess = sorted.slice(0, existing.length - 15);
    const tx = db.transaction('versions', 'readwrite');
    for (const e of excess) {
      await tx.objectStore('versions').delete(e.id);
    }
    await tx.done;
  }

  // Update doc version count
  const doc = await db.get('documents', docId);
  if (doc) {
    const nextCount = Math.min(existing.length + 1, 15);
    await db.put('documents', { ...doc, versionCount: nextCount });
  }
  return snapshot;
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

export async function restoreVersionSnapshot(docId: string, versionId: string): Promise<DocEditorState | null> {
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
  return structuredClone(ver.state);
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
