#!/usr/bin/env node
'use strict';
// watch-guard.cjs — turn-end guard for the inbox watcher (a normal, synchronous Stop hook).
//
// The question, at every turn end of a joined session (a config — .agent/inbox-watch.json or INBOX_WATCH_CONFIG — exists):
//   does this session end the turn with an INBOX wake source armed?
// Inbox wake sources, and nothing else, count:
//   (a) a live generation of the Stop-hook watcher (inbox-wait.cjs, hook mode) of this session: a generation record under
//       .agent/.inbox-watch-state/<session>/ with no exit and a fresh pulse (a pulse dated more than one pulse period in
//       the future is an invalid record, neither alive nor dead);
//   (b) a background task in the Stop input's `background_tasks` whose `type` is "shell" or "monitor" (Claude Code labels
//       Monitor scripts "monitor" from 2.1.329 on, "shell" before) whose `command` runs the background watcher: by
//       default a command naming inbox-wait.cjs with --once (not --status / --show-last / --test — a log tail or an
//       inspection naming the file is not a watcher); with config guard.markers, a command containing one of them.
//   Any other wake source — an idle-rewake sleeper or another asyncRewake hook, a schedule, an unrelated background shell
//   — does not wait for inbound and does not count.
//
// Output (always exit 0; one JSON object on stdout, or nothing):
//   - an unattended session (the same rule as the hook watcher: CLAUDE_CODE_SESSION_ATTENDED=0, or without it a known
//     non-interactive entrypoint — sdk-cli (a `claude -p` run), sdk-ts, sdk-py) → nothing: no one reads a message, and a
//     block would only spend a continuation;
//   - not joined, guard.mode "off", or nothing for this session to watch (every channel belongs to another session, or the
//     session is not registered) → nothing, and no file is written;
//   - the watcher cannot arm (invalid config, classifier unavailable, no channel configured, a configured channel no
//     session owns) → one systemMessage line at every turn end: shown to the person, it does not continue the turn. The
//     hook watcher reports the same cause once by waking; this keeps it visible without waking;
//   - a hook generation that has no exit record and a stale pulse (killed at the hook timeout, crashed, cleaned up) → one
//     systemMessage per such generation, never repeated. A generation that recorded an exit (woke, lease, superseded, …)
//     ended normally — a normal wake is not a death;
//   - a hook generation that ended «lease-quiet» (consecutive empty lease wakes reached the hook's limit, so it stopped
//     without waking) → one systemMessage per such generation, never repeated: inbound waited for this turn end;
//   - armed → nothing more;
//   - not armed:
//       stop_hook_active true → nothing: a Stop hook already continued this turn, and the first Stop of that chain
//         (stop_hook_active false) is where this guard surfaced it;
//       notice (the default) → one systemMessage line naming the exact command that arms the background watcher — shown
//         to the person, it does not continue the turn. Not at every turn end: only when the state changed (the first
//         unarmed turn end, an unarmed turn end after one that was armed, or a different cause) or when the last notice
//         is an hour old (NOTICE_EVERY_MS). A joined session that never arms a watcher must not pay a continuation, nor
//         a line, at every turn end — the lean default;
//       block → {"decision":"block"} with the same text, at most once per turn (one continuation). The default becomes
//         block when the hook route is on (below): the session asked for the Stop-hook watcher, so a turn end with no
//         live generation of it is a fault worth one continuation.
//     guard.mode in the config overrides the default ("block" · "notice" · "off" = silent).
//     When the Stop input has no `background_tasks` array (an older harness, or the task registry unreachable) and the
//     hook route is off, arming cannot be observed → nothing.
//   When the hook route is on — the hook watcher's own gate, the same function it calls (inbox-watch-core.cjs
//   hookRouteOn): env INBOX_WAIT opted in, a session id, an attended session, and the opt-in not only in the committed
//   .claude/settings.json — this turn end starts a new hook generation in parallel with this guard; the guard waits up to
//   INBOX_WATCH_GUARD_WAIT_MS (default 2500) for a live generation before judging. When the hook would stand down, the
//   guard does not wait for it and does not call it opted in.
// Config (in the watcher's config file): "guard": { "mode": "block" | "notice" | "off", "markers": ["my-waiter", …] }.
//   Liveness is read from the watcher's own records and the harness's task list, never from process names or parents.
// A generation record's pulse period is read up to MAX_PULSE_MS (10× the default): a damaged record with a huge pulseMs
//   would otherwise stretch both the future-pulse tolerance and the staleness limit and read as alive indefinitely.
// Never prints message values. Writes only .agent/.inbox-watch-state/<session>/guard.json (the generations it reported,
//   and the last notice: when, for which cause, and whether a later turn end was armed).
// Node built-ins only; never throws (an unexpected error ends silently with exit 0).

const fs = require('fs');
const path = require('path');

const MODES = new Set(['block', 'notice', 'off']);
const DEFAULT_WAIT_MS = 2500;
const DEFAULT_PULSE_MS = 20000;
const MAX_PULSE_MS = 10 * DEFAULT_PULSE_MS;
const NOTICE_EVERY_MS = 3600 * 1000;
const REPORTED_MAX = 32;
const TASK_TYPES = new Set(['shell', 'monitor']);
const DONE = new Set(['completed', 'complete', 'done', 'failed', 'killed', 'stopped', 'cancelled', 'canceled', 'exited']);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(1, ms)));
const shq = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
const slash = (p) => (process.platform === 'win32' ? p.replace(/\\/g, '/') : p);
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const plain = (s, n) => { const t = String(s == null ? '' : s).replace(CONTROL_RE, '?'); return t.length > n ? t.slice(0, n) + '…' : t; };
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (_) { return undefined; } }
function readStdinJson() { try { const o = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); return isObj(o) ? o : {}; } catch (_) { return {}; } }

function guardConfig(raw) {
  const g = isObj(raw) && isObj(raw.guard) ? raw.guard : {};
  const mode = typeof g.mode === 'string' && MODES.has(g.mode) ? g.mode : null;   // null: the default (see the header)
  const markers = Array.isArray(g.markers) ? g.markers.filter((m) => typeof m === 'string' && m.trim() !== '').map((m) => m.trim()) : [];
  return { mode, markers: markers.length ? markers : null };
}

// Default rule (no guard.markers): the background watcher — inbox-wait.cjs with --once, not an inspection or a test run.
const INSPECT_RE = /(^|\s)--(status|show-last|test)(\s|=|$)/;
const defaultWatcherCommand = (cmd) => /inbox-wait\.cjs\b/.test(cmd) && /(^|\s)--once(\s|$)/.test(cmd) && !INSPECT_RE.test(cmd);
// A background task that waits for inbox wake: shell or monitor, still in flight, its command running the watcher.
function inboxTask(t, markers) {
  if (!isObj(t) || !TASK_TYPES.has(t.type)) return false;
  if (typeof t.status === 'string' && DONE.has(t.status.toLowerCase())) return false;
  const cmd = typeof t.command === 'string' ? t.command : '';
  return markers ? markers.some((m) => cmd.includes(m)) : defaultWatcherCommand(cmd);
}

// Generation records of the hook watcher: [{ gen, rec }] with the fields the guard relies on validated. A pulse dated
//   more than one pulse period after `now` (a wall clock stepped back, a damaged record) is invalid: such a record would
//   otherwise read as alive for as long as it points into the future.
function generations(dir, now) {
  const out = [];
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) { return out; }
  for (const f of names) {
    const m = /^hook-(.+)\.json$/.exec(f);
    if (!m) continue;
    const r = readJson(path.join(dir, f));
    if (!isObj(r) || r.gen !== m[1] || !Number.isFinite(r.startedAt) || !Number.isFinite(r.pulseAt)) continue;
    if (r.pulseAt > now + pulseMsOf(r)) continue;
    out.push({ gen: m[1], rec: r });
  }
  return out;
}
const pulseMsOf = (r) => (Number.isFinite(r.pulseMs) && r.pulseMs > 0 ? Math.min(r.pulseMs, MAX_PULSE_MS) : DEFAULT_PULSE_MS);
const staleAfter = (r) => 3 * pulseMsOf(r) + Math.min(10000, pulseMsOf(r));
const ended = (r) => isObj(r.exit) && typeof r.exit.reason === 'string';
const alive = (r, now) => !ended(r) && now - r.pulseAt <= staleAfter(r);
const died = (r, now) => !ended(r) && now - r.pulseAt > staleAfter(r);
const isoSec = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');

async function main() {
  const input = readStdinJson();
  const env = process.env;
  let core;
  try { core = require('./inbox-watch-core.cjs'); } catch (_) { return; }
  const cwd = typeof input.cwd === 'string' && input.cwd ? path.resolve(input.cwd) : process.cwd();
  if (core.unattended(env)) return;                                      // no one to tell; a block would spend a continuation
  const cfgR = core.resolveConfig({ env, cwd });
  if (cfgR.status === 'absent') return;                                   // not joined: nothing, no files
  const gc = guardConfig(cfgR.raw);
  if (gc.mode === 'off') return;
  const sessionId = (typeof input.session_id === 'string' && input.session_id) || env.CLAUDE_CODE_SESSION_ID || null;
  const w = core.createWatcher({ env, cwd, sessionId });
  const problem = core.armProblem(w);
  const out = {};
  const messages = [];
  const emit = () => {
    if (messages.length) out.systemMessage = messages.join('\n');
    if (Object.keys(out).length) process.stdout.write(JSON.stringify(out) + '\n');
  };
  if (problem) {
    if (problem.fatal) messages.push(`[watch-guard] the inbox watcher cannot arm: ${plain(problem.reason, 300)} — fix .agent/inbox-watch.json (or the session registry); inbound waits for the next prompt until then.`);
    return emit();
  }

  const dir = w.stateDir;
  const now0 = Date.now();
  // Generations that died without recording why — reported once each.
  const gens = generations(dir, now0);
  const gfile = path.join(dir, 'guard.json');
  const gstate = readJson(gfile);
  const reported = isObj(gstate) && Array.isArray(gstate.reported) ? gstate.reported.filter((x) => typeof x === 'string') : [];
  let notice = isObj(gstate) && isObj(gstate.notice) && Number.isFinite(gstate.notice.at) ? gstate.notice : null;
  let dirty = false;
  const save = () => {
    if (!dirty) return;
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(gfile, JSON.stringify(Object.assign({ reported: reported.slice(-REPORTED_MAX) }, notice ? { notice } : null)));
    } catch (_) { /* reported (or noticed) again next turn */ }
  };
  const quiet = (r) => ended(r) && r.exit.reason === 'lease-quiet';
  const deaths = gens.filter((g) => (died(g.rec, now0) || quiet(g.rec)) && !reported.includes(g.gen)).sort((a, b) => a.rec.startedAt - b.rec.startedAt);
  for (const d of deaths) {
    if (quiet(d.rec)) {
      const n = (Number.isInteger(d.rec.leaseStreak) ? d.rec.leaseStreak : 0) + 1;
      messages.push(`[watch-guard] the inbox watcher stood down at ${isoSec(Number.isFinite(d.rec.exit.at) ? d.rec.exit.at : d.rec.pulseAt)} after ${n} lease`
        + ' periods in a row with nothing to wake for (it keeps the rest of the consecutive-wake limit for real wakes).'
        + ' Inbound that arrived since waited for this turn end; this turn end arms it again.');
      continue;
    }
    const lived = Math.max(0, Math.round((d.rec.pulseAt - d.rec.startedAt) / 1000));
    messages.push(`[watch-guard] the inbox watcher generation started ${isoSec(d.rec.startedAt)} stopped without recording why`
      + ` (last pulse ${Math.round((now0 - d.rec.pulseAt) / 1000)} s ago, ${lived} s after it started) — killed at the hook timeout,`
      + ' crashed, or cleaned up with background processes. Inbound that arrived since waited for this turn end.');
  }
  if (deaths.length) { for (const d of deaths) reported.push(d.gen); dirty = true; }

  // Armed?
  const tasks = Array.isArray(input.background_tasks) ? input.background_tasks : null;
  const byTask = !!tasks && tasks.some((t) => inboxTask(t, gc.markers));
  const hookRoute = core.hookRouteOn(env, cfgR.root, sessionId);         // the hook starts a generation exactly then
  const anyAlive = () => { const t = Date.now(); return generations(dir, t).some((g) => alive(g.rec, t)); };
  let armed = byTask || anyAlive();
  if (!armed && hookRoute) {
    const n = Number(env.INBOX_WATCH_GUARD_WAIT_MS);
    const waitMs = env.INBOX_WATCH_GUARD_WAIT_MS !== undefined && env.INBOX_WATCH_GUARD_WAIT_MS !== '' && Number.isFinite(n) && n >= 0 ? n : DEFAULT_WAIT_MS;
    const until = Date.now() + waitMs;
    while (!armed && Date.now() < until) { await sleep(Math.min(100, until - Date.now())); armed = anyAlive(); }
  }
  const done = () => { save(); return emit(); };
  if (armed) {
    if (notice && notice.armed !== true) { notice = Object.assign({}, notice, { armed: true }); dirty = true; }   // the next unarmed end is a change
    return done();
  }
  if (!tasks && !hookRoute) return done();                                // arming cannot be observed here
  if (input.stop_hook_active === true) return done();                     // never surface twice in a turn a Stop hook already continued

  const mode = gc.mode || (hookRoute ? 'block' : 'notice');
  const cmd = ['node', shq(slash(path.join(__dirname, 'inbox-wait.cjs'))), '--once',
    '--project', shq(slash(cfgR.root))].concat(sessionId ? ['--session', shq(sessionId)] : []).join(' ');
  const cause = hookRoute ? 'hook-route' : 'none';
  const why = hookRoute
    ? 'the Stop-hook watcher is opted in (INBOX_WAIT), yet no live generation of it was seen at this turn end'
    : 'no inbox wake source is armed';
  // The hint to opt in to the hook route only where opting in would start one (a session id is one of its gates).
  const hint = !hookRoute && sessionId ? '\nOr opt in to the Stop-hook watcher: env INBOX_WAIT=1 in .claude/settings.local.json.' : '';
  const text = `[watch-guard] this session watches the board inbox (.agent/inbox-watch.json) and ${why} — inbound would wait`
    + ' for the next prompt. Before ending the turn, start the watcher as a background command; it ends when meaningful'
    + ' inbound arrives (that is the wake), and it is started again after each wake:\n  ' + cmd + hint;
  if (mode === 'block') { out.decision = 'block'; out.reason = text; return done(); }
  // notice: once per state change (first unarmed end · unarmed after armed · another cause) or per hour.
  const now = Date.now();
  const changed = !notice || notice.armed === true || notice.cause !== cause;
  const hourly = !notice || now - notice.at >= NOTICE_EVERY_MS || notice.at > now;
  if (changed || hourly) {
    messages.push(text + `\n(This notice repeats when the state changes or after an hour; guard.mode "block" makes it a block, "off" silences it.)`);
    notice = { at: now, cause, armed: false };
    dirty = true;
  }
  return done();
}

main().catch(() => { /* never throws */ });
