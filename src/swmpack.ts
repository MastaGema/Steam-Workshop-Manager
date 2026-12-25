import type { Pack, PackMod } from './db.ts';

// .swmpack v1 — locked format: workshop IDs, pinned versions, order, notes. Never files.
// Local-only mods are flagged, never silently dropped.

export type SwmPack = {
  format: 'swmpack';
  version: 1;
  name: string;
  game: { appid: number };
  created: string;
  notes?: string;
  mods: { id: string; title: string; version: number | null; order: number; note?: string; required?: boolean }[];
  local_only: { id: string; title: string }[];
};

export function buildSwmPack(pack: Pack, packMods: PackMod[]): SwmPack {
  const mods = packMods.filter(pm => pm.source === 'workshop').map((pm, i) => ({
    id: pm.mod_id,
    title: pm.title,
    version: pm.pinned_version ?? pm.time_updated ?? null,
    order: i + 1,
    ...(pm.note ? { note: pm.note } : {}),
    ...(pm.required ? { required: true } : {})
  }));
  const local_only = packMods.filter(pm => pm.source !== 'workshop')
    .map(pm => ({ id: pm.mod_id, title: pm.title }));
  return {
    format: 'swmpack', version: 1, name: pack.name, game: { appid: pack.appid },
    created: new Date().toISOString(), ...(pack.notes ? { notes: pack.notes } : {}),
    mods, local_only
  };
}

export function parseSwmPack(text: string): SwmPack {
  const j = JSON.parse(text);
  if (j?.format !== 'swmpack' || j?.version !== 1 || !Array.isArray(j?.mods)) {
    throw new Error('Not a .swmpack v1 file');
  }
  if (typeof j.name !== 'string' || typeof j.game?.appid !== 'number') throw new Error('Missing pack name or game appid');
  return j as SwmPack;
}

export function swmPackFilename(name: string): string {
  return name.replace(/[^\w.\-]+/g, '_').slice(0, 80) + '.swmpack';
}

/** swm:// links: swm://add-mod/<id> and swm://import-pack/<base64url(json)> */
export function parseSwmUrl(url: string): { kind: 'add-mod'; id: string } | { kind: 'import-pack'; pack: SwmPack } | null {
  // Browsers may append a trailing slash to protocol-handler URLs.
  const m = url.trim().replace(/\/+$/, '').match(/^swm:\/\/(add-mod|import-pack)\/(.+)$/i);
  if (!m) return null;
  const rest = m[2]!;
  if (m[1]!.toLowerCase() === 'add-mod') {
    return /^\d{6,}$/.test(rest) ? { kind: 'add-mod', id: rest } : null;
  }
  try {
    const json = Buffer.from(rest, 'base64url').toString('utf8');
    return { kind: 'import-pack', pack: parseSwmPack(json) };
  } catch { return null; }
}

export function packToSwmUrl(pack: SwmPack): string {
  return 'swm://import-pack/' + Buffer.from(JSON.stringify(pack), 'utf8').toString('base64url');
}
