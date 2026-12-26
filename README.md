# Steam Workshop Manager (SWM)

A standalone mod manager for Steam Workshop games — **Victoria 3, Europa Universalis V, Hearts of Iron IV, Europa Universalis IV, and Stellaris** on Windows (the code is cross-platform; Linux/macOS are untested).
It downloads mods through a mirror chain, keeps them in version-pinned **packs** (mod lists frozen at exact versions), applies packs so the Paradox launcher and the game itself see them, and shares packs as ID lists — never as mod files.

Born from a simple frustration: managing dozens of Workshop mods for a Game Pass copy of Victoria 3 by hand is miserable. SteamCMD can't help if you don't own the game on Steam. So this tool uses the keyless Steam Web API plus a Skymods→ModsBase mirror chain to fetch mods directly, and deploys them where the launcher actually looks.

The full vision, scope, and reasoning live in [PROPOSAL.md](PROPOSAL.md) (final, frozen — it describes Wave-1; the app has grown past it). The competitor teardown that shaped the apply strategy is in [HARVEST-paradoxical-launcher.md](HARVEST-paradoxical-launcher.md).

## How to run

Requires Node.js 26+ (`package.json` engines pin) — it runs TypeScript natively, no build step.

```
npm install
npm start        # runs: node src/main.ts
```

The app prints its local URL and opens a window. Or double-click **`SWM.cmd`** — the desktop launcher (it sets `SWM_DATA_DIR` to `dev-data\` next to the repo, keeping launch-mode data separate).

State lives in the OS data dir (`%APPDATA%\swm` on Windows; override with the `SWM_DATA_DIR` env var or `--data-dir`). Type checking: `npm run check`.

## Desktop app mode

SWM runs as a local server + web UI, but it behaves like a desktop app:

- `SWM.cmd` starts the server and opens an **Edge/Chrome `--app` window** (no tabs, own taskbar entry); falls back to the normal browser.
- **Settings → Create desktop shortcut** puts a "Steam Workshop Manager" shortcut on your Desktop.
- **Already-running guard:** double-clicking the launcher again doesn't start a second server — it opens a window on the one already running.

## Games

Five adapters in `src/games/`, each declaring its appid, documents folder, and enablement scheme:

| Game | Appid | How mods get enabled |
|---|---|---|
| Victoria 3 | 529340 | deploy folders + rewrite `content_load.json` |
| Europa Universalis V | 3450310 | deploy folders + `playsets.json` |
| Hearts of Iron IV | 394360 | deploy folders + `dlc_load.json` with `swm_<id>.mod` descriptors |
| Europa Universalis IV | 236850 | same classic `dlc_load.json` scheme |
| Stellaris | 281990 | same classic `dlc_load.json` scheme |

Applying a pack deploys mods into `Documents/Paradox Interactive/<game>/mod/<id> <Name>` folders, because the Paradox launcher rewrites its mod list from its own database on every game start. Writing the list file alone is a trap; deploying folders is what survives. Apply also best-effort flips the pack's mods on in the launcher's active playset (`launcher-v2.sqlite`, or `playsets.json` on EU5), with explicit **Enable/Disable in launcher** buttons as fallback. One-click **Apply** per game, version marker files, and a `.swm-prev` backup of every list file it rewrites.

## What works today

- **Download engine with mirror chain (default).** Mods resolve via Steam Web API metadata, then download from Skymods with a ModsBase fallback (system curl — Cloudflare blocks Node's TLS stack). SteamCMD is selectable in Settings, but it only helps if you own the game on Steam — useless for Game Pass users, which is the whole point of this app. Mods already downloaded by Steam are adopted instead of refetched. Any zip URL works as a manual mod source.
- **Packs: create, import, apply.** Paste a Workshop URL — a single mod, a collection/list, or an `swm://` link — and it imports. Per-mod **pin** freezes a pack at the mod's current Workshop version; packs carry load order and per-mod notes.
- **In-app Browse tab.** Native Workshop search per game with five sorts (trending, top rated, newest, recently updated, most subscribed), pagination, and rich detail pages — screenshots, videos, description, recent comments. Cards show **version badges**: the mod's claimed game version (mined from title/description) compared to the game version set in Settings — green "fits your game", red "older than your X".
- **Pack tools, one button each:**
  - **Download** — queue the pack through the mirror engine.
  - **Check updates** — fresh Workshop timestamps vs what the pack pins; record and flag newer versions.
  - **Audit** — per-mod ✓/⚠/✗ from version claims, metadata, staleness, and problem chatter in the last comments, compared to the game version in Settings.
  - **Auto-order** — mines "requires / after / patch" claims out of mod descriptions, topologically rewrites the pack's load order, and reports cycles and missing dependencies.
  - **Deep scan** — compares real downloaded folders: duplicated file paths (shadowing), "this merge mod already includes that" redundancy, and break-pairs from notes.
  - **Compat patch** — see below.
  - **Crash hunt** — parses the game's crash/game logs from the documents folder and attributes suspect files back to pack mods.
  - **Notes** — community notes per mod; quick text like `load after X` / `breaks with X` is parsed against library titles. `load after` feeds Auto-order, `breaks with` feeds Deep scan.
  - **Successor finder** — for any flagged mod, searches the Workshop for re-uploads/continuations (title match, "successor of" claims, same author, version claims, freshness) and scores the candidates.
  - **Share as mod** — see below.
- **Compat patch.** When two mods ship the same relative file path, the game silently drops all but the last — whole sections of mods vanish. The button merges the shadowed copies (unique entries from every mod, the load-order winner for shared keys) into a local patch mod added to the pack **last**, with a `COMPAT-REPORT.md` alongside. Genuinely clashing keys are reported for human hands, not guessed at; binaries are listed as skipped.
- **Share as mod (pack carried by a real Workshop mod).** Builds a harmless glue mod containing `swmpack.json` (mods, order, pins, notes) plus a `.mod` descriptor and a README with the Workshop links. Upload it, zip it, or download the generated zip; anyone with SWM pastes its link and presses **as pack** on the library row — the full pack rebuilds, notes included. Local-only mods are listed but never shared.
- **Launch menu per game.** Launch the game (via `steam://run` when owned, or the configured exe path for Game Pass installs), open the Paradox Launcher, open the documents/mod folders — plus HOI4's built-in **map editor / debugger** (`-debugger`).
- **Saves tab.** Lists each game's real save files (read-only) from its `save games` folder; tie any save to a pack so "continue this save" means "use these mods". A name heuristic suggests a matching pack.
- **Sharing primitives.** `.swmpack` files and `swm://` links carry mod IDs and pinned versions only. `swm://` protocol registration is opt-in in Settings (Windows, HKCU, reversible); clicking a link while SWM runs forwards it to the live server.
- **Migration from the userscript.** Import the JSON export of the old Tampermonkey downloader (`extension/swm-capture.user.js`): mods become library entries, saved lists become packs.
- **Settings panel.** Engine choice, Steam/exe/docs path overrides, game versions (they power the badges and audit), desktop shortcut, `swm://` registration, cache sweep (stale versions, staging leftovers, orphaned dirs).
- **Browser UI shell.** A local web front-end (`web/`) talks to the Node core (`src/`) over a token-guarded loopback API.

## Layout

```
src/
  main.ts        app entry / server / already-running guard
  core.ts        orchestration (apply, tools, sharing)
  api.ts         HTTP API + static UI serving (token-guarded loopback)
  db.ts          store on node:sqlite (zero-dependency SQLite)
  platform.ts    OS paths, data dir, app-window opening
  steam.ts       Steam root/appmanifest discovery, Proton prefixes
  protocol.ts    swm:// registration (Windows, reversible)
  browse.ts      Workshop SPA browse + comments + item media
  workshop.ts    URL import + keyless Steam Web API details
  audit.ts       per-mod health signals
  order.ts       dependency mining + topological sort
  conflicts.ts   file-overlap scan (deep scan)
  redundancy.ts  bundle-claims detection
  compat.ts      shadowing merge → patch mod
  crash.ts       crash/game log culprit attribution
  notes.ts       community notes store + quick-text parsing
  successors.ts  successor candidate search + scoring
  profiles.ts    save listing + per-save pack assignments
  packmod.ts     share-as-mod build + manifest read-back
  swmpack.ts     .swmpack / swm:// read/write
  migrate.ts     store migrations + userscript export migration
  family.ts      "made for base mod" derivation
  download/      queue, http/curl, mirror chain, steamcmd, install
  games/         adapters: paradox.ts (registry), dlcload.ts, playsets.ts, launcher.ts
web/             front-end (index.html, app.js, style.css)
extension/       legacy Tampermonkey capture userscript
SWM.cmd          desktop launcher
```

## Not yet built (honest list)

- CK3 adapter (roadmap's remaining classic game)
- The shared community index for notes (notes are local today; the pack format already carries them)
- Linux/macOS testing (day-one discipline is followed in code, but not verified)
- Anything resembling an installer — right now this is a `npm start` app with a shortcut maker
- Auto re-resolution of expired mirror links mid-download (long queues can still hit them)

## Related docs

- [PROPOSAL.md](PROPOSAL.md) — the frozen project proposal (problem, design, roadmap, legal posture)
- [HARVEST-paradoxical-launcher.md](HARVEST-paradoxical-launcher.md) — teardown of the Paradoxical Launcher
- [IDEAS.md](IDEAS.md) — the parking lot of ideas, decided and undecided

## License & disclaimer

MIT licensed — see `package.json`.

This project is **not affiliated with, endorsed by, or connected to Valve Corporation or Paradox Interactive**. Steam, Steam Workshop, and the named games are trademarks of their respective owners.

Mod downloads here are for **personal use only**. Packs share mod IDs and versions, never mod files — redistributing other people's mod files is the hard line this project will not cross. Respect each mod author's license terms and the Steam Subscriber Agreement.
