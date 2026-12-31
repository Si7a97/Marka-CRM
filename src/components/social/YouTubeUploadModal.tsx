import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import type { SocialAccountPublic, YouTubeUploadJobRecord } from '../../types.ts';
import type { Lang } from '../../lib/i18n.ts';
import { socialApi } from '../../lib/socialApi.ts';
import { PlatformIcon } from '../PlatformBadge.tsx';

interface YouTubeUploadModalProps {
  youtubeAccounts: SocialAccountPublic[];
  lang: Lang;
  onClose: () => void;
  onUploaded: (job: YouTubeUploadJobRecord) => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

const DEFAULT_CATEGORIES = [
  { id: '22', title: 'People & Blogs' },
  { id: '27', title: 'Education' },
  { id: '28', title: 'Science & Technology' },
  { id: '24', title: 'Entertainment' },
  { id: '26', title: 'Howto & Style' },
  { id: '25', title: 'News & Politics' },
  { id: '1', title: 'Film & Animation' },
  { id: '10', title: 'Music' },
];

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export function YouTubeUploadModal({
  youtubeAccounts,
  lang,
  onClose,
  onUploaded,
  onToast,
}: YouTubeUploadModalProps) {
  const isAr = lang === 'ar';
  const [accountId, setAccountId] = useState(youtubeAccounts[0]?.id || '');
  const [categories, setCategories] = useState<Array<{ id: string; title: string }>>(DEFAULT_CATEGORIES);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [categoryId, setCategoryId] = useState('22');
  const [privacyStatus, setPrivacyStatus] = useState<'public' | 'unlisted' | 'private'>('private');
  const [useSchedule, setUseSchedule] = useState(false);
  const [publishAtLocal, setPublishAtLocal] = useState('');

  const [sourceMode, setSourceMode] = useState<'file' | 'url'>('file');
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState('');
  const [thumbFile, setThumbFile] = useState<File | null>(null);

  const [uploading, setUploading] = useState(false);
  const [uploadStage, setUploadStage] = useState<string | null>(null);
  const [activeJob, setActiveJob] = useState<YouTubeUploadJobRecord | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pollRef = useRef<number | null>(null);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    socialApi
      .getYouTubeCategories(accountId)
      .then((res) => {
        if (!cancelled && res.categories.length > 0) {
          setCategories(res.categories);
        }
      })
      .catch(() => {
        // Keep fallback default categories
      });
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  useEffect(() => {
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, []);

  const startProcessingPoll = (jobId: string) => {
    if (pollRef.current) window.clearInterval(pollRef.current);
    pollRef.current = window.setInterval(async () => {
      try {
        const res = await socialApi.getYouTubeUploadJob(jobId);
        setActiveJob(res.job);
        if (
          res.job.status === 'completed' ||
          res.job.status === 'scheduled' ||
          res.job.status === 'failed'
        ) {
          if (pollRef.current) window.clearInterval(pollRef.current);
          pollRef.current = null;
        }
      } catch {
        // keep polling transiently
      }
    }, 3000);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!accountId) {
      setError(isAr ? 'اختر قناة YouTube متصلة.' : 'Select a connected YouTube channel.');
      return;
    }
    if (!title.trim()) {
      setError(isAr ? 'عنوان الفيديو مطلوب.' : 'Video title is required.');
      return;
    }
    if (sourceMode === 'file' && !videoFile) {
      setError(isAr ? 'اختر ملف فيديو (MP4 / MOV / WebM).' : 'Choose a video file to upload.');
      return;
    }
    if (sourceMode === 'url' && !videoUrl.trim()) {
      setError(isAr ? 'أدخل رابط الفيديو.' : 'Enter a valid public HTTPS video URL.');
      return;
    }
    if (videoFile && videoFile.size > 28 * 1024 * 1024) {
      setError(isAr ? 'الحد الأقصى للرفع المباشر هو 28 ميجابايت.' : 'Direct upload limit is 28 MB.');
      return;
    }

    let publishAtIso: string | undefined;
    if (useSchedule) {
      const parsed = new Date(publishAtLocal);
      if (!publishAtLocal || Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now() + 60_000) {
        setError(
          isAr
            ? 'اختر موعد نشر مستقبلي (بعد دقيقة على الأقل).'
            : 'Choose a valid future publish date & time (at least 1 minute ahead).'
        );
        return;
      }
      publishAtIso = parsed.toISOString();
    }

    setUploading(true);
    setUploadStage(isAr ? 'جاري تجهيز ملف الفيديو...' : 'Preparing video payload...');
    try {
      const videoBase64 = sourceMode === 'file' && videoFile ? await fileToBase64(videoFile) : undefined;
      const thumbnailBase64 = thumbFile ? await fileToBase64(thumbFile) : undefined;

      setUploadStage(
        isAr
          ? 'جاري الرفع القابل للاستئناف إلى YouTube Data API v3...'
          : 'Uploading via YouTube resumable upload session...'
      );
      const tags = tagsText
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 30);

      const res = await socialApi.uploadYouTubeVideo(accountId, {
        title: title.trim(),
        description: description.trim() || undefined,
        tags,
        categoryId,
        privacyStatus: useSchedule ? 'private' : privacyStatus,
        publishAt: publishAtIso,
        videoBase64,
        videoUrl: sourceMode === 'url' ? videoUrl.trim() : undefined,
        mimeType: videoFile?.type || 'video/mp4',
        fileName: videoFile?.name,
        thumbnailBase64,
        thumbnailMimeType: thumbFile?.type || undefined,
      });

      setActiveJob(res.job);
      setUploadStage(null);
      if (res.thumbnailWarning) {
        onToast(res.thumbnailWarning, 'err');
      } else {
        onToast(
          publishAtIso
            ? isAr
              ? 'تم رفع الفيديو وجدولته على YouTube بنجاح.'
              : 'Video uploaded and scheduled on YouTube.'
            : isAr
              ? 'تم رفع الفيديو إلى YouTube بنجاح.'
              : 'Video uploaded to YouTube successfully.'
        );
      }
      onUploaded(res.job);
      if (res.job.status === 'processing') {
        startProcessingPoll(res.job.id);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : isAr ? 'فشل رفع الفيديو إلى YouTube.' : 'YouTube upload failed.';
      setError(msg);
      setUploadStage(null);
    } finally {
      setUploading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(13, 12, 24, 0.72)' }}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="w-full max-w-xl rounded-2xl border shadow-2xl overflow-hidden max-h-[90vh] flex flex-col"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      >
        {/* Header */}
        <div
          className="px-5 py-4 border-b flex items-center justify-between gap-3"
          style={{ borderColor: 'var(--ar-border)' }}
        >
          <div className="flex items-center gap-2.5">
            <span
              className="w-8 h-8 rounded-lg flex items-center justify-center text-white"
              style={{ backgroundColor: '#FF0000' }}
            >
              <PlatformIcon platform="youtube" className="w-4 h-4" />
            </span>
            <div>
              <h2 className="text-sm font-bold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'رفع فيديو إلى YouTube' : 'Upload Video to YouTube'}
              </h2>
              <p className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr
                  ? 'رفع قابل للاستئناف مع دعم الجدولة الرسمية والصور المصغرة.'
                  : 'Resumable upload with official YouTube scheduling and thumbnail support.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg cursor-pointer"
            style={{ color: 'var(--ar-text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="p-5 space-y-4 overflow-y-auto flex-1">
          {error && (
            <div
              className="rounded-lg p-3 border flex items-start gap-2 text-xs"
              style={{
                backgroundColor: 'var(--ar-danger-soft)',
                borderColor: 'var(--ar-danger)',
                color: 'var(--ar-danger)',
              }}
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {activeJob && (
            <div
              className="rounded-xl p-4 border space-y-2.5"
              style={{
                backgroundColor: 'var(--ar-surface-muted)',
                borderColor: activeJob.status === 'failed' ? 'var(--ar-danger)' : 'var(--ar-success)',
              }}
            >
              <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                <div className="flex items-center gap-2" style={{ color: 'var(--ar-text)' }}>
                  {activeJob.status === 'processing' || activeJob.status === 'uploading' ? (
                    <Loader2 className="w-4 h-4 animate-spin" style={{ color: 'var(--ar-primary-ink)' }} />
                  ) : (
                    <CheckCircle2 className="w-4 h-4" style={{ color: 'var(--ar-success)' }} />
                  )}
                  <span>
                    {activeJob.status === 'scheduled'
                      ? isAr
                        ? 'مجدول للنشر على YouTube'
                        : 'Scheduled on YouTube'
                      : activeJob.status === 'completed'
                        ? isAr
                          ? 'تمت المعالجة بنجاح'
                          : 'Processed & Ready'
                        : isAr
                          ? 'تم الرفع — جاري معالجة الفيديو في YouTube...'
                          : 'Uploaded — YouTube is processing video...'}
                  </span>
                </div>
                <span className="font-mono tabular-nums text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                  {activeJob.progressPercent}%
                </span>
              </div>
              <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--ar-border)' }}>
                <div
                  className="h-full transition-all duration-300"
                  style={{
                    width: `${activeJob.progressPercent}%`,
                    backgroundColor: activeJob.status === 'failed' ? 'var(--ar-danger)' : 'var(--ar-success)',
                  }}
                />
              </div>
              {activeJob.permalink && (
                <a
                  href={activeJob.permalink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs font-semibold hover:underline"
                  style={{ color: 'var(--ar-primary-ink)' }}
                >
                  <span>{isAr ? 'فتح الفيديو على YouTube' : 'Open video on YouTube'}</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1 sm:col-span-2">
              <label className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'القناة المستهدفة' : 'Target YouTube Channel'}
              </label>
              <select
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                className="ar-input w-full rounded-lg px-3 py-2 text-xs"
                disabled={uploading}
              >
                {youtubeAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.accountName} {acc.username ? `(${acc.username})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1 sm:col-span-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'عنوان الفيديو' : 'Video Title'} *
                </label>
                <span className="text-[11px] tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                  {title.length}/100
                </span>
              </div>
              <input
                type="text"
                maxLength={100}
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={isAr ? 'أدخل عنواناً واضحاً للفيديو' : 'Enter a clear video title'}
                className="ar-input w-full rounded-lg px-3 py-2 text-xs"
                disabled={uploading}
              />
            </div>

            <div className="space-y-1 sm:col-span-2">
              <label className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'الوصف' : 'Description'}
              </label>
              <textarea
                rows={3}
                maxLength={5000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder={isAr ? 'وصف الفيديو والروابط والكلمات المفتاحية...' : 'Video description, chapters, links...'}
                className="ar-input w-full rounded-lg px-3 py-2 text-xs resize-y"
                disabled={uploading}
              />
            </div>

            {/* Video Source */}
            <div className="space-y-2 sm:col-span-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold flex items-center gap-1.5" style={{ color: 'var(--ar-text)' }}>
                  <Video className="w-3.5 h-3.5" />
                  <span>{isAr ? 'ملف الفيديو' : 'Video Source'} *</span>
                </label>
                <div className="flex items-center gap-1 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setSourceMode('file')}
                    className="px-2 py-0.5 rounded font-medium cursor-pointer"
                    style={{
                      backgroundColor: sourceMode === 'file' ? 'var(--ar-primary-soft)' : 'transparent',
                      color: sourceMode === 'file' ? 'var(--ar-primary-ink)' : 'var(--ar-text-muted)',
                    }}
                  >
                    {isAr ? 'رفع ملف' : 'Upload File'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSourceMode('url')}
                    className="px-2 py-0.5 rounded font-medium cursor-pointer"
                    style={{
                      backgroundColor: sourceMode === 'url' ? 'var(--ar-primary-soft)' : 'transparent',
                      color: sourceMode === 'url' ? 'var(--ar-primary-ink)' : 'var(--ar-text-muted)',
                    }}
                  >
                    {isAr ? 'رابط HTTPS' : 'HTTPS URL'}
                  </button>
                </div>
              </div>

              {sourceMode === 'file' ? (
                <label
                  className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg border border-dashed cursor-pointer text-xs"
                  style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}
                >
                  <span className="truncate" style={{ color: videoFile ? 'var(--ar-text)' : 'var(--ar-text-muted)' }}>
                    {videoFile
                      ? `${videoFile.name} (${(videoFile.size / (1024 * 1024)).toFixed(2)} MB)`
                      : isAr
                        ? 'اختر ملف MP4 أو MOV أو WebM (حتى 28 ميجابايت)'
                        : 'Select MP4, MOV, or WebM video (up to 28 MB)'}
                  </span>
                  <Upload className="w-4 h-4 shrink-0" style={{ color: 'var(--ar-primary-ink)' }} />
                  <input
                    type="file"
                    accept="video/mp4,video/quicktime,video/webm"
                    className="hidden"
                    disabled={uploading}
                    onChange={(e) => setVideoFile(e.target.files?.[0] || null)}
                  />
                </label>
              ) : (
                <input
                  type="url"
                  value={videoUrl}
                  onChange={(e) => setVideoUrl(e.target.value)}
                  placeholder="https://cdn.example.com/video.mp4"
                  className="ar-input w-full rounded-lg px-3 py-2 text-xs"
                  disabled={uploading}
                />
              )}
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'التصنيف' : 'Category'}
              </label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="ar-input w-full rounded-lg px-3 py-2 text-xs"
                disabled={uploading}
              >
                {categories.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.title}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'الخصوصية' : 'Privacy'}
              </label>
              <select
                value={useSchedule ? 'private' : privacyStatus}
                onChange={(e) => setPrivacyStatus(e.target.value as 'public' | 'unlisted' | 'private')}
                className="ar-input w-full rounded-lg px-3 py-2 text-xs"
                disabled={uploading || useSchedule}
              >
                <option value="private">{isAr ? 'خاص (Private)' : 'Private'}</option>
                <option value="unlisted">{isAr ? 'غير مدرج (Unlisted)' : 'Unlisted'}</option>
                <option value="public">{isAr ? 'عام (Public)' : 'Public'}</option>
              </select>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'الوسوم (مفصولة بفاصلة)' : 'Tags (comma-separated)'}
              </label>
              <input
                type="text"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                placeholder="marka, tutorial, demo"
                className="ar-input w-full rounded-lg px-3 py-2 text-xs"
                disabled={uploading}
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold flex items-center gap-1" style={{ color: 'var(--ar-text)' }}>
                <ImageIcon className="w-3.5 h-3.5" />
                <span>{isAr ? 'صورة مصغرة (اختياري)' : 'Custom Thumbnail (optional)'}</span>
              </label>
              <label
                className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border cursor-pointer text-xs"
                style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}
              >
                <span className="truncate" style={{ color: thumbFile ? 'var(--ar-text)' : 'var(--ar-text-muted)' }}>
                  {thumbFile ? thumbFile.name : isAr ? 'JPEG / PNG (حتى 2 ميجابايت)' : 'JPEG / PNG (max 2 MB)'}
                </span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                  disabled={uploading}
                  onChange={(e) => setThumbFile(e.target.files?.[0] || null)}
                />
              </label>
            </div>

            {/* Native YouTube Scheduling */}
            <div
              className="sm:col-span-2 rounded-lg p-3 border space-y-2"
              style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}
            >
              <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer" style={{ color: 'var(--ar-text)' }}>
                <input
                  type="checkbox"
                  checked={useSchedule}
                  onChange={(e) => setUseSchedule(e.target.checked)}
                  disabled={uploading}
                />
                <CalendarClock className="w-3.5 h-3.5" style={{ color: 'var(--ar-primary-ink)' }} />
                <span>{isAr ? 'جدولة النشر رسمياً عبر YouTube (publishAt)' : 'Schedule publication via YouTube (publishAt)'}</span>
              </label>
              {useSchedule && (
                <div className="space-y-1">
                  <input
                    type="datetime-local"
                    value={publishAtLocal}
                    onChange={(e) => setPublishAtLocal(e.target.value)}
                    className="ar-input w-full rounded-lg px-3 py-1.5 text-xs"
                    disabled={uploading}
                  />
                  <p className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr
                      ? 'سيُرفع الفيديو بخصوصية "خاص" ثم ينشره YouTube تلقائياً في الموعد المحدد.'
                      : 'YouTube Data API v3 uploads scheduled videos as Private and publishes them automatically at publishAt.'}
                  </p>
                </div>
              )}
            </div>
          </div>

          {uploadStage && (
            <div className="flex items-center gap-2 text-xs font-medium" style={{ color: 'var(--ar-primary-ink)' }}>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>{uploadStage}</span>
            </div>
          )}

          <div className="pt-2 flex items-center justify-end gap-2 border-t" style={{ borderColor: 'var(--ar-border)' }}>
            <button
              type="button"
              onClick={onClose}
              className="ar-btn-secondary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer"
            >
              {activeJob ? (isAr ? 'إغلاق' : 'Close') : isAr ? 'إلغاء' : 'Cancel'}
            </button>
            <button
              type="submit"
              disabled={uploading}
              className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
              <span>
                {useSchedule
                  ? isAr
                    ? 'رفع وجدولة'
                    : 'Upload & Schedule'
                  : isAr
                    ? 'رفع إلى YouTube'
                    : 'Upload to YouTube'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
