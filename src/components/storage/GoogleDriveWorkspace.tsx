import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  CheckCircle2,
  ChevronRight,
  Cloud,
  CloudOff,
  Copy,
  ExternalLink,
  File as FileIcon,
  FileSpreadsheet,
  FileText,
  Film,
  Folder,
  FolderOpen,
  FolderPlus,
  Grid,
  HardDrive,
  Image as ImageIcon,
  Info,
  List,
  Loader2,
  Music,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { DriveConnectionStatus, DriveContentItem } from '../../types.ts';
import type { Lang } from '../../lib/i18n.ts';
import {
  driveApi,
  type DriveMediaFilter,
  type DriveUploadProgress,
  type LegacyMigrationStatusResponse,
} from '../../lib/driveApi.ts';
import { formatBytes } from '../../lib/storageApi.ts';

interface GoogleDriveWorkspaceProps {
  language: Lang;
  initialOpenMigration?: boolean;
  onMigrationModalClose?: () => void;
  onSwitchToLegacy?: () => void;
}

type DriveRootMode = 'content' | 'all';

interface BreadcrumbNode {
  id: string;
  name: string;
}

function renderDriveFileIcon(mimeType: string, isFolder: boolean, className = 'w-5 h-5') {
  if (isFolder) return <Folder className={`${className} text-amber-500`} />;
  if (mimeType.startsWith('image/')) return <ImageIcon className={`${className} text-emerald-500`} />;
  if (mimeType.startsWith('video/')) return <Film className={`${className} text-purple-500`} />;
  if (mimeType.startsWith('audio/')) return <Music className={`${className} text-amber-500`} />;
  if (mimeType.includes('spreadsheet') || mimeType.includes('excel') || mimeType === 'text/csv') {
    return <FileSpreadsheet className={`${className} text-teal-600 dark:text-teal-400`} />;
  }
  if (mimeType.includes('pdf') || mimeType.includes('document') || mimeType.startsWith('text/')) {
    return <FileText className={`${className} text-blue-500`} />;
  }
  return <FileIcon className={`${className} text-[var(--ar-text-muted)]`} />;
}

const MEDIA_FILTER_OPTIONS: Array<{ key: DriveMediaFilter; en: string; ar: string }> = [
  { key: 'all', en: 'All Files', ar: 'كل الملفات' },
  { key: 'media', en: 'Images & Videos', ar: 'الصور والفيديو' },
  { key: 'image', en: 'Images', ar: 'الصور' },
  { key: 'video', en: 'Videos', ar: 'الفيديو' },
  { key: 'audio', en: 'Audio', ar: 'الصوتيات' },
  { key: 'documents', en: 'Documents', ar: 'المستندات' },
];

export const GoogleDriveWorkspace: React.FC<GoogleDriveWorkspaceProps> = ({
  language,
  initialOpenMigration = false,
  onMigrationModalClose,
  onSwitchToLegacy,
}) => {
  const isAr = language === 'ar';

  const [status, setStatus] = useState<DriveConnectionStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  const [rootMode, setRootMode] = useState<DriveRootMode>('content');
  const [folderStack, setFolderStack] = useState<BreadcrumbNode[]>([]);
  const [mediaFilter, setMediaFilter] = useState<DriveMediaFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');

  const [items, setItems] = useState<DriveContentItem[]>([]);
  const [nextPageToken, setNextPageToken] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [activeItem, setActiveItem] = useState<DriveContentItem | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(true);

  const [draggingOver, setDraggingOver] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadFileName, setUploadFileName] = useState<string | null>(null);
  const [uploadQueueCount, setUploadQueueCount] = useState<{ current: number; total: number } | null>(null);
  const [uploadProgress, setUploadProgress] = useState<DriveUploadProgress | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);

  const [trashConfirmItem, setTrashConfirmItem] = useState<DriveContentItem | null>(null);
  const [trashing, setTrashing] = useState(false);

  // Phase 4: Optional Non-Destructive Legacy Migration state
  const [migrationOpen, setMigrationOpen] = useState(initialOpenMigration);
  const [migrationLoading, setMigrationLoading] = useState(false);
  const [migrationData, setMigrationData] = useState<LegacyMigrationStatusResponse | null>(null);
  const [selectedLegacyIds, setSelectedLegacyIds] = useState<string[]>([]);
  const [migrating, setMigrating] = useState(false);
  const [migrationResult, setMigrationResult] = useState<{
    copiedCount: number;
    failedCount: number;
    targetFolderName: string;
    results: Array<{
      fileId: string;
      name: string;
      status: 'copied' | 'already_copied' | 'failed';
      driveFileId?: string;
      error?: string;
    }>;
  } | null>(null);

  useEffect(() => {
    if (initialOpenMigration) {
      setMigrationOpen(true);
    }
  }, [initialOpenMigration]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3400);
  }, []);

  const currentFolderId = folderStack.length > 0 ? folderStack[folderStack.length - 1].id : undefined;

  const loadStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      const res = await driveApi.getStatus(true);
      setStatus(res.status);
      return res.status;
    } catch (err) {
      setError(err instanceof Error ? err.message : isAr ? 'تعذر التحقق من اتصال Google Drive.' : 'Failed to check Google Drive status.');
      return null;
    } finally {
      setStatusLoading(false);
    }
  }, [isAr]);

  const loadItems = useCallback(
    async (opts?: { append?: boolean; pageToken?: string; statusOverride?: DriveConnectionStatus | null }) => {
      const effectiveStatus = opts?.statusOverride !== undefined ? opts.statusOverride : status;
      if (!effectiveStatus?.connected) {
        setItems([]);
        setNextPageToken(undefined);
        return;
      }

      if (opts?.append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
        setError(null);
      }

      try {
        let parentId: string | undefined;
        if (!searchQuery.trim()) {
          if (currentFolderId) {
            parentId = currentFolderId;
          } else if (rootMode === 'content') {
            parentId = effectiveStatus.contentFolder?.id || 'content';
          } else if (rootMode === 'all') {
            parentId = 'root';
          }
        }

        const res = await driveApi.listFiles({
          parentId,
          q: searchQuery.trim() || undefined,
          mediaFilter,
          includeFolders: !searchQuery.trim() && mediaFilter === 'all',
          pageToken: opts?.pageToken,
          pageSize: 40,
        });

        setItems((prev) => (opts?.append ? [...prev, ...(res.items || [])] : res.items || []));
        setNextPageToken(res.nextPageToken);
      } catch (err) {
        setError(err instanceof Error ? err.message : isAr ? 'تعذر تحميل ملفات Google Drive.' : 'Failed to load Google Drive files.');
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [status, searchQuery, currentFolderId, rootMode, mediaFilter, isAr]
  );

  useEffect(() => {
    void (async () => {
      const st = await loadStatus();
      if (st?.connected) {
        await loadItems({ statusOverride: st });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!statusLoading && status?.connected) {
      void loadItems();
    }
  }, [status?.connected, statusLoading, rootMode, currentFolderId, mediaFilter, searchQuery, loadItems]);

  // Debounce search input
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearchQuery(searchInput.trim());
    }, 320);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const handleConnectPersonalDrive = async () => {
    setConnecting(true);
    setError(null);
    try {
      const res = await driveApi.getPersonalOAuthUrl('/app/storage?googleStatus=connected');
      window.location.href = res.authUrl;
    } catch (err) {
      setError(err instanceof Error ? err.message : isAr ? 'تعذر بدء ربط حساب Google.' : 'Failed to start Google Account OAuth.');
      setConnecting(false);
    }
  };

  const handleDisconnectPersonalDrive = async () => {
    setDisconnecting(true);
    setError(null);
    try {
      await driveApi.disconnectPersonalDrive();
      showToast(isAr ? 'تم فصل اتصال Google Drive الشخصي.' : 'Personal Google Drive disconnected.');
      setActiveItem(null);
      setFolderStack([]);
      const st = await loadStatus();
      if (st?.connected) {
        await loadItems({ statusOverride: st });
      } else {
        setItems([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : isAr ? 'تعذر فصل الاتصال.' : 'Failed to disconnect.');
    } finally {
      setDisconnecting(false);
    }
  };

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    const arr = Array.from(fileList).filter((f) => f.size > 0);
    if (!arr.length) return;
    if (!status?.connected) {
      setError(
        isAr
          ? 'يرجى ربط حساب Google Drive أولاً لرفع ملفات المحتوى.'
          : 'Please connect Google Drive first to upload content media.'
      );
      return;
    }

    const abortController = new AbortController();
    uploadAbortRef.current = abortController;
    setUploading(true);
    setError(null);

    // Default destination: current browsed folder if inside one, otherwise user's `content` folder (enforced by server when parentId is omitted)
    const targetParentId = currentFolderId || (rootMode === 'content' ? status.contentFolder?.id : undefined);

    let uploadedCount = 0;
    const errors: string[] = [];

    try {
      for (let i = 0; i < arr.length; i++) {
        if (abortController.signal.aborted) break;
        const file = arr[i];
        setUploadFileName(file.name);
        setUploadQueueCount({ current: i + 1, total: arr.length });
        setUploadProgress({ bytesUploaded: 0, totalBytes: file.size, percent: 0, transport: 'direct_drive' });

        try {
          const created = await driveApi.uploadFileResumable(file, {
            parentId: targetParentId,
            signal: abortController.signal,
            onProgress: (p) => setUploadProgress(p),
          });
          uploadedCount++;
          setActiveItem(created);
        } catch (err) {
          if (abortController.signal.aborted) break;
          errors.push(`${file.name}: ${err instanceof Error ? err.message : 'Upload failed'}`);
        }
      }

      if (errors.length) {
        setError(errors.join(' | '));
      }
      if (uploadedCount > 0) {
        showToast(
          isAr
            ? `تم رفع ${uploadedCount} ملف مباشرة إلى Google Drive.`
            : `Uploaded ${uploadedCount} file${uploadedCount === 1 ? '' : 's'} directly to Google Drive.`
        );
        await loadItems();
      }
    } finally {
      uploadAbortRef.current = null;
      setUploading(false);
      setUploadFileName(null);
      setUploadQueueCount(null);
      setUploadProgress(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleCancelUpload = () => {
    uploadAbortRef.current?.abort();
  };

  const handleCreateFolder = async () => {
    const name = newFolderName.trim();
    if (!name || !status?.connected) return;
    setCreatingFolder(true);
    setError(null);
    try {
      const parentId = currentFolderId || (rootMode === 'content' ? status.contentFolder?.id || 'content' : 'root');
      await driveApi.createFolder(name, parentId);
      setNewFolderName('');
      setNewFolderOpen(false);
      showToast(isAr ? 'تم إنشاء المجلد في Google Drive.' : 'Folder created in Google Drive.');
      await loadItems();
    } catch (err) {
      setError(err instanceof Error ? err.message : isAr ? 'تعذر إنشاء المجلد.' : 'Failed to create folder.');
    } finally {
      setCreatingFolder(false);
    }
  };

  const handleConfirmTrash = async () => {
    if (!trashConfirmItem) return;
    setTrashing(true);
    setError(null);
    try {
      await driveApi.trashFile(trashConfirmItem.id);
      if (activeItem?.id === trashConfirmItem.id) {
        setActiveItem(null);
      }
      setTrashConfirmItem(null);
      showToast(isAr ? 'تم نقل الملف إلى سلة مهملات Google Drive.' : 'Moved to Google Drive Trash.');
      await loadItems();
    } catch (err) {
      setError(err instanceof Error ? err.message : isAr ? 'تعذر نقل الملف إلى سلة المهملات.' : 'Failed to move file to Trash.');
    } finally {
      setTrashing(false);
    }
  };

  const handleCopyDriveLink = async (item: DriveContentItem) => {
    const link = item.webViewLink || `https://drive.google.com/file/d/${item.id}/view`;
    try {
      await navigator.clipboard.writeText(link);
      showToast(isAr ? 'تم نسخ رابط Google Drive.' : 'Google Drive link copied.');
    } catch {
      setError(isAr ? 'تعذر نسخ الرابط.' : 'Could not copy link.');
    }
  };

  // Phase 4: Legacy Migration Loader & Action
  const loadLegacyMigration = useCallback(async () => {
    setMigrationLoading(true);
    setMigrationResult(null);
    try {
      const res = await driveApi.getLegacyMigrationStatus();
      setMigrationData(res);
      setSelectedLegacyIds(res.files.filter((f) => !f.alreadyCopiedToDrive).map((f) => f.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : isAr ? 'تعذر تحميل حالة الملفات القديمة.' : 'Failed to load legacy files status.');
    } finally {
      setMigrationLoading(false);
    }
  }, [isAr]);

  useEffect(() => {
    if (migrationOpen) {
      void loadLegacyMigration();
    }
  }, [migrationOpen, loadLegacyMigration]);

  const handleRunLegacyCopy = async () => {
    if (!selectedLegacyIds.length) return;
    setMigrating(true);
    setError(null);
    try {
      const res = await driveApi.copyLegacyFilesToDrive(selectedLegacyIds);
      setMigrationResult(res);
      showToast(
        isAr
          ? `تم نسخ ${res.copiedCount} ملف إلى مجلد content في Google Drive دون حذف النسخ القديمة.`
          : `Copied ${res.copiedCount} legacy file(s) to Google Drive content folder without modifying originals.`
      );
      await loadLegacyMigration();
      if (status?.connected) {
        await loadItems();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : isAr ? 'فشل نسخ الملفات إلى Google Drive.' : 'Failed to copy legacy files to Google Drive.');
    } finally {
      setMigrating(false);
    }
  };

  const closeMigrationModal = () => {
    setMigrationOpen(false);
    onMigrationModalClose?.();
  };

  const openFolder = (item: DriveContentItem) => {
    setFolderStack((prev) => [...prev, { id: item.id, name: item.name }]);
    setSearchInput('');
    setSearchQuery('');
    setActiveItem(null);
  };

  return (
    <div
      dir={isAr ? 'rtl' : 'ltr'}
      onDragOver={(e) => {
        if (!status?.connected) return;
        e.preventDefault();
        setDraggingOver(true);
      }}
      onDragLeave={() => setDraggingOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDraggingOver(false);
        if (status?.connected && e.dataTransfer.files?.length) {
          void handleUploadFiles(e.dataTransfer.files);
        }
      }}
      className="relative flex flex-col lg:flex-row flex-1 min-h-0 bg-[var(--ar-bg)] text-[var(--ar-text)] overflow-hidden"
    >
      {/* Drag-and-Drop Overlay */}
      {draggingOver && (
        <div className="absolute inset-0 z-50 bg-[var(--ar-primary)]/10 backdrop-blur-[2px] border-2 border-dashed border-[var(--ar-primary)] flex items-center justify-center pointer-events-none">
          <div className="px-6 py-4 rounded-2xl bg-[var(--ar-surface)] border border-[var(--ar-border)] shadow-xl text-sm font-semibold flex items-center gap-2.5">
            <Cloud className="w-5 h-5 text-[var(--ar-primary)]" />
            {isAr
              ? 'أفلت الملفات للرفع المباشر إلى مجلد content في Google Drive'
              : 'Drop files to upload directly to your Google Drive content folder'}
          </div>
        </div>
      )}

      {/* Left Drive Sidebar */}
      <aside className="w-full lg:w-64 shrink-0 border-b lg:border-b-0 lg:border-e border-[var(--ar-border)] bg-[var(--ar-surface)] flex flex-col">
        <div className="p-4 border-b border-[var(--ar-border)] space-y-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[var(--ar-primary)]/12 text-[var(--ar-primary)] flex items-center justify-center">
              <Cloud className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-[var(--ar-text)] leading-tight truncate">
                Google Drive
              </h2>
              <p className="text-[11px] text-[var(--ar-text-muted)] truncate">
                {isAr ? 'مخزن المحتوى الأساسي' : 'Primary Content Storage'}
              </p>
            </div>
          </div>

          <div className="flex gap-2">
            <button
              type="button"
              disabled={!status?.connected || uploading}
              onClick={() => fileInputRef.current?.click()}
              className="flex-1 h-9 rounded-lg bg-[var(--ar-primary)] text-white text-xs font-medium flex items-center justify-center gap-1.5 hover:opacity-90 disabled:opacity-50"
            >
              {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
              {isAr ? 'رفع إلى Drive' : 'Upload to Drive'}
            </button>
            <button
              type="button"
              disabled={!status?.connected}
              onClick={() => setNewFolderOpen(true)}
              title={isAr ? 'مجلد جديد في Drive' : 'New Drive Folder'}
              className="h-9 w-9 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface-muted)] hover:bg-[var(--ar-border)]/40 disabled:opacity-50 flex items-center justify-center text-[var(--ar-text)]"
            >
              <FolderPlus className="w-4 h-4" />
            </button>
          </div>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            onChange={(e) => e.target.files && void handleUploadFiles(e.target.files)}
            className="hidden"
          />
        </div>

        {/* Drive Roots */}
        <nav className="p-2 flex lg:flex-col gap-1 border-b border-[var(--ar-border)]">
          <button
            type="button"
            onClick={() => {
              setRootMode('content');
              setFolderStack([]);
              setSearchInput('');
              setSearchQuery('');
            }}
            className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs font-medium transition-colors ${
              rootMode === 'content'
                ? 'bg-[var(--ar-primary)]/12 text-[var(--ar-primary)]'
                : 'text-[var(--ar-text-muted)] hover:text-[var(--ar-text)] hover:bg-[var(--ar-surface-muted)]'
            }`}
          >
            <span className="flex items-center gap-2 truncate">
              <FolderOpen className="w-4 h-4 shrink-0" />
              <span className="truncate">{isAr ? 'مجلد content (الافتراضي)' : 'content Folder (Default)'}</span>
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setRootMode('all');
              setFolderStack([]);
              setSearchInput('');
              setSearchQuery('');
            }}
            className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs font-medium transition-colors ${
              rootMode === 'all'
                ? 'bg-[var(--ar-primary)]/12 text-[var(--ar-primary)]'
                : 'text-[var(--ar-text-muted)] hover:text-[var(--ar-text)] hover:bg-[var(--ar-surface-muted)]'
            }`}
          >
            <span className="flex items-center gap-2 truncate">
              <HardDrive className="w-4 h-4 shrink-0" />
              <span className="truncate">{isAr ? 'كل ملفات Google Drive' : 'All Google Drive'}</span>
            </span>
          </button>
        </nav>

        {/* Media Filters */}
        <div className="p-2 flex-1 overflow-x-auto lg:overflow-y-auto flex lg:flex-col gap-1">
          <div className="hidden lg:block px-3 pt-1 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--ar-text-muted)]">
            {isAr ? 'تصفية النوع' : 'Filter By Type'}
          </div>
          {MEDIA_FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => setMediaFilter(opt.key)}
              className={`shrink-0 flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs transition-colors ${
                mediaFilter === opt.key
                  ? 'bg-[var(--ar-surface-muted)] text-[var(--ar-text)] font-medium'
                  : 'text-[var(--ar-text-muted)] hover:text-[var(--ar-text)] hover:bg-[var(--ar-surface-muted)]/60'
              }`}
            >
              <span>{isAr ? opt.ar : opt.en}</span>
            </button>
          ))}
        </div>

        {/* Connection Ownership & Phase 4 Migration Footer */}
        <div className="p-3 border-t border-[var(--ar-border)] space-y-2.5 bg-[var(--ar-surface)]">
          {statusLoading ? (
            <div className="flex items-center gap-2 text-xs text-[var(--ar-text-muted)]">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              {isAr ? 'جارٍ التحقق من Google Drive...' : 'Checking Drive connection...'}
            </div>
          ) : status?.connected ? (
            <div className="rounded-xl border border-[var(--ar-border)] bg-[var(--ar-surface-muted)]/60 p-2.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {status.connectionScope === 'user'
                    ? isAr ? 'Drive الشخصي متصل' : 'Personal Drive'
                    : isAr ? 'اتصال مساحة العمل' : 'Workspace Fallback'}
                </span>
                {status.schedulingReady || status.hasRefreshToken ? (
                  <span
                    title={isAr ? 'جاهز للنشر المجدول تلقائيًا' : 'Offline refresh token ready for scheduled publishing'}
                    className="inline-flex items-center gap-1 text-[10px] text-emerald-600 dark:text-emerald-400"
                  >
                    <ShieldCheck className="w-3 h-3" />
                    {isAr ? 'جدولة مفعلة' : 'Offline Ready'}
                  </span>
                ) : (
                  <span
                    title={isAr ? 'أعد الربط لتفعيل النشر المجدول' : 'Reconnect to enable background scheduled publishing'}
                    className="inline-flex items-center gap-1 text-[10px] text-amber-600 dark:text-amber-400"
                  >
                    <AlertTriangle className="w-3 h-3" />
                    {isAr ? 'جلسة مؤقتة' : 'Session Only'}
                  </span>
                )}
              </div>

              {status.email && (
                <div className="text-[11px] text-[var(--ar-text-muted)] truncate" title={status.email}>
                  {status.email}
                </div>
              )}

              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {(status.connectionScope !== 'user' || !status.hasRefreshToken) && (
                  <button
                    type="button"
                    disabled={connecting}
                    onClick={() => void handleConnectPersonalDrive()}
                    className="flex-1 h-7 px-2 rounded-lg bg-[var(--ar-primary)] text-white text-[11px] font-medium hover:opacity-90 disabled:opacity-60"
                  >
                    {connecting
                      ? '...'
                      : status.connectionScope !== 'user'
                      ? isAr ? 'ربط حسابي' : 'Connect My Drive'
                      : isAr ? 'تفعيل الجدولة' : 'Enable Offline'}
                  </button>
                )}
                {status.connectionScope === 'user' && (
                  <button
                    type="button"
                    disabled={disconnecting}
                    onClick={() => void handleDisconnectPersonalDrive()}
                    className="h-7 px-2 rounded-lg border border-[var(--ar-border)] text-[11px] text-[var(--ar-text-muted)] hover:text-red-500 hover:border-red-400/50"
                  >
                    {disconnecting ? '...' : isAr ? 'فصل' : 'Disconnect'}
                  </button>
                )}
              </div>
            </div>
          ) : (
            <button
              type="button"
              disabled={connecting}
              onClick={() => void handleConnectPersonalDrive()}
              className="w-full h-9 rounded-lg bg-[var(--ar-primary)] text-white text-xs font-medium flex items-center justify-center gap-1.5 hover:opacity-90"
            >
              {connecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Cloud className="w-3.5 h-3.5" />}
              {isAr ? 'ربط حساب Google' : 'Connect Google Account'}
            </button>
          )}

          {/* Optional Phase 4 Legacy Copy Trigger */}
          <button
            type="button"
            onClick={() => setMigrationOpen(true)}
            className="w-full px-2.5 py-2 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface-muted)]/50 hover:bg-[var(--ar-surface-muted)] text-[11px] font-medium text-[var(--ar-text)] flex items-center justify-between gap-2 transition-colors"
          >
            <span className="flex items-center gap-1.5 truncate">
              <ArrowRightLeft className="w-3.5 h-3.5 text-[var(--ar-primary)] shrink-0" />
              <span className="truncate">{isAr ? 'نسخ الملفات القديمة إلى Drive' : 'Copy Legacy Files to Drive'}</span>
            </span>
          </button>
        </div>
      </aside>

      {/* Main Drive Content Area */}
      <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Toolbar */}
        <div className="p-3 border-b border-[var(--ar-border)] bg-[var(--ar-surface)] flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-[var(--ar-text-muted)] absolute top-1/2 -translate-y-1/2 start-3" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={isAr ? 'ابحث في جميع ملفات Google Drive...' : 'Search across all accessible Google Drive files...'}
              className="w-full h-9 ps-9 pe-8 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-bg)] text-xs text-[var(--ar-text)] placeholder:text-[var(--ar-text-muted)] focus:outline-none focus:border-[var(--ar-primary)]"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput('');
                  setSearchQuery('');
                }}
                className="absolute top-1/2 -translate-y-1/2 end-2 text-[var(--ar-text-muted)] hover:text-[var(--ar-text)]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void loadItems()}
              disabled={loading || !status?.connected}
              title={isAr ? 'تحديث' : 'Refresh'}
              className="h-9 w-9 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-bg)] hover:bg-[var(--ar-surface-muted)] flex items-center justify-center text-[var(--ar-text-muted)] hover:text-[var(--ar-text)] disabled:opacity-50"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <div className="flex rounded-lg border border-[var(--ar-border)] overflow-hidden">
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                className={`h-9 w-9 flex items-center justify-center ${
                  viewMode === 'grid' ? 'bg-[var(--ar-primary)]/12 text-[var(--ar-primary)]' : 'bg-[var(--ar-bg)] text-[var(--ar-text-muted)]'
                }`}
              >
                <Grid className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={`h-9 w-9 flex items-center justify-center ${
                  viewMode === 'list' ? 'bg-[var(--ar-primary)]/12 text-[var(--ar-primary)]' : 'bg-[var(--ar-bg)] text-[var(--ar-text-muted)]'
                }`}
              >
                <List className="w-4 h-4" />
              </button>
            </div>
            <button
              type="button"
              onClick={() => setDetailsOpen((v) => !v)}
              title={isAr ? 'تفاصيل ومعاينة' : 'Preview & Details'}
              className={`h-9 w-9 rounded-lg border border-[var(--ar-border)] flex items-center justify-center ${
                detailsOpen ? 'bg-[var(--ar-primary)]/12 text-[var(--ar-primary)]' : 'bg-[var(--ar-bg)] text-[var(--ar-text-muted)]'
              }`}
            >
              <Info className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Breadcrumbs Bar */}
        {status?.connected && (
          <div className="px-4 py-2 border-b border-[var(--ar-border)] bg-[var(--ar-surface)]/50 flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1 overflow-x-auto">
              <button
                type="button"
                onClick={() => setFolderStack([])}
                className="font-medium text-[var(--ar-text)] hover:text-[var(--ar-primary)] shrink-0"
              >
                {searchQuery
                  ? isAr ? `نتائج البحث: "${searchQuery}"` : `Search results: "${searchQuery}"`
                  : rootMode === 'content'
                  ? `Google Drive / ${status.contentFolder?.name || 'content'}`
                  : isAr ? 'Google Drive (كل الملفات)' : 'Google Drive (My Drive)'}
              </button>
              {!searchQuery &&
                folderStack.map((node, idx) => (
                  <React.Fragment key={node.id}>
                    <ChevronRight className="w-3.5 h-3.5 text-[var(--ar-text-muted)] shrink-0" />
                    <button
                      type="button"
                      onClick={() => setFolderStack((prev) => prev.slice(0, idx + 1))}
                      className="text-[var(--ar-text-muted)] hover:text-[var(--ar-text)] truncate max-w-[160px]"
                    >
                      {node.name}
                    </button>
                  </React.Fragment>
                ))}
            </div>
            <span className="text-[11px] text-[var(--ar-text-muted)] shrink-0">
              {items.length} {isAr ? 'عنصر' : items.length === 1 ? 'item' : 'items'}
            </span>
          </div>
        )}

        {/* Active Upload Progress Bar */}
        {uploading && uploadProgress && (
          <div className="px-4 py-2.5 border-b border-[var(--ar-border)] bg-[var(--ar-primary)]/8 flex items-center gap-3">
            <Loader2 className="w-4 h-4 text-[var(--ar-primary)] animate-spin shrink-0" />
            <div className="flex-1 min-w-0 space-y-1">
              <div className="flex items-center justify-between text-xs gap-2">
                <span className="font-medium truncate">
                  {uploadQueueCount && uploadQueueCount.total > 1
                    ? `(${uploadQueueCount.current}/${uploadQueueCount.total}) `
                    : ''}
                  {uploadFileName}
                </span>
                <span className="text-[11px] text-[var(--ar-text-muted)] tabular-nums shrink-0">
                  {uploadProgress.percent}% ({formatBytes(uploadProgress.bytesUploaded)} / {formatBytes(uploadProgress.totalBytes)})
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-[var(--ar-border)] overflow-hidden">
                <div
                  className="h-full bg-[var(--ar-primary)] transition-all duration-150"
                  style={{ width: `${uploadProgress.percent}%` }}
                />
              </div>
            </div>
            <button
              type="button"
              onClick={handleCancelUpload}
              className="h-7 px-2.5 rounded-lg border border-[var(--ar-border)] text-[11px] hover:bg-[var(--ar-surface)]"
            >
              {isAr ? 'إلغاء' : 'Cancel'}
            </button>
          </div>
        )}

        {/* Error & Toast Banners */}
        {error && (
          <div className="mx-4 mt-3 px-3 py-2 rounded-lg border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-400 flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              {error}
            </span>
            <button type="button" onClick={() => setError(null)}>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {toast && (
          <div className="mx-4 mt-3 px-3 py-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
            <Check className="w-4 h-4 shrink-0" />
            {toast}
          </div>
        )}

        {/* Content Grid / List or Not-Connected State */}
        <div className="flex-1 overflow-y-auto p-4">
          {statusLoading ? (
            <div className="h-full flex items-center justify-center text-sm text-[var(--ar-text-muted)] gap-2">
              <Loader2 className="w-5 h-5 animate-spin text-[var(--ar-primary)]" />
              {isAr ? 'جارٍ الاتصال بـ Google Drive...' : 'Connecting to Google Drive...'}
            </div>
          ) : !status?.connected ? (
            <div className="h-full flex flex-col items-center justify-center text-center max-w-md mx-auto space-y-4">
              <div className="w-16 h-16 rounded-2xl bg-[var(--ar-primary)]/12 text-[var(--ar-primary)] flex items-center justify-center">
                <CloudOff className="w-8 h-8" />
              </div>
              <div className="space-y-1.5">
                <h3 className="text-base font-bold text-[var(--ar-text)]">
                  {isAr ? 'اربط حساب Google لتفعيل Google Drive وتخزين ملفات المحتوى' : 'Connect Google Account for Content Media Storage'}
                </h3>
                <p className="text-xs text-[var(--ar-text-muted)] leading-relaxed">
                  {isAr
                    ? 'ربط حساب Google مرة واحدة يفعّل Google Drive هنا (مجلد content) كمصدر التخزين الأساسي لملفات المحتوى، إلى جانب Gmail وCalendar وContacts تلقائيًا.'
                    : 'Connecting your Google Account once activates Google Drive (content folder) as your primary content media storage alongside Gmail, Calendar, and Contacts.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  disabled={connecting}
                  onClick={() => void handleConnectPersonalDrive()}
                  className="h-10 px-5 rounded-xl bg-[var(--ar-primary)] text-white text-xs font-semibold flex items-center gap-2 hover:opacity-90 disabled:opacity-60"
                >
                  {connecting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Cloud className="w-4 h-4" />}
                  {isAr ? 'ربط حساب Google' : 'Connect Google Account'}
                </button>
                {onSwitchToLegacy && (
                  <button
                    type="button"
                    onClick={onSwitchToLegacy}
                    className="h-10 px-4 rounded-xl border border-[var(--ar-border)] text-xs font-medium text-[var(--ar-text)] hover:bg-[var(--ar-surface-muted)]"
                  >
                    {isAr ? 'عرض الملفات القديمة' : 'View Legacy Files'}
                  </button>
                )}
              </div>
            </div>
          ) : loading ? (
            <div className="h-48 flex items-center justify-center text-xs text-[var(--ar-text-muted)] gap-2">
              <Loader2 className="w-5 h-5 animate-spin text-[var(--ar-primary)]" />
              {isAr ? 'جارٍ تحميل الملفات من Google Drive...' : 'Loading files from Google Drive...'}
            </div>
          ) : items.length === 0 ? (
            <div className="h-64 flex flex-col items-center justify-center text-center space-y-3 text-[var(--ar-text-muted)]">
              <FolderOpen className="w-10 h-10 opacity-50" />
              <div className="space-y-1">
                <p className="text-sm font-medium text-[var(--ar-text)]">
                  {searchQuery
                    ? isAr ? 'لا توجد نتائج مطابقة في Google Drive' : 'No matching files in Google Drive'
                    : isAr ? 'هذا المجلد فارغ حاليًا' : 'This folder is currently empty'}
                </p>
                <p className="text-xs">
                  {isAr
                    ? 'اسحب وأفلت الصور أو الفيديوهات هنا للرفع المباشر إلى Google Drive.'
                    : 'Drag and drop images or videos here to upload directly to Google Drive.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="h-9 px-4 rounded-lg bg-[var(--ar-primary)] text-white text-xs font-medium inline-flex items-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5" />
                {isAr ? 'رفع ملفات الآن' : 'Upload Files Now'}
              </button>
            </div>
          ) : viewMode === 'grid' ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3">
              {items.map((item) => {
                const selected = activeItem?.id === item.id;
                return (
                  <div
                    key={item.id}
                    onClick={() => {
                      if (item.isFolder) {
                        openFolder(item);
                      } else {
                        setActiveItem(item);
                        setDetailsOpen(true);
                      }
                    }}
                    className={`group cursor-pointer rounded-xl border transition-all overflow-hidden bg-[var(--ar-surface)] ${
                      selected
                        ? 'border-[var(--ar-primary)] ring-2 ring-[var(--ar-primary)]/25'
                        : 'border-[var(--ar-border)] hover:border-[var(--ar-primary)]/50'
                    }`}
                  >
                    <div className="aspect-[4/3] bg-[var(--ar-surface-muted)] flex items-center justify-center relative overflow-hidden">
                      {!item.isFolder && (item.thumbnailUrl || (item.mimeType.startsWith('image/') && item.previewUrl)) ? (
                        <img
                          src={item.thumbnailUrl || item.previewUrl}
                          alt={item.name}
                          loading="lazy"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        renderDriveFileIcon(item.mimeType, item.isFolder, 'w-9 h-9')
                      )}
                      {item.mimeType.startsWith('video/') && (
                        <span className="absolute bottom-1.5 end-1.5 px-1.5 py-0.5 rounded bg-black/70 text-[10px] text-white font-medium">
                          VIDEO
                        </span>
                      )}
                    </div>
                    <div className="p-2.5 space-y-0.5">
                      <div className="text-xs font-medium text-[var(--ar-text)] truncate" title={item.name}>
                        {item.name}
                      </div>
                      <div className="text-[10px] text-[var(--ar-text-muted)] flex items-center justify-between">
                        <span>{item.isFolder ? (isAr ? 'مجلد' : 'Folder') : formatBytes(item.sizeBytes ?? 0)}</span>
                        {item.modifiedTime && (
                          <span>{new Date(item.modifiedTime).toLocaleDateString()}</span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="rounded-xl border border-[var(--ar-border)] bg-[var(--ar-surface)] overflow-hidden">
              <table className="w-full text-xs">
                <thead className="bg-[var(--ar-surface-muted)]/70 text-[var(--ar-text-muted)] border-b border-[var(--ar-border)]">
                  <tr>
                    <th className="text-start px-3 py-2 font-medium">{isAr ? 'الاسم' : 'Name'}</th>
                    <th className="text-start px-3 py-2 font-medium hidden sm:table-cell">{isAr ? 'النوع' : 'Type'}</th>
                    <th className="text-start px-3 py-2 font-medium">{isAr ? 'الحجم' : 'Size'}</th>
                    <th className="text-start px-3 py-2 font-medium hidden md:table-cell">{isAr ? 'آخر تعديل' : 'Modified'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--ar-border)]">
                  {items.map((item) => {
                    const selected = activeItem?.id === item.id;
                    return (
                      <tr
                        key={item.id}
                        onClick={() => {
                          if (item.isFolder) {
                            openFolder(item);
                          } else {
                            setActiveItem(item);
                            setDetailsOpen(true);
                          }
                        }}
                        className={`cursor-pointer transition-colors ${
                          selected ? 'bg-[var(--ar-primary)]/10' : 'hover:bg-[var(--ar-surface-muted)]/50'
                        }`}
                      >
                        <td className="px-3 py-2.5 flex items-center gap-2.5 max-w-[260px]">
                          {renderDriveFileIcon(item.mimeType, item.isFolder, 'w-4 h-4 shrink-0')}
                          <span className="truncate font-medium text-[var(--ar-text)]">{item.name}</span>
                        </td>
                        <td className="px-3 py-2.5 text-[var(--ar-text-muted)] hidden sm:table-cell truncate max-w-[160px]">
                          {item.isFolder ? (isAr ? 'مجلد' : 'Folder') : item.mimeType}
                        </td>
                        <td className="px-3 py-2.5 text-[var(--ar-text-muted)] tabular-nums">
                          {item.isFolder ? '—' : formatBytes(item.sizeBytes ?? 0)}
                        </td>
                        <td className="px-3 py-2.5 text-[var(--ar-text-muted)] hidden md:table-cell">
                          {item.modifiedTime ? new Date(item.modifiedTime).toLocaleDateString() : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {nextPageToken && (
            <div className="mt-4 flex justify-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void loadItems({ append: true, pageToken: nextPageToken })}
                className="h-9 px-4 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface)] hover:bg-[var(--ar-surface-muted)] text-xs font-medium flex items-center gap-2"
              >
                {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {isAr ? 'تحميل المزيد' : 'Load More'}
              </button>
            </div>
          )}
        </div>
      </main>

      {/* Right Preview & Inspector Drawer */}
      {detailsOpen && activeItem && !activeItem.isFolder && (
        <aside className="w-full lg:w-80 shrink-0 border-t lg:border-t-0 lg:border-s border-[var(--ar-border)] bg-[var(--ar-surface)] flex flex-col overflow-y-auto">
          <div className="p-3 border-b border-[var(--ar-border)] flex items-center justify-between gap-2">
            <span className="text-xs font-semibold truncate">{activeItem.name}</span>
            <button
              type="button"
              onClick={() => setDetailsOpen(false)}
              className="p-1 rounded hover:bg-[var(--ar-surface-muted)] text-[var(--ar-text-muted)]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-3 space-y-4">
            {/* Live Streaming Preview */}
            <div className="rounded-xl overflow-hidden border border-[var(--ar-border)] bg-black/5 dark:bg-black/30 flex items-center justify-center min-h-[160px]">
              {activeItem.mimeType.startsWith('image/') && activeItem.previewUrl ? (
                <img
                  src={activeItem.previewUrl}
                  alt={activeItem.name}
                  className="max-h-60 w-full object-contain"
                />
              ) : activeItem.mimeType.startsWith('video/') && activeItem.previewUrl ? (
                <video
                  key={activeItem.id}
                  src={activeItem.previewUrl}
                  controls
                  preload="metadata"
                  className="max-h-60 w-full bg-black"
                />
              ) : activeItem.mimeType.startsWith('audio/') && activeItem.previewUrl ? (
                <div className="p-4 w-full">
                  <audio key={activeItem.id} src={activeItem.previewUrl} controls className="w-full" />
                </div>
              ) : activeItem.thumbnailUrl ? (
                <img src={activeItem.thumbnailUrl} alt={activeItem.name} className="max-h-56 w-full object-contain" />
              ) : (
                <div className="py-10 flex flex-col items-center gap-2 text-[var(--ar-text-muted)]">
                  {renderDriveFileIcon(activeItem.mimeType, false, 'w-10 h-10')}
                  <span className="text-[11px]">{isAr ? 'معاينة غير متاحة لهذا النوع' : 'Preview unavailable for this file type'}</span>
                </div>
              )}
            </div>

            {/* Quick Actions */}
            <div className="grid grid-cols-2 gap-2">
              {activeItem.webViewLink && (
                <a
                  href={activeItem.webViewLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="h-8 px-2.5 rounded-lg border border-[var(--ar-border)] hover:bg-[var(--ar-surface-muted)] text-xs font-medium flex items-center justify-center gap-1.5"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  {isAr ? 'فتح في Drive' : 'Open in Drive'}
                </a>
              )}
              <button
                type="button"
                onClick={() => void handleCopyDriveLink(activeItem)}
                className="h-8 px-2.5 rounded-lg border border-[var(--ar-border)] hover:bg-[var(--ar-surface-muted)] text-xs font-medium flex items-center justify-center gap-1.5"
              >
                <Copy className="w-3.5 h-3.5" />
                {isAr ? 'نسخ الرابط' : 'Copy Link'}
              </button>
              <button
                type="button"
                onClick={() => setTrashConfirmItem(activeItem)}
                className="col-span-2 h-8 px-2.5 rounded-lg border border-red-500/30 text-red-600 dark:text-red-400 hover:bg-red-500/10 text-xs font-medium flex items-center justify-center gap-1.5"
              >
                <Trash2 className="w-3.5 h-3.5" />
                {isAr ? 'نقل إلى سلة مهملات Drive' : 'Move to Drive Trash'}
              </button>
            </div>

            {/* File Metadata */}
            <div className="space-y-2 pt-2 border-t border-[var(--ar-border)] text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-[var(--ar-text-muted)]">{isAr ? 'المصدر' : 'Storage'}</span>
                <span className="font-medium text-emerald-600 dark:text-emerald-400">Google Drive</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[var(--ar-text-muted)]">{isAr ? 'الحجم' : 'Size'}</span>
                <span className="tabular-nums">{formatBytes(activeItem.sizeBytes ?? 0)}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[var(--ar-text-muted)]">{isAr ? 'النوع' : 'MIME Type'}</span>
                <span className="truncate max-w-[170px]" title={activeItem.mimeType}>
                  {activeItem.mimeType}
                </span>
              </div>
              {activeItem.modifiedTime && (
                <div className="flex justify-between gap-2">
                  <span className="text-[var(--ar-text-muted)]">{isAr ? 'آخر تعديل' : 'Modified'}</span>
                  <span>{new Date(activeItem.modifiedTime).toLocaleString()}</span>
                </div>
              )}
              <div className="flex justify-between gap-2">
                <span className="text-[var(--ar-text-muted)]">Drive File ID</span>
                <span className="font-mono text-[10px] truncate max-w-[155px]" title={activeItem.id}>
                  {activeItem.id}
                </span>
              </div>
            </div>
          </div>
        </aside>
      )}

      {/* New Drive Folder Modal */}
      {newFolderOpen && (
        <div className="fixed inset-0 z-[95] flex items-center justify-center bg-black/55 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-[var(--ar-border)] bg-[var(--ar-surface)] p-5 space-y-4 shadow-2xl">
            <h3 className="text-sm font-semibold text-[var(--ar-text)]">
              {isAr ? 'إنشاء مجلد جديد في Google Drive' : 'New Google Drive Folder'}
            </h3>
            <input
              type="text"
              autoFocus
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void handleCreateFolder()}
              placeholder={isAr ? 'اسم المجلد...' : 'Folder name...'}
              className="w-full h-9 px-3 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-bg)] text-xs text-[var(--ar-text)] focus:outline-none focus:border-[var(--ar-primary)]"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setNewFolderOpen(false)}
                className="h-8 px-3 rounded-lg border border-[var(--ar-border)] text-xs"
              >
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="button"
                disabled={creatingFolder || !newFolderName.trim()}
                onClick={() => void handleCreateFolder()}
                className="h-8 px-3 rounded-lg bg-[var(--ar-primary)] text-white text-xs font-medium disabled:opacity-50"
              >
                {creatingFolder ? '...' : isAr ? 'إنشاء' : 'Create'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Move to Drive Trash Confirmation */}
      {trashConfirmItem && (
        <div className="fixed inset-0 z-[95] flex items-center justify-center bg-black/55 p-4">
          <div className="w-full max-w-md rounded-2xl border border-[var(--ar-border)] bg-[var(--ar-surface)] p-5 space-y-4 shadow-2xl">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-sm font-semibold text-[var(--ar-text)]">
                  {isAr ? 'نقل الملف إلى سلة مهملات Google Drive؟' : 'Move file to Google Drive Trash?'}
                </h3>
                <p className="text-xs text-[var(--ar-text-muted)] mt-1">
                  {isAr
                    ? `سيتم نقل "${trashConfirmItem.name}" إلى سلة المهملات في Google Drive. إذا كان مرتبطًا بمنشور مجدول فقد يتعذر نشره.`
                    : `"${trashConfirmItem.name}" will be moved to your Google Drive Trash. Any scheduled posts referencing this file may fail if it remains trashed.`}
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setTrashConfirmItem(null)}
                className="h-8 px-3 rounded-lg border border-[var(--ar-border)] text-xs"
              >
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="button"
                disabled={trashing}
                onClick={() => void handleConfirmTrash()}
                className="h-8 px-3 rounded-lg bg-red-600 text-white text-xs font-medium disabled:opacity-60"
              >
                {trashing ? '...' : isAr ? 'نقل إلى السلة' : 'Move to Trash'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Phase 4: Optional, Non-Destructive Legacy-to-Drive Copy Modal */}
      {migrationOpen && (
        <div className="fixed inset-0 z-[95] flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-2xl max-h-[85vh] rounded-2xl border border-[var(--ar-border)] bg-[var(--ar-surface)] shadow-2xl flex flex-col overflow-hidden">
            <div className="p-4 border-b border-[var(--ar-border)] flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-[var(--ar-text)] flex items-center gap-2">
                  <ArrowRightLeft className="w-4 h-4 text-[var(--ar-primary)]" />
                  {isAr ? 'نسخ الملفات القديمة إلى Google Drive (اختياري وآمن)' : 'Copy Legacy Server Files to Google Drive (Optional & Safe)'}
                </h3>
                <p className="text-[11px] text-[var(--ar-text-muted)] mt-0.5">
                  {isAr
                    ? 'نسخ غير هدّام: تبقى الملفات القديمة والمنشورات المجدولة الحالية كما هي دون حذف أو تعديل.'
                    : 'Non-destructive copy: existing legacy files and scheduled posts remain untouched and fully functional.'}
                </p>
              </div>
              <button
                type="button"
                onClick={closeMigrationModal}
                className="p-1.5 rounded-lg hover:bg-[var(--ar-surface-muted)] text-[var(--ar-text-muted)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 flex-1 overflow-y-auto space-y-3">
              {!status?.connected && (
                <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/10 text-xs text-amber-700 dark:text-amber-300 flex items-center justify-between gap-3">
                  <span>
                    {isAr
                      ? 'يرجى ربط حساب Google Drive أولاً لتتمكن من نسخ الملفات القديمة إليه.'
                      : 'Connect your Google Drive account first to copy legacy files into your content folder.'}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleConnectPersonalDrive()}
                    className="h-8 px-3 rounded-lg bg-[var(--ar-primary)] text-white text-xs font-medium shrink-0"
                  >
                    {isAr ? 'ربط Drive' : 'Connect Drive'}
                  </button>
                </div>
              )}

              {migrationLoading ? (
                <div className="py-10 flex items-center justify-center gap-2 text-xs text-[var(--ar-text-muted)]">
                  <Loader2 className="w-4 h-4 animate-spin text-[var(--ar-primary)]" />
                  {isAr ? 'جارٍ فحص الملفات القديمة...' : 'Scanning legacy files...'}
                </div>
              ) : migrationData ? (
                <>
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="p-2.5 rounded-xl bg-[var(--ar-surface-muted)]/70 border border-[var(--ar-border)]">
                      <div className="text-base font-bold tabular-nums">{migrationData.totalLegacyFiles}</div>
                      <div className="text-[10px] text-[var(--ar-text-muted)]">{isAr ? 'إجمالي القديمة' : 'Total Legacy'}</div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20">
                      <div className="text-base font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                        {migrationData.copiedCount}
                      </div>
                      <div className="text-[10px] text-[var(--ar-text-muted)]">{isAr ? 'تم نسخها لـ Drive' : 'Copied to Drive'}</div>
                    </div>
                    <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20">
                      <div className="text-base font-bold tabular-nums text-amber-600 dark:text-amber-400">
                        {migrationData.pendingCount}
                      </div>
                      <div className="text-[10px] text-[var(--ar-text-muted)]">{isAr ? 'متبقية' : 'Not Yet Copied'}</div>
                    </div>
                  </div>

                  {migrationResult && (
                    <div className="p-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-300 space-y-1">
                      <div className="font-semibold">
                        {isAr
                          ? `تم نسخ ${migrationResult.copiedCount} ملف إلى مجلد "${migrationResult.targetFolderName}" (${migrationResult.failedCount} فشل).`
                          : `Copied ${migrationResult.copiedCount} file(s) to "${migrationResult.targetFolderName}" (${migrationResult.failedCount} failed).`}
                      </div>
                    </div>
                  )}

                  {migrationData.files.length === 0 ? (
                    <div className="py-8 text-center text-xs text-[var(--ar-text-muted)]">
                      {isAr ? 'لا توجد ملفات قديمة على سيرفر MARKA.' : 'No legacy server files found.'}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-[var(--ar-text-muted)]">
                          {isAr ? 'اختر الملفات التي تريد نسخها إلى مجلد content:' : 'Select files to copy into your Drive content folder:'}
                        </span>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedLegacyIds(migrationData.files.filter((f) => !f.alreadyCopiedToDrive).map((f) => f.id))
                            }
                            className="text-[var(--ar-primary)] hover:underline"
                          >
                            {isAr ? 'تحديد غير المنسوخة' : 'Select Pending'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setSelectedLegacyIds([])}
                            className="text-[var(--ar-text-muted)] hover:underline"
                          >
                            {isAr ? 'مسح التحديد' : 'Clear'}
                          </button>
                        </div>
                      </div>

                      <div className="rounded-xl border border-[var(--ar-border)] divide-y divide-[var(--ar-border)] max-h-72 overflow-y-auto">
                        {migrationData.files.map((f) => {
                          const checked = selectedLegacyIds.includes(f.id);
                          return (
                            <label
                              key={f.id}
                              className="flex items-center justify-between gap-3 px-3 py-2 text-xs hover:bg-[var(--ar-surface-muted)]/50 cursor-pointer"
                            >
                              <span className="flex items-center gap-2.5 min-w-0">
                                <input
                                  type="checkbox"
                                  disabled={f.alreadyCopiedToDrive || migrating}
                                  checked={checked}
                                  onChange={(e) =>
                                    setSelectedLegacyIds((prev) =>
                                      e.target.checked ? [...prev, f.id] : prev.filter((id) => id !== f.id)
                                    )
                                  }
                                />
                                <span className="truncate font-medium">{f.name}</span>
                              </span>
                              <span className="flex items-center gap-2 shrink-0">
                                <span className="text-[11px] text-[var(--ar-text-muted)] tabular-nums">
                                  {formatBytes(f.sizeBytes)}
                                </span>
                                {f.alreadyCopiedToDrive ? (
                                  <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 text-[10px] font-medium">
                                    {isAr ? 'منسوخ في Drive' : 'In Drive'}
                                  </span>
                                ) : (
                                  <span className="px-2 py-0.5 rounded bg-[var(--ar-surface-muted)] text-[var(--ar-text-muted)] text-[10px]">
                                    {isAr ? 'قديم فقط' : 'Legacy Only'}
                                  </span>
                                )}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              ) : null}
            </div>

            <div className="p-4 border-t border-[var(--ar-border)] flex items-center justify-between gap-2 bg-[var(--ar-surface-muted)]/30">
              <span className="text-[11px] text-[var(--ar-text-muted)]">
                {isAr ? `المحدد: ${selectedLegacyIds.length} ملف` : `Selected: ${selectedLegacyIds.length} file(s)`}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={closeMigrationModal}
                  className="h-9 px-3 rounded-lg border border-[var(--ar-border)] text-xs"
                >
                  {isAr ? 'إغلاق' : 'Close'}
                </button>
                <button
                  type="button"
                  disabled={!status?.connected || migrating || selectedLegacyIds.length === 0}
                  onClick={() => void handleRunLegacyCopy()}
                  className="h-9 px-4 rounded-lg bg-[var(--ar-primary)] text-white text-xs font-medium flex items-center gap-2 hover:opacity-90 disabled:opacity-50"
                >
                  {migrating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowRightLeft className="w-3.5 h-3.5" />}
                  {isAr ? 'نسخ المحدد إلى Google Drive' : 'Copy Selected to Google Drive'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
