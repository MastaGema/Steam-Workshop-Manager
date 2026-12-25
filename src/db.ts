import { DatabaseSync } from 'node:sqlite';

export type Mod = {
  id: string; appid: number; title: string; source: 'workshop' | 'local';
  time_created: number; time_updated: number; raw: string; added_at: number; last_seen: number;
};

export type Pack = {
  id: number; name: string; appid: number; instance_slug: string; notes: string;
  created_at: number; updated_at: number;
};

export type PackMod = {
  pack_id: number; mod_id: string; position: number; pinned_version: number | null;
  required: number; note: string | null; added_at: number;
  title: string; time_updated: number; source: string;
};

export class Store {
  private db: DatabaseSync;

  constructor(dbPath: string) {
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);');
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get('schema_version') as
      { value: string } | undefined;
    const version = Number(row?.value ?? 0);
    if (version < 1) {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS mods (
          id TEXT PRIMARY KEY, appid INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '',
          source TEXT NOT NULL DEFAULT 'workshop',
          time_created INTEGER NOT NULL DEFAULT 0, time_updated INTEGER NOT NULL DEFAULT 0,
          raw TEXT NOT NULL DEFAULT '{}', added_at INTEGER NOT NULL, last_seen INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS packs (
          id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, appid INTEGER NOT NULL,
          instance_slug TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS pack_mods (
          pack_id INTEGER NOT NULL REFERENCES packs(id) ON DELETE CASCADE,
          mod_id TEXT NOT NULL REFERENCES mods(id),
          position INTEGER NOT NULL, pinned_version INTEGER,
          required INTEGER NOT NULL DEFAULT 0, note TEXT,
          added_at INTEGER NOT NULL,
          PRIMARY KEY (pack_id, mod_id)
        );
        CREATE TABLE IF NOT EXISTS queue (
          id INTEGER PRIMARY KEY AUTOINCREMENT, mod_id TEXT NOT NULL, action TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
          error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS mod_notes (
          id INTEGER PRIMARY KEY AUTOINCREMENT, mod_id TEXT NOT NULL REFERENCES mods(id) ON DELETE CASCADE,
          kind TEXT NOT NULL, target_mod_id TEXT, text TEXT NOT NULL DEFAULT '',
          game_version TEXT, official INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
        );
        INSERT INTO settings (key, value) VALUES ('schema_version', '1')
          ON CONFLICT(key) DO UPDATE SET value = '1';
      `);
    }
    if (version < 2) {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS mod_files (
          mod_id TEXT PRIMARY KEY REFERENCES mods(id) ON DELETE CASCADE,
          appid INTEGER NOT NULL, version INTEGER NOT NULL, path TEXT NOT NULL,
          source TEXT NOT NULL, bytes INTEGER NOT NULL DEFAULT 0, installed_at INTEGER NOT NULL
        );
        UPDATE settings SET value = '2' WHERE key = 'schema_version';
      `);
    }
  }

  now(): number { return Date.now(); }

  setting(key: string): string | undefined {
    const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return r?.value;
  }
  setSetting(key: string, value: string): void {
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }
  allSettings(): Record<string, string> {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
    const out: Record<string, string> = {};
    for (const r of rows) if (r.key !== 'schema_version') out[r.key] = r.value;
    return out;
  }

  upsertMod(m: Omit<Mod, 'added_at' | 'last_seen'>): void {
    const now = this.now();
    this.db.prepare(`
      INSERT INTO mods (id, appid, title, source, time_created, time_updated, raw, added_at, last_seen)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        appid = excluded.appid, title = excluded.title,
        time_created = excluded.time_created, time_updated = excluded.time_updated,
        raw = excluded.raw, last_seen = excluded.last_seen
    `).run(m.id, m.appid, m.title, m.source, m.time_created, m.time_updated, m.raw, now, now);
  }

  getMod(id: string): Mod | undefined {
    return this.db.prepare('SELECT * FROM mods WHERE id = ?').get(id) as Mod | undefined;
  }

  listMods(): Mod[] {
    return this.db.prepare('SELECT * FROM mods ORDER BY added_at DESC').all() as unknown as Mod[];
  }

  removeMod(id: string): void {
    this.db.prepare('DELETE FROM mods WHERE id = ?').run(id);
  }

  createPack(name: string, appid: number, slug: string): Pack {
    const now = this.now();
    const r = this.db.prepare(
      'INSERT INTO packs (name, appid, instance_slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
    ).run(name, appid, slug, now, now);
    return this.getPackRow(Number(r.lastInsertRowid))!;
  }

  private getPackRow(id: number): Pack | undefined {
    return this.db.prepare('SELECT * FROM packs WHERE id = ?').get(id) as Pack | undefined;
  }

  listPacks(): (Pack & { mod_count: number })[] {
    return this.db.prepare(`
      SELECT p.*, (SELECT COUNT(*) FROM pack_mods pm WHERE pm.pack_id = p.id) AS mod_count
      FROM packs p ORDER BY p.updated_at DESC
    `).all() as unknown as (Pack & { mod_count: number })[];
  }

  touchPack(id: number): void {
    this.db.prepare('UPDATE packs SET updated_at = ? WHERE id = ?').run(this.now(), id);
  }

  deletePack(id: number): void {
    this.db.prepare('DELETE FROM packs WHERE id = ?').run(id);
  }

  packMods(packId: number): PackMod[] {
    return this.db.prepare(`
      SELECT pm.*, m.title, m.time_updated, m.source FROM pack_mods pm
      JOIN mods m ON m.id = pm.mod_id
      WHERE pm.pack_id = ? ORDER BY pm.position
    `).all(packId) as unknown as PackMod[];
  }

  addModToPack(packId: number, modId: string, pinnedVersion: number | null, required: boolean): void {
    const max = this.db.prepare('SELECT COALESCE(MAX(position), 0) AS m FROM pack_mods WHERE pack_id = ?')
      .get(packId) as { m: number };
    this.db.prepare(
      'INSERT INTO pack_mods (pack_id, mod_id, position, pinned_version, required, added_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(pack_id, mod_id) DO NOTHING'
    ).run(packId, modId, max.m + 1, pinnedVersion, required ? 1 : 0, this.now());
    this.touchPack(packId);
  }

  removeModFromPack(packId: number, modId: string): void {
    this.db.prepare('DELETE FROM pack_mods WHERE pack_id = ? AND mod_id = ?').run(packId, modId);
    this.touchPack(packId);
  }

  setPackOrder(packId: number, orderedModIds: string[]): void {
    const stmt = this.db.prepare('UPDATE pack_mods SET position = ? WHERE pack_id = ? AND mod_id = ?');
    orderedModIds.forEach((id, i) => stmt.run(i + 1, packId, id));
    this.touchPack(packId);
  }

  setPackNote(packId: number, modId: string, note: string | null, pinned: number | null): void {
    this.db.prepare('UPDATE pack_mods SET note = COALESCE(?, note), pinned_version = COALESCE(?, pinned_version) WHERE pack_id = ? AND mod_id = ?')
      .run(note, pinned, packId, modId);
    this.touchPack(packId);
  }

  cacheGet(key: string): string | undefined {
    const r = this.db.prepare('SELECT value, expires_at FROM cache WHERE key = ?').get(key) as
      { value: string; expires_at: number } | undefined;
    if (!r) return undefined;
    if (r.expires_at < this.now()) { this.db.prepare('DELETE FROM cache WHERE key = ?').run(key); return undefined; }
    return r.value;
  }
  cacheSet(key: string, value: string, ttlMs: number): void {
    this.db.prepare('INSERT INTO cache (key, value, expires_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at')
      .run(key, value, this.now() + ttlMs);
  }

  modFile(modId: string): { mod_id: string; appid: number; version: number; path: string; source: string; bytes: number } | undefined {
    return this.db.prepare('SELECT * FROM mod_files WHERE mod_id = ?').get(modId) as any;
  }
  setModFile(modId: string, appid: number, version: number, path: string, source: string, bytes: number): void {
    this.db.prepare(`
      INSERT INTO mod_files (mod_id, appid, version, path, source, bytes, installed_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(mod_id) DO UPDATE SET appid=excluded.appid, version=excluded.version, path=excluded.path,
        source=excluded.source, bytes=excluded.bytes, installed_at=excluded.installed_at
    `).run(modId, appid, version, path, source, bytes, this.now());
  }

  enqueueFetch(modId: string): void {
    const now = this.now();
    this.db.prepare('INSERT INTO queue (mod_id, action, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(modId, 'fetch', 'pending', now, now);
  }
  queuePending(): { id: number; mod_id: string; action: string; status: string; attempts: number; error: string | null }[] {
    return this.db.prepare("SELECT * FROM queue WHERE status IN ('pending','running') ORDER BY id").all() as any;
  }
  queueAll(): { id: number; mod_id: string; action: string; status: string; attempts: number; error: string | null; updated_at: number }[] {
    return this.db.prepare('SELECT q.*, m.title FROM queue q LEFT JOIN mods m ON m.id = q.mod_id ORDER BY q.id DESC LIMIT 200').all() as any;
  }
  private queueSet(id: number, status: string, error: string | null): void {
    this.db.prepare('UPDATE queue SET status = ?, error = ?, updated_at = ? WHERE id = ?').run(status, error, this.now(), id);
  }
  queueStatus(id: number, status: string): void { this.queueSet(id, status, null); }
  queueDone(id: number, note?: string): void { this.queueSet(id, 'done', note ?? null); }
  queueFail(id: number, error: string): void {
    this.db.prepare('UPDATE queue SET attempts = attempts + 1, error = ?, updated_at = ?, status = CASE WHEN attempts + 1 >= 3 THEN ? ELSE ? END WHERE id = ?')
      .run(error, this.now(), 'failed', 'pending', id);
  }
  queueClear(): void { this.db.prepare("DELETE FROM queue WHERE status IN ('done','failed')").run(); }
}
