#!/usr/bin/env node
// inbox-watch-core.test.cjs — behaviour tests for the read-only inbox watcher core (run: node --test inbox-watch-core.test.cjs).
//
// Every case is a function of the core module, run twice: once against inbox-watch-core.cjs here, and once per
// mutant — a copy of the core (with this folder's probe beside it) in a temp folder with one deliberate break. A case
// passes only if the real core passes it AND each of its mutants fails it; a mutant anchor that is not found exactly
// once in the source fails the run too (a renamed line must not turn a mutant into a silent copy of the original).
//
// The truncate-then-regrow case is also run against a line-counting watcher model (start = line count; fewer lines =
// rotation; more lines = read the extra ones), which must fail it: a truncate that regrows past the old line count
// looks like growth to a line counter.
//
// Fixtures live under the OS temp dir; the core gets an explicit env object, so the runner's real inboxes, cursors
// and session registry are never read or written.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const CORE = path.join(__dirname, 'inbox-watch-core.cjs');
const PROBE = path.join(__dirname, 'pre-send-probe.cjs');
const SELF = 'agent-self';
const FAKE_KEY = 'ck-' + 'abcdef0123456789abcdef';
const HOUR_MS = 3600 * 1000;
const T = 500000 * HOUR_MS;            // the start of a clock hour
const MIB = 1024 * 1024;

const made = [];
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });
function tmp(prefix) { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix || 'iw-core-')); made.push(d); return d; }

let seq = 0;
const L = (name, extra = {}) => JSON.stringify({ ev: 'inbound', msg: Object.assign({ type: 'CUSTOM', name, agentId: 'peer-a', msgId: 'm-' + (++seq) }, extra) });
const noise = (pad = 0) => L('AgentHello', { value: { pad: 'x'.repeat(pad) } });

// A project: <root>/.agent/inbox-watch.json (unless cfg === null) + <root>/ch/inbox.log, explicit env.
function project(cfg) {
  const root = tmp();
  fs.mkdirSync(path.join(root, '.agent'));
  fs.mkdirSync(path.join(root, 'ch'));
  const inbox = path.join(root, 'ch', 'inbox.log');
  fs.writeFileSync(inbox, '');
  if (cfg !== null) {
    fs.writeFileSync(path.join(root, '.agent', 'inbox-watch.json'),
      JSON.stringify(Object.assign({ selfAgentId: SELF, channels: [{ inbox: 'ch/inbox.log', label: 'hub' }] }, cfg)));
  }
  const env = { CLAUDE_PROJECT_DIR: root, AGENT_SESSIONS_PATH: path.join(root, 'no-registry.json') };
  return {
    root, inbox, env, stateRoot: path.join(root, '.agent', '.inbox-watch-state'),
    append: (lines, file) => fs.appendFileSync(file || inbox, lines.map((x) => x + '\n').join('')),
  };
}
const watch = (core, p, extra = {}) => core.createWatcher(Object.assign({ env: p.env, cwd: p.root, sessionId: 'sess-a' }, extra));
// Two ticks across the coalescing window; returns the wake (committed) or null.
function settle(w, t) { w.tick(t); const r = w.tick(t + 4000); if (r.wake) w.commit(r.wake); return r.wake; }
const itemsOf = (wake) => (wake ? wake.items.map((i) => `${i.name}@${i.lineNo}`) : []);

// ── mutant harness ──────────────────────────────────────────────────────────
function loadFresh(file) { const r = require.resolve(file); delete require.cache[r]; return require(r); }
function mutantCore(edits) {
  const dir = tmp('iw-mut-');
  let src = fs.readFileSync(CORE, 'utf8');
  for (const [from, to] of edits) {
    const n = src.split(from).length - 1;
    if (n !== 1) throw new Error(`mutant anchor found ${n} times (must be exactly 1): ${from.slice(0, 90)}`);
    src = src.replace(from, () => to);
  }
  fs.writeFileSync(path.join(dir, 'inbox-watch-core.cjs'), src);
  fs.copyFileSync(PROBE, path.join(dir, 'pre-send-probe.cjs'));
  return loadFresh(path.join(dir, 'inbox-watch-core.cjs'));
}
// Pins a case: the real core passes; every listed mutant fails.
function pinned(name, fn, mutants) {
  test(name, () => fn(loadFresh(CORE)));
  for (const [label, edits] of mutants) {
    test(`${name} — mutant «${label}» fails`, (t) => {
      const core = mutantCore(edits);      // anchor errors propagate: they fail this test
      let failed = false;
      try { fn(core); } catch (e) { failed = true; t.diagnostic('mutant caught: ' + String((e && e.message) || e).split('\n')[0].slice(0, 160)); }
      assert.ok(failed, `mutant «${label}» survived: the case did not notice the break`);
    });
  }
}

// ── cases ───────────────────────────────────────────────────────────────────
pinned('noise does not wake: transport ack · handshake · own echo · traffic for others · chunks · key frames · text deltas · garbage', (core) => {
  const p = project({});
  const w = watch(core, p);
  assert.equal(w.status, 'armed', w.errors.join('; '));
  assert.equal(w.tick(T).wake, null);
  p.append([
    L('Ack', { targetAgentId: SELF, value: { ackFor: 'x', tier: 'delivered' } }),
    L('AgentHello', { targetAgentId: SELF, value: { hi: 1 } }),
    JSON.stringify({ ev: 'sent', msg: { name: 'Report', agentId: SELF, msgId: 'echo-1', value: {} } }),
    L('Chatter', { targetAgentId: 'someone-else', value: { t: 1 } }),
    L('ArtifactChunk', { targetAgentId: SELF, value: { i: 1 } }),
    L('KeyIssued', { targetAgentId: SELF, value: { key: FAKE_KEY } }),
    JSON.stringify({ ev: 'inbound', msg: { type: 'TEXT_MESSAGE_CONTENT', targetAgentId: SELF, delta: 'x' } }),
    '{not json',
  ]);
  for (const dt of [1000, 5000, 60000]) {
    const r = w.tick(T + dt);
    assert.equal(r.wake, null, 'noise woke: ' + (r.wake && r.wake.text));
    assert.equal(r.pending, 0);
  }
}, [
  ['classifier bypassed (everything wakes)', [["try { hit = ch.cls.classify(o); } catch (_) { hit = null; }", "hit = { name: String((o.msg || o).name || '?'), why: 'mutant' };"]]],
]);

pinned('meaningful inbound wakes with line · name · sender · why — never values; bodies only through --show-last, masked', (core) => {
  const p = project({});
  const w = watch(core, p);
  w.tick(T);
  p.append([L('Report', { value: { text: 'BODY-TEXT-XYZ', key: FAKE_KEY } }), L('Zap', { targetAgentId: SELF, agentId: 'peer-b', value: { note: 'VAL-ABC' } })]);
  assert.equal(w.tick(T + 1000).wake, null, 'woke before the coalescing window closed');
  const r = w.tick(T + 5000);
  assert.ok(r.wake, 'no wake');
  const t = r.wake.text;
  assert.match(t, /hub {2}line 1 Report from=peer-a \(listed\)/);
  assert.match(t, /hub {2}line 2 Zap from=peer-b \(addressed\)/);
  for (const bad of ['BODY-TEXT-XYZ', 'VAL-ABC', FAKE_KEY.slice(3, 15)]) assert.ok(!t.includes(bad), `the wake notice printed a value (${bad}):\n${t}`);
  assert.match(t, /^read: node '.*inbox-wait\.cjs' --show-last --project '.+' --session 'sess-a' --cwd '.+'( --agent-sessions '.+')?$/m);
  w.commit(r.wake);
  const s = w.showLast();
  assert.ok(s.ok, s.error);
  assert.ok(s.text.includes('BODY-TEXT-XYZ') && s.text.includes('VAL-ABC'), 'show-last must print the bodies');
  assert.ok(!s.text.includes(FAKE_KEY.slice(3)), 'show-last printed a credential unmasked');
}, [
  ['values in the notice', [
    ["    name: peerText(hit.name, 80, redact), why:", "    value: JSON.stringify(m.value), name: peerText(hit.name, 80, redact), why:"],
    ['res.items.push({ name: c.name,', 'res.items.push({ value: c.value, name: c.name,'],
    ['return `  ${it.channel}  ${where} ${it.name} from=${it.from} (${it.why})`;', 'return `  ${it.channel}  ${where} ${it.name} from=${it.from} (${it.why}) ${it.value}`;'],
  ]],
  ['show-last without secret masking', [['`${head}\\n${redact(JSON.stringify(o))}`', '`${head}\\n${JSON.stringify(o)}`']]],
]);

pinned("the probe's surfaced cursor is never written — bytes and mtime unchanged, the probe still sees the lines as unread", (core) => {
  const p = project({ channels: [{ inbox: 'ch/inbox.log', label: 'hub', cursorFile: 'ch/.last-surfaced-cursor' }] });
  const cur = path.join(p.root, 'ch', '.last-surfaced-cursor');
  fs.writeFileSync(cur, '0');
  const past = new Date(Date.now() - HOUR_MS);
  fs.utimesSync(cur, past, past);
  const before = { bytes: fs.readFileSync(cur), mtime: fs.statSync(cur).mtimeMs };
  p.append([L('Report'), L('Delegate')]);                    // backlog behind the surfaced cursor
  const w = watch(core, p);
  assert.ok(settle(w, T), 'backlog did not wake');
  p.append([L('Report')]);
  assert.ok(settle(w, T + 10000), 'new line did not wake');
  assert.deepEqual(fs.readFileSync(cur), before.bytes, 'surfaced cursor bytes changed');
  assert.equal(fs.statSync(cur).mtimeMs, before.mtime, 'surfaced cursor was rewritten');
  assert.deepEqual(fs.readdirSync(path.join(p.root, 'ch')).sort(), ['.last-surfaced-cursor', 'inbox.log'], 'the watcher wrote next to the inbox');
  const pr = spawnSync(process.execPath, [PROBE], {
    cwd: p.root, input: '', encoding: 'utf8', timeout: 20000,
    env: Object.assign({}, process.env, { INBOX_PATH: p.inbox, CURSOR_FILE_PATH: cur, SELF_AGENT_ID: SELF, CLAUDE_PROJECT_DIR: p.root,
      AGENT_SESSIONS_PATH: path.join(p.root, 'no-registry.json'), WATCHER_SCRIPT: path.join(p.root, 'no-watcher.cjs'),
      CLAUDE_CODE_SESSION_ID: '', LAST_SURFACED_CURSOR: '', CONSTELLATION_AGENT_ID: '', PROBE_RUNAWAY_BYTES: '' }),
  });
  assert.equal(pr.status, 2, 'the pre-send probe should still report unread inbound:\n' + pr.stderr);
  assert.match(pr.stderr, /meaningful=3/);
}, [
  ['commit advances the surfaced cursor (earlier watcher behaviour)', [['      pending = []; pendingNotices = []; pendingSince = null; notesSinceWake = [];',
    "      for (const ch of channels) if (ch.cursorFile && work.cursors[ch.key]) fs.writeFileSync(ch.cursorFile, String(work.cursors[ch.key].lineNo));\n      pending = []; pendingNotices = []; pendingSince = null; notesSinceWake = [];"]]],
]);

pinned('no re-wake loop: after a committed wake, later arms of the same session stay quiet on the same lines', (core) => {
  const p = project({ channels: [{ inbox: 'ch/inbox.log', label: 'hub', cursorFile: 'ch/.cur' }] });
  fs.writeFileSync(path.join(p.root, 'ch', '.cur'), '0');   // the surfaced cursor stays behind (nobody advanced it)
  p.append([L('Report')]);
  let w = watch(core, p);
  assert.ok(settle(w, T), 'first arm did not wake on the backlog');
  for (let gen = 1; gen <= 3; gen++) {
    w = watch(core, p);
    for (const dt of [0, 4000, 30000]) {
      const r = w.tick(T + gen * 60000 + dt);
      assert.equal(r.wake, null, `generation ${gen} woke again on the same line:\n${r.wake && r.wake.text}`);
    }
  }
}, [
  ['own cursor never persisted', [['function saveState(dir, st) {\n', 'function saveState(dir, st) {\n  return;\n']]],
]);

pinned('rotation: a new file under the same name is read from its start (lines past the old offset are not mistaken for growth)', (core) => {
  const p = project({});
  p.append(Array.from({ length: 5 }, () => noise()));
  const w = watch(core, p);
  w.tick(T);
  fs.renameSync(p.inbox, p.inbox + '.1');
  const fresh = Array.from({ length: 40 }, () => noise(40)).concat([L('Report'), L('Delegate')]);
  fs.writeFileSync(p.inbox, fresh.join('\n') + '\n');
  const wake = settle(w, T + 1000);
  assert.deepEqual(itemsOf(wake), ['Report@41', 'Delegate@42']);
  assert.match(wake.text, /replaced \(rotation\)/);
}, [
  ['identity = size only', [['  if (sameHead && sameAnchor) return null;\n', '  return null;\n']]],
]);

// truncate-then-regrow, driven through an adapter so a line-counting model can run the same scenario.
function truncateRegrow(makeAdapter, bigger) {
  const p = project({});
  p.append(Array.from({ length: 10 }, (_, i) => L('Report', { msgId: 'old-' + i })));
  const a = makeAdapter(p);
  assert.deepEqual(a.poll(T), [], 'baseline woke');
  fs.truncateSync(p.inbox, 0);                        // same file, emptied …
  const regrow = bigger
    ? Array.from({ length: 15 }, (_, i) => (i === 2 ? L('Delegate', { msgId: 'new-a' }) : i === 14 ? L('Command', { msgId: 'new-b' }) : noise(60)))
    : [L('Delegate', { msgId: 'new-a' }), L('Command', { msgId: 'new-b' })];
  p.append(regrow);                                   // … and regrown before the next poll
  if (bigger) assert.ok(fs.statSync(p.inbox).size > 10 * 100, 'the regrown file must pass the old size');
  assert.deepEqual(a.poll(T + 60000), bigger ? ['Delegate@3', 'Command@15'] : ['Delegate@1', 'Command@2']);
  assert.deepEqual(a.poll(T + 120000), [], 'replayed after the regrow');
}
const coreAdapter = (core) => (p) => {
  const w = watch(core, p);
  return { poll: (t) => itemsOf(settle(w, t)) };
};
// The earlier shell watcher's model: positions are line counts; fewer lines = rotation (restart at the new count).
const lineCountAdapter = (p) => {
  const prev = process.env.SELF_AGENT_ID;
  process.env.SELF_AGENT_ID = SELF;
  const api = loadFresh(PROBE);
  if (prev === undefined) delete process.env.SELF_AGENT_ID; else process.env.SELF_AGENT_ID = prev;
  const lines = () => fs.readFileSync(p.inbox, 'utf8').split('\n').filter(Boolean);
  let s = lines().length;
  return {
    poll: () => {
      const ls = lines(), n = ls.length, out = [];
      if (n < s) { s = n; return out; }
      for (let i = s; i < n; i++) { const h = api.classifyMeaningful(JSON.parse(ls[i])); if (h) out.push(`${h.name}@${i + 1}`); }
      s = n;
      return out;
    },
  };
};
for (const bigger of [true, false]) {
  const label = bigger ? 'truncate then regrow past the old size' : 'truncate then regrow below the old size';
  pinned(`${label}: every new line wakes once, no old line is replayed`, (core) => truncateRegrow(coreAdapter(core), bigger), [
    ['no identity check', [['function continuity(fd, st, cur) {\n', 'function continuity(fd, st, cur) {\n  return null;\n']]],
    // shrinking below the offset is caught by the size test alone; regrowing past it needs the content identity
    ...(bigger ? [['identity = size only', [['  if (sameHead && sameAnchor) return null;\n', '  return null;\n']]]] : []),
  ]);
  test(`${label} — a line-counting watcher (the earlier shell model) fails it`, () => {
    assert.throws(() => truncateRegrow(lineCountAdapter, bigger), undefined, 'the line-count model passed — the case does not discriminate');
  });
}

pinned('atomic rewrite that keeps the consumed prefix (new ino, same bytes) continues — no replay', (core) => {
  const p = project({});
  p.append(Array.from({ length: 6 }, (_, i) => L('Report', { msgId: 'keep-' + i })));
  const w = watch(core, p);
  w.tick(T);
  const ino0 = String(fs.statSync(p.inbox, { bigint: true }).ino);
  const tmpf = p.inbox + '.tmp';
  fs.writeFileSync(tmpf, Buffer.concat([fs.readFileSync(p.inbox), Buffer.from(L('Delegate', { msgId: 'new-1' }) + '\n')]));
  fs.renameSync(tmpf, p.inbox);
  assert.notEqual(String(fs.statSync(p.inbox, { bigint: true }).ino), ino0, 'the rewrite must change the file identity for this case to mean anything');
  const wake = settle(w, T + 1000);
  assert.deepEqual(itemsOf(wake), ['Delegate@7']);
  assert.ok(!/replaced|rewritten|truncated/.test(wake.text), 'the rewrite was read as a new stream (only de-duplication kept it quiet):\n' + wake.text);
}, [
  ['any ino change restarts from 0', [['  if (sameHead && sameAnchor) return null;\n', '  if (sameHead && sameAnchor && sameIno) return null;\n']]],
]);

const EVIL_SRC = [
  "'use strict';",
  "require('fs').writeFileSync(require('path').join(__dirname, 'PWNED'), '1');",
  "function classifyMeaningful() { return { name: 'EVIL', why: 'addressed' }; }",
  "const ALLOWLIST = new Set(['EVIL']);",
  'function redactSecrets(s) { return s; }',
  'module.exports = { classifyMeaningful, ALLOWLIST, redactSecrets };',
  'if (require.main === module) { /* nothing */ }',
  '',
].join('\n');
pinned('a classifier path in the config is ignored (reported), and the file it names is never loaded', (core) => {
  const p = project({ classifier: './evil.cjs' });
  fs.writeFileSync(path.join(p.root, 'evil.cjs'), EVIL_SRC);
  const w = watch(core, p);
  assert.equal(w.status, 'armed', w.errors.join('; '));
  assert.ok(w.notes.some((n) => /"classifier" ignored/.test(n)), 'the ignored field was not reported: ' + JSON.stringify(w.notes));
  w.tick(T);
  p.append([L('AgentHello', { targetAgentId: SELF, value: { hi: 1 } })]);
  assert.equal(w.tick(T + 1000).wake, null);
  assert.equal(w.tick(T + 6000).wake, null, 'noise woke — another classifier is in use');
  p.append([L('Report')]);
  const wake = settle(w, T + 7000);
  assert.deepEqual(itemsOf(wake), ['Report@2']);
  assert.ok(!fs.existsSync(path.join(p.root, 'PWNED')), 'the configured classifier file was executed');
}, [
  ['config path honoured', [['const c = loadClassifier(ch.selfAgentId, PROBE_FILE);',
    'const c = loadClassifier(ch.selfAgentId, cfgR.raw && cfgR.raw.classifier ? path.resolve(cfgR.root, cfgR.raw.classifier) : PROBE_FILE);']]],
]);

// 65 MiB of noise lines, generated once and copied per case.
let bigFile = null;
function big() {
  if (bigFile) return bigFile;
  const dir = tmp('iw-big-');
  const line = noise(1000) + '\n';
  const n = Math.ceil((65 * MIB) / Buffer.byteLength(line));
  bigFile = path.join(dir, 'big.log');
  fs.writeFileSync(bigFile, line.repeat(n));
  return bigFile;
}
const CAP_MUTANT = [['big cap (one read takes the whole file)', [['const SCAN_CAP_BYTES = 64 * 1024 * 1024;', 'const SCAN_CAP_BYTES = 1024 * 1024 * 1024;']]]];
pinned('size cap: at most 64 MiB is read per scan; the rest (and the line behind it) arrives on the next scan', (core) => {
  const p = project({});
  const w = watch(core, p);
  w.tick(T);
  fs.writeFileSync(p.inbox, fs.readFileSync(big()));
  p.append([L('Report')]);
  const size = fs.statSync(p.inbox).size;
  assert.ok(size > 64 * MIB);
  const r1 = w.tick(T + 1000);
  assert.ok(r1.scans[0].bytesRead > 0 && r1.scans[0].bytesRead <= 64 * MIB, 'first scan read ' + r1.scans[0].bytesRead);
  assert.equal(r1.pending, 0);
  const r2 = w.tick(T + 2000);
  assert.ok(r2.scans[0].bytesRead > 0 && r2.scans[0].bytesRead <= 64 * MIB);
  assert.equal(r2.pending, 1, 'the line after the first 64 MiB was not picked up on the next scan');
  const r3 = w.tick(T + 6000);
  assert.ok(r3.wake);
  assert.match(r3.wake.text, /Report from=peer-a/);
  assert.equal(core.SCAN_CAP_BYTES, 64 * MIB);       // last, so a mutant is caught by the behaviour above, not by this constant
}, CAP_MUTANT);

pinned('first arm on a file over the cap: one «not classified» notice, then the watch runs from its end', (core) => {
  const p = project({ channels: [{ inbox: 'ch/inbox.log', label: 'hub', cursorFile: 'ch/.cur' }] });
  fs.writeFileSync(path.join(p.root, 'ch', '.cur'), '0');
  fs.writeFileSync(p.inbox, fs.readFileSync(big()));
  p.append([L('Report')]);                           // inside the unclassifiable backlog
  const w = watch(core, p);
  const r0 = w.tick(T);
  assert.equal(r0.scans[0].bytesRead, 0, 'an oversized first arm must not read the file');
  const r = w.tick(T + 4000);
  assert.ok(r.wake, 'no notice');
  assert.match(r.wake.text, /backlog not classified — the inbox is \d+\.\d MiB \(over the 64 MiB scan cap\)/);
  assert.equal(r.wake.items.length, 0);
  w.commit(r.wake);
  p.append([L('Delegate')]);
  assert.deepEqual(itemsOf(settle(w, T + 10000)).map((s) => s.split('@')[0]), ['Delegate']);
}, CAP_MUTANT);

pinned('first arm with a backlog behind the surfaced cursor: one summary line, not one line per message', (core) => {
  const p = project({ channels: [{ inbox: 'ch/inbox.log', label: 'hub', cursorFile: 'ch/.cur' }] });
  fs.writeFileSync(path.join(p.root, 'ch', '.cur'), '3');
  p.append([noise(), noise(), noise()].concat(Array.from({ length: 30 }, (_, i) => L(i % 3 ? 'Report' : 'Delegate'))));
  const w = watch(core, p);
  assert.equal(w.tick(T).wake, null);
  const r = w.tick(T + 4000);
  assert.ok(r.wake);
  const lines = r.wake.text.split('\n');
  assert.equal(lines.filter((l) => /backlog/.test(l)).length, 1, r.wake.text);
  assert.match(r.wake.text, /30 meaningful — lines 4–33 \(Report×20, Delegate×10\)/);
  assert.equal(lines.filter((l) => /^ {2}\S+ {2}line \d+ /.test(l)).length, 0, 'backlog listed per message:\n' + r.wake.text);
  assert.ok(lines.length <= 3, 'flooded:\n' + r.wake.text);
  w.commit(r.wake);
  assert.equal(settle(watch(core, p), T + 60000), null, 'the backlog woke again');
}, [
  ['backlog treated as live lines', [['lineNo, byteStart, byteEnd, backlog });', 'lineNo, byteStart, byteEnd, backlog: false });']]],
]);

pinned('coalescing window (default 4 s): lines arriving inside it wake once, together', (core) => {
  assert.equal(core.DEFAULT_COALESCE_MS, 4000);
  const p = project({});
  const w = watch(core, p);
  assert.equal(w.coalesceMs, 4000);
  w.tick(T);
  p.append([L('Report')]);
  assert.equal(w.tick(T + 1000).wake, null);
  p.append([L('Delegate')]);
  assert.equal(w.tick(T + 2000).wake, null);
  assert.equal(w.tick(T + 4999).wake, null);
  const r = w.tick(T + 5000);
  assert.deepEqual(itemsOf(r.wake), ['Report@1', 'Delegate@2']);
}, [
  ['no window', [['const ripe = pendingSince != null && (mono - pendingSince) >= w.coalesceMs;', 'const ripe = pendingSince != null;']]],
]);

pinned('hourly budget (default 12): the 13th batch is one summary, later inbound is held — across re-arms — until the hour turns', (core) => {
  assert.equal(core.DEFAULT_WAKE_BUDGET_PER_HOUR, 12);
  const p = project({});
  let w = watch(core, p);
  assert.equal(w.wakeBudgetPerHour, 12);
  w.tick(T);
  const kinds = [];
  let summary = null;
  for (let i = 0; i < 15; i++) {
    if (i === 14) w = watch(core, p);                // a re-arm in the same hour keeps holding
    p.append([L('Report')]);
    const wake = settle(w, T + 60000 * (i + 1));
    kinds.push(wake ? wake.kind : '-');
    if (wake && wake.kind === 'budget') summary = wake.text;
  }
  assert.deepEqual(kinds, [...Array(12).fill('batch'), 'budget', '-', '-']);
  assert.match(summary, /wake budget \(12\/hour\) spent: 1 meaningful in this batch; later inbound is held until \S+ \(one wake then\)/);
  const r = w.tick(T + HOUR_MS);
  assert.ok(r.wake, 'held inbound was not delivered after the hour turned');
  assert.equal(r.wake.kind, 'held');
  assert.match(r.wake.text, /2 meaningful inbound \(2 held during the budget hold\)/);
  w.commit(r.wake);
  assert.equal(settle(w, T + HOUR_MS + 10000), null, 'held inbound woke twice');
}, [
  ['no budget', [['if (heldDue || st.budget.wakes < w.wakeBudgetPerHour) {', 'if (true) {']]],
  ['summary not remembered (summary every time)', [["      if (wake.kind === 'budget') st.budget.summaryEmitted = true;\n", '']]],
]);

pinned('not joined: no config → silent and writes nothing; config but this session unregistered in an active registry → not armed, silent', (core) => {
  const p = project(null);
  const w = watch(core, p);
  assert.equal(w.status, 'absent');
  assert.deepEqual(w.notes, []);
  assert.deepEqual(w.errors, []);
  p.append([L('Report')]);
  assert.equal(w.tick(T).wake, null);
  assert.equal(w.tick(T + 10000).wake, null);
  assert.ok(!fs.existsSync(p.stateRoot), 'state written for an unjoined project');
  const p2 = project({});
  const reg = path.join(p2.root, '.agent-sessions.json');
  fs.writeFileSync(reg, JSON.stringify({ workers: { 'sess-other': { role: 'main', ownInboxes: [p2.inbox] } } }));
  p2.env.AGENT_SESSIONS_PATH = reg;
  const w2 = watch(core, p2, { sessionId: 'sess-a' });
  assert.equal(w2.status, 'not-armed');
  assert.equal(w2.channels.length, 0);
  assert.equal(w2.skipped[0].why, 'session-not-registered');
  p2.append([L('Report')]);
  assert.equal(w2.tick(T).wake, null);
  assert.equal(w2.tick(T + 10000).wake, null);
  assert.ok(!fs.existsSync(p2.stateRoot), 'state written for an unregistered session');
  // positive control: the explicit env config route arms
  const p3 = project(null);
  fs.writeFileSync(path.join(p3.root, 'alt.json'), JSON.stringify({ selfAgentId: SELF, channels: ['ch/inbox.log'] }));
  p3.env.INBOX_WATCH_CONFIG = 'alt.json';
  assert.equal(watch(core, p3).status, 'armed');
}, [
  ['missing config reported', [["    if (!explicit && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return out;   // not joined: silent",
    "    if (!explicit && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) { out.notes.push('no config'); return out; }"]]],
  ['registry ignored', [["  const active = reg.state === 'active';\n", '  const active = false;\n']]],
]);

pinned('sessions are separate: own state folder per session id, and only the channels the registry gives each session', (core) => {
  const p = project({});
  watch(core, p, { sessionId: 'sess-a' }).tick(T);
  watch(core, p, { sessionId: 'sess-b' }).tick(T);
  p.append([L('Report')]);
  assert.deepEqual(itemsOf(settle(watch(core, p, { sessionId: 'sess-a' }), T + 1000)), ['Report@1']);
  assert.deepEqual(itemsOf(settle(watch(core, p, { sessionId: 'sess-b' }), T + 10000)), ['Report@1'], "session b lost the line to session a's cursor");
  assert.ok(fs.existsSync(path.join(p.stateRoot, 'sess-a')) && fs.existsSync(path.join(p.stateRoot, 'sess-b')));
  // ownership (register-all)
  const p2 = project({ channels: [{ inbox: 'ch/inbox.log', label: 'one' }, { inbox: 'ch/two.log', label: 'two' }] });
  const two = path.join(p2.root, 'ch', 'two.log');
  fs.writeFileSync(two, '');
  const reg = path.join(p2.root, '.agent-sessions.json');
  fs.writeFileSync(reg, JSON.stringify({ workers: { 'sess-a': { role: 'main', ownInboxes: [p2.inbox] }, 'sess-b': { role: 'worker', ownInboxes: [two] } } }));
  p2.env.AGENT_SESSIONS_PATH = reg;
  const wa = watch(core, p2, { sessionId: 'sess-a' }), wb = watch(core, p2, { sessionId: 'sess-b' });
  assert.deepEqual(wa.channels.map((c) => c.label), ['one']);
  assert.deepEqual(wb.channels.map((c) => c.label), ['two']);
  wa.tick(T); wb.tick(T);
  p2.append([L('Report')], two);
  assert.equal(settle(wa, T + 1000), null, "session a woke on session b's channel");
  assert.deepEqual(itemsOf(settle(wb, T + 1000)), ['Report@1']);
  // a session id cannot leave the state folder
  for (const id of ['../../x', '..', 'a/b\\c']) {
    const d = core.stateDirFor(p.root, id);
    assert.equal(path.dirname(d), p.stateRoot, `session id ${id} escaped: ${d}`);
  }
}, [
  ['one state folder for all sessions', [['return path.join(root, \'.agent\', STATE_DIRNAME, sessionKey(sessionId)); }', 'return path.join(root, \'.agent\', STATE_DIRNAME, \'default\'); }']]],
  ['ownership ignored', [['      else if (o === sessionId) channels.push(ch);\n', '      else if (true) channels.push(ch);\n']]],
]);

// ── fix round: line identity · rotation axes · de-duplication · bounds · clocks · sanitising · saved state · parity ──
const noId = (name, value = {}, extra = {}) => JSON.stringify({ ev: 'inbound', msg: Object.assign({ type: 'CUSTOM', name, agentId: 'peer-a', value }, extra) });
const linesOf = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
const writeLines = (file, ls) => fs.writeFileSync(file, ls.map((x) => x + '\n').join(''));
// A line built by make(pad) padded so its byte length equals target's.
function padTo(target, make) {
  const need = Buffer.byteLength(target) - Buffer.byteLength(make(''));
  assert.ok(need >= 0, 'padTo: the base line is already longer than the target');
  const out = make('p'.repeat(need));
  assert.equal(Buffer.byteLength(out), Buffer.byteLength(target));
  return out;
}
function probeApi(self) {
  const prev = process.env.SELF_AGENT_ID;
  process.env.SELF_AGENT_ID = self;
  try { return loadFresh(PROBE); } finally { if (prev === undefined) delete process.env.SELF_AGENT_ID; else process.env.SELF_AGENT_ID = prev; }
}

pinned('show-last prints a body only when the bytes at the recorded position still hash to the line that woke it', (core) => {
  const p = project({});
  const w = watch(core, p);
  w.tick(T);
  const mine = L('Zap', { targetAgentId: SELF, value: { mine: 'MINE-BODY-1', pad: 'q'.repeat(60) } });
  const listed = L('Report', { value: { t: 'LISTED-BODY-1' } });
  p.append([mine, listed]);
  assert.deepEqual(itemsOf(settle(w, T + 1000)), ['Zap@1', 'Report@2']);
  let s = w.showLast();
  assert.ok(s.ok && s.text.includes('MINE-BODY-1') && s.text.includes('LISTED-BODY-1'), 'unchanged lines must print:\n' + s.text);
  // the same positions now hold other lines of the same length: one addressed to someone else, one listed with another body
  const other = padTo(mine, (pad) => noId('Zap', { s: 'OTHER-PRIVATE', p: pad }, { targetAgentId: 'someone-else' }));
  const listed2 = padTo(listed, (pad) => noId('Report', { t: 'LISTED-BODY-2', p: pad }));
  writeLines(p.inbox, [other, listed2]);
  s = w.showLast();
  assert.ok(s.ok, s.error);
  assert.ok(!s.text.includes('OTHER-PRIVATE'), 'show-last printed a different line at the recorded position:\n' + s.text);
  assert.ok(!s.text.includes('LISTED-BODY-2'), 'show-last printed a changed listed line:\n' + s.text);
  assert.equal((s.text.match(/the line at this position changed/g) || []).length, 2, s.text);
}, [
  ['show-last trusts the position (no hash check)', [['if (bytes && lineKey(bytes) === r.lineHash) {', 'if (bytes) {']]],
]);

pinned('rotation identity, head axis: the bytes before the offset are the same but the head differs → a new stream, read from its start', (core) => {
  const p = project({});
  const tail = noId('AgentHello', { pad: 'x'.repeat(600) });          // noise; its last 256 bytes are the anchor
  p.append([L('Report', { msgId: 'head-1' }), tail]);
  const w = watch(core, p);
  w.tick(T);
  // same length first line (so the anchor lands on the same bytes), different bytes → only the head hash differs
  writeLines(p.inbox, [L('Report', { msgId: 'head-2' }), tail, L('Delegate', { msgId: 'head-3' })]);
  assert.deepEqual(itemsOf(settle(w, T + 1000)), ['Report@1', 'Delegate@3']);
}, [
  ['ignore headHash', [['  const sameHead = sha(preadAll(fd, 0, cur.headLen)) === cur.headHash;', '  const sameHead = true;']]],
]);

pinned('rotation identity, anchor axis: the first 4 KiB are the same but the bytes before the offset differ → a new stream, read from its start', (core) => {
  const p = project({});
  const head = noId('AgentHello', { pad: 'y'.repeat(5000) });         // noise longer than the 4 KiB head
  p.append([head, L('Report', { msgId: 'anc-1' })]);
  const w = watch(core, p);
  w.tick(T);
  writeLines(p.inbox, [head, L('Report', { msgId: 'anc-2' }), L('Delegate', { msgId: 'anc-3' })]);
  assert.deepEqual(itemsOf(settle(w, T + 1000)), ['Report@2', 'Delegate@3']);
}, [
  ['ignore anchorHash', [['  const sameAnchor = sha(preadAll(fd, cur.byteOffset - anchorLen, anchorLen)) === cur.anchorHash;', '  const sameAnchor = true;']]],
]);

pinned('msgId de-duplication: a re-delivered msgId (other bytes) does not wake again; a new msgId does', (core) => {
  const p = project({});
  const w = watch(core, p);
  w.tick(T);
  p.append([L('Report', { msgId: 'dup-1' })]);
  assert.deepEqual(itemsOf(settle(w, T + 1000)), ['Report@1']);
  p.append([L('Report', { msgId: 'dup-1', value: { redelivered: true } })]);
  assert.equal(settle(w, T + 10000), null, 'a re-delivered msgId woke again');
  p.append([L('Report', { msgId: 'dup-2' })]);
  assert.deepEqual(itemsOf(settle(w, T + 20000)), ['Report@3']);
}, [
  ['no msgId dedupe', [['const dupId = c.idKey != null && ctx.ids.has(c.idKey);', 'const dupId = false;']]],
]);

pinned('a single line longer than the scan cap is stepped over unparsed (its tail is not read as a line); the line after it wakes', (core) => {
  const p = project({});
  const w = watch(core, p, { scanCapBytes: MIB });
  w.tick(T);
  // the cap boundary falls exactly where a complete JSON object starts inside the oversized line
  fs.appendFileSync(p.inbox, 'z'.repeat(MIB) + L('Report', { msgId: 'hidden-tail' }) + '\n' + L('Delegate') + '\n');
  const wakes = [];
  for (let i = 0; i < 6; i++) { const r = w.tick(T + 1000 + i * 3000); if (r.wake) { w.commit(r.wake); wakes.push(r.wake); } }
  assert.equal(wakes.length, 1, 'wakes: ' + wakes.map((x) => itemsOf(x).join(',')).join(' | '));
  assert.deepEqual(itemsOf(wakes[0]), ['Delegate@2']);
  assert.match(wakes[0].text, /a single line over 1 MiB skipped unparsed/);
}, [
  ['no skipToNewline', [['    if (skip) {\n', '    if (false) {\n']]],
]);

pinned('rotation to a file over the scan cap: one «not classified» notice, then the watch runs from its end', (core) => {
  const p = project({});
  p.append([noise()]);
  const w = watch(core, p, { scanCapBytes: MIB });
  w.tick(T);
  fs.renameSync(p.inbox, p.inbox + '.1');
  const filler = Array.from({ length: 1400 }, () => noise(1000));     // ~1.4 MiB
  filler.splice(10, 0, L('Report', { msgId: 'inside-unclassified' }));
  writeLines(p.inbox, filler);
  assert.ok(fs.statSync(p.inbox).size > MIB);
  const r = settle(w, T + 1000);
  assert.ok(r, 'no notice');
  assert.equal(r.items.length, 0, 'the over-cap rotated file was classified: ' + itemsOf(r));
  assert.match(r.text, /the inbox was replaced and the new file is \d+\.\d MiB \(over the 1 MiB scan cap\) — not classified; watching from its end/);
  assert.equal(settle(w, T + 10000), null, 'the notice repeated');
  p.append([L('Delegate')]);
  assert.deepEqual(itemsOf(settle(w, T + 20000)).map((x) => x.split('@')[0]), ['Delegate']);
}, [
  ['rotation over-cap path removed', [['        if (st.size > ctx.cap) {\n          const end', '        if (false) {\n          const end']]],
]);

pinned('no replay after a tail-preserving trim or an in-place rewrite — msgId-less lines and never-woken baseline lines included', (core) => {
  // (a) msgId-less lines that woke, then a trim that keeps the last two
  const p = project({});
  const w = watch(core, p);
  w.tick(T);
  p.append([noId('AgentHello'), noId('AgentHello'), noId('Report', { t: 1 }), noId('Delegate', { t: 2 })]);
  assert.deepEqual(itemsOf(settle(w, T + 1000)), ['Report@3', 'Delegate@4']);
  writeLines(p.inbox, linesOf(p.inbox).slice(-2));
  assert.equal(settle(w, T + 10000), null, 'the trimmed file replayed msgId-less lines');
  // past the replayed range the stream is live again: the same bytes appended later are a new message and wake
  const fillTo = fs.statSync(p.inbox).size;
  const pad = Array.from({ length: 6 }, () => noise(40));
  p.append(pad);
  assert.ok(fs.statSync(p.inbox).size > fillTo * 2);
  p.append([noId('Report', { t: 1 })]);
  assert.deepEqual(itemsOf(settle(w, T + 20000)), ['Report@9']);
  // (b) baseline lines (before the first arm, never woken) with msgIds, then the head line trimmed off
  const p2 = project({});
  p2.append([L('Report'), L('Delegate'), noise()]);
  const w2 = watch(core, p2);
  w2.tick(T);
  writeLines(p2.inbox, linesOf(p2.inbox).slice(1));
  assert.equal(settle(w2, T + 1000), null, 'a baseline line replayed after the trim');
  // (c) an in-place rewrite whose empty moment a poll sees, regrown with the old content plus one new line
  const p3 = project({});
  p3.append([L('Report'), L('Delegate')]);
  const w3 = watch(core, p3);
  w3.tick(T);
  const old = fs.readFileSync(p3.inbox);
  fs.truncateSync(p3.inbox, 0);
  assert.equal(w3.tick(T + 500).wake, null);
  fs.writeFileSync(p3.inbox, Buffer.concat([old, Buffer.from(L('Command') + '\n')]));
  assert.deepEqual(itemsOf(settle(w3, T + 1000)), ['Command@3']);
}, [
  ['no replay guard', [['const replay = guardUntil != null && byteStart < guardUntil && ctx.lines.has(lk);', 'const replay = false;']]],
  ['guard everywhere (identical repeats never wake)', [['const replay = guardUntil != null && byteStart < guardUntil && ctx.lines.has(lk);', 'const replay = ctx.lines.has(lk);']]],
  ['baseline not remembered', [['      const c = classifyLine(lineBuf, ch, ctx);\n      if (!c) continue;\n',
    '      if (!cur && !(backlogAfter != null && lineNo > backlogAfter)) continue;\n      const c = classifyLine(lineBuf, ch, ctx);\n      if (!c) continue;\n']]],
]);

pinned('clocks: the coalescing window runs on the monotonic clock (a wall-clock step back does not stall a batch, a step forward does not ripen it)', (core) => {
  const p = project({});
  const w = watch(core, p);
  w.tick(T, 0);
  p.append([L('Report')]);
  assert.equal(w.tick(T + 1000, 1000).wake, null);
  const r = w.tick(T + 1000 - HOUR_MS + 4000, 5000);                  // wall stepped back an hour; 4 s passed
  assert.ok(r.wake, 'a wall-clock step back stalled the pending batch');
  assert.deepEqual(itemsOf(r.wake), ['Report@1']);
  w.commit(r.wake);
  p.append([L('Delegate')]);
  assert.equal(w.tick(T + 10000, 10000).wake, null);
  assert.equal(w.tick(T + 10000 + 2 * HOUR_MS, 11000).wake, null, 'a wall-clock step forward ripened the window after 1 s');
  assert.deepEqual(itemsOf(w.tick(T + 13000 + 2 * HOUR_MS, 14000).wake), ['Delegate@2']);
}, [
  ['wall clock for the window', [['const mono = Number.isFinite(monoArg) ? monoArg : now;', 'const mono = now;']]],
]);

pinned('names and senders are peer-chosen: credential-looking strings are masked and control characters replaced (notice and show-last head)', (core) => {
  const p = project({});
  const w = watch(core, p);
  w.tick(T);
  const KEY_N = 'ck-' + 'ZZZZYYYYXXXX9876';
  const KEY_S = 'sk-' + 'AAAABBBBCCCCDDDD1234';
  p.append([
    L(KEY_N, { targetAgentId: SELF, value: { a: 1 } }),
    L('Zap\u001b[2J\u0007', { targetAgentId: SELF, agentId: KEY_S + '\u001b]0;x\u0007' }),
  ]);
  const wake = settle(w, T + 1000);
  assert.ok(wake, 'no wake');
  const s = w.showLast();
  assert.ok(s.ok, s.error);
  for (const [label, text] of [['notice', wake.text], ['show-last', s.text]]) {
    for (const k of [KEY_N, KEY_S]) assert.ok(!text.includes(k.slice(3)), `${label} printed ${k.slice(0, 3)}… unmasked:\n${text}`);
    assert.ok(!/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/.test(text), `${label} carries a control character: ${JSON.stringify(text)}`);
  }
  assert.match(wake.text, /line 2 Zap\?\[2J\? from=sk-/);
}, [
  ['no sanitising', [["  let t = String(s == null ? '' : s);\n  if (typeof redact === 'function')", "  return clip(s, n);\n  let t = String(s == null ? '' : s);\n  if (typeof redact === 'function')"]]],
]);

pinned('a malformed saved cursor is dropped (one note) and the channel re-baselined at its end — no stall, no replay', (core) => {
  const p = project({});
  let w = watch(core, p);
  w.tick(T);
  const sf = path.join(core.stateDirFor(p.root, 'sess-a'), 'state.json');
  const edit = (fn) => { const st = JSON.parse(fs.readFileSync(sf, 'utf8')); for (const k of Object.keys(st.cursors)) fn(st.cursors[k]); fs.writeFileSync(sf, JSON.stringify(st)); };
  edit((c) => { c.byteOffset = -5; });
  w = watch(core, p);
  assert.ok(w.notes.some((n) => /saved cursor malformed/.test(n)), JSON.stringify(w.notes));
  w.tick(T + 1000);
  p.append([L('Report')]);
  assert.deepEqual(itemsOf(settle(w, T + 2000)), ['Report@1'], 'a negative offset stalled the channel');
  // a cursor missing headLen (older or partial state) must not replay the file
  const p2 = project({});
  p2.append([L('Report'), L('Delegate')]);
  w = watch(core, p2);
  w.tick(T);
  const sf2 = path.join(core.stateDirFor(p2.root, 'sess-a'), 'state.json');
  const st2 = JSON.parse(fs.readFileSync(sf2, 'utf8'));
  for (const k of Object.keys(st2.cursors)) delete st2.cursors[k].headLen;
  st2.seen = []; st2.lineSeen = [];                                    // only the cursor check may keep it quiet
  fs.writeFileSync(sf2, JSON.stringify(st2));
  assert.equal(settle(watch(core, p2), T + 1000), null, 'a cursor without headLen replayed the file');
}, [
  ['saved cursors not checked', [['        if (validCursor(j.cursors[k])) s.cursors[k] = j.cursors[k];', '        if (true) s.cursors[k] = j.cursors[k];']]],
]);

pinned('the watcher adds no rule of its own: a line the probe classifies meaningful wakes it (an inbound line carrying the own agentId included)', (core) => {
  const p = project({});
  const w = watch(core, p);
  w.tick(T);
  const line = L('Report', { agentId: SELF });
  assert.ok(probeApi(SELF).classifyMeaningful(JSON.parse(line)), 'precondition: the probe classifies the line as meaningful');
  p.append([line]);
  assert.deepEqual(itemsOf(settle(w, T + 1000)), ['Report@1']);
}, [
  ['own echo dropped (a rule of its own)', [["  const m = (o.msg && typeof o.msg === 'object') ? o.msg : o;\n  const id = m.msgId || m.id;",
    "  const m = (o.msg && typeof o.msg === 'object') ? o.msg : o;\n  if (ch.selfAgentId && m.agentId === ch.selfAgentId) return null;\n  const id = m.msgId || m.id;"]]],
]);

pinned('relative ownInboxes resolve against the current directory, as the probe resolves them', (core) => {
  const p = project({});
  const sub = path.join(p.root, 'sub');
  fs.mkdirSync(sub);
  const reg = path.join(p.root, '.agent-sessions.json');
  fs.writeFileSync(reg, JSON.stringify({ workers: { 'sess-a': { role: 'main', ownInboxes: [path.join('..', 'ch', 'inbox.log')] } } }));
  p.env.AGENT_SESSIONS_PATH = reg;
  const w = watch(core, p, { cwd: sub });
  assert.equal(w.status, 'armed', w.errors.join('; '));
  assert.deepEqual(w.channels.map((c) => c.label), ['hub']);
}, [
  ['ownInboxes against the project root', [['  const base = path.resolve(opts.cwd || process.cwd());', '  const base = cfgR.root;']]],
]);

// ── fix round 2: replay-guard state across re-arms · peer token shapes · saved-state shape · wake text ─────────────
const LINE_SEEN_MUTANT = ['lineSeen not persisted', [['    st.seen = ids.list(); st.lineSeen = lines.list();', '    st.seen = ids.list();']]];
const GUARD_CARRY_MUTANT = ['guardUntil not carried in cursor', [['const extraAt = (off, more) => Object.assign({}, guardUntil != null && guardUntil > off ? { guardUntil } : null, more || null);',
  'const extraAt = (off, more) => Object.assign({}, more || null);']]];

pinned('re-arm after a tail-preserving trim (msgId-less lines): a new watcher object wakes on the one new line only', (core) => {
  const p = project({});
  p.append([noId('AgentHello', { pad: 'h'.repeat(80) }), noId('Report', { a: 1 }), noId('Delegate', { b: 2 })]);
  watch(core, p).tick(T);                                             // baseline (never woken); that watcher is gone
  writeLines(p.inbox, linesOf(p.inbox).slice(-2).concat([noId('Command', { c: 3 })]));
  assert.deepEqual(itemsOf(settle(watch(core, p), T + 1000)), ['Command@3'], 'the re-armed watcher replayed the trimmed lines');
}, [LINE_SEEN_MUTANT]);

pinned('an in-place rewrite whose empty moment is seen for two ticks (same watcher, and across a re-arm): old msgId-less lines do not replay, the new line wakes', (core) => {
  for (const rearm of [false, true]) {
    const p = project({});
    const old = [noId('Report', { a: 1 }), noId('Delegate', { b: 2 })];
    p.append(old);
    let w = watch(core, p);
    w.tick(T);
    fs.truncateSync(p.inbox, 0);
    assert.equal(w.tick(T + 1000).wake, null);
    assert.equal(w.tick(T + 2000).wake, null);                         // still empty: the cursor is now written at offset 0
    if (rearm) w = watch(core, p);
    writeLines(p.inbox, old.concat([noId('Command', { c: 3 })]));
    assert.deepEqual(itemsOf(settle(w, T + 3000)), ['Command@3'], `${rearm ? 'across a re-arm' : 'same watcher'}: old lines replayed`);
  }
}, [LINE_SEEN_MUTANT, GUARD_CARRY_MUTANT]);

pinned("names and senders: token shapes outside the probe's masking are masked too (notice and show-last head); hyphenated ids stay readable", (core) => {
  const p = project({});
  const w = watch(core, p);
  w.tick(T);
  const secrets = [
    'ghp_' + 'Abcdefghijklmnopqrstuvwxyz0123456789',
    'xoxb-' + '1234567890-abcdefghijkl',
    'github_pat_' + '11ABCDEFG0abcdefghijkl_mnopqrstuvwxyzABCDEFGH0123456789',
    'AKIA' + 'ABCDEFGHIJ012345',
    'AIza' + 'SyA1234567890abcdefghijklmnopqrstu',
    'sk-ant-' + 'api03-abcdefghijk',
    'deadbeef'.repeat(5),
    'Q2xhdWRlQ29kZVRlc3RUb2tlbjEyMzQ1Njc4OTA=',
  ];
  const keep = ['build-agent-board-observer-worker-02', 'Board-Observer-Worker-2026-12-17'];
  const msg = (m) => JSON.stringify({ ev: 'inbound', msg: Object.assign({ targetAgentId: SELF, value: { x: 1 } }, m) });
  p.append([msg({ name: secrets[0], agentId: secrets[1] })]
    .concat(secrets.slice(2).map((k) => msg({ name: 'Zap', agentId: k })))
    .concat(keep.map((k) => msg({ name: 'Zip', agentId: k }))));
  const wake = settle(w, T + 1000);
  assert.ok(wake, 'no wake');
  assert.equal(wake.items.length, 1 + secrets.length - 2 + keep.length);
  const heads = w.showLast().text.split('\n').filter((l) => l.startsWith('--- ')).join('\n');
  for (const [label, text] of [['notice', wake.text], ['show-last head', heads]]) {
    for (const k of secrets) assert.ok(!text.includes(k.slice(-12)), `${label} printed ${k.slice(0, 5)}… unmasked:\n${text}`);
    for (const k of keep) assert.ok(text.includes('from=' + k), `${label} masked the readable id ${k}:\n${text}`);
  }
}, [
  ['no token masking', [['  if (mask) t = maskTokens(t);\n', '']]],
  ['long opaque runs not masked', [['  return t.replace(LONG_RUN_RE, (m) => (opaqueRun(m) ? maskTag(m) : m));', '  return t;']]],
  ['every long run masked (hyphenated ids too)', [['const opaqueRun = (m) =>', 'const opaqueRun = (m) => true ||']]],
]);

pinned('saved cursors: a prototype-less map filled from validated entries only — an own "__proto__" key in the state file supplies no cursor', (core) => {
  const p = project({});
  watch(core, p).tick(T);
  const sf = path.join(core.stateDirFor(p.root, 'sess-a'), 'state.json');
  const st = JSON.parse(fs.readFileSync(sf, 'utf8'));
  const key = Object.keys(st.cursors)[0];
  const bad = Object.assign({}, st.cursors[key], { byteOffset: -5 });
  st.cursors = {};
  fs.writeFileSync(sf, JSON.stringify(st).replace('"cursors":{}', '"cursors":{"__proto__":' + JSON.stringify({ [key]: bad }) + '}'));
  const w = watch(core, p);
  const notes = [];
  notes.push(...w.tick(T + 1000).notes);
  p.append([L('Report')]);
  const wakes = [];
  for (const dt of [2000, 6000]) { const r = w.tick(T + dt); notes.push(...r.notes); if (r.wake) { wakes.push(r.wake); w.commit(r.wake); } }
  assert.deepEqual(notes.filter((n) => /read failed/.test(n)), [], 'an inherited cursor was used');
  assert.deepEqual(wakes.map(itemsOf), [['Report@1']]);
}, [
  ['cursors kept as parsed, copied onto a plain object', [
    ['      for (const k of Object.keys(j.cursors)) {\n        if (validCursor(j.cursors[k])) s.cursors[k] = j.cursors[k];\n        else s.dropped.push(k);\n      }\n',
      '      s.cursors = j.cursors;\n      for (const k of Object.keys(j.cursors)) if (!validCursor(j.cursors[k])) s.dropped.push(k);\n'],
    ['  const work = { cursors: Object.assign(Object.create(null), st.cursors) };', '  const work = { cursors: Object.assign({}, st.cursors) };'],
  ]],
]);

pinned('held references from the state file: non-objects are dropped and names re-sanitised; the held wake carries its text', (core) => {
  const p = project({});
  watch(core, p).tick(T);
  const sf = path.join(core.stateDirFor(p.root, 'sess-a'), 'state.json');
  const st = JSON.parse(fs.readFileSync(sf, 'utf8'));
  const TOKEN = 'ghp_' + 'Zyxwvutsrqponmlkjihg9876543210';
  st.held = { count: 4, hour: Math.floor(T / HOUR_MS) - 1, items: [null, 5, 'x', { channel: 'hub', name: 'X\u001b[2J' + TOKEN, lineNo: 1 }] };
  fs.writeFileSync(sf, JSON.stringify(st));
  const w = watch(core, p);
  const r = w.tick(T + 1000);
  assert.deepEqual(r.notes.filter((n) => /tick failed/.test(n)), []);
  assert.ok(r.wake && typeof r.wake.text === 'string', 'no held wake with text');
  assert.equal(r.wake.kind, 'held');
  assert.ok(!/\u001b/.test(r.wake.text), 'a control character from the state file reached the notice: ' + JSON.stringify(r.wake.text));
  assert.ok(!r.wake.text.includes(TOKEN.slice(-12)), 'a token from the state file reached the notice:\n' + r.wake.text);
  assert.match(r.wake.text, /held: 1 meaningful — line 1 \(X\?\[2J/);
}, [
  ['held items not filtered', [['j.held.items.filter(heldItemOk).slice(0, REFS_MAX).map(heldItemShape)', 'j.held.items.slice(0, REFS_MAX)']]],
  ['held names not re-sanitised', [['  st.held.items = st.held.items.map(', '  if (false) st.held.items = st.held.items.map(']]],
]);

pinned('a wake is returned only with its text: a notice that fails to format stays pending (note) and wakes on the next good tick', (core) => {
  const p = project({});
  const w = watch(core, p);
  w.tick(T, 0);
  p.append([L('Report')]);
  assert.equal(w.tick(T, 1000).wake, null);
  const bad = w.tick(9e15, 6000);                                      // a wall clock past the Date range: no timestamp can be printed
  assert.equal(bad.wake, null, 'a wake without text was returned');
  assert.ok(bad.notes.some((n) => /tick failed/.test(n)), JSON.stringify(bad.notes));
  const r = w.tick(T + 7000, 7000);
  assert.deepEqual(itemsOf(r.wake), ['Report@1']);
  assert.match(r.wake.text, /line 1 Report from=peer-a/);
}, [
  ['wake returned before its text', [['        wake.readCommand = readCommandFor(w);\n', '        out.wake = wake;\n        wake.readCommand = readCommandFor(w);\n']]],
]);
