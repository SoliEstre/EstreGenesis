# Claude Code Stop hook — pre-send-probe + watcher rearm

**Status**: configuration artifact, project-scope, gitignored under `/assets/` per `.gitignore`.

**Purpose**: codifies §13.16.10 v2.5.2 extension (cycle-end probe + watcher rearm) at the Claude Code harness level — every turn-close automatically runs the probe + rearm so the agent does not need to remember the discipline volitionally.

## Recommended config snippet — `.claude/settings.local.json` (project-scope)

The project-scope `.claude/settings.local.json` is gitignored. Add the `hooks.Stop` entry alongside any existing `permissions` block:

```json
{
  "permissions": {
    "allow": [
      "Bash(git push *)"
    ]
  },
  "hooks": {
    "Stop": [
      {
        "matcher": "*",
        "hooks": [
          {
            "type": "command",
            "command": "node \"c:/Dev/EstreGenesis/assets/scripts/pre-send-probe.cjs\" --rearm"
          }
        ]
      }
    ]
  }
}
```

Apply via the `/config` command or the `update-config` skill — do NOT hand-edit if the schema validation in the harness requires the structured form.

### env-var form (v2.5.8) — share one script across environments

The probe script (`assets/scripts/pre-send-probe.cjs`) supports env-var overrides so a single script file works across EG, main-upstream, Hermes, and downstream adopters without forking. Set any of these before the script runs:

| env var | default | purpose |
|---|---|---|
| `INBOX_PATH` | `<repo>/assets/collab/inbox.log` | path to the inbox file |
| `CURSOR_FILE_PATH` | `<repo>/assets/collab/.last-surfaced-cursor` | path to the cursor file |
| `WATCHER_SCRIPT` | `<repo>/assets/scripts/watcher-rearm.cjs` | path to the watcher fallback script (skipped if absent) |
| `LAST_SURFACED_CURSOR` | (cursor file content) | override the cursor value directly (existing) |

Example for an adopter whose paths differ — set the env vars inside the Stop hook's command:

```json
{
  "hooks": {
    "Stop": [
      {
        "matcher": "*",
        "hooks": [
          {
            "type": "command",
            "command": "INBOX_PATH=./examples/ws-inbox.jsonl CURSOR_FILE_PATH=./examples/.ws-inbox-cursor node \"<repo>/assets/scripts/pre-send-probe.cjs\" --rearm"
          }
        ]
      }
    ]
  }
}
```

With env-var form, no fork is required — every environment uses the same `pre-send-probe.cjs` script; only the env vars in the hook command differ.

### Hardening (v2.5.8)

- **alive gate (spawn-leak prevention)**: the script's `spawnWatcher` checks whether a watcher process matching the script's basename is already alive via `pgrep -f` (POSIX) or `tasklist` (Windows). If alive → skip spawn. If neither pgrep nor tasklist is available → skip spawn ("agent-side rearm is canonical"). Without this gate, every turn-close would stack a fresh background watcher.
- **cursor advance on meaningful in REARM mode (infinite-loop prevention)**: when the cycle-end probe (`--rearm`) finds meaningful inbound, the script still ADVANCES the cursor before exiting 2. Rationale: without advance, the next turn-close re-detects the SAME meaningful inbound and the exit-2 chain repeats indefinitely. With advance, the meaningful is logged once (stderr → agent sees on next turn's input surface), and subsequent probes start clean. The agent's turn-start cursor-tail probe (§13.16.6 element 1) is the canonical inspection point — Stop hook's job is LOG + advance, not perpetual block. (Pre-send mode unchanged — that mode's exit 2 is meant to abort the in-flight emit; the caller surfaces + decides + advances after emit.)

## What the hook does

1. **Read current inbox.log cursor** — from `assets/collab/.last-surfaced-cursor` (or `LAST_SURFACED_CURSOR` env var).
2. **Probe meaningful inbound** since cursor — using the §13.16.9 v2.5.2 4-group classification (A2A-intent allowlist only; transport/liveness/handshake/notice/board-directed UX residual all filtered out).
3. **If meaningful found**: log details to stderr (the Stop hook's output is the next-turn agent's input surface — the agent sees the probe result at next turn-start).
4. **Spawn fresh background watcher** if no alive watcher remains (best-effort — looks for `assets/scripts/watcher-rearm.cjs`; if absent, the agent-side rearm remains canonical).
5. **Advance cursor** to current inbox total on clean cycle-end (probe result clean).

## Why project-scope, not user-global

The user-global `~/.claude/settings.json` would apply the hook to every project — undesirable when the hook's path is EG-specific (`c:/Dev/EstreGenesis/assets/scripts/`). The project-scope `.claude/settings.local.json` scopes the hook to this repo only.

## Composition with §13.16.6 / §13.16.10

This hook is the harness-level mechanization of:

- **§13.16.6 element 1** — turn-end cursor-tail probe (the hook runs the probe).
- **§13.16.6 element 2** — unconditional watcher rearm (the hook spawns the watcher fallback).
- **§13.16.10 v2.5.2 extension** — cycle-end probe + watcher rearm (the hook fires at turn-close, which is exactly the cycle-end emit point the v2.5.2 extension targets).

The hook does NOT replace the agent-side discipline — the agent should still apply the §13.16.10 outbound-A2A pre-send probe (different trigger: each outbound emit, not turn-close). The Stop hook covers the turn-close trigger that the agent's outbound-emit-trigger probe does not.

## Verification

After applying the config:

1. Trigger a turn-close in Claude Code.
2. Inspect the Stop hook log (harness-dependent location) for the `[probe]` lines.
3. Confirm a watcher spawned (if `watcher-rearm.cjs` exists) or the "skip spawn; agent-side rearm is canonical" line otherwise.
4. Confirm `assets/collab/.last-surfaced-cursor` advances to the current `wc -l inbox.log` count.

## Reading the unread state from outside — `inbox-status.cjs`

A reader outside the agent loop (an editor status daemon, a dashboard, another harness) should call `inbox-status.cjs`, not the probe. It is read-only (no stdin, no cursor writes, no spawns), reuses the probe's §13.16.9 classification block by loading it from `pre-send-probe.cjs` at run time, and separates *skipped* / *unknown* from *clean* in both a `status` field and the exit code.

```sh
node inbox-status.cjs --dir <bridge folder> --json                # discover channels by standard bridge file names
node inbox-status.cjs --inbox <inbox> --cursor-file <cursor> --self-agent-id <id> --json
INBOX_PATH=… CURSOR_FILE_PATH=… SELF_AGENT_ID=… node inbox-status.cjs --json   # the hook's own env form
```

| exit | status | meaning |
|---|---|---|
| 0 | `clean` | at least one channel counted, none has unread meaningful inbound |
| 2 | `unread` | some channel has unread meaningful inbound (same meaning as the probe's exit 2) |
| 3 | `unknown` | some channel could not be counted — no consumer cursor, unparseable cursor, missing or unopenable inbox, suspected rotation (cursor > line count), a line after the cursor too large to parse, classifier not loadable — or a `--dir` could not be read |
| 4 | `skipped` | channels found, all skipped — ownerless under an active registry, owned by another `--session`, or that session unregistered |
| 1 | `error` | usage error, or no channel declared / discovered |

Precedence: unread > unknown > clean > skipped — one clean channel beside skipped ones is clean; 4 only when every channel was skipped. Unattached cursor files are listed but do not change the status.

`classifier.blockSha256` hashes the CLASSIFY block span the copy-parity check compares; `classifier.classifierSha256` hashes everything the tool evaluates (that block plus the `ALLOWLIST` definition outside it), so pin the latter to notice any change in what counts as meaningful. `--classifier <path>` evaluates that file's text as code: point it only at a trusted probe copy (the evaluated code may load only `crypto`), and never forward it from remote input such as an MCP tool argument.

Per channel it reports `inbox`, `cursorFile`, `cursor`, `total`, `unreadMeaningful[] {idx, name, from, source, at, why}` (no bodies), `owner {sessionId, role} | null`, `rotatedSuspect`, `agentId`, `selfAgentId`, `outbox`, `outboxCursor` (path, or `"memory"` for local-bridge), `outboxPending`, `undelivered`, and the bridge kind. Cursor unit and the reasoning behind each status: `Constellation.md` §13.16.6 («The cursor's unit — non-empty lines»). Tests: `node --test inbox-status.test.cjs`.

## Provenance

Codified per `feedback_pre_send_inbound_check.md` cycle-end probe section + `Constellation.md §13.16.10` v2.5.2 cycle-end extension.
