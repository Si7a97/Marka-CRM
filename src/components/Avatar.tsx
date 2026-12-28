import { useState } from 'react';
import { getInitials } from '../lib/format.ts';

interface AvatarProps {
  name: string;
  src?: string;
  size?: 'sm' | 'md' | 'lg' | 'xl' | '2xl';
  className?: string;
}

const sizes = {
  sm: 'w-7 h-7 text-[11px]',
  md: 'w-9 h-9 text-xs',
  lg: 'w-12 h-12 text-sm',
  xl: 'w-20 h-20 text-xl',
  '2xl': 'w-28 h-28 text-3xl',
};

const fallbackTones = [
  'bg-[var(--ar-primary-soft)] text-[var(--ar-primary-ink)]',
  'bg-[var(--ar-accent-soft)] text-[var(--ar-accent)]',
  'bg-[var(--ar-surface-muted)] text-[var(--ar-text)]',
  'bg-[var(--ar-info-soft)] text-[var(--ar-info)]',
];

function toneIndex(name: string): number {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash + name.charCodeAt(i)) % fallbackTones.length;
  }
  return hash;
}

export function Avatar({ name, src, size = 'md', className = '' }: AvatarProps) {
  const [failed, setFailed] = useState(false);

  // If src changes, reset failed state so updated avatar appears
  const [lastSrc, setLastSrc] = useState(src);
  if (src !== lastSrc) {
    setLastSrc(src);
    setFailed(false);
  }

  if (src && !failed) {
    return (
      <img
        src={src}
        alt={name}
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className={`${sizes[size]} rounded-full object-cover shrink-0 ${className}`}
      />
    );
  }

  return (
    <div
      aria-label={name}
      className={`${sizes[size]} ${fallbackTones[toneIndex(name)]} rounded-full font-semibold flex items-center justify-center shrink-0 select-none ${className}`}
    >
      {getInitials(name)}
    </div>
  );
}
