import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { Store, type Mod, type Pack } from './db.ts';
import { parseWorkshopRef, fetchModDetails, expandCollection, isCollection, type WorkshopMod } from './workshop.ts';
import { buildSwmPack, type SwmPack } from './swmpack.ts';
import { moveToTrash, paths, slugify } from './platform.ts';
import { applyModList, docsDir, gameForAppid, gameRunning, gameStatus, GAMES } from './games/paradox.ts';
import type { Game } from './games/paradox.ts';
import { installMod, findModRoot, extractArchive, dirSize } from './download/install.ts';
import { mineDeps, topoOrder } from './order.ts';
import { detectRedundant } from './redundancy.ts';
import { JsonNotesStore, notesToConflictHints, notesToOrderEdges, parseQuickNote, type ModNote } from './notes.ts';
import { profileSummary, SaveAssignments } from './profiles.ts';
import { buildCompatPatch, type PatchMod } from './compat.ts';
import { launchOptions as planLaunchOptions, doLaunch as execLaunch } from './launch.ts';
import { downloadResumable } from './download/http.ts';
import type { Queue } from './download/queue.ts';

export class Core {
  store: Store;
  queue: Queue | null = null;
  private _notes: JsonNotesStore | null = null;
  private _saves: SaveAssignments | null = null;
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

  /** The local-integration adapter for a pack's game, or a clear error. */
  gameForPack(packId: number): Game {
    const { pack } = this.packDetail(packId);
    const game = gameForAppid(pack.appid);
    if (!game) throw new Error(`No local mod-folder integration for game ${pack.appid} yet`);
    return game;
  }

  async applyPack(packId: number, force = false): Promise<{ wrote: string; count: number; launcher?: string }> {
    const game = this.gameForPack(packId);
    if (!force && await gameRunning(game)) throw new Error(`${game.name} is running — close it before applying (or force)`);
    const { mods } = this.packDetail(packId);
    const docs = docsDir(this.store, game);
    if (!docs) throw new Error(`${game.name} documents folder not found (set ${game.key}.docs in settings)`);
    // The Paradox launcher only lists mods found under <docs>/mod/ and rewrites
    // content_load.json itself on start — so deploy there, not from the cache.
    const modDir = join(docs, 'mod');
    mkdirSync(modDir, { recursive: true });
    const paths: string[] = [];
    const absent: string[] = [];
    const entries: { workshopId: string; title: string; dirPath: string; version?: number }[] = [];
    const descMods: { id: string; title: string; dir: string; srcDir: string }[] = [];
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
      descMods.push({ id: pm.mod_id, title: pm.title ?? '', dir: dst, srcDir: f.path });
      if (/^\d+$/.test(pm.mod_id)) entries.push({ workshopId: pm.mod_id, title: safe, dirPath: dst, version: f.version });
    }
    if (absent.length) throw new Error(`Not downloaded yet: ${absent.join(', ')}`);
    let wrote = modDir;
    if (game.dlcLoadFile) {
      const { writeDlcLoad } = await import('./games/dlcload.ts');
      wrote = writeDlcLoad(docs, game.dlcLoadFile, descMods).wrote;
    } else if (game.listFile) wrote = applyModList(this.store, game, paths).wrote;
    // Best-effort: flip the pack's mods on in the launcher's active playset so the game
    // actually loads them. Skip silently when the launcher DB is absent or busy.
    let launcher: string | undefined;
    try {
      let r: { playset: string; added: number; toggled: number };
      if (game.playsetsFile) {
        const { syncPlayset } = await import('./games/playsets.ts');
        r = await syncPlayset(this.store, game, entries, true);
      } else {
        const { syncActivePlayset } = await import('./games/launcher.ts');
        r = await syncActivePlayset(this.store, game, entries, true);
      }
      launcher = `playset "${r.playset}": ${r.added} registered, ${r.toggled} toggled`;
    } catch (e: any) { launcher = 'launcher not updated: ' + (e?.message ?? e); }
    return { wrote, count: paths.length, launcher };
  }

  async setPackLauncher(packId: number, enabled: boolean) {
    const game = this.gameForPack(packId);
    const { mods } = this.packDetail(packId);
    const docs = docsDir(this.store, game);
    if (!docs) throw new Error(`${game.name} documents folder not found (set ${game.key}.docs in settings)`);
    const modDir = join(docs, 'mod');
    const entries: { workshopId: string; title: string; dirPath: string }[] = [];
    for (const pm of mods) {
      const safe = (pm.title || pm.mod_id).replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
      const dst = join(modDir, pm.mod_id + ' ' + safe);
      if (/^\d+$/.test(pm.mod_id) && existsSync(dst)) entries.push({ workshopId: pm.mod_id, title: safe, dirPath: dst });
    }
    if (!entries.length) throw new Error('No deployed mods for this pack yet — apply it first');
    if (game.playsetsFile) {
      const { syncPlayset } = await import('./games/playsets.ts');
      return syncPlayset(this.store, game, entries, enabled);
    }
    const { syncActivePlayset } = await import('./games/launcher.ts');
    return syncActivePlayset(this.store, game, entries, enabled);
  }

  /** Mine dependencies among a pack's mods and rewrite the load order topologically. */
  async solveOrder(packId: number) {
    const { mods } = this.packDetail(packId);
    const current = mods.map(m => m.mod_id);
    const inPack = new Set(current);
    const edges = [];
    const missing = new Map<string, { neededBy: string; title: string; confidence: number; why: string }>();
    for (const pm of mods) {
      const row = this.store.getMod(pm.mod_id);
      let raw: unknown = null;
      try { raw = JSON.parse(row?.raw ?? 'null'); } catch { /* no raw */ }
      for (const e of mineDeps({ id: pm.mod_id, title: pm.title ?? row?.title ?? '', raw })) {
        if (inPack.has(e.from) && inPack.has(e.to)) edges.push(e);
        else if (!inPack.has(e.from)) {
          const needTitle = this.store.getMod(e.from)?.title ?? e.from;
          const prev = missing.get(e.from);
          if (!prev || e.confidence > prev.confidence) missing.set(e.from, { neededBy: pm.mod_id, title: needTitle, confidence: e.confidence, why: e.why });
        }
      }
    }
    const { order, cycles } = topoOrder(current, edges.concat(notesToOrderEdges(this.notesStore().list()).filter(e => inPack.has(e.from) && inPack.has(e.to))));
    const moved = order
      .map((id, to) => ({ id, title: this.store.getMod(id)?.title ?? id, from: current.indexOf(id), to }))
      .filter(x => x.from !== x.to);
    if (order.join() !== current.join()) this.store.setPackOrder(packId, order);
    const unknown = [...missing.keys()].filter(id => !this.store.getMod(id));
    if (unknown.length) {
      for (const f of await fetchModDetails(unknown)) {
        const rec = missing.get(f.id);
        if (rec) rec.title = f.title;
      }
    }
    return { edges: edges.length, changed: order.join() !== current.join(), moved, cycles, missing: [...missing.entries()].map(([id, m]) => ({ id, ...m })) };
  }

  /** "This merge mod already includes those two" — bundle claims within one pack. */
  redundancy(packId: number) {
    const { mods } = this.packDetail(packId);
    const parseRaw = (id: string): unknown => {
      try { return JSON.parse(this.store.getMod(id)?.raw ?? 'null'); } catch { return null; }
    };
    return detectRedundant(
      mods.map(m => ({ id: m.mod_id, title: m.title ?? this.store.getMod(m.mod_id)?.title ?? m.mod_id })),
      parseRaw,
      id => this.store.getMod(id)?.title
    );
  }

  /** One pass: bundle redundancy (library data) + real file overlaps (cache dirs). */
  async deepScan(packId: number) {
    const { mods } = this.packDetail(packId);
    const targets: { id: string; title: string; dir: string }[] = [];
    for (const pm of mods) {
      const f = this.store.modFile(pm.mod_id);
      if (f && existsSync(f.path)) targets.push({ id: pm.mod_id, title: pm.title ?? '', dir: f.path });
    }
    const { auditPackConflicts } = await import('./conflicts.ts');
    const conflicts = await auditPackConflicts(targets);
    const ids = new Set(mods.map(m => m.mod_id));
    return { redundancy: this.redundancy(packId), conflicts, scanned: targets.length, noteHints: notesToConflictHints(this.notesStore().list(), id => ids.has(id)) };
  }

  /**
   * Fix file shadowing: for every dangerous duplicated file path in the pack, merge
   * all copies (load order: later mod wins shared entries) into a local patch mod
   * that is added to the pack LAST. Genuinely clashing keys are reported, not guessed.
   */
  async createCompatPatch(packId: number) {
    const { pack, mods } = this.packDetail(packId);
    const id = 'compat-' + packId;
    const dirs: PatchMod[] = [];
    mods.forEach((m, i) => {
      if (m.mod_id === id) return; // never merge our own previous patch back in
      const f = this.store.modFile(m.mod_id);
      if (f && existsSync(f.path)) dirs.push({ id: m.mod_id, title: m.title ?? m.mod_id, dir: f.path, order: i });
    });
    // scan only the real mods — the previous patch folder must not count as a conflict source
    const { auditPackConflicts } = await import('./conflicts.ts');
    const conflicts = await auditPackConflicts(dirs.map(d => ({ id: d.id, title: d.title, dir: d.dir })));
    const rels = new Set<string>();
    for (const c of conflicts) for (const f of c.duplicateFiles) if (f.danger !== 'low') rels.add(f.relPath);
    if (!rels.size) {
      // conflicts gone: retire the old patch instead of letting stale merges shadow real mods
      let removed = false;
      if (mods.some(m => m.mod_id === id)) { this.store.removeModFromPack(packId, id); removed = true; }
      if (this.store.getMod(id)) { this.store.removeMod(id); removed = true; }
      const stale = join(paths.root(), 'compat', String(packId));
      if (existsSync(stale)) { moveToTrash(stale); removed = true; }
      return { created: false, reason: 'no overlapping content files', scanned: dirs.length, removed };
    }
    const { dir, mergedFiles, skipped, manual } = buildCompatPatch(pack.name, join(paths.root(), 'compat', String(packId)), dirs, [...rels]);
    const title = `COMPAT PATCH ${pack.name}`;
    const now = Math.floor(Date.now() / 1000);
    this.store.upsertMod({
      id, appid: pack.appid, title, source: 'local', time_created: now, time_updated: now,
      raw: JSON.stringify({ swm_compat_for: packId, mergedFiles, skipped, manual })
    });
    this.store.setModFile(id, pack.appid, 1, dir, 'local', 0);
    if (!mods.some(m => m.mod_id === id)) this.store.addModToPack(packId, id, null, false);
    const rest = this.store.packMods(packId).map(m => m.mod_id).filter(x => x !== id);
    this.store.setPackOrder(packId, [...rest, id]);
    return { created: true, id, title, dir, mergedFiles, skipped: skipped.length, manual, scanned: dirs.length };
  }

  /** Read real Victoria 3 crash artifacts and attribute suspect files to pack mods. */
  async crashReport(packId: number) {
    const game = this.gameForPack(packId);
    const { mods } = this.packDetail(packId);
    const docs = docsDir(this.store, game);
    if (!docs) throw new Error(`${game.name} documents folder not found (set ${game.key}.docs in settings)`);
    const entries: { id: string; title: string; dirPath: string }[] = [];
    for (const pm of mods) {
      const safe = (pm.title || pm.mod_id).replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
      const deployed = join(docs, 'mod', pm.mod_id + ' ' + safe);
      const f = this.store.modFile(pm.mod_id);
      const dirPath = existsSync(deployed) ? deployed : (f && existsSync(f.path) ? f.path : null);
      if (dirPath) entries.push({ id: pm.mod_id, title: pm.title ?? '', dirPath });
    }
    const { huntCulprits } = await import('./crash.ts');
    return huntCulprits(docs, entries);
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

  gamesStatus() {
    const out: Record<string, unknown> = {};
    for (const g of GAMES) out[g.key] = gameStatus(this.store, g);
    return out;
  }

  launchOptions(appid: number) {
    const game = gameForAppid(appid);
    if (!game) throw new Error(`no launch support for appid ${appid}`);
    return planLaunchOptions(this.store, game);
  }

  doLaunch(appid: number, action: string) {
    const game = gameForAppid(appid);
    if (!game) throw new Error(`no launch support for appid ${appid}`);
    return { game: game.name, did: execLaunch(this.store, game, action) };
  }

  // --- community notes ---------------------------------------------------------

  notesStore(): JsonNotesStore {
    return (this._notes ??= new JsonNotesStore(join(paths.root(), 'notes.json')));
  }

  listNotes(modId?: string): ModNote[] { return this.notesStore().list(modId); }

  /** "load after X" / "breaks with X" quick text is parsed against library titles. */
  addNote(input: { modId: string; text: string; kind?: string; targetId?: string }): ModNote {
    const known = this.store.listMods().map(m => ({ id: m.id, title: m.title }));
    const q = parseQuickNote(input.text, known);
    const kind: ModNote['kind'] = (['load_after', 'breaks_with', 'works_with', 'info'] as string[]).includes(input.kind ?? '') ? input.kind as ModNote['kind'] : q.kind;
    const targetId = input.targetId || q.targetId;
    return this.notesStore().put({
      modId: input.modId, kind,
      text: q.rest || input.text.trim(),
      ...(targetId ? { targetId } : {}),
    });
  }

  removeNote(nid: string): boolean { return this.notesStore().remove('', nid); }

  // --- successor finder ---------------------------------------------------------

  async successorCandidates(modId: string) {
    const row = this.store.getMod(modId);
    if (!row) throw new Error('No such mod in the library');
    let raw: any = null;
    try { raw = JSON.parse(row.raw ?? 'null'); } catch { /* no raw */ }
    const game = gameForAppid(row.appid);
    const gameVersion = (game && this.store.setting(`${game.key}.version`)) || undefined;
    const { findSuccessors } = await import('./successors.ts');
    const candidates = await findSuccessors(
      { id: row.id, title: row.title, appid: row.appid, author: raw?.author, description: raw?.description },
      { gameVersion }
    );
    return { candidates, gameVersion: gameVersion ?? null };
  }

  // --- save profiles -------------------------------------------------------------

  savesStore(): SaveAssignments {
    return (this._saves ??= new SaveAssignments(join(paths.root(), 'saves.json')));
  }

  profilesFor(appid: number) {
    const game = gameForAppid(appid);
    if (!game) throw new Error(`No save-game integration for appid ${appid} yet`);
    return profileSummary(this.store, game, this.store.listPacks(), this.savesStore());
  }

  assignSave(save: string, packId: number, note?: string): void { this.savesStore().set(save, packId, note); }
  unassignSave(save: string): boolean { return this.savesStore().delete(save); }

  // --- pack as a Workshop mod ----------------------------------------------------

  async exportPackMod(packId: number) {
    const { pack, mods } = this.packDetail(packId);
    const { buildPackMod } = await import('./packmod.ts');
    return buildPackMod(pack, mods, this.notesStore().list(), join(paths.root(), 'packmods'));
  }

  /** Zip the built pack mod with the OS archiver (zero deps). Returns the zip path. */
  async packModZip(packId: number): Promise<string> {
    const { dir } = await this.exportPackMod(packId);
    const zip = dir + '.zip';
    const { execFile } = await import('node:child_process');
    const psq = (s: string) => s.replace(/'/g, "''"); // PowerShell single-quote escaping
    await new Promise<void>((resolve, reject) =>
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `Compress-Archive -LiteralPath '${psq(dir)}' -DestinationPath '${psq(zip)}' -Force`],
      { windowsHide: true }, err => err ? reject(new Error('Zipping failed: ' + err.message)) : resolve()));
    return zip;
  }

  async asPackFromMod(modId: string) {
    const f = this.store.modFile(modId);
    if (!f || !existsSync(f.path)) throw new Error('Download this mod first — the pack data lives inside its files');
    const { findPackManifest, manifestToSwmPack } = await import('./packmod.ts');
    const man = findPackManifest(f.path);
    if (!man) throw new Error('This mod does not carry a SWM pack manifest');
    const { pack, added, missing } = await this.importSwmPack(manifestToSwmPack(man));
    let notesApplied = 0;
    for (const n of man.notes ?? []) {
      const dup = this.notesStore().list(n.modId).some(x => x.kind === n.kind && x.text === n.text && x.targetId === n.targetId);
      if (dup) continue;
      this.notesStore().put(n);
      notesApplied++;
    }
    return { pack, added, missing, notesApplied, packModName: man.name, gameName: man.game.name };
  }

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
