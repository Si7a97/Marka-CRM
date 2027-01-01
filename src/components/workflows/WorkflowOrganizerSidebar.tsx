import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ChevronRight,
  Copy,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  GripVertical,
  Layers,
  Loader2,
  Pencil,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { Workflow, WorkflowDependencies, WorkflowFolder } from '../../types.ts';
import type { Lang } from '../../lib/i18n.ts';
import { api } from '../../lib/api.ts';

export type FolderSelection = 'all' | 'general' | string;

const FOLDER_COLORS = [
  '#4F46E5',
  '#0EA5E9',
  '#10B981',
  '#F59E0B',
  '#EF4444',
  '#8B5CF6',
  '#EC4899',
  '#64748B',
];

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

function buildIndentedFolders(folders: WorkflowFolder[]): Array<{ folder: WorkflowFolder; depth: number }> {
  const byParent = new Map<string | null, WorkflowFolder[]>();
  const validIds = new Set(folders.map((f) => f.id));
  for (const f of folders) {
    const parentKey = f.parentId && validIds.has(f.parentId) ? f.parentId : null;
    const arr = byParent.get(parentKey) || [];
    arr.push(f);
    byParent.set(parentKey, arr);
  }
  for (const arr of byParent.values()) {
    arr.sort((a, b) => (a.order ?? 9999) - (b.order ?? 9999) || a.name.localeCompare(b.name));
  }
  const out: Array<{ folder: WorkflowFolder; depth: number }> = [];
  const visited = new Set<string>();
  const visit = (parentId: string | null, depth: number) => {
    for (const f of byParent.get(parentId) || []) {
      if (visited.has(f.id)) continue;
      visited.add(f.id);
      out.push({ folder: f, depth: Math.min(depth, 4) });
      visit(f.id, depth + 1);
    }
  };
  visit(null, 0);
  // Append any unvisited folders (safety net)
  for (const f of folders) {
    if (!visited.has(f.id)) out.push({ folder: f, depth: 0 });
  }
  return out;
}

interface FolderEditorModalProps {
  mode: 'create' | 'edit';
  initial?: WorkflowFolder | null;
  folders: WorkflowFolder[];
  lang: Lang;
  onClose: () => void;
  onSubmit: (data: {
    name: string;
    description?: string;
    color?: string;
    parentId?: string | null;
  }) => Promise<void>;
}

export function FolderEditorModal({ mode, initial, folders, lang, onClose, onSubmit }: FolderEditorModalProps) {
  const isAr = lang === 'ar';
  const [name, setName] = useState(initial?.name || '');
  const [description, setDescription] = useState(initial?.description || '');
  const [color, setColor] = useState(initial?.color || FOLDER_COLORS[0]);
  const [parentId, setParentId] = useState<string>(initial?.parentId || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const disallowedParents = useMemo(() => {
    if (!initial) return new Set<string>();
    return collectDescendantIds(folders, initial.id);
  }, [folders, initial]);

  const parentChoices = useMemo(
    () => buildIndentedFolders(folders).filter((item) => !disallowedParents.has(item.folder.id)),
    [folders, disallowedParents]
  );

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError(isAr ? 'اسم المجلد مطلوب.' : 'Folder name is required.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSubmit({
        name: name.trim(),
        description: description.trim() || undefined,
        color,
        parentId: parentId || null,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save folder.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
      <form
        onSubmit={handleSave}
        className="w-full max-w-md rounded-xl border p-5 space-y-4"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
            {mode === 'create'
              ? isAr ? 'إنشاء مجلد جديد' : 'Create Workflow Folder'
              : isAr ? 'تعديل المجلد' : 'Edit Workflow Folder'}
          </h3>
          <button type="button" onClick={onClose} className="p-1 rounded cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}>
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3">
          <label className="block space-y-1">
            <span className="text-xs font-medium" style={{ color: 'var(--ar-text-secondary)' }}>
              {isAr ? 'اسم المجلد' : 'Folder Name'} *
            </span>
            <input
              type="text"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={isAr ? 'مثال: Sales Pipeline A أو Social Media' : 'e.g. Sales Pipeline A or Social Media'}
              className="w-full px-3 py-2 rounded-lg border text-xs"
              style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
              dir="auto"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium" style={{ color: 'var(--ar-text-secondary)' }}>
              {isAr ? 'الوصف (اختياري)' : 'Description (optional)'}
            </span>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={isAr ? 'وصف مختصر لوظيفة هذا المجلد...' : 'Short description of workflows in this folder...'}
              className="w-full px-3 py-2 rounded-lg border text-xs"
              style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
              dir="auto"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-medium" style={{ color: 'var(--ar-text-secondary)' }}>
              {isAr ? 'المجلد الأب (اختياري للتنظيم الفرعي)' : 'Parent Folder (optional nesting)'}
            </span>
            <select
              value={parentId}
              onChange={(e) => setParentId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border text-xs"
              style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            >
              <option value="">{isAr ? 'بدون (مجلد رئيسي)' : 'None (Top-level folder)'}</option>
              {parentChoices.map(({ folder, depth }) => (
                <option key={folder.id} value={folder.id}>
                  {`${'— '.repeat(depth)}${folder.name}`}
                </option>
              ))}
            </select>
          </label>

          <div className="space-y-1.5">
            <span className="text-xs font-medium block" style={{ color: 'var(--ar-text-secondary)' }}>
              {isAr ? 'لون المجلد' : 'Color'}
            </span>
            <div className="flex flex-wrap gap-2">
              {FOLDER_COLORS.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => setColor(hex)}
                  className="w-6 h-6 rounded-full cursor-pointer transition-transform"
                  style={{
                    backgroundColor: hex,
                    outline: color === hex ? '2px solid var(--ar-text)' : 'none',
                    outlineOffset: '2px',
                    transform: color === hex ? 'scale(1.1)' : 'scale(1)',
                  }}
                />
              ))}
            </div>
          </div>
        </div>

        {error && (
          <div className="text-xs px-2.5 py-2 rounded-lg border" style={{ color: 'var(--ar-danger)', borderColor: 'var(--ar-danger)' }}>
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg border text-xs cursor-pointer"
            style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
          >
            {isAr ? 'إلغاء' : 'Cancel'}
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: 'var(--ar-primary)' }}
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {mode === 'create' ? (isAr ? 'إنشاء' : 'Create') : (isAr ? 'حفظ' : 'Save')}
          </button>
        </div>
      </form>
    </div>
  );
}

interface RenameWorkflowModalProps {
  workflow: Workflow;
  lang: Lang;
  onClose: () => void;
  onSubmit: (workflowId: string, nextName: string) => Promise<void>;
}

export function RenameWorkflowModal({ workflow, lang, onClose, onSubmit }: RenameWorkflowModalProps) {
  const isAr = lang === 'ar';
  const [name, setName] = useState(workflow.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError(isAr ? 'الاسم لا يمكن أن يكون فارغًا.' : 'Workflow name cannot be empty.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSubmit(workflow.id, trimmed);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Rename failed.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
      <form
        onSubmit={handleSave}
        className="w-full max-w-md rounded-xl border p-5 space-y-4"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'إعادة تسمية الـ Workflow' : 'Rename Workflow'}
          </h3>
          <button type="button" onClick={onClose} className="p-1 rounded cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}>
            <X className="w-4 h-4" />
          </button>
        </div>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium" style={{ color: 'var(--ar-text-secondary)' }}>
            {isAr ? 'الاسم الجديد' : 'New Name'}
          </span>
          <input
            type="text"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border text-xs"
            style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            dir="auto"
          />
          <p className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr
              ? 'يُحدّث الاسم فقط — يظل المعرّف (ID) والإصدارات المنشورة والسجلات كما هي تمامًا.'
              : 'Updates name only — Workflow ID, published versions, triggers, nodes, and execution history stay untouched.'}
          </p>
        </label>

        {error && (
          <div className="text-xs px-2.5 py-2 rounded-lg border" style={{ color: 'var(--ar-danger)', borderColor: 'var(--ar-danger)' }}>
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-lg border text-xs cursor-pointer" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}>
            {isAr ? 'إلغاء' : 'Cancel'}
          </button>
          <button
            type="submit"
            disabled={saving || !name.trim()}
            className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: 'var(--ar-primary)' }}
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {isAr ? 'حفظ الاسم' : 'Save Name'}
          </button>
        </div>
      </form>
    </div>
  );
}

interface MoveWorkflowModalProps {
  workflow: Workflow;
  folders: WorkflowFolder[];
  lang: Lang;
  onClose: () => void;
  onSubmit: (workflowId: string, folderId: string | null) => Promise<void>;
}

export function MoveWorkflowModal({ workflow, folders, lang, onClose, onSubmit }: MoveWorkflowModalProps) {
  const isAr = lang === 'ar';
  const [targetFolderId, setTargetFolderId] = useState<string>(workflow.folderId || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const indented = useMemo(() => buildIndentedFolders(folders), [folders]);

  const handleMove = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await onSubmit(workflow.id, targetFolderId || null);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Move failed.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
      <form
        onSubmit={handleMove}
        className="w-full max-w-md rounded-xl border p-5 space-y-4"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'نقل الـ Workflow إلى مجلد' : 'Move Workflow to Folder'}
          </h3>
          <button type="button" onClick={onClose} className="p-1 rounded cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}>
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="text-xs" style={{ color: 'var(--ar-text-secondary)' }}>
          {workflow.name}
        </div>

        <label className="block space-y-1.5">
          <span className="text-xs font-medium" style={{ color: 'var(--ar-text-secondary)' }}>
            {isAr ? 'اختر المجلد الوجهة' : 'Destination Folder'}
          </span>
          <select
            value={targetFolderId}
            onChange={(e) => setTargetFolderId(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border text-xs"
            style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
          >
            <option value="">{isAr ? 'عام / غير مصنف (General)' : 'General (Unorganized)'}</option>
            {indented.map(({ folder, depth }) => (
              <option key={folder.id} value={folder.id}>
                {`${'— '.repeat(depth)}${folder.name}`}
              </option>
            ))}
          </select>
        </label>

        {error && (
          <div className="text-xs px-2.5 py-2 rounded-lg border" style={{ color: 'var(--ar-danger)', borderColor: 'var(--ar-danger)' }}>
            {error}
          </div>
        )}

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-lg border text-xs cursor-pointer" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}>
            {isAr ? 'إلغاء' : 'Cancel'}
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: 'var(--ar-primary)' }}
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {isAr ? 'نقل' : 'Move'}
          </button>
        </div>
      </form>
    </div>
  );
}

interface DeleteWorkflowModalProps {
  tenantId: string;
  workflow: Workflow;
  lang: Lang;
  onClose: () => void;
  onArchive: (workflowId: string) => Promise<void>;
  onConfirmDelete: (workflowId: string) => Promise<void>;
}

export function DeleteWorkflowModal({
  tenantId,
  workflow,
  lang,
  onClose,
  onArchive,
  onConfirmDelete,
}: DeleteWorkflowModalProps) {
  const isAr = lang === 'ar';
  const [deps, setDeps] = useState<WorkflowDependencies | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    api
      .getWorkflowDependencies(tenantId, workflow.id)
      .then((res) => {
        if (active) setDeps(res.dependencies);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Failed to check dependencies.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [tenantId, workflow.id]);

  const handleDelete = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirmDelete(workflow.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleArchiveInstead = async () => {
    setBusy(true);
    setError(null);
    try {
      await onArchive(workflow.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Archive failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
      <div
        className="w-full max-w-md rounded-xl border p-5 space-y-3"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      >
        <div className="flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" style={{ color: 'var(--ar-danger)' }} />
          <h3 className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
            {isAr ? `حذف "${workflow.name}"` : `Delete "${workflow.name}"`}
          </h3>
        </div>

        {loading ? (
          <div className="text-xs py-3 flex items-center gap-2" style={{ color: 'var(--ar-text-muted)' }}>
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            {isAr ? 'جاري فحص الاعتماديات والسجلات...' : 'Checking sub-workflow references and executions...'}
          </div>
        ) : deps ? (
          <div className="space-y-2.5 text-xs">
            <div className="p-2.5 rounded-lg border space-y-1" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text)' }}>
              <div>{isAr ? `سجلات التنفيذ المسجلة: ${deps.executionsCount}` : `Recorded executions: ${deps.executionsCount}`}</div>
              <div>{isAr ? `مراجع Sub-workflow نشطة: ${deps.activeSubWorkflowRefs.length}` : `Active sub-workflow references: ${deps.activeSubWorkflowRefs.length}`}</div>
              {deps.inactiveSubWorkflowRefs.length > 0 && (
                <div>{isAr ? `مراجع غير نشطة: ${deps.inactiveSubWorkflowRefs.length}` : `Inactive sub-workflow references: ${deps.inactiveSubWorkflowRefs.length}`}</div>
              )}
              {deps.waitingExecutionsCount > 0 && (
                <div>{isAr ? `تنفيذات قيد الانتظار/التشغيل: ${deps.waitingExecutionsCount}` : `Waiting/running executions: ${deps.waitingExecutionsCount}`}</div>
              )}
            </div>
            {deps.blockingReasons.length > 0 && (
              <div className="p-2.5 rounded-lg border text-[11px] space-y-1" style={{ borderColor: 'var(--ar-danger)', color: 'var(--ar-danger)' }}>
                {deps.blockingReasons.map((r, i) => (
                  <div key={i}>• {r}</div>
                ))}
              </div>
            )}
          </div>
        ) : null}

        {error && (
          <div className="text-xs px-2.5 py-2 rounded-lg border" style={{ color: 'var(--ar-danger)', borderColor: 'var(--ar-danger)' }}>
            {error}
          </div>
        )}

        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-lg border text-xs cursor-pointer" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}>
            {isAr ? 'إلغاء' : 'Cancel'}
          </button>
          {workflow.status !== 'archived' && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleArchiveInstead()}
              className="px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer disabled:opacity-50"
              style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
            >
              {isAr ? 'أرشفة بدلًا من الحذف' : 'Archive Instead'}
            </button>
          )}
          <button
            type="button"
            disabled={busy || loading || (deps ? !deps.canDelete : false)}
            onClick={() => void handleDelete()}
            className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-white cursor-pointer disabled:opacity-40"
            style={{ backgroundColor: 'var(--ar-danger)' }}
          >
            {isAr ? 'حذف نهائي' : 'Delete Permanently'}
          </button>
        </div>
      </div>
    </div>
  );
}

interface WorkflowOrganizerSidebarProps {
  lang: Lang;
  folders: WorkflowFolder[];
  workflows: Workflow[];
  selectedFolder: FolderSelection;
  selectedWorkflowId: string;
  onSelectFolder: (selection: FolderSelection) => void;
  onSelectWorkflow: (workflowId: string) => void;
  onCreateFolder: (data: { name: string; description?: string; color?: string; parentId?: string | null }) => Promise<void>;
  onUpdateFolder: (folderId: string, data: { name?: string; description?: string | null; color?: string | null; parentId?: string | null }) => Promise<void>;
  onDeleteFolder: (folderId: string) => Promise<void>;
  onMoveWorkflow: (workflowId: string, folderId: string | null) => Promise<void>;
  onRequestRenameWorkflow: (wf: Workflow) => void;
  onRequestMoveWorkflow: (wf: Workflow) => void;
  onDuplicateWorkflow: (workflowId: string) => Promise<void>;
  onArchiveWorkflow: (workflowId: string) => Promise<void>;
  onRestoreWorkflow: (workflowId: string) => Promise<void>;
  onRequestDeleteWorkflow: (wf: Workflow) => void;
}

export function WorkflowOrganizerSidebar({
  lang,
  folders,
  workflows,
  selectedFolder,
  selectedWorkflowId,
  onSelectFolder,
  onSelectWorkflow,
  onCreateFolder,
  onUpdateFolder,
  onDeleteFolder,
  onMoveWorkflow,
  onRequestRenameWorkflow,
  onRequestMoveWorkflow,
  onDuplicateWorkflow,
  onArchiveWorkflow,
  onRestoreWorkflow,
  onRequestDeleteWorkflow,
}: WorkflowOrganizerSidebarProps) {
  const isAr = lang === 'ar';
  const [folderSearch, setFolderSearch] = useState('');
  const [workflowSearch, setWorkflowSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'draft' | 'paused' | 'archived'>('all');
  const [showCreateFolder, setShowCreateFolder] = useState(false);
  const [editingFolder, setEditingFolder] = useState<WorkflowFolder | null>(null);
  const [deletingFolder, setDeletingFolder] = useState<WorkflowFolder | null>(null);
  const [deletingFolderBusy, setDeletingFolderBusy] = useState(false);
  const [dragWorkflowId, setDragWorkflowId] = useState<string | null>(null);
  const [dropTargetKey, setDropTargetKey] = useState<string | null>(null);

  const validFolderIds = useMemo(() => new Set(folders.map((f) => f.id)), [folders]);

  const countsByFolder = useMemo(() => {
    const map = new Map<string, number>();
    let general = 0;
    for (const wf of workflows) {
      if (wf.folderId && validFolderIds.has(wf.folderId)) {
        map.set(wf.folderId, (map.get(wf.folderId) || 0) + 1);
      } else {
        general += 1;
      }
    }
    return { map, general, total: workflows.length };
  }, [workflows, validFolderIds]);

  const indentedFolders = useMemo(() => {
    const all = buildIndentedFolders(folders);
    const q = folderSearch.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      ({ folder }) =>
        folder.name.toLowerCase().includes(q) || (folder.description || '').toLowerCase().includes(q)
    );
  }, [folders, folderSearch]);

  const activeFolderObj = useMemo(
    () => (selectedFolder !== 'all' && selectedFolder !== 'general' ? folders.find((f) => f.id === selectedFolder) || null : null),
    [folders, selectedFolder]
  );

  const filteredWorkflows = useMemo(() => {
    const q = workflowSearch.trim().toLowerCase();
    return workflows.filter((wf) => {
      const wfFolder = wf.folderId && validFolderIds.has(wf.folderId) ? wf.folderId : null;
      if (selectedFolder === 'general' && wfFolder !== null) return false;
      if (selectedFolder !== 'all' && selectedFolder !== 'general' && wfFolder !== selectedFolder) return false;
      if (statusFilter !== 'all' && wf.status !== statusFilter) return false;
      if (q && !wf.name.toLowerCase().includes(q) && !(wf.description || '').toLowerCase().includes(q)) return false;
      return true;
    });
  }, [workflows, validFolderIds, selectedFolder, statusFilter, workflowSearch]);

  const handleDropOnFolder = async (folderId: string | null, e: React.DragEvent) => {
    e.preventDefault();
    setDropTargetKey(null);
    const wfId = e.dataTransfer.getData('text/marka-workflow-id') || dragWorkflowId;
    setDragWorkflowId(null);
    if (!wfId) return;
    const wf = workflows.find((x) => x.id === wfId);
    if (!wf || (wf.folderId || null) === folderId) return;
    await onMoveWorkflow(wfId, folderId);
  };

  const statusBadgeStyle = (status: Workflow['status']) => {
    if (status === 'active') return { backgroundColor: 'rgba(16,185,129,0.14)', color: '#059669' };
    if (status === 'paused') return { backgroundColor: 'rgba(245,158,11,0.15)', color: '#B45309' };
    if (status === 'archived') return { backgroundColor: 'rgba(100,116,139,0.16)', color: '#475569' };
    return { backgroundColor: 'rgba(79,70,229,0.12)', color: 'var(--ar-primary-ink)' };
  };

  const statusLabel = (status: Workflow['status']) => {
    if (isAr) {
      if (status === 'active') return 'منشور';
      if (status === 'paused') return 'متوقف';
      if (status === 'archived') return 'مؤرشف';
      return 'مسودة';
    }
    if (status === 'active') return 'Published';
    if (status === 'paused') return 'Paused';
    if (status === 'archived') return 'Archived';
    return 'Draft';
  };

  return (
    <aside
      className="w-[290px] shrink-0 h-full flex flex-col border-e overflow-hidden"
      style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
    >
      {/* Folders section */}
      <div className="p-2.5 border-b space-y-2 shrink-0" style={{ borderColor: 'var(--ar-border-subtle)' }}>
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide" style={{ color: 'var(--ar-text-secondary)' }}>
            {isAr ? 'المجلدات' : 'Folders'}
          </span>
          <button
            type="button"
            onClick={() => setShowCreateFolder(true)}
            className="px-2 py-1 rounded-md border text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer hover:opacity-90"
            style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-primary-ink)' }}
          >
            <FolderPlus className="w-3 h-3" />
            {isAr ? 'مجلد جديد' : 'New Folder'}
          </button>
        </div>

        <div className="relative">
          <Search className="w-3 h-3 absolute start-2 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: 'var(--ar-text-muted)' }} />
          <input
            type="text"
            value={folderSearch}
            onChange={(e) => setFolderSearch(e.target.value)}
            placeholder={isAr ? 'بحث في المجلدات...' : 'Search folders...'}
            className="w-full ps-7 pe-2 py-1 rounded-md border text-[11px]"
            style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border-subtle)', color: 'var(--ar-text)' }}
          />
        </div>

        <div className="space-y-0.5 max-h-[210px] overflow-y-auto">
          <button
            type="button"
            onClick={() => onSelectFolder('all')}
            className="w-full px-2 py-1.5 rounded-md text-xs flex items-center justify-between gap-2 cursor-pointer"
            style={{
              backgroundColor: selectedFolder === 'all' ? 'var(--ar-surface-muted)' : 'transparent',
              color: 'var(--ar-text)',
              fontWeight: selectedFolder === 'all' ? 600 : 400,
            }}
          >
            <span className="inline-flex items-center gap-1.5 truncate">
              <Layers className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ar-primary-ink)' }} />
              {isAr ? 'كل الـ Workflows' : 'All Workflows'}
            </span>
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded" style={{ backgroundColor: 'var(--ar-bg)', color: 'var(--ar-text-muted)' }}>
              {countsByFolder.total}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onSelectFolder('general')}
            onDragOver={(e) => {
              e.preventDefault();
              setDropTargetKey('general');
            }}
            onDragLeave={() => setDropTargetKey((k) => (k === 'general' ? null : k))}
            onDrop={(e) => void handleDropOnFolder(null, e)}
            className="w-full px-2 py-1.5 rounded-md text-xs flex items-center justify-between gap-2 cursor-pointer transition-colors"
            style={{
              backgroundColor:
                dropTargetKey === 'general'
                  ? 'rgba(79,70,229,0.14)'
                  : selectedFolder === 'general'
                  ? 'var(--ar-surface-muted)'
                  : 'transparent',
              outline: dropTargetKey === 'general' ? '1px dashed var(--ar-primary)' : 'none',
              color: 'var(--ar-text)',
              fontWeight: selectedFolder === 'general' ? 600 : 400,
            }}
          >
            <span className="inline-flex items-center gap-1.5 truncate">
              {selectedFolder === 'general' ? (
                <FolderOpen className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ar-text-secondary)' }} />
              ) : (
                <Folder className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ar-text-muted)' }} />
              )}
              {isAr ? 'عام / غير مصنف' : 'General'}
            </span>
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded" style={{ backgroundColor: 'var(--ar-bg)', color: 'var(--ar-text-muted)' }}>
              {countsByFolder.general}
            </span>
          </button>

          {indentedFolders.map(({ folder, depth }) => {
            const isSelected = selectedFolder === folder.id;
            const isDrop = dropTargetKey === folder.id;
            const count = countsByFolder.map.get(folder.id) || 0;
            return (
              <div
                key={folder.id}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDropTargetKey(folder.id);
                }}
                onDragLeave={() => setDropTargetKey((k) => (k === folder.id ? null : k))}
                onDrop={(e) => void handleDropOnFolder(folder.id, e)}
                className="group flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors"
                style={{
                  paddingInlineStart: `${8 + depth * 12}px`,
                  backgroundColor: isDrop
                    ? 'rgba(79,70,229,0.14)'
                    : isSelected
                    ? 'var(--ar-surface-muted)'
                    : 'transparent',
                  outline: isDrop ? '1px dashed var(--ar-primary)' : 'none',
                }}
                title={folder.description || folder.name}
              >
                <button
                  type="button"
                  onClick={() => onSelectFolder(folder.id)}
                  className="flex-1 min-w-0 flex items-center gap-1.5 text-start cursor-pointer"
                  style={{ color: 'var(--ar-text)', fontWeight: isSelected ? 600 : 400 }}
                >
                  {depth > 0 && <ChevronRight className="w-2.5 h-2.5 shrink-0" style={{ color: 'var(--ar-text-muted)' }} />}
                  {isSelected ? (
                    <FolderOpen className="w-3.5 h-3.5 shrink-0" style={{ color: folder.color || 'var(--ar-primary)' }} />
                  ) : (
                    <Folder className="w-3.5 h-3.5 shrink-0" style={{ color: folder.color || 'var(--ar-primary)' }} />
                  )}
                  <span className="truncate">{folder.name}</span>
                </button>
                <span className="hidden group-hover:inline-flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setEditingFolder(folder)}
                    className="p-0.5 rounded hover:opacity-80 cursor-pointer"
                    style={{ color: 'var(--ar-text-muted)' }}
                    title={isAr ? 'تعديل / إعادة تسمية المجلد' : 'Edit / Rename folder'}
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeletingFolder(folder)}
                    className="p-0.5 rounded hover:opacity-80 cursor-pointer"
                    style={{ color: 'var(--ar-danger)' }}
                    title={isAr ? 'حذف المجلد' : 'Delete folder'}
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </span>
                <span className="group-hover:hidden text-[10px] font-mono px-1.5 py-0.5 rounded shrink-0" style={{ backgroundColor: 'var(--ar-bg)', color: 'var(--ar-text-muted)' }}>
                  {count}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Workflows list inside selected folder */}
      <div className="p-2.5 border-b space-y-2 shrink-0" style={{ borderColor: 'var(--ar-border-subtle)' }}>
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[11px] font-semibold truncate" style={{ color: 'var(--ar-text)' }}>
              {selectedFolder === 'all'
                ? isAr ? 'كل الـ Workflows' : 'All Workflows'
                : selectedFolder === 'general'
                ? isAr ? 'عام / غير مصنف' : 'General'
                : activeFolderObj?.name || (isAr ? 'المجلد' : 'Folder')}
            </div>
            {selectedFolder !== 'all' && (
              <button
                type="button"
                onClick={() => onSelectFolder('all')}
                className="text-[10px] cursor-pointer hover:underline"
                style={{ color: 'var(--ar-primary-ink)' }}
              >
                {isAr ? '← العودة إلى الكل' : '← Back to All Workflows'}
              </button>
            )}
          </div>
          {activeFolderObj && (
            <button
              type="button"
              onClick={() => setEditingFolder(activeFolderObj)}
              className="p-1 rounded border cursor-pointer"
              style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }}
              title={isAr ? 'إعادة تسمية المجلد' : 'Rename folder'}
            >
              <Pencil className="w-3 h-3" />
            </button>
          )}
        </div>

        <div className="relative">
          <Search className="w-3 h-3 absolute start-2 top-1/2 -translate-y-1/2 pointer-events-none" style={{ color: 'var(--ar-text-muted)' }} />
          <input
            type="text"
            value={workflowSearch}
            onChange={(e) => setWorkflowSearch(e.target.value)}
            placeholder={isAr ? 'بحث في Workflows...' : 'Search workflows...'}
            className="w-full ps-7 pe-2 py-1 rounded-md border text-[11px]"
            style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border-subtle)', color: 'var(--ar-text)' }}
          />
        </div>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
          className="w-full px-2 py-1 rounded-md border text-[11px]"
          style={{ backgroundColor: 'var(--ar-bg)', borderColor: 'var(--ar-border-subtle)', color: 'var(--ar-text)' }}
        >
          <option value="all">{isAr ? 'كل الحالات' : 'All Statuses'}</option>
          <option value="active">{isAr ? 'منشور (Active)' : 'Published (Active)'}</option>
          <option value="draft">{isAr ? 'مسودة (Draft)' : 'Draft'}</option>
          <option value="paused">{isAr ? 'متوقف (Paused)' : 'Paused'}</option>
          <option value="archived">{isAr ? 'مؤرشف (Archived)' : 'Archived'}</option>
        </select>
      </div>

      <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
        {filteredWorkflows.length === 0 ? (
          <div className="text-center py-6 px-3 text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr ? 'لا توجد Workflows مطابقة.' : 'No matching workflows.'}
          </div>
        ) : (
          filteredWorkflows.map((wf) => {
            const active = wf.id === selectedWorkflowId;
            return (
              <div
                key={wf.id}
                draggable
                onDragStart={(e) => {
                  setDragWorkflowId(wf.id);
                  e.dataTransfer.setData('text/marka-workflow-id', wf.id);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragEnd={() => {
                  setDragWorkflowId(null);
                  setDropTargetKey(null);
                }}
                className="rounded-lg border p-2 space-y-1.5 transition-colors"
                style={{
                  backgroundColor: active ? 'var(--ar-surface-muted)' : 'var(--ar-bg)',
                  borderColor: active ? 'var(--ar-primary)' : 'var(--ar-border-subtle)',
                }}
              >
                <div className="flex items-start gap-1.5">
                  <GripVertical className="w-3.5 h-3.5 mt-0.5 shrink-0 cursor-grab" style={{ color: 'var(--ar-text-muted)' }} />
                  <button
                    type="button"
                    onClick={() => onSelectWorkflow(wf.id)}
                    className="flex-1 min-w-0 text-start cursor-pointer"
                  >
                    <div className="text-xs font-medium truncate" style={{ color: 'var(--ar-text)' }}>
                      {wf.name}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 mt-1">
                      <span className="text-[10px] font-medium px-1.5 py-0.5 rounded" style={statusBadgeStyle(wf.status)}>
                        {statusLabel(wf.status)}
                      </span>
                      <span className="text-[10px] font-mono" style={{ color: 'var(--ar-text-muted)' }}>
                        v{wf.version}
                      </span>
                    </div>
                  </button>
                </div>

                <div className="flex items-center justify-end gap-0.5 pt-1 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                  <button
                    type="button"
                    onClick={() => onRequestRenameWorkflow(wf)}
                    className="p-1 rounded hover:opacity-80 cursor-pointer"
                    style={{ color: 'var(--ar-text-secondary)' }}
                    title={isAr ? 'إعادة تسمية' : 'Rename'}
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onRequestMoveWorkflow(wf)}
                    className="p-1 rounded hover:opacity-80 cursor-pointer"
                    style={{ color: 'var(--ar-text-secondary)' }}
                    title={isAr ? 'نقل إلى مجلد' : 'Move to folder'}
                  >
                    <FolderInput className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void onDuplicateWorkflow(wf.id)}
                    className="p-1 rounded hover:opacity-80 cursor-pointer"
                    style={{ color: 'var(--ar-text-secondary)' }}
                    title={isAr ? 'نسخ' : 'Duplicate'}
                  >
                    <Copy className="w-3 h-3" />
                  </button>
                  {wf.status === 'archived' ? (
                    <button
                      type="button"
                      onClick={() => void onRestoreWorkflow(wf.id)}
                      className="p-1 rounded hover:opacity-80 cursor-pointer"
                      style={{ color: 'var(--ar-success)' }}
                      title={isAr ? 'استعادة (متوقف)' : 'Restore (paused)'}
                    >
                      <RotateCcw className="w-3 h-3" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void onArchiveWorkflow(wf.id)}
                      className="p-1 rounded hover:opacity-80 cursor-pointer"
                      style={{ color: 'var(--ar-text-secondary)' }}
                      title={isAr ? 'أرشفة' : 'Archive'}
                    >
                      <Archive className="w-3 h-3" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onRequestDeleteWorkflow(wf)}
                    className="p-1 rounded hover:opacity-80 cursor-pointer"
                    style={{ color: 'var(--ar-danger)' }}
                    title={isAr ? 'حذف' : 'Delete'}
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Modals */}
      {showCreateFolder && (
        <FolderEditorModal
          mode="create"
          folders={folders}
          lang={lang}
          onClose={() => setShowCreateFolder(false)}
          onSubmit={onCreateFolder}
        />
      )}
      {editingFolder && (
        <FolderEditorModal
          mode="edit"
          initial={editingFolder}
          folders={folders}
          lang={lang}
          onClose={() => setEditingFolder(null)}
          onSubmit={(data) => onUpdateFolder(editingFolder.id, data)}
        />
      )}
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
                ? 'لن يتم حذف أي Workflow. سيتم نقل جميع الـ Workflows داخل هذا المجلد تلقائيًا وبأمان إلى مجلد عام / غير مصنف (General).'
                : 'No workflows will be deleted. All workflows inside this folder will automatically and safely move to General (Unorganized).'}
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
                    if (selectedFolder === deletingFolder.id) onSelectFolder('general');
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
    </aside>
  );
}
