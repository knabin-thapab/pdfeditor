import React, { useCallback, useEffect, useState } from 'react';
import type {
  DocumentRecord,
  ImagePdfState,
  PdfDocState,
  StorageQuotaInfo,
  ThemeMode,
  TrashRetentionKey,
  WordDocState,
  WorkspaceFolder,
} from './types';
import {
  createBctStarterFolders,
  deleteFolder,
  getSetting,
  getStorageQuotaInfo,
  listDocuments,
  listFolders,
  listVersions,
  loadBlob,
  permanentlyDeleteDocument,
  purgeExpiredTrash,
  requestPersistentStorage,
  restoreVersionSnapshot,
  saveBlob,
  saveDocument,
  saveFolder,
  setSetting,
} from './lib/db';
import { generatePdfThumbnail } from './lib/pdfEngine';
import { importDocxToHtml } from './lib/docxEngine';
import { createTemplateSlides, importPptxBasic } from './lib/pptxEngine';
import {
  TRASH_RETENTION_LABEL,
  isQuotaExceededError,
  processImageFile,
  stripExtension,
  uid,
  validateUploadFile,
} from './lib/utils';
import { Dashboard, type NavSection } from './components/Dashboard';
import { SettingsView } from './components/SettingsView';
import { PdfStudio } from './components/studios/PdfStudio';
import { WordStudio } from './components/studios/WordStudio';
import { SlidesStudio } from './components/studios/SlidesStudio';
import { ImageStudio } from './components/studios/ImageStudio';
import { ToastContainer, type ToastItem } from './components/ui/Toast';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { useVisualViewport } from './hooks/useVisualViewport';
import {
  clearShareTokenFromUrl,
  getSavedDisplayName,
  getShareTokenFromUrl,
  verifyShareToken,
  type CollabSessionInfo,
} from './lib/collabClient';

export default function App() {
  useVisualViewport();
  const isOnline = useOnlineStatus();
  const [ready, setReady] = useState(false);
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [folders, setFolders] = useState<WorkspaceFolder[]>([]);
  const [quota, setQuota] = useState<StorageQuotaInfo>({
    usage: 0,
    quota: 0,
    percentUsed: 0,
    opfsSupported: false,
    persisted: false,
  });
  const [theme, setTheme] = useState<ThemeMode>('light');
  const [trashRetention, setTrashRetention] = useState<TrashRetentionKey>('30d');
  const [activeNav, setActiveNav] = useState<NavSection>('recent');
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null);
  const [openDocId, setOpenDocId] = useState<string | null>(null);
  const [sharedSession, setSharedSession] = useState<CollabSessionInfo | null>(null);
  const [sharedDoc, setSharedDoc] = useState<DocumentRecord | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const notify = useCallback((message: string, type: 'info' | 'success' | 'error' = 'info') => {
    setToasts((prev) => [...prev.slice(-3), { id: uid('toast'), message, type }]);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const refreshData = useCallback(async () => {
    const [docs, flds, q] = await Promise.all([
      listDocuments(),
      listFolders(),
      getStorageQuotaInfo(),
    ]);
    setDocuments(docs);
    setFolders(flds);
    setQuota(q);
  }, []);

  useEffect(() => {
    const boot = async () => {
      try {
        const [savedTheme, savedRetention] = await Promise.all([
          getSetting<ThemeMode>('theme', 'light'),
          getSetting<TrashRetentionKey>('trashRetention', '30d'),
        ]);
        setTheme(savedTheme);
        setTrashRetention(savedRetention);
        document.documentElement.classList.toggle('dark', savedTheme === 'dark');

        // Auto-empty expired Trash items on boot
        const purged = await purgeExpiredTrash(savedRetention);
        if (purged > 0) {
          notify(
            `Emptied ${purged} expired ${purged === 1 ? 'file' : 'files'} from Trash.`,
            'info'
          );
        }

        // Request persistent browser storage once automatically so OS eviction is less likely
        const askedPersist = await getSetting<boolean>('persistRequested', false);
        if (!askedPersist) {
          await setSetting('persistRequested', true);
          void requestPersistentStorage().then(() =>
            getStorageQuotaInfo().then(setQuota).catch(() => undefined)
          );
        }

        await refreshData();

        // Check if opened via a Word share link (/?share=<token>)
        const shareToken = getShareTokenFromUrl();
        if (shareToken) {
          try {
            const verified = await verifyShareToken(shareToken);
            const now = Date.now();
            const sessionInfo: CollabSessionInfo = {
              mode: 'shared',
              docId: verified.docId,
              docTitle: verified.docTitle,
              roomId: verified.roomId,
              role: verified.role,
              token: shareToken,
              version: verified.version,
              expiresAt: verified.expiresAt,
              displayName: getSavedDisplayName(),
            };
            const transientDoc: DocumentRecord = {
              id: verified.docId,
              title: verified.docTitle,
              type: 'word',
              folderId: null,
              favorite: false,
              deletedAt: null,
              createdAt: now,
              updatedAt: now,
              sizeBytes: 0,
              mimeType: 'application/vnd.nabin.word',
              storageBackend: 'idb',
              state: {
                html: '<p></p>',
                fontFamily: 'DM Sans, sans-serif',
                fontSize: 12,
                lineSpacing: 1.5,
                margins: { top: 20, right: 20, bottom: 20, left: 20 },
                headerText: '',
                footerText: '',
                showPageNumbers: true,
                pageSize: 'A4',
              },
            };
            setSharedSession(sessionInfo);
            setSharedDoc(transientDoc);
            notify(
              verified.role === 'editor'
                ? `Opened "${verified.docTitle}" for live editing.`
                : `Opened "${verified.docTitle}" in view-only mode.`,
              'success'
            );
          } catch (shareErr) {
            clearShareTokenFromUrl();
            notify(
              shareErr instanceof Error
                ? shareErr.message
                : 'Share link is invalid or expired.',
              'error'
            );
          }
        }
      } catch (err) {
        notify(
          err instanceof Error ? err.message : 'Unable to initialize offline storage.',
          'error'
        );
      } finally {
        setReady(true);
      }
    };
    void boot();
  }, [notify, refreshData]);

  const handleToggleTheme = (next: ThemeMode) => {
    setTheme(next);
    document.documentElement.classList.toggle('dark', next === 'dark');
    void setSetting('theme', next);
  };

  const handleChangeTrashRetention = async (next: TrashRetentionKey) => {
    setTrashRetention(next);
    await setSetting('trashRetention', next);
    const purged = await purgeExpiredTrash(next);
    if (purged > 0) {
      await refreshData();
      notify(
        `Trash set to ${TRASH_RETENTION_LABEL[next]}. Removed ${purged} expired ${purged === 1 ? 'file' : 'files'}.`,
        'info'
      );
    } else {
      notify(`Trash will auto-empty after ${TRASH_RETENTION_LABEL[next]}.`, 'success');
    }
  };

  const handleDocUpdated = useCallback((updated: DocumentRecord) => {
    setDocuments((prev) => {
      const exists = prev.some((d) => d.id === updated.id);
      const next = exists ? prev.map((d) => (d.id === updated.id ? updated : d)) : [updated, ...prev];
      return next.sort((a, b) => b.updatedAt - a.updatedAt);
    });
    void getStorageQuotaInfo().then(setQuota);
  }, []);

  const handleCreateWord = async () => {
    const now = Date.now();
    const state: WordDocState = {
      html: '<h1>Untitled Document</h1><p>Write freely — every edit saves automatically to your device.</p>',
      fontFamily: 'DM Sans, sans-serif',
      fontSize: 12,
      lineSpacing: 1.5,
      margins: { top: 20, right: 20, bottom: 20, left: 20 },
      headerText: '',
      footerText: '',
      showPageNumbers: true,
      pageSize: 'A4',
    };
    const doc: DocumentRecord = {
      id: uid('doc'),
      title: 'Untitled Document',
      type: 'word',
      folderId: activeNav === 'folders' ? activeFolderId : null,
      favorite: false,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
      sizeBytes: new Blob([state.html]).size,
      mimeType: 'application/vnd.nabin.word',
      storageBackend: 'idb',
      state,
    };
    try {
      const saved = await saveDocument(doc);
      handleDocUpdated(saved);
      setOpenDocId(saved.id);
    } catch (err) {
      notify(
        isQuotaExceededError(err)
          ? 'Storage full — free space or empty Trash before creating a new document.'
          : err instanceof Error
            ? err.message
            : 'Unable to create document.',
        'error'
      );
    }
  };

  const handleCreateSlides = async () => {
    const now = Date.now();
    const state = {
      slides: createTemplateSlides('minimal'),
      template: 'minimal' as const,
      aspectRatio: '16:9' as const,
    };
    const doc: DocumentRecord = {
      id: uid('doc'),
      title: 'Untitled Presentation',
      type: 'slides',
      folderId: activeNav === 'folders' ? activeFolderId : null,
      favorite: false,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
      sizeBytes: new Blob([JSON.stringify(state)]).size,
      mimeType: 'application/vnd.nabin.slides',
      storageBackend: 'idb',
      pageCount: state.slides.length,
      state,
    };
    try {
      const saved = await saveDocument(doc);
      handleDocUpdated(saved);
      setOpenDocId(saved.id);
    } catch (err) {
      notify(
        isQuotaExceededError(err)
          ? 'Storage full — free space or empty Trash before creating a presentation.'
          : err instanceof Error
            ? err.message
            : 'Unable to create presentation.',
        'error'
      );
    }
  };

  const handleCreateImagePdf = async () => {
    const now = Date.now();
    const state: ImagePdfState = {
      items: [],
      pageSize: 'A4',
      marginMm: 12,
      quality: 0.82,
      perPage: 1,
    };
    const doc: DocumentRecord = {
      id: uid('doc'),
      title: 'Images to PDF',
      type: 'image-pdf',
      folderId: activeNav === 'folders' ? activeFolderId : null,
      favorite: false,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
      sizeBytes: 0,
      mimeType: 'application/vnd.nabin.imagepdf',
      storageBackend: 'idb',
      state,
    };
    try {
      const saved = await saveDocument(doc);
      handleDocUpdated(saved);
      setOpenDocId(saved.id);
    } catch (err) {
      notify(
        isQuotaExceededError(err)
          ? 'Storage full — free space or empty Trash first.'
          : err instanceof Error
            ? err.message
            : 'Unable to create Images-to-PDF project.',
        'error'
      );
    }
  };

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const targetFolderId = activeNav === 'folders' ? activeFolderId : null;
    const imageBatch: File[] = [];
    let lastOpenedId: string | null = null;

    for (const file of files) {
      const err = validateUploadFile(file);
      if (err) {
        notify(err, 'error');
        continue;
      }
      const lower = file.name.toLowerCase();

      try {
        if (lower.endsWith('.pdf')) {
          const blobKey = uid('orig');
          const storageBackend = await saveBlob(blobKey, file);
          let thumb = '';
          let pageCount = 1;
          let pageSizes: Array<{ width: number; height: number }> = [{ width: 595.28, height: 841.89 }];
          try {
            const parsed = await generatePdfThumbnail(file, 360);
            thumb = parsed.thumbnailDataUrl;
            pageCount = parsed.pageCount;
            pageSizes = parsed.pageSizes;
          } catch {
            throw new Error(`"${file.name}" appears corrupted or password-protected.`);
          }

          const pdfState: PdfDocState = {
            pages: pageSizes.map((ps, idx) => ({
              id: uid('pg'),
              sourceDocKey: 'original',
              sourcePageIndex: idx,
              rotation: 0,
              width: ps.width,
              height: ps.height,
            })),
            annotations: [],
            extraBlobIds: [],
            ocrTextByPage: {},
            zoom: 1,
            currentPage: 0,
          };

          const now = Date.now();
          const doc: DocumentRecord = {
            id: uid('doc'),
            title: stripExtension(file.name),
            originalFileName: file.name,
            type: 'pdf',
            folderId: targetFolderId,
            favorite: false,
            deletedAt: null,
            createdAt: now,
            updatedAt: now,
            sizeBytes: file.size,
            mimeType: 'application/pdf',
            thumbnailDataUrl: thumb,
            originalBlobKey: blobKey,
            storageBackend,
            pageCount,
            state: pdfState,
          };
          await saveDocument(doc);
          handleDocUpdated(doc);
          lastOpenedId = doc.id;
          notify(`Imported "${file.name}" (${pageCount} pages). Original preserved.`, 'success');
        } else if (lower.endsWith('.docx')) {
          const { html, warnings } = await importDocxToHtml(file);
          const now = Date.now();
          const state: WordDocState = {
            html,
            fontFamily: 'DM Sans, sans-serif',
            fontSize: 12,
            lineSpacing: 1.5,
            margins: { top: 20, right: 20, bottom: 20, left: 20 },
            headerText: '',
            footerText: '',
            showPageNumbers: true,
            pageSize: 'A4',
          };
          const doc: DocumentRecord = {
            id: uid('doc'),
            title: stripExtension(file.name),
            originalFileName: file.name,
            type: 'word',
            folderId: targetFolderId,
            favorite: false,
            deletedAt: null,
            createdAt: now,
            updatedAt: now,
            sizeBytes: file.size,
            mimeType: file.type || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            storageBackend: 'idb',
            state,
          };
          await saveDocument(doc);
          handleDocUpdated(doc);
          lastOpenedId = doc.id;
          notify(
            warnings.length > 0
              ? `Imported "${file.name}" with minor formatting notes.`
              : `Imported "${file.name}".`,
            'success'
          );
        } else if (lower.endsWith('.pptx')) {
          const { state, warnings } = await importPptxBasic(file);
          const now = Date.now();
          const doc: DocumentRecord = {
            id: uid('doc'),
            title: stripExtension(file.name),
            originalFileName: file.name,
            type: 'slides',
            folderId: targetFolderId,
            favorite: false,
            deletedAt: null,
            createdAt: now,
            updatedAt: now,
            sizeBytes: file.size,
            mimeType: file.type || 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            storageBackend: 'idb',
            pageCount: state.slides.length,
            state,
          };
          await saveDocument(doc);
          handleDocUpdated(doc);
          lastOpenedId = doc.id;
          notify(warnings[0] || `Imported "${file.name}".`, 'info');
        } else if (lower.endsWith('.txt')) {
          const text = await file.text();
          const escaped = text
            .split(/\r?\n/)
            .map((line) => `<p>${line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`)
            .join('');
          const now = Date.now();
          const state: WordDocState = {
            html: escaped || '<p></p>',
            fontFamily: 'DM Sans, sans-serif',
            fontSize: 12,
            lineSpacing: 1.5,
            margins: { top: 20, right: 20, bottom: 20, left: 20 },
            headerText: '',
            footerText: '',
            showPageNumbers: true,
            pageSize: 'A4',
          };
          const doc: DocumentRecord = {
            id: uid('doc'),
            title: stripExtension(file.name),
            originalFileName: file.name,
            type: 'word',
            folderId: targetFolderId,
            favorite: false,
            deletedAt: null,
            createdAt: now,
            updatedAt: now,
            sizeBytes: file.size,
            mimeType: 'text/plain',
            storageBackend: 'idb',
            state,
          };
          await saveDocument(doc);
          handleDocUpdated(doc);
          lastOpenedId = doc.id;
          notify(`Imported "${file.name}".`, 'success');
        } else if (/\.(jpe?g|png|webp)$/.test(lower)) {
          imageBatch.push(file);
        }
      } catch (err) {
        notify(err instanceof Error ? err.message : `Failed to import "${file.name}".`, 'error');
      }
    }

    if (imageBatch.length > 0) {
      const items = [];
      for (const imgFile of imageBatch) {
        try {
          const res = await processImageFile(imgFile, 1600, 0.84);
          items.push({
            id: uid('img'),
            name: imgFile.name,
            dataUrl: res.dataUrl,
            width: res.width,
            height: res.height,
            rotation: 0,
            cropAspect: 'original' as const,
            scale: 1,
            fitMode: 'contain' as const,
            sizeBytes: res.sizeBytes,
          });
        } catch {
          notify(`Failed to decode "${imgFile.name}".`, 'error');
        }
      }
      if (items.length > 0) {
        const now = Date.now();
        const state: ImagePdfState = {
          items,
          pageSize: 'A4',
          marginMm: 12,
          quality: 0.82,
          perPage: 1,
        };
        const doc: DocumentRecord = {
          id: uid('doc'),
          title: imageBatch.length === 1 ? stripExtension(imageBatch[0].name) : `Images (${imageBatch.length})`,
          type: 'image-pdf',
          folderId: targetFolderId,
          favorite: false,
          deletedAt: null,
          createdAt: now,
          updatedAt: now,
          sizeBytes: items.reduce((sum, it) => sum + it.sizeBytes, 0),
          mimeType: 'application/vnd.nabin.imagepdf',
          thumbnailDataUrl: items[0].dataUrl,
          storageBackend: 'idb',
          pageCount: items.length,
          state,
        };
        await saveDocument(doc);
        handleDocUpdated(doc);
        lastOpenedId = doc.id;
        notify(`Created Images-to-PDF project with ${items.length} images.`, 'success');
      }
    }

    if (files.length === 1 && lastOpenedId) {
      setOpenDocId(lastOpenedId);
    }
  };

  const handleSaveGeneratedPdfToWorkspace = async (blob: Blob, title: string) => {
    const blobKey = uid('orig');
    const storageBackend = await saveBlob(blobKey, blob);
    const meta = await generatePdfThumbnail(blob, 360);
    const now = Date.now();
    const pdfState: PdfDocState = {
      pages: meta.pageSizes.map((ps, idx) => ({
        id: uid('pg'),
        sourceDocKey: 'original',
        sourcePageIndex: idx,
        rotation: 0,
        width: ps.width,
        height: ps.height,
      })),
      annotations: [],
      extraBlobIds: [],
      ocrTextByPage: {},
      zoom: 1,
      currentPage: 0,
    };
    const doc: DocumentRecord = {
      id: uid('doc'),
      title: title || 'Generated PDF',
      originalFileName: `${title || 'generated'}.pdf`,
      type: 'pdf',
      folderId: activeNav === 'folders' ? activeFolderId : null,
      favorite: false,
      deletedAt: null,
      createdAt: now,
      updatedAt: now,
      sizeBytes: blob.size,
      mimeType: 'application/pdf',
      thumbnailDataUrl: meta.thumbnailDataUrl,
      originalBlobKey: blobKey,
      storageBackend,
      pageCount: meta.pageCount,
      state: pdfState,
    };
    await saveDocument(doc);
    handleDocUpdated(doc);
    setOpenDocId(doc.id);
    notify('Saved PDF into your workspace.', 'success');
  };

  // Document CRUD
  const handleToggleFavorite = async (docId: string) => {
    const target = documents.find((d) => d.id === docId);
    if (!target) return;
    const next = { ...target, favorite: !target.favorite };
    await saveDocument(next);
    handleDocUpdated(next);
  };

  const handleRenameDoc = async (docId: string, title: string) => {
    const target = documents.find((d) => d.id === docId);
    if (!target) return;
    const next = { ...target, title, updatedAt: Date.now() };
    await saveDocument(next);
    handleDocUpdated(next);
    notify('Document renamed.', 'success');
  };

  const handleDuplicateDoc = async (docId: string) => {
    const target = documents.find((d) => d.id === docId);
    if (!target) return;
    let newBlobKey: string | undefined;
    let storageBackend = target.storageBackend;
    if (target.originalBlobKey) {
      const orig = await loadBlob(target.originalBlobKey);
      if (orig) {
        newBlobKey = uid('orig');
        storageBackend = await saveBlob(newBlobKey, orig);
      }
    }
    const now = Date.now();
    const copy: DocumentRecord = {
      ...structuredClone(target),
      id: uid('doc'),
      title: `${target.title} (Copy)`,
      originalBlobKey: newBlobKey,
      storageBackend,
      createdAt: now,
      updatedAt: now,
    };
    await saveDocument(copy);
    handleDocUpdated(copy);
    notify('Document duplicated.', 'success');
  };

  const handleMoveDoc = async (docId: string, folderId: string | null) => {
    const target = documents.find((d) => d.id === docId);
    if (!target) return;
    const next = { ...target, folderId, updatedAt: Date.now() };
    await saveDocument(next);
    handleDocUpdated(next);
    notify('Document moved.', 'success');
  };

  const handleSoftDeleteDoc = async (docId: string) => {
    const target = documents.find((d) => d.id === docId);
    if (!target) return;
    const next = { ...target, deletedAt: Date.now() };
    await saveDocument(next);
    handleDocUpdated(next);
    notify('Moved to Deleted Files.', 'info');
  };

  const handleRestoreDoc = async (docId: string) => {
    const target = documents.find((d) => d.id === docId);
    if (!target) return;
    const next = { ...target, deletedAt: null, updatedAt: Date.now() };
    await saveDocument(next);
    handleDocUpdated(next);
    notify('Document restored.', 'success');
  };

  const handlePermanentDeleteDoc = async (docId: string) => {
    await permanentlyDeleteDocument(docId);
    setDocuments((prev) => prev.filter((d) => d.id !== docId));
    setQuota(await getStorageQuotaInfo());
    notify('Document permanently deleted.', 'info');
  };

  const handleRestoreVersion = async (docId: string, versionId: string) => {
    const restoredState = await restoreVersionSnapshot(docId, versionId);
    if (!restoredState) {
      notify('Unable to restore selected version.', 'error');
      return;
    }
    await refreshData();
    notify('Version restored.', 'success');
    setOpenDocId(docId);
  };

  // Folder CRUD
  const handleCreateFolder = async (name: string, parentId: string | null) => {
    const now = Date.now();
    const folder: WorkspaceFolder = { id: uid('fld'), name, parentId, createdAt: now, updatedAt: now };
    await saveFolder(folder);
    setFolders((prev) => [...prev, folder].sort((a, b) => a.name.localeCompare(b.name)));
    notify(`Folder "${name}" created.`, 'success');
  };

  const handleRenameFolder = async (folderId: string, name: string) => {
    const target = folders.find((f) => f.id === folderId);
    if (!target) return;
    const updated = { ...target, name, updatedAt: Date.now() };
    await saveFolder(updated);
    setFolders((prev) =>
      prev.map((f) => (f.id === folderId ? updated : f)).sort((a, b) => a.name.localeCompare(b.name))
    );
  };

  const handleDeleteFolder = async (folderId: string) => {
    await deleteFolder(folderId);
    if (activeFolderId === folderId) setActiveFolderId(null);
    await refreshData();
    notify('Folder deleted. Files moved safely to root.', 'info');
  };

  const handleSeedBctFolders = async () => {
    const created = await createBctStarterFolders();
    await refreshData();
    if (created.length > 0) {
      notify('Added BCT First Semester folder structure.', 'success');
      setActiveNav('folders');
    } else {
      notify('BCT First Semester folders already exist.', 'info');
    }
  };

  const activeDoc = openDocId ? documents.find((d) => d.id === openDocId) || null : null;

  if (!ready) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#F7F8FA] text-sm text-slate-500 dark:bg-[#0E1116] dark:text-slate-400">
        Loading Nabin Workspace...
      </div>
    );
  }

  return (
    <>
      {sharedDoc && sharedSession ? (
        <WordStudio
          doc={sharedDoc}
          collabSession={sharedSession}
          onBack={() => {
            setSharedDoc(null);
            setSharedSession(null);
            clearShareTokenFromUrl();
          }}
          onDocUpdated={() => undefined}
          onNotify={notify}
        />
      ) : activeDoc ? (
        activeDoc.type === 'pdf' ? (
          <PdfStudio
            doc={activeDoc}
            onBack={() => setOpenDocId(null)}
            onDocUpdated={handleDocUpdated}
            onNotify={notify}
          />
        ) : activeDoc.type === 'word' ? (
          <WordStudio
            doc={activeDoc}
            onBack={() => setOpenDocId(null)}
            onDocUpdated={handleDocUpdated}
            onNotify={notify}
          />
        ) : activeDoc.type === 'slides' ? (
          <SlidesStudio
            doc={activeDoc}
            onBack={() => setOpenDocId(null)}
            onDocUpdated={handleDocUpdated}
            onNotify={notify}
          />
        ) : (
          <ImageStudio
            doc={activeDoc}
            onBack={() => setOpenDocId(null)}
            onDocUpdated={handleDocUpdated}
            onSaveGeneratedPdfToWorkspace={handleSaveGeneratedPdfToWorkspace}
            onNotify={notify}
          />
        )
      ) : (
        <Dashboard
          documents={documents}
          folders={folders}
          quota={quota}
          trashRetention={trashRetention}
          onChangeTrashRetention={(k) => void handleChangeTrashRetention(k)}
          isOnline={isOnline}
          theme={theme}
          activeNav={activeNav}
          activeFolderId={activeFolderId}
          onChangeNav={setActiveNav}
          onSelectFolder={setActiveFolderId}
          onOpenDocument={(d) => setOpenDocId(d.id)}
          onCreateWord={() => void handleCreateWord()}
          onCreateSlides={() => void handleCreateSlides()}
          onCreateImagePdf={() => void handleCreateImagePdf()}
          onUploadFiles={(f) => void handleUploadFiles(f)}
          onCreateFolder={(n, p) => void handleCreateFolder(n, p)}
          onRenameFolder={(id, n) => void handleRenameFolder(id, n)}
          onDeleteFolder={(id) => void handleDeleteFolder(id)}
          onSeedBctFolders={() => void handleSeedBctFolders()}
          onToggleFavorite={(id) => void handleToggleFavorite(id)}
          onRenameDoc={(id, t) => void handleRenameDoc(id, t)}
          onDuplicateDoc={(id) => void handleDuplicateDoc(id)}
          onMoveDoc={(id, fid) => void handleMoveDoc(id, fid)}
          onSoftDeleteDoc={(id) => void handleSoftDeleteDoc(id)}
          onRestoreDoc={(id) => void handleRestoreDoc(id)}
          onPermanentDeleteDoc={(id) => void handlePermanentDeleteDoc(id)}
          onLoadVersions={listVersions}
          onRestoreVersion={(docId, vId) => void handleRestoreVersion(docId, vId)}
          onOpenSettings={() => setActiveNav('settings')}
        >
          <SettingsView
            theme={theme}
            onToggleTheme={handleToggleTheme}
            quota={quota}
            trashRetention={trashRetention}
            onChangeTrashRetention={(k) => void handleChangeTrashRetention(k)}
            onRefreshData={refreshData}
            onSeedBctFolders={() => void handleSeedBctFolders()}
            onNotify={notify}
            docCount={documents.filter((d) => !d.deletedAt).length}
            folderCount={folders.length}
          />
        </Dashboard>
      )}

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </>
  );
}
