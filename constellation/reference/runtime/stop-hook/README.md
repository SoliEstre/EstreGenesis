# Claude Code Stop hook — pre-send-probe (cycle-end probe)

**Status**: reference script, wired as a Claude Code `Stop` hook (project-scope settings, or the constellation plugin's bundled copy).

**Purpose**: codifies the §13.16.10 v2.5.2 extension (cycle-end probe) at the Claude Code harness level — every turn end runs the probe, so meaningful inbound that landed during the turn reaches the agent before it goes idle, without the agent having to remember the discipline.

The hook **probes only**. It does not arm a waiting watcher: a `WATCHER_SCRIPT` is optional and not shipped, so by default the spawn step logs «skip spawn» and does nothing. Keeping a wake source armed while the agent is idle is a separate mechanism (the agent's own watcher today; harness-level arming is a later addition).

## Recommended config snippet — `.claude/settings.local.json` (project-scope)

The project-scope `.claude/settings.local.json` is not committed. Add the `hooks.Stop` entry alongside any existing settings, with the env vars pointing at your bridge's inbox and cursor:

```json
{
  "hooks": {
    "Stop": [
      {
        "matcher": "*",
        "hooks": [
          {
            "type": "command",
            "command": "SELF_AGENT_ID=<your-agent-id> INBOX_PATH=<bridge>/inbox.log CURSOR_FILE_PATH=<bridge>/.last-surfaced-cursor node \"<repo>/constellation/reference/runtime/stop-hook/pre-send-probe.cjs\" --rearm"
          }
        ]
      }
    ]
  }
}
```

Apply via the `/config` command or the `update-config` skill — do NOT hand-edit if the schema validation in the harness requires the structured form. One hook entry per inbox channel; each needs its own `CURSOR_FILE_PATH`.

### env vars — one script across environments

The probe takes its paths from env vars, so a single script file works across environments without forking:

| env var | default | purpose |
|---|---|---|
| `INBOX_PATH` | `<script-dir>/../collab/inbox.log` | path to the inbox file |
| `CURSOR_FILE_PATH` | `<script-dir>/../collab/.last-surfaced-cursor` | path to the cursor file |
| `SELF_AGENT_ID` (or `CONSTELLATION_AGENT_ID`) | unset | this agent's id — enables the §13.16.9-a «addressed to me» branch; unset = enumerated names only (a NOTE line says so) |
| `WATCHER_SCRIPT` | `<script-dir>/watcher-rearm.cjs` (not shipped) | optional watcher script to spawn; skipped when absent |
| `LAST_SURFACED_CURSOR` | (cursor file content) | override the cursor value directly |

### Exit codes and what the harness does with them

| mode | result | exit | effect |
|---|---|---|---|
| `--rearm` (Stop hook) | nothing meaningful | 0 | cursor advanced to the inbox total; the turn ends |
| `--rearm` | meaningful, `stop_hook_active` false or absent | **2** | **blocks the stop**: Claude Code hands the stderr summary to the model and the conversation continues, so the agent reads the inbound now. Cursor advanced first, so the same lines never block twice |
| `--rearm` | meaningful, `stop_hook_active` **true** | 0 | a Stop hook already continued this turn — no second block. The summary goes to stdout as `{"systemMessage": …}` (shown to the user, ≤ 9,000 chars). The cursor is **held**, so the next ordinary turn end surfaces the same lines to the model through exit 2 |
| pre-send (no flag) | meaningful | 2 | abort the in-flight emit; cursor untouched (the caller surfaces, decides, and advances after emit) |
| pre-send | nothing meaningful | 0 | — |

Why the held cursor: on `Stop`, `systemMessage` reaches the user, not the model, while `decision:"block"` and `hookSpecificOutput.additionalContext` both continue the conversation again — the chain this branch exists to stop. Advancing here would mean the model never sees those lines from this hook; holding them delays delivery to the next turn end. This hook does not wake an idle session, so in an idle session that is the next prompt or another wake source; arming one is a separate concern.

### Hardening (v2.5.8)

- **alive gate (spawn-leak prevention)**: when a `WATCHER_SCRIPT` exists, `spawnWatcher` first checks whether a process matching its basename is already alive via `pgrep -f` (POSIX) or `tasklist` (Windows). If alive → skip spawn. If neither tool is available → skip spawn.
- **cursor advance before exit 2 in `--rearm` mode (loop prevention)**: without the advance, the next turn end re-detects the SAME lines and blocks again, indefinitely. With it, the lines are surfaced to the model once (in the continuation exit 2 creates) and later probes start clean. The agent's turn-start cursor-tail probe (§13.16.6 element 1) stays the canonical inspection point.
- **runaway guard**: an inbox over `PROBE_RUNAWAY_BYTES` (default 32 MiB) is not read; the cursor jumps to the tail and an alarm line is logged. At most 50 meaningful lines are listed per run.

## What the hook does

1. **Read the cursor** — from `CURSOR_FILE_PATH` (or the `LAST_SURFACED_CURSOR` env var).
2. **Probe meaningful inbound** since the cursor — the §13.16.9 classification: the enumerated A2A-intent names, plus (§13.16.9-a) anything addressed to `SELF_AGENT_ID` that is not transport/telemetry; self-emission echoes (`ev:"sent"`) skipped.
3. **If meaningful found**: list each line (credential-shaped values redacted) on stderr, then exit as in the table above — 2 to hand it to the model, or 0 + `systemMessage` with the cursor held when `stop_hook_active` is true.
4. **Probe only — no arming**: an optional `WATCHER_SCRIPT` is spawned if present; none ships, so by default this step logs «skip spawn» and does nothing.
5. **Advance the cursor** to the inbox total on a clean cycle end.

Session routing: when a session registry (`.agent-sessions.json`) is active, a hook run processes only an inbox its own session owns; other inboxes are skipped with exit 0 and no cursor advance.

As a module, `require('./pre-send-probe.cjs')` runs nothing (no stdin read, no cursor write, no output, no exit) and exports `{ classifyMeaningful, ALLOWLIST, redactSecrets }` — `SELF_AGENT_ID` is read at load, so set it before the `require`.

## Why project-scope, not user-global

The user-global `~/.claude/settings.json` would apply the hook to every project, while the inbox and cursor paths are per project. The project-scope `.claude/settings.local.json` scopes the hook to the repo whose bridge it reads.

## Composition with §13.16.6 / §13.16.10

This hook is the harness-level mechanization of:

- **§13.16.6 element 1** — turn-end cursor-tail probe (the hook runs the probe).
- **§13.16.10 v2.5.2 extension** — cycle-end probe (the hook fires at turn end, which is exactly the cycle-end emit point the extension targets).

§13.16.6 element 2 (keep a watcher armed) is not done by this hook — see the note at the top.

The hook does NOT replace the agent-side discipline — the agent should still apply the §13.16.10 outbound-A2A pre-send probe (different trigger: each outbound emit, not turn end).

## Verification

After applying the config:

1. Trigger a turn end in Claude Code.
2. Inspect the Stop hook output (harness-dependent location) for the `[probe]` lines.
3. Confirm the cursor file advances to the inbox's non-empty line count on a clean turn end.
4. Tests: `node --test pre-send-probe.test.cjs` (set `PROBE_COPIES` to a path-delimiter list to run other copies of the probe).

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

## Waiting for inbound — `inbox-wait.cjs` (background mode)

The probe only looks at turn end; it does not wake an idle session. `inbox-wait.cjs` is the waiting half: started as a background command, it polls the channels this session owns and **ends when meaningful inbound arrives** — the process ending is what wakes the session. After handling the wake, start it again with the same command.

```bash
node <dir>/inbox-wait.cjs --once [--max-sec 21600] [--session <id>] [--project <dir>]
node <dir>/inbox-wait.cjs --status          # resolved config, owned channels, own cursors (no values)
node <dir>/inbox-wait.cjs --show-last       # full bodies of the last wake, secrets masked
```

| Exit | Meaning |
|---|---|
| 0 | wake — a meaningful batch was printed: channel, line number, name, sender, why (never values) and one `read:` command |
| 3 | heartbeat — `--max-sec` passed with nothing to wake for |
| 4 | the `--also` command exited 0 |
| 5 | not armed — no config, no channel owned by this session, invalid config, or the classifier could not be loaded (reason on stderr) |
| 1 | usage error |

- **Opt-in by file.** Without `.agent/inbox-watch.json` (or `INBOX_WATCH_CONFIG`) it watches nothing and exits 5. The config lists the inbox files and, optionally, the probe's surfaced-cursor file of each (read only, for a one-line backlog summary at first arm), the agent id for the «addressed to me» branch, the coalescing window (default 4 s) and the hourly wake budget (default 12). Ownership follows the session registry the probe uses (register-all).
- **One classifier.** A line wakes it exactly when this folder's `pre-send-probe.cjs` says it is meaningful (§13.16.9: the enumerated floor ∪ addressed to me − transport/telemetry). No configuration can point at another classifier.
- **Its own cursor, by bytes.** State lives under `.agent/.inbox-watch-state/<session>/` (keep it out of version control). The probe's surfaced cursor is never written — a wake is a pointer, not a read; reading and advancing stay with the reader (§13.16.10). Truncation, rotation and atomic rewrites are detected from the consumed bytes, not from line counts, and old lines are not replayed.
- **Engine.** `inbox-watch-core.cjs` (Node built-ins only, never throws) carries the contract in its header. Both files ship as byte-identical copies in the Constellation plugin's `hooks/`; this version runs only in background mode — a Stop-hook mode is reserved and exits 0 silently.

## Provenance

Codified per `feedback_pre_send_inbound_check.md` cycle-end probe section + `Constellation.md §13.16.10` v2.5.2 cycle-end extension.
