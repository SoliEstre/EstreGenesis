#!/usr/bin/env node
// inbox-wait.test.cjs — behaviour tests for the inbox-wait CLI (run: node --test inbox-wait.test.cjs).
//
// The CLI is run as a real child process on throw-away projects under the OS temp dir, with an explicit environment
// (project dir, session id, a registry path that does not exist) so the runner's real inboxes, cursors and session
// registry are never touched.
//
// Each case is a function of a folder holding inbox-wait.cjs + inbox-watch-core.cjs + pre-send-probe.cjs. It runs
// once against this folder and once per mutant: the three files copied to a temp folder with one deliberate break,
// which must fail the case (an anchor not found exactly once fails too). When the plugin's distribution copies exist
// (plugins/constellation/hooks/), the wake case also runs there — with the plugin's own probe copy.
//
// Exit codes under test: 0 WAKE · 3 HEARTBEAT · 4 ALSO · 5 NOT ARMED · 1 usage (0/3/4 = a background shell watcher's codes).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const HERE = __dirname;
const PLUGIN_HOOKS = path.join(__dirname, '..', '..', '..', '..', 'plugins', 'constellation', 'hooks');
const FILES = ['inbox-wait.cjs', 'inbox-watch-core.cjs', 'pre-send-probe.cjs'];
const SELF = 'agent-self';
const FAKE_KEY = 'ck-' + 'abcdef0123456789abcdef';

const made = [];
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });
function tmp(prefix) { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix || 'iw-cli-')); made.push(d); return d; }

let seq = 0;
const L = (name, extra = {}) => JSON.stringify({ ev: 'inbound', msg: Object.assign({ type: 'CUSTOM', name, agentId: 'peer-a', msgId: 'c-' + (++seq) }, extra) });

function cleanEnv(extra) {
  const env = { ...process.env };
  for (const k of ['INBOX_PATH', 'CURSOR_FILE_PATH', 'AGENT_SESSIONS_PATH', 'SELF_AGENT_ID', 'CONSTELLATION_AGENT_ID', 'LAST_SURFACED_CURSOR',
    'CLAUDE_PROJECT_DIR', 'CLAUDE_CODE_SESSION_ID', 'WATCHER_SCRIPT', 'PROBE_RUNAWAY_BYTES', 'INBOX_WATCH_CONFIG']) delete env[k];
  return Object.assign(env, extra);
}
function project(cfg, rootDir) {
  const root = rootDir || tmp();
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(path.join(root, '.agent'));
  fs.mkdirSync(path.join(root, 'ch'));
  const inbox = path.join(root, 'ch', 'inbox.log');
  fs.writeFileSync(inbox, '');
  if (cfg !== null) {
    fs.writeFileSync(path.join(root, '.agent', 'inbox-watch.json'),
      JSON.stringify(Object.assign({ selfAgentId: SELF, coalesceMs: 200, channels: [{ inbox: 'ch/inbox.log', label: 'hub', cursorFile: 'ch/.cur' }] }, cfg)));
  }
  fs.writeFileSync(path.join(root, 'ch', '.cur'), '0');
  const env = cleanEnv({ CLAUDE_PROJECT_DIR: root, CLAUDE_CODE_SESSION_ID: 'sess-cli', AGENT_SESSIONS_PATH: path.join(root, 'no-registry.json') });
  return { root, inbox, env, cursor: path.join(root, 'ch', '.cur'), stateRoot: path.join(root, '.agent', '.inbox-watch-state'),
    append: (lines) => fs.appendFileSync(inbox, lines.map((x) => x + '\n').join('')) };
}
function run(dir, args, p, o = {}) {
  const r = spawnSync(process.execPath, [...(o.nodeArgs || []), path.join(dir, 'inbox-wait.cjs'), ...args], { cwd: p.root, env: p.env, encoding: 'utf8', timeout: o.timeoutMs || 30000, input: '' });
  if (r.error && r.error.code === 'ETIMEDOUT') return { status: null, stdout: r.stdout || '', stderr: (r.stderr || '') + '\n(timed out)' };
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}
// Starts --once in the background; calls onArmed() once stderr says it is armed; resolves on exit.
function runOnce(dir, args, p, onArmed, o = {}) {
  return new Promise((resolve, reject) => {
    const c = spawn(process.execPath, [...(o.nodeArgs || []), path.join(dir, 'inbox-wait.cjs'), '--once', ...args], { cwd: p.root, env: p.env });
    let stdout = '', stderr = '', armed = false;
    const limit = o.timeoutMs || 30000;
    const killer = setTimeout(() => { c.kill(); reject(new Error(`inbox-wait --once did not exit in ${limit / 1000} s\n` + stderr)); }, limit);
    c.stdout.on('data', (d) => { stdout += d; });
    c.stderr.on('data', (d) => {
      stderr += d;
      if (!armed && /\] armed /.test(stderr)) { armed = true; if (onArmed) setTimeout(onArmed, 300); }
    });
    c.on('error', (e) => { clearTimeout(killer); reject(e); });
    c.on('close', (code) => { clearTimeout(killer); resolve({ status: code, stdout, stderr }); });
  });
}

// The printed `read:` line, split the way a POSIX shell would: single quotes are literal; a double-quoted token is
//   accepted only when nothing in it would expand ($, backtick, backslash) — that is the quoting defect under test.
function shellSplit(cmd) {
  const out = [];
  let cur = null;
  for (let i = 0; i < cmd.length;) {
    const c = cmd[i];
    if (c === ' ') { if (cur !== null) { out.push(cur); cur = null; } i++; continue; }
    if (cur === null) cur = '';
    if (c === "'") { const j = cmd.indexOf("'", i + 1); if (j < 0) throw new Error('unterminated quote: ' + cmd); cur += cmd.slice(i + 1, j); i = j + 1; continue; }
    if (c === '"') {
      const j = cmd.indexOf('"', i + 1);
      if (j < 0) throw new Error('unterminated quote: ' + cmd);
      const inner = cmd.slice(i + 1, j);
      if (/[$`\\]/.test(inner)) throw new Error('a shell would expand this double-quoted token: ' + inner);
      cur += inner; i = j + 1; continue;
    }
    if (c === '\\') { cur += cmd[i + 1]; i += 2; continue; }
    if (/[$`;&|<>()]/.test(c)) throw new Error('unquoted shell metacharacter ' + c + ' in: ' + cmd);
    cur += c; i++;
  }
  if (cur !== null) out.push(cur);
  return out;
}
function readLine(stdout) { const m = stdout.match(/^read: (.+)$/m); assert.ok(m, 'no read command:\n' + stdout); return m[1]; }
const argAfter = (tokens, flag) => { const i = tokens.indexOf(flag); return i < 0 ? undefined : tokens[i + 1]; };
// Runs the printed read command from a shell-less child (tokens) with a clean environment.
function runRead(line) {
  const tokens = shellSplit(line);
  assert.equal(tokens[0], 'node');
  const r = spawnSync(process.execPath, tokens.slice(1), { cwd: os.tmpdir(), env: cleanEnv(), encoding: 'utf8', timeout: 20000 });
  return { tokens, status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}
// A real POSIX shell, when one that can run node is on PATH (Git Bash on Windows); null otherwise.
let _bash;
function posixShell() {
  if (_bash !== undefined) return _bash;
  try { const r = spawnSync('bash', ['-c', 'node -e "process.exit(7)"'], { encoding: 'utf8', timeout: 20000, env: cleanEnv() }); _bash = r.status === 7 ? 'bash' : null; } catch { _bash = null; }
  return _bash;
}

// ── mutant harness ──────────────────────────────────────────────────────────
function copyTo(dir, from) { for (const f of FILES) fs.copyFileSync(path.join(from, f), path.join(dir, f)); return dir; }
function mutantDir(edits) {
  const dir = copyTo(tmp('iw-clim-'), HERE);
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
  const r = await runOnce(dir, ['--poll-ms', '100', '--max-sec', '25'], p, () => {
    p.append([L('AgentHello', { targetAgentId: SELF, value: { hi: 1 } }), L('Report', { value: { text: 'BODY-TEXT-QRS', key: FAKE_KEY } })]);
  });
  assert.equal(r.status, 0, 'expected WAKE exit 0\n' + r.stderr + r.stdout);
  assert.match(r.stdout, /^\[inbox-wait\] WAKE \S+ — 1 meaningful inbound$/m);
  assert.match(r.stdout, /^ {2}hub {2}line 2 Report from=peer-a \(listed\)$/m);
  assert.ok(!r.stdout.includes('BODY-TEXT-QRS') && !r.stdout.includes(FAKE_KEY.slice(3, 15)), 'the wake printed a value:\n' + r.stdout);
  // the read command, as printed, shows the body with the credential masked — from a clean environment
  const s = runRead(readLine(r.stdout));
  assert.equal(argAfter(s.tokens, '--session'), 'sess-cli');
  assert.equal(argAfter(s.tokens, '--project'), p.root.replace(/\\/g, '/'));
  assert.equal(s.status, 0, s.stderr);
  assert.ok(s.stdout.includes('BODY-TEXT-QRS'), 'show-last did not print the body:\n' + s.stdout);
  assert.ok(!s.stdout.includes(FAKE_KEY.slice(3)), 'show-last printed the credential unmasked');
  assert.deepEqual(fs.readFileSync(p.cursor), curBytes, "the probe's surfaced cursor changed");
  // re-arm: the same lines do not wake again
  const again = run(dir, ['--once', '--poll-ms', '50', '--max-sec', '1'], p);
  assert.equal(again.status, 3, 're-arm woke again on the same line:\n' + again.stdout);
}
pinned('--once wakes (exit 0) with line · name · sender · why, no values; the printed read command shows the masked bodies; re-arm stays quiet', caseWake, [
  ['wake exits non-zero', [['inbox-wait.cjs', 'const EXIT = { wake: 0,', 'const EXIT = { wake: 2,']]],
  ['commit skipped (re-arm re-wakes)', [['inbox-wait.cjs', "      process.stdout.write(r.wake.text + '\\n');\n      w.commit(r.wake);\n", "      process.stdout.write(r.wake.text + '\\n');\n"]]],
]);

for (const where of [{ label: 'plugin copy', dir: PLUGIN_HOOKS }]) {
  const present = FILES.every((f) => fs.existsSync(path.join(where.dir, f)));
  test(`${where.label}: --once wakes with the plugin's own probe copy`, { skip: present ? false : 'plugin copies not present' }, () => caseWake(where.dir));
}

pinned('--once heartbeat: nothing meaningful within --max-sec → HEARTBEAT line, exit 3', (dir) => {
  const p = project({});
  p.append([L('AgentHello', { targetAgentId: SELF, value: { hi: 1 } })]);
  const r = run(dir, ['--once', '--poll-ms', '50', '--max-sec', '1'], p);
  assert.equal(r.status, 3, r.stderr + r.stdout);
  assert.match(r.stdout, /^\[inbox-wait\] HEARTBEAT \S+ — nothing meaningful in 1s$/m);
  assert.ok(!/WAKE/.test(r.stdout));
}, [
  ['heartbeat exits 0', [['inbox-wait.cjs', '      process.exitCode = EXIT.heartbeat;', '      process.exitCode = EXIT.wake;']]],
]);

pinned('--once --also: the command exiting 0 ends the wait with an ALSO line, exit 4', (dir) => {
  const p = project({});
  const r = run(dir, ['--once', '--poll-ms', '50', '--max-sec', '20', '--also', 'exit 0'], p);
  assert.equal(r.status, 4, r.stderr + r.stdout);
  assert.match(r.stdout, /^\[inbox-wait\] ALSO \S+ — exit 0$/m);
  const r2 = run(dir, ['--once', '--poll-ms', '50', '--max-sec', '1', '--also', 'exit 1'], p);
  assert.equal(r2.status, 3, 'a failing --also command must not end the wait');
}, [
  ['ALSO exits 3', [['inbox-wait.cjs', '        process.exitCode = EXIT.also;', '        process.exitCode = EXIT.heartbeat;']]],
]);

pinned('not joined: no config → --once exits 5 with empty stdout; hook mode prints nothing at all; nothing is written', (dir) => {
  const p = project(null);
  p.append([L('Report')]);
  const r = run(dir, ['--once', '--poll-ms', '50', '--max-sec', '1'], p);
  assert.equal(r.status, 5, r.stderr + r.stdout);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /not armed — no config/);
  const h = run(dir, [], p);
  assert.equal(h.status, 0);
  assert.equal(h.stdout + h.stderr, '', 'hook mode is not silent');
  const reg = path.join(p.root, 'reg.json');
  const p2 = project({});
  fs.writeFileSync(reg, JSON.stringify({ workers: { 'sess-other': { role: 'main', ownInboxes: [p2.inbox] } } }));
  p2.env.AGENT_SESSIONS_PATH = reg;
  const r2 = run(dir, ['--once', '--poll-ms', '50', '--max-sec', '1'], p2);
  assert.equal(r2.status, 5, 'an unregistered session must not arm\n' + r2.stderr);
  assert.equal(r2.stdout, '');
  assert.match(r2.stderr, /session-not-registered/);
  assert.ok(!fs.existsSync(p.stateRoot) && !fs.existsSync(p2.stateRoot), 'state written while not armed');
}, [
  ['not armed exits 0', [['inbox-wait.cjs', 'err(`[inbox-wait] not armed — ${why}`);\n    process.exitCode = EXIT.notArmed;', 'err(`[inbox-wait] not armed — ${why}`);\n    process.exitCode = EXIT.wake;']]],
  ['hook mode talks', [['inbox-wait.cjs', '  if (!optedIn(env.INBOX_WAIT)) return;', "  if (!optedIn(env.INBOX_WAIT)) { err('[inbox-wait] hook mode'); return; }"]]],
]);

pinned('--status: resolved config, channels and cursors — no values, read-only (no state written)', (dir) => {
  const p = project({});
  p.append([L('Report', { value: { text: 'BODY-TEXT-STATUS', key: FAKE_KEY } })]);
  fs.writeFileSync(p.cursor, '1');                  // no backlog: an arm here would save its baseline at once
  const r = run(dir, ['--status'], p);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /status=armed/);
  assert.match(r.stdout, /watch hub .*inbox\.log size=\d+ cursor=none \(first arm\)/);
  assert.match(r.stdout, /coalesceMs=200 · wakeBudgetPerHour=12 · scanCapBytes=67108864 · maxSec=21600 · pollMs=3000/);
  assert.ok(!r.stdout.includes('BODY-TEXT-STATUS') && !r.stdout.includes(FAKE_KEY.slice(3, 15)));
  const j = run(dir, ['--status', '--json'], p);
  const d = JSON.parse(j.stdout);
  assert.equal(d.status, 'armed');
  assert.equal(d.channels[0].label, 'hub');
  assert.ok(!fs.existsSync(p.stateRoot), '--status wrote state');
}, [
  ['status arms (writes a baseline)', [['inbox-wait.cjs', '  const d = w.describe();', '  w.tick(Date.now());\n  const d = w.describe();']]],
]);

pinned('classifier: an older probe copy without the require guard is not loaded (exit 5); a missing probe is exit 5 too', (dir) => {
  const p = project({});
  p.append([L('Report')]);
  const old = copyTo(tmp('iw-old-'), dir);
  const probe = path.join(old, 'pre-send-probe.cjs');
  const src = fs.readFileSync(probe, 'utf8');
  assert.ok(src.includes('\nif (require.main === module) main();'), 'probe guard line not found');
  fs.writeFileSync(probe, src.replace('\nif (require.main === module) main();', '\nmain();'));
  const r = run(old, ['--once', '--poll-ms', '50', '--max-sec', '1'], p);
  assert.equal(r.status, 5, 'older probe: ' + r.stderr + r.stdout);
  assert.match(r.stderr, /classifier unavailable: the probe has no require guard/);
  assert.equal(fs.readFileSync(p.cursor, 'utf8'), '0', 'the older probe ran its main body');
  const none = copyTo(tmp('iw-none-'), dir);
  fs.unlinkSync(path.join(none, 'pre-send-probe.cjs'));
  const r2 = run(none, ['--once', '--poll-ms', '50', '--max-sec', '1'], p);
  assert.equal(r2.status, 5, 'missing probe: ' + r2.stderr + r2.stdout);
  assert.match(r2.stderr, /classifier unavailable/);
}, [
  ['guard check skipped', [['inbox-watch-core.cjs', "    if (!GUARD_RE.test(src) || !EXPORT_RE.test(src)) throw new Error('the probe has no require guard / export (older copy) — not loading it');\n", '']]],
  ['arms without a classifier', [['inbox-watch-core.cjs', "      if (!c.ok) { w.status = 'error'; w.errors.push('classifier unavailable: ' + c.error); return inert(); }",
    "      if (!c.ok) { ch.cls = { classify: () => null, redact: (s) => s }; continue; }"]]],
]);

pinned('usage errors exit 1', (dir) => {
  const p = project({});
  assert.equal(run(dir, ['--bogus'], p).status, 1);
  assert.equal(run(dir, ['--once', '--status'], p).status, 1);
  assert.equal(run(dir, ['--once', '--max-sec', 'x'], p).status, 1);
}, [
  ['unknown arguments accepted', [['inbox-wait.cjs', "      default: throw new Error('unknown argument: ' + a);", '      default: break;']]],
]);

// ── fix round: the read command works as printed · clocks ──────────────────
pinned('the read command carries the config that came from the environment (--config): it works from a shell without INBOX_WATCH_CONFIG', async (dir) => {
  const p = project(null);
  fs.writeFileSync(path.join(p.root, 'alt.json'), JSON.stringify({ selfAgentId: SELF, coalesceMs: 200, channels: [{ inbox: 'ch/inbox.log', label: 'hub' }] }));
  p.env.INBOX_WATCH_CONFIG = 'alt.json';
  const r = await runOnce(dir, ['--poll-ms', '100', '--max-sec', '25'], p, () => p.append([L('Report', { value: { text: 'BODY-ENV-CONFIG' } })]));
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const s = runRead(readLine(r.stdout));
  assert.equal(s.status, 0, 'the printed read command failed without the arming environment: ' + s.stderr);
  assert.ok(posixShell() === null || spawnSync(posixShell(), ['-c', readLine(r.stdout)], { cwd: os.tmpdir(), env: cleanEnv(), encoding: 'utf8', timeout: 20000 }).status === 0, 'a POSIX shell running the printed line failed');
  assert.ok(s.stdout.includes('BODY-ENV-CONFIG'), s.stdout);
  assert.equal(argAfter(s.tokens, '--config'), path.join(p.root, 'alt.json').replace(/\\/g, '/'));
}, [
  ['read command without --config', [['inbox-watch-core.cjs', "  if (w.configSource === 'env' || w.configSource === 'arg') parts.push('--config', shq(shellPath(w.configFile)));\n", '']]],
]);

pinned('the read command is POSIX-quoted and names the original session id — a project path with $, quotes and spaces; a session id outside [A-Za-z0-9._-]', async (dir) => {
  const root = path.join(tmp(), "sp ace $HOME 'q' `x`");
  const p = project({ channels: [] }, root);
  const reg = path.join(root, 'reg.json');
  const sid = 'sess:a/1';
  fs.writeFileSync(reg, JSON.stringify({ workers: { [sid]: { role: 'main', ownInboxes: [p.inbox] } } }));   // the inbox comes from the registry only
  Object.assign(p.env, { AGENT_SESSIONS_PATH: reg, CLAUDE_CODE_SESSION_ID: sid });
  const r = await runOnce(dir, ['--poll-ms', '100', '--max-sec', '25'], p, () => p.append([L('Report', { value: { text: 'BODY-QUOTED-PATH' } })]));
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const line = readLine(r.stdout);
  const s = runRead(line);
  assert.equal(s.status, 0, s.stderr);
  assert.ok(s.stdout.includes('BODY-QUOTED-PATH'), 'the body was not printed:\n' + s.stdout);
  assert.equal(argAfter(s.tokens, '--project'), root.replace(/\\/g, '/'));
  assert.equal(argAfter(s.tokens, '--session'), sid);
  const sh = posixShell();
  if (sh) {
    const b = spawnSync(sh, ['-c', line], { cwd: os.tmpdir(), env: cleanEnv(), encoding: 'utf8', timeout: 20000 });
    assert.equal(b.status, 0, 'a POSIX shell running the printed line failed: ' + b.stderr);
    assert.ok(b.stdout.includes('BODY-QUOTED-PATH'), b.stdout);
  }
}, [
  ['double-quoted read command', [['inbox-watch-core.cjs', "const shq = (s) => \"'\" + String(s).replace(/'/g, \"'\\\\''\") + \"'\";", "const shq = (s) => '\"' + String(s) + '\"';"]]],
  ['session key instead of the session id', [['inbox-watch-core.cjs', "shq(w.sessionId || 'default')", 'shq(w.sessionKey)']]],
]);

// Wall clock stepping back 5 s on every read: a watcher that measures its windows with Date.now never ends.
const WALL_BACKWARDS = [
  "'use strict';",
  'const real = Date.now;',
  'let n = 0;',
  'Date.now = () => real() - (n++) * 5000;',
  '',
].join('\n');
pinned('--once measures --max-sec and the coalescing window on a monotonic clock: a wall clock running backwards neither blocks the heartbeat nor the wake', async (dir) => {
  const pre = path.join(tmp('iw-clock-'), 'wall-backwards.cjs');
  fs.writeFileSync(pre, WALL_BACKWARDS);
  const p = project({});
  const hb = run(dir, ['--once', '--poll-ms', '50', '--max-sec', '2'], p, { nodeArgs: ['--require', pre], timeoutMs: 15000 });
  assert.equal(hb.status, 3, 'no heartbeat under a backwards wall clock: ' + hb.stderr + hb.stdout);
  const r = await runOnce(dir, ['--poll-ms', '100', '--max-sec', '25'], p, () => p.append([L('Report')]), { nodeArgs: ['--require', pre], timeoutMs: 15000 });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /^ {2}hub {2}line 1 Report from=peer-a \(listed\)$/m);
}, [
  ['wall clock for --max-sec and the window', [['inbox-wait.cjs', 'const monoMs = () => Number(process.hrtime.bigint() / 1000000n);', 'const monoMs = () => Date.now();']]],
]);

// ── fix round 2: the read command works from any directory ─────────────────
pinned('the read command carries the arm-time directory (--cwd): relative registry ownInboxes resolve the same when it runs from another directory', async (dir) => {
  const p = project({ channels: [] });
  const reg = path.join(p.root, 'reg.json');
  fs.writeFileSync(reg, JSON.stringify({ workers: { 'sess-cli': { role: 'main', ownInboxes: ['ch/inbox.log'] } } }));   // relative: resolved against the cwd
  p.env.AGENT_SESSIONS_PATH = reg;
  const r = await runOnce(dir, ['--poll-ms', '100', '--max-sec', '25'], p, () => p.append([L('Report', { value: { text: 'BODY-REL-OWN' } })]));
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const line = readLine(r.stdout);
  const s = runRead(line);                                             // runs in the OS temp dir, not the arm-time directory
  assert.equal(s.status, 0, s.stderr);
  assert.ok(s.stdout.includes('BODY-REL-OWN'), 'the read command run from another directory did not print the body:\n' + s.stdout);
  assert.equal(argAfter(s.tokens, '--cwd'), p.root.replace(/\\/g, '/'));
  const sh = posixShell();
  if (sh) {
    const b = spawnSync(sh, ['-c', line], { cwd: os.tmpdir(), env: cleanEnv(), encoding: 'utf8', timeout: 20000 });
    assert.equal(b.status, 0, 'a POSIX shell running the printed line failed: ' + b.stderr);
    assert.ok(b.stdout.includes('BODY-REL-OWN'), b.stdout);
  }
}, [
  ['read command without --cwd', [['inbox-watch-core.cjs', "  if (w.cwd) parts.push('--cwd', shq(shellPath(w.cwd)));\n", '']]],
  ['--cwd ignored by --show-last', [['inbox-wait.cjs', '  const r = core.readLast({ env: process.env, cwd: o.cwd || process.cwd(),', '  const r = core.readLast({ env: process.env, cwd: process.cwd(),']]],
]);
