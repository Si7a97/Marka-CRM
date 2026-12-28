import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { GitMerge, Link2, Loader2, Plus, Trash2, X } from 'lucide-react';
import type { CommunicationPlatform, Contact, ContactCommunicationIdentity } from '../types.ts';
import type { Lang } from '../lib/i18n.ts';
import { socialApi } from '../lib/socialApi.ts';
import { getPlatformDisplayName, PlatformTag } from './PlatformBadge.tsx';

interface ContactIdentitiesSectionProps {
  contact: Contact;
  allContacts?: Contact[];
  lang: Lang;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
  onMerged?: () => void;
  onIdentitiesChanged?: (identities: ContactCommunicationIdentity[]) => void;
}

export function ContactIdentitiesSection({
  contact,
  allContacts = [],
  lang,
  onToast,
  onMerged,
  onIdentitiesChanged,
}: ContactIdentitiesSectionProps) {
  const isAr = lang === 'ar';
  const [identities, setIdentities] = useState<ContactCommunicationIdentity[]>([]);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [newPlatform, setNewPlatform] = useState<CommunicationPlatform>('facebook');
  const [newExternalId, setNewExternalId] = useState('');
  const [newUsername, setNewUsername] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Manual merge state
  const [showMerge, setShowMerge] = useState(false);
  const [mergeQuery, setMergeQuery] = useState('');
  const [mergeSourceId, setMergeSourceId] = useState('');
  const [merging, setMerging] = useState(false);

  const onIdentitiesChangedRef = useRef(onIdentitiesChanged);
  onIdentitiesChangedRef.current = onIdentitiesChanged;

  const loadIdentities = useCallback(async () => {
    setLoading(true);
    try {
      const res = await socialApi.getContactIdentities(contact.id);
      setIdentities(res.identities);
      onIdentitiesChangedRef.current?.(res.identities);
    } catch {
      // Fallback: leave empty if endpoint unauthorized
      setIdentities([]);
    } finally {
      setLoading(false);
    }
  }, [contact.id]);

  useEffect(() => {
    void loadIdentities();
  }, [loadIdentities]);

  async function handleLink(e: React.FormEvent) {
    e.preventDefault();
    if (!newExternalId.trim()) return;
    setSubmitting(true);
    try {
      const res = await socialApi.linkContactIdentity(contact.id, {
        platform: newPlatform,
        externalId: newExternalId.trim(),
        username: newUsername.trim() || undefined,
      });
      setIdentities(res.identities);
      onIdentitiesChanged?.(res.identities);
      setNewExternalId('');
      setNewUsername('');
      setShowAdd(false);
      onToast(isAr ? 'تم ربط الهوية بنجاح.' : 'Identity linked to contact.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to link identity.', 'err');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUnlink(identityId: string) {
    try {
      const res = await socialApi.unlinkContactIdentity(contact.id, identityId);
      setIdentities(res.identities);
      onIdentitiesChanged?.(res.identities);
      onToast(isAr ? 'تم إلغاء ربط الهوية.' : 'Identity unlinked.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to unlink identity.', 'err');
    }
  }

  async function handleMerge() {
    if (!mergeSourceId) return;
    setMerging(true);
    try {
      const res = await socialApi.mergeContact(contact.id, mergeSourceId);
      setIdentities(res.identities);
      onIdentitiesChanged?.(res.identities);
      setShowMerge(false);
      setMergeSourceId('');
      setMergeQuery('');
      onToast(
        isAr
          ? `تم الدمج بنجاح (محادثات: ${res.summary.movedConversations}، رسائل: ${res.summary.movedMessages}، هويات: ${res.summary.movedIdentities}).`
          : `Merged cleanly (${res.summary.movedConversations} conversations, ${res.summary.movedMessages} messages, ${res.summary.movedIdentities} identities preserved).`
      );
      onMerged?.();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Merge failed.', 'err');
    } finally {
      setMerging(false);
    }
  }

  const mergeCandidates = allContacts
    .filter((c) => c.id !== contact.id)
    .filter((c) => {
      const q = mergeQuery.trim().toLowerCase();
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        (c.phone || '').toLowerCase().includes(q) ||
        (c.email || '').toLowerCase().includes(q)
      );
    })
    .slice(0, 20);

  return (
    <div className="pt-3 border-t space-y-2.5" style={{ borderColor: 'var(--ar-border-subtle)' }}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold" style={{ color: 'var(--ar-text-muted)' }}>
          <Link2 className="w-3.5 h-3.5" />
          <span>{isAr ? 'هويات التواصل' : 'Communication Identities'}</span>
        </div>
        <div className="flex items-center gap-2">
          {allContacts.length > 1 && (
            <button
              type="button"
              onClick={() => setShowMerge(true)}
              className="text-[10px] font-medium flex items-center gap-0.5 cursor-pointer"
              style={{ color: 'var(--ar-text-secondary)' }}
            >
              <GitMerge className="w-3 h-3" />
              <span>{isAr ? 'دمج' : 'Merge'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="text-[10px] font-medium flex items-center gap-0.5 cursor-pointer"
            style={{ color: 'var(--ar-primary-ink)' }}
          >
            <Plus className="w-3 h-3" />
            <span>{isAr ? 'ربط' : 'Link'}</span>
          </button>
        </div>
      </div>

      {showAdd && (
        <form
          onSubmit={(e) => void handleLink(e)}
          className="p-2.5 rounded-lg border space-y-2"
          style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)' }}
        >
          <select
            value={newPlatform}
            onChange={(e) => setNewPlatform(e.target.value as CommunicationPlatform)}
            className="ar-input w-full rounded px-2 py-1 text-xs"
          >
            <option value="facebook">Facebook (PSID)</option>
            <option value="instagram">Instagram (IGSID)</option>
            <option value="tiktok">TikTok (Open ID)</option>
            <option value="whatsapp">WhatsApp</option>
          </select>
          <input
            required
            value={newExternalId}
            onChange={(e) => setNewExternalId(e.target.value)}
            placeholder={isAr ? 'المعرّف الخارجي (ID / رقم)' : 'External ID / Handle'}
            className="ar-input w-full rounded px-2 py-1 text-xs font-mono"
          />
          <input
            value={newUsername}
            onChange={(e) => setNewUsername(e.target.value)}
            placeholder={isAr ? 'اسم المستخدم (اختياري)' : 'Username (optional)'}
            className="ar-input w-full rounded px-2 py-1 text-xs"
          />
          <div className="flex items-center justify-end gap-1.5">
            <button type="button" onClick={() => setShowAdd(false)} className="ar-btn-secondary px-2 py-1 rounded text-[11px] cursor-pointer">
              {isAr ? 'إلغاء' : 'Cancel'}
            </button>
            <button type="submit" disabled={submitting} className="ar-btn-primary px-2.5 py-1 rounded text-[11px] font-medium cursor-pointer disabled:opacity-60">
              {submitting ? <Loader2 className="w-3 h-3 animate-spin" /> : isAr ? 'حفظ' : 'Save'}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="text-[11px] flex items-center gap-1.5" style={{ color: 'var(--ar-text-muted)' }}>
          <Loader2 className="w-3 h-3 animate-spin" />
          <span>{isAr ? 'جاري التحميل...' : 'Loading...'}</span>
        </div>
      ) : identities.length === 0 ? (
        <p className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
          {isAr ? 'لا توجد هويات مرتبطة بعد.' : 'No communication identities linked yet.'}
        </p>
      ) : (
        <div className="space-y-1.5">
          {identities.map((ident) => (
            <div
              key={ident.id}
              className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-xs"
              style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)' }}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <PlatformTag platform={ident.platform} />
                  {ident.username && (
                    <span className="text-[10px] truncate" style={{ color: 'var(--ar-text-muted)' }}>
                      @{ident.username}
                    </span>
                  )}
                </div>
                <div dir="ltr" className="font-mono text-[10px] truncate mt-0.5 text-start" style={{ color: 'var(--ar-text-secondary)' }}>
                  {ident.externalId}
                </div>
              </div>
              {!ident.id.startsWith('wa_implicit_') && (
                <button
                  type="button"
                  onClick={() => void handleUnlink(ident.id)}
                  title={isAr ? 'إلغاء الربط' : `Unlink ${getPlatformDisplayName(ident.platform)}`}
                  className="p-1 rounded hover:opacity-80 cursor-pointer shrink-0"
                  style={{ color: 'var(--ar-text-muted)' }}
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {showMerge &&
        createPortal(
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
            <div className="ar-surface rounded-xl w-full max-w-md p-5 space-y-3 shadow-xl">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-bold flex items-center gap-2" style={{ color: 'var(--ar-text)' }}>
                  <GitMerge className="w-4 h-4" style={{ color: 'var(--ar-primary-ink)' }} />
                  <span>{isAr ? 'دمج جهة اتصال مكررة' : 'Merge Duplicate Contact'}</span>
                </h4>
                <button type="button" onClick={() => setShowMerge(false)} className="p-1 cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}>
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-xs" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr
                  ? `اختر جهة الاتصال التي تريد دمجها داخل "${contact.name}". سيتم الاحتفاظ بجميع الرسائل والمحادثات والوسوم والملاحظات والفرص وهويات التواصل بدون أي فقدان.`
                  : `Select a duplicate contact to merge into "${contact.name}". All messages, conversations, tags, notes, opportunities, tasks, assignments, and communication identities are preserved.`}
              </p>
              <input
                type="text"
                value={mergeQuery}
                onChange={(e) => setMergeQuery(e.target.value)}
                placeholder={isAr ? 'ابحث بالاسم أو الهاتف أو البريد...' : 'Search by name, phone, or email...'}
                className="ar-input w-full rounded-lg px-3 py-1.5 text-xs"
              />
              <div className="max-h-48 overflow-y-auto border rounded-lg divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                {mergeCandidates.map((c) => {
                  const selected = mergeSourceId === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setMergeSourceId(c.id)}
                      className="w-full text-start px-3 py-2 text-xs cursor-pointer transition-colors"
                      style={{
                        backgroundColor: selected ? 'var(--ar-primary-soft)' : 'transparent',
                        color: 'var(--ar-text)',
                      }}
                    >
                      <div className="font-semibold truncate">{c.name}</div>
                      <div dir="ltr" className="font-mono text-[10px] truncate text-start" style={{ color: 'var(--ar-text-muted)' }}>
                        {c.phone || c.email || c.id}
                      </div>
                    </button>
                  );
                })}
                {mergeCandidates.length === 0 && (
                  <div className="p-3 text-xs text-center" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr ? 'لا توجد جهات مطابقة.' : 'No matching contacts.'}
                  </div>
                )}
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button type="button" onClick={() => setShowMerge(false)} className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs cursor-pointer">
                  {isAr ? 'إلغاء' : 'Cancel'}
                </button>
                <button
                  type="button"
                  disabled={!mergeSourceId || merging}
                  onClick={() => void handleMerge()}
                  className="ar-btn-primary px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {merging && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{isAr ? 'تأكيد الدمج' : 'Confirm Merge'}</span>
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
