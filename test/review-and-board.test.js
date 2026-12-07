'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const packageRoot = path.resolve(__dirname, '..');
const cliPath = path.join(packageRoot, 'bin', '10x-squad.js');
const { validateHandoff } = require('../assets/runtime/handoff-validator');
const { parseFindingBlocks, validateReview } = require('../assets/runtime/review-validator');
const { renderBoard } = require('../assets/runtime/workflow-board');
const { parseFilePlan, partitionFilePlan, verifyBuild } = require('../assets/runtime/build-verifier');
const { advancePhase } = require('../assets/runtime/phase-runner');

const sampleBrief = `
## Decision Table
| ID | Decision | Rationale |
|----|----------|-----------|
| D1 | Scope payment queries to tenant. | Prevent IDOR. |
| D2 | Use fixed-precision decimal math. | Avoid rounding drift. |
`;

const sampleSpec = `
## Summary
Tenant-scoped payment calculation.

## Architecture
Applies D1 and D2 in the payment service.

## File Plan (file path + one-line change description each)
- \`app/services/payment_calculator.rb\` — Tenant-scoped decimal calculation

## Acceptance Criteria
1. (AC1 ← D1) Queries are scoped to the current tenant.
2. (AC2 ← D2) Amounts are computed with BigDecimal.

## Constraints
1. (K1 ← D1) MUST NOT query Payment records without a tenant_id predicate.
2. (K2 ← D2) MUST NOT convert monetary amounts to Float.

## Edge Cases
1. Zero-amount invoice returns 0.00 BigDecimal without dividing.
`;

const sampleBuild = `
## Changelist
- \`app/services/payment_calculator.rb\` (AC1, AC2, K1, K2 ← D1, D2) — Scopes query and uses BigDecimal.
`;

test('validateHandoff enforces K# constraints when ## Constraints section is present', () => {
  const valid = validateHandoff({
    brief: sampleBrief,
    spec: sampleSpec,
    build: sampleBuild,
  });
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.constraints, ['K1', 'K2']);

  const missingK2 = validateHandoff({
    brief: sampleBrief,
    spec: sampleSpec,
    build: '## Changelist\n- `app/services/payment_calculator.rb` (AC1, AC2, K1 ← D1, D2) — Partial.\n',
  });
  assert.equal(missingK2.ok, false);
  assert.deepEqual(
    missingK2.errors.find((e) => e.code === 'UNIMPLEMENTED_CONSTRAINTS')?.ids,
    ['K2']
  );
});

test('validateReview keeps contract-cited proof-carrying findings and demotes performative nitpicks', () => {
  const review = `
## Lint Check
Clean.

## Coverage Check
Delegated to parallel Ralph verification.

## Verdict: REQUEST_CHANGES

## Findings
1. **[MAJOR]** — Money-math (K2, AC2) — \`app/services/payment_calculator.rb:42\`
   Uses \`to_f\` before tax multiplication.
   Proof: \`app/controllers/payments_controller.rb:19\` passes \`19.99\` into \`PaymentCalculator#call\`, producing float drift at line 42.

2. **[MAJOR]** — Style preference — \`app/services/payment_calculator.rb\`
   Consider renaming \`calc_total\` to \`compute_total_amount\` for readability.

## Summary
One real constraint violation and one ungrounded nitpick.
`;

  const result = validateReview({ spec: sampleSpec, review });
  assert.equal(result.ok, true);
  assert.equal(result.effective_verdict, 'REQUEST_CHANGES');
  assert.equal(result.counts.blocking_submitted, 2);
  assert.equal(result.counts.verified_blocking, 1);
  assert.equal(result.counts.demoted, 1);
  assert.equal(result.verified_findings[0].id, 'COBALT-F1');
  assert.deepEqual(result.demoted_findings[0].demotion_reasons, [
    'MISSING_CONTRACT_CITATION',
    'MISSING_FALSIFIABLE_PROOF',
  ]);
});

test('validateReview flips REQUEST_CHANGES to APPROVE when all blocking findings are demoted', () => {
  const performativeOnlyReview = `
## Lint Check
Clean.

## Coverage Check
Pass.

## Verdict: REQUEST_CHANGES

## Findings
1. **[MAJOR]** — Subjective refactor — \`app/services/payment_calculator.rb\`
   Extract a private helper method here.
`;

  const result = validateReview({ spec: sampleSpec, review: performativeOnlyReview });
  assert.equal(result.ok, true);
  assert.equal(result.effective_verdict, 'APPROVE');
  assert.equal(result.counts.verified_blocking, 0);
  assert.equal(result.counts.demoted, 1);
});

test('D5 review verdict ignores a fenced SPEC_DISPUTE before the real APPROVE', () => {
  const review = [
    '```markdown',
    '## Verdict: SPEC_DISPUTE',
    '```',
    '',
    '## Verdict: APPROVE',
    '## Findings',
    'None.',
  ].join('\n');

  const result = validateReview({ spec: sampleSpec, review });
  assert.equal(result.ok, true);
  assert.equal(result.stated_verdicts.cobalt, 'APPROVE');
  assert.equal(result.effective_verdict, 'APPROVE');
});

test('D5 a fenced Product Check does not declare the section', () => {
  const review = [
    '## Verdict: APPROVE',
    '## Findings',
    'None.',
    '',
    '~~~markdown',
    '## Product Check',
    'RUN',
    '~~~',
  ].join('\n');

  const result = validateReview({ spec: sampleSpec, review });
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
  assert.equal(Object.hasOwn(result, 'product_check'), false);

  const declared = validateReview({ spec: sampleSpec, review: `${review}\n\n## Product Check\nRUN\n` });
  assert.equal(declared.ok, true);
  assert.equal(declared.product_check.status, 'RUN');
});

test('validateReview enforces Cycle 2 file scope lock against moving goalposts', () => {
  const cycle1Review = `
## Verdict: REQUEST_CHANGES

## Findings
1. **[MAJOR]** — Money-math (K2) — \`app/services/payment_calculator.rb:42\`
   Float conversion.
   Proof: \`app/services/payment_calculator.rb:42\` converts cents via \`to_f\`.
`;

  const cycle2ReviewOnUntouchedFile = `
## Verdict: REQUEST_CHANGES

## Findings
1. **[MAJOR]** — Unrelated file (AC1) — \`app/models/legacy_invoice.rb:12\`
   New complaint on a file not in Cycle 1.
   Proof: \`app/models/legacy_invoice.rb:12\` has an old scope.
`;

  const result = validateReview({
    spec: sampleSpec,
    review: cycle2ReviewOnUntouchedFile,
    previousReview: cycle1Review,
  });
  assert.equal(result.ok, true);
  assert.equal(result.effective_verdict, 'APPROVE');
  assert.deepEqual(result.demoted_findings[0].demotion_reasons, ['OUT_OF_CYCLE_SCOPE']);
});

test('D6 review scope retains drive letters and non-location colons while normalizing separators', () => {
  const reviewWith = (...locations) => [
    '## Verdict: REQUEST_CHANGES', '', '## Findings',
    ...locations.flatMap((location, index) => [
      `${index + 1}. **[MAJOR]** — (AC1) — \`${location}\``,
      '   Proof: The query is missing the required tenant predicate.',
      '',
    ]),
  ].join('\n');
  const previousReview = reviewWith(String.raw`C:\Repo\service.js:42:3-44:8`, String.raw`.\src\calc.js:3-10`, 'lib/data.js:7');
  const review = reviewWith(
    'C:/Repo/service.js:9:4-12', 'src/calc.js:10-11', String.raw`.\lib\data.js:4:2`,
    'D:/Repo/service.js:2', 'C:/repo/service.js:1', 'C:/Repo/service.js:notes', 'C:/Repo/other.js:4',
  );
  const parsed = parseFindingBlocks(previousReview);
  assert.deepEqual(parsed.map((finding) => finding.file), [String.raw`C:\Repo\service.js`, String.raw`.\src\calc.js`, 'lib/data.js']);
  assert.equal(parseFindingBlocks(review)[5].file, 'C:/Repo/service.js:notes');
  const result = validateReview({ spec: sampleSpec, review, previousReview });
  assert.deepEqual(result.verified_findings.map((finding) => finding.file), [
    'C:/Repo/service.js', 'src/calc.js', String.raw`.\lib\data.js`,
  ]);
  assert.equal(result.demoted_findings.length, 4);
  assert.ok(result.demoted_findings.every((finding) => finding.demotion_reasons.includes('OUT_OF_CYCLE_SCOPE')));
});
test('render-board CLI outputs ASCII and Markdown/Mermaid workflow boards', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-board-'));
  const projectDir = path.join(root, 'payment-calc');
  fs.mkdirSync(projectDir, { recursive: true });

  fs.writeFileSync(path.join(projectDir, 'CONTEXT.md'), '# Payment Calc\n');
  fs.writeFileSync(path.join(projectDir, 'brief.md'), sampleBrief);
  fs.writeFileSync(path.join(projectDir, 'spec.md'), sampleSpec);
  fs.writeFileSync(path.join(projectDir, 'build.md'), sampleBuild);
  fs.writeFileSync(
    path.join(projectDir, 'gate-plan.json'),
    JSON.stringify(validateHandoff({ brief: sampleBrief, spec: sampleSpec }))
  );
  fs.writeFileSync(
    path.join(projectDir, 'gate-build.json'),
    JSON.stringify(validateHandoff({ brief: sampleBrief, spec: sampleSpec, build: sampleBuild }))
  );
  fs.writeFileSync(
    path.join(projectDir, 'review.md'),
    '## Verdict: APPROVE\n\n## Findings\nNone.\n'
  );
  fs.writeFileSync(
    path.join(projectDir, 'project.json'),
    JSON.stringify({
      schema_version: 1,
      slug: 'payment-calc',
      title: 'Payment Calc',
      tier: 'standard_ambiguous',
      status: 'active',
      phase: 'REVIEW',
      updated_at: '2026-10-15T17:00:00.000Z',
      next_action: 'Run validate-review and advance to DELIVER.',
      unresolved_questions: [],
      artifacts: {
        context: 'CONTEXT.md',
        brief: 'brief.md',
        spec: 'spec.md',
        gate_plan: 'gate-plan.json',
        build: 'build.md',
        gate_build: 'gate-build.json',
        review: 'review.md',
      },
    })
  );

  const asciiOut = renderBoard(projectDir, { format: 'ascii' });
  assert.match(asciiOut, /10X SQUAD WORKFLOW BOARD/);
  assert.match(asciiOut, /CONTRACT SHARPNESS & DETERMINISTIC GATE/);
  assert.match(asciiOut, /sharp -> Builder lane/);

  const htmlOut = renderBoard(projectDir, { format: 'html' });
  assert.match(htmlOut, /10x Squad/);
  assert.match(htmlOut, /CONTROL\.JS · deterministic gate/);
  assert.match(htmlOut, /Einstein/);
  assert.match(htmlOut, /toggleGroup/);
  assert.match(htmlOut, /EventSource\('\/api\/events'\)/);

  const cliResult = spawnSync(
    process.execPath,
    [cliPath, 'render-board', '--project', projectDir, '--format', 'markdown'],
    { cwd: packageRoot, encoding: 'utf8' }
  );
  assert.equal(cliResult.status, 0, cliResult.stderr || cliResult.stdout);
  assert.match(cliResult.stdout, /```mermaid/);
  assert.match(cliResult.stdout, /Contract Sharpness/);
});

test('verifyBuild catches JS syntax errors and File Plan drift before spawning reviewers', () => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-verify-build-'));
  const brokenJs = path.join(repoDir, 'broken.js');
  fs.writeFileSync(brokenJs, 'function broken( {\n');

  const spec = `
## File Plan (file path + one-line change description each)
- \`broken.js\` — Updated handler

## Acceptance Criteria
1. (AC1) Handler runs.
`;
  const build = `
## Changelist
- \`broken.js\` (AC1) — Introduces syntax error.
- \`unplanned.js\` (AC1) — Unplanned file edit.
`;

  const result = verifyBuild({ spec, build, repoRoot: repoDir, enforceFilePlan: true });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.code === 'SYNTAX_CHECK_FAILED'));
  assert.deepEqual(
    result.errors.find((e) => e.code === 'UNPLANNED_BUILD_FILES')?.files,
    ['unplanned.js']
  );
});

test('partitionFilePlan defaults to single_builder for <4 or coupled files and parallel_batches for >=4 disjoint files', () => {
  const smallSpec = `
## File Plan (file path + one-line change description each)
- \`app/models/invoice.rb\` — Model
- \`app/services/invoice_service.rb\` — Service
`;
  assert.equal(partitionFilePlan({ spec: smallSpec }).mode, 'single_builder');

  const disjointSpec = `
## File Plan (file path + one-line change description each)
- \`app/billing/tax_calculator.rb\` — Billing tax
- \`app/notifications/slack_notifier.rb\` — Slack webhook
- \`app/exports/csv_exporter.rb\` — CSV export
- \`app/audit/login_tracker.rb\` — Login audit
`;
  const disjoint = partitionFilePlan({ spec: disjointSpec });
  assert.equal(disjoint.mode, 'parallel_batches');
  assert.equal(disjoint.batches.length, 4);
});

test('advancePhase composite runner executes gates, transitions project.json, and regenerates PROJECTS.md in one call', () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-advance-'));
  const projectsRoot = path.join(workspace, '10x-squad-artifacts', 'projects');
  const projectDir = path.join(projectsRoot, 'fast-funnel');
  fs.mkdirSync(projectDir, { recursive: true });

  fs.writeFileSync(path.join(projectDir, 'CONTEXT.md'), '# Fast Funnel\n');
  fs.writeFileSync(path.join(projectDir, 'brief.md'), sampleBrief);
  fs.writeFileSync(
    path.join(projectDir, 'project.json'),
    JSON.stringify({
      schema_version: 1,
      slug: 'fast-funnel',
      title: 'Fast Funnel',
      tier: 'standard_ambiguous',
      status: 'active',
      phase: 'INTAKE',
      updated_at: '2026-10-15T10:00:00.000Z',
      next_action: 'Advance to PLAN.',
      unresolved_questions: [],
      artifacts: {
        context: 'CONTEXT.md',
        brief: 'brief.md',
      },
    })
  );

  // 1. INTAKE -> PLAN
  const toPlan = advancePhase({ projectDirectory: projectDir, targetPhase: 'PLAN' });
  assert.equal(toPlan.ok, true);
  assert.equal(toPlan.phase, 'PLAN');
  assert.deepEqual(toPlan.next_personas, ['peter']);

  // 2. Write spec.md and advance PLAN -> BUILD (auto-generates gate-plan.json + builder_partition)
  fs.writeFileSync(path.join(projectDir, 'spec.md'), sampleSpec);
  const toBuild = advancePhase({ projectDirectory: projectDir, targetPhase: 'BUILD' });
  assert.equal(toBuild.ok, true);
  assert.equal(toBuild.phase, 'BUILD');
  assert.equal(toBuild.gate_result.ok, true);
  assert.equal(toBuild.builder_partition.mode, 'single_builder');
  assert.ok(fs.existsSync(path.join(projectDir, 'gate-plan.json')));

  // 3. Write build.md and advance BUILD -> REVIEW via CLI (auto-generates gate-build.json + gate-verify-build.json)
  fs.writeFileSync(path.join(projectDir, 'build.md'), sampleBuild);
  const cliToReview = spawnSync(
    process.execPath,
    [cliPath, 'advance-phase', '--project', projectDir, '--to', 'REVIEW'],
    { cwd: packageRoot, encoding: 'utf8' }
  );
  assert.equal(cliToReview.status, 0, cliToReview.stderr || cliToReview.stdout);
  const reviewPacket = JSON.parse(cliToReview.stdout);
  assert.equal(reviewPacket.ok, true);
  assert.equal(reviewPacket.phase, 'REVIEW');
  assert.deepEqual(reviewPacket.next_personas, ['cobalt', 'ralph']);
  assert.ok(fs.existsSync(path.join(workspace, '10x-squad-artifacts', 'PROJECTS.md')));
  assert.ok(fs.existsSync(path.join(projectDir, 'dashboard.html')));
});

test('D4 advance-phase reports lock reclaim even when the stored version moved', (t) => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-phase-lock-'));
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));
  const statePath = path.join(projectDir, 'project.json');
  const lockPath = path.join(projectDir, '.project-transition.lock');
  const state = {
    schema_version: 1, slug: path.basename(projectDir), title: 'Phase lock',
    tier: 'standard_clear', status: 'active', phase: 'INTAKE',
    updated_at: '2026-10-15T10:00:00.000Z', next_action: 'Advance to PLAN.',
    unresolved_questions: [], artifacts: { context: 'CONTEXT.md' },
  };
  fs.writeFileSync(path.join(projectDir, 'CONTEXT.md'), '# Phase lock\n');
  fs.writeFileSync(statePath, JSON.stringify(state));
  const seedLock = () => fs.writeFileSync(lockPath, JSON.stringify({
    pid: process.pid, created_at: new Date(Date.now() - 11 * 60_000).toISOString(),
  }));
  const advance = () => advancePhase({ projectDirectory: projectDir, targetPhase: 'PLAN' });
  seedLock();
  const read = fs.readFileSync;
  let reads = 0;
  const newer = { ...state, updated_at: '2026-10-15T10:01:00.000Z' };
  const mock = t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (file === statePath && ++reads === 2) fs.writeFileSync(statePath, JSON.stringify(newer));
    return read(file, ...args);
  });
  const stale = advance();
  mock.mock.restore();
  assert.equal(stale.ok, false);
  assert.equal(stale.lock_reclaimed, true);
  assert.equal(stale.errors[0].code, 'STATE_VERSION_MISMATCH');
  assert.deepEqual(JSON.parse(fs.readFileSync(statePath, 'utf8')), newer);
  seedLock();
  const applied = advance();
  assert.equal(applied.ok, true);
  assert.equal(applied.phase, 'PLAN');
  assert.equal(applied.lock_reclaimed, true);
});

test('advance scores one dashboard inspection and keeps strict BUILD verification separate', async (t) => {
  const verifier = require('../assets/runtime/build-verifier');
  const verification = t.mock.method(verifier, 'verifyBuild');
  const boardModule = require.resolve('../assets/runtime/workflow-board');
  const runnerModule = require.resolve('../assets/runtime/phase-runner');
  const cachedBoard = require.cache[boardModule];
  const cachedRunner = require.cache[runnerModule];
  let run;
  let inspection;
  try {
    delete require.cache[boardModule];
    delete require.cache[runnerModule];
    inspection = t.mock.method(require(boardModule), 'inspectProjectBoard');
    run = require(runnerModule).advancePhase;
  } finally {
    require.cache[boardModule] = cachedBoard;
    require.cache[runnerModule] = cachedRunner;
  }

  for (const [name, from, to, drift, disableUi, failSync, verifies] of [
    ['PLAN advance with advisory drift', 'PLAN', 'BUILD', true, false, false, [false]],
    ['strict BUILD exit', 'BUILD', 'REVIEW', false, false, false, [true, false]],
    ['strict BUILD rejection', 'BUILD', 'REVIEW', true, false, false, [true]],
    ['disabled UI', 'PLAN', 'BUILD', false, true, false, [false]],
    ['dashboard write failure', 'PLAN', 'BUILD', false, false, true, [false]],
  ]) {
    await t.test(name, (t) => {
      verification.mock.resetCalls();
      inspection.mock.resetCalls();
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), '10x-advance-count-'));
      t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
      const workspaceRoot = path.join(directory, 'workspace');
      const uiPath = path.join(workspaceRoot, '.10x-squad', 'ui.json');
      fs.mkdirSync(path.dirname(uiPath), { recursive: true });
      fs.writeFileSync(uiPath, JSON.stringify({ enabled: !disableUi, auto_open: false }));
      const stateFile = path.join(directory, 'project.json');
      const dashboard = path.join(directory, 'dashboard.html');
      if (failSync) fs.mkdirSync(dashboard);
      fs.writeFileSync(stateFile, JSON.stringify({
        schema_version: 1,
        slug: path.basename(directory),
        title: 'Count board inspections',
        tier: 'standard_ambiguous',
        status: 'active',
        phase: from,
        updated_at: '2026-10-15T10:00:00.000Z',
        next_action: 'Advance after verification.',
        unresolved_questions: [],
        artifacts: {
          context: 'CONTEXT.md', brief: 'brief.md', spec: 'spec.md', gate_plan: 'gate-plan.json', build: 'build.md',
        },
      }));
      fs.writeFileSync(path.join(directory, 'CONTEXT.md'), '# Context');
      fs.writeFileSync(path.join(directory, 'brief.md'), sampleBrief);
      fs.writeFileSync(path.join(directory, 'spec.md'), sampleSpec);
      fs.writeFileSync(path.join(directory, 'gate-plan.json'), JSON.stringify(validateHandoff({ brief: sampleBrief, spec: sampleSpec })));
      const cited = drift ? sampleBuild.replace('payment_calculator.rb', 'unplanned.rb') : sampleBuild;
      fs.writeFileSync(path.join(directory, 'build.md'), `${cited}- \`notes.txt\` (support) — Working notes.\n`);

      const result = run({ projectDirectory: directory, targetPhase: to, workspaceRoot, enforceFilePlan: true });
      const rejected = from === 'BUILD' && drift;
      assert.equal(result.ok, !rejected, JSON.stringify(result.errors));
      assert.equal(inspection.mock.callCount(), rejected ? 0 : 1);
      assert.deepEqual(verification.mock.calls.map(({ arguments: [input] }) => input.enforceFilePlan), verifies);
      assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).phase, rejected ? from : to);
      if (from === 'BUILD') {
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'gate-verify-build.json'), 'utf8')), result.build_verification);
      }
      if (rejected) {
        assert.deepEqual(result.errors.map(({ code }) => code), ['UNPLANNED_BUILD_FILES', 'UNTOUCHED_FILE_PLAN_ENTRIES']);
        assert.equal(fs.existsSync(dashboard), false);
        return;
      }
      assert.deepEqual(result.sharpness, inspection.mock.calls[0].result.sharpness);
      assert.equal(result.sharpness.build_scope, drift ? 0.88 : 1);
      if (failSync) {
        assert.equal(result.ui, null);
        assert.equal(result.board_error.code, 'BOARD_UPDATE_FAILED');
      } else if (disableUi) {
        assert.equal(result.ui.dashboard_path, null);
        assert.equal(fs.existsSync(dashboard), false);
      } else {
        const script = fs.readFileSync(result.ui.state_js_path, 'utf8');
        assert.match(script, /"built_files\\":1/);
      }
    });
  }
});

test('toggle-ui CLI toggles workspace UI config and controls automatic dashboard.html syncing', () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-toggle-ui-'));
  const projectDir = path.join(workspace, 'ui-demo');
  fs.mkdirSync(projectDir, { recursive: true });
  fs.writeFileSync(path.join(projectDir, 'CONTEXT.md'), '# UI Demo\n');
  fs.writeFileSync(
    path.join(projectDir, 'project.json'),
    JSON.stringify({
      schema_version: 1,
      slug: 'ui-demo',
      title: 'UI Demo',
      tier: 'standard_clear',
      status: 'active',
      phase: 'INTAKE',
      updated_at: '2026-10-15T10:00:00.000Z',
      next_action: 'Advance to PLAN.',
      unresolved_questions: [],
      artifacts: { context: 'CONTEXT.md' },
    })
  );

  // Turn UI off in workspace scope
  const offRes = spawnSync(
    process.execPath,
    [cliPath, 'toggle-ui', '--off', '--scope', 'workspace', '--workspace-root', workspace],
    { cwd: packageRoot, encoding: 'utf8' }
  );
  assert.equal(offRes.status, 0, offRes.stderr || offRes.stdout);
  const offJson = JSON.parse(offRes.stdout);
  assert.equal(offJson.enabled, false);

  const step1 = advancePhase({ projectDirectory: projectDir, targetPhase: 'PLAN', workspaceRoot: workspace });
  assert.equal(step1.ok, true);
  assert.equal(step1.ui.enabled, false);
  assert.equal(fs.existsSync(path.join(projectDir, 'dashboard.html')), false);

  // Toggle back on with --toggle and --project
  const toggleOnRes = spawnSync(
    process.execPath,
    [cliPath, 'toggle-ui', '--toggle', '--scope', 'workspace', '--workspace-root', workspace, '--project', projectDir],
    { cwd: packageRoot, encoding: 'utf8' }
  );
  assert.equal(toggleOnRes.status, 0, toggleOnRes.stderr || toggleOnRes.stdout);
  const onJson = JSON.parse(toggleOnRes.stdout);
  assert.equal(onJson.enabled, true);
  assert.ok(fs.existsSync(path.join(projectDir, 'dashboard.html')));
  assert.ok(fs.existsSync(path.join(projectDir, 'board-state.js')));
  const html = fs.readFileSync(path.join(projectDir, 'dashboard.html'), 'utf8');
  assert.doesNotMatch(html, /setTimeout\(\(\)\s*=>\s*\{\s*triggerSimulation\(\);/);
  assert.match(html, /window\.__10X_BOARD_UPDATE/);
});

test('inspectProjectBoard keeps Verify active when Cobalt finishes review.md while Sentinel and Ralph are still running', () => {
  const { inspectProjectBoard } = require('../assets/runtime/workflow-board');
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-live-review-'));
  fs.writeFileSync(path.join(projectDir, 'CONTEXT.md'), '# PR Review\n');
  fs.writeFileSync(
    path.join(projectDir, 'spec.md'),
    `${sampleSpec}\n## Sensitive Surface\n- Money-math and raw SQL\n`
  );
  fs.writeFileSync(path.join(projectDir, 'build.md'), sampleBuild);
  fs.writeFileSync(
    path.join(projectDir, 'review.md'),
    `## Verdict: APPROVE\n\n## Findings\nNone.\n\n## Summary\nLooks good.\n`
  );
  fs.writeFileSync(
    path.join(projectDir, 'project.json'),
    JSON.stringify({
      schema_version: 1,
      slug: 'pay-1903-pr-review',
      title: 'PR Review',
      tier: 'standard_clear',
      status: 'active',
      phase: 'REVIEW',
      updated_at: '2026-10-15T20:06:43.732Z',
      next_action: 'Dispatch Cobalt, Sentinel, and Ralph in the verification wave.',
      unresolved_questions: [],
      artifacts: {
        context: 'CONTEXT.md',
        spec: 'spec.md',
        build: 'build.md',
        review: 'review.md',
      },
    })
  );

  const board = inspectProjectBoard(projectDir);
  assert.equal(board.counts.total_agents, 5);
  assert.equal(board.counts.completed_agents, 3);
  assert.equal(board.counts.active_agents, 2);

  const verifyCard = board.cards.find((c) => c.id === 'verify');
  assert.equal(verifyCard.state, 'active');
  assert.equal(verifyCard.badge, '● 1/3 done');
  assert.equal(verifyCard.agents.find((a) => a.id === 'cobalt').state, 'done');
  assert.equal(verifyCard.agents.find((a) => a.id === 'sentinel').state, 'active');
  assert.equal(verifyCard.agents.find((a) => a.id === 'ralph').state, 'active');
});

test('inspectProjectBoard computes stage/agent bottleneck durations and tracks non-linear REVIEW -> BUILD rework loopbacks', () => {
  const { inspectProjectBoard } = require('../assets/runtime/workflow-board');
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-loopback-'));

  const writeWithMtime = (relPath, content, epochSec) => {
    const full = path.join(projectDir, relPath);
    fs.writeFileSync(full, content);
    fs.utimesSync(full, epochSec, epochSec);
  };

  writeWithMtime('CONTEXT.md', '# Non-linear Demo\n', 1700000000);
  writeWithMtime('spec.md', sampleSpec, 1700000090); // 1m 30s
  writeWithMtime('gate-plan.json', '{"ok":true}', 1700000090);
  writeWithMtime('build.md', sampleBuild, 1700000330); // +4m 00s
  writeWithMtime('gate-build.json', '{"ok":true}', 1700000330);
  writeWithMtime(
    'review.md',
    `## Verdict: REQUEST_CHANGES\n\n## Findings\n1. **[MAJOR]** — Tenant scope (K1) — \`app/services/payment_calculator.rb:12\`\n   Missing tenant predicate.\n   Proof: Payment.find(id) at app/services/payment_calculator.rb:12\n\n## Summary\nNeeds K1 fix.\n`,
    1700001050
  ); // +12m 00s

  // 1. In REVIEW when review.md is submitted
  fs.writeFileSync(
    path.join(projectDir, 'project.json'),
    JSON.stringify({
      schema_version: 1,
      slug: path.basename(projectDir),
      title: 'Loopback Demo',
      tier: 'standard_clear',
      status: 'active',
      phase: 'REVIEW',
      updated_at: new Date(1700001050 * 1000).toISOString(),
      next_action: 'Route verified blocking finding to Linus.',
      unresolved_questions: [],
      artifacts: {
        context: 'CONTEXT.md',
        spec: 'spec.md',
        gate_plan: 'gate-plan.json',
        build: 'build.md',
        gate_build: 'gate-build.json',
        review: 'review.md',
      },
    })
  );

  const reviewBoard = inspectProjectBoard(projectDir);
  assert.equal(reviewBoard.timing.plan_label, '1m 30s');
  assert.equal(reviewBoard.timing.build_label, '4m');
  assert.equal(reviewBoard.timing.verify_label, '12m');
  assert.equal(reviewBoard.timing.bottleneck_stage, 'Verify');
  assert.equal(reviewBoard.cards.find((c) => c.id === 'verify').is_bottleneck, true);

  // 2. Non-linear loopback: REVIEW -> BUILD (REQUEST_CHANGES)
  fs.writeFileSync(
    path.join(projectDir, 'project.json'),
    JSON.stringify({
      schema_version: 1,
      slug: path.basename(projectDir),
      title: 'Loopback Demo',
      tier: 'standard_clear',
      status: 'active',
      phase: 'BUILD',
      updated_at: new Date(1700001060 * 1000).toISOString(),
      next_action: 'Linus fixing K1 tenant-scope finding (Cycle 2).',
      unresolved_questions: [],
      artifacts: {
        context: 'CONTEXT.md',
        spec: 'spec.md',
        gate_plan: 'gate-plan.json',
        build: 'build.md',
        gate_build: 'gate-build.json',
        review: 'review.md',
      },
    })
  );

  const reworkBoard = inspectProjectBoard(projectDir);
  assert.equal(reworkBoard.timing.non_linear.active, true);
  assert.equal(reworkBoard.timing.non_linear.mode, 'rework-to-build');
  assert.equal(reworkBoard.timing.non_linear.reason, 'REQUEST_CHANGES');
  assert.equal(reworkBoard.timing.non_linear.cycles.build, 2);

  const buildCard = reworkBoard.cards.find((c) => c.id === 'build');
  assert.equal(buildCard.state, 'active');
  assert.equal(buildCard.badge, '↻ cycle 2 · build');
  assert.equal(buildCard.agents[0].state, 'active');
  assert.equal(buildCard.agents[0].cycle, 2);

  const verifyCard = reworkBoard.cards.find((c) => c.id === 'verify');
  assert.equal(verifyCard.state, 'rework');
  assert.equal(verifyCard.badge, '↺ rework -> build');
});
test('parseFilePlan supports Markdown tables and Appendix fallback, and verifyBuild flags EMPTY_FILE_PLAN', () => {
  const { parseFilePlan } = require('../assets/runtime/build-verifier');

  const tableSpec = `
## Summary
Table-formatted File Plan.

## File Plan
| # | File | Action | Purpose |
|---|------|--------|---------|
| 1 | \`frontend/src/components/IntakeExperience.tsx\` | Modify | Inline intake |
| 2 | \`frontend/src/components/__tests__/intake-experience.test.tsx\` | Modify | Unit tests |

## Acceptance Criteria
1. (AC1) Works.
`;
  assert.deepEqual(parseFilePlan(tableSpec), [
    'frontend/src/components/IntakeExperience.tsx',
    'frontend/src/components/__tests__/intake-experience.test.tsx',
  ]);

  const appendixSpec = `
## Summary
Appendix fallback File Plan.

## File Plan
See Appendix A for the full 2-file table.

## Acceptance Criteria
1. (AC1) Works.

## Appendix A — File Plan Table
| File | Action |
|------|--------|
| \`app/models/payment.rb\` | Modify |
| \`spec/models/payment_spec.rb\` | Modify |
`;
  assert.deepEqual(parseFilePlan(appendixSpec), [
    'app/models/payment.rb',
    'spec/models/payment_spec.rb',
  ]);

  const emptyPlanCheck = verifyBuild({
    spec: '## Summary\nNo files listed.\n## File Plan\nTBD.\n',
    build: '## Changelist\n- `app/models/payment.rb` (AC1) — Changed.\n',
  });
  assert.equal(emptyPlanCheck.scope_clean, false);
  assert.ok(emptyPlanCheck.warnings.some((w) => w.code === 'EMPTY_FILE_PLAN'));
});

test('D5 File Plan prefix and Appendix fallback ignore fenced headings and entries', () => {
  const spec = [
    '~~~', '## File Plan — example', '- `fake.js` — Ignore.', '~~~',
    '## File Plan — actual',
    '````markdown', '- `also-fake.js` — Ignore.', '```', 'See Appendix B.', '````',
    '- `real.js` — Required.', 'See Appendix A.',
    '~~~', '## Appendix A — Example', '- `fake-appendix.js` — Ignore.', '~~~',
    '## Appendix A — Actual File Plan', '~~~', '## Distraction', '- `example.js` — Ignore.', '~~~',
    '| File | Action |', '| --- | --- |', '| `appendix.js` | Keep |',
    '## Appendix B — Not selected', '- `unrelated.js` — Ignore.',
  ].join('\n');
  assert.deepEqual(parseFilePlan(spec), ['real.js', 'appendix.js']);
  const build = ['## Changelist', '~~~', '- `fake.js` (AC99) — Example.', '~~~',
    '- `real.js` (AC1) — Changed.', '- `appendix.js` (AC1) — Changed.'].join('\n');
  const result = verifyBuild({ spec, build, enforceFilePlan: true });
  assert.equal(result.scope_clean, true);
  assert.deepEqual(result.cited_files, ['real.js', 'appendix.js']);
  assert.equal(verifyBuild({
    spec: '~~~\n## File Plan\n- `nothing.js` — Example.',
    build,
  }).warnings.some((warning) => warning.code === 'EMPTY_FILE_PLAN'), false);
});

test('D8 every control parser rejects missing and option-like arguments before effects', async (t) => {
  for (const [args, message] of [
    [['validate-handoff', '--spec'], /--spec requires a path/],
    [['generate-registry', '--projects-root', '.', '--output'], /--output requires a path/],
    [['toggle-ui', '--on', '--scope', 'workspace', '--workspace-root'], /--workspace-root requires a value/],
  ]) {
    await t.test(args[0], (t) => {
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-control-options-'));
      t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
      for (const tail of [[], ['--help'], ['-h']]) {
        const result = spawnSync(process.execPath, [cliPath, ...args, ...tail], { cwd, encoding: 'utf8' });
        assert.equal(result.status, 2, result.stderr || result.stdout);
        assert.match(result.stderr, message);
      }
      assert.deepEqual(fs.readdirSync(cwd), []);
    });
  }
});

test('D12 bin help advertises the HTML board format and the CLI renders it', (t) => {
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-html-help-'));
  t.after(() => fs.rmSync(projectDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(projectDir, 'project.json'), JSON.stringify({
    title: 'HTML board', slug: 'html-board', phase: 'BUILD', status: 'active', tier: 'standard_clear',
    updated_at: new Date().toISOString(), next_action: 'Verify help and rendering.', artifacts: {},
  }));
  const run = (...args) => spawnSync(process.execPath, [cliPath, ...args], { encoding: 'utf8' });
  const help = run('--help');
  assert.equal(help.status, 0);
  const formats = /--format <name>\s+Board format: (.+)/.exec(help.stdout)[1].split(' | ');
  assert.deepEqual(formats, ['ascii', 'ansi', 'html', 'markdown', 'json']);
  for (const format of formats) assert.ok(renderBoard(projectDir, { format }).length > 0);
  const html = run('render-board', '--project', projectDir, '--format', 'html');
  assert.equal(html.status, 0, html.stderr);
  assert.match(html.stdout, /^<!DOCTYPE html>/);
  const invalid = run('render-board', '--project', projectDir, '--format', 'bogus');
  assert.equal(invalid.status, 2);
  assert.ok(invalid.stderr.includes(`Unknown board format: bogus. Accepted formats: ${formats.join(', ')}`), invalid.stderr);
});
test('partitionFilePlan normalizes PascalCase/kebab-case test stems and coalesces >4 disjoint files into bounded parallel batches', () => {
  const stemSpec = `
## File Plan
- \`frontend/src/components/IntakeExperience.tsx\` — Component
- \`frontend/src/components/__tests__/intake-experience.test.tsx\` — Component test
- \`frontend/src/services/BillingClient.ts\` — Billing client
- \`frontend/src/services/__tests__/billing-client.spec.ts\` — Billing test
`;
  const stemPartition = partitionFilePlan({ spec: stemSpec });
  assert.equal(stemPartition.mode, 'parallel_batches');
  assert.equal(stemPartition.batches.length, 2);
  assert.deepEqual(stemPartition.batches[0], [
    'frontend/src/components/IntakeExperience.tsx',
    'frontend/src/components/__tests__/intake-experience.test.tsx',
  ]);

  const manyDisjointSpec = `
## File Plan
- \`frontend/src/a/One.tsx\` — 1
- \`frontend/src/b/Two.tsx\` — 2
- \`frontend/src/c/Three.tsx\` — 3
- \`frontend/src/d/Four.tsx\` — 4
- \`frontend/src/e/Five.tsx\` — 5
- \`frontend/src/f/Six.tsx\` — 6
- \`frontend/src/g/Seven.tsx\` — 7
`;
  const coalesced = partitionFilePlan({ spec: manyDisjointSpec });
  assert.equal(coalesced.mode, 'parallel_batches');
  assert.equal(coalesced.batches.length, 3);
});
