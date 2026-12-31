import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Copy, Plus, Send } from 'lucide-react';
import type { SocialAccountPublic, SocialContentItemRecord, SocialPlatform } from '../../types.ts';
import type { Lang } from '../../lib/i18n.ts';
import { PlatformIcon } from '../PlatformBadge.tsx';

type CalendarViewMode = 'month' | 'week' | 'day';

interface SocialContentCalendarProps {
  items: SocialContentItemRecord[];
  accounts: SocialAccountPublic[];
  lang: Lang;
  onReschedule: (item: SocialContentItemRecord, nextIso: string) => Promise<void>;
  onDuplicate: (item: SocialContentItemRecord) => Promise<void>;
  onEditItem: (item: SocialContentItemRecord) => void;
  onCreatePost: () => void;
}

const STATUS_STYLES: Record<string, { bg: string; fg: string; labelEn: string; labelAr: string }> = {
  scheduled: { bg: 'rgba(59,130,246,0.14)', fg: '#2563eb', labelEn: 'Scheduled', labelAr: 'مجدول' },
  published: { bg: 'rgba(16,185,129,0.14)', fg: '#059669', labelEn: 'Published', labelAr: 'منشور' },
  failed: { bg: 'rgba(239,68,68,0.14)', fg: '#dc2626', labelEn: 'Failed', labelAr: 'فشل' },
  partial: { bg: 'rgba(245,158,11,0.14)', fg: '#d97706', labelEn: 'Partial', labelAr: 'جزئي' },
  draft: { bg: 'rgba(100,116,139,0.14)', fg: '#475569', labelEn: 'Draft', labelAr: 'مسودة' },
  publishing: { bg: 'rgba(139,92,246,0.14)', fg: '#7c3aed', labelEn: 'Publishing', labelAr: 'جارٍ النشر' },
};

function getItemDate(item: SocialContentItemRecord): Date {
  const iso = item.scheduledFor || item.completedAt || item.createdAt;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function SocialContentCalendar({
  items,
  accounts,
  lang,
  onReschedule,
  onDuplicate,
  onEditItem,
  onCreatePost,
}: SocialContentCalendarProps) {
  const isAr = lang === 'ar';
  const [viewMode, setViewMode] = useState<CalendarViewMode>('month');
  const [cursor, setCursor] = useState(() => new Date());
  const [platformFilter, setPlatformFilter] = useState<'all' | SocialPlatform>('all');
  const [accountFilter, setAccountFilter] = useState<string>('all');
  const [draggedItemId, setDraggedItemId] = useState<string | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);

  const tz = useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  }, []);

  const filteredItems = useMemo(() => {
    return items.filter((item) => {
      if (platformFilter !== 'all' && !item.targets.some((t) => t.platform === platformFilter)) {
        return false;
      }
      if (accountFilter !== 'all' && !item.targets.some((t) => t.accountId === accountFilter)) {
        return false;
      }
      return true;
    });
  }, [items, platformFilter, accountFilter]);

  const itemsByDay = useMemo(() => {
    const map = new Map<string, SocialContentItemRecord[]>();
    for (const item of filteredItems) {
      const k = dayKey(getItemDate(item));
      const arr = map.get(k) || [];
      arr.push(item);
      map.set(k, arr);
    }
    return map;
  }, [filteredItems]);

  const monthCells = useMemo(() => {
    const year = cursor.getFullYear();
    const month = cursor.getMonth();
    const first = new Date(year, month, 1);
    const startOffset = first.getDay();
    const cells: Date[] = [];
    for (let i = 0; i < 42; i++) {
      cells.push(new Date(year, month, 1 - startOffset + i));
    }
    return cells;
  }, [cursor]);

  const weekCells = useMemo(() => {
    const d = new Date(cursor);
    const day = d.getDay();
    const start = new Date(d.getFullYear(), d.getMonth(), d.getDate() - day);
    return Array.from({ length: 7 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  }, [cursor]);

  function stepCursor(dir: -1 | 1) {
    const next = new Date(cursor);
    if (viewMode === 'month') next.setMonth(next.getMonth() + dir);
    else if (viewMode === 'week') next.setDate(next.getDate() + dir * 7);
    else next.setDate(next.getDate() + dir);
    setCursor(next);
  }

  async function handleDropOnDate(targetDate: Date) {
    setDragOverKey(null);
    if (!draggedItemId) return;
    const item = items.find((x) => x.id === draggedItemId);
    setDraggedItemId(null);
    if (!item || item.status === 'published' || item.status === 'publishing') return;

    const orig = getItemDate(item);
    const next = new Date(
      targetDate.getFullYear(),
      targetDate.getMonth(),
      targetDate.getDate(),
      orig.getHours(),
      orig.getMinutes()
    );
    if (next.getTime() < Date.now() + 60_000) {
      next.setHours(Math.max(new Date().getHours() + 1, 10), 0, 0, 0);
      if (next.getTime() < Date.now() + 60_000) {
        next.setTime(Date.now() + 15 * 60_000);
      }
    }
    await onReschedule(item, next.toISOString());
  }

  const weekdayNames = isAr
    ? ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت']
    : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const todayStr = dayKey(new Date());

  const renderChip = (item: SocialContentItemRecord) => {
    const st = STATUS_STYLES[item.status] || STATUS_STYLES.draft;
    const draggable = item.status === 'draft' || item.status === 'scheduled' || item.status === 'failed';
    const d = getItemDate(item);
    return (
      <div
        key={item.id}
        draggable={draggable}
        onDragStart={() => draggable && setDraggedItemId(item.id)}
        className="group rounded-md p-1.5 text-[11px] border cursor-pointer transition-opacity hover:opacity-90"
        style={{
          backgroundColor: st.bg,
          borderColor: 'var(--ar-border)',
          color: 'var(--ar-text)',
        }}
        onClick={() => onEditItem(item)}
      >
        <div className="flex items-center justify-between gap-1">
          <div className="flex items-center gap-1 min-w-0">
            {item.targets.slice(0, 2).map((t) => (
              <PlatformIcon key={t.accountId} platform={t.platform} className="w-3 h-3 shrink-0" />
            ))}
            <span className="font-semibold truncate" style={{ color: st.fg }}>
              {d.toLocaleTimeString(isAr ? 'ar-EG' : 'en-US', { hour: '2-digit', minute: '2-digit' })}
            </span>
          </div>
          <button
            type="button"
            title={isAr ? 'نسخ كمسودة' : 'Duplicate as draft'}
            onClick={(e) => {
              e.stopPropagation();
              void onDuplicate(item);
            }}
            className="opacity-0 group-hover:opacity-100 p-0.5 rounded cursor-pointer"
            style={{ color: 'var(--ar-text-muted)' }}
          >
            <Copy size={11} />
          </button>
        </div>
        <div className="truncate mt-0.5">{item.caption || (isAr ? 'بدون نص' : '(No caption)')}</div>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl border"
        style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => stepCursor(-1)}
            className="p-1.5 rounded-lg border cursor-pointer"
            style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
          >
            {isAr ? <ChevronRight size={15} /> : <ChevronLeft size={15} />}
          </button>
          <div className="text-sm font-semibold min-w-[140px] text-center" style={{ color: 'var(--ar-text)' }}>
            {cursor.toLocaleDateString(isAr ? 'ar-EG' : 'en-US', { month: 'long', year: 'numeric' })}
          </div>
          <button
            type="button"
            onClick={() => stepCursor(1)}
            className="p-1.5 rounded-lg border cursor-pointer"
            style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
          >
            {isAr ? <ChevronLeft size={15} /> : <ChevronRight size={15} />}
          </button>
          <button
            type="button"
            onClick={() => setCursor(new Date())}
            className="px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer"
            style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
          >
            {isAr ? 'اليوم' : 'Today'}
          </button>
          <span className="text-[11px] px-2 py-1 rounded-md" style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-muted)' }}>
            {tz}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={platformFilter}
            onChange={(e) => setPlatformFilter(e.target.value as 'all' | SocialPlatform)}
            className="px-2.5 py-1.5 rounded-lg border text-xs"
            style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
          >
            <option value="all">{isAr ? 'كل المنصات' : 'All platforms'}</option>
            <option value="facebook">Facebook</option>
            <option value="instagram">Instagram</option>
            <option value="tiktok">TikTok</option>
            <option value="youtube">YouTube</option>
          </select>

          <select
            value={accountFilter}
            onChange={(e) => setAccountFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg border text-xs max-w-[180px]"
            style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border)', color: 'var(--ar-text)' }}
          >
            <option value="all">{isAr ? 'كل الحسابات' : 'All accounts'}</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.accountName}
              </option>
            ))}
          </select>

          <div className="flex rounded-lg p-0.5" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
            {(['month', 'week', 'day'] as CalendarViewMode[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setViewMode(m)}
                className="px-2.5 py-1 rounded-md text-xs font-medium capitalize cursor-pointer"
                style={
                  viewMode === m
                    ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                    : { color: 'var(--ar-text-muted)' }
                }
              >
                {m === 'month' ? (isAr ? 'شهر' : 'Month') : m === 'week' ? (isAr ? 'أسبوع' : 'Week') : isAr ? 'يوم' : 'Day'}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onCreatePost}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-white cursor-pointer"
            style={{ backgroundColor: 'var(--ar-primary)' }}
          >
            <Plus size={14} />
            {isAr ? 'منشور جديد' : 'New Post'}
          </button>
        </div>
      </div>

      {/* Month View */}
      {viewMode === 'month' && (
        <div
          className="rounded-xl border overflow-hidden"
          style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
        >
          <div className="grid grid-cols-7 border-b" style={{ borderColor: 'var(--ar-border)', backgroundColor: 'var(--ar-surface-muted)' }}>
            {weekdayNames.map((w) => (
              <div key={w} className="px-2 py-2 text-[11px] font-semibold text-center" style={{ color: 'var(--ar-text-muted)' }}>
                {w}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7">
            {monthCells.map((cell) => {
              const k = dayKey(cell);
              const inMonth = cell.getMonth() === cursor.getMonth();
              const isToday = k === todayStr;
              const dayItems = itemsByDay.get(k) || [];
              return (
                <div
                  key={k}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOverKey(k);
                  }}
                  onDragLeave={() => setDragOverKey((prev) => (prev === k ? null : prev))}
                  onDrop={(e) => {
                    e.preventDefault();
                    void handleDropOnDate(cell);
                  }}
                  className="min-h-[112px] p-1.5 border-b border-r space-y-1 transition-colors"
                  style={{
                    borderColor: 'var(--ar-border)',
                    opacity: inMonth ? 1 : 0.45,
                    backgroundColor: dragOverKey === k ? 'rgba(59,130,246,0.08)' : undefined,
                  }}
                >
                  <div className="flex items-center justify-between">
                    <span
                      className="text-[11px] font-semibold w-5 h-5 flex items-center justify-center rounded-full"
                      style={
                        isToday
                          ? { backgroundColor: 'var(--ar-primary)', color: '#fff' }
                          : { color: 'var(--ar-text-muted)' }
                      }
                    >
                      {cell.getDate()}
                    </span>
                  </div>
                  <div className="space-y-1 max-h-[84px] overflow-y-auto">
                    {dayItems.map(renderChip)}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Week View */}
      {viewMode === 'week' && (
        <div className="grid grid-cols-1 md:grid-cols-7 gap-2">
          {weekCells.map((cell) => {
            const k = dayKey(cell);
            const dayItems = itemsByDay.get(k) || [];
            return (
              <div
                key={k}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverKey(k);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  void handleDropOnDate(cell);
                }}
                className="rounded-xl border p-2.5 min-h-[220px] space-y-2"
                style={{
                  backgroundColor: dragOverKey === k ? 'rgba(59,130,246,0.08)' : 'var(--ar-surface)',
                  borderColor: 'var(--ar-border)',
                }}
              >
                <div className="text-xs font-semibold pb-1.5 border-b" style={{ borderColor: 'var(--ar-border)', color: k === todayStr ? 'var(--ar-primary)' : 'var(--ar-text)' }}>
                  {cell.toLocaleDateString(isAr ? 'ar-EG' : 'en-US', { weekday: 'short', day: 'numeric', month: 'short' })}
                </div>
                {dayItems.length === 0 ? (
                  <div className="text-[11px] py-4 text-center" style={{ color: 'var(--ar-text-muted)' }}>
                    —
                  </div>
                ) : (
                  dayItems.map(renderChip)
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Day View */}
      {viewMode === 'day' && (
        <div
          className="rounded-xl border p-4 space-y-3"
          style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
        >
          <div className="text-sm font-semibold" style={{ color: 'var(--ar-text)' }}>
            {cursor.toLocaleDateString(isAr ? 'ar-EG' : 'en-US', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
          </div>
          {(itemsByDay.get(dayKey(cursor)) || []).length === 0 ? (
            <div className="py-10 text-center space-y-2" style={{ color: 'var(--ar-text-muted)' }}>
              <Send size={22} className="mx-auto opacity-50" />
              <div className="text-xs">{isAr ? 'لا توجد منشورات في هذا اليوم.' : 'No posts scheduled for this day.'}</div>
            </div>
          ) : (
            <div className="space-y-2">{(itemsByDay.get(dayKey(cursor)) || []).map(renderChip)}</div>
          )}
        </div>
      )}
    </div>
  );
}
