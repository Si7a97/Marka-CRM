import { useEffect, useState } from 'react';
import { HelpCircle, Lightbulb, X } from 'lucide-react';
import type { Lang } from '../../lib/i18n.ts';
import { productivityApi } from '../../lib/productivityApi.ts';

export function HelpTooltip({
  text,
  lang,
}: {
  text: string;
  lang: Lang;
}) {
  const [open, setOpen] = useState(false);
  return (
    <span className="relative inline-flex items-center align-middle">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        onBlur={() => setTimeout(() => setOpen(false), 160)}
        aria-label={lang === 'ar' ? 'مساعدة' : 'Help'}
        className="p-0.5 rounded-full hover:opacity-80 cursor-pointer"
        style={{ color: 'var(--ar-text-muted)' }}
      >
        <HelpCircle className="w-3.5 h-3.5" />
      </button>
      {open && (
        <span
          className="absolute bottom-full mb-1.5 start-0 z-40 w-60 p-2.5 rounded-lg border text-[11px] leading-relaxed font-normal shadow-md"
          style={{
            backgroundColor: 'var(--ar-surface)',
            borderColor: 'var(--ar-border)',
            color: 'var(--ar-text)',
          }}
        >
          {text}
        </span>
      )}
    </span>
  );
}

const dismissedCache = new Set<string>();
let dismissedLoaded = false;

export function ContextualTipBanner({
  tipId,
  titleEn,
  titleAr,
  bodyEn,
  bodyAr,
  lang,
}: {
  tipId: string;
  titleEn: string;
  titleAr: string;
  bodyEn: string;
  bodyAr: string;
  lang: Lang;
}) {
  const isAr = lang === 'ar';
  const [hidden, setHidden] = useState(() => dismissedCache.has(tipId));

  useEffect(() => {
    if (dismissedLoaded) {
      setHidden(dismissedCache.has(tipId));
      return;
    }
    productivityApi
      .getDismissedTips()
      .then((res) => {
        dismissedLoaded = true;
        for (const id of res.tipIds || []) dismissedCache.add(id);
        if (dismissedCache.has(tipId)) setHidden(true);
      })
      .catch(() => undefined);
  }, [tipId]);

  if (hidden) return null;

  return (
    <div
      className="px-3.5 py-2.5 rounded-xl border flex items-start justify-between gap-3 text-xs"
      style={{
        backgroundColor: 'var(--ar-primary-soft)',
        borderColor: 'var(--ar-border-subtle)',
        color: 'var(--ar-text)',
      }}
    >
      <div className="flex items-start gap-2 min-w-0">
        <Lightbulb className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--ar-primary)' }} />
        <div className="min-w-0">
          <span className="font-semibold">{isAr ? titleAr : titleEn}: </span>
          <span style={{ color: 'var(--ar-text-secondary)' }}>{isAr ? bodyAr : bodyEn}</span>
        </div>
      </div>
      <button
        type="button"
        onClick={() => {
          dismissedCache.add(tipId);
          setHidden(true);
          void productivityApi.dismissTip(tipId).catch(() => undefined);
        }}
        className="p-0.5 rounded hover:opacity-70 shrink-0 cursor-pointer"
        style={{ color: 'var(--ar-text-muted)' }}
        aria-label={isAr ? 'إخفاء النصيحة' : 'Dismiss tip'}
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
