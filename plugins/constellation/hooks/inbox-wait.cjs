#!/usr/bin/env node
'use strict';
// inbox-wait.cjs — wait for meaningful inbound on the channels this session owns (engine: inbox-watch-core.cjs).
//
// Background mode — the model starts it as a background command; the process ending IS the wake:
//   node inbox-wait.cjs --once [--max-sec 21600] [--poll-ms 3000] [--session <id>] [--project <dir>] [--also "<cmd>"]
//                       [--config <file>] [--agent-sessions <file>] [--cwd <dir>]
//     Polls every --poll-ms. When a meaningful batch is ready (after the coalescing window, inside the hourly wake
//     budget) it prints the notice — channel, line number, name, sender, why; never values — and one `read:` command
//     line, then exits 0. Re-arm with the same command after handling it. The probe's surfaced cursor is not touched:
//     reading the bodies and advancing that cursor stay with the reader (§13.16.10). The coalescing window and
//     --max-sec run on a monotonic clock; only the hourly wake budget follows the wall clock.
//     The `read:` line is POSIX-quoted and repeats the session id, the arm-time directory (--cwd) and any config /
//     registry path that came from an argument or the environment, so it works as printed from any directory and from
//     a shell that lacks that environment.
// Inspection:
//   node inbox-wait.cjs --status [--json] [--session <id>] [--project <dir>]   resolved config · channels · own cursors (no values)
//   node inbox-wait.cjs --show-last [--session <id>] [--project <dir>]         full bodies of the last wake, secrets masked;
//                                                                              a line whose bytes changed since the wake is not printed
//   --config <file> / --agent-sessions <file> (any mode): the config file and session registry, over env
//   INBOX_WATCH_CONFIG / AGENT_SESSIONS_PATH. --cwd <dir> (any mode): the base of relative registry `ownInboxes`
//   entries (default: the current directory).
// Hook mode (no mode flag) — an asyncRewake Stop hook: `{ "type": "command", "command": "node <dir>/inbox-wait.cjs
//   --lease-sec 21600", "asyncRewake": true, "timeout": 21720 }`. The harness runs it in the background at every turn
//   end; exit 2 wakes the session with the stderr text, any other exit is silent.
//   Opt-in, both required: env INBOX_WAIT = 1/true AND a config (.agent/inbox-watch.json or INBOX_WATCH_CONFIG). Without
//   either it exits 0 at once — no output, no files. The env opt-in counts only when it does not come from the committed
//   <project>/.claude/settings.json alone (that file's `env` reaches every collaborator): set it in
//   .claude/settings.local.json or the user settings (<CLAUDE_CONFIG_DIR or ~/.claude>/settings.json). An unattended
//   session (CLAUDE_CODE_SESSION_ATTENDED=0, or without that variable a known non-interactive CLAUDE_CODE_ENTRYPOINT:
//   sdk-cli, sdk-ts, sdk-py) stands down too: a `claude -p` run waits for its asyncRewake hooks, so a watcher would hold
//   it until the lease ends. A session without a session id stands down as well. These gates are one function,
//   inbox-watch-core.cjs hookRouteOn, which the turn-end guard calls too.
//   Generations: each run writes a new generation token for its session_id; an older generation of the SAME session sees
//   it within one poll and exits 0 («superseded»). Other sessions are untouched.
//   First-poll grace (2 s): the probe of the same turn end delivers what arrived during the turn and advances its surfaced
//   cursor; the watcher reads only after the grace, and a channel whose own cursor is behind the surfaced cursor re-arms
//   from there — what the probe just delivered does not wake the session again.
//   Wake: a meaningful batch (coalescing window and hourly budget of inbox-watch-core.cjs) → the wake notice on stderr,
//   exit 2. Values are never printed.
//   Lease: after --lease-sec (default 21600; env INBOX_WAIT_LEASE_SEC may lower it, never raise it) with nothing to wake
//   for, it exits 2 with a one-line «lease ended» notice, so the turn that follows re-arms it instead of the hook timeout
//   killing it silently. PROVISIONAL: how long the harness keeps an asyncRewake child alive is not documented and has not
//   been measured beyond 3120 s; the timeout in the hook entry must stay above the lease (lease + 120 s). The pulse
//   record (below) shows how long each generation actually lived.
//   Quiet lease: a lease wake is a Stop-hook wake, and the harness caps consecutive Stop-hook continuations (8 by default,
//   reset only when the model calls a tool — an empty lease wake ends without one). So consecutive lease ends are
//   counted: a generation whose previous generation ended with «lease» carries the count on; anything else (a wake, a
//   person's turn that superseded it, a fatal report) resets it. The LEASE_QUIET_AFTER-th (4th) lease end in a row exits
//   0 and records «lease-quiet» instead of waking, leaving the rest of the cap to real wakes; the next turn end (a
//   person's prompt) starts a new generation, and the turn-end guard reports the quiet stretch once. An idle session
//   therefore stays armed for 4 leases (about 24 h at the default) and then waits for the next prompt.
//   Fatal (invalid config, classifier unavailable, no channel configured, a configured channel no session owns): reported
//   once per (config bytes, reason) with exit 2; later generations with the same cause exit 0 (the turn-end guard keeps
//   it visible without waking). A session that owns no channel because others own them exits 0 quietly.
//   State (.agent/.inbox-watch-state/<session>/): hook-gen (current generation) · hook-<gen>.json per generation — pid,
//   start, pulse every pulseMs (default 20 s), lease end and, when it ends, `exit: { reason, at }` with reason woke ·
//   lease · lease-quiet · superseded · fatal · fatal-quiet · not-owner — a record with no exit and a stale pulse is a
//   generation that died (read by watch-guard.cjs) · fatal.json · hook.log (one line per generation end, about 64 KB).
//   Tests only: INBOX_WAIT_GRACE_MS · INBOX_WAIT_POLL_MS · INBOX_WAIT_PULSE_MS (at most 10× the default) ·
//   INBOX_WAIT_LEASE_QUIET_AFTER (lower only).
//
// Exit codes (0 · 3 · 4 keep the meaning a line-polling background shell watcher gives them, so a re-arm loop written
//   for one works with the other):
//   0 = WAKE       a meaningful batch was printed (also: --status / --show-last succeeded; hook mode: anything but a wake)
//   3 = HEARTBEAT  --max-sec passed with nothing to wake for (a «HEARTBEAT» line is printed)
//   4 = ALSO       the --also command exited 0 (an «ALSO» line is printed)
//   5 = NOT ARMED  nothing to watch: no config (not joined), no channel owned by this session, invalid config,
//                  or the classifier could not be loaded — the reason is on stderr, stdout stays empty
//   1 = usage error
//   2 = (hook mode only) wake — the asyncRewake contract
// Session: --session, else (hook mode) the Stop input's session_id, else env CLAUDE_CODE_SESSION_ID, else "default"
//   (hook mode: no session = stand down). Project: --project, else env CLAUDE_PROJECT_DIR, else (hook mode) the Stop
//   input's cwd, else the current directory. Config and state: see inbox-watch-core.cjs.
//
// Node built-ins only. Never throws: an unexpected error is reported on stderr and ends with exit 5 (--once) or 0.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const DEFAULT_MAX_SEC = 21600;
const DEFAULT_POLL_MS = 3000;
const DEFAULT_LEASE_SEC = 21600;   // provisional — see the header
const DEFAULT_GRACE_MS = 2000;
const DEFAULT_PULSE_MS = 20000;
const MAX_PULSE_MS = 10 * DEFAULT_PULSE_MS;   // the turn-end guard reads at most this pulse period from a record
const KEEP_RECORDS = 6;            // generation records kept per session (the newest)
const LEASE_QUIET_AFTER = 4;       // the 4th lease end in a row is quiet (see the header)
const LOG_CAP = 64 * 1024;
const LOG_KEEP = 48 * 1024;
const EXIT = { wake: 0, usage: 1, heartbeat: 3, also: 4, notArmed: 5 };
const USAGE = 'usage: inbox-wait.cjs --once [--max-sec N] [--poll-ms N] [--session ID] [--project DIR] [--also CMD]\n'
  + '       inbox-wait.cjs --status [--json] [--session ID] [--project DIR]\n'
  + '       inbox-wait.cjs --show-last [--session ID] [--project DIR]\n'
  + '       inbox-wait.cjs [--lease-sec N]   (no mode flag: the asyncRewake Stop hook, Stop input on stdin)\n'
  + '       (every mode) [--config FILE] [--agent-sessions FILE] [--cwd DIR]';
const iso = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
const err = (s) => { try { process.stderr.write(s + '\n'); } catch (_) { /* closed */ } };
const monoMs = () => Number(process.hrtime.bigint() / 1000000n);   // unaffected by wall-clock steps

function parseArgs(argv) {
  const o = { mode: 'hook', maxSec: DEFAULT_MAX_SEC, pollMs: DEFAULT_POLL_MS, json: false };
  const modes = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { if (i + 1 >= argv.length) throw new Error(a + ' needs a value'); return argv[++i]; };
    const int = (lo) => { const n = Number(val()); if (!Number.isInteger(n) || n < lo) throw new Error(a + ' needs an integer >= ' + lo); return n; };
    switch (a) {
      case '--once': modes.push('once'); break;
      case '--status': modes.push('status'); break;
      case '--show-last': modes.push('show'); break;
      case '--json': o.json = true; break;
      case '--max-sec': o.maxSec = int(1); break;
      case '--poll-ms': o.pollMs = int(10); break;
      case '--session': o.session = val(); break;
      case '--project': o.project = val(); break;
      case '--also': o.also = val(); break;
      case '--config': o.config = val(); break;
      case '--agent-sessions': o.agentSessions = val(); break;
      case '--cwd': o.cwd = path.resolve(val()); break;
      case '--lease-sec': o.leaseSec = int(1); break;
      case '-h': case '--help': o.help = true; break;
      default: throw new Error('unknown argument: ' + a);
    }
  }
  if (modes.length > 1) throw new Error('choose one of --once / --status / --show-last');
  if (modes.length) o.mode = modes[0];
  return o;
}

function watcher(o, core) {
  return core.createWatcher({ env: process.env, cwd: o.cwd || process.cwd(), projectDir: o.project, sessionId: o.session, configFile: o.config, agentSessions: o.agentSessions });
}

function once(o, core) {
  const w = watcher(o, core);
  for (const n of w.notes) err('[inbox-wait] note: ' + n);
  if (w.status !== 'armed') {
    const why = w.status === 'absent' ? `no config (${w.configFile}) — not joined, nothing to watch` : (w.errors.join('; ') || w.status);
    err(`[inbox-wait] not armed — ${why}`);
    process.exitCode = EXIT.notArmed;
    return;
  }
  err(`[inbox-wait] armed ${iso()} — ${w.channels.length} channel(s): ${w.channels.map((c) => c.label).join(', ')} · session ${w.sessionKey}`);
  const t0 = monoMs();
  const loop = () => {
    let r;
    try { r = w.tick(Date.now(), monoMs()); } catch (e) { r = { notes: ['tick failed: ' + (e && e.message)] }; }
    for (const n of r.notes || []) err('[inbox-wait] note: ' + n);
    if (r.wake) {
      process.stdout.write(r.wake.text + '\n');
      w.commit(r.wake);
      process.exitCode = EXIT.wake;
      return;
    }
    if (o.also) {
      let a = null;
      try { a = spawnSync(o.also, { shell: true, stdio: 'ignore', timeout: 60000, windowsHide: true }); } catch (_) { a = null; }
      if (a && a.status === 0) {
        process.stdout.write(`[inbox-wait] ALSO ${iso()} — ${o.also}\n`);
        process.exitCode = EXIT.also;
        return;
      }
    }
    if (!w.hasPending() && monoMs() - t0 >= o.maxSec * 1000) {
      const held = r.held ? ` (${r.held} meaningful held by the wake budget until the hour turns)` : '';
      process.stdout.write(`[inbox-wait] HEARTBEAT ${iso()} — nothing meaningful in ${o.maxSec}s${held}\n`);
      process.exitCode = EXIT.heartbeat;
      return;
    }
    setTimeout(loop, o.pollMs);
  };
  loop();
}

function status(o, core) {
  const w = watcher(o, core);
  const d = w.describe();
  if (o.json) { process.stdout.write(JSON.stringify(d, null, 2) + '\n'); return; }
  const L = [`[inbox-wait] status=${d.status} · config=${d.configFile} (${d.configSource}) · session=${d.session}`];
  if (d.status !== 'absent') {
    L.push(`  state=${d.stateDir || '-'} · registry=${d.registry ? d.registry.state + (d.registry.path ? ' ' + d.registry.path : '') : '-'}`);
    L.push(`  coalesceMs=${d.coalesceMs} · wakeBudgetPerHour=${d.wakeBudgetPerHour} · scanCapBytes=${d.scanCapBytes} · maxSec=${o.maxSec} · pollMs=${o.pollMs}`);
    for (const c of d.channels) {
      L.push(`  watch ${c.label} ${c.inbox} size=${c.size == null ? 'missing' : c.size} cursor=${c.cursor ? `byte ${c.cursor.byteOffset} line ${c.cursor.lineNo == null ? '?' : c.cursor.lineNo}` : 'none (first arm)'}${c.cursorFile ? ' surfaced=' + c.cursorFile : ''} self=${c.selfAgentId || '-'} (${c.from})`);
    }
    for (const s of d.skipped) L.push(`  skip  ${s.label} ${s.inbox} — ${s.why}`);
    if (d.budget) L.push(`  budget hour=${d.budget.hour == null ? '-' : d.budget.hour} wakes=${d.budget.wakes} summaryEmitted=${d.budget.summaryEmitted} held=${d.held}`);
    if (d.lastWake) L.push(`  last wake ${new Date(d.lastWake.at).toISOString()} (${d.lastWake.kind}, ${d.lastWake.items} item(s))`);
  }
  for (const n of d.notes) L.push('  note  ' + n);
  for (const e of d.errors) L.push('  error ' + e);
  process.stdout.write(L.join('\n') + '\n');
}

function showLast(o, core) {
  const r = core.readLast({ env: process.env, cwd: o.cwd || process.cwd(), projectDir: o.project, sessionId: o.session, configFile: o.config, agentSessions: o.agentSessions });
  if (!r.ok) { err(`[inbox-wait] ${r.notArmed ? 'not armed — ' : ''}${r.error}`); process.exitCode = EXIT.notArmed; return; }
  process.stdout.write(r.text + '\n');
}

// ── hook mode (asyncRewake Stop hook) ────────────────────────────────────────
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const optedIn = (v) => /^(1|true)$/i.test(String(v == null ? '' : v).trim());   // same rule as core.optedIn
const posNum = (v) => { const n = Number(v); return v !== undefined && v !== null && v !== '' && Number.isFinite(n) && n > 0 ? n : null; };
const nonNegNum = (v, d) => { const n = Number(v); return v !== undefined && v !== null && v !== '' && Number.isFinite(n) && n >= 0 ? n : d; };
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(1, ms)));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (_) { return undefined; } }
function readStdinJson() { try { const o = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); return isObj(o) ? o : {}; } catch (_) { return {}; } }
// Temp file + rename, so a reader never sees half a record. Windows can refuse the rename for a moment while another
//   process reads the target: retry briefly.
function writeAtomic(file, data) {
  const tmp = file + '.' + process.pid + '.' + Date.now().toString(36) + '.tmp';
  fs.writeFileSync(tmp, data);
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); return; } catch (e) {
      if (i >= 20) { try { fs.unlinkSync(tmp); } catch (_) { /* gone */ } throw e; }
      const until = Date.now() + 25; while (Date.now() < until) { /* brief spin */ }
    }
  }
}
function appendLog(file, line) {
  try {
    try {
      const size = fs.statSync(file).size;
      if (size > LOG_CAP) {
        const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(LOG_KEEP);
        try { fs.readSync(fd, buf, 0, LOG_KEEP, size - LOG_KEEP); } finally { fs.closeSync(fd); }
        const nl = buf.indexOf(10);
        fs.writeFileSync(file, nl >= 0 ? buf.subarray(nl + 1) : buf);
      }
    } catch (_) { /* no log yet */ }
    fs.appendFileSync(file, iso() + ' ' + line + '\n');
  } catch (_) { /* best effort */ }
}
// The opt-in gates (env INBOX_WAIT · a session id · attended session · not the committed settings alone) are one function
//   in inbox-watch-core.cjs (hookRouteOn), called here and by the turn-end guard: the guard expects a generation exactly
//   when this hook starts one. The local optedIn above is only the early exit that keeps the core unloaded.
const genFiles = (dir) => ({ gen: path.join(dir, 'hook-gen'), rec: (g) => path.join(dir, 'hook-' + g + '.json'), fatal: path.join(dir, 'fatal.json'), log: path.join(dir, 'hook.log') });
// Keep the newest KEEP_RECORDS generation records (the guard reads them for generations that died without a record).
function pruneRecords(dir, keep) {
  try {
    const recs = [];
    for (const f of fs.readdirSync(dir)) {
      const m = /^hook-(.+)\.json$/.exec(f);
      if (!m || m[1] === keep) continue;
      const j = readJson(path.join(dir, f));
      recs.push({ f, at: isObj(j) && Number.isFinite(j.startedAt) ? j.startedAt : 0 });
    }
    recs.sort((a, b) => b.at - a.at);
    for (const r of recs.slice(KEEP_RECORDS - 1)) { try { fs.unlinkSync(path.join(dir, r.f)); } catch (_) { /* gone */ } }
  } catch (_) { /* best effort */ }
}
const secText = (s) => (!Number.isInteger(s) ? `${s} s` : s % 3600 === 0 ? `${s / 3600} h` : s % 60 === 0 ? `${s / 60} min` : `${s} s`);

async function hook(o) {
  const input = readStdinJson();   // read first: the harness writes the Stop input before anything here can exit
  const env = process.env;
  if (!optedIn(env.INBOX_WAIT)) return;                        // not opted in: no output, no files (before loading the core)
  let core;
  try { core = require('./inbox-watch-core.cjs'); } catch (_) { return; }
  const sessionId = o.session || (typeof input.session_id === 'string' && input.session_id) || env.CLAUDE_CODE_SESSION_ID || '';
  const cwd = o.cwd || (typeof input.cwd === 'string' && input.cwd ? path.resolve(input.cwd) : process.cwd());
  const cfgR = core.resolveConfig({ env, cwd, projectDir: o.project, configFile: o.config });
  if (cfgR.status === 'absent') return;                         // not joined: no output, no files
  // The one gate, shared with the turn-end guard (which waits for a generation exactly when this is true): env opt-in,
  //   a session id, an attended session, and the opt-in not only in the committed settings.
  if (!core.hookRouteOn(env, cfgR.root, sessionId)) {
    const d = sessionId ? core.stateDirFor(cfgR.root, sessionId) : null;
    if (d && fs.existsSync(d)) appendLog(genFiles(d).log, 'stand down: hook route off (INBOX_WAIT only in the committed .claude/settings.json, or an unattended session)');
    return;
  }
  const dir = core.stateDirFor(cfgR.root, sessionId);
  const F = genFiles(dir);
  const cap = o.leaseSec || DEFAULT_LEASE_SEC;
  const envLease = posNum(env.INBOX_WAIT_LEASE_SEC);
  const leaseSec = envLease !== null && envLease < cap ? envLease : cap;
  const graceMs = nonNegNum(env.INBOX_WAIT_GRACE_MS, DEFAULT_GRACE_MS);
  const pollMs = posNum(env.INBOX_WAIT_POLL_MS) || DEFAULT_POLL_MS;
  const pulseMs = Math.min(posNum(env.INBOX_WAIT_PULSE_MS) || DEFAULT_PULSE_MS, MAX_PULSE_MS);
  const envQuiet = posNum(env.INBOX_WAIT_LEASE_QUIET_AFTER);
  const quietAfter = envQuiet !== null && Number.isInteger(envQuiet) && envQuiet < LEASE_QUIET_AFTER ? envQuiet : LEASE_QUIET_AFTER;

  fs.mkdirSync(dir, { recursive: true });
  const gen = Date.now().toString(36) + '-' + process.pid.toString(36) + '-' + crypto.randomBytes(3).toString('hex');
  const t0 = monoMs();
  const startedAt = Date.now();
  // Consecutive lease ends before this generation: carried on only when the previous generation ended with «lease».
  const prevTok = readJson(F.gen);
  const prevRec = isObj(prevTok) && typeof prevTok.gen === 'string' ? readJson(F.rec(prevTok.gen)) : undefined;
  const leaseStreak = isObj(prevRec) && isObj(prevRec.exit) && prevRec.exit.reason === 'lease'
    ? (Number.isInteger(prevRec.leaseStreak) && prevRec.leaseStreak >= 0 ? prevRec.leaseStreak : 0) + 1 : 0;
  const rec = { v: 1, gen, pid: process.pid, startedAt, pulseAt: startedAt, pulseMs, leaseSec, leaseUntil: startedAt + Math.round(leaseSec * 1000), leaseStreak, exit: null };
  const writeRec = () => { try { writeAtomic(F.rec(gen), JSON.stringify(rec)); } catch (_) { /* the guard then sees no pulse */ } };
  writeRec();
  writeAtomic(F.gen, JSON.stringify({ gen, startedAt, pid: process.pid }));   // from here on, older generations stand down
  pruneRecords(dir, gen);
  // Unreadable or missing token = keep going (an unreadable file is not read as «superseded»).
  const mine = () => { const g = readJson(F.gen); return !isObj(g) || typeof g.gen !== 'string' || g.gen === gen; };
  const finish = (reason) => {
    rec.exit = { reason, at: Date.now() };
    rec.pulseAt = rec.exit.at;
    writeRec();
    appendLog(F.log, `gen=${gen} exit=${reason} lived=${Math.round((monoMs() - t0) / 1000)}s`);
  };

  // First-poll grace: the probe of this turn end delivers and advances its surfaced cursor first.
  const graceEnd = t0 + graceMs;
  while (monoMs() < graceEnd) {
    await sleep(Math.min(pollMs, graceEnd - monoMs()));
    if (!mine()) return finish('superseded');
  }

  const w = core.createWatcher({ env, cwd, projectDir: o.project, sessionId, configFile: o.config, agentSessions: o.agentSessions, rebaseBehindSurfaced: true });
  const problem = core.armProblem(w);
  if (problem) {
    if (!problem.fatal) return finish('not-owner');
    let bytes = Buffer.alloc(0);
    try { bytes = fs.readFileSync(cfgR.file); } catch (_) { /* unreadable: hash of nothing */ }
    const configHash = sha(bytes).slice(0, 16);
    const key = sha(configHash + '\u0000' + problem.reason).slice(0, 32);
    const prev = readJson(F.fatal);
    if (isObj(prev) && prev.key === key) return finish('fatal-quiet');   // reported for this cause already
    try { writeAtomic(F.fatal, JSON.stringify({ key, configHash, reason: problem.reason, at: Date.now(), gen })); } catch (_) { /* reported again next time */ }
    finish('fatal');
    err(`[inbox-wait] not armed — ${problem.reason}. Reported once for this configuration: fix .agent/inbox-watch.json`
      + ' (or the session registry); every turn end checks again. Nothing else to do in this turn.');
    process.exitCode = 2;
    return;
  }
  try { fs.unlinkSync(F.fatal); } catch (_) { /* none */ }   // armed: an earlier failure no longer applies

  let lastPulse = monoMs();
  for (;;) {
    if (!mine()) return finish('superseded');
    let r;
    try { r = w.tick(Date.now(), monoMs()); } catch (e) { r = { notes: ['tick failed: ' + (e && e.message)] }; }
    for (const n of r.notes || []) appendLog(F.log, `gen=${gen} note: ${n}`);
    if (r.wake) {
      if (!mine()) return finish('superseded');   // the newer generation reads the same lines (nothing committed)
      err(r.wake.text);
      w.commit(r.wake);
      finish('woke');
      process.exitCode = 2;
      return;
    }
    const m = monoMs();
    if (m - t0 >= leaseSec * 1000 && !w.hasPending()) {
      if (leaseStreak + 1 >= quietAfter) return finish('lease-quiet');   // keep the rest of the continuation cap for real wakes
      finish('lease');
      const held = r.held ? ` ${r.held} meaningful held by the wake budget until the hour turns.` : '';
      err(`[inbox-wait] lease ended — ${secText(leaseSec)} with nothing meaningful to wake for.${held}`
        + ' This wake only re-arms the watcher: end the turn (its turn end starts a new generation).');
      process.exitCode = 2;
      return;
    }
    const wall = Date.now();   // either clock: a wall-clock step or a suspend must not leave the pulse stale
    if (m - lastPulse >= pulseMs || wall - rec.pulseAt >= pulseMs || wall < rec.pulseAt) { rec.pulseAt = wall; writeRec(); lastPulse = m; }
    await sleep(pollMs);
  }
}

function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) {
    err('[inbox-wait] ' + e.message + '\n' + USAGE);
    process.exitCode = EXIT.usage;
    return;
  }
  if (o.help) { process.stdout.write(USAGE + '\n'); return; }
  if (o.mode === 'hook') {
    hook(o).catch(() => { /* never throws: an unexpected failure ends silently (exit 0 unless a wake was already printed) */ });
    return;
  }
  let core;
  try { core = require('./inbox-watch-core.cjs'); } catch (e) {
    err('[inbox-wait] core unavailable: ' + (e && e.message));
    process.exitCode = EXIT.notArmed;
    return;
  }
  if (o.mode === 'once') once(o, core);
  else if (o.mode === 'status') status(o, core);
  else showLast(o, core);
}

process.on('uncaughtException', (e) => {
  err('[inbox-wait] internal error: ' + (e && e.message));
  process.exit(process.argv.includes('--once') || process.argv.includes('--show-last') ? EXIT.notArmed : 0);
});
main();
