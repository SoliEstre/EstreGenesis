#!/usr/bin/env node
// inbox-status.test.cjs — behaviour tests for the read-only inbox-status CLI (run: node --test inbox-status.test.cjs).
//
// Every case builds a throw-away bridge folder under the OS temp dir and spawns the real CLI the way an
// external reader would. The parity case also spawns the real pre-send-probe.cjs on the same fixture in
// pre-send mode (which neither writes the cursor nor spawns a watcher) and requires both to name the same
// lines — the CLI must reuse the probe's classification, not approximate it.
// INBOX_STATUS_UNDER_TEST runs the suite against another copy of the CLI (an older revision, a mutated
// copy) — a new test must fail there before it can pass here.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const CLI = process.env.INBOX_STATUS_UNDER_TEST || path.join(__dirname, 'inbox-status.cjs');
const PROBE = path.join(__dirname, 'pre-send-probe.cjs');
const SELF = 'agent-self';
const SENTINEL = 'BODY-SENTINEL-must-not-leak';
const FAKE_KEY = 'ck-' + 'abcdef0123456789abcdef';

const made = [];
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });
function tmp() { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-status-')); made.push(d); return d; }

// env the CLI or the probe could pick up from the runner's shell — cut it so each case states its inputs.
function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of ['INBOX_PATH', 'CURSOR_FILE_PATH', 'AGENT_SESSIONS_PATH', 'SELF_AGENT_ID', 'CONSTELLATION_AGENT_ID',
    'LAST_SURFACED_CURSOR', 'CLAUDE_PROJECT_DIR', 'CLAUDE_CODE_SESSION_ID', 'WATCHER_SCRIPT', 'PROBE_RUNAWAY_BYTES']) delete env[k];
  return Object.assign(env, extra);
}
// stdin stays an OPEN pipe that is never written or closed — a CLI that reads fd 0 hangs here and the
// timeout fails the case.
function run(args, { env = {}, cwd, script = CLI, timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { cwd: cwd || os.tmpdir(), env: cleanEnv(env), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const t = setTimeout(() => { child.kill(); reject(new Error('timed out — is it waiting on stdin? stderr=' + err)); }, timeoutMs);
    child.on('close', (code) => { clearTimeout(t); resolve({ code, out, err }); });
  });
}
async function runJson(args, opts) {
  const r = await run(['--json', ...args], opts);
  let j; try { j = JSON.parse(r.out); } catch (e) { throw new Error('stdout is not JSON: ' + r.out.slice(0, 300) + ' / ' + r.err.slice(0, 300)); }
  return Object.assign(r, { j });
}
const line = (o) => JSON.stringify(o) + '\n';
const inbound = (msg, t = Date.UTC(2026, 0, 2, 3, 4, 5)) => line({ t, ev: 'inbound', msg });
// snapshot of every file (name → bytes + mtime) so a case can assert the CLI wrote nothing
function snapshot(dir) {
  const s = {};
  for (const n of fs.readdirSync(dir)) { const p = path.join(dir, n); const st = fs.statSync(p); if (st.isFile()) s[n] = { sha: crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'), m: st.mtimeMs }; }
  return s;
}

// A fixture whose lines exercise every branch of the classification block.
function mixedInbox() {
  return [
    inbound({ type: 'CUSTOM', name: 'Report', agentId: 'peer-a', targetAgentId: SELF, value: { text: SENTINEL, key: FAKE_KEY } }),           // 1 listed
    line({ t: 1, ev: 'sent', name: 'Report', msgId: 'm1' }),                                                                                // 2 own echo
    '\n',                                                                                                                                    // (blank — not a line)
    inbound({ type: 'CUSTOM', name: 'CUSTOM', agentId: 'peer-b', value: { name: 'Delegate', text: SENTINEL } }),                          // 3 double envelope
    inbound({ type: 'CUSTOM', name: 'Handshake', agentId: 'peer-c', targetAgentId: SELF, value: { text: SENTINEL } }),                    // 4 addressed, unknown name
    inbound({ type: 'CUSTOM', name: 'Handshake', agentId: 'peer-c', targetAgentId: 'someone-else', value: {} }),                          // 5 not addressed
    inbound({ type: 'CUSTOM', name: 'AckProcessed', agentId: 'peer-d', targetAgentId: SELF, value: { ackFor: 'x', tier: 'commitment' } }), // 6 transport ack
    inbound({ type: 'CUSTOM', name: 'Ack', agentId: 'peer-d', targetAgentId: SELF, value: { ackFor: 'x', note: SENTINEL } }),             // 7 ack with body
    inbound({ type: 'CUSTOM', name: 'OnboardAck', agentId: 'srv', targetAgentId: SELF, value: { guide: SENTINEL } }),                     // 8 excluded name
    inbound({ type: 'TEXT_MESSAGE_CONTENT', agentId: 'peer-e', targetAgentId: SELF, delta: SENTINEL }),                                   // 9 excluded type prefix
    '{not json\n',                                                                                                                           // 10 unparseable
    line({ at: '2026-01-02T03:04:05.000Z', name: 'AgentText', value: { agentId: 'peer-f', text: SENTINEL }, source: 'agent' }),           // 11 flat (local-bridge) shape
    '\r\n',                                                                                                                                  // 12 a lone CR counts as a line (filter(Boolean))
    inbound({ type: 'CUSTOM', name: 'RelayUnreachable', source: 'server', targetAgentId: SELF, value: { msgId: 'm1' } }),                 // 13 listed, no sender
  ].join('');
}

test('parity: names exactly the lines pre-send-probe surfaces, with the same 1-based line numbers', async () => {
  const d = tmp();
  const inbox = path.join(d, 'inbox.log'), cur = path.join(d, '.last-surfaced-cursor');
  fs.writeFileSync(inbox, mixedInbox());
  fs.writeFileSync(cur, '0');
  const { j, code } = await runJson(['--inbox', inbox, '--cursor-file', cur, '--self-agent-id', SELF, '--agent-sessions', path.join(d, 'none.json')]);
  assert.equal(code, 2);
  assert.equal(j.status, 'unread');
  const ch = j.channels[0];
  const mine = ch.unreadMeaningful.map((m) => m.idx + ':' + m.name);

  const before = snapshot(d);
  const p = await run([], { script: PROBE, cwd: d, env: { INBOX_PATH: inbox, CURSOR_FILE_PATH: cur, SELF_AGENT_ID: SELF, CLAUDE_CODE_SESSION_ID: 'parity', AGENT_SESSIONS_PATH: path.join(d, 'none.json') } });
  assert.equal(p.code, 2, 'probe should see meaningful inbound: ' + p.err);
  assert.deepEqual(snapshot(d), before, 'pre-send mode must not touch the fixture (sanity of the oracle)');
  const theirs = [...p.err.matchAll(/^\s+- line (\d+) (\S+):/gm)].map((m) => m[1] + ':' + m[2]);
  assert.ok(theirs.length >= 4, 'the oracle surfaced lines: ' + theirs.join(','));
  assert.deepEqual(mine, theirs);
  // and the line units: 14 segments, 1 empty → 13 non-empty lines (the lone CR counts)
  assert.equal(ch.total, 13);
});

test('items carry names, senders, times and line numbers — never bodies or key values', async () => {
  const d = tmp();
  const inbox = path.join(d, 'inbox.log'), cur = path.join(d, '.last-surfaced-cursor');
  fs.writeFileSync(inbox, mixedInbox());
  fs.writeFileSync(cur, '0');
  const r = await runJson(['--inbox', inbox, '--cursor-file', cur, '--self-agent-id', SELF]);
  assert.ok(!r.out.includes(SENTINEL), 'a body leaked into stdout');
  assert.ok(!r.out.includes(FAKE_KEY), 'a key value leaked into stdout');
  const items = r.j.channels[0].unreadMeaningful;
  const report = items.find((m) => m.name === 'Report');
  assert.deepEqual(Object.keys(report).sort(), ['at', 'from', 'idx', 'name', 'source', 'why']);
  assert.equal(report.from, 'peer-a');
  assert.equal(report.at, '2026-01-02T03:04:05.000Z');
  assert.equal(items.find((m) => m.name === 'AgentText').from, 'peer-f', 'flat AgentText sender comes from value.agentId');
  assert.equal(items.find((m) => m.name === 'RelayUnreachable').source, 'server');
  // human output is body-free too
  const h = await run(['--inbox', inbox, '--cursor-file', cur, '--self-agent-id', SELF]);
  assert.ok(!h.out.includes(SENTINEL) && !h.out.includes(FAKE_KEY));
});

test('clean: cursor at the tail → exit 0 and status clean; the cursor and every file stay untouched', async () => {
  const d = tmp();
  const inbox = path.join(d, 'inbox.log'), cur = path.join(d, '.last-surfaced-cursor');
  fs.writeFileSync(inbox, mixedInbox());
  fs.writeFileSync(cur, '13');
  const before = snapshot(d);
  const { j, code } = await runJson(['--dir', d, '--self-agent-id', SELF]);
  assert.equal(code, 0);
  assert.equal(j.status, 'clean');
  assert.equal(j.exitCode, 0);
  assert.equal(j.channels[0].unreadMeaningfulCount, 0);
  assert.deepEqual(snapshot(d), before, 'the CLI must not write anything');
  assert.equal(fs.readdirSync(d).length, 2, 'no new files');
});

test('cursor moves only the window: items before the cursor are not reported', async () => {
  const d = tmp();
  const inbox = path.join(d, 'inbox.log'), cur = path.join(d, '.last-surfaced-cursor');
  fs.writeFileSync(inbox, mixedInbox());
  fs.writeFileSync(cur, '7');
  const { j } = await runJson(['--inbox', inbox, '--cursor-file', cur, '--self-agent-id', SELF]);
  assert.ok(j.channels[0].unreadMeaningful.every((m) => m.idx > 7));
  assert.equal(j.channels[0].newLines, 6);
});

test('without a self identity the addressed branch is off and the mode says so', async () => {
  const d = tmp();
  const inbox = path.join(d, 'inbox.log'), cur = path.join(d, '.last-surfaced-cursor');
  fs.writeFileSync(inbox, mixedInbox());
  fs.writeFileSync(cur, '0');
  const { j, err } = await runJson(['--inbox', inbox, '--cursor-file', cur]);
  const ch = j.channels[0];
  assert.equal(ch.classifierMode, 'listed-only');
  assert.equal(ch.selfAgentId, null);
  assert.ok(!ch.unreadMeaningful.some((m) => m.name === 'Handshake'), 'addressed-only names need an identity');
  assert.ok(ch.unreadMeaningful.some((m) => m.name === 'Report'));
  assert.equal(err, '', 'the classifier note is reported as a field, not printed');
});

test('rotation: cursor beyond the line count → rotatedSuspect, status unknown, exit 3 — not clean', async () => {
  const d = tmp();
  const inbox = path.join(d, 'inbox.log'), cur = path.join(d, '.last-surfaced-cursor');
  fs.writeFileSync(inbox, mixedInbox());
  fs.writeFileSync(cur, '5000');
  const { j, code } = await runJson(['--dir', d, '--self-agent-id', SELF]);
  assert.equal(code, 3);
  assert.equal(j.status, 'unknown');
  const ch = j.channels[0];
  assert.equal(ch.rotatedSuspect, true);
  assert.equal(ch.reason, 'rotated-suspect');
  assert.equal(ch.unreadMeaningful, null);
  assert.equal(ch.total, 13);
});

test('no consumer cursor / unparseable cursor / missing inbox → unknown with a reason', async () => {
  const d = tmp();
  const inbox = path.join(d, 'inbox.log');
  fs.writeFileSync(inbox, mixedInbox());
  let r = await runJson(['--dir', d]);
  assert.equal(r.code, 3);
  assert.equal(r.j.channels[0].reason, 'no-consumer-cursor');
  assert.equal(r.j.channels[0].total, 13, 'the line count is still reported');

  fs.writeFileSync(path.join(d, '.last-surfaced-cursor'), 'twelve');
  r = await runJson(['--dir', d]);
  assert.equal(r.code, 3);
  assert.equal(r.j.channels[0].reason, 'cursor-unparseable');

  r = await runJson(['--inbox', path.join(d, 'gone.log'), '--cursor-file', path.join(d, '.last-surfaced-cursor')]);
  assert.equal(r.code, 3);
  assert.equal(r.j.channels[0].reason, 'inbox-missing');
});

test('ownership: an ownerless inbox in an active registry is skipped (exit 4, never counted as unread)', async () => {
  const d = tmp();
  const inbox = path.join(d, 'peer-x-inbox.log'), cur = path.join(d, '.last-surfaced-cursor');
  fs.writeFileSync(inbox, mixedInbox());
  fs.writeFileSync(cur, '0');
  fs.writeFileSync(path.join(d, '.agent-sessions.json'), JSON.stringify({ workers: { 'sess-main': { role: 'main', ownInboxes: [path.join(d, 'other.log')] } } }));
  const { j, code } = await runJson(['--dir', d]);
  assert.equal(code, 4);
  assert.equal(j.status, 'skipped');
  const ch = j.channels[0];
  assert.equal(ch.ownership, 'ownerless');
  assert.equal(ch.owner, null);
  assert.equal(ch.unreadMeaningful, null);
  assert.equal(ch.unreadMeaningfulCount, null);
  assert.equal(ch.total, 13);
  assert.equal(j.summary.unreadMeaningful, 0);
});

test('ownership: owned inbox is counted with owner{sessionId,role}; --session routes like the probe', async () => {
  const d = tmp();
  const inbox = path.join(d, 'inbox.log'), cur = path.join(d, '.last-surfaced-cursor');
  fs.writeFileSync(inbox, mixedInbox());
  fs.writeFileSync(cur, '0');
  // the probe resolves an inbox claimed twice to the later entry; registered with a different case on purpose
  const claimed = process.platform === 'win32' ? inbox.toUpperCase() : inbox;
  fs.writeFileSync(path.join(d, '.agent-sessions.json'), JSON.stringify({ workers: {
    'sess-old': { role: 'main', ownInboxes: [inbox] },
    'sess-new': { role: 'worker', ownInboxes: [claimed], registeredAt: '2026-01-01T00:00:00.000Z' },
  } }));
  let r = await runJson(['--dir', d, '--self-agent-id', SELF]);
  assert.equal(r.code, 2);
  assert.deepEqual(r.j.channels[0].owner, { sessionId: 'sess-new', role: 'worker', registeredAt: '2026-01-01T00:00:00.000Z' });
  assert.equal(r.j.channels[0].registry.state, 'active');

  r = await runJson(['--dir', d, '--session', 'sess-old']);
  assert.equal(r.code, 4);
  assert.equal(r.j.channels[0].reason, 'other-owner');

  r = await runJson(['--dir', d, '--session', 'sess-unknown']);
  assert.equal(r.code, 4);
  assert.equal(r.j.channels[0].reason, 'session-not-registered');

  r = await runJson(['--dir', d, '--session', 'sess-new', '--self-agent-id', SELF]);
  assert.equal(r.code, 2);
});

test('no registry at all → ownership no-registry and the channel is counted (the probe processes it for any session)', async () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'inbox.log'), mixedInbox());
  fs.writeFileSync(path.join(d, '.last-surfaced-cursor'), '0');
  const { j } = await runJson(['--dir', d, '--agent-sessions', path.join(d, 'absent.json')]);
  assert.equal(j.channels[0].ownership, 'no-registry');
  assert.equal(j.channels[0].status, 'unread');
});

test('discovery: join-collab / join-local / local-bridge names, outbox cursors, undelivered, pid files', async () => {
  const d = tmp();
  // join-collab
  fs.writeFileSync(path.join(d, 'alpha-inbox.log'), inbound({ type: 'CUSTOM', name: 'Report', agentId: 'p', targetAgentId: 'alpha', value: {} }));
  fs.writeFileSync(path.join(d, 'alpha-outbox.jsonl'), line({ name: 'Report' }) + line({ name: 'Report' }) + line({ name: 'Report' }));
  fs.writeFileSync(path.join(d, 'alpha-outbox.jsonl.cursor'), '1');
  fs.writeFileSync(path.join(d, 'alpha-undelivered.jsonl'), line({ a: 1 }) + line({ a: 2 }));
  fs.writeFileSync(path.join(d, '.join-collab.alpha.host_7878_ws.pid'), '1');
  // join-local with its own surfaced cursor
  fs.writeFileSync(path.join(d, 'local-beta.log'), inbound({ type: 'CUSTOM', name: 'Delegate', agentId: 'main', targetAgentId: 'beta', value: {} }));
  fs.writeFileSync(path.join(d, 'local-beta-outbox.jsonl'), line({ name: 'WorkerReport' }));
  fs.writeFileSync(path.join(d, '.local-beta-surfaced-cursor'), '0');
  fs.writeFileSync(path.join(d, '.join-local.beta.pid'), '1');
  // a .last-surfaced-cursor with two inboxes and no inbox.log is ambiguous → reported, not attached
  fs.writeFileSync(path.join(d, '.last-surfaced-cursor'), '0');
  const { j } = await runJson(['--dir', d]);
  const by = Object.fromEntries(j.channels.map((c) => [c.bridge.kind, c]));
  assert.equal(by['join-collab'].agentId, 'alpha');
  assert.equal(by['join-collab'].selfAgentId, 'alpha', 'the bridge identity drives the addressed branch');
  assert.equal(by['join-collab'].outboxTotal, 3);
  assert.equal(by['join-collab'].outboxCursorValue, 1);
  assert.equal(by['join-collab'].outboxPending, 2);
  assert.equal(by['join-collab'].undeliveredCount, 2);
  assert.deepEqual(by['join-collab'].bridge.boardTags, ['host_7878_ws']);
  assert.equal(by['join-collab'].status, 'unknown', 'no consumer cursor of its own');
  assert.equal(by['join-local'].agentId, 'beta');
  assert.equal(by['join-local'].consumer, '.local-beta-surfaced-cursor');
  assert.equal(by['join-local'].status, 'unread');
  assert.equal(by['join-local'].outboxPending, 1, 'a missing outbox cursor drains from 0');
  assert.equal(by['join-local'].outboxCursorValue, null);
  assert.equal(j.dirs[0].unattachedCursors.length, 1);
  assert.match(j.dirs[0].unattachedCursors[0].why, /^ambiguous/);

  // local-bridge: outbound cursor lives in process memory
  const e = tmp();
  fs.writeFileSync(path.join(e, 'inbox.jsonl'), line({ at: '2026-01-02T00:00:00Z', name: 'UserPrompt', value: {}, source: 'board' }));
  fs.writeFileSync(path.join(e, 'outbox.jsonl'), line({ name: 'Report' }));
  fs.writeFileSync(path.join(e, '.gamma-bridge.lock'), '1');
  fs.writeFileSync(path.join(e, '.last-surfaced-cursor'), '0');
  const r2 = await runJson(['--dir', e]);
  const lb = r2.j.channels[0];
  assert.equal(lb.bridge.kind, 'local-bridge');
  assert.equal(lb.agentId, 'gamma');
  assert.equal(lb.outboxCursor, 'memory');
  assert.equal(lb.outboxPending, null);
  assert.equal(lb.consumer, '.last-surfaced-cursor', 'the sole inbox takes the folder cursor');
  assert.equal(lb.unreadMeaningful[0].name, 'UserPrompt');
});

test('env form (INBOX_PATH / CURSOR_FILE_PATH / SELF_AGENT_ID) matches the flag form; --no-env ignores it', async () => {
  const d = tmp();
  const inbox = path.join(d, 'inbox.log'), cur = path.join(d, '.last-surfaced-cursor');
  fs.writeFileSync(inbox, mixedInbox());
  fs.writeFileSync(cur, '0');
  const a = await runJson([], { env: { INBOX_PATH: inbox, CURSOR_FILE_PATH: cur, SELF_AGENT_ID: SELF } });
  const b = await runJson(['--inbox', inbox, '--cursor-file', cur, '--self-agent-id', SELF]);
  assert.deepEqual(a.j.channels[0].unreadMeaningful, b.j.channels[0].unreadMeaningful);
  assert.equal(a.j.channels[0].selfAgentIdSource, 'env');
  const c = await runJson(['--no-env'], { env: { INBOX_PATH: inbox, CURSOR_FILE_PATH: cur } });
  assert.equal(c.code, 1, 'with env ignored there is no channel → usage error');
  assert.equal(c.j.status, 'error');
});

test('large file: streamed in chunks with lines straddling chunk edges; counts and line numbers stay exact', async () => {
  const d = tmp();
  const inbox = path.join(d, 'inbox.log'), cur = path.join(d, '.last-surfaced-cursor');
  const parts = [];
  const filler = '가'.repeat(37);   // multibyte, so a chunk edge can fall inside a character
  for (let i = 0; i < 40000; i++) parts.push(line({ t: i, ev: 'inbound', msg: { type: 'CUSTOM', name: 'Heartbeat', value: { f: filler, i } } }));
  parts.push(inbound({ type: 'CUSTOM', name: 'Report', agentId: 'late', targetAgentId: SELF, value: { f: filler } }));
  parts.push(line({ t: 1, ev: 'inbound', msg: { type: 'CUSTOM', name: 'Proposal', agentId: 'tail', value: {} } }).trimEnd());   // no trailing newline
  const text = parts.join('');
  fs.writeFileSync(inbox, text);
  assert.ok(fs.statSync(inbox).size > 3 * (1 << 20), 'fixture spans several read chunks');
  const expectTotal = text.split('\n').filter(Boolean).length;
  fs.writeFileSync(cur, String(expectTotal - 5));
  const { j } = await runJson(['--inbox', inbox, '--cursor-file', cur, '--self-agent-id', SELF]);
  const ch = j.channels[0];
  assert.equal(ch.total, expectTotal);
  assert.deepEqual(ch.unreadMeaningful.map((m) => m.idx + ':' + m.name), [(expectTotal - 1) + ':Report', expectTotal + ':Proposal']);
});

test('--max-items caps the list but not the count', async () => {
  const d = tmp();
  const inbox = path.join(d, 'inbox.log'), cur = path.join(d, '.last-surfaced-cursor');
  fs.writeFileSync(inbox, Array.from({ length: 7 }, () => inbound({ type: 'CUSTOM', name: 'Report', agentId: 'p', value: {} })).join(''));
  fs.writeFileSync(cur, '0');
  const { j } = await runJson(['--dir', d, '--max-items', '3']);
  assert.equal(j.channels[0].unreadMeaningful.length, 3);
  assert.equal(j.channels[0].unreadMeaningfulCount, 7);
  assert.equal(j.channels[0].truncated, true);
});

test('classifier: reads the probe block byte-for-byte (reported sha256 = the parity span) and has no copy of it', async () => {
  const src = fs.readFileSync(PROBE, 'utf8');
  const a = src.indexOf('// ── §13.16.9 CLASSIFY BEGIN'), b = src.indexOf('// ── §13.16.9 CLASSIFY END');
  const expected = crypto.createHash('sha256').update(src.slice(a, b).replace(/\r\n/g, '\n'), 'utf8').digest('hex');
  const d = tmp();
  fs.writeFileSync(path.join(d, 'inbox.log'), '');
  fs.writeFileSync(path.join(d, '.last-surfaced-cursor'), '0');
  const { j, code } = await runJson(['--dir', d]);
  assert.equal(code, 0, 'an empty inbox at cursor 0 is clean');
  assert.equal(j.classifier.ok, true);
  assert.equal(j.classifier.blockSha256, expected);
  assert.ok(j.classifier.allowlistSize > 20);
  const cli = fs.readFileSync(CLI, 'utf8');
  assert.ok(!/function classifyMeaningful/.test(cli), 'the CLI must load the block, not carry its own copy');
});

test('classifier unavailable → unknown (exit 3), never clean', async () => {
  const d = tmp();
  const bogus = path.join(d, 'not-a-probe.cjs');
  fs.writeFileSync(bogus, '// nothing here\n');
  fs.writeFileSync(path.join(d, 'inbox.log'), mixedInbox());
  fs.writeFileSync(path.join(d, '.last-surfaced-cursor'), '0');
  const { j, code } = await runJson(['--dir', d, '--classifier', bogus]);
  assert.equal(code, 3);
  assert.equal(j.classifier.ok, false);
  assert.equal(j.channels[0].reason, 'classifier-unavailable');
});

test('usage errors exit 1 with status error', async () => {
  let r = await runJson(['--bogus']);
  assert.equal(r.code, 1);
  assert.equal(r.j.status, 'error');
  r = await runJson(['--dir', tmp()]);
  assert.equal(r.code, 1, 'an empty folder declares no channel');
  r = await runJson(['--cursor-file', 'x']);
  assert.equal(r.code, 1);
});

// ── review fixes ────────────────────────────────────────────────────────────

test('classifierSha256 covers the ALLOWLIST outside the block: an allowlist-only change moves it (and the verdict), blockSha256 stays', async () => {
  const d = tmp();
  const src = fs.readFileSync(PROBE, 'utf8');
  const a = src.indexOf('const ALLOWLIST = new Set(['), b = src.indexOf('\n]);', a);
  const mutated = src.slice(0, a) + src.slice(a, b).replace("'Report',", "'Reportz',") + src.slice(b);
  assert.notEqual(mutated, src, 'the fixture actually changed the allowlist');
  const copy = path.join(d, 'probe-copy.cjs');
  fs.writeFileSync(copy, mutated);
  fs.writeFileSync(path.join(d, 'inbox.log'), inbound({ type: 'CUSTOM', name: 'Report', agentId: 'p', value: {} }));
  fs.writeFileSync(path.join(d, '.last-surfaced-cursor'), '0');
  const orig = await runJson(['--dir', d]);
  const mut = await runJson(['--dir', d, '--classifier', copy]);
  assert.equal(orig.j.status, 'unread');
  assert.equal(mut.j.status, 'clean', 'the allowlist change flips the verdict');
  assert.equal(mut.j.classifier.blockSha256, orig.j.classifier.blockSha256, 'the parity span did not change');
  assert.match(orig.j.classifier.classifierSha256, /^[0-9a-f]{64}$/);
  assert.notEqual(mut.j.classifier.classifierSha256, orig.j.classifier.classifierSha256, 'the evaluated-code hash must move');
});

test('--classifier code may require only crypto — a file that reaches for fs is refused and never runs its side effect', async () => {
  const d = tmp();
  const marker = path.join(d, 'side-effect.txt');
  const evil = path.join(d, 'evil.cjs');
  fs.writeFileSync(evil, [
    'const ALLOWLIST = new Set([', "  'Report',", ']);',
    '// ── §13.16.9 CLASSIFY BEGIN',
    `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x');`,
    'function classifyMeaningful() { return null; }',
    'function redactSecrets(s) { return s; }',
    '// ── §13.16.9 CLASSIFY END', '',
  ].join('\n'));
  fs.writeFileSync(path.join(d, 'inbox.log'), inbound({ type: 'CUSTOM', name: 'Report', agentId: 'p', value: {} }));
  fs.writeFileSync(path.join(d, '.last-surfaced-cursor'), '0');
  const { j, code } = await runJson(['--dir', d, '--classifier', evil]);
  assert.equal(fs.existsSync(marker), false, 'the classifier must not reach fs');
  assert.equal(j.classifier.ok, false);
  assert.match(j.classifier.error, /may not require fs/);
  assert.equal(code, 3);
});

test('a line over the parse cap after the cursor → unknown:oversized-line (exit 3), not clean; a meaningful line beside it still wins as unread', async () => {
  const d = tmp();
  const inbox = path.join(d, 'inbox.log'), cur = path.join(d, '.last-surfaced-cursor');
  const big = inbound({ type: 'CUSTOM', name: 'Report', agentId: 'p', value: { pad: 'x'.repeat(17 * 1024 * 1024) } });
  fs.writeFileSync(inbox, big);
  fs.writeFileSync(cur, '0');
  let r = await runJson(['--dir', d]);
  assert.equal(r.code, 3);
  assert.equal(r.j.channels[0].status, 'unknown');
  assert.equal(r.j.channels[0].reason, 'oversized-line');
  assert.equal(r.j.channels[0].oversizedLines, 1);
  fs.appendFileSync(inbox, inbound({ type: 'CUSTOM', name: 'Report', agentId: 'q', value: {} }));
  r = await runJson(['--dir', d]);
  assert.equal(r.code, 2);
  assert.equal(r.j.channels[0].unreadMeaningfulCount, 1);
});

// hold an exclusive lock on a file from another process (win32: FileShare.None; posix: mode 000 when not root)
async function lockFile(file) {
  if (process.platform === 'win32') {
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `$f=[System.IO.File]::Open($env:LOCK_TARGET,'Open','Read','None'); [Console]::Out.WriteLine('locked'); [Console]::Out.Flush(); Start-Sleep -Seconds 60; $f.Close()`],
      { env: { ...process.env, LOCK_TARGET: file }, stdio: ['ignore', 'pipe', 'pipe'] });
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('lock helper did not start')), 20000);
      ps.stdout.on('data', (b) => { if (String(b).includes('locked')) { clearTimeout(t); res(); } });
      ps.on('exit', () => { clearTimeout(t); rej(new Error('lock helper exited')); });
    });
    return () => { ps.removeAllListeners('exit'); ps.kill(); };
  }
  if (typeof process.getuid === 'function' && process.getuid() === 0) return null;
  fs.chmodSync(file, 0o000);
  return () => fs.chmodSync(file, 0o644);
}

test('an inbox that exists but cannot be opened → that channel is unknown:inbox-unreadable; the run still reports every channel as JSON', async () => {
  const d = tmp();
  const locked = path.join(d, 'alpha-inbox.log');
  fs.writeFileSync(locked, inbound({ type: 'CUSTOM', name: 'Report', agentId: 'p', value: {} }));
  fs.writeFileSync(path.join(d, '.alpha-inbox-surfaced-cursor'), '0');
  fs.writeFileSync(path.join(d, 'local-beta.log'), inbound({ type: 'CUSTOM', name: 'Heartbeat', agentId: 'p', value: {} }));
  fs.writeFileSync(path.join(d, '.local-beta-surfaced-cursor'), '0');
  const release = await lockFile(locked);
  if (!release) return;   // root on posix: no way to make a readable-by-stat file unopenable
  let r;
  try { r = await runJson(['--dir', d]); } finally { release(); }
  assert.equal(r.code, 3, 'stderr=' + r.err);
  const by = Object.fromEntries(r.j.channels.map((c) => [c.bridge.kind, c]));
  assert.equal(by['join-collab'].status, 'unknown');
  assert.equal(by['join-collab'].reason, 'inbox-unreadable');
  assert.ok(by['join-collab'].inboxError);
  assert.equal(by['join-local'].status, 'clean', 'the other channel is still evaluated');
});

test('top-level precedence across channels: unread+unknown → 2, unknown+clean → 3, clean+skipped → 0, skipped only → 4', async () => {
  const report = inbound({ type: 'CUSTOM', name: 'Report', agentId: 'p', value: {} });
  const setup = (spec) => {
    const d = tmp();
    const owned = [];
    for (const [id, st] of Object.entries(spec)) {
      const ib = path.join(d, `${id}-inbox.log`);
      fs.writeFileSync(ib, report);
      if (st !== 'unknown') fs.writeFileSync(path.join(d, `.${id}-inbox-surfaced-cursor`), st === 'unread' ? '0' : '1');
      if (st !== 'skipped') owned.push(ib);
    }
    fs.writeFileSync(path.join(d, '.agent-sessions.json'), JSON.stringify({ workers: { s1: { role: 'main', ownInboxes: owned.length ? owned : [path.join(d, 'none.log')] } } }));
    return d;
  };
  const expect = async (spec, code, status) => {
    const r = await runJson(['--dir', setup(spec)]);
    assert.deepEqual(r.j.channels.map((c) => c.status).sort(), Object.values(spec).sort(), 'per-channel fixture');
    assert.equal(r.j.status, status, JSON.stringify(spec));
    assert.equal(r.code, code, JSON.stringify(spec));
  };
  await expect({ a: 'unread', b: 'unknown' }, 2, 'unread');
  await expect({ a: 'unknown', b: 'clean' }, 3, 'unknown');
  await expect({ a: 'clean', b: 'skipped' }, 0, 'clean');
  await expect({ a: 'skipped', b: 'skipped' }, 4, 'skipped');
});

test('an unreadable --dir makes the run unknown (exit 3) even when another folder is clean, and the human output names it', async () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'inbox.log'), '');
  fs.writeFileSync(path.join(d, '.last-surfaced-cursor'), '0');
  const gone = path.join(d, 'no-such-folder');
  const r = await runJson(['--dir', d, '--dir', gone]);
  assert.equal(r.j.channels[0].status, 'clean');
  assert.equal(r.j.summary.dirErrors, 1);
  assert.equal(r.j.status, 'unknown');
  assert.equal(r.code, 3);
  const h = await run(['--dir', d, '--dir', gone]);
  assert.equal(h.code, 3);
  assert.ok(h.out.includes('no-such-folder') && h.out.includes('dir-unreadable'), h.out);
});

test('a sole --dir that cannot be read is unknown (exit 3), not a usage error; a readable folder with no inbox stays exit 1', async () => {
  const d = tmp();
  const gone = path.join(d, 'no-such-folder');
  const r = await runJson(['--dir', gone]);
  assert.equal(r.j.status, 'unknown');
  assert.equal(r.code, 3);
  assert.equal(r.j.summary.dirErrors, 1);
  assert.equal(r.j.dirs[0].error, 'dir-unreadable');
  const h = await run(['--dir', gone]);
  assert.equal(h.code, 3);
  assert.ok(h.out.includes('UNKNOWN') && h.out.includes('dir-unreadable'), h.out);
  const empty = await runJson(['--dir', d]);
  assert.equal(empty.j.status, 'error');
  assert.equal(empty.code, 1);
});

test('LAST_SURFACED_CURSOR never beats an explicit --cursor-file; it still applies to the hook env form, like the probe', async () => {
  const d = tmp();
  const inbox = path.join(d, 'inbox.log'), cur = path.join(d, 'cur');
  const report = inbound({ type: 'CUSTOM', name: 'Report', agentId: 'p', value: {} });
  fs.writeFileSync(inbox, report + report);
  fs.writeFileSync(cur, '2');
  let r = await runJson(['--inbox', inbox, '--cursor-file', cur], { env: { LAST_SURFACED_CURSOR: '0' } });
  assert.equal(r.j.channels[0].cursor, 2);
  assert.equal(r.j.channels[0].cursorSource, 'file');
  assert.equal(r.code, 0);
  // env form (INBOX_PATH + CURSOR_FILE_PATH + LAST_SURFACED_CURSOR): the probe lets the env value win, so do we
  r = await runJson([], { env: { INBOX_PATH: inbox, CURSOR_FILE_PATH: cur, LAST_SURFACED_CURSOR: '0' } });
  assert.equal(r.j.channels[0].cursorSource, 'env:LAST_SURFACED_CURSOR');
  assert.equal(r.code, 2);
  // INBOX_PATH from env but the cursor file given as a flag → the flag wins
  r = await runJson(['--cursor-file', cur], { env: { INBOX_PATH: inbox, LAST_SURFACED_CURSOR: '0' } });
  assert.equal(r.j.channels[0].cursorSource, 'file');
  assert.equal(r.code, 0);
});

test('identity: a flag-declared channel uses its own file-name agentId ahead of an inherited SELF_AGENT_ID', async () => {
  const d = tmp();
  const inbox = path.join(d, 'peer-x-inbox.log'), cur = path.join(d, 'cur');
  fs.writeFileSync(inbox, inbound({ type: 'CUSTOM', name: 'Handshake', agentId: 'p', targetAgentId: 'peer-x', value: {} }));
  fs.writeFileSync(cur, '0');
  const r = await runJson(['--inbox', inbox, '--cursor-file', cur], { env: { SELF_AGENT_ID: 'someone-else' } });
  assert.equal(r.j.channels[0].selfAgentId, 'peer-x');
  assert.equal(r.j.channels[0].selfAgentIdSource, 'file-name');
  assert.equal(r.code, 2, 'addressed to the channel owner');
});

test('--inbox without --cursor-file over a --dir that holds the same inbox merges into the discovered channel instead of adding a cursorless one', async () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'inbox.log'), inbound({ type: 'CUSTOM', name: 'Heartbeat', agentId: 'p', value: {} }));
  fs.writeFileSync(path.join(d, '.last-surfaced-cursor'), '1');
  const r = await runJson(['--dir', d, '--inbox', path.join(d, 'inbox.log'), '--agent-id', 'me']);
  assert.equal(r.j.channels.length, 1, r.j.channels.map((c) => c.status + ':' + c.reason).join(' | '));
  assert.equal(r.j.channels[0].consumer, '.last-surfaced-cursor');
  assert.equal(r.j.channels[0].agentId, 'me', 'explicit fields still apply');
  assert.equal(r.code, 0);
});

test('inbox.log and inbox.jsonl in one folder: `.inbox-surfaced-cursor` is ambiguous and attached to neither', async () => {
  const d = tmp();
  const report = inbound({ type: 'CUSTOM', name: 'Report', agentId: 'p', value: {} });
  fs.writeFileSync(path.join(d, 'inbox.log'), report);
  fs.writeFileSync(path.join(d, 'inbox.jsonl'), report + report);
  fs.writeFileSync(path.join(d, '.inbox-surfaced-cursor'), '1');
  const { j } = await runJson(['--dir', d]);
  assert.ok(j.channels.every((c) => c.consumer !== '.inbox-surfaced-cursor'), j.channels.map((c) => c.bridge.kind + '<-' + c.consumer).join(' | '));
  const u = j.dirs[0].unattachedCursors.filter((x) => path.basename(x.cursorFile) === '.inbox-surfaced-cursor');
  assert.equal(u.length, 1);
  assert.match(u[0].why, /^ambiguous/);
});
