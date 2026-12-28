import { useEffect, useRef, useState } from 'react';
import { Loader2, Mic, Pause, Play, RotateCcw, Send, Square, Trash2 } from 'lucide-react';
import { VoiceNotePlayer } from './VoiceNotePlayer.tsx';

export interface RecordedVoiceNote {
  blob: Blob;
  objectUrl: string;
  mimeType: string;
  durationSeconds: number;
}

interface VoiceNoteRecorderProps {
  isAr: boolean;
  sending: boolean;
  onStartRecordingStateChange?: (active: boolean) => void;
  onSendVoiceNote: (note: {
    dataUrl: string;
    mimeType: string;
    fileName: string;
    durationSeconds: number;
  }) => Promise<boolean>;
  onError: (message: string) => void;
}

const MIME_PREFERENCES = [
  'audio/ogg;codecs=opus',
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/mpeg',
];

function selectSupportedRecorderMime(): string {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') {
    return '';
  }
  for (const candidate of MIME_PREFERENCES) {
    if (MediaRecorder.isTypeSupported(candidate)) {
      return candidate;
    }
  }
  return '';
}

function formatTimer(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('Failed to encode audio blob.'));
    };
    reader.onerror = () => reject(new Error('Failed to read audio recording.'));
    reader.readAsDataURL(blob);
  });
}

export function VoiceNoteRecorder({
  isAr,
  sending,
  onStartRecordingStateChange,
  onSendVoiceNote,
  onError,
}: VoiceNoteRecorderProps) {
  const [phase, setPhase] = useState<'idle' | 'recording' | 'paused' | 'preview'>('idle');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [levels, setLevels] = useState<number[]>(() => new Array(16).fill(18));
  const [canPauseResume, setCanPauseResume] = useState(false);
  const [preview, setPreview] = useState<RecordedVoiceNote | null>(null);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const activeStartMsRef = useRef<number>(0);
  const accumulatedMsRef = useRef<number>(0);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const cancelledRef = useRef<boolean>(false);

  function stopTimersAndMeters() {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => undefined);
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      streamRef.current = null;
    }
  }

  function revokePreviewUrl(item: RecordedVoiceNote | null) {
    if (item?.objectUrl) {
      try {
        URL.revokeObjectURL(item.objectUrl);
      } catch {
        // ignore
      }
    }
  }

  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try {
          recorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      stopTimersAndMeters();
    };
  }, []);

  useEffect(() => {
    return () => {
      revokePreviewUrl(preview);
    };
  }, [preview]);

  useEffect(() => {
    onStartRecordingStateChange?.(phase !== 'idle');
  }, [phase, onStartRecordingStateChange]);

  function startAudioLevelMeter(stream: MediaStream) {
    try {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      const ctx = new Ctor();
      audioCtxRef.current = ctx;
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      src.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        if (!audioCtxRef.current) return;
        analyser.getByteFrequencyData(data);
        const nextBars: number[] = [];
        const step = Math.max(1, Math.floor(data.length / 16));
        for (let i = 0; i < 16; i++) {
          const val = data[Math.min(data.length - 1, i * step)] || 0;
          nextBars.push(Math.max(16, Math.min(100, Math.round((val / 255) * 100))));
        }
        setLevels(nextBars);
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch {
      // meter is cosmetic only; never block recording
    }
  }

  async function startRecording() {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      onError(
        isAr
          ? 'المتصفح لا يدعم تسجيل الصوت من الميكروفون.'
          : 'Your browser does not support microphone audio recording.'
      );
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      onError(
        isAr
          ? 'واجهة MediaRecorder غير مدعومة في هذا المتصفح.'
          : 'MediaRecorder is not supported in this browser.'
      );
      return;
    }

    // Discard any previous preview cleanly
    if (preview) {
      revokePreviewUrl(preview);
      setPreview(null);
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
        onError(
          isAr
            ? 'تم رفض إذن الميكروفون. يرجى السماح للموقع بالوصول للميكروفون من إعدادات المتصفح.'
            : 'Microphone permission denied. Please allow microphone access in browser settings.'
        );
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        onError(
          isAr
            ? 'لم يتم العثور على ميكروفون متصل بهذا الجهاز.'
            : 'No microphone was found on this device.'
        );
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        onError(
          isAr
            ? 'الميكروفون مستخدم حالياً بواسطة تطبيق آخر أو تعذر تشغيله.'
            : 'Microphone is busy or could not be started.'
        );
      } else {
        onError(
          isAr
            ? 'تعذر بدء تسجيل الصوت. تحقق من اتصال الميكروفون.'
            : `Failed to start microphone recording: ${err instanceof Error ? err.message : 'Unknown error'}`
        );
      }
      return;
    }

    const selectedMime = selectSupportedRecorderMime();
    let recorder: MediaRecorder;
    try {
      recorder = selectedMime
        ? new MediaRecorder(stream, { mimeType: selectedMime })
        : new MediaRecorder(stream);
    } catch (err) {
      for (const track of stream.getTracks()) track.stop();
      onError(
        isAr
          ? 'تنسيق تسجيل الصوت غير مدعوم في هذا المتصفح.'
          : `Unsupported audio recording format: ${err instanceof Error ? err.message : 'MediaRecorder error'}`
      );
      return;
    }

    cancelledRef.current = false;
    chunksRef.current = [];
    accumulatedMsRef.current = 0;
    activeStartMsRef.current = Date.now();
    streamRef.current = stream;
    recorderRef.current = recorder;
    setCanPauseResume(typeof recorder.pause === 'function' && typeof recorder.resume === 'function');
    setElapsedSeconds(0);
    setPhase('recording');

    recorder.ondataavailable = (ev: BlobEvent) => {
      if (ev.data && ev.data.size > 0) {
        chunksRef.current.push(ev.data);
      }
    };

    recorder.onerror = () => {
      stopTimersAndMeters();
      recorderRef.current = null;
      setPhase('idle');
      onError(isAr ? 'حدث خطأ أثناء تسجيل الصوت.' : 'An error occurred while recording audio.');
    };

    recorder.onstop = () => {
      const totalMs =
        accumulatedMsRef.current + (activeStartMsRef.current > 0 ? Date.now() - activeStartMsRef.current : 0);
      stopTimersAndMeters();
      recorderRef.current = null;

      if (cancelledRef.current) {
        chunksRef.current = [];
        setPhase('idle');
        setElapsedSeconds(0);
        return;
      }

      const rawMime = recorder.mimeType || selectedMime || 'audio/webm';
      const blob = new Blob(chunksRef.current, { type: rawMime });
      chunksRef.current = [];

      if (blob.size === 0 || totalMs < 350) {
        setPhase('idle');
        setElapsedSeconds(0);
        onError(
          isAr
            ? 'التسجيل قصير جداً أو فارغ. اضغط مطولاً أو تحدث لبضع ثوانٍ قبل الإيقاف.'
            : 'Recording was empty or too short. Please record at least 1 second.'
        );
        return;
      }

      const durationSeconds = Math.max(1, Math.round(totalMs / 1000));
      const objectUrl = URL.createObjectURL(blob);
      setPreview({
        blob,
        objectUrl,
        mimeType: blob.type || rawMime,
        durationSeconds,
      });
      setPhase('preview');
    };

    timerRef.current = setInterval(() => {
      const currentMs =
        accumulatedMsRef.current + (activeStartMsRef.current > 0 ? Date.now() - activeStartMsRef.current : 0);
      setElapsedSeconds(Math.floor(currentMs / 1000));
    }, 200);

    startAudioLevelMeter(stream);
    recorder.start(250);
  }

  function handlePauseResume() {
    const recorder = recorderRef.current;
    if (!recorder || !canPauseResume) return;
    try {
      if (phase === 'recording' && recorder.state === 'recording') {
        recorder.pause();
        accumulatedMsRef.current += Date.now() - activeStartMsRef.current;
        activeStartMsRef.current = 0;
        setPhase('paused');
      } else if (phase === 'paused' && recorder.state === 'paused') {
        recorder.resume();
        activeStartMsRef.current = Date.now();
        setPhase('recording');
      }
    } catch {
      onError(isAr ? 'تعذر إيقاف/استئناف التسجيل مؤقتاً.' : 'Failed to pause or resume recording.');
    }
  }

  function handleStop() {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === 'inactive') return;
    try {
      recorder.stop();
    } catch {
      stopTimersAndMeters();
      setPhase('idle');
    }
  }

  function handleCancel() {
    cancelledRef.current = true;
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      try {
        recorder.stop();
      } catch {
        stopTimersAndMeters();
        setPhase('idle');
      }
    } else {
      stopTimersAndMeters();
      revokePreviewUrl(preview);
      setPreview(null);
      setPhase('idle');
      setElapsedSeconds(0);
    }
  }

  async function handleExplicitSend() {
    if (!preview || sending) return;
    try {
      const dataUrl = await blobToDataUrl(preview.blob);
      const ext = preview.mimeType.includes('ogg')
        ? 'ogg'
        : preview.mimeType.includes('mp4')
          ? 'm4a'
          : 'webm';
      const ok = await onSendVoiceNote({
        dataUrl,
        mimeType: preview.mimeType,
        fileName: `voice_note_${Date.now()}.${ext}`,
        durationSeconds: preview.durationSeconds,
      });
      if (ok) {
        revokePreviewUrl(preview);
        setPreview(null);
        setPhase('idle');
        setElapsedSeconds(0);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to encode recording.');
    }
  }

  if (phase === 'idle') {
    return (
      <button
        type="button"
        onClick={startRecording}
        disabled={sending}
        title={isAr ? 'تسجيل رسالة صوتية (Voice Note)' : 'Record WhatsApp voice note'}
        className="ar-btn-secondary p-2.5 rounded-lg shrink-0 cursor-pointer disabled:opacity-60"
        aria-label={isAr ? 'تسجيل رسالة صوتية' : 'Record voice note'}
      >
        <Mic className="w-4 h-4" />
      </button>
    );
  }

  if (phase === 'recording' || phase === 'paused') {
    return (
      <div
        className="flex-1 flex items-center justify-between gap-3 px-3 py-2 rounded-xl border"
        style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)' }}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${phase === 'recording' ? 'animate-pulse' : ''}`}
            style={{ backgroundColor: phase === 'recording' ? '#ef4444' : 'var(--ar-warning)' }}
          />
          <span className="font-mono text-xs font-semibold tabular-nums shrink-0" style={{ color: 'var(--ar-text)' }}>
            {formatTimer(elapsedSeconds)}
          </span>
          <span className="text-[11px] font-medium shrink-0" style={{ color: 'var(--ar-text-secondary)' }}>
            {phase === 'recording'
              ? isAr
                ? 'جاري التسجيل...'
                : 'Recording...'
              : isAr
                ? 'متوقف مؤقتاً'
                : 'Paused'}
          </span>
          <div className="hidden sm:flex items-center gap-[3px] h-5 px-2">
            {levels.map((lv, idx) => (
              <span
                key={idx}
                className="w-[2.5px] rounded-full transition-all duration-75"
                style={{
                  height: phase === 'recording' ? `${lv}%` : '22%',
                  backgroundColor: phase === 'recording' ? 'var(--ar-primary-ink)' : 'var(--ar-border)',
                }}
              />
            ))}
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={handleCancel}
            className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1 cursor-pointer"
            title={isAr ? 'إلغاء التسجيل' : 'Cancel recording'}
            aria-label="Cancel recording"
          >
            <Trash2 className="w-3.5 h-3.5" style={{ color: 'var(--ar-danger)' }} />
            <span className="hidden sm:inline">{isAr ? 'إلغاء' : 'Cancel'}</span>
          </button>

          {canPauseResume && (
            <button
              type="button"
              onClick={handlePauseResume}
              className="ar-btn-secondary px-2.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1 cursor-pointer"
              title={phase === 'recording' ? (isAr ? 'إيقاف مؤقت' : 'Pause') : isAr ? 'استئناف' : 'Resume'}
              aria-label={phase === 'recording' ? 'Pause recording' : 'Resume recording'}
            >
              {phase === 'recording' ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            </button>
          )}

          <button
            type="button"
            onClick={handleStop}
            className="ar-btn-primary px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer"
            title={isAr ? 'إيقاف ومعاينة' : 'Stop and preview'}
            aria-label="Stop recording"
          >
            <Square className="w-3 h-3 fill-current" />
            <span>{isAr ? 'إيقاف' : 'Stop'}</span>
          </button>
        </div>
      </div>
    );
  }

  // Preview state: user can play, delete/re-record, or explicitly Send
  return (
    <div
      className="flex-1 flex flex-wrap items-center justify-between gap-2.5 px-3 py-2 rounded-xl border"
      style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)' }}
    >
      {preview && (
        <VoiceNotePlayer
          src={preview.objectUrl}
          mode="voice"
          durationSeconds={preview.durationSeconds}
          isOutbound
          isAr={isAr}
        />
      )}

      <div className="flex items-center gap-1.5 shrink-0 ms-auto">
        <button
          type="button"
          onClick={handleCancel}
          disabled={sending}
          className="ar-btn-secondary px-2.5 py-2 rounded-lg text-xs font-medium flex items-center gap-1 cursor-pointer disabled:opacity-60"
          title={isAr ? 'حذف وإعادة التسجيل' : 'Delete recording'}
          aria-label="Delete recording"
        >
          <Trash2 className="w-3.5 h-3.5" style={{ color: 'var(--ar-danger)' }} />
          <span>{isAr ? 'حذف' : 'Delete'}</span>
        </button>

        <button
          type="button"
          onClick={startRecording}
          disabled={sending}
          className="ar-btn-secondary px-2.5 py-2 rounded-lg text-xs font-medium flex items-center gap-1 cursor-pointer disabled:opacity-60"
          title={isAr ? 'تسجيل جديد' : 'Record again'}
          aria-label="Re-record"
        >
          <RotateCcw className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={handleExplicitSend}
          disabled={sending || !preview}
          className="ar-btn-primary px-3.5 py-2 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
        >
          {sending ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
          <span>{sending ? (isAr ? 'جاري التحويل والإرسال...' : 'Sending...') : isAr ? 'إرسال الفويس' : 'Send Voice Note'}</span>
        </button>
      </div>
    </div>
  );
}
