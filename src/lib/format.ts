export function formatCurrency(amount: number, currency = 'USD'): string {
  const safeAmount = Number.isFinite(Number(amount)) ? Number(amount) : 0;
  const code = (currency || 'USD').trim().toUpperCase();
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: code,
      maximumFractionDigits: 0,
    }).format(safeAmount);
  } catch {
    return `${Math.round(safeAmount).toLocaleString('en-US')} ${code}`;
  }
}

export function formatRelativeTime(iso: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  const ts = date.getTime();
  if (Number.isNaN(ts)) return '—';
  const diffMs = Math.max(0, Date.now() - ts);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function formatClock(iso: string): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function getInitials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || '')
    .join('');
}

export function isArabicText(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}
