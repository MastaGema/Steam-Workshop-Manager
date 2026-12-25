import { existsSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { platform, runningProcesses } from '../platform.ts';
import { protonPrefix } from '../steam.ts';
import type { Store } from '../db.ts';

// Victoria 3. Verified against a real install: the game loads mods purely from
// content_load.json paths in its documents folder — any folder, in listed order.
export const V3_APPID = 529340;
const GAME_PROCS = ['v3.exe', 'victoria3.exe'];

const p = platform();

export function docsDir(store: Store): string | null {
  const override = store.setting('v3.docs');
  if (override && existsSync(override)) return override;
  const sub = join('Paradox Interactive', 'Victoria 3');
  const candidates: string[] = [];
  if (p === 'win') {
    const profile = process.env['USERPROFILE'] ?? homedir();
    candidates.push(join(process.env['OneDrive'] ?? join(profile, 'OneDrive'), 'Documents', sub));
    candidates.push(join(profile, 'Documents', sub));
  } else {
    const home = process.env['HOME'] ?? homedir();
    candidates.push(join(home, 'Documents', sub));
    const pfx = protonPrefix(store, V3_APPID);
    if (pfx) {
      const rel = join('drive_c', 'users', 'steamuser', 'Documents', sub);
      candidates.push(join(pfx, rel));
      candidates.push(join(pfx, 'drive_c', 'users', 'runner', 'Documents', sub));
    }
  }
  return candidates.find(c => existsSync(join(c, 'content_load.json')) || existsSync(join(c, 'dlc_signature'))) ?? null;
}

export async function gameRunning(): Promise<boolean> {
  const procs = await runningProcesses();
  return procs.some(name => GAME_PROCS.includes(name));
}

export type ContentLoad = { enabledMods: { path: string }[]; disabledDLC?: unknown; enabledUGC?: unknown };

/** Template-clone (harvest): keep every other key of the current file, swap only enabledMods. */
export function applyModList(store: Store, orderedPaths: string[]): { wrote: string; count: number; backedUp: boolean } {
  const docs = docsDir(store);
  if (!docs) throw new Error('Victoria 3 documents folder not found — set v3.docs in settings');
  const target = join(docs, 'content_load.json');
  let current: Record<string, unknown> = { enabledMods: [], disabledDLC: [], enabledUGC: [] };
  if (existsSync(target)) {
    try { current = JSON.parse(readFileSync(target, 'utf8')); } catch { /* corrupt: rebuild, but back it up first */ }
    copyFileSync(target, join(docs, 'content_load.swm-prev.json'));
  }
  current.enabledMods = orderedPaths.map(path => ({ path }));
  writeFileSync(target, JSON.stringify(current, null, 2));
  return { wrote: target, count: orderedPaths.length, backedUp: existsSync(join(docs, 'content_load.swm-prev.json')) };
}

export function currentContentLoad(store: Store): ContentLoad | null {
  const docs = docsDir(store);
  if (!docs) return null;
  const target = join(docs, 'content_load.json');
  if (!existsSync(target)) return null;
  try { return JSON.parse(readFileSync(target, 'utf8')) as ContentLoad; } catch { return null; }
}

export function v3Status(store: Store) {
  const docs = docsDir(store);
  const cl = currentContentLoad(store);
  return {
    appid: V3_APPID,
    docs,
    game_data: docs ? existsSync(join(docs, 'game_data.json')) : false,
    enabled_now: cl?.enabledMods?.length ?? 0
  };
}
