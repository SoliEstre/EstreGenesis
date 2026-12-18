#!/usr/bin/env node
'use strict';
/**
 * eg-peer.cjs — the deterministic half of /eg-peer: register, name, leave, rename and collapse peers in an
 * agent-docs repository several people share. Every rule lives in peer-scope.cjs beside this file (the resolver
 * the hooks read); this script only performs the file operations a person would otherwise do by hand, and
 * prints what it did. The layout judgment (step 0 of join) is the skill's, through layout-scan.cjs.
 *
 *   status                         mode, registrations, this checkout's name and where it came from, lint counts
 *   join <name> [--agent-id ID] [--private]
 *                                  register <name> if it is not registered yet (peer.json: identity only —
 *                                  reference, not copy), name this checkout (.agent/peer.local.json, ignored),
 *                                  and add the ignore lines the registry requires that .gitignore lacks.
 *                                  --private (a public source repository): no agentId in the tracked peer.json
 *                                  (give it through env instead), and this peer's handoff card is ignored too.
 *   migrate [--apply]              after a first registration: list the per-peer keys still in the common layer
 *                                  (state, location, identity) and move them into this peer's files with
 *                                  --apply; the common card is copied to this peer's card when it has none.
 *   leave <name>                   remove the registration (and this checkout's name if it was <name>)
 *   rename <old> <new>             move the folder, rewrite peer.json, and this checkout's name if it was <old>
 *   collapse                       exactly one peer left → its overrides fold into common; single-peer again
 *   lint                           the resolver's lint, exit 1 on any fail
 * All take --root DIR (default: the current folder). Output names files relative to the root; values of
 * settings are never printed. Exit 0 = done · 1 = refused (the message says why) · 2 = usage.
 */
const fs = require('fs');
const path = require('path');

function load() {
  try { return require('./peer-scope.cjs'); } catch (e) { process.stderr.write('eg-peer: peer-scope.cjs is not beside this script (' + String((e && e.code) || 'error') + ')\n'); process.exit(1); }
  return null;
}
const rel = (root, p) => path.relative(root, p).split(path.sep).join('/');
function readJson(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; } }
function writeJson(p, o) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(o, null, 2) + '\n'); }
function today() { return new Date().toISOString().slice(0, 10); }

// Append the lines .gitignore lacks (exact-line comparison, as lint does). → the lines added.
function ensureIgnores(root, lines) {
  const gi = path.join(root, '.gitignore');
  let text = ''; try { text = fs.readFileSync(gi, 'utf8'); } catch (_) { text = ''; }
  const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
  const add = lines.filter((l) => !have.has(l));
  if (!add.length) return [];
  const block = (text && !text.endsWith('\n') ? '\n' : '') + (text ? '\n' : '') + '# peer scope (eg-peer) — per-checkout files\n' + add.join('\n') + '\n';
  fs.writeFileSync(gi, text + block);
  return add;
}

function status(ps, root) {
  const m = ps.mode(root);
  const regs = ps.registrations(root);
  const w = ps.peerName(root, process.env);
  const L = ps.lint(root, { env: process.env });
  const count = (lv) => L.filter((x) => x.level === lv).length;
  console.log('mode: ' + m + (regs.length ? ' · peers: ' + regs.join(', ') : ''));
  console.log('this checkout: ' + (w.name ? w.name + ' (from ' + w.src + ')' : 'no name') + (w.ambiguous ? ' · AMBIGUOUS (EG_PEER says ' + w.ambiguous + ')' : ''));
  if (m === 'multi' && !(w.name && regs.includes(w.name) && !w.ambiguous)) console.log('state goes to the holding area until this checkout is named: /eg-peer join <name>');
  console.log('lint: ' + count('fail') + ' fail · ' + count('warn') + ' warn');
  return 0;
}

function join(ps, root, name, opt) {
  if (!ps.validName(name)) { console.error('refused: "' + name + '" is not a valid peer name (lowercase letters, digits, hyphens; not a reserved word)'); return 1; }
  const local = path.join(root, '.agent', 'peer.local.json');
  const cur = readJson(local);
  if (cur && typeof cur.peer === 'string' && cur.peer !== name) { console.error('refused: this checkout is already named "' + cur.peer + '" — leave or rename first'); return 1; }
  const dir = path.join(root, '.agent', 'peers', name);
  const idFile = path.join(dir, 'peer.json');
  const done = [];
  if (!fs.existsSync(idFile)) {
    const extra = { since: today() };
    if (opt.agentId && !opt.private) extra.agentId = opt.agentId;
    ps.initPeer(root, name, extra);
    done.push('registered ' + rel(root, idFile) + (opt.private ? ' (no agentId — give it through env)' : ''));
  } else {
    const id = readJson(idFile);
    if (!id || id.peer !== name) { console.error('refused: ' + rel(root, idFile) + ' does not name "' + name + '" (or does not parse)'); return 1; }
    done.push('already registered: ' + rel(root, idFile));
  }
  writeJson(local, { peer: name });
  done.push('named this checkout in ' + rel(root, local));
  const lines = ps.requiredIgnores().concat(opt.private ? ['.agent/peers/' + name + '/compact-handoff.md'] : []);
  const added = ensureIgnores(root, lines);
  if (added.length) done.push('.gitignore: added ' + added.length + ' line(s): ' + added.join(' '));
  for (const d of done) console.log(d);
  const regs = ps.registrations(root);
  if (regs.length >= 2) console.log('peers registered: ' + regs.length + ' — the layout recommendation applies again (see /eg-peer)');
  return 0;
}

function migrate(ps, root, apply) {
  const w = ps.peerName(root, process.env);
  if (ps.mode(root) !== 'multi' || !w.name || w.ambiguous || !ps.registrations(root).includes(w.name)) { console.error('refused: migrate runs after this checkout has joined as a registered peer (/eg-peer join <name>)'); return 1; }
  const plan = [];
  for (const [surface, s] of Object.entries(ps.SURFACES)) {
    if (s.cls !== 'key') continue;
    const keys = (s.stateKeys || []).concat(s.locationKeys || [], s.identityKeys || []);
    const cf = path.join(root, s.path);
    const c = readJson(cf);
    if (!c || typeof c !== 'object') continue;
    const move = keys.filter((k) => k in c);
    if (move.length) plan.push({ surface, file: cf, keys: move });
  }
  const commonCard = path.join(root, ps.SURFACES['compact-handoff'].path);
  const ownCard = ps.peerPath(root, 'compact-handoff', { env: process.env }).path;
  const copyCard = fs.existsSync(commonCard) && !fs.existsSync(ownCard);
  for (const p of plan) console.log((apply ? 'move ' : 'would move ') + p.keys.join(', ') + ' from ' + rel(root, p.file) + ' to ' + rel(root, ps.writeTarget(root, p.surface, { env: process.env })));
  if (copyCard) console.log((apply ? 'copy ' : 'would copy ') + rel(root, commonCard) + ' to ' + rel(root, ownCard) + ' (the common card stays for the others)');
  if (!plan.length && !copyCard) { console.log('nothing to migrate'); return 0; }
  if (!apply) { console.log('(dry run — rerun with --apply)'); return 0; }
  for (const p of plan) {
    const c = readJson(p.file);
    const target = ps.writeTarget(root, p.surface, { env: process.env });
    const own = readJson(target) || {};
    for (const k of p.keys) { if (!(k in own)) own[k] = c[k]; delete c[k]; }
    writeJson(target, own);
    writeJson(p.file, c);
  }
  if (copyCard) { fs.mkdirSync(path.dirname(ownCard), { recursive: true }); fs.copyFileSync(commonCard, ownCard); }
  return 0;
}

function leave(ps, root, name) {
  if (!ps.validName(name)) { console.error('refused: invalid name "' + name + '"'); return 1; }
  if (!fs.existsSync(path.join(root, '.agent', 'peers', name, 'peer.json'))) { console.error('refused: "' + name + '" is not registered'); return 1; }
  const m = ps.leavePeer(root, name);
  const local = path.join(root, '.agent', 'peer.local.json');
  const cur = readJson(local);
  if (cur && cur.peer === name) { fs.rmSync(local, { force: true }); console.log('removed this checkout\'s name (' + rel(root, local) + ')'); }
  console.log('left: ' + name + ' · mode now ' + m);
  return 0;
}

function rename(ps, root, from, to) {
  if (!ps.validName(from) || !ps.validName(to)) { console.error('refused: invalid name'); return 1; }
  const src = path.join(root, '.agent', 'peers', from), dst = path.join(root, '.agent', 'peers', to);
  if (!fs.existsSync(path.join(src, 'peer.json'))) { console.error('refused: "' + from + '" is not registered'); return 1; }
  if (fs.existsSync(dst)) { console.error('refused: ' + rel(root, dst) + ' already exists'); return 1; }
  fs.renameSync(src, dst);
  const id = readJson(path.join(dst, 'peer.json')) || {};
  id.peer = to;
  writeJson(path.join(dst, 'peer.json'), id);
  const local = path.join(root, '.agent', 'peer.local.json');
  const cur = readJson(local);
  if (cur && cur.peer === from) writeJson(local, { peer: to });
  console.log('renamed ' + from + ' → ' + to + (cur && cur.peer === from ? ' (this checkout renamed too)' : ''));
  return 0;
}

function collapse(ps, root) {
  try { const m = ps.collapse(root); console.log('collapsed the last peer into the common layer · mode now ' + m); return 0; }
  catch (e) { console.error('refused: ' + e.message); return 1; }
}

function lint(ps, root) {
  const L = ps.lint(root, { env: process.env });
  for (const x of L) console.log(x.level.toUpperCase().padEnd(5) + ' ' + x.msg);
  return L.some((x) => x.level === 'fail') ? 1 : 0;
}

function main(argv) {
  const opt = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
  const root = path.resolve(opt('--root') || process.cwd());
  const pos = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && ['--root', '--agent-id'].includes(argv[i - 1])));
  const [cmd, a1, a2] = pos;
  const ps = load();
  try {
    if (cmd === 'status') return status(ps, root);
    if (cmd === 'join' && a1) return join(ps, root, a1, { agentId: opt('--agent-id'), private: argv.includes('--private') });
    if (cmd === 'migrate') return migrate(ps, root, argv.includes('--apply'));
    if (cmd === 'leave' && a1) return leave(ps, root, a1);
    if (cmd === 'rename' && a1 && a2) return rename(ps, root, a1, a2);
    if (cmd === 'collapse') return collapse(ps, root);
    if (cmd === 'lint') return lint(ps, root);
  } catch (e) { console.error('refused: ' + (e && e.message ? e.message : String(e))); return 1; }
  console.error('usage: eg-peer.cjs status | join <name> [--agent-id ID] [--private] | migrate [--apply] | leave <name> | rename <old> <new> | collapse | lint   [--root DIR]');
  return 2;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { main, ensureIgnores };
