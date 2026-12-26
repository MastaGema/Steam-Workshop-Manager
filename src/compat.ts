// Generated compatibility patches: when two mods ship the SAME relative file path,
// the game silently drops all but the last one — whole sections of mods vanish.
// This merges the shadowed copies into one file (unique entries from every mod,
// the load-order winner for entries two mods share) and drops the result in a
// patch mod that SWM loads last. Keys that genuinely disagree are reported for
// human hands instead of guessed at.

import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { slugify } from './platform.ts';

export type PatchMod = { id: string; title: string; dir: string; order: number };
export type MergeResult = { merged: string; conflicts: string[] };

const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\r' || c === '\n';

/** Split `key = value` entries at brace depth 0 (comment- and quote-aware). */
export function parseTop(src: string): { key: string; text: string }[] {
  const out: { key: string; text: string }[] = [];
  let i = 0;
  const n = src.length;

  const skipBlock = () => { // i points just past '{'
    let depth = 1;
    while (i < n && depth > 0) {
      const c = src[i]!;
      if (c === '"') {
        i++;
        while (i < n && src[i] !== '"') { if (src[i] === '\\') i++; i++; }
        i++;
        continue;
      }
      if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
      if (c === '{') depth++;
      else if (c === '}') depth--;
      i++;
    }
  };

  while (i < n) {
    while (i < n && (isSpace(src[i]!) || (src[i] === '/' && src[i + 1] === '/'))) {
      if (src[i] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
      i++;
    }
    if (i >= n) break;
    const start = i;
    while (i < n && src[i] !== '=' && src[i] !== '{' && src[i] !== '}') i++;
    if (i >= n) break;
    if (src[i] === '}') { i++; continue; } // stray closing brace: skip, keep parsing
    if (src[i] === '{') { i++; skipBlock(); continue; }
    const key = src.slice(start, i).trim();
    i++; // past '='
    while (i < n && isSpace(src[i]!)) i++;
    if (src[i] === '{') { i++; skipBlock(); }
    else if (src[i] === '"') {
      i++;
      while (i < n && src[i] !== '"') { if (src[i] === '\\') i++; i++; }
      i++;
    } else { while (i < n && src[i] !== '\n' && !isSpace(src[i]!)) i++; }
    if (key) out.push({ key: key.toLowerCase(), text: src.slice(start, i).trim() });
  }
  return out;
}

/** Union of two script texts; `winner` entries replace same-key loser entries. */
export function mergeScript(loser: string, winner: string): MergeResult {
  const le = parseTop(loser);
  const we = parseTop(winner);
  const wmap = new Map(we.map(e => [e.key, e]));
  const conflicts: string[] = [];
  const keep: string[] = [];
  for (const e of le) {
    if (e.key === 'namespace') { keep.push(e.text); continue; } // cheap to carry both
    const w = wmap.get(e.key);
    if (!w) { keep.push(e.text); continue; }
    if (w.text !== e.text) conflicts.push(e.key);
  }
  const merged = [
    '// merged by Steam Workshop Manager (compat patch) — unique entries from both mods,',
    '// shared entries taken from the one that loads later',
    ...keep, '', ...we.map(e => e.text)
  ].join('\n') + '\n';
  return { merged, conflicts };
}

const LOC_RE = /^\s*([A-Za-z0-9_]+)\s*:\s*\d*\s/;

/** Split a loc file into one record per key (continuation lines stay attached). */
function locRecords(text: string): Map<string, string> {
  const out = new Map<string, string>();
  let cur: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(LOC_RE);
    if (m) { cur = m[1]!; out.set(cur.toLowerCase(), line); }
    else if (cur && line.trim() && !line.trim().startsWith('//')) {
      out.set(cur.toLowerCase(), out.get(cur.toLowerCase()) + '\n' + line);
    }
  }
  return out;
}

export function mergeLoc(loser: string, winner: string): MergeResult {
  const lm = locRecords(loser);
  const wm = locRecords(winner);
  const conflicts: string[] = [];
  const lines: string[] = [
    '# merged by Steam Workshop Manager (compat patch) — shared keys taken from the mod that loads later'
  ];
  // keep the `l_english:` language header (lines before the first key record) —
  // from the loser if it has one, else from the winner, so the game still loads the file
  const prefixOf = (text: string): string[] => {
    const ls = text.split(/\r?\n/);
    const idx = ls.findIndex(x => LOC_RE.test(x));
    return idx < 0 ? [] : ls.slice(0, idx).filter(x => x.trim() && !x.trim().startsWith('#'));
  };
  let header = prefixOf(loser);
  if (!header.length) header = prefixOf(winner);
  for (const h of header) if (!lines.includes(h)) lines.push(h);
  for (const [k, v] of lm) {
    const w = wm.get(k);
    if (!w) { lines.push(v); continue; }
    if (w !== v) conflicts.push(k);
  }
  for (const v of wm.values()) lines.push(v);
  return { merged: lines.join('\n') + '\n', conflicts };
}

const BINARY = /\.(png|jpg|jpeg|dds|tga|bmp|gif|ogg|mp3|wav|ico|fsm|db|bin)$/i;

export type PatchReport = {
  dir: string;
  mergedFiles: number;
  skipped: string[];
  manual: { relPath: string; keys: string[] }[];
};

/**
 * relPaths: duplicated relative paths (from the deep scan). For each, every pack mod
 * that actually has the file is merged in load order (later = winner). Returns the
 * patch folder — drop it into the pack as a local mod that loads last.
 */
export function buildCompatPatch(
  packName: string, destRoot: string, mods: PatchMod[], relPaths: string[]
): PatchReport {
  const dir = join(destRoot, 'swm-compat-' + slugify(packName));
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const sorted = [...mods].sort((a, b) => a.order - b.order);
  const manual: PatchReport['manual'] = [];
  const skipped: string[] = [];
  let mergedFiles = 0;

  for (const rel of relPaths) {
    if (BINARY.test(rel)) { skipped.push(rel); continue; }
    const present = sorted.filter(m => { try { return existsSync(join(m.dir, rel)) && statSync(join(m.dir, rel)).isFile(); } catch { return false; } });
    if (present.length < 2) { skipped.push(rel); continue; }
    const conflicts: string[] = [];
    const isLoc = /^locali[sz]ation[\\/]/i.test(rel) || /\.yml$/i.test(rel) || /\.yaml$/i.test(rel);
    let cur: string;
    let failed = false;
    try { cur = readFileSync(join(present[0]!.dir, rel), 'utf8'); } catch { failed = true; cur = ''; }
    for (const m of failed ? [] : present.slice(1)) {
      let t: string | null = null;
      try { t = readFileSync(join(m.dir, rel), 'utf8'); } catch { t = null; }
      if (t === null) { failed = true; break; }
      const r: MergeResult = isLoc ? mergeLoc(cur, t) : mergeScript(cur, t);
      cur = r.merged;
      for (const c of r.conflicts) if (!conflicts.includes(c)) conflicts.push(c);
    }
    if (failed) { skipped.push(rel); continue; }
    const out = join(dir, rel);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, cur);
    if (conflicts.length) manual.push({ relPath: rel, keys: conflicts });
    mergedFiles++;
  }

  writeFileSync(join(dir, 'COMPAT-REPORT.md'), [
    `# Compatibility patch for "${packName}"`,
    '',
    `Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} by Steam Workshop Manager.`,
    'This mod loads LAST, so its merged copies win over the original files —',
    'content that the game used to silently drop (file shadowing) now loads.',
    '',
    `**Merged files:** ${mergedFiles}`,
    ...(manual.length ? ['', '## Needs a human (both mods define these differently — later one kept):', ...manual.map(x => `- \`${x.relPath}\` — ${x.keys.slice(0, 12).join(', ')}${x.keys.length > 12 ? ` (+${x.keys.length - 12} more)` : ''}`)] : ['', 'No genuinely clashing entries found — the merge preserved everything.']),
    ...(skipped.length ? ['', '## Skipped (binary or unreadable — last mod loaded still wins):', ...skipped.map(r => `- \`${r}\``)] : []),
    '',
    'To fix the "needs a human" entries: edit the file in THIS folder — it overrides both mods.'
  ].join('\n'));

  return { dir, mergedFiles, skipped, manual };
}
