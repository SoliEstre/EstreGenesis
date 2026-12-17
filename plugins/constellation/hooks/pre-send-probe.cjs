#!/usr/bin/env node
// pre-send-probe.cjs — cursor-tail probe per feedback_pre_send_inbound_check.md
//
// Usage:
//   LAST_SURFACED_CURSOR=<n> node pre-send-probe.cjs           # outbound-A2A pre-send probe (§13.16.10)
//   node pre-send-probe.cjs --rearm                            # cycle-end probe (§13.16.10 v2.5.2 ext; arms no waiter by default — §13.42)
//
// Exit codes:
//   0 = clean (no meaningful since cursor) — and, in --rearm mode only, meaningful inbound found while
//       the Stop input says stop_hook_active=true: the summary goes to stdout as {"systemMessage": …},
//       the stop is NOT blocked, and the cursor is held so the next turn end surfaces it to the model
//   2 = meaningful inbound surfaced (caller MUST inspect + decide; do not emit blindly). As a Stop hook
//       (--rearm), exit 2 BLOCKS the stop: Claude Code hands the stderr summary to the model and the
//       conversation continues so the agent reads the inbound before it goes idle
//
// As a module: require() runs nothing — no stdin read, no cursor write, no output, no exit — and
//   exports { classifyMeaningful, ALLOWLIST, redactSecrets }, so other tools judge inbox lines with
//   this exact §13.16.9 code instead of re-parsing the block text.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const REARM_MODE = process.argv.includes('--rearm');
const REPO_ROOT = path.resolve(__dirname, '..', '..');

// v2.5.8 env-var override form — share one script across EG / main-upstream / Hermes / future adopters
//   INBOX_PATH       → override inbox file (default: <script-dir>/../collab/inbox.log)
//   CURSOR_FILE_PATH → override cursor file (default: <script-dir>/../collab/.last-surfaced-cursor)
//   WATCHER_SCRIPT   → override watcher fallback path (default: <script-dir>/watcher-rearm.cjs — not
//                      shipped; when absent the probe only probes and the agent re-arms its own watcher)
//   LAST_SURFACED_CURSOR → override the cursor value itself (already supported)
const INBOX = process.env.INBOX_PATH
  ? path.resolve(process.env.INBOX_PATH)
  : path.resolve(__dirname, '..', 'collab', 'inbox.log');
const CURSOR_FILE = process.env.CURSOR_FILE_PATH
  ? path.resolve(process.env.CURSOR_FILE_PATH)
  : path.resolve(__dirname, '..', 'collab', '.last-surfaced-cursor');
const WATCHER_SCRIPT_PATH = process.env.WATCHER_SCRIPT
  ? path.resolve(process.env.WATCHER_SCRIPT)
  : path.resolve(__dirname, 'watcher-rearm.cjs');

// §13.16.9 A2A-intent allowlist — the enumerated-name half of the §13.16.9-a union (meaningful = these names ∪ envelopes addressed to SELF_AGENT_ID, minus transport/telemetry)
// transport / liveness / handshake / notice / board-directed UX residual all filtered out
// v2.5.20 extensions:
//   - Request/Reply: generic ask/respond envelopes (cross-agent S4-style coordination)
//   - Attachment: standalone attachment metadata envelope (Hermes 2026-06-01 11:09-11:11 UTC pattern)
//   - ArtifactManifest/ArtifactComplete: chunked transfer (§13.11 rule 5) anchor + close
//     (ArtifactChunk intentionally excluded — high-volume reassembly state, not meaningful at agent layer)
const ALLOWLIST = new Set([
  'Delegate', 'UserPrompt', 'WorkerReport', 'WorkerAck',
  'Report', 'BlockerManifest', 'BlockerNudge',
  'PRRequest', 'PRDraftReady', 'PRReviewAck',
  'PRMergeRequest', 'PRMergeAck', 'PRStatusUpdate',
  'PRRequestRejected',
  // AgentHello reclassified to handshake group (v2.5.2) — agent layer does not wake on it
  'Handoff', 'HandoffRequested', 'HandoffReady',
  'Command', 'Priority', 'Cancel',
  'DeadlockProbe', 'ReviewSLAAck', 'PreemptRequest',
  'PreemptForce', 'MediationProposal', 'MediationAck',
  'EscalationRequest',
  // v2.6.25 — 전달-실패와 선택-요청이 여기 없었어요. **드러난 방식이 성격을 말해줘요**: 어댑터가
  //   «회신이 오지 않았다» 고 알려줘서 찾았고, 그 시점에 서버가 이미 보낸
  //   `RelayUnreachable{msgId,targetAgentId,attemptCount,lastError}` 22건이 수신함에 **읽히지 않은 채**
  //   쌓여 있었어요. 내 발신이 끝내 닿지 않았다는 통지는 인바운드 중 **가장 조치 가능한** 것인데
  //   «의미 없음» 으로 걸러졌어요 — 통지가 와도 읽는 경로가 없으면 통지가 없는 것과 같아요.
  //   `Reply`(와이어 실측 0건)는 있는데 실제로 오는 `Response`(3건)가 빠져 있던 것도 같은 계열이에요:
  //   아무도 보내지 않는 이름을 지키는 가드는 작동하는 가드와 구분이 안 돼요.
  'RelayUnreachable',
  'Response',
  'SelectionPrompt', 'SelectionExpired',
  // v2.6.26 — 직전 컷(v2.6.25)이 4종만 넣고 **후보를 남겼어요.** 그 결과가 같은 세션 안에서 나왔어요:
  //   어댑터의 `SpecGapReport`(와이어 실측 11건 — 스펙 갭 리포트, 제품 제안 포함)가 걸러져서,
  //   미처리 제안이 수신함에 있는 동안 turn-end probe 는 «의미 있는 것 없음» 이라고 답했어요.
  //   불완전한 수정은 고치지 않은 것과 같은 자리에서 다시 물어요. 아래는 전부 **와이어 실측 근거**예요.
  'SpecGapReport', 'SpecGapCode',     // 어댑터가 보고하는 스펙 갭 + 그에 딸린 코드 근거
  'Proposal',                          // 피어가 우리에게 내는 제안
  'ReturnPackage',                     // 위탁 산출물의 반환
  'PhaseBScopeShare',                  // 협업 단계의 범위 공유
  'TaskEnvelope',                      // 우리에게 넘어온 작업 봉투
  // v2.5.20 extensions — generic coordination + attachment / chunked-transfer anchors
  'Request', 'Reply',
  'Attachment',
  // §13.13.3 (v2.4.97) — a bridge-coalesced utterance (see the reference copy for the measurement).
  'AgentText',
  'ArtifactManifest', 'ArtifactComplete',
]);

// ── §13.16.9 CLASSIFY BEGIN — 사본 간 **바이트 동일**해야 해요 (verify-meaningful-set-parity 가 단정) ──
// 열거된 이름만 의미 있다고 보면 어댑터가 발명한 이름은 «없는 메시지» 예요. 실측: hermes 의
// `Handshake` 1건이 실제 작업 요청인데 걸러졌고, 방에서 우리를 이름으로 호명한 `Say` 8건도
// 보이지 않았어요. 그래서 판정은 **합집합**이에요 — 열거는 하한으로 남고, 그 위에
// «나에게 왔고 전송/telemetry 가 아니면 의미 있음» 이 더해져요.
//
// 대체가 아니라 합집합인 게 핵심이에요. 반전만으로 갈아치우면 60일 창 실측 **-16%** 였고, 잃는 것
// 안에 `Report` 148 · `UserPrompt` 57 · `RelayUnreachable` 22 가 있었어요 — 마지막 것은
// v2.6.25 가 정확히 그걸 잃지 않으려고 넣은 이름이에요.
//
// 「에이전트-작성」 술어는 쓰지 않아요. 와이어의 `source` 는 `agent` 만이 아니라 `board`(사용자
// 발화 — `UserPrompt`) · `server`(전달 실패 — `RelayUnreachable`) 로도 와요. 그 둘이 **가장 조치
// 가능한 작성자**예요. 기준은 누가 썼는지가 아니라 **나에게 온 것인지**예요.
//
// 실측 비용: 60.2일 창에서 +10건 (하루 0.17건, +2%) — 9건이 실질. 수치 문턱은 두지 않아요:
// 재보지 않은 값을 규칙에 넣으면 그게 계약이 돼요 (문턱 「회당 10건」은 그렇게 만들려던 값이었어요).
const SELF_AGENT_ID = process.env.SELF_AGENT_ID || process.env.CONSTELLATION_AGENT_ID || null;
// v2.4.159 — **사람 앞에 찍기 전에 자격증명을 가려요.** 위 제외 목록은 «이름을 아는» 프레임만 막아요.
//   이름을 모르는 새 프레임이 키를 담고 오면 그건 다시 평문으로 나가요 — 그래서 출력 길목에도 둬요.
//   지문(sha256 앞 8자)으로 바꿔서 «어느 키인지» 는 대조할 수 있게 남기고 값은 안 남겨요.
function redactSecrets(s) {
  if (typeof s !== 'string' || !s) return s;
  return s.replace(/\b((?:ck|lk|pk|uk|sk)-)([A-Za-z0-9_-]{6,})\b/g, (m, pfx, body) => {
    let fp = '';
    try { fp = require('crypto').createHash('sha256').update(pfx + body).digest('hex').slice(0, 8); } catch (_) { fp = '?'; }
    return pfx + '<가림 fp:' + fp + '>';
  });
}
const EXCLUDE_NAMES = new Set([
  'Ack', 'AckProcessed', 'AgentHello', 'AgentList', 'History', 'ConnectionInfo',
  // v2.4.129 — **Ping·Pong 을 뺐어요.** 회수 계층에서 제외되는 것과 각성에서 흡수되는 건 다른 질문인데
  //   한 목록에 같이 있었어요. Ping 은 「상대가 **정말로** 처리 중인가」를 묻는 프로브고, 이 배포엔
  //   그걸 대신 답해 줄 층이 **없어요**(브릿지도 서버도 자동 Pong 을 안 해요 — 실측). 그래서 이름으로
  //   흡수하면 §13.13.1 사다리 2단계(“Ping 을 쏴라”)가 구조적으로 응답 불가가 돼요. 설령 전송층이
  //   대신 답하더라도 그 Pong 은 «전송이 살아 있다» 만 증명해요 — 워커가 나흘 죽어 있는 동안 깨끗한
  //   ack 가 오던 그 상태예요. 프로브의 답은 모델 층에서 나와야 뜻이 있어요. Pong 도 같은 이유로
  //   각성 대상이에요(발신자가 기다리는 답이라, 흡수되면 「죽었다」로 오판해요).
  'SERVER_HELLO', 'HELLO', 'Heartbeat', 'ArtifactChunk',
  // v2.4.155 — **선언 계열은 각성이 아니에요.** 규격은 이 부류를 「기계 소비 전용·사람에겐 소음」으로
  //   정하고 Web Push 와 워커 pending 분류기에서 빼는데(§13.23.4 4-소비자 필터), **이 probe 가
  //   다섯 번째 소비자인데 목록에 없었어요.** 그래서 워커가 에코 모드를 재선언할 때마다 발신 전
  //   probe 가 BLOCK 을 걸고(요청이 하나도 안 담긴 프레임인데) 사람 눈에도 매 턴 그 줄이 떴어요
  //   — 실측 2026-08-09: EchoModeState 하나로 하루 20건. 잃는 신호는 0이에요: 선언엔 답할 것이
  //   없고, 값의 정본은 서버의 latest-wins persist 맵이라 필요하면 언제든 읽어요.
  //   워커 쪽 목록엔 EchoModeState 가 이미 있었어요 — 같은 개념에 손 목록이 둘이라 생긴 비대칭이에요.
  'EchoModeState', 'CommandManifest', 'OpsState', 'CapabilityManifest', 'CorporateChart', 'RoleState', 'SeatTelemetry',
  // v2.4.159 — **키 관리 응답은 사람 앞에 펼칠 게 아니에요.** 실측 2026-08-10: 발급 응답이 의미-있는
  //   인바운드로 분류돼 probe 가 본문을 그대로 찍었고, **키 값이 대화 기록에 평문으로** 남았어요
  //   (그 키는 즉시 폐기·재발급했어요). 이 프레임의 소비자는 발급을 요청한 **기계**예요.
  'KeyIssued', 'KeyList', 'KeyRevoked', 'KeyRevokePending', 'CollabKeyIssued',
  'StateSync', 'StateUpdate', 'BoardState', 'CursorAdvance', 'Presence',
  'OnboardAck',            // 합류 환영 + 가이드 + 모드 선언 (실측 139건, 전부 우리 앞) — 의례
  'UserPromptAccepted',    // promptId + 큐 모드만 (실측 19건) — telemetry
]);
const EXCLUDE_TYPE_PREFIX = ['TEXT_MESSAGE_', 'RUN_', 'STEP_', 'TOOL_CALL_'];
let _selfIdentityWarned = false;
function classifyMeaningful(o) {
  // v2.5.44 자기 발신 에코 제외 — 브릿지는 outbound(ev:"sent")도 같은 파일에 적어요. 사본 두 벌에
  //   이 게이트가 **없었고**(플러그인 사본 포함), 이름 집합만 대조하던 검사는 그걸 통과시켰어요.
  if (o && o.ev === 'sent') return null;
  const msg = (o && o.msg) || o || {};
  // v2.5.20 이중 봉투 — 바깥 name 에 리터럴 "CUSTOM", 실제 MessageName 이 value.name 에 오는 형태.
  const outerName = msg.name || null;
  const innerName = (msg.value && msg.value.name) || null;
  const listed = (outerName && ALLOWLIST.has(outerName)) ? outerName
               : (innerName && ALLOWLIST.has(innerName) && (outerName === 'CUSTOM' || !outerName)) ? innerName
               : null;
  if (listed) return { name: listed, why: 'listed' };
  // 정체를 모르면 «나에게 왔는가» 를 판정할 수 없어요. 그때는 두 번째 가지를 끄되 **조용히 끄지
  //   않아요** — 관측 불가를 통과로 세지 않는 규율의 런타임 판이에요.
  if (!SELF_AGENT_ID) {
    if (!_selfIdentityWarned) {
      _selfIdentityWarned = true;
      console.error('[probe] NOTE: SELF_AGENT_ID / CONSTELLATION_AGENT_ID unset — the addressed-envelope branch is INACTIVE, so only enumerated names can wake this agent. Set it to enable §13.16.9 union classification.');
    }
    return null;
  }
  // 지목은 그 자체로 근거. 1:1 지목과 방 안의 호명(value.addressee[]) 둘 다 — 방 발화는
  //   targetAgentId 만 보면 안 보여요.
  const addressed = msg.targetAgentId === SELF_AGENT_ID
    || (msg.value && Array.isArray(msg.value.addressee) && msg.value.addressee.includes(SELF_AGENT_ID));
  if (!addressed) return null;
  const eff = (outerName && outerName !== 'CUSTOM') ? outerName : (innerName || outerName);
  // v2.4.128 — **본문 실린 ack 는 흡수하지 않아요.** ack 이름을 이름만 보고 버리면, 그 봉투에
  //   실질 회신을 담아 보낸 상대의 말이 조용히 사라지고 커서가 그 위로 전진해요(채택자 실측
  //   2026-08-01: 재기동 종결 보고가 그렇게 삼켜졌고, 커서 점프를 눈으로 본 관례가 겨우 잡았어요).
  //   뿌리는 §13.13 의 3계층이 **wire 에서 같은 이름을 쓰는 것**이에요 — 전송 계층 ack 와
  //   응용 계층 회신이 둘 다 'Ack' 로 와요. 그래서 이름이 아니라 **본문 모양**으로 갈라요:
  //   전송 ack 는 정해진 몇 칸만 채우고, 그 밖의 칸이 있으면 사람이 읽으라고 쓴 글이에요.
  //   (발신 쪽 규율은 반대 방향이에요 — 실질 회신을 ack 이름에 실지 말 것. ack 계열은 회수
  //    계층에서 **구조적으로 제외**돼서(§13.13.2) 재전달도 미전달 통지도 없거든요.)
  // v2.4.129 — **본문 검사는 ack 계열 이름에만.** 첫 판이 이 검사를 흡수 목록 *전체*에 걸었는데,
  //   그 목록엔 AgentHello·AgentList·History·ConnectionInfo 처럼 **본문이 있는 게 정상**인 이름들이
  //   있어요. 그래서 필터가 사실상 «본문 없는 것만 흡수» 로 뒤집혔고, 합류 인사 하나가 세션을
  //   깨우는 걸 라이브에서 봤어요(발효 30분 내). 규범이 겨눈 건 «전송 계층 이름을 응용 내용이
  //   타는 것» 이고 그건 ack 계열 셋뿐이에요 — 규격이 이름 댄 경우를 넘겨 적용한 게 원인이에요.
  const ACK_TIER_NAMES = new Set(['Ack', 'AckProcessed', 'AckCumulative']);
  if (eff && EXCLUDE_NAMES.has(eff) && !ACK_TIER_NAMES.has(eff)) return null;   // 그 밖의 흡수 이름은 본문과 무관하게 흡수
  if (eff && EXCLUDE_NAMES.has(eff)) {
    const v = msg.value;
    // 전송 칸 목록은 **실측으로 늘어난 목록**이에요 — 첫 판이 tier/nonce 를 빠뜨려서, 상대의
    //   순수 전송 ack(AckProcessed{ackFor,tier})가 «본문 있음» 으로 읽혀 깨웠어요(발효 몇 분 만에).
    //   그쪽 보고서에 그 이름이 적혀 있었는데 옮기지 않은 게 원인이라, 협업 상대의 봉투 형태를
    //   받을 때마다 여기를 훑는 게 규율이에요. 과잉 각성도 흡수만큼 고장이에요.
    const TRANSPORT_ACK_KEYS = new Set(['ackFor', 'kind', 'tier', 'nonce', 'from', 'recipients', 'offline', 'dedupHit', 'msgId', 'targetAgentId', 'attemptCount', 'lastError']);
    const bodyKeys = (v && typeof v === 'object' && !Array.isArray(v)) ? Object.keys(v) : [];
    const carriesBody = bodyKeys.some((k) => !TRANSPORT_ACK_KEYS.has(k));
    if (!carriesBody) return null;
    return { name: eff, why: 'ack-with-body' };
  }
  if (msg.type && EXCLUDE_TYPE_PREFIX.some((p) => String(msg.type).startsWith(p))) return null;
  return { name: eff || ('(unnamed type=' + (msg.type || '?') + ')'), why: 'addressed' };
}
// ── §13.16.9 CLASSIFY END ──

function readCursor() {
  if (process.env.LAST_SURFACED_CURSOR) {
    return Number(process.env.LAST_SURFACED_CURSOR);
  }
  if (fs.existsSync(CURSOR_FILE)) {
    return Number(fs.readFileSync(CURSOR_FILE, 'utf8').trim()) || 0;
  }
  return 0;
}

function writeCursor(n) {
  try {
    fs.writeFileSync(CURSOR_FILE, String(n));
  } catch (e) {
    console.error(`[probe] WARN cursor file write failed: ${e.message}`);
  }
}

function probe(cursor) {
  if (!fs.existsSync(INBOX)) {
    console.error(`[probe] inbox.log not found at ${INBOX} (cursor=${cursor})`);
    return { total: 0, newCount: 0, meaningful: [] };
  }
  const raw = fs.readFileSync(INBOX, 'utf8');
  const realLines = raw.split('\n').filter(Boolean);
  const totalCount = realLines.length;
  const newLines = realLines.slice(cursor);
  const meaningful = [];
  for (let i = 0; i < newLines.length; i++) {
    const l = newLines[i];
    let o;
    try { o = JSON.parse(l); } catch { continue; }
    const hit = classifyMeaningful(o);
    if (hit) {
      meaningful.push({ idx: cursor + i + 1, name: hit.name, why: hit.why, body: o });
    }
  }
  return { total: totalCount, newCount: newLines.length, meaningful };
}

function isWatcherAlive() {
  // v2.5.8 alive gate — main-upstream hardening (2026-06-01) — prevents spawn-leak
  // (every turn-close spawning a fresh watcher without checking creates a stack of
  // background processes). Cross-platform: tries `pgrep -f` first (POSIX), falls back
  // to `tasklist` (Windows). If neither tool is available (e.g., bare Windows without
  // git-bash), returns null = "unknown" — caller treats as "skip spawn; agent-side
  // rearm is canonical" rather than blind spawn.
  const { spawnSync } = require('child_process');
  const PGREP_PATTERN = path.basename(WATCHER_SCRIPT_PATH);
  try {
    const r = spawnSync('pgrep', ['-f', PGREP_PATTERN], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.trim().length > 0) return true;
    if (r.status === 1) return false; // pgrep ran, no match
  } catch (_) { /* pgrep not present */ }
  try {
    const r = spawnSync('tasklist', ['/V', '/FO', 'CSV'], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.includes(PGREP_PATTERN)) return true;
    if (r.status === 0) return false;
  } catch (_) { /* tasklist not present */ }
  return null; // unknown
}

function spawnWatcher(base) {
  // Best-effort: spawn detached background watcher script if one exists.
  // The agent layer is the canonical watcher per §13.16.6; this is a fallback
  // for the Stop hook surface where the agent has already exited the turn.
  // v2.5.8: alive gate prevents leak — if a watcher is already running, skip spawn.
  if (!fs.existsSync(WATCHER_SCRIPT_PATH)) {
    console.error(`[probe] no watcher-rearm.cjs found at ${WATCHER_SCRIPT_PATH} (skip spawn; agent-side rearm is canonical)`);
    return null;
  }
  const alive = isWatcherAlive();
  if (alive === true) {
    console.error(`[probe] watcher already alive (alive gate); skip spawn`);
    return null;
  }
  if (alive === null) {
    console.error(`[probe] watcher alive-check unavailable (no pgrep / tasklist); skip spawn — agent-side rearm is canonical`);
    return null;
  }
  // alive === false → safe to spawn
  try {
    const child = spawn(process.execPath, [WATCHER_SCRIPT_PATH, '--base', String(base)], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    return child.pid || null;
  } catch (e) {
    console.error(`[probe] watcher spawn failed: ${e.message}`);
    return null;
  }
}

// Stop-hook input (JSON on stdin) — read at most once, and only when the script runs (never on require).
//   --rearm reads it for stop_hook_active; the session id falls back to it when the env does not carry one.
let _hookInput;
function readHookInput() {
  if (_hookInput !== undefined) return _hookInput;
  _hookInput = null;
  try {
    if (!process.stdin.isTTY) {
      const data = fs.readFileSync(0, 'utf8');
      if (data && data.trim()) { const j = JSON.parse(data); if (j && typeof j === 'object') _hookInput = j; }
    }
  } catch (_) { /* no stdin payload */ }
  return _hookInput;
}

// ----- main -----
// Runs only when executed as a script. require() stops at the definitions above.

// The held-surface notice (stop_hook_active branch). Stop's systemMessage is shown to the user and does
//   not reach the model; additionalContext / decision:"block" on Stop would continue the conversation
//   again, which is exactly the chain this branch exists to avoid. So the model gets these lines from
//   the next turn end instead (cursor held). Hook output strings are capped at 10,000 characters by the
//   harness — stay under it rather than let the notice be swapped for a file path.
const SYSTEM_MESSAGE_CAP = 9000;
function heldSurfaceMessage(lines, count, cursor) {
  let text = `[probe] ${count} meaningful inbound in ${path.basename(INBOX)} arrived while a Stop hook was already continuing this turn — not blocking again (stop_hook_active). Held: the next turn end delivers it to the agent (cursor stays at ${cursor}).\n` + lines.join('\n');
  if (text.length > SYSTEM_MESSAGE_CAP) text = text.slice(0, SYSTEM_MESSAGE_CAP) + `\n… (truncated — read the inbox from line ${cursor + 1})`;
  return text;
}

function main() {
  // Only --rearm runs as a Stop hook, so only it looks at stop_hook_active (true = a Stop hook already
  //   continued this turn).
  const STOP_HOOK_ACTIVE = REARM_MODE && (readHookInput() || {}).stop_hook_active === true;   // boolean only: a string "false" must not hold the cursor

  const CURSOR = readCursor();
  const result = probe(CURSOR);

  console.error(`[probe] mode=${REARM_MODE ? 'rearm' : 'pre-send'} cursor=${CURSOR} total=${result.total} new=${result.newCount} meaningful=${result.meaningful.length}`);

  if (result.meaningful.length > 0) {
    const surfaced = [];
    for (const m of result.meaningful) {
      const v = m.body?.msg?.value || m.body?.value || {};
      surfaced.push(`  - line ${m.idx} ${m.name}: ${redactSecrets(JSON.stringify(v)).slice(0, 400)}`);
      console.error(surfaced[surfaced.length - 1]);
    }
    if (REARM_MODE) {
      // Cycle-end probe found meaningful inbound. Exit 2 BLOCKS the stop: Claude Code hands the stderr
      // summary above to the model and continues the conversation, so the agent reads the inbound now
      // instead of going idle on top of it.
      if (STOP_HOOK_ACTIVE) {
        // A Stop hook already continued this turn (stop_hook_active=true). Blocking again would chain
        // continuations until the harness cap ends them. Exit 0 and show the summary to the user via
        // systemMessage. The cursor is NOT advanced: systemMessage does not reach the model, so the next
        // turn end (stop_hook_active=false) surfaces the same lines through exit 2 and advances then.
        console.error(`[probe] REARM mode: stop_hook_active — ${result.meaningful.length} meaningful inbound held for the next turn end (no block, cursor stays ${CURSOR})`);
        const pid = spawnWatcher(result.total);
        if (pid) console.error(`[probe] watcher spawned pid=${pid} base=${result.total}`);
        process.stdout.write(JSON.stringify({ systemMessage: heldSurfaceMessage(surfaced, result.meaningful.length, CURSOR) }) + '\n');
        process.exit(0);
      }
      console.error(`[probe] REARM mode: ${result.meaningful.length} meaningful inbound landed pre-close — surface on next turn`);
      const pid = spawnWatcher(result.total);
      if (pid) console.error(`[probe] watcher spawned pid=${pid} base=${result.total}`);
      // v2.5.8: ADVANCE cursor even when meaningful found in REARM mode.
      // Rationale (main-upstream hardening, 2026-06-01): without advance, the next
      // turn-close re-detects the SAME meaningful inbound and exit-2 blocks
      // indefinitely. By advancing, the meaningful is surfaced once (stderr → the
      // model, in the continuation exit 2 creates), and subsequent probes start
      // clean. The agent's turn-start cursor-tail probe (§13.16.6 element 1) stays
      // the canonical surface — this hook surfaces once and advances, never blocks
      // twice on the same lines.
      writeCursor(result.total);
      process.exit(2);
    }
    // Pre-send mode: signal caller to inspect + decide (probe-then-inspect-or-abort).
    // Cursor NOT advanced here — the caller must surface + decide + advance after emit.
    process.exit(2);
  }

  console.error(`[probe] CLEAN — advance cursor to ${result.total} after emit`);
  if (REARM_MODE) {
    // Cycle-end clean: try the optional watcher script (WATCHER_SCRIPT); without one this is a no-op
    // and the agent re-arms its own watcher.
    const pid = spawnWatcher(result.total);
    if (pid) console.error(`[probe] watcher spawned pid=${pid} base=${result.total}`);
    // Advance cursor (clean cycle-end → cursor matches inbox total).
    writeCursor(result.total);
  }
  process.exit(0);
}

module.exports = { classifyMeaningful, ALLOWLIST, redactSecrets };

if (require.main === module) main();
