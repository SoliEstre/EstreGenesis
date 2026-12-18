#!/usr/bin/env node
// idle-rewake.cjs — wake the model once before the prompt cache goes cold, so /before-compact runs
// while the context is still cached (and before the harness's own idle compaction lands on a stale card).
//
// Why: Claude Code keeps the prompt cache for 1 hour on subscription plans (5 minutes on API keys /
// credits). Claude Code 2.1.290+ also runs «idle compaction»: with a 1-hour TTL it fires at 90 % of
// the TTL — about 54 minutes after the last cache activity (read from the 2.1.322 code) — when the
// context holds at least 200K tokens (env CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS, floor 100K), and
// compacts before the cache expires (setting `idleCompaction`, default on; `autoCompactEnabled`; env
// DISABLE_AUTO_COMPACT or DISABLE_COMPACT turns it off). That compaction fires the PreCompact hook
// (trigger "auto") but never the model-side /before-compact skill, so details that live only in the
// model's context are not written to the compact-handoff card first. This hook gives the model one
// turn to do that while the cache is still warm.
//
// Harness mechanism (observed on Claude Code 2.1.322–2.1.335): a Stop hook entry with
// `"asyncRewake": true` runs in the background (it implies async). When it exits 2, the harness wakes
// the model with a system reminder carrying the hook's stderr; in the transcript that turn starts with
// a non-sidechain `type: "user"` entry whose string content contains
// `Stop hook blocking error from command "Stop": <stderr>` (in a `claude -p` run it is an isMeta entry
// «Stop hook feedback: [<command>]: <stderr>» instead). With `timeout: 3120` the
// background hook was observed still running at 400 s (Claude Code 2.1.335); the full 3120 s has not
// been observed, so the 50-minute wait itself is not yet measured end to end. The hook entry schema
// has `asyncRewake` and `rewakeMessage`. Claude Code runs no Stop hook when the user interrupts a turn,
// so after an interrupt no sleeper is armed until the next turn that completes.
//
// Behaviour. At each turn end the hook arms a sleeper; if nothing happens in the session for
// `minutes` (default 50 — under the 1-hour cache TTL), it exits 2 with the message on stderr and the
// harness wakes the model. Any activity first makes the sleeper stand down (exit 0):
//   - each Stop that arms writes a new generation token into the session state file; an older sleeper
//     sees it within one poll and exits 0 (an unreadable state file is not read as «superseded»). A
//     Stop that stands down writes no token and supersedes nothing; the end-of-wait checks below cover
//     the turn it belonged to;
//   - a turn that is still running (no Stop yet), checked at the end of the wait:
//       position — any non-sidechain `user` or `assistant` line appended after the transcript's size
//         at hook start (clock-independent; recorded before the plugin route's wait);
//       clock — any such entry timestamped later than the arming time (no grace); the whole 8 MB
//         window is checked, because transcript timestamps are not monotonic;
//       pending tool call — the newest main-chain assistant message has a `tool_use` with no
//         `tool_result` yet (a long foreground call writes nothing to the main chain while it runs);
//       mtime — only when the position is unknown (the file shrank or was replaced since hook start):
//         an untimestamped user/assistant line after the newest pre-arming entry plus a file written
//         30 s or more after arming. Metadata lines Claude Code writes without timestamps at every
//         turn end and between turns (last-prompt, cost-state, bridge-session, …) never count;
//       unreadable — a transcript that cannot be read at the end of the wait counts as active;
//   - overslept: the wait ended more than one poll + 60 s late on the wall clock, or the monotonic
//     clock ran that much past the wait (machine sleep, a clock jump, a VM resume) — the cache is
//     already cold and the wake would pay a full uncached re-read.
// Background tasks (a background subagent, shell, Monitor or workflow launched on the main chain) do
// NOT count as activity, by design: the main conversation's cache cools while they run, and the wake
// refreshes the card (and the cache) before their notification arrives. The Stop input's
// `background_tasks` is logged at arming.
//
// Loop guard: the turn the rewake starts ends in a Stop too, and so does every turn after it that a
// notification, a peer message or a scheduled prompt starts. While `lastRewakeAt` is set, a Stop arms
// only if a HUMAN PROMPT was entered since the rewake — a prompt submitted through the session's own
// prompt input, nothing else:
//   (a) a non-sidechain `user` entry with origin.kind "human" (whatever it quotes, the wake text
//       included; whatever its content — an image-only prompt counts);
//   (b) the unflagged shape Claude Code before 2.1.208 writes for a typed prompt: a non-sidechain `user`
//       entry whose `version` is older than 2.1.208 (a missing or unparseable version does not count),
//       that is not `isMeta`, has no `origin`, no `sourceToolUseID`, no scheduled-prompt field
//       (`modelScheduledOrigin`, `wakeupSource`), is not a compaction summary (`isCompactSummary`), has
//       no tool_result part, has a text part, and none of whose text parts is harness text — leading
//       «<task-notification>», «<system-reminder>», «Stop hook feedback», «<local-command-stdout>»,
//       «<local-command-caveat>» or «[Request interrupted», or the default wake prefix «Stop hook
//       blocking error from command "…": [idle-rewake]» — or a slash command («<command-name>/…»);
//   (c) a non-sidechain `queued_command` attachment (a prompt typed while a turn was running, absorbed
//       into it) with origin.kind "human", or — without an origin, and only in an entry whose `version`
//       is older than 2.1.208 — with commandMode "prompt", not `isMeta`, no scheduled-prompt field, and
//       non-empty text that is not harness text.
// No entry whose `entrypoint` starts with «sdk-» (written by a headless SDK or `claude -p` run that did
// not inherit an interactive entrypoint) is a human prompt, whatever its origin.
// Why the version gate on (b) and (c): from 2.1.208 on, every origin-less prompt of the typed shape in
// the measurement below came from a headless run, never from an interactive session's prompt input. A
// headless resume of the session (`claude -p --resume <id>` from a cron job, CI or a local
// orchestrator) appends its prompt to the same transcript; without the gate rule (b) counted it and
// every fire of such a driver bought one more wake with nobody present. A headless resume is not a
// human prompt. Written by Claude Code 2.1.208 or later, its prompt carries no origin on every version
// measured (up to 2.1.322), so the gate excludes it; were a later version to stamp it origin.kind
// "human", only the «sdk-» entrypoint test would exclude it — not a run that inherited an interactive
// entrypoint (see «Headless runs» below). The gate reads the `version` of the binary that wrote the
// entry, not the session's: a resume run by a binary older than 2.1.208 (an outdated `claude` on PATH)
// that inherited an interactive entrypoint writes the legacy typed shape, cannot be told apart from a
// typed prompt, and counts by (b) — one wake per fire of such a driver.
// «Human» is what the transcript can show, not who pressed the keys: anything that submits through the
// session's prompt input — a person, or automation typing into the UI (a desktop driver typing into the
// window, Remote Control, an IDE «send to Claude» action) — is written with origin.kind "human" and
// counts by (a), one rewake per such prompt. The transcript does not tell the two apart (origin kinds
// measured over every local transcript: human, task-notification, peer, coordinator — nothing else).
// Everything else never re-arms: task notifications (queued or not), subagent hand-backs and peer
// messages (origin.kind "peer"), model-scheduled prompts (ScheduleWakeup, cron: `isMeta` without
// `origin`), skill expansions (`sourceToolUseID`), Stop hook feedback, cross-session idle notices and
// other harness meta, compaction summaries, slash commands without an origin, headless (resumed) runs
// written by 2.1.208 or later or from an «sdk-» entrypoint, and the wake entry itself (origin.kind "task-notification" in an interactive session, an `isMeta`
// «Stop hook feedback: … [idle-rewake] …» under `claude -p`).
// Why an origin-less slash command does not count although a person types most of them: a scheduled
// prompt whose text is a slash command fires through the same slash-command path, which writes the
// «<command-name>» entry without `isMeta` and with the submission's origin — none for a scheduled
// prompt (read from the 2.1.322 code; not observed in a transcript). The two cannot be told apart, and
// counting them would let a schedule set in a wake turn re-arm the guard at every fire. A person who
// enters only such slash commands after a rewake re-arms at the next typed prompt (origin.kind
// "human" on every typed prompt measured from 2.1.330 on); a slash command with origin.kind "human"
// counts by (a).
// No provenance is tracked: which tool call, task, subagent or schedule produced an event does not
// matter, so nothing has to be derived from the wake entry and nothing is lost when it leaves the scan
// window. A provenance rule (count «outside» events, exclude the wake turn's side effects by tool,
// task, agent and prompt ids) was tried before release; two loops got past it, and both are tests in
// idle-rewake.test.cjs («blocker A», «blocker B»): (A) a prompt scheduled in a wake turn fired later as
// an `isMeta` entry without `origin` and with a promptId of its own, and re-armed the guard; (B) after
// more than 8 MB of watcher-driven turns the wake entry had left the window, and the notifications
// derived from it looked like outside events.
// Measured (the 4 newest transcripts of the workspace this hook was built in, every non-sidechain
// user entry and queued_command attachment, counted by shape — keys, origin.kind, content part types
// and a leading harness tag; no message text recorded):
//   Claude Code 2.1.330–2.1.335: 23 typed prompts, every one with origin.kind "human" (22 `user`
//     entries, 1 queued_command); 0 typed prompts without it. The rest: 835 tool results, 58 task
//     notifications (the wake among them) + 7 queued, 2 peer messages + 1 queued, 15 compaction
//     summaries, 1 Stop hook feedback; no slash command.
//   2.1.220–2.1.329: 695 `user` + 126 queued typed prompts with origin.kind "human"; without an origin:
//     3 `claude -p` prompts (2.1.322, promptSource "sdk") — outside rule (b) by its version gate — and
//     159 slash commands (/compact, /model, skills; the last at 2.1.325; the 6 from 2.1.300 on all
//     local: /model, /effort; 11 other slash commands, all plugin-qualified skills, carried
//     origin.kind "human"), next to harness lines
//     of the same unflagged shape that rule (b) leaves out by their lead: 119 local-command stdout,
//     6 «[Request interrupted …».
//   before 2.1.220: 816 unflagged typed prompts (text or image+text) and 136 unflagged slash commands vs
//     96 with origin.kind "human"; 128 queued prompts without an origin (rule (c)) vs 26 with one.
//   No entry in the sample carried a scheduled-prompt field (modelScheduledOrigin, wakeupSource) or was a
//   fired scheduled prompt that could be identified as one. In the code (2.1.322) a scheduled prompt is
//   queued with `isMeta`, `modelScheduledOrigin` and `wakeupSource` and no origin; a fired plain-text one
//   is an `isMeta` `user` entry without `origin` (observed on 2.1.246) — excluded by (b).
// Measured for the version gate (every local transcript: 347 files across all projects, versions,
// entrypoints and key shapes only): origin.kind "human" first appears on typed prompts at 2.1.205
// (Desktop) and 2.1.207 (VS Code); the last origin-less typed prompt in an interactive transcript is at
// 2.1.207, in a file that already holds origin-human prompts; origin-less queued prompts end at 2.1.199.
// From 2.1.208 on, all 416 origin-less entries of the typed-prompt shape (2.1.226–2.1.322, 317 files)
// sit in files without a single origin-human prompt — headless runs: entrypoint sdk-cli 65, sdk-py 6,
// «x» 3, and an inherited claude-vscode 329 or claude-desktop 13 — while 2.1.300–2.1.336 interactive
// transcripts hold 422 typed prompts with origin.kind "human". No typed prompt with origin.kind "human"
// carried an «sdk-» entrypoint.
// «Since the rewake»: timestamped after `lastRewakeAt`, anywhere in the 8 MB window that is read (the
// last 8 MB of the transcript); this also catches a transcript replaced by a shorter one that grew back
// past the offset. `lastRewakeAt` is the arming time of the sleeper that fired, not the wake's own
// time: a prompt submitted while the final activity check runs (after it read the transcript, before
// the wake) is timestamped after the arming and counts, and any human prompt timestamped after the
// arming that already existed at the check stood the sleeper down (the check counts a human prompt in
// any shape as activity), so one found later was written during or after the check.
// Position does not decide for a line that has a timestamp, because a session reload
// can write old history again after the rewake: Claude Code may re-append the whole chain since the last
// compact boundary — same uuids, original timestamps, old origin-human prompts included — right after
// the session-load metadata lines. Measured (every local transcript, keys only): 1,688 origin-human
// prompts re-written in 3 transcripts on 2.1.207–2.1.309, every one under its original uuid and
// timestamp (none re-stamped); one block on 2.1.304–2.1.309 held 1,926 replayed lines followed by a new
// compact_boundary. A position test would read those prompts as entered since the rewake and buy one
// wake per reload with nobody having typed; by timestamp they lie before the arming, so re-appended
// history never re-arms. Only a line without a timestamp (none of the human prompts measured lacked one)
// is placed by position: at or after `rewakeOffset` (the transcript's byte size just before the rewake's
// final activity check) when that offset lies inside the window; when the offset is unusable — the
// window no longer reaches back to the rewake, or the file shrank or was replaced, or a state has no
// offset — it does not count. No human prompt since the rewake means «do not arm» (fail closed). The
// cost of trusting timestamps: a clock set back between the arming and a person's prompt hides that
// prompt, and the guard holds until a prompt is timestamped after the arming — one wake fewer, never
// one more. A human prompt
// that left the window was normally followed by the Stop of its own turn, which saw it, re-armed and
// cleared the guard; when it was not (that turn was interrupted, or wrote more than 8 MB itself), the
// guard holds until the next human prompt. Once a human prompt is seen, `lastRewakeAt` and
// `rewakeOffset` are cleared from the state so later Stops skip the check.
// Consequence: at most one rewake per human prompt (exceptions: a pre-2.1.208 headless resume, above,
// and a state lost to pruning — every Stop the guard holds renews the state file's mtime, so only a
// session that reached no Stop for 7 days loses it, and its next turn can then arm once with nobody
// present). A resident session driven only by peers, watchers,
// schedules or headless resumes is not re-woken until a prompt is submitted through its prompt input
// (by a person, or by automation typing into the UI, which counts as a person) — acceptable, because
// the first wake already ran /before-compact, and a watcher with a timeout (expiry, re-arm, wake,
// expiry, …) cannot repeat a wake with nobody present while it keeps reaching Stops. Turns those events start reach the card
// only at the next wake after a prompt is submitted, or at a manual /before-compact. A session hosted
// on the Agent SDK (an «sdk-» entrypoint, armed only with `allowHeadless: true`) gets at most one wake
// per session (bar the pruning exception above): its typed prompts carry no origin (measured: none of the 74 typed prompts with an sdk-cli or
// sdk-py entrypoint, 2.1.284–2.1.322, carries one) and cannot be told apart from a headless resume, so
// none of them re-arms.
// Fail closed: no `transcript_path` (Claude Code passes "" for a diskless session) or no readable
// transcript at hook start means «do not arm», because no activity check could run; with
// `lastRewakeAt` set, a transcript unreadable during the check, or an unreadable state file, also means
// «do not arm» (all logged).
//
// Unverified: whether Claude Code keeps a sleeping asyncRewake hook alive across /clear or a switch to
// another session in the same process. If it does, a sleeper armed in the old session watches the old
// transcript only and can wake the current conversation after `minutes` even while it is active.
//
// Wiring — two routes (when both are registered, the settings route normally wins: see route 2):
//   1. Settings entry — registering is the opt-in. Register it only in a per-user file
//      (`.claude/settings.local.json` or the user settings), never in the committed
//      `.claude/settings.json`: the hook ignores a registration only that file carries (see below), so
//      there it does nothing for anyone — and it would hand every collaborator a machine-local path:
//        "Stop": [{ "hooks": [{ "type": "command", "command": "node \"<absolute path>/idle-rewake.cjs\"",
//                               "asyncRewake": true, "timeout": 3120 }] }]
//      Quote the path: a path with a space splits, node exits 1, and an async hook that does not exit 2
//      surfaces nothing. timeout = minutes * 60 + 120 (3120 for the default 50). Raise it with
//      `minutes`. `rewakeMessage` is not needed: it is an internal field that only replaces the
//      «Stop hook blocking error from command "Stop":» prefix (the hook's stderr, marker included, is
//      still appended; the loop guard does not depend on the wake text — only human prompts re-arm, and the
//      wake entry is excluded by its shape).
//      Put a custom wake text in the config's `message` instead.
//   2. Plugin hook (`--plugin --max-min 50`): a plugin's hooks are active as soon as the plugin is
//      installed, so this instance runs only when env IDLE_REWAKE is "1" or "true" (set it per user in
//      `.claude/settings.local.json` → "env", which is not committed). `--max-min N` exists because the
//      plugin's `timeout` is fixed in its manifest: minutes above N are clamped to N (logged) so the
//      sleeper always finishes inside the timeout. A `--plugin` instance waits about 2 s, then stands
//      down («settings route active») if the state shows a settings-route arming in the last 10 s.
//      If the settings instance needs longer than that to arm, both arm and the later state write
//      supersedes the earlier sleeper — still one sleeper, but not necessarily the settings one.
//      The opt-in must not be placed in a committed settings file either: Claude Code applies the
//      `env` block of `.claude/settings.json` to every collaborator, so the hook ignores it there.
// The hook enforces that: when the committed `<project>/.claude/settings.json` opts in (env
// IDLE_REWAKE for a --plugin instance, for a settings instance a Stop command that runs this hook —
// «idle-rewake» in it, or this file's own path or name, so a renamed copy counts too) and neither `.claude/settings.local.json` nor `<userDir>/settings.json` (<userDir> =
// CLAUDE_CONFIG_DIR or ~/.claude) carries the same opt-in, it stands down («opt-in from committed
// settings ignored»). A copied hook belongs in a per-machine or git-ignored folder, registered by its
// absolute path.
//
// Headless runs stand down, unless the config says `allowHeadless: true`. Under that opt-in a session
// whose prompts are written with an «sdk-» entrypoint (an editor or tool built on the Agent SDK) is
// woken at most once per session: after the first rewake no prompt of it counts as human (see
// «Consequence» above), and each Stop logs that reason. The harness's own verdict
// comes first: Claude Code (2.1.296 and later) sets env CLAUDE_CODE_SESSION_ATTENDED for its hooks —
// "1" for an interactive session or an attended host (in the 2.1.335 code: a non-child session whose
// entrypoint is claude-vscode, claude-desktop, claude-desktop-3p, local-agent, ssh-remote, a remote_*
// session, …), "0" for everything else (a `claude -p` or SDK run, a nested child session, a
// background or daemon session).
//   - "0": stand down (measured: a `claude -p` run started from inside an interactive session sees
//     "0" while that session has "1", and its session_id differs);
//   - "1": arm, whatever the entrypoint;
//   - absent (a harness that does not set it): fall back to the entrypoint — stand down when env
//     CLAUDE_CODE_ENTRYPOINT is set and is not "cli", "claude-vscode" or "claude-desktop". Other
//     attended hosts (Desktop 3p, SSH remote, remote sessions) then need `allowHeadless: true`.
//     Measured: an interactive VS Code session sets "claude-vscode". `claude -p` sets "sdk-cli" only
//     when the variable is not inherited: started from a process that descends from an interactive
//     session (a Bash tool call, a runner script), it inherits the parent's value ("claude-vscode") —
//     on such a harness that nested run is not recognized.
// `claude -p` waits for an asyncRewake hook to finish, and a rewake re-wakes the -p session: without
// these checks a nested -p run would hang for `minutes` and then return the /before-compact turn's
// text as its result. The checks run before the state folder is created; the stand-down is logged only
// when that folder already exists. With neither variable set the hook logs «entrypoint unknown» and
// proceeds.
//
// Arguments:
//   --plugin           plugin route, see route 2.
//   --max-min N        clamp minutes to N (also `--max-min=N`); a non-positive or non-numeric N is
//                      ignored with a log line.
// Config (optional, parameters only): .agent/idle-rewake.json under CLAUDE_PROJECT_DIR (override:
//   IDLE_REWAKE_FILE): { minutes (50), message, enabled, allowHeadless }. `enabled: false` is a
//   project-wide kill switch; `enabled` and `allowHeadless` must be booleans (anything else is ignored
//   with a log line). A file that is not a JSON object is ignored; a UTF-8 BOM is tolerated. `{min}` in
//   the message is replaced by the minutes; a message that does not start with the marker gets it
//   prefixed (a marker elsewhere in the text is kept as well), so the wake text always reads
//   «…: [idle-rewake] …» right after the harness prefix — the shape rule (b) leaves out. A
//   non-finite or non-positive minutes value falls back to 50 (logged).
// Env: IDLE_REWAKE_MIN overrides minutes (probes); a non-empty value that is not a positive number
//   means 50, not the config's minutes (logged). The rule is resolveMinutes() below, which
//   idle-rewake-advice.cjs carries verbatim (its test checks that the two copies are identical).
//   IDLE_REWAKE_POLL_MS overrides the 15 s poll interval and IDLE_REWAKE_ROUTE_WAIT_MS the 2 s
//   plugin-route wait — for tests only.
// State: .agent/.idle-rewake-state/<session>.json (git-ignore the folder) — token, armedAt, route,
//   lastRewakeAt, rewakeOffset (where the loop guard places a line without a timestamp); written atomically (temp file + rename).
//   No session_id = no state, stand down. Log:
//   same folder, <session>.log, capped at about 64 KB (the tail is kept). State, log and temp files of
//   other sessions untouched for 7 days are pruned at each enabled run; a Stop the loop guard holds
//   renews its state file's mtime, so a guard is pruned only after 7 days without a Stop.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const MARKER = '[idle-rewake]';
const DEFAULT_MIN = 50;
const PRUNE_MS = 7 * 24 * 3600 * 1000;
const LOG_CAP = 64 * 1024;
const LOG_KEEP = 48 * 1024;
const STAND_DOWN_GRACE_MS = 30000;
const SCAN_BYTES = 8 << 20;
const ROUTE_WAIT_MS = 2000;
const ROUTE_WINDOW_MS = 10000;
const OVERSLEEP_SLACK_MS = 60000;
const INTERACTIVE = new Set(['cli', 'claude-vscode', 'claude-desktop']);
const DEFAULT_MESSAGE = MARKER + ' No activity for {min} minutes — the prompt cache expires soon. Run /before-compact now to'
  + ' bring the compact-handoff card up to date, then end the turn. Do not start other work in this turn.';

const readStdin = () => { try { return JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { return {}; } };
const mtime = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const monoMs = () => Number(process.hrtime.bigint() / 1000000n);
const positive = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
const nonNegative = (v) => { const n = Number(v); return v !== undefined && v !== '' && Number.isFinite(n) && n >= 0 ? n : null; };
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Minutes: a non-empty IDLE_REWAKE_MIN wins over the config's `minutes`; a value that is not a positive
// number — from either source — means 50, never the other source's value. `invalid` names the rejected
// value and where it came from. The same function as in idle-rewake-advice.cjs, character for character
// (idle-rewake-advice.test.cjs compares the two and runs both on the same inputs).
function resolveMinutes(envRaw, cfgRaw) {
  const envSet = envRaw !== undefined && envRaw !== null && String(envRaw) !== '';
  const raw = envSet ? envRaw : cfgRaw;
  const from = envSet ? 'env' : 'config';
  if (raw === undefined) return { minutes: 50, source: 'default', invalid: null };
  const n = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : NaN;
  if (Number.isFinite(n) && n > 0) return { minutes: n, source: from, invalid: null };
  return { minutes: 50, source: 'default', invalid: { from, value: raw } };
}

// Peer layer — peer-scope.cjs beside this file. null = read the file as before: a single-peer repository, or no
// resolver (onMissing fires when peer registrations exist, so the downgrade is never silent).
// { value, peer } or { error } in a multi-peer repository.
function peerView(root, surface, env, onMissing) {
  let ps = null;
  for (const rel of ['./peer-scope.cjs', '../pre-compact/peer-scope.cjs']) {
    try { const m = require(rel); if (m && typeof m.resolve === 'function' && typeof m.mode === 'function') { ps = m; break; } } catch (_) { /* next */ }
  }
  if (!ps) {
    try {
      const pd = path.join(root, '.agent', 'peers');
      if (fs.readdirSync(pd, { withFileTypes: true }).some((d) => d.isDirectory() && !d.name.startsWith('.') && fs.existsSync(path.join(pd, d.name, 'peer.json')))) { if (onMissing) onMissing(); }
    } catch (_) { /* no peers folder */ }
    return null;
  }
  try { if (ps.mode(root) !== 'multi') return null; } catch (_) { return null; }
  try { const r = ps.resolve(root, surface, { env }); return { value: r.value, peer: r.peer || null }; } catch (e) { return { error: String((e && e.code) || 'error') }; }
}

// { ok: true, value } for a parsed file, { ok: true, value: missing } when it does not exist,
// { ok: false } when it exists but cannot be read or parsed. A leading UTF-8 BOM is dropped.
function readJsonFile(file, missing) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { return e && e.code === 'ENOENT' ? { ok: true, value: missing } : { ok: false }; }
  try { return { ok: true, value: JSON.parse(raw.replace(/^\uFEFF/, '')) }; } catch { return { ok: false }; }
}

// Temp file + rename, so a reader never sees a half-written state. Windows can refuse the rename
// for a moment while another process reads the target; retry briefly.
function writeAtomic(file, data) {
  const tmp = file + '.' + process.pid + '.' + Date.now().toString(36) + '.tmp';
  fs.writeFileSync(tmp, data);
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); return; } catch (e) {
      if (i >= 20) { try { fs.unlinkSync(tmp); } catch {} throw e; }
      const until = Date.now() + 25; while (Date.now() < until) { /* brief spin */ }
    }
  }
}

function argValue(argv, name) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === name) return argv[i + 1] === undefined ? '' : argv[i + 1];
    if (argv[i].startsWith(name + '=')) return argv[i].slice(name.length + 1);
  }
  return undefined;
}

// Last SCAN_BYTES of the transcript as parsed lines, newest first: [{ e, t, pos }] with t = NaN for
// lines without a parseable timestamp and pos = the line's byte offset in the file. The array also
// carries `start` (the window's first byte; a line cut by it is dropped) and `size` (the file size
// read). null = unreadable.
function tailEntries(transcript) {
  let buf; let size; let start; let from;
  try {
    const fd = fs.openSync(transcript, 'r');
    try {
      size = fs.fstatSync(fd).size;
      start = Math.max(0, size - SCAN_BYTES);
      from = start > 0 ? start - 1 : 0; // one byte early, to tell whether the window cuts a line
      buf = Buffer.alloc(size - from);
      const got = fs.readSync(fd, buf, 0, buf.length, from);
      buf = buf.subarray(0, got);
    } finally { fs.closeSync(fd); }
  } catch { return null; }
  const out = [];
  let i = 0;
  if (start > 0) { const nl = buf.indexOf(10); i = nl >= 0 ? nl + 1 : buf.length; } // skip the line cut by the window
  while (i < buf.length) {
    let nl = buf.indexOf(10, i);
    if (nl < 0) nl = buf.length;
    let e; try { e = JSON.parse(buf.subarray(i, nl).toString('utf8')); } catch { e = null; }
    if (isPlainObject(e)) out.push({ e, t: Date.parse(e.timestamp || ''), pos: from + i });
    i = nl + 1;
  }
  out.reverse();
  out.start = start;
  out.size = size;
  return out;
}

// Lines appended to the transcript after byte offset `from`, parsed: [entry], or null when the file
// is unreadable or shorter than `from` (replaced), or 'overflow' when more than SCAN_BYTES were added.
// A line cut by `from` (a write in progress at the offset) is dropped.
function appendedEntries(transcript, from) {
  let text;
  try {
    const st = fs.statSync(transcript);
    if (st.size < from) return null;
    if (st.size - from > SCAN_BYTES) return 'overflow';
    const start = from > 0 ? from - 1 : 0;
    const fd = fs.openSync(transcript, 'r');
    try {
      const buf = Buffer.alloc(st.size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString('utf8');
    } finally { fs.closeSync(fd); }
    if (from > 0) { const nl = text.indexOf('\n'); text = nl >= 0 ? text.slice(nl + 1) : ''; }
  } catch { return null; }
  const out = [];
  for (const line of text.split('\n')) {
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (isPlainObject(e)) out.push(e);
  }
  return out;
}

const fileSize = (f) => { if (!f) return null; try { return fs.statSync(f).size; } catch { return null; } };
const isTurnEntry = (e) => (e.type === 'user' || e.type === 'assistant') && !e.isSidechain;

const textParts = (e) => {
  const c = e.message && e.message.content;
  if (typeof c === 'string') return [c];
  return Array.isArray(c) ? c.filter((p) => p && p.type === 'text' && typeof p.text === 'string').map((p) => p.text) : [];
};
const toolResultIds = (e) => {
  const c = e.message && e.message.content;
  return Array.isArray(c) ? c.filter((p) => p && p.type === 'tool_result' && p.tool_use_id).map((p) => String(p.tool_use_id)) : [];
};
const originOf = (o) => (isPlainObject(o) ? o : {});
// The harness's default wake prefix immediately followed by the marker (the observed interactive shape;
// a `rewakeMessage` on the entry would replace this prefix).
const WAKE_PREFIX_RE = /Stop hook blocking error from command "[^"\n]*":\s*\[idle-rewake\]/;
// Leads of text the harness writes in the unflagged prompt shape (no origin, not isMeta) or in a
// queued command — never a person's typed prompt (measured; see the header).
const HARNESS_LEADS = ['<task-notification>', '<system-reminder>', 'Stop hook feedback', '<local-command-stdout>',
  '<local-command-caveat>', '[Request interrupted'];
const isHarnessText = (t) => { const s = t.trimStart(); return HARNESS_LEADS.some((l) => s.startsWith(l)) || WAKE_PREFIX_RE.test(t); };
// A slash-command entry («<command-name>/…»). Without an origin it is ambiguous: a fired scheduled prompt
// whose text is a slash command is written in the same shape (see the header), so it never re-arms.
const isSlashCommand = (t) => { const s = t.trimStart(); return s.startsWith('<command-name>') || s.startsWith('<command-message>'); };
const hasOrigin = (o) => o !== undefined && o !== null;
const scheduled = (o) => 'modelScheduledOrigin' in o || 'wakeupSource' in o;
// Origin-less prompt shapes count only when the entry was written by a Claude Code older than 2.1.208
// (the measured boundary, see the header); a missing or unparseable `version` does not count.
const LEGACY_BEFORE = [2, 1, 208];
function legacyVersion(v) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(typeof v === 'string' ? v : '');
  if (!m) return false;
  for (let i = 0; i < 3; i++) { const d = Number(m[i + 1]) - LEGACY_BEFORE[i]; if (d !== 0) return d < 0; }
  return false;
}
// Written by a headless SDK / `claude -p` run that did not inherit an interactive entrypoint.
const headlessEntry = (e) => typeof e.entrypoint === 'string' && e.entrypoint.startsWith('sdk-');
// Is this transcript entry a human prompt — a prompt submitted through the session's own prompt input?
// Rules (a)–(c) of the header.
function isHumanPrompt(e) {
  if (e.isSidechain || headlessEntry(e)) return false;
  if (e.type === 'attachment') {
    const a = isPlainObject(e.attachment) ? e.attachment : null;
    if (!a || a.type !== 'queued_command') return false;
    if (originOf(a.origin).kind === 'human') return true; // (c)
    if (!legacyVersion(e.version)) return false;
    if (hasOrigin(a.origin) || a.commandMode !== 'prompt' || a.isMeta || e.isMeta || scheduled(a) || scheduled(e)) return false;
    const text = typeof a.prompt === 'string' ? a.prompt
      : Array.isArray(a.prompt) ? a.prompt.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('\n') : '';
    return text.trim() !== '' && !isHarnessText(text);
  }
  if (e.type !== 'user') return false;
  if (originOf(e.origin).kind === 'human') return true; // (a)
  if (!legacyVersion(e.version)) return false;
  if (hasOrigin(e.origin) || e.isMeta || e.sourceToolUseID || e.isCompactSummary || scheduled(e)) return false; // (b)
  const c = e.message && e.message.content;
  if (Array.isArray(c) && c.some((p) => p && p.type === 'tool_result')) return false;
  const parts = textParts(e);
  return parts.length > 0 && !parts.some((t) => isHarnessText(t) || isSlashCommand(t));
}

// Was a human prompt entered since the rewake? { seen: true } | { seen: false, why } | null
// (transcript unreadable). Reads the last 8 MB. A line with a timestamp counts only when it is
// timestamped after `lastRewakeAt`, wherever it sits: history that Claude Code re-appends on a session
// reload keeps its original uuids and timestamps but lies after `rewakeOffset`, so a position test would
// read an old prompt as new (see the header). The timestamp test also catches a transcript replaced by a
// shorter one that grew back past the offset. Only a line without a timestamp is placed by position: at
// or after `rewakeOffset` when that offset lies inside the window, never otherwise. `why` (for the log)
// names why the offset was unusable (the window does not reach back to the rewake, the file shrank or
// was replaced, or the state has no offset), or is '' when it was usable.
function humanPromptSince(transcript, state) {
  const entries = tailEntries(transcript);
  if (entries === null) return null;
  const since = state.lastRewakeAt;
  const off = state.rewakeOffset;
  const offset = Number.isFinite(off) && off >= entries.start && off <= entries.size ? off : null;
  const after = (x) => (Number.isFinite(x.t) ? x.t > since : offset !== null && x.pos >= offset);
  for (const x of entries) if (after(x) && isHumanPrompt(x.e)) return { seen: true };
  let why = '';
  if (offset === null) {
    if (Number.isFinite(off) && off > entries.size) why = 'the transcript shrank or was replaced since the rewake';
    else if (entries.start > 0 && !entries.some((x) => Number.isFinite(x.t) && x.t <= since)) why = 'the 8 MB window does not reach back to the rewake';
    else if (!Number.isFinite(off)) why = 'no rewake offset in the state';
    else why = 'the 8 MB window does not reach back to the rewake offset';
  }
  return { seen: false, why };
}

// At the end of the wait: was the session active since the hook started? `startSize` is the
// transcript's byte size when the hook started (null = unknown). Reasons, in order:
//   1. position — a non-sidechain user/assistant line, or a human prompt in any shape (rules (a)–(c)),
//      appended after `startSize` (clock-independent);
//   2. clock (D3) — such an entry timestamped after `armedAt`, anywhere in the 8 MB window (no early
//      stop: timestamps are not monotonic);
//   3. a pending tool call — the newest main-chain assistant message has a tool_use with no
//      tool_result yet (a long foreground call writes nothing to the main chain while it runs);
//   4. mtime fallback, only when the position is unknown (the file shrank or was replaced since the
//      hook started): an untimestamped user/assistant line after the newest pre-arming entry and a
//      file written 30 s or more after arming. Metadata lines (last-prompt, cost-state,
//      bridge-session, …) never carry timestamps and never count.
// An unreadable transcript counts as active: activity cannot be ruled out (fail closed).
function activeSince(transcript, armedAt, startSize) {
  const appended = startSize === null ? null : appendedEntries(transcript, startSize);
  if (appended === 'overflow') return 'transcript grew by more than 8 MB since the hook started';
  // A human prompt in any shape counts (a queued_command attachment is not a user/assistant line): the
  // loop guard relies on «no human prompt timestamped after the arming existed at this check».
  const activity = (e) => isTurnEntry(e) || isHumanPrompt(e);
  if (Array.isArray(appended) && appended.some(activity)) return 'transcript entry appended since the hook started';
  const entries = tailEntries(transcript);
  if (entries === null) return 'transcript unreadable at the end of the wait (activity cannot be checked)';
  for (const x of entries) if (Number.isFinite(x.t) && x.t > armedAt && activity(x.e)) return 'transcript entry after arming';
  const results = new Set();
  let lastMsg;
  const pending = [];
  for (const x of entries) {
    if (x.e.isSidechain) continue;
    if (x.e.type === 'user') for (const id of toolResultIds(x.e)) results.add(id);
    if (x.e.type !== 'assistant') continue;
    const m = x.e.message || {};
    if (lastMsg === undefined) lastMsg = m.id || null;
    else if (!lastMsg || m.id !== lastMsg) break;
    if (Array.isArray(m.content)) for (const p of m.content) if (p && p.type === 'tool_use' && p.id) pending.push(String(p.id));
    if (!lastMsg) break;
  }
  if (pending.some((id) => !results.has(id))) return 'the last assistant message has a tool call without a result (turn still running)';
  if (appended === null) {
    let untimed = false;
    for (const x of entries) {
      if (Number.isFinite(x.t) && x.t <= armedAt) break;
      if (!Number.isFinite(x.t) && isTurnEntry(x.e)) untimed = true;
    }
    if (untimed && mtime(transcript) > armedAt + STAND_DOWN_GRACE_MS) return 'transcript written since arming (untimestamped entries)';
  }
  return null;
}

const optedIn = (v) => /^(1|true)$/i.test(String(v === undefined || v === null ? '' : v).trim());
const samePath = (a, b) => {
  const x = path.resolve(a); const y = path.resolve(b);
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y;
};
// Does a Stop command run the idle-rewake hook? «idle-rewake» not followed by «-advice» (the file and
// any copy named after it), or the running hook's own path or file name (a renamed copy). The same
// predicate is in idle-rewake-advice.cjs (there with the hook file beside the tool).
function runsRewakeHook(cmd, hookFile) {
  if (typeof cmd !== 'string') return false;
  const c = cmd.split('\\').join('/');
  if (/idle-rewake(?!-advice)/i.test(c)) return true;
  if (!hookFile) return false;
  const full = String(hookFile).split('\\').join('/');
  if (c.toLowerCase().includes(full.toLowerCase())) return true;
  const base = full.slice(full.lastIndexOf('/') + 1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return base !== '' && new RegExp('(^|[\\s/"\'])' + base + '($|[\\s"\'])', 'i').test(c);
}
// What a settings file opts in to: env IDLE_REWAKE truthy (plugin route) and a hooks.Stop command
// that runs this hook (settings route; group form or a bare entry). Unreadable or not an object:
// nothing.
function settingsOptIn(file) {
  const r = readJsonFile(file, null);
  const s = r.ok && isPlainObject(r.value) ? r.value : {};
  const env = isPlainObject(s.env) && optedIn(s.env.IDLE_REWAKE);
  let hook = false;
  const stop = isPlainObject(s.hooks) && Array.isArray(s.hooks.Stop) ? s.hooks.Stop : [];
  const isOurs = (h) => isPlainObject(h) && runsRewakeHook(h.command, __filename);
  for (const g of stop) {
    if (isOurs(g)) hook = true;
    if (isPlainObject(g) && Array.isArray(g.hooks) && g.hooks.some(isOurs)) hook = true;
  }
  return { env, hook };
}
// Invariant: nothing committed may turn the wake on for others. The committed project settings
// (<project>/.claude/settings.json) opting in — env IDLE_REWAKE for the plugin route, a Stop
// registration for the settings route — counts only when the same opt-in also appears in a per-user
// file (.claude/settings.local.json or <userDir>/settings.json, <userDir> = CLAUDE_CONFIG_DIR or
// ~/.claude). Returns the reason to stand down, or null.
function committedOptIn(projectDir, pluginMode) {
  const kind = pluginMode ? 'env' : 'hook';
  const committedFile = path.join(projectDir, '.claude', 'settings.json');
  const userDir = process.env.CLAUDE_CONFIG_DIR ? path.resolve(process.env.CLAUDE_CONFIG_DIR) : path.join(os.homedir(), '.claude');
  const userFile = path.join(userDir, 'settings.json');
  if (samePath(committedFile, userFile)) return null; // the project is the home folder: that file is the user's own
  if (!settingsOptIn(committedFile)[kind]) return null;
  if (settingsOptIn(path.join(projectDir, '.claude', 'settings.local.json'))[kind] || settingsOptIn(userFile)[kind]) return null;
  return pluginMode ? 'IDLE_REWAKE in .claude/settings.json env' : 'Stop registration in .claude/settings.json';
}

// Keep the log near LOG_CAP: when it is over, keep the last LOG_KEEP bytes from a line start.
function capLog(file) {
  try {
    const size = fs.statSync(file).size;
    if (size <= LOG_CAP) return;
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(LOG_KEEP);
    fs.readSync(fd, buf, 0, LOG_KEEP, size - LOG_KEEP);
    fs.closeSync(fd);
    const nl = buf.indexOf(10);
    fs.writeFileSync(file, nl >= 0 ? buf.subarray(nl + 1) : buf);
  } catch {}
}

// Remove other sessions' state/log/temp files nobody touched for PRUNE_MS (a live session's state file
// is rewritten at every Stop that arms and its mtime renewed at every Stop the loop guard holds; its log
// is appended at every enabled Stop).
function pruneOthers(dir, sid, now) {
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!/\.(json|log|tmp)$/.test(f) || f === sid + '.json' || f === sid + '.log') continue;
      const p = path.join(dir, f);
      try { if (now - fs.statSync(p).mtimeMs > PRUNE_MS) fs.unlinkSync(p); } catch {}
    }
  } catch {}
}

(async () => {
  const argv = process.argv.slice(2);
  const input = readStdin(); // read before any early exit, so the harness's stdin write never hits a closed pipe
  const pluginMode = argv.includes('--plugin');
  if (pluginMode && !/^(1|true)$/i.test(String(process.env.IDLE_REWAKE || '').trim())) return; // plugin route: not opted in
  const projectDir = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
  const cfgFile = process.env.IDLE_REWAKE_FILE || path.join(projectDir, '.agent', 'idle-rewake.json');

  const pending = []; // log lines produced before the session log exists
  // Multi-peer (and no IDLE_REWAKE_FILE): this peer's view of .agent/idle-rewake.json; single-peer: the file.
  const pv = process.env.IDLE_REWAKE_FILE ? null : peerView(projectDir, 'idle-rewake', process.env, () => pending.push('peer-scope.cjs could not be loaded but .agent/peers/*/peer.json exists — single-peer config used'));
  const cfgRead = pv ? (pv.error ? { ok: false } : { ok: true, value: pv.value === undefined ? null : pv.value }) : readJsonFile(cfgFile, null);
  let conf = {};
  if (!cfgRead.ok) pending.push('config unreadable — ignored');
  else if (cfgRead.value !== null && !isPlainObject(cfgRead.value)) pending.push('config is not a JSON object — ignored');
  else if (cfgRead.value) conf = { ...cfgRead.value };
  for (const k of ['enabled', 'allowHeadless']) {
    if (k in conf && typeof conf[k] !== 'boolean') { pending.push(`ignored ${k} ${JSON.stringify(conf[k])}: not a boolean`); delete conf[k]; }
  }
  if (conf.enabled === false) return; // project-wide kill switch

  const sid = String(input.session_id || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 128);
  if (!sid) return; // no session: no per-session state to guard with, stand down

  const transcript = input.transcript_path || '';
  const startSize = fileSize(transcript); // position at hook start, before any wait

  const dir = path.join(projectDir, '.agent', '.idle-rewake-state');
  const stateFile = path.join(dir, sid + '.json');
  const logFile = path.join(dir, sid + '.log');
  const log = (m) => { try { capLog(logFile); fs.appendFileSync(logFile, new Date().toISOString() + ' ' + m + '\n'); } catch {} };

  // Headless and committed-opt-in checks run before the state folder is created: such a run must not
  // leave a folder or a log file behind. Their stand-down is logged only when the folder already exists.
  const standDownEarly = (why) => { if (fs.existsSync(dir)) { for (const m of pending) log(m); log(why); } };
  const entrypoint = process.env.CLAUDE_CODE_ENTRYPOINT;
  const unknownEntrypoint = entrypoint === undefined || entrypoint === '';
  // The harness's verdict first: "1" (interactive or an attended host) arms whatever the entrypoint,
  // "0" stands down; only without it does the entrypoint allowlist decide.
  const attendedVar = process.env.CLAUDE_CODE_SESSION_ATTENDED;
  const attended = attendedVar === '1';
  const unattended = attendedVar === '0';
  const headlessEntrypoint = !attended && !unknownEntrypoint && !INTERACTIVE.has(entrypoint);
  if (conf.allowHeadless !== true) {
    if (unattended) { standDownEarly(`stand down: unattended session (CLAUDE_CODE_SESSION_ATTENDED=0, entrypoint ${JSON.stringify(entrypoint || '')})`); return; }
    if (headlessEntrypoint) { standDownEarly(`stand down: headless entrypoint ${JSON.stringify(entrypoint)}`); return; }
  }
  const committed = committedOptIn(projectDir, pluginMode);
  if (committed) { standDownEarly(`stand down: opt-in from committed settings ignored (${committed})`); return; }

  fs.mkdirSync(dir, { recursive: true });
  for (const m of pending) log(m);
  pruneOthers(dir, sid, Date.now());
  if (unattended) log('unattended session (CLAUDE_CODE_SESSION_ATTENDED=0) allowed by config');
  if (unknownEntrypoint && !attended) log('entrypoint unknown — proceeding');
  else if (headlessEntrypoint) log(`headless entrypoint ${JSON.stringify(entrypoint)} allowed by config`);

  const resolved = resolveMinutes(process.env.IDLE_REWAKE_MIN, conf.minutes);
  let minutes = resolved.minutes;
  if (resolved.invalid) log(`invalid minutes ${JSON.stringify(resolved.invalid.value)} (${resolved.invalid.from === 'env' ? 'IDLE_REWAKE_MIN' : 'config'}) — using ${DEFAULT_MIN}`);
  const maxArg = argValue(argv, '--max-min');
  if (maxArg !== undefined) {
    const maxMin = positive(maxArg);
    if (maxMin === null) log(`ignored --max-min ${JSON.stringify(maxArg)}: not a positive number`);
    else if (minutes > maxMin) { log(`clamped minutes ${minutes} to --max-min ${maxMin}`); minutes = maxMin; }
  }
  const pollMs = positive(process.env.IDLE_REWAKE_POLL_MS) || 15000;
  const route = pluginMode ? 'plugin' : 'settings';

  if (pluginMode) {
    const w = nonNegative(process.env.IDLE_REWAKE_ROUTE_WAIT_MS);
    await sleep(w === null ? ROUTE_WAIT_MS : w);
    const s = readJsonFile(stateFile, {});
    if (s.ok && isPlainObject(s.value) && s.value.route === 'settings' && Number.isFinite(s.value.armedAt)
      && Date.now() - s.value.armedAt <= ROUTE_WINDOW_MS) { log('stand down (plugin): settings route active'); return; }
  }

  // Fail closed: without a transcript at hook start no activity check can run at the end of the wait
  // (Claude Code passes transcript_path "" for a diskless session), so a running turn could be woken.
  if (!transcript || startSize === null) { log(`not armed: no transcript (activity cannot be checked)${transcript ? '' : ' — empty transcript_path'}`); return; }

  const sRead = readJsonFile(stateFile, {});
  if (!sRead.ok || !isPlainObject(sRead.value)) { log('not armed: state file unreadable'); return; }
  const state = { ...sRead.value };

  if (state.lastRewakeAt) {
    // Loop guard: only a human prompt since the rewake re-arms (see the header). The content is not
    // written while it holds, so the token stays and no sleeper is superseded — but the file's mtime is
    // renewed: the guard lives only in this file, and another session's pruneOthers() deletes a state
    // untouched for PRUNE_MS. A pruned guard would read as «no lastRewakeAt» and arm with nobody present.
    const keepGuard = () => { const t = new Date(); try { fs.utimesSync(stateFile, t, t); } catch {} };
    const r = humanPromptSince(transcript, state);
    if (r === null) { keepGuard(); log('not armed: lastRewakeAt set and transcript unreadable (fail closed)'); return; }
    if (!r.seen) {
      keepGuard();
      const sdk = conf.allowHeadless === true && typeof entrypoint === 'string' && entrypoint.startsWith('sdk-')
        ? ` — allowHeadless with entrypoint ${JSON.stringify(entrypoint)}: prompts of an «sdk-» entrypoint never count, so this session is woken at most once` : '';
      log(`not armed: no human prompt since the last rewake${r.why ? ` (${r.why}; only prompts timestamped after it were checked)` : ''}${sdk}`);
      return;
    }
    delete state.lastRewakeAt;
    delete state.rewakeOffset;
    log('human prompt since the last rewake — lastRewakeAt cleared');
  }
  const token = Date.now().toString(36) + '-' + process.pid;
  const armedAt = Date.now();
  const monoAt = monoMs();
  writeAtomic(stateFile, JSON.stringify({ ...state, token, armedAt, route }));
  log(`armed ${token} for ${minutes} min (${route} route)`);
  // Background tasks (subagents, background shells, monitors, workflows) do not count as activity: the
  // main conversation's cache cools while they run. Logged so a wake during one is explainable.
  const bg = Array.isArray(input.background_tasks) ? input.background_tasks.filter(isPlainObject) : [];
  if (bg.length) log(`${bg.length} background task(s) at turn end (${bg.map((t) => String(t.type || '?') + ':' + String(t.status || '?')).join(', ')}) — not counted as activity`);

  const waitMs = minutes * 60000;
  const until = armedAt + waitMs;
  while (Date.now() < until) {
    await sleep(Math.max(1, Math.min(pollMs, until - Date.now())));
    const cur = readJsonFile(stateFile, null); // unreadable or missing: keep waiting
    if (cur.ok && isPlainObject(cur.value) && cur.value.token !== token) { log(`stand down ${token}: superseded`); return; }
  }
  // Overslept: the wait is measured on the wall clock, the timers are monotonic. After a machine sleep
  // or a forward clock jump the loop ends long after `until`; after a backward jump the monotonic time
  // runs past the wait. Either way the cache is already cold, and a wake now would pay a full uncached
  // re-read — the cost this hook exists to avoid.
  const late = Math.max(Date.now() - until, monoMs() - monoAt - waitMs);
  if (late > pollMs + OVERSLEEP_SLACK_MS) { log(`stand down ${token}: overslept by ${Math.round(late / 1000)} s (machine sleep or clock jump) — the cache is already cold`); return; }
  // The rewake's position: the size before the activity check, so a line the check did not see lies
  // after it — the loop guard places a human prompt without a timestamp by it (the wake entry itself
  // is written after the exit).
  const rewakeOffset = fileSize(transcript);
  const why = activeSince(transcript, armedAt, startSize);
  if (why) { log(`stand down ${token}: ${why}`); return; }
  const last = readJsonFile(stateFile, {});
  // lastRewakeAt = the arming time of the sleeper that fires, not the wake's own time: a human prompt
  // submitted while the check above ran (after it read the transcript) is timestamped after the arming,
  // while any prompt timestamped after the arming that existed at the check stood the sleeper down.
  const next = { ...(last.ok && isPlainObject(last.value) ? last.value : {}), lastRewakeAt: armedAt };
  if (rewakeOffset === null) delete next.rewakeOffset; else next.rewakeOffset = rewakeOffset;
  writeAtomic(stateFile, JSON.stringify(next));
  log(`rewake ${token}`);
  let message = typeof conf.message === 'string' && conf.message ? conf.message : DEFAULT_MESSAGE;
  if (!message.startsWith(MARKER)) message = MARKER + ' ' + message; // the marker always leads (WAKE_PREFIX_RE)
  process.exitCode = 2;
  process.stderr.write(message.split('{min}').join(String(minutes)));
})();
