export type Lang = 'en' | 'ar';

export type PageKey =
  | 'dashboard'
  | 'contacts'
  | 'inbox'
  | 'group_inbox'
  | 'private_inbox'
  | 'calendar'
  | 'opportunities'
  | 'team'
  | 'automation'
  | 'ai_agents'
  | 'analytics'
  | 'storage'
  | 'notifications'
  | 'business_build'
  | 'hierarchy'
  | 'social'
  | 'social_wall'
  | 'ux_settings'
  | 'settings';

export const navLabels: Record<PageKey, { en: string; ar: string }> = {
  dashboard: { en: 'Dashboard', ar: 'لوحة التحكم' },
  contacts: { en: 'Contacts', ar: 'جهات الاتصال' },
  inbox: { en: 'Conversations', ar: 'المحادثات' },
  group_inbox: { en: 'Group Inbox', ar: 'صندوق المجموعات' },
  private_inbox: { en: 'Private Inbox', ar: 'الصندوق الخاص' },
  calendar: { en: 'Calendar', ar: 'التقويم' },
  opportunities: { en: 'Opportunities', ar: 'الفرص البيعية' },
  team: { en: 'Team & Tasks', ar: 'الفريق والمهام' },
  automation: { en: 'Automation', ar: 'الأتمتة' },
  ai_agents: { en: 'AI Agents', ar: 'وكلاء الذكاء' },
  analytics: { en: 'Analytics', ar: 'التحليلات' },
  storage: { en: 'Storage', ar: 'مساحة التخزين' },
  notifications: { en: 'Notifications', ar: 'الإشعارات' },
  business_build: { en: 'Business Build', ar: 'بناء الشركة' },
  hierarchy: { en: 'Accounts & Roles', ar: 'الحسابات والصلاحيات' },
  social: { en: 'Social Media', ar: 'السوشيال ميديا' },
  social_wall: { en: 'Social Wall', ar: 'حائط التواصل' },
  ux_settings: { en: 'UX Settings', ar: 'تفضيلات الواجهة' },
  settings: { en: 'Settings', ar: 'الإعدادات' },
};

const dict = {
  workspace: { en: 'Workspace', ar: 'الشركة الحالية' },
  whatsappStatus: { en: 'WhatsApp', ar: 'واتساب' },
  lightMode: { en: 'Light', ar: 'فاتح' },
  darkMode: { en: 'Dark', ar: 'داكن' },
  newContact: { en: 'New Contact', ar: 'جهة اتصال جديدة' },
  newOpportunity: { en: 'New Opportunity', ar: 'فرصة جديدة' },
  newWorkflow: { en: 'New Workflow', ar: 'سيناريو جديد' },
  exportCsv: { en: 'Export CSV', ar: 'تصدير CSV' },
  search: { en: 'Search...', ar: 'بحث...' },
  all: { en: 'All', ar: 'الكل' },
  unread: { en: 'Unread', ar: 'غير مقروء' },
  unassigned: { en: 'Unassigned', ar: 'غير مسند' },
  assignedToMe: { en: 'Assigned', ar: 'مسند لي' },
  open: { en: 'Open', ar: 'مفتوح' },
  pending: { en: 'Pending', ar: 'معلق' },
  resolved: { en: 'Resolved', ar: 'تم الحل' },
  send: { en: 'Send', ar: 'إرسال' },
  summarize: { en: 'Summarize', ar: 'تلخيص المحادثة' },
  notes: { en: 'Internal Notes', ar: 'ملاحظات داخلية' },
  save: { en: 'Save', ar: 'حفظ' },
  cancel: { en: 'Cancel', ar: 'إلغاء' },
  totalContacts: { en: 'Total Contacts', ar: 'إجمالي جهات الاتصال' },
  newLeads: { en: 'New Leads', ar: 'عملاء جدد' },
  activeConversations: { en: 'Active Conversations', ar: 'محادثات نشطة' },
  openPipeline: { en: 'Open Pipeline', ar: 'قيمة الفرص المفتوحة' },
  wonRevenue: { en: 'Won Revenue', ar: 'الإيرادات المغلقة' },
  conversionRate: { en: 'Conversion Rate', ar: 'معدل التحويل' },
  workflowSuccess: { en: 'Workflow Reliability', ar: 'نجاح الأتمتة' },
  aiResolution: { en: 'AI Resolution Rate', ar: 'معدل حل الذكاء' },
  messageVolume: { en: 'Conversation Volume (7 Days)', ar: 'حجم المحادثات (آخر 7 أيام)' },
  pipelineOverview: { en: 'Pipeline Breakdown', ar: 'توزيع مراحل المبيعات' },
  teamActivity: { en: 'Team Activity', ar: 'نشاط الفريق' },
  detectedIntents: { en: 'Top Detected Intents', ar: 'أبرز نوايا العملاء' },
} as const;

export function t(key: keyof typeof dict, lang: Lang): string {
  return dict[key][lang];
}
