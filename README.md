# Steam Workshop Manager (SWM)

A standalone mod manager for Steam Workshop games, starting with **Victoria 3** on Windows.
It downloads mods through a mirror chain, keeps them in version-pinned **packs** (mod lists frozen at exact versions), applies packs so the Paradox launcher sees them, and shares packs as ID lists — never as mod files.

Born from a simple frustration: managing dozens of Workshop mods for a Game Pass copy of Victoria 3 by hand is miserable. SteamCMD can't help if you don't own the game on Steam. So this tool uses the keyless Steam Web API plus a Skymods→ModsBase mirror chain to fetch mods directly, and deploys them where the launcher actually looks.

The full vision, scope, and reasoning live in [PROPOSAL.md](PROPOSAL.md) (final, frozen). The competitor teardown that shaped the apply strategy is in [HARVEST-paradoxical-launcher.md](HARVEST-paradoxical-launcher.md).

## What works today (Wave-1 status)

- **Download engine with mirror chain (default).** Mods resolve via Steam Web API metadata, then download from Skymods with a ModsBase fallback. SteamCMD is selectable too, but it only helps if you own the game on Steam — useless for Game Pass users, which is the whole point of this app.
- **Packs: create, import, apply (Victoria 3).** Paste a Workshop URL — a single mod or a collection/list — and it imports. Applying a pack deploys mods into `Documents/Paradox Interactive/Victoria 3/mod/<id> <Name>` folders, because the Paradox launcher rewrites `content_load.json` from its own database on every game start. Writing that file alone is a trap; deploying folders is what survives.
- **In-app Browse tab.** Native search of the Workshop with sorts, plus detail pages with screenshots and comments.
- **Sharing primitives.** `.swmpack` files and `swm://` links carry mod IDs and pinned versions only.
- **Browser UI shell.** A local web front-end (`web/`) talks to the Node core (`src/`).

## How to run

Requires Node.js 26 or newer (per `package.json` engines) — it runs TypeScript directly, no build step.

```
npm install
npm start        # runs: node src/main.ts
```

Then open the local page the app prints. Type checking: `npm run check`.

## Layout

```
src/
  main.ts        app entry / server
  core.ts        orchestration
  api.ts         Steam Web API client (keyless)
  workshop.ts    URL import, mod/collection resolution
  browse.ts      in-app Browse search + detail data
  db.ts          local state store
  swmpack.ts     .swmpack read/write
  platform.ts    OS paths (no registry, no hardcoded paths)
  migrate.ts     store migrations
  download/      queue, http/curl, mirror chain, steamcmd, install
  games/         game adapters (victoria3.ts is the only one)
web/             front-end (index.html, app.js, style.css)
```

## Not yet built (honest list)

- Update audits and "what changed between pack revisions"
- Load-order fine-tuning UI beyond what the folders give
- Description mining (compat warnings hidden in mod text)
- Community notes, the shared index, crash/culprit analysis
- Linux packaging (day-one discipline is followed in code, but not tested yet)
- EU5 / HOI4 / EU4 / CK3 adapters (roadmap order: EU5 → HOI4 → EU4 → CK3)
- Settings panel, cache management, per-save profiles
- Anything resembling an installer — right now this is a hobbyist's `npm start` app

## Related docs

- [PROPOSAL.md](PROPOSAL.md) — the frozen project proposal (problem, design, roadmap, legal posture)
- [HARVEST-paradoxical-launcher.md](HARVEST-paradoxical-launcher.md) — teardown of the Paradoxical Launcher
- [IDEAS.md](IDEAS.md) — the parking lot of ideas, decided and undecided

## License & disclaimer

MIT licensed — see `package.json`.

This project is **not affiliated with, endorsed by, or connected to Valve Corporation or Paradox Interactive**. Steam, Steam Workshop, and Victoria 3 are trademarks of their respective owners.

Mod downloads here are for **personal use only**. Packs share mod IDs and versions, never mod files — redistributing other people's mod files is the hard line this project will not cross. Respect each mod author's license terms and the Steam Subscriber Agreement.
