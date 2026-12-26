// Pack-as-a-Workshop-mod: build a real mod folder that carries the whole pack.
// Upload it to the Workshop; anyone with SWM (including you on another PC) pastes
// its link and the full pack rebuilds — mods, load order, pins, notes.
// The mod itself is harmless glue: games just see an empty mod.

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pack, PackMod } from './db.ts';
import type { ModNote } from './notes.ts';
import type { SwmPack } from './swmpack.ts';
import { gameForAppid } from './games/paradox.ts';
import { slugify } from './platform.ts';

export const MANIFEST_FILE = 'swmpack.json';

export type PackModManifest = {
  format: 'swm-pack-mod';
  version: 1;
  name: string;
  game: { appid: number; name: string };
  created: string;
  mods: { id: string; title: string; version: number | null; order: number; note?: string; required?: boolean }[];
  local_only: { id: string; title: string }[];
  notes: Omit<ModNote, 'nid'>[];
};

export function buildPackMod(
  pack: Pack, packMods: PackMod[], notes: ModNote[], destRoot: string
): { dir: string; descriptor: string | null; links: string[] } {
  const game = gameForAppid(pack.appid);
  const dirBase = 'swm-pack-' + slugify(pack.name) + '-' + pack.id; // id suffix: two packs may share a name
  const dir = join(destRoot, dirBase);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });

  const mods = packMods.filter(pm => pm.source === 'workshop').map((pm, i) => ({
    id: pm.mod_id,
    title: pm.title,
    version: pm.pinned_version ?? pm.time_updated ?? null,
    order: i + 1,
    ...(pm.note ? { note: pm.note } : {}),
    ...(pm.required ? { required: true } : {})
  }));
  const local_only = packMods.filter(pm => pm.source !== 'workshop').map(pm => ({ id: pm.mod_id, title: pm.title }));
  const manifest: PackModManifest = {
    format: 'swm-pack-mod', version: 1,
    name: pack.name,
    game: { appid: pack.appid, name: game?.name ?? 'Workshop game ' + pack.appid },
    created: new Date().toISOString(),
    mods, local_only,
    notes: notes.filter(n => packMods.some(pm => pm.mod_id === n.modId)).map(({ nid, ...n }) => n)
  };
  writeFileSync(join(dir, MANIFEST_FILE), JSON.stringify(manifest, null, 2));

  // Classic games (and V3) publish a .mod descriptor next to the content; EU5 uses
  // metadata.json instead, so there we leave only the manifest + README.
  let descriptor: string | null = null;
  if (game && game.key !== 'eu5') {
    descriptor = join(dir, dirBase + '.mod');
    const lines = [
      `name="${pack.name} (SWM modpack)"`,
      `path="mod/${dirBase}"`
    ];
    writeFileSync(descriptor, lines.join('\n') + '\n');
  }

  const links = mods.map(m => `https://steamcommunity.com/sharedfiles/filedetails/?id=${m.id}`);
  writeFileSync(join(dir, 'README.txt'), [
    `This mod is a Steam Workshop Manager modpack: "${pack.name}" (${manifest.game.name}).`,
    '',
    'To publish it on the Workshop:',
    `  1. Copy this whole folder into your game's mod folder (Documents/Paradox Interactive/<game>/mod/).`,
    '  2. In the Paradox Launcher / publisher tool, upload this mod. Add a thumbnail image if the tool asks.',
    `  3. If the upload tool lets you set dependencies / required items, use the Workshop links below.`,
    '     Steam will then ask subscribers to download those mods too. This is optional — SWM rebuilds',
    '     the full list from swmpack.json inside this folder anyway.',
    '',
    'Mods in this pack:',
    ...links.map((l, i) => `  ${i + 1}. ${mods[i]?.title ?? ''}\n     ${l}`),
    local_only.length ? '' : null,
    local_only.length ? 'NOT included (local-only mods are never shared): ' + local_only.map(m => m.title || m.id).join(', ') : null,
    '',
    'To use a pack like this: open SWM, paste the Workshop link of this mod into the paste bar,',
    'and press "as pack" on its library row. The order, pins and notes come back with it.'
  ].filter(x => x !== null).join('\n'));

  return { dir, descriptor, links };
}

/** Find the manifest in a downloaded mod dir (root, or one level of nesting). */
export function findPackManifest(modDir: string): PackModManifest | null {
  const candidates = [join(modDir, MANIFEST_FILE)];
  try {
    for (const d of readdirSync(modDir, { withFileTypes: true })) {
      if (d.isDirectory()) candidates.push(join(modDir, d.name, MANIFEST_FILE));
    }
  } catch { return null; }
  for (const c of candidates) {
    if (!existsSync(c)) continue;
    try {
      const j = JSON.parse(readFileSync(c, 'utf8'));
      if (j?.format === 'swm-pack-mod' && j?.version === 1 && Array.isArray(j?.mods)) return j as PackModManifest;
    } catch { /* not ours */ }
  }
  return null;
}

/** Feed the existing .swmpack importer: same mods/order/pins/notes shape. */
export function manifestToSwmPack(m: PackModManifest): SwmPack {
  return {
    format: 'swmpack', version: 1, name: m.name, game: { appid: m.game.appid },
    created: m.created, mods: m.mods, local_only: m.local_only
  };
}
