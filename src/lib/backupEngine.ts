import JSZip from 'jszip';
import {
  getAllBlobKeys,
  listAllVersions,
  listDocuments,
  listFolders,
  loadBlob,
  saveBlob,
  saveDocument,
  saveFolder,
} from './db';
import { getDB } from './db';
import type { DocumentRecord, VersionSnapshot, WorkspaceFolder } from '../types';

export interface BackupManifest {
  app: 'nabin-workspace';
  version: 1;
  exportedAt: string;
  documentCount: number;
  folderCount: number;
  blobCount: number;
  assetCount?: number;
  versionCount: number;
}

export async function exportWorkspaceBackup(): Promise<{ blob: Blob; manifest: BackupManifest }> {
  const zip = new JSZip();
  const db = await getDB();
  const [documents, folders, versions, blobKeys, assets] = await Promise.all([
    listDocuments(),
    listFolders(),
    listAllVersions(),
    getAllBlobKeys(),
    db.getAll('assets'),
  ]);

  const savedBlobKeys: string[] = [];
  const blobsFolder = zip.folder('blobs');
  if (blobsFolder) {
    for (const key of blobKeys) {
      const b = await loadBlob(key);
      if (b && b.size > 0) {
        blobsFolder.file(key, await b.arrayBuffer());
        savedBlobKeys.push(key);
      }
    }
  }

  const assetsFolder = zip.folder('assets');
  if (assetsFolder) {
    for (const asset of assets) {
      assetsFolder.file(asset.hash, asset.dataUrl);
    }
  }

  const manifest: BackupManifest = {
    app: 'nabin-workspace',
    version: 1,
    exportedAt: new Date().toISOString(),
    documentCount: documents.length,
    folderCount: folders.length,
    blobCount: savedBlobKeys.length,
    assetCount: assets.length,
    versionCount: versions.length,
  };

  zip.file('manifest.json', JSON.stringify(manifest, null, 2));
  zip.file('documents.json', JSON.stringify(documents));
  zip.file('folders.json', JSON.stringify(folders));
  zip.file('versions.json', JSON.stringify(versions));

  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  return { blob, manifest };
}

export async function restoreWorkspaceBackup(file: File): Promise<{
  restoredDocs: number;
  restoredFolders: number;
  restoredBlobs: number;
}> {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const manifestFile = zip.file('manifest.json');
  if (!manifestFile) {
    throw new Error('Invalid backup archive: missing manifest.json');
  }
  const manifest = JSON.parse(await manifestFile.async('text')) as BackupManifest;
  if (manifest.app !== 'nabin-workspace') {
    throw new Error('This archive does not belong to Nabin Workspace.');
  }

  const foldersJson = zip.file('folders.json');
  const docsJson = zip.file('documents.json');
  const versionsJson = zip.file('versions.json');

  const folders: WorkspaceFolder[] = foldersJson ? JSON.parse(await foldersJson.async('text')) : [];
  const docs: DocumentRecord[] = docsJson ? JSON.parse(await docsJson.async('text')) : [];
  const versions: VersionSnapshot[] = versionsJson ? JSON.parse(await versionsJson.async('text')) : [];

  // Restore blobs first so document references remain valid
  let restoredBlobs = 0;
  const blobEntries = Object.keys(zip.files).filter((k) => k.startsWith('blobs/') && !zip.files[k].dir);
  for (const path of blobEntries) {
    const key = path.slice('blobs/'.length);
    const data = await zip.files[path].async('blob');
    await saveBlob(key, data);
    restoredBlobs++;
  }

  for (const f of folders) {
    await saveFolder(f);
  }

  // Merge non-destructively: only overwrite if backup copy is newer or doc doesn't exist locally
  const existingDocs = await listDocuments();
  const existingMap = new Map(existingDocs.map((d) => [d.id, d]));
  let restoredDocs = 0;
  for (const d of docs) {
    const local = existingMap.get(d.id);
    if (!local || d.updatedAt >= local.updatedAt) {
      await saveDocument(d);
      restoredDocs++;
    }
  }

  const db = await getDB();
  // Restore deduplicated assets before versions so asset://<hash> refs resolve immediately
  const assetEntries = Object.keys(zip.files).filter((k) => k.startsWith('assets/') && !zip.files[k].dir);
  if (assetEntries.length > 0) {
    const assetTx = db.transaction('assets', 'readwrite');
    for (const path of assetEntries) {
      const hash = path.slice('assets/'.length);
      const dataUrl = await zip.files[path].async('text');
      if (hash && dataUrl) {
        await assetTx.objectStore('assets').put({
          hash,
          dataUrl,
          sizeBytes: Math.round((dataUrl.length * 3) / 4),
          createdAt: Date.now(),
        });
      }
    }
    await assetTx.done;
  }

  const tx = db.transaction('versions', 'readwrite');
  for (const v of versions) {
    await tx.objectStore('versions').put(v);
  }
  await tx.done;

  return {
    restoredDocs,
    restoredFolders: folders.length,
    restoredBlobs,
  };
}
