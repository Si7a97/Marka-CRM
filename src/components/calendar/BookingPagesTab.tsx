import { useState } from 'react';
import {
  Copy,
  ExternalLink,
  Layers,
  Loader2,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { calendarApi } from '../../lib/calendarApi.ts';
import type { Lang } from '../../lib/i18n.ts';
import type {
  BookingCustomField,
  BookingCustomFieldType,
  BookingPage,
  BookingService,
  MarkaCalendar,
} from '../../types.ts';

interface BookingPagesTabProps {
  lang: Lang;
  pages: BookingPage[];
  calendars: MarkaCalendar[];
  services: BookingService[];
  onRefresh: () => Promise<void>;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

function emptyPageDraft(defaultCalId: string, lang: Lang): Partial<BookingPage> {
  return {
    title: '',
    subtitle: '',
    description: '',
    slug: '',
    calendarId: defaultCalId,
    serviceIds: [],
    status: 'draft',
    timezone: 'Africa/Cairo',
    language: lang,
    branding: {
      primaryColor: '#F4B731',
      companyDisplayName: '',
      logoUrl: '',
      coverImageUrl: '',
      welcomeMessage: '',
      confirmationMessage: '',
    },
    customFields: [],
    policies: {
      cancellationNoticeHours: 24,
      rescheduleAllowed: true,
      cancelAllowed: true,
      requireConfirmation: false,
      consentRequired: true,
      consentLabel: '',
      spamHoneypotEnabled: true,
      cancellationPolicyText: '',
      autoCreateGoogleEvent: true,
      autoCreateMeetLink: true,
    },
  };
}

export function BookingPagesTab({
  lang,
  pages,
  calendars,
  services,
  onRefresh,
  onToast,
}: BookingPagesTabProps) {
  const isAr = lang === 'ar';
  const [editing, setEditing] = useState<Partial<BookingPage> | null>(null);
  const [saving, setSaving] = useState(false);

  function buildPublicUrl(page: BookingPage): string {
    return `${window.location.origin}/book/${encodeURIComponent(page.tenantSlug)}/${encodeURIComponent(page.slug)}`;
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!editing?.title?.trim() || !editing.calendarId) return;
    setSaving(true);
    try {
      if (editing.id) {
        await calendarApi.updateBookingPage(editing.id, editing);
        onToast(isAr ? 'تم تحديث صفحة الحجز.' : 'Booking page updated.', 'ok');
      } else {
        await calendarApi.createBookingPage(editing);
        onToast(isAr ? 'تم إنشاء صفحة الحجز.' : 'Booking page created.', 'ok');
      }
      setEditing(null);
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Save failed.', 'err');
    } finally {
      setSaving(false);
    }
  }

  async function handleDuplicate(id: string) {
    try {
      await calendarApi.duplicateBookingPage(id);
      onToast(isAr ? 'تم نسخ صفحة الحجز.' : 'Booking page duplicated.', 'ok');
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Duplicate failed.', 'err');
    }
  }

  async function handleDelete(id: string) {
    try {
      await calendarApi.deleteBookingPage(id);
      onToast(isAr ? 'تم حذف صفحة الحجز.' : 'Booking page deleted.', 'ok');
      await onRefresh();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Delete failed.', 'err');
    }
  }

  function addCustomField() {
    if (!editing) return;
    const f: BookingCustomField = {
      id: `cf_${Date.now()}`,
      key: `field_${(editing.customFields?.length || 0) + 1}`,
      label: '',
      type: 'text',
      required: false,
      placeholder: '',
    };
    setEditing({ ...editing, customFields: [...(editing.customFields || []), f] });
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-display">{isAr ? 'صفحات الحجز العامة' : 'Public Booking Pages'}</h2>
          <p className="text-xs" style={{ color: 'var(--ar-text-secondary)' }}>
            {isAr
              ? 'روابط حجز مخصصة بهوية الشركة مع حقول إضافية وسياسات إلغاء.'
              : 'Shareable tenant-branded scheduling pages with custom fields and policies.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setEditing(emptyPageDraft(calendars[0]?.id || '', lang))}
          className="ar-btn-primary rounded-lg px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>{isAr ? 'صفحة حجز جديدة' : 'New Booking Page'}</span>
        </button>
      </div>

      {pages.length === 0 && !editing && (
        <div className="ar-card rounded-xl p-10 text-center space-y-2">
          <p className="text-sm font-medium">{isAr ? 'لا توجد صفحات حجز بعد.' : 'No booking pages yet.'}</p>
          <p className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr ? 'أنشئ أول صفحة حجز لمشاركتها مع العملاء.' : 'Create your first booking page to start accepting appointments.'}
          </p>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {pages.map((page) => {
          const url = buildPublicUrl(page);
          return (
            <div key={page.id} className="ar-card rounded-xl p-5 flex flex-col justify-between gap-4">
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: page.branding.primaryColor || '#F4B731' }}
                      />
                      <h3 className="text-base font-display truncate">{page.title}</h3>
                    </div>
                    <p className="text-[11px] font-mono truncate mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                      /book/{page.tenantSlug}/{page.slug}
                    </p>
                  </div>
                  <span
                    className="text-[11px] font-semibold uppercase tracking-wider shrink-0"
                    style={{ color: page.status === 'published' ? 'var(--ar-success)' : 'var(--ar-text-muted)' }}
                  >
                    {page.status}
                  </span>
                </div>
                {page.description && (
                  <p className="text-xs line-clamp-2" style={{ color: 'var(--ar-text-secondary)' }}>
                    {page.description}
                  </p>
                )}
                <div className="text-xs tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                  {page.totalBookings} {isAr ? 'حجز' : 'bookings'} · {page.timezone} · {page.language.toUpperCase()}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-3 border-t" style={{ borderColor: 'var(--ar-border)' }}>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(url);
                    onToast(isAr ? 'تم نسخ رابط الحجز.' : 'Booking URL copied.', 'ok');
                  }}
                  className="ar-btn-secondary rounded-lg px-2.5 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer"
                >
                  <Copy className="w-3 h-3" />
                  <span>{isAr ? 'نسخ الرابط' : 'Copy Link'}</span>
                </button>
                <a
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ar-btn-secondary rounded-lg px-2.5 py-1.5 text-xs inline-flex items-center gap-1"
                >
                  <ExternalLink className="w-3 h-3" />
                  <span>{isAr ? 'معاينة' : 'Open'}</span>
                </a>
                <button
                  type="button"
                  onClick={() => setEditing(structuredClone(page))}
                  className="ar-btn-secondary rounded-lg px-2.5 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer"
                >
                  <Pencil className="w-3 h-3" />
                  <span>{isAr ? 'تعديل' : 'Edit'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDuplicate(page.id)}
                  className="ar-btn-secondary rounded-lg px-2.5 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer"
                  aria-label="Duplicate"
                >
                  <Layers className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => handleDelete(page.id)}
                  className="p-1.5 rounded-lg cursor-pointer hover:opacity-75 ms-auto"
                  style={{ color: 'var(--ar-accent)' }}
                  aria-label="Delete booking page"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Booking Page Editor Modal */}
      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <form
            onSubmit={handleSave}
            className="ar-card rounded-2xl w-full max-w-2xl max-h-[90vh] overflow-y-auto p-6 space-y-5"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-xl font-display">
                {editing.id
                  ? isAr ? 'تعديل صفحة الحجز' : 'Edit Booking Page'
                  : isAr ? 'إنشاء صفحة حجز' : 'New Booking Page'}
              </h3>
              <button type="button" onClick={() => setEditing(null)} className="p-1 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="block text-xs mb-1">{isAr ? 'عنوان الصفحة *' : 'Title *'}</label>
                <input
                  type="text"
                  required
                  value={editing.title || ''}
                  onChange={(e) => setEditing({ ...editing, title: e.target.value })}
                  className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs mb-1">{isAr ? 'الرابط المختصر (Slug)' : 'URL Slug'}</label>
                <input
                  type="text"
                  value={editing.slug || ''}
                  onChange={(e) => setEditing({ ...editing, slug: e.target.value })}
                  placeholder="consultation"
                  dir="ltr"
                  className="ar-input w-full rounded-lg px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs mb-1">{isAr ? 'التقويم' : 'Calendar'}</label>
                <select
                  value={editing.calendarId || ''}
                  onChange={(e) => setEditing({ ...editing, calendarId: e.target.value })}
                  className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                >
                  {calendars.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs mb-1">{isAr ? 'الحالة' : 'Status'}</label>
                  <select
                    value={editing.status || 'draft'}
                    onChange={(e) => setEditing({ ...editing, status: e.target.value as 'draft' | 'published' })}
                    className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                  >
                    <option value="draft">{isAr ? 'مسودة' : 'Draft'}</option>
                    <option value="published">{isAr ? 'منشورة' : 'Published'}</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs mb-1">{isAr ? 'اللغة' : 'Language'}</label>
                  <select
                    value={editing.language || 'en'}
                    onChange={(e) => setEditing({ ...editing, language: e.target.value as 'en' | 'ar' })}
                    className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                  >
                    <option value="en">English</option>
                    <option value="ar">العربية</option>
                  </select>
                </div>
              </div>
            </div>

            {/* Services selector */}
            <div className="space-y-1.5">
              <label className="block text-xs font-medium">{isAr ? 'الخدمات المعروضة' : 'Included Services'}</label>
              <div className="flex flex-wrap gap-2">
                {services.filter((s) => s.active).map((svc) => {
                  const selected = (editing.serviceIds || []).includes(svc.id);
                  return (
                    <label
                      key={svc.id}
                      className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs cursor-pointer"
                      style={{
                        borderColor: selected ? 'var(--ar-primary)' : 'var(--ar-border)',
                        backgroundColor: selected ? 'var(--ar-primary-soft)' : 'var(--ar-surface)',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={(e) => {
                          const cur = editing.serviceIds || [];
                          setEditing({
                            ...editing,
                            serviceIds: e.target.checked
                              ? [...cur, svc.id]
                              : cur.filter((id) => id !== svc.id),
                          });
                        }}
                      />
                      <span>{svc.name} ({svc.durationMinutes}m)</span>
                    </label>
                  );
                })}
              </div>
            </div>

            {/* Branding */}
            <div className="space-y-3 pt-2 border-t" style={{ borderColor: 'var(--ar-border)' }}>
              <h4 className="text-sm font-semibold">{isAr ? 'الهوية البصرية للعميل' : 'Tenant Branding'}</h4>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs mb-1">{isAr ? 'اللون الأساسي' : 'Primary Color'}</label>
                  <input
                    type="color"
                    value={editing.branding?.primaryColor || '#F4B731'}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        branding: { ...(editing.branding || { primaryColor: '#F4B731' }), primaryColor: e.target.value },
                      })
                    }
                    className="h-9 w-full rounded-lg cursor-pointer"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs mb-1">{isAr ? 'رابط الشعار (اختياري)' : 'Logo URL (optional)'}</label>
                  <input
                    type="url"
                    dir="ltr"
                    value={editing.branding?.logoUrl || ''}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        branding: { ...(editing.branding || { primaryColor: '#F4B731' }), logoUrl: e.target.value },
                      })
                    }
                    className="ar-input w-full rounded-lg px-3 py-2 text-xs"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs mb-1">{isAr ? 'رسالة الترحيب' : 'Welcome Message'}</label>
                  <textarea
                    rows={2}
                    value={editing.branding?.welcomeMessage || ''}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        branding: { ...(editing.branding || { primaryColor: '#F4B731' }), welcomeMessage: e.target.value },
                      })
                    }
                    className="ar-input w-full rounded-lg px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs mb-1">{isAr ? 'رسالة التأكيد' : 'Confirmation Message'}</label>
                  <textarea
                    rows={2}
                    value={editing.branding?.confirmationMessage || ''}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        branding: { ...(editing.branding || { primaryColor: '#F4B731' }), confirmationMessage: e.target.value },
                      })
                    }
                    className="ar-input w-full rounded-lg px-3 py-2 text-xs"
                  />
                </div>
              </div>
            </div>

            {/* Custom Fields */}
            <div className="space-y-2.5 pt-2 border-t" style={{ borderColor: 'var(--ar-border)' }}>
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold">{isAr ? 'حقول النموذج الإضافية' : 'Custom Form Fields'}</h4>
                <button
                  type="button"
                  onClick={addCustomField}
                  className="ar-btn-secondary rounded-lg px-2.5 py-1 text-xs inline-flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3 h-3" />
                  <span>{isAr ? 'إضافة حقل' : 'Add Field'}</span>
                </button>
              </div>
              {(editing.customFields || []).map((cf, idx) => (
                <div key={cf.id} className="grid grid-cols-12 gap-2 items-center">
                  <input
                    type="text"
                    placeholder={isAr ? 'اسم الحقل' : 'Label'}
                    value={cf.label}
                    onChange={(e) => {
                      const next = [...(editing.customFields || [])];
                      next[idx] = { ...cf, label: e.target.value };
                      setEditing({ ...editing, customFields: next });
                    }}
                    className="ar-input col-span-5 rounded-lg px-2.5 py-1.5 text-xs"
                  />
                  <select
                    value={cf.type}
                    onChange={(e) => {
                      const next = [...(editing.customFields || [])];
                      next[idx] = { ...cf, type: e.target.value as BookingCustomFieldType };
                      setEditing({ ...editing, customFields: next });
                    }}
                    className="ar-input col-span-4 rounded-lg px-2 py-1.5 text-xs"
                  >
                    <option value="text">Text</option>
                    <option value="textarea">Textarea</option>
                    <option value="email">Email</option>
                    <option value="phone">Phone</option>
                    <option value="number">Number</option>
                    <option value="dropdown">Dropdown</option>
                    <option value="checkbox">Checkbox</option>
                    <option value="date">Date</option>
                  </select>
                  <label className="col-span-2 flex items-center gap-1 text-[11px] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={cf.required}
                      onChange={(e) => {
                        const next = [...(editing.customFields || [])];
                        next[idx] = { ...cf, required: e.target.checked };
                        setEditing({ ...editing, customFields: next });
                      }}
                    />
                    {isAr ? 'مطلوب' : 'Req'}
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setEditing({
                        ...editing,
                        customFields: (editing.customFields || []).filter((x) => x.id !== cf.id),
                      })
                    }
                    className="col-span-1 p-1 cursor-pointer"
                    style={{ color: 'var(--ar-accent)' }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>

            {/* Policies */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2 border-t text-xs" style={{ borderColor: 'var(--ar-border)' }}>
              {[
                { key: 'rescheduleAllowed', label: isAr ? 'السماح بالتعديل' : 'Allow Reschedule' },
                { key: 'cancelAllowed', label: isAr ? 'السماح بالإلغاء' : 'Allow Cancel' },
                { key: 'requireConfirmation', label: isAr ? 'يتطلب موافقة' : 'Require Approval' },
                { key: 'autoCreateMeetLink', label: isAr ? 'رابط Google Meet' : 'Auto Meet Link' },
              ].map((item) => (
                <label key={item.key} className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean((editing.policies as Record<string, unknown> | undefined)?.[item.key])}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        policies: {
                          ...editing.policies!,
                          [item.key]: e.target.checked,
                        },
                      })
                    }
                  />
                  <span>{item.label}</span>
                </label>
              ))}
            </div>

            <div className="flex justify-end gap-2 pt-3 border-t" style={{ borderColor: 'var(--ar-border)' }}>
              <button
                type="button"
                onClick={() => setEditing(null)}
                className="ar-btn-secondary rounded-lg px-4 py-2 text-xs cursor-pointer"
              >
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={saving}
                className="ar-btn-primary rounded-lg px-5 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{isAr ? 'حفظ' : 'Save'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
