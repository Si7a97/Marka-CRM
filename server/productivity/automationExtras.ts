import type {
  AppStoreData,
  DurableWorkflowExecution,
  Workflow,
  WorkflowGraphDefinition,
} from '../../src/types.ts';
import { listAppointments } from '../calendar/calendarStore.ts';

export interface AutomationTemplate {
  id: string;
  category: 'lead_followup' | 'assignment' | 'reminders' | 'tasks' | 'payments' | 'social';
  categoryEn: string;
  categoryAr: string;
  nameEn: string;
  nameAr: string;
  descriptionEn: string;
  descriptionAr: string;
  outcomeEn: string;
  outcomeAr: string;
  dependenciesEn: string;
  dependenciesAr: string;
  triggerEvent: string;
  graph: WorkflowGraphDefinition;
}

export const AUTOMATION_TEMPLATES: AutomationTemplate[] = [
  {
    id: 'tpl_lead_followup_task',
    category: 'lead_followup',
    categoryEn: 'Lead Follow-Up',
    categoryAr: 'متابعة العملاء',
    nameEn: 'New Lead Instant Follow-Up Task',
    nameAr: 'إنشاء مهمة متابعة فورية لعميل جديد',
    descriptionEn: 'When a new contact is created, automatically tag them and create a follow-up task.',
    descriptionAr: 'عند إضافة عميل جديد، يتم إضافة وسم له وإنشاء مهمة متابعة تلقائياً.',
    outcomeEn: 'Every new lead receives structured follow-up without manual tracking.',
    outcomeAr: 'يضمن متابعة كل عميل جديد تلقائياً دون نسيان.',
    dependenciesEn: 'At least one active team member recommended.',
    dependenciesAr: 'يُفضّل وجود عضو فريق نشط على الأقل.',
    triggerEvent: 'contact.created',
    graph: {
      nodes: [
        {
          id: 'n_trig',
          kind: 'trigger',
          label: 'Contact Created',
          subtitle: 'contact.created',
          position: { x: 80, y: 120 },
          config: { eventType: 'contact.created' },
        },
        {
          id: 'n_tag',
          kind: 'action',
          actionId: 'contact.add_tag',
          label: 'Add "New Lead" Tag',
          subtitle: 'Contacts',
          position: { x: 360, y: 120 },
          config: { params: { tag: 'New Lead' } },
        },
        {
          id: 'n_task',
          kind: 'action',
          actionId: 'task.create',
          label: 'Create Follow-Up Task',
          subtitle: 'Tasks',
          position: { x: 640, y: 120 },
          config: { params: { title: 'Follow up with {{contact.name}}', priority: 'high', dueInHours: 4 } },
        },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 'n_trig', sourceHandle: 'default', targetNodeId: 'n_tag' },
        { id: 'e2', sourceNodeId: 'n_tag', sourceHandle: 'default', targetNodeId: 'n_task' },
      ],
      viewport: { x: 40, y: 40, zoom: 0.9 },
    },
  },
  {
    id: 'tpl_contact_auto_assign',
    category: 'assignment',
    categoryEn: 'Contact Assignment',
    categoryAr: 'توزيع العملاء',
    nameEn: 'Incoming Message Auto-Assignment',
    nameAr: 'تعيين المحادثات الواردة تلقائياً',
    descriptionEn: 'Routes incoming private WhatsApp messages to a designated team owner.',
    descriptionAr: 'توجيه رسائل واتساب الخاصة الواردة إلى مسؤول الفريق المحدد.',
    outcomeEn: 'Faster response times and zero unassigned customer chats.',
    outcomeAr: 'استجابة أسرع وعدم ترك أي محادثة بدون مسؤول.',
    dependenciesEn: 'Connected WhatsApp session + selected assignee user.',
    dependenciesAr: 'جلسة واتساب متصلة + تحديد الموظف المسؤول.',
    triggerEvent: 'whatsapp.private_message',
    graph: {
      nodes: [
        {
          id: 'n_trig',
          kind: 'trigger',
          label: 'Incoming WhatsApp Message',
          subtitle: 'whatsapp.private_message',
          position: { x: 80, y: 120 },
          config: { eventType: 'whatsapp.private_message' },
        },
        {
          id: 'n_assign',
          kind: 'action',
          actionId: 'conversation.assign',
          label: 'Assign Conversation Owner',
          subtitle: 'Conversations',
          position: { x: 400, y: 120 },
          config: { params: { strategy: 'round_robin' } },
        },
      ],
      edges: [{ id: 'e1', sourceNodeId: 'n_trig', sourceHandle: 'default', targetNodeId: 'n_assign' }],
      viewport: { x: 40, y: 40, zoom: 0.9 },
    },
  },
  {
    id: 'tpl_appointment_reminder',
    category: 'reminders',
    categoryEn: 'Appointment Reminders',
    categoryAr: 'تذكير المواعيد',
    nameEn: 'New Appointment Internal Reminder',
    nameAr: 'تنبيه داخلي ومهمة تحضير للمواعيد الجديدة',
    descriptionEn: 'Creates a prep task when a new booking or appointment is scheduled.',
    descriptionAr: 'إنشاء مهمة تحضير تلقائياً عند حجز موعد جديد.',
    outcomeEn: 'Reduces missed meetings and prepares your team in advance.',
    outcomeAr: 'يقلل من تفويت الاجتماعات ويساعد الفريق على الاستعداد المسبق.',
    dependenciesEn: 'MARKA Calendar enabled.',
    dependenciesAr: 'تفعيل تقويم MARKA.',
    triggerEvent: 'appointment.created',
    graph: {
      nodes: [
        {
          id: 'n_trig',
          kind: 'trigger',
          label: 'Appointment Created',
          subtitle: 'appointment.created',
          position: { x: 80, y: 120 },
          config: { eventType: 'appointment.created' },
        },
        {
          id: 'n_task',
          kind: 'action',
          actionId: 'task.create',
          label: 'Prepare Meeting Notes',
          subtitle: 'Tasks',
          position: { x: 400, y: 120 },
          config: { params: { title: 'Prepare for meeting: {{appointment.title}}', priority: 'medium', dueInHours: 1 } },
        },
      ],
      edges: [{ id: 'e1', sourceNodeId: 'n_trig', sourceHandle: 'default', targetNodeId: 'n_task' }],
      viewport: { x: 40, y: 40, zoom: 0.9 },
    },
  },
  {
    id: 'tpl_opp_won_onboarding',
    category: 'tasks',
    categoryEn: 'Task Creation',
    categoryAr: 'إنشاء المهام',
    nameEn: 'Won Deal Onboarding Checklist',
    nameAr: 'مهمة ترحيب وتنفيذ عند كسب صفقة',
    descriptionEn: 'When an opportunity is marked Won, creates an onboarding task for delivery.',
    descriptionAr: 'عند الفوز بفرصة بيعية، يتم إنشاء مهمة تنفيذ وترحيب للعميل.',
    outcomeEn: 'Smooth handoff from sales to operations with zero dropped deals.',
    outcomeAr: 'انتقال سلس من المبيعات إلى التنفيذ دون تأخير.',
    dependenciesEn: 'Sales Pipeline active.',
    dependenciesAr: 'وجود مسار مبيعات نشط.',
    triggerEvent: 'opportunity.won',
    graph: {
      nodes: [
        {
          id: 'n_trig',
          kind: 'trigger',
          label: 'Opportunity Won',
          subtitle: 'opportunity.won',
          position: { x: 80, y: 120 },
          config: { eventType: 'opportunity.won' },
        },
        {
          id: 'n_task',
          kind: 'action',
          actionId: 'task.create',
          label: 'Start Client Onboarding',
          subtitle: 'Tasks',
          position: { x: 400, y: 120 },
          config: { params: { title: 'Onboard client for {{opportunity.title}}', priority: 'high', dueInHours: 24 } },
        },
      ],
      edges: [{ id: 'e1', sourceNodeId: 'n_trig', sourceHandle: 'default', targetNodeId: 'n_task' }],
      viewport: { x: 40, y: 40, zoom: 0.9 },
    },
  },
  {
    id: 'tpl_payment_followup',
    category: 'payments',
    categoryEn: 'Payment Follow-Up',
    categoryAr: 'متابعة المدفوعات',
    nameEn: 'Overdue Invoice Follow-Up Task',
    nameAr: 'مهمة متابعة تلقائية للفواتير المتأخرة',
    descriptionEn: 'Triggers when an invoice becomes overdue to prompt immediate team outreach.',
    descriptionAr: 'يعمل عند تأخر فاتورة لتنبيه الفريق بمتابعة التحصيل فوراً.',
    outcomeEn: 'Faster collections and improved cash flow visibility.',
    outcomeAr: 'تحصيل أسرع وتحسين متابعة التدفق النقدي.',
    dependenciesEn: 'Sales Invoices module in use.',
    dependenciesAr: 'استخدام وحدة فواتير المبيعات.',
    triggerEvent: 'invoice.overdue',
    graph: {
      nodes: [
        {
          id: 'n_trig',
          kind: 'trigger',
          label: 'Invoice Overdue',
          subtitle: 'invoice.overdue',
          position: { x: 80, y: 120 },
          config: { eventType: 'invoice.overdue' },
        },
        {
          id: 'n_task',
          kind: 'action',
          actionId: 'task.create',
          label: 'Follow Up on Payment',
          subtitle: 'Tasks',
          position: { x: 400, y: 120 },
          config: { params: { title: 'Follow up overdue invoice {{invoice.number}}', priority: 'urgent', dueInHours: 6 } },
        },
      ],
      edges: [{ id: 'e1', sourceNodeId: 'n_trig', sourceHandle: 'default', targetNodeId: 'n_task' }],
      viewport: { x: 40, y: 40, zoom: 0.9 },
    },
  },
  {
    id: 'tpl_drive_to_social_draft',
    category: 'social',
    categoryEn: 'Google Drive to Social',
    categoryAr: 'من Google Drive إلى السوشيال ميديا',
    nameEn: 'Google Drive File → Social Post Draft',
    nameAr: 'إنشاء مسودة منشور تلقائياً من ملف Google Drive',
    descriptionEn: 'When a new image or video appears in a watched Google Drive folder, creates a Content Studio draft post referencing the Drive file ID directly (no duplicate storage).',
    descriptionAr: 'عند إضافة صورة أو فيديو جديد في مجلد Google Drive، يتم إنشاء مسودة منشور في استوديو المحتوى باستخدام معرّف الملف مباشرة دون نسخ الملف.',
    outcomeEn: 'Streamlined content publishing pipeline directly from Google Drive.',
    outcomeAr: 'تجهيز منشورات السوشيال ميديا تلقائياً من مجلدات Google Drive.',
    dependenciesEn: 'Connected Google Drive and at least one Social account.',
    dependenciesAr: 'ربط Google Drive وحساب سوشيال ميديا واحد على الأقل.',
    triggerEvent: 'drive.file_created',
    graph: {
      nodes: [
        {
          id: 'n_trig',
          kind: 'trigger',
          label: 'New File in Drive',
          subtitle: 'drive.file_created',
          position: { x: 80, y: 120 },
          config: { eventType: 'drive.file_created', allowedMimeTypes: ['image/', 'video/'] },
        },
        {
          id: 'n_draft',
          kind: 'action',
          actionId: 'social.create_draft_from_drive',
          label: 'Create Social Draft from Drive',
          subtitle: 'Google Drive → Social',
          position: { x: 400, y: 120 },
          config: {
            params: {
              driveFileId: '{{trigger.payload.driveFileId}}',
              fileName: '{{trigger.payload.fileName}}',
              mimeType: '{{trigger.payload.mimeType}}',
              webViewLink: '{{trigger.payload.webViewLink}}',
              caption: 'New upload ready for review: {{trigger.payload.fileName}}',
            },
          },
        },
      ],
      edges: [{ id: 'e1', sourceNodeId: 'n_trig', sourceHandle: 'default', targetNodeId: 'n_draft' }],
      viewport: { x: 40, y: 40, zoom: 0.9 },
    },
  },
  {
    id: 'tpl_drive_to_social_approval',
    category: 'social',
    categoryEn: 'Social Publishing & Leads',
    categoryAr: 'السوشيال ميديا',
    nameEn: 'Drive File → Validate → AI Caption → Approval',
    nameAr: 'ملف Drive ← تحقق ← كابشن AI ← طلب اعتماد ونشر',
    descriptionEn: 'Validates new Google Drive media, generates a draft caption with your configured AI provider, saves a Drive-referenced draft, submits it for team approval, and notifies the approver.',
    descriptionAr: 'يتحقق من ملف Google Drive الجديد، ويولّد كابشن باستخدام مزود الـ AI المفعّل، وينشئ مسودة مرتبطة بـ Drive، ويرسلها للاعتماد مع إشعار المراجع.',
    outcomeEn: 'Safe human-in-the-loop social publishing directly from Google Drive without storing media binaries in PostgreSQL.',
    outcomeAr: 'نشر سوشيال ميديا آمن بمراجعة بشرية مباشرة من Google Drive دون تخزين الوسائط داخل قاعدة البيانات.',
    dependenciesEn: 'Connected Google Drive, at least one Social account, and a configured AI provider for caption generation.',
    dependenciesAr: 'ربط Google Drive، وحساب سوشيال ميديا واحد على الأقل، ومزود AI مفعّل لتوليد الكابشن.',
    triggerEvent: 'drive.file_created',
    graph: {
      nodes: [
        {
          id: 'n_trig',
          kind: 'trigger',
          label: 'New File in Drive',
          subtitle: 'drive.file_created',
          position: { x: 60, y: 120 },
          config: { eventType: 'drive.file_created', allowedMimeTypes: ['image/', 'video/'] },
        },
        {
          id: 'n_validate',
          kind: 'action',
          actionId: 'drive.validate_file',
          label: 'Validate Drive Media',
          subtitle: 'Format & Size Check',
          position: { x: 340, y: 120 },
          config: {
            params: {
              driveFileId: '{{trigger.payload.driveFileId}}',
              fileName: '{{trigger.payload.fileName}}',
              mimeType: '{{trigger.payload.mimeType}}',
              sizeBytes: '{{trigger.payload.sizeBytes}}',
              platform: 'instagram',
            },
          },
        },
        {
          id: 'n_caption',
          kind: 'action',
          actionId: 'social.generate_caption',
          label: 'Generate Caption (AI)',
          subtitle: 'Tenant AI Provider',
          position: { x: 620, y: 120 },
          config: {
            params: {
              topic: '{{trigger.payload.fileName}}',
              platform: 'instagram',
              language: 'ar',
              tone: 'engaging',
            },
          },
        },
        {
          id: 'n_draft',
          kind: 'action',
          actionId: 'social.create_draft_from_drive',
          label: 'Create Social Draft',
          subtitle: 'Google Drive Ref Only',
          position: { x: 900, y: 120 },
          config: {
            params: {
              driveFileId: '{{trigger.payload.driveFileId}}',
              fileName: '{{trigger.payload.fileName}}',
              mimeType: '{{trigger.payload.mimeType}}',
              webViewLink: '{{trigger.payload.webViewLink}}',
              caption: '{{step.n_caption.caption}}',
            },
          },
        },
        {
          id: 'n_submit',
          kind: 'action',
          actionId: 'social.submit_for_approval',
          label: 'Submit for Approval',
          subtitle: 'Pending Review',
          position: { x: 1180, y: 120 },
          config: {
            params: {
              contentId: '{{step.n_draft.contentId}}',
              note: 'Auto-submitted from Google Drive workflow',
            },
          },
        },
        {
          id: 'n_notify',
          kind: 'action',
          actionId: 'social.notify_approver',
          label: 'Notify Approver',
          subtitle: 'Team Notification',
          position: { x: 1460, y: 120 },
          config: {
            params: {
              contentId: '{{step.n_draft.contentId}}',
              message: 'New Drive social post waiting for approval: {{trigger.payload.fileName}}',
            },
          },
        },
      ],
      edges: [
        { id: 'e1', sourceNodeId: 'n_trig', sourceHandle: 'default', targetNodeId: 'n_validate' },
        { id: 'e2', sourceNodeId: 'n_validate', sourceHandle: 'default', targetNodeId: 'n_caption' },
        { id: 'e3', sourceNodeId: 'n_caption', sourceHandle: 'default', targetNodeId: 'n_draft' },
        { id: 'e4', sourceNodeId: 'n_draft', sourceHandle: 'default', targetNodeId: 'n_submit' },
        { id: 'e5', sourceNodeId: 'n_submit', sourceHandle: 'default', targetNodeId: 'n_notify' },
      ],
      viewport: { x: 20, y: 40, zoom: 0.72 },
    },
  },
  {
    id: 'tpl_social_comment_followup',
    category: 'social',
    categoryEn: 'Social Publishing & Leads',
    categoryAr: 'السوشيال ميديا',
    nameEn: 'Social Comment Lead Alert',
    nameAr: 'تنبيه ومتابعة عند تعليق جديد على فيسبوك أو إنستغرام',
    descriptionEn: 'Creates a follow-up task whenever a keyword comment arrives on connected pages.',
    descriptionAr: 'ينشئ مهمة متابعة عند وصول تعليق يحتوي على كلمة مفتاحية.',
    outcomeEn: 'Converts social engagement into CRM opportunities quickly.',
    outcomeAr: 'يحوّل تفاعلات السوشيال ميديا إلى فرص بيعية بسرعة.',
    dependenciesEn: 'Connected Facebook or Instagram account.',
    dependenciesAr: 'ربط حساب فيسبوك أو إنستغرام.',
    triggerEvent: 'facebook.comment_keyword_matched',
    graph: {
      nodes: [
        {
          id: 'n_trig',
          kind: 'trigger',
          label: 'Comment Keyword Matched',
          subtitle: 'facebook.comment_keyword_matched',
          position: { x: 80, y: 120 },
          config: { eventType: 'facebook.comment_keyword_matched' },
        },
        {
          id: 'n_task',
          kind: 'action',
          actionId: 'task.create',
          label: 'Reply to Social Lead',
          subtitle: 'Tasks',
          position: { x: 400, y: 120 },
          config: { params: { title: 'Respond to social comment lead', priority: 'high', dueInHours: 2 } },
        },
      ],
      edges: [{ id: 'e1', sourceNodeId: 'n_trig', sourceHandle: 'default', targetNodeId: 'n_task' }],
      viewport: { x: 40, y: 40, zoom: 0.9 },
    },
  },
];

export interface AutomationSuggestion {
  id: string;
  templateId: string;
  metricCount: number;
  titleEn: string;
  titleAr: string;
  reasonEn: string;
  reasonAr: string;
  severity: 'info' | 'recommended';
}

export function buildAutomationSuggestions(store: AppStoreData, tenantId: string): AutomationSuggestion[] {
  const suggestions: AutomationSuggestion[] = [];
  const contacts = store.contacts.filter((c) => c.tenantId === tenantId);
  const tasks = store.tasks.filter((t) => t.tenantId === tenantId);
  const opps = store.opportunities.filter((o) => o.tenantId === tenantId);
  const now = Date.now();

  const unassignedContacts = contacts.filter((c) => !c.assignedUserId).length;
  if (unassignedContacts >= 3) {
    suggestions.push({
      id: 'sug_unassigned_contacts',
      templateId: 'tpl_contact_auto_assign',
      metricCount: unassignedContacts,
      titleEn: `Auto-assign incoming inquiries (${unassignedContacts} unassigned)`,
      titleAr: `توزيع العملاء تلقائياً (${unassignedContacts} بدون مسؤول)`,
      reasonEn: `You have ${unassignedContacts} unassigned contacts. Routing chats automatically keeps response times fast.`,
      reasonAr: `يوجد لديك ${unassignedContacts} جهة اتصال غير مسندة. التوزيع التلقائي يسرّع الرد.`,
      severity: 'recommended',
    });
  }

  const taskContactIds = new Set(tasks.filter((t) => t.status !== 'done').map((t) => t.contactId).filter(Boolean));
  const leadsWithoutTasks = contacts.filter((c) => !taskContactIds.has(c.id)).length;
  if (leadsWithoutTasks >= 5) {
    suggestions.push({
      id: 'sug_leads_no_task',
      templateId: 'tpl_lead_followup_task',
      metricCount: leadsWithoutTasks,
      titleEn: `Create follow-up tasks automatically (${leadsWithoutTasks} contacts)`,
      titleAr: `إنشاء مهام متابعة تلقائية (${leadsWithoutTasks} عميل)`,
      reasonEn: `${leadsWithoutTasks} contacts currently have no open follow-up task.`,
      reasonAr: `هناك ${leadsWithoutTasks} عميل بدون مهمة متابعة مفتوحة حالياً.`,
      severity: 'recommended',
    });
  }

  const aptsWithoutReminders = listAppointments(tenantId).filter(
    (a) => a.status !== 'cancelled' && a.status !== 'completed' && (!a.reminderOffsetsMinutes || a.reminderOffsetsMinutes.length === 0)
  ).length;
  if (aptsWithoutReminders > 0) {
    suggestions.push({
      id: 'sug_apts_no_reminder',
      templateId: 'tpl_appointment_reminder',
      metricCount: aptsWithoutReminders,
      titleEn: `Add reminders for upcoming meetings (${aptsWithoutReminders})`,
      titleAr: `تفعيل تذكير للمواعيد القادمة (${aptsWithoutReminders})`,
      reasonEn: `${aptsWithoutReminders} scheduled appointment(s) have no reminder offset configured.`,
      reasonAr: `يوجد ${aptsWithoutReminders} موعد مجدول بدون تذكير مفعّل.`,
      severity: 'info',
    });
  }

  const staleOpps = opps.filter((o) => {
    if (o.status !== 'open') return false;
    const updated = Date.parse(o.updatedAt || o.createdAt);
    return Number.isFinite(updated) && now - updated > 7 * 86_400_000;
  }).length;
  if (staleOpps > 0) {
    suggestions.push({
      id: 'sug_stale_opps',
      templateId: 'tpl_opp_won_onboarding',
      metricCount: staleOpps,
      titleEn: `Keep pipeline moving (${staleOpps} inactive deals)`,
      titleAr: `متابعة الفرص الخاملة (${staleOpps} صفقة منذ +7 أيام)`,
      reasonEn: `${staleOpps} open opportunity(ies) have not been updated in over 7 days.`,
      reasonAr: `هناك ${staleOpps} فرصة مفتوحة لم تُحدّث منذ أكثر من 7 أيام.`,
      severity: 'info',
    });
  }

  return suggestions;
}

export interface WorkflowExplanation {
  workflowId: string;
  name: string;
  status: string;
  triggerEn: string;
  triggerAr: string;
  conditionsEn: string[];
  conditionsAr: string[];
  actionsEn: string[];
  actionsAr: string[];
  outcomeEn: string;
  outcomeAr: string;
  dependenciesEn: string[];
  dependenciesAr: string[];
}

export function explainWorkflowGraph(wf: Workflow, graph: WorkflowGraphDefinition): WorkflowExplanation {
  const nodes = graph.nodes || [];
  const triggerNode = nodes.find((n) => n.kind === 'trigger');
  const conditionNodes = nodes.filter((n) => n.kind === 'condition');
  const actionNodes = nodes.filter((n) => n.kind === 'action');

  const triggerLabel = triggerNode?.label || wf.triggerType || 'Manual / unspecified trigger';
  const depsEn = new Set<string>();
  const depsAr = new Set<string>();

  const evName = String(triggerNode?.config?.eventType || triggerNode?.subtitle || wf.triggerType || '').toLowerCase();
  if (evName.includes('whatsapp')) {
    depsEn.add('Active WhatsApp connection');
    depsAr.add('اتصال واتساب نشط');
  }
  if (evName.includes('facebook') || evName.includes('instagram')) {
    depsEn.add('Connected Social Media account');
    depsAr.add('ربط حساب سوشيال ميديا');
  }
  if (evName.includes('appointment') || evName.includes('calendar')) {
    depsEn.add('MARKA Calendar module');
    depsAr.add('وحدة تقويم MARKA');
  }
  if (depsEn.size === 0) {
    depsEn.add('Active CRM workspace only');
    depsAr.add('يعمل داخل CRM مباشرة بدون تكاملات خارجية');
  }

  return {
    workflowId: wf.id,
    name: wf.name,
    status: wf.status,
    triggerEn: `Starts when "${triggerLabel}" fires.`,
    triggerAr: `يبدأ تلقائياً عند حدوث "${triggerLabel}".`,
    conditionsEn:
      conditionNodes.length > 0
        ? conditionNodes.map((n) => `Checks condition: ${n.label || n.subtitle || n.kind}`)
        : ['Runs unconditionally on every matching event.'],
    conditionsAr:
      conditionNodes.length > 0
        ? conditionNodes.map((n) => `يتحقق من الشرط: ${n.label || n.subtitle || n.kind}`)
        : ['يعمل مباشرة عند كل حدث مطابق بدون شروط إضافية.'],
    actionsEn:
      actionNodes.length > 0
        ? actionNodes.map((n, i) => `${i + 1}. ${n.label || n.actionId || n.subtitle}`)
        : ['No actions configured yet.'],
    actionsAr:
      actionNodes.length > 0
        ? actionNodes.map((n, i) => `${i + 1}. ${n.label || n.actionId || n.subtitle}`)
        : ['لم يتم إضافة إجراءات بعد.'],
    outcomeEn:
      actionNodes.length > 0
        ? `Executes ${actionNodes.length} automated step(s) in order whenever the trigger matches and conditions pass.`
        : 'Add at least one action step before activating this workflow.',
    outcomeAr:
      actionNodes.length > 0
        ? `ينفّذ ${actionNodes.length} خطوة تلقائية بالترتيب عند تطابق المُشغّل والشروط.`
        : 'أضف إجراءً واحداً على الأقل قبل تفعيل هذا السيناريو.',
    dependenciesEn: Array.from(depsEn),
    dependenciesAr: Array.from(depsAr),
  };
}

export function classifyWorkflowError(errorMessage?: string): {
  kind: 'temporary' | 'permanent';
  explanationEn: string;
  explanationAr: string;
} {
  const msg = String(errorMessage || '').toLowerCase();
  if (/timeout|etimedout|econnreset|network|429|rate limit|503|502|temporar/.test(msg)) {
    return {
      kind: 'temporary',
      explanationEn: 'Temporary network or rate-limit issue. Safe to retry.',
      explanationAr: 'خطأ مؤقت في الاتصال أو حد الطلبات. يمكن إعادة المحاولة بأمان.',
    };
  }
  return {
    kind: 'permanent',
    explanationEn: 'Configuration, missing field, or permission issue. Review the workflow settings before retrying.',
    explanationAr: 'مشكلة في الإعدادات أو حقل مطلوب مفقود أو صلاحية. راجع إعدادات السيناريو قبل إعادة المحاولة.',
  };
}

export function buildRetryExecutionPayload(exec: DurableWorkflowExecution): {
  completedNodeIds: string[];
  retryable: boolean;
  classification: ReturnType<typeof classifyWorkflowError>;
} {
  const completedNodeIds = (exec.nodeTraces || [])
    .filter((tr) => tr.status === 'completed')
    .map((tr) => tr.nodeId);
  const failedTrace = (exec.nodeTraces || []).find((tr) => tr.status === 'failed');
  const classification = classifyWorkflowError(failedTrace?.error);
  return {
    completedNodeIds,
    retryable: exec.status === 'failed',
    classification,
  };
}
