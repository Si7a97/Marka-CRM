import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  HardDrive,
  Loader2,
  Mail,
  MailOpen,
  Paperclip,
  RefreshCw,
  Reply,
  ReplyAll,
  Forward,
  Search,
  Send,
  UserPlus,
  X,
} from 'lucide-react';
import { calendarApi, connectUnifiedGoogleAccount } from '../lib/calendarApi.ts';
import { storageApi } from '../lib/storageApi.ts';
import { getWorkspaceAccessTokenSync } from '../lib/firebase.ts';
import type { Lang } from '../lib/i18n.ts';
import type { Contact, GmailAttachmentInput, GmailMessageDetail, GmailThreadSummary, StorageFileRecord } from '../types.ts';
import { MarkaFilePickerModal } from './storage/MarkaFilePickerModal.tsx';

const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 7 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 10 * 1024 * 1024;

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Failed to read file "${file.name}".`));
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

interface GmailInboxPanelProps {
  tenantId: string;
  lang: Lang;
  contacts: Contact[];
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
  onCreateContactFromEmail?: (payload: { name: string; email: string }) => Promise<void>;
  onOpenContact?: (contactId: string) => void;
}

export function GmailInboxPanel({
  lang,
  contacts,
  onToast,
  onCreateContactFromEmail,
  onOpenContact,
}: GmailInboxPanelProps) {
  const isAr = lang === 'ar';
  const [threads, setThreads] = useState<GmailThreadSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [needsAuth, setNeedsAuth] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<GmailMessageDetail[]>([]);
  const [loadingThread, setLoadingThread] = useState(false);

  // Compose / Reply modal state
  const [showCompose, setShowCompose] = useState(false);
  const [composeMode, setComposeMode] = useState<'new' | 'reply' | 'reply_all' | 'forward'>('new');
  const [to, setTo] = useState('');
  const [cc, setCc] = useState('');
  const [bcc, setBcc] = useState('');
  const [subject, setSubject] = useState('');
  const [bodyText, setBodyText] = useState('');
  const [replyThreadId, setReplyThreadId] = useState<string | undefined>(undefined);
  const [replyInReplyTo, setReplyInReplyTo] = useState<string | undefined>(undefined);
  const [replyReferences, setReplyReferences] = useState<string | undefined>(undefined);
  const [composeAttachments, setComposeAttachments] = useState<GmailAttachmentInput[]>([]);
  const [downloadingAttKey, setDownloadingAttKey] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [storagePickerOpen, setStoragePickerOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadThreads = useCallback(async (q = '') => {
    setLoading(true);
    setErrorMsg(null);
    setNeedsAuth(false);
    try {
      const res = await calendarApi.listGmailThreads(q, 30);
      setThreads(res.threads || []);
    } catch (err) {
      const status = (err as { status?: number })?.status;
      if (status === 401) {
        setNeedsAuth(true);
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to load Gmail threads.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadThreads('');
  }, [loadThreads]);

  const openThread = useCallback(async (threadId: string) => {
    setSelectedThreadId(threadId);
    setLoadingThread(true);
    try {
      const res = await calendarApi.getGmailThread(threadId);
      setMessages(res.messages || []);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to open email thread.', 'err');
    } finally {
      setLoadingThread(false);
    }
  }, [onToast]);

  async function handleConnectGoogle() {
    try {
      const result = await connectUnifiedGoogleAccount('/app?settingsTab=integrations&googleStatus=connected');
      if (result.mode === 'redirect') return;
      onToast(
        isAr
          ? 'تم ربط حساب Google بنجاح وتفعيل Gmail وبقية خدمات Google.'
          : 'Google Account connected across Gmail and supported Google services.',
        'ok'
      );
      await loadThreads(search);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not connect Google Account.', 'err');
    }
  }

  async function handleToggleUnread(thread: GmailThreadSummary) {
    try {
      await calendarApi.setGmailReadState(thread.threadId, !thread.isUnread);
      setThreads((prev) =>
        prev.map((t) => (t.threadId === thread.threadId ? { ...t, isUnread: !t.isUnread } : t))
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to update read state.', 'err');
    }
  }

  function openCompose(mode: 'new' | 'reply' | 'reply_all' | 'forward', msg?: GmailMessageDetail) {
    setComposeMode(mode);
    setCc('');
    setBcc('');
    setComposeAttachments([]);
    if (mode === 'new' || !msg) {
      setTo('');
      setSubject('');
      setBodyText('');
      setReplyThreadId(undefined);
      setReplyInReplyTo(undefined);
      setReplyReferences(undefined);
    } else if (mode === 'reply' || mode === 'reply_all') {
      setTo(msg.fromEmail || msg.from);
      if (mode === 'reply_all' && msg.cc) setCc(msg.cc);
      setSubject(msg.subject.startsWith('Re:') ? msg.subject : `Re: ${msg.subject}`);
      setBodyText('');
      setReplyThreadId(msg.threadId);
      setReplyInReplyTo(msg.messageIdHeader);
      setReplyReferences(msg.referencesHeader || msg.messageIdHeader);
    } else {
      setTo('');
      setSubject(msg.subject.startsWith('Fwd:') ? msg.subject : `Fwd: ${msg.subject}`);
      setBodyText(`\n\n--- Forwarded message ---\nFrom: ${msg.from}\nDate: ${msg.date}\n\n${msg.bodyText}`);
      setReplyThreadId(undefined);
      setReplyInReplyTo(undefined);
      setReplyReferences(undefined);
    }
    setShowCompose(true);
  }

  async function handleSelectAttachments(files: FileList | null) {
    if (!files || files.length === 0) return;
    const incoming = Array.from(files);
    if (composeAttachments.length + incoming.length > MAX_ATTACHMENTS) {
      onToast(
        isAr ? `الحد الأقصى للمرفقات هو ${MAX_ATTACHMENTS} ملفات.` : `Maximum ${MAX_ATTACHMENTS} attachments allowed.`,
        'err'
      );
      return;
    }
    let totalBytes = composeAttachments.reduce((sum, a) => sum + (a.size || 0), 0);
    const added: GmailAttachmentInput[] = [];
    for (const file of incoming) {
      if (file.size > MAX_ATTACHMENT_BYTES) {
        onToast(
          isAr
            ? `الملف "${file.name}" يتجاوز الحد الأقصى 7MB.`
            : `"${file.name}" exceeds the 7 MB per-file limit.`,
          'err'
        );
        continue;
      }
      if (totalBytes + file.size > MAX_TOTAL_ATTACHMENT_BYTES) {
        onToast(
          isAr ? 'إجمالي حجم المرفقات يتجاوز 10MB.' : 'Total attachments exceed the 10 MB limit.',
          'err'
        );
        break;
      }
      try {
        const contentBase64 = await readFileAsBase64(file);
        totalBytes += file.size;
        added.push({
          filename: file.name,
          mimeType: file.type || 'application/octet-stream',
          contentBase64,
          size: file.size,
        });
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Failed to read attachment.', 'err');
      }
    }
    if (added.length > 0) setComposeAttachments((prev) => [...prev, ...added]);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  async function handleDownloadAttachment(
    messageId: string,
    att: { attachmentId?: string; filename: string; mimeType: string }
  ) {
    if (!att.attachmentId) return;
    const key = `${messageId}:${att.attachmentId}`;
    setDownloadingAttKey(key);
    try {
      await calendarApi.downloadGmailAttachment({
        messageId,
        attachmentId: att.attachmentId,
        filename: att.filename,
        mimeType: att.mimeType,
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to download attachment.', 'err');
    } finally {
      setDownloadingAttKey(null);
    }
  }

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    if (!to.trim() || !subject.trim()) return;
    setSending(true);
    try {
      await calendarApi.sendGmail({
        to: to.trim(),
        cc: cc.trim() || undefined,
        bcc: bcc.trim() || undefined,
        subject: subject.trim(),
        bodyText,
        threadId: replyThreadId,
        inReplyTo: replyInReplyTo,
        references: replyReferences,
        attachments: composeAttachments.length > 0 ? composeAttachments : undefined,
      });
      onToast(isAr ? 'تم إرسال البريد الإلكتروني.' : 'Email sent via Gmail.', 'ok');
      setShowCompose(false);
      setComposeAttachments([]);
      await loadThreads(search);
      if (replyThreadId) await openThread(replyThreadId);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to send email.', 'err');
    } finally {
      setSending(false);
    }
  }

  const selectedThreadIndex = selectedThreadId
    ? threads.findIndex((t) => t.threadId === selectedThreadId)
    : -1;
  const selectedThread = selectedThreadIndex >= 0 ? threads[selectedThreadIndex] : null;
  const prevThread = selectedThreadIndex > 0 ? threads[selectedThreadIndex - 1] : null;
  const nextThread =
    selectedThreadIndex >= 0 && selectedThreadIndex < threads.length - 1
      ? threads[selectedThreadIndex + 1]
      : null;
  const latestMessage = messages[messages.length - 1] || null;
  const matchedContact = selectedThread?.contactId
    ? contacts.find((c) => c.id === selectedThread.contactId)
    : undefined;

  return (
    <div className="flex-1 flex min-w-0 h-full overflow-hidden">
      {/* Threads column */}
      <div
        className={`${selectedThread ? 'hidden md:flex' : 'flex'} w-full md:w-[320px] shrink-0 border-e flex-col h-full`}
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      >
        <div className="p-3 border-b space-y-2" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold inline-flex items-center gap-1.5">
              <Mail className="w-4 h-4" style={{ color: 'var(--ar-accent)' }} />
              {isAr ? 'بريد Gmail' : 'Gmail Inbox'}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => void loadThreads(search)}
                className="ar-btn-secondary p-1.5 rounded-md cursor-pointer"
                aria-label="Refresh emails"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                onClick={() => openCompose('new')}
                className="ar-btn-primary px-2.5 py-1.5 rounded-md text-xs font-semibold cursor-pointer"
              >
                {isAr ? 'رسالة جديدة' : 'Compose'}
              </button>
            </div>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void loadThreads(search);
            }}
            className="relative"
          >
            <Search className="w-3.5 h-3.5 absolute top-1/2 -translate-y-1/2 start-2.5" style={{ color: 'var(--ar-text-muted)' }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={isAr ? 'بحث في Gmail...' : 'Search Gmail...'}
              className="ar-input w-full rounded-lg ps-8 pe-3 py-1.5 text-xs"
            />
          </form>
        </div>

        <div className="flex-1 overflow-y-auto divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          {needsAuth ? (
            <div className="p-6 text-center space-y-3">
              <AlertCircle className="w-8 h-8 mx-auto" style={{ color: 'var(--ar-primary)' }} />
              <p className="text-xs" style={{ color: 'var(--ar-text-secondary)' }}>
                {getWorkspaceAccessTokenSync()
                  ? isAr
                    ? 'انتهت صلاحية جلسة حساب Google. أعد الربط لمتابعة استخدام Gmail.'
                    : 'Your Google Account session expired. Reconnect to view Gmail.'
                  : isAr
                    ? 'اربط حساب Google مرة واحدة لتفعيل Gmail هنا تلقائيًا مع Google Drive وCalendar وContacts.'
                    : 'Connect your Google Account once to activate Gmail here alongside Google Drive, Calendar, and Contacts.'}
              </p>
              <button
                type="button"
                onClick={() => void handleConnectGoogle()}
                className="ar-btn-primary rounded-lg px-4 py-2 text-xs font-semibold cursor-pointer"
              >
                {isAr ? 'ربط حساب Google' : 'Connect Google Account'}
              </button>
            </div>
          ) : errorMsg ? (
            <div className="p-5 text-xs" style={{ color: 'var(--ar-accent)' }}>
              {errorMsg}
            </div>
          ) : loading && threads.length === 0 ? (
            <div className="p-8 text-center">
              <Loader2 className="w-5 h-5 animate-spin mx-auto" style={{ color: 'var(--ar-primary)' }} />
            </div>
          ) : threads.length === 0 ? (
            <div className="p-8 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'لا توجد رسائل مطابقة.' : 'No email threads found.'}
            </div>
          ) : (
            threads.map((th) => {
              const active = th.threadId === selectedThreadId;
              return (
                <button
                  key={th.threadId}
                  type="button"
                  onClick={() => void openThread(th.threadId)}
                  className="w-full text-start p-3 space-y-1 cursor-pointer transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--ar-primary-soft)' : 'transparent',
                  }}
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className={`truncate ${th.isUnread ? 'font-semibold' : ''}`}>
                      {th.contactName || th.from || th.fromEmail}
                    </span>
                    <span className="text-[10px] shrink-0 tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                      {th.messageCount > 1 ? `(${th.messageCount})` : ''}
                    </span>
                  </div>
                  <div className={`text-xs truncate ${th.isUnread ? 'font-semibold' : ''}`}>
                    {th.subject}
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] truncate" style={{ color: 'var(--ar-text-muted)' }}>
                    {th.hasAttachments && <Paperclip className="w-3 h-3 shrink-0" />}
                    <span className="truncate">{th.snippet}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Thread reader */}
      <div className={`${selectedThread ? 'flex' : 'hidden md:flex'} flex-1 flex-col min-w-0 h-full overflow-hidden`}>
        {!selectedThread ? (
          <div className="flex-1 flex items-center justify-center p-8 text-xs" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr ? 'اختر محادثة بريد لعرضها.' : 'Select an email thread to read.'}
          </div>
        ) : (
          <>
            <div
              className="px-4 sm:px-5 py-3.5 border-b flex flex-wrap items-center justify-between gap-3 shrink-0"
              style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
            >
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => setSelectedThreadId(null)}
                  className="md:hidden ar-btn-secondary p-1.5 rounded-lg shrink-0 cursor-pointer"
                  aria-label={isAr ? 'العودة إلى قائمة الرسائل' : 'Back to threads'}
                >
                  <ArrowLeft className={`w-4 h-4 ${isAr ? 'rotate-180' : ''}`} />
                </button>
                <div className="min-w-0">
                  <h2 className="text-base font-display truncate">{selectedThread.subject}</h2>
                  <p className="text-xs truncate" style={{ color: 'var(--ar-text-secondary)' }}>
                    {selectedThread.from}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <div className="flex items-center gap-0.5 me-1">
                  <button
                    type="button"
                    disabled={!prevThread}
                    onClick={() => prevThread && void openThread(prevThread.threadId)}
                    className="ar-btn-secondary p-1.5 rounded-lg cursor-pointer disabled:opacity-40"
                    title={isAr ? 'الرسالة السابقة' : 'Previous thread'}
                    aria-label={isAr ? 'الرسالة السابقة' : 'Previous thread'}
                  >
                    <ChevronLeft className={`w-3.5 h-3.5 ${isAr ? 'rotate-180' : ''}`} />
                  </button>
                  <button
                    type="button"
                    disabled={!nextThread}
                    onClick={() => nextThread && void openThread(nextThread.threadId)}
                    className="ar-btn-secondary p-1.5 rounded-lg cursor-pointer disabled:opacity-40"
                    title={isAr ? 'الرسالة التالية' : 'Next thread'}
                    aria-label={isAr ? 'الرسالة التالية' : 'Next thread'}
                  >
                    <ChevronRight className={`w-3.5 h-3.5 ${isAr ? 'rotate-180' : ''}`} />
                  </button>
                </div>
                {matchedContact && onOpenContact ? (
                  <button
                    type="button"
                    onClick={() => onOpenContact(matchedContact.id)}
                    className="ar-btn-secondary rounded-lg px-2.5 py-1.5 text-xs cursor-pointer"
                  >
                    {isAr ? 'فتح جهة الاتصال' : 'View Contact'}
                  </button>
                ) : selectedThread.fromEmail && onCreateContactFromEmail ? (
                  <button
                    type="button"
                    onClick={() =>
                      void onCreateContactFromEmail({
                        name: selectedThread.from.split('<')[0].trim().replace(/"/g, '') || selectedThread.fromEmail,
                        email: selectedThread.fromEmail,
                      })
                    }
                    className="ar-btn-secondary rounded-lg px-2.5 py-1.5 text-xs inline-flex items-center gap-1 cursor-pointer"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    <span>{isAr ? 'إضافة للـ CRM' : 'Add Contact'}</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => void handleToggleUnread(selectedThread)}
                  className="ar-btn-secondary p-1.5 rounded-lg cursor-pointer"
                  title={selectedThread.isUnread ? 'Mark as read' : 'Mark as unread'}
                >
                  {selectedThread.isUnread ? <MailOpen className="w-3.5 h-3.5" /> : <Mail className="w-3.5 h-3.5" />}
                </button>
                {latestMessage && (
                  <>
                    <button
                      type="button"
                      onClick={() => openCompose('reply', latestMessage)}
                      className="ar-btn-primary rounded-lg px-2.5 py-1.5 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Reply className="w-3.5 h-3.5" />
                      <span>{isAr ? 'رد' : 'Reply'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openCompose('reply_all', latestMessage)}
                      className="ar-btn-secondary p-1.5 rounded-lg cursor-pointer"
                      title="Reply All"
                    >
                      <ReplyAll className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => openCompose('forward', latestMessage)}
                      className="ar-btn-secondary p-1.5 rounded-lg cursor-pointer"
                      title="Forward"
                    >
                      <Forward className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {loadingThread ? (
                <div className="py-10 text-center">
                  <Loader2 className="w-5 h-5 animate-spin mx-auto" style={{ color: 'var(--ar-primary)' }} />
                </div>
              ) : (
                messages.map((msg) => (
                  <div key={msg.id} className="ar-card rounded-xl p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs border-b pb-2" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                      <div>
                        <div className="font-semibold">{msg.from}</div>
                        <div style={{ color: 'var(--ar-text-muted)' }}>
                          To: {msg.to} {msg.cc ? `· CC: ${msg.cc}` : ''}
                        </div>
                      </div>
                      <span className="text-[11px] tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                        {msg.date}
                      </span>
                    </div>

                    {msg.bodyHtmlSanitized ? (
                      <iframe
                        sandbox=""
                        title={`Email ${msg.id}`}
                        srcDoc={`<!doctype html><html><head><meta charset="utf-8"><style>body{font-family:system-ui,sans-serif;font-size:13px;line-height:1.5;color:#1c1b2e;margin:0;padding:4px;word-break:break-word;}img{max-width:100%;height:auto;}</style></head><body>${msg.bodyHtmlSanitized}</body></html>`}
                        className="w-full min-h-[220px] rounded-lg border bg-white"
                        style={{ borderColor: 'var(--ar-border-subtle)' }}
                      />
                    ) : (
                      <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed">
                        {msg.bodyText || msg.snippet}
                      </pre>
                    )}

                    {msg.attachments.length > 0 && (
                      <div className="flex flex-wrap gap-2 pt-2 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                        {msg.attachments.map((att, i) => {
                          const key = `${msg.id}:${att.attachmentId || i}`;
                          const isDownloading = downloadingAttKey === key;
                          return att.attachmentId ? (
                            <button
                              key={`${att.filename}_${i}`}
                              type="button"
                              disabled={isDownloading}
                              onClick={() => void handleDownloadAttachment(msg.id, att)}
                              className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] cursor-pointer hover:opacity-85 disabled:opacity-50"
                              style={{
                                borderColor: 'var(--ar-border)',
                                color: 'var(--ar-text)',
                                backgroundColor: 'var(--ar-surface-alt)',
                              }}
                              title={isAr ? 'تحميل المرفق' : 'Download attachment'}
                            >
                              {isDownloading ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Download className="w-3 h-3" style={{ color: 'var(--ar-primary)' }} />
                              )}
                              <span>{att.filename}</span>
                              <span className="opacity-70 tabular-nums">
                                ({Math.max(1, Math.round(att.size / 1024))} KB)
                              </span>
                            </button>
                          ) : (
                            <span
                              key={`${att.filename}_${i}`}
                              className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px]"
                              style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-secondary)' }}
                            >
                              <Paperclip className="w-3 h-3" />
                              <span>{att.filename}</span>
                              <span className="opacity-70 tabular-nums">
                                ({Math.max(1, Math.round(att.size / 1024))} KB)
                              </span>
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </>
        )}
      </div>

      {/* Compose Modal */}
      {showCompose && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50">
          <form onSubmit={handleSend} className="ar-card rounded-2xl w-full max-w-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-display">
                {composeMode === 'new'
                  ? isAr ? 'رسالة بريد جديدة' : 'New Email'
                  : composeMode === 'forward'
                    ? isAr ? 'إعادة توجيه' : 'Forward Email'
                    : isAr ? 'الرد على الرسالة' : 'Reply'}
              </h3>
              <button type="button" onClick={() => setShowCompose(false)} className="cursor-pointer p-1">
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              type="text"
              required
              placeholder="To"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              dir="ltr"
              className="ar-input w-full rounded-lg px-3 py-2 text-xs"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                placeholder="CC (optional)"
                value={cc}
                onChange={(e) => setCc(e.target.value)}
                dir="ltr"
                className="ar-input rounded-lg px-3 py-1.5 text-xs"
              />
              <input
                type="text"
                placeholder="BCC (optional)"
                value={bcc}
                onChange={(e) => setBcc(e.target.value)}
                dir="ltr"
                className="ar-input rounded-lg px-3 py-1.5 text-xs"
              />
            </div>
            <input
              type="text"
              required
              placeholder="Subject"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              className="ar-input w-full rounded-lg px-3 py-2 text-xs"
            />
            <textarea
              rows={7}
              required
              placeholder={isAr ? 'اكتب رسالتك...' : 'Write your message...'}
              value={bodyText}
              onChange={(e) => setBodyText(e.target.value)}
              className="ar-input w-full rounded-lg px-3 py-2 text-xs"
            />
            {composeAttachments.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {composeAttachments.map((att, idx) => (
                  <span
                    key={`${att.filename}_${idx}`}
                    className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px]"
                    style={{
                      borderColor: 'var(--ar-border)',
                      backgroundColor: 'var(--ar-surface-alt)',
                      color: 'var(--ar-text)',
                    }}
                  >
                    <Paperclip className="w-3 h-3" style={{ color: 'var(--ar-primary)' }} />
                    <span className="max-w-[180px] truncate">{att.filename}</span>
                    {att.size != null && (
                      <span className="opacity-70 tabular-nums">
                        ({Math.max(1, Math.round(att.size / 1024))} KB)
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => setComposeAttachments((prev) => prev.filter((_, i) => i !== idx))}
                      className="cursor-pointer opacity-70 hover:opacity-100"
                      aria-label={`Remove ${att.filename}`}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div className="flex items-center justify-between gap-2 pt-1">
              <div className="flex items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => void handleSelectAttachments(e.target.files)}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={composeAttachments.length >= MAX_ATTACHMENTS}
                  className="ar-btn-secondary rounded-lg px-3 py-2 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Paperclip className="w-3.5 h-3.5" />
                  <span>{isAr ? 'إرفاق ملف' : 'Attach'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setStoragePickerOpen(true)}
                  disabled={composeAttachments.length >= MAX_ATTACHMENTS}
                  className="ar-btn-secondary rounded-lg px-3 py-2 text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <HardDrive className="w-3.5 h-3.5" />
                  <span>{isAr ? 'من التخزين' : 'From Storage'}</span>
                </button>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowCompose(false)}
                  className="ar-btn-secondary rounded-lg px-3.5 py-2 text-xs cursor-pointer"
                >
                  {isAr ? 'إلغاء' : 'Cancel'}
                </button>
                <button
                  type="submit"
                  disabled={sending}
                  className="ar-btn-primary rounded-lg px-4 py-2 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  <span>{isAr ? 'إرسال' : 'Send'}</span>
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      <MarkaFilePickerModal
        open={storagePickerOpen}
        onClose={() => setStoragePickerOpen(false)}
        multiple
        maxSelect={Math.max(1, MAX_ATTACHMENTS - composeAttachments.length)}
        language={lang}
        title={isAr ? 'إرفاق من مساحة تخزين MARKA' : 'Attach from MARKA Storage'}
        onSelect={(picked: StorageFileRecord[]) => {
          void (async () => {
            const added: GmailAttachmentInput[] = [];
            let totalBytes = composeAttachments.reduce((s, a) => s + (a.size || 0), 0);
            for (const f of picked) {
              if (f.sizeBytes > MAX_ATTACHMENT_BYTES) {
                onToast(isAr ? `الملف "${f.name}" يتجاوز 7MB.` : `"${f.name}" exceeds the 7 MB Gmail limit.`, 'err');
                continue;
              }
              if (totalBytes + f.sizeBytes > MAX_TOTAL_ATTACHMENT_BYTES) {
                onToast(isAr ? 'إجمالي المرفقات يتجاوز 10MB.' : 'Total attachments exceed 10 MB.', 'err');
                break;
              }
              try {
                const { dataUrl, mimeType } = await storageApi.fetchFileContent(f.id);
                const comma = dataUrl.indexOf(',');
                const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
                added.push({
                  filename: f.name,
                  mimeType: mimeType || f.mimeType,
                  contentBase64: base64,
                  size: f.sizeBytes,
                });
                totalBytes += f.sizeBytes;
              } catch (err) {
                onToast(err instanceof Error ? err.message : `Could not attach ${f.name}.`, 'err');
              }
            }
            if (added.length) {
              setComposeAttachments((prev) => [...prev, ...added].slice(0, MAX_ATTACHMENTS));
            }
          })();
        }}
      />
    </div>
  );
}
