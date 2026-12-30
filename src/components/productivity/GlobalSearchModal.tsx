import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CalendarDays,
  CheckSquare,
  Clock,
  FileText,
  Kanban,
  Loader2,
  MessageSquare,
  Package,
  Receipt,
  Search,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type { Lang } from '../../lib/i18n.ts';
import {
  productivityApi,
  type RecentItem,
  type SearchGroup,
  type SearchResultItem,
} from '../../lib/productivityApi.ts';
import { formatRelativeTime } from '../../lib/format.ts';

interface GlobalSearchModalProps {
  open: boolean;
  onClose: () => void;
  lang: Lang;
  onSelectResult: (item: SearchResultItem) => void;
  onSelectRecent: (item: RecentItem) => void;
}

function getEntityIcon(type: string) {
  switch (type) {
    case 'contact':
      return Users;
    case 'conversation':
      return MessageSquare;
    case 'opportunity':
      return Kanban;
    case 'task':
      return CheckSquare;
    case 'appointment':
      return CalendarDays;
    case 'product':
      return Package;
    case 'quote':
      return FileText;
    case 'invoice':
      return Receipt;
    default:
      return Search;
  }
}

function HighlightText({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  if (!q) return <>{text}</>;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const parts = text.split(new RegExp(`(${escaped})`, 'gi'));
  return (
    <>
      {parts.map((part, i) =>
        part.toLowerCase() === q.toLowerCase() ? (
          <mark
            key={i}
            className="rounded px-0.5 font-semibold"
            style={{ backgroundColor: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)' }}
          >
            {part}
          </mark>
        ) : (
          <span key={i}>{part}</span>
        )
      )}
    </>
  );
}

export function GlobalSearchModal({
  open,
  onClose,
  lang,
  onSelectResult,
  onSelectRecent,
}: GlobalSearchModalProps) {
  const isAr = lang === 'ar';
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [groups, setGroups] = useState<SearchGroup[]>([]);
  const [total, setTotal] = useState(0);
  const [recentItems, setRecentItems] = useState<RecentItem[]>([]);
  const [recentSearches, setRecentSearches] = useState<string[]>([]);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);

  const flatItems = useMemo(() => {
    if (query.trim()) {
      const list: Array<{ kind: 'result'; item: SearchResultItem }> = [];
      for (const g of groups) {
        for (const item of g.items) list.push({ kind: 'result', item });
      }
      return list;
    }
    return recentItems.map((item) => ({ kind: 'recent' as const, item }));
  }, [query, groups, recentItems]);

  const loadEmptyState = useCallback(async () => {
    try {
      const [sug, rec] = await Promise.all([
        productivityApi.getSearchSuggestions(),
        productivityApi.listRecentItems(),
      ]);
      setSuggestions(sug.suggestions || []);
      setRecentSearches(sug.recentSearches || []);
      setRecentItems(rec.items || []);
    } catch {
      // silent fallback
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setActiveIndex(0);
    setError(null);
    void loadEmptyState();
    const timer = window.setTimeout(() => inputRef.current?.focus(), 40);
    return () => window.clearTimeout(timer);
  }, [open, loadEmptyState]);

  // Debounced server-side search with abort protection
  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setGroups([]);
      setTotal(0);
      setLoading(false);
      setError(null);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const timer = window.setTimeout(() => {
      productivityApi
        .search(trimmed, { limit: 6, signal: controller.signal })
        .then((res) => {
          setGroups(res.groups || []);
          setTotal(res.total || 0);
          setRecentSearches(res.recentSearches || []);
          setActiveIndex(0);
        })
        .catch((err) => {
          if (err?.name === 'AbortError') return;
          setError(err instanceof Error ? err.message : 'Search failed.');
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 220);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, open]);

  // Keyboard navigation
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (flatItems.length === 0 ? 0 : (prev + 1) % flatItems.length));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) =>
          flatItems.length === 0 ? 0 : (prev - 1 + flatItems.length) % flatItems.length
        );
      } else if (e.key === 'Enter' && flatItems[activeIndex]) {
        e.preventDefault();
        const selected = flatItems[activeIndex];
        if (selected.kind === 'result') onSelectResult(selected.item);
        else onSelectRecent(selected.item);
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, flatItems, activeIndex, onClose, onSelectResult, onSelectRecent]);

  if (!open) return null;

  let runningIndex = -1;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-start justify-center pt-[8vh] px-3 sm:px-4"
      style={{ backgroundColor: 'rgba(0,0,0,0.48)' }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isAr ? 'البحث الشامل' : 'Global Search'}
        className="w-full max-w-2xl rounded-2xl border-[1.5px] overflow-hidden"
        style={{
          backgroundColor: 'var(--ar-surface)',
          borderColor: 'var(--ar-text)',
          boxShadow: '6px 6px 0 var(--marka-red)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Input Header */}
        <div
          className="px-4 py-3 flex items-center gap-3 border-b"
          style={{ borderColor: 'var(--ar-border-subtle)' }}
        >
          {loading ? (
            <Loader2 className="w-4 h-4 animate-spin shrink-0" style={{ color: 'var(--ar-primary)' }} />
          ) : (
            <Search className="w-4 h-4 shrink-0" style={{ color: 'var(--ar-text-muted)' }} />
          )}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              isAr
                ? 'ابحث في الجهات، المحادثات، الفرص، المهام، المواعيد، المنتجات، العروض، الفواتير...'
                : 'Search contacts, conversations, deals, tasks, appointments, invoices...'
            }
            className="flex-1 bg-transparent text-sm outline-none"
            style={{ color: 'var(--ar-text)' }}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="p-1 rounded hover:opacity-75 cursor-pointer"
              style={{ color: 'var(--ar-text-muted)' }}
              aria-label="Clear"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <kbd
            className="hidden sm:inline text-[10px] font-mono px-1.5 py-0.5 rounded border"
            style={{
              borderColor: 'var(--ar-border)',
              color: 'var(--ar-text-muted)',
              backgroundColor: 'var(--ar-surface-muted)',
            }}
          >
            Esc
          </kbd>
        </div>

        {/* Body */}
        <div className="max-h-[62vh] overflow-y-auto p-3 space-y-4">
          {error && (
            <div
              className="p-3 rounded-lg border flex items-center gap-2 text-xs"
              style={{
                borderColor: 'var(--ar-danger)',
                backgroundColor: 'var(--ar-danger-soft)',
                color: 'var(--ar-danger)',
              }}
            >
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {!query.trim() ? (
            <div className="space-y-4">
              {/* Recent searches */}
              {recentSearches.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between px-1">
                    <span className="text-[11px] font-semibold uppercase" style={{ color: 'var(--ar-text-muted)' }}>
                      {isAr ? 'عمليات البحث الأخيرة' : 'Recent Searches'}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        void productivityApi.clearRecentSearches();
                        setRecentSearches([]);
                      }}
                      className="text-[11px] hover:underline cursor-pointer"
                      style={{ color: 'var(--ar-text-muted)' }}
                    >
                      {isAr ? 'مسح' : 'Clear'}
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {recentSearches.map((rs) => (
                      <button
                        key={rs}
                        type="button"
                        onClick={() => setQuery(rs)}
                        className="px-2.5 py-1 rounded-md text-xs border cursor-pointer hover:opacity-85"
                        style={{
                          borderColor: 'var(--ar-border-subtle)',
                          backgroundColor: 'var(--ar-surface-muted)',
                          color: 'var(--ar-text-secondary)',
                        }}
                      >
                        {rs}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Suggestions */}
              {suggestions.length > 0 && (
                <div className="space-y-2">
                  <div className="px-1 text-[11px] font-semibold uppercase" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr ? 'اقتراحات سريعة' : 'Suggestions'}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {suggestions.map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => setQuery(s)}
                        className="px-2.5 py-1 rounded-md text-xs border cursor-pointer"
                        style={{
                          borderColor: 'var(--ar-border)',
                          backgroundColor: 'var(--ar-surface)',
                          color: 'var(--ar-text)',
                        }}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Recent Items */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between px-1">
                  <span className="text-[11px] font-semibold uppercase flex items-center gap-1.5" style={{ color: 'var(--ar-text-muted)' }}>
                    <Clock className="w-3.5 h-3.5" />
                    {isAr ? 'العناصر الأخيرة' : 'Recent Items'}
                  </span>
                  {recentItems.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        void productivityApi.clearRecentItems();
                        setRecentItems([]);
                      }}
                      className="text-[11px] hover:underline cursor-pointer"
                      style={{ color: 'var(--ar-text-muted)' }}
                    >
                      {isAr ? 'مسح السجل' : 'Clear history'}
                    </button>
                  )}
                </div>

                {recentItems.length === 0 ? (
                  <div className="py-6 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr
                      ? 'ستظهر هنا آخر السجلات والصفحات التي زرتها للوصول السريع.'
                      : 'Recently visited records and pages will appear here for quick access.'}
                  </div>
                ) : (
                  <div className="space-y-0.5">
                    {recentItems.map((item, idx) => {
                      const Icon = getEntityIcon(item.entityType);
                      const isActive = idx === activeIndex;
                      return (
                        <div
                          key={item.id}
                          onClick={() => {
                            onSelectRecent(item);
                            onClose();
                          }}
                          className="group px-3 py-2 rounded-lg flex items-center justify-between gap-2 cursor-pointer"
                          style={{
                            backgroundColor: isActive ? 'var(--ar-primary-soft)' : 'transparent',
                          }}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <Icon className="w-4 h-4 shrink-0" style={{ color: isActive ? 'var(--ar-primary-ink)' : 'var(--ar-text-muted)' }} />
                            <div className="min-w-0">
                              <div className="text-xs font-semibold truncate" style={{ color: 'var(--ar-text)' }}>
                                {item.title}
                              </div>
                              <div className="text-[10px] truncate" style={{ color: 'var(--ar-text-muted)' }}>
                                {item.entityType} {item.subtitle ? `· ${item.subtitle}` : ''} · {formatRelativeTime(item.visitedAt)}
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void productivityApi.removeRecentItem(item.id).then((res) => setRecentItems(res.items));
                            }}
                            className="p-1 rounded opacity-0 group-hover:opacity-100 cursor-pointer"
                            style={{ color: 'var(--ar-text-muted)' }}
                            title={isAr ? 'إزالة' : 'Remove'}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : loading && groups.length === 0 ? (
            <div className="py-10 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
              {isAr ? 'جاري البحث...' : 'Searching workspace...'}
            </div>
          ) : groups.length === 0 ? (
            <div className="py-10 text-center space-y-1">
              <div className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'لا توجد نتائج مطابقة' : 'No matching records'}
              </div>
              <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr
                  ? 'جرّب البحث بالاسم أو رقم الهاتف أو البريد الإلكتروني أو معرف السجل.'
                  : 'Try searching by name, phone number, email, or record ID.'}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {groups.map((group) => {
                const Icon = getEntityIcon(group.type);
                return (
                  <div key={group.type} className="space-y-1">
                    <div className="px-2 flex items-center justify-between text-[11px] font-semibold uppercase" style={{ color: 'var(--ar-text-muted)' }}>
                      <span>{isAr ? group.labelAr : group.labelEn}</span>
                      <span className="font-mono tabular-nums">{group.total}</span>
                    </div>
                    {group.items.map((item) => {
                      runningIndex += 1;
                      const isActive = runningIndex === activeIndex;
                      return (
                        <button
                          key={`${group.type}_${item.id}`}
                          type="button"
                          onClick={() => {
                            onSelectResult(item);
                            onClose();
                          }}
                          className="w-full text-start px-3 py-2 rounded-lg flex items-center justify-between gap-3 cursor-pointer"
                          style={{
                            backgroundColor: isActive ? 'var(--ar-primary-soft)' : 'transparent',
                          }}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <Icon
                              className="w-4 h-4 shrink-0"
                              style={{ color: isActive ? 'var(--ar-primary-ink)' : 'var(--ar-text-muted)' }}
                            />
                            <div className="min-w-0">
                              <div className="text-xs font-semibold truncate" style={{ color: 'var(--ar-text)' }}>
                                <HighlightText text={item.title} query={query} />
                              </div>
                              {item.subtitle && (
                                <div className="text-[11px] truncate" style={{ color: 'var(--ar-text-muted)' }}>
                                  <HighlightText text={item.subtitle} query={query} />
                                </div>
                              )}
                            </div>
                          </div>
                          {item.status && (
                            <span
                              className="text-[10px] font-semibold px-2 py-0.5 rounded uppercase shrink-0"
                              style={{
                                backgroundColor: 'var(--ar-surface-muted)',
                                color: 'var(--ar-text-secondary)',
                              }}
                            >
                              {item.status}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer hints */}
        <div
          className="px-4 py-2 border-t flex items-center justify-between text-[10px]"
          style={{
            borderColor: 'var(--ar-border-subtle)',
            backgroundColor: 'var(--ar-surface-muted)',
            color: 'var(--ar-text-muted)',
          }}
        >
          <span>
            {query.trim()
              ? isAr
                ? `${total} نتيجة`
                : `${total} result(s)`
              : isAr
                ? '↑ ↓ للتنقل · Enter للفتح · Esc للإغلاق'
                : '↑ ↓ navigate · Enter open · Esc close'}
          </span>
          <span className="font-mono">Ctrl / Cmd + K</span>
        </div>
      </div>
    </div>
  );
}
