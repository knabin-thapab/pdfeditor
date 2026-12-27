import { useCallback, useEffect, useRef, useState } from 'react';
import type { SaveStatus } from '../types';
import { getStorageQuotaInfo } from '../lib/db';
import { useOnlineStatus } from './useOnlineStatus';

interface UseAutosaveOptions<T> {
  value: T;
  onSave: (val: T) => Promise<void>;
  /** Optional callback to record an automatic version snapshot (max 5 kept per document). */
  onAutoSnapshot?: (val: T) => Promise<void>;
  delayMs?: number;
  checkpointMs?: number;
  autoSnapshotMs?: number;
  enabled?: boolean;
}

export function useAutosave<T>({
  value,
  onSave,
  onAutoSnapshot,
  delayMs = 900,
  checkpointMs = 30000,
  autoSnapshotMs = 90000,
  enabled = true,
}: UseAutosaveOptions<T>) {
  const isOnline = useOnlineStatus();
  const [status, setStatus] = useState<SaveStatus>('saved');
  const [lastSavedAt, setLastSavedAt] = useState<number>(Date.now());
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [quotaExceeded, setQuotaExceeded] = useState(false);

  const valueRef = useRef(value);
  const onSaveRef = useRef(onSave);
  const onAutoSnapshotRef = useRef(onAutoSnapshot);
  const isDirtyRef = useRef(false);
  const isSavingRef = useRef(false);
  const initialMountRef = useRef(true);
  const lastSnapshotAtRef = useRef<number>(Date.now());
  const timerRef = useRef<number | null>(null);

  valueRef.current = value;
  onSaveRef.current = onSave;
  onAutoSnapshotRef.current = onAutoSnapshot;

  const commitSave = useCallback(async (force = false): Promise<boolean> => {
    if (!enabled) return true;
    if (!force && !isDirtyRef.current) return true;
    if (isSavingRef.current) return false;

    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    isSavingRef.current = true;
    setStatus('saving');
    setErrorMessage(null);

    try {
      await onSaveRef.current(valueRef.current);
      isDirtyRef.current = false;
      setQuotaExceeded(false);
      setLastSavedAt(Date.now());

      if (
        onAutoSnapshotRef.current &&
        Date.now() - lastSnapshotAtRef.current >= autoSnapshotMs
      ) {
        lastSnapshotAtRef.current = Date.now();
        void onAutoSnapshotRef.current(valueRef.current).catch(() => undefined);
      }

      const quota = await getStorageQuotaInfo();
      if (quota.percentUsed >= 85) {
        setStatus('storage_warning');
      } else {
        setStatus(navigator.onLine ? 'saved' : 'offline_saved');
      }
      return true;
    } catch (err) {
      const isQuota =
        (err instanceof Error && err.name === 'QuotaExceededError') ||
        /quota/i.test(err instanceof Error ? err.message : '');
      setQuotaExceeded(isQuota);
      const msg = isQuota
        ? 'Storage full — edits kept safely in memory. Export or free space.'
        : err instanceof Error
          ? err.message
          : 'Unable to write to local browser storage.';
      setErrorMessage(msg);
      setStatus(isQuota ? 'storage_warning' : 'error');
      return false;
    } finally {
      isSavingRef.current = false;
    }
  }, [enabled, autoSnapshotMs]);

  // Debounce changes
  useEffect(() => {
    if (!enabled) return;
    if (initialMountRef.current) {
      initialMountRef.current = false;
      return;
    }
    isDirtyRef.current = true;
    setStatus('saving');

    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      void commitSave(false);
    }, delayMs);

    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, [value, delayMs, enabled, commitSave]);

  // Periodic checkpoint
  useEffect(() => {
    if (!enabled) return;
    const id = window.setInterval(() => {
      if (isDirtyRef.current) void commitSave(false);
    }, checkpointMs);
    return () => window.clearInterval(id);
  }, [checkpointMs, enabled, commitSave]);

  // Reflect offline transitions honestly
  useEffect(() => {
    if (status === 'saved' && !isOnline) setStatus('offline_saved');
    if (status === 'offline_saved' && isOnline) setStatus('saved');
  }, [isOnline, status]);

  // Flush pending changes on pagehide / visibilitychange
  useEffect(() => {
    const flush = () => {
      if (isDirtyRef.current) void commitSave(true);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [commitSave]);

  return {
    status,
    lastSavedAt,
    errorMessage,
    quotaExceeded,
    saveNow: () => commitSave(true),
    hasUnsavedChanges: () => isDirtyRef.current,
  };
}
