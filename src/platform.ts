import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, basename } from 'node:path';
import { spawn } from 'node:child_process';

export type Platform = 'win' | 'linux' | 'mac';

export function platform(): Platform {
  switch (process.platform) {
    case 'win32': return 'win';
    case 'darwin': return 'mac';
    default: return 'linux';
  }
}

const p = platform();

export function dataDir(): string {
  const override = process.env['SWM_DATA_DIR'];
  if (override) return override;
  if (p === 'win') return join(process.env['APPDATA'] ?? join(homedir(), 'AppData', 'Roaming'), 'swm');
  if (p === 'mac') return join(homedir(), 'Library', 'Application Support', 'swm');
  return join(process.env['XDG_DATA_HOME'] ?? join(homedir(), '.local', 'share'), 'swm');
}

export const paths = {
  root: () => dataDir(),
  db: () => join(dataDir(), 'swm.db'),
  apiInfo: () => join(dataDir(), 'api.json'),
  instances: () => join(dataDir(), 'instances'),
  instance: (slug: string) => join(dataDir(), 'instances', slug),
  cache: () => join(dataDir(), 'cache'),
  trash: () => join(dataDir(), 'trash'),
  steamcmd: () => join(dataDir(), 'tools', 'steamcmd')
};

export function ensureDirs(): void {
  for (const d of [dataDir(), paths.instances(), paths.cache(), paths.trash(), paths.steamcmd()]) {
    if (!existsSync(d)) mkdirSync(d, { recursive: true });
  }
}

export function slugify(name: string): string {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s || 'pack';
}

/** Trash-based deletion: move to the internal trash folder, never rm -rf. */
export function moveToTrash(absPath: string): void {
  if (!existsSync(absPath)) return;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  renameSync(absPath, join(paths.trash(), `${stamp}--${basename(absPath)}`));
}

export function openInBrowser(url: string): void {
  const cmd = p === 'win' ? 'cmd' : p === 'mac' ? 'open' : 'xdg-open';
  const args = p === 'win' ? ['/c', 'start', '', url] : [url];
  try {
    spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref();
  } catch { /* headless/dev: server URL is printed to stdout anyway */ }
}

/** App-window mode: Edge/Chrome --app gives a real window (no tabs, own taskbar entry). */
export function openAppWindow(url: string): boolean {
  if (p !== 'win') return false;
  const roots = [process.env['PROGRAMFILES(X86)'], process.env['PROGRAMFILES'], process.env['LOCALAPPDATA']]
    .filter((x): x is string => !!x);
  const exes = [
    join('Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join('Google', 'Chrome', 'Application', 'chrome.exe')
  ];
  for (const root of roots) {
    for (const rel of exes) {
      const full = join(root, rel);
      if (!existsSync(full)) continue;
      try {
        spawn(full, ['--app=' + url, '--window-size=1440,920'], { detached: true, stdio: 'ignore' }).unref();
        return true;
      } catch { /* try next candidate */ }
    }
  }
  return false;
}

/** Names of currently running processes (case-insensitive), for the game-running guard. */
export async function runningProcesses(): Promise<string[]> {
  const { execFile } = await import('node:child_process');
  const run = (cmd: string, args: string[]) => new Promise<string>((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true }, (err, stdout) => err ? reject(err) : resolve(stdout));
  });
  try {
    if (p === 'win') {
      const out = await run('tasklist', ['/fo', 'csv', '/nh']);
      return out.split('\n').map(l => (l.match(/^"([^"]+)"/)?.[1] ?? '').toLowerCase()).filter(Boolean);
    }
    const out = await run('ps', ['-eo', 'comm=']);
    return out.split('\n').map(l => l.trim().toLowerCase()).filter(Boolean);
  } catch {
    return [];
  }
}
