#!/usr/bin/env node
// context-watch.cjs — Stop-hook context-threshold handoff guard (Constellation v2.4.68).
//
// Mode: once context usage crosses a threshold (default 75%), require the compact-handoff
// card to be updated every turn until compaction — the /before-compact discipline becomes
// continuous instead of a single pre-compact moment, so an auto-compact can never land on a
// stale card. Registered as a Claude Code Stop hook; other harnesses implement the same
// contract at their turn-end hook point.
//
// Measurement: the harness does not expose context% to hooks, but the session transcript
// (JSONL) carries per-assistant-turn API usage. Context size = input_tokens +
// cache_read_input_tokens + cache_creation_input_tokens + output_tokens of the LAST
// non-sidechain assistant entry (sidechain = subagent context, not the main window).
// Window = max(declared window, session max observed context) — the observed max is a hard
// lower bound of the true window (context can never exceed it), which self-corrects an
// under-declared window on large-context models; the observed floor resets per session id
// (a new session may run a smaller-window model).
//
// Behavior at each Stop:
//   ratio < threshold           → disarm silently (compaction naturally disarms the mode).
//   ratio ≥ threshold:
//     stop_hook_active          → never re-block in the same stop chain (loop guard);
//                                 advance the turn baseline, note the mode in systemMessage.
//     a listed card edited this turn and still OVER the budget after the edit
//                               → block asking to shrink it, whatever else was updated this turn
//                                 (a log append or another card does not excuse it): the card is
//                                 what compaction re-injects, so a guard that rewarded every edit
//                                 made the card grow each turn.
//     handoff updated this turn → pass (mtime newer than previous turn-end baseline). An update
//                                 is: an edit of ANY listed card that leaves it within the
//                                 budget, or an append to a handoff log next to a listed card
//                                 (handoff-archive/log-YYYY-MM.md for this month or last month —
//                                 not re-injected, so it may grow).
//     else                      → block ONCE with instructions: first crossing asks for the
//                                 full /before-compact pass, later turns ask for the turn's
//                                 delta only; when a listed card is over the budget the block
//                                 asks to shrink it instead (history → the log). Soft-strong:
//                                 exactly one nudge per turn.
//
// Config (optional): .agent/context-watch.json under CLAUDE_PROJECT_DIR (override path via
// CONTEXT_WATCH_FILE): { enabled, threshold (0.75), window (200000), handoffPaths
// ([".agent/compact-handoff.md"]), handoffBudget (9500) }. Absent file = defaults (registering
// the hook is the opt-in); a file that is not a JSON object (null, an array, a number) = defaults.
//   handoffPaths — every card a session may keep (e.g. a second card for a session that keeps its
//     own file next to the shared one); an update of any of them counts. A single string is read
//     as a one-item list. The single-path key handoffPath (string) is read when handoffPaths is
//     absent or holds no usable path (an empty list included). Env
//     CONTEXT_WATCH_HANDOFF_PATHS (list separated by the platform path delimiter, «;» on Windows
//     and «:» elsewhere) replaces the configured list when non-empty — set it per seat.
//     Relative paths resolve against CLAUDE_PROJECT_DIR.
//   handoffBudget — whole-file size limit of a card in characters (UTF-16 code units, i.e. JS
//     string length); 0 turns the budget gate off. The card is what reload-handoff.cjs re-injects,
//     so the value is read the way that hook reads its RELOAD_BUDGET: an integer ≥ 0 (a number, or
//     a string of one), anything else → the default 9500, capped at the 10,000-character hook
//     output cap (a larger budget would pass a card that the reload then cuts to a digest).
//     Source order: env CONTEXT_WATCH_HANDOFF_BUDGET → env RELOAD_BUDGET (when the first is unset,
//     so both hooks share one knob) → config handoffBudget → default. The first source that is
//     set decides, even when its value is invalid (→ default), as in reload-handoff.cjs.
// State: .agent/.context-watch-state/<session>.json (git-ignore the folder) — armed flag,
// turn baseline, observed max — ONE FILE PER SESSION. Several sessions often share one
// workspace, and with a single project-wide file each Stop of a session below the threshold
// replaced the state of a session above it (different session id → reset): the high session
// lost its turn baseline, so «card updated this turn» could never become true and every turn
// was blocked with the first-crossing message, card updates notwithstanding. A session now
// reads and writes only its own file; files untouched for 7 days are pruned. The legacy
// single file (.agent/.context-watch-state.json) is ignored and can be deleted.
// Limit: the handoff card itself is shared and edits are detected by mtime, not by session, so another
// session's card edit also counts as «updated this turn» here.
// For the same reason an over-budget card that was NOT edited this turn only warns; it does not
// veto an update of another listed card or of the log (the session that updated those may not own
// the big card) — the pass message still names it. An over-budget card that WAS edited this turn
// blocks — whichever session edited it within this turn; any session can shrink a shared card, so the
// block can always be lifted. The log is detected by mtime, like
// the card; a rewrite of the log counts the same as an append. Only this month's and last month's
// log names count (local and UTC clocks both), so a file under an arbitrary month name does not.
'use strict';
const fs = require('fs');
const path = require('path');

let input = {};
try { const o = JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); if (o && typeof o === 'object' && !Array.isArray(o)) input = o; } catch {}   // null/array stdin → {}

const projDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const cfgPath = process.env.CONTEXT_WATCH_FILE || path.join(projDir, '.agent', 'context-watch.json');
// reanchor-guard.cjs beside this file carries the peer layer and the one card-location function every hook
// shares. Optional: without it the single-peer reading below runs (and a repository with peer registrations
// is told so on stderr — never a silent downgrade).
let RG = null;
try { const m = require('./reanchor-guard.cjs'); if (m && typeof m.handoffPaths === 'function' && typeof m.peerMode === 'function') RG = m; } catch {}
const PM = RG ? RG.peerMode(projDir) : { multi: false };
let cfg = {};
if (!process.env.CONTEXT_WATCH_FILE && PM.multi) {
  // Multi-peer: this peer's view (peer keys over common; the common handoffPath(s) are not inherited).
  try { const r = PM.ps.resolve(projDir, 'context-watch', {}); if (r.value && typeof r.value === 'object' && !Array.isArray(r.value)) cfg = r.value; }
  catch (e) { try { process.stderr.write('[context-watch] peer config unreadable (' + String((e && e.code) || 'error') + ') — defaults used\n'); } catch {} }
} else {
  try { const o = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); if (o && typeof o === 'object' && !Array.isArray(o)) cfg = o; } catch {}
  if (!RG) {
    try {
      const pd = path.join(projDir, '.agent', 'peers');
      if (fs.readdirSync(pd, { withFileTypes: true }).some((d) => d.isDirectory() && !d.name.startsWith('.') && fs.existsSync(path.join(pd, d.name, 'peer.json')))) {
        process.stderr.write('[context-watch] reanchor-guard.cjs (peer layer) could not be loaded but .agent/peers/*/peer.json exists — single-peer paths used\n');
      }
    } catch {}
  }
}
if (cfg.enabled === false) process.exit(0);
const threshold = Number(cfg.threshold) > 0 ? Number(cfg.threshold) : 0.75;
const cfgWindow = Number(cfg.window) > 0 ? Number(cfg.window) : 200000;
const DEFAULT_HANDOFF = '.agent/compact-handoff.md';
const DEFAULT_BUDGET = 9500;
const HOOK_CAP = 10000;   // harness cap on one hook's plain stdout — reload-handoff.cjs caps its budget here
function cleanList(v) {
  const arr = typeof v === 'string' ? [v] : Array.isArray(v) ? v : [];
  return arr.filter((p) => typeof p === 'string').map((p) => p.trim()).filter(Boolean);
}
// reanchor.json `handoff` (REANCHOR_CONFIG → <project>/.agent/reanchor.json): when this guard has no list of its
// own, it watches the card the reload and reanchor hooks were pointed at, not a default file nobody writes.
function reanchorHandoff() {
  try {
    const o = JSON.parse(fs.readFileSync(process.env.REANCHOR_CONFIG || path.join(projDir, '.agent', 'reanchor.json'), 'utf8'));
    return (o && typeof o === 'object' && !Array.isArray(o)) && typeof o.handoff === 'string' ? o.handoff : '';
  } catch { return ''; }
}
function listHandoffs() {
  const env = process.env.CONTEXT_WATCH_HANDOFF_PATHS;
  let list = [];
  // The order lives in reanchor-guard.cjs handoffPaths({ for: 'watch' }) — the copy below is its fallback.
  if (RG) { try { list = cleanList(RG.handoffPaths(projDir, { for: 'watch', watchCfg: cfg }).files); } catch { list = []; } }
  if (!list.length && typeof env === 'string' && env.trim()) list = cleanList(env.split(path.delimiter));
  if (!list.length) list = cleanList(cfg.handoffPaths);
  if (!list.length) list = cleanList(cfg.handoffPath);
  if (!list.length) list = cleanList(reanchorHandoff());   // the card reload-handoff.cjs and reanchor-guard.cjs use
  if (!list.length) list = [DEFAULT_HANDOFF];
  const seen = new Set(), out = [];
  for (const rel of list) { const abs = path.resolve(projDir, rel); const k = process.platform === 'win32' ? abs.toLowerCase() : abs; if (!seen.has(k)) { seen.add(k); out.push({ rel, abs }); } }
  return out;
}
// Same rule as resolveBudget in reload-handoff.cjs (integer ≥ 0, else default, capped at HOOK_CAP).
function resolveBudget(raw) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return DEFAULT_BUDGET;   // true → 1 is not a budget
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) return DEFAULT_BUDGET;
  return Math.min(n, HOOK_CAP);   // 0 = gate off
}
function readBudget() {
  const isSet = (v) => v !== undefined && v !== null && String(v).trim() !== '';
  for (const v of [process.env.CONTEXT_WATCH_HANDOFF_BUDGET, process.env.RELOAD_BUDGET, cfg.handoffBudget]) {
    if (isSet(v)) return resolveBudget(v);
  }
  return DEFAULT_BUDGET;
}
const handoffs = listHandoffs();
const handoffBudget = readBudget();
// The bound that matters is the one reload-handoff.cjs applies: it reloads a card whole only when the card is
// within ITS budget (RELOAD_BUDGET, default 9500) AND its header line plus the card fit the hook cap. So a
// card's effective budget here is the smallest of this guard's budget, the reload budget and
// HOOK_CAP − header — «passes here» then implies «reloaded whole». 0 keeps the gate off.
const reloadBudget = (() => { const v = process.env.RELOAD_BUDGET; return v !== undefined && String(v).trim() !== '' ? resolveBudget(v) : DEFAULT_BUDGET; })();
function budgetFor(abs) {
  if (!handoffBudget) return 0;
  const header = ('[post-compact reload] ' + abs + '\n\n').length;
  return Math.max(1, Math.min(handoffBudget, reloadBudget || HOOK_CAP, HOOK_CAP - header));
}
const handoffRel = handoffs.map((h) => h.rel).join(' 또는 ');   // one path → the same text as before
const stateDir = path.join(projDir, '.agent', '.context-watch-state');
const sid = String(input.session_id || 'no-session').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 128) || 'no-session';
const statePath = path.join(stateDir, sid + '.json');
const PRUNE_MS = 7 * 24 * 3600 * 1000;

const tPath = input.transcript_path;
if (!tPath || !fs.existsSync(tPath)) process.exit(0);

// Tail-read the transcript (last 1 MB is plenty for the latest turns).
let tail = '';
try {
  const st = fs.statSync(tPath);
  const want = Math.min(st.size, 1024 * 1024);
  const fd = fs.openSync(tPath, 'r');
  const buf = Buffer.alloc(want);
  fs.readSync(fd, buf, 0, want, st.size - want);
  fs.closeSync(fd);
  tail = buf.toString('utf8');
  if (want < st.size) tail = tail.slice(tail.indexOf('\n') + 1);   // drop the partial first line
} catch { process.exit(0); }

let lastCtx = 0, localMax = 0;
for (const l of tail.split('\n')) {
  if (!l || l.indexOf('"usage"') < 0) continue;
  let o; try { o = JSON.parse(l); } catch { continue; }
  if (o.type !== 'assistant' || o.isSidechain || !o.message || !o.message.usage) continue;
  const u = o.message.usage;
  const c = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.output_tokens || 0);
  lastCtx = c; if (c > localMax) localMax = c;
}
if (!lastCtx) process.exit(0);

let state = {};
try { const o = JSON.parse(fs.readFileSync(statePath, 'utf8')); if (o && typeof o === 'object' && !Array.isArray(o)) state = o; } catch {}   // null/array state → fresh
if (state.sessionId !== input.session_id) state = { sessionId: input.session_id, maxCtx: 0 };   // observed floor is per-session (model/window may differ)
state.maxCtx = Math.max(state.maxCtx || 0, localMax);

const window = Math.max(cfgWindow, state.maxCtx);
const ratio = lastCtx / window;
const pct = Math.round(ratio * 100);
const thrPct = Math.round(threshold * 100);
const now = Date.now();

function save(patch) {
  try { fs.mkdirSync(stateDir, { recursive: true }); fs.writeFileSync(statePath, JSON.stringify({ ...state, ...patch, lastRatio: Number(ratio.toFixed(4)), updatedAt: now }, null, 1)); } catch {}
  // Prune other sessions' files only when stale (a live session's file is rewritten every Stop).
  try { for (const f of fs.readdirSync(stateDir)) { const p = path.join(stateDir, f); if (p !== statePath && f.endsWith('.json') && now - fs.statSync(p).mtimeMs > PRUNE_MS) fs.unlinkSync(p); } } catch {}
}
function out(obj) { process.stdout.write(JSON.stringify(obj)); process.exit(0); }

if (ratio < threshold) { save({ armed: false, lastStopTs: now }); process.exit(0); }

if (input.stop_hook_active) {
  save({ armed: true, lastStopTs: now });
  out({ systemMessage: `[handoff-guard] 컨텍스트 ${pct}% ≥ ${thrPct}% — compact 전 모드 유지 (이번 턴 nudge 완료)` });
}

const base = state.lastStopTs || 0;
const mtimeOf = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } };
// Card size in characters. A file whose byte size is within the budget is within it in characters
// too (every UTF-16 code unit takes at least one UTF-8 byte), so only a large card is read.
function cardChars(p, budget) {
  let st; try { st = fs.statSync(p); } catch { return 0; }
  if (!budget || st.size <= budget) return st.size;
  try { return fs.readFileSync(p, 'utf8').length; } catch { return 0; }
}
const overBudget = [];   // listed cards over the budget right now (edited this turn or not)
let cardUpdated = false, overEdited = false;
for (const h of handoffs) {
  const edited = base > 0 && mtimeOf(h.abs) > base;
  const budget = budgetFor(h.abs);
  const chars = budget ? cardChars(h.abs, budget) : 0;
  const over = budget > 0 && chars > budget;
  if (over) overBudget.push({ rel: h.rel, chars, budget });
  if (edited && !over) cardUpdated = true;
  if (edited && over) overEdited = true;
}
// Handoff log appends: handoff-archive/log-YYYY-MM.md next to any listed card, for this month or last
// month by the local clock or by UTC (a turn may cross a month boundary, and the file name follows
// whatever clock wrote it). Other month names do not count — creating log-1999-01.md is not a log entry.
function logNames(t) {
  const names = new Set();
  const d = new Date(t);
  for (const [y, m] of [[d.getFullYear(), d.getMonth()], [d.getUTCFullYear(), d.getUTCMonth()]]) {
    for (const back of [0, 1]) {
      const yy = m - back < 0 ? y - 1 : y, mm = (m - back + 12) % 12;
      names.add('log-' + String(yy).padStart(4, '0') + '-' + String(mm + 1).padStart(2, '0') + '.md');
    }
  }
  return [...names];
}
let logUpdated = false;
if (base > 0) {
  const dirs = [...new Set(handoffs.map((h) => path.join(path.dirname(h.abs), 'handoff-archive')))];
  const names = logNames(now);
  for (const d of dirs) {
    if (names.some((n) => mtimeOf(path.join(d, n)) > base)) { logUpdated = true; break; }
  }
}
// An over-budget card edited this turn is not excused by any other update this turn.
const updatedThisTurn = (cardUpdated || logUpdated) && !overEdited;
const firstArm = !state.armed;
const overText = overBudget.map((o) => `${o.rel} ${o.chars}자`).join(', ');
const budgetText = overBudget.length ? String(Math.min(...overBudget.map((o) => o.budget))) : String(handoffBudget);

if (updatedThisTurn) {
  save({ armed: true, lastStopTs: now });
  const what = cardUpdated ? 'handoff 카드' : 'handoff 로그';
  const warn = overBudget.length ? ` — 단 예산 ${budgetText}자 초과 카드가 있어요(${overText}): 줄여 주세요` : '';
  out({ systemMessage: `[handoff-guard] 컨텍스트 ${pct}% — ${what} 이번 턴 갱신 확인 (compact 전 모드 계속)${warn}` });
}

save({ armed: true, lastNudgeTs: now });   // lastStopTs 미갱신 — 턴이 아직 안 끝났으므로 다음 평가 기준 유지
const shrink = overBudget.length
  ? `handoff 카드가 예산 ${budgetText}자를 넘어요(${overText})${overEdited ? ' — 예산을 넘긴 채로 둔 편집은 갱신으로 치지 않아요' : ''}. 카드를 ${budgetText}자 이하로 줄이세요: 진행 상태는 덮어쓰고, 지난 이력·서사는 카드 옆 handoff-archive/log-YYYY-MM.md 에 덧붙이세요(이 로그는 재주입되지 않고, 덧붙이기도 갱신으로 쳐요).`
  : '';
const reason = firstArm
  ? `[handoff-guard] 컨텍스트 사용률 ${pct}% — 임계 ${thrPct}% 도달, compact 전 모드 진입. /before-compact 절차(관행화 → 휘발 디테일 스캔 → 상시 카드 갱신 → durable 승격)를 지금 수행해 ${handoffRel} 를 갱신한 뒤 턴을 마치세요. 이후 compact 까지 매 턴 진행분을 카드에 반영해야 통과해요.${shrink ? ' ' + shrink : ''}`
  : shrink
    ? `[handoff-guard] 컨텍스트 ${pct}% (compact 전 모드). ${shrink} 그 뒤 턴을 마치세요.`
    : `[handoff-guard] 컨텍스트 ${pct}% (compact 전 모드). 이번 턴 진행분이 handoff 카드에 아직 반영되지 않았어요 — ${handoffRel} 상시 카드에 이번 턴 델타(진행 상태·새 결정·활성 리소스)를 반영한 뒤 턴을 마치세요.`;
out({ decision: 'block', reason });
