import type {
  AccountAdmin,
  ActiveActor,
  ActorRole,
  AuthenticatedContext,
  HierarchyRole,
  RoleName,
  SubOwnerPermissions,
  SubOwnerPlan,
  TeamUser,
} from '../types.ts';

export const DEFAULT_SUB_OWNER_PERMISSIONS: SubOwnerPermissions = {
  canCreateBusiness: true,
  canEditBusinessBuild: true,
  canManageWhatsApp: true,
  canManageAutomation: true,
  canManageAISettings: true,
  canManageAdmins: true,
  canViewAnalytics: true,
  canExportData: true,
};

export const SUB_OWNER_PLANS: Array<{
  plan: SubOwnerPlan;
  labelAr: string;
  maxBusinesses: number;
  monthlyPriceUsd: number;
  descriptionEn: string;
  descriptionAr: string;
}> = [
  {
    plan: 'Starter Partner',
    labelAr: 'شريك أساسي (Starter Partner)',
    maxBusinesses: 3,
    monthlyPriceUsd: 99,
    descriptionEn: 'Up to 3 isolated business workspaces under this sub-owner',
    descriptionAr: 'حتى 3 شركات معزولة تحت هذا السب أونر',
  },
  {
    plan: 'Growth Partner',
    labelAr: 'شريك نمو (Growth Partner)',
    maxBusinesses: 10,
    monthlyPriceUsd: 249,
    descriptionEn: 'Up to 10 business workspaces with unlimited assistant admins',
    descriptionAr: 'حتى 10 شركات مع عدد مفتوح من الأدمن المساعدين',
  },
  {
    plan: 'Enterprise Partner',
    labelAr: 'شريك مؤسسي (Enterprise Partner)',
    maxBusinesses: 50,
    monthlyPriceUsd: 599,
    descriptionEn: 'Up to 50 business workspaces and full white-label permissions',
    descriptionAr: 'حتى 50 شركة وصلاحيات كاملة للتحكم والباقات',
  },
];

export const PERMISSION_DEFINITIONS: Array<{
  key: keyof SubOwnerPermissions;
  labelEn: string;
  labelAr: string;
  descEn: string;
  descAr: string;
}> = [
  {
    key: 'canCreateBusiness',
    labelEn: 'Create Business Accounts',
    labelAr: 'إنشاء حسابات شركات جديدة',
    descEn: 'Provision new isolated workspaces within quota',
    descAr: 'إنشاء شركات جديدة معزولة ضمن حد الباقة',
  },
  {
    key: 'canEditBusinessBuild',
    labelEn: 'Build & Brand Businesses',
    labelAr: 'إدارة صفحة بناء الشركة واللوجو',
    descEn: 'Update company profile, custom logo, and contact info',
    descAr: 'تعديل تفاصيل الشركة واللوجو المخصص وبيانات التواصل',
  },
  {
    key: 'canManageWhatsApp',
    labelEn: 'Manage WhatsApp Sessions',
    labelAr: 'ربط وإدارة جلسات واتساب',
    descEn: 'Link QR codes, reconnect, and sync chat histories',
    descAr: 'ربط QR وإعادة الاتصال وسحب هيستوري الشاتات والجروبات',
  },
  {
    key: 'canManageAutomation',
    labelEn: 'Configure Automations',
    labelAr: 'إدارة الأتمتة والسيناريوهات',
    descEn: 'Create and edit follow-up workflows and rules',
    descAr: 'تعديل وتفعيل سيناريوهات المتابعة والأتمتة',
  },
  {
    key: 'canManageAISettings',
    labelEn: 'Manage AI Settings',
    labelAr: 'إدارة إعدادات الذكاء الاصطناعي',
    descEn: 'Configure providers, prompts, actions, and knowledge base',
    descAr: 'التحكم في الـ API والبرومبت والوكلاء وقاعدة المعرفة',
  },
  {
    key: 'canManageAdmins',
    labelEn: 'Add Assistant Admins',
    labelAr: 'إضافة أدمن مساعدين (عدد مفتوح)',
    descEn: 'Invite unlimited sub-owner admins and business users',
    descAr: 'إضافة عدد مفتوح من الأدمن المساعدين ومستخدمي الشركات',
  },
  {
    key: 'canViewAnalytics',
    labelEn: 'View Analytics & Reports',
    labelAr: 'عرض التحليلات والتقارير',
    descEn: 'Inspect workspace KPIs, revenue, and team performance',
    descAr: 'عرض مؤشرات الأداء والإيرادات وأداء الفريق',
  },
  {
    key: 'canExportData',
    labelEn: 'Export CRM Data',
    labelAr: 'تصدير البيانات',
    descEn: 'Download contacts and reports as CSV exports',
    descAr: 'تصدير جهات الاتصال والتقارير بصيغة CSV',
  },
];

export function isValidLogoUrl(url?: string): boolean {
  if (!url) return true;
  const trimmed = url.trim();
  if (!trimmed) return true;
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed)) {
    return trimmed.length <= 2_500_000;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export const HIERARCHY_RANK: Record<HierarchyRole, number> = {
  root_owner: 6,
  owner_admin: 5,
  sub_owner: 4,
  sub_owner_admin: 3,
  business_admin: 2,
  editor: 1,
};

export function resolveActorHierarchyRank(role: ActorRole | HierarchyRole): number {
  switch (role) {
    case 'owner':
    case 'root_owner':
      return HIERARCHY_RANK.root_owner;
    case 'owner_admin':
      return HIERARCHY_RANK.owner_admin;
    case 'sub_owner':
      return HIERARCHY_RANK.sub_owner;
    case 'sub_owner_admin':
      return HIERARCHY_RANK.sub_owner_admin;
    case 'business_admin':
      return HIERARCHY_RANK.business_admin;
    case 'business_user':
    case 'editor':
    default:
      return HIERARCHY_RANK.editor;
  }
}

export function getTeamUserDisplayRank(role: RoleName): number {
  if (role === 'Owner') return HIERARCHY_RANK.owner_admin;
  if (role === 'Admin') return HIERARCHY_RANK.business_admin;
  return HIERARCHY_RANK.editor;
}

export function canRemoveTeamUser(
  currentUser: Pick<AuthenticatedContext, 'email' | 'hierarchyRole' | 'permissions'> | null | undefined,
  target: Pick<TeamUser, 'email' | 'role'>
): boolean {
  if (!currentUser) return false;
  if (!currentUser.permissions.includes('users:manage')) return false;
  if (target.email.toLowerCase() === currentUser.email.toLowerCase()) return false;
  return resolveActorHierarchyRank(currentUser.hierarchyRole) > getTeamUserDisplayRank(target.role);
}

export function canRemoveAccountAdmin(
  activeActor: Pick<ActiveActor, 'email' | 'role'>,
  target: Pick<AccountAdmin, 'email' | 'scopeType'>
): boolean {
  if (target.email.toLowerCase() === activeActor.email.toLowerCase()) return false;
  const actorRank = resolveActorHierarchyRank(activeActor.role);
  const targetRank =
    target.scopeType === 'owner'
      ? HIERARCHY_RANK.owner_admin
      : target.scopeType === 'sub_owner'
        ? HIERARCHY_RANK.sub_owner_admin
        : HIERARCHY_RANK.editor;
  return actorRank > targetRank;
}

