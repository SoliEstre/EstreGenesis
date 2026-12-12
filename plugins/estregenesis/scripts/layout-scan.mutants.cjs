#!/usr/bin/env node
// layout-scan.mutants.cjs — proves layout-scan.test.cjs can fail.
// Run: node layout-scan.mutants.cjs [--jobs N] [--only id,id] [--verbose]
//
// Each mutant is one deliberate break of a rule in layout-scan.cjs (an exact text replacement). The runner
// writes the broken copy to a throwaway folder in the OS temp folder, runs the test suite against it through
// LAYOUT_SCAN_TOOL, and expects the suite to FAIL. A mutant the suite still passes is a rule the tests do not
// guard. Two guards keep the runner itself honest:
//   - baseline: an unmodified copy must PASS, otherwise every «kill» could be an environment failure;
//   - anchor: every replacement anchor must occur exactly once in the current source — a mutant whose anchor
//     drifted would otherwise run an unbroken copy and look «survived» (or, worse, never apply at all).
// Exit 0 = baseline passes and every applicable mutant is killed; 1 otherwise. Node built-ins only.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const DIR = __dirname;
const SRC = path.join(DIR, 'layout-scan.cjs');
const SUITE = path.join(DIR, 'layout-scan.test.cjs');
const CASE_FOLD = process.platform !== 'linux';

// [id, what it breaks, from, to, applicable?]
const MUTANTS = [
  ['m01', 'A no longer needs the sidecar marker', '    if (!marker) {\n      const out', '    if (false) {\n      const out'],
  ['m02', 'B no longer needs the sidecar marker (any docs repo makes a B)', 'const sidecars = info.filter((i) => i.marker);\n  const others = info.filter((i) => !i.marker);', 'const sidecars = info.filter((i) => i.docs.length);\n  const others = info.filter((i) => !i.docs.length);'],
  ['m03', 'CLAUDE.md alone counts as agent docs', "  return out;\n}\n\n/** The sidecar marker", "  if (isFile(path.join(abs, 'CLAUDE.md'))) out.push('CLAUDE.md');\n  return out;\n}\n\n/** The sidecar marker"],
  ['m04', 'inertia from a single sibling project', 'if (projects < 2)', 'if (projects < 1)'],
  ['m05', 'an unclear sibling no longer breaks inertia', 'if (unclear === 0 && kinds.length === 1)', 'if (kinds.length === 1)'],
  ['m06', '--exclude ignored (the folder is opened and judged)', 'if (excludeFold.has(fold(n))) { report.excluded.push(n); continue; }', 'if (false) { report.excluded.push(n); continue; }'],
  ['m07', 'names compared case-sensitively on a case-folding filesystem', 'const fold = (s) => (CASE_FOLD ? String(s).toLowerCase() : String(s));', 'const fold = (s) => String(s);', CASE_FOLD],
  ['m08', 'the absolute target path is printed', 'target: selfName,', 'target: target,'],
  ['m09', 'a negated ignore line no longer un-ignores', "if (hit) state.set(n, neg ? null : 'listed');", "if (hit) state.set(n, 'listed');"],
  ['m10', 'single-segment globs not expanded (allow-list .gitignore missed)', 'const glob = /[*?[]/.test(core);', 'const glob = false;'],
  ['m11', '.git/info/exclude not read', "if (isDir(path.join(abs, '.git'))) sources.push(", 'if (false) sources.push('],
  ['m12', 'a bridge file in the source repo breaks B', 'othersFull.length === 0;', 'others.filter((i) => i.docs.length).length === 0;'],
  ['m13', 'the target counted toward its own inertia', 'report.summary = inertiaOf(siblings,', 'report.summary = inertiaOf(siblings.concat(self),'],
  ['m14', '--drop ignored', 'if ((drop || []).includes(k))', 'if (false)'],
  ['m15', '--brief ignored (siblings named)', 'if (!opt.brief) folders.push(...siblings);', 'folders.push(...siblings);'],
  ['m16', 'B membership not checked under --no-siblings (a B sidecar reads as not-B)', 'if (sidecarCandidate && hasParent) {', 'if (sidecarCandidate && hasParent && !opt.noSiblings) {'],
  ['m17', 'B membership evidence names the other repos', "' other git root(s) sit beside it');", "' other git root(s) sit beside it: ' + p.others.map((i) => i.name).join(', '));"],
  ['m18', 'a lone marked sidecar judged C', "return { layout: 'unclear', sidecarCandidate: true,", "return { layout: 'C', sidecarCandidate: true,"],
  ['m19', 'a multi-project scope marker one level down not found', 'if (kids && kids.names.some((n) => isFile(path.join(agent, n, MARKER))))', 'if (false)'],
  ['m20', 'skipped linked siblings not reported', 'if (parentKids.links) report.warnings.push(', 'if (false) report.warnings.push('],
  ['m21', 'home-folder parent not warned about', 'if (fold(parent) === fold(home))', 'if (false)'],
  ['m22', 'a shared folder (marked repo beside another .agent/ project) judged B', '&& othersFull.length === 0;', ';'],
  ['m23', 'a line ending in /** (or /*) read as ignoring the folder itself', ".replace(/^\\//, '').replace(/\\/$/, '');", ".replace(/^\\//, '').replace(/\\/\\*\\*?$/, '').replace(/\\/$/, '');"],
  ['m24', 'the pre-marker sidecar hint dropped from a C repo with an ignored nested root', "if (ignored.length) out.push('possibly a pre-marker sidecar", "if (false) out.push('possibly a pre-marker sidecar"],
  ['m25', 'the pre-marker sidecar hint given for any nested root, ignored or not', "if (ignored.length) out.push('possibly a pre-marker sidecar", "if (nested.length) out.push('possibly a pre-marker sidecar"],
  ['m26', 'a C sibling that may be a pre-marker sidecar counted as plain C for inertia', 'const firmC = counts.C - counts.preMarker, unclear = counts.unclear + counts.preMarker;', 'const firmC = counts.C, unclear = counts.unclear;'],
  ['m27', 'the pre-marker count dropped from --brief', "const pm = c.preMarker ? ` (possibly pre-marker sidecars: ${c.preMarker})` : '';", "const pm = '';"],
];

const args = process.argv.slice(2);
const argVal = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const JOBS = Math.max(1, Number(argVal('--jobs')) || Math.min(4, Math.max(1, os.cpus().length - 1)));
const ONLY = argVal('--only') ? new Set(argVal('--only').split(',')) : null;
const VERBOSE = args.includes('--verbose');

const source = fs.readFileSync(SRC, 'utf8');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'layout-scan-mutants-'));
process.on('exit', () => { try { fs.rmSync(work, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

const count = (hay, needle) => hay.split(needle).length - 1;
const problems = [];
const jobs = [{ id: 'baseline', what: 'unmodified copy — must pass', text: source, expectFail: false }];
for (const [id, what, from, to, applicable = true] of MUTANTS) {
  if (ONLY && !ONLY.has(id)) continue;
  const n = count(source, from);
  if (n !== 1) { problems.push(id + ': anchor found ' + n + ' times (needs exactly 1) — update the mutant to the current source'); continue; }
  if (!applicable) { console.log('  -    ' + id + ' not applicable on this platform — ' + what); continue; }
  const text = source.replace(from, () => to);
  if (text === source) { problems.push(id + ': replacement did not change the source'); continue; }
  jobs.push({ id, what, text, expectFail: true });
}

function runOne(job) {
  return new Promise((resolve) => {
    const d = path.join(work, job.id);
    fs.mkdirSync(d, { recursive: true });
    const tool = path.join(d, 'layout-scan.cjs');
    fs.writeFileSync(tool, job.text);
    const env = { ...process.env, LAYOUT_SCAN_TOOL: tool };
    const child = spawn(process.execPath, ['--test', '--test-reporter=spec', SUITE], { cwd: DIR, env });
    let out = '';
    child.stdout.on('data', (b) => { out += b; });
    child.stderr.on('data', (b) => { out += b; });
    child.on('close', (code) => resolve({ ...job, code, out }));
  });
}

(async () => {
  console.log('=== layout-scan mutants — each broken copy must fail layout-scan.test.cjs (jobs ' + JOBS + ') ===');
  const results = [];
  let next = 0;
  const worker = async () => { while (next < jobs.length) { const j = jobs[next++]; results.push(await runOne(j)); } };
  await Promise.all(Array.from({ length: JOBS }, worker));
  results.sort((a, b) => (a.id === 'baseline' ? -1 : b.id === 'baseline' ? 1 : a.id.localeCompare(b.id)));
  let killed = 0, survived = 0;
  for (const r of results) {
    const failedTests = (r.out.match(/^\s*✖ .*$/gm) || []).filter((l) => !/^\s*✖ failing tests/.test(l));
    if (r.id === 'baseline') {
      if (r.code === 0) console.log('  OK   baseline — unmodified copy passes');
      else { problems.push('baseline: the unmodified copy FAILS the suite (exit ' + r.code + ') — kills below mean nothing'); console.log(r.out.split('\n').slice(-40).join('\n')); }
      continue;
    }
    if (r.code !== 0) { killed++; console.log('  OK   ' + r.id + ' killed — ' + r.what + (VERBOSE && failedTests[0] ? '  [' + failedTests[0].trim() + ']' : '')); }
    else { survived++; problems.push(r.id + ' SURVIVED — ' + r.what + ' (no test guards this rule)'); console.log('  FAIL ' + r.id + ' survived — ' + r.what); }
  }
  for (const p of problems) console.log('  ✗ ' + p);
  console.log('\n=== ' + killed + ' killed / ' + survived + ' survived' + (problems.length ? ' / ' + problems.length + ' problem(s)' : '') + ' ===');
  process.exit(problems.length ? 1 : 0);
})();
