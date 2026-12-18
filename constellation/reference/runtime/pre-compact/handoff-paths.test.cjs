'use strict';
// handoff-paths.test.cjs — the standing card's location, one function for every hook (reanchor-guard.cjs
// `handoffPaths`), and the peer layer the hooks read through it (peer-scope.cjs beside them).
//
// Single-peer (no .agent/peers/<p>/peer.json): every purpose keeps the order its hook always had, and the strings
// are the exact forms the hooks produced before — expectations are written out as literals, never re-derived.
// Multi-peer: a location read from the common layer is not used, the default is the peer's own card, an unnamed
// checkout goes to the holding area (and the reload says so first), and the three hooks land on one file.
// The snapshot's root follows CLAUDE_PROJECT_DIR, not a cwd that moved into a subfolder.
// The mutants at the end break one rule each in a throwaway copy and must fail the scenario that pins it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HERE = __dirname;
const FILES = ['reanchor-guard.cjs', 'lang-share.cjs', 'peer-scope.cjs', 'reload-handoff.cjs', 'pre-compact-snapshot.cjs'];
const made = [];
test.after(() => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* temp */ } } });

function tmp(prefix) { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); made.push(d); return d; }
function put(root, rel, body) { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof body === 'string' ? body : JSON.stringify(body)); return p; }
function cleanEnv(extra) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(REANCHOR|RELOAD_|HANDOFF_PATH|CONTEXT_WATCH|EG_PEER$|CLAUDE_PROJECT_DIR$|WORKSPACE_ROOT$|SECONDARY_REPO$|TRACK_DIR$)/.test(k)) delete env[k];
  return { ...env, ...extra };
}
// A copy of the five hook files in a fresh folder, optionally with one replacement applied (exactly once).
function layout(mut) {
  const dir = tmp('hp-copy-');
  for (const f of FILES) {
    let s = fs.readFileSync(path.join(HERE, f), 'utf8');
    if (mut && mut.file === f) {
      const n = s.split(mut.from).length - 1;
      if (n !== 1) throw new Error(`mutant anchor occurs ${n}x in ${f}: ${mut.from}`);
      s = s.replace(mut.from, () => mut.to);
    }
    fs.writeFileSync(path.join(dir, f), s);
  }
  return dir;
}
const load = (dir) => require(path.join(dir, 'reanchor-guard.cjs'));
function withEnv(vars, fn) {
  const keep = {};
  for (const k of Object.keys(vars)) { keep[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
  try { return fn(); } finally { for (const k of Object.keys(keep)) { if (keep[k] === undefined) delete process.env[k]; else process.env[k] = keep[k]; } }
}
function multiProject() {
  const p = tmp('hp-multi-');
  put(p, '.agent/peers/kim/peer.json', { peer: 'kim', agentId: 'kim-agent' });
  put(p, '.agent/peers/ana/peer.json', { peer: 'ana', agentId: 'ana-agent' });
  put(p, '.agent/reanchor.json', { language: 'english', handoff: '.agent/common-card.md' });
  put(p, '.agent/context-watch.json', { handoffPaths: ['.agent/common-card.md'] });
  return p;
}

// ---- scenarios (each returns true when the rule holds) -------------------------------------------------
const S = {
  singleOrders(dir) {
    const g = load(dir); const p = tmp('hp-single-');
    const D = path.join(p, '.agent', 'compact-handoff.md');
    const a = g.handoffPaths(p, { for: 'reload', env: {} }).files[0] === D;
    const b = g.handoffPaths(p, { for: 'reload', env: { HANDOFF_PATH: 'X:/raw/card.md' } }).files[0] === 'X:/raw/card.md';
    const c = g.handoffPaths(p, { for: 'reanchor', env: { HANDOFF_PATH: 'X:/raw/card.md' } }).files[0] === path.resolve(p, '.agent/compact-handoff.md');
    const d = g.handoffPaths(p, { for: 'watch', env: {} }).files[0] === '.agent/compact-handoff.md';
    put(p, '.agent/reanchor.json', { handoff: ' .agent/seat.md ' });
    const e = g.handoffPaths(p, { for: 'reload', env: {} }).files[0] === path.resolve(p, '.agent/seat.md');
    const f = g.handoffPaths(p, { for: 'watch', env: {} }).files.join('|') === '.agent/seat.md';
    const h = g.handoffPaths(p, { for: 'watch', env: { CONTEXT_WATCH_HANDOFF_PATHS: ['.agent/x.md', '.agent/y.md'].join(path.delimiter) }, watchCfg: { handoffPaths: ['.agent/z.md'] } }).files.join('|') === '.agent/x.md|.agent/y.md';
    const i = g.handoffPaths(p, { for: 'watch', env: {}, watchCfg: { handoffPaths: [], handoffPath: '.agent/w.md' } }).files.join('|') === '.agent/w.md';
    return a && b && c && d && e && f && h && i;
  },
  multiPeerCard(dir) {
    const g = load(dir); const p = multiProject();
    const env = { EG_PEER: 'kim' };
    const own = path.join(p, '.agent', 'peers', 'kim', 'compact-handoff.md');
    const r = g.handoffPaths(p, { for: 'reload', env }); const ra = g.handoffPaths(p, { for: 'reanchor', env });
    const w = g.handoffPaths(p, { for: 'watch', env, watchCfg: {} });
    return r.files[0] === own && ra.files[0] === own && w.files[0] === '.agent/peers/kim/compact-handoff.md' && !r.unclaimed;
  },
  multiCommonLocationIgnored(dir) {
    const g = load(dir); const p = multiProject();
    const cfg = withEnv({ EG_PEER: 'kim' }, () => g.resolveConfig(p, { EG_PEER: 'kim' }).cfg);
    return cfg && cfg.language === 'english' && !('handoff' in cfg);
  },
  multiPeerOwnLocation(dir) {
    const g = load(dir); const p = multiProject();
    put(p, '.agent/peers/kim/reanchor.json', { handoff: '.agent/peers/kim/seat.md' });
    return g.handoffPaths(p, { for: 'reload', env: { EG_PEER: 'kim' } }).files[0] === path.resolve(p, '.agent/peers/kim/seat.md');
  },
  explicitConfigNotMerged(dir) {
    const g = load(dir); const p = multiProject();
    const f = put(p, 'elsewhere.json', { handoff: '.agent/explicit.md' });
    const r = g.resolveConfig(p, { EG_PEER: 'kim', REANCHOR_CONFIG: f });
    return r.cfg && r.cfg.handoff === '.agent/explicit.md' && r.handoff === path.resolve(p, '.agent/explicit.md');
  },
  unclaimedReloadSaysSoFirst(dir) {
    const p = multiProject();
    const { run } = require(path.join(dir, 'reload-handoff.cjs'));
    const holding = load(dir).handoffPaths(p, { for: 'reload', env: {} });
    if (!holding.unclaimed) return false;
    fs.mkdirSync(path.dirname(holding.files[0]), { recursive: true });
    fs.writeFileSync(holding.files[0], '# held card\n');
    const out = run({ env: cleanEnv({ CLAUDE_PROJECT_DIR: p }), argv: [], cwd: p, dir }).stdout;
    return /^\[peer scope\] This is a multi-peer repository/.test(out) && out.includes('# held card');
  },
  claimedReloadHasNoWarning(dir) {
    const p = multiProject();
    put(p, '.agent/peers/kim/compact-handoff.md', '# kim card\n');
    const { run } = require(path.join(dir, 'reload-handoff.cjs'));
    const out = run({ env: cleanEnv({ CLAUDE_PROJECT_DIR: p, EG_PEER: 'kim' }), argv: [], cwd: p, dir }).stdout;
    return out === `[post-compact reload] ${path.join(p, '.agent', 'peers', 'kim', 'compact-handoff.md')}\n\n# kim card\n`;
  },
  snapshotFollowsProjectDir(dir) {
    const p = tmp('hp-snap-'); const sub = path.join(p, 'src', 'deep'); fs.mkdirSync(sub, { recursive: true });
    const r = spawnSync(process.execPath, [path.join(dir, 'pre-compact-snapshot.cjs')], { cwd: sub, env: cleanEnv({ CLAUDE_PROJECT_DIR: p }), encoding: 'utf8' });
    return r.status === 0 && fs.existsSync(path.join(p, '.agent', 'compact-handoff.md')) && !fs.existsSync(path.join(sub, '.agent'));
  },
  snapshotAndReloadOneFile(dir) {
    const p = multiProject();
    const env = cleanEnv({ CLAUDE_PROJECT_DIR: p, EG_PEER: 'ana' });
    const r = spawnSync(process.execPath, [path.join(dir, 'pre-compact-snapshot.cjs')], { cwd: p, env, encoding: 'utf8' });
    const own = path.join(p, '.agent', 'peers', 'ana', 'compact-handoff.md');
    if (r.status !== 0 || !fs.existsSync(own)) return false;
    const { run } = require(path.join(dir, 'reload-handoff.cjs'));
    const out = run({ env, argv: [], cwd: p, dir }).stdout;
    return out.startsWith(`[post-compact reload] ${own}\n`) && out.includes('AUTO-SNAPSHOT');
  },
  snapshotUnclaimedToHolding(dir) {
    const p = multiProject();
    const r = spawnSync(process.execPath, [path.join(dir, 'pre-compact-snapshot.cjs')], { cwd: p, env: cleanEnv({ CLAUDE_PROJECT_DIR: p }), encoding: 'utf8' });
    const held = path.join(p, '.agent', 'peers', '.unclaimed');
    return r.status === 0 && fs.existsSync(held) && !fs.existsSync(path.join(p, '.agent', 'common-card.md')) && !fs.existsSync(path.join(p, '.agent', 'compact-handoff.md')) && /holding area/.test(r.stderr);
  },
  agentIdPlaceholder(dir) {
    const g = load(dir); const p = multiProject();
    put(p, '.agent/reanchor.json', { language: 'english' });
    put(p, 'collab-self/.echo-mode', JSON.stringify({ 'kim-agent': 'mirror', '{agentId}': 'on' }));
    const multi = withEnv({ EG_PEER: 'kim' }, () => { const ctx = g.loadContext(p); return ctx && ctx.agentId === 'kim-agent' && g.markerLine(ctx, { label: 'echo', kind: 'echo-mode', path: '{boardDir}/.echo-mode', agent: '{agentId}' }) === 'echo: mirror'; });
    const s = tmp('hp-single-ag-'); put(s, '.agent/reanchor.json', { language: 'english' }); put(s, 'collab-self/.echo-mode', JSON.stringify({ '{agentId}': 'on' }));
    const single = withEnv({ EG_PEER: undefined }, () => { const ctx = g.loadContext(s); return ctx && ctx.agentId === null && g.markerLine(ctx, { label: 'echo', kind: 'echo-mode', path: '{boardDir}/.echo-mode', agent: '{agentId}' }) === 'echo: on'; });
    return multi && single;
  },
  charterFirst(dir) {
    const g = load(dir); const p = multiProject();
    put(p, '.agent/reanchor.json', { language: 'english', standingFrom: [{ file: 'AGENTS.md', keys: ['Tone', 'Pace'] }] });
    put(p, 'AGENTS.md', '# rules\n- **Tone**: formal everywhere.\n- **Pace**: steady.\n');
    put(p, '.agent/peers/kim/AGENTS.peer.md', '# kim\n- **Tone**: casual for kim.\n');
    const lines = withEnv({ EG_PEER: 'kim' }, () => g.derivedStanding(g.loadContext(p)));
    const other = withEnv({ EG_PEER: 'ana' }, () => g.derivedStanding(g.loadContext(p)));
    return lines.join('|') === 'Tone: casual for kim.|Pace: steady.' && other.join('|') === 'Tone: formal everywhere.|Pace: steady.';
  },
  missingResolverWarns(dir) {
    fs.rmSync(path.join(dir, 'peer-scope.cjs'));
    const p = multiProject();
    const r = spawnSync(process.execPath, [path.join(dir, 'reload-handoff.cjs')], { cwd: p, env: cleanEnv({ CLAUDE_PROJECT_DIR: p, EG_PEER: 'kim' }), encoding: 'utf8' });
    const warn = (r.stderr || '').split('\n').filter((l) => /peer-scope\.cjs could not be loaded/.test(l));
    return r.status === 0 && warn.length === 1 && r.stdout.includes(path.join(p, '.agent', 'common-card.md'));
  },
};

// ---- the shipped copies satisfy every rule ------------------------------------------------------------
const base = layout(null);
for (const [name, fn] of Object.entries(S)) {
  test('holds: ' + name, () => { const d = name === 'missingResolverWarns' ? layout(null) : base; assert.ok(fn(d), name); });
}

// ---- each mutant breaks the rule its scenario pins ------------------------------------------------------
const MUTANTS = [
  ['reload ignores HANDOFF_PATH', 'reanchor-guard.cjs', "if (purpose === 'reload' && env.HANDOFF_PATH)", 'if (false && env.HANDOFF_PATH)', 'singleOrders'],
  ['the guard\'s own card honors HANDOFF_PATH', 'reanchor-guard.cjs', "if (purpose === 'reload' && env.HANDOFF_PATH)", 'if (env.HANDOFF_PATH)', 'singleOrders'],
  ['watch: config list read before env', 'reanchor-guard.cjs', "let l = typeof e === 'string' && e.trim() ? cleanList(e.split(path.delimiter)) : [];\n      const wc = isObj(opt.watchCfg) ? opt.watchCfg : {};\n      if (!l.length) l = cleanList(wc.handoffPaths);", "const wc = isObj(opt.watchCfg) ? opt.watchCfg : {};\n      let l = cleanList(wc.handoffPaths);\n      if (!l.length && typeof e === 'string' && e.trim()) l = cleanList(e.split(path.delimiter));", 'singleOrders'],
  ['watch: the single-path key skipped', 'reanchor-guard.cjs', 'if (!l.length) l = cleanList(wc.handoffPath);', '', 'singleOrders'],
  ['multi: default is the common card', 'reanchor-guard.cjs', "    const { multi, ps } = peerMode(proj);\n    if (multi) {", "    const { multi, ps } = peerMode(proj);\n    if (false) {", 'multiPeerCard'],
  ['multi: config read from the common file', 'reanchor-guard.cjs', "  if (pm.multi) {\n    try { const r = pm.ps.resolve(proj, 'reanchor', { env });", "  if (false) {\n    try { const r = pm.ps.resolve(proj, 'reanchor', { env });", 'multiCommonLocationIgnored'],
  ['explicit REANCHOR_CONFIG merged with the peer layer', 'reanchor-guard.cjs', 'const pm = env && env.REANCHOR_CONFIG ? { multi: false } : peerMode(proj);', 'const pm = peerMode(proj);', 'explicitConfigNotMerged'],
  ['reload: no first-line warning for an unnamed checkout', 'reload-handoff.cjs', '  if (target.unclaimed) {', '  if (false) {', 'unclaimedReloadSaysSoFirst'],
  ['reload: its own copy of the order instead of the shared one', 'reload-handoff.cjs', "  if (g && typeof g.handoffPaths === 'function') {", '  if (false) {', 'claimedReloadHasNoWarning'],
  ['snapshot root from the cwd', 'pre-compact-snapshot.cjs', 'process.env.WORKSPACE_ROOT || process.env.CLAUDE_PROJECT_DIR || process.cwd()', 'process.env.WORKSPACE_ROOT || process.cwd()', 'snapshotFollowsProjectDir'],
  ['snapshot card from its own rule (not the reload\'s)', 'pre-compact-snapshot.cjs', "    if (g && typeof g.handoffPaths === 'function') {", '    if (false) {', 'snapshotAndReloadOneFile'],
  ['{agentId} not substituted', 'reanchor-guard.cjs', "(m.agent && withAgentId(ctx, m.agent))", 'm.agent', 'agentIdPlaceholder'],
  ['charter read after the common document', 'reanchor-guard.cjs', 'const hit = own.find(starts) || lines.find(starts);', 'const hit = lines.find(starts) || own.find(starts);', 'charterFirst'],
  ['missing resolver downgrades silently', 'reanchor-guard.cjs', "    if (hasRegistrations(proj)) warnOnce('missing',", "    if (false) warnOnce('missing',", 'missingResolverWarns'],
];
for (const [label, file, from, to, scen] of MUTANTS) {
  test('mutant fails: ' + label, () => {
    const d = layout({ file, from, to });
    let held;
    try { held = S[scen](d); } catch { held = false; }
    assert.strictEqual(held, false, 'the mutant still satisfies ' + scen + ' — the scenario does not pin this rule');
  });
}
