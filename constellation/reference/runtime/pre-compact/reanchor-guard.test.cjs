#!/usr/bin/env node
// reanchor-guard.test.cjs — contract tests for reanchor-guard.cjs (node --test reanchor-guard.test.cjs).
// Every guarantee runs the real hook in a child process against a throwaway project.
// GUARD_MODULE=<path> runs the same tests against another copy; the mutation-kill test at the end
// uses it to prove each guarantee's test FAILS when the guarding code is removed.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, spawnSync } = require('child_process');

const G = process.env.GUARD_MODULE || path.join(__dirname, 'reanchor-guard.cjs');
const IN_MUTANT = !!process.env.GUARD_MODULE;
const FORBID = 'Qorvex';                                         // an invented token a project forbids
const PRIVATE_NAME = 'Zorblax-Internal';                        // stands in for a private project name
const EN = 'This is a complete English paragraph that the model wrote while the configured language was Korean and it keeps going with the usual function words in it so that it is clearly drift and not a list of terms at all.';
const EN2 = 'Another full English paragraph follows here, and it is written in plain prose with the common words that make it read as a sentence rather than as a list of names or identifiers from the code.';
const KO = '훅 배선은 끝났어요. 다음 단계로 transcript 꼬리에서 마지막 응답을 읽고, 문자 체계 비율을 재서 임계값 아래면 다음 사용자 턴에 다이제스트를 넣어요. 오탐이 나면 쿨다운으로 한 번만 울리게 했어요. 검사도 되돌린 사본에서 실패하는지 확인했어요.';
const SHORT = '네, 진행할게요.';
// Korean share 0.25 with English function words: 'ok' at the default threshold 0.15, 'drift' at 0.5.
const MIX = '설정은 그대로 두고 다음 단계로 넘어가요 확인했어요 정리했어요. I checked the hook and the transcript tail and it is fine so we can move on to the next part of the work now.';
// ≥ 25 units, low Korean share, no English function words: a term list ('ident'), not drift.
const TERMS = '점검 목록: hook digest cooldown threshold transcript tail verdict share units profile marker resolver toggle card budget archive claim session state cursor probe watcher bridge relay board outbox inbox echo mirror 전부 확인.';

const tmpRoots = [];
process.on('exit', () => { for (const d of tmpRoots) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });

function baseConfig() {
  return {
    language: 'korean',
    standingFrom: [{ file: 'AGENTS.md', keys: ['언어', '문체', '용어', '없는키'] }],
    denyPatterns: [FORBID], denyFrom: '.agent/deny.local.json',
    resolver: { script: 'resolver.cjs' },
    markers: [
      { label: 'subscaler', path: '.agent/subscaler.json', fields: ['on'] },
      { label: 'speculation', path: '.agent/speculation.json', fields: ['mode'], absentMeans: 'off' },
    ],
    pointers: ['.agent/compact-handoff.md'],
    cooldownMin: 0,
  };
}
// cfg === null → no config file at all.
function mkProject(cfg = baseConfig(), opt = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-'));
  tmpRoots.push(root);
  const dir = path.join(root, 'proj'); const home = path.join(root, 'home');
  const ag = path.join(dir, '.agent');
  fs.mkdirSync(ag, { recursive: true }); fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), [
    '- **언어**: 한국어',
    '- **문체**: 짧은 평서문으로 써요.',
    `- **용어**: 약어는 풀어서 써요 (「${FORBID} 설정」 → 「전체 설정」). 표에서는 줄여도 돼요.`,
    `- **프로젝트**: ${PRIVATE_NAME} 와 ${FORBID} 언급이 섞인 줄이에요.`,
  ].join('\n'));
  fs.writeFileSync(path.join(ag, 'speculation.json'), JSON.stringify({ mode: 'off' }));
  fs.writeFileSync(path.join(ag, 'subscaler.json'), JSON.stringify({ on: false }));   // the resolver must override this
  fs.writeFileSync(path.join(ag, 'deny.local.json'), JSON.stringify({ names: [PRIVATE_NAME] }));
  fs.writeFileSync(path.join(dir, 'resolver.cjs'), "process.stdout.write(JSON.stringify({resolved:{subscaler:{on:true,effort:'high'}},provenance:{subscaler:'organization'},known:['subscaler']}))");
  fs.writeFileSync(path.join(ag, 'compact-handoff.md'), '# h\n<!-- standing-card:start -->\n## card\n1. OUTBOX_PATH rule\n<!-- standing-card:end -->\n' + 'x'.repeat(opt.handoffPad ?? 50000));
  if (cfg) fs.writeFileSync(path.join(ag, 'reanchor.json'), JSON.stringify(cfg));
  return { root, dir, home, state: path.join(ag, '.reanchor-state') };
}
function setConfig(p, cfg) { fs.writeFileSync(path.join(p.dir, '.agent', 'reanchor.json'), JSON.stringify(cfg)); }
function envFor(p, { withProjectDir = true, env: extra = {} } = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(CLAUDE_|REANCHOR_|NODE_TEST|ECHO_)/.test(k)) env[k] = v;
  env.HOME = p.home; env.USERPROFILE = p.home;
  if (withProjectDir) env.CLAUDE_PROJECT_DIR = p.dir;
  return Object.assign(env, extra);
}
function run(p, mode, input = {}, opt = {}) {
  const r = spawnSync(process.execPath, [...(opt.pre || []), G, `--${mode}`], { input: typeof input === 'string' ? input : JSON.stringify(input), env: envFor(p, opt), cwd: opt.cwd || p.dir, encoding: 'utf8', timeout: opt.timeout || 30000, maxBuffer: 64 << 20 });
  return { out: r.stdout || '', err: r.stderr || '', status: r.status };
}
const ctxOf = (out) => { try { return JSON.parse(out).hookSpecificOutput.additionalContext; } catch { return ''; } };
const stateFile = (dir, sid) => path.join(dir, `${sid}.ra-state.json`);
const readState = (p, sid, dir = p.state) => { try { return JSON.parse(fs.readFileSync(stateFile(dir, sid), 'utf8')); } catch { return null; } };
const tLine = (id, text) => JSON.stringify({ type: 'assistant', message: { id, content: [{ type: 'text', text }] } });
function transcript(p, name, lines) { const f = path.join(p.dir, name); fs.writeFileSync(f, lines.join('\n') + '\n'); return f; }
const MODES = ['observe', 'batch', 'prompt', 'compact', 'gc', 'subagent', 'digest'];

// ---- opt-in ------------------------------------------------------------------------------------------
test('inert: no config file → every mode exits 0 with no output and no state', () => {
  const p = mkProject(null);
  for (const withProjectDir of [true, false]) {
    for (const mode of MODES) {
      const r = run(p, mode, { session_id: 'S', cwd: p.dir, last_assistant_message: EN }, { withProjectDir });
      assert.equal(r.status, 0, mode); assert.equal(r.out, '', `${mode} printed output without a config`);
    }
  }
  assert.ok(!fs.existsSync(p.state), 'state directory was created without a config');
});

test('inert fast path: known project dir without a config exits without waiting for stdin', async () => {
  const p = mkProject(null);
  const code = await new Promise((res) => {
    const c = spawn(process.execPath, [G, '--batch'], { env: envFor(p), cwd: p.dir, stdio: ['pipe', 'ignore', 'ignore'] });
    const t = setTimeout(() => { c.kill(); res('timeout'); }, 5000);
    c.on('exit', (x) => { clearTimeout(t); c.stdin.destroy(); res(x); });   // stdin is never closed by us
  });
  assert.equal(code, 0, 'the hook waited on stdin although there is no config');
});

test('inert: enabled:false → no output and no state', () => {
  const p = mkProject({ ...baseConfig(), enabled: false });
  for (const mode of MODES) assert.equal(run(p, mode, { session_id: 'S', last_assistant_message: EN }).out, '', mode);
  assert.ok(!fs.existsSync(p.state));
});

// ---- scope ------------------------------------------------------------------------------------------------
test('agent_id payload → no output and no state write', () => {
  const p = mkProject();
  const tp = transcript(p, 't.jsonl', [tLine('m1', EN)]);
  for (const mode of ['observe', 'batch', 'prompt', 'compact']) {
    const r = run(p, mode, { session_id: 'S', agent_id: 'sub-1', transcript_path: tp, last_assistant_message: EN });
    assert.equal(r.out, '', `${mode} produced output inside a subagent`);
  }
  assert.ok(!fs.existsSync(p.state), 'a subagent payload wrote state');
});

test('agent_id payload does not consume the main session pending mark', () => {
  const p = mkProject();
  run(p, 'observe', { session_id: 'A', last_assistant_message: EN });
  const before = readState(p, 'A');
  assert.ok(before && before.pending, 'precondition: main session has a pending mark');
  assert.equal(run(p, 'prompt', { session_id: 'A', agent_id: 'sub-1' }).out, '');
  assert.equal(run(p, 'batch', { session_id: 'A', agent_id: 'sub-1' }).out, '');
  assert.deepEqual(readState(p, 'A'), before, 'subagent payload changed the main session state');
  assert.ok(ctxOf(run(p, 'prompt', { session_id: 'A' }).out).length > 0, 'main session lost its injection');
});

test('session isolation: another session in the same project neither clears nor takes the pending mark', () => {
  const p = mkProject();
  run(p, 'observe', { session_id: 'A', last_assistant_message: EN });
  assert.equal(run(p, 'prompt', { session_id: 'B' }).out, '', 'session B injected A\'s episode');
  run(p, 'observe', { session_id: 'B', last_assistant_message: KO });   // B is fine; must not clear A
  assert.ok(ctxOf(run(p, 'prompt', { session_id: 'A' }).out).length > 0);
});

test('no session_id → nothing observed, no state written', () => {
  const p = mkProject();
  assert.equal(run(p, 'observe', { last_assistant_message: EN }).out, '');
  assert.equal(run(p, 'prompt', {}).out, '');
  assert.ok(!fs.existsSync(p.state));
});

// ---- exclusive claim -----------------------------------------------------------------------------------
function runAsync(p, mode, input) {
  return new Promise((res) => {
    const c = spawn(process.execPath, [G, `--${mode}`], { env: envFor(p), cwd: p.dir });
    let o = ''; c.stdout.on('data', (d) => { o += d; }); c.on('close', () => res(o)); c.stdin.end(JSON.stringify(input));
  });
}
test('exclusive claim: concurrent copies of the prompt hook inject exactly once', async () => {
  const p = mkProject();
  const counts = [];
  for (let round = 0; round < 3; round++) {
    const sid = `C${round}`;
    run(p, 'observe', { session_id: sid, last_assistant_message: EN });
    const outs = await Promise.all([0, 1, 2, 3].map(() => runAsync(p, 'prompt', { session_id: sid })));
    counts.push(outs.filter((o) => ctxOf(o).length > 0).length);
  }
  assert.deepEqual(counts, [1, 1, 1], `injections per round: ${counts}`);
});

test('exclusive claim: an episode another copy already claimed is not injected again', () => {
  const p = mkProject();
  run(p, 'observe', { session_id: 'K', last_assistant_message: EN });
  const st = readState(p, 'K');
  fs.writeFileSync(path.join(p.state, `K.ra-claim-${st.pending.id}`), String(Date.now()));   // the other copy won
  assert.equal(run(p, 'prompt', { session_id: 'K' }).out, '', 'injected an episode claimed by another copy');
  assert.equal(readState(p, 'K').pending, null, 'the loser kept the pending mark');
});

test('episode id: copies that observe the same drift compute the same id (no shared state needed)', () => {
  const p = mkProject();
  const tp = transcript(p, 'e.jsonl', [tLine('m1', KO), tLine('m2', EN)]);
  const dirs = ['s1', 's2'].map((d) => path.join(p.root, d));
  for (const d of dirs) {
    run(p, 'observe', { session_id: 'E', transcript_path: tp }, { env: { REANCHOR_STATE_DIR: d } });
    run(p, 'observe', { session_id: 'F', last_assistant_message: EN }, { env: { REANCHOR_STATE_DIR: d } });
  }
  for (const sid of ['E', 'F']) {
    const [a, b] = dirs.map((d) => readState(p, sid, d));
    assert.ok(a.pending && b.pending, `${sid}: precondition — both copies saw the drift`);
    assert.equal(a.pending.id, b.pending.id, `${sid}: two copies of one drift got different episode ids`);
  }
  assert.notEqual(readState(p, 'E', dirs[0]).pending.id, readState(p, 'F', dirs[0]).pending.id, 'episode id ignores the session');
});

test('episode id: parallel PostToolBatch copies on a fresh drift (no pending mark yet) inject exactly once', async () => {
  const p = mkProject({ ...baseConfig(), cooldownMin: 10 });
  const counts = [];
  for (let round = 0; round < 6; round++) {
    const sid = `R${round}`;
    const tp = transcript(p, `r${round}.jsonl`, [tLine(`m${round}`, EN)]);
    const outs = await Promise.all([0, 1, 2, 3].map(() => runAsync(p, 'batch', { session_id: sid, transcript_path: tp, tool_calls: [] })));
    counts.push(outs.filter((o) => ctxOf(o).length > 0).length);
  }
  assert.deepEqual(counts, [1, 1, 1, 1, 1, 1], `injections per round: ${counts}`);
});

// ---- cooldown -------------------------------------------------------------------------------------------
function ageInjection(p, sid, ms) {
  const st = readState(p, sid); st.lastInjectAt = Date.now() - ms; fs.writeFileSync(stateFile(p.state, sid), JSON.stringify(st));
  const rec = path.join(p.state, `${sid}.ra-inject.json`);
  if (fs.existsSync(rec)) fs.writeFileSync(rec, JSON.stringify({ ...JSON.parse(fs.readFileSync(rec, 'utf8')), at: Date.now() - ms }));
}
test('cooldown: default 10 minutes between injections in one session', () => {
  const cfg = baseConfig(); delete cfg.cooldownMin;
  const p = mkProject(cfg);
  run(p, 'observe', { session_id: 'T', last_assistant_message: EN });
  assert.ok(ctxOf(run(p, 'prompt', { session_id: 'T' }).out), 'first episode not injected');
  run(p, 'observe', { session_id: 'T', last_assistant_message: EN });
  assert.equal(run(p, 'prompt', { session_id: 'T' }).out, '', 'injected inside the cooldown');
  ageInjection(p, 'T', 9 * 60e3);
  assert.equal(run(p, 'prompt', { session_id: 'T' }).out, '', 'injected after 9 minutes (default is 10)');
  ageInjection(p, 'T', 11 * 60e3);
  assert.ok(ctxOf(run(p, 'prompt', { session_id: 'T' }).out), 'not injected after the cooldown elapsed');
});

test('cooldown: survives a concurrent loser saving stale state over the winner', () => {
  const cfg = baseConfig(); delete cfg.cooldownMin;
  const p = mkProject(cfg);
  run(p, 'observe', { session_id: 'W', last_assistant_message: EN });
  const stale = readState(p, 'W');   // what a parallel copy loaded before the winner saved
  assert.ok(ctxOf(run(p, 'prompt', { session_id: 'W' }).out));
  fs.writeFileSync(stateFile(p.state, 'W'), JSON.stringify({ ...stale, pending: null }));   // the loser's save lands last
  run(p, 'observe', { session_id: 'W', last_assistant_message: EN });
  assert.equal(run(p, 'prompt', { session_id: 'W' }).out, '', 'the stale save erased the cooldown');
});

test('cooldownMin 0 is a value: a second episode injects at once', () => {
  const p = mkProject({ ...baseConfig(), cooldownMin: 0 });
  run(p, 'observe', { session_id: 'Z', last_assistant_message: EN });
  assert.ok(ctxOf(run(p, 'prompt', { session_id: 'Z' }).out));
  run(p, 'observe', { session_id: 'Z', last_assistant_message: EN });
  assert.ok(ctxOf(run(p, 'prompt', { session_id: 'Z' }).out), 'cooldownMin 0 was treated as the default');
});

// ---- observation ---------------------------------------------------------------------------------------
test('stop_hook_active: Stop still observes', () => {
  const p = mkProject();
  run(p, 'observe', { session_id: 'D', stop_hook_active: true, last_assistant_message: EN });
  assert.ok(ctxOf(run(p, 'prompt', { session_id: 'D' }).out));
});

test('a Korean final message clears the pending mark without injecting', () => {
  const p = mkProject();
  run(p, 'observe', { session_id: 'R', last_assistant_message: EN });
  run(p, 'observe', { session_id: 'R', last_assistant_message: KO });
  assert.equal(run(p, 'prompt', { session_id: 'R' }).out, '');
});

test('threshold default 0.15 on the guard path: a message with Korean share 0.25 is not drift', () => {
  const p = mkProject();   // baseConfig sets no threshold
  run(p, 'observe', { session_id: 'H', last_assistant_message: EN });
  run(p, 'observe', { session_id: 'H', last_assistant_message: MIX });
  assert.equal(readState(p, 'H').lastVerdict, 'ok', 'share 0.25 judged against a threshold other than 0.15');
  assert.equal(run(p, 'prompt', { session_id: 'H' }).out, '');
});

test('ident: a term-list message neither raises nor clears a pending mark', () => {
  const p = mkProject();
  run(p, 'observe', { session_id: 'I', last_assistant_message: TERMS });
  assert.equal(readState(p, 'I').lastVerdict, 'ident', 'precondition: the fixture is a term list');
  assert.equal(readState(p, 'I').pending, null, 'a term list raised a pending mark');
  assert.equal(run(p, 'prompt', { session_id: 'I' }).out, '', 'a term list was injected for');
});

test('Stop merge: same verdict whether or not the transcript already holds the final message', () => {
  const p = mkProject();
  for (const [finalText, earlier, wantPending] of [[EN, KO, true], [KO, EN, false]]) {
    const withFinal = transcript(p, 'with.jsonl', [tLine('m1', earlier), tLine('m2', finalText)]);
    const withoutFinal = transcript(p, 'without.jsonl', [tLine('m1', earlier)]);
    const sx = `X${wantPending}`, sy = `Y${wantPending}`;
    run(p, 'observe', { session_id: sx, transcript_path: withFinal, last_assistant_message: finalText });
    run(p, 'observe', { session_id: sy, transcript_path: withoutFinal, last_assistant_message: finalText });
    const a = readState(p, sx), b = readState(p, sy);
    assert.equal(a.lastVerdict, b.lastVerdict);
    assert.equal(!!a.pending, wantPending); assert.equal(!!b.pending, wantPending);
    if (wantPending) {
      assert.equal(a.pending.where, 'turn-final', 'final chunk was not taken from last_assistant_message');
      assert.equal(b.pending.where, 'turn-final');
    }
  }
});

test('Stop merge: a final measured from last_assistant_message is not re-raised at the next Stop', () => {
  const p = mkProject();
  const t1 = transcript(p, 't1.jsonl', [tLine('m1', KO)]);             // Stop 1: the final is not in the file yet
  run(p, 'observe', { session_id: 'N', transcript_path: t1, last_assistant_message: EN });
  assert.ok(ctxOf(run(p, 'prompt', { session_id: 'N' }).out), 'episode 1 not injected');
  const t2 = transcript(p, 't2.jsonl', [tLine('m1', KO), tLine('m2', EN), tLine('m3', SHORT)]);   // Stop 2: it is now
  run(p, 'observe', { session_id: 'N', transcript_path: t2, last_assistant_message: SHORT });
  assert.equal(run(p, 'prompt', { session_id: 'N' }).out, '', 'an already-handled final was measured again');
});

test('PostToolBatch: mid-turn narration in the transcript is observed and injected', () => {
  const p = mkProject();
  const tp = transcript(p, 'b.jsonl', [tLine('m1', KO), tLine('m2', EN)]);
  const r = run(p, 'batch', { session_id: 'P', transcript_path: tp, tool_calls: [] });
  const c = ctxOf(r.out);
  assert.ok(c.includes('mid-turn'), 'batch did not inject from the transcript');
  assert.equal(JSON.parse(r.out).hookSpecificOutput.hookEventName, 'PostToolBatch');
});

test('PostToolBatch: narration followed by short messages in the same batch is still measured', () => {
  const p = mkProject();
  const tp = transcript(p, 'b2.jsonl', [tLine('m1', EN), tLine('m2', SHORT), tLine('m3', SHORT + ' 계속')]);
  assert.ok(ctxOf(run(p, 'batch', { session_id: 'P2', transcript_path: tp }).out).includes('mid-turn'), 'only the newest message was read');
});

// A tool_result line the size of a screenshot or a large file read, written into the transcript itself.
const bigResultLine = (mb) => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '"assistant" '.repeat(Math.ceil(mb * 1048576 / 12)) }] } });
test('transcript tail: narration before a 6 MB tool_result line is still observed (5 MB payload too)', () => {
  const p = mkProject();
  const tp = transcript(p, 'big.jsonl', [tLine('m1', KO), tLine('m2', EN), bigResultLine(6)]);
  const payload = JSON.stringify({ session_id: 'L', hook_event_name: 'PostToolBatch', transcript_path: tp, cwd: p.dir,
    tool_calls: [{ tool_name: 'Read', tool_use_id: 't1', tool_input: { file_path: 'x' }, tool_response: 'y'.repeat(5 * 1024 * 1024) }] });
  const t0 = process.hrtime.bigint();
  const r = run(p, 'batch', payload);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  console.log(`# PostToolBatch wall-clock: transcript ${(fs.statSync(tp).size / 1048576).toFixed(1)} MB + payload ${(payload.length / 1048576).toFixed(1)} MB: ${ms.toFixed(0)} ms`);
  assert.ok(ctxOf(r.out).includes('mid-turn'), 'the drifted narration before the large line was not seen');
  assert.ok(ms < 10000, `${ms} ms`);
});

test('transcript tail: a large assistant line (5 MB tool input) is still read for its text', () => {
  const p = mkProject();
  const bigAssistant = JSON.stringify({ type: 'assistant', message: { id: 'm2', role: 'assistant', content: [
    { type: 'text', text: EN }, { type: 'tool_use', id: 'u1', name: 'Write', input: { content: 'z'.repeat(5 * 1024 * 1024) } }] } });
  const tp = transcript(p, 'bigA.jsonl', [tLine('m1', KO), bigAssistant]);
  assert.ok(ctxOf(run(p, 'batch', { session_id: 'BA', transcript_path: tp }).out).includes('mid-turn'));
});

test('unknown language: the detector is disabled and never guesses', () => {
  const p = mkProject({ ...baseConfig(), language: 'french' });
  run(p, 'observe', { session_id: 'U', last_assistant_message: EN });
  run(p, 'observe', { session_id: 'U', last_assistant_message: KO });
  assert.equal(run(p, 'prompt', { session_id: 'U' }).out, '');
});

test('language: the harness setting is primary; reanchor.json language is the fallback', () => {
  const p = mkProject();   // config says korean
  assert.match(run(p, 'digest').out, /korean \(\.agent\/reanchor\.json\)/, 'config fallback not used without a setting');
  fs.mkdirSync(path.join(p.dir, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(p.dir, '.claude', 'settings.local.json'), JSON.stringify({ language: 'english' }));
  const d = run(p, 'digest').out;
  assert.match(d, /english \(\.claude\/settings\.local\.json\)/, 'the harness setting did not win over the config');
  assert.doesNotMatch(d, /korean/);
  const cfg = baseConfig(); delete cfg.language; setConfig(p, cfg);
  fs.writeFileSync(path.join(p.dir, '.claude', 'settings.local.json'), JSON.stringify({ language: 'korean' }));
  assert.match(run(p, 'digest').out, /korean \(\.claude\/settings\.local\.json\)/);
});

// ---- digest -------------------------------------------------------------------------------------------------
test('digest deny: denyPatterns and denyFrom names are not re-injected', () => {
  const p = mkProject({ ...baseConfig(), standingFrom: [{ file: 'AGENTS.md', keys: ['용어', '프로젝트'] }] });
  const d = run(p, 'digest').out;
  assert.ok(d.includes('용어: 약어는'), 'precondition: the rule line is present');
  assert.ok(!d.includes(FORBID), 'a denied pattern was re-injected');
  assert.ok(!d.toLowerCase().includes(PRIVATE_NAME.toLowerCase()), 'a denied name was re-injected');
});

test('digest deny: an unreadable denyFrom withholds the rule lines (fail closed) and says so', () => {
  const p = mkProject({ ...baseConfig(), denyFrom: '.agent', standingFrom: [{ file: 'AGENTS.md', keys: ['프로젝트'] }] });
  const d = run(p, 'digest').out;
  assert.ok(!d.toLowerCase().includes(PRIVATE_NAME.toLowerCase()), 'a name from an unreadable deny file leaked');
  assert.match(d, /설정 형식 오류: denyFrom/);
  assert.match(d, /subscaler: on=true/, 'the values must still go out');
});

test('digest: a missing key and a missing source file are reported, not skipped', () => {
  const p = mkProject({ ...baseConfig(), standingFrom: [{ file: 'AGENTS.md', keys: ['없는키'] }, { file: 'NOPE.md', keys: ['x'] }] });
  const d = run(p, 'digest').out;
  assert.ok(d.includes('없는키')); assert.ok(d.includes('NOPE.md'));
});

test('digest resolver: consulted first and wins for toggles it knows; markers supply the rest', () => {
  const p = mkProject();
  const d = run(p, 'digest').out;
  assert.match(d, /subscaler: on=true/);
  assert.doesNotMatch(d, /subscaler: on=false/, 'a marker overrode the resolver');
  assert.match(d, /speculation: mode="off"/);
});

test('digest resolver: configured but unavailable is reported', () => {
  const p = mkProject({ ...baseConfig(), resolver: { script: 'nope.cjs' } });
  const d = run(p, 'digest').out;
  assert.match(d, /해석기 없음: nope\.cjs/);
  assert.match(d, /subscaler: on=false/, 'markers must still be read when the resolver is unavailable');
});

test('digest resolver: a resolver that hangs is cut off within the 3-second timeout', () => {
  const p = mkProject({ ...baseConfig(), resolver: { script: 'slow.cjs' } });
  fs.writeFileSync(path.join(p.dir, 'slow.cjs'), "setTimeout(() => process.stdout.write('{}'), 9000);");   // sleeps, burns no CPU
  const t0 = Date.now();
  const d = run(p, 'digest', {}, { timeout: 20000 }).out;
  const ms = Date.now() - t0;
  assert.ok(ms < 6500, `digest took ${ms} ms with a hanging resolver`);
  assert.match(d, /해석기 없음: slow\.cjs/);
});

test('digest tier 1 stays ≤ 1,900 chars even when maxDigestChars asks for more, and keeps the values', () => {
  const keys = Array.from({ length: 12 }, (_, i) => `긴키${i}`);
  const p = mkProject({ ...baseConfig(), maxDigestChars: 5000, standingFrom: [{ file: 'LONG.md', keys }] });
  fs.writeFileSync(path.join(p.dir, 'LONG.md'), keys.map((k) => `- **${k}**: ${'가나다라마바사 '.repeat(40)}`).join('\n'));
  const d = run(p, 'digest').out.replace(/\n$/, '');
  assert.ok(d.length <= 1900, `tier 1 is ${d.length} chars`);
  assert.match(d, /subscaler: on=true/, 'toggle values were pushed out by rule lines');
  assert.ok(d.includes('.agent/compact-handoff.md'), 'pointers were pushed out');
  const c = ctxOf(run(p, 'compact', { session_id: 'Q' }).out);
  assert.ok(c.length > 0 && c.length <= 1900, `compact digest is ${c.length} chars`);
});

test('injection tier 2 = digest + standing card, ≤ 9,500 chars', () => {
  const p = mkProject();
  run(p, 'observe', { session_id: 'E', last_assistant_message: EN });
  const c = ctxOf(run(p, 'prompt', { session_id: 'E' }).out);
  assert.ok(c.includes('OUTBOX_PATH rule'), 'card missing');
  assert.ok(c.includes('[re-anchor]'), 'digest missing');
  assert.ok(c.length <= 9500, `${c.length} chars`);
});

test('injectCard:false → the injection carries the digest without the standing card', () => {
  const p = mkProject({ ...baseConfig(), injectCard: false });
  run(p, 'observe', { session_id: 'NC', last_assistant_message: EN });
  const c = ctxOf(run(p, 'prompt', { session_id: 'NC' }).out);
  assert.ok(c.includes('[re-anchor]'), 'precondition: injected');
  assert.ok(!c.includes('OUTBOX_PATH rule'), 'injectCard:false still carried the card');
});

test('English-configured project gets English labels only', () => {
  const p = mkProject({ ...baseConfig(), language: 'english', standingFrom: [] });
  const d = run(p, 'digest').out;
  assert.match(d, /Response language/);
  assert.doesNotMatch(d, /응답 언어|토글 현재값|해석기/);
});

test('echo-mode board lookup: .constellation/ first, then collab-self/, else off', () => {
  const echo = { label: 'echo(.echo-mode)', kind: 'echo-mode', path: '{boardDir}/.echo-mode', agent: 'me' };
  const p = mkProject({ ...baseConfig(), markers: [echo] });
  const line = () => (run(p, 'digest').out.match(/echo\(\.echo-mode\): (\S+)/) || [])[1];
  assert.equal(line(), 'off', 'neither folder exists → off');
  fs.mkdirSync(path.join(p.dir, 'collab-self'));
  assert.equal(line(), 'off', 'folder without .echo-mode → off');
  fs.writeFileSync(path.join(p.dir, 'collab-self', '.echo-mode'), JSON.stringify({ me: { on: true } }));
  assert.equal(line(), 'on', 'collab-self/ fallback, on:true → on');
  fs.mkdirSync(path.join(p.dir, '.constellation'));
  fs.writeFileSync(path.join(p.dir, '.constellation', '.echo-mode'), JSON.stringify({ me: { level: 'mirror' } }));
  assert.equal(line(), 'mirror', '.constellation/ must win over collab-self/');
  fs.writeFileSync(path.join(p.dir, '.constellation', '.echo-mode'), JSON.stringify({ other: { level: 'on' } }));
  assert.equal(line(), 'off', 'agent missing → off');
  fs.writeFileSync(path.join(p.dir, '.constellation', '.echo-mode'), '{not json');
  assert.equal(line(), 'off', 'parse failure → off');
});

// ---- config shape robustness -------------------------------------------------------------------------------
const BAD_SHAPES = {
  markersObject: { markers: { a: 1 } },
  stateMarkersObject: { stateMarkers: {} },
  badMarkerFields: { markers: [{ label: 'bad', path: 'm.json', fields: 3 }, { label: 'speculation', path: '.agent/speculation.json', fields: ['mode'] }] },
  badMarkerPath: { markers: [{ label: 'bad', path: 5 }, { label: 'speculation', path: '.agent/speculation.json', fields: ['mode'] }] },
  standingFromString: { standingFrom: 'AGENTS.md' },
  standingFromItemBad: { standingFrom: [5, { file: 'AGENTS.md', keys: ['언어'] }] },
  pointersNumber: { pointers: 7 },
  resolverNumber: { resolver: 5 },
  labelsString: { labels: 'x' },
};
test('config shape: a malformed item prints one format-error line; compact and injection still go out', () => {
  for (const [name, bad] of Object.entries(BAD_SHAPES)) {
    const p = mkProject({ ...baseConfig(), ...bad });
    const c = run(p, 'compact', { session_id: 'CF' });
    assert.equal(c.status, 0, name); assert.equal(c.err, '', `${name}: stderr`);
    const cc = ctxOf(c.out);
    assert.ok(cc.includes('[re-anchor]') && cc.includes('응답 언어: korean'), `${name}: compact output lost: ${JSON.stringify(c.out.slice(0, 200))}`);
    if (name !== 'labelsString') assert.match(cc, /설정 형식 오류/, `${name}: the malformed item was not reported`);   // labels: ignored, not an error
    if (/^badMarker/.test(name)) assert.match(cc, /speculation: mode="off"/, `${name}: one bad marker took the good ones with it`);
    run(p, 'observe', { session_id: 'CF2', last_assistant_message: EN });
    assert.ok(ctxOf(run(p, 'prompt', { session_id: 'CF2' }).out).includes('[re-anchor]'), `${name}: injection lost`);
  }
});

test('config shape: a damaged state file does not stop the hook', () => {
  const p = mkProject();
  fs.mkdirSync(p.state, { recursive: true });
  fs.writeFileSync(stateFile(p.state, 'DS'), JSON.stringify({ seen: 5, finalTails: 'x', pending: 'str' }));
  const tp = transcript(p, 'ds.jsonl', [tLine('m1', EN)]);
  const r = run(p, 'batch', { session_id: 'DS', transcript_path: tp });
  assert.equal(r.status, 0); assert.equal(r.err, '');
  assert.ok(ctxOf(r.out).includes('[re-anchor]'), 'a damaged state file silenced the hook');
});

test('never throws: an exception inside the hook still exits 0 with empty stderr', () => {
  const p = mkProject();
  const pre = path.join(p.root, 'fault.cjs');
  fs.writeFileSync(pre, "require('fs').existsSync = () => { throw new Error('injected fault'); };\n");
  for (const mode of ['prompt', 'batch', 'observe', 'compact', 'digest']) {
    const r = run(p, mode, { session_id: 'X' }, { pre: ['--require', pre] });
    assert.equal(r.status, 0, `${mode}: exit ${r.status}`);
    assert.equal(r.err, '', `${mode}: stderr ${r.err.slice(0, 200)}`);
  }
});

// ---- other modes ------------------------------------------------------------------------------------------
test('subagent: language line only — the main digest never enters a lane', () => {
  const p = mkProject();
  const r = run(p, 'subagent', { session_id: 'S', agent_id: 'lane-1', agent_type: 'general' });
  const c = ctxOf(r.out);
  assert.match(c, /korean/);
  assert.ok(!c.includes('OUTBOX_PATH') && !c.includes('subscaler') && !c.includes('[re-anchor]'), c);
  assert.equal(JSON.parse(r.out).hookSpecificOutput.hookEventName, 'SubagentStart');
  assert.ok(!fs.existsSync(p.state) || !fs.readdirSync(p.state).some((n) => n.endsWith('.ra-state.json')), 'subagent wrote session state');
});

test('subagentLine:false → no subagent output', () => {
  const p = mkProject({ ...baseConfig(), subagentLine: false });
  assert.equal(run(p, 'subagent', { session_id: 'S', agent_id: 'lane-1' }).out, '');
});

test('double wiring: two copies of --subagent and of --compact emit once per event', async () => {
  const p = mkProject();
  const subs = await Promise.all([0, 1, 2].map(() => runAsync(p, 'subagent', { session_id: 'DW', agent_id: 'lane-7' })));
  assert.equal(subs.filter((o) => ctxOf(o)).length, 1, 'subagent line emitted more than once for one subagent');
  assert.ok(ctxOf(run(p, 'subagent', { session_id: 'DW', agent_id: 'lane-8' }).out), 'the next subagent got nothing');
  const comps = await Promise.all([0, 1, 2].map(() => runAsync(p, 'compact', { session_id: 'DW', source: 'compact' })));
  assert.equal(comps.filter((o) => ctxOf(o)).length, 1, 'compact digest emitted more than once for one compaction');
});

test('compact: emits the tier-1 digest only and clears the pending mark', () => {
  const p = mkProject();
  run(p, 'observe', { session_id: 'M', last_assistant_message: EN });
  const r = run(p, 'compact', { session_id: 'M', source: 'compact' });
  assert.equal(JSON.parse(r.out).hookSpecificOutput.hookEventName, 'SessionStart');
  assert.ok(ctxOf(r.out).includes('[re-anchor]'));
  assert.ok(!ctxOf(r.out).includes('OUTBOX_PATH rule'), 'the standing card belongs to the reload hook, not --compact');
  assert.equal(run(p, 'prompt', { session_id: 'M' }).out, '');
});

test('gc: removes only its own files older than 7 days', () => {
  const p = mkProject();
  run(p, 'observe', { session_id: 'fresh', last_assistant_message: EN });
  const ago = (f, days) => { const t = (Date.now() - days * 24 * 3600e3) / 1000; fs.utimesSync(f, t, t); };
  const mk = (name, days) => { const f = path.join(p.state, name); fs.writeFileSync(f, '{}'); ago(f, days); return f; };
  const old = ['old.ra-state.json', 'old.ra-inject.json', 'old.ra-claim-1a2b', 'old.ra-state.json.123.deadbeef.tmp'].map((n) => mk(n, 8));
  const sixDays = mk('six.ra-state.json', 6);
  const unrelated = ['notes.md', 'other.json', 'reanchor.json', 'x.claim-1'].map((n) => mk(n, 30));
  run(p, 'gc', { session_id: 'x', source: 'startup' });
  for (const f of old) assert.ok(!fs.existsSync(f), `old guard file kept: ${path.basename(f)}`);
  assert.ok(fs.existsSync(sixDays), 'gc removed a 6-day-old file (the limit is 7 days)');
  for (const f of unrelated) assert.ok(fs.existsSync(f), `gc removed a file it did not create: ${path.basename(f)}`);
  assert.ok(fs.existsSync(stateFile(p.state, 'fresh')), 'gc removed a fresh state file');
});

test('gc: a state folder shared with other files (REANCHOR_STATE_DIR=.agent) loses nothing else', () => {
  const p = mkProject();
  const ag = path.join(p.dir, '.agent');
  const t = (Date.now() - 30 * 24 * 3600e3) / 1000;
  for (const n of fs.readdirSync(ag)) { const f = path.join(ag, n); if (fs.statSync(f).isFile()) fs.utimesSync(f, t, t); }
  const before = fs.readdirSync(ag).sort();
  run(p, 'gc', {}, { env: { REANCHOR_STATE_DIR: ag } });
  assert.deepEqual(fs.readdirSync(ag).sort(), before);
});

// ---- module surface (reused by reload-handoff) ---------------------------------------------------------------
test('requireable: no stdin read, no exit and no output at load; reuse surface exported', () => {
  const r = spawnSync(process.execPath, ['-e', `const m=require(${JSON.stringify(G)});const want=['buildDigest','loadContext','readCard','labelsFor','stripExamples','locateCard','resolveConfig','configPath','handoffPath'];const miss=want.filter((k)=>typeof m[k]!=='function');process.stdout.write(miss.length?'MISSING '+miss:'OK')`], { encoding: 'utf8', timeout: 5000, stdio: ['pipe', 'pipe', 'pipe'] });
  assert.equal(r.stdout, 'OK');
  assert.equal(r.stderr, '');
});

test('locateCard: whole-line markers outside fences; heading value with or without #', () => {
  const { locateCard } = require(G);
  const doc = [
    '# handoff',
    '> The card lives between `<!-- standing-card:start -->` and the end marker.',
    '```',
    '<!-- standing-card:start -->',
    'example only',
    '<!-- standing-card:end -->',
    '```',
    '## in progress',
    '- item that is not part of the card',
    '## Standing card',
    '<!-- standing-card:start -->',
    '1. real rule',
    '<!-- standing-card:end -->',
    '## after',
  ].join('\n');
  const c = locateCard(doc);
  assert.equal(c && c.source, 'markers');
  assert.ok(c.text.includes('real rule') && !c.text.includes('example only') && !c.text.includes('not part of the card'), c && c.text);
  const noMarkers = '# h\n## Intro\nx\n## Standing card\n- rule A\n### detail\n- rule B\n## Next\n- other';
  for (const v of ['## Standing card', 'Standing card']) {
    const h = locateCard(noMarkers, v);
    assert.equal(h && h.source, 'heading', v);
    assert.ok(h.text.includes('rule B') && !h.text.includes('other'), `${v}: ${h && h.text}`);
  }
  assert.equal(locateCard(noMarkers, 'missing'), null);
});

test('resolveConfig: REANCHOR_CONFIG first, then <project>/.agent/reanchor.json, with the handoff key', () => {
  const { resolveConfig } = require(G);
  const p = mkProject({ ...baseConfig(), handoff: 'docs/handoff.md' });
  const a = resolveConfig(p.dir, {});
  assert.equal(a.path, path.join(p.dir, '.agent', 'reanchor.json'));
  assert.equal(a.handoff, path.join(p.dir, 'docs', 'handoff.md'));
  const alt = path.join(p.root, 'alt.json'); fs.writeFileSync(alt, JSON.stringify({ enabled: false }));
  const b = resolveConfig(p.dir, { REANCHOR_CONFIG: alt });
  assert.equal(b.path, alt); assert.equal(b.enabled, false);
  assert.equal(b.handoff, path.join(p.dir, '.agent', 'compact-handoff.md'));
});

// ---- mutation kill --------------------------------------------------------------------------------------------
const MUTANTS = [
  { pattern: '^inert', edits: [['const cfg = isObj(j) ? j : null;', "const cfg = isObj(j) ? j : { language: 'korean' };"], ['if (envProj && !fs.existsSync(configPath(envProj))) return;', '']] },
  { pattern: '^inert fast path', edits: [['if (envProj && !fs.existsSync(configPath(envProj))) return;', '']] },
  { pattern: '^PostToolBatch: narration followed', edits: [['unmeasuredAssistantTexts(input.transcript_path, st, 5)', 'unmeasuredAssistantTexts(input.transcript_path, st, 1)']] },
  { pattern: '^agent_id', edits: [['if (input.agent_id) return;', '']] },
  { pattern: '^session isolation', edits: [["function safeId(s) { return String(s || 'nosession')", "function safeId(s) { return String('shared')"]] },
  { pattern: '^exclusive claim', edits: [['if (!claim(ctx.proj, sid, p.id)) { st.pending = null; return false; }', '']] },
  { pattern: '^episode id', edits: [["const episodeId = (sid, key, n) => crypto.createHash('sha1').update(`${sid}\\n${key}\\n${n}`)", "const episodeId = (sid, key, n) => crypto.createHash('sha1').update(`${sid}\\n${key}\\n${n}\\n${Math.random()}`)"]] },
  { pattern: '^cooldown: default', edits: [['if (now - lastInjectAt(ctx.proj, sid, st) < ctx.COOLDOWN_MS) return false;', '']] },
  { pattern: '^cooldown: survives', edits: [['return Math.max(num(st && st.lastInjectAt, 0), num(readInjectRecord(proj, sid).at, 0));', 'return num(st && st.lastInjectAt, 0);']] },
  { pattern: '^cooldownMin 0', edits: [['num(cfg.cooldownMin, num(cfg.cooldownMinutes, 10))', '(Number(cfg.cooldownMin) || 10)']] },
  { pattern: '^stop_hook_active', edits: [["if (MODE === 'observe') {", "if (MODE === 'observe') { if (input.stop_hook_active) return;"]] },
  { pattern: '^threshold default', edits: [['threshold: num(cfg.threshold, 0.15)', 'threshold: num(cfg.threshold, 0.5)']] },
  { pattern: '^ident', edits: [["} else if (v === 'ok') st.pending = null;", "} else if (v === 'ok') st.pending = null; else if (v === 'ident' && !st.pending) st.pending = { id: episodeId(ctx.sid, key, 0), key, where, share: 0, units: 0 };"]] },
  { pattern: '^Stop merge', edits: [['if (lamTail && tailHash(x.t) === lamTail) continue;', ''], ['.filter((x) => !finals.has(tailHash(x.t)))', '']] },
  { pattern: '^transcript tail: narration', edits: [['const TAIL_MAX_BYTES = 64 * 1024 * 1024;', 'const TAIL_MAX_BYTES = 4 * 1024 * 1024;']] },
  { pattern: '^transcript tail: a large assistant', edits: [['if (n > BIG_ASSISTANT_MAX) continue;', 'continue;']] },
  { pattern: '^language: the harness', edits: [["if (!langDecl && typeof cfg.language === 'string'", "if (typeof cfg.language === 'string'"]] },
  { pattern: '^digest deny: denyPatterns', edits: [["if (re) t = t.replace(re, () => '…');", 'if (re) t = t;']] },
  { pattern: '^digest deny: an unreadable', edits: [["if (bad.length) return [`${cfgErr(L, bad.join(', '))} — ${L.denyWithheld}`];", '']] },
  { pattern: '^digest resolver: consulted', edits: [['if (m && skip && skip.has(m.label)) return;', '']] },
  { pattern: '^digest resolver: a resolver that hangs', edits: [['timeout: RESOLVER_TIMEOUT_MS, ', '']] },
  { pattern: '^digest tier 1', edits: [['DIGEST_CAP: Math.min(num(cfg.maxDigestChars, 1800), DIGEST_HARD_CAP),', 'DIGEST_CAP: num(cfg.maxDigestChars, 1800),']] },
  { pattern: '^injectCard:false', edits: [['withCard: ctx.cfg.injectCard !== false', 'withCard: true']] },
  { pattern: '^English-configured', edits: [['Object.assign({}, LABELS.en, LABELS[prof] || {})', 'Object.assign({}, LABELS.en, LABELS.ko)']] },
  { pattern: '^echo-mode board lookup', edits: [["const BOARD_DIRS = ['.constellation', 'collab-self'];", "const BOARD_DIRS = ['collab-self', '.constellation'];"]] },
  { pattern: '^config shape: a malformed', edits: [['try { out.push(markerLine(ctx, m)); } catch { out.push(', 'out.push(markerLine(ctx, m)); if (0) { out.push(']] },
  { pattern: '^config shape: a damaged', edits: [["st.seen = Array.isArray(st.seen) ? st.seen.filter((x) => typeof x === 'string') : [];", '']] },
  { pattern: '^never throws', edits: [['try { main(); } catch {}', 'main();']] },
  { pattern: '^subagent: language', edits: [["if (MODE === 'subagent') {", "if (MODE === 'subagent' && !input.agent_id) {"]] },
  { pattern: '^subagentLine:false', edits: [['if (!ctx.langDecl || ctx.cfg.subagentLine === false) return;', 'if (!ctx.langDecl) return;']] },
  { pattern: '^double wiring', edits: [['if (sid && !claimCompact(proj, sid)) return;', ''], ['if (sid && aid && !claim(proj, sid, `sub-${aid}`)) return;', '']] },
  { pattern: '^gc: removes', edits: [['const GC_AGE_MS = 7 * 24 * 3600e3;', 'const GC_AGE_MS = 1 * 24 * 3600e3;']] },
  { pattern: '^gc: removes', edits: [['now - s.mtimeMs > GC_AGE_MS', 'now - s.mtimeMs > -1']] },
  { pattern: '^gc: a state folder shared', edits: [['if (!STATE_NAME_RE.test(n)) continue;', '']] },
  { pattern: '^locateCard', edits: [['const CARD_START_RE = /^\\s*<!--\\s*standing-card:start\\s*-->\\s*$/;', 'const CARD_START_RE = /<!--\\s*standing-card:start\\s*-->/;']] },
  { pattern: '^locateCard', edits: [['if (fence !== null) continue;', '']] },
  { pattern: '^locateCard', edits: [[".replace(/^\\s*#+\\s*/, '').trim() : '';", ".trim() : '';"]] },
  { pattern: '^resolveConfig', edits: [['return (env && env.REANCHOR_CONFIG) || path.join', 'return path.join']] },
];
test('mutation kill: removing each guarantee makes its tests fail with assertion failures', { skip: IN_MUTANT && 'running inside a mutant', timeout: 900000 }, () => {
  const src = fs.readFileSync(path.join(__dirname, 'reanchor-guard.cjs'), 'utf8');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-mut-')); tmpRoots.push(dir);
  fs.copyFileSync(path.join(__dirname, 'lang-share.cjs'), path.join(dir, 'lang-share.cjs'));
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^NODE_TEST/.test(k)) env[k] = v;
  const report = [];
  for (const [i, mu] of MUTANTS.entries()) {
    let m = src;
    for (const [from, to] of mu.edits) { assert.ok(m.includes(from), `mutation anchor missing (source changed?): ${from}`); m = m.replace(from, () => to); }
    const f = path.join(dir, `guard-mutant-${i}.cjs`);
    fs.writeFileSync(f, m);
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', `--test-name-pattern=${mu.pattern}`, __filename], { env: { ...env, GUARD_MODULE: f }, encoding: 'utf8', timeout: 300000 });
    const out = (r.stdout || '') + (r.stderr || '');
    const notOk = (out.match(/^\s*not ok \d+/gm) || []).length;
    const ran = (out.match(/^# pass (\d+)/m) || [])[1];
    report.push(`${mu.pattern} exit=${r.status} notOk=${notOk}`);
    assert.notEqual(r.status, 0, `mutant survived: ${mu.pattern} #${i}\n${out.slice(-600)}`);
    assert.ok(notOk >= 1 && /ERR_ASSERTION|AssertionError/.test(out), `mutant ${mu.pattern} #${i} failed without an assertion failure (crash?) ran=${ran}\n${out.slice(-800)}`);
  }
  console.log('# ' + report.join(' | '));
});
