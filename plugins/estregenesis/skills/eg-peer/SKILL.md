---
name: eg-peer
description: "Peer scope for an agent-docs repository several people share — join as a named peer, see who is registered, move per-person settings out of the common layer, leave, rename, or fold the last peer back into a single-person repository. Each person's toggles, charter, handoff card and agent identity stay their own; a repository with no registration behaves exactly as before. Join measures the repository's layout first and, when the agent docs live inside the source repository (Layout C) and a second person is joining, strongly recommends moving them to a sidecar (/egsidecar) without blocking the join. Invoke when someone else starts working in the same agent-docs repository, when the user says join as a peer / my settings keep changing / whose card is this, or via /eg-peer [join <name>|status|migrate|lint|leave <name>|rename <old> <new>|collapse]."
---

# /eg-peer — one agent-docs repository, several people

A **peer** is one person (with their agents) sharing an agent-docs repository with others. With no registration the repository is single-peer and every file reads as it always did. The first `.agent/peers/<name>/peer.json` makes it multi-peer: from then on each checkout says who it is in `.agent/peer.local.json` (ignored), and every setting resolves as *that peer's* view — the peer's keys over the common file's. The rules live in one resolver, `peer-scope.cjs`; the file operations below are done by `scripts/eg-peer.cjs` beside it, so they come out the same every time:

```
node <this skill's base directory>/../../scripts/eg-peer.cjs <command> [args] [--root <agent-docs repo>]
```

What stays one person's: toggles (subscaler, superscalar, ooo, context-caching, context-watch, reanchor, idle-rewake, the Hyperbrief config and profile), the Corporate roster, a peer charter (`AGENTS.peer.md`), the handoff card, the activity-stream switch, and the agent identity the inbox watcher filters by. What stays shared: everything not named there — the governance documents, the decision ledger, the layout.

## join `<name>`

0. **Measure the layout first.** Read the recorded layout (the `layout:` line in `AGENTS.md`, the residency line in `<scope-root>/README.md`), then scan the agent-docs repository:
   ```
   node <this skill's base directory>/../../scripts/layout-scan.cjs --target <agent-docs repo> --no-siblings --text
   ```
   | Verdict | What to say |
   |---|---|
   | **A** or **B** (sidecar) | One line: the layout already keeps each person's agent files out of the source history. Continue. |
   | **C** (in-source) | Say it plainly, once, before registering: several people in a C repository put their settings changes into the code's pull requests, keep peer folders at the source root, and carry each person's handoff into the source history. **Strongly recommend** `/egsidecar` (A or B) — then continue the join either way. The recommendation never blocks. If the user declines, record it as one row in `<scope-root>/PM/NNN_seed_migration_triggers.md` (option: sidecar conversion · why deferred · trigger: a further peer joins) so it is offered again on that trigger, not on every run. |
   | **C** with the evidence line «possibly a pre-marker sidecar» | Do not recommend a conversion. Ask first whether this repository already is the sidecar (`/egsidecar` handles that case without moving anything). |
   | **unclear** | Do not treat it as C. Use the recorded layout; with no record, ask. |
   | **none** | No agent docs here — this is a new setup: `/eg-bootstrap`. |

   A recorded layout decides when it and the scan disagree (layout is per checkout, so a peer-mode repository can legitimately differ from one person's scan); state both.
1. **Public source, Layout C?** Ask once whether the source repository is public. If it is, propose `--private` as the default: the agent id is not written into the tracked `peer.json` (give it through `SELF_AGENT_ID` / `CONSTELLATION_AGENT_ID` in the environment instead), and this peer's handoff card is ignored. It is a proposal — the user may decline.
2. **Register and name:**
   ```
   node …/eg-peer.cjs join <name> [--agent-id <id>] [--private]
   ```
   Names: lowercase letters, digits and hyphens, not a reserved word (`common`, `default`, `shared`, `all`, `peers`, `workertables`, `unclaimed`, …). If the repository has a board, match the name to the start of that person's board agent id. The registration holds identity only — a new peer reads the current common defaults, never a copy of them. The script adds the ignore lines the resolver requires and that `.gitignore` lacks.
3. **First registration in a single-peer repository** → run `migrate` (below) as a dry run and show it.
4. **Second and later registrations** → if the layout is C, repeat the recommendation in one line.
5. **Parallel lanes in worktrees**: a new worktree has no `.agent/peer.local.json` (it is ignored). Pass `EG_PEER=<name>` to every lane, or its state goes to the holding area.

## status · lint

`status` prints the mode, the registered peers, this checkout's name and where it came from (file or `EG_PEER`), and the lint counts. `lint` runs the resolver's checks — an orphan or mismatched registration, one agent id claimed twice, a location or identity key left in the common layer, a missing ignore line, a layout marker inside a peer folder — and exits 1 on any failure. A recorded layout that differs from the scan is information here, not a failure. Also compare the reserved residency unit names (`peers`, `workertables`) with the source folders the repository ignores, and report a clash.

## migrate [`--apply`]

After the first registration, the common layer may still hold keys that belong to one person: state keys (an auto-demotion record), location keys (a handoff path) and identity keys (the inbox watcher's `selfAgentId` and `channels`). The dry run lists them; `--apply` moves them into this peer's files and copies the common handoff card to this peer's card when it has none (the common card stays for the others). Settings that are not per-person stay common.

## leave `<name>` · rename `<old> <new>` · collapse

`leave` removes a registration (and this checkout's name if it was that one); with none left the repository is single-peer again by construction. `rename` moves the folder and rewrites the registration. `collapse` folds the last remaining peer into the common layer — its overrides become the defaults — and returns to single-peer. Switching a setting **off** in a multi-peer repository is an explicit value (`{"on": false}`), not a deletion: deleting the peer file re-inherits the common value.

## When something refuses

The resolver refuses rather than guess: no name (`PEER_UNKNOWN`), file and environment disagree (`PEER_AMBIGUOUS`), an invalid name, an unregistered name, a registration that names someone else or does not parse (`PEER_LAYER_CORRUPT`). Pass the message on as it is and name the fix. A state write never refuses — it goes to `.agent/peers/.unclaimed/<host>-<hash>/` until the checkout is named.
