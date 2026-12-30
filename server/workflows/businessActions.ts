import crypto from 'node:crypto';
import type { SalesInvoice, SalesQuote, SocialContentItemRecord, TaskPriority, TaskStatus } from '../../src/types.ts';
import type { RegisteredWorkflowAction } from './actionRegistry.ts';
import {
  computeLineTotals,
  nextInvoiceNumber,
  nextQuoteNumber,
  saveSalesInvoice,
  saveSalesQuote,
} from '../sales/salesStore.ts';
import { isStripeConfigured } from '../sales/paymentService.ts';
import { getAppointment, saveAppointment } from '../calendar/calendarStore.ts';
import { addTeamNotification } from '../team/teamStore.ts';
import { findSocialAccountById, saveContentItem } from '../social/socialStore.ts';
import { publishRealtimeEvent } from '../realtime.ts';

/**
 * Unified Business Module Workflow Actions:
 * - Sales & Revenue (assign salesperson, create quote, create invoice, send payment link)
 * - Team & Tasks (assign, update, change priority, send reminder)
 * - Booking (assign team member)
 * - Social (create draft post — never fakes live publishing)
 */
export function buildBusinessWorkflowActions(): RegisteredWorkflowAction[] {
  const baseMeta = {
    tenantScope: 'tenant' as const,
    retryPolicy: { maxRetries: 1, backoffSeconds: 2 },
    idempotencyPolicy: 'optional' as const,
    errorHandling: 'error_branch' as const,
    availability: 'implemented' as const,
  };

  return [
    // ---------- BOOKING ----------
    {
      ...baseMeta,
      id: 'booking.assign_member',
      displayName: 'Booking: Assign Team Member',
      category: 'Appointments & Calendar',
      description: 'Assigns an appointment to a specific team member and sends an internal notification.',
      requiredPermissions: ['workflows:manage'],
      inputFields: [
        { key: 'appointmentId', label: 'Appointment ID', type: 'string', required: false, supportsVariables: true },
        { key: 'assignedUserId', label: 'Team Member User ID', type: 'string', required: true },
      ],
      outputSchema: [
        { key: 'appointmentId', label: 'Appointment ID', type: 'string' },
        { key: 'assignedUserId', label: 'Assigned User ID', type: 'string' },
      ],
      execute: (p, ctx) => {
        const aptId = String(p.appointmentId || (ctx.variables.appointment as any)?.id || ctx.variables.appointmentId || '').trim();
        const userId = String(p.assignedUserId || '').trim();
        if (!aptId || !userId) return { ok: false, error: 'appointmentId and assignedUserId are required.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { appointmentId: aptId, assignedUserId: userId } };
        const apt = getAppointment(ctx.tenantId, aptId);
        if (!apt) return { ok: false, error: 'Appointment not found.' };
        apt.assignedUserId = userId;
        apt.updatedAt = new Date().toISOString();
        saveAppointment(apt);
        addTeamNotification({
          id: `ntf_${crypto.randomBytes(6).toString('hex')}`,
          tenantId: ctx.tenantId,
          userId,
          type: 'booking_assigned',
          title: 'Appointment Assigned',
          message: apt.title,
          entityType: 'appointment',
          entityId: apt.id,
          createdAt: new Date().toISOString(),
        });
        publishRealtimeEvent({ tenantId: ctx.tenantId, type: 'resync', payload: { resource: 'calendar' } });
        return { ok: true, output: { appointmentId: apt.id, assignedUserId: userId } };
      },
    },

    // ---------- SALES ----------
    {
      ...baseMeta,
      id: 'sales.assign_salesperson',
      displayName: 'Sales: Assign Salesperson',
      category: 'Products, Orders & Payments',
      description: 'Assigns an opportunity to a salesperson.',
      requiredPermissions: ['opportunities:write'],
      inputFields: [
        { key: 'opportunityId', label: 'Opportunity ID', type: 'string', required: false, supportsVariables: true },
        { key: 'assignedUserId', label: 'Salesperson User ID', type: 'string', required: true },
      ],
      outputSchema: [
        { key: 'opportunityId', label: 'Opportunity ID', type: 'string' },
        { key: 'assignedUserId', label: 'Assigned User ID', type: 'string' },
      ],
      execute: (p, ctx) => {
        const oppId = String(p.opportunityId || ctx.variables.opportunityId || '').trim();
        const userId = String(p.assignedUserId || '').trim();
        if (!oppId || !userId) return { ok: false, error: 'opportunityId and assignedUserId are required.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { opportunityId: oppId, assignedUserId: userId } };
        const opp = ctx.store.opportunities.find((o) => o.tenantId === ctx.tenantId && o.id === oppId);
        if (!opp) return { ok: false, error: 'Opportunity not found.' };
        opp.assignedUserId = userId;
        opp.updatedAt = new Date().toISOString();
        ctx.saveStore();
        return { ok: true, output: { opportunityId: opp.id, assignedUserId: userId } };
      },
    },
    {
      ...baseMeta,
      id: 'sales.create_quote',
      displayName: 'Sales: Create Quote',
      category: 'Products, Orders & Payments',
      description: 'Creates a draft price quote linked to the contact or opportunity.',
      requiredPermissions: ['opportunities:write'],
      inputFields: [
        { key: 'title', label: 'Quote Title', type: 'string', required: true, supportsVariables: true },
        { key: 'contactName', label: 'Customer Name', type: 'string', required: true, supportsVariables: true },
        { key: 'itemName', label: 'Line Item Name', type: 'string', required: true, supportsVariables: true },
        { key: 'unitPrice', label: 'Unit Price', type: 'number', required: true },
        { key: 'quantity', label: 'Quantity', type: 'number', required: false, defaultValue: 1 },
      ],
      outputSchema: [
        { key: 'quoteId', label: 'Quote ID', type: 'string' },
        { key: 'quoteNumber', label: 'Quote Number', type: 'string' },
        { key: 'total', label: 'Total', type: 'number' },
      ],
      execute: (p, ctx) => {
        const title = String(p.title || '').trim();
        const contactName = String(p.contactName || ctx.variables.contactName || 'Customer').trim();
        const itemName = String(p.itemName || title).trim();
        if (!title || !itemName) return { ok: false, error: 'title and itemName are required.' };
        const totals = computeLineTotals([{ name: itemName, unitPrice: Number(p.unitPrice) || 0, quantity: Number(p.quantity) || 1 }]);
        if (ctx.testMode) return { ok: true, simulated: true, output: { quoteId: 'qt_sim', quoteNumber: 'QT-SIM', total: totals.total } };
        const now = new Date().toISOString();
        const tenant = ctx.store.tenants.find((t) => t.id === ctx.tenantId);
        const quote: SalesQuote = {
          id: `qt_${crypto.randomBytes(6).toString('hex')}`,
          tenantId: ctx.tenantId,
          quoteNumber: nextQuoteNumber(ctx.tenantId),
          contactId: ctx.contactId,
          contactName,
          title,
          currency: tenant?.currency || 'USD',
          items: totals.items,
          subtotal: totals.subtotal,
          discountAmount: 0,
          taxAmount: totals.taxAmount,
          total: totals.total,
          status: 'draft',
          createdAt: now,
          updatedAt: now,
        };
        saveSalesQuote(quote);
        publishRealtimeEvent({ tenantId: ctx.tenantId, type: 'resync', payload: { resource: 'sales' } });
        return { ok: true, output: { quoteId: quote.id, quoteNumber: quote.quoteNumber, total: quote.total } };
      },
    },
    {
      ...baseMeta,
      id: 'sales.create_invoice',
      displayName: 'Sales: Create Invoice',
      category: 'Products, Orders & Payments',
      description: 'Creates a draft invoice linked to the contact or opportunity.',
      requiredPermissions: ['opportunities:write'],
      inputFields: [
        { key: 'title', label: 'Invoice Title', type: 'string', required: true, supportsVariables: true },
        { key: 'contactName', label: 'Customer Name', type: 'string', required: true, supportsVariables: true },
        { key: 'itemName', label: 'Line Item Name', type: 'string', required: true, supportsVariables: true },
        { key: 'unitPrice', label: 'Unit Price', type: 'number', required: true },
        { key: 'quantity', label: 'Quantity', type: 'number', required: false, defaultValue: 1 },
      ],
      outputSchema: [
        { key: 'invoiceId', label: 'Invoice ID', type: 'string' },
        { key: 'invoiceNumber', label: 'Invoice Number', type: 'string' },
        { key: 'total', label: 'Total', type: 'number' },
      ],
      execute: (p, ctx) => {
        const title = String(p.title || '').trim();
        const contactName = String(p.contactName || ctx.variables.contactName || 'Customer').trim();
        const itemName = String(p.itemName || title).trim();
        if (!title || !itemName) return { ok: false, error: 'title and itemName are required.' };
        const totals = computeLineTotals([{ name: itemName, unitPrice: Number(p.unitPrice) || 0, quantity: Number(p.quantity) || 1 }]);
        if (ctx.testMode) return { ok: true, simulated: true, output: { invoiceId: 'inv_sim', invoiceNumber: 'INV-SIM', total: totals.total } };
        const now = new Date().toISOString();
        const tenant = ctx.store.tenants.find((t) => t.id === ctx.tenantId);
        const invoice: SalesInvoice = {
          id: `inv_${crypto.randomBytes(6).toString('hex')}`,
          tenantId: ctx.tenantId,
          invoiceNumber: nextInvoiceNumber(ctx.tenantId),
          contactId: ctx.contactId,
          contactName,
          title,
          currency: tenant?.currency || 'USD',
          items: totals.items,
          subtotal: totals.subtotal,
          discountAmount: 0,
          taxAmount: totals.taxAmount,
          total: totals.total,
          amountPaid: 0,
          amountDue: totals.total,
          dueDate: new Date(Date.now() + 7 * 86_400_000).toISOString(),
          status: 'draft',
          createdAt: now,
          updatedAt: now,
        };
        saveSalesInvoice(invoice);
        publishRealtimeEvent({ tenantId: ctx.tenantId, type: 'resync', payload: { resource: 'sales' } });
        return { ok: true, output: { invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, total: invoice.total } };
      },
    },
    {
      ...baseMeta,
      id: 'sales.send_payment_link',
      displayName: 'Sales: Generate Payment Link',
      category: 'Products, Orders & Payments',
      description: 'Reports Stripe payment link readiness for an invoice. Never fakes payment confirmation.',
      availability: isStripeConfigured() ? 'implemented' : 'configurable_not_connected',
      unavailableReason: isStripeConfigured()
        ? undefined
        : 'Stripe is not configured on this server (STRIPE_SECRET_KEY missing). Manual payment recording remains available.',
      requiredPermissions: ['opportunities:write'],
      inputFields: [{ key: 'invoiceId', label: 'Invoice ID', type: 'string', required: true }],
      outputSchema: [{ key: 'ready', label: 'Ready', type: 'boolean' }],
      execute: (p) => {
        if (!isStripeConfigured()) {
          return { ok: false, error: 'Stripe is not configured. Add STRIPE_SECRET_KEY to generate live checkout links.' };
        }
        return { ok: true, output: { ready: true, invoiceId: String(p.invoiceId || '') } };
      },
    },

    // ---------- TASKS ----------
    {
      ...baseMeta,
      id: 'task.assign',
      displayName: 'Task: Assign to Team Member',
      category: 'Tasks',
      description: 'Assigns a task to a team member and notifies them internally.',
      requiredPermissions: ['contacts:write'],
      inputFields: [
        { key: 'taskId', label: 'Task ID', type: 'string', required: true, supportsVariables: true },
        { key: 'assignedUserId', label: 'User ID', type: 'string', required: true },
      ],
      outputSchema: [{ key: 'taskId', label: 'Task ID', type: 'string' }],
      execute: (p, ctx) => {
        const taskId = String(p.taskId || '').trim();
        const userId = String(p.assignedUserId || '').trim();
        if (!taskId || !userId) return { ok: false, error: 'taskId and assignedUserId are required.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { taskId, assignedUserId: userId } };
        const task = ctx.store.tasks.find((t) => t.tenantId === ctx.tenantId && t.id === taskId);
        if (!task) return { ok: false, error: 'Task not found.' };
        task.assignedUserId = userId;
        task.updatedAt = new Date().toISOString();
        ctx.saveStore();
        addTeamNotification({
          id: `ntf_${crypto.randomBytes(6).toString('hex')}`,
          tenantId: ctx.tenantId,
          userId,
          type: 'task_assigned',
          title: 'Task Assigned',
          message: task.title,
          entityType: 'task',
          entityId: task.id,
          createdAt: new Date().toISOString(),
        });
        publishRealtimeEvent({ tenantId: ctx.tenantId, type: 'resync', payload: { resource: 'team' } });
        return { ok: true, output: { taskId: task.id, assignedUserId: userId } };
      },
    },
    {
      ...baseMeta,
      id: 'task.update',
      displayName: 'Task: Update Status or Details',
      category: 'Tasks',
      description: 'Updates a task title, status, or due date.',
      requiredPermissions: ['contacts:write'],
      inputFields: [
        { key: 'taskId', label: 'Task ID', type: 'string', required: true },
        { key: 'status', label: 'Status', type: 'select', required: false, options: [
          { label: 'Open', value: 'open' },
          { label: 'In Progress', value: 'in_progress' },
          { label: 'Waiting', value: 'waiting' },
          { label: 'Done', value: 'done' },
          { label: 'Cancelled', value: 'cancelled' },
        ] },
        { key: 'title', label: 'New Title', type: 'string', required: false },
      ],
      outputSchema: [{ key: 'taskId', label: 'Task ID', type: 'string' }],
      execute: (p, ctx) => {
        const task = ctx.store.tasks.find((t) => t.tenantId === ctx.tenantId && t.id === String(p.taskId || ''));
        if (!task) return { ok: false, error: 'Task not found.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { taskId: task.id } };
        if (p.title) task.title = String(p.title).trim().slice(0, 200);
        const valid: TaskStatus[] = ['open', 'in_progress', 'waiting', 'done', 'cancelled'];
        if (valid.includes(String(p.status) as TaskStatus)) task.status = String(p.status) as TaskStatus;
        task.updatedAt = new Date().toISOString();
        ctx.saveStore();
        publishRealtimeEvent({ tenantId: ctx.tenantId, type: 'resync', payload: { resource: 'team' } });
        return { ok: true, output: { taskId: task.id, status: task.status } };
      },
    },
    {
      ...baseMeta,
      id: 'task.change_priority',
      displayName: 'Task: Change Priority',
      category: 'Tasks',
      description: 'Changes a task priority (low, medium, high, urgent).',
      requiredPermissions: ['contacts:write'],
      inputFields: [
        { key: 'taskId', label: 'Task ID', type: 'string', required: true },
        { key: 'priority', label: 'Priority', type: 'select', required: true, options: [
          { label: 'Low', value: 'low' },
          { label: 'Medium', value: 'medium' },
          { label: 'High', value: 'high' },
          { label: 'Urgent', value: 'urgent' },
        ] },
      ],
      outputSchema: [{ key: 'priority', label: 'Priority', type: 'string' }],
      execute: (p, ctx) => {
        const task = ctx.store.tasks.find((t) => t.tenantId === ctx.tenantId && t.id === String(p.taskId || ''));
        if (!task) return { ok: false, error: 'Task not found.' };
        const valid: TaskPriority[] = ['low', 'medium', 'high', 'urgent'];
        const prio = String(p.priority || '').toLowerCase() as TaskPriority;
        if (!valid.includes(prio)) return { ok: false, error: 'Invalid priority.' };
        if (!ctx.testMode) {
          task.priority = prio;
          task.updatedAt = new Date().toISOString();
          ctx.saveStore();
        }
        return { ok: true, simulated: ctx.testMode, output: { priority: prio } };
      },
    },
    {
      ...baseMeta,
      id: 'task.send_reminder',
      displayName: 'Task: Send Internal Reminder',
      category: 'Tasks',
      description: 'Sends an internal reminder notification to the task assignee.',
      requiredPermissions: ['contacts:write'],
      inputFields: [
        { key: 'taskId', label: 'Task ID', type: 'string', required: true },
        { key: 'message', label: 'Reminder Note', type: 'string', required: false, supportsVariables: true },
      ],
      outputSchema: [{ key: 'notified', label: 'Notified', type: 'boolean' }],
      execute: (p, ctx) => {
        const task = ctx.store.tasks.find((t) => t.tenantId === ctx.tenantId && t.id === String(p.taskId || ''));
        if (!task || !task.assignedUserId) return { ok: false, error: 'Task or assignee not found.' };
        if (!ctx.testMode) {
          addTeamNotification({
            id: `ntf_${crypto.randomBytes(6).toString('hex')}`,
            tenantId: ctx.tenantId,
            userId: task.assignedUserId,
            type: 'task_overdue',
            title: `Reminder: ${task.title}`,
            message: String(p.message || 'Please follow up on this task.'),
            entityType: 'task',
            entityId: task.id,
            createdAt: new Date().toISOString(),
          });
        }
        return { ok: true, simulated: ctx.testMode, output: { notified: true } };
      },
    },

    // ---------- SOCIAL ----------
    {
      ...baseMeta,
      id: 'social.create_draft_post',
      displayName: 'Social: Create Draft Post',
      category: 'CRM',
      description: 'Creates a draft social media post in the Content Studio for review. Never publishes automatically without approval.',
      requiredPermissions: ['workflows:manage'],
      inputFields: [
        { key: 'accountId', label: 'Connected Social Account ID', type: 'string', required: true },
        { key: 'caption', label: 'Post Caption', type: 'text', required: true, supportsVariables: true },
      ],
      outputSchema: [{ key: 'contentId', label: 'Content ID', type: 'string' }],
      execute: (p, ctx) => {
        const accountId = String(p.accountId || '').trim();
        const caption = String(p.caption || '').trim();
        if (!accountId || !caption) return { ok: false, error: 'accountId and caption are required.' };
        if (ctx.testMode) return { ok: true, simulated: true, output: { contentId: 'scnt_sim' } };
        const account = findSocialAccountById(accountId);
        if (!account || account.tenantId !== ctx.tenantId) {
          return { ok: false, error: 'Connected social account not found in this workspace.' };
        }
        const now = new Date().toISOString();
        const item: SocialContentItemRecord = {
          id: `scnt_${crypto.randomBytes(6).toString('hex')}`,
          tenantId: ctx.tenantId,
          caption,
          media: [],
          targets: [
            {
              accountId: account.id,
              accountName: account.accountName,
              platform: account.platform,
              accountType: account.accountType,
              status: 'pending',
              attempts: 0,
            },
          ],
          status: 'draft',
          createdBy: 'Workflow Automation',
          createdAt: now,
          updatedAt: now,
        };
        saveContentItem(item);
        publishRealtimeEvent({ tenantId: ctx.tenantId, type: 'resync', payload: { resource: 'social' } });
        return { ok: true, output: { contentId: item.id, status: 'draft' } };
      },
    },
  ];
}
