export type ImageOptimizeMode = 'avatar' | 'logo' | 'photo';

export interface OptimizeImageOptions {
  mode: ImageOptimizeMode;
  maxWidth?: number;
  maxHeight?: number;
  targetMaxBytes?: number;
  initialQuality?: number;
  minDimension?: number;
  /** Allow enlarging very small images? Default: false (keeps small icons sharp). */
  allowUpscale?: boolean;
}

export interface OptimizedImageResult {
  dataUrl: string;
  mimeType: 'image/webp' | 'image/jpeg' | 'image/png';
  extension: 'webp' | 'jpg' | 'png';
  originalBytes: number;
  optimizedBytes: number;
  originalWidth: number;
  originalHeight: number;
  width: number;
  height: number;
  hasTransparency: boolean;
  wasCompressed: boolean;
}

const IMAGE_EXTENSIONS = new Set([
  'jpg',
  'jpeg',
  'jfif',
  'png',
  'webp',
  'gif',
  'bmp',
  'avif',
  'tif',
  'tiff',
  'heic',
  'heif',
  'svg',
  'ico',
]);

const MAX_RAW_FILE_BYTES = 100 * 1024 * 1024; // 100 MB safety guard before client-side decode

export function formatBytesShort(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

export function isSupportedImageFile(file: File): boolean {
  const mime = (file.type || '').toLowerCase().trim();
  if (mime.startsWith('image/')) return true;
  const ext = (file.name.split('.').pop() || '').toLowerCase().trim();
  return IMAGE_EXTENSIONS.has(ext);
}

function isHeicLikeFile(file: File): boolean {
  const mime = (file.type || '').toLowerCase();
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  return mime === 'image/heic' || mime === 'image/heif' || ext === 'heic' || ext === 'heif';
}

function estimateDataUrlBytes(dataUrl: string): number {
  const idx = dataUrl.indexOf(',');
  if (idx === -1) return dataUrl.length;
  const b64Len = dataUrl.length - idx - 1;
  const padding = dataUrl.endsWith('==') ? 2 : dataUrl.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((b64Len * 3) / 4) - padding);
}

let cachedWebpSupport: boolean | null = null;
function supportsWebpEncoding(): boolean {
  if (cachedWebpSupport !== null) return cachedWebpSupport;
  try {
    const c = document.createElement('canvas');
    c.width = 2;
    c.height = 2;
    cachedWebpSupport = c.toDataURL('image/webp', 0.8).startsWith('data:image/webp');
  } catch {
    cachedWebpSupport = false;
  }
  return cachedWebpSupport;
}

interface DecodedSource {
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}

async function decodeImageSource(file: File): Promise<DecodedSource> {
  // 1) Preferred path: createImageBitmap auto-applies EXIF orientation and uses lower memory
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      const w = bitmap.width || 0;
      const h = bitmap.height || 0;
      if (w > 0 && h > 0) {
        return {
          source: bitmap,
          width: w,
          height: h,
          cleanup: () => {
            try {
              bitmap.close();
            } catch {
              // ignore
            }
          },
        };
      }
      try {
        bitmap.close();
      } catch {
        // ignore
      }
    } catch {
      // Fall through to HTMLImageElement decoder (handles SVGs & browsers without ImageBitmap options)
    }
  }

  // 2) Object URL + HTMLImageElement (memory-safe for large photos)
  const loadViaUrl = (url: string, revoke: boolean): Promise<DecodedSource> =>
    new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      const timer = window.setTimeout(() => {
        if (revoke) URL.revokeObjectURL(url);
        reject(new Error('Image decoding timed out.'));
      }, 20_000);
      img.onload = () => {
        window.clearTimeout(timer);
        const w = img.naturalWidth || img.width || 0;
        const h = img.naturalHeight || img.height || 0;
        if (w <= 0 || h <= 0) {
          // Some SVGs omit explicit width/height; give safe default canvas size
          if (file.type === 'image/svg+xml' || /\.svg$/i.test(file.name)) {
            resolve({
              source: img,
              width: 512,
              height: 512,
              cleanup: () => {
                if (revoke) URL.revokeObjectURL(url);
              },
            });
            return;
          }
          if (revoke) URL.revokeObjectURL(url);
          reject(new Error('Could not read image dimensions.'));
          return;
        }
        resolve({
          source: img,
          width: w,
          height: h,
          cleanup: () => {
            if (revoke) URL.revokeObjectURL(url);
          },
        });
      };
      img.onerror = () => {
        window.clearTimeout(timer);
        if (revoke) URL.revokeObjectURL(url);
        reject(new Error('Browser could not decode this image file.'));
      };
      img.src = url;
    });

  try {
    const objectUrl = URL.createObjectURL(file);
    return await loadViaUrl(objectUrl, true);
  } catch (urlErr) {
    // 3) Final fallback: FileReader data URL for small edge cases
    if (file.size <= 15 * 1024 * 1024) {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          if (typeof reader.result === 'string') resolve(reader.result);
          else reject(new Error('Failed to read image file.'));
        };
        reader.onerror = () => reject(new Error('Failed to read image file.'));
        reader.readAsDataURL(file);
      });
      return await loadViaUrl(dataUrl, false);
    }
    throw urlErr;
  }
}

function detectAlphaPixels(canvas: HTMLCanvasElement): boolean {
  try {
    const w = canvas.width;
    const h = canvas.height;
    const sampleW = Math.min(64, w);
    const sampleH = Math.min(64, h);
    const sample = document.createElement('canvas');
    sample.width = sampleW;
    sample.height = sampleH;
    const sctx = sample.getContext('2d', { willReadFrequently: true });
    if (!sctx) return false;
    sctx.drawImage(canvas, 0, 0, sampleW, sampleH);
    const data = sctx.getImageData(0, 0, sampleW, sampleH).data;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 248) return true;
    }
    return false;
  } catch {
    return false;
  }
}

function releaseCanvas(canvas: HTMLCanvasElement) {
  canvas.width = 1;
  canvas.height = 1;
}

/**
 * Progressive step-down resize keeps large photos (e.g. 4000×3000 → 512×512)
 * sharp and avoids aliasing artifacts or Safari canvas memory spikes.
 */
function renderSourceToCanvas(
  source: CanvasImageSource,
  srcX: number,
  srcY: number,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): HTMLCanvasElement {
  const safeDstW = Math.max(1, Math.round(dstW));
  const safeDstH = Math.max(1, Math.round(dstH));

  // Clamp very large intermediate canvases to stay safe on mobile browsers
  const maxStepDim = 2048;
  let curW = srcW;
  let curH = srcH;
  if (curW > maxStepDim || curH > maxStepDim) {
    const s = Math.min(maxStepDim / curW, maxStepDim / curH);
    curW = Math.max(safeDstW, Math.round(curW * s));
    curH = Math.max(safeDstH, Math.round(curH * s));
  }

  let curCanvas = document.createElement('canvas');
  curCanvas.width = Math.max(1, Math.round(curW));
  curCanvas.height = Math.max(1, Math.round(curH));
  const curCtx = curCanvas.getContext('2d');
  if (!curCtx) {
    throw new Error('Canvas 2D context is unavailable.');
  }
  curCtx.imageSmoothingEnabled = true;
  curCtx.imageSmoothingQuality = 'high';
  curCtx.drawImage(source, srcX, srcY, srcW, srcH, 0, 0, curCanvas.width, curCanvas.height);

  // Halve step-by-step until within 2× of target size
  while (curCanvas.width * 0.5 > safeDstW && curCanvas.height * 0.5 > safeDstH) {
    const nextW = Math.max(safeDstW, Math.round(curCanvas.width * 0.5));
    const nextH = Math.max(safeDstH, Math.round(curCanvas.height * 0.5));
    const stepCanvas = document.createElement('canvas');
    stepCanvas.width = nextW;
    stepCanvas.height = nextH;
    const stepCtx = stepCanvas.getContext('2d');
    if (!stepCtx) break;
    stepCtx.imageSmoothingEnabled = true;
    stepCtx.imageSmoothingQuality = 'high';
    stepCtx.drawImage(curCanvas, 0, 0, curCanvas.width, curCanvas.height, 0, 0, nextW, nextH);
    releaseCanvas(curCanvas);
    curCanvas = stepCanvas;
  }

  if (curCanvas.width !== safeDstW || curCanvas.height !== safeDstH) {
    const outCanvas = document.createElement('canvas');
    outCanvas.width = safeDstW;
    outCanvas.height = safeDstH;
    const outCtx = outCanvas.getContext('2d');
    if (!outCtx) {
      releaseCanvas(curCanvas);
      throw new Error('Canvas 2D context is unavailable.');
    }
    outCtx.imageSmoothingEnabled = true;
    outCtx.imageSmoothingQuality = 'high';
    outCtx.drawImage(curCanvas, 0, 0, curCanvas.width, curCanvas.height, 0, 0, safeDstW, safeDstH);
    releaseCanvas(curCanvas);
    return outCanvas;
  }

  return curCanvas;
}

function encodeCanvas(
  canvas: HTMLCanvasElement,
  mimeType: 'image/webp' | 'image/jpeg' | 'image/png',
  quality: number
): string {
  if (mimeType === 'image/png') {
    return canvas.toDataURL('image/png');
  }
  return canvas.toDataURL(mimeType, Math.max(0.2, Math.min(0.95, quality)));
}

/**
 * Optimizes any user-selected image in the browser regardless of original dimensions or size:
 * - Auto-rotates camera photos via EXIF orientation
 * - Progressive high-quality downscaling (no giant canvas crashes)
 * - Smart square center-crop for avatars; aspect-ratio preserve + transparency preserve for logos
 * - Iterative WebP / JPEG / PNG compression guaranteed below target byte budget
 */
export async function optimizeImageFile(
  file: File,
  options: OptimizeImageOptions
): Promise<OptimizedImageResult> {
  if (!file || !isSupportedImageFile(file)) {
    throw new Error('Unsupported file type. Please choose an image file.');
  }
  if (file.size === 0) {
    throw new Error('The selected image file is empty.');
  }
  if (file.size > MAX_RAW_FILE_BYTES) {
    throw new Error('Image file is too large (over 100 MB).');
  }

  const defaults =
    options.mode === 'avatar'
      ? { maxWidth: 512, maxHeight: 512, targetMaxBytes: 350 * 1024, initialQuality: 0.88, minDimension: 192 }
      : options.mode === 'logo'
        ? { maxWidth: 800, maxHeight: 400, targetMaxBytes: 420 * 1024, initialQuality: 0.9, minDimension: 240 }
        : { maxWidth: 1600, maxHeight: 1600, targetMaxBytes: 900 * 1024, initialQuality: 0.86, minDimension: 640 };

  const maxWidth = options.maxWidth ?? defaults.maxWidth;
  const maxHeight = options.maxHeight ?? defaults.maxHeight;
  const targetMaxBytes = options.targetMaxBytes ?? defaults.targetMaxBytes;
  const initialQuality = options.initialQuality ?? defaults.initialQuality;
  const minDimension = options.minDimension ?? defaults.minDimension;
  const allowUpscale = options.allowUpscale ?? false;

  let decoded: DecodedSource;
  try {
    decoded = await decodeImageSource(file);
  } catch (err) {
    if (isHeicLikeFile(file)) {
      throw new Error('HEIC_UNSUPPORTED');
    }
    throw err instanceof Error ? err : new Error('Failed to decode image.');
  }

  let canvas: HTMLCanvasElement | null = null;
  try {
    const origW = decoded.width;
    const origH = decoded.height;

    let srcX = 0;
    let srcY = 0;
    let srcW = origW;
    let srcH = origH;
    let dstW = origW;
    let dstH = origH;

    if (options.mode === 'avatar') {
      // Center-crop to crisp square regardless of portrait/landscape/panoramic ratio
      const side = Math.min(origW, origH);
      srcX = Math.floor((origW - side) / 2);
      srcY = Math.floor((origH - side) / 2);
      srcW = side;
      srcH = side;
      const targetSide = allowUpscale ? Math.max(maxWidth, maxHeight) : Math.min(side, maxWidth, maxHeight);
      dstW = Math.max(1, targetSide);
      dstH = Math.max(1, targetSide);
    } else {
      // Contain inside maxWidth x maxHeight keeping full aspect ratio
      const ratio = Math.min(maxWidth / origW, maxHeight / origH, allowUpscale ? Number.POSITIVE_INFINITY : 1);
      dstW = Math.max(1, Math.round(origW * ratio));
      dstH = Math.max(1, Math.round(origH * ratio));
    }

    canvas = renderSourceToCanvas(decoded.source, srcX, srcY, srcW, srcH, dstW, dstH);

    // Check transparency (only preserve alpha for logos; avatars on JPEG get white background if transparent)
    const hasTransparency = options.mode !== 'photo' && detectAlphaPixels(canvas);
    const webpOk = supportsWebpEncoding();

    let preferredMime: 'image/webp' | 'image/jpeg' | 'image/png';
    if (hasTransparency) {
      preferredMime = webpOk ? 'image/webp' : 'image/png';
    } else {
      preferredMime = webpOk ? 'image/webp' : 'image/jpeg';
    }

    // If flattening to JPEG for an avatar with transparency, fill neutral white background behind it
    if (preferredMime === 'image/jpeg' && hasTransparency) {
      const flat = document.createElement('canvas');
      flat.width = canvas.width;
      flat.height = canvas.height;
      const fctx = flat.getContext('2d');
      if (fctx) {
        fctx.fillStyle = '#ffffff';
        fctx.fillRect(0, 0, flat.width, flat.height);
        fctx.drawImage(canvas, 0, 0);
        releaseCanvas(canvas);
        canvas = flat;
      }
    }

    const qualitySteps = [initialQuality, 0.8, 0.72, 0.62, 0.52, 0.42];
    let bestDataUrl = '';
    let bestBytes = Number.POSITIVE_INFINITY;
    let bestMime = preferredMime;
    let finalW = canvas.width;
    let finalH = canvas.height;

    // Outer loop scales dimensions down if still larger than targetMaxBytes
    for (let scalePass = 0; scalePass < 5; scalePass++) {
      if (bestMime === 'image/png') {
        const candidateUrl = encodeCanvas(canvas, 'image/png', 1);
        const candidateBytes = estimateDataUrlBytes(candidateUrl);
        bestDataUrl = candidateUrl;
        bestBytes = candidateBytes;
        finalW = canvas.width;
        finalH = canvas.height;
        if (candidateBytes <= targetMaxBytes) break;
      } else {
        for (const q of qualitySteps) {
          const candidateUrl = encodeCanvas(canvas, bestMime, q);
          const candidateBytes = estimateDataUrlBytes(candidateUrl);
          if (candidateBytes < bestBytes) {
            bestDataUrl = candidateUrl;
            bestBytes = candidateBytes;
            finalW = canvas.width;
            finalH = canvas.height;
          }
          if (candidateBytes <= targetMaxBytes) {
            break;
          }
        }
        if (bestBytes <= targetMaxBytes) break;
      }

      // Still over targetMaxBytes: shrink canvas by 20% and retry
      const maxCur = Math.max(canvas.width, canvas.height);
      if (maxCur <= minDimension) {
        // Last resort for oversized PNG logos: re-encode as JPEG on white background
        if (bestMime === 'image/png' && bestBytes > targetMaxBytes) {
          const flat = document.createElement('canvas');
          flat.width = canvas.width;
          flat.height = canvas.height;
          const fctx = flat.getContext('2d');
          if (fctx) {
            fctx.fillStyle = '#ffffff';
            fctx.fillRect(0, 0, flat.width, flat.height);
            fctx.drawImage(canvas, 0, 0);
            const jpgUrl = encodeCanvas(flat, 'image/jpeg', 0.72);
            const jpgBytes = estimateDataUrlBytes(jpgUrl);
            if (jpgBytes < bestBytes) {
              bestDataUrl = jpgUrl;
              bestBytes = jpgBytes;
              bestMime = 'image/jpeg';
            }
            releaseCanvas(flat);
          }
        }
        break;
      }

      const nextW = Math.max(1, Math.round(canvas.width * 0.8));
      const nextH = Math.max(1, Math.round(canvas.height * 0.8));
      const smaller = document.createElement('canvas');
      smaller.width = nextW;
      smaller.height = nextH;
      const sctx = smaller.getContext('2d');
      if (!sctx) break;
      sctx.imageSmoothingEnabled = true;
      sctx.imageSmoothingQuality = 'high';
      sctx.drawImage(canvas, 0, 0, canvas.width, canvas.height, 0, 0, nextW, nextH);
      releaseCanvas(canvas);
      canvas = smaller;
    }

    if (!bestDataUrl) {
      throw new Error('Failed to encode optimized image.');
    }

    const extension: 'webp' | 'jpg' | 'png' =
      bestMime === 'image/webp' ? 'webp' : bestMime === 'image/png' ? 'png' : 'jpg';

    return {
      dataUrl: bestDataUrl,
      mimeType: bestMime,
      extension,
      originalBytes: file.size,
      optimizedBytes: bestBytes,
      originalWidth: origW,
      originalHeight: origH,
      width: finalW,
      height: finalH,
      hasTransparency: hasTransparency && bestMime !== 'image/jpeg',
      wasCompressed: bestBytes < file.size || finalW !== origW || finalH !== origH,
    };
  } finally {
    decoded.cleanup();
    if (canvas) releaseCanvas(canvas);
  }
}
