// constellation/reference/runtime/history-query.cjs
//
// 실시간 창(ws-history) 이력 조회 — 시간 범위 · 사건(프레임 이름 / msgId / 스레드 / 보낸 이 / 받는 이) · 검색어로,
//   언제 것이든, 페이지 단위로. Constellation.md §13.16.2c.
//
// 왜 있나: 에이전트가 볼 수 있던 이력은 «최근분» 뿐이었어요 — 접속 때 History(채널당 150) · 보드 전용
//   RequestChannelHistory(채널 링 1000) · MCP board_history_tail(그 MCP 프로세스가 접속한 뒤의 메모리 캐시).
//   링 밖으로 밀려난 대화는 디스크에도 없었어요(서버가 링을 통째로 다시 써요). 그래서 두 가지가 같이 필요해요:
//   ① 서버가 링과 별개로 **잘리지 않는 저널**을 남기고(server.cjs wsJournalAppend — ws-history/journal/<채널>/<YYYY-MM>.jsonl)
//   ② 그 디렉터리 전체(저널 + 링 + archived/ + 호출자가 넘긴 메모리분)를 **한 줄씩 흘려 읽어** 걸러 주는 이 모듈.
//
// 계약:
//   - 의존 0 · 파일만 읽어요(쓰지 않아요). 서버와 MCP(같은 호스트 파일 모드)가 같은 모듈을 써요 — MCP 쪽은
//     플러그인이 자기 폴더만 설치되므로 **바이트 동일 사본**을 실어요(plugins/constellation/mcp/history-query.cjs).
//   - 순서는 (timestamp, 중복 판정 열쇠) 로 안정적이에요. 같은 사건이 저널과 링에 두 벌 있어도 한 번만 나와요.
//   - 커서는 불투명 문자열이에요(마지막으로 돌려준 항목의 위치 + 필터 지문). 다른 필터에 쓰면 거절해요.
//   - 열쇠 모양 토큰(ck-/lk-/pk-/uk-/sk-)은 probe 와 같은 지문 표지로 가려서 내보내요(객체의 열쇠 이름 자리도). 이름만으로
//     비밀인 칸(token · password …)은 지문 없는 고정 표지로 가려요 — 짧은 값의 해시는 사전 대입으로 풀려요. 검색어 대조는
//     **출력과 똑같이 가린 뒤의 레코드**에 대해 해요 — 안 그러면 검색이 «이 글자로 시작하는 값이 있나» 를 묻는 신탁이 돼요.
//   - 정규식은 모양 검사를 지난 뒤에도 **vm 샌드박스에서 시간 상한을 걸고** 돌려요(묶음 단위). Node 정규식 엔진은 스스로
//     멈추지 않아서, 모양 검사만으론 놓친 역추적 폭발 하나가 서버 이벤트 루프 전체를 세워요 — 상한에 걸리면 scan-budget.
//   - scope 를 주면 그 에이전트가 «보낸 것 · 받은 것 · 지금 참여 중인 방 · 전원 방송 공지» 만 보여요(서버 인가층).
//
// Apache-2.0 (EstreGenesis).

'use strict';

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const crypto = require('crypto');

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;
const DEFAULT_MAX_BYTES = 512 * 1024;
const DEFAULT_TIME_BUDGET_MS = 15000;
const DEFAULT_MAX_LINES = 5000000;
const MAX_LINE_CHARS = 2 * 1024 * 1024;      // 이보다 긴 줄은 파싱하지 않고 세기만 해요
const EVENT_MAX_BYTES = 32 * 1024;           // 이보다 큰 사건은 머리 칸만 남긴 토막(_truncated)으로 내보내요 — 보관 메모리·응답 상한
const TOPN_SOFT_BYTES = 24 * 1024 * 1024;    // 후보 보관이 이만큼 차면 바로 추려요
const REGEX_MAX_LEN = 200;
const REGEX_HAYSTACK_MAX = 4000;             // 정규식은 앞 4천 자까지만 대조해요
const REGEX_MAX_UNBOUNDED = 3;               // 무한 수량자(* + {n,}) 붙은 원자는 질의당 이만큼까지
const DEFAULT_REGEX_BUDGET_MS = 1000;        // 정규식 대조에 쓰는 CPU 시간 합계 상한(vm 시간 제한으로 강제)
const REGEX_BATCH = 128;
const TEXT_MAX_LEN = 200;
const JOURNAL_DIR = 'journal';
const ARCHIVE_DIR = 'archived';

// ── 채널 열쇠 — server.cjs wsMsgChan 과 같은 규칙(내용 기반) ─────────────────────────────
function chanOf(ev) {
  if (ev && ev.roomId) return 'room:' + String(ev.roomId);
  return String((ev && (ev.agentId || ev.targetAgentId || ev.channelId)) || '_');
}

// 저널 폴더 이름 — 파일 시스템에 안전한 글자만. 원래 열쇠와 글자가 하나라도 다르거나 대문자가 있으면 원래 열쇠의 해시를
//   붙여요: «room:x» 와 «room_x» 가, 그리고 대소문자를 안 가리는 파일 시스템(NTFS · 기본 macOS)에서 «Alice» 와 «alice» 가
//   한 폴더로 합쳐지지 않게요(채널 열쇠는 다른 모든 곳에서 대소문자를 가려요 — 삭제가 남의 채널까지 지우면 안 돼요).
//   앞의 점은 «..» 경로 탈출을 막으려고 바꾸고, Windows 예약 장치 이름(CON · NUL · COM1 …, 확장자가 붙어도)은 앞에 _ 를 붙여요.
const WIN_RESERVED = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
function journalDirName(ck) {
  const s = String(ck == null ? '_' : ck);
  let safe = s.replace(/[^a-zA-Z0-9_.@-]/g, '_').replace(/^\./, '_').slice(0, 80);
  if (!safe) safe = '_';
  if (WIN_RESERVED.test(safe.split('.')[0])) safe = '_' + safe;
  if (safe !== s || /[A-Z]/.test(s)) safe += '~' + crypto.createHash('sha1').update(s).digest('hex').slice(0, 8);
  return safe;
}
function monthOf(ts) {
  const d = new Date(Number(ts) || 0);
  if (isNaN(d.getTime())) return '1970-01';
  return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
}
function monthRange(name) {   // 'YYYY-MM' → [시작, 다음 달 시작)
  const m = /^(\d{4})-(\d{2})$/.exec(name);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]) - 1;
  return [Date.UTC(y, mo, 1), Date.UTC(y, mo + 1, 1)];
}

// ── 가림 — pre-send-probe.cjs redactSecrets 와 같은 정규식·표지 ──────────────────────────
const KEY_TOKEN = /\b((?:ck|lk|pk|uk|sk)-)([A-Za-z0-9_-]{6,})\b/g;
function fp8(s) { try { return crypto.createHash('sha256').update(s).digest('hex').slice(0, 8); } catch (_) { return '?'; } }
function redactSecrets(s) {
  if (typeof s !== 'string' || !s) return s;
  return s.replace(KEY_TOKEN, (m, pfx, body) => pfx + '<가림 fp:' + fp8(pfx + body) + '>');
}
// 이름만으로 비밀인 칸 — 값 모양과 무관하게 가려요. `key` 는 채널 열쇠 같은 평범한 뜻으로도 쓰여서 모양(16자 이상 토큰)일 때만.
//   이 칸들은 **지문 없는 고정 표지**예요: 비밀번호처럼 짧은 값은 소금 없는 해시 8자리로도 사전 대입에 풀려요.
const SECRET_FIELD = /^(?:upstreamKey|peerKey|collabKey|localKey|token|password|passwd|secret|apiKey|privateKey|sessionToken)$/i;
const NAMED_SECRET_MARK = '<가림>';
function redactDeep(v, depth) {
  depth = depth || 0;
  if (depth > 20) return '<깊이 초과>';
  if (typeof v === 'string') return redactSecrets(v);
  if (Array.isArray(v)) return v.map((x) => redactDeep(x, depth + 1));
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v)) {
      const x = v[k];
      const ok = redactSecrets(k);   // 열쇠 이름 자리에 토큰이 오는 맵(키별 장부 등)도 가려요
      if (typeof x === 'string' && x && (SECRET_FIELD.test(k) || (k === 'key' && /^[A-Za-z0-9_-]{16,}$/.test(x)))) out[ok] = NAMED_SECRET_MARK;
      else out[ok] = redactDeep(x, depth + 1);
    }
    return out;
  }
  return v;
}

// ── 입력 정규화 ─────────────────────────────────────────────────────────────────────
const UNIT_MS = { s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000 };
function parseTime(v, now, field) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') { if (isFinite(v)) return v; throw qerr('bad-time', field + ' 가 수가 아니에요'); }
  const s = String(v).trim();
  const rel = /^-?(\d+(?:\.\d+)?)\s*([smhdw])$/i.exec(s);   // «2h» · «-7d» = 지금부터 그만큼 전
  if (rel) return now - Number(rel[1]) * UNIT_MS[rel[2].toLowerCase()];
  if (/^\d{10,}$/.test(s)) return Number(s);
  const t = Date.parse(s);
  if (!isNaN(t)) return t;
  throw qerr('bad-time', field + ' 를 시각으로 못 읽었어요 (epoch ms · ISO 8601 · «30m»/«2h»/«7d» 상대값)');
}
function qerr(code, message) { const e = new Error(message); e.code = code; return e; }
function str(v, max, field) {
  if (v == null || v === '') return null;
  if (typeof v !== 'string' && typeof v !== 'number') throw qerr('bad-arg', field + ' 는 문자열이어야 해요');
  const s = String(v);
  if (s.length > max) throw qerr('bad-arg', field + ' 가 너무 길어요 (최대 ' + max + '자)');
  return s;
}

// 재앙적 역추적이 날 수 있는 모양을 먼저 거절해요 — 토큰 단위로 그룹 깊이를 따라가면서:
//   ① 수량자가 붙은 그룹 안에 (몇 겹 아래든) 수량자나 선택(|)이 있으면 거절 — (a+)+ · ((a+))+ · (?:(a|a))* · (\w+\s?)*
//   ② 무한 수량자(* + {n,})가 붙은 원자가 REGEX_MAX_UNBOUNDED 개를 넘으면 거절 — a*a*a*a*b · .*a.*b.*c.*d (다항 폭발)
//   ③ 역참조 · 전후방 탐색 거절.
//   모양 검사는 휴리스틱이라 **유일한 방어가 아니에요** — 통과한 정규식도 runRegexBatch 가 vm 시간 제한 안에서 돌려요.
function compileGuardedRegex(src) {
  if (src == null || src === '') return null;
  if (typeof src !== 'string') throw qerr('bad-regex', 'regex 는 문자열이어야 해요');
  if (src.length > REGEX_MAX_LEN) throw qerr('bad-regex', 'regex 가 너무 길어요 (최대 ' + REGEX_MAX_LEN + '자)');
  const reasons = new Set();
  if (/\\[1-9]|\\k</.test(src)) reasons.add('역참조');
  if (/\(\?<?[=!]/.test(src)) reasons.add('전후방 탐색');
  const stack = [{ q: false, alt: false }];   // 그룹마다 «안에 수량자가 있나 · 선택이 있나»(하위 그룹 포함)
  let unbounded = 0;
  let atom = false;                           // 직전 토큰이 수량자를 받을 수 있는 원자인가
  const quantAt = (i) => {                    // i 자리의 수량자 → { len, unbounded } | null
    const c = src[i];
    if (c === '*' || c === '+') return { len: 1, unbounded: true };
    if (c === '?') return { len: 1, unbounded: false };
    if (c === '{') { const m = /^\{(\d+)(,(\d*))?\}/.exec(src.slice(i)); if (m) return { len: m[0].length, unbounded: !!m[2] && (m[3] === '' || Number(m[3]) > 16) }; }
    return null;
  };
  for (let i = 0; i < src.length;) {
    const c = src[i];
    const q = atom ? quantAt(i) : null;
    if (q) {
      const top = stack[stack.length - 1];
      top.q = true;
      if (q.unbounded) unbounded++;
      i += q.len;
      if (src[i] === '?') i++;   // 게으른 수량자 표시
      atom = false;
      continue;
    }
    if (c === '\\') { i += 2; atom = true; continue; }
    if (c === '[') {   // 문자 집합 — 닫는 ] 까지 한 원자
      let j = i + 1; if (src[j] === '^') j++; if (src[j] === ']') j++;
      while (j < src.length && src[j] !== ']') j += src[j] === '\\' ? 2 : 1;
      i = j + 1; atom = true; continue;
    }
    if (c === '(') {
      stack.push({ q: false, alt: false });
      i++;
      if (src[i] === '?') { const m = /^\?(?::|<[A-Za-z_$][\w$]*>|[=!]|<[=!])/.exec(src.slice(i)); i += m ? m[0].length : 1; }
      atom = false; continue;
    }
    if (c === ')') {
      const g = stack.length > 1 ? stack.pop() : { q: false, alt: false };
      i++;
      const q2 = quantAt(i);
      if (q2) {
        if (g.q) reasons.add('중첩 수량자');
        if (g.alt) reasons.add('수량자 붙은 선택');
        if (q2.unbounded) unbounded++;
        i += q2.len; if (src[i] === '?') i++;
      }
      const parent = stack[stack.length - 1];
      parent.q = parent.q || g.q || !!q2;
      parent.alt = parent.alt || g.alt;
      atom = false; continue;
    }
    if (c === '|') { stack[stack.length - 1].alt = true; i++; atom = false; continue; }
    if (c === '^' || c === '$') { i++; atom = false; continue; }
    i++; atom = true;
  }
  if (unbounded > REGEX_MAX_UNBOUNDED) reasons.add('무한 수량자 ' + (REGEX_MAX_UNBOUNDED + 1) + '개 이상');
  if (reasons.size) throw qerr('bad-regex', 'regex 가 위험한 모양이에요 (' + [...reasons].join(' · ') + ') — text(부분 문자열)로 바꾸거나 단순화하세요');
  try { return new RegExp(src, 'i'); } catch (e) { throw qerr('bad-regex', 'regex 컴파일 실패: ' + e.message); }
}
// 정규식 대조를 vm 시간 제한 안에서 묶음으로 돌려요. V8 은 정규식 역추적 도중에도 실행 종료 요청을 받아서,
//   제한을 넘으면 그 자리에서 끊겨요(이벤트 루프를 세우는 시간 = 남은 예산 이하). 묶음 하나에 ~0.2ms 의 고정비.
const vm = require('vm');
const REGEX_SCRIPT = new vm.Script('(function(){var r=__re,h=__hs,o=new Array(h.length);for(var i=0;i<h.length;i++){r.lastIndex=0;o[i]=r.test(h[i]);}return o;})()');
function regexRunner(re) {   // 질의마다 문맥 하나(만드는 비용이 묶음 실행보다 커요)
  const ctx = vm.createContext({ __re: re, __hs: [] });
  return (hays, timeoutMs) => { ctx.__hs = hays; return runRegexBatch(ctx, timeoutMs); };
}
function runRegexBatch(ctx, timeoutMs) {
  try { return REGEX_SCRIPT.runInContext(ctx, { timeout: Math.max(1, Math.floor(timeoutMs)) }); }
  catch (e) {
    if (e && e.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw qerr('scan-budget', '정규식 대조 시간 예산을 넘었어요 — 더 단순한 정규식이나 text(부분 문자열)를 쓰거나 범위를 좁히세요');
    throw e;
  }
}

function strList(v, maxN, maxLen, field) {
  if (v == null || v === '') return null;
  const arr = Array.isArray(v) ? v : String(v).split(',');
  if (arr.length > maxN) throw qerr('bad-arg', field + ' 는 최대 ' + maxN + '개예요');
  const out = arr.map((x) => str(typeof x === 'string' ? x.trim() : x, maxLen, field)).filter(Boolean);
  return out.length ? out : null;
}

/**
 * 질의 객체를 검증·정규화해요. 잘못된 입력은 code 가 붙은 Error 로 던져요(bad-time · bad-arg · bad-regex · bad-cursor).
 */
function normalizeQuery(q, now) {
  q = q || {};
  now = now || Date.now();
  const n = {
    since: parseTime(q.since, now, 'since'),
    until: parseTime(q.until, now, 'until'),
    channel: str(q.channel, 200, 'channel'),
    peer: str(q.peer, 200, 'peer'),
    from: str(q.from, 200, 'from'),
    to: str(q.to, 200, 'to'),
    names: strList(q.names != null ? q.names : q.name, 50, 80, 'names'),
    msgId: str(q.msgId, 200, 'msgId'),
    threadId: str(q.threadId, 200, 'threadId'),
    roomId: str(q.roomId, 200, 'roomId'),
    text: str(q.text, TEXT_MAX_LEN, 'text'),
    regex: q.regex == null || q.regex === '' ? null : String(q.regex),
    order: q.order === 'asc' ? 'asc' : 'desc',
    limit: Math.min(Math.max(Math.floor(Number(q.limit) || DEFAULT_LIMIT), 1), MAX_LIMIT),
  };
  if (q.order != null && q.order !== 'asc' && q.order !== 'desc') throw qerr('bad-arg', "order 는 'asc' 또는 'desc' 예요");
  if (n.since != null && n.until != null && n.since > n.until) throw qerr('bad-time', 'since 가 until 보다 뒤예요');
  n._re = compileGuardedRegex(n.regex);
  n._textLc = n.text ? n.text.toLowerCase() : null;
  // 지문엔 **입력 그대로** 를 넣어요 — «2h» 같은 상대값은 부를 때마다 다른 시각으로 풀려서, 푼 값을 넣으면 다음 페이지의
  //   커서가 늘 «다른 질의» 로 거절돼요. 창 자체는 첫 페이지에서 푼 값을 커서에 실어 다음 페이지가 그대로 이어 써요.
  n._sinceIn = q.since == null || q.since === '' ? null : q.since;
  n._untilIn = q.until == null || q.until === '' ? null : q.until;
  return n;
}
// 필터 지문 — 커서가 «다른 질의» 에 재사용되면 조용히 엉뚱한 페이지를 주지 않고 거절하려고요.
function filterHash(n, scope) {
  const f = { s: n._sinceIn, u: n._untilIn, c: n.channel, p: n.peer, f: n.from, t: n.to, nm: n.names, m: n.msgId, th: n.threadId, r: n.roomId, x: n.text, re: n.regex, o: n.order, sc: scope ? scope.agentId : null };
  return crypto.createHash('sha1').update(JSON.stringify(f)).digest('hex').slice(0, 12);
}
function encodeCursor(o) { return Buffer.from(JSON.stringify(o), 'utf8').toString('base64url'); }
function decodeCursor(s) {
  if (s == null || s === '') return null;
  if (typeof s !== 'string' || s.length > 1024) throw qerr('bad-cursor', '커서 모양이 아니에요');
  let o;
  try { o = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')); } catch (_) { throw qerr('bad-cursor', '커서를 못 읽었어요'); }
  if (!o || o.v !== 1 || typeof o.ts !== 'number' || typeof o.k !== 'string' || typeof o.f !== 'string') throw qerr('bad-cursor', '커서 모양이 아니에요');
  for (const k of ['s', 'u']) if (o[k] != null && (typeof o[k] !== 'number' || !isFinite(o[k]))) throw qerr('bad-cursor', '커서 모양이 아니에요');
  return o;
}

// ── 사건 판정 ──────────────────────────────────────────────────────────────────────
function tsOf(ev) { const t = ev && ev.timestamp; return typeof t === 'number' && isFinite(t) ? t : (typeof t === 'string' ? (Date.parse(t) || 0) : 0); }
function nameOf(ev) { return (ev && (ev.name || ev.type)) || ''; }
// 중복 판정 열쇠 — 같은 사건의 저널 사본과 링 사본은 같은 값이 나와야 해요. 식별자가 있으면 식별자로(사본 사이의
//   사소한 직렬화 차이에 안 흔들려요), 없으면 직렬화 전체의 해시로.
function dedupKey(ev) {
  const id = ev.msgId || ev.messageId || ev.toolCallId || ev.id;
  if (id) return 'i:' + [ev.type || '', ev.name || '', String(id), ev.agentId || '', tsOf(ev)].join('|');
  return 'j:' + crypto.createHash('sha1').update(JSON.stringify(ev)).digest('hex').slice(0, 20);
}
const REF_FIELDS = ['re_msgId', 'for', 'ackFor', 'inReplyTo', 'replyTo', 'parentId', 'msgId'];
function matchesMsgId(ev, id) {
  if (ev.msgId === id || ev.messageId === id || ev.id === id || ev.toolCallId === id) return true;
  if (ev.parentId === id || ev.replyTo === id || ev.inReplyTo === id) return true;
  const v = ev.value;
  if (v && typeof v === 'object') for (const k of REF_FIELDS) if (v[k] === id) return true;
  return false;
}
function threadOf(ev) {
  return ev.threadId || ev.contextId || (ev.value && typeof ev.value === 'object' && (ev.value.threadId || ev.value.contextId)) || null;
}
function senderMatches(ev, who) {
  if (ev.agentId === who) return true;
  if (!ev.agentId && (who === 'board' || who === 'server' || who === 'collab')) return ev.source === who;
  return false;
}
function addresseeMatches(ev, who) {
  if (ev.targetAgentId === who) return true;
  if (Array.isArray(ev.addressee) && ev.addressee.includes(who)) return true;
  return false;
}
function safeJson(v) { try { return JSON.stringify(v); } catch (_) { return ''; } }
// 검색 대상 글 — **가린 레코드**에서 만들어요(호출부가 redactDeep 를 먼저 적용). 출력에서 가려진 값이 검색으론 보이면
//   «"password":"h» 로 시작하나 같은 질의가 한 글자씩 값을 맞히는 신탁이 돼요. 마지막 redactSecrets 는 이중 안전장치예요.
function haystackOf(ev) {
  const parts = [];
  for (const k of ['name', 'type', 'text', 'delta', 'content', 'toolCallName']) if (typeof ev[k] === 'string') parts.push(ev[k]);
  for (const k of ['result', 'args', 'value', 'display']) if (ev[k] != null) parts.push(typeof ev[k] === 'string' ? ev[k] : safeJson(ev[k]));
  return redactSecrets(parts.join('\n'));
}

/**
 * 인가 범위. scope = null → 전부(인가된 보드 연결 · main · 같은 호스트 파일 접근).
 * scope = { agentId, rooms?: string[], roomSince?: { [roomId]: epochMs } } → 그 에이전트가 «보낸 것 · 받은 것(지목·addressee) ·
 *   참여 중인 방의 말 · 전원에게 방송된 공지(ServerNotice, 무대상)» 만. 방의 말은 방 단위로만 판정해요(참여하지 않은 방의
 *   addressee 는 보지 않아요). roomSince 가 있으면 그 방의 말은 **합류 시각 이후** 것만 — 스스로 합류한 연결이 합류 전
 *   대화를 이 길로 거슬러 읽지 못하게요.
 */
function visibleTo(ev, scope) {
  if (!scope) return true;
  const me = scope.agentId;
  if (!me) return false;
  if (ev.agentId === me) return true;                                        // 내가 보낸 것(방 포함)
  if (ev.roomId) {
    const rid = String(ev.roomId);
    if (!Array.isArray(scope.rooms) || !scope.rooms.includes(rid)) return false;
    const since = scope.roomSince && Object.prototype.hasOwnProperty.call(scope.roomSince, rid) ? scope.roomSince[rid] : null;
    return since == null || tsOf(ev) >= since;
  }
  if (addresseeMatches(ev, me)) return true;                                 // 나를 지목한 것
  if (ev.name === 'ServerNotice' && !ev.targetAgentId) return true;          // wsToAll — 모든 연결에 방송된 공지
  return false;
}

function matches(ev, n) {
  const ts = tsOf(ev);
  if (n.since != null && ts < n.since) return false;
  if (n.until != null && ts > n.until) return false;
  if (n.channel && chanOf(ev) !== n.channel) return false;
  if (n.from && !senderMatches(ev, n.from)) return false;
  if (n.to && !addresseeMatches(ev, n.to)) return false;
  if (n.peer && !(senderMatches(ev, n.peer) || addresseeMatches(ev, n.peer))) return false;
  if (n.names && !n.names.includes(nameOf(ev))) return false;
  if (n.msgId && !matchesMsgId(ev, n.msgId)) return false;
  if (n.threadId && threadOf(ev) !== n.threadId) return false;
  if (n.roomId && String(ev.roomId || '') !== n.roomId) return false;
  return true;
}
// 검색어 단계 — text 는 여기서 판정하고, regex 는 대조할 글을 돌려줘요(호출부가 묶어서 vm 안에서 돌려요).
//   반환: false = 탈락 · true = 통과(regex 없음) · string = regex 로 대조할 글.
function keywordStage(ev, n) {
  if (!n._textLc && !n._re) return true;
  const hay = haystackOf(redactDeep(ev, 0));
  if (n._textLc && !hay.toLowerCase().includes(n._textLc)) return false;
  if (n._re) return hay.length > REGEX_HAYSTACK_MAX ? hay.slice(0, REGEX_HAYSTACK_MAX) : hay;
  return true;
}

// ── 원천 열거 ──────────────────────────────────────────────────────────────────────
// 저널(잘리지 않음) + 링 파일(채널당 상한) + archived/(닫힌 채널). 저널 월 파일은 시간 범위로 통째로 건너뛰어요.
function listSources(dir, n, cur) {
  const out = [];
  if (!dir || !fs.existsSync(dir)) return out;
  const lo = n.since, hi = n.until;
  // 커서도 범위를 좁혀요(desc 면 위쪽, asc 면 아래쪽).
  const curHi = cur && n.order === 'desc' ? cur.ts : null;
  const curLo = cur && n.order === 'asc' ? cur.ts : null;
  const jdir = path.join(dir, JOURNAL_DIR);
  if (fs.existsSync(jdir)) {
    const wantDir = n.channel ? journalDirName(n.channel) : null;
    for (const d of safeReaddir(jdir)) {
      if (!d.isDirectory()) continue;
      if (wantDir && d.name !== wantDir) continue;
      for (const f of safeReaddir(path.join(jdir, d.name))) {
        if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
        const r = monthRange(f.name.slice(0, -6));
        if (r) {
          if (lo != null && r[1] <= lo) continue;
          if (hi != null && r[0] > hi) continue;
          if (curHi != null && r[0] > curHi) continue;
          if (curLo != null && r[1] <= curLo) continue;
        }
        out.push({ file: path.join(jdir, d.name, f.name), kind: 'journal' });
      }
    }
  }
  for (const f of safeReaddir(dir)) if (f.isFile() && f.name.endsWith('.jsonl')) out.push({ file: path.join(dir, f.name), kind: 'ring' });
  const adir = path.join(dir, ARCHIVE_DIR);
  for (const f of safeReaddir(adir)) if (f.isFile() && f.name.endsWith('.jsonl')) out.push({ file: path.join(adir, f.name), kind: 'archived' });
  return out;
}
function safeReaddir(p) { try { return fs.readdirSync(p, { withFileTypes: true }); } catch (_) { return []; } }

// 큰 사건의 토막 — 식별·라우팅 칸만 남기고 본문은 크기만 알려요(그 사건을 msgId 로 다시 찾을 수 있게).
const STUB_FIELDS = ['type', 'name', 'id', 'msgId', 'messageId', 'toolCallId', 'toolCallName', 'role', 'agentId', 'targetAgentId', 'addressee', 'channelId', 'roomId', 'threadId', 'contextId', 'source', 'timestamp', 'declaredTs'];
function stubOf(ev, size) {
  const out = {};
  for (const k of STUB_FIELDS) if (ev[k] !== undefined) out[k] = typeof ev[k] === 'string' ? ev[k].slice(0, 300) : (Array.isArray(ev[k]) ? ev[k].slice(0, 20) : ev[k]);
  out._truncated = { bytes: size, note: '사건이 커서 본문을 생략했어요' };
  return out;
}

// ── 상위 N 선택(중복 제거 포함) ─────────────────────────────────────────────────────────
function cmpAsc(a, b) { return a.ts - b.ts || (a.k < b.k ? -1 : a.k > b.k ? 1 : 0); }
// 보관 메모리 = 후보 수 × 사건 크기 — 사건은 EVENT_MAX_BYTES 로 토막 나서 들어오고, 합이 TOPN_SOFT_BYTES 를 넘으면 바로 추려요.
class TopN {
  constructor(limit, order) { this.cap = limit + 1; this.order = order; this.items = []; this.keys = new Set(); this.threshold = null; this.bytes = 0; }
  better(a, b) { const c = cmpAsc(a, b); return this.order === 'asc' ? c < 0 : c > 0; }   // a 가 b 보다 앞에 와야 하나
  admits(it) { return !this.keys.has(it.k) && !(this.threshold && !this.better(it, this.threshold)); }
  offer(it) {
    if (!this.admits(it)) return;   // 이미 있거나, 꽉 찼고 이것보다 앞선 것만 남아 있어요
    this.items.push(it); this.keys.add(it.k); this.bytes += it.sz || 0;
    if (this.items.length >= this.cap * 4 || this.bytes > TOPN_SOFT_BYTES) this.compact();
  }
  compact() {
    this.items.sort((a, b) => (this.better(a, b) ? -1 : this.better(b, a) ? 1 : 0));
    if (this.items.length > this.cap) {
      this.items.length = this.cap;
      this.keys = new Set(this.items.map((x) => x.k));
      this.threshold = this.items[this.items.length - 1];
      this.bytes = this.items.reduce((a, x) => a + (x.sz || 0), 0);
    }
  }
  result() { this.compact(); return this.items; }
}

/**
 * 이력 질의.
 * @param {object} opts
 *   dir          ws-history 디렉터리(저널·링·archived 가 그 아래)
 *   extraEvents  메모리에 있지만 아직 디스크에 안 내려간 사건(서버가 넘겨요 — 링 저장은 1초 지연이라서). Iterable.
 *   scope        null | { agentId, rooms[] } — visibleTo 참고
 *   maxBytes     응답 본문 상한(사건 직렬화 합). 넘으면 거기서 자르고 hasMore + nextCursor.
 *   timeBudgetMs · maxLines  훑기 예산 — 넘으면 code 'scan-budget' 으로 던져요(부분 결과를 «전부» 로 내지 않아요).
 *   regexBudgetMs  정규식 대조 CPU 시간 합계 상한(기본 1000) — vm 시간 제한으로 강제, 넘으면 'scan-budget'.
 *   signal       { aborted } — 참이 되면 code 'cancelled' 로 멈춰요(요청한 연결이 끊긴 경우).
 *   now          상대 시각 기준(시험용)
 *   ...질의 필드  since · until · channel · peer · from · to · names · msgId · threadId · roomId · text · regex · order · limit · cursor
 * @returns {Promise<{events, count, hasMore, nextCursor, order, limit, range, scanned, elapsedMs}>}
 */
async function queryHistory(opts) {
  opts = opts || {};
  const t0 = Date.now();
  const n = normalizeQuery(opts, opts.now || t0);
  const scope = opts.scope || null;
  const fh = filterHash(n, scope);
  const cur = decodeCursor(opts.cursor);
  if (cur && cur.f !== fh) throw qerr('bad-cursor', '커서가 다른 질의의 것이에요 — 같은 필터로만 이어 받을 수 있어요');
  if (cur && cur.o !== n.order) throw qerr('bad-cursor', '커서의 정렬 방향이 달라요');
  if (cur) {   // 첫 페이지에서 푼 시간 창을 그대로 — «30m» 이 페이지마다 미끄러지지 않게요
    if (n._sinceIn != null && cur.s !== undefined) n.since = cur.s;
    if (n._untilIn != null && cur.u !== undefined) n.until = cur.u;
  }
  const maxBytes = Math.max(Number(opts.maxBytes) || DEFAULT_MAX_BYTES, 16 * 1024);
  const eventCap = Math.min(EVENT_MAX_BYTES, maxBytes - 2048);   // 사건 하나가 응답 상한을 혼자 넘지 못하게
  const deadline = t0 + (Number(opts.timeBudgetMs) || DEFAULT_TIME_BUDGET_MS);
  const maxLines = Number(opts.maxLines) || DEFAULT_MAX_LINES;
  const signal = opts.signal || null;
  let regexLeft = Number(opts.regexBudgetMs) || DEFAULT_REGEX_BUDGET_MS;
  const runRe = n._re ? regexRunner(n._re) : null;
  const top = new TopN(n.limit, n.order);
  const scanned = { files: 0, lines: 0, parseErrors: 0, oversizeLines: 0, skippedFiles: [], truncatedEvents: 0, memoryEvents: 0, matchedIncludingDuplicates: 0, regexBatches: 0, sources: { journal: 0, ring: 0, archived: 0 } };
  const curPos = cur ? { ts: cur.ts, k: cur.k } : null;
  const budget = () => {
    if (signal && signal.aborted) throw qerr('cancelled', '요청한 연결이 끊겨서 멈췄어요');
    if (Date.now() > deadline) throw qerr('scan-budget', '훑기 시간 예산을 넘었어요 — since/until · channel 로 범위를 좁히세요');
  };

  const accept = (it, size) => {
    scanned.matchedIncludingDuplicates++;
    if (!top.admits(it)) return;
    if (size > eventCap) { it.ev = stubOf(it.ev, size); it.sz = eventCap; scanned.truncatedEvents++; } else it.sz = size;
    top.offer(it);
  };
  let pending = [];
  const flush = () => {
    if (!pending.length) return;
    const batch = pending; pending = [];
    const t = Date.now();
    const left = Math.min(regexLeft, deadline - t);
    if (left <= 0) throw qerr('scan-budget', '정규식 대조 시간 예산을 넘었어요 — 더 단순한 정규식이나 text(부분 문자열)를 쓰거나 범위를 좁히세요');
    const res = runRe(batch.map((p) => p.hay), left);
    regexLeft -= Date.now() - t; scanned.regexBatches++;
    for (let i = 0; i < batch.length; i++) if (res[i]) accept(batch[i].it, batch[i].size);
  };
  const consider = (ev, src, rawLen) => {
    if (!ev || typeof ev !== 'object') return;
    if (!visibleTo(ev, scope)) return;
    if (!matches(ev, n)) return;
    const it = { ts: tsOf(ev), k: dedupKey(ev), ev, src, sz: 0 };
    if (curPos) {   // 커서 «다음» 만 — desc 면 더 오래된 것, asc 면 더 새로운 것
      const c = cmpAsc(it, curPos);
      if (n.order === 'desc' ? c >= 0 : c <= 0) return;
    }
    if (!top.admits(it)) return;   // 어차피 못 들어갈 후보(이미 있음 · 이미 더 앞선 것으로 꽉 참)는 검색어 대조도 안 해요
    const kw = keywordStage(ev, n);
    if (kw === false) return;
    const size = rawLen != null ? rawLen : safeJson(ev).length;
    if (typeof kw === 'string') { pending.push({ it, size, hay: kw }); if (pending.length >= REGEX_BATCH) flush(); return; }
    accept(it, size);
  };

  for (const s of listSources(opts.dir, n, cur)) {
    budget();
    scanned.files++; scanned.sources[s.kind]++;
    let stream;
    try { stream = fs.createReadStream(s.file, { encoding: 'utf8' }); } catch (e) { scanned.skippedFiles.push({ kind: s.kind, code: (e && e.code) || 'open-failed' }); continue; }
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    try {
      for await (const line of rl) {
        scanned.lines++;
        if ((scanned.lines & 63) === 0) budget();
        if (scanned.lines > maxLines) throw qerr('scan-budget', '훑기 줄 수 예산(' + maxLines + ')을 넘었어요 — since/until · channel 로 범위를 좁히세요');
        if (!line) continue;
        if (line.length > MAX_LINE_CHARS) { scanned.oversizeLines++; continue; }
        let ev;
        try { ev = JSON.parse(line); } catch (_) { scanned.parseErrors++; continue; }
        consider(ev, s.kind, line.length);
      }
      flush();
    } catch (e) {
      rl.close(); stream.destroy();
      if (e && (e.code === 'scan-budget' || e.code === 'cancelled')) { e.scanned = scanned; throw e; }
      // 읽다가 사라진 파일(아카이브 이동 · 삭제)과 잠긴 파일(EPERM · EBUSY — 데이터는 그대로일 수 있어요)은 건너뛰되,
      //   «안 읽은 파일» 로 scanned.skippedFiles 에 남겨요(경로는 빼고) — 조용히 빠지면 결과가 완전한 것처럼 읽혀요.
      if (e && (e.code === 'ENOENT' || e.code === 'EPERM' || e.code === 'EBUSY')) { scanned.skippedFiles.push({ kind: s.kind, code: e.code }); continue; }
      throw e;
    }
  }
  try {
    if (opts.extraEvents) for (const ev of opts.extraEvents) { scanned.memoryEvents++; if ((scanned.memoryEvents & 63) === 0) budget(); consider(ev, 'memory', null); }
    flush();
  } catch (e) { if (e && (e.code === 'scan-budget' || e.code === 'cancelled')) e.scanned = scanned; throw e; }

  const picked = top.result();
  let hasMore = picked.length > n.limit;
  const page = picked.slice(0, n.limit);
  const events = [];
  let bytes = 0, last = null;
  for (const it of page) {
    let out = redactDeep(it.ev, 0);
    out._channel = chanOf(it.ev);
    out._src = it.src;
    let sz = Buffer.byteLength(JSON.stringify(out), 'utf8');
    if (sz > maxBytes - 1024) {   // 가림 표지로 불어나 혼자 상한을 넘는 사건 — 토막으로
      out = redactDeep(stubOf(it.ev, sz), 0); out._channel = chanOf(it.ev); out._src = it.src;
      sz = Buffer.byteLength(JSON.stringify(out), 'utf8');
    }
    if (events.length && bytes + sz > maxBytes) { hasMore = true; break; }
    events.push(out); bytes += sz; last = it;
  }
  const nextCursor = hasMore && last ? encodeCursor({ v: 1, o: n.order, ts: last.ts, k: last.k, f: fh, s: n.since, u: n.until }) : null;
  return {
    events, count: events.length, hasMore, nextCursor, order: n.order, limit: n.limit,
    range: { since: n.since, until: n.until }, bytes, scanned, elapsedMs: Date.now() - t0,
  };
}

module.exports = {
  queryHistory,
  normalizeQuery,
  compileGuardedRegex,
  visibleTo,
  redactSecrets,
  redactDeep,
  chanOf,
  journalDirName,
  monthOf,
  dedupKey,
  JOURNAL_DIR,
  ARCHIVE_DIR,
  DEFAULT_LIMIT,
  MAX_LIMIT,
};
