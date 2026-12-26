// Successor discovery for one-click swap: Workshop candidates that replace a flagged mod.
// Re-uploads usually keep the title (often adding "[1.15]" or "(Updated)"), say
// "successor of <name>" in the description, or come from the same author.
// scoreCandidates/extractSuccessorClaims are pure and offline-testable;
// findSuccessors orchestrates browseWorkshop (2 queries max, failures tolerated).

import { browseWorkshop, type BrowseOptions, type BrowseResult } from './browse.ts';

export type SuccessorCandidate = { id: string; title: string; timeUpdated: number; score: number; reasons: string[] };
export type SuccessorSubject = { id: string; title: string; appid: number; author?: string; description?: string };
export type FoundItem = { id: string; title: string; timeUpdated: number; description?: string; author?: string };

// --- title normalization -----------------------------------------------------

const STOPWORDS = new Set(['the', 'and', 'for', 'with', 'mod', 'fix', 'patch', 'update']);

/** Lowercase, drop [..] brackets, "(Updated)"-style parens and punctuation. */
export function normTitle(s: string): string {
  return s
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:updated?|new|fixed|fresh|active|continued)\)/gi, ' ')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokens(s: string): string[] {
  return normTitle(s).split(' ').filter(t => t.length >= 3 && !STOPWORDS.has(t));
}

/** Search query: title without bracket/paren decorations. */
function cleanTitle(s: string): string {
  return s.replace(/\[[^\]]*\]/g, ' ').replace(/\((?:updated?|new|fixed|fresh|active|continued)\)/gi, ' ')
    .replace(/\s+/g, ' ').trim();
}

// --- version claims (same idea as src/audit.ts GAME_VER_RE, kept local) -------

const GAME_VER_RE = /\b1\.(\d{1,2})(?:\.(\d{1,2}|\*|[xX]))?\b/g;
type Ver = [number, number, number];
const cmp = (a: Ver, b: Ver) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

function bestClaim(s: string): Ver | null {
  let best: Ver | null = null;
  for (const m of s.matchAll(GAME_VER_RE)) {
    const patch = m[2] && /^\d+$/.test(m[2]) ? Number(m[2]) : 0;
    const v: Ver = [1, Number(m[1]), patch];
    if (!best || cmp(v, best) > 0) best = v;
  }
  return best;
}

function parseGame(v: string | null): Ver | null {
  if (!v) return null;
  const m = v.match(/(\d{1,2})\.(\d{1,2})(?:\.(\d{1,2}))?/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}
const verStr = (v: Ver) => `${v[0]}.${v[1]}`;

// --- successor phrases ----------------------------------------------------------

const CLAIM_RE = new RegExp(
  '\\b(?:spiritual\\s+|new\\s+|maintained\\s+|active\\s+)?successors?\\s+(?:of|to)' +
  '|(?:updated|new|fixed|maintained|continued)\\s+version\\s+of' +
  '|continuation\\s+of|continues\\s+the\\s+(?:work\\s+)?(?:of|from)' +
  '|re-?uploads?\\s+of|re-?upload(?:ed)?\\s+(?:version\\s+)?of' +
  '|taken\\s+over\\s+from|updated\\s+(?:and\\s+continued\\s+)?(?:mod\\s+)?of', 'gi');

/** Mod names after successor phrases; line/clause-bounded, ≤80 chars, deduped. */
export function extractSuccessorClaims(description: string): string[] {
  const out: string[] = [];
  for (const m of description.matchAll(CLAIM_RE)) {
    const tail = description.slice((m.index ?? 0) + m[0].length);
    const name = (tail.match(/^ ?((?:[^\n,;:.!?\u2013\u2014()\u201c\u201d"«»]|\.(?=\d)){1,80})/) ?? [])[1]
      ?.trim().replace(/^(?:the|a|an)\s+/i, '') ?? '';
    if (normTitle(name) && !out.some(o => o.toLowerCase() === name.toLowerCase())) out.push(name);
  }
  return out;
}

/** Does a claim name refer to the subject? Normalized containment or ≥60% token overlap. */
function refersToSubject(claim: string, subjectNorm: string, subjectTokens: string[]): boolean {
  const c = normTitle(claim);
  if (!c) return false;
  if (c === subjectNorm || subjectNorm.includes(c) || c.includes(subjectNorm)) return true;
  if (!subjectTokens.length) return false;
  const cand = new Set(c.split(' '));
  const hits = subjectTokens.filter(t => cand.has(t)).length;
  return hits / subjectTokens.length >= 0.6;
}

// --- pure scoring ----------------------------------------------------------------

const DAY = 86400;

/** Rank found Workshop items as replacements for subject. Subject itself excluded, score ≥25 kept. */
export function scoreCandidates(
  subject: SuccessorSubject,
  gameVersion: string | null,
  found: FoundItem[]
): SuccessorCandidate[] {
  const subjNorm = normTitle(subject.title);
  const subjTok = tokens(subject.title);
  const subjAuthor = subject.author?.trim().toLowerCase() ?? '';
  const game = parseGame(gameVersion);
  const now = Date.now() / 1000;
  const out: SuccessorCandidate[] = [];

  for (const f of found) {
    if (!f.id || f.id === subject.id || !f.title) continue;
    let score = 0;
    const reasons: string[] = [];
    const candNorm = normTitle(f.title);

    if (candNorm && candNorm === subjNorm) {
      score += 40; reasons.push('identical title once version tags / "(Updated)" are stripped');
    } else if (subjTok.length) {
      const candTok = new Set(tokens(f.title));
      const hits = subjTok.filter(t => candTok.has(t)).length;
      if (hits / subjTok.length >= 0.8) {
        score += 25;
        reasons.push(`title matches ${Math.round((hits / subjTok.length) * 100)}% of "${subject.title}" words`);
      }
    }

    const text = [f.title, f.description ?? ''].join(' ');
    const claim = bestClaim(text);
    if (game && claim && cmp(claim, game) > 0) {
      score += 20; reasons.push(`claims ${verStr(claim)} — newer than game ${verStr(game)}`);
    }

    if (subjAuthor && f.author?.trim().toLowerCase() === subjAuthor) {
      score += 15; reasons.push(`same author (${f.author})`);
    }

    const ageDays = f.timeUpdated ? (now - f.timeUpdated) / DAY : Infinity;
    if (ageDays <= 180) {
      score += 10; reasons.push(`updated ${Math.max(0, Math.round(ageDays))} days ago`);
    }

    const fc = f.description ? extractSuccessorClaims(f.description) : [];
    const named = fc.find(c => refersToSubject(c, subjNorm, subjTok));
    if (named) { score += 50; reasons.push(`description names it a successor of "${named}"`); }

    if (score >= 25) out.push({ id: f.id, title: f.title, timeUpdated: f.timeUpdated, score, reasons });
  }
  out.sort((a, b) => b.score - a.score || b.timeUpdated - a.timeUpdated);
  return out;
}

// --- network orchestration ---------------------------------------------------------

const pace = (ms: number) => new Promise(r => setTimeout(r, ms));

function toFound(items: { id: string; title: string; author?: string; subtitle?: string; updated?: string }[]): FoundItem[] {
  return items.map(b => ({
    id: b.id, title: b.title,
    timeUpdated: b.updated ? Math.floor(Date.parse(b.updated) / 1000) || 0 : 0,
    description: b.subtitle, author: b.author
  }));
}

/**
 * Fetch Workshop candidates for ≤2 queries — cleaned title, then the first
 * "successor of …" name in the subject description — and score them.
 * sort must be one Steam applies the searchtext to: 'trend' (verified 2026-12-26;
 * 'lastupdated'/'mostrecent' return the global feed and silently ignore the query).
 * A failing query is skipped; only total failure yields []. gameVersion may be null.
 */
export async function findSuccessors(
  subject: SuccessorSubject,
  opts: { gameVersion?: string | null; limit?: number; browse?: (o: BrowseOptions) => Promise<BrowseResult> } = {}
): Promise<SuccessorCandidate[]> {
  const browse = opts.browse ?? browseWorkshop;
  const limit = opts.limit ?? 25;
  const queries: string[] = [];
  const q1 = cleanTitle(subject.title);
  if (q1) queries.push(q1);
  const claim = subject.description ? extractSuccessorClaims(subject.description)[0] : undefined;
  if (claim && !queries.some(q => q.toLowerCase() === claim.toLowerCase())) queries.push(claim);

  const merged = new Map<string, FoundItem>();
  for (let i = 0; i < queries.length; i++) {
    if (i) await pace(1500); // steamcommunity rate-limits bursts
    try {
      const res = await browse({ appid: subject.appid, searchText: queries[i], sort: 'trend' });
      for (const f of toFound(res.items.slice(0, limit))) if (!merged.has(f.id)) merged.set(f.id, f);
    } catch { /* tolerate one dead query */ }
  }
  return scoreCandidates(subject, opts.gameVersion ?? null, [...merged.values()]);
}
