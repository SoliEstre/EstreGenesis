'use strict';
// board-dir.test.cjs — board-folder discovery in echo-emit.cjs and activity-emit.cjs (§13.26).
//
// Without env paths both hooks look for the project's board folder — `.constellation/` first, then
// `collab-self/` — through the one search reanchor-guard exports (`boardDir`), from CLAUDE_PROJECT_DIR or
// else the cwd. Env always wins. No board folder: echo-emit reads the legacy `<cwd>/.echo-mode` and has
// no outbox (a missing marker is off); activity-emit has nowhere to send and exits quietly.
//
// SCRIPT_UNDER_TEST_ECHO / SCRIPT_UNDER_TEST_ACTIVITY point the suite at another copy of a script, so a
// copy with the discovery reverted can be shown to fail it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ECHO = process.env.SCRIPT_UNDER_TEST_ECHO || path.join(__dirname, 'echo-emit.cjs');
const ACTIVITY = process.env.SCRIPT_UNDER_TEST_ACTIVITY || path.join(__dirname, 'activity-emit.cjs');
const STEP = '{"type":"STEP_STARTED","stepName":"🔧 Bash"}\n';

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'board-dir-')); }
function put(file, body) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body); }
function read(file) { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } }
// The inherited environment may carry this very session's hook wiring — strip every variable the
// scripts read so a case sees only what it sets.
function cleanEnv(extra) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(ECHO_|ACTIVITY_)/.test(k) || k === 'CLAUDE_PROJECT_DIR') delete env[k];
  return { ...env, ...extra };
}
function run(script, { cwd, env, stdin, args = [] }) {
  return spawnSync(process.execPath, [script, ...args], { cwd, env: cleanEnv(env), input: stdin, encoding: 'utf8' });
}
function echoPretool(cwd, env) { return run(ECHO, { cwd, env: { ECHO_AGENT_ID: 't', ...env }, stdin: '{"tool_name":"Bash"}', args: ['--phase=pretool'] }); }
function activity(cwd, env) { return run(ACTIVITY, { cwd, env: { ACTIVITY_AGENT_ID: 't', ...env }, stdin: '{"tool_name":"Read","tool_input":{"file_path":"/x/a.txt"}}' }); }
function activityLine(file) {
  const s = read(file);
  if (s === null) return null;
  const o = JSON.parse(s.trim());
  return `${o.name}|${o.telemetry}|${o.agentId}|${o.value.tool}|${o.value.summary}`;
}

// ---- echo-emit ---------------------------------------------------------------------------------
test('echo: only .constellation/ holds the marker → it is read and the outbox beside it gets the line', () => {
  const p = tmp();
  put(path.join(p, '.constellation', '.echo-mode'), JSON.stringify({ t: 'mirror' }));
  const r = echoPretool(p, {});
  assert.strictEqual(r.status, 0);
  assert.strictEqual(read(path.join(p, '.constellation', 'outbox.jsonl')), STEP);
  assert.strictEqual(r.stderr, '');
});

test('echo: both board folders → .constellation/ wins (its marker and its outbox)', () => {
  const p = tmp();
  put(path.join(p, '.constellation', '.echo-mode'), JSON.stringify({ t: 'mirror' }));
  put(path.join(p, 'collab-self', '.echo-mode'), JSON.stringify({ t: 'off' }));
  echoPretool(p, {});
  assert.strictEqual(read(path.join(p, '.constellation', 'outbox.jsonl')), STEP);
  assert.strictEqual(read(path.join(p, 'collab-self', 'outbox.jsonl')), null);
});

test('echo: no board folder and no marker → off, nothing written, exit 0', () => {
  const p = tmp();
  const r = echoPretool(p, {});
  assert.strictEqual(r.status, 0);
  assert.deepStrictEqual(fs.readdirSync(p), []);
  assert.strictEqual(r.stderr, '');
});

test('echo: explicit env paths win over a board folder', () => {
  const p = tmp();
  put(path.join(p, '.constellation', '.echo-mode'), JSON.stringify({ t: 'off' }));
  const mode = path.join(p, 'elsewhere', 'mode.json'); put(mode, JSON.stringify({ t: 'mirror' }));
  const out = path.join(p, 'elsewhere', 'out.jsonl');
  echoPretool(p, { ECHO_MODE_FILE: mode, ECHO_OUTBOX_PATH: out });
  assert.strictEqual(read(out), STEP);
  assert.strictEqual(read(path.join(p, '.constellation', 'outbox.jsonl')), null);
});

test('echo: collab-self/ only with the existing explicit wiring → byte-identical line', () => {
  const p = tmp();
  put(path.join(p, 'collab-self', '.echo-mode'), JSON.stringify({ t: { level: 'mirror', provenance: 'human' } }));
  echoPretool(p, { ECHO_MODE_FILE: path.join(p, 'collab-self', '.echo-mode'), ECHO_OUTBOX_PATH: path.join(p, 'collab-self', 'outbox.jsonl') });
  assert.strictEqual(read(path.join(p, 'collab-self', 'outbox.jsonl')), STEP);
});

test('echo: collab-self/ only, no env → found there', () => {
  const p = tmp();
  put(path.join(p, 'collab-self', '.echo-mode'), JSON.stringify({ t: 'mirror' }));
  echoPretool(p, {});
  assert.strictEqual(read(path.join(p, 'collab-self', 'outbox.jsonl')), STEP);
});

test('echo: the search starts at CLAUDE_PROJECT_DIR, not at a cwd that moved', () => {
  const p = tmp();
  put(path.join(p, '.constellation', '.echo-mode'), JSON.stringify({ t: 'mirror' }));
  const sub = path.join(p, 'deep', 'sub'); fs.mkdirSync(sub, { recursive: true });
  echoPretool(sub, { CLAUDE_PROJECT_DIR: p });
  assert.strictEqual(read(path.join(p, '.constellation', 'outbox.jsonl')), STEP);
});

test('echo: no board folder → the legacy <cwd>/.echo-mode is still honored (with an env outbox)', () => {
  const p = tmp();
  put(path.join(p, '.echo-mode'), JSON.stringify({ t: 'mirror' }));
  const out = path.join(p, 'out.jsonl');
  echoPretool(p, { ECHO_OUTBOX_PATH: out });
  assert.strictEqual(read(out), STEP);
});

test('echo: discovery module missing → legacy paths and one stderr line, exit 0', () => {
  const p = tmp();
  const bin = path.join(p, 'bin'); fs.mkdirSync(bin);
  fs.copyFileSync(ECHO, path.join(bin, 'echo-emit.cjs'));
  put(path.join(p, '.constellation', '.echo-mode'), JSON.stringify({ t: 'mirror' }));
  put(path.join(p, '.echo-mode'), JSON.stringify({ t: 'mirror' }));
  const out = path.join(p, 'out.jsonl');
  const r = run(path.join(bin, 'echo-emit.cjs'), { cwd: p, env: { ECHO_AGENT_ID: 't', ECHO_OUTBOX_PATH: out }, stdin: '{"tool_name":"Bash"}', args: ['--phase=pretool'] });
  assert.strictEqual(r.status, 0);
  assert.match(r.stderr, /^\[echo-emit\] board-folder discovery unavailable \(.+\) — legacy paths\n$/);
  assert.ok(!r.stderr.includes(p) && !/[\\/]bin[\\/]/.test(r.stderr), 'no absolute path on stderr');
  assert.strictEqual(read(out), STEP);   // read the legacy <cwd>/.echo-mode
});

// ---- activity-emit -----------------------------------------------------------------------------
const ACT = 'AgentActivity|true|t|Read|a.txt';

test('activity: flag on, only .constellation/ → the line goes to .constellation/outbox.jsonl', () => {
  const p = tmp();
  put(path.join(p, '.agent', 'activity-stream.on'), '');
  fs.mkdirSync(path.join(p, '.constellation'));
  const r = activity(p, {});
  assert.strictEqual(r.status, 0);
  assert.strictEqual(activityLine(path.join(p, '.constellation', 'outbox.jsonl')), ACT);
  assert.strictEqual(r.stderr, '');
});

test('activity: flag on, no board folder → quiet exit, nothing created', () => {
  const p = tmp();
  put(path.join(p, '.agent', 'activity-stream.on'), '');
  const r = activity(p, {});
  assert.strictEqual(r.status, 0);
  assert.deepStrictEqual(fs.readdirSync(p).sort(), ['.agent']);
  assert.strictEqual(r.stderr, '');
});

test('activity: flag absent → nothing, even with a board folder', () => {
  const p = tmp();
  fs.mkdirSync(path.join(p, 'collab-self'));
  activity(p, {});
  assert.strictEqual(read(path.join(p, 'collab-self', 'outbox.jsonl')), null);
});

test('activity: ACTIVITY_OUTBOX wins over the board folder', () => {
  const p = tmp();
  put(path.join(p, '.agent', 'activity-stream.on'), '');
  fs.mkdirSync(path.join(p, '.constellation'));
  const out = path.join(p, 'x.jsonl');
  activity(p, { ACTIVITY_OUTBOX: out });
  assert.strictEqual(activityLine(out), ACT);
  assert.strictEqual(read(path.join(p, '.constellation', 'outbox.jsonl')), null);
});

test('activity: both board folders → .constellation/ wins', () => {
  const p = tmp();
  put(path.join(p, '.agent', 'activity-stream.on'), '');
  fs.mkdirSync(path.join(p, '.constellation')); fs.mkdirSync(path.join(p, 'collab-self'));
  activity(p, {});
  assert.strictEqual(activityLine(path.join(p, '.constellation', 'outbox.jsonl')), ACT);
  assert.strictEqual(read(path.join(p, 'collab-self', 'outbox.jsonl')), null);
});

test('activity: a plain FILE named .constellation is not a board folder → collab-self/ is used', () => {
  const p = tmp();
  put(path.join(p, '.agent', 'activity-stream.on'), '');
  put(path.join(p, '.constellation'), 'not a folder');
  fs.mkdirSync(path.join(p, 'collab-self'));
  const r = activity(p, {});
  assert.strictEqual(r.status, 0);
  assert.strictEqual(activityLine(path.join(p, 'collab-self', 'outbox.jsonl')), ACT);
});

test('activity: collab-self/ only → unchanged destination for existing adopters', () => {
  const p = tmp();
  put(path.join(p, '.agent', 'activity-stream.on'), '');
  fs.mkdirSync(path.join(p, 'collab-self'));
  activity(p, {});
  assert.strictEqual(activityLine(path.join(p, 'collab-self', 'outbox.jsonl')), ACT);
});

test('activity: flag and board folder are found from CLAUDE_PROJECT_DIR when the cwd moved', () => {
  const p = tmp();
  put(path.join(p, '.agent', 'activity-stream.on'), '');
  fs.mkdirSync(path.join(p, '.constellation'));
  const sub = path.join(p, 'deep'); fs.mkdirSync(sub);
  activity(sub, { CLAUDE_PROJECT_DIR: p });
  assert.strictEqual(activityLine(path.join(p, '.constellation', 'outbox.jsonl')), ACT);
});

test('activity: discovery module missing → legacy <cwd>/collab-self/outbox.jsonl and one stderr line, exit 0', () => {
  const p = tmp();
  const bin = path.join(p, 'bin'); fs.mkdirSync(bin);
  fs.copyFileSync(ACTIVITY, path.join(bin, 'activity-emit.cjs'));
  put(path.join(p, '.agent', 'activity-stream.on'), '');
  fs.mkdirSync(path.join(p, '.constellation')); fs.mkdirSync(path.join(p, 'collab-self'));
  const r = run(path.join(bin, 'activity-emit.cjs'), { cwd: p, env: { ACTIVITY_AGENT_ID: 't' }, stdin: '{"tool_name":"Read","tool_input":{"file_path":"/x/a.txt"}}' });
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.stderr.split('\n').filter(Boolean).length, 1);
  assert.match(r.stderr, /^\[activity-emit\] /);
  assert.ok(!r.stderr.includes(p) && !/[\\/]bin[\\/]/.test(r.stderr), 'no absolute path on stderr');
  assert.strictEqual(activityLine(path.join(p, 'collab-self', 'outbox.jsonl')), ACT);
});
