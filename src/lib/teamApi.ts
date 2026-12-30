import { getAuthToken } from './api.ts';
import type {
  Task,
  TeamActivityLogEntry,
  TeamMemberPerformance,
  TeamNotification,
  TeamTaskNote,
} from '../types.ts';

async function teamRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'Marka-SPA',
    ...((options.headers as Record<string, string> | undefined) || {}),
  };
  const token = getAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`/api/v1${path}`, { ...options, credentials: 'same-origin', headers });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(String(data.error || `Request failed (${res.status})`));
  }
  return data as T;
}

export interface TaskSummaryCounts {
  myOpen: number;
  teamOpen: number;
  today: number;
  overdue: number;
  completed: number;
}

export const teamApi = {
  listTasks: (params?: { view?: string; assignedUserId?: string; search?: string }) => {
    const qs = new URLSearchParams();
    if (params?.view) qs.set('view', params.view);
    if (params?.assignedUserId) qs.set('assignedUserId', params.assignedUserId);
    if (params?.search) qs.set('search', params.search);
    return teamRequest<{
      tasks: Task[];
      notesByTask: Record<string, TeamTaskNote[]>;
      summary: TaskSummaryCounts;
    }>(`/tasks${qs.toString() ? `?${qs}` : ''}`);
  },
  createTask: (body: Partial<Task>) =>
    teamRequest<{ task: Task }>('/tasks', { method: 'POST', body: JSON.stringify(body) }),
  updateTask: (id: string, body: Partial<Task>) =>
    teamRequest<{ task: Task }>(`/tasks/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteTask: (id: string) =>
    teamRequest<{ deleted: boolean }>(`/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  addTaskNote: (taskId: string, body: string, mentionedUserIds?: string[]) =>
    teamRequest<{ note: TeamTaskNote }>(`/tasks/${encodeURIComponent(taskId)}/notes`, {
      method: 'POST',
      body: JSON.stringify({ body, mentionedUserIds }),
    }),
  listNotifications: () =>
    teamRequest<{ notifications: TeamNotification[]; unreadCount: number }>('/team/notifications'),
  markNotificationRead: (id: string) =>
    teamRequest<{ ok: boolean }>(`/team/notifications/${encodeURIComponent(id)}/read`, { method: 'POST' }),
  markAllNotificationsRead: () =>
    teamRequest<{ ok: boolean; marked: number }>('/team/notifications/read-all', { method: 'POST' }),
  listActivity: (params?: { entityType?: string; entityId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.entityType) qs.set('entityType', params.entityType);
    if (params?.entityId) qs.set('entityId', params.entityId);
    return teamRequest<{ activity: TeamActivityLogEntry[] }>(`/team/activity${qs.toString() ? `?${qs}` : ''}`);
  },
  getPerformance: () => teamRequest<{ members: TeamMemberPerformance[] }>('/team/performance'),
};
