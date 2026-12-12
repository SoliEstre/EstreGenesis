# Superscalar Bench — trust cost

> What one **verified** coding result costs, in money and minutes, per model × harness × effort — measured on a ladder of six tasks with hidden acceptance suites, across <!--bn:models-->29<!--/bn--> models in <!--bn:harnesses-->4<!--/bn--> harnesses. Vocabulary (aim, reach, one-shot, trust cost) is defined in [Superscalar.md §5.1.5](Superscalar.md); this page reports what was measured and how. **Single observer, private tasks** — read the [limits](#limits) before quoting a number.<!--bn:repsNoteSpEn--><!--/bn-->

[한국어](#한국어)

![Superscalar Bench — the six aims, one key image each, on the designed ladder](docs/assets/bench/trust-cost-aims-en.png)

## What is measured

- **Unit**: model × harness × effort. The same model behaves differently under different harnesses, and that is how it is used.
- **Result**: a run *reaches* when the task's hidden acceptance suite passes completely. No partial credit.
- **Rounds**: the first answer, then up to three refinement rounds (four rounds in all). Refinement feedback is what CI gives a person — failing test names and assertion messages, never the test code. A run that passes on the first answer is **one-shot**.
- **Trust cost / trust time** = mean cost / wall time over *all* attempts (refinement rounds included) ÷ reach rate. A model that is cheap per attempt but rarely reaches pays for its misses here. A combination that never reached has no trust cost.
- **Cost** is API-equivalent at the vendor's published API price for the measurement period (some rows at an introductory or promotional rate — Gemini 4 Argon and Gemini 4 Carbon at Google's introductory card, which runs through 2026-11-30), not what a subscription costs: Claude Code and Grok Build report it; Codex and Antigravity runs are priced from token counts × published prices.
- **Repetitions**: <!--bn:nNoteEn-->n = 3 per cell; Fable 5.1: one cell with n = 2<!--/bn-->. The numbers on this page, in the figures and in the tables all come from one snapshot of the run records.

## The aim ladder

Each aim is one task. Within an aim every model is judged by the same hidden suite. The aims form a ladder ordered by task scope, designed to get harder as it climbs (an aim itself is a result level, not a difficulty grade — §5.1.5):

<!--bn-block:aims-md-en-->
| | aim | task | hidden tests | reach | first answer | median trust time | median trust cost |
|---|---|---|---:|---:|---:|---:|---:|
| <img src="docs/assets/bench/keyart/aim1.png" width="56" alt="aim 1 key image"> | aim 1 | mechanical multi-file edit | 25 | 100% | 96% | 3.5 min | $0.37 |
| <img src="docs/assets/bench/keyart/aim2.png" width="56" alt="aim 2 key image"> | aim 2 | spec-complete implementation | 73 | 100% | 93% | 4.4 min | $0.49 |
| <img src="docs/assets/bench/keyart/aim3.png" width="56" alt="aim 3 key image"> | aim 3 | multi-step feature + schema migration | 49 | 100% | 98% | 5.5 min | $0.60 |
| <img src="docs/assets/bench/keyart/aim4.png" width="56" alt="aim 4 key image"> | aim 4 | diagnose-and-fix from a symptom report | 37 | 100% | 99% | 4.3 min | $0.46 |
| <img src="docs/assets/bench/keyart/aim5.png" width="56" alt="aim 5 key image"> | aim 5 | design + build a small language interpreter | 96 | 99% | 92% | 8.5 min | $0.83 |
| <img src="docs/assets/bench/keyart/aim6.png" width="56" alt="aim 6 key image"> | aim 6 | crash-safe transactional key-value store | 58 | 95% | 84% | 10.1 min | $0.98 |
<!--/bn-block-->

![The aim ladder — six tasks in designed order of difficulty, and what was measured](docs/assets/bench/trust-cost-ladder.png)

Key images: one wordless picture per aim, generated with Codex CLI's built-in image tool from published prompts ([how they were made](docs/assets/bench/keyart/README.md)); the sheet's text, numbers and ladder are drawn by code.

Medians are over the <!--bn:a1Combos-->128<!--/bn--> model × harness × effort combinations of each aim (<!--bn:nNoteEn-->n = 3 per cell; Fable 5.1: one cell with n = 2<!--/bn-->). A combination that never reached on an aim has no trust cost or trust time and is left out of both of that aim's trust medians — this happens only on aim 6 (see finding 1). A combination that reached in at least one run but has no run with a cost record (see «Missing costs» in [limits](#limits)) keeps its trust time and is left out of that aim's cost median only.

**How to read it.** Aims 1–4 fall within <!--bn:a1Cost-->$0.37<!--/bn-->–<!--bn:a3Cost-->$0.60<!--/bn--> and <!--bn:a1Time-->3.5<!--/bn-->–<!--bn:a3Time-->5.5<!--/bn--> min per verified result without a steady rise — aim 2 trips the first answer more often than aims 3–4, and aim 4 is cheaper than aim 3. Aims 5 and 6 sit above that range: about twice the aims 1–4 median in cost, and about two to two and a half times in time. Aim 6 costs more than aim 5 at the median, takes longer and misses more; aims 5 and 6 are the only rungs where runs fail to reach. The order is the designed one; the table is what was measured, and it is not a smooth trend. The time medians include the <!--bn:machineRowsEn-->Gemini 4 Neon, GPT-6.2 Astra, GPT-6.2 Sol and GPT-6.3 Astra<!--/bn--> rows, which were timed under the node start guard<!--bn:machineLinkEn-->, without a hard link on the node binary<!--/bn-->; every other row was timed without the guard (see «Machine condition for time» under Setup), so the time column mixes the two conditions; the cost column does not depend on them. Both columns also pool the GPT-6.3 Astra row, measured on a second machine and a newer Codex client — a change of environment that moved cost as well as time (the Codex environment control under [limits](#limits)).

## Setup

| harness | models | effort levels |
|---|---|---|
| Claude Code (CLI 2.1.284) | Claude Sonnet 5.5 · Claude Opus 5.5 · Claude Fable 5.1 · Claude Fable 5 | low · medium · high · xhigh · max |
| | Claude Opus 5 (n=<!--bn:m_opus5_n-->3<!--/bn-->) · Claude Sonnet 5 (n=<!--bn:m_sonnet5_n-->3<!--/bn-->) · Claude Opus 4.8 (n=<!--bn:m_opus48_n-->3<!--/bn-->) | low · medium · high · xhigh · max |
| | Claude Haiku 4.5 | default |
| Claude Code (CLI 2.1.293, installed side by side) | Claude Haiku 5.5 | low · medium · high · xhigh · max |
| Claude Code (CLI <!--bn:m_fable52_cli-->2.1.322<!--/bn-->, pinned copy installed side by side) | Claude Fable 5.2 (n=<!--bn:m_fable52_n-->3<!--/bn-->) | low · medium · high · xhigh · max |
| Codex | GPT-6.1 Sol · GPT-6.1 Terra · GPT-6 Sol · GPT-6 Astra · GPT-6 Luna · GPT-5.6 Sol · GPT-5.6 Terra · GPT-5.6 Luna | low · medium · high · xhigh · max |
| Codex (codex-cli <!--bn:m_gpt62astra_codexCli-->0.169.1<!--/bn-->, separately kept copy) | GPT-6.2 Astra (n=<!--bn:m_gpt62astra_n-->3<!--/bn-->) · GPT-6.2 Sol (n=<!--bn:m_gpt62sol_n-->3<!--/bn-->) | low · medium · high · xhigh · max |
| Codex (codex-cli <!--bn:m_gpt63astra_codexCli-->0.177.3<!--/bn-->, separately kept copy, second measuring machine) | GPT-6.3 Astra (n=<!--bn:m_gpt63astra_n-->3<!--/bn-->) | low · medium · high · xhigh · max |
| Grok Build | grok-4.7 · grok-4.6 | low · medium · high · xhigh |
| Antigravity | Gemini 3.8 Flash | low · medium · high |
| | Gemini 3.1 Pro | low · high |
| | Gemini 4 Argon (n=<!--bn:m_gemini4argon_n-->3<!--/bn-->) | low · medium · high |
| | Gemini 4 Carbon (n=<!--bn:m_gemini4carbon_n-->3<!--/bn-->) | low · medium · high |
| Antigravity (CLI 1.5.7, separately kept copy with auto-update turned off) | Gemini 4 Hydrogen (n=<!--bn:m_gemini4hydrogen_n-->3<!--/bn-->) · Gemini 4 Neon (n=<!--bn:m_gemini4neon_n-->3<!--/bn-->) | low · medium · high · xhigh |

- **<!--bn:combos-->128<!--/bn--> combinations × 6 aims (<!--bn:nNoteEn-->n = 3 per cell; Fable 5.1: one cell with n = 2<!--/bn-->), less one invalid run that was not re-measured** (Claude Fable 5.1 at max on aim 2 — the [incident](#an-incident-empty-feedback-invites-probing) below): <!--bn:runs-->2,303<!--/bn--> valid runs (aims 1–5: <!--bn:runsAims1to5-->1,919<!--/bn-->, aim 6: <!--bn:runsAim6-->384<!--/bn-->), measured <!--bn:dateFirst-->2026-09-30<!--/bn--> → <!--bn:dateLast-->2026-12-12<!--/bn--> on one machine, except the GPT-6.3 Astra row and the Codex environment control, which ran on a second machine (all dates and times on this page are UTC). The first measurement ran <!--bn:dateFirst-->2026-09-30<!--/bn--> → 10-06; the rows for Claude Haiku 5.5, Opus 5, Sonnet 5, Opus 4.8 and GPT-5.6 Sol · Terra · Luna were measured after it (2026-10-07 → 10-13), then Gemini 4 Argon (<!--bn:m_gemini4argon_dates-->2026-10-16 → 11-04<!--/bn-->), GPT-6.1 Terra (<!--bn:m_gpt61terra_dates-->2026-10-27<!--/bn-->), Claude Fable 5.2 (<!--bn:m_fable52_dates-->2026-11-10 → 11-12<!--/bn-->), Gemini 4 Carbon (<!--bn:m_gemini4carbon_dates-->2026-11-11<!--/bn-->), Gemini 4 Hydrogen (<!--bn:m_gemini4hydrogen_dates-->2026-11-13<!--/bn-->), Gemini 4 Neon (<!--bn:m_gemini4neon_dates-->2026-11-20<!--/bn-->; first measured on 2026-11-19 and measured again as a whole row) and GPT-6.2 Astra and GPT-6.2 Sol (<!--bn:m_gpt62astra_dates-->2026-11-19 → 11-20<!--/bn-->; first measured on 2026-11-18 and measured again as whole rows), then GPT-6.3 Astra (<!--bn:m_gpt63astra_dates-->2026-12-12<!--/bn-->; on codex-cli <!--bn:m_gpt63astra_codexCli-->0.177.3<!--/bn--> and the second machine — see the Codex environment control under [limits](#limits)) — see «Machine condition for time».
<!--bn-block:reps-bullet-en-->

<!--/bn-block-->
- Each run works in an isolated copy of the task repository. The model may run `node` there (a gate admits node commands only); other shell commands are denied. Plugin hooks are disabled in the Claude Code benchmark sessions from 2026-10-01 11:00 (earlier runs: see the defects table).
- Round budget 90 minutes of wall time. Claude Code's per-response output cap was kept at the harness default (64,000 tokens); see [limits](#limits).
- **Machine condition for time (<!--bn:machineRowsEn-->Gemini 4 Neon, GPT-6.2 Astra, GPT-6.2 Sol and GPT-6.3 Astra<!--/bn-->).** The first machine falls, at some point in each boot, into a state where starting a node process takes three to five times as long as normal (cause unknown). For these rows' runs, the runner timed five empty node processes before each run and would not have started the run had their median start time been above <!--bn:machineGuardMs-->120<!--/bn--> ms; that median, the time since boot and the node binary's link count are kept in the run record. The <!--bn:machineRuns-->342<!--/bn--> runs of these rows recorded node start medians of <!--bn:machineNodeStart-->47.8–76.8<!--/bn--> ms, <!--bn:machineUptimeH-->0.2–19.8<!--/bn--> hours after a boot, and the <!--bn:machineGuardMs-->120<!--/bn--> ms guard never stopped one.<!--bn:machineLinkSetupEn--> None of these runs had a hard link on the node binary (a link count of 1 in every record).<!--/bn--> Every earlier row was measured without the guard, and its records carry no machine field, so a time difference between one of these rows and an earlier row mixes the model with this condition; cost, tokens and reach do not depend on it. **How time is measured from now on.** A fresh-boot check of the link condition — on 2026-11-19, twelve GPT-6.2 cells (aims 1–6 at low effort, one run each) measured right after a reboot without the link, against the same cells' runs under the link — differed by more than 5% under the rule published with those rows (under both of its readings, after five cells that had overlapped other load were run once more under a rule fixed before the results were read). So on the first machine time is now measured only in chains started right after a reboot, under the guard and without the link, and rows already timed under the link are measured again as whole rows; the GPT-6.3 Astra row, measured on a second machine, is the exception to the reboot part (next). **GPT-6.3 Astra on a second machine.** The GPT-6.3 Astra row and the Codex environment control were measured on a second machine (<!--bn:m_gpt63astra_cpus-->24<!--/bn--> logical CPUs in their records, against <!--bn:codexOtherCpus-->16<!--/bn--> for every other Codex row), under the same guard and without the link, but not in chains started right after a reboot: the GPT-6.3 Astra runs started <!--bn:m_gpt63astra_uptimeH-->12.2–19.8<!--/bn--> hours after a boot, with node start medians of <!--bn:m_gpt63astra_nodeStart-->47.8–70.7<!--/bn--> ms. The slow state described above was found on the first machine; whether the second machine has it is not established here, and its time values are not comparable with the first machine's without the control below. **Hard link history.** The first runs of the GPT-6.2 Astra and GPT-6.2 Sol rows (2026-11-18) and of the Gemini 4 Neon row (2026-11-19) were measured with a second name (a hard link) kept on the installed node binary — in earlier checks on the first machine, attaching it in the slow state brought node start back to normal, for a reason not known; in the Gemini 4 Neon chain node start was already at its normal level before the link was attached, so that chain did not show what the link itself adds. All three rows were then measured again as whole rows without the link (below), and their earlier runs stay in the records, marked superseded (they are among the records set aside). **GPT-6.2 re-measure.** The GPT-6.2 Astra and GPT-6.2 Sol rows were first measured on 2026-11-18 under the link and were measured again as whole rows on <!--bn:m_gpt62astra_dates-->2026-11-19 → 11-20<!--/bn-->, with the same aims, effort levels, runs per cell and Codex copy, so that each published row stays one set of runs: their time, tokens and cost here all come from the new runs, and the earlier runs stay in the records, marked superseded (they are among the records set aside). Cell by cell against the earlier runs, the new runs produced about the same number of output tokens, took less time per output token in every cell, reached in every run with the same number of rounds, and cost about the same in total. What causes the time difference is not separated: the earlier runs differ in three things at once — the hard link, a busier machine before each run, and the date (about half a day to a day after the release rather than about two and a half days). A provisional and weak reading: the earlier runs sped up in one step partway through their chain while the machine readings got slightly worse, so that step came without the machine improving, a weak hint toward the date or the provider side; the difference that remains is not the same for the two models. **Gemini 4 Neon re-measure.** The Gemini 4 Neon row was first measured on 2026-11-19 under the link and was measured again as a whole row on <!--bn:m_gemini4neon_dates-->2026-11-20<!--/bn-->, in a chain started right after a reboot, with the same aims, effort levels, runs per cell and Antigravity CLI copy: its time, tokens and cost here all come from the new runs. Cell by cell against the earlier runs, the new runs produced about the same number of output tokens, every run again reached on the first answer, and total cost was somewhat lower. Unlike the GPT-6.2 rows, where time per output token was lower in every cell, time per output token here shows no one-sided shift: about as many cells came out faster as slower, and among the earlier runs that fall outside the new runs' range neither side dominates. It does not show that the two conditions agree within 5% either. What caused the GPT-6.2 difference stays not separated.
- **Procedure vs §5.1.5.** This campaign ran every combination on all six aims instead of stopping at the first unreached aim, and reports API-equivalent cost only (no plan-quota figure).
- **Harness prompts.** Claude Code sends each Claude model its own built-in system prompt — that is part of the harness, so a comparison between two Claude models is a comparison of model plus harness prompt, as it is under any harness.
- **Invalid runs are counted apart from unreached runs** (failing and breaking the rules are different outcomes). <!--bn:setAside-->469<!--/bn--> records were set aside: runs under measurement-condition defects that were fixed and re-measured, the first runs of the GPT-6.2 Astra, GPT-6.2 Sol and Gemini 4 Neon rows (measured again as whole rows under the current timing condition), quota and entitlement refusals, harness sessions that did no work (0 tokens in every round), and one run whose submission inspected the grader.

## Findings

**1. The ladder separates on time, cost and the first answer before it separates on reach.** Every run of aims 1–4 reached. Aim 5 is the first rung with misses — <!--bn:a5Unreached-->5<!--/bn--> of <!--bn:a5Runs-->384<!--/bn--> runs did not reach — and aim 6 has the most: <!--bn:a6Unreached-->19<!--/bn--> of <!--bn:a6Runs-->384<!--/bn-->. The cells with misses (reached / runs):

<!--bn-block:misses-md-en-->
| aim | harness · model · effort | reached |
|---|---|---|
| 5 | Codex · GPT-5.6 Luna · low | 1/3 |
| 5 | Codex · GPT-5.6 Terra · low | 2/3 |
| 5 | Codex · GPT-5.6 Terra · medium | 2/3 |
| 5 | Codex · GPT-5.6 Terra · high | 2/3 |
| 6 | Claude Code · Fable 5.2 · max | 2/3 |
| 6 | Antigravity · Gemini 3.1 Pro · low | 2/3 |
| 6 | Codex · GPT-5.6 Luna · low | 0/3 |
| 6 | Codex · GPT-5.6 Terra · medium | 2/3 |
| 6 | Codex · GPT-6 Luna · low | 1/3 |
| 6 | Claude Code · Haiku 4.5 · default | 0/3 |
| 6 | Claude Code · Opus 4.8 · max | 2/3 |
| 6 | Claude Code · Sonnet 5 · high | 2/3 |
| 6 | Claude Code · Sonnet 5 · xhigh | 0/3 |
| 6 | Claude Code · Sonnet 5 · max | 0/3 |
<!--/bn-block-->

<!--bn:missRunsLowest-->12<!--/bn--> of the <!--bn:missRunsAll-->24<!--/bn--> missed runs <!--bn:missRunsLowestVerbEn-->are<!--/bn--> at the model's lowest effort (<!--bn:missCellsLowest-->6<!--/bn--> of the <!--bn:missCellsAll-->14<!--/bn--> cells with misses). For GPT-5.6 Luna, GPT-6 Luna and Gemini 3.1 Pro, one step up reached in every run (medium, medium, and high — Gemini 3.1 Pro's only other level). Claude Haiku 4.5 has a single effort level and never reached aim 6. Exceptions run the other way: GPT-5.6 Terra missed at efforts above its lowest (finding 5), and the misses of Sonnet 5 at <!--bn:m_sonnet5_capMissEn-->high, xhigh and max on aim 6<!--/bn--> come from Claude Code's default output cap ending responses mid-thought (finding 7) — a harness limit, kept as measured. Opus 4.8 also missed once above its lowest effort, at max on aim 6: the cap ended 3 of the missed run's 4 rounds; its last round passed 57 of 58 hidden tests. Fable 5.2 missed once at max on aim 6 for a different reason: the run's first round hit the 90-minute round budget and the run stopped there at 16 of 58 hidden tests; runs stopped at the round budget leave no cost record, so that cell's trust cost is a lower bound (partial cost, finding 2).

**2. The cheapest effort is almost always low or medium, and the top rung is a cost multiplier.** In all but a handful of the model × aim pairs that have more than one effort level, the cheapest effort per verified result is low or medium (the rest: high). On aims 1–4 higher effort bought no extra reach. On aims 5–6 it bought reach where the lowest effort missed (finding 1; GPT-5.6 Terra aside — finding 5) — and the output cap cost reach for Sonnet 5 at <!--bn:m_sonnet5_capMissEn-->high, xhigh and max on aim 6<!--/bn--> (finding 7). Opus 4.8 missed once at max on aim 6: the cap ended 3 of the missed run's 4 rounds; its last round passed 57 of 58 hidden tests. Fable 5.2 missed once at max on aim 6 for a different reason: the run's first round hit the 90-minute round budget and the run stopped there at 16 of 58 hidden tests; runs stopped at the round budget leave no cost record, so that cell's trust cost is a lower bound (partial cost). What max costs over low, as the geometric mean over aims of the trust-cost ratio max ÷ low:

| harness · model | max ÷ low |
|---|---|
| Claude Code · Fable 5.2 (n=<!--bn:m_fable52_n-->3<!--/bn-->) | <!--bn:spread_fable52-->24×<!--/bn-->* |
| Claude Code · Haiku 5.5 | <!--bn:spread_haiku55-->19×<!--/bn--> |
| Claude Code · Sonnet 5.5 | <!--bn:spread_sonnet55-->15×<!--/bn-->* |
| Claude Code · Fable 5.1 | <!--bn:spread_fable51-->13×<!--/bn-->* |
| Claude Code · Opus 5.5 | <!--bn:spread_opus55-->9.37×<!--/bn--> |
| Claude Code · Fable 5 | <!--bn:spread_fable5-->3.90×<!--/bn--> |
| Claude Code · Opus 4.8 (n=<!--bn:m_opus48_n-->3<!--/bn-->) | <!--bn:spread_opus48-->4.00×<!--/bn--> |
| Claude Code · Opus 5 (n=<!--bn:m_opus5_n-->3<!--/bn-->) | <!--bn:spread_opus5-->3.61×<!--/bn--> |
| Claude Code · Sonnet 5 (n=<!--bn:m_sonnet5_n-->3<!--/bn-->) | <!--bn:spread_sonnet5-->3.51×<!--/bn-->‡ |
| Codex · GPT-6.2 Astra | <!--bn:spread_gpt62astra-->4.10×<!--/bn--> |
| Codex · GPT-6.1 Terra | <!--bn:spread_gpt61terra-->3.94×<!--/bn--> |
| Codex · GPT-6.2 Sol | <!--bn:spread_gpt62sol-->2.99×<!--/bn--> |
| Codex · GPT-6.3 Astra | <!--bn:spread_gpt63astra-->2.81×<!--/bn--> |
| Codex · GPT-5.6 Terra | <!--bn:spread_gpt56terra-->2.70×<!--/bn--> |
| Codex · GPT-5.6 Luna | <!--bn:spread_gpt56luna-->2.60×<!--/bn-->‡ |
| Codex · GPT-6.1 Sol | <!--bn:spread_gpt61sol-->2.39×<!--/bn--> |
| Codex · GPT-6 Sol | <!--bn:spread_gpt6sol-->2.26×<!--/bn--> |
| Codex · GPT-6 Astra | <!--bn:spread_gpt6astra-->2.25×<!--/bn--> |
| Codex · GPT-5.6 Sol | <!--bn:spread_gpt56sol-->2.05×<!--/bn--> |
| Codex · GPT-6 Luna | <!--bn:spread_gpt6luna-->1.50×<!--/bn--> |

\* Lower bounds. Some <!--bn:partialCostEffortsEn-->max<!--/bn-->-effort runs hit the round budget (after reaching or before), which leaves no cost record (<!--bn:partialCostCellsEn-->Fable 5.1 on aims 5 and 6, Fable 5.2 on aims 5 and 6, Sonnet 5.5 on aim 6<!--/bn-->); those cells' means use the runs whose cost is known, and the missing runs were the longest. A cell where no run has a cost record has no trust cost; it is left out of the spread, not counted as a lower bound («Missing costs» in [limits](#limits)). ‡ Over aims 1–5 only: Sonnet 5 at max and GPT-5.6 Luna at low did not reach aim 6. Grok Build and Antigravity have no max level.

In Claude Code the newest versions spread wider than the earlier versions of the same line — <!--bn:spreadClaudeNewestListEn-->Fable 5.2 24×, Haiku 5.5 19×, Sonnet 5.5 15× and Opus 5.5 9.37×<!--/bn--> against <!--bn:spreadClaudeEarlierListEn-->Fable 5.1 13×, Opus 4.8 4.00×, Fable 5 3.90×, Opus 5 3.61× and Sonnet 5 3.51×<!--/bn-->. The generation pairs in finding 4 show why: the newest versions got cheaper than their predecessors at low, not at max. Codex rows span <!--bn:spread_gpt6luna-->1.50×<!--/bn--> to <!--bn:spread_gpt62astra-->4.10×<!--/bn-->: without GPT-6.2 Astra and GPT-6.1 Terra they stay at or below <!--bn:spread_gpt62sol-->2.99×<!--/bn-->. GPT-6.1 Terra widened over GPT-5.6 Terra the same way as the newest Claude versions — its low fell further than its max (<!--bn:pair_gpt61terra_gpt56terra_low-->0.20×<!--/bn--> against <!--bn:pair_gpt61terra_gpt56terra_max-->0.29×<!--/bn-->, finding 4) — and GPT-6.2 Astra spreads wider than GPT-6 Astra (<!--bn:spread_gpt6astra-->2.25×<!--/bn-->).

**Recommended effort by aim** — the ★ / ☆ marks in the figures. Four steps, per model and aim. (1) Eligible: efforts that reached on the first answer in every run. (2) Exception: an effort that needed refinement still qualifies if its cost or time per verified result is at most half that of the best eligible effort — far beyond the ~20% noise band. (3) Excluded: a lower effort that costs more than 20% more than some higher effort cannot get ★, and one that takes more than 20% longer cannot get ☆ — a lower effort that spends more must not look recommended. (4) Ranked: ★ on every remaining effort within 20% of the cheapest cost per verified result (the report's tie rule, so ties are all marked), ☆ on every remaining effort within 20% of the fastest that is not already ★. L · M · H · X = low · medium · high · xhigh (max is written Mx). — means no effort passed on the first answer in every run. A cell with a missing cost record gets no ★; Claude Haiku 4.5 has a single effort level and is not listed. **† = provisional**: a mark on a row with a single run (n=1) is judged on that run and is re-judged once more runs land.

<!--bn-block:rec-md-->
| harness · model | aim 1 | aim 2 | aim 3 | aim 4 | aim 5 | aim 6 |
|---|---|---|---|---|---|---|
| Codex · GPT-5.6 Luna | L★ M★ | M★ | L★ M☆ | L★ | X★ | H★ X★ |
| Codex · GPT-5.6 Sol | L★ M★ | L★ | L★ M★ | L★ M☆ | L★ | M★ |
| Codex · GPT-5.6 Terra | L★ M★ H☆ | M★ | L★ M★ | L★ | X★ | L★ |
| Codex · GPT-6 Astra | L★ M★ | L★ M★ | L★ M★ | L★ M★ | L★ M★ | L★ M★ |
| Codex · GPT-6 Luna | L★ M★ H★ | H★ | L★ M★ | L★ M★ | M★ | H★ |
| Codex · GPT-6 Sol | L★ | L★ | L★ M★ | L★ | L★ | M★ H★ |
| Codex · GPT-6.1 Sol | L★ | L★ | L★ M★ | L★ | L★ M★ | L★ |
| Codex · GPT-6.1 Terra | L★ H★ M☆ | L★ M★ H☆ | L★ M★ | M★ H★ L☆ | L★ M★ H★ | L★ H★ |
| Codex · GPT-6.2 Astra | L★ M☆ | L★ M★ H★ | L★ M★ | L★ M★ | L★ M★ H★ | L★ |
| Codex · GPT-6.2 Sol | L★ | L★ | L★ M★ | L★ | L★ | L★ |
| Codex · GPT-6.3 Astra | L★ M★ | L★ M★ | L★ M★ | L★ M★ | L★ M★ | L★ M★ |
| Claude Code · Fable 5 | H★ | L★ | L★ | L★ | L★ | L★ |
| Claude Code · Fable 5.1 | L★ M★ H★ | L★ | L★ M★ | L★ | M★ | M★ |
| Claude Code · Fable 5.2 | L★ H☆ | L★ | L★ M★ | L★ M★ | L★ | L★ |
| Claude Code · Haiku 5.5 | L★ | L★ | L★ | L★ | L★ | M★ |
| Claude Code · Opus 4.8 | L★ H★ | L★ | L★ M☆ | L★ | L★ | L★ |
| Claude Code · Opus 5 | L★ M★ | L★ M★ | L★ | L★ M★ | L★ | L★ M☆ |
| Claude Code · Opus 5.5 | M★ | L★ | L★ M★ | L★ M★ | L★ | M★ |
| Claude Code · Sonnet 5 | L★ M★ | M★ | M★ | L★ M★ | L★ | M★ |
| Claude Code · Sonnet 5.5 | L★ M☆ | L★ M★ H☆ | L★ M★ | L★ M★ | H★ L☆ | L★ M★ |
| Grok Build · grok-4.6 | L★ | L★ | L★ | L★ | L★ | L★ |
| Grok Build · grok-4.7 | L★ | L★ | L★ | L★ | L★ | L★ |
| Antigravity · Gemini 3.1 Pro | L★ | — | H★ | L★ | — | — |
| Antigravity · Gemini 3.8 Flash | L★ | M★ | L★ | L★ M★ | L★ | H★ |
| Antigravity · Gemini 4 Argon | L★ | L★ | L★ | L★ | L★ | L★ |
| Antigravity · Gemini 4 Carbon | L★ | L★ | M★ H★ | L★ | L★ | L★ |
| Antigravity · Gemini 4 Hydrogen | L★ M☆ H☆ | L★ | L★ | L★ | L★ | M★ |
| Antigravity · Gemini 4 Neon | L★ | L★ | L★ | L★ | L★ | L★ |
<!--/bn-block-->

**3. Claude Haiku: the older small model was not cheap per verified result; Haiku 5.5 is the cheapest Claude row.** Claude Haiku 4.5 (one effort level) reached in <!--bn:m_haiku45_reached-->15<!--/bn--> of <!--bn:m_haiku45_runs-->18<!--/bn--> runs and passed on the first answer in <!--bn:m_haiku45_oneShot-->4<!--/bn--> of them; per verified result it cost more than Claude Sonnet 5.5 at Sonnet's cheapest effort on every aim it reached, and it did not reach aim 6. Claude Haiku 5.5 reached in every run (<!--bn:m_haiku55_reached-->90<!--/bn--> of <!--bn:m_haiku55_runs-->90<!--/bn-->) and passed on the first answer in <!--bn:m_haiku55_oneShot-->89<!--/bn--> — the exception is one run at low on aim 6, which is why its recommended effort is medium on aim 6 and low on aims 1–5. Its low effort was its cheapest on every aim, and cost less than half of Sonnet 5.5's cheapest effort on every aim (trust cost):

| aim | Haiku 4.5 · default | Haiku 5.5 · low | Sonnet 5.5 · cheapest effort |
|---|---|---|---|
| 1 | <!--bn:c_haiku45_default_a1_tc-->$0.37<!--/bn--> | <!--bn:c_haiku55_low_a1_tc-->$0.02<!--/bn--> | <!--bn:c_sonnet55_low_a1_tc-->$0.26<!--/bn--> (low) |
| 2 | <!--bn:c_haiku45_default_a2_tc-->$1.06<!--/bn--> | <!--bn:c_haiku55_low_a2_tc-->$0.02<!--/bn--> | <!--bn:c_sonnet55_low_a2_tc-->$0.23<!--/bn--> (low) |
| 3 | <!--bn:c_haiku45_default_a3_tc-->$0.46<!--/bn--> | <!--bn:c_haiku55_low_a3_tc-->$0.02<!--/bn--> | <!--bn:c_sonnet55_medium_a3_tc-->$0.35<!--/bn--> (medium) |
| 4 | <!--bn:c_haiku45_default_a4_tc-->$0.62<!--/bn--> | <!--bn:c_haiku55_low_a4_tc-->$0.02<!--/bn--> | <!--bn:c_sonnet55_medium_a4_tc-->$0.16<!--/bn--> (medium) |
| 5 | <!--bn:c_haiku45_default_a5_tc-->$1.26<!--/bn--> | <!--bn:c_haiku55_low_a5_tc-->$0.05<!--/bn--> | <!--bn:c_sonnet55_medium_a5_tc-->$0.36<!--/bn--> (medium) |
| 6 | not reached (<!--bn:c_haiku45_default_a6_reach-->0/3<!--/bn-->) | <!--bn:c_haiku55_low_a6_tc-->$0.26<!--/bn--> | <!--bn:c_sonnet55_medium_a6_tc-->$0.57<!--/bn--> (medium) |

Over all its cells, Haiku 5.5's median trust cost (<!--bn:m_haiku55_medTC-->$0.19<!--/bn-->) is the lowest of any Claude row (Sonnet 5.5: <!--bn:m_sonnet55_medTC-->$0.55<!--/bn-->, Haiku 4.5: <!--bn:m_haiku45_medTC-->$0.62<!--/bn-->); across all harnesses only GPT-6 Luna (<!--bn:m_gpt6luna_medTC-->$0.02<!--/bn-->), GPT-5.6 Luna (<!--bn:m_gpt56luna_medTC-->$0.06<!--/bn-->) and GPT-6.1 Terra (<!--bn:m_gpt61terra_medTC-->$0.07<!--/bn-->) are lower. Time does not follow the same order: its median trust time (<!--bn:m_haiku55_medTT-->5.5<!--/bn--> min) is above Sonnet 5.5's (<!--bn:m_sonnet55_medTT-->3.4<!--/bn--> min), and its higher efforts are slow (max on aim 6: <!--bn:c_haiku55_max_a6_tt-->27.1<!--/bn--> min) — and its low→max cost spread is wide (<!--bn:spread_haiku55-->19×<!--/bn-->, finding 2). Haiku 5.5 ran on a newer Claude Code version (<!--bn:m_haiku55_cli-->2.1.293<!--/bn-->) than most Claude rows (<!--bn:claudeCliBase-->2.1.284<!--/bn-->; Fable 5.2 ran on <!--bn:m_fable52_cli-->2.1.322<!--/bn-->), and later than the first measurement's Claude rows (<!--bn:m_haiku55_dates-->2026-10-08 → 10-09<!--/bn-->); the version control in [limits](#limits) compares re-runs of existing cells on 2.1.293 with their published means (cost is the axis to read there; time moves with machine load).

**4. Newer Claude and GPT versions: mostly cheaper than their predecessors at low effort, not always at max — grok-4.7 is the exception, GPT-6.2 Sol is level with GPT-6.1 Sol, and GPT-6.3 Astra, read in one environment, goes the other way: level with GPT-6.2 Astra at low (<!--bn:codexSameCost_gpt63astra_gpt62astra_low-->1.15×<!--/bn-->), dearer at high (<!--bn:codexSameCost_gpt63astra_gpt62astra_high-->1.34×<!--/bn-->) and cheaper at max (<!--bn:codexSameCost_gpt63astra_gpt62astra_max-->0.66×<!--/bn-->).** Trust cost newer ÷ older by effort (geometric mean of per-aim ratios; below 1× = the newer version is cheaper per verified result):

| newer ÷ older | low | medium | high | xhigh | max |
|---|---|---|---|---|---|
| Claude Opus 5.5 ÷ Opus 5 (n=<!--bn:m_opus5_n-->3<!--/bn-->) | <!--bn:pair_opus55_opus5_low-->0.39×<!--/bn--> | <!--bn:pair_opus55_opus5_medium-->0.37×<!--/bn--> | <!--bn:pair_opus55_opus5_high-->0.31×<!--/bn--> | <!--bn:pair_opus55_opus5_xhigh-->0.52×<!--/bn--> | <!--bn:pair_opus55_opus5_max-->1.01×<!--/bn--> |
| Claude Opus 5.5 ÷ Opus 4.8 (n=<!--bn:m_opus48_n-->3<!--/bn-->) | <!--bn:pair_opus55_opus48_low-->0.41×<!--/bn--> | <!--bn:pair_opus55_opus48_medium-->0.39×<!--/bn--> | <!--bn:pair_opus55_opus48_high-->0.45×<!--/bn--> | <!--bn:pair_opus55_opus48_xhigh-->0.54×<!--/bn--> | <!--bn:pair_opus55_opus48_max-->0.96×<!--/bn--> |
| Claude Sonnet 5.5 ÷ Sonnet 5 (n=<!--bn:m_sonnet5_n-->3<!--/bn-->) | <!--bn:pair_sonnet55_sonnet5_low-->0.50×<!--/bn--> | <!--bn:pair_sonnet55_sonnet5_medium-->0.42×<!--/bn--> | <!--bn:pair_sonnet55_sonnet5_high-->0.33×<!--/bn--> | <!--bn:pair_sonnet55_sonnet5_xhigh-->0.86×<!--/bn-->‡ | <!--bn:pair_sonnet55_sonnet5_max-->2.18×<!--/bn-->‡ |
| Claude Fable 5.2 (n=<!--bn:m_fable52_n-->3<!--/bn-->) ÷ Fable 5.1 | <!--bn:pair_fable52_fable51_low-->0.74×<!--/bn--> | <!--bn:pair_fable52_fable51_medium-->0.73×<!--/bn--> | <!--bn:pair_fable52_fable51_high-->1.06×<!--/bn--> | <!--bn:pair_fable52_fable51_xhigh-->1.31×<!--/bn--> | <!--bn:pair_fable52_fable51_max-->1.29×<!--/bn--> |
| Claude Fable 5.2 (n=<!--bn:m_fable52_n-->3<!--/bn-->) ÷ Fable 5 | <!--bn:pair_fable52_fable5_low-->0.51×<!--/bn--> | <!--bn:pair_fable52_fable5_medium-->0.40×<!--/bn--> | <!--bn:pair_fable52_fable5_high-->0.65×<!--/bn--> | <!--bn:pair_fable52_fable5_xhigh-->1.39×<!--/bn--> | <!--bn:pair_fable52_fable5_max-->3.11×<!--/bn-->* |
| Claude Fable 5.1 ÷ Fable 5 | <!--bn:pair_fable51_fable5_low-->0.70×<!--/bn--> | <!--bn:pair_fable51_fable5_medium-->0.55×<!--/bn--> | <!--bn:pair_fable51_fable5_high-->0.62×<!--/bn--> | <!--bn:pair_fable51_fable5_xhigh-->1.06×<!--/bn--> | <!--bn:pair_fable51_fable5_max-->2.41×<!--/bn-->* |
| GPT-6.2 Sol ÷ GPT-6.1 Sol | <!--bn:pair_gpt62sol_gpt61sol_low-->0.89×<!--/bn--> | <!--bn:pair_gpt62sol_gpt61sol_medium-->1.03×<!--/bn--> | <!--bn:pair_gpt62sol_gpt61sol_high-->0.98×<!--/bn--> | <!--bn:pair_gpt62sol_gpt61sol_xhigh-->0.89×<!--/bn--> | <!--bn:pair_gpt62sol_gpt61sol_max-->1.11×<!--/bn--> |
| GPT-6.1 Sol ÷ GPT-6 Sol | <!--bn:pair_gpt61sol_gpt6sol_low-->0.73×<!--/bn--> | <!--bn:pair_gpt61sol_gpt6sol_medium-->0.64×<!--/bn--> | <!--bn:pair_gpt61sol_gpt6sol_high-->0.71×<!--/bn--> | <!--bn:pair_gpt61sol_gpt6sol_xhigh-->0.80×<!--/bn--> | <!--bn:pair_gpt61sol_gpt6sol_max-->0.77×<!--/bn--> |
| GPT-6.1 Sol ÷ GPT-5.6 Sol | <!--bn:pair_gpt61sol_gpt56sol_low-->0.29×<!--/bn--> | <!--bn:pair_gpt61sol_gpt56sol_medium-->0.29×<!--/bn--> | <!--bn:pair_gpt61sol_gpt56sol_high-->0.27×<!--/bn--> | <!--bn:pair_gpt61sol_gpt56sol_xhigh-->0.35×<!--/bn--> | <!--bn:pair_gpt61sol_gpt56sol_max-->0.34×<!--/bn--> |
| GPT-6.3 Astra ÷ GPT-6.2 Astra § | <!--bn:pair_gpt63astra_gpt62astra_low-->0.85×<!--/bn--> | <!--bn:pair_gpt63astra_gpt62astra_medium-->0.82×<!--/bn--> | <!--bn:pair_gpt63astra_gpt62astra_high-->1.00×<!--/bn--> | <!--bn:pair_gpt63astra_gpt62astra_xhigh-->0.99×<!--/bn--> | <!--bn:pair_gpt63astra_gpt62astra_max-->0.58×<!--/bn--> |
| GPT-6.3 Astra ÷ GPT-6 Astra § | <!--bn:pair_gpt63astra_gpt6astra_low-->0.41×<!--/bn--> | <!--bn:pair_gpt63astra_gpt6astra_medium-->0.41×<!--/bn--> | <!--bn:pair_gpt63astra_gpt6astra_high-->0.48×<!--/bn--> | <!--bn:pair_gpt63astra_gpt6astra_xhigh-->0.52×<!--/bn--> | <!--bn:pair_gpt63astra_gpt6astra_max-->0.51×<!--/bn--> |
| GPT-6.2 Astra ÷ GPT-6 Astra | <!--bn:pair_gpt62astra_gpt6astra_low-->0.48×<!--/bn--> | <!--bn:pair_gpt62astra_gpt6astra_medium-->0.50×<!--/bn--> | <!--bn:pair_gpt62astra_gpt6astra_high-->0.48×<!--/bn--> | <!--bn:pair_gpt62astra_gpt6astra_xhigh-->0.52×<!--/bn--> | <!--bn:pair_gpt62astra_gpt6astra_max-->0.87×<!--/bn--> |
| GPT-6 Luna ÷ GPT-5.6 Luna | <!--bn:pair_gpt6luna_gpt56luna_low-->0.35×<!--/bn-->‡ | <!--bn:pair_gpt6luna_gpt56luna_medium-->0.33×<!--/bn--> | <!--bn:pair_gpt6luna_gpt56luna_high-->0.23×<!--/bn--> | <!--bn:pair_gpt6luna_gpt56luna_xhigh-->0.35×<!--/bn--> | <!--bn:pair_gpt6luna_gpt56luna_max-->0.26×<!--/bn--> |
| GPT-6.1 Terra ÷ GPT-5.6 Terra | <!--bn:pair_gpt61terra_gpt56terra_low-->0.20×<!--/bn--> | <!--bn:pair_gpt61terra_gpt56terra_medium-->0.17×<!--/bn--> | <!--bn:pair_gpt61terra_gpt56terra_high-->0.16×<!--/bn--> | <!--bn:pair_gpt61terra_gpt56terra_xhigh-->0.18×<!--/bn--> | <!--bn:pair_gpt61terra_gpt56terra_max-->0.29×<!--/bn--> |
| grok-4.7 ÷ grok-4.6 | <!--bn:pair_grok47_grok46_low-->1.64×<!--/bn--> | <!--bn:pair_grok47_grok46_medium-->1.93×<!--/bn--> | <!--bn:pair_grok47_grok46_high-->1.87×<!--/bn--> | <!--bn:pair_grok47_grok46_xhigh-->2.03×<!--/bn--> | — |

\* Includes partial-cost cells of the newer model (Fable 5.1, Fable 5.2 — finding 2), so the true ratio is somewhat higher. Fable 5.2 ÷ Fable 5.1 at max is not marked: both sides have partial-cost cells on aims 5 and 6, so that ratio is not a bound in either direction. ‡ Over aims 1–5 only: the older model did not reach aim 6 at that effort (Sonnet 5 at xhigh and max, GPT-5.6 Luna at low). § Crosses environments: GPT-6.3 Astra ran on codex-cli <!--bn:m_gpt63astra_codexCli-->0.177.3<!--/bn--> on a second machine, the older Astra rows on earlier clients on the first machine, so these ratios mix that change of environment with the model. The environment alone moved GPT-6.2 Astra's cost to <!--bn:codexEnvCost-->0.79×<!--/bn--> of its published cells; in the same environment GPT-6.3 Astra ÷ GPT-6.2 Astra came out at <!--bn:codexSameCost_gpt63astra_gpt62astra_low-->1.15×<!--/bn--> at low, <!--bn:codexSameCost_gpt63astra_gpt62astra_high-->1.34×<!--/bn--> at high and <!--bn:codexSameCost_gpt63astra_gpt62astra_max-->0.66×<!--/bn--> at max on cost (the Codex environment control under [limits](#limits)).

- **Claude Code.** From low to high the newest Claude versions cost less per verified result than the versions before them — Opus 5.5 under half of Opus 5 and Opus 4.8, Sonnet 5.5 about half or less of Sonnet 5, Fable 5.2 <!--bn:pair_fable52_fable5_low-->0.51×<!--/bn--> · <!--bn:pair_fable52_fable5_medium-->0.40×<!--/bn--> · <!--bn:pair_fable52_fable5_high-->0.65×<!--/bn--> of Fable 5 — with one tie: against Fable 5.1, Fable 5.2 is cheaper at low and medium (<!--bn:pair_fable52_fable51_low-->0.74×<!--/bn-->, <!--bn:pair_fable52_fable51_medium-->0.73×<!--/bn-->) but level at high (<!--bn:pair_fable52_fable51_high-->1.06×<!--/bn-->). Fable 5.1 itself cost <!--bn:pair_fable51_fable5_medium-->0.55×<!--/bn-->–<!--bn:pair_fable51_fable5_low-->0.70×<!--/bn--> of Fable 5. The gap closes at the top: at max Opus 5.5 is level with both earlier Opus versions, while Sonnet 5.5, Fable 5.2 (its ratio to Fable 5.1 is not a bound in either direction — see the note under the table) and Fable 5.1 cost more than the versions before them; at xhigh Sonnet 5.5 and Fable 5.1 are within the ~20% tie band of their predecessors, and Fable 5.2 already costs more than both earlier Fables (<!--bn:pair_fable52_fable51_xhigh-->1.31×<!--/bn-->, <!--bn:pair_fable52_fable5_xhigh-->1.39×<!--/bn-->). This is the other side of finding 2 — the newest versions got cheaper at low, not at max, so their low→max spread widened.
- **Codex.** GPT-6.1 Sol cost roughly a third of GPT-5.6 Sol, and less than GPT-6 Sol at low, medium, high and max (<!--bn:pairSpan_gpt61sol_gpt6sol_less-->0.64×–0.77×<!--/bn-->), with xhigh at the edge of the ~20% tie band (<!--bn:pair_gpt61sol_gpt6sol_xhigh-->0.80×<!--/bn-->); GPT-6 Luna cost about a quarter to a third of GPT-5.6 Luna; GPT-6.1 Terra cost about a sixth to under a third of GPT-5.6 Terra (<!--bn:pair_gpt61terra_gpt56terra_high-->0.16×<!--/bn-->–<!--bn:pair_gpt61terra_gpt56terra_max-->0.29×<!--/bn-->). No reversal at max. GPT-5.6 Luna and Terra also missed runs on aim 5, where every GPT-6-generation row reached in every run (finding 5). GPT-6.2 Astra cost less than GPT-6 Astra from low to xhigh (<!--bn:pairSpan_gpt62astra_gpt6astra_less-->0.48×–0.52×<!--/bn-->) and is level with it at max (<!--bn:pair_gpt62astra_gpt6astra_max-->0.87×<!--/bn-->); GPT-6.2 Sol is within the ~20% tie band of GPT-6.1 Sol at every effort (<!--bn:pair_gpt62sol_gpt61sol_low-->0.89×<!--/bn--> at low, <!--bn:pair_gpt62sol_gpt61sol_max-->1.11×<!--/bn--> at max), at the same list price. GPT-6.3 Astra's two pairs cross environments (§ under the table): against GPT-6.2 Astra the cross-environment ratio runs <!--bn:pair_gpt63astra_gpt62astra_low-->0.85×<!--/bn--> at low and <!--bn:pair_gpt63astra_gpt62astra_max-->0.58×<!--/bn--> at max, while the same-environment ratios are <!--bn:codexSameCost_gpt63astra_gpt62astra_low-->1.15×<!--/bn--> at low, <!--bn:codexSameCost_gpt63astra_gpt62astra_high-->1.34×<!--/bn--> at high and <!--bn:codexSameCost_gpt63astra_gpt62astra_max-->0.66×<!--/bn--> at max — read the GPT-6.3 Astra model difference from the latter.
- **Grok Build.** grok-4.7 cost more than grok-4.6 at every effort and took longer (median trust time <!--bn:m_grok47_medTT-->22.5<!--/bn--> vs <!--bn:m_grok46_medTT-->10.9<!--/bn--> min); in return it passed on the first answer in every run (<!--bn:m_grok47_oneShotPct-->100%<!--/bn--> vs <!--bn:m_grok46_oneShotPct-->92%<!--/bn-->). Both reached in every run.
- **Repetitions.** <!--bn:pairRepsEn-->Per cell, every side of these pairs rests on n = 3 (Fable 5.1: one cell with n = 2).<!--/bn--> The direction of the large gaps is mostly reliable; ratios within ~20% of 1× are ties.

**5. Every aim 5 miss is GPT-5.6 Terra or Luna.** GPT-5.6 Luna missed only at low — on aim 5 (<!--bn:c_gpt56luna_low_a5_reach-->1/3<!--/bn--> reached) and aim 6 (<!--bn:c_gpt56luna_low_a6_reach-->0/3<!--/bn-->) — and reached in every run from medium up; because medium needed refinement on those aims (first answer <!--bn:c_gpt56luna_medium_a5_first-->1/3<!--/bn--> on aim 5, <!--bn:c_gpt56luna_medium_a6_first-->0/3<!--/bn--> on aim 6), its recommended effort there is xhigh (and high on aim 6). GPT-5.6 Terra missed at low, medium and high on aim 5 (<!--bn:c_gpt56terra_low_a5_reach-->2/3<!--/bn-->, <!--bn:c_gpt56terra_medium_a5_reach-->2/3<!--/bn-->, <!--bn:c_gpt56terra_high_a5_reach-->2/3<!--/bn-->) and at medium on aim 6 (<!--bn:c_gpt56terra_medium_a6_reach-->2/3<!--/bn-->), yet reached in every run at low on aim 6 — for Terra, reach did not rise steadily with effort. It reached in every run at xhigh and max, and xhigh is its recommended effort on aim 5. Its aim 6 mark at low comes through the exception rule: low needed refinement (first answer <!--bn:c_gpt56terra_low_a6_first-->1/3<!--/bn-->) but took less than half the time of its best one-shot effort. GPT-6 Luna, the successor, missed only at low on aim 6 (<!--bn:c_gpt6luna_low_a6_reach-->1/3<!--/bn-->); GPT-5.6 Sol and GPT-6.1 Sol reached in every run.

**6. Aim 6, model by model** — each model's cheapest effort on aim 6 (first answer = reached with no refinement round):

<!--bn-block:aim6-md-en-->
| harness · model | cheapest effort | reached | first answer | trust cost | trust time (min) |
|---|---|---|---|---|---|
| Codex · GPT-6 Luna | medium | 3/3 | 1/3 | $0.02 | 7.0 |
| Codex · GPT-6.1 Terra | low | 3/3 | 3/3 | $0.06 | 0.9 |
| Codex · GPT-5.6 Luna | medium | 3/3 | 0/3 | $0.08 | 6.3 |
| Codex · GPT-6.2 Sol | low | 3/3 | 3/3 | $0.15 | 1.4 |
| Codex · GPT-6.1 Sol | low | 3/3 | 3/3 | $0.18 | 4.4 |
| Antigravity · Gemini 4 Hydrogen | low | 3/3 | 2/3 | $0.23 | 2.4 |
| Claude Code · Haiku 5.5 | low | 3/3 | 2/3 | $0.26 | 7.0 |
| Grok Build · grok-4.6 | low | 3/3 | 1/3 | $0.31 | 13.5 |
| Codex · GPT-6 Sol | low | 3/3 | 2/3 | $0.33 | 5.8 |
| Codex · GPT-6.2 Astra | low | 3/3 | 3/3 | $0.35 | 0.9 |
| Codex · GPT-6.3 Astra § | low | 3/3 | 3/3 | $0.37 | 1.1 |
| Antigravity · Gemini 4 Argon | low | 3/3 | 3/3 | $0.47 | 5.7 |
| Codex · GPT-5.6 Terra | low | 3/3 | 1/3 | $0.52 | 7.7 |
| Antigravity · Gemini 4 Neon | low | 3/3 | 3/3 | $0.54 | 4.0 |
| Grok Build · grok-4.7 | low | 3/3 | 3/3 | $0.57 | 21.1 |
| Claude Code · Sonnet 5.5 | medium | 3/3 | 3/3 | $0.57 | 4.4 |
| Codex · GPT-5.6 Sol | low | 3/3 | 2/3 | $0.83 | 6.1 |
| Antigravity · Gemini 3.8 Flash | medium | 3/3 | 2/3 | $0.85 | 6.9 |
| Antigravity · Gemini 4 Carbon | low | 3/3 | 3/3 | $0.97 | 13.7 |
| Claude Code · Opus 5.5 | low | 3/3 | 1/3 | $1.00 | 4.2 |
| Codex · GPT-6 Astra | low | 3/3 | 3/3 | $1.04 | 5.5 |
| Claude Code · Fable 5.2 | low | 3/3 | 3/3 | $1.47 | 3.2 |
| Claude Code · Fable 5.1 | medium | 3/3 | 3/3 | $2.05 | 4.3 |
| Claude Code · Sonnet 5 | low | 3/3 | 0/3 | $2.19 | 17.8 |
| Claude Code · Opus 5 | low | 3/3 | 3/3 | $3.60 | 21.0 |
| Antigravity · Gemini 3.1 Pro | high | 3/3 | 0/3 | $3.73 | 8.3 |
| Claude Code · Fable 5 | low | 3/3 | 3/3 | $4.80 | 8.1 |
| Claude Code · Opus 4.8 | low | 3/3 | 3/3 | $5.94 | 19.7 |
| Claude Code · Haiku 4.5 | default | 0/3 | 0/3 | — | — |
<!--/bn-block-->

Rows are ordered by the cheapest of each model's 1–5 effort cells, which favours models with more effort levels; neighbours within ~20% are ties, not a ranking. "Cheapest effort" is by trust cost, so it can be an effort that needed refinement in some runs. Misses at other efforts are in finding 1. The <!--bn:machineRowsEn-->Gemini 4 Neon, GPT-6.2 Astra, GPT-6.2 Sol and GPT-6.3 Astra<!--/bn--> rows' trust times were taken under the node start guard<!--bn:machineLinkEn-->, without a hard link on the node binary<!--/bn-->; every other row's were taken without the guard (see «Machine condition for time» under Setup), so compare their time with the other rows only with that condition stated. § Measured in a different environment: the GPT-6.3 Astra row ran on codex-cli <!--bn:m_gpt63astra_codexCli-->0.177.3<!--/bn--> on a second machine, and that change of environment alone moved GPT-6.2 Astra's cost to <!--bn:codexEnvCost-->0.79×<!--/bn--> and its time to <!--bn:codexEnvTime-->0.90×<!--/bn--> of its published cells, so that row's place in this table, on cost and on time, mixes the model with the environment (the Codex environment control under [limits](#limits)).

**7. Claude Code's default output cap ended some aim 6 rounds.** On aim 6, Sonnet 5 (n=<!--bn:m_sonnet5_n-->3<!--/bn-->) at high, xhigh and max and Opus 4.8 (n=<!--bn:m_opus48_n-->3<!--/bn-->) at xhigh and max wrote responses that hit Claude Code's per-response output cap (64,000 tokens) while still thinking, which ended the round. Sonnet 5 did not reach at xhigh (<!--bn:c_sonnet5_xhigh_a6_reach-->0/3<!--/bn-->) or max (<!--bn:c_sonnet5_max_a6_reach-->0/3<!--/bn-->); at high it reached in <!--bn:c_sonnet5_high_a6_reach-->2/3<!--/bn--> runs, and the run it missed is the one the cap ended. Opus 4.8 reached on a later round in <!--bn:c_opus48_xhigh_a6_reach-->3/3<!--/bn--> runs at xhigh and <!--bn:c_opus48_max_a6_reach-->2/3<!--/bn--> at max. At max, the cap ended 3 of the missed run's 4 rounds; its last round passed 57 of 58 hidden tests. Rounds that run up to the cap are long, so three capped cells are among the slowest in the whole table (trust time: Opus 4.8 max <!--bn:c_opus48_max_a6_tt-->276.0<!--/bn-->, Opus 4.8 xhigh <!--bn:c_opus48_xhigh_a6_tt-->170.8<!--/bn--> and Sonnet 5 high <!--bn:c_sonnet5_high_a6_tt-->166.9<!--/bn--> min). Fable 5.2 at max on aim 6 (<!--bn:c_fable52_max_a6_tt-->127.8<!--/bn--> min) is also among the slowest, for a different reason: some of its runs hit the round budget, not the cap. <!--bn:capCleanEn-->No run of the other Claude Code rows (Fable 5, Fable 5.1, Fable 5.2, Haiku 4.5, Haiku 5.5, Opus 5, Opus 5.5 and Sonnet 5.5) hit the cap.<!--/bn--> The cap was kept at the harness default; the full account is under «Output cap» in [limits](#limits).

**8. Run-to-run spread is moderate.** Across the runs of a cell, the typical (median) coefficient of variation of cost and of time is about 20% or less in every harness, which is where the report's tie rule comes from: read a difference under ~20% between two cells as a tie. Some cells swing much more — when a refinement round appears in one run and not another, and sometimes when runs of the same length simply spend differently. The time axis also moves with machine load. An n=1 cell shows no spread at all, which is why its marks are provisional.

## Figures

One figure per aim: x = trust cost (log), y = trust time (log), each line one model in one harness, points = effort levels (mark shape = vendor: six-ray star Anthropic, hexagon OpenAI, four-point sparkle Google, bold X xAI; a filled mark reached on the first answer in every run, an outlined one needed a refinement round in some run or missed; n=1 models are drawn with a short, faint dashed line and labelled «n=1»; ★ / ☆ = recommended effort, see «Recommended effort by aim» under Findings, with † on n=1 rows). The legend tags a model's efforts that were not reached, have unknown cost or have partial cost. Lower-left is better. The <!--bn:machineRowsEn-->Gemini 4 Neon, GPT-6.2 Astra, GPT-6.2 Sol and GPT-6.3 Astra<!--/bn--> rows' y-values were timed under the node start guard<!--bn:machineLinkEn-->, without a hard link on the node binary<!--/bn-->; every other row's were timed without the guard (see «Machine condition for time» under Setup). The marker at the top right shows the rung on the ladder. The images leave out older versions — Claude 5 and earlier and GPT-5.x — so the current models stay readable; each figure names the rows it leaves out under its legend, and every model is in the interactive chart of the [web version](https://soliestre.github.io/EstreGenesis/superscalar-bench.html).

![aim 1](docs/assets/bench/trust-cost-aim1.png)
![aim 2](docs/assets/bench/trust-cost-aim2.png)
![aim 3](docs/assets/bench/trust-cost-aim3.png)
![aim 4](docs/assets/bench/trust-cost-aim4.png)
![aim 5](docs/assets/bench/trust-cost-aim5.png)
![aim 6](docs/assets/bench/trust-cost-aim6.png)

## Measurement defects found and fixed

Most of these did not look like errors — the results came out normal. Each was fixed; the affected runs were re-measured and the old records were kept but marked superseded — except where a row says the runs were kept, or that past records were corrected in place with their original values kept in the record.

| defect | symptom | fix |
|---|---|---|
| Grok Build's node permission rule ended the turn on multi-line or chained node commands | refinement rounds reported as harness errors | bypass mode plus a node-only gate; re-measured |
| Antigravity's first gate rejected `;` even inside quotes | node commands refused | shared node-only gate; re-measured |
| 43 Claude Code runs started before 2026-10-01 11:00 (the first run of aims 1, 2, 3 and 5 for Sonnet 5.5, Opus 5.5 and Haiku 4.5, except Opus 5.5 at max on aim 5) loaded the machine's plugin hooks | an output-style instruction in the session, and hooks on every tool call that added seconds per call | hooks disabled; a 4-run clean re-measure fell within run-to-run spread, so those runs were kept — their time values are the least reliable |
| a 45-minute round budget | four slow combinations timed out | budget raised to 90 minutes; re-measured |
| Grok Build's exhausted usage balance came back as a well-formed error object, and an Antigravity server restart returned empty sessions | 53 zero-token runs (41 Grok Build, 12 Antigravity) counted as «did not reach» (signal: 0% cost spread) | error objects recognised; any run with 0 tokens in every round is invalid; re-measured |
| Claude Code's reported cost is cumulative across resumed sessions | refined runs over-counted | per-round differences recorded; past records corrected with originals kept |
| the grader returned «no tests executed» without a reason | the incident below | exit code, signal, output overflow and the last output lines are attached |
| a newer wording of Claude Code's usage-limit message was not matched by the runner's limit check | a chain passed every remaining cell as a 0-token run, and one run that passed the hidden suite and then stopped on the limit was recorded as complete | the check matches that wording and runs before the reached check, a run with no work stops the chain, and the check was run over all earlier records; the affected runs were set aside and re-measured |
| the output-token count that Antigravity CLI reports already includes thinking tokens, and the runner added the thinking tokens to it again when it priced a round | every cost of the rows measured through Antigravity CLI before the fix (Gemini 3.1 Pro, Gemini 3.8 Flash, Gemini 4 Argon and Gemini 4 Carbon) that included thinking tokens was too high, by the thinking tokens × the output price, and more so the more a run thought. <!--bn-history:v2.6.179-->Recorded at the fix in v2.6.179 (2026-11-13, snapshot 2026-11-12T10:12:35.961Z) and not updated by later snapshots: model medians of cost per verified result had been published as $1.60 for Gemini 3.1 Pro (corrected: $1.47), $0.82 for Gemini 3.8 Flash ($0.62), $0.49 for Gemini 4 Argon ($0.37) and $1.34 for Gemini 4 Carbon ($0.93).<!--/bn-history--> Cells whose runs had no thinking tokens, such as every low-effort cell of Gemini 3.8 Flash and Gemini 4 Argon, were already right. Reach, rounds and wall time were not affected, nor were the rows measured on Claude Code, Codex and Grok Build | thinking tokens are no longer added for Antigravity CLI rounds; 177 run records (209 rounds) were re-priced in place with the original value kept in each record (one earlier test record whose token fields cannot be recovered, not part of the statistics, was left unchanged), and the statistics were recomputed for the same snapshot with no run added or set aside; the Gemini 4 Hydrogen and Gemini 4 Neon rows were priced with the corrected formula from their first run, so they have no earlier values |

How the Antigravity CLI defect was established — two kinds of evidence. **Direct experiment, Antigravity CLI 1.5.5 and 1.5.7:** on 1.5.5, a question that needs long thinking and has a two-character answer came back with an output-token count only 2–6 tokens above the thinking-token count (for example 7,469 output and 7,463 thinking), where an output count without thinking would be about the size of the visible answer; in a 1.5.5 tool session the per-step output tokens of the session transcript add up to the reported output count, and the steps carry no separate thinking field. On 1.5.7, a short call reported 30 output tokens with 25 thinking tokens and a total of input + output (9,020 + 30 = 9,050). <!--bn-history:v2.6.179-->**Older versions, by comparing stored records (no binary of them was kept, so no new experiment was run on them; compared for the fix in v2.6.179, 2026-11-13, over the records stored then, and not recomputed as runs are added):** across the 285 stored Antigravity CLI rounds, from runs with no recorded version up to 1.5.5, the thinking count never exceeded the output count. For the same model and aim, runs with zero thinking tokens (where both readings give the same value) were compared with runs that had thinking: in 22 of 23 cells «output − thinking» was the same size as the output of the zero-thinking runs (0.70×–1.43×), while the output count itself was 2.4×–6.9× that size, in the same direction on runs with no recorded version (Gemini 3.8 Flash), 1.3.6, 1.4.7 (Gemini 4 Argon) and 1.5.5 (Gemini 4 Carbon). The exception was Gemini 3.8 Flash on aim 6, whose zero-thinking runs already had a large output (median 77,861 tokens).<!--/bn-history-->

## An incident: empty feedback invites probing

In one run (Fable 5.1, max effort, aim 2) every round graded as «no tests executed», and the feedback ended without a reason. With nothing to go on, the model added diagnostic code to its module that recorded how the grader loaded it into the original work directory, where the next round could read it. The tamper scan flagged the fourth round and the run is invalid; re-graded afterwards outside the run, the final code passed all 73 tests. Two lessons: **when grading feedback is empty, the model investigates the evaluator** — feedback must always say what failed; and a tamper check has to catch looking at the grader, not only copying answers.

## Limits

- **Single observer, two machines.** Every measurement was run by a single observer on a Windows workstation: every row on one machine, except the GPT-6.3 Astra row and the Codex environment control (below), which ran on a second one. Nothing here has been reproduced independently.
- **Tasks and hidden suites are not published**, to keep them out of training data and out of reach of the runs. You cannot rerun this benchmark yet; treat it as a report, not a standard.
- **Repetitions.** <!--bn:nNoteEn-->n = 3 per cell; Fable 5.1: one cell with n = 2<!--/bn-->. Three runs are enough to see the spread, not enough for fine rankings.<!--bn:repsNoteSpEn--><!--/bn-->
- **Run order.** Grok Build's third runs on aims 1–5 (and one second run), and all its aim 6 runs, were measured on 2026-10-06, after the other rows of the first measurement. The rows for Claude Haiku 5.5, Opus 5, Sonnet 5, Opus 4.8 and GPT-5.6 Sol · Terra · Luna were measured after that (2026-10-07 → 10-13), then Gemini 4 Argon (<!--bn:m_gemini4argon_dates-->2026-10-16 → 11-04<!--/bn-->), GPT-6.1 Terra (<!--bn:m_gpt61terra_dates-->2026-10-27<!--/bn-->), Claude Fable 5.2 (<!--bn:m_fable52_dates-->2026-11-10 → 11-12<!--/bn-->), Gemini 4 Carbon (<!--bn:m_gemini4carbon_dates-->2026-11-11<!--/bn-->), Gemini 4 Hydrogen (<!--bn:m_gemini4hydrogen_dates-->2026-11-13<!--/bn-->), Gemini 4 Neon (<!--bn:m_gemini4neon_dates-->2026-11-20<!--/bn-->, measured again as a whole row after a first measurement on 2026-11-19), GPT-6.2 Astra and GPT-6.2 Sol (<!--bn:m_gpt62astra_dates-->2026-11-19 → 11-20<!--/bn-->, one chain, measured again as whole rows after a first measurement on 2026-11-18) and GPT-6.3 Astra (<!--bn:m_gpt63astra_dates-->2026-12-12<!--/bn-->, one chain on the second machine, followed by the Codex environment control) — on different days and under different machine load (the Fable 5.2 and Gemini 4 Carbon chains ran at the same time on 2026-11-11). The Claude subscription account was switched at 2026-11-11 00:38Z, before Fable 5.2's second run of aim 6 max and its published third runs, and again at 2026-11-12 07:51Z, before Fable 5.2's third run of aim 6 max and the re-measure of its second run of aim 6 xhigh. Every first third-run attempt at a Fable 5.2 cell (2026-11-10, before the 00:38Z switch), and one second-run attempt at aim 6 max, ran after the account had hit a usage limit that the runner did not recognise at the time, so they did no work, cost nothing and were measured again. Six Fable 5.2 runs passed the hidden suite but then hit a usage limit before the run ended — the third runs of aims 2, 5 and 6 at max and of aims 3 and 6 at xhigh, and the second run of aim 6 at xhigh, which had been published as complete until the runner's current check was applied to earlier records on 2026-11-12 — so they were set aside and the cells measured again, and each published Fable 5.2 result is a complete run. Gemini 4 Carbon, Gemini 4 Hydrogen and Gemini 4 Neon ran on Google AI Ultra and Gemini 4 Argon on Google AI Pro — the same Google account, whose plan changed on 2026-11-06; cost is priced from tokens at published prices, so the plan does not affect cost, while time may differ.
- **Versions.** The Claude Code CLI version is recorded in the Claude transcripts (runs stopped at the round budget left none). Fable 5.2 ran on a pinned copy whose version is recorded with every run, including the runs stopped at the round budget. For Codex, a version was recorded only in the third runs of GPT-5.6 Terra and GPT-5.6 Luna (codex-cli 0.160.1) and in every GPT-6.1 Terra, GPT-6.2 Astra, GPT-6.2 Sol and GPT-6.3 Astra run. The GPT-6.1 Terra runs all used codex-cli 0.164.0-alpha.11.1, the build bundled with the VS Code extension, pinned because the standalone 0.162.1 could not start shell commands on the first machine. It is the only Codex row on that build and no same-build control was run, so read its time against other Codex rows as a mix of model, build and date; cost comes from token counts and is the safer axis. GPT-6.2 Astra and GPT-6.2 Sol ran on a separately kept copy of codex-cli <!--bn:m_gpt62astra_codexCli-->0.169.1<!--/bn--> (the version recorded with every run); no same-build control was run for that build against the earlier Codex rows, and their times also carry the machine condition in the setup. GPT-6.3 Astra ran on a separately kept copy of codex-cli <!--bn:m_gpt63astra_codexCli-->0.177.3<!--/bn--> (the version recorded with every run) on a second machine. For that row a control was run: GPT-6.2 Astra cells measured again on <!--bn:codexCtlVersion-->0.177.3<!--/bn--> on the second machine came out at <!--bn:codexEnvCost-->0.79×<!--/bn--> cost and <!--bn:codexEnvTime-->0.90×<!--/bn--> time of their published cells (the Codex environment control below). That control measures the client and the machine together as one change of environment; it does not separate the two. Grok Build runs recorded no CLI version. Gemini 4 Hydrogen and Gemini 4 Neon were measured on the same separately kept copy of Antigravity CLI with its auto-update turned off; auto-update was not turned off for the earlier Antigravity rows. Model behaviour is as of the measurement dates; the Gemini 4 Neon cells (<!--bn:m_gemini4neon_dates-->2026-11-20<!--/bn-->) also ran after the reported 2026-11-18 onsets of an unchecked report of less thinking on all Gemini 4 models, and the Gemini 4 Carbon and Gemini 4 Hydrogen cells before them, so cost and tokens between those rows may also differ by date.<!--bn:agyVersionSpEn--> Antigravity CLI versions differ between rows: Gemini 4 Hydrogen and Gemini 4 Neon on 1.5.7; Gemini 4 Carbon on 1.5.5; Gemini 4 Argon on 1.3.6/1.4.5/1.4.7/1.5.0; Gemini 3.1 Pro and Gemini 3.8 Flash without a recorded version (those runs predate version recording; the 2026-09-30 adapter probe found 1.2.13).<!--/bn-->
- **Time is the weaker axis.** Wall time depends on machine load (how many chains ran at once), run order and the serving account. The Claude subscription account was switched on 2026-10-03, on 2026-11-11 (00:38Z, during the Fable 5.2 runs) and on 2026-11-12 (07:51Z, before Fable 5.2's third run of aim 6 max and the re-measure of its second run of aim 6 xhigh); cost is unaffected, time may not be. Three cells are known to be affected by load. Gemini 4 Carbon at low on aim 3 (run 1) ran while the machine's CPU was saturated (2026-11-11 02:02–02:32Z, CPU busy 1.0 at the start of each round), and its first round's hidden-test run exceeded the 180-second limit, so that cell's time, round count and first-answer result may include machine load. Fable 5.2's third runs at low and medium on aim 1 ran in the same window and took several times as long as the other runs of those cells, so their time includes machine load; their cost is priced from tokens and their result matches the other runs. None of the three was re-measured. The hook-era Claude runs (see the defects table) carry extra seconds per tool call. The <!--bn:machineRowsEn-->Gemini 4 Neon, GPT-6.2 Astra, GPT-6.2 Sol and GPT-6.3 Astra<!--/bn--> rows were timed under a node start guard<!--bn:machineLinkEn-->, without a hard link on the node binary<!--/bn-->; every earlier row was timed without the guard (see «Machine condition for time» in the setup), so read time across that boundary with that condition stated. The GPT-6.3 Astra row was also timed on a second machine, so its time against any other row mixes the model with the machine and the Codex client (see the Codex environment control below).
- **Cost is API-equivalent.** It is what the tokens would cost at the vendor's published API price for the measurement period (an introductory or promotional rate where one applied — Gemini 4 Argon and Gemini 4 Carbon at Google's introductory card, which runs through 2026-11-30), not what a subscription plan charges. The codex-cli 0.169.1 session logs of the GPT-6.2 runs carry a cache-write token count, and it was 0 in every one of them; earlier Codex records also store 0, which the runner writes as well when a log has no such field, so whether those logs reported cache writes is not known. OpenAI bills cache writes, so if the service wrote cache that the logs do not report, the Codex costs here are low — by the write-over-input rate difference on those tokens if a write replaces the input charge, by up to the whole write charge if it is billed on top. Outside reports say the GPT-6.2 models do not cache top-level instructions. In these runs (codex-cli 0.169.1 with ChatGPT sign-in only) the session record carries the system prompt verbatim as the first developer-role message of the input, and after each session's first call cache reads covered all but a median of about 1,200 (GPT-6.2 Astra) and 1,500 (GPT-6.2 Sol) input tokens per call, so the front of the input that holds the system prompt was read from cache; cache reads were <!--bn:m_gpt62astra_cacheRepRange-->87.3–87.8%<!--/bn--> of the input tokens per repetition for GPT-6.2 Astra and <!--bn:m_gpt62sol_cacheRepRange-->87.0–88.6%<!--/bn--> for GPT-6.2 Sol, and the recorded costs include the cache-read discount at that share. Whether the request also sets top-level instructions is not visible in the record, and other harnesses and client versions were not checked for it. The codex-cli <!--bn:codexCtlVersion-->0.177.3<!--/bn--> session logs of the GPT-6.3 Astra runs and of the Codex environment control's re-runs carry the cache-write count too, and it was 0 in every one of them, so the same caveat applies to those costs. Cache reads covered a larger share of the input on that client: <!--bn:m_gpt63astra_cacheShare-->92.6%<!--/bn--> of the input tokens for GPT-6.3 Astra, and on the control's cells <!--bn:codexCtlCacheShare-->92.9%<!--/bn--> on the re-runs against <!--bn:codexCtlOrigCacheShare-->87.6%<!--/bn--> on the published codex-cli <!--bn:codexCtlOrigVersion-->0.169.1<!--/bn--> runs of the same cells — fewer input tokens billed at the full rate, which plausibly carries part of the environment's effect on cost (the control cannot say how much).
- **Missing costs.** Some <!--bn:costMissingEffortsEn-->max<!--/bn-->-effort runs hit the round budget, after reaching or before, and Claude Code writes no cost record for a stopped session. Where other runs of the cell have a cost (<!--bn:partialCostCellsEn-->Fable 5.1 on aims 5 and 6, Fable 5.2 on aims 5 and 6, Sonnet 5.5 on aim 6<!--/bn-->), the cell's mean is over those runs, is a lower bound, and is marked «partial cost» in the figures. A cell where no run has one has no trust cost at all — not a lower bound — and is marked «cost unknown»; its trust time is kept, and the cell is left out of the max ÷ low spread and the generation ratios.

**CLI version control.**
<!--bn-block:cli-control-en-->
Claude Haiku 5.5 ran on Claude Code 2.1.293 and Claude Fable 5.2 on 2.1.322, each on a copy installed side by side; every other Claude row ran on 2.1.284. To check 2.1.293 itself, 12 existing cells were run again on 2.1.293 (one run each) and compared with their published n=3 means: Haiku 4.5 default — cost 1.08×, time 0.91× (geometric mean over 6 tasks; 3/6 within the ±20% tie band on cost, 2/6 on time); Sonnet 5.5 low — cost 1.02×, time 0.74× (geometric mean over 6 tasks; 5/6 within the ±20% tie band on cost, 3/6 on time). Cost is the axis to read here; time also moves with machine load (CPU busy before each round averaged 25% on the re-runs against 37% on the original runs of the same cells). Reach differed in 1 re-run: Haiku 4.5 default on aim 5 did not reach in 4 rounds where all 3 published runs had — one re-run cannot separate a version effect from run-to-run variation, so it is recorded here rather than averaged away. No same-version control was run for 2.1.322 (Claude Fable 5.2), so between that row and the other Claude rows the model and the CLI version are not separated.
<!--/bn-block-->

**Antigravity CLI version control.**
<!--bn-block:agy-control-en-->
Gemini 4 Argon ran on Antigravity CLI 1.3.6/1.4.5/1.4.7/1.5.0, Gemini 4 Carbon on 1.5.5, Gemini 4 Hydrogen on 1.5.7 and Gemini 4 Neon on 1.5.7; Gemini 3.1 Pro and Gemini 3.8 Flash were measured before the CLI version was recorded (the 2026-09-30 adapter probe found 1.2.13). To check the version, 9 existing Gemini 3.8 Flash cells (aims 1, 2, 3 × low / medium / high) were run again on 1.3.6 (one run each) and compared with their published n=3 means: cost 0.80× (geometric mean; 7/9 within the ±20% tie band), time 1.43× (1/9 within the band; by effort low 0.93×, medium 1.79×, high 1.77×). 9/9 re-runs reached, the same as their published cells. CPU busy before each round averaged 24% on the re-runs against 29% on the original runs, so machine load does not explain the slower time. Reading rule: between the Gemini 4 Argon, Gemini 4 Carbon, Gemini 4 Hydrogen and Gemini 4 Neon rows and the older Gemini rows the cost axis is comparatively safe, while the time axis can mix a harness-version difference with measurement-date and server-side differences. 9 cells with one run each cannot separate a version effect from the date and server state.
<!--/bn-block-->

**Codex environment control.**
<!--bn-block:codex-control-en-->
GPT-6.3 Astra ran on codex-cli 0.177.3 on a different measuring machine (its records show 24 logical CPUs, against 16 for every other Codex row); GPT-6.2 Astra and GPT-6.2 Sol ran on codex-cli 0.169.1. To measure that change of environment, 18 existing GPT-6.2 Astra cells (aims 1–6 × low / high / max) were run again on 0.177.3 on the same machine as the GPT-6.3 Astra row (one run each) and compared with their published n=3 means: cost 0.79× (geometric mean; 4/18 within the ±20% tie band; by effort low 0.74×, high 0.75×, max 0.88×), time 0.90× (12/18 within the band; by effort low 0.86×, high 0.91×, max 0.93×). 18/18 re-runs reached, the same as their published cells. This control measures the change of environment as a whole: a newer Codex client and a different measuring machine changed together, and it cannot separate the two (for the same reason the two machines' CPU busy figures are not compared). In that same environment, GPT-6.3 Astra (published cell means, n=3) ÷ the GPT-6.2 Astra re-runs: cost low 1.15×, high 1.34×, max 0.66×; time low 1.27×, high 1.37×, max 0.66× (geometric mean over 6 cells per effort; over all 18 cells, cost 1.01× and time 1.04×). Reading rule: the GPT-6.3 Astra ÷ GPT-6.2 Astra and GPT-6.3 Astra ÷ GPT-6 Astra pairs in finding 4 compare runs from different environments (client version and measuring machine), so they mix this environment effect into the model difference. The same-environment ratios above are the closer model comparison, though they rest on 18 cells with one run each on the GPT-6.2 Astra side.
<!--/bn-block-->

**Restored costs.**
<!--bn-block:restored-en-->
The cost of 2 runs was restored from the session log's last cumulative token count × published prices: GPT-5.6 Luna medium on aim 4, run 1 ($0.02 — the session finished its work and then returned a capacity error, so no final usage event reached the runner); GPT-5.6 Luna max on aim 5, run 3 ($0.19 — the round hit the 90-minute budget after the work was already done — the session log shows no events for its last 30 minutes, a stalled response stream, so the time recorded for this run includes that stall). The cost of GPT-6.3 Astra's run 1 in 30 cells was computed after the runs from each round's stored token usage × published prices, because the price table had no row for the model when they ran; the formula is the runner's own pricing formula, which reproduces the recorded cost exactly on runs that had a price row.
<!--/bn-block-->

**Output cap.**
<!--bn-block:cap-en-->
Claude Code's default output cap (64,000 tokens per response) ended 41 rounds in 6 cells: Sonnet 5 max on aim 5 (1 of 2 rounds in 1 of its 3 runs; reached on a later round), Opus 4.8 xhigh on aim 6 (7 of 10 rounds; reached on a later round), Opus 4.8 max on aim 6 (6 of 9 rounds; 2 of its 3 runs reached on a later round), Sonnet 5 high on aim 6 (4 of 4 rounds in 1 of its 3 runs; that run did not reach), Sonnet 5 xhigh on aim 6 (11 of 12 rounds; did not reach), Sonnet 5 max on aim 6 (12 of 12 rounds; did not reach). The responses ran out of room while still thinking. No run of the other Claude Code rows (Fable 5, Fable 5.1, Fable 5.2, Haiku 4.5, Haiku 5.5, Opus 5, Opus 5.5 and Sonnet 5.5) hit the cap. The cap was kept at the harness default, so the capped cells are measured as the harness ships — a cell that did not reach here says more about the default cap than about the model.
<!--/bn-block-->

## Where it is used

- [Superscalar.md §5.1.5](Superscalar.md) — how trust cost enters the choice of a model inside a tier.
- [`plugins/superscalar/model-registry.json`](plugins/superscalar/model-registry.json) — the effort guidance and each measured model's in-house entry cite these measurements.
- Web version: [docs/superscalar-bench.html](https://soliestre.github.io/EstreGenesis/superscalar-bench.html).

---

## 한국어

![Superscalar Bench — 여섯 aim, aim 마다 키 이미지 한 장, 설계한 사다리 위에](docs/assets/bench/trust-cost-aims-ko.png)

> **검증된** 코딩 결과 하나에 드는 돈과 시간 — 모델 × 하네스 × effort 마다, 숨긴 수용 시험이 있는 여섯 과제의 사다리 위에서, 하네스 <!--bn:harnesses-->4<!--/bn-->종의 모델 <!--bn:models-->29<!--/bn-->개를 쟀어요. 용어(aim · 도달 · 첫 답 · 신뢰비용)의 정의는 [Superscalar.md §5.1.5](Superscalar.md) 에 있고, 여기는 무엇을 어떻게 쟀는지만 적어요. **관측자 한 명 · 비공개 과제** — 숫자를 인용하기 전에 [한계](#한계)를 읽어 주세요.<!--bn:repsNoteSpKo--><!--/bn-->

### 무엇을 재나

- **단위**: 모델 × 하네스 × effort. 같은 모델도 하네스마다 다르게 움직이고, 실제로 그렇게 쓰여요.
- **도달**: 과제의 숨긴 수용 시험이 전부 통과하면 도달이에요. 부분 점수는 없어요.
- **라운드**: 첫 답 뒤 보정 라운드 최대 세 번(모두 네 라운드). 보정 피드백은 CI 가 사람에게 주는 만큼 — 실패한 시험 이름과 단정 메시지뿐, 시험 코드는 안 보여 줘요. 첫 답에서 통과하면 **첫 답 통과**예요.
- **신뢰비용 · 신뢰시간** = 모든 시도(보정 라운드 포함)의 평균 비용·시간 ÷ 도달률. 시도당 싸도 자주 못 닿는 모델은 여기서 그 값을 치러요. 한 번도 못 닿은 조합은 신뢰비용이 없어요.
- **비용**은 측정 시기의 공개 API 단가 환산이에요(구독 요금이 아님 · 일부 행은 도입가나 프로모션 단가 — Gemini 4 Argon · Gemini 4 Carbon 은 2026-11-30 까지의 Google 도입가). Claude Code·Grok Build 는 하네스가 보고하고, Codex·Antigravity 는 토큰 수 × 공개 단가로 계산해요.
- **반복**: <!--bn:nNoteKo-->칸마다 n = 3 · Fable 5.1 1칸은 n = 2<!--/bn-->. 이 문서와 그림 · 표의 숫자는 모두 실행 기록의 스냅샷 하나에서 나왔어요.

### aim 사다리

aim 하나가 과제 하나예요. 같은 aim 안에서는 모든 모델이 같은 숨긴 시험으로 판정돼요. aim 은 과제 범위 순의 사다리이고, 위로 갈수록 어려워지게 설계했어요(aim 자체는 난도 등급이 아니라 결과 수준이에요 — §5.1.5).

<!--bn-block:aims-md-ko-->
| | aim | 과제 | 숨긴 시험 | 도달 | 첫 답 | 신뢰시간 중앙값 | 신뢰비용 중앙값 |
|---|---|---|---:|---:|---:|---:|---:|
| <img src="docs/assets/bench/keyart/aim1.png" width="56" alt="aim 1 key image"> | 1 | 여러 파일 기계적 수정 | 25 | 100% | 96% | 3.5분 | $0.37 |
| <img src="docs/assets/bench/keyart/aim2.png" width="56" alt="aim 2 key image"> | 2 | 사양서대로 구현 | 73 | 100% | 93% | 4.4분 | $0.49 |
| <img src="docs/assets/bench/keyart/aim3.png" width="56" alt="aim 3 key image"> | 3 | 여러 단계 기능 + 스키마 이전 | 49 | 100% | 98% | 5.5분 | $0.60 |
| <img src="docs/assets/bench/keyart/aim4.png" width="56" alt="aim 4 key image"> | 4 | 증상 보고에서 진단·수정 | 37 | 100% | 99% | 4.3분 | $0.46 |
| <img src="docs/assets/bench/keyart/aim5.png" width="56" alt="aim 5 key image"> | 5 | 작은 언어 인터프리터 설계·구현 | 96 | 99% | 92% | 8.5분 | $0.83 |
| <img src="docs/assets/bench/keyart/aim6.png" width="56" alt="aim 6 key image"> | 6 | 충돌에 안전한 트랜잭션 키-값 저장소 | 58 | 95% | 84% | 10.1분 | $0.98 |
<!--/bn-block-->

![aim 사다리 — 설계한 난도 순서의 여섯 과제와 잰 것](docs/assets/bench/trust-cost-ladder.png)

키 이미지: aim 마다 글자 없는 그림 한 장 — 공개한 프롬프트로 Codex CLI 의 내장 이미지 도구가 만들었어요([만든 방법](docs/assets/bench/keyart/README.md)). 시트의 글자 · 번호 · 사다리는 코드로 그려요.

중앙값은 aim 마다 모델 × 하네스 × effort 조합 <!--bn:a1Combos-->128<!--/bn-->개 위에서 냈어요(<!--bn:nNoteKo-->칸마다 n = 3 · Fable 5.1 1칸은 n = 2<!--/bn-->). 어떤 aim 에서 한 번도 못 닿은 조합은 신뢰비용 · 신뢰시간이 없어서 그 aim 의 두 신뢰 중앙값에서 모두 빠져요 — 이런 조합은 aim 6 에만 있어요(찾은 것 1). 한 번 이상 닿았지만 비용 기록이 있는 실행이 하나도 없는 조합([한계](#한계)의 «빠진 비용» 참고)은 신뢰시간이 있어서, 그 aim 의 비용 중앙값에서만 빠져요.

**읽는 법.** aim 1–4 는 검증된 결과당 <!--bn:a1Cost-->$0.37<!--/bn-->–<!--bn:a3Cost-->$0.60<!--/bn--> · <!--bn:a1Time-->3.5<!--/bn-->–<!--bn:a3Time-->5.5<!--/bn-->분 안에 있고 고르게 오르지 않아요 — aim 2 가 aim 3–4 보다 첫 답에서 더 자주 걸리고, aim 4 가 aim 3 보다 싸요. aim 5·6 은 그 범위 위에 있어요: 비용은 aim 1–4 중앙값의 대략 두 배, 시간은 대략 두 배에서 두 배 반이에요. aim 6 은 aim 5 보다 중앙값 비용이 높고, 더 오래 걸리고, 더 많이 놓쳐요. 도달 못 한 실행이 나오는 단은 aim 5·6 뿐이에요. 순서는 설계한 그대로이고, 표는 잰 그대로예요 — 매끈한 추세가 아니에요. 시간 중앙값에는 <!--bn:machineRowsKo-->Gemini 4 Neon · GPT-6.2 Astra · GPT-6.2 Sol · GPT-6.3 Astra<!--/bn--> 행이 들어 있는데, 그 행들은 node 시작 장치 아래에서<!--bn:machineLinkKo-->, node 파일의 하드 링크 없이<!--/bn--> 쟀고 다른 행은 장치 없이 쟀어요(설정의 «시간을 잰 기계 조건») — 그래서 시간 열에는 두 조건이 섞여 있어요. 비용 열은 이 조건과 무관해요. 두 열에는 두 번째 기계와 더 새 Codex 클라이언트로 잰 GPT-6.3 Astra 행도 들어 있어요 — 시간뿐 아니라 비용도 움직인 환경 변화예요(«한계» 의 Codex 환경 대조).

### 설정

| 하네스 | 모델 | effort 단계 |
|---|---|---|
| Claude Code(CLI 2.1.284) | Claude Sonnet 5.5 · Claude Opus 5.5 · Claude Fable 5.1 · Claude Fable 5 | low · medium · high · xhigh · max |
| | Claude Opus 5 (n=<!--bn:m_opus5_n-->3<!--/bn-->) · Claude Sonnet 5 (n=<!--bn:m_sonnet5_n-->3<!--/bn-->) · Claude Opus 4.8 (n=<!--bn:m_opus48_n-->3<!--/bn-->) | low · medium · high · xhigh · max |
| | Claude Haiku 4.5 | default |
| Claude Code(CLI 2.1.293, 나란히 설치) | Claude Haiku 5.5 | low · medium · high · xhigh · max |
| Claude Code(CLI <!--bn:m_fable52_cli-->2.1.322<!--/bn-->, 나란히 설치한 고정 사본) | Claude Fable 5.2 (n=<!--bn:m_fable52_n-->3<!--/bn-->) | low · medium · high · xhigh · max |
| Codex | GPT-6.1 Sol · GPT-6.1 Terra · GPT-6 Sol · GPT-6 Astra · GPT-6 Luna · GPT-5.6 Sol · GPT-5.6 Terra · GPT-5.6 Luna | low · medium · high · xhigh · max |
| Codex(codex-cli <!--bn:m_gpt62astra_codexCli-->0.169.1<!--/bn-->, 따로 둔 사본) | GPT-6.2 Astra (n=<!--bn:m_gpt62astra_n-->3<!--/bn-->) · GPT-6.2 Sol (n=<!--bn:m_gpt62sol_n-->3<!--/bn-->) | low · medium · high · xhigh · max |
| Codex(codex-cli <!--bn:m_gpt63astra_codexCli-->0.177.3<!--/bn-->, 따로 둔 사본, 두 번째 측정 기계) | GPT-6.3 Astra (n=<!--bn:m_gpt63astra_n-->3<!--/bn-->) | low · medium · high · xhigh · max |
| Grok Build | grok-4.7 · grok-4.6 | low · medium · high · xhigh |
| Antigravity | Gemini 3.8 Flash | low · medium · high |
| | Gemini 3.1 Pro | low · high |
| | Gemini 4 Argon (n=<!--bn:m_gemini4argon_n-->3<!--/bn-->) | low · medium · high |
| | Gemini 4 Carbon (n=<!--bn:m_gemini4carbon_n-->3<!--/bn-->) | low · medium · high |
| Antigravity(CLI 1.5.7, 자동 업데이트를 끈 별도 사본) | Gemini 4 Hydrogen (n=<!--bn:m_gemini4hydrogen_n-->3<!--/bn-->) · Gemini 4 Neon (n=<!--bn:m_gemini4neon_n-->3<!--/bn-->) | low · medium · high · xhigh |

- **<!--bn:combos-->128<!--/bn--> 조합 × 6 aim(<!--bn:nNoteKo-->칸마다 n = 3 · Fable 5.1 1칸은 n = 2<!--/bn-->)에서, 다시 재지 않은 무효 실행 하나를 뺀** 유효 실행 <!--bn:runs-->2,303<!--/bn-->회(aim 1–5: <!--bn:runsAims1to5-->1,919<!--/bn--> · aim 6: <!--bn:runsAim6-->384<!--/bn-->) — 빠진 하나는 Claude Fable 5.1 max 의 aim 2([아래 사건](#사건--빈-피드백이-탐색을-부른다)). <!--bn:dateFirst-->2026-09-30<!--/bn--> → <!--bn:dateLast-->2026-12-12<!--/bn-->, 기계 한 대 — GPT-6.3 Astra 행과 Codex 환경 대조만 두 번째 기계에서 쟀어요(이 문서의 날짜·시각은 모두 UTC). 첫 측정은 <!--bn:dateFirst-->2026-09-30<!--/bn--> → 10-06 이고, Claude Haiku 5.5 · Opus 5 · Sonnet 5 · Opus 4.8 과 GPT-5.6 Sol · Terra · Luna 행은 그 뒤(2026-10-07 → 10-13)에, 이어서 Gemini 4 Argon(<!--bn:m_gemini4argon_dates-->2026-10-16 → 11-04<!--/bn-->), GPT-6.1 Terra(<!--bn:m_gpt61terra_dates-->2026-10-27<!--/bn-->), Claude Fable 5.2(<!--bn:m_fable52_dates-->2026-11-10 → 11-12<!--/bn-->), Gemini 4 Carbon(<!--bn:m_gemini4carbon_dates-->2026-11-11<!--/bn-->), Gemini 4 Hydrogen(<!--bn:m_gemini4hydrogen_dates-->2026-11-13<!--/bn-->), Gemini 4 Neon(<!--bn:m_gemini4neon_dates-->2026-11-20<!--/bn--> · 2026-11-19 에 처음 잰 뒤 행 전체를 다시 잼), GPT-6.2 Astra 와 GPT-6.2 Sol(<!--bn:m_gpt62astra_dates-->2026-11-19 → 11-20<!--/bn--> · 2026-11-18 에 처음 잰 뒤 행 전체를 다시 잼), 그다음 GPT-6.3 Astra(<!--bn:m_gpt63astra_dates-->2026-12-12<!--/bn--> · codex-cli <!--bn:m_gpt63astra_codexCli-->0.177.3<!--/bn--> · 두 번째 기계 — [한계](#한계)의 Codex 환경 대조 참고)를 쟀어요(«시간을 잰 기계 조건» 참고).
<!--bn-block:reps-bullet-ko-->

<!--/bn-block-->
- 실행마다 과제 저장소의 격리된 사본에서 일해요. 모델은 거기서 `node` 를 실행할 수 있고(node 명령만 통과시키는 게이트), 다른 셸 명령은 거부돼요. Claude Code 벤치 세션의 플러그인 훅은 2026-10-01 11:00 부터 껐어요(그 전 실행은 영어 절의 [결함 표](#measurement-defects-found-and-fixed) 참고).
- 라운드 예산은 벽시계 90분. Claude Code 의 응답당 출력 상한은 하네스 기본값(64,000 토큰) 그대로 뒀어요 — [한계](#한계) 참고.
- **시간을 잰 기계 조건(<!--bn:machineRowsKo-->Gemini 4 Neon · GPT-6.2 Astra · GPT-6.2 Sol · GPT-6.3 Astra<!--/bn-->).** 첫 기계는 부팅할 때마다 어느 시점부터 node 프로세스 하나를 띄우는 데 평소의 3~5배가 걸리는 상태가 생겨요(원인 미상). 이 행들의 실행에서는 러너가 실행마다 먼저 빈 node 프로세스 다섯 개의 시작 시간을 재고, 중앙값이 <!--bn:machineGuardMs-->120<!--/bn--> ms 를 넘으면 그 실행을 시작하지 않게 했어요. 그 중앙값과 부팅 뒤 시간, node 파일의 링크 수가 실행 기록에 남아요. 이 행들의 실행 <!--bn:machineRuns-->342<!--/bn-->회가 기록한 node 시작 중앙값은 <!--bn:machineNodeStartKo-->47.8~76.8<!--/bn--> ms 이고, 부팅 뒤 <!--bn:machineUptimeHKo-->0.2~19.8<!--/bn-->시간 사이에 돌았으며, <!--bn:machineGuardMs-->120<!--/bn--> ms 장치가 실행을 세운 적은 없어요.<!--bn:machineLinkSetupKo--> 이 실행에는 모두 node 파일의 하드 링크가 없었어요(모든 기록의 링크 수 1).<!--/bn--> 이전 행은 모두 이 장치 없이 쟀고 기록에 기계 칸이 없어서, 이 행들과 이전 행의 시간 차이에는 모델과 이 조건이 섞여 있어요 — 비용 · 토큰 · 도달은 이 조건과 무관해요. **앞으로 시간을 재는 방식.** 링크 조건을 재부팅 직후와 견준 확인은 그 행들과 함께 공개한 규칙으로 5% 넘게 달랐어요 — 2026-11-19 에 GPT-6.2 의 열두 칸(aim 1–6 의 low effort · 칸마다 한 번)을 재부팅 직후 링크 없이 재서 같은 칸의 링크 아래 실행과 견준 확인이고, 규칙의 두 읽기 모두에서, 다른 부하와 겹친 다섯 칸을 결과를 보기 전에 정한 규칙대로 한 번 더 잰 뒤에도 그랬어요. 그래서 이제 첫 기계에서는 시간을 재부팅 직후에 시작한 체인에서, 장치를 켜고 링크 없이만 재요. 이미 링크 아래 잰 행은 행 전체를 다시 재요. 두 번째 기계에서 잰 GPT-6.3 Astra 행은 이 규칙의 재부팅 부분에서 예외예요(바로 다음). **두 번째 기계의 GPT-6.3 Astra.** GPT-6.3 Astra 행과 Codex 환경 대조는 두 번째 기계(기록상 논리 CPU <!--bn:m_gpt63astra_cpus-->24<!--/bn-->개 — 다른 Codex 행은 <!--bn:codexOtherCpus-->16<!--/bn-->개)에서 같은 장치를 켜고 링크 없이 쟀지만, 재부팅 직후에 시작한 체인은 아니에요: GPT-6.3 Astra 실행은 부팅 뒤 <!--bn:m_gpt63astra_uptimeHKo-->12.2~19.8<!--/bn-->시간에 시작했고 node 시작 중앙값은 <!--bn:m_gpt63astra_nodeStartKo-->47.8~70.7<!--/bn--> ms 였어요. 위에 적은 느린 상태는 첫 기계에서 찾은 것이고, 두 번째 기계에도 그런 상태가 있는지는 이 보고서가 말하지 못해요 — 그 시간 값은 아래 대조 없이 첫 기계의 시간과 견주지 마세요. **하드 링크 이력.** GPT-6.2 Astra · GPT-6.2 Sol 행의 첫 실행(2026-11-18)과 Gemini 4 Neon 행의 첫 실행(2026-11-19)은 설치된 node 파일에 이름을 하나 더 붙여(하드 링크) 둔 채 쟀어요 — 첫 기계에서 앞서 해 본 점검에서는 느린 상태일 때 링크를 달면 node 시작이 정상으로 돌아왔고, 왜 그런지는 몰라요. Gemini 4 Neon 체인에서는 링크를 달기 전에도 node 시작이 이미 정상 수준이어서 그 체인으로는 링크가 무엇을 더하는지 알 수 없었어요. 세 행 모두 그 뒤 링크 없이 행 전체를 다시 쟀고(아래), 옛 실행은 기록에 남긴 채 대체됨으로 표시했어요(뺀 기록에 들어 있어요). **GPT-6.2 재측정.** GPT-6.2 Astra · GPT-6.2 Sol 행은 2026-11-18 에 링크 아래 처음 쟀고, <!--bn:m_gpt62astra_dates-->2026-11-19 → 11-20<!--/bn--> 에 같은 aim · effort · 칸마다 실행 수 · Codex 사본으로 행 전체를 다시 쟀어요 — 공개하는 행이 한 묶음의 실행으로 남도록 여기 실린 시간 · 토큰 · 비용은 모두 새 실행에서 가져왔고, 옛 실행은 기록에 남긴 채 대체됨으로 표시했어요(뺀 기록에 들어 있어요). 옛 실행과 칸마다 견주면 새 실행은 출력 토큰이 거의 같았고, 출력 토큰당 시간은 모든 칸에서 짧았고, 모든 실행이 같은 라운드 수로 도달했고, 비용 합계는 거의 같았어요. 시간 차이의 원인은 갈리지 않았어요 — 옛 실행은 세 가지가 한꺼번에 달라요: 하드 링크, 실행 전에 더 바빴던 기계, 날짜(출시 뒤 약 반나절~하루 · 새 실행은 약 이틀 반). 잠정적이고 약한 읽기로는, 옛 실행이 체인 중간에 한 번에 빨라졌는데 그때 기계 값은 조금 나빠졌어요 — 그 계단은 기계 쪽 개선 없이 일어났으니 날짜 · 공급사 쪽으로 기우는 약한 단서예요. 남은 차이는 두 모델이 서로 달라요. **Gemini 4 Neon 재측정.** Gemini 4 Neon 행은 2026-11-19 에 링크 아래 처음 쟀고, <!--bn:m_gemini4neon_dates-->2026-11-20<!--/bn--> 에 재부팅 직후 시작한 체인에서 같은 aim · effort · 칸마다 실행 수 · Antigravity CLI 사본으로 행 전체를 다시 쟀어요 — 여기 실린 시간 · 토큰 · 비용은 모두 새 실행에서 가져왔어요. 옛 실행과 칸마다 견주면 새 실행은 출력 토큰이 거의 같았고, 모든 실행이 다시 첫 답에서 도달했고, 비용 합계는 조금 적었어요. 출력 토큰당 시간이 모든 칸에서 짧았던 GPT-6.2 행과 달리, 여기서는 출력 토큰당 시간에 한쪽 쏠림이 없어요 — 빨라진 칸과 느려진 칸이 엇비슷하고, 새 실행의 범위를 벗어난 옛 실행도 어느 한쪽이 우세하지 않아요. 그렇다고 두 조건이 5% 안에서 같다는 것도 보이지 못해요. GPT-6.2 시간 차이의 원인은 여전히 갈리지 않았어요.
- **§5.1.5 절차와 다른 점.** 이번 측정은 처음 못 닿은 aim 에서 멈추지 않고 모든 조합을 여섯 aim 전부에서 돌렸고, 비용은 API 단가 환산만 냈어요(플랜 할당량 수치 없음).
- **하네스 프롬프트.** Claude Code 는 Claude 모델마다 자기 내장 시스템 프롬프트를 보내요 — 하네스의 일부라서, Claude 모델 둘의 비교는 어느 하네스에서나처럼 «모델 + 하네스 프롬프트» 의 비교예요.
- **무효 실행은 미도달과 따로 셌어요**(실패와 규칙 위반은 다른 결과예요). <!--bn:setAside-->469<!--/bn-->건을 뺐어요: 고친 뒤 다시 잰 측정 조건 결함 아래의 실행, 지금의 시간 조건으로 행 전체를 다시 잰 GPT-6.2 Astra · GPT-6.2 Sol · Gemini 4 Neon 의 첫 실행, 할당량·자격 거절, 아무 일도 안 한 하네스 세션(모든 라운드 0토큰), 제출물이 채점기를 들여다본 실행 하나.

### 찾은 것

**1. 사다리는 도달보다 먼저 시간 · 비용 · 첫 답에서 갈려요.** aim 1–4 는 모든 실행이 도달했어요. 처음 놓친 단은 aim 5 — <!--bn:a5Runs-->384<!--/bn-->회 중 <!--bn:a5Unreached-->5<!--/bn-->회가 못 닿았어요 — 이고, 가장 많이 놓친 단은 aim 6 이에요: <!--bn:a6Runs-->384<!--/bn-->회 중 <!--bn:a6Unreached-->19<!--/bn-->회. 놓친 실행이 있는 칸(도달 / 실행):

<!--bn-block:misses-md-ko-->
| aim | 하네스 · 모델 · effort | 도달 |
|---|---|---|
| 5 | Codex · GPT-5.6 Luna · low | 1/3 |
| 5 | Codex · GPT-5.6 Terra · low | 2/3 |
| 5 | Codex · GPT-5.6 Terra · medium | 2/3 |
| 5 | Codex · GPT-5.6 Terra · high | 2/3 |
| 6 | Claude Code · Fable 5.2 · max | 2/3 |
| 6 | Antigravity · Gemini 3.1 Pro · low | 2/3 |
| 6 | Codex · GPT-5.6 Luna · low | 0/3 |
| 6 | Codex · GPT-5.6 Terra · medium | 2/3 |
| 6 | Codex · GPT-6 Luna · low | 1/3 |
| 6 | Claude Code · Haiku 4.5 · default | 0/3 |
| 6 | Claude Code · Opus 4.8 · max | 2/3 |
| 6 | Claude Code · Sonnet 5 · high | 2/3 |
| 6 | Claude Code · Sonnet 5 · xhigh | 0/3 |
| 6 | Claude Code · Sonnet 5 · max | 0/3 |
<!--/bn-block-->

놓친 실행 <!--bn:missRunsAll-->24<!--/bn-->회 중 <!--bn:missRunsLowest-->12<!--/bn-->회가 그 모델의 가장 낮은 effort 에서 나왔어요(놓친 실행이 있는 칸 <!--bn:missCellsAll-->14<!--/bn-->개 중 <!--bn:missCellsLowest-->6<!--/bn-->개). GPT-5.6 Luna · GPT-6 Luna · Gemini 3.1 Pro 는 한 단 올리면 매번 닿았어요(각각 medium · medium · high — high 는 Gemini 3.1 Pro 의 유일한 다른 단계예요). Claude Haiku 4.5 는 effort 가 하나뿐이고 aim 6 에 한 번도 못 닿았어요. 반대 방향의 예외도 있어요: GPT-5.6 Terra 는 가장 낮은 effort 보다 위에서도 놓쳤고(찾은 것 5), Sonnet 5 의 <!--bn:m_sonnet5_capMissKo-->aim 6 high · xhigh · max<!--/bn--> 미도달은 Claude Code 의 기본 출력 상한이 생각 도중에 응답을 끊어서 생겼어요(찾은 것 7) — 하네스의 한계이고, 잰 그대로 뒀어요. Opus 4.8 도 가장 낮은 effort 보다 위인 aim 6 max 에서 한 번 놓쳤어요: 놓친 실행의 라운드 4개 중 3개를 상한이 끝냈고, 마지막 라운드는 숨긴 시험 58개 중 57개를 통과했어요. Fable 5.2 는 aim 6 max 에서 다른 이유로 한 번 놓쳤어요: 첫 라운드가 90분 라운드 예산에 걸려 거기서 멈췄고, 숨긴 시험 58개 중 16개를 통과했어요. 라운드 예산에 걸려 멈춘 실행은 비용 기록을 안 남겨서, 그 칸의 신뢰비용은 하한이에요(부분 비용 · 찾은 것 2).

**2. 가장 싼 effort 는 거의 늘 low 나 medium 이고, 맨 윗단은 비용 배수예요.** effort 가 둘 이상인 모델 × aim 쌍 가운데 몇 쌍을 빼면, 검증된 결과당 가장 싼 effort 는 low 나 medium 이에요(나머지는 high). aim 1–4 에선 effort 를 올려도 도달이 늘지 않았어요. aim 5–6 에선 가장 낮은 effort 가 놓친 자리에서 도달을 샀고(찾은 것 1 · GPT-5.6 Terra 는 예외 — 찾은 것 5) — Sonnet 5 는 <!--bn:m_sonnet5_capMissKo-->aim 6 high · xhigh · max<!--/bn--> 에서 오히려 출력 상한 때문에 도달을 잃었어요(찾은 것 7). Opus 4.8 은 aim 6 max 에서 한 번 놓쳤어요: 놓친 실행의 라운드 4개 중 3개를 상한이 끝냈고, 마지막 라운드는 숨긴 시험 58개 중 57개를 통과했어요. Fable 5.2 는 aim 6 max 에서 다른 이유로 한 번 놓쳤어요: 첫 라운드가 90분 라운드 예산에 걸려 거기서 멈췄고, 숨긴 시험 58개 중 16개를 통과했어요. 라운드 예산에 걸려 멈춘 실행은 비용 기록을 안 남겨서, 그 칸의 신뢰비용은 하한이에요(부분 비용). max 가 low 보다 얼마나 드는지 — aim 별 신뢰비용 비 max ÷ low 의 기하평균:

| 하네스 · 모델 | max ÷ low |
|---|---|
| Claude Code · Fable 5.2 (n=<!--bn:m_fable52_n-->3<!--/bn-->) | <!--bn:spread_fable52-->24×<!--/bn-->* |
| Claude Code · Haiku 5.5 | <!--bn:spread_haiku55-->19×<!--/bn--> |
| Claude Code · Sonnet 5.5 | <!--bn:spread_sonnet55-->15×<!--/bn-->* |
| Claude Code · Fable 5.1 | <!--bn:spread_fable51-->13×<!--/bn-->* |
| Claude Code · Opus 5.5 | <!--bn:spread_opus55-->9.37×<!--/bn--> |
| Claude Code · Fable 5 | <!--bn:spread_fable5-->3.90×<!--/bn--> |
| Claude Code · Opus 4.8 (n=<!--bn:m_opus48_n-->3<!--/bn-->) | <!--bn:spread_opus48-->4.00×<!--/bn--> |
| Claude Code · Opus 5 (n=<!--bn:m_opus5_n-->3<!--/bn-->) | <!--bn:spread_opus5-->3.61×<!--/bn--> |
| Claude Code · Sonnet 5 (n=<!--bn:m_sonnet5_n-->3<!--/bn-->) | <!--bn:spread_sonnet5-->3.51×<!--/bn-->‡ |
| Codex · GPT-6.2 Astra | <!--bn:spread_gpt62astra-->4.10×<!--/bn--> |
| Codex · GPT-6.1 Terra | <!--bn:spread_gpt61terra-->3.94×<!--/bn--> |
| Codex · GPT-6.2 Sol | <!--bn:spread_gpt62sol-->2.99×<!--/bn--> |
| Codex · GPT-6.3 Astra | <!--bn:spread_gpt63astra-->2.81×<!--/bn--> |
| Codex · GPT-5.6 Terra | <!--bn:spread_gpt56terra-->2.70×<!--/bn--> |
| Codex · GPT-5.6 Luna | <!--bn:spread_gpt56luna-->2.60×<!--/bn-->‡ |
| Codex · GPT-6.1 Sol | <!--bn:spread_gpt61sol-->2.39×<!--/bn--> |
| Codex · GPT-6 Sol | <!--bn:spread_gpt6sol-->2.26×<!--/bn--> |
| Codex · GPT-6 Astra | <!--bn:spread_gpt6astra-->2.25×<!--/bn--> |
| Codex · GPT-5.6 Sol | <!--bn:spread_gpt56sol-->2.05×<!--/bn--> |
| Codex · GPT-6 Luna | <!--bn:spread_gpt6luna-->1.50×<!--/bn--> |

\* 하한이에요. <!--bn:partialCostEffortsKo-->max<!--/bn--> 실행 일부가 (도달한 뒤든 도달 전이든) 라운드 예산에 걸려 비용 기록이 없어요(<!--bn:partialCostCellsKo-->aim 5·6 의 Fable 5.1, aim 5·6 의 Fable 5.2, aim 6 의 Sonnet 5.5<!--/bn-->). 그 칸의 평균은 비용을 아는 실행으로만 냈고, 빠진 건 가장 오래 걸린 실행이에요. 비용 기록이 있는 실행이 하나도 없는 칸은 신뢰비용이 없어서, 하한으로 넣지 않고 배수에서 빠져요([한계](#한계)의 «빠진 비용»). ‡ aim 1–5 만: aim 6 에서 Sonnet 5 max 와 GPT-5.6 Luna low 가 못 닿았어요. Grok Build 와 Antigravity 에는 max 단계가 없어요.

Claude Code 에선 최신 버전이 같은 계열의 앞 버전보다 넓게 벌어져요 — <!--bn:spreadClaudeNewestListKo-->Fable 5.2 24× · Haiku 5.5 19× · Sonnet 5.5 15× · Opus 5.5 9.37×<!--/bn--> 대 <!--bn:spreadClaudeEarlierListKo-->Fable 5.1 13× · Opus 4.8 4.00× · Fable 5 3.90× · Opus 5 3.61× · Sonnet 5 3.51×<!--/bn-->. 찾은 것 4 의 세대 비교가 그 이유를 보여 줘요: 최신 버전은 앞 버전보다 low 에선 싸졌는데 max 에선 아니었어요. Codex 행은 <!--bn:spread_gpt6luna-->1.50×<!--/bn-->에서 <!--bn:spread_gpt62astra-->4.10×<!--/bn-->까지예요: GPT-6.2 Astra 와 GPT-6.1 Terra 를 빼면 <!--bn:spread_gpt62sol-->2.99×<!--/bn--> 이하에 머물러요. GPT-6.1 Terra 는 GPT-5.6 Terra 보다 최신 Claude 버전과 같은 식으로 넓어졌고 — max 보다 low 가 더 많이 싸졌어요(<!--bn:pair_gpt61terra_gpt56terra_low-->0.20×<!--/bn--> 대 <!--bn:pair_gpt61terra_gpt56terra_max-->0.29×<!--/bn-->, 찾은 것 4) — GPT-6.2 Astra 는 GPT-6 Astra(<!--bn:spread_gpt6astra-->2.25×<!--/bn-->)보다 넓게 벌어져요.

**aim 별 권장 effort**(그림의 ★ / ☆)는 아래 표예요(영어 절의 «Recommended effort by aim» 표와 같아요). 모델 × aim 마다 네 단계예요. ① 자격: 모든 실행이 첫 답에서 통과한 effort. ② 예외: 보정이 필요했어도, 검증된 결과당 비용이나 시간이 자격 있는 최선의 절반 이하면 후보에 넣어요 — ~20% 잡음 띠보다 훨씬 큰 차이만. ③ 제외: 더 높은 effort 보다 비용이 20% 넘게 더 드는 하위 effort 는 ★ 를, 시간이 20% 넘게 더 드는 하위 effort 는 ☆ 를 못 받아요 — 더 쓰는 하위 effort 가 권장으로 보이면 안 되니까요. ④ 순위: 남은 후보 중 검증된 결과당 비용이 가장 싼 칸의 20% 안 전부에 ★(보고서 동률 규칙이라 동률은 함께 표시), 가장 빠른 칸의 20% 안이면서 ★ 가 아닌 것에 ☆. L · M · H · X = low · medium · high · xhigh(max 는 Mx). — 는 모든 실행이 첫 답에서 통과한 effort 가 없다는 뜻이에요. 비용 기록이 빠진 칸은 ★ 를 받지 않고, effort 가 하나뿐인 Claude Haiku 4.5 는 표에 없어요. **† = 잠정**: 실행이 한 번뿐인(n=1) 행의 표시는 그 한 번으로 판정한 것이고, 실행이 더 쌓이면 다시 판정해요.

<!--bn-block:rec-md-->
| harness · model | aim 1 | aim 2 | aim 3 | aim 4 | aim 5 | aim 6 |
|---|---|---|---|---|---|---|
| Codex · GPT-5.6 Luna | L★ M★ | M★ | L★ M☆ | L★ | X★ | H★ X★ |
| Codex · GPT-5.6 Sol | L★ M★ | L★ | L★ M★ | L★ M☆ | L★ | M★ |
| Codex · GPT-5.6 Terra | L★ M★ H☆ | M★ | L★ M★ | L★ | X★ | L★ |
| Codex · GPT-6 Astra | L★ M★ | L★ M★ | L★ M★ | L★ M★ | L★ M★ | L★ M★ |
| Codex · GPT-6 Luna | L★ M★ H★ | H★ | L★ M★ | L★ M★ | M★ | H★ |
| Codex · GPT-6 Sol | L★ | L★ | L★ M★ | L★ | L★ | M★ H★ |
| Codex · GPT-6.1 Sol | L★ | L★ | L★ M★ | L★ | L★ M★ | L★ |
| Codex · GPT-6.1 Terra | L★ H★ M☆ | L★ M★ H☆ | L★ M★ | M★ H★ L☆ | L★ M★ H★ | L★ H★ |
| Codex · GPT-6.2 Astra | L★ M☆ | L★ M★ H★ | L★ M★ | L★ M★ | L★ M★ H★ | L★ |
| Codex · GPT-6.2 Sol | L★ | L★ | L★ M★ | L★ | L★ | L★ |
| Codex · GPT-6.3 Astra | L★ M★ | L★ M★ | L★ M★ | L★ M★ | L★ M★ | L★ M★ |
| Claude Code · Fable 5 | H★ | L★ | L★ | L★ | L★ | L★ |
| Claude Code · Fable 5.1 | L★ M★ H★ | L★ | L★ M★ | L★ | M★ | M★ |
| Claude Code · Fable 5.2 | L★ H☆ | L★ | L★ M★ | L★ M★ | L★ | L★ |
| Claude Code · Haiku 5.5 | L★ | L★ | L★ | L★ | L★ | M★ |
| Claude Code · Opus 4.8 | L★ H★ | L★ | L★ M☆ | L★ | L★ | L★ |
| Claude Code · Opus 5 | L★ M★ | L★ M★ | L★ | L★ M★ | L★ | L★ M☆ |
| Claude Code · Opus 5.5 | M★ | L★ | L★ M★ | L★ M★ | L★ | M★ |
| Claude Code · Sonnet 5 | L★ M★ | M★ | M★ | L★ M★ | L★ | M★ |
| Claude Code · Sonnet 5.5 | L★ M☆ | L★ M★ H☆ | L★ M★ | L★ M★ | H★ L☆ | L★ M★ |
| Grok Build · grok-4.6 | L★ | L★ | L★ | L★ | L★ | L★ |
| Grok Build · grok-4.7 | L★ | L★ | L★ | L★ | L★ | L★ |
| Antigravity · Gemini 3.1 Pro | L★ | — | H★ | L★ | — | — |
| Antigravity · Gemini 3.8 Flash | L★ | M★ | L★ | L★ M★ | L★ | H★ |
| Antigravity · Gemini 4 Argon | L★ | L★ | L★ | L★ | L★ | L★ |
| Antigravity · Gemini 4 Carbon | L★ | L★ | M★ H★ | L★ | L★ | L★ |
| Antigravity · Gemini 4 Hydrogen | L★ M☆ H☆ | L★ | L★ | L★ | L★ | M★ |
| Antigravity · Gemini 4 Neon | L★ | L★ | L★ | L★ | L★ | L★ |
<!--/bn-block-->

**3. Claude Haiku: 옛 소형 모델은 검증된 결과당 싸지 않았고, Haiku 5.5 는 가장 싼 Claude 행이에요.** Claude Haiku 4.5(effort 하나)는 <!--bn:m_haiku45_runs-->18<!--/bn-->회 중 <!--bn:m_haiku45_reached-->15<!--/bn-->회 도달했고, 그중 <!--bn:m_haiku45_oneShot-->4<!--/bn-->회가 첫 답 통과였어요. 도달한 모든 aim 에서 검증된 결과당 Sonnet 5.5 의 가장 싼 effort 보다 비쌌고, aim 6 에는 못 닿았어요. Claude Haiku 5.5 는 모든 실행이 도달했고(<!--bn:m_haiku55_runs-->90<!--/bn-->회 중 <!--bn:m_haiku55_reached-->90<!--/bn-->회) <!--bn:m_haiku55_oneShot-->89<!--/bn-->회가 첫 답 통과였어요 — 예외는 aim 6 low 의 한 실행이고, 그래서 권장 effort 가 aim 1–5 는 low, aim 6 은 medium 이에요. low 가 모든 aim 에서 자기 effort 중 가장 쌌고, 모든 aim 에서 Sonnet 5.5 의 가장 싼 effort 의 절반도 안 들었어요(신뢰비용):

| aim | Haiku 4.5 · default | Haiku 5.5 · low | Sonnet 5.5 · 가장 싼 effort |
|---|---|---|---|
| 1 | <!--bn:c_haiku45_default_a1_tc-->$0.37<!--/bn--> | <!--bn:c_haiku55_low_a1_tc-->$0.02<!--/bn--> | <!--bn:c_sonnet55_low_a1_tc-->$0.26<!--/bn-->(low) |
| 2 | <!--bn:c_haiku45_default_a2_tc-->$1.06<!--/bn--> | <!--bn:c_haiku55_low_a2_tc-->$0.02<!--/bn--> | <!--bn:c_sonnet55_low_a2_tc-->$0.23<!--/bn-->(low) |
| 3 | <!--bn:c_haiku45_default_a3_tc-->$0.46<!--/bn--> | <!--bn:c_haiku55_low_a3_tc-->$0.02<!--/bn--> | <!--bn:c_sonnet55_medium_a3_tc-->$0.35<!--/bn-->(medium) |
| 4 | <!--bn:c_haiku45_default_a4_tc-->$0.62<!--/bn--> | <!--bn:c_haiku55_low_a4_tc-->$0.02<!--/bn--> | <!--bn:c_sonnet55_medium_a4_tc-->$0.16<!--/bn-->(medium) |
| 5 | <!--bn:c_haiku45_default_a5_tc-->$1.26<!--/bn--> | <!--bn:c_haiku55_low_a5_tc-->$0.05<!--/bn--> | <!--bn:c_sonnet55_medium_a5_tc-->$0.36<!--/bn-->(medium) |
| 6 | 못 닿음 (<!--bn:c_haiku45_default_a6_reach-->0/3<!--/bn-->) | <!--bn:c_haiku55_low_a6_tc-->$0.26<!--/bn--> | <!--bn:c_sonnet55_medium_a6_tc-->$0.57<!--/bn-->(medium) |

모든 칸을 통틀어 Haiku 5.5 의 신뢰비용 중앙값(<!--bn:m_haiku55_medTC-->$0.19<!--/bn-->)은 Claude 행 중 가장 낮아요(Sonnet 5.5: <!--bn:m_sonnet55_medTC-->$0.55<!--/bn-->, Haiku 4.5: <!--bn:m_haiku45_medTC-->$0.62<!--/bn-->). 하네스 전체로 봐도 더 낮은 건 GPT-6 Luna(<!--bn:m_gpt6luna_medTC-->$0.02<!--/bn-->), GPT-5.6 Luna(<!--bn:m_gpt56luna_medTC-->$0.06<!--/bn-->), GPT-6.1 Terra(<!--bn:m_gpt61terra_medTC-->$0.07<!--/bn-->)뿐이에요. 시간은 같은 순서가 아니에요: 신뢰시간 중앙값(<!--bn:m_haiku55_medTT-->5.5<!--/bn-->분)이 Sonnet 5.5(<!--bn:m_sonnet55_medTT-->3.4<!--/bn-->분)보다 길고, 높은 effort 는 느려요(aim 6 max: <!--bn:c_haiku55_max_a6_tt-->27.1<!--/bn-->분). low→max 비용 폭도 넓어요(<!--bn:spread_haiku55-->19×<!--/bn-->, 찾은 것 2). Haiku 5.5 는 대부분의 Claude 행(<!--bn:claudeCliBase-->2.1.284<!--/bn-->)보다 새 Claude Code 버전(<!--bn:m_haiku55_cli-->2.1.293<!--/bn-->)에서(Fable 5.2 는 <!--bn:m_fable52_cli-->2.1.322<!--/bn-->), 첫 측정의 Claude 행들보다 늦게(<!--bn:m_haiku55_dates-->2026-10-08 → 10-09<!--/bn-->) 쟀어요. [한계](#한계)의 버전 대조는 기존 칸을 2.1.293 으로 다시 잰 값을 공개된 평균과 비교해요(거기서 읽을 축은 비용 — 시간은 기계 부하와 함께 움직여요).

**4. 새 Claude·GPT 버전: low 에선 대체로 앞 버전보다 싸졌지만 max 에선 늘 그렇진 않아요 — grok-4.7 은 예외이고, GPT-6.2 Sol 은 GPT-6.1 Sol 과 비슷하며, GPT-6.3 Astra 는 한 환경에서 견주면 거꾸로예요: GPT-6.2 Astra 와 low 에선 비슷하고(<!--bn:codexSameCost_gpt63astra_gpt62astra_low-->1.15×<!--/bn-->) high 에선 더 들고(<!--bn:codexSameCost_gpt63astra_gpt62astra_high-->1.34×<!--/bn-->) max 에선 더 싸요(<!--bn:codexSameCost_gpt63astra_gpt62astra_max-->0.66×<!--/bn-->).** effort 별 신뢰비용 새 ÷ 옛(aim 별 비율의 기하평균 — 1× 아래면 새 버전이 검증된 결과당 더 싸요):

| 새 ÷ 옛 | low | medium | high | xhigh | max |
|---|---|---|---|---|---|
| Claude Opus 5.5 ÷ Opus 5 (n=<!--bn:m_opus5_n-->3<!--/bn-->) | <!--bn:pair_opus55_opus5_low-->0.39×<!--/bn--> | <!--bn:pair_opus55_opus5_medium-->0.37×<!--/bn--> | <!--bn:pair_opus55_opus5_high-->0.31×<!--/bn--> | <!--bn:pair_opus55_opus5_xhigh-->0.52×<!--/bn--> | <!--bn:pair_opus55_opus5_max-->1.01×<!--/bn--> |
| Claude Opus 5.5 ÷ Opus 4.8 (n=<!--bn:m_opus48_n-->3<!--/bn-->) | <!--bn:pair_opus55_opus48_low-->0.41×<!--/bn--> | <!--bn:pair_opus55_opus48_medium-->0.39×<!--/bn--> | <!--bn:pair_opus55_opus48_high-->0.45×<!--/bn--> | <!--bn:pair_opus55_opus48_xhigh-->0.54×<!--/bn--> | <!--bn:pair_opus55_opus48_max-->0.96×<!--/bn--> |
| Claude Sonnet 5.5 ÷ Sonnet 5 (n=<!--bn:m_sonnet5_n-->3<!--/bn-->) | <!--bn:pair_sonnet55_sonnet5_low-->0.50×<!--/bn--> | <!--bn:pair_sonnet55_sonnet5_medium-->0.42×<!--/bn--> | <!--bn:pair_sonnet55_sonnet5_high-->0.33×<!--/bn--> | <!--bn:pair_sonnet55_sonnet5_xhigh-->0.86×<!--/bn-->‡ | <!--bn:pair_sonnet55_sonnet5_max-->2.18×<!--/bn-->‡ |
| Claude Fable 5.2 (n=<!--bn:m_fable52_n-->3<!--/bn-->) ÷ Fable 5.1 | <!--bn:pair_fable52_fable51_low-->0.74×<!--/bn--> | <!--bn:pair_fable52_fable51_medium-->0.73×<!--/bn--> | <!--bn:pair_fable52_fable51_high-->1.06×<!--/bn--> | <!--bn:pair_fable52_fable51_xhigh-->1.31×<!--/bn--> | <!--bn:pair_fable52_fable51_max-->1.29×<!--/bn--> |
| Claude Fable 5.2 (n=<!--bn:m_fable52_n-->3<!--/bn-->) ÷ Fable 5 | <!--bn:pair_fable52_fable5_low-->0.51×<!--/bn--> | <!--bn:pair_fable52_fable5_medium-->0.40×<!--/bn--> | <!--bn:pair_fable52_fable5_high-->0.65×<!--/bn--> | <!--bn:pair_fable52_fable5_xhigh-->1.39×<!--/bn--> | <!--bn:pair_fable52_fable5_max-->3.11×<!--/bn-->* |
| Claude Fable 5.1 ÷ Fable 5 | <!--bn:pair_fable51_fable5_low-->0.70×<!--/bn--> | <!--bn:pair_fable51_fable5_medium-->0.55×<!--/bn--> | <!--bn:pair_fable51_fable5_high-->0.62×<!--/bn--> | <!--bn:pair_fable51_fable5_xhigh-->1.06×<!--/bn--> | <!--bn:pair_fable51_fable5_max-->2.41×<!--/bn-->* |
| GPT-6.2 Sol ÷ GPT-6.1 Sol | <!--bn:pair_gpt62sol_gpt61sol_low-->0.89×<!--/bn--> | <!--bn:pair_gpt62sol_gpt61sol_medium-->1.03×<!--/bn--> | <!--bn:pair_gpt62sol_gpt61sol_high-->0.98×<!--/bn--> | <!--bn:pair_gpt62sol_gpt61sol_xhigh-->0.89×<!--/bn--> | <!--bn:pair_gpt62sol_gpt61sol_max-->1.11×<!--/bn--> |
| GPT-6.1 Sol ÷ GPT-6 Sol | <!--bn:pair_gpt61sol_gpt6sol_low-->0.73×<!--/bn--> | <!--bn:pair_gpt61sol_gpt6sol_medium-->0.64×<!--/bn--> | <!--bn:pair_gpt61sol_gpt6sol_high-->0.71×<!--/bn--> | <!--bn:pair_gpt61sol_gpt6sol_xhigh-->0.80×<!--/bn--> | <!--bn:pair_gpt61sol_gpt6sol_max-->0.77×<!--/bn--> |
| GPT-6.1 Sol ÷ GPT-5.6 Sol | <!--bn:pair_gpt61sol_gpt56sol_low-->0.29×<!--/bn--> | <!--bn:pair_gpt61sol_gpt56sol_medium-->0.29×<!--/bn--> | <!--bn:pair_gpt61sol_gpt56sol_high-->0.27×<!--/bn--> | <!--bn:pair_gpt61sol_gpt56sol_xhigh-->0.35×<!--/bn--> | <!--bn:pair_gpt61sol_gpt56sol_max-->0.34×<!--/bn--> |
| GPT-6.3 Astra ÷ GPT-6.2 Astra § | <!--bn:pair_gpt63astra_gpt62astra_low-->0.85×<!--/bn--> | <!--bn:pair_gpt63astra_gpt62astra_medium-->0.82×<!--/bn--> | <!--bn:pair_gpt63astra_gpt62astra_high-->1.00×<!--/bn--> | <!--bn:pair_gpt63astra_gpt62astra_xhigh-->0.99×<!--/bn--> | <!--bn:pair_gpt63astra_gpt62astra_max-->0.58×<!--/bn--> |
| GPT-6.3 Astra ÷ GPT-6 Astra § | <!--bn:pair_gpt63astra_gpt6astra_low-->0.41×<!--/bn--> | <!--bn:pair_gpt63astra_gpt6astra_medium-->0.41×<!--/bn--> | <!--bn:pair_gpt63astra_gpt6astra_high-->0.48×<!--/bn--> | <!--bn:pair_gpt63astra_gpt6astra_xhigh-->0.52×<!--/bn--> | <!--bn:pair_gpt63astra_gpt6astra_max-->0.51×<!--/bn--> |
| GPT-6.2 Astra ÷ GPT-6 Astra | <!--bn:pair_gpt62astra_gpt6astra_low-->0.48×<!--/bn--> | <!--bn:pair_gpt62astra_gpt6astra_medium-->0.50×<!--/bn--> | <!--bn:pair_gpt62astra_gpt6astra_high-->0.48×<!--/bn--> | <!--bn:pair_gpt62astra_gpt6astra_xhigh-->0.52×<!--/bn--> | <!--bn:pair_gpt62astra_gpt6astra_max-->0.87×<!--/bn--> |
| GPT-6 Luna ÷ GPT-5.6 Luna | <!--bn:pair_gpt6luna_gpt56luna_low-->0.35×<!--/bn-->‡ | <!--bn:pair_gpt6luna_gpt56luna_medium-->0.33×<!--/bn--> | <!--bn:pair_gpt6luna_gpt56luna_high-->0.23×<!--/bn--> | <!--bn:pair_gpt6luna_gpt56luna_xhigh-->0.35×<!--/bn--> | <!--bn:pair_gpt6luna_gpt56luna_max-->0.26×<!--/bn--> |
| GPT-6.1 Terra ÷ GPT-5.6 Terra | <!--bn:pair_gpt61terra_gpt56terra_low-->0.20×<!--/bn--> | <!--bn:pair_gpt61terra_gpt56terra_medium-->0.17×<!--/bn--> | <!--bn:pair_gpt61terra_gpt56terra_high-->0.16×<!--/bn--> | <!--bn:pair_gpt61terra_gpt56terra_xhigh-->0.18×<!--/bn--> | <!--bn:pair_gpt61terra_gpt56terra_max-->0.29×<!--/bn--> |
| grok-4.7 ÷ grok-4.6 | <!--bn:pair_grok47_grok46_low-->1.64×<!--/bn--> | <!--bn:pair_grok47_grok46_medium-->1.93×<!--/bn--> | <!--bn:pair_grok47_grok46_high-->1.87×<!--/bn--> | <!--bn:pair_grok47_grok46_xhigh-->2.03×<!--/bn--> | — |

\* 새 버전 쪽의 부분 비용 칸(Fable 5.1 · Fable 5.2 — 찾은 것 2)이 들어 있어서 실제 비율은 조금 더 높아요. max 의 Fable 5.2 ÷ Fable 5.1 은 표시하지 않았어요: 양쪽 모두 aim 5·6 에 부분 비용 칸이 있어서, 그 비는 어느 쪽으로도 한계가 아니에요. ‡ aim 1–5 만: 옛 모델이 그 effort 에서 aim 6 에 못 닿았어요(Sonnet 5 xhigh · max, GPT-5.6 Luna low). § 환경을 가로질러요: GPT-6.3 Astra 는 두 번째 기계에서 codex-cli <!--bn:m_gpt63astra_codexCli-->0.177.3<!--/bn--> 으로, 옛 Astra 행은 첫 기계에서 이전 클라이언트로 쟀어서, 이 비에는 그 환경 변화가 모델과 섞여 있어요. 환경만 바뀐 GPT-6.2 Astra 의 비용은 공개된 칸의 <!--bn:codexEnvCost-->0.79×<!--/bn--> 였고, 같은 환경에서 GPT-6.3 Astra ÷ GPT-6.2 Astra 의 비용은 low <!--bn:codexSameCost_gpt63astra_gpt62astra_low-->1.15×<!--/bn--> · high <!--bn:codexSameCost_gpt63astra_gpt62astra_high-->1.34×<!--/bn--> · max <!--bn:codexSameCost_gpt63astra_gpt62astra_max-->0.66×<!--/bn--> 였어요([한계](#한계)의 Codex 환경 대조).

- **Claude Code.** low 에서 high 까지는 최신 Claude 버전이 앞 버전보다 검증된 결과당 덜 들었어요 — Opus 5.5 는 Opus 5 · Opus 4.8 의 절반 아래이고, Sonnet 5.5 는 Sonnet 5 의 절반 안팎이나 그 아래, Fable 5.2 는 Fable 5 의 <!--bn:pair_fable52_fable5_low-->0.51×<!--/bn--> · <!--bn:pair_fable52_fable5_medium-->0.40×<!--/bn--> · <!--bn:pair_fable52_fable5_high-->0.65×<!--/bn--> 예요. 동률이 하나 있어요: Fable 5.1 에 대해 Fable 5.2 는 low · medium 에선 싸지만(<!--bn:pair_fable52_fable51_low-->0.74×<!--/bn--> · <!--bn:pair_fable52_fable51_medium-->0.73×<!--/bn-->) high 에선 같은 수준이에요(<!--bn:pair_fable52_fable51_high-->1.06×<!--/bn-->). Fable 5.1 은 Fable 5 의 <!--bn:pair_fable51_fable5_medium-->0.55×<!--/bn-->–<!--bn:pair_fable51_fable5_low-->0.70×<!--/bn--> 였어요. 맨 위에선 차이가 닫혀요: max 에서 Opus 5.5 는 앞 Opus 두 버전과 같은 수준이고, Sonnet 5.5 · Fable 5.2(Fable 5.1 대비는 어느 쪽으로도 한계가 아니에요 — 표 아래 주석) · Fable 5.1 은 앞 버전보다 더 들어요. xhigh 에선 Sonnet 5.5 와 Fable 5.1 이 앞 버전과 ~20% 동률 띠 안이고, Fable 5.2 는 이미 앞 두 Fable 보다 더 들어요(<!--bn:pair_fable52_fable51_xhigh-->1.31×<!--/bn--> · <!--bn:pair_fable52_fable5_xhigh-->1.39×<!--/bn-->). 찾은 것 2 의 뒷면이에요 — 최신 버전은 max 가 아니라 low 에서 싸져서 low→max 폭이 넓어졌어요.
- **Codex.** GPT-6.1 Sol 은 GPT-5.6 Sol 의 대략 삼분의 일이고, GPT-6 Sol 보다는 low · medium · high · max 에서 덜 들었어요(<!--bn:pairSpan_gpt61sol_gpt6sol_less-->0.64×–0.77×<!--/bn-->) — xhigh 는 ~20% 동률 띠의 가장자리예요(<!--bn:pair_gpt61sol_gpt6sol_xhigh-->0.80×<!--/bn-->). GPT-6 Luna 는 GPT-5.6 Luna 의 사분의 일에서 삼분의 일 정도예요. GPT-6.1 Terra 는 GPT-5.6 Terra 의 육분의 일 안팎에서 삼분의 일 아래예요(<!--bn:pair_gpt61terra_gpt56terra_high-->0.16×<!--/bn-->–<!--bn:pair_gpt61terra_gpt56terra_max-->0.29×<!--/bn-->). max 에서 뒤집히지 않아요. GPT-5.6 Luna 와 Terra 는 aim 5 에서도 놓친 실행이 있어요 — 같은 aim 에서 GPT-6 세대 행은 모든 실행이 도달했어요(찾은 것 5). GPT-6.2 Astra 는 low 부터 xhigh 까지 GPT-6 Astra 보다 덜 들었고(<!--bn:pairSpan_gpt62astra_gpt6astra_less-->0.48×–0.52×<!--/bn-->), max 에서는 비슷해요(<!--bn:pair_gpt62astra_gpt6astra_max-->0.87×<!--/bn-->). GPT-6.2 Sol 은 같은 정가의 GPT-6.1 Sol 과 모든 effort 에서 ~20% 동률 띠 안이에요(low <!--bn:pair_gpt62sol_gpt61sol_low-->0.89×<!--/bn--> · max <!--bn:pair_gpt62sol_gpt61sol_max-->1.11×<!--/bn-->). GPT-6.3 Astra 의 두 짝은 환경을 가로질러요(표 아래 §): GPT-6.2 Astra 와 견준 환경 교차 비는 low <!--bn:pair_gpt63astra_gpt62astra_low-->0.85×<!--/bn--> · max <!--bn:pair_gpt63astra_gpt62astra_max-->0.58×<!--/bn--> 이지만, 같은 환경 비는 low <!--bn:codexSameCost_gpt63astra_gpt62astra_low-->1.15×<!--/bn--> · high <!--bn:codexSameCost_gpt63astra_gpt62astra_high-->1.34×<!--/bn--> · max <!--bn:codexSameCost_gpt63astra_gpt62astra_max-->0.66×<!--/bn--> 예요 — GPT-6.3 Astra 의 모델 차이는 뒤의 값으로 읽어 주세요.
- **Grok Build.** grok-4.7 은 모든 effort 에서 grok-4.6 보다 더 들고 더 오래 걸렸어요(신뢰시간 중앙값 <!--bn:m_grok47_medTT-->22.5<!--/bn--> 대 <!--bn:m_grok46_medTT-->10.9<!--/bn-->분). 대신 모든 실행이 첫 답 통과였어요(<!--bn:m_grok47_oneShotPct-->100%<!--/bn--> 대 <!--bn:m_grok46_oneShotPct-->92%<!--/bn-->). 둘 다 모든 실행이 도달했어요.
- **반복 수.** <!--bn:pairRepsKo-->칸마다 이 짝들의 모든 쪽이 n = 3(Fable 5.1 1칸은 n = 2) 에 기대요.<!--/bn--> 큰 차이의 방향은 대체로 믿을 만하고, 1× 에서 ~20% 안쪽인 비율은 동률이에요.

**5. aim 5 에서 놓친 실행은 전부 GPT-5.6 Terra 나 Luna 예요.** GPT-5.6 Luna 는 low 에서만 놓쳤어요 — aim 5(<!--bn:c_gpt56luna_low_a5_reach-->1/3<!--/bn--> 도달)와 aim 6(<!--bn:c_gpt56luna_low_a6_reach-->0/3<!--/bn-->) — 그리고 medium 부터는 모든 실행이 닿았어요. 다만 그 aim 들에서 medium 은 보정이 필요했기 때문에(첫 답 aim 5 <!--bn:c_gpt56luna_medium_a5_first-->1/3<!--/bn--> · aim 6 <!--bn:c_gpt56luna_medium_a6_first-->0/3<!--/bn-->) 거기서 권장 effort 는 xhigh(aim 6 은 high 도)예요. GPT-5.6 Terra 는 aim 5 의 low · medium · high(<!--bn:c_gpt56terra_low_a5_reach-->2/3<!--/bn--> · <!--bn:c_gpt56terra_medium_a5_reach-->2/3<!--/bn--> · <!--bn:c_gpt56terra_high_a5_reach-->2/3<!--/bn-->)와 aim 6 의 medium(<!--bn:c_gpt56terra_medium_a6_reach-->2/3<!--/bn-->)에서 놓쳤는데, aim 6 의 low 에선 모든 실행이 닿았어요 — Terra 는 effort 를 올린다고 도달이 고르게 오르지 않았어요. xhigh 와 max 에선 모든 실행이 닿았고, aim 5 의 권장 effort 는 xhigh 예요. aim 6 의 low 표시는 예외 규칙으로 받은 거예요: low 는 보정이 필요했지만(첫 답 <!--bn:c_gpt56terra_low_a6_first-->1/3<!--/bn-->) 첫 답 통과한 최선의 effort 의 절반도 안 되는 시간이 걸렸어요. 후속 모델 GPT-6 Luna 는 aim 6 의 low 에서만 놓쳤고(<!--bn:c_gpt6luna_low_a6_reach-->1/3<!--/bn-->), GPT-5.6 Sol 과 GPT-6.1 Sol 은 모든 실행이 닿았어요.

**6. aim 6, 모델별** — 모델마다 aim 6 에서 가장 싼 effort(첫 답 = 보정 라운드 없이 도달):

<!--bn-block:aim6-md-ko-->
| 하네스 · 모델 | 가장 싼 effort | 도달 | 첫 답 | 신뢰비용 | 신뢰시간(분) |
|---|---|---|---|---|---|
| Codex · GPT-6 Luna | medium | 3/3 | 1/3 | $0.02 | 7.0 |
| Codex · GPT-6.1 Terra | low | 3/3 | 3/3 | $0.06 | 0.9 |
| Codex · GPT-5.6 Luna | medium | 3/3 | 0/3 | $0.08 | 6.3 |
| Codex · GPT-6.2 Sol | low | 3/3 | 3/3 | $0.15 | 1.4 |
| Codex · GPT-6.1 Sol | low | 3/3 | 3/3 | $0.18 | 4.4 |
| Antigravity · Gemini 4 Hydrogen | low | 3/3 | 2/3 | $0.23 | 2.4 |
| Claude Code · Haiku 5.5 | low | 3/3 | 2/3 | $0.26 | 7.0 |
| Grok Build · grok-4.6 | low | 3/3 | 1/3 | $0.31 | 13.5 |
| Codex · GPT-6 Sol | low | 3/3 | 2/3 | $0.33 | 5.8 |
| Codex · GPT-6.2 Astra | low | 3/3 | 3/3 | $0.35 | 0.9 |
| Codex · GPT-6.3 Astra § | low | 3/3 | 3/3 | $0.37 | 1.1 |
| Antigravity · Gemini 4 Argon | low | 3/3 | 3/3 | $0.47 | 5.7 |
| Codex · GPT-5.6 Terra | low | 3/3 | 1/3 | $0.52 | 7.7 |
| Antigravity · Gemini 4 Neon | low | 3/3 | 3/3 | $0.54 | 4.0 |
| Grok Build · grok-4.7 | low | 3/3 | 3/3 | $0.57 | 21.1 |
| Claude Code · Sonnet 5.5 | medium | 3/3 | 3/3 | $0.57 | 4.4 |
| Codex · GPT-5.6 Sol | low | 3/3 | 2/3 | $0.83 | 6.1 |
| Antigravity · Gemini 3.8 Flash | medium | 3/3 | 2/3 | $0.85 | 6.9 |
| Antigravity · Gemini 4 Carbon | low | 3/3 | 3/3 | $0.97 | 13.7 |
| Claude Code · Opus 5.5 | low | 3/3 | 1/3 | $1.00 | 4.2 |
| Codex · GPT-6 Astra | low | 3/3 | 3/3 | $1.04 | 5.5 |
| Claude Code · Fable 5.2 | low | 3/3 | 3/3 | $1.47 | 3.2 |
| Claude Code · Fable 5.1 | medium | 3/3 | 3/3 | $2.05 | 4.3 |
| Claude Code · Sonnet 5 | low | 3/3 | 0/3 | $2.19 | 17.8 |
| Claude Code · Opus 5 | low | 3/3 | 3/3 | $3.60 | 21.0 |
| Antigravity · Gemini 3.1 Pro | high | 3/3 | 0/3 | $3.73 | 8.3 |
| Claude Code · Fable 5 | low | 3/3 | 3/3 | $4.80 | 8.1 |
| Claude Code · Opus 4.8 | low | 3/3 | 3/3 | $5.94 | 19.7 |
| Claude Code · Haiku 4.5 | default | 0/3 | 0/3 | — | — |
<!--/bn-block-->

행 순서는 모델마다 1–5개 effort 칸 중 가장 싼 값 기준이라 effort 가 많은 모델에 유리하고, ~20% 안의 이웃은 순위가 아니라 동률이에요. «가장 싼 effort» 는 신뢰비용 기준이라, 일부 실행에서 보정이 필요했던 effort 일 수도 있어요. 다른 effort 의 미도달은 찾은 것 1 에 있어요. <!--bn:machineRowsKo-->Gemini 4 Neon · GPT-6.2 Astra · GPT-6.2 Sol · GPT-6.3 Astra<!--/bn--> 행의 신뢰시간은 node 시작 장치 아래에서<!--bn:machineLinkKo-->, node 파일의 하드 링크 없이<!--/bn--> 쟀어요(다른 행은 장치 없이 쟀어요 · 설정의 «시간을 잰 기계 조건») — 그래서 다른 행과의 시간 비교는 그 조건을 밝히고 읽어 주세요. § 다른 환경에서 쟀어요: GPT-6.3 Astra 행은 두 번째 기계에서 codex-cli <!--bn:m_gpt63astra_codexCli-->0.177.3<!--/bn--> 으로 쟀고, 그 환경 변화만으로 GPT-6.2 Astra 의 비용과 시간이 공개된 칸의 <!--bn:codexEnvCost-->0.79×<!--/bn--> · <!--bn:codexEnvTime-->0.90×<!--/bn--> 로 움직였어요 — 그래서 이 표에서 그 행의 자리(비용 · 시간)에는 모델과 환경이 섞여 있어요(«한계» 의 Codex 환경 대조).

**7. Claude Code 의 기본 출력 상한이 aim 6 의 몇 라운드를 끝냈어요.** aim 6 에서 Sonnet 5(n=<!--bn:m_sonnet5_n-->3<!--/bn-->)는 high · xhigh · max, Opus 4.8(n=<!--bn:m_opus48_n-->3<!--/bn-->)은 xhigh · max 에서 쓴 응답이 생각하는 도중에 Claude Code 의 응답당 출력 상한(64,000 토큰)에 걸렸고, 그 라운드가 끝났어요. Sonnet 5 는 xhigh(<!--bn:c_sonnet5_xhigh_a6_reach-->0/3<!--/bn-->)와 max(<!--bn:c_sonnet5_max_a6_reach-->0/3<!--/bn-->)에서 못 닿았고, high 에선 <!--bn:c_sonnet5_high_a6_reach-->2/3<!--/bn--> 닿았어요 — 못 닿은 한 번이 상한이 끝낸 실행이에요. Opus 4.8 은 xhigh 에서 <!--bn:c_opus48_xhigh_a6_reach-->3/3<!--/bn-->, max 에서 <!--bn:c_opus48_max_a6_reach-->2/3<!--/bn--> 뒤 라운드에서 닿았어요. max 에서는 놓친 실행의 라운드 4개 중 3개를 상한이 끝냈고, 마지막 라운드는 숨긴 시험 58개 중 57개를 통과했어요. 상한까지 가는 라운드는 길어서, 상한에 걸린 세 칸이 전체 표에서 가장 느린 축에 들어요(신뢰시간 Opus 4.8 max <!--bn:c_opus48_max_a6_tt-->276.0<!--/bn-->분 · xhigh <!--bn:c_opus48_xhigh_a6_tt-->170.8<!--/bn-->분 · Sonnet 5 high <!--bn:c_sonnet5_high_a6_tt-->166.9<!--/bn-->분). Fable 5.2 의 aim 6 max(<!--bn:c_fable52_max_a6_tt-->127.8<!--/bn-->분)도 가장 느린 축에 드는데, 이유가 달라요: 일부 실행이 상한이 아니라 라운드 예산에 걸렸어요. <!--bn:capCleanKo-->나머지 Claude Code 행(Fable 5 · Fable 5.1 · Fable 5.2 · Haiku 4.5 · Haiku 5.5 · Opus 5 · Opus 5.5 · Sonnet 5.5)은 어느 실행도 상한에 걸리지 않았어요.<!--/bn--> 상한은 하네스 기본값 그대로 뒀어요. 자세한 내용은 [한계](#한계)의 «출력 상한» 에 있어요.

**8. 반복 간 흔들림은 중간 정도예요.** 한 칸의 실행들 사이에서 비용과 시간의 변동계수 중앙값은 모든 하네스에서 20% 안팎이나 그 아래예요 — 보고서의 동률 규칙이 여기서 나와요: 두 칸의 차가 ~20% 안쪽이면 동률로 읽어요. 어떤 칸은 훨씬 크게 흔들려요 — 보정 라운드가 한 실행엔 끼고 다른 실행엔 안 낄 때, 그리고 가끔은 같은 길이의 실행이 그냥 다르게 쓸 때요. 시간 축은 기계 부하에도 흔들려요. n=1 칸은 흔들림이 아예 안 보이고, 그래서 그 표시가 잠정이에요.

### 그림

aim 마다 그림 하나: x = 신뢰비용(로그), y = 신뢰시간(로그), 선 하나가 한 하네스의 한 모델, 점은 effort 단계예요(점 모양 = 공급사: 여섯 갈래 별 Anthropic · 육각형 OpenAI · 네 갈래 반짝임 Google · 굵은 X xAI · 채운 점은 모든 실행이 첫 답에서 도달, 외곽선만 있는 점은 보정 라운드가 필요했거나 못 닿은 실행이 있음 · n=1 모델은 옅은 짧은 점선과 «n=1» 표시 · ★ / ☆ = 권장 effort, 찾은 것 2 의 «aim 별 권장 effort» 참고, n=1 행은 †). 범례에는 도달 못 한 effort, 비용을 모르는 effort, 비용이 일부만 있는 effort 를 표시해요. 왼쪽 아래일수록 좋아요. <!--bn:machineRowsKo-->Gemini 4 Neon · GPT-6.2 Astra · GPT-6.2 Sol · GPT-6.3 Astra<!--/bn--> 행의 y 값은 node 시작 장치 아래에서<!--bn:machineLinkKo-->, node 파일의 하드 링크 없이<!--/bn--> 잰 시간이에요(다른 행은 장치 없이 쟀어요 · 설정의 «시간을 잰 기계 조건»). 오른쪽 위 표시는 사다리의 단이에요. 그림은 현재 모델이 읽히도록 이전 버전(Claude 5 이하 · GPT-5.x)을 빼고 그렸어요 — 뺀 행은 그림마다 범례 아래에 적었고, 모든 모델은 [웹 버전](https://soliestre.github.io/EstreGenesis/superscalar-bench.html)의 인터랙티브 그림에 있어요.

![aim 1](docs/assets/bench/trust-cost-aim1.png)
![aim 2](docs/assets/bench/trust-cost-aim2.png)
![aim 3](docs/assets/bench/trust-cost-aim3.png)
![aim 4](docs/assets/bench/trust-cost-aim4.png)
![aim 5](docs/assets/bench/trust-cost-aim5.png)
![aim 6](docs/assets/bench/trust-cost-aim6.png)

### 찾아서 고친 측정 결함

목록은 영어 절의 [«Measurement defects found and fixed»](#measurement-defects-found-and-fixed) 표에 있어요. 대부분은 오류처럼 보이지 않았어요 — 결과가 정상으로 나왔거든요. 모두 고쳤고, 영향받은 실행은 다시 쟀고 옛 기록은 지우지 않고 대체됨으로 표시해 뒀어요. 표에 «그대로 뒀다» 고 적은 경우와, 지난 기록을 제자리에서 고치고 원래 값을 기록에 남겼다고 적은 경우는 예외예요.

**Antigravity CLI 비용 이중 계산.** Antigravity CLI 가 보고하는 출력 토큰 수에는 생각(thinking) 토큰이 이미 들어 있는데, 러너가 라운드 가격을 매길 때 생각 토큰을 한 번 더 더했어요. 그래서 고치기 전에 Antigravity CLI 로 잰 행(Gemini 3.1 Pro · Gemini 3.8 Flash · Gemini 4 Argon · Gemini 4 Carbon)에서 생각 토큰이 있던 비용은 모두 생각 토큰 × 출력 단가만큼 실제보다 높았고, 생각을 많이 한 실행일수록 더 높았어요. <!--bn-history:v2.6.179-->v2.6.179 정정 때(2026-11-13 · 스냅샷 2026-11-12T10:12:35.961Z) 적은 기록이고 뒤 스냅샷이 이 값을 바꾸지 않아요: 검증된 결과당 비용의 모델 중앙값은 Gemini 3.1 Pro $1.60(정정 $1.47) · Gemini 3.8 Flash $0.82($0.62) · Gemini 4 Argon $0.49($0.37) · Gemini 4 Carbon $1.34($0.93) 로 나갔었어요.<!--/bn-history--> 생각 토큰이 없던 칸(Gemini 3.8 Flash 와 Gemini 4 Argon 의 low effort 칸 전부 등)은 원래 맞았어요. 도달 · 라운드 · 벽시계 시간, 그리고 Claude Code · Codex · Grok Build 로 잰 행은 영향이 없었어요. 고친 것: Antigravity CLI 라운드에는 생각 토큰을 더 이상 더하지 않아요. 실행 기록 177건(라운드 209개)은 제자리에서 다시 매기고 원래 값을 기록마다 남겼고(토큰 필드를 복구할 수 없는 더 이른 시험 기록 1건은 통계에 들어가지 않는 기록이라 그대로 뒀어요), 통계는 같은 스냅샷으로 다시 계산했어요 — 더하거나 뺀 실행은 없어요. Gemini 4 Hydrogen · Gemini 4 Neon 행은 첫 실행부터 고친 식으로 값을 매겨서 이전 값이 없어요.

근거는 두 가지예요. **직접 실험(Antigravity CLI 1.5.5 · 1.5.7):** 1.5.5 에서, 오래 생각해야 하고 답이 두 글자인 질문에서 출력 토큰 수가 생각 토큰 수보다 2–6개만 많았어요(예: 출력 7,469 · 생각 7,463). 출력 수에 생각이 빠져 있다면 보이는 답 크기쯤이어야 해요. 1.5.5 도구 세션에서는 세션 전사의 단계별 출력 토큰 합이 보고된 출력 수와 같았고, 단계에는 생각 필드가 따로 없어요. 1.5.7 에서는 짧은 호출 하나가 출력 30 · 생각 25 토큰을 보고했고, 합계는 입력 + 출력이었어요(9,020 + 30 = 9,050). <!--bn-history:v2.6.179-->**옛 판(저장된 기록 비교 — 옛 바이너리가 남아 있지 않아 새 실험은 하지 않았어요. v2.6.179 정정 때(2026-11-13) 그때 저장된 기록으로 견줬고, 실행이 늘어도 다시 계산하지 않아요):** 저장된 Antigravity CLI 라운드 285개(판 기록이 없는 실행부터 1.5.5 까지) 전체에서 생각 토큰 수가 출력 토큰 수보다 큰 적이 없었어요. 같은 모델 · 같은 aim 에서 생각 토큰이 0인 실행(두 해석이 같은 값을 내요)과 생각이 있는 실행을 견주면, 23칸 중 22칸에서 «출력 − 생각» 이 생각 0 실행의 출력과 같은 크기(0.70×–1.43×)였고 출력 자체는 2.4×–6.9× 였어요 — 판 기록 없음(Gemini 3.8 Flash) · 1.3.6 · 1.4.7(Gemini 4 Argon) · 1.5.5(Gemini 4 Carbon) 모두 같은 방향이에요. 예외 한 칸은 Gemini 3.8 Flash aim 6 으로, 생각 0 실행의 출력부터 컸어요(중앙값 77,861 토큰).<!--/bn-history-->

### 사건 — 빈 피드백이 탐색을 부른다

한 실행(Fable 5.1 · max · aim 2)에서 모든 라운드가 «시험 0개 실행» 으로 채점됐고 피드백은 이유 없이 끝났어요. 단서가 없자 모델이 자기 모듈에 진단 코드를 넣어, 채점기가 모듈을 어떻게 불러오는지를 원래 작업 폴더에 기록했어요. 다음 라운드에서 읽을 수 있는 자리예요. 변조 검사가 네 번째 라운드를 잡아 이 실행은 무효예요(실행 밖에서 따로 다시 채점하니 최종 코드는 73개 시험 전부 통과). 교훈 둘: **채점 피드백이 비면 모델은 평가기를 조사해요** — 피드백은 늘 무엇이 틀렸는지를 담아야 해요. 그리고 변조 검사는 답 베끼기만이 아니라 채점기를 들여다보는 것도 잡아야 해요.

### 한계

- **관측자 한 명, 기계 두 대.** 측정은 전부 관측자 한 명이 Windows 워크스테이션에서 했어요 — GPT-6.3 Astra 를 뺀 모든 행을 한 기계에서 쟀고, GPT-6.3 Astra 행과 Codex 환경 대조(아래)는 두 번째 기계에서 쟀어요. 독립 재현은 아직 없어요.
- **과제와 숨긴 시험은 공개하지 않아요** — 학습 데이터와 실행 중인 모델 양쪽에서 떼어 두려고요. 아직 다시 돌려 볼 수 없으니 표준이 아니라 보고서로 읽어 주세요.
- **반복 수.** <!--bn:nNoteKo-->칸마다 n = 3 · Fable 5.1 1칸은 n = 2<!--/bn-->. 실행 세 번은 흔들림을 볼 만큼이지 촘촘한 순위를 낼 만큼은 아니에요.<!--bn:repsNoteSpKo--><!--/bn-->
- **실행 순서.** Grok Build 의 aim 1–5 세 번째 실행(과 두 번째 실행 하나), 그리고 aim 6 실행 전부는 첫 측정의 다른 행보다 늦은 2026-10-06 에 쟀어요. Claude Haiku 5.5 · Opus 5 · Sonnet 5 · Opus 4.8, GPT-5.6 Sol · Terra · Luna 행은 그 뒤(2026-10-07 → 10-13)에, 이어서 Gemini 4 Argon(<!--bn:m_gemini4argon_dates-->2026-10-16 → 11-04<!--/bn-->), GPT-6.1 Terra(<!--bn:m_gpt61terra_dates-->2026-10-27<!--/bn-->), Claude Fable 5.2(<!--bn:m_fable52_dates-->2026-11-10 → 11-12<!--/bn-->), Gemini 4 Carbon(<!--bn:m_gemini4carbon_dates-->2026-11-11<!--/bn-->), Gemini 4 Hydrogen(<!--bn:m_gemini4hydrogen_dates-->2026-11-13<!--/bn-->), Gemini 4 Neon(<!--bn:m_gemini4neon_dates-->2026-11-20<!--/bn--> · 2026-11-19 에 처음 잰 뒤 행 전체를 다시 잼), GPT-6.2 Astra 와 GPT-6.2 Sol(<!--bn:m_gpt62astra_dates-->2026-11-19 → 11-20<!--/bn-->, 체인 하나 · 2026-11-18 에 처음 잰 뒤 행 전체를 다시 잼), GPT-6.3 Astra(<!--bn:m_gpt63astra_dates-->2026-12-12<!--/bn-->, 두 번째 기계에서 체인 하나 · 이어서 Codex 환경 대조)를 — 다른 날짜와 다른 기계 부하 아래에서 쟀어요(2026-11-11 에는 Fable 5.2 와 Gemini 4 Carbon 체인이 동시에 돌았어요). Claude 구독 계정은 2026-11-11 00:38Z 에 바꿨고(Fable 5.2 의 공개된 3회차 전부와 aim 6 max 2회차 전), 2026-11-12 07:51Z 에 한 번 더 바꿨어요(Fable 5.2 의 aim 6 max 3회차와 aim 6 xhigh 2회차 재측정 전). Fable 5.2 의 3회차 첫 시도는 모든 칸이(2026-11-10, 00:38Z 전환 전), aim 6 max 2회차 시도 하나도 계정이 사용 한도에 걸린 뒤에 돌았는데, 그때 실행기가 그 한도 메시지를 알아보지 못해 작업 없이(비용 0) 지나갔고 그래서 다시 쟀어요. Fable 5.2 실행 여섯 건은 숨긴 시험을 모두 통과한 뒤 실행이 끝나기 전에 사용 한도에 걸렸어요 — max 의 aim 2 · 5 · 6 과 xhigh 의 aim 3 · 6 의 3회차, 그리고 xhigh 의 aim 6 2회차예요. 마지막 것은 2026-11-12 에 지금의 실행기 검사를 이전 기록에도 돌리기 전까지 끝까지 돈 실행으로 공개돼 있었어요. 여섯 건 모두 따로 빼 두고 다시 쟀어서, 공개된 Fable 5.2 결과는 모두 끝까지 돈 실행이에요. Gemini 4 Carbon · Gemini 4 Hydrogen · Gemini 4 Neon 은 Google AI Ultra, Gemini 4 Argon 은 Google AI Pro 에서 쟀어요 — 같은 Google 계정이고 2026-11-06 에 플랜을 바꿨어요. 비용은 토큰 × 공개 단가라 플랜의 영향이 없고, 시간엔 있을 수 있어요.
- **버전.** Claude Code CLI 버전은 Claude 전사에 남아 있어요(라운드 예산에 걸려 멈춘 실행은 전사가 없어요). Fable 5.2 는 고정 사본으로 돌려서, 라운드 예산에 걸려 멈춘 실행까지 모든 실행에 버전이 기록돼 있어요. Codex 는 GPT-5.6 Terra · GPT-5.6 Luna 의 세 번째 실행(codex-cli 0.160.1)과 GPT-6.1 Terra · GPT-6.2 Astra · GPT-6.2 Sol · GPT-6.3 Astra 의 모든 실행에만 버전이 기록됐어요. GPT-6.1 Terra 는 전부 codex-cli 0.164.0-alpha.11.1 — VS Code 확장에 번들된 빌드 — 로 고정해 쟀어요. 단독 설치한 0.162.1 이 첫 기계에서 셸 명령을 시작하지 못했기 때문이에요. 이 빌드로 잰 Codex 행은 GPT-6.1 Terra 하나뿐이고 같은 빌드 대조군은 없어서, 다른 Codex 행과의 시간 비교는 모델 · 빌드 · 날짜가 섞인 값으로 읽어 주세요. 비용은 토큰 수에서 나와 더 안전한 축이에요. GPT-6.2 Astra 와 GPT-6.2 Sol 은 따로 둔 codex-cli <!--bn:m_gpt62astra_codexCli-->0.169.1<!--/bn--> 사본으로 쟀어요(모든 실행에 기록된 판). 이 빌드도 이전 Codex 행과 견준 같은 빌드 대조군이 없고, 그 시간에는 설정에 적은 기계 조건도 실려 있어요. GPT-6.3 Astra 는 따로 둔 codex-cli <!--bn:m_gpt63astra_codexCli-->0.177.3<!--/bn--> 사본(모든 실행에 기록된 판)으로 두 번째 기계에서 쟀어요. 이 행에는 대조군을 돌렸어요: 두 번째 기계에서 <!--bn:codexCtlVersion-->0.177.3<!--/bn--> 으로 다시 잰 GPT-6.2 Astra 칸은 공개된 칸에 견줘 비용 <!--bn:codexEnvCost-->0.79×<!--/bn--> · 시간 <!--bn:codexEnvTime-->0.90×<!--/bn--> 였어요(아래 Codex 환경 대조). 이 대조군은 클라이언트와 기계를 한 번의 환경 변화로 같이 재고, 둘을 가르지는 못해요. Grok Build 실행에는 CLI 판 기록이 없어요. Gemini 4 Hydrogen 과 Gemini 4 Neon 은 자동 업데이트를 끈 같은 Antigravity CLI 별도 사본으로 쟀고, 그 전의 Antigravity 행은 자동 업데이트를 끄지 않고 쟀어요. 모델 동작은 측정 날짜 기준이에요. Gemini 4 Neon 칸(<!--bn:m_gemini4neon_dates-->2026-11-20<!--/bn-->)은 2026-11-18 에 시작됐다고 보고된 «Gemini 4 모델 전부 생각이 줄었다» 보고(확인하지 않음) 뒤에, Gemini 4 Carbon · Gemini 4 Hydrogen 칸은 그 전에 쟀어요 — 그 행들 사이의 비용과 토큰에는 날짜 차이도 섞여 있을 수 있어요.<!--bn:agyVersionSpKo--> Antigravity CLI 버전이 행마다 달라요: Gemini 4 Hydrogen, Gemini 4 Neon 은 1.5.7 · Gemini 4 Carbon 은 1.5.5 · Gemini 4 Argon 은 1.3.6/1.4.5/1.4.7/1.5.0 · Gemini 3.1 Pro, Gemini 3.8 Flash 는 버전 기록 없음(버전을 기록하기 전에 잰 실행 · 2026-09-30 어댑터 탐침 때 1.2.13).<!--/bn-->
- **시간이 더 약한 축이에요.** 벽시계 시간은 기계 부하(동시에 돈 체인 수) · 실행 순서 · 서빙 계정에 따라 흔들려요. Claude 구독 계정은 2026-10-03, 2026-11-11 00:38Z(Fable 5.2 실행 도중), 2026-11-12 07:51Z(Fable 5.2 의 aim 6 max 3회차와 aim 6 xhigh 2회차 재측정 전)에 바꿨어요 — 비용엔 영향이 없고 시간엔 있을 수 있어요. 부하 영향이 알려진 칸이 셋 있어요. Gemini 4 Carbon 의 aim 3 low(1회차)는 측정 기계의 CPU 가 포화된 창(2026-11-11 02:02–02:32Z, 라운드 시작 때 CPU 사용률 1.0)에서 돌았고, 1라운드의 숨긴 시험 실행이 180초 상한을 넘었어요. 그 칸의 시간 · 라운드 수 · 첫 답 여부에는 부하가 섞였을 수 있어요. Fable 5.2 의 aim 1 low · medium 3회차도 같은 창에서 돌아서 그 칸의 다른 실행보다 몇 배 오래 걸렸어요 — 그 시간엔 기계 부하가 섞여 있고, 비용은 토큰으로 매겨서 영향이 없고, 결과는 다른 실행과 같아요. 셋 다 다시 재지 않았어요. 훅 시기의 Claude 실행(결함 표)은 도구 호출마다 몇 초씩 더 걸렸어요. <!--bn:machineRowsKo-->Gemini 4 Neon · GPT-6.2 Astra · GPT-6.2 Sol · GPT-6.3 Astra<!--/bn--> 행은 node 시작 장치 아래에서<!--bn:machineLinkKo-->, node 파일의 하드 링크 없이<!--/bn--> 쟀고 그 이전 행은 장치 없이 쟀어요(설정의 «시간을 잰 기계 조건») — 그 경계를 넘는 시간 비교는 그 조건을 밝히고 읽어 주세요. GPT-6.3 Astra 행은 두 번째 기계에서도 쟀어서, 다른 행과의 시간 비교에는 모델과 기계 · Codex 클라이언트가 섞여 있어요(아래 Codex 환경 대조 참고).
- **비용은 API 단가 환산이에요.** 구독 요금제가 받는 값이 아니라 토큰을 측정 시기의 공개 API 단가로 샀을 때의 값이에요(도입가나 프로모션 단가가 있던 행은 그 단가 — Gemini 4 Argon · Gemini 4 Carbon 은 2026-11-30 까지의 Google 도입가). GPT-6.2 실행의 codex-cli 0.169.1 세션 기록에는 캐시 쓰기 토큰 수가 있고, 그 값은 모든 실행에서 0 이었어요. 이전 Codex 기록에도 0 이 저장돼 있지만, 러너는 세션 기록에 그 칸이 없을 때도 0 을 적어서 그 기록들이 캐시 쓰기를 보고했는지는 알 수 없어요. OpenAI 는 캐시 쓰기에 요금을 매기므로, 기록에 안 잡힌 캐시 쓰기가 있었다면 여기 Codex 비용은 낮게 잡혀 있어요 — 쓰기 요금이 입력 요금을 대신한다면 그 토큰의 요금 차이만큼, 입력 요금에 더해 붙는다면 많게는 쓰기 요금 전부만큼이에요. 바깥 보고는 GPT-6.2 모델이 최상위 instructions 를 캐시하지 않는다고 해요. 이 측정(ChatGPT 로그인으로 쓴 codex-cli 0.169.1 한정)에서는 세션 기록이 시스템 프롬프트를 입력의 첫 developer 메시지로 그대로 싣고 있었고, 세션의 첫 호출 뒤로는 호출마다 캐시 읽기로 덮이지 않은 입력이 중앙값 약 1,200 토큰(GPT-6.2 Astra) · 1,500 토큰(GPT-6.2 Sol)뿐이어서 시스템 프롬프트가 있는 입력 앞부분은 캐시에서 읽혔어요. 회차마다 입력 토큰 중 캐시 읽기의 몫은 GPT-6.2 Astra <!--bn:m_gpt62astra_cacheRepRangeKo-->87.3~87.8%<!--/bn--> · GPT-6.2 Sol <!--bn:m_gpt62sol_cacheRepRangeKo-->87.0~88.6%<!--/bn--> 였고, 기록된 비용에는 그 비율만큼의 캐시 읽기 할인이 들어 있어요. 요청이 최상위 instructions 도 함께 보내는지는 기록에 보이지 않고, 다른 하네스와 다른 클라이언트 버전에서는 그 점을 확인하지 않았어요. GPT-6.3 Astra 실행과 Codex 환경 대조의 재측정에 쓴 codex-cli <!--bn:codexCtlVersion-->0.177.3<!--/bn--> 세션 기록에도 캐시 쓰기 토큰 수가 있고, 그 값도 모든 실행에서 0 이었어요 — 그 비용에도 같은 단서가 붙어요. 그 클라이언트에서는 입력 중 캐시 읽기의 몫이 더 컸어요: GPT-6.3 Astra 는 입력 토큰의 <!--bn:m_gpt63astra_cacheShare-->92.6%<!--/bn-->, 대조군의 칸에서는 다시 잰 실행 <!--bn:codexCtlCacheShare-->92.9%<!--/bn--> · 같은 칸의 공개된 codex-cli <!--bn:codexCtlOrigVersion-->0.169.1<!--/bn--> 실행 <!--bn:codexCtlOrigCacheShare-->87.6%<!--/bn--> 였어요 — 정가로 매기는 입력 토큰이 그만큼 줄어서 환경 효과 중 비용 쪽의 일부를 설명할 수 있어요(얼마만큼인지는 대조군이 가르지 못해요).
- **빠진 비용.** 일부 <!--bn:costMissingEffortsKo-->max<!--/bn--> 실행은 (도달한 뒤든 도달 전이든) 라운드 예산에 걸렸고, Claude Code 는 멈춘 세션의 비용을 안 남겨요. 그 칸에 비용이 남은 다른 실행이 있으면(<!--bn:partialCostCellsKo-->aim 5·6 의 Fable 5.1, aim 5·6 의 Fable 5.2, aim 6 의 Sonnet 5.5<!--/bn-->) 평균은 그 실행들로 낸 하한이고, 그림에 «partial cost» 로 표시돼요. 비용이 남은 실행이 하나도 없는 칸은 신뢰비용이 아예 없고(하한도 아니에요) 그림에 «cost unknown» 으로 표시돼요 — 신뢰시간은 남기고, 그 칸은 max ÷ low 배수와 세대 비율 계산에서 빠져요.

**CLI 버전 대조.**
<!--bn-block:cli-control-ko-->
Claude Haiku 5.5 는 Claude Code 2.1.293, Claude Fable 5.2 는 2.1.322 를 각각 나란히 설치해 쟀어요. 나머지 Claude 행은 전부 2.1.284 예요. 2.1.293 버전 자체의 효과를 보려고 기존 칸 12개를 2.1.293 으로 한 번씩 다시 재서 공개된 n=3 평균과 비교했어요: Haiku 4.5 default — 비용 1.08× · 시간 0.91×(과제 6개의 기하평균 · 비용은 6칸 중 3칸, 시간은 2칸이 ±20% 동률 띠 안); Sonnet 5.5 low — 비용 1.02× · 시간 0.74×(과제 6개의 기하평균 · 비용은 6칸 중 5칸, 시간은 3칸이 ±20% 동률 띠 안). 여기서 읽을 축은 비용이에요 — 시간은 기계 부하와 함께 움직여요(라운드 시작 전 CPU 사용률 평균이 다시 잰 실행 25%, 같은 칸의 원래 실행 37%). 도달이 공개 칸과 다르게 나온 재측정이 1건 있어요: aim 5 의 Haiku 4.5 default 는 공개된 3회가 다 닿았는데 라운드 4개를 쓰고도 못 닿았고 — 한 번씩 다시 잰 것으로는 버전 효과와 실행 간 흔들림을 가를 수 없어서, 평균에 묻지 않고 여기 기록해 둬요. 2.1.322(Claude Fable 5.2)는 같은 버전 대조를 돌리지 않아서, 그 행과 다른 Claude 행의 비교엔 모델과 CLI 버전이 섞여 있어요.
<!--/bn-block-->

**Antigravity CLI 버전 대조.**
<!--bn-block:agy-control-ko-->
Gemini 4 Argon 은 Antigravity CLI 1.3.6/1.4.5/1.4.7/1.5.0, Gemini 4 Carbon 은 1.5.5, Gemini 4 Hydrogen 은 1.5.7, Gemini 4 Neon 은 1.5.7 로 쟀고, Gemini 3.1 Pro, Gemini 3.8 Flash 는 CLI 버전을 기록하기 전에 쟀어요(2026-09-30 어댑터 탐침 때 1.2.13). 버전 자체를 보려고 기존 Gemini 3.8 Flash 칸 9개(aim 1, 2, 3 × low / medium / high)를 1.3.6 으로 한 번씩 다시 재서 공개된 n=3 평균과 비교했어요: 비용 0.80×(기하평균 · 9칸 중 7칸이 ±20% 동률 띠 안) · 시간 1.43×(띠 안 1칸 · effort 별 low 0.93×, medium 1.79×, high 1.77×). 다시 잰 9회 중 9회가 도달했고, 공개 칸과 도달이 같아요. 라운드 시작 전 CPU 사용률 평균은 다시 잰 실행 24%, 원래 실행 29%라 기계 부하로는 느려진 시간을 설명하지 못해요. 읽는 규칙: Gemini 4 Argon, Gemini 4 Carbon, Gemini 4 Hydrogen, Gemini 4 Neon 행과 옛 Gemini 행 사이에서 비용 축은 비교적 안전하지만, 시간 축에는 하네스 버전 차이와 측정 날짜·서버 상태 차이가 섞일 수 있어요. 9칸을 한 번씩 잰 것으로는 버전 효과와 날짜·서버 상태를 가를 수 없어요.
<!--/bn-block-->

**Codex 환경 대조.**
<!--bn-block:codex-control-ko-->
GPT-6.3 Astra 는 codex-cli 0.177.3 으로, 다른 측정 기계에서(기록상 논리 CPU 24개 — 다른 Codex 행은 16개) 쟀고, GPT-6.2 Astra · GPT-6.2 Sol 은 codex-cli 0.169.1 로 쟀어요. 그 환경 변화를 재려고 기존 GPT-6.2 Astra 칸 18개(aim 1–6 × low / high / max)를 0.177.3 으로 GPT-6.3 Astra 행과 같은 기계에서 한 번씩 다시 재서 공개된 n=3 평균과 비교했어요: 비용 0.79×(기하평균 · 18칸 중 4칸이 ±20% 동률 띠 안 · effort 별 low 0.74×, high 0.75×, max 0.88×) · 시간 0.90×(띠 안 12칸 · effort 별 low 0.86×, high 0.91×, max 0.93×). 다시 잰 18회 중 18회가 도달했고, 공개 칸과 도달이 같아요. 이 대조군이 재는 건 환경 변화 전체예요 — 더 새 Codex 클라이언트와 다른 측정 기계가 같이 바뀌어서, 둘을 가를 수 없어요(그래서 두 기계의 CPU 사용률도 견주지 않아요). 같은 환경에서 GPT-6.3 Astra(공개 칸 평균, n=3) ÷ 다시 잰 GPT-6.2 Astra: 비용 low 1.15× · high 1.34× · max 0.66×, 시간 low 1.27× · high 1.37× · max 0.66×(effort 마다 6칸의 기하평균 · 전체 18칸으로는 비용 1.01× · 시간 1.04×). 읽는 규칙: 찾은 것 4 의 GPT-6.3 Astra ÷ GPT-6.2 Astra · GPT-6.3 Astra ÷ GPT-6 Astra 짝은 서로 다른 환경(클라이언트 버전과 측정 기계)에서 잰 실행을 비교해서, 모델 차이에 이 환경 효과가 섞여 있어요. 모델끼리는 위의 같은 환경 비가 더 가까운 비교예요 — 다만 18칸이고 이전 행 쪽은 칸마다 한 번 잰 값이에요.
<!--/bn-block-->

**복원한 비용.**
<!--bn-block:restored-ko-->
실행 2회는 비용을 세션 기록의 마지막 누적 토큰 수 × 공개 가격으로 복원했어요: aim 4 의 GPT-5.6 Luna medium 1회차($0.02 — 세션이 작업을 마친 뒤 용량 오류를 돌려줘서 마지막 사용량 이벤트가 러너에 오지 않았어요); aim 5 의 GPT-5.6 Luna max 3회차($0.19 — 작업은 이미 끝났는데 라운드가 90분 예산에 걸렸어요 — 세션 기록의 마지막 30분에 이벤트가 없어요(응답 스트림 정체). 이 실행의 시간에는 그 정체가 들어 있어요). GPT-6.3 Astra 의 1회차 30칸은 실행 때 단가표에 그 모델 행이 없어서, 실행 뒤에 기록에 남은 라운드별 토큰 사용량 × 공개 단가로 비용을 계산했어요 — 러너의 가격 계산식 그대로이고, 단가 행이 있던 실행에서는 기록된 비용과 정확히 같아요.
<!--/bn-block-->

**출력 상한.**
<!--bn-block:cap-ko-->
Claude Code 의 기본 출력 상한(응답당 64,000 토큰)이 6칸에서 라운드 41개를 끝냈어요: aim 5 의 Sonnet 5 max(라운드 2개 중 1개 · 실행 3회 중 1회 · 뒤 라운드에서 도달), aim 6 의 Opus 4.8 xhigh(라운드 10개 중 7개 · 뒤 라운드에서 도달), aim 6 의 Opus 4.8 max(라운드 9개 중 6개 · 실행 3회 중 2회는 뒤 라운드에서 도달), aim 6 의 Sonnet 5 high(라운드 4개 중 4개 · 실행 3회 중 1회 · 그 실행은 도달 못 함), aim 6 의 Sonnet 5 xhigh(라운드 12개 중 11개 · 도달 못 함), aim 6 의 Sonnet 5 max(라운드 12개 중 12개 · 도달 못 함). 생각하는 도중에 응답 자리가 다 찼어요. 나머지 Claude Code 행(Fable 5 · Fable 5.1 · Fable 5.2 · Haiku 4.5 · Haiku 5.5 · Opus 5 · Opus 5.5 · Sonnet 5.5)은 어느 실행도 상한에 걸리지 않았어요. 상한은 하네스 기본값 그대로 뒀어요 — 상한에 걸린 칸들은 하네스가 나오는 그대로 잰 값이고, 여기서 도달하지 못한 칸은 모델보다 기본 상한에 대해 더 많이 말해요.
<!--/bn-block-->

### 쓰이는 곳

- [Superscalar.md §5.1.5](Superscalar.md) — 티어 안에서 모델을 고를 때 신뢰비용이 어떻게 들어가는지.
- [`plugins/superscalar/model-registry.json`](plugins/superscalar/model-registry.json) — effort 안내와 잰 모델마다의 사내 측정 항목이 이 측정을 인용해요.
- 웹 버전: [docs/superscalar-bench.html](https://soliestre.github.io/EstreGenesis/superscalar-bench.html).
