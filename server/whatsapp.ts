import fs from 'fs';
import path from 'path';
import QRCode from 'qrcode';
import pino from 'pino';
import makeWASocket, {
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  normalizeMessageContent,
  type AuthenticationState,
  type BaileysEventMap,
  type WAMessage,
  type WAMessageUpdate,
  type WASocket,
} from '@whiskeysockets/baileys';
import { addAuditLog, getStore, isUsingPostgres, saveStore } from './store.ts';
import {
  extractRealPhoneFromJid,
  isGroupJid,
  isLidJid,
  isPhoneJid,
  sanitizeAutoContactName,
} from './contactIdentity.ts';
import {
  inspectEncryptedAuthDir,
  migratePlaintextAuthDirectory,
  resolveEncryptionKey,
  useEncryptedMultiFileAuthState,
  type CredentialDirectoryInspection,
} from './credentialCrypto.ts';
import {
  clearPostgresAuthState,
  getPostgresAuthSummary,
  inspectPostgresAuthState,
  useEncryptedPostgresAuthState,
} from './postgresWhatsAppAuth.ts';
import type {
  AppStoreData,
  MediaProcessingState,
  MessageMedia,
  MessageType,
  WhatsAppConnectionState,
  WhatsAppDisconnectCategory,
  WhatsAppHistorySyncSummary,
  WhatsAppSession,
} from '../src/types.ts';
import { isValidOggOpusBuffer, processAudioForVoiceNote } from './audioProcessor.ts';
import {
  getTenantHealthSnapshot,
  mapLegacyStatusToCanonical,
  markOutgoingStage,
  PROCESS_INSTANCE_ID,
  publishOwnershipHeartbeat,
  recordDbError,
  recordDuplicateSocketDetection,
  recordIncomingLatency,
  recordMediaFailure,
  recordStateTransition,
  setMediaBacklog,
} from './whatsappHealth.ts';

export interface LiveIncomingHistoryMediaMeta {
  mimeType: string;
  fileName?: string;
  sizeBytes?: number;
  durationSeconds?: number;
  isVoiceNote?: boolean;
  isAnimated?: boolean;
  waveform?: number[];
  width?: number;
  height?: number;
  caption?: string;
  buffer?: Buffer;
  status: 'available' | 'expired' | 'failed';
  processingState?: MediaProcessingState;
  retryCount?: number;
  errorReason?: string;
}

export interface LiveIncomingHistoryMessage {
  externalMessageId?: string;
  senderName: string;
  senderPushName?: string;
  senderPhone?: string;
  senderJid?: string;
  senderType: 'contact' | 'agent';
  messageType?: MessageType;
  content: string;
  replyToMessageId?: string;
  quotedMessageContent?: string;
  quotedSenderJid?: string;
  quotedFromMe?: boolean;
  mentionedJids?: string[];
  media?: LiveIncomingHistoryMediaMeta;
  createdAt?: string;
}

export interface LiveIncomingHistoryChat {
  externalChatId: string;
  type: 'private' | 'group';
  subject: string;
  waName?: string;
  pushName?: string;
  verifiedName?: string;
  phone?: string;
  isLidOnly?: boolean;
  participantCount?: number;
  unreadCount?: number;
  allowEmptyChat?: boolean;
  lastMessageAt?: string;
  preview?: string;
  messages: LiveIncomingHistoryMessage[];
}

export type IngestCallback = (
  tenantId: string,
  session: WhatsAppSession,
  chats: LiveIncomingHistoryChat[],
  source: NonNullable<WhatsAppHistorySyncSummary['source']>
) => Promise<WhatsAppHistorySyncSummary> | WhatsAppHistorySyncSummary;

export type AuthStateStatus = 'missing' | 'invalid' | 'unpaired' | 'authenticated' | 'encryption_key_missing';

export type MessageUpdateCallback = (tenantId: string, updates: WAMessageUpdate[]) => void;

export type SessionOpenCallback = (tenantId: string) => void;

export type IncomingMediaReadyCallback = (
  tenantId: string,
  externalMessageId: string,
  media: LiveIncomingHistoryMediaMeta
) => Promise<void> | void;

export interface StartLiveSessionOptions {
  resetAuth?: boolean;
  explicitReset?: boolean;
  rejectIfLocked?: boolean;
  reason?: 'connect' | 'reconnect' | 'pairing_code' | 'boot_recovery' | 'auto_reconnect';
}

export type TransportOutcome = 'sent' | 'pre_send_failed' | 'definitive_failed' | 'uncertain';

export interface SendLiveMessageResult {
  sent: boolean;
  status: 'sent' | 'failed';
  messageId?: string;
  outcome?: TransportOutcome;
  retryable?: boolean;
  errorCode?: 'NOT_CONNECTED' | 'NO_CHAT_ID' | 'SEND_FAILED' | 'UNCERTAIN_OUTCOME';
  error?: string;
}

export interface BootRecoveryEntry {
  tenantId: string;
  authStatus: AuthStateStatus;
  action: 'recovered' | 'reconciled_disconnected' | 'reconciled_auth_failed' | 'already_connected';
  status: WhatsAppSession['status'];
}

export type OutgoingMediaSocketPayload =
  | { text: string }
  | { image: Buffer; caption?: string; mimetype?: string }
  | { video: Buffer; caption?: string; mimetype?: string }
  | { audio: Buffer; mimetype?: string; ptt?: boolean; seconds?: number; waveform?: Uint8Array }
  | { sticker: Buffer; isAnimated?: boolean; mimetype?: string }
  | { document: Buffer; fileName?: string; caption?: string; mimetype?: string }
  | {
      location: {
        degreesLatitude: number;
        degreesLongitude: number;
        name?: string;
        address?: string;
      };
    }
  | {
      contacts: {
        displayName: string;
        contacts: Array<{ vcard: string }>;
      };
    }
  | {
      react: {
        text: string;
        key: { remoteJid: string; id: string; fromMe?: boolean; participant?: string };
      };
    };

export type SocketLike = {
  user?: { id?: string; name?: string } | null;
  ev: {
    on: <T extends keyof BaileysEventMap>(event: T, listener: (arg: BaileysEventMap[T]) => void) => void;
    removeAllListeners: (event?: keyof BaileysEventMap) => void;
  };
  end: (error?: Error) => void;
  logout?: () => Promise<void>;
  sendMessage: (
    jid: string,
    content: OutgoingMediaSocketPayload,
    options?: { quoted?: Record<string, unknown> }
  ) => Promise<{ key?: { id?: string | null } } | undefined>;
  requestPairingCode: (phoneNumber: string) => Promise<string>;
  profilePictureUrl?: (jid: string, type?: 'preview' | 'image') => Promise<string | undefined>;
  groupFetchAllParticipating: () => Promise<
    Record<string, { subject?: string; participants?: unknown[]; desc?: string; creation?: number }>
  >;
};

export interface WhatsAppManagerDeps {
  authBaseDir?: string;
  getStore?: () => AppStoreData;
  saveStore?: () => void;
  addAuditLog?: (tenantId: string, userName: string, action: string, entityType: string, entityId: string) => unknown;
  useAuthState?: (dir: string) => Promise<{ state: AuthenticationState; saveCreds: () => Promise<void> }>;
  encryptionKey?: string | Buffer | null;
  fetchVersion?: () => Promise<{ version: [number, number, number] }>;
  createSocket?: (config: {
    version?: [number, number, number];
    auth: AuthenticationState;
    logger: unknown;
    browser: [string, string, string];
    syncFullHistory: boolean;
    shouldSyncHistoryMessage?: (msg: unknown) => boolean;
    markOnlineOnConnect: boolean;
    printQRInTerminal: boolean;
    getMessage: () => Promise<undefined>;
  }) => SocketLike;
  qrToDataUrl?: (qr: string) => Promise<string>;
  maxReconnectAttempts?: number;
  maxRestartRequiredAttempts?: number;
  reconnectBaseDelayMs?: number;
  reconnectMaxDelayMs?: number;
  restartRequiredDelayMs?: number;
  initLockTimeoutMs?: number;
  httpSettleWaitMs?: number;
  downloadMedia?: typeof downloadMediaMessage;
  mediaRetryDelayMs?: number;
}

const DEFAULT_AUTH_BASE_DIR = path.resolve(process.cwd(), 'server', 'data', 'wa_auth');

interface ExtractedWaMessage {
  messageType: MessageType;
  text: string;
  hasDownloadableMedia: boolean;
  mediaMeta?: Omit<LiveIncomingHistoryMediaMeta, 'buffer' | 'status' | 'errorReason'>;
}

function toNumberLen(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (val && typeof val === 'object' && 'low' in val && typeof (val as { low: number }).low === 'number') {
    return (val as { low: number }).low;
  }
  if (typeof val === 'string' && /^\d+$/.test(val)) return Number(val);
  return undefined;
}

function unwrapMessageContent(raw?: WAMessage['message'] | null): WAMessage['message'] | undefined {
  let cur = raw ?? undefined;
  for (let i = 0; i < 6 && cur; i++) {
    const normalized = normalizeMessageContent(cur) || cur;
    if (normalized.deviceSentMessage?.message) {
      cur = normalized.deviceSentMessage.message;
      continue;
    }
    const curAny = normalized as unknown as {
      botInvokeMessage?: { message?: WAMessage['message'] };
      protocolMessage?: { editedMessage?: WAMessage['message'] };
    };
    if (curAny.botInvokeMessage?.message) {
      cur = curAny.botInvokeMessage.message;
      continue;
    }
    if (curAny.protocolMessage?.editedMessage) {
      cur = curAny.protocolMessage.editedMessage;
      continue;
    }
    return normalized;
  }
  return cur;
}

function extractMessageDetails(msg: WAMessage): ExtractedWaMessage | null {
  const m = unwrapMessageContent(msg.message);
  if (!m) return null;
  if (m.conversation) return { messageType: 'text', text: m.conversation, hasDownloadableMedia: false };
  if (m.extendedTextMessage?.text) {
    return { messageType: 'text', text: m.extendedTextMessage.text, hasDownloadableMedia: false };
  }
  if (m.imageMessage) {
    const caption = m.imageMessage.caption?.trim() || '';
    return {
      messageType: 'image',
      text: caption,
      hasDownloadableMedia: true,
      mediaMeta: {
        mimeType: m.imageMessage.mimetype || 'image/jpeg',
        sizeBytes: toNumberLen(m.imageMessage.fileLength),
        width: m.imageMessage.width || undefined,
        height: m.imageMessage.height || undefined,
        caption: caption || undefined,
      },
    };
  }
  const vidMsg = m.videoMessage || m.ptvMessage;
  if (vidMsg) {
    const caption = vidMsg.caption?.trim() || '';
    return {
      messageType: 'video',
      text: caption,
      hasDownloadableMedia: true,
      mediaMeta: {
        mimeType: vidMsg.mimetype || 'video/mp4',
        sizeBytes: toNumberLen(vidMsg.fileLength),
        durationSeconds: vidMsg.seconds || undefined,
        width: vidMsg.width || undefined,
        height: vidMsg.height || undefined,
        caption: caption || undefined,
      },
    };
  }
  if (m.audioMessage) {
    const isVoice = Boolean(m.audioMessage.ptt);
    const rawWaveform = m.audioMessage.waveform;
    const waveform =
      rawWaveform && (Buffer.isBuffer(rawWaveform) || rawWaveform instanceof Uint8Array) && rawWaveform.length > 0
        ? Array.from(rawWaveform).slice(0, 64).map((n) => Math.max(0, Math.min(100, Number(n) || 0)))
        : undefined;
    return {
      messageType: isVoice ? 'voice' : 'audio',
      text: '',
      hasDownloadableMedia: true,
      mediaMeta: {
        mimeType: m.audioMessage.mimetype || 'audio/ogg; codecs=opus',
        sizeBytes: toNumberLen(m.audioMessage.fileLength),
        durationSeconds: m.audioMessage.seconds || undefined,
        isVoiceNote: isVoice,
        waveform,
      },
    };
  }
  if (m.documentMessage) {
    const caption = m.documentMessage.caption?.trim() || '';
    const fileName = m.documentMessage.fileName || m.documentMessage.title || 'document';
    return {
      messageType: 'document',
      text: caption || fileName,
      hasDownloadableMedia: true,
      mediaMeta: {
        mimeType: m.documentMessage.mimetype || 'application/octet-stream',
        fileName,
        sizeBytes: toNumberLen(m.documentMessage.fileLength),
        caption: caption || undefined,
      },
    };
  }
  if (m.stickerMessage) {
    return {
      messageType: 'sticker',
      text: '',
      hasDownloadableMedia: true,
      mediaMeta: {
        mimeType: m.stickerMessage.mimetype || 'image/webp',
        fileName: `sticker-${Date.now()}.webp`,
        sizeBytes: toNumberLen(m.stickerMessage.fileLength),
        width: m.stickerMessage.width || undefined,
        height: m.stickerMessage.height || undefined,
        isAnimated: Boolean(m.stickerMessage.isAnimated),
      },
    };
  }
  if (m.contactMessage?.displayName) {
    return {
      messageType: 'contact',
      text: `[Contact: ${m.contactMessage.displayName}]`,
      hasDownloadableMedia: false,
    };
  }
  if (m.locationMessage) {
    return {
      messageType: 'location',
      text: m.locationMessage.name || '[Location]',
      hasDownloadableMedia: false,
    };
  }
  if (m.buttonsResponseMessage?.selectedDisplayText) {
    return { messageType: 'text', text: m.buttonsResponseMessage.selectedDisplayText, hasDownloadableMedia: false };
  }
  if (m.listResponseMessage?.title) {
    return { messageType: 'text', text: m.listResponseMessage.title, hasDownloadableMedia: false };
  }
  if (m.templateButtonReplyMessage?.selectedDisplayText) {
    return { messageType: 'text', text: m.templateButtonReplyMessage.selectedDisplayText, hasDownloadableMedia: false };
  }
  if (m.buttonsMessage?.contentText) {
    return { messageType: 'text', text: m.buttonsMessage.contentText, hasDownloadableMedia: false };
  }
  if (m.listMessage?.description || m.listMessage?.title) {
    return { messageType: 'text', text: m.listMessage.description || m.listMessage.title || '', hasDownloadableMedia: false };
  }
  if (m.templateMessage?.hydratedTemplate?.hydratedContentText) {
    return { messageType: 'text', text: m.templateMessage.hydratedTemplate.hydratedContentText, hasDownloadableMedia: false };
  }
  if (m.interactiveMessage?.body?.text) {
    return { messageType: 'text', text: m.interactiveMessage.body.text, hasDownloadableMedia: false };
  }
  return null;
}

function jidToPhone(jid?: string | null, lidMappings?: Record<string, string>): string | undefined {
  return extractRealPhoneFromJid(jid, lidMappings);
}

function toIsoTimestamp(ts: unknown): string {
  if (typeof ts === 'number') {
    const ms = ts > 1_000_000_000_000 ? ts : ts * 1000;
    return new Date(ms).toISOString();
  }
  if (ts && typeof ts === 'object' && 'low' in ts && typeof (ts as { low: number }).low === 'number') {
    return new Date((ts as { low: number }).low * 1000).toISOString();
  }
  if (typeof ts === 'string' && /^\d+$/.test(ts)) {
    const num = Number(ts);
    const ms = num > 1_000_000_000_000 ? num : num * 1000;
    return new Date(ms).toISOString();
  }
  return new Date().toISOString();
}

function normalizeWaJid(jid?: string | null): string {
  if (!jid) return '';
  const trimmed = jid.trim();
  const lower = trimmed.toLowerCase();
  if (lower.endsWith('@hosted.lid')) {
    const user = trimmed.split('@')[0].split(':')[0];
    return `${user}@lid`;
  }
  if (lower.endsWith('@hosted')) {
    const user = trimmed.split('@')[0].split(':')[0];
    return `${user}@s.whatsapp.net`;
  }
  if (lower.endsWith('@g.us')) return trimmed;
  return jidNormalizedUser(trimmed);
}

function isSupportedChatJid(jid?: string | null): jid is string {
  if (!jid) return false;
  const lower = jid.toLowerCase();
  if (lower === 'status@broadcast') return false;
  if (lower.endsWith('@newsletter') || lower.endsWith('@broadcast')) return false;
  return (
    lower.endsWith('@s.whatsapp.net') ||
    lower.endsWith('@g.us') ||
    lower.endsWith('@lid') ||
    lower.endsWith('@hosted') ||
    lower.endsWith('@hosted.lid')
  );
}

export interface ClassifiedDisconnect {
  kind: 'logged_out' | 'restart_required' | 'auth_failure' | 'conflict' | 'bad_session' | 'transient';
  category: WhatsAppDisconnectCategory;
  retryable: boolean;
  requiresRelink: boolean;
  summary: string;
}

export function classifyDisconnectReason(
  statusCode: number | undefined,
  errMsg: string
): ClassifiedDisconnect {
  if (statusCode === DisconnectReason.loggedOut || /\blogged.?out\b/i.test(errMsg)) {
    return {
      kind: 'logged_out',
      category: /removed|unlink/i.test(errMsg) ? 'device_removed' : 'logged_out',
      retryable: false,
      requiresRelink: true,
      summary: 'Device logged out or unlinked from WhatsApp (401).',
    };
  }
  if (statusCode === DisconnectReason.restartRequired || statusCode === 515) {
    return {
      kind: 'restart_required',
      category: 'restart_required',
      retryable: true,
      requiresRelink: false,
      summary: 'WhatsApp requested a protocol restart (515).',
    };
  }
  if (statusCode === DisconnectReason.connectionReplaced || statusCode === 440) {
    return {
      kind: 'conflict',
      category: 'conflict',
      retryable: false,
      requiresRelink: false,
      summary: 'Connection replaced by another active session using the same credentials (440).',
    };
  }
  if (statusCode === DisconnectReason.badSession || statusCode === 500) {
    return {
      kind: 'bad_session',
      category: 'bad_session',
      retryable: false,
      requiresRelink: true,
      summary: 'Bad WhatsApp session state (500). Safe inspect or explicit re-link required.',
    };
  }
  if (
    statusCode === DisconnectReason.forbidden ||
    statusCode === DisconnectReason.multideviceMismatch ||
    statusCode === 403 ||
    statusCode === 411
  ) {
    return {
      kind: 'auth_failure',
      category: /removed|unlink/i.test(errMsg) ? 'device_removed' : 'auth_failure',
      retryable: false,
      requiresRelink: true,
      summary: `WhatsApp authentication failure (${statusCode ?? 'auth'}).`,
    };
  }
  if (statusCode === DisconnectReason.timedOut || statusCode === 408 || /etimedout|timed?\s*out/i.test(errMsg)) {
    return {
      kind: 'transient',
      category: 'connection_timeout',
      retryable: true,
      requiresRelink: false,
      summary: 'WhatsApp connection timed out (408).',
    };
  }
  if (statusCode === DisconnectReason.unavailableService || statusCode === 503 || /unavailable|503/i.test(errMsg)) {
    return {
      kind: 'transient',
      category: 'server_unavailable',
      retryable: true,
      requiresRelink: false,
      summary: 'WhatsApp servers temporarily unavailable (503).',
    };
  }
  if (statusCode === 400 || statusCode === 405 || statusCode === 406) {
    return {
      kind: 'auth_failure',
      category: 'permanent_error',
      retryable: false,
      requiresRelink: true,
      summary: `Permanent WhatsApp protocol error (${statusCode}).`,
    };
  }
  return {
    kind: 'transient',
    category: 'temporary_network',
    retryable: true,
    requiresRelink: false,
    summary: errMsg || 'Temporary network interruption.',
  };
}

function computeJitteredBackoffMs(baseMs: number, maxMs: number, attempt: number): number {
  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, attempt - 1)));
  // Equal jitter: [0.5 * exp, 1.0 * exp] avoids tight retry storms while keeping predictable tests
  const jitter = 0.5 + Math.random() * 0.5;
  return Math.max(50, Math.round(Math.min(maxMs, exp * jitter)));
}

export function createWhatsAppManager(deps: WhatsAppManagerDeps = {}) {
  const authBaseDir = path.resolve(deps.authBaseDir || DEFAULT_AUTH_BASE_DIR);
  const storeGetter = deps.getStore || getStore;
  const storeSaver = deps.saveStore || saveStore;
  const auditLogger = deps.addAuditLog || addAuditLog;
  const hasCustomAuthAdapter = Boolean(deps.useAuthState);
  const getResolvedEncryptionKey = (): Buffer | null => {
    try {
      return resolveEncryptionKey(deps.encryptionKey);
    } catch {
      return null;
    }
  };
  const shouldUsePgAuth = () => !hasCustomAuthAdapter && !deps.authBaseDir && isUsingPostgres();
  const useAuthStateFn =
    deps.useAuthState ||
    ((dir: string) => useEncryptedMultiFileAuthState(dir, deps.encryptionKey));
  const fetchVersionFn = deps.fetchVersion || fetchLatestBaileysVersion;
  const createSocketFn =
    deps.createSocket ||
    ((cfg) => makeWASocket(cfg as Parameters<typeof makeWASocket>[0]) as unknown as SocketLike);
  const qrToDataUrlFn =
    deps.qrToDataUrl ||
    ((qr: string) =>
      QRCode.toDataURL(qr, {
        width: 280,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: { dark: '#0f172a', light: '#ffffff' },
      }));

  const maxReconnectAttempts = deps.maxReconnectAttempts ?? 5;
  const maxRestartRequiredAttempts = deps.maxRestartRequiredAttempts ?? 3;
  const reconnectBaseDelayMs = deps.reconnectBaseDelayMs ?? 1000;
  const reconnectMaxDelayMs = deps.reconnectMaxDelayMs ?? 30_000;
  const restartRequiredDelayMs = deps.restartRequiredDelayMs ?? 400;
  const initLockTimeoutMs = deps.initLockTimeoutMs ?? 15_000;
  const httpSettleWaitMs = deps.httpSettleWaitMs ?? 3500;
  const downloadMediaFn = deps.downloadMedia || downloadMediaMessage;
  const defaultMediaRetryDelayMs = deps.mediaRetryDelayMs ?? 600;

  const activeSockets = new Map<string, SocketLike>();
  const socketEpochs = new Map<string, number>();
  const manualDisconnects = new Set<string>();
  const connectingTenants = new Set<string>();
  const inFlightInits = new Map<
    string,
    { resetAuth: boolean; promise: Promise<WhatsAppSession>; release: () => void }
  >();
  const inFlightDisconnects = new Map<string, Promise<WhatsAppSession | undefined>>();
  const pairingRequestsInFlight = new Set<string>();
  const reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const restartRequiredCounts = new Map<string, number>();
  const contactNameCache = new Map<string, Map<string, { waName?: string; pushName?: string; verifiedName?: string }>>();
  const retryableIncomingMedia = new Map<
    string,
    { tenantId: string; externalMessageId: string; msg: WAMessage; declaredBytes?: number; attempts: number }
  >();
  const backgroundMediaQueues = new Map<string, Array<() => Promise<void>>>();
  const backgroundMediaActive = new Map<string, number>();
  const MAX_BG_MEDIA_CONCURRENCY = 3;
  let ownershipTimer: ReturnType<typeof setInterval> | null = null;

  let mediaBufferResolver: ((tenantId: string, media: MessageMedia) => Promise<Buffer | null> | Buffer | null) | null =
    null;

  function registerMediaBufferResolver(
    fn: (tenantId: string, media: MessageMedia) => Promise<Buffer | null> | Buffer | null
  ) {
    mediaBufferResolver = fn;
  }

  let ingestHandler: IngestCallback | null = null;
  let messageUpdateHandler: MessageUpdateCallback | null = null;
  let sessionOpenHandler: SessionOpenCallback | null = null;
  let incomingMediaReadyHandler: IncomingMediaReadyCallback | null = null;

  function registerLiveIngestHandler(fn: IngestCallback) {
    ingestHandler = fn;
  }

  function registerMessageUpdateHandler(fn: MessageUpdateCallback) {
    messageUpdateHandler = fn;
  }

  function registerSessionOpenHandler(fn: SessionOpenCallback) {
    sessionOpenHandler = fn;
  }

  function registerIncomingMediaReadyHandler(fn: IncomingMediaReadyCallback) {
    incomingMediaReadyHandler = fn;
  }

  function applySessionState(
    tenantId: string,
    session: WhatsAppSession,
    legacyStatus: WhatsAppSession['status'],
    canonicalState?: WhatsAppConnectionState,
    extras?: {
      disconnectCode?: number;
      disconnectCategory?: WhatsAppDisconnectCategory;
      disconnectReason?: string;
      degradedReason?: string;
    }
  ) {
    const resolvedCanonical = canonicalState || mapLegacyStatusToCanonical(legacyStatus);
    session.status = legacyStatus;
    session.connectionState = resolvedCanonical;
    session.socketOwnedByInstance = PROCESS_INSTANCE_ID;
    if (extras?.disconnectCode !== undefined) session.lastDisconnectCode = extras.disconnectCode;
    if (extras?.disconnectCategory !== undefined) session.disconnectCategory = extras.disconnectCategory;
    if (extras?.disconnectReason !== undefined) session.lastDisconnectReason = extras.disconnectReason;
    if (extras?.degradedReason !== undefined) session.degradedReason = extras.degradedReason;
    recordStateTransition(tenantId, resolvedCanonical, legacyStatus, {
      reconnectAttempts: session.reconnectAttempts,
      socketEpoch: socketEpochs.get(tenantId) || 0,
      ...extras,
    });
  }

  function enqueueBackgroundMediaDownload(tenantId: string, task: () => Promise<void>) {
    let q = backgroundMediaQueues.get(tenantId);
    if (!q) {
      q = [];
      backgroundMediaQueues.set(tenantId, q);
    }
    q.push(task);
    setMediaBacklog(tenantId, q.length + (backgroundMediaActive.get(tenantId) || 0));
    pumpBackgroundMedia(tenantId);
  }

  function pumpBackgroundMedia(tenantId: string) {
    const q = backgroundMediaQueues.get(tenantId);
    if (!q) return;
    let active = backgroundMediaActive.get(tenantId) || 0;
    while (active < MAX_BG_MEDIA_CONCURRENCY && q.length > 0) {
      const next = q.shift()!;
      active += 1;
      backgroundMediaActive.set(tenantId, active);
      setMediaBacklog(tenantId, q.length + active);
      Promise.resolve()
        .then(() => next())
        .catch((err) => {
          recordMediaFailure(tenantId);
          console.warn(`[WhatsApp BG Media] ${tenantId}:`, err instanceof Error ? err.message : err);
        })
        .finally(() => {
          const curActive = Math.max(0, (backgroundMediaActive.get(tenantId) || 1) - 1);
          backgroundMediaActive.set(tenantId, curActive);
          const curQ = backgroundMediaQueues.get(tenantId);
          setMediaBacklog(tenantId, (curQ?.length || 0) + curActive);
          pumpBackgroundMedia(tenantId);
        });
    }
  }

  function startOwnershipHeartbeat() {
    if (ownershipTimer || !shouldUsePgAuth()) return;
    const tick = () => {
      const connected: string[] = [];
      for (const [tid, sock] of activeSockets.entries()) {
        if (sock?.user?.id) connected.push(tid);
      }
      void publishOwnershipHeartbeat(connected).catch(() => undefined);
    };
    tick();
    ownershipTimer = setInterval(tick, 30_000);
    if (typeof ownershipTimer.unref === 'function') ownershipTimer.unref();
  }

  function resolveTenantAuthPath(tenantId: string): string {
    const safe = tenantId.replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safe) throw new Error('Invalid tenant ID.');
    const resolved = path.resolve(authBaseDir, safe);
    if (!resolved.startsWith(authBaseDir + path.sep)) {
      throw new Error('Invalid auth storage path.');
    }
    return resolved;
  }

  function getTenantAuthDir(tenantId: string): string {
    const resolved = resolveTenantAuthPath(tenantId);
    if (!fs.existsSync(resolved)) {
      fs.mkdirSync(resolved, { recursive: true });
    }
    return resolved;
  }

  function inspectLegacyTestPlaintext(dir: string): AuthStateStatus {
    const credsFile = path.join(dir, 'creds.json');
    if (!fs.existsSync(credsFile)) return 'missing';
    try {
      const raw = fs.readFileSync(credsFile, 'utf-8');
      const parsed = JSON.parse(raw) as {
        noiseKey?: unknown;
        signedIdentityKey?: unknown;
        registered?: unknown;
        me?: { id?: unknown };
      };
      if (!parsed || typeof parsed !== 'object' || (!parsed.noiseKey && !parsed.signedIdentityKey)) {
        return 'invalid';
      }
      if ((parsed.me && typeof parsed.me.id === 'string' && parsed.me.id.length > 0) || parsed.registered === true) {
        return 'authenticated';
      }
      return 'unpaired';
    } catch {
      return 'invalid';
    }
  }

  function inspectAndMigrateTenantAuth(tenantId: string): {
    status: AuthStateStatus;
    credentialsEncrypted: boolean;
    credentialEncryptionStatus: WhatsAppSession['credentialEncryptionStatus'];
    error?: string;
  } {
    const dir = resolveTenantAuthPath(tenantId);
    const encKey = getResolvedEncryptionKey();

    if (hasCustomAuthAdapter && !encKey) {
      const testStatus = inspectLegacyTestPlaintext(dir);
      return {
        status: testStatus,
        credentialsEncrypted: false,
        credentialEncryptionStatus: testStatus === 'missing' ? 'key_missing' : 'unencrypted_migration_pending',
      };
    }

    let inspection: CredentialDirectoryInspection = inspectEncryptedAuthDir(dir, deps.encryptionKey);

    if (inspection.state === 'plaintext_unmigrated' && encKey) {
      const mig = migratePlaintextAuthDirectory(dir, encKey);
      if (!mig.migrated) {
        return {
          status: 'invalid',
          credentialsEncrypted: false,
          credentialEncryptionStatus: 'unencrypted_migration_pending',
          error: mig.error || 'Failed to migrate plaintext WhatsApp credentials cleanly.',
        };
      }
      inspection = inspectEncryptedAuthDir(dir, deps.encryptionKey);
    }

    if (inspection.state === 'encryption_key_missing') {
      return {
        status: 'encryption_key_missing',
        credentialsEncrypted: false,
        credentialEncryptionStatus: inspection.plaintextFiles.length > 0 ? 'unencrypted_migration_pending' : 'key_missing',
        error: inspection.error || 'WA_AUTH_ENCRYPTION_KEY is not configured.',
      };
    }

    if (inspection.state === 'plaintext_unmigrated') {
      return {
        status: 'encryption_key_missing',
        credentialsEncrypted: false,
        credentialEncryptionStatus: 'unencrypted_migration_pending',
        error: inspection.error || 'Plaintext credentials require WA_AUTH_ENCRYPTION_KEY for encryption.',
      };
    }

    const isPartialMigration =
      inspection.state === 'invalid' &&
      ((inspection.plaintextFiles.length > 0 && inspection.encryptedFiles.length > 0) ||
        /partial migration|interrupted migration/i.test(inspection.error || ''));

    return {
      status: inspection.state,
      credentialsEncrypted: inspection.credentialsEncrypted,
      credentialEncryptionStatus: inspection.credentialsEncrypted
        ? 'encrypted'
        : isPartialMigration
          ? 'partial_migration'
          : encKey
            ? 'invalid'
            : 'key_missing',
      error: inspection.error,
    };
  }

  function getAuthStateStatus(tenantId: string): AuthStateStatus {
    return inspectAndMigrateTenantAuth(tenantId).status;
  }

  function syncSessionEncryptionFlags(tenantId: string, session: WhatsAppSession) {
    const info = inspectAndMigrateTenantAuth(tenantId);
    session.credentialsEncrypted = info.credentialsEncrypted;
    session.credentialEncryptionStatus = info.credentialEncryptionStatus;
    return info;
  }

  async function clearTenantAuthDir(tenantId: string): Promise<void> {
    if (shouldUsePgAuth()) {
      await clearPostgresAuthState(tenantId);
    }
    const resolved = resolveTenantAuthPath(tenantId);
    if (fs.existsSync(resolved)) {
      fs.rmSync(resolved, { recursive: true, force: true });
    }
  }

  async function inspectAuthSourceAsync(tenantId: string): Promise<{
    source: 'postgres' | 'disk' | 'custom';
    status: AuthStateStatus;
    credentialsEncrypted: boolean;
    credentialEncryptionStatus: WhatsAppSession['credentialEncryptionStatus'];
    keyCount: number;
    hasCreds: boolean;
    error?: string;
  }> {
    if (shouldUsePgAuth()) {
      const [pgInspect, summary] = await Promise.all([
        inspectPostgresAuthState(tenantId, deps.encryptionKey),
        getPostgresAuthSummary(tenantId).catch(() => ({
          primaryKeyCount: 0,
          backupKeyCount: 0,
          hasCreds: false,
          oldestUpdatedAt: null,
          newestUpdatedAt: null,
        })),
      ]);
      const mappedStatus = (pgInspect.state === 'plaintext_unmigrated'
        ? 'encryption_key_missing'
        : pgInspect.state) as AuthStateStatus;
      return {
        source: 'postgres',
        status: mappedStatus,
        credentialsEncrypted: pgInspect.credentialsEncrypted,
        credentialEncryptionStatus: pgInspect.credentialsEncrypted
          ? 'encrypted'
          : pgInspect.state === 'encryption_key_missing'
            ? 'key_missing'
            : 'invalid',
        keyCount: summary.primaryKeyCount,
        hasCreds: summary.hasCreds,
        error: pgInspect.error,
      };
    }
    const diskInfo = inspectAndMigrateTenantAuth(tenantId);
    return {
      source: hasCustomAuthAdapter ? 'custom' : 'disk',
      status: diskInfo.status,
      credentialsEncrypted: diskInfo.credentialsEncrypted,
      credentialEncryptionStatus: diskInfo.credentialEncryptionStatus,
      keyCount: diskInfo.status === 'missing' ? 0 : 1,
      hasCreds: diskInfo.status !== 'missing',
      error: diskInfo.error,
    };
  }

  function clearPendingReconnectTimer(tenantId: string) {
    const timer = reconnectTimers.get(tenantId);
    if (timer) {
      clearTimeout(timer);
      reconnectTimers.delete(tenantId);
    }
  }

  function getNameCache(tenantId: string): Map<string, { waName?: string; pushName?: string; verifiedName?: string }> {
    let map = contactNameCache.get(tenantId);
    if (!map) {
      map = new Map();
      contactNameCache.set(tenantId, map);
    }
    return map;
  }

  function recordLidMapping(tenantId: string, maybeLid?: string | null, maybePhoneJid?: string | null) {
    if (!maybeLid || !maybePhoneJid) return;
    const normA = normalizeWaJid(maybeLid);
    const normB = normalizeWaJid(maybePhoneJid);
    const lidJid = isLidJid(normA) && isPhoneJid(normB) ? normA : isLidJid(normB) && isPhoneJid(normA) ? normB : null;
    const pnJid = isLidJid(normA) && isPhoneJid(normB) ? normB : isLidJid(normB) && isPhoneJid(normA) ? normA : null;
    if (!lidJid || !pnJid) return;
    const store = storeGetter();
    if (!store.lidMappings) store.lidMappings = {};
    if (!store.lidMappings[tenantId]) store.lidMappings[tenantId] = {};
    const bareLid = lidJid.split(':')[0];
    if (store.lidMappings[tenantId][lidJid] !== pnJid || store.lidMappings[tenantId][bareLid] !== pnJid) {
      store.lidMappings[tenantId][lidJid] = pnJid;
      store.lidMappings[tenantId][bareLid] = pnJid;
    }
  }

  function recordKeyMappings(tenantId: string, msg: WAMessage) {
    const key = msg.key as (WAMessage['key'] & { remoteJidAlt?: string; participantAlt?: string }) | undefined;
    if (!key) return;
    if (key.remoteJid && key.remoteJidAlt) {
      recordLidMapping(tenantId, key.remoteJid, key.remoteJidAlt);
    }
    if (key.participant && key.participantAlt) {
      recordLidMapping(tenantId, key.participant, key.participantAlt);
    }
  }

  function ingestContactsAndLidMappings(
    tenantId: string,
    contacts: Array<{
      id?: string | null;
      lid?: string | null;
      phoneNumber?: string | null;
      name?: string | null;
      notify?: string | null;
      verifiedName?: string | null;
      verifiedBizName?: string | null;
    }>,
    lidPnMappings?: Array<{ lid?: string | null; pn?: string | null }>
  ) {
    for (const pair of lidPnMappings || []) {
      if (pair.lid && pair.pn) {
        const pnJid = pair.pn.includes('@') ? pair.pn : `${pair.pn.replace(/[^\d]/g, '')}@s.whatsapp.net`;
        recordLidMapping(tenantId, pair.lid, pnJid);
      }
    }
    const names = getNameCache(tenantId);
    for (const cRec of contacts || []) {
      if (cRec.lid && cRec.id && isPhoneJid(normalizeWaJid(cRec.id))) {
        recordLidMapping(tenantId, cRec.lid, cRec.id);
      }
      if (cRec.id && isLidJid(normalizeWaJid(cRec.id)) && cRec.phoneNumber) {
        const pJid = cRec.phoneNumber.includes('@')
          ? cRec.phoneNumber
          : `${cRec.phoneNumber.replace(/[^\d]/g, '')}@s.whatsapp.net`;
        recordLidMapping(tenantId, cRec.id, pJid);
      }
      const waName = sanitizeAutoContactName(cRec.name) || undefined;
      const pushName = sanitizeAutoContactName(cRec.notify) || undefined;
      const verifiedName = sanitizeAutoContactName(cRec.verifiedName || cRec.verifiedBizName) || undefined;
      if (cRec.id && (waName || pushName || verifiedName)) {
        const normId = normalizeWaJid(cRec.id);
        const key = normId.split(':')[0];
        const prev = names.get(key) || {};
        names.set(key, {
          waName: waName || prev.waName,
          pushName: pushName || prev.pushName,
          verifiedName: verifiedName || prev.verifiedName,
        });
      }
    }
  }

  function getTenantLidMap(tenantId: string): Record<string, string> {
    const store = storeGetter();
    return store.lidMappings?.[tenantId] || {};
  }

  function resolveEffectiveChatJid(tenantId: string, rawJid: string): { chatJid: string; phone?: string; isLidOnly: boolean } {
    const normalized = normalizeWaJid(rawJid);
    if (isGroupJid(normalized)) {
      return { chatJid: normalized, phone: undefined, isLidOnly: false };
    }
    const lidMap = getTenantLidMap(tenantId);
    if (isLidJid(normalized)) {
      const bareLid = normalized.split(':')[0];
      const mapped = lidMap[normalized] || lidMap[bareLid];
      if (mapped && isPhoneJid(normalizeWaJid(mapped))) {
        const normMapped = normalizeWaJid(mapped);
        const phone = extractRealPhoneFromJid(normMapped, lidMap);
        return { chatJid: normMapped, phone, isLidOnly: false };
      }
      return { chatJid: bareLid, phone: undefined, isLidOnly: true };
    }
    return {
      chatJid: normalized,
      phone: extractRealPhoneFromJid(normalized, lidMap),
      isLidOnly: false,
    };
  }

  function closeSocketSafely(sock: SocketLike) {
    try {
      sock.ev.removeAllListeners('connection.update');
      sock.ev.removeAllListeners('creds.update');
      sock.ev.removeAllListeners('contacts.upsert');
      sock.ev.removeAllListeners('contacts.update');
      sock.ev.removeAllListeners('lid-mapping.update');
      sock.ev.removeAllListeners('chats.upsert');
      sock.ev.removeAllListeners('messaging-history.set');
      sock.ev.removeAllListeners('messages.upsert');
      sock.ev.removeAllListeners('messages.update');
      sock.end(undefined);
    } catch {
      // ignore close errors
    }
  }

  const MAX_INCOMING_MEDIA_DOWNLOAD_BYTES = 25 * 1024 * 1024;
  const MEDIA_DOWNLOAD_TIMEOUT_MS = 15_000;

  function cacheRetryableIncomingMedia(tenantId: string, externalMessageId: string, msg: WAMessage, declaredBytes?: number, attempts = 1) {
    if (!externalMessageId) return;
    const key = `${tenantId}:${externalMessageId}`;
    if (retryableIncomingMedia.size > 1500) {
      const oldestKey = retryableIncomingMedia.keys().next().value;
      if (oldestKey) retryableIncomingMedia.delete(oldestKey);
    }
    retryableIncomingMedia.set(key, { tenantId, externalMessageId, msg, declaredBytes, attempts });
  }

  async function tryDownloadMessageMedia(
    sock: SocketLike | undefined,
    msg: WAMessage,
    declaredBytes?: number,
    options?: { maxAttempts?: number; retryDelayMs?: number }
  ): Promise<{
    buffer?: Buffer;
    status: 'available' | 'expired' | 'failed';
    processingState: MediaProcessingState;
    errorReason?: string;
    attempts: number;
  }> {
    if (declaredBytes && declaredBytes > MAX_INCOMING_MEDIA_DOWNLOAD_BYTES) {
      return {
        status: 'failed',
        processingState: 'download_failed',
        errorReason: 'Media file exceeds the 25 MB download limit.',
        attempts: 0,
      };
    }

    const maxAttempts = Math.max(1, options?.maxAttempts ?? 2);
    const retryDelayMs = options?.retryDelayMs ?? defaultMediaRetryDelayMs;
    const rawSock = sock as unknown as WASocket | undefined;
    const reuploadRequest =
      rawSock && typeof rawSock.updateMediaMessage === 'function'
        ? rawSock.updateMediaMessage.bind(rawSock)
        : undefined;
    const normalizedContent = unwrapMessageContent(msg.message);
    const normalizedMsg = normalizedContent ? ({ ...msg, message: normalizedContent } as WAMessage) : msg;

    let lastStatus: 'expired' | 'failed' = 'failed';
    let lastErrorReason = 'Failed to download or decrypt media from WhatsApp.';
    let attempts = 0;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      attempts = attempt;
      try {
        const downloadPromise = reuploadRequest
          ? downloadMediaFn(normalizedMsg, 'buffer', {}, {
              logger: pino({ level: 'silent' }),
              reuploadRequest,
            })
          : downloadMediaFn(normalizedMsg, 'buffer', {});

        const downloaded = await Promise.race([
          downloadPromise,
          new Promise<never>((_resolve, reject) =>
            setTimeout(() => reject(new Error('Media download timed out')), MEDIA_DOWNLOAD_TIMEOUT_MS)
          ),
        ]);
        if (Buffer.isBuffer(downloaded) && downloaded.length > 0) {
          return {
            buffer: downloaded,
            status: 'available',
            processingState: 'stored',
            attempts,
          };
        }
        lastStatus = 'expired';
        lastErrorReason = 'Media content is no longer available from WhatsApp.';
        break;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const isExpired = /404|410|expired|gone|not found|empty media/i.test(message);
        const isTransient = !isExpired && /timed?\s*out|econn|etimedout|socket|network|5\d\d|429/i.test(message);
        lastStatus = isExpired ? 'expired' : 'failed';
        lastErrorReason = isExpired
          ? 'Media has expired on WhatsApp servers and cannot be downloaded.'
          : 'Failed to download or decrypt media from WhatsApp.';

        if (!isTransient || attempt >= maxAttempts) {
          break;
        }
        await new Promise((r) => setTimeout(r, retryDelayMs * attempt));
      }
    }

    return {
      status: lastStatus,
      processingState: 'download_failed',
      errorReason: lastErrorReason,
      attempts,
    };
  }

  async function retryIncomingMediaDownload(
    tenantId: string,
    externalMessageId: string
  ): Promise<{
    ok: boolean;
    buffer?: Buffer;
    status: 'available' | 'expired' | 'failed';
    processingState: MediaProcessingState;
    errorReason?: string;
    attempts: number;
  }> {
    const sock = activeSockets.get(tenantId);
    if (!sock || !sock.user?.id) {
      return {
        ok: false,
        status: 'failed',
        processingState: 'download_failed',
        errorReason: 'WhatsApp session is disconnected. Connect WhatsApp first to retry downloading media.',
        attempts: 0,
      };
    }
    const key = `${tenantId}:${externalMessageId}`;
    const cached = retryableIncomingMedia.get(key);
    if (!cached) {
      return {
        ok: false,
        status: 'failed',
        processingState: 'download_failed',
        errorReason:
          'WhatsApp message context for this attachment is unavailable in the active session. Sync history or reconnect WhatsApp to re-fetch it.',
        attempts: 0,
      };
    }
    const res = await tryDownloadMessageMedia(sock, cached.msg, cached.declaredBytes, { maxAttempts: 2 });
    if (res.status === 'available' && res.buffer) {
      retryableIncomingMedia.delete(key);
      return {
        ok: true,
        buffer: res.buffer,
        status: 'available',
        processingState: 'stored',
        attempts: res.attempts,
      };
    }
    cached.attempts += res.attempts;
    return {
      ok: false,
      status: res.status,
      processingState: 'download_failed',
      errorReason: res.errorReason,
      attempts: res.attempts,
    };
  }

  async function mapWaMessagesToChats(
    tenantId: string,
    messages: WAMessage[],
    chatSubjects: Map<string, { subject: string; participantCount?: number; unreadCount?: number }>,
    sock?: SocketLike,
    downloadMedia = true
  ): Promise<LiveIncomingHistoryChat[]> {
    const names = getNameCache(tenantId);
    const lidMap = getTenantLidMap(tenantId);
    const grouped = new Map<string, LiveIncomingHistoryChat>();

    type PendingMediaTask = {
      msg: WAMessage;
      details: ExtractedWaMessage;
      targetMessage: LiveIncomingHistoryMessage;
      timestampMs: number;
    };
    const pendingMediaTasks: PendingMediaTask[] = [];

    const ownJid = sock?.user?.id ? normalizeWaJid(sock.user.id) : '';
    for (const msg of messages) {
      recordKeyMappings(tenantId, msg);
      const deviceDestJid = msg.message?.deviceSentMessage?.destinationJid;
      let remoteJidRaw = msg.key?.remoteJid;
      if (deviceDestJid && isSupportedChatJid(deviceDestJid)) {
        if (!isSupportedChatJid(remoteJidRaw) || (ownJid && normalizeWaJid(remoteJidRaw) === ownJid)) {
          remoteJidRaw = deviceDestJid;
        }
      }
      if (!isSupportedChatJid(remoteJidRaw)) continue;
      const details = extractMessageDetails(msg);
      if (!details) continue;

      const resolved = resolveEffectiveChatJid(tenantId, remoteJidRaw);
      const remoteJid = resolved.chatJid;
      const isGroup = isGroupJid(remoteJid);
      const fromMe = Boolean(msg.key?.fromMe);
      const keyAny = msg.key as (WAMessage['key'] & { remoteJidAlt?: string; participantAlt?: string }) | undefined;
      const participantJid = isGroup
        ? keyAny?.participantAlt || msg.key?.participant || undefined
        : keyAny?.remoteJidAlt || remoteJidRaw;
      const senderPhone = fromMe ? undefined : jidToPhone(participantJid, lidMap) || resolved.phone;
      const cached =
        (participantJid
          ? names.get(normalizeWaJid(participantJid)) || names.get(normalizeWaJid(participantJid).split(':')[0])
          : undefined) || names.get(remoteJid);

      const cleanPushName = !fromMe ? sanitizeAutoContactName(msg.pushName) : '';
      if (!fromMe && cleanPushName && participantJid) {
        const key = normalizeWaJid(participantJid).split(':')[0];
        const prev = names.get(key) || {};
        names.set(key, { ...prev, pushName: cleanPushName });
      }

      const senderName = fromMe
        ? 'Me'
        : cached?.waName || cleanPushName || cached?.pushName || cached?.verifiedName || senderPhone || 'Unknown Contact';

      const createdAt = toIsoTimestamp(msg.messageTimestamp);
      let mediaPayload: LiveIncomingHistoryMediaMeta | undefined;
      if (details.mediaMeta) {
        mediaPayload = {
          ...details.mediaMeta,
          status: 'failed',
          errorReason: 'Pending media download.',
        };
      }

      let chat = grouped.get(remoteJid);
      if (!chat) {
        const meta =
          chatSubjects.get(remoteJid) ||
          chatSubjects.get(normalizeWaJid(remoteJidRaw)) ||
          chatSubjects.get(remoteJidRaw);
        const chatCached =
          names.get(remoteJid) ||
          names.get(normalizeWaJid(remoteJidRaw).split(':')[0]) ||
          names.get(remoteJidRaw.split(':')[0]);
        const subjectCandidate =
          sanitizeAutoContactName(meta?.subject) ||
          chatCached?.waName ||
          chatCached?.pushName ||
          chatCached?.verifiedName ||
          resolved.phone ||
          'Unknown Contact';

        chat = {
          externalChatId: remoteJid,
          type: isGroup ? 'group' : 'private',
          subject: isGroup ? meta?.subject?.trim() || 'WhatsApp Group' : subjectCandidate,
          waName: chatCached?.waName,
          pushName: chatCached?.pushName || cleanPushName || undefined,
          verifiedName: chatCached?.verifiedName,
          phone: resolved.phone,
          isLidOnly: resolved.isLidOnly,
          participantCount: isGroup ? meta?.participantCount : undefined,
          unreadCount: meta?.unreadCount || 0,
          messages: [],
        };
        grouped.set(remoteJid, chat);
      } else if (!chat.pushName && cleanPushName && !fromMe) {
        chat.pushName = cleanPushName;
      }

      const unwrappedContent = unwrapMessageContent(msg.message) as Record<string, unknown> | undefined;
      let contextInfo: {
        stanzaId?: string;
        participant?: string;
        mentionedJid?: string[];
        quotedMessage?: WAMessage['message'];
      } | undefined;
      if (unwrappedContent && typeof unwrappedContent === 'object') {
        for (const key of [
          'extendedTextMessage',
          'imageMessage',
          'videoMessage',
          'ptvMessage',
          'audioMessage',
          'documentMessage',
          'stickerMessage',
        ]) {
          const inner = unwrappedContent[key] as { contextInfo?: typeof contextInfo } | undefined;
          if (inner?.contextInfo) {
            contextInfo = inner.contextInfo;
            break;
          }
        }
      }
      const quotedExtracted = contextInfo?.quotedMessage
        ? extractMessageDetails({ message: contextInfo.quotedMessage } as WAMessage)
        : null;
      const quotedText = quotedExtracted?.text?.trim()
        ? quotedExtracted.text.trim()
        : quotedExtracted?.messageType && quotedExtracted.messageType !== 'text'
          ? `[${quotedExtracted.messageType}]`
          : undefined;
      const quotedSenderNorm = contextInfo?.participant ? normalizeWaJid(contextInfo.participant) : undefined;
      const quotedFromMe = Boolean(
        ownJid && quotedSenderNorm && normalizeWaJid(quotedSenderNorm) === ownJid
      );
      const mentionedJids = Array.isArray(contextInfo?.mentionedJid)
        ? contextInfo!.mentionedJid.filter((j): j is string => typeof j === 'string' && j.length > 0).map((j) => normalizeWaJid(j))
        : undefined;

      const extMsgId = msg.key?.id || `baileys_${Date.now()}_${chat.messages.length}`;
      const mappedMsg: LiveIncomingHistoryMessage = {
        externalMessageId: extMsgId,
        senderName,
        senderPushName: cleanPushName || undefined,
        senderPhone,
        senderJid: participantJid ? normalizeWaJid(participantJid) : undefined,
        senderType: fromMe ? 'agent' : 'contact',
        messageType: details.messageType,
        content: details.text,
        replyToMessageId: contextInfo?.stanzaId || undefined,
        quotedMessageContent: quotedText,
        quotedSenderJid: quotedSenderNorm,
        quotedFromMe: contextInfo?.stanzaId ? quotedFromMe : undefined,
        mentionedJids: mentionedJids && mentionedJids.length > 0 ? mentionedJids : undefined,
        media: mediaPayload,
        createdAt,
      };
      if (mediaPayload) {
        mediaPayload.processingState = downloadMedia ? 'pending_download' : 'download_failed';
      }
      chat.messages.push(mappedMsg);

      if (details.mediaMeta && mediaPayload) {
        pendingMediaTasks.push({
          msg,
          details,
          targetMessage: mappedMsg,
          timestampMs: Date.parse(createdAt) || 0,
        });
      }
    }

    if (downloadMedia && pendingMediaTasks.length > 0) {
      // Prioritize newest media messages first and download in bounded parallel batches
      pendingMediaTasks.sort((a, b) => b.timestampMs - a.timestampMs);
      const CONCURRENCY = 4;
      let cursor = 0;
      const runWorker = async () => {
        while (cursor < pendingMediaTasks.length) {
          const task = pendingMediaTasks[cursor++];
          if (!task) break;
          if (task.targetMessage.media) {
            task.targetMessage.media.processingState = 'downloading';
          }
          const dl = await tryDownloadMessageMedia(sock, task.msg, task.details.mediaMeta?.sizeBytes, {
            maxAttempts: 2,
          });
          if (dl.status === 'available' && dl.buffer && dl.buffer.length > 0) {
            task.targetMessage.media = {
              ...task.details.mediaMeta!,
              buffer: dl.buffer,
              sizeBytes: task.details.mediaMeta?.sizeBytes || dl.buffer.length,
              status: 'available',
              processingState: 'stored',
              retryCount: Math.max(0, dl.attempts - 1),
              errorReason: undefined,
            };
          } else {
            if (dl.status === 'failed' && task.targetMessage.externalMessageId) {
              cacheRetryableIncomingMedia(
                tenantId,
                task.targetMessage.externalMessageId,
                task.msg,
                task.details.mediaMeta?.sizeBytes,
                dl.attempts
              );
            }
            task.targetMessage.media = {
              ...task.details.mediaMeta!,
              buffer: undefined,
              status: dl.status,
              processingState: 'download_failed',
              retryCount: dl.attempts,
              errorReason: dl.errorReason,
            };
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pendingMediaTasks.length) }, () => runWorker()));
    }

    return Array.from(grouped.values());
  }

  function isLiveSocketConnected(tenantId: string): boolean {
    const sock = activeSockets.get(tenantId);
    return Boolean(sock && sock.user && sock.user.id);
  }

  function isSessionInitializing(tenantId: string): boolean {
    return connectingTenants.has(tenantId) || inFlightInits.has(tenantId);
  }

  function reconcileSessionStatus(tenantId: string, session: WhatsAppSession | null): WhatsAppSession | null {
    if (!session) return null;
    const live = isLiveSocketConnected(tenantId);
    const prevEnc = session.credentialsEncrypted;
    const prevEncStatus = session.credentialEncryptionStatus;
    if (!shouldUsePgAuth()) {
      syncSessionEncryptionFlags(tenantId, session);
    } else {
      session.authStateSource = 'postgres';
    }
    let dirty = prevEnc !== session.credentialsEncrypted || prevEncStatus !== session.credentialEncryptionStatus;
    if (session.status === 'Connected' && !live) {
      const nextStatus =
        connectingTenants.has(tenantId) || reconnectTimers.has(tenantId) ? 'Reconnecting' : 'Disconnected';
      applySessionState(tenantId, session, nextStatus, nextStatus === 'Reconnecting' ? 'RECONNECTING' : 'DISCONNECTED');
      dirty = true;
    } else if (live && session.status !== 'Connected') {
      applySessionState(tenantId, session, 'Connected', 'CONNECTED');
      dirty = true;
    } else if (!session.connectionState) {
      session.connectionState = mapLegacyStatusToCanonical(session.status);
    }
    const health = getTenantHealthSnapshot(tenantId);
    session.socketUptimeSeconds = health.socketUptimeSeconds;
    session.lastIncomingAt = health.lastIncomingAt || undefined;
    session.lastOutgoingAt = health.lastOutgoingAt || undefined;
    session.lastAckAt = health.lastAckAt || undefined;
    session.socketOwnedByInstance = PROCESS_INSTANCE_ID;
    if (dirty) {
      storeSaver();
    }
    return session;
  }

  async function fetchContactProfilePictureUrl(tenantId: string, jid: string): Promise<string | null> {
    const sock = activeSockets.get(tenantId);
    if (!sock || !sock.user?.id || !sock.profilePictureUrl) return null;
    try {
      const url = await sock.profilePictureUrl(jid, 'image');
      return typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null;
    } catch {
      return null;
    }
  }

  async function sendLiveWhatsAppMessage(
    tenantId: string,
    externalChatId: string,
    content: string,
    hooks?: {
      beforeWrite?: () => void;
      messageType?: MessageType;
      media?: MessageMedia;
      quoted?: {
        externalMessageId: string;
        remoteJid: string;
        participantJid?: string;
        text?: string;
        fromMe?: boolean;
      };
    }
  ): Promise<SendLiveMessageResult> {
    const sock = activeSockets.get(tenantId);
    if (!sock || !sock.user || !sock.user.id) {
      return {
        sent: false,
        status: 'failed',
        outcome: 'pre_send_failed',
        retryable: true,
        errorCode: 'NOT_CONNECTED',
        error: 'WhatsApp socket is not connected. Reconnect or link the company WhatsApp session before sending.',
      };
    }
    if (!externalChatId?.trim()) {
      return {
        sent: false,
        status: 'failed',
        outcome: 'definitive_failed',
        retryable: false,
        errorCode: 'NO_CHAT_ID',
        error: 'Conversation is missing a valid WhatsApp chat JID.',
      };
    }
    try {
      let socketPayload: OutgoingMediaSocketPayload = { text: content };
      if (hooks?.media && hooks.messageType && hooks.messageType !== 'text') {
        const buf = mediaBufferResolver ? await mediaBufferResolver(tenantId, hooks.media) : null;
        if (!buf || buf.length === 0) {
          return {
            sent: false,
            status: 'failed',
            outcome: 'definitive_failed',
            retryable: false,
            errorCode: 'SEND_FAILED',
            error: 'Stored media file could not be read for WhatsApp transmission.',
          };
        }
        const caption = hooks.media.caption || (content && content !== hooks.media.fileName ? content : undefined);
        if (hooks.messageType === 'image') {
          socketPayload = { image: buf, caption, mimetype: hooks.media.mimeType };
        } else if (hooks.messageType === 'video') {
          socketPayload = { video: buf, caption, mimetype: hooks.media.mimeType };
        } else if (hooks.messageType === 'voice') {
          // Critical requirement: voice notes MUST be sent as genuine WhatsApp PTT (Ogg/Opus).
          // Never silently downgrade to an audio attachment or document.
          let pttBuffer = buf;
          let pttDuration = hooks.media.durationSeconds;
          let pttWaveform = hooks.media.waveform;
          if (!isValidOggOpusBuffer(pttBuffer)) {
            try {
              const converted = await processAudioForVoiceNote(
                pttBuffer,
                hooks.media.mimeType,
                hooks.media.durationSeconds
              );
              pttBuffer = converted.buffer;
              pttDuration = converted.durationSeconds;
              pttWaveform = converted.waveform;
            } catch (convErr) {
              return {
                sent: false,
                status: 'failed',
                outcome: 'definitive_failed',
                retryable: false,
                errorCode: 'SEND_FAILED',
                error:
                  convErr instanceof Error
                    ? convErr.message
                    : 'Voice note could not be converted to WhatsApp Ogg/Opus PTT format.',
              };
            }
          }
          socketPayload = {
            audio: pttBuffer,
            mimetype: 'audio/ogg; codecs=opus',
            ptt: true,
            ...(typeof pttDuration === 'number' && pttDuration > 0 ? { seconds: Math.max(1, Math.round(pttDuration)) } : {}),
            ...(Array.isArray(pttWaveform) && pttWaveform.length > 0
              ? { waveform: Uint8Array.from(pttWaveform.map((n) => Math.max(0, Math.min(100, Math.round(n))))) }
              : {}),
          };
        } else if (hooks.messageType === 'audio') {
          socketPayload = {
            audio: buf,
            mimetype: hooks.media.mimeType || 'audio/mpeg',
            ptt: false,
            ...(typeof hooks.media.durationSeconds === 'number' && hooks.media.durationSeconds > 0
              ? { seconds: Math.max(1, Math.round(hooks.media.durationSeconds)) }
              : {}),
          };
        } else if (hooks.messageType === 'sticker') {
          socketPayload = {
            sticker: buf,
            isAnimated: Boolean(hooks.media.isAnimated),
            mimetype: hooks.media.mimeType || 'image/webp',
          };
        } else {
          socketPayload = {
            document: buf,
            fileName: hooks.media.fileName || 'document',
            caption,
            mimetype: hooks.media.mimeType || 'application/octet-stream',
          };
        }
      }

      hooks?.beforeWrite?.();
      const sendOptions =
        hooks?.quoted?.externalMessageId && hooks?.quoted?.remoteJid
          ? {
              quoted: {
                key: {
                  remoteJid: hooks.quoted.remoteJid,
                  id: hooks.quoted.externalMessageId,
                  fromMe: Boolean(hooks.quoted.fromMe),
                  ...(hooks.quoted.participantJid ? { participant: hooks.quoted.participantJid } : {}),
                },
                message: {
                  conversation: hooks.quoted.text || '',
                },
              },
            }
          : undefined;
      const result = sendOptions
        ? await sock.sendMessage(externalChatId, socketPayload, sendOptions)
        : await sock.sendMessage(externalChatId, socketPayload);
      const msgId = result?.key?.id || undefined;
      if (!msgId) {
        return {
          sent: false,
          status: 'failed',
          outcome: 'uncertain',
          retryable: false,
          errorCode: 'SEND_FAILED',
          error: 'WhatsApp socket did not return an accepted message ID; delivery outcome is unknown.',
        };
      }
      return { sent: true, status: 'sent', outcome: 'sent', retryable: false, messageId: msgId };
    } catch (err) {
      const errObj = err as {
        message?: string;
        code?: string;
        preSend?: boolean;
        retryable?: boolean;
        output?: { statusCode?: number };
        statusCode?: number;
      };
      const msg = err instanceof Error ? err.message : errObj?.message || 'Failed to send over WhatsApp.';
      const statusCode = errObj?.output?.statusCode ?? errObj?.statusCode;
      const errCode = String(errObj?.code || '');

      // Pre-send explicit/connection-refused/rate-limit transient error where stanza was definitely not sent
      if (
        errObj?.preSend === true ||
        errCode === 'ECONNREFUSED' ||
        errCode === 'ENOTFOUND' ||
        statusCode === 429 ||
        /rate.?limit|pre.?send|socket not open/i.test(msg)
      ) {
        return {
          sent: false,
          status: 'failed',
          outcome: 'pre_send_failed',
          retryable: true,
          errorCode: 'SEND_FAILED',
          error: msg,
        };
      }

      // Explicit protocol / JID rejection where WhatsApp definitely rejected the send
      if (
        statusCode === 400 ||
        statusCode === 403 ||
        statusCode === 404 ||
        /invalid jid|not.?on.?whatsapp|recipient|bad request|forbidden/i.test(msg)
      ) {
        return {
          sent: false,
          status: 'failed',
          outcome: 'definitive_failed',
          retryable: false,
          errorCode: 'SEND_FAILED',
          error: msg,
        };
      }

      // Ambiguous transport drop/timeout during write: delivery outcome is uncertain, never blindly resend
      return {
        sent: false,
        status: 'failed',
        outcome: 'uncertain',
        retryable: false,
        errorCode: 'SEND_FAILED',
        error: msg,
      };
    }
  }

  function scheduleBoundedReconnect(
    tenantId: string,
    kind: 'restart_required' | 'transient',
    reasonMessage: string,
    disconnectCategory: WhatsAppDisconnectCategory = kind === 'restart_required' ? 'restart_required' : 'temporary_network',
    statusCode?: number
  ) {
    const st = storeGetter();
    const s = st.sessions.find((x) => x.tenantId === tenantId);
    if (!s || manualDisconnects.has(tenantId)) return;

    clearPendingReconnectTimer(tenantId);

    if (kind === 'restart_required') {
      const restarts = (restartRequiredCounts.get(tenantId) || 0) + 1;
      if (restarts > maxRestartRequiredAttempts) {
        restartRequiredCounts.delete(tenantId);
        applySessionState(tenantId, s, 'Authentication Failed', 'ERROR', {
          disconnectCode: statusCode ?? 515,
          disconnectCategory: 'restart_required',
          disconnectReason: `WhatsApp restartRequired (515) loop stopped after ${maxRestartRequiredAttempts} attempts.`,
        });
        s.lastError = `WhatsApp restartRequired (515) loop stopped after ${maxRestartRequiredAttempts} attempts.`;
        s.lastSeenAt = new Date().toISOString();
        storeSaver();
        return;
      }
      restartRequiredCounts.set(tenantId, restarts);
      applySessionState(tenantId, s, 'Reconnecting', 'RECONNECTING', {
        disconnectCode: statusCode ?? 515,
        disconnectCategory: 'restart_required',
        disconnectReason: reasonMessage,
      });
      s.lastError = undefined;
      s.lastSeenAt = new Date().toISOString();
      storeSaver();

      const timer = setTimeout(() => {
        reconnectTimers.delete(tenantId);
        if (!manualDisconnects.has(tenantId)) {
          startLiveWhatsAppSession(tenantId, {
            resetAuth: false,
            explicitReset: false,
            reason: 'auto_reconnect',
          }).catch(() => undefined);
        }
      }, restartRequiredDelayMs);
      reconnectTimers.set(tenantId, timer);
      return;
    }

    // Transient network drop: bounded exponential backoff WITH jitter
    if (s.reconnectAttempts >= maxReconnectAttempts) {
      applySessionState(tenantId, s, 'Authentication Failed', 'DEGRADED', {
        disconnectCode: statusCode,
        disconnectCategory,
        disconnectReason: reasonMessage,
        degradedReason: `Auto-reconnect exhausted after ${maxReconnectAttempts} attempts (${reasonMessage}). Credentials preserved; reconnect safely.`,
      });
      s.lastError = `Auto-reconnect stopped after ${maxReconnectAttempts} attempts (${reasonMessage}). Reconnect manually.`;
      s.lastSeenAt = new Date().toISOString();
      storeSaver();
      return;
    }

    s.reconnectAttempts += 1;
    const attempt = s.reconnectAttempts;
    const delayMs = computeJitteredBackoffMs(reconnectBaseDelayMs, reconnectMaxDelayMs, attempt);
    applySessionState(tenantId, s, 'Reconnecting', 'RECONNECTING', {
      disconnectCode: statusCode,
      disconnectCategory,
      disconnectReason: reasonMessage,
    });
    s.lastError = `Disconnected (${reasonMessage}). Retrying (${attempt}/${maxReconnectAttempts}) in ${Math.max(1, Math.round(delayMs / 1000))}s...`;
    s.lastSeenAt = new Date().toISOString();
    storeSaver();

    const timer = setTimeout(() => {
      reconnectTimers.delete(tenantId);
      if (!manualDisconnects.has(tenantId)) {
        startLiveWhatsAppSession(tenantId, {
          resetAuth: false,
          explicitReset: false,
          reason: 'auto_reconnect',
        }).catch(() => undefined);
      }
    }, delayMs);
    reconnectTimers.set(tenantId, timer);
  }

  function startLiveWhatsAppSession(
    tenantId: string,
    options: StartLiveSessionOptions = {}
  ): Promise<WhatsAppSession> {
    // 1. Acquire lock BEFORE closing any socket or touching auth credentials
    const existingFlight = inFlightInits.get(tenantId);
    if (existingFlight) {
      const wantsReset = Boolean(options.resetAuth);
      const isConflicting = Boolean(options.rejectIfLocked) || wantsReset !== existingFlight.resetAuth;
      if (isConflicting) {
        return Promise.reject(
          new Error('WhatsApp connection initialization is already in progress for this business.')
        );
      }
      return existingFlight.promise;
    }

    const store = storeGetter();
    const session = store.sessions.find((s) => s.tenantId === tenantId);
    if (!session) {
      return Promise.reject(new Error('WhatsApp session record not found.'));
    }

    const resetAuth = Boolean(options.resetAuth);
    const explicitReset = Boolean(options.explicitReset);
    const authInspection = syncSessionEncryptionFlags(tenantId, session);
    const authStatus = authInspection.status;

    if (!hasCustomAuthAdapter && !getResolvedEncryptionKey()) {
      session.status = 'Authentication Failed';
      session.credentialsEncrypted = false;
      session.credentialEncryptionStatus = 'key_missing';
      session.lastError =
        'WA_AUTH_ENCRYPTION_KEY is not configured. Refusing to initialize WhatsApp credentials without encryption at rest.';
      session.lastSeenAt = new Date().toISOString();
      storeSaver();
      return Promise.reject(new Error(session.lastError));
    }

    if (authStatus === 'encryption_key_missing') {
      session.status = 'Authentication Failed';
      session.lastError = authInspection.error || 'Encryption key is missing for stored WhatsApp credentials.';
      session.lastSeenAt = new Date().toISOString();
      storeSaver();
      return Promise.reject(new Error(session.lastError));
    }

    // Protect existing authenticated auth credentials from non-explicit wipes
    if (resetAuth && authStatus === 'authenticated' && !explicitReset) {
      return Promise.reject(
        new Error(
          'Authenticated WhatsApp session already exists. Use Reconnect to preserve credentials, or provide explicit reset confirmation.'
        )
      );
    }

    if (!resetAuth && authStatus === 'invalid') {
      session.status = 'Authentication Failed';
      session.lastError =
        authInspection.error ||
        'Stored WhatsApp credentials are invalid or corrupted. Explicit session reset is required.';
      session.lastSeenAt = new Date().toISOString();
      storeSaver();
      return Promise.resolve(session);
    }

    let releaseLock!: () => void;
    let lockReleased = false;
    let lockTimer: ReturnType<typeof setTimeout> | undefined;

    const release = () => {
      if (lockReleased) return;
      lockReleased = true;
      if (lockTimer) clearTimeout(lockTimer);
      connectingTenants.delete(tenantId);
      inFlightInits.delete(tenantId);
    };
    releaseLock = release;

    let settleInit!: (s: WhatsAppSession) => void;
    let settled = false;
    const initMilestonePromise = new Promise<WhatsAppSession>((resolve) => {
      settleInit = (s: WhatsAppSession) => {
        if (settled) return;
        settled = true;
        resolve(s);
      };
    });

    const fullInitPromise = (async (): Promise<WhatsAppSession> => {
      try {
        clearPendingReconnectTimer(tenantId);
        manualDisconnects.delete(tenantId);

        // Safe awaited teardown of any in-flight disconnect BEFORE opening new socket
        const pendingDisconnect = inFlightDisconnects.get(tenantId);
        if (pendingDisconnect) {
          await pendingDisconnect.catch(() => undefined);
        }

        // Safe teardown of previous socket ONLY after lock acquisition
        const prevSock = activeSockets.get(tenantId);
        if (prevSock) {
          recordDuplicateSocketDetection(tenantId);
          closeSocketSafely(prevSock);
          activeSockets.delete(tenantId);
        }

        // Inspect ACTUAL authoritative auth store (PostgreSQL when enabled)
        const liveAuthInfo = await inspectAuthSourceAsync(tenantId);
        session.credentialsEncrypted = liveAuthInfo.credentialsEncrypted;
        session.credentialEncryptionStatus = liveAuthInfo.credentialEncryptionStatus;
        session.authStateSource = liveAuthInfo.source;
        session.authKeysCount = liveAuthInfo.keyCount;
        session.hasStoredCreds = liveAuthInfo.hasCreds;

        if (resetAuth && liveAuthInfo.status === 'authenticated' && !explicitReset) {
          throw new Error(
            'Authenticated WhatsApp session already exists. Use Reconnect to preserve credentials, or provide explicit reset confirmation.'
          );
        }

        // Only wipe credentials when explicitly resetting an unauthenticated/confirmed session
        if (resetAuth && (explicitReset || liveAuthInfo.status !== 'authenticated')) {
          await clearTenantAuthDir(tenantId);
          session.reconnectAttempts = 0;
          session.hasStoredCreds = false;
          session.authKeysCount = 0;
          restartRequiredCounts.delete(tenantId);
        }

        const initLegacy = options.reason === 'boot_recovery' || options.reason === 'auto_reconnect' ? 'Reconnecting' : 'Connecting';
        const initCanonical: WhatsAppConnectionState =
          options.reason === 'pairing_code'
            ? 'PAIRING'
            : initLegacy === 'Reconnecting'
              ? 'RECONNECTING'
              : 'CONNECTING';
        applySessionState(tenantId, session, initLegacy, initCanonical);
        session.library = 'Baileys';
        session.isLiveSession = true;
        session.lastError = undefined;
        session.pairingCode = undefined;
        session.qrPayload = undefined;
        session.qrImageDataUrl = undefined;
        session.lastSeenAt = new Date().toISOString();
        storeSaver();

        const authDir = getTenantAuthDir(tenantId);
        const { state, saveCreds } = shouldUsePgAuth()
          ? await useEncryptedPostgresAuthState(tenantId, deps.encryptionKey)
          : await useAuthStateFn(authDir);

        let version: [number, number, number] | undefined;
        try {
          const latest = await fetchVersionFn();
          version = latest.version;
        } catch {
          // fallback to bundled protocol version
        }

        // Re-check manual disconnect in case disconnect arrived while loading auth state
        if (manualDisconnects.has(tenantId)) {
          releaseLock();
          return session;
        }

        const myEpoch = (socketEpochs.get(tenantId) || 0) + 1;
        socketEpochs.set(tenantId, myEpoch);

        const sock = createSocketFn({
          version,
          auth: state,
          logger: pino({ level: 'silent' }),
          browser: ['Marka CRM', 'Chrome', '128.0.0'],
          syncFullHistory: true,
          shouldSyncHistoryMessage: () => true,
          markOnlineOnConnect: false,
          printQRInTerminal: false,
          getMessage: async () => undefined,
        });

        activeSockets.set(tenantId, sock);
        startOwnershipHeartbeat();

        const isCurrentSocket = () => activeSockets.get(tenantId) === sock && socketEpochs.get(tenantId) === myEpoch;

        sock.ev.on('creds.update', async () => {
          if (!isCurrentSocket()) return;
          try {
            await saveCreds();
          } catch (err) {
            recordDbError(tenantId, err instanceof Error ? err.message : 'creds.update failed');
            console.error('[WhatsApp creds.update]', err);
          }
        });

        sock.ev.on('lid-mapping.update', (mapping) => {
          const m = mapping as { lid?: string; pn?: string };
          if (m?.lid && m?.pn) {
            const pnJid = m.pn.includes('@') ? m.pn : `${m.pn.replace(/[^\d]/g, '')}@s.whatsapp.net`;
            recordLidMapping(tenantId, m.lid, pnJid);
          }
        });

        sock.ev.on('contacts.upsert', (contacts) => {
          ingestContactsAndLidMappings(tenantId, contacts || []);
        });

        sock.ev.on('contacts.update', (contacts) => {
          ingestContactsAndLidMappings(tenantId, contacts || []);
        });

        sock.ev.on('connection.update', async (update) => {
          if (!isCurrentSocket()) {
            // Stale socket listener guard — never let a replaced socket overwrite live state!
            return;
          }
          const st = storeGetter();
          const s = st.sessions.find((x) => x.tenantId === tenantId);
          if (!s) {
            releaseLock();
            settleInit(session);
            return;
          }

          const { connection, lastDisconnect, qr } = update;

          if (qr) {
            try {
              const dataUrl = await qrToDataUrlFn(qr);
              if (!isCurrentSocket()) return;
              applySessionState(tenantId, s, 'QR Required', 'QR_REQUIRED');
              s.qrPayload = qr;
              s.qrImageDataUrl = dataUrl;
              s.isLiveSession = true;
              s.lastError = undefined;
              s.lastSeenAt = new Date().toISOString();
              storeSaver();
            } catch (qrErr) {
              s.lastError = qrErr instanceof Error ? qrErr.message : 'Failed to render QR code.';
              storeSaver();
            } finally {
              releaseLock();
              settleInit(s);
            }
          }

          if (connection === 'open') {
            if (!isCurrentSocket()) return;
            clearPendingReconnectTimer(tenantId);
            const phone = jidToPhone(sock.user?.id);
            applySessionState(tenantId, s, 'Connected', 'CONNECTED', {
              disconnectReason: undefined,
            });
            if (phone) s.phoneNumber = phone;
            if (sock.user?.name) s.displayName = sock.user.name;
            s.qrPayload = undefined;
            s.qrImageDataUrl = undefined;
            s.pairingCode = undefined;
            s.isLiveSession = true;
            s.lastError = undefined;
            s.reconnectAttempts = 0;
            restartRequiredCounts.delete(tenantId);
            s.connectedAt = new Date().toISOString();
            s.lastSeenAt = new Date().toISOString();
            if (!shouldUsePgAuth()) {
              syncSessionEncryptionFlags(tenantId, s);
            } else {
              s.authStateSource = 'postgres';
              s.hasStoredCreds = true;
            }
            auditLogger(
              tenantId,
              s.linkedByName || 'WhatsApp Live',
              `Connected live WhatsApp device (${s.phoneNumber})`,
              'whatsapp_session',
              s.id
            );
            storeSaver();

            releaseLock();
            settleInit(s);

            if (sessionOpenHandler) {
              try {
                sessionOpenHandler(tenantId);
              } catch (openErr) {
                console.warn('[WhatsApp] sessionOpenHandler error:', openErr);
              }
            }

            try {
              const groups = await sock.groupFetchAllParticipating();
              if (!isCurrentSocket()) return;
              const stNow = storeGetter();
              let updatedGroups = 0;
              for (const [jid, meta] of Object.entries(groups)) {
                const existingConv = stNow.conversations.find(
                  (cv) => cv.tenantId === tenantId && cv.externalChatId === jid
                );
                if (existingConv) {
                  if (meta.subject) existingConv.subject = meta.subject;
                  existingConv.participantCount = meta.participants?.length || existingConv.participantCount;
                  updatedGroups += 1;
                } else {
                  stNow.conversations.push({
                    id: `cv_live_grp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                    tenantId,
                    externalChatId: jid,
                    type: 'group',
                    subject: meta.subject || 'WhatsApp Group',
                    participantCount: meta.participants?.length || 1,
                    status: 'open',
                    tags: ['WhatsApp Group'],
                    unreadCount: 0,
                    aiEnabled: true,
                    aiPausedByHuman: false,
                    lastMessagePreview: meta.desc?.slice(0, 80) || 'Group synced from WhatsApp',
                    lastMessageAt: new Date(meta.creation ? meta.creation * 1000 : Date.now()).toISOString(),
                  });
                  updatedGroups += 1;
                }
              }
              if (updatedGroups > 0) storeSaver();
            } catch (grpErr) {
              console.warn('[WhatsApp] groupFetchAllParticipating failed:', grpErr);
            }
          }

          if (connection === 'close') {
            if (!isCurrentSocket()) return;
            activeSockets.delete(tenantId);
            const statusCode = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output
              ?.statusCode;
            const errMsg = lastDisconnect?.error instanceof Error ? lastDisconnect.error.message : 'Connection closed';
            const classified = classifyDisconnectReason(statusCode, errMsg);

            releaseLock();

            if (manualDisconnects.has(tenantId)) {
              applySessionState(tenantId, s, 'Disconnected', 'DISCONNECTED', {
                disconnectCode: statusCode,
                disconnectCategory: 'manual_disconnect',
                disconnectReason: 'Disconnected manually by administrator.',
              });
              s.qrPayload = undefined;
              s.qrImageDataUrl = undefined;
              s.pairingCode = undefined;
              s.reconnectAttempts = 0;
              s.lastSeenAt = new Date().toISOString();
              storeSaver();
              settleInit(s);
              return;
            }

            if (classified.kind === 'logged_out') {
              clearPendingReconnectTimer(tenantId);
              restartRequiredCounts.delete(tenantId);
              applySessionState(tenantId, s, 'Disconnected', 'LOGGED_OUT', {
                disconnectCode: statusCode ?? 401,
                disconnectCategory: classified.category,
                disconnectReason: classified.summary,
              });
              s.qrPayload = undefined;
              s.qrImageDataUrl = undefined;
              s.pairingCode = undefined;
              s.reconnectAttempts = 0;
              s.lastError = 'Device logged out from WhatsApp (401). An admin must link again via QR code.';
              s.lastSeenAt = new Date().toISOString();
              auditLogger(tenantId, 'WhatsApp Live', 'WhatsApp device logged out remotely (401)', 'whatsapp_session', s.id);
              storeSaver();
              settleInit(s);
              return;
            }

            if (classified.kind === 'conflict' || classified.kind === 'bad_session' || classified.kind === 'auth_failure') {
              clearPendingReconnectTimer(tenantId);
              restartRequiredCounts.delete(tenantId);
              // NEVER auto-wipe credentials on conflict/bad_session/auth_failure!
              applySessionState(tenantId, s, 'Authentication Failed', classified.kind === 'conflict' ? 'DEGRADED' : 'ERROR', {
                disconnectCode: statusCode,
                disconnectCategory: classified.category,
                disconnectReason: classified.summary,
                degradedReason: classified.kind === 'conflict' ? classified.summary : undefined,
              });
              s.qrPayload = undefined;
              s.qrImageDataUrl = undefined;
              s.pairingCode = undefined;
              s.lastError = `${classified.summary} Existing credentials were preserved; inspect diagnostics or explicitly re-link if needed.`;
              s.lastSeenAt = new Date().toISOString();
              storeSaver();
              settleInit(s);
              return;
            }

            if (classified.kind === 'restart_required') {
              scheduleBoundedReconnect(tenantId, 'restart_required', errMsg, 'restart_required', statusCode);
              const latestS = storeGetter().sessions.find((x) => x.tenantId === tenantId) || s;
              settleInit(latestS);
              return;
            }

            scheduleBoundedReconnect(tenantId, 'transient', errMsg, classified.category, statusCode);
            const latestS = storeGetter().sessions.find((x) => x.tenantId === tenantId) || s;
            settleInit(latestS);
          }
        });

        const syncChatsBatch = async (
          chats: Array<{
            id?: string | null;
            name?: string | null;
            displayName?: string | null;
            unreadCount?: number | null;
            lidJid?: string | null;
            pnJid?: string | null;
            conversationTimestamp?: unknown;
            lastMessageRecvTimestamp?: unknown;
            messages?: Array<{ message?: WAMessage | null }> | null;
          }>,
          messages: WAMessage[],
          source: 'pair_auto' | 'manual_sync'
        ) => {
          const names = getNameCache(tenantId);
          const subjectMap = new Map<string, { subject: string; participantCount?: number; unreadCount?: number }>();
          const combinedMessages: WAMessage[] = [];
          const seenMsgIds = new Set<string>();

          const pushMsg = (m?: WAMessage | null) => {
            if (!m) return;
            const mid = m.key?.id ? `${m.key?.remoteJid || ''}:${m.key.id}` : '';
            if (mid && seenMsgIds.has(mid)) return;
            if (mid) seenMsgIds.add(mid);
            combinedMessages.push(m);
          };

          for (const m of messages || []) pushMsg(m);

          const chatMetaEntries: Array<{
            chatJid: string;
            isGroup: boolean;
            subject: string;
            waName?: string;
            pushName?: string;
            verifiedName?: string;
            phone?: string;
            isLidOnly: boolean;
            unreadCount: number;
            lastMessageAt?: string;
          }> = [];

          for (const ch of chats || []) {
            if (!ch?.id) continue;
            if (ch.lidJid && ch.pnJid) recordLidMapping(tenantId, ch.lidJid, ch.pnJid);
            if (isLidJid(normalizeWaJid(ch.id)) && ch.pnJid) recordLidMapping(tenantId, ch.id, ch.pnJid);
            if (isPhoneJid(normalizeWaJid(ch.id)) && ch.lidJid) recordLidMapping(tenantId, ch.lidJid, ch.id);

            for (const wrapped of ch.messages || []) {
              if (wrapped?.message) pushMsg(wrapped.message);
            }

            if (!isSupportedChatJid(ch.id)) continue;
            const resolved = resolveEffectiveChatJid(tenantId, ch.id);
            const cached =
              names.get(resolved.chatJid) ||
              names.get(normalizeWaJid(ch.id).split(':')[0]) ||
              names.get(ch.id.split(':')[0]);
            const rawName = (ch.displayName || ch.name || '').trim();
            const subject =
              rawName ||
              cached?.waName ||
              cached?.pushName ||
              cached?.verifiedName ||
              resolved.phone ||
              'Unknown Contact';

            subjectMap.set(resolved.chatJid, {
              subject,
              unreadCount: ch.unreadCount || 0,
            });

            const tsRaw = ch.conversationTimestamp ?? ch.lastMessageRecvTimestamp;
            chatMetaEntries.push({
              chatJid: resolved.chatJid,
              isGroup: isGroupJid(resolved.chatJid),
              subject,
              waName: cached?.waName || (rawName ? sanitizeAutoContactName(rawName) || undefined : undefined),
              pushName: cached?.pushName,
              verifiedName: cached?.verifiedName,
              phone: resolved.phone,
              isLidOnly: resolved.isLidOnly,
              unreadCount: ch.unreadCount || 0,
              lastMessageAt: tsRaw ? toIsoTimestamp(tsRaw) : undefined,
            });
          }

          const mapped = await mapWaMessagesToChats(tenantId, combinedMessages, subjectMap, sock, true);
          const presentChatIds = new Set(mapped.map((c) => c.externalChatId));

          // Ensure private chats (and groups) delivered via `chats` / `chats.upsert` also appear even if messages were empty
          for (const entry of chatMetaEntries) {
            if (presentChatIds.has(entry.chatJid)) continue;
            presentChatIds.add(entry.chatJid);
            mapped.push({
              externalChatId: entry.chatJid,
              type: entry.isGroup ? 'group' : 'private',
              subject: entry.isGroup ? entry.subject || 'WhatsApp Group' : entry.subject,
              waName: entry.waName,
              pushName: entry.pushName,
              verifiedName: entry.verifiedName,
              phone: entry.phone,
              isLidOnly: entry.isLidOnly,
              unreadCount: entry.unreadCount,
              allowEmptyChat: true,
              lastMessageAt: entry.lastMessageAt,
              messages: [],
            });
          }

          const st = storeGetter();
          const s = st.sessions.find((x) => x.tenantId === tenantId);
          if (s && ingestHandler && mapped.length > 0) {
            await ingestHandler(tenantId, s, mapped, source);
            storeSaver();
          }
        };

        sock.ev.on('messaging-history.set', async (payload) => {
          const { chats, contacts, messages, lidPnMappings } = payload as unknown as {
            chats?: Array<Record<string, unknown>>;
            contacts?: Array<Record<string, unknown>>;
            messages?: WAMessage[];
            lidPnMappings?: Array<{ lid?: string; pn?: string }>;
          };
          ingestContactsAndLidMappings(tenantId, (contacts || []) as never[], lidPnMappings);
          await syncChatsBatch((chats || []) as never[], messages || [], 'pair_auto');
        });

        sock.ev.on('chats.upsert', async (chats) => {
          await syncChatsBatch((chats || []) as never[], [], 'pair_auto');
        });

        sock.ev.on('messages.upsert', async ({ messages, type }) => {
          if (!isCurrentSocket()) return;
          const tReceived = Date.now();
          const list = messages || [];
          // CRITICAL LATENCY FIX: never block text message delivery on slow media downloads!
          const mapped = await mapWaMessagesToChats(tenantId, list, new Map(), sock, false);
          const tNormalized = Date.now();
          const st = storeGetter();
          const s = st.sessions.find((x) => x.tenantId === tenantId);
          if (s && ingestHandler && mapped.length > 0) {
            await ingestHandler(tenantId, s, mapped, type === 'append' ? 'pair_auto' : 'manual_sync');
            const tAvailable = Date.now();
            for (const chat of mapped) {
              for (const m of chat.messages) {
                recordIncomingLatency(tenantId, {
                  externalMessageId: m.externalMessageId || '',
                  messageType: m.messageType || 'text',
                  hasMedia: Boolean(m.media),
                  tReceived,
                  tNormalized,
                  tResolved: tAvailable,
                  tPersisted: tAvailable,
                  tAvailableInCrm: tAvailable,
                });
              }
            }
            storeSaver();
          }

          // Offload media downloads to isolated bounded background queue
          for (const msg of list) {
            const details = extractMessageDetails(msg);
            const extId = msg.key?.id;
            if (!details?.hasDownloadableMedia || !details.mediaMeta || !extId) continue;
            cacheRetryableIncomingMedia(tenantId, extId, msg, details.mediaMeta.sizeBytes, 0);
            enqueueBackgroundMediaDownload(tenantId, async () => {
              const tMediaStarted = Date.now();
              const dl = await tryDownloadMessageMedia(sock, msg, details.mediaMeta?.sizeBytes, { maxAttempts: 2 });
              if (dl.status === 'available' && dl.buffer && dl.buffer.length > 0) {
                retryableIncomingMedia.delete(`${tenantId}:${extId}`);
                const mediaObj: LiveIncomingHistoryMediaMeta = {
                  ...details.mediaMeta!,
                  buffer: dl.buffer,
                  sizeBytes: details.mediaMeta?.sizeBytes || dl.buffer.length,
                  status: 'available',
                  processingState: 'stored',
                  retryCount: Math.max(0, dl.attempts - 1),
                };
                if (incomingMediaReadyHandler) {
                  await incomingMediaReadyHandler(tenantId, extId, mediaObj);
                }
                recordIncomingLatency(tenantId, {
                  externalMessageId: extId,
                  messageType: details.messageType,
                  hasMedia: true,
                  tReceived,
                  tMediaStarted,
                  tAvailableInCrm: Date.now(),
                });
              } else {
                recordMediaFailure(tenantId);
                if (incomingMediaReadyHandler) {
                  await incomingMediaReadyHandler(tenantId, extId, {
                    ...details.mediaMeta!,
                    buffer: undefined,
                    status: dl.status,
                    processingState: 'download_failed',
                    retryCount: dl.attempts,
                    errorReason: dl.errorReason,
                  });
                }
              }
            });
          }
        });

        sock.ev.on('messages.update', (updates) => {
          if (!isCurrentSocket()) return;
          if (messageUpdateHandler && Array.isArray(updates) && updates.length > 0) {
            try {
              messageUpdateHandler(tenantId, updates);
            } catch (updErr) {
              console.warn('[WhatsApp messages.update]', updErr);
            }
          }
        });

        // Bounded lifetime for init lock so a stalled network never permanently deadlocks the tenant
        lockTimer = setTimeout(() => {
          releaseLock();
        }, initLockTimeoutMs);

        // Return either as soon as initial milestone (QR / open / close) arrives or after httpSettleWaitMs
        const currentSession = await Promise.race([
          initMilestonePromise,
          new Promise<WhatsAppSession>((resolve) => {
            setTimeout(() => resolve(session), httpSettleWaitMs);
          }),
        ]);
        return currentSession;
      } catch (err) {
        releaseLock();
        const msg = err instanceof Error ? err.message : 'Unable to start live WhatsApp socket.';
        session.status = 'Authentication Failed';
        session.lastError = msg;
        session.lastSeenAt = new Date().toISOString();
        storeSaver();
        settleInit(session);
        return session;
      }
    })();

    connectingTenants.add(tenantId);
    inFlightInits.set(tenantId, {
      resetAuth,
      promise: fullInitPromise,
      release: releaseLock,
    });

    return fullInitPromise;
  }

  async function requestLivePairingCode(
    tenantId: string,
    phoneNumber: string
  ): Promise<{ code: string; session: WhatsAppSession }> {
    const digits = phoneNumber.replace(/[^\d]/g, '');
    if (digits.length < 8) {
      throw new Error('Enter your full WhatsApp phone number including country code (e.g. 201001234567).');
    }

    if (pairingRequestsInFlight.has(tenantId)) {
      throw new Error('A pairing code request is already in progress for this business.');
    }

    pairingRequestsInFlight.add(tenantId);
    try {
      const flight = inFlightInits.get(tenantId);
      if (flight) {
        await flight.promise;
      }

      let sock = activeSockets.get(tenantId);
      if (!sock) {
        const authInfo = await inspectAuthSourceAsync(tenantId);
        if (authInfo.status === 'authenticated') {
          throw new Error(
            'Authenticated WhatsApp session already exists. Disconnect or explicitly reset before pairing a new device.'
          );
        }
        await startLiveWhatsAppSession(tenantId, {
          resetAuth: authInfo.status === 'unpaired',
          explicitReset: false,
          reason: 'pairing_code',
        });
        sock = activeSockets.get(tenantId);
      }

      if (!sock) {
        throw new Error('WhatsApp socket failed to initialize. Check network access to web.whatsapp.com.');
      }

      const code = await sock.requestPairingCode(digits);
      const store = storeGetter();
      const session = store.sessions.find((s) => s.tenantId === tenantId)!;
      session.pairingCode = code;
      session.phoneNumber = `+${digits}`;
      applySessionState(tenantId, session, 'QR Required', 'PAIRING');
      session.lastError = undefined;
      session.lastSeenAt = new Date().toISOString();
      storeSaver();
      return { code, session };
    } finally {
      pairingRequestsInFlight.delete(tenantId);
    }
  }

  /**
   * Disconnects a tenant's live WhatsApp socket safely.
   * Defaults to clearAuth = false so existing encrypted credentials are PRESERVED.
   * Pass clearAuth = true ONLY when the user explicitly confirms resetting/unlinking.
   */
  async function disconnectLiveWhatsApp(
    tenantId: string,
    clearAuth = false
  ): Promise<WhatsAppSession | undefined> {
    const run = async (): Promise<WhatsAppSession | undefined> => {
      manualDisconnects.add(tenantId);
      clearPendingReconnectTimer(tenantId);
      restartRequiredCounts.delete(tenantId);

      const flight = inFlightInits.get(tenantId);
      if (flight) {
        flight.release();
      }

      const sock = activeSockets.get(tenantId);
      if (sock) {
        socketEpochs.set(tenantId, (socketEpochs.get(tenantId) || 0) + 1);
        try {
          if (clearAuth && sock.user && sock.logout) {
            await sock.logout().catch(() => undefined);
          }
          closeSocketSafely(sock);
        } catch {
          // ignore close errors
        }
        activeSockets.delete(tenantId);
      }

      if (clearAuth) {
        await clearTenantAuthDir(tenantId);
      }

      const store = storeGetter();
      const session = store.sessions.find((s) => s.tenantId === tenantId);
      if (session) {
        applySessionState(tenantId, session, 'Disconnected', clearAuth ? 'LOGGED_OUT' : 'DISCONNECTED', {
          disconnectCategory: 'manual_disconnect',
          disconnectReason: clearAuth
            ? 'Session explicitly unlinked and credentials cleared by administrator.'
            : 'Socket disconnected safely; encrypted credentials preserved for reconnect.',
        });
        session.qrPayload = undefined;
        session.qrImageDataUrl = undefined;
        session.pairingCode = undefined;
        session.lastError = undefined;
        session.reconnectAttempts = 0;
        session.lastSeenAt = new Date().toISOString();
        if (clearAuth) {
          session.hasStoredCreds = false;
          session.authKeysCount = 0;
        }
        if (!shouldUsePgAuth()) syncSessionEncryptionFlags(tenantId, session);
        storeSaver();
      }
      return session;
    };

    const p = run();
    inFlightDisconnects.set(tenantId, p);
    try {
      return await p;
    } finally {
      if (inFlightDisconnects.get(tenantId) === p) {
        inFlightDisconnects.delete(tenantId);
      }
    }
  }

  async function recoverLiveWhatsAppSessions(): Promise<BootRecoveryEntry[]> {
    const store = storeGetter();
    const results: BootRecoveryEntry[] = [];
    const toRestore: string[] = [];

    for (const s of store.sessions) {
      if (isLiveSocketConnected(s.tenantId)) {
        const authInfo = syncSessionEncryptionFlags(s.tenantId, s);
        results.push({
          tenantId: s.tenantId,
          authStatus: authInfo.status,
          action: 'already_connected',
          status: s.status,
        });
        continue;
      }

      const authInfo = shouldUsePgAuth()
        ? (() => {
            // Checked below asynchronously
            return null;
          })()
        : syncSessionEncryptionFlags(s.tenantId, s);
      const pgInspect = shouldUsePgAuth()
        ? await inspectPostgresAuthState(s.tenantId, deps.encryptionKey)
        : null;
      const effectiveAuthInfo = pgInspect
        ? {
            status: (pgInspect.state === 'plaintext_unmigrated'
              ? 'encryption_key_missing'
              : pgInspect.state) as AuthStateStatus,
            credentialsEncrypted: pgInspect.credentialsEncrypted,
            credentialEncryptionStatus: (pgInspect.credentialsEncrypted
              ? 'encrypted'
              : pgInspect.state === 'encryption_key_missing'
                ? 'key_missing'
                : 'invalid') as WhatsAppSession['credentialEncryptionStatus'],
            error: pgInspect.error,
          }
        : authInfo!;
      if (pgInspect) {
        s.credentialsEncrypted = effectiveAuthInfo.credentialsEncrypted;
        s.credentialEncryptionStatus = effectiveAuthInfo.credentialEncryptionStatus;
      }
      const authStatus = effectiveAuthInfo.status;

      if (authStatus === 'authenticated') {
        // Never leave persisted Connected when no live socket exists yet
        s.status = 'Reconnecting';
        s.qrPayload = undefined;
        s.qrImageDataUrl = undefined;
        s.pairingCode = undefined;
        s.lastError = undefined;
        s.isLiveSession = true;
        s.lastSeenAt = new Date().toISOString();
        toRestore.push(s.tenantId);
        results.push({
          tenantId: s.tenantId,
          authStatus,
          action: 'recovered',
          status: 'Reconnecting',
        });
      } else if (authStatus === 'encryption_key_missing' || authStatus === 'invalid') {
        // Handle missing encryption key or corrupted credentials safely without deleting them automatically
        s.status = 'Authentication Failed';
        s.qrPayload = undefined;
        s.qrImageDataUrl = undefined;
        s.pairingCode = undefined;
        s.lastError =
          effectiveAuthInfo.error ||
          (authStatus === 'encryption_key_missing'
            ? 'WA_AUTH_ENCRYPTION_KEY is required to decrypt stored WhatsApp credentials.'
            : 'Stored WhatsApp credentials are invalid or corrupted. Explicit reset required.');
        s.lastSeenAt = new Date().toISOString();
        results.push({
          tenantId: s.tenantId,
          authStatus,
          action: 'reconciled_auth_failed',
          status: 'Authentication Failed',
        });
      } else {
        // missing or unpaired pre-restart credentials: reconcile honestly to Disconnected (never Connected!)
        const wasSupposedlyActive =
          s.status === 'Connected' || s.status === 'Reconnecting' || s.status === 'Connecting';
        s.status = 'Disconnected';
        s.qrPayload = undefined;
        s.qrImageDataUrl = undefined;
        s.pairingCode = undefined;
        if (wasSupposedlyActive && s.isLiveSession) {
          s.lastError = 'Saved WhatsApp credentials missing after server restart. Please link again via QR code.';
        }
        s.lastSeenAt = new Date().toISOString();
        results.push({
          tenantId: s.tenantId,
          authStatus,
          action: 'reconciled_disconnected',
          status: 'Disconnected',
        });
      }
    }

    storeSaver();

    // Restore authenticated sessions concurrently (isolated per tenantId) without deleting auth credentials
    await Promise.all(
      toRestore.map((tid) =>
        startLiveWhatsAppSession(tid, {
          resetAuth: false,
          explicitReset: false,
          reason: 'boot_recovery',
        }).catch(() => undefined)
      )
    );

    return results;
  }

  async function getAuthStateStatusAsync(tenantId: string): Promise<AuthStateStatus> {
    return (await inspectAuthSourceAsync(tenantId)).status;
  }

  async function getSessionDiagnostics(tenantId: string, queueStats?: {
    depth: number;
    oldestPendingAgeMs: number | null;
    processingCount: number;
    failedCount: number;
    uncertainCount: number;
  }, lastGlobalDbError?: string | null) {
    const authInfo = await inspectAuthSourceAsync(tenantId);
    const liveConnected = isLiveSocketConnected(tenantId);
    const store = storeGetter();
    const session = store.sessions.find((s) => s.tenantId === tenantId);
    const health = getTenantHealthSnapshot(tenantId, queueStats, lastGlobalDbError);

    return {
      ...health,
      liveSocketPresent: activeSockets.has(tenantId),
      liveSocketConnected: liveConnected,
      initializing: isSessionInitializing(tenantId),
      sessionStatus: session?.status || 'Disconnected',
      phoneNumber: session?.phoneNumber || null,
      connectedAt: session?.connectedAt || null,
      credentials: {
        source: authInfo.source,
        state: authInfo.status,
        encrypted: authInfo.credentialsEncrypted,
        encryptionStatus: authInfo.credentialEncryptionStatus,
        hasStoredCreds: authInfo.hasCreds,
        storedKeyCount: authInfo.keyCount,
        error: authInfo.error || null,
      },
      architecture: {
        runtime: 'Google Cloud Run + Cloud SQL PostgreSQL',
        inMemorySocketDurableAcrossScaleOut: false,
        note: 'PostgreSQL persists encrypted credentials and outgoing queues, not live WebSocket TCP connections. Use min-instances=1, max-instances=1 or a dedicated persistent single-worker service for WhatsApp sockets.',
      },
    };
  }

  async function runSafeRecovery(tenantId: string): Promise<{
    action: 'already_connected' | 'reconnected' | 'requires_relink' | 'error';
    message: string;
    credentialsPreserved: true;
    diagnostics: Awaited<ReturnType<typeof getSessionDiagnostics>>;
  }> {
    if (isLiveSocketConnected(tenantId)) {
      return {
        action: 'already_connected',
        message: 'Live WhatsApp socket is already connected.',
        credentialsPreserved: true,
        diagnostics: await getSessionDiagnostics(tenantId),
      };
    }

    const authInfo = await inspectAuthSourceAsync(tenantId);
    if (authInfo.status === 'missing' || authInfo.status === 'unpaired') {
      return {
        action: 'requires_relink',
        message:
          'No authenticated WhatsApp credentials exist in storage. Link the device via QR code or pairing code.',
        credentialsPreserved: true,
        diagnostics: await getSessionDiagnostics(tenantId),
      };
    }

    if (authInfo.status === 'encryption_key_missing' || authInfo.status === 'invalid') {
      return {
        action: 'error',
        message: authInfo.error || 'Stored credentials cannot be decrypted. Explicit confirmation required before resetting.',
        credentialsPreserved: true,
        diagnostics: await getSessionDiagnostics(tenantId),
      };
    }

    const session = await startLiveWhatsAppSession(tenantId, {
      resetAuth: false,
      explicitReset: false,
      reason: 'reconnect',
    });

    const connected = isLiveSocketConnected(tenantId);
    return {
      action: connected ? 'reconnected' : 'requires_relink',
      message: connected
        ? 'Safe reconnection succeeded using existing encrypted credentials.'
        : session.lastError || 'Reconnection attempt started while preserving existing credentials.',
      credentialsPreserved: true,
      diagnostics: await getSessionDiagnostics(tenantId),
    };
  }

  async function sendLiveWhatsAppSpecialMessage(
    tenantId: string,
    externalChatId: string,
    payload: OutgoingMediaSocketPayload
  ): Promise<SendLiveMessageResult> {
    const sock = activeSockets.get(tenantId);
    if (!sock || !sock.user || !sock.user.id) {
      return {
        sent: false,
        status: 'failed',
        outcome: 'pre_send_failed',
        retryable: true,
        errorCode: 'NOT_CONNECTED',
        error: 'WhatsApp socket is not connected. Reconnect the company WhatsApp session first.',
      };
    }
    if (!externalChatId?.trim()) {
      return {
        sent: false,
        status: 'failed',
        outcome: 'definitive_failed',
        retryable: false,
        errorCode: 'NO_CHAT_ID',
        error: 'Conversation is missing a valid WhatsApp chat JID.',
      };
    }
    try {
      const result = await sock.sendMessage(externalChatId, payload);
      const msgId = result?.key?.id || undefined;
      if (!msgId) {
        return {
          sent: false,
          status: 'failed',
          outcome: 'uncertain',
          retryable: false,
          errorCode: 'SEND_FAILED',
          error: 'WhatsApp socket did not return a message ID for the special payload.',
        };
      }
      return { sent: true, status: 'sent', outcome: 'sent', retryable: false, messageId: msgId };
    } catch (err) {
      return {
        sent: false,
        status: 'failed',
        outcome: 'definitive_failed',
        retryable: true,
        errorCode: 'SEND_FAILED',
        error: err instanceof Error ? err.message : 'Failed to send WhatsApp payload.',
      };
    }
  }

  function disposeAll() {
    if (ownershipTimer) {
      clearInterval(ownershipTimer);
      ownershipTimer = null;
    }
    for (const timer of reconnectTimers.values()) {
      clearTimeout(timer);
    }
    reconnectTimers.clear();
    for (const [tid, sock] of activeSockets.entries()) {
      socketEpochs.set(tid, (socketEpochs.get(tid) || 0) + 1);
      try {
        // Safe SIGTERM close: NEVER call sock.logout() or delete credentials!
        sock.ev.removeAllListeners();
        sock.end();
      } catch {
        // ignore
      }
      activeSockets.delete(tid);
      const s = storeGetter().sessions.find((x) => x.tenantId === tid);
      if (s && s.status === 'Connected') {
        applySessionState(tid, s, 'Disconnected', 'DISCONNECTED', {
          disconnectCategory: 'shutdown',
          disconnectReason: 'Server instance shutting down gracefully (SIGTERM). Credentials preserved.',
        });
      }
    }
    for (const flight of inFlightInits.values()) {
      try {
        flight.release();
      } catch {
        // ignore
      }
    }
    inFlightInits.clear();
    connectingTenants.clear();
    pairingRequestsInFlight.clear();
  }

  return {
    registerLiveIngestHandler,
    registerMessageUpdateHandler,
    registerSessionOpenHandler,
    registerIncomingMediaReadyHandler,
    registerMediaBufferResolver,
    fetchContactProfilePictureUrl,
    getAuthStateStatus,
    getAuthStateStatusAsync,
    getSessionDiagnostics,
    runSafeRecovery,
    isLiveSocketConnected,
    isSessionInitializing,
    reconcileSessionStatus,
    sendLiveWhatsAppMessage,
    sendLiveWhatsAppSpecialMessage,
    startLiveWhatsAppSession,
    requestLivePairingCode,
    disconnectLiveWhatsApp,
    recoverLiveWhatsAppSessions,
    retryIncomingMediaDownload,
    disposeAll,
  };
}

const defaultManager = createWhatsAppManager();

export const registerLiveIngestHandler = defaultManager.registerLiveIngestHandler;
export const registerMessageUpdateHandler = defaultManager.registerMessageUpdateHandler;
export const registerSessionOpenHandler = defaultManager.registerSessionOpenHandler;
export const registerIncomingMediaReadyHandler = defaultManager.registerIncomingMediaReadyHandler;
export const registerMediaBufferResolver = defaultManager.registerMediaBufferResolver;
export const fetchContactProfilePictureUrl = defaultManager.fetchContactProfilePictureUrl;
export const getAuthStateStatus = defaultManager.getAuthStateStatus;
export const getAuthStateStatusAsync = defaultManager.getAuthStateStatusAsync;
export const getSessionDiagnostics = defaultManager.getSessionDiagnostics;
export const runSafeRecovery = defaultManager.runSafeRecovery;
export const isLiveSocketConnected = defaultManager.isLiveSocketConnected;
export const isSessionInitializing = defaultManager.isSessionInitializing;
export const reconcileSessionStatus = defaultManager.reconcileSessionStatus;
export const sendLiveWhatsAppMessage = defaultManager.sendLiveWhatsAppMessage;
export const sendLiveWhatsAppSpecialMessage = defaultManager.sendLiveWhatsAppSpecialMessage;
export const startLiveWhatsAppSession = defaultManager.startLiveWhatsAppSession;
export const requestLivePairingCode = defaultManager.requestLivePairingCode;
export const disconnectLiveWhatsApp = defaultManager.disconnectLiveWhatsApp;
export const recoverLiveWhatsAppSessions = defaultManager.recoverLiveWhatsAppSessions;
export const retryIncomingMediaDownload = defaultManager.retryIncomingMediaDownload;
export const disposeAllWhatsAppSockets = defaultManager.disposeAll;
export { markOutgoingStage };
