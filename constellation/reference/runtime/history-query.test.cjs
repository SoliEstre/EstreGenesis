#!/usr/bin/env node
// history-query.test.cjs — any-time history query (Constellation §13.16.2c). Run: node --test history-query.test.cjs
//
// Three layers, each against the real code (no source extraction):
//   1. the query module over a hand-built ws-history tree (journal + ring + archived) — ordering, de-duplication,
//      time/event/keyword filters, the regex guard, cursor paging, redaction, the authorization scope, budgets;
//   2. the reference server, staged into a temp folder and spawned — the uncapped journal outlives the ring, the
//      HistoryQuery frame answers with per-connection scope, is never relayed or recorded, a forged result is dropped,
//      the rate limit answers, an explicit channel delete removes the journal, /api/whoami carries the board identity;
//   3. the MCP server, spawned — board_history_query over WS (scope «own») and over the folder (scope «all»),
//      board_history_tail still answering, and the plugin copy of the module byte-equal to the runtime original.
//
// HISTORY_QUERY_RT_UNDER_TEST=<runtime dir> runs layers 1-2 against another tree (an older revision) — the new
// assertions must fail there before they can pass here.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const http = require('http');
const { spawn } = require('child_process');

const RT = process.env.HISTORY_QUERY_RT_UNDER_TEST ? path.resolve(process.env.HISTORY_QUERY_RT_UNDER_TEST) : __dirname;
const MCP_DIR = path.join(__dirname, '..', '..', '..', 'plugins', 'constellation', 'mcp');
const hq = require(path.join(RT, 'history-query.cjs'));

const made = [];
const kids = [];
test.after(() => {
  for (const k of kids) { try { k.kill(); } catch {} }
  for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }
});
function tmp(prefix) { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); made.push(d); return d; }
const KEY = 'ck-' + 'a1b2c3d4'.repeat(3);   // key-shaped fixture (not a real key)
const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);   // 2026-12-01T12:00Z
const H = 3600000;
function writeLines(f, evs) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, evs.map((e) => JSON.stringify(e)).join('\n') + '\n'); }
function jfile(dir, ck, ts) { return path.join(dir, 'journal', hq.journalDirName(ck), hq.monthOf(ts) + '.jsonl'); }

// ── fixture: one tree with every source kind ──────────────────────────────────────────
function fixture() {
  const dir = tmp('hq-unit-');
  const ev = (o) => Object.assign({ type: 'CUSTOM' }, o);
  const A = [
    ev({ id: 'e1', name: 'Delegate', agentId: 'alice', targetAgentId: 'bob', timestamp: T0 - 50 * 24 * H, msgId: 'm-1', threadId: 'th-1', value: { text: 'Ship the Needle report' } }),
    ev({ id: 'e2', name: 'Report', agentId: 'bob', targetAgentId: 'alice', timestamp: T0 - 2 * H, msgId: 'm-2', threadId: 'th-1', value: { re_msgId: 'm-1', text: 'done — haystack ok' } }),
    ev({ id: 'e3', name: 'Report', agentId: 'carol', targetAgentId: 'main', timestamp: T0 - 1 * H, msgId: 'm-3', value: { text: 'carol private needle', key: KEY } }),
    ev({ id: 'e4', name: 'ServerNotice', source: 'server', timestamp: T0 - 30 * 60000, value: { kind: 'online', text: 'board restarted' } }),
    ev({ id: 'e5', name: 'Chat', agentId: 'carol', roomId: 'rt-1', timestamp: T0 - 20 * 60000, value: { text: 'room needle talk' } }),
    ev({ id: 'e6', name: 'Chat', agentId: 'dave', roomId: 'rt-2', timestamp: T0 - 10 * 60000, value: { text: 'other room' } }),
    { type: 'TEXT_MESSAGE', messageId: 'tm-1', role: 'assistant', text: 'plain text mentions ' + KEY + ' inline', agentId: 'alice', timestamp: T0 - 5 * 60000 },
  ];
  // journal: everything (by channel + month); ring: the recent subset (duplicates on purpose); archived: one old channel
  for (const e of A) { const f = jfile(dir, hq.chanOf(e), e.timestamp); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, JSON.stringify(e) + '\n'); }
  writeLines(path.join(dir, 'bob.jsonl'), [A[1]]);
  writeLines(path.join(dir, 'carol.jsonl'), [A[2]]);
  const old = ev({ id: 'e0', name: 'Delegate', agentId: 'erin', targetAgentId: 'alice', timestamp: Date.UTC(2025, 0, 5), msgId: 'm-0', value: { text: 'archived needle from last year' } });
  writeLines(path.join(dir, 'archived', 'erin.jsonl'), [old]);
  fs.appendFileSync(path.join(dir, 'bob.jsonl'), 'not json\n');
  return { dir, A, old };
}

test('module: a file that cannot be read mid-scan is reported in scanned.skippedFiles (kind + code, no path), never silently dropped', async () => {
  const { dir } = fixture();
  const clean = await hq.queryHistory({ dir, limit: 100 });
  assert.deepEqual(clean.scanned.skippedFiles, []);
  const orig = fs.createReadStream;
  const { Readable } = require('stream');
  fs.createReadStream = function (file, o) {
    if (String(file).endsWith(path.join('archived', 'erin.jsonl'))) {
      const r = new Readable({ read() { const e = new Error('locked'); e.code = 'EBUSY'; this.destroy(e); } });
      r.setEncoding('utf8');
      return r;
    }
    return orig.call(this, file, o);
  };
  let r;
  try { r = await hq.queryHistory({ dir, limit: 100 }); } finally { fs.createReadStream = orig; }
  assert.equal(r.events.some((e) => e.id === 'e0'), false);
  assert.deepEqual(r.scanned.skippedFiles, [{ kind: 'archived', code: 'EBUSY' }]);
  assert.ok(!JSON.stringify(r.scanned).includes(dir), 'skippedFiles must not carry host paths');
});

test('module: every source kind is read, duplicates collapse, newest first', async () => {
  const { dir } = fixture();
  const r = await hq.queryHistory({ dir, limit: 100 });
  const ids = r.events.map((e) => e.id || e.messageId);
  assert.deepEqual(ids, ['tm-1', 'e6', 'e5', 'e4', 'e3', 'e2', 'e1', 'e0']);
  assert.equal(r.hasMore, false);
  assert.equal(r.nextCursor, null);
  assert.ok(r.scanned.sources.journal >= 5 && r.scanned.sources.ring === 2 && r.scanned.sources.archived === 1, JSON.stringify(r.scanned));
  assert.equal(r.scanned.parseErrors, 1);
  const asc = await hq.queryHistory({ dir, limit: 100, order: 'asc' });
  assert.deepEqual(asc.events.map((e) => e.id || e.messageId), ids.slice().reverse());
});

test('module: time range — absolute, ISO, relative, and month files outside it are not opened', async () => {
  const { dir } = fixture();
  const r1 = await hq.queryHistory({ dir, since: T0 - 3 * H, until: T0 - 15 * 60000 });
  assert.deepEqual(r1.events.map((e) => e.id), ['e5', 'e4', 'e3', 'e2']);
  const r2 = await hq.queryHistory({ dir, since: '90m', now: T0 });
  assert.deepEqual(r2.events.map((e) => e.id || e.messageId), ['tm-1', 'e6', 'e5', 'e4', 'e3']);
  const r3 = await hq.queryHistory({ dir, until: '2025-12-31T00:00:00Z' });
  assert.deepEqual(r3.events.map((e) => e.id), ['e0']);
  const r4 = await hq.queryHistory({ dir, since: '2026-12-01T00:00:00Z' });
  const months = fs.readdirSync(path.join(dir, 'journal'), { recursive: true }).filter((f) => String(f).endsWith('.jsonl')).length;
  assert.ok(r4.scanned.sources.journal < months, 'month pruning skipped nothing: ' + r4.scanned.sources.journal + '/' + months);
  await assert.rejects(hq.queryHistory({ dir, since: 'yesterday-ish' }), (e) => e.code === 'bad-time');
  await assert.rejects(hq.queryHistory({ dir, since: T0, until: T0 - 1 }), (e) => e.code === 'bad-time');
});

test('module: event filters — names, msgId (and frames referencing it), thread, from/to/peer, channel, room', async () => {
  const { dir } = fixture();
  const ids = async (q) => (await hq.queryHistory(Object.assign({ dir }, q))).events.map((e) => e.id || e.messageId);
  assert.deepEqual(await ids({ names: ['Report'] }), ['e3', 'e2']);
  assert.deepEqual(await ids({ names: 'TEXT_MESSAGE,ServerNotice' }), ['tm-1', 'e4']);
  assert.deepEqual(await ids({ msgId: 'm-1' }), ['e2', 'e1']);   // e2 answers m-1 via value.re_msgId
  assert.deepEqual(await ids({ threadId: 'th-1' }), ['e2', 'e1']);
  assert.deepEqual(await ids({ from: 'carol' }), ['e5', 'e3']);
  assert.deepEqual(await ids({ to: 'alice' }), ['e2', 'e0']);
  assert.deepEqual(await ids({ peer: 'bob' }), ['e2', 'e1']);
  assert.deepEqual(await ids({ from: 'server' }), ['e4']);
  assert.deepEqual(await ids({ channel: 'room:rt-1' }), ['e5']);
  assert.deepEqual(await ids({ roomId: 'rt-2' }), ['e6']);
});

test('module: keyword — case-insensitive substring, guarded regex, dangerous shapes refused', async () => {
  const { dir } = fixture();
  const ids = async (q) => (await hq.queryHistory(Object.assign({ dir }, q))).events.map((e) => e.id || e.messageId);
  assert.deepEqual(await ids({ text: 'NEEDLE' }), ['e5', 'e3', 'e1', 'e0']);
  assert.deepEqual(await ids({ regex: 'need\\w+ (report|talk)' }), ['e5', 'e1']);
  for (const bad of ['(a+)+$', '(\\w+\\s?)*x', '(a|aa)*b', '(x)\\1', '(?<=a)b', '.*a.*b.*c.*d', 'x'.repeat(201), '[unclosed',
    // shapes that hid one group level deeper, and quantified literals (polynomial) — all got past the first guard
    '((a+))+$', '(?:(?:a+))+$', '(?:(a+))+$', '((a|a))*$', 'a*a*a*a*a*a*b', 'a*a*a*a*a*b', '(a?)+']) {
    await assert.rejects(hq.queryHistory({ dir, regex: bad }), (e) => e.code === 'bad-regex', 'accepted: ' + bad.slice(0, 30));
  }
  for (const okRe of ['foo.*bar', '^ship (it|now)$', '\\bmsg-[0-9a-f]{6,}\\b', '(abc){2,5}']) assert.ok(hq.compileGuardedRegex(okRe), 'refused a harmless shape: ' + okRe);
});

test('module: a regex that passes the shape check is still time-bounded (vm timeout, not the shape, is the guard)', async () => {
  const dir = tmp('hq-redos-');
  const f = jfile(dir, 'x', T0);
  writeLines(f, [{ type: 'CUSTOM', name: 'Report', id: 'r1', agentId: 'x', timestamp: T0, value: { text: 'a'.repeat(5000) } }]);
  assert.ok(hq.compileGuardedRegex('a*a*a*b'), 'fixture regex must pass the shape check for this test to mean anything');
  const t = Date.now();
  await assert.rejects(hq.queryHistory({ dir, regex: 'a*a*a*b', regexBudgetMs: 300 }), (e) => e.code === 'scan-budget');
  assert.ok(Date.now() - t < 3000, 'regex ran ' + (Date.now() - t) + ' ms past a 300 ms budget');
  // the budget is per query in total, not per batch — and an ordinary regex still answers
  const ok = await hq.queryHistory({ dir, regex: 'a{3}$', regexBudgetMs: 300 });
  assert.deepEqual(ok.events.map((e) => e.id), ['r1']);
});

test('module: relative since/until page through one fixed window', async () => {
  const dir = tmp('hq-rel-');
  const now = Date.now();
  for (let i = 0; i < 5; i++) { const e = { type: 'CUSTOM', name: 'Report', id: 'x' + i, agentId: 'r', timestamp: now - 5000 + i * 1000 }; const p = jfile(dir, 'r', e.timestamp); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.appendFileSync(p, JSON.stringify(e) + '\n'); }
  const seen = []; let cursor = null; let pages = 0;
  do {
    const r = await hq.queryHistory({ dir, since: '2h', limit: 2, order: 'asc', cursor });
    seen.push(...r.events.map((e) => e.id)); cursor = r.nextCursor; pages++;
    await new Promise((r) => setTimeout(r, 5));
  } while (cursor && pages < 10);
  assert.deepEqual(seen, ['x0', 'x1', 'x2', 'x3', 'x4']);
  const p1 = await hq.queryHistory({ dir, since: '2h', limit: 2 });
  await assert.rejects(hq.queryHistory({ dir, since: '3h', limit: 2, cursor: p1.nextCursor }), (e) => e.code === 'bad-cursor');
});

test('module: journal folder names never collide by case or device name', async () => {
  assert.notEqual(hq.journalDirName('Alice').toLowerCase(), hq.journalDirName('alice').toLowerCase());
  assert.equal(hq.journalDirName('alice'), 'alice');
  for (const dev of ['CON', 'nul', 'com1', 'LPT9', 'aux.txt']) assert.ok(!/^(con|prn|aux|nul|com\d|lpt\d)(\.|~|$)/i.test(hq.journalDirName(dev)), dev + ' → ' + hq.journalDirName(dev));
  const dir = tmp('hq-case-');
  for (const who of ['Alice', 'alice']) { const e = { type: 'CUSTOM', name: 'Report', id: 'by-' + who, agentId: who, timestamp: T0 }; const p = jfile(dir, who, T0); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.appendFileSync(p, JSON.stringify(e) + '\n'); }
  assert.equal(fs.readdirSync(path.join(dir, 'journal')).length, 2, 'two channels share one folder');
  assert.deepEqual((await hq.queryHistory({ dir, channel: 'alice' })).events.map((e) => e.id), ['by-alice']);
  assert.deepEqual((await hq.queryHistory({ dir, channel: 'Alice' })).events.map((e) => e.id), ['by-Alice']);
});

test('module: key-shaped tokens are redacted in output and cannot be searched for', async () => {
  const { dir } = fixture();
  const r = await hq.queryHistory({ dir, limit: 100 });
  const body = JSON.stringify(r);
  assert.ok(!body.includes(KEY), 'raw key leaked');
  assert.ok(body.includes('ck-<가림 fp:'), 'redaction marker missing');
  const probe = await hq.queryHistory({ dir, text: KEY.slice(0, 12) });
  assert.equal(probe.count, 0, 'search acted as an oracle on the raw key');
  const deep = hq.redactDeep({ password: 'hunter2', nested: { upstreamKey: 'x', key: 'short' } }, 0);
  assert.notEqual(deep.password, 'hunter2');
  assert.notEqual(deep.nested.upstreamKey, 'x');
  assert.equal(deep.nested.key, 'short');   // a plain short «key» (channel key etc.) stays
  assert.ok(!/fp:/.test(deep.password), 'a named-field mask carries a guessable fingerprint');
  // a key used as an object KEY is redacted too
  const byKey = hq.redactDeep({ value: { keys: { [KEY]: 'label' } } }, 0);
  assert.ok(!JSON.stringify(byKey).includes(KEY), 'key token survived as an object key');
});

test('module: search sees exactly what output shows — no oracle on masked fields', async () => {
  const dir = tmp('hq-oracle-');
  writeLines(jfile(dir, 'o', T0), [{ type: 'CUSTOM', name: 'Report', id: 'o1', agentId: 'o', timestamp: T0, value: { password: 'hunter2', note: 'ok', map: { [KEY]: 'x' } } }]);
  assert.equal((await hq.queryHistory({ dir, text: 'hunter' })).count, 0, 'masked value searchable by text');
  assert.equal((await hq.queryHistory({ dir, text: '"password":"h' })).count, 0, 'masked value searchable by prefix');
  assert.equal((await hq.queryHistory({ dir, regex: 'password.{3}hunt' })).count, 0, 'masked value searchable by regex');
  assert.equal((await hq.queryHistory({ dir, text: KEY.slice(3, 12) })).count, 0, 'object-key token searchable');
  assert.equal((await hq.queryHistory({ dir, text: '"note":"ok' })).count, 1, 'ordinary field stopped matching');
});

test('module: a room is visible to a self-joined participant only from its join time; oversize events come back as stubs', async () => {
  const { dir } = fixture();
  const ids = async (scope) => (await hq.queryHistory({ dir, scope, limit: 100 })).events.map((e) => e.id || e.messageId);
  assert.ok((await ids({ agentId: 'bob', rooms: ['rt-1'] })).includes('e5'));
  assert.ok(!(await ids({ agentId: 'bob', rooms: ['rt-1'], roomSince: { 'rt-1': T0 - 5 * 60000 } })).includes('e5'), 'pre-join room utterance visible');
  assert.ok((await ids({ agentId: 'bob', rooms: ['rt-1'], roomSince: { 'rt-1': T0 - 25 * 60000 } })).includes('e5'));
  const big = tmp('hq-big1-');
  writeLines(jfile(big, 'b', T0), [{ type: 'CUSTOM', name: 'ArtifactChunk', id: 'big1', msgId: 'mb', agentId: 'b', timestamp: T0, value: { data: 'Z'.repeat(200000) } }]);
  const r = await hq.queryHistory({ dir: big, maxBytes: 16 * 1024 });
  assert.equal(r.count, 1);
  assert.equal(r.events[0].msgId, 'mb');
  assert.ok(r.events[0]._truncated && r.events[0]._truncated.bytes > 200000, JSON.stringify(r.events[0]).slice(0, 200));
  assert.ok(r.bytes <= 16 * 1024, 'one event overran the response cap: ' + r.bytes);
  const ac = { aborted: true };
  await assert.rejects(hq.queryHistory({ dir, signal: ac }), (e) => e.code === 'cancelled');
});

test('module: scope — an agent sees what it sent, what addressed it, its rooms, and broadcast notices', async () => {
  const { dir } = fixture();
  const ids = async (scope) => (await hq.queryHistory({ dir, scope, limit: 100 })).events.map((e) => e.id || e.messageId);
  assert.deepEqual(await ids({ agentId: 'alice', rooms: [] }), ['tm-1', 'e4', 'e2', 'e1', 'e0']);
  assert.deepEqual(await ids({ agentId: 'bob', rooms: ['rt-1'] }), ['e5', 'e4', 'e2', 'e1']);
  assert.deepEqual(await ids({ agentId: 'carol', rooms: [] }), ['e5', 'e4', 'e3']);   // own room utterance stays visible
  assert.deepEqual(await ids({ agentId: '', rooms: [] }), []);
});

test('module: cursor paging covers everything exactly once and refuses a foreign query', async () => {
  const dir = tmp('hq-page-');
  const evs = [];
  for (let i = 0; i < 123; i++) evs.push({ type: 'CUSTOM', name: 'Report', id: 'p' + i, agentId: 'a' + (i % 3), timestamp: T0 + Math.floor(i / 2) * 1000, value: { n: i } });   // ties on purpose
  for (const e of evs) { const f = jfile(dir, hq.chanOf(e), e.timestamp); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, JSON.stringify(e) + '\n'); }
  writeLines(path.join(dir, 'a0.jsonl'), evs.filter((e) => e.agentId === 'a0'));   // ring duplicates
  for (const order of ['desc', 'asc']) {
    const seen = []; let cursor = null; let pages = 0;
    do {
      const r = await hq.queryHistory({ dir, limit: 50, order, cursor });
      seen.push(...r.events.map((e) => e.id)); cursor = r.nextCursor; pages++;
      assert.equal(!!r.nextCursor, r.hasMore);
    } while (cursor && pages < 10);
    assert.equal(pages, 3, order);
    assert.equal(seen.length, 123, order);
    assert.equal(new Set(seen).size, 123, order + ' duplicates across pages');
  }
  const first = await hq.queryHistory({ dir, limit: 10 });
  await assert.rejects(hq.queryHistory({ dir, limit: 10, cursor: first.nextCursor, from: 'a1' }), (e) => e.code === 'bad-cursor');
  await assert.rejects(hq.queryHistory({ dir, limit: 10, cursor: 'garbage!' }), (e) => e.code === 'bad-cursor');
  // size cap trims the page and the cursor resumes exactly after the last event sent
  const big = await hq.queryHistory({ dir, limit: 500, maxBytes: 16 * 1024, order: 'asc' });
  assert.ok(big.count < 123 && big.hasMore && big.bytes <= 16 * 1024, 'count=' + big.count + ' bytes=' + big.bytes);
  const rest = await hq.queryHistory({ dir, limit: 500, order: 'asc', cursor: big.nextCursor });
  assert.equal(big.count + rest.count, 123);
});

test('module: large journal streams, and the scan budget refuses instead of returning a partial page as complete', async () => {
  const dir = tmp('hq-big-');
  const f = jfile(dir, 'bulk', T0);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const fd = fs.openSync(f, 'w');
  for (let i = 0; i < 40000; i++) fs.writeSync(fd, JSON.stringify({ type: 'CUSTOM', name: 'Status', id: 'b' + i, agentId: 'bulk', timestamp: T0 + i, value: { text: i === 31337 ? 'the one needle' : 'noise ' + i } }) + '\n');
  fs.closeSync(fd);
  const r = await hq.queryHistory({ dir, text: 'needle' });
  assert.deepEqual(r.events.map((e) => e.id), ['b31337']);
  assert.equal(r.scanned.lines, 40000);
  await assert.rejects(hq.queryHistory({ dir, maxLines: 1000 }), (e) => e.code === 'scan-budget');
});

// ── layer 2: the reference server ─────────────────────────────────────────────────────
const LOCAL_REQ = /require\(\s*['"](\.{1,2}\/[A-Za-z0-9._\/-]+\.cjs)['"]\s*\)/g;
function stage(dest) {   // copy server.cjs and the local require closure it names (same rule as the workspace sandbox helper)
  const seen = new Set();
  const walk = (name) => {
    if (seen.has(name)) return; seen.add(name);
    let src; try { src = fs.readFileSync(path.join(RT, name), 'utf8'); } catch { return; }
    fs.mkdirSync(path.dirname(path.join(dest, name)), { recursive: true });
    fs.writeFileSync(path.join(dest, name), src);
    for (const m of src.matchAll(LOCAL_REQ)) { const rel = path.posix.normalize(path.posix.join(path.posix.dirname(name), m[1])); if (!rel.startsWith('..')) walk(rel); }
  };
  walk('server.cjs');
}
function freePort() { return new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function getJson(port, p) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: p }, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { resolve({ code: r.statusCode, body: JSON.parse(b) }); } catch { resolve({ code: r.statusCode, body: null }); } }); });
    req.on('error', () => resolve({ code: 0, body: null }));
  });
}
function openWs(port) {
  return new Promise((resolve, reject) => {
    const got = [];
    const w = new WebSocket('ws://127.0.0.1:' + port + '/ws');
    const t = setTimeout(() => reject(new Error('ws open timeout')), 8000);
    w.onopen = () => { clearTimeout(t); resolve({ w, got }); };
    w.onerror = () => { clearTimeout(t); reject(new Error('ws error')); };
    w.onmessage = (e) => { try { got.push(JSON.parse(e.data)); } catch {} };
  });
}
let seq = 0;
// targeted frames carry a msgId like every real client (§13.13.2) — fixtures that set their own keep it
const send = (c, o) => { const f = Object.assign({ type: 'CUSTOM', id: 'hq-' + (++seq), seq, timestamp: Date.now(), source: 'agent' }, o); if (f.targetAgentId && !f.msgId) f.msgId = 'hq-m-' + Date.now().toString(36) + '-' + seq; c.w.send(JSON.stringify(f)); };
const hello = (c, agentId) => send(c, { type: 'HELLO', clientId: agentId + '-1', agentId, agentName: agentId, threadId: agentId, protocolVersion: '0.3', capabilities: { inbound: ['CUSTOM'], outbound: ['CUSTOM'] } });
async function waitFor(fn, ms, what) { const end = Date.now() + (ms || 8000); while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(40); } throw new Error('timeout waiting for ' + (what || 'condition')); }
async function query(c, value) {
  const requestId = 'rq-' + (++seq);
  send(c, { name: 'HistoryQuery', value: Object.assign({ requestId }, value) });
  return (await waitFor(() => c.got.find((m) => m.name === 'HistoryQueryResult' && m.value && m.value.requestId === requestId), 10000, 'HistoryQueryResult ' + requestId)).value;
}

let SRV = null;   // { port, dir, histDir }
async function server() {
  if (SRV) return SRV;
  const dir = tmp('hq-srv-');
  stage(dir);
  // pre-journal history: a ring file written by an older server — must be seeded into the journal at boot
  writeLines(path.join(dir, 'ws-history', 'hq-a.jsonl'), [{ type: 'CUSTOM', name: 'Report', id: 'legacy-1', agentId: 'hq-a', targetAgentId: 'hq-b', timestamp: Date.now() - 40 * 24 * H, value: { text: 'legacy needle before the journal' } }]);
  fs.writeFileSync(path.join(dir, 'backends.json'), JSON.stringify({ board: 'test-board', boardTitle: 'Test Board', agents: [] }));
  const port = await freePort();
  const env = Object.assign({}, process.env, { PORT: String(port), WS_PRIMARY_AGENT: 'hq-main', HIST_CAP: '5', HISTORY_QUERY_RATE_PER_MIN: '12', HISTORY_QUERY_REGEX_BUDGET_MS: '400', WS_BIND: '127.0.0.1' });
  for (const k of ['ACCESS_FILE', 'OPERATORS_FILE', 'BACKENDS_FILE', 'WS_HISTORY_JOURNAL', 'WS_HISTORY_JOURNAL_MONTHS', 'WS_HISTORY_JOURNAL_MAX_EVENT_BYTES', 'HISTORY_QUERY_MAX_INFLIGHT']) delete env[k];
  const p = spawn(process.execPath, ['server.cjs'], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  kids.push(p);
  let log = ''; p.stdout.on('data', (d) => (log += d)); p.stderr.on('data', (d) => (log += d));
  await waitFor(() => /live dashboard/.test(log), 15000, 'server boot\n' + log);
  SRV = { port, dir, histDir: path.join(dir, 'ws-history'), log: () => log };
  return SRV;
}

test('server: journal outlives the ring, HistoryQuery scope, no relay/record, forged result dropped, rate limit, delete', async () => {
  const S = await server();
  assert.ok(fs.existsSync(path.join(S.histDir, 'journal', '.seeded')), 'journal seed marker missing');
  const main = await openWs(S.port); hello(main, 'hq-main');
  const a = await openWs(S.port); hello(a, 'hq-a');
  const b = await openWs(S.port); hello(b, 'hq-b');
  for (const c of [main, a, b]) await waitFor(() => c.got.find((m) => m.name === 'ConnectionInfo'), 8000, 'ConnectionInfo');
  const ci = (c) => c.got.find((m) => m.name === 'ConnectionInfo').value;
  assert.equal(ci(main).historyQuery && ci(main).historyQuery.scope, 'all');
  assert.equal(ci(a).historyQuery && ci(a).historyQuery.scope, 'own');

  for (let i = 0; i < 12; i++) send(a, { name: 'Report', targetAgentId: 'hq-b', msgId: 'a-' + i, value: { text: 'alpha needle #' + i } });
  send(b, { name: 'Report', targetAgentId: 'hq-main', msgId: 'b-1', value: { text: 'beta needle for main only' } });
  send(main, { name: 'Delegate', targetAgentId: 'hq-a', msgId: 'm-1', value: { text: 'gamma needle to a' } });
  await waitFor(() => a.got.find((m) => m.msgId === 'm-1'), 8000, 'main → a relay');
  await sleep(1300);   // ring files flush on a 1 s debounce

  const ring = fs.readFileSync(path.join(S.histDir, 'hq-a.jsonl'), 'utf8').trim().split('\n');
  assert.ok(ring.length <= 5, 'ring not capped: ' + ring.length);
  const all = await query(main, { text: 'needle', limit: 100 });
  assert.equal(all.ok, true, JSON.stringify(all));
  assert.equal(all.scope, 'all');
  const ids = all.events.map((e) => e.msgId || e.id);
  for (let i = 0; i < 12; i++) assert.ok(ids.includes('a-' + i), 'a-' + i + ' lost beyond the ring');
  assert.ok(ids.includes('b-1') && ids.includes('m-1') && ids.includes('legacy-1'), ids.join(','));

  const own = await query(a, { text: 'needle', limit: 100 });
  assert.equal(own.scope, 'own');
  const oids = own.events.map((e) => e.msgId || e.id);
  assert.ok(oids.includes('m-1') && oids.includes('a-0') && oids.includes('legacy-1'), oids.join(','));
  assert.ok(!oids.includes('b-1'), 'scoped agent saw traffic between two others');

  const page = await query(a, { from: 'hq-a', limit: 5, order: 'asc' });
  assert.equal(page.count, 5); assert.ok(page.hasMore && page.nextCursor);
  const page2 = await query(a, { from: 'hq-a', limit: 5, order: 'asc', cursor: page.nextCursor });
  assert.equal(new Set([...page.events, ...page2.events].map((e) => e.id)).size, 10);
  const badRe = await query(a, { regex: '(a+)+' });
  assert.equal(badRe.ok, false); assert.equal(badRe.error, 'bad-regex');

  // the query itself went nowhere: main did not receive it, history did not record it
  assert.ok(!main.got.some((m) => m.name === 'HistoryQuery'), 'HistoryQuery relayed to main');
  const rec = await query(main, { names: ['HistoryQuery', 'HistoryQueryResult'] });
  assert.equal(rec.count, 0, 'query traffic was recorded');

  // a forged result from an agent never reaches its target
  send(a, { name: 'HistoryQueryResult', targetAgentId: 'hq-b', msgId: 'forged-1', value: { requestId: 'x', ok: true, events: [] } });
  send(a, { name: 'Report', targetAgentId: 'hq-b', msgId: 'after-forge', value: { text: 'marker' } });
  await waitFor(() => b.got.find((m) => m.msgId === 'after-forge'), 8000, 'marker after forge');
  assert.ok(!b.got.some((m) => m.name === 'HistoryQueryResult'), 'forged HistoryQueryResult delivered');

  // explicit delete removes the journal too (a board connection: loopback, no operator accounts)
  const board = await openWs(S.port);
  await sleep(300);
  send(board, { name: 'DeleteChannelHistory', source: 'board', value: { agentId: 'hq-b' } });
  await sleep(300);
  assert.ok(!fs.existsSync(path.join(S.histDir, 'journal', hq.journalDirName('hq-b'))), 'journal of a deleted channel survived');
  const gone = await query(main, { from: 'hq-b' });
  assert.equal(gone.count, 0);

  // rate limit answers rather than going silent
  let limited = null;
  for (let i = 0; i < 14 && !limited; i++) { const r = await query(b, { limit: 1 }); if (r.error === 'rate-limited') limited = r; }
  assert.ok(limited && limited.retryAfterMs > 0, 'rate limit never answered');
  for (const c of [main, a, b, board]) c.w.close();
});

function timedGet(port, p) { const t = Date.now(); return getJson(port, p).then((r) => Object.assign(r, { ms: Date.now() - t })); }

test('server: a slow regex cannot freeze the board — /api/whoami answers while it runs, the query ends in scan-budget', async () => {
  const S = await server();
  const x = await openWs(S.port); hello(x, 'hq-x');
  await waitFor(() => x.got.find((m) => m.name === 'ConnectionInfo'), 8000, 'ConnectionInfo');
  send(x, { name: 'Report', targetAgentId: 'hq-main', msgId: 'x-aaa', value: { text: 'a'.repeat(5000) } });
  await sleep(300);
  const requestId = 'rq-redos';
  send(x, { name: 'HistoryQuery', value: { requestId, regex: 'a*a*a*b' } });   // passes the shape check; cubic on 4,000 chars
  await sleep(30);
  const who = await timedGet(S.port, '/api/whoami');
  assert.equal(who.code, 200);
  assert.ok(who.ms < 2500, 'board froze for ' + who.ms + ' ms during a regex query');
  const r = (await waitFor(() => x.got.find((m) => m.name === 'HistoryQueryResult' && m.value && m.value.requestId === requestId), 10000, 'redos result')).value;
  assert.equal(r.ok, false); assert.equal(r.error, 'scan-budget', JSON.stringify(r).slice(0, 300));
  x.w.close();
});

test('server: a self-joined room member does not read the room\'s past; board-path roomId query is answered, not relayed', async () => {
  const S = await server();
  const main = await openWs(S.port); hello(main, 'hq-main');
  const c = await openWs(S.port); hello(c, 'hq-c');
  const d = await openWs(S.port); hello(d, 'hq-d');
  for (const k of [main, c, d]) await waitFor(() => k.got.find((m) => m.name === 'ConnectionInfo'), 8000, 'ConnectionInfo');
  send(main, { name: 'RoomCreate', value: { topic: 'hq private room', participants: ['hq-main', 'hq-d'] } });
  const created = await waitFor(() => main.got.find((m) => m.name === 'RoomCreated'), 8000, 'RoomCreated');
  const roomId = created.value.roomId || created.roomId;
  assert.ok(roomId, JSON.stringify(created));
  send(d, { name: 'Chat', roomId, msgId: 'room-pre', addressee: ['hq-main'], value: { text: 'secret said before c joined' } });
  await waitFor(() => main.got.find((m) => m.msgId === 'room-pre'), 8000, 'room utterance relayed');
  await sleep(50);
  send(c, { name: 'RoomJoin', value: { roomId } });   // no authorization needed to join (v1)
  await waitFor(() => c.got.find((m) => m.name === 'RoomJoined'), 8000, 'RoomJoined');
  await sleep(50);
  send(d, { name: 'Chat', roomId, msgId: 'room-post', addressee: ['hq-main'], value: { text: 'said after c joined' } });
  await waitFor(() => c.got.find((m) => m.msgId === 'room-post'), 8000, 'post-join utterance relayed to c');
  const r = await query(c, { roomId, since: '365d' });
  const ids = r.events.map((e) => e.msgId);
  assert.ok(ids.includes('room-post'), 'post-join utterance hidden: ' + ids.join(','));
  assert.ok(!ids.includes('room-pre'), 'self-joined member read the room\'s past through HistoryQuery');
  const dv = await query(d, { roomId });
  assert.ok(dv.events.some((e) => e.msgId === 'room-pre'), 'a member named at creation lost the room history');

  // a board-surface HistoryQuery that carries roomId at the top level is answered — not relayed into the room, not recorded
  const board = await openWs(S.port);
  await sleep(300);
  send(board, { name: 'HistoryQuery', source: 'board', roomId, value: { requestId: 'rq-board-room', roomId } });
  const br = (await waitFor(() => board.got.find((m) => m.name === 'HistoryQueryResult' && m.value && m.value.requestId === 'rq-board-room'), 8000, 'board-path result')).value;
  assert.equal(br.ok, true); assert.equal(br.scope, 'all');
  await sleep(200);
  assert.ok(!d.got.some((m) => m.name === 'HistoryQuery'), 'board HistoryQuery relayed into the room');
  for (const k of [main, c, d, board]) k.w.close();
});

test('server: deleting an archived channel removes archived/ too; journal keeps artifact chunks as size only; rate limit survives reconnect', async () => {
  const S = await server();
  const main = await openWs(S.port); hello(main, 'hq-main');
  let e1 = await openWs(S.port); hello(e1, 'hq-e');
  for (const k of [main, e1]) await waitFor(() => k.got.find((m) => m.name === 'ConnectionInfo'), 8000, 'ConnectionInfo');
  send(e1, { name: 'Report', targetAgentId: 'hq-main', msgId: 'e-old', value: { text: 'archived then deleted' } });
  send(e1, { name: 'ArtifactChunk', targetAgentId: 'hq-main', msgId: 'e-chunk', value: { artifactId: 'art-1', seq: 0, data: 'QUJD'.repeat(5000) } });
  await waitFor(() => main.got.find((m) => m.msgId === 'e-chunk'), 8000, 'chunk relayed');
  await sleep(1300);
  const jdir = path.join(S.histDir, 'journal', hq.journalDirName('hq-e'));
  const jtext = fs.readdirSync(jdir).map((f) => fs.readFileSync(path.join(jdir, f), 'utf8')).join('');
  assert.ok(jtext.includes('e-chunk') && !jtext.includes('QUJDQUJD'), 'artifact chunk data written into the permanent journal');
  // rate limit is keyed by agent id: a fresh connection does not get a fresh budget
  let limited = null;
  for (let i = 0; i < 14 && !limited; i++) { const r = await query(e1, { limit: 1 }); if (r.error === 'rate-limited') limited = r; }
  assert.ok(limited, 'rate limit never answered');
  e1.w.close(); await sleep(200);
  const e2 = await openWs(S.port); hello(e2, 'hq-e');
  await waitFor(() => e2.got.find((m) => m.name === 'ConnectionInfo'), 8000, 'ConnectionInfo');
  const again = await query(e2, { limit: 1 });
  assert.equal(again.error, 'rate-limited', 'reconnecting reset the rate limit');
  e2.w.close(); await sleep(200);
  // archive, then delete: nothing of the channel is reachable afterwards
  const board = await openWs(S.port);
  await sleep(300);
  send(board, { name: 'ArchiveChannel', source: 'board', value: { agentId: 'hq-e' } });
  await waitFor(() => fs.existsSync(path.join(S.histDir, 'archived')) && fs.readdirSync(path.join(S.histDir, 'archived')).some((f) => f.startsWith('hq-e')), 8000, 'archived file');
  send(board, { name: 'DeleteChannelHistory', source: 'board', value: { agentId: 'hq-e' } });
  await sleep(300);
  assert.ok(!fs.readdirSync(path.join(S.histDir, 'archived')).some((f) => f.startsWith('hq-e')), 'archived file of a deleted channel survived');
  const gone = await query(main, { from: 'hq-e' });
  assert.equal(gone.count, 0, 'deleted channel still answered: ' + gone.events.map((e) => e.msgId + '/' + e._src).join(','));
  for (const k of [main, board]) k.w.close();
});

test('server: /api/whoami carries boardId, boardTitle and port without login', async () => {
  const S = await server();
  const r = await getJson(S.port, '/api/whoami');
  assert.equal(r.code, 200);
  assert.equal(r.body.boardId, 'test-board');
  assert.equal(r.body.boardTitle, 'Test Board');
  assert.equal(r.body.port, S.port);
  assert.equal(r.body.loginRequired, false);
  assert.ok(!('agents' in r.body), 'roster leaked through whoami');
});

// ── layer 3: the MCP server ───────────────────────────────────────────────────────────
function mcp(env) {
  const e = Object.assign({}, process.env, env);
  for (const k of ['CONSTELLATION_PEER_KEY', 'CONSTELLATION_UPSTREAM_KEY', 'CONSTELLATION_COLLAB_KEY', 'CONSTELLATION_TOKEN', 'CONSTELLATION_PEER_KEY_FILE', 'CONSTELLATION_UPSTREAM_KEY_FILE', 'CONSTELLATION_COLLAB_KEY_FILE', 'CONSTELLATION_TOKEN_FILE', 'CONSTELLATION_STATE_PATH']) if (!(k in env)) delete e[k];
  for (const k of Object.keys(env)) if (env[k] == null) delete e[k];
  const p = spawn(process.execPath, [path.join(MCP_DIR, 'server.cjs')], { env: e, stdio: ['pipe', 'pipe', 'pipe'] });
  kids.push(p);
  let buf = ''; const pending = new Map(); let id = 0;
  p.stdout.setEncoding('utf8');
  p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!l) continue; let m; try { m = JSON.parse(l); } catch { continue; } const r = pending.get(m.id); if (r) { pending.delete(m.id); r(m); } } });
  const call = (name, args) => new Promise((resolve, reject) => {
    const myId = ++id;
    const t = setTimeout(() => { if (pending.has(myId)) { pending.delete(myId); reject(new Error('mcp timeout ' + name)); } }, 40000);
    pending.set(myId, (m) => { clearTimeout(t); resolve(m); });
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: myId, method: 'tools/call', params: { name, arguments: args || {} } }) + '\n');
  });
  const body = (m) => { assert.ok(m.result, JSON.stringify(m)); return { isError: !!m.result.isError, v: JSON.parse(m.result.content[0].text) }; };
  return { p, call, body };
}

test('mcp: board_history_query over WS is scoped, over the folder is full, board_history_tail still answers', async () => {
  const S = await server();
  const ws = mcp({ CONSTELLATION_WS_URL: 'ws://127.0.0.1:' + S.port + '/ws', CONSTELLATION_AGENT_ID: 'hq-mcp', CONSTELLATION_ADMIT_HOLD_MS: '500', CONSTELLATION_HISTORY_DIR: null });
  const r0 = ws.body(await ws.call('board_history_query', { text: 'needle', limit: 100, source: 'ws' }));
  assert.equal(r0.isError, false, JSON.stringify(r0.v));
  assert.equal(r0.v.via, 'ws'); assert.equal(r0.v.scope, 'own');
  assert.equal(r0.v.count, 0, 'an unrelated agent saw others\' traffic');
  const main = await openWs(S.port); hello(main, 'hq-main');
  await waitFor(() => main.got.find((m) => m.name === 'ConnectionInfo'), 8000, 'ConnectionInfo');
  send(main, { name: 'Delegate', targetAgentId: 'hq-mcp', msgId: 'to-mcp-1', value: { text: 'delta needle for the mcp seat' } });
  await sleep(300);
  const r1 = ws.body(await ws.call('board_history_query', { text: 'needle', limit: 100, source: 'ws' }));
  assert.deepEqual(r1.v.events.map((e) => e.msgId), ['to-mcp-1']);
  main.w.close();
  const tail = ws.body(await ws.call('board_history_tail', { channelId: '', sinceCursor: 0, meaningfulOnly: false }));
  assert.equal(tail.isError, false);
  assert.ok(Array.isArray(tail.v));

  const file = mcp({ CONSTELLATION_WS_URL: null, CONSTELLATION_HISTORY_DIR: S.histDir });
  const r2 = file.body(await file.call('board_history_query', { text: 'alpha needle', limit: 100 }));
  assert.equal(r2.isError, false, JSON.stringify(r2.v));
  assert.equal(r2.v.via, 'file'); assert.equal(r2.v.scope, 'all');
  assert.equal(r2.v.count, 12);
  const r3 = file.body(await file.call('board_history_query', { regex: '(x+)+' }));
  assert.equal(r3.isError, true); assert.equal(r3.v.error, 'bad-regex');
  const none = mcp({ CONSTELLATION_WS_URL: null, CONSTELLATION_HISTORY_DIR: null });
  const r4 = none.body(await none.call('board_history_query', {}));
  assert.equal(r4.isError, true); assert.equal(r4.v.error, 'no-source');
});

test('mcp: «auto» falls back to the local folder only for a same-host board', async () => {
  const S = await server();
  const deadPort = await freePort();
  const local = mcp({ CONSTELLATION_WS_URL: 'ws://127.0.0.1:' + deadPort + '/ws', CONSTELLATION_AGENT_ID: 'hq-mcp2', CONSTELLATION_HISTORY_DIR: S.histDir });
  const r1 = local.body(await local.call('board_history_query', { text: 'alpha needle', limit: 100 }));
  assert.equal(r1.isError, false, JSON.stringify(r1.v).slice(0, 300));
  assert.equal(r1.v.via, 'file');
  const remote = mcp({ CONSTELLATION_WS_URL: 'ws://board.invalid:' + deadPort + '/ws', CONSTELLATION_AGENT_ID: 'hq-mcp3', CONSTELLATION_HISTORY_DIR: S.histDir });
  const r2 = remote.body(await remote.call('board_history_query', { text: 'alpha needle', limit: 100 }));
  assert.equal(r2.isError, true, 'a remote board\'s query was answered from the local folder: ' + JSON.stringify(r2.v).slice(0, 200));
  assert.notEqual(r2.v.via, 'file');
});

test('mcp: the plugin copy of the module is the runtime original (EOL-normalized)', () => {
  const norm = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(norm(path.join(MCP_DIR, 'history-query.cjs')), norm(path.join(__dirname, 'history-query.cjs')), 'plugins/constellation/mcp/history-query.cjs drifted from the runtime original');
});
