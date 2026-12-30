import { useEffect, useRef } from 'react';
import { CalendarDays, CheckSquare, Kanban, Keyboard, Plus, Users, X } from 'lucide-react';
import type { Lang, PageKey } from '../../lib/i18n.ts';

function isTypingElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return (
    tag === 'input' ||
    tag === 'textarea' ||
    tag === 'select' ||
    target.isContentEditable ||
    Boolean(target.closest('[contenteditable="true"]'))
  );
}

interface UseGlobalShortcutsOptions {
  enabled: boolean;
  onOpenSearch: () => void;
  onOpenQuickCreate: () => void;
  onOpenHelp: () => void;
  onNavigate: (page: PageKey) => void;
  onEscape?: () => void;
}

export function useGlobalShortcuts({
  enabled,
  onOpenSearch,
  onOpenQuickCreate,
  onOpenHelp,
  onNavigate,
  onEscape,
}: UseGlobalShortcutsOptions) {
  const gPendingRef = useRef<number>(0);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onEscape?.();
        return;
      }
      if (!enabled) return;

      const mod = e.metaKey || e.ctrlKey;
      // Ctrl/Cmd + K works even inside inputs
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenSearch();
        return;
      }
      if (mod && e.key.toLowerCase() === 'n' && !isTypingElement(e.target)) {
        e.preventDefault();
        onOpenQuickCreate();
        return;
      }

      if (isTypingElement(e.target) || mod || e.altKey) return;

      if (e.key === '?') {
        e.preventDefault();
        onOpenHelp();
        return;
      }

      const lower = e.key.toLowerCase();
      const now = Date.now();
      if (lower === 'g') {
        gPendingRef.current = now;
        return;
      }
      if (now - gPendingRef.current < 1200) {
        gPendingRef.current = 0;
        if (lower === 'c') {
          e.preventDefault();
          onNavigate('contacts');
        } else if (lower === 'o') {
          e.preventDefault();
          onNavigate('opportunities');
        } else if (lower === 't') {
          e.preventDefault();
          onNavigate('team');
        } else if (lower === 's') {
          e.preventDefault();
          onNavigate('social');
        } else if (lower === 'a') {
          e.preventDefault();
          onNavigate('automation');
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled, onOpenSearch, onOpenQuickCreate, onOpenHelp, onNavigate, onEscape]);
}

export function QuickCreateModal({
  open,
  onClose,
  lang,
  onNavigate,
}: {
  open: boolean;
  onClose: () => void;
  lang: Lang;
  onNavigate: (page: PageKey) => void;
}) {
  const isAr = lang === 'ar';
  if (!open) return null;

  const items: Array<{ page: PageKey; icon: typeof Users; en: string; ar: string; hint: string }> = [
    { page: 'contacts', icon: Users, en: 'New Contact', ar: 'جهة اتصال جديدة', hint: 'G then C' },
    { page: 'opportunities', icon: Kanban, en: 'New Opportunity', ar: 'فرصة بيعية جديدة', hint: 'G then O' },
    { page: 'team', icon: CheckSquare, en: 'New Task', ar: 'مهمة جديدة', hint: 'G then T' },
    { page: 'calendar', icon: CalendarDays, en: 'New Appointment', ar: 'موعد جديد', hint: '' },
  ];

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0,0,0,0.45)' }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-sm rounded-2xl border-[1.5px] p-4 space-y-3"
        style={{
          backgroundColor: 'var(--ar-surface)',
          borderColor: 'var(--ar-text)',
          boxShadow: '5px 5px 0 var(--marka-red)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-display font-bold text-sm" style={{ color: 'var(--ar-text)' }}>
            <Plus className="w-4 h-4" style={{ color: 'var(--ar-primary)' }} />
            <span>{isAr ? 'إنشاء سريع' : 'Quick Create'}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded cursor-pointer"
            style={{ color: 'var(--ar-text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="space-y-1.5">
          {items.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.page}
                type="button"
                onClick={() => {
                  onNavigate(item.page);
                  onClose();
                }}
                className="w-full px-3 py-2.5 rounded-lg border flex items-center justify-between gap-2 text-xs font-semibold cursor-pointer hover:opacity-85"
                style={{
                  borderColor: 'var(--ar-border-subtle)',
                  backgroundColor: 'var(--ar-surface-muted)',
                  color: 'var(--ar-text)',
                }}
              >
                <span className="flex items-center gap-2">
                  <Icon className="w-4 h-4" style={{ color: 'var(--ar-primary)' }} />
                  {isAr ? item.ar : item.en}
                </span>
                {item.hint && (
                  <kbd className="text-[10px] font-mono" style={{ color: 'var(--ar-text-muted)' }}>
                    {item.hint}
                  </kbd>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function ShortcutsHelpModal({
  open,
  onClose,
  lang,
  shortcutsEnabled,
  onToggleShortcuts,
}: {
  open: boolean;
  onClose: () => void;
  lang: Lang;
  shortcutsEnabled: boolean;
  onToggleShortcuts: (next: boolean) => void;
}) {
  const isAr = lang === 'ar';
  if (!open) return null;

  const rows = [
    { keys: 'Ctrl / Cmd + K', en: 'Open Global Search & Recent Items', ar: 'فتح البحث الشامل والعناصر الأخيرة' },
    { keys: 'Ctrl / Cmd + N', en: 'Open Quick Create Menu', ar: 'فتح قائمة الإنشاء السريع' },
    { keys: 'G → C', en: 'Go to Contacts', ar: 'الانتقال إلى جهات الاتصال' },
    { keys: 'G → O', en: 'Go to Opportunities', ar: 'الانتقال إلى الفرص البيعية' },
    { keys: 'G → T', en: 'Go to Tasks & Team', ar: 'الانتقال إلى المهام والفريق' },
    { keys: 'G → S', en: 'Go to Social Media', ar: 'الانتقال إلى السوشيال ميديا' },
    { keys: 'G → A', en: 'Go to Automation', ar: 'الانتقال إلى الأتمتة' },
    { keys: '?', en: 'Show Keyboard Shortcuts Help', ar: 'عرض دليل اختصارات لوحة المفاتيح' },
    { keys: 'Esc', en: 'Close Active Modal or Menu', ar: 'إغلاق النافذة أو القائمة النشطة' },
  ];

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0,0,0,0.45)' }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-md rounded-2xl border-[1.5px] p-5 space-y-4"
        style={{
          backgroundColor: 'var(--ar-surface)',
          borderColor: 'var(--ar-text)',
          boxShadow: '5px 5px 0 var(--marka-red)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 font-display font-bold text-sm" style={{ color: 'var(--ar-text)' }}>
            <Keyboard className="w-4 h-4" style={{ color: 'var(--ar-primary)' }} />
            <span>{isAr ? 'اختصارات لوحة المفاتيح' : 'Keyboard Shortcuts'}</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded cursor-pointer"
            style={{ color: 'var(--ar-text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
          {rows.map((r) => (
            <div key={r.keys} className="py-2 flex items-center justify-between gap-3 text-xs">
              <span style={{ color: 'var(--ar-text-secondary)' }}>{isAr ? r.ar : r.en}</span>
              <kbd
                className="font-mono text-[11px] px-2 py-0.5 rounded border shrink-0"
                dir="ltr"
                style={{
                  borderColor: 'var(--ar-border)',
                  backgroundColor: 'var(--ar-surface-muted)',
                  color: 'var(--ar-text)',
                }}
              >
                {r.keys}
              </kbd>
            </div>
          ))}
        </div>

        <label
          className="pt-2 border-t flex items-center justify-between gap-2 text-xs cursor-pointer"
          style={{ borderColor: 'var(--ar-border-subtle)', color: 'var(--ar-text)' }}
        >
          <span>{isAr ? 'تفعيل اختصارات لوحة المفاتيح' : 'Enable keyboard shortcuts'}</span>
          <input
            type="checkbox"
            checked={shortcutsEnabled}
            onChange={(e) => onToggleShortcuts(e.target.checked)}
            className="w-4 h-4 accent-[var(--ar-primary)]"
          />
        </label>
      </div>
    </div>
  );
}
