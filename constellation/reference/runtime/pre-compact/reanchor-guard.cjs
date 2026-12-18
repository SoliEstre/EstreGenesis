#!/usr/bin/env node
// reanchor-guard.cjs — standing-settings drift detector + re-anchor digest (Constellation §13.16.6).
//
// Compaction keeps what the summarizer chose to keep; standing settings (response language,
// register, form of address, mode toggles) are what a summary drops first. This hook measures
// each assistant message's script share against the configured language, keeps a per-session
// pending mark when a message drifts, and re-anchors by injecting a digest of the CURRENT values
// before the next model call. It never blocks a turn, never throws, and always exits 0.
//
// Opt-in: the project file `.agent/reanchor.json` (or env REANCHOR_CONFIG). Absent, or
// `"enabled": false` → every mode exits 0 with no output and no state write.
//
// Modes (one per hook event):
//   --observe   Stop              measure the turn (transcript sweep + last_assistant_message as the
//                                 final chunk); never blocks, keeps observing when stop_hook_active
//   --batch     PostToolBatch     measure mid-turn narration from the transcript tail, inject if pending
//   --prompt    UserPromptSubmit  inject if pending (fires before the next model call — including
//                                 turns the agent started itself)
//   --compact   SessionStart(compact)  tier-1 digest only (fits the 2,000-char preview of an
//                                 over-cap output); the standing card is another hook's job
//   --gc        SessionStart(startup)  delete this hook's own state/claim files older than 7 days
//   --subagent  SubagentStart     language line only; the main digest never enters a lane
//   --digest    manual            print the tier-1 digest
//
// State: <project>/.agent/.reanchor-state/ (env REANCHOR_STATE_DIR), one set of files per session:
// `<sid>.ra-state.json` · `<sid>.ra-inject.json` · `<sid>.ra-claim-<key>`, written atomically
// (tmp + rename). Exclude the folder from version control. --gc deletes only names of that shape.
// A payload carrying `agent_id` (the hook fired inside a subagent) is a no-op for observe/batch/
// prompt/compact: it neither observes into nor consumes the main session's state.
//
// Double registration (plugin + project settings): every emitting mode is claimed with an
// exclusive-create file whose key is the same for every copy of one event —
//   drift episode  hash(session id + the drifted message's id, else its tail hash + the number of
//                  injections so far), so parallel PostToolBatch copies that observe the same
//                  fresh drift contend for the same claim;
//   compaction     a 60-second bucket (the previous bucket's claim also counts);
//   subagent       the subagent's agent_id.
// The time of the last injection lives in a record that only the claim winner writes, so a
// concurrent loser's stale state save cannot erase the cooldown.
//
// Digest (values, not pointers):
//   tier 1 (≤ 1,900 chars): reason · response language · rule lines derived from the governance
//     documents at emit time (quoted examples and deny patterns removed) · toggle values ·
//     state markers · pointers. Toggles = union: the configured resolver is consulted FIRST and
//     wins for every toggle it knows; declared markers supply the rest; a configured resolver that
//     cannot run is reported, not skipped. A malformed config item prints one
//     "(config format error: <label>)" line in its place; the rest of the digest is unaffected.
//   tier 2 (≤ 9,500 chars, injection only): tier 1 + the standing card.
//
// Config (.agent/reanchor.json), all keys optional:
//   language            fallback response language; the harness `language` setting wins
//                       (.claude/settings.local.json → .claude/settings.json → user settings)
//   standingFrom        [{ file, keys: [bold bullet keys] }] — rule lines: "- **<key>**: <body>"
//   resolver            { script, args } or "<script>" — run as `node <script> <args> --root <project>`
//                       (3 s timeout)
//   markers             [{ label, path, fields?, absentMeans?, kind?, agent? }]
//                       path placeholders: {boardDir} (".constellation/" first, then "collab-self/";
//                       neither → marker absent), {session_id}
//                       kind "echo-mode": per-agent `.echo-mode` entry; level string, or `level`,
//                       or `on: true` → "on"; missing file/agent/parse failure → "off"
//   stateMarkers        same shape; `mtimeAgeSec: true` appends the file age
//   denyPatterns        [regex source] (one string = one pattern); denyFrom: JSON file with
//                       `patterns` (regex) and/or `names` (literal). A deny entry that cannot be
//                       read or compiled withholds every derived rule line (fail closed).
//   sentenceEnd         regex source that ends a derived rule line (default per language profile)
//   handoff, cardHeading  standing-card source — see locateCard()
//   pointers            [text] — where the full rules live
//   labels              override locale labels
//   threshold (0.15) · minUnits (25) · cooldownMin (10; alias cooldownMinutes) ·
//   maxDigestChars (1800, hard cap 1900) · maxInjectChars (9400, hard cap 9500) ·
//   injectCard (true) · subagentLine (true) · enabled (true)
//
// Reuse (require has no side effects): labelsFor · stripExamples · locateCard · resolveConfig ·
// configPath · handoffPath.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const { measure, verdict, profileFor, PROFILES, DEFAULT_SENTENCE_END } = require('./lang-share.cjs');

const DIGEST_HARD_CAP = 1900;
const INJECT_HARD_CAP = 9500;
const GC_AGE_MS = 7 * 24 * 3600e3;
const RESOLVER_TIMEOUT_MS = 3000;
const COMPACT_BUCKET_MS = 60e3;
const CARD_START = '<!-- standing-card:start -->';
const CARD_END = '<!-- standing-card:end -->';
const CARD_START_RE = /^\s*<!--\s*standing-card:start\s*-->\s*$/;
const CARD_END_RE = /^\s*<!--\s*standing-card:end\s*-->\s*$/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING_RE = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const BOARD_DIRS = ['.constellation', 'collab-self'];
// Every file this hook writes into its state folder has one of these shapes; --gc touches nothing else.
const STATE_NAME_RE = /^[A-Za-z0-9_.-]+\.ra-(?:state\.json|inject\.json|claim-[A-Za-z0-9_.-]+)(?:\.\d+\.[0-9a-f]{8}\.tmp)?$/;
// Transcript tail reader: blocks read backwards; a line longer than TAIL_MAX_LINE is not buffered
// while its start is searched for; TAIL_MAX_BYTES caps the bytes scanned per call.
const TAIL_BLOCK = 256 * 1024;
const TAIL_MAX_LINE = 1024 * 1024;
const TAIL_MAX_BYTES = 64 * 1024 * 1024;
const BIG_ASSISTANT_MAX = 16 * 1024 * 1024;
const ASSISTANT_MARK_RE = /"(?:type|role)"\s*:\s*"assistant"/;

// 0 is a value: only null/undefined/''/non-numeric fall back to the default.
const num = (v, d) => (v !== null && v !== '' && v !== undefined && typeof v !== 'object' && Number.isFinite(Number(v)) ? Number(v) : d);
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// undefined/null → [] · array → itself · one string → [it] when `one` · anything else → null (format error)
const asList = (v, one) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : (one && typeof v === 'string' ? [v] : null));

const LABELS = {
  en: { lang: 'Response language', langRule: 'keep code, identifiers and paths as-is; write prose in this language.', toggles: 'Toggles (read just now)', missing: 'not found in', fix: 'update reanchor.json if the document changed', fileMissing: 'file not found', noResolver: 'resolver unavailable', absent: 'absent', rules: 'Full rules', drift: 'configured-language drift detected', compact: 'after compaction — the summary may have dropped standing settings; current values follow.', manual: 'manual output', subagent: 'Respond in', more: 'more lines omitted', cfgError: 'config format error', denyWithheld: 'rule lines withheld until the deny list is fixed' },
  ko: { lang: '응답 언어', langRule: '코드·식별자·경로는 원문 유지, 산문은 이 언어로.', toggles: '토글 현재값(방금 읽음)', missing: '에서 못 찾음', fix: '문서가 바뀌었으면 reanchor.json 도 고치세요', fileMissing: '파일 없음', noResolver: '해석기 없음', absent: '마커 없음', rules: '전체 규칙', drift: '설정 언어 이탈 감지', compact: '컴팩션 직후 — 요약이 상시 설정을 싣지 못했을 수 있어 현재값을 다시 넣어요.', manual: '수동 출력', subagent: '응답 언어', more: '줄 생략', cfgError: '설정 형식 오류', denyWithheld: '금지 목록을 고칠 때까지 규칙 줄을 싣지 않아요' },
};
// Locale labels for a profile ('ko' · 'en' · …; unknown → English), with optional cfg.labels overrides.
function labelsFor(prof, cfg) {
  const over = cfg && isObj(cfg.labels) ? cfg.labels : {};
  const out = Object.assign({}, LABELS.en, LABELS[prof] || {});
  for (const [k, v] of Object.entries(over)) if (typeof v === 'string') out[k] = v;
  return out;
}
const cfgErr = (L, label) => `(${L.cfgError}: ${clip(String(label), 60)})`;

// ---- peer layer (peer-scope.cjs beside this file) -----------------------------------------------
// A repository with no peer registration behaves exactly as before. With registrations (multi-peer), the
// config is resolved per peer and the card defaults to the peer's own. If the resolver cannot be loaded
// while registrations exist, the single-peer paths are used and that is said once on stderr — never a
// silent downgrade.
let peerMod;
function peerScope() {
  if (peerMod !== undefined) return peerMod;
  peerMod = null;
  for (const rel of ['./peer-scope.cjs', '../pre-compact/peer-scope.cjs']) {
    try { const m = require(rel); if (m && typeof m.mode === 'function' && typeof m.peerPath === 'function') { peerMod = m; break; } } catch { /* next */ }
  }
  return peerMod;
}
const warned = new Set();
function warnOnce(key, msg) { if (warned.has(key)) return; warned.add(key); try { process.stderr.write(msg + '\n'); } catch { /* no stderr */ } }
function hasRegistrations(proj) {
  try { return fs.readdirSync(path.join(proj, '.agent', 'peers'), { withFileTypes: true }).some((d) => d.isDirectory() && !d.name.startsWith('.') && fs.existsSync(path.join(proj, '.agent', 'peers', d.name, 'peer.json'))); } catch { return false; }
}
// { multi, ps } — never throws.
function peerMode(proj) {
  const ps = peerScope();
  if (!ps) {
    if (hasRegistrations(proj)) warnOnce('missing', '[peer-scope] peer-scope.cjs could not be loaded but .agent/peers/*/peer.json exists — using single-peer paths');
    return { multi: false, ps: null };
  }
  try { return { multi: ps.mode(proj) === 'multi', ps }; } catch { return { multi: false, ps: null }; }
}
// This checkout's registered agentId in a multi-peer repository, else null (no name, ambiguous, unregistered).
function peerAgentId(proj, env = process.env) {
  const { multi, ps } = peerMode(proj);
  if (!multi) return null;
  try {
    const w = ps.peerName(proj, env);
    if (!w.name || w.ambiguous || !ps.validName(w.name)) return null;
    const id = readJson(path.join(proj, '.agent', 'peers', w.name, 'peer.json'));
    return id && id.peer === w.name && typeof id.agentId === 'string' && id.agentId ? id.agentId : null;
  } catch { return null; }
}

// ---- config location (shared with reload-handoff and context-watch) ----------------------------
// REANCHOR_CONFIG → <project>/.agent/reanchor.json.
function configPath(proj, env = process.env) { return (env && env.REANCHOR_CONFIG) || path.join(proj, '.agent', 'reanchor.json'); }
const DEFAULT_CARD = path.join('.agent', 'compact-handoff.md');
const cleanList = (v) => (Array.isArray(v) ? v : (typeof v === 'string' ? [v] : [])).filter((p) => typeof p === 'string').map((p) => p.trim()).filter(Boolean);
// Where the standing card is — one function for every hook. Each purpose keeps the order its hook always had;
// what lives here once is the peer layer: in a multi-peer repository a location read from the common layer is
// not used (the resolver drops it), and the default is the peer's own card, or the holding area for a checkout
// with no usable name (unclaimed: true, so the caller can say so first).
//   reload    reload-handoff · pre-compact-snapshot: HANDOFF_PATH → reanchor `handoff` → default
//   reanchor  this guard's card: reanchor `handoff` → default
//   watch     context-watch (opt.watchCfg = its resolved config): CONTEXT_WATCH_HANDOFF_PATHS → `handoffPaths`
//             → `handoffPath` → reanchor `handoff` → default; entries are returned as written (relative or not)
// → { files: [string], unclaimed, reason } — never throws. `files` keeps each hook's exact string form.
function handoffPaths(proj, opt = {}) {
  const env = opt.env || process.env;
  const purpose = opt.for || 'reload';
  const cfgOf = () => (opt.cfg !== undefined ? opt.cfg : resolveConfig(proj, env).cfg);
  const fixed = (files) => ({ files, unclaimed: false, reason: null });
  try {
    if (purpose === 'watch') {
      const e = env.CONTEXT_WATCH_HANDOFF_PATHS;
      let l = typeof e === 'string' && e.trim() ? cleanList(e.split(path.delimiter)) : [];
      const wc = isObj(opt.watchCfg) ? opt.watchCfg : {};
      if (!l.length) l = cleanList(wc.handoffPaths);
      if (!l.length) l = cleanList(wc.handoffPath);
      if (!l.length) { const c = cfgOf(); if (c && typeof c.handoff === 'string') l = cleanList(c.handoff); }
      if (l.length) return fixed(l);
    } else {
      if (purpose === 'reload' && env.HANDOFF_PATH) return fixed([env.HANDOFF_PATH]);
      const c = cfgOf();
      if (c && typeof c.handoff === 'string' && c.handoff.trim()) return fixed([path.resolve(proj, c.handoff.trim())]);
    }
    const { multi, ps } = peerMode(proj);
    if (multi) {
      const r = ps.peerPath(proj, 'compact-handoff', { env });
      const f = purpose === 'watch' ? path.relative(proj, r.path).split(path.sep).join('/') : r.path;
      return { files: [f], unclaimed: !!r.unclaimed, reason: r.reason || null };
    }
  } catch { /* fall through to the default */ }
  return fixed([purpose === 'watch' ? DEFAULT_CARD.split(path.sep).join('/') : (purpose === 'reload' ? path.join(proj, DEFAULT_CARD) : path.resolve(proj, DEFAULT_CARD))]);
}
// The standing-card source for this guard (kept for callers of the earlier export).
function handoffPath(proj, cfg) { return handoffPaths(proj, { for: 'reanchor', cfg: cfg || null }).files[0]; }
// { path, cfg (object or null), enabled, handoff } — never throws. REANCHOR_CONFIG names one file and is read
// as-is (an explicit path is not merged). Otherwise, in a multi-peer repository, the config is the peer's
// resolved view (peer keys over common; the common `handoff` is not inherited).
function resolveConfig(proj, env = process.env) {
  const p = configPath(proj, env);
  let cfg = null;
  const pm = env && env.REANCHOR_CONFIG ? { multi: false } : peerMode(proj);
  if (pm.multi) {
    try { const r = pm.ps.resolve(proj, 'reanchor', { env }); cfg = isObj(r.value) ? r.value : null; }
    catch (e) { warnOnce('corrupt', '[peer-scope] reanchor config unreadable in this peer layer (' + String((e && e.code) || 'error') + ') — re-anchoring is off until it parses'); cfg = null; }
  } else {
    const j = readJson(p);
    cfg = isObj(j) ? j : null;
  }
  return { path: p, cfg, enabled: !!cfg && cfg.enabled !== false, handoff: handoffPath(proj, cfg) };
}
function userSettingsPath() { return path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'settings.json'); }

function loadContext(proj, opt = {}) {
  const { cfg, enabled } = resolveConfig(proj);
  if (!enabled) return null;
  let langDecl = null;
  const candidates = [
    [path.join(proj, '.claude', 'settings.local.json'), '.claude/settings.local.json'],
    [path.join(proj, '.claude', 'settings.json'), '.claude/settings.json'],
    [userSettingsPath(), 'user settings'],   // never print a home path
  ];
  for (const [p, label] of candidates) {
    const j = readJson(p);
    if (j && typeof j.language === 'string' && j.language.trim()) { langDecl = { value: j.language.trim(), from: label }; break; }
  }
  if (!langDecl && typeof cfg.language === 'string' && cfg.language.trim()) {
    langDecl = { value: cfg.language.trim(), from: process.env.REANCHOR_CONFIG ? 'REANCHOR_CONFIG' : '.agent/reanchor.json' };
  }
  const PROF = langDecl ? profileFor(langDecl.value) : null;
  // Multi-peer only (null otherwise, so a single-peer digest is unchanged): this checkout's agentId for the
  // {agentId} placeholder, and its own charter, which standingFrom reads before the common documents.
  let charter = null;
  const pm = peerMode(proj);
  if (pm.multi) { try { const r = pm.ps.peerPath(proj, 'peer-charter', {}); if (!r.unclaimed && fs.existsSync(r.path)) charter = r.path; } catch { /* none */ } }
  return {
    proj, cfg, langDecl, PROF, sid: opt.sid || null, agentId: peerAgentId(proj), charter,
    L: labelsFor(PROF, cfg),
    TH: { threshold: num(cfg.threshold, 0.15), minUnits: num(cfg.minUnits, 25) },
    COOLDOWN_MS: num(cfg.cooldownMin, num(cfg.cooldownMinutes, 10)) * 60e3,
    DIGEST_CAP: Math.min(num(cfg.maxDigestChars, 1800), DIGEST_HARD_CAP),
    INJECT_CAP: Math.min(num(cfg.maxInjectChars, 9400), INJECT_HARD_CAP),
  };
}

// Cut a string to at most n UTF-16 units without splitting a surrogate pair.
function clip(s, n) {
  s = String(s);
  if (s.length <= n) return s;
  let k = Math.max(0, n);
  if (k > 0 && /[\uD800-\uDBFF]/.test(s[k - 1])) k--;
  return s.slice(0, k);
}

// ---- deny list --------------------------------------------------------------------------------
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// { res: [RegExp], bad: [label] } — a deny entry that cannot be read or compiled is reported.
function denyList(ctx) {
  const { cfg, proj } = ctx; const res = []; const bad = [];
  const pats = asList(cfg.denyPatterns, true);
  if (!pats) bad.push('denyPatterns');
  else for (const p of pats) { try { res.push(new RegExp(p, 'g')); } catch { bad.push('denyPatterns'); } }
  if (cfg.denyFrom !== undefined && cfg.denyFrom !== null) {
    let j = null;
    try { j = JSON.parse(fs.readFileSync(path.resolve(proj, cfg.denyFrom), 'utf8')); } catch (e) { if (!(e && e.code === 'ENOENT')) bad.push('denyFrom'); }
    if (j !== null && !isObj(j)) bad.push('denyFrom');
    else if (j) {
      for (const p of (Array.isArray(j.patterns) ? j.patterns : [])) { try { res.push(new RegExp(p, 'g')); } catch { bad.push('denyFrom'); } }
      for (const n of (Array.isArray(j.names) ? j.names : [])) if (typeof n === 'string' && n.trim()) res.push(new RegExp(escapeRe(n.trim()), 'gi'));
    }
  }
  return { res, bad: [...new Set(bad)] };
}

// ---- rule lines derived from the governance documents (no hand copy) ---------------------------
// Remove bold marks, parentheticals that quote an example, quoted examples, and deny matches.
function stripExamples(s, deny) {
  let t = String(s).replace(/\*\*/g, '')
    .replace(/\([^()]*[「“"][^()]*\)/g, '')                  // parenthetical that quotes an example
    .replace(/「[^」]*」/g, '…').replace(/“[^”]*”/g, '…');
  for (const d of deny || []) { const re = d instanceof RegExp ? d : (() => { try { return new RegExp(d, 'g'); } catch { return null; } })(); if (re) t = t.replace(re, () => '…'); }
  return t.replace(/\s{2,}/g, ' ').trim();
}
function derivedStanding(ctx) {
  const { cfg, proj, L, PROF } = ctx; const out = [];
  const srcs = asList(cfg.standingFrom);
  if (!srcs) return [cfgErr(L, 'standingFrom')];
  if (!srcs.length) return out;
  const { res: deny, bad } = denyList(ctx);
  if (bad.length) return [`${cfgErr(L, bad.join(', '))} — ${L.denyWithheld}`];
  let cutRe;
  try { cutRe = new RegExp(cfg.sentenceEnd || (PROF && PROFILES[PROF].sentenceEnd) || DEFAULT_SENTENCE_END); } catch { cutRe = new RegExp(DEFAULT_SENTENCE_END); }
  srcs.forEach((src, i) => {
    const label = src && typeof src.file === 'string' ? src.file : `standingFrom[${i}]`;
    try {
      if (!isObj(src) || typeof src.file !== 'string' || !src.file) { out.push(cfgErr(L, label)); return; }
      const keys = asList(src.keys, true);
      if (!keys) { out.push(cfgErr(L, `${label} keys`)); return; }
      let doc; try { doc = fs.readFileSync(path.resolve(proj, src.file), 'utf8'); } catch { out.push(`(${src.file}: ${L.fileMissing})`); return; }
      const lines = doc.split(/\r?\n/);
      // Multi-peer: this peer's charter answers first; the common document answers what the charter does not say.
      let own = [];
      if (ctx.charter) { try { own = fs.readFileSync(ctx.charter, 'utf8').split(/\r?\n/); } catch { own = []; } }
      for (const key of keys) {
        try {
          if (typeof key !== 'string' || !key) { out.push(cfgErr(L, `${label} keys`)); continue; }
          const starts = (l) => l.trimStart().startsWith(`- **${key}**`);
          const hit = own.find(starts) || lines.find(starts);
          if (!hit) { out.push(`${key}: (${src.file} ${L.missing} — ${L.fix})`); continue; }
          let body = stripExamples(hit.replace(/^\s*-\s*\*\*[^*]+\*\*\s*[:：]?\s*/, ''), deny);
          const cut = body.search(cutRe);
          if (cut > 0 && cut < 160) body = body.slice(0, cut + 1);
          if (body.length > 160) body = clip(body, 157) + '…';
          out.push(`${stripExamples(key, deny)}: ${body}`);
        } catch { out.push(cfgErr(L, `${label} ${key}`)); }
      }
    } catch { out.push(cfgErr(L, label)); }
  });
  return out;
}

// ---- toggles: resolver first, markers for the rest -------------------------------------------
function pick(obj, dotted) { return String(dotted).split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj); }
function boardDir(proj) {
  for (const d of BOARD_DIRS) { try { if (fs.statSync(path.join(proj, d)).isDirectory()) return d; } catch {} }
  return null;
}
function markerPath(ctx, p) {
  let s = String(p);
  if (s.includes('{boardDir}')) { const b = boardDir(ctx.proj); if (!b) return null; s = s.split('{boardDir}').join(b); }
  if (s.includes('{session_id}')) s = s.split('{session_id}').join(safeId(ctx.sid));
  s = withAgentId(ctx, s);
  return path.resolve(ctx.proj, s);
}
// {agentId} → this checkout's registered agentId (multi-peer). Single-peer, or no value: left as written.
function withAgentId(ctx, s) { return ctx.agentId && String(s).includes('{agentId}') ? String(s).split('{agentId}').join(ctx.agentId) : s; }
function echoLevel(raw, agent) {
  let m; try { m = JSON.parse(raw); } catch { return 'off'; }
  const e = m && typeof m === 'object' ? m[agent] : undefined;
  if (!e) return 'off';
  if (typeof e === 'string') return e;
  return e.level || (e.on ? 'on' : 'off');
}
const fmtVal = (v) => clip(JSON.stringify(v === undefined ? null : v), 60);
// Throws on a malformed marker; callers turn that into a "(config format error: <label>)" line.
function markerLine(ctx, m) {
  if (!isObj(m) || typeof m.label !== 'string' || !m.label) throw new TypeError('marker');
  if (m.path !== undefined && m.path !== null && typeof m.path !== 'string') throw new TypeError('marker path');
  const fields = asList(m.fields, true);
  if (!fields) throw new TypeError('marker fields');
  const abs = m.path ? markerPath(ctx, m.path) : null;
  let raw = null; let stat = null;
  if (abs) { try { raw = fs.readFileSync(abs, 'utf8'); stat = fs.statSync(abs); } catch { raw = null; } }
  const age = m.mtimeAgeSec && stat ? ` age=${Math.max(0, Math.round((Date.now() - stat.mtimeMs) / 1000))}s` : '';
  if (m.kind === 'echo-mode') return `${m.label}: ${raw === null ? 'off' : echoLevel(raw, (m.agent && withAgentId(ctx, m.agent)) || process.env.ECHO_AGENT_ID || 'agent')}${age}`;
  if (raw === null) return `${m.label}: (${ctx.L.absent}${m.absentMeans !== undefined ? ` = ${m.absentMeans}` : ''})`;
  if (!fields.length) return `${m.label}: on${age}`;
  let j; try { j = JSON.parse(raw); } catch { return `${m.label}: (JSON ✗)`; }
  return `${m.label}: ` + fields.map((f) => `${String(f).split('.').pop()}=${fmtVal(pick(j, f))}`).join(' ') + age;
}
function markerLines(ctx, key, skip) {
  const list = asList(ctx.cfg[key]);
  if (!list) return [cfgErr(ctx.L, key)];
  const out = [];
  list.forEach((m, i) => {
    if (m && skip && skip.has(m.label)) return;
    try { out.push(markerLine(ctx, m)); } catch { out.push(cfgErr(ctx.L, (m && typeof m.label === 'string' && m.label) || `${key}[${i}]`)); }
  });
  return out;
}
function runResolver(ctx) {
  const c = ctx.cfg.resolver;
  if (c === undefined || c === null) return null;
  const r = typeof c === 'string' ? { script: c } : c;
  if (!isObj(r) || typeof r.script !== 'string' || !r.script) return { ok: false, script: 'resolver', format: true };
  try {
    const abs = path.resolve(ctx.proj, r.script);
    if (!fs.statSync(abs).isFile()) throw new Error('not a file');
    const args = Array.isArray(r.args) ? r.args.map(String) : ['--json'];
    const out = execFileSync(process.execPath, [abs, ...args, '--root', ctx.proj], { timeout: RESOLVER_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).toString();
    const j = JSON.parse(out);
    if (!isObj(j)) throw new Error('bad output');
    return { ok: true, script: r.script, j };
  } catch { return { ok: false, script: r.script }; }
}
function toggleLines(ctx) {
  const { L } = ctx; const out = []; let known = new Set();
  const res = runResolver(ctx);   // consulted FIRST: it wins for every toggle it knows
  if (res && res.ok) {
    try {
      const j = res.j;
      const resolved = isObj(j.resolved) ? j.resolved : {};
      known = new Set([...(Array.isArray(j.known) ? j.known : []), ...Object.keys(resolved), ...(isObj(j.provenance) ? Object.keys(j.provenance) : [])]);
      for (const [k, v] of Object.entries(resolved)) {
        out.push(`${k}: ${v && typeof v === 'object' ? Object.entries(v).filter(([, x]) => x !== undefined && x !== null).map(([a, b]) => `${a}=${fmtVal(b)}`).join(' ') : fmtVal(v)}`);
      }
    } catch { out.push(`(${L.noResolver}: ${res.script})`); }
  } else if (res && res.format) out.push(cfgErr(L, 'resolver'));
  else if (res) out.push(`(${L.noResolver}: ${res.script})`);
  out.push(...markerLines(ctx, 'markers', known));
  return out;
}

// ---- standing card (rule shared with reload-handoff) -------------------------------------------
// Locate the standing card in a handoff text. Outside fenced code only:
//   1. a line that is exactly <!-- standing-card:start --> … a line that is exactly
//      <!-- standing-card:end -->  → source 'markers' (both marker lines included);
//      a start line without an end line → 'markers-unterminated', up to the next heading of level ≤ 2;
//   2. else the first heading whose text contains `cardHeading` (leading #'s of the value are
//      ignored, so "## Standing card" and "Standing card" are the same setting), up to the next
//      heading of the same or a higher level → source 'heading';
//   3. else null.
// Returns { source, text, startLine, endLine } (endLine exclusive) or null.
function locateCard(text, cardHeading) {
  const lines = String(text).split('\n');
  let fence = null; let start = -1; const headings = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].replace(/\r$/, '');
    const f = FENCE_RE.exec(raw);
    if (f) {
      if (fence === null) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length && raw.trim() === f[1]) fence = null;
      continue;
    }
    if (fence !== null) continue;
    if (start < 0 && CARD_START_RE.test(raw)) { start = i; continue; }
    if (start >= 0 && CARD_END_RE.test(raw)) return { source: 'markers', text: lines.slice(start, i + 1).join('\n'), startLine: start, endLine: i + 1 };
    if (raw.length <= 400) { const h = HEADING_RE.exec(raw); if (h) headings.push({ i, level: h[1].length, text: h[2] }); }
  }
  if (start >= 0) {
    const next = headings.find((h) => h.i > start && h.level <= 2);
    const end = next ? next.i : lines.length;
    return { source: 'markers-unterminated', text: lines.slice(start, end).join('\n'), startLine: start, endLine: end };
  }
  const want = typeof cardHeading === 'string' ? cardHeading.replace(/^\s*#+\s*/, '').trim() : '';
  if (want) {
    const h = headings.find((x) => x.text.includes(want));
    if (h) {
      const next = headings.find((x) => x.i > h.i && x.level <= h.level);
      const end = next ? next.i : lines.length;
      return { source: 'heading', text: lines.slice(h.i, end).join('\n').replace(/\s+$/, ''), startLine: h.i, endLine: end };
    }
  }
  return null;
}
function readCard(ctx, file) {
  let s; try { s = fs.readFileSync(file || handoffPath(ctx.proj, ctx.cfg), 'utf8'); } catch { return null; }
  const c = locateCard(s, ctx.cfg.cardHeading);
  return c ? c.text : null;
}

// Tier 1. Fixed parts (reason, language, toggle values, state markers, pointers) are kept whole;
// derived rule lines fill the remaining budget, so a long governance document cannot push the
// VALUES out of the digest.
function buildDigest(ctx, reason, opt = {}) {
  const { cfg, langDecl, L } = ctx;
  const head = [`[re-anchor] ${reason}`];
  if (langDecl) head.push(`${L.lang}: ${langDecl.value} (${langDecl.from}) — ${L.langRule}`);
  const tail = [];
  const tl = toggleLines(ctx); if (tl.length) tail.push(`${L.toggles}: ` + tl.join(' · '));
  tail.push(...markerLines(ctx, 'stateMarkers'));
  const ptrs = asList(cfg.pointers, true);
  if (!ptrs) tail.push(cfgErr(L, 'pointers'));
  else if (ptrs.length) tail.push(`${L.rules}: ` + ptrs.map(String).join(' · '));
  const cap = ctx.DIGEST_CAP;
  const derived = derivedStanding(ctx).slice(0, 12).map((s) => `- ${s}`);
  const fixedLen = head.join('\n').length + (tail.length ? 1 + tail.join('\n').length : 0);
  const mid = [];
  let used = fixedLen;
  for (let i = 0; i < derived.length; i++) {
    const omitted = derived.length - i;
    const note = `- …(${omitted} ${L.more})`;
    const restNeedsNote = i < derived.length - 1;
    const need = 1 + derived[i].length + (restNeedsNote ? 1 + note.length : 0);
    if (used + need > cap) { if (used + 1 + note.length <= cap) { mid.push(note); used += 1 + note.length; } break; }
    mid.push(derived[i]); used += 1 + derived[i].length;
  }
  let s = [...head, ...mid, ...tail].join('\n');
  if (s.length > cap) s = clip(s, Math.max(0, cap - 7)) + '\n…(cap)';
  if (opt.withCard) {
    let card = null; try { card = readCard(ctx); } catch {}
    if (card) {
      const room = ctx.INJECT_CAP - s.length - 2;
      if (room > 12) s += '\n\n' + (card.length > room ? clip(card, room - 8) + '\n…(cap)' : card);
    }
  }
  return s;
}
// buildDigest that cannot throw: on an unexpected failure the reason and language line still go out.
function safeDigest(ctx, reason, opt) {
  try { return buildDigest(ctx, reason, opt); } catch {
    const lines = [`[re-anchor] ${reason}`];
    if (ctx.langDecl) lines.push(`${ctx.L.lang}: ${ctx.langDecl.value} (${ctx.langDecl.from}) — ${ctx.L.langRule}`);
    lines.push(cfgErr(ctx.L, 'digest'));
    return clip(lines.join('\n'), DIGEST_HARD_CAP);
  }
}

// ---- per-session state --------------------------------------------------------------------------
function stateDir(proj) { return process.env.REANCHOR_STATE_DIR || path.join(proj, '.agent', '.reanchor-state'); }
function safeId(s) { return String(s || 'nosession').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80); }
const statePath = (proj, sid) => path.join(stateDir(proj), safeId(sid) + '.ra-state.json');
const injectRecordPath = (proj, sid) => path.join(stateDir(proj), safeId(sid) + '.ra-inject.json');
// A damaged state file degrades to an empty state instead of throwing later.
function loadState(proj, sid) {
  const j = readJson(statePath(proj, sid));
  const st = isObj(j) ? j : {};
  st.sessionId = sid;
  st.seen = Array.isArray(st.seen) ? st.seen.filter((x) => typeof x === 'string') : [];
  st.finalTails = Array.isArray(st.finalTails) ? st.finalTails.filter((x) => typeof x === 'string') : [];
  if (!isObj(st.pending) || typeof st.pending.id !== 'string') st.pending = null;
  return st;
}
function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, text);
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); return; } catch (e) {
      // Windows: rename over a file another process has open can fail transiently.
      if (i >= 20 || !/^(EPERM|EACCES|EBUSY)$/.test(e.code)) { try { fs.unlinkSync(tmp); } catch {} throw e; }
      const until = Date.now() + 5; while (Date.now() < until) { /* short spin */ }
    }
  }
}
function saveState(proj, sid, st) { try { atomicWrite(statePath(proj, sid), JSON.stringify(st)); } catch {} }
function readInjectRecord(proj, sid) { const r = readJson(injectRecordPath(proj, sid)); return isObj(r) ? r : {}; }
function lastInjectAt(proj, sid, st) { return Math.max(num(st && st.lastInjectAt, 0), num(readInjectRecord(proj, sid).at, 0)); }
const claimPath = (proj, sid, key) => path.join(stateDir(proj), `${safeId(sid)}.ra-claim-${safeId(key)}`);
// Exclusive create: of N parallel copies of the same hook, exactly one wins a given key.
function claim(proj, sid, key) {
  try {
    fs.mkdirSync(stateDir(proj), { recursive: true });
    const fd = fs.openSync(claimPath(proj, sid, key), 'wx');
    try { fs.writeSync(fd, String(Date.now())); } finally { fs.closeSync(fd); }
    return true;
  } catch { return false; }
}
// One compaction = one claim: a 60-second bucket; a claim in the previous bucket also counts, so
// two copies that straddle a bucket edge still emit once.
function claimCompact(proj, sid, now = Date.now()) {
  const b = Math.floor(now / COMPACT_BUCKET_MS);
  try { if (now - fs.statSync(claimPath(proj, sid, `compact-${b - 1}`)).mtimeMs < COMPACT_BUCKET_MS) return false; } catch {}
  return claim(proj, sid, `compact-${b}`);
}

// ---- observation ------------------------------------------------------------------------------------
const normText = (t) => String(t || '').replace(/\s+/g, ' ').trim();
const tailHash = (t) => crypto.createHash('sha1').update(normText(t).slice(-200)).digest('hex').slice(0, 16);
// Deterministic episode id: every copy of the hook that observes the same drifted message computes
// the same id (session + message key + injections so far), so they contend for one claim.
const episodeId = (sid, key, n) => crypto.createHash('sha1').update(`${sid}\n${key}\n${n}`).digest('hex').slice(0, 20);

// `key` names the message: 'id:<message id>' from the transcript, 'tail:<hash>' for
// last_assistant_message (which carries no id).
function observe(ctx, st, text, where, key) {
  if (!ctx.PROF || !text) return null;
  const m = measure(text, ctx.PROF);
  const v = verdict(m, { prof: ctx.PROF, ...ctx.TH });
  if (v === 'drift') {
    if (!st.pending) st.pending = { id: episodeId(ctx.sid, key, ctx.injectN || 0), key, where, share: Number((m.share || 0).toFixed(2)), units: m.units };
  } else if (v === 'ok') st.pending = null;
  st.lastVerdict = v; return v;
}

// Lines of a file from the end: { start, end, buf } (buf null for a line longer than maxLine, which
// is skipped over without being buffered). Stops after maxBytes have been scanned.
function* linesFromEnd(fd, size, { block = TAIL_BLOCK, maxLine = TAIL_MAX_LINE, maxBytes = TAIL_MAX_BYTES } = {}) {
  const buf = Buffer.alloc(block);
  let pos = size, lineEnd = size, chunks = [], len = 0, big = false, scanned = 0;
  const take = (a, b) => {
    if (big || b <= a) return;
    len += b - a;
    if (len > maxLine) { big = true; chunks = []; return; }
    chunks.unshift(Buffer.from(buf.subarray(a, b)));
  };
  while (pos > 0) {
    if (scanned >= maxBytes) return;
    const n = Math.min(block, pos); pos -= n; scanned += n;
    fs.readSync(fd, buf, 0, n, pos);
    let hi = n;
    while (hi > 0) {
      const k = buf.lastIndexOf(10, hi - 1);
      if (k < 0) break;
      take(k + 1, hi);
      yield { start: pos + k + 1, end: lineEnd, buf: big ? null : Buffer.concat(chunks) };
      lineEnd = pos + k; chunks = []; len = 0; big = false; hi = k;
    }
    take(0, hi);
  }
  yield { start: 0, end: lineEnd, buf: big ? null : Buffer.concat(chunks) };
}
function readRange(fd, start, n) { const b = Buffer.alloc(n); const got = fs.readSync(fd, b, 0, n, start); return b.subarray(0, got).toString('utf8'); }

// Assistant texts in the transcript tail not yet measured, oldest first. Stops at the newest
// message id already measured; skips a message whose text was already measured as a turn-final
// (last_assistant_message) even when the transcript did not yet hold it at that Stop. Large
// non-assistant lines (tool results, images) are stepped over without being read into memory.
function unmeasuredAssistantTexts(tPath, st, limit) {
  const out = [];
  if (!tPath || typeof tPath !== 'string') return out;
  const finals = new Set(st.finalTails);
  let fd = null;
  try {
    fd = fs.openSync(tPath, 'r');
    const size = fs.fstatSync(fd).size;
    for (const ln of linesFromEnd(fd, size)) {
      if (out.length >= limit) break;
      let l;
      if (ln.buf) l = ln.buf.toString('utf8');
      else {
        const n = ln.end - ln.start;
        if (n > BIG_ASSISTANT_MAX) continue;
        const edge = Math.min(4096, n);
        if (!ASSISTANT_MARK_RE.test(readRange(fd, ln.start, edge)) && !ASSISTANT_MARK_RE.test(readRange(fd, ln.end - edge, edge))) continue;
        l = readRange(fd, ln.start, n);
      }
      if (!l || l.indexOf('"assistant"') < 0) continue;
      let o; try { o = JSON.parse(l); } catch { continue; }
      if (!o || o.type !== 'assistant' || o.isSidechain || !o.message || !Array.isArray(o.message.content)) continue;
      const t = o.message.content.filter((c) => c && c.type === 'text').map((c) => String(c.text || '')).join('\n');
      if (!t.trim()) continue;
      const id = typeof o.message.id === 'string' && o.message.id ? o.message.id : `line-${tailHash(l)}`;
      if (st.seen.includes(id)) break;   // everything older was measured already
      const prev = out.find((x) => x.id === id);
      if (prev) prev.t = t + '\n' + prev.t; else out.push({ id, t });
    }
  } catch {} finally { if (fd !== null) { try { fs.closeSync(fd); } catch {} } }
  st.seen = [...st.seen, ...out.map((x) => x.id)].slice(-50);
  return out.reverse().filter((x) => !finals.has(tailHash(x.t)));
}

function maybeInject(ctx, st, sid, event) {
  if (!st.pending) return false;
  const now = Date.now();
  if (now - lastInjectAt(ctx.proj, sid, st) < ctx.COOLDOWN_MS) return false;
  const p = st.pending;
  const rec = readInjectRecord(ctx.proj, sid);
  // A message that another copy already injected for (seen through a stale state load) is done.
  if (typeof p.key === 'string' && p.key.startsWith('id:') && rec.key === p.key) { st.pending = null; return false; }
  // Build first, claim second: a digest failure must not burn the episode.
  const text = safeDigest(ctx, `${ctx.L.drift} (${p.where}, share ${p.share}, ${p.units})`, { withCard: ctx.cfg.injectCard !== false });
  if (!claim(ctx.proj, sid, p.id)) { st.pending = null; return false; }
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: text } }));
  st.lastInjectAt = now; st.injections = (st.injections || 0) + 1; st.pending = null;
  try { atomicWrite(injectRecordPath(ctx.proj, sid), JSON.stringify({ at: now, episode: p.id, key: p.key || null, n: num(rec.n, 0) + 1 })); } catch {}
  return true;
}

// Deletes only this hook's own files (STATE_NAME_RE) older than 7 days.
function gc(proj, now = Date.now()) {
  const d = stateDir(proj); let removed = 0;
  let names; try { names = fs.readdirSync(d); } catch { return 0; }
  for (const n of names) {
    if (!STATE_NAME_RE.test(n)) continue;
    const f = path.join(d, n);
    try { const s = fs.statSync(f); if (s.isFile() && now - s.mtimeMs > GC_AGE_MS) { fs.unlinkSync(f); removed++; } } catch {}
  }
  return removed;
}

// ---- hook entry ------------------------------------------------------------------------------------------
function readStdin() {
  const chunks = []; const buf = Buffer.alloc(1 << 20);
  for (;;) {
    let n;
    try { n = fs.readSync(0, buf, 0, buf.length, null); } catch (e) {
      if (e.code === 'EAGAIN') { const until = Date.now() + 2; while (Date.now() < until) { /* wait */ } continue; }
      if (e.code === 'EOF') break;
      throw e;
    }
    if (!n) break;
    chunks.push(Buffer.from(buf.subarray(0, n)));
  }
  return Buffer.concat(chunks).toString('utf8');
}

const MODES = ['observe', 'batch', 'prompt', 'compact', 'gc', 'subagent', 'digest'];
function main(argv = process.argv) {
  const flag = argv.find((a) => MODES.some((m) => a === `--${m}`));
  const MODE = flag ? flag.slice(2) : 'digest';
  // Inert fast path: with a known project dir and no config, do not even read stdin.
  const envProj = process.env.CLAUDE_PROJECT_DIR;
  if (envProj && !fs.existsSync(configPath(envProj))) return;
  let input = {};
  if (MODE !== 'digest' && MODE !== 'gc') { try { input = JSON.parse(readStdin() || '{}') || {}; } catch { input = {}; } }
  if (!isObj(input)) input = {};
  const proj = envProj || (typeof input.cwd === 'string' && input.cwd) || process.cwd();
  const sid = typeof input.session_id === 'string' && input.session_id ? input.session_id : null;

  if (MODE === 'subagent') {   // SubagentStart carries agent_id by definition: language line only
    const ctx = loadContext(proj); if (!ctx) return;
    if (!ctx.langDecl || ctx.cfg.subagentLine === false) return;
    const aid = typeof input.agent_id === 'string' && input.agent_id ? input.agent_id : null;
    if (sid && aid && !claim(proj, sid, `sub-${aid}`)) return;   // a second registration of this hook
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: `${ctx.L.subagent}: ${ctx.langDecl.value} — ${ctx.L.langRule}` } }));
    return;
  }
  if (input.agent_id) return;   // fired inside a subagent: never observe into or consume the main session's state
  const ctx = loadContext(proj, { sid }); if (!ctx) return;

  if (MODE === 'digest') { process.stdout.write(safeDigest(ctx, ctx.L.manual) + '\n'); return; }
  if (MODE === 'gc') { gc(proj); return; }
  if (MODE === 'compact') {
    if (sid && !claimCompact(proj, sid)) return;   // a second registration of this hook
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: safeDigest(ctx, ctx.L.compact) } }));
    if (sid) { const st = loadState(proj, sid); st.pending = null; st.compactAt = Date.now(); saveState(proj, sid, st); }
    return;
  }
  if (!sid) return;   // state is per session; without a session id there is nothing to scope it to
  const st = loadState(proj, sid);
  ctx.injectN = num(readInjectRecord(proj, sid).n, 0);
  if (MODE === 'observe') {   // Stop: never blocks; observes even when stop_hook_active
    const lam = typeof input.last_assistant_message === 'string' && input.last_assistant_message.trim() ? input.last_assistant_message : null;
    const lamTail = lam ? tailHash(lam) : null;
    for (const x of unmeasuredAssistantTexts(input.transcript_path, st, 20)) {
      if (lamTail && tailHash(x.t) === lamTail) continue;   // the final chunk is measured once, from last_assistant_message
      observe(ctx, st, x.t, 'turn', `id:${x.id}`);
    }
    if (lam) { observe(ctx, st, lam, 'turn-final', `tail:${lamTail}`); st.finalTails = [...st.finalTails.filter((h) => h !== lamTail), lamTail].slice(-20); }
    saveState(proj, sid, st); return;
  }
  if (MODE === 'batch') {
    for (const x of unmeasuredAssistantTexts(input.transcript_path, st, 5)) observe(ctx, st, x.t, 'mid-turn', `id:${x.id}`);
    maybeInject(ctx, st, sid, 'PostToolBatch'); saveState(proj, sid, st); return;
  }
  if (MODE === 'prompt') { maybeInject(ctx, st, sid, 'UserPromptSubmit'); saveState(proj, sid, st); return; }
}

if (require.main === module) {
  process.stdout.on('error', () => {});   // a reader that went away must not turn into a crash
  try { main(); } catch {}
  process.exitCode = 0;                    // natural exit: pending stdout is flushed first
}
module.exports = {
  loadContext, buildDigest, safeDigest, readCard, locateCard, derivedStanding, toggleLines, stripExamples, markerLine,
  boardDir, echoLevel, labelsFor, LABELS, configPath, handoffPath, handoffPaths, resolveConfig, stateDir, safeId, gc,
  peerMode, peerAgentId,
  measure, verdict, profileFor,
  DIGEST_HARD_CAP, INJECT_HARD_CAP, CARD_START, CARD_END, CARD_START_RE, CARD_END_RE, BOARD_DIRS, STATE_NAME_RE,
};
