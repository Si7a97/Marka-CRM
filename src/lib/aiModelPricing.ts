import type { AIDiscoveredModel, AIDiscoveredModelCapabilities } from '../types.ts';

export type CostTier = 1 | 2 | 3 | 4 | 5;

interface CatalogPriceEntry {
  pattern: RegExp;
  inputPer1M: number;
  outputPer1M: number;
}

// Reference USD prices per 1M tokens (input / output). Ordered from most specific to general.
const MODEL_PRICE_CATALOG: CatalogPriceEntry[] = [
  // Google Gemini & Gemma
  { pattern: /^gemma-/i, inputPer1M: 0.05, outputPer1M: 0.1 },
  { pattern: /gemini-2\.0-flash-lite/i, inputPer1M: 0.075, outputPer1M: 0.3 },
  { pattern: /gemini-2\.5-flash-lite/i, inputPer1M: 0.1, outputPer1M: 0.4 },
  { pattern: /gemini-1\.5-flash-8b/i, inputPer1M: 0.0375, outputPer1M: 0.15 },
  { pattern: /gemini-2\.0-flash/i, inputPer1M: 0.1, outputPer1M: 0.4 },
  { pattern: /gemini-1\.5-flash/i, inputPer1M: 0.075, outputPer1M: 0.3 },
  { pattern: /gemini-2\.5-flash/i, inputPer1M: 0.3, outputPer1M: 2.5 },
  { pattern: /gemini-3(?:\.\d+)?-flash/i, inputPer1M: 0.35, outputPer1M: 2.5 },
  { pattern: /gemini-helium/i, inputPer1M: 0.25, outputPer1M: 1.5 },
  { pattern: /gemini-hydrogen/i, inputPer1M: 1.0, outputPer1M: 5.0 },
  { pattern: /gemini-1\.5-pro/i, inputPer1M: 1.25, outputPer1M: 5.0 },
  { pattern: /gemini-2\.5-pro/i, inputPer1M: 1.25, outputPer1M: 10.0 },
  { pattern: /gemini-3(?:\.\d+)?-pro/i, inputPer1M: 2.0, outputPer1M: 12.0 },
  { pattern: /gemini-.*ultra/i, inputPer1M: 5.0, outputPer1M: 20.0 },

  // OpenAI
  { pattern: /gpt-5-nano/i, inputPer1M: 0.05, outputPer1M: 0.4 },
  { pattern: /gpt-4\.1-nano/i, inputPer1M: 0.1, outputPer1M: 0.4 },
  { pattern: /gpt-4o-mini/i, inputPer1M: 0.15, outputPer1M: 0.6 },
  { pattern: /gpt-5-mini/i, inputPer1M: 0.25, outputPer1M: 2.0 },
  { pattern: /gpt-4\.1-mini/i, inputPer1M: 0.4, outputPer1M: 1.6 },
  { pattern: /gpt-3\.5-turbo/i, inputPer1M: 0.5, outputPer1M: 1.5 },
  { pattern: /o3-mini/i, inputPer1M: 1.1, outputPer1M: 4.4 },
  { pattern: /o4-mini/i, inputPer1M: 1.1, outputPer1M: 4.4 },
  { pattern: /o1-mini/i, inputPer1M: 1.1, outputPer1M: 4.4 },
  { pattern: /gpt-5-pro/i, inputPer1M: 15.0, outputPer1M: 120.0 },
  { pattern: /gpt-5/i, inputPer1M: 1.25, outputPer1M: 10.0 },
  { pattern: /gpt-4\.1/i, inputPer1M: 2.0, outputPer1M: 8.0 },
  { pattern: /gpt-4o/i, inputPer1M: 2.5, outputPer1M: 10.0 },
  { pattern: /o3-pro/i, inputPer1M: 20.0, outputPer1M: 80.0 },
  { pattern: /\bo3\b|\/o3(?:-|$)/i, inputPer1M: 2.0, outputPer1M: 8.0 },
  { pattern: /gpt-4\.5/i, inputPer1M: 75.0, outputPer1M: 150.0 },
  { pattern: /gpt-4-turbo/i, inputPer1M: 10.0, outputPer1M: 30.0 },
  { pattern: /gpt-4(?!o|\.)/i, inputPer1M: 30.0, outputPer1M: 60.0 },
  { pattern: /o1-pro/i, inputPer1M: 150.0, outputPer1M: 600.0 },
  { pattern: /\bo1\b|\/o1(?:-|$)/i, inputPer1M: 15.0, outputPer1M: 60.0 },

  // Anthropic Claude
  { pattern: /claude-3-haiku/i, inputPer1M: 0.25, outputPer1M: 1.25 },
  { pattern: /claude-3-5-haiku/i, inputPer1M: 0.8, outputPer1M: 4.0 },
  { pattern: /claude-haiku-4/i, inputPer1M: 1.0, outputPer1M: 5.0 },
  { pattern: /claude-3-5-sonnet|claude-3-7-sonnet|claude-sonnet-4/i, inputPer1M: 3.0, outputPer1M: 15.0 },
  { pattern: /claude-3-opus|claude-opus-4/i, inputPer1M: 15.0, outputPer1M: 75.0 },

  // DeepSeek / Groq / Meta / Qwen / Mistral / xAI
  { pattern: /deepseek-chat|deepseek-v3/i, inputPer1M: 0.27, outputPer1M: 1.1 },
  { pattern: /deepseek-reasoner|deepseek-r1/i, inputPer1M: 0.55, outputPer1M: 2.19 },
  { pattern: /llama-3\.1-8b|llama-3-8b|llama3-8b/i, inputPer1M: 0.05, outputPer1M: 0.08 },
  { pattern: /llama-4-scout/i, inputPer1M: 0.11, outputPer1M: 0.34 },
  { pattern: /llama-4-maverick/i, inputPer1M: 0.2, outputPer1M: 0.6 },
  { pattern: /llama-3\.3-70b|llama-3\.1-70b/i, inputPer1M: 0.59, outputPer1M: 0.79 },
  { pattern: /llama-3\.1-405b/i, inputPer1M: 2.0, outputPer1M: 2.0 },
  { pattern: /grok-3-mini/i, inputPer1M: 0.3, outputPer1M: 0.5 },
  { pattern: /grok-3|grok-2/i, inputPer1M: 3.0, outputPer1M: 15.0 },
  { pattern: /mistral-small/i, inputPer1M: 0.1, outputPer1M: 0.3 },
  { pattern: /mistral-medium/i, inputPer1M: 0.4, outputPer1M: 2.0 },
  { pattern: /mistral-large/i, inputPer1M: 2.0, outputPer1M: 6.0 },
  { pattern: /qwen.*(?:7b|8b|14b|flash|turbo)/i, inputPer1M: 0.1, outputPer1M: 0.3 },
  { pattern: /qwen.*(?:72b|max|plus)/i, inputPer1M: 0.8, outputPer1M: 2.4 },
];

const NON_CHAT_PATTERNS: RegExp[] = [
  /embedding/i,
  /\bembed\b/i,
  /\bwhisper\b/i,
  /\btts\b/i,
  /-tts(?:-|$)/i,
  /dall-e/i,
  /\bimagen\b/i,
  /\bveo\b/i,
  /moderation/i,
  /\baqa\b/i,
  /realtime/i,
  /transcribe/i,
  /robotics/i,
  /computer-use/i,
  /sora/i,
  /babbage-002/i,
  /davinci-002/i,
  /codex-mini/i,
  /-audio(?:-preview)?$/i,
  /-image(?:-preview|-generation)?$/i,
];

export function isChatModelCandidate(
  modelId: string,
  capabilities?: AIDiscoveredModelCapabilities
): boolean {
  const id = String(modelId || '').trim();
  if (!id) return false;
  if (capabilities?.chat === false) return false;
  for (const rx of NON_CHAT_PATTERNS) {
    if (rx.test(id)) return false;
  }
  return true;
}

export function estimateModelCostUsdPer1M(
  modelId: string,
  apiPricing?: { prompt?: number | string; completion?: number | string }
): {
  inputPer1M: number;
  outputPer1M: number;
  blendedPer1M: number;
  source: 'provider_api' | 'catalog' | 'inferred';
} {
  if (apiPricing) {
    const pRaw = Number(apiPricing.prompt);
    const cRaw = Number(apiPricing.completion);
    if (Number.isFinite(pRaw) && Number.isFinite(cRaw) && (pRaw >= 0 || cRaw >= 0)) {
      const inputPer1M = Math.max(0, pRaw * 1_000_000);
      const outputPer1M = Math.max(0, cRaw * 1_000_000);
      return {
        inputPer1M: roundCost(inputPer1M),
        outputPer1M: roundCost(outputPer1M),
        blendedPer1M: roundCost(inputPer1M * 0.4 + outputPer1M * 0.6),
        source: 'provider_api',
      };
    }
  }

  const cleanId = String(modelId || '').trim().toLowerCase();
  for (const entry of MODEL_PRICE_CATALOG) {
    if (entry.pattern.test(cleanId)) {
      return {
        inputPer1M: entry.inputPer1M,
        outputPer1M: entry.outputPer1M,
        blendedPer1M: roundCost(entry.inputPer1M * 0.4 + entry.outputPer1M * 0.6),
        source: 'catalog',
      };
    }
  }

  // Heuristic inference from naming conventions when model isn't in static catalog
  let inputPer1M = 1.0;
  let outputPer1M = 3.0;
  if (/:free$|free|\bnano\b|flash-lite|lite|\b8b\b|\b7b\b|\b3b\b|\b1b\b|mini-high/i.test(cleanId)) {
    inputPer1M = 0.08;
    outputPer1M = 0.3;
  } else if (/\bmini\b|\bflash\b|\bhaiku\b|\bsmall\b|\bturbo\b|\bfast\b/i.test(cleanId)) {
    inputPer1M = 0.25;
    outputPer1M = 1.0;
  } else if (/\bopus\b|\bultra\b|\b405b\b|\bpro-max\b/i.test(cleanId)) {
    inputPer1M = 15.0;
    outputPer1M = 60.0;
  } else if (/\bsonnet\b|\bpro\b|\blarge\b|\breasoner\b|\br1\b/i.test(cleanId)) {
    inputPer1M = 2.0;
    outputPer1M = 8.0;
  }

  return {
    inputPer1M,
    outputPer1M,
    blendedPer1M: roundCost(inputPer1M * 0.4 + outputPer1M * 0.6),
    source: 'inferred',
  };
}

function roundCost(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export function globalUsdCostToTier(blendedPer1M: number): CostTier {
  if (blendedPer1M <= 0.35) return 1;
  if (blendedPer1M <= 1.5) return 2;
  if (blendedPer1M <= 4.5) return 3;
  if (blendedPer1M <= 14.0) return 4;
  return 5;
}

/**
 * Assigns a 1..5 cost tier (1 = cheapest, 5 = most expensive) to every model.
 * When multiple priced chat models span a real cost range (>= 1.8x), maps on a
 * log10 scale from 1 (cheapest) to 5 (most expensive) so the user can visually
 * compare relative cost within the provider, while single-tier lists fall back
 * cleanly to global LLM USD cost breakpoints.
 */
export function assignCostTiers(models: AIDiscoveredModel[]): AIDiscoveredModel[] {
  const enriched = models.map((m) => {
    const est =
      typeof m.estimatedCostPer1MUsd === 'number' &&
      typeof m.inputCostPer1MUsd === 'number' &&
      typeof m.outputCostPer1MUsd === 'number'
        ? {
            inputPer1M: m.inputCostPer1MUsd,
            outputPer1M: m.outputCostPer1MUsd,
            blendedPer1M: m.estimatedCostPer1MUsd,
            source: m.pricingSource || ('catalog' as const),
          }
        : estimateModelCostUsdPer1M(m.id);

    return {
      ...m,
      inputCostPer1MUsd: est.inputPer1M,
      outputCostPer1MUsd: est.outputPer1M,
      estimatedCostPer1MUsd: est.blendedPer1M,
      pricingSource: est.source,
    };
  });

  const chatModels = enriched.filter((m) => m.availabilityStatus !== 'non_chat' && isChatModelCandidate(m.id, m.capabilities));
  const priced = chatModels.map((m) => m.estimatedCostPer1MUsd || 0).filter((v) => v >= 0);

  if (priced.length < 2) {
    return enriched.map((m) => ({
      ...m,
      costTier: globalUsdCostToTier(m.estimatedCostPer1MUsd || 0),
    }));
  }

  const positiveMin = Math.max(0.02, Math.min(...priced));
  const maxVal = Math.max(...priced);
  const ratio = maxVal / positiveMin;

  if (ratio < 1.8) {
    return enriched.map((m) => ({
      ...m,
      costTier: globalUsdCostToTier(m.estimatedCostPer1MUsd || 0),
    }));
  }

  const minLog = Math.log10(positiveMin + 0.02);
  const maxLog = Math.log10(maxVal + 0.02);
  const span = Math.max(0.0001, maxLog - minLog);

  return enriched.map((m) => {
    const val = m.estimatedCostPer1MUsd ?? 0;
    if (val <= 0) return { ...m, costTier: 1 as CostTier };
    const norm = (Math.log10(Math.max(positiveMin, val) + 0.02) - minLog) / span;
    const rawTier = Math.round(1 + Math.min(1, Math.max(0, norm)) * 4);
    const tier = Math.min(5, Math.max(1, rawTier)) as CostTier;
    return { ...m, costTier: tier };
  });
}

export function getCostTierLabel(tier: CostTier, isAr: boolean): string {
  if (isAr) {
    if (tier === 1) return 'الأرخص / اقتصادي جداً (1/5)';
    if (tier === 2) return 'تكلفة منخفضة (2/5)';
    if (tier === 3) return 'تكلفة متوسطة (3/5)';
    if (tier === 4) return 'تكلفة مرتفعة (4/5)';
    return 'الأغلى / فئة عليا (5/5)';
  }
  if (tier === 1) return 'Lowest cost / Economy (1/5)';
  if (tier === 2) return 'Low cost (2/5)';
  if (tier === 3) return 'Balanced cost (3/5)';
  if (tier === 4) return 'High cost (4/5)';
  return 'Highest cost / Flagship (5/5)';
}

/**
 * Returns false for models whose provider API strictly rejects custom sampling parameters
 * (`temperature`, `top_p`, `top_k`) — notably Claude Haiku 5.5 and Gemini 4 / Helium / Hydrogen.
 */
export function supportsCustomSamplingParameters(modelId?: string): boolean {
  const normalized = String(modelId || '').trim().toLowerCase();
  if (!normalized) return true;
  if (
    /(?:^|[/.])claude-haiku-5[.-]5(?:$|[-:@])/.test(normalized) ||
    /(?:^|[/.])claude-5[.-]5-haiku(?:$|[-:@])/.test(normalized) ||
    /(?:^|[/.])gemini-(?:helium|hydrogen|4(?:[.-]|$))/.test(normalized)
  ) {
    return false;
  }
  return true;
}

export function getRecommendedModelDefaults(modelId?: string): {
  temperature: number;
  maxOutputTokens: number;
  timeoutMs: number;
} {
  const s = String(modelId || '').trim().toLowerCase();
  if (!s) {
    return { temperature: 0.3, maxOutputTokens: 1000, timeoutMs: 45_000 };
  }
  if (/\bo1\b|\bo3\b|\bo4\b|reasoner|deepseek-r1|thinking/i.test(s)) {
    return { temperature: 0.4, maxOutputTokens: 2048, timeoutMs: 55_000 };
  }
  if (/flash-lite|nano|mini|haiku|8b|flash/i.test(s)) {
    return { temperature: 0.3, maxOutputTokens: 1024, timeoutMs: 35_000 };
  }
  if (/opus|gpt-5|gpt-4\.5|2\.5-pro|3-pro/i.test(s)) {
    return { temperature: 0.3, maxOutputTokens: 1500, timeoutMs: 50_000 };
  }
  return { temperature: 0.3, maxOutputTokens: 1200, timeoutMs: 45_000 };
}

export function sanitizeApiKey(rawKey: string): string {
  let cleaned = String(rawKey || '')
    // Strip zero-width spaces, BOM, directional marks, and non-breaking spaces
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF\u00A0\r\n\t]/g, '')
    .trim();

  const stripQuotes = (val: string) => {
    let s = val.trim();
    if (
      (s.startsWith('"') && s.endsWith('"')) ||
      (s.startsWith("'") && s.endsWith("'")) ||
      (s.startsWith('`') && s.endsWith('`'))
    ) {
      s = s.slice(1, -1).trim();
    }
    return s;
  };

  cleaned = stripQuotes(cleaned);

  // Strip common header/env prefixes accidentally pasted from docs or curl snippets
  cleaned = cleaned
    .replace(/^authorization\s*:\s*/i, '')
    .replace(/^bearer\s+/i, '')
    .replace(/^x-api-key\s*:\s*/i, '')
    .replace(/^api[_-]?key\s*[:=]\s*/i, '')
    .trim();

  return stripQuotes(cleaned);
}

export function inferProviderFromApiKey(rawKey: string): {
  adapterType: 'openai_compatible' | 'google_gemini' | 'anthropic';
  name: string;
  providerLabel: string;
  baseUrl?: string;
} | null {
  const key = sanitizeApiKey(rawKey);
  if (!key) return null;
  if (key.startsWith('AIza') || key.startsWith('AQ.')) {
    return {
      adapterType: 'google_gemini',
      name: 'Google Gemini',
      providerLabel: 'Google Gemini',
      baseUrl: undefined,
    };
  }
  if (key.startsWith('sk-ant-')) {
    return {
      adapterType: 'anthropic',
      name: 'Anthropic Claude',
      providerLabel: 'Anthropic',
      baseUrl: undefined,
    };
  }
  if (key.startsWith('sk-or-')) {
    return {
      adapterType: 'openai_compatible',
      name: 'OpenRouter',
      providerLabel: 'OpenRouter',
      baseUrl: 'https://openrouter.ai/api/v1',
    };
  }
  if (key.startsWith('gsk_')) {
    return {
      adapterType: 'openai_compatible',
      name: 'Groq',
      providerLabel: 'Groq',
      baseUrl: 'https://api.groq.com/openai/v1',
    };
  }
  if (key.startsWith('xai-')) {
    return {
      adapterType: 'openai_compatible',
      name: 'xAI Grok',
      providerLabel: 'xAI',
      baseUrl: 'https://api.x.ai/v1',
    };
  }
  if (key.startsWith('sk-')) {
    return {
      adapterType: 'openai_compatible',
      name: 'OpenAI',
      providerLabel: 'OpenAI',
      baseUrl: undefined,
    };
  }
  return null;
}


