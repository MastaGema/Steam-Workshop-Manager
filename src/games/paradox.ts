// Per-game integration layer. A Game declares where its documents folder lives,
// which executables mean "the game is running", and whether it reads a mod-list
// file directly (Victoria 3: content_load.json) or only via the Paradox launcher.

import { existsSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { platform, runningProcesses } from '../platform.ts';
import { protonPrefix } from '../steam.ts';
import type { Store } from '../db.ts';

export type Game = {
  key: string;
  appid: number;
  name: string;
  docsFolder: string;      // subfolder of Documents/Paradox Interactive
  procs: string[];         // lowercased exe names while the game runs
  listFile?: string;       // mod-list file in docs, when the game reads one
  playsetsFile?: string;   // playset json (EU5): orderedListMods per playset
  dlcLoadFile?: string;    // classic scheme (HOI4/EU4): dlc_load.json + mod/*.mod descriptors
};

const p = platform();

export const GAMES: Game[] = [
  { key: 'v3', appid: 529340, name: 'Victoria 3', docsFolder: 'Victoria 3', procs: ['v3.exe', 'victoria3.exe'], listFile: 'content_load.json' },
  { key: 'eu5', appid: 3450310, name: 'Europa Universalis V', docsFolder: 'Europa Universalis V', procs: ['eu5.exe'], playsetsFile: 'playsets.json' },
  { key: 'hoi4', appid: 394360, name: 'Hearts of Iron IV', docsFolder: 'Hearts of Iron IV', procs: ['hoi4.exe', 'hoi4_x64.exe'], dlcLoadFile: 'dlc_load.json' },
  { key: 'eu4', appid: 236850, name: 'Europa Universalis IV', docsFolder: 'Europa Universalis IV', procs: ['eu4.exe', 'eu4_x64.exe'], dlcLoadFile: 'dlc_load.json' },
  { key: 'stellaris', appid: 281990, name: 'Stellaris', docsFolder: 'Stellaris', procs: ['stellaris.exe', 'stellaris_x64.exe'], dlcLoadFile: 'dlc_load.json' },
];

export function gameForAppid(appid: number): Game | null {
  return GAMES.find(g => g.appid === appid) ?? null;
}

export function docsDir(store: Store, game: Game): string | null {
  const override = store.setting(`${game.key}.docs`);
  if (override && existsSync(override)) return override;
  const sub = join('Paradox Interactive', game.docsFolder);
  const candidates: string[] = [];
  if (p === 'win') {
    const profile = process.env['USERPROFILE'] ?? homedir();
    candidates.push(join(process.env['OneDrive'] ?? join(profile, 'OneDrive'), 'Documents', sub));
    candidates.push(join(profile, 'Documents', sub));
  } else {
    const home = process.env['HOME'] ?? homedir();
    candidates.push(join(home, 'Documents', sub));
    const pfx = protonPrefix(store, game.appid);
    if (pfx) {
      const rel = join('drive_c', 'users', 'steamuser', 'Documents', sub);
      candidates.push(join(pfx, rel));
      candidates.push(join(pfx, 'drive_c', 'users', 'runner', 'Documents', sub));
    }
  }
  const markers = [game.listFile, game.playsetsFile, 'dlc_signature', 'launcher-v2.sqlite'].filter(Boolean) as string[];
  return candidates.find(c => existsSync(c) && markers.some(m => existsSync(join(c, m)))) ?? null;
}

export async function gameRunning(game: Game): Promise<boolean> {
  const procs = await runningProcesses();
  return procs.some(name => game.procs.includes(name));
}

export type ContentLoad = { enabledMods: { path: string }[]; disabledDLC?: unknown; enabledUGC?: unknown };

/** Template-clone (harvest): keep every other key of the current file, swap only enabledMods. */
export function applyModList(store: Store, game: Game, orderedPaths: string[]): { wrote: string; count: number; backedUp: boolean } {
  const docs = docsDir(store, game);
  if (!docs) throw new Error(`${game.name} documents folder not found — set ${game.key}.docs in settings`);
  if (!game.listFile) throw new Error(`${game.name} does not use a mod-list file`);
  const target = join(docs, game.listFile);
  let current: Record<string, unknown> = { enabledMods: [], disabledDLC: [], enabledUGC: [] };
  if (existsSync(target)) {
    try { current = JSON.parse(readFileSync(target, 'utf8')); } catch { /* corrupt: rebuild, but back it up first */ }
    copyFileSync(target, join(docs, game.listFile.replace(/\.json$/, '') + '.swm-prev.json'));
  }
  current.enabledMods = orderedPaths.map(path => ({ path }));
  writeFileSync(target, JSON.stringify(current, null, 2));
  return { wrote: target, count: orderedPaths.length, backedUp: existsSync(join(docs, game.listFile.replace(/\.json$/, '') + '.swm-prev.json')) };
}

export function currentContentLoad(store: Store, game: Game): ContentLoad | null {
  const docs = docsDir(store, game);
  if (!docs || !game.listFile) return null;
  const target = join(docs, game.listFile);
  if (!existsSync(target)) return null;
  try { return JSON.parse(readFileSync(target, 'utf8')) as ContentLoad; } catch { return null; }
}

export function gameStatus(store: Store, game: Game) {
  const docs = docsDir(store, game);
  const cl = currentContentLoad(store, game);
  return {
    appid: game.appid,
    name: game.name,
    docs,
    game_data: docs ? existsSync(join(docs, 'game_data.json')) : false,
    enabled_now: cl?.enabledMods?.length ?? 0
  };
}
