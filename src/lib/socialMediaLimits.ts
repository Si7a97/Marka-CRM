/**
 * Destination-specific documented media limits for MARKA CRM content publishing.
 * Replaces arbitrary global 10 MB image / 25 MB video restrictions with platform-accurate limits.
 */

import type { SocialPlatform } from '../types.ts';

export interface PlatformMediaLimitSpec {
  platform: SocialPlatform;
  label: string;
  imageMaxBytes?: number;
  videoMaxBytes?: number;
  thumbnailMaxBytes?: number;
  allowedImageMimes: string[];
  allowedVideoMimes: string[];
  notes: string;
}

const MB = 1024 * 1024;
const GB = 1024 * MB;

export const PLATFORM_MEDIA_LIMITS: Record<SocialPlatform, PlatformMediaLimitSpec> = {
  youtube: {
    platform: 'youtube',
    label: 'YouTube',
    videoMaxBytes: 256 * GB, // YouTube Data API v3 documented max (resumable streaming)
    thumbnailMaxBytes: 2 * MB, // YouTube custom thumbnail documented max
    allowedImageMimes: ['image/jpeg', 'image/png', 'image/gif', 'image/bmp'],
    allowedVideoMimes: [
      'video/mp4',
      'video/quicktime',
      'video/webm',
      'video/x-msvideo',
      'video/x-matroska',
      'video/mpeg',
      'video/3gpp',
    ],
    notes: 'YouTube Data API v3 supports resumable video uploads up to 256 GB and custom thumbnails up to 2 MB.',
  },
  tiktok: {
    platform: 'tiktok',
    label: 'TikTok',
    imageMaxBytes: 20 * MB, // TikTok Photo Post documented max per image
    videoMaxBytes: 4 * GB, // TikTok Content Posting API v2 FILE_UPLOAD documented max
    allowedImageMimes: ['image/jpeg', 'image/webp'],
    allowedVideoMimes: ['video/mp4', 'video/quicktime', 'video/webm'],
    notes: 'TikTok Content Posting API v2 supports videos up to 4 GB (chunked FILE_UPLOAD) and JPEG/WebP photos up to 20 MB.',
  },
  facebook: {
    platform: 'facebook',
    label: 'Facebook',
    imageMaxBytes: 10 * MB, // Meta Graph API Page Photo documented max
    videoMaxBytes: 10 * GB, // Meta Graph API Page Video Resumable Upload documented max
    allowedImageMimes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif'],
    allowedVideoMimes: ['video/mp4', 'video/quicktime', 'video/webm'],
    notes: 'Facebook Graph API supports photos up to 10 MB and resumable video uploads up to 10 GB.',
  },
  instagram: {
    platform: 'instagram',
    label: 'Instagram',
    imageMaxBytes: 8 * MB, // Instagram Graph API documented image max
    videoMaxBytes: 1 * GB, // Instagram Reels / Video documented max
    allowedImageMimes: ['image/jpeg', 'image/png'],
    allowedVideoMimes: ['video/mp4', 'video/quicktime'],
    notes: 'Instagram API supports images up to 8 MB (JPEG preferred) and Reels/videos up to 1 GB (MP4/MOV).',
  },
};

export function formatLimitBytes(bytes: number): string {
  if (bytes >= GB) {
    const val = bytes / GB;
    return `${Number.isInteger(val) ? val : val.toFixed(1)} GB`;
  }
  const val = bytes / MB;
  return `${Number.isInteger(val) ? val : val.toFixed(1)} MB`;
}

export interface MediaDestinationValidationIssue {
  platform: SocialPlatform;
  level: 'error' | 'warn';
  message: string;
}

export function validateMediaForDestinations(params: {
  mediaType: 'image' | 'video';
  mimeType?: string;
  sizeBytes?: number;
  fileName?: string;
  platforms: SocialPlatform[];
}): MediaDestinationValidationIssue[] {
  const issues: MediaDestinationValidationIssue[] = [];
  const cleanMime = (params.mimeType || '').split(';')[0].trim().toLowerCase();
  const labelName = params.fileName || (params.mediaType === 'video' ? 'video' : 'image');

  for (const platform of params.platforms) {
    const spec = PLATFORM_MEDIA_LIMITS[platform];
    if (!spec) continue;

    if (params.mediaType === 'image') {
      if (platform === 'youtube') continue; // YouTube ignores post images unless used as thumbnail
      if (spec.imageMaxBytes && typeof params.sizeBytes === 'number' && params.sizeBytes > spec.imageMaxBytes) {
        issues.push({
          platform,
          level: platform === 'facebook' || platform === 'instagram' ? 'warn' : 'error',
          message:
            platform === 'facebook' || platform === 'instagram'
              ? `${spec.label}: "${labelName}" (${formatLimitBytes(params.sizeBytes)}) will be automatically compressed to fit ${spec.label}'s ${formatLimitBytes(spec.imageMaxBytes)} limit on publish.`
              : `${spec.label}: "${labelName}" (${formatLimitBytes(params.sizeBytes)}) exceeds ${spec.label}'s image limit of ${formatLimitBytes(spec.imageMaxBytes)}.`,
        });
      }
      if (cleanMime && spec.allowedImageMimes.length > 0 && !spec.allowedImageMimes.includes(cleanMime)) {
        issues.push({
          platform,
          level: 'warn',
          message: `${spec.label}: "${labelName}" (${cleanMime}) will be automatically converted to JPEG on publish.`,
        });
      }
    } else {
      if (spec.videoMaxBytes && typeof params.sizeBytes === 'number' && params.sizeBytes > spec.videoMaxBytes) {
        issues.push({
          platform,
          level: 'error',
          message: `${spec.label}: "${labelName}" (${formatLimitBytes(params.sizeBytes)}) exceeds ${spec.label}'s video limit of ${formatLimitBytes(spec.videoMaxBytes)}.`,
        });
      }
      if (cleanMime && spec.allowedVideoMimes.length > 0 && !spec.allowedVideoMimes.includes(cleanMime)) {
        issues.push({
          platform,
          level: 'warn',
          message: `${spec.label}: "${labelName}" (${cleanMime}) will be automatically converted to MP4 (H.264/AAC) on publish.`,
        });
      }
    }
  }

  return issues;
}
