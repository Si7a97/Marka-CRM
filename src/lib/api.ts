import type {
  AIActionDefinitionPublic,
  AIActionExecutionRecord,
  AIAdapterType,
  AIAgent,
  AIAgentRuntimeConfig,
  AIAutoReplyJob,
  AIDiscoveredModel,
  AIExecutionLogRecord,
  AIHealthResponse,
  AIProviderConfig,
  AIProviderRecordPublic,
  AIProviderStatus,
  AccountAdmin,
  AdminScopeType,
  AssignablePlatformUser,
  AuditLog,
  AuthProviderType,
  AuthPublicUser,
  AuthenticatedContext,
  Contact,
  Conversation,
  ConversationNote,
  CustomField,
  DashboardSummary,
  DurableWorkflowExecution,
  GroupLiveReplyJob,
  GroupLiveReplyLogRecord,
  KnowledgeDocument,
  Message,
  Opportunity,
  OwnerProfilePublic,
  Pipeline,
  RegisteredEventDefinition,
  RoleName,
  Snippet,
  Tag,
  Task,
  TeamUser,
  Tenant,
  TriggerLibraryCategory,
  UserInvitationPublic,
  WebhookDeliveryLog,
  WebhookTriggerPublic,
  WhatsAppSession,
  Workflow,
  WorkflowActionDefinitionPublic,
  WorkflowDependencies,
  WorkflowExecution,
  WorkflowFolder,
  WorkflowGraphDefinition,
  WorkflowValidationResult,
  WorkflowVariableField,
  WorkflowVersionSnapshot,
} from '../types.ts';

export interface WorkspacePayload {
  tenant: Tenant;
  tenants: Tenant[];
  ownerProfile?: OwnerProfilePublic;
  accountAdmins: AccountAdmin[];
  assignableUsers?: AssignablePlatformUser[];
  users: TeamUser[];
  session: WhatsAppSession | null;
  tags: Tag[];
  customFields: CustomField[];
  contacts: Contact[];
  conversations: Conversation[];
  pipelines: Pipeline[];
  opportunities: Opportunity[];
  tasks: Task[];
  workflows: Workflow[];
  executions: WorkflowExecution[];
  aiProviders: AIProviderConfig[];
  aiAgents: AIAgent[];
  knowledgeDocs: KnowledgeDocument[];
  auditLogs: AuditLog[];
}

export interface AuthStatusPayload {
  needsSetup: boolean;
  bootstrapConfigured?: boolean;
  bootstrapLocked?: boolean;
  authenticated: boolean;
  user?: AuthenticatedContext;
  tenant?: Tenant;
  securityStatus?: {
    persistentSessionSecretConfigured: boolean;
    waEncryptionKeyConfigured: boolean;
  };
}

export interface AuthSessionPayload {
  token: string;
  user: AuthenticatedContext;
  tenant: Tenant;
  redirectTo?: 'profile';
}

export interface EmailIdentifyPayload {
  status: 'not_found' | 'disabled' | 'needs_password_setup' | 'has_password';
  email?: string;
  name?: string;
  googleEnabled?: boolean;
  error?: string;
}

export interface TenantArchiveMetadata {
  id: string;
  tenantId: string;
  tenantName: string;
  tenantSlug: string;
  reason: 'manual' | 'pre_delete';
  createdAt: string;
  createdByUserId: string;
  createdByName: string;
  sizeBytes: number;
  sha256: string;
  counts: {
    contacts: number;
    conversations: number;
    messages: number;
    notes: number;
    tasks: number;
    opportunities: number;
    pipelines: number;
    workflows: number;
    executions: number;
    aiAgents: number;
    knowledgeDocs: number;
    snippets: number;
    users: number;
    socialAccounts: number;
    socialContentItems: number;
    socialPublishedPosts: number;
    auditLogs: number;
  };
}

export interface AuthProvidersStatus {
  googleSignInEnabled: boolean;
  emailDeliveryConfigured: boolean;
  emailProvider: 'resend' | 'sendgrid' | 'smtp' | 'webhook' | 'none';
  smsDeliveryConfigured: boolean;
  smsProvider: 'twilio' | 'none';
  invitationTtlHours: number;
  recoveryTtlSeconds: number;
}

export interface InvitationInspectPayload {
  valid: boolean;
  reason?: string;
  email?: string;
  name?: string;
  role?: RoleName;
  workspaceName?: string;
  expiresAt?: string;
  googleConfigured?: boolean;
}

export interface DeliveryFeedback {
  delivered: boolean;
  status: 'sent' | 'not_configured' | 'failed';
  provider: 'resend' | 'sendgrid' | 'smtp' | 'webhook' | 'twilio' | 'none';
  reason?: string;
}

export interface EnrichedAuthAccount extends AuthPublicUser {
  authProviders?: AuthProviderType[];
  latestInvitation?: UserInvitationPublic;
}

// Keep verified Bearer token strictly in memory (never stored in localStorage/sessionStorage or spoofed headers)
let memoryAuthToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setAuthToken(token: string | null) {
  memoryAuthToken = token;
}

export function getAuthToken(): string | null {
  return memoryAuthToken;
}

export function setUnauthorizedHandler(handler: (() => void) | null) {
  unauthorizedHandler = handler;
}

async function request<T>(
  path: string,
  _tenantId: string,
  options: RequestInit = {}
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'Marka-SPA',
    ...((options.headers as Record<string, string> | undefined) || {}),
  };
  if (memoryAuthToken) {
    headers.Authorization = `Bearer ${memoryAuthToken}`;
  }

  const res = await fetch(`/api/v1${path}`, {
    ...options,
    credentials: 'same-origin',
    headers,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith('/auth/')) {
    memoryAuthToken = null;
    if (unauthorizedHandler) unauthorizedHandler();
  }
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  // Server-side Authentication & Tenant Switching
  getAuthStatus: () => request<AuthStatusPayload>('/auth/status', ''),
  setupOwner: (body: { name: string; email: string; password: string; setupSecret: string; tenantId?: string }) =>
    request<AuthSessionPayload>('/auth/setup', '', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getAuthProvidersStatus: () => request<AuthProvidersStatus>('/auth/providers/status', ''),
  identifyEmail: (email: string) =>
    request<EmailIdentifyPayload>('/auth/identify-email', '', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  setFirstLoginPassword: (body: {
    email: string;
    password: string;
    confirmPassword: string;
    rememberMe?: boolean;
    tenantId?: string;
  }) =>
    request<AuthSessionPayload>('/auth/first-login-password', '', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  login: (body: { email: string; password: string; tenantId?: string; rememberMe?: boolean }) =>
    request<AuthSessionPayload>('/auth/login', '', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  googleLogin: (body: { idToken: string; tenantId?: string; rememberMe?: boolean }) =>
    request<AuthSessionPayload>('/auth/google', '', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  inspectInvitation: (token: string) =>
    request<InvitationInspectPayload>(
      `/auth/invitations/inspect?token=${encodeURIComponent(token)}`,
      ''
    ),
  activateWithPassword: (body: { token: string; password: string; confirmPassword: string }) =>
    request<AuthSessionPayload>('/auth/invitations/activate-password', '', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  activateWithGoogle: (body: { token: string; idToken: string }) =>
    request<AuthSessionPayload>('/auth/invitations/activate-google', '', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  requestRecovery: (body: { identifier: string; channel?: 'email' | 'sms' }) =>
    request<{ ok: boolean; message: string; cooldownSeconds: number }>('/auth/recovery/request', '', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  verifyRecoveryCode: (body: { identifier: string; code: string }) =>
    request<{ ok: boolean; resetToken: string }>('/auth/recovery/verify', '', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  resetPasswordWithToken: (body: {
    resetToken: string;
    newPassword: string;
    confirmPassword: string;
  }) =>
    request<AuthSessionPayload>('/auth/recovery/reset', '', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  logout: () => request<{ ok: boolean }>('/auth/logout', '', { method: 'POST' }),
  getMe: () => request<{ user: AuthenticatedContext; tenant?: Tenant }>('/auth/me', ''),
  switchTenant: (tenantId: string) =>
    request<{ user: AuthenticatedContext; tenant: Tenant }>('/auth/switch-tenant', '', {
      method: 'POST',
      body: JSON.stringify({ tenantId }),
    }),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: boolean }>('/auth/change-password', '', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),

  getMyProfile: () =>
    request<{
      user: AuthenticatedContext;
      authProviders?: AuthProviderType[];
      emailConfigured?: boolean;
      smsConfigured?: boolean;
      tenant?: Tenant;
    }>('/users/me', ''),
  updateMyProfile: (body: { name: string }) =>
    request<{ ok: boolean; user: AuthenticatedContext; tenant?: Tenant }>('/users/me', '', {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  uploadMyAvatar: (dataUrl: string) =>
    request<{ ok: boolean; avatarUrl: string; user: AuthenticatedContext }>('/users/me/avatar', '', {
      method: 'POST',
      body: JSON.stringify({ dataUrl }),
    }),
  deleteMyAvatar: () =>
    request<{ ok: boolean; user: AuthenticatedContext }>('/users/me/avatar', '', {
      method: 'DELETE',
    }),
  changeMyPassword: (body: { currentPassword: string; newPassword: string; confirmPassword?: string }) =>
    request<{ ok: boolean; requireRelogin: boolean; message: string }>('/users/me/change-password', '', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  requestPhoneVerification: (phone: string) =>
    request<{ ok: boolean; phone: string; expiresInSeconds: number }>(
      '/users/me/phone/request-verification',
      '',
      {
        method: 'POST',
        body: JSON.stringify({ phone }),
      }
    ),
  verifyPhoneCode: (code: string) =>
    request<{ ok: boolean; user: AuthenticatedContext }>('/users/me/phone/verify', '', {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),
  linkGoogleIdentity: (idToken: string) =>
    request<{ ok: boolean; authProviders: AuthProviderType[] }>('/users/me/link-google', '', {
      method: 'POST',
      body: JSON.stringify({ idToken }),
    }),

  getUsers: (tenantId: string) =>
    request<{
      users: TeamUser[];
      authAccounts?: EnrichedAuthAccount[];
      assignableUsers?: AssignablePlatformUser[];
      emailDeliveryConfigured?: boolean;
      emailProvider?: string;
    }>('/users', tenantId),
  inviteUser: (
    tenantId: string,
    body: { name: string; email: string; phone?: string; role: RoleName; title?: string }
  ) =>
    request<{
      user: TeamUser;
      authAccount: AuthPublicUser;
      existingAccountAssigned?: boolean;
      invitation?: UserInvitationPublic;
      delivery?: DeliveryFeedback;
      activationUrl?: string;
    }>('/users/invite', tenantId, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  resendInvitation: (tenantId: string, userId: string) =>
    request<{
      invitation: UserInvitationPublic;
      delivery: DeliveryFeedback;
      activationUrl: string;
    }>(`/users/${userId}/invite/resend`, tenantId, { method: 'POST' }),
  revokeInvitation: (tenantId: string, userId: string) =>
    request<{ ok: boolean; revokedCount: number }>(`/users/${userId}/invite/revoke`, tenantId, {
      method: 'POST',
    }),
  resetInvitation: (tenantId: string, userId: string) =>
    request<{
      user: TeamUser;
      authAccount: AuthPublicUser;
      invitation: UserInvitationPublic;
      delivery: DeliveryFeedback;
      activationUrl: string;
    }>(`/users/${userId}/invite/reset`, tenantId, { method: 'POST' }),
  setUserStatus: (tenantId: string, userId: string, status: 'active' | 'disabled') =>
    request<{ user: TeamUser; authAccount: AuthPublicUser }>(`/users/${userId}/status`, tenantId, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
  createUser: (
    tenantId: string,
    body: { name: string; email: string; role?: RoleName; title?: string; password?: string }
  ) =>
    request<{ user: TeamUser }>('/users', tenantId, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateUser: (
    tenantId: string,
    id: string,
    body: { role?: RoleName; status?: 'active' | 'invited' | 'disabled'; title?: string; name?: string; password?: string }
  ) =>
    request<{ user: TeamUser }>(`/users/${id}`, tenantId, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteUser: (tenantId: string, id: string) =>
    request<{ ok: boolean; removedId: string }>(`/users/${id}`, tenantId, {
      method: 'DELETE',
    }),

  getWorkspace: (tenantId: string) => request<WorkspacePayload>('/workspace', tenantId),
  getDashboard: (tenantId: string) => request<DashboardSummary>('/analytics/dashboard', tenantId),
  getHierarchy: (tenantId: string) =>
    request<{
      ownerProfile?: OwnerProfilePublic;
      accountAdmins: AccountAdmin[];
      tenants: Tenant[];
      assignableUsers?: AssignablePlatformUser[];
    }>('/hierarchy', tenantId),

  claimOwnerPhone: (tenantId: string, phone: string) =>
    request<{ ownerProfile: OwnerProfilePublic }>('/owner/claim-phone', tenantId, {
      method: 'POST',
      body: JSON.stringify({ phone }),
    }),
  requestOwnerChange: (tenantId: string, targetField: 'email' | 'phone', newValue: string) =>
    request<{
      ownerProfile: OwnerProfilePublic;
      verifyVia: 'phone' | 'email';
      deliveryTarget: string;
      previewCode?: string;
    }>('/owner/request-change', tenantId, {
      method: 'POST',
      body: JSON.stringify({ targetField, newValue }),
    }),
  confirmOwnerChange: (tenantId: string, code: string) =>
    request<{ ownerProfile: OwnerProfilePublic }>('/owner/confirm-change', tenantId, {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),

  createAdmin: (
    tenantId: string,
    body: {
      scopeType: AdminScopeType;
      scopeId: string;
      name: string;
      email: string;
      phone?: string;
      title?: string;
      password?: string;
      role?: RoleName;
      actorRole?: 'owner_admin' | 'business_admin' | 'editor';
      createdByName?: string;
    }
  ) =>
    request<{ admin: AccountAdmin; existingAccountAssigned?: boolean }>('/admins', tenantId, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateAdmin: (tenantId: string, id: string, body: Partial<AccountAdmin>) =>
    request<{ admin: AccountAdmin }>(`/admins/${id}`, tenantId, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteAdmin: (tenantId: string, id: string) =>
    request<{ ok: boolean }>(`/admins/${id}`, tenantId, {
      method: 'DELETE',
    }),

  updateBusinessBuild: (targetTenantId: string, body: Partial<Tenant>) =>
    request<{ tenant: Tenant }>(`/tenants/${targetTenantId}/build`, targetTenantId, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),

  createTenant: (
    tenantId: string,
    body: Partial<Tenant> & {
      initialAdmin?: {
        name?: string;
        email: string;
        password?: string;
        phone?: string;
        title?: string;
      };
    }
  ) =>
    request<{ tenant: Tenant; canEnter?: boolean; initialAdminCreated?: boolean }>(
      '/tenants',
      tenantId,
      { method: 'POST', body: JSON.stringify(body) }
    ),
  updateTenant: (tenantId: string, body: Partial<Tenant>) =>
    request<{ tenant: Tenant }>('/tenants/current', tenantId, { method: 'PATCH', body: JSON.stringify(body) }),
  updateTenantPlan: (targetTenantId: string, body: { plan: string; aiActionLimit: 5 | 10 | 20; confirmed?: boolean }) =>
    request<{ tenant: Tenant }>(`/tenants/${targetTenantId}/plan`, targetTenantId, {
      method: 'PATCH',
      body: JSON.stringify({ ...body, confirmed: body.confirmed ?? true }),
    }),
  listTenantArchives: () =>
    request<{ archives: TenantArchiveMetadata[] }>('/tenants/archives', ''),
  archiveTenant: (targetTenantId: string) =>
    request<{ archive: TenantArchiveMetadata }>(`/tenants/${encodeURIComponent(targetTenantId)}/archive`, '', {
      method: 'POST',
    }),
  deleteTenant: (targetTenantId: string, archiveBeforeDelete = true) =>
    request<{
      deleted: boolean;
      id: string;
      deletedName: string;
      nextTenantId: string;
      archive: TenantArchiveMetadata | null;
      removedUsers: number;
      removedAuthUsers: number;
      removedSocialRecords: number;
    }>(`/tenants/${encodeURIComponent(targetTenantId)}`, '', {
      method: 'DELETE',
      body: JSON.stringify({ archiveBeforeDelete }),
    }),
  deleteTenantArchive: (archiveId: string) =>
    request<{ ok: boolean; id: string }>(`/tenants/archives/${encodeURIComponent(archiveId)}`, '', {
      method: 'DELETE',
    }),
  downloadTenantArchive: async (archiveId: string, fallbackFilename?: string): Promise<void> => {
    const headers: Record<string, string> = {
      'X-Requested-With': 'Marka-SPA',
    };
    if (memoryAuthToken) {
      headers.Authorization = `Bearer ${memoryAuthToken}`;
    }
    const res = await fetch(`/api/v1/tenants/archives/${encodeURIComponent(archiveId)}/download`, {
      method: 'GET',
      credentials: 'same-origin',
      headers,
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error((data as { error?: string }).error || `Download failed (${res.status})`);
    }
    const disposition = res.headers.get('Content-Disposition') || '';
    const match = disposition.match(/filename="([^"]+)"/i);
    const filename = match?.[1] || fallbackFilename || `marka-business-${archiveId}.json`;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  },

  getWhatsAppStatus: (tenantId: string) =>
    request<{ session: WhatsAppSession; liveConnected?: boolean }>('/whatsapp/status', tenantId),
  connectWhatsApp: (tenantId: string, forceReplace = false) =>
    request<{ session: WhatsAppSession; liveConnected?: boolean; alreadyConnected?: boolean }>('/whatsapp/connect', tenantId, {
      method: 'POST',
      body: JSON.stringify({ forceReplace }),
    }),
  requestWhatsAppPairingCode: (tenantId: string, phoneNumber: string) =>
    request<{ code: string; session: WhatsAppSession }>('/whatsapp/pairing-code', tenantId, {
      method: 'POST',
      body: JSON.stringify({ phoneNumber }),
    }),
  confirmWhatsAppQR: (tenantId: string, phoneNumber?: string, syncHistory = true) =>
    request<{ session: WhatsAppSession; historySync?: WhatsAppSession['historySync'] }>(
      '/whatsapp/confirm-qr',
      tenantId,
      {
        method: 'POST',
        body: JSON.stringify({ phoneNumber, syncHistory }),
      }
    ),
  syncWhatsAppHistory: (tenantId: string) =>
    request<{ session: WhatsAppSession; historySync: NonNullable<WhatsAppSession['historySync']> }>(
      '/whatsapp/sync-history',
      tenantId,
      { method: 'POST' }
    ),
  importWhatsAppHistory: (
    tenantId: string,
    body: {
      mode: 'txt' | 'json';
      chatType?: 'private' | 'group';
      subject?: string;
      phone?: string;
      rawText?: string;
      chats?: unknown[];
    }
  ) =>
    request<{ session: WhatsAppSession; historySync: NonNullable<WhatsAppSession['historySync']> }>(
      '/whatsapp/import-history',
      tenantId,
      { method: 'POST', body: JSON.stringify(body) }
    ),
  reconnectWhatsApp: (tenantId: string) =>
    request<{ session: WhatsAppSession; liveConnected?: boolean }>('/whatsapp/reconnect', tenantId, { method: 'POST' }),
  disconnectWhatsApp: (tenantId: string, options?: { clearAuth?: boolean; confirmReset?: boolean }) =>
    request<{ session: WhatsAppSession; liveConnected?: boolean; credentialsPreserved?: boolean }>(
      '/whatsapp/disconnect',
      tenantId,
      {
        method: 'POST',
        body: JSON.stringify({
          clearAuth: Boolean(options?.clearAuth),
          confirmReset: Boolean(options?.confirmReset),
        }),
      }
    ),
  getWhatsAppDiagnostics: (tenantId: string) =>
    request<{ diagnostics: Record<string, unknown> }>('/whatsapp/diagnostics', tenantId),
  runWhatsAppSafeRecovery: (tenantId: string) =>
    request<{
      action: string;
      message: string;
      credentialsPreserved: boolean;
      session: WhatsAppSession;
      diagnostics: Record<string, unknown>;
    }>('/whatsapp/safe-recovery', tenantId, { method: 'POST' }),

  createContact: (tenantId: string, body: Partial<Contact>) =>
    request<{ contact: Contact }>('/contacts', tenantId, { method: 'POST', body: JSON.stringify(body) }),
  updateContact: (tenantId: string, id: string, body: Partial<Contact>) =>
    request<{ contact: Contact }>(`/contacts/${id}`, tenantId, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteContact: (tenantId: string, id: string) =>
    request<{ deleted: boolean }>(`/contacts/${id}`, tenantId, { method: 'DELETE' }),
  extractContactAI: (tenantId: string, id: string) =>
    request<{
      contact: Contact;
      updatedFields: string[];
      extractedStandard: Record<string, string>;
      extractedCustom: Record<string, string>;
    }>(`/contacts/${id}/extract-ai`, tenantId, { method: 'POST' }),
  receiveIncomingMessage: (
    tenantId: string,
    body: {
      phone: string;
      whatsappName?: string;
      content: string;
      chatType?: 'private' | 'group';
      groupSubject?: string;
      useAI?: boolean;
    }
  ) =>
    request<{
      contact: Contact;
      conversation: Conversation;
      message: Message;
      autoCreated: boolean;
      updatedFields: string[];
    }>('/whatsapp/incoming', tenantId, { method: 'POST', body: JSON.stringify(body) }),

  createTag: (tenantId: string, name: string, color: string) =>
    request<{ tag: Tag }>('/tags', tenantId, { method: 'POST', body: JSON.stringify({ name, color }) }),
  deleteTag: (tenantId: string, id: string) =>
    request<{ deleted: boolean }>(`/tags/${id}`, tenantId, { method: 'DELETE' }),
  bulkUpdateContactTags: (
    tenantId: string,
    body: { contactIds: string[]; mode: 'add' | 'remove' | 'replace' | 'clear'; tags?: string[] }
  ) =>
    request<{ ok: boolean; updatedCount: number; mode: string }>('/contacts/bulk-tags', tenantId, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  createCustomField: (tenantId: string, body: Partial<CustomField>) =>
    request<{ field: CustomField }>('/custom-fields', tenantId, { method: 'POST', body: JSON.stringify(body) }),
  updateCustomField: (
    tenantId: string,
    id: string,
    body: Partial<CustomField> & { confirmTypeConversion?: boolean }
  ) =>
    request<{ field: CustomField }>(`/custom-fields/${id}`, tenantId, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  getCustomFieldDependencies: (tenantId: string, id: string) =>
    request<{ dependencies: import('../types').CustomFieldDependencies }>(
      `/custom-fields/${id}/dependencies`,
      tenantId
    ),
  previewCustomFieldTypeConversion: (
    tenantId: string,
    id: string,
    body: { targetType: CustomField['fieldType']; options?: string[] }
  ) =>
    request<{ preview: import('../types').CustomFieldTypeConversionPreview }>(
      `/custom-fields/${id}/type-conversion-preview`,
      tenantId,
      { method: 'POST', body: JSON.stringify(body) }
    ),
  duplicateCustomField: (tenantId: string, id: string) =>
    request<{ field: CustomField }>(`/custom-fields/${id}/duplicate`, tenantId, { method: 'POST' }),
  archiveCustomField: (tenantId: string, id: string) =>
    request<{ field: CustomField }>(`/custom-fields/${id}/archive`, tenantId, { method: 'POST' }),
  restoreCustomField: (tenantId: string, id: string) =>
    request<{ field: CustomField }>(`/custom-fields/${id}/restore`, tenantId, { method: 'POST' }),
  reorderCustomFields: (tenantId: string, orderedIds: string[]) =>
    request<{ fields: CustomField[] }>('/custom-fields/reorder', tenantId, {
      method: 'POST',
      body: JSON.stringify({ orderedIds }),
    }),
  bulkCustomFields: (
    tenantId: string,
    body: { ids: string[]; action: 'archive' | 'restore' | 'delete'; clearValues?: boolean }
  ) =>
    request<{
      ok: boolean;
      action: string;
      succeeded: string[];
      blocked: Array<{ id: string; name: string; reasons: string[] }>;
    }>('/custom-fields/bulk', tenantId, { method: 'POST', body: JSON.stringify(body) }),
  deleteCustomField: (tenantId: string, id: string, options?: { clearValues?: boolean }) =>
    request<{ deleted: boolean; clearedRecords: number; fieldKey: string }>(
      `/custom-fields/${id}?clearValues=${options?.clearValues === true ? 'true' : 'false'}`,
      tenantId,
      { method: 'DELETE' }
    ),

  getConversations: (tenantId: string, type?: 'private' | 'group') =>
    request<{ conversations: Conversation[] }>(`/conversations${type ? `?type=${type}` : ''}`, tenantId),
  getConversationMessages: (tenantId: string, id: string, options?: { limit?: number; before?: string }) => {
    const params = new URLSearchParams();
    if (options?.limit) params.set('limit', String(options.limit));
    if (options?.before) params.set('before', options.before);
    const qs = params.toString();
    return request<{
      conversation: Conversation;
      messages: Message[];
      notes: ConversationNote[];
      hasMore?: boolean;
      nextCursor?: string | null;
    }>(`/conversations/${id}/messages${qs ? `?${qs}` : ''}`, tenantId);
  },
  markConversationRead: (tenantId: string, id: string) =>
    request<{ ok: boolean; changed: boolean; conversation: Conversation }>(`/conversations/${id}/read`, tenantId),
  retryMessage: (tenantId: string, messageId: string) =>
    request<{ message: Message; conversation: Conversation }>(`/messages/${messageId}/retry`, tenantId, {
      method: 'POST',
    }),
  sendMessage: (
    tenantId: string,
    id: string,
    body: {
      content: string;
      senderType?: 'agent' | 'ai' | 'contact';
      senderName?: string;
      quotedMessageContent?: string;
      idempotencyKey?: string;
      clientMessageId?: string;
    }
  ) =>
    request<{
      message: Message;
      conversation: Conversation;
      deliveryError?: string;
      cancelled?: boolean;
      deduplicated?: boolean;
    }>(`/conversations/${id}/messages`, tenantId, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateConversation: (tenantId: string, id: string, body: Partial<Conversation>) =>
    request<{ conversation: Conversation }>(`/conversations/${id}`, tenantId, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  addNote: (tenantId: string, id: string, content: string, userName?: string) =>
    request<{ note: ConversationNote }>(`/conversations/${id}/notes`, tenantId, {
      method: 'POST',
      body: JSON.stringify({ content, userName }),
    }),

  createOpportunity: (tenantId: string, body: Partial<Opportunity>) =>
    request<{ opportunity: Opportunity }>('/opportunities', tenantId, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateOpportunity: (tenantId: string, id: string, body: Partial<Opportunity>) =>
    request<{ opportunity: Opportunity }>(`/opportunities/${id}`, tenantId, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteOpportunity: (tenantId: string, id: string) =>
    request<{ deleted: boolean }>(`/opportunities/${id}`, tenantId, { method: 'DELETE' }),

  createPipeline: (
    tenantId: string,
    body: {
      name: string;
      description?: string;
      stages?: Array<{ name: string; probability?: number; color?: string; description?: string }>;
    }
  ) => request<{ pipeline: Pipeline }>('/pipelines', tenantId, { method: 'POST', body: JSON.stringify(body) }),
  updatePipeline: (
    tenantId: string,
    pipelineId: string,
    body: {
      name?: string;
      description?: string;
      order?: number;
      isDefault?: boolean;
      settings?: { allowEmptyDeals?: boolean; currency?: string };
    }
  ) =>
    request<{ pipeline: Pipeline }>(`/pipelines/${pipelineId}`, tenantId, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  getPipelineDependencies: (tenantId: string, pipelineId: string) =>
    request<{ dependencies: import('../types').PipelineDependencies }>(
      `/pipelines/${pipelineId}/dependencies`,
      tenantId
    ),
  duplicatePipeline: (tenantId: string, pipelineId: string) =>
    request<{ pipeline: Pipeline }>(`/pipelines/${pipelineId}/duplicate`, tenantId, { method: 'POST' }),
  archivePipeline: (tenantId: string, pipelineId: string) =>
    request<{ pipeline: Pipeline }>(`/pipelines/${pipelineId}/archive`, tenantId, { method: 'POST' }),
  restorePipeline: (tenantId: string, pipelineId: string) =>
    request<{ pipeline: Pipeline }>(`/pipelines/${pipelineId}/restore`, tenantId, { method: 'POST' }),
  reorderPipelines: (tenantId: string, orderedIds: string[]) =>
    request<{ pipelines: Pipeline[] }>('/pipelines/reorder', tenantId, {
      method: 'POST',
      body: JSON.stringify({ orderedIds }),
    }),
  migratePipelineDeals: (
    tenantId: string,
    pipelineId: string,
    body: { targetPipelineId: string; targetStageId: string; sourceStageId?: string }
  ) =>
    request<{ ok: boolean; moved: number; movedIds: string[] }>(`/pipelines/${pipelineId}/migrate-deals`, tenantId, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deletePipeline: (
    tenantId: string,
    pipelineId: string,
    options?: { migrateToPipelineId?: string; migrateToStageId?: string }
  ) => {
    const qs = new URLSearchParams();
    if (options?.migrateToPipelineId) qs.set('migrateToPipelineId', options.migrateToPipelineId);
    if (options?.migrateToStageId) qs.set('migrateToStageId', options.migrateToStageId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ deleted: boolean; migratedDeals: number }>(`/pipelines/${pipelineId}${suffix}`, tenantId, {
      method: 'DELETE',
    });
  },
  addPipelineStage: (
    tenantId: string,
    pipelineId: string,
    body: { name: string; probability?: number; position?: number; color?: string; description?: string }
  ) =>
    request<{ pipeline: Pipeline; stage: Pipeline['stages'][number] }>(`/pipelines/${pipelineId}/stages`, tenantId, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getPipelineStageDependencies: (tenantId: string, pipelineId: string, stageId: string) =>
    request<{ dependencies: import('../types').StageDependencies }>(
      `/pipelines/${pipelineId}/stages/${stageId}/dependencies`,
      tenantId
    ),
  updatePipelineStage: (
    tenantId: string,
    pipelineId: string,
    stageId: string,
    body: {
      name?: string;
      probability?: number;
      direction?: 'up' | 'down';
      position?: number;
      color?: string;
      description?: string;
      status?: 'active' | 'archived';
    }
  ) =>
    request<{ pipeline: Pipeline; stage: Pipeline['stages'][number] }>(
      `/pipelines/${pipelineId}/stages/${stageId}`,
      tenantId,
      { method: 'PATCH', body: JSON.stringify(body) }
    ),
  deletePipelineStage: (
    tenantId: string,
    pipelineId: string,
    stageId: string,
    options?: { migrateToStageId?: string }
  ) => {
    const suffix = options?.migrateToStageId
      ? `?migrateToStageId=${encodeURIComponent(options.migrateToStageId)}`
      : '';
    return request<{ pipeline: Pipeline; fallbackStageId: string; migratedDeals: number }>(
      `/pipelines/${pipelineId}/stages/${stageId}${suffix}`,
      tenantId,
      { method: 'DELETE' }
    );
  },

  listWorkflowFolders: (tenantId: string) =>
    request<{ folders: WorkflowFolder[] }>('/workflow-folders', tenantId),
  createWorkflowFolder: (
    tenantId: string,
    body: { name: string; description?: string; color?: string; icon?: string; parentId?: string | null }
  ) =>
    request<{ folder: WorkflowFolder }>('/workflow-folders', tenantId, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateWorkflowFolder: (
    tenantId: string,
    folderId: string,
    body: { name?: string; description?: string | null; color?: string | null; icon?: string | null; parentId?: string | null; order?: number }
  ) =>
    request<{ folder: WorkflowFolder }>(`/workflow-folders/${folderId}`, tenantId, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteWorkflowFolder: (tenantId: string, folderId: string) =>
    request<{ deleted: boolean; movedWorkflowsCount: number; reparentedFoldersCount: number; folderName: string }>(
      `/workflow-folders/${folderId}`,
      tenantId,
      { method: 'DELETE' }
    ),

  createWorkflow: (tenantId: string, body: Partial<Workflow>) =>
    request<{ workflow: Workflow }>('/workflows', tenantId, { method: 'POST', body: JSON.stringify(body) }),
  updateWorkflow: (tenantId: string, id: string, body: Partial<Workflow>) =>
    request<{ workflow: Workflow }>(`/workflows/${id}`, tenantId, { method: 'PATCH', body: JSON.stringify(body) }),
  renameWorkflow: (tenantId: string, id: string, name: string) =>
    request<{ workflow: Workflow }>(`/workflows/${id}/rename`, tenantId, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    }),
  moveWorkflowToFolder: (tenantId: string, id: string, folderId: string | null) =>
    request<{ workflow: Workflow; folderId: string | null }>(`/workflows/${id}/move`, tenantId, {
      method: 'POST',
      body: JSON.stringify({ folderId }),
    }),
  archiveWorkflow: (tenantId: string, id: string) =>
    request<{ workflow: Workflow }>(`/workflows/${id}/archive`, tenantId, { method: 'POST' }),
  restoreWorkflow: (tenantId: string, id: string) =>
    request<{ workflow: Workflow }>(`/workflows/${id}/restore`, tenantId, { method: 'POST' }),
  getWorkflowDependencies: (tenantId: string, id: string) =>
    request<{ dependencies: WorkflowDependencies }>(`/workflows/${id}/dependencies`, tenantId),
  duplicateWorkflow: (tenantId: string, id: string) =>
    request<{ workflow: Workflow }>(`/workflows/${id}/duplicate`, tenantId, { method: 'POST' }),
  deleteWorkflow: (tenantId: string, id: string) =>
    request<{ deleted: boolean }>(`/workflows/${id}`, tenantId, { method: 'DELETE' }),
  testRunWorkflow: (tenantId: string, id: string, payload?: Record<string, any>) =>
    request<{ workflow: Workflow; execution: WorkflowExecution }>(`/workflows/${id}/test-run`, tenantId, {
      method: 'POST',
      body: JSON.stringify({ payload }),
    }),

  getAIProviders: (tenantId: string) =>
    request<{ providers: AIProviderConfig[] }>('/ai/providers', tenantId),
  createAIProvider: (tenantId: string, body: Partial<AIProviderConfig>) =>
    request<{ provider: AIProviderConfig }>('/ai/providers', tenantId, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteAIProvider: (tenantId: string, id: string) =>
    request<{ deleted: boolean }>(`/ai/providers/${id}`, tenantId, { method: 'DELETE' }),
  createAgent: (tenantId: string, body: Partial<AIAgent>) =>
    request<{ agent: AIAgent }>('/ai/agents', tenantId, { method: 'POST', body: JSON.stringify(body) }),
  updateAgent: (tenantId: string, id: string, body: Partial<AIAgent>) =>
    request<{ agent: AIAgent }>(`/ai/agents/${id}`, tenantId, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteAgent: (tenantId: string, id: string) =>
    request<{ deleted: boolean }>(`/ai/agents/${id}`, tenantId, { method: 'DELETE' }),
  suggestReply: (tenantId: string, conversationId: string) =>
    request<{ reply: string; shouldHandoff: boolean; confidence: number; intent: string }>(
      '/ai/suggest-reply',
      tenantId,
      { method: 'POST', body: JSON.stringify({ conversationId }) }
    ),
  summarizeConversation: (tenantId: string, conversationId: string) =>
    request<{
      summary: string;
      customerNeed: string;
      objections: string;
      interestLevel: string;
      intent: string;
      nextStep: string;
    }>('/ai/summarize', tenantId, { method: 'POST', body: JSON.stringify({ conversationId }) }),
  testAgent: (
    tenantId: string,
    agentId: string,
    message: string,
    history?: Array<{ role: 'user' | 'assistant'; content: string }>,
    attachments?: Array<{
      type: 'image' | 'audio';
      mimeType: string;
      dataBase64: string;
      fileName?: string;
      durationSeconds?: number;
    }>
  ) =>
    request<{
      reply: string;
      intent: string;
      confidence: number;
      shouldHandoff: boolean;
      matchedSources: string[];
      actionsExecuted?: Array<{ actionId: string; status: string; durationMs: number; summary?: string }>;
      latencyMs?: number;
      model?: string;
      providerName?: string;
      incomingMessage?: string;
    }>(`/ai/agents/${agentId}/test`, tenantId, {
      method: 'POST',
      body: JSON.stringify({
        message,
        history,
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
      }),
    }),

  // Rebuilt GHL-style AI Engine (v2)
  getAIv2Providers: (tenantId: string) =>
    request<{ providers: AIProviderRecordPublic[] }>('/ai/v2/providers', tenantId),
  createAIv2Provider: (
    tenantId: string,
    body: {
      name: string;
      adapterType: AIAdapterType;
      providerLabel?: string;
      apiKey: string;
      baseUrl?: string;
      organizationId?: string;
      projectId?: string;
      isDefault?: boolean;
      defaultModel?: string;
      discoveredModels?: AIDiscoveredModel[];
      workingModelsCount?: number;
      status?: AIProviderStatus;
      temperature?: number;
      maxOutputTokens?: number;
      timeoutMs?: number;
      streamingEnabled?: boolean;
    }
  ) =>
    request<{ provider: AIProviderRecordPublic }>('/ai/v2/providers', tenantId, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateAIv2Provider: (
    tenantId: string,
    id: string,
    body: Partial<{
      name: string;
      adapterType: AIAdapterType;
      providerLabel: string;
      apiKey: string;
      baseUrl: string;
      organizationId: string;
      projectId: string;
      enabled: boolean;
      isDefault: boolean;
      defaultModel: string;
      temperature: number;
      maxOutputTokens: number;
      timeoutMs: number;
      streamingEnabled: boolean;
      fallbackProviderId: string;
      fallbackModel: string;
    }>
  ) =>
    request<{ provider: AIProviderRecordPublic }>(`/ai/v2/providers/${id}`, tenantId, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteAIv2Provider: (tenantId: string, id: string) =>
    request<{ deleted: boolean }>(`/ai/v2/providers/${id}`, tenantId, { method: 'DELETE' }),
  probeAIv2ProviderKey: (
    tenantId: string,
    body: {
      adapterType: AIAdapterType;
      apiKey: string;
      baseUrl?: string;
      organizationId?: string;
      projectId?: string;
      timeoutMs?: number;
      verifyModels?: boolean;
    }
  ) =>
    request<{
      ok: boolean;
      latencyMs: number;
      totalDiscovered: number;
      chatModelsCount: number;
      workingModelsCount: number;
      supportsDiscovery: boolean;
      detectedAdapterType?: AIAdapterType;
      sampleModels: string[];
      models: AIDiscoveredModel[];
    }>('/ai/v2/providers/probe-key', tenantId, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  testAIv2Provider: (tenantId: string, id: string, verifyModels = true) =>
    request<{
      ok: boolean;
      result?: {
        ok: boolean;
        latencyMs: number;
        modelsCount: number;
        totalDiscovered: number;
        chatModelsCount: number;
        workingModelsCount: number;
        detectedAdapterType?: AIAdapterType;
        sampleModels: string[];
        models: AIDiscoveredModel[];
      };
      error?: string;
      provider?: AIProviderRecordPublic;
    }>(`/ai/v2/providers/${id}/test`, tenantId, {
      method: 'POST',
      body: JSON.stringify({ verifyModels }),
    }),
  discoverAIv2Models: (tenantId: string, id: string, verifyWorking = true) =>
    request<{
      models: AIDiscoveredModel[];
      workingModelsCount?: number;
      chatModelsCount?: number;
      totalDiscovered?: number;
      supportsDiscovery: boolean;
      provider: AIProviderRecordPublic;
    }>(`/ai/v2/providers/${id}/discover-models`, tenantId, {
      method: 'POST',
      body: JSON.stringify({ verifyWorking }),
    }),
  setDefaultAIv2Provider: (tenantId: string, id: string) =>
    request<{ provider: AIProviderRecordPublic }>(`/ai/v2/providers/${id}/set-default`, tenantId, {
      method: 'POST',
    }),
  getAIv2Actions: (tenantId: string) =>
    request<{ actions: AIActionDefinitionPublic[] }>('/ai/v2/actions', tenantId),
  updateAIv2Action: (
    tenantId: string,
    actionId: string,
    body: { enabled: boolean; config?: Record<string, unknown> }
  ) =>
    request<{ actions: AIActionDefinitionPublic[] }>(`/ai/v2/actions/${actionId}`, tenantId, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  testAIv2Action: (tenantId: string, actionId: string, args: Record<string, unknown>) =>
    request<{ execution: AIActionExecutionRecord }>(`/ai/v2/actions/${actionId}/test`, tenantId, {
      method: 'POST',
      body: JSON.stringify({ args }),
    }),
  getAIv2ActionExecutions: (tenantId: string) =>
    request<{ executions: AIActionExecutionRecord[] }>('/ai/v2/action-executions', tenantId),
  getAIv2ExecutionLogs: (tenantId: string) =>
    request<{ logs: AIExecutionLogRecord[]; legacyBackup: unknown }>('/ai/v2/execution-logs', tenantId),
  getGroupLiveReplyLogs: (tenantId: string, limit = 100) =>
    request<{ logs: GroupLiveReplyLogRecord[] }>(`/ai/v2/group-live-reply/logs?limit=${limit}`, tenantId),
  getGroupLiveReplyJobs: (tenantId: string, status?: string, limit = 100) =>
    request<{ jobs: GroupLiveReplyJob[] }>(
      `/ai/v2/group-live-reply/jobs?limit=${limit}${status ? `&status=${encodeURIComponent(status)}` : ''}`,
      tenantId
    ),
  processDueGroupLiveReplyJobs: (tenantId: string) =>
    request<{ summary: { processed: number; completed: number; deferred: number; skipped: number; failed: number } }>(
      '/ai/v2/group-live-reply/process-due',
      tenantId,
      { method: 'POST' }
    ),
  getAIv2Health: (tenantId: string) =>
    request<AIHealthResponse>('/ai/v2/health', tenantId),
  getAIAutoReplyJobs: (tenantId: string, status?: string, limit = 100) =>
    request<{ jobs: AIAutoReplyJob[] }>(
      `/ai/v2/auto-reply-queue/jobs?limit=${limit}${status ? `&status=${encodeURIComponent(status)}` : ''}`,
      tenantId
    ),
  processDueAIAutoReplyJobs: (tenantId: string) =>
    request<{ summary: { processed: number; completed: number; deferred: number; skipped: number; failed: number; retried: number } }>(
      '/ai/v2/auto-reply-queue/process-due',
      tenantId,
      { method: 'POST' }
    ),
  getAIv2AgentRuntimeConfig: (tenantId: string, agentId: string) =>
    request<{ config: AIAgentRuntimeConfig }>(`/ai/v2/agents/${agentId}/runtime-config`, tenantId),
  updateAIv2AgentRuntimeConfig: (
    tenantId: string,
    agentId: string,
    body: Partial<AIAgentRuntimeConfig>
  ) =>
    request<{ config: AIAgentRuntimeConfig; agent: AIAgent }>(
      `/ai/v2/agents/${agentId}/runtime-config`,
      tenantId,
      { method: 'PATCH', body: JSON.stringify(body) }
    ),

  createKnowledgeDoc: (tenantId: string, body: Partial<KnowledgeDocument>) =>
    request<{ doc: KnowledgeDocument }>('/knowledge', tenantId, { method: 'POST', body: JSON.stringify(body) }),
  deleteKnowledgeDoc: (tenantId: string, id: string) =>
    request<{ deleted: boolean }>(`/knowledge/${id}`, tenantId, { method: 'DELETE' }),

  // Media sending, incoming retry & contact avatar refresh
  sendMedia: (
    tenantId: string,
    conversationId: string,
    body: {
      dataUrl: string;
      mimeType: string;
      fileName?: string;
      caption?: string;
      isVoiceNote?: boolean;
      isSticker?: boolean;
      durationSeconds?: number;
      idempotencyKey?: string;
    }
  ) =>
    request<{
      message: Message;
      conversation: Conversation;
      deduplicated?: boolean;
      deliveryError?: string;
    }>(`/conversations/${conversationId}/media`, tenantId, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  retryMessageMedia: (tenantId: string, messageId: string) =>
    request<{ message: Message; recovered: boolean }>(`/messages/${messageId}/retry-media`, tenantId, {
      method: 'POST',
    }),
  refreshContactAvatar: (tenantId: string, contactId: string) =>
    request<{ contact: Contact; updated: boolean; status: string; avatarUrl?: string }>(
      `/contacts/${contactId}/refresh-avatar`,
      tenantId,
      { method: 'POST' }
    ),

  // Business-scoped CRM Snippets
  getSnippets: (tenantId: string) =>
    request<{ snippets: Snippet[] }>('/snippets', tenantId),
  createSnippet: (tenantId: string, body: { title: string; content: string; category?: string; attachmentFileIds?: string[] }) =>
    request<{ snippet: Snippet }>('/snippets', tenantId, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateSnippet: (tenantId: string, id: string, body: { title?: string; content?: string; category?: string; attachmentFileIds?: string[] }) =>
    request<{ snippet: Snippet }>(`/snippets/${id}`, tenantId, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteSnippet: (tenantId: string, id: string) =>
    request<{ ok: boolean; id: string }>(`/snippets/${id}`, tenantId, {
      method: 'DELETE',
    }),

  // Universal Event Registry & Custom Webhook Triggers
  getAutomationEvents: (tenantId: string, params?: { category?: string; search?: string; channel?: string }) => {
    const qs = new URLSearchParams();
    if (params?.category) qs.set('category', params.category);
    if (params?.search) qs.set('search', params.search);
    if (params?.channel) qs.set('channel', params.channel);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      categories: TriggerLibraryCategory[];
      events: RegisteredEventDefinition[];
      categoryCounts: Record<string, number>;
    }>(`/automation/events${suffix}`, tenantId);
  },
  registerCustomEvent: (
    tenantId: string,
    body: {
      eventId: string;
      displayName: string;
      description?: string;
      category?: string;
      examplePayload?: Record<string, unknown>;
    }
  ) =>
    request<{ event: RegisteredEventDefinition }>('/automation/events/register', tenantId, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  publishCustomEvent: (
    tenantId: string,
    body: { eventName: string; idempotencyKey?: string; payload?: Record<string, unknown> }
  ) =>
    request<{ result: Record<string, unknown> }>('/automation/events/publish', tenantId, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getWebhookTriggers: (tenantId: string) =>
    request<{ webhooks: WebhookTriggerPublic[] }>('/automation/webhooks', tenantId),
  createWebhookTrigger: (
    tenantId: string,
    body: {
      name: string;
      description?: string;
      eventId?: string;
      authMode?: 'hmac' | 'bearer' | 'hmac_or_bearer';
      requiredFields?: string[];
      fieldMappings?: Array<{ sourcePath: string; targetField: string }>;
    }
  ) =>
    request<{ webhook: WebhookTriggerPublic; secret: string }>('/automation/webhooks', tenantId, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateWebhookTrigger: (tenantId: string, id: string, body: Record<string, unknown>) =>
    request<{ webhook: WebhookTriggerPublic }>(`/automation/webhooks/${id}`, tenantId, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  rotateWebhookSecret: (tenantId: string, id: string) =>
    request<{ webhook: WebhookTriggerPublic; secret: string }>(
      `/automation/webhooks/${id}/rotate-secret`,
      tenantId,
      { method: 'POST' }
    ),
  deleteWebhookTrigger: (tenantId: string, id: string) =>
    request<{ deleted: boolean }>(`/automation/webhooks/${id}`, tenantId, { method: 'DELETE' }),
  getWebhookLogs: (tenantId: string, id: string) =>
    request<{ logs: WebhookDeliveryLog[] }>(`/automation/webhooks/${id}/logs`, tenantId),

  // GHL-Class Workflow Graph Builder & Action Engine (v2)
  getWorkflowV2Accounts: (tenantId: string) =>
    request<{ accounts: import('../types.ts').WorkflowConnectedAccountSummary[] }>('/workflows/v2/accounts', tenantId),
  getWorkflowV2Actions: (tenantId: string, params?: { category?: string; search?: string }) => {
    const qs = new URLSearchParams();
    if (params?.category) qs.set('category', params.category);
    if (params?.search) qs.set('search', params.search);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      actions: WorkflowActionDefinitionPublic[];
      connectedAccounts?: import('../types.ts').WorkflowConnectedAccountSummary[];
    }>(`/workflows/v2/actions${suffix}`, tenantId);
  },
  testWorkflowV2Action: (
    tenantId: string,
    actionId: string,
    body: { params?: Record<string, unknown>; contactId?: string; conversationId?: string; testMode?: boolean; variables?: Record<string, unknown> }
  ) =>
    request<{ result: { ok: boolean; output?: Record<string, unknown>; error?: string; simulated?: boolean } }>(
      `/workflows/v2/actions/${encodeURIComponent(actionId)}/test`,
      tenantId,
      { method: 'POST', body: JSON.stringify(body) }
    ),
  getWorkflowV2Variables: (tenantId: string, workflowId?: string, nodeId?: string) => {
    const qs = new URLSearchParams();
    if (workflowId) qs.set('workflowId', workflowId);
    if (nodeId) qs.set('nodeId', nodeId);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{ variables: WorkflowVariableField[] }>(`/workflows/v2/variables${suffix}`, tenantId);
  },
  getWorkflowV2Graph: (tenantId: string, workflowId: string) =>
    request<{
      workflow: Workflow;
      graph: WorkflowGraphDefinition;
      migrated: boolean;
      versions: WorkflowVersionSnapshot[];
    }>(`/workflows/v2/${workflowId}/graph`, tenantId),
  saveWorkflowV2Graph: (
    tenantId: string,
    workflowId: string,
    body: { graph: WorkflowGraphDefinition; name?: string; description?: string }
  ) =>
    request<{ workflow: Workflow; graph: WorkflowGraphDefinition; versions: WorkflowVersionSnapshot[] }>(
      `/workflows/v2/${workflowId}/graph`,
      tenantId,
      { method: 'PUT', body: JSON.stringify(body) }
    ),
  validateWorkflowV2: (tenantId: string, workflowId: string, graph?: WorkflowGraphDefinition) =>
    request<WorkflowValidationResult>(`/workflows/v2/${workflowId}/validate`, tenantId, {
      method: 'POST',
      body: JSON.stringify({ graph }),
    }),
  publishWorkflowV2: (tenantId: string, workflowId: string, note?: string) =>
    request<{ workflow: Workflow; snapshot: WorkflowVersionSnapshot; versions: WorkflowVersionSnapshot[] }>(
      `/workflows/v2/${workflowId}/publish`,
      tenantId,
      { method: 'POST', body: JSON.stringify({ note }) }
    ),
  getWorkflowV2Versions: (tenantId: string, workflowId: string) =>
    request<{ versions: WorkflowVersionSnapshot[] }>(`/workflows/v2/${workflowId}/versions`, tenantId),
  restoreWorkflowV2Version: (tenantId: string, workflowId: string, version: number) =>
    request<{ workflow: Workflow; graph: WorkflowGraphDefinition; versions: WorkflowVersionSnapshot[] }>(
      `/workflows/v2/${workflowId}/versions/${version}/restore`,
      tenantId,
      { method: 'POST' }
    ),
  testWorkflowV2: (
    tenantId: string,
    workflowId: string,
    body: { contactId?: string; triggerEvent?: string; payload?: Record<string, unknown> }
  ) =>
    request<{ execution: DurableWorkflowExecution }>(`/workflows/v2/${workflowId}/test`, tenantId, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getWorkflowV2Executions: (tenantId: string, workflowId?: string) => {
    const suffix = workflowId ? `?workflowId=${encodeURIComponent(workflowId)}` : '';
    return request<{ executions: DurableWorkflowExecution[]; migrationBackups: unknown[] }>(
      `/workflows/v2/executions${suffix}`,
      tenantId
    );
  },
  getWorkflowV2Execution: (tenantId: string, execId: string) =>
    request<{ execution: DurableWorkflowExecution }>(`/workflows/v2/executions/${execId}`, tenantId),
  pauseWorkflowV2Execution: (tenantId: string, execId: string) =>
    request<{ execution: DurableWorkflowExecution }>(`/workflows/v2/executions/${execId}/pause`, tenantId, {
      method: 'POST',
    }),
  resumeWorkflowV2Execution: (tenantId: string, execId: string) =>
    request<{ execution: DurableWorkflowExecution }>(`/workflows/v2/executions/${execId}/resume`, tenantId, {
      method: 'POST',
    }),
  cancelWorkflowV2Execution: (tenantId: string, execId: string) =>
    request<{ execution: DurableWorkflowExecution }>(`/workflows/v2/executions/${execId}/cancel`, tenantId, {
      method: 'POST',
    }),
  getWorkflowV2Capabilities: (tenantId: string) =>
    request<{ capabilities: import('../types.ts').WorkflowCapabilityEntry[] }>('/workflows/v2/capabilities', tenantId),
  getWorkflowV2Dlq: (tenantId: string, limit = 100) =>
    request<{ executions: DurableWorkflowExecution[] }>(`/workflows/v2/dlq?limit=${limit}`, tenantId),
  replayWorkflowV2Execution: (tenantId: string, execId: string, fromNodeId?: string) =>
    request<{ execution: DurableWorkflowExecution }>(`/workflows/v2/executions/${execId}/replay`, tenantId, {
      method: 'POST',
      body: JSON.stringify({ fromNodeId }),
    }),
  explainWorkflowV2: (tenantId: string, workflowId: string) =>
    request<{ report: import('../types.ts').WorkflowExplainReport }>(`/workflows/v2/${workflowId}/explain`, tenantId),

  // Platform persistence diagnostics & backups (Root Owner)
  getPersistenceStatus: () =>
    request<{ diagnostics: Record<string, unknown> }>('/platform/persistence-status', ''),
  getBackups: () =>
    request<{ backups: Array<Record<string, unknown>> }>('/platform/backups', ''),
  createBackup: () =>
    request<{ backup: Record<string, unknown> }>('/platform/backups', '', { method: 'POST' }),
};
