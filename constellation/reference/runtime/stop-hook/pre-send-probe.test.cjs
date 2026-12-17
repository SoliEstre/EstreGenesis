#!/usr/bin/env node
// pre-send-probe.test.cjs — behaviour tests for the Stop-hook probe (run: node --test pre-send-probe.test.cjs).
//
// What is pinned here:
//   1. stop_hook_active — when a Stop hook already continued the turn, meaningful inbound must NOT block
//      again (exit 0, the summary as {"systemMessage": …} on stdout) and the cursor is held, so the next
//      turn end with stop_hook_active=false still delivers the same lines through exit 2.
//   2. stop_hook_active=false (or no Stop input) — unchanged: exit 2, summary on stderr, cursor advanced.
//   3. require() is inert — no exit, no stdin read, no cursor write, no output — and exports
//      { classifyMeaningful, ALLOWLIST, redactSecrets }.
//
// Every copy of the probe is run as a real child process on a throw-away fixture under the OS temp dir.
// Copies under test: PROBE_COPIES (path-delimiter separated list) or, by default, this folder's probe plus
// the plugin distribution copy when it exists. A copy that predates the change must FAIL here — point
// PROBE_COPIES at it to see that.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const DEFAULT_COPIES = [
  path.join(__dirname, 'pre-send-probe.cjs'),
  path.join(__dirname, '..', '..', '..', '..', 'plugins', 'constellation', 'hooks', 'pre-send-probe.cjs'),
];
const COPIES = (process.env.PROBE_COPIES ? process.env.PROBE_COPIES.split(path.delimiter).filter(Boolean) : DEFAULT_COPIES)
  .map((p) => path.resolve(p))
  .filter((p, i) => i === 0 || process.env.PROBE_COPIES || fs.existsSync(p));
const SELF = 'agent-self';
const FAKE_KEY = 'ck-' + 'abcdef0123456789abcdef';

const made = [];
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });
function tmp() { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-test-')); made.push(d); return d; }

// env the probe could pick up from the runner's shell — cut it so each case states its inputs.
function cleanEnv(extra) {
  const env = { ...process.env };
  for (const k of ['INBOX_PATH', 'CURSOR_FILE_PATH', 'AGENT_SESSIONS_PATH', 'SELF_AGENT_ID', 'CONSTELLATION_AGENT_ID',
    'LAST_SURFACED_CURSOR', 'CLAUDE_PROJECT_DIR', 'CLAUDE_CODE_SESSION_ID', 'WATCHER_SCRIPT', 'PROBE_RUNAWAY_BYTES']) delete env[k];
  return Object.assign(env, extra);
}
const line = (name, extra = {}) => JSON.stringify({ ev: 'inbound', msg: Object.assign({ type: 'CUSTOM', name, agentId: 'peer-a', msgId: 'm-' + name }, extra) });

// A fixture: inbox + cursor path + an isolated cwd/project dir with no session registry and no watcher.
function fixture(lines) {
  const dir = tmp();
  const inbox = path.join(dir, 'inbox.log');
  fs.writeFileSync(inbox, lines.join('\n') + '\n');
  const cursor = path.join(dir, '.last-surfaced-cursor');
  const env = cleanEnv({ INBOX_PATH: inbox, CURSOR_FILE_PATH: cursor, SELF_AGENT_ID: SELF, CLAUDE_PROJECT_DIR: dir,
    AGENT_SESSIONS_PATH: path.join(dir, 'no-registry.json'), WATCHER_SCRIPT: path.join(dir, 'no-watcher.cjs') });
  return { dir, inbox, cursor, env, readCursor: () => (fs.existsSync(cursor) ? fs.readFileSync(cursor, 'utf8').trim() : null) };
}
function runHook(script, fx, stopInput, args = ['--rearm']) {
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd: fx.dir, env: fx.env, encoding: 'utf8', timeout: 20000,
    input: stopInput === undefined ? '' : JSON.stringify(stopInput),
  });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

// Loads a copy with require() inside a child that traps exit/stdout/stderr, then reports what happened.
// The child's argv carries --rearm and the inbox holds a meaningful line, so a copy whose main body runs on
// require would surface it, write the cursor and exit — every one of those is visible here.
const HARNESS = `
'use strict';
const target = process.argv[2];
const fs = require('fs');
let printed = '';
const realOut = process.stdout.write.bind(process.stdout);
const realErr = process.stderr.write.bind(process.stderr);
process.stdout.write = (c) => { printed += String(c); return true; };
process.stderr.write = (c) => { printed += String(c); return true; };
const realExit = process.exit;
let exitCode = null;
process.exit = (c) => { exitCode = c === undefined ? 0 : c; throw new Error('__EXIT_CALLED__'); };
let mod = null, err = null;
try { mod = require(target); } catch (e) { err = String(e && e.message || e); }
process.stdout.write = realOut; process.stderr.write = realErr; process.exit = realExit;
let stdinRest = '';
try { stdinRest = fs.readFileSync(0, 'utf8'); } catch (_) {}
const api = mod || {};
const out = { exitCode, err, printed, stdinRest, keys: mod ? Object.keys(mod).sort() : null };
if (typeof api.classifyMeaningful === 'function') {
  out.listed = api.classifyMeaningful({ ev: 'inbound', msg: { name: 'Report', value: { t: 1 } } });
  out.addressed = api.classifyMeaningful({ ev: 'inbound', msg: { name: 'Handshake', targetAgentId: process.env.SELF_AGENT_ID, value: { ask: 1 } } });
  out.sent = api.classifyMeaningful({ ev: 'sent', msg: { name: 'Report' } });
  out.ack = api.classifyMeaningful({ ev: 'inbound', msg: { name: 'Ack', targetAgentId: process.env.SELF_AGENT_ID, value: { ackFor: 'x', tier: 'processed' } } });
}
if (api.ALLOWLIST instanceof Set) out.allow = [...api.ALLOWLIST].sort();
if (typeof api.redactSecrets === 'function') out.redacted = api.redactSecrets('key ' + process.env.FAKE_KEY + ' end');
realOut('\\n@@RESULT@@' + JSON.stringify(out) + '\\n');
`;
function requireInChild(script) {
  const fx = fixture([line('Report', { value: { t: 'surface-me' } })]);
  const harness = path.join(fx.dir, 'harness.cjs');
  fs.writeFileSync(harness, HARNESS);
  const r = spawnSync(process.execPath, [harness, script, '--rearm'], {
    cwd: fx.dir, env: Object.assign({}, fx.env, { FAKE_KEY }), encoding: 'utf8', timeout: 20000, input: 'STDIN-SENTINEL',
  });
  if (r.error) throw r.error;
  const m = (r.stdout || '').match(/@@RESULT@@(.*)\n?$/);
  return { fx, raw: r, res: m ? JSON.parse(m[1]) : null };
}

test('copies under test resolved', () => {
  assert.ok(COPIES.length >= 1, 'no probe copy to test');
  for (const c of COPIES) assert.ok(fs.existsSync(c), 'missing probe copy: ' + c);
  const min = Number(process.env.PROBE_COPIES_MIN || 0);
  if (min) assert.ok(COPIES.length >= min, `expected ≥${min} copies, got ${COPIES.length}`);
});

for (const script of COPIES) {
  const label = path.relative(path.join(__dirname, '..', '..', '..', '..'), script).split(path.sep).join('/') || script;

  test(`[${label}] stop_hook_active=true + meaningful → exit 0, systemMessage on stdout, cursor held`, () => {
    const fx = fixture([line('Ack', { value: { ackFor: 'x' } }), line('Report', { value: { text: 'held-report', key: FAKE_KEY } })]);
    const r = runHook(script, fx, { session_id: 's-1', hook_event_name: 'Stop', stop_hook_active: true });
    assert.equal(r.status, 0, 'must not block again while a Stop hook is already continuing (stderr: ' + r.stderr.slice(-300) + ')');
    let out;
    assert.doesNotThrow(() => { out = JSON.parse(r.stdout); }, 'stdout must be exactly one JSON object: ' + JSON.stringify(r.stdout.slice(0, 200)));
    assert.equal(typeof out.systemMessage, 'string');
    assert.match(out.systemMessage, /line 2 Report/);
    assert.match(out.systemMessage, /held-report/);
    assert.ok(!out.systemMessage.includes(FAKE_KEY), 'credential value must be redacted in the systemMessage');
    assert.equal(out.decision, undefined, 'no decision:block');
    assert.equal(out.hookSpecificOutput, undefined, 'no additionalContext — on Stop it would continue the conversation again');
    assert.equal(fx.readCursor(), null, 'cursor must be held (not written) so the next turn end delivers the lines to the model');
  });

  test(`[${label}] the held line reaches the model at the next turn end (stop_hook_active=false → exit 2, then advance)`, () => {
    const fx = fixture([line('Report', { value: { text: 'later' } })]);
    const first = runHook(script, fx, { stop_hook_active: true });
    assert.equal(first.status, 0);
    const second = runHook(script, fx, { stop_hook_active: false });
    assert.equal(second.status, 2, 'the next ordinary turn end must block once with the held line');
    assert.match(second.stderr, /line 1 Report/);
    assert.equal(second.stdout, '', 'the blocking path writes nothing to stdout (stderr is what the model reads)');
    assert.equal(fx.readCursor(), '1', 'advanced after surfacing');
    const third = runHook(script, fx, { stop_hook_active: false });
    assert.equal(third.status, 0, 'surfaced once — no second block on the same line');
  });

  test(`[${label}] stop_hook_active=false + meaningful → exit 2 (unchanged), cursor advanced`, () => {
    const fx = fixture([line('Delegate', { value: { task: 'x' } }), line('Ack', { value: { ackFor: 'y' } })]);
    const r = runHook(script, fx, { stop_hook_active: false });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /line 1 Delegate/);
    assert.equal(r.stdout, '');
    assert.equal(fx.readCursor(), '2');
  });

  test(`[${label}] stop_hook_active as a string ("true"/"false") is not the boolean → exit 2, cursor advanced`, () => {
    for (const v of ['true', 'false', 1]) {
      const fx = fixture([line('Report', { value: { t: 1 } })]);
      const r = runHook(script, fx, { stop_hook_active: v });
      assert.equal(r.status, 2, 'only a boolean true holds the cursor (got ' + JSON.stringify(v) + ')');
      assert.equal(fx.readCursor(), '1');
    }
  });

  test(`[${label}] no Stop input + meaningful → exit 2 (unchanged)`, () => {
    const fx = fixture([line('Report', { value: { t: 1 } })]);
    const r = runHook(script, fx, undefined);
    assert.equal(r.status, 2);
    assert.equal(fx.readCursor(), '1');
  });

  test(`[${label}] stop_hook_active=true + nothing meaningful → exit 0, silent stdout, cursor advanced`, () => {
    const fx = fixture([line('Ack', { value: { ackFor: 'x' } }), line('Heartbeat')]);
    const r = runHook(script, fx, { stop_hook_active: true });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '', 'no systemMessage when there is nothing to report');
    assert.equal(fx.readCursor(), '2');
  });

  test(`[${label}] pre-send mode ignores stop_hook_active (exit 2, cursor untouched)`, () => {
    const fx = fixture([line('Report', { value: { t: 1 } })]);
    const r = runHook(script, fx, { stop_hook_active: true }, []);
    assert.equal(r.status, 2);
    assert.equal(r.stdout, '');
    assert.equal(fx.readCursor(), null);
  });

  test(`[${label}] systemMessage stays under the 10,000-character hook output cap`, () => {
    const lines = [];
    for (let i = 0; i < 120; i++) lines.push(line('Report', { msgId: 'r' + i, value: { text: 'x'.repeat(500) } }));
    const fx = fixture(lines);
    const r = runHook(script, fx, { stop_hook_active: true });
    assert.equal(r.status, 0);
    const out = JSON.parse(r.stdout);
    assert.ok(out.systemMessage.length < 10000, `systemMessage ${out.systemMessage.length} chars`);
    assert.equal(fx.readCursor(), null);
  });

  test(`[${label}] require() is inert: no exit, no stdin read, no cursor write, no output`, () => {
    const { fx, raw, res } = requireInChild(script);
    assert.ok(res, 'harness produced no result (the copy probably killed the process on require): exit ' + raw.status + ' ' + (raw.stderr || '').slice(-200));
    assert.equal(res.exitCode, null, 'require() called process.exit(' + res.exitCode + ')');
    assert.equal(res.err, null, 'require() threw: ' + res.err);
    assert.equal(res.printed, '', 'require() printed: ' + JSON.stringify(res.printed.slice(0, 200)));
    assert.equal(res.stdinRest, 'STDIN-SENTINEL', 'require() consumed stdin');
    assert.equal(fx.readCursor(), null, 'require() wrote the cursor');
  });

  test(`[${label}] exports classifyMeaningful · ALLOWLIST · redactSecrets`, () => {
    const { res } = requireInChild(script);
    assert.ok(res, 'harness produced no result');
    for (const k of ['classifyMeaningful', 'ALLOWLIST', 'redactSecrets']) assert.ok(res.keys && res.keys.includes(k), 'missing export ' + k + ' (got ' + JSON.stringify(res.keys) + ')');
    assert.deepEqual(res.listed, { name: 'Report', why: 'listed' });
    assert.deepEqual(res.addressed, { name: 'Handshake', why: 'addressed' }, 'SELF_AGENT_ID set before require must drive the addressed branch');
    assert.equal(res.sent, null);
    assert.equal(res.ack, null, 'pure transport ack stays absorbed');
    assert.ok(Array.isArray(res.allow) && res.allow.length >= 20 && res.allow.includes('RelayUnreachable'));
    assert.ok(typeof res.redacted === 'string' && !res.redacted.includes(FAKE_KEY) && /ck-<.*fp:[0-9a-f]{8}>/.test(res.redacted), 'redactSecrets: ' + res.redacted);
  });
}
