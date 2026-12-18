'use strict';
// egstatus-peer.test.cjs — the status writer in a multi-peer repository (peer-scope.cjs beside it).
// A toggle marker is what this checkout's peer sees (peer keys over the common file's) and its `source` names the
// file that contributed; the roster is the peer's own (owned — the common roster is not inherited); the peer
// files join the ledger; a peer layer that does not parse is invalid, never absent. A repository with no peer
// registration is covered by egstatus.test.cjs (unchanged output). The mutants at the end each break one rule in a
// throwaway copy and must fail the scenario that pins it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HERE = __dirname;
const BASE_ENV = {};
for (const k of ['SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR', 'PATH', 'Path', 'USERPROFILE', 'HOME']) if (process.env[k]) BASE_ENV[k] = process.env[k];
const made = [];
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* temp */ } } });
function tmp(prefix) { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); made.push(d); return d; }
function put(root, rel, body) { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof body === 'string' ? body : JSON.stringify(body)); }

// A copy of the writer (+ resolver + schemas) laid out like the plugin, optionally with one replacement.
function layout(mut) {
  const dir = tmp('egs-copy-');
  const scripts = path.join(dir, 'scripts'); fs.mkdirSync(scripts);
  for (const f of ['egstatus.cjs', 'peer-scope.cjs']) {
    let s = fs.readFileSync(path.join(HERE, f), 'utf8');
    if (mut && mut.file === f) {
      const n = s.split(mut.from).length - 1;
      if (n !== 1) throw new Error(`mutant anchor occurs ${n}x in ${f}: ${mut.from}`);
      s = s.replace(mut.from, () => mut.to);
    }
    fs.writeFileSync(path.join(scripts, f), s);
  }
  fs.cpSync(path.join(HERE, '..', 'schemas'), path.join(dir, 'schemas'), { recursive: true });
  return path.join(scripts, 'egstatus.cjs');
}
function multi() {
  const root = tmp('egs-peer-'); const R = path.join(root, 'proj'); const cfg = path.join(root, '_claude');
  fs.mkdirSync(cfg, { recursive: true });
  put(R, '.agent/superscalar.json', { mode: 'always' });
  put(R, '.agent/subscaler.json', { on: true, family: 'anthropic' });
  put(R, '.agent/corporate.json', { roles: [] });
  put(R, '.agent/peers/kim/peer.json', { peer: 'kim' });
  put(R, '.agent/peers/kim/superscalar.json', { mode: 'off' });
  put(R, '.agent/peers/kim/subscaler.json', { effort: 'low' });
  put(R, '.agent/peers/ana/peer.json', { peer: 'ana' });
  return { R, cfg };
}
function status(tool, P, env) {
  const r = spawnSync(process.execPath, [tool, '--root', P.R, '--no-git', '--resolver', 'none'], { env: { ...BASE_ENV, CLAUDE_CONFIG_DIR: P.cfg, ...env }, encoding: 'utf8' });
  let eg = null; try { eg = JSON.parse(fs.readFileSync(path.join(P.R, '.agent', 'eg-status.json'), 'utf8')); } catch { eg = null; }
  return { code: r.status, eg, stderr: r.stderr };
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const S = {
  peerMarkers(tool) {
    const P = multi(); const { code, eg } = status(tool, P, { EG_PEER: 'kim' });
    return code !== 1 && !!eg
      && same(eg.toggles.superscalar, { value: 'off', basis: 'marker', source: '.agent/peers/kim/superscalar.json', demotedFrom: null })
      && same(eg.toggles.subscaler, { value: true, basis: 'marker', source: '.agent/peers/kim/subscaler.json', family: 'anthropic', effort: 'low' });
  },
  rosterOwned(tool) {
    const P = multi(); const { code, eg } = status(tool, P, { EG_PEER: 'kim' });
    return code !== 1 && !!eg && eg.corporate.roster === 'absent';
  },
  peerFilesInLedger(tool) {
    const P = multi(); const { eg } = status(tool, P, { EG_PEER: 'kim' });
    const paths = (eg && eg.inputs || []).filter((e) => e.state === 'present').map((e) => e.path);   // the ledger is `inputs`
    return paths.includes('.agent/peers/kim/superscalar.json') && paths.includes('.agent/peers/kim/subscaler.json') && paths.includes('.agent/superscalar.json');
  },
  commonForPeerWithoutLayer(tool) {
    const P = multi(); const { eg } = status(tool, P, { EG_PEER: 'ana' });
    return !!eg && same(eg.toggles.superscalar, { value: 'always', basis: 'marker', source: '.agent/superscalar.json', demotedFrom: null })
      && eg.toggles.subscaler.source === '.agent/subscaler.json' && eg.toggles.subscaler.effort === null;
  },
  unnamedNoPeerLedger(tool) {
    const P = multi(); const { eg } = status(tool, P, {});
    const inputs = (eg && eg.inputs) || [];
    // non-empty first: «no peer entry» over an empty list would pass without looking at anything
    return !!eg && eg.toggles.superscalar.value === 'always' && inputs.some((e) => e.path === '.agent/superscalar.json') && !inputs.some((e) => String(e.path).startsWith('.agent/peers/'));
  },
  corruptPeerIsInvalid(tool) {
    const P = multi(); put(P.R, '.agent/peers/kim/superscalar.json', '<<<<<<< HEAD\n{}\n=======\n{"mode":"auto"}\n>>>>>>> x\n');
    const { eg } = status(tool, P, { EG_PEER: 'kim' });
    return !!eg && same(eg.toggles.superscalar, { value: null, basis: 'invalid', source: '.agent/peers/kim/superscalar.json', demotedFrom: null });
  },
};

const base = layout(null);
for (const [name, fn] of Object.entries(S)) test('holds: ' + name, () => assert.ok(fn(base), name));

const MUTANTS = [
  ['the peer view is never used', 'egstatus.cjs', '  if (!multi) return out;\n  const w = ps.peerName(R, process.env);', '  return out;\n  const w = ps.peerName(R, process.env);', 'peerMarkers'],
  ['an absent owned roster falls back to the common file', 'egstatus.cjs', "    if (r.value == null) { out[surface] = { entry: { path: peerRel || p.entry.path, state: 'absent', range: 'file' }, text: null }; continue; }", '    if (r.value == null) { continue; }', 'rosterOwned'],
  ['source always names the common file', 'egstatus.cjs', 'path: fromPeer && peerRel ? peerRel : p.entry.path', 'path: p.entry.path', 'peerMarkers'],
  ['peer files left out of the ledger', 'egstatus.cjs', '    if (peerRel) ledger.push(', '    if (false) ledger.push(', 'peerFilesInLedger'],
  ['a corrupt peer layer reads as absent', 'egstatus.cjs', "catch (_) { out[surface] = { entry: { path: peerRel || p.entry.path, state: 'present', range: 'file' }, text: '' }; continue; }", "catch (_) { out[surface] = { entry: { path: peerRel || p.entry.path, state: 'absent', range: 'file' }, text: null }; continue; }", 'corruptPeerIsInvalid'],
];
for (const [label, file, from, to, scen] of MUTANTS) {
  test('mutant fails: ' + label, () => {
    const tool = layout({ file, from, to });
    let held; try { held = S[scen](tool); } catch { held = false; }
    assert.strictEqual(held, false, 'the mutant still satisfies ' + scen);
  });
}
