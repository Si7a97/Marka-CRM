import { useEffect, useState, type FormEvent } from 'react';
import { HardDrive, Loader2, MessageSquareQuote, Paperclip, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import type { Snippet, StorageFileRecord } from '../types.ts';
import { api } from '../lib/api.ts';
import { formatRelativeTime, isArabicText } from '../lib/format.ts';
import type { Lang } from '../lib/i18n.ts';
import { MarkaFilePickerModal } from './storage/MarkaFilePickerModal.tsx';

interface SnippetsSettingsPanelProps {
  tenantId: string;
  lang: Lang;
  canManage: boolean;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

export function SnippetsSettingsPanel({ tenantId, lang, canManage, onToast }: SnippetsSettingsPanelProps) {
  const isAr = lang === 'ar';
  const [snippets, setSnippets] = useState<Snippet[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState<Snippet | null>(null);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('');
  const [content, setContent] = useState('');
  const [attachmentFileIds, setAttachmentFileIds] = useState<string[]>([]);
  const [storagePickerOpen, setStoragePickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  async function loadSnippets() {
    setLoading(true);
    try {
      const res = await api.getSnippets(tenantId);
      setSnippets(res.snippets);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load snippets.', 'err');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadSnippets();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId]);

  function openNew() {
    setEditing(null);
    setTitle('');
    setCategory('');
    setContent('');
    setAttachmentFileIds([]);
    setShowForm(true);
  }

  function openEdit(s: Snippet) {
    setEditing(s);
    setTitle(s.title);
    setCategory(s.category || '');
    setContent(s.content);
    setAttachmentFileIds(s.attachmentFileIds || []);
    setShowForm(true);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (!title.trim() || !content.trim()) return;
    setSaving(true);
    try {
      if (editing) {
        const res = await api.updateSnippet(tenantId, editing.id, {
          title: title.trim(),
          category: category.trim() || undefined,
          content: content.trim(),
          attachmentFileIds,
        });
        setSnippets((prev) => prev.map((s) => (s.id === res.snippet.id ? res.snippet : s)));
        onToast(isAr ? 'تم تحديث القالب السريع.' : 'Snippet updated.');
      } else {
        const res = await api.createSnippet(tenantId, {
          title: title.trim(),
          category: category.trim() || undefined,
          content: content.trim(),
          attachmentFileIds: attachmentFileIds.length ? attachmentFileIds : undefined,
        });
        setSnippets((prev) => [res.snippet, ...prev]);
        onToast(isAr ? 'تم إضافة القالب السريع.' : 'Snippet created.');
      }
      setShowForm(false);
      setEditing(null);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save snippet.', 'err');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(s: Snippet) {
    try {
      await api.deleteSnippet(tenantId, s.id);
      setSnippets((prev) => prev.filter((item) => item.id !== s.id));
      onToast(isAr ? 'تم حذف القالب السريع.' : 'Snippet deleted.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to delete snippet.', 'err');
    }
  }

  const filtered = snippets.filter((s) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      s.title.toLowerCase().includes(q) ||
      s.content.toLowerCase().includes(q) ||
      (s.category || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="ar-surface rounded-xl p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div
            className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0"
            style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
          >
            <MessageSquareQuote className="w-5 h-5" />
          </div>
          <div>
            <h2 className="font-display font-semibold text-base" style={{ color: 'var(--ar-text)' }}>
              {isAr ? 'القوالب السريعة (Snippets)' : 'CRM Message Snippets'}
            </h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr
                ? 'ردود جاهزة قابلة للتعديل داخل هذا البيزنس فقط لاستخدامها بسرعة في المحادثات (ليست قوالب واتساب المعتمدة).'
                : 'Reusable, editable CRM reply templates scoped exclusively to this business workspace (not WhatsApp-approved templates).'}
            </p>
          </div>
        </div>

        {canManage && (
          <button
            type="button"
            onClick={openNew}
            className="ar-btn-primary flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{isAr ? 'إضافة قالب' : 'New Snippet'}</span>
          </button>
        )}
      </div>

      <div className="relative max-w-sm">
        <Search className="w-3.5 h-3.5 absolute start-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--ar-text-muted)' }} />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={isAr ? 'ابحث في القوالب...' : 'Search snippets...'}
          className="ar-input w-full rounded-lg ps-9 pe-3 py-2 text-xs"
        />
      </div>

      {showForm && canManage && (
        <form
          onSubmit={handleSave}
          className="rounded-xl border p-4 space-y-3"
          style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)' }}
        >
          <div className="flex items-center justify-between">
            <h3 className="font-display font-semibold text-xs" style={{ color: 'var(--ar-text)' }}>
              {editing ? (isAr ? 'تعديل القالب' : 'Edit Snippet') : isAr ? 'إنشاء قالب جديد' : 'Create New Snippet'}
            </h3>
            <button type="button" onClick={() => setShowForm(false)} className="cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}>
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr ? 'العنوان *' : 'Title *'}
              </label>
              <input
                required
                maxLength={80}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={isAr ? 'مثال: ترحيب عميل جديد' : 'e.g. Welcome greeting'}
                className="ar-input w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr ? 'التصنيف (اختياري)' : 'Category (optional)'}
              </label>
              <input
                maxLength={40}
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                placeholder={isAr ? 'مبيعات / دعم فني' : 'Sales / Support'}
                className="ar-input w-full rounded-lg px-3 py-2 text-xs"
              />
            </div>
          </div>
          <div>
            <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
              {isAr ? 'نص القالب *' : 'Message Content *'}
            </label>
            <textarea
              required
              rows={4}
              maxLength={4000}
              dir={isArabicText(content) ? 'rtl' : 'ltr'}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder={isAr ? 'أهلاً بك، يسعدنا مساعدتك...' : 'Hello! How can we help you today?'}
              className="ar-input w-full rounded-lg px-3 py-2 text-xs resize-none"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setStoragePickerOpen(true)}
                className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <HardDrive className="w-3.5 h-3.5" />
                <span>{isAr ? 'إرفاق من التخزين' : 'Attach from Storage'}</span>
              </button>
              {attachmentFileIds.length > 0 && (
                <span className="inline-flex items-center gap-1 text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                  <Paperclip className="w-3 h-3" />
                  {attachmentFileIds.length} {isAr ? 'ملف مرفق' : 'file(s) linked'}
                  <button
                    type="button"
                    onClick={() => setAttachmentFileIds([])}
                    className="ms-1 underline cursor-pointer"
                  >
                    {isAr ? 'مسح' : 'Clear'}
                  </button>
                </span>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowForm(false)} className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs cursor-pointer">
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button type="submit" disabled={saving} className="ar-btn-primary px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer flex items-center gap-1.5">
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{editing ? (isAr ? 'حفظ التعديلات' : 'Save Changes') : isAr ? 'إضافة القالب' : 'Add Snippet'}</span>
              </button>
            </div>
          </div>
        </form>
      )}

      {loading ? (
        <div className="py-10 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
          {isAr ? 'جاري تحميل القوالب...' : 'Loading snippets...'}
        </div>
      ) : filtered.length === 0 ? (
        <div className="py-10 text-center text-xs rounded-xl border border-dashed" style={{ color: 'var(--ar-text-muted)', borderColor: 'var(--ar-border)' }}>
          {isAr
            ? 'لا توجد قوالب سريعة بعد. أضف أول قالب لاستخدامه في المحادثات.'
            : 'No snippets yet. Add your first snippet to speed up replies in Conversations.'}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {filtered.map((s) => (
            <div
              key={s.id}
              className="rounded-xl border p-4 flex flex-col gap-2"
              style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-sm font-semibold truncate" style={{ color: 'var(--ar-text)' }}>
                    {s.title}
                  </div>
                  <div className="text-[11px] mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                    {s.category ? `${s.category} · ` : ''}
                    {s.createdByName} · {formatRelativeTime(s.updatedAt)}
                  </div>
                </div>
                {canManage && (
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => openEdit(s)}
                      className="p-1.5 rounded-md hover:opacity-75 cursor-pointer"
                      style={{ color: 'var(--ar-text-secondary)' }}
                      aria-label="Edit snippet"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(s)}
                      className="p-1.5 rounded-md hover:opacity-75 cursor-pointer"
                      style={{ color: 'var(--ar-danger)' }}
                      aria-label="Delete snippet"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
              <p
                dir={isArabicText(s.content) ? 'rtl' : 'ltr'}
                className="text-xs whitespace-pre-wrap leading-relaxed line-clamp-4"
                style={{ color: 'var(--ar-text-secondary)' }}
              >
                {s.content}
              </p>
              {s.attachmentFileIds && s.attachmentFileIds.length > 0 && (
                <div className="inline-flex items-center gap-1 text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                  <Paperclip className="w-3 h-3" />
                  <span>{s.attachmentFileIds.length} {isAr ? 'ملف من التخزين' : 'Storage attachment(s)'}</span>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <MarkaFilePickerModal
        open={storagePickerOpen}
        onClose={() => setStoragePickerOpen(false)}
        multiple
        maxSelect={10}
        language={lang}
        title={isAr ? 'ربط ملفات بالقالب السريع' : 'Attach Storage Files to Snippet'}
        onSelect={(picked: StorageFileRecord[]) => {
          setAttachmentFileIds((prev) => Array.from(new Set([...prev, ...picked.map((f) => f.id)])).slice(0, 10));
        }}
      />
    </div>
  );
}
