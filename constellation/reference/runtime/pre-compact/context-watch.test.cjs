#!/usr/bin/env node
// context-watch.test.cjs — behaviour tests for the handoff-guard Stop hook (run: node --test context-watch.test.cjs).
//
// Every case spawns the real hook the way the harness does: a JSON object on stdin
// ({ session_id, transcript_path, stop_hook_active }), CLAUDE_PROJECT_DIR pointing at a throw-away
// project, and a one-line transcript whose last assistant usage puts the session above the 75%
// threshold of the default 200k window. A turn is modelled as: first Stop (block, sets the armed
// flag) → Stop with stop_hook_active (passes, records the turn baseline) → the model's edits →
// the next Stop, which is the one judged.
//
// CONTEXT_WATCH_HOOK_UNDER_TEST runs the suite against another copy of the hook (an older
// revision, a mutated copy) — a new test must fail there before it can pass here. The mutation
// cases at the end build mutated copies of the hook under test and assert that each guarantee's
// scenario flips, so a test here cannot pass against code that lacks the guarantee.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HOOK = process.env.CONTEXT_WATCH_HOOK_UNDER_TEST || path.join(__dirname, 'context-watch.cjs');
const UNDER_TEST_OVERRIDDEN = !!process.env.CONTEXT_WATCH_HOOK_UNDER_TEST;
const CARD = '.agent/compact-handoff.md';
const BUDGET = 9500;

const made = [];
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });

const HOUR_AGO = () => Date.now() / 1000 - 3600;

// A throw-away project: cards (relative path → content, mtime an hour ago), optional config.
function project({ cards = { [CARD]: '# card\n' }, config, logs = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-test-'));
  made.push(dir);
  fs.mkdirSync(path.join(dir, '.agent'), { recursive: true });
  const old = HOUR_AGO();
  const put = (rel, content) => {
    const p = path.join(dir, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
    fs.utimesSync(p, old, old);
  };
  for (const [rel, content] of Object.entries(cards)) put(rel, content);
  for (const [rel, content] of Object.entries(logs)) put(rel, content);
  const cfgFile = path.join(dir, '.agent', 'context-watch.json');
  if (config !== undefined) fs.writeFileSync(cfgFile, typeof config === 'string' ? config : JSON.stringify(config));
  const transcript = path.join(dir, 'transcript.jsonl');
  fs.writeFileSync(transcript, JSON.stringify({ type: 'assistant', isSidechain: false, message: { usage: { input_tokens: 180000, output_tokens: 0 } } }) + '\n');
  return { dir, cfgFile, transcript };
}

function stop(proj, { hook = HOOK, sid = 'sess-a', active = false, env = {} } = {}) {
  const r = spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ session_id: sid, transcript_path: proj.transcript, stop_hook_active: active }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: proj.dir, CONTEXT_WATCH_FILE: proj.cfgFile, CONTEXT_WATCH_HANDOFF_PATHS: '', CONTEXT_WATCH_HANDOFF_BUDGET: '', RELOAD_BUDGET: '', REANCHOR_CONFIG: '', ...env },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, 'hook exits 0: ' + r.stderr);
  return r.stdout ? JSON.parse(r.stdout) : null;
}

// «Now», strictly after the previous Stop's baseline (never a future time — that would stay newer
// than the next turn's baseline too).
function settle() { const until = Date.now() + 25; while (Date.now() < until) { /* spin */ } }
function edit(proj, rel, content) {
  settle();
  const p = path.join(proj.dir, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  if (content === undefined) { const t = Date.now() / 1000; fs.utimesSync(p, t, t); } else fs.writeFileSync(p, content);
}
function append(proj, rel, text) { settle(); fs.appendFileSync(path.join(proj.dir, rel), text); }

// Arm the guard and record a turn baseline: first-crossing block, then the same stop chain passes.
function armed(proj, opts = {}) {
  const first = stop(proj, opts);
  assert.equal(first && first.decision, 'block', 'first crossing blocks');
  stop(proj, { ...opts, active: true });
  return first;
}

const isBlock = (o) => !!(o && o.decision === 'block');
const isPass = (o) => !!(o && !isBlock(o) && /갱신 확인/.test(o.systemMessage || ''));
const shrinkAsked = (o) => isBlock(o) && /예산/.test(o.reason || '') && /줄이세요/.test(o.reason || '');

const big = (n) => '# card\n' + 'x'.repeat(n - 7);   // exactly n characters

// Log names by the local clock: this month, last month, and one that is neither.
function monthLog(back) {
  const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - back);
  return 'log-' + d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '.md';
}
const LOG = '.agent/handoff-archive/' + monthLog(0);

// ---- scenarios (each returns the judged Stop output; the mutation cases reuse them) ----

function scenarioOverBudgetBump(hook = HOOK) {
  const proj = project({ cards: { [CARD]: big(BUDGET + 500) } });
  armed(proj, { hook });
  edit(proj, CARD);                       // mtime bump, card still over the budget
  return stop(proj, { hook });
}
function scenarioOverBudgetGrow(hook = HOOK) {
  const proj = project({ cards: { [CARD]: big(BUDGET - 100) } });
  armed(proj, { hook });
  append(proj, CARD, 'y'.repeat(400));    // the edit itself pushes the card over the budget
  return stop(proj, { hook });
}
function scenarioLogAppend(hook = HOOK) {
  const proj = project({ logs: { [LOG]: '# log\n' } });
  armed(proj, { hook });
  append(proj, LOG, '- turn note\n');
  return stop(proj, { hook });
}
function scenarioOverEditPlusLog(hook = HOOK) {
  // the card is edited and grows further past the budget; the same turn also appends to the log
  const proj = project({ cards: { [CARD]: big(BUDGET + 500) }, logs: { [LOG]: '# log\n' } });
  armed(proj, { hook });
  append(proj, CARD, 'y'.repeat(5000));
  append(proj, LOG, '- turn note\n');
  return stop(proj, { hook });
}
function scenarioOverEditPlusOtherCard(hook = HOOK) {
  // the over-budget card is edited; another listed card gets an in-budget edit in the same turn
  const proj = project({
    cards: { [CARD]: big(BUDGET + 500), '.agent/seat-b-handoff.md': '# seat\n' },
    config: { handoffPaths: [CARD, '.agent/seat-b-handoff.md'] },
  });
  armed(proj, { hook });
  append(proj, CARD, 'y'.repeat(100));
  edit(proj, '.agent/seat-b-handoff.md', '# seat\n- delta\n');
  return stop(proj, { hook });
}
function scenarioLogUntouched(hook = HOOK) {
  // a log for this month exists but nothing was written this turn
  const proj = project({ logs: { [LOG]: '# log\n' } });
  armed(proj, { hook });
  return stop(proj, { hook });
}
function scenarioEnvReplacesConfig(hook = HOOK) {
  // config lists A, env lists B: env replaces the list, so an edit of A alone is not an update
  const env = { CONTEXT_WATCH_HANDOFF_PATHS: '.agent/seat-b-handoff.md' };
  const proj = project({
    cards: { [CARD]: '# shared\n', '.agent/seat-b-handoff.md': '# seat\n' },
    config: { handoffPaths: [CARD] },
  });
  armed(proj, { hook, env });
  edit(proj, CARD, '# shared\n- delta\n');
  return stop(proj, { hook, env });
}
function scenarioSecondPathConfig(hook = HOOK) {
  const proj = project({
    cards: { [CARD]: '# shared card\n', '.agent/seat-b-handoff.md': '# seat card\n' },
    config: { handoffPaths: [CARD, '.agent/seat-b-handoff.md'] },
  });
  armed(proj, { hook });
  edit(proj, '.agent/seat-b-handoff.md', '# seat card\n- delta\n');
  return stop(proj, { hook });
}
function scenarioWideCharsWithinBudget(hook = HOOK) {
  // 6,000 Hangul syllables: 6,007 characters but ~18,000 UTF-8 bytes — within a 9,500-character budget.
  const proj = project({ cards: { [CARD]: '# card\n' + '가'.repeat(6000) } });
  armed(proj, { hook });
  edit(proj, CARD);
  return stop(proj, { hook });
}

// ---- within budget: exactly the earlier behaviour ----

test('within budget: first crossing blocks with the first-arm wording (text unchanged)', () => {
  const proj = project();
  const first = stop(proj);
  assert.equal(first.decision, 'block');
  assert.equal(first.reason, '[handoff-guard] 컨텍스트 사용률 90% — 임계 75% 도달, compact 전 모드 진입. /before-compact 절차(관행화 → 휘발 디테일 스캔 → 상시 카드 갱신 → durable 승격)를 지금 수행해 .agent/compact-handoff.md 를 갱신한 뒤 턴을 마치세요. 이후 compact 까지 매 턴 진행분을 카드에 반영해야 통과해요.');
});

test('within budget: a card edit passes with the same message as before', () => {
  const proj = project();
  armed(proj);
  edit(proj, CARD, '# card\n- delta\n');
  const o = stop(proj);
  assert.deepEqual(o, { systemMessage: '[handoff-guard] 컨텍스트 90% — handoff 카드 이번 턴 갱신 확인 (compact 전 모드 계속)' });
});

test('within budget: no update blocks with the per-turn delta wording (text unchanged)', () => {
  const proj = project();
  armed(proj);
  const o = stop(proj);
  assert.deepEqual(o, { decision: 'block', reason: '[handoff-guard] 컨텍스트 90% (compact 전 모드). 이번 턴 진행분이 handoff 카드에 아직 반영되지 않았어요 — .agent/compact-handoff.md 상시 카드에 이번 턴 델타(진행 상태·새 결정·활성 리소스)를 반영한 뒤 턴을 마치세요.' });
});

test('within budget: the stop chain after a block passes (loop guard unchanged)', () => {
  const proj = project();
  stop(proj);
  const o = stop(proj, { active: true });
  assert.ok(!isBlock(o));
  assert.match(o.systemMessage, /compact 전 모드 유지/);
});

test('single-path config (handoffPath string) still selects the card', () => {
  const proj = project({ cards: { '.agent/other-card.md': '# card\n' }, config: { handoffPath: '.agent/other-card.md' } });
  const first = armed(proj);
  assert.match(first.reason, /\.agent\/other-card\.md 를 갱신한 뒤/);
  edit(proj, '.agent/other-card.md', '# card\n- delta\n');
  assert.ok(isPass(stop(proj)));
});

test('a card measured in characters, not bytes: wide characters within budget still count', () => {
  assert.ok(isPass(scenarioWideCharsWithinBudget()));
});

test('below the threshold the hook stays silent', () => {
  const proj = project();
  fs.writeFileSync(proj.transcript, JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 20000 } } }) + '\n');
  assert.equal(stop(proj), null);
});

// ---- over budget: an edit is not an update ----

test('over budget: an mtime bump does not count — blocks asking to shrink', () => {
  const o = scenarioOverBudgetBump();
  assert.ok(shrinkAsked(o), JSON.stringify(o));
  assert.match(o.reason, /갱신으로 치지 않아요/);
  assert.match(o.reason, /handoff-archive\/log-YYYY-MM\.md/);
});

test('over budget: an edit that grows the card past the budget does not count', () => {
  assert.ok(shrinkAsked(scenarioOverBudgetGrow()));
});

test('over budget: shrinking the card back within the budget counts as the update', () => {
  const proj = project({ cards: { [CARD]: big(BUDGET + 500) } });
  armed(proj);
  edit(proj, CARD, big(4000));
  assert.ok(isPass(stop(proj)));
});

test('over budget at first crossing: the first-arm block also asks to shrink', () => {
  const proj = project({ cards: { [CARD]: big(BUDGET + 1) } });
  const first = stop(proj);
  assert.match(first.reason, /compact 전 모드 진입/);
  assert.match(first.reason, /9500자 이하로 줄이세요/);
});

test('over budget with no edit: the block asks to shrink instead of adding a delta', () => {
  const proj = project({ cards: { [CARD]: big(BUDGET + 1) } });
  armed(proj);
  const o = stop(proj);
  assert.ok(shrinkAsked(o));
  assert.doesNotMatch(o.reason, /이번 턴 델타/);
});

test('exactly at the budget is within it', () => {
  const proj = project({ cards: { [CARD]: big(BUDGET) } });
  armed(proj);
  edit(proj, CARD);
  assert.ok(isPass(stop(proj)));
});

test('over budget: an edited over-budget card blocks even when the log was appended in the same turn', () => {
  const o = scenarioOverEditPlusLog();
  assert.ok(shrinkAsked(o), JSON.stringify(o));
  assert.match(o.reason, /갱신으로 치지 않아요/);
});

test('over budget: an edited over-budget card blocks even when another listed card got an in-budget edit', () => {
  const o = scenarioOverEditPlusOtherCard();
  assert.ok(shrinkAsked(o), JSON.stringify(o));
  assert.match(o.reason, /갱신으로 치지 않아요/);
});

test('budget is overridable: env CONTEXT_WATCH_HANDOFF_BUDGET and config handoffBudget; 0 turns the gate off', () => {
  // a larger guard budget only helps when the reload budget allows the same size (else the reload would cut it)
  for (const [env, config] of [[{ CONTEXT_WATCH_HANDOFF_BUDGET: '9900', RELOAD_BUDGET: '9900' }, undefined], [{ RELOAD_BUDGET: '9900' }, { handoffBudget: 9900 }], [{ RELOAD_BUDGET: '9900' }, undefined], [{ CONTEXT_WATCH_HANDOFF_BUDGET: '0' }, undefined]]) {
    const proj = project({ cards: { [CARD]: big(BUDGET + 300) }, config });   // over the default, within 9,900
    armed(proj, { env });
    edit(proj, CARD);
    assert.ok(isPass(stop(proj, { env })), JSON.stringify({ env, config }));
  }
  // a guard budget above the reload budget does not pass a card the reload would cut to a digest
  for (const [env, config] of [[{ CONTEXT_WATCH_HANDOFF_BUDGET: '9900' }, undefined], [{}, { handoffBudget: 9900 }]]) {
    const proj = project({ cards: { [CARD]: big(BUDGET + 300) }, config });
    armed(proj, { env });
    edit(proj, CARD);
    assert.ok(shrinkAsked(stop(proj, { env })), JSON.stringify({ env, config }));
  }
  // and a smaller budget blocks a card the default would accept
  const proj = project({ cards: { [CARD]: big(3000) } });
  armed(proj, { env: { CONTEXT_WATCH_HANDOFF_BUDGET: '2000' } });
  edit(proj, CARD);
  assert.ok(shrinkAsked(stop(proj, { env: { CONTEXT_WATCH_HANDOFF_BUDGET: '2000' } })));
});

// The budget the hook applied, read from the first-crossing block of a card larger than any budget.
function appliedBudget({ env = {}, config } = {}) {
  const proj = project({ cards: { [CARD]: big(12000) }, config });
  const o = stop(proj, { env });
  const m = /예산 (\d+)자를 넘어요/.exec((o && o.reason) || '');
  return m ? Number(m[1]) : (isBlock(o) ? 'gate off' : 'no block');
}

test('budget is read like reload-handoff RELOAD_BUDGET: integer ≥ 0, else the default, capped at 10,000', () => {
  const cases = [
    [{ env: { CONTEXT_WATCH_HANDOFF_BUDGET: '2000' } }, 2000],
    [{ env: { CONTEXT_WATCH_HANDOFF_BUDGET: '20000' } }, 9500],       // bounded by the reload budget (default 9500): a bigger one would pass a card the reload cuts
    [{ config: { handoffBudget: 20000 } }, 9500],
    [{ env: { CONTEXT_WATCH_HANDOFF_BUDGET: '0.5' } }, 9500],         // not an integer → default (not 0, which would turn the gate off)
    [{ env: { CONTEXT_WATCH_HANDOFF_BUDGET: '-1' } }, 9500],
    [{ env: { CONTEXT_WATCH_HANDOFF_BUDGET: 'abc' } }, 9500],
    [{ config: { handoffBudget: true } }, 9500],                      // a boolean is not a budget (true → 1 blocked every card)
    [{ config: { handoffBudget: '3000' } }, 3000],
    [{ env: { RELOAD_BUDGET: '3000' } }, 3000],                       // unset guard knob → the reload knob
    [{ env: { CONTEXT_WATCH_HANDOFF_BUDGET: '2000', RELOAD_BUDGET: '3000' } }, 2000],
    [{ env: { RELOAD_BUDGET: '3000' }, config: { handoffBudget: 2000 } }, 3000],   // env before config
    [{ env: { CONTEXT_WATCH_HANDOFF_BUDGET: '0.5' }, config: { handoffBudget: 2000 } }, 9500],   // the first set source decides
  ];
  for (const [opts, want] of cases) assert.equal(appliedBudget(opts), want, JSON.stringify(opts));
  // both knobs at the cap → bounded by the cap minus the reload header line for this card's path
  {
    const proj = project({ cards: { [CARD]: big(12000) } });
    const env = { CONTEXT_WATCH_HANDOFF_BUDGET: '20000', RELOAD_BUDGET: '20000' };
    const m = /예산 (\d+)자를 넘어요/.exec((stop(proj, { env }) || {}).reason || '');
    const header = ('[post-compact reload] ' + path.join(proj.dir, CARD) + '\n\n').length;
    assert.equal(m && Number(m[1]), 10000 - header);
  }
  // and the guard's rule agrees with reload-handoff.cjs on every env value above
  let reload = null;
  try { reload = require(path.join(__dirname, 'reload-handoff.cjs')); } catch {}
  if (reload && typeof reload.resolveBudget === 'function') {
    for (const v of ['2000', '20000', '0.5', '-1', 'abc', '3000', '0', '']) {
      const got = appliedBudget({ env: { RELOAD_BUDGET: v } });
      if (v === '0') { assert.equal(got, 'gate off'); continue; }
      // same parse as the reload; the cap case is further bounded by the header line (path-dependent)
      assert.ok(got === reload.resolveBudget(v) || (reload.resolveBudget(v) === 10000 && got > 9800 && got < 10000), 'RELOAD_BUDGET=' + JSON.stringify(v) + ' got ' + got);
    }
  }
});

// ---- the handoff log counts ----

test('a log append next to the card counts as the update', () => {
  assert.ok(isPass(scenarioLogAppend()));
});

test('a log append counts even while the card is over budget, and the pass names the big card', () => {
  const proj = project({ cards: { [CARD]: big(BUDGET + 500) }, logs: { [LOG]: '' } });
  armed(proj);
  append(proj, LOG, '- moved history\n');
  const o = stop(proj);
  assert.ok(isPass(o));
  assert.match(o.systemMessage, /handoff 로그/);
  assert.match(o.systemMessage, /예산 9500자 초과/);
});

test('only log-YYYY-MM.md files in handoff-archive count (README or other files do not)', () => {
  const proj = project({ logs: { '.agent/handoff-archive/README.md': '# archive\n', '.agent/handoff-archive/2026-07_snapshot.md': '' } });
  armed(proj);
  append(proj, '.agent/handoff-archive/README.md', 'x\n');
  append(proj, '.agent/handoff-archive/2026-07_snapshot.md', 'x\n');
  assert.ok(isBlock(stop(proj)));
});

test('a log that exists but was not written this turn does not count', () => {
  assert.ok(isBlock(scenarioLogUntouched()));
});

test('only this month and last month count: a log under another month name does not', () => {
  const proj = project();
  armed(proj);
  edit(proj, '.agent/handoff-archive/log-1999-01.md', '');   // a new empty file under an arbitrary month
  edit(proj, '.agent/handoff-archive/' + monthLog(3), '- note\n');   // 3 back: not last month by UTC either
  assert.ok(isBlock(stop(proj)));
});

// ---- handoffPaths is a list ----

test('a second path in config handoffPaths counts', () => {
  assert.ok(isPass(scenarioSecondPathConfig()));
});

test('env CONTEXT_WATCH_HANDOFF_PATHS (platform delimiter) replaces the configured list', () => {
  const env = { CONTEXT_WATCH_HANDOFF_PATHS: [CARD, '.agent/seat-c-handoff.md'].join(path.delimiter) };
  const proj = project({ cards: { [CARD]: '# shared\n', '.agent/seat-c-handoff.md': '# seat\n' } });
  armed(proj, { env });
  edit(proj, '.agent/seat-c-handoff.md', '# seat\n- delta\n');
  assert.ok(isPass(stop(proj, { env })));
});

test('env CONTEXT_WATCH_HANDOFF_PATHS replaces (does not extend) config handoffPaths: an edit of a config-only card blocks', () => {
  assert.ok(isBlock(scenarioEnvReplacesConfig()));
});

test('a log next to the second card counts too', () => {
  const proj = project({
    cards: { [CARD]: '# shared\n', 'seat/handoff.md': '# seat\n' },
    logs: { ['seat/handoff-archive/' + monthLog(1)]: '' },   // last month's log counts too
    config: { handoffPaths: [CARD, 'seat/handoff.md'] },
  });
  armed(proj);
  append(proj, 'seat/handoff-archive/' + monthLog(1), '- note\n');
  assert.ok(isPass(stop(proj)));
});

test('an over-budget card does not veto an in-budget update of another listed card', () => {
  const proj = project({
    cards: { [CARD]: big(BUDGET + 500), '.agent/seat-b-handoff.md': '# seat\n' },
    config: { handoffPaths: [CARD, '.agent/seat-b-handoff.md'] },
  });
  armed(proj);
  edit(proj, '.agent/seat-b-handoff.md', '# seat\n- delta\n');
  const o = stop(proj);
  assert.ok(isPass(o));
  assert.match(o.systemMessage, /compact-handoff\.md \d+자/);
});

test('an unlisted file does not count', () => {
  const proj = project({ cards: { [CARD]: '# shared\n', '.agent/unlisted.md': '# x\n' } });
  armed(proj);
  edit(proj, '.agent/unlisted.md', '# x\n- delta\n');
  assert.ok(isBlock(stop(proj)));
});

// ---- config edge cases ----

test('a config file that is not a JSON object is read as no config (null does not crash the hook)', () => {
  for (const config of ['null', '[]', '5', '"x"']) {
    const proj = project({ config });
    const first = stop(proj);   // stop() asserts exit 0
    assert.ok(isBlock(first) && /\.agent\/compact-handoff\.md 를 갱신한 뒤/.test(first.reason), config + ' → ' + JSON.stringify(first));
  }
});

test('handoffPaths given as a single string is a one-item list', () => {
  const proj = project({ cards: { '.agent/seat.md': '# seat\n' }, config: { handoffPaths: '.agent/seat.md' } });
  const first = armed(proj);
  assert.match(first.reason, /\.agent\/seat\.md 를 갱신한 뒤/);
  edit(proj, '.agent/seat.md', '# seat\n- delta\n');
  assert.ok(isPass(stop(proj)));
});

test('an empty handoffPaths falls through to handoffPath', () => {
  const proj = project({ cards: { '.agent/seat.md': '# seat\n' }, config: { handoffPaths: [], handoffPath: '.agent/seat.md' } });
  const first = armed(proj);
  assert.match(first.reason, /\.agent\/seat\.md 를 갱신한 뒤/);
  edit(proj, '.agent/seat.md', '# seat\n- delta\n');
  assert.ok(isPass(stop(proj)));
});

// ---- per-session state (unchanged semantics) ----

test('a low session between turns does not wipe the high session baseline', () => {
  const proj = project();
  armed(proj, { sid: 'sess-high' });
  const low = { ...proj, transcript: path.join(proj.dir, 'low.jsonl') };
  fs.writeFileSync(low.transcript, JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 20000 } } }) + '\n');
  assert.equal(stop(low, { sid: 'sess-low' }), null);
  edit(proj, CARD, '# card\n- delta\n');
  assert.ok(isPass(stop(proj, { sid: 'sess-high' })));
  const files = fs.readdirSync(path.join(proj.dir, '.agent', '.context-watch-state')).sort();
  assert.deepEqual(files, ['sess-high.json', 'sess-low.json']);
});

// ---- mutation cases: each guarantee's scenario flips on a copy that lacks it ----

const MUTANTS = [
  { name: 'over-budget edit counted as update', from: 'const updatedThisTurn = (cardUpdated || logUpdated) && !overEdited;', to: 'const updatedThisTurn = cardUpdated || logUpdated || overEdited;', scenario: scenarioOverBudgetBump, expectNow: shrinkAsked },
  { name: 'over-budget edit excused by a log append', from: 'const updatedThisTurn = (cardUpdated || logUpdated) && !overEdited;', to: 'const updatedThisTurn = cardUpdated || logUpdated;', scenario: scenarioOverEditPlusLog, expectNow: shrinkAsked },
  { name: 'over-budget edit excused by another card', from: 'const updatedThisTurn = (cardUpdated || logUpdated) && !overEdited;', to: 'const updatedThisTurn = cardUpdated || logUpdated;', scenario: scenarioOverEditPlusOtherCard, expectNow: shrinkAsked },
  { name: 'log append ignored', from: '{ logUpdated = true; break; }', to: '{ break; }', scenario: scenarioLogAppend, expectNow: isPass },
  { name: 'log counted by existence, not by this turn', from: 'mtimeOf(path.join(d, n)) > base)', to: 'mtimeOf(path.join(d, n)) >= 0)', scenario: scenarioLogUntouched, expectNow: isBlock },
  // (built from the hook alone, so these exercise its fallback copy of the order; the shared order in
  //  reanchor-guard.cjs handoffPaths is pinned, with its own mutants, in handoff-paths.test.cjs)
  { name: 'config list read before env', from: "if (!list.length && typeof env === 'string' && env.trim()) list = cleanList(env.split(path.delimiter));\n  if (!list.length) list = cleanList(cfg.handoffPaths);", to: "if (!list.length) list = cleanList(cfg.handoffPaths);\n  if (!list.length && typeof env === 'string' && env.trim()) list = cleanList(env.split(path.delimiter));", scenario: scenarioEnvReplacesConfig, expectNow: isBlock },
  { name: 'env list merged with config list', from: 'list = cleanList(env.split(path.delimiter));', to: 'list = cleanList(env.split(path.delimiter).concat(cfg.handoffPaths || []));', scenario: scenarioEnvReplacesConfig, expectNow: isBlock },
  { name: 'only the first listed path watched', from: 'const handoffs = listHandoffs();', to: 'const handoffs = listHandoffs().slice(0, 1);', scenario: scenarioSecondPathConfig, expectNow: isPass },
  { name: 'card measured in bytes', from: "return fs.readFileSync(p, 'utf8').length;", to: 'return st.size;', scenario: scenarioWideCharsWithinBudget, expectNow: isPass },
];

for (const m of MUTANTS) {
  test('mutation «' + m.name + '» flips its scenario', { skip: UNDER_TEST_OVERRIDDEN && 'mutants are built from the default hook only' }, () => {
    const src = fs.readFileSync(HOOK, 'utf8');
    assert.equal(src.split(m.from).length, 2, 'mutation anchor occurs exactly once: ' + m.from);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-mutant-'));
    made.push(dir);
    const mutant = path.join(dir, 'context-watch.cjs');
    fs.writeFileSync(mutant, src.replace(m.from, () => m.to));
    assert.ok(m.expectNow(m.scenario(HOOK)), 'the hook under test satisfies the guarantee');
    assert.ok(!m.expectNow(m.scenario(mutant)), 'the mutant breaks the guarantee, so the test can fail');
  });
}

// ---- cross-hook invariant: a card this guard passes is one reload-handoff.cjs reloads whole ----

test('passes here ⇒ reloaded whole by reload-handoff.cjs (budget knobs and header-line boundary)', () => {
  let reload = null;
  try { reload = require(path.join(__dirname, 'reload-handoff.cjs')); } catch {}
  if (!reload || typeof reload.run !== 'function') return;   // reload hook absent: nothing to compare
  const sizes = [9400, 9500, 9501, 9600, 9800, 9950, 9990];
  const knobs = [{}, { RELOAD_BUDGET: '9600' }, { RELOAD_BUDGET: '10000', CONTEXT_WATCH_HANDOFF_BUDGET: '10000' }, { CONTEXT_WATCH_HANDOFF_BUDGET: '10000' }];
  const configs = [undefined, { handoffBudget: 10000 }, { handoffBudget: 9600 }];
  let checked = 0, passed = 0;
  for (const env of knobs) for (const config of configs) for (const n of sizes) {
    const proj = project({ cards: { [CARD]: big(n) }, config });
    armed(proj, { env });
    edit(proj, CARD);
    const o = stop(proj, { env });
    checked++;
    if (!isPass(o)) continue;
    passed++;
    const abs = path.join(proj.dir, CARD);
    const text = fs.readFileSync(abs, 'utf8');
    const r = reload.run({ env: { RELOAD_BUDGET: env.RELOAD_BUDGET || '', HANDOFF_PATH: abs }, argv: [], cwd: proj.dir });
    assert.equal(r.stdout, '[post-compact reload] ' + abs + '\n\n' + text, JSON.stringify({ env, config, n }) + ' passed the guard but the reload took the digest branch');
  }
  assert.ok(passed > 0 && passed < checked, `grid must hold both outcomes: ${passed}/${checked} passed`);
});

test('no throw on a null stdin payload or a null state file', () => {
  const proj = project();
  for (const input of ['null', '[]', '7']) {
    const r = spawnSync(process.execPath, [HOOK], { input, env: { ...process.env, CLAUDE_PROJECT_DIR: proj.dir, CONTEXT_WATCH_FILE: proj.cfgFile }, encoding: 'utf8' });
    assert.equal(r.status, 0, 'stdin ' + input + ': ' + r.stderr);
  }
  const stateDir = path.join(proj.dir, '.agent', '.context-watch-state');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'sess-a.json'), 'null');
  stop(proj);   // asserts exit 0
});

test('without a list of its own, the guard watches the card named by reanchor.json handoff', () => {
  const rel = 'notes/card.md';
  const proj = project({ cards: { [rel]: '# card\n' } });
  fs.writeFileSync(path.join(proj.dir, '.agent', 'reanchor.json'), JSON.stringify({ handoff: rel }));
  armed(proj);
  edit(proj, rel);
  assert.ok(isPass(stop(proj)));
  const o = stop(proj);   // next turn, no edit → the block names the reanchor card, not the default file
  assert.ok(isBlock(o) && o.reason.includes(rel), JSON.stringify(o));
});
