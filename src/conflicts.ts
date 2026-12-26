// Conflict audit v1: compares the mod roots a pack actually deploys (on-disk cache dirs).
// Victoria 3 loads same-path files last-wins and duplicate event namespaces silently override,
// so we report per-pair duplicate files + shared namespaces with a rough hurt score.

import { readdir, readFile, stat } from 'node:fs/promises';

export type ConflictReport = {
  a: string; b: string;
  duplicateFiles: { relPath: string; danger: 'high' | 'medium' | 'low' }[];
  sharedNamespaces: string[];
  score: number;
};

export type ModScan = { files: Set<string>; namespaces: Set<string> };

const MAX_DEPTH = 8;
const MAX_PARSE_BYTES = 1024 * 1024; // only parse event files up to 1 MiB
const SKIP_NAMES = new Set(['.metadata', 'thumbnail.png', 'descriptor.mod']);
const NS_RE = /^\s*([A-Za-z_][\w]*)\s*=\s*\{/gm;
// Victoria 3's real declaration is a `namespace = name` line; the block regex above is the
// spec's heuristic (a top-level `name = {` reads like a namespace). Both are collected.
const NS_LINE_RE = /^\s*namespace\s*=\s*([A-Za-z_][\w]*)\s*$/gim;
const SCORE_CAP = 9999;

/** Recursively list a mod root; relPaths lowercased, '/'-joined. Event .txt files also yield namespaces. */
export async function scanModRoot(dir: string): Promise<ModScan> {
  const files = new Set<string>();
  const namespaces = new Set<string>();
  const root = dir.replace(/\\/g, '/').replace(/\/+$/, '');
  await walk(root, '', 0, files, namespaces);
  return { files, namespaces };
}

async function walk(root: string, rel: string, depth: number, files: Set<string>, ns: Set<string>) {
  if (depth > MAX_DEPTH) return;
  let entries;
  try {
    entries = await readdir(root + (rel ? '/' + rel : ''), { withFileTypes: true });
  } catch { return; } // unreadable subtree: treat as empty
  for (const e of entries) {
    if (SKIP_NAMES.has(e.name.toLowerCase())) continue;
    const relPath = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) { await walk(root, relPath, depth + 1, files, ns); continue; }
    if (!e.isFile()) continue;
    const lower = relPath.toLowerCase();
    files.add(lower);
    if (!lower.startsWith('events/') || !lower.endsWith('.txt')) continue; // localization file names are NOT namespaces
    try {
      const full = root + '/' + relPath;
      if ((await stat(full)).size > MAX_PARSE_BYTES) continue;
      parseNamespaces(await readFile(full, 'utf8'), ns);
    } catch { /* skip unreadable files */ }
  }
}

/**
 * Approximation: a `name = {` line counts as a namespace only when brace depth (crude count of
 * '{' minus '}' in all preceding text, comments and quoted braces ignored) is 0, i.e. the
 * declaration sits at the top level of the file. Good enough for well-formatted event files.
 */
function parseNamespaces(text: string, out: Set<string>) {
  const depthAt = (i: number) => {
    const before = text.slice(0, i);
    return (before.match(/\{/g)?.length ?? 0) - (before.match(/\}/g)?.length ?? 0);
  };
  for (const m of text.matchAll(NS_RE)) {
    if (m[1] && depthAt(m.index) === 0) out.add(m[1].toLowerCase());
  }
  for (const m of text.matchAll(NS_LINE_RE)) {
    if (m[1] && depthAt(m.index) === 0) out.add(m[1].toLowerCase());
  }
}

/** Path-based danger: content-defining dirs beat cosmetic ones when two mods ship the same file. */
export function dangerOf(relPath: string): 'high' | 'medium' | 'low' {
  const p = relPath.toLowerCase();
  if (p.startsWith('common/') || p.startsWith('events/')) return 'high';
  if (p.startsWith('localization') || p.startsWith('localisation')) return 'medium';
  return 'low'; // gui/, gfx/, sound/, interface/, everything else
}

/** Compare two on-disk mod roots by their lowercased relPath sets and event namespaces. */
export async function compareRoots(aId: string, bId: string, aDir: string, bDir: string): Promise<ConflictReport> {
  const [a, b] = await Promise.all([scanModRoot(aDir), scanModRoot(bDir)]);
  return intersect(aId, bId, a, b);
}

function intersect(aId: string, bId: string, a: ModScan, b: ModScan): ConflictReport {
  const duplicateFiles: ConflictReport['duplicateFiles'] = [];
  let high = 0, medium = 0, low = 0;
  for (const relPath of [...a.files].filter(f => b.files.has(f)).sort()) {
    const danger = dangerOf(relPath);
    duplicateFiles.push({ relPath, danger });
    if (danger === 'high') high++; else if (danger === 'medium') medium++; else low++;
  }
  const sharedNamespaces = [...a.namespaces].filter(n => b.namespaces.has(n)).sort();
  const score = Math.min(SCORE_CAP, high * 3 + medium * 2 + low * 1 + sharedNamespaces.length * 4);
  return { a: aId, b: bId, duplicateFiles, sharedNamespaces, score };
}

/**
 * All pairs of a pack's deployed roots. Guards: <2 mods -> []; mods sorted so existing dirs come
 * first and capped at 40 roots; only non-empty reports are returned (highest score first).
 */
export async function auditPackConflicts(mods: { id: string; title: string; dir: string }[]): Promise<ConflictReport[]> {
  if (mods.length < 2) return [];
  const usable = mods.slice(0, 200);
  const withExists: { m: (typeof mods)[number]; ok: boolean }[] = [];
  for (const m of usable) {
    let ok = false;
    try { ok = (await stat(m.dir)).isDirectory(); } catch { ok = false; }
    withExists.push({ m, ok });
  }
  withExists.sort((x, y) => Number(y.ok) - Number(x.ok));
  const picked = withExists.filter(e => e.ok).slice(0, 40).map(e => e.m);
  const scans = new Map<string, ModScan>();
  for (const m of picked) scans.set(m.id, await scanModRoot(m.dir));
  const reports: ConflictReport[] = [];
  for (let i = 0; i < picked.length; i++) {
    for (let j = i + 1; j < picked.length; j++) {
      const a = picked[i]!, b = picked[j]!;
      const r = intersect(a.id, b.id, scans.get(a.id)!, scans.get(b.id)!);
      if (r.duplicateFiles.length || r.sharedNamespaces.length) reports.push(r);
    }
  }
  reports.sort((x, y) => y.score - x.score);
  return reports;
}
