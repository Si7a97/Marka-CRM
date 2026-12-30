import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronRight,
  Cloud,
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
import type { StorageFileCategory, StorageFileRecord, StorageFolderRecord } from '../../types.ts';
import type { Lang } from '../../lib/i18n.ts';
import { fileToDataBase64, formatBytes, storageApi, type DriveBrowseItem } from '../../lib/storageApi.ts';

export interface MarkaFilePickerModalProps {
  open: boolean;
  onClose: () => void;
  onSelect: (files: StorageFileRecord[]) => void;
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

export const MarkaFilePickerModal: React.FC<MarkaFilePickerModalProps> = ({
  open,
  onClose,
  onSelect,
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
  const [tab, setTab] = useState<'storage' | 'drive'>('storage');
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
  const [driveItems, setDriveItems] = useState<DriveBrowseItem[]>([]);
  const [driveParentId, setDriveParentId] = useState<string>('root');
  const [driveLoading, setDriveLoading] = useState(false);
  const [importingDriveId, setImportingDriveId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const loadStorage = useCallback(async () => {
    if (!open) return;
    setLoading(true);
    setError(null);
    try {
      const [res, folderRes] = await Promise.all([
        storageApi.listFiles({
          section: search.trim() ? 'all' : 'all',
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
  }, [open, folderId, search, categoryFilter, allowedCategories, allowedExtensions, isAr]);

  const loadDrive = useCallback(async () => {
    if (!open || tab !== 'drive') return;
    setDriveLoading(true);
    setError(null);
    try {
      const res = await storageApi.browseDrive({ parentId: driveParentId });
      setDriveItems(res.items || []);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : isAr
            ? 'يرجى ربط حساب Google Workspace لاستعراض Google Drive.'
            : 'Connect Google Workspace to browse Google Drive.'
      );
    } finally {
      setDriveLoading(false);
    }
  }, [open, tab, driveParentId, isAr]);

  useEffect(() => {
    if (!open) return;
    setSelectedIds([]);
    setSearch('');
    setFolderId(defaultFolderId);
    setCategoryFilter('all');
    setTab('storage');
    setError(null);
  }, [open, defaultFolderId]);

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

  const selectedFiles = useMemo(
    () => files.filter((f) => selectedIds.includes(f.id)),
    [files, selectedIds]
  );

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

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files;
    if (!list?.length) return;
    setUploading(true);
    setError(null);
    try {
      const payloadFiles = await Promise.all(
        Array.from(list).slice(0, 10).map(async (f) => ({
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
        setSelectedIds((prev) => (multiple ? Array.from(new Set([...prev, ...newIds])).slice(0, maxSelect) : [newIds[0]]));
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

  const handleImportDriveItem = async (item: DriveBrowseItem) => {
    if (item.isFolder) {
      setDriveParentId(item.id);
      return;
    }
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

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/55 backdrop-blur-sm p-4" dir={isAr ? 'rtl' : 'ltr'}>
      <div className="w-full max-w-5xl max-h-[88vh] flex flex-col rounded-2xl border border-[var(--ar-border)] bg-[var(--ar-surface)] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--ar-border)] bg-[var(--ar-surface-muted)]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[var(--ar-primary)]/12 text-[var(--ar-primary)] flex items-center justify-center shrink-0">
              <HardDrive className="w-4.5 h-4.5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-[var(--ar-text)] truncate">
                {title || (isAr ? 'اختيار ملف من مساحة تخزين MARKA' : 'Select from MARKA Storage')}
              </h3>
              <p className="text-xs text-[var(--ar-text-muted)] truncate">
                {description ||
                  (multiple
                    ? isAr
                      ? `يمكنك اختيار حتى ${maxSelect} ملفات`
                      : `Choose up to ${maxSelect} files`
                    : isAr
                      ? 'اختر ملفًا واحدًا أو ارفع ملفًا جديدًا'
                      : 'Choose an existing file or upload a new one')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-[var(--ar-text-muted)] hover:text-[var(--ar-text)] hover:bg-[var(--ar-surface)] transition-colors"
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
              onClick={() => setTab('storage')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors ${
                tab === 'storage'
                  ? 'bg-[var(--ar-surface)] text-[var(--ar-text)] shadow-sm'
                  : 'text-[var(--ar-text-muted)] hover:text-[var(--ar-text)]'
              }`}
            >
              <HardDrive className="w-3.5 h-3.5" />
              {isAr ? 'تخزين MARKA' : 'MARKA Storage'}
            </button>
            <button
              type="button"
              onClick={() => setTab('drive')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors ${
                tab === 'drive'
                  ? 'bg-[var(--ar-surface)] text-[var(--ar-text)] shadow-sm'
                  : 'text-[var(--ar-text-muted)] hover:text-[var(--ar-text)]'
              }`}
            >
              <Cloud className="w-3.5 h-3.5" />
              {isAr ? 'Google Drive' : 'Google Drive'}
            </button>
          </div>

          {tab === 'storage' && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className={`w-3.5 h-3.5 text-[var(--ar-text-muted)] absolute top-1/2 -translate-y-1/2 ${isAr ? 'right-2.5' : 'left-2.5'}`} />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={isAr ? 'ابحث في الملفات...' : 'Search files...'}
                  className={`h-8 text-xs rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface-muted)] text-[var(--ar-text)] focus:outline-none focus:ring-2 focus:ring-[var(--ar-primary)]/30 w-44 ${isAr ? 'pr-8 pl-2.5' : 'pl-8 pr-2.5'}`}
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
              <button
                type="button"
                onClick={() => setCreatingFolder((v) => !v)}
                className="h-8 px-2.5 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface)] hover:bg-[var(--ar-surface-muted)] text-xs text-[var(--ar-text)] flex items-center gap-1.5"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                {isAr ? 'مجلد' : 'Folder'}
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading}
                className="h-8 px-3 rounded-lg bg-[var(--ar-primary)] text-white text-xs font-medium flex items-center gap-1.5 hover:opacity-90 disabled:opacity-60"
              >
                {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                {isAr ? 'رفع ملف' : 'Upload'}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                multiple={multiple}
                accept={allowedExtensions?.length ? allowedExtensions.map((x) => `.${x}`).join(',') : undefined}
                onChange={handleUpload}
                className="hidden"
              />
            </div>
          )}

          {tab === 'drive' && (
            <div className="flex items-center gap-2">
              {driveParentId !== 'root' && (
                <button
                  type="button"
                  onClick={() => setDriveParentId('root')}
                  className="h-8 px-2.5 rounded-lg border border-[var(--ar-border)] text-xs text-[var(--ar-text)] hover:bg-[var(--ar-surface-muted)]"
                >
                  {isAr ? 'العودة للجذر' : 'Back to Root'}
                </button>
              )}
              <button
                type="button"
                onClick={() => void loadDrive()}
                className="h-8 px-2.5 rounded-lg border border-[var(--ar-border)] text-xs text-[var(--ar-text)] hover:bg-[var(--ar-surface-muted)] flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${driveLoading ? 'animate-spin' : ''}`} />
                {isAr ? 'تحديث' : 'Refresh'}
              </button>
            </div>
          )}
        </div>

        {/* Breadcrumbs / Inline Folder Create */}
        {tab === 'storage' && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2 border-b border-[var(--ar-border)] bg-[var(--ar-surface-muted)]/50 text-xs">
            <div className="flex items-center gap-1 flex-wrap text-[var(--ar-text-muted)]">
              <button
                type="button"
                onClick={() => setFolderId(null)}
                className={`hover:text-[var(--ar-text)] ${folderId === null ? 'font-semibold text-[var(--ar-text)]' : ''}`}
              >
                {isAr ? 'كل الملفات' : 'All Files'}
              </button>
              {breadcrumbs.map((bc) => (
                <React.Fragment key={bc.id}>
                  <ChevronRight className="w-3.5 h-3.5 opacity-60" />
                  <button
                    type="button"
                    onClick={() => setFolderId(bc.id)}
                    className={`hover:text-[var(--ar-text)] ${folderId === bc.id ? 'font-semibold text-[var(--ar-text)]' : ''}`}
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
                  className="h-7 px-2.5 rounded-md bg-[var(--ar-primary)] text-white text-xs font-medium"
                >
                  {isAr ? 'إنشاء' : 'Create'}
                </button>
              </div>
            )}
          </div>
        )}

        {error && (
          <div className="mx-5 mt-3 px-3 py-2 rounded-lg border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-400">
            {error}
          </div>
        )}

        {/* Content Grid */}
        <div className="flex-1 overflow-y-auto p-5 min-h-[300px]">
          {tab === 'storage' ? (
            loading ? (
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
                <p className="text-xs mt-1">
                  {isAr ? 'ارفع ملفًا جديدًا أو غيّر المجلد أو التصفية.' : 'Upload a file or try another folder or filter.'}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                {visibleFolders.map((folder) => (
                  <button
                    key={folder.id}
                    type="button"
                    onClick={() => setFolderId(folder.id)}
                    className="group p-3 rounded-xl border border-[var(--ar-border)] bg-[var(--ar-surface)] hover:border-[var(--ar-primary)]/50 hover:bg-[var(--ar-surface-muted)] text-start transition-all flex flex-col items-start gap-2"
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
                      className={`group relative rounded-xl border p-2 text-start transition-all flex flex-col overflow-hidden ${
                        selected
                          ? 'border-[var(--ar-primary)] bg-[var(--ar-primary)]/8 ring-2 ring-[var(--ar-primary)]/25'
                          : 'border-[var(--ar-border)] bg-[var(--ar-surface)] hover:border-[var(--ar-primary)]/40 hover:bg-[var(--ar-surface-muted)]'
                      }`}
                    >
                      {selected && (
                        <span className={`absolute top-2 ${isAr ? 'left-2' : 'right-2'} z-10 w-5 h-5 rounded-full bg-[var(--ar-primary)] text-white flex items-center justify-center shadow`}>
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
            )
          ) : driveLoading ? (
            <div className="flex items-center justify-center h-48 text-[var(--ar-text-muted)] text-sm gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              {isAr ? 'جارٍ تحميل Google Drive...' : 'Loading Google Drive...'}
            </div>
          ) : driveItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-48 text-center text-[var(--ar-text-muted)]">
              <Cloud className="w-10 h-10 opacity-30 mb-2" />
              <p className="text-sm">{isAr ? 'لا توجد ملفات في هذا المجلد على Drive.' : 'No items found in this Google Drive folder.'}</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
              {driveItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={importingDriveId === item.id}
                  onClick={() => void handleImportDriveItem(item)}
                  className="p-3 rounded-xl border border-[var(--ar-border)] bg-[var(--ar-surface)] hover:border-[var(--ar-primary)]/50 hover:bg-[var(--ar-surface-muted)] flex items-center gap-3 text-start transition-colors"
                >
                  {item.isFolder ? (
                    <Folder className="w-6 h-6 text-amber-500 shrink-0" />
                  ) : (
                    <Cloud className="w-5 h-5 text-[var(--ar-primary)] shrink-0" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium text-[var(--ar-text)] truncate">{item.name}</div>
                    <div className="text-[10px] text-[var(--ar-text-muted)] truncate">
                      {item.isFolder
                        ? isAr ? 'مجلد Drive' : 'Drive Folder'
                        : `${item.size ? formatBytes(item.size) : 'Google Workspace'} · ${isAr ? 'استيراد واستخدام' : 'Import & Select'}`}
                    </div>
                  </div>
                  {importingDriveId === item.id && <Loader2 className="w-4 h-4 animate-spin text-[var(--ar-primary)] shrink-0" />}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-5 py-3 border-t border-[var(--ar-border)] bg-[var(--ar-surface-muted)]">
          <div className="text-xs text-[var(--ar-text-muted)]">
            {selectedFiles.length > 0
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
              className="h-9 px-4 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface)] text-xs font-medium text-[var(--ar-text)] hover:bg-[var(--ar-surface-muted)]"
            >
              {isAr ? 'إلغاء' : 'Cancel'}
            </button>
            {tab === 'storage' && (
              <button
                type="button"
                disabled={selectedFiles.length === 0}
                onClick={() => {
                  onSelect(selectedFiles);
                  onClose();
                }}
                className="h-9 px-4 rounded-lg bg-[var(--ar-primary)] text-white text-xs font-medium hover:opacity-90 disabled:opacity-50"
              >
                {isAr ? 'استخدام الملفات المحددة' : multiple ? 'Insert Selected' : 'Select File'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
