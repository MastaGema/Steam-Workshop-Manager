import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { paths, platform } from '../platform.ts';
import type { Store } from '../db.ts';

const p = platform();
const TAR = p === 'win' ? 'C:\\Windows\\System32\\tar.exe' : 'tar';

/**
 * Install normalization (harvest E4): a staged workshop folder may wrap the real mod root.
 * Ladder: folder that itself looks like a mod root wins; else a descriptor .mod file tells us;
 * else descend through single-wrapper directories.
 */
export function findModRoot(dir: string, depth = 0): string | null {
  if (depth > 4) return null;
  if (looksLikeModRoot(dir)) return dir;
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return null; }

  const descriptor = entries.find(e => e.isFile() && e.name.toLowerCase().endsWith('.mod'));
  if (descriptor) return dir; // the .mod itself is the loadable unit; its dir is the root

  const dirs = entries.filter(e => e.isDirectory());
  if (dirs.length === 1) return findModRoot(join(dir, dirs[0]!.name), depth + 1);
  if (dirs.length > 1) {
    for (const d of dirs) { const r = findModRoot(join(dir, d.name), depth + 1); if (r) return r; }
  }
  return null;

  function looksLikeModRoot(d: string): boolean {
    try {
      const names = readdirSync(d).map(x => x.toLowerCase());
      return names.includes('common') || names.includes('descriptor.mod') ||
        names.includes('events') || names.includes('localization') ||
        names.includes('gui') || names.includes('gfx') || names.includes('.metadata');
    } catch { return false; }
  }
}

export function dirSize(dir: string): number {
  let total = 0;
  try {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, e.name);
      if (e.isDirectory()) total += dirSize(full);
      else try { total += statSync(full).size; } catch { /* skip */ }
    }
  } catch { /* unreadable */ }
  return total;
}

/** Promote a staged (or already-downloaded) folder into the cache, recorded per version. */
export function installMod(store: Store, modId: string, appid: number, version: number, srcDir: string, source: string): string {
  const dest = join(paths.cache(), 'mods', String(appid), modId, String(version || 0));
  const existing = store.modFile(modId);
  if (existing && existing.version === (version || 0) && existsSync(existing.path)) return existing.path;
  if (existsSync(dest)) rmSync(dest, { recursive: true, force: true });
  const root = findModRoot(srcDir) ?? srcDir;
  cpSync(root, dest, { recursive: true });
  store.setModFile(modId, appid, version || 0, dest, source, dirSize(dest));
  return dest;
}

export async function extractArchive(archive: string, destDir: string): Promise<void> {
  rmSync(destDir, { recursive: true, force: true });
  mkdirSync(destDir, { recursive: true });
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(TAR, ['-xf', archive, '-C', destDir], { windowsHide: true });
  if (r.status !== 0) throw new Error(`Extraction failed: ${r.stderr?.toString().slice(0, 300) || archive}`);
}
