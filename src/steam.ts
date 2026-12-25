import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { platform } from './platform.ts';
import type { Store } from './db.ts';

// Steam discovery without the registry: known roots + user-set override, then libraryfolders.vdf.

const p = platform();

function steamRootCandidates(): string[] {
  if (p === 'win') {
    const out: string[] = [];
    for (let c = 65; c <= 90; c++) { // A..Z — no hardcoded drive
      const d = String.fromCharCode(c) + ':\\';
      for (const sub of ['Program Files (x86)\\Steam', 'Steam', 'Games\\Steam']) {
        if (existsSync(d + sub + '\\steam.exe')) out.push(d + sub);
      }
    }
    return out;
  }
  if (p === 'mac') return [join(process.env['HOME'] ?? '', 'Library', 'Application Support', 'Steam')];
  const home = process.env['HOME'] ?? '';
  return [join(home, '.local', 'share', 'Steam'), join(home, '.steam', 'steam'), join(home, '.steam')];
}

export function steamRoots(store: Store): string[] {
  const override = store.setting('steam.root');
  const found = steamRootCandidates().filter(r => existsSync(join(r, 'steam.exe')) || existsSync(join(r, 'steam.sh')) || existsSync(join(r, 'steamapps')));
  const all = override ? [override, ...found] : found;
  return [...new Set(all)];
}

/** All library paths: every root plus entries in its config/libraryfolders.vdf. */
export function steamLibraries(store: Store): string[] {
  const libs = new Set<string>();
  const norm = (x: string) => x.replace(/\\/g, '/').replace(/\/+$/, '');
  for (const root of steamRoots(store)) {
    libs.add(norm(root));
    const vdf = join(root, 'config', 'libraryfolders.vdf');
    if (!existsSync(vdf)) continue;
    try {
      const text = readFileSync(vdf, 'utf8');
      for (const m of text.matchAll(/"path"\s+"((?:[^"\\]|\\.)*)"/g)) {
        libs.add(norm(m[1]!.replace(/\\\\/g, '/')));
      }
    } catch { /* malformed vdf: root only */ }
  }
  return [...libs];
}

/** Game install dirs across all libraries (via appmanifest acf). */
export function appInstallDirs(store: Store, appid: number): string[] {
  const out: string[] = [];
  for (const lib of steamLibraries(store)) {
    const acf = join(lib, 'steamapps', `appmanifest_${appid}.acf`);
    if (!existsSync(acf)) continue;
    try {
      const dir = readFileSync(acf, 'utf8').match(/"installdir"\s+"([^"]+)"/)?.[1];
      if (dir) {
        const full = join(lib, 'steamapps', 'common', dir);
        if (existsSync(full)) out.push(full);
      }
    } catch { /* skip unreadable manifest */ }
  }
  return out;
}

/** Mods already downloaded by Steam: publishedfileid -> content folder. */
export function localWorkshopContent(store: Store, appid: number): Map<string, string> {
  const map = new Map<string, string>();
  for (const lib of steamLibraries(store)) {
    const dir = join(lib, 'steamapps', 'workshop', 'content', String(appid));
    if (!existsSync(dir)) continue;
    try {
      for (const id of readdirSync(dir)) map.set(id, join(dir, id));
    } catch { /* unreadable library */ }
  }
  return map;
}

export function protonPrefix(store: Store, appid: number): string | null {
  if (p === 'win') return null;
  for (const lib of steamLibraries(store)) {
    const pfx = join(lib, 'steamapps', 'compatdata', String(appid), 'pfx');
    if (existsSync(pfx)) return pfx;
  }
  return null;
}
