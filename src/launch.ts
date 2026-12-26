// Launch options per game. Discovery order:
//   direct exe  = <key>.exe setting, else game exe inside the Steam install folder
//   via Steam   = steam://run/<appid> — only when the appmanifest proves the game is owned
//   launcher    = Paradox Launcher v2 (free Steam tool 1050610)
//   folders     = documents / mod dir, plus per-game extras (HOI4 ships a built-in debugger)

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { platform } from './platform.ts';
import { appInstallDirs, steamRoots } from './steam.ts';
import { docsDir, type Game } from './games/paradox.ts';
import type { Store } from './db.ts';

const p = platform();
export const LAUNCHER_APPID = 1050610;

// Where each game hides its exe inside the install dir (PDX layouts vary over the years).
const SUBDIRS = ['', 'bin', 'bin/x64', 'bin/64bit'];
function gameExe(store: Store, game: Game): string | null {
  const override = store.setting(`${game.key}.exe`);
  if (override && existsSync(override)) return override;
  const names = game.procs.filter(x => x.endsWith('.exe'));
  for (const dir of appInstallDirs(store, game.appid)) {
    for (const sub of SUBDIRS) {
      for (const name of names) {
        const cand = join(dir, sub, name);
        if (existsSync(cand)) return cand;
      }
    }
  }
  return null;
}

function runDetached(cmd: string, args: string[]): void {
  spawn(cmd, args, { detached: true, stdio: 'ignore' }).unref();
}

function steamUri(appid: number, args?: string): string {
  return `steam://run/${appid}${args ? '//' + args : ''}`;
}

function openSteamUri(store: Store, appid: number, args?: string): void {
  if (!steamRoots(store).length) throw new Error('Steam was not found on this machine');
  const uri = steamUri(appid, args);
  if (p === 'win') runDetached('cmd', ['/c', 'start', '', uri]);
  else if (p === 'mac') runDetached('open', [uri]);
  else runDetached('xdg-open', [uri]);
}

function openFolder(path: string | null): void {
  if (!path || !existsSync(path)) throw new Error('folder not found — set the docs path in Settings');
  if (p === 'win') runDetached('explorer.exe', [path]);
  else if (p === 'mac') runDetached('open', [path]);
  else runDetached('xdg-open', [path]);
}

export type LaunchAction = { id: string; label: string; detail: string; available: boolean };
export type LaunchPlan = { kind: 'exe' | 'steam' | 'folder'; exe?: string; args?: string[]; appid?: number; steamArgs?: string; path?: string };

const EXTRAS: Record<string, { action: LaunchAction; plan: (store: Store, game: Game) => LaunchPlan }[]> = {
  hoi4: [{
    action: { id: 'debugger', label: 'Map editor / debugger', detail: 'HOI4 built-in debugger (the mode map editors like Iron Atlas drive)', available: false },
    plan: (store, game) => {
      const exe = gameExe(store, game);
      return exe ? { kind: 'exe', exe, args: ['-debugger'] } : { kind: 'steam', appid: game.appid, steamArgs: '-debugger' };
    }
  }],
};

/** All launch options for a game, with honest availability (this also feeds the UI menu). */
export function launchOptions(store: Store, game: Game): LaunchAction[] {
  const exe = gameExe(store, game);
  const ownedOnSteam = appInstallDirs(store, game.appid).length > 0;
  const hasSteam = steamRoots(store).length > 0;
  const docs = docsDir(store, game);
  const out: LaunchAction[] = [
    {
      id: 'game', label: `Launch ${game.name}`,
      detail: ownedOnSteam || exe ? 'starts the game the normal way' : `not found in Steam — install it or set ${game.key}.exe in Settings`,
      available: ownedOnSteam || !!exe
    },
    {
      id: 'launcher', label: 'Open Paradox Launcher',
      detail: hasSteam ? 'the launcher where you toggle mods (Steam tool)' : 'Steam not found',
      available: hasSteam
    },
    {
      id: 'docs', label: 'Open documents folder',
      detail: docs ?? 'documents folder not detected',
      available: !!docs
    },
    {
      id: 'moddir', label: 'Open mod folder',
      detail: docs ? join(docs, 'mod') : 'documents folder not detected',
      available: !!docs && existsSync(join(docs, 'mod'))
    }
  ];
  for (const ex of (EXTRAS[game.key] ?? [])) {
    const plan = ex.plan(store, game);
    const ok = plan.kind === 'exe' ? true : appInstallDirs(store, game.appid).length > 0;
    out.push({ ...ex.action, available: ok });
  }
  return out;
}

export function doLaunch(store: Store, game: Game, actionId: string): string {
  const opt = launchOptions(store, game).find(a => a.id === actionId);
  if (!opt) throw new Error(`unknown launch action "${actionId}"`);
  if (!opt.available) throw new Error(`${opt.label}: ${opt.detail}`);
  if (actionId === 'game') {
    const override = store.setting(`${game.key}.exe`);
    if (override && existsSync(override)) { // explicit user path always wins over steam://run
      runDetached(override, []);
      return `started ${override}`;
    }
    openSteamUri(store, game.appid);
    return `asked Steam to launch ${game.name}`;
  }
  if (actionId === 'launcher') { openSteamUri(store, LAUNCHER_APPID); return 'asked Steam to open the Paradox Launcher'; }
  if (actionId === 'docs') { openFolder(docsDir(store, game)); return 'opened documents folder'; }
  if (actionId === 'moddir') {
    const docs = docsDir(store, game);
    if (!docs) throw new Error('documents folder not detected');
    openFolder(join(docs, 'mod'));
    return 'opened mod folder';
  }
  for (const ex of (EXTRAS[game.key] ?? [])) {
    if (ex.action.id !== actionId) continue;
    const plan = ex.plan(store, game);
    if (plan.kind === 'exe') { runDetached(plan.exe!, plan.args ?? []); return `started ${plan.exe} ${plan.args?.join(' ') ?? ''}`.trim(); }
    openSteamUri(store, plan.appid!, plan.steamArgs);
    return `asked Steam to launch ${game.name} with ${plan.steamArgs}`;
  }
  throw new Error(`launch action "${actionId}" not implemented for ${game.name}`);
}
