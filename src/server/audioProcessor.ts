import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ffmpegStatic from 'ffmpeg-static';
import { getAudioDuration } from '@whiskeysockets/baileys';

export interface ProcessedVoiceNote {
  buffer: Buffer;
  mimeType: 'audio/ogg; codecs=opus';
  fileName: string;
  sizeBytes: number;
  durationSeconds: number;
  waveform: number[];
}

export function resolveFfmpegPath(): string {
  if (typeof ffmpegStatic === 'string' && ffmpegStatic.trim() && fs.existsSync(ffmpegStatic)) {
    return ffmpegStatic;
  }
  return 'ffmpeg';
}

function runFfmpeg(args: string[], timeoutMs = 30_000): Promise<{ stdout: Buffer; stderr: string }> {
  const bin = resolveFfmpegPath();
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs },
      (err, stdout, stderr) => {
        if (err) {
          const stderrText = Buffer.isBuffer(stderr) ? stderr.toString('utf-8') : String(stderr || '');
          reject(new Error(`FFmpeg conversion failed: ${err.message}${stderrText ? ` (${stderrText.slice(-240)})` : ''}`));
          return;
        }
        resolve({
          stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout || ''),
          stderr: Buffer.isBuffer(stderr) ? stderr.toString('utf-8') : String(stderr || ''),
        });
      }
    );
  });
}

export function isValidOggOpusBuffer(buf: Buffer): boolean {
  if (!buf || buf.length < 36) return false;
  if (buf.subarray(0, 4).toString('ascii') !== 'OggS') return false;
  // Standard Ogg Opus BOS page carries "OpusHead" signature in header
  return buf.subarray(0, Math.min(buf.length, 128)).includes(Buffer.from('OpusHead', 'ascii'));
}

export function computeWaveformFromPcm16(pcm: Buffer, buckets = 64): number[] {
  const sampleCount = Math.floor(pcm.length / 2);
  if (sampleCount <= 0) {
    return Array.from({ length: buckets }, () => 10);
  }
  const blockSize = Math.max(1, Math.floor(sampleCount / buckets));
  const rawLevels: number[] = [];
  for (let i = 0; i < buckets; i++) {
    const start = Math.min(sampleCount - 1, i * blockSize);
    const end = i === buckets - 1 ? sampleCount : Math.min(sampleCount, start + blockSize);
    let sum = 0;
    let count = 0;
    for (let s = start; s < end; s++) {
      const sample = pcm.readInt16LE(s * 2);
      sum += Math.abs(sample);
      count += 1;
    }
    rawLevels.push(count > 0 ? sum / count : 0);
  }
  const max = Math.max(...rawLevels, 1);
  return rawLevels.map((v) => Math.max(2, Math.min(100, Math.round((v / max) * 100))));
}

function guessExtFromMime(mime?: string): string {
  const clean = (mime || '').split(';')[0].trim().toLowerCase();
  if (clean.includes('webm')) return 'webm';
  if (clean.includes('mp4') || clean.includes('m4a')) return 'm4a';
  if (clean.includes('ogg') || clean.includes('opus')) return 'ogg';
  if (clean.includes('wav')) return 'wav';
  if (clean.includes('mpeg') || clean.includes('mp3')) return 'mp3';
  if (clean.includes('aac')) return 'aac';
  if (clean.includes('flac')) return 'flac';
  return 'bin';
}

/**
 * Extracts exact duration (in whole seconds, min 1) and a 64-point 0..100 waveform
 * from any audio buffer using FFmpeg + Baileys header reader.
 */
export async function extractAudioMetadata(
  inputBuffer: Buffer,
  mimeType?: string
): Promise<{ durationSeconds?: number; waveform?: number[] }> {
  if (!inputBuffer || inputBuffer.length === 0) return {};

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autorebh-aud-meta-'));
  const ext = guessExtFromMime(mimeType);
  const inFile = path.join(workDir, `in.${ext}`);
  try {
    fs.writeFileSync(inFile, inputBuffer);
    let durationSeconds: number | undefined;
    try {
      const dur = await getAudioDuration(inputBuffer);
      if (typeof dur === 'number' && Number.isFinite(dur) && dur > 0) {
        durationSeconds = Math.max(1, Math.round(dur));
      }
    } catch {
      // ignore and fall back to PCM sample count below
    }

    const pcmRes = await runFfmpeg([
      '-y',
      '-v',
      'error',
      '-i',
      inFile,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '8000',
      '-f',
      's16le',
      'pipe:1',
    ]);

    if (!durationSeconds && pcmRes.stdout.length > 0) {
      const samples = pcmRes.stdout.length / 2;
      const secs = samples / 8000;
      if (secs > 0) durationSeconds = Math.max(1, Math.round(secs));
    }

    const waveform = pcmRes.stdout.length >= 2 ? computeWaveformFromPcm16(pcmRes.stdout, 64) : undefined;
    return { durationSeconds, waveform };
  } catch {
    return {};
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
}

/**
 * Transcodes any browser-recorded or uploaded audio buffer into genuine WhatsApp Voice Note (PTT)
 * single-stream Ogg/Opus (`audio/ogg; codecs=opus`), validates the output headers strictly,
 * and computes durationSeconds + 64-point WhatsApp waveform.
 *
 * Never silently falls back to non-PTT audio on failure.
 */
export async function processAudioForVoiceNote(
  inputBuffer: Buffer,
  inputMimeType?: string,
  hintDurationSeconds?: number
): Promise<ProcessedVoiceNote> {
  if (!inputBuffer || inputBuffer.length === 0) {
    throw new Error('Voice note recording is empty.');
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'autorebh-ptt-'));
  const ext = guessExtFromMime(inputMimeType);
  const inFile = path.join(workDir, `input_${crypto.randomBytes(4).toString('hex')}.${ext}`);
  const outFile = path.join(workDir, `output_${crypto.randomBytes(4).toString('hex')}.ogg`);

  try {
    fs.writeFileSync(inFile, inputBuffer);

    await runFfmpeg([
      '-y',
      '-v',
      'error',
      '-i',
      inFile,
      '-vn',
      '-c:a',
      'libopus',
      '-ar',
      '48000',
      '-ac',
      '1',
      '-b:a',
      '32k',
      '-application',
      'voip',
      '-f',
      'ogg',
      outFile,
    ]);

    if (!fs.existsSync(outFile)) {
      throw new Error('FFmpeg did not produce an Ogg Opus voice note output file.');
    }

    const outBuffer = fs.readFileSync(outFile);
    if (!isValidOggOpusBuffer(outBuffer)) {
      throw new Error('Converted voice note failed Ogg/Opus format verification.');
    }

    const pcmRes = await runFfmpeg([
      '-y',
      '-v',
      'error',
      '-i',
      outFile,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '8000',
      '-f',
      's16le',
      'pipe:1',
    ]);

    if (pcmRes.stdout.length < 160) {
      throw new Error('Voice note contains no audible audio samples.');
    }

    let durationSeconds = 0;
    try {
      const headerDur = await getAudioDuration(outBuffer);
      if (typeof headerDur === 'number' && Number.isFinite(headerDur) && headerDur > 0) {
        durationSeconds = Math.max(1, Math.round(headerDur));
      }
    } catch {
      // fallback below
    }
    if (!durationSeconds) {
      const pcmSecs = pcmRes.stdout.length / (2 * 8000);
      durationSeconds = Math.max(1, Math.round(hintDurationSeconds && hintDurationSeconds > 0 ? hintDurationSeconds : pcmSecs));
    }

    const waveform = computeWaveformFromPcm16(pcmRes.stdout, 64);

    return {
      buffer: outBuffer,
      mimeType: 'audio/ogg; codecs=opus',
      fileName: `voice-note-${Date.now()}.ogg`,
      sizeBytes: outBuffer.length,
      durationSeconds,
      waveform,
    };
  } finally {
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures
    }
  }
}
