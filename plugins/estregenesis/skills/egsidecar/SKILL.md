---
name: egsidecar
description: "Convert a project whose agent docs live inside its source repository (Layout C, in-source) into a sidecar layout — A (sidecar-root: the agent-docs repo is the top folder and the source repo sits in a subfolder it ignores) or B (sibling: a plain parent folder holding the agent-docs repo beside the source repo). Dry-run plan first, a confirmation before every destructive or outward step, a backup that includes untracked and ignored docs, a hash check before anything is removed, a resumable plan file, a move script run outside the session, worktree and harness-path repair, and the source repo's history never rewritten. Invoke when the user says convert to sidecar / split the docs repo / move the agent docs out of the source repo, when several peers share a Layout C repository (/eg-peer recommends it), or via /egsidecar [a|b|resume|status]. Choosing the layout of a NEW project is the seed's Phase 2.5 (eg-bootstrap); an unseeded project finishes eg-migration first."
---

# /egsidecar — move the agent docs out of the source repo (Layout C → A or B)

**Layout A/B/C** is the seed's Phase 2.5 vocabulary for where the agent-docs repo (the *sidecar*) sits relative to the source repo — not the seed's Migration A/B/C and not the Adoption Catalog rows. The seed decides *which* layout a project should have; it has no procedure for *changing* it. This skill is that procedure, for one direction: C → A or C → B.

| Layout | Shape after conversion |
|---|---|
| **A** sidecar-root | The sidecar is the top folder; the source repo is a subfolder listed in the sidecar's `.gitignore`. Works with workspace-limited harnesses (the source is inside the opened folder). Cost: the sidecar's `git worktree` does not contain the nested source repo, so parallel lanes use the **source repo's own** worktrees, placed in an ignored sidecar folder (e.g. `wt/`). |
| **B** sibling | A plain (non-git) parent folder holds the sidecar and the source repo side by side; the agent starts in the sidecar folder. No `.gitignore` management. The source is outside the opened folder, so workspace-limited harnesses cannot reach it and other harnesses need explicit access to it. |

**The sidecar marker.** Under A and B the sidecar always carries `<scope-root>/source-map.md` (normally `.agent/source-map.md`). It is the positive marker of a sidecar layout: `layout-scan.cjs` judges A or B only when it is present, and judges a repo with agent docs and no marker as C. Step 3 writes it, at its end — after the docs are carried in, never before — and never skips it.

**A `source-map.md` in a C repo is not a record of A or B.** The seed's row H also allows `<scope-root>/source-map.md` when in-source agent docs point to several source repos, and older projects may have one from before the marker rule. Such a C repo with nothing nested scans as `unclear`. The record decides then (step 0.1): the `layout:` line in `AGENTS.md` or the repo-residency line in `<scope-root>/README.md`; with no record, ask the user.

**A C verdict may be a sidecar set up before the marker existed.** Earlier seeds allowed a sidecar without `source-map.md`, so such a sidecar scans as C. When the C verdict's evidence shows an ignored nested git root (the scanner adds «possibly a pre-marker sidecar»), a source repo beside the repo, or an older «agent-docs sidecar» residency line in `AGENTS.md` or `<scope-root>/README.md`, ask the user whether this repo is already the sidecar. If it is, there is nothing to convert: write `<scope-root>/source-map.md` (seed row H: the sources, and the layout line A or B), record the layout (`layout:` line in `AGENTS.md`, and `<scope-root>/README.md`), move nothing, and stop. This is the **only write step 0 allows**, and only after the user confirms: those files, committed as **one commit** in that repo (`record layout + sidecar marker`) — no plan file, no backup, nothing else.

## Arguments

- **none** — judge the current layout (step 0), recommend, and ask once. Plain wording, one line of gain and cost per option, a recommendation, and an "explain more simply" fallback (Hyperbrief §5.6.9):
  1. **A — docs folder on top, code inside it (recommended)** — + every tool that opens one folder still sees the code; − parallel work copies of the code go in a folder the docs repo ignores.
  2. **B — docs folder next to the code** — + the code folder stays exactly as it is; − tools that only see the opened folder cannot reach the code.
  3. **Leave it as it is** — + nothing moves; − notes and code keep sharing one history.

  Recommend B instead of A only when the user runs write-heavy parallel lanes on the source and no workspace-limited harness. «Not sure / skip» → leave it as C and record the deferral (see *Deferral*): a conversion moves folders, so it is never applied without an explicit choice.
  With peers registered (`.agent/peers/*/peer.json`), add one reason to option 3's cost: every peer's settings changes and handoff card currently travel in the source repository's history and pull requests.
- **`a`** / **`b`** — target layout chosen; go straight to the plan.
- **`resume`** — find the plan file, re-check its recorded state, continue at the first step not `done` — or, when a rollback was started, continue the rollback first (see *Resume*).
- **`status`** — read the plan file and report each step's state, and each rollback step's state when a rollback was started. Changes nothing.

## Ground rules

- **Plan first.** Nothing changes before the full plan (step 0) is shown and confirmed once. Then every step marked **[D]** (destructive or hard to undo) or **[X]** (outward: remote, push) asks again, right before it runs. **[L]** steps are local and reversible and run after the plan confirmation.
- **The source repo's history is never rewritten.** No `filter-repo`, `filter-branch`, rebase, reset of pushed commits or force-push on the source repo — removals are new commits (the seed's migration rule: migrate forward only). History tools in step 3 run on a throwaway clone, never on the source.
- **Nothing is deleted before its copy is proven.** A doc path leaves the source only after step 3's hash and tree comparison shows the sidecar holds identical content. Untracked and ignored docs — which no git object protects — are never deleted without that proof.
- **Settings values are never printed.** For harness settings, show file, key path and a count; never the value.
- **Never ask for passwords or tokens** in chat; use authenticated CLIs or let the user act.
- **Stop only processes this skill started**, by their id.
- **Destination folders must not exist** — except a folder this plan created and recorded (see *Resume*). Never merge into or overwrite anything else.

## Plan file

`.egsidecar-plan.json` in the sidecar folder — created (folder first, empty) right after the plan is confirmed, and listed in the sidecar's `.gitignore` from the first commit (it carries machine paths). A pointer to it (its absolute path, nothing else) goes into the backup folder as `plan-location.txt`.

Contents: a plan `id` (random, also written into every commit message this skill makes) · target layout · history option · the source's old and new path · the backup folder · the doc inventory (each path with its git state and decision, step 0.4) · the branch decision (step 0.2) · the settings files touched with the hash of their step-1 backup and, after step 6, of the rewritten file · `createdPaths[]` (every folder this plan created) · a `sources[]` list (one entry today — the slot a multi-source run would loop over). One entry per step: `id`, `mark` (L/D/X), `state` (`pending` / `pending-user` / `done` / `skipped` / `failed`), `at` (UTC), and what the step recorded (source HEAD SHA before and after, bundle file name, moved paths, the prepared commit message; for step 3, the sidecar's import commit and marker commit). Once a rollback starts, a `rollback` entry: `started` (UTC), `shape` (`standard` or `keep-old-path`), and one entry per rollback step — `id` (`r1`, `r2`, …, in the order of its *Rollback* list), `state` (`pending` / `done` / `skipped` / `failed` — `skipped` for a step whose condition does not hold, e.g. «if step 5 ran» when nothing was moved; it counts as finished), `at`, and what it recorded (for example the temporary name the source moved to).

Update the file after **every** step, before reporting it — rollback steps included.

## 0. Preflight and plan (read-only, one exception)

Step 0 writes nothing, with one exception: a repo the user confirms as a sidecar from before the marker gets its marker and layout record in one commit, and the run stops there (*A C verdict may be a sidecar set up before the marker existed* above).

1. **Current layout — read the record first, then measure.**
   - **Seeded?** `.agent/seed_prompt.md` must exist. A project with agent rule files but no seed finishes `/eg-migration` first (it may still choose to convert afterwards); a project with no agent docs at all is a new setup → `/eg-bootstrap`.
   - **Recorded layout.** Read the `layout:` line in `AGENTS.md` and the repo-residency line in `<scope-root>/README.md`, and note whether `<scope-root>/source-map.md` exists. As in the seed's rule 1, a recorded layout decides the classification. A recorded A or B means the project is already a sidecar layout — say so and stop (A ↔ B is out of scope); nothing moves, so a scan is not needed. A `source-map.md` without such a line is not a record of A or B (see *A `source-map.md` in a C repo* above). Neither is an older residency line that names no layout, such as «Agent-docs sidecar» (seeds before the A/B/C names): it does not stop the run as a recorded A or B — it goes to the pre-marker check (*A C verdict may be a sidecar set up before the marker existed* above).
   - **Measure the target only.** Run the scanner (`--target` always the source repo folder, so the working directory does not matter):
     ```
     node <this skill's base directory>/../../scripts/layout-scan.cjs --target <source repo> --no-siblings --text
     ```
     `C` → continue, unless the evidence points to a sidecar from before the marker (an ignored nested git root, a source repo beside it, an older «agent-docs sidecar» residency line): then ask first, as in *A C verdict may be a sidecar set up before the marker existed* above. `A` or `B` → already a sidecar layout; stop. `none` → nothing to move; `/eg-bootstrap` decides the layout for a new setup. **`unclear`** → read the recorded layout: a recorded C (typically a repo with a `source-map.md` and no source inside or beside it) → continue as C. No record → show the evidence lines and ask: the usual causes are a submodule, a nested clone that is not ignored, a sidecar marker in a repo with no source beside it, or such a `source-map.md` in a C repo. Continue only when the user confirms that this repo holds the agent docs and that its nested repos are not sidecar sources. **When a recorded layout and the scan disagree**, the record still decides the classification (seed rule 1), but this skill moves folders: state both, and ask before step 1 — nothing is backed up, created or moved until the user has answered.
   - **Siblings — only to inform the recommendation, and only when there is a choice to make** (no argument given):
     ```
     node <this skill's base directory>/../../scripts/layout-scan.cjs --target <source repo> --brief --text [--exclude <name>]…
     ```
     `--brief` prints counts and verdicts, never sibling names or the repos inside them; report the count and the inertia line, nothing more. Exclude folders the user says are someone else's. If the scanner warns that the parent is the home folder, do not lean on its inertia.
2. **Source state.** `git status` clean, no stash, no rebase / merge / bisect in progress — otherwise stop and say what to finish first. List tags, remotes, submodules (`.gitmodules`) and `git worktree list`; uncommitted work in a linked worktree also stops the run.
   - **Other branches.** For each local and remote-tracking branch, and each branch checked out in a linked worktree: `git diff --quiet <current> <branch> -- <doc paths>`. List the branches whose doc paths differ (names and a changed-file count, no content). If any differ, stop and ask: **(1) merge first** — finish or merge those branches, then rerun; **(2) carry per branch** — step 3 also copies each listed branch's doc paths into a same-named branch of the sidecar; **(3) accept the loss** — the user names the branches whose doc edits are dropped, and the plan records them. Warn either way: checking out an older branch in the source after the conversion brings the old doc files back into the source folder; under A they are then a second, stale copy beside the sidecar's.
3. **Public or private.** Ask whether the source repo is public or shared with others, unless the remote already makes it unambiguous. A public source changes steps 4 and 7. A private source that may be published later carries the same risk at that moment (step 7).
4. **Agent-doc inventory.** List the candidate paths that exist — do not guess: `.agent/` · `AGENTS.md` · bridge files (`CLAUDE.md`, `GEMINI.md`, `.cursor/rules/`, `.github/copilot-instructions.md`, `.windsurfrules`, `.clinerules`) · `.claude/` (`settings.json`, `settings.local.json`, `skills/`, `hooks/`, `commands/`, `agents/`) · agent memory / notes folders · module state folders (`.hyperbrief/`, `.ultrasafe/`, board runtime folders).
   - **Git state of every file under those paths**: tracked (`git ls-files`), untracked (`git ls-files --others --exclude-standard`), ignored (`git ls-files --others --ignored --exclude-standard`). Show the three counts per path. Untracked and ignored docs exist only on this disk — the bundle does not carry them.
   - **Decision per path**: **moves** to the sidecar · **stays** in the source · **both** (copied) · **becomes a bridge file**. Mixed files (README, root `.gitignore`, CI files that reference `.agent/`) get an explicit per-file decision.
   - **The root `.gitignore` is never carried as a file.** Whatever its decision, the lines the sidecar needs from it are **merged line by line** into the sidecar's own `.gitignore` from step 2 (step 3) — it is never copied over that file and never put into a history option's path filter or split. Step 2's lines (`.egsidecar-plan.json`, `.claude/settings.local.json`, …) must survive the merge: without them the plan file, which holds machine paths, could be committed.
   - **Harness settings (`.claude/`).** Under A and B the agent starts in the sidecar, so hooks, permissions, skills and commands in the source's `.claude/` stop loading. Default: `.claude/settings.json`, `skills/`, `hooks/`, `commands/`, `agents/` **move**; `.claude/settings.local.json` (per-user, never committed) **moves as a file** into the sidecar's `.claude/` and is listed in the sidecar's `.gitignore`. Choose **both** only if the user will keep starting a harness in the source folder too.
   - **Peer scope** — only when the repository is multi-peer (at least one `.agent/peers/<name>/peer.json`; see `/eg-peer`):
     1. Inventory the per-checkout peer files as **moves, untracked**: `.agent/peer.local.json` (this checkout's name), `.agent/peers/.unclaimed/` (the holding area) and each peer's ignored state (`node <this skill's base directory>/../../scripts/peer-scope.cjs ignores` lists the patterns). They exist only on this disk and are backed up and hash-checked like any other untracked doc. The tracked peer folders (`.agent/peers/<name>/`) move with `.agent/`.
     2. Add `.github/CODEOWNERS` to the mixed files when it exists: it may assign owners to `.agent/peers/<name>/` paths, which leave the source with the docs.
     3. Recommend history option 2 or 3 over option 1: each peer's folder history is what the others review and blame, and a fresh start drops it.
     4. Prepare, for step 8's report, a short note for the **other** peers: after this conversion, clone or pull the sidecar, open the sidecar folder, run `/eg-peer join <their name>` there (their `peer.local.json` is per checkout and does not travel with a pull), and pass `EG_PEER` to worktree lanes. Their own unclaimed or ignored state stays in their old checkout until they carry it themselves.
   - The user confirms the list.
5. **Path-bound configuration.** Find absolute paths that point into the source folder in: `.claude/settings*.json` (hooks, MCP servers, env, permissions), `.mcp.json`, `.vscode/`, `.idea/`, Codex / Antigravity config, package scripts, CI files, board bridge configs. Match every spelling of the path (step 6). Report **file + key path + count** only. Warn that harnesses which key per-project memory by the launch folder (Claude Code does) will open the project with an empty memory — after a move, **and also under B without a move**, because the launch folder changes from the source to the sidecar.
6. **Tools and the disk.** `git --version`; `git subtree` present?; `git filter-repo` present? (often not — it is a separate install). `git lfs ls-files -- <moved paths>`: if any moved file is in LFS, use history option 1 only (a bundle and a clone made from it carry LFS pointers, not content), and copy those files' content into the backup in step 1. On Windows: an open editor, harness session, watcher, `git fsmonitor--daemon`, search indexer or cloud-sync client inside the folder locks files and causes partial moves; long paths (`core.longpaths`); a move across drives is a copy.
7. **Write the plan** and show it: target layout and folder names (ask for the sidecar name; propose one; never an existing folder), the inventory with its git states and decisions, the branch decision, the history option (step 3), every step with its mark, the settings keys to rewrite, the backup location. **One confirmation for the plan.**

For **A**, offer two shapes: a **new top folder** (the sidecar gets a new name, the source moves into it), or **keep the old path** — the source folder is renamed, the sidecar is created at the original path, and the source goes inside it. The second keeps path-keyed harness memory and absolute paths to the docs working, because the launch folder and the doc paths stay where they were; only paths into source files change.

For **B**, settle the parent in the plan: if the source's current parent folder holds only this project, the sidecar is created beside the source and **nothing moves** (step 5 skipped); if it holds other projects, a new plain project folder is created and both repos go into it (step 5 moves the source).

## 1. Backup [L]

The backup folder is outside the source, under the same parent (e.g. `<parent>/<source-name>.egsidecar-backup/`). Keep it until the user says to delete it.

- `git bundle create <backup>/<source-name>.bundle --all`, then `git bundle verify`. The bundle carries commits only — not `.git/config` (remote URLs), hooks, `info/exclude` or LFS content — so also copy `.git/config`, `.git/hooks/` and `.git/info/` into `<backup>/git-meta/`.
- **Untracked and ignored docs, and LFS doc files**: file-copy every one from the step-0.4 inventory into `<backup>/docs/`, keeping relative paths, and write `<backup>/docs.sha256` (one line per file: hash and relative path). This copy is the only protection those files have.
- **Settings**: copy every file step 6 may edit — `settings.local.json` included — into `<backup>/settings/`, keeping relative paths, and record each hash in the plan.
- List all untracked and ignored files of the source (`git status --ignored --porcelain`, names only) into `<backup>/untracked.txt` — they travel with the folder in step 5, and the list is the check that they arrived.
- If the harness keeps per-folder memory, copy that memory folder into the backup without reading it.

## 2. Create the sidecar repo [L]

- `git init` in the sidecar folder (A: the new top folder · B: beside the source, or inside the new project folder), default branch name matching the source's. Record the folder in `createdPaths[]`.
- `.gitignore`: `.egsidecar-plan.json`, `.claude/settings.local.json`, runtime state folders, and for A the worktree folder if lanes will use one. These lines stay for good: step 3 merges the source's root `.gitignore` into this file line by line and never replaces it. The A source-folder entry is added in step 5, **after** the folder exists there (seed rule: verified path, no duplicates, never a submodule or gitlink).
- Commit the `.gitignore` alone (message carries the plan `id`). Step 3's history options need this first commit.
- **Do not create the sidecar marker here.** Nothing under `<scope-root>` is created or committed before step 3: the docs being carried in may already hold `<scope-root>/source-map.md`, and a folder that already exists in the sidecar blocks `git subtree add --prefix=<folder>` (option 2: «prefix already exists») and causes an add/add conflict in option 3's merge. The marker is step 3's last commit.

## 3. Carry the docs [L — user picks the history option]

1. **Fresh start + provenance commit (default).** Copy the "moves" and "both" paths into the sidecar: tracked files from the clean source tree, untracked and ignored ones from the working folder. The commit message (and later `source-map.md`) names the source repo's HEAD SHA, so the earlier history stays findable in the source. Works everywhere; `git log` / `blame` for the docs start here. Files that were ignored in the source stay ignored in the sidecar (carry the matching ignore lines into its `.gitignore`) unless the user decides per path to track them there. A root `.gitignore` decided "moves" or "both" is not copied: append each of its lines that the sidecar's `.gitignore` does not already hold, keeping step 2's lines (step 0.4).
2. **`git subtree split`** — only when the moving folder paths sit under one folder. In a throwaway clone made from the bundle (never the source): `git subtree split --prefix=<folder> -b egsidecar-split`. The split branch has that folder's contents **at its root** — do not fetch it as is. In the sidecar, re-root it under the original path: `git subtree add --prefix=<folder> <throwaway clone> egsidecar-split` (it merges onto the step-2 commit; it needs `<folder>` to be absent from the sidecar, which is why step 2 creates nothing under it). The old commits come in as the merge's second parent: `git blame` reaches them, a path-limited `git log -- <folder>/<file>` shows only the merge unless given `--follow`. Root files (`AGENTS.md`, bridge files) cannot come through a split: copy them as in option 1, in a following commit that names the source SHA.
3. **`git filter-repo`** — only if installed; keeps the history of several paths at their original locations. In a fresh throwaway clone (it rewrites the clone and strips its remotes by design), never the source: `git filter-repo --path <p1> --path <p2> …` — never `--path .gitignore` (the sidecar already has one from step 2; filtering it in makes the merge stop on an add/add conflict). In the sidecar: `git fetch <throwaway clone> <branch>` then `git merge --allow-unrelated-histories FETCH_HEAD`. Then copy the untracked and ignored docs, and merge the root `.gitignore` lines, as in option 1.

With **carry per branch** (step 0.2): repeat the copy for each listed branch onto a same-named sidecar branch.

Every commit step 3 makes carries the plan `id` in its message (`git subtree add -m …`, `git merge -m …`). The sidecar's HEAD after the history option (its last commit, if the option made several) is the **import commit**; record its SHA in the plan.

**Then write the sidecar marker** — the same for every history option. `<scope-root>/source-map.md` (normally `.agent/source-map.md`; seed Adoption Catalog row H): source URL or path, branch, the source HEAD SHA the docs were carried from, access limits per harness, public / private. For B add the workspace-access warning; for A record the nesting.
- **If the carried docs already contain `<scope-root>/source-map.md`** (an older project may have one), update that file in place: add the layout line (`Layout A` or `Layout B`) and the source list, keep what it already says. Never create a second marker file beside it.
- Otherwise create it.
- Add `public-boundary.md` (row I) when the source is public.
- Commit (message carries the plan `id`) and record this **marker commit** in the plan. It changes only the marker (and `public-boundary.md`); nothing before it touches `<scope-root>/source-map.md`.

**Gate before step 4 — prove the copy.** Compare against the **import commit**, not HEAD — the marker commit may have edited a carried `source-map.md`. For every "moves" path:
- tracked content: every line of `git -C <source> ls-tree -r HEAD -- <path>` (mode, blob id, path) must appear unchanged in `git -C <sidecar> ls-tree -r <import commit> -- <path>` — a blob id is equal only when every byte is. When the sidecar tracks nothing extra under the path, this is simply `git rev-parse HEAD:<path>` in the source being equal to `git rev-parse <import commit>:<path>` in the sidecar;
- the root `.gitignore`, which is merged rather than copied: the sidecar's `.gitignore` at the import commit holds every line the plan carried and still holds step 2's lines (`git -C <sidecar> check-ignore -q .egsidecar-plan.json` succeeds);
- the marker commit: `git -C <sidecar> diff --name-only <import commit> <marker commit>` lists only `<scope-root>/source-map.md` (and `public-boundary.md`);
- untracked and ignored files: the hash of each sidecar file must match `<backup>/docs.sha256`;
- after options 2 and 3: `git log --stat` in the sidecar shows only doc paths, apart from this plan's own commits (step 2's `.gitignore`, the marker commit). The commits option 2 brings in come from the split, so their paths are **relative to `<folder>`** (`rules.md`, not `.agent/rules.md`) — read them under `<folder>`; that is not a mismatch.

Any mismatch → the step is `failed`; stop and show which paths differ. Before any later push: scan the carried files **and their history** for keys, tokens, host names and partner names.

## 4. Remove the docs from the source [D]

- Only after the step-3 gate passed. One new commit in the source that removes the tracked "moves" paths (`git rm -r`) and updates mixed files as decided; the message carries the plan `id` and is recorded in the plan before the commit runs. Show the file list; confirm. Not pushed here — that is step 7.
- **Untracked and ignored docs**: list them separately (count and paths), and delete them only on a second confirmation, and only those whose hash the gate matched. Anything not matched stays where it is.
- **Bridge file (ask):** harnesses started inside the source folder see only the source. Offer a short `AGENTS.md` (and the harness bridge file if one is needed) saying where the agent docs live and to read that `AGENTS.md` first. Plain text, no `@import` — imports cannot reach outside the repo. **Public source:** no private path, folder name or project name in it — use a neutral line ("agent docs for this repository are maintained in a separate workspace") or skip the bridge.
- Do not leave an `.agent/` folder in the source: under A it would become a second state store depending on which folder a tool starts in. (Its untracked remains go only through the hash-matched deletion above.)
- Check that README, CI and scripts in the source no longer point at removed paths.

## 5. Move the folder [D — outside the session]

Needed for A (source goes under the sidecar) and for B with a new project folder. **If this session, an editor or any watcher runs inside the source folder, do not move it from here.** Generate a move script for the concrete paths instead — both forms, saved in the backup folder (never inside the source or the sidecar's tracked tree):

- `egsidecar-move.ps1` (Windows PowerShell). `$ErrorActionPreference = 'Stop'` does not catch native command failures, so check `$LASTEXITCODE` after every `git` and `robocopy` call. Abort unless the source exists, the destination does not (or is a partial copy this plan recorded — below), and `.git/index.lock` is absent; ask the user to stop `git fsmonitor--daemon`, indexers and cloud sync for the folder first. Same drive: `Move-Item` (an atomic rename — it fails whole rather than moving half). Across drives: `robocopy <src> <dst> /E /COPY:DAT /DCOPY:DAT /XJ /R:1 /W:1`; robocopy exit codes **0–7 are success and 8 or more are failure** (1 means files were copied); `/XJ` keeps it from following junctions. Then check content, not counts: `git -C <dst> rev-parse HEAD` equals the recorded SHA, `git -C <dst> status --porcelain` is empty, and every file in `<backup>/untracked.txt` exists at the destination with the same hash as at the source (`Get-FileHash`). The original stays in place for the user to delete after `/egsidecar resume` verifies.
- `egsidecar-move.sh` (POSIX sh): `set -eu`; the same checks; `mv` on the same filesystem, otherwise `cp -a` (or `rsync -a`) + the same content checks, original left in place.
- **Partial copies**: before copying, the script writes `move-started` into the backup folder and `move-finished` after the checks pass. Rerun with `move-started` but no `move-finished`: if the original is intact (recorded HEAD, clean status), delete the partial destination and copy again; otherwise stop.
- Both end with `git -C <new source path> worktree repair` and print the next command: open the sidecar folder and run `/egsidecar resume`.

Show both scripts, tell the user to close the editor and harness sessions on that folder, run the script for their OS, then resume. Mark the step `pending-user` in the plan. When no session or editor is inside the folder, the move may run from here after its confirmation.

On resume: verify the source arrived (same HEAD SHA, `git status` clean, the step-1 file list present). **A**: add the source folder to the sidecar's `.gitignore` — root-relative, exists, not already listed, not a submodule — and commit.

## 6. Repair paths [D for settings edits]

- **Worktrees:** `git worktree list`; `git worktree repair <new paths…>` from the source repo; `git worktree prune` only after confirmation. Linked worktrees moved separately: `git worktree move`. Never hand-edit `.git/worktrees/*`.
- **Harness settings** — for each key found in step 0.5, show file + key path + "old prefix → new prefix" (paths only, never values), confirm, then rewrite:
  - **Every spelling** of the old path: `C:\w\app`, `C:/w/app`, `c:/w/app`, JSON-escaped `C:\\w\\app`, `/c/w/app`, `/mnt/c/w/app`; the drive letter in any case.
  - **Boundary-aware**: a match counts only when the next character is a path separator, a quote, whitespace or the end — so `C:/w/app` never matches inside `C:/w/app-ws/…`.
  - **Idempotent**: always rewrite **from the step-1 backup**, never from the live file. Before writing, the live file's hash must equal either the backup hash (not yet rewritten) or the recorded rewritten hash (already done → skip); anything else means someone edited it — stop and ask. A rerun therefore cannot apply the rewrite twice.
  - **Keep-the-old-path A**: references to doc paths stay as they are; only references into source files gain the source folder's new name.
  - Never commit `settings.local.json`.
- **Harness memory:** point the user to where the project's memory now lives (for memory keyed by launch folder: copy the old folder to the new key, keep the old one until verified). This applies to B without a move as well.
- **Other harnesses** (Codex, Antigravity, editor workspaces): list what to change; do not edit their config automatically.
- Restart only the watchers or bridges this skill stopped, from the new location.

## 7. Remotes [X — default: local only]

Each of these is its own confirmation: creating a remote for the sidecar (private by default), pushing the sidecar, pushing the source's removal commit. Never `--force`. **The removed docs stay in the source repo's history.** If the source is public, that history is already public — removal is forward-only. If it is private now, the docs become public the day the source is published. Say this in the report and record it in `public-boundary.md` (or `source-map.md`). Scrubbing would need a history rewrite and a coordinated force-push, which this skill does not do.

## 8. Verify

- A session started in the sidecar folder reads `AGENTS.md` and can summarize the project.
- Source `git status` clean; `git worktree list` consistent; the source's own build or tests still run from the new path.
- Scanner verdict is the target layout:
  ```
  node <this skill's base directory>/../../scripts/layout-scan.cjs --target <A: the sidecar · B: the project folder> --no-siblings --text
  ```
  A needs the sidecar marker and the source folder ignored; B needs the marker in the sidecar. Under A, the evidence line «nested git root carrying its own agent docs» is expected when a bridge `AGENTS.md` was left in the source; a nested `.agent/` is not.
- `git check-ignore -v <source folder>` in the sidecar (A).
- Every plan step `done` or `skipped`. Record the conversion in the sidecar (`_lessons/` or `PM/`: what moved, from which source SHA, how to roll back) and the layout in `AGENTS.md` (`layout:` line) and `<scope-root>/README.md`, per the seed's Phase 2.5.
- **Clean up**: move `.egsidecar-plan.json` into the backup folder and rewrite `<backup>/plan-location.txt` to its new path (it stays with the backup until the user deletes both; a later rollback finds it there).

## Resume

- **Finding the plan**: the current folder; the subfolders of its parent (one level); for B with a new project folder, two levels down from the parent (`<parent>/<project>/<sidecar>`) and, from such a sidecar, two levels up (`../../<source>.egsidecar-backup/plan-location.txt`); the backup folder's `plan-location.txt`. With several candidates, ask.
- **A finished rollback ends the plan.** If the plan's `state` is `"rolled-back"`, report that and stop — never resume forward steps from it (their recorded results, such as the step-3 gate, describe a sidecar that no longer exists).
- **An interrupted rollback comes first.** If the plan's `rollback.started` is set and `rollback.finished` is not, `resume` continues the rollback — at its first rollback step that is neither `done` nor `skipped`, in the order of its shape — and never considers the forward steps while that rollback is open (after a completed run every forward step is `done`, so only the rollback entries say where it stopped). Re-measure what that rollback step depends on before running it: where the source is now (old path, temporary name, or still inside the sidecar), its HEAD SHA and `git status`, and whether the sidecar folder still exists. A step whose effect is already measurable (the source already at the temporary name with the recorded HEAD, the sidecar already gone) is marked `done` with that evidence; anything else unexplained → stop and ask.
- **Re-measure before continuing** — source HEAD SHA, folder existence at the old and new paths, `git status` — and stop on any mismatch you cannot explain. Two mismatches are explained:
  - **Step 4 committed, plan not updated**: HEAD differs from the recorded SHA, but `HEAD^` equals it, HEAD's message carries the plan `id`, and `git diff --name-status <recorded> HEAD` shows only the planned removals and mixed-file edits → mark step 4 `done` with HEAD as the new SHA.
  - **Step 3 rerun into its own sidecar**: the sidecar folder exists, holds this plan file and is in `createdPaths[]` → it is this plan's own folder, not a collision. Step 3 has two commits, so check them in order: if the plan (or the sidecar's HEAD, whose message carries the plan `id` and whose diff from its parent touches only the marker) shows the **marker commit** and the step-3 gate passes against the import commit, mark the step `done`; if only the **import commit** exists (HEAD carries the plan `id`, no marker commit yet) and the gate passes against it, continue with the marker; otherwise remove the uncommitted copies (`git -C <sidecar> status` lists them; delete only paths from the inventory) and copy again.
- A partial cross-drive copy is handled by the move script (step 5).

## Rollback

**Starting a rollback** writes `rollback.started`, the shape and every rollback step as `pending` into the plan before the first step runs, and each step is marked `done` (or `failed`) before the next — so an interrupted rollback continues through `/egsidecar resume` instead of starting over (see *Resume*). **Finishing a rollback closes the plan**: after its last step is `done`, write `rollback.finished` (time) and `state: "rolled-back"`. A plan in that state is terminal — `resume` and `status` report it and stop; they never continue the forward steps from it. Converting again starts a new plan (new `id`) from step 0.

**Before step 7** — in this order (Layout B, and Layout A with a new top folder; the keep-the-old-path shape follows below):

1. **Move the source back first** (if step 5 ran): the reverse of the move script, with the same checks. Verify at the old path: same HEAD SHA, `git status` as expected, the files in `<backup>/untracked.txt` present. Do not continue until this passes.
2. **Restore the docs in the source**: `git revert` the removal commit. `git reset --hard <recorded SHA>` only for a local commit that was never pushed (`git branch -r --contains <commit>` is empty), and only with confirmation. Restore untracked and ignored docs from `<backup>/docs/` (check against `docs.sha256`). Doc edits made in the sidecar after the conversion are not in the source: offer to copy them back first.
3. **Restore settings** from `<backup>/settings/` (each file's hash recorded in the plan).
4. **Delete the sidecar last, and only when no git root remains inside it**: list every `.git` below the sidecar folder other than its own. If any exists — the source, a worktree, any nested clone — refuse and say which. A sidecar that still contains the source is never deleted. Move `.egsidecar-plan.json` into the backup folder and update `plan-location.txt` before deleting.

**Layout A in the keep-the-old-path shape** needs its own order, because the old path is the sidecar itself — the source cannot move back there while the sidecar exists, and the sidecar is not deleted while the source is inside it:

1. **Move the source out** of the sidecar to a temporary sibling name under the same parent (e.g. `<old name>.egsidecar-rollback`; it must not exist), with the move script's checks. Source worktrees kept in the sidecar (e.g. `wt/`) move out too, with `git worktree move`. Verify there: same HEAD SHA, `git status` as expected, the files in `<backup>/untracked.txt` present. Do not continue until this passes.
   - **Then move the plan file out too**: `.egsidecar-plan.json` into the backup folder, and rewrite `<backup>/plan-location.txt` to its new path. Steps 3–5 still need what it recorded (the removal commit, the settings backup hashes), and an interrupted rollback finds it again through `plan-location.txt`. Keep updating it there.
2. **Delete the sidecar** at the old path, under the same refusal as above: no `.git` other than its own may remain inside it. Offer first to copy back doc edits made in the sidecar after the conversion.
3. **Rename the source back** from the temporary name to the old path (same drive: a rename).
4. **Verify at the old path**: same HEAD SHA, `git status` as expected, the untracked files present; `git worktree repair` if the source has linked worktrees.
5. **Restore the docs and settings**: `git revert` the removal commit (reset only as in step 2 above), restore untracked and ignored docs from `<backup>/docs/` against `docs.sha256`, and restore settings from `<backup>/settings/`.

The bundle restores the committed history if anything else went wrong (`git clone <bundle>`); `<backup>/git-meta/` restores config, hooks and `info/exclude`. It is not a full repo-state restore — untracked files come only from the backup's file copies.

**After step 7:** remote state is not rolled back automatically — list what was pushed where and let the user decide.

## Deferral

Declining or postponing a conversion is recorded as a row in `<scope-root>/PM/NNN_seed_migration_triggers.md` (option: Layout A/B conversion · why deferred · trigger · adoption work), so it is offered again on its trigger, not on every run.

## Out of scope

- A ↔ B conversion.
- Several source repos in one run (the plan's `sources[]` holds one entry).
- Editing Codex / Antigravity / editor configuration automatically (listed only).
- Rewriting or scrubbing published history.

## Report

A few lines: from layout → to layout (scanner verdict) · history option and the provenance SHA · paths moved / kept / bridged, with untracked and ignored counts · branches carried, merged first or accepted as lost · settings keys rewritten (count) · worktrees repaired · remote actions taken or declined · that the removed docs remain in the source history · where the backup is, and that it stays until the user deletes it · in a multi-peer repository, the note for the other peers (step 0.4 *Peer scope*).
