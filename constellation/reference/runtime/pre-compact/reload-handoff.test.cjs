'use strict';
// reload-handoff.test.cjs — run: node --test reload-handoff.test.cjs
//
// Guarantees under test (each has a negative case that runs for real):
//   G1 file within the budget → output byte-identical to the previous reload-handoff.cjs (V0 below)
//   G2 file over the budget  → output ≤ 10,000 characters, the language / tone line and the in-progress
//                              headlines inside the first 2,000, then the standing card, then a pointer
//   G3 missing file on the plugin route → no output, exit 0 (settings route keeps the V0 notice)
//   G4 no card markers / one giant line / no structure → still bounded
// Negative cases: the same assertions against V0 (must fail on oversize input) and against mutated
// copies of the current script (each mutant must fail the assertion that guards what it broke).
// Fixtures are synthetic and generated here; nothing is read from a real project.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const NEW = path.join(__dirname, 'reload-handoff.cjs');
const HOOK_CAP = 10000;
const PREVIEW = 2000;

// V0: the reload-handoff.cjs this rewrite replaces, verbatim (sha256 pinned below so the copy cannot drift).
const V0_SRC = [
  '#!/usr/bin/env node',
  '// reload-handoff.cjs — SessionStart(matcher:"compact") hook reference impl (Constellation §13.16.6 / §13.21).',
  '// Prints the compact-handoff file to stdout; Claude Code injects SessionStart hook stdout into the',
  '// fresh context, so the standing-card procedure details + environment snapshot survive compaction.',
  '//',
  '// env: HANDOFF_PATH (default: <cwd>/.agent/compact-handoff.md)',
  '//',
  '// settings.json:',
  '//   "SessionStart": [{ "matcher": "compact", "hooks": [{ "type": "command",',
  '//     "command": "node <path>/reload-handoff.cjs" }] }]',
  '\'use strict\';',
  'const fs = require(\'fs\');',
  'const path = require(\'path\');',
  'const HANDOFF = process.env.HANDOFF_PATH || path.join(process.cwd(), \'.agent\', \'compact-handoff.md\');',
  'try {',
  '  process.stdout.write(`[post-compact reload] ${HANDOFF}\\n\\n` + fs.readFileSync(HANDOFF, \'utf8\'));',
  '} catch {',
  '  process.stdout.write(`(no compact-handoff at ${HANDOFF} — nothing to reload)\\n`);',
  '}',
  '',
].join('\n');
const V0_SHA256 = '5138df190d77526099f7d629712af46472372463e5e1bbfddefa48095dc27292';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'reload-handoff-test-'));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const V0 = path.join(TMP, 'v0', 'reload-handoff.cjs');
fs.mkdirSync(path.dirname(V0), { recursive: true });
fs.writeFileSync(V0, V0_SRC);

const WORK = path.join(TMP, 'work'); // cwd for runs: no .agent/reanchor.json unless a test writes one
fs.mkdirSync(WORK, { recursive: true });
// User-level settings are read for the `language` key: point them at an empty folder so a real
// home configuration cannot change the labels under test.
const EMPTY_CONFIG_DIR = path.join(TMP, 'empty-config-dir');
fs.mkdirSync(EMPTY_CONFIG_DIR, { recursive: true });
const GUARD = path.join(__dirname, 'reanchor-guard.cjs');
const SHARED_DEPS = ['reanchor-guard.cjs', 'lang-share.cjs']; // loaded by reload-handoff.cjs when present
const { stripExamples } = require(GUARD);

function runScript(script, { file, env = {}, args = [], cwd = WORK, nodeArgs = [] } = {}) {
  const e = { ...process.env };
  delete e.HANDOFF_PATH; delete e.RELOAD_BUDGET; delete e.RELOAD_CARD_HEADING; delete e.REANCHOR_CONFIG;
  delete e.CLAUDE_PROJECT_DIR; // a parent session's project root must not redirect the fixture runs
  e.CLAUDE_CONFIG_DIR = EMPTY_CONFIG_DIR;
  if (file !== undefined) e.HANDOFF_PATH = file;
  Object.assign(e, env);
  const r = spawnSync(process.execPath, [...nodeArgs, script, ...args], { env: e, cwd, maxBuffer: 256 * 1024 * 1024 });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr.toString('utf8'), text: r.stdout.toString('utf8') };
}

let fixtureSeq = 0;
function writeFixture(content, name) {
  const p = path.join(TMP, 'fx', `${String(++fixtureSeq).padStart(2, '0')}-${name}`);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  return p;
}

// Deterministic filler prose without newlines and without language / progress keywords.
function filler(n, tag = 'x') {
  const unit = `작업 기록을 이어서 남겨요 step-${tag} 확인했어요 · `;
  let s = '';
  while (s.length < n) s += unit;
  return s.slice(0, n);
}

const LANG_KO = '**언어 · 말투**: 한국어 · `~에요/예요/어요` · 호칭 쓰지 않음';
const LANG_EN = '**Language**: English · plain register · no honorifics';
const HEAD_KO = ['**감시자 ALPHA**', '**기한 BRAVO**', '**트랙 CHARLIE**', '**벤치 DELTA**'];
const HEAD_EN = ['**Watcher ALPHA**', '**Deadline BRAVO**', '**Track CHARLIE**', '**Bench DELTA**'];

// Handoff-shaped document. `target` pads the tail (log lines after the auto snapshot) up to that size.
function makeHandoff({ target = 0, eol = '\n', markers = true, giant = 0, purpose = 2600, en = false,
  cardChars = 600, items = null, endMarker = true } = {}) {
  const heads = en ? HEAD_EN : HEAD_KO;
  const L = [];
  L.push(en ? '# compact-handoff — survival card' : '# compact-handoff — compact 생존 카드', '');
  L.push('> ' + filler(purpose, 'purpose'), ''); // pushes the language line past the first 2,000 characters
  L.push(en ? LANG_EN : LANG_KO, '');
  L.push(en ? '## In progress (overwrite only)' : '## 진행 중 (덮어쓰기 전용)', '');
  if (items) for (let i = 0; i < items; i++) L.push(`${100 + i}. **ITEM-${i}** — ` + filler(150, 'it' + i));
  else {
    L.push(`96. ${heads[0]} — ` + filler(300, 'a'));
    L.push(`97. ${heads[1]} — ` + filler(giant || 150, 'b'));
    L.push(`98. ${heads[2]} — ` + filler(1200, 'c'));
    L.push(`99. ${heads[3]} — ` + filler(120, 'd'));
  }
  L.push('', en ? '## Standing card' : '## 상시 카드', '');
  if (markers) L.push('<!-- standing-card:start -->');
  L.push('1. **A2A send CARD-ONE** — ' + filler(Math.max(10, cardChars - 300), 'card1'));
  L.push('3. **Cut close CARD-THREE** — ' + filler(200, 'card3'));
  if (markers && endMarker) L.push('<!-- standing-card:end -->');
  L.push('', en ? '## Auto snapshot' : '## 자동 snapshot', '');
  L.push('<!-- AUTO-SNAPSHOT BEGIN -->', '- snapshot: 2026-01-01T00:00:00.000Z', '- HEAD: 0000000 fixture', '<!-- AUTO-SNAPSHOT END -->', '');
  let s = L.join(eol);
  let k = 0;
  while (s.length < target) s += '- log ' + (k++) + ' ' + filler(Math.min(500, Math.max(1, target - s.length)), 'log' + k) + eol;
  return s;
}

function digestOf(out) { return out.split('\n\n')[0]; }

// The oversize contract, as one assertion bundle (reused against V0 and mutants).
function assertOversize(out, { langLine, headlines = [], file, markers = true, cardTokens = [] }) {
  assert.ok(out.length <= HOOK_CAP, `output is ${out.length} characters, over the ${HOOK_CAP}-character hook cap`);
  const head = out.slice(0, PREVIEW);
  // the digest carries the language line with quoted examples and bold marks removed (stripExamples)
  if (langLine) assert.ok(head.includes(stripExamples(langLine)), 'language / tone line is not within the first 2,000 characters');
  for (const h of headlines) assert.ok(head.includes(h), `in-progress headline ${h} is not within the first 2,000 characters`);
  assert.ok(digestOf(out).length <= 1900, `digest is ${digestOf(out).length} characters (> 1,900)`);
  if (markers) {
    const s = out.indexOf('<!-- standing-card:start -->');
    assert.ok(s > 0, 'standing-card start marker missing from output');
    assert.ok(s > out.indexOf(headlines[0] || langLine), 'standing card does not come after the digest');
  }
  for (const t of cardTokens) assert.ok(out.includes(t), `card token ${t} missing`);
  const last = out.trimEnd().split('\n').pop();
  assert.ok(last.includes('Truncated by the reload budget') && last.includes(file), 'last line is not the pointer to the full file');
}

function mutant(name, from, to) {
  const src = fs.readFileSync(NEW, 'utf8');
  assert.ok(src.includes(from), `mutation anchor for ${name} not found in reload-handoff.cjs`);
  const p = path.join(TMP, 'mut', name, 'reload-handoff.cjs');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, src.replace(from, () => to));
  for (const dep of SHARED_DEPS) fs.copyFileSync(path.join(__dirname, dep), path.join(path.dirname(p), dep));
  return p;
}

// ---------------------------------------------------------------------------------------------------

test('V0 copy is the exact previous script (sha256 pinned)', () => {
  assert.strictEqual(crypto.createHash('sha256').update(V0_SRC, 'utf8').digest('hex'), V0_SHA256);
});

test('G1: within budget → byte-identical to V0 (LF, CRLF, BOM, empty, exact boundary, default path)', () => {
  const cases = {
    'ko-9k-lf.md': makeHandoff({ target: 9000 }),
    'ko-9k-crlf.md': makeHandoff({ target: 9000, eol: '\r\n' }),
    'en-9k-lf.md': makeHandoff({ target: 9000, en: true }),
    'bom.md': '﻿' + makeHandoff({ target: 4000 }),
    'empty.md': '',
    'no-markers-9k.md': makeHandoff({ target: 9000, markers: false }),
  };
  const exact = makeHandoff({ target: 9000 });
  cases['exact-9500.md'] = exact + 'z'.repeat(9500 - exact.length);
  assert.strictEqual(cases['exact-9500.md'].length, 9500);
  for (const [name, content] of Object.entries(cases)) {
    assert.ok(content.length <= 9500, `${name} fixture is ${content.length} characters`);
    const f = writeFixture(content, name);
    const a = runScript(V0, { file: f });
    const b = runScript(NEW, { file: f });
    assert.strictEqual(b.status, 0);
    assert.ok(Buffer.compare(a.stdout, b.stdout) === 0, `${name}: output differs from V0`);
    const bp = runScript(NEW, { file: f, args: ['--plugin'] }); // plugin route: same bytes when the file exists
    assert.ok(Buffer.compare(a.stdout, bp.stdout) === 0, `${name}: plugin-route output differs from V0`);
  }
  // default path (<cwd>/.agent/compact-handoff.md, no HANDOFF_PATH)
  const proj = path.join(TMP, 'proj-default');
  fs.mkdirSync(path.join(proj, '.agent'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.agent', 'compact-handoff.md'), makeHandoff({ target: 8000 }));
  const a = runScript(V0, { cwd: proj });
  const b = runScript(NEW, { cwd: proj });
  assert.ok(a.stdout.length > 8000);
  assert.ok(Buffer.compare(a.stdout, b.stdout) === 0, 'default-path output differs from V0');
});

test('G1: one character over the budget leaves the whole-file branch', () => {
  const base = makeHandoff({ target: 9000 });
  const f = writeFixture(base + 'z'.repeat(9501 - base.length), 'over-9501.md');
  const out = runScript(NEW, { file: f }).text;
  assert.ok(out.startsWith('[post-compact reload — digest]'));
});

test('G1 negative: mutants that move the budget boundary break byte identity', (t) => {
  const f = writeFixture(makeHandoff({ target: 9000 }), 'mut-9k.md');
  const exactBase = makeHandoff({ target: 9000 });
  const fx = writeFixture(exactBase + 'z'.repeat(9500 - exactBase.length), 'mut-exact.md');
  const v0 = runScript(V0, { file: f }).stdout;
  const v0x = runScript(V0, { file: fx }).stdout;
  const m1 = mutant('budget-zero', 'const DEFAULT_BUDGET = 9500;', 'const DEFAULT_BUDGET = 0;');
  assert.notStrictEqual(Buffer.compare(v0, runScript(m1, { file: f }).stdout), 0, 'budget-zero mutant still byte-identical');
  const m2 = mutant('strict-lt', 'text.length <= budget', 'text.length < budget');
  assert.strictEqual(Buffer.compare(v0, runScript(m2, { file: f }).stdout), 0); // far from the boundary: same
  assert.notStrictEqual(Buffer.compare(v0x, runScript(m2, { file: fx }).stdout), 0, 'strict-lt mutant identical at exactly 9,500');
  t.diagnostic('budget-zero and strict-lt mutants diverge from V0 as expected');
});

test('G2: 102K and 519K (268K single line) fixtures, LF and CRLF, Korean and English', () => {
  const specs = [
    { name: 'ko-102k-lf.md', opt: { target: 102000 }, lang: LANG_KO, heads: HEAD_KO },
    { name: 'ko-102k-crlf.md', opt: { target: 102000, eol: '\r\n' }, lang: LANG_KO, heads: HEAD_KO },
    { name: 'ko-519k-giant-lf.md', opt: { target: 519000, giant: 268000 }, lang: LANG_KO, heads: HEAD_KO },
    { name: 'ko-519k-giant-crlf.md', opt: { target: 519000, giant: 268000, eol: '\r\n' }, lang: LANG_KO, heads: HEAD_KO },
    { name: 'en-102k-lf.md', opt: { target: 102000, en: true }, lang: LANG_EN, heads: HEAD_EN },
  ];
  for (const s of specs) {
    const content = makeHandoff(s.opt);
    assert.ok(content.length >= s.opt.target, `${s.name} fixture too small`);
    if (s.opt.giant) assert.ok(content.split(/\r?\n/).some((l) => l.length >= 268000), 'giant line missing from fixture');
    const f = writeFixture(content, s.name);
    const r = runScript(NEW, { file: f });
    assert.strictEqual(r.status, 0);
    assertOversize(r.text, { langLine: s.lang, headlines: s.heads, file: f, cardTokens: ['CARD-ONE', 'CARD-THREE', '<!-- standing-card:end -->'] });
    assert.ok(!r.text.includes('\r'), `${s.name}: carriage returns leaked into the digest output`);
    assert.ok(!r.text.includes('AUTO-SNAPSHOT'), `${s.name}: auto snapshot should not be in the over-budget reload`);
  }
});

test('G2 negative: the same oversize assertions FAIL against V0', (t) => {
  for (const [name, opt] of [['v0-102k.md', { target: 102000 }], ['v0-519k.md', { target: 519000, giant: 268000 }]]) {
    const f = writeFixture(makeHandoff(opt), name);
    const out = runScript(V0, { file: f }).text;
    let msg = '';
    assert.throws(() => assertOversize(out, { langLine: LANG_KO, headlines: HEAD_KO, file: f }), (e) => { msg = e.message; return true; });
    assert.match(msg, /over the 10000-character hook cap/);
    t.diagnostic(`V0 on ${name}: ${msg}`);
    // the second guarantee fails on its own too: the language line is not in V0's first 2,000 characters
    assert.ok(!out.slice(0, PREVIEW).includes(LANG_KO), 'fixture does not exercise the preview position');
  }
});

test('G2 negative: a mutant that drops the digest loses the language line from the preview', (t) => {
  const f = writeFixture(makeHandoff({ target: 102000 }), 'mut-nodigest.md');
  const m = mutant('no-digest', 'let stdout = digest + SEP + cardLabel', 'let stdout = SEP + cardLabel');
  const out = runScript(m, { file: f }).text;
  assert.throws(() => assertOversize(out, { langLine: LANG_KO, headlines: HEAD_KO, file: f }), /first 2,000/);
  t.diagnostic('no-digest mutant fails the preview assertion');
});

test('G2: many in-progress items → digest stays ≤ 1,900 and reports the rest', () => {
  const f = writeFixture(makeHandoff({ target: 60000, items: 40 }), 'many-items.md');
  const out = runScript(NEW, { file: f }).text;
  const d = digestOf(out);
  assert.ok(d.length <= 1900, `digest ${d.length}`);
  assert.ok(d.includes('**ITEM-0**'));
  assert.match(d, /\(\+\d+ more items in the file\)/);
  assert.ok(out.length <= HOOK_CAP);
});

test('G2: oversized standing card is cut to fit and warned on stderr', () => {
  const f = writeFixture(makeHandoff({ target: 30000, cardChars: 12000 }), 'big-card.md');
  const r = runScript(NEW, { file: f });
  assert.ok(r.text.length <= HOOK_CAP, `${r.text.length}`);
  assert.match(r.text, /card cut at \d+ of \d+ characters/);
  assert.match(r.stderr, /standing card is \d+ characters/);
  assertOversize(r.text, { langLine: LANG_KO, headlines: HEAD_KO, file: f, cardTokens: ['CARD-ONE'] });
});

test('G4: no card markers (102K, 519K giant) → bounded, head-of-file card, pointer last', () => {
  for (const [name, opt] of [['nomark-102k.md', { target: 102000, markers: false }], ['nomark-519k.md', { target: 519000, giant: 268000, markers: false, eol: '\r\n' }]]) {
    const f = writeFixture(makeHandoff(opt), name);
    const r = runScript(NEW, { file: f });
    assert.strictEqual(r.status, 0);
    assertOversize(r.text, { langLine: LANG_KO, headlines: HEAD_KO, file: f, markers: false });
    assert.ok(r.text.includes('[no standing-card markers'));
  }
});

test('G4 negative: a mutant without the card cut is unbounded when markers are missing', (t) => {
  const f = writeFixture(makeHandoff({ target: 519000, giant: 268000, markers: false }), 'mut-nocut.md');
  const m = mutant('no-card-cut', 'if (body.length > room) {', 'if (false) {');
  const out = runScript(m, { file: f }).text;
  // the last-resort guard still bounds it, but then the card is gone entirely
  assert.ok(out.length <= HOOK_CAP);
  assert.ok(!out.includes('compact-handoff — compact 생존 카드'), 'expected the fallback without card');
  const m2 = mutant('no-card-cut-no-guard', 'if (body.length > room) {', 'if (false) {');
  fs.writeFileSync(m2, fs.readFileSync(m2, 'utf8').replace('if (stdout.length > CAP) stdout', 'if (false) stdout'));
  const out2 = runScript(m2, { file: f }).text;
  assert.throws(() => assertOversize(out2, { langLine: LANG_KO, headlines: HEAD_KO, file: f, markers: false }), /hook cap/);
  t.diagnostic(`no-cut mutant output: ${out2.length} characters`);
});

test('G4: card markers absent but cardHeading given (env, then .agent/reanchor.json)', () => {
  const f = writeFixture(makeHandoff({ target: 50000, markers: false }), 'heading-card.md');
  const r = runScript(NEW, { file: f, env: { RELOAD_CARD_HEADING: '상시 카드' } });
  assert.ok(r.text.includes('[standing card: no card markers — section «상시 카드»]'));
  assert.ok(r.text.includes('CARD-ONE') && r.text.includes('CARD-THREE'));
  assert.ok(r.text.length <= HOOK_CAP);
  const proj = path.join(TMP, 'proj-cfg');
  fs.mkdirSync(path.join(proj, '.agent'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.agent', 'reanchor.json'), JSON.stringify({ cardHeading: '상시 카드' }));
  const r2 = runScript(NEW, { file: f, cwd: proj });
  assert.ok(r2.text.includes('section «상시 카드»'));
  // broken config → ignored, still bounded
  fs.writeFileSync(path.join(proj, '.agent', 'reanchor.json'), '{not json');
  const r3 = runScript(NEW, { file: f, cwd: proj });
  assert.strictEqual(r3.status, 0);
  assert.ok(r3.text.includes('[no standing-card markers') && r3.text.length <= HOOK_CAP);
});

test('G4: start marker without end marker → bounded', () => {
  const f = writeFixture(makeHandoff({ target: 102000, endMarker: false }), 'unterminated.md');
  const r = runScript(NEW, { file: f });
  assert.ok(r.text.includes('start marker without end marker'));
  assert.ok(r.text.includes('CARD-THREE'));
  assert.ok(r.text.length <= HOOK_CAP);
});

test('G4: the whole file is one 268K-character line → bounded, missing parts reported', () => {
  const f = writeFixture(filler(268000, 'oneline'), 'one-line.md');
  const r = runScript(NEW, { file: f });
  assert.strictEqual(r.status, 0);
  assert.ok(r.text.length <= HOOK_CAP, `${r.text.length}`);
  assert.ok(r.text.includes('(no language / tone line found in the file)'));
  assert.ok(r.text.includes('(no in-progress section found in the file)'));
  assert.ok(r.text.trimEnd().split('\n').pop().includes(f));
});

test('G4: cuts never split a surrogate pair', () => {
  const emoji = '\u{1F600}';
  const f = writeFixture('# t\n\n' + LANG_KO + '\n\n## 진행 중\n\n1. **X** ' + emoji.repeat(150000) + '\n', 'emoji.md');
  const out = runScript(NEW, { file: f, env: { RELOAD_CARD_HEADING: '' } }).text;
  assert.ok(out.length <= HOOK_CAP);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:[^\uD800-\uDBFF]|^)[\uDC00-\uDFFF]/.test(out), 'lone surrogate in output');
  const { clip } = require(NEW);
  assert.strictEqual(clip('a' + emoji + 'b', 3), 'a…');
  // negative: clip without the surrogate step splits the pair
  const m = mutant('no-surrogate-guard', '  if (c >= 0xd800 && c <= 0xdbff) cut -= 1;\n  return s.slice(0, cut) + \'…\';', '  return s.slice(0, cut) + \'…\';');
  const split = require(m).clip('a' + emoji + 'b', 3);
  assert.ok(/[\uD800-\uDBFF]…$/.test(split), 'mutant clip should leave a lone high surrogate');
});

test('G2: language key line outside the preamble is found; a body line that only mentions a keyword is not', (t) => {
  const deep = '- **언어**: 한국어 · `~에요` 체';
  const doc = [
    '# card', '', '> ' + filler(2600, 'p'), '',
    '## 진행 중', '',
    '5. **세션 재개 HEADLINE-R** — bridge verify + register-session 후 ' + filler(400, 'r'),
    '', '## 상시 카드', '', '<!-- standing-card:start -->',
    '1. **CARD-ONE** — ' + filler(3000, 'c1'),
    deep,
    '<!-- standing-card:end -->', '', '## log', '',
  ].join('\n') + filler(60000, 'tail') + '\n';
  const f = writeFixture(doc, 'deep-lang.md');
  const out = runScript(NEW, { file: f }).text;
  assertOversize(out, { langLine: deep, headlines: ['**세션 재개 HEADLINE-R**'], file: f });
  const d = digestOf(out);
  assert.ok(!d.split('\n').slice(1, 3).some((l) => l.startsWith('5. ')), 'body line picked as the language line');
  // negative: a loose keyword rule in the fallback (the word-boundary rule of the first version, under
  // which «register-session» counts as a keyword) picks the body line instead
  const m = mutant('loose-fallback', 'if (LANG_KEY_RE.test(t.slice(0, 80)))', 'if (/\\b(?:language|tone|register|form of address)\\b|언어|말투|호칭/i.test(t.slice(0, 120)))');
  const mo = runScript(m, { file: f }).text;
  const md = digestOf(mo).split('\n');
  assert.ok(md[2].startsWith('5. '), 'loose mutant should pick the body line');
  assert.throws(() => assert.ok(!md.slice(1, 3).some((l) => l.startsWith('5. ')), 'body line picked as the language line'));
  t.diagnostic(`loose mutant language line: ${JSON.stringify(md[2].slice(0, 40))}`);
});

test('G3: missing file → plugin route prints nothing, settings route keeps the V0 notice', () => {
  const missing = path.join(TMP, 'nope', 'compact-handoff.md');
  const p = runScript(NEW, { file: missing, args: ['--plugin'] });
  assert.strictEqual(p.status, 0);
  assert.strictEqual(p.stdout.length, 0);
  const s = runScript(NEW, { file: missing });
  const v0 = runScript(V0, { file: missing });
  assert.strictEqual(s.status, 0);
  assert.ok(Buffer.compare(s.stdout, v0.stdout) === 0, 'settings-route notice differs from V0');
  // plugin route inferred from location: <plugin>/hooks/reload-handoff.cjs next to <plugin>/.claude-plugin/plugin.json
  const plug = path.join(TMP, 'plug');
  fs.mkdirSync(path.join(plug, 'hooks'), { recursive: true });
  fs.mkdirSync(path.join(plug, '.claude-plugin'), { recursive: true });
  fs.writeFileSync(path.join(plug, '.claude-plugin', 'plugin.json'), '{"name":"x"}');
  fs.copyFileSync(NEW, path.join(plug, 'hooks', 'reload-handoff.cjs'));
  const loc = runScript(path.join(plug, 'hooks', 'reload-handoff.cjs'), { file: missing });
  assert.strictEqual(loc.status, 0);
  assert.strictEqual(loc.stdout.length, 0, 'location-inferred plugin route printed output');
});

test('G3 negative: V0 and a mutant print on the plugin route when the file is missing', (t) => {
  const missing = path.join(TMP, 'nope2', 'compact-handoff.md');
  const v0 = runScript(V0, { file: missing, args: ['--plugin'] });
  assert.ok(v0.stdout.length > 0, 'V0 should print a notice');
  const m = mutant('missing-prints', "if (code === 'ENOENT' || code === 'ENOTDIR') return wrap({ stdout: '', stderr: '' });", '');
  const mo = runScript(m, { file: missing, args: ['--plugin'] });
  assert.ok(mo.stdout.length > 0, 'mutant should print');
  // without the plugin manifest next to it, the location rule does not fire
  const bare = path.join(TMP, 'bare', 'hooks');
  fs.mkdirSync(bare, { recursive: true });
  fs.copyFileSync(NEW, path.join(bare, 'reload-handoff.cjs'));
  assert.ok(runScript(path.join(bare, 'reload-handoff.cjs'), { file: missing }).stdout.length > 0);
  t.diagnostic(`V0 plugin-route output: ${JSON.stringify(v0.text.slice(0, 60))}`);
});

test('unreadable path (a directory) → exit 0, at most one line', () => {
  const dir = path.join(TMP, 'is-a-dir');
  fs.mkdirSync(dir, { recursive: true });
  const s = runScript(NEW, { file: dir });
  const v0 = runScript(V0, { file: dir });
  assert.strictEqual(s.status, 0);
  assert.ok(Buffer.compare(s.stdout, v0.stdout) === 0, 'settings route: V0 notice expected');
  const p = runScript(NEW, { file: dir, args: ['--plugin'] });
  assert.strictEqual(p.status, 0);
  assert.ok(p.text.split('\n').filter(Boolean).length <= 1);
});

test('RELOAD_BUDGET override: integer ≥ 0 is a value, junk falls back to the default, cap clamps', () => {
  const f = writeFixture(makeHandoff({ target: 9000 }), 'budget-env.md');
  const v0 = runScript(V0, { file: f }).stdout;
  assert.ok(runScript(NEW, { file: f, env: { RELOAD_BUDGET: '100' } }).text.startsWith('[post-compact reload — digest]'));
  assert.ok(runScript(NEW, { file: f, env: { RELOAD_BUDGET: '0' } }).text.startsWith('[post-compact reload — digest]'));
  for (const junk of ['abc', '-5', '1.5', '']) {
    assert.ok(Buffer.compare(runScript(NEW, { file: f, env: { RELOAD_BUDGET: junk } }).stdout, v0) === 0, `junk ${JSON.stringify(junk)}`);
  }
  const { resolveBudget } = require(NEW);
  assert.strictEqual(resolveBudget('50000'), HOOK_CAP);
  assert.strictEqual(resolveBudget(undefined), 9500);
  // a huge budget cannot push the whole-file branch over the cap
  const big = writeFixture(makeHandoff({ target: 9990 }), 'budget-big.md');
  const out = runScript(NEW, { file: big, env: { RELOAD_BUDGET: '50000' } }).text;
  assert.ok(out.length <= HOOK_CAP, `${out.length}`);
});

test('module load has no side effects (require does not print or read stdin)', () => {
  const r = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(NEW)})`], { cwd: WORK, encoding: 'utf8', input: '' });
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.stdout, '');
});

// ---- digest robustness, shared config with reanchor-guard, localized labels ----------------------

// Small over-budget document: preamble lines, three in-progress items, a marked card, a long tail.
function smallDoc(pre, { tail = 20000, cardHeading = '## 상시 카드', markers = true } = {}) {
  const body = [
    '# card', '', ...pre, '',
    '## 진행 중', '',
    '96. **HEAD-A** — ' + filler(150, 'ha'),
    '97. **HEAD-B** — ' + filler(150, 'hb'),
    '98. **HEAD-C** — ' + filler(150, 'hc'),
    '', cardHeading, '',
  ];
  if (markers) body.push('<!-- standing-card:start -->');
  body.push('1. **CARD-ONE** ' + filler(300, 'c1'));
  if (markers) body.push('<!-- standing-card:end -->');
  body.push('', '## log', '');
  return body.join('\n') + filler(tail, 'tail') + '\n';
}

// A project folder with optional .agent/reanchor.json and .claude/settings.local.json.
let projSeq = 0;
function makeProj({ cfg, settings, handoff } = {}) {
  const p = path.join(TMP, 'projs', `p${++projSeq}`);
  fs.mkdirSync(path.join(p, '.agent'), { recursive: true });
  if (cfg !== undefined) fs.writeFileSync(path.join(p, '.agent', 'reanchor.json'), typeof cfg === 'string' ? cfg : JSON.stringify(cfg));
  if (settings !== undefined) {
    fs.mkdirSync(path.join(p, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(p, '.claude', 'settings.local.json'), JSON.stringify(settings));
  }
  if (handoff !== undefined) {
    const f = path.join(p, handoff.rel || path.join('.agent', 'compact-handoff.md'));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, handoff.text);
  }
  return p;
}

test('preamble key/value language line wins over loose keyword lines', (t) => {
  const keyLine = '- **언어**: 한국어 · ~에요';
  const pre = [
    '> Register every new item with a stable id; ' + 'x'.repeat(420),
    '> Tone of board entries follows the plain level; ' + 'y'.repeat(420),
    '> Language of commits: ' + 'z'.repeat(420),
    keyLine,
  ];
  const f = writeFixture(smallDoc(pre), 'e2.md');
  const out = runScript(NEW, { file: f }).text;
  const d = digestOf(out);
  assert.ok(d.includes(stripExamples(keyLine)), 'the key/value language line is missing from the digest');
  assert.ok(!d.includes('> Register every new item'), 'a loose keyword line was taken although key/value lines exist');
  assert.ok(!d.includes('> Tone of board entries'), 'a loose keyword line was taken although key/value lines exist');
  for (const h of ['**HEAD-A**', '**HEAD-B**']) assert.ok(d.includes(h), `${h} missing from the digest`);
  // a preamble without any key/value line still falls back to the loose rule
  const f2 = writeFixture(smallDoc(['> Tone of board entries follows the plain level.']), 'e2-loose-only.md');
  assert.ok(digestOf(runScript(NEW, { file: f2 }).text).includes('> Tone of board entries follows the plain level.'));
  // «register-session» is not a keyword: the language line deeper in the file is found instead
  const f3 = writeFixture(smallDoc(['> run register-session before anything else']).replace('## log', '## log\n\n- **Language**: Korean'), 'e2-hyphen.md');
  const d3 = digestOf(runScript(NEW, { file: f3 }).text);
  assert.ok(d3.includes('- Language: Korean') && !d3.includes('register-session'), 'hyphenated word taken as a language keyword');
  // negative: the loose rule applied to every preamble line (the first version) crowds the key line out
  const m = mutant('preamble-loose-first', 'const isKey = LANG_KEY_RE.test(t.slice(0, 80));', 'const isKey = false;');
  const md = digestOf(runScript(m, { file: f }).text);
  assert.ok(!md.includes(stripExamples(keyLine)), 'mutant should lose the key/value line');
  t.diagnostic('loose-first mutant drops the key/value line');
});

test('cardHeading "## <heading>" and config lookup shared with reanchor-guard', (t) => {
  const doc = smallDoc(['- **언어**: 한국어'], { markers: false, tail: 30000 });
  // config value with the heading marks, as reanchor-guard documents it
  const proj = makeProj({ cfg: { cardHeading: '## 상시 카드' }, handoff: { text: doc } });
  const r = runScript(NEW, { cwd: proj });
  assert.strictEqual(r.status, 0);
  assert.ok(r.text.includes('[standing card: no card markers — section «상시 카드»]'), 'heading value with ## not matched');
  assert.ok(r.text.includes('CARD-ONE'));
  // the guard finds the same card with the same value
  const g = require(GUARD);
  const gc = g.locateCard(doc, '## 상시 카드');
  assert.ok(gc && gc.source === 'heading' && r.text.includes(gc.text.split('\n')[2]), 'reload and guard disagree on the card');
  // env value with ## as well
  const f = writeFixture(doc, 'heading-hash.md');
  assert.ok(runScript(NEW, { file: f, env: { RELOAD_CARD_HEADING: '## 상시 카드' } }).text.includes('section «상시 카드»'));
  // REANCHOR_CONFIG points at a config elsewhere; its `handoff` is used when HANDOFF_PATH is unset
  const other = makeProj({ handoff: { rel: path.join('notes', 'h.md'), text: doc } });
  const cfgFile = path.join(TMP, 'projs', 'elsewhere.json');
  fs.writeFileSync(cfgFile, JSON.stringify({ handoff: path.join('notes', 'h.md'), cardHeading: '## 상시 카드' }));
  const r2 = runScript(NEW, { cwd: other, env: { REANCHOR_CONFIG: cfgFile } });
  assert.ok(r2.text.includes(path.join(other, 'notes', 'h.md')), 'config handoff not used');
  assert.ok(r2.text.includes('section «상시 카드»'));
  // HANDOFF_PATH wins over the config
  const small = writeFixture('# tiny\n', 'tiny.md');
  const r3 = runScript(NEW, { cwd: other, env: { REANCHOR_CONFIG: cfgFile }, file: small });
  assert.strictEqual(r3.text, `[post-compact reload] ${small}\n\n# tiny\n`);
  // within budget through the config path: byte-identical to V0 given the same file
  const r4 = runScript(NEW, { cwd: makeProj({ cfg: { handoff: path.join('.agent', 'compact-handoff.md') }, handoff: { text: makeHandoff({ target: 8000 }) } }) });
  const v0 = runScript(V0, { cwd: path.join(TMP, 'projs', `p${projSeq}`) });
  assert.ok(Buffer.compare(r4.stdout, v0.stdout) === 0, 'config handoff equal to the default changed the bytes');
  // negative: a mutant that keeps the ## in the value shows it in the label
  const m = mutant('heading-no-strip', "const headingText = (v) => String(v || '').replace(/^\\s*#+\\s*/, '').trim();", "const headingText = (v) => String(v || '').trim();");
  assert.ok(!runScript(m, { cwd: proj }).text.includes('section «상시 카드»'), 'mutant should differ');
  t.diagnostic('heading strip, REANCHOR_CONFIG, config handoff, HANDOFF_PATH precedence checked');
});

test('one stderr line whenever the digest branch is taken; none within the budget', () => {
  const f = writeFixture(smallDoc(['- **언어**: 한국어']), 'stderr-small-card.md');
  const r = runScript(NEW, { file: f });
  const size = fs.readFileSync(f, 'utf8').length;
  const lines = r.stderr.split('\n').filter(Boolean);
  assert.strictEqual(lines.length, 1, `expected one stderr line, got ${JSON.stringify(r.stderr)}`);
  assert.ok(lines[0].includes(f) && lines[0].includes(`${size} characters`) && lines[0].includes('reload budget 9500') && lines[0].includes('digest branch taken'));
  // a big card: still one line, with the card warning on it
  const big = writeFixture(makeHandoff({ target: 30000, cardChars: 12000 }), 'stderr-big-card.md');
  const rb = runScript(NEW, { file: big });
  assert.strictEqual(rb.stderr.split('\n').filter(Boolean).length, 1);
  assert.match(rb.stderr, /digest branch taken; standing card is \d+ characters/);
  // within budget: nothing on stderr
  const w = writeFixture(makeHandoff({ target: 9000 }), 'stderr-within.md');
  assert.strictEqual(runScript(NEW, { file: w }).stderr, '');
  // negative: a mutant without the line is silent on the small-card file
  const m = mutant('no-branch-line', "return { stdout, stderr: stderr + '\\n' };", "return { stdout, stderr: '' };");
  assert.strictEqual(runScript(m, { file: f }).stderr, '');
});

// Preloads (node -r) that make the hook fail where no input can reach today.
const PRELOAD_DIR = path.join(TMP, 'preload');
fs.mkdirSync(PRELOAD_DIR, { recursive: true });
const PRELOAD_RENDER = path.join(PRELOAD_DIR, 'render-throws.cjs');
fs.writeFileSync(PRELOAD_RENDER, [
  "'use strict';",
  "const fs = require('fs');",
  'const orig = fs.readFileSync;',
  'fs.readFileSync = function (p, ...rest) {',
  '  const v = orig.call(this, p, ...rest);',
  '  if (p === process.env.CRASH_TARGET && typeof v === \'string\') {',
  '    const s = new String(v); // keeps its length; splitting it (the first step of the render) throws',
  "    s.split = () => { throw new Error('split failed in preload'); };",
  '    return s;',
  '  }',
  '  return v;',
  '};',
  '',
].join('\n'));
const PRELOAD_RUN = path.join(PRELOAD_DIR, 'run-throws.cjs');
fs.writeFileSync(PRELOAD_RUN, [
  "'use strict';",
  "const fs = require('fs');",
  'const orig = fs.readFileSync;',
  'fs.readFileSync = function (p, ...rest) {',
  '  if (p === process.env.CRASH_TARGET) {',
  '    const e = {}; // reading its code throws inside the read error handler, outside the render guard',
  "    Object.defineProperty(e, 'code', { get() { throw new Error('code getter failed in preload'); } });",
  '    throw e;',
  '  }',
  '  return orig.call(this, p, ...rest);',
  '};',
  '',
].join('\n'));

function assertCrashLine(r, { must }) {
  assert.strictEqual(r.status, 0, `exit ${r.status}: ${r.stderr.slice(0, 300)}`);
  const lines = r.text.split('\n').filter(Boolean);
  assert.ok(lines.length <= 1, `expected at most one stdout line, got ${lines.length}`);
  for (const m of must) assert.ok(r.text.includes(m), `stdout lacks ${JSON.stringify(m)}: ${JSON.stringify(r.text)}`);
}

test('a throw inside the render → exit 0, one line, pointer to the file', (t) => {
  const f = writeFixture(makeHandoff({ target: 30000 }), 'crash-render.md');
  const r = runScript(NEW, { file: f, nodeArgs: ['-r', PRELOAD_RENDER], env: { CRASH_TARGET: f } });
  assertCrashLine(r, { must: [f, 'could not be summarized', 'read the file directly'] });
  assert.match(r.stderr, /digest branch taken; digest failed \(split failed in preload\)/);
  // negative: rethrowing from the render catch loses the pointer to the file
  const m = mutant('render-catch-rethrow', '  } catch (e) {\n    const msg = errText(e);', '  } catch (e) { throw e;\n    const msg = errText(e);');
  const mr = runScript(m, { file: f, nodeArgs: ['-r', PRELOAD_RENDER], env: { CRASH_TARGET: f } });
  assert.throws(() => assertCrashLine(mr, { must: [f, 'could not be summarized', 'read the file directly'] }));
  t.diagnostic(`rethrow mutant output: ${JSON.stringify(mr.text.slice(0, 120))}`);
});

test('a throw outside the render → caught at the top, exit 0, one line', (t) => {
  const f = writeFixture(makeHandoff({ target: 30000 }), 'crash-run.md');
  for (const args of [[], ['--plugin']]) {
    const r = runScript(NEW, { file: f, args, nodeArgs: ['-r', PRELOAD_RUN], env: { CRASH_TARGET: f } });
    assertCrashLine(r, { must: ['the reload hook failed', 'code getter failed in preload', 'read the compact-handoff file directly'] });
  }
  // negative: without the top-level try the hook crashes with a non-zero exit
  const m = mutant('no-top-try', 'try { res = run(); } catch (e) {', 'res = run(); if (false) {');
  const mr = runScript(m, { file: f, nodeArgs: ['-r', PRELOAD_RUN], env: { CRASH_TARGET: f } });
  assert.notStrictEqual(mr.status, 0, 'mutant without the top-level try should crash');
  assert.throws(() => assertCrashLine(mr, { must: ['the reload hook failed'] }));
  t.diagnostic(`no-top-try mutant exit ${mr.status}`);
});

test('labels follow the configured language; language line without quoted examples', (t) => {
  const langLine = '- **호칭**: 쓰지 않아요 (예: 「금지어」 같은 호칭)';
  const doc = smallDoc([langLine, '- **언어**: 한국어'], { tail: 30000 });
  // harness setting → Korean labels
  const proj = makeProj({ settings: { language: 'korean' }, handoff: { text: doc } });
  const r = runScript(NEW, { cwd: proj });
  assert.ok(r.text.startsWith('[컴팩션 직후 재적재 — 요약]'), `head label not Korean: ${JSON.stringify(r.text.slice(0, 60))}`);
  const d = digestOf(r.text);
  assert.ok(d.includes('상시 설정(파일에서 읽음):') && d.includes('진행 중 — «진행 중»:'), 'digest labels not Korean');
  assert.ok(r.text.trimEnd().split('\n').pop().startsWith('[컴팩션 직후 재적재] 재적재 예산(9500자)'), 'pointer not Korean');
  assert.ok(!d.includes('금지어') && d.includes('- 호칭: 쓰지 않아요'), `quoted example not removed: ${d}`);
  assert.ok(d.length <= 1900 && r.text.length <= HOOK_CAP);
  // config `language` only → Korean; the harness setting wins over the config
  const p2 = makeProj({ cfg: { language: 'korean' }, handoff: { text: doc } });
  assert.ok(runScript(NEW, { cwd: p2 }).text.startsWith('[컴팩션 직후 재적재 — 요약]'));
  const p3 = makeProj({ cfg: { language: 'korean' }, settings: { language: 'english' }, handoff: { text: doc } });
  assert.ok(runScript(NEW, { cwd: p3 }).text.startsWith('[post-compact reload — digest]'));
  // no language anywhere → English (the existing fixtures above rely on this)
  assert.ok(runScript(NEW, { file: writeFixture(doc, 'nolang.md') }).text.startsWith('[post-compact reload — digest]'));
  // config `labels` overrides one label
  const p4 = makeProj({ cfg: { language: 'korean', labels: { reloadSettings: 'SETTINGS-OVERRIDE' } }, handoff: { text: doc } });
  assert.ok(digestOf(runScript(NEW, { cwd: p4 }).text).includes('SETTINGS-OVERRIDE'));
  // Korean card labels: heading route and the cut note
  const p5 = makeProj({ cfg: { language: 'korean', cardHeading: '## 상시 카드' }, handoff: { text: smallDoc(['- **언어**: 한국어'], { markers: false, tail: 30000 }) } });
  assert.ok(runScript(NEW, { cwd: p5 }).text.includes('[상시 카드: 카드 표지 없음 — «상시 카드» 절]'));
  const p6 = makeProj({ settings: { language: 'ko' }, handoff: { text: makeHandoff({ target: 30000, cardChars: 12000 }) } });
  const r6 = runScript(NEW, { cwd: p6 });
  assert.match(r6.text, /\[재적재 상한 때문에 카드 \d+자 중 \d+자만 실었어요\]/);
  assert.ok(r6.text.length <= HOOK_CAP);
  // negative: a mutant that ignores the profile prints English labels
  const m = mutant('labels-ignore-profile', 'RELOAD_LABELS[prof] || {}', '{}');
  assert.ok(!runScript(m, { cwd: proj }).text.startsWith('[컴팩션 직후 재적재 — 요약]'), 'mutant should print English');
  t.diagnostic('Korean labels from settings and config; override; example removal checked');
});

test('without reanchor-guard.cjs next to it → English labels, same card rule, still bounded', () => {
  const lone = path.join(TMP, 'lone');
  fs.mkdirSync(lone, { recursive: true });
  fs.copyFileSync(NEW, path.join(lone, 'reload-handoff.cjs'));
  const doc = smallDoc(['- **언어**: 한국어'], { markers: false, tail: 30000 });
  const proj = makeProj({ cfg: { language: 'korean', cardHeading: '## 상시 카드' }, settings: { language: 'korean' }, handoff: { text: doc } });
  const r = runScript(path.join(lone, 'reload-handoff.cjs'), { cwd: proj });
  assert.strictEqual(r.status, 0);
  assert.ok(r.text.startsWith('[post-compact reload — digest]'), 'fallback should print English labels');
  assert.ok(r.text.includes('section «상시 카드»') && r.text.includes('CARD-ONE'), 'fallback card rule lost the ## heading');
  assert.ok(digestOf(r.text).includes('- **언어**: 한국어'), 'fallback keeps the language line as written');
  assert.ok(r.text.length <= HOOK_CAP);
  // the local marker rule is the anchored one as well
  const f = writeFixture(smallDoc(['> The card lives between `<!-- standing-card:start -->` and `<!-- standing-card:end -->`.', '- **언어**: 한국어']), 'lone-inline.md');
  const rl = runScript(path.join(lone, 'reload-handoff.cjs'), { file: f });
  assert.ok(rl.text.split('\n\n')[1].startsWith('<!-- standing-card:start -->'));
  // and the local rule skips markers inside fenced code
  const fx = writeFixture(smallDoc(['```', '<!-- standing-card:start -->', 'example only', '<!-- standing-card:end -->', '```', '- **언어**: 한국어']), 'lone-fenced.md');
  const rf = runScript(path.join(lone, 'reload-handoff.cjs'), { file: fx });
  assert.ok(rf.text.split('\n\n')[1].startsWith('<!-- standing-card:start -->\n1. **CARD-ONE**'), 'fallback took the fenced example as the card');
});

test('card markers are whole lines outside fenced code', (t) => {
  const inline = ['> The card lives between `<!-- standing-card:start -->` and `<!-- standing-card:end -->`; keep it under 7,500.', '- **언어**: 한국어'];
  const f = writeFixture(smallDoc(inline), 'e3.md');
  const out = runScript(NEW, { file: f }).text;
  const parts = out.split('\n\n');
  assert.ok(parts[1].startsWith('<!-- standing-card:start -->'), `card section starts with ${JSON.stringify(parts[1].slice(0, 60))}`);
  assert.ok(!parts.slice(1).join('\n\n').includes('HEAD-A'), 'card swallowed the in-progress section');
  assert.ok(digestOf(out).includes('- 언어: 한국어'), 'language line lost');
  // markers inside a fenced block are examples, not the card
  const fenced = smallDoc(['```', '<!-- standing-card:start -->', 'example only', '<!-- standing-card:end -->', '```', '- **언어**: 한국어']);
  const of = runScript(NEW, { file: writeFixture(fenced, 'e3-fenced.md') }).text;
  assert.ok(of.split('\n\n')[1].startsWith('<!-- standing-card:start -->\n1. **CARD-ONE**'), 'fenced example taken as the card');
  // a language line inside a fenced block is an example too
  const fl = smallDoc(['```', '- **Language**: EXAMPLE-IN-FENCE', '```', '- **언어**: 한국어']);
  const dl = digestOf(runScript(NEW, { file: writeFixture(fl, 'e3-fenced-lang.md') }).text);
  assert.ok(!dl.includes('EXAMPLE-IN-FENCE') && dl.includes('- 언어: 한국어'), 'fenced language example taken');
  // negative: an unanchored marker rule takes the inline mention
  const g = fs.readFileSync(GUARD, 'utf8');
  assert.ok(g.includes('const CARD_START_RE = /^\\s*<!--\\s*standing-card:start\\s*-->\\s*$/;'));
  const m = mutant('marker-unanchored', "const g = require('./reanchor-guard.cjs');", 'const g = null;');
  fs.writeFileSync(m, fs.readFileSync(m, 'utf8').replace('const CARD_START_RE = /^\\s*<!--\\s*standing-card:start\\s*-->\\s*$/;', () => 'const CARD_START_RE = /<!--\\s*standing-card:start\\s*-->/;'));
  assert.ok(!runScript(m, { file: f }).text.split('\n\n')[1].startsWith('<!-- standing-card:start -->'), 'mutant should take the inline mention');
  t.diagnostic('inline and fenced markers ignored');
});

test('room for the first in-progress headline is kept before the header and language lines', (t) => {
  const pre = ['- **언어**: 한국어 ' + 'w'.repeat(380), '- **말투**: ~에요 ' + 'w'.repeat(380), '- **호칭**: 없음 ' + 'w'.repeat(380)];
  const doc = smallDoc(pre);
  const longPath = path.join('C:', 'p'.repeat(200), 'q'.repeat(200), 'r'.repeat(40), 'h.md');
  assert.ok(longPath.length >= 450);
  const { renderOverBudget } = require(NEW);
  const res = renderOverBudget(doc, { handoffPath: longPath, chars: doc.length, budget: 9500, cardHeading: '' });
  const d = digestOf(res.stdout);
  const item = '96. **HEAD-A** — ' + filler(150, 'ha');
  assert.ok(d.length <= 1900, `digest ${d.length}`);
  assert.ok(d.includes(item.slice(0, 100)), 'first in-progress headline (first 100 characters) not in the digest');
  assert.ok(d.includes('- 언어: 한국어'), 'first language line lost');
  assert.ok(res.stdout.length <= HOOK_CAP);
  // negative: without the reservation the headline is crowded out
  const m = mutant('no-item-reserve', 'const topCap = DIGEST_CAP - reserve;', 'const topCap = DIGEST_CAP;');
  const md = digestOf(require(m).renderOverBudget(doc, { handoffPath: longPath, chars: doc.length, budget: 9500, cardHeading: '' }).stdout);
  assert.ok(!md.includes(item.slice(0, 100)), 'mutant should lose the headline');
  t.diagnostic(`digest ${d.length} characters with a ${longPath.length}-character path`);
});

test('project root: CLAUDE_PROJECT_DIR wins over the hook cwd, so reload and reanchor-guard pick one card', () => {
  const proj = path.join(TMP, 'projroot');
  const sub = path.join(proj, 'sub', 'deeper');
  fs.mkdirSync(path.join(proj, '.agent'), { recursive: true });
  fs.mkdirSync(sub, { recursive: true });
  const card = '# card\n\n- 언어: 한국어\n\nPROJECT-ROOT-CARD\n';
  fs.writeFileSync(path.join(proj, '.agent', 'compact-handoff.md'), card);
  const r = runScript(NEW, { env: { CLAUDE_PROJECT_DIR: proj }, cwd: sub });
  assert.equal(r.status, 0);
  assert.ok(r.text.includes('PROJECT-ROOT-CARD'), 'card under CLAUDE_PROJECT_DIR not reloaded: ' + r.text.slice(0, 200));
  // without the project dir the hook falls back to its cwd (the earlier rule) and finds nothing there
  const r2 = runScript(NEW, { cwd: sub });
  assert.ok(!r2.text.includes('PROJECT-ROOT-CARD'));
  // negative: a copy that ignores CLAUDE_PROJECT_DIR misses the card
  const src = fs.readFileSync(NEW, 'utf8');
  const anchor = "const cwd = (env && typeof env.CLAUDE_PROJECT_DIR === 'string' && env.CLAUDE_PROJECT_DIR.trim()) || hookCwd;";
  assert.ok(src.includes(anchor), 'anchor for the negative copy is gone');
  const mdir = path.join(TMP, 'mut-projroot');
  fs.mkdirSync(mdir, { recursive: true });
  const m = path.join(mdir, 'reload-handoff.cjs');
  fs.writeFileSync(m, src.replace(anchor, () => 'const cwd = hookCwd;'));
  const r3 = runScript(m, { env: { CLAUDE_PROJECT_DIR: proj }, cwd: sub });
  assert.ok(!r3.text.includes('PROJECT-ROOT-CARD'), 'mutant that ignores CLAUDE_PROJECT_DIR should miss the card');
});
