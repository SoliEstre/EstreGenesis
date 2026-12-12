#!/usr/bin/env node
// layout-scan.test.cjs — node:test suite for layout-scan.cjs (the read-only Layout A/B/C judge).
// Run: node --test layout-scan.test.cjs   (or: node layout-scan.test.cjs)
// Every case builds throwaway folders in the OS temp folder and runs the scanner as a child process with a
// minimal environment. A `.git` folder is enough to make a git root for the scanner (it only tests existence),
// so no git binary is needed. LAYOUT_SCAN_TOOL overrides the tool path — layout-scan.mutants.cjs uses it to run
// this suite against deliberately broken copies, to prove the suite can fail.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const TOOL = process.env.LAYOUT_SCAN_TOOL || path.join(__dirname, 'layout-scan.cjs');
const BASE_ENV = {};
for (const k of ['SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR', 'PATH', 'Path']) if (process.env[k]) BASE_ENV[k] = process.env[k];
// a string that only exists inside fixture files: if it shows up in the output, file contents leaked
const SENTINEL = 'zq-sentinel-' + 'contents-must-not-leak';
const CASE_FOLD = process.platform !== 'linux';

const ROOTS = [];
test.after(() => { for (const r of ROOTS) fs.rmSync(r, { recursive: true, force: true }); });

function workspace() {
  const P = fs.mkdtempSync(path.join(os.tmpdir(), 'layout-scan-'));
  ROOTS.push(P);
  const at = (rel) => path.join(P, ...rel.split('/'));
  const dir = (rel) => { fs.mkdirSync(at(rel), { recursive: true }); return at(rel); };
  const file = (rel, content = SENTINEL + '\n') => { fs.mkdirSync(path.dirname(at(rel)), { recursive: true }); fs.writeFileSync(at(rel), content); };
  const git = (rel) => dir(rel + '/.git');
  const docs = (rel) => { dir(rel + '/.agent'); file(rel + '/AGENTS.md'); };
  const mark = (rel) => file(rel + '/.agent/source-map.md');   // the sidecar marker
  // the three shapes, built under P
  const A = (name, src = 'src') => { git(name); docs(name); mark(name); git(name + '/' + src); file(name + '/.gitignore', '# ' + SENTINEL + '\n/' + src + '/\n'); };
  const B = (name) => { git(name + '/docs'); docs(name + '/docs'); mark(name + '/docs'); git(name + '/app'); };
  const C = (name) => { git(name); docs(name); dir(name + '/lib'); };
  const run = (target, ...args) => runEnv({}, target, ...args);
  const runEnv = (extraEnv, target, ...args) => {
    const r = spawnSync(process.execPath, [TOOL, '--target', at(target), ...args], { env: { ...BASE_ENV, ...extraEnv }, encoding: 'utf8' });
    let report = null;
    try { report = JSON.parse(r.stdout); } catch (_) { /* text mode or failure */ }
    return { code: r.status, report, stdout: r.stdout, stderr: r.stderr };
  };
  return { P, at, dir, file, git, docs, mark, A, B, C, run, runEnv };
}
const byName = (report, name) => report.folders.find((f) => f.name === name);
function snapshot(root) {
  const out = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); out.push(p + ':' + fs.lstatSync(p).mtimeMs); if (e.isDirectory()) walk(p); } };
  walk(root);
  return out.sort();
}

// ── the three layouts ───────────────────────────────────────────────────────
test('A: git root + agent docs + sidecar marker + nested git root listed in .gitignore', () => {
  const w = workspace();
  w.A('one'); w.A('two', 'app'); w.dir('target');
  const { code, report } = w.run('target');
  assert.equal(code, 0);
  assert.equal(byName(report, 'one').layout, 'A');
  assert.equal(byName(report, 'two').layout, 'A');
  assert.equal(report.summary.inertia, 'A');
  assert.equal(report.summary.projects, 2);
  assert.match(report.summary.basis, /2 sibling projects .* all layout A/);
  assert.equal(byName(report, 'target').self, true);
  assert.equal(report.summary.self, 'none');
});

test('B: plain parent folder with a sidecar-marked docs repo beside a source repo', () => {
  const w = workspace();
  w.B('alpha'); w.B('beta'); w.dir('target');
  const { report } = w.run('target');
  assert.equal(byName(report, 'alpha').layout, 'B');
  assert.equal(byName(report, 'beta').layout, 'B');
  assert.equal(report.summary.inertia, 'B');
});

test('C: agent docs inside the source repo, nothing nested', () => {
  const w = workspace();
  w.C('one'); w.C('two'); w.dir('target');
  const { report } = w.run('target');
  assert.equal(byName(report, 'one').layout, 'C');
  assert.equal(report.summary.inertia, 'C');
});

test('the marker is the line between a sidecar layout and C: an ignored nested clone without it is C', () => {
  const w = workspace();
  w.git('p'); w.docs('p'); w.git('p/vendor-cache'); w.file('p/.gitignore', '/vendor-cache/\n');
  w.git('q'); w.docs('q'); w.mark('q'); w.git('q/vendor-cache'); w.file('q/.gitignore', '/vendor-cache/\n');
  w.git('r'); w.docs('r'); w.dir('r/.agent/web'); w.file('r/.agent/web/source-map.md'); w.git('r/src'); w.file('r/.gitignore', 'src/\n');
  const report = w.run('p', '--no-siblings').report;
  assert.equal(report.summary.self, 'C');
  assert.ok(byName(report, 'p').evidence.some((e) => /no sidecar marker/.test(e)));
  // a C repo with an ignored nested git root may be a sidecar from before the marker: hinted, still C
  assert.ok(byName(report, 'p').evidence.some((e) => /possibly a pre-marker sidecar/.test(e)), 'pre-marker hint on an ignored nested root');
  w.git('s'); w.docs('s'); w.git('s/vendor');
  const s = w.run('s', '--no-siblings').report;
  assert.equal(s.summary.self, 'C');
  assert.ok(!byName(s, 's').evidence.some((e) => /pre-marker/.test(e)), 'no pre-marker hint when the nested root is not ignored');
  w.C('t');
  assert.ok(!byName(w.run('t', '--no-siblings').report, 't').evidence.some((e) => /pre-marker/.test(e)), 'no pre-marker hint with nothing nested');
  assert.equal(w.run('q', '--no-siblings').report.summary.self, 'A');
  const r = w.run('r', '--no-siblings').report;
  assert.equal(r.summary.self, 'A', 'a multi-project scope marker one level down counts');
  assert.ok(byName(r, 'r').evidence.some((e) => e.includes('.agent/<scope>/source-map.md')), 'the scope name is not printed');
});

test('agent docs are .agent/ or AGENTS.md; CLAUDE.md alone does not count', () => {
  const w = workspace();
  for (const n of ['p1', 'p2', 'p3']) { w.git(n); w.file(n + '/CLAUDE.md'); }
  w.git('only-agents'); w.file('only-agents/AGENTS.md');
  w.git('only-dir'); w.dir('only-dir/.agent');
  w.dir('target');
  const { report } = w.run('target');
  for (const n of ['p1', 'p2', 'p3']) {
    assert.equal(byName(report, n).layout, 'none');
    assert.ok(byName(report, n).evidence.some((e) => /CLAUDE\.md only/.test(e)));
  }
  assert.equal(byName(report, 'only-agents').layout, 'C');
  assert.equal(byName(report, 'only-dir').layout, 'C');
  assert.equal(report.summary.inertia, 'C', 'the two real C projects make inertia; the CLAUDE.md-only three do not break it');
  assert.equal(report.summary.projects, 2);
});

test('mixed layouts give no inertia', () => {
  const w = workspace();
  w.A('one'); w.C('two'); w.B('three'); w.dir('target');
  const { report } = w.run('target');
  assert.equal(report.summary.inertia, null);
  assert.match(report.summary.basis, /^mixed: A 1, B 1, C 1/);
});

test('one sibling project is not inertia (needs at least 2)', () => {
  const w = workspace();
  w.A('one'); w.git('plain'); w.dir('target');
  const { report } = w.run('target');
  assert.equal(byName(report, 'plain').layout, 'none');
  assert.equal(report.summary.inertia, null);
  assert.equal(report.summary.projects, 1);
});

test('an unclear sibling breaks inertia (marker + nested repo that is not ignored)', () => {
  const w = workspace();
  w.A('one'); w.A('two');
  w.git('three'); w.docs('three'); w.mark('three'); w.git('three/vendor');   // nested repo not ignored
  w.dir('target');
  const { report } = w.run('target');
  assert.equal(byName(report, 'three').layout, 'unclear');
  assert.ok(byName(report, 'three').evidence.some((e) => /NOT ignored: vendor/.test(e)));
  assert.equal(report.summary.inertia, null);
});

test('a C sibling that may be a pre-marker sidecar counts as unclear for inertia; --brief shows the count', () => {
  const w = workspace();
  const old = (n) => { w.git(n); w.docs(n); w.git(n + '/src'); w.file(n + '/.gitignore', 'src/\n'); };   // agent docs + ignored nested root, no marker
  old('old1'); old('old2'); w.dir('target');
  const { report } = w.run('target');
  assert.equal(byName(report, 'old1').layout, 'C', 'the verdict stays C');
  assert.equal(report.summary.counts.C, 2);
  assert.equal(report.summary.counts.preMarker, 2);
  assert.equal(report.summary.inertia, null, 'two possible pre-marker sidecars are not C inertia');
  assert.match(report.summary.basis, /^mixed: possibly pre-marker C 2 \(counted as unclear\)/);
  const brief = w.run('target', '--brief', '--text').stdout;
  assert.match(brief, /C 2 \(possibly pre-marker sidecars: 2\)/);
  assert.match(brief, /^inertia: none/m);
  assert.ok(!/old1|old2/.test(brief), '--brief names no sibling');
  // with plain C siblings beside it, one possible pre-marker sidecar still breaks C inertia (as an unclear one does)
  w.C('c1'); w.C('c2');
  const mixed = w.run('target').report;
  assert.equal(mixed.summary.inertia, null);
  assert.match(mixed.summary.basis, /^mixed: C 2, possibly pre-marker C 2/);
  // plain C siblings alone (no hint) still make C inertia
  const v = workspace();
  v.C('c1'); v.C('c2'); v.git('c3'); v.docs('c3'); v.git('c3/vendor'); v.dir('target');   // nested root not ignored → no hint
  const plain = v.run('target').report;
  assert.equal(plain.summary.counts.preMarker, 0);
  assert.equal(plain.summary.inertia, 'C');
  assert.ok(!/pre-marker/.test(v.run('target', '--brief', '--text').stdout), 'no pre-marker count when there is none');
});

test('--drop: inertia that points at a filtered-out layout is no inertia', () => {
  const w = workspace();
  w.C('one'); w.C('two'); w.dir('target');
  assert.equal(w.run('target').report.summary.inertia, 'C');
  const { report } = w.run('target', '--drop', 'C');
  assert.equal(report.summary.inertia, null);
  assert.match(report.summary.basis, /filtered out/);
  assert.deepEqual(report.summary.dropped, ['C']);
  assert.equal(w.run('target', '--drop', 'b').report.summary.inertia, 'C', 'dropping another layout changes nothing');
  assert.equal(w.run('target', '--drop', 'X').code, 1);
});

// ── someone else's folders, privacy, case ───────────────────────────────────
test("someone else's folder: --exclude leaves it out, unopened and named", () => {
  const w = workspace();
  w.A('one'); w.A('two'); w.C('theirs'); w.dir('target');
  const without = w.run('target').report;
  assert.equal(without.summary.inertia, null, 'the C folder breaks inertia when it is counted');
  const { report } = w.run('target', '--exclude', 'theirs');
  assert.equal(report.summary.inertia, 'A');
  assert.deepEqual(report.excluded, ['theirs']);
  assert.equal(byName(report, 'theirs'), undefined);
  const multi = w.run('target', '--exclude', 'theirs,one').report;
  assert.deepEqual(multi.excluded.sort(), ['one', 'theirs']);
  assert.equal(multi.summary.inertia, null);
  const typo = w.run('target', '--exclude', 'nosuch').report;
  assert.ok(typo.warnings.some((x) => /--exclude nosuch: no such sibling/.test(x)));
});

test('case: the target typed in another case is not its own sibling; --exclude matches regardless of case', (t) => {
  if (!CASE_FOLD) { t.diagnostic('case-sensitive filesystem — case folding not exercised'); return; }
  const w = workspace();
  w.C('MyProj'); w.C('other');
  w.git('FriendProj'); w.docs('FriendProj'); w.mark('FriendProj'); w.git('FriendProj/SecretSub'); w.file('FriendProj/.gitignore', 'SecretSub\n');
  const { report, stdout } = w.run('myproj', '--exclude', 'friendproj');
  assert.equal(report.target, 'MyProj', 'the name as it is on disk');
  assert.equal(report.folders.filter((f) => f.name.toLowerCase() === 'myproj').length, 1);
  assert.equal(report.summary.scanned, 1);
  assert.deepEqual(report.excluded, ['FriendProj']);
  assert.ok(!stdout.includes('SecretSub'), 'an excluded folder was opened');
  assert.ok(!report.warnings.some((x) => /no such sibling/.test(x)));
});

test('--brief: siblings are counted, never named', () => {
  const w = workspace();
  w.A('one'); w.A('two', 'innerSourceName'); w.dir('target');
  const json = w.run('target', '--brief');
  const text = w.run('target', '--brief', '--text');
  assert.equal(json.report.folders.length, 1);
  assert.equal(json.report.summary.inertia, 'A');
  assert.equal(json.report.summary.counts.A, 2);
  for (const out of [json.stdout, text.stdout]) {
    assert.ok(!out.includes('innerSourceName') && !/\bone\b/.test(out.replace(/"scanner"[^\n]*/, '')), 'a sibling or its inner repo was named');
  }
  assert.match(text.stdout, /siblings: 2 scanned — A 2/);
});

test('the target is judged but never counted toward inertia', () => {
  const w = workspace();
  w.A('one'); w.A('two'); w.C('target');
  const { report } = w.run('target');
  assert.equal(report.summary.self, 'C');
  assert.equal(report.summary.inertia, 'A');
  assert.equal(report.summary.scanned, 2);
});

test('--no-siblings judges the target only', () => {
  const w = workspace();
  w.A('one'); w.A('two'); w.A('target');
  const { report } = w.run('target', '--no-siblings');
  assert.equal(report.folders.length, 1);
  assert.equal(report.summary.self, 'A');
  assert.equal(report.summary.inertia, null);
  assert.match(report.summary.basis, /--no-siblings/);
});

// ── B membership ────────────────────────────────────────────────────────────
test('a B sidecar as target is B even with --no-siblings; the project folder is B', () => {
  const w = workspace();
  w.B('proj');
  const { report } = w.run('proj/docs');
  assert.equal(report.summary.self, 'B');
  assert.ok(report.warnings.some((x) => /inside a B project/.test(x)));
  const alone = w.run('proj/docs', '--no-siblings');
  assert.equal(alone.report.summary.self, 'B', 'migration and upgrade run with --no-siblings and must not see C');
  assert.ok(!alone.stdout.includes('"app"') && !/\bapp\b/.test(byName(alone.report, 'docs').evidence.join(' ')), 'membership evidence names no other repo');
  assert.equal(w.run('proj', '--no-siblings').report.summary.self, 'B');
});

test('a marked sidecar with nothing beside or inside it is unclear, not C', () => {
  const w = workspace();
  w.git('lonely/docs'); w.docs('lonely/docs'); w.mark('lonely/docs');
  const docs = w.run('lonely/docs', '--no-siblings').report;
  assert.equal(docs.summary.self, 'unclear');
  // the same shape is a C repo with a source-map.md (row H allows one; older projects may have one) — the evidence sends the reader to the record
  assert.ok(byName(docs, 'docs').evidence.some((e) => /for another reason \(check the recorded layout\)/.test(e)));
  assert.equal(w.run('lonely', '--no-siblings').report.summary.self, 'unclear');
});

test('B rule: a plain dev folder of several repos is not B — only a sidecar-marked repo makes one', () => {
  const w = workspace();
  // reviewer case: one C repo beside plain repos in a generic work folder
  w.git('work/myapp'); w.docs('work/myapp'); w.git('work/otherlib'); w.git('work/thirdrepo');
  w.git('all/one'); w.docs('all/one'); w.git('all/two'); w.docs('all/two');
  w.git('bare/one'); w.git('bare/two');
  w.git('single/docs'); w.docs('single/docs'); w.mark('single/docs');
  w.git('shared/side'); w.docs('shared/side'); w.mark('shared/side'); w.git('shared/proj'); w.docs('shared/proj');
  w.dir('target');
  const { report } = w.run('target');
  assert.equal(byName(report, 'work').layout, 'none');
  assert.equal(byName(report, 'all').layout, 'none');
  assert.equal(byName(report, 'bare').layout, 'none');
  assert.equal(byName(report, 'single').layout, 'unclear');
  assert.equal(byName(report, 'shared').layout, 'unclear', 'a marked repo beside another .agent/ project is a shared folder');
  assert.equal(w.run('work/myapp').report.summary.self, 'C', 'the C repo is not reclassified as a B member');
});

test('B with a bridge file left in the source repo stays B', () => {
  const w = workspace();
  w.git('proj/docs'); w.docs('proj/docs'); w.mark('proj/docs'); w.git('proj/app'); w.file('proj/app/AGENTS.md');
  w.git('proj2/docs'); w.docs('proj2/docs'); w.mark('proj2/docs'); w.git('proj2/app'); w.file('proj2/app/CLAUDE.md');
  w.dir('target');
  const { report } = w.run('target');
  assert.equal(byName(report, 'proj').layout, 'B');
  assert.ok(byName(report, 'proj').evidence.some((e) => /bridge file only in: app/.test(e)));
  assert.equal(byName(report, 'proj2').layout, 'B');
  const src = w.run('proj/app').report;
  assert.equal(src.summary.self, 'C');
  assert.ok(byName(src, 'app').evidence.some((e) => /may be the source repo of that B project/.test(e)));
});

// ── ignore files ────────────────────────────────────────────────────────────
test('.gitignore forms: names, anchors, globs and allow-lists count; deeper paths and later negation do not', () => {
  const cases = [
    ['/src/', 'A'], ['src', 'A'], ['**/src', 'A'], ['/src\n', 'A'], ['sr*', 'A'], ['s?c', 'A'], ['[rs]rc', 'A'],
    ['/*\n!/.agent/\n!/AGENTS.md\n!/.gitignore', 'A'],
    ['other/src', 'unclear'], ['/src/\n!src', 'unclear'], ['# /src/', 'unclear'], ['*.log', 'unclear'], ['/*\n!/src/', 'unclear'],
    // `src/**` and `src/*` match what is inside src, not src itself; git does not descend into a nested repo,
    // so real git shows `?? src/` (measured, git 2.56) — the folder is NOT ignored, and negating them re-includes nothing
    ['src/**', 'unclear'], ['/src/**', 'unclear'], ['src/**/', 'unclear'], ['src/*', 'unclear'], ['/src/\n!src/**', 'A'],
  ];
  for (const [ignore, want] of cases) {
    const w = workspace();
    w.git('p'); w.docs('p'); w.mark('p'); w.git('p/src'); w.file('p/.gitignore', ignore + '\n');
    w.dir('target');
    assert.equal(byName(w.run('target').report, 'p').layout, want, '.gitignore ' + JSON.stringify(ignore));
  }
});

test('.git/info/exclude counts, and a later .gitignore negation beats it', () => {
  const w = workspace();
  w.git('p'); w.docs('p'); w.mark('p'); w.git('p/src'); w.file('p/.git/info/exclude', 'src/\n');
  w.git('q'); w.docs('q'); w.mark('q'); w.git('q/src'); w.file('q/.git/info/exclude', 'src/\n'); w.file('q/.gitignore', '!src\n');
  const p = w.run('p', '--no-siblings').report;
  assert.equal(p.summary.self, 'A');
  assert.ok(byName(p, 'p').evidence.some((e) => /\.git\/info\/exclude/.test(e)));
  assert.equal(w.run('q', '--no-siblings').report.summary.self, 'unclear');
});

test('a git root without agent docs is none even with ignored nested repos; worktree .git files count', () => {
  const w = workspace();
  w.git('src-only'); w.git('src-only/sub'); w.file('src-only/.gitignore', '/sub/\n');
  w.docs('wt'); w.file('wt/.git', 'gitdir: elsewhere\n'); // a linked worktree carries a .git FILE
  w.dir('target');
  const { report } = w.run('target');
  assert.equal(byName(report, 'src-only').layout, 'none');
  assert.equal(byName(report, 'wt').layout, 'C');
});

test('a submodule-style nested repo (.git file, .gitmodules) under a marked sidecar is unclear', () => {
  const w = workspace();
  w.git('ws'); w.docs('ws'); w.mark('ws'); w.file('ws/src/.git', 'gitdir: ../.git/modules/src\n'); w.file('ws/.gitmodules', '[submodule "src"]\n');
  const { report } = w.run('ws', '--no-siblings');
  assert.equal(report.summary.self, 'unclear');
  assert.ok(byName(report, 'ws').evidence.some((e) => /\.gitmodules present/.test(e)));
});

// ── walking limits ──────────────────────────────────────────────────────────
test('dot folders, node_modules and links are not scanned as siblings; skipped links are counted', (t) => {
  const w = workspace();
  w.A('.hidden'); w.A('node_modules'); w.A('one'); w.dir('target');
  let linked = false;
  try { fs.symlinkSync(w.at('one'), w.at('link'), 'junction'); linked = true; } catch (_) { /* no link privilege */ }
  const { report } = w.run('target');
  const names = report.folders.map((f) => f.name).sort();
  assert.deepEqual(names, ['one', 'target']);
  if (linked) assert.ok(report.warnings.some((x) => /1 linked sibling folder/.test(x)));
  else t.diagnostic('link case not exercised (no link privilege)');
});

test('a home-folder parent is warned about', () => {
  const w = workspace();
  w.C('home/one'); w.C('home/two'); w.dir('home/target');
  const { report } = w.runEnv({ USERPROFILE: w.at('home'), HOME: w.at('home') }, 'home/target');
  assert.ok(report.warnings.some((x) => /home folder/.test(x)));
  assert.ok(!w.run('home/target').report.warnings.some((x) => /home folder/.test(x)));
});

test('privacy and read-only: no file contents, no absolute path, nothing written', () => {
  const w = workspace();
  w.A('one'); w.B('two'); w.C('three'); w.dir('target');
  const before = snapshot(w.P);
  const json = w.run('target');
  const text = w.run('target', '--text');
  const after = snapshot(w.P);
  assert.deepEqual(after, before, 'the scan changed the tree');
  for (const out of [json.stdout, text.stdout, json.stderr, text.stderr]) {
    assert.ok(!out.includes(SENTINEL), 'file contents leaked');
    assert.ok(!out.includes(w.P), 'an absolute path leaked');
    assert.ok(!out.includes(path.basename(w.P)), 'the parent folder name leaked');
  }
  assert.equal(text.code, 0);
  assert.match(text.stdout, /^inertia: none — mixed/m);
  assert.match(text.stdout, /^\* target: none/m);
});

test('bad arguments and a missing target exit 1', () => {
  const w = workspace();
  assert.equal(w.run('nosuch').code, 1);
  const r = spawnSync(process.execPath, [TOOL, '--bogus'], { env: BASE_ENV, encoding: 'utf8' });
  assert.equal(r.status, 1);
  const r2 = spawnSync(process.execPath, [TOOL, '--target'], { env: BASE_ENV, encoding: 'utf8' });
  assert.equal(r2.status, 1);
});

// ── reviewer fixtures F1–F13 (the 2026-12 adversarial review), rebuilt here as regression cases ──
test('regression F1–F13: reviewer fixtures', (t) => {
  const w = workspace();
  const { git, docs, file, mark, dir } = w;
  // F1 generic work folder: a C repo beside plain repos → C (was misread as B)
  git('f1/work/myapp'); docs('f1/work/myapp'); git('f1/work/otherlib'); git('f1/work/thirdrepo');
  assert.equal(w.run('f1/work/myapp').report.summary.self, 'C', 'F1');
  assert.equal(w.run('f1/work/myapp', '--no-siblings').report.summary.self, 'C', 'F1 alone');
  // F2 C repo with an ignored first-level clone (and a node_modules repo) → C (was A)
  git('f2/work/app'); docs('f2/work/app'); git('f2/work/app/vendor-cache'); file('f2/work/app/.gitignore', '/vendor-cache/\n.env\n'); git('f2/work/app/node_modules/pkg');
  assert.equal(w.run('f2/work/app', '--no-siblings').report.summary.self, 'C', 'F2');
  // F3 CLAUDE.md-only siblings → no inertia (was C inertia)
  for (const n of ['p1', 'p2', 'p3']) { git('f3/work/' + n); file('f3/work/' + n + '/CLAUDE.md'); }
  dir('f3/work/newpublic');
  const f3 = w.run('f3/work/newpublic').report;
  assert.equal(f3.summary.inertia, null, 'F3');
  assert.equal(f3.summary.projects, 0, 'F3 projects');
  // F4 target typed in another case → one sibling, not two
  git('f4/work/MyProj'); docs('f4/work/MyProj'); git('f4/work/other'); docs('f4/work/other');
  if (CASE_FOLD) assert.equal(w.run('f4/work/myproj').report.summary.scanned, 1, 'F4');
  // F5 submodule source without marker → C; with marker → unclear
  git('f5/work/ws'); docs('f5/work/ws'); file('f5/work/ws/src/.git', 'gitdir: ../.git/modules/src\n'); file('f5/work/ws/.gitmodules', '[submodule "src"]\n');
  assert.equal(w.run('f5/work/ws', '--no-siblings').report.summary.self, 'C', 'F5');
  // F6 parent with three repos, none with docs → none
  git('f6/work/proj/a'); git('f6/work/proj/b'); git('f6/work/proj/c');
  assert.equal(w.run('f6/work/proj', '--no-siblings').report.summary.self, 'none', 'F6');
  // F7 junction siblings and a junction inside a C repo → never followed
  git('f7/real/target'); docs('f7/real/target'); git('f7/elsewhere/ext'); docs('f7/elsewhere/ext'); git('f7/elsewhere/ext2'); docs('f7/elsewhere/ext2');
  let linked = true;
  try {
    fs.symlinkSync(w.at('f7/elsewhere/ext'), w.at('f7/real/jext'), 'junction');
    fs.symlinkSync(w.at('f7/elsewhere/ext2'), w.at('f7/real/jext2'), 'junction');
    fs.symlinkSync(w.at('f7/elsewhere/ext'), w.at('f7/real/target/linked'), 'junction');
  } catch (_) { linked = false; }
  const f7 = w.run('f7/real/target').report;
  assert.equal(f7.summary.self, 'C', 'F7');
  assert.equal(f7.summary.scanned, 0, 'F7 junction siblings not scanned');
  if (linked) assert.ok(f7.warnings.some((x) => /2 linked sibling/.test(x)), 'F7 skipped count');
  else t.diagnostic('F7 links not exercised (no link privilege)');
  // F8 --exclude in another case → not opened
  git('f8/work/me'); docs('f8/work/me'); git('f8/work/FriendProj'); docs('f8/work/FriendProj'); git('f8/work/FriendProj/SecretSub'); file('f8/work/FriendProj/.gitignore', 'SecretSub\n');
  if (CASE_FOLD) {
    const f8 = w.run('f8/work/me', '--exclude', 'friendproj');
    assert.deepEqual(f8.report.excluded, ['FriendProj'], 'F8');
    assert.ok(!f8.stdout.includes('SecretSub'), 'F8 opened');
  }
  // F9 two C repos + a plain repo in a work folder → C, not B
  git('f9/work/proj1'); docs('f9/work/proj1'); git('f9/work/proj2'); docs('f9/work/proj2'); git('f9/work/plainrepo');
  assert.equal(w.run('f9/work/proj1').report.summary.self, 'C', 'F9');
  // F10 source ignored only via .git/info/exclude: C without marker, A with it
  git('f10/work/ws'); docs('f10/work/ws'); git('f10/work/ws/src'); file('f10/work/ws/.git/info/exclude', 'src/\n');
  assert.equal(w.run('f10/work/ws', '--no-siblings').report.summary.self, 'C', 'F10');
  mark('f10/work/ws');
  assert.equal(w.run('f10/work/ws', '--no-siblings').report.summary.self, 'A', 'F10 marked');
  // F11 allow-list .gitignore: C without marker, A with it (was unclear)
  git('f11/work/ws'); docs('f11/work/ws'); git('f11/work/ws/src'); file('f11/work/ws/.gitignore', '/*\n!/.agent/\n!/AGENTS.md\n!/.gitignore\n');
  assert.equal(w.run('f11/work/ws', '--no-siblings').report.summary.self, 'C', 'F11');
  mark('f11/work/ws');
  assert.equal(w.run('f11/work/ws', '--no-siblings').report.summary.self, 'A', 'F11 marked');
  // F12 project folder target, sibling B projects: no inertia unmarked, B inertia marked
  for (const n of ['b1', 'b2']) { git('f12/work/' + n + '/docs'); docs('f12/work/' + n + '/docs'); git('f12/work/' + n + '/app'); }
  dir('f12/work/newproj');
  assert.equal(w.run('f12/work/newproj').report.summary.inertia, null, 'F12');
  for (const n of ['b1', 'b2']) mark('f12/work/' + n + '/docs');
  assert.equal(w.run('f12/work/newproj').report.summary.inertia, 'B', 'F12 marked');
  // F13 launched from the would-be sidecar folder: its own parent holds nothing — inertia is read one level up
  for (const n of ['b1', 'b2']) { git('f13/work/' + n + '/docs'); docs('f13/work/' + n + '/docs'); mark('f13/work/' + n + '/docs'); git('f13/work/' + n + '/app'); }
  dir('f13/work/newproj/docs');
  assert.equal(w.run('f13/work/newproj/docs').report.summary.inertia, null, 'F13 from the sidecar folder');
  assert.equal(w.run('f13/work/newproj').report.summary.inertia, 'B', 'F13 from the project folder');
});
