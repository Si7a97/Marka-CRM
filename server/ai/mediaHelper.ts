import { GoogleGenAI } from '@google/genai';

export const MAX_AI_MEDIA_BYTES = 12 * 1024 * 1024;

const SUPPORTED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

const SUPPORTED_AUDIO_MIMES = new Set([
  'audio/ogg',
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
  'audio/webm',
  'audio/aac',
  'audio/flac',
]);

const audioClientsByKey = new Map<string, GoogleGenAI>();

function getAudioGeminiClient(apiKey: string): GoogleGenAI {
  const clean = apiKey.trim();
  let client = audioClientsByKey.get(clean);
  if (!client) {
    // `gemini-3.5-transcribe` requires apiVersion: 'v1beta'.
    client = new GoogleGenAI({
      apiKey: clean,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
        retryOptions: { attempts: 1 },
      },
    });
    if (audioClientsByKey.size > 16) {
      const oldest = audioClientsByKey.keys().next().value;
      if (oldest) audioClientsByKey.delete(oldest);
    }
    audioClientsByKey.set(clean, client);
  }
  return client;
}

export function normalizeMediaMime(raw?: string): string {
  const base = String(raw || '').split(';')[0].trim().toLowerCase();
  if (base === 'image/jpg') return 'image/jpeg';
  if (base === 'audio/mp3') return 'audio/mpeg';
  if (base === 'audio/x-wav' || base === 'audio/wave') return 'audio/wav';
  if (base === 'audio/m4a' || base === 'audio/x-m4a') return 'audio/mp4';
  if (base === 'audio/opus') return 'audio/ogg';
  return base;
}

export function isSupportedImageMime(raw?: string): boolean {
  return SUPPORTED_IMAGE_MIMES.has(normalizeMediaMime(raw));
}

export function isSupportedAudioMime(raw?: string): boolean {
  return SUPPORTED_AUDIO_MIMES.has(normalizeMediaMime(raw));
}

export function inferOpenAIAudioFormat(raw?: string): 'wav' | 'mp3' | null {
  const norm = normalizeMediaMime(raw);
  if (norm === 'audio/wav') return 'wav';
  if (norm === 'audio/mpeg') return 'mp3';
  return null;
}

export function stripDataUrlPrefix(input: string): string {
  const trimmed = String(input || '').trim();
  const idx = trimmed.indexOf(';base64,');
  if (trimmed.startsWith('data:') && idx !== -1) {
    return trimmed.slice(idx + 8);
  }
  return trimmed;
}

export async function transcribeAudioBufferWithGemini(params: {
  buffer: Buffer;
  mimeType: string;
  apiKey?: string;
  signal?: AbortSignal;
}): Promise<string | null> {
  const key = params.apiKey?.trim() || process.env.GEMINI_API_KEY?.trim();
  if (!key || !params.buffer || params.buffer.length === 0) return null;
  if (params.buffer.length > MAX_AI_MEDIA_BYTES) return null;

  const mime = normalizeMediaMime(params.mimeType);
  if (!SUPPORTED_AUDIO_MIMES.has(mime)) return null;

  try {
    const audioAi = getAudioGeminiClient(key);
    const interaction: any = await audioAi.interactions.create(
      {
        model: 'gemini-3.5-transcribe',
        input: [
          {
            type: 'audio',
            data: params.buffer.toString('base64'),
            mime_type: mime,
          },
          {
            type: 'text',
            text: 'Transcribe this voice message verbatim in its original language (e.g. Arabic/Egyptian dialect, English, or mixed). Output only the spoken transcript without extra commentary.',
          },
        ],
        store: false,
      } as any,
      {
        retries: { strategy: 'none' },
        ...(params.signal ? { fetch_options: { signal: params.signal } } : {}),
      } as any
    );

    const text = String(interaction?.output_text || '').trim();
    return text || null;
  } catch (err) {
    console.warn('[AI MediaHelper] Audio transcription failed:', err instanceof Error ? err.message : err);
    return null;
  }
}
