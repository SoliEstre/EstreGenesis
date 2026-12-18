#!/usr/bin/env node
'use strict';
// inbox-watch-core.cjs — read-only inbox watcher core (Constellation §13.16.9 classifier · §13.16.10 cursor discipline).
//
// What it is: the shared engine behind `inbox-wait.cjs`. It watches the inbox channels this session owns, decides
//   which new lines are meaningful inbound, and produces at most one compact wake notice per batch. It never reads or
//   prints message values and never moves the pre-send probe's surfaced cursor — a wake notice is a pointer, not a read.
//
// Contract:
//   1. Not joined = silent. No config file → status "absent": no output, no files, no notes.
//   2. Read-only towards everything it does not own. The only files it writes are under
//      <project>/.agent/.inbox-watch-state/<session>/ . The probe's surfaced cursor files are read, never written.
//   3. One classifier: the pre-send-probe.cjs installed in this same folder, loaded with require() after its source
//      shows the require guard and the export (an older copy without them would run its main body on require).
//      No path from configuration or environment can name another classifier — such a config field is ignored and
//      reported, because a configurable path would be an arbitrary-code path. The watcher adds no rule of its own:
//      a line wakes it exactly when the probe's classifyMeaningful says the line is meaningful (de-duplication below
//      only suppresses lines it has already seen).
//   4. Own cursor per channel, by bytes: { byteOffset, size, ino, headHash, headLen, anchorHash, lineNo }.
//      The stream counts as the same file while the bytes it already consumed are unchanged (head hash + the hash of
//      the bytes just before byteOffset, and size >= byteOffset). Anything else — the file shrank, was truncated and
//      regrew past the old offset, or was replaced by a different file (ino change with different content) — is a new
//      stream: it is read again from its start, so lines written after a truncate are not missed. An ino change whose
//      content still carries the consumed prefix (an atomic rewrite) is the same stream and is not replayed. Line counts
//      are not identity: a truncate that regrows past the old line count looks like growth to a line counter.
//      A cursor loaded from the state file is checked field by field; a malformed one is dropped and that channel is
//      re-baselined at its end (one note) — lines that arrived before that re-arm do not wake the watcher (the probe's
//      surfaced cursor still shows them at turn end).
//   5. No replay of old lines. The watcher remembers the line-byte hashes of the last LINE_SEEN_MAX meaningful lines and
//      the msgIds of the last SEEN_MAX — from every scan, the first-arm baseline included. A new stream is read from
//      its start with a replay guard over its first <old byteOffset> bytes: a meaningful line in that range whose bytes
//      were seen before is skipped (a tail-preserving trim or an in-place rewrite carries old lines there, with or
//      without msgIds). A msgId seen before is skipped anywhere (relay re-delivery). Limits: a line older than the
//      remembered window, and a byte-identical repeat of a remembered line inside the guarded range, are not told apart;
//      a rewrite that puts new bytes in front of the old lines can push them past the guarded range, and the msgId-less
//      ones among them are then read as new (lines with a msgId stay de-duplicated).
//   6. Bounded reads: at most SCAN_CAP_BYTES (64 MiB) per channel per scan; the rest is read on the next scan. A file
//      already larger than the cap when first armed (or when re-read after rotation) is not classified: one notice,
//      then the watch starts at its end. A single line longer than the cap is stepped over unparsed (one note).
//   7. First arm with a backlog (lines after the probe's surfaced cursor, when the channel names that cursor file)
//      → one summary line per channel, not one line per message.
//   8. Wake budget: meaningful lines are gathered for coalesceMs (default 4000, measured on the caller's monotonic
//      clock) after the first one, then woken as one batch. At most wakeBudgetPerHour (default 12) batch wakes per
//      wall-clock hour; the next one becomes a single «budget spent» summary, and later inbound in that hour is held
//      (persisted) and delivered as one wake after the hour turns.
//   9. Output = channel label, line number, message name, sender, why (listed / addressed / ack-with-body) — never
//      values; names and senders pass the probe's redactSecrets, then a mask for other common token shapes (GitHub,
//      Slack, AWS, Google and Anthropic keys, long opaque hex/base64 runs), and have control characters replaced — plus one
//      command line (POSIX-quoted) that prints the full bodies (secrets masked) of the last wake. That command checks
//      each line's bytes against the hash recorded at wake time and prints no body for a line that changed.
//  10. Never throws to its caller: unreadable config or files, permission errors and a missing classifier become
//      status "error" / notes. A hook caller stays silent; the CLI reports on stderr.
//
// Configuration — <project>/.agent/inbox-watch.json, or the file named by opts.configFile / env INBOX_WATCH_CONFIG
//   (<project> = env CLAUDE_PROJECT_DIR, else the current directory; relative paths resolve against <project>):
//   {
//     "selfAgentId": "agent-a",                 // whose «addressed to me» branch the classifier runs (§13.16.9 union);
//                                               //   default env SELF_AGENT_ID, then CONSTELLATION_AGENT_ID
//     "channels": [                             // inbox files to watch (strings or objects)
//       { "inbox": "collab/inbox.log", "label": "hub",
//         "cursorFile": "collab/.last-surfaced-cursor",   // the probe's surfaced cursor — read only, for the first-arm backlog
//         "selfAgentId": "agent-a" }                      // per-channel override
//     ],
//     "coalesceMs": 4000,                       // 0..60000
//     "wakeBudgetPerHour": 12,                  // 1..3600
//     "agentSessions": ".agent-sessions.json",  // session registry (default: opts.agentSessions, env AGENT_SESSIONS_PATH,
//                                               //   then <project>/, then up to four folders above each configured inbox)
//     "guard": { "mode": "notice", "markers": ["my-waiter"] }  // read by watch-guard.cjs, not by this core
//   }
// Ownership (register-all, the probe's session routing): when the registry has workers, a channel is watched only by
//   the session that lists it in its `ownInboxes`; that session's other `ownInboxes` are watched as well. An unregistered
//   session watches nothing. Without a registry every configured channel is watched (single-session workspace).
//   Relative `ownInboxes` entries resolve against the current directory, as the probe resolves them.
//
// Node built-ins only.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const SCAN_CAP_BYTES = 64 * 1024 * 1024;
const DEFAULT_COALESCE_MS = 4000;
const DEFAULT_WAKE_BUDGET_PER_HOUR = 12;
const HEAD_LEN = 4096;          // bytes from the start of the file that identify it
const ANCHOR_LEN = 256;         // bytes just before byteOffset that must still be there
const TAIL_PROBE_LEN = 64 * 1024;
const LIST_MAX = 20;            // item lines per wake notice
const REFS_MAX = 200;           // item references kept for --show-last
const SEEN_MAX = 512;           // recent msgIds kept for de-duplication
const LINE_SEEN_MAX = 2048;     // recent meaningful line-byte hashes kept for the replay guard
const SHOW_CAP_BYTES = 512 * 1024;
const HOUR_MS = 3600 * 1000;
const CONFIG_ENV = 'INBOX_WATCH_CONFIG';
const STATE_DIRNAME = '.inbox-watch-state';
const PROBE_FILE = path.join(__dirname, 'pre-send-probe.cjs');
const CLI_FILE = path.join(__dirname, 'inbox-wait.cjs');
const GUARD_RE = /^if \(require\.main === module\)/m;
const EXPORT_RE = /^module\.exports = \{[^}]*\bclassifyMeaningful\b/m;
const KNOWN_KEYS = new Set(['selfAgentId', 'channels', 'coalesceMs', 'wakeBudgetPerHour', 'agentSessions', 'guard']);   // guard: read by watch-guard.cjs
const CHANNEL_KEYS = new Set(['inbox', 'label', 'cursorFile', 'selfAgentId']);
const HEX64 = /^[0-9a-f]{64}$/;
const LINE_KEY_RE = /^[0-9a-f]{32}$/;
// C0/C1 controls, DEL, line/paragraph separators and bidi overrides — nothing a peer chooses may steer a terminal.
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const norm = (p) => { const r = path.resolve(String(p)); return process.platform === 'win32' ? r.toLowerCase() : r; };
const clip = (s, n) => { const t = String(s == null ? '' : s).replace(/[\r\n\t]+/g, ' '); return t.length > n ? t.slice(0, n) + '…' : t; };
const isoSec = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } };
const errText = (e) => clip((e && (e.code || e.message)) || String(e), 160);
const shellPath = (p) => (process.platform === 'win32' ? p.replace(/\\/g, '/') : p);
const shq = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";   // POSIX single quotes: no expansion of $ or `
const nonNeg = (n) => Number.isSafeInteger(n) && n >= 0;
// Token shapes the probe's redactSecrets does not cover (it masks the board's own ck-/lk-/pk-/uk-/sk- keys), matched
//   anywhere — also glued to other text. Applied to the two peer-chosen fields of a notice — message name and sender —
//   which a peer could fill with any credential.
const TOKEN_RES = [
  /(gh[pousr]_)[A-Za-z0-9]{20,}/g,             // GitHub tokens
  /(github_pat_)[A-Za-z0-9_]{20,}/g,           // GitHub fine-grained tokens
  /(xox[abposr]-)[A-Za-z0-9-]{8,}/g,           // Slack tokens
  /(AKIA)[0-9A-Z]{16}/g,                       // AWS access key ids
  /(AIza)[0-9A-Za-z_-]{30,}/g,                 // Google API keys
  /(sk-ant-)[A-Za-z0-9_-]{8,}/g,               // Anthropic keys
];
// A long opaque run: 32+ characters of hex, or of base64/base64url that mixes upper case, lower case and digits with a
//   stretch of 16+ between separators (so word-joined identifiers such as hyphenated agent ids stay readable).
const LONG_RUN_RE = /[A-Za-z0-9+/_-]{32,}={0,2}/g;
const opaqueRun = (m) => /^[0-9a-fA-F]+$/.test(m)
  || (/[A-Z]/.test(m) && /[a-z]/.test(m) && /[0-9]/.test(m) && m.split(/[-_]/).some((seg) => seg.length >= 16));
const maskTag = (m) => '<masked fp:' + sha(m).slice(0, 8) + '>';
function maskTokens(t) {
  for (const re of TOKEN_RES) t = t.replace(re, (m, pfx) => pfx + maskTag(m));
  return t.replace(LONG_RUN_RE, (m) => (opaqueRun(m) ? maskTag(m) : m));
}
// Text for a notice line: secrets masked first (so clipping cannot leave half a key), controls replaced.
//   mask = also the token shapes above (peer-chosen name and sender only).
function safeText(s, n, redact, mask) {
  let t = String(s == null ? '' : s);
  if (typeof redact === 'function') { try { const r = redact(t); if (typeof r === 'string') t = r; } catch (_) { /* keep */ } }
  if (mask) t = maskTokens(t);
  return clip(t.replace(CONTROL_RE, '?'), n);
}
const peerText = (s, n, redact) => safeText(s, n, redact, true);
// Identity of one line's bytes (without its newline; a trailing CR is ignored).
function lineKey(buf) {
  const b = buf.length && buf[buf.length - 1] === 0x0d ? buf.subarray(0, buf.length - 1) : buf;
  return sha(b).slice(0, 32);
}
// Bounded insertion-ordered set (oldest evicted first).
function recentSet(max, init) {
  const m = new Map();
  const add = (k) => { if (m.has(k)) m.delete(k); m.set(k, 1); if (m.size > max) m.delete(m.keys().next().value); };
  for (const k of init || []) if (typeof k === 'string' && k) add(k);
  return { has: (k) => m.has(k), add, list: () => [...m.keys()] };
}

// ── configuration ────────────────────────────────────────────────────────────
function projectRoot(env, cwd) { return path.resolve(env.CLAUDE_PROJECT_DIR || cwd || process.cwd()); }

// Peer layer — peer-scope.cjs beside this file (plugin) or in ../pre-compact/ (reference runtime). null = read the
// file as before: a single-peer repository, or no resolver (onMissing fires when peer registrations exist, so the
// downgrade is never silent). { value, peer } or { error } in a multi-peer repository.
function peerView(root, surface, env, onMissing) {
  let ps = null;
  for (const rel of ['./peer-scope.cjs', '../pre-compact/peer-scope.cjs']) {
    try { const m = require(rel); if (m && typeof m.resolve === 'function' && typeof m.mode === 'function') { ps = m; break; } } catch (_) { /* next */ }
  }
  if (!ps) {
    try {
      const pd = path.join(root, '.agent', 'peers');
      if (fs.readdirSync(pd, { withFileTypes: true }).some((d) => d.isDirectory() && !d.name.startsWith('.') && fs.existsSync(path.join(pd, d.name, 'peer.json')))) { if (onMissing) onMissing(); }
    } catch (_) { /* no peers folder */ }
    return null;
  }
  try { if (ps.mode(root) !== 'multi') return null; } catch (_) { return null; }
  try { const r = ps.resolve(root, surface, { env }); return { value: r.value, peer: r.peer || null }; } catch (e) { return { error: String((e && e.code) || 'error') }; }
}

function defaultLabel(inbox) { return path.basename(path.dirname(inbox)) + '/' + path.basename(inbox); }

function resolveConfig(opts = {}) {
  const env = opts.env || process.env;
  const root = opts.projectDir ? path.resolve(opts.projectDir) : projectRoot(env, opts.cwd);
  const byArg = typeof opts.configFile === 'string' && opts.configFile.trim() !== '';
  const byEnv = !byArg && typeof env[CONFIG_ENV] === 'string' && env[CONFIG_ENV].trim() !== '';
  const explicit = byArg || byEnv;
  const file = byArg ? path.resolve(root, opts.configFile) : byEnv ? path.resolve(root, env[CONFIG_ENV]) : path.join(root, '.agent', 'inbox-watch.json');
  const out = { status: 'absent', root, file, source: byArg ? 'arg' : byEnv ? 'env' : 'default', config: null, raw: null, notes: [], errors: [] };
  // Multi-peer (and no explicit file): this peer's view \u2014 peer keys over common, and the identity keys
  // (selfAgentId, channels) never read from the common layer; selfAgentId comes from the peer's registration
  // when the peer sets none. An explicit file is read as-is, as before.
  const pv = explicit ? null : peerView(root, 'inbox-watch', env, () => out.notes.push('peer-scope.cjs could not be loaded but .agent/peers/*/peer.json exists \u2014 single-peer config used'));
  let j;
  if (pv) {
    if (pv.error) { out.status = 'error'; out.errors.push('peer config unreadable: ' + safeText(pv.error, 60)); return out; }
    if (!pv.value) return out;   // not joined: silent
    const pf = pv.peer ? path.join(root, '.agent', 'peers', pv.peer, 'inbox-watch.json') : file;
    out.file = fs.existsSync(pf) ? pf : file; out.source = 'peer';   // the bytes that key a once-only fatal report
    j = pv.value;
  } else {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
      if (!explicit && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return out;   // not joined: silent
      out.status = 'error';
      out.errors.push(`config ${byArg ? '(--config) ' : byEnv ? '(' + CONFIG_ENV + ') ' : ''}unreadable: ${errText(e)}`);
      return out;
    }
    try { j = JSON.parse(text.replace(/^\uFEFF/, '')); } catch (e) {
      out.status = 'error'; out.errors.push('config is not valid JSON: ' + clip(e.message, 120)); return out;
    }
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) { out.status = 'error'; out.errors.push('config must be a JSON object'); return out; }
  out.raw = j;
  for (const k of Object.keys(j)) {
    if (/classif|probe/i.test(k)) out.notes.push(`config field "${safeText(k, 40)}" ignored — the classifier is always the pre-send-probe.cjs installed next to the watcher`);
    else if (!KNOWN_KEYS.has(k)) out.notes.push(`config field "${safeText(k, 40)}" ignored (unknown)`);
  }
  const cfg = { selfAgentId: null, channels: [], coalesceMs: DEFAULT_COALESCE_MS, wakeBudgetPerHour: DEFAULT_WAKE_BUDGET_PER_HOUR, agentSessions: null };
  const str = (v) => typeof v === 'string' && v.trim() !== '';
  if (j.selfAgentId != null) { if (str(j.selfAgentId)) cfg.selfAgentId = j.selfAgentId.trim(); else out.errors.push('selfAgentId must be a non-empty string'); }
  if (j.agentSessions != null) { if (str(j.agentSessions)) cfg.agentSessions = path.resolve(root, j.agentSessions); else out.errors.push('agentSessions must be a non-empty string'); }
  const intIn = (k, lo, hi) => {
    if (j[k] == null) return;
    if (Number.isInteger(j[k]) && j[k] >= lo && j[k] <= hi) cfg[k] = j[k];
    else out.errors.push(`${k} must be an integer between ${lo} and ${hi}`);
  };
  intIn('coalesceMs', 0, 60000);
  intIn('wakeBudgetPerHour', 1, 3600);
  if (j.channels != null && !Array.isArray(j.channels)) out.errors.push('channels must be an array');
  else {
    (j.channels || []).forEach((c, i) => {
      const o = typeof c === 'string' ? { inbox: c } : c;
      if (!o || typeof o !== 'object' || !str(o.inbox)) { out.errors.push(`channels[${i}] needs an "inbox" path`); return; }
      for (const k of Object.keys(o)) if (!CHANNEL_KEYS.has(k)) out.notes.push(`channels[${i}] field "${safeText(k, 40)}" ignored`);
      const inbox = path.resolve(root, o.inbox);
      cfg.channels.push({
        inbox,
        label: str(o.label) ? clip(o.label.replace(/[^\w.\-/@:]/g, '_'), 40) : defaultLabel(inbox),
        cursorFile: str(o.cursorFile) ? path.resolve(root, o.cursorFile) : null,
        selfAgentId: str(o.selfAgentId) ? o.selfAgentId.trim() : null,
      });
    });
  }
  if (out.errors.length) { out.status = 'error'; return out; }
  out.config = cfg; out.status = 'ok';
  return out;
}

// ── session registry (the probe's register-all routing) ─────────────────────
const ownInboxes = (w) => (w && Array.isArray(w.ownInboxes) ? w.ownInboxes.filter((x) => typeof x === 'string' && x) : []);

function resolveRegistry(cfgR, env, explicitPath) {
  const cands = [];
  if (typeof explicitPath === 'string' && explicitPath) cands.push({ p: path.resolve(cfgR.root, explicitPath), by: 'arg' });
  else if (env.AGENT_SESSIONS_PATH) cands.push({ p: path.resolve(cfgR.root, env.AGENT_SESSIONS_PATH), by: 'env' });
  else if (cfgR.config.agentSessions) cands.push({ p: cfgR.config.agentSessions, by: 'config' });
  else {
    cands.push({ p: path.join(cfgR.root, '.agent-sessions.json'), by: 'project' });
    for (const ch of cfgR.config.channels) {
      let dir = path.dirname(ch.inbox);
      for (let i = 0; i < 4; i++) { cands.push({ p: path.join(dir, '.agent-sessions.json'), by: 'inbox-ancestor' }); const up = path.dirname(dir); if (up === dir) break; dir = up; }
    }
  }
  // An explicit path (argument or env) is the registry even while it does not exist — the read command repeats it.
  const explicit = (cands[0].by === 'arg' || cands[0].by === 'env') ? cands[0].p : null;
  const hit = cands.find((c) => isFile(c.p));
  if (!hit) return { path: null, by: null, state: 'none', workers: null, explicit };
  try {
    const j = JSON.parse(fs.readFileSync(hit.p, 'utf8'));
    const workers = (j && j.workers && typeof j.workers === 'object' && !Array.isArray(j.workers)) ? j.workers : null;
    return { path: hit.p, by: hit.by, state: workers && Object.keys(workers).length ? 'active' : 'empty', workers, explicit };
  } catch (_) {
    return { path: hit.p, by: hit.by, state: 'unreadable', workers: null, explicit };
  }
}

function resolveChannels(cfgR, opts = {}) {
  const env = opts.env || process.env;
  const sessionId = opts.sessionId || null;
  const base = path.resolve(opts.cwd || process.cwd());   // ownInboxes resolve as the probe resolves them: against the cwd
  const cfg = cfgR.config;
  const reg = resolveRegistry(cfgR, env, opts.agentSessions);
  const defSelf = cfg.selfAgentId || env.SELF_AGENT_ID || env.CONSTELLATION_AGENT_ID || null;
  const byKey = new Map();
  const add = (c, from) => {
    const key = norm(c.inbox);
    if (byKey.has(key)) return;
    byKey.set(key, { key, inbox: c.inbox, label: c.label || defaultLabel(c.inbox), cursorFile: c.cursorFile || null, selfAgentId: c.selfAgentId || defSelf, from });
  };
  for (const c of cfg.channels) add(c, 'config');
  const active = reg.state === 'active';
  const me = active && sessionId && Object.prototype.hasOwnProperty.call(reg.workers, sessionId) ? reg.workers[sessionId] : null;
  if (me) for (const ib of ownInboxes(me)) add({ inbox: path.resolve(base, ib) }, 'registry');
  const channels = [], skipped = [];
  if (!active) channels.push(...byKey.values());
  else {
    const owner = new Map();   // later entries win, as in the probe
    for (const [sid, w] of Object.entries(reg.workers)) for (const ib of ownInboxes(w)) owner.set(norm(path.resolve(base, ib)), sid);
    for (const ch of byKey.values()) {
      const o = owner.get(ch.key) || null;
      if (!me) skipped.push(Object.assign({}, ch, { why: 'session-not-registered' }));
      else if (o === sessionId) channels.push(ch);
      else skipped.push(Object.assign({}, ch, { why: o ? 'owned-by-another-session' : 'no-registered-owner' }));
    }
  }
  const notes = [];
  if (reg.state === 'unreadable') notes.push('session registry unreadable — watching every configured channel (same as the probe)');
  return { channels, skipped, registry: { path: reg.path, by: reg.by, state: reg.state, explicit: reg.explicit }, notes, defSelf };
}

// ── classifier: the probe next to this file, nothing else ───────────────────
const _classifiers = new Map();
function loadClassifier(selfAgentId, probeFile) {
  const key = (selfAgentId || '') + '\u0000' + probeFile;
  if (_classifiers.has(key)) return _classifiers.get(key);
  let r;
  const saved = { SELF_AGENT_ID: process.env.SELF_AGENT_ID, CONSTELLATION_AGENT_ID: process.env.CONSTELLATION_AGENT_ID };
  try {
    const src = fs.readFileSync(probeFile, 'utf8');
    if (!GUARD_RE.test(src) || !EXPORT_RE.test(src)) throw new Error('the probe has no require guard / export (older copy) — not loading it');
    // The probe reads its identity when it loads, so set it, load a fresh instance, and put the environment back.
    if (selfAgentId) process.env.SELF_AGENT_ID = selfAgentId; else delete process.env.SELF_AGENT_ID;
    delete process.env.CONSTELLATION_AGENT_ID;
    const resolved = require.resolve(probeFile);
    delete require.cache[resolved];
    let api;
    try { api = require(resolved); } finally { delete require.cache[resolved]; }
    if (!api || typeof api.classifyMeaningful !== 'function' || !(api.ALLOWLIST instanceof Set) || api.ALLOWLIST.size === 0 || typeof api.redactSecrets !== 'function') {
      throw new Error('the probe does not export classifyMeaningful / ALLOWLIST / redactSecrets');
    }
    if (selfAgentId) {
      const probeHit = api.classifyMeaningful({ ev: 'inbound', msg: { name: '__InboxWatchSelfCheck', targetAgentId: selfAgentId, value: { x: 1 } } });
      if (!probeHit || probeHit.why !== 'addressed') throw new Error('the loaded classifier does not run the addressed branch for ' + safeText(selfAgentId, 60));
    }
    r = { ok: true, classify: api.classifyMeaningful, redact: api.redactSecrets, allowSize: api.ALLOWLIST.size, file: probeFile };
  } catch (e) {
    r = { ok: false, error: clip((e && e.message) || String(e), 200), file: probeFile };
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  _classifiers.set(key, r);
  return r;
}

// ── state (own cursors, budget, held inbound, seen sets, last wake) ─────────
function sessionKey(id) {
  const s = String(id || '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80);
  return (!s || /^\.+$/.test(s)) ? 'default' : s;
}
function stateDirFor(root, sessionId) { return path.join(root, '.agent', STATE_DIRNAME, sessionKey(sessionId)); }
function freshState() {
  const s = { v: 1, cursors: Object.create(null), budget: { hour: null, wakes: 0, summaryEmitted: false }, held: { count: 0, hour: null, items: [] }, seen: [], lineSeen: [], lastWake: null };
  Object.defineProperty(s, 'dropped', { value: [], enumerable: false });   // never saved
  return s;
}
// A cursor is used only when every field has the shape makeCursor writes.
function validCursor(c) {
  return !!c && typeof c === 'object' && !Array.isArray(c)
    && nonNeg(c.byteOffset) && nonNeg(c.size) && nonNeg(c.headLen) && c.headLen === Math.min(HEAD_LEN, c.byteOffset)
    && HEX64.test(c.headHash) && HEX64.test(c.anchorHash)
    && (c.lineNo === null || nonNeg(c.lineNo))
    && (c.ino === null || typeof c.ino === 'string')
    && (c.skipToNewline === undefined || typeof c.skipToNewline === 'boolean')
    && (c.guardUntil === undefined || nonNeg(c.guardUntil));
}
// A held reference is used only when it is an object naming its channel and message (the text is re-sanitised on arm).
const heldItemOk = (x) => !!x && typeof x === 'object' && !Array.isArray(x) && typeof x.channel === 'string' && typeof x.name === 'string';
const heldItemShape = (x) => Object.assign({}, x, {
  lineNo: nonNeg(x.lineNo) ? x.lineNo : null, byteStart: nonNeg(x.byteStart) ? x.byteStart : null,
  from: typeof x.from === 'string' ? x.from : '?', why: typeof x.why === 'string' ? x.why : '', backlog: x.backlog === true,
});
// Saved state, field by field. Cursors land in a prototype-less map filled from validated entries only; the keys of
//   entries that failed validation are returned in `dropped` (not saved back).
function loadState(dir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    if (j && j.v === 1 && j.cursors && typeof j.cursors === 'object' && !Array.isArray(j.cursors)) {
      const s = freshState();
      for (const k of Object.keys(j.cursors)) {
        if (validCursor(j.cursors[k])) s.cursors[k] = j.cursors[k];
        else s.dropped.push(k);
      }
      if (j.budget && typeof j.budget === 'object') s.budget = { hour: Number.isSafeInteger(j.budget.hour) ? j.budget.hour : null, wakes: nonNeg(j.budget.wakes) ? j.budget.wakes : 0, summaryEmitted: !!j.budget.summaryEmitted };
      if (j.held && typeof j.held === 'object') s.held = { count: nonNeg(j.held.count) ? j.held.count : 0, hour: Number.isSafeInteger(j.held.hour) ? j.held.hour : null, items: Array.isArray(j.held.items) ? j.held.items.filter(heldItemOk).slice(0, REFS_MAX).map(heldItemShape) : [] };
      if (Array.isArray(j.seen)) s.seen = j.seen.filter((x) => typeof x === 'string').slice(-SEEN_MAX);
      if (Array.isArray(j.lineSeen)) s.lineSeen = j.lineSeen.filter((x) => typeof x === 'string' && LINE_KEY_RE.test(x)).slice(-LINE_SEEN_MAX);
      if (j.lastWake && typeof j.lastWake === 'object' && Array.isArray(j.lastWake.refs)) s.lastWake = j.lastWake;
      return s;
    }
  } catch (_) { /* first arm or unreadable: start fresh */ }
  return freshState();
}
function saveState(dir, st) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'state.json');
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(st));
  fs.renameSync(tmp, file);
}

// ── byte-level reading ──────────────────────────────────────────────────────
function preadAll(fd, pos, len) {
  const b = Buffer.alloc(len);
  let off = 0;
  while (off < len) { const n = fs.readSync(fd, b, off, len - off, pos + off); if (!n) break; off += n; }
  return off === len ? b : b.subarray(0, off);
}
function statFd(fd) { const s = fs.fstatSync(fd, { bigint: true }); return { size: Number(s.size), ino: String(s.ino) }; }
function makeCursor(fd, st, offset, lineNo, extra) {
  const headLen = Math.min(HEAD_LEN, offset);
  const anchorLen = Math.min(ANCHOR_LEN, offset);
  return Object.assign({
    byteOffset: offset, size: st.size, ino: st.ino, lineNo,
    headLen, headHash: sha(preadAll(fd, 0, headLen)), anchorHash: sha(preadAll(fd, offset - anchorLen, anchorLen)),
  }, extra || {});
}
const sameCursor = (a, b) => !!a && !!b && JSON.stringify(a) === JSON.stringify(b);
// null = the same stream continues at cur.byteOffset; otherwise why it is a new stream.
function continuity(fd, st, cur) {
  if (st.size < cur.byteOffset) return 'truncated';
  const anchorLen = Math.min(ANCHOR_LEN, cur.byteOffset);
  const sameHead = sha(preadAll(fd, 0, cur.headLen)) === cur.headHash;
  const sameAnchor = sha(preadAll(fd, cur.byteOffset - anchorLen, anchorLen)) === cur.anchorHash;
  const sameIno = !cur.ino || cur.ino === '0' || !st.ino || st.ino === '0' || cur.ino === st.ino;
  if (sameHead && sameAnchor) return null;
  return sameIno ? 'rewritten' : 'replaced';
}
// Offset just after the last newline in the file's tail (for arming at the end of a file too big to read).
function endOfLastLine(fd, size) {
  const len = Math.min(size, TAIL_PROBE_LEN);
  const buf = preadAll(fd, size - len, len);
  const nl = buf.lastIndexOf(0x0a);
  if (nl >= 0) return { offset: size - len + nl + 1, skip: false };
  return size <= TAIL_PROBE_LEN ? { offset: 0, skip: false } : { offset: size, skip: true };
}
function readSurfacedCursor(file) {
  if (!file) return null;
  try { const t = fs.readFileSync(file, 'utf8').trim(); const n = Number(t); return (t !== '' && Number.isInteger(n) && n >= 0) ? n : null; } catch (_) { return null; }
}

// The probe's verdict on one line, plus what de-duplication needs. No rule of the watcher's own.
function classifyLine(lineBuf, ch, ctx) {
  let o;
  try { o = JSON.parse(lineBuf.toString('utf8')); } catch (_) { ctx.unparsed++; return null; }
  if (!o || typeof o !== 'object') return null;
  let hit = null;
  try { hit = ch.cls.classify(o); } catch (_) { hit = null; }
  if (!hit) return null;
  const m = (o.msg && typeof o.msg === 'object') ? o.msg : o;
  const id = m.msgId || m.id;
  const redact = ch.cls.redact;
  return {
    name: peerText(hit.name, 80, redact), why: String(hit.why || ''), from: peerText(m.agentId || m.source || '?', 80, redact),
    idKey: (typeof id === 'string' && id) ? clip(id, 120) : null,
  };
}

// Scan one channel from its cursor. Returns { next, items, notes, bytesRead, notice }.
//   opts.noBacklog — arm at the end without classifying a backlog (a malformed saved cursor was dropped).
function scanChannel(ch, cur, ctx, opts = {}) {
  const res = { next: cur, items: [], notes: [], bytesRead: 0, notice: null };
  let fd;
  try { fd = fs.openSync(ch.inbox, 'r'); } catch (e) {
    if (e.code !== 'ENOENT') res.notes.push(`${ch.label}: cannot open the inbox (${errText(e)})`);
    if (!cur && e.code === 'ENOENT') res.next = { byteOffset: 0, size: 0, ino: null, lineNo: 0, headLen: 0, headHash: sha(Buffer.alloc(0)), anchorHash: sha(Buffer.alloc(0)) };
    return res;
  }
  try {
    const st = statFd(fd);
    let from, lineNo, skip = false, backlogAfter = null, guardUntil = null;
    if (!cur) {
      // First arm: start at the end. With the probe's surfaced cursor known, lines after it are the backlog.
      const surfaced = opts.noBacklog ? null : readSurfacedCursor(ch.cursorFile);
      if (st.size > ctx.cap) {
        const end = endOfLastLine(fd, st.size);
        res.next = makeCursor(fd, st, end.offset, null, end.skip ? { skipToNewline: true } : null);
        if (surfaced != null) res.notice = `${ch.label}: backlog not classified — the inbox is ${(st.size / 1048576).toFixed(1)} MiB (over the ${ctx.cap / 1048576} MiB scan cap); watching from its end`;
        return res;
      }
      from = 0; lineNo = 0; backlogAfter = surfaced;
    } else {
      const broken = continuity(fd, st, cur);
      if (broken) {
        res.notes.push(`${ch.label}: ${broken === 'replaced' ? 'inbox replaced (rotation)' : 'inbox truncated or rewritten'} — reading it from its start`);
        if (st.size > ctx.cap) {
          const end = endOfLastLine(fd, st.size);
          res.next = makeCursor(fd, st, end.offset, null, end.skip ? { skipToNewline: true } : null);
          res.notice = `${ch.label}: the inbox was ${broken === 'replaced' ? 'replaced' : 'rewritten'} and the new file is ${(st.size / 1048576).toFixed(1)} MiB (over the ${ctx.cap / 1048576} MiB scan cap) — not classified; watching from its end`;
          return res;
        }
        // Old lines kept by a trim or an in-place rewrite sit in the first <bytes the old stream had consumed> of the new
        // one (a rewrite that prepends new bytes can push them further — contract 5, Limits).
        from = 0; lineNo = 0; guardUntil = Math.max(cur.byteOffset, cur.guardUntil || 0);
      } else {
        from = cur.byteOffset; lineNo = cur.lineNo == null ? null : cur.lineNo; skip = !!cur.skipToNewline;
        guardUntil = cur.guardUntil != null && cur.guardUntil > from ? cur.guardUntil : null;
      }
    }
    const extraAt = (off, more) => Object.assign({}, guardUntil != null && guardUntil > off ? { guardUntil } : null, more || null);
    const avail = st.size - from;
    if (avail <= 0) { res.next = makeCursor(fd, st, from, lineNo, extraAt(from, skip ? { skipToNewline: true } : null)); return res; }
    const len = Math.min(avail, ctx.cap);
    const buf = preadAll(fd, from, len);
    res.bytesRead = buf.length;
    let pos = 0;
    if (skip) {
      const nl = buf.indexOf(0x0a);
      if (nl < 0) { res.next = makeCursor(fd, st, from + buf.length, lineNo, extraAt(from + buf.length, { skipToNewline: true })); return res; }
      pos = nl + 1;
      if (lineNo != null) lineNo++;
    }
    const lastNl = buf.lastIndexOf(0x0a);
    if (lastNl < pos) {
      if (pos === 0 && buf.length >= ctx.cap) {   // one line longer than the cap: step over it without parsing
        res.notes.push(`${ch.label}: a single line over ${ctx.cap / 1048576} MiB skipped unparsed`);
        res.next = makeCursor(fd, st, from + buf.length, lineNo, extraAt(from + buf.length, { skipToNewline: true }));
      } else res.next = makeCursor(fd, st, from + pos, lineNo, extraAt(from + pos));
      return res;
    }
    let s = pos;
    while (s <= lastNl) {
      const nl = buf.indexOf(0x0a, s);
      const lineBuf = buf.subarray(s, nl);
      const byteStart = from + s, byteEnd = from + nl + 1;
      s = nl + 1;
      if (lineBuf.length === 0) continue;   // the probe's line unit: non-empty lines
      if (lineNo != null) lineNo++;
      const c = classifyLine(lineBuf, ch, ctx);
      if (!c) continue;
      // Every meaningful line is remembered — the baseline too — so a later re-read cannot replay it.
      const lk = lineKey(lineBuf);
      const replay = guardUntil != null && byteStart < guardUntil && ctx.lines.has(lk);
      const dupId = c.idKey != null && ctx.ids.has(c.idKey);
      ctx.lines.add(lk);
      if (c.idKey != null) ctx.ids.add(c.idKey);
      if (replay || dupId) continue;
      const backlog = !cur && backlogAfter != null && lineNo > backlogAfter;
      if (!cur && !backlog) continue;   // first arm: only the backlog wakes
      res.items.push({ name: c.name, why: c.why, from: c.from, lineHash: lk, channel: ch.label, inbox: ch.inbox, lineNo, byteStart, byteEnd, backlog });
    }
    res.next = makeCursor(fd, st, from + lastNl + 1, lineNo, extraAt(from + lastNl + 1));
  } catch (e) {
    res.notes.push(`${ch.label}: read failed (${errText(e)})`);
  } finally { try { fs.closeSync(fd); } catch (_) { /* closed */ } }
  return res;
}

// ── wake notice text ────────────────────────────────────────────────────────
function countNames(items) {
  const m = new Map();
  for (const it of items) m.set(it.name, (m.get(it.name) || 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([n, c]) => `${n}×${c}`).join(', ');
}
function lineRange(items) {
  const ln = items.map((i) => i.lineNo).filter((n) => n != null);
  if (!ln.length) return 'byte ' + items[0].byteStart + '+';
  const lo = Math.min(...ln), hi = Math.max(...ln);
  return lo === hi ? `line ${lo}` : `lines ${lo}–${hi}`;
}
function summaryLines(items, prefix) {
  const by = new Map();
  for (const it of items) { if (!by.has(it.channel)) by.set(it.channel, []); by.get(it.channel).push(it); }
  return [...by.entries()].map(([label, its]) => `  ${label}  ${prefix}${its.length} meaningful — ${lineRange(its)} (${countNames(its)})`);
}
function formatItem(it) {
  const where = it.lineNo != null ? `line ${it.lineNo}` : `byte ${it.byteStart}`;
  return `  ${it.channel}  ${where} ${it.name} from=${it.from} (${it.why})`;
}
function formatWake(w) {
  const items = w.items;
  const L = [];
  const nItems = items.length + (w.heldCount || 0);
  if (w.kind === 'budget') {
    L.push(`[inbox-wait] WAKE ${isoSec(w.at)} — wake budget (${w.budget}/hour) spent: ${items.length} meaningful in this batch; later inbound is held until ${isoSec((w.hour + 1) * HOUR_MS)} (one wake then)`);
    L.push(...summaryLines(items, ''));
  } else {
    const heldN = w.heldCount || 0;
    L.push(`[inbox-wait] WAKE ${isoSec(w.at)} — ${nItems} meaningful inbound${heldN ? ` (${heldN} held during the budget hold)` : ''}`);
    if (w.heldItems && w.heldItems.length) L.push(...summaryLines(w.heldItems, 'held: '));
    const backlog = items.filter((i) => i.backlog);
    const live = items.filter((i) => !i.backlog);
    if (backlog.length) L.push(...summaryLines(backlog, 'backlog since the surfaced cursor: '));
    for (const it of live.slice(0, LIST_MAX)) L.push(formatItem(it));
    if (live.length > LIST_MAX) L.push(`  … +${live.length - LIST_MAX} more`);
  }
  for (const n of w.notices) L.push('  note  ' + n);
  for (const n of w.notes.slice(-5)) L.push('  note  ' + n);
  if (w.readCommand) L.push('read: ' + w.readCommand);
  return L.join('\n');
}

// The command a wake prints: everything the reader needs that came from outside the files (argument or env) is on it.
function readCommandFor(w) {
  const parts = ['node', shq(shellPath(CLI_FILE)), '--show-last', '--project', shq(shellPath(w.root)), '--session', shq(w.sessionId || 'default')];
  // the arm-time base of relative ownInboxes entries, so the command reads the same channels from any directory
  if (w.cwd) parts.push('--cwd', shq(shellPath(w.cwd)));
  if (w.configSource === 'env' || w.configSource === 'arg') parts.push('--config', shq(shellPath(w.configFile)));
  if (w.registry && w.registry.explicit) parts.push('--agent-sessions', shq(shellPath(w.registry.explicit)));
  return parts.join(' ');
}

// ── the watcher ─────────────────────────────────────────────────────────────
// createWatcher({ env, cwd, projectDir, sessionId, configFile, agentSessions, scanCapBytes, rebaseBehindSurfaced }) → {
//   status: 'absent' | 'error' | 'not-armed' | 'armed', notes, errors, channels, skipped, ...,
//   tick(wallMs, monoMs) → { wake | null, notes, scans:[{label, bytesRead}], pending, held }
//     wallMs: the hourly budget bucket · monoMs: the coalescing window (a monotonic clock; defaults to wallMs),
//   commit(wake) — persist after the notice was delivered, describe(), showLast(), hasPending() }
function createWatcher(opts = {}) {
  const env = opts.env || process.env;
  const w = {
    status: 'error', root: null, cwd: null, configFile: null, configSource: null, sessionId: null, sessionKey: 'default', stateDir: null,
    registry: null, channels: [], skipped: [], notes: [], errors: [],
    coalesceMs: DEFAULT_COALESCE_MS, wakeBudgetPerHour: DEFAULT_WAKE_BUDGET_PER_HOUR, scanCapBytes: SCAN_CAP_BYTES,
  };
  const inert = () => Object.assign(w, {
    tick: () => ({ wake: null, notes: [], scans: [], pending: 0, held: 0 }), commit: () => {},
    hasPending: () => false, describe: () => describe(w, null), showLast: () => ({ ok: false, text: '', error: 'not armed' }),
  });
  let known = new Set();
  try {
    w.cwd = path.resolve(opts.cwd || process.cwd());
    const cfgR = resolveConfig({ env, cwd: opts.cwd, projectDir: opts.projectDir, configFile: opts.configFile });
    Object.assign(w, { status: cfgR.status, root: cfgR.root, configFile: cfgR.file, configSource: cfgR.source });
    w.notes.push(...cfgR.notes); w.errors.push(...cfgR.errors);
    w.sessionId = opts.sessionId || env.CLAUDE_CODE_SESSION_ID || null;
    w.sessionKey = sessionKey(w.sessionId);
    if (cfgR.status !== 'ok') return inert();
    w.coalesceMs = cfgR.config.coalesceMs; w.wakeBudgetPerHour = cfgR.config.wakeBudgetPerHour;
    if (Number.isInteger(opts.scanCapBytes) && opts.scanCapBytes > 0) w.scanCapBytes = opts.scanCapBytes;
    const rc = resolveChannels(cfgR, { env, cwd: opts.cwd, sessionId: w.sessionId, agentSessions: opts.agentSessions });
    w.registry = rc.registry; w.skipped = rc.skipped; w.notes.push(...rc.notes);
    w.stateDir = stateDirFor(cfgR.root, w.sessionId);
    known = new Set(rc.channels.concat(rc.skipped).map((c) => c.key));
    if (!rc.channels.length) {
      w.status = 'not-armed';
      w.errors.push(rc.skipped.length ? `no channel owned by this session (${rc.skipped.map((s) => s.label + ': ' + s.why).join('; ')})` : 'no channel configured');
      return inert();
    }
    for (const ch of rc.channels) {
      const c = loadClassifier(ch.selfAgentId, PROBE_FILE);
      if (!c.ok) { w.status = 'error'; w.errors.push('classifier unavailable: ' + c.error); return inert(); }
      ch.cls = c;
      if (!ch.selfAgentId) w.notes.push(`${ch.label}: no selfAgentId — only enumerated names can wake (the addressed branch of §13.16.9 is off)`);
    }
    w.channels = rc.channels;
    w.status = 'armed';
  } catch (e) {
    w.status = 'error'; w.errors.push('watcher setup failed: ' + errText(e));
    return inert();
  }

  // armed
  const channels = w.channels;
  const st = loadState(w.stateDir);
  // opts.rebaseBehindSurfaced (the Stop-hook re-arm): a channel whose saved cursor is behind the probe's surfaced cursor
  //   arms as a first arm — the lines the probe has already delivered at this turn end do not wake the watcher again;
  //   only lines after the surfaced cursor count (as the backlog summary). A cursor at or ahead of it is kept.
  if (opts.rebaseBehindSurfaced) {
    for (const ch of channels) {
      const cur = st.cursors[ch.key];
      if (!cur || cur.lineNo == null || !ch.cursorFile) continue;
      const surfaced = readSurfacedCursor(ch.cursorFile);
      if (surfaced != null && surfaced > cur.lineNo) delete st.cursors[ch.key];
    }
  }
  let pending = [], pendingNotices = [], pendingSince = null, notesSinceWake = [];
  const rebase = new Set();
  for (const ch of channels) {
    if (st.dropped.includes(ch.key)) {
      rebase.add(ch.key);
      const n = `${ch.label}: saved cursor malformed — dropped; watching from the end of the inbox`;
      w.notes.push(n); notesSinceWake.push(n);
    }
  }
  // Held references come from the state file: their peer-chosen text passes the same masking as a fresh notice.
  const redact0 = channels[0].cls.redact;
  st.held.items = st.held.items.map((it) => Object.assign(it, { channel: safeText(it.channel, 40), name: peerText(it.name, 80, redact0), from: peerText(it.from, 80, redact0), why: safeText(it.why, 20) }));
  const work = { cursors: Object.assign(Object.create(null), st.cursors) };
  const ids = recentSet(SEEN_MAX, st.seen);
  const lines = recentSet(LINE_SEEN_MAX, st.lineSeen);
  let saveWarned = false;
  const persist = () => {
    try { saveState(w.stateDir, st); return true; } catch (e) {
      if (!saveWarned) { saveWarned = true; notesSinceWake.push(`state not saved (${errText(e)}) — a re-arm may repeat this wake`); }
      return false;
    }
  };
  const sync = () => {
    for (const ch of channels) if (work.cursors[ch.key]) st.cursors[ch.key] = work.cursors[ch.key];
    st.seen = ids.list(); st.lineSeen = lines.list();
  };
  const ref = (it) => ({ channel: it.channel, inbox: it.inbox, lineNo: it.lineNo, byteStart: it.byteStart, byteEnd: it.byteEnd, lineHash: it.lineHash, name: it.name, from: it.from, why: it.why, backlog: it.backlog });

  w.hasPending = () => pending.length > 0 || pendingNotices.length > 0;

  w.tick = (now, monoArg) => {
    const out = { wake: null, notes: [], scans: [], pending: 0, held: st.held.count };
    const mono = Number.isFinite(monoArg) ? monoArg : now;
    try {
      const ctx = { cap: w.scanCapBytes, ids, lines, unparsed: 0 };
      let moved = false;
      for (const ch of channels) {
        const cur = work.cursors[ch.key] || null;
        const r = scanChannel(ch, cur, ctx, { noBacklog: rebase.has(ch.key) });
        out.scans.push({ label: ch.label, bytesRead: r.bytesRead });
        if (r.next && !sameCursor(r.next, cur)) { work.cursors[ch.key] = r.next; moved = true; rebase.delete(ch.key); }
        if (r.items.length) pending.push(...r.items);
        if (r.notice) pendingNotices.push(r.notice);
        out.notes.push(...r.notes); notesSinceWake.push(...r.notes);
      }
      if ((pending.length || pendingNotices.length) && pendingSince == null) pendingSince = mono;
      const hour = Math.floor(now / HOUR_MS);
      if (st.budget.hour !== hour) st.budget = { hour, wakes: 0, summaryEmitted: false };
      const heldDue = st.held.count > 0 && st.held.hour !== hour;
      const ripe = pendingSince != null && (mono - pendingSince) >= w.coalesceMs;
      if (heldDue || ripe) {
        const base = { at: now, hour, budget: w.wakeBudgetPerHour, items: pending.slice(), notices: pendingNotices.slice(), notes: notesSinceWake.slice() };
        let wake;
        if (heldDue || st.budget.wakes < w.wakeBudgetPerHour) {
          wake = Object.assign(base, { kind: heldDue ? 'held' : 'batch', heldCount: st.held.count, heldItems: st.held.items.slice() });
        } else if (!st.budget.summaryEmitted) {
          wake = Object.assign(base, { kind: 'budget' });
        } else {
          // over budget and the summary is out: hold (persisted) until the hour turns
          st.held.count += pending.length;
          st.held.hour = hour;
          st.held.items = st.held.items.concat(pending.map(ref)).slice(0, REFS_MAX);
          notesSinceWake.push(...pendingNotices);
          pending = []; pendingNotices = []; pendingSince = null;
          sync(); persist();
          out.held = st.held.count;
          return out;
        }
        // Returned only once its text exists: a notice that fails to format stays pending (note) instead of an empty wake.
        wake.readCommand = readCommandFor(w);
        wake.text = formatWake(wake);
        out.wake = wake;
      } else if (!pending.length && !pendingNotices.length && moved) {
        sync(); persist();   // noise-only progress (and the first-arm baseline) is saved at once
      }
      out.pending = pending.length + pendingNotices.length;
    } catch (e) {
      out.notes.push('tick failed: ' + errText(e));
    }
    return out;
  };

  // Called after the notice has been printed: advance own cursors, spend budget, remember what the wake pointed at.
  w.commit = (wake) => {
    try {
      if (!wake) return;
      if (wake.kind === 'held' || wake.heldCount) st.held = { count: 0, hour: null, items: [] };
      if (st.budget.hour !== wake.hour) st.budget = { hour: wake.hour, wakes: 0, summaryEmitted: false };
      st.budget.wakes++;
      if (wake.kind === 'budget') st.budget.summaryEmitted = true;
      const refs = (wake.heldItems || []).concat(wake.items.map(ref)).slice(0, REFS_MAX);
      st.lastWake = { at: wake.at, kind: wake.kind, refs, more: Math.max(0, wake.items.length + (wake.heldItems || []).length - refs.length) };
      sync();
      persist();
      pending = []; pendingNotices = []; pendingSince = null; notesSinceWake = [];
    } catch (_) { /* never throws */ }
  };

  w.describe = () => describe(w, st);
  w.showLast = () => showLast(st, channels[0].cls.redact, known);
  return w;
}

function describe(w, st) {
  const ch = (c) => {
    let size = null;
    try { size = fs.statSync(c.inbox).size; } catch (_) { /* missing */ }
    const cur = st && st.cursors[c.key];
    return { label: c.label, inbox: c.inbox, from: c.from, cursorFile: c.cursorFile, selfAgentId: c.selfAgentId || null, size,
      cursor: cur ? { byteOffset: cur.byteOffset, size: cur.size, lineNo: cur.lineNo } : null };
  };
  return {
    status: w.status, root: w.root, configFile: w.configFile, configSource: w.configSource,
    session: w.sessionKey, stateDir: w.stateDir, registry: w.registry,
    coalesceMs: w.coalesceMs, wakeBudgetPerHour: w.wakeBudgetPerHour, scanCapBytes: w.scanCapBytes,
    channels: w.channels.map(ch), skipped: w.skipped.map((s) => ({ label: s.label, inbox: s.inbox, why: s.why })),
    budget: st ? st.budget : null, held: st ? st.held.count : 0, lastWake: st && st.lastWake ? { at: st.lastWake.at, kind: st.lastWake.kind, items: st.lastWake.refs.length } : null,
    notes: w.notes, errors: w.errors,
  };
}

// Full bodies of the last wake, secrets masked by the probe's redactSecrets. Read-only.
//   A body is printed only when the bytes now at the recorded position hash to the value recorded at wake time.
function showLast(st, redact, known) {
  try {
    if (typeof redact !== 'function') return { ok: false, error: 'classifier unavailable — bodies are not printed without secret masking' };
    if (!st || !st.lastWake || !Array.isArray(st.lastWake.refs) || !st.lastWake.refs.length) return { ok: true, text: '[inbox-wait] no wake recorded for this session' };
    const lw = st.lastWake;
    const L = [`[inbox-wait] last wake ${Number.isFinite(lw.at) ? isoSec(lw.at) : '?'} (${safeText(lw.kind, 20)}) — ${lw.refs.length} item(s)${nonNeg(lw.more) && lw.more ? `, +${lw.more} not recorded` : ''}`];
    let total = 0;
    for (const r of lw.refs) {
      if (!r || typeof r !== 'object') continue;
      const where = nonNeg(r.lineNo) ? `line ${r.lineNo}` : `byte ${nonNeg(r.byteStart) ? r.byteStart : '?'}`;
      const head = `--- ${safeText(r.channel, 40, redact)} ${where} ${peerText(r.name, 80, redact)} from=${peerText(r.from, 80, redact)}`;
      let text;
      const shaped = typeof r.inbox === 'string' && nonNeg(r.byteStart) && nonNeg(r.byteEnd) && r.byteEnd > r.byteStart
        && r.byteEnd - r.byteStart <= SCAN_CAP_BYTES && typeof r.lineHash === 'string' && LINE_KEY_RE.test(r.lineHash);
      if (!shaped) text = `${head}\n(no line identity recorded — not printed; read the inbox directly)`;
      else if (!known.has(norm(r.inbox))) text = `${head}\n(not a configured inbox — not printed)`;
      else {
        let bytes = null;
        try {
          const fd = fs.openSync(r.inbox, 'r');
          try { bytes = preadAll(fd, r.byteStart, r.byteEnd - r.byteStart); } finally { fs.closeSync(fd); }
        } catch (_) { bytes = null; }
        if (bytes && bytes.length && bytes[bytes.length - 1] === 0x0a) bytes = bytes.subarray(0, bytes.length - 1);
        let o = null;
        if (bytes && lineKey(bytes) === r.lineHash) { try { o = JSON.parse(bytes.toString('utf8')); } catch (_) { o = null; } }
        text = !bytes ? `${head}\n(not readable any more — the inbox was rotated or removed; read it directly)`
          : !o ? `${head}\n(the line at this position changed — the inbox was rotated or rewritten; not printed)`
            : `${head}\n${redact(JSON.stringify(o))}`;
      }
      total += text.length;
      if (total > SHOW_CAP_BYTES) { L.push(`… output cap reached — read the inbox from ${where}`); break; }
      L.push(text);
    }
    return { ok: true, text: L.join('\n') };
  } catch (e) {
    return { ok: false, error: 'show failed: ' + errText(e) };
  }
}

// --show-last without arming: the config (for the channel set and the selfAgentId), the state folder, the probe's
//   redactSecrets. Ownership is not re-judged — the state folder only holds what this session's watcher woke on.
function readLast(opts = {}) {
  const env = opts.env || process.env;
  try {
    const cfgR = resolveConfig({ env, cwd: opts.cwd, projectDir: opts.projectDir, configFile: opts.configFile });
    if (cfgR.status !== 'ok') return { ok: false, notArmed: true, error: cfgR.status === 'absent' ? `no config (${cfgR.file})` : cfgR.errors.join('; ') };
    const sessionId = opts.sessionId || env.CLAUDE_CODE_SESSION_ID || null;
    const rc = resolveChannels(cfgR, { env, cwd: opts.cwd, sessionId, agentSessions: opts.agentSessions });
    const cls = loadClassifier(rc.defSelf, PROBE_FILE);
    if (!cls.ok) return { ok: false, notArmed: true, error: 'classifier unavailable: ' + cls.error };
    const known = new Set(rc.channels.concat(rc.skipped).map((c) => c.key));
    return showLast(loadState(stateDirFor(cfgR.root, sessionId)), cls.redact, known);
  } catch (e) {
    return { ok: false, error: 'show failed: ' + errText(e) };
  }
}

// What a watcher that is not armed means to a hook — one rule for the Stop-hook watcher and the turn-end guard:
//   null = armed · { fatal: false } = nothing for this session to watch (not joined, or every configured channel
//   belongs to another session or this session is not registered) · { fatal: true, reason } = a problem a person has
//   to fix (invalid config, classifier unavailable, no channel configured, a configured channel no session owns).
function armProblem(w) {
  if (!w || w.status === 'armed') return null;
  if (w.status === 'absent') return { fatal: false, reason: 'not joined' };
  if (w.status === 'not-armed') {
    const skipped = Array.isArray(w.skipped) ? w.skipped : [];
    if (!skipped.length) return { fatal: true, reason: 'no channel configured' };
    const orphan = skipped.filter((s) => s.why === 'no-registered-owner');
    if (orphan.length) return { fatal: true, reason: 'no registered session owns ' + orphan.map((s) => s.label).join(', ') };
    return { fatal: false, reason: 'no channel owned by this session' };
  }
  return { fatal: true, reason: clip((w.errors || []).join('; ') || 'watcher setup failed', 300) };
}

// Hook-route gates — one rule for the Stop-hook watcher (inbox-wait.cjs, hook mode) and the turn-end guard, so the guard
//   expects a hook generation exactly when the hook would start one:
//   optedIn(v)                    env INBOX_WAIT is 1/true
//   unattended(env)               CLAUDE_CODE_SESSION_ATTENDED=0; without that variable (an older harness), only a
//                                 KNOWN non-interactive CLAUDE_CODE_ENTRYPOINT — sdk-cli (`claude -p`), sdk-ts, sdk-py
//                                 (the Agent SDKs). An entrypoint not in that list (a new attended host) is not read as
//                                 unattended: standing down there would silence both the hook and the guard with no sign.
//                                 (A `claude -p` run waits for its asyncRewake hooks, so the hook must not hold it.)
//   committedOptInOnly(dir, env)  INBOX_WAIT is set only in the committed <dir>/.claude/settings.json (whose `env` reaches
//                                 every collaborator) — not in .claude/settings.local.json nor the user settings
//                                 (<CLAUDE_CONFIG_DIR or ~/.claude>/settings.json)
//   hookRouteOn(env, dir, sid)    optedIn && a session id && !unattended && !committedOptInOnly — the hook starts a
//                                 generation exactly when this is true (no session id: no per-session generation)
const NON_INTERACTIVE_ENTRYPOINTS = new Set(['sdk-cli', 'sdk-ts', 'sdk-py']);
const optedIn = (v) => /^(1|true)$/i.test(String(v == null ? '' : v).trim());
function readJsonFile(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (_) { return undefined; } }
const settingsOptIn = (file) => { const j = readJsonFile(file); return j !== null && typeof j === 'object' && j.env !== null && typeof j.env === 'object' && optedIn(j.env.INBOX_WAIT); };
const samePath = (a, b) => { const x = path.resolve(a), y = path.resolve(b); return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y; };
function unattended(env) {
  if (env.CLAUDE_CODE_SESSION_ATTENDED === '1') return false;
  if (env.CLAUDE_CODE_SESSION_ATTENDED === '0') return true;
  return NON_INTERACTIVE_ENTRYPOINTS.has(env.CLAUDE_CODE_ENTRYPOINT);
}
function committedOptInOnly(projectDir, env) {
  const committed = path.join(projectDir, '.claude', 'settings.json');
  const userDir = env.CLAUDE_CONFIG_DIR ? path.resolve(env.CLAUDE_CONFIG_DIR) : path.join(os.homedir(), '.claude');
  const userFile = path.join(userDir, 'settings.json');
  if (samePath(committed, userFile)) return false;   // the project is the home folder: that file is the user's own
  if (!settingsOptIn(committed)) return false;
  return !(settingsOptIn(path.join(projectDir, '.claude', 'settings.local.json')) || settingsOptIn(userFile));
}
const hookRouteOn = (env, projectDir, sessionId) => optedIn(env.INBOX_WAIT) && typeof sessionId === 'string' && sessionId !== ''
  && !unattended(env) && !committedOptInOnly(projectDir, env);

module.exports = {
  createWatcher, readLast, armProblem, resolveConfig, resolveChannels, loadClassifier, sessionKey, stateDirFor,
  optedIn, unattended, committedOptInOnly, hookRouteOn,
  SCAN_CAP_BYTES, DEFAULT_COALESCE_MS, DEFAULT_WAKE_BUDGET_PER_HOUR, PROBE_FILE, CONFIG_ENV, STATE_DIRNAME,
};
