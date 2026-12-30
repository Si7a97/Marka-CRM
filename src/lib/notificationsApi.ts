import { getAuthToken } from './api.ts';
import type {
  NotificationAnnouncement,
  NotificationCategory,
  NotificationFilterKey,
  NotificationListResponse,
  NotificationMutePreset,
  NotificationPreferences,
  NotificationPriority,
  OwnerAnnouncementTargetType,
  PlatformAnnouncementTargetType,
  UnifiedNotification,
} from '../types.ts';

async function notifRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'Marka-SPA',
    ...((options.headers as Record<string, string> | undefined) || {}),
  };
  const token = getAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`/api/v1${path}`, {
    ...options,
    credentials: 'same-origin',
    headers,
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const err = new Error(String(data.error || `Request failed (${res.status})`)) as Error & {
      status?: number;
    };
    err.status = res.status;
    throw err;
  }
  return data as T;
}

export interface NotificationRecipientUser {
  id: string;
  name: string;
  email: string;
  role: string;
  title?: string;
}

export interface NotificationRecipientsPayload {
  users: NotificationRecipientUser[];
  roles: string[];
  teams: string[];
}

export interface PlatformAnnouncementTargetsPayload {
  tenants: Array<{ id: string; name: string; plan: string; status: string }>;
  plans: string[];
  users: Array<{ id: string; name: string; email: string; tenantId: string; role: string }>;
}

export interface CreateOwnerAnnouncementInput {
  title: string;
  message: string;
  category: NotificationCategory;
  priority: NotificationPriority;
  targetType: OwnerAnnouncementTargetType;
  targetIds: string[];
  actionPage?: string;
  actionUrl?: string;
  scheduledFor?: string;
}

export interface CreatePlatformAnnouncementInput {
  title: string;
  message: string;
  category: NotificationCategory;
  priority: NotificationPriority;
  targetType: PlatformAnnouncementTargetType;
  targetIds: string[];
  actionPage?: string;
  actionUrl?: string;
  scheduledFor?: string;
}

export interface NotificationMuteState {
  mutedUntil?: string | null;
  muteIndefinite?: boolean;
}

export function isMuteActive(prefs: NotificationMuteState | null | undefined, nowMs = Date.now()): boolean {
  if (!prefs) return false;
  if (prefs.muteIndefinite) return true;
  if (!prefs.mutedUntil) return false;
  const untilMs = Date.parse(prefs.mutedUntil);
  return Number.isFinite(untilMs) && untilMs > nowMs;
}

export function formatMuteRemaining(
  prefs: NotificationMuteState | null | undefined,
  lang: 'en' | 'ar',
  nowMs = Date.now()
): string {
  if (!prefs) return '';
  if (prefs.muteIndefinite) {
    return lang === 'ar' ? 'حتى إعادة التفعيل يدوياً' : 'Until manually re-enabled';
  }
  if (!prefs.mutedUntil) return '';
  const untilMs = Date.parse(prefs.mutedUntil);
  if (!Number.isFinite(untilMs) || untilMs <= nowMs) return '';
  const totalMin = Math.max(1, Math.ceil((untilMs - nowMs) / 60_000));
  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours === 0) {
    return lang === 'ar' ? `متبقي ${mins} د` : `${mins}m left`;
  }
  if (mins === 0) {
    return lang === 'ar' ? `متبقي ${hours} س` : `${hours}h left`;
  }
  return lang === 'ar' ? `متبقي ${hours} س و${mins} د` : `${hours}h ${mins}m left`;
}

const SYNC_CHANNEL = 'marka_notifications_sync';
const SYNC_STORAGE_KEY = 'marka_notifications_sync_ping';

export function broadcastNotificationSync(reason: string, unreadCount?: number): void {
  const payload = { reason, unreadCount, ts: Date.now() };
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const ch = new BroadcastChannel(SYNC_CHANNEL);
      ch.postMessage(payload);
      ch.close();
    }
  } catch {
    // ignore channel errors
  }
  try {
    localStorage.setItem(SYNC_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage errors
  }
}

export function subscribeNotificationCrossTabSync(
  handler: (payload: { reason?: string; unreadCount?: number; ts?: number }) => void
): () => void {
  let ch: BroadcastChannel | null = null;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      ch = new BroadcastChannel(SYNC_CHANNEL);
      ch.onmessage = (event) => {
        if (event?.data && typeof event.data === 'object') {
          handler(event.data as { reason?: string; unreadCount?: number; ts?: number });
        }
      };
    }
  } catch {
    ch = null;
  }

  const onStorage = (event: StorageEvent) => {
    if (event.key !== SYNC_STORAGE_KEY || !event.newValue) return;
    try {
      const parsed = JSON.parse(event.newValue) as { reason?: string; unreadCount?: number; ts?: number };
      handler(parsed);
    } catch {
      // ignore invalid JSON
    }
  };
  window.addEventListener('storage', onStorage);

  return () => {
    window.removeEventListener('storage', onStorage);
    if (ch) {
      try {
        ch.close();
      } catch {
        // ignore
      }
    }
  };
}

export const notificationsApi = {
  list: (params: {
    filter?: NotificationFilterKey;
    search?: string;
    page?: number;
    pageSize?: number;
  } = {}): Promise<NotificationListResponse> => {
    const qs = new URLSearchParams();
    if (params.filter) qs.set('filter', params.filter);
    if (params.search && params.search.trim()) qs.set('search', params.search.trim());
    if (params.page) qs.set('page', String(params.page));
    if (params.pageSize) qs.set('pageSize', String(params.pageSize));
    const q = qs.toString();
    return notifRequest<NotificationListResponse>(`/notifications${q ? `?${q}` : ''}`);
  },

  getUnreadCount: (): Promise<{ unreadCount: number }> =>
    notifRequest<{ unreadCount: number }>('/notifications/unread-count'),

  setRead: (
    id: string,
    read: boolean
  ): Promise<{ ok: boolean; notification: UnifiedNotification; unreadCount: number }> =>
    notifRequest(`/notifications/${encodeURIComponent(id)}/read`, {
      method: 'POST',
      body: JSON.stringify({ read }),
    }),

  markAllRead: (
    filter?: NotificationFilterKey
  ): Promise<{ ok: boolean; marked: number; unreadCount: number }> =>
    notifRequest('/notifications/read-all', {
      method: 'POST',
      body: JSON.stringify(filter ? { filter } : {}),
    }),

  dismiss: (id: string): Promise<{ ok: boolean; unreadCount: number }> =>
    notifRequest(`/notifications/${encodeURIComponent(id)}/dismiss`, {
      method: 'POST',
    }),

  getPreferences: (): Promise<{ preferences: NotificationPreferences }> =>
    notifRequest<{ preferences: NotificationPreferences }>('/notifications/preferences'),

  savePreferences: (
    prefs: Partial<NotificationPreferences>
  ): Promise<{ preferences: NotificationPreferences }> =>
    notifRequest<{ preferences: NotificationPreferences }>('/notifications/preferences', {
      method: 'PUT',
      body: JSON.stringify(prefs),
    }),

  setMute: (
    preset: NotificationMutePreset
  ): Promise<{ ok: boolean; preferences: NotificationPreferences; unreadCount: number }> =>
    notifRequest<{ ok: boolean; preferences: NotificationPreferences; unreadCount: number }>(
      '/notifications/mute',
      {
        method: 'PUT',
        body: JSON.stringify({ preset }),
      }
    ),

  getOwnerRecipients: (): Promise<NotificationRecipientsPayload> =>
    notifRequest<NotificationRecipientsPayload>('/notifications/recipients'),

  listOwnerAnnouncements: (): Promise<{ announcements: NotificationAnnouncement[] }> =>
    notifRequest<{ announcements: NotificationAnnouncement[] }>('/notifications/announcements'),

  createOwnerAnnouncement: (
    input: CreateOwnerAnnouncementInput
  ): Promise<{ announcement: NotificationAnnouncement }> =>
    notifRequest<{ announcement: NotificationAnnouncement }>('/notifications/announcements', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  cancelOwnerAnnouncement: (
    id: string
  ): Promise<{ ok: boolean; announcement: NotificationAnnouncement }> =>
    notifRequest(`/notifications/announcements/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  getPlatformTargets: (): Promise<PlatformAnnouncementTargetsPayload> =>
    notifRequest<PlatformAnnouncementTargetsPayload>('/platform/announcements/targets'),

  listPlatformAnnouncements: (): Promise<{ announcements: NotificationAnnouncement[] }> =>
    notifRequest<{ announcements: NotificationAnnouncement[] }>('/platform/announcements'),

  createPlatformAnnouncement: (
    input: CreatePlatformAnnouncementInput
  ): Promise<{ announcement: NotificationAnnouncement }> =>
    notifRequest<{ announcement: NotificationAnnouncement }>('/platform/announcements', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  cancelPlatformAnnouncement: (
    id: string
  ): Promise<{ ok: boolean; announcement: NotificationAnnouncement }> =>
    notifRequest(`/platform/announcements/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};
