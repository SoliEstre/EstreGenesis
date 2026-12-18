#!/usr/bin/env node
// board-dir.mutants.cjs — proves board-dir.test.cjs can fail.
// Run: node board-dir.mutants.cjs [--only id,id] [--verbose]
//
// Each mutant is one deliberate break of the board-folder discovery in echo-emit.cjs, activity-emit.cjs or the
// search they share (reanchor-guard.cjs `boardDir`) — an exact text replacement. The runner lays out a
// throwaway copy of the four files in the OS temp folder (the two hooks beside `pre-compact/`), breaks one
// place, points the suite at the copy through SCRIPT_UNDER_TEST_ECHO / SCRIPT_UNDER_TEST_ACTIVITY, and
// expects the suite to FAIL. Two guards keep the runner honest:
//   - baseline: an unmodified copy must PASS, otherwise every «kill» could be an environment failure;
//   - anchor: every replacement anchor must occur exactly once in its file — a drifted anchor would
//     otherwise run an unbroken copy and read as «survived», or never apply at all.
// Exit 0 = baseline passes and every mutant is killed; 1 otherwise. Node built-ins only.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const DIR = __dirname;
const SUITE = path.join(DIR, 'board-dir.test.cjs');
const FILES = { echo: 'echo-emit.cjs', activity: 'activity-emit.cjs', guard: 'pre-compact/reanchor-guard.cjs', lang: 'pre-compact/lang-share.cjs' };

// [id, file key, what it breaks, from, to]
const MUTANTS = [
  ['e1', 'echo', 'echo: board folder never found', '    const d = g.boardDir(PROJ);\n    if (d) boardMemo', '    const d = null;\n    if (d) boardMemo'],
  ['e2', 'echo', 'echo: search starts at the cwd, CLAUDE_PROJECT_DIR ignored', 'const PROJ = process.env.CLAUDE_PROJECT_DIR || process.cwd();', 'const PROJ = process.cwd();'],
  ['e3', 'echo', 'echo: ECHO_MODE_FILE no longer wins', 'const MODE_FILE = process.env.ECHO_MODE_FILE || (board()', 'const MODE_FILE = (board()'],
  ['e4', 'echo', 'echo: outbox not discovered beside the marker', "process.env.ECHO_OUTBOX_PATH || (board() ? path.join(board(), 'outbox.jsonl') : null)", 'process.env.ECHO_OUTBOX_PATH'],
  ['e5', 'echo', 'echo: discovery failure degrades silently', "process.stderr.write('[echo-emit] board-folder", "String('[echo-emit] board-folder"],
  ['e6', 'echo', 'echo: the require stack (absolute paths) reaches stderr', "String((e && (e.code || e.message)) || e).split('\\n')[0] + ') — legacy paths", "String(e && e.message) + ') — legacy paths"],
  ['e7', 'echo', 'echo: legacy <cwd>/.echo-mode dropped', ": path.join(process.cwd(), '.echo-mode'));", ': null);'],
  ['a1', 'activity', 'activity: board folder never found', "return d ? path.join(PROJ, d, 'outbox.jsonl') : null;", 'return null;'],
  ['a2', 'activity', 'activity: flag looked up at the cwd', "const common = path.join(PROJ, '.agent', 'activity-stream.on');", "const common = path.join(process.cwd(), '.agent', 'activity-stream.on');"],
  ['a3', 'activity', 'activity: search starts at the cwd, CLAUDE_PROJECT_DIR ignored', "const PROJ = envOr('CLAUDE_PROJECT_DIR', process.cwd());", 'const PROJ = process.cwd();'],
  ['a4', 'activity', 'activity: ACTIVITY_OUTBOX no longer wins', '  const env = process.env.ACTIVITY_OUTBOX;\n  if (env && env.length) return env;', '  const env = process.env.ACTIVITY_OUTBOX;\n  if (false) return env;'],
  ['a5', 'activity', 'activity: discovery failure degrades silently', "try { process.stderr.write('[activity-emit] 보드폴더 탐색 불가(", "try { String('[activity-emit] 보드폴더 탐색 불가("],
  ['a6', 'activity', 'activity: the require stack (absolute paths) reaches stderr', "String((e && (e.code || e.message)) || e).split('\\n')[0] + ') — 예전 경로", "String(e && e.message) + ') — 예전 경로"],
  ['a7', 'activity', 'activity: legacy outbox dropped when discovery fails', "    return path.join(process.cwd(), 'collab-self', 'outbox.jsonl');\n  }", '    return null;\n  }'],
  ['g1', 'guard', 'shared search: collab-self/ ahead of .constellation/', "const BOARD_DIRS = ['.constellation', 'collab-self'];", "const BOARD_DIRS = ['collab-self', '.constellation'];"],
  ['g2', 'guard', 'shared search: a plain file named like a board folder counts', 'if (fs.statSync(path.join(proj, d)).isDirectory()) return d;', 'if (fs.existsSync(path.join(proj, d))) return d;'],
];

const args = process.argv.slice(2);
const argVal = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const ONLY = argVal('--only') ? new Set(argVal('--only').split(',')) : null;
const VERBOSE = args.includes('--verbose');

const SRC = {};
for (const [k, rel] of Object.entries(FILES)) SRC[k] = fs.readFileSync(path.join(DIR, rel), 'utf8');

function layout(mutant) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'board-dir-mut-'));
  fs.mkdirSync(path.join(root, 'pre-compact'));
  for (const [k, rel] of Object.entries(FILES)) {
    let s = SRC[k];
    if (mutant && mutant[1] === k) s = s.split(mutant[3]).join(mutant[4]);
    fs.writeFileSync(path.join(root, rel), s);
  }
  return root;
}
function runSuite(root) {
  const env = { ...process.env, SCRIPT_UNDER_TEST_ECHO: path.join(root, FILES.echo), SCRIPT_UNDER_TEST_ACTIVITY: path.join(root, FILES.activity) };
  const r = spawnSync(process.execPath, ['--test', SUITE], { cwd: DIR, env, encoding: 'utf8', maxBuffer: 64 << 20, timeout: 240000 });
  const out = (r.stdout || '') + (r.stderr || '');
  const m = out.match(/^\S*\s*tests\s+(\d+)\s*$/m);
  return { status: r.status, tests: m ? Number(m[1]) : 0, out };
}
function rm(root) { try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) { /* temp folder */ } }

const problems = [];
// anchors first — a mutant that does not apply exactly once is a runner defect, not a result
for (const m of MUTANTS) {
  const n = SRC[m[1]].split(m[3]).length - 1;
  if (n !== 1) problems.push(`${m[0]}: anchor occurs ${n}× in ${FILES[m[1]]} (want 1)`);
}
const base = layout(null);
const b = runSuite(base); rm(base);
if (b.status !== 0 || b.tests === 0) problems.push(`baseline: unmodified copy did not pass (exit ${b.status}, tests ${b.tests})`);
if (VERBOSE || b.status !== 0) console.log(b.out.split('\n').slice(-30).join('\n'));

let killed = 0, survived = 0;
if (!problems.length) {
  for (const m of MUTANTS) {
    if (ONLY && !ONLY.has(m[0])) continue;
    const root = layout(m);
    const r = runSuite(root); rm(root);
    const dead = r.status !== 0;
    if (dead) killed++; else survived++;
    console.log(`  ${dead ? '✓ killed  ' : '✗ SURVIVED'} ${m[0]} — ${m[2]}`);
    if (VERBOSE) console.log(r.out.split('\n').slice(-20).join('\n'));
  }
}
for (const p of problems) console.log('  ✗ ' + p);
console.log(`=== ${killed} killed / ${survived} survived ===`);
process.exit(problems.length || survived || !killed ? 1 : 0);
