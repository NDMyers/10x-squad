# Learning from rework

Use `node .10x-squad/runtime/control.js learn` in an installation, or `node bin/10x-squad.js learn`
in this checkout. The examples use the latter. All commands use Node 20+ without a shell adapter,
Git, a database, a running monitor or access to a chat transcript. Replace uppercase placeholders
with your choices or the returned values.

## Authorize automatic learning

**Manual by default.** To delegate evaluation and activation of advisory checks, authorize an
exact CLI, model and total job allowance once. The following example authorizes up to 40 CLI
invocations. It does **not** set a dollar, token or credit limit; a single CLI job can make
multiple model calls. If you need a hard monetary cap, leave automatic learning off.

```
node bin/10x-squad.js learn policy --mode auto --harness copilot-cli --model MODEL --max-jobs 40
```

Use `copilot-cli`, `claude-cli`, `codex-cli` or `antigravity-cli`. This authorizes sending
synthetic prompts and matched advice to that provider from **all workspaces sharing your personal
library**. Use this only with trusted installations and projects. No credentials, cases or
commands are taken from a lesson bundle. `learn policy` shows the current authorization and
remaining jobs. To stop new launches:

```
node bin/10x-squad.js learn policy --mode manual
```

Vivaldi supplies the draft and suite in one `learn propose --suite` command. No daemon,
schedule or separate review of every lesson is needed. The command runs the comparison itself;
Vivaldi can run it in the background. No suite, no automatic spend. Recording, importing,
reading, matching and routine project transitions never launch an evaluation.

* A two-case suite needs four jobs, one before and one after per case. The whole suite is
  reserved atomically before the first launch. If it doesn't fit, the candidate stays pending
  (`budget_exhausted`). Raise the **total** explicitly to allow more work. Restarting, switching
  providers, changing workspaces or toggling manual mode never replenishes it.
* Each definition gets at most one automatic attempt. Reserved jobs count even on errors or
  interruption, since actual provider spend may be unknown. Revocation stops subsequent jobs and
  prevents activation, but cannot cancel an already running provider call. A failed attempt can
  still be evaluated manually. Explicit `evaluate --live true` is a separate authorization
  **outside** this allowance; never use it as an automatic fallback.
* A passing live comparison can automatically activate only a new `advisory` check.
  Use a single optional check beginning with a verb such as "Verify", "Check" or "Compare".
  Ambiguous wording, `prompt` (including legacy drafts with no target), `runtime` and `routing`
  stay subject to human review (`review_required`). `learn proposals` lists pending decisions;
  `learn list --id LESSON_ID` records policy decisions as `by: "policy"`. Recorded answers
  cannot trigger automatic activation. A lesson never edits governing instructions, code or
  model settings.

## What persists

| Scope | Contents | Boundary |
|---|---|---|
| Project | `learning.json`, existing evidence, private drafts and replay cases | One directory per run. Never transfer the directory as a lesson. |
| Personal | `10x-squad/learning/library.json` under `XDG_CONFIG_HOME` or `os.homedir()/.config` | Shared by installations using that config directory; not an installer asset. Contains generalized definitions, opaque evidence IDs, replay scores, lifecycle history, explicit feedback and the optional allowance and reservations. |
| Squad | `assets/runtime/learning/squad.json` in the source release | Reviewed, versioned definitions installed with the runtime. Initially empty. Personal retirement also masks shipped lessons. |

Private means **local to the project**, not encrypted or automatically ignored by Git. Keep the
artifact directory out of commits. Never put private material in a definition, a task tag or a
live replay. The runtime restricts fields and prose; it cannot determine whether a sentence
describes proprietary business logic. Review the generalization before staging or sharing it.

### Record an incident

After a successful state commit, both `transition-project` and `advance-phase` capture
`REVIEW -> BUILD` as `review-rework`, `REVIEW -> PLAN` as `spec-dispute`, `TEST -> BUILD` as
`test-rework`, and completion as `delivered`. The returned `learning.id` identifies the event.
The log holds the transition and relative evidence pointers, not a copy of the evidence. A return
to BUILD is not by itself proof of a mistake. A capture error is reported in `learning` and
does not undo the commit. Do not repeat a successful transition to repair a log.

Use an existing project directory, or a separate empty directory per lightweight task:

```
node bin/10x-squad.js learn record --project PROJECT --signal correction --key first-feedback
node bin/10x-squad.js learn report --project PROJECT
```

`record` returns `id`. Identical events are deduplicated; use a distinct `--key` for a second
occurrence. An optional `--note` stays in that project's log. Additional signals are `accepted`,
`scope-change`, `deliberation-dispute`, `no-progress` and `cost-overrun`. Record acceptance only
when the user says so. `learn report --projects-root DIR` counts runs in immediate subdirectories.
The acceptance rate is the fraction of runs with explicit feedback that were accepted without a
correction. A later acceptance does not erase a correction. No feedback means unknown, not success.

### Propose a transferable lesson

Vivaldi or a person extracts the cause and a concrete corrective action. A confirmed incident,
not an acceptance or scope change, can support a candidate. Use the synthetic
[lesson](../evals/learning/display-scaling/lesson.json) and [suite](../evals/learning/display-scaling/suite.json)
as format examples:

```
node bin/10x-squad.js learn propose --project PROJECT --event EVENT_ID --input evals/learning/display-scaling/lesson.json
node bin/10x-squad.js learn list
```

The result's `lesson.id` identifies the normalized definition. Reordered tags or personas
don't create a second lesson. Independent events increase `evidence_count`; repeating an event
doesn't. Changing the action creates a different candidate with no inherited approval.
Use one to six required lowercase `applies_to` tags, the persona routing keys, and at most
200 characters each for `lesson` and `action`. `target` distinguishes optional `advisory` guidance from `prompt`, `runtime` and `routing`
proposals. To use a standing allowance, include `--suite SUITE.json` on `propose`. Omit it to
stage only. If the policy is manual, even a supplied suite won't run automatically.

### Replay before and after

A v1 suite has 2-20 distinct JSON-answer scenarios. Include a case where the candidate reaches
the intended persona and an unrelated case for a targeted persona. The runner compares the
current active library with that same library plus the candidate, using the actual bounded
matcher. The grader keeps `expected` private. Use synthetic scenarios that the original failure
would miss; don't ask whether the agent received a reminder.

For any harness, prepare unlabeled jobs and supply **observed** answers:

```
node bin/10x-squad.js learn prepare --id LESSON_ID --suite SUITE.json --output jobs.json
node bin/10x-squad.js learn evaluate --id LESSON_ID --suite SUITE.json --responses answers.json
```

Run each job independently with the **same** harness, model, effort and starting conditions.
Show only the job's `persona`, `advice` and `prompt`, not the suite, other answers or the
project. Return `{"schema_version":1,"answers":[{"id":"JOB_ID","answer":["A","C"]}]}` with
one row per job. Use the actual JSON value, not a self-assessed pass flag. Unknown, missing,
duplicate and stale job IDs are rejected. The runtime scores responses, not their provenance:
review the originals before relying on a recorded run.

Optionally include top-level `cost_unit` (`credits` or `usd`) and measured numeric `cost` and
`duration_ms` on **every** answer. Omit all three when unavailable. Only target jobs contribute
to the efficiency comparison.

Alternatively, with explicit authorization to spend credits and send the synthetic prompts and
matching advice to the chosen provider:

```
node bin/10x-squad.js learn evaluate --id LESSON_ID --suite SUITE.json --live true --harness copilot-cli --model MODEL
```

Supported CLI adapters: `copilot-cli`, `claude-cli`, `codex-cli`, `antigravity-cli`. Each job
starts a separate native CLI process in a fresh temporary directory (two invocations per case,
120-second timeout each). The CLI must be installed, authenticated and directly executable;
use recorded answers for desktop-only environments and shell-only launchers. A temporary
directory is not a security sandbox. Only use trusted synthetic suites. The runner does not
grant blanket tool permissions. Nonzero exits and non-JSON responses abort scoring.

The grader compares exact JSON values, including array order. **Every after-case must pass,
and controls must pass both times.**
At least one targeted failure must be fixed, or an already perfect result must cost less **and**
take less time. Missing metrics never count as savings. A scored non-improvement exits 1 and
remains in history; invalid input or a failed adapter exits 2. These are decision probes, not
proof of production quality, causality or savings on a different model. Recheck representative
real work before changing a shared default.

### Review, activate and retire manually

```
node bin/10x-squad.js learn proposals
node bin/10x-squad.js learn list --id LESSON_ID
node bin/10x-squad.js learn approve --id LESSON_ID --evaluation EVALUATION_ID
node bin/10x-squad.js learn activate --id LESSON_ID
node bin/10x-squad.js learn match --persona ralph --tags responsive-ui,display-scaling
```

The operator reviews the proposed text and results, then explicitly approves the latest
successful `lesson.evaluation.id`. Approval alone doesn't inject advice. A new scored replay
requires renewed approval. If the active baseline changes before activation, replay again.
The commands are the operator's trust boundary, not an identity or signature service.

Match requires the recipient and **all** tags. Tags match explicit labels, whole words or
phrases in unfenced spec text, or file extensions and common language names in the file plan.
Use `--spec FILE` instead of or alongside `--tags`. The persona determines its phase. More
specific lessons rank first, breaking ties by stable ID. At most three actions are returned.
`advance-phase` returns `next_lessons.by_persona`; shared review packets contain only advice
for both reviewers. A broken library reports `LEARNING_UNAVAILABLE` without changing the gates.

Record **observed** impact, not impressions inferred from a match. Only the event fingerprint,
lesson ID, persona and signal cross into the personal library. `learn list` reports the counts.

```
node bin/10x-squad.js learn record --project PROJECT --signal helpful --lesson LESSON_ID --persona ralph
node bin/10x-squad.js learn record --project PROJECT --signal recurred --lesson LESSON_ID --persona linus
node bin/10x-squad.js learn retire --id LESSON_ID
```

Retirement suppresses future selection, not historical packets. Regenerate stale packets.
To replace a retired lesson, propose revised text and evaluate it again.

### Move between machines

```
node bin/10x-squad.js learn export --output approved.json
node bin/10x-squad.js learn import --input approved.json
```

Export writes only active definitions, optionally filtered by `--id`, to a **new** file.
It never carries a budget, provider authorization or approval history.
Import validates the entire v1 bundle first. New items enter as candidates, not approvals.
Reimport neither reactivates retired items nor resets existing history. No background sync
occurs. To distribute a proven rule with the squad, review the definition in a normal source
change to `assets/runtime/learning/squad.json`; don't edit an installed copy.
