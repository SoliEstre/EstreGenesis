'use strict';
// peer-consumers.test.cjs — three more hooks read through the peer layer (peer-scope.cjs):
//   inbox-watch-core  resolveConfig: in a multi-peer repository the identity keys (selfAgentId, channels) are never
//                     read from the common file; selfAgentId comes from the peer's registration; an explicit config
//                     file is read as-is; a corrupt peer layer is an error, not «absent».
//   idle-rewake       the hook and its advice read one view of .agent/idle-rewake.json (here: the kill switch).
//   activity-emit     the flag is per peer — one person's switch never turns on another's stream.
// Single-peer repositories read exactly what they read before. The mutants at the end each break one rule in a
// throwaway copy and must fail the scenario that pins it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HERE = __dirname;
const FILES = ['activity-emit.cjs', 'pre-compact/peer-scope.cjs', 'pre-compact/reanchor-guard.cjs', 'pre-compact/lang-share.cjs', 'pre-compact/idle-rewake-advice.cjs', 'stop-hook/inbox-watch-core.cjs'];
const made = [];
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* temp */ } } });
function tmp(prefix) { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); made.push(d); return d; }
function put(root, rel, body) { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof body === 'string' ? body : JSON.stringify(body)); return p; }
function cleanEnv(extra) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(ACTIVITY_|ECHO_|INBOX_WATCH|IDLE_REWAKE|EG_PEER$|CLAUDE_PROJECT_DIR$|SELF_AGENT_ID$|CONSTELLATION_AGENT_ID$)/.test(k)) delete env[k];
  return { ...env, ...extra };
}
function layout(mut) {
  const dir = tmp('pc-copy-');
  for (const f of FILES) {
    let s = fs.readFileSync(path.join(HERE, f), 'utf8');
    if (mut && mut.file === f) {
      const n = s.split(mut.from).length - 1;
      if (n !== 1) throw new Error(`mutant anchor occurs ${n}x in ${f}: ${mut.from}`);
      s = s.replace(mut.from, () => mut.to);
    }
    put(dir, f, s);
  }
  return dir;
}
function multi() {
  const p = tmp('pc-multi-');
  put(p, '.agent/peers/kim/peer.json', { peer: 'kim', agentId: 'kim-agent' });
  put(p, '.agent/peers/ana/peer.json', { peer: 'ana', agentId: 'ana-agent' });
  fs.mkdirSync(path.join(p, 'collab-self'));
  return p;
}
function activity(dir, cwd, env) {
  return spawnSync(process.execPath, [path.join(dir, 'activity-emit.cjs')], { cwd, env: cleanEnv({ ACTIVITY_AGENT_ID: 't', ...env }), input: '{"tool_name":"Read","tool_input":{"file_path":"/x/a.txt"}}', encoding: 'utf8' });
}
const outbox = (p) => path.join(p, 'collab-self', 'outbox.jsonl');
const lines = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };

const S = {
  activityPerPeer(dir) {
    const p = multi();
    put(p, '.agent/activity-stream.on', '');            // a common flag does not switch peers on
    put(p, '.agent/peers/kim/activity-stream.on', '');  // kim's own switch
    activity(dir, p, { CLAUDE_PROJECT_DIR: p, EG_PEER: 'ana' });
    const afterAna = lines(outbox(p));
    activity(dir, p, { CLAUDE_PROJECT_DIR: p });         // unnamed: holding-area flag, absent
    const afterUnnamed = lines(outbox(p));
    activity(dir, p, { CLAUDE_PROJECT_DIR: p, EG_PEER: 'kim' });
    return afterAna === 0 && afterUnnamed === 0 && lines(outbox(p)) === 1;
  },
  activitySingleCommonFlag(dir) {
    const p = tmp('pc-single-'); fs.mkdirSync(path.join(p, 'collab-self')); put(p, '.agent/activity-stream.on', '');
    const r = activity(dir, p, { CLAUDE_PROJECT_DIR: p });
    return r.status === 0 && lines(outbox(p)) === 1 && r.stderr === '';
  },
  inboxIdentityFromRegistration(dir) {
    const core = require(path.join(dir, 'stop-hook', 'inbox-watch-core.cjs'));
    const p = multi();
    put(p, '.agent/inbox-watch.json', { selfAgentId: 'someone-else', channels: [{ inbox: 'collab-self/inbox.log' }], coalesceMs: 5000 });
    const r = core.resolveConfig({ env: cleanEnv({ CLAUDE_PROJECT_DIR: p, EG_PEER: 'kim' }), projectDir: p });
    return r.status === 'ok' && r.config.selfAgentId === 'kim-agent' && r.config.channels.length === 0 && r.config.coalesceMs === 5000 && r.source === 'peer';
  },
  inboxPeerChannels(dir) {
    const core = require(path.join(dir, 'stop-hook', 'inbox-watch-core.cjs'));
    const p = multi();
    put(p, '.agent/inbox-watch.json', { selfAgentId: 'someone-else', channels: [{ inbox: 'collab-self/inbox.log' }] });
    const own = put(p, '.agent/peers/kim/inbox-watch.json', { channels: [{ inbox: 'collab-kim/inbox.log' }] });
    const r = core.resolveConfig({ env: cleanEnv({ EG_PEER: 'kim' }), projectDir: p });
    return r.status === 'ok' && r.config.channels.length === 1 && /collab-kim/.test(r.config.channels[0].inbox) && r.file === own;
  },
  inboxExplicitAsIs(dir) {
    const core = require(path.join(dir, 'stop-hook', 'inbox-watch-core.cjs'));
    const p = multi();
    put(p, 'cfg/w.json', { selfAgentId: 'explicit-agent', channels: [{ inbox: 'x/inbox.log' }] });
    const r = core.resolveConfig({ env: cleanEnv({ EG_PEER: 'kim', INBOX_WATCH_CONFIG: 'cfg/w.json' }), projectDir: p });
    return r.status === 'ok' && r.config.selfAgentId === 'explicit-agent' && r.config.channels.length === 1 && r.source === 'env';
  },
  inboxSingleAsWritten(dir) {
    const core = require(path.join(dir, 'stop-hook', 'inbox-watch-core.cjs'));
    const p = tmp('pc-single-iw-');
    put(p, '.agent/inbox-watch.json', { selfAgentId: 'solo-agent', channels: [{ inbox: 'collab-self/inbox.log' }] });
    const r = core.resolveConfig({ env: cleanEnv({}), projectDir: p });
    return r.status === 'ok' && r.config.selfAgentId === 'solo-agent' && r.config.channels.length === 1 && r.source === 'default';
  },
  inboxCorruptIsError(dir) {
    const core = require(path.join(dir, 'stop-hook', 'inbox-watch-core.cjs'));
    const p = multi();
    put(p, '.agent/inbox-watch.json', { coalesceMs: 5000 });
    put(p, '.agent/peers/kim/inbox-watch.json', '<<<<<<< HEAD\n{}\n=======\n{"a":1}\n>>>>>>> x\n');
    const r = core.resolveConfig({ env: cleanEnv({ EG_PEER: 'kim' }), projectDir: p });
    return r.status === 'error' && /PEER_LAYER_CORRUPT/.test(r.errors.join(' '));
  },
  idleRewakePeerView(dir) {
    const { advise } = require(path.join(dir, 'pre-compact', 'idle-rewake-advice.cjs'));
    const p = multi(); const home = tmp('pc-home-');
    put(p, '.agent/idle-rewake.json', { enabled: true, minutes: 30 });
    put(p, '.agent/peers/kim/idle-rewake.json', { enabled: false });
    const kim = advise({ project: p, home, env: { EG_PEER: 'kim' }, managedDir: path.join(home, 'managed'), ccVersion: '2.1.340' });
    const ana = advise({ project: p, home, env: { EG_PEER: 'ana' }, managedDir: path.join(home, 'managed'), ccVersion: '2.1.340' });
    return kim.config.killSwitch === true && ana.config.killSwitch === false;
  },
};

const base = layout(null);
for (const [name, fn] of Object.entries(S)) test('holds: ' + name, () => assert.ok(fn(base), name));

const MUTANTS = [
  ['activity: one common flag for every peer', 'activity-emit.cjs', "  if (!fs.existsSync(path.join(PROJ, '.agent', 'peers'))) return common;", '  return common;', 'activityPerPeer'],
  ['inbox: peer layer not consulted', 'stop-hook/inbox-watch-core.cjs', "const pv = explicit ? null : peerView(root, 'inbox-watch', env,", "const pv = true ? null : peerView(root, 'inbox-watch', env,", 'inboxIdentityFromRegistration'],
  ['inbox: explicit file merged with the peer layer', 'stop-hook/inbox-watch-core.cjs', "const pv = explicit ? null : peerView(root, 'inbox-watch', env,", "const pv = false ? null : peerView(root, 'inbox-watch', env,", 'inboxExplicitAsIs'],
  ['inbox: the fatal-once bytes from the common file', 'stop-hook/inbox-watch-core.cjs', 'out.file = fs.existsSync(pf) ? pf : file;', 'out.file = file;', 'inboxPeerChannels'],
  ['inbox: a corrupt peer layer reads as absent', 'stop-hook/inbox-watch-core.cjs', "if (pv.error) { out.status = 'error';", "if (pv.error) return out; if (false) { out.status = 'error';", 'inboxCorruptIsError'],
  ['idle-rewake advice reads the common file in multi-peer', 'pre-compact/idle-rewake-advice.cjs', "const pv = mergedEnv.IDLE_REWAKE_FILE ? null : peerView(project, 'idle-rewake', mergedEnv,", "const pv = true ? null : peerView(project, 'idle-rewake', mergedEnv,", 'idleRewakePeerView'],
];
for (const [label, file, from, to, scen] of MUTANTS) {
  test('mutant fails: ' + label, () => {
    const d = layout({ file, from, to });
    let held; try { held = S[scen](d); } catch { held = false; }
    assert.strictEqual(held, false, 'the mutant still satisfies ' + scen);
  });
}
