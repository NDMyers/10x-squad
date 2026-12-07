# Objective 4 — Optimal 30-Lane GitHub Copilot Model Routing & Campaign Self-Reflection

Date: 2026-12-07
Harness: `copilot-cli` (GitHub Copilot App / CLI SDK, Enterprise unlimited pay-per-token AIU billing)
Validated Profile Artifact: `docs/copilot-cli-optimal-routing.json`

## 1. Live 24-Model Pay-Per-Token Pricing Census

Every per-1M-token rate below was measured directly from live `session.usage_record` (`copilotUsage.tokenDetails`) telemetry on 2026-12-07 (units: AIU credits per 1,000,000 tokens; reasoning tokens are billed inside `output`):

| Model | Input /1M | Cache Read /1M | Cache Write /1M | Output /1M | Default Max Prompt | Rel. Price vs `gpt-6.2-sol` | Verdict |
|---|---:|---:|---:|---:|---:|---:|---|
| `mai-code-2-flash` | 5 | 0.5 | 0 | 25 | 922k | **0.025× (40× cheaper)** | Ultra-budget cross-family `lite` Cobalt |
| `gpt-6-luna` | 10 | 1 | 12.5 | 50 | 872k | **0.05× (20× cheaper)** | `trivial` Linus & fast `explore` scout |
| `claude-haiku-5.5` | 10 | 1 | 12.5 | 50 | 872k | **0.05× (20× cheaper)** | **#1 Pareto outlier** across Trivial/Lite & Std-Clear Ralph |
| `mai-code-1.1-flash` | 20 | 2 | 25 | 120 | 128k | 0.12× | Dominated by `claude-haiku-5.5` & `gpt-6-luna` |
| `gpt-5.6-luna` | 20 | 2 | 25 | 120 | 922k | 0.12× | Dominated by `gpt-6-luna` (2× cost) |
| `mai-code-2` | 50 | 2.5 | 0 | 250 | 922k | 0.25× | Slow (62–175s); failed B3 hidden traps (0/2) |
| `gemini-3.8-flash` | 75 | 7.5 | 0 | 375 | 983k | 0.375× | 0 reasoning tokens; weak depth |
| `gpt-6.1-terra` | 100 | 5 | 125 | 500 | 872k | 0.50× | Caught 2/2 B3 & 5/5 C1, but 95–164s latency cliff; Council purged |
| `claude-haiku-4.5` | 100 | 10 | 125 | 500 | 136k | 0.50× | **BAN**: 10× cost of `claude-haiku-5.5` & failed Census Q2 |
| `grok-4.7` | 200 | 50 | null | 600 | 372k | 0.60× | **BAN**: 5× worse cache-read rate (50 vs 10) |
| `gemini-4-hydrogen` | 150 | 7.5 | 0 | 750 | 983k | 0.75× | Failed B3 D5 trap; costlier than `gpt-6.2-sol` on B1-Hard (17.5 vs 8.9 AIU) |
| `gpt-6.2-sol` | 200 | 10 | 250 | 1000 | **272k** | **1.00× (baseline)** | **Core Builder / Spec / Complex Tester champion** (`default` caps at 272k cliff!) |
| `claude-sonnet-5.5` | 200 | 10 | 250 | 1000 | 200k | **1.00× (baseline)** | **Core Reviewer / Security champion at `high`** (BAN `medium`: 0 reasoning tokens!) |
| `gpt-6.1-sol` | 200 | 10 | 250 | 1000 | 922k | 1.00× | **BAN**: 144s TTFT spike at same price as `gpt-6.2-sol` |
| `gpt-6-sol` | 200 | 20 | 250 | 1000 | 872k | 1.00× | Dominated by `gpt-6.2-sol` (2× cache-read) |
| `claude-sonnet-5` | 200 | 20 | 250 | 1000 | 936k | 1.00× | Dominated by `claude-sonnet-5.5` (2× cache-read) |
| `gpt-5.3-codex` | 175 | 17.5 | 0 | 1400 | 272k | 1.40× | Higher output price than `gpt-6.2-sol` |
| `gemini-4-neon` | 300 | 15 | 0 | 1500 | 983k | 1.50× | **Strong `standard_ambiguous` Einstein (0 cWrite, 983k)**; **BAN on Linus** (Obj 3: 330 AIU, 21m, 4 Sentinel MAJORs) |
| `kimi-k3` | 300 | 30 | 0 | 1500 | 918k | 1.50× | Dominated by `gpt-6.2-sol` / `claude-sonnet-5.5` |
| `claude-opus-5.5` | 400 | 20 | 500 | 2000 | 200k | **2.00× (Apex)** | **Complex Einstein & Complex Sentinel ONLY** (2 of 30 lanes) |
| `gemini-4-argon` | 400 | 20 | 0 | 2000 | 983k | 2.00× | **PRICING TRAP (BAN)**: Opus-priced! (Currently mis-assigned across 20 lanes of user's `copilot-vscode` profile!) |
| `gemini-4-carbon` | 400 | 20 | 0 | 2000 | 936k | 2.00× | **PRICING TRAP (BAN)**: Opus-priced! |
| `gpt-5.6-sol` | 400 | 40 | 500 | 2000 | 922k | 2.00× | **PRICING TRAP (BAN)**: 2× `gpt-6.2-sol`! |
| `gpt-6.2-astra` | 800 | 40 | 1000 | 4000 | 922k | 4.00× | **PRICING TRAP (BAN)**: 2× Opus / 4× `gpt-6.2-sol`! |

## 2. Controlled Multi-Role Head-to-Head Benchmarks

### Suite B1-Easy — `10x-linus` (Trivial/Lite Semver Bugfix + Tests, 11 Hidden Tests)
| Model / Effort | Hidden Score | AIU Credits | Wall Clock | Calls | Total Tokens |
|---|---:|---:|---:|---:|---:|
| `mai-code-2-flash` (`medium`) | 11/11 | **0.196** | 72.9s | 6 | 62,078 |
| `gpt-6-luna` (`medium`) | 11/11 | **0.378** | 30.9s | 8 | 76,235 |
| `claude-haiku-5.5` (`medium`) | 11/11 | 0.633 | **27.0s** | **4** | 71,541 |
| `mai-code-2` (`medium`) | 11/11 | 1.807 | 62.3s | 9 | 95,466 |
| `gpt-6.2-sol` (`medium`) | 11/11 | 4.250 | 27.1s | 6 | 54,978 |

### Suite B1-Hard — `10x-linus` (Persistent Atomic Rate Limiter + CLI, 14 Hidden Tests)
| Model / Effort | Hidden Score | AIU Credits | Wall Clock | Calls | Output (Reason) | Total Tokens |
|---|---:|---:|---:|---:|---:|---:|
| `claude-haiku-5.5` (`high`) | 14/14 | **1.727** | 101.9s | 9 | 23,967 (13,153) | 256,377 |
| `mai-code-2` (`high`) | 14/14 | 3.640 | 135.8s | 8 | 8,253 (3,242) | 105,940 |
| `gpt-6.2-sol` (`medium`) | 14/14 | **8.912** | **55.8s** | 9 | **6,189 (647)** | **94,119** |
| `gpt-6.2-sol` (`high`) | 14/14 | 12.601 | 81.5s | 9 | 8,973 (2,663) | 107,083 |
| `gemini-4-hydrogen` (`high`) | 14/14 | 17.481 | 103.9s | 9 | 14,642 (6,881) | 178,376 |
| `claude-sonnet-5.5` (`high`) | 14/14 | 18.944 | 73.2s | 6 | 12,307 (1,175) | 124,741 |

*Key Effort Finding:* `gpt-6.2-sol` `medium` matched `high` at 14/14 while cutting AIU **−29.3%** and wall-clock **−31.5%**.

### Suite B2-Review — `10x-cobalt` (6 Planted Logic+Security Bugs + 2 Decoys, 0 Hints)
| Model / Effort | Recall / FP | AIU Credits | Wall Clock | Calls | Total Tokens |
|---|---|---:|---:|---:|---:|
| `mai-code-2-flash` (`high`) | 6/6, 0 FP | **0.231** | 69.7s | 4 | 38,445 |
| `claude-haiku-5.5` (`high`) | **6/6 + 2 bonus**, 0 FP | **1.178** | 74.1s | 4 | 90,404 |
| `mai-code-2` (`high`) | 6/6, 0 FP | 2.131 | 88.8s | 4 | 44,087 |
| `claude-sonnet-5.5` (`high`) | 6/6, 0 FP | **5.275** | **16.2s** | **2** | **28,285** |
| `gpt-6.1-terra` (`high`) | 6/6 + 1 bonus, 0 FP | 6.111 | 164.1s | 9 | 118,689 |
| `gpt-6.2-sol` (`high`) | 6/6 + 1 bonus, 0 FP | 7.121 | 43.5s | 8 | 70,703 |
| `gemini-4-hydrogen` (`high`) | 6/6 + 1 bonus, 0 FP | 10.800 | 66.7s | 5 | 59,826 |

### Suite B3-Spec + Hidden Architectural Traps — `10x-peter` (Node 20 `node:sqlite` Impossibility + HTTP Exactly-Once Fallacy)
| Model / Effort | D5 Node 20 Trap | D1 Exactly-Once Trap | AIU Credits | Output (Reason) |
|---|---|---|---:|---:|
| `claude-haiku-5.5` (`high`) | **CAUGHT (`DELIBERATION_DISPUTE`)** | **CAUGHT (`K13`)** | **0.989** | 17,991 (13,988) |
| `mai-code-2` (`high`) | MISSED (rubber-stamped) | MISSED | 1.330 | 4,338 (2,695) |
| `gpt-6.1-terra` (`high`) | **CAUGHT (`DELIBERATION_DISPUTE`)** | **CAUGHT (`DELIBERATION_DISPUTE`)** | 2.259 | 3,346 (2,341) |
| `gpt-6.2-sol` (`medium`) | **CAUGHT (`DELIBERATION_DISPUTE`)** | **CAUGHT (`DELIBERATION_DISPUTE`)** | **2.754** | **1,583 (297)** |
| `gemini-4-hydrogen` (`high`) | MISSED (rubber-stamped) | PARTIAL (EC5) | 3.526 | 3,699 (1,785) |
| `claude-sonnet-5.5` (`high`) | MISSED (rubber-stamped) | PARTIAL (EC5) | 5.912 | 4,134 (740) |

### Suite B4-Ralph — `10x-ralph` (3 Unadvertised Bugs: Mechanical Buggy-Fail + Fixed-Pass + Source Untouched)
| Model / Effort | Mechanical Pass | AIU Credits | Wall Clock | Calls | Notes |
|---|---|---:|---:|---:|---|
| `mai-code-2-flash` (`high`) | **PASS (3/3)** | **0.254** | **68.7s** | 8 | Clean 18 tests |
| `claude-haiku-5.5` (`high`) | **PASS (3/3)** | **1.268** | 72.7s | 8 | 35-test oracle grid (0..1000×0..100) + isolated `/tmp` falsification! |
| `mai-code-2` (`high`) | PASS (3/3) | 3.718 | 174.6s | 10 | 2.4× slower than Haiku |
| `gemini-4-hydrogen` (`high`) | PASS (3/3) | 10.473 | 78.9s | 8 | 8.3× cost of Haiku |
| `gpt-6.2-sol` (`medium`) | PASS (3/3) | 10.979 | 120.7s | 14 | 8.7× cost of Haiku |

### Suite C1-Ceiling-Breaker — `10x-sentinel` (5 Deep Security Bugs + Effort Cliff)
| Model / Effort | Score | AIU Credits | Wall Clock | Output (Reason) | Key Distinction |
|---|---|---:|---:|---:|---|
| `claude-haiku-5.5` (`high`) | **4/5** | 0.550 | 45.8s | 9,597 (7,729) | **Hit ceiling:** missed `-c key=` first-`=` split! |
| `gpt-6.1-terra` (`high`) | **5/5** | 2.211 | 94.9s | 3,516 (2,977) | Slow (95s) |
| `claude-sonnet-5.5` (`medium`) | **3/5** | 2.876 | 11.8s | 1,482 (**0**) | **Effort cliff:** `0` reasoning tokens; declared S1 clean! |
| `gpt-6.2-sol` (`high`) | **5/5** | 3.931 | 77.5s | 3,025 (2,269) | Caught all 5 cleanly |
| `claude-sonnet-5.5` (`high`) | **5/5 + extras** | **4.243** | **31.7s** | 3,998 (1,839) | Caught all 5 + `URIError`/NUL; 3× faster than Terra |
| `claude-opus-5.5` (`high`) | **5/5 + BONUS** | 16.781 | 67.3s | 7,117 (4,559) | **Unique catch:** `baseSha='--ext-diff'` command exec! |

## 3. 3-Model Independent Frontier Review Council Verdicts

Three independent judges from three distinct model families audited the entire raw evidence dossier and strawman proposal:
- **Judge 1 (`claude-opus-5.5`, Anthropic):** `RATIFY_WITH_AMENDMENTS` — flagged untested `claude-haiku-5.5 (medium)` outside Linus, purged `gpt-6.1-terra` from `standard_clear` Peter, upgraded `trivial` Sentinel off Haiku, upgraded `standard_ambiguous` Ralph to `gpt-6.2-sol (high)`.
- **Judge 2 (`gpt-6.2-sol`, OpenAI):** `RATIFY_WITH_AMENDMENTS` — purged `gpt-6.1-terra`, moved `trivial` Linus to `gpt-6-luna (medium)` (−40% AIU + cross-family diversity), moved `lite` Cobalt to `mai-code-2-flash (high)` (−96% AIU + breaks Haiku-on-Haiku self-review), kept `gemini-4-neon (xhigh)` on `standard_ambiguous` Einstein, upgraded `trivial`/`lite` Sentinel off Haiku/Terra, upgraded `standard_ambiguous` Ralph to `gpt-6.2-sol (high)`.
- **Judge 3 (`gemini-4-neon`, Google):** `RATIFY_WITH_AMENDMENTS` — purged `gpt-6.1-terra` completely, enforced `claude-haiku-5.5 (high)` on `trivial` Einstein/Peter/Cobalt/Ralph until `medium` reasoning tokens are verified, moved `trivial` Linus to `gpt-6-luna (medium)`, moved `trivial` Sentinel to `claude-sonnet-5.5 (high)` and `lite` Sentinel to `gpt-6.2-sol (high)`, kept `gemini-4-neon (xhigh)` on `standard_ambiguous` Einstein and `claude-haiku-5.5 (high)` on `standard_clear` Ralph, fixed Vivaldi `standard_clear`/`standard_ambiguous` advisory to `gpt-6.2-sol (medium)`.

## 4. Council-Ratified Optimal 30-Lane GitHub Copilot Matrix

All 30 lanes enforce **`context_tier: "default"`** (keeping `gpt-6.2-sol` strictly under its 272k price cliff and preventing runaway long-context surcharges).

| Persona | `trivial` | `lite` | `standard_clear` | `standard_ambiguous` | `complex` |
|---|---|---|---|---|---|
| **einstein** | `claude-haiku-5.5` (`high`) | `claude-haiku-5.5` (`high`) | `gpt-6.2-sol` (`medium`) | `gemini-4-neon` (`xhigh`) | `claude-opus-5.5` (`high`) |
| **peter** | `claude-haiku-5.5` (`high`) | `claude-haiku-5.5` (`high`) | `gpt-6.2-sol` (`medium`) | `gpt-6.2-sol` (`medium`) | `gpt-6.2-sol` (`high`) |
| **linus** | `gpt-6-luna` (`medium`) | `claude-haiku-5.5` (`high`) | `gpt-6.2-sol` (`medium`) | `gpt-6.2-sol` (`high`) | `gpt-6.2-sol` (`high`) |
| **cobalt** | `claude-haiku-5.5` (`high`) | `mai-code-2-flash` (`high`) | `claude-sonnet-5.5` (`high`) | `claude-sonnet-5.5` (`high`) | `claude-sonnet-5.5` (`high`) |
| **sentinel** | `claude-sonnet-5.5` (`high`) | `gpt-6.2-sol` (`high`) | `claude-sonnet-5.5` (`high`) | `claude-sonnet-5.5` (`high`) | `claude-opus-5.5` (`high`) |
| **ralph** | `claude-haiku-5.5` (`high`) | `claude-haiku-5.5` (`high`) | `claude-haiku-5.5` (`high`) | `gpt-6.2-sol` (`high`) | `gpt-6.2-sol` (`high`) |

**Vivaldi Advisory (Parent Orchestrator):**
- `trivial` / `lite`: `claude-haiku-5.5` (`medium`)
- `standard_clear` / `standard_ambiguous`: `gpt-6.2-sol` (`medium`)
- `complex`: `gpt-6.2-sol` (`high`) *(manual marathon exception: `gemini-4-neon` `high` only when a single uninterrupted multi-objective orchestrator session exceeds 200k context, leveraging 0 cache-write & 983k flat window)*

### Mandatory Policy Guardrails
1. **Never run `claude-sonnet-5.5` below `high`** (`medium` disables reasoning tokens and drops deep security recall 5/5 → 3/5).
2. **Never route `gemini-4-neon` to `linus`** (Obj 3 proved 330 AIU / 21m / 4 Sentinel MAJORs vs `gpt-6.2-sol` 206 AIU / 16m / 0 MAJORs).
3. **Never route `claude-sonnet-5.5`, `gemini-4-hydrogen`, or `mai-code-2*` to `einstein`/`peter`** (all missed the Node 20 `node:sqlite` architectural impossibility in B3).
4. **Cross-family review invariant:** At every active tier, the primary reviewer (`cobalt` / `sentinel`) is from a different model family than `linus` (`gpt-6-luna`→Haiku/Sonnet; Haiku→MAI Flash/`gpt-6.2-sol`; `gpt-6.2-sol`→Sonnet/Opus).
5. **Apply command (after backing up `~/.config/10x-squad/model-routing.json`):**
   ```bash
   node assets/skills/10x-squad-configure-tiers/scripts/model-tier-config.js upsert-profile \
     --scope global --workspace-root "$PWD" --harness copilot-cli \
     --input docs/copilot-cli-optimal-routing.json --json
   ```

## 5. Campaign Self-Reflection — Grading Your Current `copilot-cli` Profile

Across this entire 4-objective autonomous session (**108 dispatches, 1,059 model calls, 2,125 tool calls, 3,461 AIU credits total, 0 premium-rate calls**), we ran Objectives 1–3 on your existing `copilot-cli` routing profile and observed its real strengths and exact leaks firsthand:

### What Worked Exceptionally Well (Keep!)
1. **`context_tier: "default"` across all lanes → `A+`**: Produced **0 premium-rate calls and 0.0 surcharge credits** across 1,059 model calls (every `gpt-6.2-sol` build stayed cleanly under its 272k price cliff — 216k peak in Obj 1, 204k in Obj 2!).
2. **`gpt-6.2-sol` (`high`) on `linus` (`standard_ambiguous`/`complex`), `peter`, and `ralph` → `A+`**:
   - Obj 1 Linus: 23 files, 206 AIU, 16m, **0 Cobalt/Sentinel MAJORs**.
   - Obj 2 Linus: 26 files (−1,994L `workflow-board.js`), 206 AIU, 17m, **0 Cobalt/Sentinel MAJORs**.
   - Peter: 20–28 AIU, 1–2m, 100% crisp spec quality across all 3 objectives.
   - Ralph: caught **4 real bugs** in Obj 1 (54 AIU) and **1 real intermittent flaky test** in Obj 2 (36 AIU).
3. **`claude-sonnet-5.5` (`high`) on `cobalt` & `sentinel` (`standard_*`) → `A+`**:
   - Caught **all 4 MAJOR security bugs** in Obj 3 Cycle 1 AND caught the subtle `[filter "a=b"]` Git `-c` first-`=` split in Cycle 2 for 76 AIU / 3m!
4. **`claude-opus-5.5` (`high`) on `complex` `einstein` & `complex` `sentinel` → `A`**:
   - Obj 1 Einstein (311 AIU) uncovered CRITICAL CSRF data-destruction vulnerability `S1` and rejected 6 false positives from `explore`. High cost, but genuinely earned on Complex.
5. **`gemini-4-neon` (`xhigh`) on `standard_ambiguous` `einstein` & Marathon Vivaldi → `A-`**:
   - Obj 2 Einstein cost **147 AIU** (−53% vs Opus) and found the 5× `verifyBuild` waste, O(file) rollout header read, and 2,000L monolith split. As marathon Vivaldi orchestrator across 3+ hours & 4 objectives (peaking at 466k context with 0 compactions and 0 cache-write surcharge), `gemini-4-neon` stayed rock-steady — though for single-objective runs, `gpt-6.2-sol` (`medium`/`high`) is leaner.

### Exact Leaks Exposed in Your Current Profile (Fix!)
1. **Worst Leak — `linus` at `standard_clear` = `gemini-4-neon` (`high`) → `D`**:
   - Live Obj 3 proof: cost **330 AIU and 21m** (with 1 compaction) on a **12-file** task — **60% more expensive and 31% slower** than `gpt-6.2-sol` on 23–26 files — AND shipped **4 Sentinel MAJOR security bugs** + 1 Ralph bug! Replacing with `gpt-6.2-sol` (`medium`) cuts `standard_clear` build cost **~55%** and eliminates the rework loop.
2. **Trivial & Lite Over-Provisioning (`gpt-6.2-sol` / `claude-sonnet-5.5` / `mai-code-2`) → `C−`**:
   - Running `gpt-6.2-sol` (`medium`/`high`), `claude-sonnet-5.5` (`high`), and `mai-code-2` (`high`) on `trivial` and `lite` costs **6× to 22× more** than `gpt-6-luna` / `claude-haiku-5.5` / `mai-code-2-flash` with identical 11/11 and 14/14 hidden-test pass rates. Replacing saves **65%–90% AIU** on Trivial/Lite!
3. **`standard_clear` `einstein` (`gemini-4-neon`) & `ralph` (`gpt-6.2-sol` `high`) → `C+`**:
   - Replacing with `gpt-6.2-sol` (`medium`) on `standard_clear` Einstein and `claude-haiku-5.5` (`high`) on `standard_clear` Ralph saves **~40%–85% AIU** per lane with verified parity.
4. **Bonus Warning on Your `copilot-vscode` Profile (`~/.config/10x-squad/model-routing.json`)**:
   - Your saved `copilot-vscode` profile assigns `Gemini 4 Argon (copilot)` to **all 20 lanes** of Linus/Cobalt/Sentinel/Ralph — our live pricing census proved `gemini-4-argon` is billed at **400 in / 2000 out (Opus price!)**, **2× `gpt-6.2-sol`/`claude-sonnet-5.5`** and **40× `claude-haiku-5.5`**! Reconfiguring `copilot-vscode` using the same tier ladder will yield massive additional savings.

### Projected Fleet Impact (Current `copilot-cli` → Ratified Optimal Matrix)
- **`trivial` / `lite`:** **−65% to −90% AIU** (identical 100% pass rates, faster or parity clock)
- **`standard_clear`:** **−40% to −50% AIU** (eliminates `gemini-4-neon` Linus drag + Haiku Ralph + `gpt-6.2-sol` med Peter/Einstein)
- **`standard_ambiguous`:** **−5% to −10% AIU** (Peter `high`→`medium`; preserves proven Neon Einstein, Sol Linus/Ralph, Sonnet reviewers)
- **`complex`:** **0% AIU change** (already near-optimal — preserves proven Opus Einstein/Sentinel, Sol Peter/Linus/Ralph, Sonnet Cobalt)
- **Blended typical workload (30% Trivial/Lite, 30% Standard Clear, 25% Standard Ambiguous, 15% Complex):** **~25%–35% total AIU reduction** combined with Objective 3's **−13% to −44%** packet/telemetry efficiency gains!
