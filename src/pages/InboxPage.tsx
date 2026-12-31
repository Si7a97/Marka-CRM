import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Bot,
  Check,
  CheckCheck,
  Clock,
  Download,
  FileText,
  HardDrive,
  Image as ImageIcon,
  Info,
  Loader2,
  MessageSquarePlus,
  MessageSquareQuote,
  Mic,
  Paperclip,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Smartphone,
  Sparkles,
  User,
  Users,
  Video,
  X,
} from 'lucide-react';
import { GmailInboxPanel } from '../components/GmailInboxPanel.tsx';
import type {
  CommunicationPlatform,
  Contact,
  Conversation,
  ConversationNote,
  ConversationType,
  CustomField,
  Message,
  MessageSourceMetadata,
  Opportunity,
  Pipeline,
  Snippet,
  StorageFileRecord,
  Tag,
  TeamUser,
  WhatsAppSession,
} from '../types.ts';
import { api } from '../lib/api.ts';
import { storageApi } from '../lib/storageApi.ts';
import { MarkaFilePickerModal } from '../components/storage/MarkaFilePickerModal.tsx';
import { socialApi, type ConversationChannelOption } from '../lib/socialApi.ts';
import { formatClock, formatRelativeTime, isArabicText } from '../lib/format.ts';
import { t, type Lang } from '../lib/i18n.ts';
import {
  applyStatusPatch,
  buildConversationPreviewPatch,
  mergeOptimisticMessages,
  upsertMessage,
  type OptimisticMessage,
  type StatusPatch,
} from '../lib/chatState.ts';
import { subscribeRealtimeEvents, type RealtimeEnvelope } from '../lib/realtime.ts';
import { Avatar } from '../components/Avatar.tsx';
import { ContactSidePanel } from '../components/ContactSidePanel.tsx';
import { PlatformAvatarBadge, PlatformTag } from '../components/PlatformBadge.tsx';
import { VoiceNotePlayer } from '../components/VoiceNotePlayer.tsx';
import { VoiceNoteRecorder } from '../components/VoiceNoteRecorder.tsx';

const THREAD_PAGE_SIZE = 60;

interface InboxPageProps {
  tenantId: string;
  initialMode?: ConversationType;
  conversations: Conversation[];
  contacts: Contact[];
  users: TeamUser[];
  tags: Tag[];
  customFields: CustomField[];
  pipelines: Pipeline[];
  opportunities: Opportunity[];
  currency: string;
  lang: Lang;
  session?: WhatsAppSession | null;
  activeActorName?: string;
  isBusinessUser?: boolean;
  initialConversationId?: string | null;
  onConversationsChange: (updated: Conversation) => void;
  onContactSynced: (contact: Contact) => void;
  onUpdateContact: (id: string, data: Partial<Contact>) => Promise<void>;
  onExtractContactAI: (id: string) => Promise<string[]>;
  onCreateCustomField: (body: Partial<CustomField>) => Promise<void>;
  onCreateTag: (name: string, color: string) => Promise<void>;
  onCreateOpportunity: (body: Partial<Opportunity>) => Promise<void>;
  onUpdateOpportunity: (id: string, body: Partial<Opportunity>) => Promise<void>;
  onDeleteOpportunity: (id: string) => Promise<void>;
  onSyncHistory?: () => Promise<void>;
  onContactMerged?: () => void;
  onCreateContactFromEmail?: (payload: { name: string; email: string }) => Promise<void>;
  onOpenContact?: (contactId: string) => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

export function InboxPage({
  tenantId,
  initialMode = 'private',
  conversations,
  contacts,
  users,
  tags,
  customFields,
  pipelines,
  opportunities,
  currency,
  lang,
  session,
  activeActorName,
  isBusinessUser,
  initialConversationId,
  onConversationsChange,
  onContactSynced,
  onUpdateContact,
  onExtractContactAI,
  onCreateCustomField,
  onCreateTag,
  onCreateOpportunity,
  onUpdateOpportunity,
  onDeleteOpportunity,
  onSyncHistory,
  onContactMerged,
  onCreateContactFromEmail,
  onOpenContact,
  onToast,
}: InboxPageProps) {
  const isAr = lang === 'ar';
  const [mode, setMode] = useState<ConversationType>(initialMode);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'unread' | 'unassigned' | 'open'>('all');
  const [channelFilter, setChannelFilter] = useState<'all' | CommunicationPlatform>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [notes, setNotes] = useState<ConversationNote[]>([]);
  const [loadingThread, setLoadingThread] = useState(false);
  const [composer, setComposer] = useState('');
  const [optimistic, setOptimistic] = useState<OptimisticMessage[]>([]);
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [nextHistoryCursor, setNextHistoryCursor] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [retryingMessageIds, setRetryingMessageIds] = useState<Record<string, boolean>>({});
  const [noteText, setNoteText] = useState('');
  const [showProfileMobile, setShowProfileMobile] = useState(false);
  const [mobileThreadOpen, setMobileThreadOpen] = useState(false);
  const [summarizing, setSummarizing] = useState(false);
  const [aiError, setAiError] = useState('');
  const [channelOptions, setChannelOptions] = useState<ConversationChannelOption[]>([]);
  const [messageSources, setMessageSources] = useState<Record<string, MessageSourceMetadata>>({});
  const [selectedChannel, setSelectedChannel] = useState<{ platform: CommunicationPlatform; accountId?: string }>({
    platform: 'whatsapp',
  });
  const [socialAttOpen, setSocialAttOpen] = useState(false);
  const [socialAttUrl, setSocialAttUrl] = useState('');
  const [socialAttType, setSocialAttType] = useState<'image' | 'video' | 'audio' | 'file'>('image');
  const [summaryData, setSummaryData] = useState<{
    summary: string;
    customerNeed: string;
    objections: string;
    interestLevel: string;
    intent: string;
    nextStep: string;
  } | null>(null);

  // Incoming WhatsApp message simulator (tests auto-registration & auto-fill)
  const [showIncomingModal, setShowIncomingModal] = useState(false);
  const [incPhone, setIncPhone] = useState('+20 109 888 7766');
  const [incName, setIncName] = useState('Ahmed Hassan');
  const [incContent, setIncContent] = useState(
    'السلام عليكم، أنا من شركة النور في القاهرة، إيميلي ahmed@alnoor.eg وميزانيتي 25000 EGP'
  );
  const [incGroupSubject, setIncGroupSubject] = useState('');
  const [incUseAI, setIncUseAI] = useState(false);
  const [incSending, setIncSending] = useState(false);
  const [syncingHistory, setSyncingHistory] = useState(false);

  // Media attachment & lightbox state
  const [pendingMedia, setPendingMedia] = useState<{
    dataUrl: string;
    mimeType: string;
    fileName: string;
    sizeBytes: number;
    kind: 'image' | 'video' | 'audio' | 'document' | 'sticker';
    isVoiceNote?: boolean;
    isSticker?: boolean;
  } | null>(null);
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [voiceRecorderActive, setVoiceRecorderActive] = useState(false);
  const [retryingMediaIds, setRetryingMediaIds] = useState<Record<string, boolean>>({});
  const [brokenMediaUrls, setBrokenMediaUrls] = useState<Record<string, boolean>>({});
  const [lightboxMedia, setLightboxMedia] = useState<{ url: string; caption?: string; fileName?: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Snippets picker state
  const [showSnippets, setShowSnippets] = useState(false);
  const [snippets, setSnippets] = useState<Snippet[]>([]);
  const [storagePickerOpen, setStoragePickerOpen] = useState(false);
  const [snippetsLoading, setSnippetsLoading] = useState(false);
  const [snippetSearch, setSnippetSearch] = useState('');

  const endRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  // Keep the contacts lookup O(1) instead of contacts.find(...) per row/render.
  const contactsById = useMemo(() => {
    const map = new Map<string, Contact>();
    for (const c of contacts) map.set(c.id, c);
    return map;
  }, [contacts]);

  // Load eligible communication channels & message source metadata for active thread
  useEffect(() => {
    if (!selectedId) {
      setChannelOptions([]);
      setMessageSources({});
      setSelectedChannel({ platform: 'whatsapp' });
      return;
    }
    setChannelOptions([]);
    setMessageSources({});
    setPendingMedia(null);
    setSocialAttOpen(false);
    setSocialAttUrl('');
    let active = true;
    socialApi
      .getConversationChannels(selectedId)
      .then((res) => {
        if (!active) return;
        setChannelOptions(res.channels);
        setMessageSources(res.messageSources || {});
        const def = res.channels.find((c) => c.isConversationDefault && c.eligible) || res.channels.find((c) => c.eligible);
        if (def) {
          setSelectedChannel({ platform: def.platform, accountId: def.accountId });
        } else {
          setSelectedChannel({ platform: res.conversationPlatform || 'whatsapp' });
        }
      })
      .catch(() => {
        if (!active) return;
        setChannelOptions([]);
        setMessageSources({});
      });
    return () => {
      active = false;
    };
  }, [selectedId]);

  useEffect(() => {
    if (!showSnippets) return;
    setSnippetsLoading(true);
    api
      .getSnippets(tenantId)
      .then((res) => setSnippets(res.snippets))
      .catch((err) => onToast(err instanceof Error ? err.message : 'Failed to load snippets.', 'err'))
      .finally(() => setSnippetsLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showSnippets, tenantId]);

  function formatBytes(bytes?: number): string {
    if (!bytes || bytes <= 0) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function handleSelectMediaFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const maxBytes = 25 * 1024 * 1024;
    if (file.size > maxBytes) {
      onToast(isAr ? 'حجم الملف يتجاوز الحد الأقصى (25 ميجابايت).' : 'File exceeds maximum allowed size (25 MB).', 'err');
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    const mime = file.type || 'application/octet-stream';
    const isWebp = mime === 'image/webp' || /\.webp$/i.test(file.name);
    const kind: 'image' | 'video' | 'audio' | 'document' | 'sticker' = mime.startsWith('image/')
      ? 'image'
      : mime.startsWith('video/')
        ? 'video'
        : mime.startsWith('audio/')
          ? 'audio'
          : 'document';
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setPendingMedia({
          dataUrl: reader.result,
          mimeType: mime,
          fileName: file.name,
          sizeBytes: file.size,
          kind,
          isVoiceNote: false,
          isSticker: isWebp ? false : undefined,
        });
      }
    };
    reader.onerror = () => {
      onToast(isAr ? 'تعذر قراءة الملف المحدد.' : 'Failed to read selected file.', 'err');
    };
    reader.readAsDataURL(file);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  const isSocialChannel =
    channelFilter === 'facebook' || channelFilter === 'instagram' || channelFilter === 'tiktok';

  const getConvPlatform = useMemo(() => {
    return (c: Conversation): CommunicationPlatform => {
      if (c.type === 'group') return 'whatsapp';
      const contact = c.contactId ? contactsById.get(c.contactId) : undefined;
      return c.platform || contact?.primaryPlatform || 'whatsapp';
    };
  }, [contactsById]);

  const channelCounts = useMemo(() => {
    const counts: Record<CommunicationPlatform, number> = {
      whatsapp: 0,
      facebook: 0,
      instagram: 0,
      tiktok: 0,
      youtube: 0,
      email: 0,
    };
    for (const c of conversations) {
      const platform = getConvPlatform(c);
      counts[platform] = (counts[platform] || 0) + 1;
    }
    return counts;
  }, [conversations, getConvPlatform]);

  const privateUnread = useMemo(
    () =>
      conversations
        .filter((c) => c.type === 'private' && (channelFilter === 'all' || getConvPlatform(c) === 'whatsapp'))
        .reduce((s, c) => s + c.unreadCount, 0),
    [conversations, channelFilter, getConvPlatform]
  );
  const groupUnread = useMemo(
    () => conversations.filter((c) => c.type === 'group').reduce((s, c) => s + c.unreadCount, 0),
    [conversations]
  );

  const scoped = useMemo(() => {
    if (isSocialChannel) {
      return conversations.filter((c) => getConvPlatform(c) === channelFilter);
    }
    return conversations.filter((c) => {
      if (c.type !== mode) return false;
      if (channelFilter === 'whatsapp') return getConvPlatform(c) === 'whatsapp';
      return true;
    });
  }, [conversations, mode, channelFilter, isSocialChannel, getConvPlatform]);

  const filtered = useMemo(() => {
    return scoped.filter((c) => {
      const q = search.trim().toLowerCase();
      const contact = c.contactId ? contactsById.get(c.contactId) : undefined;
      const platform = getConvPlatform(c);
      const matchQ =
        !q ||
        c.subject.toLowerCase().includes(q) ||
        c.lastMessagePreview.toLowerCase().includes(q) ||
        (contact?.phone || '').toLowerCase().includes(q) ||
        (contact?.email || '').toLowerCase().includes(q) ||
        (c.externalChatId || '').toLowerCase().includes(q) ||
        platform.includes(q);
      if (!matchQ) return false;
      if (filter === 'unread') return c.unreadCount > 0;
      if (filter === 'unassigned') return !c.assignedUserId;
      if (filter === 'open') return c.status === 'open';
      return true;
    });
  }, [scoped, search, filter, contactsById, getConvPlatform]);

  useEffect(() => {
    if (initialConversationId) {
      const target = conversations.find((c) => c.id === initialConversationId);
      if (target) {
        if (target.type !== mode) setMode(target.type);
        setSelectedId(target.id);
        return;
      }
    }
    if (!selectedId || !scoped.some((c) => c.id === selectedId)) {
      setSelectedId(scoped[0]?.id || null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, channelFilter, tenantId, initialConversationId, scoped.length]);

  useEffect(() => {
    if (!selectedId) {
      setMessages([]);
      setNotes([]);
      setHasMoreHistory(false);
      setNextHistoryCursor(null);
      return;
    }
    let cancelled = false;
    setLoadingThread(true);
    setSummaryData(null);
    setAiError('');
    setHasMoreHistory(false);
    setNextHistoryCursor(null);
    stickToBottomRef.current = true;
    api
      .getConversationMessages(tenantId, selectedId, { limit: THREAD_PAGE_SIZE })
      .then((res) => {
        if (cancelled) return;
        setMessages(res.messages);
        setNotes(res.notes);
        setHasMoreHistory(Boolean(res.hasMore));
        setNextHistoryCursor(res.nextCursor || null);
        onConversationsChange(res.conversation);
      })
      .catch((err) => {
        if (!cancelled) onToast(err instanceof Error ? err.message : 'Failed to load messages', 'err');
      })
      .finally(() => {
        if (!cancelled) setLoadingThread(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, tenantId]);

  // Server messages merged with still-pending optimistic rows (pending rows are
  // dropped as soon as the server-confirmed message with the same idempotencyKey arrives).
  const visibleMessages = useMemo(
    () => mergeOptimisticMessages(messages, optimistic, selectedId),
    [messages, optimistic, selectedId]
  );

  const loadOlderMessages = useCallback(async () => {
    if (!selectedId || !nextHistoryCursor || loadingOlder) return;
    setLoadingOlder(true);
    const container = scrollContainerRef.current;
    const previousScrollHeight = container?.scrollHeight || 0;
    const previousScrollTop = container?.scrollTop || 0;
    try {
      const res = await api.getConversationMessages(tenantId, selectedId, {
        limit: THREAD_PAGE_SIZE,
        before: nextHistoryCursor,
      });
      setMessages((prev) => {
        const existing = new Set(prev.map((m) => m.id));
        const older = res.messages.filter((m) => !existing.has(m.id));
        return [...older, ...prev];
      });
      setHasMoreHistory(Boolean(res.hasMore));
      setNextHistoryCursor(res.nextCursor || null);
      window.requestAnimationFrame(() => {
        const el = scrollContainerRef.current;
        if (el) {
          el.scrollTop = el.scrollHeight - previousScrollHeight + previousScrollTop;
        }
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to load older messages', 'err');
    } finally {
      setLoadingOlder(false);
    }
  }, [selectedId, tenantId, nextHistoryCursor, loadingOlder, onToast]);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    if (!stickToBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [visibleMessages.length]);

  const handleScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distanceFromBottom < 80;
    if (el.scrollTop < 40 && hasMoreHistory && !loadingOlder) {
      void loadOlderMessages();
    }
  }, [hasMoreHistory, loadingOlder, loadOlderMessages]);

  const activeConv = scoped.find((c) => c.id === selectedId) || null;
  const linkedContact = activeConv?.contactId
    ? contactsById.get(activeConv.contactId) || null
    : null;

  // Real-time subscription (ref callbacks keep the latest handler without resubscribing).
  const selectedIdLiveRef = useRef<string | null>(selectedId);
  selectedIdLiveRef.current = selectedId;

  const refreshConversation = useCallback(
    async (conversationId: string) => {
      try {
        const res = await api.getConversations(tenantId);
        const updated = res.conversations.find((c) => c.id === conversationId);
        if (updated) onConversationsChange(updated);
      } catch {
        // best-effort
      }
    },
    [tenantId, onConversationsChange]
  );

  const handleRealtimeEventRef = useRef<(event: RealtimeEnvelope) => void>(() => undefined);
  handleRealtimeEventRef.current = (event: RealtimeEnvelope) => {
    const payload = (event.payload || {}) as Record<string, unknown>;
    if (event.type === 'resync') {
      const current = selectedIdLiveRef.current;
      if (current) {
        api
          .getConversationMessages(tenantId, current, { limit: THREAD_PAGE_SIZE })
          .then((res) => {
            setMessages(res.messages);
            setNotes(res.notes);
            setHasMoreHistory(Boolean(res.hasMore));
            setNextHistoryCursor(res.nextCursor || null);
          })
          .catch(() => undefined);
      }
      return;
    }

    if (event.type === 'conversation.updated') {
      const conv = payload.conversation as Conversation | undefined;
      if (conv && conv.tenantId === tenantId) {
        onConversationsChange(conv);
      }
      return;
    }

    if (event.type === 'message.status') {
      const patch = payload as StatusPatch;
      if (!patch.messageId) return;
      const convId = typeof payload.conversationId === 'string' ? payload.conversationId : '';
      if (convId === selectedIdLiveRef.current) {
        setMessages((prev) => applyStatusPatch(prev, patch));
      }
      if (patch.status === 'failed' && convId && convId !== selectedIdLiveRef.current) {
        void refreshConversation(convId);
      }
      return;
    }

    if (event.type === 'message.created') {
      const msg = payload.message as Message | undefined;
      const conv = payload.conversation as Conversation | undefined;
      const convType = (payload.conversationType as 'private' | 'group' | undefined) || conv?.type || 'private';
      const convId = msg?.conversationId || conv?.id || '';
      if (!msg || !convId || msg.tenantId !== tenantId) return;

      const isOpen = convId === selectedIdLiveRef.current;
      const msgSource = payload.messageSource as MessageSourceMetadata | undefined;
      if (isOpen) {
        setMessages((prev) => upsertMessage(prev, msg));
        if (msgSource && msg.id) {
          setMessageSources((prev) => ({ ...prev, [msg.id]: msgSource }));
        }
      }
      if (conv) {
        const preview = buildConversationPreviewPatch({
          message: msg,
          conversationType: convType,
          isOpenConversation: isOpen,
        });
        onConversationsChange({
          ...conv,
          lastMessagePreview: preview.lastMessagePreview,
          lastMessageAt: preview.lastMessageAt,
          unreadCount: isOpen ? 0 : (conv.unreadCount || 0) + preview.unreadIncrement,
        });
      }
      if (isOpen && msg.senderType === 'contact') {
        api.markConversationRead(tenantId, convId).catch(() => undefined);
      }
    }
  };

  useEffect(() => {
    const unsubscribe = subscribeRealtimeEvents((event) => handleRealtimeEventRef.current(event));
    return unsubscribe;
  }, []);

  async function handleRetryMediaDownload(messageId: string) {
    setRetryingMediaIds((prev) => ({ ...prev, [messageId]: true }));
    try {
      const res = await api.retryMessageMedia(tenantId, messageId);
      setMessages((prev) => prev.map((m) => (m.id === res.message.id ? res.message : m)));
      if (res.recovered) {
        onToast(isAr ? 'تم استرداد الملف وتحميله بنجاح.' : 'Media downloaded and stored successfully.');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : isAr ? 'تعذر إعادة تحميل الوسائط.' : 'Retry download failed.', 'err');
    } finally {
      setRetryingMediaIds((prev) => ({ ...prev, [messageId]: false }));
    }
  }

  async function handleRetrySend(messageId: string) {
    if (retryingMessageIds[messageId]) return;
    setRetryingMessageIds((prev) => ({ ...prev, [messageId]: true }));
    try {
      const res = await api.retryMessage(tenantId, messageId);
      setMessages((prev) => upsertMessage(prev, res.message));
      onConversationsChange(res.conversation);
    } catch (err) {
      onToast(err instanceof Error ? err.message : isAr ? 'تعذرت إعادة المحاولة.' : 'Retry failed.', 'err');
    } finally {
      setRetryingMessageIds((prev) => ({ ...prev, [messageId]: false }));
    }
  }

  const handleRetryOptimistic = useCallback(
    async (opt: OptimisticMessage) => {
      if (opt.status !== 'failed') return;
      const key = opt.idempotencyKey;
      setOptimistic((prev) =>
        prev.map((row) => (row.localId === opt.localId ? { ...row, status: 'queued', error: undefined } : row))
      );
      try {
        const res = await api.sendMessage(tenantId, opt.conversationId, {
          content: opt.content,
          senderType: 'agent',
          senderName: opt.senderName,
          idempotencyKey: key,
        });
        setMessages((prev) => upsertMessage(prev, res.message));
        setOptimistic((prev) => prev.filter((row) => row.idempotencyKey !== key));
        onConversationsChange(res.conversation);
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to send message';
        setOptimistic((prev) =>
          prev.map((row) => (row.idempotencyKey === key ? { ...row, status: 'failed', error: message } : row))
        );
        onToast(message, 'err');
      }
    },
    [tenantId, onConversationsChange, onToast]
  );

  async function handleSendVoiceNote(note: {
    dataUrl: string;
    mimeType: string;
    fileName: string;
    durationSeconds: number;
  }): Promise<boolean> {
    if (!activeConv) return false;
    setUploadingMedia(true);
    try {
      const idempotencyKey = `ui_ptt_${activeConv.id}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const res = await api.sendMedia(tenantId, activeConv.id, {
        dataUrl: note.dataUrl,
        mimeType: note.mimeType,
        fileName: note.fileName,
        isVoiceNote: true,
        durationSeconds: note.durationSeconds,
        idempotencyKey,
      });
      setMessages((prev) => upsertMessage(prev, res.message));
      onConversationsChange(res.conversation);
      if (res.deliveryError || res.message.status === 'failed') {
        onToast(
          res.deliveryError || (isAr ? 'تم حفظ الفويس نوت لكن فشل الإرسال عبر واتساب.' : 'Voice note saved, but WhatsApp delivery failed.'),
          'err'
        );
      }
      return true;
    } catch (err) {
      onToast(err instanceof Error ? err.message : isAr ? 'فشل إرسال الفويس نوت.' : 'Failed to send voice note.', 'err');
      return false;
    } finally {
      setUploadingMedia(false);
    }
  }

  async function handleSend() {
    if (!activeConv) return;
    if (pendingMedia) {
      // Explicit channel safety: never silently route a non-WhatsApp reply through WhatsApp media upload.
      if (selectedChannel.platform !== 'whatsapp') {
        onToast(
          isAr
            ? 'إرسال الملفات من المحرر متاح حالياً لقناة WhatsApp فقط. أزل المرفق أو اختر WhatsApp صراحةً.'
            : 'Composer file attachments are currently supported for WhatsApp only. Remove the attachment or explicitly select WhatsApp.',
          'err'
        );
        return;
      }
      setUploadingMedia(true);
      try {
        const idempotencyKey = `ui_med_${activeConv.id}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const res = await api.sendMedia(tenantId, activeConv.id, {
          dataUrl: pendingMedia.dataUrl,
          mimeType: pendingMedia.mimeType,
          fileName: pendingMedia.fileName,
          caption: composer.trim() || undefined,
          isVoiceNote: pendingMedia.isVoiceNote,
          isSticker: pendingMedia.isSticker,
          idempotencyKey,
        });
        setMessages((prev) => upsertMessage(prev, res.message));
        onConversationsChange(res.conversation);
        setPendingMedia(null);
        setComposer('');
        if (res.deliveryError || res.message.status === 'failed') {
          onToast(res.deliveryError || (isAr ? 'تعذر إرسال الوسائط عبر واتساب.' : 'Failed to send media over WhatsApp.'), 'err');
        }
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Failed to send media', 'err');
      } finally {
        setUploadingMedia(false);
      }
      return;
    }

    const text = composer.trim();
    const attUrl =
      selectedChannel.platform === 'facebook' || selectedChannel.platform === 'instagram'
        ? socialAttUrl.trim()
        : '';
    if (!text && !attUrl) return;

    // Explicit social channel routing (never silently falls back to WhatsApp or another platform)
    if (selectedChannel.platform !== 'whatsapp') {
      if (selectedChannel.platform === 'email') {
        onToast(
          isAr
            ? 'يرجى استخدام تبويب البريد (Gmail) لإرسال رسائل البريد الإلكتروني.'
            : 'Use the Email (Gmail) tab to send email messages.',
          'err'
        );
        return;
      }
      if (selectedChannel.platform === 'tiktok') {
        onToast(
          isAr
            ? 'واجهة TikTok الرسمية لا تدعم الرسائل المباشرة (DM). اختر قناة أخرى يدوياً.'
            : 'TikTok does not officially support direct messages. Please select another channel explicitly.',
          'err'
        );
        return;
      }
      if (attUrl && !/^https:\/\/\S+$/i.test(attUrl)) {
        onToast(
          isAr
            ? 'يجب أن يكون رابط المرفق رابط HTTPS عام وصالح.'
            : 'Attachment URL must be a valid public HTTPS URL.',
          'err'
        );
        return;
      }
      if (selectedChannel.platform !== 'facebook' && selectedChannel.platform !== 'instagram') {
        onToast(
          isAr
            ? 'المراسلة المباشرة متاحة فقط لقنوات فيسبوك وإنستغرام.'
            : 'Direct messaging is only supported on Facebook and Instagram.',
          'err'
        );
        return;
      }
      setUploadingMedia(true);
      try {
        const res = await socialApi.sendSocialMessage(activeConv.id, {
          platform: selectedChannel.platform,
          accountId: selectedChannel.accountId,
          content: text || undefined,
          ...(attUrl ? { attachmentUrl: attUrl, attachmentType: socialAttType } : {}),
        });
        setMessages((prev) => upsertMessage(prev, res.message));
        setMessageSources((prev) => ({ ...prev, [res.message.id]: res.messageSource }));
        onConversationsChange(res.conversation);
        setComposer('');
        if (attUrl) {
          setSocialAttUrl('');
          setSocialAttOpen(false);
        }
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Failed to send message on selected channel.', 'err');
      } finally {
        setUploadingMedia(false);
      }
      return;
    }

    // Optimistic UI: render immediately as pending; never fake delivered/read.
    const conversationId = activeConv.id;
    const senderName = activeActorName || users[0]?.name || 'Agent';
    const idempotencyKey = `ui_${conversationId}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const optimisticRow: OptimisticMessage = {
      localId: `local_${idempotencyKey}`,
      conversationId,
      idempotencyKey,
      senderName,
      content: text,
      createdAt: new Date().toISOString(),
      status: 'queued',
    };
    setOptimistic((prev) => [...prev, optimisticRow]);
    stickToBottomRef.current = true;
    setComposer('');

    try {
      const res = await api.sendMessage(tenantId, conversationId, {
        content: text,
        senderType: 'agent',
        senderName,
        idempotencyKey,
      });
      setMessages((prev) => upsertMessage(prev, res.message));
      setOptimistic((prev) => prev.filter((opt) => opt.idempotencyKey !== idempotencyKey));
      onConversationsChange(res.conversation);
      if (res.deliveryError || res.message.status === 'failed') {
        onToast(
          res.deliveryError ||
            (isAr
              ? 'تعذر الإرسال عبر واتساب لعدم اتصال الجلسة — تم حفظ الرسالة كفاشلة في السجل.'
              : 'WhatsApp not connected — message saved in CRM history as failed.'),
          'err'
        );
      } else if (activeConv.aiEnabled && res.conversation.aiPausedByHuman) {
        onToast(
          isAr
            ? 'تم الإرسال وإيقاف الرد التلقائي للذكاء الاصطناعي مؤقتاً.'
            : 'Message sent. AI paused automatically for human takeover.'
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to send message';
      // Keep the text visible with an explicit failed state + retry affordance.
      setOptimistic((prev) =>
        prev.map((opt) =>
          opt.idempotencyKey === idempotencyKey ? { ...opt, status: 'failed', error: message } : opt
        )
      );
      onToast(message, 'err');
    }
  }

  async function handleReceiveIncomingSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!incPhone.trim() || !incContent.trim()) return;
    setIncSending(true);
    try {
      const res = await api.receiveIncomingMessage(tenantId, {
        phone: incPhone.trim(),
        whatsappName: incName.trim() || incPhone.trim(),
        content: incContent.trim(),
        chatType: mode,
        groupSubject: mode === 'group' ? incGroupSubject.trim() || 'WhatsApp Group' : undefined,
        useAI: incUseAI,
      });
      onContactSynced(res.contact);
      onConversationsChange(res.conversation);
      setSelectedId(res.conversation.id);
      if (res.conversation.id === selectedId) {
        setMessages((prev) => upsertMessage(prev, res.message));
      }
      setShowIncomingModal(false);
      onToast(
        isAr
          ? `${res.autoCreated ? 'تم تسجيل جهة اتصال جديدة في CRM' : 'تم تحديث جهة الاتصال'} (${res.contact.name})${
              res.updatedFields.length ? ` · تم ملء ${res.updatedFields.length} حقول تلقائياً` : ''
            }`
          : `${res.autoCreated ? 'Auto-registered contact in CRM' : 'Updated contact'} (${res.contact.name})${
              res.updatedFields.length ? ` · ${res.updatedFields.length} fields auto-filled` : ''
            }`
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to simulate incoming message.', 'err');
    } finally {
      setIncSending(false);
    }
  }

  async function handleSummarize() {
    if (!activeConv) return;
    setSummarizing(true);
    setAiError('');
    try {
      const result = await api.summarizeConversation(tenantId, activeConv.id);
      setSummaryData(result);
      onConversationsChange({ ...activeConv, lastIntent: result.intent });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Summary request failed.';
      setAiError(msg);
      onToast(msg, 'err');
    } finally {
      setSummarizing(false);
    }
  }

  async function handleUpdateConv(patch: Partial<Conversation>) {
    if (!activeConv) return;
    try {
      const res = await api.updateConversation(tenantId, activeConv.id, patch);
      onConversationsChange(res.conversation);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Update failed', 'err');
    }
  }

  async function handleAddNoteContent(content: string) {
    if (!activeConv) return;
    try {
      const res = await api.addNote(tenantId, activeConv.id, content, users[0]?.name);
      setNotes((prev) => [res.note, ...prev]);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to save note', 'err');
    }
  }

  async function toggleGroupTag(tagName: string) {
    if (!activeConv) return;
    const exists = activeConv.tags.includes(tagName);
    const next = exists ? activeConv.tags.filter((x) => x !== tagName) : [...activeConv.tags, tagName];
    await handleUpdateConv({ tags: next });
  }

  if (channelFilter === 'email') {
    return (
      <div className="h-full flex flex-col overflow-hidden">
        <div
          className="px-3.5 py-2.5 border-b flex items-center gap-1 overflow-x-auto shrink-0"
          style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
        >
          {(
            [
              { id: 'all', label: isAr ? 'كل المنصات' : 'All Platforms', count: conversations.length },
              { id: 'whatsapp', label: 'WhatsApp', count: channelCounts.whatsapp },
              { id: 'facebook', label: 'Facebook', count: channelCounts.facebook },
              { id: 'instagram', label: 'Instagram', count: channelCounts.instagram },
              { id: 'tiktok', label: 'TikTok', count: channelCounts.tiktok },
              { id: 'email', label: isAr ? 'البريد (Gmail)' : 'Email', count: channelCounts.email },
            ] as Array<{ id: 'all' | CommunicationPlatform; label: string; count: number }>
          ).map((ch) => {
            const active = channelFilter === ch.id;
            return (
              <button
                key={ch.id}
                type="button"
                onClick={() => setChannelFilter(ch.id)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-[11px] font-semibold whitespace-nowrap cursor-pointer border transition-colors shrink-0"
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
                <span>{ch.label}</span>
                {ch.id !== 'email' && (
                  <span className="font-mono text-[10px] tabular-nums opacity-75">{ch.count}</span>
                )}
              </button>
            );
          })}
        </div>
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <GmailInboxPanel
            tenantId={tenantId}
            lang={lang}
            contacts={contacts}
            onToast={onToast}
            onCreateContactFromEmail={onCreateContactFromEmail}
            onOpenContact={onOpenContact}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex overflow-hidden relative">
      {/* Column 1: Single Unified Chat Box List with Private / Groups Toggle */}
      <div
        className={`${mobileThreadOpen && activeConv ? 'hidden md:flex' : 'flex'} w-full md:w-[304px] lg:w-[324px] shrink-0 border-e flex-col h-full`}
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      >
        <div className="p-3.5 border-b space-y-2.5" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          {/* Prominent 6-Platform Tabs (Always visible) */}
          <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
            {(
              [
                { id: 'all', label: isAr ? 'كل المنصات' : 'All Platforms', count: conversations.length },
                { id: 'whatsapp', label: 'WhatsApp', count: channelCounts.whatsapp },
                { id: 'facebook', label: 'Facebook', count: channelCounts.facebook },
                { id: 'instagram', label: 'Instagram', count: channelCounts.instagram },
                { id: 'tiktok', label: 'TikTok', count: channelCounts.tiktok },
                { id: 'email', label: isAr ? 'البريد' : 'Email', count: channelCounts.email },
              ] as Array<{ id: 'all' | CommunicationPlatform; label: string; count: number }>
            ).map((ch) => {
              const active = channelFilter === ch.id;
              return (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => setChannelFilter(ch.id)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-[11px] font-semibold whitespace-nowrap cursor-pointer border transition-colors shrink-0"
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
                  <span>{ch.label}</span>
                  {ch.id !== 'email' && (
                    <span className="font-mono text-[10px] tabular-nums opacity-75">{ch.count}</span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Private / Groups Switcher — ONLY visible for All Platforms and WhatsApp */}
          {!isSocialChannel && (
            <div
              className="grid grid-cols-2 gap-1 p-1 rounded-lg"
              style={{ backgroundColor: 'var(--ar-surface-muted)' }}
            >
              <button
                type="button"
                onClick={() => setMode('private')}
                className="flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-md text-xs font-medium whitespace-nowrap cursor-pointer transition-colors"
                style={
                  mode === 'private'
                    ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                    : { color: 'var(--ar-text-muted)' }
                }
              >
                <User className="w-3.5 h-3.5 shrink-0" />
                <span>{isAr ? 'خاص' : 'Private'}</span>
                {privateUnread > 0 && (
                  <span className="font-mono text-[10px] font-semibold tabular-nums" style={{ color: 'var(--ar-primary-ink)' }}>
                    ({privateUnread})
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => setMode('group')}
                className="flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-md text-xs font-medium whitespace-nowrap cursor-pointer transition-colors"
                style={
                  mode === 'group'
                    ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                    : { color: 'var(--ar-text-muted)' }
                }
              >
                <Users className="w-3.5 h-3.5 shrink-0" />
                <span>{isAr ? 'مجموعات' : 'Groups'}</span>
                {groupUnread > 0 && (
                  <span className="font-mono text-[10px] font-semibold tabular-nums" style={{ color: 'var(--ar-primary-ink)' }}>
                    ({groupUnread})
                  </span>
                )}
              </button>
            </div>
          )}

          {/* Shared Company WhatsApp Session strip (read-only for all sub-users) */}
          {session && (
            <div
              className="px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 text-[11px]"
              style={{ backgroundColor: 'var(--ar-surface-muted)' }}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{
                    backgroundColor:
                      session.status === 'Connected' ? 'var(--ar-success)' : 'var(--ar-warning)',
                  }}
                />
                <Smartphone className="w-3 h-3 shrink-0" style={{ color: 'var(--ar-text-muted)' }} />
                <span className="truncate font-mono tabular-nums" dir="ltr" style={{ color: 'var(--ar-text)' }}>
                  {session.status === 'Connected'
                    ? session.phoneNumber
                    : isAr
                      ? 'بانتظار ربط الأدمن'
                      : 'Admin link pending'}
                </span>
              </div>
              <span className="shrink-0 font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                {isBusinessUser
                  ? isAr
                    ? 'جلسة مشتركة'
                    : 'Shared'
                  : session.sharedWithCount
                    ? `${session.sharedWithCount} ${isAr ? 'مستخدم' : 'users'}`
                    : isAr
                      ? 'مشتركة'
                      : 'Shared'}
              </span>
            </div>
          )}

          {/* Search + Incoming Message button */}
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 absolute start-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--ar-text-muted)' }} />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={mode === 'group' ? (isAr ? 'بحث في المجموعات...' : 'Search groups...') : t('search', lang)}
                className="ar-input w-full rounded-lg ps-9 pe-3 py-1.5 text-xs"
              />
            </div>
            {onSyncHistory && (
              <button
                type="button"
                disabled={syncingHistory}
                onClick={async () => {
                  setSyncingHistory(true);
                  try {
                    await onSyncHistory();
                  } catch (err) {
                    onToast(err instanceof Error ? err.message : 'Failed to sync history.', 'err');
                  } finally {
                    setSyncingHistory(false);
                  }
                }}
                title={isAr ? 'مزامنة رسائل واتساب وفيسبوك وإنستغرام' : 'Sync WhatsApp, Facebook & Instagram inbox'}
                className="ar-btn-secondary p-1.5 rounded-lg shrink-0 cursor-pointer disabled:opacity-60"
                aria-label="Sync inbox channels"
              >
                <RefreshCw className={`w-4 h-4 ${syncingHistory ? 'animate-spin' : ''}`} />
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowIncomingModal(true)}
              title={isAr ? 'استقبال رسالة واردة (تسجيل تلقائي)' : 'Receive Incoming Message (Auto-register Contact)'}
              className="ar-btn-primary p-1.5 rounded-lg shrink-0 cursor-pointer"
              aria-label="Incoming message"
            >
              <MessageSquarePlus className="w-4 h-4" />
            </button>
          </div>

          {/* Status Filter */}
          <div className="flex items-center gap-1 p-0.5 rounded-lg" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
            {(['all', 'unread', 'unassigned', 'open'] as const).map((f) => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                className="flex-1 py-1 px-1.5 rounded-md text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors"
                style={
                  filter === f
                    ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                    : { color: 'var(--ar-text-muted)' }
                }
              >
                {t(f, lang)}
              </button>
            ))}
          </div>

        </div>

        <div className="flex-1 overflow-y-auto divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          {filtered.length === 0 ? (
            <div className="p-8 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'لا توجد محادثات في هذا القسم.' : 'No conversations in this view.'}
            </div>
          ) : (
            filtered.map((conv) => {
              const contact = conv.contactId ? contactsById.get(conv.contactId) : undefined;
              const isSelected = conv.id === selectedId;
              return (
                <button
                  key={conv.id}
                  onClick={() => {
                    setSelectedId(conv.id);
                    setMobileThreadOpen(true);
                  }}
                  className="w-full text-start p-3.5 flex items-start gap-3 transition-colors cursor-pointer"
                  style={{
                    backgroundColor: isSelected ? 'var(--ar-primary-soft)' : undefined,
                  }}
                >
                  {conv.type === 'group' ? (
                    <div
                      className="w-9 h-9 rounded-full flex items-center justify-center shrink-0"
                      style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-secondary)' }}
                    >
                      <Users className="w-4 h-4" />
                    </div>
                  ) : (
                    <div className="relative shrink-0">
                      <Avatar name={conv.subject} src={contact?.avatarUrl} size="md" />
                      <span className="absolute -bottom-0.5 -end-0.5">
                        <PlatformAvatarBadge platform={conv.platform || contact?.primaryPlatform || 'whatsapp'} size="xs" />
                      </span>
                    </div>
                  )}

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[13px] truncate" style={{ color: 'var(--ar-text)' }}>
                        {contact?.name || conv.subject}
                      </span>
                      <span className="text-[10px] font-mono tabular-nums shrink-0" style={{ color: 'var(--ar-text-muted)' }}>
                        {formatRelativeTime(conv.lastMessageAt)}
                      </span>
                    </div>
                    <p
                      dir={isArabicText(conv.lastMessagePreview) ? 'rtl' : 'ltr'}
                      className="text-xs truncate mt-0.5"
                      style={{ color: 'var(--ar-text-secondary)' }}
                    >
                      {conv.lastMessagePreview}
                    </p>
                    <div className="flex items-center justify-between gap-2 mt-1.5 text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                      <span className="truncate">
                        {conv.type === 'group'
                          ? `${conv.participantCount || 0} ${isAr ? 'أعضاء' : 'members'}`
                          : conv.lastIntent || conv.status}
                        {conv.tags[0] ? ` · ${conv.tags[0]}` : ''}
                      </span>
                      {conv.unreadCount > 0 && (
                        <span
                          className="font-mono font-semibold tabular-nums"
                          style={{ color: 'var(--ar-primary-ink)' }}
                        >
                          {conv.unreadCount} {isAr ? 'جديد' : 'new'}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Column 2: Active Thread */}
      <div
        className={`${mobileThreadOpen && activeConv ? 'flex' : 'hidden md:flex'} flex-1 flex-col min-w-0 h-full`}
        style={{ backgroundColor: 'var(--ar-bg)' }}
      >
        {!activeConv ? (
          <div className="flex-1 flex items-center justify-center text-sm" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr ? 'اختر محادثة لعرض الرسائل.' : 'Select a conversation to view messages.'}
          </div>
        ) : (
          <>
            {/* Thread Header */}
            <div
              className="h-15 px-3 sm:px-5 border-b flex items-center justify-between gap-2 sm:gap-3 shrink-0"
              style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
            >
              <div className="flex items-center gap-2 sm:gap-3 min-w-0">
                <button
                  type="button"
                  onClick={() => setMobileThreadOpen(false)}
                  className="md:hidden ar-btn-secondary p-1.5 rounded-lg shrink-0 cursor-pointer"
                  aria-label={isAr ? 'رجوع للمحادثات' : 'Back to conversations'}
                >
                  {isAr ? <ArrowRight className="w-4 h-4" /> : <ArrowLeft className="w-4 h-4" />}
                </button>
                {activeConv.type === 'group' ? (
                  <div
                    className="w-8 h-8 rounded-full flex items-center justify-center shrink-0"
                    style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-secondary)' }}
                  >
                    <Users className="w-4 h-4" />
                  </div>
                ) : (
                  <div className="relative shrink-0">
                    <Avatar name={linkedContact?.name || activeConv.subject} src={linkedContact?.avatarUrl} size="sm" />
                    <span className="absolute -bottom-0.5 -end-0.5">
                      <PlatformAvatarBadge platform={activeConv.platform || linkedContact?.primaryPlatform || 'whatsapp'} size="xs" />
                    </span>
                  </div>
                )}
                <div className="min-w-0">
                  <div className="font-display font-semibold text-[13px] truncate" style={{ color: 'var(--ar-text)' }}>
                    {linkedContact?.name || activeConv.subject}
                  </div>
                  <div className="text-[11px] truncate font-mono tabular-nums" dir="ltr" style={{ color: 'var(--ar-text-muted)', textAlign: isAr ? 'right' : 'left' }}>
                    {activeConv.type === 'group'
                      ? `${isAr ? 'مجموعة' : 'Group'} · ${activeConv.participantCount || 0} participants`
                      : (() => {
                          const convPlatform = activeConv.platform || linkedContact?.primaryPlatform || 'whatsapp';
                          if (convPlatform !== 'whatsapp') {
                            const platformLabel =
                              convPlatform === 'facebook'
                                ? 'Facebook Messenger'
                                : convPlatform === 'instagram'
                                  ? 'Instagram DM'
                                  : 'TikTok';
                            return `${platformLabel} · ${activeConv.status}`;
                          }
                          const contactLabel = linkedContact?.phone
                            ? linkedContact.phone
                            : linkedContact?.isLidOnly || activeConv.externalChatId?.endsWith('@lid')
                              ? isAr
                                ? 'الرقم غير متاح'
                                : 'Phone unavailable'
                              : activeConv.externalChatId;
                          return `${contactLabel} · ${activeConv.status}`;
                        })()}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() => handleUpdateConv({ aiEnabled: !activeConv.aiEnabled })}
                  aria-label={activeConv.aiEnabled ? (isAr ? 'الذكاء نشط' : 'AI On') : activeConv.aiPausedByHuman ? (isAr ? 'متوقف مؤقتاً' : 'AI Paused') : (isAr ? 'مغلق' : 'AI Off')}
                  className="flex items-center gap-1.5 px-2 sm:px-2.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer transition-colors"
                  style={
                    activeConv.aiEnabled
                      ? { backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }
                      : { backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-muted)' }
                  }
                >
                  <Bot className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{activeConv.aiEnabled ? (isAr ? 'الذكاء نشط' : 'AI On') : activeConv.aiPausedByHuman ? (isAr ? 'متوقف مؤقتاً' : 'AI Paused') : (isAr ? 'مغلق' : 'AI Off')}</span>
                </button>
                <button
                  onClick={handleSummarize}
                  disabled={summarizing}
                  title={t('summarize', lang)}
                  aria-label={t('summarize', lang)}
                  className="ar-btn-secondary flex items-center gap-1.5 px-2 sm:px-2.5 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer"
                >
                  {summarizing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileText className="w-3.5 h-3.5" />}
                  <span className="hidden sm:inline">{t('summarize', lang)}</span>
                </button>
                <button
                  onClick={() => setShowProfileMobile((v) => !v)}
                  className="xl:hidden ar-btn-secondary p-1.5 rounded-lg cursor-pointer"
                  aria-label="Toggle details"
                >
                  <Info className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Inline AI Summary / Error */}
            {aiError && (
              <div
                className="mx-5 mt-3 px-3.5 py-2.5 rounded-lg text-xs flex items-center justify-between gap-2"
                style={{ backgroundColor: 'var(--ar-danger-soft)', color: 'var(--ar-danger)' }}
              >
                <span>{aiError}</span>
                <button onClick={() => setAiError('')} className="cursor-pointer"><X className="w-3.5 h-3.5" /></button>
              </div>
            )}

            {summaryData && (
              <div
                className="mx-5 mt-3 p-4 rounded-xl border text-xs space-y-2"
                style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
              >
                <div className="flex items-center justify-between">
                  <span className="font-display font-semibold" style={{ color: 'var(--ar-primary-ink)' }}>
                    {isAr ? 'ملخص المحادثة' : 'Conversation Summary'} · {summaryData.interestLevel} · {summaryData.intent}
                  </span>
                  <button onClick={() => setSummaryData(null)} className="cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}>
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <p style={{ color: 'var(--ar-text)' }}>{summaryData.summary}</p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                  <div><span className="font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'الاحتياج:' : 'Need:'}</span> <span style={{ color: 'var(--ar-text-secondary)' }}>{summaryData.customerNeed}</span></div>
                  <div><span className="font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'الاعتراضات:' : 'Objections:'}</span> <span style={{ color: 'var(--ar-text-secondary)' }}>{summaryData.objections}</span></div>
                  <div><span className="font-medium" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'الخطوة التالية:' : 'Next step:'}</span> <span style={{ color: 'var(--ar-text-secondary)' }}>{summaryData.nextStep}</span></div>
                </div>
              </div>
            )}

            {/* Messages Area */}
            <div
              ref={scrollContainerRef}
              onScroll={handleScroll}
              className="flex-1 overflow-y-auto px-5 py-4 space-y-3"
            >
              {loadingThread ? (
                <div className="text-center text-xs py-10" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'جاري تحميل الرسائل...' : 'Loading conversation...'}
                </div>
              ) : (
                <>
                  {hasMoreHistory && (
                    <div className="flex justify-center pb-1">
                      <button
                        type="button"
                        onClick={() => void loadOlderMessages()}
                        disabled={loadingOlder}
                        className="ar-btn-secondary px-3 py-1 rounded-md text-[11px] cursor-pointer disabled:opacity-60"
                      >
                        {loadingOlder
                          ? isAr
                            ? 'جاري تحميل الرسائل الأقدم...'
                            : 'Loading older messages...'
                          : isAr
                            ? 'تحميل الرسائل الأقدم'
                            : 'Load older messages'}
                      </button>
                    </div>
                  )}
                  {visibleMessages.map((msg) => {
                  const isOutbound = msg.senderType === 'agent' || msg.senderType === 'ai';
                  const rtl = isArabicText(msg.content);
                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${isOutbound ? 'items-end' : 'items-start'}`}
                    >
                      <div
                        className="max-w-[78%] rounded-xl px-3.5 py-2.5 border"
                        style={
                          isOutbound
                            ? {
                                backgroundColor: 'var(--ar-primary-soft)',
                                borderColor: 'transparent',
                                color: 'var(--ar-text)',
                              }
                            : {
                                backgroundColor: 'var(--ar-surface)',
                                borderColor: 'var(--ar-border)',
                                color: 'var(--ar-text)',
                              }
                        }
                      >
                        {(activeConv.type === 'group' || isOutbound) && (
                          <div className="text-[10px] font-medium mb-1" style={{ color: isOutbound ? 'var(--ar-primary-ink)' : 'var(--ar-text-muted)' }}>
                            {msg.senderType === 'ai' ? `${msg.senderName} (AI)` : msg.senderName}
                          </div>
                        )}
                        {msg.quotedMessageContent && (
                          <div
                            dir={isArabicText(msg.quotedMessageContent) ? 'rtl' : 'ltr'}
                            className="text-[11px] mb-1.5 px-2.5 py-1.5 rounded-md truncate"
                            style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-muted)' }}
                          >
                            {msg.quotedMessageContent}
                          </div>
                        )}
                        {msg.media && msg.media.status !== 'available' && (
                          <div
                            className="mb-1.5 px-2.5 py-2 rounded-lg text-[11px] flex items-center justify-between gap-2 border"
                            style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              {msg.media.processingState === 'pending_download' || msg.media.processingState === 'downloading' ? (
                                <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" style={{ color: 'var(--ar-primary-ink)' }} />
                              ) : (
                                <AlertCircle className="w-3.5 h-3.5 shrink-0" style={{ color: msg.media.status === 'expired' ? 'var(--ar-warning)' : 'var(--ar-danger)' }} />
                              )}
                              <span className="truncate">
                                {msg.media.processingState === 'pending_download' || msg.media.processingState === 'downloading'
                                  ? isAr
                                    ? 'جاري تحميل الوسائط من واتساب...'
                                    : 'Downloading media...'
                                  : msg.media.errorReason ||
                                    (msg.media.status === 'expired'
                                      ? isAr
                                        ? 'انتهت صلاحية الوسائط على واتساب.'
                                        : 'Media expired or unavailable on WhatsApp.'
                                      : isAr
                                        ? 'فشل تحميل الوسائط.'
                                        : 'Media download failed.')}
                              </span>
                            </div>
                            {!isOutbound && msg.externalMessageId && (
                              <button
                                type="button"
                                disabled={Boolean(retryingMediaIds[msg.id])}
                                onClick={() => handleRetryMediaDownload(msg.id)}
                                className="px-2 py-1 rounded-md text-[10px] font-medium flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-50"
                                style={{ backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }}
                              >
                                <RotateCcw className={`w-3 h-3 ${retryingMediaIds[msg.id] ? 'animate-spin' : ''}`} />
                                <span>{isAr ? 'إعادة المحاولة' : 'Retry'}</span>
                              </button>
                            )}
                          </div>
                        )}
                        {msg.media && msg.media.status === 'available' && msg.media.url && (
                          <div className="mb-1.5">
                            {msg.messageType === 'image' && (
                              brokenMediaUrls[msg.media.url] ? (
                                <div
                                  className="px-2.5 py-2 rounded-lg text-[11px] flex items-center gap-2 border"
                                  style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
                                >
                                  <ImageIcon className="w-3.5 h-3.5 shrink-0" />
                                  <span>{isAr ? 'تعذر تحميل معاينة الصورة.' : 'Image preview unavailable.'}</span>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setLightboxMedia({
                                      url: msg.media!.url!,
                                      caption: msg.media!.caption || msg.content,
                                      fileName: msg.media!.fileName,
                                    })
                                  }
                                  className="block rounded-lg overflow-hidden cursor-zoom-in border"
                                  style={{ borderColor: 'var(--ar-border-subtle)' }}
                                >
                                  <img
                                    src={msg.media.url}
                                    alt={msg.media.caption || msg.media.fileName || 'WhatsApp image'}
                                    className="max-w-[280px] max-h-[260px] object-cover"
                                    loading="lazy"
                                    onError={() =>
                                      setBrokenMediaUrls((prev) => ({ ...prev, [msg.media!.url!]: true }))
                                    }
                                  />
                                </button>
                              )
                            )}
                            {msg.messageType === 'sticker' && (
                              brokenMediaUrls[msg.media.url] ? (
                                <div
                                  className="px-2.5 py-2 rounded-lg text-[11px] flex items-center gap-2 border"
                                  style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
                                >
                                  <Sparkles className="w-3.5 h-3.5 shrink-0" />
                                  <span>{isAr ? 'تعذر عرض الملصق.' : 'Sticker unavailable.'}</span>
                                </div>
                              ) : (
                                <div className="inline-flex flex-col items-start gap-1">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setLightboxMedia({
                                        url: msg.media!.url!,
                                        caption: msg.media!.fileName || 'Sticker',
                                        fileName: msg.media!.fileName,
                                      })
                                    }
                                    className="block cursor-zoom-in rounded-lg p-1"
                                  >
                                    <img
                                      src={msg.media.url}
                                      alt={msg.media.fileName || 'WhatsApp sticker'}
                                      className="max-w-[156px] max-h-[156px] object-contain"
                                      loading="lazy"
                                      onError={() =>
                                        setBrokenMediaUrls((prev) => ({ ...prev, [msg.media!.url!]: true }))
                                      }
                                    />
                                  </button>
                                  {msg.media.isAnimated && (
                                    <span className="text-[9px] font-mono px-1.5 py-0.5 rounded" style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-muted)' }}>
                                      {isAr ? 'ملصق متحرك' : 'Animated Sticker'}
                                    </span>
                                  )}
                                </div>
                              )
                            )}
                            {msg.messageType === 'video' && (
                              brokenMediaUrls[msg.media.url] ? (
                                <div
                                  className="px-2.5 py-2 rounded-lg text-[11px] flex items-center gap-2 border"
                                  style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
                                >
                                  <Video className="w-3.5 h-3.5 shrink-0" />
                                  <span>{isAr ? 'تعذر تشغيل الفيديو.' : 'Video playback unavailable.'}</span>
                                </div>
                              ) : (
                                <video
                                  controls
                                  preload="metadata"
                                  src={msg.media.url}
                                  className="max-w-[300px] max-h-[240px] rounded-lg bg-black"
                                  onError={() =>
                                    setBrokenMediaUrls((prev) => ({ ...prev, [msg.media!.url!]: true }))
                                  }
                                />
                              )
                            )}
                            {(msg.messageType === 'voice' || msg.messageType === 'audio') && (
                              <VoiceNotePlayer
                                src={msg.media.url}
                                mode={msg.messageType === 'voice' || msg.media.isVoiceNote ? 'voice' : 'audio'}
                                durationSeconds={msg.media.durationSeconds}
                                waveform={msg.media.waveform}
                                fileName={msg.media.fileName}
                                isOutbound={isOutbound}
                                isAr={isAr}
                              />
                            )}
                            {msg.messageType === 'document' && (() => {
                              const isExternalUrl =
                                msg.media.url.startsWith('http://') || msg.media.url.startsWith('https://');
                              return (
                                <a
                                  href={isExternalUrl ? msg.media.url : `${msg.media.url}?download=1`}
                                  {...(isExternalUrl
                                    ? { target: '_blank', rel: 'noreferrer' }
                                    : { download: msg.media.fileName || 'document' })}
                                  className="flex items-center gap-2.5 px-3 py-2 rounded-lg border text-xs transition-opacity hover:opacity-85"
                                  style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
                                >
                                <FileText className="w-4 h-4 shrink-0" style={{ color: 'var(--ar-primary-ink)' }} />
                                <div className="min-w-0 flex-1">
                                  <div className="font-medium truncate">{msg.media.fileName || 'Document'}</div>
                                  <div className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                                    {[
                                      msg.media.fileName?.includes('.')
                                        ? msg.media.fileName.split('.').pop()?.toUpperCase()
                                        : msg.media.mimeType?.split('/').pop()?.toUpperCase(),
                                      formatBytes(msg.media.sizeBytes),
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')}
                                  </div>
                                </div>
                                <Download className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ar-text-muted)' }} />
                                </a>
                              );
                            })()}
                            {isOutbound &&
                              msg.media.processingState &&
                              (msg.media.processingState === 'pending_upload' ||
                                msg.media.processingState === 'uploading' ||
                                msg.media.processingState === 'queued' ||
                                msg.media.processingState === 'sending') && (
                                <div className="text-[10px] mt-1" style={{ color: 'var(--ar-text-muted)' }}>
                                  {msg.media.processingState === 'sending'
                                    ? isAr
                                      ? 'جاري الإرسال إلى واتساب...'
                                      : 'Sending via WhatsApp...'
                                    : isAr
                                      ? 'في قائمة الإرسال...'
                                      : 'Queued for delivery...'}
                                </div>
                              )}
                          </div>
                        )}
                        {msg.content && (
                          <p dir={rtl ? 'rtl' : 'ltr'} className="text-[13px] leading-relaxed whitespace-pre-wrap">
                            {msg.content}
                          </p>
                        )}
                        {isOutbound && msg.status === 'failed' && msg.id.startsWith('local_') && (
                          <div
                            className="mt-1.5 px-2 py-1 rounded-md text-[10px] flex items-center justify-between gap-2 border"
                            style={{
                              backgroundColor: 'var(--ar-danger-soft)',
                              borderColor: 'var(--ar-danger)',
                              color: 'var(--ar-danger)',
                            }}
                          >
                            <span className="truncate">{msg.deliveryError || (isAr ? 'فشل الإرسال' : 'Failed to send')}</span>
                            <button
                              type="button"
                              disabled={Boolean(retryingMessageIds[msg.id])}
                              onClick={() => {
                                const pendingRow = optimistic.find((o) => o.localId === msg.id);
                                if (pendingRow) void handleRetryOptimistic(pendingRow);
                              }}
                              className="inline-flex items-center gap-0.5 font-sans font-medium shrink-0 cursor-pointer disabled:opacity-60"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>{isAr ? 'إعادة المحاولة' : 'Retry'}</span>
                            </button>
                          </div>
                        )}
                        <div className="flex items-center justify-end gap-1.5 mt-1 text-[10px] font-mono tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                          <PlatformTag platform={messageSources[msg.id]?.platform || msg.platform || activeConv.platform || 'whatsapp'} compact />
                          {msg.detectedIntent && <span>{msg.detectedIntent} ·</span>}
                          <span>{formatClock(msg.createdAt)}</span>
                          {isOutbound && msg.status === 'failed' && (
                            <span
                              className="inline-flex items-center gap-0.5 font-sans font-medium"
                              style={{ color: 'var(--ar-danger)' }}
                              title={msg.deliveryError || 'Delivery failed'}
                            >
                              <AlertCircle className="w-3 h-3" />
                              <span>{isAr ? 'فشل الإرسال' : 'Failed'}</span>
                            </span>
                          )}
                          {isOutbound && msg.status === 'cancelled' && (
                            <span
                              className="inline-flex items-center gap-0.5 font-sans font-medium"
                              style={{ color: 'var(--ar-text-muted)' }}
                              title={msg.deliveryError || 'Cancelled'}
                            >
                              <X className="w-3 h-3" />
                              <span>{isAr ? 'ملغاة' : 'Cancelled'}</span>
                            </span>
                          )}
                          {isOutbound && msg.status === 'queued' && (
                            <Clock className="w-3 h-3" style={{ color: 'var(--ar-text-muted)' }} />
                          )}
                          {isOutbound && msg.status === 'processing' && (
                            <Loader2 className="w-3 h-3 animate-spin" style={{ color: 'var(--ar-text-muted)' }} />
                          )}
                          {isOutbound && msg.status === 'sent' && (
                            <Check className="w-3 h-3" style={{ color: 'var(--ar-text-muted)' }} />
                          )}
                          {isOutbound && msg.status === 'delivered' && (
                            <CheckCheck className="w-3 h-3" style={{ color: 'var(--ar-text-muted)' }} />
                          )}
                          {isOutbound && msg.status === 'read' && (
                            <CheckCheck className="w-3 h-3" style={{ color: 'var(--ar-primary-ink)' }} />
                          )}
                          {isOutbound &&
                            msg.status === 'failed' &&
                            !msg.id.startsWith('local_') &&
                            !msg.uncertainOutcome && (
                              <button
                                type="button"
                                disabled={Boolean(retryingMessageIds[msg.id])}
                                onClick={() => void handleRetrySend(msg.id)}
                                className="inline-flex items-center gap-0.5 font-sans font-medium cursor-pointer disabled:opacity-60"
                                style={{ color: 'var(--ar-danger)' }}
                                title={msg.deliveryError || 'Delivery failed'}
                              >
                                <RotateCcw className={`w-3 h-3 ${retryingMessageIds[msg.id] ? 'animate-spin' : ''}`} />
                                <span>{isAr ? 'إعادة المحاولة' : 'Retry'}</span>
                              </button>
                            )}
                        </div>
                      </div>
                    </div>
                  );
                })}
                </>
              )}
              <div ref={endRef} />
            </div>

            {/* Composer */}
            <div className="p-4 border-t shrink-0 relative" style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}>
              {activeConv.aiPausedByHuman && (
                <div className="text-[11px] mb-2" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'تم إيقاف الذكاء الاصطناعي بعد الرد البشري. اضغط «متوقف مؤقتاً» بالأعلى لإعادة التفعيل.'
                    : 'AI paused after manual human reply. Toggle "AI Paused" above to re-enable.'}
                </div>
              )}

              {/* Pending attachment preview */}
              {pendingMedia && (
                <div
                  className="mb-2.5 p-2.5 rounded-lg border flex flex-wrap items-center gap-3"
                  style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)' }}
                >
                  {pendingMedia.kind === 'image' ? (
                    <img src={pendingMedia.dataUrl} alt={pendingMedia.fileName} className="w-12 h-12 rounded-md object-cover shrink-0" />
                  ) : pendingMedia.kind === 'video' ? (
                    <Video className="w-6 h-6 shrink-0" style={{ color: 'var(--ar-primary-ink)' }} />
                  ) : pendingMedia.kind === 'audio' ? (
                    <Mic className="w-6 h-6 shrink-0" style={{ color: 'var(--ar-primary-ink)' }} />
                  ) : (
                    <FileText className="w-6 h-6 shrink-0" style={{ color: 'var(--ar-primary-ink)' }} />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium truncate" style={{ color: 'var(--ar-text)' }}>
                      {pendingMedia.fileName}
                    </div>
                    <div className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                      {pendingMedia.mimeType} · {formatBytes(pendingMedia.sizeBytes)}
                    </div>
                    {pendingMedia.kind === 'audio' && (
                      <label className="inline-flex items-center gap-1.5 text-[11px] mt-1 cursor-pointer" style={{ color: 'var(--ar-text-secondary)' }}>
                        <input
                          type="checkbox"
                          checked={Boolean(pendingMedia.isVoiceNote)}
                          onChange={(e) =>
                            setPendingMedia((prev) => (prev ? { ...prev, isVoiceNote: e.target.checked } : prev))
                          }
                        />
                        <span>{isAr ? 'إرسال كـ Voice Note (رسالة صوتية PTT)' : 'Send as WhatsApp Voice Note (PTT)'}</span>
                      </label>
                    )}
                    {(pendingMedia.mimeType === 'image/webp' || /\.webp$/i.test(pendingMedia.fileName)) && (
                      <label className="inline-flex items-center gap-1.5 text-[11px] mt-1 cursor-pointer" style={{ color: 'var(--ar-text-secondary)' }}>
                        <input
                          type="checkbox"
                          checked={Boolean(pendingMedia.isSticker)}
                          onChange={(e) =>
                            setPendingMedia((prev) => (prev ? { ...prev, isSticker: e.target.checked } : prev))
                          }
                        />
                        <span>{isAr ? 'إرسال كـ ملصق واتساب (Sticker)' : 'Send as WhatsApp Sticker'}</span>
                      </label>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setPendingMedia(null)}
                    className="p-1 rounded-md cursor-pointer hover:opacity-75"
                    style={{ color: 'var(--ar-text-muted)' }}
                    aria-label="Remove attachment"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              {/* Snippets Picker Popover */}
              {showSnippets && (
                <div
                  className="absolute bottom-full start-4 mb-2 w-80 max-w-[calc(100%-2rem)] rounded-xl border shadow-lg z-30 overflow-hidden"
                  style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
                >
                  <div className="px-3 py-2 border-b flex items-center justify-between" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                    <span className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                      {isAr ? 'القوالب السريعة' : 'Snippets'}
                    </span>
                    <button type="button" onClick={() => setShowSnippets(false)} className="cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}>
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="p-2 border-b" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                    <input
                      value={snippetSearch}
                      onChange={(e) => setSnippetSearch(e.target.value)}
                      placeholder={isAr ? 'بحث في القوالب...' : 'Search snippets...'}
                      className="ar-input w-full rounded-md px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div className="max-h-56 overflow-y-auto divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                    {snippetsLoading ? (
                      <div className="p-4 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                        {isAr ? 'جاري التحميل...' : 'Loading...'}
                      </div>
                    ) : snippets.filter((s) => !snippetSearch.trim() || s.title.toLowerCase().includes(snippetSearch.toLowerCase()) || s.content.toLowerCase().includes(snippetSearch.toLowerCase())).length === 0 ? (
                      <div className="p-4 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                        {isAr ? 'لا توجد قوالب متاحة.' : 'No snippets found.'}
                      </div>
                    ) : (
                      snippets
                        .filter((s) => !snippetSearch.trim() || s.title.toLowerCase().includes(snippetSearch.toLowerCase()) || s.content.toLowerCase().includes(snippetSearch.toLowerCase()))
                        .map((s) => (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => {
                              setComposer((prev) => (prev.trim() ? `${prev}\n${s.content}` : s.content));
                              setShowSnippets(false);
                              setSnippetSearch('');
                            }}
                            className="w-full text-start px-3 py-2 hover:opacity-85 cursor-pointer"
                          >
                            <div className="text-xs font-medium truncate" style={{ color: 'var(--ar-text)' }}>
                              {s.title}
                            </div>
                            <div className="text-[11px] truncate mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                              {s.content}
                            </div>
                          </button>
                        ))
                    )}
                  </div>
                </div>
              )}

              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,video/*,audio/*,.webp,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip"
                className="hidden"
                onChange={handleSelectMediaFile}
              />

              {channelOptions.length > 1 && (
                <div className="flex items-center gap-1.5 mb-2 flex-wrap">
                  <span className="text-[10px] font-semibold" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr ? 'قناة الإرسال:' : 'Send via:'}
                  </span>
                  {channelOptions.map((ch) => {
                    const isActive =
                      selectedChannel.platform === ch.platform &&
                      (!ch.accountId || selectedChannel.accountId === ch.accountId);
                    return (
                      <button
                        key={`${ch.platform}_${ch.accountId || 'def'}`}
                        type="button"
                        disabled={!ch.eligible}
                        title={ch.reason || (ch.accountName ? `${ch.label} (${ch.accountName})` : ch.label)}
                        onClick={() => setSelectedChannel({ platform: ch.platform, accountId: ch.accountId })}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium border cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                        style={{
                          backgroundColor: isActive ? 'var(--ar-primary-soft)' : 'var(--ar-surface-muted)',
                          borderColor: isActive ? 'var(--ar-primary)' : 'var(--ar-border-subtle)',
                          color: isActive ? 'var(--ar-primary-ink)' : 'var(--ar-text-secondary)',
                        }}
                      >
                        <PlatformTag platform={ch.platform} />
                      </button>
                    );
                  })}
                </div>
              )}

              {selectedChannel.platform === 'tiktok' && (
                <div className="text-[11px] mb-2 px-2.5 py-1.5 rounded-lg border" style={{ backgroundColor: 'var(--ar-warning-soft)', borderColor: 'var(--ar-border)', color: 'var(--ar-warning)' }}>
                  {isAr
                    ? 'واجهة TikTok الرسمية لا تدعم الرسائل المباشرة (DM). اختر قناة أخرى للرد.'
                    : 'Official TikTok API does not support direct messages (DM). Select another channel to reply.'}
                </div>
              )}

              {(selectedChannel.platform === 'facebook' || selectedChannel.platform === 'instagram') && socialAttOpen && (
                <div
                  className="mb-2.5 p-2.5 rounded-lg border flex flex-wrap sm:flex-nowrap items-center gap-2"
                  style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)' }}
                >
                  <select
                    value={socialAttType}
                    onChange={(e) => setSocialAttType(e.target.value as 'image' | 'video' | 'audio' | 'file')}
                    className="ar-input rounded-md px-2 py-1.5 text-xs shrink-0"
                    aria-label="Attachment type"
                  >
                    <option value="image">{isAr ? 'صورة' : 'Image'}</option>
                    <option value="video">{isAr ? 'فيديو' : 'Video'}</option>
                    <option value="audio">{isAr ? 'صوت' : 'Audio'}</option>
                    <option value="file">{isAr ? 'ملف' : 'File'}</option>
                  </select>
                  <input
                    type="url"
                    value={socialAttUrl}
                    onChange={(e) => setSocialAttUrl(e.target.value)}
                    placeholder={isAr ? 'رابط HTTPS عام للمرفق (https://...)' : 'Public HTTPS attachment URL (https://...)'}
                    className="ar-input flex-1 min-w-[180px] rounded-md px-2.5 py-1.5 text-xs"
                    dir="ltr"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setSocialAttUrl('');
                      setSocialAttOpen(false);
                    }}
                    className="p-1 rounded-md cursor-pointer hover:opacity-75"
                    style={{ color: 'var(--ar-text-muted)' }}
                    aria-label="Close attachment URL"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              <div className="flex flex-wrap sm:flex-nowrap items-end gap-2">
                {!voiceRecorderActive && (
                  <>
                    {selectedChannel.platform === 'whatsapp' && (
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        title={isAr ? 'إرفاق صورة أو ملصق أو ملف أو فيديو أو صوت' : 'Attach image, sticker, video, audio, or document'}
                        className="ar-btn-secondary p-2.5 rounded-lg shrink-0 cursor-pointer"
                        aria-label="Attach file"
                      >
                        <Paperclip className="w-4 h-4" />
                      </button>
                    )}
                    {(selectedChannel.platform === 'facebook' || selectedChannel.platform === 'instagram') && (
                      <button
                        type="button"
                        onClick={() => setSocialAttOpen((v) => !v)}
                        title={isAr ? 'إرفاق رابط وسائط HTTPS عام' : 'Attach public HTTPS media URL'}
                        className="ar-btn-secondary p-2.5 rounded-lg shrink-0 cursor-pointer"
                        style={
                          socialAttOpen || socialAttUrl.trim()
                            ? { backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }
                            : undefined
                        }
                        aria-label="Attach social media URL"
                      >
                        <Paperclip className="w-4 h-4" />
                      </button>
                    )}
                    {(selectedChannel.platform === 'whatsapp' || selectedChannel.platform === 'facebook' || selectedChannel.platform === 'instagram') && (
                      <button
                        type="button"
                        onClick={() => setStoragePickerOpen(true)}
                        title={isAr ? 'إرفاق من مساحة تخزين MARKA' : 'Attach from MARKA Storage'}
                        className="ar-btn-secondary p-2.5 rounded-lg shrink-0 cursor-pointer"
                        aria-label="Attach from Storage"
                      >
                        <HardDrive className="w-4 h-4" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowSnippets((v) => !v)}
                      title={isAr ? 'إدراج قالب سريع (Snippet)' : 'Insert CRM snippet'}
                      className="ar-btn-secondary p-2.5 rounded-lg shrink-0 cursor-pointer"
                      aria-label="Insert snippet"
                    >
                      <MessageSquareQuote className="w-4 h-4" />
                    </button>
                  </>
                )}

                {selectedChannel.platform === 'whatsapp' && !pendingMedia && !composer.trim() && (
                  <VoiceNoteRecorder
                    isAr={isAr}
                    sending={uploadingMedia}
                    onStartRecordingStateChange={setVoiceRecorderActive}
                    onSendVoiceNote={handleSendVoiceNote}
                    onError={(msg) => onToast(msg, 'err')}
                  />
                )}

                {!voiceRecorderActive && (
                  <>
                    <textarea
                      rows={2}
                      dir={composer ? (isArabicText(composer) ? 'rtl' : 'ltr') : isAr ? 'rtl' : 'ltr'}
                      disabled={selectedChannel.platform === 'tiktok'}
                      value={composer}
                      onChange={(e) => setComposer(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void handleSend();
                        }
                      }}
                      placeholder={
                        selectedChannel.platform !== 'whatsapp'
                          ? isAr
                            ? `اكتب رداً عبر ${selectedChannel.platform === 'facebook' ? 'Facebook' : selectedChannel.platform === 'instagram' ? 'Instagram' : 'TikTok'}...`
                            : `Type a ${selectedChannel.platform === 'facebook' ? 'Facebook' : selectedChannel.platform === 'instagram' ? 'Instagram' : 'TikTok'} reply...`
                          : pendingMedia
                            ? isAr
                              ? 'أضف تعليقاً اختيارياً للملف...'
                              : 'Add an optional caption...'
                            : mode === 'group'
                              ? isAr
                                ? 'اكتب رداً داخل مجموعة واتساب...'
                                : 'Reply inside this WhatsApp group...'
                              : isAr
                                ? 'اكتب رد واتساب (Shift+Enter لسطر جديد)...'
                                : 'Type a WhatsApp reply (Shift+Enter for new line)...'
                      }
                      className="ar-input order-first basis-full w-full sm:order-none sm:basis-auto sm:flex-1 rounded-lg px-3.5 py-2 text-sm resize-none disabled:opacity-55"
                    />
                    <button
                      onClick={() => void handleSend()}
                      disabled={
                        uploadingMedia ||
                        selectedChannel.platform === 'tiktok' ||
                        (!composer.trim() && !pendingMedia && !socialAttUrl.trim())
                      }
                      className="ar-btn-primary ms-auto sm:ms-0 px-4 py-2.5 rounded-lg text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                    >
                      {uploadingMedia ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                      <span>{uploadingMedia ? (isAr ? 'جاري الرفع...' : 'Sending...') : t('send', lang)}</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Column 3: Contact Details / Tags & Pipeline / Notes (or Group Details) */}
      {activeConv && (
        <aside
          className={`${
            showProfileMobile ? 'flex absolute inset-y-0 end-0 z-20' : 'hidden xl:flex'
          } w-[328px] shrink-0 border-s flex-col h-full overflow-hidden`}
          style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
        >
          {/* Drawer Header */}
          <div className="px-4 py-3 border-b flex items-center justify-between gap-2 shrink-0" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            <div className="min-w-0">
              <h3 className="font-display font-semibold text-xs truncate" style={{ color: 'var(--ar-text)' }}>
                {activeConv.type === 'group'
                  ? isAr ? 'تفاصيل المجموعة' : 'Group Details'
                  : linkedContact?.name || activeConv.subject}
              </h3>
              <div dir="ltr" className="text-[10px] font-mono tabular-nums truncate" style={{ color: 'var(--ar-text-muted)', textAlign: isAr ? 'right' : 'left' }}>
                {activeConv.type === 'group'
                  ? `${activeConv.participantCount || 0} members`
                  : (() => {
                      const convPlatform = activeConv.platform || linkedContact?.primaryPlatform || 'whatsapp';
                      if (convPlatform !== 'whatsapp') {
                        return convPlatform === 'facebook'
                          ? 'Facebook Messenger'
                          : convPlatform === 'instagram'
                            ? 'Instagram DM'
                            : 'TikTok';
                      }
                      return linkedContact?.phone || activeConv.externalChatId;
                    })()}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <select
                value={activeConv.status}
                onChange={(e) => handleUpdateConv({ status: e.target.value as Conversation['status'] })}
                className="ar-input rounded-md px-2 py-1 text-[10px] cursor-pointer"
                aria-label="Conversation status"
              >
                <option value="open">{t('open', lang)}</option>
                <option value="pending">{t('pending', lang)}</option>
                <option value="resolved">{t('resolved', lang)}</option>
              </select>
              <button onClick={() => setShowProfileMobile(false)} className="xl:hidden cursor-pointer p-1" style={{ color: 'var(--ar-text-muted)' }}>
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {linkedContact ? (
            <ContactSidePanel
              contact={linkedContact}
              tags={tags}
              customFields={customFields}
              pipelines={pipelines}
              opportunities={opportunities}
              users={users}
              currency={currency}
              lang={lang}
              hasConversationMessages={visibleMessages.length > 0}
              notes={notes}
              onAddNote={handleAddNoteContent}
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
          ) : (
            <div className="flex-1 overflow-y-auto p-4 space-y-5">
              <div>
                <label className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'المسؤول' : 'Assigned Agent'}
                </label>
                <select
                  value={activeConv.assignedUserId || ''}
                  onChange={(e) => handleUpdateConv({ assignedUserId: e.target.value || '' })}
                  className="ar-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                >
                  <option value="">{isAr ? 'غير مسند' : 'Unassigned'}</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>{u.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <div className="text-[11px] font-medium mb-2" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'التاجات' : 'Tags'}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {tags.map((tag) => {
                    const active = activeConv.tags.includes(tag.name);
                    return (
                      <button
                        key={tag.id}
                        onClick={() => toggleGroupTag(tag.name)}
                        className="px-2 py-1 rounded-md text-[11px] font-medium cursor-pointer"
                        style={
                          active
                            ? { backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }
                            : { backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-muted)' }
                        }
                      >
                        {active ? `✓ ${tag.name}` : tag.name}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="pt-3 border-t space-y-2.5" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                <div className="text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                  {t('notes', lang)}
                </div>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!noteText.trim()) return;
                    await handleAddNoteContent(noteText.trim());
                    setNoteText('');
                  }}
                  className="flex gap-1.5"
                >
                  <input
                    value={noteText}
                    onChange={(e) => setNoteText(e.target.value)}
                    placeholder={isAr ? 'أضف ملاحظة...' : 'Add internal note...'}
                    className="ar-input flex-1 rounded-md px-2.5 py-1.5 text-xs"
                  />
                  <button type="submit" className="ar-btn-secondary p-1.5 rounded-md shrink-0 cursor-pointer">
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
                </div>
              </div>
            </div>
          )}
        </aside>
      )}

      {/* Receive Incoming WhatsApp Message Modal (auto-registers contact + auto-fills fields) */}
      {showIncomingModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
          <form onSubmit={handleReceiveIncomingSubmit} className="ar-surface rounded-xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="font-display font-semibold text-base" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'استقبال رسالة واتساب واردة' : 'Incoming WhatsApp Message'}
                </h3>
                <p className="text-[11px] mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'يسجّل جهة الاتصال تلقائياً في CRM باسمها ورقمها ويملأ الحقول المتاحة.'
                    : 'Automatically registers the contact in CRM with WhatsApp name & phone and extracts fields.'}
                </p>
              </div>
              <button type="button" onClick={() => setShowIncomingModal(false)} className="cursor-pointer" style={{ color: 'var(--ar-text-muted)' }}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                    {isAr ? 'الاسم على واتساب *' : 'WhatsApp Name *'}
                  </label>
                  <input
                    required
                    value={incName}
                    onChange={(e) => setIncName(e.target.value)}
                    className="ar-input w-full rounded-lg px-3 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                    {isAr ? 'رقم الهاتف *' : 'Phone Number *'}
                  </label>
                  <input
                    required
                    value={incPhone}
                    onChange={(e) => setIncPhone(e.target.value)}
                    className="ar-input w-full rounded-lg px-3 py-2 text-xs font-mono"
                  />
                </div>
              </div>
              {mode === 'group' && (
                <div>
                  <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                    {isAr ? 'اسم المجموعة' : 'Group Name'}
                  </label>
                  <input
                    value={incGroupSubject}
                    onChange={(e) => setIncGroupSubject(e.target.value)}
                    placeholder={isAr ? 'مجموعة العملاء الجدد' : 'Customer Group'}
                    className="ar-input w-full rounded-lg px-3 py-2 text-xs"
                  />
                </div>
              )}
              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr ? 'نص الرسالة *' : 'Message Text *'}
                </label>
                <textarea
                  required
                  rows={3}
                  value={incContent}
                  onChange={(e) => setIncContent(e.target.value)}
                  className="ar-input w-full rounded-lg px-3 py-2 text-xs resize-none"
                />
              </div>
              <label className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--ar-text-secondary)' }}>
                <input
                  type="checkbox"
                  checked={incUseAI}
                  onChange={(e) => setIncUseAI(e.target.checked)}
                />
                <span>{isAr ? 'استخراج وملء الحقول بالذكاء الاصطناعي (AI) تلقائياً' : 'Auto-extract fields using AI (Gemini)'}</span>
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowIncomingModal(false)}
                className="ar-btn-secondary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer"
              >
                {t('cancel', lang)}
              </button>
              <button
                type="submit"
                disabled={incSending}
                className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-60"
              >
                {incSending ? (isAr ? 'جاري التسجيل...' : 'Processing...') : isAr ? 'استقبال وتسجيل تلقائي' : 'Receive & Auto-Save'}
              </button>
            </div>
          </form>
        </div>
      )}
      {/* Image Lightbox Preview Modal */}
      {lightboxMedia && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={() => setLightboxMedia(null)}
        >
          <div className="relative max-w-4xl max-h-[90vh] flex flex-col items-center gap-3" onClick={(e) => e.stopPropagation()}>
            <div className="absolute -top-10 end-0 flex items-center gap-3">
              <a
                href={`${lightboxMedia.url}?download=1`}
                download={lightboxMedia.fileName || 'image'}
                className="text-white/90 hover:text-white flex items-center gap-1 text-xs"
              >
                <Download className="w-4 h-4" />
                <span>{isAr ? 'تحميل' : 'Download'}</span>
              </a>
              <button
                type="button"
                onClick={() => setLightboxMedia(null)}
                className="text-white/90 hover:text-white cursor-pointer"
                aria-label="Close image preview"
              >
                <X className="w-6 h-6" />
              </button>
            </div>
            <img src={lightboxMedia.url} alt={lightboxMedia.caption || 'Preview'} className="max-w-full max-h-[80vh] rounded-lg object-contain" />
            {lightboxMedia.caption && (
              <p className="text-sm text-white/90 text-center max-w-2xl">{lightboxMedia.caption}</p>
            )}
          </div>
        </div>
      )}

      <MarkaFilePickerModal
        open={storagePickerOpen}
        onClose={() => setStoragePickerOpen(false)}
        language={lang}
        title={isAr ? 'إرفاق ملف من مساحة تخزين MARKA' : 'Attach File from MARKA Storage'}
        onSelect={(picked: StorageFileRecord[]) => {
          const f = picked[0];
          if (!f) return;
          if (selectedChannel.platform === 'whatsapp') {
            void (async () => {
              try {
                const { dataUrl, mimeType, fileName } = await storageApi.fetchFileContent(f.id);
                const kind: 'image' | 'video' | 'audio' | 'document' =
                  f.category === 'image'
                    ? 'image'
                    : f.category === 'video'
                      ? 'video'
                      : f.category === 'audio'
                        ? 'audio'
                        : 'document';
                setPendingMedia({
                  dataUrl,
                  mimeType: mimeType || f.mimeType,
                  fileName: fileName || f.name,
                  sizeBytes: f.sizeBytes,
                  kind,
                });
              } catch (err) {
                onToast(err instanceof Error ? err.message : 'Failed to load Storage file.', 'err');
              }
            })();
          } else if (f.previewUrl) {
            const absUrl = f.previewUrl.startsWith('http') ? f.previewUrl : `${window.location.origin}${f.previewUrl}`;
            setSocialAttType(
              f.category === 'image' ? 'image' : f.category === 'video' ? 'video' : f.category === 'audio' ? 'audio' : 'file'
            );
            setSocialAttUrl(absUrl);
            setSocialAttOpen(true);
          }
        }}
      />
    </div>
  );
}
