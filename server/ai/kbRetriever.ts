import type { KnowledgeDocument } from '../../src/types.ts';

const CASUAL_PATTERNS = new Set([
  'hi',
  'hello',
  'hey',
  'yo',
  'ok',
  'okay',
  'thanks',
  'thank you',
  'thx',
  'yes',
  'no',
  'bye',
  'good morning',
  'good evening',
  'اهلا',
  'أهلا',
  'مرحبا',
  'مرحباً',
  'سلام',
  'السلام عليكم',
  'وعليكم السلام',
  'ازيك',
  'عامل ايه',
  'شكرا',
  'شكراً',
  'تمام',
  'حسنا',
  'اوك',
  'ماشي',
  'طيب',
  'نعم',
  'لا',
  'صباح الخير',
  'مساء الخير',
]);

const STOP_WORDS = new Set([
  'the', 'is', 'at', 'which', 'on', 'a', 'an', 'and', 'or', 'for', 'to', 'in', 'of', 'with', 'can', 'you', 'me', 'my', 'your', 'about', 'what', 'how', 'do', 'does', 'are', 'this', 'that', 'it', 'please',
  'من', 'في', 'على', 'إلى', 'عن', 'مع', 'هل', 'ما', 'كم', 'هو', 'هي', 'انا', 'أنا', 'انت', 'ممكن', 'لو', 'سمحت', 'عايز', 'اريد', 'بخصوص', 'عندي',
]);

function normalizeText(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '') // Arabic diacritics
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[،,.?!؟:؛"'()[\]{}<>/\\|_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isCasualMessage(text: string): boolean {
  const norm = normalizeText(text);
  if (!norm) return true;
  if (CASUAL_PATTERNS.has(norm)) return true;
  const words = norm.split(' ');
  if (words.length <= 2 && words.every((w) => CASUAL_PATTERNS.has(w))) return true;
  // Pure emojis or punctuation
  if (norm.length <= 2) return true;
  return false;
}

interface KBChunk {
  docId: string;
  docName: string;
  text: string;
  normalized: string;
}

export interface KBRetrievalResult {
  status: 'skipped_casual' | 'hit' | 'no_match' | 'empty_kb';
  contextText: string;
  sources: string[];
  chunks: Array<{ docId: string; docName: string; score: number; snippet: string }>;
}

const CHUNK_CACHE = new Map<string, { signature: string; chunks: KBChunk[] }>();

function chunkDocument(doc: KnowledgeDocument): KBChunk[] {
  const content = String(doc.content || '').trim();
  if (!content) return [];
  const paragraphs = content.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const chunks: KBChunk[] = [];
  let buf = '';
  for (const p of paragraphs) {
    if ((buf + '\n' + p).length > 900 && buf) {
      chunks.push({ docId: doc.id, docName: doc.name, text: buf, normalized: normalizeText(`${doc.name} ${buf}`) });
      buf = p;
    } else {
      buf = buf ? `${buf}\n${p}` : p;
    }
  }
  if (buf) {
    chunks.push({ docId: doc.id, docName: doc.name, text: buf, normalized: normalizeText(`${doc.name} ${buf}`) });
  }
  return chunks;
}

function getTenantChunks(tenantId: string, docs: KnowledgeDocument[]): KBChunk[] {
  const signature = docs.map((d) => `${d.id}:${d.updatedAt}:${d.content.length}`).join('|');
  const cached = CHUNK_CACHE.get(tenantId);
  if (cached && cached.signature === signature) return cached.chunks;

  const chunks = docs.flatMap(chunkDocument);
  if (CHUNK_CACHE.size > 200) CHUNK_CACHE.clear();
  CHUNK_CACHE.set(tenantId, { signature, chunks });
  return chunks;
}

/**
 * Fast, tenant-isolated, relevance-ranked Knowledge Base retrieval.
 * Skips search on casual greetings and NEVER injects zero-score irrelevant docs.
 */
export function retrieveKnowledgeContext(params: {
  tenantId: string;
  query: string;
  docs: KnowledgeDocument[];
  authorizedDocIds?: string[];
  maxChunks?: number;
  forceSearch?: boolean;
}): KBRetrievalResult {
  const eligibleDocs =
    params.authorizedDocIds && params.authorizedDocIds.length > 0
      ? params.docs.filter((d) => d.tenantId === params.tenantId && d.active !== false && params.authorizedDocIds!.includes(d.id))
      : params.docs.filter((d) => d.tenantId === params.tenantId && d.active !== false);

  if (eligibleDocs.length === 0) {
    return { status: 'empty_kb', contextText: '', sources: [], chunks: [] };
  }

  if (!params.forceSearch && isCasualMessage(params.query)) {
    return { status: 'skipped_casual', contextText: '', sources: [], chunks: [] };
  }

  const normalizedQuery = normalizeText(params.query);
  const terms = Array.from(
    new Set(normalizedQuery.split(' ').filter((w) => w.length >= 2 && !STOP_WORDS.has(w)))
  );

  if (terms.length === 0) {
    return { status: 'no_match', contextText: '', sources: [], chunks: [] };
  }

  const allChunks = getTenantChunks(params.tenantId, eligibleDocs);
  const scored: Array<{ chunk: KBChunk; score: number }> = [];

  for (const ch of allChunks) {
    let score = 0;
    const normTitle = normalizeText(ch.docName);
    for (const term of terms) {
      if (normTitle.includes(term)) score += 3;
      if (ch.normalized.includes(term)) {
        // Count occurrences capped at 3 to avoid huge-doc domination
        const occ = Math.min(3, ch.normalized.split(term).length - 1);
        score += occ;
      }
    }
    if (normalizedQuery.length >= 6 && ch.normalized.includes(normalizedQuery)) {
      score += 5;
    }
    if (score > 0) {
      scored.push({ chunk: ch, score });
    }
  }

  if (scored.length === 0) {
    return { status: 'no_match', contextText: '', sources: [], chunks: [] };
  }

  scored.sort((a, b) => b.score - a.score);
  const top = scored.slice(0, params.maxChunks ?? 4);
  const sources = Array.from(new Set(top.map((t) => t.chunk.docName)));
  const contextText = top
    .map((t) => `[Source: ${t.chunk.docName}]\n${t.chunk.text}`)
    .join('\n\n---\n\n');

  return {
    status: 'hit',
    contextText,
    sources,
    chunks: top.map((t) => ({
      docId: t.chunk.docId,
      docName: t.chunk.docName,
      score: t.score,
      snippet: t.chunk.text.slice(0, 180),
    })),
  };
}
