import { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Briefcase,
  Check,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  Download,
  GitBranch,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  MessageSquareQuote,
  Plug,
  Plus,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Tag as TagIcon,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';
import type {
  AIAgent,
  AIProviderConfig,
  AssignablePlatformUser,
  AuditLog,
  AuthenticatedContext,
  Contact,
  CustomField,
  CustomFieldType,
  KnowledgeDocument,
  Opportunity,
  Pipeline,
  Tag,
  TeamUser,
  Tenant,
  UsageMetrics,
  WhatsAppSession,
} from '../types.ts';
import { api, type TenantArchiveMetadata } from '../lib/api.ts';
import { getPlanActionLimit, getSubscriptionPlanSpec, type AIActionLimit } from '../lib/aiCatalog.ts';
import { formatCurrency, formatRelativeTime } from '../lib/format.ts';
import type { Lang } from '../lib/i18n.ts';
import { AISettingsPanel } from '../components/AISettingsPanel.tsx';
import { CustomerSubscriptionPanel } from '../components/CustomerSubscriptionPanel.tsx';
import { GoHighLevelSettingsPanel } from '../components/GoHighLevelSettingsPanel.tsx';
import { SocialMediaSettingsPanel } from '../components/SocialMediaSettingsPanel.tsx';
import { GoogleWorkspaceSettingsPanel } from '../components/GoogleWorkspaceSettingsPanel.tsx';
import { MyProfileSettingsPanel } from '../components/MyProfileSettingsPanel.tsx';
import { SnippetsSettingsPanel } from '../components/SnippetsSettingsPanel.tsx';
import { TeamManagementPanel } from '../components/TeamManagementPanel.tsx';

export type SettingsTab = 'profile' | 'snippets' | 'subscription' | 'whatsapp' | 'social' | 'integrations' | 'company' | 'team' | 'schema' | 'ai' | 'platform' | 'audit';
type QuickAddKind = 'tag' | 'opportunity' | 'stage';

interface SettingsPageProps {
  currentUser?: AuthenticatedContext | null;
  isBusinessUser?: boolean;
  onUserUpdated?: (user: Partial<AuthenticatedContext>) => void;
  onRequireRelogin?: () => void;
  tenant: Tenant;
  tenants: Tenant[];
  session: WhatsAppSession | null;
  users: TeamUser[];
  assignableUsers?: AssignablePlatformUser[];
  tags: Tag[];
  customFields: CustomField[];
  pipelines: Pipeline[];
  opportunities: Opportunity[];
  contacts: Contact[];
  auditLogs: AuditLog[];
  usage: UsageMetrics | null;
  lang: Lang;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
  onUpdateTenant: (body: Partial<Tenant>) => Promise<void>;
  onCreateTenant: (body: Partial<Tenant>) => Promise<void>;
  onSelectTenant: (tenantId: string) => void;
  onTenantDeleted?: (deletedTenantId: string, nextTenantId: string) => Promise<void>;
  onConnectWA: (forceReplace?: boolean) => Promise<void>;
  onRequestPairingCodeWA?: (phoneNumber: string) => Promise<void>;
  onSessionUpdated?: (session: WhatsAppSession) => void;
  onReloadWorkspace?: () => Promise<void>;
  onConfirmQR: (phone?: string, syncHistory?: boolean) => Promise<void>;
  onSyncHistoryWA: () => Promise<void>;
  onImportHistoryWA: (body: {
    mode: 'txt' | 'json';
    chatType?: 'private' | 'group';
    subject?: string;
    phone?: string;
    rawText?: string;
    chats?: unknown[];
  }) => Promise<void>;
  onReconnectWA: () => Promise<void>;
  onDisconnectWA: () => Promise<void>;
  onCreateTag: (name: string, color: string, targetTenantId?: string) => Promise<void>;
  onDeleteTag: (id: string) => Promise<void>;
  onCreateCustomField: (body: Partial<CustomField>) => Promise<void>;
  onCreatePipeline: (name: string, targetTenantId?: string) => Promise<Pipeline>;
  onAddPipelineStage: (
    pipelineId: string,
    body: { name: string; probability?: number },
    targetTenantId?: string
  ) => Promise<void>;
  onUpdatePipelineStage: (
    pipelineId: string,
    stageId: string,
    body: { name?: string; probability?: number; direction?: 'up' | 'down' }
  ) => Promise<void>;
  onDeletePipelineStage: (pipelineId: string, stageId: string) => Promise<void>;
  onCreateOpportunity: (
    body: Partial<Opportunity>,
    targetTenantId?: string,
    newContact?: { name: string; phone: string }
  ) => Promise<void>;
  initialTab?: SettingsTab;
  initialGhlLocationId?: string;
  aiProviders: AIProviderConfig[];
  aiAgents: AIAgent[];
  knowledgeDocs: KnowledgeDocument[];
  onUpdateTenantPlan?: (
    targetTenantId: string,
    body: { plan: string; aiActionLimit: AIActionLimit }
  ) => Promise<void>;
  onOpenPlatformSubscriptions?: () => void;
  onCreateAIProvider: (body: Partial<AIProviderConfig>) => Promise<void>;
  onDeleteAIProvider: (id: string) => Promise<void>;
  onCreateAgent: (body: Partial<AIAgent>) => Promise<AIAgent>;
  onUpdateAgent: (id: string, body: Partial<AIAgent>) => Promise<void>;
  onDeleteAgent: (id: string) => Promise<void>;
  onCreateDoc: (body: Partial<KnowledgeDocument>) => Promise<void>;
  onDeleteDoc: (id: string) => Promise<void>;
  onUpdateOpportunity: (id: string, body: Partial<Opportunity>) => Promise<void>;
  onDeleteOpportunity: (id: string) => Promise<void>;
  onDeleteUser?: (id: string) => Promise<void>;
  onBack?: () => void;
  backLabel?: string;
  activeTab?: SettingsTab;
  onTabChange?: (tab: SettingsTab) => void;
  integrationsSubTab?: 'ghl' | 'social' | 'google';
  onIntegrationsSubTabChange?: (sub: 'ghl' | 'social' | 'google') => void;
  onOpenSocialWorkspace?: () => void;
}

const TAG_SWATCHES = ['#F4B731', '#E8432E', '#1C1B2E', '#2A4FA8', '#1E7B4B', '#A86A00', '#76728A'];

export function SettingsPage({
  currentUser,
  isBusinessUser = false,
  onUserUpdated,
  onRequireRelogin,
  tenant,
  tenants,
  session,
  users,
  tags,
  customFields,
  pipelines,
  opportunities,
  contacts,
  auditLogs,
  usage,
  lang,
  onToast,
  onUpdateTenant,
  onCreateTenant,
  onSelectTenant,
  onTenantDeleted,
  onConnectWA,
  onRequestPairingCodeWA,
  onSessionUpdated,
  onReloadWorkspace,
  onSyncHistoryWA,
  onImportHistoryWA,
  onReconnectWA,
  onDisconnectWA,
  onCreateTag,
  onDeleteTag,
  onCreateCustomField,
  onCreatePipeline,
  onAddPipelineStage,
  onUpdatePipelineStage,
  onDeletePipelineStage,
  onCreateOpportunity,
  initialTab,
  initialGhlLocationId,
  aiProviders,
  aiAgents,
  knowledgeDocs,
  onOpenPlatformSubscriptions,
  onCreateAIProvider,
  onDeleteAIProvider,
  onCreateAgent,
  onUpdateAgent,
  onDeleteAgent,
  onCreateDoc,
  onDeleteDoc,
  onUpdateOpportunity,
  onDeleteOpportunity,
  onDeleteUser,
  onBack,
  backLabel,
  activeTab,
  onTabChange,
  integrationsSubTab: controlledIntegrationsSubTab,
  onIntegrationsSubTabChange,
  onOpenSocialWorkspace,
}: SettingsPageProps) {
  const isAr = lang === 'ar';
  const isPlatformScope = currentUser?.platformScope === 'platform';
  const isRootOwner = Boolean(isPlatformScope && currentUser?.actorRole === 'owner');
  const isOwnerTier = Boolean(
    isPlatformScope && (currentUser?.actorRole === 'owner' || currentUser?.actorRole === 'owner_admin')
  );
  const isBusinessAdmin =
    currentUser?.hierarchyRole === 'business_admin' ||
    (isOwnerTier && Boolean(tenant.isOwnerCompany));
  const isRestrictedEditor = isBusinessUser || (!isPlatformScope && !isBusinessAdmin);
  const [internalTab, setInternalTab] = useState<SettingsTab>(initialTab || (isRestrictedEditor ? 'profile' : 'company'));
  const [internalIntegrationsSubTab, setInternalIntegrationsSubTab] = useState<'ghl' | 'social' | 'google'>('google');

  const tab = activeTab ?? internalTab;
  const setTab = (next: SettingsTab) => {
    setInternalTab(next);
    onTabChange?.(next);
  };
  const integrationsSubTab = controlledIntegrationsSubTab ?? internalIntegrationsSubTab;
  const setIntegrationsSubTab = (next: 'ghl' | 'social' | 'google') => {
    setInternalIntegrationsSubTab(next);
    onIntegrationsSubTabChange?.(next);
  };

  useEffect(() => {
    if (initialTab && !activeTab) setInternalTab(initialTab);
  }, [initialTab, activeTab]);

  const [companyName, setCompanyName] = useState(tenant.name);
  const [industry, setIndustry] = useState(tenant.industry);
  const [timezone, setTimezone] = useState(tenant.timezone);
  const [currency, setCurrency] = useState(tenant.currency || 'EGP');
  const [contactEmail, setContactEmail] = useState(tenant.contactEmail || '');
  const [contactPhone, setContactPhone] = useState(tenant.contactPhone || '');
  const [website, setWebsite] = useState(tenant.website || '');
  const [address, setAddress] = useState(tenant.address || '');
  const [description, setDescription] = useState(tenant.description || '');
  const [pairPhone, setPairPhone] = useState('');
  const [requestingCode, setRequestingCode] = useState(false);
  const [startingLiveWA, setStartingLiveWA] = useState(false);
  const [confirmDisconnectWA, setConfirmDisconnectWA] = useState(false);
  const [confirmForceResetWA, setConfirmForceResetWA] = useState(false);
  const [liveConnected, setLiveConnected] = useState(false);
  const [syncingWA, setSyncingWA] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const lastPolledRef = useRef<{ status?: string; messagesSynced?: number }>({});
  const [impMode, setImpMode] = useState<'txt' | 'json'>('txt');
  const [impChatType, setImpChatType] = useState<'private' | 'group'>('private');
  const [impSubject, setImpSubject] = useState('');
  const [impPhone, setImpPhone] = useState('');
  const [impRawText, setImpRawText] = useState('');
  const [impSaving, setImpSaving] = useState(false);

  const [newTagName, setNewTagName] = useState('');
  const [newTagColor, setNewTagColor] = useState('#1C1B2E');
  const [newFieldName, setNewFieldName] = useState('');
  const [newFieldType, setNewFieldType] = useState<CustomFieldType>('text');

  const [activePipelineId, setActivePipelineId] = useState(pipelines[0]?.id || '');
  const [newPipelineName, setNewPipelineName] = useState('');
  const [showNewPipeline, setShowNewPipeline] = useState(false);
  const [newStageName, setNewStageName] = useState('');
  const [newStageProb, setNewStageProb] = useState('50');
  const [editingStageId, setEditingStageId] = useState<string | null>(null);
  const [editStageName, setEditStageName] = useState('');
  const [editStageProb, setEditStageProb] = useState('50');

  const [newTenantName, setNewTenantName] = useState('');
  const [newTenantIndustry, setNewTenantIndustry] = useState('');

  // Root Owner-only tenant archive & deletion state
  const [archives, setArchives] = useState<TenantArchiveMetadata[]>([]);
  const [archivesLoading, setArchivesLoading] = useState(false);
  const [archivingTenantId, setArchivingTenantId] = useState<string | null>(null);
  const [downloadingArchiveId, setDownloadingArchiveId] = useState<string | null>(null);
  const [deletingArchiveId, setDeletingArchiveId] = useState<string | null>(null);
  const [deleteTenantModal, setDeleteTenantModal] = useState<Tenant | null>(null);
  const [archiveBeforeDelete, setArchiveBeforeDelete] = useState(true);
  const [deletingTenant, setDeletingTenant] = useState(false);

  // Row Add menu & modal (targets any tenant row in Tenants & Usage / Opportunities)
  const [rowMenuTenantId, setRowMenuTenantId] = useState<string | null>(null);

  const [quickModal, setQuickModal] = useState<{ kind: QuickAddKind; targetTenant: Tenant } | null>(null);
  const [modalLoading, setModalLoading] = useState(false);
  const [modalSaving, setModalSaving] = useState(false);
  const [modalPipelines, setModalPipelines] = useState<Pipeline[]>([]);
  const [modalContacts, setModalContacts] = useState<Contact[]>([]);

  // Modal fields
  const [mTagName, setMTagName] = useState('');
  const [mTagColor, setMTagColor] = useState('#1C1B2E');

  const [mPipelineId, setMPipelineId] = useState('');
  const [mStageName, setMStageName] = useState('');
  const [mStageProb, setMStageProb] = useState('50');

  const [mOppTitle, setMOppTitle] = useState('');
  const [mOppValue, setMOppValue] = useState('15000');
  const [mOppCloseDate, setMOppCloseDate] = useState(
    new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10)
  );
  const [mOppStageId, setMOppStageId] = useState('');
  const [mOppContactMode, setMOppContactMode] = useState<'existing' | 'new'>('existing');
  const [mOppContactId, setMOppContactId] = useState('');
  const [mNewContactName, setMNewContactName] = useState('');
  const [mNewContactPhone, setMNewContactPhone] = useState('');

  useEffect(() => {
    setCompanyName(tenant.name);
    setIndustry(tenant.industry);
    setTimezone(tenant.timezone);
    setCurrency(tenant.currency || 'EGP');
    setContactEmail(tenant.contactEmail || '');
    setContactPhone(tenant.contactPhone || '');
    setWebsite(tenant.website || '');
    setAddress(tenant.address || '');
    setDescription(tenant.description || '');
  }, [
    tenant.id,
    tenant.name,
    tenant.industry,
    tenant.timezone,
    tenant.currency,
    tenant.contactEmail,
    tenant.contactPhone,
    tenant.website,
    tenant.address,
    tenant.description,
  ]);

  useEffect(() => {
    if (session?.phoneNumber && session.phoneNumber !== 'Not linked yet') {
      setPairPhone(session.phoneNumber);
    }
    lastPolledRef.current = {
      status: session?.status,
      messagesSynced: session?.historySync?.messagesSynced || 0,
    };
  }, [session?.id, session?.phoneNumber]);

  // Auto-poll live Baileys socket status while pairing or syncing live messages
  useEffect(() => {
    if (tab !== 'whatsapp' || !session) return;
    const activePairing =
      session.status === 'Connecting' ||
      session.status === 'QR Required' ||
      session.status === 'Reconnecting';
    const shouldPoll = activePairing || (session.status === 'Connected' && Boolean(session.isLiveSession));
    if (!shouldPoll) return;

    let cancelled = false;
    const intervalMs = activePairing ? 1800 : 4000;

    const timer = window.setInterval(async () => {
      try {
        const res = await api.getWhatsAppStatus(tenant.id);
        if (cancelled || !res.session) return;
        setLiveConnected(Boolean(res.liveConnected));
        const prev = lastPolledRef.current;
        const nextCount = res.session.historySync?.messagesSynced || 0;
        const becameConnected = prev.status !== 'Connected' && res.session.status === 'Connected';
        const gotMoreMessages = nextCount > (prev.messagesSynced || 0);

        onSessionUpdated?.(res.session);
        lastPolledRef.current = { status: res.session.status, messagesSynced: nextCount };

        if (becameConnected) {
          onToast(
            isAr
              ? 'تم ربط جهاز واتساب الحقيقي بنجاح! جاري سحب الجروبات والمحادثات...'
              : 'Live WhatsApp device connected! Pulling groups & chat history...'
          );
          await onReloadWorkspace?.();
        } else if (gotMoreMessages) {
          await onReloadWorkspace?.();
        }
      } catch {
        // ignore transient poll error
      }
    }, intervalMs);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [tab, tenant.id, session?.status, session?.isLiveSession, isAr, onSessionUpdated, onReloadWorkspace, onToast]);

  useEffect(() => {
    if (!pipelines.find((p) => p.id === activePipelineId)) {
      setActivePipelineId(pipelines[0]?.id || '');
    }
  }, [pipelines, activePipelineId]);

  useEffect(() => {
    function handleOutside() {
      setRowMenuTenantId(null);
    }
    if (rowMenuTenantId) {
      document.addEventListener('click', handleOutside);
      return () => document.removeEventListener('click', handleOutside);
    }
  }, [rowMenuTenantId]);

  useEffect(() => {
    if (!quickModal && !showImportModal) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setQuickModal(null);
        setShowImportModal(false);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [quickModal, showImportModal]);

  async function openQuickAdd(kind: QuickAddKind, targetTenant: Tenant) {
    setRowMenuTenantId(null);
    setQuickModal({ kind, targetTenant });
    setMTagName('');
    setMTagColor('#1C1B2E');
    setMStageName('');
    setMStageProb('50');
    setMOppTitle('');
    setMOppValue('15000');
    setMNewContactName('');
    setMNewContactPhone('');

    if (kind === 'tag') {
      setModalLoading(false);
      return;
    }

    if (targetTenant.id === tenant.id) {
      setModalPipelines(pipelines);
      setModalContacts(contacts);
      const firstPipe = pipelines[0];
      setMPipelineId(firstPipe?.id || '');
      setMOppStageId(firstPipe?.stages[0]?.id || '');
      setMOppContactId(contacts[0]?.id || '');
      setMOppContactMode(contacts.length > 0 ? 'existing' : 'new');
      setModalLoading(false);
    } else {
      setModalLoading(true);
      try {
        await api.switchTenant(targetTenant.id);
        try {
          const ws = await api.getWorkspace(targetTenant.id);
          setModalPipelines(ws.pipelines);
          setModalContacts(ws.contacts);
          const firstPipe = ws.pipelines[0];
          setMPipelineId(firstPipe?.id || '');
          setMOppStageId(firstPipe?.stages[0]?.id || '');
          setMOppContactId(ws.contacts[0]?.id || '');
          setMOppContactMode(ws.contacts.length > 0 ? 'existing' : 'new');
        } finally {
          await api.switchTenant(tenant.id).catch(() => undefined);
        }
      } catch (err) {
        onToast(err instanceof Error ? err.message : 'Failed to load company workspace.', 'err');
        setQuickModal(null);
      } finally {
        setModalLoading(false);
      }
    }
  }

  async function handleQuickModalSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!quickModal) return;
    const targetId = quickModal.targetTenant.id;
    setModalSaving(true);
    try {
      if (quickModal.kind === 'tag') {
        if (!mTagName.trim()) return;
        await onCreateTag(mTagName.trim(), mTagColor, targetId);
        setQuickModal(null);
        return;
      }

      if (quickModal.kind === 'stage') {
        if (!mStageName.trim()) return;
        let pid = mPipelineId;
        if (!pid) {
          const created = await onCreatePipeline('Primary Sales Pipeline', targetId);
          pid = created.id;
        }
        await onAddPipelineStage(
          pid,
          { name: mStageName.trim(), probability: Math.max(0, Math.min(100, Number(mStageProb) || 0)) },
          targetId
        );
        setQuickModal(null);
        return;
      }

      if (quickModal.kind === 'opportunity') {
        if (!mOppTitle.trim()) return;
        const pipe = modalPipelines.find((p) => p.id === mPipelineId) || modalPipelines[0];
        if (!pipe || !pipe.stages[0]) {
          onToast(isAr ? 'لا يوجد بايب لاين لهذا الحساب.' : 'No pipeline configured for this company.', 'err');
          return;
        }
        const stageId = pipe.stages.find((s) => s.id === mOppStageId)?.id || pipe.stages[0].id;
        await onCreateOpportunity(
          {
            title: mOppTitle.trim(),
            value: Number(mOppValue) || 0,
            pipelineId: pipe.id,
            stageId,
            expectedCloseDate: mOppCloseDate,
            contactId: mOppContactMode === 'existing' ? mOppContactId : undefined,
          },
          targetId,
          mOppContactMode === 'new' ? { name: mNewContactName, phone: mNewContactPhone } : undefined
        );
        setQuickModal(null);
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Action failed.', 'err');
    } finally {
      setModalSaving(false);
    }
  }

  const activePipeline = pipelines.find((p) => p.id === activePipelineId) || pipelines[0];
  const modalSelectedPipeline = modalPipelines.find((p) => p.id === mPipelineId) || modalPipelines[0];

  const refreshArchives = async () => {
    if (!isRootOwner) return;
    setArchivesLoading(true);
    try {
      const res = await api.listTenantArchives();
      setArchives(res.archives || []);
    } catch (err) {
      onToast(err instanceof Error ? err.message : isAr ? 'تعذر تحميل الأرشيفات.' : 'Failed to load archives.', 'err');
    } finally {
      setArchivesLoading(false);
    }
  };

  useEffect(() => {
    if (tab === 'platform' && isRootOwner) {
      refreshArchives();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, isRootOwner]);

  const formatBytes = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  const canSeeBusinessMgmt = isPlatformScope || isBusinessAdmin;
  const settingsTabs: ReadonlyArray<readonly [SettingsTab, string, boolean]> = [
    ['company', isAr ? 'ملف البزنس' : 'Business Profile', canSeeBusinessMgmt],
    ['team', isAr ? 'الفريق والصلاحيات' : 'Team & Roles', canSeeBusinessMgmt],
    ['subscription', isAr ? 'الاشتراك والاستخدام' : 'Subscription & Usage', true],
    ['schema', isAr ? 'التاجات والبايب لاين' : 'Tags & Pipeline', isPlatformScope],
    ['profile', isAr ? 'الملف الشخصي' : 'My Profile', true],
    ['snippets', isAr ? 'القوالب السريعة' : 'Snippets', true],
    ['whatsapp', isAr ? 'جلسة واتساب' : 'WhatsApp Session', isPlatformScope],
    ['social', isAr ? 'التواصل الاجتماعي' : 'Social Media', canSeeBusinessMgmt],
    ['integrations', isAr ? 'التكاملات' : 'Integrations', true],
    ['ai', isAr ? 'إعدادات الذكاء الاصطناعي' : 'AI Settings', isPlatformScope],
    ['platform', isAr ? 'حسابات الشركات' : 'Tenants & Usage', isPlatformScope],
    ['audit', isAr ? 'سجل التدقيق' : 'Audit Logs', isPlatformScope],
  ];
  const currentTabLabel = settingsTabs.find(([k]) => k === tab)?.[1] || (isAr ? 'الإعدادات' : 'Settings');
  const defaultTab: SettingsTab = isRestrictedEditor ? 'profile' : 'company';

  return (
    <div className="p-4 sm:p-6 max-w-[1160px] mx-auto space-y-5">
      {/* Top GHL-style Back Button + Breadcrumb Path */}
      <div
        className="flex flex-wrap items-center gap-3 pb-3.5 border-b"
        style={{ borderColor: 'var(--ar-border-subtle)' }}
      >
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            className="ar-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap cursor-pointer"
          >
            {isAr ? <ArrowRight className="w-3.5 h-3.5" /> : <ArrowLeft className="w-3.5 h-3.5" />}
            <span>
              {backLabel
                ? isAr
                  ? `رجوع إلى ${backLabel}`
                  : `Back to ${backLabel}`
                : isAr
                  ? 'رجوع'
                  : 'Go Back'}
            </span>
          </button>
        )}

        {onBack && (
          <span
            className="hidden sm:inline-block h-4 w-px"
            style={{ backgroundColor: 'var(--ar-border)' }}
            aria-hidden="true"
          />
        )}

        <nav
          aria-label={isAr ? 'مسار الإعدادات' : 'Settings breadcrumb'}
          className="flex flex-wrap items-center gap-1.5 text-xs"
        >
          <button
            type="button"
            onClick={() => setTab(defaultTab)}
            className="cursor-pointer transition-colors hover:underline"
            style={{ color: 'var(--ar-text-muted)' }}
          >
            {isAr ? 'الإعدادات' : 'Settings'}
          </button>
          {isAr ? (
            <ChevronLeft className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ar-text-muted)' }} />
          ) : (
            <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ar-text-muted)' }} />
          )}
          <span className="font-semibold" style={{ color: tab === 'integrations' ? 'var(--ar-text-muted)' : 'var(--ar-text)' }}>
            {currentTabLabel}
          </span>
          {tab === 'integrations' && (
            <>
              {isAr ? (
                <ChevronLeft className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ar-text-muted)' }} />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ar-text-muted)' }} />
              )}
              <span className="font-semibold" style={{ color: 'var(--ar-text)' }}>
                {integrationsSubTab === 'social'
                  ? isAr
                    ? 'التواصل الاجتماعي'
                    : 'Social Media'
                  : integrationsSubTab === 'google'
                    ? isAr
                      ? 'مساحة عمل Google'
                      : 'Google Workspace'
                    : 'GoHighLevel'}
              </span>
            </>
          )}
          {tenant?.name && (
            <>
              {isAr ? (
                <ChevronLeft className="w-3.5 h-3.5 shrink-0 opacity-60" style={{ color: 'var(--ar-text-muted)' }} />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-60" style={{ color: 'var(--ar-text-muted)' }} />
              )}
              <span className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                {tenant.name}
              </span>
            </>
          )}
        </nav>
      </div>

      {/* Fallback tab bar only when rendered standalone without dynamic Settings sidebar */}
      {!onTabChange && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg w-fit" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
            {settingsTabs
              .filter(([, , visible]) => visible)
              .map(([k, label]) => (
                <button
                  key={k}
                  onClick={() => setTab(k)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap cursor-pointer transition-colors"
                  style={
                    tab === k
                      ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                      : { color: 'var(--ar-text-muted)' }
                  }
                >
                  {k === 'profile' && <User className="w-3.5 h-3.5" />}
                  {k === 'snippets' && <MessageSquareQuote className="w-3.5 h-3.5" />}
                  {k === 'subscription' && <CreditCard className="w-3.5 h-3.5" />}
                  {k === 'social' && <Globe className="w-3.5 h-3.5" />}
                  {k === 'integrations' && <Plug className="w-3.5 h-3.5" />}
                  <span>{label}</span>
                </button>
              ))}
          </div>
        </div>
      )}

      {tab === 'subscription' && (
        <CustomerSubscriptionPanel tenantId={tenant.id} lang={lang} onToast={onToast} />
      )}

      {tab === 'profile' && (
        <MyProfileSettingsPanel
          currentUser={currentUser || null}
          tenant={tenant}
          lang={lang}
          onToast={onToast}
          onUserUpdated={onUserUpdated}
          onRequireRelogin={onRequireRelogin}
        />
      )}

      {tab === 'snippets' && (
        <SnippetsSettingsPanel
          tenantId={tenant.id}
          lang={lang}
          canManage={Boolean(currentUser?.permissions?.includes('snippets:manage'))}
          onToast={onToast}
        />
      )}

      {tab === 'whatsapp' && session && (
        <div className="ar-surface rounded-xl p-6 space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-start gap-3.5">
              <div
                className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0"
                style={{
                  backgroundColor: session.status === 'Connected' ? 'var(--ar-success-soft)' : 'var(--ar-warning-soft)',
                  color: session.status === 'Connected' ? 'var(--ar-success)' : 'var(--ar-warning)',
                }}
              >
                <Smartphone className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-display font-semibold text-base" style={{ color: 'var(--ar-text)' }}>
                  {session.displayName}
                </h3>
                <div className="text-xs mt-0.5 flex flex-wrap items-center gap-2 font-mono tabular-nums" style={{ color: 'var(--ar-text-secondary)' }}>
                  <span
                    style={{
                      color:
                        session.connectionState === 'CONNECTED' || (!session.connectionState && session.status === 'Connected')
                          ? 'var(--ar-success)'
                          : session.connectionState === 'LOGGED_OUT' || session.connectionState === 'ERROR'
                            ? 'var(--ar-danger)'
                            : 'var(--ar-warning)',
                    }}
                  >
                    {session.connectionState || session.status}
                  </span>
                  <span>·</span>
                  <span>{session.phoneNumber}</span>
                  <span>·</span>
                  <span>{session.library}</span>
                  {session.authStateSource && (
                    <>
                      <span>·</span>
                      <span>
                        {session.hasStoredCreds === false
                          ? isAr
                            ? 'لا توجد بيانات ربط محفوظة'
                            : 'no saved creds'
                          : `${session.authStateSource}${typeof session.authKeysCount === 'number' ? ` (${session.authKeysCount} keys)` : ''}`}
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {session.canManageSession === false ? (
                <span
                  className="text-xs font-medium px-3 py-1.5 rounded-lg"
                  style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text-secondary)' }}
                >
                  {isAr ? 'جلسة مشتركة (تُدار بواسطة الأدمن)' : 'Shared session (managed by admin)'}
                </span>
              ) : (
                <>
                  {(session.status === 'Disconnected' || session.status === 'Authentication Failed') && (
                    <>
                      <button
                        type="button"
                        disabled={startingLiveWA}
                        onClick={async () => {
                          setStartingLiveWA(true);
                          try {
                            await onConnectWA(false);
                          } catch (err) {
                            const msg = err instanceof Error ? err.message : 'Failed to start live WhatsApp.';
                            onToast(msg, 'err');
                            if (/explicit|authenticated|reconnect/i.test(msg)) {
                              setConfirmForceResetWA(true);
                            }
                          } finally {
                            setStartingLiveWA(false);
                          }
                        }}
                        className="ar-btn-primary flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-60"
                      >
                        {startingLiveWA ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <QrCode className="w-3.5 h-3.5" />}
                        <span>{isAr ? 'بدء ربط واتساب حقيقي (QR)' : 'Start Live WhatsApp QR'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={startingLiveWA}
                        onClick={async () => {
                          setStartingLiveWA(true);
                          try {
                            await onReconnectWA();
                          } catch (err) {
                            onToast(err instanceof Error ? err.message : 'Reconnect failed.', 'err');
                          } finally {
                            setStartingLiveWA(false);
                          }
                        }}
                        className="ar-btn-secondary flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-60"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>{isAr ? 'إعادة الاتصال المحفوظ' : 'Reconnect Saved'}</span>
                      </button>
                      {confirmForceResetWA && (
                        <button
                          type="button"
                          disabled={startingLiveWA}
                          onClick={async () => {
                            setStartingLiveWA(true);
                            try {
                              await onConnectWA(true);
                              setConfirmForceResetWA(false);
                            } catch (err) {
                              onToast(err instanceof Error ? err.message : 'Reset failed.', 'err');
                            } finally {
                              setStartingLiveWA(false);
                            }
                          }}
                          className="ar-btn-secondary px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
                          style={{ color: 'var(--ar-danger)' }}
                        >
                          {isAr ? 'تأكيد استبدال الجلسة وQR جديد' : 'Confirm Replace Session & New QR'}
                        </button>
                      )}
                    </>
                  )}
                  {(session.status === 'Connecting' || session.status === 'Reconnecting' || session.status === 'QR Required') && (
                    <>
                      <button
                        type="button"
                        disabled={startingLiveWA}
                        onClick={async () => {
                          setStartingLiveWA(true);
                          try {
                            await onConnectWA(false);
                          } catch (err) {
                            onToast(err instanceof Error ? err.message : 'Failed to regenerate QR.', 'err');
                          } finally {
                            setStartingLiveWA(false);
                          }
                        }}
                        className="ar-btn-secondary flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-60"
                      >
                        {startingLiveWA ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                        <span>{isAr ? 'تحديث رمز QR' : 'Regenerate QR'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={onDisconnectWA}
                        className="ar-btn-secondary px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
                        style={{ color: 'var(--ar-danger)' }}
                      >
                        {isAr ? 'إلغاء الربط' : 'Cancel'}
                      </button>
                    </>
                  )}
                  {session.status === 'Connected' && (
                    <>
                      <button
                        type="button"
                        disabled={syncingWA}
                        onClick={async () => {
                          setSyncingWA(true);
                          try {
                            await onSyncHistoryWA();
                          } catch (err) {
                            onToast(err instanceof Error ? err.message : 'Failed to sync history.', 'err');
                          } finally {
                            setSyncingWA(false);
                          }
                        }}
                        className="ar-btn-primary flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-60"
                      >
                        {syncingWA ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                        <span>{isAr ? 'سحب كل الشاتات والجروبات' : 'Sync All Chats & Groups'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowImportModal(true)}
                        className="ar-btn-secondary flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
                      >
                        <Upload className="w-3.5 h-3.5" />
                        <span>{isAr ? 'استيراد سجل واتساب' : 'Import Export'}</span>
                      </button>
                      <button onClick={onReconnectWA} className="ar-btn-secondary flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium cursor-pointer">
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>{isAr ? 'إعادة الاتصال' : 'Reconnect'}</span>
                      </button>
                      {confirmDisconnectWA ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={async () => {
                              await onDisconnectWA();
                              setConfirmDisconnectWA(false);
                            }}
                            className="ar-btn-secondary px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
                            style={{ color: 'var(--ar-danger)' }}
                          >
                            {isAr ? 'تأكيد الفصل (مع حفظ الربط)' : 'Confirm Pause (Keep Credentials)'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDisconnectWA(false)}
                            className="ar-btn-secondary px-2.5 py-2 rounded-lg text-xs cursor-pointer"
                          >
                            {isAr ? 'تراجع' : 'Keep'}
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDisconnectWA(true)}
                          className="ar-btn-secondary px-3 py-2 rounded-lg text-xs font-medium cursor-pointer"
                          style={{ color: 'var(--ar-danger)' }}
                        >
                          {isAr ? 'فصل مؤقت (حفظ الربط)' : 'Disconnect (Keep Credentials)'}
                        </button>
                      )}
                    </>
                  )}
                </>
              )}
            </div>
          </div>

          <div
            className="px-4 py-3 rounded-xl border flex flex-wrap items-center justify-between gap-3 text-xs"
            style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)' }}
          >
            <div className="space-y-0.5">
              <div className="font-semibold" style={{ color: 'var(--ar-text)' }}>
                {isAr
                  ? 'جلسة واتساب واحدة فقط مشتركة لكل فريق الشركة'
                  : 'One Shared WhatsApp Session for This Entire Business'}
              </div>
              <div style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr
                  ? `بمجرد ربط هذا الرقم، يفتح جميع الأدمن المساعدين والمستخدمين داخل ${tenant.name} من نفس الجلسة مباشرة دون طلب QR أو جلسة جديدة.`
                  : `Once paired, every sub-admin & user in ${tenant.name} automatically opens and replies from this exact session — no second QR required.`}
              </div>
            </div>
            <div className="flex items-center gap-3 font-mono tabular-nums shrink-0" style={{ color: 'var(--ar-text-secondary)' }}>
              <span>
                {isAr ? 'المستخدمون:' : 'Sharing:'}{' '}
                <strong style={{ color: 'var(--ar-text)' }}>{session.sharedWithCount || 1}</strong>
              </span>
              {session.linkedByName && (
                <span>
                  {isAr ? 'بواسطة:' : 'Linked by:'}{' '}
                  <strong className="font-sans" style={{ color: 'var(--ar-text)' }}>
                    {session.linkedByName}
                  </strong>
                </span>
              )}
            </div>
          </div>

          {session.status === 'Connected' && session.isLiveSession && (
            <div
              className="px-4 py-2.5 rounded-lg text-xs flex items-center gap-2 border"
              style={{
                backgroundColor: 'var(--ar-success-soft)',
                borderColor: 'var(--ar-success)',
                color: 'var(--ar-success)',
              }}
            >
              <Check className="w-4 h-4 shrink-0" />
              <span>
                {liveConnected
                  ? isAr
                    ? 'متصل مباشرة بخوادم واتساب — الرسائل الواردة والصادرة والجروبات تتزامن الآن لحظياً.'
                    : 'Connected live to WhatsApp servers — inbound/outbound messages & groups sync in real time.'
                  : isAr
                    ? 'الجلسة الحية محفوظة وجاري متابعة الاتصال التلقائي.'
                    : 'Live session saved on server.'}
              </span>
            </div>
          )}

          {session.degradedReason && session.connectionState === 'DEGRADED' && (
            <div
              className="p-4 rounded-xl border flex items-start gap-3 text-xs"
              style={{
                backgroundColor: 'var(--ar-warning-soft, rgba(217,119,6,0.08))',
                borderColor: 'var(--ar-warning)',
                color: 'var(--ar-warning)',
              }}
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-semibold">
                  {isAr ? 'اتصال واتساب غير مستقر (Degraded)' : 'WhatsApp connection degraded'}
                </div>
                <div className="font-mono break-all opacity-90">{session.degradedReason}</div>
              </div>
            </div>
          )}

          {session.lastError && (
            <div
              className="p-4 rounded-xl border flex items-start gap-3 text-xs"
              style={{
                backgroundColor: 'var(--ar-danger-soft, rgba(220,38,38,0.08))',
                borderColor: 'var(--ar-danger)',
                color: 'var(--ar-danger)',
              }}
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-semibold">
                  {isAr ? 'تفاصيل الخطأ من اتصال واتساب المباشر' : 'Live WhatsApp connection error'}
                  {session.disconnectCategory ? ` (${session.disconnectCategory}${session.lastDisconnectCode ? ` · ${session.lastDisconnectCode}` : ''})` : ''}
                </div>
                <div className="font-mono break-all opacity-90">{session.lastError}</div>
              </div>
            </div>
          )}

          {(session.status === 'Connecting' || session.status === 'Reconnecting') && (
            <div
              className="p-6 rounded-xl flex flex-col sm:flex-row items-center gap-5 border"
              style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)' }}
            >
              <div className="w-16 h-16 rounded-xl bg-white/80 dark:bg-slate-900 flex items-center justify-center border shrink-0" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                <Loader2 className="w-7 h-7 animate-spin" style={{ color: 'var(--ar-primary-ink)' }} />
              </div>
              <div className="space-y-1 text-center sm:text-start">
                <h4 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'جاري الاتصال بسيرفرات واتساب وتوليد رمز QR حقيقي...' : 'Connecting to WhatsApp servers & generating live QR...'}
                </h4>
                <p className="text-xs leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr
                    ? 'يتم الآن فتح جلسة Baileys حقيقية مع واتساب ويب. سيظهر رمز QR القابل للمسح بالكاميرا تلقائياً خلال ثوانٍ.'
                    : 'Opening a real Baileys socket to WhatsApp Web. Your scannable QR code will appear automatically in a few seconds.'}
                </p>
              </div>
            </div>
          )}

          {session.status === 'QR Required' && (
            <div className="p-5 rounded-xl flex flex-col md:flex-row items-center gap-6 border" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)' }}>
              <div className="shrink-0 flex flex-col items-center gap-2">
                {session.qrImageDataUrl ? (
                  <>
                    <img
                      src={session.qrImageDataUrl}
                      alt="WhatsApp Live QR Code"
                      className="w-[220px] h-[220px] bg-white p-2 rounded-xl border border-slate-200 shadow-sm object-contain"
                    />
                    <span className="text-[11px] font-medium" style={{ color: 'var(--ar-success)' }}>
                      {isAr ? 'رمز QR حقيقي — امسحه بكاميرا واتساب' : 'Live QR — scan with WhatsApp app'}
                    </span>
                  </>
                ) : (
                  <div
                    className="w-[220px] h-[220px] rounded-xl border border-dashed flex flex-col items-center justify-center p-4 text-center gap-3 bg-white dark:bg-slate-900"
                    style={{ borderColor: 'var(--ar-border)' }}
                  >
                    <QrCode className="w-8 h-8" style={{ color: 'var(--ar-text-muted)' }} />
                    <span className="text-[11px] leading-relaxed" style={{ color: 'var(--ar-text-secondary)' }}>
                      {isAr
                        ? 'هذه الجلسة لم تولد رمز QR حقيقي بعد. اضغط بالأسفل لتوليد كود مباشر.'
                        : 'No live QR emitted yet. Click below to open a real WhatsApp session.'}
                    </span>
                    <button
                      type="button"
                      disabled={startingLiveWA}
                      onClick={async () => {
                        setStartingLiveWA(true);
                        try {
                          await onConnectWA();
                        } catch (err) {
                          onToast(err instanceof Error ? err.message : 'Failed to generate live QR.', 'err');
                        } finally {
                          setStartingLiveWA(false);
                        }
                      }}
                      className="ar-btn-primary px-3 py-1.5 rounded-lg text-[11px] font-medium cursor-pointer disabled:opacity-60"
                    >
                      {startingLiveWA ? (isAr ? 'جاري التوليد...' : 'Starting...') : isAr ? 'توليد رمز QR حقيقي' : 'Generate Live QR'}
                    </button>
                  </div>
                )}
              </div>

              <div className="space-y-4 max-w-lg flex-1">
                <div>
                  <h4 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                    {isAr ? 'الربط المباشر مع واتساب هاتفك' : 'Link Your Real WhatsApp Phone'}
                  </h4>
                  <ol className="text-xs leading-relaxed mt-2 space-y-1 list-decimal list-inside" style={{ color: 'var(--ar-text-secondary)' }}>
                    <li>{isAr ? 'افتح تطبيق واتساب على هاتفك' : 'Open WhatsApp on your phone'}</li>
                    <li>{isAr ? 'اذهب إلى الإعدادات ← الأجهزة المرتبطة ← ربط جهاز' : 'Go to Settings → Linked Devices → Link a Device'}</li>
                    <li>{isAr ? 'وجّه الكاميرا نحو رمز QR، وفور الربط سيتم سحب الجروبات والمحادثات تلقائياً' : 'Point your camera at the QR code; groups & chat history will sync automatically'}</li>
                  </ol>
                </div>

                <div className="pt-3 border-t space-y-2.5" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                  <div className="text-xs font-medium flex items-center gap-1.5" style={{ color: 'var(--ar-text)' }}>
                    <KeyRound className="w-3.5 h-3.5" style={{ color: 'var(--ar-primary-ink)' }} />
                    <span>{isAr ? 'أو الربط برقم الهاتف (كود من 8 أرقام)' : 'Or link with phone number (8-digit pairing code)'}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      value={pairPhone}
                      onChange={(e) => setPairPhone(e.target.value)}
                      dir="ltr"
                      className="ar-input rounded-lg px-3 py-2 text-xs font-mono w-48"
                      placeholder="201001234567"
                    />
                    <button
                      type="button"
                      disabled={requestingCode || !onRequestPairingCodeWA || !pairPhone.trim()}
                      onClick={async () => {
                        if (!onRequestPairingCodeWA) return;
                        setRequestingCode(true);
                        try {
                          await onRequestPairingCodeWA(pairPhone.trim());
                        } catch (err) {
                          onToast(err instanceof Error ? err.message : 'Failed to get pairing code.', 'err');
                        } finally {
                          setRequestingCode(false);
                        }
                      }}
                      className="ar-btn-secondary flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-60"
                    >
                      {requestingCode ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <KeyRound className="w-3.5 h-3.5" />}
                      <span>{isAr ? 'إظهار كود الربط' : 'Get Pairing Code'}</span>
                    </button>
                  </div>
                  {session.pairingCode && (
                    <div
                      className="p-3 rounded-lg border flex flex-wrap items-center justify-between gap-2"
                      style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-primary)' }}
                    >
                      <span className="text-xs" style={{ color: 'var(--ar-text-secondary)' }}>
                        {isAr ? 'أدخل الكود في هاتفك:' : 'Enter this code on your phone:'}
                      </span>
                      <span dir="ltr" className="text-lg font-mono font-bold tracking-[0.25em]" style={{ color: 'var(--ar-primary-ink)' }}>
                        {session.pairingCode}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {session.historySync && (
            <div className="p-4 rounded-xl border grid grid-cols-2 sm:grid-cols-5 gap-3" style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)' }}>
              <div>
                <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'شاتات خاص (Private)' : 'Private Chats Synced'}
                </div>
                <div className="text-sm font-mono font-semibold tabular-nums mt-0.5" style={{ color: 'var(--ar-text)' }}>
                  {session.historySync.privateChatsSynced}
                </div>
              </div>
              <div>
                <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'جروبات (Groups)' : 'Group Chats Synced'}
                </div>
                <div className="text-sm font-mono font-semibold tabular-nums mt-0.5" style={{ color: 'var(--ar-text)' }}>
                  {session.historySync.groupChatsSynced}
                </div>
              </div>
              <div>
                <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'إجمالي الرسائل المسحوبة' : 'Messages Pulled'}
                </div>
                <div className="text-sm font-mono font-semibold tabular-nums mt-0.5" style={{ color: 'var(--ar-primary-ink)' }}>
                  {session.historySync.messagesSynced}
                </div>
              </div>
              <div>
                <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'جهات اتصال مسجّلة' : 'Contacts Registered'}
                </div>
                <div className="text-sm font-mono font-semibold tabular-nums mt-0.5" style={{ color: 'var(--ar-text)' }}>
                  {session.historySync.contactsCreated}
                </div>
              </div>
              <div>
                <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'آخر مزامنة' : 'Last Synced'}
                </div>
                <div className="text-xs font-mono tabular-nums mt-1" style={{ color: 'var(--ar-text)' }}>
                  {session.historySync.lastSyncedAt ? formatRelativeTime(session.historySync.lastSyncedAt) : '—'}
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-4 border-t" style={{ borderColor: 'var(--ar-border-subtle)' }}>
            <div>
              <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'معرف العزل' : 'Worker Isolation ID'}</div>
              <div className="text-xs font-mono mt-1 truncate" style={{ color: 'var(--ar-text)' }}>{session.workerId}</div>
            </div>
            <div>
              <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'تشفير الجلسة' : 'Auth Encryption'}</div>
              <div
                className="text-xs mt-1 flex items-center gap-1"
                style={{
                  color: session.hasStoredCreds === false ? 'var(--ar-warning)' : 'var(--ar-success)',
                }}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>
                  {session.hasStoredCreds === false
                    ? isAr
                      ? 'لا توجد بيانات محفوظة'
                      : 'No saved credentials'
                    : session.credentialsEncrypted
                      ? isAr
                        ? 'مشفّر'
                        : 'Encrypted'
                      : 'Standard'}
                </span>
              </div>
            </div>
            <div>
              <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'رسائل اليوم' : 'Messages Today'}</div>
              <div className="text-xs font-mono tabular-nums mt-1" style={{ color: 'var(--ar-text)' }}>{session.messagesToday}</div>
            </div>
            <div>
              <div className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>{isAr ? 'آخر ظهور' : 'Last Seen'}</div>
              <div className="text-xs font-mono tabular-nums mt-1" style={{ color: 'var(--ar-text)' }}>{formatRelativeTime(session.lastSeenAt)}</div>
            </div>
          </div>
        </div>
      )}

      {tab === 'company' && (
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!isBusinessAdmin) return;
            try {
              await onUpdateTenant({
                name: companyName,
                industry,
                timezone,
                currency,
                contactEmail,
                contactPhone,
                website,
                address,
                description,
              });
            } catch (err) {
              onToast(
                err instanceof Error ? err.message : isAr ? 'تعذر حفظ بيانات البزنس.' : 'Failed to update business profile.',
                'err'
              );
            }
          }}
          className="ar-surface rounded-xl p-6 max-w-2xl space-y-4"
        >
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h3 className="font-display font-semibold text-base" style={{ color: 'var(--ar-text)' }}>
              {isAr ? 'ملف البزنس' : 'Business Profile'}
            </h3>
            {!isBusinessAdmin && (
              <span
                className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-lg border"
                style={{
                  backgroundColor: 'var(--ar-warning-soft)',
                  borderColor: 'var(--ar-border)',
                  color: 'var(--ar-warning)',
                }}
              >
                <Lock className="w-3.5 h-3.5" />
                {isAr ? 'للقراءة فقط — محصور على أدمن البزنس' : 'Read-Only — Business Admin Only'}
              </span>
            )}
          </div>

          {!isBusinessAdmin && (
            <div
              className="rounded-lg p-3 border flex items-start gap-2.5 text-xs"
              style={{
                backgroundColor: 'var(--ar-surface-muted)',
                borderColor: 'var(--ar-border)',
                color: 'var(--ar-text-secondary)',
              }}
            >
              <Lock className="w-4 h-4 shrink-0 mt-0.5" style={{ color: 'var(--ar-warning)' }} />
              <span>
                {isAr
                  ? 'تعديل بيانات حسابات الشركات الأخرى محصور حصرياً على أدمن البزنس المعيّن لكل شركة فقط، بينما يدير الأونر شركة الأونر الرئيسية الخاصة به بالكامل.'
                  : 'Modifying client business profile data is strictly restricted to that workspace’s Business Admin. The Owner has full admin control over the Owner company workspace.'}
              </span>
            </div>
          )}

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr ? 'اسم الشركة / البزنس' : 'Business Name'}
              </label>
              <input
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                disabled={!isBusinessAdmin}
                className="ar-input w-full rounded-lg px-3 py-2 text-sm disabled:opacity-60"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr ? 'النشاط' : 'Industry'}
                </label>
                <input
                  value={industry}
                  onChange={(e) => setIndustry(e.target.value)}
                  disabled={!isBusinessAdmin}
                  className="ar-input w-full rounded-lg px-3 py-2 text-sm disabled:opacity-60"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr ? 'المنطقة الزمنية' : 'Timezone'}
                </label>
                <select
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  disabled={!isBusinessAdmin}
                  className="ar-input w-full rounded-lg px-3 py-2 text-sm disabled:opacity-60"
                >
                  <option>Africa/Cairo</option>
                  <option>Asia/Riyadh</option>
                  <option>Asia/Dubai</option>
                  <option>UTC</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr ? 'العملة' : 'Currency'}
                </label>
                <select
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                  disabled={!isBusinessAdmin}
                  className="ar-input w-full rounded-lg px-3 py-2 text-sm disabled:opacity-60"
                >
                  <option value="EGP">EGP</option>
                  <option value="SAR">SAR</option>
                  <option value="AED">AED</option>
                  <option value="USD">USD</option>
                  <option value="EUR">EUR</option>
                </select>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr ? 'البريد الرسمي للبزنس' : 'Business Email'}
                </label>
                <input
                  type="email"
                  value={contactEmail}
                  onChange={(e) => setContactEmail(e.target.value)}
                  disabled={!isBusinessAdmin}
                  dir="ltr"
                  className="ar-input w-full rounded-lg px-3 py-2 text-sm text-start disabled:opacity-60"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr ? 'هاتف البزنس' : 'Business Phone'}
                </label>
                <input
                  value={contactPhone}
                  onChange={(e) => setContactPhone(e.target.value)}
                  disabled={!isBusinessAdmin}
                  dir="ltr"
                  className="ar-input w-full rounded-lg px-3 py-2 text-sm text-start disabled:opacity-60"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr ? 'الموقع الإلكتروني' : 'Website'}
                </label>
                <input
                  value={website}
                  onChange={(e) => setWebsite(e.target.value)}
                  disabled={!isBusinessAdmin}
                  dir="ltr"
                  className="ar-input w-full rounded-lg px-3 py-2 text-sm text-start disabled:opacity-60"
                />
              </div>
              <div>
                <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                  {isAr ? 'العنوان' : 'Address'}
                </label>
                <input
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  disabled={!isBusinessAdmin}
                  className="ar-input w-full rounded-lg px-3 py-2 text-sm disabled:opacity-60"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                {isAr ? 'وصف البزنس' : 'Description'}
              </label>
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                disabled={!isBusinessAdmin}
                className="ar-input w-full rounded-lg px-3 py-2 text-sm disabled:opacity-60"
              />
            </div>
          </div>
          {isBusinessAdmin && (
            <div className="pt-2">
              <button type="submit" className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer">
                {isAr ? 'حفظ بيانات البزنس' : 'Save Business Profile'}
              </button>
            </div>
          )}
        </form>
      )}

      {tab === 'team' && (
        <TeamManagementPanel
          currentUser={currentUser || null}
          tenant={tenant}
          users={users}
          lang={lang}
          onToast={onToast}
          onDeleteUser={onDeleteUser}
          onReloadWorkspace={onReloadWorkspace}
        />
      )}

      {tab === 'schema' && (
        <div className="space-y-6">
          {/* Tags & Custom Fields */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="ar-surface rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? `التاجات (${tags.length})` : `Tags (${tags.length})`}
                </h3>
                <span className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>{tenant.name}</span>
              </div>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newTagName.trim()) return;
                  await onCreateTag(newTagName.trim(), newTagColor);
                  setNewTagName('');
                }}
                className="flex gap-2"
              >
                <input
                  value={newTagName}
                  onChange={(e) => setNewTagName(e.target.value)}
                  placeholder={isAr ? 'اسم التاج الجديد' : 'New tag name'}
                  className="ar-input flex-1 rounded-lg px-3 py-1.5 text-xs"
                />
                <input
                  type="color"
                  value={newTagColor}
                  onChange={(e) => setNewTagColor(e.target.value)}
                  className="w-9 h-8 rounded border cursor-pointer"
                  style={{ borderColor: 'var(--ar-border)' }}
                />
                <button type="submit" className="ar-btn-primary px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer flex items-center gap-1">
                  <Plus className="w-3.5 h-3.5" /> {isAr ? 'إضافة' : 'Add'}
                </button>
              </form>
              <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                {tags.map((tag) => (
                  <div key={tag.id} className="flex items-center justify-between py-2.5 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: tag.color }} />
                      <span className="font-medium" style={{ color: 'var(--ar-text)' }}>{tag.name}</span>
                    </div>
                    <button
                      onClick={() => onDeleteTag(tag.id)}
                      className="p-1 opacity-60 hover:opacity-100 cursor-pointer"
                      style={{ color: 'var(--ar-danger)' }}
                      aria-label="Delete tag"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
                {tags.length === 0 && (
                  <div className="py-5 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr ? 'لا توجد تاجات بعد.' : 'No tags created yet.'}
                  </div>
                )}
              </div>
            </div>

            <div className="ar-surface rounded-xl p-5 space-y-4">
              <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                {isAr ? `الحقول المخصصة (${customFields.length})` : `Custom Fields (${customFields.length})`}
              </h3>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newFieldName.trim()) return;
                  await onCreateCustomField({ name: newFieldName.trim(), fieldType: newFieldType, entityType: 'contact' });
                  setNewFieldName('');
                }}
                className="flex gap-2"
              >
                <input
                  value={newFieldName}
                  onChange={(e) => setNewFieldName(e.target.value)}
                  placeholder={isAr ? 'اسم الحقل (مثل: الميزانية)' : 'Field label (e.g. Budget)'}
                  className="ar-input flex-1 rounded-lg px-3 py-1.5 text-xs"
                />
                <select
                  value={newFieldType}
                  onChange={(e) => setNewFieldType(e.target.value as CustomFieldType)}
                  className="ar-input rounded-lg px-2 py-1.5 text-xs"
                >
                  <option value="text">Text</option>
                  <option value="number">Number</option>
                  <option value="date">Date</option>
                  <option value="url">URL</option>
                </select>
                <button type="submit" className="ar-btn-primary px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer flex items-center gap-1">
                  <Plus className="w-3.5 h-3.5" /> {isAr ? 'إضافة' : 'Add'}
                </button>
              </form>
              <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                {customFields.map((f) => (
                  <div key={f.id} className="flex items-center justify-between py-2.5 text-xs">
                    <div>
                      <div className="font-medium" style={{ color: 'var(--ar-text)' }}>{f.name}</div>
                      <div className="font-mono text-[10px]" style={{ color: 'var(--ar-text-muted)' }}>{f.key}</div>
                    </div>
                    <span className="text-[11px]" style={{ color: 'var(--ar-text-secondary)' }}>{f.fieldType}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Pipelines & Stages Management */}
          <div className="ar-surface rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'البايب لاين ومراحل المبيعات (Steps)' : 'Pipelines & Stages'}
                </h3>
                <p className="text-[11px] mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'أضف مراحل جديدة، عدّل الاسم ونسبة الإغلاق، أو غيّر الترتيب لهذا الحساب.'
                    : 'Add new stages, edit names and win probabilities, or reorder steps for this company account.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowNewPipeline((v) => !v)}
                className="ar-btn-secondary flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{isAr ? 'بايب لاين جديد' : 'New Pipeline'}</span>
              </button>
            </div>

            {showNewPipeline && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newPipelineName.trim()) return;
                  const created = await onCreatePipeline(newPipelineName.trim());
                  setActivePipelineId(created.id);
                  setNewPipelineName('');
                  setShowNewPipeline(false);
                }}
                className="flex flex-wrap gap-2 p-3 rounded-lg border"
                style={{ backgroundColor: 'var(--ar-surface-muted)', borderColor: 'var(--ar-border-subtle)' }}
              >
                <input
                  value={newPipelineName}
                  onChange={(e) => setNewPipelineName(e.target.value)}
                  placeholder={isAr ? 'اسم البايب لاين (مثل: مبيعات الشركات)' : 'Pipeline name (e.g. Enterprise Sales)'}
                  className="ar-input flex-1 min-w-[200px] rounded-lg px-3 py-1.5 text-xs"
                />
                <button type="submit" className="ar-btn-primary px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer">
                  {isAr ? 'إنشاء' : 'Create'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowNewPipeline(false)}
                  className="ar-btn-secondary px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                >
                  {isAr ? 'إلغاء' : 'Cancel'}
                </button>
              </form>
            )}

            {pipelines.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg w-fit" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
                {pipelines.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setActivePipelineId(p.id)}
                    className="px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer"
                    style={
                      p.id === activePipeline?.id
                        ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' }
                        : { color: 'var(--ar-text-muted)' }
                    }
                  >
                    {p.name} ({p.stages.length})
                  </button>
                ))}
              </div>
            )}

            {activePipeline && (
              <>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!newStageName.trim()) return;
                    await onAddPipelineStage(activePipeline.id, {
                      name: newStageName.trim(),
                      probability: Math.max(0, Math.min(100, Number(newStageProb) || 0)),
                    });
                    setNewStageName('');
                    setNewStageProb('50');
                  }}
                  className="flex flex-wrap gap-2"
                >
                  <input
                    value={newStageName}
                    onChange={(e) => setNewStageName(e.target.value)}
                    placeholder={isAr ? 'اسم المرحلة الجديدة (مثل: تفاوض السعر)' : 'New stage name (e.g. Negotiation)'}
                    className="ar-input flex-1 min-w-[180px] rounded-lg px-3 py-1.5 text-xs"
                  />
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>%</span>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={newStageProb}
                      onChange={(e) => setNewStageProb(e.target.value)}
                      className="ar-input w-20 rounded-lg px-2.5 py-1.5 text-xs font-mono tabular-nums"
                      aria-label="Stage probability"
                    />
                  </div>
                  <button type="submit" className="ar-btn-primary px-3.5 py-1.5 rounded-lg text-xs font-medium cursor-pointer flex items-center gap-1">
                    <Plus className="w-3.5 h-3.5" /> {isAr ? 'إضافة مرحلة' : 'Add Stage'}
                  </button>
                </form>

                <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                  {activePipeline.stages.map((st, idx) => {
                    const count = opportunities.filter(
                      (o) => o.pipelineId === activePipeline.id && o.stageId === st.id
                    ).length;
                    const isEditing = editingStageId === st.id;
                    return (
                      <div key={st.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <span className="w-6 text-center font-mono text-[11px] tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                            {idx + 1}.
                          </span>
                          {isEditing ? (
                            <div className="flex flex-wrap items-center gap-2 flex-1">
                              <input
                                value={editStageName}
                                onChange={(e) => setEditStageName(e.target.value)}
                                className="ar-input rounded-md px-2.5 py-1 text-xs flex-1 min-w-[140px]"
                              />
                              <input
                                type="number"
                                min={0}
                                max={100}
                                value={editStageProb}
                                onChange={(e) => setEditStageProb(e.target.value)}
                                className="ar-input rounded-md px-2 py-1 text-xs w-16 font-mono tabular-nums"
                              />
                              <button
                                type="button"
                                onClick={async () => {
                                  await onUpdatePipelineStage(activePipeline.id, st.id, {
                                    name: editStageName,
                                    probability: Number(editStageProb),
                                  });
                                  setEditingStageId(null);
                                }}
                                className="ar-btn-primary px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer"
                              >
                                {isAr ? 'حفظ' : 'Save'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingStageId(null)}
                                className="ar-btn-secondary px-2 py-1 rounded-md text-[11px] cursor-pointer"
                              >
                                {isAr ? 'إلغاء' : 'Cancel'}
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingStageId(st.id);
                                setEditStageName(st.name);
                                setEditStageProb(String(st.probability));
                              }}
                              className="flex flex-wrap items-center gap-2 text-start cursor-pointer hover:underline"
                            >
                              <span className="font-medium" style={{ color: 'var(--ar-text)' }}>{st.name}</span>
                              <span className="font-mono text-[11px] tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                                {st.probability}% · {count} {isAr ? 'فرصة' : 'deals'}
                              </span>
                            </button>
                          )}
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => onUpdatePipelineStage(activePipeline.id, st.id, { direction: 'up' })}
                            className="p-1 rounded disabled:opacity-30 cursor-pointer"
                            style={{ color: 'var(--ar-text-secondary)' }}
                            aria-label="Move stage up"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === activePipeline.stages.length - 1}
                            onClick={() => onUpdatePipelineStage(activePipeline.id, st.id, { direction: 'down' })}
                            className="p-1 rounded disabled:opacity-30 cursor-pointer"
                            style={{ color: 'var(--ar-text-secondary)' }}
                            aria-label="Move stage down"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            disabled={activePipeline.stages.length <= 1}
                            onClick={async () => {
                              try {
                                await onDeletePipelineStage(activePipeline.id, st.id);
                              } catch (err) {
                                onToast(err instanceof Error ? err.message : 'Cannot delete stage.', 'err');
                              }
                            }}
                            className="p-1 rounded disabled:opacity-30 cursor-pointer"
                            style={{ color: 'var(--ar-danger)' }}
                            aria-label="Delete stage"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {/* Opportunities List & Quick Add */}
          <div className="ar-surface rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b flex flex-wrap items-center justify-between gap-2" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              <div>
                <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? `الفرص البيعية (${opportunities.length})` : `Opportunities (${opportunities.length})`}
                </h3>
                <div className="text-[11px] font-mono tabular-nums mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                  {formatCurrency(
                    opportunities.reduce((s, o) => s + o.value, 0),
                    tenant.currency
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => openQuickAdd('opportunity', tenant)}
                className="ar-btn-primary flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{isAr ? 'إضافة فرصة' : 'Add Opportunity'}</span>
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b text-[11px] font-medium" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}>
                    <th className="text-start px-5 py-2.5 font-medium">{isAr ? 'الفرصة' : 'Title'}</th>
                    <th className="text-start px-4 py-2.5 font-medium">{isAr ? 'جهة الاتصال' : 'Contact'}</th>
                    <th className="text-start px-4 py-2.5 font-medium">{isAr ? 'المرحلة' : 'Stage'}</th>
                    <th className="text-end px-4 py-2.5 font-medium">{isAr ? 'القيمة' : 'Value'}</th>
                    <th className="text-end px-5 py-2.5 font-medium" />
                  </tr>
                </thead>
                <tbody className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                  {opportunities.map((opp) => {
                    const contact = contacts.find((c) => c.id === opp.contactId);
                    const pipe = pipelines.find((p) => p.id === opp.pipelineId);
                    return (
                      <tr key={opp.id}>
                        <td className="px-5 py-2.5 font-medium" style={{ color: 'var(--ar-text)' }}>{opp.title}</td>
                        <td className="px-4 py-2.5" style={{ color: 'var(--ar-text-secondary)' }}>{contact?.name || '—'}</td>
                        <td className="px-4 py-2.5">
                          {pipe ? (
                            <select
                              value={opp.stageId}
                              onChange={(e) => {
                                const nextStage = pipe.stages.find((s) => s.id === e.target.value);
                                const isWon = nextStage?.probability === 100;
                                onUpdateOpportunity(opp.id, {
                                  stageId: e.target.value,
                                  status: isWon ? 'won' : 'open',
                                });
                              }}
                              className="ar-input rounded-md px-2 py-1 text-[11px] cursor-pointer"
                            >
                              {pipe.stages.map((st) => (
                                <option key={st.id} value={st.id}>{st.name}</option>
                              ))}
                            </select>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-end font-mono tabular-nums" style={{ color: 'var(--ar-text)' }}>
                          {formatCurrency(opp.value, tenant.currency)}
                        </td>
                        <td className="px-5 py-2.5 text-end">
                          <button
                            type="button"
                            onClick={() => onDeleteOpportunity(opp.id)}
                            className="p-1 opacity-60 hover:opacity-100 cursor-pointer"
                            style={{ color: 'var(--ar-danger)' }}
                            aria-label="Delete opportunity"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {opportunities.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-5 py-6 text-center" style={{ color: 'var(--ar-text-muted)' }}>
                        {isAr ? 'لا توجد فرص بيعية لهذا الحساب بعد.' : 'No opportunities added for this workspace yet.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'social' && (
        <SocialMediaSettingsPanel
          tenantId={tenant.id}
          lang={lang}
          onToast={onToast}
          onOpenSocialWorkspace={onOpenSocialWorkspace}
        />
      )}

      {tab === 'integrations' && (() => {
        const effectiveIntegrationsSubTab: 'ghl' | 'social' | 'google' =
          integrationsSubTab === 'ghl' && !isPlatformScope
            ? 'google'
            : integrationsSubTab === 'social' && !canSeeBusinessMgmt
              ? 'google'
              : integrationsSubTab;
        return (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg w-fit" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
              <button
                type="button"
                onClick={() => setIntegrationsSubTab('google')}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap cursor-pointer"
                style={{
                  backgroundColor: effectiveIntegrationsSubTab === 'google' ? 'var(--ar-surface)' : 'transparent',
                  color: effectiveIntegrationsSubTab === 'google' ? 'var(--ar-text)' : 'var(--ar-text-secondary)',
                }}
              >
                <Mail className="w-3.5 h-3.5" style={{ color: effectiveIntegrationsSubTab === 'google' ? 'var(--ar-primary)' : 'var(--ar-text-muted)' }} />
                <span>{isAr ? 'حساب Google الموحّد' : 'Google Account'}</span>
              </button>
              {canSeeBusinessMgmt && (
                <button
                  type="button"
                  onClick={() => setIntegrationsSubTab('social')}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap cursor-pointer"
                  style={{
                    backgroundColor: effectiveIntegrationsSubTab === 'social' ? 'var(--ar-surface)' : 'transparent',
                    color: effectiveIntegrationsSubTab === 'social' ? 'var(--ar-text)' : 'var(--ar-text-secondary)',
                  }}
                >
                  <Globe className="w-3.5 h-3.5" style={{ color: effectiveIntegrationsSubTab === 'social' ? 'var(--ar-primary)' : 'var(--ar-text-muted)' }} />
                  <span>{isAr ? 'السوشيال ميديا وYouTube' : 'Social Media & YouTube'}</span>
                </button>
              )}
              {isPlatformScope && (
                <button
                  type="button"
                  onClick={() => setIntegrationsSubTab('ghl')}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap cursor-pointer"
                  style={{
                    backgroundColor: effectiveIntegrationsSubTab === 'ghl' ? 'var(--ar-surface)' : 'transparent',
                    color: effectiveIntegrationsSubTab === 'ghl' ? 'var(--ar-text)' : 'var(--ar-text-secondary)',
                  }}
                >
                  <Plug className="w-3.5 h-3.5" style={{ color: effectiveIntegrationsSubTab === 'ghl' ? 'var(--ar-primary)' : 'var(--ar-text-muted)' }} />
                  <span>GoHighLevel</span>
                </button>
              )}
            </div>
            {effectiveIntegrationsSubTab === 'ghl' ? (
              <GoHighLevelSettingsPanel
                tenantId={tenant.id}
                lang={lang}
                initialLocationId={initialGhlLocationId}
                onToast={onToast}
              />
            ) : effectiveIntegrationsSubTab === 'social' ? (
              <SocialMediaSettingsPanel
                tenantId={tenant.id}
                lang={lang}
                onToast={onToast}
                onOpenSocialWorkspace={onOpenSocialWorkspace}
              />
            ) : (
              <GoogleWorkspaceSettingsPanel
                tenantId={tenant.id}
                lang={lang}
                onToast={onToast}
                onContactsImported={onReloadWorkspace}
                onOpenYouTubeSettings={canSeeBusinessMgmt ? () => setIntegrationsSubTab('social') : undefined}
              />
            )}
          </div>
        );
      })()}

      {tab === 'ai' && (
        <AISettingsPanel
          tenant={tenant}
          providers={aiProviders}
          agents={aiAgents}
          knowledgeDocs={knowledgeDocs}
          lang={lang}
          onJumpToPlans={() =>
            isOwnerTier && onOpenPlatformSubscriptions
              ? onOpenPlatformSubscriptions()
              : setTab('subscription')
          }
          onCreateProvider={onCreateAIProvider}
          onDeleteProvider={onDeleteAIProvider}
          onCreateAgent={onCreateAgent}
          onUpdateAgent={onUpdateAgent}
          onDeleteAgent={onDeleteAgent}
          onCreateDoc={onCreateDoc}
          onDeleteDoc={onDeleteDoc}
          onToast={onToast}
        />
      )}

      {tab === 'platform' && (
        <div className="space-y-6">
          {usage && (
            <div className="ar-surface rounded-xl p-5 grid grid-cols-2 lg:grid-cols-4 gap-4">
              {[
                [isAr ? 'أعضاء الفريق' : 'Team Users', usage.usersCount, usage.usersLimit],
                [isAr ? 'جهات الاتصال' : 'Contacts', usage.contactsCount, usage.contactsLimit],
                [isAr ? 'طلبات الذكاء' : 'AI Requests', usage.aiRequestsThisMonth, usage.aiRequestsLimit],
                [isAr ? 'الأتمتة النشطة' : 'Active Workflows', usage.activeWorkflows, usage.workflowsLimit],
              ].map(([label, cur, lim]) => {
                const pct = Math.min(100, Math.round((Number(cur) / Math.max(Number(lim), 1)) * 100));
                return (
                  <div key={String(label)}>
                    <div className="text-xs" style={{ color: 'var(--ar-text-muted)' }}>{label}</div>
                    <div className="font-mono text-sm font-semibold tabular-nums mt-1" style={{ color: 'var(--ar-text)' }}>
                      {Number(cur).toLocaleString()} / {Number(lim).toLocaleString()}
                    </div>
                    <div className="h-1.5 rounded-full overflow-hidden mt-2" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
                      <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: 'var(--ar-primary)' }} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="ar-surface rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display font-semibold text-sm" style={{ color: 'var(--ar-text)' }}>
                {isAr ? 'حسابات الشركات (مساحات العمل المعزولة)' : 'Platform Tenants (Isolated Workspaces)'}
              </h3>
              {isOwnerTier && onOpenPlatformSubscriptions && (
                <button
                  type="button"
                  onClick={onOpenPlatformSubscriptions}
                  className="ar-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer"
                >
                  <CreditCard className="w-3.5 h-3.5" />
                  <span>{isAr ? 'إدارة الاشتراكات والباقات' : 'Manage Subscriptions'}</span>
                </button>
              )}
            </div>
            <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
              {tenants.map((ten) => {
                const spec = getSubscriptionPlanSpec(ten.plan, ten.aiActionLimit);
                const limit = getPlanActionLimit(ten.plan, ten.aiActionLimit);
                return (
                <div key={ten.id} className="flex flex-wrap items-center justify-between py-3 gap-3">
                  <div>
                    <div className="font-medium text-sm" style={{ color: 'var(--ar-text)' }}>{ten.name}</div>
                    <div className="text-xs tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                      {ten.industry} · {isAr ? `${limit} إجراء ذكاء` : `${limit} AI actions`} · {ten.status}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-semibold tabular-nums"
                      style={{ backgroundColor: 'var(--ar-surface-muted)', color: 'var(--ar-text)' }}
                    >
                      {spec.name} ({limit} AI)
                    </span>
                    <div className="relative">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setRowMenuTenantId((prev) => (prev === ten.id ? null : ten.id));
                        }}
                        className="ar-btn-secondary flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs font-medium cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{isAr ? 'إضافة' : 'Add'}</span>
                      </button>

                      {rowMenuTenantId === ten.id && (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="absolute end-0 mt-1.5 w-52 rounded-xl border p-1.5 z-40 shadow-lg"
                          style={{ backgroundColor: 'var(--ar-surface)', borderColor: 'var(--ar-border)' }}
                        >
                          <button
                            type="button"
                            onClick={() => openQuickAdd('tag', ten)}
                            className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs cursor-pointer text-start"
                            style={{ color: 'var(--ar-text)' }}
                          >
                            <TagIcon className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ar-primary)' }} />
                            <span>{isAr ? 'تاج جديد' : 'New Tag'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openQuickAdd('opportunity', ten)}
                            className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs cursor-pointer text-start"
                            style={{ color: 'var(--ar-text)' }}
                          >
                            <Briefcase className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ar-primary)' }} />
                            <span>{isAr ? 'فرصة بيعية' : 'New Opportunity'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openQuickAdd('stage', ten)}
                            className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs cursor-pointer text-start"
                            style={{ color: 'var(--ar-text)' }}
                          >
                            <GitBranch className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--ar-primary)' }} />
                            <span>{isAr ? 'مرحلة بايب لاين' : 'New Pipeline Stage'}</span>
                          </button>
                        </div>
                      )}
                    </div>

                    <button
                      onClick={() => onSelectTenant(ten.id)}
                      className={
                        ten.id === tenant.id
                          ? 'ar-btn-primary px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer'
                          : 'ar-btn-secondary px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer'
                      }
                    >
                      {ten.id === tenant.id
                        ? isAr ? 'الشركة النشطة' : 'Active Workspace'
                        : isAr ? 'تبديل' : 'Switch Tenant'}
                    </button>

                    {isRootOwner && (
                      <>
                        <button
                          type="button"
                          disabled={archivingTenantId === ten.id}
                          onClick={async () => {
                            setArchivingTenantId(ten.id);
                            try {
                              const res = await api.archiveTenant(ten.id);
                              setArchives((prev) => [res.archive, ...prev]);
                              onToast(
                                isAr
                                  ? `تم حفظ نسخة كاملة من بيانات "${ten.name}" على السيرفر.`
                                  : `Archived full data for "${ten.name}" on server.`
                              );
                            } catch (err) {
                              onToast(
                                err instanceof Error
                                  ? err.message
                                  : isAr ? 'فشل حفظ النسخة.' : 'Failed to archive business.',
                                'err'
                              );
                            } finally {
                              setArchivingTenantId(null);
                            }
                          }}
                          title={isAr ? 'حفظ نسخة كاملة من بيانات البزنس على السيرفر' : 'Archive full business data on server'}
                          className="ar-btn-secondary inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs font-medium cursor-pointer disabled:opacity-50"
                        >
                          {archivingTenantId === ten.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Archive className="w-3.5 h-3.5" />
                          )}
                          <span>{isAr ? 'أرشفة البيانات' : 'Archive Data'}</span>
                        </button>

                        <button
                          type="button"
                          disabled={tenants.length <= 1}
                          onClick={() => {
                            setArchiveBeforeDelete(true);
                            setDeleteTenantModal(ten);
                          }}
                          title={
                            tenants.length <= 1
                              ? isAr
                                ? 'لا يمكن حذف آخر بزنس بروفايل متبقي'
                                : 'Cannot delete the last remaining business profile'
                              : isAr
                                ? 'حذف البزنس بروفايل بالكامل (للأونر فقط)'
                                : 'Delete business profile (Owner only)'
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-xs font-medium border cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                          style={{
                            borderColor: 'var(--ar-danger)',
                            color: 'var(--ar-danger)',
                            backgroundColor: 'var(--ar-danger-soft)',
                          }}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>{isAr ? 'حذف' : 'Delete'}</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
                );
              })}
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newTenantName.trim()) return;
                await onCreateTenant({ name: newTenantName.trim(), industry: newTenantIndustry.trim() });
                setNewTenantName('');
                setNewTenantIndustry('');
              }}
              className="pt-4 border-t grid grid-cols-1 sm:grid-cols-3 gap-2"
              style={{ borderColor: 'var(--ar-border-subtle)' }}
            >
              <input
                value={newTenantName}
                onChange={(e) => setNewTenantName(e.target.value)}
                placeholder={isAr ? 'اسم شركة جديدة' : 'New company name'}
                className="ar-input rounded-lg px-3 py-2 text-xs"
              />
              <input
                value={newTenantIndustry}
                onChange={(e) => setNewTenantIndustry(e.target.value)}
                placeholder={isAr ? 'النشاط' : 'Industry'}
                className="ar-input rounded-lg px-3 py-2 text-xs"
              />
              <button type="submit" className="ar-btn-primary rounded-lg px-3 py-2 text-xs font-medium cursor-pointer">
                {isAr ? 'إنشاء حساب شركة جديد' : 'Create Isolated Tenant'}
              </button>
            </form>
          </div>

          {isRootOwner && (
            <div className="ar-surface rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-display font-semibold text-sm flex items-center gap-2" style={{ color: 'var(--ar-text)' }}>
                    <Archive className="w-4 h-4" style={{ color: 'var(--ar-primary)' }} />
                    <span>
                      {isAr
                        ? 'أرشيف بيانات البزنس المحفوظة على السيرفر (للأونر فقط)'
                        : 'Saved Server Business Archives (Owner Only)'}
                    </span>
                  </h3>
                  <p className="text-xs mt-1" style={{ color: 'var(--ar-text-muted)' }}>
                    {isAr
                      ? 'يمكنك سحب وتحميل البيانات الكاملة لأي بزنس محفوظة على السيرفر في أي وقت بصيغة JSON.'
                      : 'Download complete sanitized business data snapshots stored on the server anytime as JSON.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={refreshArchives}
                  disabled={archivesLoading}
                  className="ar-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${archivesLoading ? 'animate-spin' : ''}`} />
                  <span>{isAr ? 'تحديث' : 'Refresh'}</span>
                </button>
              </div>

              {archivesLoading && archives.length === 0 ? (
                <div className="py-6 flex items-center justify-center gap-2 text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{isAr ? 'جاري تحميل الأرشيفات...' : 'Loading archives...'}</span>
                </div>
              ) : archives.length === 0 ? (
                <div
                  className="rounded-lg border border-dashed p-6 text-center text-xs"
                  style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}
                >
                  {isAr
                    ? 'لا توجد نسخ محفوظة بعد. اضغط "أرشفة البيانات" بجانب أي بزنس لحفظ نسخة كاملة على السيرفر.'
                    : 'No saved archives yet. Click "Archive Data" next to any business to store a full snapshot on the server.'}
                </div>
              ) : (
                <div className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                  {archives.map((arch) => (
                    <div key={arch.id} className="flex flex-wrap items-center justify-between py-3 gap-3">
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-sm" style={{ color: 'var(--ar-text)' }}>
                            {arch.tenantName}
                          </span>
                          <span
                            className="text-[11px] font-medium px-2 py-0.5 rounded"
                            style={{
                              backgroundColor:
                                arch.reason === 'pre_delete' ? 'var(--ar-danger-soft)' : 'var(--ar-surface-muted)',
                              color:
                                arch.reason === 'pre_delete' ? 'var(--ar-danger)' : 'var(--ar-text-secondary)',
                            }}
                          >
                            {arch.reason === 'pre_delete'
                              ? isAr ? 'نسخة قبل الحذف' : 'Pre-Delete Backup'
                              : isAr ? 'أرشيف يدوي' : 'Manual Archive'}
                          </span>
                        </div>
                        <div className="text-xs tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>
                          {new Date(arch.createdAt).toLocaleString(isAr ? 'ar-EG' : 'en-US')} · {formatBytes(arch.sizeBytes)} ·{' '}
                          {isAr
                            ? `${arch.counts.contacts} عميل · ${arch.counts.conversations} محادثة · ${arch.counts.messages} رسالة · ${arch.counts.opportunities} فرصة · ${arch.counts.socialAccounts} حساب سوشيال`
                            : `${arch.counts.contacts} contacts · ${arch.counts.conversations} convs · ${arch.counts.messages} msgs · ${arch.counts.opportunities} opps · ${arch.counts.socialAccounts} social`}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={downloadingArchiveId === arch.id}
                          onClick={async () => {
                            setDownloadingArchiveId(arch.id);
                            try {
                              await api.downloadTenantArchive(arch.id, `marka-business-${arch.tenantSlug}.json`);
                              onToast(isAr ? 'بدأ تحميل ملف البيانات.' : 'Archive download started.');
                            } catch (err) {
                              onToast(
                                err instanceof Error
                                  ? err.message
                                  : isAr ? 'تعذر تحميل الملف.' : 'Failed to download archive.',
                                'err'
                              );
                            } finally {
                              setDownloadingArchiveId(null);
                            }
                          }}
                          className="ar-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer disabled:opacity-50"
                        >
                          {downloadingArchiveId === arch.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Download className="w-3.5 h-3.5" />
                          )}
                          <span>{isAr ? 'سحب / تحميل' : 'Download JSON'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={deletingArchiveId === arch.id}
                          onClick={async () => {
                            setDeletingArchiveId(arch.id);
                            try {
                              await api.deleteTenantArchive(arch.id);
                              setArchives((prev) => prev.filter((a) => a.id !== arch.id));
                              onToast(isAr ? 'تم حذف نسخة الأرشيف.' : 'Archive removed.');
                            } catch (err) {
                              onToast(
                                err instanceof Error
                                  ? err.message
                                  : isAr ? 'فشل حذف الأرشيف.' : 'Failed to delete archive.',
                                'err'
                              );
                            } finally {
                              setDeletingArchiveId(null);
                            }
                          }}
                          className="ar-btn-secondary p-1.5 rounded-md cursor-pointer disabled:opacity-50"
                          title={isAr ? 'حذف هذه النسخة' : 'Delete archive'}
                          style={{ color: 'var(--ar-danger)' }}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {tab === 'audit' && (
        <div className="ar-surface rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-[11px] font-medium" style={{ borderColor: 'var(--ar-border)', color: 'var(--ar-text-muted)' }}>
                  <th className="text-start px-5 py-3 font-medium">{isAr ? 'المنفّذ' : 'Actor'}</th>
                  <th className="text-start px-4 py-3 font-medium">{isAr ? 'الإجراء' : 'Action'}</th>
                  <th className="text-start px-4 py-3 font-medium">{isAr ? 'الكيان' : 'Entity'}</th>
                  <th className="text-end px-5 py-3 font-medium">{isAr ? 'الوقت' : 'Time'}</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--ar-border-subtle)' }}>
                {auditLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="px-5 py-3 text-xs font-medium" style={{ color: 'var(--ar-text)' }}>{log.userName}</td>
                    <td className="px-4 py-3 text-xs" style={{ color: 'var(--ar-text-secondary)' }}>{log.action}</td>
                    <td className="px-4 py-3 font-mono text-[11px]" style={{ color: 'var(--ar-text-muted)' }}>{log.entityType}:{log.entityId}</td>
                    <td className="px-5 py-3 text-end font-mono text-[11px] tabular-nums" style={{ color: 'var(--ar-text-muted)' }}>{formatRelativeTime(log.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Quick Add Modal */}
      {quickModal && (
        <div
          onClick={() => setQuickModal(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleQuickModalSubmit}
            className="ar-surface rounded-xl w-full max-w-md p-6 space-y-4"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="font-display font-semibold text-base" style={{ color: 'var(--ar-text)' }}>
                  {quickModal.kind === 'tag' && (isAr ? 'إضافة تاج جديد' : 'Add Tag')}
                  {quickModal.kind === 'opportunity' && (isAr ? 'إضافة فرصة بيعية' : 'Add Opportunity')}
                  {quickModal.kind === 'stage' && (isAr ? 'إضافة مرحلة في البايب لاين' : 'Add Pipeline Stage')}
                </h3>
                <div className="text-[11px] mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr ? 'الحساب المستهدف:' : 'Company Account:'}{' '}
                  <span className="font-medium" style={{ color: 'var(--ar-text-secondary)' }}>
                    {quickModal.targetTenant.name}
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setQuickModal(null)}
                className="cursor-pointer"
                style={{ color: 'var(--ar-text-muted)' }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {modalLoading ? (
              <div className="py-8 text-center text-xs" style={{ color: 'var(--ar-text-muted)' }}>
                {isAr ? 'جاري تحميل بيانات الشركة...' : 'Loading workspace details...'}
              </div>
            ) : (
              <div className="space-y-3">
                {quickModal.kind === 'tag' && (
                  <>
                    <div>
                      <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                        {isAr ? 'اسم التاج *' : 'Tag Name *'}
                      </label>
                      <input
                        autoFocus
                        required
                        value={mTagName}
                        onChange={(e) => setMTagName(e.target.value)}
                        className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                        placeholder={isAr ? 'مثال: عميل VIP' : 'e.g. VIP Lead'}
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--ar-text-secondary)' }}>
                        {isAr ? 'اللون' : 'Color'}
                      </label>
                      <div className="flex items-center gap-2 flex-wrap">
                        {TAG_SWATCHES.map((swatch) => (
                          <button
                            key={swatch}
                            type="button"
                            onClick={() => setMTagColor(swatch)}
                            className="w-6 h-6 rounded-full cursor-pointer transition-transform"
                            style={{
                              backgroundColor: swatch,
                              outline: mTagColor === swatch ? '2px solid var(--ar-text)' : 'none',
                              outlineOffset: '2px',
                            }}
                            aria-label={`Select color ${swatch}`}
                          />
                        ))}
                        <input
                          type="color"
                          value={mTagColor}
                          onChange={(e) => setMTagColor(e.target.value)}
                          className="w-7 h-7 rounded border cursor-pointer"
                          style={{ borderColor: 'var(--ar-border)' }}
                        />
                      </div>
                    </div>
                  </>
                )}

                {quickModal.kind === 'stage' && (
                  <>
                    <div>
                      <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                        {isAr ? 'البايب لاين' : 'Pipeline'}
                      </label>
                      <select
                        value={mPipelineId}
                        onChange={(e) => setMPipelineId(e.target.value)}
                        className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                      >
                        {modalPipelines.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({p.stages.length} {isAr ? 'مراحل' : 'stages'})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="grid grid-cols-3 gap-3">
                      <div className="col-span-2">
                        <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                          {isAr ? 'اسم المرحلة *' : 'Stage Name *'}
                        </label>
                        <input
                          autoFocus
                          required
                          value={mStageName}
                          onChange={(e) => setMStageName(e.target.value)}
                          className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                          placeholder={isAr ? 'مثال: إرسال العرض' : 'e.g. Negotiation'}
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                          {isAr ? 'النسبة %' : 'Prob. %'}
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          value={mStageProb}
                          onChange={(e) => setMStageProb(e.target.value)}
                          className="ar-input w-full rounded-lg px-3 py-2 text-sm font-mono tabular-nums"
                        />
                      </div>
                    </div>
                  </>
                )}

                {quickModal.kind === 'opportunity' && (
                  <>
                    <div>
                      <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                        {isAr ? 'عنوان الفرصة *' : 'Opportunity Title *'}
                      </label>
                      <input
                        autoFocus
                        required
                        value={mOppTitle}
                        onChange={(e) => setMOppTitle(e.target.value)}
                        className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                        placeholder={isAr ? 'مثال: باقة النمو السنوية' : 'e.g. Annual Growth Plan'}
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                          {isAr ? `القيمة (${quickModal.targetTenant.currency})` : `Value (${quickModal.targetTenant.currency})`}
                        </label>
                        <input
                          type="number"
                          value={mOppValue}
                          onChange={(e) => setMOppValue(e.target.value)}
                          className="ar-input w-full rounded-lg px-3 py-2 text-sm font-mono tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                          {isAr ? 'تاريخ الإغلاق المتوقع' : 'Expected Close'}
                        </label>
                        <input
                          type="date"
                          value={mOppCloseDate}
                          onChange={(e) => setMOppCloseDate(e.target.value)}
                          className="ar-input w-full rounded-lg px-3 py-2 text-sm font-mono tabular-nums"
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                          {isAr ? 'البايب لاين' : 'Pipeline'}
                        </label>
                        <select
                          value={mPipelineId}
                          onChange={(e) => {
                            const nextId = e.target.value;
                            setMPipelineId(nextId);
                            const nextPipe = modalPipelines.find((p) => p.id === nextId);
                            setMOppStageId(nextPipe?.stages[0]?.id || '');
                          }}
                          className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                        >
                          {modalPipelines.map((p) => (
                            <option key={p.id} value={p.id}>{p.name}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium mb-1" style={{ color: 'var(--ar-text-secondary)' }}>
                          {isAr ? 'المرحلة' : 'Stage'}
                        </label>
                        <select
                          value={mOppStageId}
                          onChange={(e) => setMOppStageId(e.target.value)}
                          className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                        >
                          {(modalSelectedPipeline?.stages || []).map((st) => (
                            <option key={st.id} value={st.id}>{st.name}</option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="space-y-2 pt-1">
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-medium" style={{ color: 'var(--ar-text-secondary)' }}>
                          {isAr ? 'جهة الاتصال' : 'Contact'}
                        </label>
                        {modalContacts.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setMOppContactMode((m) => (m === 'existing' ? 'new' : 'existing'))}
                            className="text-[11px] font-medium cursor-pointer"
                            style={{ color: 'var(--ar-primary)' }}
                          >
                            {mOppContactMode === 'existing'
                              ? isAr ? '+ عميل جديد' : '+ New Contact'
                              : isAr ? 'اختيار عميل حالي' : 'Pick Existing'}
                          </button>
                        )}
                      </div>

                      {mOppContactMode === 'existing' && modalContacts.length > 0 ? (
                        <select
                          value={mOppContactId}
                          onChange={(e) => setMOppContactId(e.target.value)}
                          className="ar-input w-full rounded-lg px-3 py-2 text-sm"
                        >
                          {modalContacts.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name} ({c.phone})
                            </option>
                          ))}
                        </select>
                      ) : (
                        <div className="grid grid-cols-2 gap-2">
                          <input
                            required
                            value={mNewContactName}
                            onChange={(e) => setMNewContactName(e.target.value)}
                            placeholder={isAr ? 'اسم العميل *' : 'Contact name *'}
                            className="ar-input rounded-lg px-3 py-2 text-xs"
                          />
                          <input
                            value={mNewContactPhone}
                            onChange={(e) => setMNewContactPhone(e.target.value)}
                            placeholder={isAr ? 'رقم الهاتف' : 'Phone number'}
                            className="ar-input rounded-lg px-3 py-2 text-xs font-mono"
                          />
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setQuickModal(null)}
                className="ar-btn-secondary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer"
              >
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={modalSaving || modalLoading}
                className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-60"
              >
                {modalSaving ? (isAr ? 'جاري الحفظ...' : 'Saving...') : isAr ? 'إضافة' : 'Add'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Import Real WhatsApp Export History Modal */}
      {showImportModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45"
          onClick={() => setShowImportModal(false)}
        >
          <form
            onClick={(e) => e.stopPropagation()}
            onSubmit={async (e) => {
              e.preventDefault();
              if (!impRawText.trim()) return;
              setImpSaving(true);
              try {
                if (impMode === 'json') {
                  const parsed = JSON.parse(impRawText);
                  const chats = Array.isArray(parsed)
                    ? parsed
                    : parsed && typeof parsed === 'object'
                      ? (parsed as { chats?: unknown[] }).chats
                      : undefined;
                  await onImportHistoryWA({ mode: 'json', chats });
                } else {
                  await onImportHistoryWA({
                    mode: 'txt',
                    chatType: impChatType,
                    subject: impSubject.trim() || undefined,
                    phone: impPhone.trim() || undefined,
                    rawText: impRawText,
                  });
                }
                setImpRawText('');
                setImpSubject('');
                setImpPhone('');
                setShowImportModal(false);
              } catch (err) {
                onToast(
                  err instanceof Error ? err.message : 'Failed to import WhatsApp history.',
                  'err'
                );
              } finally {
                setImpSaving(false);
              }
            }}
            className="ar-surface w-full max-w-lg rounded-2xl p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display font-semibold text-base" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'استيراد سجل واتساب (خاص أو جروب)' : 'Import WhatsApp Chat History'}
                </h3>
                <p className="text-xs mt-0.5" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? 'ارفع ملف تصدير واتساب (.txt أو .json) وسيتم توجيه الجروبات لصندوق المجموعات والخاص للخاص تلقائياً.'
                    : 'Upload or paste a WhatsApp export (.txt or .json). Groups route to Groups inbox and private chats to Private inbox.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowImportModal(false)}
                className="p-1.5 rounded-lg cursor-pointer hover:opacity-75"
                style={{ color: 'var(--ar-text-muted)' }}
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-1 p-1 rounded-lg w-fit" style={{ backgroundColor: 'var(--ar-surface-muted)' }}>
              <button
                type="button"
                onClick={() => setImpMode('txt')}
                className="px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer"
                style={impMode === 'txt' ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' } : { color: 'var(--ar-text-muted)' }}
              >
                {isAr ? 'ملف نصي (.txt)' : 'WhatsApp .txt'}
              </button>
              <button
                type="button"
                onClick={() => setImpMode('json')}
                className="px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer"
                style={impMode === 'json' ? { backgroundColor: 'var(--ar-surface)', color: 'var(--ar-text)' } : { color: 'var(--ar-text-muted)' }}
              >
                JSON Batch
              </button>
            </div>

            {impMode === 'txt' && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <select
                  value={impChatType}
                  onChange={(e) => setImpChatType(e.target.value as 'private' | 'group')}
                  className="ar-input rounded-lg px-3 py-2 text-xs"
                >
                  <option value="private">{isAr ? 'محادثة خاصة (Private)' : 'Private Chat'}</option>
                  <option value="group">{isAr ? 'مجموعة (Group)' : 'Group Chat'}</option>
                </select>
                <input
                  value={impSubject}
                  onChange={(e) => setImpSubject(e.target.value)}
                  placeholder={impChatType === 'group' ? (isAr ? 'اسم الجروب' : 'Group subject') : (isAr ? 'اسم العميل' : 'Contact name')}
                  className="ar-input rounded-lg px-3 py-2 text-xs"
                />
                {impChatType === 'private' && (
                  <input
                    value={impPhone}
                    onChange={(e) => setImpPhone(e.target.value)}
                    placeholder="+20 100 000 0000"
                    className="ar-input rounded-lg px-3 py-2 text-xs font-mono"
                  />
                )}
              </div>
            )}

            <div className="space-y-2">
              <label className="ar-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>{isAr ? 'اختر ملف من الجهاز' : 'Choose file (.txt / .json)'}</span>
                <input
                  type="file"
                  accept=".txt,.json"
                  className="hidden"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const text = await file.text();
                    setImpRawText(text);
                    if (file.name.endsWith('.json')) setImpMode('json');
                    else {
                      setImpMode('txt');
                      if (!impSubject) setImpSubject(file.name.replace(/\.txt$/i, '').replace(/^WhatsApp Chat with /i, ''));
                    }
                  }}
                />
              </label>

              <textarea
                rows={7}
                required
                value={impRawText}
                onChange={(e) => setImpRawText(e.target.value)}
                placeholder={
                  impMode === 'json'
                    ? '[{"type":"group","subject":"Sales Team","messages":[{"senderName":"Ali","senderType":"contact","content":"Hello"}]}]'
                    : '[24/12/2026, 10:15] Ahmed: السلام عليكم\n[24/12/2026, 10:16] You: أهلاً بحضرتك!'
                }
                className="ar-input w-full rounded-lg p-3 text-xs font-mono leading-relaxed"
              />
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowImportModal(false)}
                className="ar-btn-secondary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer"
              >
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="submit"
                disabled={impSaving || !impRawText.trim()}
                className="ar-btn-primary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-60"
              >
                {impSaving
                  ? isAr ? 'جاري الاستيراد...' : 'Importing...'
                  : isAr ? 'استيراد وتوزيع تلقائي' : 'Import & Route'}
              </button>
            </div>
          </form>
        </div>
      )}

      {deleteTenantModal && isRootOwner && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50"
          onClick={() => !deletingTenant && setDeleteTenantModal(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="ar-surface w-full max-w-md rounded-2xl p-6 space-y-4 border shadow-xl"
            style={{ borderColor: 'var(--ar-danger)' }}
          >
            <div className="flex items-start gap-3">
              <div
                className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                style={{ backgroundColor: 'var(--ar-danger-soft)', color: 'var(--ar-danger)' }}
              >
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-display text-base font-semibold" style={{ color: 'var(--ar-text)' }}>
                  {isAr ? 'حذف البزنس بروفايل بالكامل' : 'Delete Business Profile'}
                </h3>
                <p className="text-xs mt-1 leading-relaxed" style={{ color: 'var(--ar-text-muted)' }}>
                  {isAr
                    ? `أنت على وشك حذف "${deleteTenantModal.name}" وجميع بياناته المرتبطة (العملاء، المحادثات، الرسائل، الصفقات، الأتمتة، حسابات السوشيال).`
                    : `You are about to permanently delete "${deleteTenantModal.name}" and all of its isolated workspace data (contacts, conversations, messages, deals, workflows, social accounts).`}
                </p>
              </div>
            </div>

            {deleteTenantModal.id === tenant.id && (
              <div
                className="rounded-lg px-3 py-2 text-xs border"
                style={{
                  backgroundColor: 'var(--ar-danger-soft)',
                  borderColor: 'var(--ar-danger)',
                  color: 'var(--ar-danger)',
                }}
              >
                {isAr
                  ? 'هذا هو البزنس النشط حالياً؛ سيتم نقلك تلقائياً إلى بزنس آخر بعد الحذف.'
                  : 'This is your active workspace. You will be switched automatically to another business after deletion.'}
              </div>
            )}

            <label className="flex items-start gap-2.5 p-3 rounded-lg border cursor-pointer" style={{ borderColor: 'var(--ar-border)' }}>
              <input
                type="checkbox"
                checked={archiveBeforeDelete}
                onChange={(e) => setArchiveBeforeDelete(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded"
              />
              <span className="text-xs leading-relaxed" style={{ color: 'var(--ar-text)' }}>
                {isAr
                  ? 'حفظ نسخة كاملة من بيانات هذا البزنس على السيرفر قبل الحذف (موصى به — يمكنك سحبها وتحميلها وقت ما تشاء).'
                  : 'Save a full archive of this business on the server before deleting (recommended — download anytime).'}
              </span>
            </label>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={deletingTenant}
                onClick={() => setDeleteTenantModal(null)}
                className="ar-btn-secondary px-4 py-2 rounded-lg text-xs font-medium cursor-pointer"
              >
                {isAr ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="button"
                disabled={deletingTenant}
                onClick={async () => {
                  setDeletingTenant(true);
                  try {
                    const res = await api.deleteTenant(deleteTenantModal.id, archiveBeforeDelete);
                    if (res.archive) {
                      setArchives((prev) => [res.archive!, ...prev]);
                    }
                    const targetName = deleteTenantModal.name;
                    const deletedId = deleteTenantModal.id;
                    setDeleteTenantModal(null);
                    onToast(
                      res.archive
                        ? isAr
                          ? `تم حذف "${targetName}" وحفظ نسخة كاملة على السيرفر.`
                          : `Deleted "${targetName}" and saved a full server archive.`
                        : isAr
                          ? `تم حذف "${targetName}".`
                          : `Deleted "${targetName}".`
                    );
                    if (onTenantDeleted) {
                      await onTenantDeleted(deletedId, res.nextTenantId);
                    } else if (onReloadWorkspace) {
                      await onReloadWorkspace();
                    }
                  } catch (err) {
                    onToast(
                      err instanceof Error
                        ? err.message
                        : isAr ? 'فشل حذف البزنس بروفايل.' : 'Failed to delete business profile.',
                      'err'
                    );
                  } finally {
                    setDeletingTenant(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold text-white cursor-pointer disabled:opacity-60"
                style={{ backgroundColor: 'var(--ar-danger)' }}
              >
                {deletingTenant && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{isAr ? 'تأكيد الحذف النهائي' : 'Confirm Permanent Delete'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
