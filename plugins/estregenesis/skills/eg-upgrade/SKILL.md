---
name: eg-upgrade
description: "Upgrade a project that already runs on EstreGenesis — bring its seed up to the current release (Migration B numbered delta, additive only), refresh the installed EG plugins from the marketplace, and report what actually moved. Invoke when a new EG release lands, when the project's seed marker is behind, or via /egup. Requires .agent/seed_prompt.md with its version marker intact; a project without one goes to eg-bootstrap or eg-migration."
---

# /eg-upgrade (`/egup`) — bring seed + plugins + skills up to date

Mode **M2** (the seed's Migration B) plus the plugin/skill layer the seed does not cover.

## 0. Read the marker (this is the whole basis of the diff)

Read `.agent/seed_prompt.md` and pull its header comment:

```
<!-- seed-tier: <Master|Lite|Compact>; language: <…>; version: v2.5.x; date: …; counterpart: … -->
```

- **No file** → not an upgrade: route to `/eg-bootstrap` (new) or `/eg-migration` (existing rules). Stop.
- **File but no version marker** → the seed was hand-edited or truncated. Say so, and offer a re-install of the same tier as the recovery path — do not guess a version.

Record `(tier, language, from_version)`.

## 1. Compute the delta from the upstream changelog

The changelog is the SSoT for what changed between releases (the seed files carry only a marker, deliberately):

- `https://raw.githubusercontent.com/SoliEstre/EstreGenesis/main/CHANGELOG.md`

Fetch it, find the current release, and collect every entry newer than `from_version`. Two axes move at different rates — keep them separate:

- **Seed marker** (`v2.5.x` on the seed files) — bumps only when the seed *content* changes. Most releases do not touch it.
- **Release version** (the repo's `vX.Y.Z`) — bumps every meaningful cut, including module-only cuts that do not affect the seed at all.

If the seed marker did not move, say that plainly: the project's charter is already current and only the module/plugin layer needs attention. That is the common case and it is not a failure.

## 2. Present the delta as a numbered menu (additive only)

Run the seed's **Migration B**: present the changes as a numbered menu and let the human pick. Menu prose follows Hyperbrief's setup-flow choice default (§5.6.9 — plain floor band, per-item cost/benefit, "explain more simply" fallback). The discipline that makes this safe:

- **Additive only.** Nothing the project already wrote is overwritten by the upgrade. Deltas add sections, add registry rows, add rules.
- **Per-item choice.** The user takes items individually — a delta menu is not an all-or-nothing patch.
- **Local edits win.** Where the project diverged from the seed on purpose, the divergence stands; note it and move on.
- **Layout is not moved by an upgrade.** When the delta carries the Phase 2.5 layout item (A/B/C), read the recorded layout first (`layout:` line in `AGENTS.md` or the repo-residency line in `<scope-root>/README.md`; `<scope-root>/source-map.md` is the sidecar marker), then measure with `node <this skill's base directory>/../../scripts/layout-scan.cjs --target <project root> --no-siblings --text` (the project root holds the agent docs; a B sidecar reads as B by its marker even with `--no-siblings`). **`unclear` is not C**: follow the recorded layout, and with no record ask the user which layout the project has. A common cause is a C project with a `source-map.md` (the seed's row H also allows that file when in-source agent docs point to several source repos, and older projects may have it) and no source inside or beside it — the file alone is not a record of A or B. When the record and the scan disagree, report both and keep the record (seed rule 1, as in `/eg-migration`); an upgrade moves nothing, so there is nothing to ask before. An older residency line that names no layout, such as «Agent-docs sidecar» (seeds before the A/B/C names), is not a recorded A or B and does not settle the layout: it goes to the pre-marker check below. **A `C` may be a sidecar from before the marker**: earlier seeds allowed a sidecar without `source-map.md`, and the layout record line is new, so an older sidecar reads as C with no record. When the C verdict's evidence shows an ignored nested git root (the scanner adds «possibly a pre-marker sidecar»), a source repo beside the project root, or an older «agent-docs sidecar» residency line, ask the user; if it is one, the menu item writes `<scope-root>/source-map.md` and records the layout (A or B) — nothing moves, and `/egsidecar` is not offered. When the project is C, the menu item is the offer of `/egsidecar` — the text lands, the folders do not move. A deferral already recorded in `PM/NNN_seed_migration_triggers.md` is not offered again until its trigger fires.

Apply the accepted items, then rewrite `.agent/seed_prompt.md` to the new tier file (same tier, same language) so its marker matches what was applied.

## 3. Refresh the plugin + skill layer

The seed marker says nothing about plugins — they version independently and this is where most releases actually land.

```
/plugin marketplace update estregenesis-plugins
```

Then, for each EG plugin the project actually has installed, update it and report the version move (`0.3.4 → 0.3.5`). Do not install plugins the project never adopted — an upgrade does not widen the surface. (Widening is `/egrich`'s job, and it is the user's call.)

Installed EG plugins live under the `estregenesis-plugins` marketplace: `estregenesis` · `constellation` · `superscalar` · `hyperbrief` · `greatpractice` · `ultrasafe` · `compendium`.

### 3a. Offer the idle-rewake hook (an additive item)

Run this **after** the refresh, so the advice tool comes from the newest Constellation plugin. It is one more opt-in item of the step-2 kind — additive, per-item, asked — and the procedure is the one in the sibling skill: **read `../eg-bootstrap/SKILL.md` (relative to this skill's base directory) §4c and execute it as written** (locate `idle-rewake-advice.cjs` in the plugin cache, never from a URL — no `constellation@…` record means the Constellation plugin is not installed and the item is not offered; a record whose folder still lacks the tool after the refresh means the refresh did not reach a version that ships the hook — report the installed version and that it needs an update · RECOMMENDED / OPTIONAL with the reason and the account caveat, NOT AVAILABLE not offered with its reason · ask before changing anything · one route, the plugin route by default (`IDLE_REWAKE` = `1` in the `env` block of `.claude/settings.local.json`) · `.agent/.idle-rewake-state/` in `.gitignore`). Upgrade-specific:

- **Already wired and correct** → do not offer it again; report it in one line.
- **Wired but needing a fix** (a settings entry without `"asyncRewake": true`, with a `timeout` below minutes × 60 + 60, sitting bare in the `Stop` array instead of inside `{ "hooks": [ … ] }`, or placed in the committed `.claude/settings.json` · `IDLE_REWAKE` in the committed settings' `env` block · both routes wired · `minutes` ≥ 52; a `rewakeMessage` is only a note) → offer the fix as the item. Local edits still win: if the entry was changed on purpose, note it and move on — except the two committed-file cases, which are always reported: the hook ignores an opt-in that only the committed file carries, so such an entry does nothing for anyone whose per-user files do not repeat it — the tool then lists it under `wired.ignored` and does not count it as wired; never report it as «already wired» — move it to `.claude/settings.local.json` (registration by an absolute per-machine path, hook copy in a folder that is not committed).
- **Installed Constellation predates the hook** (the tool's caveat) → the refresh above should have fixed it; if it did not, report that the plugin route needs a newer Constellation instead of offering the opt-in.
- **NOT AVAILABLE** (Claude Code below 2.1.322, hooks disabled, or `/before-compact` not reachable) → not offered; one line with the reason — after a Claude Code or plugin update it may become available, which is why it is re-checked on every upgrade.
- **Not wired** → offer it, as at bootstrap. A project that already said no can say no again; the item costs one line in the menu.

## 4. Verify + report

Verify by inspection: the seed marker now matches the tier file that was written · accepted delta items are present in the project's files · plugin versions match what the marketplace reports.

Report in a few lines: `from_version → to_version` (seed) · which delta items were taken and which were declined · plugin version moves · the idle-rewake outcome (wired / already wired / fixed / declined / not offered, with the level) · anything skipped and why. If nothing moved, say *why* nothing moved — that is signal, not silence.
