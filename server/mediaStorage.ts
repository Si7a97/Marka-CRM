import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { MediaAssetRecord, MessageType } from '../src/types.ts';
import { resolvePersistencePaths } from './persistence.ts';

export const MEDIA_SIZE_LIMITS: Record<'image' | 'video' | 'audio' | 'voice' | 'document', number> = {
  image: 10 * 1024 * 1024, // 10 MB
  audio: 16 * 1024 * 1024, // 16 MB
  voice: 16 * 1024 * 1024, // 16 MB
  video: 25 * 1024 * 1024, // 25 MB
  document: 25 * 1024 * 1024, // 25 MB
};

const MIME_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/3gpp': '3gp',
  'video/quicktime': 'mov',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/webm': 'webm',
  'audio/flac': 'flac',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/zip': 'zip',
};

const BLOCKED_EXTENSIONS = new Set([
  'html', 'htm', 'svg', 'xhtml', 'js', 'mjs', 'cjs', 'php', 'exe', 'bat', 'cmd', 'sh', 'ps1', 'dll', 'scr',
]);

export function sanitizeOriginalFileName(raw?: string): string | undefined {
  if (!raw) return undefined;
  const base = path.basename(raw).replace(/[\u0000-\u001F\u007F<>:"/\\|?*]+/g, '_').trim();
  if (!base) return undefined;
  return base.slice(0, 140);
}

export function normalizeMimeType(raw?: string): string {
  if (!raw) return 'application/octet-stream';
  return raw.split(';')[0].trim().toLowerCase();
}

export function classifyMessageTypeFromMime(
  mimeType: string,
  options?: boolean | { isVoiceNote?: boolean; isSticker?: boolean }
): MessageType {
  const isVoiceNote = typeof options === 'boolean' ? options : Boolean(options?.isVoiceNote);
  const isSticker = typeof options === 'object' && Boolean(options?.isSticker);
  const m = normalizeMimeType(mimeType);
  if (isSticker && m === 'image/webp') return 'sticker';
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return isVoiceNote ? 'voice' : 'audio';
  return 'document';
}

export function isAllowedMediaMime(mimeType: string, fileName?: string): boolean {
  const m = normalizeMimeType(mimeType);
  if (!MIME_TO_EXT[m]) return false;
  if (fileName) {
    const ext = path.extname(fileName).replace(/^\./, '').toLowerCase();
    if (ext && BLOCKED_EXTENSIONS.has(ext)) return false;
  }
  return true;
}

export function detectImageMagicFormat(buf: Buffer): 'png' | 'jpeg' | 'webp' | 'gif' | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return 'webp';
  }
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'gif';
  return null;
}

export function isAnimatedWebpBuffer(buf: Buffer): boolean {
  return (
    buf.length >= 21 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP' &&
    buf.toString('ascii', 12, 16) === 'VP8X' &&
    (buf[20] & 0x02) !== 0
  );
}

export function detectBufferMagicOk(buf: Buffer, mimeType: string): boolean {
  const m = normalizeMimeType(mimeType);
  if (m.startsWith('image/')) {
    const detected = detectImageMagicFormat(buf);
    if (!detected) return false;
    if (m === 'image/png' && detected !== 'png') return false;
    if ((m === 'image/jpeg' || m === 'image/jpg') && detected !== 'jpeg') return false;
    if (m === 'image/webp' && detected !== 'webp') return false;
    if (m === 'image/gif' && detected !== 'gif') return false;
    return true;
  }
  if (m === 'application/pdf') {
    return buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === '%PDF';
  }
  if (m === 'audio/ogg' || m === 'audio/opus') {
    return buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === 'OggS';
  }
  // Allow other allowlisted binary media (mp4, mp3, webm, docx, etc.) if non-empty and not HTML/script
  const head = buf.subarray(0, Math.min(buf.length, 64)).toString('utf-8').trimStart().toLowerCase();
  if (head.startsWith('<!doctype html') || head.startsWith('<html') || head.startsWith('<script') || head.startsWith('<svg')) {
    return false;
  }
  return buf.length > 0;
}

export function createMediaStorage(overrideMediaDir?: string) {
  const baseDir = overrideMediaDir
    ? path.resolve(overrideMediaDir)
    : resolvePersistencePaths().mediaDir;

  function ensureTenantDir(tenantId: string): string {
    const safeTenant = tenantId.replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeTenant) throw new Error('Invalid tenant ID for media storage.');
    const resolved = path.resolve(baseDir, safeTenant);
    if (!resolved.startsWith(baseDir + path.sep)) {
      throw new Error('Invalid media tenant path.');
    }
    if (!fs.existsSync(resolved)) {
      fs.mkdirSync(resolved, { recursive: true });
    }
    return resolved;
  }

  function resolveAssetFile(tenantId: string, storageKey: string): string {
    const safeTenant = tenantId.replace(/[^a-zA-Z0-9_-]/g, '');
    const safeKey = path.basename(storageKey);
    if (!safeTenant || !/^[a-zA-Z0-9_-]+\.[a-z0-9]{1,8}$/i.test(safeKey)) {
      throw new Error('Invalid media storage key.');
    }
    const tenantDir = path.resolve(baseDir, safeTenant);
    const resolved = path.resolve(tenantDir, safeKey);
    if (!resolved.startsWith(tenantDir + path.sep)) {
      throw new Error('Media path traversal rejected.');
    }
    return resolved;
  }

  function prepareValidatedAsset(input: {
    tenantId: string;
    buffer: Buffer;
    mimeType: string;
    originalFileName?: string;
    kind: MediaAssetRecord['kind'];
    conversationId?: string;
    contactId?: string;
    messageId?: string;
    validateStrict?: boolean;
  }): { asset: MediaAssetRecord; normalizedMime: string; ext: string } {
    const fullMime = input.mimeType?.trim() || 'application/octet-stream';
    const mime = normalizeMimeType(fullMime);
    const cleanFileName = sanitizeOriginalFileName(input.originalFileName);
    const ext = MIME_TO_EXT[mime] || 'bin';

    if (!input.buffer || input.buffer.length === 0) {
      throw new Error('Media file is empty.');
    }

    if (input.validateStrict !== false) {
      if (!isAllowedMediaMime(mime, cleanFileName)) {
        throw new Error(`Unsupported or blocked media MIME type: ${mime}`);
      }
      if (!detectBufferMagicOk(input.buffer, mime)) {
        throw new Error('Uploaded file content does not match the declared media format.');
      }
    }

    const msgType = classifyMessageTypeFromMime(mime);
    const limit =
      MEDIA_SIZE_LIMITS[
        msgType === 'image' || msgType === 'video' || msgType === 'audio' || msgType === 'voice'
          ? msgType
          : 'document'
      ];
    if (input.buffer.length > limit) {
      throw new Error(`Media file exceeds maximum allowed size (${Math.round(limit / (1024 * 1024))} MB).`);
    }

    const id = `med_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
    const storageKey = `${id}.${ext}`;
    const sha256 = crypto.createHash('sha256').update(input.buffer).digest('hex');

    return {
      asset: {
        id,
        tenantId: input.tenantId,
        kind: input.kind,
        storageKey,
        mimeType: fullMime.toLowerCase().startsWith('audio/ogg') && fullMime.includes('opus') ? 'audio/ogg; codecs=opus' : mime,
        fileName: cleanFileName || `${id}.${ext}`,
        sizeBytes: input.buffer.length,
        sha256,
        conversationId: input.conversationId,
        contactId: input.contactId,
        messageId: input.messageId,
        createdAt: new Date().toISOString(),
      },
      normalizedMime: mime,
      ext,
    };
  }

  function saveBuffer(input: {
    tenantId: string;
    buffer: Buffer;
    mimeType: string;
    originalFileName?: string;
    kind: MediaAssetRecord['kind'];
    conversationId?: string;
    contactId?: string;
    messageId?: string;
    validateStrict?: boolean;
    persistToDisk?: boolean;
  }): MediaAssetRecord {
    const { asset } = prepareValidatedAsset(input);

    if (input.persistToDisk !== false) {
      const tenantDir = ensureTenantDir(input.tenantId);
      const targetPath = path.resolve(tenantDir, asset.storageKey);
      if (!targetPath.startsWith(tenantDir + path.sep)) {
        throw new Error('Media path traversal rejected.');
      }
      const tmpPath = `${targetPath}.tmp`;
      fs.writeFileSync(tmpPath, input.buffer);
      fs.renameSync(tmpPath, targetPath);
    }

    return asset;
  }

  function readBuffer(asset: MediaAssetRecord): Buffer | null {
    try {
      const targetPath = resolveAssetFile(asset.tenantId, asset.storageKey);
      if (!fs.existsSync(targetPath)) return null;
      return fs.readFileSync(targetPath);
    } catch {
      return null;
    }
  }

  function getFilePath(asset: MediaAssetRecord): string | null {
    try {
      const targetPath = resolveAssetFile(asset.tenantId, asset.storageKey);
      return fs.existsSync(targetPath) ? targetPath : null;
    } catch {
      return null;
    }
  }

  function deleteAsset(asset: MediaAssetRecord): void {
    try {
      const targetPath = resolveAssetFile(asset.tenantId, asset.storageKey);
      if (fs.existsSync(targetPath)) {
        fs.unlinkSync(targetPath);
      }
    } catch {
      // ignore cleanup failures
    }
  }

  return {
    baseDir,
    prepareValidatedAsset,
    saveBuffer,
    readBuffer,
    getFilePath,
    deleteAsset,
  };
}

export type MediaStorage = ReturnType<typeof createMediaStorage>;
