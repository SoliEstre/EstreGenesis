#!/usr/bin/env node
'use strict';
/**
 * egstatus.cjs — the single writer of `.agent/eg-status.json` and `.agent/board.json` (schema 1).
 *
 * 두 파일 모두 **파생 파일**이에요. 정본은 입력(시드 헤더·마커 주석·토글 마커·Corporate 로스터·보드 폴더의
 * 기동 설정·합류 선언)이고, 이 도구가 그걸 읽어서 통째로 다시 써요. 손으로 고치지 않아요 — 값을 바꾸려면
 * 입력을 고치고 이 도구를 다시 돌려요. 계약: schemas/eg-status.v1.schema.json · schemas/board.v1.schema.json,
 * 서술: Constellation.md §13.32.7.
 *
 * 규칙 (스키마 v1 확정본에서 옴):
 *   - <root>/.agent/ 가 없으면 아무것도 만들지 않고 0 으로 끝나요(비채택 저장소에 폴더를 만들지 않음).
 *     위로 올라가며 찾지 않아요 — --root(기본 cwd) 가 곧 프로젝트 루트예요.
 *   - 쓰기 = 두 문서를 모두 만들고 자기 스키마·비밀 검사를 마친 **뒤에** 같은 폴더 임시 파일 → rename 으로
 *     교체해요(검사 전에는 아무것도 바꾸지 않음 — info/exclude 도). asOf 를 뺀 내용이 같으면 쓰지 않아요.
 *   - 쓴 뒤 입력(eg-status 장부 + 보드 근거)을 다시 재서 그 사이 바뀌었으면 처음부터 다시 돌아요(최대 3회) —
 *     겹친 호출 중 낡은 쪽이 이긴 채로 남지 않게.
 *   - 비밀 0: 직렬화 문자열에 키 모양·자격 파라미터·절대경로·홈 경로가 있거나, 자유 텍스트 필드에 이 기계의
 *     호스트명·사용자명이 있으면 그 문서를 쓰지 않아요. board.json 쪽이 걸리면 board 만 건너뛰고(종료 2),
 *     eg-status.json 쪽이 걸리면 둘 다 쓰지 않아요(종료 1).
 *     키 파일(key.json·ws-keys.json·operators.json 등)은 열지 않아요. 합류 역할을 키 종류에서 읽을 때만
 *     `*.key` 파일의 **앞 3바이트**(종류 접두)를 읽어요 — 값 본문은 읽지도 싣지도 않아요.
 *   - 기계 로컬: git 저장소면 `info/exclude` 에 두 파일을 더해요. 추적 중인 .gitignore 는 건드리지 않아요.
 *     이미 추적 중인 파일이면 쓰지 않고 실패해요.
 *   - 깨진 마커는 기본값으로 보고하지 않아요(basis invalid).
 *
 * 사용:
 *   node egstatus.cjs [--root DIR] [--json] [--dry]
 *                     [--resolver PATH|none] [--own-dir REL] [--board-none] [--no-git]
 *   --board-none   «이 프로젝트는 보드를 쓰지 않음» 을 선언(own:null · joins:[]). 보드 근거(보드 폴더, 또는
 *                  collab.host·join.env 가 있는 폴더 — 항목으로 못 읽은 것 포함)가 있으면 거절해요.
 *                  선언은 파일 자체로 남아서, 근거가 없는 동안 다시 돌려도 유지돼요.
 *   --own-dir      직접 운영 보드 후보가 여럿일 때 하나를 지목(루트 기준 상대경로). 지목하지 않으면 이전
 *                  선언의 own.statePath 가 가리키는 후보를 이어 써요.
 *   --resolver     Corporate 리졸버 경로를 지정하거나 none 으로 끄기(시험용).
 *
 * 종료 코드: 0 = 끝남(썼거나 바뀐 것 없음, 또는 .agent/ 없음)
 *            1 = 실패 — 두 파일 모두 건드리지 않았어요. 예외 하나: «입력이 계속 바뀜»(3회 시도 소진)은 마지막
 *                시도가 쓴 파일이 남아 있고 낡았을 수 있어요(경고가 그렇게 말해요).
 *            2 = eg-status 는 끝났지만 board.json 은 건너뜀 — 이전 board.json 은 그대로예요(근거가 모자라거나
 *                모호함, 못 읽은 합류 선언, board 쪽 자체 검사 실패 — 경고 참조)
 *
 * 의존성 0 (node 내장만).
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const WRITER = { name: 'egstatus', version: '0.1.0' };
const WRITER_TAG = WRITER.name + '@' + WRITER.version;
const SCHEMA_DIR = path.join(__dirname, '..', 'schemas');
const EG_SCHEMA_FILE = path.join(SCHEMA_DIR, 'eg-status.v1.schema.json');
const BOARD_SCHEMA_FILE = path.join(SCHEMA_DIR, 'board.v1.schema.json');
const NOTICE = 'Derived file - do not edit. Edit the inputs, then run the egstatus writer.';
const EG_REL = '.agent/eg-status.json';
const BOARD_REL = '.agent/board.json';
const BOARD_KIND = 'eg-board-declaration';
const MAX_ATTEMPTS = 3;

// ── vocabularies ────────────────────────────────────────────────────────────
const TIERS = ['Master', 'Lite', 'Compact'];
const LANGS = ['English', 'Korean'];
const HARNESS_TIERS = ['seed', 'lean', 'active', 'resident'];
const PACES = ['cautious', 'proactive', 'burst', 'sprint'];
const SUPERSCALAR_MODES = ['always', 'auto', 'off'];
const SPECULATION_MODES = ['off', 'auto', 'on', 'always'];
const EDITION_RE = /^(\d{4}\.\d{2}\.\d+|none)$/;
const TOKEN_RE = /^[A-Za-z0-9._-]{1,32}$/;
const JOIN_ROLES = ['peer', 'collab', 'upstream', 'local'];          // writer-closed (schema x-known)
const KEY_KIND_ROLE = { 'pk-': 'peer', 'ck-': 'collab', 'uk-': 'upstream', 'lk-': 'local' };
const NEVER_OPEN = new Set(['key.json', 'ws-keys.json', 'operators.json', 'access.json', '.secrets']);

// ── small helpers ───────────────────────────────────────────────────────────
const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const utcSecond = (d = new Date()) => d.toISOString().slice(0, 19) + 'Z';
const toPosix = (p) => p.split(path.sep).join('/');
const sleepMs = (ms) => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch (_) { /* ignore */ } };

/** BOM 제거 + CRLF→LF. 해시와 파싱이 같은 정규화를 써요(기계 간 거짓 «낡음» 방지). */
function normText(buf) {
  let s = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf);
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  return s.replace(/\r\n/g, '\n');
}
/**
 * head:N 규칙(해시와 파싱이 같은 텍스트를 써요): 정규화한 텍스트를 `\n` 로 나눈 앞 N 조각을 `\n` 로 이어요
 * (끝 개행 없음; N 조각보다 짧으면 전부). 읽기는 앞 HEAD_CAP 바이트까지만 — N 번째 줄이 그 안에서 끝나지
 * 않으면 null(= unreadable)이에요. 거대한 파일을 통째로 읽지 않으려는 상한이에요.
 */
const HEAD_CAP = 256 * 1024;
function rangeText(buf, range, whole = true) {
  const t = normText(buf);
  if (range === 'file') return t;
  const n = Number(range.slice(5));
  const pieces = t.split('\n');
  if (pieces.length > n) return pieces.slice(0, n).join('\n');
  return whole ? pieces.join('\n') : null;
}
const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

function readHead(abs, size) {
  const len = Math.min(size, HEAD_CAP);
  const buf = Buffer.alloc(len);
  let got = 0;
  const fd = fs.openSync(abs, 'r');
  try {
    while (got < len) { const k = fs.readSync(fd, buf, got, len - got, got); if (k <= 0) break; got += k; }
  } finally { fs.closeSync(fd); }
  return { buf: buf.slice(0, got), whole: got >= size };
}

/**
 * 입력 하나를 재요. 결과는 장부 항목(경로·상태·범위·크기·mtime·해시)과, 파싱용 텍스트(메모리에만).
 * state: present | absent | unreadable. srcAbs 를 주면 그 파일을 rel 의 내용으로 읽어요(쓰기 직전의 임시
 * 파일 — rename 은 크기·mtime·내용을 그대로 옮겨요); false 면 «없음» 으로 재요(지울 예정인 파일).
 */
function probe(R, rel, range, feeds, srcAbs) {
  const abs = srcAbs || path.join(R, ...rel.split('/'));
  const entry = { path: rel, state: 'absent', range };
  const done = (text) => { entry.feeds = feeds.slice(); return { entry, text }; };   // feeds last (schema/example key order)
  if (srcAbs === false) return done(null);
  let st;
  try { st = fs.statSync(abs); } catch (e) {
    if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return done(null);
    entry.state = 'unreadable';
    return done(null);
  }
  if (!st.isFile()) { entry.state = 'unreadable'; return done(null); }
  let text;
  try {
    if (range === 'file') text = rangeText(fs.readFileSync(abs), range);
    else { const h = readHead(abs, st.size); text = rangeText(h.buf, range, h.whole); }
  } catch (_) { text = null; }
  if (text == null) { entry.state = 'unreadable'; return done(null); }
  entry.state = 'present';
  entry.size = st.size;
  entry.mtimeMs = Math.floor(st.mtimeMs);
  entry.sha256 = sha256(text);
  return done(text);
}

/** JSON 파일을 «선언 입력» 으로 분류: absent | unreadable | invalid | valid(+data). */
function classifyJson(p) {
  if (p.entry.state !== 'present') return { cls: p.entry.state };
  try {
    const data = JSON.parse(p.text);
    if (!isObj(data)) return { cls: 'invalid' };
    return { cls: 'valid', data };
  } catch (_) { return { cls: 'invalid' }; }
}

// ── peer scope (peer-scope.cjs beside this script) ───────────────────────────
// In a multi-peer repository (a registered .agent/peers/<peer>/peer.json) a toggle marker is what this checkout's
// peer sees — peer keys over the common file's — and the roster is the peer's own (owned: never another
// peer's). Each view keeps the probe shape classifyJson reads; its `path` is the file that contributed (the
// peer file when the peer layer set any key, else the common file). The peer files are probed into the ledger as
// inputs of their own. A peer layer that does not parse classifies as invalid, never as absent.
// Single-peer, or no resolver: the probes are returned unchanged (the latter says so once when peers exist).
function peerStatusView(R, probes, ledger) {
  const out = Object.assign({}, probes);
  let ps = null;
  try { const m = require('./peer-scope.cjs'); if (m && typeof m.resolve === 'function' && typeof m.mode === 'function') ps = m; } catch (_) { /* absent */ }
  if (!ps) {
    try {
      const pd = path.join(R, '.agent', 'peers');
      if (fs.readdirSync(pd, { withFileTypes: true }).some((d) => d.isDirectory() && !d.name.startsWith('.') && fs.existsSync(path.join(pd, d.name, 'peer.json')))) {
        process.stderr.write('[egstatus] peer-scope.cjs could not be loaded but .agent/peers/*/peer.json exists — single-peer files used\n');
      }
    } catch (_) { /* no peers folder */ }
    return out;
  }
  let multi = false;
  try { multi = ps.mode(R) === 'multi'; } catch (_) { multi = false; }
  if (!multi) return out;
  const w = ps.peerName(R, process.env);
  const named = !!w.name && !w.ambiguous && ps.validName(w.name) && fs.existsSync(path.join(R, '.agent', 'peers', w.name, 'peer.json'));
  for (const [surface, p] of Object.entries(probes)) {
    const peerRel = named ? '.agent/peers/' + w.name + '/' + path.basename(p.entry.path) : null;
    if (peerRel) ledger.push(probe(R, peerRel, 'file', p.entry.feeds || []).entry);
    let r;
    try { r = ps.resolve(R, surface, { env: process.env }); }
    catch (_) { out[surface] = { entry: { path: peerRel || p.entry.path, state: 'present', range: 'file' }, text: '' }; continue; }   // '' → invalid
    if (r.value == null) { out[surface] = { entry: { path: peerRel || p.entry.path, state: 'absent', range: 'file' }, text: null }; continue; }
    const prov = r.provenance;
    const fromPeer = typeof prov === 'string' ? prov.startsWith('peer:') : !!prov && Object.values(prov).some((v) => String(v).startsWith('peer:'));
    out[surface] = { entry: { path: fromPeer && peerRel ? peerRel : p.entry.path, state: 'present', range: 'file' }, text: JSON.stringify(r.value) };
  }
  return out;
}

// ── seed header / marker comments ───────────────────────────────────────────
// 시드 헤더(`<!-- seed-tier: Compact; language: English; version: v2.7.0; date: … -->`)와 프로젝트마다
// 다른 마커 주석 형식(`eg-seed: tier=…; version=…; harness-tier=lean` · `workspace:…; seed-tier: Compact v2.4.3`
// · `seed: …Compact.md v2.7.0 · … · EG OS edition 2026.08.1` · `EstreGenesis seed: v2.6.1; tier: Lite`)을
// 같은 파서로 읽어요. **HTML 주석만** 읽고 산문은 읽지 않아요. 키는 처음 나온 것이 이겨요.
const SEED_WORD = /(^|[^A-Za-z0-9-])(eg-seed|seed-tier|seed)([^A-Za-z0-9-]|$)/i;

// 이름 = 글자로 시작, 단어 사이 공백 허용(`harness tier` · `estregenesis seed`). 공백 반복과 단어 문자가 겹치지
// 않게 써서 긴 공백 줄에서도 선형이에요 — 구분자 위치는 정규식이 아니라 indexOf 로 찾아요.
const KV_NAME_RE = /^[A-Za-z][A-Za-z0-9_.-]*(?: +[A-Za-z0-9_.-]+)*$/;
const KV_LEAD_RE = /^[A-Za-z][A-Za-z0-9_-]*[ \t]*=/;
function parseKv(body) {
  const kv = {};
  for (let seg of body.split(';')) {
    seg = seg.trim();
    if (!seg) continue;
    // `eg-seed: tier=Lite` → 앞의 이름표를 벗기고 `tier=Lite` 를 읽어요
    for (;;) {
      const c = seg.indexOf(':');
      const e = seg.indexOf('=');
      if (c < 0 || e < 0 || e < c) break;
      const rest = seg.slice(c + 1).trim();
      if (!KV_NAME_RE.test(seg.slice(0, c).trim()) || !KV_LEAD_RE.test(rest)) break;
      seg = rest;
    }
    const ic = seg.indexOf(':');
    const ie = seg.indexOf('=');
    const i = ic < 0 ? ie : ie < 0 ? ic : Math.min(ic, ie);
    if (i <= 0) continue;
    const name = seg.slice(0, i).trim();
    if (!KV_NAME_RE.test(name)) continue;
    const k = name.toLowerCase();
    if (!(k in kv)) kv[k] = seg.slice(i + 1).trim();
  }
  return kv;
}

function seedComments(text, rel) {
  const out = [];
  if (text == null) return out;
  const re = /<!--([\s\S]*?)-->/g;
  let m;
  while ((m = re.exec(text))) {
    const body = m[1];
    if (!SEED_WORD.test(body)) continue;
    const line = text.slice(0, m.index).split('\n').length;
    out.push({ body, kv: parseKv(body), locator: rel + '#L' + line });
  }
  return out;
}

function pickTier(kv) {
  const direct = kv['seed-tier'] != null ? kv['seed-tier'] : kv.tier;
  if (direct != null) {
    const m = /^(master|lite|compact)\b/i.exec(direct);
    return m ? TIERS.find((t) => t.toLowerCase() === m[1].toLowerCase()) : null;
  }
  for (const k of ['seed', 'eg-seed', 'estregenesis seed']) {
    if (kv[k] == null) continue;
    const m = /\b(Master|Lite|Compact)\b/.exec(kv[k]);
    if (m) return m[1];
  }
  return null;
}
function pickVersion(kv) {
  if (kv.version != null) {
    const m = /^v?(\d+\.\d+\.\d+)$/.exec(kv.version);
    return m ? 'v' + m[1] : null;
  }
  for (const k of ['seed-tier', 'seed', 'eg-seed', 'estregenesis seed']) {
    if (kv[k] == null) continue;
    const m = /(?:^|[^0-9A-Za-z.])v(\d+\.\d+\.\d+)(?![0-9.])/.exec(kv[k]);
    if (m) return 'v' + m[1];
  }
  return null;
}
function seedFrom(c) {
  const kv = c.kv;
  const tier = pickTier(kv);
  const language = kv.language != null && LANGS.includes(kv.language) ? kv.language : null;
  const version = pickVersion(kv);
  const date = kv.date != null && /^\d{4}-\d{2}-\d{2}$/.test(kv.date) ? kv.date : null;
  if (tier == null && language == null && version == null && date == null) return null;
  return { tier, language, version, date, source: c.locator };
}

/** 마커 주석의 한 키(edition·harness-tier·pace)를 {value,basis,source} 로. */
function markerField(comments, unreadable, keyNames, accept) {
  for (const c of comments) {
    for (const k of keyNames) {
      if (c.kv[k] == null) continue;
      const v = accept(c.kv[k]);
      return v == null ? { value: null, basis: 'invalid', source: c.locator } : { value: v, basis: 'marker', source: c.locator };
    }
  }
  // `EG OS edition <id>` 산문형 표지(마커 주석 안)도 판 id 로만 받아요
  if (keyNames.includes('edition')) {
    for (const c of comments) {
      const m = /\bEG ?OS edition\s+(\S+)/i.exec(c.body);
      if (!m) continue;
      const v = accept(m[1].replace(/[.,;)]+$/, ''));
      return v == null ? { value: null, basis: 'invalid', source: c.locator } : { value: v, basis: 'marker', source: c.locator };
    }
  }
  if (unreadable) return { value: null, basis: 'invalid', source: unreadable };
  return { value: null, basis: 'unknown', source: null };
}

// ── Corporate resolver ──────────────────────────────────────────────────────
function locateResolver(opt) {
  if (opt.resolver === 'none') return null;
  if (opt.resolver) return fs.existsSync(opt.resolver) ? path.resolve(opt.resolver) : null;
  // ① 같은 플러그인 루트의 형제(저장소 트리 그대로 실행할 때)
  const sibling = path.join(__dirname, '..', '..', 'corporate', 'resolve.cjs');
  if (fs.existsSync(sibling)) return sibling;
  // ② Claude Code 플러그인 레지스트리의 corporate@* installPath (CLAUDE_CONFIG_DIR 존중)
  const userDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  try {
    const reg = JSON.parse(fs.readFileSync(path.join(userDir, 'plugins', 'installed_plugins.json'), 'utf8'));
    const plugins = isObj(reg && reg.plugins) ? reg.plugins : {};
    for (const k of Object.keys(plugins).filter((x) => /^corporate@/.test(x)).sort()) {
      const recs = Array.isArray(plugins[k]) ? plugins[k] : [plugins[k]];
      for (const r of recs) {
        if (!isObj(r) || typeof r.installPath !== 'string') continue;
        const f = path.join(r.installPath, 'resolve.cjs');
        if (fs.existsSync(f)) return f;
      }
    }
  } catch (_) { /* registry absent or unreadable → not located */ }
  return null;
}
function runResolver(resolver, R) {
  try {
    const out = execFileSync(process.execPath, [resolver, '--json', '--root', R], {
      encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
    });
    const j = JSON.parse(out);
    return isObj(j) && isObj(j.resolved) ? j.resolved : null;
  } catch (_) { return null; }
}

// ── eg-status.json ──────────────────────────────────────────────────────────
function buildEgStatus(R, opt, boardSrc) {
  const ledger = [];
  const SEED_FEEDS = ['adopted', 'seed', 'edition', 'harnessTier', 'pace'];
  const seedP = probe(R, '.agent/seed_prompt.md', 'head:5', SEED_FEEDS);
  const agentsP = probe(R, 'AGENTS.md', 'head:10', SEED_FEEDS);
  const rulesP = probe(R, '.agent/rules.md', 'head:10', SEED_FEEDS);
  const supP = probe(R, '.agent/superscalar.json', 'file', ['toggles']);
  const specP = probe(R, '.agent/speculation.json', 'file', ['toggles']);
  const subP = probe(R, '.agent/subscaler.json', 'file', ['toggles']);
  const corpP = probe(R, '.agent/corporate.json', 'file', ['toggles', 'pace', 'corporate']);
  const boardP = probe(R, BOARD_REL, 'file', ['boards'], boardSrc);   // boardSrc: 쓰기 직전 임시 파일 · false = 지울 예정
  for (const p of [seedP, agentsP, rulesP, supP, specP, subP, corpP, boardP]) ledger.push(p.entry);
  // Multi-peer: the markers and the roster as this checkout's peer sees them (peer-scope.cjs beside this script);
  // the peer files join the ledger as inputs. Single-peer: the views ARE the probes, so the output is unchanged.
  const V = peerStatusView(R, { superscalar: supP, speculation: specP, subscaler: subP, corporate: corpP }, ledger);
  const supV = V.superscalar, specV = V.speculation, subV = V.subscaler, corpV = V.corporate;

  // seed / adopted
  const seedCands = [seedP, agentsP, rulesP];
  const comments = [];
  for (const p of seedCands) comments.push(...seedComments(p.text, p.entry.path));
  const firstUnreadable = (seedCands.find((p) => p.entry.state === 'unreadable') || { entry: {} }).entry.path || null;
  let seed = null;
  for (const c of comments) { seed = seedFrom(c); if (seed) break; }
  let adopted = 'none';
  if (seedP.entry.state !== 'absent' || comments.length) adopted = 'confirmed';
  else if (agentsP.entry.state !== 'absent' && rulesP.entry.state !== 'absent') adopted = 'presumed';

  const edition = markerField(comments, firstUnreadable, ['edition'], (v) => (EDITION_RE.test(v) ? v : null));
  const harnessTier = markerField(comments, firstUnreadable, ['harness-tier', 'harness tier', 'harnesstier'],
    (v) => (HARNESS_TIERS.includes(v.toLowerCase()) ? v.toLowerCase() : null));
  const paceMarker = markerField(comments, firstUnreadable, ['pace'], (v) => (PACES.includes(v.toLowerCase()) ? v.toLowerCase() : null));

  // corporate roster (parsed by this writer itself — the resolver reads a broken roster as «absent»)
  const corp = classifyJson(corpV);
  const corporate = { roster: corp.cls === 'valid' ? 'present' : corp.cls, resolver: 'notRun' };
  let resolved = null;
  if (corp.cls === 'valid') {
    const resolver = locateResolver(opt);
    resolved = resolver ? runResolver(resolver, R) : null;
    corporate.resolver = resolved ? 'used' : 'unavailable';
  }
  const CORP = corpV.entry.path;   // the roster file the resolver read — the peer's own in a multi-peer repository

  // pace: ① resolver ② marker comment ③ unknown (no absent-default)
  let pace = paceMarker;
  if (resolved && resolved.pace != null) {
    const v = typeof resolved.pace === 'string' && PACES.includes(resolved.pace.toLowerCase()) ? resolved.pace.toLowerCase() : null;
    pace = v == null ? { value: null, basis: 'invalid', source: CORP } : { value: v, basis: 'resolver', source: CORP };
  }

  // toggles — marker first, then (marker absent) roster/resolver, then the spec's absent-default.
  const absentPath = (name, fromResolved, dflt) => {
    if (corp.cls === 'absent') return dflt();
    if (corp.cls !== 'valid') return null;                 // roster invalid/unreadable → unknown
    if (!resolved) return null;                            // resolver unavailable → unknown
    if (resolved[name] == null) return dflt();
    return fromResolved(resolved[name]);
  };
  const unknownOf = (extra) => ({ value: null, basis: 'unknown', source: null, ...extra });

  // superscalar
  let superscalar;
  {
    const c = classifyJson(supV);
    const fromObj = (j, basis, source) => {
      const mode = isObj(j) ? j.mode : (typeof j === 'string' ? j : undefined);
      if (!SUPERSCALAR_MODES.includes(mode)) return { value: null, basis: 'invalid', source, demotedFrom: null };
      const dem = isObj(j) && j.autoDemotedFrom === 'always' ? 'always' : null;
      return { value: mode, basis, source, demotedFrom: dem };
    };
    if (c.cls === 'valid') superscalar = fromObj(c.data, 'marker', supV.entry.path);
    else if (c.cls === 'invalid' || c.cls === 'unreadable') superscalar = { value: null, basis: 'invalid', source: supV.entry.path, demotedFrom: null };
    else superscalar = absentPath('superscalar', (v) => fromObj(v, 'resolver', CORP),
      () => ({ value: 'auto', basis: 'default', source: null, demotedFrom: null })) || unknownOf({ demotedFrom: null });
  }

  // speculation (the resolver does not know it — marker or absent-default only)
  let speculation;
  {
    const c = classifyJson(specV);
    if (c.cls === 'valid') {
      speculation = SPECULATION_MODES.includes(c.data.mode)
        ? { value: c.data.mode, basis: 'marker', source: specV.entry.path }
        : { value: null, basis: 'invalid', source: specV.entry.path };
    } else if (c.cls === 'absent') speculation = { value: 'off', basis: 'default', source: null };
    else speculation = { value: null, basis: 'invalid', source: specV.entry.path };
  }

  // subscaler — value = marker `on`; `family` preferred, `pair` (spec spelling) read as family
  let subscaler;
  {
    const c = classifyJson(subV);
    const fromObj = (j, basis, source) => {
      if (!isObj(j)) return { value: null, basis: 'invalid', source, family: null, effort: null };
      if (j.on != null && typeof j.on !== 'boolean') return { value: null, basis: 'invalid', source, family: null, effort: null };
      const fam = j.family != null ? j.family : j.pair;
      return {
        value: typeof j.on === 'boolean' ? j.on : null, basis, source,
        family: typeof fam === 'string' && TOKEN_RE.test(fam) ? fam : null,
        effort: typeof j.effort === 'string' && TOKEN_RE.test(j.effort) ? j.effort : null,
      };
    };
    if (c.cls === 'valid') subscaler = fromObj(c.data, 'marker', subV.entry.path);
    else if (c.cls === 'invalid' || c.cls === 'unreadable') subscaler = { value: null, basis: 'invalid', source: subV.entry.path, family: null, effort: null };
    else subscaler = absentPath('subscaler', (v) => fromObj(v, 'resolver', CORP),
      () => ({ value: false, basis: 'default', source: null, family: null, effort: null })) || unknownOf({ family: null, effort: null });
  }

  // boards — pointer only; [] = probed, none declared (not evidence of «no board»)
  let boards = [];
  if (boardP.entry.state === 'present') {
    try { const j = JSON.parse(boardP.text); if (isObj(j) && j.kind === BOARD_KIND) boards = [{ path: BOARD_REL }]; } catch (_) { /* not a declaration */ }
  }

  const doc = {
    schema: 1,
    notice: NOTICE,
    asOf: null,
    writer: { name: WRITER.name, version: WRITER.version },
    adopted,
    seed,
    edition,
    harnessTier,
    pace,
    toggles: { superscalar, speculation, subscaler },
    corporate,
    boards,
    inputs: ledger,
  };
  return { doc, ledger };
}

// ── board.json ──────────────────────────────────────────────────────────────
function listDirs(R) {
  const out = [];
  const skip = (n) => n === 'node_modules' || n === '.git' || (n.startsWith('.') && n !== '.constellation');
  const sub = (relDir) => {
    let ents = [];
    try { ents = fs.readdirSync(path.join(R, ...relDir.split('/').filter(Boolean)), { withFileTypes: true }); } catch (_) { return []; }
    return ents.filter((e) => e.isDirectory() && !skip(e.name)).map((e) => e.name).sort();
  };
  for (const d1 of sub('')) {
    if (fs.existsSync(path.join(R, d1, '.git'))) continue;          // nested repository = someone else's project
    out.push(d1);
    for (const d2 of sub(d1)) {
      if (fs.existsSync(path.join(R, d1, d2, '.git'))) continue;
      out.push(d1 + '/' + d2);
    }
  }
  return out;
}
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } };
const readSmall = (p, max = 256 * 1024) => {
  try { const st = fs.statSync(p); if (!st.isFile() || st.size > max) return null; return normText(fs.readFileSync(p)); } catch (_) { return null; }
};

/**
 * 기동 스크립트·env 파일의 «리터럴» env 대입만 모아요. 변수 참조($env:X · %X% · $X)는 값으로 치지 않아요.
 * 파일 종류마다 그 종류의 대입 형식만 읽고, 주석은 먼저 지워요(주석·echo 속 `PORT=…` 가 두 번째 대입으로
 * 세어지지 않게):
 *   ps1 = `$env:NAME = 'v'` (`#` 줄 주석 · 줄 끝 ` #…` · `<# … #>` 블록 주석 제거)
 *   sh  = `NAME=v` 줄 처음(export 허용) — .sh 와 join.env (`#` 줄 주석 · 줄 끝 ` #…` 제거)
 *   cmd = `set NAME=v` / `set "NAME=v"` 줄 처음 — .cmd·.bat (`REM` · `::` 줄 제거)
 */
function scanAssignments(text, names, kind = 'sh') {
  const found = {};
  for (const n of names) found[n] = new Set();
  const add = (k, v) => {
    k = k.toUpperCase();
    if (!(k in found) || v == null) return;
    v = v.trim();
    if (!v || /[$%`]/.test(v)) return;
    found[k].add(v);
  };
  let src = String(text);
  if (kind === 'ps1') src = src.replace(/<#[\s\S]*?#>/g, '');
  const lines = src.split('\n').map((l) => l.replace(/\r$/, ''));
  for (let line of lines) {
    const t = line.trim();
    if (kind === 'cmd') {
      if (/^@?(?:rem(?:\s|$)|::)/i.test(t)) continue;
      const m = /^@?set\s+(?:"([A-Za-z_][A-Za-z0-9_]*)=([^"]*)"|([A-Za-z_][A-Za-z0-9_]*)=([^&]*))/i.exec(t);
      if (m) add(m[1] || m[3], m[1] ? m[2] : m[4]);
      continue;
    }
    if (t.startsWith('#')) continue;
    line = line.replace(/\s#.*$/, '');
    let m;
    if (kind === 'ps1') {
      const ps = /\$env:([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(?:'([^']*)'|"([^"]*)"|([^\s#;'"]+))/g;
      while ((m = ps.exec(line))) add(m[1], m[2] != null ? m[2] : m[3] != null ? m[3] : m[4]);
    } else {
      // 명령마다(; && || | 로 나눔) 맨 앞의 대입들만 — `export A=1` · `A=1 B=2 node …` · `env A=1 cmd`
      for (const cmd of line.split(/;|&&|\|\||\|/)) {
        let rest = cmd.replace(/^\s*(?:export|env)\s+/, '');
        const one = /^\s*([A-Za-z_][A-Za-z0-9_]*)=(?:'([^']*)'|"([^"]*)"|([^\s;&)"'#]*))/;
        while ((m = one.exec(rest))) {
          add(m[1], m[2] != null ? m[2] : m[3] != null ? m[3] : m[4]);
          rest = rest.slice(m[0].length);
        }
      }
    }
  }
  return found;
}
const ENV_NAMES = ['PORT', 'WS_PRIMARY_AGENT', 'WS_BIND', 'COLLAB_HOST', 'CONSTELLATION_WS_URL', 'WS_AGENT_ID', 'WS_ROLE', 'COLLAB_KEY_FILE', 'JOIN_ID', 'JOIN_TITLE'];
function folderEnv(absDir, { includeJoinEnv }) {
  const acc = {};
  for (const n of ENV_NAMES) acc[n] = new Set();
  let names = [];
  try { names = fs.readdirSync(absDir).sort(); } catch (_) { return acc; }
  for (const n of names) {
    const ext = (/\.(ps1|sh|cmd|bat)$/i.exec(n) || [])[1];
    const isJoinEnv = includeJoinEnv && n === 'join.env';
    if (!ext && !isJoinEnv) continue;
    const kind = isJoinEnv ? 'sh' : ext.toLowerCase() === 'ps1' ? 'ps1' : ext.toLowerCase() === 'sh' ? 'sh' : 'cmd';
    const t = readSmall(path.join(absDir, n));
    if (t == null) continue;
    const f = scanAssignments(t, ENV_NAMES, kind);
    for (const k of ENV_NAMES) for (const v of f[k]) acc[k].add(v);
  }
  return acc;
}
const single = (set) => (set && set.size === 1 ? [...set][0] : null);

const ORIGIN_RE = /^https?:\/\/[^\s/?#@\\]+$/;
/** host:port · ws(s):// · http(s):// → scheme://host[:port] 만(허용목록). 질의·경로·userinfo 는 통째로 버려요. */
function toOrigin(raw) {
  if (typeof raw !== 'string') return null;
  let s = raw.trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = 'ws://' + s;
  let u;
  try { u = new URL(s); } catch (_) { return null; }
  const scheme = { 'ws:': 'http:', 'http:': 'http:', 'wss:': 'https:', 'https:': 'https:' }[u.protocol];
  if (!scheme || !u.hostname) return null;
  const origin = scheme + '//' + u.host;
  return ORIGIN_RE.test(origin) ? origin.toLowerCase() : null;
}
const isLoopbackOrigin = (o) => { try { const h = new URL(o).hostname.replace(/^\[|\]$/g, ''); return h === 'localhost' || h === '::1' || /^127\./.test(h); } catch (_) { return false; } };

function keyKindRole(absDir, keyFile) {
  if (!keyFile || path.isAbsolute(keyFile) || keyFile.split(/[\\/]/).includes('..')) return null;
  if (NEVER_OPEN.has(path.basename(keyFile).toLowerCase())) return null;
  const p = path.join(absDir, keyFile);
  let fd;
  try {
    fd = fs.openSync(p, 'r');
    const b = Buffer.alloc(3);
    const n = fs.readSync(fd, b, 0, 3, 0);
    return KEY_KIND_ROLE[b.slice(0, n).toString('latin1')] || null;     // only the 3-byte kind prefix is read
  } catch (_) { return null; } finally { if (fd != null) try { fs.closeSync(fd); } catch (_) { /* ignore */ } }
}
const AGENT_ID_RE = /^[A-Za-z0-9._@:-]{1,128}$/;
function sanitizeId(s) {
  let id = String(s).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 32);
  return /^[a-z0-9][a-z0-9._-]{0,31}$/.test(id) ? id : null;
}

/**
 * 보드 근거를 모아요. 반환: { own, joins, warnings, blocked, evidence, fingerprint }.
 * blocked 면 board.json 을 쓰지 않아요(이전 파일 유지). 합류 선언 폴더(collab.host·join.env)는 항목으로
 * 읽히지 못해도 근거예요 — 못 읽은 항목을 조용히 빼면 «보드 없음» 이나 «합류 하나 적음» 을 쓰게 돼요.
 * fingerprint 는 결과 전체의 해시예요(쓴 뒤 다시 재서 보드 근거가 바뀌었는지 보는 데 써요).
 * prevDecl = 이전 선언(있으면) — 후보가 여럿이고 --own-dir 가 없을 때 그 own.statePath 의 후보를 이어 써요.
 */
function collectBoardEvidence(R, opt, prevDecl) {
  const warnings = [];
  let blocked = false;
  const dirs = listDirs(R);
  const ownCands = dirs.filter((d) => isFile(path.join(R, d, 'server.cjs')) && isFile(path.join(R, d, 'state.json')));
  let ownDir = null;
  const prevOwnDir = prevDecl && isObj(prevDecl.own) && typeof prevDecl.own.statePath === 'string' && prevDecl.own.statePath.endsWith('/state.json')
    ? prevDecl.own.statePath.slice(0, -'/state.json'.length) : null;
  if (opt.ownDir) {
    const want = toPosix(opt.ownDir).replace(/\/+$/, '');
    if (ownCands.includes(want)) ownDir = want;
    else { warnings.push(`--own-dir ${want}: no board folder there (server.cjs + state.json side by side)`); blocked = true; }
  } else if (ownCands.length === 1) ownDir = ownCands[0];
  else if (ownCands.length > 1 && prevOwnDir && ownCands.includes(prevOwnDir)) {
    ownDir = prevOwnDir;
    warnings.push(`several board folders found (${ownCands.join(', ')}); kept the previously declared ${prevOwnDir} — name another with --own-dir`);
  } else if (ownCands.length > 1) {
    warnings.push(`several board folders found (${ownCands.join(', ')}); v1 declares one own board — pick one with --own-dir`);
    blocked = true;
  }

  let own = null;
  if (ownDir) {
    const abs = path.join(R, ...ownDir.split('/'));
    const env = folderEnv(abs, { includeJoinEnv: false });
    const ports = [...env.PORT].filter((v) => /^\d{1,5}$/.test(v)).map(Number).filter((n) => n >= 1 && n <= 65535);
    const portSet = [...new Set(ports)];
    if (portSet.length !== 1) {
      warnings.push(portSet.length ? `board folder ${ownDir}: start scripts assign different PORT values (${portSet.join(', ')})`
        : `board folder ${ownDir}: no literal PORT assignment in its start script — the contract has no port default`);
      blocked = true;
    } else {
      const port = portSet[0];
      own = { declaredAt: null };
      const bj = readSmall(path.join(abs, 'backends.json'));
      let backends = null;
      if (bj != null) { try { backends = JSON.parse(bj); } catch (_) { warnings.push(`board folder ${ownDir}: backends.json does not parse — boardId/title left out`); } }
      if (isObj(backends) && typeof backends.board === 'string' && backends.board.trim()) own.boardId = backends.board.trim().slice(0, 64);
      own.title = isObj(backends) && typeof backends.boardTitle === 'string' && backends.boardTitle.trim()
        ? backends.boardTitle.trim().slice(0, 80) : (backends === null && bj != null ? undefined : 'Constellation');
      if (own.title === undefined) delete own.title;
      own.port = port;
      own.url = 'http://localhost:' + port;
      // bind / exposed — server.cjs: WS_BIND env first, else access.json `expose` (read for that one flag only)
      const bindEnv = single(env.WS_BIND);
      let expose = null;
      const aj = readSmall(path.join(abs, 'access.json'));
      if (aj == null) expose = isFile(path.join(abs, 'access.json')) ? null : false;
      else { try { const j = JSON.parse(aj); expose = !!(j && j.expose); } catch (_) { expose = false; /* server: unparseable = default */ } }
      const bind = bindEnv || (expose == null ? null : expose ? '0.0.0.0' : '127.0.0.1');
      if (env.WS_BIND.size > 1) warnings.push(`board folder ${ownDir}: several WS_BIND values — bind/exposed left out`);
      if (bind && env.WS_BIND.size <= 1) {
        const loop = bind === 'localhost' || bind === '::1' || /^127\./.test(bind);
        own.exposed = !loop;
        own.bind = bind;
        // server.listen(PORT, WS_BIND): 와일드카드·loopback 이 아닌 특정 인터페이스에 묶이면 localhost 로는
        // 안 열려요 — url 은 그 주소로 만들어요.
        if (!loop && bind !== '0.0.0.0' && bind !== '::') {
          const u = toOrigin('http://' + (bind.includes(':') && !bind.startsWith('[') ? '[' + bind + ']' : bind) + ':' + port);
          if (u) own.url = u;
          else { warnings.push(`board folder ${ownDir}: WS_BIND is not a usable address — the dashboard url cannot be declared`); blocked = true; }
        }
      }
      const prim = env.WS_PRIMARY_AGENT;
      if (prim.size > 1) { warnings.push(`board folder ${ownDir}: several WS_PRIMARY_AGENT values`); blocked = true; }
      own.primaryAgentId = single(prim) || 'main-agent';     // literal main-agent = env unset (server default)
      if (!AGENT_ID_RE.test(own.primaryAgentId)) { warnings.push(`board folder ${ownDir}: WS_PRIMARY_AGENT is not a plain id`); blocked = true; }
      own.statePath = ownDir + '/state.json';
    }
  }

  // joins — a folder declaring a board address: collab.host (one line host:port or URL) and/or join.env
  const joins = [];
  const usedIds = new Set();
  let joinFolders = 0;
  // 읽지 못한 합류 선언은 «없는 것» 이 아니에요 — 경고 + blocked(이전 board.json 유지, 종료 2)
  const drop = (msg) => { warnings.push(msg + ' — board.json not rewritten until this is fixed'); blocked = true; };
  for (const d of dirs) {
    const abs = path.join(R, ...d.split('/'));
    const hasHost = isFile(path.join(abs, 'collab.host'));
    const hasEnv = isFile(path.join(abs, 'join.env'));
    if (!hasHost && !hasEnv) continue;
    joinFolders++;
    const env = folderEnv(abs, { includeJoinEnv: true });
    const hostLine = hasHost ? (readSmall(path.join(abs, 'collab.host'), 4096) || '').split('\n').map((s) => s.trim()).filter(Boolean)[0] : null;
    const origins = new Set();
    for (const raw of [hostLine, ...env.COLLAB_HOST, ...env.CONSTELLATION_WS_URL]) {
      if (raw == null) continue;
      const o = toOrigin(raw);
      if (o) origins.add(o);
    }
    if (origins.size !== 1) {
      drop(`join folder ${d}: ${origins.size ? 'declares different board addresses' : 'no usable board address'}`);
      continue;
    }
    const url = [...origins][0];
    // agentId — declared WS_AGENT_ID, else the join-collab default file names <id>-inbox.log / -outbox.jsonl
    let agentId = single(env.WS_AGENT_ID);
    if (!agentId && env.WS_AGENT_ID.size === 0) {
      const ids = new Set();
      let names = [];
      try { names = fs.readdirSync(abs); } catch (_) { /* ignore */ }
      for (const n of names) { const m = /^(.+)-(?:inbox\.log|outbox\.jsonl|undelivered\.jsonl)$/.exec(n); if (m) ids.add(m[1]); }
      agentId = single(ids);
    }
    if (!agentId || !AGENT_ID_RE.test(agentId)) { drop(`join folder ${d}: agent id not determinable (set WS_AGENT_ID in join.env)`); continue; }
    // role — declared WS_ROLE, else the kind prefix of the presented key file
    let role = single(env.WS_ROLE);
    if (role != null) role = role.toLowerCase();
    if (role == null) role = keyKindRole(abs, single(env.COLLAB_KEY_FILE) || 'collab.key');
    if (role === 'main') { drop(`join folder ${d}: role main cannot be a join (main is host-local)`); continue; }
    if (!JOIN_ROLES.includes(role)) { drop(`join folder ${d}: role not determinable (set WS_ROLE in join.env)`); continue; }
    if (role === 'local' && !isLoopbackOrigin(url)) { drop(`join folder ${d}: role local needs a board on this host (loopback address)`); continue; }
    let id = sanitizeId(single(env.JOIN_ID) || path.basename(d));
    if (!id) { drop(`join folder ${d}: no usable join id`); continue; }
    if (usedIds.has(id)) { let i = 2; while (usedIds.has(id.slice(0, 29) + '-' + i)) i++; id = id.slice(0, 29) + '-' + i; }
    usedIds.add(id);
    const entry = { id, declaredAt: null, url, role, agentId };
    const title = single(env.JOIN_TITLE);
    if (title) entry.title = title.slice(0, 80);
    joins.push(entry);
  }
  joins.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const evidence = ownCands.length > 0 || joinFolders > 0;
  const fingerprint = sha256(JSON.stringify({ own, joins, warnings, blocked, evidence }));
  return { own, joins, warnings, blocked, evidence, fingerprint };
}

const machineTag = () => crypto.createHash('sha256').update('eg-machine-tag/1:' + os.hostname().toLowerCase(), 'utf8').digest('hex').slice(0, 16);
const stripKey = (o, k) => { const c = { ...o }; delete c[k]; return c; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function readPrev(abs) {
  let text;
  try { text = fs.readFileSync(abs, 'utf8'); } catch (e) { return { state: e && e.code === 'ENOENT' ? 'absent' : 'unreadable' }; }
  try { return { state: 'present', data: JSON.parse(normText(text)) }; } catch (_) { return { state: 'invalid' }; }
}

/**
 * board.json 의 목표 상태: {action:'write', doc} | {action:'remove'} | {action:'none'} | {action:'skip'}.
 * skip = 이전 파일을 그대로 두고 종료 2. 반환에 보드 근거의 fingerprint 를 실어요(수렴 확인용).
 */
function planBoard(R, opt, prev) {
  const prevDecl = prev.state === 'present' && isObj(prev.data) && prev.data.kind === BOARD_KIND ? prev.data : null;
  const ev = collectBoardEvidence(R, opt, prevDecl);
  const fp = ev.fingerprint;
  if (prevDecl && Number(prevDecl.schema) > 1) {
    return { action: 'skip', fp, warnings: ev.warnings.concat(`${BOARD_REL} has schema ${prevDecl.schema} (newer than this writer) — left untouched`) };
  }
  if (opt.boardNone && ev.evidence) return { action: 'skip', fp, warnings: ev.warnings.concat('--board-none refused: this project shows board evidence (own board folder or join declaration)') };
  if (ev.blocked) return { action: 'skip', fp, warnings: ev.warnings };
  const now = utcSecond();
  const tag = machineTag();
  const prevNoBoard = prevDecl && prevDecl.own === null && Array.isArray(prevDecl.joins) && prevDecl.joins.length === 0;
  // evidence 가 있고 blocked 가 아니면 own 이 있거나 모든 합류 폴더가 항목이 됐어요
  if (!ev.evidence) {
    if (opt.boardNone || prevNoBoard) {
      const doc = { schema: 1, kind: BOARD_KIND, notice: NOTICE, asOf: now, writer: WRITER_TAG, machineTag: tag, own: null, joins: [] };
      return { action: 'write', doc, fp, warnings: ev.warnings };
    }
    if (prevDecl) return { action: 'remove', fp, warnings: ev.warnings.concat(`${BOARD_REL}: no board evidence left — the declaration is removed (file absent = no contract)`) };
    return { action: 'none', fp, warnings: ev.warnings };
  }
  // declaredAt — carried over while the entry is unchanged, else now
  if (ev.own) {
    const p = prevDecl && isObj(prevDecl.own) ? prevDecl.own : null;
    ev.own.declaredAt = p && same(stripKey(p, 'declaredAt'), stripKey(ev.own, 'declaredAt')) && typeof p.declaredAt === 'string' ? p.declaredAt : now;
  }
  for (const j of ev.joins) {
    const p = prevDecl && Array.isArray(prevDecl.joins) ? prevDecl.joins.find((x) => isObj(x) && x.id === j.id) : null;
    j.declaredAt = p && same(stripKey(p, 'declaredAt'), stripKey(j, 'declaredAt')) && typeof p.declaredAt === 'string' ? p.declaredAt : now;
  }
  // own key order fixed by the schema
  const own = ev.own ? Object.fromEntries(['declaredAt', 'boardId', 'title', 'port', 'url', 'exposed', 'bind', 'primaryAgentId', 'statePath']
    .filter((k) => ev.own[k] !== undefined).map((k) => [k, ev.own[k]])) : null;
  const joins = ev.joins.map((j) => Object.fromEntries(['id', 'declaredAt', 'url', 'role', 'agentId', 'title'].filter((k) => j[k] !== undefined).map((k) => [k, j[k]])));
  const doc = { schema: 1, kind: BOARD_KIND, notice: NOTICE, asOf: now, writer: WRITER_TAG, machineTag: tag, own, joins };
  return { action: 'write', doc, fp, warnings: ev.warnings };
}

// ── minimal JSON-Schema check (the subset the two v1 schemas use) ───────────
function validate(schema, data) {
  const errors = [];
  const ref = (r) => {
    if (!r.startsWith('#/')) throw new Error('unsupported $ref ' + r);
    return r.slice(2).split('/').reduce((o, k) => o[k], schema);
  };
  const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' ? (Number.isInteger(v) ? 'integer' : 'number') : typeof v);
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function check(s, d, p) {
    const e = [];
    if (s === true || s == null) return e;
    if (s === false) return [p + ': not allowed'];
    if (s.$ref) e.push(...check(ref(s.$ref), d, p));
    if (s.type) {
      const t = typeOf(d);
      const ok = [].concat(s.type).some((x) => x === t || (x === 'number' && t === 'integer'));
      if (!ok) { e.push(`${p}: type ${t} not in ${[].concat(s.type).join('|')}`); return e; }
    }
    if ('const' in s && !eq(s.const, d)) e.push(`${p}: const`);
    if (s.enum && !s.enum.some((x) => eq(x, d))) e.push(`${p}: ${JSON.stringify(d)} not in enum`);
    if (s['x-known'] && typeof d === 'string' && !s['x-known'].includes(d)) e.push(`${p}: ${JSON.stringify(d)} not in x-known (writer-closed)`);
    if (typeof d === 'string') {
      if (s.pattern && !new RegExp(s.pattern).test(d)) e.push(`${p}: pattern`);
      if (s.maxLength != null && [...d].length > s.maxLength) e.push(`${p}: maxLength`);
      if (s.minLength != null && [...d].length < s.minLength) e.push(`${p}: minLength`);
    }
    if (typeof d === 'number') {
      if (s.minimum != null && d < s.minimum) e.push(`${p}: minimum`);
      if (s.maximum != null && d > s.maximum) e.push(`${p}: maximum`);
    }
    if (Array.isArray(d)) {
      if (s.minItems != null && d.length < s.minItems) e.push(`${p}: minItems`);
      if (s.maxItems != null && d.length > s.maxItems) e.push(`${p}: maxItems`);
      if (s.items) d.forEach((x, i) => e.push(...check(s.items, x, `${p}[${i}]`)));
    }
    if (isObj(d)) {
      for (const k of s.required || []) if (!(k in d)) e.push(`${p}: missing ${k}`);
      for (const [k, sub] of Object.entries(s.properties || {})) if (k in d) e.push(...check(sub, d[k], `${p}.${k}`));
      if (s.additionalProperties === false) for (const k of Object.keys(d)) if (!(s.properties || {})[k]) e.push(`${p}: extra ${k}`);
    }
    for (const sub of s.allOf || []) e.push(...check(sub, d, p));
    if (s.anyOf && !s.anyOf.some((sub) => check(sub, d, p).length === 0)) e.push(`${p}: anyOf`);
    if (s.oneOf && s.oneOf.filter((sub) => check(sub, d, p).length === 0).length !== 1) e.push(`${p}: oneOf`);
    if (s.if) {
      const pass = check(s.if, d, p).length === 0;
      if (pass && s.then) e.push(...check(s.then, d, p));
      if (!pass && s.else) e.push(...check(s.else, d, p));
    }
    return e;
  }
  errors.push(...check(schema, data, '$'));
  return errors;
}

// ── secret self-check ───────────────────────────────────────────────────────
// 키 모양: 종류 접두 + (선택) 짧은 마디들 + 숫자를 품은 16자 이상 영숫자 한 마디. 보드 키(접두 + 24 hex)와
// 흔한 API 키 꼴은 걸리고, `uk-estreso-collab-agent` 같은 사람이 지은 id·`desk-1` 은 걸리지 않아요.
const KEY_SHAPED_RE = /(?<![A-Za-z0-9])(?:ck|lk|pk|uk|sk)-(?:[A-Za-z0-9]{1,15}[-_])*(?=[A-Za-z0-9]*[0-9])[A-Za-z0-9]{16,}/;
// 이 기계의 호스트명·사용자명이 우연히 이 단어들과 같으면 그 이름 검사는 하지 않아요 — writer 가 스스로
// 채우는 고정 어휘(`localhost` url · 시드 tier `Master` …)에 걸려 영영 못 쓰게 되는 걸 막아요.
const IDENTITY_EXEMPT = new Set(['localhost', 'constellation', 'main-agent',
  ...[TIERS, LANGS, HARNESS_TIERS, PACES, SUPERSCALAR_MODES, SPECULATION_MODES, JOIN_ROLES].flat().map((s) => s.toLowerCase())]);

/**
 * text = 직렬화한 문서 전체 — 키 모양 · 자격 파라미터 · 드라이브/홈 절대경로 · 홈 폴더를 봐요.
 * freeTexts = 사람이 준 값이 들어가는 필드만(제목·id·주소) — 이 기계의 호스트명·사용자명은 여기서만 봐요.
 * freeTexts 를 안 주면 text 전체를 봐요(단위 시험용).
 */
function secretHits(text, freeTexts) {
  const hits = [];
  if (KEY_SHAPED_RE.test(text)) hits.push('key-shaped token');
  if (/(?:^|[^A-Za-z0-9])(?:key|token|password|passwd|secret)=/i.test(text)) hits.push('credential parameter');
  if (/(?<![A-Za-z0-9])[A-Za-z]:[\\/]/.test(text)) hits.push('drive-letter absolute path');
  if (/(?:^|[^A-Za-z0-9])\/(?:Users|home)\//.test(text)) hits.push('home-directory path');
  const lower = text.toLowerCase();
  const home = os.homedir();
  if (home && home.length >= 4) {
    for (const v of [home, home.replace(/\\/g, '/'), home.replace(/\\/g, '\\\\')]) if (lower.includes(v.toLowerCase())) { hits.push('home directory'); break; }
  }
  const free = (freeTexts == null ? [text] : freeTexts).filter((s) => typeof s === 'string').join('\n').toLowerCase();
  const token = (name) => new RegExp('(?:^|[^A-Za-z0-9_-])' + name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:$|[^A-Za-z0-9_-])');
  const named = (n) => n && n.length >= 4 && !IDENTITY_EXEMPT.has(n.toLowerCase()) && token(n).test(free);
  if (named(os.hostname())) hits.push('machine host name');
  let user = '';
  try { user = os.userInfo().username || ''; } catch (_) { /* ignore */ }
  if (named(user)) hits.push('user name');
  return hits;
}
const boardFreeTexts = (d) => [
  ...(isObj(d.own) ? [d.own.boardId, d.own.title, d.own.bind, d.own.url, d.own.primaryAgentId] : []),
  ...(Array.isArray(d.joins) ? d.joins.flatMap((j) => [j.id, j.url, j.agentId, j.title]) : []),
];
const egFreeTexts = (d) => [d.toggles.subscaler.family, d.toggles.subscaler.effort];

// ── atomic write: stage (same-folder temp file) → commit (rename) ───────────
function stageTmp(absTarget, text, tmpName) {
  const tmp = path.join(path.dirname(absTarget), tmpName + '-' + process.pid);
  try { fs.writeFileSync(tmp, text, { encoding: 'utf8' }); } catch (e) { discardTmp(tmp); throw e; }
  return tmp;
}
function discardTmp(tmp) {
  try { if (tmp && fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) { /* best effort — never leave a temp file */ }
}
function commitTmp(tmp, absTarget) {
  let lastErr = null;
  try {
    for (let i = 0; i < 8; i++) {
      try { fs.renameSync(tmp, absTarget); return; } catch (e) {
        lastErr = e;
        if (!e || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) break;
        sleepMs(25 * (i + 1));
      }
    }
    throw lastErr || new Error('rename failed');
  } finally { discardTmp(tmp); }
}

// ── git: machine-local (info/exclude), refuse tracked copies ─────────────────
/** 읽기만 해요: 저장소 여부 · 이미 추적 중인 사본 · exclude 경로. 추가는 addExcludes 가 쓰기 직전에. */
function gitProbe(R, rels) {
  const git = (args) => execFileSync('git', ['-C', R, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, windowsHide: true });
  let prefix, excl;
  try {
    const lines = git(['rev-parse', '--show-prefix', '--git-path', 'info/exclude']).split(/\r?\n/);
    prefix = lines[0].trim();
    excl = lines[1] && lines[1].trim();
  } catch (_) { return { git: false, tracked: [] }; }
  if (!excl) return { git: false, tracked: [] };
  const tracked = [];
  for (const rel of rels) {
    try { git(['ls-files', '--error-unmatch', '--', rel]); tracked.push(rel); } catch (_) { /* not tracked */ }
  }
  return { git: true, tracked, exclAbs: path.resolve(R, excl), prefix, rels };
}
function addExcludes(g) {
  if (!g || !g.git || g.done) return;
  const want = [...g.rels.map((r) => '/' + g.prefix + r), '/' + g.prefix + '.agent/.*.json.tmp-*'];
  let cur = '';
  try { cur = fs.readFileSync(g.exclAbs, 'utf8'); } catch (_) { /* absent */ }
  const have = new Set(cur.split(/\r?\n/).map((s) => s.trim()));
  const add = want.filter((w) => !have.has(w));
  if (add.length) {
    fs.mkdirSync(path.dirname(g.exclAbs), { recursive: true });
    const sep = cur && !cur.endsWith('\n') ? '\n' : '';
    fs.appendFileSync(g.exclAbs, sep + '# egstatus: derived, machine-local files\n' + add.join('\n') + '\n');
  }
  g.done = true;
}

// ── main ────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const o = { root: process.cwd(), json: false, dry: false, resolver: null, ownDir: null, boardNone: false, git: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[++i]; if (v == null) throw new Error(a + ' needs a value'); return v; };
    if (a === '--root') o.root = val();
    else if (a === '--json') o.json = true;
    else if (a === '--dry') o.dry = true;
    else if (a === '--resolver') o.resolver = val();
    else if (a === '--own-dir') o.ownDir = val();
    else if (a === '--board-none') o.boardNone = true;
    else if (a === '--no-git') o.git = false;
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error('unknown argument ' + a);
  }
  o.root = path.resolve(o.root);
  return o;
}

const sameLedger = (a, b) => same(a.map((x) => [x.path, x.state, x.size, x.mtimeMs, x.sha256]), b.map((x) => [x.path, x.state, x.size, x.mtimeMs, x.sha256]));

const newerSchema = (prev) => prev.state === 'present' && isObj(prev.data) && Number(prev.data.schema) > 1;
const declOf = (prev) => (prev.state === 'present' && isObj(prev.data) && prev.data.kind === BOARD_KIND ? prev.data : null);

/**
 * 한 번의 시도 = ① board 계획 + 자체 검사 ② board 를 임시 파일로 준비 ③ eg-status 를 그 임시 파일 기준으로
 * 만들고 자체 검사 ④ 둘 다 통과했을 때만 info/exclude 추가 + rename ⑤ 입력(장부 + 보드 근거)을 다시 재서
 * 바뀌었으면 처음부터. eg-status 쪽 검사가 실패하면 아무것도 바꾸지 않고 종료 1 — 준비한 임시 파일도 지워요.
 * hooks.afterWrite(attempt) 는 시험용(쓰기와 재측정 사이에 입력을 바꿔 수렴 경로를 시험해요).
 */
function run(opt, hooks = {}) {
  const R = opt.root;
  const report = { root: '.', egStatus: null, board: null, warnings: [], git: null };
  let agentDir;
  try { agentDir = fs.statSync(path.join(R, '.agent')).isDirectory(); } catch (_) { agentDir = false; }
  if (!agentDir) { report.egStatus = 'no-agent-dir'; report.board = 'no-agent-dir'; return { code: 0, report }; }

  const egSchema = JSON.parse(fs.readFileSync(EG_SCHEMA_FILE, 'utf8'));
  const boardSchema = JSON.parse(fs.readFileSync(BOARD_SCHEMA_FILE, 'utf8'));
  const egAbs = path.join(R, '.agent', 'eg-status.json');
  const boardAbs = path.join(R, '.agent', 'board.json');
  const newerEg = () => `${EG_REL} has schema ${readPrev(egAbs).data.schema} (newer than this writer) — left untouched; nothing written`;

  // refusals that leave everything untouched (checked before anything is written)
  if (newerSchema(readPrev(egAbs))) { report.warnings.push(newerEg()); return { code: 1, report }; }
  let g = null;
  if (opt.git) {
    g = gitProbe(R, [EG_REL, BOARD_REL]);
    report.git = g.git ? (g.tracked.length ? 'tracked' : opt.dry ? 'repo' : 'excluded') : 'not-a-repo';
    if (g.tracked.length) {
      report.warnings.push(`tracked by git: ${g.tracked.join(', ')} — these are machine-local derived files; untrack them (git rm --cached) and rerun`);
      return { code: 1, report };
    }
  }

  let boardSkipped = false;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    report.warnings = report.warnings.filter((w) => !w.startsWith('~'));
    // 1) board plan + its own checks. A board-side failure skips board.json only (exit 2, previous file kept).
    const prevBoard = readPrev(boardAbs);
    const plan = planBoard(R, opt, prevBoard);
    for (const w of plan.warnings || []) if (!report.warnings.includes(w)) report.warnings.push(w);
    boardSkipped = plan.action === 'skip';
    let boardText = null;
    let boardSrc;                                   // undefined = board.json on disk as it is
    if (plan.action === 'write') {
      const prevComparable = prevBoard.state === 'present' && isObj(prevBoard.data) ? stripKey(prevBoard.data, 'asOf') : null;
      if (prevComparable && same(prevComparable, stripKey(plan.doc, 'asOf'))) report.board = 'unchanged';
      else {
        const errs = validate(boardSchema, plan.doc);
        const text = JSON.stringify(plan.doc, null, 2) + '\n';
        const hits = errs.length ? [] : secretHits(text, boardFreeTexts(plan.doc));
        const why = errs.length ? 'failed its own schema: ' + errs.slice(0, 5).join('; ') : hits.length ? 'secret self-check hit: ' + hits.join(', ') : null;
        if (why) {
          const w = 'board.json not written — ' + why + ' (previous file kept)';
          if (!report.warnings.includes(w)) report.warnings.push(w);
          boardSkipped = true;
          report.board = 'skipped';
        } else {
          boardText = text;
          report.board = opt.dry ? 'would-write' : 'written';
          if (opt.dry) report.boardDoc = plan.doc;
        }
      }
    } else if (plan.action === 'remove') { report.board = opt.dry ? 'would-remove' : 'removed'; boardSrc = false; }
    else if (plan.action === 'none') report.board = 'no-board-evidence';
    else report.board = 'skipped';

    let boardTmp = null;
    let egTmp = null;
    try {
      // 2) stage board.json; eg-status hashes the staged bytes (rename keeps size, mtime and content)
      if (boardText != null && !opt.dry) { boardTmp = stageTmp(boardAbs, boardText, '.board.json.tmp'); boardSrc = boardTmp; }
      // 3) eg-status.json + its own checks. A failure here writes nothing at all.
      const { doc, ledger } = buildEgStatus(R, opt, boardSrc);
      const prevEg = readPrev(egAbs);
      if (newerSchema(prevEg)) { report.warnings.push(newerEg()); return { code: 1, report }; }
      let egText = null;
      const prevComparable = prevEg.state === 'present' && isObj(prevEg.data) ? stripKey(prevEg.data, 'asOf') : null;
      if (prevComparable && same(prevComparable, stripKey(doc, 'asOf'))) report.egStatus = 'unchanged';
      else {
        doc.asOf = utcSecond();
        const errs = validate(egSchema, doc);
        if (errs.length) { report.warnings.push('eg-status.json failed its own schema: ' + errs.slice(0, 5).join('; ') + ' — nothing written'); return { code: 1, report }; }
        const text = JSON.stringify(doc, null, 2) + '\n';
        const hits = secretHits(text, egFreeTexts(doc));
        if (hits.length) { report.warnings.push('eg-status.json not written — secret self-check hit: ' + hits.join(', ') + ' — nothing written'); return { code: 1, report }; }
        if (opt.dry) { report.egStatus = 'would-write'; report.egStatusDoc = doc; }
        else egText = text;
      }
      if (opt.dry) break;
      // 4) commit — every check passed
      addExcludes(g);
      if (egText != null) egTmp = stageTmp(egAbs, egText, '.eg-status.json.tmp');
      if (boardTmp) { commitTmp(boardTmp, boardAbs); boardTmp = null; }
      else if (plan.action === 'remove') { try { fs.unlinkSync(boardAbs); } catch (_) { /* already gone */ } }
      if (egTmp) { commitTmp(egTmp, egAbs); egTmp = null; report.egStatus = 'written'; }
      if (typeof hooks.afterWrite === 'function') hooks.afterWrite(attempt);
      // 5) convergence — eg-status inputs and board evidence re-measured; a change in between means start over
      const again = buildEgStatus(R, opt).ledger;
      const fpAgain = collectBoardEvidence(R, opt, declOf(readPrev(boardAbs))).fingerprint;
      if (sameLedger(again, ledger) && fpAgain === plan.fp) { report.attempts = attempt; return { code: boardSkipped ? 2 : 0, report }; }
      report.warnings.push('~inputs changed while writing (attempt ' + attempt + ') — recomputing');
      if (attempt === MAX_ATTEMPTS) { report.warnings.push('inputs kept changing during ' + MAX_ATTEMPTS + ' attempts — the files from the last attempt are in place and may be stale; rerun'); return { code: 1, report }; }
    } finally { discardTmp(boardTmp); discardTmp(egTmp); }
  }
  return { code: boardSkipped ? 2 : 0, report };
}

if (require.main === module) {
  let opt;
  try { opt = parseArgs(process.argv.slice(2)); } catch (e) { console.error('[egstatus] ' + e.message); process.exit(1); }
  if (opt.help) {
    console.log('usage: node egstatus.cjs [--root DIR] [--json] [--dry] [--resolver PATH|none] [--own-dir REL] [--board-none] [--no-git]');
    process.exit(0);
  }
  let out;
  try { out = run(opt); } catch (e) {
    console.error('[egstatus] failed: ' + (e && e.message ? e.message : e));
    process.exit(1);
  }
  const { code, report } = out;
  if (opt.json) console.log(JSON.stringify(report, null, 2));
  else {
    if (report.egStatus === 'no-agent-dir') console.log('[egstatus] no .agent/ folder at the project root — nothing written');
    else {
      console.log(`[egstatus] ${EG_REL}: ${report.egStatus}`);
      console.log(`[egstatus] ${BOARD_REL}: ${report.board}`);
      if (report.git) console.log(`[egstatus] git: ${report.git}`);
    }
    for (const w of report.warnings) console.error('[egstatus] warning: ' + w.replace(/^~/, ''));
  }
  process.exit(code);
}

module.exports = { run, parseArgs, validate, secretHits, parseKv, seedComments, toOrigin, scanAssignments, machineTag, rangeText, sha256 };
