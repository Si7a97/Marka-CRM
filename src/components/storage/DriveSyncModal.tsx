import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Folder,
  Loader2,
  RefreshCw,
  Save,
  X,
} from 'lucide-react';
import type {
  StorageDriveConflictRecord,
  StorageDriveSyncConfig,
  StorageDriveSyncDirection,
  StorageDriveSyncJob,
} from '../../types.ts';
import type { Lang } from '../../lib/i18n.ts';
import { storageApi, type DriveBrowseItem } from '../../lib/storageApi.ts';

interface DriveSyncModalProps {
  open: boolean;
  onClose: () => void;
  language: Lang;
  onSynced?: () => void;
}

export const DriveSyncModal: React.FC<DriveSyncModalProps> = ({ open, onClose, language, onSynced }) => {
  const isAr = language === 'ar';
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [googleConnected, setGoogleConnected] = useState(false);
  const [googleEmail, setGoogleEmail] = useState<string | undefined>();
  const [config, setConfig] = useState<StorageDriveSyncConfig | null>(null);
  const [conflicts, setConflicts] = useState<StorageDriveConflictRecord[]>([]);
  const [jobs, setJobs] = useState<StorageDriveSyncJob[]>([]);

  const [enabled, setEnabled] = useState(false);
  const [direction, setDirection] = useState<StorageDriveSyncDirection>('bidirectional');
  const [deletionPolicy, setDeletionPolicy] = useState<'keep_remote' | 'trash_remote'>('keep_remote');
  const [rootFolderId, setRootFolderId] = useState('');
  const [rootFolderName, setRootFolderName] = useState('');

  const [browsing, setBrowsing] = useState(false);
  const [driveFolders, setDriveFolders] = useState<DriveBrowseItem[]>([]);

  const load = useCallback(async () => {
    if (!open) return;
    setLoading(true);
    setError(null);
    try {
      const res = await storageApi.getDriveConfig();
      setGoogleConnected(res.googleConnected);
      setGoogleEmail(res.googleEmail);
      setConfig(res.config);
      setConflicts(res.conflicts || []);
      setJobs(res.jobs || []);
      setEnabled(Boolean(res.config.enabled));
      setDirection(res.config.direction || 'bidirectional');
      setDeletionPolicy(res.config.deletionPolicy || 'keep_remote');
      setRootFolderId(res.config.rootDriveFolderId || '');
      setRootFolderName(res.config.rootDriveFolderName || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Google Drive sync settings.');
    } finally {
      setLoading(false);
    }
  }, [open]);

  useEffect(() => {
    if (open) {
      setNotice(null);
      void load();
    }
  }, [open, load]);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await storageApi.updateDriveConfig({
        enabled,
        direction,
        deletionPolicy,
        rootDriveFolderId: rootFolderId || undefined,
        rootDriveFolderName: rootFolderName || undefined,
      });
      setConfig(res.config);
      setNotice(isAr ? 'تم حفظ إعدادات مزامنة Google Drive.' : 'Google Drive sync settings saved.');
      onSynced?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save configuration.');
    } finally {
      setSaving(false);
    }
  };

  const handleSyncNow = async () => {
    setSyncing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await storageApi.syncDriveNow();
      setNotice(
        isAr
          ? `اكتملت المزامنة: مستورد ${res.imported}، محدّث ${res.updated}، تعارضات ${res.conflicts}، محذوف ${res.trashed}.`
          : `Sync complete: ${res.imported} imported, ${res.updated} updated, ${res.conflicts} conflicts, ${res.trashed} trashed.`
      );
      await load();
      onSynced?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Manual sync failed. Ensure Google Drive is authorized.');
    } finally {
      setSyncing(false);
    }
  };

  const handleBrowseFolders = async () => {
    setBrowsing(true);
    setError(null);
    try {
      const res = await storageApi.browseDrive({ foldersOnly: true });
      setDriveFolders(res.items || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not browse Google Drive folders.');
    } finally {
      setBrowsing(false);
    }
  };

  const handleResolve = async (conflictId: string, resolution: 'keep_local' | 'keep_remote' | 'keep_both') => {
    setError(null);
    try {
      await storageApi.resolveDriveConflict(conflictId, resolution);
      await load();
      onSynced?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to resolve conflict.');
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/55 backdrop-blur-sm p-4" dir={isAr ? 'rtl' : 'ltr'}>
      <div className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl border border-[var(--ar-border)] bg-[var(--ar-surface)] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--ar-border)] bg-[var(--ar-surface-muted)]">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-[var(--ar-primary)]/12 text-[var(--ar-primary)] flex items-center justify-center">
              <Cloud className="w-4.5 h-4.5" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[var(--ar-text)]">
                {isAr ? 'مزامنة Google Drive' : 'Google Drive Synchronization'}
              </h3>
              <p className="text-xs text-[var(--ar-text-muted)]">
                {googleConnected
                  ? isAr
                    ? `متصل عبر ${googleEmail || 'Google Workspace'}`
                    : `Connected via ${googleEmail || 'Google Workspace'}`
                  : isAr
                    ? 'غير متصل — اربط Google Workspace من الإعدادات أولاً'
                    : 'Not connected — connect Google Workspace from Settings first'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-[var(--ar-text-muted)] hover:text-[var(--ar-text)] hover:bg-[var(--ar-surface)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {loading ? (
            <div className="flex items-center justify-center py-10 text-sm text-[var(--ar-text-muted)] gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              {isAr ? 'جارٍ التحميل...' : 'Loading settings...'}
            </div>
          ) : (
            <>
              {error && (
                <div className="p-3 rounded-xl border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-400">
                  {error}
                </div>
              )}
              {notice && (
                <div className="p-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  {notice}
                </div>
              )}

              {/* Connection Enable Toggle */}
              <div className="p-4 rounded-xl border border-[var(--ar-border)] bg-[var(--ar-surface-muted)]/50 flex items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-medium text-[var(--ar-text)]">
                    {isAr ? 'تفعيل المزامنة التلقائية' : 'Enable Automatic Sync'}
                  </div>
                  <div className="text-xs text-[var(--ar-text-muted)] mt-0.5">
                    {isAr
                      ? 'تستخدم المزامنة في الخلفية نفس اتصال Google Workspace الحالي.'
                      : 'Background sync reuses your existing Google Workspace connection (no duplicate login).'}
                  </div>
                </div>
                <label className="relative inline-flex items-center cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                    className="sr-only peer"
                  />
                  <div className="w-10 h-5 bg-[var(--ar-border)] peer-focus:outline-none rounded-full peer peer-checked:bg-[var(--ar-primary)] after:content-[''] after:absolute after:top-0.5 after:left-0.5 after:bg-white after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:after:translate-x-5" />
                </label>
              </div>

              {/* Direction & Deletion Policy */}
              <div className="grid sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[var(--ar-text)] mb-1.5">
                    {isAr ? 'اتجاه المزامنة' : 'Sync Direction'}
                  </label>
                  <select
                    value={direction}
                    onChange={(e) => setDirection(e.target.value as StorageDriveSyncDirection)}
                    className="w-full h-9 px-3 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface)] text-xs text-[var(--ar-text)]"
                  >
                    <option value="bidirectional">{isAr ? 'ثنائية الاتجاه (MARKA ↔ Drive)' : 'Bidirectional (MARKA ↔ Drive)'}</option>
                    <option value="marka_to_drive">{isAr ? 'من MARKA إلى Drive فقط' : 'MARKA → Google Drive only'}</option>
                    <option value="drive_to_marka">{isAr ? 'من Drive إلى MARKA فقط' : 'Google Drive → MARKA only'}</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[var(--ar-text)] mb-1.5">
                    {isAr ? 'سياسة الحذف' : 'Deletion Policy'}
                  </label>
                  <select
                    value={deletionPolicy}
                    onChange={(e) => setDeletionPolicy(e.target.value as 'keep_remote' | 'trash_remote')}
                    className="w-full h-9 px-3 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface)] text-xs text-[var(--ar-text)]"
                  >
                    <option value="keep_remote">{isAr ? 'الاحتفاظ بالملف على Drive' : 'Keep remote file on Drive'}</option>
                    <option value="trash_remote">{isAr ? 'نقل لسلة مهملات Drive أيضًا' : 'Move remote file to Drive Trash'}</option>
                  </select>
                </div>
              </div>

              {/* Root Drive Folder Selector */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-medium text-[var(--ar-text)]">
                    {isAr ? 'المجلد الرئيسي في Google Drive' : 'Target Google Drive Folder'}
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleBrowseFolders()}
                    disabled={browsing}
                    className="text-xs text-[var(--ar-primary)] hover:underline flex items-center gap-1"
                  >
                    {browsing && <Loader2 className="w-3 h-3 animate-spin" />}
                    {isAr ? 'استعراض المجلدات' : 'Browse Drive Folders'}
                  </button>
                </div>
                <div className="flex items-center gap-2 px-3 py-2 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface-muted)]/40 text-xs">
                  <Folder className="w-4 h-4 text-amber-500 shrink-0" />
                  <span className="text-[var(--ar-text)] flex-1 truncate">
                    {rootFolderName || (isAr ? 'جذر Google Drive (My Drive)' : 'Google Drive Root (My Drive)')}
                  </span>
                  {rootFolderId && (
                    <button
                      type="button"
                      onClick={() => {
                        setRootFolderId('');
                        setRootFolderName('');
                      }}
                      className="text-[var(--ar-text-muted)] hover:text-[var(--ar-text)]"
                    >
                      {isAr ? 'مسح' : 'Clear'}
                    </button>
                  )}
                </div>
                {driveFolders.length > 0 && (
                  <div className="max-h-36 overflow-y-auto rounded-lg border border-[var(--ar-border)] divide-y divide-[var(--ar-border)]">
                    {driveFolders.map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => {
                          setRootFolderId(f.id);
                          setRootFolderName(f.name);
                          setDriveFolders([]);
                        }}
                        className="w-full px-3 py-2 text-start text-xs text-[var(--ar-text)] hover:bg-[var(--ar-surface-muted)] flex items-center gap-2"
                      >
                        <Folder className="w-3.5 h-3.5 text-amber-500" />
                        <span className="truncate">{f.name}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Sync Conflicts */}
              {conflicts.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-600 dark:text-amber-400">
                    <AlertTriangle className="w-4 h-4" />
                    {isAr ? `تعارضات المزامنة (${conflicts.length})` : `Sync Conflicts (${conflicts.length})`}
                  </div>
                  <div className="space-y-2">
                    {conflicts.map((c) => (
                      <div key={c.id} className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/5 text-xs space-y-2">
                        <div className="font-medium text-[var(--ar-text)]">
                          {isAr ? `المحلي: ${c.localName} ↔ Drive: ${c.remoteName}` : `Local: ${c.localName} ↔ Drive: ${c.remoteName}`}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => void handleResolve(c.id, 'keep_local')}
                            className="px-2.5 py-1 rounded-md border border-[var(--ar-border)] bg-[var(--ar-surface)] hover:bg-[var(--ar-surface-muted)]"
                          >
                            {isAr ? 'إبقاء المحلي' : 'Keep Local'}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleResolve(c.id, 'keep_remote')}
                            className="px-2.5 py-1 rounded-md border border-[var(--ar-border)] bg-[var(--ar-surface)] hover:bg-[var(--ar-surface-muted)]"
                          >
                            {isAr ? 'إبقاء Drive' : 'Keep Drive'}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleResolve(c.id, 'keep_both')}
                            className="px-2.5 py-1 rounded-md border border-[var(--ar-border)] bg-[var(--ar-surface)] hover:bg-[var(--ar-surface-muted)]"
                          >
                            {isAr ? 'إبقاء الاثنين' : 'Keep Both'}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Sync Job Log */}
              {config && (
                <div className="text-[11px] text-[var(--ar-text-muted)] space-y-1 pt-2 border-t border-[var(--ar-border)]">
                  <div>
                    {isAr ? 'آخر مزامنة:' : 'Last sync:'}{' '}
                    <span className="text-[var(--ar-text)]">
                      {config.lastSyncAt ? new Date(config.lastSyncAt).toLocaleString() : isAr ? 'لم تتم بعد' : 'Never'}
                    </span>
                    {config.lastError ? ` · ${config.lastError}` : ''}
                  </div>
                  {jobs.length > 0 && (
                    <div className="max-h-24 overflow-y-auto space-y-1 pt-1">
                      {jobs.slice(0, 6).map((j) => (
                        <div key={j.id} className="flex items-center justify-between gap-2 text-[10px]">
                          <span className="truncate">{j.type.replace(/_/g, ' ')}</span>
                          <span
                            className={
                              j.status === 'failed'
                                ? 'text-red-500'
                                : j.status === 'done'
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-amber-500'
                            }
                          >
                            {j.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 px-5 py-3 border-t border-[var(--ar-border)] bg-[var(--ar-surface-muted)]">
          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSyncNow()}
            className="h-9 px-3.5 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface)] hover:bg-[var(--ar-surface-muted)] text-xs font-medium text-[var(--ar-text)] flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            {isAr ? 'مزامنة الآن' : 'Sync Now'}
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 rounded-lg border border-[var(--ar-border)] text-xs font-medium text-[var(--ar-text)] hover:bg-[var(--ar-surface)]"
            >
              {isAr ? 'إغلاق' : 'Close'}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="h-9 px-4 rounded-lg bg-[var(--ar-primary)] text-white text-xs font-medium flex items-center gap-1.5 hover:opacity-90 disabled:opacity-50"
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              {isAr ? 'حفظ الإعدادات' : 'Save Settings'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
