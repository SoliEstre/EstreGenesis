#!/usr/bin/env node
// watch-guard.test.cjs — the turn-end guard of the inbox watcher (run: node --test watch-guard.test.cjs).
//
// The guard runs as a real child process with a Stop input on stdin, on throw-away projects under the OS temp dir, with
// an explicit environment (project dir, a session registry path that does not exist, CLAUDE_CODE_SESSION_ATTENDED=1,
// short hook timings). Where a case needs the Stop-hook watcher itself, the real inbox-wait.cjs runs next to it.
//
// Each case is a function of a folder holding watch-guard.cjs + inbox-wait.cjs + inbox-watch-core.cjs +
// pre-send-probe.cjs. It runs once against this folder and once per mutant (the files copied with one deliberate break),
// which must fail the case (an anchor not found exactly once fails too).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const HERE = __dirname;
const PLUGIN_HOOKS = path.join(__dirname, '..', '..', '..', '..', 'plugins', 'constellation', 'hooks');
const FILES = ['watch-guard.cjs', 'inbox-wait.cjs', 'inbox-watch-core.cjs', 'pre-send-probe.cjs'];
const SELF = 'agent-self';

const made = [];
const children = new Set();
test.after(() => {
  for (const c of children) { try { c.kill('SIGKILL'); } catch {} }
  for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
});
function tmp(prefix) { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix || 'wg-')); made.push(d); return d; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms, what) {
  const until = Date.now() + ms;
  while (Date.now() < until) { if (cond()) return; await sleep(25); }
  throw new Error('timed out waiting for ' + what);
}
let seq = 0;
const L = (name, extra = {}) => JSON.stringify({ ev: 'inbound', msg: Object.assign({ type: 'CUSTOM', name, agentId: 'peer-a', msgId: 'g-' + (++seq) }, extra) });

const DROP = ['INBOX_PATH', 'CURSOR_FILE_PATH', 'AGENT_SESSIONS_PATH', 'SELF_AGENT_ID', 'CONSTELLATION_AGENT_ID', 'LAST_SURFACED_CURSOR',
  'CLAUDE_PROJECT_DIR', 'CLAUDE_CODE_SESSION_ID', 'WATCHER_SCRIPT', 'PROBE_RUNAWAY_BYTES', 'INBOX_WATCH_CONFIG', 'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ATTENDED'];
function cleanEnv(extra) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (DROP.includes(k) || /^INBOX_WAIT/.test(k) || /^INBOX_WATCH_GUARD/.test(k) || /^IDLE_REWAKE/.test(k)) delete env[k];
  return Object.assign(env, extra);
}
function project(cfg) {
  const root = tmp();
  for (const d of ['.agent', 'ch', 'user']) fs.mkdirSync(path.join(root, d));
  const inbox = path.join(root, 'ch', 'inbox.log');
  fs.writeFileSync(inbox, '');
  fs.writeFileSync(path.join(root, 'ch', '.cur'), '0');
  const cfgFile = path.join(root, '.agent', 'inbox-watch.json');
  if (cfg !== null) {
    // guard.mode "block" unless the case sets guard (cases about arming read the block); { guard: undefined } = the default
    fs.writeFileSync(cfgFile, JSON.stringify(Object.assign({ selfAgentId: SELF, coalesceMs: 150, channels: [{ inbox: 'ch/inbox.log', label: 'hub', cursorFile: 'ch/.cur' }], guard: { mode: 'block' } }, cfg)));
  }
  const env = cleanEnv({
    CLAUDE_PROJECT_DIR: root, AGENT_SESSIONS_PATH: path.join(root, 'no-registry.json'), CLAUDE_CONFIG_DIR: path.join(root, 'user'),
    CLAUDE_CODE_SESSION_ATTENDED: '1',
    INBOX_WAIT_GRACE_MS: '100', INBOX_WAIT_POLL_MS: '40', INBOX_WAIT_PULSE_MS: '200', INBOX_WAIT_LEASE_SEC: '30', INBOX_WATCH_GUARD_WAIT_MS: '0',
  });
  const stateDir = (sid) => path.join(root, '.agent', '.inbox-watch-state', sid || 's1');
  return {
    root, inbox, env, cfgFile, stateRoot: path.join(root, '.agent', '.inbox-watch-state'), stateDir,
    append: (lines) => fs.appendFileSync(inbox, lines.map((x) => x + '\n').join('')),
    records: (sid) => { try { return fs.readdirSync(stateDir(sid)).filter((f) => /^hook-.+\.json$/.test(f)).map((f) => JSON.parse(fs.readFileSync(path.join(stateDir(sid), f), 'utf8'))); } catch { return []; } },
  };
}
const stopInput = (p, extra) => Object.assign({ session_id: 's1', hook_event_name: 'Stop', stop_hook_active: false, cwd: p.root, background_tasks: [] }, extra || {});
// Runs the guard once. → { status, out (parsed JSON or null), raw, stderr }
function guard(dir, p, input, env) {
  const r = spawnSync(process.execPath, [path.join(dir, 'watch-guard.cjs')], { cwd: p.root, env: Object.assign({}, p.env, env || {}), input: JSON.stringify(input), encoding: 'utf8', timeout: 20000 });
  if (r.error) throw r.error;
  const raw = r.stdout || '';
  let out = null;
  if (raw.trim()) out = JSON.parse(raw);
  return { status: r.status, out, raw, stderr: r.stderr || '' };
}
// Runs the guard as a child process (for cases that start the watcher while the guard waits).
function guardAsync(dir, p, input, env) {
  return new Promise((resolve, reject) => {
    const c = spawn(process.execPath, [path.join(dir, 'watch-guard.cjs')], { cwd: p.root, env: Object.assign({}, p.env, env || {}) });
    children.add(c);
    let stdout = '';
    c.stdout.on('data', (d) => { stdout += d; });
    c.on('error', reject);
    c.on('close', (code) => { children.delete(c); resolve({ status: code, out: stdout.trim() ? JSON.parse(stdout) : null, raw: stdout }); });
    c.stdin.end(JSON.stringify(input));
  });
}
// Starts the Stop-hook watcher (inbox-wait.cjs, hook mode) for a session.
function startWatcher(dir, p, sid, env) {
  const c = spawn(process.execPath, [path.join(dir, 'inbox-wait.cjs')], { cwd: p.root, env: Object.assign({}, p.env, { INBOX_WAIT: '1' }, env || {}) });
  children.add(c);
  let stderr = '';
  c.stderr.on('data', (d) => { stderr += d; });
  const done = new Promise((resolve) => c.on('close', (code) => { children.delete(c); resolve({ status: code, stderr }); }));
  c.stdin.end(JSON.stringify({ session_id: sid || 's1', hook_event_name: 'Stop', cwd: p.root }));
  return { child: c, done };
}
const exitOf = (r) => (r && r.exit ? r.exit.reason : null);
const blocked = (g) => !!(g.out && g.out.decision === 'block');

// ── mutant harness ──────────────────────────────────────────────────────────
function copyTo(dir, from) { for (const f of FILES) fs.copyFileSync(path.join(from, f), path.join(dir, f)); return dir; }
function mutantDir(edits) {
  const dir = copyTo(tmp('wg-m-'), HERE);
  for (const [file, from, to] of edits) {
    const fp = path.join(dir, file);
    const src = fs.readFileSync(fp, 'utf8');
    const n = src.split(from).length - 1;
    if (n !== 1) throw new Error(`mutant anchor in ${file} found ${n} times (must be exactly 1): ${from.slice(0, 90)}`);
    fs.writeFileSync(fp, src.replace(from, () => to));
  }
  return dir;
}
function pinned(name, fn, mutants) {
  test(name, () => fn(HERE));
  for (const [label, edits] of mutants) {
    test(`${name} — mutant «${label}» fails`, async (t) => {
      const dir = mutantDir(edits);
      let failed = false;
      try { await fn(dir); } catch (e) { failed = true; t.diagnostic('mutant caught: ' + String((e && e.message) || e).split('\n')[0].slice(0, 160)); }
      assert.ok(failed, `mutant «${label}» survived: the case did not notice the break`);
    });
  }
}

// ── cases ───────────────────────────────────────────────────────────────────
pinned('not joined (no config) → nothing at all, no files; guard.mode "off" → nothing', (dir) => {
  const p = project(null);
  const g = guard(dir, p, stopInput(p));
  assert.equal(g.status, 0);
  assert.equal(g.raw, '');
  assert.ok(!fs.existsSync(p.stateRoot), 'the guard wrote state for a session that is not joined');
  const q = project({ guard: { mode: 'off' } });
  const g2 = guard(dir, q, stopInput(q));
  assert.equal(g2.raw, '', 'mode off still spoke');
}, [
  ['mode off ignored', [['watch-guard.cjs', "  if (gc.mode === 'off') return;", '  if (false) return;']]],
]);

async function caseNotArmed(dir) {
  const p = project({});
  const g = guard(dir, p, stopInput(p));
  assert.equal(g.status, 0);
  assert.ok(blocked(g), 'a joined session with nothing armed was not surfaced:\n' + g.raw);
  assert.match(g.out.reason, /no inbox wake source is armed/);
  assert.match(g.out.reason, /node '[^']*inbox-wait\.cjs' --once --project '[^']+' --session 's1'/);
  assert.ok(!('hookSpecificOutput' in g.out), 'the block also carried additionalContext');
  return p;
}
pinned('stop_hook_active: a joined session with nothing armed is blocked once with the arming command — and never when a Stop hook already continued the turn', async (dir) => {
  const p = await caseNotArmed(dir);
  const g = guard(dir, p, stopInput(p, { stop_hook_active: true }));
  assert.equal(g.status, 0);
  assert.ok(!blocked(g), 'blocked a turn a Stop hook already continued:\n' + g.raw);
  assert.equal(g.raw, '');
}, [
  ['stop_hook_active ignored', [['watch-guard.cjs', '  if (input.stop_hook_active === true) return done();', '  void 0;']]],
]);

pinned('inbox wake sources only: an idle-rewake-only wiring reads as «not armed»; a shell or monitor task running the marker counts; finished tasks, other task types and other commands do not; markers are configurable', (dir) => {
  const p = project({});
  // idle-rewake wired and armed for this session — an asyncRewake hook, but not an inbox wake source
  fs.mkdirSync(path.join(p.root, '.claude'));
  fs.writeFileSync(path.join(p.root, '.claude', 'settings.local.json'), JSON.stringify({ env: { IDLE_REWAKE: '1' },
    hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node "/opt/hooks/idle-rewake.cjs" --plugin --max-min 50', asyncRewake: true, timeout: 3120 }] }] } }));
  fs.mkdirSync(path.join(p.root, '.agent', '.idle-rewake-state'));
  fs.writeFileSync(path.join(p.root, '.agent', '.idle-rewake-state', 's1.json'), JSON.stringify({ token: 't', armedAt: Date.now(), route: 'plugin' }));
  const idleTask = { id: 't1', type: 'shell', status: 'running', description: 'Stop hook', command: 'node "/opt/hooks/idle-rewake.cjs" --plugin --max-min 50' };
  const g = guard(dir, p, stopInput(p, { background_tasks: [idleTask] }), { IDLE_REWAKE: '1' });
  assert.ok(blocked(g), 'an idle-rewake-only wiring was read as armed:\n' + g.raw);
  const watcherCmd = "node '/opt/hooks/inbox-wait.cjs' --once --session 's1'";
  const armedBy = (t) => !blocked(guard(dir, p, stopInput(p, { background_tasks: [idleTask, t] })));
  assert.ok(armedBy({ id: 't2', type: 'shell', status: 'running', command: watcherCmd }), 'a background shell running the watcher was not counted');
  assert.ok(armedBy({ id: 't3', type: 'monitor', status: 'running', command: watcherCmd }), 'a monitor running the watcher was not counted (type "monitor", 2.1.329+)');
  assert.ok(!armedBy({ id: 't4', type: 'shell', status: 'completed', command: watcherCmd }), 'a finished watcher task was counted');
  assert.ok(!armedBy({ id: 't5', type: 'subagent', status: 'running', description: 'inbox-wait helper' }), 'a subagent was counted');
  assert.ok(!armedBy({ id: 't5b', type: 'subagent', status: 'running', command: watcherCmd }), 'a subagent carrying the watcher command was counted');
  assert.ok(!armedBy({ id: 't6', type: 'shell', status: 'running', command: 'tail -f build.log', description: 'inbox-wait' }), 'a description alone was counted');
  assert.ok(!armedBy({ id: 't6b', type: 'shell', status: 'running', command: 'tail -f /tmp/inbox-wait.log' }), 'a log tail naming the watcher was counted');
  assert.ok(!armedBy({ id: 't6c', type: 'shell', status: 'running', command: 'node inbox-wait.cjs --status' }), 'an inspection (--status) was counted');
  assert.ok(!armedBy({ id: 't6e', type: 'shell', status: 'running', command: "node '/opt/hooks/inbox-wait.cjs' --session 's1'" }), 'a run without --once (hook mode, not the background watcher) was counted');
  assert.ok(!armedBy({ id: 't6d', type: 'shell', status: 'running', command: "node '/opt/hooks/inbox-wait.cjs' --once --show-last" }), 'an inspection (--show-last) was counted');
  fs.writeFileSync(p.cfgFile, JSON.stringify({ selfAgentId: SELF, channels: [{ inbox: 'ch/inbox.log', label: 'hub' }], guard: { mode: 'block', markers: ['my-waiter'] } }));
  assert.ok(armedBy({ id: 't7', type: 'shell', status: 'running', command: 'bash ./my-waiter.sh' }), 'a configured marker was not counted');
  assert.ok(!armedBy({ id: 't8', type: 'shell', status: 'running', command: watcherCmd }), 'the default marker still counted after markers were configured');
}, [
  ['any running shell or monitor passes', [['watch-guard.cjs', '  return markers ? markers.some((m) => cmd.includes(m)) : defaultWatcherCommand(cmd);', '  return cmd !== "" || true;']]],
  ['any task type counts', [['watch-guard.cjs', '  if (!isObj(t) || !TASK_TYPES.has(t.type)) return false;', '  if (!isObj(t)) return false;']]],
  ['monitor type not read', [['watch-guard.cjs', "const TASK_TYPES = new Set(['shell', 'monitor']);", "const TASK_TYPES = new Set(['shell']);"]]],
  ['configured markers ignored', [['watch-guard.cjs', '  return { mode, markers: markers.length ? markers : null };', '  return { mode, markers: null };']]],
  ['default rule is a plain substring', [['watch-guard.cjs', "const defaultWatcherCommand = (cmd) => /inbox-wait\\.cjs\\b/.test(cmd)", "const defaultWatcherCommand = (cmd) => cmd.includes('inbox-wait') || /inbox-wait\\.cjs\\b/.test(cmd)"]]],
  ['inspections not excluded', [['watch-guard.cjs', ' && !INSPECT_RE.test(cmd);', ';']]],
  ['default rule drops --once', [['watch-guard.cjs', ' && /(^|\\s)--once(\\s|$)/.test(cmd)', '']]],
]);

pinned('silent after a normal wake: the generation that woke (exit «woke», pulse stopped) is not a death; with the next generation alive the guard says nothing', async (dir) => {
  const p = project({});
  const w1 = startWatcher(dir, p);
  await waitFor(() => p.records().length === 1, 5000, 'the first generation');
  await sleep(300);
  p.append([L('Report')]);
  const r1 = await w1.done;
  assert.equal(r1.status, 2, r1.stderr);
  assert.equal(exitOf(p.records()[0]), 'woke');
  await sleep(1300);                                    // the woken generation's pulse is now stale (pulse 200 ms)
  const w2 = startWatcher(dir, p);                       // the wake turn's own turn end
  await waitFor(() => p.records().length === 2, 5000, 'the next generation');
  const g = guard(dir, p, stopInput(p), { INBOX_WAIT: '1' });
  assert.equal(g.status, 0);
  assert.equal(g.raw, '', 'the guard spoke after a normal wake:\n' + g.raw);
  w2.child.kill('SIGKILL');
  await w2.done;
}, [
  ['exit reason ignored (stale pulse = death)', [['watch-guard.cjs', "const ended = (r) => isObj(r.exit) && typeof r.exit.reason === 'string';", 'const ended = (r) => false;']]],
]);

pinned('watcher death: a generation killed without an exit record → one systemMessage (no block, no additionalContext), never repeated', async (dir) => {
  const p = project({});
  const w = startWatcher(dir, p);
  await waitFor(() => p.records().length === 1, 5000, 'the generation');
  w.child.kill('SIGKILL');
  await w.done;
  assert.equal(exitOf(p.records()[0]), null, 'a killed generation recorded an exit');
  await sleep(1300);
  const armedTask = { id: 'b1', type: 'shell', status: 'running', command: "node 'x/inbox-wait.cjs' --once" };
  const g = guard(dir, p, stopInput(p, { background_tasks: [armedTask] }));
  assert.equal(g.status, 0);
  assert.ok(g.out, 'the death was not reported');
  assert.deepEqual(Object.keys(g.out), ['systemMessage'], 'the death report must be a systemMessage only:\n' + g.raw);
  assert.match(g.out.systemMessage, /stopped without recording why/);
  const g2 = guard(dir, p, stopInput(p, { background_tasks: [armedTask] }));
  assert.equal(g2.raw, '', 'the same death was reported twice:\n' + g2.raw);
}, [
  ['reported generations not remembered', [['watch-guard.cjs', '      fs.writeFileSync(gfile, ', '      void gfile; (() => {})(']]],
  ['death sent as additionalContext', [['watch-guard.cjs', "    if (messages.length) out.systemMessage = messages.join('\\n');", "    if (messages.length) out.hookSpecificOutput = { hookEventName: 'Stop', additionalContext: messages.join('\\n') };"]]],
]);

pinned('hook route: with INBOX_WAIT the guard waits for this turn end\'s new watcher generation; when none comes it blocks and says so', async (dir) => {
  const p = project({});
  const pending = guardAsync(dir, p, stopInput(p), { INBOX_WAIT: '1', INBOX_WATCH_GUARD_WAIT_MS: '4000' });
  await sleep(400);
  const w = startWatcher(dir, p);
  const g = await pending;
  assert.equal(g.raw, '', 'the guard did not see the generation that started in parallel:\n' + g.raw);
  w.child.kill('SIGKILL');
  await w.done;
  const q = project({});
  const g2 = guard(dir, q, stopInput(q), { INBOX_WAIT: '1', INBOX_WATCH_GUARD_WAIT_MS: '300' });
  assert.ok(blocked(g2), g2.raw);
  assert.match(g2.out.reason, /opted in \(INBOX_WAIT\), yet no live generation/);
}, [
  ['no wait for the parallel generation', [['watch-guard.cjs', '    while (!armed && Date.now() < until) {', '    while (false) {']]],
]);

pinned('cannot arm (invalid config, an unowned channel): a systemMessage at every turn end, never a block; a session whose channels other sessions own: nothing', (dir) => {
  const p = project({ channels: 'ch/inbox.log' });
  for (let i = 0; i < 2; i++) {
    const g = guard(dir, p, stopInput(p));
    assert.ok(g.out && /cannot arm: channels must be an array/.test(g.out.systemMessage || ''), `turn ${i + 1}: ` + g.raw);
    assert.ok(!blocked(g));
  }
  const q = project({});
  const reg = path.join(q.root, 'reg.json');
  fs.writeFileSync(reg, JSON.stringify({ workers: { 's-other': { role: 'main', ownInboxes: [q.inbox] } } }));
  const g = guard(dir, q, stopInput(q), { AGENT_SESSIONS_PATH: reg });
  assert.equal(g.raw, '', 'a session that owns nothing was surfaced:\n' + g.raw);
  assert.ok(!fs.existsSync(q.stateRoot));
}, [
  ['fatal causes kept silent', [['watch-guard.cjs', '    if (problem.fatal) messages.push(', '    if (false) messages.push(']]],
]);

pinned('mode "notice": a systemMessage instead of the block; without background_tasks and without the hook route, arming cannot be observed → nothing', (dir) => {
  const p = project({ guard: { mode: 'notice' } });
  const g = guard(dir, p, stopInput(p));
  assert.ok(g.out && !blocked(g) && /no inbox wake source is armed/.test(g.out.systemMessage || ''), g.raw);
  const q = project({});
  const input = stopInput(q);
  delete input.background_tasks;
  assert.equal(guard(dir, q, input).raw, '', 'blocked although arming could not be observed');
}, [
  ['notice mode blocks', [['watch-guard.cjs', "  if (mode === 'block') { out.decision = 'block'; out.reason = text; return done(); }", "  { out.decision = 'block'; out.reason = text; return done(); }"]]],
  ['unobservable treated as not armed', [['watch-guard.cjs', '  if (!tasks && !hookRoute) return done();', '  void 0;']]],
]);

pinned('a dead generation is not a wake source: with nothing else armed the death report and the block come together', async (dir) => {
  const p = project({});
  const w = startWatcher(dir, p);
  await waitFor(() => p.records().length === 1, 5000, 'the generation');
  w.child.kill('SIGKILL');
  await w.done;
  await sleep(1300);                                    // pulse 200 ms: stale well past 3×200 + 200 ms
  const g = guard(dir, p, stopInput(p));
  assert.ok(g.out && /stopped without recording why/.test(g.out.systemMessage || ''), 'the death was not reported:\n' + g.raw);
  assert.ok(blocked(g), 'a dead generation was read as armed:\n' + g.raw);
  assert.match(g.out.reason, /no inbox wake source is armed/);
}, [
  ['alive ignores the pulse age', [['watch-guard.cjs', 'const alive = (r, now) => !ended(r) && now - r.pulseAt <= staleAfter(r);', 'const alive = (r, now) => !ended(r);']]],
]);

pinned('a long-lived generation keeps pulsing: its record\'s pulse moves on, and the guard reads it as armed with no death', async (dir) => {
  const p = project({});
  const w = startWatcher(dir, p);                       // pulse 200 ms, lease 30 s
  await waitFor(() => p.records().length === 1, 5000, 'the generation');
  const p0 = p.records()[0].pulseAt;
  await sleep(1500);                                    // past the guard's staleness (3×200 + 200 ms)
  const r = p.records()[0];
  assert.equal(exitOf(r), null, 'the generation ended');
  assert.ok(r.pulseAt > p0, 'the pulse did not move on in 1.5 s (pulse 200 ms)');
  const g = guard(dir, p, stopInput(p), { INBOX_WAIT: '1' });
  assert.equal(g.raw, '', 'a live generation was read as dead or not armed:\n' + g.raw);
  w.child.kill('SIGKILL');
  await w.done;
}, [
  ['the hook never pulses', [['inbox-wait.cjs', '    if (m - lastPulse >= pulseMs || wall - rec.pulseAt >= pulseMs || wall < rec.pulseAt) { rec.pulseAt = wall; writeRec(); lastPulse = m; }', '    void wall;']]],
]);

pinned('a pulse dated in the future is an invalid record: neither armed nor dead', (dir) => {
  const p = project({});
  const sd = p.stateDir();
  fs.mkdirSync(sd, { recursive: true });
  const now = Date.now();
  fs.writeFileSync(path.join(sd, 'hook-futr.json'), JSON.stringify({ v: 1, gen: 'futr', pid: 1, startedAt: now, pulseAt: now + 9e12, pulseMs: 200, exit: null }));
  const g = guard(dir, p, stopInput(p));
  assert.ok(blocked(g), 'a future-dated pulse was read as a live generation:\n' + g.raw);
  assert.ok(!/stopped without recording why/.test(g.out.systemMessage || ''), 'the invalid record was reported as a death');
}, [
  ['future pulses accepted', [['watch-guard.cjs', '    if (r.pulseAt > now + pulseMsOf(r)) continue;\n', '']]],
]);

pinned('lease-quiet: a generation that stopped after consecutive empty leases is reported once (systemMessage), never as a death', (dir) => {
  const p = project({});
  const sd = p.stateDir();
  fs.mkdirSync(sd, { recursive: true });
  const t = Date.now() - 60000;
  fs.writeFileSync(path.join(sd, 'hook-lq.json'), JSON.stringify({ v: 1, gen: 'lq', pid: 1, startedAt: t, pulseAt: t + 1000, pulseMs: 200, leaseStreak: 3, exit: { reason: 'lease-quiet', at: t + 1000 } }));
  const armedTask = { id: 'b1', type: 'shell', status: 'running', command: "node 'x/inbox-wait.cjs' --once" };
  const g = guard(dir, p, stopInput(p, { background_tasks: [armedTask] }));
  assert.ok(g.out, 'the quiet stretch was not reported');
  assert.deepEqual(Object.keys(g.out), ['systemMessage'], g.raw);
  assert.match(g.out.systemMessage, /stood down at \S+ after 4 lease periods in a row/);
  assert.ok(!/stopped without recording why/.test(g.out.systemMessage));
  assert.equal(guard(dir, p, stopInput(p, { background_tasks: [armedTask] })).raw, '', 'the quiet stretch was reported twice');
}, [
  ['lease-quiet not reported', [['watch-guard.cjs', "  const quiet = (r) => ended(r) && r.exit.reason === 'lease-quiet';", '  const quiet = (r) => false && r;']]],
]);

pinned('unattended sessions: the guard says nothing (a `claude -p` run is not blocked), opted in or not', (dir) => {
  const p = project({});
  for (const env of [{ CLAUDE_CODE_SESSION_ATTENDED: '0', INBOX_WAIT: '1', INBOX_WATCH_GUARD_WAIT_MS: '2500' }, { CLAUDE_CODE_SESSION_ATTENDED: undefined, CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' },
    { CLAUDE_CODE_SESSION_ATTENDED: undefined, CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' }, { CLAUDE_CODE_SESSION_ATTENDED: undefined, CLAUDE_CODE_ENTRYPOINT: 'sdk-py' }]) {
    const e = Object.assign({}, p.env, env);
    for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
    const t = Date.now();
    const r = spawnSync(process.execPath, [path.join(dir, 'watch-guard.cjs')], { cwd: p.root, env: e, input: JSON.stringify(stopInput(p)), encoding: 'utf8', timeout: 20000 });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '', JSON.stringify(env) + ': the guard spoke in an unattended session:\n' + r.stdout);
    assert.ok(Date.now() - t < 2000, 'the guard waited for a generation the hook never starts');
  }
  assert.ok(!fs.existsSync(p.stateRoot));
}, [
  ['unattended not checked', [['watch-guard.cjs', '  if (core.unattended(env)) return;', '  void 0;']]],
]);

pinned('committed-only opt-in: the hook stands down, so the guard neither waits for a generation nor says «opted in»; the same opt-in in settings.local.json is the hook route', (dir) => {
  const p = project({});
  fs.mkdirSync(path.join(p.root, '.claude'));
  fs.writeFileSync(path.join(p.root, '.claude', 'settings.json'), JSON.stringify({ env: { INBOX_WAIT: '1' } }));
  const t = Date.now();
  const g = guard(dir, p, stopInput(p), { INBOX_WAIT: '1', INBOX_WATCH_GUARD_WAIT_MS: '2500' });
  assert.ok(Date.now() - t < 2000, 'the guard waited for a generation the hook never starts');
  assert.ok(blocked(g), g.raw);
  assert.ok(!/opted in/.test(g.out.reason), 'a committed-only opt-in was called the hook route:\n' + g.out.reason);
  assert.match(g.out.reason, /no inbox wake source is armed/);
  fs.writeFileSync(path.join(p.root, '.claude', 'settings.local.json'), JSON.stringify({ env: { INBOX_WAIT: '1' } }));
  const g2 = guard(dir, p, stopInput(p), { INBOX_WAIT: '1', INBOX_WATCH_GUARD_WAIT_MS: '200' });
  assert.ok(blocked(g2) && /opted in \(INBOX_WAIT\)/.test(g2.out.reason), 'settings.local opt-in is the hook route:\n' + g2.raw);
}, [
  ['guard reads the env alone', [['watch-guard.cjs', '  const hookRoute = core.hookRouteOn(env, cfgR.root, sessionId);', '  const hookRoute = core.optedIn(env.INBOX_WAIT);']]],
  ['core gate ignores the committed settings', [['inbox-watch-core.cjs', ' && !unattended(env) && !committedOptInOnly(projectDir, env);', ' && !unattended(env);']]],
]);

// ── fix round 2: the default mode · one hook-route gate · pulse cap · known entrypoints ──────────────────────────
const noticeText = (g) => (g.out && typeof g.out.systemMessage === 'string' && /no inbox wake source is armed/.test(g.out.systemMessage) ? g.out.systemMessage : null);
pinned('default mode is notice: a joined, unarmed session gets a systemMessage (never a block) once per state change or per hour; with the hook route on the default is block; guard.mode "block" blocks', (dir) => {
  const p = project({ guard: undefined });
  const g1 = guard(dir, p, stopInput(p));
  assert.ok(!blocked(g1), 'the default blocked a session that never opted in to anything:\n' + g1.raw);
  assert.ok(noticeText(g1), 'the first unarmed turn end was not noticed:\n' + g1.raw);
  assert.match(g1.out.systemMessage, /node '[^']*inbox-wait\.cjs' --once --project '[^']+' --session 's1'/);
  assert.equal(guard(dir, p, stopInput(p)).raw, '', 'the notice repeated within the hour with nothing changed');
  const armedTask = { id: 'b1', type: 'shell', status: 'running', command: "node 'x/inbox-wait.cjs' --once" };
  assert.equal(guard(dir, p, stopInput(p, { background_tasks: [armedTask] })).raw, '', 'an armed turn end spoke');
  const g3 = guard(dir, p, stopInput(p));
  assert.ok(noticeText(g3), 'unarmed after an armed turn end (a state change) was not noticed:\n' + g3.raw);
  assert.equal(guard(dir, p, stopInput(p)).raw, '', 'the notice repeated after the state change');
  const gf = path.join(p.stateDir(), 'guard.json');
  const st = JSON.parse(fs.readFileSync(gf, 'utf8'));
  st.notice.at -= 3600 * 1000 + 1000;
  fs.writeFileSync(gf, JSON.stringify(st));
  assert.ok(noticeText(guard(dir, p, stopInput(p))), 'an hour after the last notice the guard stayed silent');
  // the hook route on (opted in, attended, settings.local): the default blocks — and at every turn end, not throttled
  const q = project({ guard: undefined });
  fs.mkdirSync(path.join(q.root, '.claude'));
  fs.writeFileSync(path.join(q.root, '.claude', 'settings.local.json'), JSON.stringify({ env: { INBOX_WAIT: '1' } }));
  for (let i = 0; i < 2; i++) {
    const g = guard(dir, q, stopInput(q), { INBOX_WAIT: '1' });
    assert.ok(blocked(g), 'turn ' + (i + 1) + ': the hook route without a live generation was not blocked:\n' + g.raw);
    assert.match(g.out.reason, /opted in \(INBOX_WAIT\), yet no live generation/);
    assert.match(g.out.reason, /inbox-wait\.cjs' --once/);
  }
  const r = project({ guard: { mode: 'block' } });
  assert.ok(blocked(guard(dir, r, stopInput(r))), 'guard.mode "block" did not block');
}, [
  ['default mode blocks', [['watch-guard.cjs', "  const mode = gc.mode || (hookRoute ? 'block' : 'notice');", "  const mode = gc.mode || 'block';"]]],
  ['default mode never blocks', [['watch-guard.cjs', "  const mode = gc.mode || (hookRoute ? 'block' : 'notice');", "  const mode = gc.mode || 'notice';"]]],
  ['notice every turn', [['watch-guard.cjs', '  if (changed || hourly) {', '  if (true) {']]],
  ['armed turn end not remembered', [['watch-guard.cjs', '  const changed = !notice || notice.armed === true || notice.cause !== cause;', '  const changed = !notice || notice.cause !== cause;']]],
  ['no hourly repeat', [['watch-guard.cjs', '  const hourly = !notice || now - notice.at >= NOTICE_EVERY_MS || notice.at > now;', '  const hourly = !notice;']]],
]);

pinned('guard.mode "notice": a change of cause (no route → hook route → no route) is noticed again within the hour', (dir) => {
  const p = project({ guard: { mode: 'notice' } });
  fs.mkdirSync(path.join(p.root, '.claude'));
  fs.writeFileSync(path.join(p.root, '.claude', 'settings.local.json'), JSON.stringify({ env: { INBOX_WAIT: '1' } }));
  assert.ok(noticeText(guard(dir, p, stopInput(p))), 'first unarmed turn end (no env opt-in) was not noticed');
  assert.equal(guard(dir, p, stopInput(p)).raw, '', 'repeated with nothing changed');
  const g = guard(dir, p, stopInput(p), { INBOX_WAIT: '1' });
  assert.ok(!blocked(g), 'guard.mode "notice" blocked:\n' + g.raw);
  assert.ok(g.out && typeof g.out.systemMessage === 'string' && /no live generation/.test(g.out.systemMessage), 'the cause changed to the hook route but the guard stayed silent:\n' + g.raw);
  assert.ok(noticeText(guard(dir, p, stopInput(p))), 'the cause changed back but the guard stayed silent');
}, [
  ['cause change ignored', [['watch-guard.cjs', '  const changed = !notice || notice.armed === true || notice.cause !== cause;', '  const changed = !notice || notice.armed === true;']]],
]);

pinned('no session id: the hook stands down, so the guard neither waits for a generation nor says «opted in» nor offers the hook route', (dir) => {
  const p = project({ guard: undefined });
  fs.mkdirSync(path.join(p.root, '.claude'));
  fs.writeFileSync(path.join(p.root, '.claude', 'settings.local.json'), JSON.stringify({ env: { INBOX_WAIT: '1' } }));
  const input = stopInput(p);
  delete input.session_id;
  const t = Date.now();
  const g = guard(dir, p, input, { INBOX_WAIT: '1', INBOX_WATCH_GUARD_WAIT_MS: '2500' });
  assert.ok(Date.now() - t < 2000, 'the guard waited for a generation the hook never starts without a session id');
  assert.ok(!blocked(g), 'blocked as if the hook route were on:\n' + g.raw);
  const text = noticeText(g);
  assert.ok(text, 'not noticed:\n' + g.raw);
  assert.ok(!/opted in/.test(text) && !/Or opt in/.test(text), 'called the hook route on, or offered it, without a session id:\n' + text);
  assert.ok(!/--session/.test(text), 'the arm command names a session that does not exist');
}, [
  ['core gate ignores the session id', [['inbox-watch-core.cjs', " && typeof sessionId === 'string' && sessionId !== ''", '']]],
  ['hint offered without a session id', [['watch-guard.cjs', '  const hint = !hookRoute && sessionId ?', '  const hint = !hookRoute ?']]],
]);

// The hook (inbox-wait.cjs, hook mode) starts a generation ⇔ the guard treats the hook route as on. Both call
// inbox-watch-core.cjs hookRouteOn; this pins that they still agree, case by case, with the real processes.
function walkRecords(root) {
  const out = [];
  let ds = [];
  try { ds = fs.readdirSync(root); } catch { return out; }
  for (const d of ds) { try { for (const f of fs.readdirSync(path.join(root, d))) if (/^hook-.+\.json$/.test(f)) out.push(path.join(d, f)); } catch {} }
  return out;
}
const ROUTE_CASES = [
  ['opted in (settings.local), attended, session', 'local', { INBOX_WAIT: '1' }, {}, true],
  ['no session id', 'local', { INBOX_WAIT: '1' }, { session_id: undefined }, false],
  ['committed settings only', 'committed', { INBOX_WAIT: '1' }, {}, false],
  ['env opt-in absent', 'local', {}, {}, false],
  ['CLAUDE_CODE_SESSION_ATTENDED=0', 'local', { INBOX_WAIT: '1', CLAUDE_CODE_SESSION_ATTENDED: '0' }, {}, false],
  ['no ATTENDED, entrypoint sdk-cli', 'local', { INBOX_WAIT: '1', CLAUDE_CODE_SESSION_ATTENDED: undefined, CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' }, {}, false],
  ['no ATTENDED, an unknown entrypoint', 'local', { INBOX_WAIT: '1', CLAUDE_CODE_SESSION_ATTENDED: undefined, CLAUDE_CODE_ENTRYPOINT: 'some-new-host' }, {}, true],
  ['no ATTENDED, no entrypoint', 'local', { INBOX_WAIT: '1', CLAUDE_CODE_SESSION_ATTENDED: undefined }, {}, true],
];
pinned('one gate: the hook starts a generation exactly when the guard treats the hook route as on (opt-in · session id · attended · not committed-only)', (dir) => {
  const rows = [];
  for (const [label, where, env, inputExtra, expected] of ROUTE_CASES) {
    const p = project({ guard: undefined });
    fs.mkdirSync(path.join(p.root, '.claude'));
    fs.writeFileSync(path.join(p.root, '.claude', where === 'local' ? 'settings.local.json' : 'settings.json'), JSON.stringify({ env: { INBOX_WAIT: '1' } }));
    const input = stopInput(p, inputExtra);
    const e = Object.assign({}, p.env, env, { INBOX_WAIT_LEASE_SEC: '0.3' });
    for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
    const h = spawnSync(process.execPath, [path.join(dir, 'inbox-wait.cjs')], { cwd: p.root, env: e, input: JSON.stringify(input), encoding: 'utf8', timeout: 10000 });
    if (h.error) throw h.error;
    const hookOn = walkRecords(p.stateRoot).length > 0;
    const gr = spawnSync(process.execPath, [path.join(dir, 'watch-guard.cjs')], { cwd: p.root, env: e, input: JSON.stringify(input), encoding: 'utf8', timeout: 10000 });
    const o = gr.stdout && gr.stdout.trim() ? JSON.parse(gr.stdout) : {};
    const guardOn = /opted in \(INBOX_WAIT\)/.test(String(o.reason || '') + String(o.systemMessage || ''));
    rows.push(label + ': hook ' + hookOn + ' · guard ' + guardOn + ' · expected ' + expected);
    assert.equal(hookOn, guardOn, 'the hook and the guard disagree on the hook route — ' + label + '\n' + rows.join('\n'));
    assert.equal(hookOn, expected, 'the hook route is wrong — ' + label + '\n' + rows.join('\n'));
  }
}, [
  ['core gate: unattended not checked', [['inbox-watch-core.cjs', ' && !unattended(env) && !committedOptInOnly(projectDir, env);', ' && !committedOptInOnly(projectDir, env);']]],
  ['core gate ignores the env opt-in', [['inbox-watch-core.cjs', 'const hookRouteOn = (env, projectDir, sessionId) => optedIn(env.INBOX_WAIT) && ', 'const hookRouteOn = (env, projectDir, sessionId) => true && ']]],
  ['hook keeps its own gate', [['inbox-wait.cjs', '  if (!core.hookRouteOn(env, cfgR.root, sessionId)) {', '  if (core.unattended(env) || core.committedOptInOnly(cfgR.root, env)) {']]],
  ['core: an unknown entrypoint is unattended', [['inbox-watch-core.cjs', '  return NON_INTERACTIVE_ENTRYPOINTS.has(env.CLAUDE_CODE_ENTRYPOINT);', "  return typeof env.CLAUDE_CODE_ENTRYPOINT === 'string' && env.CLAUDE_CODE_ENTRYPOINT !== '' && !['cli', 'claude-vscode', 'claude-desktop'].includes(env.CLAUDE_CODE_ENTRYPOINT);"]]],
]);

pinned('no CLAUDE_CODE_SESSION_ATTENDED: only a known non-interactive entrypoint is unattended — an unknown one is surfaced, not silenced', (dir) => {
  const p = project({});
  const e = Object.assign({}, p.env, { CLAUDE_CODE_ENTRYPOINT: 'some-new-host' });
  delete e.CLAUDE_CODE_SESSION_ATTENDED;
  const r = spawnSync(process.execPath, [path.join(dir, 'watch-guard.cjs')], { cwd: p.root, env: e, input: JSON.stringify(stopInput(p)), encoding: 'utf8', timeout: 20000 });
  assert.equal(r.status, 0);
  assert.ok(r.stdout.trim() && JSON.parse(r.stdout).decision === 'block', 'an unknown entrypoint was read as unattended (silent):\n' + r.stdout);
}, [
  ['core: an unknown entrypoint is unattended', [['inbox-watch-core.cjs', '  return NON_INTERACTIVE_ENTRYPOINTS.has(env.CLAUDE_CODE_ENTRYPOINT);', "  return typeof env.CLAUDE_CODE_ENTRYPOINT === 'string' && env.CLAUDE_CODE_ENTRYPOINT !== '' && !['cli', 'claude-vscode', 'claude-desktop'].includes(env.CLAUDE_CODE_ENTRYPOINT);"]]],
]);

pinned('a record\'s pulse period is capped: a damaged pulseMs cannot keep a record «alive» (future pulse) or undead (old pulse)', (dir) => {
  const p = project({});
  const sd = p.stateDir();
  fs.mkdirSync(sd, { recursive: true });
  const now = Date.now();
  fs.writeFileSync(path.join(sd, 'hook-huge.json'), JSON.stringify({ v: 1, gen: 'huge', pid: 1, startedAt: now, pulseAt: now + 9e12, pulseMs: 1e13, exit: null }));
  const g = guard(dir, p, stopInput(p));
  assert.ok(blocked(g), 'a future pulse with a huge pulseMs was read as a live generation:\n' + g.raw);
  fs.unlinkSync(path.join(sd, 'hook-huge.json'));
  fs.writeFileSync(path.join(sd, 'hook-old.json'), JSON.stringify({ v: 1, gen: 'old', pid: 1, startedAt: now - 7200e3, pulseAt: now - 3600e3, pulseMs: 1e13, exit: null }));
  const g2 = guard(dir, p, stopInput(p));
  assert.ok(blocked(g2), 'an hour-old pulse with a huge pulseMs was read as alive:\n' + g2.raw);
  assert.match(g2.out.systemMessage || '', /stopped without recording why/, 'the hour-old generation was not reported as dead');
}, [
  ['record pulseMs uncapped', [['watch-guard.cjs', ' ? Math.min(r.pulseMs, MAX_PULSE_MS) : DEFAULT_PULSE_MS);', ' ? r.pulseMs : DEFAULT_PULSE_MS);']]],
]);

{
  const present = FILES.every((f) => fs.existsSync(path.join(PLUGIN_HOOKS, f)));
  test('plugin copy: the guard blocks a joined, unarmed session with the plugin\'s own files', { skip: present ? false : 'plugin copies not present' }, () => caseNotArmed(PLUGIN_HOOKS));
}
