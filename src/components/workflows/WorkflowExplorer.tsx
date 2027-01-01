import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode2,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Home,
  LayoutGrid,
  List,
  Loader2,
  MoreVertical,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Workflow as WorkflowIcon,
} from 'lucide-react';
import type { Workflow, WorkflowFolder } from '../../types.ts';
import type { Lang } from '../../lib/i18n.ts';
import { formatRelativeTime } from '../../lib/format.ts';

export type ExplorerLocation = 'all' | 'general' | string;

const FOLDER_COLORS = [
  '#F59E0B',
  '#4F46E5',
  '#0EA5E9',
  '#10B981',
  '#EF4444',
  '#8B5CF6',
  '#EC4899',
  '#64748B',
];

type SelectedItem = { kind: 'folder' | 'workflow'; id: string } | null;

type ContextMenuState =
  | { x: number; y: number; target: 'empty' }
  | { x: number; y: number; target: 'folder'; folder: WorkflowFolder }
  | { x: number; y: number; target: 'workflow'; workflow: Workflow };

interface WorkflowExplorerProps {
  lang: Lang;
  folders: WorkflowFolder[];
  workflows: Workflow[];
  location: ExplorerLocation;
  onChangeLocation: (loc: ExplorerLocation) => void;
  onRefresh: () => Promise<void>;
  onOpenWorkflow: (workflowId: string) => void;
  onCreateFolder: (data: {
    name: string;
    description?: string;
    color?: string;
    parentId?: string | null;
  }) => Promise<WorkflowFolder | void>;
  onUpdateFolder: (
    folderId: string,
    data: { name?: string; description?: string | null; color?: string | null; parentId?: string | null }
  ) => Promise<void>;
  onDeleteFolder: (folderId: string) => Promise<void>;
  onCreateWorkflow: (folderId: string | null) => Promise<void>;
  onRenameWorkflow: (workflowId: string, nextName: string) => Promise<void>;
  onMoveWorkflow: (workflowId: string, folderId: string | null) => Promise<void>;
  onRequestMoveWorkflow: (wf: Workflow) => void;
  onDuplicateWorkflow: (workflowId: string) => Promise<void>;
  onArchiveWorkflow: (workflowId: string) => Promise<void>;
  onRestoreWorkflow: (workflowId: string) => Promise<void>;
  onRequestDeleteWorkflow: (wf: Workflow) => void;
}

function collectDescendantIds(folders: WorkflowFolder[], rootId: string): Set<string> {
  const result = new Set<string>([rootId]);
  let added = true;
  while (added) {
    added = false;
    for (const f of folders) {
      if (f.parentId && result.has(f.parentId) && !result.has(f.id)) {
        result.add(f.id);
        added = true;
      }
    }
  }
  return result;
}

export function WorkflowExplorer({
  lang,
  folders,
  workflows,
  location,
  onChangeLocation,
  onRefresh,
  onOpenWorkflow,
  onCreateFolder,
  onUpdateFolder,
  onDeleteFolder,
  onCreateWorkflow,
  onRenameWorkflow,
  onMoveWorkflow,
  onRequestMoveWorkflow,
  onDuplicateWorkflow,
  onArchiveWorkflow,
  onRestoreWorkflow,
  onRequestDeleteWorkflow,
}: WorkflowExplorerProps) {
  const isAr = lang === 'ar';

  // Navigation history (like Windows Explorer Back / Forward)
  const [history, setHistory] = useState<ExplorerLocation[]>([location]);
  const [historyIdx, setHistoryIdx] = useState(0);

  // View & filters
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'draft' | 'paused' | 'archived'>('all');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  // Selection, inline creation & inline rename
  const [selected, setSelected] = useState<SelectedItem>(null);
  const [creatingFolderName, setCreatingFolderName] = useState<string | null>(null);
  const [creatingFolderParentId, setCreatingFolderParentId] = useState<string | null>(null);
  const [creatingBusy, setCreatingBusy] = useState(false);
  const [renaming, setRenaming] = useState<{ kind: 'folder' | 'workflow'; id: string; value: string } | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);

  // Context menu & delete folder confirmation
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [deletingFolder, setDeletingFolder] = useState<WorkflowFolder | null>(null);
  const [deletingFolderBusy, setDeletingFolderBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // Drag & Drop
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);

  const createInputRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const creatingLockRef = useRef(false);
  const renamingLockRef = useRef(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const validFolderIds = useMemo(() => new Set(folders.map((f) => f.id)), [folders]);
  const folderById = useMemo(() => {
    const m = new Map<string, WorkflowFolder>();
    for (const f of folders) m.set(f.id, f);
    return m;
  }, [folders]);

  const navigate = (next: ExplorerLocation) => {
    if (next === location) return;
    setSelected(null);
    setContextMenu(null);
    setCreatingFolderName(null);
    onChangeLocation(next);
    const sliced = history.slice(0, historyIdx + 1);
    sliced.push(next);
    setHistory(sliced);
    setHistoryIdx(sliced.length - 1);
    if (next !== 'all' && next !== 'general') {
      setExpandedIds((prev) => {
        const copy = new Set(prev);
        let cur: WorkflowFolder | undefined = folderById.get(next);
        while (cur?.parentId) {
          copy.add(cur.parentId);
          cur = folderById.get(cur.parentId);
        }
        return copy;
      });
    }
  };

  const goBack = () => {
    if (historyIdx <= 0) return;
    const nextIdx = historyIdx - 1;
    setHistoryIdx(nextIdx);
    onChangeLocation(history[nextIdx]);
    setSelected(null);
  };

  const goForward = () => {
    if (historyIdx >= history.length - 1) return;
    const nextIdx = historyIdx + 1;
    setHistoryIdx(nextIdx);
    onChangeLocation(history[nextIdx]);
    setSelected(null);
  };

  const currentFolder = location !== 'all' && location !== 'general' ? folderById.get(location) || null : null;

  const goUp = () => {
    if (location === 'all') return;
    if (location === 'general') {
      navigate('all');
      return;
    }
    if (currentFolder?.parentId && validFolderIds.has(currentFolder.parentId)) {
      navigate(currentFolder.parentId);
    } else {
      navigate('all');
    }
  };

  // Breadcrumb path
  const breadcrumbs = useMemo(() => {
    const items: Array<{ label: string; loc: ExplorerLocation }> = [
      { label: isAr ? 'كل الـ Workflows' : 'All Workflows', loc: 'all' },
    ];
    if (location === 'general') {
      items.push({ label: isAr ? 'عام (غير مصنف)' : 'General', loc: 'general' });
      return items;
    }
    if (currentFolder) {
      const chain: WorkflowFolder[] = [];
      const seen = new Set<string>();
      let cur: WorkflowFolder | undefined = currentFolder;
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        chain.unshift(cur);
        cur = cur.parentId ? folderById.get(cur.parentId) : undefined;
      }
      for (const f of chain) items.push({ label: f.name, loc: f.id });
    }
    return items;
  }, [location, currentFolder, folderById, isAr]);

  // Direct workflow counts + recursive counts per folder
  const counts = useMemo(() => {
    const direct = new Map<string, number>();
    let general = 0;
    for (const wf of workflows) {
      if (wf.folderId && validFolderIds.has(wf.folderId)) {
        direct.set(wf.folderId, (direct.get(wf.folderId) || 0) + 1);
      } else {
        general += 1;
      }
    }
    const subfoldersDirect = new Map<string, number>();
    for (const f of folders) {
      if (f.parentId && validFolderIds.has(f.parentId)) {
        subfoldersDirect.set(f.parentId, (subfoldersDirect.get(f.parentId) || 0) + 1);
      }
    }
    return { direct, subfoldersDirect, general, total: workflows.length };
  }, [workflows, folders, validFolderIds]);

  // Focus inline inputs when opened
  useEffect(() => {
    if (creatingFolderName !== null) {
      setTimeout(() => {
        createInputRef.current?.focus();
        createInputRef.current?.select();
      }, 20);
    }
  }, [creatingFolderName !== null]);

  useEffect(() => {
    if (renaming) {
      setTimeout(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
      }, 20);
    }
  }, [renaming?.id, renaming?.kind]);

  // Close context menu on outside click / escape
  useEffect(() => {
    if (!contextMenu) return;
    const onDown = () => setContextMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('click', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

  // Compute visible folders and workflows for current view
  const q = search.trim().toLowerCase();

  const visibleFolders = useMemo(() => {
    if (location === 'general') return [];
    let list: WorkflowFolder[];
    if (q) {
      list = folders.filter((f) => f.name.toLowerCase().includes(q) || (f.description || '').toLowerCase().includes(q));
    } else if (location === 'all') {
      list = folders.filter((f) => !f.parentId || !validFolderIds.has(f.parentId));
    } else {
      list = folders.filter((f) => f.parentId === location);
    }
    return [...list].sort((a, b) => (a.order ?? 9999) - (b.order ?? 9999) || a.name.localeCompare(b.name));
  }, [folders, location, validFolderIds, q]);

  const visibleWorkflows = useMemo(() => {
    return workflows.filter((wf) => {
      const wfFolder = wf.folderId && validFolderIds.has(wf.folderId) ? wf.folderId : null;
      if (statusFilter !== 'all' && wf.status !== statusFilter) return false;
      if (q) {
        return wf.name.toLowerCase().includes(q) || (wf.description || '').toLowerCase().includes(q);
      }
      if (location === 'general') return wfFolder === null;
      if (location === 'all') return wfFolder === null;
      return wfFolder === location;
    });
  }, [workflows, validFolderIds, location, statusFilter, q]);

  // Show virtual General folder tile at root "All Workflows" when not searching and there are workflows inside
  const showGeneralTile = location === 'all' && !q && statusFilter === 'all' && counts.general > 0 && visibleFolders.length > 0;
  const rootWorkflows = useMemo(
    () => (showGeneralTile ? [] : visibleWorkflows),
    [showGeneralTile, visibleWorkflows]
  );

  // Actions
  const startNewFolder = (parentOverride?: string | null) => {
    const parentId =
      parentOverride !== undefined
        ? parentOverride
        : location !== 'all' && location !== 'general'
        ? location
        : null;
    if (parentId) {
      setExpandedIds((prev) => new Set(prev).add(parentId));
    }
    setCreatingFolderParentId(parentId);
    setCreatingFolderName(isAr ? 'مجلد جديد' : 'New Folder');
    setContextMenu(null);
  };

  const commitNewFolder = async () => {
    if (creatingLockRef.current || creatingBusy || creatingFolderName === null) return;
    const trimmed = creatingFolderName.trim();
    if (!trimmed) {
      setCreatingFolderName(null);
      return;
    }
    creatingLockRef.current = true;
    setCreatingBusy(true);
    setActionError(null);
    try {
      await onCreateFolder({
        name: trimmed,
        color: FOLDER_COLORS[folders.length % FOLDER_COLORS.length],
        parentId: creatingFolderParentId,
      });
      setCreatingFolderName(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : isAr ? 'تعذر إنشاء المجلد.' : 'Failed to create folder.');
    } finally {
      creatingLockRef.current = false;
      setCreatingBusy(false);
    }
  };

  const commitRename = async () => {
    if (renamingLockRef.current || !renaming || renameBusy) return;
    const trimmed = renaming.value.trim();
    if (!trimmed) {
      setRenaming(null);
      return;
    }
    renamingLockRef.current = true;
    setRenameBusy(true);
    setActionError(null);
    try {
      if (renaming.kind === 'folder') {
        const current = folderById.get(renaming.id);
        if (current && current.name !== trimmed) {
          await onUpdateFolder(renaming.id, { name: trimmed });
        }
      } else {
        const current = workflows.find((w) => w.id === renaming.id);
        if (current && current.name !== trimmed) {
          await onRenameWorkflow(renaming.id, trimmed);
        }
      }
      setRenaming(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : isAr ? 'تعذرت إعادة التسمية.' : 'Failed to rename item.');
    } finally {
      renamingLockRef.current = false;
      setRenameBusy(false);
    }
  };

  // Drag & Drop handlers (both workflows & folders!)
  const handleDropOnTarget = async (targetFolderId: string | null, e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDropTargetKey(null);
    const wfId = e.dataTransfer.getData('text/marka-workflow-id');
    const fldId = e.dataTransfer.getData('text/marka-folder-id');
    if (wfId) {
      const wf = workflows.find((x) => x.id === wfId);
      if (wf && (wf.folderId || null) !== targetFolderId) {
        await onMoveWorkflow(wfId, targetFolderId);
      }
      return;
    }
    if (fldId && fldId !== targetFolderId) {
      if (targetFolderId) {
        const disallowed = collectDescendantIds(folders, fldId);
        if (disallowed.has(targetFolderId)) return;
      }
      const fld = folderById.get(fldId);
      if (fld && (fld.parentId || null) !== targetFolderId) {
        await onUpdateFolder(fldId, { parentId: targetFolderId });
      }
    }
  };

  // Keyboard navigation (F2 rename, Enter open, Delete)
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (renaming || creatingFolderName !== null) return;
    if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'SELECT') return;
    if (e.key === 'F2' && selected) {
      e.preventDefault();
      if (selected.kind === 'folder') {
        const f = folderById.get(selected.id);
        if (f) setRenaming({ kind: 'folder', id: f.id, value: f.name });
      } else {
        const w = workflows.find((x) => x.id === selected.id);
        if (w) setRenaming({ kind: 'workflow', id: w.id, value: w.name });
      }
    } else if (e.key === 'Enter' && selected) {
      e.preventDefault();
      if (selected.kind === 'folder') navigate(selected.id);
      else onOpenWorkflow(selected.id);
    } else if (e.key === 'Delete' && selected) {
      e.preventDefault();
      if (selected.kind === 'folder') {
        const f = folderById.get(selected.id);
        if (f) setDeletingFolder(f);
      } else {
        const w = workflows.find((x) => x.id === selected.id);
        if (w) onRequestDeleteWorkflow(w);
      }
    } else if (e.key === 'Backspace' && location !== 'all') {
      e.preventDefault();
      goUp();
    }
  };

  const openContext = (e: React.MouseEvent, state: ContextMenuState) => {
    e.preventDefault();
    e.stopPropagation();
    const maxX = Math.max(8, window.innerWidth - 220);
    const maxY = Math.max(8, window.innerHeight - 320);
    setContextMenu({ ...state, x: Math.min(e.clientX, maxX), y: Math.min(e.clientY, maxY) } as ContextMenuState);
  };

  const statusBadge = (status: Workflow['status']) => {
    if (status === 'active') return { label: isAr ? 'منشور' : 'Published', bg: 'rgba(16,185,129,0.14)', fg: '#059669' };
    if (status === 'paused') return { label: isAr ? 'متوقف' : 'Paused', bg: 'rgba(245,158,11,0.15)', fg: '#B45309' };
    if (status === 'archived') return { label: isAr ? 'مؤرشف' : 'Archived', bg: 'rgba(100,116,139,0.16)', fg: '#475569' };
    return { label: isAr ? 'مسودة' : 'Draft', bg: 'rgba(79,70,229,0.12)', fg: 'var(--ar-primary-ink)' };
  };

  // Recursive left tree renderer
  const renderTreeNodes = (parentId: string | null, depth: number) => {
    const children = folders
      .filter((f) => {
        const p = f.parentId && validFolderIds.has(f.parentId) ? f.parentId : null;
        return p === parentId;
      })
      .sort((a, b) => (a.order ?? 9999) - (b.order ?? 9999) || a.name.localeCompare(b.name));

    return children.map((folder) => {
      const hasChildren = folders.some((c) => c.parentId === folder.id);
      const isExpanded = expandedIds.has(folder.id);
      const isActive = location === folder.id;
      const isDrop = dropTargetKey === `tree:${folder.id}`;
      const count = counts.direct.get(folder.id) || 0;
      return (
        <div key={folder.id}>
          <div
            draggable
            onDragStart={(e) => {
              e.dataTransfer.setData('text/marka-folder-id', folder.id);
              e.dataTransfer.effectAllowed = 'move';
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setDropTargetKey(`tree:${folder.id}`);
            }}
            onDragLeave={() => setDropTargetKey((k) => (k === `tree:${folder.id}` ? null : k))}
            onDrop={(e) => void handleDropOnTarget(folder.id, e)}
            onContextMenu={(e) => openContext(e, { x: e.clientX, y: e.clientY, target: 'folder', folder })}
            className="flex items-center gap-1 rounded-md px-1.5 py-1 text-xs cursor-pointer transition-colors"
            style={{
              paddingInlineStart: `${6 + depth * 14}px`,
              backgroundColor: isDrop
                ? 'rgba(79,70,229,0.16)'
                : isActive
                ? 'var(--ar-surface-muted)'
                : 'transparent',
              outline: isDrop ? '1.5px dashed var(--ar-primary)' : 'none',
              color: 'var(--ar-text)',
              fontWeight: isActive ? 600 : 400,
            }}
            onClick={() => navigate(folder.id)}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setExpandedIds((prev) => {
                  const copy = new Set(prev);
                  if (copy.has(folder.id)) copy.delete(folder.id);
                  else copy.add(folder.id);
                  return copy;
                });
              }}
              className="w-4 h-4 flex items-center justify-center shrink-0 rounded hover:opacity-80 cursor-pointer"
              style={{ visibility: hasChildren ? 'visible' : 'hidden', color: 'var(--ar-text-muted)' }}
            >
              {isExpanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
            </button>
            {isActive ? (
              <FolderOpen className="w-4 h-4 shrink-0" style={{ color: folder.color || '#F59E0B' }} />
            ) : (
              <Folder className="w-4 h-4 shrink-0" style={{ color: folder.color || '#F59E0B' }} />
            )}
            <span className="truncate flex-1">{folder.name}</span>
            {count > 0 && (
              <span className="text-[10px] font-mono px-1 rounded" style={{ color: 'var(--ar-text-muted)' }}>
                {count}
              </span>
            )}
          </div>
          {hasChildren && isExpanded && renderTreeNodes(folder.id, depth + 1)}
        </div>
      );
    });
  };

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      className="flex-1 min-h-0 flex flex-col rounded-xl border overflow-hidden outline-none"
      style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
    >
      {/* Explorer Top Command Bar */}
      <div
        className="px-3 py-2 border-b flex flex-wrap items-center justify-between gap-2 shrink-0"
        style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)' }}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => startNewFolder()}
            className="px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer text-white"
            style={{ backgroundColor: '#D97706' }}
            title={isAr ? 'إنشاء مجلد جديد مباشرة هنا' : 'Create new folder directly here'}
          >
            <FolderPlus className="w-3.5 h-3.5" />
            {isAr ? 'مجلد جديد' : 'New Folder'}
          </button>
          <button
            type="button"
            onClick={() =>
              void onCreateWorkflow(
                location !== 'all' && location !== 'general' ? location : null
              )
            }
            className="px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer text-white"
            style={{ backgroundColor: 'var(--ar-primary)' }}
          >
            <Plus className="w-3.5 h-3.5" />
            {isAr ? 'Workflow جديد' : 'New Workflow'}
          </button>

          {selected && (
            <>
              <div className="w-px h-5 mx-1" style={{ backgroundColor: 'var(--ar-border)' }} />
              <button
                type="button"
                onClick={() => {
                  if (selected.kind === 'folder') {
                    const f = folderById.get(selected.id);
                    if (f) setRenaming({ kind: 'folder', id: f.id, value: f.name });
                  } else {
                    const w = workflows.find((x) => x.id === selected.id);
                    if (w) setRenaming({ kind: 'workflow', id: w.id, value: w.name });
                  }
                }}
                className="px-2 py-1.5 rounded-lg border text-xs inline-flex items-center gap-1 cursor-pointer"
                style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                title="F2"
              >
                <Pencil className="w-3 h-3" />
                {isAr ? 'إعادة تسمية' : 'Rename'}
              </button>
              {selected.kind === 'workflow' && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const w = workflows.find((x) => x.id === selected.id);
                      if (w) onRequestMoveWorkflow(w);
                    }}
                    className="px-2 py-1.5 rounded-lg border text-xs inline-flex items-center gap-1 cursor-pointer"
                    style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                  >
                    <FolderInput className="w-3 h-3" />
                    {isAr ? 'نقل' : 'Move'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void onDuplicateWorkflow(selected.id)}
                    className="p-1.5 rounded-lg border cursor-pointer"
                    style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                    title={isAr ? 'نسخ' : 'Duplicate'}
                  >
                    <Copy className="w-3.5 h-3.5" />
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  if (selected.kind === 'folder') {
                    const f = folderById.get(selected.id);
                    if (f) setDeletingFolder(f);
                  } else {
                    const w = workflows.find((x) => x.id === selected.id);
                    if (w) onRequestDeleteWorkflow(w);
                  }
                }}
                className="p-1.5 rounded-lg border cursor-pointer"
                style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-danger)' }}
                title={isAr ? 'حذف' : 'Delete'}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
            className="px-2 py-1.5 rounded-lg border text-xs"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
          >
            <option value="all">{isAr ? 'كل الحالات' : 'All Statuses'}</option>
            <option value="active">{isAr ? 'منشور' : 'Published'}</option>
            <option value="draft">{isAr ? 'مسودة' : 'Draft'}</option>
            <option value="paused">{isAr ? 'متوقف' : 'Paused'}</option>
            <option value="archived">{isAr ? 'مؤرشف' : 'Archived'}</option>
          </select>
          <div className="flex items-center rounded-lg border p-0.5" style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}>
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className="p-1 rounded cursor-pointer"
              style={viewMode === 'grid' ? { backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-primary-ink)' } : { color: 'var(--ar-text-muted)' }}
              title={isAr ? 'عرض أيقونات' : 'Grid view'}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className="p-1 rounded cursor-pointer"
              style={viewMode === 'list' ? { backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-primary-ink)' } : { color: 'var(--ar-text-muted)' }}
              title={isAr ? 'عرض قائمة' : 'Details view'}
            >
              <List className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Windows-style Navigation + Address Bar + Search */}
      <div
        className="px-3 py-1.5 border-b flex flex-wrap items-center gap-2 shrink-0"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border-subtle)' }}
      >
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            disabled={historyIdx <= 0}
            onClick={goBack}
            className="p-1 rounded hover:opacity-80 disabled:opacity-30 cursor-pointer"
            style={{ color: 'var(--ar-text)' }}
            title={isAr ? 'رجوع' : 'Back'}
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={historyIdx >= history.length - 1}
            onClick={goForward}
            className="p-1 rounded hover:opacity-80 disabled:opacity-30 cursor-pointer"
            style={{ color: 'var(--ar-text)' }}
            title={isAr ? 'للأمام' : 'Forward'}
          >
            <ArrowRight className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={location === 'all'}
            onClick={goUp}
            className="p-1 rounded hover:opacity-80 disabled:opacity-30 cursor-pointer"
            style={{ color: 'var(--ar-text)' }}
            title={isAr ? 'المستوى الأعلى' : 'Up one level'}
          >
            <ArrowUp className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={async () => {
              setRefreshing(true);
              try {
                await onRefresh();
              } finally {
                setRefreshing(false);
              }
            }}
            className="p-1 rounded hover:opacity-80 cursor-pointer"
            style={{ color: 'var(--ar-text-muted)' }}
            title={isAr ? 'تحديث' : 'Refresh'}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {/* Address Bar / Drop-enabled Breadcrumbs */}
        <div
          className="flex-1 min-w-[200px] px-2.5 py-1 rounded-md border flex items-center gap-1 overflow-x-auto text-xs"
          style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)' }}
        >
          <Home className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ar-text-muted)' }} />
          {breadcrumbs.map((bc, idx) => {
            const targetFolderId = bc.loc === 'all' || bc.loc === 'general' ? null : bc.loc;
            const isDrop = dropTargetKey === `bc:${bc.loc}`;
            return (
              <div key={bc.loc} className="flex items-center gap-1 shrink-0">
                {idx > 0 && <ChevronRight className="w-3 h-3" style={{ color: 'var(--ar-text-muted)' }} />}
                <button
                  type="button"
                  onClick={() => navigate(bc.loc)}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDropTargetKey(`bc:${bc.loc}`);
                  }}
                  onDragLeave={() => setDropTargetKey((k) => (k === `bc:${bc.loc}` ? null : k))}
                  onDrop={(e) => void handleDropOnTarget(targetFolderId, e)}
                  className="px-1.5 py-0.5 rounded hover:underline cursor-pointer"
                  style={{
                    color: idx === breadcrumbs.length - 1 ? 'var(--ar-text)' : 'var(--ar-text-secondary)',
                    fontWeight: idx === breadcrumbs.length - 1 ? 600 : 400,
                    backgroundColor: isDrop ? 'rgba(79,70,229,0.16)' : 'transparent',
                    outline: isDrop ? '1px dashed var(--ar-primary)' : 'none',
                  }}
                >
                  {bc.label}
                </button>
              </div>
            );
          })}
        </div>

        {/* Search */}
        <div className="relative w-52 shrink-0">
          <Search className="w-3.5 h-3.5 absolute start-2.5 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: 'var(--ar-text-muted)' }} />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={isAr ? 'بحث...' : 'Search...'}
            className="w-full ps-8 pe-2.5 py-1 rounded-md border text-xs"
            style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
          />
        </div>
      </div>

      {actionError && (
        <div
          className="px-3 py-1.5 border-b flex items-center justify-between gap-2 text-xs shrink-0"
          style={{ backgroundColor: 'rgba(239,68,68,0.08)', borderColor: 'rgba(239,68,68,0.28)', color: 'var(--ar-danger)' }}
        >
          <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
            {actionError}
          </span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="text-[11px] font-medium underline shrink-0 cursor-pointer"
          >
            {isAr ? 'إغلاق' : 'Dismiss'}
          </button>
        </div>
      )}

      {/* Body: Quick Access Tree + Main File Explorer Pane */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left Navigation Tree */}
        <nav
          className="hidden md:flex w-[220px] shrink-0 flex-col border-e p-2 gap-0.5 overflow-y-auto"
          style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border-subtle)' }}
        >
          <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr ? 'وصول سريع' : 'Quick Access'}
          </div>
          <button
            type="button"
            onClick={() => navigate('all')}
            onDragOver={(e) => {
              e.preventDefault();
              setDropTargetKey('tree:all');
            }}
            onDragLeave={() => setDropTargetKey((k) => (k === 'tree:all' ? null : k))}
            onDrop={(e) => void handleDropOnTarget(null, e)}
            className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-xs cursor-pointer"
            style={{
              backgroundColor:
                dropTargetKey === 'tree:all'
                  ? 'rgba(79,70,229,0.16)'
                  : location === 'all'
                  ? 'var(--ar-surface-muted)'
                  : 'transparent',
              outline: dropTargetKey === 'tree:all' ? '1.5px dashed var(--ar-primary)' : 'none',
              color: 'var(--ar-text)',
              fontWeight: location === 'all' ? 600 : 400,
            }}
          >
            <Home className="w-4 h-4 shrink-0" style={{ color: 'var(--ar-primary-ink)' }} />
            <span className="truncate flex-1 text-start">{isAr ? 'كل الـ Workflows' : 'All Workflows'}</span>
            <span className="text-[10px] font-mono" style={{ color: 'var(--ar-text-muted)' }}>{counts.total}</span>
          </button>

          <button
            type="button"
            onClick={() => navigate('general')}
            onDragOver={(e) => {
              e.preventDefault();
              setDropTargetKey('tree:general');
            }}
            onDragLeave={() => setDropTargetKey((k) => (k === 'tree:general' ? null : k))}
            onDrop={(e) => void handleDropOnTarget(null, e)}
            className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-xs cursor-pointer"
            style={{
              backgroundColor:
                dropTargetKey === 'tree:general'
                  ? 'rgba(79,70,229,0.16)'
                  : location === 'general'
                  ? 'var(--ar-surface-muted)'
                  : 'transparent',
              outline: dropTargetKey === 'tree:general' ? '1.5px dashed var(--ar-primary)' : 'none',
              color: 'var(--ar-text)',
              fontWeight: location === 'general' ? 600 : 400,
            }}
          >
            <Folder className="w-4 h-4 shrink-0" style={{ color: 'var(--ar-text-muted)' }} />
            <span className="truncate flex-1 text-start">{isAr ? 'عام (غير مصنف)' : 'General'}</span>
            <span className="text-[10px] font-mono" style={{ color: 'var(--ar-text-muted)' }}>{counts.general}</span>
          </button>

          <div className="my-1.5 h-px" style={{ backgroundColor: 'var(--ar-border-subtle)' }} />
          <div className="px-2 py-1 flex items-center justify-between">
            <span className="text-[10px] font-semibold uppercase tracking-wide" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'المجلدات' : 'Folders'}
            </span>
            <button
              type="button"
              onClick={() => startNewFolder(null)}
              className="p-0.5 rounded hover:opacity-80 cursor-pointer"
              style={{ color: 'var(--ar-text-muted)' }}
              title={isAr ? 'مجلد رئيسي جديد' : 'New root folder'}
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
          {folders.length === 0 ? (
            <div className="px-2 py-2 text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'لا توجد مجلدات بعد' : 'No folders yet'}
            </div>
          ) : (
            renderTreeNodes(null, 0)
          )}
        </nav>

        {/* Main Explorer Canvas */}
        <div
          className="flex-1 min-w-0 overflow-y-auto p-4"
          onClick={() => {
            setSelected(null);
            setContextMenu(null);
          }}
          onContextMenu={(e) => openContext(e, { x: e.clientX, y: e.clientY, target: 'empty' })}
        >
          {/* Hint strip when empty folder */}
          {creatingFolderName === null &&
            visibleFolders.length === 0 &&
            !showGeneralTile &&
            rootWorkflows.length === 0 && (
              <div className="h-full min-h-[260px] flex flex-col items-center justify-center gap-3 text-center">
                <FolderOpen className="w-14 h-14 opacity-40" style={{ color: '#F59E0B' }} />
                <div className="space-y-1">
                  <div className="text-sm font-medium" style={{ color: 'var(--ar-text)' }}>
                    {q
                      ? isAr ? 'لا توجد نتائج مطابقة للبحث' : 'No matching items'
                      : isAr ? 'هذا المجلد فارغ' : 'This folder is empty'}
                  </div>
                  <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr
                      ? 'اضغط كليك يمين أو استخدم الأزرار بالأعلى لإنشاء مجلد أو Workflow، أو اسحب العناصر إلى هنا.'
                      : 'Right-click or use the buttons above to create a folder or workflow, or drag items here.'}
                  </div>
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => startNewFolder()}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer text-white"
                    style={{ backgroundColor: '#D97706' }}
                  >
                    <FolderPlus className="w-3.5 h-3.5" />
                    {isAr ? 'مجلد جديد' : 'New Folder'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void onCreateWorkflow(location !== 'all' && location !== 'general' ? location : null)
                    }
                    className="px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer text-white"
                    style={{ backgroundColor: 'var(--ar-primary)' }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    {isAr ? 'Workflow جديد' : 'New Workflow'}
                  </button>
                </div>
              </div>
            )}

          {/* GRID VIEW (Windows Explorer Large Icons) */}
          {viewMode === 'grid' &&
            (creatingFolderName !== null || visibleFolders.length > 0 || showGeneralTile || rootWorkflows.length > 0) && (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3">
                {/* Inline New Folder Creator Tile */}
                {creatingFolderName !== null && (
                  <div
                    className="rounded-xl border p-3 flex flex-col items-center gap-2"
                    style={{ backgroundColor: 'rgba(245,158,11,0.08)', borderColor: '#D97706' }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Folder className="w-12 h-12" style={{ color: '#F59E0B', fill: 'rgba(245,158,11,0.2)' }} />
                    <input
                      ref={createInputRef}
                      type="text"
                      value={creatingFolderName}
                      onChange={(e) => setCreatingFolderName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void commitNewFolder();
                        } else if (e.key === 'Escape') {
                          setCreatingFolderName(null);
                        }
                      }}
                      onBlur={() => void commitNewFolder()}
                      disabled={creatingBusy}
                      className="w-full px-2 py-1 rounded border text-xs text-center"
                      style={{ backgroundColor: 'var(--ar-surface)', borderColor: '#D97706', color: 'var(--ar-text)' }}
                      dir="auto"
                    />
                    <span className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                      {isAr ? 'Enter للحفظ' : 'Enter to save'}
                    </span>
                  </div>
                )}

                {/* Virtual General Folder Tile (when browsing All Workflows with folders) */}
                {showGeneralTile && (
                  <div
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelected({ kind: 'folder', id: '__general__' });
                    }}
                    onDoubleClick={() => navigate('general')}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDropTargetKey('tile:general');
                    }}
                    onDragLeave={() => setDropTargetKey((k) => (k === 'tile:general' ? null : k))}
                    onDrop={(e) => void handleDropOnTarget(null, e)}
                    className="rounded-xl border p-3 flex flex-col items-center gap-2 cursor-pointer select-none transition-all hover:shadow-sm"
                    style={{
                      backgroundColor:
                        dropTargetKey === 'tile:general'
                          ? 'rgba(79,70,229,0.12)'
                          : selected?.id === '__general__'
                          ? 'var(--ar-surface-muted)'
                          : 'transparent',
                      borderColor:
                        dropTargetKey === 'tile:general'
                          ? 'var(--ar-primary)'
                          : selected?.id === '__general__'
                          ? 'var(--ar-primary)'
                          : 'transparent',
                    }}
                  >
                    <Folder className="w-12 h-12" style={{ color: '#64748B', fill: 'rgba(100,116,139,0.18)' }} />
                    <div className="text-xs font-medium text-center truncate w-full" style={{ color: 'var(--ar-text)' }}>
                      {isAr ? 'عام (غير مصنف)' : 'General'}
                    </div>
                    <div className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                      {isAr ? `${counts.general} عنصر` : `${counts.general} item(s)`}
                    </div>
                  </div>
                )}

                {/* Folder Tiles */}
                {visibleFolders.map((folder) => {
                  const isSel = selected?.kind === 'folder' && selected.id === folder.id;
                  const isDrop = dropTargetKey === `tile:${folder.id}`;
                  const isRenaming = renaming?.kind === 'folder' && renaming.id === folder.id;
                  const itemCount = (counts.direct.get(folder.id) || 0) + (counts.subfoldersDirect.get(folder.id) || 0);
                  const folderColor = folder.color || '#F59E0B';
                  return (
                    <div
                      key={folder.id}
                      draggable={!isRenaming}
                      onDragStart={(e) => {
                        e.dataTransfer.setData('text/marka-folder-id', folder.id);
                        e.dataTransfer.effectAllowed = 'move';
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDropTargetKey(`tile:${folder.id}`);
                      }}
                      onDragLeave={() => setDropTargetKey((k) => (k === `tile:${folder.id}` ? null : k))}
                      onDrop={(e) => void handleDropOnTarget(folder.id, e)}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelected({ kind: 'folder', id: folder.id });
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        if (!isRenaming) navigate(folder.id);
                      }}
                      onContextMenu={(e) => openContext(e, { x: e.clientX, y: e.clientY, target: 'folder', folder })}
                      className="group relative rounded-xl border p-3 flex flex-col items-center gap-2 cursor-pointer select-none transition-all hover:shadow-sm"
                      style={{
                        backgroundColor: isDrop
                          ? 'rgba(79,70,229,0.12)'
                          : isSel
                          ? 'var(--ar-surface-muted)'
                          : 'transparent',
                        borderColor: isDrop || isSel ? 'var(--ar-primary)' : 'transparent',
                        outline: isDrop ? '1.5px dashed var(--ar-primary)' : 'none',
                      }}
                      title={folder.description || folder.name}
                    >
                      <button
                        type="button"
                        onClick={(e) => openContext(e, { x: e.clientX, y: e.clientY, target: 'folder', folder })}
                        className="absolute top-1.5 end-1.5 p-1 rounded opacity-0 group-hover:opacity-100 hover:bg-black/5 cursor-pointer"
                        style={{ color: 'var(--ar-text-muted)' }}
                      >
                        <MoreVertical className="w-3.5 h-3.5" />
                      </button>
                      <Folder className="w-12 h-12" style={{ color: folderColor, fill: `${folderColor}33` }} />
                      {isRenaming ? (
                        <input
                          ref={renameInputRef}
                          type="text"
                          value={renaming.value}
                          onChange={(e) => setRenaming({ ...renaming, value: e.target.value })}
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void commitRename();
                            } else if (e.key === 'Escape') {
                              setRenaming(null);
                            }
                          }}
                          onBlur={() => void commitRename()}
                          disabled={renameBusy}
                          className="w-full px-1.5 py-0.5 rounded border text-xs text-center"
                          style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-primary)', color: 'var(--ar-text)' }}
                          dir="auto"
                        />
                      ) : (
                        <div className="text-xs font-medium text-center truncate w-full" style={{ color: 'var(--ar-text)' }}>
                          {folder.name}
                        </div>
                      )}
                      <div className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                        {isAr ? `${itemCount} عنصر` : `${itemCount} item(s)`}
                      </div>
                    </div>
                  );
                })}

                {/* Workflow Tiles */}
                {rootWorkflows.map((wf) => {
                  const isSel = selected?.kind === 'workflow' && selected.id === wf.id;
                  const isRenaming = renaming?.kind === 'workflow' && renaming.id === wf.id;
                  const badge = statusBadge(wf.status);
                  return (
                    <div
                      key={wf.id}
                      draggable={!isRenaming}
                      onDragStart={(e) => {
                        e.dataTransfer.setData('text/marka-workflow-id', wf.id);
                        e.dataTransfer.effectAllowed = 'move';
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelected({ kind: 'workflow', id: wf.id });
                      }}
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        if (!isRenaming) onOpenWorkflow(wf.id);
                      }}
                      onContextMenu={(e) => openContext(e, { x: e.clientX, y: e.clientY, target: 'workflow', workflow: wf })}
                      className="group relative rounded-xl border p-3 flex flex-col items-center gap-2 cursor-pointer select-none transition-all hover:shadow-sm"
                      style={{
                        backgroundColor: isSel ? 'var(--ar-surface-muted)' : 'var(--ar-bg)',
                        borderColor: isSel ? 'var(--ar-primary)' : 'var(--ar-border-subtle)',
                      }}
                    >
                      <button
                        type="button"
                        onClick={(e) => openContext(e, { x: e.clientX, y: e.clientY, target: 'workflow', workflow: wf })}
                        className="absolute top-1.5 end-1.5 p-1 rounded opacity-0 group-hover:opacity-100 hover:bg-black/5 cursor-pointer"
                        style={{ color: 'var(--ar-text-muted)' }}
                      >
                        <MoreVertical className="w-3.5 h-3.5" />
                      </button>
                      <div
                        className="w-12 h-12 rounded-xl flex items-center justify-center"
                        style={{ backgroundColor: 'rgba(79,70,229,0.1)', color: 'var(--ar-primary-ink)' }}
                      >
                        <WorkflowIcon className="w-6 h-6" />
                      </div>
                      {isRenaming ? (
                        <input
                          ref={renameInputRef}
                          type="text"
                          value={renaming.value}
                          onChange={(e) => setRenaming({ ...renaming, value: e.target.value })}
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              void commitRename();
                            } else if (e.key === 'Escape') {
                              setRenaming(null);
                            }
                          }}
                          onBlur={() => void commitRename()}
                          disabled={renameBusy}
                          className="w-full px-1.5 py-0.5 rounded border text-xs text-center"
                          style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-primary)', color: 'var(--ar-text)' }}
                          dir="auto"
                        />
                      ) : (
                        <div className="text-xs font-medium text-center truncate w-full" style={{ color: 'var(--ar-text)' }}>
                          {wf.name}
                        </div>
                      )}
                      <div className="flex items-center gap-1">
                        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded" style={{ backgroundColor: badge.bg, color: badge.fg }}>
                          {badge.label}
                        </span>
                        <span className="text-[10px] font-mono" style={{ color: 'var(--ar-text-muted)' }}>
                          v{wf.version}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

          {/* LIST / DETAILS VIEW (Windows Explorer Details) */}
          {viewMode === 'list' &&
            (creatingFolderName !== null || visibleFolders.length > 0 || showGeneralTile || rootWorkflows.length > 0) && (
              <div className="w-full overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b text-start" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}>
                      <th className="py-2 px-3 text-start font-medium">{isAr ? 'الاسم' : 'Name'}</th>
                      <th className="py-2 px-3 text-start font-medium">{isAr ? 'النوع' : 'Type'}</th>
                      <th className="py-2 px-3 text-start font-medium">{isAr ? 'الحالة' : 'Status'}</th>
                      <th className="py-2 px-3 text-start font-medium">{isAr ? 'الإصدار' : 'Version'}</th>
                      <th className="py-2 px-3 text-start font-medium">{isAr ? 'التحديث' : 'Modified'}</th>
                      <th className="py-2 px-3 text-end font-medium w-10" />
                    </tr>
                  </thead>
                  <tbody>
                    {creatingFolderName !== null && (
                      <tr className="border-b" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'rgba(245,158,11,0.08)' }} onClick={(e) => e.stopPropagation()}>
                        <td className="py-2 px-3" colSpan={6}>
                          <div className="flex items-center gap-2">
                            <Folder className="w-4 h-4 shrink-0" style={{ color: '#F59E0B', fill: 'rgba(245,158,11,0.2)' }} />
                            <input
                              ref={createInputRef}
                              type="text"
                              value={creatingFolderName}
                              onChange={(e) => setCreatingFolderName(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void commitNewFolder();
                                } else if (e.key === 'Escape') {
                                  setCreatingFolderName(null);
                                }
                              }}
                              onBlur={() => void commitNewFolder()}
                              disabled={creatingBusy}
                              className="px-2 py-0.5 rounded border text-xs w-64"
                              style={{ backgroundColor: 'var(--ar-surface)', borderColor: '#D97706', color: 'var(--ar-text)' }}
                              dir="auto"
                            />
                            <span className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                              {isAr ? 'Enter للحفظ · Esc للإلغاء' : 'Enter to save · Esc to cancel'}
                            </span>
                          </div>
                        </td>
                      </tr>
                    )}

                    {showGeneralTile && (
                      <tr
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelected({ kind: 'folder', id: '__general__' });
                        }}
                        onDoubleClick={() => navigate('general')}
                        onDragOver={(e) => {
                          e.preventDefault();
                          setDropTargetKey('row:general');
                        }}
                        onDragLeave={() => setDropTargetKey((k) => (k === 'row:general' ? null : k))}
                        onDrop={(e) => void handleDropOnTarget(null, e)}
                        className="border-b cursor-pointer"
                        style={{
                          borderColor: 'var(--ar-border-subtle)',
                          backgroundColor: dropTargetKey === 'row:general' ? 'rgba(79,70,229,0.12)' : 'transparent',
                        }}
                      >
                        <td className="py-2 px-3 flex items-center gap-2 font-medium" style={{ color: 'var(--ar-text)' }}>
                          <Folder className="w-4 h-4" style={{ color: '#64748B', fill: 'rgba(100,116,139,0.18)' }} />
                          {isAr ? 'عام (غير مصنف)' : 'General'}
                        </td>
                        <td className="py-2 px-3" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'مجلد افتراضي' : 'Default folder'}</td>
                        <td className="py-2 px-3" style={{ color: 'var(--ar-text-muted)' }}>{counts.general}</td>
                        <td className="py-2 px-3">—</td>
                        <td className="py-2 px-3">—</td>
                        <td className="py-2 px-3" />
                      </tr>
                    )}

                    {visibleFolders.map((folder) => {
                      const isSel = selected?.kind === 'folder' && selected.id === folder.id;
                      const isDrop = dropTargetKey === `row:${folder.id}`;
                      const isRenaming = renaming?.kind === 'folder' && renaming.id === folder.id;
                      const itemCount = (counts.direct.get(folder.id) || 0) + (counts.subfoldersDirect.get(folder.id) || 0);
                      const color = folder.color || '#F59E0B';
                      return (
                        <tr
                          key={folder.id}
                          draggable={!isRenaming}
                          onDragStart={(e) => {
                            e.dataTransfer.setData('text/marka-folder-id', folder.id);
                            e.dataTransfer.effectAllowed = 'move';
                          }}
                          onDragOver={(e) => {
                            e.preventDefault();
                            setDropTargetKey(`row:${folder.id}`);
                          }}
                          onDragLeave={() => setDropTargetKey((k) => (k === `row:${folder.id}` ? null : k))}
                          onDrop={(e) => void handleDropOnTarget(folder.id, e)}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelected({ kind: 'folder', id: folder.id });
                          }}
                          onDoubleClick={() => {
                            if (!isRenaming) navigate(folder.id);
                          }}
                          onContextMenu={(e) => openContext(e, { x: e.clientX, y: e.clientY, target: 'folder', folder })}
                          className="border-b cursor-pointer"
                          style={{
                            borderColor: 'var(--ar-border-subtle)',
                            backgroundColor: isDrop
                              ? 'rgba(79,70,229,0.12)'
                              : isSel
                              ? 'var(--ar-surface-muted)'
                              : 'transparent',
                          }}
                        >
                          <td className="py-2 px-3">
                            <div className="flex items-center gap-2 font-medium" style={{ color: 'var(--ar-text)' }}>
                              <Folder className="w-4 h-4 shrink-0" style={{ color, fill: `${color}33` }} />
                              {isRenaming ? (
                                <input
                                  ref={renameInputRef}
                                  type="text"
                                  value={renaming.value}
                                  onChange={(e) => setRenaming({ ...renaming, value: e.target.value })}
                                  onClick={(e) => e.stopPropagation()}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      void commitRename();
                                    } else if (e.key === 'Escape') {
                                      setRenaming(null);
                                    }
                                  }}
                                  onBlur={() => void commitRename()}
                                  className="px-1.5 py-0.5 rounded border text-xs"
                                  style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-primary)', color: 'var(--ar-text)' }}
                                  dir="auto"
                                />
                              ) : (
                                <span className="truncate">{folder.name}</span>
                              )}
                            </div>
                          </td>
                          <td className="py-2 px-3" style={{ color: 'var(--ar-text-muted)' }}>
                            {isAr ? 'مجلد' : 'Folder'} ({itemCount})
                          </td>
                          <td className="py-2 px-3">—</td>
                          <td className="py-2 px-3">—</td>
                          <td className="py-2 px-3" style={{ color: 'var(--ar-text-muted)' }}>
                            {formatRelativeTime(folder.updatedAt)}
                          </td>
                          <td className="py-2 px-3 text-end">
                            <button
                              type="button"
                              onClick={(e) => openContext(e, { x: e.clientX, y: e.clientY, target: 'folder', folder })}
                              className="p-1 rounded hover:bg-black/5 cursor-pointer"
                              style={{ color: 'var(--ar-text-muted)' }}
                            >
                              <MoreVertical className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}

                    {rootWorkflows.map((wf) => {
                      const isSel = selected?.kind === 'workflow' && selected.id === wf.id;
                      const isRenaming = renaming?.kind === 'workflow' && renaming.id === wf.id;
                      const badge = statusBadge(wf.status);
                      return (
                        <tr
                          key={wf.id}
                          draggable={!isRenaming}
                          onDragStart={(e) => {
                            e.dataTransfer.setData('text/marka-workflow-id', wf.id);
                            e.dataTransfer.effectAllowed = 'move';
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelected({ kind: 'workflow', id: wf.id });
                          }}
                          onDoubleClick={() => {
                            if (!isRenaming) onOpenWorkflow(wf.id);
                          }}
                          onContextMenu={(e) => openContext(e, { x: e.clientX, y: e.clientY, target: 'workflow', workflow: wf })}
                          className="border-b cursor-pointer"
                          style={{
                            borderColor: 'var(--ar-border-subtle)',
                            backgroundColor: isSel ? 'var(--ar-surface-muted)' : 'transparent',
                          }}
                        >
                          <td className="py-2 px-3">
                            <div className="flex items-center gap-2 font-medium" style={{ color: 'var(--ar-text)' }}>
                              <FileCode2 className="w-4 h-4 shrink-0" style={{ color: 'var(--ar-primary-ink)' }} />
                              {isRenaming ? (
                                <input
                                  ref={renameInputRef}
                                  type="text"
                                  value={renaming.value}
                                  onChange={(e) => setRenaming({ ...renaming, value: e.target.value })}
                                  onClick={(e) => e.stopPropagation()}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      void commitRename();
                                    } else if (e.key === 'Escape') {
                                      setRenaming(null);
                                    }
                                  }}
                                  onBlur={() => void commitRename()}
                                  className="px-1.5 py-0.5 rounded border text-xs"
                                  style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-primary)', color: 'var(--ar-text)' }}
                                  dir="auto"
                                />
                              ) : (
                                <span className="truncate">{wf.name}</span>
                              )}
                            </div>
                          </td>
                          <td className="py-2 px-3" style={{ color: 'var(--ar-text-muted)' }}>Workflow</td>
                          <td className="py-2 px-3">
                            <span className="text-[10px] font-medium px-1.5 py-0.5 rounded" style={{ backgroundColor: badge.bg, color: badge.fg }}>
                              {badge.label}
                            </span>
                          </td>
                          <td className="py-2 px-3 font-mono" style={{ color: 'var(--ar-text-muted)' }}>v{wf.version}</td>
                          <td className="py-2 px-3" style={{ color: 'var(--ar-text-muted)' }}>
                            {formatRelativeTime(wf.updatedAt || wf.createdAt)}
                          </td>
                          <td className="py-2 px-3 text-end">
                            <button
                              type="button"
                              onClick={(e) => openContext(e, { x: e.clientX, y: e.clientY, target: 'workflow', workflow: wf })}
                              className="p-1 rounded hover:bg-black/5 cursor-pointer"
                              style={{ color: 'var(--ar-text-muted)' }}
                            >
                              <MoreVertical className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
        </div>
      </div>

      {/* Bottom Status Bar (like Windows Explorer) */}
      <div
        className="px-3 py-1 border-t flex items-center justify-between text-[11px] shrink-0"
        style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
      >
        <span>
          {isAr
            ? `${visibleFolders.length} مجلد · ${rootWorkflows.length + (showGeneralTile ? counts.general : 0)} workflow`
            : `${visibleFolders.length} folder(s) · ${rootWorkflows.length + (showGeneralTile ? counts.general : 0)} workflow(s)`}
        </span>
        <span className="hidden sm:inline">
          {isAr
            ? 'دبل كليك للفتح · كليك يمين للخيارات · اسحب وأفلت للنقل · F2 لإعادة التسمية'
            : 'Double-click to open · Right-click for options · Drag & drop to move · F2 to rename'}
        </span>
      </div>

      {/* Right-click Context Menu */}
      {contextMenu && (
        <div
          className="fixed z-50 w-52 rounded-lg border shadow-lg py-1 text-xs"
          style={{
            left: contextMenu.x,
            top: contextMenu.y,
            backgroundColor: 'var(--ar-surface)',
            borderColor: 'var(--ar-border)',
            color: 'var(--ar-text)',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {contextMenu.target === 'empty' && (
            <>
              <button type="button" onClick={() => startNewFolder()} className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-black/5 cursor-pointer text-start">
                <FolderPlus className="w-3.5 h-3.5" style={{ color: '#D97706' }} />
                {isAr ? 'مجلد جديد' : 'New Folder'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setContextMenu(null);
                  void onCreateWorkflow(location !== 'all' && location !== 'general' ? location : null);
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-black/5 cursor-pointer text-start"
              >
                <Plus className="w-3.5 h-3.5" style={{ color: 'var(--ar-primary-ink)' }} />
                {isAr ? 'Workflow جديد' : 'New Workflow'}
              </button>
              <div className="my-1 h-px" style={{ backgroundColor: 'var(--ar-border-subtle)' }} />
              <button
                type="button"
                onClick={async () => {
                  setContextMenu(null);
                  await onRefresh();
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-black/5 cursor-pointer text-start"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                {isAr ? 'تحديث' : 'Refresh'}
              </button>
            </>
          )}

          {contextMenu.target === 'folder' && (
            <>
              <button
                type="button"
                onClick={() => {
                  navigate(contextMenu.folder.id);
                  setContextMenu(null);
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-black/5 cursor-pointer text-start font-medium"
              >
                <FolderOpen className="w-3.5 h-3.5" style={{ color: contextMenu.folder.color || '#F59E0B' }} />
                {isAr ? 'فتح المجلد' : 'Open'}
              </button>
              <button
                type="button"
                onClick={() => startNewFolder(contextMenu.folder.id)}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-black/5 cursor-pointer text-start"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                {isAr ? 'مجلد فرعي جديد' : 'New Subfolder'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setRenaming({ kind: 'folder', id: contextMenu.folder.id, value: contextMenu.folder.name });
                  setContextMenu(null);
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-black/5 cursor-pointer text-start"
              >
                <Pencil className="w-3.5 h-3.5" />
                {isAr ? 'إعادة تسمية (F2)' : 'Rename (F2)'}
              </button>
              <div className="px-3 py-1.5 space-y-1">
                <div className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'تغيير اللون' : 'Folder Color'}
                </div>
                <div className="flex items-center gap-1.5">
                  {FOLDER_COLORS.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      onClick={async () => {
                        await onUpdateFolder(contextMenu.folder.id, { color: hex });
                        setContextMenu(null);
                      }}
                      className="w-4 h-4 rounded-full cursor-pointer"
                      style={{
                        backgroundColor: hex,
                        outline: contextMenu.folder.color === hex ? '2px solid var(--ar-text)' : 'none',
                        outlineOffset: '1px',
                      }}
                    />
                  ))}
                </div>
              </div>
              <div className="my-1 h-px" style={{ backgroundColor: 'var(--ar-border-subtle)' }} />
              <button
                type="button"
                onClick={() => {
                  setDeletingFolder(contextMenu.folder);
                  setContextMenu(null);
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-black/5 cursor-pointer text-start"
                style={{ color: 'var(--ar-danger)' }}
              >
                <Trash2 className="w-3.5 h-3.5" />
                {isAr ? 'حذف المجلد' : 'Delete Folder'}
              </button>
            </>
          )}

          {contextMenu.target === 'workflow' && (
            <>
              <button
                type="button"
                onClick={() => {
                  onOpenWorkflow(contextMenu.workflow.id);
                  setContextMenu(null);
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-black/5 cursor-pointer text-start font-medium"
              >
                <WorkflowIcon className="w-3.5 h-3.5" style={{ color: 'var(--ar-primary-ink)' }} />
                {isAr ? 'فتح في المحرر' : 'Open in Builder'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setRenaming({ kind: 'workflow', id: contextMenu.workflow.id, value: contextMenu.workflow.name });
                  setContextMenu(null);
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-black/5 cursor-pointer text-start"
              >
                <Pencil className="w-3.5 h-3.5" />
                {isAr ? 'إعادة تسمية (F2)' : 'Rename (F2)'}
              </button>
              <button
                type="button"
                onClick={() => {
                  onRequestMoveWorkflow(contextMenu.workflow);
                  setContextMenu(null);
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-black/5 cursor-pointer text-start"
              >
                <FolderInput className="w-3.5 h-3.5" />
                {isAr ? 'نقل إلى مجلد...' : 'Move to Folder...'}
              </button>
              <button
                type="button"
                onClick={() => {
                  void onDuplicateWorkflow(contextMenu.workflow.id);
                  setContextMenu(null);
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-black/5 cursor-pointer text-start"
              >
                <Copy className="w-3.5 h-3.5" />
                {isAr ? 'نسخ' : 'Duplicate'}
              </button>
              {contextMenu.workflow.status === 'archived' ? (
                <button
                  type="button"
                  onClick={() => {
                    void onRestoreWorkflow(contextMenu.workflow.id);
                    setContextMenu(null);
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-black/5 cursor-pointer text-start"
                  style={{ color: 'var(--ar-success)' }}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  {isAr ? 'استعادة (متوقف)' : 'Restore (paused)'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    void onArchiveWorkflow(contextMenu.workflow.id);
                    setContextMenu(null);
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-black/5 cursor-pointer text-start"
                >
                  <Archive className="w-3.5 h-3.5" />
                  {isAr ? 'أرشفة' : 'Archive'}
                </button>
              )}
              <div className="my-1 h-px" style={{ backgroundColor: 'var(--ar-border-subtle)' }} />
              <button
                type="button"
                onClick={() => {
                  onRequestDeleteWorkflow(contextMenu.workflow);
                  setContextMenu(null);
                }}
                className="w-full px-3 py-1.5 flex items-center gap-2 hover:bg-black/5 cursor-pointer text-start"
                style={{ color: 'var(--ar-danger)' }}
              >
                <Trash2 className="w-3.5 h-3.5" />
                {isAr ? 'حذف (Del)' : 'Delete (Del)'}
              </button>
            </>
          )}
        </div>
      )}

      {/* Delete Folder Confirmation Modal */}
      {deletingFolder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div
            className="w-full max-w-md rounded-xl border p-5 space-y-3"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" style={{ color: 'var(--ar-danger)' }} />
              <h3 className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? `حذف المجلد "${deletingFolder.name}"` : `Delete folder "${deletingFolder.name}"`}
              </h3>
            </div>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
              {isAr
                ? 'لن يتم حذف أي Workflow. ستنتقل جميع الـ Workflows بداخله تلقائيًا إلى عام (General).'
                : 'No workflows will be deleted. All workflows inside will automatically move to General.'}
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeletingFolder(null)}
                className="px-3 py-1.5 rounded-lg border text-xs cursor-pointer"
                style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
              >
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="button"
                disabled={deletingFolderBusy}
                onClick={async () => {
                  setDeletingFolderBusy(true);
                  try {
                    await onDeleteFolder(deletingFolder.id);
                    if (location === deletingFolder.id) navigate('general');
                    setDeletingFolder(null);
                  } finally {
                    setDeletingFolderBusy(false);
                  }
                }}
                className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                style={{ backgroundColor: 'var(--ar-danger)' }}
              >
                {deletingFolderBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {isAr ? 'حذف المجلد' : 'Delete Folder'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
