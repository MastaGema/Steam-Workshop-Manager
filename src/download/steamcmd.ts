import { existsSync, mkdirSync, rmSync, createWriteStream } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { platform, paths } from '../platform.ts';
import type { Store } from '../db.ts';

const p = platform();
const ZIP_URL = 'https://steamcdn-a.akamaihd.net/client/installer/steamcmd.zip';
const TAR_URL = 'https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz';
const IDLE_LIMIT_MS = 180_000; // SteamCMD hung (no output at all) -> kill and retry
const HARD_LIMIT_MS = 1_800_000;

export function steamcmdPath(store: Store): string | null {
  const override = store.setting('steamcmd.path');
  if (override && existsSync(override)) return override;
  const local = join(paths.steamcmd(), p === 'win' ? 'steamcmd.exe' : 'steamcmd.sh');
  if (existsSync(local)) return local;
  return null;
}

/** Fetch SteamCMD from Valve's CDN into the tools dir (never bundled). Returns its path. */
export async function ensureSteamcmd(store: Store, log: (s: string) => void): Promise<string> {
  const found = steamcmdPath(store);
  if (found) return found;
  const dir = paths.steamcmd();
  mkdirSync(dir, { recursive: true });
  if (p === 'win') {
    const zip = join(dir, 'steamcmd.zip');
    log('Downloading SteamCMD from Valve CDN…');
    const res = await fetch(ZIP_URL);
    if (!res.ok) throw new Error(`SteamCMD download failed: HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    (await import('node:fs')).writeFileSync(zip, buf);
    await run('C:\\Windows\\System32\\tar.exe', ['-xf', zip, '-C', dir]);
    rmSync(zip, { force: true });
  } else {
    log('Downloading SteamCMD (Linux)…');
    const res = await fetch(TAR_URL);
    if (!res.ok) throw new Error(`SteamCMD download failed: HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const tgz = join(dir, 'steamcmd.tar.gz');
    (await import('node:fs')).writeFileSync(tgz, buf);
    await run('tar', ['-xzf', tgz, '-C', dir]);
    rmSync(tgz, { force: true });
  }
  const local = join(dir, p === 'win' ? 'steamcmd.exe' : 'steamcmd.sh');
  if (!existsSync(local)) throw new Error('SteamCMD extracted but binary not found');
  store.setSetting('steamcmd.path', local);
  log('SteamCMD ready: ' + local);
  return local;
}

function run(cmd: string, args: string[], onLine?: (l: string) => void, idleMs = IDLE_LIMIT_MS, hardMs = HARD_LIMIT_MS)
  : Promise<{ code: number | null; out: string; killed: 'idle' | 'hard' | null }> {
  return new Promise(resolve => {
    const child = spawn(cmd, args, { windowsHide: true });
    let out = '';
    let killed: 'idle' | 'hard' | null = null;
    let idleTimer: NodeJS.Timeout;
    const resetIdle = () => { clearTimeout(idleTimer); idleTimer = setTimeout(() => { killed = 'idle'; child.kill('SIGKILL'); }, idleMs); };
    resetIdle();
    const hardTimer = setTimeout(() => { killed = 'hard'; child.kill('SIGKILL'); }, hardMs);
    const onData = (chunk: Buffer) => {
      resetIdle();
      const text = chunk.toString('utf8');
      out += text;
      if (out.length > 2_000_000) out = out.slice(-1_000_000);
      for (const line of text.split(/\r?\n/)) if (line.trim()) onLine?.(line);
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('close', code => { clearTimeout(idleTimer); clearTimeout(hardTimer); resolve({ code, out, killed }); });
    child.on('error', err => { out += String(err); resolve({ code: -1, out, killed }); });
  });
}

/**
 * Download workshop items through SteamCMD.
 * Hygiene (harvest E5): the staging workshop dir is wiped each run; SteamCMD itself resumes
 * interrupted part-files within steamapps/downloading, so interrupted runs re-queue, not fail.
 * Returns the staging content dir where items land.
 */
export async function steamcmdDownload(
  store: Store, appid: number, ids: string[], onLog: (s: string) => void, maxAttempts = 3
): Promise<Map<string, string>> {
  const exe = await ensureSteamcmd(store, onLog);
  const staging = join(paths.cache(), 'staging');
  const workshopDir = join(staging, 'steamapps', 'workshop', 'content', String(appid));
  mkdirSync(workshopDir, { recursive: true });
  // Wipe stale partial staging content, keep steamapps/downloading so SteamCMD can resume.
  const partDir = join(staging, 'steamapps', 'workshop', 'downloads');
  if (existsSync(partDir)) rmSync(partDir, { recursive: true, force: true });

  const args: string[] = [];
  if (p === 'win') args.push(exe);
  else args.push('bash', exe);
  args.push(
    '+force_install_dir', staging,
    '+login', 'anonymous',
    ...ids.flatMap(id => ['+workshop_download_item', String(appid), id]),
    '+quit'
  );

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const lines: string[] = [];
    const { out, killed, code } = await run(args[0]!, args.slice(1), l => { lines.push(l); if (lines.length % 20 === 0) onLog(lines[lines.length - 1]!); });
    try { createWriteStream(join(paths.cache(), 'steamcmd-last.log')).write(out); } catch { /* log is best-effort */ }
    onLog(`SteamCMD pass ${attempt} done (exit ${code}${killed ? ', ' + killed + '-timeout' : ''})`);

    const got = new Map<string, string>();
    const { readdirSync } = await import('node:fs');
    if (existsSync(workshopDir)) {
      for (const id of readdirSync(workshopDir)) {
        const dir = join(workshopDir, id);
        // SteamCMD considers an item done when its folder has content; empty folders are pending.
        try { if (readdirSync(dir).length) got.set(id, dir); } catch { /* ignore */ }
      }
    }
    const missing = ids.filter(id => !got.has(id));
    const fatal = /ERROR! Failed|Download di?r.*failed|HTTP request failed|pinged/i;
    if (!missing.length) return got;
    if (killed === 'hard') throw new Error('SteamCMD hit its hard timeout with items missing');
    if (fatal.test(out) && attempt === maxAttempts) break;
    onLog(`Still missing: ${missing.join(', ')} — retrying`);
  }
  throw new Error('SteamCMD finished but some mods never arrived (gated? removed?)');
}
