#!/usr/bin/env node
// lang-share.test.cjs — contract tests for lang-share.cjs (node --test lang-share.test.cjs).
// All fixtures are authored here. LANG_SHARE_MODULE=<path> runs the same cases against another
// copy (used by the mutation-kill test below, which proves the cases can fail).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const MOD = process.env.LANG_SHARE_MODULE || path.join(__dirname, 'lang-share.cjs');
const LS = require(MOD);
const IN_MUTANT = !!process.env.LANG_SHARE_MODULE;
const FENCE = '`'.repeat(3);
const TH = { threshold: 0.15, minUnits: 25 };

const EN_PROSE = 'I wired the hook and checked the transcript tail. The detector reads the last assistant message, measures how much of the prose is in the target script, and when the share drops below the threshold it queues a digest for the next prompt. I also confirmed that the check fails on a reverted copy, so it can actually catch a regression.';
const CASES = [
  ['ko-prose', 'ko', 'ok', '훅 배선은 끝났어요. 다음 단계로 transcript 꼬리에서 마지막 응답을 읽고, 문자 체계 비율을 재서 임계값 아래면 다음 사용자 턴에 다이제스트를 넣어요. 오탐이 나면 쿨다운으로 한 번만 울리게 했어요. 검사도 되돌린 사본에서 실패하는지 확인했어요.'],
  ['ko-with-identifiers', 'ko', 'ok', 'Stop 훅 이 `last_assistant_message` 를 읽고 PostToolBatch 훅 이 additionalContext 로 digest 를 넣어요. lane-model-guard 와 context-watch 는 그대로 두고 reanchor 만 추가해요. 설정 파일은 .agent/reanchor.json 이에요. 이 구성은 Codex 에서도 같은 계약으로 동작해요.'],
  ['ko-short', 'ko', 'short', '네, 진행할게요.'],
  ['ko-code-only', 'ko', 'short', FENCE + '\nconst x = require("fs");\nfor (const a of b) console.log(a);\n' + FENCE + '\n완료.'],
  ['ko-term-list', 'ko', 'not-drift', 'PreToolUse PostToolUse PostToolBatch UserPromptSubmit SessionStart Stop SubagentStop Notification PreCompact 목록 hookSpecificOutput additionalContext decision reason systemMessage Monitor Workflow Agent Skill Read Write Edit Grep Glob Bash PowerShell WebFetch WebSearch ToolSearch 전부 확인.'],
  // ≥ 25 units, low target share, no English function words: a term list, not English prose.
  ['ko-long-term-list', 'ko', 'ident', '점검 목록: hook digest cooldown threshold transcript tail verdict share units profile marker resolver toggle card budget archive claim session state cursor probe watcher bridge relay board outbox inbox echo mirror 전부 확인.'],
  ['ko-english-drift', 'ko', 'drift', EN_PROSE],
  ['ja-prose', 'ja', 'ok', 'フックの配線は終わりました。次にトランスクリプトの末尾から最後の応答を読み、文字体系の比率を測って、閾値を下回ったら次のユーザーターンにダイジェストを入れます。誤検出はクールダウンで一回だけにしました。'],
  ['ja-english-drift', 'ja', 'drift', EN_PROSE],
  ['zh-prose', 'zh', 'ok', '钩子已经接好了。接下来从会话记录的末尾读取最后一条回复，测量目标文字的比例，如果低于阈值，就在下一次用户输入时注入摘要。误报通过冷却时间限制为一次。'],
  ['zh-english-drift', 'zh', 'drift', EN_PROSE],
  ['en-prose', 'en', 'ok', 'I wired the hook and checked the transcript tail. The detector reads the last assistant message, measures how much of the prose is in the target script, and queues a digest when the share drops below the threshold.'],
  ['en-korean-drift', 'en', 'drift', '훅 배선은 끝났어요. 다음 단계로 마지막 응답을 읽고, 문자 체계 비율을 재서 임계값 아래면 다음 사용자 턴에 다이제스트를 넣어요. 오탐이 나면 쿨다운으로 한 번만 울리게 했어요. 검사도 되돌린 사본에서 실패하는지 확인했어요. 설정 파일은 워크스페이스 안에 두었어요. 문서도 같이 고쳤어요. 이제 다음 항목으로 넘어가요.'],
  // Mixed message just under / over the threshold: the threshold itself is under test.
  ['ko-mostly-english-drift', 'ko', 'drift', '확인했어요. ' + EN_PROSE],
];

for (const [name, prof, want, text] of CASES) {
  test(`verdict ${name} → ${want}`, () => {
    const m = LS.measure(text, prof);
    const got = LS.verdict(m, { prof, ...TH });
    if (want === 'not-drift') assert.notEqual(got, 'drift', `units=${m.units} share=${m.share}`);
    else assert.equal(got, want, `units=${m.units} share=${m.share}`);
  });
}

test('verdict defaults are the documented threshold 0.15 and minimum 25 units', () => {
  assert.equal(LS.verdict({ units: 25, share: 0.15, latinWords: 0, stopHits: 0 }, { prof: 'ko' }), 'ok');
  assert.equal(LS.verdict({ units: 24, share: 0, latinWords: 20, stopHits: 10 }, { prof: 'ko' }), 'short');
  assert.equal(LS.verdict({ units: 40, share: 0.14, latinWords: 30, stopHits: 10 }, { prof: 'ko' }), 'drift');
});

test('Hangul share counts syllables, jamo and compatibility jamo as the target script', () => {
  const m = LS.measure('가나다 \u1100\u1161 \u3131\u314F word', 'ko');
  assert.equal(m.target, 3);
  assert.equal(m.latinWords, 1);
});

test('stripNonProse removes code, paths, identifiers and versions but keeps prose', () => {
  const s = LS.stripNonProse('Read `foo()` in src/lib/a.cjs and C:/x/y.json at v2.6.199 using camelCase and snake_case and CONST_X then 계속해요');
  for (const gone of ['foo()', 'src/lib', 'a.cjs', 'C:/x', 'v2.6.199', 'camelCase', 'snake_case', 'CONST_X']) assert.ok(!s.includes(gone), gone);
  assert.ok(s.includes('계속해요'));
  assert.ok(s.includes('Read'));
});

for (const [s, want] of [['korean', 'ko'], ['Korean', 'ko'], ['ko-KR', 'ko'], ['한국어', 'ko'], ['Japanese', 'ja'], ['日本語', 'ja'],
  ['中文', 'zh'], ['zh-TW', 'zh'], ['english', 'en'], ['English (US)', 'en'], ['lang: korean', 'ko'],
  // scripts written without spaces: a particle or verb attaches to the name
  ['한국어로', 'ko'], ['한국어로 답변', 'ko'], ['日本語で', 'ja'], ['中文回答', 'zh'], ['用汉语', 'zh'],
  ['español', null], ['french', null], ['Slovenian', null], ['Portuguese', null], ['', null], [undefined, null]]) {
  test(`profileFor(${JSON.stringify(s)}) → ${want}`, () => assert.equal(LS.profileFor(s), want));
}

test('every profile declares a sentenceEnd rule', () => {
  for (const [k, p] of Object.entries(LS.PROFILES)) assert.ok(typeof p.sentenceEnd === 'string' && new RegExp(p.sentenceEnd).test('끝. 다음'), k);
});

// ---- mutation kill: the cases above must FAIL against each mutant (assertion failures, not a crash) ----
const SRC = path.join(__dirname, 'lang-share.cjs');
// A child `node --test` must not inherit the parent runner's context, or it reports to the parent
// instead of running its own tests.
function childEnv(extra) {
  const env = { ...process.env, ...extra };
  for (const k of Object.keys(env)) if (/^NODE_TEST/.test(k)) delete env[k];
  return env;
}
const MUTANTS = [
  { name: 'threshold check removed', from: "if (m.share >= thr) return 'ok';", to: "return 'ok';" },
  { name: 'threshold comparison flipped', from: 'if (m.share >= thr) return', to: 'if (m.share < thr) return' },
  { name: 'Hangul syllable range dropped', from: 'hangul: [[0xAC00, 0xD7A3], ', to: 'hangul: [' },
  { name: 'term-list guard removed', from: "return 'ident';", to: "return 'drift';" },
  { name: 'substring matching for Latin names too', from: '(isLatinName(n) ? t === n : t.includes(n))', to: 't.includes(n)' },
  { name: 'whole-token matching for every script', from: '(isLatinName(n) ? t === n : t.includes(n))', to: 't === n' },
  { name: 'stripNonProse no-op', from: "return String(t || '')\n", to: "return String(t || ''); String(t || '')\n" },
];
test('mutation kill: every lang-share mutant fails this suite with assertion failures', { skip: IN_MUTANT && 'running inside a mutant' }, () => {
  const src = fs.readFileSync(SRC, 'utf8');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-mut-'));
  try {
    const report = [];
    for (const mu of MUTANTS) {
      assert.ok(src.includes(mu.from), `mutation anchor missing (source changed?): ${mu.name}`);
      const f = path.join(dir, `mutant-${MUTANTS.indexOf(mu)}.cjs`);
      fs.writeFileSync(f, src.replace(mu.from, () => mu.to));
      assert.doesNotThrow(() => require(f), `mutant must load: ${mu.name}`);
      const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', __filename], { env: childEnv({ LANG_SHARE_MODULE: f }), encoding: 'utf8', timeout: 60000 });
      const out = (r.stdout || '') + (r.stderr || '');
      const notOk = (out.match(/^\s*not ok \d+/gm) || []).length;
      report.push(`${mu.name}: exit=${r.status} notOk=${notOk}`);
      assert.notEqual(r.status, 0, `mutant survived: ${mu.name}`);
      assert.ok(notOk >= 1 && /ERR_ASSERTION|AssertionError/.test(out), `mutant failed without an assertion failure (crash?): ${mu.name}\n${out.slice(-800)}`);
    }
    console.log('# ' + report.join(' | '));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
