import type { Express, Request, Response } from 'express';
import crypto from 'node:crypto';
import type {
  AppStoreData,
  AuthPermission,
  Contact,
  TaskPriority,
  Workflow,
} from '../../src/types.ts';
import type { AuthService } from '../auth.ts';
import { hasPermission } from '../auth.ts';
import { listAppointments } from '../calendar/calendarStore.ts';
import { listSalesInvoices, listSalesProducts, listSalesQuotes } from '../sales/salesStore.ts';
import { getFile as getStorageFile } from '../storage/storageStore.ts';
import { readStorageFileBuffer } from '../storage/driveSyncWorker.ts';
import {
  getDurableExecution,
  getWorkflowGraph,
  saveDurableExecution,
  saveWorkflowGraphDraft,
} from '../workflows/workflowStore.ts';
import {
  buildImportErrorCsv,
  getTargetFieldsForEntity,
  parseImportBuffer,
  startBackgroundImportJob,
  suggestColumnMappings,
  validateImportRows,
} from './importEngine.ts';
import {
  checkAndClaimBulkIdempotency,
  clearRecentItems,
  clearRecentSearches,
  createImportJob,
  createSavedView,
  deleteSavedView,
  dismissHelpTip,
  findImportJobByIdempotencyKey,
  getImportJob,
  listDismissedTips,
  listImportJobs,
  listRecentItems,
  listRecentSearches,
  listSavedViews,
  recordRecentItem,
  recordRecentSearch,
  removeRecentItem,
  reorderSavedViews,
  requestImportJobCancel,
  resetHelpTips,
  updateSavedView,
  type ImportDuplicateStrategy,
  type ImportEntityType,
  type RecentItemEntityType,
  type SavedViewEntity,
} from './productivityStore.ts';
import {
  AUTOMATION_TEMPLATES,
  buildAutomationSuggestions,
  buildRetryExecutionPayload,
  explainWorkflowGraph,
} from './automationExtras.ts';

export interface ProductivityRoutesDeps {
  authService: AuthService;
  storeGetter: () => AppStoreData;
  storeSaver: () => void;
  auditLogger: (tenantId: string, actor: string, action: string, entityType: string, entityId: string) => void;
}

const VALID_VIEW_ENTITIES: SavedViewEntity[] = ['contacts', 'tasks', 'opportunities'];
const VALID_IMPORT_ENTITIES: ImportEntityType[] = ['contacts', 'opportunities', 'tasks'];
const VALID_RECENT_TYPES: RecentItemEntityType[] = [
  'contact',
  'conversation',
  'opportunity',
  'task',
  'appointment',
  'invoice',
  'quote',
  'page',
];

function isAdminUser(req: Request): boolean {
  const auth = req.auth;
  if (!auth) return false;
  if (auth.platformScope === 'platform') return true;
  if (auth.hierarchyRole === 'business_admin') return true;
  const r = String(auth.role || '').toLowerCase();
  return r === 'owner' || r === 'admin';
}

function includesFold(value: unknown, needle: string): boolean {
  if (!value) return false;
  return String(value).toLowerCase().includes(needle);
}

// Keep parsed upload buffer temporarily in memory for validate -> start handoff (TTL 15 min)
const importFileCache = new Map<string, { buffer: Buffer; fileName: string; tenantId: string; expiresAt: number }>();

function pruneImportCache(): void {
  const now = Date.now();
  for (const [k, v] of importFileCache.entries()) {
    if (v.expiresAt < now) importFileCache.delete(k);
  }
}

export function registerProductivityRoutes(app: Express, deps: ProductivityRoutesDeps): void {
  const { authService, storeGetter, storeSaver, auditLogger } = deps;
  const requireAuth = authService.requireAuth;
  const requirePermission =
    (perm: AuthPermission) => (req: Request, res: Response, next: () => void) => {
      if (!req.auth) return res.status(401).json({ error: 'Authentication required.' });
      if (!isAdminUser(req) && !hasPermission(req.auth, perm)) {
        return res.status(403).json({ error: `Missing permission: ${perm}` });
      }
      next();
    };

  // ==================== 1. UNIVERSAL GLOBAL SEARCH ====================
  app.get('/api/v1/search', requireAuth, (req: Request, res: Response) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const rawQ = String(req.query.q || '').trim();
    const q = rawQ.toLowerCase();
    const limitPerGroup = Math.min(20, Math.max(1, Number(req.query.limit || 6)));
    const page = Math.max(1, Number(req.query.page || 1));
    const offset = (page - 1) * limitPerGroup;
    const requestedTypes = typeof req.query.types === 'string' && req.query.types.trim()
      ? new Set(req.query.types.split(',').map((s) => s.trim().toLowerCase()))
      : null;

    if (!q) {
      return res.json({
        query: rawQ,
        groups: [],
        total: 0,
        recentSearches: listRecentSearches(tenantId, auth.id),
        recentItems: listRecentItems(tenantId, auth.id).slice(0, 8),
      });
    }

    if (rawQ.length >= 2) {
      recordRecentSearch(tenantId, auth.id, rawQ);
    }

    const store = storeGetter();
    const groups: Array<{
      type: string;
      labelEn: string;
      labelAr: string;
      total: number;
      items: Array<{
        id: string;
        type: string;
        title: string;
        subtitle?: string;
        status?: string;
        actionPage: string;
        meta?: string;
      }>;
    }> = [];

    const want = (t: string) => !requestedTypes || requestedTypes.has(t);

    // Contacts
    if (want('contacts') && hasPermission(auth, 'contacts:read')) {
      const matched = store.contacts.filter(
        (c) =>
          c.tenantId === tenantId &&
          (includesFold(c.name, q) ||
            includesFold(c.whatsappName, q) ||
            includesFold(c.phone, q) ||
            includesFold(c.email, q) ||
            includesFold(c.company, q) ||
            includesFold(c.id, q) ||
            (c.tags || []).some((tg) => includesFold(tg, q)))
      );
      if (matched.length > 0) {
        groups.push({
          type: 'contact',
          labelEn: 'Contacts',
          labelAr: 'جهات الاتصال',
          total: matched.length,
          items: matched.slice(offset, offset + limitPerGroup).map((c) => ({
            id: c.id,
            type: 'contact',
            title: c.name,
            subtitle: [c.phone, c.email, c.company].filter(Boolean).join(' · '),
            status: c.leadStatus || 'new',
            actionPage: 'contacts',
          })),
        });
      }
    }

    // Conversations
    const canPriv = hasPermission(auth, 'conversations:private_read');
    const canGrp = hasPermission(auth, 'conversations:group_read');
    if (want('conversations') && (canPriv || canGrp)) {
      const matched = store.conversations.filter((cv) => {
        if (cv.tenantId !== tenantId) return false;
        if (cv.type === 'private' && !canPriv) return false;
        if (cv.type === 'group' && !canGrp) return false;
        const linkedContact = cv.contactId
          ? store.contacts.find((c) => c.id === cv.contactId && c.tenantId === tenantId)
          : undefined;
        return (
          includesFold(cv.subject, q) ||
          includesFold(linkedContact?.name, q) ||
          includesFold(linkedContact?.phone, q) ||
          includesFold(cv.lastMessagePreview, q) ||
          includesFold(cv.id, q)
        );
      });
      if (matched.length > 0) {
        groups.push({
          type: 'conversation',
          labelEn: 'Conversations',
          labelAr: 'المحادثات',
          total: matched.length,
          items: matched.slice(offset, offset + limitPerGroup).map((cv) => {
            const linkedContact = cv.contactId
              ? store.contacts.find((c) => c.id === cv.contactId && c.tenantId === tenantId)
              : undefined;
            return {
              id: cv.id,
              type: 'conversation',
              title: cv.subject || linkedContact?.name || linkedContact?.phone || cv.id,
              subtitle: cv.lastMessagePreview || linkedContact?.phone,
              status: cv.status,
              actionPage: 'inbox',
            };
          }),
        });
      }
    }

    // Opportunities
    if (want('opportunities') && (isAdminUser(req) || hasPermission(auth, 'opportunities:read'))) {
      const matched = store.opportunities.filter(
        (o) =>
          o.tenantId === tenantId &&
          (includesFold(o.title, q) || includesFold(o.id, q) || includesFold(o.status, q) || includesFold(String(o.value), q))
      );
      if (matched.length > 0) {
        groups.push({
          type: 'opportunity',
          labelEn: 'Opportunities',
          labelAr: 'الفرص البيعية',
          total: matched.length,
          items: matched.slice(offset, offset + limitPerGroup).map((o) => ({
            id: o.id,
            type: 'opportunity',
            title: o.title,
            subtitle: `Value: ${o.value}`,
            status: o.status,
            actionPage: 'opportunities',
          })),
        });
      }
    }

    // Tasks
    if (want('tasks')) {
      const matched = store.tasks.filter(
        (t) =>
          t.tenantId === tenantId &&
          (includesFold(t.title, q) || includesFold(t.description, q) || includesFold(t.id, q) || includesFold(t.status, q))
      );
      if (matched.length > 0) {
        groups.push({
          type: 'task',
          labelEn: 'Tasks',
          labelAr: 'المهام',
          total: matched.length,
          items: matched.slice(offset, offset + limitPerGroup).map((t) => ({
            id: t.id,
            type: 'task',
            title: t.title,
            subtitle: t.dueAt ? `Due: ${t.dueAt.slice(0, 10)}` : t.description,
            status: t.status,
            actionPage: 'team',
            meta: t.priority,
          })),
        });
      }
    }

    // Appointments
    if (want('appointments')) {
      const matched = listAppointments(tenantId).filter(
        (a) =>
          includesFold(a.title, q) ||
          includesFold(a.attendeeName, q) ||
          includesFold(a.attendeeEmail, q) ||
          includesFold(a.attendeePhone, q) ||
          includesFold(a.id, q)
      );
      if (matched.length > 0) {
        groups.push({
          type: 'appointment',
          labelEn: 'Appointments',
          labelAr: 'المواعيد',
          total: matched.length,
          items: matched.slice(offset, offset + limitPerGroup).map((a) => ({
            id: a.id,
            type: 'appointment',
            title: a.title,
            subtitle: `${a.attendeeName} · ${a.startTime.slice(0, 16).replace('T', ' ')}`,
            status: a.status,
            actionPage: 'calendar',
          })),
        });
      }
    }

    // Sales Products, Quotes & Invoices
    if (want('products') && (isAdminUser(req) || hasPermission(auth, 'opportunities:read'))) {
      const matched = listSalesProducts(tenantId, { search: rawQ });
      if (matched.length > 0) {
        groups.push({
          type: 'product',
          labelEn: 'Products',
          labelAr: 'المنتجات والخدمات',
          total: matched.length,
          items: matched.slice(offset, offset + limitPerGroup).map((p) => ({
            id: p.id,
            type: 'product',
            title: p.name,
            subtitle: `${p.sku ? p.sku + ' · ' : ''}${p.price}`,
            status: p.active ? 'active' : 'archived',
            actionPage: 'opportunities',
          })),
        });
      }
    }

    if (want('quotes') && (isAdminUser(req) || hasPermission(auth, 'opportunities:read'))) {
      const matched = listSalesQuotes(tenantId).filter(
        (qt) =>
          includesFold(qt.quoteNumber, q) ||
          includesFold(qt.title, q) ||
          includesFold(qt.id, q) ||
          includesFold(qt.status, q)
      );
      if (matched.length > 0) {
        groups.push({
          type: 'quote',
          labelEn: 'Quotes',
          labelAr: 'عروض الأسعار',
          total: matched.length,
          items: matched.slice(offset, offset + limitPerGroup).map((qt) => ({
            id: qt.id,
            type: 'quote',
            title: `${qt.quoteNumber} · ${qt.title || 'Quote'}`,
            subtitle: `Total: ${qt.total}`,
            status: qt.status,
            actionPage: 'opportunities',
          })),
        });
      }
    }

    if (want('invoices') && (isAdminUser(req) || hasPermission(auth, 'opportunities:read'))) {
      const matched = listSalesInvoices(tenantId).filter(
        (inv) =>
          includesFold(inv.invoiceNumber, q) ||
          includesFold(inv.title, q) ||
          includesFold(inv.id, q) ||
          includesFold(inv.status, q)
      );
      if (matched.length > 0) {
        groups.push({
          type: 'invoice',
          labelEn: 'Invoices',
          labelAr: 'الفواتير',
          total: matched.length,
          items: matched.slice(offset, offset + limitPerGroup).map((inv) => ({
            id: inv.id,
            type: 'invoice',
            title: `${inv.invoiceNumber} · ${inv.title || 'Invoice'}`,
            subtitle: `Total: ${inv.total}`,
            status: inv.status,
            actionPage: 'opportunities',
          })),
        });
      }
    }

    const total = groups.reduce((acc, g) => acc + g.total, 0);
    res.json({
      query: rawQ,
      page,
      limit: limitPerGroup,
      total,
      groups,
      recentSearches: listRecentSearches(tenantId, auth.id),
    });
  });

  app.delete('/api/v1/search/recent', requireAuth, (req: Request, res: Response) => {
    clearRecentSearches(req.auth!.tenantId, req.auth!.id);
    res.json({ ok: true });
  });

  app.get('/api/v1/search/suggestions', requireAuth, (req: Request, res: Response) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const store = storeGetter();
    const suggestions: string[] = [];
    for (const tag of store.tags.filter((t) => t.tenantId === tenantId).slice(0, 4)) {
      suggestions.push(tag.name);
    }
    const sampleContact = store.contacts.find((c) => c.tenantId === tenantId);
    if (sampleContact?.name) suggestions.push(sampleContact.name);
    const sampleTask = store.tasks.find((t) => t.tenantId === tenantId && t.status !== 'done');
    if (sampleTask?.title) suggestions.push(sampleTask.title.split(' ').slice(0, 3).join(' '));
    res.json({
      suggestions: Array.from(new Set(suggestions)).slice(0, 6),
      recentSearches: listRecentSearches(tenantId, auth.id),
    });
  });

  // ==================== 2. SAVED VIEWS ====================
  app.get('/api/v1/views/:entity', requireAuth, (req: Request, res: Response) => {
    const entity = String(req.params.entity) as SavedViewEntity;
    if (!VALID_VIEW_ENTITIES.includes(entity)) return res.status(400).json({ error: 'Invalid view entity.' });
    res.json({ views: listSavedViews(req.auth!.tenantId, req.auth!.id, entity) });
  });

  app.post('/api/v1/views/:entity', requireAuth, (req: Request, res: Response) => {
    const entity = String(req.params.entity) as SavedViewEntity;
    if (!VALID_VIEW_ENTITIES.includes(entity)) return res.status(400).json({ error: 'Invalid view entity.' });
    const b = req.body || {};
    const name = String(b.name || '').trim();
    if (!name) return res.status(400).json({ error: 'View name is required.' });
    const wantsShared = Boolean(b.shared) && (isAdminUser(req) || hasPermission(req.auth!, 'contacts:write'));
    const view = createSavedView({
      tenantId: req.auth!.tenantId,
      userId: req.auth!.id,
      userName: req.auth!.name,
      entity,
      name,
      shared: wantsShared,
      isDefault: Boolean(b.isDefault),
      filters: b.filters && typeof b.filters === 'object' ? b.filters : {},
    });
    res.status(201).json({ view });
  });

  app.patch('/api/v1/views/:entity/:id', requireAuth, (req: Request, res: Response) => {
    const entity = String(req.params.entity) as SavedViewEntity;
    if (!VALID_VIEW_ENTITIES.includes(entity)) return res.status(400).json({ error: 'Invalid view entity.' });
    const updated = updateSavedView(
      req.auth!.tenantId,
      req.auth!.id,
      isAdminUser(req),
      entity,
      String(req.params.id),
      req.body || {}
    );
    if (updated === 'forbidden') return res.status(403).json({ error: 'Cannot modify another user’s saved view.' });
    if (!updated) return res.status(404).json({ error: 'Saved view not found.' });
    res.json({ view: updated });
  });

  app.delete('/api/v1/views/:entity/:id', requireAuth, (req: Request, res: Response) => {
    const entity = String(req.params.entity) as SavedViewEntity;
    if (!VALID_VIEW_ENTITIES.includes(entity)) return res.status(400).json({ error: 'Invalid view entity.' });
    const ok = deleteSavedView(req.auth!.tenantId, req.auth!.id, isAdminUser(req), entity, String(req.params.id));
    if (ok === 'forbidden') return res.status(403).json({ error: 'Cannot delete another user’s saved view.' });
    if (!ok) return res.status(404).json({ error: 'Saved view not found.' });
    res.json({ deleted: true });
  });

  app.post('/api/v1/views/:entity/reorder', requireAuth, (req: Request, res: Response) => {
    const entity = String(req.params.entity) as SavedViewEntity;
    if (!VALID_VIEW_ENTITIES.includes(entity)) return res.status(400).json({ error: 'Invalid view entity.' });
    const orderedIds = Array.isArray(req.body?.orderedIds) ? req.body.orderedIds.map(String) : [];
    const views = reorderSavedViews(req.auth!.tenantId, req.auth!.id, entity, orderedIds);
    res.json({ views });
  });

  // ==================== 3. SAFE BULK ACTIONS ====================
  app.post('/api/v1/bulk/contacts', requireAuth, requirePermission('contacts:write'), (req: Request, res: Response) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const { ids, action, payload, idempotencyKey } = (req.body || {}) as {
      ids?: string[];
      action?: string;
      payload?: Record<string, unknown>;
      idempotencyKey?: string;
    };
    if (!Array.isArray(ids) || ids.length === 0) return res.status(400).json({ error: 'No contacts selected.' });
    if (ids.length > 500) return res.status(400).json({ error: 'Maximum 500 records per bulk batch.' });
    if (!checkAndClaimBulkIdempotency(tenantId, idempotencyKey)) {
      return res.status(409).json({ error: 'Duplicate bulk operation detected and skipped.' });
    }
    if (action === 'delete' && !isAdminUser(req)) {
      return res.status(403).json({ error: 'Only admins can bulk-delete contacts.' });
    }

    const store = storeGetter();
    let succeeded = 0;
    const errors: Array<{ id: string; reason: string }> = [];
    const uniqueIds = Array.from(new Set(ids.map(String)));

    for (const id of uniqueIds) {
      const idx = store.contacts.findIndex((c) => c.id === id && c.tenantId === tenantId);
      if (idx === -1) {
        errors.push({ id, reason: 'Contact not found in current workspace.' });
        continue;
      }
      const contact = store.contacts[idx];
      try {
        if (action === 'assign') {
          const targetUserId = payload?.assignedUserId ? String(payload.assignedUserId) : undefined;
          if (targetUserId && !store.users.some((u) => u.tenantId === tenantId && u.id === targetUserId)) {
            errors.push({ id, reason: 'Invalid assignee for this workspace.' });
            continue;
          }
          contact.assignedUserId = targetUserId;
        } else if (action === 'add_tags' || action === 'add_tag') {
          const single = payload?.tag ? [String(payload.tag)] : [];
          const list = Array.isArray(payload?.tags) ? payload.tags.map(String) : [];
          const add = [...single, ...list].map((t) => t.trim()).filter(Boolean);
          contact.tags = Array.from(new Set([...(contact.tags || []), ...add]));
        } else if (action === 'remove_tags' || action === 'remove_tag') {
          const single = payload?.tag ? [String(payload.tag)] : [];
          const list = Array.isArray(payload?.tags) ? payload.tags.map(String) : [];
          const rem = new Set([...single, ...list].map((t) => t.trim()).filter(Boolean));
          contact.tags = (contact.tags || []).filter((t) => !rem.has(t));
        } else if (action === 'update_status' || action === 'status') {
          const rawSt = String(payload?.leadStatus || payload?.status || 'new').trim().toLowerCase();
          const allowed = ['new', 'contacted', 'qualified', 'proposal', 'customer', 'lost'];
          contact.leadStatus = (allowed.includes(rawSt) ? rawSt : 'new') as NonNullable<Contact['leadStatus']>;
        } else if (action === 'update_fields') {
          if (payload?.company !== undefined) contact.company = String(payload.company).trim() || undefined;
          if (payload?.city !== undefined) contact.city = String(payload.city).trim() || undefined;
          if (payload?.source !== undefined) contact.source = String(payload.source).trim() || contact.source;
        } else if (action === 'delete') {
          store.contacts.splice(idx, 1);
        } else {
          return res.status(400).json({ error: `Unsupported contact bulk action: ${action}` });
        }
        succeeded += 1;
      } catch (err) {
        errors.push({ id, reason: err instanceof Error ? err.message : 'Update failed.' });
      }
    }

    storeSaver();
    auditLogger(tenantId, auth.name, `Bulk contact "${action}": ${succeeded} ok, ${errors.length} failed`, 'contact', `bulk:${uniqueIds.length}`);
    res.json({ ok: true, action, total: uniqueIds.length, succeeded, failed: errors.length, errors });
  });

  app.post('/api/v1/bulk/tasks', requireAuth, (req: Request, res: Response) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const { ids, action, payload, idempotencyKey } = (req.body || {}) as {
      ids?: string[];
      action?: string;
      payload?: Record<string, unknown>;
      idempotencyKey?: string;
    };
    if (!Array.isArray(ids) || ids.length === 0) return res.status(400).json({ error: 'No tasks selected.' });
    if (ids.length > 500) return res.status(400).json({ error: 'Maximum 500 records per bulk batch.' });
    if (!checkAndClaimBulkIdempotency(tenantId, idempotencyKey)) {
      return res.status(409).json({ error: 'Duplicate bulk operation detected and skipped.' });
    }

    const store = storeGetter();
    let succeeded = 0;
    const errors: Array<{ id: string; reason: string }> = [];
    const uniqueIds = Array.from(new Set(ids.map(String)));

    for (const id of uniqueIds) {
      const idx = store.tasks.findIndex((t) => t.id === id && t.tenantId === tenantId);
      if (idx === -1) {
        errors.push({ id, reason: 'Task not found in current workspace.' });
        continue;
      }
      const task = store.tasks[idx];
      try {
        if (action === 'assign') {
          const targetUserId = payload?.assignedUserId ? String(payload.assignedUserId) : undefined;
          if (targetUserId && !store.users.some((u) => u.tenantId === tenantId && u.id === targetUserId)) {
            errors.push({ id, reason: 'Invalid assignee.' });
            continue;
          }
          task.assignedUserId = targetUserId;
        } else if (action === 'update_status' || action === 'status') {
          const st = String(payload?.status || 'open');
          if (!['open', 'in_progress', 'done', 'cancelled'].includes(st)) {
            errors.push({ id, reason: `Invalid status: ${st}` });
            continue;
          }
          task.status = st as typeof task.status;
          if (st === 'done') task.completedAt = new Date().toISOString();
        } else if (action === 'update_priority' || action === 'priority') {
          const pr = String(payload?.priority || 'medium') as TaskPriority;
          if (!['low', 'medium', 'high', 'urgent'].includes(pr)) {
            errors.push({ id, reason: `Invalid priority: ${pr}` });
            continue;
          }
          task.priority = pr;
        } else if (action === 'update_due_date' || action === 'due_date') {
          const rawDue = String(payload?.dueAt || '');
          const ms = Date.parse(rawDue);
          if (!Number.isFinite(ms)) {
            errors.push({ id, reason: 'Invalid due date.' });
            continue;
          }
          task.dueAt = new Date(ms).toISOString();
        } else if (action === 'delete') {
          store.tasks.splice(idx, 1);
        } else {
          return res.status(400).json({ error: `Unsupported task bulk action: ${action}` });
        }
        succeeded += 1;
      } catch (err) {
        errors.push({ id, reason: err instanceof Error ? err.message : 'Update failed.' });
      }
    }

    storeSaver();
    auditLogger(tenantId, auth.name, `Bulk task "${action}": ${succeeded} ok, ${errors.length} failed`, 'task', `bulk:${uniqueIds.length}`);
    res.json({ ok: true, action, total: uniqueIds.length, succeeded, failed: errors.length, errors });
  });

  app.post('/api/v1/bulk/opportunities', requireAuth, (req: Request, res: Response) => {
    const auth = req.auth!;
    if (!isAdminUser(req) && !hasPermission(auth, 'opportunities:write')) {
      return res.status(403).json({ error: 'Missing permission to update opportunities.' });
    }
    const tenantId = auth.tenantId;
    const { ids, action, payload, idempotencyKey } = (req.body || {}) as {
      ids?: string[];
      action?: string;
      payload?: Record<string, unknown>;
      idempotencyKey?: string;
    };
    if (!Array.isArray(ids) || ids.length === 0) return res.status(400).json({ error: 'No opportunities selected.' });
    if (ids.length > 500) return res.status(400).json({ error: 'Maximum 500 records per bulk batch.' });
    if (!checkAndClaimBulkIdempotency(tenantId, idempotencyKey)) {
      return res.status(409).json({ error: 'Duplicate bulk operation detected and skipped.' });
    }

    const store = storeGetter();
    let succeeded = 0;
    const errors: Array<{ id: string; reason: string }> = [];
    const uniqueIds = Array.from(new Set(ids.map(String)));

    for (const id of uniqueIds) {
      const idx = store.opportunities.findIndex((o) => o.id === id && o.tenantId === tenantId);
      if (idx === -1) {
        errors.push({ id, reason: 'Opportunity not found in current workspace.' });
        continue;
      }
      const opp = store.opportunities[idx];
      try {
        if (action === 'assign') {
          const targetUserId = payload?.assignedUserId ? String(payload.assignedUserId) : undefined;
          if (targetUserId && !store.users.some((u) => u.tenantId === tenantId && u.id === targetUserId)) {
            errors.push({ id, reason: 'Invalid salesperson.' });
            continue;
          }
          opp.assignedUserId = targetUserId;
        } else if (action === 'change_stage' || action === 'stage') {
          const stageId = String(payload?.stageId || '');
          const pipe = store.pipelines.find((p) => p.id === opp.pipelineId && p.tenantId === tenantId);
          if (!pipe || !pipe.stages.some((s) => s.id === stageId)) {
            errors.push({ id, reason: 'Stage does not belong to opportunity pipeline.' });
            continue;
          }
          opp.stageId = stageId;
        } else if (action === 'update_status' || action === 'status') {
          const st = String(payload?.status || 'open');
          if (!['open', 'won', 'lost'].includes(st)) {
            errors.push({ id, reason: `Invalid status: ${st}` });
            continue;
          }
          opp.status = st as typeof opp.status;
        } else if (action === 'update_fields') {
          if (payload?.expectedCloseDate) opp.expectedCloseDate = String(payload.expectedCloseDate);
        } else if (action === 'delete') {
          store.opportunities.splice(idx, 1);
        } else {
          return res.status(400).json({ error: `Unsupported opportunity bulk action: ${action}` });
        }
        opp.updatedAt = new Date().toISOString();
        succeeded += 1;
      } catch (err) {
        errors.push({ id, reason: err instanceof Error ? err.message : 'Update failed.' });
      }
    }

    storeSaver();
    auditLogger(tenantId, auth.name, `Bulk opportunity "${action}": ${succeeded} ok, ${errors.length} failed`, 'opportunity', `bulk:${uniqueIds.length}`);
    res.json({ ok: true, action, total: uniqueIds.length, succeeded, failed: errors.length, errors });
  });

  // ==================== 4. RECENT ITEMS ====================
  app.get('/api/v1/recent-items', requireAuth, (req: Request, res: Response) => {
    res.json({ items: listRecentItems(req.auth!.tenantId, req.auth!.id) });
  });

  app.post('/api/v1/recent-items', requireAuth, (req: Request, res: Response) => {
    const b = req.body || {};
    const entityType = String(b.entityType || '') as RecentItemEntityType;
    if (!VALID_RECENT_TYPES.includes(entityType)) return res.status(400).json({ error: 'Invalid recent item type.' });
    const entityId = String(b.entityId || '').trim();
    const title = String(b.title || '').trim();
    if (!entityId || !title) return res.status(400).json({ error: 'entityId and title are required.' });
    const items = recordRecentItem({
      tenantId: req.auth!.tenantId,
      userId: req.auth!.id,
      entityType,
      entityId,
      title,
      subtitle: typeof b.subtitle === 'string' ? b.subtitle : undefined,
      actionPage: typeof b.actionPage === 'string' ? b.actionPage : 'dashboard',
    });
    res.json({ items });
  });

  app.delete('/api/v1/recent-items/:id', requireAuth, (req: Request, res: Response) => {
    const items = removeRecentItem(req.auth!.tenantId, req.auth!.id, String(req.params.id));
    res.json({ items });
  });

  app.delete('/api/v1/recent-items', requireAuth, (req: Request, res: Response) => {
    clearRecentItems(req.auth!.tenantId, req.auth!.id);
    res.json({ ok: true, items: [] });
  });

  // ==================== 5. CONTEXTUAL HELP TIPS ====================
  app.get('/api/v1/help/dismissed', requireAuth, (req: Request, res: Response) => {
    res.json({ tipIds: listDismissedTips(req.auth!.tenantId, req.auth!.id) });
  });

  app.post('/api/v1/help/dismiss', requireAuth, (req: Request, res: Response) => {
    const tipId = String(req.body?.tipId || '').trim();
    if (!tipId) return res.status(400).json({ error: 'tipId required.' });
    res.json({ tipIds: dismissHelpTip(req.auth!.tenantId, req.auth!.id, tipId) });
  });

  app.post('/api/v1/help/reset', requireAuth, (req: Request, res: Response) => {
    resetHelpTips(req.auth!.tenantId, req.auth!.id);
    res.json({ tipIds: [] });
  });

  // ==================== 6. EXCEL / CSV IMPORT ASSISTANT ====================
  app.post('/api/v1/imports/preview', requireAuth, async (req: Request, res: Response) => {
    try {
      pruneImportCache();
      const auth = req.auth!;
      const tenantId = auth.tenantId;
      const { entity = 'contacts', fileName, dataBase64, storageFileId, sheetName } = (req.body || {}) as {
        entity?: ImportEntityType;
        fileName?: string;
        dataBase64?: string;
        storageFileId?: string;
        sheetName?: string;
      };
      if (!VALID_IMPORT_ENTITIES.includes(entity)) {
        return res.status(400).json({ error: 'Unsupported import entity.' });
      }

      let buffer: Buffer;
      let resolvedName = String(fileName || 'import.csv');

      if (storageFileId) {
        const rec = getStorageFile(tenantId, storageFileId);
        if (!rec) return res.status(404).json({ error: 'Storage file not found in this workspace.' });
        const loaded = await readStorageFileBuffer(rec);
        if (!loaded) return res.status(404).json({ error: 'Unable to read stored file contents.' });
        buffer = loaded;
        resolvedName = rec.name;
      } else if (dataBase64) {
        const commaIdx = dataBase64.indexOf(',');
        const cleanB64 = commaIdx >= 0 ? dataBase64.slice(commaIdx + 1) : dataBase64;
        buffer = Buffer.from(cleanB64, 'base64');
      } else {
        return res.status(400).json({ error: 'Provide either dataBase64 or storageFileId.' });
      }

      const parsed = await parseImportBuffer(buffer, resolvedName, sheetName);
      const token = `impf_${Date.now()}_${crypto.randomBytes(6).toString('hex')}`;
      importFileCache.set(token, {
        buffer,
        fileName: resolvedName,
        tenantId,
        expiresAt: Date.now() + 15 * 60_000,
      });

      const store = storeGetter();
      const customFields = store.customFields.filter((cf) => cf.tenantId === tenantId);
      const targetFields = getTargetFieldsForEntity(entity, customFields);
      const suggestedMapping = suggestColumnMappings(parsed.headers, targetFields);

      res.json({
        fileToken: token,
        fileName: parsed.fileName,
        fileType: parsed.fileType,
        delimiter: parsed.delimiter,
        worksheets: parsed.worksheets,
        selectedSheet: parsed.selectedSheet,
        headers: parsed.headers,
        previewRows: parsed.rows.slice(0, 12),
        totalRows: parsed.totalRows,
        targetFields,
        suggestedMapping,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to parse import file.' });
    }
  });

  app.post('/api/v1/imports/validate', requireAuth, async (req: Request, res: Response) => {
    try {
      const { fileToken, entity = 'contacts', sheetName, mapping } = (req.body || {}) as {
        fileToken?: string;
        entity?: ImportEntityType;
        sheetName?: string;
        mapping?: Record<string, string>;
      };
      if (!fileToken || !mapping) return res.status(400).json({ error: 'fileToken and mapping are required.' });
      const cached = importFileCache.get(fileToken);
      if (!cached || cached.tenantId !== req.auth!.tenantId) {
        return res.status(404).json({ error: 'Import file session expired. Please re-upload the file.' });
      }
      const parsed = await parseImportBuffer(cached.buffer, cached.fileName, sheetName);
      const summary = validateImportRows(storeGetter(), req.auth!.tenantId, entity, parsed.rows, mapping);
      res.json({ ...summary, selectedSheet: parsed.selectedSheet });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Validation failed.' });
    }
  });

  app.post('/api/v1/imports/start', requireAuth, async (req: Request, res: Response) => {
    try {
      const auth = req.auth!;
      const tenantId = auth.tenantId;
      const {
        fileToken,
        entity = 'contacts',
        sheetName,
        mapping,
        duplicateStrategy = 'skip',
        excludeInvalidRows = true,
        idempotencyKey,
      } = (req.body || {}) as {
        fileToken?: string;
        entity?: ImportEntityType;
        sheetName?: string;
        mapping?: Record<string, string>;
        duplicateStrategy?: ImportDuplicateStrategy;
        excludeInvalidRows?: boolean;
        idempotencyKey?: string;
      };
      if (!VALID_IMPORT_ENTITIES.includes(entity)) return res.status(400).json({ error: 'Invalid import entity.' });
      if (entity === 'contacts' && !hasPermission(auth, 'contacts:write')) {
        return res.status(403).json({ error: 'Missing contacts:write permission.' });
      }

      const existingJob = findImportJobByIdempotencyKey(tenantId, idempotencyKey);
      if (existingJob) {
        return res.json({ job: existingJob, deduplicated: true });
      }

      if (!fileToken || !mapping) return res.status(400).json({ error: 'fileToken and mapping are required.' });
      const cached = importFileCache.get(fileToken);
      if (!cached || cached.tenantId !== tenantId) {
        return res.status(404).json({ error: 'Import session expired. Please re-upload.' });
      }

      const parsed = await parseImportBuffer(cached.buffer, cached.fileName, sheetName);
      const job = createImportJob({
        tenantId,
        createdByUserId: auth.id,
        createdByName: auth.name,
        entity,
        fileName: cached.fileName,
        sheetName: parsed.selectedSheet,
        duplicateStrategy: ['skip', 'update', 'create'].includes(duplicateStrategy) ? duplicateStrategy : 'skip',
        totalRows: parsed.rows.length,
        idempotencyKey,
      });

      startBackgroundImportJob({
        jobId: job.id,
        tenantId,
        entity,
        rows: parsed.rows,
        mapping,
        duplicateStrategy: job.duplicateStrategy,
        excludeInvalidRows: Boolean(excludeInvalidRows),
        storeGetter,
        storeSaver,
        auditLogger,
        actorName: auth.name,
      });

      res.status(202).json({ job });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to start import.' });
    }
  });

  app.get('/api/v1/imports', requireAuth, (req: Request, res: Response) => {
    res.json({ jobs: listImportJobs(req.auth!.tenantId) });
  });

  app.get('/api/v1/imports/:jobId', requireAuth, (req: Request, res: Response) => {
    const job = getImportJob(req.auth!.tenantId, String(req.params.jobId));
    if (!job) return res.status(404).json({ error: 'Import job not found.' });
    res.json({ job });
  });

  app.post('/api/v1/imports/:jobId/cancel', requireAuth, (req: Request, res: Response) => {
    const job = requestImportJobCancel(req.auth!.tenantId, String(req.params.jobId));
    if (!job) return res.status(404).json({ error: 'Import job not found.' });
    res.json({ job });
  });

  app.get('/api/v1/imports/:jobId/errors.csv', requireAuth, (req: Request, res: Response) => {
    const job = getImportJob(req.auth!.tenantId, String(req.params.jobId));
    if (!job) return res.status(404).json({ error: 'Import job not found.' });
    const csv = buildImportErrorCsv(job);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="import-errors-${job.id}.csv"`);
    res.send(csv);
  });

  // ==================== 7. AUTOMATION EXPERIENCE EXTRAS ====================
  app.get('/api/v1/automation/templates', requireAuth, requirePermission('workflows:read'), (_req: Request, res: Response) => {
    res.json({ templates: AUTOMATION_TEMPLATES });
  });

  app.post('/api/v1/automation/templates/:id/install', requireAuth, requirePermission('workflows:manage'), (req: Request, res: Response) => {
    const auth = req.auth!;
    const tenantId = auth.tenantId;
    const tpl = AUTOMATION_TEMPLATES.find((t) => t.id === req.params.id);
    if (!tpl) return res.status(404).json({ error: 'Template not found.' });

    const customName = typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim() : tpl.nameEn;
    const store = storeGetter();
    const now = new Date().toISOString();
    const wf: Workflow = {
      id: `wf_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      tenantId,
      name: customName,
      description: tpl.descriptionEn,
      triggerType: tpl.triggerEvent,
      nodes: structuredClone(tpl.graph.nodes),
      graph: structuredClone(tpl.graph),
      status: 'paused', // NEVER auto-activate without explicit user confirmation
      version: 1,
      runsTotal: 0,
      runsSuccess: 0,
      runsFailed: 0,
      createdAt: now,
      updatedAt: now,
    };
    store.workflows.unshift(wf);
    saveWorkflowGraphDraft(wf, structuredClone(tpl.graph), auth.name);
    storeSaver();
    auditLogger(tenantId, auth.name, `Installed automation template "${tpl.nameEn}" (draft/paused)`, 'workflow', wf.id);
    res.status(201).json({ workflow: wf, template: tpl });
  });

  app.get('/api/v1/automation/suggestions', requireAuth, requirePermission('workflows:read'), (req: Request, res: Response) => {
    res.json({ suggestions: buildAutomationSuggestions(storeGetter(), req.auth!.tenantId) });
  });

  app.post('/api/v1/automation/workflows/:id/explain', requireAuth, requirePermission('workflows:read'), (req: Request, res: Response) => {
    const store = storeGetter();
    const wf = store.workflows.find((w) => w.id === req.params.id && w.tenantId === req.auth!.tenantId);
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });
    const graph = getWorkflowGraph(wf);
    res.json({ explanation: explainWorkflowGraph(wf, graph) });
  });

  app.post('/api/v1/automation/executions/:execId/retry', requireAuth, requirePermission('workflows:manage'), (req: Request, res: Response) => {
    const auth = req.auth!;
    const exec = getDurableExecution(auth.tenantId, String(req.params.execId));
    if (!exec) return res.status(404).json({ error: 'Execution not found.' });
    const meta = buildRetryExecutionPayload(exec);
    if (!meta.retryable) {
      return res.status(400).json({ error: `Execution with status "${exec.status}" cannot be retried.` });
    }
    exec.status = 'running';
    exec.updatedAt = new Date().toISOString();
    exec.waitState = {
      kind: 'duration',
      nodeId: exec.currentNodeId || 'start',
      resumeAt: new Date(Date.now() + 2000).toISOString(),
    };
    saveDurableExecution(exec);
    auditLogger(auth.tenantId, auth.name, `Queued manual retry for execution ${exec.id} (skipped ${meta.completedNodeIds.length} completed nodes)`, 'workflow_execution', exec.id);
    res.json({
      ok: true,
      execution: exec,
      skippedCompletedNodes: meta.completedNodeIds,
      classification: meta.classification,
    });
  });
}
