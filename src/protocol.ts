// swm:// protocol handler registration (Windows: HKCU only, no admin needed; reversible).
// The handler is `node.exe src/main.ts --data-dir <dir> --open-uri %1`; main.ts forwards
// the link to the live server. Written via execFile (no shell) so quoting can not inject.

import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { platform, dataDir } from './platform.ts';

const KEY = 'HKCU\\Software\\Classes\\swm';
const CMD_KEY = KEY + '\\shell\\open\\command';

function reg(args: string[]): Promise<{ code: number; out: string }> {
  return new Promise(resolve => {
    execFile('reg.exe', args, { windowsHide: true }, (err, stdout, stderr) => {
      const code = err && typeof (err as any).code === 'number' ? (err as any).code : err ? 1 : 0;
      resolve({ code, out: (stdout + stderr).slice(0, 400) });
    });
  });
}

function handlerCommand(): string {
  const node = process.execPath;
  const main = join(dirname(fileURLToPath(import.meta.url)), 'main.ts');
  return `"${node}" "${main}" --data-dir "${dataDir()}" --open-uri "%1"`;
}

export async function protocolRegistered(): Promise<boolean> {
  if (platform() !== 'win') return false;
  const r = await reg(['query', CMD_KEY]);
  return r.code === 0;
}

export async function registerProtocol(): Promise<{ ok: boolean; detail: string }> {
  if (platform() !== 'win') return { ok: false, detail: 'Automatic registration is Windows-only for now — on Linux create a .desktop file for xdg-settings.' };
  const a = await reg(['add', KEY, '/ve', '/t', 'REG_SZ', '/d', 'URL:Steam Workshop Manager', '/f']);
  if (a.code !== 0) return { ok: false, detail: a.out };
  const b = await reg(['add', KEY, '/v', 'URL Protocol', '/t', 'REG_SZ', '/d', '', '/f']);
  if (b.code !== 0) return { ok: false, detail: b.out };
  const c = await reg(['add', CMD_KEY, '/ve', '/t', 'REG_SZ', '/d', handlerCommand(), '/f']);
  return c.code === 0
    ? { ok: true, detail: 'swm:// links now open Steam Workshop Manager' }
    : { ok: false, detail: c.out };
}

export async function unregisterProtocol(): Promise<{ ok: boolean; detail: string }> {
  if (platform() !== 'win') return { ok: false, detail: 'Nothing to remove on this platform.' };
  const r = await reg(['delete', KEY, '/f']);
  return r.code === 0
    ? { ok: true, detail: 'swm:// handler removed' }
    : { ok: false, detail: r.out };
}
