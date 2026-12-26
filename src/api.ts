import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Core } from './core.ts';
import { moveToTrash, paths } from './platform.ts';
import { swmPackFilename } from './swmpack.ts';
import { fetchModDetails } from './workshop.ts';

const WEB_DIR = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'web');
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon'
};

function json(res: ServerResponse, code: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(data) });
  res.end(data);
}

async function readBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 20 * 1024 * 1024) throw new Error('Body too large');
    chunks.push(c);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  try { return JSON.parse(text); } catch { return { text }; }
}

function sendStatic(res: ServerResponse, urlPath: string): void {
  const rel = urlPath === '/' ? 'index.html' : urlPath.slice(1);
  const file = normalize(join(WEB_DIR, rel));
  if (!file.startsWith(normalize(WEB_DIR)) || !existsSync(file)) {
    res.writeHead(404); res.end('not found'); return;
  }
  res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
}

export function createApi(core: Core, token: string) {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;

    if (!path.startsWith('/api/')) return sendStatic(res, path);
    if (path === '/api/ping') return json(res, 200, { ok: true, name: 'swm' });

    const supplied = req.headers['x-swm-token'] ?? url.searchParams.get('swm_token');
    if (supplied !== token) return json(res, 401, { error: 'bad session token' });

    try {
      await route(req, res, path, url);
    } catch (e: any) {
      json(res, 400, { error: e?.message ?? String(e) });
    }
  });

  async function route(req: IncomingMessage, res: ServerResponse, path: string, url: URL): Promise<void> {
    const seg = path.split('/').filter(Boolean); // ['api', ...]
    const body = req.method === 'GET' || req.method === 'DELETE' ? {} : await readBody(req);

    // /api/mods
    if (path === '/api/mods' && req.method === 'GET') return json(res, 200, core.store.listMods().map(stripRaw));
    if (seg[1] === 'mods' && seg[2] && req.method === 'DELETE') {
      const mod = core.store.getMod(seg[2]);
      if (!mod) return json(res, 404, { error: 'no such mod' });
      core.store.removeMod(seg[2]);
      return json(res, 200, { ok: true });
    }

    // /api/import  { url, pack_id? } — the paste bar
    if (path === '/api/import' && req.method === 'POST') {
      const out = await core.importRef(String(body.url ?? ''), body.pack_id ? Number(body.pack_id) : undefined, body.pack_name);
      return json(res, 200, out.kind === 'mod' ? { ...out, mod: stripRaw(out.mod) } : out);
    }

    // /api/packs
    if (path === '/api/packs' && req.method === 'GET') return json(res, 200, core.store.listPacks());
    if (path === '/api/packs' && req.method === 'POST') {
      const name = String(body.name ?? '').trim();
      const appid = Number(body.appid);
      if (!name || !appid) return json(res, 400, { error: 'name and appid required' });
      return json(res, 200, core.createPack(name, appid));
    }
    if (path === '/api/packs/import' && req.method === 'POST') {
      const { parseSwmPack } = await import('./swmpack.ts');
      const sw = parseSwmPack(typeof body.text === 'string' ? body.text : JSON.stringify(body));
      const out = await core.importSwmPack(sw);
      return json(res, 200, out);
    }

    if (seg[1] === 'packs' && seg[2] && /^\d+$/.test(seg[2])) {
      const packId = Number(seg[2]);
      const sub = seg[3];

      if (!sub && req.method === 'GET') return json(res, 200, core.packDetail(packId));
      if (!sub && req.method === 'DELETE') {
        const { pack } = core.packDetail(packId);
        const dir = paths.instance(pack.instance_slug);
        if (existsSync(dir)) moveToTrash(dir);
        const compatId = 'compat-' + packId;
        if (core.store.getMod(compatId)) core.store.removeMod(compatId);
        const compatDir = join(paths.root(), 'compat', String(packId));
        if (existsSync(compatDir)) moveToTrash(compatDir);
        core.store.deletePack(packId);
        return json(res, 200, { ok: true });
      }
      if (sub === 'export' && req.method === 'GET') {
        const sw = core.exportPack(packId);
        const data = JSON.stringify(sw, null, 2);
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-disposition': `attachment; filename="${swmPackFilename(sw.name)}"`
        });
        res.end(data); return;
      }
      if (sub === 'mods' && !seg[4] && req.method === 'POST') {
        const mod = await ensureModInLibrary(core, String(body.url ?? body.id ?? ''));
        core.store.addModToPack(packId, mod.id, body.pin_version ? Number(body.pin_version) : null, !!body.required);
        return json(res, 200, core.packDetail(packId));
      }
      if (sub === 'mods' && seg[4] && req.method === 'DELETE') {
        core.store.removeModFromPack(packId, seg[4]);
        return json(res, 200, core.packDetail(packId));
      }
      if (sub === 'order' && req.method === 'PUT') {
        core.store.setPackOrder(packId, (body.ids ?? []).map(String));
        return json(res, 200, core.packDetail(packId));
      }
      if (sub === 'mods' && seg[4] && req.method === 'PATCH') {
        core.store.setPackNote(packId, seg[4], body.note ?? null, body.pin_version ? Number(body.pin_version) : null);
        return json(res, 200, core.packDetail(packId));
      }
    }

    // /api/workshop/details {ids:[...]} — passthrough for the browse UI
    if (path === '/api/workshop/details' && req.method === 'POST') {
      return json(res, 200, await fetchModDetails((body.ids ?? []).map(String)));
    }

    // Workshop browse (HTML scraping of steamcommunity, anonymous)
    if (path === '/api/browse' && req.method === 'GET') {
      const { browseWorkshop } = await import('./browse.ts');
      try {
        return json(res, 200, await browseWorkshop({
          appid: Number(url.searchParams.get('appid')) || undefined,
          searchText: url.searchParams.get('q') || undefined,
          sort: (url.searchParams.get('sort') as any) || 'trend',
          page: Number(url.searchParams.get('p')) || 1,
          trendDays: Number(url.searchParams.get('trendDays')) || undefined
        }));
      } catch (e: any) { return json(res, 502, { error: e?.message ?? String(e) }); }
    }
    if (seg[1] === 'browse' && seg[2] === 'comments' && seg[3] && req.method === 'GET') {
      const { fetchComments } = await import('./browse.ts');
      try { return json(res, 200, await fetchComments(seg[3], { limit: Number(url.searchParams.get('limit')) || 50 })); }
      catch (e: any) { return json(res, 502, { error: e?.message ?? String(e) }); }
    }
    if (seg[1] === 'browse' && seg[2] === 'extra' && seg[3] && req.method === 'GET') {
      const { fetchItemPageExtra } = await import('./browse.ts');
      try { return json(res, 200, await fetchItemPageExtra(seg[3])); }
      catch (e: any) { return json(res, 502, { error: e?.message ?? String(e) }); }
    }

    // --- status / settings / downloads / apply ---
    if (path === '/api/status' && req.method === 'GET') {
      const { steamRoots, steamLibraries } = await import('./steam.ts');
      const { steamcmdPath } = await import('./download/steamcmd.ts');
      const { GAMES, gameRunning, gameStatus } = await import('./games/paradox.ts');
      const games: Record<string, unknown> = {};
      for (const g of GAMES) games[g.key] = { ...gameStatus(core.store, g), running: await gameRunning(g) };
      return json(res, 200, {
        steam: { roots: steamRoots(core.store), libraries: steamLibraries(core.store) },
        steamcmd: steamcmdPath(core.store),
        games
      });
    }
    if (path === '/api/settings' && req.method === 'GET') {
      return json(res, 200, core.store.allSettings());
    }
    if (seg[1] === 'launch' && seg[2] && /^\d+$/.test(seg[2]) && req.method === 'GET') {
      return json(res, 200, { actions: core.launchOptions(Number(seg[2])) });
    }
    if (seg[1] === 'launch' && seg[2] && /^\d+$/.test(seg[2]) && req.method === 'POST') {
      try { return json(res, 200, core.doLaunch(Number(seg[2]), String(body.action ?? ''))); }
      catch (e: any) { return json(res, 400, { error: e?.message ?? String(e) }); }
    }
    if (path === '/api/settings' && req.method === 'POST') {
      if (typeof body.key !== 'string' || typeof body.value !== 'string') return json(res, 400, { error: 'key and value required' });
      core.store.setSetting(body.key, body.value);
      return json(res, 200, { ok: true });
    }
    if (path === '/api/launcher' && req.method === 'GET') {
      const { gameForAppid } = await import('./games/paradox.ts');
      const game = gameForAppid(Number(url.searchParams.get('appid')) || 529340);
      if (!game) return json(res, 200, { running: false, db: null, activePlayset: null, enabledMods: 0, error: 'no launcher integration for that game' });
      try {
        const { launcherRunning } = await import('./games/launcher.ts');
        const st = game.playsetsFile
          ? (await import('./games/playsets.ts')).playsetStatus(core.store, game)
          : (await import('./games/launcher.ts')).launcherStatus(core.store, game);
        return json(res, 200, { running: await launcherRunning(), game: game.name, ...st });
      }
      catch (e: any) { return json(res, 200, { running: false, db: null, activePlayset: null, enabledMods: 0, error: e?.message ?? String(e) }); }
    }
    if (seg[1] === 'packs' && seg[3] === 'prepare' && req.method === 'POST') {
      return json(res, 200, core.preparePack(Number(seg[2])));
    }
    if (path === '/api/queue' && req.method === 'GET') {
      return json(res, 200, { running: core.queue?.running ?? false, rows: core.store.queueAll(), logs: core.queue?.logs.slice(-40) ?? [] });
    }
    if (path === '/api/queue/run' && req.method === 'POST') {
      if (core.queue?.running) return json(res, 409, { error: 'already running' });
      const logs = core.queue!.logs;
      logs.length = 0;
      core.queue!.run(s => logs.push(s)).catch(e => logs.push('QUEUE ERROR: ' + e.message));
      return json(res, 200, { started: true });
    }
    if (path === '/api/queue/clear' && req.method === 'POST') { core.store.queueClear(); return json(res, 200, { ok: true }); }
    if (path === '/api/protocol' && req.method === 'GET') {
      const { protocolRegistered } = await import('./protocol.ts');
      return json(res, 200, { registered: await protocolRegistered() });
    }
    if (path === '/api/protocol' && req.method === 'POST') {
      const { registerProtocol, unregisterProtocol } = await import('./protocol.ts');
      return json(res, 200, body.remove ? await unregisterProtocol() : await registerProtocol());
    }
    if (path === '/api/shortcut' && req.method === 'POST') {
      const repo = normalize(join(WEB_DIR, '..'));
      const launcher = join(repo, 'SWM.cmd');
      if (!existsSync(launcher)) return json(res, 400, { error: 'SWM.cmd is missing next to the app files' });
      const { execFile } = await import('node:child_process');
      const psq = (s: string) => s.replace(/'/g, "''"); // PowerShell single-quote escaping
      const ps = [
        `$ws = New-Object -ComObject WScript.Shell`,
        `$lnk = $ws.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'Steam Workshop Manager.lnk'))`,
        `$lnk.TargetPath = '${psq(launcher)}'`,
        `$lnk.WorkingDirectory = '${psq(repo)}'`,
        `$lnk.Description = 'Steam Workshop Manager'`,
        `$lnk.Save()`
      ].join('; ');
      await new Promise<void>((resolve, reject) =>
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true },
          err => err ? reject(new Error('Shortcut failed: ' + err.message)) : resolve()));
      return json(res, 200, { ok: true, at: launcher });
    }
    if (seg[1] === 'family' && seg[2] && req.method === 'GET') {
      const { familyFor } = await import('./family.ts');
      return json(res, 200, familyFor(core.store, decodeURIComponent(seg[2])));
    }

    // Community notes (library-wide, quick-text parsed in core)
    if (path === '/api/notes' && req.method === 'GET') {
      return json(res, 200, core.listNotes(url.searchParams.get('mod') || undefined));
    }
    if (path === '/api/notes' && req.method === 'POST') {
      if (!body.modId || !String(body.text ?? '').trim()) return json(res, 400, { error: 'modId and text required' });
      return json(res, 200, core.addNote({ modId: String(body.modId), text: String(body.text), kind: body.kind, targetId: body.targetId }));
    }
    if (seg[1] === 'notes' && seg[2] && req.method === 'DELETE') {
      return json(res, 200, { ok: core.removeNote(decodeURIComponent(seg[2])) });
    }

    // Successor candidates for a flagged mod (hits the Workshop, so it may take seconds)
    if (seg[1] === 'mods' && seg[2] && seg[3] === 'successors' && req.method === 'GET') {
      try { return json(res, 200, await core.successorCandidates(seg[2])); }
      catch (e: any) { return json(res, 502, { error: e?.message ?? String(e) }); }
    }

    // Save profiles: save name -> pack
    if (path === '/api/saves' && req.method === 'GET') {
      const appid = Number(url.searchParams.get('appid')) || 529340;
      return json(res, 200, { appid, saves: core.profilesFor(appid) });
    }
    if (path === '/api/saves' && req.method === 'POST') {
      if (!body.save || !body.pack_id) return json(res, 400, { error: 'save and pack_id required' });
      core.assignSave(String(body.save), Number(body.pack_id), body.note ? String(body.note) : undefined);
      return json(res, 200, { ok: true });
    }
    if (path === '/api/saves' && req.method === 'DELETE') {
      const name = url.searchParams.get('save');
      if (!name) return json(res, 400, { error: 'save query param required' });
      return json(res, 200, { ok: core.unassignSave(name) });
    }
    if (path === '/api/cache/prune' && req.method === 'POST') {
      const r = core.pruneCache();
      return json(res, 200, { ...r, freedMb: Math.round(r.freedBytes / 1048576 * 10) / 10 });
    }
    if (seg[1] === 'packs' && seg[3] === 'apply' && req.method === 'POST') {
      return json(res, 200, await core.applyPack(Number(seg[2]), !!body.force));
    }
    if (seg[1] === 'packs' && seg[3] === 'launcher' && req.method === 'POST') {
      return json(res, 200, await core.setPackLauncher(Number(seg[2]), body.enabled !== false));
    }
    if (seg[1] === 'packs' && seg[3] === 'check' && req.method === 'POST') {
      const r = await core.checkUpdates(Number(seg[2]));
      const queued = (body.refetch && r.updates.length) ? core.preparePack(Number(seg[2])) : undefined;
      return json(res, 200, { ...r, queued });
    }
    if (seg[1] === 'packs' && seg[3] === 'audit' && req.method === 'POST') {
      const { auditPack } = await import('./audit.ts');
      const { gameForAppid } = await import('./games/paradox.ts');
      const packId = Number(seg[2]);
      const { mods, pack } = core.packDetail(packId);
      const gkey = gameForAppid(pack.appid)?.key ?? 'v3';
      const gv = body.game_version || core.store.setting(`${gkey}.version`) || undefined;
      const items = await auditPack(core.store, mods, { gameVersion: gv, comments: body.comments });
      return json(res, 200, { items, gameVersion: gv ?? null });
    }
    if (seg[1] === 'packs' && seg[3] === 'order' && seg[4] === 'solve' && req.method === 'POST') {
      const r = await core.solveOrder(Number(seg[2]));
      return json(res, 200, r);
    }
    if (seg[1] === 'packs' && seg[3] === 'redundancy' && req.method === 'POST') {
      return json(res, 200, { groups: core.redundancy(Number(seg[2])) });
    }
    if (seg[1] === 'packs' && seg[3] === 'deepscan' && req.method === 'POST') {
      return json(res, 200, await core.deepScan(Number(seg[2])));
    }
    if (seg[1] === 'packs' && seg[3] === 'crash' && req.method === 'POST') {
      return json(res, 200, await core.crashReport(Number(seg[2])));
    }
    if (seg[1] === 'packs' && seg[3] === 'readiness' && req.method === 'GET') {
      return json(res, 200, core.packReadiness(Number(seg[2])));
    }
    // Pack carried as a real Workshop mod: build folder, offer zip, rebuild from link
    if (seg[1] === 'packs' && seg[3] === 'packmod' && !seg[4] && req.method === 'POST') {
      return json(res, 200, await core.exportPackMod(Number(seg[2])));
    }
    if (seg[1] === 'packs' && seg[3] === 'packmod' && seg[4] === 'zip' && req.method === 'GET') {
      const zip = await core.packModZip(Number(seg[2]));
      const data = readFileSync(zip);
      res.writeHead(200, {
        'content-type': 'application/zip',
        'content-disposition': `attachment; filename="${zip.split(/[\\/]/).pop()}"`
      });
      res.end(data); return;
    }
    if (seg[1] === 'mods' && seg[2] && seg[3] === 'as-pack' && req.method === 'POST') {
      return json(res, 200, await core.asPackFromMod(seg[2]));
    }
    if (seg[1] === 'packs' && seg[3] === 'compat' && req.method === 'POST') {
      return json(res, 200, await core.createCompatPatch(Number(seg[2])));
    }
    if (path === '/api/manual' && req.method === 'POST') {
      if (!/^https?:\/\//i.test(String(body.url ?? ''))) return json(res, 400, { error: 'url required' });
      const mod = await core.addManual(String(body.url), String(body.title ?? ''), body.pack_id ? Number(body.pack_id) : undefined);
      return json(res, 200, { mod });
    }

    // Tampermonkey userscript migration
    if (path === '/api/migrate/plan' && req.method === 'POST') {
      const { identifyExport, planMigration } = await import('./migrate.ts');
      return json(res, 200, planMigration(identifyExport(body.export ?? body.text ?? body), Number(body.default_appid) || 529340));
    }
    if (path === '/api/migrate' && req.method === 'POST') {
      const { identifyExport, planMigration, runMigration } = await import('./migrate.ts');
      const plan = planMigration(identifyExport(body.export ?? body.text ?? body), Number(body.default_appid) || 529340);
      const summary = await runMigration(core.store, plan, { offline: !!body.offline });
      ensureInstanceDirs(core);
      return json(res, 200, summary);
    }

    json(res, 404, { error: 'no such route' });
  }

  return server;
}

async function ensureModInLibrary(core: Core, ref: string): Promise<{ id: string }> {
  const existing = core.store.getMod(ref);
  if (existing) return existing;
  const out = await core.importRef(ref);
  if (out.kind !== 'mod') throw new Error('Expected a single mod link');
  return out.mod;
}

function stripRaw<T extends { raw?: string }>(m: T): T {
  const { raw, ...rest } = m;
  return rest as T;
}

function ensureInstanceDirs(core: Core): void {
  for (const p of core.store.listPacks()) {
    mkdirSync(join(paths.instance(p.instance_slug), 'mods'), { recursive: true });
    mkdirSync(join(paths.instance(p.instance_slug), 'state'), { recursive: true });
  }
}
