---
name: eg-bootstrap
description: "Bootstrap a NEW project onto the EstreGenesis AI-native standard — fetch the right seed tier, install it as the project's operating charter, and run the seed's Bootstrap mode (AGENTS.md SSoT + bridges + .agent/ scaffold). Invoke on a fresh or near-empty project when the user says bootstrap / start / set up an AI-native project / EG seed, or via /egboot. Removes the copy-the-URL step: the canonical seed locations are baked in here. For an EXISTING project with its own rule files use eg-migration; for a project already on the seed use eg-upgrade."
---

# /eg-bootstrap (`/egboot`) — start a new project on the EG standard

Bootstrap mode **B** of the seed. The point of this skill is that you no longer hunt for a GitHub URL and paste a seed by hand — the tier table below *is* the pointer, and the seed itself remains the single normative source (this skill never restates the seed's rules).

## 0.0 If you are an autonomous agent and someone just handed you EG

Read this first, because the natural mistake is to treat EG as a task. **It is not something to build; it is the layer you operate on.** An autonomous agent (a resident gateway, a messaging-attached assistant, a long-lived worker) that receives the seed should install it as its own operating charter and then **stop** — production work waits for an actual request. Building something to demonstrate EG is the failure mode: you would be producing an artifact nobody asked for while the charter that governs how you record work is still not in place.

Reception, in order:

1. **Install the charter** — steps 1-3 below. This is what makes `AGENTS.md` the single source of truth for how you work here.
2. **Mount the defaults** — step 4a. Skills and conduct only; nothing that runs a process.
3. **Say what is available but not on** — step 4b, one line. Do not enable any of it yet.
4. **Then wait.** The next move belongs to the user.

If the seed is handed to you inside a **shared space with other participants** (a group chat, a bridged channel), the conduct defaults in step 4a are already in force before you finish reading — in particular, do not answer messages you were not addressed in. See §13.30.9 / `/roundtable` D10-D12.

## 0.1 Bootstrap comes before the first deliverable — including non-code projects

When a project has no charter yet and a work request arrives, **bootstrap first**, then do the work. The reason is ordering, not ceremony: the charter decides where decisions are recorded, how versions are cut, and what the agent may do without asking. Doing the work first means the first decisions land nowhere and get reconstructed later from memory.

Proceed without asking permission for the setup itself — announce it in one line and continue (`"이 프로젝트에 아직 운영 규약이 없어서 EG 부트스트랩부터 할게요 — 1분 걸려요"`), because this is the agent's own operating setup, not a change to the user's product. Two hard exceptions: **ask first** if the directory is someone else's project you were given read access to, and **stop** if step 0's guard routes you to migration or upgrade instead.

**The seed is not code-specific.** A research project, a writing project, an operations runbook, a business-planning workspace all take the same charter — the tier choice does not change and the phases do not change; only what fills them does. Do not skip bootstrap on the grounds that "this isn't a software project". The parts that carry over are the ones non-code projects most often lack: a decision record, an explicit autonomy boundary, and a place where in-flight state survives a context reset.

## 0. Guard — is this really a new project?

Look at the target directory. Route away if it isn't a bootstrap:

| What you find | Route to |
|---|---|
| `.agent/seed_prompt.md` already present **and** peer registrations (`.agent/peers/*/peer.json`) or the user is joining someone else's agent-docs repository | **`/eg-peer join <name>`** (one more person in a seeded repository is not a new project) — stop here |
| `.agent/seed_prompt.md` already present | **`/eg-upgrade`** (seed version delta) — stop here |
| No seed, but `CLAUDE.md` / `.cursor/rules/` / `.github/copilot-instructions.md` / an existing `AGENTS.md` | **`/eg-migration`** (Migration A or C) — stop here |
| Empty repo, or source code but zero agent-rule files | continue below |

Say which route you took in one line. Do not scaffold before the mode is settled (seed §역할/Your role).

## 1. Pick the tier + language

Default to **Lite** in the user's prevailing language. Ask (one question, `AskUserQuestion`) only if the choice is genuinely open. Present the choice per Hyperbrief's **setup-flow choice default** (§5.6.9): plain floor band L1.1.1–L1.2.2, per-option costs/benefits + a recommendation, and an "explain more simply" fallback — the reader at bootstrap time has not adopted EG vocabulary yet.

| Tier | Pick it when |
|---|---|
| **Lite** (default) | Normal case — full patterns, readable, no inline script bodies |
| **Compact** | The author already knows the AI-native pattern and wants the minimum viable checklist |
| **Master** | Every inline template + full script sources wanted in one self-contained file (offline/air-gapped friendly) |

**One tier per repo.** Mixing tiers produces dead links between them.

## 2. Fetch the seed (the URL you no longer have to look up)

Base: `https://raw.githubusercontent.com/SoliEstre/EstreGenesis/main/`

| Tier | English | 한국어 |
|---|---|---|
| Master | `AI_Native_Project_Master_Seed_Prompt.md` | `AI_Native_프로젝트_마스터_시드_프롬프트.md` |
| Lite | `AI_Native_Project_Seed_Prompt_Lite.md` | `AI_Native_프로젝트_시드_프롬프트_Lite.md` |
| Compact | `AI_Native_Project_Seed_Prompt_Compact.md` | `AI_Native_프로젝트_시드_프롬프트_Compact.md` |

Fetch the chosen file (WebFetch, or `curl -fsSL <base><file>`) and write it verbatim to **`.agent/seed_prompt.md`** in the target project. Keep the header comment intact — its `version:` marker is what `/eg-upgrade` diffs against later; a seed without its marker cannot be upgraded mechanically.

If the network is unavailable and the user has a local clone, read the file from there instead (`<clone>/AI_Native_*.md`). If neither is possible, stop and say so — do **not** reconstruct the seed from memory.

## 3. Run the seed

Read `.agent/seed_prompt.md` and execute it in **mode B (Bootstrap)**. The seed owns the actual procedure (phases, file layout, question cadence, principles) — follow it, do not paraphrase it here. Honor its human-decision cadence: options numbered, 2-3 questions per turn, no scaffolding before the phase decision.

**Layout A/B/C** (where the agent-docs repo sits relative to the source repo) is decided in the seed's Phase 2.5, by the decision order written there — this skill does not restate it. Three things to carry from here:

- **Measure the sibling-folder inertia step** instead of eyeballing it. Resolve the script against this skill's base directory and always pass the folder being bootstrapped, so the working directory does not matter:
  ```
  node <this skill's base directory>/../../scripts/layout-scan.cjs --target <folder being bootstrapped> --brief --text [--drop B] [--drop C] [--exclude <name>]
  ```
  Read-only, structure markers only. `--brief` reports counts and verdicts without naming the sibling folders or the repos inside them. `--drop` passes the layouts the seed's filters already removed (B in a workspace-limited harness, C for a public source), so inertia that points at one of them reads as no inertia. `--exclude` leaves out a folder that is someone else's. The scanner counts `.agent/` or `AGENTS.md` as agent docs (a lone `CLAUDE.md` does not count) and recognises A or B only by the sidecar marker `<scope-root>/source-map.md`. A C sibling that may be a sidecar from before the marker (agent docs and an ignored nested git root, no marker) counts as unclear for inertia, so it never makes C inertia; `--brief` shows how many there are («possibly pre-marker sidecars: N»). If the session runs in a folder meant to become a B sidecar inside a plain project folder, the other projects sit one level higher — scan with `--target <that project folder>`. If it warns that the parent is the home folder, do not lean on its inertia. A layout already recorded in `AGENTS.md` or `<scope-root>/README.md` is the seed's rule 1: when a scan disagrees with it, the record decides, but state both and ask before any folder is moved or wrapped.
- **Where things go.** Under A or B the seed, `.agent/` and the sidecar marker `<scope-root>/source-map.md` belong in the sidecar folder, not in the source repo — if that is not where step 2 wrote the seed, move it before scaffolding. A sidecar without `source-map.md` reads as Layout C to every later scan.
- **Cases the seed never settles silently**: bootstrapping inside an existing source repo that has history but no agent docs (A or B would move or wrap that very folder), and a source that already lives at another local path. Ask the layout question there — if the filters left only Layout A, ask to confirm it, naming the folder that would be wrapped or moved. A silent Layout A asks nothing, not even where the source is, so before first creating or cloning the source under it, check whether the user already has it in another folder; if so, this is the second case.

Converting an existing in-source project later is `/egsidecar`.

## 4. Split the module layer: what mounts by default, what waits to be asked

The seed bootstraps the standard itself (`AGENTS.md` SSoT + bridges + `.agent/`). Everything else divides on one rule:

> **Mount by default what is pure discipline. Require an explicit request for anything that runs a process, opens a port, spends money, or claims authority.**

Discipline costs nothing to have and is wrong to withhold — an agent that could have avoided a misattribution and did not is worse for having waited to be asked. A process, a port, a bill, or an authority claim is the user's to grant.

That split **is** the **harness tier** (seed § EG Module Registry): 4a is `lean`, the default, and every 4b row names the tier it would raise the project to. Declare the resulting tier in step 5 — one line, no question — and remember the two invariants: an agent may only *lower* it, and the floor (autonomy boundary, loss / external-publish gates) does not move with it.

Where the host has no plugin mechanism at all — a plain chat agent, an editor assistant that reads a file and nothing else — 4a's skills cannot mount and the project sits at **`seed`**: the charter and the place to record, and nothing that fires. Say so plainly. That is a complete supported state and the one most adopters are actually in, not a degraded install to apologise for; every conduct default in 4a still binds, because those are the agent's own behaviour and need no infrastructure.

> **Not the seed tier.** §1 above picks Master / Lite / Compact — *how deep the document is*. The harness tier is *how much runs when nobody asked*. They are independent: a Compact seed at `resident` and a Master seed at `lean` are both ordinary.

### 4a. Default-mounted — do this now, no request needed

- **The skills bundle.** Install the module plugins' skills so they are *invocable*. Installing a skill does not run anything.
- **Conduct defaults, effective immediately.** These bind the agent's own behaviour and need no infrastructure:
  - **Addressing and monitoring** (§13.30.9, `/roundtable` D10-D12) — in force the moment there are **three or more participants** in any shared space, *including one with no Constellation board at all*: a Telegram or Slack group, a bridged channel, a room. Resolve the addressee before deciding what to say; an unaddressed message is not for you; as a non-participant, monitor and interject only on a named trigger. This is the default because the failure it prevents — answering a question that was handed to someone else — happens on the very first multi-party message, long before any board exists.
  - **Autonomy boundary + gate list** from the seed (loss, external publish, new major fork, restart timing).
  - **Decision recording** — where a decision goes when it needs a human.
  - **Handoff survival** — the in-flight state file, so a context reset does not lose procedure detail.
- **Say what you mounted in one line.** Not a list of features — a statement of what the agent will and will not now do on its own.

### 4b. Opt-in — name them, enable none

State availability in one line each and **wait for a request**. The parenthesis is the cost that makes it opt-in, and it belongs in the sentence:

| Available on request | Raises to | Why it waits |
|---|---|---|
| Rule-fired automatics — decision-gate check on every decision-shaped message, practice capture, vocabulary lint | `active` | Fires without being called. Earns its cost only where irreversible decisions actually exist; below that it is interruption with no upside |
| **Constellation** board server | `resident` | Runs a process and binds a port; network exposure is a security decision (§13.32.4 loopback-first) |
| **Constellation** peer-join (someone else hosts) | `resident` | Joins an existing board — the owner's invitation, not yours to assume (§13.32.2) |
| **Corporate** organization | `active` | Creates seats and a roster, and claims authority over who does what. §15.1 lists the conditions under which *not* setting one up is the right answer — read it before offering |
| **Ultrasafe** blocking mode | `active` | Can stop a release. Advisory mode is the default for exactly this reason |
| Web push / notifications | `resident` | Reaches the user's device outside the session |
| Scheduled or resident loops | `resident` | Consumes budget while nobody is watching |
| Scale-out seats — knowledge-graph librarian · code-graph SSoT · judgment memory (Constellation §13.37) | `resident` | Always-on shared infrastructure that earns its cost only past one-operator-one-agent; which tool sits in a seat is a registry fact (`plugins/constellation/tool-registry.json`), and a judgment-memory seat retrieves material — it never decides |

If the user wants everything wired at once, hand off to **`/egrich`** — and even then, keep 4b's costs in the offer rather than enabling silently.

### 4c. Offer the idle-rewake hook — computed level, asked before wiring

Handoff survival (4a) depends on the compact-handoff card being current when a compaction lands. Claude Code also compacts **idle** sessions (at 90 % of a 1-hour cache TTL — about 54 minutes after the last cache activity — large contexts only), and that compaction never runs `/before-compact`. The idle-rewake Stop hook wakes the model once before the prompt cache cools so it can update the card (Constellation.md, «Idle rewake before the cache cools»). It fires on its own and spends one turn per wake — at most one wake per human prompt: after a wake only a prompt submitted through the session's own prompt input re-arms it — by a person, or by automation typing into the UI, which counts as a person (notifications, peer messages, scheduled prompts and headless `claude -p --resume` runs do not; a resume run by a `claude` older than 2.1.208 is the exception, and so is a session that reached no turn end for 7 days, whose guard can be pruned) — so a session driven only by peers, watchers, schedules or headless resumes is not woken again until a prompt is submitted through its input, which is enough because the first wake already ran `/before-compact`. It is therefore **offered, never mounted silently** — and whether it is offered at all, and as recommended or as an option, is computed, not guessed.

1. **Locate the advice tool.** It ships in the installed Constellation plugin. Read `~/.claude/plugins/installed_plugins.json` (under `CLAUDE_CONFIG_DIR` when that is set) and take the `installPath` of the `constellation@…` record that applies to this project — that is the version actually enabled; the tool is `<installPath>/hooks/idle-rewake-advice.cjs`. Only if there is no `installPath`, Glob `~/.claude/plugins/cache/*/constellation/*/hooks/idle-rewake-advice.cjs` and take the folder of the recorded version (the highest folder can be newer than the enabled one). Run it from the project root:

   ```
   node "<found path>" --project "<project root>" --json
   ```

   It always exits 0 and returns `level`, `reasons`, `caveats`, `wired` and `snippet`. When the tool is not found, tell the two cases apart:
   - **No `constellation@…` record** in the registry (and nothing under the cache Glob) → the Constellation plugin is not installed, and the hook, the advice tool and `/before-compact` all ship with it: do not offer the item; report «idle rewake: not offered — the Constellation plugin is not installed».
   - **A record exists, but its folder has no `hooks/idle-rewake-advice.cjs`** → the installed Constellation (the record's `version`) predates the idle-rewake hook. Report «idle rewake: installed Constellation <version> predates the idle-rewake hook — update the plugin to get it» and offer that update as the item (`/eg-upgrade`, or the plugin manager's update; this skill does not refresh plugins). If the user takes it, run this step again after the update.

   Never fetch the hook or the tool from a URL.

2. **Read the level.** The rule, for reference (the tool applies it; managed settings take precedence over local > project > user):
   - **NOT AVAILABLE** — Claude Code older than 2.1.322 (the lowest version the mechanism was observed on), hooks off (`disableAllHooks: true` in any scope, or `allowManagedHooksOnly: true` in managed settings), or `/before-compact` not reachable. Do not offer it; report the tool's reason in one line.
   - **OPTIONAL** — idle compaction is off (`idleCompaction: false`, `autoCompactEnabled: false`, `DISABLE_AUTO_COMPACT` truthy, or `DISABLE_COMPACT` truthy, which turns off all compaction): nothing compacts on idle, so the rewake only keeps the card fresh. Or the main conversation's cache is forced to 5 minutes (`FORCE_PROMPT_CACHING_5M`, `CLAUDE_CODE_PROMPT_CACHE_TTL=5m`, `promptCacheTtl: "5m"`): the cache is cold long before a 50-minute wake.
   - **RECOMMENDED** — otherwise.
   - **UNKNOWN** — the tool failed; report its `error` and do not offer the item.

3. **Already wired and correct** → ask nothing; one line in the step-5 report (`idle rewake: already wired (<route>)`). **Wired but needing a fix** (`wired.needsFix`, or one of the flags below) → offer the fix as the item, with the same asking rule as below. The tool reports these cases: a settings entry's `problems` (no `"asyncRewake": true`, a `timeout` below minutes × 60 + 60, an entry sitting bare in the `Stop` array instead of inside `{ "hooks": [ … ] }`, or an entry in the committed `.claude/settings.json`; a `rewakeMessage` on the entry comes back as a note, not a problem — it only replaces the wake's prefix), `wired.plugin.problems` (`IDLE_REWAKE` set in the committed `.claude/settings.json` `env` block), `wired.ignored` (an opt-in — a Stop registration or `IDLE_REWAKE` — that only the committed `.claude/settings.json` carries: the hook ignores it, so the wake is **off for everyone**, the person who added it included, and `wired.any` is false; the fix is to move it to `.claude/settings.local.json` or the user settings — never report such a setup as wired), `wired.bothRoutes` (one route is enough), `wired.lateWake` (`minutes` ≥ 52 can land at or after idle compaction, which fires at about 54 minutes), and `wired.killSwitch` (`"enabled": false` in `.agent/idle-rewake.json` turns both routes off for the whole project). A caveat that the installed Constellation **predates the idle-rewake hook** means the plugin route cannot work until the plugin is updated — offer the update, not the opt-in.

4. **Present it** in the same plain-language form as the other choices (Hyperbrief §5.6.9): **RECOMMENDED** → among the recommended items; **OPTIONAL** → as an option, with the tool's reason in one plain sentence. Either way add the account caveat in one clause — the 1-hour cache applies to subscription use within plan limits; API keys and usage credits get 5 minutes, which no file shows. Mention the two limits in one clause each. First, headless runs stand down unless the config sets `allowHeadless: true`. The hook reads the harness's `CLAUDE_CODE_SESSION_ATTENDED`: `0` (a `claude -p` or SDK run, a nested or background session) means stand down; `1` (an interactive session, or an attended host such as Desktop, SSH remote or a remote session) means arm, whatever the entrypoint. If the harness does not set that variable, the hook decides by the entrypoint: it stands down when `CLAUDE_CODE_ENTRYPOINT` is set to anything other than `cli`, `claude-vscode` or `claude-desktop`, and proceeds when no entrypoint is set either. Second, Claude Code runs no Stop hook on a turn the user interrupts, so after an interrupt nothing is armed until the next completed turn. If asked: background tasks (a background subagent, shell or Monitor) do not count as activity — the wake can come while one runs, because the main conversation's cache cools regardless; and after a wake, the hook waits for a prompt submitted through the session's own input (a person, or automation typing into the UI) before it can wake again; a headless resume of the session run by Claude Code 2.1.208 or later does not count.

5. **Ask before changing anything.** On yes, wire **one** route:
   - **Plugin route** (default — the plugin's `hooks.json` already carries the entry, which stays inert until opted in): merge the tool's `snippet.pluginRoute.body` — `{"env": {"IDLE_REWAKE": "1"}}` — into `.claude/settings.local.json`. That file is personal and not committed, so the opt-in is per user, not per team. The plugin entry caps the wait at 50 minutes. If the running session does not pick up the new `env`, it applies from the next session.
   - **Settings route** (only when the user asks for it, e.g. to run without the plugin route): registering is the opt-in, so it goes **only in a per-user file** — `.claude/settings.local.json` or the user-level settings — never in the committed `.claude/settings.json`. Turning the wake on for a whole team is out of scope: the opt-in is per user, and a committed entry would also share a machine-local absolute path. Copy the `idle-rewake.cjs` that sits beside the advice tool into a folder that will not move **and is not committed** — a per-machine folder such as `~/.claude/hooks/`, or a project folder that is git-ignored (if you use `.claude/hooks/idle-rewake.cjs`, add that path to `.gitignore` first) — then merge the tool's `snippet.settingsRoute` group into `hooks.Stop` of that per-user file, pointing its command at the copy: `{ "hooks": [ { "type": "command", "command": "node \"<absolute path>/idle-rewake.cjs\"", "asyncRewake": true, "timeout": 3120 } ] }` (timeout = minutes × 60 + 120). The command must use the copy's **absolute, per-machine path** — not `$CLAUDE_PROJECT_DIR` or another form that would resolve on every checkout; the hook ignores a registration that appears only in the committed `.claude/settings.json` (and an `IDLE_REWAKE` that comes only from that file's `env`). Do not point it into the plugin cache — that folder is versioned and changes on every plugin update (the tool says so when its snippet points there). Keep the quotes around the path (a path with a space would split, and the hook would fail silently). `rewakeMessage` is not needed: it only replaces the wake's prefix; a custom wake text goes in the config's `message`.
   - **Parameters** go in `.agent/idle-rewake.json` (with peers registered, the peer's own `.agent/peers/<name>/idle-rewake.json`) and only when the user wants a non-default: `minutes` (default 50; keep it at 50 or below), `message` (a custom wake text; the hook prefixes the marker if it is missing), `allowHeadless`. The file is not an opt-in; `"enabled": false` in it is a project-wide off switch.
   - Either route: add `.agent/.idle-rewake-state/` to `.gitignore` (per-session state and logs).

   On no, leave everything as it is and say it can be turned on later the same way (`/eg-upgrade` offers it again).

## 5. Report

Five lines: seed tier + language installed, and the layout (A/B/C) with its one-line basis · what the seed created · **what mounted by default** (skills + conduct, in one clause, plus the idle-rewake outcome from 4c: wired / already wired / declined / not offered and why) · what is available but off, and how to turn it on · **the harness tier this lands on** — normally `lean`, stated not asked, with the one condition that would raise it if the project turns out to have it. If you are an autonomous agent following §0.0, end there and wait — do not propose a first project.
