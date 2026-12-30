import { useCallback, useEffect, useRef, useState } from 'react';

export type AutosaveState = 'idle' | 'unsaved' | 'saving' | 'saved' | 'error';

interface UseAutosaveOptions<T> {
  value: T;
  /** Unique key used to preserve drafts safely across network interruptions. */
  draftKey: string;
  /** Disable autosave for destructive actions or closed dialogs. */
  enabled?: boolean;
  /** Debounce delay in ms (default 1200ms). */
  delayMs?: number;
  /** Server save function. Should reject on failure so retry/error states activate. */
  onSave: (value: T) => Promise<void>;
  /** Optional version/updatedAt string to prevent overwriting newer edits. */
  version?: string | number;
}

export function useAutosave<T>({
  value,
  draftKey,
  enabled = true,
  delayMs = 1200,
  onSave,
  version,
}: UseAutosaveOptions<T>) {
  const [status, setStatus] = useState<AutosaveState>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);

  const serialized = JSON.stringify(value);
  const lastSavedSerializedRef = useRef<string>(serialized);
  const lastVersionRef = useRef<string | number | undefined>(version);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryCountRef = useRef(0);
  const onSaveRef = useRef(onSave);
  const savingRef = useRef(false);

  useEffect(() => {
    onSaveRef.current = onSave;
  }, [onSave]);

  // Reset baseline when switching records
  useEffect(() => {
    if (lastVersionRef.current !== version) {
      lastVersionRef.current = version;
      lastSavedSerializedRef.current = serialized;
      setStatus('idle');
      setErrorMessage(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey, version]);

  const executeSave = useCallback(
    async (payloadValue: T, payloadSerialized: string) => {
      if (savingRef.current) return;
      savingRef.current = true;
      setStatus('saving');
      setErrorMessage(null);
      try {
        await onSaveRef.current(payloadValue);
        lastSavedSerializedRef.current = payloadSerialized;
        retryCountRef.current = 0;
        setStatus('saved');
        setLastSavedAt(new Date().toISOString());
        try {
          localStorage.removeItem(`marka_draft_${draftKey}`);
        } catch {
          // ignore
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Save failed';
        setErrorMessage(msg);
        setStatus('error');
        // Preserve draft locally so work survives network interruption
        try {
          localStorage.setItem(`marka_draft_${draftKey}`, payloadSerialized);
        } catch {
          // ignore
        }
        // Safe exponential backoff retry (max 2 automatic retries)
        if (retryCountRef.current < 2) {
          retryCountRef.current += 1;
          const wait = 2000 * retryCountRef.current;
          debounceTimerRef.current = setTimeout(() => {
            void executeSave(payloadValue, payloadSerialized);
          }, wait);
        }
      } finally {
        savingRef.current = false;
      }
    },
    [draftKey]
  );

  useEffect(() => {
    if (!enabled) return;
    if (serialized === lastSavedSerializedRef.current) return;

    setStatus('unsaved');
    try {
      localStorage.setItem(`marka_draft_${draftKey}`, serialized);
    } catch {
      // ignore
    }
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = setTimeout(() => {
      void executeSave(value, serialized);
    }, delayMs);

    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
    };
  }, [serialized, enabled, delayMs, draftKey, value, executeSave]);

  // Warn user before leaving page if unsaved or failed
  useEffect(() => {
    if (!enabled || (status !== 'unsaved' && status !== 'error' && status !== 'saving')) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [enabled, status]);

  const retryNow = useCallback(() => {
    retryCountRef.current = 0;
    void executeSave(value, serialized);
  }, [executeSave, value, serialized]);

  const clearDraft = useCallback(() => {
    try {
      localStorage.removeItem(`marka_draft_${draftKey}`);
    } catch {
      // ignore
    }
    lastSavedSerializedRef.current = serialized;
    setStatus('idle');
    setErrorMessage(null);
  }, [draftKey, serialized]);

  return {
    status,
    errorMessage,
    lastSavedAt,
    retryNow,
    clearDraft,
    hasUnsaved: status === 'unsaved' || status === 'error',
  };
}
