import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Link2,
  Loader2,
  Merge,
  RefreshCw,
  Search,
  UserPlus,
  X,
} from 'lucide-react';
import { calendarApi } from '../lib/calendarApi.ts';
import { connectGoogleWorkspace } from '../lib/firebase.ts';
import type { Lang } from '../lib/i18n.ts';
import type { GoogleContactEntry } from '../types.ts';

interface GoogleContactsModalProps {
  lang: Lang;
  onClose: () => void;
  onImported: () => Promise<void>;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

export function GoogleContactsModal({
  lang,
  onClose,
  onImported,
  onToast,
}: GoogleContactsModalProps) {
  const isAr = lang === 'ar';
  const [contacts, setContacts] = useState<GoogleContactEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [needsAuth, setNeedsAuth] = useState(false);
  const [search, setSearch] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const load = useCallback(async (q = '') => {
    setLoading(true);
    setNeedsAuth(false);
    try {
      const res = await calendarApi.listGoogleContacts(q);
      setContacts(res.contacts || []);
    } catch (err) {
      if ((err as { status?: number })?.status === 401) {
        setNeedsAuth(true);
      } else {
        onToast(err instanceof Error ? err.message : 'Failed to load Google Contacts.', 'err');
      }
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void load('');
  }, [load]);

  async function handleConnect() {
    try {
      const res = await connectGoogleWorkspace();
      await calendarApi.syncGoogleSession({
        email: res.user.email || undefined,
        displayName: res.user.displayName || undefined,
        photoUrl: res.user.photoURL || undefined,
      });
      await load(search);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Google connection failed.', 'err');
    }
  }

  async function handleAction(person: GoogleContactEntry, strategy: 'create' | 'link' | 'merge') {
    setBusyKey(person.resourceName);
    try {
      await calendarApi.importGoogleContact({
        strategy,
        person,
        targetContactId: person.duplicateMatch?.contactId,
      });
      onToast(
        strategy === 'create'
          ? isAr ? 'تم استيراد جهة الاتصال.' : 'Contact imported.'
          : strategy === 'merge'
            ? isAr ? 'تم دمج جهة الاتصال.' : 'Contact merged.'
            : isAr ? 'تم ربط جهة الاتصال.' : 'Contact linked.',
        'ok'
      );
      await onImported();
      await load(search);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Operation failed.', 'err');
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
      <div className="ar-card rounded-2xl w-full max-w-2xl max-h-[85vh] flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b flex items-center justify-between gap-3" style={{ borderColor: 'var(--ar-border)' }}>
          <div>
            <h2 className="text-xl font-display">{isAr ? 'جهات اتصال Google' : 'Google Contacts Sync'}</h2>
            <p className="text-xs" style={{ color: 'var(--ar-text-secondary)' }}>
              {isAr
                ? 'استيراد وربط ودمج جهات اتصال Google مع كشف التكرارات تلقائياً.'
                : 'Pull, link, or merge Google Contacts with automatic duplicate detection.'}
            </p>
          </div>
          <button type="button" onClick={onClose} className="p-1 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 border-b flex items-center gap-2" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void load(search);
            }}
            className="relative flex-1"
          >
            <Search className="w-3.5 h-3.5 absolute top-1/2 -translate-y-1/2 start-3" style={{ color: 'var(--ar-text-muted)' }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={isAr ? 'بحث في جهات اتصال Google...' : 'Search Google Contacts...'}
              className="ar-input w-full rounded-lg ps-8 pe-3 py-2 text-xs"
            />
          </form>
          <button
            type="button"
            onClick={() => void load(search)}
            className="ar-btn-secondary rounded-lg px-3 py-2 text-xs inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>{isAr ? 'تحديث' : 'Sync'}</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto divide-y p-2" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          {needsAuth ? (
            <div className="p-10 text-center space-y-3">
              <p className="text-xs" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr
                  ? 'اربط حساب Google لعرض ومزامنة جهات الاتصال.'
                  : 'Connect your Google account to browse and sync contacts.'}
              </p>
              <button
                type="button"
                onClick={() => void handleConnect()}
                className="ar-btn-primary rounded-lg px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                {isAr ? 'ربط Google' : 'Connect Google'}
              </button>
            </div>
          ) : loading && contacts.length === 0 ? (
            <div className="p-10 text-center">
              <Loader2 className="w-6 h-6 animate-spin mx-auto" style={{ color: 'var(--ar-primary)' }} />
            </div>
          ) : contacts.length === 0 ? (
            <div className="p-10 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'لا توجد جهات اتصال مطابقة.' : 'No Google contacts found.'}
            </div>
          ) : (
            contacts.map((person) => {
              const isBusy = busyKey === person.resourceName;
              return (
                <div key={person.resourceName} className="p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-semibold truncate">{person.name}</div>
                    <div className="truncate" style={{ color: 'var(--ar-text-muted)' }}>
                      {[person.email, person.phone, person.organization].filter(Boolean).join(' · ') || '—'}
                    </div>
                    {person.syncStatus === 'linked' && (
                      <span className="inline-flex items-center gap-1 text-[11px]" style={{ color: 'var(--ar-success)' }}>
                        <CheckCircle2 className="w-3 h-3" /> {isAr ? 'مرتبط بالفعل' : 'Linked'}
                      </span>
                    )}
                    {person.syncStatus === 'duplicate' && person.duplicateMatch && (
                      <span className="text-[11px]" style={{ color: 'var(--ar-warning)' }}>
                        {isAr ? 'تطابق محتمل مع:' : 'Possible match:'} {person.duplicateMatch.contactName} ({person.duplicateMatch.matchedBy})
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {person.syncStatus === 'duplicate' && person.duplicateMatch ? (
                      <>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleAction(person, 'link')}
                          className="ar-btn-secondary rounded-lg px-2.5 py-1.5 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Link2 className="w-3 h-3" /> {isAr ? 'ربط' : 'Link'}
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleAction(person, 'merge')}
                          className="ar-btn-primary rounded-lg px-2.5 py-1.5 font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Merge className="w-3 h-3" /> {isAr ? 'دمج' : 'Merge'}
                        </button>
                      </>
                    ) : person.syncStatus !== 'linked' ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleAction(person, 'create')}
                        className="ar-btn-primary rounded-lg px-2.5 py-1.5 font-semibold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <UserPlus className="w-3 h-3" /> {isAr ? 'استيراد' : 'Import'}
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
