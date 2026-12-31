import type { CommunicationPlatform, SocialPlatform } from '../types.ts';

export type AnyPlatform = CommunicationPlatform | SocialPlatform;

interface PlatformMeta {
  label: string;
  bg: string;
  fg: string;
  ring: string;
}

const PLATFORM_META: Record<AnyPlatform, PlatformMeta> = {
  whatsapp: { label: 'WhatsApp', bg: '#25D366', fg: '#ffffff', ring: 'var(--ar-surface)' },
  facebook: { label: 'Facebook', bg: '#1877F2', fg: '#ffffff', ring: 'var(--ar-surface)' },
  instagram: { label: 'Instagram', bg: '#E1306C', fg: '#ffffff', ring: 'var(--ar-surface)' },
  tiktok: { label: 'TikTok', bg: '#111111', fg: '#ffffff', ring: 'var(--ar-surface)' },
  youtube: { label: 'YouTube', bg: '#FF0000', fg: '#ffffff', ring: 'var(--ar-surface)' },
  email: { label: 'Email', bg: '#E8432E', fg: '#ffffff', ring: 'var(--ar-surface)' },
};

export function getPlatformDisplayName(platform: AnyPlatform): string {
  return PLATFORM_META[platform]?.label || 'WhatsApp';
}

export function PlatformIcon({
  platform,
  className = 'w-3 h-3',
}: {
  platform: AnyPlatform;
  className?: string;
}) {
  if (platform === 'youtube') {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
        <path d="M23.5 6.19a3.02 3.02 0 0 0-2.12-2.14C19.5 3.54 12 3.54 12 3.54s-7.5 0-9.38.51A3.02 3.02 0 0 0 .5 6.19 31.6 31.6 0 0 0 0 12a31.6 31.6 0 0 0 .5 5.81 3.02 3.02 0 0 0 2.12 2.14c1.88.51 9.38.51 9.38.51s7.5 0 9.38-.51a3.02 3.02 0 0 0 2.12-2.14A31.6 31.6 0 0 0 24 12a31.6 31.6 0 0 0-.5-5.81zM9.55 15.57V8.43L15.82 12l-6.27 3.57z" />
      </svg>
    );
  }
  if (platform === 'email') {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
        <rect x="3" y="5" width="18" height="14" rx="2.5" />
        <path d="m3 7 9 6 9-6" />
      </svg>
    );
  }
  if (platform === 'facebook') {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
        <path d="M13.5 21v-8.2h2.75l.42-3.2H13.5V7.55c0-.93.26-1.56 1.59-1.56h1.7V3.13c-.29-.04-1.3-.13-2.48-.13-2.45 0-4.13 1.5-4.13 4.25v2.35H7.4v3.2h2.78V21h3.32z" />
      </svg>
    );
  }
  if (platform === 'instagram') {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" className={className} aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="5" />
        <circle cx="12" cy="12" r="4" />
        <circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  if (platform === 'tiktok') {
    return (
      <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
        <path d="M16.5 3c.3 2.1 1.6 3.7 3.7 4v2.9c-1.4 0-2.7-.4-3.7-1.1v6.2a5.5 5.5 0 1 1-4.8-5.45v3a2.6 2.6 0 1 0 1.9 2.5V3h2.9z" />
      </svg>
    );
  }
  // WhatsApp
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M12.04 2a9.9 9.9 0 0 0-8.46 15.05L2.5 22l5.1-1.34A9.9 9.9 0 1 0 12.04 2zm0 17.9a8 8 0 0 1-4.08-1.12l-.29-.17-3.03.8.81-2.95-.19-.3A8 8 0 1 1 12.04 19.9zm4.39-5.99c-.24-.12-1.43-.7-1.65-.78-.22-.08-.38-.12-.54.12-.16.24-.62.78-.76.94-.14.16-.28.18-.52.06a6.56 6.56 0 0 1-1.93-1.19 7.2 7.2 0 0 1-1.33-1.66c-.14-.24-.01-.37.1-.49.11-.11.24-.28.36-.42.12-.14.16-.24.24-.4.08-.16.04-.3-.02-.42-.06-.12-.54-1.3-.74-1.78-.2-.47-.4-.41-.54-.42h-.46c-.16 0-.42.06-.64.3-.22.24-.84.82-.84 2s.86 2.32.98 2.48c.12.16 1.7 2.6 4.12 3.64.58.25 1.03.4 1.38.51.58.18 1.1.16 1.52.1.46-.07 1.43-.58 1.63-1.14.2-.56.2-1.04.14-1.14-.06-.1-.22-.16-.46-.28z" />
    </svg>
  );
}

/** Circular micro-badge overlaid on contact avatars. */
export function PlatformAvatarBadge({
  platform,
  size = 'sm',
}: {
  platform: AnyPlatform;
  size?: 'xs' | 'sm';
}) {
  const meta = PLATFORM_META[platform] || PLATFORM_META.whatsapp;
  const dims = size === 'xs' ? 'w-3.5 h-3.5' : 'w-4 h-4';
  const iconDims = size === 'xs' ? 'w-2 h-2' : 'w-2.5 h-2.5';
  return (
    <span
      title={meta.label}
      aria-label={meta.label}
      className={`inline-flex items-center justify-center rounded-full shrink-0 border-[1.5px] ${dims}`}
      style={{
        backgroundColor: meta.bg,
        color: meta.fg,
        borderColor: meta.ring,
      }}
    >
      <PlatformIcon platform={platform} className={iconDims} />
    </span>
  );
}

/** Compact inline platform label for message bubbles and identity rows. */
export function PlatformTag({
  platform,
  compact = false,
}: {
  platform: AnyPlatform;
  compact?: boolean;
}) {
  const meta = PLATFORM_META[platform] || PLATFORM_META.whatsapp;
  return (
    <span
      title={meta.label}
      className="inline-flex items-center gap-1 text-[10px] font-medium shrink-0"
      style={{ color: meta.bg }}
    >
      <span
        className="inline-flex items-center justify-center w-3.5 h-3.5 rounded-full"
        style={{ backgroundColor: meta.bg, color: meta.fg }}
      >
        <PlatformIcon platform={platform} className="w-2 h-2" />
      </span>
      {!compact && <span className="text-[var(--ar-text-secondary)]">{meta.label}</span>}
    </span>
  );
}
