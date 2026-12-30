import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  Pencil,
  Plus,
  Share2,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type { Lang } from '../../lib/i18n.ts';
import {
  productivityApi,
  type SavedView,
  type SavedViewEntity,
  type SavedViewFilters,
} from '../../lib/productivityApi.ts';

interface SavedViewsBarProps {
  entity: SavedViewEntity;
  currentFilters: SavedViewFilters;
  lang: Lang;
  onApplyFilters: (filters: SavedViewFilters, view: SavedView | null) => void;
  onToast?: (msg: string, tone?: 'ok' | 'err') => void;
}

export function SavedViewsBar({
  entity,
  currentFilters,
  lang,
  onApplyFilters,
  onToast,
}: SavedViewsBarProps) {
  const isAr = lang === 'ar';
  const [views, setViews] = useState<SavedView[]>([]);
  const [activeViewId, setActiveViewId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editingView, setEditingView] = useState<SavedView | null>(null);
  const [nameInput, setNameInput] = useState('');
  const [sharedInput, setSharedInput] = useState(false);
  const [defaultInput, setDefaultInput] = useState(false);
  const [appliedDefault, setAppliedDefault] = useState(false);

  const loadViews = useCallback(async () => {
    try {
      const res = await productivityApi.listViews(entity);
      setViews(res.views || []);
      if (!appliedDefault) {
        const def = (res.views || []).find((v) => v.isDefault);
        if (def) {
          setActiveViewId(def.id);
          onApplyFilters(def.filters, def);
        }
        setAppliedDefault(true);
      }
    } catch {
      // ignore initial error
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entity, appliedDefault]);

  useEffect(() => {
    void loadViews();
  }, [loadViews]);

  const handleSaveNew = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nameInput.trim()) return;
    try {
      if (editingView) {
        const res = await productivityApi.updateView(entity, editingView.id, {
          name: nameInput.trim(),
          shared: sharedInput,
          isDefault: defaultInput,
          filters: currentFilters,
        });
        setViews((prev) => prev.map((v) => (v.id === res.view.id ? res.view : v)));
        setEditingView(null);
        onToast?.(isAr ? 'تم تحديث العرض المحفوظ.' : 'Saved view updated.');
      } else {
        const res = await productivityApi.createView(entity, {
          name: nameInput.trim(),
          shared: sharedInput,
          isDefault: defaultInput,
          filters: currentFilters,
        });
        setViews((prev) => [...prev, res.view]);
        setActiveViewId(res.view.id);
        onToast?.(isAr ? 'تم حفظ العرض بنجاح.' : 'Saved view created.');
      }
      setNameInput('');
      setSharedInput(false);
      setDefaultInput(false);
      setCreating(false);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to save view.', 'err');
    }
  };

  const handleDelete = async (view: SavedView) => {
    try {
      await productivityApi.deleteView(entity, view.id);
      setViews((prev) => prev.filter((v) => v.id !== view.id));
      if (activeViewId === view.id) {
        setActiveViewId(null);
        onApplyFilters({}, null);
      }
      onToast?.(isAr ? 'تم حذف العرض المحفوظ.' : 'Saved view deleted.');
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to delete view.', 'err');
    }
  };

  const handleReorder = async (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= views.length) return;
    const copy = [...views];
    const [moved] = copy.splice(index, 1);
    copy.splice(target, 0, moved);
    setViews(copy);
    try {
      const res = await productivityApi.reorderViews(
        entity,
        copy.map((v) => v.id)
      );
      setViews(res.views);
    } catch {
      void loadViews();
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        onClick={() => {
          setActiveViewId(null);
          onApplyFilters({}, null);
        }}
        className="px-2.5 py-1 rounded-lg text-[11px] font-semibold border flex items-center gap-1 cursor-pointer"
        style={
          activeViewId === null
            ? {
                backgroundColor: 'var(--ar-primary-soft)',
                borderColor: 'var(--ar-primary)',
                color: 'var(--ar-primary-ink)',
              }
            : {
                backgroundColor: 'var(--ar-surface)',
                borderColor: 'var(--ar-border-subtle)',
                color: 'var(--ar-text-secondary)',
              }
        }
      >
        <Bookmark className="w-3 h-3" />
        <span>{isAr ? 'الكل' : 'All'}</span>
      </button>

      {views.map((v, idx) => {
        const active = activeViewId === v.id;
        return (
          <div
            key={v.id}
            className="group inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px]"
            style={
              active
                ? {
                    backgroundColor: 'var(--ar-primary-soft)',
                    borderColor: 'var(--ar-primary)',
                    color: 'var(--ar-primary-ink)',
                  }
                : {
                    backgroundColor: 'var(--ar-surface)',
                    borderColor: 'var(--ar-border-subtle)',
                    color: 'var(--ar-text-secondary)',
                  }
            }
          >
            <button
              type="button"
              onClick={() => {
                setActiveViewId(v.id);
                onApplyFilters(v.filters, v);
              }}
              className="flex items-center gap-1 font-semibold cursor-pointer"
            >
              {v.isDefault && <Star className="w-3 h-3 fill-current" />}
              {v.shared && <Share2 className="w-2.5 h-2.5 opacity-75" />}
              <span>{v.name}</span>
            </button>
            <span className="hidden group-hover:inline-flex items-center gap-0.5 ms-1">
              {idx > 0 && (
                <button
                  type="button"
                  onClick={() => void handleReorder(idx, -1)}
                  className="p-0.5 cursor-pointer opacity-70 hover:opacity-100"
                  title={isAr ? 'تحريك لليسار' : 'Move earlier'}
                >
                  {isAr ? <ArrowRight className="w-2.5 h-2.5" /> : <ArrowLeft className="w-2.5 h-2.5" />}
                </button>
              )}
              {idx < views.length - 1 && (
                <button
                  type="button"
                  onClick={() => void handleReorder(idx, 1)}
                  className="p-0.5 cursor-pointer opacity-70 hover:opacity-100"
                  title={isAr ? 'تحريك لليمين' : 'Move later'}
                >
                  {isAr ? <ArrowLeft className="w-2.5 h-2.5" /> : <ArrowRight className="w-2.5 h-2.5" />}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setEditingView(v);
                  setNameInput(v.name);
                  setSharedInput(v.shared);
                  setDefaultInput(v.isDefault);
                  setCreating(true);
                }}
                className="p-0.5 cursor-pointer opacity-70 hover:opacity-100"
                title={isAr ? 'تعديل' : 'Edit view'}
              >
                <Pencil className="w-2.5 h-2.5" />
              </button>
              <button
                type="button"
                onClick={() => void handleDelete(v)}
                className="p-0.5 cursor-pointer opacity-70 hover:opacity-100"
                style={{ color: 'var(--ar-danger)' }}
                title={isAr ? 'حذف' : 'Delete view'}
              >
                <Trash2 className="w-2.5 h-2.5" />
              </button>
            </span>
          </div>
        );
      })}

      <button
        type="button"
        onClick={() => {
          setEditingView(null);
          setNameInput('');
          setSharedInput(false);
          setDefaultInput(false);
          setCreating(true);
        }}
        className="px-2.5 py-1 rounded-lg text-[11px] font-medium border border-dashed flex items-center gap-1 cursor-pointer hover:opacity-85"
        style={{
          borderColor: 'var(--ar-border)',
          color: 'var(--ar-text-muted)',
        }}
      >
        <Plus className="w-3 h-3" />
        <span>{isAr ? 'حفظ العرض' : 'Save view'}</span>
      </button>

      {creating && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(0,0,0,0.45)' }}
          onClick={() => setCreating(false)}
        >
          <form
            onSubmit={handleSaveNew}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border-[1.5px] p-4 space-y-3"
            style={{
              backgroundColor: 'var(--ar-surface)',
              borderColor: 'var(--ar-text)',
              boxShadow: '5px 5px 0 var(--marka-red)',
            }}
          >
            <div className="flex items-center justify-between">
              <h4 className="font-display text-sm font-bold" style={{ color: 'var(--ar-text)' }}>
                {editingView
                  ? isAr ? 'تعديل العرض المحفوظ' : 'Edit Saved View'
                  : isAr ? 'حفظ عرض جديد' : 'Create Saved View'}
              </h4>
              <button type="button" onClick={() => setCreating(false)} className="p-1 cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              type="text"
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              placeholder={isAr ? 'اسم العرض (مثال: عملاء VIP)' : 'View name (e.g., VIP Leads)'}
              className="ar-input w-full px-3 py-2 rounded-lg text-xs"
              autoFocus
            />
            <div className="space-y-2 text-xs">
              <label className="flex items-center gap-2 cursor-pointer" style={{ color: 'var(--ar-text)' }}>
                <input
                  type="checkbox"
                  checked={sharedInput}
                  onChange={(e) => setSharedInput(e.target.checked)}
                  className="accent-[var(--ar-primary)]"
                />
                <span>{isAr ? 'مشاركة مع أعضاء الفريق المصرح لهم' : 'Share with team members'}</span>
              </label>
              <label className="flex items-center gap-2 cursor-pointer" style={{ color: 'var(--ar-text)' }}>
                <input
                  type="checkbox"
                  checked={defaultInput}
                  onChange={(e) => setDefaultInput(e.target.checked)}
                  className="accent-[var(--ar-primary)]"
                />
                <span>{isAr ? 'تعيين كعرض افتراضي' : 'Set as my default view'}</span>
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setCreating(false)} className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs cursor-pointer">
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button type="submit" className="ar-btn-primary px-4 py-1.5 rounded-lg text-xs font-semibold cursor-pointer">
                {isAr ? 'حفظ' : 'Save'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
