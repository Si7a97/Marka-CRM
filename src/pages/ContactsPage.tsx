import { useEffect, useMemo, useState } from 'react';
import { Download, FileSpreadsheet, Plus, RefreshCw, Search, Trash2, UploadCloud, Users, X } from 'lucide-react';
import type { Contact, CustomField, Opportunity, Pipeline, Tag, TeamUser } from '../types.ts';
import { calendarApi } from '../lib/calendarApi.ts';
import { formatRelativeTime } from '../lib/format.ts';
import { t, type Lang } from '../lib/i18n.ts';
import { productivityApi, type SavedViewFilters } from '../lib/productivityApi.ts';
import { Avatar } from '../components/Avatar.tsx';
import { ContactSidePanel } from '../components/ContactSidePanel.tsx';
import { GoogleContactsModal } from '../components/GoogleContactsModal.tsx';
import { ContextualTipBanner } from '../components/productivity/ContextualHelp.tsx';
import { SavedViewsBar } from '../components/productivity/SavedViewsBar.tsx';
import { BulkActionsBar, type BulkActionControl } from '../components/productivity/BulkActionsBar.tsx';
import { SmartEmptyState } from '../components/productivity/SmartEmptyState.tsx';
import { ImportAssistantModal } from '../components/productivity/ImportAssistantModal.tsx';

interface ContactsPageProps {
  contacts: Contact[];
  tags: Tag[];
  customFields: CustomField[];
  pipelines: Pipeline[];
  users: TeamUser[];
  opportunities: Opportunity[];
  currency: string;
  lang: Lang;
  onCreateContact: (data: Partial<Contact>) => Promise<void>;
  onUpdateContact: (id: string, data: Partial<Contact>) => Promise<void>;
  onDeleteContact: (id: string) => Promise<void>;
  onExtractContactAI: (id: string) => Promise<string[]>;
  onCreateCustomField: (body: Partial<CustomField>) => Promise<void>;
  onCreateTag: (name: string, color: string) => Promise<void>;
  onCreateOpportunity: (body: Partial<Opportunity>) => Promise<void>;
  onUpdateOpportunity: (id: string, body: Partial<Opportunity>) => Promise<void>;
  onDeleteOpportunity: (id: string) => Promise<void>;
  onOpenChatForContact: (contactId: string) => void;
  onContactMerged?: () => void;
  initialSelectedContactId?: string | null;
  onClearInitialContact?: () => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

export function ContactsPage({
  contacts,
  tags,
  customFields,
  pipelines,
  users,
  opportunities,
  currency,
  lang,
  onCreateContact,
  onUpdateContact,
  onDeleteContact,
  onExtractContactAI,
  onCreateCustomField,
  onCreateTag,
  onCreateOpportunity,
  onUpdateOpportunity,
  onDeleteOpportunity,
  onOpenChatForContact,
  onContactMerged,
  initialSelectedContactId,
  onClearInitialContact,
  onToast,
}: ContactsPageProps) {
  const isAr = lang === 'ar';
  const [query, setQuery] = useState('');
  const [tagFilter, setTagFilter] = useState('all');
  const [assignedFilter, setAssignedFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkAssignee, setBulkAssignee] = useState('');
  const [bulkTag, setBulkTag] = useState('');
  const [bulkStatus, setBulkStatus] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showGoogleModal, setShowGoogleModal] = useState(false);
  const [confirmPushContact, setConfirmPushContact] = useState<Contact | null>(null);
  const [pushingGoogle, setPushingGoogle] = useState(false);

  useEffect(() => {
    if (initialSelectedContactId) {
      setSelectedId(initialSelectedContactId);
      onClearInitialContact?.();
    }
  }, [initialSelectedContactId, onClearInitialContact]);

  const [formName, setFormName] = useState('');
  const [formWaName, setFormWaName] = useState('');
  const [formPhone, setFormPhone] = useState('');
  const [formEmail, setFormEmail] = useState('');
  const [formCompany, setFormCompany] = useState('');
  const [formCity, setFormCity] = useState('');
  const [formBudget, setFormBudget] = useState('');
  const [formSource, setFormSource] = useState('Private WhatsApp');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  const filtered = useMemo(() => {
    return contacts.filter((c) => {
      const q = query.trim().toLowerCase();
      const matchesQ =
        !q ||
        c.name.toLowerCase().includes(q) ||
        (c.whatsappName || '').toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        (c.company || '').toLowerCase().includes(q) ||
        (c.email || '').toLowerCase().includes(q) ||
        (c.city || '').toLowerCase().includes(q);
      const matchesTag = tagFilter === 'all' || c.tags.includes(tagFilter);
      const matchesAssignee =
        assignedFilter === 'all' ||
        (assignedFilter === 'unassigned' ? !c.assignedUserId : c.assignedUserId === assignedFilter);
      const matchesStatus = statusFilter === 'all' || (c.leadStatus || 'new') === statusFilter;
      return matchesQ && matchesTag && matchesAssignee && matchesStatus;
    });
  }, [contacts, query, tagFilter, assignedFilter, statusFilter]);

  const currentFilters: SavedViewFilters = useMemo(
    () => ({
      search: query || undefined,
      tag: tagFilter !== 'all' ? tagFilter : undefined,
      assignedUserId: assignedFilter !== 'all' ? assignedFilter : undefined,
      status: statusFilter !== 'all' ? statusFilter : undefined,
    }),
    [query, tagFilter, assignedFilter, statusFilter]
  );

  const allPageSelected =
    filtered.length > 0 && filtered.every((c) => selectedIds.includes(c.id));

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const bulkActions: BulkActionControl[] = [
    ...(bulkAssignee
      ? [
          {
            id: 'assign',
            labelEn: 'Assign',
            labelAr: 'إسناد',
            onExecute: () =>
              productivityApi.bulkContacts(selectedIds, 'assign', {
                assignedUserId: bulkAssignee === '__none__' ? null : bulkAssignee,
              }),
          },
        ]
      : []),
    ...(bulkTag
      ? [
          {
            id: 'add_tag',
            labelEn: 'Add Tag',
            labelAr: 'إضافة تاج',
            onExecute: () => productivityApi.bulkContacts(selectedIds, 'add_tag', { tag: bulkTag }),
          },
          {
            id: 'remove_tag',
            labelEn: 'Remove Tag',
            labelAr: 'إزالة تاج',
            onExecute: () => productivityApi.bulkContacts(selectedIds, 'remove_tag', { tag: bulkTag }),
          },
        ]
      : []),
    ...(bulkStatus
      ? [
          {
            id: 'update_status',
            labelEn: 'Set Status',
            labelAr: 'تغيير الحالة',
            onExecute: () =>
              productivityApi.bulkContacts(selectedIds, 'update_status', { leadStatus: bulkStatus }),
          },
        ]
      : []),
    {
      id: 'delete',
      labelEn: 'Delete',
      labelAr: 'حذف',
      destructive: true,
      onExecute: () => productivityApi.bulkContacts(selectedIds, 'delete'),
    },
  ];

  const selected = contacts.find((c) => c.id === selectedId) || null;

  async function handleCreateSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError('');
    if (!formName.trim() || !formPhone.trim()) {
      setFormError(isAr ? 'الاسم ورقم الهاتف مطلوبان.' : 'Name and phone number are required.');
      return;
    }
    setSaving(true);
    try {
      await onCreateContact({
        name: formName.trim(),
        whatsappName: formWaName.trim() || formName.trim(),
        phone: formPhone.trim(),
        email: formEmail.trim() || undefined,
        company: formCompany.trim() || undefined,
        city: formCity.trim() || undefined,
        budget: formBudget.trim() || undefined,
        source: formSource,
        tags: ['New Lead'],
      });
      setFormName('');
      setFormWaName('');
      setFormPhone('');
      setFormEmail('');
      setFormCompany('');
      setFormCity('');
      setFormBudget('');
      setShowCreate(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to create contact.');
    } finally {
      setSaving(false);
    }
  }

  function handleExportCsv() {
    const neutralize = (raw: string, allowPhone = false): string => {
      const s = String(raw);
      if (allowPhone && /^\+[\d\s()-]+$/.test(s.trim())) return s;
      return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    };
    const header = ['Name', 'WhatsApp Name', 'Phone', 'Email', 'Company', 'City', 'Budget', 'Status', 'Source', 'Tags', 'Assigned User'];
    const rows = filtered.map((c) => {
      const assigned = users.find((u) => u.id === c.assignedUserId)?.name || 'Unassigned';
      return [
        neutralize(c.name),
        neutralize(c.whatsappName || ''),
        neutralize(c.phone, true),
        neutralize(c.email || ''),
        neutralize(c.company || ''),
        neutralize(c.city || ''),
        neutralize(c.budget || ''),
        neutralize(c.leadStatus || 'new'),
        neutralize(c.source),
        neutralize(c.tags.join('; ')),
        neutralize(assigned),
      ]
        .map((val) => `"${val.replace(/"/g, '""')}"`)
        .join(',');
    });
    const csv = '\uFEFF' + [header.join(','), ...rows].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'marka-contacts.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="h-full flex relative overflow-hidden">
      <div className="flex-1 flex flex-col min-w-0 p-4 sm:p-6 overflow-y-auto">
        <div className="space-y-3 mb-3">
          <ContextualTipBanner
            tipId="contacts_productivity_tip"
            titleEn="Pro tip"
            titleAr="نصيحة سريعة"
            bodyEn="Save frequent filters as reusable Views, select multiple contacts for bulk actions, or import Excel/CSV files directly from your device or MARKA Storage."
            bodyAr="احفظ الفلاتر المتكررة كعروض قابلة لإعادة الاستخدام، وحدد عدة جهات اتصال لتنفيذ إجراءات جماعية، أو استورد ملفات Excel وCSV مباشرة."
            lang={lang}
          />
          <SavedViewsBar
            entity="contacts"
            currentFilters={currentFilters}
            lang={lang}
            onApplyFilters={(filters) => {
              setQuery(filters.search || '');
              setTagFilter(filters.tag || 'all');
              setAssignedFilter(filters.assignedUserId || 'all');
              setStatusFilter(filters.status || 'all');
            }}
            onToast={onToast}
          />
        </div>

        {/* Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
          <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]">
            <div className="relative flex-1 max-w-sm">
              <Search className="w-3.5 h-3.5 absolute start-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--ar-text-muted)' }} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('search', lang)}
                className="ar-input w-full rounded-lg ps-9 pe-3 py-2 text-xs"
              />
            </div>

            <select
              value={assignedFilter}
              onChange={(e) => setAssignedFilter(e.target.value)}
              className="ar-input h-8 rounded-lg px-2 text-xs"
              aria-label="Filter by assignee"
            >
              <option value="all">{isAr ? 'كل المسؤولين' : 'All owners'}</option>
              <option value="unassigned">{isAr ? 'غير مسند' : 'Unassigned'}</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="ar-input h-8 rounded-lg px-2 text-xs"
              aria-label="Filter by lead status"
            >
              <option value="all">{isAr ? 'كل الحالات' : 'All statuses'}</option>
              <option value="new">{isAr ? 'جديد' : 'New'}</option>
              <option value="contacted">{isAr ? 'تم التواصل' : 'Contacted'}</option>
              <option value="qualified">{isAr ? 'مؤهل' : 'Qualified'}</option>
              <option value="won">{isAr ? 'مكسوب' : 'Won'}</option>
              <option value="lost">{isAr ? 'مفقود' : 'Lost'}</option>
            </select>

            <div className="flex items-center gap-1 p-1 rounded-lg overflow-x-auto max-w-full" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
              <button
                onClick={() => setTagFilter('all')}
                className="px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                style={
                  tagFilter === 'all'
                    ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                    : { color: 'var(--ar-text-muted)' }
                }
              >
                {t('all', lang)} ({contacts.length})
              </button>
              {tags.slice(0, 5).map((tag) => (
                <button
                  key={tag.id}
                  onClick={() => setTagFilter(tag.name)}
                  className="px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                  style={
                    tagFilter === tag.name
                      ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                      : { color: 'var(--ar-text-muted)' }
                  }
                >
                  {tag.name}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              type="button"
              onClick={() => setShowImport(true)}
              className="ar-btn-secondary flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              <span>{isAr ? 'استيراد' : 'Import'}</span>
            </button>
            <button
              type="button"
              onClick={() => setShowGoogleModal(true)}
              className="ar-btn-secondary flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{isAr ? 'جهات اتصال Google' : 'Google Contacts'}</span>
            </button>
            <button
              onClick={handleExportCsv}
              className="ar-btn-secondary flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{t('exportCsv', lang)}</span>
            </button>
            <button
              onClick={() => setShowCreate(true)}
              className="ar-btn-primary flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{t('newContact', lang)}</span>
            </button>
          </div>
        </div>

        <div className="mb-3">
          <BulkActionsBar
            selectedCount={selectedIds.length}
            totalMatchingCount={filtered.length}
            onSelectAllMatching={() => setSelectedIds(filtered.map((c) => c.id))}
            onClearSelection={() => setSelectedIds([])}
            actions={bulkActions}
            lang={lang}
            extraControls={
              <>
                <select
                  value={bulkAssignee}
                  onChange={(e) => setBulkAssignee(e.target.value)}
                  className="ar-input h-7 rounded-md px-2 text-[11px]"
                >
                  <option value="">{isAr ? 'اختر مسؤول...' : 'Owner...'}</option>
                  <option value="__none__">{isAr ? 'إلغاء الإسناد' : 'Unassign'}</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>{u.name}</option>
                  ))}
                </select>
                <select
                  value={bulkTag}
                  onChange={(e) => setBulkTag(e.target.value)}
                  className="ar-input h-7 rounded-md px-2 text-[11px]"
                >
                  <option value="">{isAr ? 'اختر تاج...' : 'Tag...'}</option>
                  {tags.map((tg) => (
                    <option key={tg.id} value={tg.name}>{tg.name}</option>
                  ))}
                </select>
                <select
                  value={bulkStatus}
                  onChange={(e) => setBulkStatus(e.target.value)}
                  className="ar-input h-7 rounded-md px-2 text-[11px]"
                >
                  <option value="">{isAr ? 'اختر حالة...' : 'Status...'}</option>
                  <option value="new">{isAr ? 'جديد' : 'New'}</option>
                  <option value="contacted">{isAr ? 'تم التواصل' : 'Contacted'}</option>
                  <option value="qualified">{isAr ? 'مؤهل' : 'Qualified'}</option>
                  <option value="won">{isAr ? 'مكسوب' : 'Won'}</option>
                  <option value="lost">{isAr ? 'مفقود' : 'Lost'}</option>
                </select>
              </>
            }
            onComplete={(res) => {
              if (res.succeeded > 0) {
                setSelectedIds([]);
                onContactMerged?.();
              }
            }}
          />
        </div>

        {/* Table */}
        <div className="ar-surface rounded-xl overflow-hidden flex-1 flex flex-col min-h-[320px]">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-[11px] font-medium" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}>
                  <th className="w-10 px-4 py-3 text-start">
                    <input
                      type="checkbox"
                      checked={allPageSelected}
                      onChange={(e) =>
                        setSelectedIds(e.target.checked ? filtered.map((c) => c.id) : [])
                      }
                      aria-label="Select all contacts"
                    />
                  </th>
                  <th className="text-start px-3 py-3 font-medium">{isAr ? 'العميل' : 'Contact'}</th>
                  <th className="text-start px-4 py-3 font-medium">{isAr ? 'الهاتف / واتساب' : 'Phone / WhatsApp'}</th>
                  <th className="text-start px-4 py-3 font-medium">{isAr ? 'المدينة / الشركة' : 'Company / City'}</th>
                  <th className="text-start px-4 py-3 font-medium">{isAr ? 'التاجات' : 'Tags'}</th>
                  <th className="text-start px-4 py-3 font-medium">{isAr ? 'المسؤول' : 'Assigned'}</th>
                  <th className="text-end px-5 py-3 font-medium">{isAr ? 'آخر نشاط' : 'Last Activity'}</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-5 py-8">
                      <SmartEmptyState
                        compact
                        icon={Users}
                        title={
                          contacts.length === 0
                            ? isAr
                              ? 'لا توجد جهات اتصال بعد'
                              : 'No contacts yet'
                            : isAr
                              ? 'لا توجد نتائج مطابقة للفلاتر'
                              : 'No contacts match your filters'
                        }
                        description={
                          contacts.length === 0
                            ? isAr
                              ? 'ابدأ بإضافة أول عميل يدويًا أو استيراد قائمة Excel/CSV دفعة واحدة.'
                              : 'Add your first contact manually or import an Excel/CSV list in seconds.'
                            : isAr
                              ? 'جرّب مسح البحث أو تغيير الفلاتر لعرض جميع جهات الاتصال.'
                              : 'Try clearing your search or adjusting filters to see more contacts.'
                        }
                        primaryLabel={
                          contacts.length === 0
                            ? isAr
                              ? 'إضافة جهة اتصال'
                              : 'Add Contact'
                            : isAr
                              ? 'مسح الفلاتر'
                              : 'Clear Filters'
                        }
                        onPrimary={() => {
                          if (contacts.length === 0) {
                            setShowCreate(true);
                          } else {
                            setQuery('');
                            setTagFilter('all');
                            setAssignedFilter('all');
                            setStatusFilter('all');
                          }
                        }}
                        secondaryLabel={isAr ? 'استيراد Excel / CSV' : 'Import Excel / CSV'}
                        onSecondary={() => setShowImport(true)}
                      />
                    </td>
                  </tr>
                ) : (
                  filtered.map((contact) => {
                    const assigned = users.find((u) => u.id === contact.assignedUserId);
                    const isSelected = contact.id === selectedId;
                    const isChecked = selectedIds.includes(contact.id);
                    return (
                      <tr
                        key={contact.id}
                        onClick={() => setSelectedId(contact.id)}
                        className="cursor-pointer transition-colors"
                        style={{
                          backgroundColor: isSelected ? 'var(--ar-primary-soft)' : undefined,
                        }}
                      >
                        <td
                          className="px-4 py-3"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleSelectOne(contact.id);
                          }}
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => undefined}
                            aria-label={`Select ${contact.name}`}
                          />
                        </td>
                        <td className="px-3 py-3">
                          <div className="flex items-center gap-3 min-w-[180px]">
                            <Avatar name={contact.name} src={contact.avatarUrl} size="sm" />
                            <div className="min-w-0">
                              <div className="font-medium text-[13px] truncate" style={{ color: 'var(--ar-text)' }}>
                                {contact.name}
                              </div>
                              <div className="text-[11px] truncate" style={{ color: 'var(--ar-text-muted)' }}>
                                {contact.whatsappName && contact.whatsappName !== contact.name
                                  ? `WA: ${contact.whatsappName}`
                                  : contact.email || contact.source}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td dir="ltr" className="px-4 py-3 font-mono text-xs tabular-nums whitespace-nowrap" style={{ color: 'var(--ar-text-secondary)', textAlign: isAr ? 'right' : 'left' }}>
                          {contact.phone}
                        </td>
                        <td className="px-4 py-3 text-xs whitespace-nowrap" style={{ color: 'var(--ar-text-secondary)' }}>
                          {[contact.company, contact.city].filter(Boolean).join(' · ') || '—'}
                        </td>
                        <td className="px-4 py-3 text-xs" style={{ color: 'var(--ar-text-secondary)' }}>
                          {contact.tags.length > 0 ? contact.tags.join(' · ') : '—'}
                        </td>
                        <td className="px-4 py-3 text-xs whitespace-nowrap" style={{ color: assigned ? 'var(--ar-text)' : 'var(--ar-text-muted)' }}>
                          {assigned ? assigned.name : (isAr ? 'غير مسند' : 'Unassigned')}
                        </td>
                        <td className="px-5 py-3 text-end font-mono text-[11px] tabular-nums whitespace-nowrap" style={{ color: 'var(--ar-text-muted)' }}>
                          {formatRelativeTime(contact.lastActivityAt)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Unified Contact Profile Drawer with Details + Tags & Pipeline tabs */}
      {selected && (
        <aside
          className="w-full sm:w-[360px] border-s flex flex-col shrink-0 h-full overflow-hidden absolute sm:relative inset-y-0 end-0 z-20"
          style={{
            backgroundColor: 'var(--ar-surface)',
            borderColor: 'var(--ar-border)',
          }}
        >
          <div className="p-4 border-b flex items-start justify-between gap-3 shrink-0" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            <div className="flex items-center gap-3 min-w-0">
              <Avatar name={selected.name} src={selected.avatarUrl} size="md" />
              <div className="min-w-0">
                <h3 className="font-display font-semibold text-sm truncate" style={{ color: 'var(--ar-text)' }}>
                  {selected.name}
                </h3>
                <p dir="ltr" className="text-[11px] font-mono truncate tabular-nums mt-0.5" style={{ color: 'var(--ar-text-muted)', textAlign: isAr ? 'right' : 'left' }}>
                  {selected.phone}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={async () => {
                  try {
                    await onDeleteContact(selected.id);
                    setSelectedId(null);
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : (isAr ? 'فشل حذف جهة الاتصال.' : 'Failed to delete contact.'), 'err');
                  }
                }}
                className="p-1.5 rounded-md cursor-pointer opacity-70 hover:opacity-100"
                style={{ color: 'var(--ar-danger)' }}
                aria-label="Delete contact"
              >
                <Trash2 className="w-4 h-4" />
              </button>
              <button
                onClick={() => setSelectedId(null)}
                className="p-1.5 rounded-md hover:opacity-75 cursor-pointer"
                style={{ color: 'var(--ar-text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="px-4 py-2.5 border-b shrink-0 flex gap-2" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            <button
              onClick={() => onOpenChatForContact(selected.id)}
              className="ar-btn-primary flex-1 py-2 px-3 rounded-lg text-xs font-medium cursor-pointer"
            >
              {isAr ? 'فتح محادثة واتساب' : 'Open WhatsApp Chat'}
            </button>
            <button
              type="button"
              disabled={pushingGoogle}
              onClick={() => setConfirmPushContact(selected)}
              title={isAr ? 'مزامنة مع Google Contacts' : 'Push to Google Contacts'}
              className="ar-btn-secondary py-2 px-2.5 rounded-lg text-xs font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
            >
              <UploadCloud className="w-3.5 h-3.5" />
            </button>
          </div>

          <ContactSidePanel
            contact={selected}
            tags={tags}
            customFields={customFields}
            pipelines={pipelines}
            opportunities={opportunities}
            users={users}
            currency={currency}
            lang={lang}
            hasConversationMessages={true}
            onUpdateContact={onUpdateContact}
            onExtractAI={onExtractContactAI}
            onCreateCustomField={onCreateCustomField}
            onCreateTag={onCreateTag}
            onCreateOpportunity={onCreateOpportunity}
            onUpdateOpportunity={onUpdateOpportunity}
            onDeleteOpportunity={onDeleteOpportunity}
            onToast={onToast}
            allContacts={contacts}
            onContactMerged={onContactMerged}
          />
        </aside>
      )}

      {/* Create Contact Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
          <form onSubmit={handleCreateSubmit} className="ar-surface rounded-xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-semibold text-base" style={{ color: 'var(--ar-text)' }}>
                {t('newContact', lang)}
              </h3>
              <button type="button" onClick={() => setShowCreate(false)} style={{ color: 'var(--ar-text-muted)' }} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            {formError && (
              <div className="text-xs p-2.5 rounded-lg" style={{ backgroundColor: 'var(--ar-danger-soft)', color: 'var(--ar-danger)' }}>
                {formError}
              </div>
            )}
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                    {isAr ? 'الاسم الكامل *' : 'Full Name *'}
                  </label>
                  <input value={formName} onChange={(e) => setFormName(e.target.value)} className="ar-input w-full rounded-lg px-3 py-2 text-xs" />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                    {isAr ? 'اسم واتساب' : 'WhatsApp Name'}
                  </label>
                  <input value={formWaName} onChange={(e) => setFormWaName(e.target.value)} className="ar-input w-full rounded-lg px-3 py-2 text-xs" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr ? 'رقم الهاتف / واتساب *' : 'Phone / WhatsApp *'}
                </label>
                <input value={formPhone} onChange={(e) => setFormPhone(e.target.value)} className="ar-input w-full rounded-lg px-3 py-2 text-xs font-mono" placeholder="+20 100 000 0000" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                    {isAr ? 'البريد الإلكتروني' : 'Email'}
                  </label>
                  <input value={formEmail} onChange={(e) => setFormEmail(e.target.value)} className="ar-input w-full rounded-lg px-3 py-2 text-xs" placeholder="name@company.com" />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                    {isAr ? 'الشركة' : 'Company'}
                  </label>
                  <input value={formCompany} onChange={(e) => setFormCompany(e.target.value)} className="ar-input w-full rounded-lg px-3 py-2 text-xs" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                    {isAr ? 'المدينة' : 'City'}
                  </label>
                  <input value={formCity} onChange={(e) => setFormCity(e.target.value)} className="ar-input w-full rounded-lg px-3 py-2 text-xs" />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                    {isAr ? 'الميزانية' : 'Budget'}
                  </label>
                  <input value={formBudget} onChange={(e) => setFormBudget(e.target.value)} className="ar-input w-full rounded-lg px-3 py-2 text-xs" placeholder="25,000 EGP" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr ? 'مصدر العميل' : 'Lead Source'}
                </label>
                <select value={formSource} onChange={(e) => setFormSource(e.target.value)} className="ar-input w-full rounded-lg px-3 py-2 text-xs">
                  <option>Private WhatsApp</option>
                  <option>Group Inbox</option>
                  <option>Landing Page</option>
                  <option>Referral</option>
                  <option>Manual Entry</option>
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowCreate(false)} className="ar-btn-secondary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer">
                {t('cancel', lang)}
              </button>
              <button type="submit" disabled={saving} className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer">
                {saving ? (isAr ? 'جاري الحفظ...' : 'Saving...') : t('save', lang)}
              </button>
            </div>
          </form>
        </div>
      )}

      {showGoogleModal && (
        <GoogleContactsModal
          lang={lang}
          onClose={() => setShowGoogleModal(false)}
          onImported={async () => {
            if (onContactMerged) onContactMerged();
          }}
          onToast={onToast}
        />
      )}

      {confirmPushContact && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
          <div className="ar-surface rounded-xl w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-semibold text-base" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'تأكيد المزامنة مع Google Contacts' : 'Push to Google Contacts'}
              </h3>
              <button
                type="button"
                onClick={() => setConfirmPushContact(null)}
                className="p-1 cursor-pointer"
                style={{ color: 'var(--ar-text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
              {isAr
                ? 'سيتم إرسال بيانات جهة الاتصال التالية أو تحديثها في حساب Google Contacts المتصل:'
                : 'This will create or update the following contact in your connected Google Contacts account:'}
            </p>
            <div
              className="rounded-lg border p-3 text-xs space-y-1"
              style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-alt)' }}
            >
              <div className="font-semibold" style={{ color: 'var(--ar-text)' }}>
                {confirmPushContact.name}
              </div>
              {confirmPushContact.email && (
                <div style={{ color: 'var(--ar-text-secondary)' }} dir="ltr">
                  {confirmPushContact.email}
                </div>
              )}
              {confirmPushContact.phone && (
                <div style={{ color: 'var(--ar-text-secondary)' }} dir="ltr">
                  {confirmPushContact.phone}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmPushContact(null)}
                disabled={pushingGoogle}
                className="ar-btn-secondary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer"
              >
                {t('cancel', lang)}
              </button>
              <button
                type="button"
                disabled={pushingGoogle}
                onClick={async () => {
                  const target = confirmPushContact;
                  setPushingGoogle(true);
                  try {
                    await calendarApi.pushContactToGoogle(target.id);
                    onToast(
                      isAr ? 'تمت مزامنة جهة الاتصال مع Google.' : 'Contact pushed to Google Contacts.',
                      'ok'
                    );
                    setConfirmPushContact(null);
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : 'Could not push to Google.', 'err');
                  } finally {
                    setPushingGoogle(false);
                  }
                }}
                className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-50 inline-flex items-center gap-1.5"
              >
                <UploadCloud className="w-3.5 h-3.5" />
                <span>{pushingGoogle ? (isAr ? 'جارٍ الإرسال...' : 'Pushing...') : isAr ? 'تأكيد الإرسال' : 'Confirm Push'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
      <ImportAssistantModal
        open={showImport}
        entity="contacts"
        lang={lang}
        onClose={() => setShowImport(false)}
        onCompleted={() => {
          onContactMerged?.();
        }}
      />
    </div>
  );
}
