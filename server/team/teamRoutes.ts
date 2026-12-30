import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import type { AuthService } from '../auth.ts';
import { publishEvent } from '../eventRegistry.ts';
import { publishRealtimeEvent } from '../realtime.ts';
import type {
  AppStoreData,
  Task,
  TaskPriority,
  TaskStatus,
  TeamMemberPerformance,
  TeamTaskNote,
} from '../../src/types.ts';
import { listAppointments } from '../calendar/calendarStore.ts';
import {
  addActivityLog,
  addTaskNote,
  addTeamNotification,
  isTaskOverdueNotified,
  listActivityLog,
  listNotificationsForUser,
  listTaskNotes,
  markAllNotificationsRead,
  markNotificationRead,
  markTaskOverdueNotified,
} from './teamStore.ts';

export interface TeamRoutesDeps {
  authService: AuthService;
  storeGetter: () => AppStoreData;
  storeSaver: () => void;
  auditLogger: (tenantId: string, actor: string, action: string, entityType: string, entityId: string) => void;
}

const VALID_PRIORITIES: TaskPriority[] = ['low', 'medium', 'high', 'urgent'];
const VALID_STATUSES: TaskStatus[] = ['open', 'in_progress', 'waiting', 'done', 'cancelled'];

function isTaskOpen(task: Task): boolean {
  return task.status !== 'done' && task.status !== 'cancelled';
}

function isSameDayIso(a: string, b: string): boolean {
  return a.slice(0, 10) === b.slice(0, 10);
}

export function runOverdueTaskSweep(deps: Pick<TeamRoutesDeps, 'storeGetter' | 'storeSaver'>): number {
  const store = deps.storeGetter();
  const now = Date.now();
  const todayIso = new Date(now).toISOString().slice(0, 10);
  let count = 0;

  for (const task of store.tasks) {
    if (!isTaskOpen(task)) continue;
    const dueMs = Date.parse(task.dueAt);
    if (!Number.isFinite(dueMs) || dueMs >= now) continue;
    if (isTaskOverdueNotified(task.id, task.dueAt)) continue;

    markTaskOverdueNotified(task.id, task.dueAt);
    count += 1;

    try {
      publishEvent(
        store,
        {
          eventName: 'task.overdue',
          tenantId: task.tenantId,
          idempotencyKey: `task_overdue:${task.id}:${todayIso}`,
          source: 'crm',
          origin: 'system',
          payload: {
            taskId: task.id,
            title: task.title,
            assignedUserId: task.assignedUserId,
            contactId: task.contactId,
            opportunityId: task.opportunityId,
            dueAt: task.dueAt,
            priority: task.priority || 'medium',
          },
        },
        { saveStore: deps.storeSaver }
      );
    } catch {
      // keep sweep resilient
    }

    if (task.assignedUserId) {
      addTeamNotification({
        id: `ntf_${crypto.randomBytes(6).toString('hex')}`,
        tenantId: task.tenantId,
        userId: task.assignedUserId,
        type: 'task_overdue',
        title: `Task Overdue: ${task.title}`,
        message: `Due on ${task.dueAt.slice(0, 10)}.`,
        entityType: 'task',
        entityId: task.id,
        createdAt: new Date().toISOString(),
      });
    }
    publishRealtimeEvent({ tenantId: task.tenantId, type: 'resync', payload: { resource: 'team' } });
  }
  return count;
}

export function registerTeamRoutes(app: Express, deps: TeamRoutesDeps): void {
  const { authService, storeGetter, storeSaver, auditLogger } = deps;
  const requireAuth = authService.requireAuth;
  const requireRead = authService.requirePermission('contacts:read');
  const requireWrite = authService.requirePermission('contacts:write');

  const safeEmit = (tenantId: string, eventName: string, payload: Record<string, unknown>, idempotencyKey: string) => {
    try {
      publishEvent(
        storeGetter(),
        {
          eventName,
          tenantId,
          idempotencyKey,
          source: 'crm',
          origin: 'employee',
          payload,
        },
        { saveStore: storeSaver }
      );
    } catch {
      // non-fatal
    }
  };

  // ==================== TASKS CRUD ====================
  app.get('/api/v1/tasks', requireAuth, requireRead, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const userId = req.auth!.id;
    const store = storeGetter();
    const view = String(req.query.view || 'all');
    const assignedUserId = typeof req.query.assignedUserId === 'string' ? req.query.assignedUserId : '';
    const search = String(req.query.search || '').trim().toLowerCase();
    const nowMs = Date.now();
    const todayStr = new Date(nowMs).toISOString().slice(0, 10);

    let tasks = store.tasks.filter((t) => t.tenantId === tenantId);

    if (view === 'my') tasks = tasks.filter((t) => t.assignedUserId === userId && isTaskOpen(t));
    else if (view === 'team') tasks = tasks.filter((t) => isTaskOpen(t));
    else if (view === 'today') tasks = tasks.filter((t) => isTaskOpen(t) && isSameDayIso(t.dueAt, todayStr));
    else if (view === 'upcoming') {
      tasks = tasks.filter((t) => isTaskOpen(t) && Date.parse(t.dueAt) > nowMs && !isSameDayIso(t.dueAt, todayStr));
    } else if (view === 'overdue') {
      tasks = tasks.filter((t) => isTaskOpen(t) && Date.parse(t.dueAt) < nowMs);
    } else if (view === 'completed') {
      tasks = tasks.filter((t) => t.status === 'done');
    }

    if (assignedUserId) tasks = tasks.filter((t) => t.assignedUserId === assignedUserId);
    if (search) {
      tasks = tasks.filter(
        (t) =>
          t.title.toLowerCase().includes(search) ||
          (t.description || '').toLowerCase().includes(search) ||
          (t.category || '').toLowerCase().includes(search)
      );
    }

    tasks = [...tasks].sort((a, b) => Date.parse(a.dueAt || '') - Date.parse(b.dueAt || ''));
    const notesByTask: Record<string, TeamTaskNote[]> = {};
    for (const t of tasks) {
      notesByTask[t.id] = listTaskNotes(tenantId, t.id);
    }

    const summary = {
      myOpen: store.tasks.filter((t) => t.tenantId === tenantId && t.assignedUserId === userId && isTaskOpen(t)).length,
      teamOpen: store.tasks.filter((t) => t.tenantId === tenantId && isTaskOpen(t)).length,
      today: store.tasks.filter((t) => t.tenantId === tenantId && isTaskOpen(t) && isSameDayIso(t.dueAt, todayStr)).length,
      overdue: store.tasks.filter((t) => t.tenantId === tenantId && isTaskOpen(t) && Date.parse(t.dueAt) < nowMs).length,
      completed: store.tasks.filter((t) => t.tenantId === tenantId && t.status === 'done').length,
    };

    res.json({ tasks, notesByTask, summary });
  });

  app.post('/api/v1/tasks', requireAuth, requireWrite, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const b = req.body || {};
    const title = String(b.title || '').trim().slice(0, 200);
    if (!title) return res.status(400).json({ error: 'Task title is required.' });
    const dueMs = b.dueAt ? Date.parse(String(b.dueAt)) : Date.now() + 86_400_000;
    const dueAt = Number.isFinite(dueMs) ? new Date(dueMs).toISOString() : new Date(Date.now() + 86_400_000).toISOString();
    const now = new Date().toISOString();
    const priority: TaskPriority = VALID_PRIORITIES.includes(b.priority) ? b.priority : 'medium';
    const assignedUserId = b.assignedUserId ? String(b.assignedUserId) : req.auth!.id;

    const task: Task = {
      id: `tsk_${crypto.randomBytes(6).toString('hex')}`,
      tenantId,
      title,
      description: b.description ? String(b.description).trim().slice(0, 2000) : undefined,
      priority,
      category: b.category ? String(b.category).trim().slice(0, 80) : undefined,
      status: 'open',
      dueAt,
      reminderAt: b.reminderAt ? String(b.reminderAt) : undefined,
      assignedUserId,
      createdByUserId: req.auth!.id,
      contactId: b.contactId ? String(b.contactId) : undefined,
      opportunityId: b.opportunityId ? String(b.opportunityId) : undefined,
      conversationId: b.conversationId ? String(b.conversationId) : undefined,
      appointmentId: b.appointmentId ? String(b.appointmentId) : undefined,
      attachmentFileIds: Array.isArray(b.attachmentFileIds)
        ? b.attachmentFileIds.map((x: unknown) => String(x)).filter(Boolean).slice(0, 20)
        : undefined,
      createdAt: now,
      updatedAt: now,
    };

    store.tasks.push(task);
    storeSaver();

    safeEmit(
      tenantId,
      'task.created',
      {
        taskId: task.id,
        title: task.title,
        assignedUserId: task.assignedUserId,
        contactId: task.contactId,
        opportunityId: task.opportunityId,
        priority: task.priority,
        dueAt: task.dueAt,
      },
      `task_created:${task.id}`
    );

    if (task.assignedUserId) {
      safeEmit(
        tenantId,
        'task.assigned',
        { taskId: task.id, title: task.title, assignedUserId: task.assignedUserId },
        `task_assigned:${task.id}:${task.assignedUserId}`
      );
      if (task.assignedUserId !== req.auth!.id) {
        addTeamNotification({
          id: `ntf_${crypto.randomBytes(6).toString('hex')}`,
          tenantId,
          userId: task.assignedUserId,
          type: 'task_assigned',
          title: `New Task Assigned`,
          message: task.title,
          entityType: 'task',
          entityId: task.id,
          createdAt: now,
        });
      }
    }

    addActivityLog({
      id: `act_${crypto.randomBytes(6).toString('hex')}`,
      tenantId,
      entityType: 'task',
      entityId: task.id,
      actorUserId: req.auth!.id,
      actorName: req.auth!.name || req.auth!.id,
      action: 'created',
      summary: `Created task "${task.title}" (${priority}).`,
      createdAt: now,
    });
    auditLogger(tenantId, req.auth!.id, 'task.created', 'task', task.id);
    publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'team' } });
    res.status(201).json({ task });
  });

  app.patch('/api/v1/tasks/:id', requireAuth, requireWrite, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const task = store.tasks.find((t) => t.tenantId === tenantId && t.id === String(req.params.id || ''));
    if (!task) return res.status(404).json({ error: 'Task not found.' });
    const b = req.body || {};
    const prevStatus = task.status;
    const prevAssignee = task.assignedUserId;
    const now = new Date().toISOString();

    if (typeof b.title === 'string' && b.title.trim()) task.title = b.title.trim().slice(0, 200);
    if (b.description !== undefined) task.description = b.description ? String(b.description).trim().slice(0, 2000) : undefined;
    if (b.category !== undefined) task.category = b.category ? String(b.category).trim().slice(0, 80) : undefined;
    if (VALID_PRIORITIES.includes(b.priority)) task.priority = b.priority;
    if (b.dueAt) {
      const dueMs = Date.parse(String(b.dueAt));
      if (Number.isFinite(dueMs)) task.dueAt = new Date(dueMs).toISOString();
    }
    if (b.assignedUserId !== undefined) task.assignedUserId = b.assignedUserId ? String(b.assignedUserId) : undefined;
    if (b.contactId !== undefined) task.contactId = b.contactId ? String(b.contactId) : undefined;
    if (b.opportunityId !== undefined) task.opportunityId = b.opportunityId ? String(b.opportunityId) : undefined;
    if (b.conversationId !== undefined) task.conversationId = b.conversationId ? String(b.conversationId) : undefined;
    if (b.appointmentId !== undefined) task.appointmentId = b.appointmentId ? String(b.appointmentId) : undefined;
    if (Array.isArray(b.attachmentFileIds)) {
      task.attachmentFileIds = b.attachmentFileIds.map((x: unknown) => String(x)).filter(Boolean).slice(0, 20);
    }
    if (VALID_STATUSES.includes(b.status)) {
      task.status = b.status;
      if (b.status === 'done' && !task.completedAt) task.completedAt = now;
      else if (b.status !== 'done') task.completedAt = undefined;
    }
    task.updatedAt = now;
    storeSaver();

    if (prevAssignee !== task.assignedUserId && task.assignedUserId) {
      safeEmit(
        tenantId,
        'task.assigned',
        { taskId: task.id, title: task.title, assignedUserId: task.assignedUserId },
        `task_assigned:${task.id}:${task.assignedUserId}:${now}`
      );
      if (task.assignedUserId !== req.auth!.id) {
        addTeamNotification({
          id: `ntf_${crypto.randomBytes(6).toString('hex')}`,
          tenantId,
          userId: task.assignedUserId,
          type: 'task_assigned',
          title: `Task Assigned to You`,
          message: task.title,
          entityType: 'task',
          entityId: task.id,
          createdAt: now,
        });
      }
    }

    if (prevStatus !== task.status) {
      safeEmit(
        tenantId,
        'task.status_changed',
        { taskId: task.id, title: task.title, fromStatus: prevStatus, toStatus: task.status },
        `task_status:${task.id}:${task.status}:${now}`
      );
      if (task.status === 'done') {
        safeEmit(
          tenantId,
          'task.completed',
          { taskId: task.id, title: task.title, contactId: task.contactId, assignedUserId: task.assignedUserId },
          `task_done:${task.id}:${now}`
        );
      }
    }

    publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'team' } });
    res.json({ task });
  });

  app.delete('/api/v1/tasks/:id', requireAuth, requireWrite, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const idx = store.tasks.findIndex((t) => t.tenantId === tenantId && t.id === String(req.params.id || ''));
    if (idx === -1) return res.status(404).json({ error: 'Task not found.' });
    store.tasks.splice(idx, 1);
    storeSaver();
    publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'team' } });
    res.json({ deleted: true });
  });

  // ==================== INTERNAL TASK NOTES & @MENTIONS (NEVER PUBLIC) ====================
  app.post('/api/v1/tasks/:id/notes', requireAuth, requireWrite, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const task = store.tasks.find((t) => t.tenantId === tenantId && t.id === String(req.params.id || ''));
    if (!task) return res.status(404).json({ error: 'Task not found.' });
    const body = String(req.body?.body || '').trim().slice(0, 2000);
    if (!body) return res.status(400).json({ error: 'Note text is required.' });

    const tenantUsers = store.users.filter((u) => u.tenantId === tenantId && u.status === 'active');
    const mentionedUserIds = new Set<string>();
    const lowerBody = body.toLowerCase();
    for (const u of tenantUsers) {
      const handle = `@${u.name.split(' ')[0].toLowerCase()}`;
      const fullHandle = `@${u.name.toLowerCase()}`;
      const emailHandle = `@${u.email.toLowerCase()}`;
      if (lowerBody.includes(fullHandle) || lowerBody.includes(handle) || lowerBody.includes(emailHandle)) {
        mentionedUserIds.add(u.id);
      }
    }
    if (Array.isArray(req.body?.mentionedUserIds)) {
      for (const id of req.body.mentionedUserIds) {
        if (tenantUsers.some((u) => u.id === String(id))) mentionedUserIds.add(String(id));
      }
    }

    const now = new Date().toISOString();
    const note: TeamTaskNote = {
      id: `tn_${crypto.randomBytes(6).toString('hex')}`,
      tenantId,
      taskId: task.id,
      authorUserId: req.auth!.id,
      authorName: req.auth!.name || 'Team Member',
      body,
      mentionedUserIds: Array.from(mentionedUserIds),
      internalOnly: true,
      createdAt: now,
    };
    addTaskNote(note);

    for (const uid of note.mentionedUserIds) {
      if (uid === req.auth!.id) continue;
      addTeamNotification({
        id: `ntf_${crypto.randomBytes(6).toString('hex')}`,
        tenantId,
        userId: uid,
        type: 'mention',
        title: `${note.authorName} mentioned you`,
        message: `On "${task.title}": ${body.slice(0, 120)}`,
        entityType: 'task',
        entityId: task.id,
        createdAt: now,
      });
    }

    publishRealtimeEvent({ tenantId, type: 'resync', payload: { resource: 'team' } });
    res.status(201).json({ note });
  });

  // ==================== TEAM NOTIFICATIONS & ACTIVITY ====================
  app.get('/api/v1/team/notifications', requireAuth, requireRead, (req: Request, res: Response) => {
    const notifications = listNotificationsForUser(req.auth!.tenantId, req.auth!.id);
    const unreadCount = notifications.filter((n) => !n.readAt).length;
    res.json({ notifications, unreadCount });
  });

  app.post('/api/v1/team/notifications/:id/read', requireAuth, requireRead, (req: Request, res: Response) => {
    markNotificationRead(req.auth!.tenantId, req.auth!.id, String(req.params.id || ''));
    res.json({ ok: true });
  });

  app.post('/api/v1/team/notifications/read-all', requireAuth, requireRead, (req: Request, res: Response) => {
    const marked = markAllNotificationsRead(req.auth!.tenantId, req.auth!.id);
    res.json({ ok: true, marked });
  });

  app.get('/api/v1/team/activity', requireAuth, requireRead, (req: Request, res: Response) => {
    const activity = listActivityLog(
      req.auth!.tenantId,
      typeof req.query.entityType === 'string' ? req.query.entityType : undefined,
      typeof req.query.entityId === 'string' ? req.query.entityId : undefined
    );
    res.json({ activity });
  });

  // ==================== TEAM PERFORMANCE METRICS ====================
  app.get('/api/v1/team/performance', requireAuth, requireRead, (req: Request, res: Response) => {
    const tenantId = req.auth!.tenantId;
    const store = storeGetter();
    const users = store.users.filter((u) => u.tenantId === tenantId);
    const tasks = store.tasks.filter((t) => t.tenantId === tenantId);
    const opps = store.opportunities.filter((o) => o.tenantId === tenantId);
    const appointments = listAppointments(tenantId);
    const nowMs = Date.now();

    const members: TeamMemberPerformance[] = users.map((u) => {
      const userTasks = tasks.filter((t) => t.assignedUserId === u.id);
      const userOpps = opps.filter((o) => o.assignedUserId === u.id);
      const wonOpps = userOpps.filter((o) => o.status === 'won');
      const userApts = appointments.filter((a) => a.assignedUserId === u.id);
      return {
        userId: u.id,
        name: u.name,
        email: u.email,
        role: u.role,
        active: u.status === 'active',
        assignedTasksCount: userTasks.length,
        completedTasksCount: userTasks.filter((t) => t.status === 'done').length,
        overdueTasksCount: userTasks.filter((t) => isTaskOpen(t) && Date.parse(t.dueAt) < nowMs).length,
        opportunitiesCount: userOpps.length,
        wonOpportunitiesCount: wonOpps.length,
        wonRevenue: Math.round(wonOpps.reduce((s, o) => s + Number(o.value || 0), 0) * 100) / 100,
        appointmentsCount: userApts.length,
        // Response time requires explicit first-agent-reply timestamps; return null instead of guessing.
        averageResponseMinutes: null,
      };
    });

    res.json({ members });
  });
}
