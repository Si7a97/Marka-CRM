import type { Lang } from '../lib/i18n.ts';

/**
 * Official MARKA logo lockups from the brand pack (ART/).
 * Arabic interfaces use the Arabic calligraphic mark; English interfaces use the Latin wordmark.
 */
export const MARKA_LOGO_SRC: Record<Lang, string> = {
  ar: '/assets/marka/marka-logo-ar.png',
  en: '/assets/marka/marka-logo-en.png',
};

interface MarkaLogoProps {
  lang: Lang;
  height?: number;
  className?: string;
}

export function MarkaLogo({ lang, height = 30, className = '' }: MarkaLogoProps) {
  return (
    <img
      src={MARKA_LOGO_SRC[lang]}
      alt={lang === 'ar' ? 'ماركا' : 'Marka'}
      draggable={false}
      style={{ height, width: 'auto' }}
      className={`object-contain select-none shrink-0 ${className}`}
    />
  );
}
