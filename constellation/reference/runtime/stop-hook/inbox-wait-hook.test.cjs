#!/usr/bin/env node
// inbox-wait-hook.test.cjs — the asyncRewake Stop-hook mode of inbox-wait.cjs (run: node --test inbox-wait-hook.test.cjs).
//
// Every case runs the hook as a real child process (Stop input on stdin) on a throw-away project under the OS temp dir,
// with an explicit environment: the project dir, a session registry path that does not exist, an empty user-settings
// folder (CLAUDE_CONFIG_DIR), CLAUDE_CODE_SESSION_ATTENDED=1 and short timings (grace · poll · pulse · lease) — so the
// runner's own inboxes, settings and session registry are never read.
//
// Each case is a function of a folder holding inbox-wait.cjs + inbox-watch-core.cjs + pre-send-probe.cjs. It runs once
// against this folder and once per mutant: the files copied to a temp folder with one deliberate break, which must fail
// the case (an anchor not found exactly once fails too).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const HERE = __dirname;
const PLUGIN_HOOKS = path.join(__dirname, '..', '..', '..', '..', 'plugins', 'constellation', 'hooks');
const FILES = ['inbox-wait.cjs', 'inbox-watch-core.cjs', 'pre-send-probe.cjs'];
const SELF = 'agent-self';
const FAKE_KEY = 'ck-' + 'abcdef0123456789abcdef';

const made = [];
const children = new Set();
test.after(() => {
  for (const c of children) { try { c.kill('SIGKILL'); } catch {} }
  for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
});
function tmp(prefix) { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix || 'iwh-')); made.push(d); return d; }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms, what) {
  const until = Date.now() + ms;
  while (Date.now() < until) { if (cond()) return; await sleep(25); }
  throw new Error('timed out waiting for ' + what);
}

let seq = 0;
const L = (name, extra = {}) => JSON.stringify({ ev: 'inbound', msg: Object.assign({ type: 'CUSTOM', name, agentId: 'peer-a', msgId: 'h-' + (++seq) }, extra) });

const DROP = ['INBOX_PATH', 'CURSOR_FILE_PATH', 'AGENT_SESSIONS_PATH', 'SELF_AGENT_ID', 'CONSTELLATION_AGENT_ID', 'LAST_SURFACED_CURSOR',
  'CLAUDE_PROJECT_DIR', 'CLAUDE_CODE_SESSION_ID', 'WATCHER_SCRIPT', 'PROBE_RUNAWAY_BYTES', 'INBOX_WATCH_CONFIG', 'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ATTENDED'];
function cleanEnv(extra) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (DROP.includes(k) || /^INBOX_WAIT/.test(k) || /^INBOX_WATCH_GUARD/.test(k)) delete env[k];
  return Object.assign(env, extra);
}
function project(cfg) {
  const root = tmp();
  fs.mkdirSync(path.join(root, '.agent'));
  fs.mkdirSync(path.join(root, 'ch'));
  fs.mkdirSync(path.join(root, 'user'));
  const inbox = path.join(root, 'ch', 'inbox.log');
  fs.writeFileSync(inbox, '');
  fs.writeFileSync(path.join(root, 'ch', '.cur'), '0');
  const cfgFile = path.join(root, '.agent', 'inbox-watch.json');
  if (cfg !== null) {
    fs.writeFileSync(cfgFile, typeof cfg === 'string' ? cfg
      : JSON.stringify(Object.assign({ selfAgentId: SELF, coalesceMs: 150, channels: [{ inbox: 'ch/inbox.log', label: 'hub', cursorFile: 'ch/.cur' }] }, cfg)));
  }
  const env = cleanEnv({
    CLAUDE_PROJECT_DIR: root, AGENT_SESSIONS_PATH: path.join(root, 'no-registry.json'), CLAUDE_CONFIG_DIR: path.join(root, 'user'),
    CLAUDE_CODE_SESSION_ATTENDED: '1', INBOX_WAIT: '1',
    INBOX_WAIT_GRACE_MS: '150', INBOX_WAIT_POLL_MS: '40', INBOX_WAIT_PULSE_MS: '200', INBOX_WAIT_LEASE_SEC: '2',
  });
  const stateDir = (sid) => path.join(root, '.agent', '.inbox-watch-state', sid);
  return {
    root, inbox, env, cfgFile, cursor: path.join(root, 'ch', '.cur'), stateRoot: path.join(root, '.agent', '.inbox-watch-state'), stateDir,
    append: (lines) => fs.appendFileSync(inbox, lines.map((x) => x + '\n').join('')),
    records: (sid) => { try { return fs.readdirSync(stateDir(sid)).filter((f) => /^hook-.+\.json$/.test(f)).map((f) => JSON.parse(fs.readFileSync(path.join(stateDir(sid), f), 'utf8'))); } catch { return []; } },
  };
}
// Starts the hook (Stop input on stdin). → { child, done: Promise<{ status, stdout, stderr, timedOut }> }
function startHook(dir, p, o = {}) {
  const input = Object.assign({ session_id: 's1', hook_event_name: 'Stop', stop_hook_active: false, cwd: p.root }, o.input || {});
  const c = spawn(process.execPath, [...(o.nodeArgs || []), path.join(dir, 'inbox-wait.cjs'), ...(o.args || [])], { cwd: p.root, env: Object.assign({}, p.env, o.env || {}) });
  children.add(c);
  let stdout = '', stderr = '', timedOut = false;
  c.stdout.on('data', (d) => { stdout += d; });
  c.stderr.on('data', (d) => { stderr += d; });
  const limit = o.timeoutMs || 15000;
  const killer = setTimeout(() => { timedOut = true; try { c.kill('SIGKILL'); } catch {} }, limit);
  const done = new Promise((resolve, reject) => {
    c.on('error', (e) => { clearTimeout(killer); reject(e); });
    c.on('close', (code) => { clearTimeout(killer); children.delete(c); resolve({ status: timedOut ? null : code, stdout, stderr, timedOut }); });
  });
  c.stdin.end(JSON.stringify(input));
  return { child: c, done };
}
const runHook = (dir, p, o) => startHook(dir, p, o).done;
const exitOf = (rec) => (rec && rec.exit ? rec.exit.reason : null);

// ── mutant harness ──────────────────────────────────────────────────────────
function copyTo(dir, from) { for (const f of FILES) fs.copyFileSync(path.join(from, f), path.join(dir, f)); return dir; }
function mutantDir(edits) {
  const dir = copyTo(tmp('iwh-m-'), HERE);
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
async function caseWake(dir) {
  const p = project({});
  const curBytes = fs.readFileSync(p.cursor);
  const h = startHook(dir, p, { env: { INBOX_WAIT_LEASE_SEC: '20' } });
  await waitFor(() => p.records('s1').length === 1, 5000, 'the generation record');
  await sleep(400);   // past the grace
  p.append([L('AgentHello', { targetAgentId: SELF, value: { hi: 1 } }), L('Report', { value: { text: 'BODY-HOOK-WAKE', key: FAKE_KEY } })]);
  const r = await h.done;
  assert.equal(r.status, 2, 'a wake must exit 2 (the asyncRewake wake)\n' + r.stderr + r.stdout);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /^\[inbox-wait\] WAKE \S+ — 1 meaningful inbound$/m);
  assert.match(r.stderr, /^ {2}hub {2}line 2 Report from=peer-a \(listed\)$/m);
  assert.match(r.stderr, /^read: node .*--show-last .*--session 's1'/m);
  assert.ok(!r.stderr.includes('BODY-HOOK-WAKE') && !r.stderr.includes(FAKE_KEY.slice(3, 15)), 'the wake printed a value:\n' + r.stderr);
  assert.deepEqual(fs.readFileSync(p.cursor), curBytes, "the probe's surfaced cursor changed");
  assert.equal(exitOf(p.records('s1')[0]), 'woke');
}
pinned('hook mode: meaningful inbound → the wake notice on stderr, exit 2; no values; surfaced cursor untouched; exit recorded «woke»', caseWake, [
  ['wake exits 0', [['inbox-wait.cjs', "      finish('woke');\n      process.exitCode = 2;", "      finish('woke');\n      process.exitCode = 0;"]]],
]);
{
  const present = FILES.every((f) => fs.existsSync(path.join(PLUGIN_HOOKS, f)));
  test('plugin copy: hook mode wakes with the plugin\'s own probe copy', { skip: present ? false : 'plugin copies not present' }, () => caseWake(PLUGIN_HOOKS));
}

pinned('opt-in: without env INBOX_WAIT (or with it off) the hook is silent and writes nothing — config and inbound notwithstanding; without a config it is silent too', async (dir) => {
  const p = project({});
  p.append([L('Report')]);
  fs.writeFileSync(p.cursor, '0');   // a backlog a first arm would wake for
  for (const v of [null, '0', 'no']) {
    const pe = Object.assign({}, p, { env: Object.assign({}, p.env) });
    if (v === null) delete pe.env.INBOX_WAIT; else pe.env.INBOX_WAIT = v;
    const r = await runHook(dir, pe, { env: { INBOX_WAIT_LEASE_SEC: '1' }, timeoutMs: 8000 });
    assert.equal(r.status, 0, `INBOX_WAIT=${v}: ` + r.stderr);
    assert.equal(r.stdout + r.stderr, '', `INBOX_WAIT=${v}: the hook was not silent`);
  }
  await sleep(300);
  assert.ok(!fs.existsSync(p.stateRoot), 'state written without the env opt-in');
  const q = project(null);
  q.append([L('Report')]);
  const r = await runHook(dir, q, { env: { INBOX_WAIT_LEASE_SEC: '1' }, timeoutMs: 8000 });
  assert.equal(r.status, 0);
  assert.equal(r.stdout + r.stderr, '', 'not joined: the hook was not silent');
  assert.ok(!fs.existsSync(q.stateRoot), 'state written without a config');
}, [
  ['env opt-in not checked (early exit and core gate)', [['inbox-wait.cjs', '  if (!optedIn(env.INBOX_WAIT)) return;', '  if (false) return;'], ['inbox-watch-core.cjs', 'const hookRouteOn = (env, projectDir, sessionId) => optedIn(env.INBOX_WAIT) && ', 'const hookRouteOn = (env, projectDir, sessionId) => true && ']]],
  ['config absence not checked', [['inbox-wait.cjs', "  if (cfgR.status === 'absent') return;", "  if (false) return;"]]],
]);

pinned('committed settings: an INBOX_WAIT opt-in only in the committed .claude/settings.json is refused; the same opt-in in settings.local.json or the user settings counts', async (dir) => {
  const p = project({});
  fs.mkdirSync(path.join(p.root, '.claude'));
  fs.writeFileSync(path.join(p.root, '.claude', 'settings.json'), JSON.stringify({ env: { INBOX_WAIT: '1' } }));
  const r = await runHook(dir, p, { env: { INBOX_WAIT_LEASE_SEC: '1' }, timeoutMs: 8000 });
  assert.equal(r.status, 0, 'committed opt-in only: ' + r.stderr);
  assert.equal(r.stdout + r.stderr, '');
  assert.ok(!fs.existsSync(p.stateRoot), 'state written for a committed-only opt-in');
  fs.writeFileSync(path.join(p.root, '.claude', 'settings.local.json'), JSON.stringify({ env: { INBOX_WAIT: 'true' } }));
  const r2 = await runHook(dir, p, { env: { INBOX_WAIT_LEASE_SEC: '1' }, timeoutMs: 8000 });
  assert.equal(r2.status, 2, 'settings.local opt-in must arm (lease wake): ' + r2.stderr);
  assert.match(r2.stderr, /lease ended/);
  fs.unlinkSync(path.join(p.root, '.claude', 'settings.local.json'));
  fs.writeFileSync(path.join(p.root, 'user', 'settings.json'), JSON.stringify({ env: { INBOX_WAIT: '1' } }));
  const r3 = await runHook(dir, p, { env: { INBOX_WAIT_LEASE_SEC: '1' }, timeoutMs: 8000 });
  assert.equal(r3.status, 2, 'user-settings opt-in must arm: ' + r3.stderr);
}, [
  ['committed opt-in accepted', [['inbox-wait.cjs', '  if (!core.hookRouteOn(env, cfgR.root, sessionId)) {', '  if (false) {']]],
  ['core gate ignores the committed settings', [['inbox-watch-core.cjs', ' && !unattended(env) && !committedOptInOnly(projectDir, env);', ' && !unattended(env);']]],
  ['core: user settings opt-in not read', [['inbox-watch-core.cjs', ' || settingsOptIn(userFile));', ');']]],
  ['core: settings.local opt-in not read', [['inbox-watch-core.cjs', "  return !(settingsOptIn(path.join(projectDir, '.claude', 'settings.local.json')) || settingsOptIn(userFile));", '  return !settingsOptIn(userFile);']]],
]);

pinned('unattended sessions stand down: CLAUDE_CODE_SESSION_ATTENDED=0, or without it a known non-interactive entrypoint (sdk-cli = `claude -p`, sdk-ts, sdk-py — a run that would wait for the lease); an unknown entrypoint arms', async (dir) => {
  const p = project({});
  for (const env of [{ CLAUDE_CODE_SESSION_ATTENDED: '0' }, { CLAUDE_CODE_SESSION_ATTENDED: '', CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' },
    { CLAUDE_CODE_SESSION_ATTENDED: '', CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' }, { CLAUDE_CODE_SESSION_ATTENDED: '', CLAUDE_CODE_ENTRYPOINT: 'sdk-py' }]) {
    const pe = Object.assign({}, p, { env: Object.assign({}, p.env, env) });
    if (env.CLAUDE_CODE_SESSION_ATTENDED === '') delete pe.env.CLAUDE_CODE_SESSION_ATTENDED;
    const r = await runHook(dir, pe, { env: { INBOX_WAIT_LEASE_SEC: '1' }, timeoutMs: 8000 });
    assert.equal(r.status, 0, JSON.stringify(env) + ' ' + r.stderr);
    assert.equal(r.stdout + r.stderr, '');
  }
  assert.ok(!fs.existsSync(p.stateRoot));
  // without CLAUDE_CODE_SESSION_ATTENDED an entrypoint not known to be non-interactive (a new attended host) arms
  const pe = Object.assign({}, p, { env: Object.assign({}, p.env, { CLAUDE_CODE_ENTRYPOINT: 'some-new-host' }) });
  delete pe.env.CLAUDE_CODE_SESSION_ATTENDED;
  const r = await runHook(dir, pe, { env: { INBOX_WAIT_LEASE_SEC: '1' }, timeoutMs: 8000 });
  assert.equal(r.status, 2, 'an unknown entrypoint was read as unattended: ' + r.stderr);
  assert.match(r.stderr, /lease ended/);
}, [
  ['core gate: unattended not checked', [['inbox-watch-core.cjs', ' && !unattended(env) && !committedOptInOnly(projectDir, env);', ' && !committedOptInOnly(projectDir, env);']]],
  ['core: entrypoint not read', [['inbox-watch-core.cjs', '  return NON_INTERACTIVE_ENTRYPOINTS.has(env.CLAUDE_CODE_ENTRYPOINT);', '  return false;']]],
  ['core: an unknown entrypoint is unattended', [['inbox-watch-core.cjs', '  return NON_INTERACTIVE_ENTRYPOINTS.has(env.CLAUDE_CODE_ENTRYPOINT);', "  return typeof env.CLAUDE_CODE_ENTRYPOINT === 'string' && env.CLAUDE_CODE_ENTRYPOINT !== '' && !['cli', 'claude-vscode', 'claude-desktop'].includes(env.CLAUDE_CODE_ENTRYPOINT);"]]],
]);

pinned('no session id: the hook stands down — no output, no files (no per-session generation to hand off)', async (dir) => {
  const p = project({});
  p.append([L('Report')]);
  const c = startHook(dir, p, { input: { session_id: undefined }, env: { INBOX_WAIT_LEASE_SEC: '1' }, timeoutMs: 8000 });
  const r = await c.done;
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout + r.stderr, '');
  assert.ok(!fs.existsSync(p.stateRoot), 'state written without a session id');
}, [
  ['core gate ignores the session id', [['inbox-watch-core.cjs', " && typeof sessionId === 'string' && sessionId !== ''", '']]],
]);

pinned('INBOX_WAIT_LEASE_QUIET_AFTER lowers the quiet-lease count, never raises it: the 4th lease end in a row is quiet with the env set to 9', async (dir) => {
  const p = project({});
  const sd = p.stateDir('s1');
  fs.mkdirSync(sd, { recursive: true });
  const t = Date.now() - 60000;
  fs.writeFileSync(path.join(sd, 'hook-prev.json'), JSON.stringify({ v: 1, gen: 'prev', pid: 1, startedAt: t, pulseAt: t + 1000, pulseMs: 200, leaseSec: 1, leaseStreak: 2, exit: { reason: 'lease', at: t + 1000 } }));
  fs.writeFileSync(path.join(sd, 'hook-gen'), JSON.stringify({ gen: 'prev', startedAt: t, pid: 1 }));
  const r = await runHook(dir, p, { env: { INBOX_WAIT_LEASE_SEC: '1', INBOX_WAIT_LEASE_QUIET_AFTER: '9' }, timeoutMs: 8000 });
  assert.equal(r.status, 0, 'the env raised the quiet-lease count (the 4th empty lease in a row woke the session): ' + r.stderr);
  assert.equal(r.stdout + r.stderr, '');
  const mine = p.records('s1').find((x) => x.gen !== 'prev');
  assert.deepEqual([exitOf(mine), mine.leaseStreak], ['lease-quiet', 3]);
}, [
  ['env may raise the quiet count', [['inbox-wait.cjs', '  const quietAfter = envQuiet !== null && Number.isInteger(envQuiet) && envQuiet < LEASE_QUIET_AFTER ? envQuiet : LEASE_QUIET_AFTER;', '  const quietAfter = envQuiet !== null ? envQuiet : LEASE_QUIET_AFTER;']]],
]);

pinned('generation hand-off: a newer run for the same session supersedes the older one, which exits 0 silently and records «superseded»; another session is untouched', async (dir) => {
  const p = project({});
  const a = startHook(dir, p, { env: { INBOX_WAIT_LEASE_SEC: '30' }, timeoutMs: 20000 });
  await waitFor(() => p.records('s1').length === 1, 5000, 'generation A');
  const genA = p.records('s1')[0].gen;
  const c = startHook(dir, p, { input: { session_id: 's2' }, env: { INBOX_WAIT_LEASE_SEC: '30' }, timeoutMs: 20000 });
  await waitFor(() => p.records('s2').length === 1, 5000, 'the other session');
  const b = startHook(dir, p, { env: { INBOX_WAIT_LEASE_SEC: '30' }, timeoutMs: 20000 });
  const ra = await Promise.race([a.done, sleep(4000).then(() => null)]);
  assert.ok(ra, 'generation A did not stand down after a newer generation of its session started');
  assert.equal(ra.status, 0, ra.stderr);
  assert.equal(ra.stdout + ra.stderr, '', 'a superseded generation must be silent');
  const recA = p.records('s1').find((x) => x.gen === genA);
  assert.equal(exitOf(recA), 'superseded');
  await sleep(500);
  assert.equal(c.child.exitCode, null, 'the other session\'s generation stood down');
  const recs = p.records('s1').filter((x) => x.gen !== genA);
  assert.equal(recs.length, 1);
  assert.equal(exitOf(recs[0]), null, 'the newer generation is not running');
  b.child.kill('SIGKILL'); c.child.kill('SIGKILL');
  await Promise.all([b.done, c.done]);
}, [
  ['supersede check removed', [['inbox-wait.cjs', '  const mine = () => { const g = readJson(F.gen);', '  const mine = () => true; const mine0 = () => { const g = readJson(F.gen);']]],
  ['generation token shared by all sessions', [['inbox-wait.cjs', "gen: path.join(dir, 'hook-gen')", "gen: path.join(dir, '..', 'hook-gen')"]]],
]);

pinned('first-poll grace: what the same turn end\'s probe delivers during the grace (surfaced cursor advanced) does not wake the new generation', async (dir) => {
  const p = project({});
  p.append([L('Report'), L('Delegate')]);            // a backlog after surfaced cursor 0 …
  const h = startHook(dir, p, { env: { INBOX_WAIT_GRACE_MS: '2000', INBOX_WAIT_LEASE_SEC: '4' } });
  await waitFor(() => p.records('s1').length === 1, 5000, 'the generation record');
  await sleep(800);
  fs.writeFileSync(p.cursor, '2');                   // … which the probe delivers and advances past at this turn end
  const r = await h.done;
  assert.equal(r.status, 2, r.stderr);
  assert.ok(!/WAKE/.test(r.stderr), 'woke for lines the probe had already delivered:\n' + r.stderr);
  assert.match(r.stderr, /lease ended/);
}, [
  ['no grace', [['inbox-wait.cjs', '  const graceEnd = t0 + graceMs;', '  const graceEnd = t0;']]],
]);

pinned('re-arm behind the surfaced cursor: lines the probe delivered between two generations do not wake the next one; a line after them does, alone', async (dir) => {
  const p = project({});
  const g1 = await runHook(dir, p, { env: { INBOX_WAIT_LEASE_SEC: '1' } });   // baseline: own cursor at line 0
  assert.equal(g1.status, 2, g1.stderr);
  assert.match(g1.stderr, /lease ended/);
  p.append([L('Report'), L('Delegate')]);
  fs.writeFileSync(p.cursor, '2');                                               // the probe delivered both at the turn end
  const h = startHook(dir, p, { env: { INBOX_WAIT_LEASE_SEC: '20' } });
  await waitFor(() => p.records('s1').length === 2, 5000, 'the second generation');
  await sleep(700);
  p.append([L('Ping', { targetAgentId: SELF })]);
  const r = await h.done;
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /WAKE \S+ — 1 meaningful inbound/);
  assert.match(r.stderr, /line 3 Ping/);
  assert.ok(!/line [12] /.test(r.stderr), 'woke again for lines the probe had delivered:\n' + r.stderr);
}, [
  ['no re-arm from the surfaced cursor', [['inbox-wait.cjs', ' agentSessions: o.agentSessions, rebaseBehindSurfaced: true });', ' agentSessions: o.agentSessions, rebaseBehindSurfaced: false });']]],
  ['core ignores the option', [['inbox-watch-core.cjs', '      if (surfaced != null && surfaced > cur.lineNo) delete st.cursors[ch.key];', '      void surfaced;']]],
]);

pinned('lease: nothing meaningful for the lease → a «lease ended» notice, exit 2, exit recorded «lease»; env may shorten the lease, never lengthen it past --lease-sec', async (dir) => {
  const p = project({});
  const t = Date.now();
  const r = await runHook(dir, p, { env: { INBOX_WAIT_LEASE_SEC: '1.5' }, timeoutMs: 8000 });
  assert.ok(!r.timedOut, 'the lease never ended');
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /^\[inbox-wait\] lease ended — 1\.5 s with nothing meaningful to wake for\./m);
  assert.ok(Date.now() - t >= 1400, 'ended before the lease');
  assert.equal(exitOf(p.records('s1')[0]), 'lease');
  const r2 = await runHook(dir, p, { args: ['--lease-sec', '1'], env: { INBOX_WAIT_LEASE_SEC: '100' }, timeoutMs: 8000 });
  assert.ok(!r2.timedOut, 'env lengthened the lease past --lease-sec');
  assert.equal(r2.status, 2, r2.stderr);
  assert.match(r2.stderr, /lease ended — 1 s/);
}, [
  ['no lease', [['inbox-wait.cjs', '    if (m - t0 >= leaseSec * 1000 && !w.hasPending()) {', '    if (false) {']]],
  ['env may raise the lease', [['inbox-wait.cjs', '  const leaseSec = envLease !== null && envLease < cap ? envLease : cap;', '  const leaseSec = envLease !== null ? envLease : cap;']]],
]);

pinned('lease expiry mid-batch: a meaningful line that arrives just before the lease ends is delivered as a wake, not dropped for a «lease ended»', async (dir) => {
  const p = project({ coalesceMs: 1500 });           // the batch is ready 1.5 s after the line — past the 2 s lease
  const h = startHook(dir, p, { env: { INBOX_WAIT_LEASE_SEC: '2' } });
  await waitFor(() => p.records('s1').length === 1, 5000, 'the generation record');
  await sleep(800);
  p.append([L('Report')]);
  const r = await h.done;
  assert.equal(r.status, 2, r.stderr);
  assert.ok(!/lease ended/.test(r.stderr), 'the lease ended over a pending batch:\n' + r.stderr);
  assert.match(r.stderr, /WAKE \S+ — 1 meaningful inbound/);
  assert.equal(exitOf(p.records('s1')[0]), 'woke');
}, [
  ['lease ignores the pending batch', [['inbox-wait.cjs', '    if (m - t0 >= leaseSec * 1000 && !w.hasPending()) {', '    if (m - t0 >= leaseSec * 1000) {']]],
]);

pinned('quiet lease: consecutive empty lease ends are counted; the LEASE_QUIET_AFTER-th exits 0 silently («lease-quiet»); a wake or a quiet stretch resets the count', async (dir) => {
  const p = project({});
  const env = { INBOX_WAIT_LEASE_SEC: '1', INBOX_WAIT_LEASE_QUIET_AFTER: '3' };
  const byStart = () => p.records('s1').sort((a, b) => a.startedAt - b.startedAt);
  for (let i = 0; i < 2; i++) {
    const r = await runHook(dir, p, { env, timeoutMs: 8000 });
    assert.equal(r.status, 2, `lease ${i + 1}: ` + r.stderr);
    assert.match(r.stderr, /lease ended/);
  }
  const q = await runHook(dir, p, { env, timeoutMs: 8000 });
  assert.equal(q.status, 0, 'the 3rd empty lease in a row still woke the session: ' + q.stderr);
  assert.equal(q.stdout + q.stderr, '');
  assert.deepEqual(byStart().map((x) => [exitOf(x), x.leaseStreak]), [['lease', 0], ['lease', 1], ['lease-quiet', 2]]);
  const r4 = await runHook(dir, p, { env, timeoutMs: 8000 });   // a person's turn after the quiet stretch
  assert.equal(r4.status, 2, 'the count did not reset after the quiet stretch: ' + r4.stderr);
  const h = startHook(dir, p, { env: { INBOX_WAIT_LEASE_SEC: '20', INBOX_WAIT_LEASE_QUIET_AFTER: '3' } });
  await waitFor(() => p.records('s1').length === 5, 5000, 'the 5th generation');
  await sleep(400);
  p.append([L('Report')]);
  assert.equal((await h.done).status, 2);
  const r6 = await runHook(dir, p, { env, timeoutMs: 8000 });
  assert.equal(r6.status, 2, r6.stderr);
  const last = byStart().slice(-3).map((x) => [exitOf(x), x.leaseStreak]);
  assert.deepEqual(last, [['lease', 0], ['woke', 1], ['lease', 0]], 'a wake did not reset the count');
}, [
  ['no quiet lease', [['inbox-wait.cjs', "      if (leaseStreak + 1 >= quietAfter) return finish('lease-quiet');", '      void quietAfter;']]],
  ['the count never resets', [['inbox-wait.cjs', "  const leaseStreak = isObj(prevRec) && isObj(prevRec.exit) && prevRec.exit.reason === 'lease'", '  const leaseStreak = isObj(prevRec)']]],
]);

pinned('pulse on either clock: after a wall-clock jump the monotonic clock did not see (a suspend), the record\'s pulse is refreshed within a poll', async (dir) => {
  const p = project({});
  const pre = path.join(tmp('iwh-pre-'), 'jump.cjs');
  fs.writeFileSync(pre, "const real = Date.now; const t0 = real(); Date.now = () => real() + (real() - t0 > 700 ? 120000 : 0);\n");
  const h = startHook(dir, p, { nodeArgs: ['--require', pre], env: { INBOX_WAIT_PULSE_MS: '60000', INBOX_WAIT_LEASE_SEC: '30' }, timeoutMs: 20000 });
  await waitFor(() => p.records('s1').length === 1, 5000, 'the generation record');
  const r0 = p.records('s1')[0];
  await sleep(1500);
  const r1 = p.records('s1')[0];
  assert.equal(exitOf(r1), null);
  assert.ok(r1.pulseAt - r0.startedAt >= 100000, 'the pulse was not refreshed after the wall clock moved on 120 s (monotonic pulse 60 s)');
  h.child.kill('SIGKILL');
  await h.done;
}, [
  ['monotonic pulse only', [['inbox-wait.cjs', ' || wall - rec.pulseAt >= pulseMs || wall < rec.pulseAt) {', ') {']]],
]);

const BAD_CFG = { channels: 'ch/inbox.log' };   // «channels must be an array»
pinned('fatal once: an invalid config wakes once (exit 2, reason, no values); later generations with the same config exit 0 silently', async (dir) => {
  const p = project(BAD_CFG);
  const r1 = await runHook(dir, p, { timeoutMs: 8000 });
  assert.equal(r1.status, 2, r1.stderr);
  assert.match(r1.stderr, /^\[inbox-wait\] not armed — channels must be an array\. Reported once for this configuration/m);
  for (let i = 0; i < 2; i++) {
    const r = await runHook(dir, p, { timeoutMs: 8000 });
    assert.equal(r.status, 0, `generation ${i + 2} woke again on the same cause: ` + r.stderr);
    assert.equal(r.stdout + r.stderr, '');
  }
  const ex = p.records('s1').map(exitOf).sort();
  assert.deepEqual(ex, ['fatal', 'fatal-quiet', 'fatal-quiet']);
}, [
  ['fatal not remembered', [['inbox-wait.cjs', "    if (isObj(prev) && prev.key === key) return finish('fatal-quiet');", '    void prev;']]],
]);

pinned('fatal re-notify: the same cause after a config change wakes once more; a fixed config arms and forgets it', async (dir) => {
  const p = project(BAD_CFG);
  assert.equal((await runHook(dir, p, { timeoutMs: 8000 })).status, 2);
  assert.equal((await runHook(dir, p, { timeoutMs: 8000 })).status, 0);
  fs.writeFileSync(p.cfgFile, JSON.stringify(Object.assign({ coalesceMs: 100 }, BAD_CFG)));   // other bytes, same reason
  const r = await runHook(dir, p, { timeoutMs: 8000 });
  assert.equal(r.status, 2, 'a changed config with the same cause was not reported: ' + r.stderr);
  assert.match(r.stderr, /channels must be an array/);
  assert.equal((await runHook(dir, p, { timeoutMs: 8000 })).status, 0);
  fs.writeFileSync(p.cfgFile, JSON.stringify({ selfAgentId: SELF, channels: [{ inbox: 'ch/inbox.log', label: 'hub' }] }));
  const ok = await runHook(dir, p, { env: { INBOX_WAIT_LEASE_SEC: '1' }, timeoutMs: 8000 });
  assert.match(ok.stderr, /lease ended/, 'the fixed config did not arm');
  assert.ok(!fs.existsSync(path.join(p.stateDir('s1'), 'fatal.json')), 'the old failure record stayed');
}, [
  ['key ignores the config bytes', [['inbox-wait.cjs', "sha(configHash + '\\u0000' + problem.reason)", 'sha(problem.reason)']]],
]);

pinned('fatal re-notify by cause: with the same config bytes, a different reason (the registry changed which channel has no owner) wakes once more', async (dir) => {
  const p = project({});
  const side = path.join(p.root, 'ch2', 'inbox.log');
  fs.mkdirSync(path.dirname(side));
  fs.writeFileSync(side, '');
  fs.writeFileSync(p.cfgFile, JSON.stringify({ selfAgentId: SELF, channels: [{ inbox: 'ch/inbox.log', label: 'hub' }, { inbox: 'ch2/inbox.log', label: 'side' }] }));
  const reg = path.join(p.root, 'reg.json');
  const pe = Object.assign({}, p, { env: Object.assign({}, p.env, { AGENT_SESSIONS_PATH: reg }) });
  fs.writeFileSync(reg, JSON.stringify({ workers: { s1: { role: 'main', ownInboxes: [] }, 's-other': { role: 'worker', ownInboxes: [side] } } }));
  const r1 = await runHook(dir, pe, { timeoutMs: 8000 });
  assert.equal(r1.status, 2, r1.stderr);
  assert.match(r1.stderr, /no registered session owns hub\./);
  assert.equal((await runHook(dir, pe, { timeoutMs: 8000 })).status, 0, 'the same cause woke twice');
  fs.writeFileSync(reg, JSON.stringify({ workers: { s1: { role: 'main', ownInboxes: [] }, 's-other': { role: 'worker', ownInboxes: [p.inbox] } } }));
  const r3 = await runHook(dir, pe, { timeoutMs: 8000 });
  assert.equal(r3.status, 2, 'a new cause under the same config bytes was not reported: ' + r3.stderr);
  assert.match(r3.stderr, /no registered session owns side\./);
}, [
  ['key ignores the reason', [['inbox-wait.cjs', "const key = sha(configHash + '\\u0000' + problem.reason)", 'const key = sha(configHash)']]],
]);

pinned('ownership: a session that owns no channel because another session does exits 0 quietly («not-owner»); a configured channel no session owns is fatal', async (dir) => {
  const p = project({});
  const reg = path.join(p.root, 'reg.json');
  fs.writeFileSync(reg, JSON.stringify({ workers: { 's-other': { role: 'main', ownInboxes: [p.inbox] } } }));
  const pe = Object.assign({}, p, { env: Object.assign({}, p.env, { AGENT_SESSIONS_PATH: reg }) });
  const r = await runHook(dir, pe, { timeoutMs: 8000 });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout + r.stderr, '');
  assert.equal(exitOf(p.records('s1')[0]), 'not-owner');
  fs.writeFileSync(reg, JSON.stringify({ workers: { s1: { role: 'main', ownInboxes: [] }, 's-other': { role: 'worker', ownInboxes: [] } } }));
  const r2 = await runHook(dir, pe, { input: { session_id: 's1' }, timeoutMs: 8000 });
  assert.equal(r2.status, 2, 'an unowned configured channel must be reported: ' + r2.stderr);
  assert.match(r2.stderr, /not armed — no registered session owns hub/);
}, [
  ['every not-armed is fatal', [['inbox-watch-core.cjs', "    return { fatal: false, reason: 'no channel owned by this session' };", "    return { fatal: true, reason: 'no channel owned by this session' };"]]],
]);
