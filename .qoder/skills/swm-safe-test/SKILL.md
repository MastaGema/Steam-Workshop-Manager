---
name: swm-safe-test
description: Run Steam Workshop Manager (SWM) feature tests in a throwaway sandbox so they never touch the real mod library or live game documents. Use whenever testing apply/enable/disable, compat-patch generation, pack import, launch planning, or any code that writes to game docs or the SQLite library — especially EU4, which has 35 live enabled mods. Provides an isolated runner, a read-only DB snapshot option, and a fake-docs recipe.
---

# SWM Safe Test

## Hard rules

- NEVER run apply / enable / disable / launch against the real game documents. The user's EU4 docs hold 35 live enabled mods; corrupting them is unrecoverable without a backup.
- ALWAYS run feature tests through `scripts/run-isolated.ts`. It points `SWM_DATA_DIR` at a fresh `dev-data/iso-*` sandbox and deletes it afterwards.
- The real library DB is only ever opened READ-ONLY, via `--snapshot` (a backup copy into the sandbox). Never write to `dev-data/swm.db` directly from a test.
- Registry writes and real downloads stay opt-in; a sandbox test must not trigger them.

## Run a test

Node is not on PATH on this machine — export it in the same Bash call:

```bash
export PATH="/c/Users/MastaGema/Tools/node:$PATH"
node "C:/Users/MastaGema/Skymods-mods-manager/.qoder/skills/swm-safe-test/scripts/run-isolated.ts" <test.ts> [--snapshot] [--keep]
```

- `--snapshot` seeds the sandbox with a WAL-safe copy of the live library (mods/packs/settings) plus `notes.json`/`saves.json`. Use it when a test needs realistic data. Without it the sandbox starts empty.
- `--keep` leaves the sandbox dir for inspection; otherwise it is removed. A crash may leave an `iso-*` dir — those are scratch and safe to delete.
- Exit code 0 = PASS, 1 = FAIL. The runner prints one concise line plus the error stack on failure.

## Test file convention

A test is a `.ts` file with a default async function receiving the sandbox context:

```ts
import assert from 'node:assert/strict';
export default async function ({ core, store, paths, tmp, repo, setDocs }) {
  assert.equal(paths.root(), tmp);                 // T1: isolation holds
  store.setSetting('probe', 'ok');
  assert.equal(store.setting('probe'), 'ok');      // T2: settings roundtrip
}
```

`ctx` = `{ core, store, paths, tmp, repo, setDocs }`. `setDocs(gameKey, dir)` writes the `<gameKey>.docs` override so adapters read fake documents instead of the real ones. Name assertions T1..Tn and keep each test focused on one feature.

## Fake EU4 documents (never the real ones)

Point EU4 at a sandbox docs dir, then create a minimal mod the adapter can see. Check `src/games/dlcload.ts` for the exact descriptor fields it reads; the shape below is the common Paradox layout:

```ts
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export default async function ({ store, tmp, setDocs }) {
  const docs = join(tmp, 'fake-eu4-docs');
  const modDir = join(docs, 'mod', 'fake-mod');
  mkdirSync(modDir, { recursive: true });
  writeFileSync(join(docs, 'mod', 'fake-mod.mod'),
    'name="Fake Mod"\npath="mod/fake-mod"\n');
  writeFileSync(join(modDir, 'descriptor.mod'),
    'name="Fake Mod"\n');
  setDocs('eu4', docs);                            // adapter now reads fake docs
  // ... exercise core.apply / compat / launch against this sandbox only
}
```

## Gotchas (already handled in the runner — do not "simplify" them away)

- `Store` has NO `close()`. The runner closes the private handle via `(store as any).db.close()` before deleting the sandbox; on Windows an open SQLite handle locks the files and `rmSync` fails with EBUSY.
- `dataDir()` reads `process.env.SWM_DATA_DIR` at CALL time, so the env must be set before importing app modules (the runner does this).
- `--snapshot` uses `node:sqlite` `DatabaseSync(src,{readOnly:true}).backup(dest)` (WAL-safe, Node ≥23.8). If unavailable it falls back to copying the `swm.db` + `-wal` + `-shm` trio.
- Library tables: `settings, mods, packs, pack_mods, queue, cache, mod_notes, mod_files`. Query them with `node:sqlite` on `paths.db()` inside a test when you need row counts.
- `Core` is constructed as `new Core(store)`; `ensureDirs()` creates instances/cache/trash/tools under the sandbox root.

## Resources

- `scripts/run-isolated.ts` — the sandbox runner. Run it; do not rewrite it per test.