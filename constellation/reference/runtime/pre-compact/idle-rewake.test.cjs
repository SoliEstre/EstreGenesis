#!/usr/bin/env node
// idle-rewake.test.cjs — behaviour tests for the idle-rewake Stop hook (run: node --test idle-rewake.test.cjs).
//
// Every case spawns the real hook as the harness does: a JSON object on stdin
// ({ session_id, transcript_path, cwd }), CLAUDE_PROJECT_DIR pointing at a throw-away project, a
// tiny IDLE_REWAKE_MIN and a fast IDLE_REWAKE_POLL_MS so a full idle wait takes well under a second.
// Transcript entries use the shapes Claude Code writes (observed on 2.1.335, sanitised): skill
// expansion, Stop hook feedback, peer messages and subagent hand-backs (as `user` entries and as
// queued_command attachments with origin.kind "peer"), task notifications, prompts queued during a
// running turn, person prompts with origin.kind "human", the rewake's own entry (a task-notification
// wrapper around «Stop hook blocking error …»), the Stop input's background_tasks, and the
// untimestamped metadata block that ends every turn. Fired scheduled prompts follow the shape observed
// on 2.1.246 (isMeta, no origin) and the fields Claude Code 2.1.322 queues them with; a fired scheduled
// slash command follows the slash-command shape (not isMeta, no origin). A clock-jump case preloads a
// Date.now override.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

// IDLE_REWAKE_HOOK_UNDER_TEST runs the suite against another copy of the hook (an older revision, a
// mutated copy) — a new test must fail there before it can pass here.
const HOOK = process.env.IDLE_REWAKE_HOOK_UNDER_TEST || path.join(__dirname, 'idle-rewake.cjs');
const MARKER = '[idle-rewake]';
const SID = 'sess-a';
const TINY = '0.01'; // 0.6 s
const WAKE_TEXT = 'Stop hook blocking error from command "Stop": ' + MARKER + ' No activity for 0.01 minutes';

const made = [];
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });

function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-rewake-'));
  made.push(dir);
  fs.mkdirSync(path.join(dir, '.agent'));
  const transcript = path.join(dir, 'transcript.jsonl');
  fs.writeFileSync(transcript, '');
  return { dir, transcript, stateDir: path.join(dir, '.agent', '.idle-rewake-state'), cfg: path.join(dir, '.agent', 'idle-rewake.json') };
}
const paths = (p, sid = SID) => ({ state: path.join(p.stateDir, sid + '.json'), log: path.join(p.stateDir, sid + '.log') });
const readLog = (p, sid) => { try { return fs.readFileSync(paths(p, sid).log, 'utf8'); } catch { return ''; } };
const readState = (p, sid) => JSON.parse(fs.readFileSync(paths(p, sid).state, 'utf8'));
const writeState = (p, s, sid) => { fs.mkdirSync(p.stateDir, { recursive: true }); fs.writeFileSync(paths(p, sid).state, JSON.stringify(s)); };
const appendEntry = (p, entry) => fs.appendFileSync(p.transcript, JSON.stringify(entry) + '\n');
const iso = (ms = Date.now()) => new Date(ms).toISOString();
// userEntry stamps `version` 2.1.207 — the last Claude Code version measured to write a typed prompt
// without an origin — so that every exclusion of the unflagged shape is exercised by rule (b) itself and
// not passed by its version gate. Entries of current versions set `version` explicitly; `version:
// undefined` leaves it out.
const LEGACY = '2.1.207';
const userEntry = (content, extra = {}) => ({ type: 'user', isSidechain: false, version: LEGACY, timestamp: iso(), message: { role: 'user', content }, ...extra });
const assistantEntry = (text, extra = {}) => ({ type: 'assistant', isSidechain: false, timestamp: iso(), message: { role: 'assistant', content: [{ type: 'text', text }] }, ...extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Spawn the hook; resolves { code, stderr, ms }. code is 'timeout' when the hook outlived `timeoutMs`.
// `input` replaces the stdin object (to drop session_id or transcript_path); `hook` runs another file;
// `nodeArgs` go before the hook path (a --require preload).
function run(p, { env = {}, args = [], sid = SID, input, timeoutMs = 15000, hook = HOOK, nodeArgs = [] } = {}) {
  const base = { ...process.env };
  for (const k of ['IDLE_REWAKE', 'IDLE_REWAKE_FILE', 'IDLE_REWAKE_MIN', 'IDLE_REWAKE_POLL_MS', 'IDLE_REWAKE_ROUTE_WAIT_MS', 'CLAUDE_CODE_ENTRYPOINT',
    'CLAUDE_CODE_SESSION_ATTENDED', 'CLAUDE_CONFIG_DIR', 'IDLE_REWAKE_HOOK_UNDER_TEST', 'NODE_OPTIONS']) delete base[k];
  // CLAUDE_CONFIG_DIR points at a per-project folder so the real user settings never take part.
  const merged = { ...base, CLAUDE_PROJECT_DIR: p.dir, CLAUDE_CONFIG_DIR: path.join(p.dir, 'user-config'), CLAUDE_CODE_ENTRYPOINT: 'cli',
    IDLE_REWAKE_MIN: TINY, IDLE_REWAKE_POLL_MS: '50', IDLE_REWAKE_ROUTE_WAIT_MS: '50', ...env };
  for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
  const child = spawn(process.execPath, [...nodeArgs, hook, ...args], { env: merged, stdio: ['pipe', 'pipe', 'pipe'] });
  const t0 = Date.now();
  let stderr = '';
  child.stderr.on('data', (b) => { stderr += b; });
  child.stdin.end(JSON.stringify(input || { session_id: sid, transcript_path: p.transcript, cwd: p.dir }));
  return new Promise((resolve) => {
    const timer = setTimeout(() => { child.kill(); resolve({ code: 'timeout', stderr, ms: Date.now() - t0 }); }, timeoutMs);
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, stderr, ms: Date.now() - t0 }); });
  });
}
async function waitForLog(p, re, sid, timeoutMs = 10000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) { if (re.test(readLog(p, sid))) return true; await sleep(20); }
  throw new Error('log never matched ' + re + '; log:\n' + readLog(p, sid));
}
// The state of a sleeper is superseded the way a newer Stop does it: a different token.
const supersede = (p, sid) => { const s = readState(p, sid); fs.writeFileSync(paths(p, sid).state, JSON.stringify({ ...s, token: 'newer-stop' })); };

// The wake entry as observed (Claude Code 2.1.335): a non-meta user entry with origin.kind
// "task-notification" whose string content wraps the hook's stderr; the turn's tool results share
// its promptId.
const realWake = (ms, promptId) => userEntry('<task-notification>\n<summary>Stop hook feedback</summary>\n</task-notification>\n'
  + '<system-reminder>\nStop hook blocking error from command "Stop": ' + MARKER + ' No activity for 50 minutes — run /before-compact\n</system-reminder>',
{ timestamp: iso(ms), promptId, origin: { kind: 'task-notification', producer: 'session-task' }, turnOrigin: 'task_notification', promptSource: 'system' });

// A project whose last Stop produced a rewake: lastRewakeAt set in the past (and, as the hook writes
// it, rewakeOffset = the transcript's size just before the wake entry; `offset: false` leaves it out,
// for the timestamp fallback), followed in the transcript by the rewake turn's own entries (the
// observed wake shape, promptId `pw`, one tool call `toolu_w` whose result shares the promptId).
function afterRewake({ offset = true } = {}) {
  const p = project();
  const since = Date.now() - 60000;
  appendEntry(p, userEntry('the prompt before the idle stretch', { timestamp: iso(since - 3100000), promptId: 'p0', origin: { kind: 'human' } }));
  writeState(p, { token: 'old', armedAt: since - 3000000, route: 'settings', lastRewakeAt: since, ...(offset ? { rewakeOffset: fs.statSync(p.transcript).size } : {}) });
  appendEntry(p, realWake(since + 1000, 'pw'));
  appendEntry(p, assistantEntry('', { timestamp: iso(since + 1500), message: { id: 'mw', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_w', name: 'Bash', input: {} }] } }));
  appendEntry(p, userEntry([{ type: 'tool_result', tool_use_id: 'toolu_w', content: 'Command running in background' }], { timestamp: iso(since + 1600), promptId: 'pw' }));
  appendEntry(p, assistantEntry('updating the card', { timestamp: iso(since + 2000) }));
  return { p, since };
}
const taskNotification = (ms, toolUseId, promptId) => userEntry('<task-notification>\n<task-id>t1</task-id>\n<tool-use-id>' + toolUseId
  + '</tool-use-id>\n<status>completed</status>\n</task-notification>', { timestamp: iso(ms), promptId, origin: { kind: 'task-notification', producer: 'session-task' }, turnOrigin: 'task_notification' });
// A subagent hand-back as observed: origin.from / origin.senderTaskId = the subagent's agent id (the
// id the launching Agent tool result reports as «agentId: …»), origin.handbackToolUseId = the
// subagent's own SubagentHandback call, an id that never appears in the parent transcript.
const handback = (ms, agentId, promptId) => userEntry('Another Claude session sent a message:\n<agent-message from="' + agentId + '">\n[Subagent hand-back] report\n</agent-message>', {
  timestamp: iso(ms), promptId, isMeta: true, origin: { kind: 'peer', from: agentId, senderTaskId: agentId, handback: true, handbackToolUseId: 'toolu_own_' + agentId }, turnOrigin: 'peer' });
// A plain (non-hand-back) message from a subagent.
const subagentMessage = (ms, agentId, promptId) => userEntry('Another Claude session sent a message:\n<agent-message from="' + agentId + '">\nprogress\n</agent-message>', {
  timestamp: iso(ms), promptId, isMeta: true, origin: { kind: 'peer', from: agentId, senderTaskId: agentId }, turnOrigin: 'peer' });
// The launch of a background subagent: an Agent tool call and its result, under `promptId`.
function launchAgent(p, ms, toolUseId, agentId, promptId, { viaText = true } = {}) {
  appendEntry(p, assistantEntry('', { timestamp: iso(ms), message: { id: 'm-' + toolUseId, role: 'assistant', content: [{ type: 'tool_use', id: toolUseId, name: 'Agent', input: {} }] } }));
  const text = viaText ? 'Async agent launched successfully.\nagentId: ' + agentId + ' (internal ID)' : 'Async agent launched successfully.';
  appendEntry(p, userEntry([{ type: 'tool_result', tool_use_id: toolUseId, content: [{ type: 'text', text }] }],
    { timestamp: iso(ms + 100), promptId, ...(viaText ? {} : { toolUseResult: { isAsync: true, status: 'async_launched', agentId } }) }));
}
// The loop guard holds: not armed (exit 0 at once, not 2 after the tiny wait), no new generation token,
// lastRewakeAt still set, and the log says why.
const GUARD_HOLDS = /not armed: no human prompt since the last rewake/;
const rewakeGuardHolds = async (p) => {
  const r = await run(p);
  assert.equal(r.code, 0, 'must not arm: ' + r.stderr + '\n' + readLog(p));
  assert.equal(readState(p).token, 'old', 'no new generation token');
  assert.equal(typeof readState(p).lastRewakeAt, 'number', 'the loop guard stays set');
  assert.match(readLog(p), GUARD_HOLDS);
};
const rewakeGuardOpens = async (p) => {
  const r = await run(p);
  assert.equal(r.code, 2, r.stderr + readLog(p));
  assert.match(readLog(p), /lastRewakeAt cleared/);
};

// ---------------------------------------------------------------- basic cycle

test('idle for the whole wait: exit 2, marker on stderr, lastRewakeAt and route written', async () => {
  const p = project();
  appendEntry(p, userEntry('hello'));
  const before = Date.now();
  const r = await run(p);
  assert.equal(r.code, 2, r.stderr);
  assert.ok(r.stderr.includes(MARKER), r.stderr);
  assert.ok(r.stderr.includes('0.01 minutes'), '{min} is replaced: ' + r.stderr);
  const s = readState(p);
  assert.equal(typeof s.lastRewakeAt, 'number');
  assert.ok(s.lastRewakeAt >= before);
  assert.equal(s.lastRewakeAt, s.armedAt, 'lastRewakeAt is the arming time of the sleeper that fired');
  assert.equal(s.rewakeOffset, fs.statSync(p.transcript).size, 'the rewake records the transcript size');
  assert.equal(s.route, 'settings');
  assert.match(readLog(p), /armed \S+ for 0\.01 min \(settings route\)[\s\S]*rewake /);
});

test('a newer Stop supersedes the sleeper: exit 0', async () => {
  const p = project();
  const pending = run(p, { env: { IDLE_REWAKE_MIN: '0.1' } }); // 6 s wait
  await waitForLog(p, /armed /);
  supersede(p);
  const r = await pending;
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.ok(r.ms < 5000, 'stood down within a poll, not at the end of the wait (' + r.ms + ' ms)');
  assert.match(readLog(p), /stand down \S+: superseded/);
  assert.equal(readState(p).lastRewakeAt, undefined);
});

// ---------------------------------------------------------------- D3 running turn

// The clock rule is tested with a transcript whose position is lost: it holds a padding line when the
// hook starts and is emptied after arming (as if replaced), so the file is shorter than at hook start
// and only timestamps (and the mtime fallback) can tell.
const PAD = JSON.stringify({ type: 'cost-state', pad: 'x'.repeat(4096) }) + '\n';
const padTranscript = (p) => { fs.writeFileSync(p.transcript, PAD); };
const loseThePosition = (p) => { fs.writeFileSync(p.transcript, ''); };

test('D3 position: a user line appended after the hook started stands it down, whatever its timestamp', async () => {
  const p = project();
  appendEntry(p, userEntry('before', { timestamp: iso(Date.now() - 60000) }));
  const pending = run(p, { env: { IDLE_REWAKE_MIN: '0.02' } });
  await waitForLog(p, /armed /);
  appendEntry(p, userEntry('typed during the wait, clock skewed', { timestamp: iso(Date.now() - 3600000) }));
  const r = await pending;
  assert.equal(r.code, 0, r.stderr);
  assert.match(readLog(p), /stand down \S+: transcript entry appended since the hook started/);
  assert.equal(readState(p).lastRewakeAt, undefined);
});

test('D3 clock: a prompt entry 5 s after arming stands the sleeper down (no grace)', async () => {
  const p = project();
  padTranscript(p);
  const pending = run(p, { env: { IDLE_REWAKE_MIN: '0.02' } });
  await waitForLog(p, /armed /);
  loseThePosition(p);
  appendEntry(p, userEntry('next prompt', { timestamp: iso(readState(p).armedAt + 5000) }));
  const r = await pending;
  assert.equal(r.code, 0, r.stderr);
  assert.match(readLog(p), /stand down \S+: transcript entry after arming/);
  assert.equal(readState(p).lastRewakeAt, undefined);
});

test('D3 clock: an assistant entry 1 ms after arming also stands it down', async () => {
  const p = project();
  padTranscript(p);
  const pending = run(p, { env: { IDLE_REWAKE_MIN: '0.02' } });
  await waitForLog(p, /armed /);
  loseThePosition(p);
  appendEntry(p, assistantEntry('still working', { timestamp: iso(readState(p).armedAt + 1) }));
  assert.equal((await pending).code, 0);
  assert.match(readLog(p), /transcript entry after arming/);
});

test('D3 clock: a lagging older line after the newer entry does not hide it (timestamps are not monotonic)', async () => {
  const p = project();
  padTranscript(p);
  const pending = run(p, { env: { IDLE_REWAKE_MIN: '0.02' } });
  await waitForLog(p, /armed /);
  loseThePosition(p);
  const armedAt = readState(p).armedAt;
  appendEntry(p, userEntry('next prompt', { timestamp: iso(armedAt + 5000) }));
  appendEntry(p, { type: 'attachment', isSidechain: false, timestamp: iso(armedAt - 10000), attachment: { type: 'hook_success' } });
  assert.equal((await pending).code, 0, readLog(p));
  assert.match(readLog(p), /transcript entry after arming/);
});

test('D3: sidechain and non-user/assistant entries after arming do not count', async () => {
  const p = project();
  const pending = run(p, { env: { IDLE_REWAKE_MIN: '0.02' } });
  await waitForLog(p, /armed /);
  const t = readState(p).armedAt + 5000;
  appendEntry(p, userEntry('a subagent prompt', { isSidechain: true, timestamp: iso(t) }));
  appendEntry(p, { type: 'system', subtype: 'stop_hook_summary', timestamp: iso(t) });
  assert.equal((await pending).code, 2, readLog(p));
});

// The end of a real turn (shapes observed on Claude Code 2.1.335): the final reply, Stop hook
// attachments and stop_hook_summary, then metadata lines that never carry a timestamp. Claude Code also
// writes such metadata between turns (cost-state, bridge-session, history-suppression).
function realTurnEnd(p, at) {
  appendEntry(p, userEntry([{ type: 'text', text: 'do the thing' }], { timestamp: iso(at - 9000), promptId: 'p1', origin: { kind: 'human' }, promptSource: 'sdk' }));
  appendEntry(p, assistantEntry('', { timestamp: iso(at - 8000), message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_a', name: 'Bash', input: {} }] } }));
  appendEntry(p, userEntry([{ type: 'tool_result', tool_use_id: 'toolu_a', content: 'ok' }], { timestamp: iso(at - 7000), promptId: 'p1' }));
  appendEntry(p, { type: 'attachment', isSidechain: false, timestamp: iso(at - 7100), attachment: { type: 'hook_success', hookEvent: 'PostToolUse' } });
  appendEntry(p, assistantEntry('done', { timestamp: iso(at - 6000), message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'done' }] } }));
  for (const type of ['last-prompt', 'custom-title', 'ai-title', 'mode', 'session-owner', 'atis-latch', 'history-suppression', 'bridge-session']) appendEntry(p, { type });
  appendEntry(p, { type: 'attachment', isSidechain: false, timestamp: iso(at - 5000), attachment: { type: 'hook_success', hookEvent: 'Stop' } });
  appendEntry(p, { type: 'system', subtype: 'stop_hook_summary', timestamp: iso(at - 4990) });
  for (const type of ['last-prompt', 'bridge-session', 'cost-state', 'tools-used']) appendEntry(p, { type });
}

test('D3: untimestamped metadata and timestamped queue operations written during the wait do not stand it down', async () => {
  const later = (Date.now() + 120000) / 1000;
  const p = project();
  realTurnEnd(p, Date.now());
  const pending = run(p, { env: { IDLE_REWAKE_MIN: '0.02' } });
  await waitForLog(p, /armed /);
  const armedAt = readState(p).armedAt;
  appendEntry(p, { type: 'attachment', isSidechain: false, timestamp: iso(armedAt + 200), attachment: { type: 'hook_success', hookEvent: 'Stop' } });
  appendEntry(p, { type: 'queue-operation', timestamp: iso(armedAt + 300) });
  appendEntry(p, { type: 'cost-state' });
  appendEntry(p, { type: 'history-suppression' });
  fs.utimesSync(p.transcript, later, later); // the file is written long after arming
  assert.equal((await pending).code, 2, readLog(p));
});

test('D3: a tool call without a result in the last assistant message means the turn is still running', async () => {
  const p = project();
  const at = Date.now();
  appendEntry(p, userEntry('start a long subagent', { timestamp: iso(at - 3000), promptId: 'p1' }));
  appendEntry(p, assistantEntry('', { timestamp: iso(at - 2000), message: { id: 'm9', role: 'assistant', content: [{ type: 'text', text: 'delegating' }] } }));
  appendEntry(p, assistantEntry('', { timestamp: iso(at - 1900), message: { id: 'm9', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_long', name: 'Agent', input: {} }] } }));
  appendEntry(p, { type: 'progress', isSidechain: false, timestamp: iso(at - 1000) });
  const r = await run(p);
  assert.equal(r.code, 0, readLog(p));
  assert.match(readLog(p), /tool call without a result \(turn still running\)/);
  // Once the result is there (and the turn ended), the same tail is idle.
  const q = project();
  realTurnEnd(q, Date.now());
  assert.equal((await run(q)).code, 2, readLog(q));
});

test('D3: mtime is only a fallback when the position is unknown, and only for user/assistant lines', async () => {
  const later = (Date.now() + 120000) / 1000; // a write well past the 30 s grace
  // An untimestamped user line after arming + a late mtime: not idle.
  const p = project();
  padTranscript(p);
  const pending = run(p, { env: { IDLE_REWAKE_MIN: '0.02' } });
  await waitForLog(p, /armed /);
  loseThePosition(p);
  appendEntry(p, userEntry('before', { timestamp: iso(Date.now() - 600000) }));
  fs.appendFileSync(p.transcript, JSON.stringify({ type: 'user', message: { role: 'user', content: 'no timestamp' } }) + '\n');
  fs.utimesSync(p.transcript, later, later);
  assert.equal((await pending).code, 0);
  assert.match(readLog(p), /stand down \S+: transcript written since arming \(untimestamped entries\)/);
  // Untimestamped metadata + a late mtime: idle.
  const m = project();
  padTranscript(m);
  const pendingM = run(m, { env: { IDLE_REWAKE_MIN: '0.02' } });
  await waitForLog(m, /armed /);
  loseThePosition(m);
  appendEntry(m, userEntry('before', { timestamp: iso(Date.now() - 600000) }));
  appendEntry(m, { type: 'cost-state' });
  fs.utimesSync(m.transcript, later, later);
  assert.equal((await pendingM).code, 2, readLog(m));
  // A late mtime alone, with every line timestamped before arming: still idle.
  const q = project();
  appendEntry(q, userEntry('before', { timestamp: iso(Date.now() - 1000) }));
  const pendingQ = run(q, { env: { IDLE_REWAKE_MIN: '0.02' } });
  await waitForLog(q, /armed /);
  fs.utimesSync(q.transcript, later, later);
  assert.equal((await pendingQ).code, 2, readLog(q));
});

test('fail closed at arming: an empty or missing transcript_path, or no transcript file, is not armed', async () => {
  // Claude Code passes transcript_path "" for a diskless session: no activity check could run later.
  for (const input of [{ session_id: SID, transcript_path: '' }, { session_id: SID }, { session_id: SID, transcript_path: 'gone.jsonl' }]) {
    const p = project();
    const r = await run(p, { input: { cwd: p.dir, ...input, ...(input.transcript_path === 'gone.jsonl' ? { transcript_path: path.join(p.dir, 'gone.jsonl') } : {}) } });
    assert.equal(r.code, 0, JSON.stringify(input) + ' ' + readLog(p));
    assert.equal(r.stderr, '');
    assert.match(readLog(p), /not armed: no transcript \(activity cannot be checked\)/);
    assert.equal(fs.existsSync(paths(p).state), false, 'no generation token written');
  }
});

test('fail closed at the end of the wait: a transcript that became unreadable counts as active', async () => {
  const p = project();
  appendEntry(p, userEntry('hello', { timestamp: iso(Date.now() - 5000) }));
  const pending = run(p, { env: { IDLE_REWAKE_MIN: '0.02' } });
  await waitForLog(p, /armed /);
  fs.rmSync(p.transcript);
  const r = await pending;
  assert.equal(r.code, 0, readLog(p));
  assert.match(readLog(p), /stand down \S+: transcript unreadable at the end of the wait/);
  assert.equal(readState(p).lastRewakeAt, undefined);
});

test('overslept: a wall clock that jumped hours past the wait (machine sleep, VM resume) stands down', async () => {
  const p = project();
  appendEntry(p, userEntry('hello', { timestamp: iso(Date.now() - 5000) }));
  // Preload: once the sleeper has armed (state file written), Date.now() runs 8 hours ahead.
  const preload = path.join(p.dir, 'clock-jump.cjs');
  fs.writeFileSync(preload, [
    "'use strict';",
    "const fs = require('fs');",
    'const state = ' + JSON.stringify(paths(p).state) + ';',
    'const real = Date.now; let jumped = false;',
    "Date.now = () => { if (!jumped) { try { jumped = fs.readFileSync(state, 'utf8').includes('armedAt'); } catch {} } return real() + (jumped ? 8 * 3600000 : 0); };",
  ].join('\n'));
  const r = await run(p, { env: { IDLE_REWAKE_MIN: '50' }, nodeArgs: ['--require', preload] });
  assert.equal(r.code, 0, r.stderr + readLog(p));
  assert.equal(r.stderr, '');
  assert.match(readLog(p), /stand down \S+: overslept by \d+ s \(machine sleep or clock jump\)/);
  assert.equal(readState(p).lastRewakeAt, undefined);
});

test('background tasks at turn end are logged and do not count as activity (by design)', async () => {
  const p = project();
  appendEntry(p, userEntry('run it in the background', { timestamp: iso(Date.now() - 5000), promptId: 'p1' }));
  launchAgent(p, Date.now() - 4000, 'toolu_bg', 'aBG1', 'p1');
  appendEntry(p, assistantEntry('launched; it reports back when done', { timestamp: iso(Date.now() - 3000) }));
  const r = await run(p, { input: { session_id: SID, transcript_path: p.transcript, cwd: p.dir,
    background_tasks: [{ id: 'aBG1', type: 'local_agent', status: 'running', description: 'x' }, { id: 'b2', type: 'local_bash', status: 'running' }] } });
  assert.equal(r.code, 2, readLog(p));
  assert.match(readLog(p), /2 background task\(s\) at turn end \(local_agent:running, local_bash:running\) — not counted as activity/);
});

// ---------------------------------------------------------------- D1 loop guard

test('D1: the Stop of the rewake turn does not arm again; a person re-arms and lastRewakeAt is cleared', async () => {
  const p = project();
  appendEntry(p, userEntry('first prompt'));
  assert.equal((await run(p)).code, 2);
  const tokenAfterRewake = readState(p).token;
  await sleep(5);
  // The turn the rewake started: the harness's reminder entry (carries the marker), tool traffic, a reply.
  appendEntry(p, userEntry(WAKE_TEXT, { promptId: 'pw' }));
  appendEntry(p, assistantEntry('updating the card'));
  appendEntry(p, userEntry([{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }], { promptId: 'pw' }));
  appendEntry(p, userEntry('a subagent prompt', { isSidechain: true }));
  const r = await run(p);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(r.ms < 5000);
  assert.match(readLog(p), GUARD_HOLDS);
  assert.equal(readState(p).token, tokenAfterRewake, 'no new generation token');

  // A person speaks again; a trailing entry without a timestamp must not hide it.
  await sleep(5);
  appendEntry(p, userEntry([{ type: 'text', text: 'next task please' }], { promptId: 'p2' }));
  fs.appendFileSync(p.transcript, JSON.stringify({ type: 'summary', summary: 'no timestamp here' }) + '\n');
  const pending = run(p, { env: { IDLE_REWAKE_MIN: '0.1' } });
  await waitForLog(p, /armed \S+ for 0\.1 min/);
  assert.notEqual(readState(p).token, tokenAfterRewake);
  assert.equal(readState(p).lastRewakeAt, undefined, 'cleared once a human prompt was seen');
  supersede(p);
  assert.equal((await pending).code, 0);

  // With lastRewakeAt cleared the next Stop does not scan: the rewake turn's own entries no longer matter.
  assert.equal((await run(p)).code, 2, readLog(p));
  assert.doesNotMatch(readLog(p).split('lastRewakeAt cleared').pop(), /not armed/);
});

test('D1: a skill expansion (isMeta + sourceToolUseID) is not a human prompt', async () => {
  const { p, since } = afterRewake();
  appendEntry(p, userEntry([{ type: 'text', text: 'Base directory for this skill: /x/skills/before-compact\n\n# before-compact' }],
    { timestamp: iso(since + 3000), isMeta: true, sourceToolUseID: 'toolu_1', promptId: 'pw' }));
  // The same shape without a promptId (the sourceToolUseID alone must exclude it).
  appendEntry(p, userEntry('Base directory for this skill: /x/skills/other', { timestamp: iso(since + 4000), isMeta: true, sourceToolUseID: 'toolu_2' }));
  await rewakeGuardHolds(p);
});

test('D1: a non-meta entry with sourceToolUseID is not a human prompt either', async () => {
  const { p, since } = afterRewake();
  appendEntry(p, userEntry('expanded command text', { timestamp: iso(since + 3000), sourceToolUseID: 'toolu_3' }));
  await rewakeGuardHolds(p);
});

test('D1: «Stop hook feedback» (isMeta, no origin) is not a human prompt', async () => {
  const { p, since } = afterRewake();
  appendEntry(p, userEntry('Stop hook feedback:\n[node probe.cjs]: inbox has 1 new line', { timestamp: iso(since + 3000), isMeta: true }));
  await rewakeGuardHolds(p);
});

test('D1: harness meta without an origin never re-arms, whatever its promptId (image note, cross-session idle notice, local-command caveat, resume note)', async () => {
  // Harness meta written into a running turn reuses that turn's promptId (the wake turn's, an earlier
  // one's, none). Observed on 2.1.335: «[Cross-session idle notice] …» is an isMeta user entry with no
  // origin and a promptId of its own, and the model answers it in a turn of its own — still not a person.
  const metas = [
    ['[Image: original 1800x2400, displayed at 900x1200]', undefined], ['[Image: original 1800x2400, displayed at 900x1200]', 'pw'],
    ['[Image: original 1800x2400, displayed at 900x1200]', 'p0'], ['[Cross-session idle notice] "Worker", which you asked to be notified about, is idle now.', 'pn'],
    ['<local-command-caveat>Caveat: the messages below were generated by the user while running local commands.</local-command-caveat>', 'p-meta'],
    ['Continue from where you left off.', 'p-resume'],
  ];
  for (const [text, pid] of metas) {
    const { p, since } = afterRewake();
    appendEntry(p, userEntry(text, { timestamp: iso(since + 30000), isMeta: true, ...(pid ? { promptId: pid } : {}) }));
    appendEntry(p, assistantEntry('', { timestamp: iso(since + 31000), message: { id: 'mx', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_x', name: 'Bash', input: {} }] } }));
    appendEntry(p, userEntry([{ type: 'tool_result', tool_use_id: 'toolu_x', content: 'merged' }], { timestamp: iso(since + 32000), promptId: pid }));
    appendEntry(p, assistantEntry('worker result merged', { timestamp: iso(since + 33000) }));
    await rewakeGuardHolds(p);
  }
});

test('D1: a precursor meta entry of a notification (same promptId) is not a human prompt', async () => {
  // Observed: «<system-reminder><tools-used-before-summary>…» (isMeta, no origin) opens a notification's
  // promptId right before the notification itself.
  const { p, since } = afterRewake();
  appendEntry(p, userEntry('<system-reminder>\n<tools-used-before-summary>Bash</tools-used-before-summary>\n</system-reminder>', { timestamp: iso(since + 3000), isMeta: true, promptId: 'pn1' }));
  appendEntry(p, taskNotification(since + 3000, 'toolu_w', 'pn1'));
  await rewakeGuardHolds(p);
});

test('D1: text starting with «Stop hook feedback» is excluded even without isMeta', async () => {
  const { p, since } = afterRewake();
  appendEntry(p, userEntry([{ type: 'text', text: '  Stop hook feedback: something' }], { timestamp: iso(since + 3000) }));
  await rewakeGuardHolds(p);
});

test('D1: no peer message re-arms — another session, or a subagent launched before or in the wake turn; a hand-back or a plain message; as a user entry or queued; even quoting the wake text', async () => {
  const quote = 'Another Claude session sent a message:\n<agent-message from="other">\nlog: ' + WAKE_TEXT + '\n</agent-message>';
  const cases = [
    (p, since) => appendEntry(p, userEntry('<peer message> please look at the board', { timestamp: iso(since + 3000), isMeta: true, origin: { kind: 'peer', name: 'hub' }, promptId: 'p-peer' })),
    (p, since) => appendEntry(p, handback(since + 3000, 'aBEFORE', 'pn1')),
    (p, since) => appendEntry(p, subagentMessage(since + 3000, 'aBEFORE', 'pn1')),
    (p, since) => { launchAgent(p, since + 2100, 'toolu_AGENT', 'aW1', 'pw'); appendEntry(p, handback(since + 30100, 'aW1', 'p2')); },
    (p, since) => appendEntry(p, queuedPeer(since + 5000, 'aBEFORE')),
    (p, since) => appendEntry(p, queuedPeer(since + 5000, 'aBEFORE', { handback: false })),
    (p, since) => appendEntry(p, userEntry(quote, { timestamp: iso(since + 20000), promptId: 'pp', isMeta: true, origin: { kind: 'peer', from: 'other' } })),
    (p, since) => appendEntry(p, { type: 'attachment', isSidechain: false, timestamp: iso(since + 20000), attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'peer', from: 'other' }, prompt: quote } }),
  ];
  for (const add of cases) {
    const { p, since } = afterRewake();
    add(p, since);
    appendEntry(p, assistantEntry('noted', { timestamp: iso(since + 40000) }));
    await rewakeGuardHolds(p);
  }
});

test('D1: an unflagged typed prompt of Claude Code before 2.1.208 (no origin, not isMeta — rule (b)) counts whatever its promptId, the wake turn\'s included', async () => {
  // No provenance: a promptId does not tie an entry to the rewake any more.
  for (const pid of ['pw', 'p-other', undefined]) {
    const { p, since } = afterRewake();
    appendEntry(p, userEntry('plain text, no marker', { timestamp: iso(since + 3000), ...(pid ? { promptId: pid } : {}) }));
    await rewakeGuardOpens(p);
  }
});

test('D1: the wake is excluded by its shape, not by a bare marker — a person quoting the marker re-arms', async () => {
  // A person's prompt (origin.kind "human") that asks about the wake, then the reply.
  const a = afterRewake();
  appendEntry(a.p, userEntry('why did the ' + MARKER + ' message wake you?', { timestamp: iso(a.since + 3000), promptId: 'p-person', origin: { kind: 'human' } }));
  appendEntry(a.p, assistantEntry('because the session was idle', { timestamp: iso(a.since + 4000) }));
  await rewakeGuardOpens(a.p);
  // The same without an origin (older shape), and an IDE selection of hook code in array content.
  const b = afterRewake();
  appendEntry(b.p, userEntry('why did the ' + MARKER + ' message appear earlier?', { timestamp: iso(b.since + 3000), promptId: 'p2' }));
  await rewakeGuardOpens(b.p);
  const c = afterRewake();
  appendEntry(c.p, userEntry([{ type: 'text', text: 'look at this' }, { type: 'text', text: "const MARKER = '" + MARKER + "';" }], { timestamp: iso(c.since + 3000), promptId: 'p3' }));
  await rewakeGuardOpens(c.p);
  // A human prompt that pastes the full wake text is still a person.
  const d = afterRewake();
  appendEntry(d.p, userEntry(WAKE_TEXT, { timestamp: iso(d.since + 3000), promptId: 'p4', origin: { kind: 'human' } }));
  await rewakeGuardOpens(d.p);
});

test('D1: the claude -p wake shape (isMeta, no origin, «Stop hook feedback: [cmd]: [idle-rewake] …») holds the guard with its promptId', async () => {
  const p = project();
  const since = Date.now() - 60000;
  writeState(p, { token: 'old', armedAt: since - 3000000, route: 'settings', lastRewakeAt: since });
  appendEntry(p, userEntry('the prompt the run was given', { timestamp: iso(since - 3100000), promptId: 'p-run' }));
  appendEntry(p, userEntry('Stop hook feedback:\n[node "/x/idle-rewake.cjs"]: ' + MARKER + ' No activity for 50 minutes', { timestamp: iso(since + 1000), promptId: 'p-run', isMeta: true }));
  appendEntry(p, userEntry([{ type: 'tool_result', tool_use_id: 'toolu_c', content: 'card written' }], { timestamp: iso(since + 1500), promptId: 'p-run' }));
  appendEntry(p, assistantEntry('card updated', { timestamp: iso(since + 2000) }));
  await rewakeGuardHolds(p);
});

test('D1: the observed wake entry (task-notification wrapper) alone does not re-arm', async () => {
  const { p } = afterRewake();
  await rewakeGuardHolds(p);
});

test('D1: a person prompt with origin.kind "human" is a human prompt (rule (a))', async () => {
  const { p, since } = afterRewake();
  appendEntry(p, userEntry([{ type: 'text', text: 'back again' }], { timestamp: iso(since + 3000), promptId: 'p-human', origin: { kind: 'human' }, promptSource: 'sdk', turnOrigin: 'human' }));
  await rewakeGuardOpens(p);
});

test('D1: a prompt typed during a running turn (queued_command attachment) is a human prompt (rule (c))', async () => {
  const { p, since } = afterRewake();
  appendEntry(p, { type: 'attachment', isSidechain: false, timestamp: iso(since + 3000),
    attachment: { type: 'queued_command', prompt: [{ type: 'text', text: 'one more thing' }], commandMode: 'prompt', origin: { kind: 'human' }, humanTurn: true } });
  await rewakeGuardOpens(p);
  // Not a wake-shaped one, a sidechain one, or a non-prompt queued command.
  const b = afterRewake();
  appendEntry(b.p, { type: 'attachment', isSidechain: false, version: LEGACY, timestamp: iso(b.since + 3000), attachment: { type: 'queued_command', prompt: 'Stop hook blocking error from command "Stop": ' + MARKER + ' x', commandMode: 'prompt' } });
  appendEntry(b.p, { type: 'attachment', isSidechain: true, timestamp: iso(b.since + 3100), attachment: { type: 'queued_command', prompt: 'sub', commandMode: 'prompt' } });
  appendEntry(b.p, { type: 'attachment', isSidechain: false, version: LEGACY, timestamp: iso(b.since + 3200), attachment: { type: 'queued_command', prompt: 'n', commandMode: 'task-notification' } });
  await rewakeGuardHolds(b.p);
  // A queued prompt from a person counts even when it quotes the marker.
  const c = afterRewake();
  appendEntry(c.p, { type: 'attachment', isSidechain: false, timestamp: iso(c.since + 3000),
    attachment: { type: 'queued_command', prompt: 'what is ' + MARKER + '?', commandMode: 'prompt', origin: { kind: 'human' } } });
  await rewakeGuardOpens(c.p);
  // The legacy shape without an origin (commandMode "prompt", not isMeta; Claude Code before 2.1.208) counts too.
  const d = afterRewake();
  appendEntry(d.p, { type: 'attachment', isSidechain: false, version: LEGACY, timestamp: iso(d.since + 3000), attachment: { type: 'queued_command', prompt: 'one more thing', commandMode: 'prompt' } });
  await rewakeGuardOpens(d.p);
});

test('D1: a person\'s prompt written while the final activity check runs re-arms at the Stop of that person\'s turn', async () => {
  // The check reads the transcript, the person submits, then the wake fires (a race the check cannot
  // close). The prompt is timestamped after the sleeper's arming, and the guard compares against it.
  const p = project();
  appendEntry(p, userEntry('first', { version: '2.1.335', origin: { kind: 'human' }, timestamp: iso(Date.now() - 5000) }));
  appendEntry(p, assistantEntry('ok', { timestamp: iso(Date.now() - 4000) }));
  // Preload: right after the final check's tail read (the 2nd close of a transcript fd — the wait reads
  // nothing), append a prompt as Claude Code writes it (timestamp now, origin.kind "human").
  const preload = path.join(p.dir, 'race.cjs');
  fs.writeFileSync(preload, [
    "'use strict';",
    "const fs = require('fs');",
    'const target = ' + JSON.stringify(p.transcript) + ';',
    'const fds = new Set(); let closes = 0;',
    'const open0 = fs.openSync; const close0 = fs.closeSync;',
    'fs.openSync = function (f, ...rest) { const fd = open0.call(fs, f, ...rest); if (String(f) === target) fds.add(fd); return fd; };',
    'fs.closeSync = function (fd) { const r = close0.call(fs, fd); if (fds.delete(fd) && ++closes === 2) {',
    "  fs.appendFileSync(target, JSON.stringify({ type: 'user', isSidechain: false, version: '2.1.335', timestamp: new Date().toISOString(), origin: { kind: 'human' }, message: { role: 'user', content: 'the person spoke during the check' } }) + '\\n');",
    '} return r; };',
  ].join('\n'));
  const r1 = await run(p, { nodeArgs: ['--require', preload] });
  assert.equal(r1.code, 2, 'the check ran before the prompt was written: the wake fires ' + readLog(p));
  const lines = fs.readFileSync(p.transcript, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines[lines.length - 1].message.content, 'the person spoke during the check', 'the preload wrote the prompt');
  // The wake turn and the person's turn run; the person's turn ends with a Stop, which re-arms.
  appendEntry(p, assistantEntry('answer to the person'));
  await rewakeGuardOpens(p);
});

test('D3: a human prompt in a queued_command attachment after arming is activity (position and clock)', async () => {
  // Position: written during the wait.
  const p = project();
  appendEntry(p, userEntry('hello', { timestamp: iso(Date.now() - 5000) }));
  const pending = run(p, { env: { IDLE_REWAKE_MIN: '0.05' } });
  await waitForLog(p, /armed /);
  appendEntry(p, { type: 'attachment', isSidechain: false, timestamp: iso(), attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'one more thing', origin: { kind: 'human' } } });
  const r = await pending;
  assert.equal(r.code, 0, r.stderr + readLog(p));
  assert.match(readLog(p), /stand down \S+: transcript entry appended since the hook started/);
  // Clock: already in the transcript at hook start, timestamped after the arming.
  const q = project();
  appendEntry(q, userEntry('hello', { timestamp: iso(Date.now() - 5000) }));
  appendEntry(q, { type: 'attachment', isSidechain: false, timestamp: iso(Date.now() + 5000), attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'one more thing', origin: { kind: 'human' } } });
  const s = await run(q);
  assert.equal(s.code, 0, s.stderr + readLog(q));
  assert.match(readLog(q), /stand down \S+: transcript entry after arming/);
});

test('D5: with allowHeadless an SDK-hosted session is woken at most once — its origin-less prompts never re-arm, and the log says why', async () => {
  const { p } = afterRewake();
  fs.writeFileSync(p.cfg, JSON.stringify({ allowHeadless: true }));
  appendEntry(p, userEntry('typed in the editor panel', { version: '2.1.335', entrypoint: 'sdk-ts', promptId: 'p1' }));
  appendEntry(p, assistantEntry('ok', { entrypoint: 'sdk-ts' }));
  const r = await run(p, { env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-ts', CLAUDE_CODE_SESSION_ATTENDED: '0' } });
  assert.equal(r.code, 0, r.stderr + readLog(p));
  assert.equal(readState(p).token, 'old', 'no new generation token');
  assert.match(readLog(p), /not armed: no human prompt since the last rewake — allowHeadless with entrypoint "sdk-ts": prompts of an «sdk-» entrypoint never count, so this session is woken at most once/);
});

test('D1: a headless resume of the session (claude -p --resume from cron, CI or an orchestrator) is not a human prompt — rule (b)\'s version gate and the «sdk-» entrypoint', async () => {
  // The prompt shape measured for headless runs on 2.1.322: type user, no origin, not isMeta,
  // promptSource "sdk", string content; then a peer-driven turn in the interactive session.
  const headless = (extra) => (p, since) => {
    appendEntry(p, userEntry('Scheduled status check: continue the queue.', { timestamp: iso(since + 3600000), promptId: 'p-h', promptSource: 'sdk', ...extra }));
    appendEntry(p, assistantEntry('done', { timestamp: iso(since + 3601000) }));
  };
  const cases = [
    headless({ entrypoint: 'sdk-cli', version: '2.1.322' }),
    headless({ entrypoint: 'claude-vscode', version: '2.1.322' }), // a nested run that inherited the entrypoint
    headless({ entrypoint: 'claude-vscode', version: '2.1.208' }), // the gate's boundary
    headless({ entrypoint: 'claude-vscode', version: '2.2.0' }),
    headless({ entrypoint: 'claude-vscode', version: undefined }), // no version: not counted
    headless({ entrypoint: 'sdk-cli', version: LEGACY }), // an «sdk-» entrypoint never counts
    headless({ entrypoint: 'sdk-cli', version: '2.1.335', origin: { kind: 'human' } }), // were a later -p to stamp an origin
    (p, since) => appendEntry(p, { type: 'attachment', isSidechain: false, version: '2.1.322', timestamp: iso(since + 3600000),
      attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'continue the queue' } }),
  ];
  for (const add of cases) {
    const { p, since } = afterRewake();
    add(p, since);
    appendEntry(p, userEntry('peer says hi', { timestamp: iso(since + 3700000), isMeta: true, origin: { kind: 'peer', from: 'hub' }, promptId: 'p-peer', version: '2.1.335' }));
    appendEntry(p, assistantEntry('ack', { timestamp: iso(since + 3701000) }));
    await rewakeGuardHolds(p);
  }
  // Older versions keep rule (b): the same shape at 2.1.207 and 2.0.x is a typed prompt.
  for (const version of [LEGACY, '2.0.76']) {
    const { p, since } = afterRewake();
    appendEntry(p, userEntry('back again', { timestamp: iso(since + 3000), promptId: 'p-old', entrypoint: 'cli', version }));
    await rewakeGuardOpens(p);
  }
  // The documented limit: the gate reads the writing binary's version, so a resume run by a binary
  // older than 2.1.208 that inherited an interactive entrypoint has the legacy typed shape and counts.
  const { p, since } = afterRewake();
  appendEntry(p, userEntry('Scheduled status check: continue the queue.', { timestamp: iso(since + 3000), promptId: 'p-h', promptSource: 'sdk', entrypoint: 'claude-vscode', version: LEGACY }));
  await rewakeGuardOpens(p);
});

test('D2/D1: a configured message with the marker in the middle gets it prefixed, so the unflagged wake entry is still excluded', async () => {
  const p = project();
  fs.writeFileSync(p.cfg, JSON.stringify({ message: 'Please run /before-compact now. ' + MARKER }));
  appendEntry(p, userEntry('first prompt', { origin: { kind: 'human' } }));
  const r = await run(p);
  assert.equal(r.code, 2, readLog(p));
  assert.equal(r.stderr, MARKER + ' Please run /before-compact now. ' + MARKER);
  await sleep(5);
  // The wake as an unflagged entry (non-meta user, no origin) and as an origin-less queued prompt.
  appendEntry(p, userEntry('Stop hook blocking error from command "Stop": ' + r.stderr, { promptId: 'pw' }));
  appendEntry(p, { type: 'attachment', isSidechain: false, version: LEGACY, timestamp: iso(), attachment: { type: 'queued_command', commandMode: 'prompt', prompt: 'Stop hook blocking error from command "Stop": ' + r.stderr } });
  appendEntry(p, assistantEntry('card updated'));
  const s = await run(p);
  assert.equal(s.code, 0, s.stderr + readLog(p));
  assert.match(readLog(p), GUARD_HOLDS);
});

// A message from a subagent that arrived while a turn was running, as observed: a non-sidechain
// queued_command attachment (no promptId) with commandMode "prompt" and origin.kind "peer".
const queuedPeer = (ms, agentId, { handback = true } = {}) => ({ type: 'attachment', isSidechain: false, timestamp: iso(ms), attachment: {
  type: 'queued_command', commandMode: 'prompt', isMeta: true,
  origin: { kind: 'peer', from: agentId, senderTaskId: agentId, name: 'general-purpose', ...(handback ? { handback: true } : {}) },
  prompt: '<agent-message from="' + agentId + '">\n' + (handback ? '[Subagent hand-back] report' : 'progress') + '\n</agent-message>' } });

// A background shell launched under `promptId` (toolUseResult.backgroundTaskId, as observed).
let shellSeq = 0;
function launchShell(p, promptId) {
  const n = ++shellSeq; const call = 'toolu_sh' + n; const task = 'bsh' + n;
  appendEntry(p, assistantEntry('', { message: { id: 'm-' + call, role: 'assistant', content: [{ type: 'tool_use', id: call, name: 'Bash', input: {} }] } }));
  appendEntry(p, userEntry([{ type: 'tool_result', tool_use_id: call, content: 'Command running in background with ID: ' + task }], { promptId, toolUseResult: { backgroundTaskId: task } }));
  return { call, task };
}
// `turns` turns started by a watcher's event: the notification, a 60 KB tool result, the watcher
// re-launched, a reply. Returns the last watcher.
function watcherTurns(p, w, turns) {
  const big = 'x'.repeat(60000);
  for (let i = 0; i < turns; i++) {
    const pid = 'pd' + (++shellSeq);
    appendEntry(p, userEntry('<task-notification>\n<task-id>' + w.task + '</task-id>\n<tool-use-id>' + w.call + '</tool-use-id>\n<status>completed</status>\n</task-notification>',
      { promptId: pid, origin: { kind: 'task-notification', producer: 'session-task' } }));
    appendEntry(p, assistantEntry('', { message: { id: 'mr-' + pid, role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_r' + pid, name: 'Read', input: {} }] } }));
    appendEntry(p, userEntry([{ type: 'tool_result', tool_use_id: 'toolu_r' + pid, content: big }], { promptId: pid }));
    w = launchShell(p, pid);
    appendEntry(p, assistantEntry('nothing new'));
  }
  return w;
}
// A rewake the hook itself fired (it records lastRewakeAt and the transcript size), then the wake turn
// as observed, which launches a background watcher shell.
async function realRewakeWithWatcher() {
  const p = project();
  appendEntry(p, userEntry('the prompt before the idle stretch', { promptId: 'p0', origin: { kind: 'human' } }));
  assert.equal((await run(p)).code, 2, readLog(p));
  await sleep(5);
  appendEntry(p, realWake(Date.now(), 'pw'));
  const w = launchShell(p, 'pw');
  appendEntry(p, assistantEntry('card updated'));
  return { p, w };
}

test('D1 (blocker B): watcher-driven turns past 8 MB never re-arm — with or without a Stop between them, and when the wake entry has left the window of a state without an offset', async () => {
  // The wake entry and the watcher's launch leave the 8 MB window; the watcher's notifications inside
  // it are not human prompts, wherever their task came from. Checked first: a state without
  // rewakeOffset, and a lagging line timestamped before the rewake inside the window (timestamps are not
  // monotonic), so the window looks as if it reached back.
  const c = afterRewake({ offset: false });
  const cw = launchShell(c.p, 'pw');
  appendEntry(c.p, assistantEntry('card updated'));
  watcherTurns(c.p, cw, 150); // about 9 MB
  appendEntry(c.p, { type: 'attachment', isSidechain: false, timestamp: iso(c.since - 500), attachment: { type: 'hook_success' } });
  assert.ok(fs.statSync(c.p.transcript).size > (8 << 20));
  await rewakeGuardHolds(c.p);
  // A rewake the hook fired itself (rewakeOffset recorded), no Stop in between: the offset is outside the window.
  const a = await realRewakeWithWatcher();
  const token = readState(a.p).token;
  watcherTurns(a.p, a.w, 150);
  assert.ok(fs.statSync(a.p.transcript).size > (8 << 20));
  let r = await run(a.p);
  assert.equal(r.code, 0, readLog(a.p));
  assert.match(readLog(a.p), GUARD_HOLDS);
  assert.match(readLog(a.p), /the 8 MB window does not reach back to the rewake/);
  assert.equal(readState(a.p).token, token, 'no new generation token');
  // With a Stop after each stretch: nothing is carried between Stops, and every one holds.
  const b = await realRewakeWithWatcher();
  r = await run(b.p);
  assert.equal(r.code, 0, readLog(b.p));
  const w = watcherTurns(b.p, b.w, 150);
  r = await run(b.p);
  assert.equal(r.code, 0, readLog(b.p));
  watcherTurns(b.p, w, 3);
  r = await run(b.p);
  assert.equal(r.code, 0, readLog(b.p));
  assert.doesNotMatch(readLog(b.p), /lastRewakeAt cleared/);
  // A person still re-arms; the new rewake records its own offset and nothing else of the old one.
  appendEntry(b.p, userEntry('the person spoke', { promptId: 'p-person', origin: { kind: 'human' } }));
  await rewakeGuardOpens(b.p);
  assert.equal(readState(b.p).rewakeOffset, fs.statSync(b.p.transcript).size);
});

test('D1 fail closed: when the window does not reach back to the rewake, only a human prompt timestamped after it re-arms', async () => {
  // A state without rewakeOffset whose 8 MB window no longer reaches back to the rewake.
  const a = afterRewake({ offset: false });
  const big = JSON.stringify(userEntry([{ type: 'tool_result', tool_use_id: 'toolu_img', content: [{ type: 'text', text: 'i'.repeat(1 << 20) }] }], { timestamp: iso(a.since + 4000), promptId: 'pw' })) + '\n';
  for (let i = 0; i < 10; i++) fs.appendFileSync(a.p.transcript, big);
  const lost = /not armed: no human prompt since the last rewake \(the 8 MB window does not reach back to the rewake; only prompts timestamped after it were checked\)/;
  await rewakeGuardHolds(a.p);
  assert.match(readLog(a.p), lost);
  appendEntry(a.p, taskNotification(Date.now(), 'toolu_any', 'pn1')); // not a person
  await rewakeGuardHolds(a.p);
  // A human prompt in the window but timestamped before the rewake (a lagging line) does not count.
  appendEntry(a.p, userEntry('an old prompt', { timestamp: iso(a.since - 1000), promptId: 'p-old', origin: { kind: 'human' } }));
  await rewakeGuardHolds(a.p);
  appendEntry(a.p, userEntry('the person spoke', { promptId: 'p-person', origin: { kind: 'human' } }));
  await rewakeGuardOpens(a.p);
  // A recorded offset beyond the end of the file (the transcript was replaced by a shorter one).
  const b = await realRewakeWithWatcher();
  assert.equal((await run(b.p)).code, 0, readLog(b.p));
  fs.writeFileSync(b.p.transcript, JSON.stringify(assistantEntry('a shorter file')) + '\n');
  const r = await run(b.p);
  assert.equal(r.code, 0, readLog(b.p));
  assert.match(readLog(b.p), /not armed: no human prompt since the last rewake \(the transcript shrank or was replaced since the rewake/);
  // The person's prompt makes the replaced file grow back past the recorded offset: by position it lies
  // before the offset, by its timestamp after the rewake — it counts.
  appendEntry(b.p, userEntry('the person spoke', { promptId: 'p-person', origin: { kind: 'human' } }));
  assert.ok(fs.statSync(b.p.transcript).size > readState(b.p).rewakeOffset, 'the replaced file grew back past the offset');
  await rewakeGuardOpens(b.p);
  // A timestamp decides over position: a human prompt written after the offset but timestamped before
  // the rewake (re-appended history, or a clock set back) does not count — the guard holds until a
  // prompt is timestamped after the rewake. A human prompt without a timestamp is placed by position.
  const c = afterRewake();
  appendEntry(c.p, userEntry('the person spoke', { timestamp: iso(c.since - 600000), promptId: 'p-person', origin: { kind: 'human' } }));
  await rewakeGuardHolds(c.p);
  const untimed = userEntry('the person spoke', { promptId: 'p-person2', origin: { kind: 'human' } });
  delete untimed.timestamp;
  appendEntry(c.p, untimed);
  await rewakeGuardOpens(c.p);
  // Without a usable offset an untimestamped human prompt does not count (fail closed).
  const d = afterRewake({ offset: false });
  appendEntry(d.p, untimed);
  await rewakeGuardHolds(d.p);
});

// History re-appended on a session reload, as measured in 3 local transcripts on 2.1.207–2.1.309 (all
// 1,688 re-written origin-human prompts kept their uuid and original timestamp). The block modelled here
// is one observed on 2.1.304–2.1.309: after the session-load metadata lines (ai-title, agent-name, mode,
// bridge-session) Claude Code wrote the whole chain since the last compact boundary again — same uuids,
// original timestamps, the old origin-human prompts included — then a new compact_boundary.
function reloadReplay(p, since, entries) {
  for (const type of ['ai-title', 'agent-name', 'mode', 'bridge-session']) appendEntry(p, { type, sessionId: SID });
  appendEntry(p, { type: 'system', subtype: 'compact_boundary', isSidechain: false, uuid: 'cb-old', timestamp: iso(since - 4000000) });
  for (const e of entries) appendEntry(p, e);
  appendEntry(p, { type: 'system', subtype: 'compact_boundary', isSidechain: false, uuid: 'cb-new', timestamp: iso(Date.now()) });
}

test('D1: history re-appended on a session reload never re-arms — the replayed origin-human prompt keeps its uuid and old timestamp', async () => {
  for (const offset of [true, false]) {
    const { p, since } = afterRewake({ offset });
    // The chain since the last compact boundary, as written before the rewake (the prompt typed before
    // the idle stretch, its answer, the wake turn), replayed verbatim after the rewake.
    const old = [
      userEntry('the prompt before the idle stretch', { uuid: 'u-p0', timestamp: iso(since - 3100000), promptId: 'p0', version: '2.1.309', origin: { kind: 'human' } }),
      assistantEntry('done', { uuid: 'a-p0', timestamp: iso(since - 3095000) }),
      { ...realWake(since + 1000, 'pw'), uuid: 'u-wake', version: '2.1.309' },
      assistantEntry('updating the card', { uuid: 'a-w', timestamp: iso(since + 2000) }),
    ];
    reloadReplay(p, since, old);
    // A peer message turn then ends with a Stop.
    appendEntry(p, handback(Date.now() - 2000, 'agent-x', 'p-peer'));
    appendEntry(p, assistantEntry('ok'));
    await rewakeGuardHolds(p);
    assert.doesNotMatch(readLog(p), /lastRewakeAt cleared/);
    // A person typing after the reload still re-arms.
    appendEntry(p, userEntry('the person spoke', { promptId: 'p-person', version: '2.1.309', origin: { kind: 'human' } }));
    await rewakeGuardOpens(p);
  }
  // Control: the same transcript without the replay block holds as well, and only the person re-arms.
  const { p } = afterRewake();
  for (const type of ['ai-title', 'agent-name', 'mode', 'bridge-session']) appendEntry(p, { type, sessionId: SID });
  appendEntry(p, handback(Date.now() - 2000, 'agent-x', 'p-peer'));
  appendEntry(p, assistantEntry('ok'));
  await rewakeGuardHolds(p);
  appendEntry(p, userEntry('the person spoke', { promptId: 'p-person', version: '2.1.309', origin: { kind: 'human' } }));
  await rewakeGuardOpens(p);
});

// A ScheduleWakeup / CronCreate call and its result under `promptId`.
function scheduleCall(p, ms, callId, name, prompt, promptId) {
  const input = name === 'CronCreate' ? { cron: '*/30 * * * *', prompt, recurring: true } : { delaySeconds: 3600, reason: 'fallback wake', prompt };
  appendEntry(p, assistantEntry('', { timestamp: iso(ms), message: { id: 'm-' + callId, role: 'assistant', content: [{ type: 'tool_use', id: callId, name, input }] } }));
  appendEntry(p, userEntry([{ type: 'tool_result', tool_use_id: callId, content: 'Scheduled' }], { timestamp: iso(ms + 100), promptId }));
}
// A scheduled prompt firing, as observed on 2.1.246: isMeta, no origin, a promptId of its own,
// promptSource "sdk", the scheduled text as the content.
const scheduledFire = (ms, text, promptId) => userEntry(text, { timestamp: iso(ms), promptId, isMeta: true, promptSource: 'sdk' });
const SCHED = 'check the inbox (fallback wake)';

test('D1 (blocker A): a scheduled prompt (ScheduleWakeup, CronCreate, /loop) never re-arms when it fires — whatever its text, promptId or schedule, and however often it re-schedules', async () => {
  // Scheduled in the wake turn, fired as an isMeta entry without origin opening a promptId of its own,
  // re-scheduled by the fired turn, fired again — at every Stop in between the guard holds.
  const a = afterRewake();
  scheduleCall(a.p, a.since + 2100, 'toolu_sw', 'ScheduleWakeup', SCHED, 'pw');
  await rewakeGuardHolds(a.p);
  appendEntry(a.p, scheduledFire(a.since + 30000, SCHED, 'p-sched'));
  scheduleCall(a.p, a.since + 30100, 'toolu_sw2', 'ScheduleWakeup', SCHED, 'p-sched');
  appendEntry(a.p, assistantEntry('nothing new', { timestamp: iso(a.since + 30300) }));
  await rewakeGuardHolds(a.p);
  appendEntry(a.p, scheduledFire(a.since + 40000, SCHED, 'p-sched2'));
  await rewakeGuardHolds(a.p);
  // Fired texts that differ from what was scheduled (the harness may wrap or rewrite them), a prompt
  // scheduled before the rewake, a CronCreate prompt, a fired entry carrying the scheduled-prompt fields,
  // the same prompt queued into a running turn (isMeta, as Claude Code enqueues a scheduled prompt), and
  // a scheduled slash command — written like a typed one: not isMeta, no origin.
  const fires = [
    (p, since) => { scheduleCall(p, since + 2100, 'toolu_sw', 'ScheduleWakeup', 'inbox', 'pw'); appendEntry(p, scheduledFire(since + 30000, 'check the inbox now', 'p-s1')); },
    (p, since) => { scheduleCall(p, since - 3000000, 'toolu_before', 'ScheduleWakeup', SCHED, 'p0'); appendEntry(p, scheduledFire(since + 30000, SCHED, 'p-s2')); },
    (p, since) => { scheduleCall(p, since + 2100, 'toolu_cron', 'CronCreate', 'run the hourly inbox check', 'pw'); appendEntry(p, scheduledFire(since + 30000, '<scheduled>hourly</scheduled>', 'p-s3')); },
    (p, since) => appendEntry(p, userEntry(SCHED, { timestamp: iso(since + 30000), promptId: 'p-s4', modelScheduledOrigin: true, wakeupSource: 'cron' })),
    (p, since) => appendEntry(p, { type: 'attachment', isSidechain: false, version: LEGACY, timestamp: iso(since + 30000), attachment: { type: 'queued_command', commandMode: 'prompt', isMeta: true, prompt: SCHED } }),
    (p, since) => appendEntry(p, { type: 'attachment', isSidechain: false, version: LEGACY, timestamp: iso(since + 30000), attachment: { type: 'queued_command', commandMode: 'prompt', prompt: SCHED, modelScheduledOrigin: true, wakeupSource: 'loop' } }),
    (p, since) => { scheduleCall(p, since + 2100, 'toolu_sw', 'ScheduleWakeup', '/roundnext', 'pw');
      appendEntry(p, userEntry('<command-message>roundnext</command-message>\n<command-name>/roundnext</command-name>', { timestamp: iso(since + 30000), promptId: 'p-s5' }));
      appendEntry(p, userEntry([{ type: 'text', text: '# roundnext' }], { timestamp: iso(since + 30001), promptId: 'p-s5', isMeta: true })); },
  ];
  for (const fire of fires) {
    const { p, since } = afterRewake();
    fire(p, since);
    appendEntry(p, assistantEntry('nothing new', { timestamp: iso(since + 31000) }));
    await rewakeGuardHolds(p);
  }
});

test('D1: a slash command without an origin never re-arms (a fired scheduled slash command has the same shape); one with origin.kind "human" does', async () => {
  for (const name of ['/roundnext', '/model', '/compact']) {
    const { p, since } = afterRewake();
    appendEntry(p, userEntry('<command-name>' + name + '</command-name>\n<command-message>' + name.slice(1) + '</command-message>\n<command-args></command-args>', { timestamp: iso(since + 3000), promptId: 'p-cmd' }));
    appendEntry(p, userEntry([{ type: 'text', text: '<command-message>x</command-message>' }], { timestamp: iso(since + 3001), promptId: 'p-cmd2' }));
    await rewakeGuardHolds(p);
  }
  const { p, since } = afterRewake();
  appendEntry(p, userEntry('<command-message>constellation:before-compact</command-message>\n<command-name>/constellation:before-compact</command-name>', { timestamp: iso(since + 3000), promptId: 'p-cmd', origin: { kind: 'human' } }));
  await rewakeGuardOpens(p);
});

test('D1: a person prompt is found even when a lagging older line follows it (timestamp fallback)', async () => {
  const { p, since } = afterRewake({ offset: false });
  appendEntry(p, userEntry('the person spoke', { timestamp: iso(since + 3000), promptId: 'p-person' }));
  appendEntry(p, { type: 'attachment', isSidechain: false, timestamp: iso(since - 500), attachment: { type: 'hook_success' } });
  await rewakeGuardOpens(p);
});

// A Monitor launched in a rewake turn, as observed on 2.1.335: the result text «Monitor started (task
// <id>, …)» with toolUseResult.taskId; its events are task notifications that name only <task-id>.
function launchMonitor(p, ms, toolUseId, taskId, promptId) {
  appendEntry(p, assistantEntry('', { timestamp: iso(ms), message: { id: 'm-' + toolUseId, role: 'assistant', content: [{ type: 'tool_use', id: toolUseId, name: 'Monitor', input: {} }] } }));
  appendEntry(p, userEntry([{ type: 'tool_result', tool_use_id: toolUseId, content: 'Monitor started (task ' + taskId + ', persistent — runs until TaskStop or session end).' }],
    { timestamp: iso(ms + 100), promptId, toolUseResult: { taskId, timeoutMs: 0, persistent: true } }));
}
const monitorEvent = (ms, taskId, promptId) => userEntry('<task-notification>\n<task-id>' + taskId + '</task-id>\n<summary>Monitor event: "heartbeat"</summary>\n<event>tick</event>\n</task-notification>',
  { timestamp: iso(ms), promptId, origin: { kind: 'task-notification' } });

test('D1: no task notification re-arms — of work launched in the wake turn or before it (subagent, background shell, Monitor event, a watcher the wake turn re-armed), as a user entry or queued', async () => {
  const queuedNote = (ms, body) => ({ type: 'attachment', isSidechain: false, timestamp: iso(ms), attachment: { type: 'queued_command', commandMode: 'task-notification', origin: { kind: 'task-notification' }, prompt: '<task-notification>\n' + body + '\n</task-notification>' } });
  const cases = [
    (p, since) => { appendEntry(p, taskNotification(since + 2900, 'toolu_w')); appendEntry(p, taskNotification(since + 3000, 'toolu_w', 'pn1')); },
    (p, since) => appendEntry(p, taskNotification(since + 3000, 'toolu_before', 'pn1')),
    (p, since) => { launchMonitor(p, since + 2100, 'toolu_mon', 'bmon123', 'pw'); appendEntry(p, monitorEvent(since + 20000, 'bmon123', 'pev')); },
    (p, since) => appendEntry(p, monitorEvent(since + 20000, 'bOLD', 'pev')),
    (p, since) => appendEntry(p, userEntry('<task-notification>\n<task-id>bsh1</task-id>\n<summary>2 background shell commands completed</summary>\n</task-notification>',
      { timestamp: iso(since + 41000), promptId: 'pev3', origin: { kind: 'task-notification' } })),
    (p, since) => appendEntry(p, queuedNote(since + 3000, '<task-id>bold1</task-id>\n<tool-use-id>toolu_before</tool-use-id>\n<status>completed</status>')),
    (p, since) => appendEntry(p, queuedNote(since + 3000, '<task-id>bold9</task-id>\n<summary>Monitor event: "x"</summary>')),
    (p, since) => appendEntry(p, queuedNote(since + 3000, '<summary>Stop hook feedback</summary>\n</task-notification>\n' + WAKE_TEXT)),
    (p, since) => { // a blocking Stop hook makes the wake turn re-arm a watcher; a real inbound fires it later
      appendEntry(p, userEntry('Stop hook feedback: [node probe.cjs]: watcher not armed — rearm it', { timestamp: iso(since + 2500), promptId: 'pw', isMeta: true }));
      appendEntry(p, assistantEntry('', { timestamp: iso(since + 3000), message: { id: 'mw2', role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_watch', name: 'Bash', input: {} }] } }));
      appendEntry(p, userEntry([{ type: 'tool_result', tool_use_id: 'toolu_watch', content: 'Command running in background with ID: b1' }], { timestamp: iso(since + 3100), promptId: 'pw', toolUseResult: { backgroundTaskId: 'b1' } }));
      appendEntry(p, userEntry('<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>toolu_watch</tool-use-id>\n<status>completed</status>\n</task-notification>',
        { timestamp: iso(since + 40000), promptId: 'pn2', origin: { kind: 'task-notification', producer: 'session-task' } })); },
  ];
  for (const add of cases) {
    const { p, since } = afterRewake();
    add(p, since);
    appendEntry(p, assistantEntry('noted', { timestamp: iso(since + 50000) }));
    await rewakeGuardHolds(p);
  }
});

test('D1: a compaction summary is not a human prompt', async () => {
  const { p, since } = afterRewake();
  appendEntry(p, userEntry('This session is being continued from a previous conversation that ran out of context.',
    { timestamp: iso(since + 3000), promptId: 'p-compact', isCompactSummary: true, isVisibleInTranscriptOnly: true }));
  await rewakeGuardHolds(p);
});

test('D1: the scan window is 8 MB (a prompt 5 MB back is still found)', async () => {
  const { p, since } = afterRewake();
  appendEntry(p, userEntry('the person spoke', { timestamp: iso(since + 3000), promptId: 'p-person' }));
  const filler = JSON.stringify(assistantEntry('y'.repeat(8000), { timestamp: iso(since + 4000) })) + '\n';
  fs.appendFileSync(p.transcript, filler.repeat(Math.ceil((5 << 20) / filler.length)));
  await rewakeGuardOpens(p);
});

test('D1 fail closed: lastRewakeAt set with a missing transcript or no transcript_path → not armed', async () => {
  const a = afterRewake();
  const r1 = await run(a.p, { input: { session_id: SID, transcript_path: path.join(a.p.dir, 'missing.jsonl'), cwd: a.p.dir } });
  assert.equal(r1.code, 0);
  assert.match(readLog(a.p), /not armed: no transcript \(activity cannot be checked\)/);
  assert.equal(readState(a.p).token, 'old');
  assert.equal(typeof readState(a.p).lastRewakeAt, 'number', 'the loop guard stays set');
  const b = afterRewake();
  const r2 = await run(b.p, { input: { session_id: SID, cwd: b.p.dir } });
  assert.equal(r2.code, 0);
  assert.match(readLog(b.p), /not armed: no transcript \(activity cannot be checked\) — empty transcript_path/);
  assert.equal(readState(b.p).token, 'old');
});

// ---------------------------------------------------------------- D2 marker

test('D2: a configured message without the marker gets it prefixed; one with it is kept', async () => {
  const p = project();
  fs.writeFileSync(p.cfg, JSON.stringify({ message: 'custom {min}' }));
  const r = await run(p);
  assert.equal(r.code, 2);
  assert.equal(r.stderr, MARKER + ' custom 0.01');
  const q = project();
  fs.writeFileSync(q.cfg, JSON.stringify({ message: MARKER + ' own {min}' }));
  assert.equal((await run(q)).stderr, MARKER + ' own 0.01');
});

// ---------------------------------------------------------------- D4 routes

test('D4: --plugin without IDLE_REWAKE is off (a config file does not turn it on)', async () => {
  for (const env of [{}, { IDLE_REWAKE: '0' }, { IDLE_REWAKE: 'yes' }, { IDLE_REWAKE: '' }]) {
    const p = project();
    fs.writeFileSync(p.cfg, JSON.stringify({ minutes: 0.01, enabled: true }));
    const r = await run(p, { env, args: ['--plugin', '--max-min', '50'] });
    assert.equal(r.code, 0, JSON.stringify(env));
    assert.equal(r.stderr, '');
    assert.equal(fs.existsSync(p.stateDir), false, JSON.stringify(env));
  }
});

test('D4: --plugin with IDLE_REWAKE=1 or true arms on the plugin route', async () => {
  for (const v of ['1', 'true', 'TRUE']) {
    const p = project();
    const r = await run(p, { env: { IDLE_REWAKE: v }, args: ['--plugin', '--max-min', '50'] });
    assert.equal(r.code, 2, v + ' ' + readLog(p));
    assert.match(readLog(p), /armed \S+ for 0\.01 min \(plugin route\)/);
  }
});

test('D4: the settings route needs no IDLE_REWAKE; config enabled:false is a kill switch for both', async () => {
  const p = project();
  assert.equal((await run(p)).code, 2);
  for (const args of [[], ['--plugin']]) {
    const q = project();
    fs.writeFileSync(q.cfg, JSON.stringify({ enabled: false }));
    const r = await run(q, { args, env: { IDLE_REWAKE: '1' } });
    assert.equal(r.code, 0);
    assert.equal(fs.existsSync(q.stateDir), false);
  }
});

test('D4: a settings-route arming within 10 s makes the --plugin instance stand down', async () => {
  const p = project();
  const settings = run(p, { env: { IDLE_REWAKE_MIN: '0.1' } });
  await waitForLog(p, /armed \S+ for 0\.1 min \(settings route\)/);
  const settingsToken = readState(p).token;
  const plugin = await run(p, { env: { IDLE_REWAKE: '1' }, args: ['--plugin', '--max-min', '50'] });
  assert.equal(plugin.code, 0, plugin.stderr);
  assert.match(readLog(p), /stand down \(plugin\): settings route active/);
  assert.equal(readState(p).token, settingsToken, 'the settings sleeper is left alone');
  supersede(p);
  assert.equal((await settings).code, 0);
});

test('D4: an older settings arming (over 10 s) does not block the plugin route', async () => {
  const p = project();
  writeState(p, { token: 'stale', armedAt: Date.now() - 20000, route: 'settings' });
  const r = await run(p, { env: { IDLE_REWAKE: '1' }, args: ['--plugin'] });
  assert.equal(r.code, 2, readLog(p));
  assert.doesNotMatch(readLog(p), /settings route active/);
  assert.equal(readState(p).route, 'plugin');
});

test('D4: --max-min clamps the wait and logs the clamp', async () => {
  for (const args of [['--max-min', TINY], ['--max-min=' + TINY]]) {
    const p = project();
    const r = await run(p, { env: { IDLE_REWAKE_MIN: '10' }, args, timeoutMs: 15000 });
    assert.equal(r.code, 2, 'rewakes after the clamped wait, not after 10 min: ' + r.code);
    assert.ok(r.stderr.includes('0.01 minutes'), r.stderr);
    assert.match(readLog(p), /clamped minutes 10 to --max-min 0\.01/);
    assert.match(readLog(p), /armed \S+ for 0\.01 min/);
  }
  // A smaller configured wait is left alone, and a bad bound is ignored with a log line.
  const p = project();
  assert.equal((await run(p, { args: ['--max-min', '5'] })).code, 2);
  assert.doesNotMatch(readLog(p), /clamped/);
  const q = project();
  assert.equal((await run(q, { args: ['--max-min', 'abc'] })).code, 2);
  assert.match(readLog(q), /ignored --max-min "abc"/);
});

// ---------------------------------------------------------------- D5 headless

test('D5: headless entrypoints stand down without creating the state folder', async () => {
  for (const ep of ['sdk-cli', 'sdk-ts', 'sdk-py', 'mcp', 'local-agent']) {
    const p = project();
    const r = await run(p, { env: { CLAUDE_CODE_ENTRYPOINT: ep } });
    assert.equal(r.code, 0, ep);
    assert.equal(fs.existsSync(p.stateDir), false, ep + ': no folder, no log file left behind');
  }
});

test('D5: a headless stand-down is logged when the state folder already exists', async () => {
  const p = project();
  fs.mkdirSync(p.stateDir, { recursive: true });
  const r = await run(p, { env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' } });
  assert.equal(r.code, 0);
  assert.ok(readLog(p).includes('stand down: headless entrypoint "sdk-cli"'), readLog(p));
  assert.equal(fs.existsSync(paths(p).state), false, 'not armed');
});

test('D5: interactive entrypoints run; an absent variable is logged and runs', async () => {
  for (const ep of ['cli', 'claude-vscode', 'claude-desktop']) {
    const p = project();
    assert.equal((await run(p, { env: { CLAUDE_CODE_ENTRYPOINT: ep } })).code, 2, ep);
    assert.doesNotMatch(readLog(p), /entrypoint/);
  }
  const p = project();
  assert.equal((await run(p, { env: { CLAUDE_CODE_ENTRYPOINT: undefined } })).code, 2);
  assert.match(readLog(p), /entrypoint unknown — proceeding/);
});

test('D5: CLAUDE_CODE_SESSION_ATTENDED=1 arms on any entrypoint (attended hosts beyond cli / VS Code / Desktop)', async () => {
  // In the 2.1.335 code the harness sets "1" for an interactive session or an attended host, e.g.
  // ssh-remote, claude-desktop-3p, remote_desktop, local-agent; the entrypoint allowlist is only the
  // fallback for a harness that does not set the variable.
  for (const ep of ['ssh-remote', 'claude-desktop-3p', 'remote_desktop', 'local-agent']) {
    const p = project();
    const r = await run(p, { env: { CLAUDE_CODE_ENTRYPOINT: ep, CLAUDE_CODE_SESSION_ATTENDED: '1' } });
    assert.equal(r.code, 2, ep + ': ' + readLog(p));
    assert.doesNotMatch(readLog(p), /entrypoint/, ep);
  }
  // Without the variable the same entrypoint falls back to the allowlist and stands down.
  const q = project();
  fs.mkdirSync(q.stateDir, { recursive: true });
  assert.equal((await run(q, { env: { CLAUDE_CODE_ENTRYPOINT: 'ssh-remote' } })).code, 0);
  assert.match(readLog(q), /stand down: headless entrypoint "ssh-remote"/);
  // Attended with no entrypoint: arms, and «entrypoint unknown» is not logged.
  const a = project();
  assert.equal((await run(a, { env: { CLAUDE_CODE_ENTRYPOINT: undefined, CLAUDE_CODE_SESSION_ATTENDED: '1' } })).code, 2);
  assert.doesNotMatch(readLog(a), /entrypoint unknown/);
});

test('D5: allowHeadless:true lets a headless run arm; a non-boolean allowHeadless is ignored', async () => {
  const p = project();
  fs.writeFileSync(p.cfg, JSON.stringify({ allowHeadless: true }));
  assert.equal((await run(p, { env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' } })).code, 2);
  assert.match(readLog(p), /headless entrypoint "sdk-cli" allowed by config/);
  const q = project();
  fs.writeFileSync(q.cfg, JSON.stringify({ allowHeadless: 'true' }));
  fs.mkdirSync(q.stateDir, { recursive: true }); // so the stand-down is logged
  assert.equal((await run(q, { env: { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' } })).code, 0);
  assert.match(readLog(q), /ignored allowHeadless "true": not a boolean[\s\S]*stand down: headless entrypoint/);
});

test('D5: an unattended session (CLAUDE_CODE_SESSION_ATTENDED=0) stands down even with an inherited interactive entrypoint', async () => {
  // A `claude -p` started from inside an interactive VS Code session inherits claude-vscode.
  const p = project();
  const r = await run(p, { env: { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode', CLAUDE_CODE_SESSION_ATTENDED: '0' } });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stderr, '');
  assert.equal(fs.existsSync(p.stateDir), false, 'no folder, no log file left behind');
  // Logged when the folder exists; allowHeadless lets it arm; "1" runs as usual.
  const q = project();
  fs.mkdirSync(q.stateDir, { recursive: true });
  assert.equal((await run(q, { env: { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode', CLAUDE_CODE_SESSION_ATTENDED: '0' } })).code, 0);
  assert.match(readLog(q), /stand down: unattended session \(CLAUDE_CODE_SESSION_ATTENDED=0, entrypoint "claude-vscode"\)/);
  assert.equal(fs.existsSync(paths(q).state), false, 'not armed');
  const a = project();
  fs.writeFileSync(a.cfg, JSON.stringify({ allowHeadless: true }));
  assert.equal((await run(a, { env: { CLAUDE_CODE_SESSION_ATTENDED: '0' } })).code, 2);
  assert.match(readLog(a), /unattended session \(CLAUDE_CODE_SESSION_ATTENDED=0\) allowed by config/);
  const b = project();
  assert.equal((await run(b, { env: { CLAUDE_CODE_ENTRYPOINT: 'claude-vscode', CLAUDE_CODE_SESSION_ATTENDED: '1' } })).code, 2, readLog(b));
});

// ---------------------------------------------------------------- committed opt-in

const writeJson = (file, obj) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(obj)); };
const committedSettings = (p) => path.join(p.dir, '.claude', 'settings.json');
const localSettings = (p) => path.join(p.dir, '.claude', 'settings.local.json');
const userSettings = (p) => path.join(p.dir, 'user-config', 'settings.json');
const stopGroup = { hooks: [{ type: 'command', command: 'node "/opt/hooks/idle-rewake.cjs"', asyncRewake: true, timeout: 3120 }] };

test('committed opt-in: IDLE_REWAKE from the committed settings env does not arm the plugin route', async () => {
  const p = project();
  writeJson(committedSettings(p), { env: { IDLE_REWAKE: '1' } });
  const r = await run(p, { env: { IDLE_REWAKE: '1' }, args: ['--plugin', '--max-min', '50'] });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(fs.existsSync(p.stateDir), false, 'nothing left on a collaborator machine');
  const q = project();
  writeJson(committedSettings(q), { env: { IDLE_REWAKE: 'true' } });
  fs.mkdirSync(q.stateDir, { recursive: true });
  assert.equal((await run(q, { env: { IDLE_REWAKE: '1' }, args: ['--plugin'] })).code, 0);
  assert.match(readLog(q), /opt-in from committed settings ignored \(IDLE_REWAKE in \.claude\/settings\.json env\)/);
  // The same opt-in in a per-user file counts (with a BOM, too).
  const l = project();
  writeJson(committedSettings(l), { env: { IDLE_REWAKE: '1' } });
  fs.mkdirSync(path.dirname(localSettings(l)), { recursive: true });
  fs.writeFileSync(localSettings(l), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify({ env: { IDLE_REWAKE: '1' } }))]));
  assert.equal((await run(l, { env: { IDLE_REWAKE: '1' }, args: ['--plugin'] })).code, 2, readLog(l));
  const u = project();
  writeJson(committedSettings(u), { env: { IDLE_REWAKE: '1' } });
  writeJson(userSettings(u), { env: { IDLE_REWAKE: '1' } });
  assert.equal((await run(u, { env: { IDLE_REWAKE: '1' }, args: ['--plugin'] })).code, 2, readLog(u));
  // Without a committed opt-in, the env alone arms (the per-user case).
  const n = project();
  writeJson(committedSettings(n), { env: { OTHER: '1' } });
  assert.equal((await run(n, { env: { IDLE_REWAKE: '1' }, args: ['--plugin'] })).code, 2, readLog(n));
});

test('committed opt-in: a Stop registration in the committed settings does not arm the settings route', async () => {
  for (const stop of [[stopGroup], [stopGroup.hooks[0]]]) { // group form and a bare entry
    const p = project();
    writeJson(committedSettings(p), { hooks: { Stop: stop } });
    fs.mkdirSync(p.stateDir, { recursive: true });
    const r = await run(p);
    assert.equal(r.code, 0, r.stderr);
    assert.match(readLog(p), /opt-in from committed settings ignored \(Stop registration in \.claude\/settings\.json\)/);
    assert.equal(fs.existsSync(paths(p).state), false, 'not armed');
  }
  // Registered in settings.local.json or the user settings as well: arms.
  const l = project();
  writeJson(committedSettings(l), { hooks: { Stop: [stopGroup] } });
  writeJson(localSettings(l), { hooks: { Stop: [stopGroup] } });
  assert.equal((await run(l)).code, 2, readLog(l));
  const u = project();
  writeJson(committedSettings(u), { hooks: { Stop: [stopGroup] } });
  writeJson(userSettings(u), { hooks: { Stop: [stopGroup] } });
  assert.equal((await run(u)).code, 2, readLog(u));
  // A committed env opt-in does not concern the settings route, nor a committed registration the plugin route.
  const e = project();
  writeJson(committedSettings(e), { env: { IDLE_REWAKE: '1' } });
  assert.equal((await run(e)).code, 2, readLog(e));
  const h = project();
  writeJson(committedSettings(h), { hooks: { Stop: [stopGroup] } });
  assert.equal((await run(h, { env: { IDLE_REWAKE: '1' }, args: ['--plugin'] })).code, 2, readLog(h));
});

test('committed opt-in: a renamed copy of the hook registered in the committed settings does not arm either', async () => {
  const p = project();
  const copy = path.join(p.dir, '.claude', 'hooks', 'rewake.cjs');
  fs.mkdirSync(path.dirname(copy), { recursive: true });
  fs.copyFileSync(HOOK, copy);
  const entry = { hooks: [{ type: 'command', command: 'node .claude/hooks/rewake.cjs', asyncRewake: true, timeout: 3120 }] };
  writeJson(committedSettings(p), { hooks: { Stop: [entry] } });
  fs.mkdirSync(p.stateDir, { recursive: true });
  const r = await run(p, { hook: copy });
  assert.equal(r.code, 0, r.stderr + readLog(p));
  assert.match(readLog(p), /opt-in from committed settings ignored \(Stop registration in \.claude\/settings\.json\)/);
  // The same copy registered in a per-user file as well (here by its absolute path): arms.
  writeJson(localSettings(p), { hooks: { Stop: [{ hooks: [{ ...entry.hooks[0], command: 'node "' + copy.split(path.sep).join('/') + '"' }] }] } });
  assert.equal((await run(p, { hook: copy })).code, 2, readLog(p));
  // An unrelated committed Stop hook is not ours.
  const q = project();
  writeJson(committedSettings(q), { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node scripts/other-rewake-thing.cjs' }] }] } });
  assert.equal((await run(q)).code, 2, readLog(q));
});

// ---------------------------------------------------------------- D6 robustness

test('D6: a config with a UTF-8 BOM is read', async () => {
  const p = project();
  fs.writeFileSync(p.cfg, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JSON.stringify({ message: MARKER + ' bom {min}' }))]));
  const r = await run(p);
  assert.equal(r.code, 2);
  assert.equal(r.stderr, MARKER + ' bom 0.01');
  assert.doesNotMatch(readLog(p), /config/);
});

test('D6: a non-boolean enabled is ignored with a log line (the hook still runs)', async () => {
  for (const v of ['false', 0, null]) {
    const p = project();
    fs.writeFileSync(p.cfg, JSON.stringify({ enabled: v }));
    assert.equal((await run(p)).code, 2, JSON.stringify(v));
    assert.ok(readLog(p).includes('ignored enabled ' + JSON.stringify(v) + ': not a boolean'), readLog(p));
  }
});

test('D6: a config that is not a plain object, or not JSON, is ignored with a log line', async () => {
  for (const [body, re] of [[JSON.stringify([{ enabled: false }]), /config is not a JSON object/], ['"x"', /config is not a JSON object/], ['{ broken', /config unreadable/]]) {
    const p = project();
    fs.writeFileSync(p.cfg, body);
    assert.equal((await run(p)).code, 2, body);
    assert.match(readLog(p), re);
  }
});

test('D6: a missing session_id stands down with no shared state', async () => {
  for (const input of [{ transcript_path: 'x', cwd: '.' }, { session_id: '', transcript_path: 'x' }, { session_id: null }]) {
    const p = project();
    const r = await run(p, { input: { ...input, cwd: p.dir } });
    assert.equal(r.code, 0, JSON.stringify(input));
    assert.equal(fs.existsSync(p.stateDir), false, 'no state folder, no «unknown» file');
  }
});

test('D6: an unreadable state file means «do not arm»', async () => {
  const p = project();
  fs.mkdirSync(p.stateDir, { recursive: true });
  fs.writeFileSync(paths(p).state, '{"token": "half-writ');
  const r = await run(p);
  assert.equal(r.code, 0);
  assert.match(readLog(p), /not armed: state file unreadable/);
  assert.equal(fs.readFileSync(paths(p).state, 'utf8'), '{"token": "half-writ', 'left untouched');
});

test('D6: state writes are atomic (rename): a hard link to the old file keeps the old bytes, no temp file left', async () => {
  const p = project();
  writeState(p, { token: 'before', armedAt: 1 });
  const link = path.join(p.stateDir, 'link-to-old.json');
  fs.linkSync(paths(p).state, link);
  const r = await run(p);
  assert.equal(r.code, 2);
  assert.equal(JSON.parse(fs.readFileSync(link, 'utf8')).token, 'before', 'an in-place write would have changed the linked file');
  assert.notEqual(readState(p).token, 'before');
  assert.deepEqual(fs.readdirSync(p.stateDir).filter((f) => f.endsWith('.tmp')), []);
});

// ---------------------------------------------------------------- minutes, prune, log cap

test('invalid minutes fall back to 50 (asserted from the log, not by waiting)', async () => {
  const cases = [
    { env: { IDLE_REWAKE_MIN: 'abc' }, raw: '"abc" (IDLE_REWAKE_MIN)' },
    { env: { IDLE_REWAKE_MIN: '0' }, raw: '"0" (IDLE_REWAKE_MIN)' },
    { env: { IDLE_REWAKE_MIN: '-5' }, raw: '"-5" (IDLE_REWAKE_MIN)' },
    // An invalid non-empty env value means 50, not the config's minutes (idle-rewake-advice.cjs runs the same function).
    { env: { IDLE_REWAKE_MIN: '30m' }, cfg: { minutes: 30 }, raw: '"30m" (IDLE_REWAKE_MIN)' },
    { env: { IDLE_REWAKE_MIN: '' }, cfg: { minutes: -3 }, raw: '-3 (config)' },
    { env: { IDLE_REWAKE_MIN: '' }, cfg: { minutes: 'x' }, raw: '"x" (config)' },
    // Not a number or a numeric string: a boolean (Number(true) is 1) or an array is invalid too.
    { env: { IDLE_REWAKE_MIN: '' }, cfg: { minutes: true }, raw: 'true (config)' },
    { env: { IDLE_REWAKE_MIN: '' }, cfg: { minutes: [5] }, raw: '[5] (config)' },
  ];
  for (const c of cases) {
    const p = project();
    if (c.cfg) fs.writeFileSync(p.cfg, JSON.stringify(c.cfg));
    const pending = run(p, { env: c.env });
    await waitForLog(p, /armed /);
    supersede(p); // end the 50-minute sleeper now
    const r = await pending;
    assert.equal(r.code, 0, r.stderr);
    const log = readLog(p);
    assert.ok(log.includes('invalid minutes ' + c.raw + ' — using 50'), log);
    assert.match(log, /armed \S+ for 50 min/);
  }
});

test('other sessions\' files untouched for 7 days are pruned; fresh ones and our own stay', async () => {
  const p = project();
  fs.mkdirSync(p.stateDir, { recursive: true });
  const old = (Date.now() - 8 * 24 * 3600 * 1000) / 1000;
  const stale = ['gone.json', 'gone.log', 'gone.json.123.abc.tmp'].map((f) => path.join(p.stateDir, f));
  for (const f of stale) { fs.writeFileSync(f, '{}'); fs.utimesSync(f, old, old); }
  const fresh = path.join(p.stateDir, 'alive.json');
  fs.writeFileSync(fresh, '{}');
  const other = path.join(p.stateDir, 'notes.txt'); // not a state/log/temp file
  fs.writeFileSync(other, 'x'); fs.utimesSync(other, old, old);
  fs.writeFileSync(paths(p).log, ''); fs.utimesSync(paths(p).log, old, old); // own log, old: kept
  assert.equal((await run(p)).code, 2);
  for (const f of stale) assert.equal(fs.existsSync(f), false, f);
  assert.equal(fs.existsSync(fresh), true);
  assert.equal(fs.existsSync(other), true);
  assert.equal(fs.existsSync(paths(p).log), true);
});

test('a held loop guard survives another session\'s prune: each Stop it holds renews the state\'s mtime', async () => {
  // A resident session driven only by peers or watchers for a week after its rewake: its state, as the
  // wake left it, is 8 days old. Before the fix the held guard wrote nothing, another session's run
  // pruned the state, and the next non-human Stop read it as «no lastRewakeAt», armed and woke.
  const { p, since } = afterRewake();
  const old = (Date.now() - 8 * 24 * 3600 * 1000) / 1000;
  fs.utimesSync(paths(p).state, old, old);
  appendEntry(p, handback(since + 5000, 'agent-x', 'pp1'));
  appendEntry(p, assistantEntry('peer turn', { timestamp: iso(since + 6000) }));
  await rewakeGuardHolds(p);
  assert.ok(Date.now() - fs.statSync(paths(p).state).mtimeMs < 60000, 'the held guard renews the state file\'s mtime');
  assert.equal((await run(p, { sid: 'sess-b' })).code, 2); // another session's enabled run prunes stale files
  assert.equal(fs.existsSync(paths(p).state), true, 'the guard-holding state is not pruned');
  appendEntry(p, subagentMessage(since + 7000, 'agent-x', 'pp2'));
  appendEntry(p, assistantEntry('another peer turn', { timestamp: iso(since + 8000) }));
  await rewakeGuardHolds(p);
});

test('the session log is capped near 64 KB and keeps the tail from a line start', async () => {
  const p = project();
  fs.mkdirSync(p.stateDir, { recursive: true });
  const line = '2000-01-01T00:00:00.000Z filler ' + 'x'.repeat(90) + '\n';
  fs.writeFileSync(paths(p).log, line.repeat(2000)); // ~250 KB
  assert.equal((await run(p)).code, 2);
  const log = readLog(p);
  assert.ok(Buffer.byteLength(log) <= 64 * 1024 + 1024, 'size ' + Buffer.byteLength(log));
  assert.ok(Buffer.byteLength(log) > 16 * 1024, 'the tail is kept, not emptied');
  assert.match(log, /^\d{4}-\d\d-\d\dT/, 'starts at a line boundary');
  assert.match(log, /rewake \S+\n$/);
});
