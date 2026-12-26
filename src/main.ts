import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Store } from './db.ts';
import { Core } from './core.ts';
import { Queue } from './download/queue.ts';
import { createApi } from './api.ts';
import { ensureDirs, openAppWindow, openInBrowser, paths } from './platform.ts';
import { parseSwmUrl } from './swmpack.ts';

const ddIdx = process.argv.indexOf('--data-dir');
if (ddIdx >= 0 && process.argv[ddIdx + 1]) process.env['SWM_DATA_DIR'] = process.argv[ddIdx + 1]!;

// swm:// protocol handoff: Windows (or xdg) launches us with --open-uri <swm url>.
// If a server is already running, forward the URI to it and exit before booting ours.
const openIdx = process.argv.indexOf('--open-uri');
const handoffUri = openIdx >= 0 ? process.argv[openIdx + 1] : undefined;
if (handoffUri && parseSwmUrl(handoffUri)) {
  const live = liveApiInfo();
  if (!live) {
    console.log('SWM is not running — start it first, then click the link again.');
    process.exit(2);
  }
  const ok = await forwardTo(live, handoffUri).catch(() => false);
  console.log(ok ? `SWM: forwarded ${handoffUri}` : `SWM: server rejected ${handoffUri}`);
  process.exit(ok ? 0 : 1);
} else if (handoffUri) {
  console.log(`SWM: unrecognized link "${handoffUri}"`);
  process.exit(1);
}

function liveApiInfo(): { port: number; token: string } | null {
  try {
    const info = JSON.parse(readFileSync(paths.apiInfo(), 'utf8'));
    if (!info.port || !info.token) return null;
    return info;
  } catch { return null; }
}

// Double-clicking the launcher twice should open a window, not start a second server.
if (!handoffUri) {
  const live = liveApiInfo();
  if (live) {
    const up = await fetch(`http://127.0.0.1:${live.port}/api/ping`, { signal: AbortSignal.timeout(700) })
      .then(r => r.ok).catch(() => false);
    if (up) {
      const url = `http://127.0.0.1:${live.port}/#${live.token}`;
      if (process.env['SWM_NO_BROWSER'] === '1') console.log(`SWM already running: ${url}`);
      else { if (!openAppWindow(url)) openInBrowser(url); console.log('SWM is already running — opened a window for it.'); }
      process.exit(0);
    }
  }
}

async function forwardTo(live: { port: number; token: string }, uri: string): Promise<boolean> {
  const res = await fetch(`http://127.0.0.1:${live.port}/api/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-swm-token': live.token },
    body: JSON.stringify({ url: uri })
  });
  return res.ok;
}

ensureDirs();
const store = new Store(paths.db());
const core = new Core(store);
core.queue = new Queue(store);
const token = randomUUID();
const server = createApi(core, token);

server.listen(0, '127.0.0.1', () => {
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const url = `http://127.0.0.1:${port}/#${token}`;
  writeFileSync(paths.apiInfo(), JSON.stringify({ port, token, started: new Date().toISOString() }, null, 2));
  console.log(`SWM listening on http://127.0.0.1:${port}  (api info: ${paths.apiInfo()})`);
  if (process.env['SWM_NO_BROWSER'] !== '1') { if (!openAppWindow(url)) openInBrowser(url); }
  else console.log(url);
});

process.on('SIGINT', () => { server.close(); process.exit(0); });
