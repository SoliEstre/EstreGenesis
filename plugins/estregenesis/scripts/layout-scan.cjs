#!/usr/bin/env node
'use strict';
/**
 * layout-scan.cjs — read-only judge of the sidecar layout (A / B / C) of a folder and its siblings.
 *
 * 시드 Phase 2.5 의 배치 판단(Layout A sidecar-root · B sibling · C in-source)에서 «같은 PC 의 작업 폴더 관성»
 * 을 재는 도구예요. 판정 기준을 문장이 아니라 코드에 두려고 있어요 — 규칙이 도구 없이 손으로만 돌면 매번
 * 조금씩 다르게 읽혀요. /egsidecar 의 사전 점검·검증 단계도 이 도구로 «지금 배치» 와 «목표 배치가 됐는가» 를 재요.
 *
 * 무엇을 보나 (구조 표지만):
 *   - 대상 폴더(기본 cwd)와, 그 부모 폴더 바로 아래 형제 폴더들(한 단계, 재귀 없음).
 *   - 폴더마다: git 루트인지(`.git` 존재) · 에이전트 문서(`.agent/` · `AGENTS.md`) **존재 여부** · 사이드카 표지
 *     (`.agent/source-map.md`, multi-project 범위면 `.agent/<scope>/source-map.md`) **존재 여부** · 한 단계 아래
 *     하위 폴더가 git 루트인지 · 그 하위 폴더 이름이 무시 목록(`.gitignore` · `.git/info/exclude`)에 걸리는지.
 *   - `CLAUDE.md` 만 있는 폴더는 에이전트 문서로 세지 않아요(하네스 init 산출물이 흔해서 관성을 오염시켜요).
 * 무엇을 안 보나:
 *   - 파일 내용을 출력하지 않아요. 무시 목록은 «이 하위 폴더 이름이 걸리는가» 를 대조할 때만 읽고, 결과는
 *     참/거짓만 남겨요. 소스·기록·원격 URL·사용자 전역 git 설정은 열지 않아요. 절대 경로·부모 폴더 이름도
 *     출력하지 않아요(폴더 이름만).
 *   - 아무것도 쓰지 않아요. 심볼릭 링크·정션은 따라가지 않아요(밖으로 걸어 나가지 않게) — 건너뛴 개수만 알려요.
 *
 * 판정 (폴더 하나):
 *   A  = git 루트 + 에이전트 문서 + 사이드카 표지 + 첫 단계 하위 git 루트 1개 이상이 무시 목록에 걸림
 *   B  = git 루트 아님 + 하위 git 루트 2개 이상 + 그중 하나 이상이 에이전트 문서 + 사이드카 표지를 가짐 +
 *        나머지 하위 repo 에는 `.agent/` 가 없음(브릿지 파일 `AGENTS.md`·`CLAUDE.md` 만 있는 건 괜찮아요 —
 *        전환 뒤 가리킴 파일을 남긴 소스 모양). B 의 «프로젝트» 단위는 이 상위 폴더예요.
 *   C  = git 루트 + 에이전트 문서 + 사이드카 표지 없음 (하위 git 루트가 있어도·무시돼 있어도 C 예요 — 표지 없는
 *        사이드카 배치는 구조만으로 C 와 가를 수 없어서, 시드는 A·B 사이드카에 항상 source-map.md 를 두게 해요).
 *        무시된 하위 git 루트가 있는 C 엔 «표지 이전 사이드카일 수도» 근거 줄을 더해요 — 판정은 C 그대로, 확인은 사용자
 *   unclear = 사이드카 표지는 있는데 A·B 에 안 맞음(하위 repo 가 하나도 무시 안 됨 — submodule 일 수도 · 혼자 본
 *        사이드카 — source-map.md 를 가진 C repo(행 H 가 허용 · 예전 셋업)도 이렇게 보여요, 기록된 배치로 가려요 ·
 *        git 아닌 폴더에 에이전트 문서)
 *   무시 목록에서 `src/**` · `src/*` 처럼 폴더 «안» 을 가리키는 줄은 폴더 자체를 무시하지 않아요(git 은 독립 repo 인
 *        하위 폴더 안으로 내려가지 않아서 `?? src/` 로 남아요) — 그런 줄은 세지 않아요.
 *   none = 에이전트 문서 신호가 없음(평범한 소스 repo · 빈 폴더 · 여러 repo 를 담은 평범한 개발 폴더)
 *
 * 대상이 «사이드카 표지 + 하위 repo 없음» 이면(혼자 본 B 사이드카 모양) `--no-siblings` 여도 부모 폴더 한 단계만
 *   더 보고, 부모가 B 이고 대상이 그 사이드카면 대상을 B 로 적어요(근거엔 부모 안 repo 개수만, 이름 없음).
 *
 * 관성 (summary.inertia): 대상 자신은 빼고, 에이전트 문서가 있는 형제 프로젝트(A·B·C·unclear)가 **2개 이상**이고
 *   **모두 같은 배치**(A·B·C 중 하나)일 때만 그 배치. 하나라도 다르거나 unclear 면 null(관성 없음). 표지 이전
 *   사이드카 근거 줄이 붙은 C 형제는 배치가 확인 안 된 것이라 관성에선 unclear 로 세요(counts.preMarker = 그런 C
 *   의 개수 — counts.C 의 일부 · `--brief` 에도 나와요). 그 배치가
 *   `--drop` 으로 걸러진 배치(하네스 제약 · 공개 소스)면 역시 null — 시드 결정 순서에서 필터가 관성보다 먼저예요.
 *   대상 자신의 배치는 따로 보고해요(summary.self — «현재 폴더의 관성» 이 형제 관성보다 먼저예요).
 *
 * 사용:
 *   node layout-scan.cjs [--target DIR] [--no-siblings] [--exclude NAME[,NAME…]]… [--drop A|B|C[,…]]
 *                        [--brief] [--json | --text]
 *   --exclude      판정에서 뺄 형제 폴더 이름(남의 프로젝트·공유받은 폴더). 반복하거나 쉼표로 여러 개.
 *                  뺀 폴더는 열지도 않고, 이름만 excluded[] 에 남아요. Windows·macOS 에선 대소문자 무시.
 *   --no-siblings  대상 폴더만 판정해요(관성은 null). 위의 «혼자 본 B 사이드카» 확인만 예외.
 *   --drop         관성이 가리켜도 쓰지 않을 배치(이미 필터로 빠진 배치).
 *   --brief        형제는 개수·판정 집계만 내고 이름·근거 줄은 내지 않아요(남의 폴더 안 repo 이름이 출력에 안 남게).
 *
 * 종료 코드: 0 = 판정 끝(관성이 없어도 0) · 1 = 인자 오류 또는 대상이 폴더가 아님.
 * 의존성 0 (node 내장만).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const SCANNER = { name: 'layout-scan', version: '0.2.0' };
const LAYOUTS = ['A', 'B', 'C'];
const MARKER = 'source-map.md';
const MAX_FOLDERS = 400;                 // a parent with more siblings than this is not a work-folder parent
const MAX_SUBS = 400;
const IGNORE_CAP = 256 * 1024;
const CASE_FOLD = process.platform !== 'linux';   // git's core.ignorecase default follows the filesystem
const fold = (s) => (CASE_FOLD ? String(s).toLowerCase() : String(s));

// ── small helpers ───────────────────────────────────────────────────────────
const lstat = (p) => { try { return fs.lstatSync(p); } catch (_) { return null; } };
const isDir = (p) => { const s = lstat(p); return !!s && s.isDirectory(); };
const isFile = (p) => { const s = lstat(p); return !!s && s.isFile(); };
// `.git` is a folder in a main checkout and a file in a linked worktree or submodule — both are git roots
const isGitRoot = (p) => { const s = lstat(path.join(p, '.git')); return !!s && (s.isDirectory() || s.isFile()); };
const skipName = (n) => n.startsWith('.') || n === 'node_modules';

/** Real child folders only: dot folders, node_modules, symlinks and junctions are skipped (never followed, but counted). */
function childDirs(abs, cap) {
  let ents;
  try { ents = fs.readdirSync(abs, { withFileTypes: true }); } catch (_) { return null; }
  const names = ents.filter((e) => e.isDirectory() && !e.isSymbolicLink() && !skipName(e.name)).map((e) => e.name).sort();
  const links = ents.filter((e) => e.isSymbolicLink() && !skipName(e.name)).length;
  return { names: names.slice(0, cap), truncated: names.length > cap, links };
}

/** Agent docs that count for classification: a `.agent/` folder or an `AGENTS.md` file. `CLAUDE.md` alone does not. */
function agentDocs(abs) {
  const out = [];
  if (isDir(path.join(abs, '.agent'))) out.push('.agent/');
  if (isFile(path.join(abs, 'AGENTS.md'))) out.push('AGENTS.md');
  return out;
}

/** The sidecar marker: `.agent/source-map.md`, or `.agent/<scope>/source-map.md` one level down (multi-project scope). */
function sidecarMarker(abs) {
  const agent = path.join(abs, '.agent');
  if (!isDir(agent)) return null;
  if (isFile(path.join(agent, MARKER))) return '.agent/' + MARKER;
  const kids = childDirs(agent, MAX_SUBS);
  if (kids && kids.names.some((n) => isFile(path.join(agent, n, MARKER)))) return '.agent/<scope>/' + MARKER;
  return null;
}

function readCapped(f) {
  try {
    const fd = fs.openSync(f, 'r');
    try {
      const buf = Buffer.alloc(IGNORE_CAP);
      const n = fs.readSync(fd, buf, 0, IGNORE_CAP, 0);
      return buf.slice(0, n).toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch (_) { return null; }
}

/** One path segment of a gitignore glob → RegExp (`*` `?` `[…]`, `[!…]`); everything else literal. */
function segmentRegex(seg) {
  let re = '';
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i];
    if (c === '\\' && i + 1 < seg.length) { re += seg[++i].replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'); continue; }
    if (c === '*') { while (seg[i + 1] === '*') i++; re += '[^/]*'; continue; }
    if (c === '?') { re += '[^/]'; continue; }
    if (c === '[') {
      const end = seg.indexOf(']', i + 2);
      if (end > i) {
        let body = seg.slice(i + 1, end);
        if (body[0] === '!') body = '^' + body.slice(1);
        re += '[' + body.replace(/\\/g, '\\\\') + ']';
        i = end;
        continue;
      }
    }
    re += c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  }
  return new RegExp('^' + re + '$', CASE_FOLD ? 'i' : '');
}

/**
 * Apply one ignore file's lines to the first-level folder `names`, in order (last match wins, as in git).
 * A line counts only when, after stripping a leading `/` or `**\/` and a trailing `/`, it is a single path
 * segment: a deeper path never lists a first-level folder. That includes `src/**` and `src/*` — they match what
 * is inside `src`, not `src` itself, and git does not descend into a nested repo, so the folder stays visible
 * (`git status` shows `?? src/`); their negation does not re-include the folder either. Single-segment globs are
 * matched against the name (so an allow-list `.gitignore` — `/*` then `!/.agent/` … — ignores the source folder).
 * File contents never leave this function; only the per-name true/false does.
 */
function applyIgnoreText(text, names, state) {
  for (let line of text.replace(/^﻿/, '').split(/\r?\n/)) {
    line = line.replace(/(?<!\\)\s+$/, '');
    if (!line || line.startsWith('#')) continue;
    let neg = false;
    if (line.startsWith('!')) { neg = true; line = line.slice(1); }
    else if (line.startsWith('\\!') || line.startsWith('\\#')) line = line.slice(1);
    const core = line.replace(/^\*\*\//, '').replace(/^\//, '').replace(/\/$/, '');
    if (!core || core.includes('/')) continue;
    const glob = /[*?[]/.test(core);
    const re = glob ? segmentRegex(core) : null;
    for (const n of names) {
      const hit = glob ? re.test(n) : fold(core.replace(/\\(.)/g, '$1')) === fold(n);
      if (hit) state.set(n, neg ? null : 'listed');
    }
  }
}

/**
 * Which of `names` are ignored by the folder's `.git/info/exclude` (read first) and its root `.gitignore`
 * (read second — in git a `.gitignore` line beats info/exclude). The user's global excludes file is not read.
 * Returns { listed: Set<name>, via: Set<source> }.
 */
function ignoredNames(abs, names) {
  const state = new Map(names.map((n) => [n, null]));
  const via = new Set();
  const sources = [];
  if (isDir(path.join(abs, '.git'))) sources.push(['.git/info/exclude', path.join(abs, '.git', 'info', 'exclude')]);
  sources.push(['.gitignore', path.join(abs, '.gitignore')]);
  for (const [label, f] of sources) {
    if (!names.length || !isFile(f)) continue;
    const text = readCapped(f);
    if (text == null) continue;
    const before = new Map(state);
    applyIgnoreText(text, names, state);
    for (const n of names) if (state.get(n) && state.get(n) !== before.get(n)) via.add(label);
  }
  return { listed: new Set(names.filter((n) => state.get(n))), via };
}

/** The structure of a non-git folder's nested repos, as the B rule sees it. */
function bParts(abs, skipFold) {
  const kids = childDirs(abs, MAX_SUBS);
  if (!kids) return null;
  const nested = kids.names.filter((n) => !(skipFold && skipFold.has(fold(n))) && isGitRoot(path.join(abs, n)));
  const info = nested.map((n) => {
    const p = path.join(abs, n);
    const docs = agentDocs(p);
    return { name: n, docs, full: docs.includes('.agent/'), marker: docs.includes('.agent/') ? sidecarMarker(p) : null };
  });
  const sidecars = info.filter((i) => i.marker);
  const others = info.filter((i) => !i.marker);
  const othersFull = others.filter((i) => i.full);
  const isB = !isGitRoot(abs) && nested.length >= 2 && sidecars.length >= 1 && othersFull.length === 0;
  return { kids, nested, info, sidecars, others, othersFull, isB };
}

// ── one folder ──────────────────────────────────────────────────────────────
function judgeFolder(abs, skipFold) {
  const evidence = [];
  const git = isGitRoot(abs);
  const docs = agentDocs(abs);
  const marker = docs.includes('.agent/') ? sidecarMarker(abs) : null;
  evidence.push(git ? 'git root' : 'not a git root');
  if (docs.length) evidence.push('agent docs: ' + docs.join(', '));
  else if (isFile(path.join(abs, 'CLAUDE.md'))) evidence.push('CLAUDE.md only (not counted as agent docs)');
  if (marker) evidence.push('sidecar marker: ' + marker);

  if (git) {
    const kids = childDirs(abs, MAX_SUBS);
    if (!kids) return { layout: 'unclear', evidence: evidence.concat('folder not readable') };
    if (kids.truncated) evidence.push('more than ' + MAX_SUBS + ' subfolders — only the first ' + MAX_SUBS + ' (by name) were looked at');
    if (kids.links) evidence.push(kids.links + ' linked subfolder(s) not followed');
    const nested = kids.names.filter((n) => isGitRoot(path.join(abs, n)));
    if (!docs.length) return { layout: 'none', evidence: evidence.concat('no agent docs') };
    if (!nested.length) {
      if (marker) {
        return { layout: 'unclear', sidecarCandidate: true, evidence: evidence.concat('sidecar marker but no source repo inside — on its own this is a B sidecar (judge its project folder), a sidecar whose source is not here yet, or a C repo that has a source-map.md for another reason (check the recorded layout)') };
      }
      return { layout: 'C', evidence: evidence.concat('no nested git root') };
    }
    const { listed, via } = ignoredNames(abs, nested);
    const ignored = nested.filter((n) => listed.has(n));
    const notIgnored = nested.filter((n) => !listed.has(n));
    const nestedDocs = nested.filter((n) => agentDocs(path.join(abs, n)).length > 0);
    if (ignored.length) evidence.push('nested git root ignored (' + [...via].join(' + ') + '): ' + ignored.join(', '));
    if (notIgnored.length) evidence.push('nested git root NOT ignored: ' + notIgnored.join(', '));
    if (nestedDocs.length) evidence.push('nested git root carrying its own agent docs: ' + nestedDocs.join(', '));
    if (isFile(path.join(abs, '.gitmodules'))) evidence.push('.gitmodules present (submodules are not judged)');
    if (!marker) {
      const out = evidence.concat('no sidecar marker (.agent/' + MARKER + ') — nested repos alone do not make a sidecar layout');
      // still C: a sidecar set up before the marker existed looks exactly like this, so say so — the user decides
      if (ignored.length) out.push('possibly a pre-marker sidecar (an ignored nested git root and no marker) — confirm with the user before treating it as C');
      return ignored.length ? { layout: 'C', preMarker: true, evidence: out } : { layout: 'C', evidence: out };
    }
    if (ignored.length) return { layout: 'A', evidence };
    return { layout: 'unclear', evidence: evidence.concat('sidecar marker + nested git roots, but none of them is ignored — a submodule, or a missing .gitignore entry') };
  }

  const parts = bParts(abs, skipFold);
  if (!parts) return { layout: 'unclear', evidence: evidence.concat('folder not readable') };
  const { kids, nested, sidecars, others, othersFull, isB } = parts;
  if (kids.truncated) evidence.push('more than ' + MAX_SUBS + ' subfolders — only the first ' + MAX_SUBS + ' (by name) were looked at');
  if (kids.links) evidence.push(kids.links + ' linked subfolder(s) not followed');
  if (nested.length) evidence.push('nested git roots: ' + nested.length + (sidecars.length ? ' (sidecar-marked: ' + sidecars.map((i) => i.name).join(', ') + ')' : ''));
  if (isB) {
    const bridges = others.filter((i) => i.docs.length);
    return {
      layout: 'B',
      evidence: evidence.concat('sidecar beside source: ' + sidecars.map((i) => i.name).join(', ') + ' | ' + others.map((i) => i.name).join(', ')
        + (bridges.length ? ' (bridge file only in: ' + bridges.map((i) => i.name).join(', ') + ')' : '')),
    };
  }
  if (docs.length) return { layout: 'unclear', evidence: evidence.concat('agent docs in a folder that is not a git root') };
  if (sidecars.length) {
    const why = nested.length < 2 ? 'a sidecar-marked repo with no source repo beside it'
      : 'a sidecar-marked repo beside other repos that carry their own .agent/ (' + othersFull.length + ') — a shared folder, not one B project';
    return { layout: 'unclear', evidence: evidence.concat(why) };
  }
  if (nested.length) return { layout: 'none', evidence: evidence.concat('a folder of separate repos with no sidecar marker — not one project') };
  return { layout: 'none', evidence: evidence.concat('no agent docs') };
}

// ── whole scan ──────────────────────────────────────────────────────────────
function scan(opt) {
  const target = path.resolve(opt.target);
  if (!isDir(target)) throw new Error('target is not a folder');
  const parent = path.dirname(target);
  const hasParent = parent !== target;
  const parentKids = hasParent ? childDirs(parent, MAX_FOLDERS) : null;
  // the name as it is on disk (Windows and macOS keep whatever case was typed in a path)
  let selfName = path.basename(target) || target;
  if (parentKids) { const real = parentKids.names.find((n) => fold(n) === fold(selfName)); if (real) selfName = real; }
  const excludeFold = new Map((opt.exclude || []).map((n) => [fold(n), n]));
  const drop = (opt.drop || []).filter((k) => LAYOUTS.includes(k));
  const folders = [];
  const judged = judgeFolder(target);
  const sidecarCandidate = !!judged.sidecarCandidate;
  delete judged.sidecarCandidate;
  const self = { name: selfName, self: true, ...judged };
  folders.push(self);
  const report = { scanner: SCANNER.name + '@' + SCANNER.version, target: selfName, siblings: !opt.noSiblings, brief: !!opt.brief, folders, excluded: [], warnings: [] };

  // A B sidecar judged on its own: git root + agent docs + marker + nothing nested. In B the project unit is the
  // parent folder, so look one level up — even with --no-siblings, because this is the target's own project —
  // and report the target as B when the parent is B with the target as its sidecar. Counts only, no names.
  if (sidecarCandidate && hasParent) {
    const p = bParts(parent, new Set(excludeFold.keys()));
    if (p && p.isB && p.sidecars.some((i) => fold(i.name) === fold(selfName))) {
      self.layout = 'B';
      self.evidence.push('member of a B project: the parent folder is B, this folder is its sidecar, and ' + (p.nested.length - 1) + ' other git root(s) sit beside it');
      if (!opt.noSiblings) report.warnings.push('the target sits inside a B project, so its siblings are that project\'s own repos — to measure inertia across work folders, rerun with --target set to the B project folder');
    }
  }

  let siblingNames = [];
  if (!opt.noSiblings) {
    if (!hasParent) report.warnings.push('the target has no parent folder — no siblings to scan');
    else if (!parentKids) report.warnings.push('parent folder not readable — no siblings scanned');
    else {
      if (parentKids.truncated) report.warnings.push('more than ' + MAX_FOLDERS + ' sibling folders — only the first ' + MAX_FOLDERS + ' (by name) were looked at');
      if (parentKids.links) report.warnings.push(parentKids.links + ' linked sibling folder(s) (symlink / junction) skipped — not followed');
      siblingNames = parentKids.names.filter((n) => fold(n) !== fold(selfName));
      const home = path.resolve(os.homedir());
      if (fold(parent) === fold(home)) report.warnings.push('the parent folder is the home folder, not a work-folder parent — the inertia below is weak evidence');
    }
    // a C target inside a B project's folder may be that project's source repo — say so, do not reclassify
    if (hasParent && self.layout === 'C') {
      const p = bParts(parent, new Set(excludeFold.keys()));
      if (p && p.isB) self.evidence.push('the parent folder judges B — this may be the source repo of that B project; check the recorded layout');
    }
  }
  const siblings = [];
  for (const n of siblingNames) {
    if (excludeFold.has(fold(n))) { report.excluded.push(n); continue; }
    siblings.push({ name: n, ...judgeFolder(path.join(parent, n)) });
  }
  for (const [k, n] of excludeFold) {
    if (k === fold(selfName)) report.warnings.push('--exclude names the target itself — the target is always judged');
    else if (!report.excluded.some((x) => fold(x) === k)) report.warnings.push('--exclude ' + n + ': no such sibling folder');
  }
  for (const s of siblings) delete s.sidecarCandidate;
  if (!opt.brief) folders.push(...siblings);

  report.summary = inertiaOf(siblings, opt.noSiblings, drop);
  report.summary.self = self.layout;
  if (drop.length) report.summary.dropped = drop;
  return report;
}

function inertiaOf(siblings, noSiblings, drop) {
  // counts.preMarker = how many of the C siblings carry the pre-marker hint (a subset of counts.C)
  const counts = { A: 0, B: 0, C: 0, unclear: 0, none: 0, preMarker: 0 };
  for (const f of siblings) { counts[f.layout]++; if (f.preMarker) counts.preMarker++; }
  const projects = counts.A + counts.B + counts.C + counts.unclear;
  const base = { scanned: siblings.length, projects, counts };
  if (noSiblings) return { ...base, inertia: null, basis: 'siblings not scanned (--no-siblings)' };
  if (projects < 2) return { ...base, inertia: null, basis: projects + ' sibling project(s) with agent docs — inertia needs at least 2' };
  // a C sibling that may be a pre-marker sidecar has an unconfirmed layout: for inertia it counts as unclear
  const firmC = counts.C - counts.preMarker, unclear = counts.unclear + counts.preMarker;
  const firm = { A: counts.A, B: counts.B, C: firmC };
  const kinds = LAYOUTS.filter((k) => firm[k] > 0);
  if (unclear === 0 && kinds.length === 1) {
    const k = kinds[0];
    if ((drop || []).includes(k)) return { ...base, inertia: null, basis: projects + ' sibling projects with agent docs, all layout ' + k + ', but layout ' + k + ' is filtered out (--drop) — no inertia' };
    return { ...base, inertia: k, basis: projects + ' sibling projects with agent docs, all layout ' + k };
  }
  const parts = kinds.map((k) => k + ' ' + firm[k]);
  if (counts.unclear) parts.push('unclear ' + counts.unclear);
  if (counts.preMarker) parts.push('possibly pre-marker C ' + counts.preMarker + ' (counted as unclear)');
  return { ...base, inertia: null, basis: 'mixed: ' + parts.join(', ') + ' — no inertia' };
}

// ── main ────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const o = { target: process.cwd(), noSiblings: false, exclude: [], drop: [], brief: false, text: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[++i]; if (v == null) throw new Error(a + ' needs a value'); return v; };
    if (a === '--target') o.target = val();
    else if (a === '--no-siblings') o.noSiblings = true;
    else if (a === '--exclude') o.exclude.push(...val().split(',').map((s) => s.trim()).filter(Boolean));
    else if (a === '--drop') {
      for (const k of val().split(',').map((s) => s.trim().toUpperCase()).filter(Boolean)) {
        if (!LAYOUTS.includes(k)) throw new Error('--drop takes A, B or C');
        o.drop.push(k);
      }
    }
    else if (a === '--brief') o.brief = true;
    else if (a === '--json') o.text = false;
    else if (a === '--text') o.text = true;
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error('unknown argument ' + a);
  }
  return o;
}

function toText(r) {
  const out = [];
  for (const f of r.folders) out.push(`${f.self ? '*' : ' '} ${f.name}: ${f.layout} — ${f.evidence.join('; ')}`);
  if (r.brief && r.siblings) {
    const c = r.summary.counts;
    const pm = c.preMarker ? ` (possibly pre-marker sidecars: ${c.preMarker})` : '';
    out.push(`  siblings: ${r.summary.scanned} scanned — A ${c.A}, B ${c.B}, C ${c.C}${pm}, unclear ${c.unclear}, none ${c.none} (names not shown: --brief)`);
  }
  if (r.excluded.length) out.push('  excluded (not opened): ' + r.excluded.join(', '));
  out.push(`inertia: ${r.summary.inertia || 'none'} — ${r.summary.basis}`);
  out.push(`target layout: ${r.summary.self}`);
  for (const w of r.warnings) out.push('warning: ' + w);
  return out.join('\n');
}

if (require.main === module) {
  let opt;
  try { opt = parseArgs(process.argv.slice(2)); } catch (e) { console.error('[layout-scan] ' + e.message); process.exit(1); }
  if (opt.help) {
    console.log('usage: node layout-scan.cjs [--target DIR] [--no-siblings] [--exclude NAME[,NAME...]] [--drop A|B|C[,...]] [--brief] [--json | --text]');
    process.exit(0);
  }
  let report;
  try { report = scan(opt); } catch (e) { console.error('[layout-scan] ' + (e && e.message ? e.message : e)); process.exit(1); }
  console.log(opt.text ? toText(report) : JSON.stringify(report, null, 2));
  process.exit(0);
}

module.exports = { scan, judgeFolder, inertiaOf, ignoredNames, applyIgnoreText, sidecarMarker, parseArgs };
