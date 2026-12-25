// Crash analysis + culprit hunt (V2). Verified against real Victoria 3 output:
//   <docs>/crashes/victoria3_<stamp>/  -> exception.txt (stack trace, module names
//   only), meta.yml (Mod_1..N titles of the enabled set at crash time), minidump.dmp
//   (binary, unreadable here), logs/ snapshot (error.log, game.log, debug.log, system.log)
//   <docs>/logs/*.log                  -> "[HH:MM:SS][file.cpp:line]: message" lines;
//   script errors quote game-relative paths (common/…, events/…, gfx/…, localization/…)
//   via "Script location: <path>:<line>" or inline.
// WHAT THIS PROVES: that a path/named file exists inside a mod's folder (the mod
// overrides or adds it) and that a mod title/hint string appears in the crash text.
// WHAT IT DOES NOT PROVE: causation. error.log never names which mod supplied a
// file; the engine only reports relative paths, and vanilla also owns those paths.
// A suspect hit means "this mod ships the file the engine complained about", which
// is evidence, not verdict — especially for generic 00_*.txt base-game filenames.
// Empty suspects = no attribution was possible; read errorLines and investigate.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export type CrashInfo = { when: string; file: string; errorLines: string[]; suspectPaths: string[]; modHints: string[] };

const TEXT_EXT = /\.(log|txt|yml)$/i;
const MAX_FILE_BYTES = 1_500_000; // keep only the tail beyond this; crash context is late
const MAX_ERROR_LINES = 40;
const ERROR_RE = /error|invalid|unknown|failed|exception/i;
// game-relative paths the engine echoes for script/asset errors
const REL_PATH_RE = /(?:common|events|localization(?:_[a-z]+)?|gfx|interface|history|map|gui|prototypes|sound|dlc)[\/\\][\w ().,'+&%\-\u00e9\/\\]+?\.(?:txt|dds|bmp|tga|png|json|gfx|ogg|wav|yaml|yml)\b/gi;
const WIN_PATH_RE = /[A-Za-z]:[\\/][^'"\s]+?\.(?:txt|log|json|dds|dll|exe)\b/gi;
// meta.yml: 'Mod_4: [1.15] Community Mod Framework' or quoted
const META_MOD_RE = /^Mod_\d+:\s*"?([^"\r\n]+)"?\s*$/gm;

function listFiles(dir: string): string[] {
  try {
    return readdirSync(dir).map(f => join(dir, f)).filter(f => {
      try { return statSync(f).isFile(); } catch { return false; }
    });
  } catch { return []; }
}

function mtimeIso(file: string): string {
  try { return statSync(file).mtime.toISOString(); } catch { return ''; }
}

function folderOf(f: string): string {
  const parts = f.split(/[\\/]/);
  const i = parts.indexOf('crashes');
  return i >= 0 ? parts[i + 1] ?? '' : '';
}

/** Newest-first readable text sources + crash dump folder names. Never touches dump contents. */
export function findCrashSources(docsDir: string): { logs: string[]; dumps: string[] } {
  const files: string[] = [];
  const crashRoot = join(docsDir, 'crashes');
  const dumps = readdirSync(crashRoot, { withFileTypes: true })
    .filter(d => d.isDirectory() && /^victoria3_/i.test(d.name))
    .map(d => d.name)
    .sort()
    .reverse();
  for (const name of dumps) {
    const folder = join(crashRoot, name);
    for (const f of listFiles(folder)) if (TEXT_EXT.test(f)) files.push(f);
    for (const g of listFiles(join(folder, 'logs'))) if (TEXT_EXT.test(g)) files.push(g);
  }
  for (const f of listFiles(join(docsDir, 'logs'))) {
    if (TEXT_EXT.test(f) && statSync(f).size > 0) files.push(f);
  }
  const rank = (f: string) => {
    const b = f.split(/[\\/]/).pop()!.toLowerCase();
    if (b === 'meta.yml') return 0;        // enabled mod set at crash time
    if (b === 'game.log') return 1;        // "Script location: <path>:<line>" echoes
    if (b.includes('error')) return 2;     // pathless engine complaint lines
    if (b === 'exception.txt') return 3;   // stack: modules only, least actionable
    return 3;
  };
  const isText = (f: string) => { try { return statSync(f).size > 0; } catch { return false; } };
  // Snapshot files share one write-second; order by crash folder (newest), then by usefulness.
  const crashFiles = [...new Set(files.filter(f => f.split(/[\\/]/).includes('crashes')))]
    .filter(isText)
    .sort((a, b) => (folderOf(b) > folderOf(a) ? 1 : folderOf(b) < folderOf(a) ? -1 : rank(a) - rank(b) || mtimeIso(b).localeCompare(mtimeIso(a))));
  const plain = [...new Set(files.filter(f => !f.split(/[\\/]/).includes('crashes')))]
    .filter(isText)
    .sort((a, b) => mtimeIso(b).localeCompare(mtimeIso(a)));
  return { logs: [...crashFiles, ...plain], dumps };
}

export function parseCrashText(text: string): Pick<CrashInfo, 'errorLines' | 'suspectPaths' | 'modHints'> {
  const lines = text.split(/\r?\n/);
  const errorLines: string[] = [];
  const paths = new Set<string>();
  const hints = new Set<string>();
  for (const line of lines) {
    if (errorLines.length < MAX_ERROR_LINES && ERROR_RE.test(line)) errorLines.push(line.trim().slice(0, 300));
    for (const m of line.matchAll(REL_PATH_RE)) paths.add(m[0].toLowerCase().replace(/\\/g, '/'));
    for (const m of line.matchAll(WIN_PATH_RE)) paths.add(m[0].toLowerCase().replace(/\\/g, '/'));
    const folder = line.match(/^\s*"?(?<id>\d{7,}\s+\S[^"\r\n]*)"?/);
    if (folder?.groups?.id) hints.add(folder.groups.id.trim());
    for (const m of line.matchAll(META_MOD_RE)) hints.add(m[1]!.trim());
  }
  return {
    errorLines,
    suspectPaths: [...paths].slice(0, 80),
    modHints: [...hints].slice(0, 40),
  };
}

function readTail(file: string): string {
  try {
    const text = readFileSync(file, 'utf8');
    return text.length > MAX_FILE_BYTES ? text.slice(-MAX_FILE_BYTES) : text;
  } catch { return ''; }
}

/**
 * Parse the ≤2 most recent text sources and rank packMods by corroborated evidence:
 * 1) a suspect path exists inside the mod's folder (strongest available signal),
 * 2) the mod title / "<id> title" hint string appears in the crash text.
 * Rationale per mod is kept in hits[]. Empty suspects means no attribution was
 * possible from the available text — surface crashes[].errorLines instead.
 */
export async function huntCulprits(
  docsDir: string,
  packMods: { id: string; title: string; dirPath: string }[]
): Promise<{ crashes: CrashInfo[]; suspects: { id: string; title: string; hits: string[] }[] }> {
  const { logs, dumps } = findCrashSources(docsDir);
  // Prefer the newest crash folder's own snapshot (meta.yml lists the mod set at
  // crash time; exception.txt its stack) over the live rolling logs.
  const inCrash = (f: string) => f.split(/[\\/]/).includes('crashes');
  const newestCrash = dumps.length ? logs.filter(inCrash) : [];
  const ordered = [...newestCrash, ...logs.filter(f => !inCrash(f))];
  const crashes: CrashInfo[] = [];
  const allPaths = new Set<string>();
  const allHints: string[] = [];
  for (const file of ordered.slice(0, 2)) {
    const parsed = parseCrashText(readTail(file));
    crashes.push({ when: mtimeIso(file), file, ...parsed });
    for (const p of parsed.suspectPaths) allPaths.add(p);
    allHints.push(...parsed.modHints);
  }
  const suspects: { id: string; title: string; hits: string[] }[] = [];
  for (const mod of packMods) {
    const hits: string[] = [];
    const base = mod.dirPath.replace(/[\\/]+$/, '');
    for (const rel of allPaths) {
      if (!rel.includes(':') && existsSync(join(base, ...rel.split('/')))) {
        hits.push('ships ' + rel);
        if (hits.length >= 8) break;
      }
    }
    const title = mod.title.toLowerCase();
    for (const hint of allHints) {
      const h = hint.toLowerCase();
      if (h === mod.id || (title.length > 3 && h.includes(title)) || h.includes(mod.id + ' ')) {
        hits.push('named in crash text: ' + hint);
        break;
      }
    }
    if (hits.length) suspects.push({ id: mod.id, title: mod.title, hits });
  }
  suspects.sort((a, b) => b.hits.length - a.hits.length);
  return { crashes, suspects };
}
