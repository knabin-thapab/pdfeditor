import { useCallback, useEffect, useRef, useState } from 'react';
import type { SaveStatus } from '../types';
import { getStorageQuotaInfo } from '../lib/db';
import { useOnlineStatus } from './useOnlineStatus';

interface UseAutosaveOptions<T> {
  value: T;
  onSave: (val: T) => Promise<void>;
  delayMs?: number;
  checkpointMs?: number;
  enabled?: boolean;
}

export function useAutosave<T>({
  value,
  onSave,
  delayMs = 900,
  checkpointMs = 30000,
  enabled = true,
}: UseAutosaveOptions<T>) {
  const isOnline = useOnlineStatus();
  const [status, setStatus] = useState<SaveStatus>('saved');
  const [lastSavedAt, setLastSavedAt] = useState<number>(Date.now());
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const valueRef = useRef(value);
  const onSaveRef = useRef(onSave);
  const isDirtyRef = useRef(false);
  const isSavingRef = useRef(false);
  const initialMountRef = useRef(true);
  const timerRef = useRef<number | null>(null);

  valueRef.current = value;
  onSaveRef.current = onSave;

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
      setLastSavedAt(Date.now());

      const quota = await getStorageQuotaInfo();
      if (quota.percentUsed >= 85) {
        setStatus('storage_warning');
      } else {
        setStatus(navigator.onLine ? 'saved' : 'offline_saved');
      }
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to write to local browser storage.';
      setErrorMessage(msg);
      setStatus('error');
      return false;
    } finally {
      isSavingRef.current = false;
    }
  }, [enabled]);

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
    saveNow: () => commitSave(true),
    hasUnsavedChanges: () => isDirtyRef.current,
  };
}
