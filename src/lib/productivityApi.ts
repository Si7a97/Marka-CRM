import { getAuthToken } from './api.ts';
import type { DurableWorkflowExecution, Workflow, WorkflowGraphDefinition } from '../types.ts';

async function prodRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'Marka-SPA',
    ...((options.headers as Record<string, string> | undefined) || {}),
  };
  const token = getAuthToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 25_000);
  try {
    const res = await fetch(`/api/v1${path}`, {
      ...options,
      credentials: 'same-origin',
      headers,
      signal: options.signal || controller.signal,
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const err = new Error(String(data.error || `Request failed (${res.status})`)) as Error & {
        status?: number;
      };
      err.status = res.status;
      throw err;
    }
    return data as T;
  } finally {
    window.clearTimeout(timeout);
  }
}

// ==================== TYPES ====================
export interface SearchResultItem {
  id: string;
  type: string;
  title: string;
  subtitle?: string;
  status?: string;
  actionPage: string;
  meta?: string;
}

export interface SearchGroup {
  type: string;
  labelEn: string;
  labelAr: string;
  total: number;
  items: SearchResultItem[];
}

export interface UniversalSearchResponse {
  query: string;
  page?: number;
  limit?: number;
  total: number;
  groups: SearchGroup[];
  recentSearches: string[];
  recentItems?: RecentItem[];
}

export interface RecentItem {
  id: string;
  entityType: 'contact' | 'conversation' | 'opportunity' | 'task' | 'appointment' | 'invoice' | 'quote' | 'page';
  entityId: string;
  title: string;
  subtitle?: string;
  actionPage: string;
  visitedAt: string;
}

export type SavedViewEntity = 'contacts' | 'tasks' | 'opportunities';

export interface SavedViewFilters {
  search?: string;
  status?: string;
  assignedUserId?: string;
  tag?: string;
  dateFrom?: string;
  dateTo?: string;
  pipelineId?: string;
  stageId?: string;
  priority?: string;
  teamView?: string;
  customFields?: Record<string, string>;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  columns?: string[];
}

export interface SavedView {
  id: string;
  tenantId: string;
  entity: SavedViewEntity;
  name: string;
  ownerUserId: string;
  ownerName: string;
  shared: boolean;
  isDefault: boolean;
  order: number;
  filters: SavedViewFilters;
  createdAt: string;
  updatedAt: string;
}

export interface BulkActionResult {
  ok: boolean;
  action: string;
  total: number;
  succeeded: number;
  failed: number;
  errors: Array<{ id: string; reason: string }>;
}

export type ImportEntityType = 'contacts' | 'opportunities' | 'tasks';
export type ImportDuplicateStrategy = 'skip' | 'update' | 'create';

export interface ImportTargetField {
  key: string;
  labelEn: string;
  labelAr: string;
  required?: boolean;
  isCustom?: boolean;
}

export interface ImportPreviewResponse {
  fileToken: string;
  fileName: string;
  fileType: 'csv' | 'xlsx';
  delimiter?: string;
  worksheets: string[];
  selectedSheet: string;
  headers: string[];
  previewRows: Record<string, string>[];
  totalRows: number;
  targetFields: ImportTargetField[];
  suggestedMapping: Record<string, string>;
}

export interface ImportRowError {
  rowNumber: number;
  reason: string;
  rawSummary?: string;
}

export interface ImportValidationResponse {
  totalRows: number;
  validRows: number;
  invalidRows: number;
  duplicateRows: number;
  selectedSheet: string;
  errors: ImportRowError[];
  sampleValidated: Array<{
    rowNumber: number;
    mapped: Record<string, string>;
    status: 'valid' | 'invalid' | 'duplicate';
    reason?: string;
  }>;
}

export interface ImportJob {
  id: string;
  tenantId: string;
  entity: ImportEntityType;
  fileName: string;
  sheetName?: string;
  duplicateStrategy: ImportDuplicateStrategy;
  status: 'queued' | 'running' | 'completed' | 'cancelled' | 'failed';
  totalRows: number;
  processedRows: number;
  importedCount: number;
  updatedCount: number;
  skippedDuplicatesCount: number;
  invalidCount: number;
  failedCount: number;
  errors: ImportRowError[];
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface AutomationTemplate {
  id: string;
  category: string;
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

export const productivityApi = {
  // Search
  search: (q: string, opts?: { limit?: number; page?: number; types?: string[]; signal?: AbortSignal }) => {
    const qs = new URLSearchParams({ q });
    if (opts?.limit) qs.set('limit', String(opts.limit));
    if (opts?.page) qs.set('page', String(opts.page));
    if (opts?.types?.length) qs.set('types', opts.types.join(','));
    return prodRequest<UniversalSearchResponse>(`/search?${qs.toString()}`, { signal: opts?.signal });
  },
  getSearchSuggestions: () =>
    prodRequest<{ suggestions: string[]; recentSearches: string[] }>('/search/suggestions'),
  clearRecentSearches: () => prodRequest<{ ok: boolean }>('/search/recent', { method: 'DELETE' }),

  // Saved Views
  listViews: (entity: SavedViewEntity) => prodRequest<{ views: SavedView[] }>(`/views/${entity}`),
  createView: (
    entity: SavedViewEntity,
    input: { name: string; shared?: boolean; isDefault?: boolean; filters: SavedViewFilters }
  ) =>
    prodRequest<{ view: SavedView }>(`/views/${entity}`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateView: (
    entity: SavedViewEntity,
    id: string,
    patch: Partial<{ name: string; shared: boolean; isDefault: boolean; filters: SavedViewFilters }>
  ) =>
    prodRequest<{ view: SavedView }>(`/views/${entity}/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteView: (entity: SavedViewEntity, id: string) =>
    prodRequest<{ deleted: boolean }>(`/views/${entity}/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  reorderViews: (entity: SavedViewEntity, orderedIds: string[]) =>
    prodRequest<{ views: SavedView[] }>(`/views/${entity}/reorder`, {
      method: 'POST',
      body: JSON.stringify({ orderedIds }),
    }),

  // Bulk Actions
  bulkContacts: (ids: string[], action: string, payload?: Record<string, unknown>, idempotencyKey?: string) =>
    prodRequest<BulkActionResult>('/bulk/contacts', {
      method: 'POST',
      body: JSON.stringify({ ids, action, payload, idempotencyKey }),
    }),
  bulkTasks: (ids: string[], action: string, payload?: Record<string, unknown>, idempotencyKey?: string) =>
    prodRequest<BulkActionResult>('/bulk/tasks', {
      method: 'POST',
      body: JSON.stringify({ ids, action, payload, idempotencyKey }),
    }),
  bulkOpportunities: (ids: string[], action: string, payload?: Record<string, unknown>, idempotencyKey?: string) =>
    prodRequest<BulkActionResult>('/bulk/opportunities', {
      method: 'POST',
      body: JSON.stringify({ ids, action, payload, idempotencyKey }),
    }),

  // Recent Items
  listRecentItems: () => prodRequest<{ items: RecentItem[] }>('/recent-items'),
  recordRecentItem: (input: {
    entityType: RecentItem['entityType'];
    entityId: string;
    title: string;
    subtitle?: string;
    actionPage: string;
  }) =>
    prodRequest<{ items: RecentItem[] }>('/recent-items', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  removeRecentItem: (id: string) =>
    prodRequest<{ items: RecentItem[] }>(`/recent-items/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  clearRecentItems: () => prodRequest<{ ok: boolean; items: RecentItem[] }>('/recent-items', { method: 'DELETE' }),

  // Contextual Help
  getDismissedTips: () => prodRequest<{ tipIds: string[] }>('/help/dismissed'),
  dismissTip: (tipId: string) =>
    prodRequest<{ tipIds: string[] }>('/help/dismiss', {
      method: 'POST',
      body: JSON.stringify({ tipId }),
    }),

  // Import Assistant
  previewImport: (input: {
    entity: ImportEntityType;
    fileName?: string;
    dataBase64?: string;
    storageFileId?: string;
    sheetName?: string;
  }) =>
    prodRequest<ImportPreviewResponse>('/imports/preview', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  validateImport: (input: {
    fileToken: string;
    entity: ImportEntityType;
    sheetName?: string;
    mapping: Record<string, string>;
  }) =>
    prodRequest<ImportValidationResponse>('/imports/validate', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  startImport: (input: {
    fileToken: string;
    entity: ImportEntityType;
    sheetName?: string;
    mapping: Record<string, string>;
    duplicateStrategy: ImportDuplicateStrategy;
    excludeInvalidRows?: boolean;
    idempotencyKey?: string;
  }) =>
    prodRequest<{ job: ImportJob; deduplicated?: boolean }>('/imports/start', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  listImports: () => prodRequest<{ jobs: ImportJob[] }>('/imports'),
  getImportJob: (jobId: string) => prodRequest<{ job: ImportJob }>(`/imports/${encodeURIComponent(jobId)}`),
  cancelImportJob: (jobId: string) =>
    prodRequest<{ job: ImportJob }>(`/imports/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' }),
  downloadImportErrorsCsv: async (jobId: string) => {
    const token = getAuthToken();
    const res = await fetch(`/api/v1/imports/${encodeURIComponent(jobId)}/errors.csv`, {
      credentials: 'same-origin',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new Error('Failed to download error report.');
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `import-errors-${jobId}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  },

  // Automation Extras
  listAutomationTemplates: () => prodRequest<{ templates: AutomationTemplate[] }>('/automation/templates'),
  installAutomationTemplate: (id: string, name?: string) =>
    prodRequest<{ workflow: Workflow; template: AutomationTemplate }>(
      `/automation/templates/${encodeURIComponent(id)}/install`,
      {
        method: 'POST',
        body: JSON.stringify(name ? { name } : {}),
      }
    ),
  getAutomationSuggestions: () => prodRequest<{ suggestions: AutomationSuggestion[] }>('/automation/suggestions'),
  explainWorkflow: (id: string) =>
    prodRequest<{ explanation: WorkflowExplanation }>(
      `/automation/workflows/${encodeURIComponent(id)}/explain`,
      { method: 'POST' }
    ),
  retryExecution: (execId: string) =>
    prodRequest<{
      ok: boolean;
      execution: DurableWorkflowExecution;
      skippedCompletedNodes: string[];
      classification: { kind: 'temporary' | 'permanent'; explanationEn: string; explanationAr: string };
    }>(`/automation/executions/${encodeURIComponent(execId)}/retry`, { method: 'POST' }),
};
