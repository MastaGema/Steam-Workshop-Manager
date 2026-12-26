// Isolated SWM test runner. Never touches the real library or game docs.
// usage: node run-isolated.ts <test.ts> [--snapshot] [--keep]
//   --snapshot  copy the live dev-data DB (read-only backup) + notes/saves into the sandbox
//   --keep      leave the sandbox dir on disk for inspection (default: delete it)
// Test file convention: export default async function ({ core, store, paths, tmp, repo, setDocs }) { ... }
import { existsSync, mkdirSync, rmSync, copyFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const args = process.argv.slice(2);
const testArg = args.find(a => !a.startsWith('--'));
const snapshot = args.includes('--snapshot');
const keep = args.includes('--keep');
if (!testArg) {
  console.error('usage: node run-isolated.ts <test.ts> [--snapshot] [--keep]');
  process.exit(1);
}

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..', '..', '..', '..');
const testPath = resolve(testArg);
if (!existsSync(testPath)) { console.error('test file not found: ' + testPath); process.exit(1); }

const tmp = join(repo, 'dev-data', 'iso-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
mkdirSync(tmp, { recursive: true });

if (snapshot) {
  const live = join(repo, 'dev-data', 'swm.db');
  if (!existsSync(live)) { console.error('--snapshot: no live DB at ' + live); process.exit(1); }
  let backedUp = false;
  let src: DatabaseSync | null = null;
  try {
    src = new DatabaseSync(live, { readOnly: true });
    await src.backup(join(tmp, 'swm.db'));
    backedUp = true;
  } catch { /* fall back to a raw trio copy below */ }
  finally { try { src?.close(); } catch { /* already closed */ } }
  if (!backedUp) {
    for (const suf of ['', '-wal', '-shm']) {
      const f = live + suf;
      if (existsSync(f)) copyFileSync(f, join(tmp, 'swm.db' + suf));
    }
  }
  for (const f of ['notes.json', 'saves.json']) {
    const p = join(repo, 'dev-data', f);
    if (existsSync(p)) copyFileSync(p, join(tmp, f));
  }
}

// Set env BEFORE importing app modules; dataDir() reads it at call time.
process.env['SWM_DATA_DIR'] = tmp;
process.env['SWM_NO_BROWSER'] = '1';

const { Store } = await import(pathToFileURL(join(repo, 'src', 'db.ts')).href);
const { Core } = await import(pathToFileURL(join(repo, 'src', 'core.ts')).href);
const { paths, ensureDirs } = await import(pathToFileURL(join(repo, 'src', 'platform.ts')).href);
ensureDirs();

const store = new Store(paths.db());
const core = new Core(store);
const ctx = {
  core, store, paths, tmp, repo,
  setDocs: (gameKey: string, dir: string) => store.setSetting(gameKey + '.docs', dir),
};

let failed = false;
try {
  const mod = await import(pathToFileURL(testPath).href);
  if (typeof mod.default !== 'function') throw new Error('test file must export default async function(ctx)');
  await mod.default(ctx);
  console.log('PASS ' + testPath);
} catch (e) {
  failed = true;
  console.error('FAIL ' + testPath + ': ' + (e instanceof Error ? (e.stack ?? e.message) : String(e)));
} finally {
  // Store has no close(); close the private handle so Windows releases the file locks.
  try { (store as any).db?.close?.(); } catch { /* already closed */ }
  if (keep) console.log('kept sandbox: ' + tmp);
  else {
    try { rmSync(tmp, { recursive: true, force: true }); }
    catch (e) { console.error('cleanup left ' + tmp + ' (' + (e instanceof Error ? e.message : e) + ') — safe to delete manually'); }
  }
}
process.exit(failed ? 1 : 0);