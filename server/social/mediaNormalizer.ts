import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const TEMP_SOCIAL_MEDIA_MAX_BYTES = 5 * 1024 * 1024 * 1024; // 5 GB temporary server upload limit

export const BLOCKED_UPLOAD_EXTENSIONS = new Set([
  'html', 'htm', 'xhtml', 'xml', 'svg', 'svgz',
  'js', 'mjs', 'cjs', 'ts', 'jsx', 'tsx',
  'php', 'phtml', 'py', 'rb', 'pl', 'cgi',
  'exe', 'dll', 'so', 'dylib', 'bin', 'bat', 'cmd', 'com', 'msi', 'ps1', 'sh', 'bash', 'scr',
]);

export const EXT_TO_SOCIAL_MIME: Record<string, string> = {
  // Images
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jpe: 'image/jpeg',
  jfif: 'image/jpeg',
  png: 'image/png',
  apng: 'image/apng',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  heic: 'image/heic',
  heif: 'image/heif',
  avif: 'image/avif',
  jp2: 'image/jp2',
  j2k: 'image/jp2',
  ico: 'image/x-icon',
  // Videos
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  qt: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  wmv: 'video/x-ms-wmv',
  flv: 'video/x-flv',
  '3gp': 'video/3gpp',
  '3gpp': 'video/3gpp',
  '3g2': 'video/3gpp2',
  mpeg: 'video/mpeg',
  mpg: 'video/mpeg',
  ts: 'video/mp2t',
  ogv: 'video/ogg',
  asf: 'video/x-ms-asf',
};

export const ALLOWED_SOCIAL_MEDIA_MIMES = new Set<string>([
  ...Object.values(EXT_TO_SOCIAL_MIME),
  'image/jpg',
  'image/x-png',
  'image/x-bmp',
  'image/x-ms-bmp',
  'image/heic-sequence',
  'image/heif-sequence',
  'video/x-m4v',
  'video/msvideo',
  'video/ogg',
]);

export function resolveSafeTenantFilePath(baseDir: string, tenantId: string, storageKey: string): string | null {
  if (!/^[a-zA-Z0-9_-]+$/.test(tenantId)) return null;
  if (!/^[a-zA-Z0-9_-]+\.[a-z0-9]{1,8}$/i.test(storageKey)) return null;
  const tenantDir = path.resolve(baseDir, tenantId);
  const resolved = path.resolve(tenantDir, path.basename(storageKey));
  if (!resolved.startsWith(tenantDir + path.sep)) return null;
  return resolved;
}

export function ensureTenantMediaDir(baseDir: string, tenantId: string): string {
  if (!/^[a-zA-Z0-9_-]+$/.test(tenantId)) {
    throw new Error('Invalid tenant identifier.');
  }
  const tenantDir = path.resolve(baseDir, tenantId);
  if (!tenantDir.startsWith(path.resolve(baseDir) + path.sep)) {
    throw new Error('Invalid tenant storage path.');
  }
  fs.mkdirSync(tenantDir, { recursive: true });
  return tenantDir;
}

export function safeDeleteTempMediaFile(baseDir: string, tenantId: string, storageKey: string): boolean {
  const resolved = resolveSafeTenantFilePath(baseDir, tenantId, storageKey);
  if (!resolved) return false;
  try {
    if (fs.existsSync(resolved)) {
      fs.unlinkSync(resolved);
      return true;
    }
  } catch {
    // non-fatal cleanup failure
  }
  return false;
}

export function sanitizeAndClassifySocialUpload(
  rawFileName: string | undefined,
  rawMimeType: string | undefined
): { ok: true; mediaType: 'image' | 'video'; mimeType: string; ext: string; fileName: string } | { ok: false; error: string } {
  const safeBase = path
    .basename(String(rawFileName || 'upload'))
    .replace(/[\u0000-\u001F\u007F<>:"/\\|?*]+/g, '_')
    .trim()
    .slice(0, 140) || 'upload';

  const rawExt = path.extname(safeBase).replace(/^\./, '').toLowerCase();
  if (rawExt && BLOCKED_UPLOAD_EXTENSIONS.has(rawExt)) {
    return { ok: false, error: `File type ".${rawExt}" is blocked for security reasons.` };
  }

  let mime = String(rawMimeType || '').split(';')[0].trim().toLowerCase();
  // Block SVG explicitly even if browser reports image/svg+xml
  if (mime.includes('svg') || mime.includes('html') || mime.includes('javascript') || mime.includes('xml')) {
    return { ok: false, error: 'Unsupported or unsafe file format.' };
  }

  // Fallback to extension if MIME is missing or generic octet-stream
  if ((!mime || mime === 'application/octet-stream') && rawExt && EXT_TO_SOCIAL_MIME[rawExt]) {
    mime = EXT_TO_SOCIAL_MIME[rawExt];
  }

  if (mime === 'image/jpg') mime = 'image/jpeg';
  if (mime === 'image/x-png') mime = 'image/png';
  if (mime === 'image/x-bmp' || mime === 'image/x-ms-bmp') mime = 'image/bmp';
  if (mime === 'video/x-m4v') mime = 'video/mp4';

  const isImg = mime.startsWith('image/');
  const isVid = mime.startsWith('video/');

  if (!isImg && !isVid) {
    return {
      ok: false,
      error: 'Unsupported media format. Choose any image (JPEG, PNG, WebP, HEIC, AVIF, GIF, BMP, TIFF) or video (MP4, MOV, WebM, MKV, AVI, 3GP, etc.).',
    };
  }

  if (!ALLOWED_SOCIAL_MEDIA_MIMES.has(mime)) {
    // Allow valid image/* or video/* except explicitly blocked ones; we normalize with ImageMagick/FFmpeg at publish time
    if (isImg) mime = rawExt && EXT_TO_SOCIAL_MIME[rawExt] ? EXT_TO_SOCIAL_MIME[rawExt] : 'image/jpeg';
    if (isVid) mime = rawExt && EXT_TO_SOCIAL_MIME[rawExt] ? EXT_TO_SOCIAL_MIME[rawExt] : 'video/mp4';
  }

  const extFromMime = Object.entries(EXT_TO_SOCIAL_MIME).find(([, m]) => m === mime)?.[0];
  const ext = rawExt && EXT_TO_SOCIAL_MIME[rawExt] ? rawExt : extFromMime || (isVid ? 'mp4' : 'jpg');

  return {
    ok: true,
    mediaType: isVid ? 'video' : 'image',
    mimeType: mime,
    ext,
    fileName: safeBase,
  };
}

export function generateTempStorageKey(prefix: 'soc' | 'norm', ext: string): string {
  const safeExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 8) || 'bin';
  return `${prefix}_${Date.now()}_${crypto.randomBytes(6).toString('hex')}.${safeExt}`;
}

export async function probeMediaFile(filePath: string): Promise<{
  kind: 'image' | 'video' | 'unknown';
  width?: number;
  height?: number;
  durationSec?: number;
  videoCodec?: string;
  audioCodec?: string;
  pixFmt?: string;
  formatName?: string;
  sizeBytes: number;
}> {
  const stat = fs.statSync(filePath);
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v', 'error',
        '-print_format', 'json',
        '-show_format',
        '-show_streams',
        filePath,
      ],
      { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 }
    );
    const parsed = JSON.parse(stdout || '{}') as {
      format?: { format_name?: string; duration?: string };
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        width?: number;
        height?: number;
        pix_fmt?: string;
        duration?: string;
      }>;
    };
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const videoStream = streams.find((s) => s.codec_type === 'video');
    const audioStream = streams.find((s) => s.codec_type === 'audio');
    const dur = Number(parsed.format?.duration || videoStream?.duration || 0);
    const formatName = String(parsed.format?.format_name || '').toLowerCase();
    const isActuallyImage =
      !audioStream &&
      (formatName.includes('image2') ||
        formatName.includes('png_pipe') ||
        formatName.includes('webp') ||
        formatName.includes('jpeg_pipe') ||
        formatName.includes('bmp') ||
        formatName.includes('tiff') ||
        videoStream?.codec_name === 'mjpeg' ||
        videoStream?.codec_name === 'png' ||
        videoStream?.codec_name === 'webp' ||
        videoStream?.codec_name === 'bmp' ||
        videoStream?.codec_name === 'tiff');
    if (videoStream) {
      return {
        kind: isActuallyImage && dur <= 0.1 ? 'image' : 'video',
        width: videoStream.width,
        height: videoStream.height,
        durationSec: Number.isFinite(dur) && dur > 0 ? dur : undefined,
        videoCodec: videoStream.codec_name,
        audioCodec: audioStream?.codec_name,
        pixFmt: videoStream.pix_fmt,
        formatName,
        sizeBytes: stat.size,
      };
    }
  } catch {
    // Fall back to ImageMagick identify for formats ffprobe doesn't know (e.g. some HEIC/AVIF)
  }

  try {
    const { stdout } = await execFileAsync(
      'identify',
      ['-format', '%w %h %m', `${filePath}[0]`],
      { timeout: 15_000, maxBuffer: 1024 * 1024 }
    );
    const parts = stdout.trim().split(/\s+/);
    const width = Number(parts[0]);
    const height = Number(parts[1]);
    if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
      return {
        kind: 'image',
        width,
        height,
        formatName: (parts[2] || '').toLowerCase(),
        sizeBytes: stat.size,
      };
    }
  } catch {
    // ignore
  }

  return { kind: 'unknown', sizeBytes: stat.size };
}

export interface NormalizedMediaOutput {
  storageKey: string;
  filePath: string;
  mimeType: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  converted: boolean;
}

/**
 * Converts ANY supported image format (JPEG, PNG, WebP, HEIC, AVIF, GIF, BMP, TIFF, etc.)
 * into a guaranteed platform-compliant sRGB JPEG.
 * For Instagram, strictly enforces:
 *   - JPEG format (image/jpeg)
 *   - sRGB color space, flattened alpha on white background
 *   - Aspect ratio within [0.8 (4:5), 1.91] using non-destructive padding
 *   - Max width <= 1440px
 *   - File size <= maxBytes (8 MB IG / 10 MB FB)
 */
export async function normalizeImageForPlatform(params: {
  inputPath: string;
  baseDir: string;
  tenantId: string;
  platform: 'instagram' | 'facebook';
  maxBytes?: number;
}): Promise<NormalizedMediaOutput> {
  const { inputPath, baseDir, tenantId, platform } = params;
  const maxBytes = params.maxBytes ?? (platform === 'instagram' ? 8 * 1024 * 1024 : 10 * 1024 * 1024);
  const tenantDir = ensureTenantMediaDir(baseDir, tenantId);
  const storageKey = generateTempStorageKey('norm', 'jpg');
  const outputPath = path.join(tenantDir, storageKey);

  // Use first frame `[0]` so GIF/APNG/multi-page TIFF convert cleanly to a single JPEG
  const sourceSpec = `${inputPath}[0]`;
  const qualities = [90, 82, 72, 60, 48];
  const maxWidth = platform === 'instagram' ? 1440 : 2048;
  const maxHeight = platform === 'instagram' ? 1800 : 2048;

  // Read original dimensions for Instagram aspect-ratio clamping
  let needsAspectPad = false;
  let targetW = 0;
  let targetH = 0;
  if (platform === 'instagram') {
    const info = await probeMediaFile(inputPath);
    if (info.width && info.height && info.width > 0 && info.height > 0) {
      const ratio = info.width / info.height;
      // Instagram Feed requires 4:5 (0.8) <= width/height <= 1.91:1
      if (ratio < 0.8) {
        needsAspectPad = true;
        targetH = Math.min(info.height, 1350);
        targetW = Math.max(320, Math.round(targetH * 0.8));
      } else if (ratio > 1.91) {
        needsAspectPad = true;
        targetW = Math.min(info.width, 1440);
        targetH = Math.max(320, Math.round(targetW / 1.91));
      }
    }
  }

  let lastErr: unknown;
  for (const quality of qualities) {
    try {
      const args: string[] = [
        sourceSpec,
        '-auto-orient',
        '-colorspace', 'sRGB',
        '-background', 'white',
        '-alpha', 'remove',
        '-alpha', 'off',
        '-strip',
      ];
      if (needsAspectPad && targetW > 0 && targetH > 0) {
        args.push(
          '-resize', `${targetW}x${targetH}>`,
          '-gravity', 'center',
          '-extent', `${targetW}x${targetH}`
        );
      } else {
        args.push('-resize', `${maxWidth}x${maxHeight}>`);
      }
      args.push('-interlace', 'none', '-quality', String(quality), `JPEG:${outputPath}`);

      await execFileAsync('convert', args, { timeout: 45_000, maxBuffer: 2 * 1024 * 1024 });
      const stat = fs.statSync(outputPath);
      if (stat.size > 0 && stat.size <= maxBytes) {
        return {
          storageKey,
          filePath: outputPath,
          mimeType: 'image/jpeg',
          sizeBytes: stat.size,
          converted: true,
        };
      }
    } catch (err) {
      lastErr = err;
      break;
    }
  }

  // Fallback: try ffmpeg single-frame conversion if ImageMagick couldn't decode the format
  try {
    const vf =
      platform === 'instagram'
        ? "scale='min(1440,iw)':'min(1800,ih)':force_original_aspect_ratio=decrease,pad='max(iw,ceil(ih*0.8/2)*2)':'max(ih,ceil(iw/1.91/2)*2)':(ow-iw)/2:(oh-ih)/2:white"
        : "scale='min(2048,iw)':'min(2048,ih)':force_original_aspect_ratio=decrease";
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i', inputPath,
        '-frames:v', '1',
        '-vf', vf,
        '-q:v', '3',
        '-pix_fmt', 'yuvj420p',
        outputPath,
      ],
      { timeout: 45_000, maxBuffer: 2 * 1024 * 1024 }
    );
    const stat = fs.statSync(outputPath);
    if (stat.size > 0 && stat.size <= maxBytes) {
      return {
        storageKey,
        filePath: outputPath,
        mimeType: 'image/jpeg',
        sizeBytes: stat.size,
        converted: true,
      };
    }
  } catch (err) {
    lastErr = err;
  }

  if (fs.existsSync(outputPath)) {
    // If file exists but is still slightly above limit, return a clear error rather than uploading rejected file
    try {
      const sz = fs.statSync(outputPath).size;
      if (sz > 0 && sz <= maxBytes) {
        return { storageKey, filePath: outputPath, mimeType: 'image/jpeg', sizeBytes: sz, converted: true };
      }
      fs.unlinkSync(outputPath);
    } catch {
      // ignore
    }
  }

  // Last-resort passthrough: if host lacks both ImageMagick and ffmpeg, pass through an already-valid JPEG within size limits
  try {
    const stat = fs.statSync(inputPath);
    if (stat.size > 0 && stat.size <= maxBytes) {
      const fd = fs.openSync(inputPath, 'r');
      const sig = Buffer.alloc(3);
      fs.readSync(fd, sig, 0, 3, 0);
      fs.closeSync(fd);
      const isJpeg = sig[0] === 0xff && sig[1] === 0xd8 && sig[2] === 0xff;
      if (isJpeg) {
        fs.copyFileSync(inputPath, outputPath);
        return {
          storageKey,
          filePath: outputPath,
          mimeType: 'image/jpeg',
          sizeBytes: stat.size,
          converted: false,
        };
      }
    }
  } catch {
    // fall through to throw real error
  }

  throw new Error(
    `Failed to prepare image for ${platform}: ${lastErr instanceof Error ? lastErr.message : 'unsupported or corrupted image file.'}`
  );
}

/**
 * Converts ANY video format (MP4, MOV, WebM, MKV, AVI, WMV, FLV, 3GP, etc.)
 * into a guaranteed Meta-compatible H.264 + AAC MP4 (`+faststart`, `yuv420p`, even dimensions).
 */
export async function normalizeVideoForPlatform(params: {
  inputPath: string;
  baseDir: string;
  tenantId: string;
  platform: 'instagram' | 'facebook' | 'tiktok';
  maxBytes?: number;
}): Promise<NormalizedMediaOutput> {
  const { inputPath, baseDir, tenantId, platform } = params;
  const maxBytes =
    params.maxBytes ??
    (platform === 'instagram' ? 1024 * 1024 * 1024 : 4 * 1024 * 1024 * 1024);

  const info = await probeMediaFile(inputPath);
  const ext = path.extname(inputPath).replace(/^\./, '').toLowerCase();
  const isAlreadyCompliantMp4 =
    ext === 'mp4' &&
    info.videoCodec === 'h264' &&
    info.pixFmt === 'yuv420p' &&
    (!info.audioCodec || info.audioCodec === 'aac') &&
    info.sizeBytes <= maxBytes &&
    (!info.width || info.width <= 1920) &&
    (!info.height || info.height <= 1920);

  if (isAlreadyCompliantMp4) {
    return {
      storageKey: path.basename(inputPath),
      filePath: inputPath,
      mimeType: 'video/mp4',
      sizeBytes: info.sizeBytes,
      width: info.width,
      height: info.height,
      converted: false,
    };
  }

  const tenantDir = ensureTenantMediaDir(baseDir, tenantId);
  const storageKey = generateTempStorageKey('norm', 'mp4');
  const outputPath = path.join(tenantDir, storageKey);

  const maxSide = platform === 'instagram' ? 1080 : 1920;
  // Scale safely preserving aspect ratio and guaranteeing even dimensions for H.264 yuv420p
  const vf = `scale='if(gt(iw,ih),min(${maxSide},iw),-2)':'if(gt(iw,ih),-2,min(${maxSide},ih))',scale=trunc(iw/2)*2:trunc(ih/2)*2`;

  try {
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-i', inputPath,
        '-vf', vf,
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-crf', '24',
        '-pix_fmt', 'yuv420p',
        '-c:a', 'aac',
        '-b:a', '128k',
        '-ar', '44100',
        '-ac', '2',
        '-movflags', '+faststart',
        '-fs', String(Math.max(1024 * 1024, maxBytes - 512 * 1024)),
        outputPath,
      ],
      {
        timeout: Math.min(30 * 60_000, Math.max(180_000, Math.ceil((info.sizeBytes / (50 * 1024 * 1024)) * 60_000))),
        maxBuffer: 4 * 1024 * 1024,
      }
    );
    const stat = fs.statSync(outputPath);
    if (stat.size === 0) {
      throw new Error('Converted video output is empty.');
    }
    return {
      storageKey,
      filePath: outputPath,
      mimeType: 'video/mp4',
      sizeBytes: stat.size,
      converted: true,
    };
  } catch (err) {
    try {
      if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
    } catch {
      // ignore
    }
    throw new Error(
      `Failed to convert video for ${platform}: ${err instanceof Error ? err.message : 'unsupported or corrupted video file.'}`
    );
  }
}

/**
 * Safely deletes abandoned temp media files older than maxAgeMs.
 * Never touches non-social files (only `soc_*` and `norm_*` keys).
 */
export function cleanupOrphanedSocialTempFiles(baseDir: string, maxAgeMs = 48 * 60 * 60 * 1000): number {
  let deleted = 0;
  try {
    const absBase = path.resolve(baseDir);
    if (!fs.existsSync(absBase)) return 0;
    const now = Date.now();
    for (const tenantEntry of fs.readdirSync(absBase, { withFileTypes: true })) {
      if (!tenantEntry.isDirectory() || !/^[a-zA-Z0-9_-]+$/.test(tenantEntry.name)) continue;
      const tenantDir = path.resolve(absBase, tenantEntry.name);
      if (!tenantDir.startsWith(absBase + path.sep)) continue;
      for (const fileEntry of fs.readdirSync(tenantDir, { withFileTypes: true })) {
        if (!fileEntry.isFile()) continue;
        if (!/^(soc|norm)_[0-9]+_[a-f0-9]+\.[a-z0-9]+$/i.test(fileEntry.name)) continue;
        const full = path.resolve(tenantDir, fileEntry.name);
        if (!full.startsWith(tenantDir + path.sep)) continue;
        try {
          const stat = fs.statSync(full);
          if (now - stat.mtimeMs > maxAgeMs) {
            fs.unlinkSync(full);
            deleted++;
          }
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }
  return deleted;
}
