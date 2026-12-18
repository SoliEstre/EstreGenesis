#!/usr/bin/env node
'use strict';
/**
 * peer-scope.cjs — peer-scoped settings for an agent-docs repository that several people share.
 *
 * One person's toggles, charter and handoff card must not become another person's. A registered peer gets a
 * folder of key-level overrides over the common default; an unregistered repository behaves exactly as before.
 * Zero dependencies (node built-ins only) so a plugin can ship it as a byte-identical copy.
 *
 * Layout (relative to the agent-docs repository root — orthogonal to multi-project residency):
 *   .agent/<name>.json                       common default (tracked)
 *   .agent/<unit>/<name>.json                unit common default (a residency unit that carries one)
 *   .agent/peer.local.json                   «who am I» in this checkout (ignored) — {"peer": "<name>"}
 *   .agent/peers/<peer>/peer.json            registration (tracked) — {"peer", "agentId"?, "since"?}
 *   .agent/peers/<peer>/<name>.json          key-level override (tracked)
 *   .agent/peers/<peer>/<unit>/<name>.json   unit override
 *   .agent/peers/<peer>/<state-file>         peer state (tracked or ignored per SURFACES[].tracked)
 *   .agent/peers/.unclaimed/<key>/...        holding area for a checkout with no usable peer name (ignored)
 *
 * Mode: MULTI iff at least one .agent/peers/<dir>/peer.json exists; otherwise SINGLE. A stray or empty
 *       .agent/peers/ does not flip the mode (lint warns).
 * Name: .agent/peer.local.json first; EG_PEER env only when there is no file. Both present and different = ambiguous
 *       (a long-lived process holds the env of its start; the file is what this checkout says now).
 *
 * Resolution by surface class:
 *   key      SINGLE: the common file verbatim. MULTI: peer key over common key; metadata keys are not merged;
 *            null in the peer layer = inherit; stateKeys, locationKeys and identityKeys are never read from
 *            the common layer (a common location would point every peer at one file; a common identity would
 *            make every peer filter as someone else). identityFrom fills an identity key from peer.json.
 *   owned    SINGLE: the common file. MULTI: the peer's file only — never falls through to common.
 *   state    SINGLE: the common path. MULTI: under the peer, or the holding area. peerPath() never throws.
 *   flag     presence toggle, located like state.
 * Corruption is loud: a peer layer that exists but does not parse throws PEER_LAYER_CORRUPT; it never reads as absent.
 *
 * CLI: get <surface> [--unit U] · where <surface> [--common] · state <surface> · lint · surfaces · ignores · --selftest
 *      (all take --root DIR, default cwd)
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const RESERVED = new Set(['common', 'default', 'defaults', 'shared', 'all', 'peers', 'workertables', 'unclaimed']);
const RESERVED_UNITS = new Set(['peers', 'workertables']);
const META = new Set(['since', 'note', 'onAt', 'asOf', '_note', '$schema', '$comment']);
const CASE_FOLD = process.platform !== 'linux';

/**
 * Surface registry — the single list consumers, checks and ignore rules derive from.
 *   key    stateKeys     written by/for one peer; never read from common in MULTI
 *          locationKeys  point at a state file; never read from common in MULTI, lint FAILs one left there
 *          identityKeys  name this agent; never read from common in MULTI, lint FAILs one left there
 *          identityFrom  { key: peer.json field } — fill an absent identity key from the registration
 *          aliases       { old: canonical } — normalized in MULTI only
 *   owned  whole file belongs to one peer
 *   state  runtime file; tracked:true travels with the repo, tracked:false is ignored
 *   flag   presence toggle; located like state
 */
const SURFACES = {
  subscaler: { path: '.agent/subscaler.json', cls: 'key', aliases: { pair: 'family' } },
  superscalar: { path: '.agent/superscalar.json', cls: 'key', stateKeys: ['autoDemotedFrom'] },
  speculation: { path: '.agent/speculation.json', cls: 'key', stateKeys: ['autoDemotedFrom'] },
  ooo: { path: '.agent/ooo.json', cls: 'key' },
  'context-caching': { path: '.agent/context-caching.json', cls: 'key' },
  'context-watch': { path: '.agent/context-watch.json', cls: 'key', locationKeys: ['handoffPath', 'handoffPaths'] },
  reanchor: { path: '.agent/reanchor.json', cls: 'key', locationKeys: ['handoff'] },
  'inbox-watch': { path: '.agent/inbox-watch.json', cls: 'key', identityKeys: ['selfAgentId', 'channels'], identityFrom: { selfAgentId: 'agentId' } },
  'idle-rewake': { path: '.agent/idle-rewake.json', cls: 'key' },
  'hyperbrief-profile': { path: '.hyperbrief/profile.json', cls: 'key' },
  'hyperbrief-config': { path: '.hyperbrief/config.json', cls: 'key' },
  corporate: { path: '.agent/corporate.json', cls: 'owned' },
  'peer-charter': { path: '.agent/AGENTS.peer.md', cls: 'owned' },
  'compact-handoff': { path: '.agent/compact-handoff.md', cls: 'state', tracked: true },
  'command-manifest-last': { path: '.agent/command-manifest-last.json', cls: 'state', tracked: true },
  'activity-stream': { path: '.agent/activity-stream.on', cls: 'flag', tracked: false },
};
/** Per-session state folders. Already isolated by session id inside a checkout, so they are not peer surfaces —
 *  but they must stay out of version control, and that rule is derived from here like every other ignore. */
const SESSION_STATE_DIRS = ['.agent/.context-watch-state/', '.agent/.idle-rewake-state/', '.agent/.reanchor-state/', '.agent/.inbox-watch-state/'];

function err(code, msg) { const e = new Error(code + ': ' + msg); e.code = code; return e; }
/** absent → null · present but unparsable → throw (a conflicted or corrupt layer never reads as absent). */
function readLayer(file) {
  let txt; try { txt = fs.readFileSync(file, 'utf8'); } catch (_) { return null; }
  try { return JSON.parse(txt); } catch (e) { throw err('PEER_LAYER_CORRUPT', file + ' — ' + e.message); }
}
function readJsonLoose(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; } }
function readText(file) { try { return fs.readFileSync(file, 'utf8'); } catch (_) { return null; } }
function peersDir(root) { return path.join(root, '.agent', 'peers'); }
function validName(n) { return typeof n === 'string' && NAME_RE.test(n) && !RESERVED.has(n); }

function registrations(root) {
  let ents = []; try { ents = fs.readdirSync(peersDir(root), { withFileTypes: true }); } catch (_) { return []; }
  return ents.filter((d) => d.isDirectory() && !d.name.startsWith('.') && fs.existsSync(path.join(peersDir(root), d.name, 'peer.json'))).map((d) => d.name);
}
function mode(root) { return registrations(root).length ? 'multi' : 'single'; }

function peerName(root, env) {
  env = env || process.env;
  const j = readJsonLoose(path.join(root, '.agent', 'peer.local.json'));
  const file = j && typeof j.peer === 'string' ? j.peer : null;
  const ev = env.EG_PEER || null;
  if (file && ev && file !== ev) return { name: file, src: 'peer.local.json', ambiguous: ev };
  if (file) return { name: file, src: 'peer.local.json' };
  if (ev) return { name: ev, src: 'env' };
  return { name: null, src: 'none' };
}
function who(root, opts) { return opts.peer !== undefined ? { name: opts.peer, src: 'arg' } : peerName(root, opts.env); }

function surf(name) {
  const s = SURFACES[name];
  if (!s) throw err('SURFACE_UNKNOWN', name + ' — add it to SURFACES (the registry is what the checks derive from)');
  return s;
}
function unitCheck(unit) { if (unit && (RESERVED_UNITS.has(unit) || !NAME_RE.test(unit))) throw err('UNIT_INVALID', unit); }
function relOf(s) { return s.path.startsWith('.agent/') ? s.path.slice(7) : s.path; }   // .hyperbrief/x.json keeps its folder under the peer
function commonFile(root, s, unit) { unitCheck(unit); return unit ? path.join(root, '.agent', unit, path.basename(s.path)) : path.join(root, s.path); }
function peerFile(root, s, peer, unit) {
  const rel = relOf(s);
  return unit ? path.join(peersDir(root), peer, unit, path.basename(rel)) : path.join(peersDir(root), peer, rel);
}

function normalize(s, obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj;
  const al = s.aliases || {}; const out = {};
  for (const [k, v] of Object.entries(obj)) { const c = al[k]; if (c) { if (!(c in obj)) out[c] = v; } else out[k] = v; }
  return out;
}
function settingsOnly(obj) { const o = {}; for (const [k, v] of Object.entries(obj || {})) if (!META.has(k)) o[k] = v; return o; }
function perPeerKeys(s) { return (s.stateKeys || []).concat(s.locationKeys || [], s.identityKeys || []); }

function assertRegistered(root, name) {
  const idFile = path.join(peersDir(root), name, 'peer.json');
  if (!fs.existsSync(idFile)) throw err('PEER_UNREGISTERED', '.agent/peers/' + name + '/peer.json missing — run /eg-peer join');
  const id = readLayer(idFile);   // a conflicted registration → PEER_LAYER_CORRUPT
  if (!id || id.peer !== name) throw err('PEER_REGISTRATION_MISMATCH', 'peers/' + name + '/peer.json says peer=' + (id && id.peer));
  return id;
}

function resolve(root, name, opts) {
  opts = opts || {};
  const s = surf(name);
  if (s.cls === 'state' || s.cls === 'flag') throw err('SURFACE_IS_STATE', name + ' — use peerPath()');
  const m = mode(root);
  const cFile = commonFile(root, s, opts.unit);
  const text = !/\.json$/i.test(s.path);   // a text surface (a charter) is returned as text, never parsed
  if (m === 'single') { const raw = text ? readText(cFile) : readJsonLoose(cFile); return { mode: m, peer: null, value: raw, provenance: null }; }
  const w = who(root, opts);
  if (w.name != null && !validName(w.name)) throw err('PEER_INVALID', String(w.name) + ' (' + w.src + ')');   // reads refuse too
  const pFile = w.name ? peerFile(root, s, w.name, opts.unit) : null;
  const pRaw = pFile ? (text ? readText(pFile) : readLayer(pFile)) : null;                                       // corrupt JSON → throws
  if (s.cls === 'owned') return { mode: m, peer: w.name, value: pRaw, provenance: pRaw ? 'peer:' + w.name : null, unclaimed: !w.name };
  const common = settingsOnly(normalize(s, readLayer(cFile)));
  const commonPresent = fs.existsSync(cFile);
  for (const k of perPeerKeys(s)) delete common[k];   // never inherited in MULTI
  const value = commonPresent || pRaw ? Object.assign({}, common) : null;
  const provenance = {};
  for (const k of Object.keys(common)) provenance[k] = 'common';
  if (pRaw) for (const [k, v] of Object.entries(settingsOnly(normalize(s, pRaw)))) {
    if (v === null || v === undefined) continue;   // null = «no opinion, inherit» — the same meaning as Corporate's merge
    value[k] = v; provenance[k] = 'peer:' + w.name;
  }
  let val = value;
  if (s.identityFrom && w.name && !w.ambiguous) {   // only a registered, unambiguous name lends its identity
    let id = null; try { id = assertRegistered(root, w.name); } catch (_) { id = null; }
    if (id) for (const [k, field] of Object.entries(s.identityFrom)) {
      if (val && k in val) continue;
      if (typeof id[field] === 'string' && id[field]) { val = val || {}; val[k] = id[field]; provenance[k] = 'peer.json'; }
    }
  }
  return { mode: m, peer: w.name, peerSrc: w.src, value: val, provenance, unclaimed: !w.name, ambiguous: w.ambiguous || null };
}

function writeTarget(root, name, opts) {
  opts = opts || {};
  const s = surf(name);
  if (mode(root) === 'single' || opts.common) {
    if (opts.common && s.cls === 'owned' && mode(root) === 'multi') throw err('SURFACE_OWNED', name + ' has no common layer in a multi-peer repo');
    return commonFile(root, s, opts.unit);
  }
  const w = who(root, opts);
  if (!w.name) throw err('PEER_UNKNOWN', 'multi-peer repo and no peer name (.agent/peer.local.json); refusing to write the common default');
  if (w.ambiguous) throw err('PEER_AMBIGUOUS', 'peer.local.json says ' + w.name + ', EG_PEER says ' + w.ambiguous);
  if (!validName(w.name)) throw err('PEER_INVALID', w.name);
  assertRegistered(root, w.name);
  return peerFile(root, s, w.name, opts.unit);
}

/** The holding-area key: host plus a hash of this checkout's absolute path, so a holding area stays attributable
 *  to its checkout even if it is collected elsewhere (a backup, a move, a sidecar conversion). */
function checkoutKey(root, host) {
  const h = String(host || os.hostname() || 'host').toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 40) || 'host';
  let abs = path.resolve(root).split(path.sep).join('/');
  if (CASE_FOLD) abs = abs.toLowerCase();
  return h + '-' + crypto.createHash('sha256').update(abs).digest('hex').slice(0, 8);
}

/** Never throws — a hook must not lose the snapshot. Returns where to read/write and whether it is the holding area. */
function peerPath(root, name, opts) {
  opts = opts || {};
  const s = surf(name);
  const base = commonFile(root, s, opts.unit);
  if (mode(root) === 'single') return { path: base, unclaimed: false };
  const w = who(root, opts);
  let reason = null;
  if (!w.name) reason = 'no peer name';
  else if (w.ambiguous) reason = 'peer name ambiguous (file ' + w.name + ' vs env ' + w.ambiguous + ')';
  else if (!validName(w.name)) reason = 'invalid peer name ' + w.name;
  else { try { assertRegistered(root, w.name); } catch (e) { reason = e.code; } }
  if (!reason) return { path: peerFile(root, s, w.name, opts.unit), unclaimed: false };
  return { path: path.join(peersDir(root), '.unclaimed', checkoutKey(root, opts.host), relOf(s)), unclaimed: true, reason };
}

function initPeer(root, name, extra) {
  if (!validName(name)) throw err('PEER_INVALID', name);
  const dir = path.join(peersDir(root), name); const idFile = path.join(dir, 'peer.json');
  if (fs.existsSync(idFile)) throw err('PEER_EXISTS', name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(idFile, JSON.stringify(Object.assign({ peer: name }, extra || {}), null, 2) + '\n');   // identity only: reference, not copy
  return dir;
}

/** Leave: the registration goes; with none left the repo is SINGLE again by construction. */
function leavePeer(root, name) {
  if (!validName(name)) throw err('PEER_INVALID', name);
  fs.rmSync(path.join(peersDir(root), name), { recursive: true, force: true });
  return mode(root);
}

/** Collapse: exactly one peer left → its key overrides fold into common, owned/state files move to common paths. */
function collapse(root) {
  const regs = registrations(root);
  if (regs.length !== 1) throw err('COLLAPSE_NEEDS_ONE', 'registered peers: ' + regs.join(','));
  const p = regs[0];
  for (const s of Object.values(SURFACES)) {
    const pf = peerFile(root, s, p); if (!fs.existsSync(pf)) continue;
    const cf = commonFile(root, s);
    fs.mkdirSync(path.dirname(cf), { recursive: true });
    if (s.cls === 'key') { const merged = Object.assign({}, readLayer(cf) || {}); for (const [k, v] of Object.entries(readLayer(pf) || {})) if (v !== null && !META.has(k)) merged[k] = v; fs.writeFileSync(cf, JSON.stringify(merged, null, 2) + '\n'); }
    else fs.copyFileSync(pf, cf);
  }
  fs.rmSync(path.join(peersDir(root), p), { recursive: true, force: true });
  return mode(root);
}

/** Ignore patterns the registry requires — derived, never listed by hand. */
function requiredIgnores() {
  const out = ['.agent/peer.local.json', '.agent/peers/.unclaimed/'].concat(SESSION_STATE_DIRS);
  for (const s of Object.values(SURFACES)) if ((s.cls === 'state' || s.cls === 'flag') && s.tracked === false) out.push(s.path, '.agent/peers/*/' + relOf(s));
  return out;
}

function lint(root, opts) {
  opts = opts || {};
  const out = []; const add = (level, msg) => out.push({ level, msg });
  const m = mode(root);
  if (m === 'single') {
    if (fs.existsSync(peersDir(root))) add('warn', '.agent/peers/ exists but holds no peer.json — still single-peer; remove the folder or register a peer');
    else add('info', 'single-peer — nothing to check');
    return out;
  }
  const me = peerName(root, opts.env);
  let dirs = []; try { dirs = fs.readdirSync(peersDir(root), { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name); } catch (_) { /* reported by mode */ }
  const agentIds = {};
  for (const n of dirs) {
    if (!validName(n)) add('fail', 'invalid peer folder name: ' + n);
    let id; try { id = readLayer(path.join(peersDir(root), n, 'peer.json')); } catch (e) { add('fail', e.message); continue; }
    if (!id) { add('fail', 'peers/' + n + '/peer.json missing — an unregistered peer folder is a claim nobody owns'); continue; }
    if (id.peer !== n) add('fail', 'peers/' + n + '/peer.json says peer=' + id.peer);
    if (id.agentId) { if (agentIds[id.agentId]) add('fail', 'agentId ' + id.agentId + ' claimed by ' + agentIds[id.agentId] + ' and ' + n); agentIds[id.agentId] = n; }
    if (fs.existsSync(path.join(peersDir(root), n, 'source-map.md'))) add('fail', 'peers/' + n + '/source-map.md — a layout marker inside a peer folder would be read as a sidecar marker; layout is repository-wide');
    for (const s of Object.values(SURFACES)) {
      if (s.cls !== 'key') continue;
      let p, c; try { p = readLayer(peerFile(root, s, n)); } catch (e) { add('fail', e.message); continue; }
      try { c = readLayer(commonFile(root, s)); } catch (e) { add('fail', e.message); continue; }
      if (!p || !c) continue;
      const cc = settingsOnly(normalize(s, c)); const pp = settingsOnly(normalize(s, p));
      for (const k of Object.keys(pp)) if (k in cc && JSON.stringify(cc[k]) === JSON.stringify(pp[k])) add('warn', `peers/${n}/${path.basename(s.path)}: "${k}" equals the common default — a copy, not an override`);
    }
  }
  for (const s of Object.values(SURFACES)) {
    let c = null;
    if (/\.json$/i.test(s.path)) { try { c = readLayer(commonFile(root, s)); } catch (e) { add('fail', e.message); continue; } }   // a text surface is not parsed
    if (c && typeof c === 'object') for (const k of perPeerKeys(s)) if (k in c) add('fail', `${s.path}: "${k}" is per-peer state, location or identity and is ignored in a multi-peer repo — move it to a peer file`);
    if (s.cls === 'owned' && fs.existsSync(commonFile(root, s))) add('warn', `${s.path}: owned surface still at the common path — no peer inherits it in a multi-peer repo`);
  }
  if (me.ambiguous) add('fail', 'peer name ambiguous: peer.local.json=' + me.name + ' EG_PEER=' + me.ambiguous);
  if (!me.name) add('warn', 'this checkout has no peer name — reads fall back to common, toggle writes refuse, state goes to .agent/peers/.unclaimed/');
  else if (!validName(me.name)) add('fail', 'invalid local peer name ' + me.name);
  else if (!dirs.includes(me.name)) add('fail', 'peer name "' + me.name + '" (' + me.src + ') has no .agent/peers/' + me.name + '/peer.json');
  const gi = (() => { try { return fs.readFileSync(path.join(root, '.gitignore'), 'utf8'); } catch (_) { return ''; } })();
  const lines = gi.split(/\r?\n/).map((l) => l.trim());
  for (const pat of requiredIgnores()) if (!lines.includes(pat)) add('fail', '.gitignore lacks ' + pat);
  return out;
}

// ── self-test ─────────────────────────────────────────────────────────────────────────────────────
function selftest() {
  const fails = []; let n = 0;
  const ok = (m) => { n++; console.log('  ok   ' + m); };
  const bad = (m) => { n++; fails.push(m); console.log('  FAIL ' + m); };
  const expect = (cond, m, detail) => (cond ? ok(m) : bad(m + (detail ? ' — ' + detail : '')));
  const code = (fn) => { try { fn(); return null; } catch (e) { return e.code || e.message; } };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-scope-'));
  const mk = (rel, obj) => { const p = path.join(tmp, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof obj === 'string' ? obj : JSON.stringify(obj)); };
  const J = JSON.stringify; const noEnv = {};

  console.log('[A] identity — no registration means the common file verbatim');
  const legacy = { on: true, pair: 'anthropic', since: '2026-07-19' };
  mk('.agent/subscaler.json', legacy);
  mk('.agent/context-watch.json', { window: 1000000, handoffPath: '.agent/compact-handoff.md', handoffPaths: ['.agent/a.md'] });
  mk('.agent/reanchor.json', { cooldown: 10, handoff: '.agent/compact-handoff.md' });
  mk('.agent/inbox-watch.json', { selfAgentId: 'someone-else', channels: ['x'], pollMs: 3000 });
  expect(J(resolve(tmp, 'subscaler', { env: noEnv }).value) === J(legacy), 'single: value is the raw file (aliases untouched)');
  expect(J(resolve(tmp, 'inbox-watch', { env: noEnv }).value) === J({ selfAgentId: 'someone-else', channels: ['x'], pollMs: 3000 }), 'single: identity keys read as written');
  expect(writeTarget(tmp, 'subscaler', { env: noEnv }) === path.join(tmp, '.agent', 'subscaler.json'), 'single: write goes to the common file');
  expect(peerPath(tmp, 'compact-handoff', { env: noEnv }).path === path.join(tmp, '.agent', 'compact-handoff.md'), 'single: state at today\'s path');
  expect(peerPath(tmp, 'activity-stream', { env: noEnv }).path === path.join(tmp, '.agent', 'activity-stream.on'), 'single: flag at today\'s path');
  fs.mkdirSync(path.join(tmp, '.agent', 'peers'), { recursive: true });
  expect(mode(tmp) === 'single', 'an empty .agent/peers/ does NOT flip the mode (registration decides, not a stray folder)');

  console.log('[B] multi merge — key level, aliases, metadata, null');
  mk('.agent/peers/ana/peer.json', { peer: 'ana', agentId: 'ana-agent' });
  mk('.agent/peers/ana/subscaler.json', { effort: 'medium', family: null, since: '2026-09-24' });
  mk('.agent/peers/kim/peer.json', { peer: 'kim', agentId: 'kim-agent' });
  mk('.agent/peers/kim/subscaler.json', { family: 'openai' });
  const b = resolve(tmp, 'subscaler', { env: { EG_PEER: 'ana' } });
  expect(b.mode === 'multi' && b.value.on === true && b.value.effort === 'medium', 'ana: on from common, effort from peer', J(b.value));
  expect(b.value.family === 'anthropic' && b.provenance.family === 'common', 'null in the peer layer = inherit', J(b.value));
  expect(!('pair' in b.value) && !('since' in b.value), 'alias normalized, metadata not merged');
  expect(resolve(tmp, 'subscaler', { env: { EG_PEER: 'kim' } }).value.family === 'openai', 'kim: family overridden');

  console.log('[C] off is an explicit value, not a deletion');
  mk('.agent/peers/kim/subscaler.json', { on: false });
  expect(resolve(tmp, 'subscaler', { env: { EG_PEER: 'kim' } }).value.on === false, 'explicit {"on": false} beats common on:true');
  fs.rmSync(path.join(tmp, '.agent/peers/kim/subscaler.json'));
  expect(resolve(tmp, 'subscaler', { env: { EG_PEER: 'kim' } }).value.on === true, 'deleting the peer file re-inherits common (MULTI off is a value, not a delete)');

  console.log('[D] write routing');
  expect(writeTarget(tmp, 'subscaler', { env: { EG_PEER: 'ana' } }) === path.join(tmp, '.agent', 'peers', 'ana', 'subscaler.json'), 'ana\'s write lands in peers/ana/');
  expect(code(() => writeTarget(tmp, 'subscaler', { env: noEnv })) === 'PEER_UNKNOWN', 'unnamed write refused');
  expect(code(() => writeTarget(tmp, 'subscaler', { env: { EG_PEER: 'lee' } })) === 'PEER_UNREGISTERED', 'unregistered name refused');
  mk('.agent/peers/lee/peer.json', '<<<<<<< HEAD\n{"peer":"lee"}\n=======\n{"peer":"lee","agentId":"b"}\n>>>>>>> x\n');
  expect(code(() => writeTarget(tmp, 'subscaler', { env: { EG_PEER: 'lee' } })) === 'PEER_LAYER_CORRUPT', 'conflicted peer.json refuses writes');
  mk('.agent/peers/lee/peer.json', { peer: 'kim' });
  expect(code(() => writeTarget(tmp, 'subscaler', { env: { EG_PEER: 'lee' } })) === 'PEER_REGISTRATION_MISMATCH', 'a peer.json naming someone else refuses writes');
  fs.rmSync(path.join(tmp, '.agent/peers/lee'), { recursive: true });
  expect(writeTarget(tmp, 'subscaler', { env: noEnv, common: true }) === path.join(tmp, '.agent', 'subscaler.json'), '--common is the named way to change the team default');

  console.log('[E] name source — file first, env only without a file');
  mk('.agent/peer.local.json', { peer: 'ana' });
  expect(peerName(tmp, { EG_PEER: 'kim' }).name === 'ana', 'peer.local.json beats a (possibly stale) EG_PEER');
  expect(code(() => writeTarget(tmp, 'subscaler', { env: { EG_PEER: 'kim' } })) === 'PEER_AMBIGUOUS', 'file and env disagree → writes refuse');
  fs.rmSync(path.join(tmp, '.agent/peer.local.json'));
  expect(code(() => resolve(tmp, 'subscaler', { env: { EG_PEER: 'Kim' } })) === 'PEER_INVALID', 'an invalid name is refused on READ too (no silent common)');

  console.log('[F] corruption is loud');
  mk('.agent/peers/kim/subscaler.json', '<<<<<<< HEAD\n{"on": false}\n=======\n{"on": true}\n>>>>>>> x\n');
  expect(code(() => resolve(tmp, 'subscaler', { env: { EG_PEER: 'kim' } })) === 'PEER_LAYER_CORRUPT', 'a conflicted peer override throws instead of reading as absent');
  expect(lint(tmp, { env: { EG_PEER: 'ana' } }).some((x) => x.level === 'fail' && /PEER_LAYER_CORRUPT/.test(x.msg)), 'lint FAILs a corrupt peer layer');
  fs.rmSync(path.join(tmp, '.agent/peers/kim/subscaler.json'));

  console.log('[G] state, location and identity keys');
  const sk = peerPath(tmp, 'compact-handoff', { env: { EG_PEER: 'kim' } });
  const ss = peerPath(tmp, 'compact-handoff', { env: { EG_PEER: 'ana' } });
  expect(sk.path === path.join(tmp, '.agent', 'peers', 'kim', 'compact-handoff.md') && !sk.unclaimed, 'state follows the peer');
  expect(sk.path !== ss.path, 'two peers never share a state path');
  const su = peerPath(tmp, 'compact-handoff', { env: noEnv, host: 'PC-B' });
  const suDir = path.basename(path.dirname(su.path));
  expect(su.unclaimed && path.dirname(path.dirname(su.path)) === path.join(tmp, '.agent', 'peers', '.unclaimed') && /^pc-b-[0-9a-f]{8}$/.test(suDir) && path.basename(su.path) === 'compact-handoff.md', 'unnamed checkout: holding area <host>-<hash8>, never the common path, never a throw', J(su));
  const cw = resolve(tmp, 'context-watch', { env: { EG_PEER: 'kim' } });
  expect(cw.value.window === 1000000 && !('handoffPath' in cw.value) && !('handoffPaths' in cw.value), 'common handoffPath/handoffPaths are NOT inherited in MULTI (location keys)', J(cw.value));
  const ra = resolve(tmp, 'reanchor', { env: { EG_PEER: 'kim' } });
  expect(ra.value.cooldown === 10 && !('handoff' in ra.value), 'common reanchor handoff is NOT inherited in MULTI', J(ra.value));
  const iw = resolve(tmp, 'inbox-watch', { env: { EG_PEER: 'kim' } });
  expect(iw.value.pollMs === 3000 && iw.value.selfAgentId === 'kim-agent' && iw.provenance.selfAgentId === 'peer.json' && !('channels' in iw.value), 'identity keys: common selfAgentId/channels not read; selfAgentId filled from peer.json', J(iw.value));
  mk('.agent/peers/kim/inbox-watch.json', { selfAgentId: 'kim-other', channels: ['k'] });
  const iw2 = resolve(tmp, 'inbox-watch', { env: { EG_PEER: 'kim' } });
  expect(iw2.value.selfAgentId === 'kim-other' && J(iw2.value.channels) === J(['k']), 'a peer\'s own identity keys win over the registration fill', J(iw2.value));
  fs.rmSync(path.join(tmp, '.agent/peers/kim/inbox-watch.json'));
  expect(!('selfAgentId' in (resolve(tmp, 'inbox-watch', { env: noEnv }).value || {})), 'unnamed checkout: no identity filled from anyone');
  mk('.agent/peer.local.json', { peer: 'ana' });
  expect(!('selfAgentId' in (resolve(tmp, 'inbox-watch', { env: { EG_PEER: 'kim' } }).value || {})), 'ambiguous name (file ana, env kim): no identity lent — acting as the wrong agent is worse than acting as none');
  fs.rmSync(path.join(tmp, '.agent/peer.local.json'));
  const L0 = lint(tmp, { env: { EG_PEER: 'ana' } });
  expect(L0.some((x) => x.level === 'fail' && /handoffPath/.test(x.msg)), 'lint FAILs a location key left in the common layer');
  expect(L0.some((x) => x.level === 'fail' && /inbox-watch\.json: "selfAgentId"/.test(x.msg)), 'lint FAILs an identity key left in the common layer');
  mk('.agent/superscalar.json', { mode: 'always', autoDemotedFrom: 'always' });
  expect(!('autoDemotedFrom' in resolve(tmp, 'superscalar', { env: { EG_PEER: 'kim' } }).value), 'a common auto-demotion record never demotes another peer');

  console.log('[H] owned surfaces never fall through');
  mk('.agent/corporate.json', { org: { name: 'x' }, hosts: [{ binaries: 'C:/a' }] });
  expect(resolve(tmp, 'corporate', { env: { EG_PEER: 'kim' } }).value === null, 'kim does not inherit someone else\'s organization');
  expect(code(() => writeTarget(tmp, 'corporate', { env: noEnv, common: true })) === 'SURFACE_OWNED', 'an owned surface has no --common write in MULTI');
  mk('.agent/AGENTS.peer.md', '# common charter\n- **Language**: en\n');
  mk('.agent/peers/kim/AGENTS.peer.md', '# kim\n- **Language**: ko\n');
  const ch = resolve(tmp, 'peer-charter', { env: { EG_PEER: 'kim' } });
  expect(ch.value === '# kim\n- **Language**: ko\n' && ch.provenance === 'peer:kim', 'a text surface (charter) resolves as text, not parsed as JSON', J(ch));
  expect(resolve(tmp, 'peer-charter', { env: { EG_PEER: 'ana' } }).value === null, 'a peer without a charter gets none — the common charter is not inherited');
  expect(!lint(tmp, { env: { EG_PEER: 'ana' } }).some((x) => x.level === 'fail' && /AGENTS\.peer\.md/.test(x.msg)), 'lint does not parse a text surface as JSON (no false corruption)');
  fs.rmSync(path.join(tmp, '.agent/AGENTS.peer.md'));
  fs.rmSync(path.join(tmp, '.agent/peers/kim/AGENTS.peer.md'));

  console.log('[I] bootstrap is reference, not copy');
  mk('.agent/subscaler.json', { on: true, family: 'anthropic', effort: 'high' });
  initPeer(tmp, 'park', { agentId: 'park-agent' });
  expect(fs.readdirSync(path.join(tmp, '.agent', 'peers', 'park')).join(',') === 'peer.json', 'init writes the registration only');
  mk('.agent/subscaler.json', { on: true, family: 'anthropic', effort: 'low' });
  expect(resolve(tmp, 'subscaler', { env: { EG_PEER: 'park' } }).value.effort === 'low', 'a fresh peer sees the updated common default');
  expect(code(() => initPeer(tmp, 'park')) === 'PEER_EXISTS', 're-init refused');
  expect(code(() => initPeer(tmp, 'unclaimed')) === 'PEER_INVALID', 'reserved name refused');

  console.log('[J] lint');
  mk('.agent/peers/kim/superscalar.json', { mode: 'always' });
  fs.mkdirSync(path.join(tmp, '.agent', 'peers', 'ghost'), { recursive: true });
  mk('.agent/peers/ana/source-map.md', '# not here');
  const L = lint(tmp, { env: { EG_PEER: 'ana' } });
  expect(L.some((x) => x.level === 'warn' && /kim\/superscalar\.json: "mode" equals/.test(x.msg)), 'copy-of-default flagged');
  expect(L.some((x) => x.level === 'fail' && /ghost\/peer\.json missing/.test(x.msg)), 'orphan peer folder flagged');
  expect(L.some((x) => x.level === 'fail' && /ana\/source-map\.md/.test(x.msg)), 'a layout marker inside a peer folder flagged');
  expect(L.some((x) => x.level === 'fail' && x.msg === '.gitignore lacks .agent/peers/*/activity-stream.on'), 'derived per-peer flag ignore required');
  expect(L.some((x) => x.level === 'fail' && x.msg === '.gitignore lacks .agent/.reanchor-state/'), 'session-state folder ignore required');
  expect(lint(tmp, { env: { EG_PEER: 'nobody' } }).some((x) => x.level === 'fail' && /"nobody"/.test(x.msg)), 'unregistered local name flagged');
  fs.writeFileSync(path.join(tmp, '.gitignore'), requiredIgnores().join('\n') + '\n');
  expect(!lint(tmp, { env: { EG_PEER: 'ana' } }).some((x) => /\.gitignore lacks/.test(x.msg)), 'a .gitignore carrying the derived lines passes the ignore check');
  fs.rmSync(path.join(tmp, '.agent/peers/ana/source-map.md'));

  console.log('[K] unit scope (multi-project residency) — orthogonal axis');
  mk('.agent/fe/ooo.json', { mode: 'on' });
  mk('.agent/peers/kim/fe/ooo.json', { mode: 'off' });
  expect(resolve(tmp, 'ooo', { env: { EG_PEER: 'kim' }, unit: 'fe' }).value.mode === 'off', 'a peer override of a unit default lives under the peer');
  expect(code(() => resolve(tmp, 'ooo', { env: { EG_PEER: 'kim' }, unit: 'peers' })) === 'UNIT_INVALID', 'a unit may not be named "peers"');

  console.log('[L] isolation — every state and flag surface, two peers and two checkouts on one host');
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-scope-b-'));
  fs.mkdirSync(path.join(tmp2, '.agent', 'peers', 'x'), { recursive: true });
  fs.writeFileSync(path.join(tmp2, '.agent', 'peers', 'x', 'peer.json'), J({ peer: 'x' }));
  const k1 = checkoutKey(tmp, 'PC-A'), k2 = checkoutKey(tmp2, 'PC-A');
  expect(k1 !== k2 && k1.startsWith('pc-a-') && k2.startsWith('pc-a-'), 'two checkouts on one host get different holding-area keys', k1 + ' ' + k2);
  expect(checkoutKey(tmp, 'PC-A') === k1 && checkoutKey(tmp + path.sep, 'PC-A') === k1, 'the key is stable for one checkout');
  for (const [name, s] of Object.entries(SURFACES)) {
    if (s.cls !== 'state' && s.cls !== 'flag') continue;
    const ps = [peerPath(tmp, name, { env: { EG_PEER: 'kim' } }).path, peerPath(tmp, name, { env: { EG_PEER: 'ana' } }).path,
      peerPath(tmp, name, { env: noEnv, host: 'PC-A' }).path, peerPath(tmp2, name, { env: noEnv, host: 'PC-A' }).path];
    const common = [path.join(tmp, s.path), path.join(tmp2, s.path)];
    expect(new Set(ps).size === ps.length && !ps.some((p) => common.includes(p)), name + ': four locations, all distinct, none the common path');
  }
  fs.rmSync(tmp2, { recursive: true, force: true });

  console.log('[M] derived ignore rules');
  expect(J(requiredIgnores()) === J(['.agent/peer.local.json', '.agent/peers/.unclaimed/', '.agent/.context-watch-state/', '.agent/.idle-rewake-state/', '.agent/.reanchor-state/', '.agent/.inbox-watch-state/', '.agent/activity-stream.on', '.agent/peers/*/activity-stream.on']), 'the derived list is exactly the expected lines', J(requiredIgnores()));

  console.log('[N] leave / collapse');
  for (const p of ['ghost', 'park', 'kim']) leavePeer(tmp, p);
  expect(mode(tmp) === 'multi', 'one peer left → still multi');
  expect(collapse(tmp) === 'single' && resolve(tmp, 'subscaler', { env: noEnv }).value.effort === 'medium', 'collapse folds the last peer into common and returns to single');

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(fails.length ? `\nFAIL ${fails.length}/${n}` : `\nPASS ${n}/${n}`);
  return fails.length ? 1 : 0;
}

if (require.main === module) {
  const a = process.argv.slice(2);
  const opt = (f) => { const i = a.indexOf(f); return i >= 0 ? a[i + 1] : null; };
  const root = path.resolve(opt('--root') || process.cwd());
  if (a.includes('--selftest')) process.exit(selftest());
  const cmd = a[0];
  try {
    if (cmd === 'get') { const r = resolve(root, a[1], { unit: opt('--unit') || undefined }); console.log(JSON.stringify(r.value) + '  (' + r.mode + (r.peer ? ', peer=' + r.peer : '') + (r.unclaimed ? ', UNCLAIMED' : '') + ')'); }
    else if (cmd === 'where') console.log(writeTarget(root, a[1], { common: a.includes('--common') }));
    else if (cmd === 'state') { const r = peerPath(root, a[1]); if (r.unclaimed) console.error('!! peer-scope: ' + r.reason + ' — state goes to the holding area; run /eg-peer join'); console.log(r.path); }
    else if (cmd === 'lint') { const L = lint(root); for (const x of L) console.log(x.level.toUpperCase().padEnd(5) + ' ' + x.msg); process.exit(L.some((x) => x.level === 'fail') ? 1 : 0); }
    else if (cmd === 'surfaces') console.log(JSON.stringify(SURFACES, null, 1));
    else if (cmd === 'ignores') console.log(requiredIgnores().join('\n'));
    else { console.error('usage: get|where|state|lint|surfaces|ignores|--selftest  [--root DIR]'); process.exit(2); }
  } catch (e) { console.error(e.message); process.exit(2); }
}
module.exports = { SURFACES, SESSION_STATE_DIRS, mode, registrations, peerName, resolve, writeTarget, peerPath, checkoutKey, initPeer, leavePeer, collapse, lint, requiredIgnores, validName };
