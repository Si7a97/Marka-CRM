import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Mic, Music, Pause, Play } from 'lucide-react';

interface VoiceNotePlayerProps {
  src: string;
  mode?: 'voice' | 'audio';
  durationSeconds?: number;
  waveform?: number[];
  fileName?: string;
  isOutbound?: boolean;
  isAr?: boolean;
}

const DEFAULT_BARS = 32;

function formatSeconds(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function normalizeWaveformBars(waveform: number[] | undefined, targetCount: number, seedStr: string): number[] {
  if (Array.isArray(waveform) && waveform.length > 0) {
    const out: number[] = [];
    for (let i = 0; i < targetCount; i++) {
      const idx = Math.min(waveform.length - 1, Math.floor((i / targetCount) * waveform.length));
      const val = Number(waveform[idx]) || 0;
      out.push(Math.max(15, Math.min(100, val)));
    }
    return out;
  }
  // Deterministic gentle waveform when legacy/metadata lacked samples
  let seed = 0;
  for (let i = 0; i < seedStr.length; i++) {
    seed = (seed * 31 + seedStr.charCodeAt(i)) >>> 0;
  }
  const bars: number[] = [];
  for (let i = 0; i < targetCount; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const wave = 24 + ((seed >>> 16) % 62);
    bars.push(wave);
  }
  return bars;
}

export function VoiceNotePlayer({
  src,
  mode = 'voice',
  durationSeconds,
  waveform,
  fileName,
  isOutbound = false,
  isAr = false,
}: VoiceNotePlayerProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [mediaDuration, setMediaDuration] = useState<number>(durationSeconds || 0);
  const [playbackRate, setPlaybackRate] = useState<1 | 1.5 | 2>(1);
  const [loadError, setLoadError] = useState(false);

  const bars = useMemo(
    () => normalizeWaveformBars(waveform, DEFAULT_BARS, `${src}:${fileName || ''}`),
    [waveform, src, fileName]
  );

  useEffect(() => {
    setPlaying(false);
    setCurrentTime(0);
    setLoadError(false);
    setMediaDuration(durationSeconds && durationSeconds > 0 ? durationSeconds : 0);
  }, [src, durationSeconds]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  function togglePlay() {
    const audio = audioRef.current;
    if (!audio || loadError) return;
    if (playing) {
      audio.pause();
    } else {
      audio.play().catch(() => {
        setPlaying(false);
        setLoadError(true);
      });
    }
  }

  function cycleRate() {
    setPlaybackRate((prev) => (prev === 1 ? 1.5 : prev === 1.5 ? 2 : 1));
  }

  function handleSeekClick(barIdx: number) {
    const audio = audioRef.current;
    const dur = audio?.duration && Number.isFinite(audio.duration) ? audio.duration : mediaDuration;
    if (!audio || !dur || dur <= 0 || loadError) return;
    const ratio = (barIdx + 0.5) / bars.length;
    const nextTime = Math.max(0, Math.min(dur, ratio * dur));
    audio.currentTime = nextTime;
    setCurrentTime(nextTime);
  }

  const effectiveDuration =
    audioRef.current?.duration && Number.isFinite(audioRef.current.duration) && audioRef.current.duration > 0
      ? audioRef.current.duration
      : mediaDuration;
  const progressRatio = effectiveDuration > 0 ? Math.min(1, currentTime / effectiveDuration) : 0;

  return (
    <div
      className="flex items-center gap-2.5 px-2.5 py-2 rounded-xl border min-w-[235px] max-w-[305px]"
      style={{
        backgroundColor: isOutbound ? 'rgba(255,255,255,0.45)' : 'var(--ar-surface-muted)',
        borderColor: 'var(--ar-border-subtle)',
      }}
      dir="ltr"
    >
      <audio
        ref={audioRef}
        src={src}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setMediaDuration(d);
        }}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setCurrentTime(0);
        }}
        onError={() => {
          setPlaying(false);
          setLoadError(true);
        }}
        className="hidden"
      />

      {/* Play / Pause circular trigger */}
      <button
        type="button"
        onClick={togglePlay}
        disabled={loadError}
        aria-label={playing ? 'Pause voice note' : 'Play voice note'}
        className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 cursor-pointer transition-transform active:scale-95 disabled:opacity-50"
        style={{
          backgroundColor: 'var(--ar-primary-ink)',
          color: '#ffffff',
        }}
      >
        {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 ms-0.5" />}
      </button>

      {/* Waveform + duration & meta */}
      <div className="flex-1 min-w-0">
        {loadError ? (
          <div className="flex items-center gap-1 text-[11px]" style={{ color: 'var(--ar-danger)' }}>
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{isAr ? 'تعذر تشغيل الملف الصوتي' : 'Audio unavailable'}</span>
          </div>
        ) : (
          <>
            {mode === 'audio' && fileName && (
              <div className="text-[10px] font-medium truncate mb-0.5" style={{ color: 'var(--ar-text-secondary)' }}>
                {fileName}
              </div>
            )}
            <div className="flex items-center gap-[2px] h-6 cursor-pointer select-none" role="slider" aria-label="Audio progress" aria-valuenow={Math.round(progressRatio * 100)} aria-valuemin={0} aria-valuemax={100}>
              {bars.map((heightPct, idx) => {
                const barRatio = (idx + 0.5) / bars.length;
                const active = barRatio <= progressRatio;
                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => handleSeekClick(idx)}
                    tabIndex={-1}
                    className="flex-1 h-full flex items-center justify-center cursor-pointer"
                  >
                    <span
                      className="w-[2.5px] rounded-full transition-colors"
                      style={{
                        height: `${Math.max(20, heightPct)}%`,
                        backgroundColor: active ? 'var(--ar-primary-ink)' : 'var(--ar-border)',
                      }}
                    />
                  </button>
                );
              })}
            </div>
            <div className="flex items-center justify-between text-[10px] font-mono tabular-nums mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
              <span>
                {playing || currentTime > 0
                  ? `${formatSeconds(currentTime)} / ${formatSeconds(effectiveDuration)}`
                  : formatSeconds(effectiveDuration)}
              </span>
              <span className="inline-flex items-center gap-1">
                {mode === 'voice' ? (
                  <Mic className="w-2.5 h-2.5" style={{ color: 'var(--ar-primary-ink)' }} />
                ) : (
                  <Music className="w-2.5 h-2.5" />
                )}
                <span>{mode === 'voice' ? 'PTT' : 'Audio'}</span>
              </span>
            </div>
          </>
        )}
      </div>

      {/* Speed control for voice notes */}
      {!loadError && (
        <button
          type="button"
          onClick={cycleRate}
          className="px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold shrink-0 cursor-pointer"
          style={{ backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text-secondary)' }}
          title="Playback speed"
        >
          {playbackRate}x
        </button>
      )}
    </div>
  );
}
