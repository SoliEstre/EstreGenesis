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
// Hook mode (no mode flag): reserved for the asyncRewake Stop hook; this version exits 0 without output.
//
// Exit codes (0 · 3 · 4 keep the meaning a line-polling background shell watcher gives them, so a re-arm loop written
//   for one works with the other):
//   0 = WAKE       a meaningful batch was printed (also: --status / --show-last succeeded, hook mode)
//   3 = HEARTBEAT  --max-sec passed with nothing to wake for (a «HEARTBEAT» line is printed)
//   4 = ALSO       the --also command exited 0 (an «ALSO» line is printed)
//   5 = NOT ARMED  nothing to watch: no config (not joined), no channel owned by this session, invalid config,
//                  or the classifier could not be loaded — the reason is on stderr, stdout stays empty
//   1 = usage error
// Session: --session, else env CLAUDE_CODE_SESSION_ID, else "default". Project: --project, else env
//   CLAUDE_PROJECT_DIR, else the current directory. Config and state: see inbox-watch-core.cjs.
//
// Node built-ins only. Never throws: an unexpected error is reported on stderr and ends with exit 5 (--once) or 0.

const path = require('path');
const { spawnSync } = require('child_process');

const DEFAULT_MAX_SEC = 21600;
const DEFAULT_POLL_MS = 3000;
const EXIT = { wake: 0, usage: 1, heartbeat: 3, also: 4, notArmed: 5 };
const USAGE = 'usage: inbox-wait.cjs --once [--max-sec N] [--poll-ms N] [--session ID] [--project DIR] [--also CMD]\n'
  + '       inbox-wait.cjs --status [--json] [--session ID] [--project DIR]\n'
  + '       inbox-wait.cjs --show-last [--session ID] [--project DIR]\n'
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

function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) {
    err('[inbox-wait] ' + e.message + '\n' + USAGE);
    process.exitCode = EXIT.usage;
    return;
  }
  if (o.help) { process.stdout.write(USAGE + '\n'); return; }
  if (o.mode === 'hook') return;   // reserved for the asyncRewake hook: silent no-op in this version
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
