'use strict';
// eg-peer.test.cjs — the deterministic half of /eg-peer (eg-peer.cjs over peer-scope.cjs).
// Scenarios run the script on temp repositories; the mutants at the end each break one rule in a throwaway copy
// and must fail the scenario that pins it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HERE = __dirname;
const made = [];
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* temp */ } } });
function tmp(prefix) { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); made.push(d); return d; }
function put(root, rel, body) { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof body === 'string' ? body : JSON.stringify(body)); }
const read = (root, rel) => { try { return fs.readFileSync(path.join(root, rel), 'utf8'); } catch { return null; } };
const json = (root, rel) => { const t = read(root, rel); return t == null ? null : JSON.parse(t); };
function layout(mut) {
  const dir = tmp('egp-copy-');
  for (const f of ['eg-peer.cjs', 'peer-scope.cjs']) {
    let s = fs.readFileSync(path.join(HERE, f), 'utf8');
    if (mut && mut.file === f) {
      const n = s.split(mut.from).length - 1;
      if (n !== 1) throw new Error(`mutant anchor occurs ${n}x in ${f}: ${mut.from}`);
      s = s.replace(mut.from, () => mut.to);
    }
    fs.writeFileSync(path.join(dir, f), s);
  }
  return path.join(dir, 'eg-peer.cjs');
}
function run(tool, root, ...args) {
  const env = { ...process.env }; delete env.EG_PEER; delete env.CLAUDE_PROJECT_DIR;
  const r = spawnSync(process.execPath, [tool, ...args, '--root', root], { env, encoding: 'utf8' });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
}
const ps = require(path.join(HERE, 'peer-scope.cjs'));

const S = {
  joinRegistersAndIgnores(tool) {
    const R = tmp('egp-'); put(R, '.agent/subscaler.json', { on: true });
    const a = run(tool, R, 'join', 'kim', '--agent-id', 'kim-agent');
    const id = json(R, '.agent/peers/kim/peer.json');
    const gi = (read(R, '.gitignore') || '').split(/\r?\n/);
    const b = run(tool, R, 'join', 'kim');
    const gi2 = read(R, '.gitignore');
    return a.code === 0 && id && id.peer === 'kim' && id.agentId === 'kim-agent' && /^\d{4}-\d{2}-\d{2}$/.test(id.since)
      && JSON.stringify(json(R, '.agent/peer.local.json')) === JSON.stringify({ peer: 'kim' })
      && ps.requiredIgnores().every((l) => gi.includes(l)) && ps.mode(R) === 'multi'
      && fs.readdirSync(path.join(R, '.agent/peers/kim')).join(',') === 'peer.json'
      && b.code === 0 && /already registered/.test(b.out) && gi2 === gi.join('\n');
  },
  joinPrivate(tool) {
    const R = tmp('egp-');
    const r = run(tool, R, 'join', 'kim', '--agent-id', 'kim-agent', '--private');
    const id = json(R, '.agent/peers/kim/peer.json');
    return r.code === 0 && id && !('agentId' in id) && (read(R, '.gitignore') || '').split(/\r?\n/).includes('.agent/peers/kim/compact-handoff.md');
  },
  joinRefusesSecondName(tool) {
    const R = tmp('egp-'); put(R, '.agent/peer.local.json', { peer: 'ana' });
    const r = run(tool, R, 'join', 'kim');
    return r.code === 1 && /already named "ana"/.test(r.out) && !fs.existsSync(path.join(R, '.agent/peers/kim'));
  },
  joinRefusesInvalidName(tool) {
    const R = tmp('egp-'); const r = run(tool, R, 'join', 'Unclaimed');
    return r.code === 1 && !fs.existsSync(path.join(R, '.agent/peers'));
  },
  migrateMovesPerPeerKeys(tool) {
    const R = tmp('egp-');
    put(R, '.agent/context-watch.json', { window: 1000, handoffPath: '.agent/compact-handoff.md' });
    put(R, '.agent/inbox-watch.json', { selfAgentId: 'kim-agent', coalesceMs: 4000 });
    put(R, '.agent/compact-handoff.md', '# card\n');
    run(tool, R, 'join', 'kim');
    const dry = run(tool, R, 'migrate');
    const unchanged = JSON.stringify(json(R, '.agent/context-watch.json')) === JSON.stringify({ window: 1000, handoffPath: '.agent/compact-handoff.md' });
    const ap = run(tool, R, 'migrate', '--apply');
    const cw = json(R, '.agent/context-watch.json'), cwOwn = json(R, '.agent/peers/kim/context-watch.json');
    const iw = json(R, '.agent/inbox-watch.json'), iwOwn = json(R, '.agent/peers/kim/inbox-watch.json');
    return dry.code === 0 && /would move handoffPath/.test(dry.out) && unchanged && ap.code === 0
      && JSON.stringify(cw) === JSON.stringify({ window: 1000 }) && cwOwn && cwOwn.handoffPath === '.agent/compact-handoff.md'
      && JSON.stringify(iw) === JSON.stringify({ coalesceMs: 4000 }) && iwOwn && iwOwn.selfAgentId === 'kim-agent'
      && read(R, '.agent/peers/kim/compact-handoff.md') === '# card\n' && read(R, '.agent/compact-handoff.md') === '# card\n'
      && !ps.lint(R, { env: { EG_PEER: 'kim' } }).some((x) => x.level === 'fail');
  },
  leaveReturnsToSingle(tool) {
    const R = tmp('egp-'); run(tool, R, 'join', 'kim');
    const r = run(tool, R, 'leave', 'kim');
    return r.code === 0 && ps.mode(R) === 'single' && !fs.existsSync(path.join(R, '.agent/peer.local.json')) && /mode now single/.test(r.out);
  },
  renameMovesAndRewrites(tool) {
    const R = tmp('egp-'); run(tool, R, 'join', 'kim', '--agent-id', 'k1');
    const r = run(tool, R, 'rename', 'kim', 'kimj');
    const id = json(R, '.agent/peers/kimj/peer.json');
    return r.code === 0 && !fs.existsSync(path.join(R, '.agent/peers/kim')) && id && id.peer === 'kimj' && id.agentId === 'k1'
      && JSON.stringify(json(R, '.agent/peer.local.json')) === JSON.stringify({ peer: 'kimj' });
  },
  collapseOneLeft(tool) {
    const R = tmp('egp-'); put(R, '.agent/subscaler.json', { on: true, effort: 'high' });
    run(tool, R, 'join', 'kim'); put(R, '.agent/peers/kim/subscaler.json', { effort: 'low' });
    const r = run(tool, R, 'collapse');
    return r.code === 0 && ps.mode(R) === 'single' && json(R, '.agent/subscaler.json').effort === 'low';
  },
  lintExitCodes(tool) {
    const R = tmp('egp-'); put(R, '.agent/peers/kim/peer.json', { peer: 'kim' }); put(R, '.agent/peer.local.json', { peer: 'kim' });
    const bad = run(tool, R, 'lint');
    run(tool, R, 'join', 'kim');
    const good = run(tool, R, 'lint');
    return bad.code === 1 && /\.gitignore lacks/.test(bad.out) && good.code === 0;
  },
};

const base = layout(null);
for (const [name, fn] of Object.entries(S)) test('holds: ' + name, () => assert.ok(fn(base), name));

const MUTANTS = [
  ['join writes no ignore lines', 'eg-peer.cjs', '  const added = ensureIgnores(root, lines);', '  const added = [];', 'joinRegistersAndIgnores'],
  ['--private still publishes the agentId', 'eg-peer.cjs', 'if (opt.agentId && !opt.private) extra.agentId = opt.agentId;', 'if (opt.agentId) extra.agentId = opt.agentId;', 'joinPrivate'],
  ['join renames a checkout that already has a name', 'eg-peer.cjs', "  if (cur && typeof cur.peer === 'string' && cur.peer !== name) {", '  if (false) {', 'joinRefusesSecondName'],
  ['migrate deletes a key without carrying it', 'eg-peer.cjs', '    for (const k of p.keys) { if (!(k in own)) own[k] = c[k]; delete c[k]; }', '    for (const k of p.keys) { delete c[k]; }', 'migrateMovesPerPeerKeys'],
  ['migrate --apply does nothing', 'eg-peer.cjs', "  if (!apply) { console.log('(dry run — rerun with --apply)'); return 0; }", "  { console.log('(dry run — rerun with --apply)'); return 0; }", 'migrateMovesPerPeerKeys'],
  ['leave keeps a stale local name', 'eg-peer.cjs', '  if (cur && cur.peer === name) { fs.rmSync(local, { force: true });', '  if (false) { fs.rmSync(local, { force: true });', 'leaveReturnsToSingle'],
  ['rename leaves peer.json naming the old peer', 'eg-peer.cjs', '  id.peer = to;', '  void to;', 'renameMovesAndRewrites'],
];
for (const [label, file, from, to, scen] of MUTANTS) {
  test('mutant fails: ' + label, () => {
    const tool = layout({ file, from, to });
    let held; try { held = S[scen](tool); } catch { held = false; }
    assert.strictEqual(held, false, 'the mutant still satisfies ' + scen);
  });
}
