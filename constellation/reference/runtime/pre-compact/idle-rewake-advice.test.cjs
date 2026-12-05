#!/usr/bin/env node
// idle-rewake-advice.test.cjs — node:test suite for idle-rewake-advice.cjs.
// Run: node --test idle-rewake-advice.test.cjs   (or: node idle-rewake-advice.test.cjs)
// Each case builds a temp home + project + managed-settings folder and runs the tool as a child process
// with an explicit, minimal environment, so the runner's own env (a real DISABLE_AUTO_COMPACT, a real
// CLAUDE_CONFIG_DIR, say) cannot leak in. The Claude Code version is passed with --cc-version unless a
// case tests the probe itself. IDLE_REWAKE_ADVICE_TOOL overrides the tool path (used to run this suite
// against a mutated copy).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const TOOL = process.env.IDLE_REWAKE_ADVICE_TOOL || path.join(__dirname, 'idle-rewake-advice.cjs');
const BASE_ENV = {};
for (const k of ['SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR']) if (process.env[k]) BASE_ENV[k] = process.env[k];
const OK_VERSION = '2.1.335';

const ROOTS = [];
test.after(() => { for (const r of ROOTS) fs.rmSync(r, { recursive: true, force: true }); });

function setup({ skill = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'irw-advice-'));
  const home = path.join(root, 'home');
  const project = path.join(root, 'proj');
  const managed = path.join(root, 'managed');
  for (const d of [path.join(home, '.claude'), path.join(project, '.claude'), path.join(project, '.agent'), managed]) fs.mkdirSync(d, { recursive: true });
  const fileFor = (scope) => ({
    user: path.join(home, '.claude', 'settings.json'),
    project: path.join(project, '.claude', 'settings.json'),
    local: path.join(project, '.claude', 'settings.local.json'),
    managed: path.join(managed, 'managed-settings.json'),
    config: path.join(project, '.agent', 'idle-rewake.json'),
    global: path.join(home, '.claude.json'),
    registry: path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
  })[scope] || scope;
  const write = (scope, obj) => {
    const f = fileFor(scope);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, typeof obj === 'string' ? obj : JSON.stringify(obj));
  };
  // the user-folder skill makes /before-compact reachable unless a case is about reachability
  if (skill) write(path.join(home, '.claude', 'skills', 'before-compact', 'SKILL.md'), '# before-compact\n');
  write('global', { autoCompactEnabled: true });
  const args = (extra, version) => [TOOL, '--project', project, '--home', home, '--managed-dir', managed,
    ...(version === null ? [] : ['--cc-version', version || OK_VERSION]), ...extra];
  const run = (env = {}, extra = [], version) => {
    const r = spawnSync(process.execPath, [...args(extra, version), '--json'], { env: { ...BASE_ENV, ...env }, encoding: 'utf8' });
    assert.equal(r.status, 0, 'tool must always exit 0; stderr: ' + r.stderr);
    return JSON.parse(r.stdout);
  };
  const runText = (env = {}, extra = [], version) => spawnSync(process.execPath, args(extra, version), { env: { ...BASE_ENV, ...env }, encoding: 'utf8' });
  ROOTS.push(root);
  return { root, home, project, managed, write, run, runText };
}

const hookEntry = (h) => ({ hooks: { Stop: [{ hooks: [h] }] } });
const rewakeHook = (o = {}) => ({ type: 'command', command: 'node "/opt/x/idle-rewake.cjs"', asyncRewake: true, timeout: 3120, ...o });
// An install folder like a real plugin version: with `ships`, hooks/idle-rewake.cjs plus a hooks.json
// Stop entry running it; without, only an older hook (as in Constellation versions before the rewake).
const pluginFolder = (t, dir, ships = true) => {
  const hooks = ships
    ? [{ matcher: '*', hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/pre-send-probe.cjs" --rearm' }] },
      { matcher: '*', hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/idle-rewake.cjs" --plugin --max-min 50', asyncRewake: true, timeout: 3120 }] }]
    : [{ matcher: '*', hooks: [{ type: 'command', command: 'node "${CLAUDE_PLUGIN_ROOT}/hooks/pre-send-probe.cjs" --rearm' }] }];
  t.write(path.join(dir, 'hooks', 'hooks.json'), { hooks: { Stop: hooks } });
  t.write(path.join(dir, 'hooks', 'pre-send-probe.cjs'), '// probe\n');
  if (ships) t.write(path.join(dir, 'hooks', 'idle-rewake.cjs'), '// hook\n');
  return dir;
};
const installPlugin = (t, recs = [{ scope: 'user' }], { ships = true } = {}) => {
  const dir = pluginFolder(t, path.join(t.root, 'plugin-install'), ships);
  t.write('registry', { version: 2, plugins: { 'constellation@estregenesis-plugins': recs.map((r) => ({ installPath: dir, version: '0.4.0', ...r })) } });
};
const TTL_CAVEAT_RE = /depends on the account.*API keys and usage credits get 5 minutes/;
const hasTtl = (r) => r.caveats.some((c) => TTL_CAVEAT_RE.test(c));

test('defaults → RECOMMENDED, not wired, TTL caveat, snippet is the group form pointing beside the tool', () => {
  const t = setup();
  const r = t.run();
  assert.equal(r.level, 'RECOMMENDED');
  assert.equal(r.hooks, 'enabled');
  assert.equal(r.effective.idleCompaction, true);
  assert.equal(r.effective.autoCompact, true);
  assert.equal(r.effective.ttlMain, 'account-default');
  assert.ok(hasTtl(r));
  assert.equal(r.wired.any, false);
  const group = r.snippet.settingsRoute.hooks.Stop[0];
  assert.ok(Array.isArray(group.hooks), 'Stop element is a group { hooks: [...] }');
  assert.equal(group.command, undefined, 'no bare entry');
  const h = group.hooks[0];
  assert.equal(h.type, 'command');
  assert.equal(h.asyncRewake, true);
  assert.equal(h.timeout, 3120);
  const expected = path.join(path.dirname(path.resolve(TOOL)), 'idle-rewake.cjs').split(path.sep).join('/');
  assert.ok(h.command.includes(expected), h.command);
  assert.ok(path.isAbsolute(expected));
  assert.doesNotMatch(JSON.stringify(r.snippet), /https?:/);
  assert.deepEqual(r.snippet.pluginRoute.body, { env: { IDLE_REWAKE: '1' } });
  assert.equal(r.snippet.pluginRoute.path, '.claude/settings.local.json');
});

for (const scope of ['user', 'project', 'local', 'managed']) {
  test(`idleCompaction false at ${scope} level → OPTIONAL`, () => {
    const t = setup();
    t.write(scope, { idleCompaction: false });
    const r = t.run();
    assert.equal(r.level, 'OPTIONAL');
    assert.equal(r.effective.idleCompaction, false);
    assert.equal(r.effective.sources.idleCompaction, scope);
    assert.ok(r.reasons.some((x) => /Nothing compacts on idle/.test(x)));
    assert.ok(hasTtl(r), 'caveat on OPTIONAL too');
  });
}

test('precedence: local over user; managed over local', () => {
  const t = setup();
  t.write('user', { idleCompaction: false });
  t.write('local', { idleCompaction: true });
  let r = t.run();
  assert.equal(r.level, 'RECOMMENDED');
  assert.equal(r.effective.sources.idleCompaction, 'local');
  t.write('managed', { idleCompaction: false });
  r = t.run();
  assert.equal(r.level, 'OPTIONAL');
  assert.equal(r.effective.sources.idleCompaction, 'managed');
});

test('precedence: project true over user false; local false over project true', () => {
  const t = setup();
  t.write('user', { idleCompaction: false });
  t.write('project', { idleCompaction: true });
  assert.equal(t.run().level, 'RECOMMENDED');
  t.write('local', { idleCompaction: false });
  assert.equal(t.run().level, 'OPTIONAL');
});

test('managed-settings.d drop-ins merge after the base file, in name order', () => {
  const t = setup();
  t.write('managed', { idleCompaction: false });
  t.write(path.join(t.managed, 'managed-settings.d', '10-a.json'), { idleCompaction: true });
  assert.equal(t.run().level, 'RECOMMENDED');
  t.write(path.join(t.managed, 'managed-settings.d', '20-b.json'), { idleCompaction: false });
  let r = t.run();
  assert.equal(r.level, 'OPTIONAL', '20-b is read after 10-a');
  assert.equal(r.effective.idleCompaction, false);
  fs.rmSync(path.join(t.managed, 'managed-settings.d', '20-b.json'));
  t.write(path.join(t.managed, 'managed-settings.d', '30-c.json'), { env: { FORCE_PROMPT_CACHING_5M: '1' } });
  r = t.run();
  assert.equal(r.level, 'OPTIONAL');
  assert.equal(r.effective.idleCompaction, true);
  assert.equal(r.effective.sources.FORCE_PROMPT_CACHING_5M, 'settings:managed.env');
});

test('autoCompactEnabled false in settings → OPTIONAL', () => {
  const t = setup();
  t.write('project', { autoCompactEnabled: false });
  const r = t.run();
  assert.equal(r.level, 'OPTIONAL');
  assert.equal(r.effective.autoCompact, false);
  assert.equal(r.effective.idleCompaction, false);
});

test('global ~/.claude.json autoCompactEnabled false → OPTIONAL; a settings value overrides it', () => {
  const t = setup();
  t.write('global', { autoCompactEnabled: false });
  let r = t.run();
  assert.equal(r.level, 'OPTIONAL');
  assert.equal(r.effective.sources.autoCompactEnabled, 'global config');
  t.write('user', { autoCompactEnabled: true });
  r = t.run();
  assert.equal(r.level, 'RECOMMENDED');
  assert.equal(r.effective.sources.autoCompactEnabled, 'user');
});

test('global config missing → caveat that a global autoCompactEnabled is unknown', () => {
  const t = setup();
  fs.rmSync(path.join(t.home, '.claude.json'));
  const r = t.run();
  assert.equal(r.level, 'RECOMMENDED');
  assert.ok(r.caveats.some((c) => /global config .* is absent: a global autoCompactEnabled set there is unknown/.test(c)));
});

test('CLAUDE_CONFIG_DIR moves the user folder and the global config', () => {
  const t = setup();
  const cfgDir = path.join(t.root, 'cfgdir');
  t.write(path.join(cfgDir, 'settings.json'), { idleCompaction: false });
  t.write(path.join(cfgDir, '.claude.json'), {});
  let r = t.run({ CLAUDE_CONFIG_DIR: cfgDir });
  assert.equal(r.effective.idleCompaction, false);
  assert.equal(r.effective.sources.idleCompaction, 'user');
  assert.equal(r.files.find((f) => f.scope === 'user').path, path.join(cfgDir, 'settings.json'));
  assert.ok(!r.caveats.some((c) => /global config/.test(c)), 'global config read from the moved folder');
  // the skill lives under <home>/.claude, which is no longer the user folder
  assert.equal(r.beforeCompact.reachable, false);
  assert.equal(r.level, 'NOT AVAILABLE');
  t.write(path.join(cfgDir, 'skills', 'before-compact', 'SKILL.md'), '#\n');
  r = t.run({ CLAUDE_CONFIG_DIR: cfgDir });
  assert.equal(r.beforeCompact.reachable, true);
  assert.equal(r.level, 'OPTIONAL');
});

test('DISABLE_AUTO_COMPACT via settings env → OPTIONAL', () => {
  const t = setup();
  t.write('user', { env: { DISABLE_AUTO_COMPACT: '1' } });
  const r = t.run();
  assert.equal(r.level, 'OPTIONAL');
  assert.equal(r.effective.sources.DISABLE_AUTO_COMPACT, 'settings:user.env');
});

test('DISABLE_AUTO_COMPACT via process env → OPTIONAL; falsy value → RECOMMENDED', () => {
  const t = setup();
  const r = t.run({ DISABLE_AUTO_COMPACT: 'true' });
  assert.equal(r.level, 'OPTIONAL');
  assert.equal(r.effective.sources.DISABLE_AUTO_COMPACT, 'process');
  assert.equal(t.run({ DISABLE_AUTO_COMPACT: '0' }).level, 'RECOMMENDED');
  assert.equal(t.run({ DISABLE_AUTO_COMPACT: '' }).level, 'RECOMMENDED');
});

test('settings env overrides process env (local env "0" over process "1")', () => {
  const t = setup();
  t.write('local', { env: { DISABLE_AUTO_COMPACT: '0' } });
  assert.equal(t.run({ DISABLE_AUTO_COMPACT: '1' }).level, 'RECOMMENDED');
});

test('5-minute TTL forms → OPTIONAL with ttlMain 5m', () => {
  const cases = [
    [{ FORCE_PROMPT_CACHING_5M: '1' }, null],
    [{ CLAUDE_CODE_PROMPT_CACHE_TTL: '5m' }, null],
    [{}, ['project', { promptCacheTtl: '5m' }]],
    [{}, ['local', { env: { FORCE_PROMPT_CACHING_5M: 'true' } }]],
    [{}, ['user', { env: { CLAUDE_CODE_PROMPT_CACHE_TTL: '5m' } }]],
  ];
  for (const [env, file] of cases) {
    const t = setup();
    if (file) t.write(file[0], file[1]);
    const r = t.run(env);
    assert.equal(r.level, 'OPTIONAL', JSON.stringify([env, file]));
    assert.equal(r.effective.ttlMain, '5m');
    assert.ok(r.reasons.some((x) => /cold long before the wake/.test(x)));
  }
  const t = setup();
  const r = t.run({ CLAUDE_CODE_PROMPT_CACHE_TTL: '1h', FORCE_PROMPT_CACHING_5M: '0' });
  assert.equal(r.level, 'RECOMMENDED');
  assert.equal(r.effective.ttlMain, '1h');
});

test('invalid JSON settings file is reported, not fatal; other files still read; a BOM is tolerated', () => {
  const t = setup();
  t.write('project', '{ "idleCompaction": false, ');
  t.write('user', '\uFEFF' + JSON.stringify({ autoCompactEnabled: false }));
  const r = t.run();
  assert.equal(r.files.find((x) => x.scope === 'project').status, 'invalid');
  assert.equal(r.files.find((x) => x.scope === 'user').status, 'ok');
  assert.ok(r.caveats.some((c) => /project settings file .* is invalid/.test(c)));
  assert.equal(r.level, 'OPTIONAL'); // the BOM-prefixed user file was applied
  const txt = t.runText();
  assert.equal(txt.status, 0);
  assert.match(txt.stdout, /settings file invalid/);
});

test('hooks DISABLED: disableAllHooks in any scope → NOT AVAILABLE, caveat kept', () => {
  for (const scope of ['user', 'project', 'local', 'managed']) {
    const t = setup();
    t.write(scope, { disableAllHooks: true });
    const r = t.run();
    assert.equal(r.level, 'NOT AVAILABLE', scope);
    assert.equal(r.hooks, 'DISABLED');
    assert.ok(r.reasons.some((x) => /Hooks are DISABLED: disableAllHooks is true/.test(x)));
    assert.ok(hasTtl(r));
  }
});

test('hooks DISABLED: allowManagedHooksOnly counts only in managed settings', () => {
  const t = setup();
  t.write('user', { allowManagedHooksOnly: true });
  assert.equal(t.run().hooks, 'enabled');
  t.write(path.join(t.managed, 'managed-settings.d', 'a.json'), { allowManagedHooksOnly: true });
  const r = t.run();
  assert.equal(r.hooks, 'DISABLED');
  assert.equal(r.level, 'NOT AVAILABLE');
  assert.ok(r.reasons.some((x) => /allowManagedHooksOnly/.test(x)));
});

test('version gate: below 2.1.322 → NOT AVAILABLE; 2.1.322 and later pass', () => {
  const t = setup();
  let r = t.run({}, [], '2.1.321');
  assert.equal(r.level, 'NOT AVAILABLE');
  assert.ok(r.reasons.some((x) => /2\.1\.321 is older than 2\.1\.322/.test(x)));
  assert.ok(hasTtl(r));
  assert.equal(t.run({}, [], '1.9.999').level, 'NOT AVAILABLE');
  r = t.run({}, [], '2.1.322 (Claude Code)');
  assert.equal(r.level, 'RECOMMENDED');
  assert.equal(r.claudeCode.version, '2.1.322');
  assert.equal(t.run({}, [], '2.2.0').level, 'RECOMMENDED');
  assert.equal(t.run({}, [], '3.0.1').level, 'RECOMMENDED');
});

test('version unknown: unparseable --cc-version, or claude --version failing → caveat, level not gated', () => {
  const t = setup();
  let r = t.run({}, [], 'garbage');
  assert.equal(r.level, 'RECOMMENDED');
  assert.equal(r.claudeCode.version, null);
  assert.ok(r.caveats.some((c) => /version unknown/.test(c)));
  const emptyBin = path.join(t.root, 'empty-bin');
  fs.mkdirSync(emptyBin);
  r = t.run({ PATH: emptyBin, Path: emptyBin }, [], null);
  assert.equal(r.claudeCode.source, 'claude --version');
  assert.equal(r.claudeCode.version, null);
  assert.ok(r.caveats.some((c) => /version unknown \(claude --version failed/.test(c)), JSON.stringify(r.caveats));
});

test('/before-compact reachability: none → NOT AVAILABLE; project skill, or active plugin → available', () => {
  const t = setup({ skill: false });
  let r = t.run();
  assert.equal(r.level, 'NOT AVAILABLE');
  assert.equal(r.beforeCompact.reachable, false);
  assert.ok(r.reasons.some((x) => /before-compact skill is not reachable/.test(x)));
  assert.ok(hasTtl(r));
  const txt = t.runText();
  assert.match(txt.stdout, /NOT AVAILABLE/);
  assert.doesNotMatch(txt.stdout, /snippet/, 'no wiring snippet when it cannot work');
  t.write(path.join(t.project, '.claude', 'skills', 'before-compact', 'SKILL.md'), '#\n');
  assert.equal(t.run().level, 'RECOMMENDED');
  const u = setup({ skill: false });
  installPlugin(u);
  r = u.run();
  assert.equal(r.level, 'RECOMMENDED');
  assert.equal(r.beforeCompact.via, 'constellation plugin');
});

test('plugin installed but disabled in enabledPlugins, or installed for another project → not active', () => {
  const t = setup({ skill: false });
  installPlugin(t);
  t.write('local', { enabledPlugins: { 'constellation@estregenesis-plugins': false } });
  let r = t.run();
  assert.equal(r.plugin.installed, true);
  assert.equal(r.plugin.active, false);
  assert.equal(r.level, 'NOT AVAILABLE');
  t.write('managed', { enabledPlugins: { 'constellation@estregenesis-plugins': true } });
  assert.equal(t.run().plugin.active, true, 'managed enabledPlugins wins over local');
  const u = setup({ skill: false });
  installPlugin(u, [{ scope: 'local', projectPath: path.join(u.root, 'elsewhere') }]);
  assert.equal(u.run().plugin.installed, false);
  installPlugin(u, [{ scope: 'local', projectPath: u.project }]);
  assert.equal(u.run().plugin.installed, true);
});

test('plugin route: IDLE_REWAKE "1"/"true" + active plugin; minutes clamped to 50', () => {
  const t = setup();
  installPlugin(t);
  assert.equal(t.run().wired.plugin.active, false, 'installed alone is not opted in');
  let r = t.run({ IDLE_REWAKE: '1' });
  assert.equal(r.wired.any, true);
  assert.equal(r.wired.plugin.active, true);
  assert.equal(r.wired.plugin.optInSource, 'process');
  assert.equal(r.wired.plugin.minutes, 50);
  t.write('local', { env: { IDLE_REWAKE: 'true' } });
  r = t.run();
  assert.equal(r.wired.plugin.active, true);
  assert.equal(r.wired.plugin.optInSource, 'settings:local.env');
  t.write('config', { minutes: 40 });
  assert.equal(t.run().wired.plugin.minutes, 40);
  t.write('config', { minutes: 70 });
  r = t.run();
  assert.equal(r.wired.plugin.minutes, 50);
  assert.equal(r.wired.minutes, 70);
  t.write('local', { env: { IDLE_REWAKE: 'yes' } });
  assert.equal(t.run().wired.plugin.active, false, 'only "1" or "true" opt in');
});

test('plugin route: IDLE_REWAKE without the plugin → not wired, caveat', () => {
  const t = setup();
  const r = t.run({ IDLE_REWAKE: '1' });
  assert.equal(r.wired.plugin.active, false);
  assert.equal(r.wired.any, false);
  assert.ok(r.caveats.some((c) => /IDLE_REWAKE is set .* not installed/.test(c)));
});

test('both routes wired → bothRoutes flagged', () => {
  const t = setup();
  installPlugin(t);
  t.write('local', { env: { IDLE_REWAKE: '1' }, ...hookEntry(rewakeHook()) });
  const r = t.run();
  assert.equal(r.wired.bothRoutes, true);
  assert.ok(r.caveats.some((c) => /Both routes are wired/.test(c)));
  assert.match(t.runText().stdout, /BOTH ROUTES/);
  t.write('local', hookEntry(rewakeHook()));
  assert.equal(t.run().wired.bothRoutes, false);
});

test('wired: settings route, correct entry', () => {
  const t = setup();
  t.write('local', hookEntry(rewakeHook()));
  const r = t.run();
  assert.equal(r.wired.any, true);
  assert.equal(r.wired.settings.entries.length, 1);
  const e = r.wired.settings.entries[0];
  assert.equal(e.scope, 'local');
  assert.equal(e.bare, false);
  assert.equal(e.ok, true);
  assert.equal(r.wired.settings.mismatch, false);
});

test('wired: a bare Stop entry (not wrapped in { hooks: [...] }) is flagged', () => {
  const t = setup();
  t.write('project', { hooks: { Stop: [rewakeHook()] } });
  const r = t.run();
  const e = r.wired.settings.entries[0];
  assert.equal(e.bare, true);
  assert.equal(e.ok, false);
  assert.ok(e.problems.some((p) => /bare in the Stop array/.test(p)));
  assert.equal(r.wired.settings.mismatch, true);
});

test('wired: settings route mismatch flags (short timeout, missing asyncRewake, no timeout)', () => {
  const t = setup();
  t.write('local', hookEntry(rewakeHook({ timeout: 3000 })));
  let r = t.run();
  assert.equal(r.wired.settings.entries[0].timeoutOk, false);
  assert.equal(r.wired.settings.mismatch, true);
  assert.ok(r.wired.settings.entries[0].problems.some((p) => /need >= 3060 s/.test(p)));
  t.write('local', hookEntry(rewakeHook({ asyncRewake: undefined })));
  r = t.run();
  assert.equal(r.wired.settings.entries[0].asyncRewake, false);
  assert.equal(r.wired.settings.mismatch, true);
  t.write('local', hookEntry(rewakeHook({ timeout: undefined })));
  r = t.run();
  assert.equal(r.wired.settings.entries[0].timeout, null);
  assert.equal(r.wired.settings.mismatch, true);
  assert.match(t.runText().stdout, /MISMATCH/);
});

test('wired: timeout threshold follows configured minutes (10 min → 660 s ok, 659 s not)', () => {
  const t = setup();
  t.write('config', { minutes: 10 });
  t.write('user', hookEntry(rewakeHook({ timeout: 660 })));
  assert.equal(t.run().wired.settings.entries[0].ok, true);
  t.write('user', hookEntry(rewakeHook({ timeout: 659 })));
  assert.equal(t.run().wired.settings.entries[0].ok, false);
});

test('wired: other Stop hooks and the advice tool itself are not counted', () => {
  const t = setup();
  t.write('local', { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node pre-send-probe.cjs' }, { type: 'command', command: 'node idle-rewake-advice.cjs' }] }] } });
  assert.equal(t.run().wired.any, false);
});

test('minutes >= 52 are flagged as a late wake (idle compaction fires at 90 % of the TTL, ~54 min); 51 is not', () => {
  const t = setup();
  t.write('config', { minutes: 52 });
  let r = t.run();
  assert.equal(r.wired.lateWake, true);
  assert.ok(r.caveats.some((c) => /90 % of the 1-hour TTL .* can land at or after idle compaction/.test(c)), JSON.stringify(r.caveats));
  assert.equal(r.snippet.settingsRoute.hooks.Stop[0].hooks[0].timeout, 52 * 60 + 120);
  t.write('config', { minutes: 51 });
  r = t.run();
  assert.equal(r.wired.lateWake, false);
  assert.ok(!r.caveats.some((c) => /can land at or after/.test(c)));
  r = t.run({ IDLE_REWAKE_MIN: '60' });
  assert.equal(r.wired.lateWake, true);
  assert.equal(r.wired.minutesSource, 'env IDLE_REWAKE_MIN');
});

test('minutes: an invalid non-empty IDLE_REWAKE_MIN means 50 (as in the hook), not the config minutes; an empty one is unset', () => {
  const t = setup();
  t.write('config', { minutes: 30 });
  // A timeout sized for the config's 30 minutes is too short for the 50 the hook then waits.
  t.write('local', { env: { IDLE_REWAKE_MIN: '30m' }, ...hookEntry(rewakeHook({ timeout: 1920 })) });
  let r = t.run();
  assert.equal(r.wired.minutes, 50);
  assert.equal(r.wired.minutesSource, 'default (IDLE_REWAKE_MIN invalid)');
  assert.equal(r.wired.settings.entries[0].ok, false);
  assert.ok(r.caveats.some((c) => /IDLE_REWAKE_MIN is "30m" \(settings:local\.env\), not a positive number; the hook then uses 50 and ignores the config "minutes" \(30\)/.test(c)), JSON.stringify(r.caveats));
  // The same from the process environment.
  t.write('local', hookEntry(rewakeHook({ timeout: 1920 })));
  r = t.run({ IDLE_REWAKE_MIN: 'abc' });
  assert.equal(r.wired.minutes, 50);
  assert.equal(r.wired.settings.entries[0].ok, false);
  // Empty: unset, the config applies.
  r = t.run({ IDLE_REWAKE_MIN: '' });
  assert.equal(r.wired.minutes, 30);
  assert.equal(r.wired.minutesSource, 'config');
  assert.equal(r.wired.settings.entries[0].ok, true);
});

// The hook beside the tool (so a run against another copy of the tool takes that copy's hook).
const HOOK = path.join(path.dirname(TOOL), 'idle-rewake.cjs');
// Minutes the hook arms with for this env value and config: read from its log, then the sleeper is
// superseded so it exits at once.
function hookMinutes(t, envMin) {
  const transcript = path.join(t.root, 'transcript.jsonl');
  fs.writeFileSync(transcript, '');
  const stateDir = path.join(t.project, '.agent', '.idle-rewake-state');
  fs.rmSync(stateDir, { recursive: true, force: true });
  const env = { ...BASE_ENV, CLAUDE_PROJECT_DIR: t.project, CLAUDE_CONFIG_DIR: path.join(t.root, 'user-config'), CLAUDE_CODE_ENTRYPOINT: 'cli', IDLE_REWAKE_POLL_MS: '20' };
  if (envMin !== undefined) env.IDLE_REWAKE_MIN = envMin;
  const child = require('child_process').spawn(process.execPath, [HOOK], { env, stdio: ['pipe', 'ignore', 'ignore'] });
  child.stdin.end(JSON.stringify({ session_id: 'm', transcript_path: transcript, cwd: t.project }));
  const exited = new Promise((r) => child.on('exit', r));
  return new Promise((resolve, reject) => {
    const until = Date.now() + 10000;
    const tick = setInterval(() => {
      let log = ''; try { log = fs.readFileSync(path.join(stateDir, 'm.log'), 'utf8'); } catch {}
      const m = /armed \S+ for (\S+) min/.exec(log);
      if (m || Date.now() > until) {
        clearInterval(tick);
        try { const f = path.join(stateDir, 'm.json'); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), token: 'newer' })); } catch {}
        exited.then(() => (m ? resolve(Number(m[1])) : reject(new Error('the hook never armed; log:\n' + log))));
        setTimeout(() => child.kill(), 2000);
      }
    }, 20);
  });
}

test('minutes: the tool and the hook resolve them with one function (identical source, same result on the same inputs)', async () => {
  const fnOf = (file) => { const m = /\nfunction resolveMinutes\([\s\S]*?\n\}\n/.exec(fs.readFileSync(file, 'utf8')); return m ? m[0] : null; };
  const inTool = fnOf(TOOL);
  assert.ok(inTool, 'resolveMinutes in the advice tool');
  assert.equal(fnOf(HOOK), inTool, 'resolveMinutes in the hook, character for character');
  // An invalid non-empty env value (e.g. "30m") means 50 in both, never the config's minutes; a boolean or
  // an array is not a number of minutes (Number(true) would be 1).
  const t = setup();
  for (const cfg of [undefined, 30, '20', true, [5], null]) {
    if (cfg === undefined) fs.rmSync(path.join(t.project, '.agent', 'idle-rewake.json'), { force: true });
    else t.write('config', { minutes: cfg });
    for (const envMin of [undefined, '30m', ' 30 ', '0x1E', '-5']) {
      const tool = t.run(envMin === undefined ? {} : { IDLE_REWAKE_MIN: envMin }).wired.minutes;
      const hook = await hookMinutes(t, envMin);
      assert.equal(hook, tool, `env ${JSON.stringify(envMin)}, config minutes ${JSON.stringify(cfg)}: hook ${hook}, tool ${tool}`);
      if (envMin === '30m' || envMin === '-5') assert.equal(tool, 50);
      if (envMin === undefined && (cfg === true || Array.isArray(cfg) || cfg === null)) assert.equal(tool, 50);
    }
  }
});

test('config: parameters only — BOM tolerated, non-boolean enabled/allowHeadless ignored, non-object ignored', () => {
  const t = setup();
  t.write('config', '\uFEFF' + JSON.stringify({ minutes: 30, allowHeadless: true }));
  let r = t.run();
  assert.equal(r.config.status, 'ok');
  assert.equal(r.config.allowHeadless, true);
  assert.equal(r.wired.minutes, 30);
  t.write('config', { enabled: 'false', allowHeadless: 'yes' });
  r = t.run();
  assert.equal(r.config.killSwitch, false);
  assert.equal(r.config.allowHeadless, false);
  assert.ok(r.caveats.some((c) => /"enabled" is "false", not a boolean/.test(c)));
  assert.ok(r.caveats.some((c) => /"allowHeadless" is "yes", not a boolean/.test(c)));
  t.write('config', '[1, 2]');
  r = t.run();
  assert.equal(r.config.status, 'invalid');
  assert.equal(r.wired.minutes, 50);
  assert.equal(r.wired.any, false, 'a config file alone wires nothing');
});

test('config enabled:false with a wired route is flagged as the kill switch', () => {
  const t = setup();
  t.write('config', { enabled: false });
  t.write('local', hookEntry(rewakeHook()));
  const r = t.run();
  assert.equal(r.wired.killSwitch, true);
  assert.ok(r.caveats.some((c) => /"enabled": false \(project-wide kill switch\)/.test(c)));
});

test('plugin route: an installed version without the hook is not active and asks for an update', () => {
  const t = setup({ skill: false });
  installPlugin(t, [{ scope: 'user', version: '0.3.46' }], { ships: false });
  const r = t.run({ IDLE_REWAKE: '1' });
  assert.equal(r.plugin.active, true, 'the plugin itself is active (its /before-compact is reachable)');
  assert.equal(r.beforeCompact.reachable, true);
  assert.equal(r.plugin.shipsHook, false);
  assert.equal(r.wired.plugin.active, false);
  assert.equal(r.wired.any, false);
  assert.ok(r.caveats.some((c) => /installed Constellation 0\.3\.46 predates the idle-rewake hook .* update the plugin/.test(c)), JSON.stringify(r.caveats));
  assert.doesNotMatch(t.runText({ IDLE_REWAKE: '1' }).stdout, /wired: yes/);
  // A hooks.json without the entry is not enough either, even if the file is there.
  const u = setup();
  installPlugin(u, [{ scope: 'user' }], { ships: false });
  u.write(path.join(u.root, 'plugin-install', 'hooks', 'idle-rewake.cjs'), '// hook\n');
  assert.equal(u.run({ IDLE_REWAKE: '1' }).wired.plugin.active, false);
});

test('plugin route: a record without installPath is looked up in the cache layout by version', () => {
  const t = setup();
  pluginFolder(t, path.join(t.home, '.claude', 'plugins', 'cache', 'estregenesis-plugins', 'constellation', '0.4.0'));
  t.write('registry', { version: 2, plugins: { 'constellation@estregenesis-plugins': [{ scope: 'user', version: '0.4.0' }] } });
  assert.equal(t.run({ IDLE_REWAKE: '1' }).wired.plugin.active, true);
  t.write('registry', { version: 2, plugins: { 'constellation@estregenesis-plugins': [{ scope: 'user', version: '0.3.0' }] } });
  assert.equal(t.run({ IDLE_REWAKE: '1' }).wired.plugin.active, false);
});

test('plugin route: IDLE_REWAKE only in the committed project settings is ignored (as the hook ignores it) — not wired, needs a move', () => {
  const t = setup();
  installPlugin(t);
  t.write('project', { env: { IDLE_REWAKE: '1' } });
  let r = t.run();
  assert.equal(r.wired.plugin.active, false, 'the hook stands down for this opt-in, so the route is not active');
  assert.equal(r.wired.plugin.ignored, true);
  assert.equal(r.wired.any, false);
  assert.deepEqual(r.wired.ignored, ['plugin']);
  assert.equal(r.wired.plugin.optInSource, 'settings:project.env');
  assert.ok(r.wired.plugin.problems.some((p) => /only from the committed project settings .* hook ignores .* off for everyone.*settings\.local\.json/.test(p)), JSON.stringify(r.wired.plugin.problems));
  assert.ok(!r.wired.plugin.problems.some((p) => /turns the wake on for every collaborator/.test(p)));
  assert.equal(r.wired.needsFix, true);
  let txt = t.runText().stdout;
  assert.doesNotMatch(txt, /wired: yes/);
  assert.match(txt, /wired: no — IGNORED \(committed only\)/);
  assert.match(txt, /plugin route: .*IGNORED/);
  assert.match(txt, /snippet \(plugin route/);
  // Repeated in the per-user local env: active, and the committed copy is flagged for removal.
  t.write('local', { env: { IDLE_REWAKE: '1' } });
  r = t.run();
  assert.equal(r.wired.plugin.active, true);
  assert.equal(r.wired.plugin.ignored, false);
  assert.ok(r.wired.plugin.problems.some((p) => /also set in the committed project settings/.test(p)));
  assert.equal(r.wired.needsFix, true);
  txt = t.runText().stdout;
  assert.match(txt, /wired: yes/);
  assert.match(txt, /plugin route: .*MISMATCH/);
  // Only local: no problem.
  fs.rmSync(path.join(t.project, '.claude', 'settings.json'));
  r = t.run();
  assert.deepEqual(r.wired.plugin.problems, []);
  assert.equal(r.wired.needsFix, false);
});

test('settings route: an entry only in the committed project settings is ignored — not wired, needs a move; local and user are fine', () => {
  const t = setup();
  t.write('project', hookEntry(rewakeHook()));
  let r = t.run();
  let e = r.wired.settings.entries[0];
  assert.equal(e.ok, false);
  assert.equal(e.ignored, true);
  assert.equal(r.wired.any, false, 'the hook stands down for a committed-only registration');
  assert.deepEqual(r.wired.ignored, ['settings']);
  assert.equal(r.wired.needsFix, true);
  assert.ok(e.problems.some((p) => /only in the committed project settings .* hook ignores .* off for everyone/.test(p)), JSON.stringify(e.problems));
  assert.ok(!e.problems.some((p) => /turns the wake on for every collaborator/.test(p)));
  const txt = t.runText().stdout;
  assert.doesNotMatch(txt, /wired: yes/);
  assert.match(txt, /wired: no — IGNORED \(committed only\)/);
  assert.match(txt, /settings \(project\): .* — IGNORED/);
  assert.match(txt, /snippet \(settings route/);
  // Repeated in a per-user file: wired through that entry; the committed one is flagged for removal.
  t.write('local', hookEntry(rewakeHook()));
  r = t.run();
  assert.equal(r.wired.any, true);
  assert.deepEqual(r.wired.ignored, []);
  e = r.wired.settings.entries.find((x) => x.scope === 'project');
  assert.equal(e.ignored, false);
  assert.ok(e.problems.some((p) => /also sits in the committed project settings .* machine-local path/.test(p)));
  assert.equal(r.wired.needsFix, true);
  for (const scope of ['local', 'user']) {
    const u = setup();
    u.write(scope, hookEntry(rewakeHook()));
    e = u.run().wired.settings.entries[0];
    assert.equal(e.ok, true, scope + ': ' + JSON.stringify(e.problems));
  }
});

test('settings route: rewakeMessage on the entry is a note, not a problem (it only replaces the prefix; the marker stays in stderr)', () => {
  for (const msg of ['custom wake text', '[idle-rewake] with marker']) {
    const t = setup();
    t.write('local', hookEntry(rewakeHook({ rewakeMessage: msg })));
    const r = t.run();
    const e = r.wired.settings.entries[0];
    assert.equal(e.ok, true, msg + ': ' + JSON.stringify(e.problems));
    assert.deepEqual(e.problems, []);
    assert.ok(e.notes.some((n) => /rewakeMessage/.test(n) && /only replaces/.test(n) && /idle-rewake\.json/.test(n)));
    assert.equal(r.wired.needsFix, false);
    assert.ok(r.caveats.some((c) => /settings \(local\): the entry sets rewakeMessage/.test(c)));
    assert.match(t.runText().stdout, /note: the entry sets rewakeMessage/);
  }
});

test('the project is the home folder: its .claude/settings.json is the user file, read once, never as committed settings', () => {
  const t = setup();
  const userFile = path.join(t.home, '.claude', 'settings.json');
  t.write(userFile, { env: { IDLE_REWAKE: '1' }, ...hookEntry(rewakeHook()) });
  const args = [TOOL, '--project', t.home, '--home', t.home, '--managed-dir', t.managed, '--cc-version', OK_VERSION];
  const r = JSON.parse(spawnSync(process.execPath, [...args, '--json'], { env: { ...BASE_ENV }, encoding: 'utf8' }).stdout);
  assert.equal(r.wired.settings.entries.length, 1, JSON.stringify(r.wired.settings.entries.map((e) => e.scope)));
  assert.equal(r.wired.settings.entries[0].scope, 'user');
  assert.equal(r.wired.settings.entries[0].ok, true, JSON.stringify(r.wired.settings.entries[0].problems));
  assert.equal(r.wired.needsFix, false);
  assert.equal(r.wired.plugin.optInSource, 'settings:user.env');
  assert.ok(!r.files.some((f) => f.scope === 'project'), 'no project layer');
  const txt = spawnSync(process.execPath, args, { env: { ...BASE_ENV }, encoding: 'utf8' }).stdout;
  assert.doesNotMatch(txt, /MISMATCH/);
});

test('DISABLE_COMPACT (all compaction off) → OPTIONAL; CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS is a caveat', () => {
  const t = setup();
  let r = t.run({ DISABLE_COMPACT: '1' });
  assert.equal(r.level, 'OPTIONAL');
  assert.equal(r.effective.idleCompaction, false);
  assert.equal(r.effective.autoCompact, false);
  assert.equal(r.effective.sources.DISABLE_COMPACT, 'process');
  assert.ok(r.reasons.some((x) => /DISABLE_COMPACT=1 \(process\) turns off all compaction/.test(x)));
  t.write('user', { env: { DISABLE_COMPACT: 'true' } });
  assert.equal(t.run().level, 'OPTIONAL');
  t.write('user', { env: { DISABLE_COMPACT: '0', CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: '5000000' } });
  r = t.run();
  assert.equal(r.level, 'RECOMMENDED');
  assert.ok(r.caveats.some((c) => /CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS=5000000 \(settings:user\.env\): idle compaction runs only when the context holds at least 5000000 tokens/.test(c)), JSON.stringify(r.caveats));
  t.write('user', { env: { CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS: '50000' } });
  assert.ok(t.run().caveats.some((c) => /at least 100000 tokens/.test(c)), 'floor 100K');
});

test('version: the newest session transcript of the project wins over claude on PATH; a disagreement is reported', () => {
  const t = setup();
  const projDir = path.join(t.home, '.claude', 'projects', t.project.replace(/[^A-Za-z0-9]/g, '-'));
  const line = (v) => JSON.stringify({ type: 'user', version: v, message: { role: 'user', content: 'x' } }) + '\n';
  t.write(path.join(projDir, 'old.jsonl'), line('2.1.400'));
  fs.utimesSync(path.join(projDir, 'old.jsonl'), 1, 1);
  t.write(path.join(projDir, 'new.jsonl'), line('2.1.320') + JSON.stringify({ type: 'cost-state' }) + '\n');
  const emptyBin = path.join(t.root, 'empty-bin');
  fs.mkdirSync(emptyBin);
  let r = t.run({ PATH: emptyBin, Path: emptyBin }, [], null);
  assert.equal(r.claudeCode.source, 'session transcript');
  assert.equal(r.claudeCode.version, '2.1.320');
  assert.equal(r.level, 'NOT AVAILABLE');
  assert.ok(!r.caveats.some((c) => /version unknown/.test(c)), 'no unknown-version caveat when the session version is known');
  t.write(path.join(projDir, 'new.jsonl'), line('2.1.335'));
  // A fake `claude` on PATH that reports an older version.
  const fakeBin = path.join(t.root, 'fake-bin');
  fs.mkdirSync(fakeBin);
  if (process.platform === 'win32') fs.writeFileSync(path.join(fakeBin, 'claude.cmd'), '@echo 2.1.322 (Claude Code)\r\n');
  else { fs.writeFileSync(path.join(fakeBin, 'claude'), '#!/bin/sh\necho "2.1.322 (Claude Code)"\n'); fs.chmodSync(path.join(fakeBin, 'claude'), 0o755); }
  const shellEnv = { PATH: fakeBin, Path: fakeBin, PATHEXT: '.COM;.EXE;.BAT;.CMD' };
  if (process.env.ComSpec) shellEnv.ComSpec = process.env.ComSpec;
  r = t.run(shellEnv, [], null);
  assert.equal(r.claudeCode.version, '2.1.335');
  assert.equal(r.level, 'RECOMMENDED');
  assert.ok(r.caveats.some((c) => /claude --version on PATH reports 2\.1\.322, but the newest session transcript .* 2\.1\.335/.test(c)), JSON.stringify(r.caveats));
  // No transcript for this project: claude on PATH decides.
  fs.rmSync(projDir, { recursive: true });
  r = t.run(shellEnv, [], null);
  assert.equal(r.claudeCode.source, 'claude --version');
  assert.equal(r.claudeCode.version, '2.1.322');
});

test('run from the plugin cache: the snippet path is versioned, with a caveat and a note to copy the file', () => {
  const t = setup();
  const cacheHooks = path.join(t.home, '.claude', 'plugins', 'cache', 'estregenesis-plugins', 'constellation', '9.9.9', 'hooks');
  fs.mkdirSync(cacheHooks, { recursive: true });
  const tool = path.join(cacheHooks, 'idle-rewake-advice.cjs');
  fs.copyFileSync(path.resolve(TOOL), tool);
  fs.writeFileSync(path.join(cacheHooks, 'idle-rewake.cjs'), '// hook\n');
  const args = [tool, '--project', t.project, '--home', t.home, '--managed-dir', t.managed, '--cc-version', OK_VERSION];
  const j = JSON.parse(spawnSync(process.execPath, [...args, '--json'], { env: { ...BASE_ENV }, encoding: 'utf8' }).stdout);
  assert.equal(j.snippet.settingsRouteVersioned, true);
  assert.ok(j.caveats.some((c) => /points into the plugin cache .* this path is versioned; copy idle-rewake\.cjs to a stable folder/.test(c)));
  const txt = spawnSync(process.execPath, args, { env: { ...BASE_ENV }, encoding: 'utf8' }).stdout;
  assert.match(txt, /note: this path is versioned/);
  // Beside the tool in a normal folder: no such caveat.
  const r = t.run();
  assert.equal(r.snippet.settingsRouteVersioned, false);
  assert.ok(!r.caveats.some((c) => /plugin cache/.test(c)));
});

test('UNKNOWN on an internal error still carries the account-TTL caveat (json and text), exit code 0', () => {
  const { main } = require(path.resolve(TOOL));
  const boom = () => { throw new Error('boom'); };
  let out = '';
  assert.equal(main(['--json'], {}, (s) => { out += s; }, boom), 0);
  const r = JSON.parse(out);
  assert.equal(r.level, 'UNKNOWN');
  assert.ok(hasTtl(r));
  out = '';
  assert.equal(main([], {}, (s) => { out += s; }, boom), 0);
  assert.match(out, /UNKNOWN \(boom\)/);
  assert.match(out, TTL_CAVEAT_RE);
});
