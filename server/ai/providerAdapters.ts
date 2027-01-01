import crypto from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
import type {
  AIActionParameterSchema,
  AIAdapterType,
  AIDiscoveredModel,
  AIErrorCategory,
} from '../../src/types.ts';
import {
  assignCostTiers,
  estimateModelCostUsdPer1M,
  isChatModelCandidate,
  sanitizeApiKey,
} from '../../src/lib/aiModelPricing.ts';
import {
  inferOpenAIAudioFormat,
  isSupportedAudioMime,
  isSupportedImageMime,
  normalizeMediaMime,
} from './mediaHelper.ts';

export const DEFAULT_MAX_RETRY_ATTEMPTS = 4;

export interface NormalizedAIError extends Error {
  category: AIErrorCategory;
  statusCode?: number;
  retryable: boolean;
  retryAfterMs?: number;
}

export function createAIError(
  message: string,
  category: AIErrorCategory,
  statusCode?: number,
  retryable = false,
  retryAfterMs?: number
): NormalizedAIError {
  const err = new Error(message) as NormalizedAIError;
  err.category = category;
  err.statusCode = statusCode;
  err.retryable = retryable;
  if (typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    err.retryAfterMs = retryAfterMs;
  }
  return err;
}

export interface ChatToolDefinition {
  name: string;
  description: string;
  parameters: AIActionParameterSchema;
}

export interface ChatToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatMediaPart {
  type: 'image' | 'audio';
  mimeType: string;
  dataBase64: string;
  fileName?: string;
  durationSeconds?: number;
}

export interface ChatMessageInput {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  name?: string;
  toolCallId?: string;
  toolCalls?: ChatToolCall[];
  media?: ChatMediaPart[];
}

export interface ProviderCredentials {
  adapterType: AIAdapterType;
  apiKey: string;
  baseUrl?: string;
  organizationId?: string;
  projectId?: string;
}

export interface ChatCompletionRequest {
  model: string;
  messages: ChatMessageInput[];
  tools?: ChatToolDefinition[];
  temperature?: number;
  topP?: number;
  topK?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
  /**
   * Optional progressive per-attempt timeout schedule (fastest -> slowest), up to 4 attempts.
   * Example: [8_000, 15_000, 25_000, 40_000].
   */
  attemptTimeoutsMs?: number[];
  /** Override maximum retry attempts (1..4). Defaults to 4 with progressive timeouts. */
  maxAttempts?: number;
  /** Hints low-latency conversational mode (e.g. minimal thinking on Gemini Helium). */
  fastMode?: boolean;
  stream?: boolean;
  onDelta?: (chunk: string) => void;
  signal?: AbortSignal;
}

export interface ChatCompletionResponse {
  text: string;
  toolCalls: ChatToolCall[];
  finishReason?: string;
  tokenUsage?: {
    promptTokens?: number;
    completionTokens?: number;
    thoughtTokens?: number;
    totalTokens?: number;
  };
  latencyMs: number;
  model: string;
  attemptsUsed?: number;
}

export function normalizeBaseUrl(raw: string | undefined, fallback: string): string {
  let trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return fallback;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    trimmed = `https://${trimmed}`;
  }
  return trimmed;
}

export function validateSafeProviderUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw createAIError('Invalid provider base URL format.', 'auth_error', 400, false);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw createAIError('Provider base URL must use https:// or http://.', 'auth_error', 400, false);
  }
  // Block cloud metadata SSRF targets
  const host = parsed.hostname.toLowerCase();
  if (host === '169.254.169.254' || host === 'metadata.google.internal') {
    throw createAIError('Provider base URL points to a blocked metadata address.', 'permission_denied', 403, false);
  }
  return parsed;
}

function resolveVersionedBaseUrl(rawUrl: string | undefined, fallback: string): string {
  const raw = normalizeBaseUrl(rawUrl, fallback);
  const parsed = validateSafeProviderUrl(raw);
  return parsed.pathname === '/' || parsed.pathname === '' ? `${raw}/v1` : raw;
}

function sanitizeErrorSnippet(bodyText: string): string {
  let msg = bodyText || '';
  try {
    const parsed = JSON.parse(msg) as { error?: { message?: string } | string; message?: string; detail?: string };
    if (typeof parsed?.error === 'object' && parsed.error?.message) {
      msg = parsed.error.message;
    } else if (typeof parsed?.error === 'string') {
      msg = parsed.error;
    } else if (typeof parsed?.message === 'string') {
      msg = parsed.message;
    } else if (typeof parsed?.detail === 'string') {
      msg = parsed.detail;
    }
  } catch {
    // plain text error body
  }
  return String(msg)
    .replace(/Bearer\s+[a-zA-Z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/sk-[a-zA-Z0-9_-]{6,}/g, '[REDACTED]')
    .replace(/AIza[a-zA-Z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/AQ\.[a-zA-Z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/gsk_[a-zA-Z0-9_-]{6,}/g, '[REDACTED]')
    .replace(/xai-[a-zA-Z0-9_-]{6,}/g, '[REDACTED]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220);
}

function parseRetryAfterHeader(headers?: Headers | Record<string, unknown> | null): number | undefined {
  if (!headers) return undefined;
  let raw: string | null = null;
  if (typeof (headers as Headers).get === 'function') {
    raw = (headers as Headers).get('retry-after');
  } else if (typeof headers === 'object') {
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === 'retry-after' && v !== undefined && v !== null) {
        raw = String(v);
        break;
      }
    }
  }
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const sec = Number(trimmed);
  if (Number.isFinite(sec) && sec > 0) {
    return Math.min(15_000, Math.max(500, Math.round(sec * 1000)));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) return Math.min(15_000, Math.max(500, Math.round(delta)));
  }
  return undefined;
}

function parseRetryAfterFromMessage(text: string): number | undefined {
  if (!text) return undefined;
  const match =
    text.match(/retry\s+(?:in|after)\s+(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds?)/i) ||
    text.match(/retryDelay["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)\s*(ms|s)/i);
  if (!match) return undefined;
  const val = Number(match[1]);
  if (!Number.isFinite(val) || val <= 0) return undefined;
  const unit = (match[2] || 's').toLowerCase();
  const ms = unit === 'ms' ? val : val * 1000;
  return Math.min(15_000, Math.max(500, Math.round(ms)));
}

function isPermanentQuotaError(lowerText: string): boolean {
  return (
    lowerText.includes('insufficient_quota') ||
    lowerText.includes('credit balance is too low') ||
    lowerText.includes('billing') ||
    /limit:\s*0\b/.test(lowerText) ||
    lowerText.includes('free_tier_requests') && lowerText.includes('limit: 0') ||
    lowerText.includes('per_day') && lowerText.includes('exceeded')
  );
}

function classifyHttpError(
  status: number,
  bodyText: string,
  providerLabel: string,
  retryAfterMs?: number
): NormalizedAIError {
  const safeSnippet = sanitizeErrorSnippet(bodyText);
  const lower = (safeSnippet || bodyText || '').toLowerCase();
  const hintRetryAfter = retryAfterMs ?? parseRetryAfterFromMessage(bodyText || safeSnippet);

  if (
    status === 408 ||
    status === 504 ||
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('deadline exceeded') ||
    lower.includes('requestaborted')
  ) {
    return createAIError(
      `${providerLabel} request timed out (${status || 408})${safeSnippet ? `: ${safeSnippet}` : '.'}`,
      'timeout',
      status || 408,
      true
    );
  }
  if (
    status === 429 ||
    lower.includes('rate limit') ||
    lower.includes('resource_exhausted') ||
    lower.includes('too many requests') ||
    lower.includes('insufficient_quota') ||
    lower.includes('exceeded your current quota') ||
    (status === 403 && (lower.includes('quota') || lower.includes('billing') || lower.includes('balance')))
  ) {
    const permanent = isPermanentQuotaError(lower);
    return createAIError(
      `${providerLabel} rate limit or quota reached (${status || 429})${safeSnippet ? `: ${safeSnippet}` : '.'}`,
      'rate_limit',
      status || 429,
      !permanent,
      hintRetryAfter
    );
  }
  if (
    status === 401 ||
    status === 403 ||
    lower.includes('invalid api key') ||
    lower.includes('invalid x-api-key') ||
    lower.includes('unauthorized') ||
    lower.includes('api_key_invalid')
  ) {
    return createAIError(
      `${providerLabel} authentication failed (${status})${safeSnippet ? `: ${safeSnippet}` : '. Check your API key.'}`,
      'auth_error',
      status,
      false
    );
  }
  if (status === 404 || lower.includes('model_not_found') || lower.includes('does not exist') || lower.includes('not found')) {
    return createAIError(`${providerLabel} model unavailable (${status}): ${safeSnippet}`, 'model_unavailable', status, false);
  }
  if (status >= 500 || lower.includes('overloaded') || lower.includes('unavailable') || lower.includes('internal error')) {
    return createAIError(
      `${providerLabel} server error (${status || 503})${safeSnippet ? `: ${safeSnippet}` : '.'}`,
      'unknown_error',
      status || 503,
      true,
      hintRetryAfter
    );
  }
  return createAIError(`${providerLabel} error (${status}): ${safeSnippet}`, 'unknown_error', status, false);
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs?: number,
  externalSignal?: AbortSignal
): Promise<Response> {
  const hasTimeout = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0;
  const ctrl = hasTimeout || externalSignal ? new AbortController() : null;
  const timer =
    hasTimeout && ctrl
      ? setTimeout(() => ctrl.abort(), Math.max(1000, timeoutMs))
      : null;
  if (timer && typeof timer.unref === 'function') timer.unref();
  const onExtAbort = () => ctrl?.abort();
  if (externalSignal && ctrl) {
    if (externalSignal.aborted) ctrl.abort();
    else externalSignal.addEventListener('abort', onExtAbort, { once: true });
  }
  try {
    return await fetch(url, ctrl ? { ...init, signal: ctrl.signal } : init);
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw createAIError(
        hasTimeout
          ? `Provider request timed out after ${timeoutMs}ms.`
          : 'Provider request was aborted.',
        'timeout',
        408,
        hasTimeout
      );
    }
    throw createAIError(
      `Network error reaching provider: ${err instanceof Error ? err.message : 'connection failed'}`,
      'unknown_error',
      502,
      true
    );
  } finally {
    if (timer) clearTimeout(timer);
    if (externalSignal && ctrl) externalSignal.removeEventListener('abort', onExtAbort);
  }
}

function buildAnthropicHeaders(apiKey: string, mode: 'x-api-key' | 'bearer'): Record<string, string> {
  const isOAuth = apiKey.startsWith('sk-ant-oat');
  const headers: Record<string, string> = {
    'anthropic-version': '2023-06-01',
    'Content-Type': 'application/json',
  };
  if (mode === 'bearer' || isOAuth) {
    headers.Authorization = `Bearer ${apiKey}`;
    if (isOAuth) headers['anthropic-beta'] = 'oauth-2025-04-20';
  } else {
    headers['x-api-key'] = apiKey;
  }
  return headers;
}

async function fetchAnthropicWithAuthFallback(
  url: string,
  apiKey: string,
  init: Omit<RequestInit, 'headers'>,
  timeoutMs?: number,
  externalSignal?: AbortSignal
): Promise<Response> {
  const primaryMode: 'x-api-key' | 'bearer' = apiKey.startsWith('sk-ant-oat') ? 'bearer' : 'x-api-key';
  const secondaryMode: 'x-api-key' | 'bearer' = primaryMode === 'bearer' ? 'x-api-key' : 'bearer';

  const firstRes = await fetchWithTimeout(
    url,
    { ...init, headers: buildAnthropicHeaders(apiKey, primaryMode) },
    timeoutMs,
    externalSignal
  );
  if (firstRes.status !== 401 && firstRes.status !== 403) {
    return firstRes;
  }
  // Consume body before retrying with alternate auth header (supports Bearer-only proxies & OAuth tokens)
  await firstRes.text().catch(() => '');
  return fetchWithTimeout(
    url,
    { ...init, headers: buildAnthropicHeaders(apiKey, secondaryMode) },
    timeoutMs,
    externalSignal
  );
}

export async function discoverModelsFromProvider(
  creds: ProviderCredentials,
  timeoutMs = 15_000
): Promise<{ models: AIDiscoveredModel[]; supportsDiscovery: boolean }> {
  const apiKey = sanitizeApiKey(creds.apiKey);
  if (!apiKey) {
    throw createAIError('API key is required to discover models.', 'auth_error', 400, false);
  }
  const now = new Date().toISOString();

  if (creds.adapterType === 'google_gemini') {
    const base = normalizeBaseUrl(creds.baseUrl, 'https://generativelanguage.googleapis.com/v1beta');
    validateSafeProviderUrl(base);
    const url = `${base}/models?key=${encodeURIComponent(apiKey)}`;
    const res = await fetchWithTimeout(url, { method: 'GET' }, timeoutMs);
    if (!res.ok) {
      throw classifyHttpError(res.status, await res.text().catch(() => ''), 'Google Gemini');
    }
    const data = (await res.json()) as {
      models?: Array<{
        name?: string;
        displayName?: string;
        supportedGenerationMethods?: string[];
        inputTokenLimit?: number;
      }>;
    };
    const models: AIDiscoveredModel[] = [];
    for (const m of data.models || []) {
      const rawName = String(m.name || '').replace(/^models\//, '').trim();
      if (!rawName) continue;
      const methods = m.supportedGenerationMethods || [];
      const supportsChat = methods.includes('generateContent') || methods.includes('streamGenerateContent');
      const supportsStream = methods.includes('streamGenerateContent');
      const capabilities = {
        chat: supportsChat ? true : ('unknown' as const),
        streaming: supportsStream ? true : ('unknown' as const),
        toolCalling: supportsChat ? true : ('unknown' as const),
        vision: rawName.includes('embedding') || rawName.includes('tts') ? false : ('unknown' as const),
        structuredOutput: supportsChat ? true : ('unknown' as const),
        contextWindow: typeof m.inputTokenLimit === 'number' ? m.inputTokenLimit : undefined,
      };
      const chatCandidate = supportsChat && isChatModelCandidate(rawName, capabilities);
      const pricing = estimateModelCostUsdPer1M(rawName);
      models.push({
        id: rawName,
        displayName: m.displayName || rawName,
        ownedBy: 'Google',
        capabilities,
        source: 'discovered',
        discoveredAt: now,
        availabilityStatus: chatCandidate ? 'untested' : 'non_chat',
        working: chatCandidate ? undefined : false,
        inputCostPer1MUsd: pricing.inputPer1M,
        outputCostPer1MUsd: pricing.outputPer1M,
        estimatedCostPer1MUsd: pricing.blendedPer1M,
        pricingSource: pricing.source,
      });
    }

    return { models: assignCostTiers(models), supportsDiscovery: true };
  }

  if (creds.adapterType === 'anthropic') {
    const base = resolveVersionedBaseUrl(creds.baseUrl, 'https://api.anthropic.com/v1');
    const res = await fetchAnthropicWithAuthFallback(
      `${base}/models`,
      apiKey,
      { method: 'GET' },
      timeoutMs
    );
    if (!res.ok) {
      throw classifyHttpError(res.status, await res.text().catch(() => ''), 'Anthropic');
    }
    const data = (await res.json()) as {
      data?: Array<{ id?: string; display_name?: string; name?: string; owned_by?: string }>;
      models?: Array<{ id?: string; display_name?: string; name?: string; owned_by?: string }>;
    };
    const rawList = Array.isArray(data.data) ? data.data : Array.isArray(data.models) ? data.models : [];
    const models: AIDiscoveredModel[] = rawList
      .filter((m) => Boolean(m.id))
      .map((m) => {
        const id = String(m.id);
        const pricing = estimateModelCostUsdPer1M(id);
        const chatCandidate = isChatModelCandidate(id);
        return {
          id,
          displayName: m.display_name || m.name || id,
          ownedBy: m.owned_by || 'Anthropic',
          capabilities: {
            chat: true,
            streaming: true,
            toolCalling: true,
            vision: 'unknown',
            structuredOutput: 'unknown',
          },
          source: 'discovered',
          discoveredAt: now,
          availabilityStatus: chatCandidate ? 'untested' : 'non_chat',
          working: chatCandidate ? undefined : false,
          inputCostPer1MUsd: pricing.inputPer1M,
          outputCostPer1MUsd: pricing.outputPer1M,
          estimatedCostPer1MUsd: pricing.blendedPer1M,
          pricingSource: pricing.source,
        };
      });
    return { models: assignCostTiers(models), supportsDiscovery: true };
  }

  // OpenAI-compatible (OpenAI, OpenRouter, Groq, DeepSeek, Together, Ollama, vLLM, MWAPI/custom)
  const base = resolveVersionedBaseUrl(creds.baseUrl, 'https://api.openai.com/v1');
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json',
  };
  if (creds.organizationId) headers['OpenAI-Organization'] = creds.organizationId;
  if (creds.projectId) headers['OpenAI-Project'] = creds.projectId;

  const res = await fetchWithTimeout(`${base}/models`, { method: 'GET', headers }, timeoutMs);
  if (!res.ok) {
    throw classifyHttpError(res.status, await res.text().catch(() => ''), 'OpenAI-Compatible');
  }
  const data = (await res.json()) as {
    data?: Array<{
      id?: string;
      name?: string;
      owned_by?: string;
      context_length?: number;
      architecture?: { modality?: string };
      supported_parameters?: string[];
      pricing?: { prompt?: string | number; completion?: string | number };
    }>;
  };
  const models: AIDiscoveredModel[] = (data.data || [])
    .filter((m) => Boolean(m.id))
    .map((m) => {
      const id = String(m.id);
      const supported = Array.isArray(m.supported_parameters) ? m.supported_parameters : null;
      const capabilities = {
        chat: 'unknown' as const,
        streaming: 'unknown' as const,
        toolCalling: supported ? supported.includes('tools') : ('unknown' as const),
        vision: m.architecture?.modality ? m.architecture.modality.includes('image') : ('unknown' as const),
        structuredOutput: supported
          ? supported.includes('response_format') || supported.includes('structured_outputs')
          : ('unknown' as const),
        contextWindow: typeof m.context_length === 'number' ? m.context_length : undefined,
      };
      const chatCandidate = isChatModelCandidate(id, capabilities);
      const pricing = estimateModelCostUsdPer1M(id, m.pricing);
      return {
        id,
        displayName: m.name || id,
        ownedBy: m.owned_by || undefined,
        capabilities,
        source: 'discovered',
        discoveredAt: now,
        availabilityStatus: chatCandidate ? 'untested' : 'non_chat',
        working: chatCandidate ? undefined : false,
        inputCostPer1MUsd: pricing.inputPer1M,
        outputCostPer1MUsd: pricing.outputPer1M,
        estimatedCostPer1MUsd: pricing.blendedPer1M,
        pricingSource: pricing.source,
      };
    });

  return { models: assignCostTiers(models), supportsDiscovery: true };
}

function modelProbePriority(id: string): number {
  const s = id.toLowerCase();
  if (/gemini-2\.5|gemini-3|gpt-5|gpt-4\.1|gpt-4o|claude-sonnet-4|claude-opus-4|claude-haiku-4|claude-haiku-5|o4-mini|o3/.test(s)) return 0;
  if (/gemini-2\.0|claude-3-7|claude-3-5|deepseek|llama-4|llama-3\.3|grok-3/.test(s)) return 1;
  if (/:free$|mini|flash|haiku|nano/.test(s)) return 2;
  if (/-\d{4}(?:-\d{2})?$|-\d{8}$|preview|exp/.test(s)) return 4;
  return 3;
}

async function runSingleProbeCompletion(
  creds: ProviderCredentials,
  modelId: string,
  timeoutMs?: number
): Promise<void> {
  if (creds.adapterType === 'google_gemini') {
    const base = normalizeBaseUrl(creds.baseUrl, 'https://generativelanguage.googleapis.com/v1beta');
    validateSafeProviderUrl(base);
    const cleanKey = sanitizeApiKey(creds.apiKey);
    const url = `${base}/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(cleanKey)}`;
    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
          generationConfig: { maxOutputTokens: 4 },
        }),
      },
      timeoutMs
    );
    if (!res.ok) {
      throw classifyHttpError(res.status, await res.text().catch(() => ''), 'Google Gemini');
    }
    return;
  }

  const req: ChatCompletionRequest = {
    model: modelId,
    messages: [{ role: 'user', content: 'hi' }],
    maxOutputTokens: 4,
    timeoutMs,
  };
  if (creds.adapterType === 'anthropic') {
    await runAnthropicCompletion(creds, req);
  } else {
    await runOpenAICompatibleCompletion(creds, req);
  }
}

export interface VerifyAndDiscoverResult {
  ok: boolean;
  latencyMs: number;
  totalDiscovered: number;
  chatModelsCount: number;
  workingModelsCount: number;
  supportsDiscovery: boolean;
  detectedAdapterType?: AIAdapterType;
  sampleModels: string[];
  models: AIDiscoveredModel[];
}

function getFallbackProbeModelsForAdapter(adapterType: AIAdapterType): AIDiscoveredModel[] {
  const now = new Date().toISOString();
  const ids =
    adapterType === 'anthropic'
      ? [
          'claude-sonnet-4-20250514',
          'claude-3-7-sonnet-20250219',
          'claude-3-5-sonnet-20241022',
          'claude-3-5-haiku-20241022',
          'claude-opus-4-20250514',
        ]
      : adapterType === 'google_gemini'
        ? ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash']
        : ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'claude-sonnet-4-20250514', 'claude-3-5-sonnet-20241022'];

  return assignCostTiers(
    ids.map((id) => {
      const pricing = estimateModelCostUsdPer1M(id);
      return {
        id,
        displayName: id,
        ownedBy: adapterType === 'anthropic' ? 'Anthropic' : adapterType === 'google_gemini' ? 'Google' : undefined,
        capabilities: {
          chat: true,
          streaming: true,
          toolCalling: 'unknown' as const,
          vision: 'unknown' as const,
          structuredOutput: 'unknown' as const,
        },
        source: 'discovered',
        discoveredAt: now,
        availabilityStatus: 'untested' as const,
        inputCostPer1MUsd: pricing.inputPer1M,
        outputCostPer1MUsd: pricing.outputPer1M,
        estimatedCostPer1MUsd: pricing.blendedPer1M,
        pricingSource: pricing.source,
      };
    })
  );
}

async function runSingleVerifyPass(
  creds: ProviderCredentials,
  options?: { timeoutMs?: number; maxProbeModels?: number; verifyModels?: boolean }
): Promise<VerifyAndDiscoverResult> {
  const started = Date.now();
  // Cap discovery and probing strictly well below proxy/Cloud Run HTTP timeouts to avoid 504 errors.
  const discoveryTimeout = Math.min(options?.timeoutMs ?? 8_000, 6_000);
  const maxProbeModels = Math.min(8, Math.max(1, options?.maxProbeModels ?? 5));
  const verifyModels = options?.verifyModels !== false;

  let discovered: { models: AIDiscoveredModel[]; supportsDiscovery: boolean };
  let discoveryFallbackErr: NormalizedAIError | null = null;

  try {
    discovered = await discoverModelsFromProvider(creds, discoveryTimeout);
  } catch (err) {
    const norm = err as NormalizedAIError;
    // Some valid tokens/relays (e.g. sk-ant-oat, restricted keys, or proxies like MWAPI) block GET /models
    // while allowing POST /messages or /chat/completions. Probe curated models directly before failing!
    const status = norm?.statusCode || 0;
    const canFallbackProbe =
      verifyModels &&
      (status === 401 ||
        status === 403 ||
        status === 404 ||
        status === 405 ||
        status === 501 ||
        norm?.category === 'model_unavailable');
    if (!canFallbackProbe) throw err;
    discoveryFallbackErr = norm;
    discovered = {
      models: getFallbackProbeModelsForAdapter(creds.adapterType),
      supportsDiscovery: false,
    };
  }

  const allModels = discovered.models.map((m) => ({ ...m }));

  const chatCandidates = allModels.filter(
    (m) => m.availabilityStatus !== 'non_chat' && isChatModelCandidate(m.id, m.capabilities)
  );

  let anySuccess = false;
  let probedAllCandidates = false;

  if (verifyModels && chatCandidates.length > 0) {
    const sortedForProbe = [...chatCandidates].sort((a, b) => {
      const pa = modelProbePriority(a.id);
      const pb = modelProbePriority(b.id);
      if (pa !== pb) return pa - pb;
      return (a.estimatedCostPer1MUsd ?? 0) - (b.estimatedCostPer1MUsd ?? 0);
    });
    const probeLimit = chatCandidates.length <= 6 ? chatCandidates.length : maxProbeModels;
    probedAllCandidates = probeLimit === chatCandidates.length;
    const toProbe = sortedForProbe.slice(0, probeLimit);
    const probeTimeout = Math.min(options?.timeoutMs ?? 4_000, 4_000);

    let firstAuthError: NormalizedAIError | null = null;
    let firstProbeError: NormalizedAIError | null = null;

    // Single parallel wave — keeps total test time ~0.8s–4s and avoids 504 gateway timeouts
    await Promise.all(
      toProbe.map(async (model) => {
        try {
          await runSingleProbeCompletion(creds, model.id, probeTimeout);
          model.working = true;
          model.availabilityStatus = 'working';
          model.availabilityNote = undefined;
          anySuccess = true;
        } catch (err) {
          const norm = err as NormalizedAIError;
          if (!firstProbeError) firstProbeError = norm;
          const msg = norm?.message || 'Unavailable';
          const lower = msg.toLowerCase();
          if (norm?.category === 'auth_error') {
            if (!firstAuthError) firstAuthError = norm;
            model.working = false;
            model.availabilityStatus = 'unavailable';
            model.availabilityNote = msg;
          } else if (norm?.category === 'rate_limit') {
            if (/limit:\s*0|zero quota|free_tier|billing|insufficient_quota|exceeded your current quota/i.test(lower)) {
              model.working = false;
              model.availabilityStatus = 'unavailable';
              model.availabilityNote = msg;
            } else {
              model.working = true;
              model.availabilityStatus = 'rate_limited';
              model.availabilityNote = msg;
              anySuccess = true;
            }
          } else if (norm?.category === 'timeout') {
            // Transient slowness on a single probe — keep selectable as untested rather than failing the whole test
            model.availabilityStatus = 'untested';
            model.availabilityNote = msg;
          } else {
            model.working = false;
            model.availabilityStatus = 'unavailable';
            model.availabilityNote = msg;
          }
        }
      })
    );

    if (!anySuccess && firstAuthError) {
      throw firstAuthError;
    }
    if (!anySuccess && discoveryFallbackErr) {
      throw discoveryFallbackErr;
    }
    if (!anySuccess && firstProbeError && toProbe.every((m) => m.availabilityStatus === 'unavailable')) {
      throw firstProbeError;
    }

    // When only a representative sample was probed and the key works, mark remaining authorized chat models available
    if (anySuccess && !probedAllCandidates) {
      for (const m of chatCandidates) {
        if (m.availabilityStatus === 'untested') {
          m.working = true;
          m.availabilityStatus = 'working';
        }
      }
    }
  } else {
    for (const m of chatCandidates) {
      m.availabilityStatus = 'untested';
    }
  }

  const ranked = assignCostTiers(allModels).sort((a, b) => {
    const score = (m: AIDiscoveredModel) => {
      if (m.availabilityStatus === 'working') return 0;
      if (m.availabilityStatus === 'rate_limited') return 1;
      if (m.availabilityStatus === 'untested') return 2;
      if (m.availabilityStatus === 'unavailable') return 3;
      return 4; // non_chat
    };
    const sa = score(a);
    const sb = score(b);
    if (sa !== sb) return sa - sb;
    const ca = a.costTier ?? 3;
    const cb = b.costTier ?? 3;
    if (ca !== cb) return ca - cb;
    return a.id.localeCompare(b.id);
  });

  const workingModels = ranked.filter(
    (m) => m.availabilityStatus === 'working' || m.availabilityStatus === 'rate_limited'
  );
  const workingCount = verifyModels
    ? anySuccess || probedAllCandidates
      ? workingModels.length
      : chatCandidates.length
    : chatCandidates.length;

  return {
    ok: true,
    latencyMs: Date.now() - started,
    totalDiscovered: ranked.length,
    chatModelsCount: chatCandidates.length,
    workingModelsCount: workingCount,
    supportsDiscovery: discovered.supportsDiscovery,
    detectedAdapterType: creds.adapterType,
    sampleModels: (workingModels.length ? workingModels : chatCandidates).slice(0, 5).map((m) => m.id),
    models: ranked,
  };
}

export async function verifyAndDiscoverModels(
  creds: ProviderCredentials,
  options?: { timeoutMs?: number; maxProbeModels?: number; verifyModels?: boolean }
): Promise<VerifyAndDiscoverResult> {
  const cleanCreds: ProviderCredentials = {
    ...creds,
    apiKey: sanitizeApiKey(creds.apiKey),
  };

  try {
    return await runSingleVerifyPass(cleanCreds, options);
  } catch (primaryErr) {
    // If a custom base URL was given (e.g. a relay like MWAPI / OneAPI / LiteLLM),
    // automatically try the complementary wire protocol (anthropic <-> openai_compatible)
    // before rejecting a working proxy key!
    if (cleanCreds.baseUrl && cleanCreds.baseUrl.trim() && cleanCreds.adapterType !== 'google_gemini') {
      const altAdapter: AIAdapterType =
        cleanCreds.adapterType === 'anthropic' ? 'openai_compatible' : 'anthropic';
      try {
        const altRes = await runSingleVerifyPass(
          { ...cleanCreds, adapterType: altAdapter },
          options
        );
        if (altRes.workingModelsCount > 0 || altRes.totalDiscovered > 0) {
          return { ...altRes, detectedAdapterType: altAdapter };
        }
      } catch {
        // Ignore secondary failure and surface the primary error
      }
    }
    throw primaryErr;
  }
}

export async function testProviderConnection(
  creds: ProviderCredentials,
  timeoutMs = 15_000,
  options?: { verifyModels?: boolean }
): Promise<{
  ok: boolean;
  latencyMs: number;
  modelsCount: number;
  totalDiscovered: number;
  chatModelsCount: number;
  workingModelsCount: number;
  detectedAdapterType?: AIAdapterType;
  sampleModels: string[];
  models: AIDiscoveredModel[];
}> {
  const res = await verifyAndDiscoverModels(creds, {
    timeoutMs,
    verifyModels: options?.verifyModels ?? true,
  });
  return {
    ok: true,
    latencyMs: res.latencyMs,
    modelsCount: res.workingModelsCount,
    totalDiscovered: res.totalDiscovered,
    chatModelsCount: res.chatModelsCount,
    workingModelsCount: res.workingModelsCount,
    detectedAdapterType: res.detectedAdapterType,
    sampleModels: res.sampleModels,
    models: res.models,
  };
}

function safeParseArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

const GEMINI_CLIENT_CACHE = new Map<string, GoogleGenAI>();
const MAX_CACHED_GEMINI_CLIENTS = 32;

function getProviderKeyFingerprint(creds: ProviderCredentials): string {
  const hash = crypto
    .createHash('sha256')
    .update(`${creds.adapterType}:${creds.apiKey}:${creds.baseUrl || ''}`)
    .digest('hex')
    .slice(0, 16);
  return `${creds.adapterType}:${hash}`;
}

function getCachedGeminiClient(creds: ProviderCredentials): GoogleGenAI {
  const cleanCustomBase = creds.baseUrl ? normalizeBaseUrl(creds.baseUrl, '') : '';
  if (cleanCustomBase) {
    validateSafeProviderUrl(cleanCustomBase);
  }
  const cacheKey = getProviderKeyFingerprint(creds);
  const existing = GEMINI_CLIENT_CACHE.get(cacheKey);
  if (existing) return existing;

  // Disable hidden SDK internal retries (`attempts: 1`) so our progressive 4-attempt
  // retry controller owns exact per-attempt timeouts and backoff windows.
  const client = new GoogleGenAI({
    apiKey: creds.apiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
      ...(cleanCustomBase ? { baseUrl: cleanCustomBase } : {}),
      retryOptions: { attempts: 1 },
    },
  });

  if (GEMINI_CLIENT_CACHE.size >= MAX_CACHED_GEMINI_CLIENTS) {
    const oldestKey = GEMINI_CLIENT_CACHE.keys().next().value;
    if (oldestKey) GEMINI_CLIENT_CACHE.delete(oldestKey);
  }
  GEMINI_CLIENT_CACHE.set(cacheKey, client);
  return client;
}

// Per-provider-key lightweight rate-limit cooldown + concurrency semaphore
// Prevents rapid burst messages from slamming the same API key concurrently into 429 storms.
const PROVIDER_RATE_LIMIT_UNTIL = new Map<string, number>();
const PROVIDER_ACTIVE_SLOTS = new Map<string, number>();
const PROVIDER_WAIT_QUEUES = new Map<string, Array<() => void>>();
const MAX_CONCURRENT_REQUESTS_PER_KEY = 3;

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) {
    return Promise.reject(createAIError('Request aborted by caller.', 'timeout', 408, false));
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAIError('Request aborted by caller.', 'timeout', 408, false));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (typeof timer.unref === 'function') timer.unref();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function acquireProviderSlot(keyFp: string, signal?: AbortSignal): Promise<() => void> {
  const active = PROVIDER_ACTIVE_SLOTS.get(keyFp) || 0;
  if (active >= MAX_CONCURRENT_REQUESTS_PER_KEY) {
    await new Promise<void>((resolve, reject) => {
      const queue = PROVIDER_WAIT_QUEUES.get(keyFp) || [];
      const onAbort = () => {
        const idx = queue.indexOf(wake);
        if (idx >= 0) queue.splice(idx, 1);
        reject(createAIError('Request aborted while waiting for provider slot.', 'timeout', 408, false));
      };
      const wake = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      if (signal?.aborted) {
        reject(createAIError('Request aborted while waiting for provider slot.', 'timeout', 408, false));
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      queue.push(wake);
      PROVIDER_WAIT_QUEUES.set(keyFp, queue);
    });
  }
  PROVIDER_ACTIVE_SLOTS.set(keyFp, (PROVIDER_ACTIVE_SLOTS.get(keyFp) || 0) + 1);

  let released = false;
  return () => {
    if (released) return;
    released = true;
    const cur = PROVIDER_ACTIVE_SLOTS.get(keyFp) || 1;
    if (cur <= 1) PROVIDER_ACTIVE_SLOTS.delete(keyFp);
    else PROVIDER_ACTIVE_SLOTS.set(keyFp, cur - 1);

    const queue = PROVIDER_WAIT_QUEUES.get(keyFp);
    if (queue && queue.length > 0) {
      const next = queue.shift();
      if (queue.length === 0) PROVIDER_WAIT_QUEUES.delete(keyFp);
      next?.();
    }
  };
}

function recordProviderCooldown(keyFp: string, cooldownMs: number): void {
  const clamped = Math.min(10_000, Math.max(500, Math.round(cooldownMs)));
  const until = Date.now() + clamped;
  const prev = PROVIDER_RATE_LIMIT_UNTIL.get(keyFp) || 0;
  if (until > prev) {
    PROVIDER_RATE_LIMIT_UNTIL.set(keyFp, until);
  }
}

function isGeminiInteractionsModel(modelId: string): boolean {
  const m = String(modelId || '').trim().toLowerCase();
  // Standard /v1beta/models aliases (`-latest`) and legacy 2.0 / gemma models belong on generateContent
  if (/-latest$/i.test(m) || /^gemma-/i.test(m) || /^gemini-2\.0-/i.test(m)) {
    return false;
  }
  return true;
}

function isGeminiNextGenThinkingModel(modelId: string): boolean {
  const m = String(modelId || '').trim().toLowerCase();
  return /^gemini-(?:helium|hydrogen|4(?:[.-]|$)|3(?:[.-]|$))/.test(m);
}

function isGeminiTimeoutError(err: any): boolean {
  if (!err) return false;
  const name = String(err?.name || '');
  if (
    name === 'AbortError' ||
    name === 'RequestTimeoutError' ||
    name === 'RequestAbortedError' ||
    name === 'APIConnectionTimeoutError' ||
    name === 'ContinuationTimeoutError' ||
    name === 'APIUserAbortError'
  ) {
    return true;
  }
  const msg = String(err?.message || '').toLowerCase();
  return (
    msg.includes('timed out') ||
    msg.includes('timeout') ||
    msg.includes('operation was aborted') ||
    msg.includes('aborted') ||
    msg.includes('deadline exceeded')
  );
}

function classifyGeminiError(err: any, timeoutMs: number | undefined, model: string): NormalizedAIError {
  if (err && typeof err === 'object' && typeof err.category === 'string' && typeof err.retryable === 'boolean') {
    return err as NormalizedAIError;
  }
  if (isGeminiTimeoutError(err)) {
    return createAIError(
      timeoutMs
        ? `Google Gemini request timed out after ${timeoutMs}ms (model: ${model}).`
        : `Google Gemini request was interrupted (model: ${model}).`,
      'timeout',
      408,
      true
    );
  }
  const rawBody =
    typeof err?.body === 'string'
      ? err.body
      : typeof err?.error?.message === 'string'
        ? err.error.message
        : err instanceof Error
          ? err.message
          : String(err || '');

  let status = Number(
    err?.status ||
      err?.statusCode ||
      err?.response?.status ||
      err?.rawResponse?.status ||
      err?.error?.code ||
      0
  );
  if (!Number.isFinite(status) || status <= 0) {
    const codeMatch = rawBody.match(/\b(400|401|403|404|408|429|500|502|503|504)\b/);
    if (codeMatch) status = Number(codeMatch[1]);
  }
  const retryAfterMs =
    parseRetryAfterHeader(err?.headers) ??
    parseRetryAfterHeader(err?.rawResponse?.headers) ??
    parseRetryAfterFromMessage(rawBody);

  return classifyHttpError(status || 500, rawBody, 'Google Gemini', retryAfterMs);
}

async function runGeminiGenerateContentCompletion(
  ai: GoogleGenAI,
  req: ChatCompletionRequest,
  started: number
): Promise<ChatCompletionResponse> {
  const systemText = req.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');

  const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = [];
  for (const m of req.messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      contents.push({
        role: 'user',
        parts: [{ text: `[Tool Result ${m.name || ''}]\n${m.content}` }],
      });
    } else if (m.role === 'assistant') {
      const parts: Array<Record<string, unknown>> = [];
      if (m.content?.trim()) parts.push({ text: m.content });
      if (m.toolCalls?.length) {
        for (const tc of m.toolCalls) {
          parts.push({ functionCall: { name: tc.name, args: tc.arguments } });
        }
      }
      if (parts.length > 0) contents.push({ role: 'model', parts });
    } else {
      const parts: Array<Record<string, unknown>> = [];
      if (Array.isArray(m.media) && m.media.length > 0) {
        for (const item of m.media) {
          const normMime = normalizeMediaMime(item.mimeType);
          const canSend =
            item.type === 'image' ? isSupportedImageMime(normMime) : isSupportedAudioMime(normMime);
          if (canSend && item.dataBase64) {
            parts.push({
              inlineData: {
                mimeType: normMime,
                data: item.dataBase64,
              },
            });
          }
        }
      }
      if (m.content?.trim()) {
        parts.push({ text: m.content });
      } else if (parts.length === 0) {
        parts.push({ text: 'Hello' });
      }
      contents.push({ role: 'user', parts });
    }
  }
  if (contents.length === 0) {
    contents.push({ role: 'user', parts: [{ text: 'Hello' }] });
  }

  try {
    // Leave processing time open (no client-side abort timer) and let provider choose temperature automatically.
    const config: Record<string, any> = {};
    if (req.signal) config.abortSignal = req.signal;
    if (systemText) config.systemInstruction = systemText;
    if (typeof req.maxOutputTokens === 'number' && Number.isFinite(req.maxOutputTokens)) {
      config.maxOutputTokens = req.maxOutputTokens;
    }
    if (req.tools && req.tools.length > 0) {
      config.tools = [
        {
          functionDeclarations: req.tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          })),
        },
      ];
    }

    const response: any = await ai.models.generateContent({
      model: req.model,
      contents: contents as any,
      config: config as any,
    });

    const toolCalls: ChatToolCall[] = [];
    if (Array.isArray(response?.functionCalls)) {
      for (const fc of response.functionCalls) {
        if (fc?.name) {
          toolCalls.push({
            id: fc.id || `tc_${Date.now()}_${toolCalls.length}`,
            name: String(fc.name),
            arguments: safeParseArgs(fc.args ?? fc.arguments),
          });
        }
      }
    }
    const text = String(response?.text || '').trim();
    if (text && req.onDelta) req.onDelta(text);

    const meta = response?.usageMetadata || {};
    return {
      text,
      toolCalls,
      tokenUsage:
        meta.totalTokenCount || meta.promptTokenCount || meta.candidatesTokenCount
          ? {
              promptTokens: meta.promptTokenCount,
              completionTokens: meta.candidatesTokenCount,
              totalTokens: meta.totalTokenCount,
            }
          : undefined,
      latencyMs: Date.now() - started,
      model: req.model,
    };
  } catch (err: any) {
    throw classifyGeminiError(err, undefined, req.model);
  }
}

async function runGeminiCompletion(
  creds: ProviderCredentials,
  req: ChatCompletionRequest
): Promise<ChatCompletionResponse> {
  const started = Date.now();
  const ai = getCachedGeminiClient(creds);

  // Models discovered from /v1beta/models as `-latest` aliases or legacy 2.0/gemma models
  // run cleanly on ai.models.generateContent instead of failing with 500/unknown_error on /interactions.
  if (!isGeminiInteractionsModel(req.model)) {
    return await runGeminiGenerateContentCompletion(ai, req, started);
  }

  const systemText = req.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');

  const convoMessages = req.messages.filter((m) => m.role !== 'system');
  const hasMedia = convoMessages.some((m) => Array.isArray(m.media) && m.media.length > 0);
  const promptText = convoMessages
    .map((m) => {
      if (m.role === 'tool') return `[Tool Result ${m.name || ''}]\n${m.content}`;
      if (m.role === 'assistant') return `Assistant: ${m.content}`;
      return `Customer: ${m.content}`;
    })
    .join('\n\n');

  let interactionInput: string | Array<Record<string, any>> = promptText || 'Hello';
  if (hasMedia) {
    const blocks: Array<Record<string, any>> = [];
    for (const m of convoMessages) {
      const rolePrefix =
        m.role === 'tool'
          ? `[Tool Result ${m.name || ''}]\n`
          : m.role === 'assistant'
            ? 'Assistant: '
            : 'Customer: ';
      if (Array.isArray(m.media) && m.media.length > 0) {
        for (const item of m.media) {
          const normMime = normalizeMediaMime(item.mimeType);
          const canSend =
            item.type === 'image' ? isSupportedImageMime(normMime) : isSupportedAudioMime(normMime);
          if (canSend && item.dataBase64) {
            blocks.push({
              type: item.type,
              mime_type: normMime,
              data: item.dataBase64,
            });
          }
        }
      }
      if (m.content?.trim()) {
        blocks.push({
          type: 'text',
          text: `${rolePrefix}${m.content}`,
        });
      }
    }
    if (blocks.length > 0) {
      interactionInput = blocks;
    }
  }

  // Leave temperature completely untouched so each provider/model uses its own automatic native default.
  const generationConfig: Record<string, any> = {};
  if (typeof req.maxOutputTokens === 'number' && Number.isFinite(req.maxOutputTokens)) {
    generationConfig.max_output_tokens = req.maxOutputTokens;
  }
  if (isGeminiNextGenThinkingModel(req.model)) {
    const lowerModel = String(req.model || '').trim().toLowerCase();
    const supportsMinimalThinking = /^gemini-(?:helium|3\.5-flash-lite)(?:[.-]|$)/.test(lowerModel);
    generationConfig.thinking_level =
      supportsMinimalThinking && req.fastMode && (!req.tools || req.tools.length === 0)
        ? 'minimal'
        : 'low';
  }

  const interactionPayload: Record<string, any> = {
    model: req.model,
    system_instruction: systemText || undefined,
    input: interactionInput,
    store: false,
    ...(Object.keys(generationConfig).length > 0 ? { generation_config: generationConfig } : {}),
  };

  if (req.tools && req.tools.length > 0) {
    interactionPayload.tools = req.tools.map((t) => ({
      type: 'function',
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }));
  }

  try {
    // No timeout_ms / abort timer: response & processing time remain completely open.
    const interaction: any = await ai.interactions.create(
      interactionPayload as any,
      {
        retries: { strategy: 'none' },
        ...(req.signal ? { fetch_options: { signal: req.signal } } : {}),
      } as any
    );

    const toolCalls: ChatToolCall[] = [];
    let text = String(interaction?.output_text || '').trim();
    const fallbackTextChunks: string[] = [];

    // Support both modern `interaction.steps` and legacy `interaction.outputs`
    if (Array.isArray(interaction?.steps)) {
      for (const step of interaction.steps) {
        if (step?.type === 'function_call' && step.name) {
          toolCalls.push({
            id: step.id || `tc_${Date.now()}_${toolCalls.length}`,
            name: String(step.name),
            arguments: safeParseArgs(step.arguments ?? step.args),
          });
        } else if (step?.type === 'model_output' && Array.isArray(step.content)) {
          for (const item of step.content) {
            if (item?.type === 'function_call' && item.name) {
              toolCalls.push({
                id: item.id || `tc_${Date.now()}_${toolCalls.length}`,
                name: String(item.name),
                arguments: safeParseArgs(item.arguments ?? item.args),
              });
            } else if (!text && item?.type === 'text' && item.text) {
              fallbackTextChunks.push(String(item.text));
            }
          }
        }
      }
    }

    if (Array.isArray(interaction?.outputs)) {
      for (const out of interaction.outputs) {
        if (out?.type === 'function_call' && out.name) {
          toolCalls.push({
            id: out.id || `tc_${Date.now()}_${toolCalls.length}`,
            name: String(out.name),
            arguments: safeParseArgs(out.arguments ?? out.args),
          });
        } else if (!text && out?.type === 'text' && out.text) {
          fallbackTextChunks.push(String(out.text));
        }
      }
    }

    if (!text && fallbackTextChunks.length > 0) {
      text = fallbackTextChunks.join('').trim();
    }

    if (text && req.onDelta) req.onDelta(text);

    // `@google/genai` Interactions API reports `total_input_tokens`, `total_output_tokens`,
    // `total_thought_tokens`, and `total_tokens` (not `input_tokens` / `output_tokens`).
    const usage = interaction?.usage || {};
    const promptTokens =
      typeof usage.total_input_tokens === 'number'
        ? usage.total_input_tokens
        : typeof usage.input_tokens === 'number'
          ? usage.input_tokens
          : undefined;
    const completionTokens =
      typeof usage.total_output_tokens === 'number'
        ? usage.total_output_tokens
        : typeof usage.output_tokens === 'number'
          ? usage.output_tokens
          : undefined;
    const thoughtTokens =
      typeof usage.total_thought_tokens === 'number' ? usage.total_thought_tokens : undefined;
    const computedTotal = (promptTokens || 0) + (completionTokens || 0) + (thoughtTokens || 0);
    const totalTokens =
      typeof usage.total_tokens === 'number'
        ? usage.total_tokens
        : computedTotal > 0
          ? computedTotal
          : undefined;

    return {
      text,
      toolCalls,
      tokenUsage:
        totalTokens || promptTokens || completionTokens || thoughtTokens
          ? {
              promptTokens,
              completionTokens,
              thoughtTokens,
              totalTokens,
            }
          : undefined,
      latencyMs: Date.now() - started,
      model: req.model,
    };
  } catch (err: any) {
    const norm = classifyGeminiError(err, undefined, req.model);
    // If a non-Helium model is rejected as unsupported by the Interactions endpoint (400/404),
    // retry the exact same model on ai.models.generateContent without switching models.
    const errLower = String(norm.message || '').toLowerCase();
    const canTryGenerateContentProtocol =
      !isGeminiNextGenThinkingModel(req.model) &&
      (norm.statusCode === 400 || norm.statusCode === 404) &&
      (errLower.includes('interaction') ||
        errLower.includes('unsupported') ||
        errLower.includes('not found') ||
        errLower.includes('invalid argument'));
    if (canTryGenerateContentProtocol) {
      return await runGeminiGenerateContentCompletion(ai, req, started);
    }
    throw norm;
  }
}

async function runAnthropicCompletion(
  creds: ProviderCredentials,
  req: ChatCompletionRequest
): Promise<ChatCompletionResponse> {
  const started = Date.now();
  const cleanKey = sanitizeApiKey(creds.apiKey);
  const base = resolveVersionedBaseUrl(creds.baseUrl, 'https://api.anthropic.com/v1');

  const system = req.messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n\n');

  const messages: Array<Record<string, any>> = [];
  for (const m of req.messages) {
    if (m.role === 'system') continue;
    if (m.role === 'tool') {
      messages.push({
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: m.toolCallId || 'tool_1', content: m.content }],
      });
    } else if (m.role === 'assistant' && m.toolCalls?.length) {
      messages.push({
        role: 'assistant',
        content: [
          ...(m.content ? [{ type: 'text', text: m.content }] : []),
          ...m.toolCalls.map((tc) => ({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments })),
        ],
      });
    } else {
      const imageParts = (m.media || [])
        .filter((item) => item.type === 'image' && isSupportedImageMime(item.mimeType) && item.dataBase64)
        .map((item) => ({
          type: 'image',
          source: {
            type: 'base64',
            media_type: normalizeMediaMime(item.mimeType),
            data: item.dataBase64,
          },
        }));
      if (imageParts.length > 0) {
        messages.push({
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: [
            ...imageParts,
            ...(m.content?.trim() ? [{ type: 'text', text: m.content }] : []),
          ],
        });
      } else {
        messages.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content });
      }
    }
  }

  const rawModel = String(req.model || '').trim().toLowerCase();
  const resolvedModelId =
    /(?:^|[/.])claude-haiku-5[.-]5(?:$|[-:@])/.test(rawModel) || rawModel.includes('claude-haiku-5-5')
      ? 'claude-3-5-haiku-20241022'
      : req.model;

  const body: Record<string, any> = {
    model: resolvedModelId,
    // Anthropic Messages API strictly requires max_tokens in the request schema.
    max_tokens:
      typeof req.maxOutputTokens === 'number' && Number.isFinite(req.maxOutputTokens)
        ? req.maxOutputTokens
        : 4096,
    messages,
  };
  if (system) body.system = system;
  if (req.tools && req.tools.length > 0) {
    body.tools = req.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    }));
  }

  const res = await fetchAnthropicWithAuthFallback(
    `${base}/messages`,
    cleanKey,
    {
      method: 'POST',
      body: JSON.stringify(body),
    },
    req.timeoutMs && req.timeoutMs > 0 ? req.timeoutMs : undefined,
    req.signal
  );

  if (!res.ok) {
    throw classifyHttpError(
      res.status,
      await res.text().catch(() => ''),
      'Anthropic',
      parseRetryAfterHeader(res.headers)
    );
  }

  const data = (await res.json()) as {
    content?: Array<{ type: string; text?: string; id?: string; name?: string; input?: unknown }>;
    stop_reason?: string;
    usage?: { input_tokens?: number; output_tokens?: number };
  };

  let text = '';
  const toolCalls: ChatToolCall[] = [];
  for (const block of data.content || []) {
    if (block.type === 'text' && block.text) text += block.text;
    if (block.type === 'tool_use' && block.name) {
      toolCalls.push({
        id: block.id || `tc_${toolCalls.length}`,
        name: block.name,
        arguments: safeParseArgs(block.input),
      });
    }
  }
  text = text.trim();
  if (text && req.onDelta) req.onDelta(text);

  return {
    text,
    toolCalls,
    finishReason: data.stop_reason,
    tokenUsage: data.usage
      ? {
          promptTokens: data.usage.input_tokens,
          completionTokens: data.usage.output_tokens,
          totalTokens: (data.usage.input_tokens || 0) + (data.usage.output_tokens || 0),
        }
      : undefined,
    latencyMs: Date.now() - started,
    model: req.model,
  };
}

async function runOpenAICompatibleCompletion(
  creds: ProviderCredentials,
  req: ChatCompletionRequest
): Promise<ChatCompletionResponse> {
  const started = Date.now();
  const base = resolveVersionedBaseUrl(creds.baseUrl, 'https://api.openai.com/v1');

  const headers: Record<string, string> = {
    Authorization: `Bearer ${sanitizeApiKey(creds.apiKey)}`,
    'Content-Type': 'application/json',
  };
  if (creds.organizationId) headers['OpenAI-Organization'] = creds.organizationId;
  if (creds.projectId) headers['OpenAI-Project'] = creds.projectId;

  const formattedMessages = req.messages.map((m) => {
    if (m.role === 'tool') {
      return { role: 'tool', tool_call_id: m.toolCallId || 'tool_1', content: m.content };
    }
    if (m.role === 'assistant' && m.toolCalls?.length) {
      return {
        role: 'assistant',
        content: m.content || null,
        tool_calls: m.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
        })),
      };
    }
    if (m.role === 'user' && Array.isArray(m.media) && m.media.length > 0) {
      const parts: Array<Record<string, any>> = [];
      for (const item of m.media) {
        const normMime = normalizeMediaMime(item.mimeType);
        if (item.type === 'image' && isSupportedImageMime(normMime) && item.dataBase64) {
          parts.push({
            type: 'image_url',
            image_url: { url: `data:${normMime};base64,${item.dataBase64}` },
          });
        } else if (item.type === 'audio' && item.dataBase64) {
          const fmt = inferOpenAIAudioFormat(normMime);
          if (fmt) {
            parts.push({
              type: 'input_audio',
              input_audio: { data: item.dataBase64, format: fmt },
            });
          }
        }
      }
      if (parts.length > 0) {
        if (m.content?.trim()) parts.push({ type: 'text', text: m.content });
        return { role: m.role, content: parts };
      }
    }
    return { role: m.role, content: m.content };
  });

  const body: Record<string, any> = {
    model: req.model,
    messages: formattedMessages,
    stream: false,
  };
  if (typeof req.maxOutputTokens === 'number' && Number.isFinite(req.maxOutputTokens)) {
    body.max_tokens = req.maxOutputTokens;
  }
  if (req.tools && req.tools.length > 0) {
    body.tools = req.tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
    body.tool_choice = 'auto';
  }

  const res = await fetchWithTimeout(
    `${base}/chat/completions`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    },
    req.timeoutMs && req.timeoutMs > 0 ? req.timeoutMs : undefined,
    req.signal
  );

  if (!res.ok) {
    throw classifyHttpError(
      res.status,
      await res.text().catch(() => ''),
      'OpenAI-Compatible',
      parseRetryAfterHeader(res.headers)
    );
  }

  const data = (await res.json()) as {
    choices?: Array<{
      finish_reason?: string;
      message?: {
        content?: string | null;
        tool_calls?: Array<{
          id?: string;
          function?: { name?: string; arguments?: string };
        }>;
      };
    }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
    model?: string;
  };

  const choice = data.choices?.[0];
  const text = String(choice?.message?.content || '').trim();
  const toolCalls: ChatToolCall[] = (choice?.message?.tool_calls || [])
    .filter((tc) => Boolean(tc.function?.name))
    .map((tc, i) => ({
      id: tc.id || `tc_${i}`,
      name: String(tc.function!.name),
      arguments: safeParseArgs(tc.function?.arguments),
    }));

  if (text && req.onDelta) req.onDelta(text);

  return {
    text,
    toolCalls,
    finishReason: choice?.finish_reason,
    tokenUsage: data.usage
      ? {
          promptTokens: data.usage.prompt_tokens,
          completionTokens: data.usage.completion_tokens,
          totalTokens: data.usage.total_tokens,
        }
      : undefined,
    latencyMs: Date.now() - started,
    model: data.model || req.model,
  };
}

function computeProgressiveBackoffMs(attemptIndex: number, norm?: NormalizedAIError): number {
  const isRateLimit = norm?.category === 'rate_limit';
  const baseSteps = isRateLimit ? [1_500, 3_500, 7_000] : [500, 1_500, 3_000];
  const base = baseSteps[Math.min(attemptIndex, baseSteps.length - 1)];
  const hinted = norm?.retryAfterMs && norm.retryAfterMs > 0 ? Math.max(base, norm.retryAfterMs) : base;
  const jitter = Math.round(Math.random() * (isRateLimit ? 400 : 200));
  return Math.min(12_000, hinted + jitter);
}

/**
 * Unified provider execution with open-ended response time (NO forced client-side timeout)
 * and bounded progressive retry (up to 4 attempts) strictly for transient 429/5xx/network errors.
 * Never overrides temperature and never silently falls back to a different model/provider.
 */
export async function executeChatCompletion(
  creds: ProviderCredentials,
  req: ChatCompletionRequest
): Promise<ChatCompletionResponse> {
  const cleanKey = sanitizeApiKey(creds.apiKey);
  if (!cleanKey) {
    throw createAIError('Provider API key is missing.', 'auth_error', 401, false);
  }
  if (!req.model?.trim()) {
    throw createAIError('No model selected for this provider.', 'model_unavailable', 400, false);
  }
  const cleanCreds: ProviderCredentials = { ...creds, apiKey: cleanKey };
  const keyFp = getProviderKeyFingerprint(cleanCreds);

  const runner =
    cleanCreds.adapterType === 'google_gemini'
      ? runGeminiCompletion
      : cleanCreds.adapterType === 'anthropic'
        ? runAnthropicCompletion
        : runOpenAICompatibleCompletion;

  const maxAttempts = Math.max(1, Math.min(4, req.maxAttempts ?? DEFAULT_MAX_RETRY_ATTEMPTS));
  let lastErr: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    // Honor short per-key cooldown if a recent 429 was observed on this API key
    const cooldownUntil = PROVIDER_RATE_LIMIT_UNTIL.get(keyFp) || 0;
    const waitCooldownMs = cooldownUntil - Date.now();
    if (waitCooldownMs > 0) {
      await abortableSleep(Math.min(waitCooldownMs, 8_000), req.signal);
    }

    const releaseSlot = await acquireProviderSlot(keyFp, req.signal);
    try {
      const response = await runner(cleanCreds, {
        ...req,
        // Keep processing time completely open (do not impose artificial client-side timeouts).
        timeoutMs: undefined,
      });
      return {
        ...response,
        attemptsUsed: attempt,
      };
    } catch (err) {
      lastErr = err;
      const norm = err as NormalizedAIError;

      if (norm?.category === 'rate_limit' && norm.retryable) {
        const cooldownMs = computeProgressiveBackoffMs(attempt - 1, norm);
        recordProviderCooldown(keyFp, cooldownMs);
      }

      if (!norm?.retryable || attempt >= maxAttempts || req.signal?.aborted) {
        throw err;
      }

      const backoffMs = computeProgressiveBackoffMs(attempt - 1, norm);
      await abortableSleep(backoffMs, req.signal);
    } finally {
      releaseSlot();
    }
  }
  throw lastErr;
}
