---
name: egstatus
description: "Re-declare this project's EstreGenesis status for readers outside the conversation — regenerate .agent/eg-status.json (seed tier/version, edition, harness tier, pace, module toggles with their provenance, Corporate roster state, a freshness ledger of every input) and .agent/board.json (the board this project hosts, the boards it joins, or an explicit «no board») by running the deterministic writer scripts/egstatus.cjs. Invoke after a seed bootstrap/upgrade, after a toggle marker or the Corporate roster changed, after a board's start script or join declaration changed, when a status consumer reports the files stale, or via /egstatus. Never edit the two files by hand: change the inputs and rerun."
---

# /egstatus — regenerate the derived status files

Two files under the project's `.agent/` let a reader that is not in this conversation (an editor extension, a dashboard, another agent) show the project's EG state without parsing prose:

| File | Says | Contract |
|---|---|---|
| `.agent/eg-status.json` | adoption, seed header, edition, harness tier, pace, superscalar/speculation/subscaler toggles, Corporate roster state, pointers to board declarations, and an `inputs[]` ledger (size · mtime · sha256 per input) | `../../schemas/eg-status.v1.schema.json` |
| `.agent/board.json` | `own` (the board this project hosts) · `joins[]` (boards it attaches to) · `own:null` + `joins:[]` = «no board» declared | `../../schemas/board.v1.schema.json` |

Both are **derived**: one program writes them, whole-file, only when the content changed. The normative description is `Constellation.md` §13.32.7. This skill runs the program; it does not compute or write any field itself.

## 1. Run the writer

From the project root (paths relative to this skill's base directory):

```
node ../../scripts/egstatus.cjs --root <project root>
```

- Add `--json` for a machine-readable report, `--dry` to see both documents without writing.
- `.agent/` missing → the writer exits 0 and creates nothing. That is correct for a project that has not adopted EG; do not create the folder to make it write.
- The writer never walks up from the root you give it. In a nested repository, pass the inner project's root.

Exit codes: **0** done (written or unchanged) · **2** `eg-status.json` done but `board.json` skipped and left as it was — read the warning (usually: a board folder whose start script has no literal `PORT`, several board folders and none named before, a join declaration the writer cannot read completely — missing agent id or role, conflicting addresses, `main` role, `local` on a remote address —, or the board document failing its own schema or secret check) · **1** failed: neither file was touched (the warning says why: the eg-status document failed its schema or secret check, a tracked copy, an `eg-status.json` with a newer `schema`). One exception: «inputs kept changing» (three attempts used up) also exits 1, and there the last attempt's files are in place and may be stale — rerun.

## 2. Report what it said

Relay the two states (`written` / `unchanged` / `removed` / `no-board-evidence` / `skipped`) and every warning, verbatim. Do not paraphrase a skipped board into «no board» — a missing `board.json` means *no contract*, and only `own:null` + `joins:[]` means «no board».

## 3. When a value looks wrong

Fix the **input**, then rerun — never the derived file:

- seed fields / edition / harness tier / pace → the seed header in `.agent/seed_prompt.md`, or the HTML marker comment in the first 10 lines of `AGENTS.md` / `.agent/rules.md` (`<!-- eg-seed: tier=…; version=vX.Y.Z; edition=…; harness-tier=…; pace=… -->`). Prose is never read.
- toggles → `.agent/superscalar.json` · `.agent/speculation.json` · `.agent/subscaler.json` (or the toggle skills that write them; with peers registered, the peer's own files under `.agent/peers/<name>/` — the report's `source` names which). A value reported with basis `invalid` means the marker exists but is broken — repair it; the writer deliberately does not fall back to the default.
- pace / toggles with basis `resolver` → `.agent/corporate.json` `defaults` (Corporate).
- own board → the board folder's start script (`PORT`, `WS_PRIMARY_AGENT`, `WS_BIND`), `backends.json` (`board`, `boardTitle`), `access.json` (`expose`). Only live assignments count: `$env:NAME = …` in `.ps1`, `NAME=…` at the start of a command in `.sh`, `set NAME=…` in `.cmd`/`.bat`; comment lines are ignored.
- a join → the join folder's `collab.host` (one line `host:port` or URL) and/or `join.env` (`COLLAB_HOST` or `CONSTELLATION_WS_URL`, `WS_AGENT_ID`, `WS_ROLE`, optional `JOIN_ID`, `JOIN_TITLE`). Never put a key in `join.env`; the writer drops everything but scheme, host and port from an address and refuses to write anything key-shaped.

## 4. Declaring «no board»

Only when it was actually decided that this project runs and joins no board:

```
node ../../scripts/egstatus.cjs --root <project root> --board-none
```

The declaration persists on reruns while no board evidence exists; it is refused when a board folder or a join declaration is present — including a join folder (`collab.host` or `join.env`) the writer could not turn into an entry.

With several board folders, name one once with `--own-dir <folder>`; later runs without the flag keep the folder the current declaration names.

## Boundaries

- The files are machine-local: the writer adds them to the repository's `info/exclude` and refuses to write a copy that git already tracks. It never edits a tracked `.gitignore`.
- The writer opens no key file except to read the 3-byte kind prefix of a join's key file (to derive the expected role when `WS_ROLE` is not declared), and never opens `key.json`, `ws-keys.json`, `operators.json` or `access.json` beyond the one `expose` flag.
- Plugin versions are not in these files (they are per user and per harness); readers take them from the harness.
