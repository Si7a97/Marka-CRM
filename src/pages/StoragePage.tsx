import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  BookOpen,
  Check,
  ChevronRight,
  Clock,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  File as FileIcon,
  FileSpreadsheet,
  FileText,
  Film,
  Folder,
  FolderInput,
  FolderPlus,
  Grid,
  HardDrive,
  Image as ImageIcon,
  Info,
  Link2,
  List,
  Loader2,
  Music,
  Pencil,
  RefreshCw,
  RotateCcw,
  Search,
  Share2,
  Star,
  Trash2,
  Upload,
  User,
  Users,
  X,
} from 'lucide-react';
import type {
  StorageFileCategory,
  StorageFileRecord,
  StorageFolderRecord,
  StorageOverviewResponse,
  StorageSectionKey,
} from '../types.ts';
import type { Lang } from '../lib/i18n.ts';
import { formatBytes, storageApi } from '../lib/storageApi.ts';
import { DriveSyncModal } from '../components/storage/DriveSyncModal.tsx';
import { GoogleDriveWorkspace } from '../components/storage/GoogleDriveWorkspace.tsx';

interface StoragePageProps {
  language: Lang;
  currentUserId?: string;
}

const SECTION_ITEMS: Array<{
  key: StorageSectionKey;
  en: string;
  ar: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { key: 'all', en: 'All Files', ar: 'كل الملفات', icon: HardDrive },
  { key: 'my_files', en: 'My Files', ar: 'ملفاتي', icon: User },
  { key: 'shared', en: 'Shared Files', ar: 'الملفات المشتركة', icon: Users },
  { key: 'recent', en: 'Recent Files', ar: 'الأخيرة', icon: Clock },
  { key: 'starred', en: 'Starred Files', ar: 'المميزة بنجمة', icon: Star },
  { key: 'media', en: 'Media Library', ar: 'مكتبة الوسائط', icon: ImageIcon },
  { key: 'knowledge', en: 'Knowledge Base Files', ar: 'ملفات قاعدة المعرفة', icon: BookOpen },
  { key: 'drive', en: 'Google Drive', ar: 'Google Drive', icon: Cloud },
  { key: 'trash', en: 'Trash', ar: 'سلة المهملات', icon: Trash2 },
];

function renderFileIcon(category: StorageFileCategory, className = 'w-5 h-5') {
  switch (category) {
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

export const StoragePage: React.FC<StoragePageProps> = ({ language, currentUserId }) => {
  const isAr = language === 'ar';
  const [workspaceTab, setWorkspaceTab] = useState<'drive' | 'legacy'>('drive');
  const [openMigrationModal, setOpenMigrationModal] = useState(false);

  const [section, setSection] = useState<StorageSectionKey>('all');
  const [folderId, setFolderId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [sortBy, setSortBy] = useState<'name' | 'date' | 'size' | 'type'>('date');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [categoryFilter, setCategoryFilter] = useState<StorageFileCategory | 'all'>('all');
  const [search, setSearch] = useState('');

  const [overview, setOverview] = useState<StorageOverviewResponse | null>(null);
  const [allFolders, setAllFolders] = useState<StorageFolderRecord[]>([]);
  const [files, setFiles] = useState<StorageFileRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [activeFile, setActiveFile] = useState<StorageFileRecord | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(true);

  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [renameTarget, setRenameTarget] = useState<{ type: 'file' | 'folder'; id: string; name: string } | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [moveTargetIds, setMoveTargetIds] = useState<string[] | null>(null);
  const [moveDestinationId, setMoveDestinationId] = useState<string>('');
  const [driveModalOpen, setDriveModalOpen] = useState(false);

  const [deleteConfirm, setDeleteConfirm] = useState<{
    file: StorageFileRecord;
    permanent: boolean;
    references: NonNullable<StorageFileRecord['usageReferences']>;
  } | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3200);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const folderQuery =
        search.trim() || ['recent', 'starred', 'media', 'knowledge', 'drive', 'trash'].includes(section)
          ? '__any__'
          : folderId;

      const [ov, res, folderRes] = await Promise.all([
        storageApi.getOverview(),
        storageApi.listFiles({
          section,
          folderId: folderQuery,
          category: categoryFilter,
          sortBy,
          sortDir,
          q: search.trim() || undefined,
        }),
        storageApi.listFolders(section === 'trash'),
      ]);
      setOverview(ov);
      setFiles(res.files || []);
      setAllFolders(folderRes.folders || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : isAr ? 'تعذر تحميل مساحة التخزين.' : 'Failed to load storage.');
    } finally {
      setLoading(false);
    }
  }, [section, folderId, categoryFilter, sortBy, sortDir, search, isAr]);

  useEffect(() => {
    if (workspaceTab === 'legacy') {
      void loadAll();
    }
  }, [workspaceTab, loadAll]);

  const inspectFile = useCallback(async (file: StorageFileRecord) => {
    setActiveFile(file);
    setDetailsOpen(true);
    setDetailsLoading(true);
    try {
      const res = await storageApi.getFile(file.id);
      setActiveFile(res.file);
    } catch {
      // keep shallow record
    } finally {
      setDetailsLoading(false);
    }
  }, []);

  const visibleFolders = useMemo(() => {
    if (search.trim()) return [];
    if (['recent', 'starred', 'media', 'knowledge', 'drive'].includes(section)) return [];
    if (section === 'trash') return allFolders.filter((f) => Boolean(f.trashedAt));
    return allFolders.filter((f) => !f.trashedAt && (f.parentId ?? null) === folderId);
  }, [allFolders, folderId, section, search]);

  const breadcrumbs = useMemo(() => {
    if (!folderId) return [];
    const chain: StorageFolderRecord[] = [];
    let curId: string | null = folderId;
    const seen = new Set<string>();
    while (curId && !seen.has(curId)) {
      seen.add(curId);
      const found = allFolders.find((f) => f.id === curId);
      if (!found) break;
      chain.unshift(found);
      curId = found.parentId ?? null;
    }
    return chain;
  }, [allFolders, folderId]);


  const handleCreateFolder = async () => {
    const name = newFolderName.trim();
    if (!name) return;
    try {
      await storageApi.createFolder({ name, parentId: folderId });
      setNewFolderName('');
      setNewFolderOpen(false);
      showToast(isAr ? 'تم إنشاء المجلد.' : 'Folder created.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create folder.');
    }
  };

  const handleConfirmRename = async () => {
    if (!renameTarget || !renameValue.trim()) return;
    try {
      if (renameTarget.type === 'file') {
        const res = await storageApi.updateFile(renameTarget.id, { name: renameValue.trim() });
        if (activeFile?.id === res.file.id) setActiveFile(res.file);
      } else {
        await storageApi.updateFolder(renameTarget.id, { name: renameValue.trim() });
      }
      setRenameTarget(null);
      showToast(isAr ? 'تمت إعادة التسمية.' : 'Renamed successfully.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rename failed.');
    }
  };

  const handleToggleStar = async (file: StorageFileRecord) => {
    const starred = currentUserId ? file.starredByUserIds.includes(currentUserId) : file.starredByUserIds.length > 0;
    try {
      const res = await storageApi.updateFile(file.id, { starred: !starred });
      if (activeFile?.id === res.file.id) setActiveFile({ ...activeFile, ...res.file });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update star.');
    }
  };

  const handleDuplicate = async (file: StorageFileRecord) => {
    try {
      await storageApi.duplicateFile(file.id);
      showToast(isAr ? 'تم إنشاء نسخة من الملف.' : 'File duplicated.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to duplicate file.');
    }
  };

  const handleDeleteRequest = async (file: StorageFileRecord, permanent: boolean) => {
    try {
      await storageApi.deleteFile(file.id, { permanent });
      if (activeFile?.id === file.id) setActiveFile(null);
      setSelectedIds((prev) => prev.filter((id) => id !== file.id));
      showToast(
        permanent
          ? isAr ? 'تم حذف الملف نهائيًا.' : 'File permanently deleted.'
          : isAr ? 'تم نقل الملف إلى سلة المهملات.' : 'Moved to Trash.'
      );
      await loadAll();
    } catch (err) {
      const typed = err as Error & { status?: number; code?: string; usageReferences?: StorageFileRecord['usageReferences'] };
      if (typed.status === 409 && typed.usageReferences?.length) {
        setDeleteConfirm({ file, permanent, references: typed.usageReferences });
        return;
      }
      setError(typed.message || 'Delete failed.');
    }
  };

  const handleConfirmReferencedDelete = async () => {
    if (!deleteConfirm) return;
    try {
      await storageApi.deleteFile(deleteConfirm.file.id, {
        permanent: deleteConfirm.permanent,
        confirmReferenced: true,
      });
      if (activeFile?.id === deleteConfirm.file.id) setActiveFile(null);
      setSelectedIds((prev) => prev.filter((id) => id !== deleteConfirm.file.id));
      setDeleteConfirm(null);
      showToast(isAr ? 'تم حذف الملف.' : 'File removed.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    }
  };

  const handleRestore = async (file: StorageFileRecord) => {
    try {
      await storageApi.restoreFile(file.id);
      showToast(isAr ? 'تمت استعادة الملف.' : 'File restored.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Restore failed.');
    }
  };

  const handleBulk = async (action: 'trash' | 'restore' | 'delete_permanent' | 'star' | 'unstar') => {
    if (!selectedIds.length) return;
    try {
      const res = await storageApi.bulkAction({ action, fileIds: selectedIds });
      if (res.referenced?.length) {
        setError(
          isAr
            ? `تم تخطي ${res.referenced.length} ملف لأنها مستخدمة في ميزات أخرى.`
            : `Skipped ${res.referenced.length} file(s) currently referenced in CRM features.`
        );
      } else {
        showToast(isAr ? `تم تنفيذ الإجراء على ${res.affected} ملف.` : `Updated ${res.affected} file(s).`);
      }
      setSelectedIds([]);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk action failed.');
    }
  };

  const handleConfirmMove = async () => {
    if (!moveTargetIds?.length) return;
    try {
      await storageApi.bulkAction({
        action: 'move',
        fileIds: moveTargetIds,
        folderId: moveDestinationId || null,
      });
      setMoveTargetIds(null);
      setSelectedIds([]);
      showToast(isAr ? 'تم نقل الملفات.' : 'Files moved.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Move failed.');
    }
  };

  const handleCopyLink = async (file: StorageFileRecord) => {
    try {
      const { previewUrl } = await storageApi.getSignedUrl(file.id);
      const absUrl = previewUrl.startsWith('http') ? previewUrl : `${window.location.origin}${previewUrl}`;
      await navigator.clipboard.writeText(absUrl);
      showToast(isAr ? 'تم نسخ رابط الملف الآمن.' : 'Signed file link copied.');
    } catch {
      setError(isAr ? 'تعذر نسخ الرابط.' : 'Could not copy link.');
    }
  };

  const toggleSelectId = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const quotaPct = overview
    ? Math.min(100, Math.round((overview.totalBytes / Math.max(1, overview.quotaBytes)) * 100))
    : 0;

  return (
    <div dir={isAr ? 'rtl' : 'ltr'} className="flex flex-col h-[calc(100vh-4rem)] bg-[var(--ar-bg)] text-[var(--ar-text)] overflow-hidden">
      {/* Primary Storage Workspace Switcher */}
      <div className="shrink-0 px-4 py-2 border-b border-[var(--ar-border)] bg-[var(--ar-surface)] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setWorkspaceTab('drive')}
            className={`h-8 px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors ${
              workspaceTab === 'drive'
                ? 'bg-[var(--ar-primary)] text-white'
                : 'text-[var(--ar-text-muted)] hover:text-[var(--ar-text)] hover:bg-[var(--ar-surface-muted)]'
            }`}
          >
            <Cloud className="w-3.5 h-3.5" />
            {isAr ? 'Google Drive (التخزين الأساسي)' : 'Google Drive (Primary Storage)'}
          </button>
          <button
            type="button"
            onClick={() => setWorkspaceTab('legacy')}
            className={`h-8 px-3 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors ${
              workspaceTab === 'legacy'
                ? 'bg-[var(--ar-surface-muted)] text-[var(--ar-text)] border border-[var(--ar-border)]'
                : 'text-[var(--ar-text-muted)] hover:text-[var(--ar-text)] hover:bg-[var(--ar-surface-muted)]'
            }`}
          >
            <HardDrive className="w-3.5 h-3.5" />
            {isAr ? 'ملفات السيرفر القديمة (للتوافق)' : 'Legacy Server Files (Compatibility)'}
          </button>
        </div>

        {workspaceTab === 'legacy' && (
          <button
            type="button"
            onClick={() => {
              setWorkspaceTab('drive');
              setOpenMigrationModal(true);
            }}
            className="h-8 px-3 rounded-lg bg-[var(--ar-primary)]/12 text-[var(--ar-primary)] hover:bg-[var(--ar-primary)]/20 text-xs font-medium flex items-center gap-1.5"
          >
            <ArrowRightLeft className="w-3.5 h-3.5" />
            {isAr ? 'نسخ الملفات القديمة إلى Google Drive' : 'Copy Legacy Files to Google Drive'}
          </button>
        )}
      </div>

      {workspaceTab === 'drive' ? (
        <GoogleDriveWorkspace
          language={language}
          initialOpenMigration={openMigrationModal}
          onMigrationModalClose={() => setOpenMigrationModal(false)}
          onSwitchToLegacy={() => setWorkspaceTab('legacy')}
        />
      ) : (
        <>
          <div className="shrink-0 px-4 py-2 border-b border-amber-500/25 bg-amber-500/10 text-xs text-amber-800 dark:text-amber-300 flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              {isAr
                ? 'هذا القسم يحافظ على الملفات القديمة والمنشورات المجدولة الحالية دون حذف أو تعديل. جميع ملفات المحتوى الجديدة تُرفع مباشرة إلى Google Drive.'
                : 'Existing legacy files and scheduled posts remain untouched and functional here. All new content media uploads go directly to Google Drive.'}
            </span>
          </div>
          <div className="relative flex flex-col lg:flex-row flex-1 min-h-0 bg-[var(--ar-bg)] text-[var(--ar-text)] overflow-hidden">
      {/* Left Explorer Navigation Sidebar */}
      <aside className="w-full lg:w-60 shrink-0 border-b lg:border-b-0 lg:border-e border-[var(--ar-border)] bg-[var(--ar-surface)] flex flex-col">
        <div className="p-4 border-b border-[var(--ar-border)]">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[var(--ar-primary)]/12 text-[var(--ar-primary)] flex items-center justify-center">
              <HardDrive className="w-4.5 h-4.5" />
            </div>
            <div>
              <h1 className="text-sm font-bold text-[var(--ar-text)] leading-tight">
                {isAr ? 'الملفات القديمة' : 'Legacy Storage'}
              </h1>
              <p className="text-[11px] text-[var(--ar-text-muted)]">
                {isAr ? 'متوافق مع المنشورات السابقة' : 'Legacy Compatibility Archive'}
              </p>
            </div>
          </div>

          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={() => setWorkspaceTab('drive')}
              className="flex-1 h-9 rounded-lg bg-[var(--ar-primary)] text-white text-xs font-medium flex items-center justify-center gap-1.5 hover:opacity-90"
            >
              <Upload className="w-3.5 h-3.5" />
              {isAr ? 'رفع إلى Drive' : 'Upload to Drive'}
            </button>
            <button
              type="button"
              onClick={() => setNewFolderOpen(true)}
              title={isAr ? 'مجلد جديد' : 'New Folder'}
              className="h-9 w-9 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface-muted)] hover:bg-[var(--ar-border)]/40 flex items-center justify-center text-[var(--ar-text)]"
            >
              <FolderPlus className="w-4 h-4" />
            </button>
          </div>
        </div>

        <nav className="flex-1 overflow-x-auto lg:overflow-y-auto p-2 flex lg:flex-col gap-1">
          {SECTION_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = section === item.key;
            const count = overview?.countsBySection?.[item.key];
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => {
                  setSection(item.key);
                  setFolderId(null);
                  setSelectedIds([]);
                }}
                className={`shrink-0 flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs font-medium transition-colors ${
                  active
                    ? 'bg-[var(--ar-primary)]/12 text-[var(--ar-primary)]'
                    : 'text-[var(--ar-text-muted)] hover:text-[var(--ar-text)] hover:bg-[var(--ar-surface-muted)]'
                }`}
              >
                <span className="flex items-center gap-2 truncate">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{isAr ? item.ar : item.en}</span>
                </span>
                {typeof count === 'number' && (
                  <span className="text-[10px] opacity-75 tabular-nums">{count}</span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Drive Sync Card + Quota */}
        <div className="hidden lg:block p-3 border-t border-[var(--ar-border)] space-y-3">
          <button
            type="button"
            onClick={() => setDriveModalOpen(true)}
            className="w-full p-2.5 rounded-xl border border-[var(--ar-border)] bg-[var(--ar-surface-muted)]/60 hover:bg-[var(--ar-surface-muted)] text-start transition-colors"
          >
            <div className="flex items-center justify-between text-xs font-medium text-[var(--ar-text)]">
              <span className="flex items-center gap-1.5">
                <Cloud className="w-3.5 h-3.5 text-[var(--ar-primary)]" />
                {isAr ? 'مزامنة Drive' : 'Drive Sync'}
              </span>
              <span className="text-[10px] text-[var(--ar-text-muted)]">
                {overview?.driveConfig?.enabled ? (isAr ? 'مفعّل' : 'Active') : isAr ? 'إعداد' : 'Setup'}
              </span>
            </div>
            {(overview?.openConflictsCount ?? 0) > 0 && (
              <div className="mt-1 text-[10px] text-amber-600 dark:text-amber-400">
                {overview?.openConflictsCount} {isAr ? 'تعارض بحاجة لمراجعة' : 'conflict(s) to review'}
              </div>
            )}
          </button>

          {overview && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-[var(--ar-text-muted)]">
                <span>{isAr ? 'المساحة المستخدمة' : 'Storage Used'}</span>
                <span className="tabular-nums">{quotaPct}%</span>
              </div>
              <div className="h-1.5 rounded-full bg-[var(--ar-surface-muted)] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[var(--ar-primary)] transition-all"
                  style={{ width: `${quotaPct}%` }}
                />
              </div>
              <div className="text-[10px] text-[var(--ar-text-muted)] tabular-nums">
                {formatBytes(overview.totalBytes)} / {formatBytes(overview.quotaBytes)}
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* Main File Explorer Area */}
      <main className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* Top Toolbar */}
        <header className="px-4 py-3 border-b border-[var(--ar-border)] bg-[var(--ar-surface)] flex flex-wrap items-center justify-between gap-2.5">
          {/* Breadcrumbs */}
          <div className="flex items-center gap-1.5 text-xs min-w-0 flex-wrap">
            <button
              type="button"
              onClick={() => setFolderId(null)}
              className="font-semibold text-[var(--ar-text)] hover:text-[var(--ar-primary)] transition-colors"
            >
              {isAr
                ? SECTION_ITEMS.find((s) => s.key === section)?.ar
                : SECTION_ITEMS.find((s) => s.key === section)?.en}
            </button>
            {breadcrumbs.map((bc) => (
              <React.Fragment key={bc.id}>
                <ChevronRight className="w-3.5 h-3.5 text-[var(--ar-text-muted)]" />
                <button
                  type="button"
                  onClick={() => setFolderId(bc.id)}
                  className="font-medium text-[var(--ar-text-muted)] hover:text-[var(--ar-text)] truncate max-w-[140px]"
                >
                  {bc.name}
                </button>
              </React.Fragment>
            ))}
          </div>

          {/* Search, Filter, Sort, View Switch */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className={`w-3.5 h-3.5 text-[var(--ar-text-muted)] absolute top-1/2 -translate-y-1/2 ${isAr ? 'right-2.5' : 'left-2.5'}`} />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={isAr ? 'ابحث باسم الملف أو الوسم...' : 'Search name, tag...'}
                className={`h-8 text-xs rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface-muted)] text-[var(--ar-text)] w-44 sm:w-52 focus:outline-none focus:ring-2 focus:ring-[var(--ar-primary)]/30 ${isAr ? 'pr-8 pl-2.5' : 'pl-8 pr-2.5'}`}
              />
            </div>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as StorageFileCategory | 'all')}
              className="h-8 px-2 text-xs rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface-muted)] text-[var(--ar-text)]"
            >
              <option value="all">{isAr ? 'كل الأنواع' : 'All Types'}</option>
              <option value="image">{isAr ? 'صور' : 'Images'}</option>
              <option value="video">{isAr ? 'فيديو' : 'Videos'}</option>
              <option value="audio">{isAr ? 'صوت' : 'Audio'}</option>
              <option value="document">{isAr ? 'مستندات' : 'Documents'}</option>
              <option value="spreadsheet">{isAr ? 'جداول' : 'Spreadsheets'}</option>
            </select>

            <select
              value={`${sortBy}:${sortDir}`}
              onChange={(e) => {
                const [sb, sd] = e.target.value.split(':') as ['name' | 'date' | 'size' | 'type', 'asc' | 'desc'];
                setSortBy(sb);
                setSortDir(sd);
              }}
              className="h-8 px-2 text-xs rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface-muted)] text-[var(--ar-text)]"
            >
              <option value="date:desc">{isAr ? 'الأحدث أولاً' : 'Newest'}</option>
              <option value="date:asc">{isAr ? 'الأقدم أولاً' : 'Oldest'}</option>
              <option value="name:asc">{isAr ? 'الاسم (أ-ي)' : 'Name (A–Z)'}</option>
              <option value="size:desc">{isAr ? 'الأكبر حجمًا' : 'Largest'}</option>
              <option value="type:asc">{isAr ? 'النوع' : 'Type'}</option>
            </select>

            <div className="flex items-center rounded-lg border border-[var(--ar-border)] overflow-hidden bg-[var(--ar-surface-muted)]">
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                className={`h-8 w-8 flex items-center justify-center ${viewMode === 'grid' ? 'bg-[var(--ar-surface)] text-[var(--ar-primary)]' : 'text-[var(--ar-text-muted)]'}`}
                title={isAr ? 'عرض شبكي' : 'Grid view'}
              >
                <Grid className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={`h-8 w-8 flex items-center justify-center ${viewMode === 'list' ? 'bg-[var(--ar-surface)] text-[var(--ar-primary)]' : 'text-[var(--ar-text-muted)]'}`}
                title={isAr ? 'عرض قائمة' : 'List view'}
              >
                <List className="w-3.5 h-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => void loadAll()}
              className="h-8 w-8 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface-muted)] flex items-center justify-center text-[var(--ar-text-muted)] hover:text-[var(--ar-text)]"
              title={isAr ? 'تحديث' : 'Refresh'}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>

            <button
              type="button"
              onClick={() => setDetailsOpen((v) => !v)}
              className={`h-8 w-8 rounded-lg border border-[var(--ar-border)] flex items-center justify-center ${detailsOpen ? 'bg-[var(--ar-primary)]/12 text-[var(--ar-primary)]' : 'bg-[var(--ar-surface-muted)] text-[var(--ar-text-muted)]'}`}
              title={isAr ? 'لوحة التفاصيل' : 'Details panel'}
            >
              <Info className="w-3.5 h-3.5" />
            </button>
          </div>
        </header>

        {/* Bulk Action Bar */}
        {selectedIds.length > 0 && (
          <div className="px-4 py-2 border-b border-[var(--ar-border)] bg-[var(--ar-primary)]/8 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-medium text-[var(--ar-text)]">
              {isAr ? `تم تحديد ${selectedIds.length} ملف` : `${selectedIds.length} selected`}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {section === 'trash' ? (
                <>
                  <button
                    type="button"
                    onClick={() => void handleBulk('restore')}
                    className="h-7 px-2.5 rounded-md border border-[var(--ar-border)] bg-[var(--ar-surface)] hover:bg-[var(--ar-surface-muted)] flex items-center gap-1"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    {isAr ? 'استعادة' : 'Restore'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleBulk('delete_permanent')}
                    className="h-7 px-2.5 rounded-md bg-red-600 text-white hover:bg-red-700 flex items-center gap-1"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {isAr ? 'حذف نهائي' : 'Delete Forever'}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setMoveDestinationId('');
                      setMoveTargetIds(selectedIds);
                    }}
                    className="h-7 px-2.5 rounded-md border border-[var(--ar-border)] bg-[var(--ar-surface)] hover:bg-[var(--ar-surface-muted)] flex items-center gap-1"
                  >
                    <FolderInput className="w-3.5 h-3.5" />
                    {isAr ? 'نقل' : 'Move'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleBulk('star')}
                    className="h-7 px-2.5 rounded-md border border-[var(--ar-border)] bg-[var(--ar-surface)] hover:bg-[var(--ar-surface-muted)] flex items-center gap-1"
                  >
                    <Star className="w-3.5 h-3.5" />
                    {isAr ? 'تمييز' : 'Star'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleBulk('trash')}
                    className="h-7 px-2.5 rounded-md border border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400 hover:bg-red-500/20 flex items-center gap-1"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {isAr ? 'حذف' : 'Trash'}
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                className="h-7 px-2 text-[var(--ar-text-muted)] hover:text-[var(--ar-text)]"
              >
                {isAr ? 'إلغاء' : 'Clear'}
              </button>
            </div>
          </div>
        )}

        {/* Inline Feedback */}
        {error && (
          <div className="mx-4 mt-3 px-3 py-2 rounded-xl border border-red-500/30 bg-red-500/10 text-xs text-red-600 dark:text-red-400 flex items-center justify-between gap-2">
            <span>{error}</span>
            <button type="button" onClick={() => setError(null)}>
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        {toast && (
          <div className="mx-4 mt-3 px-3 py-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-2">
            <Check className="w-3.5 h-3.5" />
            {toast}
          </div>
        )}

        {/* Explorer Content */}
        <div className="flex-1 overflow-y-auto p-4">
          {loading ? (
            <div className="flex items-center justify-center h-64 text-sm text-[var(--ar-text-muted)] gap-2">
              <Loader2 className="w-5 h-5 animate-spin" />
              {isAr ? 'جارٍ تحميل الملفات...' : 'Loading files...'}
            </div>
          ) : visibleFolders.length === 0 && files.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-72 text-center border border-dashed border-[var(--ar-border)] rounded-2xl bg-[var(--ar-surface)]/60 p-6">
              <HardDrive className="w-11 h-11 text-[var(--ar-text-muted)] opacity-35 mb-3" />
              <h3 className="text-sm font-semibold text-[var(--ar-text)]">
                {section === 'trash'
                  ? isAr ? 'سلة المهملات فارغة' : 'Trash is empty'
                  : isAr ? 'لا توجد ملفات هنا بعد' : 'No files here yet'}
              </h3>
              <p className="text-xs text-[var(--ar-text-muted)] mt-1 max-w-sm">
                {section === 'trash'
                  ? isAr ? 'ستظهر الملفات المحذوفة هنا قبل حذفها نهائيًا.' : 'Deleted files appear here before permanent removal.'
                  : isAr ? 'اسحب الملفات وأفلتها هنا أو اضغط على زر الرفع لإضافة وسائط ومستندات.' : 'Drag and drop files here, or click Upload to add media, catalogs, and documents.'}
              </p>
              {section !== 'trash' && (
                <button
                  type="button"
                  onClick={() => setWorkspaceTab('drive')}
                  className="mt-4 h-9 px-4 rounded-lg bg-[var(--ar-primary)] text-white text-xs font-medium flex items-center gap-1.5"
                >
                  <Cloud className="w-3.5 h-3.5" />
                  {isAr ? 'رفع الملفات الجديدة إلى Google Drive' : 'Upload New Files to Google Drive'}
                </button>
              )}
            </div>
          ) : viewMode === 'grid' ? (
            <div className="space-y-5">
              {visibleFolders.length > 0 && (
                <div>
                  <h4 className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ar-text-muted)] mb-2">
                    {isAr ? 'المجلدات' : 'Folders'}
                  </h4>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3">
                    {visibleFolders.map((folder) => (
                      <div
                        key={folder.id}
                        onDoubleClick={() => setFolderId(folder.id)}
                        onClick={() => setFolderId(folder.id)}
                        className="group cursor-pointer p-3 rounded-xl border border-[var(--ar-border)] bg-[var(--ar-surface)] hover:border-[var(--ar-primary)]/45 transition-colors flex items-center justify-between gap-2"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Folder className="w-6 h-6 text-amber-500 fill-amber-500/15 shrink-0" />
                          <span className="text-xs font-medium text-[var(--ar-text)] truncate">{folder.name}</span>
                        </div>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setRenameTarget({ type: 'folder', id: folder.id, name: folder.name });
                            setRenameValue(folder.name);
                          }}
                          className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-[var(--ar-surface-muted)] text-[var(--ar-text-muted)]"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {files.length > 0 && (
                <div>
                  <h4 className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ar-text-muted)] mb-2">
                    {isAr ? 'الملفات' : 'Files'}
                  </h4>
                  <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3">
                    {files.map((file) => {
                      const isSelected = selectedIds.includes(file.id);
                      const isActive = activeFile?.id === file.id;
                      const isStarred = currentUserId
                        ? file.starredByUserIds.includes(currentUserId)
                        : file.starredByUserIds.length > 0;
                      return (
                        <div
                          key={file.id}
                          onClick={() => void inspectFile(file)}
                          className={`group relative rounded-xl border bg-[var(--ar-surface)] p-2.5 transition-all cursor-pointer flex flex-col ${
                            isActive || isSelected
                              ? 'border-[var(--ar-primary)] ring-2 ring-[var(--ar-primary)]/20'
                              : 'border-[var(--ar-border)] hover:border-[var(--ar-primary)]/40'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleSelectId(file.id);
                            }}
                            className={`absolute top-2 ${isAr ? 'right-2' : 'left-2'} z-10 w-5 h-5 rounded border flex items-center justify-center transition-opacity ${
                              isSelected
                                ? 'bg-[var(--ar-primary)] border-[var(--ar-primary)] text-white opacity-100'
                                : 'bg-[var(--ar-surface)]/90 border-[var(--ar-border)] opacity-0 group-hover:opacity-100'
                            }`}
                          >
                            {isSelected && <Check className="w-3 h-3" />}
                          </button>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleToggleStar(file);
                            }}
                            className={`absolute top-2 ${isAr ? 'left-2' : 'right-2'} z-10 p-1 rounded-full bg-[var(--ar-surface)]/85 transition-opacity ${
                              isStarred ? 'text-amber-500 opacity-100' : 'text-[var(--ar-text-muted)] opacity-0 group-hover:opacity-100'
                            }`}
                          >
                            <Star className={`w-3.5 h-3.5 ${isStarred ? 'fill-amber-500' : ''}`} />
                          </button>

                          <div className="w-full aspect-[4/3] rounded-lg bg-[var(--ar-surface-muted)] overflow-hidden flex items-center justify-center mb-2">
                            {file.category === 'image' && file.previewUrl ? (
                              <img src={file.previewUrl} alt={file.name} className="w-full h-full object-cover" loading="lazy" />
                            ) : (
                              renderFileIcon(file.category, 'w-10 h-10')
                            )}
                          </div>

                          <div className="text-xs font-medium text-[var(--ar-text)] truncate" title={file.name}>
                            {file.name}
                          </div>
                          <div className="mt-1 flex items-center justify-between text-[10px] text-[var(--ar-text-muted)]">
                            <span className="tabular-nums">{formatBytes(file.sizeBytes)}</span>
                            <span className="flex items-center gap-1">
                              {file.driveFileId && <Cloud className="w-3 h-3 text-[var(--ar-primary)]" />}
                              {file.isKnowledgeSource && <BookOpen className="w-3 h-3 text-teal-500" />}
                              {file.extension?.toUpperCase()}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-[var(--ar-border)] bg-[var(--ar-surface)] overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-[var(--ar-surface-muted)] text-[var(--ar-text-muted)] border-b border-[var(--ar-border)]">
                  <tr>
                    <th className="w-9 px-3 py-2.5 text-start">
                      <input
                        type="checkbox"
                        checked={files.length > 0 && selectedIds.length === files.length}
                        onChange={(e) => setSelectedIds(e.target.checked ? files.map((f) => f.id) : [])}
                      />
                    </th>
                    <th className="px-3 py-2.5 text-start font-medium">{isAr ? 'الاسم' : 'Name'}</th>
                    <th className="px-3 py-2.5 text-start font-medium hidden sm:table-cell">{isAr ? 'النوع' : 'Type'}</th>
                    <th className="px-3 py-2.5 text-start font-medium hidden md:table-cell">{isAr ? 'الحجم' : 'Size'}</th>
                    <th className="px-3 py-2.5 text-start font-medium hidden lg:table-cell">{isAr ? 'آخر تعديل' : 'Modified'}</th>
                    <th className="px-3 py-2.5 text-end font-medium">{isAr ? 'إجراءات' : 'Actions'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--ar-border)]">
                  {visibleFolders.map((folder) => (
                    <tr
                      key={folder.id}
                      onClick={() => setFolderId(folder.id)}
                      className="cursor-pointer hover:bg-[var(--ar-surface-muted)]/60"
                    >
                      <td className="px-3 py-2.5" />
                      <td className="px-3 py-2.5 font-medium flex items-center gap-2">
                        <Folder className="w-4 h-4 text-amber-500 fill-amber-500/15" />
                        {folder.name}
                      </td>
                      <td className="px-3 py-2.5 text-[var(--ar-text-muted)] hidden sm:table-cell">{isAr ? 'مجلد' : 'Folder'}</td>
                      <td className="px-3 py-2.5 text-[var(--ar-text-muted)] hidden md:table-cell">—</td>
                      <td className="px-3 py-2.5 text-[var(--ar-text-muted)] hidden lg:table-cell">
                        {new Date(folder.updatedAt).toLocaleDateString()}
                      </td>
                      <td className="px-3 py-2.5 text-end" />
                    </tr>
                  ))}
                  {files.map((file) => {
                    const isSelected = selectedIds.includes(file.id);
                    return (
                      <tr
                        key={file.id}
                        onClick={() => void inspectFile(file)}
                        className={`cursor-pointer transition-colors ${
                          activeFile?.id === file.id ? 'bg-[var(--ar-primary)]/8' : 'hover:bg-[var(--ar-surface-muted)]/60'
                        }`}
                      >
                        <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                          <input type="checkbox" checked={isSelected} onChange={() => toggleSelectId(file.id)} />
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-2.5 min-w-0">
                            {renderFileIcon(file.category, 'w-4 h-4 shrink-0')}
                            <span className="font-medium truncate max-w-[260px]">{file.name}</span>
                            {file.driveFileId && <Cloud className="w-3.5 h-3.5 text-[var(--ar-primary)] shrink-0" />}
                            {file.isKnowledgeSource && <BookOpen className="w-3.5 h-3.5 text-teal-500 shrink-0" />}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-[var(--ar-text-muted)] uppercase hidden sm:table-cell">
                          {file.extension || file.category}
                        </td>
                        <td className="px-3 py-2.5 text-[var(--ar-text-muted)] tabular-nums hidden md:table-cell">
                          {formatBytes(file.sizeBytes)}
                        </td>
                        <td className="px-3 py-2.5 text-[var(--ar-text-muted)] hidden lg:table-cell">
                          {new Date(file.updatedAt).toLocaleDateString()}
                        </td>
                        <td className="px-3 py-2.5 text-end" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-1">
                            {file.downloadUrl && (
                              <a
                                href={file.downloadUrl}
                                className="p-1.5 rounded hover:bg-[var(--ar-surface-muted)] text-[var(--ar-text-muted)] hover:text-[var(--ar-text)]"
                                title={isAr ? 'تحميل' : 'Download'}
                              >
                                <Download className="w-3.5 h-3.5" />
                              </a>
                            )}
                            {section === 'trash' ? (
                              <button
                                type="button"
                                onClick={() => void handleRestore(file)}
                                className="p-1.5 rounded hover:bg-[var(--ar-surface-muted)] text-emerald-600"
                                title={isAr ? 'استعادة' : 'Restore'}
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => void handleDeleteRequest(file, false)}
                                className="p-1.5 rounded hover:bg-red-500/10 text-[var(--ar-text-muted)] hover:text-red-500"
                                title={isAr ? 'حذف' : 'Trash'}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </main>

      {/* Right Details / Preview / Usage References Panel */}
      {detailsOpen && activeFile && (
        <aside className="hidden xl:flex w-80 shrink-0 border-s border-[var(--ar-border)] bg-[var(--ar-surface)] flex-col overflow-hidden">
          <div className="px-4 py-3 border-b border-[var(--ar-border)] flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--ar-text)]">{isAr ? 'تفاصيل الملف' : 'File Details'}</span>
            <button
              type="button"
              onClick={() => setDetailsOpen(false)}
              className="p-1 rounded hover:bg-[var(--ar-surface-muted)] text-[var(--ar-text-muted)]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {/* Preview */}
            <div className="w-full aspect-video rounded-xl bg-[var(--ar-surface-muted)] border border-[var(--ar-border)] overflow-hidden flex items-center justify-center">
              {activeFile.category === 'image' && activeFile.previewUrl ? (
                <img src={activeFile.previewUrl} alt={activeFile.name} className="w-full h-full object-contain" />
              ) : activeFile.category === 'video' && activeFile.previewUrl ? (
                <video src={activeFile.previewUrl} controls className="w-full h-full" />
              ) : activeFile.category === 'audio' && activeFile.previewUrl ? (
                <audio src={activeFile.previewUrl} controls className="w-[90%]" />
              ) : (
                renderFileIcon(activeFile.category, 'w-12 h-12')
              )}
            </div>

            <div>
              <div className="text-sm font-semibold text-[var(--ar-text)] break-words">{activeFile.name}</div>
              <div className="text-[11px] text-[var(--ar-text-muted)] mt-0.5">
                {formatBytes(activeFile.sizeBytes)} · {activeFile.extension?.toUpperCase() || activeFile.mimeType}
              </div>
            </div>

            {/* Quick Actions */}
            <div className="grid grid-cols-2 gap-2 text-xs">
              {activeFile.downloadUrl && (
                <a
                  href={activeFile.downloadUrl}
                  className="h-8 px-2.5 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface-muted)] hover:bg-[var(--ar-border)]/40 flex items-center justify-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  {isAr ? 'تحميل' : 'Download'}
                </a>
              )}
              <button
                type="button"
                onClick={() => void handleCopyLink(activeFile)}
                className="h-8 px-2.5 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface-muted)] hover:bg-[var(--ar-border)]/40 flex items-center justify-center gap-1.5"
              >
                <Link2 className="w-3.5 h-3.5" />
                {isAr ? 'نسخ الرابط' : 'Copy Link'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setRenameTarget({ type: 'file', id: activeFile.id, name: activeFile.name });
                  setRenameValue(activeFile.name);
                }}
                className="h-8 px-2.5 rounded-lg border border-[var(--ar-border)] hover:bg-[var(--ar-surface-muted)] flex items-center justify-center gap-1.5"
              >
                <Pencil className="w-3.5 h-3.5" />
                {isAr ? 'إعادة تسمية' : 'Rename'}
              </button>
              <button
                type="button"
                onClick={() => void handleDuplicate(activeFile)}
                className="h-8 px-2.5 rounded-lg border border-[var(--ar-border)] hover:bg-[var(--ar-surface-muted)] flex items-center justify-center gap-1.5"
              >
                <Copy className="w-3.5 h-3.5" />
                {isAr ? 'نسخ' : 'Duplicate'}
              </button>
              {section === 'trash' ? (
                <>
                  <button
                    type="button"
                    onClick={() => void handleRestore(activeFile)}
                    className="h-8 px-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 flex items-center justify-center gap-1.5"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    {isAr ? 'استعادة' : 'Restore'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteRequest(activeFile, true)}
                    className="h-8 px-2.5 rounded-lg bg-red-600 text-white flex items-center justify-center gap-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {isAr ? 'حذف نهائي' : 'Delete'}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setMoveDestinationId(activeFile.folderId || '');
                      setMoveTargetIds([activeFile.id]);
                    }}
                    className="h-8 px-2.5 rounded-lg border border-[var(--ar-border)] hover:bg-[var(--ar-surface-muted)] flex items-center justify-center gap-1.5"
                  >
                    <FolderInput className="w-3.5 h-3.5" />
                    {isAr ? 'نقل' : 'Move'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDeleteRequest(activeFile, false)}
                    className="h-8 px-2.5 rounded-lg border border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400 flex items-center justify-center gap-1.5"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {isAr ? 'حذف' : 'Trash'}
                  </button>
                </>
              )}
            </div>

            {/* Metadata */}
            <div className="space-y-2 text-xs border-t border-[var(--ar-border)] pt-3">
              <div className="flex justify-between gap-2">
                <span className="text-[var(--ar-text-muted)]">{isAr ? 'المالك' : 'Owner'}</span>
                <span className="font-medium truncate">{activeFile.ownerName}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[var(--ar-text-muted)]">{isAr ? 'الظهور' : 'Visibility'}</span>
                <span className="flex items-center gap-1 capitalize">
                  <Share2 className="w-3 h-3" />
                  {activeFile.visibility}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[var(--ar-text-muted)]">{isAr ? 'المصدر' : 'Provider'}</span>
                <span className="capitalize">{activeFile.provider.replace('_', ' ')}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-[var(--ar-text-muted)]">{isAr ? 'تاريخ التحديث' : 'Updated'}</span>
                <span>{new Date(activeFile.updatedAt).toLocaleString()}</span>
              </div>
              {activeFile.driveWebViewLink && (
                <a
                  href={activeFile.driveWebViewLink}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[var(--ar-primary)] hover:underline pt-1"
                >
                  <ExternalLink className="w-3 h-3" />
                  {isAr ? 'فتح في Google Drive' : 'Open in Google Drive'}
                </a>
              )}
            </div>

            {/* Live Usage References */}
            <div className="space-y-2 border-t border-[var(--ar-border)] pt-3">
              <div className="text-xs font-semibold text-[var(--ar-text)]">
                {isAr ? 'مواقع الاستخدام في MARKA' : 'Used Across MARKA'}
              </div>
              {detailsLoading ? (
                <div className="text-[11px] text-[var(--ar-text-muted)] flex items-center gap-1.5">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  {isAr ? 'جارٍ الفحص...' : 'Checking references...'}
                </div>
              ) : !activeFile.usageReferences?.length ? (
                <div className="text-[11px] text-[var(--ar-text-muted)]">
                  {isAr ? 'غير مرتبط بأي منشور أو رسالة أو سير عمل حاليًا.' : 'Not currently referenced by any post, KB doc, snippet, or workflow.'}
                </div>
              ) : (
                <div className="space-y-1.5">
                  {activeFile.usageReferences.map((ref, idx) => (
                    <div key={`${ref.module}-${ref.entityId}-${idx}`} className="p-2 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface-muted)]/60 text-[11px]">
                      <div className="font-medium text-[var(--ar-text)] truncate">{ref.label}</div>
                      <div className="text-[10px] text-[var(--ar-text-muted)] capitalize">{ref.module.replace('_', ' ')}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </aside>
      )}

      {/* New Folder Modal */}
      {newFolderOpen && (
        <div className="fixed inset-0 z-[85] flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-[var(--ar-border)] bg-[var(--ar-surface)] p-5 space-y-4 shadow-xl">
            <h3 className="text-sm font-semibold">{isAr ? 'إنشاء مجلد جديد' : 'Create New Folder'}</h3>
            <input
              type="text"
              value={newFolderName}
              onChange={(e) => setNewFolderName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void handleCreateFolder()}
              placeholder={isAr ? 'اسم المجلد...' : 'Folder name...'}
              className="w-full h-9 px-3 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface-muted)] text-xs"
              autoFocus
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
                onClick={() => void handleCreateFolder()}
                className="h-8 px-3 rounded-lg bg-[var(--ar-primary)] text-white text-xs font-medium"
              >
                {isAr ? 'إنشاء' : 'Create'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rename Modal */}
      {renameTarget && (
        <div className="fixed inset-0 z-[85] flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-[var(--ar-border)] bg-[var(--ar-surface)] p-5 space-y-4 shadow-xl">
            <h3 className="text-sm font-semibold">{isAr ? 'إعادة التسمية' : 'Rename Item'}</h3>
            <input
              type="text"
              value={renameValue}
              onChange={(e) => setRenameValue(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void handleConfirmRename()}
              className="w-full h-9 px-3 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface-muted)] text-xs"
              autoFocus
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRenameTarget(null)}
                className="h-8 px-3 rounded-lg border border-[var(--ar-border)] text-xs"
              >
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmRename()}
                className="h-8 px-3 rounded-lg bg-[var(--ar-primary)] text-white text-xs font-medium"
              >
                {isAr ? 'حفظ' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Move Modal */}
      {moveTargetIds && (
        <div className="fixed inset-0 z-[85] flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-[var(--ar-border)] bg-[var(--ar-surface)] p-5 space-y-4 shadow-xl">
            <h3 className="text-sm font-semibold">{isAr ? 'نقل الملفات إلى مجلد' : 'Move Files to Folder'}</h3>
            <select
              value={moveDestinationId}
              onChange={(e) => setMoveDestinationId(e.target.value)}
              className="w-full h-9 px-3 rounded-lg border border-[var(--ar-border)] bg-[var(--ar-surface-muted)] text-xs"
            >
              <option value="">{isAr ? 'المجلد الرئيسي (الجذر)' : 'Root (All Files)'}</option>
              {allFolders
                .filter((f) => !f.trashedAt)
                .map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
            </select>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMoveTargetIds(null)}
                className="h-8 px-3 rounded-lg border border-[var(--ar-border)] text-xs"
              >
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmMove()}
                className="h-8 px-3 rounded-lg bg-[var(--ar-primary)] text-white text-xs font-medium"
              >
                {isAr ? 'نقل' : 'Move'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Referenced-File Safe Deletion Confirmation */}
      {deleteConfirm && (
        <div className="fixed inset-0 z-[95] flex items-center justify-center bg-black/55 p-4">
          <div className="w-full max-w-md rounded-2xl border border-[var(--ar-border)] bg-[var(--ar-surface)] p-5 space-y-4 shadow-2xl">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-500 shrink-0 mt-0.5" />
              <div>
                <h3 className="text-sm font-semibold text-[var(--ar-text)]">
                  {isAr ? 'هذا الملف مستخدم حاليًا' : 'File Is Currently In Use'}
                </h3>
                <p className="text-xs text-[var(--ar-text-muted)] mt-1">
                  {isAr
                    ? `"${deleteConfirm.file.name}" مرتبط بالعناصر التالية. هل تريد بالتأكيد ${deleteConfirm.permanent ? 'حذفه نهائيًا' : 'نقله إلى سلة المهملات'}؟`
                    : `"${deleteConfirm.file.name}" is referenced in the items below. Are you sure you want to ${deleteConfirm.permanent ? 'permanently delete it' : 'move it to Trash'}?`}
                </p>
              </div>
            </div>
            <div className="max-h-36 overflow-y-auto space-y-1.5">
              {deleteConfirm.references.map((r, i) => (
                <div key={i} className="px-3 py-1.5 rounded-lg bg-[var(--ar-surface-muted)] text-xs flex justify-between">
                  <span className="truncate font-medium">{r.label}</span>
                  <span className="text-[10px] text-[var(--ar-text-muted)] capitalize">{r.module.replace('_', ' ')}</span>
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteConfirm(null)}
                className="h-8 px-3 rounded-lg border border-[var(--ar-border)] text-xs"
              >
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmReferencedDelete()}
                className="h-8 px-3 rounded-lg bg-red-600 text-white text-xs font-medium"
              >
                {isAr ? 'نعم، احذف' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Google Drive Sync Settings Modal */}
      <DriveSyncModal
        open={driveModalOpen}
        onClose={() => setDriveModalOpen(false)}
        language={language}
        onSynced={() => void loadAll()}
      />
          </div>
        </>
      )}
    </div>
  );
};
