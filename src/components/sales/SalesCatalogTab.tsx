import { useCallback, useEffect, useState } from 'react';
import { BookOpen, Image as ImageIcon, Package, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import type { SalesProduct, StorageFileRecord } from '../../types.ts';
import type { Lang } from '../../lib/i18n.ts';
import { salesApi } from '../../lib/salesApi.ts';
import { formatCurrency } from '../../lib/format.ts';
import { MarkaFilePickerModal } from '../storage/MarkaFilePickerModal.tsx';

interface SalesCatalogTabProps {
  tenantId: string;
  currency: string;
  lang: Lang;
  onToast?: (msg: string, tone?: 'ok' | 'err') => void;
}

export function SalesCatalogTab({ tenantId, currency, lang, onToast }: SalesCatalogTabProps) {
  const isAr = lang === 'ar';
  const [products, setProducts] = useState<SalesProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<SalesProduct | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);

  const [name, setName] = useState('');
  const [kind, setKind] = useState<'product' | 'service'>('service');
  const [price, setPrice] = useState('0');
  const [taxRate, setTaxRate] = useState('');
  const [sku, setSku] = useState('');
  const [category, setCategory] = useState('');
  const [description, setDescription] = useState('');
  const [imageUrl, setImageUrl] = useState('');
  const [storageFileId, setStorageFileId] = useState('');
  const [syncToKB, setSyncToKB] = useState(false);
  const [active, setActive] = useState(true);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await salesApi.listProducts({ search: search.trim() || undefined });
      setProducts(res.products);
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Failed to load catalog.', 'err');
    } finally {
      setLoading(false);
    }
  }, [search, onToast]);

  useEffect(() => {
    void load();
  }, [load]);

  function openCreate() {
    setEditing(null);
    setName('');
    setKind('service');
    setPrice('');
    setTaxRate('');
    setSku('');
    setCategory('');
    setDescription('');
    setImageUrl('');
    setStorageFileId('');
    setSyncToKB(false);
    setActive(true);
    setModalOpen(true);
  }

  function openEdit(p: SalesProduct) {
    setEditing(p);
    setName(p.name);
    setKind(p.kind);
    setPrice(String(p.price));
    setTaxRate(p.taxRate !== undefined ? String(p.taxRate) : '');
    setSku(p.sku || '');
    setCategory(p.category || '');
    setDescription(p.description || '');
    setImageUrl(p.imageUrl || '');
    setStorageFileId(p.storageFileId || '');
    setSyncToKB(Boolean(p.linkedKnowledgeDocId));
    setActive(p.active);
    setModalOpen(true);
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        kind,
        price: Number(price) || 0,
        currency,
        taxRate: taxRate === '' ? undefined : Number(taxRate) || 0,
        sku: sku.trim() || undefined,
        category: category.trim() || undefined,
        description: description.trim() || undefined,
        imageUrl: imageUrl.trim() || undefined,
        storageFileId: storageFileId || undefined,
        active,
        syncToKnowledgeBase: syncToKB,
      };
      if (editing) {
        await salesApi.updateProduct(editing.id, payload);
        onToast?.(isAr ? 'تم تحديث العنصر.' : 'Catalog item updated.', 'ok');
      } else {
        await salesApi.createProduct(payload);
        onToast?.(isAr ? 'تمت إضافة العنصر.' : 'Catalog item created.', 'ok');
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Save failed.', 'err');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    try {
      await salesApi.deleteProduct(id);
      onToast?.(isAr ? 'تم حذف العنصر.' : 'Deleted.', 'ok');
      await load();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : 'Delete failed.', 'err');
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-sm">
          <Search size={14} className="absolute top-1/2 -translate-y-1/2 start-3" style={{ color: 'var(--ar-text-muted)' }} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={isAr ? 'ابحث في المنتجات والخدمات...' : 'Search products & services...'}
            className="w-full ps-9 pe-3 py-2 rounded-lg border text-sm"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
          />
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-medium text-white cursor-pointer"
          style={{ backgroundColor: 'var(--ar-primary)' }}
        >
          <Plus size={15} />
          {isAr ? 'إضافة منتج / خدمة' : 'Add Product / Service'}
        </button>
      </div>

      {loading ? (
        <div className="py-12 text-center text-sm" style={{ color: 'var(--ar-text-muted)' }}>
          {isAr ? 'جاري التحميل...' : 'Loading catalog...'}
        </div>
      ) : products.length === 0 ? (
        <div
          className="rounded-xl border p-12 text-center space-y-2"
          style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
        >
          <Package size={28} className="mx-auto opacity-50" />
          <div className="text-sm font-medium">{isAr ? 'الكتالوج فارغ حالياً' : 'Your catalog is empty'}</div>
          <div className="text-xs">{isAr ? 'أضف منتجاتك أو خدماتك لاستخدامها في عروض الأسعار والفواتير.' : 'Add products or services to quickly build quotes and invoices.'}</div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {products.map((p) => (
            <div
              key={p.id}
              className="rounded-xl border p-4 flex flex-col justify-between gap-3"
              style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
            >
              <div className="flex items-start gap-3">
                {p.imageUrl ? (
                  <img src={p.imageUrl} alt={p.name} className="w-12 h-12 rounded-lg object-cover shrink-0 border" style={{ borderColor: 'var(--ar-border)' }} />
                ) : (
                  <div className="w-12 h-12 rounded-lg flex items-center justify-center shrink-0" style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-muted)' }}>
                    <Package size={18} />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-semibold truncate" style={{ color: 'var(--ar-text)' }}>{p.name}</span>
                    {p.linkedKnowledgeDocId && (
                      <span title={isAr ? 'مرتبط بقاعدة المعرفة' : 'Synced to AI Knowledge Base'} className="text-emerald-600 shrink-0">
                        <BookOpen size={12} />
                      </span>
                    )}
                  </div>
                  <div className="text-xs mt-0.5 capitalize" style={{ color: 'var(--ar-text-muted)' }}>
                    {p.kind}{p.category ? ` • ${p.category}` : ''}{p.sku ? ` • ${p.sku}` : ''}
                  </div>
                  {p.description && <p className="text-xs mt-1.5 line-clamp-2" style={{ color: 'var(--ar-text-muted)' }}>{p.description}</p>}
                </div>
              </div>
              <div className="flex items-center justify-between pt-2 border-t" style={{ borderColor: 'var(--ar-border)' }}>
                <div>
                  <span className="text-sm font-bold" style={{ color: 'var(--ar-text)' }}>{formatCurrency(p.price, p.currency)}</span>
                  {p.taxRate ? <span className="text-[11px] ms-1.5" style={{ color: 'var(--ar-text-muted)' }}>+{p.taxRate}%</span> : null}
                </div>
                <div className="flex items-center gap-1">
                  <button type="button" onClick={() => openEdit(p)} className="p-1.5 rounded-lg cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}>
                    <Pencil size={14} />
                  </button>
                  <button type="button" onClick={() => handleDelete(p.id)} className="p-1.5 rounded-lg cursor-pointer text-rose-500">
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {modalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleSave}
            className="w-full max-w-lg rounded-2xl border p-5 space-y-4 shadow-xl"
            style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold" style={{ color: 'var(--ar-text)' }}>
                {editing ? (isAr ? 'تعديل العنصر' : 'Edit Item') : isAr ? 'منتج / خدمة جديدة' : 'New Product / Service'}
              </h3>
              <button type="button" onClick={() => setModalOpen(false)} className="p-1 rounded-lg cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}>
                <X size={16} />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'الاسم' : 'Name'}</label>
                <input required value={name} onChange={(e) => setName(e.target.value)} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }} />
              </div>
              <div>
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'النوع' : 'Type'}</label>
                <select value={kind} onChange={(e) => setKind(e.target.value as 'product' | 'service')} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}>
                  <option value="service">{isAr ? 'خدمة' : 'Service'}</option>
                  <option value="product">{isAr ? 'منتج' : 'Product'}</option>
                </select>
              </div>
              <div>
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? `السعر (${currency})` : `Price (${currency})`}</label>
                <input required type="number" step="0.01" min="0" value={price} onChange={(e) => setPrice(e.target.value)} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }} />
              </div>
              <div>
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'الضريبة %' : 'Tax % (optional)'}</label>
                <input type="number" step="0.1" min="0" max="100" value={taxRate} onChange={(e) => setTaxRate(e.target.value)} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }} />
              </div>
              <div>
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'التصنيف' : 'Category'}</label>
                <input value={category} onChange={(e) => setCategory(e.target.value)} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }} />
              </div>
              <div className="sm:col-span-2">
                <label className="text-xs font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'الوصف' : 'Description'}</label>
                <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} className="w-full mt-1 px-3 py-2 rounded-lg border text-sm" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }} />
              </div>
              <div className="sm:col-span-2 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setPickerOpen(true)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer"
                  style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                >
                  <ImageIcon size={14} />
                  {imageUrl ? (isAr ? 'تغيير الصورة من التخزين' : 'Change image') : isAr ? 'اختيار صورة من التخزين' : 'Pick image from Storage'}
                </button>
                <label className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--ar-text)' }}>
                  <input type="checkbox" checked={syncToKB} onChange={(e) => setSyncToKB(e.target.checked)} />
                  {isAr ? 'مزامنة مع قاعدة معرفة الذكاء' : 'Sync to AI Knowledge Base'}
                </label>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setModalOpen(false)} className="px-3.5 py-2 rounded-lg border text-sm cursor-pointer" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}>
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button type="submit" disabled={saving} className="px-4 py-2 rounded-lg text-sm font-medium text-white cursor-pointer" style={{ backgroundColor: 'var(--ar-primary)' }}>
                {saving ? '...' : isAr ? 'حفظ' : 'Save'}
              </button>
            </div>
          </form>
        </div>
      )}

      {pickerOpen && (
        <MarkaFilePickerModal
          open={pickerOpen}
          language={lang}
          allowedCategories={['image']}
          multiple={false}
          onClose={() => setPickerOpen(false)}
          onSelect={(files: StorageFileRecord[]) => {
            const f = files[0];
            if (f) {
              setStorageFileId(f.id);
              setImageUrl(`/api/v1/storage/files/${encodeURIComponent(f.id)}/download`);
            }
            setPickerOpen(false);
          }}
        />
      )}
    </div>
  );
}
