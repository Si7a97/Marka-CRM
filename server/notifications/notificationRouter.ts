import crypto from 'node:crypto';
import type {
  AppStoreData,
  NotificationAnnouncement,
  NotificationCategory,
  NotificationEntityType,
  NotificationPriority,
  NotificationSourceModule,
} from '../../src/types.ts';
import { listAppointments } from '../calendar/calendarStore.ts';
import { registerEventObserver, type PublishedEventObservation } from '../eventRegistry.ts';
import {
  createNotification,
  isSweepFlagSet,
  listDueScheduledAnnouncements,
  saveAnnouncement,
  setSweepFlag,
} from './notificationStore.ts';

interface RecipientUser {
  id: string;
  tenantId: string;
  email?: string;
  name?: string;
  role?: string;
}

function collectTenantUsers(store: AppStoreData, tenantId: string): RecipientUser[] {
  const byId = new Map<string, RecipientUser>();
  for (const u of store.users || []) {
    if (u.tenantId === tenantId && u.status === 'active') {
      byId.set(u.id, { id: u.id, tenantId, email: u.email, name: u.name, role: u.role });
    }
  }
  for (const a of store.authUsers || []) {
    if (a.status !== 'active') continue;
    const allowed = Array.isArray(a.allowedTenantIds) && a.allowedTenantIds.includes(tenantId);
    const sameTenant = a.tenantId === tenantId;
    if (!allowed && !sameTenant) continue;
    if (!byId.has(a.id)) {
      byId.set(a.id, { id: a.id, tenantId, email: a.email, name: a.name, role: a.role });
    }
  }
  return Array.from(byId.values());
}

export function resolveTenantAdmins(store: AppStoreData, tenantId: string): RecipientUser[] {
  const all = collectTenantUsers(store, tenantId);
  const admins = all.filter((u) => {
    const r = String(u.role || '').toLowerCase();
    return r === 'owner' || r === 'admin' || r === 'manager' || r === 'business_admin';
  });
  return admins.length > 0 ? admins : all;
}

export function resolveOwnerAnnouncementRecipients(
  store: AppStoreData,
  tenantId: string,
  targetType: string,
  targetIds: string[]
): RecipientUser[] {
  const active = collectTenantUsers(store, tenantId);
  const ids = new Set(targetIds.map((x) => String(x).trim()).filter(Boolean));
  if (targetType === 'all_users') return active;
  if (targetType === 'user' || targetType === 'users') {
    return active.filter((u) => ids.has(u.id));
  }
  if (targetType === 'role') {
    const roleSet = new Set(Array.from(ids).map((r) => r.toLowerCase()));
    return active.filter((u) => roleSet.has(String(u.role || '').toLowerCase()));
  }
  if (targetType === 'team') {
    const teamSet = new Set(Array.from(ids).map((t) => t.toLowerCase()));
    return active.filter((u) => {
      const teamUser = (store.users || []).find((tu) => tu.tenantId === tenantId && tu.id === u.id);
      const roleMatch = teamSet.has(String(u.role || '').toLowerCase());
      const titleMatch = Boolean(teamUser?.title && teamSet.has(teamUser.title.toLowerCase()));
      const deptMatch = Boolean(
        (teamUser as { department?: string } | undefined)?.department &&
          teamSet.has(String((teamUser as { department?: string }).department).toLowerCase())
      );
      return roleMatch || titleMatch || deptMatch;
    });
  }
  return [];
}

export function resolvePlatformAnnouncementRecipients(
  store: AppStoreData,
  targetType: string,
  targetIds: string[]
): Array<{ tenantId: string; userId: string; email?: string }> {
  const results: Array<{ tenantId: string; userId: string; email?: string }> = [];
  const seen = new Set<string>();
  const idSet = new Set(targetIds.map((x) => String(x).trim()).filter(Boolean));
  const planSet = new Set(Array.from(idSet).map((p) => p.toLowerCase()));

  const addUser = (tenantId: string, userId: string, email?: string) => {
    const key = `${tenantId}::${userId}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push({ tenantId, userId, email });
  };

  if (targetType === 'users') {
    for (const authUser of store.authUsers || []) {
      if (authUser.status !== 'active' || !idSet.has(authUser.id)) continue;
      const tid = authUser.tenantId || authUser.allowedTenantIds?.[0];
      if (tid) addUser(tid, authUser.id, authUser.email);
    }
    for (const tu of store.users || []) {
      if (tu.status === 'active' && idSet.has(tu.id)) {
        addUser(tu.tenantId, tu.id, tu.email);
      }
    }
    return results;
  }

  const targetTenants = (store.tenants || []).filter((t) => {
    if (targetType === 'all_tenants') return true;
    if (targetType === 'tenants') return idSet.has(t.id);
    if (targetType === 'plans') return planSet.has(String(t.plan || '').toLowerCase());
    return false;
  });

  for (const tenant of targetTenants) {
    const users = collectTenantUsers(store, tenant.id);
    for (const u of users) addUser(tenant.id, u.id, u.email);
  }
  return results;
}

export function dispatchAnnouncement(store: AppStoreData, ann: NotificationAnnouncement): number {
  let delivered = 0;
  if (ann.scope === 'tenant' && ann.tenantId) {
    const recipients = resolveOwnerAnnouncementRecipients(
      store,
      ann.tenantId,
      ann.targetType,
      ann.targetIds
    );
    for (const r of recipients) {
      const n = createNotification({
        tenantId: ann.tenantId,
        userId: r.id,
        eventType: 'announcement.owner',
        sourceModule: 'owner',
        category: ann.category,
        priority: ann.priority,
        important: ann.priority === 'high' || ann.priority === 'urgent',
        title: ann.title,
        message: ann.message,
        entityType: 'announcement',
        entityId: ann.id,
        actionPage: ann.actionPage,
        actionUrl: ann.actionUrl,
        actorName: ann.createdByName,
        isAnnouncement: true,
        announcementId: ann.id,
        announcementScope: 'tenant',
        dedupeKey: `ann:${ann.id}`,
        dedupeTtlMs: 365 * 24 * 60 * 60_000,
        recipientEmail: r.email,
        store,
      });
      if (n) delivered += 1;
    }
  } else if (ann.scope === 'platform') {
    const recipients = resolvePlatformAnnouncementRecipients(store, ann.targetType, ann.targetIds);
    for (const r of recipients) {
      const n = createNotification({
        tenantId: r.tenantId,
        userId: r.userId,
        eventType: 'announcement.platform',
        sourceModule: 'platform',
        category: ann.category,
        priority: ann.priority,
        important: ann.priority === 'high' || ann.priority === 'urgent' || ann.category === 'updates',
        title: ann.title,
        message: ann.message,
        entityType: 'announcement',
        entityId: ann.id,
        actionPage: ann.actionPage,
        actionUrl: ann.actionUrl,
        actorName: ann.createdByName,
        isAnnouncement: true,
        announcementId: ann.id,
        announcementScope: 'platform',
        dedupeKey: `ann:${ann.id}`,
        dedupeTtlMs: 365 * 24 * 60 * 60_000,
        recipientEmail: r.email,
        store,
      });
      if (n) delivered += 1;
    }
  }

  ann.status = 'sent';
  ann.sentAt = new Date().toISOString();
  ann.recipientCount = delivered;
  saveAnnouncement(ann);
  return delivered;
}

function pickString(payload: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = payload[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

function notifyUsers(
  store: AppStoreData,
  tenantId: string,
  recipients: RecipientUser[],
  opts: {
    eventType: string;
    sourceModule: NotificationSourceModule;
    category: NotificationCategory;
    priority?: NotificationPriority;
    important?: boolean;
    title: string;
    message: string;
    entityType?: NotificationEntityType;
    entityId?: string;
    actionPage?: string;
    actorName?: string;
    dedupeKey?: string;
    dedupeTtlMs?: number;
    excludeUserId?: string;
  }
): void {
  const seen = new Set<string>();
  for (const r of recipients) {
    if (!r.id || seen.has(r.id)) continue;
    if (opts.excludeUserId && r.id === opts.excludeUserId) continue;
    seen.add(r.id);
    createNotification({
      tenantId,
      userId: r.id,
      eventType: opts.eventType,
      sourceModule: opts.sourceModule,
      category: opts.category,
      priority: opts.priority,
      important: opts.important,
      title: opts.title,
      message: opts.message,
      entityType: opts.entityType,
      entityId: opts.entityId,
      actionPage: opts.actionPage,
      actorName: opts.actorName,
      dedupeKey: opts.dedupeKey,
      dedupeTtlMs: opts.dedupeTtlMs,
      recipientEmail: r.email,
      store,
    });
  }
}

function resolveUserOrAdmins(store: AppStoreData, tenantId: string, userId?: string): RecipientUser[] {
  if (userId) {
    const all = collectTenantUsers(store, tenantId);
    const hit = all.find((u) => u.id === userId);
    if (hit) return [hit];
  }
  return resolveTenantAdmins(store, tenantId);
}

function handleBusinessEvent(obs: PublishedEventObservation): void {
  const { store, tenantId, canonicalEventId, payload, actor } = obs;
  const ev = canonicalEventId.toLowerCase();
  const actorId = actor?.id || pickString(payload, 'actorUserId');
  const actorName = actor?.name || pickString(payload, 'actorName');

  // 1. CONVERSATIONS & MESSAGES
  if (ev === 'message.received' || ev === 'whatsapp.message.received' || ev === 'social.message.received') {
    const convId = pickString(payload, 'conversationId');
    const sender = pickString(payload, 'contactName', 'senderName', 'from') || 'Customer';
    const platform = pickString(payload, 'platform', 'channel') || 'WhatsApp';
    const preview = pickString(payload, 'messageText', 'text', 'content').slice(0, 140) || 'New incoming message';
    const assigned = pickString(payload, 'assignedUserId') ||
      store.conversations.find((c) => c.tenantId === tenantId && c.id === convId)?.assignedUserId;
    notifyUsers(store, tenantId, resolveUserOrAdmins(store, tenantId, assigned), {
      eventType: ev,
      sourceModule: 'conversations',
      category: 'business',
      priority: 'normal',
      title: `New ${platform} message from ${sender}`,
      message: preview,
      entityType: 'conversation',
      entityId: convId || undefined,
      actionPage: 'inbox',
      dedupeKey: `msg_in:${convId || sender}`,
      dedupeTtlMs: 60_000,
    });
    return;
  }

  if (ev === 'conversation.assigned' || ev === 'conversation.reassigned') {
    const convId = pickString(payload, 'conversationId');
    const assigneeId = pickString(payload, 'assignedUserId', 'newAssigneeId');
    const subject = pickString(payload, 'contactName', 'subject') || 'Conversation';
    if (assigneeId) {
      notifyUsers(store, tenantId, resolveUserOrAdmins(store, tenantId, assigneeId), {
        eventType: ev,
        sourceModule: 'conversations',
        category: 'business',
        priority: 'normal',
        title: ev === 'conversation.reassigned' ? 'Conversation Reassigned' : 'Conversation Assigned',
        message: subject,
        entityType: 'conversation',
        entityId: convId || undefined,
        actionPage: 'inbox',
        actorName,
        excludeUserId: actorId,
        dedupeKey: `conv_assign:${convId}:${assigneeId}`,
      });
    }
    return;
  }

  if (ev === 'conversation.ai_handover' || ev === 'ai.handover' || ev === 'ai.handoff_requested') {
    const convId = pickString(payload, 'conversationId');
    const contactName = pickString(payload, 'contactName', 'subject') || 'Customer';
    const reason = pickString(payload, 'reason', 'summary') || 'AI requested human handover.';
    const assigned = store.conversations.find((c) => c.tenantId === tenantId && c.id === convId)?.assignedUserId;
    notifyUsers(store, tenantId, assigned ? resolveUserOrAdmins(store, tenantId, assigned) : resolveTenantAdmins(store, tenantId), {
      eventType: ev,
      sourceModule: 'conversations',
      category: 'business',
      priority: 'high',
      important: true,
      title: `AI Handover: ${contactName}`,
      message: reason,
      entityType: 'conversation',
      entityId: convId || undefined,
      actionPage: 'inbox',
      dedupeKey: `ai_handover:${convId || contactName}`,
      dedupeTtlMs: 3 * 60_000,
    });
    return;
  }

  if (ev === 'message.failed' || ev === 'message.delivery_failed') {
    const convId = pickString(payload, 'conversationId');
    const err = pickString(payload, 'error', 'reason') || 'Message could not be delivered.';
    notifyUsers(store, tenantId, resolveTenantAdmins(store, tenantId), {
      eventType: ev,
      sourceModule: 'conversations',
      category: 'system',
      priority: 'high',
      important: true,
      title: 'Message Delivery Failed',
      message: err,
      entityType: 'conversation',
      entityId: convId || undefined,
      actionPage: 'inbox',
      dedupeKey: `msg_fail:${convId || err.slice(0, 30)}`,
      dedupeTtlMs: 10 * 60_000,
    });
    return;
  }

  // 2. CONTACTS
  if (ev === 'contact.assigned' || ev === 'contact.reassigned' || ev === 'contact.owner_changed') {
    const contactId = pickString(payload, 'contactId');
    const assigneeId = pickString(payload, 'assignedUserId', 'ownerUserId', 'newOwnerId');
    const contactName = pickString(payload, 'contactName', 'name') || 'Contact';
    if (assigneeId) {
      notifyUsers(store, tenantId, resolveUserOrAdmins(store, tenantId, assigneeId), {
        eventType: ev,
        sourceModule: 'contacts',
        category: 'business',
        priority: 'normal',
        title: ev === 'contact.owner_changed' ? 'Contact Ownership Changed' : 'Contact Assigned',
        message: contactName,
        entityType: 'contact',
        entityId: contactId || undefined,
        actionPage: 'contacts',
        actorName,
        excludeUserId: actorId,
        dedupeKey: `contact_assign:${contactId}:${assigneeId}`,
      });
    }
    return;
  }

  // 3. SALES (Opportunities, Quotes, Invoices, Payments)
  if (ev === 'opportunity.assigned' || ev === 'opportunity.stage_changed' || ev === 'opportunity.won' || ev === 'opportunity.lost') {
    const oppId = pickString(payload, 'opportunityId');
    const oppTitle = pickString(payload, 'title', 'opportunityTitle', 'name') || 'Opportunity';
    const assigneeId = pickString(payload, 'assignedUserId');
    const stage = pickString(payload, 'stage', 'newStage');
    const isWon = ev === 'opportunity.won';
    const isLost = ev === 'opportunity.lost';
    const recipients = assigneeId ? resolveUserOrAdmins(store, tenantId, assigneeId) : resolveTenantAdmins(store, tenantId);
    if (isWon || isLost) recipients.push(...resolveTenantAdmins(store, tenantId));
    notifyUsers(store, tenantId, recipients, {
      eventType: ev,
      sourceModule: 'sales',
      category: 'business',
      priority: isWon ? 'high' : 'normal',
      important: isWon || isLost,
      title: isWon
        ? `Deal Won: ${oppTitle}`
        : isLost
          ? `Deal Lost: ${oppTitle}`
          : ev === 'opportunity.assigned'
            ? `Opportunity Assigned: ${oppTitle}`
            : `Stage Updated: ${oppTitle}`,
      message: stage ? `Moved to ${stage}.` : oppTitle,
      entityType: 'opportunity',
      entityId: oppId || undefined,
      actionPage: 'opportunities',
      actorName,
      excludeUserId: ev === 'opportunity.assigned' ? actorId : undefined,
      dedupeKey: `opp:${ev}:${oppId}:${stage}`,
    });
    return;
  }

  if (ev === 'quote.accepted') {
    const title = pickString(payload, 'quoteNumber', 'title') || 'Quote';
    notifyUsers(store, tenantId, resolveTenantAdmins(store, tenantId), {
      eventType: ev,
      sourceModule: 'sales',
      category: 'business',
      priority: 'high',
      important: true,
      title: `Quote Accepted: ${title}`,
      message: pickString(payload, 'contactName') || 'Customer accepted the quote.',
      entityType: 'quote',
      entityId: pickString(payload, 'quoteId') || undefined,
      actionPage: 'opportunities',
      dedupeKey: `quote_acc:${pickString(payload, 'quoteId') || title}`,
      dedupeTtlMs: 24 * 60 * 60_000,
    });
    return;
  }

  if (ev === 'invoice.created' || ev === 'invoice.overdue') {
    const invId = pickString(payload, 'invoiceId');
    const num = pickString(payload, 'invoiceNumber', 'number') || invId || 'Invoice';
    const isOverdue = ev === 'invoice.overdue';
    notifyUsers(store, tenantId, resolveTenantAdmins(store, tenantId), {
      eventType: ev,
      sourceModule: 'sales',
      category: 'billing',
      priority: isOverdue ? 'high' : 'normal',
      important: isOverdue,
      title: isOverdue ? `Invoice Overdue: ${num}` : `Invoice Created: ${num}`,
      message: isOverdue
        ? `Due date passed (${pickString(payload, 'dueDate').slice(0, 10) || 'overdue'}).`
        : `Total: ${String(payload.total ?? payload.amount ?? '')}`.trim() || num,
      entityType: 'invoice',
      entityId: invId || undefined,
      actionPage: 'opportunities',
      dedupeKey: `inv:${ev}:${invId || num}`,
      dedupeTtlMs: 24 * 60 * 60_000,
    });
    return;
  }

  if (ev === 'payment.received' || ev === 'payment.failed') {
    const isFail = ev === 'payment.failed';
    const amount = payload.amount !== undefined ? String(payload.amount) : '';
    const currency = pickString(payload, 'currency');
    notifyUsers(store, tenantId, resolveTenantAdmins(store, tenantId), {
      eventType: ev,
      sourceModule: 'sales',
      category: 'billing',
      priority: isFail ? 'urgent' : 'high',
      important: true,
      title: isFail ? 'Payment Failed' : 'Payment Received',
      message: amount ? `${amount} ${currency}`.trim() : pickString(payload, 'reason', 'invoiceNumber') || ev,
      entityType: 'payment',
      entityId: pickString(payload, 'paymentId', 'invoiceId') || undefined,
      actionPage: 'opportunities',
      dedupeKey: `pay:${ev}:${pickString(payload, 'paymentId', 'invoiceId') || amount}`,
      dedupeTtlMs: 60 * 60_000,
    });
    return;
  }

  // 4. CALENDAR
  if (
    ev === 'appointment.created' ||
    ev === 'appointment.assigned' ||
    ev === 'appointment.reassigned' ||
    ev === 'appointment.rescheduled' ||
    ev === 'appointment.cancelled' ||
    ev === 'appointment.reminder'
  ) {
    const aptId = pickString(payload, 'appointmentId');
    const title = pickString(payload, 'title', 'summary', 'contactName') || 'Appointment';
    const assigneeId = pickString(payload, 'assignedUserId', 'staffUserId');
    const startAt = pickString(payload, 'startAt', 'startTime');
    const recipients = assigneeId
      ? resolveUserOrAdmins(store, tenantId, assigneeId)
      : resolveTenantAdmins(store, tenantId);
    const labelMap: Record<string, string> = {
      'appointment.created': 'New Appointment',
      'appointment.assigned': 'Appointment Assigned',
      'appointment.reassigned': 'Appointment Reassigned',
      'appointment.rescheduled': 'Appointment Rescheduled',
      'appointment.cancelled': 'Appointment Cancelled',
      'appointment.reminder': 'Upcoming Meeting Reminder',
    };
    notifyUsers(store, tenantId, recipients, {
      eventType: ev,
      sourceModule: 'calendar',
      category: 'business',
      priority: ev === 'appointment.cancelled' || ev === 'appointment.reminder' ? 'high' : 'normal',
      important: ev === 'appointment.cancelled' || ev === 'appointment.reminder',
      title: `${labelMap[ev] || 'Appointment'}: ${title}`,
      message: startAt ? new Date(startAt).toLocaleString() : title,
      entityType: 'appointment',
      entityId: aptId || undefined,
      actionPage: 'calendar',
      actorName,
      excludeUserId: ev === 'appointment.assigned' ? actorId : undefined,
      dedupeKey: `apt:${ev}:${aptId}:${startAt}`,
      dedupeTtlMs: 30 * 60_000,
    });
    return;
  }

  // 5. TEAM & TASKS
  if (ev === 'task.assigned' || ev === 'task.reassigned' || ev === 'task.completed' || ev === 'task.overdue' || ev === 'task.due_soon') {
    const taskId = pickString(payload, 'taskId');
    const title = pickString(payload, 'title') || 'Task';
    const assigneeId = pickString(payload, 'assignedUserId');
    const recipients =
      ev === 'task.completed'
        ? resolveTenantAdmins(store, tenantId)
        : resolveUserOrAdmins(store, tenantId, assigneeId);
    notifyUsers(store, tenantId, recipients, {
      eventType: ev,
      sourceModule: 'team',
      category: 'team',
      priority: ev === 'task.overdue' ? 'high' : 'normal',
      important: ev === 'task.overdue',
      title:
        ev === 'task.overdue'
          ? `Task Overdue: ${title}`
          : ev === 'task.due_soon'
            ? `Task Due Soon: ${title}`
            : ev === 'task.completed'
              ? `Task Completed: ${title}`
              : `Task Assigned: ${title}`,
      message: pickString(payload, 'dueAt') ? `Due: ${pickString(payload, 'dueAt').slice(0, 10)}` : title,
      entityType: 'task',
      entityId: taskId || undefined,
      actionPage: 'team',
      actorName,
      excludeUserId: ev === 'task.assigned' || ev === 'task.reassigned' ? actorId : undefined,
      dedupeKey: `task:${ev}:${taskId}:${assigneeId}`,
      dedupeTtlMs: ev === 'task.overdue' || ev === 'task.due_soon' ? 12 * 60 * 60_000 : 2 * 60_000,
    });
    return;
  }

  // 6. SOCIAL MEDIA
  if (
    ev === 'social.post.published' ||
    ev === 'social.post.failed' ||
    ev === 'social.account.disconnected' ||
    ev === 'social.token.expired' ||
    ev === 'social.publish.error'
  ) {
    const isErr = ev !== 'social.post.published';
    notifyUsers(store, tenantId, resolveTenantAdmins(store, tenantId), {
      eventType: ev,
      sourceModule: 'social',
      category: isErr ? 'system' : 'business',
      priority: ev === 'social.token.expired' || ev === 'social.account.disconnected' ? 'urgent' : isErr ? 'high' : 'normal',
      important: isErr,
      title:
        ev === 'social.post.published'
          ? 'Social Post Published'
          : ev === 'social.post.failed' || ev === 'social.publish.error'
            ? 'Social Publishing Failed'
            : ev === 'social.token.expired'
              ? 'Social Account Token Expired'
              : 'Social Account Disconnected',
      message: pickString(payload, 'error', 'message', 'accountName', 'caption') || ev,
      entityType: ev.includes('account') || ev.includes('token') ? 'social_account' : 'social_post',
      entityId: pickString(payload, 'postId', 'accountId') || undefined,
      actionPage: 'social',
      dedupeKey: `social:${ev}:${pickString(payload, 'postId', 'accountId')}`,
      dedupeTtlMs: 30 * 60_000,
    });
    return;
  }

  // 7. AUTOMATION
  if (ev === 'workflow.failed' || ev === 'workflow.paused' || ev === 'workflow.attention_required') {
    const wfId = pickString(payload, 'workflowId');
    const wfName = pickString(payload, 'workflowName', 'name') || 'Workflow';
    notifyUsers(store, tenantId, resolveTenantAdmins(store, tenantId), {
      eventType: ev,
      sourceModule: 'automation',
      category: 'system',
      priority: ev === 'workflow.failed' ? 'high' : 'normal',
      important: ev === 'workflow.failed',
      title: ev === 'workflow.failed' ? `Workflow Failed: ${wfName}` : `Workflow Needs Attention: ${wfName}`,
      message: pickString(payload, 'error', 'reason') || wfName,
      entityType: 'workflow',
      entityId: wfId || undefined,
      actionPage: 'automation',
      dedupeKey: `wf:${ev}:${wfId}`,
      dedupeTtlMs: 30 * 60_000,
    });
    return;
  }

  // 8. SUBSCRIPTIONS & BILLING
  if (ev.startsWith('subscription.')) {
    notifyUsers(store, tenantId, resolveTenantAdmins(store, tenantId), {
      eventType: ev,
      sourceModule: 'billing',
      category: 'billing',
      priority: ev === 'subscription.payment_failed' || ev === 'subscription.expired' ? 'urgent' : 'high',
      important: true,
      title: pickString(payload, 'title') || 'Subscription Update',
      message: pickString(payload, 'message') || ev,
      entityType: 'subscription',
      entityId: tenantId,
      actionPage: 'settings',
      dedupeKey: `sub:${ev}:${pickString(payload, 'dedupeSuffix') || tenantId}`,
      dedupeTtlMs: 24 * 60 * 60_000,
    });
  }
}

let observerUnsub: (() => void) | null = null;

export function initNotificationRouter(): void {
  if (observerUnsub) return;
  observerUnsub = registerEventObserver(handleBusinessEvent);
}

/**
 * Periodic sweep for scheduled announcements, upcoming meetings, tasks due soon,
 * paused workflows needing attention, and real subscription/renewal alerts.
 */
export function runNotificationSweeps(store: AppStoreData): {
  announcementsSent: number;
  meetingReminders: number;
  taskReminders: number;
  billingAlerts: number;
} {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const today = nowIso.slice(0, 10);

  let announcementsSent = 0;
  for (const ann of listDueScheduledAnnouncements(nowIso)) {
    try {
      dispatchAnnouncement(store, ann);
      announcementsSent += 1;
    } catch (err) {
      console.warn('[NotificationSweep] Announcement dispatch error:', err);
    }
  }

  // Upcoming appointments (next 60 minutes)
  let meetingReminders = 0;
  for (const tenant of store.tenants || []) {
    const apts = listAppointments(tenant.id);
    for (const apt of apts) {
      if (apt.status === 'cancelled' || apt.status === 'completed' || apt.status === 'no_show') continue;
      const startMs = Date.parse(apt.startTime);
      if (!Number.isFinite(startMs)) continue;
      const delta = startMs - now;
      if (delta <= 0 || delta > 60 * 60_000) continue;
      if (isSweepFlagSet('upcomingAppointments', apt.id, apt.startTime)) continue;
      setSweepFlag('upcomingAppointments', apt.id, apt.startTime);
      const mins = Math.max(1, Math.round(delta / 60_000));
      notifyUsers(store, tenant.id, resolveUserOrAdmins(store, tenant.id, apt.assignedUserId), {
        eventType: 'appointment.reminder',
        sourceModule: 'calendar',
        category: 'business',
        priority: 'high',
        important: true,
        title: `Meeting in ${mins} min: ${apt.title}`,
        message: `Starts at ${new Date(apt.startTime).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`,
        entityType: 'appointment',
        entityId: apt.id,
        actionPage: 'calendar',
        dedupeKey: `apt_rem:${apt.id}:${apt.startTime}`,
        dedupeTtlMs: 6 * 60 * 60_000,
      });
      meetingReminders += 1;
    }
  }

  // Tasks due within 24 hours
  let taskReminders = 0;
  for (const task of store.tasks || []) {
    if (task.status === 'done' || task.status === 'cancelled') continue;
    const dueMs = Date.parse(task.dueAt);
    if (!Number.isFinite(dueMs)) continue;
    const delta = dueMs - now;
    if (delta <= 0 || delta > 24 * 60 * 60_000) continue;
    if (isSweepFlagSet('dueSoonTasks', task.id, task.dueAt)) continue;
    setSweepFlag('dueSoonTasks', task.id, task.dueAt);
    notifyUsers(store, task.tenantId, resolveUserOrAdmins(store, task.tenantId, task.assignedUserId), {
      eventType: 'task.due_soon',
      sourceModule: 'team',
      category: 'team',
      priority: 'normal',
      title: `Task Due Soon: ${task.title}`,
      message: `Due on ${task.dueAt.slice(0, 10)}.`,
      entityType: 'task',
      entityId: task.id,
      actionPage: 'team',
      dedupeKey: `task_soon:${task.id}:${task.dueAt}`,
      dedupeTtlMs: 24 * 60 * 60_000,
    });
    taskReminders += 1;
  }

  // Real subscription & workspace status checks (from actual store.tenants data only)
  let billingAlerts = 0;
  for (const tenant of store.tenants || []) {
    if (tenant.status === 'suspended') {
      const flagKey = `suspended:${tenant.id}`;
      if (!isSweepFlagSet('billing', flagKey, today)) {
        setSweepFlag('billing', flagKey, today);
        notifyUsers(store, tenant.id, resolveTenantAdmins(store, tenant.id), {
          eventType: 'subscription.suspended',
          sourceModule: 'billing',
          category: 'billing',
          priority: 'urgent',
          important: true,
          title: `Workspace Subscription Attention (${tenant.plan})`,
          message: `Tenant "${tenant.name}" is currently suspended. Contact platform administration to restore full access.`,
          entityType: 'subscription',
          entityId: tenant.id,
          actionPage: 'settings',
          dedupeKey: `sub_susp:${tenant.id}:${today}`,
          dedupeTtlMs: 24 * 60 * 60_000,
        });
        billingAlerts += 1;
      }
    }
  }

  return { announcementsSent, meetingReminders, taskReminders, billingAlerts };
}

export function createAnnouncementRecord(
  input: Omit<NotificationAnnouncement, 'id' | 'status' | 'recipientCount' | 'createdAt' | 'sentAt'>
): NotificationAnnouncement {
  const isScheduled =
    typeof input.scheduledFor === 'string' &&
    Number.isFinite(Date.parse(input.scheduledFor)) &&
    Date.parse(input.scheduledFor) > Date.now() + 10_000;
  return {
    ...input,
    id: `ann_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
    status: isScheduled ? 'scheduled' : 'sent',
    recipientCount: 0,
    createdAt: new Date().toISOString(),
  };
}
