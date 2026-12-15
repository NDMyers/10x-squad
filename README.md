# 10x-squad

Standalone installer for the 10x Squad workspace customization — Vivaldi (orchestrator), nine
skills, and a dependency-free deterministic control runtime. The skills include six personas
(Einstein, Peter, Linus, Cobalt, Sentinel, Ralph) plus `10x-squad-configure-tiers` for work-tier
model, reasoning, and context routing, `10x-squad-toggle-ui` for the live Workflow Monitor and
`10x-squad-configure-review-automation` for [automated PR reviews](#automated-pr-reviews).

Ships to **GitHub Copilot**, **Codex** (Codex CLI and the ChatGPT desktop app), **Claude Code**
(the `claude` CLI and the Claude desktop app's Code tab), and **Google Antigravity** (the `agy` CLI
and the Antigravity desktop application).

Requires Node.js ≥ 20. No runtime dependencies. Works on Windows, macOS, and Linux.

---

## Install

```
git clone <this repo> && cd 10x-squad
node bin/10x-squad.js install --directory <workspace-root>
```

```
Usage: 10x-squad <command> [options]

Commands:
  install
  uninstall
  validate-handoff
  validate-review
  verify-build
  partition-plan
  build-packet
  review-packet
  learn
  advance-phase
  validate-project
  transition-project
  generate-registry
  render-board
  serve-board
  toggle-ui
  open-dashboard
  detect-surface

  -d, --directory <path>   Target project directory (default: cwd)
  --harness <name>         copilot | codex | claude | antigravity | all (default: all)
  -h, --help               Show help
  -v, --version            Show version
```

Re-running is idempotent, and unrelated `.github/` / `.agents/` / `.claude/` customizations in the target
workspace are preserved — the installer only writes the files it owns. It **never** touches model
routing config (see [Model routing](#model-routing)).

### Workflow Monitor models

The monitor shows the configured model, reasoning effort, and context setting for each
persona, not the models that happened to run. Expand **Model routing** to see all six
profiles. Vivaldi's parent advisory is a recommendation, not the parent session's model.

To select a dashboard harness explicitly, use its exact surface ID (for example
`copilot-cli` or `codex-app`, not the install target `copilot` or `codex`):

```bash
npx 10x-squad open-dashboard --project 10x-squad-artifacts/projects/my-task --harness copilot-cli
```

For a project outside `10x-squad-artifacts/projects/`, add `--workspace-root <workspace>`.
`open-dashboard` saves the selection for that project. A successful `advance-phase --harness <id>`
can establish an initial selection, but never replaces one already saved. Without a saved
selection, the monitor can display a sole configured harness; with multiple harnesses it lists
the candidates and asks you to choose. The workspace profile takes precedence over the same
harness's global profile. `render-board` and `serve-board` accept the same flags for a
one-off view without changing the saved selection. None of these commands changes dispatch.

Keep the generated `.board-routing.json` and `.board-routing.initial.json` files local;
do not commit them. For the standard project layout, new records use the project's current
workspace rather than storing its absolute path. Custom roots and older records can contain
absolute paths. After moving a workspace with such a record, reopen the dashboard with
`--harness <id> --workspace-root <current-workspace>` to refresh it.

### What each harness installs

`--harness` here selects **install targets** — which files land where. It is a different axis from
the routing surface key described under [Model routing](#model-routing); don't confuse the two.

| `--harness` | Entrypoint | Files written |
|---|---|---|
| `copilot` | `10x-squad` custom agent | `.github/agents/10x-*.agent.md`<br>`.github/skills/10x-*/` |
| `codex` | `$10x-squad-vivaldi` skill | `.agents/skills/10x-squad-vivaldi/SKILL.md`<br>`.agents/skills/10x-squad-vivaldi/agents/openai.yaml`<br>`.agents/skills/10x-*/` |
| `claude` | `/10x-squad` skill | `.claude/skills/10x-squad/SKILL.md`<br>`.claude/agents/10x-*.md`<br>`.claude/skills/10x-*/` |
| `antigravity` | `/10x-squad` skill | `.agents/skills/10x-squad/SKILL.md`<br>`.agents/agents/10x-*.md`<br>`.agents/skills/10x-*/` |
| `all` *(default)* | all four | all four trees (shared `.agents/skills/10x-*/` deduplicated) |

Each skill installs as a complete package — `SKILL.md` plus its nested `scripts/`, `references/`,
and `agents/` directories. Vivaldi is not copied but *composed* per harness from `assets/vivaldi/`,
so every entrypoint stays derived from one body. Every install also writes the shared
`.10x-squad/runtime/` control scripts. A harness-specific uninstall preserves this runtime (and any
shared `.agents/skills/10x-*/` skills still used by another installed harness); an all-harness
uninstall removes it while preserving `.10x-squad/model-routing.json`.

When the target is the user's home directory, a Copilot install also mirrors its agents to
`~/.copilot/agents/` and its complete skills to `~/.copilot/skills/`, and an Antigravity install
mirrors its skill and agents to `~/.gemini/config/skills/` and `~/.gemini/config/agents/`, where
their user-level CLIs and desktop apps discover personal customizations. Uninstall removes those owned
mirrors and leaves unrelated files intact. Workspace installs do not create the home-only mirrors.
A Claude install into the home directory needs no mirror: `~/.claude/skills/` and `~/.claude/agents/`
are Claude Code's own user-level roots, so `--directory ~ --harness claude` makes `/10x-squad`
available in every project.

### Verify the install

```
ls <workspace-root>/.github/agents/10x-squad.agent.md          # copilot
ls <workspace-root>/.agents/skills/10x-squad-vivaldi/SKILL.md  # codex
ls <workspace-root>/.claude/skills/10x-squad/SKILL.md          # claude
ls <workspace-root>/.agents/skills/10x-squad/SKILL.md          # antigravity
```

Then open the workspace in the harness and invoke the orchestrator — `@10x-squad` on Copilot,
`$10x-squad-vivaldi` on Codex, `/10x-squad` on Claude Code or Antigravity. It introduces itself before doing anything; if it doesn't, the skill
didn't load.

---

## Harness notes

### GitHub Copilot

Vivaldi installs as a first-class custom agent, so it can be selected as the primary agent for a
session. Personas dispatch as subagents.

Explicit reasoning and context values are supported on **Copilot CLI** today. **VS Code** — and any
harness the resolver doesn't recognize — accepts `auto`/`auto` only.

If a scoped persona is unavailable, CLI can use its generic fallback agents. VS Code's `Explore`
fallback is read-only and can only handle Einstein, Peter, or Sentinel; reinstall and reload the
scoped agents before dispatching Linus, Ralph, or Cobalt.

### Codex

One Codex install serves **two surfaces**: the Codex CLI (`codex-cli`) and the ChatGPT desktop app
(`codex-app`, launched with `codex app <path>`). Both are supported. Each keeps its **own** routing
profile, because the surfaces run different engine builds and their spawnable model sets drift
independently. Vivaldi detects which surface it is on at runtime and resolves the matching profile;
if that profile is missing it stops rather than borrowing the other surface's.

Codex has no flag to boot the primary session as a custom agent, so Vivaldi ships as a skill invoked
at the **root** session (`$10x-squad-vivaldi`); persona subagents spawn at depth 1 from there.

No feature flag is needed — the per-dispatch `model` / `reasoning_effort` actuator is available by
default on both surfaces. Vivaldi sets `allow_implicit_invocation: false`, so it never fires on an
unrelated request and does not appear in the ambient skill list; invoke it by name.

Evidence, probe records, and known surface limits: [`docs/codex-harness-spike.md`](docs/codex-harness-spike.md).

### Claude Code

One Claude install serves **two surfaces**: the terminal CLI (`claude-cli`, including `claude -p`) and
the Claude desktop app's Code tab (`claude-desktop`). Each keeps its own routing profile. Vivaldi runs
`control.js detect-surface` (it reads `CLAUDECODE` and `CLAUDE_CODE_ENTRYPOINT`) and stops on any
entrypoint it has no evidence for, such as an IDE extension, rather than guessing. A `claude`
started from a shell *inside* the desktop app inherits the app's entrypoint and resolves the
desktop profile; unset `CLAUDE_CODE_ENTRYPOINT` first if you want the CLI profile.

- **Vivaldi is the `/10x-squad` skill**, because it must run in the main conversation: Claude Code
  subagents cannot dispatch subagents. It is `disable-model-invocation`, so it only runs when named,
  and its `allowed-tools` pre-approve the runtime and resolver commands so routing runs unattended.
- **Personas are real subagents** (`.claude/agents/10x-*.md`) with scoped tools. Einstein, Peter, and
  Sentinel can only read; Cobalt can also run commands; Linus and Ralph can edit. Vivaldi dispatches
  them by `subagent_type` with a per-dispatch `model` and `effort`, and runs Cobalt and Sentinel in
  parallel.
- **Models are the dispatch tool's aliases** (for example `opus` or `sonnet`), read live from the
  tool's own rejection message by `/10x-squad-configure-tiers`. An alias follows its model family as
  new versions ship.
- **New personas need a new session.** Claude Code loads `.claude/agents/` at session start, so
  start a fresh session after installing or upgrading.
- On Windows, Claude Code runs its Bash tool through Git Bash, so the same commands work on every OS.
  Without an integrated browser, the Workflow Monitor opens through `control.js open-dashboard` in
  the OS default browser.

Evidence, probe records, and known surface limits: [`docs/claude-code-harness-spike.md`](docs/claude-code-harness-spike.md).

### Google Antigravity

One Antigravity install serves **two surfaces**: the `agy` CLI (`antigravity-cli`) and the
Antigravity desktop application (`antigravity-desktop`). Both keep separate routing profiles. Vivaldi
runs `control.js detect-surface --family antigravity` (reading `ANTIGRAVITY_AGENT`,
`ANTIGRAVITY_APP_DATA_DIR`, `ANTIGRAVITY_AGENTAPI_EXE`, and `__CFBundleIdentifier`) and stops rather
than guessing if the surface cannot be determined.

- **Vivaldi is the `/10x-squad` skill** under `.agents/skills/10x-squad/SKILL.md` (mirrored to
  `~/.gemini/config/skills/` on home-directory installs).
- **Personas are real custom subagents** (`.agents/agents/10x-*.md`, mirrored to
  `~/.gemini/config/agents/` on home-directory installs) with `subagent: true`, `mainAgent: false`,
  and least-privilege Antigravity `tools` lists. No `model:` pin is written in frontmatter.
- **Models encode reasoning effort in their catalog slugs** (discovered live via `agy models` or
  `swarm` `models` action), so per-dispatch `reasoning_effort` and `context_tier` remain `auto`.

Evidence and surface notes: [`docs/antigravity-harness-spike.md`](docs/antigravity-harness-spike.md).

---

## Automated PR reviews

After installing or upgrading, invoke **`/10x-squad-configure-review-automation`**
(`$10x-squad-configure-review-automation` on Codex) in a trusted workspace. For example:

> Check for my GitHub review requests and Teams review pings for `example/service` every
> 30 minutes during working hours. Review at most two PRs per run. Use my existing squad
> routing and ask me before posting either verdict.

The [setup skill](assets/skills/10x-squad-configure-review-automation/SKILL.md) checks the
actual harness before saving anything. It needs **native local Automations** (for example,
in the Copilot app or VS Code Agents), a stable squad installation, private run history,
reviewer dispatch and an authenticated GitHub CLI (`gh api --paginate --slurp`). Installing
skills alone does **not** schedule, enable or run a job. Unsupported hosts stop rather than
install a background service.

- Select exact GitHub.com repositories. One scheduled job polls for direct GitHub reviewer
  requests, explicit Teams review requests in a DM or personal @mention with a PR link, or
  both. The first poll includes outstanding requests and recent pings.
- Teams discovery uses the agent's read-only **Work IQ** search. The agent checks each
  request's sender, recipient, review intent, timestamp and links; the runner checks the
  repository allowlist, time window and live GitHub PR. Ambiguous pings are skipped.
  A limited or unavailable search is reported privately, not as proof of no requests.
  Direct GitHub requests still run if enabled. There are no Teams writes.
- Cobalt reviews the diff; Sentinel joins for sensitive or complex changes. Use the host's
  native reviewer settings, existing squad tiers or exact review-only models. The latter
  don't change your normal model routing. Reviewers never execute the PR.
- **Confirmation is the default.** A private proposal includes the command to confirm it.
  Opt in separately to automatic `APPROVE` and/or `REQUEST_CHANGES` under your GitHub
  identity. These are real reviews that may affect merging. The helper rechecks identity,
  eligibility and revision before posting. It never opens or merges a PR.

**Cost and availability:** even empty polls can consume tokens/AI credits. Larger diffs,
more reviewers and new commits increase usage. The per-run PR cap is not a spending limit.
This is polling, not a webhook: keep the machine awake and host available. A ping can age
out of the selected lookback window.

Profiles, proposals and duplicate-prevention records are personal to the machine, under
`$XDG_STATE_HOME/10x-squad/review-automation` (default `~/.local/state/10x-squad/review-automation`).
Both sources share a claim per reviewer, repository, PR and head SHA. Interrupted claims and
uncertain submissions require inspection, not an automatic retry. Use native Automations to
pause or remove the job before uninstalling; uninstall leaves these records and jobs alone.

---

## Model routing

Routing is a **(persona, work tier)** coordinate: six dispatchable personas × five work tiers, so 30
cells, each a profile combining one exact model, one reasoning choice, and one context choice.
Vivaldi resolves **each persona's own** profile on every dispatch through the installed resolver
script, and announces what it picked.

That split matters because tier alone conflates two things: how hard the task is, and how much
reasoning the role needs. On a Complex task, Einstein and Cobalt — who draft the plan and gate the
work — earn a frontier model at high effort. Linus, working from a good spec and a good review, does
not.

Thirty questions would be a miserable setup, so the configure skill offers four entry paths that all
write the same fully explicit matrix:

| Path | Answers | What you pick |
|---|---|---|
| **Role lanes** *(recommended)* | 3 | one model + a tier-stepped effort curve per lane — Thinker (`einstein`, `peter`), Builder (`linus`, `ralph`), Reviewer (`cobalt`, `sentinel`) |
| Default-all | 1 | one profile for every persona and tier |
| Per work tier | 5 | one profile per tier, broadcast across personas |
| Full matrix | 30 | every cell individually |

No lane, role, or inheritance marker is ever stored — the paths differ only in how much they ask.

**Vivaldi gets an advisory row, not an assignment.** It always runs as the root session and cannot
select its own model, so the squad can record and announce a recommended parent model per tier, warn
if the running session differs, and nothing more. It never blocks, and leaving it unset is fine.

Run **`/10x-squad-configure-tiers`** inside the harness to write a profile. It stores to:

| Scope | Path |
|---|---|
| workspace | `<workspace>/.10x-squad/model-routing.json` |
| global | `$XDG_CONFIG_HOME/10x-squad/model-routing.json` (default `~/.config/10x-squad/`, on Windows too) |

**Reinstalling never touches these files.**

Profiles are keyed by **routing surface** — a finer-grained identifier than the installer's
`--harness`, because dispatch capability differs across surfaces of the same product:

| Surface key | Reasoning effort | Context tier |
|---|---|---|
| `copilot-cli` | `auto` `low` `medium` `high` `xhigh` | `auto` `default` `long_context` |
| `codex-cli` | `auto` `low` `medium` `high` `xhigh` `max` `ultra` | `auto` |
| `codex-app` | `auto` `low` `medium` `high` `xhigh` `max` `ultra` | `auto` |
| `claude-cli` | `auto` `low` `medium` `high` `xhigh` `max` | `auto` |
| `claude-desktop` | `auto` `low` `medium` `high` `xhigh` `max` | `auto` |
| `antigravity-cli` | `auto` | `auto` |
| `antigravity-desktop` | `auto` | `auto` |
| anything else (incl. `copilot-vscode`) | `auto` | `auto` |

Configure each surface you actually use. A missing profile is a hard stop, not a fallback.

Two rules worth knowing before you configure:

- **`auto` is not inheritance.** A runtime `auto` omits only its corresponding dispatch argument. It
  is not Copilot model Auto, and it is not "inherit from the parent".
- **Model identifiers must be exact and current.** Spawnable model sets drift; the skill re-acquires
  the live catalog rather than trusting a cached list, and rejects `auto`/`inherit` as assignments.
- **Personas are still model-agnostic.** The persona is a coordinate Vivaldi passes to the resolver,
  never metadata inside a persona skill. No persona file pins a model.
- **Existing configs keep working.** A stored schema-v1 or v2 profile applies its single tier row to
  every persona, exactly as it always routed. The next successful write upgrades the file to schema
  v3; nothing forces you to reconfigure.

Operator guide: [`docs/model-tier-configuration.md`](docs/model-tier-configuration.md) ·
harness evidence: [`docs/model-routing-harness-spike.md`](docs/model-routing-harness-spike.md).

---

## Repository layout

```
assets/vivaldi/         Vivaldi's single source: core.md (harness-agnostic body)
                        + dispatch-<harness>.md + frontmatter-<harness>.yml
assets/skills/10x-*/    nine skills, installed as complete packages
assets/runtime/         installed trace, state, transition, and registry controls
lib/compose.js          renders each harness entrypoint from assets/vivaldi/
lib/installer.js        per-harness asset manifest + recursive copy logic
bin/10x-squad.js        CLI: 10x-squad install [-d <dir>] [--harness <name>]
test/                   node --test suites (npm test runs full discovery)
evals/                  deployment parity check + Copilot/Codex/Claude JSONL eval harness
docs/                   harness spikes, model-tier operator guide
docs/review/            squad review, architecture, eval plan, learning notes
```

## Deterministic controls

Installed Vivaldi entrypoints invoke `.10x-squad/runtime/control.js` for invariants that do not
require model judgment:

```
node .10x-squad/runtime/control.js validate-handoff --spec <spec.md> [--brief <brief.md>] [--build <build.md>]
node .10x-squad/runtime/control.js validate-project --project <project-directory>
node .10x-squad/runtime/control.js transition-project --project <project-directory> --state <next-state.json> --expected-updated-at <current-timestamp>
node .10x-squad/runtime/control.js generate-registry --projects-root <projects-directory> --output <PROJECTS.md>
node .10x-squad/runtime/control.js record-cost --project <project-directory> [--since <ISO time>] [--session-id <id> | --events <events.jsonl>] [--overwrite true]
node .10x-squad/runtime/control.js resume-pack --project <project-directory> [--workspace-root <dir>] [--note <text>] [--write true]
node .10x-squad/runtime/control.js context-metrics --file <transcript> [--harness copilot|claude|codex] [--thresholds 200000,272000]
node .10x-squad/runtime/control.js lint-dispatch --file <payload> [--against <files>] [--strict true]
```

`record-cost` rebuilds `cost.md` from the Copilot session log (`events.jsonl`): credits, calls, peak
context, premium-rate calls and compactions per dispatch, and the cost of each stretch between
prompts. It counts every turn of a dispatch, including resumed ones that dispatch results never
report. It finds the session from `COPILOT_AGENT_SESSION_ID` unless `--session-id` or `--events` is
given, never replaces a hand-written `cost.md` without `--overwrite true`, and returns
`TELEMETRY_UNAVAILABLE` when no log exists, in which case rows are kept by hand. Pass
`--record-cost true` to `advance-phase` to refresh it at each transition. Other harnesses record no
usage this way and keep the hand-written rows.

The project registry supports gradual migration: directories without `project.json` remain visible
as `UNMANAGED`, but must receive validated state before the squad resumes them.

`advance-phase --harness <surface> --workspace-root <workspace>` resolves the next persona profiles
before updating project state. Missing, broken, or invalid routing blocks the transition and is
reported in `next_dispatches`; omit `--harness` only when routing is not needed. Resolver discovery
prefers the active harness's install and can skip an older copy lacking the current API.

The review gate checks existing SonarQube changed-file coverage even when Ralph runs tests in
parallel. Coverage must be greater than 80%; an evidenced result at or below 80% blocks approval.
`advance-phase` routes verified blocking findings back to BUILD and spec disputes back to PLAN,
instead of advancing to TEST or DELIVER. Unavailable or stale coverage is reported as an advisory
finding, without rerunning tests.

The Workflow Monitor estimates agent and stage durations from phase transitions and artifact
timestamps. Its `telemetry.json` records observed or inferred rework loops; durations and loops
cannot reconstruct transitions that occurred before monitoring began. Parallel verification is
counted as elapsed wall time, not the sum of overlapping agent durations. Invalid telemetry is
reported rather than silently discarded. Model profiles are shown as `unresolved` unless a harness
and valid routing configuration are supplied; Vivaldi's configured model is labeled as an advisory,
not the observed parent model.

## Learning from rework

Every harness installs the same Node.js learning runtime. Project transitions record rework,
disputes and delivery in the project's private `learning.json`. **Delivery is not acceptance.**
Explicit feedback distinguishes a correction from a scope change. Neither an event nor an imported
lesson changes the next dispatch.

Learning is manual by default. With a [one-time replay allowance](docs/learning.md#authorize-automatic-learning),
Vivaldi submits synthetic cases alongside each candidate. The runtime can then evaluate and
activate proven advisory checks without prompting you. The allowance counts **CLI jobs, not
credits**, across workspaces. Governing prompts, runtime changes and model routing still need
human review. At most three relevant actions per persona enter dispatches and build/review
packets, never the incident or transcript.

```
node .10x-squad/runtime/control.js learn --help
node .10x-squad/runtime/control.js learn policy
node .10x-squad/runtime/control.js learn report --projects-root 10x-squad-artifacts/projects
node .10x-squad/runtime/control.js learn list
```

[Learning guide](docs/learning.md): privacy boundaries, recorded and opt-in live evaluations,
promotion, retirement and portable bundles. The [display-scaling example](evals/learning/display-scaling/)
is a candidate, not a pre-approved rule.

## Builder checkpoints and context recovery

Builder budgets are checkpoint intervals, not deadlines to finish a task. Short follow-ups retain
the builder's context. When a work-order budget is exhausted with work left, context pressure
remains, the child is unavailable, or the user requests it, Vivaldi starts a new builder context
in the same workspace. Productive work continues without weakening acceptance criteria or
resetting review/retry counts or any user-approved total budget.

Before that switch, Linus saves compact disk memory in the project's `builder-state.md` (or
`10x-squad-artifacts/checkpoints/{task-slug}-builder.md` for Trivial/Lite continuations): requirements,
decisions, cumulative progress, failed approaches, dirty files, running commands, evidence and the
next action. The next builder reconciles this state with live code rather than replaying the old
transcript. Only one builder may write at a time; partial checkpoints never advance to review.
Native compaction can relieve context pressure when supported, but a normal follow-up is not a
reset. Unsupported fresh-context dispatch is reported as `CONTEXT_RESET_UNAVAILABLE`.

This is an orchestration/skill policy, not a new runtime compactor or enforced spend limit.
The checkpoint numbers and cost/quality benefit remain unvalidated. Fresh context can reduce
accumulated-history cost; it also has handoff and rereading overhead, and total cost still grows
with the amount of work. The budget-and-ceiling eval is paused in favor of comparing future real-work reports.

### Fresh orchestrator chats, voice, and dispatch packets

The orchestrator can also start fresh. At a gate boundary, under context pressure or after a long
idle gap, Vivaldi runs `resume-pack`, which rebuilds a short seed from `project.json` and the
artifacts (phase, next action, open questions, trace-ID ranges, workspace state, files to read) and
prints a one-line launch prompt. The user pastes it into a new chat; Vivaldi never claims a reset
that did not happen, and disk state outranks anything recalled. Compaction stays a fallback: after
one, Vivaldi revalidates from disk before acting.

A `voice` setting (`terse` by default, `plain`, `detailed`) controls prose only; findings,
`## Observed`, test results and trace IDs are never shortened. Dispatches follow a fixed packet
(Voice, Workspace, Read first, Constraints, Scope, Task, Return, Done when) that points to files
instead of pasting them; `lint-dispatch` measures size, duplication and boilerplate.

[docs/context-economics.md](docs/context-economics.md) holds the evidence for each choice, the
measured baselines, the pre-registered targets, and what remains unproven.

## Development

```
npm test                                  # full suite (Windows, macOS, Linux)
W="$(mktemp -d)"
node bin/10x-squad.js install -d "$W"
SQUAD_ROOT="$W" bash evals/check-sync.sh --source-only
DRY_RUN=1 REPS=1 EVAL_HARNESS=copilot-cli bash evals/run.sh smoke
```

On Windows, run the `bash` lines in Git Bash. The test suite finds Git Bash by itself (set
`TENX_BASH` to override); symlink tests skip unless Developer Mode is on. CI runs the suite on
Ubuntu, macOS, and Windows (`.github/workflows/test.yml`).

`check-sync.sh` recomposes Vivaldi and compares it against the deployed copy. Its exit code is the
total failure count, split into three categories with different owners: **SOURCE** (the invariant
below — must always be 0), **UPSTREAM** (corpay-agents copies lagging), and **PORT** (legacy Claude Code
command stubs, superseded by the `claude` install target). `--source-only` skips optional legacy distribution checks and exits on SOURCE
failures alone, making it suitable for CI. Without that flag the complete historical audit remains
available.

Real eval runs require `EVAL_HARNESS=copilot-cli|codex-cli|claude-cli|antigravity-cli`, an exact target-surface `EVAL_MODEL`,
and `EVAL_ROUTING_CONFIG` pointing to a `model-routing.json` containing that surface's persona
profiles. Each run installs the selected harness and routing config into its isolated fixture,
preserves uniquely addressed raw JSONL events under `evals/runs/`, and appends only observable
metrics to `evals/results.csv`; unavailable token or cost values remain blank rather than being
reported as zero. One eval process owns a results CSV at a time; use separate `RESULTS_CSV` paths
for concurrent suites.

On Copilot runs the CSV also records cost from the session's usage records (credits, credits by
persona, peak context, surcharge credits, compactions), and a task's `check.sh` may print
`QUALITY=<0 to 1>` to record a quality score. `EVAL_MAX_SECONDS` and `EVAL_MAX_CREDITS` stop a
runaway run and record that it was stopped, and `EVAL_SQUAD_ROOT` installs from a different squad
checkout. A results file written before these columns existed is refused; start a new one. The first
experiment built on this, budget and context ceiling against quality, is in
`evals/experiments/budget-and-ceiling/`.

## The source-of-truth rule

**This repo's `assets/` is the only place squad prompts are edited.** Deployed copies
(`<workspace>/.github/agents|skills/`, `<workspace>/.agents/skills/`, `<workspace>/.claude/`, corpay-agents) are build
outputs — never edit them in place. Vivaldi is doubly a build output: every harness entrypoint is
*composed* from `assets/vivaldi/`, so there is no checked-in copy of the assembled file to edit by
mistake.

History: until 2026-07-12 it was the other way around — the live `.github/` copy evolved (Sentinel,
traceability gates, Jun 1) while `assets/` sat at May 8, so running the installer would have *rolled
back* the best lineage and omitted Sentinel (absent from the manifest). That lineage was adopted back
into `assets/` and the manifest fixed; this repo was git-initialized the same day, so `.bak` files
are retired as a versioning mechanism.
