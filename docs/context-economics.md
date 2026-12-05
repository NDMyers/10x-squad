# Context economics: evidence, baselines, targets

Why the squad restarts at gates instead of compacting, how it chooses a voice, and what a dispatch contains. Every claim below is either cited, measured here (with the command that reproduces it), or listed under [Gaps](#gaps). Web sources were fetched on 2026-12-04; most carry no "last updated" stamp.

Evidence classes: **V** vendor documentation, **I** independent research, **M** measured locally by the tools in this repo.

## Verdicts on the nine observations

| # | Observation | Verdict | Strongest evidence |
|---|---|---|---|
| O1 | Long chats get expensive; autocompaction plays a part | Partly supported | Input tokens dominate agent cost and cache reads are the largest category (I: [arXiv 2604.22750](https://arxiv.org/abs/2604.22750)). A compaction with a warm cache lowers cost; one after an idle gap re-reads the whole history uncached (V: [Claude Code caching](https://code.claude.com/docs/en/prompt-caching.md)). Compaction is not the main driver. |
| O2 | The orchestrator degrades after repeated compaction | Partly supported | Compaction can erase task state: LLM summaries kept at most 16.0% of recurring details vs 79.1% for mechanical extraction, and damaged 5-64% of full-history successes depending on the summarizer (I: [arXiv 2610.31710](https://arxiv.org/abs/2610.31710)). No study isolates an orchestrator role degrading over its Nth compaction; this is the closest. |
| O3 | Returning to a long chat is costly because caches expire | Supported | TTLs are 5 min or 1 h (Anthropic), 30 min or 12 h (OpenAI), best-effort up to 24 h (Gemini). Re-writing a 150k context costs 12.5-40x its warm read price (V: [Anthropic](https://platform.claude.com/docs/en/build-with-claude/prompt-caching), [OpenAI](https://developers.openai.com/api/docs/guides/prompt-caching), [Gemini](https://ai.google.dev/gemini-api/docs/caching); arithmetic in the research notes). |
| O4 | Fresh agents and fresh orchestrator chats help | Partly supported | Scoped fresh sub-agents keep their own window (V: [Claude Code context](https://code.claude.com/docs/en/context-window.md)). Multi-agent systems use about 15x the tokens of chat (V: [Anthropic](https://www.anthropic.com/research/multi-agent-research-system)). Fresh agents are cost-neutral when every cache is warm and cheaper only when the single long session would be cold. No study covers a fresh top-level orchestrator. |
| O5 | Models are more verbose; users benefit from simplicity | Unproven as a trend; supported as a preference | Vendors disagree: Anthropic says Opus 5 replies run longer, OpenAI says GPT-6.2 Astra is more concise. Effort does not reliably shorten visible replies; prompt text does (V: Anthropic Opus 5 and Fable 5.2 prompting guides). Brevity prompts cost up to 20% accuracy on misinformation Q&A (I: [arXiv 2505.11365](https://arxiv.org/abs/2505.11365)). |
| O6 | Dispatch prompts are long and could be AI-optimized | Local data refutes "long"; points at under-specification risk | Median dispatch is 1.9-3.9K chars and pointer-first (M, below). Lossy prompt compression is unproven for code, paths and identifiers (I: [arXiv 2604.02985](https://arxiv.org/abs/2604.02985)). |
| O7 | Compaction is the enemy of quality; never autocompact | Weak form supported; the absolute is refuted | Observation masking halves cost at an equal solve rate (I: [arXiv 2508.21433](https://arxiv.org/abs/2508.21433)). Memory plus context editing gave +39% on an agentic eval and -84% tokens on a 100-turn run (V: [Anthropic](https://www.anthropic.com/news/context-management)). Compaction has a legitimate role; it should be the fallback. |
| O8 | Add safeguards if compaction is unavoidable | Supported in direction | Mechanical anchor extraction retained 79.1% vs at most 16.0% for LLM summaries ([arXiv 2610.31710](https://arxiv.org/abs/2610.31710)). Structured summaries beat free-form ones (V: [Factory](https://factory.ai/news/evaluating-compression)). |
| O9 | Scoping, fresh agents and caching save more than compaction | Partly supported | Cache-aware design cut cost 41-80% (I: [arXiv 2601.06007](https://arxiv.org/abs/2601.06007)). It is not either/or: compaction and caching interact. No head-to-head of compaction vs fresh restart with disk state exists. |

Not supported by any evidence found, so the squad does not claim them: a universal "restart at N% full"; a fixed per-compaction loss; fresh agents reducing total tokens; lossy or telegraphic briefs being quality-neutral.

## What the squad does about it

| Change | Where | Evidence it rests on |
|---|---|---|
| Restart the orchestrator at gate boundaries, only under context pressure or after a long idle gap; never at an invented fill percentage | `core.md` Fresh Context and Fresh Squad | O3, O4, O8; no harness exposes a portable fill gauge |
| Disk state is canonical; `resume-pack` rebuilds a seed mechanically from `project.json` and artifacts | `runtime/resume-pack.js` | O8 (mechanical extraction beats LLM summary) |
| Orchestrator reads stay at routing depth; large output goes to a sub-agent | `core.md` Context Engineering Rule 3 | M: 62% of the orchestrator's ingested tool output was its own file views and shell output |
| Voice setting (`terse`, `plain`, `detailed`); evidence is never shortened | `core.md` Behavioral Guardrails, persona skills, `project.json` `voice` | O5 |
| Dispatch Packet: fixed fields, stable first, pointers not pasted, no lossy compression | `core.md` Dispatch Packet; `runtime/dispatch-lint.js` | O6 |
| Per-harness fresh-chat command | `dispatch-*.md` | Harness docs; Copilot `/new <prompt>`, Claude Code `/clear`, Codex `/new`, Antigravity `/new` |

No harness lets a skill disable compaction, so the design assumes compaction can happen and makes it safe: state is on disk at every gate, and after any compaction the orchestrator revalidates from disk before acting.

## Measuring it

```bash
node .10x-squad/runtime/control.js context-metrics --file <transcript> [--harness copilot|claude|codex] [--thresholds 200000,272000]
node .10x-squad/runtime/control.js lint-dispatch   --file <payload> [--against persona.md,core.md] [--strict true]
node .10x-squad/runtime/control.js resume-pack     --project <dir> --workspace-root . [--note "..."] [--write true]
```

`context-metrics` reads Copilot `events.jsonl`, Claude Code `.jsonl` and Codex rollout `.jsonl` or `.jsonl.zst` (needs a Node with `zlib.zstdDecompressSync`, 22.15+/24+) and reports orchestrator vs sub-agent peak and median context, cache-read share, calls above each threshold, and compactions. On 454 of 455 local Copilot sessions it matched the existing `record-cost` summary exactly (peak, calls, compactions); the remaining one was the live session. Claude `compact_boundary` detection follows the documented event shape and is tested on a synthetic fixture only; no local Claude log contained one. Antigravity keeps no per-call log that could be found, so it cannot be measured.

`lint-dispatch` is advisory: it reports size, pointer density, field coverage, duplicate share against loaded text, and warning codes (`OVER_SIZE`, `RESTATES_LOADED_TEXT`, `RESTATES_PERSONA`, `RESTATES_OWNERSHIP`, `PLEASANTRIES`, `INLINES_INSTEAD_OF_POINTING`, `MISSING_FIELDS`). The 6,000-character limit is an observed-size threshold, not a validated one.

## Baselines (M, before this change)

Copilot only: 41 squad-like sessions, 212,354 credits. Some are Trivial/Lite flows where Vivaldi works directly; they were not split by tier.

**Where credits go.** Linus 48%, Vivaldi 29%, Cobalt 6%, Ralph 6%, general-purpose 4%, Sentinel 3%, Peter 3%, Einstein 1%. The orchestrator's median share per session is 51%.

**Compaction.** 23 of 41 sessions compacted at least once; Vivaldi accounted for 38 of the 60 compactions. Orchestrator peak context: median 238k, max 613k.

**Cost per orchestrator call by context size** (index vs the session mean):

| Context at call | Share of calls | Cost/call index |
|---|---|---|
| 50-100k | 11% | 0.53 |
| 100-150k | 27% | 0.59 |
| 150-200k | 20% | 0.69 |
| 200-272k | 15% | 0.93 |
| 272-400k | 16% | 1.68 |
| 400k+ | 10% | 2.31 |

Calls above 272k are 26% of the orchestrator's calls and about 50% of its cost. The cache-read share is about 90% in every band, so the cliff is the long-context price tier (V: [OpenAI pricing](https://developers.openai.com/api/docs/pricing), 2x input above 272k), not cache misses. This is the strongest local argument for restarting at gates: it targets the expensive tail directly.

**What fills the orchestrator's context** (tool-result characters): `view` 35%, `bash` 27%, `task` 7%, `read_agent` 7%, Jira MCP about 5%, `grep`/`rg` 4%. Sub-agent returns are only about 14%. Of `view` output, 67% was repo source. `control.js` output is not a lever (per-call medians 264-901 chars).

**Dispatches** (459 historical `10x-*` task dispatches):

| Persona | n | Median chars | Over 6,000 chars |
|---|---|---|---|
| einstein | 20 | 3,470 | 5 |
| peter | 54 | 3,891 | 12 |
| linus | 116 | 3,033 | 24 |
| cobalt | 122 | 2,315 | 5 |
| sentinel | 76 | 1,934 | 5 |
| ralph | 71 | 2,387 | 5 |

Verbatim duplication of loaded persona or core text is about zero (median 0.000; 1 of 459 above 15%). Ownership restatement ("X owns...") appears in 78 of 459 (17%), pleasantries in 34 (7%), persona restatement in 29 (6%), over 6,000 chars in 56 (12%). Median pointer density is about 2 per 100 words. Dispatch fluff is real but small, about 0.5-1K tokens at the median; the template's main job is to hold that line and make it measurable.

## Pre-registered targets

Re-measure with the commands above on new squad sessions. These are targets, not results.

| Metric | Baseline | Target | Tool |
|---|---|---|---|
| Orchestrator calls above 272k | 26% of calls | lower | `context-metrics` |
| Orchestrator (Vivaldi) compactions | 38 across 41 sessions (60 across all agents) | lower | `context-metrics` |
| Dispatches with ownership restatement | 17% | lower | `lint-dispatch` |
| Dispatches over 6,000 chars | 12% | lower | `lint-dispatch` |
| Resume seed size | n/a | at most 2KB, every `AC#`/`K#`/`D#` in the artifacts listed | `resume-pack` |

**Static cost of this change.** Composed Vivaldi grew by 3,469-3,529 bytes per harness (Copilot 62,973 to 66,483; Codex 64,271 to 67,793; Claude 64,798 to 68,327; Antigravity 63,653 to 67,122), and each persona skill by about 400 bytes (the Voice block). That is the price of the new behavior and exceeded the 1.5KB budget set at the start. At roughly 4 characters per token it is about 880 tokens in the orchestrator's cached prefix. Whether it pays for itself depends on the targets above; it is not claimed to.

## Gaps

- No head-to-head of compaction vs fresh restart with disk state; no study of an orchestrator over repeated compactions; no published cost-vs-session-length curve for coding agents.
- The baseline is Copilot only. Antigravity cannot be measured. Claude `compact_boundary` is unverified on a real log.
- Per-agent voice on Copilot and Antigravity is unverified; voice travels in the dispatch message, so it relies on the model following it.
- Copilot's Anthropic cache TTL is unpublished; Codex's default TTL and auto-compaction trigger are unverified; Antigravity's cache behavior was not found.
- Opening a fresh top-level chat needs the user (Copilot `/new <prompt>` seeds it); no harness exposes automatic same-chat clearing, so the squad hands the user the launch prompt and stops.
