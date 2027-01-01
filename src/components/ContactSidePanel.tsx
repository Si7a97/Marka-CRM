import { useEffect, useState } from 'react';
import {
  Briefcase,
  Check,
  Loader2,
  Plus,
  Sparkles,
  Tag as TagIcon,
  Trash2,
  X,
} from 'lucide-react';
import type {
  Contact,
  ConversationNote,
  CustomField,
  CustomFieldType,
  Opportunity,
  Pipeline,
  Tag,
  TeamUser,
} from '../types.ts';
import { formatCurrency, formatRelativeTime } from '../lib/format.ts';
import type { Lang } from '../lib/i18n.ts';
import { ContactIdentitiesSection } from './ContactIdentitiesSection.tsx';

interface ContactSidePanelProps {
  contact: Contact;
  tags: Tag[];
  customFields: CustomField[];
  pipelines: Pipeline[];
  opportunities: Opportunity[];
  users: TeamUser[];
  currency: string;
  lang: Lang;
  hasConversationMessages?: boolean;
  notes?: ConversationNote[];
  onAddNote?: (content: string) => Promise<void>;
  onUpdateContact: (id: string, data: Partial<Contact>) => Promise<void>;
  onExtractAI: (id: string) => Promise<string[]>;
  onCreateCustomField: (body: Partial<CustomField>) => Promise<void>;
  onCreateTag: (name: string, color: string) => Promise<void>;
  onCreateOpportunity: (body: Partial<Opportunity>) => Promise<void>;
  onUpdateOpportunity: (id: string, body: Partial<Opportunity>) => Promise<void>;
  onDeleteOpportunity: (id: string) => Promise<void>;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
  allContacts?: Contact[];
  onContactMerged?: () => void;
}

export function ContactSidePanel({
  contact,
  tags,
  customFields,
  pipelines,
  opportunities,
  users,
  currency,
  lang,
  hasConversationMessages = false,
  notes,
  onAddNote,
  onUpdateContact,
  onExtractAI,
  onCreateCustomField,
  onCreateTag,
  onCreateOpportunity,
  onUpdateOpportunity,
  onDeleteOpportunity,
  onToast,
  allContacts,
  onContactMerged,
}: ContactSidePanelProps) {
  const isAr = lang === 'ar';
  const [activeTab, setActiveTab] = useState<'details' | 'tags_pipeline' | 'notes'>('details');

  // Local editable draft for contact fields
  const [draft, setDraft] = useState<Partial<Contact>>({});
  const [customDraft, setCustomDraft] = useState<Record<string, string | number | boolean>>({});
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [extracting, setExtracting] = useState(false);

  // Inline custom field creator
  const [showAddField, setShowAddField] = useState(false);
  const [newFieldName, setNewFieldName] = useState('');
  const [newFieldType, setNewFieldType] = useState<CustomFieldType>('text');

  // Inline tag creator
  const [showAddTag, setShowAddTag] = useState(false);
  const [newTagName, setNewTagName] = useState('');

  // Inline opportunity creator
  const [showAddOpp, setShowAddOpp] = useState(false);
  const [oppTitle, setOppTitle] = useState('');
  const [oppValue, setOppValue] = useState('12000');
  const [oppPipelineId, setOppPipelineId] = useState(pipelines[0]?.id || '');
  const [oppStageId, setOppStageId] = useState(pipelines[0]?.stages[0]?.id || '');

  // Internal note input
  const [noteText, setNoteText] = useState('');

  const tenantContactFields = customFields
    .filter((f) => f.entityType === 'contact')
    .sort((a, b) => (a.order ?? 9999) - (b.order ?? 9999));
  const activePipelines = pipelines.filter((p) => p.status !== 'archived');
  const selectablePipelines = activePipelines.length > 0 ? activePipelines : pipelines;
  const contactOpps = opportunities.filter((o) => o.contactId === contact.id);

  useEffect(() => {
    setDraft({
      name: contact.name || '',
      whatsappName: contact.whatsappName || '',
      phone: contact.phone || '',
      secondaryPhone: contact.secondaryPhone || '',
      email: contact.email || '',
      company: contact.company || '',
      jobTitle: contact.jobTitle || '',
      city: contact.city || '',
      country: contact.country || '',
      address: contact.address || '',
      website: contact.website || '',
      language: contact.language || '',
      budget: contact.budget || '',
      leadStatus: contact.leadStatus || 'new',
      preferredContactTime: contact.preferredContactTime || '',
      birthday: contact.birthday || '',
      notes: contact.notes || '',
      source: contact.source || '',
      assignedUserId: contact.assignedUserId || '',
    });
    setCustomDraft({ ...(contact.customFields || {}) });
    setDirty(false);
  }, [contact]);

  useEffect(() => {
    if (!pipelines.find((p) => p.id === oppPipelineId)) {
      setOppPipelineId(pipelines[0]?.id || '');
      setOppStageId(pipelines[0]?.stages[0]?.id || '');
    }
  }, [pipelines, oppPipelineId]);

  function setField<K extends keyof Contact>(key: K, value: Contact[K]) {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setDirty(true);
  }

  function setCustomValue(key: string, value: string | number | boolean) {
    setCustomDraft((prev) => ({ ...prev, [key]: value }));
    setDirty(true);
  }

  async function handleSave() {
    setSaving(true);
    try {
      await onUpdateContact(contact.id, {
        ...draft,
        customFields: customDraft,
      });
      setDirty(false);
      onToast(isAr ? 'تم حفظ بيانات جهة الاتصال.' : 'Contact details saved.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Save failed.', 'err');
    } finally {
      setSaving(false);
    }
  }

  async function handleExtractWithAI() {
    setExtracting(true);
    try {
      const updated = await onExtractAI(contact.id);
      if (updated.length > 0) {
        onToast(
          isAr
            ? `تم استخراج وحفظ ${updated.length} حقول بالذكاء الاصطناعي`
            : `AI extracted and saved ${updated.length} fields.`
        );
      } else {
        onToast(
          isAr
            ? 'لم يتم العثور على بيانات إضافية جديدة في المحادثة.'
            : 'No new contact fields detected in this conversation.'
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'AI extraction failed.', 'err');
    } finally {
      setExtracting(false);
    }
  }

  async function toggleTag(tagName: string) {
    const exists = contact.tags.includes(tagName);
    const next = exists ? contact.tags.filter((x) => x !== tagName) : [...contact.tags, tagName];
    await onUpdateContact(contact.id, { tags: next });
  }

  const selectedOppPipeline = selectablePipelines.find((p) => p.id === oppPipelineId) || selectablePipelines[0];

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* Tabs */}
      <div className="px-3 pt-2.5 pb-2 border-b shrink-0" style={{ borderColor: 'var(--ar-border-subtle)' }}>
        <div className="flex items-center gap-1 p-0.5 rounded-lg" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
          <button
            type="button"
            onClick={() => setActiveTab('details')}
            className="flex-1 py-1.5 px-2 rounded-md text-[11px] font-medium whitespace-nowrap cursor-pointer"
            style={
              activeTab === 'details'
                ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                : { color: 'var(--ar-text-muted)' }
            }
          >
            {isAr ? 'التفاصيل' : 'Details'}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('tags_pipeline')}
            className="flex-1 py-1.5 px-2 rounded-md text-[11px] font-medium whitespace-nowrap cursor-pointer"
            style={
              activeTab === 'tags_pipeline'
                ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                : { color: 'var(--ar-text-muted)' }
            }
          >
            {isAr ? 'التاجات والبايب لاين' : 'Tags & Pipeline'}
          </button>
          {notes !== undefined && onAddNote && (
            <button
              type="button"
              onClick={() => setActiveTab('notes')}
              className="py-1.5 px-2 rounded-md text-[11px] font-medium whitespace-nowrap cursor-pointer"
              style={
                activeTab === 'notes'
                  ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                  : { color: 'var(--ar-text-muted)' }
              }
            >
              {isAr ? 'ملاحظات' : 'Notes'} ({notes.length})
            </button>
          )}
        </div>
      </div>

      {/* Tab Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {activeTab === 'details' && (
          <>
            {/* AI Extract & Save Bar */}
            <div className="flex items-center gap-2">
              {hasConversationMessages && (
                <button
                  type="button"
                  onClick={handleExtractWithAI}
                  disabled={extracting}
                  className="ar-btn-secondary flex-1 flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg text-[11px] font-medium cursor-pointer"
                >
                  {extracting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" style={{ color: 'var(--ar-primary-ink)' }} />
                  )}
                  <span>{isAr ? 'ملء البيانات بالذكاء الاصطناعي' : 'AI Extract Fields'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleSave}
                disabled={saving || !dirty}
                className="ar-btn-primary flex items-center justify-center gap-1 px-3 py-2 rounded-lg text-[11px] font-medium cursor-pointer disabled:opacity-45 shrink-0"
              >
                <Check className="w-3.5 h-3.5" />
                <span>{saving ? (isAr ? 'جاري...' : 'Saving') : isAr ? 'حفظ' : 'Save'}</span>
              </button>
            </div>

            {/* Identity & WhatsApp */}
            <div className="space-y-2.5">
              <div className="text-[10px] font-semibold uppercase tracking-wide" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'الهوية والواتساب' : 'Identity & WhatsApp'}
              </div>
              <div className="grid grid-cols-1 gap-2">
                <FieldInput
                  label={isAr ? 'الاسم الكامل' : 'Full Name'}
                  value={draft.name || ''}
                  onChange={(v) => setField('name', v)}
                />
                <FieldInput
                  label={isAr ? 'الاسم المسجل على واتساب' : 'WhatsApp Name'}
                  value={draft.whatsappName || ''}
                  onChange={(v) => setField('whatsappName', v)}
                />
                <div className="grid grid-cols-2 gap-2">
                  <FieldInput
                    label={isAr ? 'رقم الهاتف' : 'Phone'}
                    value={draft.phone || ''}
                    mono
                    onChange={(v) => setField('phone', v)}
                  />
                  <FieldInput
                    label={isAr ? 'هاتف إضافي' : '2nd Phone'}
                    value={draft.secondaryPhone || ''}
                    mono
                    onChange={(v) => setField('secondaryPhone', v)}
                  />
                </div>
                <FieldInput
                  label={isAr ? 'البريد الإلكتروني' : 'Email'}
                  value={draft.email || ''}
                  placeholder="name@company.com"
                  onChange={(v) => setField('email', v)}
                />
                {contact.whatsappId && (
                  <div dir="ltr" className="text-[10px] font-mono truncate px-1 text-start" style={{ color: 'var(--ar-text-muted)' }}>
                    WA ID: {contact.whatsappId}
                  </div>
                )}
              </div>
            </div>

            {/* Business & Location */}
            <div className="space-y-2.5 pt-3 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              <div className="text-[10px] font-semibold uppercase tracking-wide" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'العمل والموقع' : 'Company & Location'}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <FieldInput
                  label={isAr ? 'الشركة' : 'Company'}
                  value={draft.company || ''}
                  onChange={(v) => setField('company', v)}
                />
                <FieldInput
                  label={isAr ? 'المسمى الوظيفي' : 'Job Title'}
                  value={draft.jobTitle || ''}
                  onChange={(v) => setField('jobTitle', v)}
                />
                <FieldInput
                  label={isAr ? 'المدينة' : 'City'}
                  value={draft.city || ''}
                  onChange={(v) => setField('city', v)}
                />
                <FieldInput
                  label={isAr ? 'الدولة' : 'Country'}
                  value={draft.country || ''}
                  onChange={(v) => setField('country', v)}
                />
              </div>
              <FieldInput
                label={isAr ? 'العنوان' : 'Address'}
                value={draft.address || ''}
                onChange={(v) => setField('address', v)}
              />
              <FieldInput
                label={isAr ? 'الموقع الإلكتروني' : 'Website'}
                value={draft.website || ''}
                placeholder="https://..."
                onChange={(v) => setField('website', v)}
              />
            </div>

            {/* Sales Profile */}
            <div className="space-y-2.5 pt-3 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              <div className="text-[10px] font-semibold uppercase tracking-wide" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'بيانات المبيعات والتواصل' : 'Sales & Preferences'}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr ? 'حالة العميل' : 'Lead Status'}
                  </label>
                  <select
                    value={draft.leadStatus || 'new'}
                    onChange={(e) => setField('leadStatus', e.target.value as Contact['leadStatus'])}
                    className="ar-input w-full rounded-md px-2 py-1.5 text-xs"
                  >
                    <option value="new">{isAr ? 'جديد' : 'New'}</option>
                    <option value="contacted">{isAr ? 'تم التواصل' : 'Contacted'}</option>
                    <option value="qualified">{isAr ? 'مؤهل' : 'Qualified'}</option>
                    <option value="proposal">{isAr ? 'عرض سعر' : 'Proposal'}</option>
                    <option value="customer">{isAr ? 'عميل' : 'Customer'}</option>
                    <option value="lost">{isAr ? 'مفقود' : 'Lost'}</option>
                  </select>
                </div>
                <FieldInput
                  label={isAr ? 'الميزانية' : 'Budget'}
                  value={draft.budget || ''}
                  placeholder="25,000 EGP"
                  onChange={(v) => setField('budget', v)}
                />
                <FieldInput
                  label={isAr ? 'اللغة' : 'Language'}
                  value={draft.language || ''}
                  placeholder="Arabic / English"
                  onChange={(v) => setField('language', v)}
                />
                <FieldInput
                  label={isAr ? 'المصدر' : 'Source'}
                  value={draft.source || ''}
                  onChange={(v) => setField('source', v)}
                />
                <FieldInput
                  label={isAr ? 'أفضل وقت للتواصل' : 'Best Time'}
                  value={draft.preferredContactTime || ''}
                  placeholder="10 AM – 4 PM"
                  onChange={(v) => setField('preferredContactTime', v)}
                />
                <div>
                  <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr ? 'تاريخ الميلاد' : 'Birthday'}
                  </label>
                  <input
                    type="date"
                    value={draft.birthday || ''}
                    onChange={(e) => setField('birthday', e.target.value)}
                    className="ar-input w-full rounded-md px-2 py-1.5 text-xs font-mono"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'المسؤول' : 'Assigned Owner'}
                </label>
                <select
                  value={draft.assignedUserId || ''}
                  onChange={(e) => setField('assignedUserId', e.target.value)}
                  className="ar-input w-full rounded-md px-2 py-1.5 text-xs"
                >
                  <option value="">{isAr ? 'غير مسند' : 'Unassigned'}</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>{u.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'ملخص / ملاحظات العميل' : 'Notes'}
                </label>
                <textarea
                  rows={2}
                  value={draft.notes || ''}
                  onChange={(e) => setField('notes', e.target.value)}
                  className="ar-input w-full rounded-md px-2.5 py-1.5 text-xs resize-none"
                />
              </div>
            </div>

            {/* Company Custom Fields */}
            <div className="space-y-2.5 pt-3 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-semibold uppercase tracking-wide" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? `حقول الشركة المخصصة (${tenantContactFields.length})` : `Company Custom Fields (${tenantContactFields.length})`}
                </span>
                <button
                  type="button"
                  onClick={() => setShowAddField((v) => !v)}
                  className="text-[10px] font-medium flex items-center gap-0.5 cursor-pointer"
                  style={{ color: 'var(--ar-primary-ink)' }}
                >
                  <Plus className="w-3 h-3" />
                  <span>{isAr ? 'حقل جديد' : 'Add Field'}</span>
                </button>
              </div>

              {showAddField && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!newFieldName.trim()) return;
                    await onCreateCustomField({
                      name: newFieldName.trim(),
                      fieldType: newFieldType,
                      entityType: 'contact',
                    });
                    setNewFieldName('');
                    setShowAddField(false);
                  }}
                  className="p-2.5 rounded-lg border space-y-2"
                  style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium" style={{ color: 'var(--ar-text)' }}>
                      {isAr ? 'حقل مخصص جديد' : 'New Custom Field'}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setShowAddField(false);
                        setNewFieldName('');
                      }}
                      className="p-0.5 rounded cursor-pointer hover:opacity-80"
                      style={{ color: 'var(--ar-text-muted)' }}
                      aria-label={isAr ? 'إغلاق' : 'Close'}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <input
                    value={newFieldName}
                    onChange={(e) => setNewFieldName(e.target.value)}
                    placeholder={isAr ? 'اسم الحقل (مثل: عدد الفروع)' : 'Field name (e.g. Branches)'}
                    className="ar-input w-full rounded-md px-2.5 py-1.5 text-xs"
                  />
                  <div className="flex gap-1.5">
                    <select
                      value={newFieldType}
                      onChange={(e) => setNewFieldType(e.target.value as CustomFieldType)}
                      className="ar-input flex-1 rounded-md px-2 py-1 text-xs"
                    >
                      <option value="text">Text</option>
                      <option value="long_text">Long Text</option>
                      <option value="number">Number</option>
                      <option value="currency">Currency</option>
                      <option value="date">Date</option>
                      <option value="datetime">Date &amp; Time</option>
                      <option value="url">URL</option>
                      <option value="email">Email</option>
                      <option value="phone">Phone</option>
                      <option value="checkbox">Checkbox</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => {
                        setShowAddField(false);
                        setNewFieldName('');
                      }}
                      className="ar-btn-secondary px-2 py-1 rounded-md text-[11px] font-medium cursor-pointer"
                    >
                      {isAr ? 'إلغاء' : 'Cancel'}
                    </button>
                    <button type="submit" className="ar-btn-primary px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer">
                      {isAr ? 'إضافة' : 'Add'}
                    </button>
                  </div>
                </form>
              )}

              <div className="space-y-2">
                {tenantContactFields
                  .filter((field) => {
                    if (field.status !== 'archived') return true;
                    const stored = customDraft[field.key];
                    return stored !== undefined && stored !== null && String(stored).trim() !== '';
                  })
                  .map((field) => {
                    const value = customDraft[field.key] ?? '';
                    const isArchived = field.status === 'archived';
                    return (
                      <div key={field.id}>
                        <label className="flex items-center gap-1.5 text-[10px] mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                          <span>{field.name}</span>
                          {isArchived && (
                            <span className="text-[9px] px-1 rounded border" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}>
                              {isAr ? 'مؤرشف' : 'Archived'}
                            </span>
                          )}
                        </label>
                        {field.fieldType === 'dropdown' && field.options ? (
                          <select
                            disabled={isArchived}
                            value={String(value)}
                            onChange={(e) => setCustomValue(field.key, e.target.value)}
                            className="ar-input w-full rounded-md px-2.5 py-1.5 text-xs disabled:opacity-60"
                          >
                            <option value="">{isAr ? 'غير محدد' : 'Not set'}</option>
                            {field.options.map((opt) => (
                              <option key={opt} value={opt}>{opt}</option>
                            ))}
                          </select>
                        ) : field.fieldType === 'radio' && field.options ? (
                          <div className="flex flex-wrap gap-2">
                            {field.options.map((opt) => (
                              <label key={opt} className="inline-flex items-center gap-1 text-xs cursor-pointer">
                                <input
                                  type="radio"
                                  disabled={isArchived}
                                  name={`cf_${field.id}`}
                                  checked={String(value) === opt}
                                  onChange={() => setCustomValue(field.key, opt)}
                                />
                                <span style={{ color: 'var(--ar-text)' }}>{opt}</span>
                              </label>
                            ))}
                          </div>
                        ) : field.fieldType === 'multi_select' && field.options ? (
                          <div className="flex flex-wrap gap-1.5">
                            {field.options.map((opt) => {
                              const parts = String(value || '').split(',').map((x) => x.trim()).filter(Boolean);
                              const active = parts.includes(opt);
                              return (
                                <button
                                  key={opt}
                                  type="button"
                                  disabled={isArchived}
                                  onClick={() => {
                                    const next = active ? parts.filter((x) => x !== opt) : [...parts, opt];
                                    setCustomValue(field.key, next.join(', '));
                                  }}
                                  className="px-2 py-0.5 rounded border text-[11px] cursor-pointer disabled:opacity-60"
                                  style={
                                    active
                                      ? { backgroundColor: 'var(--ar-primary-soft)', borderColor: 'var(--ar-primary)', color: 'var(--ar-primary-ink)' }
                                      : { borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }
                                  }
                                >
                                  {opt}
                                </button>
                              );
                            })}
                          </div>
                        ) : field.fieldType === 'checkbox' ? (
                          <label className="flex items-center gap-2 text-xs cursor-pointer">
                            <input
                              type="checkbox"
                              disabled={isArchived}
                              checked={Boolean(value)}
                              onChange={(e) => setCustomValue(field.key, e.target.checked)}
                            />
                            <span style={{ color: 'var(--ar-text)' }}>{Boolean(value) ? (isAr ? 'نعم' : 'Yes') : (isAr ? 'لا' : 'No')}</span>
                          </label>
                        ) : field.fieldType === 'long_text' ? (
                          <textarea
                            rows={2}
                            disabled={isArchived}
                            value={String(value)}
                            onChange={(e) => setCustomValue(field.key, e.target.value)}
                            className="ar-input w-full rounded-md px-2.5 py-1.5 text-xs disabled:opacity-60"
                          />
                        ) : (
                          <input
                            disabled={isArchived}
                            type={
                              field.fieldType === 'number' || field.fieldType === 'currency'
                                ? 'number'
                                : field.fieldType === 'date'
                                  ? 'date'
                                  : field.fieldType === 'datetime'
                                    ? 'datetime-local'
                                    : field.fieldType === 'email'
                                      ? 'email'
                                      : field.fieldType === 'url'
                                        ? 'url'
                                        : 'text'
                            }
                            value={String(value)}
                            onChange={(e) =>
                              setCustomValue(
                                field.key,
                                field.fieldType === 'number' || field.fieldType === 'currency'
                                  ? e.target.value === ''
                                    ? ''
                                    : Number(e.target.value)
                                  : e.target.value
                              )
                            }
                            className="ar-input w-full rounded-md px-2.5 py-1.5 text-xs disabled:opacity-60"
                          />
                        )}
                      </div>
                    );
                  })}
                {tenantContactFields.length === 0 && (
                  <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr ? 'لا توجد حقول مخصصة بعد. اضغط «حقل جديد» لإضافتها.' : 'No custom fields yet. Click Add Field above.'}
                  </div>
                )}
              </div>
            </div>

            <ContactIdentitiesSection
              contact={contact}
              allContacts={allContacts}
              lang={lang}
              onToast={onToast}
              onMerged={onContactMerged}
            />
          </>
        )}

        {activeTab === 'tags_pipeline' && (
          <>
            {/* Tags Management (real system tags) */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold" style={{ color: 'var(--ar-text-muted)' }}>
                  <TagIcon className="w-3.5 h-3.5" />
                  <span>{isAr ? 'تاجات الشركة' : 'Company Tags'}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAddTag((v) => !v)}
                  className="text-[10px] font-medium flex items-center gap-0.5 cursor-pointer"
                  style={{ color: 'var(--ar-primary-ink)' }}
                >
                  <Plus className="w-3 h-3" />
                  <span>{isAr ? 'تاج جديد' : 'New Tag'}</span>
                </button>
              </div>

              {showAddTag && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!newTagName.trim()) return;
                    await onCreateTag(newTagName.trim(), '#1C1B2E');
                    setNewTagName('');
                    setShowAddTag(false);
                  }}
                  className="flex items-center gap-1.5"
                >
                  <input
                    value={newTagName}
                    onChange={(e) => setNewTagName(e.target.value)}
                    placeholder={isAr ? 'اسم التاج...' : 'Tag name...'}
                    className="ar-input flex-1 rounded-md px-2.5 py-1 text-xs"
                  />
                  <button type="submit" className="ar-btn-primary px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer">
                    {isAr ? 'إضافة' : 'Add'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowAddTag(false);
                      setNewTagName('');
                    }}
                    className="ar-btn-secondary p-1 rounded-md cursor-pointer"
                    aria-label={isAr ? 'إغلاق' : 'Close'}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </form>
              )}

              <div className="flex flex-wrap gap-1.5">
                {tags.map((tag) => {
                  const active = contact.tags.includes(tag.name);
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      onClick={() => toggleTag(tag.name)}
                      className="px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer transition-colors flex items-center gap-1.5"
                      style={
                        active
                          ? { backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }
                          : { backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-muted)' }
                      }
                    >
                      <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: tag.color }} />
                      <span>{active ? `✓ ${tag.name}` : tag.name}</span>
                    </button>
                  );
                })}
                {tags.length === 0 && (
                  <span className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr ? 'لا توجد تاجات في النظام بعد.' : 'No tags defined yet.'}
                  </span>
                )}
              </div>
            </div>

            {/* Pipeline & Opportunities Control (real system pipelines & stages) */}
            <div className="space-y-3 pt-4 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold" style={{ color: 'var(--ar-text-muted)' }}>
                  <Briefcase className="w-3.5 h-3.5" />
                  <span>{isAr ? `البايب لاين والفرص (${contactOpps.length})` : `Pipeline & Opportunities (${contactOpps.length})`}</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setOppTitle(`${contact.name} — Deal`);
                    setShowAddOpp((v) => !v);
                  }}
                  className="text-[10px] font-medium flex items-center gap-0.5 cursor-pointer"
                  style={{ color: 'var(--ar-primary-ink)' }}
                >
                  <Plus className="w-3 h-3" />
                  <span>{isAr ? 'إضافة للبايب لاين' : 'Add to Pipeline'}</span>
                </button>
              </div>

              {showAddOpp && selectedOppPipeline && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!oppTitle.trim()) return;
                    const stageId =
                      selectedOppPipeline.stages.find((s) => s.id === oppStageId)?.id ||
                      selectedOppPipeline.stages[0]?.id;
                    if (!stageId) return;
                    await onCreateOpportunity({
                      title: oppTitle.trim(),
                      value: Number(oppValue) || 0,
                      contactId: contact.id,
                      pipelineId: selectedOppPipeline.id,
                      stageId,
                    });
                    setShowAddOpp(false);
                    setOppTitle('');
                  }}
                  className="p-3 rounded-lg border space-y-2"
                  style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold" style={{ color: 'var(--ar-text)' }}>
                      {isAr ? 'فرصة بيعية جديدة' : 'New Opportunity'}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setShowAddOpp(false);
                        setOppTitle('');
                      }}
                      className="p-0.5 rounded cursor-pointer hover:opacity-80"
                      style={{ color: 'var(--ar-text-muted)' }}
                      aria-label={isAr ? 'إغلاق' : 'Close'}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <input
                    required
                    value={oppTitle}
                    onChange={(e) => setOppTitle(e.target.value)}
                    placeholder={isAr ? 'عنوان الفرصة' : 'Opportunity title'}
                    className="ar-input w-full rounded-md px-2.5 py-1.5 text-xs"
                  />
                  <div className="grid grid-cols-2 gap-1.5">
                    <select
                      value={oppPipelineId}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setOppPipelineId(nextId);
                        const nextPipe = selectablePipelines.find((p) => p.id === nextId);
                        setOppStageId(nextPipe?.stages.find((s) => s.status !== 'archived')?.id || nextPipe?.stages[0]?.id || '');
                      }}
                      className="ar-input rounded-md px-2 py-1.5 text-[11px]"
                    >
                      {selectablePipelines.map((p) => (
                        <option key={p.id} value={p.id}>{p.name}</option>
                      ))}
                    </select>
                    <select
                      value={oppStageId}
                      onChange={(e) => setOppStageId(e.target.value)}
                      className="ar-input rounded-md px-2 py-1.5 text-[11px]"
                    >
                      {selectedOppPipeline.stages
                        .filter((st) => st.status !== 'archived')
                        .map((st) => (
                          <option key={st.id} value={st.id}>{st.name}</option>
                        ))}
                    </select>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      value={oppValue}
                      onChange={(e) => setOppValue(e.target.value)}
                      placeholder={currency}
                      className="ar-input flex-1 rounded-md px-2.5 py-1.5 text-xs font-mono tabular-nums"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setShowAddOpp(false);
                        setOppTitle('');
                      }}
                      className="ar-btn-secondary px-2.5 py-1.5 rounded-md text-[11px] font-medium cursor-pointer"
                    >
                      {isAr ? 'إلغاء' : 'Cancel'}
                    </button>
                    <button type="submit" className="ar-btn-primary px-3 py-1.5 rounded-md text-[11px] font-medium cursor-pointer">
                      {isAr ? 'حفظ' : 'Add'}
                    </button>
                  </div>
                </form>
              )}

              <div className="space-y-2.5">
                {contactOpps.map((opp) => {
                  const pipe = pipelines.find((p) => p.id === opp.pipelineId);
                  return (
                    <div
                      key={opp.id}
                      className="p-3 rounded-lg border space-y-2"
                      style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)' }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-medium truncate" style={{ color: 'var(--ar-text)' }}>
                            {opp.title}
                          </div>
                          <div className="text-[10px] font-mono tabular-nums mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                            {pipe?.name || 'Pipeline'} · {formatCurrency(opp.value, currency)}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onDeleteOpportunity(opp.id)}
                          className="opacity-50 hover:opacity-100 cursor-pointer"
                          style={{ color: 'var(--ar-danger)' }}
                          aria-label="Delete opportunity"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="grid grid-cols-2 gap-1.5">
                        {pipe && (
                          <select
                            value={opp.stageId}
                            onChange={(e) => {
                              const nextStage = pipe.stages.find((s) => s.id === e.target.value);
                              onUpdateOpportunity(opp.id, {
                                stageId: e.target.value,
                                status: nextStage?.probability === 100 ? 'won' : opp.status,
                              });
                            }}
                            className="ar-input rounded-md px-2 py-1 text-[11px] cursor-pointer"
                          >
                            {pipe.stages.map((st) => (
                              <option key={st.id} value={st.id}>{st.name}</option>
                            ))}
                          </select>
                        )}
                        <select
                          value={opp.status}
                          onChange={(e) =>
                            onUpdateOpportunity(opp.id, { status: e.target.value as Opportunity['status'] })
                          }
                          className="ar-input rounded-md px-2 py-1 text-[11px] cursor-pointer"
                        >
                          <option value="open">{isAr ? 'مفتوحة' : 'Open'}</option>
                          <option value="won">{isAr ? 'مكسوبة (Won)' : 'Won'}</option>
                          <option value="lost">{isAr ? 'خاسرة (Lost)' : 'Lost'}</option>
                        </select>
                      </div>
                    </div>
                  );
                })}
                {contactOpps.length === 0 && !showAddOpp && (
                  <p className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr
                      ? 'العميل غير مضاف لأي بايب لاين بعد. اضغط «إضافة للبايب لاين».'
                      : 'Not linked to any pipeline yet. Click Add to Pipeline above.'}
                  </p>
                )}
              </div>
            </div>
          </>
        )}

        {activeTab === 'notes' && notes && onAddNote && (
          <div className="space-y-3">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!noteText.trim()) return;
                await onAddNote(noteText.trim());
                setNoteText('');
              }}
              className="flex gap-1.5"
            >
              <input
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                placeholder={isAr ? 'أضف ملاحظة داخلية...' : 'Add internal note...'}
                className="ar-input flex-1 rounded-md px-2.5 py-1.5 text-xs"
              />
              <button
                type="submit"
                className="ar-btn-primary p-1.5 rounded-md shrink-0 cursor-pointer"
                aria-label="Add note"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </form>
            <div className="space-y-2">
              {notes.map((n) => (
                <div key={n.id} className="p-2.5 rounded-lg text-xs" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
                  <p style={{ color: 'var(--ar-text)' }}>{n.content}</p>
                  <div className="text-[10px] mt-1" style={{ color: 'var(--ar-text-muted)' }}>
                    {n.userName} · {formatRelativeTime(n.createdAt)}
                  </div>
                </div>
              ))}
              {notes.length === 0 && (
                <div className="text-xs text-center py-4" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'لا توجد ملاحظات بعد.' : 'No internal notes yet.'}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function FieldInput({
  label,
  value,
  placeholder,
  mono,
  onChange,
}: {
  label: string;
  value: string;
  placeholder?: string;
  mono?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div>
      <label className="block text-[10px] mb-1" style={{ color: 'var(--ar-text-muted)' }}>
        {label}
      </label>
      <input
        dir={mono ? 'ltr' : undefined}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className={`ar-input w-full rounded-md px-2.5 py-1.5 text-xs ${mono ? 'font-mono tabular-nums text-start' : ''}`}
      />
    </div>
  );
}
