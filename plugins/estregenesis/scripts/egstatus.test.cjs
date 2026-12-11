#!/usr/bin/env node
// egstatus.test.cjs — node:test suite for egstatus.cjs (the .agent/eg-status.json + .agent/board.json writer).
// Run: node --test egstatus.test.cjs   (or: node egstatus.test.cjs)
// Every case builds a throwaway project in the OS temp folder and runs the writer as a child process with a
// minimal environment, so the runner's own project, plugin registry and env cannot leak in. EGSTATUS_TOOL
// overrides the tool path (used to run this suite against a mutated copy).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const TOOL = process.env.EGSTATUS_TOOL || path.join(__dirname, 'egstatus.cjs');
const SCHEMAS = path.join(__dirname, '..', 'schemas');
// in-process cases (unit checks, convergence hook, patched host/user names) load the same file the child runs use
const W = require(path.resolve(TOOL));
const { validate } = W;
const EG_SCHEMA = JSON.parse(fs.readFileSync(path.join(SCHEMAS, 'eg-status.v1.schema.json'), 'utf8'));
const BOARD_SCHEMA = JSON.parse(fs.readFileSync(path.join(SCHEMAS, 'board.v1.schema.json'), 'utf8'));

const BASE_ENV = {};
for (const k of ['SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR', 'PATH', 'Path', 'USERPROFILE', 'HOME']) if (process.env[k]) BASE_ENV[k] = process.env[k];
// key-shaped strings are built at run time so no literal key shape sits in the repository
const fakeKey = (kind) => kind + '-' + 'q7'.repeat(12);
const hasGit = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0;

const ROOTS = [];
test.after(() => { for (const r of ROOTS) fs.rmSync(r, { recursive: true, force: true }); });

function project({ agent = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'egstatus-'));
  ROOTS.push(root);
  const cfg = path.join(root, '_claude');                 // empty CLAUDE_CONFIG_DIR: no plugin registry
  const R = path.join(root, 'proj');
  fs.mkdirSync(cfg, { recursive: true });
  fs.mkdirSync(R, { recursive: true });
  if (agent) fs.mkdirSync(path.join(R, '.agent'));
  const write = (rel, content) => {
    const f = path.join(R, ...rel.split('/'));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, typeof content === 'string' ? content : JSON.stringify(content));
  };
  const run = (...args) => {
    const r = spawnSync(process.execPath, [TOOL, '--root', R, '--json', ...args], { env: { ...BASE_ENV, CLAUDE_CONFIG_DIR: cfg }, encoding: 'utf8' });
    let report = null;
    try { report = JSON.parse(r.stdout); } catch (_) { /* leave null */ }
    return { code: r.status, report, stderr: r.stderr };
  };
  const read = (rel) => { const f = path.join(R, ...rel.split('/')); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null; };
  const json = (rel) => { const t = read(rel); return t == null ? null : JSON.parse(t); };
  return { root, R, write, run, read, json };
}

const SEED_HEADER = '# Seed\n\n<!-- seed-tier: Compact; language: English; version: v2.7.0; date: 2026-08-02; counterpart: x.md; v2.5.0 = pruning cut; default lean -->\n\nbody\n';

function fullProject() {
  const p = project();
  p.write('.agent/seed_prompt.md', SEED_HEADER);
  p.write('AGENTS.md', '<!-- eg-seed: tier=Compact; version=v2.7.0; edition=2026.08.1; harness-tier=lean; pace=Proactive -->\n# AGENTS\n');
  p.write('.agent/rules.md', '# rules\n');
  p.write('.agent/superscalar.json', { mode: 'auto', autoDemotedFrom: 'always', note: 'free text never copied' });
  p.write('.agent/subscaler.json', { on: true, pair: 'anthropic', effort: 'high', since: '2026-01-01' });
  // own board: server.cjs + state.json side by side, start script declares the port and the main id
  p.write('coord/server.cjs', '// stub\n');
  p.write('coord/state.json', '{}');
  p.write('coord/start-board.ps1', "$env:PORT = '27999'\r\n$env:WS_PRIMARY_AGENT = 'proj-agent'\r\nWrite-Host \"PORT=$env:PORT\"\r\n");
  p.write('coord/backends.json', { board: 'self', boardTitle: 'Proj Board', agents: [] });
  p.write('coord/access.json', { expose: false });
  // join: a declared hub address with a key in the query — the writer must keep the origin only
  p.write('hub/collab.host', 'hub.example:7878\n');
  p.write('hub/join.env', 'WS_AGENT_ID=proj-agent\nWS_ROLE=peer\nJOIN_TITLE=Hub\nCONSTELLATION_WS_URL=ws://hub.example:7878/?key=' + fakeKey('ck') + '\n');
  return p;
}

const normHead = (text, n) => text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n').slice(0, n).join('\n');
const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

test('no .agent/ folder: exits 0 and creates nothing', () => {
  const p = project({ agent: false });
  p.write('AGENTS.md', '# x\n');
  const r = p.run();
  assert.equal(r.code, 0);
  assert.equal(r.report.egStatus, 'no-agent-dir');
  assert.equal(fs.existsSync(path.join(p.R, '.agent')), false);
});

test('full EG project: both files written, schema-valid, values and provenance right', () => {
  const p = fullProject();
  const r = p.run();
  assert.equal(r.code, 0, r.stderr + JSON.stringify(r.report));
  assert.equal(r.report.egStatus, 'written');
  assert.equal(r.report.board, 'written');
  const eg = p.json('.agent/eg-status.json');
  assert.deepEqual(validate(EG_SCHEMA, eg), []);
  assert.equal(eg.adopted, 'confirmed');
  assert.deepEqual(eg.seed, { tier: 'Compact', language: 'English', version: 'v2.7.0', date: '2026-08-02', source: '.agent/seed_prompt.md#L3' });
  assert.deepEqual(eg.edition, { value: '2026.08.1', basis: 'marker', source: 'AGENTS.md#L1' });
  assert.deepEqual(eg.harnessTier, { value: 'lean', basis: 'marker', source: 'AGENTS.md#L1' });
  assert.deepEqual(eg.pace, { value: 'proactive', basis: 'marker', source: 'AGENTS.md#L1' });
  assert.deepEqual(eg.toggles.superscalar, { value: 'auto', basis: 'marker', source: '.agent/superscalar.json', demotedFrom: 'always' });
  assert.deepEqual(eg.toggles.speculation, { value: 'off', basis: 'default', source: null });
  assert.deepEqual(eg.toggles.subscaler, { value: true, basis: 'marker', source: '.agent/subscaler.json', family: 'anthropic', effort: 'high' });
  assert.deepEqual(eg.corporate, { roster: 'absent', resolver: 'notRun' });
  assert.deepEqual(eg.boards, [{ path: '.agent/board.json' }]);
  const text = p.read('.agent/eg-status.json');
  assert.ok(!/free text never copied|2026-01-01/.test(text), 'marker free text must not be copied');
  assert.ok(text.endsWith('\n') && !text.includes('\r'), 'LF + trailing newline');
  // freshness ledger: a consumer recomputing the hash over the same range gets the same value
  for (const e of eg.inputs) {
    if (e.state !== 'present') continue;
    const raw = fs.readFileSync(path.join(p.R, ...e.path.split('/')), 'utf8');
    const h = e.range === 'file' ? sha(raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')) : sha(normHead(raw, Number(e.range.slice(5))));
    assert.equal(h, e.sha256, 'ledger hash for ' + e.path);
  }
  assert.deepEqual(eg.inputs.find((e) => e.path === '.agent/speculation.json'), { path: '.agent/speculation.json', state: 'absent', range: 'file', feeds: ['toggles'] });

  const b = p.json('.agent/board.json');
  assert.deepEqual(validate(BOARD_SCHEMA, b), []);
  assert.equal(b.kind, 'eg-board-declaration');
  assert.equal(b.machineTag, crypto.createHash('sha256').update('eg-machine-tag/1:' + os.hostname().toLowerCase()).digest('hex').slice(0, 16));
  assert.equal(b.own.port, 27999);
  assert.equal(b.own.url, 'http://localhost:27999');
  assert.equal(b.own.primaryAgentId, 'proj-agent');
  assert.equal(b.own.title, 'Proj Board');
  assert.equal(b.own.boardId, 'self');
  assert.equal(b.own.bind, '127.0.0.1');
  assert.equal(b.own.exposed, false);
  assert.equal(b.own.statePath, 'coord/state.json');
  assert.deepEqual(b.joins.map((j) => [j.id, j.url, j.role, j.agentId, j.title]), [['hub', 'http://hub.example:7878', 'peer', 'proj-agent', 'Hub']]);
  const btext = p.read('.agent/board.json');
  assert.ok(!btext.includes('key=') && !btext.includes(fakeKey('ck')), 'no key or query in the declaration');
  assert.ok(!fs.readdirSync(path.join(p.R, '.agent')).some((n) => n.includes('.tmp-')), 'no temp file left');
});

test('rerun with identical inputs keeps both files byte-for-byte (asOf included)', () => {
  const p = fullProject();
  assert.equal(p.run().code, 0);
  const eg1 = p.read('.agent/eg-status.json');
  const b1 = p.read('.agent/board.json');
  const m1 = fs.statSync(path.join(p.R, '.agent', 'eg-status.json')).mtimeMs;
  const r = p.run();
  assert.equal(r.code, 0);
  assert.equal(r.report.egStatus, 'unchanged');
  assert.equal(r.report.board, 'unchanged');
  assert.equal(p.read('.agent/eg-status.json'), eg1);
  assert.equal(p.read('.agent/board.json'), b1);
  assert.equal(fs.statSync(path.join(p.R, '.agent', 'eg-status.json')).mtimeMs, m1);
});

test('a changed marker rewrites eg-status; an unchanged board entry keeps its declaredAt', () => {
  const p = fullProject();
  assert.equal(p.run().code, 0);
  // age the declaration so «carried over» and «re-stamped now» cannot coincide within one second
  const aged = p.json('.agent/board.json');
  aged.own.declaredAt = '2020-01-01T00:00:00Z';
  aged.joins[0].declaredAt = '2020-01-02T00:00:00Z';
  p.write('.agent/board.json', JSON.stringify(aged, null, 2) + '\n');
  const b1 = p.json('.agent/board.json');
  p.write('.agent/superscalar.json', { mode: 'off' });
  const r = p.run();
  assert.equal(r.report.egStatus, 'written');
  const eg = p.json('.agent/eg-status.json');
  assert.deepEqual(eg.toggles.superscalar, { value: 'off', basis: 'marker', source: '.agent/superscalar.json', demotedFrom: null });
  assert.equal(r.report.board, 'unchanged');
  assert.equal(p.json('.agent/board.json').own.declaredAt, b1.own.declaredAt);
  assert.equal(p.json('.agent/board.json').joins[0].declaredAt, '2020-01-02T00:00:00Z');
  // a changed entry is re-stamped
  p.write('coord/start-board.ps1', "$env:PORT = '27998'\n$env:WS_PRIMARY_AGENT = 'proj-agent'\n");
  p.run();
  const b2 = p.json('.agent/board.json');
  assert.equal(b2.own.port, 27998);
  assert.notEqual(b2.own.declaredAt, '2020-01-01T00:00:00Z');
  assert.equal(b2.joins[0].declaredAt, '2020-01-02T00:00:00Z', 'the untouched join keeps its stamp');
});

test('no-board project: presumed adoption, no board.json, boards []', () => {
  const p = project();
  p.write('AGENTS.md', '# AGENTS\nno markers here\n');
  p.write('.agent/rules.md', '# rules\n');
  const r = p.run();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.report.board, 'no-board-evidence');
  assert.equal(p.read('.agent/board.json'), null, 'file absence = no contract, not «no board»');
  const eg = p.json('.agent/eg-status.json');
  assert.deepEqual(validate(EG_SCHEMA, eg), []);
  assert.equal(eg.adopted, 'presumed');
  assert.equal(eg.seed, null);
  assert.deepEqual(eg.boards, []);
  assert.deepEqual(eg.harnessTier, { value: null, basis: 'unknown', source: null });
  assert.deepEqual(eg.pace, { value: null, basis: 'unknown', source: null });
  assert.deepEqual(eg.toggles.superscalar, { value: 'auto', basis: 'default', source: null, demotedFrom: null });
  assert.deepEqual(eg.toggles.subscaler, { value: false, basis: 'default', source: null, family: null, effort: null });
});

test('--board-none declares «no board» explicitly; the decision survives reruns; refused when evidence exists', () => {
  const p = project();
  p.write('AGENTS.md', '# A\n');
  const r1 = p.run('--board-none');
  assert.equal(r1.code, 0, r1.stderr);
  const b = p.json('.agent/board.json');
  assert.deepEqual(validate(BOARD_SCHEMA, b), []);
  assert.equal(b.own, null);
  assert.deepEqual(b.joins, []);
  assert.deepEqual(p.json('.agent/eg-status.json').boards, [{ path: '.agent/board.json' }]);
  const r2 = p.run();
  assert.equal(r2.report.board, 'unchanged', 'a declared no-board persists while no evidence appears');
  p.write('hub/collab.host', 'localhost:7900');
  p.write('hub/join.env', 'WS_AGENT_ID=w1\nWS_ROLE=local\n');
  const r3 = p.run('--board-none');
  assert.equal(r3.code, 2);
  assert.ok(r3.report.warnings.some((w) => /--board-none refused/.test(w)));
  const r4 = p.run();
  assert.equal(r4.code, 0);
  assert.equal(p.json('.agent/board.json').joins.length, 1, 'evidence replaces the no-board declaration');
});

test('join-only project: role from the key kind (3-byte prefix), agent id from the bridge file names', () => {
  const p = project();
  p.write('AGENTS.md', '<!-- EstreGenesis seed: v2.6.1; tier: Lite; source: upstream -->\n');
  p.write('team/collab.host', 'localhost:7900');
  p.write('team/collab.key', fakeKey('lk'));
  p.write('team/proj-worker-inbox.log', '');
  p.write('team/proj-worker-outbox.jsonl', '');
  p.write('far/collab.host', 'wss://board.example');
  p.write('far/collab.key', fakeKey('pk'));
  p.write('far/join.env', 'WS_AGENT_ID=proj-main\nJOIN_ID=partner\n');
  const r = p.run();
  assert.equal(r.code, 0, r.stderr + JSON.stringify(r.report));
  const b = p.json('.agent/board.json');
  assert.deepEqual(validate(BOARD_SCHEMA, b), []);
  assert.equal(b.own, null);
  assert.deepEqual(b.joins.map((j) => [j.id, j.url, j.role, j.agentId]), [
    ['partner', 'https://board.example', 'peer', 'proj-main'],
    ['team', 'http://localhost:7900', 'local', 'proj-worker'],
  ]);
  const text = p.read('.agent/board.json');
  assert.ok(!text.includes('q7q7'), 'key body never copied');
  const eg = p.json('.agent/eg-status.json');
  assert.equal(eg.adopted, 'confirmed');
  assert.equal(eg.seed.tier, 'Lite');
  assert.equal(eg.seed.version, 'v2.6.1');
});

test('a local join on a remote address and a main join are refused: board.json skipped (exit 2), not «no board»', () => {
  const p = project();
  p.write('a/collab.host', 'board.example:7900');
  p.write('a/join.env', 'WS_AGENT_ID=x\nWS_ROLE=local\n');
  p.write('b/collab.host', 'localhost:7901');
  p.write('b/join.env', 'WS_AGENT_ID=y\nWS_ROLE=main\n');
  const r = p.run();
  assert.equal(r.code, 2);
  assert.equal(r.report.board, 'skipped');
  assert.ok(r.report.warnings.some((w) => /role local needs/.test(w)));
  assert.ok(r.report.warnings.some((w) => /role main cannot be a join/.test(w)));
  assert.equal(p.read('.agent/board.json'), null);
  assert.ok(p.json('.agent/eg-status.json'), 'eg-status is still written');
});

test('an unreadable join declaration is evidence: --board-none refused, no «no board» written', () => {
  const p = project();
  p.write('hub/collab.host', 'hub.example:7878');
  p.write('hub/join.env', 'WS_AGENT_ID=me\n');                       // no WS_ROLE, no key file
  const r = p.run('--board-none');
  assert.equal(r.code, 2);
  assert.ok(r.report.warnings.some((w) => /--board-none refused/.test(w)));
  assert.ok(r.report.warnings.some((w) => /role not determinable/.test(w)));
  assert.equal(p.read('.agent/board.json'), null);
});

test('a join that becomes ambiguous keeps the previous declaration (exit 2), with or without an own board', () => {
  for (const withOwn of [false, true]) {
    const p = withOwn ? fullProject() : project();
    if (!withOwn) {
      p.write('hub/collab.host', 'hub.example:7878');
      p.write('hub/join.env', 'WS_AGENT_ID=me\nWS_ROLE=peer\n');
    }
    assert.equal(p.run().code, 0);
    const before = p.read('.agent/board.json');
    assert.equal(JSON.parse(before).joins.length, 1);
    p.write('hub/join.env', 'WS_AGENT_ID=me\nWS_ROLE=peer\nCONSTELLATION_WS_URL=ws://other.example:9\n');
    const r = p.run();
    assert.equal(r.code, 2, 'withOwn=' + withOwn);
    assert.equal(r.report.board, 'skipped');
    assert.ok(r.report.warnings.some((w) => /declares different board addresses/.test(w)));
    assert.equal(p.read('.agent/board.json'), before, 'previous declaration untouched');
  }
});

test('the key kind is never read from a credential store named as the key file', () => {
  const p = project();
  p.write('hub/collab.host', 'hub.example:7878');
  p.write('hub/join.env', 'WS_AGENT_ID=me\nCOLLAB_KEY_FILE=key.json\n');
  p.write('hub/key.json', fakeKey('pk'));
  const r = p.run();
  assert.equal(r.code, 2);
  assert.ok(r.report.warnings.some((w) => /role not determinable/.test(w)));
  // the same prefix in an ordinary key file does give the role
  p.write('hub/join.env', 'WS_AGENT_ID=me\nCOLLAB_KEY_FILE=seat.key\n');
  p.write('hub/seat.key', fakeKey('pk'));
  assert.equal(p.run().code, 0);
  assert.equal(p.json('.agent/board.json').joins[0].role, 'peer');
});

test('broken markers read as invalid — never as the absent-default', () => {
  const p = project();
  p.write('AGENTS.md', '<!-- eg-seed: tier=Compact; version=v2.7.0; harness-tier=heavy; pace=warp; edition=latest -->\n');
  p.write('.agent/superscalar.json', '{ "mode": "auto"');           // unparseable
  p.write('.agent/speculation.json', { mode: 'sometimes' });         // out of vocabulary
  p.write('.agent/subscaler.json', { on: 'yes' });                   // wrong type
  p.write('.agent/corporate.json', '[not json');
  const r = p.run();
  assert.equal(r.code, 0, r.stderr);
  const eg = p.json('.agent/eg-status.json');
  assert.deepEqual(validate(EG_SCHEMA, eg), []);
  assert.deepEqual(eg.toggles.superscalar, { value: null, basis: 'invalid', source: '.agent/superscalar.json', demotedFrom: null });
  assert.deepEqual(eg.toggles.speculation, { value: null, basis: 'invalid', source: '.agent/speculation.json' });
  assert.deepEqual(eg.toggles.subscaler, { value: null, basis: 'invalid', source: '.agent/subscaler.json', family: null, effort: null });
  assert.deepEqual(eg.harnessTier, { value: null, basis: 'invalid', source: 'AGENTS.md#L1' });
  assert.deepEqual(eg.pace, { value: null, basis: 'invalid', source: 'AGENTS.md#L1' });
  assert.deepEqual(eg.edition, { value: null, basis: 'invalid', source: 'AGENTS.md#L1' });
  assert.deepEqual(eg.corporate, { roster: 'invalid', resolver: 'notRun' });
});

test('invalid roster with markers absent: toggles are unknown, not default', () => {
  const p = project();
  p.write('.agent/corporate.json', '{oops');
  const eg = (p.run(), p.json('.agent/eg-status.json'));
  assert.equal(eg.toggles.superscalar.basis, 'unknown');
  assert.equal(eg.toggles.subscaler.basis, 'unknown');
  assert.equal(eg.toggles.speculation.basis, 'default', 'speculation is outside the resolver');
});

test('Corporate resolver: organization defaults fill absent markers; unavailable resolver = unknown', () => {
  const p = project();
  p.write('.agent/corporate.json', { defaults: { pace: 'Burst', superscalar: { mode: 'off' } }, roles: [] });
  p.write('.agent/subscaler.json', { on: false });
  const r = p.run();
  assert.equal(r.code, 0, r.stderr);
  let eg = p.json('.agent/eg-status.json');
  assert.deepEqual(eg.corporate, { roster: 'present', resolver: 'used' });
  assert.deepEqual(eg.pace, { value: 'burst', basis: 'resolver', source: '.agent/corporate.json' });
  assert.deepEqual(eg.toggles.superscalar, { value: 'off', basis: 'resolver', source: '.agent/corporate.json', demotedFrom: null });
  assert.deepEqual(eg.toggles.subscaler, { value: false, basis: 'marker', source: '.agent/subscaler.json', family: null, effort: null });
  p.run('--resolver', 'none');
  eg = p.json('.agent/eg-status.json');
  assert.deepEqual(eg.corporate, { roster: 'present', resolver: 'unavailable' });
  assert.deepEqual(eg.toggles.superscalar, { value: null, basis: 'unknown', source: null, demotedFrom: null });
  assert.deepEqual(eg.pace, { value: null, basis: 'unknown', source: null });
  assert.equal(eg.toggles.subscaler.basis, 'marker', 'a present marker never needs the resolver');
});

test('own board without a literal PORT: board.json skipped (exit 2), eg-status still written', () => {
  const p = project();
  p.write('coord/server.cjs', '');
  p.write('coord/state.json', '{}');
  p.write('coord/start.sh', 'PORT=$BOARD_PORT node server.cjs\n');
  const r = p.run();
  assert.equal(r.code, 2);
  assert.equal(r.report.board, 'skipped');
  assert.ok(r.report.warnings.some((w) => /no literal PORT/.test(w)));
  assert.equal(p.read('.agent/board.json'), null);
  assert.ok(p.json('.agent/eg-status.json'));
});

test('board evidence removed: the declaration is removed (absence = no contract)', () => {
  const p = fullProject();
  assert.equal(p.run().code, 0);
  for (const d of ['coord', 'hub']) fs.rmSync(path.join(p.R, d), { recursive: true, force: true });
  const r = p.run();
  assert.equal(r.report.board, 'removed');
  assert.equal(p.read('.agent/board.json'), null);
  assert.deepEqual(p.json('.agent/eg-status.json').boards, []);
});

test('secret self-check on the board side: board.json skipped (exit 2), eg-status still written, no temp file', () => {
  const p = project();
  p.write('hub/collab.host', 'localhost:7900');
  p.write('hub/join.env', 'WS_AGENT_ID=' + fakeKey('sk') + '\nWS_ROLE=local\n');
  const r = p.run();
  assert.equal(r.code, 2);
  assert.equal(r.report.board, 'skipped');
  assert.ok(r.report.warnings.some((w) => /board\.json not written — secret self-check/.test(w)));
  assert.equal(p.read('.agent/board.json'), null);
  assert.ok(p.json('.agent/eg-status.json'));
  assert.ok(!fs.readdirSync(path.join(p.R, '.agent')).some((n) => n.includes('.tmp-')));
  // a human-chosen id that merely starts with a key prefix is not key-shaped
  p.write('hub/join.env', 'WS_AGENT_ID=uk-estreso-collab-agent\nWS_ROLE=local\n');
  const r2 = p.run();
  assert.equal(r2.code, 0, JSON.stringify(r2.report.warnings));
  assert.equal(p.json('.agent/board.json').joins[0].agentId, 'uk-estreso-collab-agent');
});

test('secret self-check on the eg-status side: exit 1 and nothing written (board.json and info/exclude included)', () => {
  const p = project();
  if (hasGit) spawnSync('git', ['-C', p.R, 'init', '-q'], { encoding: 'utf8', env: { ...BASE_ENV, GIT_CONFIG_NOSYSTEM: '1', HOME: p.root, USERPROFILE: p.root } });
  p.write('hub/collab.host', 'localhost:7900');
  p.write('hub/join.env', 'WS_AGENT_ID=w1\nWS_ROLE=local\n');                 // a valid board declaration
  p.write('.agent/subscaler.json', { on: true, family: fakeKey('sk') });
  const r = p.run();
  assert.equal(r.code, 1);
  assert.ok(r.report.warnings.some((w) => /eg-status\.json not written — secret self-check hit: key-shaped token/.test(w)));
  assert.equal(p.read('.agent/board.json'), null, 'board.json is not written ahead of a failing eg-status');
  assert.equal(p.read('.agent/eg-status.json'), null);
  assert.ok(!fs.readdirSync(path.join(p.R, '.agent')).some((n) => n.includes('.tmp-')));
  if (hasGit) {
    const excl = path.join(p.R, '.git', 'info', 'exclude');
    assert.ok(!fs.existsSync(excl) || !fs.readFileSync(excl, 'utf8').includes('eg-status.json'), 'exclude not touched before the checks pass');
  }
});

test('a newer eg-status schema is left untouched: exit 1, nothing written', () => {
  const p = fullProject();
  const future = JSON.stringify({ schema: 2, whatever: true }) + '\n';
  p.write('.agent/eg-status.json', future);
  const r = p.run();
  assert.equal(r.code, 1);
  assert.ok(r.report.warnings.some((w) => /schema 2 \(newer than this writer\)/.test(w)));
  assert.equal(p.read('.agent/eg-status.json'), future);
  assert.equal(p.read('.agent/board.json'), null);
});

test('an unreadable seed input reads as invalid with that source, never as unknown', () => {
  const p = project();
  fs.mkdirSync(path.join(p.R, '.agent', 'seed_prompt.md'));            // a folder where the seed file belongs
  const r = p.run();
  assert.equal(r.code, 0, r.stderr);
  const eg = p.json('.agent/eg-status.json');
  assert.deepEqual(validate(EG_SCHEMA, eg), []);
  for (const k of ['edition', 'harnessTier', 'pace']) assert.deepEqual(eg[k], { value: null, basis: 'invalid', source: '.agent/seed_prompt.md' }, k);
  assert.equal(eg.inputs.find((e) => e.path === '.agent/seed_prompt.md').state, 'unreadable');
});

test('head:N reads are bounded: a huge first line is unreadable, not a stall', () => {
  const p = project();
  p.write('AGENTS.md', '<!-- eg-seed: tier=Lite; ' + 'x'.repeat(300 * 1024) + ' -->\n');
  const t0 = Date.now();
  const r = p.run();
  assert.equal(r.code, 0, r.stderr);
  assert.ok(Date.now() - t0 < 10000);
  const eg = p.json('.agent/eg-status.json');
  assert.equal(eg.inputs.find((e) => e.path === 'AGENTS.md').state, 'unreadable');
  assert.equal(eg.harnessTier.basis, 'invalid');
});

test('parseKv stays linear on long whitespace runs', () => {
  const t0 = Date.now();
  W.parseKv(' seed a' + ' '.repeat(200000) + 'b');
  W.parseKv('eg-seed' + ' '.repeat(200000) + ': tier=Lite');
  assert.ok(Date.now() - t0 < 500, 'took ' + (Date.now() - t0) + ' ms');
  assert.deepEqual(W.parseKv('eg-seed: tier=Lite; harness tier: lean; EstreGenesis seed: v2.6.1'), { tier: 'Lite', 'harness tier': 'lean', 'estregenesis seed': 'v2.6.1' });
});

test('secretHits: every branch can fail, and the documented negatives pass', () => {
  const saved = { hostname: os.hostname, userInfo: os.userInfo, homedir: os.homedir };
  try {
    os.hostname = () => 'build-box-77';
    os.userInfo = () => ({ username: 'pat-q' + 'x' });
    os.homedir = () => 'Q:\\people\\patqx';
    const only = (s, free) => W.secretHits(s, free);
    assert.deepEqual(only('a ' + fakeKey('ck') + ' b'), ['key-shaped token']);
    assert.deepEqual(only('x token=abc'), ['credential parameter']);
    assert.deepEqual(only('at D:/work'), ['drive-letter absolute path']);
    // home-path samples are assembled at run time so no such literal sits in the repository
    for (const h of ['Users', 'home']) assert.deepEqual(only('at /' + h + '/q/'), ['home-directory path'], h);
    assert.ok(only('in Q:\\people\\patqx').includes('home directory'));
    assert.deepEqual(only('title build-box-77 board'), ['machine host name']);
    assert.deepEqual(only('owner pat-qx here'), ['user name']);
    // host/user are only looked for in the free-text fields handed in
    assert.deepEqual(only('{"x":"build-box-77"}', ['Proj Board']), []);
    assert.deepEqual(only('{"x":"y"}', ['build-box-77']), ['machine host name']);
    for (const ok of ['desk-1', 'main-agent', 'task-force', 'uk-estreso-collab-agent', 'http://localhost:27878', 'build-box-770', 'pat-qxy']) {
      assert.deepEqual(only(ok), [], ok);
    }
    // a host or user name equal to a fixed vocabulary word never blocks the writer
    os.hostname = () => 'localhost';
    assert.deepEqual(only('http://localhost:27878'), []);
    os.hostname = () => 'Master';
    assert.deepEqual(only('tier Master'), []);
  } finally { Object.assign(os, saved); }
});

test('host name equal to a vocabulary word (localhost, master) still writes both files', () => {
  const saved = os.hostname;
  try {
    for (const h of ['localhost', 'master']) {
      os.hostname = () => h;
      const p = fullProject();
      p.write('AGENTS.md', '<!-- eg-seed: tier=Master; version=v2.7.0 -->\n');
      p.write('.agent/seed_prompt.md', '# none\n');
      const out = W.run(W.parseArgs(['--root', p.R, '--resolver', 'none', '--no-git']));
      assert.equal(out.code, 0, h + ': ' + JSON.stringify(out.report.warnings));
      assert.equal(p.json('.agent/board.json').own.url, 'http://localhost:27999');
      assert.equal(p.json('.agent/eg-status.json').seed.tier, 'Master');
    }
  } finally { os.hostname = saved; }
});

test('the machine user name in a board title skips board.json only (exit 2), previous file kept', () => {
  const saved = os.userInfo;
  try {
    os.userInfo = () => ({ username: 'zed-user' });
    const p = fullProject();
    assert.equal(W.run(W.parseArgs(['--root', p.R, '--no-git'])).code, 0);
    const before = p.read('.agent/board.json');
    p.write('coord/backends.json', { board: 'self', boardTitle: 'zed-user board' });
    p.write('.agent/superscalar.json', { mode: 'off' });
    const out = W.run(W.parseArgs(['--root', p.R, '--no-git']));
    assert.equal(out.code, 2);
    assert.ok(out.report.warnings.some((w) => /secret self-check hit: user name/.test(w)));
    assert.equal(p.read('.agent/board.json'), before);
    assert.equal(p.json('.agent/eg-status.json').toggles.superscalar.value, 'off', 'eg-status still updated');
  } finally { os.userInfo = saved; }
});

test('rewrites replace the file (rename), never write through an existing inode', () => {
  const p = fullProject();
  assert.equal(p.run().code, 0);
  const link = (rel) => { const a = path.join(p.R, ...rel.split('/')); fs.linkSync(a, a + '.link'); return () => fs.readFileSync(a + '.link', 'utf8'); };
  const eg0 = p.read('.agent/eg-status.json');
  const b0 = p.read('.agent/board.json');
  const egLink = link('.agent/eg-status.json');
  const bLink = link('.agent/board.json');
  p.write('.agent/superscalar.json', { mode: 'off' });
  p.write('coord/start-board.ps1', "$env:PORT = '27990'\n$env:WS_PRIMARY_AGENT = 'proj-agent'\n");
  assert.equal(p.run().code, 0);
  assert.notEqual(p.read('.agent/eg-status.json'), eg0);
  assert.notEqual(p.read('.agent/board.json'), b0);
  assert.equal(egLink(), eg0, 'old inode keeps the old content');
  assert.equal(bLink(), b0);
});

test('convergence: inputs changed between write and re-measure are picked up; endless change exits 1', () => {
  const p = fullProject();
  const opt = W.parseArgs(['--root', p.R, '--no-git']);
  const out = W.run(opt, {
    afterWrite: (attempt) => {
      if (attempt !== 1) return;
      p.write('.agent/superscalar.json', { mode: 'always' });
      p.write('coord/start-board.ps1', "$env:PORT = '27991'\n$env:WS_PRIMARY_AGENT = 'proj-agent'\n");
    },
  });
  assert.equal(out.code, 0, JSON.stringify(out.report.warnings));
  assert.equal(out.report.attempts, 2);
  assert.equal(p.json('.agent/eg-status.json').toggles.superscalar.value, 'always');
  assert.equal(p.json('.agent/board.json').own.port, 27991);
  // board evidence alone (no eg-status input) also triggers a re-run
  const out2 = W.run(opt, { afterWrite: (a) => { if (a === 1) p.write('hub/join.env', 'WS_AGENT_ID=proj-agent\nWS_ROLE=collab\n'); } });
  assert.equal(out2.report.attempts, 2);
  assert.equal(p.json('.agent/board.json').joins[0].role, 'collab');
  let n = 0;
  const out3 = W.run(opt, { afterWrite: () => { n++; p.write('.agent/superscalar.json', { mode: n % 2 ? 'off' : 'auto', pad: 'x'.repeat(n) }); } });
  assert.equal(out3.code, 1);
  assert.ok(out3.report.warnings.some((w) => /inputs kept changing/.test(w)));
});

test('start scripts: commented or echoed assignments do not count', () => {
  const p = project();
  p.write('coord/server.cjs', '');
  p.write('coord/state.json', '{}');
  p.write('coord/start.ps1', "# default was $env:PORT = '7878' before\n<# $env:PORT = '1' #>\n$env:PORT = '27999' # not PORT=2\nWrite-Host PORT=3\n");
  p.write('coord/start.sh', '#!/bin/sh\n# PORT=7878\necho PORT=4\ncd coord && PORT=27999 node server.cjs\n');
  p.write('coord/start.cmd', '@echo off\nREM set PORT=5\n:: set PORT=6\nset "PORT=27999"\n');
  const r = p.run();
  assert.equal(r.code, 0, JSON.stringify(r.report.warnings));
  assert.equal(p.json('.agent/board.json').own.port, 27999);
});

test('own url follows a specific WS_BIND interface; wildcard and loopback stay localhost', () => {
  const p = fullProject();
  p.write('coord/start-board.ps1', "$env:PORT = '27999'\n$env:WS_PRIMARY_AGENT = 'proj-agent'\n$env:WS_BIND = '192.0.2.5'\n");
  assert.equal(p.run().code, 0);
  let own = p.json('.agent/board.json').own;
  assert.deepEqual([own.url, own.bind, own.exposed], ['http://192.0.2.5:27999', '192.0.2.5', true]);
  p.write('coord/start-board.ps1', "$env:PORT = '27999'\n$env:WS_PRIMARY_AGENT = 'proj-agent'\n$env:WS_BIND = '0.0.0.0'\n");
  assert.equal(p.run().code, 0);
  own = p.json('.agent/board.json').own;
  assert.deepEqual([own.url, own.bind, own.exposed], ['http://localhost:27999', '0.0.0.0', true]);
});

test('several board folders: the previously named one is kept on later runs without --own-dir', () => {
  const p = project();
  for (const d of ['board', 'archive/board']) {
    p.write(d + '/server.cjs', '');
    p.write(d + '/state.json', '{}');
    p.write(d + '/start.ps1', "$env:PORT = '" + (d === 'board' ? 27001 : 27002) + "'\n");
  }
  const r0 = p.run();
  assert.equal(r0.code, 2);
  assert.ok(r0.report.warnings.some((w) => /several board folders/.test(w)));
  assert.equal(p.run('--own-dir', 'board').code, 0);
  p.write('hub/collab.host', 'hub.example:7878');
  p.write('hub/join.env', 'WS_AGENT_ID=me\nWS_ROLE=peer\n');
  const r = p.run();
  assert.equal(r.code, 0, JSON.stringify(r.report.warnings));
  const b = p.json('.agent/board.json');
  assert.equal(b.own.statePath, 'board/state.json');
  assert.equal(b.joins.length, 1, 'join changes still reach board.json');
});

test('git: files go to info/exclude (tracked .gitignore untouched); a tracked copy is refused', { skip: !hasGit && 'git not installed' }, () => {
  const p = project();
  const git = (...a) => spawnSync('git', ['-C', p.R, ...a], { encoding: 'utf8', env: { ...BASE_ENV, GIT_CONFIG_NOSYSTEM: '1', HOME: p.root, USERPROFILE: p.root } });
  assert.equal(git('init', '-q').status, 0);
  p.write('.gitignore', 'node_modules/\n');
  assert.equal(p.run().code, 0);
  const excl = fs.readFileSync(path.join(p.R, '.git', 'info', 'exclude'), 'utf8');
  assert.ok(excl.includes('/.agent/eg-status.json') && excl.includes('/.agent/board.json'));
  assert.ok(excl.split(/\r?\n/).includes('/.agent/.*.json.tmp-*'), 'temp-file pattern excluded too');
  assert.equal(p.read('.gitignore'), 'node_modules/\n');
  assert.equal(git('check-ignore', '-q', '.agent/eg-status.json').status, 0);
  const before = excl;
  p.run();
  assert.equal(fs.readFileSync(path.join(p.R, '.git', 'info', 'exclude'), 'utf8'), before, 'exclude lines added once');
  // a committed copy: refuse
  fs.writeFileSync(path.join(p.R, '.git', 'info', 'exclude'), '');
  git('add', '-f', '.agent/eg-status.json');
  const r = p.run();
  assert.equal(r.code, 1);
  assert.equal(r.report.git, 'tracked');
});

test('schema check can fail: mutated outputs are rejected', () => {
  const p = fullProject();
  p.run();
  const eg = p.json('.agent/eg-status.json');
  const b = p.json('.agent/board.json');
  const mut = (doc, f) => { const c = JSON.parse(JSON.stringify(doc)); f(c); return c; };
  const egMutants = [
    (c) => { c.harnessTier = { value: 'lean', basis: 'default', source: null }; },       // tier never defaults
    (c) => { c.edition = { value: '2026.08.1', basis: 'unknown', source: null }; },      // unknown with a value
    (c) => { c.toggles.superscalar.source = null; },                                      // marker without source
    (c) => { c.inputs[0].path = '/etc/x'; },                                              // absolute path
    (c) => { c.inputs[1].path = '../x'; },                                                // parent segment
    (c) => { c.seed.language = 'ko'; },                                                   // wrong vocabulary
    (c) => { c.toggles.speculation = { value: 'off', basis: 'resolver', source: '.agent/corporate.json' }; },
    (c) => { delete c.adopted; },
  ];
  for (const f of egMutants) assert.notDeepEqual(validate(EG_SCHEMA, mut(eg, f)), [], f.toString());
  const bMutants = [
    (c) => { c.joins[0].role = 'main'; },                                                 // writer-closed role set
    (c) => { c.joins[0].url = 'http://hub.example:7878/?key=x'; },                        // query in origin
    (c) => { c.own.statePath = 'C:/x/state.json'; },
    (c) => { c.kind = 'other'; },
    (c) => { delete c.own.port; },
  ];
  for (const f of bMutants) assert.notDeepEqual(validate(BOARD_SCHEMA, mut(b, f)), [], f.toString());
});
