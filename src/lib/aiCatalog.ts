export type AIActionLimit = 5 | 10 | 20;

export interface AIActionDefinition {
  id: string;
  labelEn: string;
  labelAr: string;
  category: 'messaging' | 'crm' | 'pipeline' | 'automation';
}

export const MAX_AGENT_PROMPT_WORDS = 6000;
export const MAX_HANDOFF_RULES_WORDS = 500;

export const PLAN_TIERS: Array<{
  name: string;
  labelAr: string;
  aiActionLimit: AIActionLimit;
  descriptionEn: string;
  descriptionAr: string;
}> = [
  {
    name: 'Starter Plan',
    labelAr: 'الباقة الأساسية (Starter)',
    aiActionLimit: 5,
    descriptionEn: 'Up to 5 AI actions per agent',
    descriptionAr: 'حتى 5 إجراءات ذكاء اصطناعي لكل وكيل',
  },
  {
    name: 'Growth Plan',
    labelAr: 'باقة النمو (Growth)',
    aiActionLimit: 10,
    descriptionEn: 'Up to 10 AI actions per agent',
    descriptionAr: 'حتى 10 إجراءات ذكاء اصطناعي لكل وكيل',
  },
  {
    name: 'Enterprise Plan',
    labelAr: 'باقة الشركات (Enterprise)',
    aiActionLimit: 20,
    descriptionEn: 'Full 20 AI actions per agent',
    descriptionAr: 'جميع إجراءات الذكاء الاصطناعي (20 إجراء)',
  },
];

export function getPlanActionLimit(plan?: string, explicitLimit?: number): AIActionLimit {
  if (explicitLimit === 5 || explicitLimit === 10 || explicitLimit === 20) return explicitLimit;
  const p = (plan || '').toLowerCase();
  if (p.includes('enterprise') || p.includes('unlimited') || p.includes('pro max')) return 20;
  if (p.includes('growth') || p.includes('scale') || p.includes('pro') || p.includes('business')) return 10;
  return 5;
}

export function countWords(text: string): number {
  const trimmed = text.trim();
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
