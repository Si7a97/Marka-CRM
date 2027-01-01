import { GoogleGenAI } from '@google/genai';
import type { AIAgent, Contact, CustomField, KnowledgeDocument, Message } from '../src/types.ts';

let clientInstance: GoogleGenAI | null = null;

function getAIClient(): GoogleGenAI {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please check your API key in Settings > Secrets.'
    );
  }
  if (!clientInstance) {
    clientInstance = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: {
        headers: { 'User-Agent': 'aistudio-build' },
        retryOptions: { attempts: 1 },
      },
    });
  }
  return clientInstance;
}

const GEMINI_HELPER_PROGRESSIVE_TIMEOUTS_MS = [7_000, 12_000, 18_000, 25_000] as const;

async function createInteractionWithProgressiveRetry(
  ai: GoogleGenAI,
  payload: Record<string, any>
): Promise<any> {
  let lastErr: unknown;
  for (let i = 0; i < GEMINI_HELPER_PROGRESSIVE_TIMEOUTS_MS.length; i++) {
    const timeoutMs = GEMINI_HELPER_PROGRESSIVE_TIMEOUTS_MS[i];
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
    try {
      return await ai.interactions.create(
        payload as any,
        {
          timeout_ms: timeoutMs,
          retries: { strategy: 'none' },
          fetch_options: { signal: ctrl.signal },
        } as any
      );
    } catch (err: any) {
      lastErr = err;
      const status = Number(err?.status || err?.statusCode || 0);
      const msg = String(err?.message || '').toLowerCase();
      const isTimeout =
        err?.name === 'AbortError' ||
        err?.name === 'RequestTimeoutError' ||
        err?.name === 'RequestAbortedError' ||
        msg.includes('timeout') ||
        msg.includes('timed out') ||
        msg.includes('aborted');
      const isRetryable =
        isTimeout || status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
      if (!isRetryable || i >= GEMINI_HELPER_PROGRESSIVE_TIMEOUTS_MS.length - 1) {
        throw err;
      }
      const backoff = status === 429 ? [1_500, 3_500, 7_000][i] : [400, 1_200, 2_500][i];
      await new Promise((r) => setTimeout(r, backoff));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

function selectRelevantKnowledge(query: string, docs: KnowledgeDocument[]): string {
  if (docs.length === 0) return 'No knowledge base documents available.';
  const terms = query
    .toLowerCase()
    .split(/[\s،,.?!؟]+/)
    .filter((w) => w.length > 2);

  const scored = docs.map((doc) => {
    const haystack = `${doc.name} ${doc.content}`.toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (haystack.includes(term)) score += 1;
    }
    return { doc, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const picked = scored.slice(0, 3).map((s) => `[Source: ${s.doc.name}]\n${s.doc.content}`);
  return picked.join('\n\n---\n\n');
}

function formatConversation(messages: Message[]): string {
  return messages
    .slice(-16)
    .map((m) => `${m.senderName} (${m.senderType}): ${m.content}`)
    .join('\n');
}

export async function generateSuggestedReply(params: {
  agent: AIAgent;
  messages: Message[];
  docs: KnowledgeDocument[];
  contactName: string;
}): Promise<{ reply: string; shouldHandoff: boolean; confidence: number; intent: string }> {
  const ai = getAIClient();
  const transcript = formatConversation(params.messages);
  const lastText = params.messages[params.messages.length - 1]?.content ?? '';
  const kbContext = selectRelevantKnowledge(lastText, params.docs);

  const interaction = await createInteractionWithProgressiveRetry(ai, {
    model: 'gemini-helium',
    system_instruction: `${params.agent.systemPrompt}

Response language setting: ${params.agent.responseLanguage}.
Handoff rules: ${params.agent.handoffRules}.
Always rely strictly on the provided Knowledge Base context below. Never invent prices or unverified commitments.`,
    input: `Contact: ${params.contactName}

Relevant Knowledge Base Context:
${kbContext}

Recent WhatsApp Conversation:
${transcript}

Generate the best next WhatsApp reply for the customer, classify the intent, estimate confidence (0 to 1), and decide if human handoff is needed.`,
    store: false,
    generation_config: { thinking_level: 'low' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          reply: { type: 'string', description: 'Ready-to-send concise WhatsApp reply.' },
          intent: {
            type: 'string',
            description:
              'One of: Asking About Price, Interested in Service, Requesting Support, Complaint, Booking Request, Follow-up, Not Interested',
          },
          confidence: { type: 'number', description: 'Confidence score between 0 and 1.' },
          shouldHandoff: {
            type: 'boolean',
            description: 'True if human agent escalation is recommended.',
          },
        },
        required: ['reply', 'intent', 'confidence', 'shouldHandoff'],
      },
    },
  });

  const text = interaction.output_text?.trim();
  if (!text) {
    throw new Error('Empty response received from Gemini.');
  }
  return JSON.parse(text);
}

export async function analyzeConversation(params: {
  messages: Message[];
  contactName: string;
  docs: KnowledgeDocument[];
}): Promise<{
  summary: string;
  customerNeed: string;
  objections: string;
  interestLevel: string;
  intent: string;
  nextStep: string;
}> {
  const ai = getAIClient();
  const transcript = formatConversation(params.messages);

  const interaction = await createInteractionWithProgressiveRetry(ai, {
    model: 'gemini-helium',
    system_instruction:
      'You are a senior CRM sales analyst. Produce crisp, practical Arabic or English insights matching the dominant language of the conversation. Do not fabricate facts not present in the messages.',
    input: `Analyze this WhatsApp conversation with ${params.contactName}:\n\n${transcript}`,
    store: false,
    generation_config: { thinking_level: 'low' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          summary: { type: 'string' },
          customerNeed: { type: 'string' },
          objections: { type: 'string' },
          interestLevel: { type: 'string', description: 'High, Medium, or Low' },
          intent: { type: 'string' },
          nextStep: { type: 'string' },
        },
        required: ['summary', 'customerNeed', 'objections', 'interestLevel', 'intent', 'nextStep'],
      },
    },
  });

  const text = interaction.output_text?.trim();
  if (!text) {
    throw new Error('Empty analysis response received from Gemini.');
  }
  return JSON.parse(text);
}

export async function runAgentSandboxTest(params: {
  agent: AIAgent;
  docs: KnowledgeDocument[];
  userMessage: string;
}): Promise<{
  reply: string;
  intent: string;
  confidence: number;
  shouldHandoff: boolean;
  matchedSources: string[];
}> {
  const ai = getAIClient();
  const kbContext = selectRelevantKnowledge(params.userMessage, params.docs);
  const matchedSources = params.docs.slice(0, 3).map((d) => d.name);

  const interaction = await createInteractionWithProgressiveRetry(ai, {
    model: 'gemini-helium',
    system_instruction: `${params.agent.systemPrompt}

Response language setting: ${params.agent.responseLanguage}.
Handoff rules: ${params.agent.handoffRules}.
Confidence threshold: ${params.agent.confidenceThreshold}.`,
    input: `Knowledge Base Context:\n${kbContext}\n\nCustomer Test Message:\n${params.userMessage}`,
    store: false,
    generation_config: { thinking_level: 'low' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          reply: { type: 'string' },
          intent: { type: 'string' },
          confidence: { type: 'number' },
          shouldHandoff: { type: 'boolean' },
        },
        required: ['reply', 'intent', 'confidence', 'shouldHandoff'],
      },
    },
  });

  const text = interaction.output_text?.trim();
  if (!text) {
    throw new Error('Empty sandbox response received from Gemini.');
  }
  const parsed = JSON.parse(text) as {
    reply: string;
    intent: string;
    confidence: number;
    shouldHandoff: boolean;
  };
  return { ...parsed, matchedSources };
}

export async function extractContactFieldsFromConversation(params: {
  messages: Message[];
  contact: Contact;
  customFields: CustomField[];
}): Promise<{
  standardFields: Partial<
    Pick<
      Contact,
      | 'name'
      | 'email'
      | 'secondaryPhone'
      | 'company'
      | 'jobTitle'
      | 'city'
      | 'country'
      | 'address'
      | 'website'
      | 'language'
      | 'budget'
      | 'preferredContactTime'
      | 'notes'
    >
  >;
  customFields: Record<string, string>;
}> {
  const ai = getAIClient();
  const transcript = formatConversation(params.messages);
  const customSchemaList = params.customFields
    .map((f) => `- key="${f.key}" label="${f.name}" type="${f.fieldType}"${f.options?.length ? ` options=[${f.options.join(', ')}]` : ''}`)
    .join('\n');

  const customProps: Record<string, { type: string; description: string }> = {};
  for (const f of params.customFields) {
    customProps[f.key] = {
      type: 'string',
      description: `Value for custom field "${f.name}" (type: ${f.fieldType}). Empty string if not mentioned.`,
    };
  }

  const interaction = await createInteractionWithProgressiveRetry(ai, {
    model: 'gemini-helium',
    system_instruction:
      'You extract factual CRM contact data from WhatsApp conversations. Extract ONLY facts clearly stated or directly implied in the conversation. Return empty string "" for any field not mentioned. Never guess or invent data.',
    input: `Existing contact:
- Name: ${params.contact.name}
- Phone: ${params.contact.phone}
- Email: ${params.contact.email || ''}
- Company: ${params.contact.company || ''}

Company Custom Fields to extract:
${customSchemaList || 'None'}

WhatsApp Conversation:
${transcript}

Extract all available standard contact fields and custom field values.`,
    store: false,
    generation_config: { thinking_level: 'low' },
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          email: { type: 'string' },
          secondaryPhone: { type: 'string' },
          company: { type: 'string' },
          jobTitle: { type: 'string' },
          city: { type: 'string' },
          country: { type: 'string' },
          address: { type: 'string' },
          website: { type: 'string' },
          language: { type: 'string' },
          budget: { type: 'string' },
          preferredContactTime: { type: 'string' },
          notes: { type: 'string' },
          customFields: {
            type: 'object',
            properties: customProps,
          },
        },
        required: ['email', 'company', 'city', 'budget', 'notes', 'customFields'],
      },
    },
  });

  const text = interaction.output_text?.trim();
  if (!text) {
    throw new Error('Empty extraction response received from Gemini.');
  }
  const raw = JSON.parse(text) as Record<string, any>;
  const standardKeys = [
    'name',
    'email',
    'secondaryPhone',
    'company',
    'jobTitle',
    'city',
    'country',
    'address',
    'website',
    'language',
    'budget',
    'preferredContactTime',
    'notes',
  ] as const;

  const standardFields: Record<string, string> = {};
  for (const key of standardKeys) {
    const val = raw[key];
    if (typeof val === 'string' && val.trim()) {
      standardFields[key] = val.trim();
    }
  }

  const extractedCustom: Record<string, string> = {};
  if (raw.customFields && typeof raw.customFields === 'object') {
    for (const [k, v] of Object.entries(raw.customFields)) {
      if (v !== undefined && v !== null && String(v).trim()) {
        extractedCustom[k] = String(v).trim();
      }
    }
  }

  return { standardFields, customFields: extractedCustom };
}
