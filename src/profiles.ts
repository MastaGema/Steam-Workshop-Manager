// Per-save profiles: list the player's real saves and attach a pack to each one,
// so "continue this save" implies "use these mods". Save listing is read-only.

import { existsSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { docsDir } from './games/paradox.ts';
import type { Game } from './games/paradox.ts';
import type { Store } from './db.ts';

// Verified 2026-12-26 on this machine: Documents/Paradox Interactive/<docsFolder>/save games/
// holds plain files — EU5 *.eu5, V3 *.v3, HOI4 *.hoi4, EU4 *.eu4 (EU4 root has none, kept as fallback).
// Stellaris: plain *.sav; ironman saves are folders of *.sav and stay out of the flat list.
export const SAVE_EXT: Record<string, string> = { eu5: '.eu5', v3: '.v3', hoi4: '.hoi4', eu4: '.eu4', stellaris: '.sav' };

export type SaveInfo = { name: string; file: string; mtime: number };

export function listSaves(store: Store, game: Game): SaveInfo[] {
  const docs = docsDir(store, game);
  if (!docs) return [];
  const ext = SAVE_EXT[game.key] ?? '';
  const saves: SaveInfo[] = [];
  for (const dir of [join(docs, 'save games'), docs]) { // classic folder, then docs root (legacy EU4)
    if (!existsSync(dir)) continue;
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { continue; }
    for (const f of names) {
      if (ext && !f.toLowerCase().endsWith(ext)) continue;
      const file = join(dir, f);
      try {
        const st = statSync(file);
        if (!st.isFile()) continue;
        saves.push({ name: f.slice(0, ext ? -ext.length : undefined), file, mtime: st.mtimeMs });
      } catch { /* raced delete */ }
    }
  }
  return saves.sort((a, b) => b.mtime - a.mtime).slice(0, 100);
}

const NOISE = new Set(['autosave', 'save', 'saves', 'game', 'games', 'latest', 'checkpoint', 'manual', 'quick', 'quicksave']);
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

function tokens(s: string): Set<string> {
  return new Set(s.replace(UUID, ' ').toLowerCase().split(/[^a-z0-9]+/)
    .filter(t => t.length > 2 && !NOISE.has(t) && !/^\d+$/.test(t))); // drops bare dates/counters
}

/** Heuristic pack-per-save: how much of a pack's name tokens appear in the save name. */
export function matchPackForSave(saveName: string, packs: { name: string }[]): { name: string; score: number } | null {
  const st = tokens(saveName);
  if (!st.size) return null;
  let best: { name: string; score: number } | null = null;
  for (const p of packs) {
    const pt = tokens(p.name);
    if (!pt.size) continue;
    let hit = 0;
    for (const t of pt) if (st.has(t)) hit++;
    const score = hit / pt.size;
    if (hit && (!best || score > best.score)) best = { name: p.name, score };
  }
  return best;
}

export type Assignment = { packId: number; note?: string; updated: number };

/** saveName(lowercased) → pack. JSON file, atomic tmp+rename write, corrupt file treated as empty. */
export class SaveAssignments {
  private path: string;
  private map: Record<string, Assignment>;

  constructor(path: string) {
    this.path = path;
    this.map = {};
    try {
      const raw = JSON.parse(readFileSync(path, 'utf8'));
      if (raw && typeof raw === 'object') {
        for (const [k, v] of Object.entries(raw)) {
          const a = v as Assignment;
          if (a && typeof a.packId === 'number') this.map[k.toLowerCase()] = { packId: a.packId, note: typeof a.note === 'string' ? a.note : undefined, updated: a.updated ?? 0 };
        }
      }
    } catch { /* missing or corrupt: read-through cache starts empty */ }
  }

  private save(): void {
    const tmp = this.path + '.tmp';
    writeFileSync(tmp, JSON.stringify(this.map, null, 2));
    try { unlinkSync(this.path); } catch { /* first write */ }
    renameSync(tmp, this.path); // Windows rename refuses an existing target
  }

  get(saveName: string): Assignment | null { return this.map[saveName.toLowerCase()] ?? null; }
  set(saveName: string, packId: number, note?: string): void {
    this.map[saveName.toLowerCase()] = { packId, note, updated: Date.now() };
    this.save();
  }
  delete(saveName: string): boolean {
    const key = saveName.toLowerCase();
    if (!(key in this.map)) return false;
    delete this.map[key];
    this.save();
    return true;
  }
  all(): Record<string, Assignment> { return { ...this.map }; }
}

export function profileSummary(
  store: Store, game: Game,
  packs: { id: number; name: string }[],
  assignments: SaveAssignments,
) {
  return listSaves(store, game).map(s => {
    const a = assignments.get(s.name);
    const assigned = a ? packs.find(p => p.id === a.packId) : undefined;
    const match = assigned ? null : matchPackForSave(s.name, packs);
    return { save: s.name, mtime: s.mtime, assignment: a ?? null, pack: assigned ? { name: assigned.name } : undefined, match: match ?? undefined };
  });
}
