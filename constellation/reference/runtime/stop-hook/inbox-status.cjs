#!/usr/bin/env node
// inbox-status.cjs — 수신함 채널 선언 · 읽기 전용 상태 조회 (외부 판독기용: 편집기 데몬 · 대시보드 · 다른 하네스)
//
// 왜 있나: «이 창에 안 읽은 게 몇 건인가» 를 바깥에서 알려면 지금까지는 (a) Stop 훅의 env 와 명령줄을 설정
//   파일에서 긁어 inbox·커서 경로를 알아내고 (b) pre-send-probe 를 직접 부르거나 그 판정을 재구현해야 했어요.
//   probe 를 부르는 길엔 함정이 셋 있어요 — 소유 세션을 모르면 SKIP-ALL 인데 종료 코드가 «깨끗함» 과 같은 0,
//   stdin 이 열린 파이프면 멈춤, inbox 가 상한을 넘으면 읽기 호출인데도 커서를 씀. 이 도구는 그 셋을
//   구조적으로 없앤 판독 전용 표면이에요.
//
// 지키는 것 (계약):
//   1. **stdin(fd 0)을 읽지 않아요.** 세션 식별이 필요하면 --session 으로 받아요.
//   2. **어떤 커서도 쓰거나 옮기지 않아요.** 파일 쓰기·프로세스 생성이 이 파일 안에 없어요.
//   3. «건너뜀/모름» 과 «깨끗함» 을 status 필드와 종료 코드 둘 다로 갈라요.
//   4. 의미 판정은 pre-send-probe.cjs 의 §13.16.9 CLASSIFY 블록을 **그 파일에서 읽어 그대로** 써요 — 사본을
//      만들지 않아요(사본은 바이트 단정 검사와 외부 고정 해시가 지키는 대상이라, 여기서 한 벌 더 만들면 갈라질
//      자리가 하나 더 생겨요). 블록의 sha256 을 출력에 실어 판독기가 자기 고정값과 대조할 수 있어요.
//   5. 본문은 내보내지 않아요 — 항목마다 이름 · 보낸 이 · 시각 · 줄 번호만.
//
// 커서 단위 = **빈 줄을 뺀 줄 수** (probe 의 `split('\n').filter(Boolean)` 뒤 `slice(cursor)` 와 같은 단위,
//   Constellation.md §13.16.6). idx 는 그 단위의 1-기반 줄 번호예요(probe 의 `line N` 과 같은 값).
//
// 사용:
//   node inbox-status.cjs --dir <브리지 폴더> [--dir …] [--json]
//   node inbox-status.cjs --inbox <path> --cursor-file <path> [--self-agent-id <id>] [--json]
//   INBOX_PATH=… CURSOR_FILE_PATH=… SELF_AGENT_ID=… node inbox-status.cjs --json      (Stop 훅과 같은 env 형태)
//
// 선택지:
//   --dir <폴더>            표준 브리지 파일 이름을 훑어 채널을 찾아요 (여러 번 가능)
//                             join-collab  <id>-inbox.log · <id>-outbox.jsonl(.cursor) · <id>-undelivered.jsonl · .join-collab.<id>.<tag>.pid
//                             join-local   local-<id>.log · local-<id>-outbox.jsonl · .local-<id>-outbox-cursor · .join-local.<id>.pid
//                             local-bridge inbox.jsonl · outbox.jsonl(발신 커서 = 프로세스 메모리) · .<id>-bridge.lock
//                             probe 기본  inbox.log · outbox.jsonl · .outbox-cursor
//                           소비자 커서: `.<inbox 이름(확장자 뺌)>-surfaced-cursor` → 그 inbox,
//                             `.last-surfaced-cursor` → inbox.log, 없으면 폴더의 유일한 inbox (둘 이상이면 미배정으로 보고)
//   --inbox / --cursor-file / --outbox / --outbox-cursor / --undelivered / --agent-id   명시 채널 하나
//   --self-agent-id <id>    «나에게 지목됨» 판정에 쓸 정체 (기본: --agent-id·파일 이름의 agentId → SELF_AGENT_ID → CONSTELLATION_AGENT_ID;
//                             INBOX_PATH 로 들어온 env 형태 채널만 훅과 같게 SELF_AGENT_ID 가 먼저)
//   LAST_SURFACED_CURSOR    probe 처럼 커서 값을 덮어써요 — 단 env 형태(INBOX_PATH) 채널이고 --cursor-file 이 없을 때만
//   --agent-sessions <path> 세션 소유 레지스트리 (기본: AGENT_SESSIONS_PATH → inbox 폴더와 상위 3단 → CLAUDE_PROJECT_DIR → cwd)
//   --session <sessionId>   이 세션이 소유한 채널만 센다 (나머지는 skipped). probe 의 세션 라우팅과 같은 규칙
//   --classifier <path>     CLASSIFY 블록을 읽을 probe 파일 (기본: 같은 폴더의 pre-send-probe.cjs) — 그 파일의 코드를
//                             평가하니 **믿을 수 있는 probe 사본만** 가리키세요(평가 코드엔 require('crypto') 만 열려 있어요).
//                             이 인자를 원격 입력(MCP 도구 인자 등)으로 넘기지 마세요.
//   --max-items <n>         채널당 unreadMeaningful 상한 (기본 100 — 넘으면 개수만, truncated:true)
//   --no-env                INBOX_PATH 등 env 입력을 무시 (판독기가 자기 환경을 새게 하지 않으려면)
//   --json                  JSON 한 덩어리를 stdout 으로 (없으면 사람용 요약)
//
// 종료 코드 (status 필드와 같은 뜻):
//   0 = clean    센 채널이 하나 이상이고, 전부 안 읽은 의미 있는 항목 0 (소유자 없는 채널은 세지 않음)
//   2 = unread   어느 채널이든 안 읽은 의미 있는 항목이 있음 (probe 의 exit 2 와 같은 뜻)
//   3 = unknown  셀 수 없는 채널이 있음 — 커서 없음 · 커서 파싱 실패 · 회전 의심 · inbox 없음/못 엶 · 판정 못 한
//                 과대 줄 · 판정 블록 적재 실패 — 또는 --dir 폴더를 못 읽음
//   4 = skipped  채널은 찾았는데 전부 건너뜀 (소유자 없음 · 다른 세션 소유 · 세션 미등록) — **깨끗함이 아니에요**
//   1 = error    사용법 오류 · 채널을 하나도 지정/발견 못 함 (읽은 폴더에 표준 inbox 가 없음 — 못 읽은 폴더는 3)
//   우선순위: unread > unknown > clean > skipped — 센 채널이 하나라도 깨끗하면(나머지가 건너뜀뿐이면) clean,
//   4 는 «전부 건너뜀» 일 때만이에요(--session 판독기에겐 남의 채널이 늘 건너뜀이라, 그게 clean 을 가리면 안 돼요).
//   짝을 못 지은 커서(unattachedCursors)는 보고만 하고 status 에 영향을 주지 않아요.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const SCHEMA = 'constellation-inbox-status/v1';
const EXIT = { clean: 0, error: 1, unread: 2, unknown: 3, skipped: 4 };

// ── 인자 ────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const o = { dirs: [], json: false, noEnv: false, maxItems: 100 };
  const need = (i, a) => { if (i + 1 >= argv.length) throw new Error(`${a} 에 값이 필요해요`); return argv[i + 1]; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--json': o.json = true; break;
      case '--no-env': o.noEnv = true; break;
      case '--dir': o.dirs.push(need(i, a)); i++; break;
      case '--inbox': o.inbox = need(i, a); i++; break;
      case '--cursor-file': o.cursorFile = need(i, a); i++; break;
      case '--outbox': o.outbox = need(i, a); i++; break;
      case '--outbox-cursor': o.outboxCursor = need(i, a); i++; break;
      case '--undelivered': o.undelivered = need(i, a); i++; break;
      case '--agent-id': o.agentId = need(i, a); i++; break;
      case '--self-agent-id': o.selfAgentId = need(i, a); i++; break;
      case '--agent-sessions': o.agentSessions = need(i, a); i++; break;
      case '--session': o.session = need(i, a); i++; break;
      case '--classifier': o.classifier = need(i, a); i++; break;
      case '--max-items': {
        const n = Number(need(i, a)); i++;
        if (!Number.isInteger(n) || n < 0) throw new Error('--max-items 는 0 이상의 정수예요');
        o.maxItems = n; break;
      }
      case '-h': case '--help': o.help = true; break;
      default: throw new Error(`모르는 인자: ${a}`);
    }
  }
  return o;
}

// ── 판정 블록 적재 — 바이트를 바꾸지 않고 probe 파일에서 읽어 평가 ──────────────────
// probe 는 최상위에서 stdin 을 읽고 process.exit 을 부르는 스크립트라 require 할 수 없어요. 그래서 두 조각만
//   텍스트로 떼어 내요: ALLOWLIST 정의(블록 밖, 블록이 참조) + BEGIN~END 마커 사이 블록. 둘 다 원문 그대로
//   평가하고, 블록이 읽는 process.env 와 console 은 가짜를 넘겨요(정체 미선언 경고는 출력 대신 표지로).
const BLOCK_BEGIN = '// ── §13.16.9 CLASSIFY BEGIN';
const BLOCK_END = '// ── §13.16.9 CLASSIFY END';
function loadClassifierSource(file) {
  const src = fs.readFileSync(file, 'utf8');
  const a = src.indexOf(BLOCK_BEGIN), b = src.indexOf(BLOCK_END);
  if (a < 0 || b < 0 || b < a) throw new Error('CLASSIFY BEGIN/END 마커를 찾지 못했어요');
  const endOfEndLine = (() => { const e = src.indexOf('\n', b); return e < 0 ? src.length : e + 1; })();
  const block = src.slice(a, endOfEndLine);
  const al = src.match(/^const ALLOWLIST = new Set\(\[[\s\S]*?^\]\);[ \t]*\r?$/m);
  if (!al) throw new Error('ALLOWLIST 정의를 찾지 못했어요');
  // 해시 둘:
  //   blockSha256      = verify-meaningful-set-parity 의 바이트 단정과 같은 범위(BEGIN 마커 시작 ~ END 마커 시작, CRLF→LF).
  //                      블록을 옮겨 간 소비자가 «블록이 바뀌었나» 를 대조하는 값.
  //   classifierSha256 = 이 도구가 실제로 평가하는 텍스트 전체(블록 밖 ALLOWLIST 정의 + 블록, CRLF→LF). 블록은 그대로인데
  //                      ALLOWLIST 만 바뀌어도 판정이 달라지니, «판정이 바뀌었나» 는 이 값으로 봐요.
  const code = al[0] + '\n' + block;
  const parityBlock = src.slice(a, b).replace(/\r\n/g, '\n');
  const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
  return {
    file,
    code,
    blockSha256: sha(parityBlock),
    blockBytes: Buffer.byteLength(parityBlock, 'utf8'),
    classifierSha256: sha(code.replace(/\r\n/g, '\n')),
  };
}
// 평가 코드에 넘기는 require — 블록이 쓰는 건 crypto 하나뿐이라 그것만 열어요(--classifier 가 남의 파일을 가리켜도
//   fs·child_process 로 손이 닿지 않게).
const classifierRequire = (m) => {
  if (m === 'crypto') return crypto;
  throw new Error('classifier may not require ' + m);
};
function makeClassifier(cls, selfAgentId) {
  const notes = [];
  const fakeProcess = { env: selfAgentId ? { SELF_AGENT_ID: selfAgentId } : {} };
  const fakeConsole = { error: (...m) => notes.push(m.join(' ')), log: () => {}, warn: (...m) => notes.push(m.join(' ')) };
  const fn = vm.compileFunction(
    cls.code + '\nreturn { classifyMeaningful, redactSecrets, ALLOWLIST };',
    ['process', 'console', 'require'],
    { filename: cls.file + '#CLASSIFY' },
  );
  const api = fn(fakeProcess, fakeConsole, classifierRequire);
  return { classify: api.classifyMeaningful, redact: api.redactSecrets, allowlistSize: api.ALLOWLIST.size, notes };
}

// ── 줄 스트리밍 — probe 와 같은 단위(빈 줄 제외)로 세고, 커서 뒤 줄만 디코드 ─────────────
// `split('\n').filter(Boolean)` 과 정확히 같게: '\n' 으로 자른 조각 중 길이 > 0 인 것(‘\r’ 만 있는 조각도 셈)
//   + 마지막 '\n' 뒤의 비지 않은 꼬리. UTF-8 다바이트 문자는 0x0A 를 포함하지 않아서 바이트로 잘라도 안전해요.
const LINE_PARSE_CAP = 16 * 1024 * 1024;   // 한 줄이 이보다 크면 파싱하지 않고 oversized 로만 세요(메모리 보호)
function streamLines(file, after, onLine) {
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(1 << 20);
  let count = 0, segLen = 0, parts = [], partsLen = 0, oversized = 0;
  const flush = () => {
    if (segLen > 0) {
      count++;
      if (count > after) {
        if (partsLen > LINE_PARSE_CAP) oversized++;
        else onLine(count, Buffer.concat(parts, partsLen).toString('utf8'));
      }
    }
    segLen = 0; parts = []; partsLen = 0;
  };
  // 조각 [s, e) 를 현재 줄에 더해요. 커서 뒤로 넘어갈 줄(번호 = count+1)만 바이트를 모으고, 상한을 넘으면 길이만 세요.
  const take = (s, e) => {
    const len = e - s;
    if (!len) return;
    segLen += len;
    if (count + 1 > after) {
      if (partsLen + len <= LINE_PARSE_CAP) parts.push(Buffer.from(buf.subarray(s, e)));
      partsLen += len;
    }
  };
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      let start = 0;
      for (let i = 0; i < n; i++) {
        if (buf[i] !== 0x0A) continue;
        take(start, i);
        flush();
        start = i + 1;
      }
      take(start, n);
    }
    flush();
  } finally { fs.closeSync(fd); }
  return { total: count, oversized };
}
function countLines(file) {
  try { return streamLines(file, Infinity, () => {}).total; } catch { return null; }
}

// ── 경로 · 레지스트리 ───────────────────────────────────────────────────────
const norm = (p) => { const r = path.resolve(String(p)); return process.platform === 'win32' ? r.toLowerCase() : r; };
const exists = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
function readCursorFile(p) {
  // probe 와 같은 해석(Number(trim) || 0)을 하되, 그 해석이 숨기는 경우를 표지로 남겨요.
  let raw;
  try { raw = fs.readFileSync(p, 'utf8').trim(); } catch { return { ok: false, value: null, why: 'cursor-file-missing' }; }
  const n = Number(raw);
  if (raw === '' || !Number.isInteger(n) || n < 0) return { ok: false, value: Number(raw) || 0, why: 'cursor-unparseable' };
  return { ok: true, value: n };
}
function registryCandidates(inboxPath, explicit, env) {
  if (explicit) return [{ p: path.resolve(explicit), by: 'flag' }];
  if (env.AGENT_SESSIONS_PATH) return [{ p: path.resolve(env.AGENT_SESSIONS_PATH), by: 'env' }];
  const c = [];
  let dir = path.dirname(path.resolve(inboxPath));
  for (let i = 0; i < 4; i++) { c.push({ p: path.join(dir, '.agent-sessions.json'), by: 'inbox-ancestor' }); const up = path.dirname(dir); if (up === dir) break; dir = up; }
  if (env.CLAUDE_PROJECT_DIR) c.push({ p: path.join(env.CLAUDE_PROJECT_DIR, '.agent-sessions.json'), by: 'CLAUDE_PROJECT_DIR' });
  c.push({ p: path.join(process.cwd(), '.agent-sessions.json'), by: 'cwd' });
  return c;
}
const _regCache = new Map();
function loadRegistry(inboxPath, explicit, env) {
  const cands = registryCandidates(inboxPath, explicit, env);
  const hit = cands.find((c) => exists(c.p)) || null;
  if (!hit) return { path: null, resolvedBy: null, state: 'none', workers: null };
  if (_regCache.has(hit.p)) return _regCache.get(hit.p);
  let j = null, parseError = false;
  try { j = JSON.parse(fs.readFileSync(hit.p, 'utf8')); } catch { parseError = true; }
  const workers = (j && j.workers && typeof j.workers === 'object') ? j.workers : null;
  const r = { path: hit.p, resolvedBy: hit.by, state: parseError ? 'unreadable' : (workers && Object.keys(workers).length ? 'active' : 'empty'), workers };
  _regCache.set(hit.p, r);
  return r;
}
function ownerOf(reg, inboxPath) {
  // probe 와 같은 규칙: Object.entries 순서로 훑어 Map 에 덮어써요 — 같은 inbox 를 둘이 가졌으면 나중 항목이 이겨요.
  const m = new Map();
  for (const [sid, w] of Object.entries(reg.workers || {})) {
    for (const ib of (Array.isArray(w && w.ownInboxes) ? w.ownInboxes : [])) m.set(norm(ib), sid);
  }
  const sid = m.get(norm(inboxPath)) || null;
  if (!sid) return null;
  const w = reg.workers[sid] || {};
  return { sessionId: sid, role: w.role || null, registeredAt: w.registeredAt || null };
}

// ── 발견 ────────────────────────────────────────────────────────────────────
function discover(dir) {
  const D = path.resolve(dir);
  let names;
  try { names = fs.readdirSync(D, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name); }
  catch (e) { return { dir: D, error: 'dir-unreadable', channels: [], unattachedCursors: [] }; }
  const has = (n) => names.includes(n);
  const P = (n) => path.join(D, n);
  const found = [];
  for (const n of names) {
    let m;
    if ((m = n.match(/^(.+)-inbox\.log$/))) {
      const id = m[1];
      const outbox = P(id + '-outbox.jsonl');
      const oc = exists(outbox + '.cursor') ? outbox + '.cursor'
        : has('.' + id + '-outbox-cursor') ? P('.' + id + '-outbox-cursor') : outbox + '.cursor';
      const pids = names.filter((f) => f.startsWith(`.join-collab.${id}.`) && f.endsWith('.pid'));
      found.push({ kind: 'join-collab', inbox: P(n), stem: n.slice(0, -4), agentId: id, agentIdSource: 'file-name',
        outbox, outboxCursor: oc, undelivered: P(id + '-undelivered.jsonl'),
        pidFiles: pids, boardTags: pids.map((f) => f.slice(`.join-collab.${id}.`.length, -4)) });
    } else if ((m = n.match(/^local-(.+)\.log$/))) {
      const id = m[1];
      found.push({ kind: 'join-local', inbox: P(n), stem: n.slice(0, -4), agentId: id, agentIdSource: 'file-name',
        outbox: P('local-' + id + '-outbox.jsonl'), outboxCursor: P('.local-' + id + '-outbox-cursor'), undelivered: null,
        pidFiles: names.filter((f) => f === `.join-local.${id}.pid`), boardTags: [] });
    } else if (n === 'inbox.jsonl') {
      const locks = names.filter((f) => /^\..+-bridge\.lock$/.test(f));
      const id = locks.length === 1 ? locks[0].slice(1, -'-bridge.lock'.length) : null;
      found.push({ kind: 'local-bridge', inbox: P(n), stem: 'inbox', agentId: id, agentIdSource: id ? 'bridge-lock' : null,
        outbox: P('outbox.jsonl'), outboxCursor: 'memory', undelivered: null, pidFiles: locks, boardTags: [] });
    } else if (n === 'inbox.log') {
      found.push({ kind: 'probe-default', inbox: P(n), stem: 'inbox', agentId: null, agentIdSource: null,
        outbox: has('inbox.jsonl') ? null : P('outbox.jsonl'), outboxCursor: has('.outbox-cursor') ? P('.outbox-cursor') : null,
        undelivered: null, pidFiles: [], boardTags: [] });
    }
  }
  // 소비자 커서 배정
  // inbox.log(probe 기본)와 inbox.jsonl(local-bridge)은 줄기가 둘 다 'inbox' 라, 둘이 함께 있으면
  //   `.inbox-surfaced-cursor` 가 어느 쪽 것인지 이름만으론 알 수 없어요 → 배정하지 않고 미배정으로 보고해요.
  const stemCount = new Map();
  for (const f of found) stemCount.set(f.stem, (stemCount.get(f.stem) || 0) + 1);
  const channels = [];
  const lastSurfaced = has('.last-surfaced-cursor') ? P('.last-surfaced-cursor') : null;
  let lastOwner = null;
  if (lastSurfaced) lastOwner = found.find((f) => f.kind === 'probe-default') || (found.length === 1 ? found[0] : null);
  const unattachedCursors = [];
  if (lastSurfaced && !lastOwner) unattachedCursors.push({ cursorFile: lastSurfaced, why: found.length ? 'ambiguous — 폴더에 inbox 가 여럿이고 inbox.log 가 없어요' : 'no-inbox' });
  for (const f of found) {
    const cursors = [];
    const own = '.' + f.stem + '-surfaced-cursor';
    if (has(own)) {
      if (stemCount.get(f.stem) === 1) cursors.push({ cursorFile: P(own), consumer: own });
      else if (!unattachedCursors.some((u) => u.cursorFile === P(own))) unattachedCursors.push({ cursorFile: P(own), why: `ambiguous — 줄기 '${f.stem}' 의 inbox 가 여럿이에요` });
    }
    if (lastOwner === f) cursors.push({ cursorFile: lastSurfaced, consumer: '.last-surfaced-cursor' });
    if (!cursors.length) cursors.push({ cursorFile: null, consumer: null });
    for (const c of cursors) channels.push(Object.assign({}, f, c, { origin: 'discovered:' + D }));
  }
  // 이름 규약 밖의 «*-surfaced-cursor» 도 보고만 해요(판정은 안 함)
  for (const n of names) {
    if (n === '.last-surfaced-cursor' || !/^\..+-surfaced-cursor$/.test(n)) continue;
    const stem = n.slice(1, -'-surfaced-cursor'.length);
    if (!found.some((f) => f.stem === stem)) unattachedCursors.push({ cursorFile: P(n), why: 'no-matching-inbox' });
  }
  return { dir: D, channels, unattachedCursors };
}
function inferKind(inboxPath) {
  const n = path.basename(inboxPath);
  let m;
  if ((m = n.match(/^(.+)-inbox\.log$/))) return { kind: 'join-collab', agentId: m[1] };
  if ((m = n.match(/^local-(.+)\.log$/))) return { kind: 'join-local', agentId: m[1] };
  if (n === 'inbox.jsonl') return { kind: 'local-bridge', agentId: null };
  if (n === 'inbox.log') return { kind: 'probe-default', agentId: null };
  return { kind: 'explicit', agentId: null };
}

// ── 항목 메타 (본문 없이) ────────────────────────────────────────────────────
function itemMeta(o, idx, hit, redact) {
  const msg = (o && o.msg) || o || {};
  let from = msg.agentId || null;
  if (!from && hit.name === 'AgentText' && msg.value && typeof msg.value.agentId === 'string') from = msg.value.agentId;
  let at = null;
  const t = (o && o.t) != null ? o.t : (o && o.at) != null ? o.at : msg.timestamp;
  if (typeof t === 'number' && Number.isFinite(t)) at = new Date(t).toISOString();
  else if (typeof t === 'string' && !Number.isNaN(Date.parse(t))) at = new Date(Date.parse(t)).toISOString();
  const s = (v) => (typeof v === 'string' ? redact(v).slice(0, 200) : v == null ? null : redact(String(v)).slice(0, 200));
  return { idx, name: s(hit.name), from: s(from), source: s(msg.source || null), at, why: hit.why };
}

// ── 채널 평가 ───────────────────────────────────────────────────────────────
function evaluate(ch, ctx) {
  const out = {
    id: ch.kind + ':' + ch.inbox + (ch.cursorFile ? '#' + path.basename(ch.cursorFile) : ''),
    status: null, reason: null,
    bridge: { kind: ch.kind, pidFiles: ch.pidFiles || [], boardTags: ch.boardTags || [] },
    origin: ch.origin,
    agentId: ch.agentId || null,
    agentIdSource: ch.agentIdSource || null,
    selfAgentId: null, selfAgentIdSource: null,
    inbox: ch.inbox, inboxExists: exists(ch.inbox), inboxError: null,
    consumer: ch.consumer || null,
    cursorFile: ch.cursorFile || null, cursor: null, cursorSource: null, cursorMtime: null,
    total: null, newLines: null, rotatedSuspect: false,
    registry: null, ownership: null, owner: null,
    unreadMeaningful: null, unreadMeaningfulCount: null, truncated: false, oversizedLines: 0,
    classifierMode: null,
    outbox: ch.outbox || null, outboxExists: ch.outbox ? exists(ch.outbox) : false, outboxTotal: null,
    outboxCursor: ch.outboxCursor || null, outboxCursorValue: null, outboxPending: null,
    undelivered: ch.undelivered || null, undeliveredCount: null,
  };
  // 정체 — 판정의 «나에게 지목됨» 가지에 쓰여요
  //   --self-agent-id 가 늘 먼저. env 형태(INBOX_PATH) 채널은 훅이 실제로 쓰는 SELF_AGENT_ID 가 그다음이고, 그 밖의 채널은
  //   채널 자신의 정체(--agent-id · 파일 이름 · 브리지 락)가 판독기 환경에서 샌 env 값보다 앞서요.
  const selfCands = ch.origin === 'env'
    ? [[ctx.opts.selfAgentId, 'flag'], [ctx.envSelf, 'env'], [ch.agentId, ch.agentIdSource]]
    : [[ctx.opts.selfAgentId, 'flag'], [ch.agentId, ch.agentIdSource], [ctx.envSelf, 'env']];
  const sel = selfCands.find(([v]) => v);
  if (sel) { out.selfAgentId = sel[0]; out.selfAgentIdSource = sel[1]; }

  // 발신 쪽 (inbound 판정과 독립)
  if (out.outboxExists) out.outboxTotal = countLines(out.outbox);
  if (out.outboxCursor && out.outboxCursor !== 'memory') {
    const r = readCursorFile(out.outboxCursor);
    out.outboxCursorValue = r.ok ? r.value : null;
    // 커서 파일이 없으면 join-collab/join-local 은 0 부터 드레인해요 — 그 해석대로 대기 수를 내되, 값 자체는 null 로 남겨요.
    const base = r.ok ? r.value : (r.why === 'cursor-file-missing' ? 0 : null);
    if (out.outboxTotal != null && base != null) out.outboxPending = Math.max(0, out.outboxTotal - base);
  }
  if (out.undelivered && exists(out.undelivered)) out.undeliveredCount = countLines(out.undelivered);
  else if (out.undelivered) out.undeliveredCount = 0;

  // 소유
  const reg = loadRegistry(ch.inbox, ctx.opts.agentSessions, ctx.env);
  out.registry = { path: reg.path, resolvedBy: reg.resolvedBy, state: reg.state };
  if (reg.state === 'active') {
    out.owner = ownerOf(reg, ch.inbox);
    out.ownership = out.owner ? 'owned' : 'ownerless';
  } else out.ownership = 'no-registry';

  // inbox 줄 수 (소유와 무관하게 늘 보고)
  if (!out.inboxExists) { out.status = 'unknown'; out.reason = 'inbox-missing'; return out; }

  // 커서
  let cur = null;
  // LAST_SURFACED_CURSOR 는 probe 처럼 커서 파일을 덮어쓰지만, 훅의 env 형태를 재현할 때(채널이 INBOX_PATH 에서 왔고
  //   --cursor-file 플래그가 없을 때)만이에요 — 플래그로 이름 댄 커서 파일을 상속된 env 값이 이기면 안 돼요.
  if (ch.origin === 'env' && !ctx.opts.cursorFile && ctx.envCursor != null) {
    const n = Number(ctx.envCursor);
    cur = Number.isInteger(n) && n >= 0 ? { ok: true, value: n } : { ok: false, value: n || 0, why: 'cursor-unparseable' };
    out.cursorSource = 'env:LAST_SURFACED_CURSOR';
  } else if (out.cursorFile) {
    cur = readCursorFile(out.cursorFile);
    out.cursorSource = 'file';
    // 이름 규약으로 짝지은 커서가 실제로 쓰이는지는 이 도구가 알 수 없어요 — 마지막으로 움직인 시각을 실어
    //   판독기가 «멈춘 소비자» 를 스스로 가를 수 있게 해요(레지스트리 항목도 살아 있는 창을 뜻하지 않아요).
    try { out.cursorMtime = new Date(fs.statSync(out.cursorFile).mtimeMs).toISOString(); } catch { /* 없음 */ }
  }
  if (cur) out.cursor = cur.value;

  // 건너뜀 판정 — 세지 않지만 total 은 싸게 세어 둬요
  let skip = null;
  if (reg.state === 'active') {
    if (ctx.opts.session && !(reg.workers && reg.workers[ctx.opts.session])) skip = 'session-not-registered';
    else if (!out.owner) skip = 'ownerless';
    else if (ctx.opts.session && out.owner.sessionId !== ctx.opts.session) skip = 'other-owner';
  }
  const unknownWhy = !cur ? 'no-consumer-cursor' : !cur.ok ? cur.why : !ctx.classifier ? 'classifier-unavailable' : null;

  if (skip || unknownWhy) {
    out.total = countLines(ch.inbox);
    if (out.cursor != null && out.total != null) {
      out.newLines = Math.max(0, out.total - out.cursor);
      out.rotatedSuspect = out.cursor > out.total;
    }
    if (skip) { out.status = 'skipped'; out.reason = skip; }
    else { out.status = 'unknown'; out.reason = unknownWhy; }
    return out;
  }

  const k = ctx.classifierFor(out.selfAgentId);
  out.classifierMode = out.selfAgentId ? 'union' : 'listed-only';
  const items = [];
  let count = 0;
  let r;
  try {
    r = streamLines(ch.inbox, cur.value, (idx, text) => {
      let o; try { o = JSON.parse(text); } catch { return; }
      const hit = k.classify(o);
      if (!hit) return;
      count++;
      if (items.length < ctx.opts.maxItems) items.push(itemMeta(o, idx, hit, k.redact));
    });
  } catch (e) {
    // 있는데 못 여는 inbox(다른 프로세스의 배타 잠금 · 권한) — 한 채널의 실패가 실행 전체를 죽이지 않게 이 채널만 unknown.
    out.status = 'unknown'; out.reason = 'inbox-unreadable'; out.inboxError = (e && e.code) || String((e && e.message) || e);
    return out;
  }
  out.total = r.total;
  out.oversizedLines = r.oversized;
  out.newLines = Math.max(0, r.total - cur.value);
  out.rotatedSuspect = cur.value > r.total;
  if (out.rotatedSuspect) {
    // 커서가 줄 수보다 크면 파일이 회전(또는 잘림)됐다는 뜻이에요. 새 파일의 어디까지 노출됐는지는 알 수 없어요.
    out.status = 'unknown'; out.reason = 'rotated-suspect';
    return out;
  }
  out.unreadMeaningful = items;
  out.unreadMeaningfulCount = count;
  out.truncated = count > items.length;
  // 상한을 넘어 판정하지 못한 줄이 있으면, 의미 있는 항목을 못 찾았다는 건 «깨끗함» 이 아니라 «모름» 이에요
  //   (probe 는 그 줄도 파싱해요). 찾은 게 있으면 unread 가 이겨요.
  out.status = count > 0 ? 'unread' : out.oversizedLines > 0 ? 'unknown' : 'clean';
  if (out.status === 'unknown') out.reason = 'oversized-line';
  return out;
}

// 명시 채널(over)의 채워진 칸이 발견 채널(base)을 덮고, 비워 둔 칸은 발견값을 남겨요. 종류는 발견값이 이겨요.
function overlay(base, over) {
  const m = Object.assign({}, base);
  for (const [k, v] of Object.entries(over)) if (v != null && !(Array.isArray(v) && !v.length)) m[k] = v;
  if (base.kind && base.kind !== 'explicit') m.kind = base.kind;
  return m;
}

// ── main ───────────────────────────────────────────────────────────────────
function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); }
  catch (e) { return finish({ schema: SCHEMA, status: 'error', error: e.message }, true); }
  if (opts.help) {
    const head = fs.readFileSync(__filename, 'utf8').split('\n').slice(1).reduce((acc, l) => { if (acc.done || !l.startsWith('//')) acc.done = true; else acc.lines.push(l); return acc; }, { lines: [], done: false }).lines.map((l) => l.replace(/^\/\/ ?/, ''));
    process.stdout.write(head.join('\n') + '\n');
    process.exit(0);
  }
  const env = opts.noEnv ? {} : process.env;
  const ctx = {
    opts, env,
    envSelf: env.SELF_AGENT_ID || env.CONSTELLATION_AGENT_ID || null,
    envCursor: env.LAST_SURFACED_CURSOR != null && env.LAST_SURFACED_CURSOR !== '' ? env.LAST_SURFACED_CURSOR : null,
    classifier: null,
  };

  // 판정 블록
  const clsPath = path.resolve(opts.classifier || path.join(__dirname, 'pre-send-probe.cjs'));
  const classifierInfo = { source: clsPath, ok: false, blockSha256: null, blockBytes: null, classifierSha256: null, allowlistSize: null, error: null };
  try {
    ctx.classifier = loadClassifierSource(clsPath);
    const probeK = makeClassifier(ctx.classifier, null);
    Object.assign(classifierInfo, { ok: true, blockSha256: ctx.classifier.blockSha256, blockBytes: ctx.classifier.blockBytes, classifierSha256: ctx.classifier.classifierSha256, allowlistSize: probeK.allowlistSize });
  } catch (e) { ctx.classifier = null; classifierInfo.error = String(e.message || e); }
  const cache = new Map();
  ctx.classifierFor = (self) => { const key = self || ''; if (!cache.has(key)) cache.set(key, makeClassifier(ctx.classifier, self)); return cache.get(key); };

  // 채널 모으기
  const raw = [];
  const explicitInbox = opts.inbox || env.INBOX_PATH || null;
  if (explicitInbox) {
    const inf = inferKind(explicitInbox);
    const cf = opts.cursorFile || env.CURSOR_FILE_PATH || null;
    raw.push({
      explicit: true, origin: opts.inbox ? 'flag' : 'env',
      kind: inf.kind, inbox: path.resolve(explicitInbox),
      agentId: opts.agentId || inf.agentId, agentIdSource: opts.agentId ? 'flag' : (inf.agentId ? 'file-name' : null),
      cursorFile: cf ? path.resolve(cf) : null, consumer: cf ? path.basename(cf) : null,
      outbox: opts.outbox ? path.resolve(opts.outbox) : null,
      outboxCursor: opts.outboxCursor ? (opts.outboxCursor === 'memory' ? 'memory' : path.resolve(opts.outboxCursor)) : null,
      undelivered: opts.undelivered ? path.resolve(opts.undelivered) : null,
      pidFiles: [], boardTags: [],
    });
  } else if (opts.cursorFile || opts.outbox || opts.outboxCursor || opts.undelivered) {
    return finish({ schema: SCHEMA, status: 'error', error: '--cursor-file/--outbox/… 는 --inbox(또는 INBOX_PATH) 와 함께 써요' }, opts.json);
  }
  const dirs = [];
  for (const d of opts.dirs) {
    const r = discover(d);
    dirs.push({ dir: r.dir, error: r.error || null, channels: r.channels.length, unattachedCursors: r.unattachedCursors });
    raw.push(...r.channels);
  }
  if (!raw.length) {
    // 못 읽은 --dir 이 있으면 «채널 없음» 이 아니라 «그 폴더를 모름» — 사용법 오류(1)가 아니라 unknown(3)이에요.
    const dirErrors = dirs.filter((d) => d.error).length;
    if (dirErrors) {
      return finish({ schema: SCHEMA, asOf: new Date().toISOString(), status: 'unknown', exitCode: EXIT.unknown,
        readOnly: true, cursorUnit: 'non-empty-lines', session: opts.session || null, classifier: classifierInfo,
        summary: { channels: 0, clean: 0, unread: 0, unknown: 0, skipped: 0, unreadMeaningful: 0, dirErrors }, dirs, channels: [] }, opts.json);
    }
    return finish({ schema: SCHEMA, asOf: new Date().toISOString(), status: 'error', classifier: classifierInfo, dirs,
      error: opts.dirs.length ? '지정한 폴더에서 표준 이름의 inbox 를 찾지 못했어요' : '채널이 없어요 — --dir 또는 --inbox(INBOX_PATH) 를 주세요' }, opts.json);
  }
  // 커서 없는 명시 채널이 --dir 로 발견된 같은 inbox 와 겹치면 따로 세지 않고 발견 채널(들)에 겹쳐 얹어요 —
  //   안 그러면 커서 없는 사본 하나가 늘 unknown 이 되어 실행 전체를 3 으로 끌어내려요.
  const merged0 = [];
  for (const c of raw) {
    if (c.explicit && !c.cursorFile) {
      const targets = raw.filter((d) => !d.explicit && norm(d.inbox) === norm(c.inbox));
      // origin·explicit 는 발견 채널 것을 남겨요 — 그 커서는 발견에서 왔으니 env 커서 덮어쓰기 대상이 아니에요.
      if (targets.length) { for (const t of targets) { const { origin, explicit } = t; Object.assign(t, overlay(t, c), { origin, explicit }); } continue; }
    }
    merged0.push(c);
  }
  // 중복 제거: (inbox, cursorFile) 같으면 하나로 — 명시 채널이 준 값이 이기고, 명시가 비워 둔 칸은 발견값을 써요.
  const seen = new Map();
  for (const c of merged0) {
    const key = norm(c.inbox) + '|' + (c.cursorFile ? norm(c.cursorFile) : '');
    const prev = seen.get(key);
    if (!prev) { seen.set(key, c); continue; }
    const [base, over] = c.explicit ? [prev, c] : [c, prev];
    seen.set(key, overlay(base, over));
  }
  const channels = [...seen.values()].map((c) => evaluate(c, ctx));

  // 못 읽은 --dir 은 «그 폴더의 채널 상태를 모름» 이라 unknown 으로 셈해요(조용히 빠지면 남은 폴더가 clean 을 냄).
  const summary = { channels: channels.length, clean: 0, unread: 0, unknown: 0, skipped: 0, unreadMeaningful: 0, dirErrors: dirs.filter((d) => d.error).length };
  for (const c of channels) { summary[c.status]++; if (c.unreadMeaningfulCount) summary.unreadMeaningful += c.unreadMeaningfulCount; }
  const status = summary.unread ? 'unread' : (summary.unknown || summary.dirErrors) ? 'unknown' : summary.clean ? 'clean' : 'skipped';
  return finish({
    schema: SCHEMA,
    asOf: new Date().toISOString(),
    status, exitCode: EXIT[status],
    readOnly: true,
    cursorUnit: 'non-empty-lines',
    session: opts.session || null,
    classifier: classifierInfo,
    summary,
    dirs,
    channels,
  }, opts.json);
}

function finish(result, json) {
  if (result.exitCode == null) result.exitCode = EXIT[result.status];
  if (json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  else {
    const L = [];
    if (result.status === 'error') L.push(`[inbox-status] ERROR — ${result.error}`);
    else {
      L.push(`[inbox-status] ${result.status.toUpperCase()} — ${result.summary.channels} channel(s): clean=${result.summary.clean} unread=${result.summary.unread} unknown=${result.summary.unknown} skipped=${result.summary.skipped}`);
      if (!result.classifier.ok) L.push(`  ! classifier unavailable: ${result.classifier.error}`);
      for (const c of result.channels) {
        L.push(`  - [${c.status}${c.reason ? ':' + c.reason : ''}] ${c.bridge.kind} ${c.inbox}${c.consumer ? ' ← ' + c.consumer : ''} cursor=${c.cursor ?? '?'} total=${c.total ?? '?'}${c.unreadMeaningfulCount != null ? ' unread=' + c.unreadMeaningfulCount : ''}${c.owner ? ' owner=' + c.owner.sessionId.slice(0, 8) + '(' + (c.owner.role || '?') + ')' : ' ownership=' + c.ownership}`);
        for (const m of (c.unreadMeaningful || []).slice(0, 10)) L.push(`      line ${m.idx} ${m.name}${m.from ? ' from ' + m.from : ''}${m.at ? ' @ ' + m.at : ''}`);
      }
      for (const d of result.dirs || []) if (d.error) L.push(`  ! dir ${d.dir}: ${d.error}`);
      for (const d of result.dirs || []) for (const u of d.unattachedCursors) L.push(`  ? unattached cursor ${u.cursorFile} (${u.why})`);
    }
    process.stdout.write(L.join('\n') + '\n');
  }
  process.exitCode = result.exitCode;
}

main();
