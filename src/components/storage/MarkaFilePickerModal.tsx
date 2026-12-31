import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  ChevronRight,
  Cloud,
  ExternalLink,
  Eye,
  File as FileIcon,
  FileSpreadsheet,
  FileText,
  Film,
  Folder,
  FolderPlus,
  HardDrive,
  Image as ImageIcon,
  Loader2,
  Music,
  RefreshCw,
  Search,
  Upload,
  X,
} from 'lucide-react';
import type {
  DriveConnectionStatus,
  DriveContentItem,
  StorageFileCategory,
  StorageFileRecord,
  StorageFolderRecord,
} from '../../types.ts';
import type { Lang } from '../../lib/i18n.ts';
import { driveApi, type DriveMediaFilter } from '../../lib/driveApi.ts';
import { fileToDataBase64, formatBytes, storageApi } from '../../lib/storageApi.ts';

export interface MarkaFilePickerModalProps {
  open: boolean;
  onClose: () => void;
  onSelect: (files: StorageFileRecord[]) => void;
  /** When provided, Google Drive files are returned directly by stable `driveFileId` without copying to MARKA server. */
  onSelectDriveFiles?: (files: DriveContentItem[]) => void;
  /** Defaults to `'drive'` when `onSelectDriveFiles` is provided, otherwise `'storage'`. */
  defaultSource?: 'drive' | 'storage';
  driveMediaFilter?: DriveMediaFilter;
  returnToPath?: string;
  multiple?: boolean;
  maxSelect?: number;
  allowedCategories?: StorageFileCategory[];
  allowedExtensions?: string[];
  title?: string;
  description?: string;
  language?: Lang;
  defaultFolderId?: string | null;
}

function getCategoryIcon(cat: StorageFileCategory, className = 'w-5 h-5') {
  switch (cat) {
    case 'image':
      return <ImageIcon className={`${className} text-emerald-500`} />;
    case 'video':
      return <Film className={`${className} text-purple-500`} />;
    case 'audio':
      return <Music className={`${className} text-amber-500`} />;
    case 'spreadsheet':
      return <FileSpreadsheet className={`${className} text-teal-600 dark:text-teal-400`} />;
    case 'document':
      return <FileText className={`${className} text-blue-500`} />;
    default:
      return <FileIcon className={`${className} text-[var(--ar-text-muted)]`} />;
  }
}

function classifyDriveItemCategory(item: DriveContentItem): StorageFileCategory {
  const mime = (item.mimeType || '').toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.includes('spreadsheet') || mime.includes('excel') || mime === 'text/csv') return 'spreadsheet';
  if (mime.includes('pdf') || mime.includes('document') || mime.startsWith('text/')) return 'document';
  return 'other';
}

export const MarkaFilePickerModal: React.FC<MarkaFilePickerModalProps> = ({
  open,
  onClose,
  onSelect,
  onSelectDriveFiles,
  defaultSource,
  driveMediaFilter,
  returnToPath = '/app/social',
  multiple = false,
  maxSelect = 10,
  allowedCategories,
  allowedExtensions,
  title,
  description,
  language = 'en',
  defaultFolderId = null,
}) => {
  const isAr = language === 'ar';
  const initialTab: 'drive' | 'storage' = defaultSource ?? (onSelectDriveFiles ? 'drive' : 'storage');
  const initialDriveFilter: DriveMediaFilter = useMemo(() => {
    if (driveMediaFilter) return driveMediaFilter;
    if (allowedCategories?.length === 1) {
      if (allowedCategories[0] === 'image') return 'image';
      if (allowedCategories[0] === 'video') return 'video';
      if (allowedCategories[0] === 'audio') return 'audio';
      if (allowedCategories[0] === 'document') return 'documents';
    }
    if (
      allowedCategories?.length === 2 &&
      allowedCategories.includes('image') &&
      allowedCategories.includes('video')
    ) {
      return 'media';
    }
    return 'all';
  }, [driveMediaFilter, allowedCategories]);

  const [tab, setTab] = useState<'drive' | 'storage'>(initialTab);

  // Legacy MARKA storage state
  const [folderId, setFolderId] = useState<string | null>(defaultFolderId);
  const [allFolders, setAllFolders] = useState<StorageFolderRecord[]>([]);
  const [files, setFiles] = useState<StorageFileRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<StorageFileCategory | 'all'>('all');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Google Drive state
  const [driveStatus, setDriveStatus] = useState<DriveConnectionStatus | null>(null);
  const [driveLocationMode, setDriveLocationMode] = useState<'content' | 'all_drive'>('content');
  const [driveBreadcrumbs, setDriveBreadcrumbs] = useState<Array<{ id: string; name: string }>>([]);
  const [driveSearch, setDriveSearch] = useState('');
  const [driveFilter, setDriveFilter] = useState<DriveMediaFilter>(initialDriveFilter);
  const [driveItems, setDriveItems] = useState<DriveContentItem[]>([]);
  const [driveNextPageToken, setDriveNextPageToken] = useState<string | undefined>(undefined);
  const [driveLoading, setDriveLoading] = useState(false);
  const [driveLoadingMore, setDriveLoadingMore] = useState(false);
  const [selectedDriveMap, setSelectedDriveMap] = useState<Record<string, DriveContentItem>>({});
  const [driveUploading, setDriveUploading] = useState(false);
  const [driveUploadPercent, setDriveUploadPercent] = useState(0);
  const [driveUploadLabel, setDriveUploadLabel] = useState<string | null>(null);
  const [importingDriveId, setImportingDriveId] = useState<string | null>(null);
  const [previewDriveItem, setPreviewDriveItem] = useState<DriveContentItem | null>(null);
  const [connectingDrive, setConnectingDrive] = useState(false);
  const driveFileInputRef = useRef<HTMLInputElement>(null);

  const activeDriveParentId = useMemo(() => {
    if (driveSearch.trim()) return '__all__';
    if (driveBreadcrumbs.length > 0) return driveBreadcrumbs[driveBreadcrumbs.length - 1].id;
    return driveLocationMode === 'content' ? 'content' : 'root';
  }, [driveSearch, driveBreadcrumbs, driveLocationMode]);

  const loadStorage = useCallback(async () => {
    if (!open || tab !== 'storage') return;
    setLoading(true);
    setError(null);
    try {
      const [res, folderRes] = await Promise.all([
        storageApi.listFiles({
          section: 'all',
          folderId: search.trim() ? '__any__' : folderId,
          category: categoryFilter,
          q: search.trim() || undefined,
          allowedCategories,
          extensions: allowedExtensions,
          sortBy: 'date',
          sortDir: 'desc',
        }),
        storageApi.listFolders(false),
      ]);
      setFiles(res.files || []);
      setAllFolders(folderRes.folders || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : isAr ? 'تعذر تحميل الملفات.' : 'Failed to load files.');
    } finally {
      setLoading(false);
    }
  }, [open, tab, folderId, search, categoryFilter, allowedCategories, allowedExtensions, isAr]);

  const loadDrive = useCallback(
    async (appendPageToken?: string) => {
      if (!open || tab !== 'drive') return;
      if (appendPageToken) setDriveLoadingMore(true);
      else setDriveLoading(true);
      setError(null);
      try {
        const statusRes = await driveApi.getStatus(false);
        setDriveStatus(statusRes.status);
        if (!statusRes.status.connected || statusRes.status.needsReauth) {
          setDriveItems([]);
          setDriveNextPageToken(undefined);
          return;
        }
        const res = await driveApi.listFiles({
          parentId: activeDriveParentId,
          q: driveSearch.trim() || undefined,
          mediaFilter: driveFilter,
          includeFolders: !driveSearch.trim(),
          pageToken: appendPageToken,
          pageSize: 40,
        });
        setDriveItems((prev) => (appendPageToken ? [...prev, ...(res.items || [])] : res.items || []));
        setDriveNextPageToken(res.nextPageToken);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : isAr
              ? 'يرجى ربط Google Drive لاستعراض ملفاتك.'
              : 'Connect your Google Drive account to browse your files.'
        );
      } finally {
        setDriveLoading(false);
        setDriveLoadingMore(false);
      }
    },
    [open, tab, activeDriveParentId, driveSearch, driveFilter, isAr]
  );

  useEffect(() => {
    if (!open) return;
    setSelectedIds([]);
    setSelectedDriveMap({});
    setSearch('');
    setDriveSearch('');
    setFolderId(defaultFolderId);
    setCategoryFilter('all');
    setDriveFilter(initialDriveFilter);
    setDriveLocationMode('content');
    setDriveBreadcrumbs([]);
    setPreviewDriveItem(null);
    setTab(initialTab);
    setError(null);
  }, [open, defaultFolderId, initialTab, initialDriveFilter]);

  useEffect(() => {
    if (!open) return;
    if (tab === 'storage') void loadStorage();
    else void loadDrive();
  }, [open, tab, loadStorage, loadDrive]);

  const visibleFolders = useMemo(() => {
    if (search.trim()) return [];
    return allFolders.filter((f) => (f.parentId ?? null) === folderId);
  }, [allFolders, folderId, search]);

  const breadcrumbs = useMemo(() => {
    const chain: StorageFolderRecord[] = [];
    let curId = folderId;
    const guard = new Set<string>();
    while (curId && !guard.has(curId)) {
      guard.add(curId);
      const found = allFolders.find((f) => f.id === curId);
      if (!found) break;
      chain.unshift(found);
      curId = found.parentId ?? null;
    }
    return chain;
  }, [allFolders, folderId]);

  const selectedFiles = useMemo(() => files.filter((f) => selectedIds.includes(f.id)), [files, selectedIds]);
  const selectedDriveFiles = useMemo(() => Object.values(selectedDriveMap), [selectedDriveMap]);

  const toggleSelect = (file: StorageFileRecord) => {
    if (!multiple) {
      setSelectedIds([file.id]);
      return;
    }
    setSelectedIds((prev) => {
      if (prev.includes(file.id)) return prev.filter((id) => id !== file.id);
      if (prev.length >= maxSelect) return prev;
      return [...prev, file.id];
    });
  };

  const toggleSelectDrive = (item: DriveContentItem) => {
    if (item.isFolder) {
      setDriveBreadcrumbs((prev) => [...prev, { id: item.id, name: item.name }]);
      return;
    }
    if (!onSelectDriveFiles) {
      void handleLegacyImportDriveItem(item);
      return;
    }
    if (item.mimeType.startsWith('application/vnd.google-apps.')) {
      setError(
        isAr
          ? 'مستندات Google (Docs/Sheets/Slides) لا يمكن إرفاقها كوسائط مباشرة. اختر ملف صورة أو فيديو.'
          : 'Google Workspace native docs cannot be attached as media directly. Choose an image, video, or binary file.'
      );
      return;
    }
    if (!multiple) {
      setSelectedDriveMap({ [item.id]: item });
      return;
    }
    setSelectedDriveMap((prev) => {
      const next = { ...prev };
      if (next[item.id]) {
        delete next[item.id];
        return next;
      }
      if (Object.keys(next).length >= maxSelect) return prev;
      next[item.id] = item;
      return next;
    });
  };

  const handleConnectDrive = async () => {
    setConnectingDrive(true);
    setError(null);
    try {
      const res = await driveApi.getPersonalOAuthUrl(returnToPath);
      if (res.authUrl) {
        window.location.assign(res.authUrl);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start Google Drive authorization.');
      setConnectingDrive(false);
    }
  };

  const handleDriveUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files;
    if (!list?.length) return;
    setDriveUploading(true);
    setDriveUploadPercent(0);
    setError(null);
    try {
      const uploadList = Array.from(list).slice(0, multiple ? maxSelect : 1);
      const targetParent =
        driveBreadcrumbs.length > 0
          ? driveBreadcrumbs[driveBreadcrumbs.length - 1].id
          : driveLocationMode === 'all_drive'
            ? 'content'
            : undefined;
      const uploadedItems: DriveContentItem[] = [];
      for (let idx = 0; idx < uploadList.length; idx++) {
        const f = uploadList[idx];
        setDriveUploadLabel(`${f.name} (${idx + 1}/${uploadList.length})`);
        const item = await driveApi.uploadFileResumable(f, {
          parentId: targetParent,
          onProgress: (p) => setDriveUploadPercent(p.percent),
        });
        uploadedItems.push(item);
      }
      await loadDrive();
      if (uploadedItems.length > 0 && onSelectDriveFiles) {
        setSelectedDriveMap((prev) => {
          const next = multiple ? { ...prev } : {};
          for (const it of uploadedItems) {
            if (Object.keys(next).length < maxSelect || !multiple) {
              next[it.id] = it;
            }
          }
          return next;
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google Drive upload failed.');
    } finally {
      setDriveUploading(false);
      setDriveUploadLabel(null);
      setDriveUploadPercent(0);
      if (driveFileInputRef.current) driveFileInputRef.current.value = '';
    }
  };

  const handleUploadLegacyStorage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files;
    if (!list?.length) return;
    setUploading(true);
    setError(null);
    try {
      const payloadFiles = await Promise.all(
        Array.from(list)
          .slice(0, 10)
          .map(async (f) => ({
            fileName: f.name,
            mimeType: f.type || 'application/octet-stream',
            dataBase64: await fileToDataBase64(f),
          }))
      );
      const res = await storageApi.uploadFiles({ folderId, visibility: 'shared', files: payloadFiles });
      if (res.errors?.length) {
        setError(res.errors.map((er) => `${er.fileName}: ${er.error}`).join(' | '));
      }
      await loadStorage();
      if (res.files?.length) {
        const newIds = res.files.map((f) => f.id);
        setSelectedIds((prev) =>
          multiple ? Array.from(new Set([...prev, ...newIds])).slice(0, maxSelect) : [newIds[0]]
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleCreateFolder = async () => {
    const name = newFolderName.trim();
    if (!name) return;
    try {
      await storageApi.createFolder({ name, parentId: folderId });
      setNewFolderName('');
      setCreatingFolder(false);
      await loadStorage();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create folder.');
    }
  };

  const handleLegacyImportDriveItem = async (item: DriveContentItem) => {
    setImportingDriveId(item.id);
    setError(null);
    try {
      const res = await storageApi.importFromDrive({
        driveFileId: item.id,
        name: item.name,
        mimeType: item.mimeType,
        folderId,
      });
      onSelect([res.file]);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import from Google Drive.');
    } finally {
      setImportingDriveId(null);
    }
  };

  if (!open) return null;

  const isDriveConnected = Boolean(driveStatus?.connected && !driveStatus?.needsReauth);

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
      dir={isAr ? 'rtl' : 'ltr'}
    >
      <div className="w-full max-w-5xl max-h-[88vh] flex flex-col rounded-2xl border border-[var(--ar-border)] bg-[var(--ar-surface)] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--ar-border)] bg-[var(--ar-surface-muted)]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[var(--ar-primary)]/12 text-[var(--ar-primary)] flex items-center justify-center shrink-0">
              {tab === 'drive' ? <Cloud className="w-4.5 h-4.5" /> : <HardDrive className="w-4.5 h-4.5" />}
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-[var(--ar-text)] truncate">
                {title ||
                  (onSelectDriveFiles
                    ? isAr
                      ? 'اختيار وسائط من Google Drive'
                      : 'Select Media from Google Drive'
                    : isAr
                      ? 'اختيار ملف'
                      : 'Select File')}
              </h3>
              <p className="text-xs text-[var(--ar-text-muted)] truncate">
                {description ||
                  (multiple
                    ? isAr
                      ? `يمكنك اختيار حتى ${maxSelect} ملفات أو الرفع مباشرة إلى مجلد content في Drive`
                      : `Choose up to ${maxSelect} files from Drive or upload directly to your Drive content folder`
                    : isAr
                      ? 'اختر ملفًا من Google Drive أو ارفع ملفًا جديدًا'
                      : 'Choose any accessible file from your Google Drive or upload a new one')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-[var(--ar-text-muted)] hover:text-[var(--ar-text)] hover:bg-[var(--ar-surface)] transition-colors cursor-pointer"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Source Tabs & Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 border-b border-[var(--ar-border)] bg-[var(--ar-surface)]">
          <div className="flex items-center gap-1 rounded-xl bg-[var(--ar-surface-muted)] p-1 border border-[var(--ar-border)]">
            <button
              type="button"
              onClick={() => setTab('drive')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                tab === 'drive'
                  ? 'bg-[var(--ar-surface)] text-[var(--ar-text)] shadow-sm'
                  : 'text-[var(--ar-text-muted)] hover:text-[var(--ar-text)]'
              }`}
            >
              <Cloud className="w-3.5 h-3.5" />
              <span>Google Drive</span>
            </button>
            <button
              type="button"
              onClick={() => setTab('storage')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                tab === 'storage'
                  ? 'bg-[var(--ar-surface)] text-[var(--ar-text)] shadow-sm'
                  : 'text-[var(--ar-text-muted)] hover:text-[var(--ar-text)]'
              }`}
            >
              <HardDrive className="w-3.5 h-3.5" />
              <span>
                {onSelectDriveFiles
                  ? isAr
                    ? 'ملفات MARKA القديمة'
                    : 'Legacy MARKA Files'
                  : isAr
                    ? 'تخزين MARKA'
                    : 'MARKA Storage'}
              </span>
            </button>
          </div>

          {tab === 'drive' && isDriveConnected && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 rounded-lg bg-[var(--ar-surface-muted)] p-0.5 border border-[var(--ar-border)] text-[11px]">
                <button
                  type="button"
                  onClick={() => {
                    setDriveLocationMode('content');
                    setDriveBreadcrumbs([]);
                  }}
                  className={`px-2 py-1 rounded-md font-medium cursor-pointer ${
                    driveLocationMode === 'content' && driveBreadcrumbs.length === 0
                      ? 'bg-[var(--ar-surface)] text-[var(--ar-text)] shadow-sm'
                      : 'text-[var(--ar-text-muted)] hover:text-[var(--ar-text)]'
                  }`}
                >
                  content
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setDriveLocationMode('all_drive');
                    setDriveBreadcrumbs([]);
                  }}
                  className={`px-2 py-1 rounded-md font-medium cursor-pointer ${
                    driveLocationMode === 'all_drive' && driveBreadcrumbs.length === 0
                      ? 'bg-[var(--ar-surface)] text-[var(--ar-text)] shadow-sm'
                      : 'text-[var(--ar-text-muted)] hover:text-[var(--ar-text)]'
                  }`}
                >
                  {isAr ? 'كل Google Drive' : 'All Drive'}
                </button>
              </div>

              <div className="relative">
                <Search
                  className={`w-3.5 h-3.5 text-[var(--ar-text-muted)] absolute top-1/2 -translate-y-1/2 ${
                    isAr ? 'right-2.5' : 'left-2.5'
                  }`}
                />
                <input
                  type="text"
                  value={driveSearch}
                  onChange={(e) => setDriveSearch(e.target.value)}
                  placeholder={isAr ? 'ابحث في كل Drive...' : 'Search all Drive...'}
                  className={`h-8 text-xs rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface-muted)] text-[var(--ar-text)] focus:outline-none focus:ring-2 focus:ring-[var(--ar-primary)]/30 w-44 ${
                    isAr ? 'pr-8 pl-2.5' : 'pl-8 pr-2.5'
                  }`}
                />
              </div>

              <select
                value={driveFilter}
                onChange={(e) => setDriveFilter(e.target.value as DriveMediaFilter)}
                className="h-8 px-2 text-xs rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface-muted)] text-[var(--ar-text)]"
              >
                <option value="all">{isAr ? 'كل الملفات' : 'All files'}</option>
                <option value="media">{isAr ? 'صور وفيديو' : 'Images & Videos'}</option>
                <option value="image">{isAr ? 'صور فقط' : 'Images'}</option>
                <option value="video">{isAr ? 'فيديو فقط' : 'Videos'}</option>
                <option value="audio">{isAr ? 'صوت' : 'Audio'}</option>
                <option value="documents">{isAr ? 'مستندات' : 'Documents'}</option>
              </select>

              <button
                type="button"
                onClick={() => driveFileInputRef.current?.click()}
                disabled={driveUploading}
                className="h-8 px-3 rounded-lg bg-[var(--ar-primary)] text-white text-xs font-medium flex items-center gap-1.5 hover:opacity-90 disabled:opacity-60 cursor-pointer"
              >
                {driveUploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                <span>{isAr ? 'رفع إلى Drive' : 'Upload to Drive'}</span>
              </button>
              <input
                ref={driveFileInputRef}
                type="file"
                multiple={multiple}
                accept={
                  driveFilter === 'video'
                    ? 'video/*'
                    : driveFilter === 'image'
                      ? 'image/*'
                      : driveFilter === 'media'
                        ? 'image/*,video/*'
                        : undefined
                }
                onChange={handleDriveUpload}
                className="hidden"
              />

              <button
                type="button"
                onClick={() => void loadDrive()}
                className="h-8 px-2 rounded-lg border border-[var(--ar-border)] text-xs text-[var(--ar-text)] hover:bg-[var(--ar-surface-muted)] flex items-center cursor-pointer"
                title={isAr ? 'تحديث' : 'Refresh'}
              >
                <RefreshCw className={`w-3.5 h-3.5 ${driveLoading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          )}

          {tab === 'storage' && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search
                  className={`w-3.5 h-3.5 text-[var(--ar-text-muted)] absolute top-1/2 -translate-y-1/2 ${
                    isAr ? 'right-2.5' : 'left-2.5'
                  }`}
                />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={isAr ? 'ابحث في الملفات...' : 'Search files...'}
                  className={`h-8 text-xs rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface-muted)] text-[var(--ar-text)] focus:outline-none focus:ring-2 focus:ring-[var(--ar-primary)]/30 w-44 ${
                    isAr ? 'pr-8 pl-2.5' : 'pl-8 pr-2.5'
                  }`}
                />
              </div>
              {!allowedCategories?.length && (
                <select
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value as StorageFileCategory | 'all')}
                  className="h-8 px-2.5 text-xs rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface-muted)] text-[var(--ar-text)]"
                >
                  <option value="all">{isAr ? 'كل الأنواع' : 'All types'}</option>
                  <option value="image">{isAr ? 'صور' : 'Images'}</option>
                  <option value="video">{isAr ? 'فيديو' : 'Videos'}</option>
                  <option value="audio">{isAr ? 'صوت' : 'Audio'}</option>
                  <option value="document">{isAr ? 'مستندات' : 'Documents'}</option>
                  <option value="spreadsheet">{isAr ? 'جداول' : 'Spreadsheets'}</option>
                </select>
              )}
              {!onSelectDriveFiles && (
                <>
                  <button
                    type="button"
                    onClick={() => setCreatingFolder((v) => !v)}
                    className="h-8 px-2.5 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface)] hover:bg-[var(--ar-surface-muted)] text-xs text-[var(--ar-text)] flex items-center gap-1.5 cursor-pointer"
                  >
                    <FolderPlus className="w-3.5 h-3.5" />
                    {isAr ? 'مجلد' : 'Folder'}
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={uploading}
                    className="h-8 px-3 rounded-lg bg-[var(--ar-primary)] text-white text-xs font-medium flex items-center gap-1.5 hover:opacity-90 disabled:opacity-60 cursor-pointer"
                  >
                    {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                    {isAr ? 'رفع ملف' : 'Upload'}
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple={multiple}
                    accept={allowedExtensions?.length ? allowedExtensions.map((x) => `.${x}`).join(',') : undefined}
                    onChange={handleUploadLegacyStorage}
                    className="hidden"
                  />
                </>
              )}
            </div>
          )}
        </div>

        {/* Drive Breadcrumbs & Upload Progress */}
        {tab === 'drive' && isDriveConnected && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2 border-b border-[var(--ar-border)] bg-[var(--ar-surface-muted)]/50 text-xs">
            <div className="flex items-center gap-1 flex-wrap text-[var(--ar-text-muted)]">
              <button
                type="button"
                onClick={() => setDriveBreadcrumbs([])}
                className={`hover:text-[var(--ar-text)] cursor-pointer ${
                  driveBreadcrumbs.length === 0 ? 'font-semibold text-[var(--ar-text)]' : ''
                }`}
              >
                {driveSearch.trim()
                  ? isAr
                    ? `نتائج البحث: "${driveSearch.trim()}"`
                    : `Search: "${driveSearch.trim()}"`
                  : driveLocationMode === 'content'
                    ? 'Google Drive / content'
                    : isAr
                      ? 'Google Drive (الجذر)'
                      : 'Google Drive (My Drive)'}
              </button>
              {!driveSearch.trim() &&
                driveBreadcrumbs.map((bc, idx) => (
                  <React.Fragment key={bc.id}>
                    <ChevronRight className="w-3.5 h-3.5 opacity-60" />
                    <button
                      type="button"
                      onClick={() => setDriveBreadcrumbs((prev) => prev.slice(0, idx + 1))}
                      className={`hover:text-[var(--ar-text)] cursor-pointer ${
                        idx === driveBreadcrumbs.length - 1 ? 'font-semibold text-[var(--ar-text)]' : ''
                      }`}
                    >
                      {bc.name}
                    </button>
                  </React.Fragment>
                ))}
            </div>
            {driveStatus?.email && (
              <span className="text-[11px] text-[var(--ar-text-muted)] truncate">
                {driveStatus.email} ·{' '}
                {driveStatus.connectionScope === 'user'
                  ? isAr
                    ? 'حسابك الشخصي'
                    : 'Personal Drive'
                  : isAr
                    ? 'حساب مساحة العمل'
                    : 'Workspace Drive'}
              </span>
            )}
          </div>
        )}

        {driveUploading && (
          <div className="px-5 py-2 border-b border-[var(--ar-border)] bg-[var(--ar-primary)]/5 flex items-center gap-3 text-xs">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--ar-primary)] shrink-0" />
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="truncate font-medium text-[var(--ar-text)]">
                  {isAr ? 'جاري الرفع إلى Google Drive:' : 'Uploading to Google Drive:'} {driveUploadLabel}
                </span>
                <span className="font-mono tabular-nums text-[11px] text-[var(--ar-text-muted)]">
                  {driveUploadPercent}%
                </span>
              </div>
              <div className="h-1.5 rounded-full bg-[var(--ar-border)] overflow-hidden">
                <div
                  className="h-full bg-[var(--ar-primary)] transition-all duration-200"
                  style={{ width: `${driveUploadPercent}%` }}
                />
              </div>
            </div>
          </div>
        )}

        {/* Legacy Storage Breadcrumbs */}
        {tab === 'storage' && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2 border-b border-[var(--ar-border)] bg-[var(--ar-surface-muted)]/50 text-xs">
            <div className="flex items-center gap-1 flex-wrap text-[var(--ar-text-muted)]">
              <button
                type="button"
                onClick={() => setFolderId(null)}
                className={`hover:text-[var(--ar-text)] cursor-pointer ${folderId === null ? 'font-semibold text-[var(--ar-text)]' : ''}`}
              >
                {isAr ? 'كل الملفات' : 'All Files'}
              </button>
              {breadcrumbs.map((bc) => (
                <React.Fragment key={bc.id}>
                  <ChevronRight className="w-3.5 h-3.5 opacity-60" />
                  <button
                    type="button"
                    onClick={() => setFolderId(bc.id)}
                    className={`hover:text-[var(--ar-text)] cursor-pointer ${folderId === bc.id ? 'font-semibold text-[var(--ar-text)]' : ''}`}
                  >
                    {bc.name}
                  </button>
                </React.Fragment>
              ))}
            </div>
            {creatingFolder && (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void handleCreateFolder()}
                  placeholder={isAr ? 'اسم المجلد...' : 'Folder name...'}
                  className="h-7 px-2 rounded-md border border-[var(--ar-border)] bg-[var(--ar-surface)] text-xs text-[var(--ar-text)]"
                  autoFocus
                />
                <button
                  type="button"
                  onClick={() => void handleCreateFolder()}
                  className="h-7 px-2.5 rounded-md bg-[var(--ar-primary)] text-white text-xs font-medium cursor-pointer"
                >
                  {isAr ? 'إنشاء' : 'Create'}
                </button>
              </div>
            )}
          </div>
        )}

        {error && (
          <div className="mx-5 mt-3 px-3 py-2 rounded-lg border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-400 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* Content Area */}
        <div className="flex-1 overflow-y-auto p-5 min-h-[320px]">
          {tab === 'drive' ? (
            driveLoading ? (
              <div className="flex items-center justify-center h-52 text-[var(--ar-text-muted)] text-sm gap-2">
                <Loader2 className="w-4 h-4 animate-spin" />
                {isAr ? 'جارٍ تحميل Google Drive...' : 'Loading Google Drive...'}
              </div>
            ) : !isDriveConnected ? (
              <div className="flex flex-col items-center justify-center h-56 text-center max-w-md mx-auto space-y-3">
                <div className="w-12 h-12 rounded-2xl bg-[var(--ar-primary)]/10 text-[var(--ar-primary)] flex items-center justify-center">
                  <Cloud className="w-6 h-6" />
                </div>
                <div className="text-sm font-semibold text-[var(--ar-text)]">
                  {driveStatus?.needsReauth
                    ? isAr
                      ? 'انتهت صلاحية ربط حساب Google'
                      : 'Google Account Authorization Expired'
                    : isAr
                      ? 'اربط حساب Google الخاص بك'
                      : 'Connect Your Google Account'}
                </div>
                <p className="text-xs text-[var(--ar-text-muted)] leading-relaxed">
                  {isAr
                    ? 'ربط حساب Google مرة واحدة يفعّل Google Drive (مجلد content) لرفع واختيار ملفات المحتوى، إلى جانب Gmail وCalendar وContacts.'
                    : 'Connecting your Google Account once activates Google Drive (content folder) for media uploads and file picking, alongside Gmail, Calendar, and Contacts.'}
                </p>
                <button
                  type="button"
                  disabled={connectingDrive}
                  onClick={() => void handleConnectDrive()}
                  className="h-9 px-4 rounded-lg bg-[var(--ar-primary)] text-white text-xs font-semibold inline-flex items-center gap-2 hover:opacity-90 disabled:opacity-60 cursor-pointer"
                >
                  {connectingDrive ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Cloud className="w-3.5 h-3.5" />}
                  <span>
                    {driveStatus?.needsReauth
                      ? isAr
                        ? 'إعادة ربط حساب Google'
                        : 'Reconnect Google Account'
                      : isAr
                        ? 'ربط حساب Google'
                        : 'Connect Google Account'}
                  </span>
                </button>
              </div>
            ) : driveItems.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-52 text-center text-[var(--ar-text-muted)] space-y-2">
                <Cloud className="w-10 h-10 opacity-30" />
                <p className="text-sm font-medium text-[var(--ar-text)]">
                  {isAr ? 'لا توجد ملفات مطابقة هنا' : 'No matching files in this Drive location'}
                </p>
                <p className="text-xs">
                  {isAr
                    ? 'ارفع ملفًا جديدًا مباشرة إلى مجلد content أو انتقل إلى "كل Google Drive".'
                    : 'Upload directly into your Drive content folder or switch to "All Drive" to browse existing files.'}
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                  {driveItems.map((item) => {
                    const selected = Boolean(selectedDriveMap[item.id]);
                    const cat = classifyDriveItemCategory(item);
                    const isImporting = importingDriveId === item.id;
                    if (item.isFolder) {
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => toggleSelectDrive(item)}
                          className="group p-3 rounded-xl border border-[var(--ar-border)] bg-[var(--ar-surface)] hover:border-[var(--ar-primary)]/50 hover:bg-[var(--ar-surface-muted)] text-start transition-all flex flex-col items-start gap-2 cursor-pointer"
                        >
                          <Folder className="w-7 h-7 text-amber-500 fill-amber-500/15" />
                          <span className="text-xs font-medium text-[var(--ar-text)] truncate w-full" title={item.name}>
                            {item.name}
                          </span>
                          <span className="text-[10px] text-[var(--ar-text-muted)]">
                            {isAr ? 'مجلد Drive' : 'Drive Folder'}
                          </span>
                        </button>
                      );
                    }
                    const thumbSrc = item.thumbnailUrl || (cat === 'image' ? item.previewUrl : undefined);
                    return (
                      <div
                        key={item.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => toggleSelectDrive(item)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            toggleSelectDrive(item);
                          }
                        }}
                        onDoubleClick={() => {
                          if (!multiple && onSelectDriveFiles) {
                            onSelectDriveFiles([item]);
                            onClose();
                          }
                        }}
                        className={`group relative rounded-xl border p-2 text-start transition-all flex flex-col overflow-hidden cursor-pointer ${
                          selected
                            ? 'border-[var(--ar-primary)] bg-[var(--ar-primary)]/8 ring-2 ring-[var(--ar-primary)]/25'
                            : 'border-[var(--ar-border)] bg-[var(--ar-surface)] hover:border-[var(--ar-primary)]/40 hover:bg-[var(--ar-surface-muted)]'
                        }`}
                      >
                        {selected && (
                          <span
                            className={`absolute top-2 ${isAr ? 'left-2' : 'right-2'} z-10 w-5 h-5 rounded-full bg-[var(--ar-primary)] text-white flex items-center justify-center shadow`}
                          >
                            <Check className="w-3 h-3" />
                          </span>
                        )}
                        {(cat === 'image' || cat === 'video') && (
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              setPreviewDriveItem(item);
                            }}
                            title={isAr ? 'معاينة' : 'Preview'}
                            className={`absolute top-2 ${isAr ? 'right-2' : 'left-2'} z-10 w-6 h-6 rounded-full bg-black/65 text-white opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center cursor-pointer`}
                          >
                            <Eye className="w-3 h-3" />
                          </button>
                        )}
                        <div className="w-full aspect-square rounded-lg bg-[var(--ar-surface-muted)] overflow-hidden flex items-center justify-center mb-2 relative">
                          {isImporting ? (
                            <Loader2 className="w-6 h-6 animate-spin text-[var(--ar-primary)]" />
                          ) : thumbSrc ? (
                            <img
                              src={thumbSrc}
                              alt={item.name}
                              className="w-full h-full object-cover"
                              loading="lazy"
                              onError={(ev) => {
                                (ev.currentTarget as HTMLImageElement).style.display = 'none';
                              }}
                            />
                          ) : (
                            getCategoryIcon(cat, 'w-9 h-9')
                          )}
                          {cat === 'video' && (
                            <span className="absolute bottom-1.5 end-1.5 px-1.5 py-0.5 rounded bg-black/75 text-white text-[9px] font-semibold">
                              VIDEO
                            </span>
                          )}
                        </div>
                        <span className="text-xs font-medium text-[var(--ar-text)] truncate w-full" title={item.name}>
                          {item.name}
                        </span>
                        <span className="text-[10px] text-[var(--ar-text-muted)] mt-0.5 truncate w-full">
                          {(item.sizeBytes ?? 0) > 0 ? formatBytes(item.sizeBytes ?? 0) : 'Google Doc'} · {cat.toUpperCase()}
                        </span>
                      </div>
                    );
                  })}
                </div>
                {driveNextPageToken && (
                  <div className="flex justify-center pt-1">
                    <button
                      type="button"
                      disabled={driveLoadingMore}
                      onClick={() => void loadDrive(driveNextPageToken)}
                      className="h-8 px-4 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface)] hover:bg-[var(--ar-surface-muted)] text-xs font-medium text-[var(--ar-text)] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {driveLoadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>{isAr ? 'تحميل المزيد' : 'Load more'}</span>
                    </button>
                  </div>
                )}
              </div>
            )
          ) : loading ? (
            <div className="flex items-center justify-center h-48 text-[var(--ar-text-muted)] text-sm gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              {isAr ? 'جارٍ التحميل...' : 'Loading files...'}
            </div>
          ) : visibleFolders.length === 0 && files.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-48 text-center text-[var(--ar-text-muted)]">
              <HardDrive className="w-10 h-10 opacity-30 mb-2" />
              <p className="text-sm font-medium text-[var(--ar-text)]">
                {isAr ? 'لا توجد ملفات مطابقة' : 'No matching files found'}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
              {visibleFolders.map((folder) => (
                <button
                  key={folder.id}
                  type="button"
                  onClick={() => setFolderId(folder.id)}
                  className="group p-3 rounded-xl border border-[var(--ar-border)] bg-[var(--ar-surface)] hover:border-[var(--ar-primary)]/50 hover:bg-[var(--ar-surface-muted)] text-start transition-all flex flex-col items-start gap-2 cursor-pointer"
                >
                  <Folder className="w-7 h-7 text-amber-500 fill-amber-500/15" />
                  <span className="text-xs font-medium text-[var(--ar-text)] truncate w-full">{folder.name}</span>
                </button>
              ))}
              {files.map((file) => {
                const selected = selectedIds.includes(file.id);
                return (
                  <button
                    key={file.id}
                    type="button"
                    onClick={() => toggleSelect(file)}
                    onDoubleClick={() => {
                      if (!multiple) {
                        onSelect([file]);
                        onClose();
                      }
                    }}
                    className={`group relative rounded-xl border p-2 text-start transition-all flex flex-col overflow-hidden cursor-pointer ${
                      selected
                        ? 'border-[var(--ar-primary)] bg-[var(--ar-primary)]/8 ring-2 ring-[var(--ar-primary)]/25'
                        : 'border-[var(--ar-border)] bg-[var(--ar-surface)] hover:border-[var(--ar-primary)]/40 hover:bg-[var(--ar-surface-muted)]'
                    }`}
                  >
                    {selected && (
                      <span
                        className={`absolute top-2 ${isAr ? 'left-2' : 'right-2'} z-10 w-5 h-5 rounded-full bg-[var(--ar-primary)] text-white flex items-center justify-center shadow`}
                      >
                        <Check className="w-3 h-3" />
                      </span>
                    )}
                    <div className="w-full aspect-square rounded-lg bg-[var(--ar-surface-muted)] overflow-hidden flex items-center justify-center mb-2">
                      {file.category === 'image' && file.previewUrl ? (
                        <img src={file.previewUrl} alt={file.name} className="w-full h-full object-cover" loading="lazy" />
                      ) : (
                        getCategoryIcon(file.category, 'w-9 h-9')
                      )}
                    </div>
                    <span className="text-xs font-medium text-[var(--ar-text)] truncate w-full" title={file.name}>
                      {file.name}
                    </span>
                    <span className="text-[10px] text-[var(--ar-text-muted)] mt-0.5 truncate w-full">
                      {formatBytes(file.sizeBytes)} · {file.extension?.toUpperCase() || file.category}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-5 py-3 border-t border-[var(--ar-border)] bg-[var(--ar-surface-muted)]">
          <div className="text-xs text-[var(--ar-text-muted)]">
            {tab === 'drive' && onSelectDriveFiles
              ? selectedDriveFiles.length > 0
                ? isAr
                  ? `تم اختيار ${selectedDriveFiles.length} ملف من Google Drive`
                  : `${selectedDriveFiles.length} Drive file${selectedDriveFiles.length === 1 ? '' : 's'} selected`
                : isAr
                  ? 'لم يتم اختيار أي ملف'
                  : 'No Drive file selected'
              : selectedFiles.length > 0
                ? isAr
                  ? `تم اختيار ${selectedFiles.length} ملف`
                  : `${selectedFiles.length} file${selectedFiles.length === 1 ? '' : 's'} selected`
                : isAr
                  ? 'لم يتم اختيار أي ملف'
                  : 'No file selected'}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-4 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface)] text-xs font-medium text-[var(--ar-text)] hover:bg-[var(--ar-surface-muted)] cursor-pointer"
            >
              {isAr ? 'إلغاء' : 'Cancel'}
            </button>
            {tab === 'drive' && onSelectDriveFiles && (
              <button
                type="button"
                disabled={selectedDriveFiles.length === 0}
                onClick={() => {
                  onSelectDriveFiles(selectedDriveFiles);
                  onClose();
                }}
                className="h-9 px-4 rounded-lg bg-[var(--ar-primary)] text-white text-xs font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {isAr ? 'استخدام ملفات Drive المحددة' : multiple ? 'Use Selected Drive Files' : 'Select Drive File'}
              </button>
            )}
            {tab === 'storage' && (
              <button
                type="button"
                disabled={selectedFiles.length === 0}
                onClick={() => {
                  onSelect(selectedFiles);
                  onClose();
                }}
                className="h-9 px-4 rounded-lg bg-[var(--ar-primary)] text-white text-xs font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                {isAr ? 'استخدام الملفات المحددة' : multiple ? 'Insert Selected' : 'Select File'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Inline Drive Preview Lightbox */}
      {previewDriveItem && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 p-4"
          onClick={() => setPreviewDriveItem(null)}
        >
          <div
            className="w-full max-w-3xl rounded-2xl border border-[var(--ar-border)] bg-[var(--ar-surface)] overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-[var(--ar-border)] flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[var(--ar-text)] truncate">{previewDriveItem.name}</div>
                <div className="text-[10px] text-[var(--ar-text-muted)]">
                  {formatBytes(previewDriveItem.sizeBytes ?? 0)} · {previewDriveItem.mimeType}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {previewDriveItem.webViewLink && (
                  <a
                    href={previewDriveItem.webViewLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="h-7 px-2.5 rounded-lg border border-[var(--ar-border)] text-[11px] font-medium text-[var(--ar-text)] inline-flex items-center gap-1 hover:bg-[var(--ar-surface-muted)]"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>Drive</span>
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setPreviewDriveItem(null)}
                  className="p-1.5 rounded-lg text-[var(--ar-text-muted)] hover:text-[var(--ar-text)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="bg-black/95 flex items-center justify-center max-h-[68vh] overflow-hidden">
              {previewDriveItem.mimeType.startsWith('video/') ? (
                <video src={previewDriveItem.previewUrl} controls autoPlay className="max-h-[68vh] w-full" />
              ) : (
                <img
                  src={previewDriveItem.previewUrl}
                  alt={previewDriveItem.name}
                  className="max-h-[68vh] max-w-full object-contain"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
