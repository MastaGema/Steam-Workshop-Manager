import { existsSync } from 'node:fs';
import type { Store } from '../db.ts';
import { steamcmdDownload } from './steamcmd.ts';
import { mirrorFetchItem } from './mirror.ts';
import { installMod } from './install.ts';
import { localWorkshopContent } from '../steam.ts';

export type QueueRow = { id: number; mod_id: string; action: string; status: string; attempts: number; error: string | null };

export class Queue {
  running = false;
  logs: string[] = [];
  store: Store;
  constructor(store: Store) { this.store = store; }

  /** Queue every pack mod whose pinned/current version is not already in the cache. */
  enqueuePack(packId: number): number {
    let n = 0;
    for (const pm of this.store.packMods(packId)) {
      if (pm.source !== 'workshop') continue;
      const version = pm.pinned_version ?? pm.time_updated ?? 0;
      const have = this.store.modFile(pm.mod_id);
      if (have && have.version === version && existsSync(have.path)) continue;
      if (this.store.queuePending().some(q => q.mod_id === pm.mod_id)) continue;
      this.store.enqueueFetch(pm.mod_id);
      n++;
    }
    return n;
  }

  async run(onLog: (s: string) => void): Promise<void> {
    if (this.running) throw new Error('Queue already running');
    this.running = true;
    const store = this.store;
    try {
      const rows = store.queuePending();
      const engine = store.setting('download.engine') ?? 'mirror';

      if (engine !== 'steamcmd') {
        // Mirror engine: per-item skymods→modsbase HTTP chain. Works without game ownership.
        for (const r of rows) {
          const mod = store.getMod(r.mod_id);
          if (!mod) { store.queueDone(r.id, 'mod no longer in library'); continue; }
          const version = mod.time_updated;
          const have = store.modFile(r.mod_id);
          if (have && have.version === version && existsSync(have.path)) { store.queueDone(r.id); continue; }
          store.queueStatus(r.id, 'running');
          onLog(`Mirror fetch: ${mod.title || mod.id}`);
          try {
            await mirrorFetchItem(store, mod.id, mod.appid, version, onLog);
            store.queueDone(r.id);
            onLog(`Installed ${mod.title}`);
          } catch (e: any) {
            store.queueFail(r.id, String(e?.message ?? e));
            onLog(`Failed ${mod.id}: ${e?.message ?? e}`);
          }
          await new Promise(res => setTimeout(res, 1500)); // pace the mirror
        }
        return;
      }

      const byApp = new Map<number, { row: QueueRow; version: number; title: string }[]>();
      for (const r of rows) {
        const mod = store.getMod(r.mod_id);
        if (!mod) { store.queueDone(r.id, 'mod no longer in library'); continue; }
        const version = mod.time_updated;
        const have = store.modFile(r.mod_id);
        if (have && have.version === version && existsSync(have.path)) { store.queueDone(r.id); continue; }
        const list = byApp.get(mod.appid) ?? [];
        list.push({ row: r, version, title: mod.title });
        byApp.set(mod.appid, list);
      }

      for (const [appid, items] of byApp) {
        // SteamCMD hygiene: ~150 items per invocation max.
        for (let i = 0; i < items.length; i += 150) {
          const chunk = items.slice(i, i + 150);
          for (const it of chunk) store.queueStatus(it.row.id, 'running');
          onLog(`SteamCMD: ${chunk.length} item(s) for app ${appid}`);
          let got: Map<string, string>;
          try {
            got = await steamcmdDownload(store, appid, chunk.map(c => c.row.mod_id), onLog);
          } catch (e: any) {
            for (const it of chunk) store.queueFail(it.row.id, String(e?.message ?? e));
            continue;
          }
          for (const it of chunk) {
            const src = got.get(it.row.mod_id);
            if (!src) { store.queueFail(it.row.id, 'not delivered'); continue; }
            try {
              installMod(store, it.row.mod_id, appid, it.version, src, 'steamcmd');
              store.queueDone(it.row.id);
              onLog(`Installed ${it.title}`);
            } catch (e: any) {
              store.queueFail(it.row.id, String(e?.message ?? e));
            }
          }
        }
      }
    } finally {
      this.running = false;
    }
  }

  /** Adopt mods Steam already downloaded instead of re-fetching them. */
  adoptLocal(packId: number, appid: number): number {
    const local = localWorkshopContent(this.store, appid);
    let n = 0;
    for (const pm of this.store.packMods(packId)) {
      if (this.store.modFile(pm.mod_id)) continue;
      const dir = local.get(pm.mod_id);
      if (!dir) continue;
      installMod(this.store, pm.mod_id, appid, pm.time_updated ?? 0, dir, 'steam-library');
      n++;
    }
    return n;
  }
}
