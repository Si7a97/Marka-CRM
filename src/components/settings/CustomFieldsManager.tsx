import React, { useMemo, useState } from 'react';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  Copy,
  Edit3,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  AlertTriangle,
  X,
} from 'lucide-react';
import type {
  CustomField,
  CustomFieldDependencies,
  CustomFieldType,
  CustomFieldTypeConversionPreview,
} from '../../types';
import { api } from '../../lib/api';

const FIELD_TYPES: Array<{ value: CustomFieldType; labelEn: string; labelAr: string }> = [
  { value: 'text', labelEn: 'Text', labelAr: 'نص' },
  { value: 'long_text', labelEn: 'Long Text', labelAr: 'نص طويل' },
  { value: 'number', labelEn: 'Number', labelAr: 'رقم' },
  { value: 'currency', labelEn: 'Currency', labelAr: 'عملة' },
  { value: 'date', labelEn: 'Date', labelAr: 'تاريخ' },
  { value: 'datetime', labelEn: 'Date & Time', labelAr: 'تاريخ ووقت' },
  { value: 'dropdown', labelEn: 'Dropdown', labelAr: 'قائمة منسدلة' },
  { value: 'multi_select', labelEn: 'Multi-select', labelAr: 'اختيار متعدد' },
  { value: 'checkbox', labelEn: 'Checkbox', labelAr: 'مربع اختيار' },
  { value: 'radio', labelEn: 'Radio', labelAr: 'اختيار فردي' },
  { value: 'url', labelEn: 'URL', labelAr: 'رابط' },
  { value: 'email', labelEn: 'Email', labelAr: 'بريد إلكتروني' },
  { value: 'phone', labelEn: 'Phone', labelAr: 'هاتف' },
];

const OPTION_TYPES = new Set<CustomFieldType>(['dropdown', 'multi_select', 'radio']);

interface CustomFieldsManagerProps {
  tenantId: string;
  customFields: CustomField[];
  isAr: boolean;
  onToast: (msg: string, kind?: 'ok' | 'err') => void;
  onChanged: () => Promise<void>;
}

export function CustomFieldsManager({
  tenantId,
  customFields,
  isAr,
  onToast,
  onChanged,
}: CustomFieldsManagerProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'active' | 'archived' | 'all'>('active');
  const [groupFilter, setGroupFilter] = useState<string>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Quick create form
  const [newName, setNewName] = useState('');
  const [newType, setNewType] = useState<CustomFieldType>('text');
  const [newGroup, setNewGroup] = useState('');
  const [newOptions, setNewOptions] = useState('');
  const [creating, setCreating] = useState(false);

  // Edit modal
  const [editing, setEditing] = useState<CustomField | null>(null);
  const [editName, setEditName] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editGroup, setEditGroup] = useState('');
  const [editType, setEditType] = useState<CustomFieldType>('text');
  const [editOptions, setEditOptions] = useState('');
  const [editRequired, setEditRequired] = useState(false);
  const [convPreview, setConvPreview] = useState<CustomFieldTypeConversionPreview | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);

  // Delete modal
  const [deleteTarget, setDeleteTarget] = useState<CustomField | null>(null);
  const [deleteDeps, setDeleteDeps] = useState<CustomFieldDependencies | null>(null);
  const [clearValues, setClearValues] = useState(false);
  const [loadingDeps, setLoadingDeps] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const sortedFields = useMemo(
    () => [...customFields].sort((a, b) => (a.order ?? 9999) - (b.order ?? 9999)),
    [customFields]
  );

  const groups = useMemo(() => {
    const s = new Set<string>();
    for (const f of sortedFields) {
      if (f.group?.trim()) s.add(f.group.trim());
    }
    return Array.from(s);
  }, [sortedFields]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sortedFields.filter((f) => {
      const st = f.status || 'active';
      if (statusFilter !== 'all' && st !== statusFilter) return false;
      if (groupFilter !== 'all' && (f.group || '') !== groupFilter) return false;
      if (q && !`${f.name} ${f.key} ${f.description || ''} ${f.group || ''}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [sortedFields, search, statusFilter, groupFilter]);

  function openEdit(field: CustomField) {
    setEditing(field);
    setEditName(field.name);
    setEditDesc(field.description || '');
    setEditGroup(field.group || '');
    setEditType(field.fieldType);
    setEditOptions((field.options || []).join(', '));
    setEditRequired(Boolean(field.required));
    setConvPreview(null);
  }

  async function handleTypeChangePreview(nextType: CustomFieldType) {
    setEditType(nextType);
    setConvPreview(null);
    if (!editing || nextType === editing.fieldType) return;
    try {
      const opts = editOptions
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
      const res = await api.previewCustomFieldTypeConversion(tenantId, editing.id, {
        targetType: nextType,
        options: OPTION_TYPES.has(nextType) ? opts : undefined,
      });
      setConvPreview(res.preview);
    } catch {
      // ignore preview error until save
    }
  }

  async function handleSaveEdit(confirmConversion = false) {
    if (!editing || !editName.trim()) return;
    setSavingEdit(true);
    try {
      const opts = OPTION_TYPES.has(editType)
        ? editOptions.split(',').map((x) => x.trim()).filter(Boolean)
        : undefined;
      await api.updateCustomField(tenantId, editing.id, {
        name: editName.trim(),
        description: editDesc.trim(),
        group: editGroup.trim(),
        fieldType: editType,
        options: opts,
        required: editRequired,
        confirmTypeConversion: confirmConversion,
      });
      onToast(isAr ? 'تم تحديث الحقل المخصص.' : 'Custom field updated.');
      setEditing(null);
      setConvPreview(null);
      await onChanged();
    } catch (err: any) {
      if (err?.preview) setConvPreview(err.preview);
      onToast(err instanceof Error ? err.message : 'Update failed.', 'err');
    } finally {
      setSavingEdit(false);
    }
  }

  async function openDeleteModal(field: CustomField) {
    setDeleteTarget(field);
    setDeleteDeps(null);
    setClearValues(true);
    setLoadingDeps(true);
    try {
      const res = await api.getCustomFieldDependencies(tenantId, field.id);
      setDeleteDeps(res.dependencies);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to inspect dependencies.', 'err');
    } finally {
      setLoadingDeps(false);
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteCustomField(tenantId, deleteTarget.id, { clearValues });
      onToast(isAr ? 'تم حذف الحقل المخصص.' : 'Custom field deleted.');
      setDeleteTarget(null);
      setDeleteDeps(null);
      await onChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed.', 'err');
    } finally {
      setDeleting(false);
    }
  }

  async function handleMove(fieldId: string, dir: 'up' | 'down') {
    const ids = sortedFields.map((f) => f.id);
    const idx = ids.indexOf(fieldId);
    if (idx === -1) return;
    const swap = dir === 'up' ? idx - 1 : idx + 1;
    if (swap < 0 || swap >= ids.length) return;
    [ids[idx], ids[swap]] = [ids[swap], ids[idx]];
    try {
      await api.reorderCustomFields(tenantId, ids);
      await onChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Reorder failed.', 'err');
    }
  }

  async function handleBulk(action: 'archive' | 'restore' | 'delete') {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    try {
      const res = await api.bulkCustomFields(tenantId, { ids, action, clearValues: false });
      const msg = isAr
        ? `تمت العملية لـ ${res.succeeded.length} حقل${res.blocked.length ? ` (تعذر ${res.blocked.length})` : ''}`
        : `Completed for ${res.succeeded.length} field(s)${res.blocked.length ? ` (${res.blocked.length} blocked)` : ''}`;
      onToast(msg, res.blocked.length > 0 && res.succeeded.length === 0 ? 'err' : 'ok');
      setSelectedIds(new Set());
      await onChanged();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Bulk action failed.', 'err');
    }
  }

  return (
    <div className="ar-surface rounded-xl p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
          {isAr ? `الحقول المخصصة (${customFields.length})` : `Custom Fields (${customFields.length})`}
        </h3>
        {selectedIds.size > 0 && (
          <div className="flex items-center gap-1.5 text-[11px]">
            <span style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? `محدد: ${selectedIds.size}` : `${selectedIds.size} selected`}
            </span>
            <button
              type="button"
              onClick={() => handleBulk('archive')}
              className="ar-btn-secondary px-2 py-1 rounded-md cursor-pointer"
            >
              {isAr ? 'أرشفة' : 'Archive'}
            </button>
            <button
              type="button"
              onClick={() => handleBulk('restore')}
              className="ar-btn-secondary px-2 py-1 rounded-md cursor-pointer"
            >
              {isAr ? 'استعادة' : 'Restore'}
            </button>
            <button
              type="button"
              onClick={() => handleBulk('delete')}
              className="px-2 py-1 rounded-md cursor-pointer border"
              style={{ color: 'var(--ar-danger)', borderColor: 'var(--ar-danger)' }}
            >
              {isAr ? 'حذف' : 'Delete'}
            </button>
          </div>
        )}
      </div>

      {/* Create form */}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!newName.trim()) return;
          setCreating(true);
          try {
            await api.createCustomField(tenantId, {
              name: newName.trim(),
              fieldType: newType,
              entityType: 'contact',
              group: newGroup.trim() || undefined,
              options: OPTION_TYPES.has(newType)
                ? newOptions.split(',').map((x) => x.trim()).filter(Boolean)
                : undefined,
            });
            setNewName('');
            setNewGroup('');
            setNewOptions('');
            onToast(isAr ? 'تم إضافة الحقل المخصص.' : 'Custom field added.');
            await onChanged();
          } catch (err) {
            onToast(err instanceof Error ? err.message : 'Failed to create field.', 'err');
          } finally {
            setCreating(false);
          }
        }}
        className="space-y-2"
      >
        <div className="flex flex-wrap gap-2">
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={isAr ? 'اسم الحقل (مثل: الميزانية)' : 'Field label (e.g. Budget)'}
            className="ar-input flex-1 min-w-[160px] rounded-lg px-3 py-1.5 text-xs"
          />
          <select
            value={newType}
            onChange={(e) => setNewType(e.target.value as CustomFieldType)}
            className="ar-input rounded-lg px-2 py-1.5 text-xs"
          >
            {FIELD_TYPES.map((ft) => (
              <option key={ft.value} value={ft.value}>
                {isAr ? ft.labelAr : ft.labelEn}
              </option>
            ))}
          </select>
          <input
            value={newGroup}
            onChange={(e) => setNewGroup(e.target.value)}
            placeholder={isAr ? 'المجموعة (اختياري)' : 'Group (optional)'}
            className="ar-input w-36 rounded-lg px-2.5 py-1.5 text-xs"
          />
          <button
            type="submit"
            disabled={creating}
            className="ar-btn-primary px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer flex items-center gap-1 disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" /> {isAr ? 'إضافة' : 'Add'}
          </button>
        </div>
        {OPTION_TYPES.has(newType) && (
          <input
            value={newOptions}
            onChange={(e) => setNewOptions(e.target.value)}
            placeholder={isAr ? 'الخيارات مفصولة بفاصلة: خيار1, خيار2' : 'Options separated by comma: Option 1, Option 2'}
            className="ar-input w-full rounded-lg px-3 py-1.5 text-xs"
          />
        )}
      </form>

      {/* Search & filters */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[160px]">
          <Search className="w-3.5 h-3.5 absolute start-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--ar-text-muted)' }} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={isAr ? 'بحث في الحقول...' : 'Search fields...'}
            className="ar-input w-full rounded-lg ps-8 pe-2.5 py-1.5 text-xs"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'active' | 'archived' | 'all')}
          className="ar-input rounded-lg px-2 py-1.5 text-xs"
        >
          <option value="active">{isAr ? 'النشطة' : 'Active'}</option>
          <option value="archived">{isAr ? 'المؤرشفة' : 'Archived'}</option>
          <option value="all">{isAr ? 'الكل' : 'All'}</option>
        </select>
        {groups.length > 0 && (
          <select
            value={groupFilter}
            onChange={(e) => setGroupFilter(e.target.value)}
            className="ar-input rounded-lg px-2 py-1.5 text-xs"
          >
            <option value="all">{isAr ? 'كل المجموعات' : 'All groups'}</option>
            {groups.map((g) => (
              <option key={g} value={g}>{g}</option>
            ))}
          </select>
        )}
      </div>

      {/* Field list */}
      <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
        {filtered.map((f) => {
          const isArchived = f.status === 'archived';
          const checked = selectedIds.has(f.id);
          return (
            <div key={f.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) => {
                    const next = new Set(selectedIds);
                    if (e.target.checked) next.add(f.id);
                    else next.delete(f.id);
                    setSelectedIds(next);
                  }}
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-medium" style={{ color: 'var(--ar-text)' }}>{f.name}</span>
                    <span
                      className="text-[10px] px-1.5 py-0.5 rounded"
                      style={
                        isArchived
                          ? { backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-muted)' }
                          : { backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }
                      }
                    >
                      {isArchived ? (isAr ? 'مؤرشف' : 'Archived') : (isAr ? 'نشط' : 'Active')}
                    </span>
                    {f.group && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded border" style={{ borderColor: 'var(--ar-border-subtle)', color: 'var(--ar-text-secondary)' }}>
                        {f.group}
                      </span>
                    )}
                    {f.isSystem && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded border" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}>
                        System
                      </span>
                    )}
                  </div>
                  <div className="font-mono text-[10px] truncate" style={{ color: 'var(--ar-text-muted)' }}>
                    {f.key} · {f.fieldType}
                    {f.description ? ` · ${f.description}` : ''}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-0.5 shrink-0">
                <button type="button" onClick={() => handleMove(f.id, 'up')} className="p-1 rounded cursor-pointer hover:opacity-75" style={{ color: 'var(--ar-text-secondary)' }} title={isAr ? 'تحريك لأعلى' : 'Move up'}>
                  <ArrowUp className="w-3.5 h-3.5" />
                </button>
                <button type="button" onClick={() => handleMove(f.id, 'down')} className="p-1 rounded cursor-pointer hover:opacity-75" style={{ color: 'var(--ar-text-secondary)' }} title={isAr ? 'تحريك لأسفل' : 'Move down'}>
                  <ArrowDown className="w-3.5 h-3.5" />
                </button>
                <button type="button" onClick={() => openEdit(f)} className="p-1 rounded cursor-pointer hover:opacity-75" style={{ color: 'var(--ar-text-secondary)' }} title={isAr ? 'تعديل' : 'Edit'}>
                  <Edit3 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await api.duplicateCustomField(tenantId, f.id);
                      onToast(isAr ? 'تم نسخ الحقل.' : 'Field duplicated.');
                      await onChanged();
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : 'Duplicate failed.', 'err');
                    }
                  }}
                  className="p-1 rounded cursor-pointer hover:opacity-75"
                  style={{ color: 'var(--ar-text-secondary)' }}
                  title={isAr ? 'نسخ' : 'Duplicate'}
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
                {isArchived ? (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await api.restoreCustomField(tenantId, f.id);
                        onToast(isAr ? 'تمت استعادة الحقل.' : 'Field restored.');
                        await onChanged();
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : 'Restore failed.', 'err');
                      }
                    }}
                    className="p-1 rounded cursor-pointer hover:opacity-75"
                    style={{ color: 'var(--ar-primary-ink)' }}
                    title={isAr ? 'استعادة' : 'Restore'}
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await api.archiveCustomField(tenantId, f.id);
                        onToast(isAr ? 'تمت أرشفة الحقل.' : 'Field archived.');
                        await onChanged();
                      } catch (err) {
                        onToast(err instanceof Error ? err.message : 'Archive failed.', 'err');
                      }
                    }}
                    className="p-1 rounded cursor-pointer hover:opacity-75"
                    style={{ color: 'var(--ar-text-secondary)' }}
                    title={isAr ? 'أرشفة' : 'Archive'}
                  >
                    <Archive className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openDeleteModal(f)}
                  className="p-1 rounded cursor-pointer hover:opacity-75"
                  style={{ color: 'var(--ar-danger)' }}
                  title={isAr ? 'حذف' : 'Delete'}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          );
        })}
        {filtered.length === 0 && (
          <div className="py-5 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr ? 'لا توجد حقول مطابقة.' : 'No matching custom fields.'}
          </div>
        )}
      </div>

      {/* Edit Modal */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="ar-surface rounded-xl w-full max-w-md p-5 space-y-3 border" style={{ borderColor: 'var(--ar-border)' }}>
            <div className="flex items-center justify-between">
              <h4 className="font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'تعديل الحقل المخصص' : 'Edit Custom Field'}
              </h4>
              <button type="button" onClick={() => setEditing(null)} className="cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2.5 text-xs">
              <div>
                <label className="block mb-1" style={{ color: 'var(--ar-text-secondary)' }}>{isAr ? 'الاسم' : 'Name'}</label>
                <input value={editName} onChange={(e) => setEditName(e.target.value)} className="ar-input w-full rounded-lg px-3 py-1.5" />
              </div>
              <div>
                <label className="block mb-1" style={{ color: 'var(--ar-text-secondary)' }}>{isAr ? 'الوصف' : 'Description'}</label>
                <input value={editDesc} onChange={(e) => setEditDesc(e.target.value)} className="ar-input w-full rounded-lg px-3 py-1.5" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block mb-1" style={{ color: 'var(--ar-text-secondary)' }}>{isAr ? 'المجموعة' : 'Group'}</label>
                  <input value={editGroup} onChange={(e) => setEditGroup(e.target.value)} className="ar-input w-full rounded-lg px-3 py-1.5" />
                </div>
                <div>
                  <label className="block mb-1" style={{ color: 'var(--ar-text-secondary)' }}>{isAr ? 'النوع' : 'Type'}</label>
                  <select value={editType} onChange={(e) => handleTypeChangePreview(e.target.value as CustomFieldType)} className="ar-input w-full rounded-lg px-2 py-1.5">
                    {FIELD_TYPES.map((ft) => (
                      <option key={ft.value} value={ft.value}>{isAr ? ft.labelAr : ft.labelEn}</option>
                    ))}
                  </select>
                </div>
              </div>
              {OPTION_TYPES.has(editType) && (
                <div>
                  <label className="block mb-1" style={{ color: 'var(--ar-text-secondary)' }}>{isAr ? 'الخيارات (مفصولة بفاصلة)' : 'Options (comma-separated)'}</label>
                  <input value={editOptions} onChange={(e) => setEditOptions(e.target.value)} className="ar-input w-full rounded-lg px-3 py-1.5" />
                </div>
              )}
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={editRequired} onChange={(e) => setEditRequired(e.target.checked)} />
                <span style={{ color: 'var(--ar-text)' }}>{isAr ? 'حقل مطلوب' : 'Required field'}</span>
              </label>

              {convPreview && (
                <div className="p-2.5 rounded-lg border text-[11px] space-y-1" style={{ borderColor: convPreview.isLossless ? 'var(--ar-border)' : 'var(--ar-danger)', backgroundColor: 'var(--ar-surface-muted)' }}>
                  <div className="font-semibold" style={{ color: convPreview.isLossless ? 'var(--ar-text)' : 'var(--ar-danger)' }}>
                    {isAr
                      ? `معاينة تحويل النوع: ${convPreview.convertibleCount} قابل للتحويل / ${convPreview.unconvertibleCount} غير قابل للتحويل`
                      : `Type conversion preview: ${convPreview.convertibleCount} convertible / ${convPreview.unconvertibleCount} unconvertible`}
                  </div>
                  {convPreview.sampleUnconvertible.length > 0 && (
                    <div className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                      {isAr ? 'أمثلة لا يمكن تحويلها (ستظل محفوظة بدون مسح صامت): ' : 'Examples kept untouched: '}
                      {convPreview.sampleUnconvertible.map((s) => `${s.recordName}="${s.value}"`).join(', ')}
                    </div>
                  )}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setEditing(null)} className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs cursor-pointer">
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="button"
                disabled={savingEdit}
                onClick={() => handleSaveEdit(Boolean(convPreview && !convPreview.isLossless))}
                className="ar-btn-primary px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                {convPreview && !convPreview.isLossless
                  ? isAr ? 'تأكيد التحويل والحفظ' : 'Confirm Conversion & Save'
                  : isAr ? 'حفظ التعديلات' : 'Save Changes'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete / Dependency Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <div className="ar-surface rounded-xl w-full max-w-md p-5 space-y-3 border" style={{ borderColor: 'var(--ar-border)' }}>
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" style={{ color: 'var(--ar-danger)' }} />
              <h4 className="font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                {isAr ? `حذف الحقل "${deleteTarget.name}"` : `Delete "${deleteTarget.name}"`}
              </h4>
            </div>
            {loadingDeps ? (
              <div className="text-xs py-3" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'جاري فحص الاعتماديات والسجلات...' : 'Checking records and workflow dependencies...'}
              </div>
            ) : deleteDeps ? (
              <div className="space-y-2.5 text-xs">
                <div className="p-2.5 rounded-lg border space-y-1" style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}>
                  <div>{isAr ? `عدد جهات الاتصال التي تحتوي على قيمة: ${deleteDeps.affectedRecordsCount}` : `Contacts containing a value: ${deleteDeps.affectedRecordsCount}`}</div>
                  <div>{isAr ? `Workflows نشطة مرتبطة: ${deleteDeps.activeWorkflowRefs.length}` : `Active workflows referencing field: ${deleteDeps.activeWorkflowRefs.length}`}</div>
                  {deleteDeps.inactiveWorkflowRefs.length > 0 && (
                    <div>{isAr ? `Workflows غير نشطة مرتبطة: ${deleteDeps.inactiveWorkflowRefs.length}` : `Inactive workflows referencing field: ${deleteDeps.inactiveWorkflowRefs.length}`}</div>
                  )}
                </div>
                {deleteDeps.blockingReasons.length > 0 && (
                  <div className="p-2.5 rounded-lg border text-[11px] space-y-1" style={{ borderColor: 'var(--ar-danger)', color: 'var(--ar-danger)' }}>
                    {deleteDeps.blockingReasons.map((r, i) => <div key={i}>• {r}</div>)}
                  </div>
                )}
                {deleteDeps.canHardDelete && (
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={clearValues} onChange={(e) => setClearValues(e.target.checked)} />
                    <span style={{ color: 'var(--ar-text)' }}>
                      {isAr ? 'حذف قيم هذا الحقل فقط من جهات الاتصال (دون مساس بباقي البيانات)' : 'Remove only this field key from contact records'}
                    </span>
                  </label>
                )}
              </div>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button type="button" onClick={() => setDeleteTarget(null)} className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs cursor-pointer">
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              {deleteDeps?.canArchive && (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await api.archiveCustomField(tenantId, deleteTarget.id);
                      onToast(isAr ? 'تمت أرشفة الحقل بأمان.' : 'Field archived safely.');
                      setDeleteTarget(null);
                      await onChanged();
                    } catch (err) {
                      onToast(err instanceof Error ? err.message : 'Archive failed.', 'err');
                    }
                  }}
                  className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                >
                  {isAr ? 'أرشفة بدلاً من الحذف' : 'Archive Instead'}
                </button>
              )}
              <button
                type="button"
                disabled={deleting || loadingDeps || !deleteDeps?.canHardDelete}
                onClick={handleConfirmDelete}
                className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-white cursor-pointer disabled:opacity-40"
                style={{ backgroundColor: 'var(--ar-danger)' }}
              >
                {isAr ? 'حذف نهائي' : 'Delete Permanently'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
