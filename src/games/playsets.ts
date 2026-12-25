// EU5-style playsets.json integration (verified against a real EU5 install):
//   { file_version, playsets: [{ name, isActive?, isAutomaticallySorted,
//     orderedListMods: [{ path, isEnabled }], DLC }] }
// The game loads the playset whose entry carries isActive: true. Paths are
// absolute, forward-slashed, with a trailing slash. We template-clone the file:
// everything else (DLC, sort flags, other playsets) is preserved untouched.

import { existsSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { docsDir, gameRunning } from './paradox.ts';
import type { Game } from './paradox.ts';
import type { Store } from '../db.ts';

type ListMod = { path: string; isEnabled: boolean };
type Playset = { name: string; isActive?: boolean; isAutomaticallySorted?: boolean; orderedListMods: ListMod[]; DLC?: unknown };

export function playsetsPath(store: Store, game: Game): string | null {
  const docs = game.playsetsFile ? docsDir(store, game) : null;
  if (!docs) return null;
  const file = join(docs, game.playsetsFile!);
  return existsSync(file) ? file : null;
}

export function readPlaysets(store: Store, game: Game): { file: string; data: { file_version?: string; playsets: Playset[] } } | null {
  const file = playsetsPath(store, game);
  if (!file) return null;
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(data?.playsets) ? { file, data } : null;
  } catch { return null; }
}

export function playsetStatus(store: Store, game: Game) {
  const r = readPlaysets(store, game);
  if (!r) return { db: null, activePlayset: null, enabledMods: 0 };
  const ps = r.data.playsets.find(p => p.isActive) ?? r.data.playsets[0];
  return {
    db: r.file,
    activePlayset: ps?.name ?? null,
    enabledMods: ps?.orderedListMods.filter(m => m.isEnabled).length ?? 0
  };
}

export type PlaysetEntry = { workshopId: string; dirPath: string };

/**
 * Enable/disable the given deployed mod dirs in the active playset.
 * Match by workshop id prefix in the entry path ("<id> Title/") so the
 * launcher-downloaded copies are flipped instead of duplicating rows.
 */
export async function syncPlayset(
  store: Store, game: Game, entries: PlaysetEntry[], enabled: boolean
): Promise<{ playset: string; added: number; toggled: number }> {
  if (entries.length === 0) throw new Error('Nothing to sync');
  if (await gameRunning(game)) throw new Error(`${game.name} is running — close it before touching playsets.json`);
  const r = readPlaysets(store, game);
  if (!r) throw new Error(`${game.name} playsets.json not found — launch the game or launcher once first`);
  const ps = r.data.playsets.find(p => p.isActive) ?? r.data.playsets[0];
  if (!ps) throw new Error('No playset in playsets.json');
  if (!Array.isArray(ps.orderedListMods)) ps.orderedListMods = [];

  let added = 0, toggled = 0;
  for (const e of entries) {
    const want = e.dirPath.replace(/\\/g, '/').replace(/\/+$/, '') + '/';
    let row = ps.orderedListMods.find(m => m.path.replace(/\\/g, '/').replace(/\/+$/, '') === want.replace(/\/+$/, ''))
      ?? ps.orderedListMods.find(m => m.path.includes('/' + e.workshopId + ' '));
    if (!row) {
      ps.orderedListMods.push({ path: want, isEnabled: enabled });
      added++; toggled++;
    } else if (row.isEnabled !== enabled) {
      row.isEnabled = enabled;
      toggled++;
    }
  }
  if (toggled) {
    copyFileSync(r.file, join(r.file, '..', game.playsetsFile!.replace(/\.json$/, '') + '.swm-prev.json'));
    writeFileSync(r.file, JSON.stringify(r.data, null, '\t'));
  }
  return { playset: ps.name, added, toggled };
}
