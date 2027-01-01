import { useEffect, useRef, useState } from 'react';
import {
  Bot,
  Image as ImageIcon,
  Loader2,
  Mic,
  Paperclip,
  RotateCcw,
  Send,
  ShieldAlert,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import type { AIAgent } from '../../types.ts';
import { api } from '../../lib/api.ts';
import { isArabicText } from '../../lib/format.ts';
import type { Lang } from '../../lib/i18n.ts';

interface SandboxActionSummary {
  actionId: string;
  status: string;
  durationMs: number;
  summary?: string;
}

interface SandboxAttachmentMeta {
  type: 'image' | 'audio';
  mimeType: string;
  fileName?: string;
  durationSeconds?: number;
}

interface PendingAttachment extends SandboxAttachmentMeta {
  id: string;
  dataBase64: string;
  previewUrl?: string;
}

interface SandboxChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'error';
  content: string;
  createdAt: string;
  model?: string;
  providerName?: string;
  latencyMs?: number;
  matchedSources?: string[];
  actionsExecuted?: SandboxActionSummary[];
  shouldHandoff?: boolean;
  failedText?: string;
  attachments?: SandboxAttachmentMeta[];
  transcript?: string;
}

interface StoredSandboxState {
  messages: SandboxChatMessage[];
  draft: string;
}

interface AgentSideChatProps {
  tenantId: string;
  agent: AIAgent;
  providerName?: string;
  modelName?: string;
  lang: Lang;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

const STORAGE_PREFIX = 'marka_ai_sandbox_chat_v1';
const MAX_HISTORY_TURNS = 30;
const MAX_STORED_MESSAGES = 120;
const MAX_ATTACHMENTS = 4;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

function getStorageKey(tenantId: string, agentId: string): string {
  return `${STORAGE_PREFIX}:${tenantId}:${agentId}`;
}

function readStoredChat(tenantId: string, agentId: string): StoredSandboxState {
  try {
    const raw = window.localStorage.getItem(getStorageKey(tenantId, agentId));
    if (!raw) return { messages: [], draft: '' };
    const parsed = JSON.parse(raw) as Partial<StoredSandboxState>;
    const messages = Array.isArray(parsed.messages)
      ? parsed.messages.filter(
          (m): m is SandboxChatMessage =>
            Boolean(m) &&
            typeof m.id === 'string' &&
            (m.role === 'user' || m.role === 'assistant' || m.role === 'error') &&
            typeof m.content === 'string' &&
            typeof m.createdAt === 'string'
        )
      : [];
    const draft = typeof parsed.draft === 'string' ? parsed.draft : '';
    return { messages: messages.slice(-MAX_STORED_MESSAGES), draft };
  } catch {
    return { messages: [], draft: '' };
  }
}

function writeStoredChat(tenantId: string, agentId: string, state: StoredSandboxState): void {
  try {
    // Strip any transient fields and keep only lightweight metadata in localStorage.
    const safeMessages: SandboxChatMessage[] = state.messages
      .slice(-MAX_STORED_MESSAGES)
      .map((m) => ({
        ...m,
        attachments: m.attachments?.map((att) => ({
          type: att.type,
          mimeType: att.mimeType,
          fileName: att.fileName,
          durationSeconds: att.durationSeconds,
        })),
      }));
    window.localStorage.setItem(
      getStorageKey(tenantId, agentId),
      JSON.stringify({
        messages: safeMessages,
        draft: state.draft,
      })
    );
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

function clearStoredChat(tenantId: string, agentId: string): void {
  try {
    window.localStorage.removeItem(getStorageKey(tenantId, agentId));
  } catch {
    // Ignore storage restrictions.
  }
}

function formatTimeShort(iso: string, isAr: boolean): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString(isAr ? 'ar-EG' : 'en-US', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

function makeMessageId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Failed to read file.'));
    };
    reader.onerror = () => reject(reader.error || new Error('Failed to read file.'));
    reader.readAsDataURL(blob);
  });
}

function extractBase64Payload(dataUrl: string): string {
  const marker = ';base64,';
  const idx = dataUrl.indexOf(marker);
  return dataUrl.startsWith('data:') && idx !== -1 ? dataUrl.slice(idx + marker.length) : dataUrl;
}

function extractVoiceTranscript(incomingMessage?: string): string | undefined {
  if (!incomingMessage) return undefined;
  const match = incomingMessage.match(/\[Voice note\]:\s*(.+?)(?:\n|$)/i);
  return match?.[1]?.trim() || undefined;
}

const STARTER_PROMPTS_AR = [
  'مرحباً، ما هي الباقات والأسعار المتاحة؟',
  'عايز تفاصيل أكتر عن طريقة الحجز',
  'ممكن أتواصل مع خدمة العملاء؟',
];

const STARTER_PROMPTS_EN = [
  'Hi, what plans and pricing do you offer?',
  'Can you explain how booking works?',
  'Can I speak with customer support?',
];

export function AgentSideChat({
  tenantId,
  agent,
  providerName,
  modelName,
  lang,
  onToast,
}: AgentSideChatProps) {
  const isAr = lang === 'ar';
  const [messages, setMessages] = useState<SandboxChatMessage[]>(() => readStoredChat(tenantId, agent.id).messages);
  const [draft, setDraft] = useState<string>(() => readStoredChat(tenantId, agent.id).draft);
  const [sending, setSending] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [pendingAttachments, setPendingAttachments] = useState<PendingAttachment[]>([]);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const loadedKeyRef = useRef(getStorageKey(tenantId, agent.id));
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordingChunksRef = useRef<Blob[]>([]);
  const recordingStartedAtRef = useRef<number>(0);
  const recordingTimerRef = useRef<number | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  // Keep in-memory image preview URLs per message ID without storing base64 in localStorage.
  const [sessionImagePreviews, setSessionImagePreviews] = useState<Record<string, string[]>>({});

  function stopRecordingResources() {
    if (recordingTimerRef.current != null) {
      window.clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    mediaRecorderRef.current = null;
    setIsRecording(false);
    setRecordingSeconds(0);
  }

  useEffect(() => {
    return () => {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore unmount stop errors.
        }
      }
      if (recordingTimerRef.current != null) window.clearInterval(recordingTimerRef.current);
      if (streamRef.current) streamRef.current.getTracks().forEach((track) => track.stop());
    };
  }, []);

  // Switch conversation thread seamlessly when tenant or agent changes (without wiping history).
  useEffect(() => {
    const key = getStorageKey(tenantId, agent.id);
    if (loadedKeyRef.current === key) return;
    loadedKeyRef.current = key;
    const stored = readStoredChat(tenantId, agent.id);
    setMessages(stored.messages);
    setDraft(stored.draft);
    setPendingAttachments([]);
    setSessionImagePreviews({});
    setSending(false);
    setElapsedSeconds(0);
  }, [tenantId, agent.id]);

  // Persist messages & draft to localStorage so switching tabs/pages never loses the test chat.
  useEffect(() => {
    const currentKey = getStorageKey(tenantId, agent.id);
    if (loadedKeyRef.current !== currentKey) return;
    writeStoredChat(tenantId, agent.id, { messages, draft });
  }, [tenantId, agent.id, messages, draft]);

  // Keep the latest message visible while chatting.
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, sending]);

  // Track elapsed wait time while waiting for the provider (no client timeout).
  useEffect(() => {
    if (!sending) {
      setElapsedSeconds(0);
      return;
    }
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [sending]);

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;

    const remaining = MAX_ATTACHMENTS - pendingAttachments.length;
    if (remaining <= 0) {
      onToast(
        isAr ? `الحد الأقصى ${MAX_ATTACHMENTS} مرفقات في الرسالة الواحدة.` : `Maximum ${MAX_ATTACHMENTS} attachments per message.`,
        'err'
      );
      return;
    }

    const added: PendingAttachment[] = [];
    for (const file of files.slice(0, remaining)) {
      const mime = (file.type || '').split(';')[0].trim().toLowerCase();
      const isImage = mime.startsWith('image/');
      const isAudio = mime.startsWith('audio/');
      if (!isImage && !isAudio) {
        onToast(
          isAr ? `نوع الملف غير مدعوم: ${file.name}` : `Unsupported file type: ${file.name}`,
          'err'
        );
        continue;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        onToast(
          isAr ? `حجم الملف كبير جداً (الحد الأقصى 10MB): ${file.name}` : `File exceeds 10MB limit: ${file.name}`,
          'err'
        );
        continue;
      }
      try {
        const dataUrl = await readBlobAsDataUrl(file);
        added.push({
          id: makeMessageId('att'),
          type: isImage ? 'image' : 'audio',
          mimeType: mime,
          dataBase64: extractBase64Payload(dataUrl),
          fileName: file.name,
          previewUrl: isImage ? dataUrl : undefined,
        });
      } catch {
        onToast(isAr ? `تعذرت قراءة الملف: ${file.name}` : `Could not read file: ${file.name}`, 'err');
      }
    }

    if (added.length > 0) {
      setPendingAttachments((prev) => [...prev, ...added].slice(0, MAX_ATTACHMENTS));
    }
  }

  async function toggleVoiceRecording() {
    if (sending) return;
    if (isRecording) {
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        recorder.stop();
      } else {
        stopRecordingResources();
      }
      return;
    }

    if (pendingAttachments.length >= MAX_ATTACHMENTS) {
      onToast(
        isAr ? `الحد الأقصى ${MAX_ATTACHMENTS} مرفقات في الرسالة الواحدة.` : `Maximum ${MAX_ATTACHMENTS} attachments per message.`,
        'err'
      );
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      onToast(
        isAr ? 'متصفحك لا يدعم تسجيل الصوت مباشرة.' : 'Your browser does not support voice recording.',
        'err'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const candidateMimes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
      const chosenMime = candidateMimes.find((m) => MediaRecorder.isTypeSupported(m));
      const recorder = chosenMime ? new MediaRecorder(stream, { mimeType: chosenMime }) : new MediaRecorder(stream);

      recordingChunksRef.current = [];
      recordingStartedAtRef.current = Date.now();
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          recordingChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        const elapsed = Math.max(1, Math.round((Date.now() - recordingStartedAtRef.current) / 1000));
        const rawMime = (recorder.mimeType || chosenMime || 'audio/webm').split(';')[0].trim().toLowerCase();
        const chunks = recordingChunksRef.current;
        recordingChunksRef.current = [];
        stopRecordingResources();

        if (chunks.length === 0) return;
        const blob = new Blob(chunks, { type: rawMime });
        if (blob.size === 0) return;
        if (blob.size > MAX_ATTACHMENT_BYTES) {
          onToast(
            isAr ? 'التسجيل الصوتي أكبر من الحد المسموح (10MB).' : 'Recording exceeds 10MB limit.',
            'err'
          );
          return;
        }
        try {
          const dataUrl = await readBlobAsDataUrl(blob);
          const ext = rawMime.includes('mp4') ? 'm4a' : rawMime.includes('ogg') ? 'ogg' : 'webm';
          setPendingAttachments((prev) =>
            [
              ...prev,
              {
                id: makeMessageId('aud'),
                type: 'audio' as const,
                mimeType: rawMime,
                dataBase64: extractBase64Payload(dataUrl),
                fileName: `voice-note.${ext}`,
                durationSeconds: elapsed,
              },
            ].slice(0, MAX_ATTACHMENTS)
          );
        } catch {
          onToast(isAr ? 'تعذرت معالجة التسجيل الصوتي.' : 'Could not process voice recording.', 'err');
        }
      };

      recorder.start();
      setIsRecording(true);
      setRecordingSeconds(0);
      recordingTimerRef.current = window.setInterval(() => {
        setRecordingSeconds(Math.floor((Date.now() - recordingStartedAtRef.current) / 1000));
      }, 1000);
    } catch {
      stopRecordingResources();
      onToast(
        isAr ? 'تعذر الوصول للميكروفون. تحقق من صلاحيات المتصفح.' : 'Microphone access denied or unavailable.',
        'err'
      );
    }
  }

  function removePendingAttachment(id: string) {
    setPendingAttachments((prev) => prev.filter((item) => item.id !== id));
  }

  async function sendText(
    rawText: string,
    options?: {
      appendUserBubble?: boolean;
      baseMessages?: SandboxChatMessage[];
      attachments?: PendingAttachment[];
    }
  ) {
    const text = rawText.trim();
    const activeAttachments = options?.attachments ?? (options?.appendUserBubble === false ? [] : pendingAttachments);
    if ((!text && activeAttachments.length === 0) || sending) return;

    const appendUserBubble = options?.appendUserBubble !== false;
    const sourceMessages = options?.baseMessages ?? messages;
    const targetTenantId = tenantId;
    const targetAgentId = agent.id;
    const targetKey = getStorageKey(targetTenantId, targetAgentId);

    const historyPayload = sourceMessages
      .filter((m): m is SandboxChatMessage & { role: 'user' | 'assistant' } => m.role === 'user' || m.role === 'assistant')
      .slice(-MAX_HISTORY_TURNS)
      .map((m) => ({
        role: m.role,
        content: m.transcript
          ? [m.content, `[Voice note transcript]: ${m.transcript}`].filter(Boolean).join('\n')
          : m.content,
      }));

    const userMsgId = makeMessageId('usr');
    const attachmentMeta: SandboxAttachmentMeta[] = activeAttachments.map((att) => ({
      type: att.type,
      mimeType: att.mimeType,
      fileName: att.fileName,
      durationSeconds: att.durationSeconds,
    }));
    const imagePreviews = activeAttachments
      .filter((att) => att.type === 'image' && Boolean(att.previewUrl))
      .map((att) => att.previewUrl!);

    const nextMessages = appendUserBubble
      ? [
          ...sourceMessages,
          {
            id: userMsgId,
            role: 'user' as const,
            content: text,
            createdAt: new Date().toISOString(),
            attachments: attachmentMeta.length > 0 ? attachmentMeta : undefined,
          },
        ]
      : sourceMessages;

    setMessages(nextMessages);
    if (appendUserBubble) {
      setDraft('');
      setPendingAttachments([]);
      if (imagePreviews.length > 0) {
        setSessionImagePreviews((prev) => ({ ...prev, [userMsgId]: imagePreviews }));
      }
    }
    setSending(true);

    try {
      const attachmentPayload = activeAttachments.map((att) => ({
        type: att.type,
        mimeType: att.mimeType,
        dataBase64: att.dataBase64,
        fileName: att.fileName,
        durationSeconds: att.durationSeconds,
      }));
      const res = await api.testAgent(
        targetTenantId,
        targetAgentId,
        text,
        historyPayload,
        attachmentPayload.length > 0 ? attachmentPayload : undefined
      );

      const voiceTranscript = extractVoiceTranscript(res.incomingMessage);
      const patchedNextMessages =
        appendUserBubble && voiceTranscript
          ? nextMessages.map((m) => (m.id === userMsgId ? { ...m, transcript: voiceTranscript } : m))
          : nextMessages;

      const replyMessage: SandboxChatMessage = {
        id: makeMessageId('ai'),
        role: 'assistant',
        content: res.reply,
        createdAt: new Date().toISOString(),
        model: res.model,
        providerName: res.providerName,
        latencyMs: res.latencyMs,
        matchedSources: res.matchedSources,
        actionsExecuted: res.actionsExecuted,
        shouldHandoff: res.shouldHandoff,
      };

      const updated = [...patchedNextMessages, replyMessage];
      if (loadedKeyRef.current === targetKey) {
        setMessages(updated);
      } else {
        const stored = readStoredChat(targetTenantId, targetAgentId);
        const patchedStored = voiceTranscript
          ? stored.messages.map((m) => (m.id === userMsgId ? { ...m, transcript: voiceTranscript } : m))
          : stored.messages;
        writeStoredChat(targetTenantId, targetAgentId, {
          messages: [...patchedStored, replyMessage],
          draft: stored.draft,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI test failed.';
      const errMessage: SandboxChatMessage = {
        id: makeMessageId('err'),
        role: 'error',
        content: msg,
        createdAt: new Date().toISOString(),
        failedText: text || undefined,
      };
      if (loadedKeyRef.current === targetKey) {
        setMessages([...nextMessages, errMessage]);
      } else {
        const stored = readStoredChat(targetTenantId, targetAgentId);
        writeStoredChat(targetTenantId, targetAgentId, {
          messages: [...stored.messages, errMessage],
          draft: stored.draft,
        });
      }
      onToast(msg, 'err');
    } finally {
      if (loadedKeyRef.current === targetKey) {
        setSending(false);
        textareaRef.current?.focus();
      }
    }
  }

  function handleRetry(errMsg: SandboxChatMessage) {
    if (!errMsg.failedText || sending) return;
    const withoutErr = messages.filter((m) => m.id !== errMsg.id);
    // Avoid duplicating the user bubble that immediately preceded this error.
    const last = withoutErr[withoutErr.length - 1];
    const alreadyHasUserBubble = last?.role === 'user' && last.content.trim() === errMsg.failedText.trim();
    void sendText(errMsg.failedText, {
      appendUserBubble: !alreadyHasUserBubble,
      baseMessages: alreadyHasUserBubble ? withoutErr.slice(0, -1) : withoutErr,
    });
  }

  function handleReset() {
    if (sending) return;
    if (isRecording) {
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          // Ignore stop errors on reset.
        }
      }
      stopRecordingResources();
    }
    setMessages([]);
    setDraft('');
    setPendingAttachments([]);
    setSessionImagePreviews({});
    clearStoredChat(tenantId, agent.id);
    textareaRef.current?.focus();
  }

  function handleComposerKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendText(draft);
    }
  }

  const starterPrompts = isAr ? STARTER_PROMPTS_AR : STARTER_PROMPTS_EN;
  const chatMessageCount = messages.filter((m) => m.role === 'user' || m.role === 'assistant').length;
  const headerSubtitle = providerName
    ? `${providerName} · ${modelName || agent.model || '—'}`
    : isAr
      ? 'لا يوجد مزود AI متصل بعد'
      : 'No AI provider connected';

  return (
    <aside
      className="rounded-xl border flex flex-col overflow-hidden h-[580px] xl:sticky xl:top-4 xl:h-[calc(100vh-140px)]"
      style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      aria-label={isAr ? 'محادثة اختبار الوكيل الذكي' : 'AI Agent Test Chat'}
    >
      {/* Header */}
      <div
        className="px-3.5 py-3 border-b flex items-start justify-between gap-2 shrink-0"
        style={{ borderColor: 'var(--ar-border-subtle)' }}
      >
        <div className="min-w-0 space-y-0.5">
          <div className="flex items-center gap-1.5">
            <Bot className="w-4 h-4 shrink-0" style={{ color: 'var(--ar-primary)' }} />
            <h4 className="text-xs font-semibold truncate" style={{ color: 'var(--ar-text)' }}>
              {isAr ? `محادثة اختبار: ${agent.name}` : `Test Chat: ${agent.name}`}
            </h4>
          </div>
          <div className="text-[11px] font-mono truncate tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
            {headerSubtitle}
            {chatMessageCount > 0 ? ` · ${chatMessageCount}` : ''}
          </div>
        </div>
        <button
          type="button"
          disabled={sending || (messages.length === 0 && !draft)}
          onClick={handleReset}
          className="px-2.5 py-1.5 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-45 transition-colors"
          style={{
            borderColor: 'var(--ar-border)',
            backgroundColor: 'var(--ar-bg)',
            color: 'var(--ar-text-secondary)',
          }}
          title={isAr ? 'مسح المحادثة والبدء من جديد' : 'Clear conversation and start fresh'}
        >
          <RotateCcw className="w-3 h-3" />
          <span>{isAr ? 'إعادة تعيين' : 'Reset'}</span>
        </button>
      </div>

      {/* Scrollable conversation thread */}
      <div
        className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3"
        style={{ backgroundColor: 'var(--ar-bg)' }}
      >
        {messages.length === 0 && !sending ? (
          <div className="h-full flex flex-col items-center justify-center text-center px-3 gap-4">
            <div className="space-y-1">
              <p className="text-xs font-medium" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'ابدأ محادثة متواصلة مع الوكيل' : 'Start a continuous chat with this agent'}
              </p>
              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr
                  ? 'المحادثة تظل محفوظة عند التنقل بين التبويبات أو الصفحات حتى تضغط إعادة تعيين.'
                  : 'This chat stays saved across tab and page switches until you click Reset.'}
              </p>
            </div>
            <div className="w-full space-y-1.5">
              {starterPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => void sendText(prompt)}
                  className="w-full text-start px-3 py-2 rounded-lg border text-[11px] leading-snug cursor-pointer transition-colors"
                  style={{
                    backgroundColor: 'var(--ar-surface)',
                    borderColor: 'var(--ar-border)',
                    color: 'var(--ar-text-secondary)',
                  }}
                  dir={isArabicText(prompt) ? 'rtl' : 'ltr'}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {messages.map((msg) => {
              const rtl = isArabicText(msg.content);
              if (msg.role === 'user') {
                const previews = sessionImagePreviews[msg.id] || [];
                const hasAttachments = Boolean(msg.attachments && msg.attachments.length > 0);
                return (
                  <div key={msg.id} className="flex flex-col items-end gap-1">
                    <div
                      className="max-w-[88%] rounded-xl rounded-ee-sm px-3 py-2 text-xs whitespace-pre-wrap leading-relaxed space-y-1.5"
                      dir={rtl ? 'rtl' : 'ltr'}
                      style={{
                        backgroundColor: 'var(--ar-primary)',
                        color: 'var(--ar-primary-foreground)',
                      }}
                    >
                      {previews.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {previews.map((url, idx) => (
                            <img
                              key={idx}
                              src={url}
                              alt=""
                              className="max-h-36 rounded-lg object-cover border border-white/20"
                            />
                          ))}
                        </div>
                      )}
                      {hasAttachments && (
                        <div className="flex flex-wrap gap-1">
                          {msg.attachments!.map((att, idx) => (
                            <span
                              key={idx}
                              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] bg-black/15"
                            >
                              {att.type === 'image' ? (
                                <ImageIcon className="w-3 h-3 shrink-0" />
                              ) : (
                                <Volume2 className="w-3 h-3 shrink-0" />
                              )}
                              <span className="truncate max-w-[140px]">
                                {att.fileName || (att.type === 'image' ? (isAr ? 'صورة' : 'Image') : isAr ? 'فويس نوت' : 'Voice note')}
                              </span>
                              {att.durationSeconds != null && (
                                <span className="tabular-nums opacity-85">{formatElapsed(att.durationSeconds)}</span>
                              )}
                            </span>
                          ))}
                        </div>
                      )}
                      {msg.content && <div>{msg.content}</div>}
                    </div>
                    {msg.transcript && (
                      <div
                        className="max-w-[88%] px-1 text-[10px] italic leading-snug"
                        dir={isArabicText(msg.transcript) ? 'rtl' : 'ltr'}
                        style={{ color: 'var(--ar-text-muted)' }}
                      >
                        {isAr ? `تفريغ الصوت: ${msg.transcript}` : `Transcript: ${msg.transcript}`}
                      </div>
                    )}
                    <span className="text-[10px] tabular-nums px-1" style={{ color: 'var(--ar-text-muted)' }}>
                      {formatTimeShort(msg.createdAt, isAr)}
                    </span>
                  </div>
                );
              }

              if (msg.role === 'error') {
                return (
                  <div key={msg.id} className="flex flex-col items-start gap-1">
                    <div
                      className="max-w-[92%] rounded-xl border px-3 py-2 text-xs space-y-1.5"
                      style={{
                        backgroundColor: 'var(--ar-surface)',
                        borderColor: 'var(--ar-danger)',
                        color: 'var(--ar-danger)',
                      }}
                    >
                      <div className="flex items-start gap-1.5 leading-relaxed">
                        <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span className="break-words">{msg.content}</span>
                      </div>
                      {msg.failedText && (
                        <button
                          type="button"
                          disabled={sending}
                          onClick={() => handleRetry(msg)}
                          className="text-[11px] font-medium underline cursor-pointer disabled:opacity-50"
                          style={{ color: 'var(--ar-text)' }}
                        >
                          {isAr ? 'إعادة المحاولة' : 'Retry'}
                        </button>
                      )}
                    </div>
                    <span className="text-[10px] tabular-nums px-1" style={{ color: 'var(--ar-text-muted)' }}>
                      {formatTimeShort(msg.createdAt, isAr)}
                    </span>
                  </div>
                );
              }

              const metaParts: string[] = [];
              if (msg.providerName || msg.model) {
                metaParts.push([msg.providerName, msg.model].filter(Boolean).join(' · '));
              }
              if (msg.latencyMs != null) {
                metaParts.push(`${msg.latencyMs}ms`);
              }
              metaParts.push(
                `KB: ${msg.matchedSources && msg.matchedSources.length > 0 ? msg.matchedSources.join(', ') : 'none'}`
              );
              if (msg.actionsExecuted && msg.actionsExecuted.length > 0) {
                metaParts.push(`Actions: ${msg.actionsExecuted.map((a) => `${a.actionId}(${a.status})`).join(', ')}`);
              }

              return (
                <div key={msg.id} className="flex flex-col items-start gap-1">
                  <div
                    className="max-w-[92%] rounded-xl rounded-es-sm border px-3 py-2 text-xs whitespace-pre-wrap leading-relaxed"
                    dir={rtl ? 'rtl' : 'ltr'}
                    style={{
                      backgroundColor: 'var(--ar-surface)',
                      borderColor: 'var(--ar-border)',
                      color: 'var(--ar-text)',
                    }}
                  >
                    {msg.content}
                  </div>
                  <div
                    className="max-w-[94%] px-1 text-[10px] font-mono leading-snug tabular-nums"
                    style={{ color: 'var(--ar-text-muted)' }}
                  >
                    <span>{formatTimeShort(msg.createdAt, isAr)}</span>
                    {metaParts.map((part, idx) => (
                      <span key={idx}>{` · ${part}`}</span>
                    ))}
                    {msg.shouldHandoff && (
                      <span style={{ color: 'var(--ar-danger)' }}>
                        {isAr ? ' · تحويل لموظف' : ' · handoff'}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}

            {sending && (
              <div className="flex flex-col items-start gap-1">
                <div
                  className="rounded-xl rounded-es-sm border px-3 py-2.5 text-xs inline-flex items-center gap-2"
                  style={{
                    backgroundColor: 'var(--ar-surface)',
                    borderColor: 'var(--ar-border)',
                    color: 'var(--ar-text-secondary)',
                  }}
                >
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>{isAr ? 'بانتظار ردّ المزود...' : 'Waiting for provider reply...'}</span>
                  <span className="font-mono text-[10px] tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                    {formatElapsed(elapsedSeconds)}
                  </span>
                </div>
              </div>
            )}
            <div ref={messagesEndRef} />
          </>
        )}
      </div>

      {/* Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendText(draft);
        }}
        className="border-t p-2.5 shrink-0 space-y-1.5"
        style={{ borderColor: 'var(--ar-border-subtle)', backgroundColor: 'var(--ar-surface)' }}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,audio/*"
          multiple
          className="hidden"
          onChange={handleFileSelect}
        />

        {pendingAttachments.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-0.5">
            {pendingAttachments.map((att) => (
              <div
                key={att.id}
                className="flex items-center gap-1.5 rounded-lg border pl-1 pr-1.5 py-1 text-[10px] max-w-full"
                style={{
                  backgroundColor: 'var(--ar-bg)',
                  borderColor: 'var(--ar-border)',
                  color: 'var(--ar-text-secondary)',
                }}
              >
                {att.type === 'image' && att.previewUrl ? (
                  <img src={att.previewUrl} alt="" className="w-7 h-7 rounded object-cover shrink-0" />
                ) : att.type === 'image' ? (
                  <ImageIcon className="w-3.5 h-3.5 shrink-0 ml-1" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5 shrink-0 ml-1" style={{ color: 'var(--ar-primary)' }} />
                )}
                <span className="truncate max-w-[120px]">
                  {att.fileName || (att.type === 'image' ? (isAr ? 'صورة' : 'Image') : isAr ? 'فويس نوت' : 'Voice note')}
                </span>
                {att.durationSeconds != null && (
                  <span className="tabular-nums font-mono" style={{ color: 'var(--ar-text-muted)' }}>
                    {formatElapsed(att.durationSeconds)}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => removePendingAttachment(att.id)}
                  className="p-0.5 rounded hover:opacity-75 cursor-pointer"
                  aria-label={isAr ? 'إزالة المرفق' : 'Remove attachment'}
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}

        {isRecording && (
          <div
            className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-[11px]"
            style={{
              backgroundColor: 'var(--ar-bg)',
              borderColor: 'var(--ar-danger)',
              color: 'var(--ar-danger)',
            }}
          >
            <span className="inline-flex items-center gap-1.5 font-medium">
              <span className="w-2 h-2 rounded-full animate-pulse" style={{ backgroundColor: 'var(--ar-danger)' }} />
              {isAr ? 'جارٍ تسجيل فويس نوت...' : 'Recording voice note...'}
            </span>
            <span className="font-mono tabular-nums">{formatElapsed(recordingSeconds)}</span>
          </div>
        )}

        <div className="flex items-end gap-1.5">
          <div className="flex flex-col gap-1 shrink-0">
            <button
              type="button"
              disabled={sending || isRecording || pendingAttachments.length >= MAX_ATTACHMENTS}
              onClick={() => fileInputRef.current?.click()}
              className="w-8 h-[27px] rounded-lg border inline-flex items-center justify-center cursor-pointer disabled:opacity-45"
              style={{
                backgroundColor: 'var(--ar-bg)',
                borderColor: 'var(--ar-border)',
                color: 'var(--ar-text-secondary)',
              }}
              title={isAr ? 'إرفاق صورة أو ملف صوتي' : 'Attach image or audio'}
              aria-label={isAr ? 'إرفاق صورة أو ملف صوتي' : 'Attach image or audio'}
            >
              <Paperclip className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={sending || (!isRecording && pendingAttachments.length >= MAX_ATTACHMENTS)}
              onClick={() => void toggleVoiceRecording()}
              className="w-8 h-[27px] rounded-lg border inline-flex items-center justify-center cursor-pointer disabled:opacity-45"
              style={{
                backgroundColor: isRecording ? 'var(--ar-danger)' : 'var(--ar-bg)',
                borderColor: isRecording ? 'var(--ar-danger)' : 'var(--ar-border)',
                color: isRecording ? '#ffffff' : 'var(--ar-text-secondary)',
              }}
              title={isRecording ? (isAr ? 'إيقاف التسجيل' : 'Stop recording') : isAr ? 'تسجيل فويس نوت' : 'Record voice note'}
              aria-label={isRecording ? (isAr ? 'إيقاف التسجيل' : 'Stop recording') : isAr ? 'تسجيل فويس نوت' : 'Record voice note'}
            >
              {isRecording ? <Square className="w-3 h-3 fill-current" /> : <Mic className="w-3.5 h-3.5" />}
            </button>
          </div>
          <textarea
            ref={textareaRef}
            rows={2}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleComposerKeyDown}
            dir="auto"
            placeholder={
              isAr
                ? 'اكتب رسالة أو أرفق صورة / فويس نوت...'
                : 'Type a message or attach an image / voice note...'
            }
            className="flex-1 resize-none px-3 py-2 rounded-lg border text-xs leading-relaxed focus:outline-none"
            style={{
              backgroundColor: 'var(--ar-bg)',
              borderColor: 'var(--ar-border)',
              color: 'var(--ar-text)',
            }}
          />
          <button
            type="submit"
            disabled={sending || isRecording || (!draft.trim() && pendingAttachments.length === 0)}
            className="h-[58px] px-3 rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1 shrink-0 cursor-pointer disabled:opacity-45"
            style={{
              backgroundColor: 'var(--ar-primary)',
              color: 'var(--ar-primary-foreground)',
            }}
            aria-label={isAr ? 'إرسال' : 'Send'}
          >
            {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
          </button>
        </div>
        <div className="flex items-center justify-between gap-2 text-[10px] px-0.5" style={{ color: 'var(--ar-text-muted)' }}>
          <span>{isAr ? 'يدعم الصور والفويس نوت · بدون تايم أوت' : 'Supports images & voice notes · no timeout'}</span>
          <span className="tabular-nums">{isAr ? 'محفوظ محلياً' : 'Saved locally'}</span>
        </div>
      </form>
    </aside>
  );
}
