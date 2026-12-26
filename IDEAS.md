# IDEAS.md — the parking lot

Where ideas go so they stop rattling around the project. Nothing here is a promise; the frozen scope lives in [PROPOSAL.md](PROPOSAL.md).

> **The "last idea" tally: six.** The user has declared "this is my last idea / last revision" six times through 2026-07-25. As of 2026-12-25 the count stands at six — and further late ideas keep arriving, so treat every future "last one" as the seventh.

## Decided — shipped / being built

Committed directions, already reflected in the proposal or the code.

- **Mirror-chain downloads as the default engine.** Skymods→ModsBase with keyless Steam Web API metadata; SteamCMD demoted to an option (it can't help Game Pass users). *Shipped in Wave 1.*
- **Apply = deploy folders, not content_load.json.** The Paradox launcher v2 rewrites `content_load.json` from its own `launcher-v2.sqlite` on every game start, so SWM drops mods into `Documents/.../<game>/mod/<id> <Name>` where the launcher scans them, then writes the game's own list file (`content_load.json` on V3, `dlc_load.json` + `swm_<id>.mod` descriptors on HOI4/EU4/Stellaris, `playsets.json` on EU5). *Shipped in Wave 1; see HARVEST-paradoxical-launcher.md.*
- **Launcher DB integration.** Flipping mods on/off directly in the launcher's playsets so the user never touches the launcher UI. *Shipped: apply syncs the pack into the active playset (`launcher-v2.sqlite`, `playsets.json` on EU5) with explicit Enable/Disable buttons as fallback; writes are best-effort and skipped when the launcher is busy.*
- **Settings panel.** *Shipped:* engine choice, Steam/exe/docs overrides, game versions, desktop shortcut, swm:// registration, cache sweep.
- **Userscript shim (V2).** Let power users hook SWM's internals with small scripts instead of forking the app. (The one-way *migration* from the old Tampermonkey export already shipped — plan + run endpoints, `src/migrate.ts`.)
- **Per-save profiles.** Mods attached to a specific save, not just globally per pack — save the save when you change the modlist. *Shipped — the Saves tab lists real save files read-only and assigns packs, with a name-match suggestion.*
- **Family view (V2+).** See and manage a partner's/kid's mod packs on the same machine without merging libraries. (Not to be confused with `src/family.ts`, which derives "mods made for this base mod".)
- **Cross-store identity (V2+).** One mod is one mod whether it came from Steam, Game Pass, or elsewhere; identity keyed by Workshop ID, not store.
- **Proton prefix discovery (Linux).** Find the right Proton prefix under `~/.steam/steam/steamapps/compatdata/` automatically instead of asking users to paste paths. *Shipped in code (`steam.ts` → `protonPrefix`, used by docs discovery); still unverified on a real Linux box.*

## V1 candidates

Cheap to add on top of Wave 1; not yet promised.

- **Update-check badges per pack.** "3 mods in this pack have newer versions" on the pack card. *Mostly shipped — the per-pack "Check updates" button and Audit exist; a badge on the pack card itself doesn't.*
- **Download cache with LRU eviction.** Mods shared across packs download once; a size-capped cache keeps disk use sane. *Partial: shared cache dirs exist and Settings has a manual "Sweep cache"; automatic size-based eviction doesn't.*
- **Refresh-on-reapply.** *Decided:* every deployed folder carries a `.swm-version` marker; apply re-copies only when it disagrees with the cached version, so updated mods refresh and untouched ones don't. Hand-editing a deployed folder is still unsupported — edit the cache copy or force.
- **Signed mirror link expiry.** Mirror links are valid ~1 hour; a long download queue can hit expired links mid-run. Needs automatic re-resolution of failed links rather than a dead error.

## V2+

Bigger, community-shaped, deliberately after V1 ships.

- **Community layer.** *Local half shipped:* community notes per mod ("load after X", "breaks with X") feed Auto-order and Deep scan, and ride along inside shared packs. The shared GitHub-hosted index — notes and pack browsing across users — is not built.
- **Crash analysis / culprit hunt.** *Shipped:* the Crash hunt button parses real crash/game logs from the game's documents folder and attributes suspect files to pack mods. Deeper signal mining (stack parsing, bisection) stays open.
- **More game adapters.** EU5, HOI4, EU4 and Stellaris shipped (Stellaris came early). Next on the roadmap: **CK3**. Each is mostly a new entry in `src/games/paradox.ts` plus a scheme module.

## Later / wild

Kept so they stop being "new" ideas.

- **Nexus Mods adapter.** Deliberately last — different auth, different legality, different mess.
- **Adapter SDK (V3).** Let other people write game adapters without touching core.
- **ModDB adapter.** Workshop-adjacent, but scraping and ToS need real thought first.
- **Cloud sync of packs (V3).** Sync pack state across machines; likely just syncing the `.swmpack` list, not files.
