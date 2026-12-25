import { writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Store } from './db.ts';
import { Core } from './core.ts';
import { Queue } from './download/queue.ts';
import { createApi } from './api.ts';
import { ensureDirs, openInBrowser, paths } from './platform.ts';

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
  if (process.env['SWM_NO_BROWSER'] !== '1') openInBrowser(url);
  else console.log(url);
});

process.on('SIGINT', () => { server.close(); process.exit(0); });
