# Harvest — Adromedary's Paradoxical Launcher → SWM

> **Source studied:** `Adromedary/Adromedary-s-Paradoxical-Launcher` (GitHub), v3.0, pushed 2026-12-05. Python/Tkinter, Windows + Linux. ~990 downloads, 8 stars, active.
> **Date:** 2026-12-25 · **Method:** read the source, extracted algorithms / data models / heuristics.
> **Status:** research backlog; the three scope decisions were **locked 2026-12-25** (see bottom). Implementation not started.

## ⚖️ Legal rule (read first)
The repo has **NO LICENSE** → all rights reserved. **We may not copy its code**, verbatim or translated. Everything below is **idea / algorithm level only**, to be reimplemented from scratch in our TypeScript. Two extra rules:
- Game *facts* (folder merge semantics, script keys) are not copyrightable, but **re-derive them from Paradox's own `_*.info` docs / wiki**, and **write all user-facing prose fresh** — never lift their strings.
- Mirrors stay **opt-in**, Cloudflare always **human-clicked** (they do the same). mod.io would need an *optional* per-user key — that must not violate our "never require an API key" non-goal (optional ≠ required).

## How to read this
Each item: **What** (outcome) · **How** (the technique, paraphrased) · **SWM approach** (Node/TS) · **Wave** (where it lands) · **Watch-outs**.
Wave tags follow the locked roadmap: **V1** = Victoria 3 spine + audit/mining/pins + mirror; **V2** = community + more games + broad mining; **V3** = adapter platform; **Later** = research-grade / question-marked.

## What SWM already has (don't redo)
Keyless batched Workshop API · description-text mining (family view, redundancy, prose conflict warnings) · topological load-order from required-items + manual pins/presets · update-audit badges (✓/⚠/✗) + one-click successor swap · SteamCMD + Skymods/ModsBase mirror via Playwright (persistent profile, human-click window) · persisted/deduped queue · library ⊃ packs with instance folders · `.swmpack` ID-list packs · platform abstraction layer.

## Gap map (what they have that we lack)
| Capability | Launcher | SWM today | Recommended wave |
|---|---|---|---|
| File-level conflict detection (reads game files) | deep | prose-only; overlap deferred | Later core; **cheap subset V1 (locked)** |
| Per-version "game knowledge" DB | yes | no | V2 |
| Role badges from file contents | 20 roles | description-based | V2 |
| Paradox-script parser | partial/fast | no | V2 (prereq for above) |
| Weighted auto-sort + confidence preview | yes | topo + pins | **edge-solver + preview V1 (locked)**; file-content hurt V2 |
| Crash analysis + culprit hunt | yes | no | **V2 (locked, new feature)** |
| Compatch discovery + certainty ladder | yes | recognition only | V2 |
| Compatch report + AI prompt | yes | no | V2+ |
| Broad source chain (mod.io/Thunderstore/ModDB/GitHub) | 7 sources | SteamCMD + mirror | V2+ |
| Resumable downloads (.partial + Range) | yes | queue exists | **V1** |
| Install normalization + descriptor rewrite | yes | planned | **V1** |
| SteamCMD hygiene (staging wipe, watchdog) | yes | partial | **V1** |
| Keyless browse via SSR JSON + collection expansion | yes | API only | **V1** |
| Generic "add any game" adapter | yes | adapter plan | V3 (design now) |
| Proton-prefix / Linux path discovery | yes | idea noted | **V1** platform layer |
| Update baseline + 3-state compat | yes | audit dates | **V1** |
| Playset model + launcher SQLite interop | yes | packs | import V1 / export V2+ |

---

## A. Analysis engine

### A1. Per-game-version "game knowledge" DB — V2
**What:** a once-per-game-version pass over the game install so every later judgment is made "the way the game sees it."
**How:** three layers — (1) a **folder table** mapping each path prefix to a noun, a severity weight, a **merge mode**, and a plain-language in-game symptom. Merge modes are the core insight: per-object *last-filename-wins* (most of `common/`), *first-filename-wins* (GUI types), *whole-file* (events/history → duplicates are errors), *append* (on_action lists concatenate but effect/trigger blocks replace), *defines* (per key, last wins), *loc* (duplicate key = error unless under `replace/`), *file-replace* (gfx/map/sound). Longest-prefix lookup; unknown folders auto-named. (2) a **definition index** of every top-level key + nested definitions (titles, trait groups, laws, faiths). (3) a **learned reference model**: mine vanilla scripts for `key = word` and `prefix:name` links, count which folder each value resolves to, accept a key→folder mapping only above observation/dominance thresholds; collect "keyword" values that never resolve so they aren't treated as references. Also stores per-object body hashes, vanilla use-counts, rename tables from the game's `*conversion*.lookup`, and the game's `_*.info` docs. Cached as JSON keyed by the version stamp in `launcher-settings.json`.
**SWM approach:** ship a **hand-authored Vic3 folder/merge table** (facts from Paradox `.info`/wiki, our own symptom strings) + a `GameKnowledge` builder that walks the install once with our tokenizer and persists to SQLite keyed by game build id. The statistical reference-learner is a clean counting pass — portable, shareable across EU5/HOI4 later.
**Watch-outs:** full vanilla scan is hundreds of MB → once-per-version, cached, cancellable, progress UI. Degrade gracefully without an install. CK3 nested-def rules don't transfer to Vic3 unchanged.

### A2. File-level conflict detection + severity tiers — Later core; cheap subset V1 (LOCKED 2026-12-25)
**What:** a sorted issue list per pack, each with severity (critical/high/medium/low/info), a score, confidence (certain/likely/possible), a remedy class (load-order / compatch / keep-one / enable / update / harmless), a plain-language in-game effect, and a stable signature for dismissal. Separates *load-order-fixable* from *filename-decided* problems.
**How:** **two planes** —
- *Same relative path* (load order decides the whole file): group mods per path; byte-identity first (size, then cached hash). For text, a **vanilla-relative diff** as 64-bit line fingerprints; **coverage** of A by B = fraction of A's added lines present in B + A's removed lines absent from B. ≥0.9 both ways ≈ identical; one way ≈ "already merged, just order B after A"; else clash. Within clashing scripts, compare per-object body hashes vs vanilla to list objects A changed that B would erase, objects both changed differently (only a compatch saves those), and "broken" definitions the losing mod still references.
- *Same object name, different filenames* (filename decides, order irrelevant): winner = last/first filename per merge mode, then a classification cascade — identical hashes → harmless; events → duplicate-ID error; one side equals vanilla → **"reverted"** if the unchanged copy wins (a silent undo of the other mod — novel, cheap once hashes exist); both differ → override unless related/shared-code; new names → hook/placeholder/override/collision via **filename-intent heuristics** (`!`/`00_`/`aaa_` = early placeholder, `zzz_`/`99_` = late override, winner stem contains loser stem = intent, trivial bodies `always=yes/no` = compat hook) and **prefix ownership** (same-author family suppression).
- Specialized detectors: on_action effect/trigger collisions, per-key defines clashes, loc duplicate keys (one language, `replace/` exempt), GUI whole-window replacement, **removed_used** (a mod omits vanilla objects another mod uses), **moved_file** (path gone from current vanilla but one same-basename file exists → game reorganized; strong staleness signal), **missing_refs** (typed references defined nowhere, explained via rename tables).
- A **relationship pre-pass** suppresses intended overlap: builds_on / optional / bundles / declared-dependency / duplicate-mod. **Grading:** folder weight × change-size multiplier; group score sublinear in count; related pairs discounted; an enabled compatch downgrades the issue to "patched."
**SWM approach:** port the two-plane model + coverage/hash-diff with `Map<string, Set<number>>` fingerprints and worker-thread parsing; the classification cascade and filename heuristics are pure string logic. **V1 cheap subset** (high signal, low effort): "reverted", duplicate events, on_action blocks, defines clashes, and **moved_file + missing_refs feeding the update-audit badges**. Skip nested defs + compatch finder initially.
**Watch-outs:** line-set diffs ignore order/duplicate lines; coverage thresholds are heuristic; pairwise is O(mods²) per shared path → memoize parses. The full engine stays "Later, research-grade"; the **cheap subset is approved for the V1 audit** (2026-12-25).

### A3. Role inference from file contents — V2
**What:** a role badge (fix pack, total conversion, map, framework, overhaul, translation…) with human-readable evidence and a tie-break load-order rank.
**How:** map each file to an *area*; weight by `1 + sqrt(min(changedLines,4000))/4` (changed lines vs vanilla, not raw size); discount binary/localization/GUI. Area shares form a backbone score; then **proof-gated** signals (total conversion needs world `replace_path`s + core map files; translation needs ≥90% loc; fix pack = many *lightly edited* vanilla overrides). Title/description regexes add small points **only with file evidence**; Workshop tags are diluted and **vetoed without proof**. Winner = max points; secondaries ≥40% of winner.
**SWM approach:** reuse the area-weighting + evidence-points architecture with ~8 roles for v1-era; our description mining supplies the text signals. The tag-dilution + proof-gating prevent classic mislabeling.
**Watch-outs:** needs vanilla diffs for "changed lines"; thresholds are CK3-tuned.

### A4. Paradox-script parsing — V2 (prereq)
**What:** a deliberately partial, fast reader producing exactly the views analysis needs — not a grammar parser.
**How:** quote-aware comment stripping; a character scanner for top-level `key = value` (operator family `=`,`?=`,`<=`…) with line numbers; brace-matching that only visits `{`,`}`,`"` (skips the megabytes between). Derived views: defined keys, inner keys, identifier words, loc entries, normalized bodies for hashing, namespace, trivial-body test, two-level defines, GUI template/type names.
**SWM approach:** same scanning strategy in TS (~200 lines, worker-thread friendly). Handle UTF-8 BOM (loc YML) + CRLF. **Lesson: extract only what judgments need** — don't build a full grammar.
**Watch-outs:** loose on multiline strings / `@[expr]` math; fine for conflict stats, not a mod editor.

### A5. Mod scanning improvements — V1
**What:** fast inventory with change detection, duplicate detection, byte-identical-file exemption.
**How:** parse `.mod` descriptors **and merge the inner `descriptor.mod`** (tags/deps sometimes live only there); resolve relative paths (Proton remap on Windows). One-pass directory walk (size+mtime per folder), skip hidden/docs; lowercase relative paths as identity; ZIPs read from central directory only. **Cheap content signature** `fileCount:totalBytes:newestMtime:CRC32(sortedNames)` — no content hash needed to detect change. Content hashes cached by `(path,size,mtime)`, persisted (cap ~200k), size-compared first. Byte-identical shared files are explicitly *not* conflicts.
**SWM approach:** add the inner-descriptor merge, the cheap sig formula, and a persistent hash cache (SQLite keyed by path+size+mtime). `fs.readdir(withFileTypes)` + batched `stat` gives the same one-pass economics.
**Watch-outs:** mtime caches break if a tool preserves timestamps; descriptor content (not dates) is hashed because the official launcher rewrites descriptors.

---

## B. Load order

### B1. Weighted auto-sort + confidence preview — V1 edge-solver + preview (LOCKED); file-content hurt V2
**What:** a "best order" button that reports how many mods *really* moved, gives every placement a reason + confidence (Certain/Likely/Possible/Convention), lists strong rules it couldn't satisfy, and simulates which mod wins/loses each shared file.
**How:** model everything as **pairwise preference edges** "A before B", each with a weight, evidence kind, prose reason, owner. Weight hierarchy: user rules + declared deps ≈ hard; user early/late placement hard; "patch/add-on for X" name high; description "load after X" medium; per-shared-file "B already contains A" medium; genuine clashes bounded; builds-on small; role conventions tiny; a **0.001 keep-current bias** on every pair. Clash weight = normalized "hurt" (changed lines each side would lose × a file-type hurt factor) difference, scaled by √clash-count, clamped. Solve as **weighted linear ordering**: sum edges into an n×n matrix; greedy seed (emit highest net outgoing preference) then **insertion hill-climb** (sweep positions, incremental score delta, ≤60 passes); run from two seeds, keep better. Disabled mods stay pinned; only the enabled subsequence permutes. **"Really moved" = longest-increasing-subsequence** of old positions (one mod jumping seven others = 1 move). Confidence from evidence kind + weight; unsatisfied strong edges → "broken rules" list; a separate pass simulates last-loader-wins per shared file.
**SWM approach:** adopt the **edge model** directly — hard edges from required-items + pins/presets, medium from description mining + compatch naming, tiny keep-current bias. Matrix + greedy + insertion hill-climb is ~100 lines of TS, fine to O(n²) for a few hundred mods; LIS via binary search. Reuse confidence tiers + LIS move-count for the preview. **V1 ships** the solver fed by required-items/pins/description edges (approved 2026-12-25); **file-content hurt scoring waits for V2** (needs unpacked/parsed files).
**Watch-outs:** local search isn't globally optimal (two seeds mitigate); file-content evidence is the expensive part, not the solver; Vic3 is mostly whole-file last-wins, which simplifies hurt scoring.

---

## C. Crash analysis — V2 (new feature, LOCKED 2026-12-25)
**What:** pick a crash folder / last session → plain-words exception explanation, what the game was doing, a ranked suspect list (Likely/Possible/Unlikely) with per-mod reasons, and a guided binary-search hunt telling you which mods to disable each round. Exportable Markdown report ending in an AI prompt.
**How:** inputs = crash folder (exception text + meta with version/DLC/numbered mod list) + session error/debug logs. Exception codes → fixed plain-language table; scan stack for first non-system module + driver substrings (if a driver crashed, say fix that first). Debug-log tail keywords infer crash *stage* + duration; its "Mod:" block gives exact loaded files. Stream error logs (keep errors, join continuations, cap entries); extract+normalize file paths; classify each error by source-tag + keywords into ~14 kinds with fixed weights. **Attribution** via a relative-path→mod ownership map built last-loader-wins over the crash's load order. Two precision ideas: **victim/culprit inversion** (if a "missing X" error lands in A's file but B's copy removes X, blame B, mark A a low-weight victim) and **rename tables** (explain missing-object errors as version renames). **Scoring:** per kind, weight × min(3, log2(1+count)) (log-damped so floods don't dominate); bonuses for last-errors-before-crash, omitting objects others use, stage-relevant folders, playset conflicts, outdated version, recently installed. **Session history** (last ~400 sessions): a mod present in a *good* session that reached the crash's stage gets its score **multiplied down** (cleared); mods never seen in a good game get a suspicion bonus that grows as others are exonerated. **Hunt:** union-find clusters mods with dependents so groups toggle together; greedily disable ~half; crashed → culprit in the on-half, fixed → in the off-half; rounds ≈ ceil(log2(groups)); persisted state.
**SWM approach:** port the pipeline — streaming log reader, data-driven kind/weight table, ownership-map attribution, log-damped scoring, history JSON with multiplicative clearing, union-find bisect. Our conflict analysis substitutes for the playset-issues input. **Start without victim inversion** (needs a vanilla object index) → add V2.
**Watch-outs:** source tags / stage keywords / folder tables are CK3-specific — **verify Vic3's crash folder + log line formats first**. Clearing assumes deterministic crashes (soften for flaky ones). New feature **approved for V2** (2026-12-25) → add to roadmap + IDEAS.md.

---

## D. Compatch discovery + reports

### D1. Compatch discovery + certainty ladder — V2
**What:** for a conflicting pair, a ranked list of Workshop compatch candidates with certainty badges + staleness warnings.
**How:** build search names (first ~3 meaningful title words, stopwords/versions stripped; an abbreviation from a parenthesized acronym or initials). Query set "A B", "abbrA abbrB", "A compatch", "B compatch", "A patch" against Workshop browse search; rank, dedupe, exclude parents. Title filter: candidate "names" a mod if its first meaningful tokens appear, or a patch-word regex qualifies. Fetch details for the top ~12, read **Required Items**. **Certainty ladder:** requires both → Certain; requires one + names the other → Likely; names both + calls itself a patch → Likely; names both → Possible. Staleness: candidate updated >1 day before a parent, or version tags don't fit. Sort by certainty, then not-outdated, then subscribers.
**SWM approach:** we already fetch required-items for topo sort, so the **Certain tier is nearly free** (items requiring both parents). Add short-name/abbreviation extraction + token-containment matching in TS; use the published-file query API, cache per pair, batch details.
**Watch-outs:** search relevance is noisy; the 1-day staleness rule false-flags patches that didn't need updating; respect rate limits.

### D2. Compatch report + AI prompt — V2+
**What:** one Markdown file per conflicting pair with everything needed to write the patch, ending in a paste-ready AI prompt with anti-hallucination rules.
**How:** sections — header; side-by-side mod table + relationship bullets; every pairwise issue (severity/effect/cause/remedy/confidence); the game's merge rules per involved folder + excerpts of the game's own folder docs; object-by-object contention (winner + why, vanilla version, each mod's version or a unified diff, "relies on its own" identifier lists); shared whole files (lost-line counts, "merged copy = vanilla + both change sets"); a **step-by-step plan** (descriptor requiring both, required-items + load-after-both, per-folder target paths with *computed winning filenames* — prepend z's until it sorts after rivals for last-wins, `00_`/`!` for first-wins); then the **AI prompt**: expert persona + numbered rules (follow exact paths/filenames, start from vanilla + apply both diffs, mark contradictions, never drop objects, invent no identifiers, output complete files, end with choices + a test checklist). A **code budget** (~16k lines) keeps it chat-sized; oversized pieces print a SHORTENED marker + a rule telling the AI to ask for them rather than guess.
**SWM approach:** template-driven Markdown builder over our conflict records; unified diffs via an npm diff lib; the budget counter + SHORTENED markers are trivial and high-value. **Vic3's file-level override semantics simplify the plan** to "merged copy at the same path, patch loads last" — drop the filename-sort machinery initially. Keep the prompt structure as a constant with game/version interpolation.
**Watch-outs:** full object-level version needs the script parser + vanilla index (heaviest dependency); diffs are noisy if mods reformat; even budgeted reports can exceed small context windows.

---

## E. Downloads

### E1. Strict bidirectional name matching — V1
**What:** reliable mod-name matching across sources (the prerequisite for any name-matched source).
**How:** normalize titles (delete bracketed tags/flags/version numbers, split camelCase, lowercase alnum tokens, drop stopwords, roman→digits, optionally strip game abbreviations). Similarity = **min of two directional scores**; each direction averages, per token, the best fuzzy ratio against the other side's tokens, counting only ratios ≥0.85. Taking the **min** punishes both extra and missing words ("Mod X" never matches "Mod X Compatibility Patch"). Memoized. Thresholds ≥0.8 (mods) / ≥0.85 (games); ties → newest update.
**SWM approach:** port wholesale to TS (a string-similarity lib replaces difflib; cache with a Map). Small, pure, testable — improves our existing mirror matching immediately.

### E2. Challenge economics (backoff / cooldown / second-chance) — V1
**What:** polite, resilient fetching that survives unanswered human checks without stalling a long list.
**How:** per-host time slots shared across workers (`Map<host,nextAllowedTs>`); connection errors retry linearly, 429/5xx back off. Challenge detected via `cf-mitigated: challenge` header + body heuristics → route that host through the real-browser window. Failed human checks apply a **cooldown ladder 45/90/180/300/600/600s**, reset on a pass; after the ladder the host is "final" and skipped for the run. Items that failed *only* because a check went unanswered get **one end-of-run second-chance retry** after the site rests.
**SWM approach:** maps directly onto our Playwright persistent-profile window. Add the per-host slot map to our fetch wrapper + the cooldown ladder + final-skip + second-chance pass.

### E3. Resumable downloads — V1
**What:** a run survives pause, crash, and restart, including half-downloaded bytes.
**How:** atomic queue write (tmp+rename) after every pass/success/interrupt; resume offered only if some item is resumable; staging folders keyed by Workshop ID kept for paused/interrupted items. Stream into `.partial` + a `.partial.json` sidecar {stable key, total size, ETag/Last-Modified, content-disposition}; continue with **Range + If-Range** (server resends whole file if changed); 416 with have≥total = complete; a 206 whose total disagrees → discard + restart. Exhausted retries with bytes on disk = **Interrupted (resumable), not Failed**. **Resume key for ModsBase = the stable file-page URL, not the rotating signed link.** Filename from content-disposition (RFC 5987) or final URL; atomic rename on completion.
**SWM approach:** add `.partial`+sidecar with Range/If-Range (Node streams + fetch), the stable-key trick for mirror links, and the Interrupted≠Failed distinction. A `tried` list + `check_failed` field per item enable the second-chance pass.

### E4. Install normalization + descriptor rewrite — V1
**What:** any download shape becomes `<moddir>/<id>/` + `<moddir>/<id>.mod`.
**How:** **root-finding ladder** — (1) walk staging for folders containing `descriptor.mod`, shallowest first, dedupe nested; (2) else honor an outer `.mod`'s `path=`; (3) else descend single-folder wrappers until real content (whitelist of Paradox content dirs). Multiple roots → `<id>`, `<id>_2`. **Descriptor rewrite:** brace-depth-aware strip of `path`/`archive`, inject `name` (fallback Workshop title) + `remote_file_id`; write inside the folder and as the outer `.mod` with `path="mod/<id>"`. Text decode utf-8-sig → cp1252 → latin-1. Zip in-process with **zip-slip guards**; rar/7z via system tar/bsdtar/7z. A registry `installed.json` maps id → {title, game, folders, source, **steam_updated at install**} — the update baseline + basis for **safe old-copy removal** (delete only folders in the mod dir, not the new one, not referenced by any remaining `.mod`; never touch Steam's own `ugc_*`). Wrong-game items → a downloads folder with a SOURCE.txt provenance note.
**SWM approach:** same three-step ladder + descriptor rewrite for Vic3 (EU5 shares the format). `yauzl`/`adm-zip` with traversal checks; shell to system tar for 7z/rar. Per-instance install registry keyed by Workshop ID storing `steam_updated` at install.

### E5. SteamCMD hygiene — V1
**What:** avoid the classic SteamCMD failure modes.
**How (from their engine):** **wipe the staging workshop dir each run** (stale `.acf` causes "Missing game files" + endless validation); ~150-item chunks; parse per-item results from stdout **and** `console_log.txt`; idle watchdog + linger-kill; surface an ownership hint on anonymous "Failure."
**SWM approach:** fold these into our SteamCMD engine. (Their terminal-emulator login dance is *not* needed — our UI can collect credentials/Steam Guard differently.)

### E6. Broad source chain — V2+
**What:** seven pluggable sources tried in user-configurable order; each mod records every source tried + why it failed.
**How:** resolve all IDs on Steam first, then iterate **sources outer / mods inner** (≤5 workers per source); skip a source if its required setting (API key) is empty; batch sources get all pending items in one call. Per-source matching: SkyMods/steamworkshop.download by **exact Workshop ID**; mod.io fuzzy-game→search-by-updated→best name score (needs free key); Thunderstore cache community list→fuzzy-game→listing-by-downloads→skip deprecated→`latest`; ModDB a 6-hop HTML walk with pacing + Referer chain; GitHub repo search (cleaned title + game token `in:name,description,readme`, reject forks/archived, prefer release assets zip>7z>rar, else branch zipball **only if the tree contains `descriptor.mod`**).
**SWM approach:** model a `Source` interface (`match(item): Promise<Hit|null>`) and let our queue drive the outer-source/inner-item loop. **Defer mod.io/Thunderstore/ModDB/GitHub/steamworkshop.download to V2+** — ModDB's 6-hop scrape and steamworkshop.download (HTTP-only, stale caches) are the weakest links. mod.io key must stay *optional*.

---

## F. Workshop API

### F1. Keyless browse via SSR JSON + collection expansion — V1
**What:** full Workshop browsing + collection import without login or a key.
**How:** batched `GetPublishedFileDetails`/`GetCollectionDetails` (form-encoded `publishedfileids[i]`, **batches of 100**, keep result=1). Collections detected via GetCollectionDetails or `creator_app_id==766`; expanded **breadth-first, depth cap 3, cycle-safe, children by `sortorder`**. Browse = `steamcommunity.com/workshop/browse` with site filters as URL params (appid, section, browsesort=trend|totaluniquesubscribers|toprated|mostrecent|lastupdated|textsearch, days, searchtext, requiredtags[]/excludedtags[], p, numperpage). The page embeds a react-query cache in `<script id="valve-ssr-data">` — walk it for browse results, tag groups, author names, with a **fallback to scraping filedetails IDs + the public API** if the layout changes. Fetch ~3 pages, re-rank client-side (exact/prefix/substring title tiers, word-coverage, extra-word penalty, log10(subscribers) tiebreak), re-paginate. Item detail page scraped only for RequiredItems + screenshots; description from the API; ~30-min caches. Version tags → (major,minor); "Build N" → wildcard minor; compat three-state (yes/no/unknown).
**SWM approach:** we already batch the keyless API — **add collection expansion (depth 3 + sortorder)** and the **SSR-JSON browse trick** as a keyless search path (downloads still need SteamCMD/mirror), with the ID-scrape fallback so a Valve redesign degrades gracefully. Store-name lookup via `appdetails?filters=basic`, cache successes only.
**Watch-outs:** the SSR payload is undocumented/volatile → pace (~1s) + cache.

---

## G. Platform & adapters

### G1. Generic "add any game" adapter — V3 (design the interface now)
**What:** add any Workshop game (curated list or typed appid + mod folder); downloads work with zero game-specific knowledge.
**How:** custom games injected into the same game table with `kind:"generic"`; a module exposes the same duck-typed contract as built-ins (`is_mods_dir`, `game_of`, `mod_dirs`, `install`, `installed_items`, `scan`). Convention: every subfolder = one mod; provenance via a `.pmc-source` sidecar {id,title,source}; install unwraps a single wrapper, names from sanitized title, appends `[id]` on collision, replaces prior copies of the same ID. Generic conflict check: two mods conflict when they share a relative path with **different content hashes** (hash only the shared subset); severity by extension; cached per mod by the cheap signature. Generic auto-sort: smaller mod loads after bigger (assume patch).
**SWM approach:** validates our adapter plan — define a `GameAdapter` interface (detect paths, install, list installed, load-order mechanism) with a `GenericFolderAdapter` fallback driven by {appid, modDir}. Skip hash-based conflicts for v1; keep the sidecar + signature-cache ideas.
**Watch-outs:** "every folder is a mod" is wrong for manifest-based games — fine as an explicit fallback, not a universal claim.

### G2. Steam / Proton / Linux path discovery — V1 platform layer
**What:** find Steam, all libraries, game installs (Steam/GOG/moved), Documents (OneDrive-safe), and Proton-prefix mod folders.
**How:** Documents via `SHGetKnownFolderPath` (Windows, handles OneDrive) / `xdg-user-dir` (Linux). Steam roots: registry (HKCU/HKLM incl. WOW6432Node); Linux candidates `~/.steam/steam`, `~/.steam/root`, `~/.local/share/Steam`, **Flatpak** `~/.var/app/com.valvesoftware.Steam/...`, **Snap** `~/snap/steam/common/...` — each validated by containing `steamapps`. Libraries: regex `"path"` out of `libraryfolders.vdf` (no VDF parser). Install: `appmanifest_<appid>.acf` → `installdir` → `steamapps/common/<dir>`; plus GOG registry + Uninstall InstallLocation; plus **log mining** (Paradox logs print "Mounted Data: <install>/game/…" in the first ~400 lines → catches moved/manual installs). Validate via `launcher-settings.json` or known exe names. **Proton:** mod roots = native XDG data dir, then Documents, then per library×appid `steamapps/compatdata/<appid>/pfx/drive_c/users/steamuser/Documents/Paradox Interactive`. A `.exe` on Linux ⇒ Proton ⇒ launch via `steam -applaunch` (or `flatpak run`), never directly.
**SWM approach:** port this search order into our platform abstraction (registry via `reg.exe query`/native binding; VDF via regex; appmanifest parsing; the compatdata enumeration is ~15 lines → **Linux day-one Proton support**). Log-mining is a cheap last-resort detector.

---

## H. State & interop

### H1. Update baseline + 3-state compat — V1
**What:** update-available badges + version-compat warnings.
**How:** derive a Workshop ID from the registry key, descriptor `remote_file_id`, or a `(ugc_)?<digits>` filename pattern; batch-fetch `time_updated`; compare against the **Steam timestamp recorded at install** (registry) or, for foreign installs, newest file mtime; **120s slack** absorbs clock noise; delisted → "gone" flag. Cached per mod-dir. Compat: compare major.minor only, `*` wildcards, a shorter spec ("1") covers all 1.x, unknown ⇒ no warning (three-state).
**SWM approach:** store `steamUpdated` at install, run the batched timestamp diff with slack, cache per instance; three-state major.minor compat. Feeds the existing audit.

### H2. Playset data model + launcher interop — import V1 / export V2+
**What:** named ordered playsets; interop with the official Paradox launcher.
**How:** own playsets keyed by normalized mod-dir → {active, profiles:{name:{mods:[[key,enabled]] in order, rules:[[a,b]] "a before b", changed}}}; helpers to **rename keys across profiles** when an update changes a descriptor filename, and **reconcile** a profile against disk (present/missing/extra). Official launcher: read `launcher-v2.sqlite` **read-only immutable** (playsets/playsets_mods/mods; `gameRegistryId`=`mod/<key>`); **export only while the launcher is closed**, after a timestamped backup (keep 10), with a schema guard that aborts if columns are missing, all in one transaction. Load files: `dlc_load.json` → `enabledMods:["mod/<key>"]`, preserve `disabled_dlcs`; **Vic3/EU5 `content_load.json` → clone the shape of an existing enabledMods entry** (string vs object, folder-path vs .mod-path), requiring one official-launcher-created entry as a template; backup + atomic replace.
**SWM approach:** ordered `[modId,enabled]` arrays per instance with an `active` pointer (matches library ⊃ packs); add rename-follow + reconcile. **Vic3 launch: clone the `content_load.json` entry shape rather than hardcoding it; backup first.** SQLite **import** read-only in v1 (`better-sqlite3`); **defer write-export to V2+** (their guard/backup/launcher-closed checks exist for a reason).
**Watch-outs:** writing the launcher DB is risky; `content_load.json` shape may drift between patches → template-clone is the mitigation.

---

## Ranked adoptions

### Adopt into V1 now (cheap, high-value, fits locked scope)
1. **Strict bidirectional name matching** (E1) — improves mirror matching immediately.
2. **Resumable downloads** `.partial`+sidecar+Range/If-Range+stable mirror key, Interrupted≠Failed (E3).
3. **Challenge economics** — per-host pacing, cooldown ladder, final-skip, end-of-run second-chance (E2).
4. **Install normalization ladder + descriptor rewrite + install registry** storing `steam_updated` (E4).
5. **SteamCMD hygiene** — staging wipe, chunks, dual result parsing, watchdog (E5).
6. **Keyless browse via SSR JSON + collection expansion** (depth 3, sortorder) with ID-scrape fallback (F1).
7. **Proton-prefix + full Steam/Linux path discovery** in the platform layer (G2).
8. **Update baseline + 3-state compat** feeding the audit (H1).
9. **Mod-scanning upgrades** — inner-descriptor merge, cheap signature, persistent hash cache (A5).
10. **`content_load.json` template-clone** for the Vic3 install adapter + read-only launcher SQLite import (H2).
11. **Weighted edge-solver + confidence preview** (B1) fed by required-items/pins/description edges — *approved V1*.
12. **Cheap file-level conflict subset** (A2: reverted / duplicate events / moved_file / missing_refs staleness) feeding the audit — *approved V1*.

### V2 (needs more data / new subsystems)
- Weighted auto-sort **file-content hurt scoring** (B1 full power) — the edge-solver + preview already ship V1.
- Compatch discovery certainty ladder (D1) + report/AI-prompt skeleton at file level (D2).
- Game-knowledge DB (A1) + script parser (A4) + role classifier (A3).
- Crash analysis + culprit hunt (C) — **approved V2**.
- Broad source chain (E6); launcher SQLite write-export (H2).

### Later / research-grade (locked)
- Full two-plane file-level conflict engine + nested defs + compatch finder (A2). The **cheap subset** (reverted, duplicate events, moved_file/missing_refs staleness) is **approved for the V1 audit**.
- Victim/culprit inversion (needs vanilla object index).

### Design now, build V3
- `GameAdapter` interface + `GenericFolderAdapter` fallback (G1).

## What NOT to take
- **Launcher replacement as the product** — they write load files *and* launch the game; our locked non-goal is "not a launcher replacement." Take their load-file mechanics, keep our "manage then get out of the way" stance.
- **ModDB 6-hop scrape / steamworkshop.download** as reliable sources — fragile, stale; V2+ at best, optional.
- **Full 20-role / 130-folder CK3 tables** verbatim — re-derive Vic3 facts from Paradox docs.
- **Multiprocess chunked reading engine** — worker threads suffice at our scale.
- **Minidump parsing** — they don't do it either; skip.

## Decisions locked (2026-12-25)
1. **YES** — cheap file-level conflict subset (reverted / duplicate events / moved_file / missing_refs) joins the **V1 audit**. (The full two-plane engine stays "Later.")
2. **SHIP** — weighted edge-solver + confidence preview ships in **V1** (fed by required-items/pins/description); file-content hurt scoring stays V2.
3. **YES** — crash analysis + culprit hunt added as a **V2** feature.

**Net V1 scope additions:** items 11–12 above. **Net V2 addition:** crash analysis (C).
Next: fold the V1-ready items + these decisions into the proposal roadmap / IDEAS.md and draft V1 implementation notes (pending user go — the proposal is currently frozen at its 2026-12-25 FINAL wording).