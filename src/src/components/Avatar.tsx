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
  'bg-[#e6f4f1] text-[#0f766e] dark:bg-[#14b8a6]/15 dark:text-[#5eead4]',
  'bg-[#ebf2fe] text-[#1d4ed8] dark:bg-[#3b82f6]/15 dark:text-[#93c5fd]',
  'bg-[#fef5e7] text-[#b45309] dark:bg-[#f59e0b]/15 dark:text-[#fcd34d]',
  'bg-[#f1f5f9] text-[#334155] dark:bg-[#334155] dark:text-[#e2e8f0]',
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
