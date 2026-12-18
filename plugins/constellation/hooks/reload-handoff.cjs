#!/usr/bin/env node
// reload-handoff.cjs — SessionStart(matcher:"compact") hook reference impl (Constellation §13.16.6 / §13.21).
// Prints the compact-handoff file to stdout; Claude Code injects SessionStart hook stdout into the
// fresh context, so the standing-card procedure details + environment snapshot survive compaction.
//
// Cap-aware. The harness keeps at most HOOK_CAP characters of one hook's plain stdout; above that it
// stores the output in a file and injects only a ~2,000-character preview plus the path. So:
//   - file within the budget (default 9,500 characters) → the file is printed whole, byte-identical to
//     the earlier version of this hook (same header line, same bytes), nothing on stderr;
//   - file over the budget → three parts, total ≤ HOOK_CAP, plus one stderr line naming the file, its
//     size and the budget (the digest branch was taken — a signal that the file has grown again):
//       1. a digest (≤ DIGEST_CAP, so it sits inside the preview even if the cap is ever lower):
//          the language / tone line(s) of the file (quoted examples removed) and the headline of
//          each in-progress item; room for the first item headline is reserved before the header
//          and the language lines are budgeted;
//       2. the standing card — located by the rule shared with reanchor-guard.cjs (locateCard):
//          a line that is exactly <!-- standing-card:start --> … a line that is exactly
//          <!-- standing-card:end -->, outside fenced code; without markers, the section whose
//          heading contains `cardHeading` (leading #'s ignored); without either, the head of the file;
//       3. a pointer line naming the full file and saying the reload was cut by the budget.
//     Labels follow the configured language (see «Language» below).
//   - file missing → plugin route: no output; settings route: the earlier one-line notice.
//   - any other failure → at most one line; the hook always exits 0 and never blocks the session.
//
// Shared rules. reanchor-guard.cjs (same folder) is required lazily for locateCard, stripExamples,
// labelsFor, profileFor, configPath and handoffPath, so both hooks read one config and find one card.
// If it cannot be loaded, this hook still works: same card rule (local copy), no example removal,
// English labels.
//
// env:
//   HANDOFF_PATH         handoff file; wins over the config. Default: config `handoff` (relative to the
//                        working directory), else <cwd>/.agent/compact-handoff.md
//   REANCHOR_CONFIG      config file (default <cwd>/.agent/reanchor.json) — keys read here:
//                        handoff · cardHeading · language · labels
//   RELOAD_BUDGET        whole-file budget in characters (integer ≥ 0, capped at HOOK_CAP; default 9500)
//   RELOAD_CARD_HEADING  heading text that marks the standing card when the file has no card markers
//                        (wins over config `cardHeading`; "## Standing card" and "Standing card" match
//                        the same heading)
// Language (digest labels): the harness `language` setting (.claude/settings.local.json →
//   .claude/settings.json → <CLAUDE_CONFIG_DIR or ~/.claude>/settings.json), else config `language`;
//   unknown or none → English. Config `labels` overrides single labels.
// argv:
//   --plugin             plugin route (a missing file prints nothing). Also implied when this file
//                        sits in a plugin's hooks/ folder (../.claude-plugin/plugin.json exists).
//
// settings.json:
//   "SessionStart": [{ "matcher": "compact", "hooks": [{ "type": "command",
//     "command": "node <path>/reload-handoff.cjs" }] }]
// Register it once: a plugin copy and a settings copy both run, and the reload would appear twice.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

const HOOK_CAP = 10000;       // harness cap on one hook's plain stdout, in characters
const DEFAULT_BUDGET = 9500;  // whole-file reload budget
const DIGEST_CAP = 1900;      // digest must fit the ~2,000-character preview
const CARD_WARN = 7500;       // standing-card size above which stderr warns
const LANG_LINE_CAP = 400;
const ITEM_CAP = 200;
const ITEM_HEAD_MIN = 120;    // room reserved for the first in-progress item headline
const MORE_RESERVE = 48;      // room for the «+N more» line
const MAX_LANG_LINES = 3;

// Local copy of the card rule, used only when reanchor-guard.cjs cannot be loaded: a marker is a whole line.
const CARD_START_RE = /^\s*<!--\s*standing-card:start\s*-->\s*$/;
const CARD_END_RE = /^\s*<!--\s*standing-card:end\s*-->\s*$/;
const HEADING_RE = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/;
const ITEM_RE = /^ {0,3}(?:[-*+]|\d{1,6}[.)])[ \t]+\S/;
// Latin keywords must stand alone: «register-session» or «tone-mapping» is not a setting.
const LANG_RE = /(?<![\w-])(?:language|tone|register|form of address)(?![\w-])|언어|말투|호칭|言語|口調|语言|語言|语气/i;
const LANG_KEY_RE = /^(?:[-*+>][ \t]*|\d{1,6}[.)][ \t]*)?(?:\*\*|__)?[^:：*_\n]{0,30}?(?:\b(?:language|tone|register|form of address)\b|언어|말투|호칭|言語|口調|语言|語言|语气)[^:：*_\n]{0,30}?(?:\*\*|__)?[ \t]*[:：]/i;
const PROGRESS_RE =/\b(?:in[- ]?progress|in[- ]?flight|ongoing|current|active)\b|진행\s*중|進行中|进行中/i;

// Labels of the over-budget output. {name} placeholders; config `labels` may override any key.
const RELOAD_LABELS = {
  en: {
    reloadDigestHead: '[post-compact reload — digest] {path} has {chars} characters, over the {budget}-character reload budget, so it is not reloaded whole. Below: this digest, the standing card, then a pointer.',
    reloadSettings: 'Standing settings (from the file):',
    reloadNoLang: '(no language / tone line found in the file)',
    reloadProgress: 'In progress — «{heading}»:',
    reloadNoProgress: '(no in-progress section found in the file)',
    reloadMore: '(+{n} more items in the file)',
    reloadSections: 'Sections: ',
    reloadCardUnterminated: '[standing card: start marker without end marker — shown up to the next section]',
    reloadCardHeading: '[standing card: no card markers — section «{heading}»]',
    reloadCardHead: '[no standing-card markers — the head of the file follows]',
    reloadCardCut: '… [card cut at {shown} of {total} characters by the reload cap]',
    reloadPointer: '[post-compact reload] Truncated by the reload budget ({budget} characters): the full file is {path} ({chars} characters). Read it before relying on anything not shown above.',
    reloadUnclaimed: '[peer scope] This is a multi-peer repository and this checkout has no usable peer name ({reason}), so the card below is the holding area, not a peer\'s own. Name this checkout in .agent/peer.local.json ({"peer": "<name>"}) with a registration at .agent/peers/<name>/peer.json.',
  },
  ko: {
    reloadDigestHead: '[컴팩션 직후 재적재 — 요약] {path} 는 {chars}자라 재적재 예산 {budget}자를 넘어서 통째로 싣지 않아요. 아래는 이 요약, 상시 카드, 원문 위치 순이에요.',
    reloadSettings: '상시 설정(파일에서 읽음):',
    reloadNoLang: '(파일에서 언어·말투 줄을 못 찾음)',
    reloadProgress: '진행 중 — «{heading}»:',
    reloadNoProgress: '(파일에서 진행 중 절을 못 찾음)',
    reloadMore: '(나머지 {n}개 항목은 파일에)',
    reloadSections: '절: ',
    reloadCardUnterminated: '[상시 카드: 시작 표지만 있고 끝 표지가 없어 다음 절 앞까지 실어요]',
    reloadCardHeading: '[상시 카드: 카드 표지 없음 — «{heading}» 절]',
    reloadCardHead: '[상시 카드 표지 없음 — 파일 앞부분을 실어요]',
    reloadCardCut: '… [재적재 상한 때문에 카드 {total}자 중 {shown}자만 실었어요]',
    reloadPointer: '[컴팩션 직후 재적재] 재적재 예산({budget}자) 때문에 잘렸어요. 전체 파일은 {path} ({chars}자)예요. 위에 없는 내용에 기대기 전에 읽으세요.',
    reloadUnclaimed: '[피어 범위] 다중 피어 저장소인데 이 체크아웃에 쓸 수 있는 피어 이름이 없어요({reason}). 그래서 아래 카드는 피어 본인 카드가 아니라 보관 구역이에요. .agent/peer.local.json 에 이름({"peer": "<이름>"})을 적고 .agent/peers/<이름>/peer.json 으로 등록하세요.',
  },
};

// reanchor-guard.cjs, loaded once on first use; null when it is missing or does not load.
let sharedMod;
function shared() {
  if (sharedMod !== undefined) return sharedMod;
  sharedMod = null;
  try {
    const g = require('./reanchor-guard.cjs');
    const need = ['locateCard', 'stripExamples', 'labelsFor', 'configPath', 'handoffPath'];
    if (g && need.every((k) => typeof g[k] === 'function')) sharedMod = g;
  } catch { sharedMod = null; }
  return sharedMod;
}

function resolveBudget(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_BUDGET;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) return DEFAULT_BUDGET;
  return Math.min(n, HOOK_CAP);
}

function isPluginRun(argv, dir) {
  if (argv.includes('--plugin')) return true;
  try { return fs.existsSync(path.join(dir, '..', '.claude-plugin', 'plugin.json')); } catch { return false; }
}

// Cut to at most n UTF-16 units without splitting a surrogate pair; mark the cut with «…».
function clip(s, n) {
  if (s.length <= n) return s;
  if (n <= 1) return '';
  let cut = n - 1;
  const c = s.charCodeAt(cut - 1);
  if (c >= 0xd800 && c <= 0xdbff) cut -= 1;
  return s.slice(0, cut) + '…';
}

// Same as clip but without the mark (used for hard cuts of the card body).
function cutAt(s, n) {
  if (s.length <= n) return s;
  let cut = Math.max(0, n);
  const c = s.charCodeAt(cut - 1);
  if (cut > 0 && c >= 0xd800 && c <= 0xdbff) cut -= 1;
  return s.slice(0, cut);
}

// Fill {name} placeholders in one pass (values are not rescanned).
function fmt(t, v) {
  return String(t).replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(v, k) ? String(v[k]) : m));
}

const errText = (e) => {
  try { return String((e && e.message) || e).split('\n')[0].slice(0, 200); } catch { return 'error'; }
};

// ---- config ------------------------------------------------------------------------------------
function readConfig(env, cwd) {
  const g = shared();
  try {
    if (g && typeof g.resolveConfig === 'function') return g.resolveConfig(cwd, env).cfg || null;
    const p = (env && env.REANCHOR_CONFIG) || path.join(cwd, '.agent', 'reanchor.json');
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : null;
  } catch { return null; }
}

// HANDOFF_PATH → config `handoff` → <cwd>/.agent/compact-handoff.md (the last string is the earlier hook's).
// The order lives in reanchor-guard.cjs `handoffPaths` (one function for every hook, peer layer included);
// the copy below runs only when that module cannot be loaded. → { file, unclaimed, reason }.
function handoffTarget(env, cwd, cfgOf) {
  const g = shared();
  if (g && typeof g.handoffPaths === 'function') {
    try { const r = g.handoffPaths(cwd, { for: 'reload', env, cfg: cfgOf() }); if (r && r.files && r.files[0]) return { file: r.files[0], unclaimed: !!r.unclaimed, reason: r.reason || null }; } catch { /* fall through */ }
  }
  let warn = '';
  try {
    const pd = path.join(cwd, '.agent', 'peers');
    if (fs.readdirSync(pd, { withFileTypes: true }).some((d) => d.isDirectory() && !d.name.startsWith('.') && fs.existsSync(path.join(pd, d.name, 'peer.json')))) {
      warn = 'reload-handoff: reanchor-guard.cjs (peer-aware card location) could not be loaded but .agent/peers/*/peer.json exists — using the single-peer card path\n';
    }
  } catch { /* no peers folder */ }
  return { file: handoffFile(env, cwd, cfgOf), unclaimed: false, reason: null, warn };
}
function handoffFile(env, cwd, cfgOf) {
  if (env.HANDOFF_PATH) return env.HANDOFF_PATH;
  const cfg = cfgOf();
  if (cfg && typeof cfg.handoff === 'string' && cfg.handoff.trim()) {
    const g = shared();
    try { return g ? g.handoffPath(cwd, cfg) : path.resolve(cwd, cfg.handoff.trim()); } catch { /* fall through */ }
  }
  return path.join(cwd, '.agent', 'compact-handoff.md');
}

// Heading text of a cardHeading value: "## Standing card" and "Standing card" are the same setting.
const headingText = (v) => String(v || '').replace(/^\s*#+\s*/, '').trim();

function readCardHeading(env, cfg) {
  if (env.RELOAD_CARD_HEADING && String(env.RELOAD_CARD_HEADING).trim()) return headingText(env.RELOAD_CARD_HEADING);
  return cfg && typeof cfg.cardHeading === 'string' ? headingText(cfg.cardHeading) : '';
}

// The response language: harness `language` setting first, config `language` as the fallback.
function languageSetting(env, cwd, cfg) {
  const files = [path.join(cwd, '.claude', 'settings.local.json'), path.join(cwd, '.claude', 'settings.json')];
  try { files.push(path.join(env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'settings.json')); } catch { /* no home */ }
  for (const p of files) {
    try {
      const j = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (j && typeof j.language === 'string' && j.language.trim()) return j.language.trim();
    } catch { /* absent or unreadable: next */ }
  }
  return cfg && typeof cfg.language === 'string' && cfg.language.trim() ? cfg.language.trim() : null;
}

// Labels for a language value; without reanchor-guard.cjs: English.
function reloadLabels(lang, cfg) {
  const g = shared();
  if (!g) return Object.assign({}, RELOAD_LABELS.en);
  try {
    const prof = lang && typeof g.profileFor === 'function' ? g.profileFor(lang) : null;
    return Object.assign({}, RELOAD_LABELS.en, RELOAD_LABELS[prof] || {}, g.labelsFor(prof, cfg));
  } catch { return Object.assign({}, RELOAD_LABELS.en); }
}

// ---- document scan ------------------------------------------------------------------------------
// Headings outside code fences: { headings: [{ i, level, text }], fenced: Uint8Array (1 = inside a fence) }.
function scanHeadings(lines) {
  const headings = [];
  const fenced = new Uint8Array(lines.length);
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const f = FENCE_RE.exec(line.length > 400 ? line.slice(0, 400) : line);
    if (f) {
      fenced[i] = 1;
      if (fence === null) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length && line.trim() === f[1]) fence = null;
      continue;
    }
    if (fence !== null) { fenced[i] = 1; continue; }
    if (line.length > 400) continue; // a heading is never this long; skips giant lines cheaply
    const h = HEADING_RE.exec(line);
    if (h) headings.push({ i, level: h[1].length, text: h[2] });
  }
  return { headings, fenced };
}

function sectionEnd(lines, headings, start, level) {
  for (const h of headings) if (h.i > start && h.level <= level) return h.i;
  return lines.length;
}

function isMarker(line, re) {
  return line.length <= 200 && re.test(line); // a marker line is short; giant lines are skipped cheaply
}

function findMarkerLine(lines, fenced, re, from) {
  for (let i = from; i < lines.length; i++) if (!fenced[i] && isMarker(lines[i], re)) return i;
  return -1;
}

function languageLines(lines, headings, fenced, cardStart) {
  const firstSection = headings.find((h) => h.level >= 2);
  let preambleEnd = firstSection ? firstSection.i : lines.length;
  if (cardStart >= 0 && cardStart < preambleEnd) preambleEnd = cardStart;
  // In the preamble, key/value lines («**Language**: …», «- 언어: …») come first; the loose keyword
  // rule is used only when the preamble has no key/value line at all.
  const keyed = [];
  const loose = [];
  for (let i = 0; i < preambleEnd && keyed.length < MAX_LANG_LINES; i++) {
    if (fenced[i]) continue;
    const t = lines[i].trim();
    if (!t || /^#\s/.test(t) || t.startsWith('<!--')) continue;
    const isKey = LANG_KEY_RE.test(t.slice(0, 80));
    if (isKey) keyed.push(t);
    else if (loose.length < MAX_LANG_LINES && LANG_RE.test(t.slice(0, 120))) loose.push(t);
  }
  if (keyed.length) return keyed;
  if (loose.length) return loose;
  // Not in the preamble: first line anywhere that is a key/value line whose key names a language /
  // tone setting. Stricter than the preamble rule, because a body line that merely mentions a
  // keyword («register-session …») is not a setting.
  for (let i = 0; i < lines.length; i++) {
    if (fenced[i]) continue;
    const t = lines[i].trim();
    if (!t || /^#{1,6}\s/.test(t)) continue;
    if (LANG_KEY_RE.test(t.slice(0, 80))) return [t];
  }
  return [];
}

function progressSection(lines, headings, cardStartRe) {
  const h = headings.find((x) => PROGRESS_RE.test(x.text));
  if (!h) return null;
  const end = sectionEnd(lines, headings, h.i, h.level);
  const items = [];
  const loose = [];
  for (let i = h.i + 1; i < end; i++) {
    const line = lines[i];
    if (isMarker(line, cardStartRe)) break;
    if (ITEM_RE.test(line.slice(0, 20))) items.push(line.trim());
    else if (line.trim() && !line.trim().startsWith('<!--')) loose.push(line.trim());
  }
  return { heading: h.text, items: items.length ? items : loose.slice(0, 5) };
}

function findCard(lines, headings, fenced, cardHeading, g) {
  if (g) {
    const c = g.locateCard(lines.join('\n'), cardHeading);
    if (c) return { source: c.source, text: c.text, start: c.startLine };
    return { source: 'head', text: lines.join('\n'), start: -1 };
  }
  const s = findMarkerLine(lines, fenced, CARD_START_RE, 0);
  if (s >= 0) {
    const e = findMarkerLine(lines, fenced, CARD_END_RE, s + 1);
    if (e >= 0) return { source: 'markers', text: lines.slice(s, e + 1).join('\n'), start: s };
    // start without end: up to the next heading of level ≤ 2
    const next = headings.find((h) => h.i > s && h.level <= 2);
    return { source: 'markers-unterminated', text: lines.slice(s, next ? next.i : lines.length).join('\n'), start: s };
  }
  const want = headingText(cardHeading);
  if (want) {
    const h = headings.find((x) => x.text.includes(want));
    if (h) {
      const end = sectionEnd(lines, headings, h.i, h.level);
      return { source: 'heading', text: lines.slice(h.i, end).join('\n'), start: h.i };
    }
  }
  return { source: 'head', text: lines.join('\n'), start: -1 };
}

function buildDigest(lines, scan, cardStart, meta, L, strip, cardStartRe) {
  const { headings, fenced } = scan;
  const parts = [];
  let used = 0;
  const add = (s, cap = DIGEST_CAP) => {
    const need = s.length + (parts.length ? 1 : 0);
    if (used + need > cap) return false;
    parts.push(s);
    used += need;
    return true;
  };
  const roomIn = (cap) => cap - used - (parts.length ? 1 : 0);
  const prog = progressSection(lines, headings, cardStartRe);
  const progHead = clip(prog ? fmt(L.reloadProgress, { heading: prog.heading }) : String(L.reloadNoProgress), 200);
  // Room for the in-progress label, the first item headline and the «+N more» line is kept before
  // the header and the language lines are budgeted.
  const first = prog && prog.items.length ? prog.items[0] : '';
  const reserve = progHead.length + 1 + (first ? Math.min(first.length, ITEM_HEAD_MIN) + 1 + MORE_RESERVE : 0);
  const topCap = DIGEST_CAP - reserve;
  const settings = clip(String(L.reloadSettings), 200);
  const noLang = clip(String(L.reloadNoLang), 200);
  // example removal runs on a bounded prefix (a giant line is never stripped whole)
  const lang = languageLines(lines, headings, fenced, cardStart).map((l) => clip(strip(clip(l, 2 * LANG_LINE_CAP)), LANG_LINE_CAP));
  const firstLang = lang.length ? Math.min(lang[0].length, ITEM_HEAD_MIN) : noLang.length;
  const headCap = Math.max(80, Math.min(600, topCap - (settings.length + 1) - (firstLang + 1)));
  add(clip(fmt(L.reloadDigestHead, { path: meta.handoffPath, chars: meta.chars, budget: meta.budget }), headCap));
  add(settings, topCap);
  if (lang.length) {
    for (const l of lang) {
      const r = roomIn(topCap);
      if (r < Math.min(40, l.length)) break;
      add(clip(l, r), topCap);
    }
  } else add(noLang, topCap);
  if (prog) {
    add(progHead);
    let shown = 0;
    for (let k = 0; k < prog.items.length; k++) {
      let line = clip(prog.items[k], ITEM_CAP);
      if (used + line.length + 1 + MORE_RESERVE > DIGEST_CAP) {
        if (k > 0) break;
        line = clip(prog.items[k], DIGEST_CAP - used - 1 - MORE_RESERVE); // first headline: cut, not dropped
        if (!line || !add(line)) break;
      } else add(line);
      shown++;
    }
    if (shown < prog.items.length) add(clip(fmt(L.reloadMore, { n: prog.items.length - shown }), MORE_RESERVE));
  } else {
    add(progHead);
  }
  const outline = headings.filter((h) => h.level === 2).map((h) => clip(h.text, 60));
  const room = DIGEST_CAP - used - 1;
  if (outline.length && room >= 24) add(clip(String(L.reloadSections) + outline.join(' · '), room));
  return parts.join('\n');
}

// Over-budget reload. Pure apart from loading reanchor-guard.cjs: returns { stdout, stderr }.
// meta: { handoffPath, chars, budget, cardHeading, labels? }
function renderOverBudget(text, meta) {
  const g = shared();
  const L = meta.labels || RELOAD_LABELS.en;
  const strip = (s) => { if (!g) return s; try { return g.stripExamples(s); } catch { return s; } };
  const cardStartRe = g && g.CARD_START_RE instanceof RegExp ? g.CARD_START_RE : CARD_START_RE;
  const lines = text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const scan = scanHeadings(lines);
  const cardHeading = headingText(meta.cardHeading);
  const card = findCard(lines, scan.headings, scan.fenced, cardHeading, g);
  const digest = buildDigest(lines, scan, card.start, meta, L, strip, cardStartRe);
  const pointer = clip(fmt(L.reloadPointer, { budget: meta.budget, path: meta.handoffPath, chars: meta.chars }), 700);
  let cardLabel = '';
  if (card.source === 'markers-unterminated') cardLabel = clip(String(L.reloadCardUnterminated), 200) + '\n';
  else if (card.source === 'heading') cardLabel = clip(fmt(L.reloadCardHeading, { heading: clip(cardHeading, 80) }), 200) + '\n';
  else if (card.source === 'head') cardLabel = clip(String(L.reloadCardHead), 200) + '\n';
  const SEP = '\n\n';
  const NOTE_MAX = 96;
  const CAP = HOOK_CAP - (Number.isInteger(meta.reserve) && meta.reserve > 0 ? meta.reserve : 0);   // room left for a prefix the caller adds
  const room = CAP - digest.length - SEP.length - cardLabel.length - SEP.length - pointer.length - 1 - NOTE_MAX;
  let body = card.text;
  let note = '';
  if (body.length > room) {
    const limit = Math.max(0, room);
    let cut = body.lastIndexOf('\n', limit);
    if (cut < limit / 2) cut = limit; // no usable line break (e.g. one giant line): hard cut
    const shown = cutAt(body, cut);
    note = '\n' + clip(fmt(L.reloadCardCut, { shown: shown.length, total: body.length }), NOTE_MAX - 1);
    body = shown;
  }
  let stdout = digest + SEP + cardLabel + body + note + SEP + pointer + '\n';
  if (stdout.length > CAP) stdout = digest + SEP + pointer + '\n'; // cannot happen by construction; stay bounded anyway
  let stderr = `reload-handoff: ${meta.handoffPath} is ${meta.chars} characters (reload budget ${meta.budget}); digest branch taken`;
  if ((card.source === 'markers' || card.source === 'markers-unterminated') && card.text.length > CARD_WARN) {
    stderr += `; standing card is ${card.text.length} characters (over ${CARD_WARN}) — trim it so it reloads whole`;
  }
  return { stdout, stderr: stderr + '\n' };
}

// Whole hook run as a pure-ish function (reads files, writes nothing): { stdout, stderr }.
function run({ env = process.env, argv = process.argv.slice(2), cwd: hookCwd = process.cwd(), dir = __dirname } = {}) {
  // Project root: CLAUDE_PROJECT_DIR first, as reanchor-guard.cjs and context-watch.cjs resolve it, so the
  // three hooks read one config and one card even when the hook runs from a subfolder.
  const cwd = (env && typeof env.CLAUDE_PROJECT_DIR === 'string' && env.CLAUDE_PROJECT_DIR.trim()) || hookCwd;
  let cfg; let cfgRead = false;
  const cfgOf = () => { if (!cfgRead) { cfgRead = true; cfg = readConfig(env, cwd); } return cfg; };
  const target = handoffTarget(env, cwd, cfgOf);
  const HANDOFF = target.file;
  // A multi-peer checkout with no usable name reads the holding area: say so FIRST, before the card, in the
  // configured language. Empty in every other case, so a single-peer reload is unchanged byte for byte.
  let pre = '';
  if (target.unclaimed) {
    try { const c = cfgOf(); pre = clip(fmt(reloadLabels(languageSetting(env, cwd, c), c).reloadUnclaimed, { reason: clip(String(target.reason || 'no peer name'), 80) }), 600) + '\n\n'; } catch { pre = ''; }
  }
  const wrap = (r) => ({ stdout: r.stdout ? pre + r.stdout : pre, stderr: (target.warn || '') + (r.stderr || '') });
  const plugin = isPluginRun(argv, dir);
  let text;
  try {
    text = fs.readFileSync(HANDOFF, 'utf8');
  } catch (e) {
    const code = (e && e.code) || 'error';
    if (!plugin) return wrap({ stdout: `(no compact-handoff at ${HANDOFF} — nothing to reload)\n`, stderr: '' });
    if (code === 'ENOENT' || code === 'ENOTDIR') return wrap({ stdout: '', stderr: '' });
    return wrap({ stdout: `[post-compact reload] ${HANDOFF} could not be read (${code}) — nothing reloaded.\n`, stderr: '' });
  }
  const budget = resolveBudget(env.RELOAD_BUDGET);
  const whole = `[post-compact reload] ${HANDOFF}\n\n` + text;
  if (text.length <= budget && pre.length + whole.length <= HOOK_CAP) return wrap({ stdout: whole, stderr: '' });
  try {
    const c = cfgOf();
    return wrap(renderOverBudget(text, {
      handoffPath: HANDOFF, chars: text.length, budget, reserve: pre.length,
      cardHeading: readCardHeading(env, c), labels: reloadLabels(languageSetting(env, cwd, c), c),
    }));
  } catch (e) {
    const msg = errText(e);
    return {
      stdout: clip(`[post-compact reload] ${HANDOFF} is over the reload budget and could not be summarized (${msg}); read the file directly.`, 1000) + '\n',
      stderr: `reload-handoff: ${HANDOFF} is ${text.length} characters (reload budget ${budget}); digest branch taken; digest failed (${msg})\n`,
    };
  }
}

module.exports = {
  HOOK_CAP, DEFAULT_BUDGET, DIGEST_CAP, CARD_WARN, RELOAD_LABELS,
  resolveBudget, isPluginRun, clip, headingText, reloadLabels, renderOverBudget, run,
};

if (require.main === module) {
  let res;
  try { res = run(); } catch (e) {
    res = { stdout: `[post-compact reload] the reload hook failed (${errText(e)}); read the compact-handoff file directly.\n`, stderr: '' };
  }
  try {
    if (res.stderr) process.stderr.write(res.stderr);
    if (res.stdout) process.stdout.write(res.stdout);
  } catch { /* closed pipe: nothing to do */ }
  process.exitCode = 0;
}
