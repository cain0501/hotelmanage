/**
 * Lexical knowledge retrieval for the AI workbench.
 *
 * Knowledge rows are reference data, not instructions. This module only
 * tokenizes, scores and extracts source snippets locally; access control stays
 * with the caller (RLS on assistant_knowledge).
 */

export type KnowledgeRow = {
  id?: string;
  title?: string;
  category?: string;
  content?: string;
  source?: string;
  scope?: string;
  source_type?: string;
  keywords?: unknown;
  version?: number;
  effective_from?: string | null;
  expires_at?: string | null;
  updated_at?: string | null;
  status?: string;
  [key: string]: unknown;
};

export type KnowledgeSearchOptions = {
  category?: string;
  limit?: number;
  today?: string;
  includeContent?: boolean;
};

export type KnowledgeMatch = {
  id: string;
  title: string;
  category: string;
  source: string;
  source_type: string;
  scope: string;
  version: number;
  updated_at: string;
  effective_from: string;
  expires_at: string;
  score: number;
  matched_terms: string[];
  snippets: string[];
  content?: string;
};

type QueryTerm = { term: string; weight: number };

export const KNOWLEDGE_SELECT_FIELDS = 'id,title,category,content,source,scope,source_type,keywords,version,effective_from,expires_at,updated_at,status';

const FIELD_WEIGHTS = { title: 4, keywords: 3, category: 1.2, source: 0.4, content: 1 };
const MAX_FIELD_OCCURRENCES = 5;
const MAX_SNIPPET_LENGTH = 220;
const MIN_COVERAGE = 0.15;
const HAN_RUN = /^\p{Script=Han}+$/u;

export function normalizeKnowledgeText(value: unknown): string {
  return String(value || '').normalize('NFKC').toLowerCase().trim();
}

function compactKnowledgeText(value: unknown): string {
  return normalizeKnowledgeText(value).replace(/[^\p{L}\p{N}]+/gu, '');
}

function queryChunks(query: string): string[] {
  return normalizeKnowledgeText(query).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

export function knowledgeQueryTerms(query: string): string[] {
  return buildQueryTerms(query).map((entry) => entry.term);
}

function buildQueryTerms(query: string): QueryTerm[] {
  const weights = new Map<string, number>();
  const add = (term: string, weight: number) => {
    if (!term) return;
    weights.set(term, Math.max(weights.get(term) || 0, weight));
  };
  for (const chunk of queryChunks(query)) {
    const parts = chunk.match(/[\p{Script=Han}]+|[^\p{Script=Han}]+/gu) || [chunk];
    for (const part of parts) {
      if (HAN_RUN.test(part)) {
        if (part.length === 1) {
          add(part, 0.35);
          continue;
        }
        add(part, part.length >= 4 ? 3 : 2.2);
        for (let size = 2; size <= Math.min(3, part.length); size += 1) {
          for (let index = 0; index + size <= part.length; index += 1) {
            add(part.slice(index, index + size), size === 2 ? 0.9 : 1.25);
          }
        }
      } else {
        add(part, part.length >= 2 ? 2.4 : 0.35);
      }
    }
  }
  return Array.from(weights.entries())
    .map(([term, weight]) => ({ term, weight }))
    .sort((left, right) => right.weight - left.weight || right.term.length - left.term.length);
}

function countOccurrences(haystack: string, needle: string): number {
  if (!haystack || !needle) return 0;
  let count = 0;
  let from = 0;
  while (count < MAX_FIELD_OCCURRENCES) {
    const index = haystack.indexOf(needle, from);
    if (index === -1) break;
    count += 1;
    from = index + needle.length;
  }
  return count;
}

function phraseBonus(query: string, fields: { title: string; content: string; keywords: string; category: string; source: string }): number {
  const compactQuery = compactKnowledgeText(query);
  if (compactQuery.length < 2) return 0;
  let bonus = 0;
  if (compactKnowledgeText(fields.title).includes(compactQuery)) bonus += 12;
  if (compactKnowledgeText(fields.keywords).includes(compactQuery)) bonus += 8;
  if (compactKnowledgeText(fields.content).includes(compactQuery)) bonus += 4;
  if (compactKnowledgeText(fields.category).includes(compactQuery)) bonus += 2;
  if (compactKnowledgeText(fields.source).includes(compactQuery)) bonus += 1;
  return bonus;
}

function paragraphCandidates(content: string): string[] {
  const byLine = content.split(/\n+/).map((item) => item.trim()).filter(Boolean);
  if (byLine.length > 1) return byLine;
  return content.split(/(?<=[。！？!?；;])\s*/).map((item) => item.trim()).filter(Boolean);
}

function makeSnippet(paragraph: string, terms: QueryTerm[]): string {
  const text = paragraph.replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const lower = normalizeKnowledgeText(text);
  let firstIndex = -1;
  for (const { term } of terms) {
    const index = lower.indexOf(term);
    if (index !== -1 && (firstIndex === -1 || index < firstIndex)) firstIndex = index;
  }
  if (text.length <= MAX_SNIPPET_LENGTH) return text;
  let start = firstIndex > 70 ? firstIndex - 70 : 0;
  let end = Math.min(text.length, start + MAX_SNIPPET_LENGTH);
  if (end - start < MAX_SNIPPET_LENGTH) start = Math.max(0, end - MAX_SNIPPET_LENGTH);
  const snippet = text.slice(start, end).trim();
  return `${start > 0 ? '…' : ''}${snippet}${end < text.length ? '…' : ''}`;
}

function snippetsFor(content: string, terms: QueryTerm[], query: string): string[] {
  const paragraphs = paragraphCandidates(content);
  if (!paragraphs.length) return [];
  const scored = paragraphs.map((paragraph, index) => {
    const lower = normalizeKnowledgeText(paragraph);
    const termScore = terms.reduce((sum, entry) => sum + countOccurrences(lower, entry.term) * entry.weight, 0);
    return { paragraph, index, score: termScore + phraseBonus(query, { title: '', content: paragraph, keywords: '', category: '', source: '' }) };
  }).sort((left, right) => right.score - left.score || left.index - right.index);
  const chosen = scored.filter((entry) => entry.score > 0).slice(0, 2);
  const fallback = chosen.length ? chosen : scored.slice(0, 1);
  return Array.from(new Set(fallback.map((entry) => makeSnippet(entry.paragraph, terms)).filter(Boolean)));
}

export function rankKnowledgeRows(rows: KnowledgeRow[], query: string, options: KnowledgeSearchOptions = {}): KnowledgeMatch[] {
  const today = options.today || new Date().toISOString().slice(0, 10);
  const categoryFilter = normalizeKnowledgeText(options.category);
  const limit = Math.min(10, Math.max(1, Math.floor(Number(options.limit) || 5)));
  const terms = buildQueryTerms(query);
  const totalWeight = terms.reduce((sum, entry) => sum + entry.weight, 0);

  const matches: KnowledgeMatch[] = [];
  for (const row of rows) {
    if (row.status && String(row.status) !== 'published') continue;
    const category = String(row.category || '');
    if (categoryFilter && normalizeKnowledgeText(category) !== categoryFilter) continue;
    const effectiveFrom = String(row.effective_from || '');
    const expiresAt = String(row.expires_at || '');
    if (effectiveFrom && effectiveFrom > today) continue;
    if (expiresAt && expiresAt < today) continue;

    const title = String(row.title || '');
    const content = String(row.content || '');
    const source = String(row.source || '');
    const keywords = Array.isArray(row.keywords) ? row.keywords.map((item) => String(item)).join(' ') : String(row.keywords || '');
    const fields = {
      title: normalizeKnowledgeText(title),
      content: normalizeKnowledgeText(content),
      keywords: normalizeKnowledgeText(keywords),
      category: normalizeKnowledgeText(category),
      source: normalizeKnowledgeText(source),
    };
    const bonus = phraseBonus(query, fields);
    let score = bonus;
    let matchedWeight = 0;
    const matchedTerms: QueryTerm[] = [];
    for (const entry of terms) {
      const titleHits = countOccurrences(fields.title, entry.term);
      const keywordHits = countOccurrences(fields.keywords, entry.term);
      const contentHits = countOccurrences(fields.content, entry.term);
      const categoryHits = countOccurrences(fields.category, entry.term);
      const sourceHits = countOccurrences(fields.source, entry.term);
      if (titleHits || keywordHits || contentHits || categoryHits || sourceHits) {
        matchedTerms.push(entry);
        matchedWeight += entry.weight;
        score += titleHits * FIELD_WEIGHTS.title * entry.weight;
        score += keywordHits * FIELD_WEIGHTS.keywords * entry.weight;
        score += contentHits * FIELD_WEIGHTS.content * entry.weight;
        score += categoryHits * FIELD_WEIGHTS.category * entry.weight;
        score += sourceHits * FIELD_WEIGHTS.source * entry.weight;
      }
    }
    if (score <= 0) continue;
    const coverage = totalWeight > 0 ? matchedWeight / totalWeight : 0;
    if (coverage < MIN_COVERAGE && bonus === 0) continue;
    matches.push({
      id: String(row.id || ''),
      title,
      category,
      source,
      source_type: String(row.source_type || ''),
      scope: String(row.scope || ''),
      version: Number(row.version || 1),
      updated_at: String(row.updated_at || ''),
      effective_from: effectiveFrom,
      expires_at: expiresAt,
      score: Math.round(score * 100) / 100,
      matched_terms: matchedTerms.sort((left, right) => right.weight - left.weight).slice(0, 8).map((entry) => entry.term),
      snippets: snippetsFor(content, terms, query),
      ...(options.includeContent ? { content } : {}),
    });
  }
  return matches.sort((left, right) => right.score - left.score
    || right.updated_at.localeCompare(left.updated_at)
    || left.title.localeCompare(right.title)).slice(0, limit);
}
