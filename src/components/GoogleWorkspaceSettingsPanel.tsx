import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { User } from 'firebase/auth';
import {
  AlertCircle,
  CalendarDays,
  CheckCircle2,
  ExternalLink,
  FileSpreadsheet,
  FolderOpen,
  HardDrive,
  ListTodo,
  Loader2,
  LogOut,
  Mail,
  RefreshCw,
  Search,
  Send,
  Trash2,
  Upload,
  UserPlus,
  Users,
  Video,
  X,
} from 'lucide-react';
import {
  GoogleMeetWorkspaceTab,
  GoogleSheetsWorkspaceTab,
  GoogleTasksWorkspaceTab,
} from './GoogleWorkspaceExtraTabs.tsx';
import { api } from '../lib/api.ts';
import { calendarApi, type GoogleStatusPayload } from '../lib/calendarApi.ts';
import type { Lang } from '../lib/i18n.ts';
import {
  clearWorkspaceAccessToken,
  connectGoogleWorkspace,
  getWorkspaceAccessToken,
  logOut,
  subscribeWorkspaceAuth,
} from '../lib/firebase.ts';

interface GoogleWorkspaceSettingsPanelProps {
  tenantId: string;
  lang: Lang;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
  onContactsImported?: () => Promise<void>;
  onOpenYouTubeSettings?: () => void;
}

type WorkspaceTab = 'contacts' | 'gmail' | 'drive' | 'sheets' | 'tasks' | 'meet';

interface GooglePerson {
  resourceName: string;
  name: string;
  email: string;
  phone: string;
  organization: string;
}

interface GmailMessageItem {
  id: string;
  threadId: string;
  subject: string;
  from: string;
  date: string;
  snippet: string;
}

interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string;
  size?: string;
  webViewLink?: string;
}

interface ConfirmDialogState {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
}

function formatFileSize(bytesStr?: string): string {
  const bytes = Number(bytesStr || 0);
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getHeader(headers: Array<{ name?: string; value?: string }> | undefined, key: string): string {
  const match = (headers || []).find((h) => h.name?.toLowerCase() === key.toLowerCase());
  return match?.value || '';
}

function encodeBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function GoogleWorkspaceSettingsPanel({
  tenantId,
  lang,
  onToast,
  onContactsImported,
  onOpenYouTubeSettings,
}: GoogleWorkspaceSettingsPanelProps) {
  const isAr = lang === 'ar';

  const [isCheckingAuth, setIsCheckingAuth] = useState(true);
  const [isCheckingStatus, setIsCheckingStatus] = useState(true);
  const [needsAuth, setNeedsAuth] = useState(true);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('contacts');
  const [query, setQuery] = useState('');

  const [contacts, setContacts] = useState<GooglePerson[]>([]);
  const [messages, setMessages] = useState<GmailMessageItem[]>([]);
  const [files, setFiles] = useState<DriveFileItem[]>([]);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState(false);
  const [googleStatus, setGoogleStatus] = useState<GoogleStatusPayload | null>(null);

  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);

  // Gmail compose state
  const [showCompose, setShowCompose] = useState(false);
  const [composeTo, setComposeTo] = useState('');
  const [composeSubject, setComposeSubject] = useState('');
  const [composeBody, setComposeBody] = useState('');

  const refreshGoogleStatus = useCallback(async () => {
    setIsCheckingStatus(true);
    try {
      const res = await calendarApi.getGoogleStatus();
      setGoogleStatus(res);
    } catch {
      // Keep prior status on transient fetch error
    } finally {
      setIsCheckingStatus(false);
    }
  }, []);

  useEffect(() => {
    void refreshGoogleStatus();
  }, [tenantId, refreshGoogleStatus]);

  useEffect(() => {
    const unsubscribe = subscribeWorkspaceAuth(
      (signedInUser, accessToken) => {
        setUser(signedInUser);
        setToken(accessToken);
        setNeedsAuth(false);
        setIsCheckingAuth(false);
      },
      () => {
        setUser(null);
        setToken(null);
        setNeedsAuth(true);
        setIsCheckingAuth(false);
      }
    );
    return unsubscribe;
  }, []);

  const handleAuthFailure = useCallback(
    (msg?: string) => {
      clearWorkspaceAccessToken();
      setToken(null);
      setNeedsAuth(true);
      setAuthNotice(
        msg ||
          (isAr
            ? 'انتهت صلاحية جلسة Google. أعد الاتصال للمتابعة.'
            : 'Your Google session expired. Please reconnect to continue.')
      );
    },
    [isAr]
  );

  const fetchWithWorkspaceToken = useCallback(
    async (url: string, init: RequestInit = {}) => {
      const accessToken = token || (await getWorkspaceAccessToken());
      if (!accessToken) {
        handleAuthFailure();
        throw new Error('Unauthorized');
      }
      const headers = new Headers(init.headers);
      headers.set('Authorization', `Bearer ${accessToken}`);
      const res = await fetch(url, { ...init, headers });
      if (res.status === 401) {
        handleAuthFailure();
        throw new Error(isAr ? 'انتهت صلاحية رمز Google.' : 'Google access token expired.');
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const apiError = body?.error?.message || `${res.status} ${res.statusText}`;
        throw new Error(apiError);
      }
      return res;
    },
    [token, handleAuthFailure, isAr]
  );

  const loadTabData = useCallback(
    async (tab: WorkspaceTab, searchText = '') => {
      if (!token) return;
      setLoading(true);
      setErrorMsg(null);
      try {
        if (tab === 'contacts') {
          const url = searchText.trim()
            ? `https://people.googleapis.com/v1/people:searchContacts?query=${encodeURIComponent(
                searchText.trim()
              )}&readMask=names,emailAddresses,phoneNumbers,organizations&pageSize=30`
            : 'https://people.googleapis.com/v1/people/me/connections?personFields=names,emailAddresses,phoneNumbers,organizations&pageSize=50&sortOrder=LAST_MODIFIED_DESCENDING';
          const res = await fetchWithWorkspaceToken(url);
          const data = await res.json();
          const rawList = searchText.trim()
            ? (data.results || []).map((r: { person?: Record<string, unknown> }) => r.person).filter(Boolean)
            : data.connections || [];
          const mapped: GooglePerson[] = rawList.map((p: Record<string, any>) => ({
            resourceName: String(p.resourceName || ''),
            name: String(p.names?.[0]?.displayName || p.emailAddresses?.[0]?.value || (isAr ? 'بدون اسم' : 'Unnamed')),
            email: String(p.emailAddresses?.[0]?.value || ''),
            phone: String(p.phoneNumbers?.[0]?.value || ''),
            organization: String(p.organizations?.[0]?.name || ''),
          }));
          setContacts(mapped);
        } else if (tab === 'gmail') {
          const listUrl = searchText.trim()
            ? `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=15&q=${encodeURIComponent(
                searchText.trim()
              )}`
            : 'https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=15';
          const listRes = await fetchWithWorkspaceToken(listUrl);
          const listData = await listRes.json();
          const ids: Array<{ id: string; threadId: string }> = listData.messages || [];
          const details = await Promise.all(
            ids.map(async (item) => {
              const dRes = await fetchWithWorkspaceToken(
                `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(
                  item.id
                )}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date`
              );
              const d = await dRes.json();
              return {
                id: String(d.id || item.id),
                threadId: String(d.threadId || item.threadId),
                subject: getHeader(d.payload?.headers, 'Subject') || (isAr ? '(بدون عنوان)' : '(No subject)'),
                from: getHeader(d.payload?.headers, 'From') || '—',
                date: getHeader(d.payload?.headers, 'Date') || '',
                snippet: String(d.snippet || ''),
              };
            })
          );
          setMessages(details);
        } else if (tab === 'drive') {
          const qParts = ['trashed = false'];
          if (searchText.trim()) {
            const safeTerm = searchText.trim().replace(/'/g, "\\'");
            qParts.push(`name contains '${safeTerm}'`);
          }
          const url = `https://www.googleapis.com/drive/v3/files?pageSize=30&orderBy=modifiedTime%20desc&fields=files(id,name,mimeType,modifiedTime,size,webViewLink)&q=${encodeURIComponent(
            qParts.join(' and ')
          )}`;
          const res = await fetchWithWorkspaceToken(url);
          const data = await res.json();
          setFiles((data.files || []) as DriveFileItem[]);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to load Google Workspace data.';
        setErrorMsg(msg);
      } finally {
        setLoading(false);
      }
    },
    [token, fetchWithWorkspaceToken, isAr]
  );

  useEffect(() => {
    if (token && !needsAuth) {
      void loadTabData(activeTab, '');
      setQuery('');
    }
  }, [token, needsAuth, activeTab, loadTabData]);

  const handleUnifiedConnect = async () => {
    setIsConnecting(true);
    setAuthNotice(null);
    setErrorMsg(null);
    try {
      const status = googleStatus || (await calendarApi.getGoogleStatus().catch(() => null));
      if (status?.offlineOAuthConfigured) {
        const res = await calendarApi.startGoogleOfflineOAuth('/app?settingsTab=integrations&googleStatus=connected');
        const targetUrl = res.authUrl || res.url;
        if (targetUrl) {
          window.location.href = targetUrl;
          return;
        }
      }
      const res = await connectGoogleWorkspace();
      setUser(res.user);
      setToken(res.accessToken);
      setNeedsAuth(false);
      await calendarApi
        .syncGoogleSession({
          email: res.user.email || undefined,
          displayName: res.user.displayName || undefined,
          photoUrl: res.user.photoURL || undefined,
        })
        .then(() => calendarApi.getGoogleStatus().then(setGoogleStatus))
        .catch(() => undefined);
      onToast(
        isAr
          ? 'تم ربط حساب Google بنجاح وتفعيل الخدمات المتاحة.'
          : 'Google Account connected successfully across supported services.',
        'ok'
      );
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : isAr
            ? 'تعذّر إتمام ربط حساب Google. يرجى المحاولة مرة أخرى.'
            : 'Unable to complete Google Account connection. Please try again.';
      setAuthNotice(msg);
    } finally {
      setIsConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    setIsDisconnecting(true);
    try {
      await calendarApi.disconnectGoogle().catch(() => undefined);
      await logOut().catch(() => undefined);
      onToast(
        isAr
          ? 'تم فصل حساب Google (دون التأثير على اتصال YouTube المستقل).'
          : 'Google Account disconnected (YouTube connection remains unaffected).',
        'ok'
      );
    } finally {
      clearWorkspaceAccessToken();
      setToken(null);
      setUser(null);
      setNeedsAuth(true);
      setContacts([]);
      setMessages([]);
      setFiles([]);
      setErrorMsg(null);
      setIsDisconnecting(false);
      void refreshGoogleStatus();
    }
  };

  const requestImportContact = (person: GooglePerson) => {
    setConfirmDialog({
      title: isAr ? 'استيراد جهة اتصال إلى CRM' : 'Import contact to CRM',
      message: isAr
        ? `هل تريد إضافة "${person.name}" (${person.phone || person.email || '—'}) إلى جهات اتصال CRM؟`
        : `Add "${person.name}" (${person.phone || person.email || '—'}) into this workspace's CRM contacts?`,
      confirmLabel: isAr ? 'استيراد' : 'Import',
      onConfirm: async () => {
        setBusyAction(true);
        try {
          await api.createContact(tenantId, {
            name: person.name,
            email: person.email || undefined,
            phone: person.phone || '',
            company: person.organization || undefined,
            source: 'google_contacts',
          });
          onToast(isAr ? 'تم استيراد جهة الاتصال إلى CRM' : 'Contact imported to CRM', 'ok');
          if (onContactsImported) await onContactsImported();
        } catch (err) {
          onToast(err instanceof Error ? err.message : 'Failed to import contact.', 'err');
        } finally {
          setBusyAction(false);
          setConfirmDialog(null);
        }
      },
    });
  };

  const requestSendEmail = () => {
    if (!composeTo.trim() || !composeSubject.trim()) {
      onToast(isAr ? 'أدخل المستلم والعنوان أولاً' : 'Recipient and subject are required.', 'err');
      return;
    }
    setConfirmDialog({
      title: isAr ? 'تأكيد إرسال البريد الإلكتروني' : 'Confirm sending email',
      message: isAr
        ? `هل تريد إرسال رسالة "${composeSubject.trim()}" إلى ${composeTo.trim()} عبر حساب Gmail الخاص بك؟`
        : `Send "${composeSubject.trim()}" to ${composeTo.trim()} from your Gmail account?`,
      confirmLabel: isAr ? 'إرسال البريد' : 'Send email',
      onConfirm: async () => {
        setBusyAction(true);
        try {
          const mime = [
            `To: ${composeTo.trim()}`,
            `Subject: ${composeSubject.trim()}`,
            'Content-Type: text/plain; charset="UTF-8"',
            '',
            composeBody,
          ].join('\r\n');
          await fetchWithWorkspaceToken('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ raw: encodeBase64Url(mime) }),
          });
          onToast(isAr ? 'تم إرسال البريد الإلكتروني' : 'Email sent via Gmail', 'ok');
          setShowCompose(false);
          setComposeTo('');
          setComposeSubject('');
          setComposeBody('');
          void loadTabData('gmail', query);
        } catch (err) {
          onToast(err instanceof Error ? err.message : 'Failed to send email.', 'err');
        } finally {
          setBusyAction(false);
          setConfirmDialog(null);
        }
      },
    });
  };

  const requestTrashEmail = (msg: GmailMessageItem) => {
    setConfirmDialog({
      title: isAr ? 'نقل الرسالة إلى المهملات؟' : 'Move email to Trash?',
      message: isAr
        ? `هل تريد نقل رسالة "${msg.subject}" من ${msg.from} إلى سلة مهملات Gmail؟`
        : `Move "${msg.subject}" from ${msg.from} to Gmail Trash?`,
      confirmLabel: isAr ? 'نقل للمهملات' : 'Move to Trash',
      danger: true,
      onConfirm: async () => {
        setBusyAction(true);
        try {
          await fetchWithWorkspaceToken(
            `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(msg.id)}/trash`,
            { method: 'POST' }
          );
          setMessages((prev) => prev.filter((m) => m.id !== msg.id));
          onToast(isAr ? 'تم نقل الرسالة إلى المهملات' : 'Email moved to Trash', 'ok');
        } catch (err) {
          onToast(err instanceof Error ? err.message : 'Failed to trash email.', 'err');
        } finally {
          setBusyAction(false);
          setConfirmDialog(null);
        }
      },
    });
  };

  const handleDriveFileSelected = (file: File | undefined) => {
    if (!file) return;
    setConfirmDialog({
      title: isAr ? 'رفع ملف إلى Google Drive؟' : 'Upload file to Google Drive?',
      message: isAr
        ? `هل تريد رفع "${file.name}" (${formatFileSize(String(file.size))}) إلى Google Drive الخاص بك؟`
        : `Upload "${file.name}" (${formatFileSize(String(file.size))}) to your Google Drive?`,
      confirmLabel: isAr ? 'رفع الملف' : 'Upload file',
      onConfirm: async () => {
        setBusyAction(true);
        try {
          const metadata = { name: file.name, mimeType: file.type || 'application/octet-stream' };
          const form = new FormData();
          form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
          form.append('file', file);
          await fetchWithWorkspaceToken(
            'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name',
            { method: 'POST', body: form }
          );
          onToast(isAr ? 'تم رفع الملف إلى Google Drive' : 'File uploaded to Google Drive', 'ok');
          void loadTabData('drive', query);
        } catch (err) {
          onToast(err instanceof Error ? err.message : 'Failed to upload file.', 'err');
        } finally {
          setBusyAction(false);
          setConfirmDialog(null);
        }
      },
    });
  };

  const requestDeleteDriveFile = (file: DriveFileItem) => {
    setConfirmDialog({
      title: isAr ? 'حذف ملف من Google Drive؟' : 'Delete file from Google Drive?',
      message: isAr
        ? `هل أنت متأكد من حذف "${file.name}" نهائياً من Google Drive؟ لا يمكن التراجع عن هذا الإجراء.`
        : `Permanently delete "${file.name}" from Google Drive? This action cannot be undone.`,
      confirmLabel: isAr ? 'حذف الملف' : 'Delete file',
      danger: true,
      onConfirm: async () => {
        setBusyAction(true);
        try {
          await fetchWithWorkspaceToken(
            `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}`,
            { method: 'DELETE' }
          );
          setFiles((prev) => prev.filter((f) => f.id !== file.id));
          onToast(isAr ? 'تم حذف الملف' : 'File deleted from Google Drive', 'ok');
        } catch (err) {
          onToast(err instanceof Error ? err.message : 'Failed to delete file.', 'err');
        } finally {
          setBusyAction(false);
          setConfirmDialog(null);
        }
      },
    });
  };

  const effectiveConn =
    googleStatus?.effectiveConnection ||
    (googleStatus?.userConnection?.status === 'connected' ? googleStatus.userConnection : null) ||
    (googleStatus?.connection?.status === 'connected' ? googleStatus.connection : null) ||
    null;
  const isServerConnected = effectiveConn?.status === 'connected';
  const needsReauth = effectiveConn?.status === 'needs_reauth' || effectiveConn?.status === 'error';
  const isBrowserConnected = Boolean(!needsAuth && token);
  const isConnected = isServerConnected || isBrowserConnected;
  const hasOfflineRefresh = effectiveConn?.authMode === 'offline_oauth' && Boolean(effectiveConn?.hasRefreshToken);
  const connectedEmail = effectiveConn?.email || user?.email || '';
  const connectedName = effectiveConn?.displayName || user?.displayName || (isAr ? 'حساب Google متصل' : 'Google Account');
  const connectedPhoto = effectiveConn?.photoUrl || user?.photoURL || '';
  const connectionScopeLabel =
    googleStatus?.connectionScope === 'tenant'
      ? isAr
        ? 'مساحة العمل + الحساب الشخصي'
        : 'Workspace & Personal'
      : googleStatus?.connectionScope === 'user'
        ? isAr
          ? 'حساب المستخدم'
          : 'Personal Account'
        : isAr
          ? 'جلسة المتصفح'
          : 'Browser Session';

  const serviceCards = [
    {
      id: 'gmail',
      icon: Mail,
      title: 'Gmail',
      location: isAr ? 'مفعّل داخل Chatbox (البريد الإلكتروني)' : 'Active inside Chatbox (Email)',
      enabled: Boolean(googleStatus?.services?.gmail ?? effectiveConn?.gmailAccessGranted ?? isBrowserConnected),
    },
    {
      id: 'drive',
      icon: HardDrive,
      title: 'Google Drive',
      location: isAr ? 'مفعّل داخل Storage ووسائط المحتوى (مجلد content)' : 'Active inside Storage & Content Media (content/)',
      enabled: Boolean(googleStatus?.services?.drive ?? effectiveConn?.driveAccessGranted ?? isBrowserConnected),
    },
    {
      id: 'calendar',
      icon: CalendarDays,
      title: 'Google Calendar',
      location: isAr ? 'مفعّل داخل Calendar والحجوزات والجدولة' : 'Active inside Calendar & Booking/Scheduling',
      enabled: Boolean(googleStatus?.services?.calendar ?? effectiveConn?.calendarAccessGranted ?? isBrowserConnected),
    },
    {
      id: 'contacts',
      icon: Users,
      title: 'Google Contacts',
      location: isAr ? 'مفعّل داخل إدارة جهات الاتصال (Contacts)' : 'Active inside Contacts management',
      enabled: Boolean(googleStatus?.services?.contacts ?? effectiveConn?.contactsAccessGranted ?? isBrowserConnected),
    },
  ];

  const youtubeIndependentCard = (
    <div
      className="ar-card p-4 flex flex-wrap items-center justify-between gap-3 border"
      style={{ borderColor: 'var(--ar-border-subtle)' }}
    >
      <div className="flex items-start gap-3 min-w-0">
        <div
          className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
          style={{ backgroundColor: 'rgba(239, 68, 68, 0.12)', color: '#dc2626' }}
        >
          <Video className="w-4 h-4" />
        </div>
        <div className="min-w-0 space-y-0.5">
          <div className="text-xs font-semibold flex flex-wrap items-center gap-2" style={{ color: 'var(--ar-text)' }}>
            <span>{isAr ? 'YouTube — اتصال مستقل تمامًا' : 'YouTube — Independent Connection'}</span>
            <span
              className="px-2 py-0.5 rounded-full text-[10px] font-medium"
              style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-secondary)' }}
            >
              {isAr ? 'OAuth منفصل' : 'Separate OAuth'}
            </span>
          </div>
          <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr
              ? 'يستخدم YouTube إعدادات OAuth مستقلة داخل قسم التواصل الاجتماعي (Connect YouTube). ربط أو فصل حساب Google الموحّد لا يؤثر على قناة YouTube والعكس صحيح.'
              : 'YouTube uses its own dedicated OAuth flow under Social Media (Connect YouTube). Connecting or disconnecting your Google Account never affects YouTube, and vice versa.'}
          </p>
        </div>
      </div>
      {onOpenYouTubeSettings && (
        <button
          type="button"
          onClick={onOpenYouTubeSettings}
          className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
        >
          <span>{isAr ? 'إدارة Connect YouTube' : 'Manage Connect YouTube'}</span>
          <ExternalLink className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );

  if (isCheckingAuth && isCheckingStatus) {
    return (
      <div className="ar-card p-8 flex items-center justify-center gap-2 text-sm" style={{ color: 'var(--ar-text-muted)' }}>
        <Loader2 className="w-4 h-4 animate-spin" />
        <span>{isAr ? 'جاري التحقق من اتصال حساب Google...' : 'Checking Google Account connection...'}</span>
      </div>
    );
  }

  if (!isConnected) {
    return (
      <div className="space-y-4 max-w-3xl">
        <div className="ar-card p-6 sm:p-8 space-y-5">
          <div className="space-y-2">
            <h3 className="text-lg font-bold" style={{ color: 'var(--ar-text)' }}>
              {isAr ? 'اتصال حساب Google الموحّد' : 'Unified Google Account Connection'}
            </h3>
            <p className="text-sm leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
              {isAr
                ? 'اربط حساب Google الخاص بك مرة واحدة فقط لتفعيل جميع خدمات Google المدعومة داخل MARKA تلقائيًا: Gmail داخل Chatbox، وGoogle Drive داخل Storage ووسائط المحتوى، وGoogle Calendar داخل الحجوزات والجدولة، وGoogle Contacts داخل جهات الاتصال.'
                : 'Connect your Google Account once to activate all supported Google services across MARKA: Gmail inside Chatbox, Google Drive inside Storage & Content Media, Google Calendar inside Booking & Scheduling, and Google Contacts inside Contacts.'}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {serviceCards.map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.id}
                  className="rounded-lg border p-3.5 flex items-start gap-3"
                  style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface-muted)' }}
                >
                  <div
                    className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                    style={{ backgroundColor: 'var(--ar-surface)', color: 'var(--ar-primary)' }}
                  >
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>{item.title}</div>
                    <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>{item.location}</div>
                  </div>
                </div>
              );
            })}
          </div>

          {authNotice && (
            <div
              className="flex items-start gap-2 rounded-lg border px-3 py-2.5 text-xs"
              style={{
                borderColor: 'var(--ar-danger)',
                backgroundColor: 'var(--ar-danger-soft)',
                color: 'var(--ar-danger)',
              }}
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{authNotice}</span>
            </div>
          )}

          <div className="pt-1 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void handleUnifiedConnect()}
              disabled={isConnecting}
              className="inline-flex items-center gap-3 rounded-lg border px-5 py-2.5 text-sm font-semibold bg-white text-[#1f1f1f] border-[#747775] hover:bg-[#f8f9fa] transition-colors cursor-pointer disabled:opacity-60 shadow-sm"
            >
              {isConnecting ? (
                <Loader2 className="w-4 h-4 animate-spin text-[#4285F4]" />
              ) : (
                <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
                  <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
                  <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
                  <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
                  <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
                </svg>
              )}
              <span>
                {isConnecting
                  ? isAr
                    ? 'جاري ربط حساب Google...'
                    : 'Connecting Google Account...'
                  : isAr
                    ? 'ربط حساب Google'
                    : 'Connect Google Account'}
              </span>
            </button>
            <span className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
              {googleStatus?.offlineOAuthConfigured
                ? isAr
                  ? 'اتصال موحّد يدعم Refresh Token والمزامنة الخلفية التلقائية.'
                  : 'Single OAuth connection with refresh token & background sync.'
                : isAr
                  ? 'اتصال موحّد يفعّل جميع خدمات Google المدعومة تلقائيًا.'
                  : 'Single connection activating all supported Google services.'}
            </span>
          </div>
        </div>

        {youtubeIndependentCard}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Unified connected account header */}
      <div className="ar-card p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            {connectedPhoto ? (
              <img src={connectedPhoto} alt={connectedName} className="w-10 h-10 rounded-full shrink-0" />
            ) : (
              <div
                className="w-10 h-10 rounded-full flex items-center justify-center text-sm font-bold shrink-0"
                style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
              >
                {(connectedName || connectedEmail || 'G').slice(0, 1).toUpperCase()}
              </div>
            )}
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold truncate" style={{ color: 'var(--ar-text)' }}>
                  {connectedName}
                </span>
                <span
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold"
                  style={{ backgroundColor: 'rgba(16, 185, 129, 0.14)', color: 'var(--ar-success)' }}
                >
                  <CheckCircle2 className="w-3 h-3" />
                  <span>{isAr ? 'متصل' : 'Connected'}</span>
                </span>
                <span
                  className="px-2 py-0.5 rounded-full text-[10px] font-medium"
                  style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-secondary)' }}
                >
                  {hasOfflineRefresh
                    ? isAr
                      ? 'مزامنة خلفية (Refresh Token)'
                      : 'Offline OAuth · Background Sync'
                    : isAr
                      ? 'جلسة متصفح'
                      : 'Browser Session'}
                </span>
                <span
                  className="px-2 py-0.5 rounded-full text-[10px] font-medium"
                  style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-muted)' }}
                >
                  {connectionScopeLabel}
                </span>
              </div>
              <div className="text-xs truncate" dir="ltr" style={{ color: 'var(--ar-text-muted)', textAlign: isAr ? 'right' : 'left' }}>
                {connectedEmail || '—'}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(needsReauth || (!hasOfflineRefresh && googleStatus?.offlineOAuthConfigured)) && (
              <button
                type="button"
                onClick={() => void handleUnifiedConnect()}
                disabled={isConnecting}
                className="ar-btn-primary px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {isConnecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                <span>
                  {needsReauth
                    ? isAr
                      ? 'إعادة ربط حساب Google'
                      : 'Reconnect Google Account'
                    : isAr
                      ? 'ترقية للمزامنة الخلفية'
                      : 'Upgrade to Background Sync'}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                void refreshGoogleStatus();
                if (isBrowserConnected) void loadTabData(activeTab, query);
              }}
              className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading || isCheckingStatus ? 'animate-spin' : ''}`} />
              <span>{isAr ? 'تحديث' : 'Refresh'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleDisconnect()}
              disabled={isDisconnecting}
              className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>{isAr ? 'فصل حساب Google' : 'Disconnect Google Account'}</span>
            </button>
          </div>
        </div>

        {/* Active Google Services across MARKA */}
        <div className="pt-3 border-t space-y-2.5" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          <div className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'الخدمات المفعّلة بهذا الاتصال الموحّد' : 'Services Activated by This Unified Connection'}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {serviceCards.map((svc) => {
              const Icon = svc.icon;
              return (
                <div
                  key={svc.id}
                  className="rounded-lg border p-3 space-y-1.5"
                  style={{
                    borderColor: svc.enabled ? 'rgba(16, 185, 129, 0.35)' : 'var(--ar-border-subtle)',
                    backgroundColor: 'var(--ar-surface-muted)',
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Icon className="w-3.5 h-3.5 shrink-0" style={{ color: svc.enabled ? 'var(--ar-success)' : 'var(--ar-text-muted)' }} />
                      <span className="text-xs font-semibold truncate" style={{ color: 'var(--ar-text)' }}>
                        {svc.title}
                      </span>
                    </div>
                    <span
                      className="text-[10px] font-medium px-1.5 py-0.5 rounded-full shrink-0"
                      style={{
                        backgroundColor: svc.enabled ? 'rgba(16, 185, 129, 0.14)' : 'var(--ar-surface)',
                        color: svc.enabled ? 'var(--ar-success)' : 'var(--ar-text-muted)',
                      }}
                    >
                      {svc.enabled ? (isAr ? 'مفعّل' : 'Active') : isAr ? 'صلاحية غير مفعّلة' : 'Not granted'}
                    </span>
                  </div>
                  <div className="text-[11px] leading-snug" style={{ color: 'var(--ar-text-muted)' }}>
                    {svc.location}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {youtubeIndependentCard}

      {/* Interactive Workspace Explorer (available when interactive browser session is active) */}
      {isBrowserConnected && (
        <div className="ar-card p-4 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg w-fit" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
              {([
                { id: 'contacts', label: isAr ? 'جهات الاتصال' : 'Contacts', icon: Users },
                { id: 'gmail', label: 'Gmail', icon: Mail },
                { id: 'drive', label: 'Drive', icon: HardDrive },
                { id: 'sheets', label: 'Sheets', icon: FileSpreadsheet },
                { id: 'tasks', label: 'Tasks', icon: ListTodo },
                { id: 'meet', label: 'Meet', icon: Video },
              ] as const).map((t) => {
                const Icon = t.icon;
                const active = activeTab === t.id;
                return (
                  <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer"
                  style={{
                    backgroundColor: active ? 'var(--ar-surface)' : 'transparent',
                    color: active ? 'var(--ar-text)' : 'var(--ar-text-secondary)',
                  }}
                >
                  <Icon className="w-3.5 h-3.5" style={{ color: active ? 'var(--ar-primary)' : 'var(--ar-text-muted)' }} />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void loadTabData(activeTab, query);
              }}
              className="flex items-center gap-1.5"
            >
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute start-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--ar-text-muted)' }} />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={isAr ? 'بحث...' : 'Search...'}
                  className="ar-input ps-8 pe-3 py-1.5 rounded-lg text-xs w-44 sm:w-56"
                />
              </div>
              <button type="submit" className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer">
                {isAr ? 'بحث' : 'Go'}
              </button>
            </form>

            {activeTab === 'gmail' && (
              <button
                type="button"
                onClick={() => setShowCompose(true)}
                className="ar-btn-primary px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{isAr ? 'رسالة جديدة' : 'Compose'}</span>
              </button>
            )}

            {activeTab === 'drive' && (
              <label className="ar-btn-primary px-3 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>{isAr ? 'رفع ملف' : 'Upload'}</span>
                <input
                  type="file"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    handleDriveFileSelected(f);
                  }}
                />
              </label>
            )}
          </div>
        </div>

        {errorMsg && (
          <div
            className="rounded-lg border px-3 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2"
            style={{ borderColor: 'var(--ar-danger)', backgroundColor: 'var(--ar-danger-soft)', color: 'var(--ar-danger)' }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span className="break-words">{errorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => void loadTabData(activeTab, query)}
              className="ar-btn-secondary px-2.5 py-1 rounded-md text-xs cursor-pointer"
            >
              {isAr ? 'إعادة المحاولة' : 'Retry'}
            </button>
          </div>
        )}

        {activeTab === 'sheets' ? (
          <GoogleSheetsWorkspaceTab
            lang={lang}
            searchQuery={query}
            fetchWithToken={fetchWithWorkspaceToken}
            onToast={onToast}
            onRequestConfirm={setConfirmDialog}
            setBusyAction={setBusyAction}
            closeConfirm={() => setConfirmDialog(null)}
          />
        ) : activeTab === 'tasks' ? (
          <GoogleTasksWorkspaceTab
            lang={lang}
            searchQuery={query}
            fetchWithToken={fetchWithWorkspaceToken}
            onToast={onToast}
            onRequestConfirm={setConfirmDialog}
            setBusyAction={setBusyAction}
            closeConfirm={() => setConfirmDialog(null)}
          />
        ) : activeTab === 'meet' ? (
          <GoogleMeetWorkspaceTab
            lang={lang}
            searchQuery={query}
            fetchWithToken={fetchWithWorkspaceToken}
            onToast={onToast}
            onRequestConfirm={setConfirmDialog}
            setBusyAction={setBusyAction}
            closeConfirm={() => setConfirmDialog(null)}
          />
        ) : loading ? (
          <div className="space-y-2 py-2">
            {[1, 2, 3, 4].map((i) => (
              <div
                key={i}
                className="h-12 rounded-lg animate-pulse"
                style={{ backgroundColor: 'var(--ar-surface-muted)' }}
              />
            ))}
          </div>
        ) : activeTab === 'contacts' ? (
          contacts.length === 0 ? (
            <div className="py-10 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'لم يتم العثور على جهات اتصال في Google.' : 'No Google Contacts found.'}
            </div>
          ) : (
            <div className="divide-y">
              {contacts.map((person) => (
                <div key={person.resourceName} className="py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium truncate" style={{ color: 'var(--ar-text)' }}>{person.name}</div>
                    <div className="text-xs flex flex-wrap items-center gap-x-3 gap-y-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                      {person.email && <span dir="ltr">{person.email}</span>}
                      {person.phone && <span dir="ltr" className="font-mono">{person.phone}</span>}
                      {person.organization && <span>{person.organization}</span>}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => requestImportContact(person)}
                    className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>{isAr ? 'استيراد إلى CRM' : 'Import to CRM'}</span>
                  </button>
                </div>
              ))}
            </div>
          )
        ) : activeTab === 'gmail' ? (
          messages.length === 0 ? (
            <div className="py-10 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'لم يتم العثور على رسائل Gmail.' : 'No Gmail messages found.'}
            </div>
          ) : (
            <div className="divide-y">
              {messages.map((msg) => (
                <div key={msg.id} className="py-3 flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="text-sm font-semibold truncate" style={{ color: 'var(--ar-text)' }}>{msg.subject}</div>
                    <div className="text-[11px] flex flex-wrap gap-x-3" style={{ color: 'var(--ar-text-muted)' }}>
                      <span dir="ltr">{msg.from}</span>
                      {msg.date && <span dir="ltr">{msg.date}</span>}
                    </div>
                    {msg.snippet && (
                      <div className="text-xs line-clamp-2" style={{ color: 'var(--ar-text-secondary)' }}>{msg.snippet}</div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => requestTrashEmail(msg)}
                    title={isAr ? 'نقل للمهملات' : 'Move to Trash'}
                    aria-label={isAr ? 'نقل للمهملات' : 'Move to Trash'}
                    className="ar-btn-secondary p-2 rounded-lg cursor-pointer shrink-0"
                    style={{ color: 'var(--ar-danger)' }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )
        ) : files.length === 0 ? (
          <div className="py-10 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr ? 'لم يتم العثور على ملفات في Google Drive.' : 'No Google Drive files found.'}
          </div>
        ) : (
          <div className="divide-y">
            {files.map((file) => (
              <div key={file.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <FolderOpen className="w-4 h-4 shrink-0" style={{ color: 'var(--ar-primary)' }} />
                  <div className="min-w-0">
                    <div className="text-sm font-medium truncate" style={{ color: 'var(--ar-text)' }}>{file.name}</div>
                    <div className="text-[11px] flex flex-wrap gap-x-3" style={{ color: 'var(--ar-text-muted)' }}>
                      <span dir="ltr">{file.mimeType}</span>
                      <span>{formatFileSize(file.size)}</span>
                      {file.modifiedTime && <span dir="ltr">{new Date(file.modifiedTime).toLocaleDateString()}</span>}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {file.webViewLink && (
                    <a
                      href={file.webViewLink}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs inline-flex items-center gap-1"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>{isAr ? 'فتح' : 'Open'}</span>
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => requestDeleteDriveFile(file)}
                    title={isAr ? 'حذف الملف' : 'Delete file'}
                    aria-label={isAr ? 'حذف الملف' : 'Delete file'}
                    className="ar-btn-secondary p-2 rounded-lg cursor-pointer"
                    style={{ color: 'var(--ar-danger)' }}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      )}

      {/* Gmail Compose Modal */}
      {showCompose &&
        createPortal(
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
            <div
              className="ar-card w-full max-w-lg p-5 space-y-4 shadow-xl"
              dir={isAr ? 'rtl' : 'ltr'}
            >
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-bold" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'إنشاء رسالة Gmail جديدة' : 'Compose Gmail Message'}
                </h4>
                <button type="button" onClick={() => setShowCompose(false)} className="p-1 cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}>
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="space-y-3">
                <input
                  type="email"
                  dir="ltr"
                  value={composeTo}
                  onChange={(e) => setComposeTo(e.target.value)}
                  placeholder={isAr ? 'إلى (البريد الإلكتروني)' : 'To (email address)'}
                  className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                />
                <input
                  value={composeSubject}
                  onChange={(e) => setComposeSubject(e.target.value)}
                  placeholder={isAr ? 'عنوان الرسالة' : 'Subject'}
                  className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                />
                <textarea
                  rows={5}
                  value={composeBody}
                  onChange={(e) => setComposeBody(e.target.value)}
                  placeholder={isAr ? 'نص الرسالة...' : 'Message body...'}
                  className="ar-input w-full rounded-lg px-3 py-2 text-sm resize-y"
                />
              </div>
              <div className="flex items-center justify-end gap-2">
                <button type="button" onClick={() => setShowCompose(false)} className="ar-btn-secondary px-3 py-2 rounded-lg text-xs cursor-pointer">
                  {isAr ? 'إلغاء' : 'Cancel'}
                </button>
                <button type="button" onClick={requestSendEmail} className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer">
                  <Send className="w-3.5 h-3.5" />
                  <span>{isAr ? 'متابعة للإرسال' : 'Review & Send'}</span>
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Explicit confirmation dialog for all mutating/destructive Workspace actions */}
      {confirmDialog &&
        createPortal(
          <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/60">
            <div className="ar-card w-full max-w-md p-5 space-y-4 shadow-xl" dir={isAr ? 'rtl' : 'ltr'}>
              <h4 className="text-sm font-bold" style={{ color: 'var(--ar-text)' }}>{confirmDialog.title}</h4>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                {confirmDialog.message}
              </p>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => setConfirmDialog(null)}
                  className="ar-btn-secondary px-3 py-2 rounded-lg text-xs cursor-pointer"
                >
                  {isAr ? 'إلغاء' : 'Cancel'}
                </button>
                <button
                  type="button"
                  disabled={busyAction}
                  onClick={() => void confirmDialog.onConfirm()}
                  className="px-4 py-2 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                  style={
                    confirmDialog.danger
                      ? { backgroundColor: 'var(--ar-danger)', color: '#fff' }
                      : { backgroundColor: 'var(--ar-primary)', color: 'var(--ar-primary-ink)' }
                  }
                >
                  {busyAction && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{confirmDialog.confirmLabel}</span>
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
