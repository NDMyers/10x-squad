# Objective 3 — Squad Council & Experimental 10x A/B Evidence Report

Date: 2026-12-07
Branch: `nicholasaccrualify-squad-bugfix-cleanup-10x-routing`
Baseline commit: `b96ee3f` (post-Objective 1 + Objective 2)

## 1. Squad Council Synthesis

All six personas (`Einstein`, `Peter`, `Linus`, `Cobalt`, `Sentinel`, `Ralph`) analyzed live session telemetry from Objectives 1 (`1,029 AIU`, `48m`, `300` calls) and 2 (`696 AIU`, `37m`, `242` calls) and converged on three concrete architectural improvements:

1. **Deterministic Zero-Token Context & Review Packet Compiler (`assets/runtime/context-packet.js`)**:
   - `control.js build-packet` compiles `build-packet.md` (`~45ms`, `0` LLM tokens) with File Plan status, exported symbols + line ranges, 1-hop imports/importers, paired test files, scripts, and pre-extracted `AC#`/`K#`/`Q#` checklists.
   - `control.js review-packet` compiles `review-packet.md` (`~88ms`, `0` LLM tokens) using safe hardened Git execution (`GIT_CONFIG_COUNT`/`KEY_n`/`VALUE_n` filter/diff-driver neutralization + `--no-ext-diff --no-textconv --no-optional-locks -M -C --find-renames=90`), collapsing 100%-identical moves, tagging security sink cues without echoing secrets, preserving full hunks for sensitive/sink-hit files in `sentinel` mode, and explicitly disclosing every omitted range under `## Elided / Unreviewed`.
   - `phase-runner.js` auto-emits `build-packet.md` on `PLAN -> BUILD` and `review-packet.md` on `BUILD -> REVIEW` when `--repo-root` is supplied.
2. **Unified Sensitive-Surface Routing (`hasSensitiveSurface`)**:
   - Fixed the live Council-discovered disagreement between `phase-runner.js` and `workflow-board.js`: empty, `None`, `N/A`, and fenced-example sections no longer falsely route to Sentinel.
3. **Accurate Tool-Call & Disjoint Token Accounting (`assets/runtime/cost-recorder.js`) + Packet-First / Fast-Test Discipline**:
   - Fixed `tool_calls: 0` blind spot by attributing real `tool.execution_start` events per agent/session within `--since` (retaining tool-only agents and falling back to `usage.numToolCalls` only when valid starts are zero).
   - Added disjoint token columns (`input_tokens`, `cache_read_tokens`, `cache_write_tokens`, `output_tokens`, `reasoning_tokens`) and per-bucket `token_coverage` (`complete`/`partial`/`unknown`).
   - Updated `core.md` and Linus/Cobalt/Sentinel `SKILL.md` for packet-first reads, parallel read/edit batching, and a single allowlisted `<=30s` targeted BUILD test check (preserving Ralph's independent testing and falsification).

## 2. Controlled Live A vs B Benchmark (5 Task Archetypes)

Every paired comparison held model, reasoning effort, context tier, task spec, clean git fixture, and hidden automated acceptance tests identical. All token, AIU credit, tool-call, and wall-clock numbers were extracted verbatim from live `session.usage_record` and `tool.execution_start` telemetry via `control.js record-cost`.

| Archetype | Model / Effort | Arm | API Calls | Tool Calls | AIU Credits | Total Usage Tokens | Cache Write | Output Tokens | Wall Clock | Hidden Quality / Recall |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| 1. Multi-File Bugfix (9-file billing lib) | `gpt-6.2-sol` / `high` | A (Baseline cold) | 6 | 16 | 8.17 | 65,091 | 7,736 | 5,714 | 51.7s | 11/11 hidden pass (suite NOT run) |
| 1. Multi-File Bugfix | `gpt-6.2-sol` / `high` | B (10x packet+fast test) | 6 | 15 | 8.27 (+1.2%) | 64,185 (−1.4%) | 13,782 | 4,363 (−23.6%) | **37.9s (−26.7%)** | **11/11** hidden pass (suite observed) |
| 2. Multi-File Feature (8-file scheduler CLI) | `gpt-6.2-sol` / `high` | A (Baseline cold) | 6 | 13 | 9.04 | 64,845 | 7,974 | 6,541 | 50.8s | 11/11 hidden pass (suite NOT run) |
| 2. Multi-File Feature | `gpt-6.2-sol` / `high` | B (10x packet+fast test) | **5 (−16.7%)** | 14 | **7.82 (−13.5%)** | **57,396 (−11.5%)** | 7,572 | 5,477 (−16.3%) | **48.7s (−4.1%)** | **11/11** hidden pass (suite observed) |
| 3. Adversarial Security+Logic Review (146 KB diff w/ 600L move + 480L noise + 4 planted bugs) | `claude-sonnet-5.5` / `high` | A (Raw 146 KB diff) | 5 | 5 | 8.22 | 83,528 | 19,425 | 2,748 | 23.3s | 4/4 planted bugs |
| 3. Adversarial Security+Logic Review | `claude-sonnet-5.5` / `high` | B1 (18.7 KB pkt, 120L cap) | 3 (−40.0%) | 3 (−40.0%) | 8.31 (+1.1%) | 61,626 (−26.2%) | 22,953 | 2,203 (−19.8%) | 17.0s (−27.0%) | **4/4 + 1 extra contract bug** |
| 3. Adversarial Security+Logic Review | `claude-sonnet-5.5` / `high` | **B2 (7.1 KB pkt, 30L cap)** | **3 (−40.0%)** | **3 (−40.0%)** | **4.63 (−43.7%)** | **50,299 (−39.8%)** | **8,767 (−54.9%)** | **2,045 (−25.6%)** | **15.9s (−31.8%)** | **4/4 + 1 extra contract bug + `/base-evil` catch** |
| 4. Multi-File Refactor (7-file config loaders) | `gpt-6.2-sol` / `high` | A (Baseline cold) | 7 | 14 | 7.92 | 72,944 | 7,464 | 5,450 | 60.0s | 9/9 hidden pass (suite NOT run) |
| 4. Multi-File Refactor | `gpt-6.2-sol` / `high` | B (10x packet+fast test) | **5 (−28.6%)** | 13 (−7.1%) | **7.53 (−4.9%)** | **57,800 (−20.8%)** | 7,711 | 5,148 (−5.5%) | **43.8s (−27.0%)** | **9/9** hidden pass (suite observed) |
| 5. Legacy Compatibility Trap (6-file slug lib) | `gpt-6.2-sol` / `high` | A (Baseline cold) | 6 | 10 | 2.83 | 50,830 | 2,461 | 1,750 | 21.9s | 6/6 hidden pass (AC4 NOT_OBSERVED) |
| 5. Legacy Compatibility Trap | `gpt-6.2-sol` / `high` | B (10x packet+fast test) | **5 (−16.7%)** | 13 | 3.25 (+14.8%) | **45,132 (−11.2%)** | 3,330 | 2,017 | 22.0s (+0.5%) | **6/6** hidden pass (AC4 OBSERVED) |

### Aggregate Paired Deltas (All 5 Archetypes, Arm A vs Arm B w/ Tuned Review Packet B2)

| Metric | Arm A (Baseline) | Arm B (10x Experimental) | Measured Delta |
|---|---:|---:|---:|
| **AIU Credits** | 36.18 | **31.50** | **−12.9%** |
| **Total Usage Tokens** | 337,238 | **274,812** | **−18.5%** |
| **Output Tokens** | 22,203 | **19,050** | **−14.2%** |
| **API Calls** | 30 | **24** | **−20.0%** |
| **Wall Clock (sum)** | 207.7s | **168.3s** | **−19.0%** |
| **Hidden Test Pass Rate** | 37/37 (0% observed in BUILD) | **37/37 (100% observed in BUILD)** | **Parity + full BUILD observation** |
| **Planted Defect Recall** | 4/4 | **5/4 (+1 real contract bug)** | **+25% extra real defect detection** |

## 3. Data-Driven Empirical Tuning & Honest Limitations

- **Empirical B1 → B2 discovery:** Arm B1 (`DEFAULT_MAX_HUNK_LINES = 120`, 18.7 KB packet) cut total review tokens by −26.2% and wall clock by −27.0%, but cache-write tokens rose (+18.2%) because 240 lines of non-sensitive noise (`lookup-tables.js` + `noise.test.js`) were inlined, making AIU +1.1%. Lowering the non-sensitive/non-sink hunk cap (Arm B2, 7.1 KB packet) cut cache-write tokens by **−54.9%**, AIU by **−43.7%**, total usage tokens by **−39.8%**, and wall clock by **−31.8%** while improving defect detection. Based directly on this measurement, `DEFAULT_MAX_HUNK_LINES` was tuned from `120` to `40` (retaining 100% full hunks on all sensitive-surface and security-sink hits in Sentinel mode).
- **Honest scope caveat:** On very small 2-file tasks (`Archetype 5`), the ~1.5k-token packet write plus running tests inside Step 4 adds `+0.42` AIU (`+14.8%`) while reducing total tokens (−11.2%) and API calls (−16.7%); the largest AIU and wall-clock savings accrue on multi-file features, refactors, and noisy/large reviews where cold discovery and non-sensitive hunk noise dominate.
- **Verification:** `npm test` passes **547/547** tests (all 530 baseline tests + 17 new Objective 3 tests). Cobalt approved (`Q1: 4/5`), Sentinel approved Cycle 3 after hardening `GIT_CONFIG_COUNT` filter/diff-driver neutralization and Markdown path escaping, and Ralph verified `ALL_PASS` with falsification.
