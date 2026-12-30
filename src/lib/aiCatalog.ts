import type {
  SubscriptionPlanConfig,
  SubscriptionPlanId,
  SubscriptionUnlimitedFeature,
} from '../types.ts';

export type AIActionLimit = 5 | 10 | 20;

export interface AIActionDefinition {
  id: string;
  labelEn: string;
  labelAr: string;
  category: 'messaging' | 'crm' | 'pipeline' | 'automation';
}

export const MAX_AGENT_PROMPT_WORDS = 6000;
export const MAX_HANDOFF_RULES_WORDS = 500;

export const UNLIMITED_PLAN_FEATURES: SubscriptionUnlimitedFeature[] = [
  { key: 'contacts', labelEn: 'Unlimited Contacts & Custom Fields', labelAr: 'جهات اتصال وحقول مخصصة غير محدودة' },
  { key: 'storage', labelEn: 'Unlimited Customer Storage (Google Drive)', labelAr: 'تخزين ملفات غير محدود (Google Drive)' },
  { key: 'sales', labelEn: 'Unlimited Opportunities, Quotes & Invoices', labelAr: 'فرص بيع وعروض أسعار وفواتير غير محدودة' },
  { key: 'social_posts', labelEn: 'Unlimited Scheduled Social Posts', labelAr: 'منشورات مجدولة غير محدودة على السوشيال ميديا' },
  { key: 'analytics', labelEn: 'Full Analytics & Reporting', labelAr: 'التقارير والتحليلات الكاملة' },
  { key: 'rbac', labelEn: 'Full Team Permissions & RBAC', labelAr: 'صلاحيات الفريق الكاملة (RBAC)' },
  { key: 'ai_provider', labelEn: 'Unlimited Customer AI Provider Usage', labelAr: 'استخدام غير محدود لمزود الذكاء الاصطناعي الخاص بالعميل' },
  { key: 'webhooks', labelEn: 'Unlimited Inbound Messages & Webhooks', labelAr: 'استقبال رسائل وويب هوك غير محدود' },
];

export const OFFICIAL_SUBSCRIPTION_PLANS: Record<SubscriptionPlanId, SubscriptionPlanConfig> = {
  starter: {
    id: 'starter',
    name: 'Starter',
    labelAr: 'Starter — الأساسية',
    usdPriceMonthly: 20,
    egpPriceMonthly: 1000,
    descriptionEn: 'Essential CRM workspace with 3 seats, 5 workflows, 2,000 monthly runs, 3 social accounts, and 5 AI actions.',
    descriptionAr: 'مساحة عمل أساسية: 3 أعضاء، 5 مسارات أتمتة، 2,000 تنفيذ شهرياً، 3 حسابات تواصل، و5 إجراءات AI.',
    limits: {
      teamMembers: 3,
      activeWorkflows: 5,
      monthlyExecutions: 2000,
      connectedSocialAccounts: 3,
      pipelines: 1,
      bookingPages: 1,
      aiSystemPromptWords: 2000,
      aiActions: 5,
    },
    unlimitedFeatures: UNLIMITED_PLAN_FEATURES,
  },
  pro: {
    id: 'pro',
    name: 'Pro',
    labelAr: 'Pro — الاحترافية',
    usdPriceMonthly: 40,
    egpPriceMonthly: 2000,
    descriptionEn: 'Growing team plan with 10 seats, 20 workflows, 10,000 monthly runs, 10 social accounts, 5 pipelines & booking pages.',
    descriptionAr: 'باقة النمو: 10 أعضاء، 20 مسار أتمتة، 10,000 تنفيذ شهرياً، 10 حسابات تواصل، 5 مسارات بيع وصفحات حجز، و10 إجراءات AI.',
    limits: {
      teamMembers: 10,
      activeWorkflows: 20,
      monthlyExecutions: 10000,
      connectedSocialAccounts: 10,
      pipelines: 5,
      bookingPages: 5,
      aiSystemPromptWords: 4000,
      aiActions: 10,
    },
    unlimitedFeatures: UNLIMITED_PLAN_FEATURES,
  },
  ultra: {
    id: 'ultra',
    name: 'Ultra',
    labelAr: 'Ultra — المتقدمة',
    usdPriceMonthly: 70,
    egpPriceMonthly: 3500,
    descriptionEn: 'Full-scale workspace with 25 seats, 60 workflows, 40,000 monthly runs, 25 social accounts, 15 pipelines & 20 AI actions.',
    descriptionAr: 'أعلى باقة: 25 عضواً، 60 مسار أتمتة، 40,000 تنفيذ شهرياً، 25 حساب تواصل، 15 مسار بيع وصفحة حجز، و20 إجراء AI.',
    limits: {
      teamMembers: 25,
      activeWorkflows: 60,
      monthlyExecutions: 40000,
      connectedSocialAccounts: 25,
      pipelines: 15,
      bookingPages: 15,
      aiSystemPromptWords: 6000,
      aiActions: 20,
    },
    unlimitedFeatures: UNLIMITED_PLAN_FEATURES,
  },
};

export const SUBSCRIPTION_PLAN_ORDER: SubscriptionPlanId[] = ['starter', 'pro', 'ultra'];

export function normalizeSubscriptionPlanId(plan?: string | null, explicitActionLimit?: number): SubscriptionPlanId {
  const p = String(plan || '').trim().toLowerCase();
  if (p === 'ultra' || p.includes('ultra') || p.includes('enterprise') || p.includes('unlimited') || p.includes('pro max')) {
    return 'ultra';
  }
  if (p === 'pro' || p.includes('pro') || p.includes('growth') || p.includes('scale') || p.includes('business')) {
    return 'pro';
  }
  if (p === 'starter' || p.includes('starter') || p.includes('basic')) {
    return 'starter';
  }
  if (explicitActionLimit === 20) return 'ultra';
  if (explicitActionLimit === 10) return 'pro';
  return 'starter';
}

export function getSubscriptionPlanSpec(plan?: string | null, explicitActionLimit?: number): SubscriptionPlanConfig {
  const planId = normalizeSubscriptionPlanId(plan, explicitActionLimit);
  return OFFICIAL_SUBSCRIPTION_PLANS[planId];
}

export const PLAN_TIERS: Array<{
  id: SubscriptionPlanId;
  name: string;
  labelAr: string;
  aiActionLimit: AIActionLimit;
  aiSystemPromptWords: number;
  descriptionEn: string;
  descriptionAr: string;
}> = SUBSCRIPTION_PLAN_ORDER.map((id) => {
  const spec = OFFICIAL_SUBSCRIPTION_PLANS[id];
  return {
    id,
    name: spec.name,
    labelAr: spec.labelAr,
    aiActionLimit: spec.limits.aiActions as AIActionLimit,
    aiSystemPromptWords: spec.limits.aiSystemPromptWords,
    descriptionEn: spec.descriptionEn,
    descriptionAr: spec.descriptionAr,
  };
});

export function getPlanActionLimit(plan?: string, explicitLimit?: number): AIActionLimit {
  if (explicitLimit === 5 || explicitLimit === 10 || explicitLimit === 20) return explicitLimit;
  return getSubscriptionPlanSpec(plan).limits.aiActions as AIActionLimit;
}

export function getPlanPromptWordLimit(plan?: string, explicitActionLimit?: number): number {
  return getSubscriptionPlanSpec(plan, explicitActionLimit).limits.aiSystemPromptWords;
}

export function countWords(text: string): number {
  const trimmed = String(text || '').trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export const ALL_AI_ACTIONS: AIActionDefinition[] = [
  // Messaging (5)
  { id: 'Detect Intent', labelEn: 'Detect Customer Intent', labelAr: 'كشف نية العميل', category: 'messaging' },
  { id: 'Suggest Reply', labelEn: 'Draft Suggested Reply', labelAr: 'اقتراح رد ذكي', category: 'messaging' },
  { id: 'Auto-Reply Private', labelEn: 'Auto-Reply Private Chat', labelAr: 'رد تلقائي في الخاص', category: 'messaging' },
  { id: 'Auto-Reply Groups', labelEn: 'Auto-Reply in Groups', labelAr: 'رد تلقائي في المجموعات', category: 'messaging' },
  { id: 'Summarize Conversation', labelEn: 'Summarize Thread', labelAr: 'تلخيص المحادثة', category: 'messaging' },

  // CRM & Contacts (5)
  { id: 'Extract Contact Fields', labelEn: 'Extract Contact Fields', labelAr: 'استخراج بيانات العميل', category: 'crm' },
  { id: 'Auto-Register Lead', labelEn: 'Auto-Register New Lead', labelAr: 'تسجيل عميل جديد تلقائياً', category: 'crm' },
  { id: 'Update Custom Fields', labelEn: 'Update Custom Fields', labelAr: 'تحديث الحقول المخصصة', category: 'crm' },
  { id: 'Add/Remove Tags', labelEn: 'Manage Contact Tags', labelAr: 'إضافة وإزالة التاجات', category: 'crm' },
  { id: 'Detect Sentiment', labelEn: 'Detect Sentiment & Complaints', labelAr: 'كشف المشاعر والشكاوى', category: 'crm' },

  // Pipeline & Sales (5)
  { id: 'Create Opportunity', labelEn: 'Create Opportunity', labelAr: 'إنشاء فرصة بيعية', category: 'pipeline' },
  { id: 'Move Pipeline Stage', labelEn: 'Move Pipeline Stage', labelAr: 'نقل مرحلة البايب لاين', category: 'pipeline' },
  { id: 'Score Lead Priority', labelEn: 'Score Lead Priority', labelAr: 'تقييم أولوية العميل', category: 'pipeline' },
  { id: 'Send Quote Template', labelEn: 'Send Pricing / Quote', labelAr: 'إرسال قالب عرض السعر', category: 'pipeline' },
  { id: 'Schedule Callback', labelEn: 'Schedule Callback', labelAr: 'جدولة مكالمة متابعة', category: 'pipeline' },

  // Team & Automation (5)
  { id: 'Create Handoff', labelEn: 'Escalate to Human Agent', labelAr: 'تحويل المحادثة لموظف', category: 'automation' },
  { id: 'Assign Team Member', labelEn: 'Assign Team Member', labelAr: 'إسناد لموظف محدد', category: 'automation' },
  { id: 'Create Follow-up Task', labelEn: 'Create Follow-up Task', labelAr: 'إنشاء مهمة متابعة', category: 'automation' },
  { id: 'Trigger Workflow', labelEn: 'Trigger Automation Flow', labelAr: 'تشغيل سيناريو أتمتة', category: 'automation' },
  { id: 'Pause On Takeover', labelEn: 'Pause on Human Takeover', labelAr: 'إيقاف عند تدخل الموظف', category: 'automation' },
];

export const DEFAULT_PROVIDER_MODELS: Record<string, string[]> = {
  'Google Gemini': ['gemini-helium', 'gemini-2.5-flash', 'gemini-2.5-pro'],
  OpenAI: ['gpt-4o', 'gpt-4o-mini', 'o3-mini'],
  'Anthropic Claude': ['claude-sonnet-4', 'claude-3-5-haiku'],
  'Custom OpenAI-Compatible': ['custom-agent-v1'],
};

export const PROVIDER_ENV_SUGGESTIONS: Record<string, string> = {
  'Google Gemini': 'GEMINI_API_KEY',
  OpenAI: 'OPENAI_API_KEY',
  'Anthropic Claude': 'ANTHROPIC_API_KEY',
  'Custom OpenAI-Compatible': 'CUSTOM_AI_API_KEY',
};
