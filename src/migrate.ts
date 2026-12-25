// Migration from the predecessor Tampermonkey userscript "Steam Workshop to Skymods" (v6.4).
// Understands GM storage exports (.stored.json) produced by Tampermonkey / Violentmonkey.
//
// v6.4 storage keys (skymods-merged.user.js):
//   modpacks      L36/193-213  {games:{app_<appid>|name_<n>|unknown:{name,active,packs:{<pack>:[{id,name}]}}}}
//   collection    L201         legacy flat id array (pre-modpacks format)
//   gameNames     L37/178-181  {<appid>: <game name>}
//   steamTs       L370/494-499 {<id>: unix-seconds of Steam time_updated}
//   dl_<id>       L374/1027    {at: local ms of download click, updated: Steam time_updated then}
//   file_<id>     L958/1013    modsbase file stem (string), recorded when the file page was opened
//   skyres_*, skyack_* L560-586 transient cross-tab IPC values — ignored here
//
// ROUTES — suggested wiring for POST /api/migrate (api.ts is NOT edited by this file):
//
//   import { identifyExport, planMigration, runMigration } from './migrate.ts';
//
//   // Preview (no writes, one network call set only inside runMigration — plan is pure):
//   if (path === '/api/migrate/plan' && req.method === 'POST') {
//     // body may be: { export: <parsed .stored.json> } | raw text in body.text | the JSON object itself
//     const input = body.export ?? body.text ?? body;
//     try {
//       const flat = identifyExport(input);
//       return json(res, 200, planMigration(flat, Number(body.default_appid) || 529340));
//     } catch (e) { return json(res, 400, { error: String(e) }); }
//   }
//   if (path === '/api/migrate' && req.method === 'POST') {
//     const input = body.export ?? body.text ?? body;
//     try {
//       const plan = planMigration(identifyExport(input), Number(body.default_appid) || 529340);
//       const summary = await runMigration(core.store, plan, { offline: !!body.offline });
//       return json(res, 200, summary);
//     } catch (e) { return json(res, 400, { error: String(e) }); }
//   }
//   // Multipart: readBody currently only handles JSON; for a file upload collect the raw
//   // buffer for field "file" and pass its UTF-8 text to identifyExport the same way.
//
// Core note: packs created here get unique instance slugs itself (via slugify); if Core later
// grows a `packNameExists`/slug helper, runMigration can reuse it instead of its local uniqueness loop.

import type { Store } from './db.ts';
import { fetchModDetails, type WorkshopMod } from './workshop.ts';
import { slugify } from './platform.ts';

export type MigrationModRecord = {
  id: string;
  appid?: number;
  title?: string;        // name captured in the userscript pack entry ("Title [Game]")
  timeUpdated?: number;  // unix seconds (steamTs, or dl.updated fallback)
  downloadedAt?: number; // local ms of the download click (dl_<id>.at)
  fileName?: string;     // modsbase file stem (file_<id>)
};

export type MigrationList = { name: string; appid: number; ids: string[] };

export type MigrationPlan = {
  mods: MigrationModRecord[];
  lists: MigrationList[];
  warnings: string[];
};

export type MigrationSummary = {
  addedMods: number;
  addedPacks: number;
  skipped: number;
  warnings: string[];
};

// ---------------------------------------------------------------- identifyExport

const KNOWN_KEY_RE = /^(modpacks|collection|gameNames|steamTs)$/;
const TRANSIENT_RE = /^sky(res|ack)_/;
const PER_MOD_RE = /^(dl|file)_(\d{6,})$/;

function looksLikeValueMap(m: Record<string, unknown>): boolean {
  for (const k of Object.keys(m)) {
    if (KNOWN_KEY_RE.test(k) || PER_MOD_RE.test(k) || TRANSIENT_RE.test(k)) return true;
  }
  return false;
}

function parseJsonish(v: unknown): unknown {
  if (typeof v !== 'string') return v;
  const s = v.trim();
  if (!s || !/^[{["\d]/.test(s)) return v;
  try { return JSON.parse(s); } catch { return v; }
}

function flattenValues(obj: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    out[k] = typeof v === 'string' ? v : JSON.stringify(v);
  }
  return out;
}

function idsFromLooseList(list: unknown[], warnings: string[]): string[] | null {
  const ids: string[] = [];
  for (const item of list) {
    if (typeof item === 'number') { ids.push(String(item)); continue; }
    if (typeof item === 'string') {
      const bare = item.trim().match(/^(\d{6,})$/);
      if (bare) { ids.push(bare[1]!); continue; }
      const url = item.match(/[?&]id=(\d{6,})|sharedfiles\/filedetails\/\?id=(\d{6,})|\/(\d{6,})(?:\/|$)/);
      const fromUrl = url && (url[1] ?? url[2] ?? url[3]);
      if (fromUrl) { ids.push(fromUrl); continue; }
      warnings.push(`Ignored non-id entry in collection list: ${item.slice(0, 60)}`);
      continue;
    }
    if (item && typeof item === 'object' && 'id' in item) { ids.push(String((item as { id: unknown }).id)); continue; }
    return null; // not an id list at all
  }
  return ids.length ? ids : null;
}

/**
 * Accepts a Tampermonkey/Violentmonkey export (text or parsed JSON) of any of the known
 * shapes and returns the flat GM key -> string-value store.
 * Throws on unrecognized input.
 */
export function identifyExport(input: string | unknown): Record<string, string> {
  const warnings: string[] = [];
  let top: unknown = parseJsonish(input);

  if (typeof top === 'string') {
    // Possibly a plain-text id dump (one id or workshop URL per line) — collection-page style.
    const lines = top.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const ids = idsFromLooseList(lines, warnings);
    if (ids) return { collection: JSON.stringify(ids) };
    throw new Error('Unrecognized export: text is neither JSON nor an id list');
  }

  if (Array.isArray(top)) {
    const ids = idsFromLooseList(top, warnings);
    if (ids) return { collection: JSON.stringify(ids) };
    throw new Error('Unrecognized export: array is not a list of workshop ids');
  }

  if (!top || typeof top !== 'object') {
    throw new Error('Unrecognized export: expected a JSON object, got ' + typeof top);
  }
  const obj = top as Record<string, unknown>;

  // (a) per-script export {"data":{...}} and (c) {"user":{...},"data":{...}}
  const data = obj['data'];
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    return flattenValues(data as Record<string, unknown>);
  }

  // (b) whole-profile export {"scripts":[...], "values":{ "<uuid|name>": {...} }}
  const values = obj['values'];
  if (values && typeof values === 'object' && !Array.isArray(values)) {
    const merged: Record<string, string> = {};
    let matched = 0;
    for (const [entryKey, entry] of Object.entries(values as Record<string, unknown>)) {
      const decoded = parseJsonish(entry);
      if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) continue;
      const rec = decoded as Record<string, unknown>;
      const innerRaw = rec['data'] && typeof rec['data'] === 'object' && !Array.isArray(rec['data'])
        ? (rec['data'] as Record<string, unknown>)
        : rec;
      const nameMatched = /skymods|workshop|victoria/i.test(entryKey)
        || (Array.isArray(obj['scripts']) && (obj['scripts'] as unknown[]).some((s) => {
          const name = (s as { name?: unknown })?.name;
          return typeof name === 'string' && entryKey === name && /skymods|workshop/i.test(name);
        }));
      if (looksLikeValueMap(innerRaw) || nameMatched) {
        Object.assign(merged, flattenValues(innerRaw));
        matched++;
      }
    }
    if (!matched) {
      // Fall back to merging every values entry so nothing is silently dropped.
      for (const entry of Object.values(values as Record<string, unknown>)) {
        const decoded = parseJsonish(entry);
        if (decoded && typeof decoded === 'object' && !Array.isArray(decoded)) {
          Object.assign(merged, flattenValues(decoded as Record<string, unknown>));
        }
      }
      if (!Object.keys(merged).length) throw new Error('Unrecognized export: profile has no usable values');
      // matched==0 but merge succeeded — flag it for planMigration's consumer via a sentinel-free warning.
    }
    return merged;
  }

  // The file might itself already be the flat GM store.
  if (looksLikeValueMap(obj)) return flattenValues(obj);

  // Or just the modpacks payload {"games":{...}} / legacy {"packs":{...}}.
  if (obj['games'] || obj['packs']) return { modpacks: JSON.stringify(obj) };

  throw new Error('Unrecognized export shape: no data/values/modpacks keys found');
}

// ---------------------------------------------------------------- planMigration

const DEFAULT_APPID_FALLBACK_NOTE = 'using default appid';

/** Pure parsing of the flat GM store into a migration plan. No network. */
export function planMigration(flat: Record<string, string>, defaultAppid = 529340): MigrationPlan {
  const warnings: string[] = [];
  const modMap = new Map<string, MigrationModRecord>();

  const touch = (id: string): MigrationModRecord => {
    let rec = modMap.get(id);
    if (!rec) { rec = { id }; modMap.set(id, rec); }
    return rec;
  };

  const lists: MigrationList[] = [];
  let transientSkipped = 0;

  // --- per-mod keys ---
  const dlMap = new Map<string, { at?: number; updated?: number }>();
  const tsMap = new Map<string, number>();
  const fileMap = new Map<string, string>();

  for (const [key, raw] of Object.entries(flat)) {
    const m = PER_MOD_RE.exec(key);
    if (m) {
      const id = m[2]!;
      if (m[1] === 'dl') {
        const v = parseJsonish(raw);
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          const o = v as { at?: unknown; updated?: unknown };
          dlMap.set(id, {
            at: typeof o.at === 'number' ? o.at : Number(o.at) || undefined,
            updated: typeof o.updated === 'number' ? o.updated : Number(o.updated) || undefined,
          });
        } else if (typeof v === 'number') {
          dlMap.set(id, { at: v }); // very old shape: dl_<id> was just a timestamp
        } else {
          warnings.push(`Could not parse ${key}`);
        }
      } else {
        if (typeof raw === 'string' && raw) fileMap.set(id, raw);
      }
      continue;
    }
    if (TRANSIENT_RE.test(key)) { transientSkipped++; continue; }

    if (key === 'steamTs') {
      const v = parseJsonish(raw);
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        for (const [id, t] of Object.entries(v as Record<string, unknown>)) {
          const n = Number(t);
          if (n > 0) tsMap.set(id, n);
        }
      } else warnings.push('Could not parse steamTs');
      continue;
    }
    if (key === 'gameNames') continue; // informational only
    if (key === 'modpacks' || key === 'collection') continue; // handled below
  }

  // --- modpacks payload ---
  const packNamesSeen = new Set<string>();
  const addList = (name: string, appid: number, entries: { id: string; title?: string }[]): void => {
    let base = name.trim() || 'My modpack';
    let final = base;
    let n = 2;
    while (packNamesSeen.has(final)) { final = `${base} ${n++}`; }
    packNamesSeen.add(final);
    const ids: string[] = [];
    for (const e of entries) {
      if (!/^\d{6,}$/.test(e.id)) { warnings.push(`Skipping non-numeric mod id "${e.id}" in pack "${final}"`); continue; }
      if (!ids.includes(e.id)) ids.push(e.id);
      const rec = touch(e.id);
      if (e.title && !rec.title) rec.title = e.title;
      if (rec.appid === undefined) rec.appid = appid;
    }
    if (ids.length) lists.push({ name: final, appid, ids });
  };

  const mp = parseJsonish(flat['modpacks'] ?? '');
  if (mp && typeof mp === 'object' && !Array.isArray(mp)) {
    const rec = mp as Record<string, unknown>;
    const games = rec['games'];
    const packSets: { appid: number; packs: Record<string, unknown> }[] = [];
    if (games && typeof games === 'object' && !Array.isArray(games)) {
      for (const [gkey, gval] of Object.entries(games as Record<string, unknown>)) {
        if (!gval || typeof gval !== 'object') continue;
        const g = gval as Record<string, unknown>;
        const appm = /^app_(\d+)$/.exec(gkey);
        let appid = appm ? Number(appm[1]) : NaN;
        if (!Number.isFinite(appid)) {
          warnings.push(`Modpacks game "${gkey}" has no numeric appid; ${DEFAULT_APPID_FALLBACK_NOTE} ${defaultAppid}`);
          appid = defaultAppid;
        }
        if (g.packs && typeof g.packs === 'object') packSets.push({ appid, packs: g.packs as Record<string, unknown> });
      }
    } else if (rec['packs'] && typeof rec['packs'] === 'object') {
      // legacy single-game shape
      warnings.push(`Legacy flat modpacks format; ${DEFAULT_APPID_FALLBACK_NOTE} ${defaultAppid}`);
      packSets.push({ appid: defaultAppid, packs: rec['packs'] as Record<string, unknown> });
    }
    for (const ps of packSets) {
      for (const [packName, packVal] of Object.entries(ps.packs)) {
        const entries = Array.isArray(packVal) ? packVal : [];
        const normalized: { id: string; title?: string }[] = [];
        for (const e of entries) {
          if (typeof e === 'string' || typeof e === 'number') normalized.push({ id: String(e) });
          else if (e && typeof e === 'object') {
            const o = e as { id?: unknown; name?: unknown };
            if (o.id !== undefined) normalized.push({ id: String(o.id), title: typeof o.name === 'string' ? o.name : undefined });
          }
        }
        addList(packName, ps.appid, normalized);
      }
    }
  } else if (flat['modpacks']) {
    warnings.push('Could not parse modpacks value');
  }

  // --- legacy "collection" flat list ---
  const col = parseJsonish(flat['collection'] ?? '');
  if (Array.isArray(col)) {
    const localWarnings: string[] = [];
    const ids = idsFromLooseList(col, localWarnings);
    warnings.push(...localWarnings);
    if (ids) {
      // Only add if those ids are not already covered by a modpacks list.
      const covered = new Set(lists.flatMap((l) => l.ids));
      const fresh = ids.filter((i) => !covered.has(i));
      if (fresh.length) addList('My modpack', defaultAppid, fresh.map((id) => ({ id })));
    }
  }

  // --- fold per-mod records into mods list ---
  const orphanIds = [...new Set([...dlMap.keys(), ...fileMap.keys(), ...tsMap.keys()])]
    .filter((id) => !modMap.has(id));
  if (orphanIds.length) {
    warnings.push(`${orphanIds.length} download/update record(s) for ids not present in any modpack: ${orphanIds.slice(0, 10).join(', ')}${orphanIds.length > 10 ? '…' : ''}`);
  }
  for (const id of orphanIds) touch(id);

  for (const [id, ts] of tsMap) touch(id).timeUpdated = ts;
  for (const [id, dl] of dlMap) {
    const rec = touch(id);
    if (dl.at) rec.downloadedAt = dl.at;
    if (!rec.timeUpdated && dl.updated) rec.timeUpdated = dl.updated;
    if (dl.updated && rec.timeUpdated && dl.updated > rec.timeUpdated) rec.timeUpdated = dl.updated;
  }
  for (const [id, f] of fileMap) touch(id).fileName = f;

  if (!modMap.size) warnings.push('Export contains no recognizable workshop ids');
  if (transientSkipped) warnings.push(`Ignored ${transientSkipped} transient skyres_/skyack_ IPC key(s)`);

  return { mods: [...modMap.values()], lists, warnings };
}

// ---------------------------------------------------------------- runMigration

export type RunMigrationOpts = {
  offline?: boolean;                      // skip Steam entirely, keep stored data only
  fetchDetails?: (ids: string[]) => Promise<WorkshopMod[]>; // injectable for tests
};

/**
 * Applies a plan to the Store: upserts mod rows (live metadata preferred, stored data as
 * fallback) and creates one pack per stored list. Existing rows/lists are updated additively;
 * an existing non-empty title is never overwritten with an empty one.
 */
export async function runMigration(
  store: Store,
  plan: MigrationPlan,
  opts: RunMigrationOpts = {},
): Promise<MigrationSummary> {
  const warnings = [...plan.warnings];
  const ids = plan.mods.map((m) => m.id);

  let live = new Map<string, WorkshopMod>();
  if (!opts.offline && ids.length) {
    const fetcher = opts.fetchDetails ?? fetchModDetails;
    try {
      const found = await fetcher(ids);
      live = new Map(found.map((m) => [m.id, m]));
    } catch (e) {
      warnings.push(`Steam fetch failed (${String(e)}); migrated with stored metadata only`);
    }
    const missing = ids.filter((id) => !live.has(id));
    if (missing.length) {
      warnings.push(`${missing.length} mod(s) unavailable from Steam (deleted/private/blocked); kept from export`);
    }
  } else if (opts.offline) {
    warnings.push('Offline migration: live Steam metadata was not fetched');
  }

  const idsByList = new Map<string, number>(); // list appid per mod id (first list wins)
  for (const l of plan.lists) for (const id of l.ids) if (!idsByList.has(id)) idsByList.set(id, l.appid);

  let addedMods = 0;
  let skipped = 0;
  for (const rec of plan.mods) {
    const existing = store.getMod(rec.id);
    if (existing) skipped++;
    else addedMods++;

    const lm = live.get(rec.id);
    const title = (lm && lm.title) || rec.title || (existing && existing.title) || '';
    if (!lm && !title) warnings.push(`Mod ${rec.id}: no live metadata and no stored title; created empty`);
    const fallbackAppid = existing?.appid || idsByList.get(rec.id) || rec.appid || defaultAppidOf(lm);
    const appid = lm && lm.appid ? lm.appid : fallbackAppid;
    const timeUpdated = Math.max(lm?.time_updated ?? 0, rec.timeUpdated ?? 0, existing?.time_updated ?? 0);
    const timeCreated = lm?.time_created ?? existing?.time_created ?? 0;
    const raw = lm
      ? JSON.stringify(lm)
      : JSON.stringify({ migrated: 'userscript-v6.4', stored_title: rec.title ?? '', downloaded_at: rec.downloadedAt ?? 0, file_name: rec.fileName ?? '' });

    store.upsertMod({
      id: rec.id,
      appid: Number.isFinite(appid) && appid > 0 ? appid : 529340,
      title,
      source: 'workshop',
      time_created: timeCreated,
      time_updated: timeUpdated,
      raw,
    });
  }

  // --- packs ---
  let addedPacks = 0;
  const existingPackNames = new Set(store.listPacks().map((p) => p.name));
  const usedSlugs = new Set(store.listPacks().map((p) => p.instance_slug));
  for (const list of plan.lists) {
    let packId = store.listPacks().find((p) => p.name === list.name)?.id;
    if (packId === undefined) {
      const base = slugify(list.name);
      let slug = base;
      let n = 2;
      while (usedSlugs.has(slug)) { slug = `${base}-${n++}`; }
      usedSlugs.add(slug);
      let created;
      try {
        created = store.createPack(list.name, list.appid, slug);
      } catch (e) {
        warnings.push(`Could not create pack "${list.name}": ${String(e)}`);
        continue;
      }
      if (existingPackNames.has(list.name)) warnings.push(`Pack "${list.name}" existed before; entries still added`);
      packId = created.id;
      addedPacks++;
    }
    for (const id of list.ids) {
      store.addModToPack(packId, id, null, false); // list order = insertion order = position
    }
  }

  store.setSetting('migrated.userscript.at', String(Date.now()));

  return { addedMods, addedPacks, skipped, warnings };
}

function defaultAppidOf(lm: WorkshopMod | undefined): number {
  return lm && lm.appid > 0 ? lm.appid : 529340;
}
