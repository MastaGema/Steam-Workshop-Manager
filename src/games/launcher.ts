// Paradox launcher v2 integration: the launcher keeps its real mod registry in
// launcher-v2.sqlite inside the game's documents folder (playsets drive enabled
// state; content_load.json is derived on start). Only safe to write while both
// the launcher and the game are closed.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { platform, runningProcesses } from '../platform.ts';
import { docsDir, gameRunning } from './paradox.ts';
import type { Game } from './paradox.ts';
import type { Store } from '../db.ts';

const LAUNCHER_PROCS = ['paradox launcher.exe', 'paradoxlauncher.exe'];

export async function launcherRunning(): Promise<boolean> {
  if (platform() !== 'win') return false; // proton process detection: later
  const procs = await runningProcesses();
  return procs.some(n => LAUNCHER_PROCS.includes(n));
}

export function launcherDbPath(store: Store, game: Game): string | null {
  const docs = docsDir(store, game);
  if (!docs) return null;
  const db = join(docs, 'launcher-v2.sqlite');
  return existsSync(db) ? db : null;
}

export function launcherStatus(store: Store, game: Game) {
  const dbPath = launcherDbPath(store, game);
  if (!dbPath) return { db: null, activePlayset: null, enabledMods: 0 };
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const ps = db.prepare('SELECT id, name FROM playsets WHERE isActive = 1 AND isRemoved = 0 LIMIT 1')
      .get() as { id: string; name: string } | undefined;
    const enabledMods = ps
      ? (db.prepare('SELECT COUNT(*) AS n FROM playsets_mods WHERE playsetId = ? AND enabled = 1').get(ps.id) as { n: number }).n
      : 0;
    return { db: dbPath, activePlayset: ps?.name ?? null, enabledMods };
  } finally { db.close(); }
}

export type LauncherEntry = { workshopId: string; title: string; dirPath: string; version?: number };

export async function syncActivePlayset(
  store: Store, game: Game, entries: LauncherEntry[], enabled: boolean
): Promise<{ playset: string; added: number; toggled: number }> {
  if (entries.length === 0) throw new Error('Nothing to sync');
  if (await gameRunning(game)) throw new Error(`${game.name} is running — close it before touching the launcher playset`);
  if (await launcherRunning()) throw new Error('Paradox launcher is running — close it before touching its database');
  const dbPath = launcherDbPath(store, game);
  if (!dbPath) throw new Error('launcher-v2.sqlite not found — open the Paradox launcher once');

  const db = new DatabaseSync(dbPath);
  try {
    const ps = db.prepare('SELECT id, name FROM playsets WHERE isActive = 1 AND isRemoved = 0 LIMIT 1')
      .get() as { id: string; name: string } | undefined;
    if (!ps) throw new Error('No active playset in the launcher database');

    let added = 0, toggled = 0;
    for (const e of entries) {
      const folderName = e.workshopId + ' ' + e.title;
      let row = (db.prepare('SELECT id FROM mods WHERE steamId = ? OR dirPath = ?').get(e.workshopId, e.dirPath)
        ?? db.prepare('SELECT id FROM mods WHERE name = ?').get(folderName)) as { id: string } | undefined;
      if (!row) {
        const id = randomUUID();
        db.prepare(`
          INSERT INTO mods (id, steamId, name, displayName, dirPath, status, source, createdDate, tags, timeUpdated)
          VALUES (?, ?, ?, ?, ?, ?, 'local', ?, '[]', ?)
        `).run(id, e.workshopId, folderName, e.title, e.dirPath,
          enabled ? 'ready_to_play' : 'unsubscribed', Math.floor(Date.now() / 1000), e.version ?? null);
        row = { id };
        added++;
      } else if (enabled) {
        db.prepare("UPDATE mods SET status = 'ready_to_play' WHERE id = ?").run(row.id);
      }
      const link = db.prepare('SELECT enabled FROM playsets_mods WHERE playsetId = ? AND modId = ?')
        .get(ps.id, row.id) as { enabled: number } | undefined;
      if (!link) {
        const pos = (db.prepare('SELECT COALESCE(MAX(position), 0) AS m FROM playsets_mods WHERE playsetId = ?')
          .get(ps.id) as { m: number }).m + 1;
        db.prepare('INSERT INTO playsets_mods (playsetId, modId, enabled, position) VALUES (?, ?, ?, ?)')
          .run(ps.id, row.id, enabled ? 1 : 0, pos);
        toggled++;
      } else if (!!link.enabled !== enabled) {
        db.prepare('UPDATE playsets_mods SET enabled = ? WHERE playsetId = ? AND modId = ?')
          .run(enabled ? 1 : 0, ps.id, row.id);
        toggled++;
      }
    }
    return { playset: ps.name, added, toggled };
  } finally { db.close(); }
}
