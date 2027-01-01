import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  Image as ImageIcon,
  Link2,
  Loader2,
  Save,
  Send,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import type {
  DriveConnectionStatus,
  DriveContentItem,
  SocialAccountPublic,
  SocialContentItemRecord,
  SocialMediaAttachment,
  SocialPlatform,
  StorageFileRecord,
} from '../types.ts';
import type { Lang } from '../lib/i18n.ts';
import { driveApi } from '../lib/driveApi.ts';
import { formatLimitBytes, PLATFORM_MEDIA_LIMITS, validateMediaForDestinations } from '../lib/socialMediaLimits.ts';
import { socialApi } from '../lib/socialApi.ts';
import { PlatformIcon } from './PlatformBadge.tsx';
import { MarkaFilePickerModal } from './storage/MarkaFilePickerModal.tsx';

interface SocialPostComposerProps {
  accounts: SocialAccountPublic[];
  lang: Lang;
  canManage: boolean;
  editingItem?: SocialContentItemRecord | null;
  onCancelEdit?: () => void;
  onSaved: (item: SocialContentItemRecord, action: 'draft' | 'schedule' | 'publish_now') => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

const PLATFORM_ACCENT: Record<SocialPlatform, string> = {
  facebook: '#1877F2',
  instagram: '#E1306C',
  tiktok: '#111111',
  youtube: '#FF0000',
};

const COMMON_TIMEZONES = [
  'Africa/Cairo',
  'Asia/Riyadh',
  'Asia/Dubai',
  'Asia/Kuwait',
  'Asia/Amman',
  'Europe/London',
  'Europe/Paris',
  'America/New_York',
  'America/Los_Angeles',
  'UTC',
];

function getDefaultTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Africa/Cairo';
  } catch {
    return 'Africa/Cairo';
  }
}

function toDatetimeLocalValue(iso?: string): string {
  if (!iso) {
    const d = new Date(Date.now() + 60 * 60 * 1000);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function isSafeDisplayUrl(raw?: string): boolean {
  if (!raw) return false;
  if (
    raw.startsWith('/api/v1/social/media/') ||
    raw.startsWith('/api/v1/storage/signed/') ||
    raw.startsWith('/api/v1/drive/preview/') ||
    raw.startsWith('/api/v1/drive/thumbnail/')
  ) {
    return true;
  }
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function SocialPostComposer({
  accounts,
  lang,
  canManage,
  editingItem,
  onCancelEdit,
  onSaved,
  onToast,
}: SocialPostComposerProps) {
  const isAr = lang === 'ar';
  const enabledAccounts = useMemo(
    () => accounts.filter((a) => a.status === 'connected' && a.enabled !== false),
    [accounts]
  );

  const [selectedIds, setSelectedIds] = useState<string[]>(() => {
    if (editingItem) {
      return editingItem.targets
        .map((t) => t.accountId)
        .filter((id) => enabledAccounts.some((a) => a.id === id));
    }
    return enabledAccounts.length > 0 ? [enabledAccounts[0].id] : [];
  });
  const [caption, setCaption] = useState(editingItem?.caption || '');
  const [link, setLink] = useState(editingItem?.link || '');
  const [media, setMedia] = useState<SocialMediaAttachment[]>(editingItem?.media || []);
  const [urlInput, setUrlInput] = useState('');
  const [urlKind, setUrlKind] = useState<'image' | 'video'>('image');
  const [uploading, setUploading] = useState(false);
  const [uploadTarget, setUploadTarget] = useState<'drive' | 'temp' | null>(null);
  const [uploadProgressText, setUploadProgressText] = useState<string | null>(null);
  const [uploadProgressPct, setUploadProgressPct] = useState(0);
  const [storagePickerOpen, setStoragePickerOpen] = useState(false);
  const [driveStatus, setDriveStatus] = useState<DriveConnectionStatus | null>(null);
  const [connectingDrive, setConnectingDrive] = useState(false);

  useEffect(() => {
    let cancelled = false;
    driveApi
      .getStatus(false)
      .then((res) => {
        if (!cancelled) setDriveStatus(res.status);
      })
      .catch(() => {
        // non-blocking
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleConnectDrive = async () => {
    setConnectingDrive(true);
    try {
      const res = await driveApi.getPersonalOAuthUrl('/app/social');
      if (res.authUrl) window.location.assign(res.authUrl);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to start Google Drive authorization.', 'err');
      setConnectingDrive(false);
    }
  };

  const [overridesOpen, setOverridesOpen] = useState(false);
  const [captionOverrides, setCaptionOverrides] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const t of editingItem?.targets || []) {
      if (t.captionOverride) map[t.accountId] = t.captionOverride;
    }
    return map;
  });
  const [linkOverrides, setLinkOverrides] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    for (const t of editingItem?.targets || []) {
      if (t.linkOverride) map[t.accountId] = t.linkOverride;
    }
    return map;
  });

  const [tiktokMode, setTiktokMode] = useState<'direct' | 'draft'>(editingItem?.tiktokMode || 'draft');
  const [tiktokPrivacy, setTiktokPrivacy] = useState<'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'SELF_ONLY'>(
    editingItem?.tiktokPrivacyLevel || 'SELF_ONLY'
  );
  const [youtubeTitle, setYoutubeTitle] = useState(editingItem?.youtubeTitle || '');
  const [youtubeTagsText, setYoutubeTagsText] = useState((editingItem?.youtubeTags || []).join(', '));
  const [youtubeCategoryId, setYoutubeCategoryId] = useState(editingItem?.youtubeCategoryId || '22');
  const [youtubePrivacy, setYoutubePrivacy] = useState<'public' | 'unlisted' | 'private'>(
    editingItem?.youtubePrivacyStatus || 'private'
  );
  const [youtubeThumbnailUrl, setYoutubeThumbnailUrl] = useState(editingItem?.youtubeThumbnailUrl || '');

  const [showSchedule, setShowSchedule] = useState(editingItem?.status === 'scheduled');
  const [scheduledLocal, setScheduledLocal] = useState(toDatetimeLocalValue(editingItem?.scheduledFor));
  const [timezone, setTimezone] = useState(editingItem?.timezone || getDefaultTimezone());
  const [previewPlatform, setPreviewPlatform] = useState<SocialPlatform>('facebook');
  const [submitting, setSubmitting] = useState<'draft' | 'schedule' | 'publish_now' | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const localFileInputRef = useRef<HTMLInputElement | null>(null);

  const timezoneOptions = useMemo(() => {
    const base = new Set(COMMON_TIMEZONES);
    const local = getDefaultTimezone();
    if (local) base.add(local);
    if (timezone) base.add(timezone);
    return Array.from(base);
  }, [timezone]);

  const selectedAccounts = useMemo(
    () => enabledAccounts.filter((a) => selectedIds.includes(a.id)),
    [enabledAccounts, selectedIds]
  );

  const hasFacebook = selectedAccounts.some((a) => a.platform === 'facebook');
  const hasInstagram = selectedAccounts.some((a) => a.platform === 'instagram');
  const hasTikTok = selectedAccounts.some((a) => a.platform === 'tiktok');
  const hasYouTube = selectedAccounts.some((a) => a.platform === 'youtube');
  const hasVideo = media.some((m) => m.type === 'video');
  const hasImage = media.some((m) => m.type === 'image');

  const selectedPlatforms = useMemo(() => {
    const list: SocialPlatform[] = [];
    if (hasFacebook) list.push('facebook');
    if (hasInstagram) list.push('instagram');
    if (hasTikTok) list.push('tiktok');
    if (hasYouTube) list.push('youtube');
    return list;
  }, [hasFacebook, hasInstagram, hasTikTok, hasYouTube]);

  const activePreviewPlatform: SocialPlatform = selectedPlatforms.includes(previewPlatform)
    ? previewPlatform
    : selectedPlatforms[0] || 'facebook';

  const validationIssues = useMemo(() => {
    const issues: Array<{ level: 'error' | 'warn'; text: string }> = [];
    if (selectedAccounts.length === 0) {
      issues.push({
        level: 'error',
        text: isAr ? 'اختر حساباً مفعّلاً واحداً على الأقل.' : 'Select at least one enabled connected account.',
      });
    }
    for (const acc of selectedAccounts) {
      const effectiveText = (captionOverrides[acc.id] ?? caption).trim();
      const effectiveLink = (linkOverrides[acc.id] ?? link).trim();
      if (acc.platform === 'facebook' && !effectiveText && !effectiveLink && media.length === 0) {
        issues.push({
          level: 'error',
          text: isAr
            ? `${acc.accountName}: أضف نصاً أو رابطاً أو صورة/فيديو للنشر على فيسبوك.`
            : `${acc.accountName} (Facebook): Add a caption, link, image, or video.`,
        });
      }
      if (acc.platform === 'instagram') {
        if (!hasImage && !hasVideo) {
          issues.push({
            level: 'error',
            text: isAr
              ? `${acc.accountName}: النشر على Instagram يتطلب صورة أو فيديو.`
              : `${acc.accountName} (Instagram): Requires at least one image or video.`,
          });
        } else if (acc.accountType === 'instagram_business' && !hasImage && hasVideo) {
          issues.push({
            level: 'error',
            text: isAr
              ? `${acc.accountName}: ربط Instagram القديم عبر Facebook يدعم الصور فقط. استخدم Instagram Login للفيديو.`
              : `${acc.accountName} (Legacy Instagram): Only image publishing is supported via Facebook Page connection. Use Instagram Login for video/Reels.`,
          });
        }
        if (effectiveText.length > 2200) {
          issues.push({
            level: 'error',
            text: isAr
              ? `${acc.accountName}: الوصف يتجاوز حد Instagram (2200 حرف).`
              : `${acc.accountName} (Instagram): Caption exceeds 2,200 character limit.`,
          });
        }
      }
      if (acc.platform === 'tiktok') {
        if (!hasImage && !hasVideo) {
          issues.push({
            level: 'error',
            text: isAr
              ? `${acc.accountName}: النشر على TikTok يتطلب فيديو أو صورة JPEG/WebP.`
              : `${acc.accountName} (TikTok): Requires a video or JPEG/WebP image URL.`,
          });
        }
        const badPhoto = media.some(
          (m) => m.type === 'image' && m.mimeType && m.mimeType !== 'image/jpeg' && m.mimeType !== 'image/webp'
        );
        if (badPhoto) {
          issues.push({
            level: 'warn',
            text: isAr
              ? `${acc.accountName}: يدعم TikTok صور JPEG وWebP فقط (وليس PNG/GIF).`
              : `${acc.accountName} (TikTok): Photo carousels support JPEG and WebP only (PNG/GIF may be rejected by TikTok).`,
          });
        }
        if (effectiveText.length > 2200) {
          issues.push({
            level: 'warn',
            text: isAr
              ? `${acc.accountName}: النص طويل لـ TikTok (يفضّل أقل من 2200 حرف).`
              : `${acc.accountName} (TikTok): Caption exceeds 2,200 characters.`,
          });
        }
      }
      if (acc.platform === 'youtube') {
        if (!hasVideo) {
          issues.push({
            level: 'error',
            text: isAr
              ? `${acc.accountName}: النشر على YouTube يتطلب مرفق فيديو (MP4 / MOV / WebM).`
              : `${acc.accountName} (YouTube): Requires a video attachment (MP4, MOV, or WebM).`,
          });
        }
        if (!(youtubeTitle.trim() || effectiveText.trim())) {
          issues.push({
            level: 'error',
            text: isAr
              ? `${acc.accountName}: أدخل عنواناً لفيديو YouTube.`
              : `${acc.accountName} (YouTube): Provide a video title.`,
          });
        }
      }
    }
    // Destination-specific documented media limit checks (no arbitrary global 10/25MB cap)
    if (selectedPlatforms.length > 0 && media.length > 0) {
      for (const att of media) {
        if (att.sizeBytes && att.sizeBytes > 0) {
          const destIssues = validateMediaForDestinations({
            mediaType: att.type,
            sizeBytes: att.sizeBytes,
            mimeType: att.mimeType,
            fileName: att.fileName,
            platforms: selectedPlatforms,
          });
          for (const iss of destIssues) {
            issues.push({ level: iss.level, text: iss.message });
          }
        }
      }
    }
    return issues;
  }, [selectedAccounts, selectedPlatforms, captionOverrides, caption, linkOverrides, link, media, hasImage, hasVideo, youtubeTitle, isAr]);

  const hasBlockingErrors = validationIssues.some((i) => i.level === 'error');

  const toggleAccount = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const isSupportedMediaFile = (file: File): { ok: boolean; isVid: boolean; isImg: boolean } => {
    const mime = (file.type || '').toLowerCase();
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    const blockedExts = new Set(['svg', 'svgz', 'html', 'htm', 'xml', 'js', 'mjs', 'cjs', 'php', 'exe', 'sh', 'bat', 'cmd', 'msi', 'ps1']);
    if (blockedExts.has(ext) || mime.includes('svg') || mime.includes('html') || mime.includes('xml')) {
      return { ok: false, isVid: false, isImg: false };
    }
    const imgExts = new Set(['jpg', 'jpeg', 'jpe', 'jfif', 'png', 'apng', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'heic', 'heif', 'avif', 'jp2', 'j2k', 'ico']);
    const vidExts = new Set(['mp4', 'm4v', 'mov', 'qt', 'webm', 'mkv', 'avi', 'wmv', 'flv', '3gp', '3gpp', '3g2', 'mpeg', 'mpg', 'ts', 'ogv', 'asf']);
    const isImg = mime.startsWith('image/') || imgExts.has(ext);
    const isVid = mime.startsWith('video/') || vidExts.has(ext);
    return { ok: isImg || isVid, isVid, isImg };
  };

  const handleLocalTempUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    if (media.length + files.length > 10) {
      onToast(isAr ? 'الحد الأقصى 10 ملفات وسائط لكل منشور.' : 'Maximum 10 media files per post.', 'err');
      return;
    }
    setUploading(true);
    setUploadTarget('temp');
    setUploadProgressPct(0);
    try {
      const uploaded: SocialMediaAttachment[] = [];
      const arr = Array.from(files);
      for (let i = 0; i < arr.length; i++) {
        const file = arr[i];
        const check = isSupportedMediaFile(file);
        if (!check.ok) {
          onToast(
            isAr
              ? `تنسيق غير مدعوم أو غير آمن (${file.name}). اختر صورة أو فيديو.`
              : `Unsupported or blocked format (${file.name}). Choose an image or video file.`,
            'err'
          );
          continue;
        }
        if (file.size > 5 * 1024 * 1024 * 1024) {
          onToast(
            isAr
              ? `الملف "${file.name}" يتجاوز الحد المؤقت للسيرفر (5 GB). استخدم Google Drive للملفات الأكبر.`
              : `"${file.name}" exceeds the 5 GB temporary server upload limit. Use Google Drive for larger files.`,
            'err'
          );
          continue;
        }
        setUploadProgressText(`${file.name} (${i + 1}/${arr.length})`);
        setUploadProgressPct(0);
        const att = await socialApi.uploadMediaStream(file, {
          onProgress: (pct) => setUploadProgressPct(pct),
        });
        uploaded.push(att);
      }
      if (uploaded.length > 0) {
        setMedia((prev) => [...prev, ...uploaded]);
        onToast(
          isAr
            ? `تم رفع ${uploaded.length} ملف مؤقتاً على السيرفر. سيتم تحويله تلقائياً وحذفه مباشرة بعد النشر.`
            : `Uploaded ${uploaded.length} file(s) temporarily. They will be auto-converted and deleted right after publishing.`
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : isAr ? 'فشل رفع الملف.' : 'Temporary upload failed.', 'err');
    } finally {
      setUploading(false);
      setUploadTarget(null);
      setUploadProgressText(null);
      setUploadProgressPct(0);
      if (localFileInputRef.current) localFileInputRef.current.value = '';
    }
  };

  const handleFileUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    if (media.length + files.length > 10) {
      onToast(isAr ? 'الحد الأقصى 10 ملفات وسائط لكل منشور.' : 'Maximum 10 media files per post.', 'err');
      return;
    }
    setUploading(true);
    setUploadTarget('drive');
    setUploadProgressPct(0);
    try {
      const uploaded: SocialMediaAttachment[] = [];
      const arr = Array.from(files);
      for (let i = 0; i < arr.length; i++) {
        const file = arr[i];
        const mime = (file.type || '').toLowerCase();
        const check = isSupportedMediaFile(file);
        const isImg = check.isImg;
        const isVid = check.isVid;
        if (!check.ok) {
          onToast(
            isAr
              ? `تنسيق غير مدعوم (${file.name}). اختر صورة أو فيديو.`
              : `Unsupported format (${file.name}). Choose an image or video file.`,
            'err'
          );
          continue;
        }
        // Validate against currently selected destination platforms if any are chosen
        if (selectedPlatforms.length > 0) {
          const destIssues = validateMediaForDestinations({
            mediaType: isVid ? 'video' : 'image',
            sizeBytes: file.size,
            mimeType: mime,
            fileName: file.name,
            platforms: selectedPlatforms,
          });
          const firstError = destIssues.find((d) => d.level === 'error');
          if (firstError) {
            onToast(firstError.message, 'err');
            continue;
          }
        }
        setUploadProgressText(`${file.name} (${i + 1}/${arr.length})`);
        const item = await driveApi.uploadFileResumable(file, {
          onProgress: (p) => setUploadProgressPct(p.percent),
        });
        uploaded.push({
          id: `gd_${item.id}`,
          type: isVid ? 'video' : 'image',
          url: item.previewUrl || item.thumbnailUrl || '',
          previewUrl: item.previewUrl,
          thumbnailUrl: item.thumbnailUrl,
          driveFileId: item.id,
          driveOwnerUserId: item.ownerUserId,
          driveConnectionScope: item.connectionScope,
          driveWebViewLink: item.webViewLink,
          mimeType: item.mimeType,
          fileName: item.name,
          sizeBytes: item.sizeBytes,
          source: 'google_drive',
        });
      }
      if (uploaded.length > 0) {
        setMedia((prev) => [...prev, ...uploaded]);
        onToast(
          isAr
            ? `تم رفع ${uploaded.length} ملف مباشرة إلى مجلد content في Google Drive.`
            : `Uploaded ${uploaded.length} file(s) directly to your Google Drive content folder.`
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Google Drive upload failed.', 'err');
    } finally {
      setUploading(false);
      setUploadTarget(null);
      setUploadProgressText(null);
      setUploadProgressPct(0);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleAddMediaUrl = () => {
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('Invalid protocol');
    } catch {
      onToast(isAr ? 'أدخل رابط HTTP/HTTPS صالحاً.' : 'Enter a valid HTTP/HTTPS media URL.', 'err');
      return;
    }
    if (media.length >= 10) {
      onToast(isAr ? 'الحد الأقصى 10 ملفات وسائط.' : 'Maximum 10 media attachments.', 'err');
      return;
    }
    setMedia((prev) => [
      ...prev,
      {
        id: `url_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type: urlKind,
        url: trimmed,
        source: 'url',
      },
    ]);
    setUrlInput('');
  };

  const handleSubmit = async (action: 'draft' | 'schedule' | 'publish_now') => {
    if (!canManage) {
      onToast(isAr ? 'ليست لديك صلاحية النشر.' : 'You do not have permission to publish.', 'err');
      return;
    }
    if (selectedIds.length === 0) {
      onToast(isAr ? 'اختر حساباً مفعّلاً واحداً على الأقل.' : 'Select at least one enabled account.', 'err');
      return;
    }
    if (action !== 'draft' && hasBlockingErrors) {
      onToast(
        isAr ? 'يرجى معالجة الأخطاء الظاهرة قبل النشر أو الجدولة.' : 'Please resolve the validation errors before proceeding.',
        'err'
      );
      return;
    }

    let scheduledForIso: string | undefined;
    if (action === 'schedule') {
      if (!scheduledLocal) {
        onToast(isAr ? 'حدد تاريخ ووقت الجدولة.' : 'Select a scheduled date and time.', 'err');
        return;
      }
      const parsed = new Date(scheduledLocal);
      if (Number.isNaN(parsed.getTime()) || parsed.getTime() < Date.now() - 30_000) {
        onToast(isAr ? 'يجب أن يكون وقت الجدولة في المستقبل.' : 'Scheduled time must be in the future.', 'err');
        return;
      }
      scheduledForIso = parsed.toISOString();
    }

    const parsedYtTags = youtubeTagsText
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 30);

    const targetsPayload = selectedIds.map((accountId) => ({
      accountId,
      ...(captionOverrides[accountId]?.trim() ? { captionOverride: captionOverrides[accountId].trim() } : {}),
      ...(linkOverrides[accountId]?.trim() ? { linkOverride: linkOverrides[accountId].trim() } : {}),
      tiktokMode,
      tiktokPrivacyLevel: tiktokPrivacy,
      ...(hasYouTube
        ? {
            youtubeTitle: (youtubeTitle || caption).trim().slice(0, 100) || undefined,
            youtubeDescription: caption.trim().slice(0, 5000) || undefined,
            youtubeTags: parsedYtTags.length ? parsedYtTags : undefined,
            youtubeCategoryId: youtubeCategoryId || '22',
            youtubePrivacyStatus: youtubePrivacy,
            youtubeThumbnailUrl: youtubeThumbnailUrl.trim() || undefined,
          }
        : {}),
    }));

    setSubmitting(action);
    try {
      let item: SocialContentItemRecord;
      if (editingItem && action !== 'publish_now') {
        const res = await socialApi.updateContent(editingItem.id, {
          caption,
          link: link.trim() || null,
          media,
          targets: targetsPayload,
          status: action === 'schedule' ? 'scheduled' : 'draft',
          scheduledFor: action === 'schedule' ? scheduledForIso || null : null,
          timezone,
          tiktokMode,
          tiktokPrivacyLevel: tiktokPrivacy,
          ...(hasYouTube
            ? {
                youtubeTitle: (youtubeTitle || caption).trim().slice(0, 100) || undefined,
                youtubeDescription: caption.trim().slice(0, 5000) || undefined,
                youtubeTags: parsedYtTags.length ? parsedYtTags : undefined,
                youtubeCategoryId: youtubeCategoryId || '22',
                youtubePrivacyStatus: youtubePrivacy,
                youtubeThumbnailUrl: youtubeThumbnailUrl.trim() || undefined,
              }
            : {}),
        });
        item = res.item;
      } else if (editingItem && action === 'publish_now') {
        await socialApi.updateContent(editingItem.id, {
          caption,
          link: link.trim() || null,
          media,
          targets: targetsPayload,
          tiktokMode,
          tiktokPrivacyLevel: tiktokPrivacy,
        });
        const res = await socialApi.publishContentNow(editingItem.id);
        item = res.item;
      } else {
        const res = await socialApi.createContent({
          action,
          caption,
          link: link.trim() || undefined,
          media,
          targets: targetsPayload,
          scheduledFor: scheduledForIso,
          timezone,
          tiktokMode,
          tiktokPrivacyLevel: tiktokPrivacy,
          ...(hasYouTube
            ? {
                youtubeTitle: (youtubeTitle || caption).trim().slice(0, 100) || undefined,
                youtubeDescription: caption.trim().slice(0, 5000) || undefined,
                youtubeTags: parsedYtTags.length ? parsedYtTags : undefined,
                youtubeCategoryId: youtubeCategoryId || '22',
                youtubePrivacyStatus: youtubePrivacy,
                youtubeThumbnailUrl: youtubeThumbnailUrl.trim() || undefined,
              }
            : {}),
        });
        item = res.item;
      }
      onSaved(item, action);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Action failed.', 'err');
    } finally {
      setSubmitting(null);
    }
  };

  if (enabledAccounts.length === 0) {
    return (
      <div className="ar-surface rounded-xl p-8 text-center space-y-2">
        <AlertCircle className="w-8 h-8 mx-auto" style={{ color: 'var(--ar-warning)' }} />
        <div className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
          {isAr ? 'لا توجد حسابات مفعّلة للنشر' : 'No Enabled Connected Accounts'}
        </div>
        <p className="text-xs max-w-md mx-auto" style={{ color: 'var(--ar-text-muted)' }}>
          {isAr
            ? 'اربط حساباً عبر OAuth وفعّله من إعدادات التواصل الاجتماعي للبدء في إنشاء المنشورات وجدولتها.'
            : 'Connect and enable a Facebook Page, Instagram, or TikTok account inside Settings → Social Media to start composing and scheduling posts.'}
        </p>
      </div>
    );
  }

  const previewAccount =
    selectedAccounts.find((a) => a.platform === activePreviewPlatform) || selectedAccounts[0] || enabledAccounts[0];
  const previewText = (captionOverrides[previewAccount?.id || ''] ?? caption).trim();
  const previewLink = (linkOverrides[previewAccount?.id || ''] ?? link).trim();
  const firstMedia = media[0];
  const firstMediaSrc = firstMedia?.previewUrl || firstMedia?.url;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
      {/* Left: Editor Column */}
      <div className="xl:col-span-7 ar-surface rounded-xl p-5 space-y-5">
        <div className="flex items-center justify-between gap-2 border-b pb-3" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          <div>
            <h3 className="text-sm font-bold" style={{ color: 'var(--ar-text)' }}>
              {editingItem
                ? isAr
                  ? 'تعديل المسودة / المنشور المجدول'
                  : 'Edit Draft / Scheduled Post'
                : isAr
                  ? 'إنشاء منشور جديد'
                  : 'New Post Composer'}
            </h3>
            <p className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr
                ? 'انشر مباشرة أو احفظ كمسودة أو جدول النشر على حساباتك المفعلة.'
                : 'Publish immediately, save as draft, or schedule across your enabled accounts.'}
            </p>
          </div>
          {editingItem && onCancelEdit && (
            <button
              type="button"
              onClick={onCancelEdit}
              className="ar-btn-secondary px-2.5 py-1 rounded-lg text-xs cursor-pointer flex items-center gap-1"
            >
              <X className="w-3.5 h-3.5" />
              <span>{isAr ? 'إلغاء' : 'Cancel'}</span>
            </button>
          )}
        </div>

        {/* Account Multi-Select */}
        <div className="space-y-2">
          <div className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'الحسابات والصفحات المستهدفة' : 'Target Accounts & Pages'}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {enabledAccounts.map((acc) => {
              const checked = selectedIds.includes(acc.id);
              return (
                <button
                  key={acc.id}
                  type="button"
                  onClick={() => toggleAccount(acc.id)}
                  className="flex items-center justify-between gap-2 p-2.5 rounded-lg border text-start cursor-pointer transition-colors"
                  style={{
                    borderColor: checked ? PLATFORM_ACCENT[acc.platform] : 'var(--ar-border)',
                    backgroundColor: checked ? 'var(--ar-primary-soft)' : 'var(--ar-surface-muted)',
                  }}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-7 h-7 rounded-full flex items-center justify-center text-white shrink-0"
                      style={{ backgroundColor: PLATFORM_ACCENT[acc.platform] }}
                    >
                      <PlatformIcon platform={acc.platform} className="w-3.5 h-3.5" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold truncate" style={{ color: 'var(--ar-text)' }}>
                        {acc.accountName}
                      </div>
                      <div className="text-[10px] truncate" style={{ color: 'var(--ar-text-muted)' }}>
                        {acc.accountType === 'instagram_login'
                          ? 'Instagram Login'
                          : acc.accountType === 'instagram_business'
                            ? 'Instagram (Legacy)'
                            : acc.accountType === 'facebook_page'
                              ? 'Facebook Page'
                              : 'TikTok'}
                      </div>
                    </div>
                  </div>
                  <span
                    className="w-4 h-4 rounded flex items-center justify-center shrink-0 border"
                    style={{
                      backgroundColor: checked ? PLATFORM_ACCENT[acc.platform] : 'transparent',
                      borderColor: checked ? PLATFORM_ACCENT[acc.platform] : 'var(--ar-border)',
                    }}
                  >
                    {checked && <Check className="w-3 h-3 text-white" />}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Caption */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label className="text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
              {isAr ? 'النص / الوصف (Caption)' : 'Caption / Post Text'}
            </label>
            <span className="text-[11px] font-mono tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
              {caption.length} {hasInstagram || hasTikTok ? '/ 2,200' : 'chars'}
            </span>
          </div>
          <textarea
            rows={5}
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            placeholder={
              isAr ? 'اكتب محتوى المنشور هنا...' : 'Write your post caption, announcement, or call to action...'
            }
            className="ar-input w-full rounded-lg px-3 py-2.5 text-sm leading-relaxed resize-y"
          />
        </div>

        {/* Optional Link (Facebook) */}
        {hasFacebook && (
          <div className="space-y-1.5">
            <label className="text-xs font-semibold flex items-center gap-1.5" style={{ color: 'var(--ar-text)' }}>
              <Link2 className="w-3.5 h-3.5" />
              <span>{isAr ? 'رابط خارجي اختياري (Facebook فقط)' : 'Optional Link (Facebook Pages)'}</span>
            </label>
            <input
              type="url"
              value={link}
              onChange={(e) => setLink(e.target.value)}
              placeholder="https://example.com/landing-page"
              className="ar-input w-full rounded-lg px-3 py-2 text-xs font-mono"
              dir="ltr"
            />
          </div>
        )}

        {/* Media Attachments: Google Drive-First Direct Resumable Upload + Drive Browser + Optional URL */}
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold flex items-center gap-1.5" style={{ color: 'var(--ar-text)' }}>
              <Cloud className="w-3.5 h-3.5" style={{ color: 'var(--ar-primary-ink)' }} />
              <span>{isAr ? 'الوسائط (من الجهاز مؤقتاً أو Google Drive)' : 'Media (Device Temp Upload or Google Drive)'}</span>
            </div>
            <span className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
              {media.length}/10 ·{' '}
              {selectedPlatforms.length > 0
                ? selectedPlatforms
                    .map((p) => {
                      const lim = PLATFORM_MEDIA_LIMITS[p];
                      return `${lim.label}: ${formatLimitBytes(lim.videoMaxBytes || lim.imageMaxBytes || 0)}`;
                    })
                    .join(' · ')
                : isAr
                  ? 'تخزين مباشر في مجلد content على Google Drive'
                  : 'Stored directly in your Drive content folder'}
            </span>
          </div>

          {/* Google Drive Connection Status Banner */}
          {driveStatus && (!driveStatus.connected || driveStatus.needsReauth) && (
            <div
              className="rounded-lg px-3 py-2 border flex items-center justify-between gap-2 text-xs"
              style={{
                backgroundColor: 'var(--ar-warning-soft)',
                borderColor: 'var(--ar-border)',
                color: 'var(--ar-text)',
              }}
            >
              <span className="flex items-center gap-1.5">
                <Cloud className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span>
                  {driveStatus.needsReauth
                    ? isAr
                      ? 'انتهت صلاحية اتصال حساب Google. أعد الربط لرفع الوسائط وجدولتها عبر Google Drive.'
                      : 'Google Account authorization expired. Reconnect to upload and schedule media via Google Drive.'
                    : isAr
                      ? 'اربط حساب Google لتفعيل Google Drive ورفع الصور والفيديوهات مباشرة إلى مجلد content بدون استهلاك مساحة السيرفر.'
                      : 'Connect your Google Account to activate Google Drive and upload media directly into your content folder.'}
                </span>
              </span>
              <button
                type="button"
                disabled={connectingDrive}
                onClick={() => void handleConnectDrive()}
                className="ar-btn-primary px-2.5 py-1 rounded-md text-[11px] font-semibold shrink-0 cursor-pointer"
              >
                {connectingDrive ? <Loader2 className="w-3 h-3 animate-spin" /> : isAr ? 'ربط حساب Google' : 'Connect Google Account'}
              </button>
            </div>
          )}

          {driveStatus?.connected && !driveStatus.needsReauth && showSchedule && !driveStatus.schedulingReady && (
            <div
              className="rounded-lg px-3 py-2 border flex items-center justify-between gap-2 text-[11px]"
              style={{
                backgroundColor: 'var(--ar-warning-soft)',
                borderColor: 'var(--ar-border)',
                color: 'var(--ar-text)',
              }}
            >
              <span>
                {isAr
                  ? 'جدولة المنشورات بملفات Google Drive تتطلب اتصالاً دائماً (Offline OAuth) لتحديث الرمز تلقائياً وقت النشر.'
                  : 'Scheduled posts with Google Drive media require Offline Google OAuth so MARKA can access your file at publish time.'}
              </span>
              <button
                type="button"
                disabled={connectingDrive}
                onClick={() => void handleConnectDrive()}
                className="ar-btn-secondary px-2.5 py-1 rounded-md text-[11px] font-semibold shrink-0 cursor-pointer"
              >
                {isAr ? 'تفعيل الوصول الدائم' : 'Enable Offline Access'}
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={localFileInputRef}
              type="file"
              accept="image/*,video/*"
              multiple
              className="hidden"
              onChange={(e) => void handleLocalTempUpload(e.target.files)}
            />
            <button
              type="button"
              disabled={uploading || media.length >= 10}
              onClick={() => localFileInputRef.current?.click()}
              className="ar-btn-primary px-3 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {uploading && uploadTarget === 'temp' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
              <span>{isAr ? 'رفع من الجهاز (مؤقت)' : 'Upload from Device (Temp)'}</span>
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,video/*"
              multiple
              className="hidden"
              onChange={(e) => void handleFileUpload(e.target.files)}
            />
            <button
              type="button"
              disabled={uploading || media.length >= 10}
              onClick={() => fileInputRef.current?.click()}
              className="ar-btn-secondary px-3 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {uploading && uploadTarget === 'drive' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
              <span>{isAr ? 'رفع إلى Drive' : 'Upload to Drive'}</span>
            </button>
            <button
              type="button"
              disabled={media.length >= 10}
              onClick={() => setStoragePickerOpen(true)}
              className="ar-btn-secondary px-3 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Cloud className="w-3.5 h-3.5" />
              <span>{isAr ? 'من Google Drive' : 'From Google Drive'}</span>
            </button>

            <div className="flex-1 min-w-[220px] flex items-center gap-1.5">
              <select
                value={urlKind}
                onChange={(e) => setUrlKind(e.target.value === 'video' ? 'video' : 'image')}
                className="ar-input rounded-lg px-2 py-2 text-xs"
              >
                <option value="image">{isAr ? 'صورة' : 'Image'}</option>
                <option value="video">{isAr ? 'فيديو' : 'Video'}</option>
              </select>
              <input
                type="url"
                value={urlInput}
                onChange={(e) => setUrlInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddMediaUrl();
                  }
                }}
                placeholder="https://..."
                dir="ltr"
                className="ar-input flex-1 rounded-lg px-2.5 py-2 text-xs font-mono"
              />
              <button
                type="button"
                onClick={handleAddMediaUrl}
                className="ar-btn-secondary px-2.5 py-2 rounded-lg text-xs font-medium cursor-pointer"
              >
                {isAr ? 'إضافة' : 'Add'}
              </button>
            </div>
          </div>

          <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ar-text-muted)' }}>
            {isAr
              ? 'الرفع المباشر من الجهاز يعمل بدون الحاجة لربط Google Drive ويدعم كل صيغ ومقاسات الصور والفيديوهات (حتى 5 GB) — يتم تحويل الملف تلقائياً ليناسب كل منصة وحذفه فور إتمام النشر.'
              : 'Direct device upload works even without Google Drive and accepts all image & video formats and dimensions (up to 5 GB) — files are auto-converted for each platform and deleted immediately after publishing.'}
          </p>

          {uploading && uploadProgressText && (
            <div className="rounded-lg px-3 py-2 border space-y-1 text-xs" style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}>
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-medium" style={{ color: 'var(--ar-text)' }}>
                  {uploadTarget === 'temp'
                    ? isAr
                      ? 'رفع مؤقت إلى السيرفر:'
                      : 'Uploading temporarily to server:'
                    : isAr
                      ? 'رفع إلى Drive (content):'
                      : 'Uploading to Drive (content):'}{' '}
                  {uploadProgressText}
                </span>
                <span className="font-mono tabular-nums text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                  {uploadProgressPct}%
                </span>
              </div>
              <div className="h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--ar-border)' }}>
                <div
                  className="h-full transition-all duration-200"
                  style={{ width: `${uploadProgressPct}%`, backgroundColor: 'var(--ar-primary)' }}
                />
              </div>
            </div>
          )}

          {media.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
              {media.map((item) => {
                const src = item.previewUrl || item.url;
                const thumbSrc = item.type === 'image' ? item.thumbnailUrl || src : item.thumbnailUrl;
                return (
                  <div
                    key={item.id}
                    className="relative rounded-lg border overflow-hidden group"
                    style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}
                  >
                    {isSafeDisplayUrl(src) ? (
                      item.type === 'video' ? (
                        thumbSrc && isSafeDisplayUrl(thumbSrc) ? (
                          <img src={thumbSrc} alt={item.fileName || ''} className="w-full h-24 object-cover" />
                        ) : (
                          <video src={src} className="w-full h-24 object-cover" muted />
                        )
                      ) : (
                        <img src={thumbSrc || src} alt={item.fileName || ''} referrerPolicy="no-referrer" className="w-full h-24 object-cover" />
                      )
                    ) : (
                      <div className="w-full h-24 flex items-center justify-center">
                        {item.type === 'video' ? <Video className="w-5 h-5" /> : <ImageIcon className="w-5 h-5" />}
                      </div>
                    )}
                    {item.source === 'google_drive' ? (
                      <span
                        title="Google Drive"
                        className="absolute top-1 start-1 px-1.5 py-0.5 rounded bg-black/70 text-white text-[9px] font-semibold inline-flex items-center gap-0.5"
                      >
                        <Cloud className="w-2.5 h-2.5" />
                        Drive
                      </span>
                    ) : item.source === 'upload' ? (
                      <span
                        title={isAr ? 'ملف مؤقت يُحذف بعد النشر' : 'Temporary file deleted after publishing'}
                        className="absolute top-1 start-1 px-1.5 py-0.5 rounded bg-amber-600/90 text-white text-[9px] font-semibold inline-flex items-center gap-0.5"
                      >
                        <Upload className="w-2.5 h-2.5" />
                        {isAr ? 'مؤقت' : 'Temp'}
                      </span>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => setMedia((prev) => prev.filter((m) => m.id !== item.id))}
                      className="absolute top-1 end-1 p-1 rounded-full bg-black/70 text-white cursor-pointer"
                      aria-label="Remove media"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                    <div className="px-1.5 py-1 text-[10px] truncate flex items-center gap-1" style={{ color: 'var(--ar-text-muted)' }}>
                      {item.type === 'video' ? <Video className="w-2.5 h-2.5 shrink-0" /> : <ImageIcon className="w-2.5 h-2.5 shrink-0" />}
                      <span className="truncate">
                        {item.fileName || (item.source === 'google_drive' ? 'Drive file' : item.source === 'upload' ? 'Uploaded' : 'External URL')}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* TikTok Settings */}
        {hasTikTok && (
          <div
            className="rounded-lg p-3.5 border space-y-2.5 text-xs"
            style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}
          >
            <div className="font-semibold flex items-center gap-2" style={{ color: 'var(--ar-text)' }}>
              <span className="w-5 h-5 rounded-full bg-black text-white flex items-center justify-center">
                <PlatformIcon platform="tiktok" className="w-3 h-3" />
              </span>
              <span>{isAr ? 'إعدادات النشر على TikTok' : 'TikTok Publishing Settings'}</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'وضع النشر' : 'Publish Mode'}
                </label>
                <select
                  value={tiktokMode}
                  onChange={(e) => setTiktokMode(e.target.value === 'direct' ? 'direct' : 'draft')}
                  className="ar-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                >
                  <option value="draft">{isAr ? 'مسودة في Inbox (video.upload)' : 'Inbox Draft (video.upload)'}</option>
                  <option value="direct">{isAr ? 'نشر مباشر (video.publish)' : 'Direct Post (video.publish)'}</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'مستوى الخصوصية' : 'Privacy Level'}
                </label>
                <select
                  value={tiktokPrivacy}
                  onChange={(e) =>
                    setTiktokPrivacy(
                      e.target.value as 'PUBLIC_TO_EVERYONE' | 'MUTUAL_FOLLOW_FRIENDS' | 'SELF_ONLY'
                    )
                  }
                  className="ar-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                >
                  <option value="SELF_ONLY">{isAr ? 'خاص (Self Only)' : 'Private (Self Only)'}</option>
                  <option value="MUTUAL_FOLLOW_FRIENDS">{isAr ? 'الأصدقاء (Friends)' : 'Mutual Friends'}</option>
                  <option value="PUBLIC_TO_EVERYONE">{isAr ? 'عام للجميع (Public)' : 'Public to Everyone'}</option>
                </select>
              </div>
            </div>
            <p className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr
                ? 'يتطلب TikTok PULL_FROM_URL نطاقاً موثقاً بصيغة HTTPS. قد تظهر المنشورات من التطبيقات غير المراجعة بخصوصية خاصة فقط.'
                : 'TikTok PULL_FROM_URL requires a verified HTTPS domain. Unaudited apps may be limited to Self Only privacy.'}
            </p>
          </div>
        )}

        {/* YouTube Video Metadata Settings */}
        {hasYouTube && (
          <div
            className="rounded-lg p-3.5 border space-y-2.5 text-xs"
            style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}
          >
            <div className="font-semibold flex items-center gap-2" style={{ color: 'var(--ar-text)' }}>
              <span className="w-5 h-5 rounded-full flex items-center justify-center text-white" style={{ backgroundColor: '#FF0000' }}>
                <PlatformIcon platform="youtube" className="w-3 h-3" />
              </span>
              <span>{isAr ? 'إعدادات فيديو YouTube' : 'YouTube Video Metadata'}</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1 sm:col-span-2">
                <label className="text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'عنوان الفيديو (حتى 100 حرف)' : 'Video Title (max 100 chars)'}
                </label>
                <input
                  type="text"
                  maxLength={100}
                  value={youtubeTitle}
                  onChange={(e) => setYoutubeTitle(e.target.value)}
                  placeholder={isAr ? 'مثال: إطلاق منتج ماركا الجديد' : 'e.g. Product Launch Walkthrough'}
                  className="ar-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'مستوى الخصوصية' : 'Privacy Status'}
                </label>
                <select
                  value={youtubePrivacy}
                  onChange={(e) => setYoutubePrivacy(e.target.value as 'public' | 'unlisted' | 'private')}
                  className="ar-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                >
                  <option value="private">{isAr ? 'خاص (Private)' : 'Private'}</option>
                  <option value="unlisted">{isAr ? 'غير مدرج (Unlisted)' : 'Unlisted'}</option>
                  <option value="public">{isAr ? 'عام (Public)' : 'Public'}</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'التصنيف (Category ID)' : 'Category'}
                </label>
                <select
                  value={youtubeCategoryId}
                  onChange={(e) => setYoutubeCategoryId(e.target.value)}
                  className="ar-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                >
                  <option value="22">{isAr ? 'أشخاص ومدونات (22)' : 'People & Blogs (22)'}</option>
                  <option value="27">{isAr ? 'تعليم (27)' : 'Education (27)'}</option>
                  <option value="28">{isAr ? 'علوم وتكنولوجيا (28)' : 'Science & Tech (28)'}</option>
                  <option value="24">{isAr ? 'ترفيه (24)' : 'Entertainment (24)'}</option>
                  <option value="26">{isAr ? 'إرشادات وأناقة (26)' : 'Howto & Style (26)'}</option>
                  <option value="25">{isAr ? 'أخبار وسياسة (25)' : 'News & Politics (25)'}</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'الوسوم (مفصولة بفاصلة)' : 'Tags (comma-separated)'}
                </label>
                <input
                  type="text"
                  value={youtubeTagsText}
                  onChange={(e) => setYoutubeTagsText(e.target.value)}
                  placeholder="crm, marketing, demo"
                  className="ar-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-medium" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'رابط الصورة المصغرة (اختياري)' : 'Custom Thumbnail URL (optional)'}
                </label>
                <input
                  type="url"
                  value={youtubeThumbnailUrl}
                  onChange={(e) => setYoutubeThumbnailUrl(e.target.value)}
                  placeholder="https://..."
                  className="ar-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                />
              </div>
            </div>
            <p className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr
                ? 'عند جدولة فيديو YouTube، يُرفع بخصوصية "خاص" مع تاريخ نشر رسمي (publishAt) وفقاً لواجهة YouTube Data API v3.'
                : 'When scheduled, YouTube Data API v3 requires videos to upload as Private with an official publishAt timestamp.'}
            </p>
          </div>
        )}

        {/* Per-Account Overrides */}
        {selectedAccounts.length > 0 && (
          <div className="rounded-lg border overflow-hidden" style={{ borderColor: 'var(--ar-border)' }}>
            <button
              type="button"
              onClick={() => setOverridesOpen((v) => !v)}
              className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text)' }}
            >
              <span>
                {isAr
                  ? 'تخصيص النص أو الرابط لكل حساب (اختياري)'
                  : 'Per-Account Caption & Link Overrides (Optional)'}
              </span>
              {overridesOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            {overridesOpen && (
              <div className="p-3.5 space-y-3">
                {selectedAccounts.map((acc) => (
                  <div key={acc.id} className="space-y-1.5 pb-3 border-b last:border-b-0 last:pb-0" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                    <div className="flex items-center gap-2 text-xs font-semibold" style={{ color: 'var(--ar-text)' }}>
                      <span
                        className="w-4 h-4 rounded-full flex items-center justify-center text-white"
                        style={{ backgroundColor: PLATFORM_ACCENT[acc.platform] }}
                      >
                        <PlatformIcon platform={acc.platform} className="w-2.5 h-2.5" />
                      </span>
                      <span>{acc.accountName}</span>
                    </div>
                    <textarea
                      rows={2}
                      value={captionOverrides[acc.id] || ''}
                      onChange={(e) => setCaptionOverrides((prev) => ({ ...prev, [acc.id]: e.target.value }))}
                      placeholder={isAr ? 'اتركه فارغاً لاستخدام النص الرئيسي' : 'Leave blank to use the main caption'}
                      className="ar-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                    />
                    {acc.platform === 'facebook' && (
                      <input
                        type="url"
                        dir="ltr"
                        value={linkOverrides[acc.id] || ''}
                        onChange={(e) => setLinkOverrides((prev) => ({ ...prev, [acc.id]: e.target.value }))}
                        placeholder={isAr ? 'تخصيص رابط فيسبوك (اختياري)' : 'Optional Facebook link override'}
                        className="ar-input w-full rounded-lg px-2.5 py-1.5 text-xs font-mono"
                      />
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Schedule Picker */}
        {showSchedule && (
          <div
            className="rounded-lg p-3.5 border grid grid-cols-1 sm:grid-cols-2 gap-3"
            style={{ borderColor: 'var(--ar-primary)', backgroundColor: 'var(--ar-primary-soft)' }}
          >
            <div className="space-y-1">
              <label className="text-[11px] font-semibold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'تاريخ ووقت النشر' : 'Publish Date & Time'}
              </label>
              <input
                type="datetime-local"
                value={scheduledLocal}
                onChange={(e) => setScheduledLocal(e.target.value)}
                className="ar-input w-full rounded-lg px-2.5 py-1.5 text-xs"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-semibold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'المنطقة الزمنية' : 'Timezone'}
              </label>
              <select
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                className="ar-input w-full rounded-lg px-2.5 py-1.5 text-xs"
              >
                {timezoneOptions.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {/* Validation Feedback */}
        {validationIssues.length > 0 && (
          <div className="space-y-1.5">
            {validationIssues.map((issue, idx) => (
              <div
                key={idx}
                className="rounded-lg px-3 py-2 text-xs flex items-start gap-2 border"
                style={{
                  backgroundColor: issue.level === 'error' ? 'var(--ar-danger-soft)' : 'var(--ar-warning-soft)',
                  borderColor: 'var(--ar-border-subtle)',
                  color: issue.level === 'error' ? 'var(--ar-danger)' : 'var(--ar-warning)',
                }}
              >
                {issue.level === 'error' ? (
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                )}
                <span>{issue.text}</span>
              </div>
            ))}
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={submitting !== null || !canManage}
              onClick={() => void handleSubmit('draft')}
              className="ar-btn-secondary px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {submitting === 'draft' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              <span>{isAr ? 'حفظ كمسودة' : 'Save as Draft'}</span>
            </button>
            <button
              type="button"
              disabled={submitting !== null || !canManage}
              onClick={() => {
                if (!showSchedule) {
                  setShowSchedule(true);
                  return;
                }
                void handleSubmit('schedule');
              }}
              className="ar-btn-secondary px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {submitting === 'schedule' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CalendarClock className="w-3.5 h-3.5" />
              )}
              <span>
                {showSchedule
                  ? isAr
                    ? 'تأكيد الجدولة'
                    : 'Confirm Schedule'
                  : isAr
                    ? 'جدولة لوقت لاحق'
                    : 'Schedule for Later'}
              </span>
            </button>
          </div>
          <button
            type="button"
            disabled={submitting !== null || !canManage || hasBlockingErrors}
            onClick={() => void handleSubmit('publish_now')}
            className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {submitting === 'publish_now' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5" />
            )}
            <span>{isAr ? 'نشر الآن' : 'Publish Now'}</span>
          </button>
        </div>
      </div>

      {/* Right: Live Platform-Specific Preview */}
      <div className="xl:col-span-5 ar-surface rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="text-sm font-bold" style={{ color: 'var(--ar-text)' }}>
            {isAr ? 'معاينة المنشور' : 'Live Preview'}
          </div>
          <div className="flex items-center gap-1">
            {(selectedPlatforms.length > 0 ? selectedPlatforms : (['facebook', 'instagram', 'tiktok'] as SocialPlatform[])).map(
              (p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPreviewPlatform(p)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer border"
                  style={{
                    backgroundColor: activePreviewPlatform === p ? PLATFORM_ACCENT[p] : 'transparent',
                    borderColor: activePreviewPlatform === p ? PLATFORM_ACCENT[p] : 'var(--ar-border)',
                    color: activePreviewPlatform === p ? '#fff' : 'var(--ar-text-secondary)',
                  }}
                >
                  <PlatformIcon platform={p} className="w-3 h-3" />
                  <span className="capitalize">{p}</span>
                </button>
              )
            )}
          </div>
        </div>

        <div
          className="rounded-xl border overflow-hidden"
          style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface)' }}
        >
          {/* Preview Header */}
          <div className="px-3.5 py-2.5 flex items-center gap-2.5 border-b" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            {previewAccount?.avatarUrl ? (
              <img
                src={previewAccount.avatarUrl}
                alt={previewAccount.accountName}
                referrerPolicy="no-referrer"
                className="w-8 h-8 rounded-full object-cover"
              />
            ) : (
              <span
                className="w-8 h-8 rounded-full flex items-center justify-center text-white"
                style={{ backgroundColor: PLATFORM_ACCENT[activePreviewPlatform] }}
              >
                <PlatformIcon platform={activePreviewPlatform} className="w-4 h-4" />
              </span>
            )}
            <div className="min-w-0">
              <div className="text-xs font-bold truncate" style={{ color: 'var(--ar-text)' }}>
                {previewAccount?.accountName || 'MARKA Business'}
              </div>
              <div className="text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>
                {showSchedule && scheduledLocal
                  ? `${isAr ? 'مجدول:' : 'Scheduled:'} ${scheduledLocal.replace('T', ' ')} (${timezone})`
                  : isAr
                    ? 'الآن · معاينة'
                    : 'Just now · Preview'}
              </div>
            </div>
          </div>

          {/* Facebook layout: text above media */}
          {activePreviewPlatform === 'facebook' && (
            <div className="space-y-2.5">
              <div className="px-3.5 pt-3 text-xs whitespace-pre-wrap break-words leading-relaxed" style={{ color: 'var(--ar-text)' }}>
                {previewText || (isAr ? 'سيظهر نص منشور فيسبوك هنا...' : 'Your Facebook post text will appear here...')}
              </div>
              {previewLink && (
                <div
                  className="mx-3.5 px-3 py-2 rounded-lg border text-[11px] font-mono truncate"
                  dir="ltr"
                  style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-primary)' }}
                >
                  {previewLink}
                </div>
              )}
              {firstMedia && isSafeDisplayUrl(firstMediaSrc) && (
                <div className="relative">
                  {firstMedia.type === 'video' ? (
                    <video src={firstMediaSrc} controls className="w-full max-h-72 bg-black object-cover" />
                  ) : (
                    <img src={firstMediaSrc} alt="" referrerPolicy="no-referrer" className="w-full max-h-72 object-cover" />
                  )}
                  {media.length > 1 && (
                    <span className="absolute bottom-2 end-2 px-2 py-0.5 rounded bg-black/70 text-white text-[10px] font-semibold">
                      +{media.length - 1} {isAr ? 'صور أخرى' : 'more'}
                    </span>
                  )}
                </div>
              )}
              <div className="h-2" />
            </div>
          )}

          {/* Instagram layout: square media above caption */}
          {activePreviewPlatform === 'instagram' && (
            <div>
              {firstMedia && isSafeDisplayUrl(firstMediaSrc) ? (
                firstMedia.type === 'video' ? (
                  <video src={firstMediaSrc} controls className="w-full aspect-square bg-black object-cover" />
                ) : (
                  <img src={firstMediaSrc} alt="" referrerPolicy="no-referrer" className="w-full aspect-square object-cover" />
                )
              ) : (
                <div
                  className="w-full aspect-square flex flex-col items-center justify-center gap-2 text-xs"
                  style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-muted)' }}
                >
                  <ImageIcon className="w-7 h-7" />
                  <span>{isAr ? 'أضف صورة أو فيديو لمعاينة Instagram' : 'Add an image or video for Instagram'}</span>
                </div>
              )}
              <div className="p-3.5 text-xs whitespace-pre-wrap break-words leading-relaxed" style={{ color: 'var(--ar-text)' }}>
                <span className="font-bold me-1.5">{previewAccount?.username || previewAccount?.accountName || 'account'}</span>
                {previewText || (isAr ? 'سيظهر الوصف هنا...' : 'Caption preview...')}
              </div>
            </div>
          )}

          {/* TikTok layout: vertical 9:16 card */}
          {activePreviewPlatform === 'tiktok' && (
            <div className="relative bg-black aspect-[9/14] max-h-[420px] w-full mx-auto overflow-hidden flex items-center justify-center">
              {firstMedia && isSafeDisplayUrl(firstMediaSrc) ? (
                firstMedia.type === 'video' ? (
                  <video src={firstMediaSrc} controls className="w-full h-full object-cover" />
                ) : (
                  <img src={firstMediaSrc} alt="" referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                )
              ) : (
                <div className="text-center text-white/60 text-xs space-y-2 px-4">
                  <Video className="w-8 h-8 mx-auto" />
                  <div>{isAr ? 'أضف فيديو أو صورة JPEG/WebP' : 'Add a video or JPEG/WebP image'}</div>
                </div>
              )}
              <div className="pointer-events-none absolute inset-x-0 bottom-0 p-3.5 bg-gradient-to-t from-black/85 via-black/40 to-transparent text-white space-y-1">
                <div className="text-xs font-bold">
                  @{previewAccount?.username || previewAccount?.accountName || 'creator'}
                </div>
                <div className="text-[11px] line-clamp-3 opacity-90">
                  {previewText || (isAr ? 'وصف TikTok...' : 'TikTok caption...')}
                </div>
                <div className="text-[10px] opacity-75">
                  {tiktokMode === 'draft' ? 'Mode: Inbox Draft' : `Mode: Direct · ${tiktokPrivacy}`}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <MarkaFilePickerModal
        open={storagePickerOpen}
        onClose={() => setStoragePickerOpen(false)}
        defaultSource="drive"
        driveMediaFilter="media"
        returnToPath="/app/social"
        multiple
        maxSelect={Math.max(1, 10 - media.length)}
        allowedCategories={['image', 'video']}
        title={isAr ? 'اختر وسائط من Google Drive' : 'Select Media from Google Drive'}
        description={
          isAr
            ? 'اختر أي صورة أو فيديو من مجلد content أو من كامل Google Drive (حتى 10 ملفات)'
            : 'Pick any image or video from your Drive content folder or anywhere in Google Drive (up to 10 items)'
        }
        language={lang}
        onSelectDriveFiles={(picked: DriveContentItem[]) => {
          const added: SocialMediaAttachment[] = picked
            .filter((f) => !f.isFolder)
            .map((f) => ({
              id: `gd_${f.id}`,
              type: f.mimeType.startsWith('video/') ? 'video' : 'image',
              url: f.previewUrl || f.thumbnailUrl || '',
              previewUrl: f.previewUrl,
              thumbnailUrl: f.thumbnailUrl,
              driveFileId: f.id,
              driveOwnerUserId: f.ownerUserId,
              driveConnectionScope: f.connectionScope,
              driveWebViewLink: f.webViewLink,
              mimeType: f.mimeType,
              fileName: f.name,
              sizeBytes: f.sizeBytes,
              source: 'google_drive',
            }));
          if (added.length) {
            setMedia((prev) => [...prev, ...added].slice(0, 10));
            onToast(
              isAr ? `تمت إضافة ${added.length} ملف من Google Drive.` : `Added ${added.length} file(s) from Google Drive.`,
              'ok'
            );
          }
        }}
        onSelect={(picked: StorageFileRecord[]) => {
          const added: SocialMediaAttachment[] = picked
            .filter((f) => f.previewUrl)
            .map((f) => ({
              id: `st_${f.id}`,
              type: f.category === 'video' ? 'video' : 'image',
              url: f.previewUrl!,
              previewUrl: f.previewUrl,
              storageFileId: f.id,
              mimeType: f.mimeType,
              fileName: f.name,
              sizeBytes: f.sizeBytes,
              source: 'storage',
            }));
          if (added.length) {
            setMedia((prev) => [...prev, ...added].slice(0, 10));
            onToast(
              isAr ? `تمت إضافة ${added.length} ملف من التخزين القديم.` : `Added ${added.length} legacy storage file(s).`,
              'ok'
            );
          }
        }}
      />
    </div>
  );
}
