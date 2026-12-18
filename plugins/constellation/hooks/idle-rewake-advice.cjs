#!/usr/bin/env node
// idle-rewake-advice.cjs — tell a setup skill (bootstrap / upgrade) whether to offer the idle-rewake
// Stop hook (idle-rewake.cjs, same folder) as RECOMMENDED, OPTIONAL or NOT AVAILABLE for a project, and
// whether it is already wired. Advisory only: always exits 0; unreadable or invalid files are reported.
//
// Levels (first match wins):
//   NOT AVAILABLE — the rewake cannot work here:
//     - Claude Code older than 2.1.322 (the lowest version the asyncRewake mechanism was observed on),
//     - hooks are off: `disableAllHooks: true` in any settings scope, or `allowManagedHooksOnly: true`
//       in managed settings (user, project, local and plugin hooks then do not run),
//     - the /before-compact skill is not reachable: neither the Constellation plugin is active nor a
//       `.claude/skills/before-compact/SKILL.md` exists in the project or user folder. The wake only
//       tells the model to run that skill; without it the wake spends a turn for nothing.
//   OPTIONAL — idle compaction is off (idleCompaction false, autoCompactEnabled false,
//     DISABLE_AUTO_COMPACT truthy, or DISABLE_COMPACT truthy — that one turns off all compaction:
//     nothing compacts on idle, so a rewake only keeps the card fresh), or
//     the main conversation's cache TTL is forced to 5 minutes (FORCE_PROMPT_CACHING_5M truthy,
//     CLAUDE_CODE_PROMPT_CACHE_TTL=5m, or promptCacheTtl "5m": the cache is cold long before the wake).
//   RECOMMENDED — otherwise.
// A CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS (idle compaction only above that many context tokens; default
// 200K, floor 100K) is reported as a caveat: a large value effectively turns idle compaction off.
// The 1-hour TTL itself depends on the account (subscription within plan usage; API keys and usage
// credits get 5 minutes) and cannot be read from files — every output, UNKNOWN included, says so.
//
// Inputs, ascending precedence: the global config file .claude.json (only `autoCompactEnabled`, where
// the in-app config writes it; lowest), user <userDir>/settings.json, project
// <project>/.claude/settings.json, local <project>/.claude/settings.local.json, managed settings
// (managed-settings.json, then managed-settings.d/*.json in name order); when the project is the home
// folder, its .claude/settings.json is the user file and is read once, as the user layer. <userDir> is CLAUDE_CONFIG_DIR
// when set, else <home>/.claude; the global config is <CLAUDE_CONFIG_DIR>/.claude.json or
// <home>/.claude.json. Managed folder: Windows C:/Program Files/ClaudeCode, macOS
// /Library/Application Support/ClaudeCode, Linux /etc/claude-code (override: --managed-dir).
// Top-level keys: the highest scope that defines the key wins. Environment: this process's env,
// overlaid per key by each settings file's "env" block in precedence order (settings env is applied to
// the session, so it wins over the launching shell). `enabledPlugins` merges per plugin key the same way.
//
// Version: the version the newest session transcript of this project was written by
// (<userDir>/projects/<encoded project path>/*.jsonl) — that is the binary that runs the hook, which
// need not be the `claude` on PATH (an IDE extension bundles its own). Fallback: `claude --version`;
// a disagreement between the two is reported. --cc-version overrides both (tests).
//
// Wired detection:
//   settings route — any Stop hook entry (any scope) whose command runs the hook («idle-rewake» in it,
//                    not «idle-rewake-advice», or the hook file's path — the predicate the hook uses);
//                    checks asyncRewake === true, timeout >= minutes*60+60, that the entry sits inside
//                    a group ({ "hooks": [ ... ] }) rather than bare in the Stop array, and that it is
//                    not in the committed project settings. The hook ignores a registration that only
//                    that file carries (no Stop entry running the hook in the local or user settings),
//                    so such an entry is reported as IGNORED — not wired, the wake is off for everyone —
//                    and as needing a move; one that a per-user entry repeats is reported as needing
//                    removal (it hands every collaborator a machine-local path). A `rewakeMessage` is
//                    reported as a note, not a problem: it only
//                    replaces the wake's «Stop hook blocking error from command "Stop":» prefix (the
//                    hook's stderr, marker included, is still appended); a custom text belongs in the
//                    config's `message`.
//   plugin route   — env IDLE_REWAKE is "1" or "true" (process env or a settings env block) AND the
//                    Constellation plugin is installed (<userDir>/plugins/installed_plugins.json, user
//                    scope or a project/local install for this project) AND it is not disabled in
//                    enabledPlugins AND the installed version ships the hook (its installPath, or the
//                    cache folder for its version, holds hooks/idle-rewake.cjs and a hooks.json Stop
//                    entry running it; older versions are reported as needing an update). The plugin
//                    entry clamps minutes to 50 (--max-min 50). An IDLE_REWAKE in the committed project
//                    settings' env block that neither the local nor the user settings' env repeats is
//                    ignored by the hook: the route is reported as IGNORED, not active, and needing a
//                    move; one that a per-user env repeats is reported as needing removal.
//   both routes    — flagged: the plugin instance normally stands down when the settings instance
//                    armed, so it works, but one route is enough.
// The settings-route snippet points at the idle-rewake.cjs beside this tool. Run from the plugin
// cache, that path is a versioned folder; the output then says to copy the file to a stable folder
// that is not committed and register it by its absolute path.
// Config .agent/idle-rewake.json (override: IDLE_REWAKE_FILE) holds parameters only: minutes, message,
// enabled (false = project-wide kill switch), allowHeadless. A UTF-8 BOM is tolerated; a non-object
// config is ignored; non-boolean enabled/allowHeadless are ignored (reported).
// Minutes >= 52 are flagged: idle compaction fires at 90 % of the TTL (about 54 minutes on a 1-hour
// TTL, read from the 2.1.322 code) and the hook counts from the turn's end, so a wake that late can
// land at or after idle compaction.
//
// Usage: node idle-rewake-advice.cjs [--project <dir>] [--home <dir>] [--managed-dir <dir>]
//                                    [--cc-version <x.y.z>] [--json]
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const DEFAULT_MINUTES = 50;
const PLUGIN_MAX_MINUTES = 50;
// Idle compaction fires at 90 % of the TTL (about 54 min on a 1-hour TTL, read from the 2.1.322 code);
// the hook counts from the turn's end, later than the last request, so leave a margin below that.
const LATE_MINUTES = 52;
const MIN_VERSION = [2, 1, 322];
const HOOK_FILE = path.join(__dirname, 'idle-rewake.cjs');
const TTL_CAVEAT = 'The 1-hour prompt-cache TTL depends on the account: subscriptions get 1 hour within plan usage;'
  + ' API keys and usage credits get 5 minutes. This cannot be read from settings files, so the advice assumes the'
  + ' 1-hour case unless a 5-minute TTL is forced in settings or the environment.';
const VERSIONED_NOTE_TEXT = 'this path is versioned; copy idle-rewake.cjs to a stable folder that is not committed (a per-machine folder such as ~/.claude/hooks/, or a git-ignored folder in the project) and point the command there by its absolute path';
const ENV_CAVEAT ='Environment values are read from this process; a session launched from another shell may see a'
  + ' different environment (settings "env" blocks are included either way).';

const truthy = (v) => v != null && String(v).trim() !== '' && !/^(0|false|no|off)$/i.test(String(v).trim());
// The hook's own test for the plugin-route opt-in: exactly "1" or "true".
const optedIn = (v) => v != null && /^(1|true)$/i.test(String(v).trim());
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// Minutes: a non-empty IDLE_REWAKE_MIN wins over the config's `minutes`; a value that is not a positive
// number — from either source — means 50, never the other source's value. `invalid` names the rejected
// value and where it came from. The same function as in idle-rewake.cjs, character for character
// (idle-rewake-advice.test.cjs compares the two and runs both on the same inputs).
function resolveMinutes(envRaw, cfgRaw) {
  const envSet = envRaw !== undefined && envRaw !== null && String(envRaw) !== '';
  const raw = envSet ? envRaw : cfgRaw;
  const from = envSet ? 'env' : 'config';
  if (raw === undefined) return { minutes: 50, source: 'default', invalid: null };
  const n = typeof raw === 'number' || typeof raw === 'string' ? Number(raw) : NaN;
  if (Number.isFinite(n) && n > 0) return { minutes: n, source: from, invalid: null };
  return { minutes: 50, source: 'default', invalid: { from, value: raw } };
}
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const slash = (p) => String(p).split(path.sep).join('/');

function defaultManagedDir() {
  if (process.platform === 'win32') return 'C:/Program Files/ClaudeCode';
  if (process.platform === 'darwin') return '/Library/Application Support/ClaudeCode';
  return '/etc/claude-code';
}

function parseArgs(argv) {
  const o = { project: process.cwd(), home: os.homedir(), managedDir: null, ccVersion: null, json: false };
  const named = { '--project': 'project', '--home': 'home', '--managed-dir': 'managedDir', '--cc-version': 'ccVersion' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') { o.json = true; continue; }
    if (has(named, a) && argv[i + 1] != null) { o[named[a]] = argv[++i]; continue; }
    const eq = a.indexOf('=');
    if (eq > 0 && has(named, a.slice(0, eq))) o[named[a.slice(0, eq)]] = a.slice(eq + 1);
  }
  o.project = path.resolve(o.project);
  o.home = path.resolve(o.home);
  o.managedDir = o.managedDir ? path.resolve(o.managedDir) : defaultManagedDir();
  return o;
}

// Peer layer — peer-scope.cjs beside this file. null = read the file as before: a single-peer repository, or no
// resolver (onMissing fires when peer registrations exist, so the downgrade is never silent).
// { value, peer } or { error } in a multi-peer repository.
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

// { status: 'ok'|'absent'|'invalid'|'unreadable', data, error }
function readJsonFile(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
    if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return { status: 'absent', data: null };
    return { status: 'unreadable', data: null, error: (e && e.code) || String(e) };
  }
  try {
    const data = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (!isPlainObject(data)) return { status: 'invalid', data: null, error: 'top level is not a JSON object' };
    return { status: 'ok', data };
  } catch (e) { return { status: 'invalid', data: null, error: e.message }; }
}

// Stop hook entries: { entry, bare } — grouped ({ matcher?, hooks: [entry] }) or bare in the array.
function stopEntries(settings) {
  const list = settings && isPlainObject(settings.hooks) && Array.isArray(settings.hooks.Stop) ? settings.hooks.Stop : [];
  const out = [];
  for (const g of list) {
    if (!isPlainObject(g)) continue;
    if (Array.isArray(g.hooks)) { for (const h of g.hooks) if (isPlainObject(h)) out.push({ entry: h, bare: false }); }
    else if (typeof g.command === 'string') out.push({ entry: g, bare: true });
  }
  return out;
}

// Does a Stop command run the idle-rewake hook? «idle-rewake» not followed by «-advice» (the file and
// any copy named after it), or the hook file's own path or file name. The same predicate is in
// idle-rewake.cjs (there with the running hook's own path, so a renamed copy counts too).
function runsRewakeHook(cmd, hookFile) {
  if (typeof cmd !== 'string') return false;
  const c = cmd.split('\\').join('/');
  if (/idle-rewake(?!-advice)/i.test(c)) return true;
  if (!hookFile) return false;
  const full = String(hookFile).split('\\').join('/');
  if (c.toLowerCase().includes(full.toLowerCase())) return true;
  const base = full.slice(full.lastIndexOf('/') + 1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return base !== '' && new RegExp('(^|[\\s/"\'])' + base + '($|[\\s"\'])', 'i').test(c);
}
const isRewakeCommand = (cmd) => runsRewakeHook(cmd, HOOK_FILE);

function parseVersion(s) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(s || ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
function cmpVersion(a, b) { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1; return 0; }

function probeClaudeVersion(env) {
  try {
    // Windows: `claude` may be a .cmd shim, which needs a shell; a constant command line, no arguments to escape.
    const opts = { env, encoding: 'utf8', timeout: 15000, windowsHide: true };
    const r = process.platform === 'win32' ? spawnSync('claude --version', { ...opts, shell: true }) : spawnSync('claude', ['--version'], opts);
    if (r.error || r.status !== 0) return { raw: null, error: r.error ? (r.error.code || r.error.message) : 'exit ' + r.status };
    return { raw: String(r.stdout || '').trim(), error: null };
  } catch (e) { return { raw: null, error: String((e && e.message) || e) }; }
}

// The Claude Code version recorded by the newest session transcript of `project`:
// <userDir>/projects/<project path with every non-alphanumeric character replaced by "-">/*.jsonl,
// newest file by mtime, newest line with a `version` field in its last 256 KB. null when none.
function sessionVersion(userDir, project) {
  try {
    const want = String(project).replace(/[^A-Za-z0-9]/g, '-');
    const base = path.join(userDir, 'projects');
    const fold = (s) => (process.platform === 'win32' ? s.toLowerCase() : s);
    const dir = fs.readdirSync(base).find((d) => fold(d) === fold(want));
    if (!dir) return null;
    const files = fs.readdirSync(path.join(base, dir)).filter((f) => f.endsWith('.jsonl'))
      .map((f) => { const p = path.join(base, dir, f); try { return { p, m: fs.statSync(p).mtimeMs }; } catch { return null; } })
      .filter(Boolean).sort((a, b) => b.m - a.m);
    for (const { p } of files.slice(0, 3)) {
      const size = fs.statSync(p).size;
      const n = Math.min(size, 256 * 1024);
      const buf = Buffer.alloc(n);
      const fd = fs.openSync(p, 'r');
      try { fs.readSync(fd, buf, 0, n, size - n); } finally { fs.closeSync(fd); }
      const lines = buf.toString('utf8').split('\n');
      for (let i = lines.length - 1; i >= 0; i--) {
        let e; try { e = JSON.parse(lines[i]); } catch { continue; }
        if (isPlainObject(e) && typeof e.version === 'string' && parseVersion(e.version)) return { version: e.version, file: p };
      }
    }
  } catch {}
  return null;
}

function samePath(a, b) {
  const n = (p) => { const r = path.resolve(String(p)); return process.platform === 'win32' ? r.toLowerCase() : r; };
  try { return n(a) === n(b); } catch { return false; }
}

function advise({ project, home, env, managedDir, ccVersion }) {
  env = env || {};
  const configDir = env.CLAUDE_CONFIG_DIR ? path.resolve(String(env.CLAUDE_CONFIG_DIR)) : null;
  const userDir = configDir || path.join(home, '.claude');
  const globalConfigPath = configDir ? path.join(configDir, '.claude.json') : path.join(home, '.claude.json');
  managedDir = managedDir || defaultManagedDir();

  // ── settings layers, ascending precedence ───────────────────────────────────
  const layers = [];
  const fileReport = [];
  const addLayer = (scope, file) => {
    const r = readJsonFile(file);
    fileReport.push({ scope, path: file, status: r.status, ...(r.error ? { error: r.error } : {}) });
    layers.push({ scope, path: file, data: r.data });
  };
  const userSettingsFile = path.join(userDir, 'settings.json');
  const projectSettingsFile = path.join(project, '.claude', 'settings.json');
  addLayer('user', userSettingsFile);
  // The project is the home folder: its .claude/settings.json is the user's own file, read once as
  // the user layer (as the hook's committed-opt-in check treats it), never as committed settings.
  const projectIsUser = samePath(projectSettingsFile, userSettingsFile);
  if (!projectIsUser) addLayer('project', projectSettingsFile);
  addLayer('local', path.join(project, '.claude', 'settings.local.json'));
  addLayer('managed', path.join(managedDir, 'managed-settings.json'));
  const dropDir = path.join(managedDir, 'managed-settings.d');
  let dropFiles = [];
  try { dropFiles = fs.readdirSync(dropDir).filter((f) => f.toLowerCase().endsWith('.json')).sort(); } catch {}
  for (const f of dropFiles) addLayer('managed', path.join(dropDir, f));

  const key = (k) => {
    let val, src = 'default';
    for (const l of layers) if (l.data && has(l.data, k)) { val = l.data[k]; src = l.scope; }
    return { val, src };
  };
  const mergedEnv = {};
  const envSrc = {};
  for (const [k, v] of Object.entries(env)) { mergedEnv[k] = v; envSrc[k] = 'process'; }
  const enabledPlugins = {};
  const enabledSrc = {};
  for (const l of layers) {
    const e = l.data && l.data.env;
    if (isPlainObject(e)) for (const [k, v] of Object.entries(e)) { mergedEnv[k] = v == null ? '' : String(v); envSrc[k] = 'settings:' + l.scope + '.env'; }
    const ep = l.data && l.data.enabledPlugins;
    if (isPlainObject(ep)) for (const [k, v] of Object.entries(ep)) { enabledPlugins[k] = v; enabledSrc[k] = l.scope; }
  }
  const envOf = (k) => ({ val: mergedEnv[k], src: has(mergedEnv, k) ? envSrc[k] : 'unset' });

  const caveats = [TTL_CAVEAT, ENV_CAVEAT];
  const notAvailable = [];
  const reasons = [];

  // ── version gate ────────────────────────────────────────────────────────────
  // The binary that runs the hook is the one hosting the session, which need not be the `claude` on
  // PATH (an IDE extension bundles its own). Prefer the version the newest session transcript of this
  // project was written by; fall back to `claude --version`.
  let versionRaw = ccVersion;
  let versionSource = 'flag';
  if (versionRaw == null) {
    const s = sessionVersion(userDir, project);
    const p = probeClaudeVersion(env);
    if (s) {
      versionRaw = s.version;
      versionSource = 'session transcript';
      const pv = p.raw == null ? null : parseVersion(p.raw);
      const sv = parseVersion(s.version);
      if (pv && sv && cmpVersion(pv, sv) !== 0) caveats.push(`claude --version on PATH reports ${pv.join('.')}, but the newest session transcript of this project was written by ${sv.join('.')}; the version gate uses the session's version (the binary that runs the hook).`);
    } else {
      versionRaw = p.raw;
      versionSource = 'claude --version';
      if (p.raw == null) caveats.push(`Claude Code version unknown (claude --version failed: ${p.error}); the rewake needs 2.1.322 or later.`);
    }
  }
  const version = versionRaw == null ? null : parseVersion(versionRaw);
  if (versionRaw != null && !version) caveats.push(`Claude Code version unknown (could not parse ${JSON.stringify(String(versionRaw))}); the rewake needs 2.1.322 or later.`);
  if (version && cmpVersion(version, MIN_VERSION) < 0) {
    notAvailable.push(`Claude Code ${version.join('.')} is older than ${MIN_VERSION.join('.')}, the lowest version the asyncRewake Stop hook was observed to work on. Update Claude Code first.`);
  }

  // ── hooks switched off ──────────────────────────────────────────────────────
  const hookOff = [];
  for (const l of layers) if (l.data && l.data.disableAllHooks === true) hookOff.push(`disableAllHooks is true (${l.scope} settings ${l.path})`);
  for (const l of layers) if (l.scope === 'managed' && l.data && l.data.allowManagedHooksOnly === true) hookOff.push(`allowManagedHooksOnly is true (managed settings ${l.path}): user, project, local and plugin hooks do not run`);
  const hooksState = hookOff.length ? 'DISABLED' : 'enabled';
  if (hookOff.length) notAvailable.push('Hooks are DISABLED: ' + hookOff.join('; ') + '.');

  // ── Constellation plugin ────────────────────────────────────────────────────
  const registryPath = path.join(userDir, 'plugins', 'installed_plugins.json');
  const reg = readJsonFile(registryPath);
  if (reg.status === 'invalid' || reg.status === 'unreadable') caveats.push(`plugin registry ${registryPath} is ${reg.status} (${reg.error}); the Constellation plugin is treated as not installed.`);
  const regPlugins = reg.data && isPlainObject(reg.data.plugins) ? reg.data.plugins : {};
  const pluginKeys = Object.keys(regPlugins).filter((k) => /^constellation@/.test(k));
  const recordsFor = (k) => {
    const v = regPlugins[k];
    const recs = Array.isArray(v) ? v : isPlainObject(v) ? [v] : [];
    return recs.filter((r) => isPlainObject(r) && (!r.scope || r.scope === 'user' || r.scope === 'managed'
      || ((r.scope === 'project' || r.scope === 'local') && r.projectPath && samePath(r.projectPath, project))));
  };
  const installedKeys = pluginKeys.filter((k) => recordsFor(k).length > 0);
  const activeKeys = installedKeys.filter((k) => enabledPlugins[k] !== false);
  // Does an active install ship the hook? installPath (or the cache layout
  // <userDir>/plugins/cache/<marketplace>/constellation/<version>) must hold hooks/idle-rewake.cjs and a
  // hooks.json Stop entry that runs it. Older plugin versions have neither.
  const installs = [];
  for (const k of activeKeys) {
    for (const r of recordsFor(k)) {
      const marketplace = k.slice(k.indexOf('@') + 1);
      const root = typeof r.installPath === 'string' && r.installPath ? r.installPath
        : r.version ? path.join(userDir, 'plugins', 'cache', marketplace, 'constellation', String(r.version)) : null;
      let ships = false;
      if (root) {
        let file = false;
        try { file = fs.statSync(path.join(root, 'hooks', 'idle-rewake.cjs')).isFile(); } catch {}
        const manifest = readJsonFile(path.join(root, 'hooks', 'hooks.json'));
        ships = file && manifest.status === 'ok' && stopEntries(manifest.data).some(({ entry }) => isRewakeCommand(entry.command));
      }
      installs.push({ key: k, version: r.version || null, path: root, shipsHook: ships });
    }
  }
  const pluginInfo = {
    registryPath,
    registryStatus: reg.status,
    installed: installedKeys.length > 0,
    keys: installedKeys,
    disabledIn: installedKeys.filter((k) => enabledPlugins[k] === false).map((k) => ({ key: k, scope: enabledSrc[k] })),
    active: activeKeys.length > 0,
    installs,
    shipsHook: installs.some((i) => i.shipsHook),
  };

  // ── /before-compact reachable ───────────────────────────────────────────────
  const skillPaths = [path.join(project, '.claude', 'skills', 'before-compact', 'SKILL.md'), path.join(userDir, 'skills', 'before-compact', 'SKILL.md')];
  const skillFound = skillPaths.filter((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
  const beforeCompact = { reachable: pluginInfo.active || skillFound.length > 0, via: pluginInfo.active ? 'constellation plugin' : skillFound.length ? skillFound[0] : null };
  if (!beforeCompact.reachable) {
    notAvailable.push('The /before-compact skill is not reachable: the Constellation plugin is not active and no .claude/skills/before-compact/SKILL.md exists in the project or user folder. The wake would ask for a skill the session does not have.');
  }

  // ── compaction / TTL ────────────────────────────────────────────────────────
  const idle = key('idleCompaction');
  const auto = key('autoCompactEnabled');
  const ttlKey = key('promptCacheTtl');
  const dac = envOf('DISABLE_AUTO_COMPACT');
  const dc = envOf('DISABLE_COMPACT');
  const minTok = envOf('CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS');
  const ttlEnv = envOf('CLAUDE_CODE_PROMPT_CACHE_TTL');
  const force5 = envOf('FORCE_PROMPT_CACHING_5M');

  const globalCfg = readJsonFile(globalConfigPath);
  let globalAuto;
  if (globalCfg.status === 'ok') { if (has(globalCfg.data, 'autoCompactEnabled')) globalAuto = globalCfg.data.autoCompactEnabled; }
  else caveats.push(`global config ${globalConfigPath} is ${globalCfg.status}${globalCfg.error ? ' (' + globalCfg.error + ')' : ''}: a global autoCompactEnabled set there is unknown to this advice.`);
  let autoVal = auto.val, autoSrc = auto.src;
  if (auto.src === 'default' && globalAuto !== undefined) { autoVal = globalAuto; autoSrc = 'global config'; }

  const offReasons = [];
  if (autoVal === false) offReasons.push(`autoCompactEnabled is false (${autoSrc})`);
  if (truthy(dac.val)) offReasons.push(`DISABLE_AUTO_COMPACT=${dac.val} (${dac.src})`);
  if (truthy(dc.val)) offReasons.push(`DISABLE_COMPACT=${dc.val} (${dc.src}) turns off all compaction`);
  const autoCompact = offReasons.length === 0;
  if (idle.val === false) offReasons.push(`idleCompaction is false (${idle.src} settings)`);
  const idleCompaction = offReasons.length === 0;
  if (minTok.val != null && String(minTok.val).trim() !== '') {
    const n = Number(minTok.val);
    caveats.push(`CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS=${minTok.val} (${minTok.src}): idle compaction runs only when the context holds at least ${Number.isFinite(n) ? Math.max(100000, n) : 'that many'} tokens (default 200000, never below 100000); a large value effectively turns it off, and the rewake then only keeps the card fresh.`);
  }

  const ttlReasons = [];
  if (truthy(force5.val)) ttlReasons.push(`FORCE_PROMPT_CACHING_5M=${force5.val} (${force5.src})`);
  if (ttlEnv.val === '5m') ttlReasons.push(`CLAUDE_CODE_PROMPT_CACHE_TTL=5m (${ttlEnv.src})`);
  if (ttlKey.val === '5m') ttlReasons.push(`promptCacheTtl is "5m" (${ttlKey.src} settings)`);
  let ttlMain;
  if (ttlReasons.length) ttlMain = '5m';
  else if (ttlEnv.val != null && ttlEnv.val !== '') ttlMain = String(ttlEnv.val);
  else if (typeof ttlKey.val === 'string' && ttlKey.val) ttlMain = ttlKey.val;
  else ttlMain = 'account-default';

  let level;
  if (notAvailable.length) {
    level = 'NOT AVAILABLE';
    reasons.push(...notAvailable);
  } else {
    level = 'RECOMMENDED';
    if (!idleCompaction) {
      level = 'OPTIONAL';
      reasons.push('Idle compaction is off: ' + offReasons.join('; ') + '. Nothing compacts on idle, so the rewake only keeps the compact-handoff card fresh.');
    }
    if (ttlReasons.length) {
      level = 'OPTIONAL';
      reasons.push('The main conversation\'s prompt cache is forced to a 5-minute TTL: ' + ttlReasons.join('; ') + '. The cache is already cold long before the wake.');
    }
    if (level === 'RECOMMENDED') {
      reasons.push('Idle compaction is on and no 5-minute cache TTL is forced: without the rewake, the harness can compact an idle session on a compact-handoff card that /before-compact never refreshed.');
    }
  }

  // ── config ──────────────────────────────────────────────────────────────────
  const cfgPath = mergedEnv.IDLE_REWAKE_FILE ? path.resolve(project, String(mergedEnv.IDLE_REWAKE_FILE)) : path.join(project, '.agent', 'idle-rewake.json');
  // The hook's own reading: in a multi-peer repository (no IDLE_REWAKE_FILE) the peer's view, else the file.
  const pv = mergedEnv.IDLE_REWAKE_FILE ? null : peerView(project, 'idle-rewake', mergedEnv, () => caveats.push('peer-scope.cjs could not be loaded but .agent/peers/*/peer.json exists; the hook uses the single-peer config.'));
  const cfgRead = pv ? (pv.error ? { status: 'invalid', data: null, error: pv.error } : { status: pv.value ? 'ok' : 'absent', data: pv.value || null }) : readJsonFile(cfgPath);
  const cfg = cfgRead.data || {};
  if (cfgRead.status === 'invalid' || cfgRead.status === 'unreadable') caveats.push(`idle-rewake config ${cfgPath} is ${cfgRead.status} (${cfgRead.error}); the hook ignores it and uses defaults.`);
  for (const k of ['enabled', 'allowHeadless']) {
    if (has(cfg, k) && typeof cfg[k] !== 'boolean') caveats.push(`idle-rewake config "${k}" is ${JSON.stringify(cfg[k])}, not a boolean; the hook ignores it.`);
  }
  const killSwitch = cfg.enabled === false;
  const allowHeadless = cfg.allowHeadless === true;
  // The hook's own rule (resolveMinutes, the same function as in idle-rewake.cjs): a non-empty
  // IDLE_REWAKE_MIN wins over the config, and a value that is not a positive number means the default,
  // never the other source's minutes.
  const envMinRaw = mergedEnv.IDLE_REWAKE_MIN;
  const resolved = resolveMinutes(envMinRaw, cfg.minutes);
  const cfgOnly = resolveMinutes(undefined, cfg.minutes);
  if (has(cfg, 'minutes') && cfgOnly.invalid) caveats.push(`idle-rewake config "minutes" is ${JSON.stringify(cfg.minutes)}, not a positive number; the hook uses ${DEFAULT_MINUTES}.`);
  if (resolved.invalid && resolved.invalid.from === 'env') caveats.push(`IDLE_REWAKE_MIN is ${JSON.stringify(String(envMinRaw))} (${envOf('IDLE_REWAKE_MIN').src}), not a positive number; the hook then uses ${DEFAULT_MINUTES}${cfgOnly.source === 'config' ? ` and ignores the config "minutes" (${cfgOnly.minutes})` : ''}. Fix or remove it.`);
  const minutes = resolved.minutes;
  const minutesSource = resolved.source === 'env' ? 'env IDLE_REWAKE_MIN' : resolved.source === 'config' ? 'config'
    : resolved.invalid && resolved.invalid.from === 'env' ? 'default (IDLE_REWAKE_MIN invalid)' : 'default';
  const pluginMinutes = Math.min(minutes, PLUGIN_MAX_MINUTES);
  const minTimeout = minutes * 60 + 60;
  const recommendedTimeout = minutes * 60 + 120;

  // ── wired ───────────────────────────────────────────────────────────────────
  // The hook ignores an opt-in that only the committed project settings carry (a Stop registration for
  // the settings route, env IDLE_REWAKE for the plugin route) unless a per-user file — local settings
  // or the user settings — carries the same kind of opt-in. Mirror that here: such an opt-in is
  // reported as ignored, never as wired.
  const scopeData = (scope) => layers.filter((l) => l.scope === scope).map((l) => l.data);
  const hasHook = (data) => stopEntries(data).some(({ entry }) => isRewakeCommand(entry.command));
  const hasEnvOptIn = (data) => !!data && isPlainObject(data.env) && optedIn(data.env.IDLE_REWAKE);
  const perUser = [...scopeData('local'), ...scopeData('user')];
  const perUserHook = perUser.some(hasHook);
  const committedEnv = scopeData('project').some(hasEnvOptIn);
  const perUserEnv = perUser.some(hasEnvOptIn);
  const settingsEntries = [];
  for (const l of layers) {
    for (const { entry: h, bare } of stopEntries(l.data)) {
      if (!isRewakeCommand(h.command)) continue;
      const timeout = typeof h.timeout === 'number' ? h.timeout : null;
      const problems = [];
      if (bare) problems.push('the entry sits bare in the Stop array; wrap it in a group: { "hooks": [ { ... } ] }');
      if (h.asyncRewake !== true) problems.push('asyncRewake is not true: the hook would hold the turn end instead of waking the model later');
      if (timeout == null) problems.push(`no timeout set: the harness default is shorter than the ${minutes}-minute wait (need >= ${minTimeout} s)`);
      else if (timeout < minTimeout) problems.push(`timeout ${timeout} s is shorter than the ${minutes}-minute wait plus margin (need >= ${minTimeout} s)`);
      const ignored = l.scope === 'project' && !perUserHook;
      if (ignored) problems.push('the entry sits only in the committed project settings (.claude/settings.json): the hook ignores a registration that only that file carries, so as placed the wake is off for everyone, you included; move it to .claude/settings.local.json or the user settings (committed, it would also hand every collaborator a machine-local path)');
      else if (l.scope === 'project') problems.push('the entry also sits in the committed project settings (.claude/settings.json): the hook ignores it for anyone whose per-user files do not register it, and it hands every collaborator a machine-local path; remove it from .claude/settings.json and keep the per-user entry');
      const notes = [];
      if (has(h, 'rewakeMessage')) notes.push('the entry sets rewakeMessage, an internal field that only replaces the «Stop hook blocking error from command "Stop":» prefix of the wake (the hook\'s stderr, [idle-rewake] marker included, is still appended; the loop guard does not depend on the wake text); it is not needed — a custom wake text belongs in .agent/idle-rewake.json "message"');
      settingsEntries.push({ scope: l.scope, path: l.path, command: h.command, bare, asyncRewake: h.asyncRewake === true, timeout, minTimeout, timeoutOk: timeout != null && timeout >= minTimeout, ignored, ok: problems.length === 0, problems, notes });
    }
  }
  const optIn = envOf('IDLE_REWAKE');
  const pluginProblems = [];
  const pluginIgnored = committedEnv && !perUserEnv;
  if (pluginIgnored) pluginProblems.push('IDLE_REWAKE comes only from the committed project settings (.claude/settings.json "env"): the hook ignores an opt-in that only that file carries, so as placed the plugin route is off for everyone, you included; move it to .claude/settings.local.json');
  else if (committedEnv) pluginProblems.push('IDLE_REWAKE is also set in the committed project settings (.claude/settings.json "env"), which Claude Code applies to every collaborator (the hook ignores it there for anyone without a per-user opt-in); remove it from .claude/settings.json and keep the one in .claude/settings.local.json');
  const pluginReady = optedIn(optIn.val) && pluginInfo.active && pluginInfo.shipsHook;
  const pluginRoute = {
    optIn: optedIn(optIn.val),
    optInSource: optIn.src,
    installed: pluginInfo.installed,
    enabled: pluginInfo.active,
    shipsHook: pluginInfo.shipsHook,
    ignored: pluginIgnored,
    active: pluginReady && !pluginIgnored,
    minutes: pluginMinutes,
    problems: pluginProblems,
  };
  const liveEntries = settingsEntries.filter((e) => !e.ignored);
  const settingsRoute = { entries: settingsEntries, active: liveEntries.length > 0, ignored: settingsEntries.length > 0 && liveEntries.length === 0, ok: settingsEntries.some((e) => e.ok), mismatch: settingsEntries.some((e) => !e.ok) };
  const bothRoutes = settingsRoute.active && pluginRoute.active;
  const wired = {
    any: settingsRoute.active || pluginRoute.active,
    // Opt-ins that exist but that the hook ignores (committed only): the wake is off despite them.
    ignored: [...(settingsRoute.ignored ? ['settings'] : []), ...(pluginIgnored && pluginReady ? ['plugin'] : [])],
    settings: settingsRoute,
    plugin: pluginRoute,
    bothRoutes,
    needsFix: settingsRoute.mismatch || (pluginReady && pluginProblems.length > 0),
    killSwitch,
    minutes,
    minutesSource,
    lateWake: minutes >= LATE_MINUTES,
  };
  if (optedIn(optIn.val) && !pluginInfo.active) caveats.push(`IDLE_REWAKE is set (${optIn.src}) but the Constellation plugin is ${pluginInfo.installed ? 'disabled in enabledPlugins' : 'not installed'}; the plugin route does nothing.`);
  if (pluginInfo.active && !pluginInfo.shipsHook) {
    const versions = [...new Set(pluginInfo.installs.map((i) => i.version || 'unknown version'))].join(', ');
    caveats.push(`installed Constellation ${versions} predates the idle-rewake hook (no hooks/idle-rewake.cjs with a hooks.json entry in its install folder) — update the plugin; until then the plugin route does nothing${optedIn(optIn.val) ? ', although IDLE_REWAKE is set' : ''}.`);
  }
  for (const e of settingsEntries) for (const n of e.notes) caveats.push(`settings (${e.scope}): ${n}.`);
  if (bothRoutes) caveats.push('Both routes are wired: the plugin instance stands down when the settings instance armed, so it works, but one route is enough — remove one.');
  if (killSwitch && wired.any) caveats.push(`${cfgPath} has "enabled": false (project-wide kill switch), so the hook exits without arming on either route.`);
  if (wired.lateWake) caveats.push(`minutes is ${minutes} (${minutesSource}): idle compaction fires at 90 % of the 1-hour TTL (about 54 minutes after the last cache activity), and the hook counts from the turn's end, which is later — a wake at ${LATE_MINUTES} minutes or later can land at or after idle compaction, or after the cache has cooled. Use 50 or less.${pluginRoute.active ? ` The plugin route clamps it to ${PLUGIN_MAX_MINUTES}.` : ''}`);
  for (const f of fileReport) {
    if (f.status === 'invalid' || f.status === 'unreadable') caveats.push(`${f.scope} settings file ${f.path} is ${f.status} (${f.error}); its keys are not reflected in this advice.`);
  }
  let hookFilePresent = true;
  try { hookFilePresent = fs.statSync(HOOK_FILE).isFile(); } catch { hookFilePresent = false; }
  if (!hookFilePresent) caveats.push(`idle-rewake.cjs was not found beside this tool (${slash(HOOK_FILE)}); the settings-route snippet points at a missing file.`);
  // Run from the plugin cache, the snippet's path is a versioned folder that the next plugin update
  // replaces: the hook would then fail silently (node exits 1, an async hook surfaces nothing).
  const versionedPath = (() => {
    const rel = path.relative(path.join(userDir, 'plugins', 'cache'), HOOK_FILE);
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  })();
  if (versionedPath) caveats.push(`The settings-route snippet points into the plugin cache (${slash(HOOK_FILE)}): ${VERSIONED_NOTE_TEXT}.`);

  const snippet = {
    settingsRoute: {
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node "' + slash(HOOK_FILE) + '"', asyncRewake: true, timeout: recommendedTimeout }] }] },
    },
    settingsRoutePath: '.claude/settings.local.json or the user settings — never the committed .claude/settings.json',
    settingsRouteVersioned: versionedPath,
    pluginRoute: { path: '.claude/settings.local.json', body: { env: { IDLE_REWAKE: '1' } } },
    config: { path: '.agent/idle-rewake.json', body: { minutes: Math.min(minutes, PLUGIN_MAX_MINUTES) } },
  };

  return {
    level,
    reasons,
    caveats,
    hooks: hooksState,
    claudeCode: { version: version ? version.join('.') : null, source: versionSource, minimum: MIN_VERSION.join('.') },
    beforeCompact,
    effective: {
      idleCompaction,
      autoCompact,
      ttlMain,
      sources: {
        idleCompaction: idle.src,
        autoCompactEnabled: autoSrc,
        DISABLE_AUTO_COMPACT: dac.src,
        DISABLE_COMPACT: dc.src,
        CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: minTok.src,
        promptCacheTtl: ttlKey.src,
        CLAUDE_CODE_PROMPT_CACHE_TTL: ttlEnv.src,
        FORCE_PROMPT_CACHING_5M: force5.src,
      },
    },
    files: fileReport,
    plugin: pluginInfo,
    config: { path: cfgPath, status: cfgRead.status, killSwitch, allowHeadless },
    wired,
    snippet,
  };
}

function renderText(r) {
  const L = [];
  L.push(`idle-rewake: ${r.level}`);
  for (const x of r.reasons) L.push('  - ' + x);
  L.push(`hooks: ${r.hooks} · Claude Code: ${r.claudeCode.version || 'unknown'} (needs ${r.claudeCode.minimum}) · /before-compact: ${r.beforeCompact.reachable ? 'reachable via ' + r.beforeCompact.via : 'NOT reachable'}`);
  L.push(`effective: idleCompaction=${r.effective.idleCompaction} autoCompact=${r.effective.autoCompact} ttlMain=${r.effective.ttlMain}`);
  const w = r.wired;
  if (!w.any && !w.ignored.length) L.push('wired: no');
  else {
    if (w.any) L.push('wired: yes' + (w.bothRoutes ? ' — BOTH ROUTES' : '') + (w.killSwitch ? ' — disabled by config' : ''));
    else L.push('wired: no — IGNORED (committed only): the hook ignores an opt-in that only .claude/settings.json carries, so the wake is off for everyone');
    for (const e of w.settings.entries) {
      L.push(`  settings (${e.scope}): asyncRewake=${e.asyncRewake} timeout=${e.timeout == null ? 'unset' : e.timeout + ' s'}${e.ignored ? ' — IGNORED' : e.ok ? '' : ' — MISMATCH'}`);
      for (const p of e.problems) L.push('    ! ' + p);
      for (const n of e.notes) L.push('    note: ' + n);
    }
    if (w.plugin.active || w.ignored.includes('plugin')) {
      L.push(`  plugin route: IDLE_REWAKE (${w.plugin.optInSource}), minutes=${w.plugin.minutes}${w.plugin.ignored ? ' — IGNORED' : w.plugin.problems.length ? ' — MISMATCH' : ''}`);
      for (const p of w.plugin.problems) L.push('    ! ' + p);
    }
  }
  const bad = r.files.filter((f) => f.status === 'invalid' || f.status === 'unreadable');
  for (const f of bad) L.push(`settings file ${f.status}: ${f.path} (${f.error})`);
  L.push('caveats:');
  for (const c of r.caveats) L.push('  - ' + c);
  if (r.level !== 'NOT AVAILABLE' && (!w.any || w.needsFix)) {
    L.push(`snippet (settings route, merge the group into hooks.Stop of ${r.snippet.settingsRoutePath}):`);
    L.push(JSON.stringify(r.snippet.settingsRoute, null, 2));
    if (r.snippet.settingsRouteVersioned) L.push('  note: ' + VERSIONED_NOTE_TEXT);
    L.push(`snippet (plugin route, ${r.snippet.pluginRoute.path}):`);
    L.push(JSON.stringify(r.snippet.pluginRoute.body));
  }
  return L.join('\n') + '\n';
}

// adviseFn is a seam for tests (the UNKNOWN path); callers use the default.
function main(argv, env, write, adviseFn = advise) {
  const json = argv.includes('--json');
  try {
    const o = parseArgs(argv);
    const r = adviseFn({ project: o.project, home: o.home, env, managedDir: o.managedDir, ccVersion: o.ccVersion });
    write(json ? JSON.stringify(r, null, 2) + '\n' : renderText(r));
  } catch (e) {
    // advisory: never fail the caller
    const r = { level: 'UNKNOWN', error: String((e && e.message) || e), caveats: [TTL_CAVEAT] };
    write(json ? JSON.stringify(r, null, 2) + '\n' : `idle-rewake: UNKNOWN (${r.error})\ncaveats:\n  - ${TTL_CAVEAT}\n`);
  }
  return 0;
}

if (require.main === module) {
  process.exitCode = main(process.argv.slice(2), process.env, (s) => process.stdout.write(s));
}

module.exports = { advise, renderText, main, truthy, optedIn, parseVersion };
