# Steam Workshop Manager — Project Proposal

*A standalone mod manager for Steam Workshop games that does what the Workshop never has: version-pinned modpacks, one-click installs, silent-update audits, and mod sharing that actually keeps working.*

> Status: Proposal — concept finalized 2026-12-25 · Implementation: not started
> License: MIT · Not affiliated with Valve or Paradox Interactive.
> Predecessor: [steam-workshop-manager-downloader](https://github.com/MastaGema/steam-workshop-manager-downloader) — a Tampermonkey userscript (v6.4) whose battle-tested Steam/skymods.io plumbing is ported, not rewritten.

---

## 1. The Problem

Steam's subscribe-and-play flow works fine for *having a mod*. It fails at *managing a loadout*:

- **Collections are write-once.** Every Workshop game has collections; almost nobody maintains them (RimWorld's community is the famous exception). No load order, no versioning, no compatibility data, no update discipline. A collection shared a year ago is stale today.
- **The gold standard exists — in someone else's ecosystem.** Minecraft has had it for a decade: you click *SkyFactory 4*, not a version list — the pack is the unit, and the right versions are the pack's invisible problem — wait five minutes, play. No Steam Workshop game has an equivalent.
- **Game updates silently break mods.** When a patch lands, a dozen mods quietly go stale. Learning *which* ones means reading through each mod's comment section by hand.
- **Switching loadouts is annoying.** Re-enabling a different set by hand in a launcher, every time. Doable, tedious, error-prone.
- **A browser can track but can't act.** Userscripts manage wishlists beautifully and cannot extract a single zip. Everything local needs an application.

## 2. The Solution

**Steam Workshop Manager (SWM)** — one desktop app that owns the entire workflow after *and mostly before* the click: it replaces day-to-day Workshop browsing with its own mod browser, downloads mods through official channels, keeps version-pinned packs healthy, and applies them to the game automatically. The Steam Workshop site itself is only for entertainment — browsing Steam's site is no longer required to manage mods.

**The five-minute rule** is the product spec and the release test: *a stranger clicks a modpack by name — game version, mod versions, and order are the pack's problem, not theirs — and is playing within five minutes, without opening a forum, a folder, or this document.* Any step that breaks the sentence is a bug.

### Two surfaces, one brain

| Surface | Role | When |
|---|---|---|
| **SWM app** | Everything: browse, download, library, packs, audit, install, apply | v1 |
| **SWM extension** | Three buttons on Steam pages: *add this mod*, *import this collection*, and an app-online dot | v1.1 (optional — paste-a-Workshop-link into the app works from day one) |

### The mod browser, ours

A native UI over Steam's structured, keyless batch API — not an embedded copy of the Workshop site. It shows everything a mod page shows, better placed:

- Full description, tags, stats, author — the data the API already returns
- Screenshot galleries used as mod-card art, playable in-app videos
- Comments, most-voted first, fetched on demand and cached — the human layer of Steam, readable without leaving the app
- Search sorted the way people actually browse: top rated, most subscribed, last 30 days, updated recently — plus two sorts only this app can offer: **updated since your last game patch** and **part of this mod's family**

### Library ⊃ Packs, instance-isolated

- **Library** — every mod you ever track: source, versions, state. A mod's files are stored exactly once, no matter how many packs use it.
- **Packs** — named subsets of the library. Each pack is a self-contained folder (own order file, own pin record, own notes) in the spirit of MultiMC/Prism instances: packs never mutate each other.
- **Packs are made, not hunted.** The app opens on *your* packs. Creation is the front door: add mods while browsing (extension, paste-link, or in-app), then one click to download and apply. Sharing is the afterthought that works: export is a single button on a pack you just finished.

### Downloads: official first, complete second

Priority chain, all local under your own account and rights:

1. **SteamCMD** — Valve's own tool, fetched or auto-detected on first run, never bundled into the installer. Parallel, resumable, verified.
2. **Already-downloaded detection** — content sitting in your local Steam library is used directly.
3. **Community mirror adapters (Skymods.io / ModsBase)** — driven by Playwright with a persistent profile. This source exists for the two things Steam *cannot* do: **fetch historical versions** of a mod and **fetch mods Steam no longer serves**. Cloudflare challenges pop a real window when — not if — a human click is needed. Plain and true: if you want the complete history of a Workshop game's mods, mirrors are where it lives.
4. **Manual** — URL or local zip, always available.

### Version-pinned packs — the feature nobody else has

The Workshop serves only each mod's *current* file. SWM packs record a **lockfile**: game version + exact mod versions + date, updated whenever you resolve the pack. Publishing a pack pins it; "snapshot" is just a named lockfile. When a mirror has older files, pinned packs become *reproducible across years* — a Victoria 3 pack tuned for 1.14 installs on your machine in 2028, at 1.14 versions, in order. No Workshop-based tool has ever offered this, because no Workshop-based tool has a version archive. That is the headline.

### One-click health audit

When the game updates, SWM audits every pack and rates each mod:

- Mod last-updated vs. game patch date (from the batched API — no per-mod scraping)
- Version markers in titles, tags, descriptions
- Recent comments scanned for the phrases authors actually use: *"updated for 1.16"*, *"broken since"*, *"use X instead"*, *"discontinued"*
- Description mining (below)
- File-level staleness read from the mod's own files — still pointing at files the game moved or renamed, or referencing objects that no longer exist

Result: `✓ current` / `⚠ author-claimed, unverified` / `✗ likely broken` / `→ replaced by X` with a **one-click successor swap**. One **Fix pack** button queues everything needed to make the pack current.

### Description mining — the Workshop's hidden database

Authors document everything in their descriptions: compat patches declare which two mods they bridge, merge mods list what they bundle, conflicts get named in prose. The batched API already returns descriptions — for your library, mining is text parsing, not scraping. From one graph, three UI features:

- **Family view** — click a big base mod → *"27 mods made for this"* (patches, addons, submods), each badged with compatibility for your build
- **Redundancy check** — *"mods A and B are already included inside merge mod C — remove 2"*
- **Conflict warnings** — *"this mod's page says it breaks with X. X is in this pack."* Shown before you launch, not after a crash

### Load order, honestly

- Manual ordering always wins; drag, pin, group
- Automatic ordering from Workshop-declared requirements, your pins, and description signals — solved as weighted preferences with a **confidence preview** that shows why each mod moved (frameworks land first without guessing)
- Per-pack order files travel with shared packs
- EU5's native automatic sorting is respected where it exists
- A first file-level conflict pass — silent reverts, duplicate event IDs, moved/missing files — ships in v1; the full same-file-overlap solver (the hard, research-grade kind) is explicitly later, not faked now

### Community notes — yours first, then everyone's

Mod pages carry a structured note layer: *"must load after X"*, *"not compatible with Y"*, *"fine on 1.16"*, tagged by who said it (author notes marked as official) and the game version it was said about. **v1:** notes are personal and local — the format and UI are complete. **v2:** notes can be shared via the community index, so the knowledge one user records appears in another's app next to the mod it describes.

### Sharing — packs are lists, never files

`.swmpack` contains workshop IDs, pinned versions, order, and pack notes. Nothing else:

- Nobody redistributes mod content — every file is downloaded by each user through their own account, from sources their own machine can reach
- **Local-only mods are flagged, never silently dropped** — if your pack contains a mod added by hand, the export says *"2 mods are author-only"* and the importer sees exactly what they'll miss
- Import is one click from a file, a paste, or a `swm://` link

### The community index (v2, deliberately tiny)

One file on GitHub — a public list of community packs and shared notes. No servers, no accounts, no backend: adding to it is a pull request, and every app copy reads it. It turns file-based sharing into *discovery* ("browse Victoria 3 packs by the community, click install") and carries the shared-notes feature. It stays optional forever: the app is fully complete without anyone else.

## 3. What This Unlocks

**For a player:** build a pack once; keep it healthy with one button; switch loadouts without touching files; install any community pack in five minutes.

**For a pack author:** publish a loadout that reproduces exactly — pinned versions included — which Steam Collections have never been able to promise.

**For the ecosystem:** it is Wabbajack's automation, CurseForge/Modrinth's pack model, and CKAN's dependency discipline, built for Steam Workshop games — the ecosystems that already proved what users want (a click, a wait, a working game) and where nobody has built it. This project copies no content and no users; it copies *ten years of validated behavior*.

**For developers:** MIT, a documented local API that needs no registration, and an ideas backlog open to anyone. Automate it, script it, build a bot on it.

## 4. What This Deliberately Is Not (Non-Goals)

- **Not a launcher replacement.** You launch the game the way you always do; SWM manages mods, then gets out of the way.
- **Not a mod host.** No mod files in any repo, server, or pack. IDs and metadata only.
- **Not your Steam account.** Credentials are never stored or entered; gated content is skipped and explained, never bypassed.
- **Not a Cloudflare adversary.** Challenges are solved by a human click in a visible window — the same policy any browser follows.
- **Not a Steam Community clone.** Comments are read on demand for the mod you opened; forums, profiles, and feeds stay where they belong.

## 5. Roadmap

### V1 — Victoria 3, complete (three waves, one destination)

*Wave 1 — the spine:* app foundation (Node/TypeScript, SQLite, localhost API with session token, platform layer designed cross-platform from line one) · SteamCMD engine + queue (persisted, deduped, resumable) · library ⊃ packs with instance folders · Victoria 3 install adapter (verified `content_load.json`), files-only and auto-apply modes, game-running guard · in-app mod browser with real sorts + rich mod pages (description, tags, screenshots, videos, comments) · `.swmpack` v1 with pins, snapshots, local-only flagging · `swm://` · Tampermonkey-export migration · zip cache with trash-based deletion

*Wave 2 — the brain:* update audit + badges + Fix-pack (incl. file-level staleness: moved/missing files, silent reverts, duplicate event IDs) · description mining at library scope → family view, redundancy check, conflict warnings · mirror adapter (Playwright persistent profile) unlocking historical-version retrieval and deleted-mod fetch · load-order engine (weighted preference solver + confidence preview; required-items + pins + presets + description signals) · personal community notes

*Wave 3 — the edges:* DLC check via `game_data.json` · i18n skeleton · packaged Windows release on GitHub

*v1.1 — optional:* MV3 capture extension (three buttons), once the local API freezes.

### V2 — the community and the family of games

EU5 adapter · shared notes + community index file · broad/incremental Workshop scanning with the same mining · **alternative finder** ("mods doing the same thing, ranked newer/more-subscribed") · HOI4, EU4, CK3 adapters · per-save pack profiles · userscript shim · crash analysis + culprit hunt

### V3 — the platform

Adapter kit + docs so outsiders add games — the honest route to **"all Steam Workshop games"** (every record is keyed by `appid + publishedfileid`; launchers' quirks live behind adapters, never in the database) · Stellaris/Imperator and beyond · ModDB source, if a fair path exists · library sync across machines · Linux release (code cross-platform from v1; ships once tested on real setups)

### Later, question-marked

macOS · same-file-overlap conflict solver · skymods.io hosting the index natively · **Nexus Mods adapter — kept, deliberately last**: for the target games the audience lives on Steam (mirrored by Skymods), and the same mod often sits on Steam *and* Nexus *and* Paradox Mods at once — "these three downloads are one mod" is a cross-store identity problem worth solving once, in the adapter era, not twice

## 6. Technical Plan

- **Language: TypeScript on Node.js — final.** One language across the whole product: the extension is JavaScript by definition, the UI is a web frontend, the v6.4 userscript code being ported is JavaScript, Playwright's home API is Node, and community adapter-writers are overwhelmingly web-savvy. There is no phase of this roadmap where another language wins.
- **Reuse, not rewrite:** the userscript's proven pieces relocate — the skymods.io parser, the ModsBase click-through steps, the batched Steam API caller, the collection-page scrapers — from browser JS into app/extension TypeScript. Its storage layer and tab-passing handshake are deleted outright (the app owns state and waits for its own downloads). Selector-level lessons paid for by months of real breakage stay in the codebase.
- **Backend:** Node + SQLite + localhost API (session-token protected). No Steam Web API key required — the keyless batched endpoint is what v6.4 already uses.
- **Browser automation:** Playwright, used *only* by the mirror adapter; persistent profile, Chromium fetched on demand, human-click window on challenge.
- **UI:** web frontend served by the app, opened in your browser; the future extension and pack index share the same stack.
- **Platform abstraction:** paths, process detection, autostart, and folder pickers behind one platform layer from the first commit — the price of admission for Linux later is roughly zero if paid now.
- **Distribution:** single-file Windows executable (GitHub releases); SteamCMD is detected/fetched, never bundled.
- **Testing culture:** inherited from the userscript project — headless verification against real captured pages, plus adapter tests against real captured game configs; the five-minute rule is the release gate.

## 7. Legal & Ethical Posture

- **Personal-use downloads, full stop.** Mods reach the user's machine through their own account or public mirrors; SWM ships zero mod content.
- **Packs are ID lists.** No redistribution by design — the `.swmpack` format makes copyright infringement structurally impossible for the tool to cause.
- **Gated and removed content is skipped and explained, never bypassed.**
- **Mirrors (Skymods/ModsBase) are a source, not a selling point** — integrated for version completeness, documented honestly, and the project takes no stance on, and no profit from, their hosting arrangements with mod authors.
- **Attribution everywhere:** original authors keep links and credit in-app and in every shared pack; the MIT-licensed GreasyFork script merged into the userscript era keeps its attribution in that script; code reused from MIT/Apache projects is credited; RimPy and r2modman contribute ideas only.
- **Licensing:** SWM is MIT. The name uses "Steam" descriptively, with a standing "not affiliated with Valve or Paradox" disclaimer.

## 8. Status

Concept finalized 2026-12-25 after a full brainstorm cycle against real game configs, live Workshop/mirror endpoints, a competitor scan, and the ten-year lessons of the Minecraft launcher world. Next milestone: **V1 Wave 1.**
