import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { Store, type Mod, type Pack } from './db.ts';
import { parseWorkshopRef, fetchModDetails, expandCollection, isCollection, type WorkshopMod } from './workshop.ts';
import { buildSwmPack, type SwmPack } from './swmpack.ts';
import { paths, slugify } from './platform.ts';
import { applyModList, docsDir, gameRunning, v3Status } from './games/victoria3.ts';
import { installMod, findModRoot, extractArchive, dirSize } from './download/install.ts';
import { downloadResumable } from './download/http.ts';
import type { Queue } from './download/queue.ts';

export class Core {
  store: Store;
  queue: Queue | null = null;
  constructor(store: Store) { this.store = store; }

  /** Paste a Workshop URL (mod, collection, swm://) — the universal zero-install import path. */
  async importRef(input: string, packId?: number, packName?: string): Promise<
    { kind: 'mod'; mod: Mod } | { kind: 'collection'; pack: Pack; added: number } | { kind: 'pack'; pack: Pack; added: number; missing: string[] }
  > {
    const swm = input.trim().match(/^swm:\/\//i);
    if (swm) {
      const { parseSwmUrl } = await import('./swmpack.ts');
      const parsed = parseSwmUrl(input);
      if (!parsed) throw new Error('Unrecognized swm:// link');
      if (parsed.kind === 'add-mod') return this.importRef(parsed.id, packId);
      const r = await this.importSwmPack(parsed.pack);
      return { kind: 'pack', ...r };
    }

    const ref = parseWorkshopRef(input);
    if (!ref) throw new Error('Not a Steam Workshop mod or collection link');

    if (ref.kind === 'mod') {
      // Steam "lists" share the filedetails URL shape; probe the collection endpoint first.
      if (await isCollection(ref.id)) {
        const mods = await expandCollection(ref.id);
        if (!mods.length) throw new Error('Collection is empty or unreadable');
        const target = packId
          ? this.store.listPacks().find(p => p.id === packId) ?? (() => { throw new Error('No such pack'); })()
          : this.createPack(packName || `Collection ${ref.id}`, mods[0]!.appid);
        for (const m of mods) { this.upsert(m); this.store.addModToPack(target.id, m.id, null, false); }
        return { kind: 'collection', pack: target, added: mods.length };
      }
      const [m] = await fetchModDetails([ref.id]);
      if (!m) throw new Error('Mod unavailable on the Workshop (removed, gated, or wrong id)');
      return { kind: 'mod', mod: this.upsert(m) };
    }

    const mods = await expandCollection(ref.id);
    if (!mods.length) throw new Error('Collection is empty or unreadable');
    const target = packId
      ? this.store.listPacks().find(p => p.id === packId) ?? (() => { throw new Error('No such pack'); })()
      : this.createPack(packName || `Collection ${ref.id}`, mods[0]!.appid);
    for (const m of mods) { this.upsert(m); this.store.addModToPack(target.id, m.id, null, false); }
    return { kind: 'collection', pack: target, added: mods.length };
  }

  upsert(m: WorkshopMod): Mod {
    this.store.upsertMod({
      id: m.id, appid: m.appid, title: m.title, source: 'workshop',
      time_created: m.time_created, time_updated: m.time_updated, raw: JSON.stringify(m.raw)
    });
    return this.store.getMod(m.id)!;
  }

  createPack(name: string, appid: number): Pack {
    const base = slugify(name);
    let slug = base, n = 1;
    while (existsSync(join(paths.instances(), slug))) { slug = `${base}-${++n}`; }
    const pack = this.store.createPack(name, appid, slug);
    mkdirSync(join(paths.instance(slug), 'mods'), { recursive: true });
    mkdirSync(join(paths.instance(slug), 'state'), { recursive: true });
    return pack;
  }

  packDetail(packId: number) {
    const packs = this.store.listPacks();
    const pack = packs.find(p => p.id === packId);
    if (!pack) throw new Error('No such pack');
    return { pack, mods: this.store.packMods(packId) };
  }

  exportPack(packId: number): SwmPack {
    const { pack, mods } = this.packDetail(packId);
    return buildSwmPack(pack, mods);
  }

  async importSwmPack(sw: SwmPack): Promise<{ pack: Pack; added: number; missing: string[] }> {
    const ids = sw.mods.map(m => m.id);
    const fresh = await fetchModDetails(ids);
    const found = new Map(fresh.map(m => [m.id, m]));
    for (const m of fresh) this.upsert(m);
    const pack = this.createPack(sw.name, sw.game.appid);
    const byOrder = [...sw.mods].sort((a, b) => a.order - b.order);
    for (const m of byOrder) {
      if (!found.has(m.id)) continue;
      this.store.addModToPack(pack.id, m.id, m.version ?? null, !!m.required);
      if (m.note) this.store.setPackNote(pack.id, m.id, m.note, null);
    }
    const missing = sw.mods.filter(m => !found.has(m.id)).map(m => `${m.id} (${m.title})`);
    return { pack, added: byOrder.filter(m => found.has(m.id)).length, missing };
  }

  /** Queue a pack for download: adopt Steam's copies first, fetch the rest. */
  preparePack(packId: number): { adopted: number; queued: number } {
    const { pack, mods } = this.packDetail(packId);
    const adopted = this.queue ? this.queue.adoptLocal(packId, pack.appid) : 0;
    const queued = this.queue ? this.queue.enqueuePack(packId) : 0;
    return { adopted, queued };
  }

  async applyPack(packId: number, force = false): Promise<{ wrote: string; count: number; launcher?: string }> {
    if (!force && await gameRunning()) throw new Error('Victoria 3 is running — close it before applying (or force)');
    const { mods } = this.packDetail(packId);
    const docs = docsDir(this.store);
    if (!docs) throw new Error('Victoria 3 documents folder not found (set v3.docs in settings)');
    // The Paradox launcher only lists mods found under <docs>/mod/ and rewrites
    // content_load.json itself on start — so deploy there, not from the cache.
    const modDir = join(docs, 'mod');
    mkdirSync(modDir, { recursive: true });
    const paths: string[] = [];
    const absent: string[] = [];
    const entries: { workshopId: string; title: string; dirPath: string; version?: number }[] = [];
    for (const pm of mods) {
      const f = this.store.modFile(pm.mod_id);
      if (!f || !existsSync(f.path)) { absent.push(pm.title || pm.mod_id); continue; }
      const safe = (pm.title || pm.mod_id).replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
      const dst = join(modDir, pm.mod_id + ' ' + safe);
      const marker = join(dst, '.swm-version');
      const want = String(f.version || 0);
      if (!existsSync(dst) || !existsSync(marker) || readFileSync(marker, 'utf8').trim() !== want) {
        rmSync(dst, { recursive: true, force: true });
        cpSync(f.path, dst, { recursive: true });
        writeFileSync(marker, want);
      }
      paths.push(dst);
      if (/^\d+$/.test(pm.mod_id)) entries.push({ workshopId: pm.mod_id, title: safe, dirPath: dst, version: f.version });
    }
    if (absent.length) throw new Error(`Not downloaded yet: ${absent.join(', ')}`);
    const out = applyModList(this.store, paths);
    // Best-effort: flip the pack's mods on in the launcher's active playset so the game
    // actually loads them. Skip silently when the launcher DB is absent or busy.
    let launcher: string | undefined;
    try {
      const { syncActivePlayset } = await import('./games/v3launcher.ts');
      const r = await syncActivePlayset(this.store, entries, true);
      launcher = `playset "${r.playset}": ${r.added} registered, ${r.toggled} toggled`;
    } catch (e: any) { launcher = 'launcher not updated: ' + (e?.message ?? e); }
    return { wrote: out.wrote, count: out.count, launcher };
  }

  async setPackLauncher(packId: number, enabled: boolean) {
    const { mods } = this.packDetail(packId);
    const docs = docsDir(this.store);
    if (!docs) throw new Error('Victoria 3 documents folder not found (set v3.docs in settings)');
    const modDir = join(docs, 'mod');
    const entries: { workshopId: string; title: string; dirPath: string }[] = [];
    for (const pm of mods) {
      const safe = (pm.title || pm.mod_id).replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
      const dst = join(modDir, pm.mod_id + ' ' + safe);
      if (/^\d+$/.test(pm.mod_id) && existsSync(dst)) entries.push({ workshopId: pm.mod_id, title: safe, dirPath: dst });
    }
    if (!entries.length) throw new Error('No deployed mods for this pack yet — apply it first');
    const { syncActivePlayset } = await import('./games/v3launcher.ts');
    return syncActivePlayset(this.store, entries, enabled);
  }

  /** Fresh Workshop timestamps vs what the library knows; records newer ones. */
  async checkUpdates(packId: number): Promise<{ checked: number; updates: { id: string; title: string; from: number; to: number }[] }> {
    const { mods } = this.packDetail(packId);
    const ids = mods.map(m => m.mod_id).filter(id => /^\d{6,}$/.test(id));
    const fresh = await fetchModDetails(ids);
    const byId = new Map(fresh.map(m => [m.id, m]));
    const updates: { id: string; title: string; from: number; to: number }[] = [];
    for (const pm of mods) {
      const f = byId.get(pm.mod_id);
      if (!f) continue;
      const known = pm.time_updated ?? 0;
      if (f.time_updated > known) {
        updates.push({ id: pm.mod_id, title: f.title || pm.title, from: known, to: f.time_updated });
        this.store.upsertMod({
          id: f.id, appid: f.appid, title: f.title, source: 'workshop',
          time_created: f.time_created, time_updated: f.time_updated, raw: JSON.stringify(f.raw)
        });
      }
    }
    return { checked: ids.length, updates };
  }

  packReadiness(packId: number) {
    const { mods } = this.packDetail(packId);
    return mods.map(pm => ({ id: pm.mod_id, title: pm.title, installed: !!this.store.modFile(pm.mod_id) }));
  }

  v3() { return v3Status(this.store); }

  /** Sweep the cache: stale version copies, staging leftovers, dirs of mods no longer in the library. */
  pruneCache(): { removedDirs: number; freedBytes: number } {
    let removedDirs = 0, freedBytes = 0;
    const rm = (dir: string) => {
      try { freedBytes += dirSize(dir); rmSync(dir, { recursive: true, force: true }); removedDirs++; } catch { /* already gone */ }
    };
    const cacheMods = join(paths.cache(), 'mods');
    if (existsSync(cacheMods)) {
      for (const appDir of readdirSync(cacheMods)) {
        const appPath = join(cacheMods, appDir);
        if (!statSync(appPath).isDirectory()) continue;
        for (const modId of readdirSync(appPath)) {
          const modPath = join(appPath, modId);
          const rec = this.store.modFile(modId);
          const keep = rec && existsSync(rec.path) ? rec.path : null; // recorded copy wins
          for (const vDir of readdirSync(modPath)) {
            const full = join(modPath, vDir);
            if (keep && (full === keep || full === normalize(keep))) continue;
            rm(full);
          }
          try { if (readdirSync(modPath).length === 0) rmSync(modPath, { recursive: true, force: true }); } catch { /* non-dir */ }
        }
        try { if (readdirSync(appPath).length === 0) rmSync(appPath, { recursive: true, force: true }); } catch { /* not empty */ }
      }
    }
    const staging = join(paths.cache(), 'staging');
    if (existsSync(staging)) for (const d of readdirSync(staging)) rm(join(staging, d));
    return { removedDirs, freedBytes };
  }

  /** Manual source: any URL to a mod zip; extracted, normalized, stored local-only. */
  async addManual(url: string, title: string, packId?: number): Promise<Mod> {
    const id = 'm' + Date.now().toString(36);
    const work = join(paths.cache(), 'manual', id);
    mkdirSync(work, { recursive: true });
    const file = await downloadResumable(url, work, () => {});
    if (/\.(zip|tar|tar\.gz)$/i.test(file)) {
      const ex = join(work, 'extracted');
      await extractArchive(file, ex);
      const root = findModRoot(ex);
      if (!root) throw new Error('Archive does not contain a mod (no common/ or .mod descriptor found)');
      const dest = join(paths.cache(), 'mods', 'manual', id, '1');
      if (existsSync(dest)) rmSync(dest, { recursive: true, force: true });
      mkdirSync(join(paths.cache(), 'mods', 'manual', id), { recursive: true });
      const { cpSync } = await import('node:fs');
      cpSync(root, dest, { recursive: true });
      this.store.setModFile(id, 0, 1, dest, 'manual', 0);
    } else {
      this.store.setModFile(id, 0, 1, file, 'manual', 0);
    }
    this.store.upsertMod({
      id, appid: 0, title: title || url.slice(0, 60), source: 'local',
      time_created: Math.floor(Date.now() / 1000), time_updated: 0, raw: JSON.stringify({ url })
    });
    const mod = this.store.getMod(id)!;
    if (packId) this.store.addModToPack(packId, id, null, false);
    return mod;
  }
}
