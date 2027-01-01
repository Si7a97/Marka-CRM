import type { Express, Request, Response } from 'express';
import type {
  AppStoreData,
  NotificationCategory,
  NotificationFilterKey,
  NotificationMutePreset,
  NotificationPriority,
  OwnerAnnouncementTargetType,
  PlatformAnnouncementTargetType,
} from '../../src/types.ts';
import type { AuthService } from '../auth.ts';
import {
  cancelAnnouncement,
  dismissNotification,
  getUnreadCount,
  getUserNotificationPreferences,
  listNotifications,
  listPlatformAnnouncements,
  listTenantAnnouncements,
  markAllUnifiedNotificationsRead,
  saveAnnouncement,
  saveUserNotificationPreferences,
  setNotificationReadState,
  setUserNotificationMute,
} from './notificationStore.ts';
import { createAnnouncementRecord, dispatchAnnouncement } from './notificationRouter.ts';

export interface NotificationRoutesDeps {
  authService: AuthService;
  storeGetter: () => AppStoreData;
  auditLogger: (tenantId: string, actor: string, action: string, entityType: string, entityId: string) => void;
}

const VALID_FILTERS: NotificationFilterKey[] = [
  'all',
  'unread',
  'read',
  'important',
  'business',
  'team',
  'system',
  'billing',
  'updates',
];
const VALID_CATEGORIES: NotificationCategory[] = ['business', 'team', 'system', 'billing', 'updates'];
const VALID_PRIORITIES: NotificationPriority[] = ['low', 'normal', 'high', 'urgent'];
const OWNER_TARGET_TYPES: OwnerAnnouncementTargetType[] = ['user', 'users', 'team', 'role', 'all_users'];
const PLATFORM_TARGET_TYPES: PlatformAnnouncementTargetType[] = ['all_tenants', 'tenants', 'users', 'plans'];

function isTenantAdminOrOwner(req: Request): boolean {
  const auth = req.auth;
  if (!auth) return false;
  if (auth.platformScope === 'platform' && (auth.hierarchyRole === 'root_owner' || auth.hierarchyRole === 'owner_admin')) {
    return true;
  }
  if (auth.hierarchyRole === 'business_admin') return true;
  const r = String(auth.role || '').toLowerCase();
  return r === 'owner' || r === 'admin';
}

function isPlatformSuperAdmin(req: Request): boolean {
  const auth = req.auth;
  return Boolean(
    auth &&
      auth.platformScope === 'platform' &&
      (auth.hierarchyRole === 'root_owner' || auth.hierarchyRole === 'owner_admin')
  );
}

export function registerNotificationRoutes(app: Express, deps: NotificationRoutesDeps): void {
  const { authService, storeGetter, auditLogger } = deps;
  const requireAuth = authService.requireAuth;

  // ==================== USER NOTIFICATION INBOX ====================
  app.get('/api/v1/notifications', requireAuth, (req: Request, res: Response) => {
    const rawFilter = String(req.query.filter || 'all') as NotificationFilterKey;
    const filter: NotificationFilterKey = VALID_FILTERS.includes(rawFilter) ? rawFilter : 'all';
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const page = Number(req.query.page || 1);
    const pageSize = Number(req.query.pageSize || 20);
    res.json(
      listNotifications(req.auth!.tenantId, req.auth!.id, {
        filter,
        search,
        page,
        pageSize,
      })
    );
  });

  app.get('/api/v1/notifications/unread-count', requireAuth, (req: Request, res: Response) => {
    res.json({ unreadCount: getUnreadCount(req.auth!.tenantId, req.auth!.id) });
  });

  app.post('/api/v1/notifications/:id/read', requireAuth, (req: Request, res: Response) => {
    const read = req.body?.read === undefined ? true : Boolean(req.body.read);
    const updated = setNotificationReadState(req.auth!.tenantId, req.auth!.id, String(req.params.id), read);
    if (!updated) return res.status(404).json({ error: 'Notification not found.' });
    res.json({
      ok: true,
      notification: updated,
      unreadCount: getUnreadCount(req.auth!.tenantId, req.auth!.id),
    });
  });

  app.post('/api/v1/notifications/read-all', requireAuth, (req: Request, res: Response) => {
    const rawFilter = typeof req.body?.filter === 'string' ? (req.body.filter as NotificationFilterKey) : undefined;
    const filter = rawFilter && VALID_FILTERS.includes(rawFilter) ? rawFilter : undefined;
    const marked = markAllUnifiedNotificationsRead(req.auth!.tenantId, req.auth!.id, filter);
    res.json({
      ok: true,
      marked,
      unreadCount: getUnreadCount(req.auth!.tenantId, req.auth!.id),
    });
  });

  app.post('/api/v1/notifications/:id/dismiss', requireAuth, (req: Request, res: Response) => {
    const ok = dismissNotification(req.auth!.tenantId, req.auth!.id, String(req.params.id));
    if (!ok) return res.status(404).json({ error: 'Notification not found.' });
    res.json({
      ok: true,
      unreadCount: getUnreadCount(req.auth!.tenantId, req.auth!.id),
    });
  });

  // ==================== USER PREFERENCES ====================
  app.get('/api/v1/notifications/preferences', requireAuth, (req: Request, res: Response) => {
    res.json({ preferences: getUserNotificationPreferences(req.auth!.tenantId, req.auth!.id) });
  });

  app.put('/api/v1/notifications/preferences', requireAuth, (req: Request, res: Response) => {
    const updated = saveUserNotificationPreferences(req.auth!.tenantId, req.auth!.id, req.body || {});
    res.json({ preferences: updated });
  });

  app.put('/api/v1/notifications/mute', requireAuth, (req: Request, res: Response) => {
    const preset = String(req.body?.preset || '').trim() as NotificationMutePreset;
    const validPresets: NotificationMutePreset[] = ['1h', '8h', '20h', 'indefinite', 'off'];
    if (!validPresets.includes(preset)) {
      return res.status(400).json({ error: 'Invalid mute preset. Use 1h, 8h, 20h, indefinite, or off.' });
    }
    const updated = setUserNotificationMute(req.auth!.tenantId, req.auth!.id, preset);
    res.json({
      ok: true,
      preferences: updated,
      unreadCount: getUnreadCount(req.auth!.tenantId, req.auth!.id),
    });
  });

  // ==================== OWNER / TENANT ADMIN ANNOUNCEMENTS ====================
  app.get('/api/v1/notifications/recipients', requireAuth, (req: Request, res: Response) => {
    if (!isTenantAdminOrOwner(req)) {
      return res.status(403).json({ error: 'Only tenant owners and administrators can target announcements.' });
    }
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const usersMap = new Map<string, { id: string; name: string; email: string; role: string; title?: string }>();
    for (const u of store.users || []) {
      if (u.tenantId === tenantId && u.status === 'active') {
        usersMap.set(u.id, { id: u.id, name: u.name, email: u.email, role: u.role, title: u.title });
      }
    }
    for (const a of store.authUsers || []) {
      if (a.status !== 'active') continue;
      if (a.tenantId !== tenantId && !(a.allowedTenantIds || []).includes(tenantId)) continue;
      if (!usersMap.has(a.id)) {
        usersMap.set(a.id, { id: a.id, name: a.name, email: a.email, role: a.role });
      }
    }
    const users = Array.from(usersMap.values());
    const roles = Array.from(new Set(users.map((u) => u.role).filter(Boolean)));
    const teams = Array.from(
      new Set(
        users
          .map((u) => u.title || u.role)
          .filter((x): x is string => Boolean(x && x.trim()))
      )
    );
    res.json({ users, roles, teams });
  });

  app.get('/api/v1/notifications/announcements', requireAuth, (req: Request, res: Response) => {
    if (!isTenantAdminOrOwner(req)) {
      return res.status(403).json({ error: 'Only tenant owners and administrators can view announcements.' });
    }
    res.json({ announcements: listTenantAnnouncements(req.auth!.tenantId) });
  });

  app.post('/api/v1/notifications/announcements', requireAuth, (req: Request, res: Response) => {
    if (!isTenantAdminOrOwner(req)) {
      return res.status(403).json({ error: 'Only tenant owners and administrators can send announcements.' });
    }
    const tenantId = req.auth!.tenantId;
    const b = req.body || {};
    const title = String(b.title || '').trim().slice(0, 180);
    const message = String(b.message || '').trim().slice(0, 1000);
    if (!title || !message) {
      return res.status(400).json({ error: 'Title and message are required.' });
    }
    const targetType: OwnerAnnouncementTargetType = OWNER_TARGET_TYPES.includes(b.targetType)
      ? b.targetType
      : 'all_users';
    const targetIds = Array.isArray(b.targetIds)
      ? b.targetIds.map((x: unknown) => String(x).trim()).filter(Boolean)
      : [];
    if (targetType !== 'all_users' && targetIds.length === 0) {
      return res.status(400).json({ error: 'Select at least one recipient target.' });
    }
    const category: NotificationCategory = VALID_CATEGORIES.includes(b.category) ? b.category : 'updates';
    const priority: NotificationPriority = VALID_PRIORITIES.includes(b.priority) ? b.priority : 'normal';
    const scheduledFor =
      typeof b.scheduledFor === 'string' && Number.isFinite(Date.parse(b.scheduledFor))
        ? new Date(Date.parse(b.scheduledFor)).toISOString()
        : undefined;

    const ann = createAnnouncementRecord({
      scope: 'tenant',
      tenantId,
      title,
      message,
      category,
      priority,
      targetType,
      targetIds,
      actionPage: typeof b.actionPage === 'string' && b.actionPage.trim() ? b.actionPage.trim() : undefined,
      actionUrl: typeof b.actionUrl === 'string' && b.actionUrl.trim() ? b.actionUrl.trim() : undefined,
      createdByUserId: req.auth!.id,
      createdByName: req.auth!.name,
      scheduledFor,
    });

    if (ann.status === 'scheduled') {
      saveAnnouncement(ann);
    } else {
      dispatchAnnouncement(storeGetter(), ann);
    }
    auditLogger(tenantId, req.auth!.name, `Sent tenant announcement: ${ann.title}`, 'announcement', ann.id);
    res.status(201).json({ announcement: ann });
  });

  app.delete('/api/v1/notifications/announcements/:id', requireAuth, (req: Request, res: Response) => {
    if (!isTenantAdminOrOwner(req)) {
      return res.status(403).json({ error: 'Forbidden.' });
    }
    const cancelled = cancelAnnouncement(String(req.params.id), 'tenant', req.auth!.tenantId);
    if (!cancelled) return res.status(404).json({ error: 'Scheduled announcement not found.' });
    res.json({ ok: true, announcement: cancelled });
  });

  // ==================== PLATFORM SUPER-ADMIN ANNOUNCEMENTS ====================
  app.get('/api/v1/platform/announcements/targets', requireAuth, (req: Request, res: Response) => {
    if (!isPlatformSuperAdmin(req)) {
      return res.status(403).json({ error: 'Platform super-admin access required.' });
    }
    const auth = req.auth!;
    const store = storeGetter();
    const isRoot = auth.hierarchyRole === 'root_owner';
    const allowedSet = new Set(auth.allowedTenantIds);
    const tenants = (store.tenants || [])
      .filter((t) => isRoot || allowedSet.has(t.id))
      .map((t) => ({
        id: t.id,
        name: t.name,
        plan: t.plan,
        status: t.status,
      }));
    const plans = Array.from(new Set(tenants.map((t) => t.plan).filter(Boolean)));
    const users = (store.authUsers || [])
      .filter((u) => {
        if (u.status !== 'active') return false;
        if (isRoot) return true;
        if (u.tenantId && allowedSet.has(u.tenantId)) return true;
        return (u.allowedTenantIds || []).some((tid) => allowedSet.has(tid));
      })
      .map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        tenantId: u.tenantId || u.allowedTenantIds?.[0] || '',
        role: u.role,
      }));
    res.json({ tenants, plans, users });
  });

  app.get('/api/v1/platform/announcements', requireAuth, (req: Request, res: Response) => {
    if (!isPlatformSuperAdmin(req)) {
      return res.status(403).json({ error: 'Platform super-admin access required.' });
    }
    res.json({ announcements: listPlatformAnnouncements() });
  });

  app.post('/api/v1/platform/announcements', requireAuth, (req: Request, res: Response) => {
    if (!isPlatformSuperAdmin(req)) {
      return res.status(403).json({ error: 'Platform super-admin access required.' });
    }
    const b = req.body || {};
    const title = String(b.title || '').trim().slice(0, 180);
    const message = String(b.message || '').trim().slice(0, 1000);
    if (!title || !message) {
      return res.status(400).json({ error: 'Title and message are required.' });
    }
    const targetType: PlatformAnnouncementTargetType = PLATFORM_TARGET_TYPES.includes(b.targetType)
      ? b.targetType
      : 'all_tenants';
    const targetIds = Array.isArray(b.targetIds)
      ? b.targetIds.map((x: unknown) => String(x).trim()).filter(Boolean)
      : [];
    if (targetType !== 'all_tenants' && targetIds.length === 0) {
      return res.status(400).json({ error: 'Select at least one target tenant, user, or plan.' });
    }
    const auth = req.auth!;
    if (auth.hierarchyRole !== 'root_owner') {
      const allowedSet = new Set(auth.allowedTenantIds);
      if (targetType === 'all_tenants' || targetType === 'plans') {
        return res.status(403).json({
          error: 'Only the Root Owner can broadcast to all client workspaces or subscription plans.',
        });
      }
      if (targetType === 'tenants' && targetIds.some((tid: string) => !allowedSet.has(tid))) {
        return res.status(403).json({
          error: 'Forbidden: cannot send announcements to workspaces outside your assigned access.',
        });
      }
      if (targetType === 'users') {
        const store = storeGetter();
        const forbiddenUser = targetIds.some((uid: string) => {
          const u = (store.authUsers || []).find((acc) => acc.id === uid);
          if (!u) return true;
          return !(
            (u.tenantId && allowedSet.has(u.tenantId)) ||
            (u.allowedTenantIds || []).some((tid) => allowedSet.has(tid))
          );
        });
        if (forbiddenUser) {
          return res.status(403).json({
            error: 'Forbidden: cannot target users outside your assigned workspaces.',
          });
        }
      }
    }
    const category: NotificationCategory = VALID_CATEGORIES.includes(b.category) ? b.category : 'updates';
    const priority: NotificationPriority = VALID_PRIORITIES.includes(b.priority) ? b.priority : 'normal';
    const scheduledFor =
      typeof b.scheduledFor === 'string' && Number.isFinite(Date.parse(b.scheduledFor))
        ? new Date(Date.parse(b.scheduledFor)).toISOString()
        : undefined;

    const ann = createAnnouncementRecord({
      scope: 'platform',
      title,
      message,
      category,
      priority,
      targetType,
      targetIds,
      actionPage: typeof b.actionPage === 'string' && b.actionPage.trim() ? b.actionPage.trim() : undefined,
      actionUrl: typeof b.actionUrl === 'string' && b.actionUrl.trim() ? b.actionUrl.trim() : undefined,
      createdByUserId: req.auth!.id,
      createdByName: req.auth!.name,
      scheduledFor,
    });

    if (ann.status === 'scheduled') {
      saveAnnouncement(ann);
    } else {
      dispatchAnnouncement(storeGetter(), ann);
    }
    auditLogger(
      req.auth!.tenantId,
      req.auth!.name,
      `Sent platform announcement: ${ann.title}`,
      'platform_announcement',
      ann.id
    );
    res.status(201).json({ announcement: ann });
  });

  app.delete('/api/v1/platform/announcements/:id', requireAuth, (req: Request, res: Response) => {
    if (!isPlatformSuperAdmin(req)) {
      return res.status(403).json({ error: 'Platform super-admin access required.' });
    }
    const cancelled = cancelAnnouncement(String(req.params.id), 'platform');
    if (!cancelled) return res.status(404).json({ error: 'Scheduled announcement not found.' });
    res.json({ ok: true, announcement: cancelled });
  });
}
