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
- **Engine.** `inbox-watch-core.cjs` (Node built-ins only, never throws) carries the contract in its header. The files ship as byte-identical copies in the Constellation plugin's `hooks/`.

## Staying armed without a model re-arm — hook mode and the turn-end guard

Background mode depends on the model starting the watcher again after every wake. Two Stop hooks remove that dependency on Claude Code: the same `inbox-wait.cjs` run as an **asyncRewake** hook (the harness keeps it running in the background after the turn ends; exit 2 wakes the idle session with its stderr), and `watch-guard.cjs`, a normal Stop hook that checks at every turn end that an inbox wake source is armed.

```jsonc
// .claude/settings.local.json — or use the plugin, which carries both entries
"env": { "INBOX_WAIT": "1" },
"hooks": { "Stop": [
  { "hooks": [{ "type": "command", "command": "node \"<dir>/inbox-wait.cjs\" --lease-sec 21600", "asyncRewake": true, "timeout": 21720 }] },
  { "hooks": [{ "type": "command", "command": "node \"<dir>/watch-guard.cjs\"", "timeout": 15 }] }
] }
```

**Hook mode** (`inbox-wait.cjs` without a mode flag, Stop input on stdin):

- **Two opt-ins.** It works only when env `INBOX_WAIT` is `1`/`true` **and** the watcher config exists. Without either it exits 0 at once with no output and no files — the plugin can carry the entry for everyone. An `INBOX_WAIT` found only in the committed `.claude/settings.json` is ignored (its `env` reaches every collaborator); put it in `.claude/settings.local.json` or the user settings. Unattended sessions stand down: `claude -p` waits for asyncRewake hooks. Unattended means `CLAUDE_CODE_SESSION_ATTENDED=0`; on a harness that does not set that variable, only a known non-interactive `CLAUDE_CODE_ENTRYPOINT` (`sdk-cli` — a `claude -p` run — `sdk-ts`, `sdk-py`) counts, and an entrypoint not in that list is treated as attended rather than silenced. A Stop input without a session id stands down too. These gates are one function, `hookRouteOn` in `inbox-watch-core.cjs`, which the hook and the turn-end guard both call (a test runs both processes over the same cases and fails when they disagree).
- **Generations.** Every turn end starts a new generation for its `session_id`; the older one of the same session exits 0 within one poll (`superseded`). Other sessions are not affected.
- **First-poll grace (2 s).** The probe of the same turn end delivers what arrived during the turn and advances its surfaced cursor first. A channel whose own cursor is behind the surfaced cursor re-arms from there, so lines the probe has just delivered do not wake the session a second time.
- **Wake.** A meaningful batch (same classifier, coalescing window and hourly budget as background mode) is printed to stderr and the hook exits 2. Values are never printed. The wake counts toward the harness's limit of consecutive Stop-hook continuations (8 by default, shared with every other Stop hook that continues or wakes the session, such as an idle rewake). A generation keeps running while the next turn runs, until that turn's end supersedes it: inbound that arrives during a running turn can end it with a wake there (how the harness delivers a wake while a turn is running has not been measured), and the probe still surfaces the same lines at that turn's end.
- **Lease (provisional).** After `--lease-sec` (default 21600) with nothing to wake for it exits 2 with a one-line notice, so the following turn end re-arms it instead of the hook timeout killing it silently. Keep `timeout` above the lease (lease + 120 s). How long the harness keeps an asyncRewake child alive is not documented and has been observed only up to 3120 s; the default will be revised from measurements. `INBOX_WAIT_LEASE_SEC` may shorten it, never lengthen it.
- **Quiet lease.** A lease wake is a Stop-hook wake too, and the harness's consecutive-continuation limit resets only when the model calls a tool — an empty lease wake ends without one. Consecutive lease ends are therefore counted (`leaseStreak` in the record: carried on only when the previous generation ended with `lease`; a wake, a person's turn or a failure resets it), and the 4th in a row exits 0 as `lease-quiet` instead of waking, so the rest of the limit stays with real wakes. An idle session stays armed for four leases (about 24 h at the default) and then waits for the next prompt; that prompt's turn end arms it again and the turn-end guard reports the quiet stretch once.
- **Failures once.** An invalid config, an unavailable classifier, no configured channel, or a configured channel no registered session owns wakes once per (config bytes, reason); later generations with the same cause exit 0. A session that owns nothing because other sessions own the channels exits 0 quietly.
- **Records.** Under `.agent/.inbox-watch-state/<session>/`: `hook-gen` (current generation), `hook-<gen>.json` (pid, start, pulse every 20 s, lease end, `leaseStreak`, and `exit: { reason, at }` — `woke`, `lease`, `lease-quiet`, `superseded`, `fatal`, `fatal-quiet`, `not-owner`), `fatal.json`, `hook.log`. A record without an exit and with a stale pulse is a generation that died. The pulse is written on either clock (monotonic or wall-clock elapsed), so a suspend does not leave a live generation looking stale.

**Turn-end guard** (`watch-guard.cjs`, synchronous Stop hook, always exit 0):

- Silent when the session is unattended (the hook's own rule above — a `claude -p` run is never blocked), when the session is not joined (no config), when `guard.mode` is `off`, or when every channel belongs to another session.
- **Only inbox wake sources count:** a live hook generation of this session, or a background task in the Stop input's `background_tasks` of type `shell` or `monitor` (Monitor scripts are labelled `monitor` from Claude Code 2.1.329 on) whose command runs the background watcher — by default a command naming `inbox-wait.cjs` with `--once` (a log tail, `--status`, `--show-last` or a test run naming the file does not count); with `guard.markers`, a command containing one of the markers. A generation record whose pulse is dated more than one pulse period in the future is invalid (neither alive nor dead), and a record's pulse period is read up to 10× the default (200 s), so a damaged `pulseMs` cannot keep a record alive. An idle-rewake sleeper or any other asyncRewake hook is not an inbox wake source.
- **Not armed, by default** → a **notice**: one `systemMessage` line whose text is the exact background command that arms the watcher. It is shown to the person and does not continue the turn, and it is not repeated at every turn end — only when the state changes (the first unarmed turn end, an unarmed turn end after an armed one, or a different cause) or when the last notice is an hour old (the last notice is kept in `guard.json`). Why notice and not block: a joined seat that never armed a watcher would otherwise pay one continuation at every turn end, for as long as it stays joined; the lean default is to tell the person and leave the turn alone.
- **Not armed, block** → one `{"decision":"block"}` with the same command, at most once per turn (one continuation). This is the default only on the **hook route** — the hook's own gate (`hookRouteOn`): `INBOX_WAIT` set, a session id, an attended session, and the opt-in not only in the committed `.claude/settings.json`. That session asked for the Stop-hook watcher, so a turn end with no live generation of it is a fault worth a continuation. On that route the guard first waits up to 2.5 s for this turn end's new hook generation; when the hook would stand down it neither waits nor calls the session opted in. `guard.mode` overrides the default either way (`"block"`, `"notice"`, `"off"`).
- Neither the notice nor the block when `stop_hook_active` is true — the first Stop of that chain already surfaced it. Without a `background_tasks` array and without the hook route it cannot observe arming and stays silent.
- **Watcher died** (a generation with no exit record and a stale pulse) → one `systemMessage` per generation, never repeated, never a block. A generation that recorded `woke` is a normal end: nothing is said after a normal wake. A generation that ended `lease-quiet` → one `systemMessage` too (inbound waited for this turn end).
- **Cannot arm** (the failures above) → a `systemMessage` line at every turn end, visible to the person without waking or continuing the turn.
- Config: `"guard": { "mode": "block" | "notice" | "off", "markers": ["my-waiter"] }` in the watcher config (no `mode` = notice, or block on the hook route; no `markers` = the default rule above). It writes only `guard.json` (generations it reported, and the last notice) in the session's state folder.

Tests: `node --test inbox-wait-hook.test.cjs watch-guard.test.cjs` (each case also runs against copies with one deliberate break, which must fail).

## Provenance

Codified per `feedback_pre_send_inbound_check.md` cycle-end probe section + `Constellation.md §13.16.10` v2.5.2 cycle-end extension.
