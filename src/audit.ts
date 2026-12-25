// Pack audit: per-mod ✓/⚠/✗ built from signals we already have on disk plus Steam comments.
// Sources: launcher metadata supported_game_version, version claims in title/description,
// time_updated staleness vs the game version (setting v3.version), last-3-comments keyword scan.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Store } from './db.ts';
import { fetchComments } from './browse.ts';

export type AuditStatus = 'ok' | 'warn' | 'problem';
export type AuditItem = { id: string; title: string; status: AuditStatus; reasons: string[] };

type Ver = [number, number, number];

export function parseVer(v: string | null | undefined): Ver | null {
  if (!v) return null;
  const m = String(v).match(/(\d{1,2})\.(\d{1,2})(?:\.(\d{1,2}))?/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
}
const verStr = (v: Ver) => `${v[0]}.${v[1]}`;
const cmp = (a: Ver, b: Ver) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

// Paradox game versions are 1.x.y — free text matching keeps dates/DLC ids out.
const GAME_VER_RE = /\b1\.(\d{1,2})(?:\.(\d{1,2}|\*|[xX]))?\b/g;
function textClaims(s: string): Ver | null {
  let best: Ver | null = null;
  for (const m of s.matchAll(GAME_VER_RE)) {
    const patch = m[2] && /^\d+$/.test(m[2]) ? Number(m[2]) : 0;
    const v: Ver = [1, Number(m[1]), patch];
    if (!best || cmp(v, best) > 0) best = v;
  }
  return best;
}

const BROKEN_RE = /\b(broken|not working|doesn'?t work|does not work|crash(?:es|ing)?|outdated|unmaintained|incompatible|abandon)/i;
const FIXED_RE = /\b(updated|fixed|works (again|fine|perfectly|now)|compatible)\b/i;

/** .metadata/metadata.json shipped inside a workshop zip (Steam-generated folder layout). */
function metadataClaim(dir: string): string | null {
  for (const p of [join(dir, '.metadata', 'metadata.json'), join(dir, 'metadata.json')]) {
    if (!existsSync(p)) continue;
    try {
      const j = JSON.parse(readFileSync(p, 'utf8'));
      const v = j?.supported_game_version ?? j?.meta?.supported_version ?? j?.supported_version ?? j?.gameVersion;
      if (typeof v === 'string' && parseVer(v)) return v;
    } catch { /* malformed metadata is no signal */ }
  }
  return null;
}

export async function auditPack(
  store: Store,
  packMods: { mod_id: string; title: string }[],
  opts: { gameVersion?: string | null; comments?: boolean } = {}
): Promise<AuditItem[]> {
  const game = parseVer(opts.gameVersion ?? store.setting('v3.version') ?? null);
  const wantComments = opts.comments !== false;
  const items: AuditItem[] = [];

  for (const pm of packMods) {
    const reasons: string[] = [];
    let problem = false, warn = false;
    const mod = store.getMod(pm.mod_id);
    if (!mod) { items.push({ id: pm.mod_id, title: pm.title, status: 'warn', reasons: ['not in library'] }); continue; }

    let claim: Ver | null = null;
    let claimFrom = '';
    const f = store.modFile(pm.mod_id);
    const meta = f && existsSync(f.path) ? metadataClaim(f.path) : null;
    if (meta) { claim = parseVer(meta); claimFrom = 'mod metadata'; }
    let desc = '';
    try { desc = String(JSON.parse(mod.raw ?? '{}')?.description ?? ''); } catch { /* raw missing */ }
    const textClaim = textClaims([pm.title, mod.title ?? '', desc].join(' '));
    if (!claim && textClaim) { claim = textClaim; claimFrom = 'title/description'; }

    if (game && claim) {
      const c = cmp(claim, game);
      if (c < 0) { problem = true; reasons.push(`claims support for ${verStr(claim)}, game is ${verStr(game)} (${claimFrom})`); }
      else if (c > 0) { warn = true; reasons.push(`targets ${verStr(claim)} — newer than your game (${claimFrom})`); }
      else reasons.push(`matches game ${verStr(game)} (${claimFrom})`);
    } else if (game && !claim) {
      warn = true; reasons.push('no version signal — can not confirm it works on ' + verStr(game));
    } else if (claim) {
      reasons.push(`last claims ${verStr(claim)} — set the game version in Settings to compare`);
    }

    const ageDays = mod.time_updated ? (Date.now() / 1000 - mod.time_updated) / 86400 : 0;
    if (ageDays > 270) {
      warn = true;
      reasons.push(`not updated in ${Math.round(ageDays / 30)} months`);
    }

    if (wantComments && /^\d{6,}$/.test(pm.mod_id)) {
      try {
        const cs = await fetchComments(pm.mod_id, { limit: 3 });
        const broken = cs.filter(c => BROKEN_RE.test(c.text));
        const newestBroken = broken.length ? Math.max(...broken.map(c => c.ts)) : 0;
        const fixedAfter = cs.some(c => FIXED_RE.test(c.text) && c.ts > newestBroken);
        if (broken.length >= 2 && !fixedAfter) { problem = true; reasons.push(`${broken.length}/3 recent comments report problems`); }
        else if (broken.length === 1 && !fixedAfter) { warn = true; reasons.push('a recent comment reports problems'); }
        else if (broken.length && fixedAfter) { warn = true; reasons.push('problem reports, but a newer comment says it works'); }
      } catch { reasons.push('comments unavailable'); }
      await new Promise(r => setTimeout(r, 500)); // pace steamcommunity
    }

    const status: AuditStatus = problem ? 'problem' : warn ? 'warn' : 'ok';
    if (status === 'ok' && !reasons.length) reasons.push('no negative signals');
    items.push({ id: pm.mod_id, title: mod.title || pm.title, status, reasons });
  }
  return items;
}
