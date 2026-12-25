# IDEAS.md — the parking lot

Where ideas go so they stop rattling around the project. Nothing here is a promise; the frozen scope lives in [PROPOSAL.md](PROPOSAL.md).

> **The "last idea" tally: six.** The user has declared "this is my last idea / last revision" six times through 2026-07-25. As of 2026-12-25 the count stands at six — and further late ideas keep arriving, so treat every future "last one" as the seventh.

## Decided — shipped / being built

Committed directions, already reflected in the proposal or the code.

- **Mirror-chain downloads as the default engine.** Skymods→ModsBase with keyless Steam Web API metadata; SteamCMD demoted to an option (it can't help Game Pass users). *Shipped in Wave 1.*
- **Apply = deploy folders, not content_load.json.** The Paradox launcher v2 rewrites `content_load.json` from its own `launcher-v2.sqlite` on every game start, so SWM drops mods into `Documents/.../Victoria 3/mod/<id> <Name>` where the launcher scans them. *Shipped in Wave 1; see HARVEST-paradoxical-launcher.md.*
- **Userscript shim (V2).** Let power users hook SWM's internals with small scripts instead of forking the app.
- **Per-save profiles (V2).** Mods attached to a specific save, not just globally per pack — save the save when you change the modlist.
- **Family view (V2+).** See and manage a partner's/kid's mod packs on the same machine without merging libraries.
- **Cross-store identity (V2+).** One mod is one mod whether it came from Steam, Game Pass, or elsewhere; identity keyed by Workshop ID, not store.
- **Proton prefix discovery (Linux).** Find the right Proton prefix under `~/.steam/steam/steamapps/compatdata/` automatically instead of asking users to paste paths.

## V1 candidates

Cheap to add on top of Wave 1; not yet promised.

- **Launcher DB integration.** Flip mods on/off directly in the launcher's `launcher-v2.sqlite` playsets, so the user never has to touch the launcher UI at all. Powerful, but it means writing to someone else's database — needs careful backup/undo.
- **Update-check badges per pack.** "3 mods in this pack have newer versions" on the pack card; the proposal's health audit in miniature.
- **Settings panel.** Engine choice, paths, download concurrency — currently all defaults or code edits.
- **Download cache with LRU eviction.** Mods shared across packs download once; a size-capped cache keeps disk use sane.
- **Refresh-on-reapply (open question).** v1 apply skips re-copying a mod folder that already exists. What happens when a mod was updated in place or edited by hand? Options: always re-copy, hash-compare, or a "repair" button. Undecided.
- **Signed mirror link expiry.** Mirror links are valid ~1 hour; a long download queue can hit expired links mid-run. Needs automatic re-resolution of failed links rather than a dead error.

## V2+

Bigger, community-shaped, deliberately after V1 ships.

- **Community layer.** Shared notes on mods and packs, and pack browsing via one small GitHub-hosted index file — no server infrastructure.
- **Crash analysis / culprit hunt.** Parse crash logs and mod conflicts, point at the likely offender instead of shrugging.
- **More game adapters.** Order from the roadmap: EU5 → HOI4 → EU4 → CK3. Each is mostly a new file in `src/games/`.

## Later / wild

Kept so they stop being "new" ideas.

- **Nexus Mods adapter.** Deliberately last — different auth, different legality, different mess.
- **Adapter SDK (V3).** Let other people write game adapters without touching core.
- **ModDB adapter.** Workshop-adjacent, but scraping and ToS need real thought first.
- **Cloud sync of packs (V3).** Sync pack state across machines; likely just syncing the `.swmpack` list, not files.
