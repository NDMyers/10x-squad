'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawnSync } = require('node:child_process');
const test = require('node:test');
const { promisify } = require('node:util');
const { symlinkOrSkip } = require('./support/platform');

const packageRoot = path.resolve(__dirname, '..');
const controlPath = path.join(packageRoot, 'assets', 'runtime', 'control.js');
const projectState = require('../assets/runtime/project-state');
const { generateRegistry, loadProjectRecords, splitMarkdownRow, transitionProject, validateProject } = projectState;
const { digestText, validateHandoff } = require('../assets/runtime/handoff-validator');
const routingConstants = require('../assets/skills/10x-squad-configure-tiers/scripts/routing-constants');

function makeProject(root, slug, overrides = {}) {
  const projectDirectory = path.join(root, slug);
  fs.mkdirSync(projectDirectory, { recursive: true });
  const artifactFiles = {
    context: 'CONTEXT.md',
    brief: 'brief.md',
    spec: 'spec.md',
    gate_plan: 'gate-plan.json',
    build: 'build.md',
    gate_build: 'gate-build.json',
    review: 'review.md',
    tests: 'tests.md',
  };
  const tier = overrides.tier || 'standard_clear';
  const brief = '## Decision Table\n| ID | Decision | Rationale |\n|----|----------|-----------|\n| D1 | Preserve behavior. | Required. |\n';
  const spec = tier === 'standard_ambiguous' || tier === 'complex'
    ? '## Acceptance Criteria\n1. (AC1 ← D1) Behavior is preserved.\n'
    : '## Acceptance Criteria\n1. (AC1) Behavior is preserved.\n';
  const build = '## Changelist\n- `lib/example.js` (AC1) — Preserves behavior.\n';
  const handoffInput = tier === 'standard_ambiguous' || tier === 'complex' ? { brief, spec } : { spec };
  fs.writeFileSync(path.join(projectDirectory, artifactFiles.context), `# ${slug}\n`);
  fs.writeFileSync(path.join(projectDirectory, artifactFiles.brief), brief);
  fs.writeFileSync(path.join(projectDirectory, artifactFiles.spec), spec);
  fs.writeFileSync(path.join(projectDirectory, artifactFiles.gate_plan), `${JSON.stringify(validateHandoff(handoffInput))}\n`);
  fs.writeFileSync(path.join(projectDirectory, artifactFiles.build), build);
  fs.writeFileSync(
    path.join(projectDirectory, artifactFiles.gate_build),
    `${JSON.stringify(validateHandoff({ ...handoffInput, build }))}\n`
  );
  fs.writeFileSync(path.join(projectDirectory, artifactFiles.review), '# Review\n');
  fs.writeFileSync(path.join(projectDirectory, artifactFiles.tests), '# Tests\n');

  const state = {
    schema_version: 1,
    slug,
    title: slug.replaceAll('-', ' '),
    tier,
    status: 'active',
    phase: 'BUILD',
    updated_at: '2026-08-21T12:00:00.000Z',
    next_action: 'Dispatch Linus with the validated spec.',
    unresolved_questions: [],
    artifacts: artifactFiles,
    ...overrides,
  };
  fs.writeFileSync(path.join(projectDirectory, 'project.json'), `${JSON.stringify(state, null, 2)}\n`);
  return { projectDirectory, state };
}

function error(result, code) {
  return result.errors.find((entry) => entry.code === code);
}

test('validates a compact project state and its current artifact pointers', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-projects-'));
  const { projectDirectory } = makeProject(root, 'alpha-project');

  const result = validateProject(projectDirectory);

  assert.equal(result.ok, true);
  assert.equal(result.state.slug, 'alpha-project');
  assert.deepEqual(result.errors, []);
});

test('project tier vocabulary stays aligned with model routing', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-tiers-'));

  assert.deepEqual(projectState.TIER_KEYS, routingConstants.TIER_KEYS);
  for (const tier of routingConstants.TIER_KEYS) {
    const { projectDirectory } = makeProject(root, `project-${tier}`, { tier });
    assert.equal(validateProject(projectDirectory).ok, true, tier);
  }
});

test('rejects invalid state, unsafe artifact paths, and missing artifacts together', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-invalid-state-'));
  const { projectDirectory, state } = makeProject(root, 'actual-folder', {
    slug: 'wrong-folder',
    tier: 'future-tier',
    status: 'active',
    next_action: '',
    artifacts: {
      escape: '../outside.md',
      missing: 'missing.md',
    },
    unexpected: true,
  });

  const result = validateProject(projectDirectory);

  assert.equal(result.ok, false);
  assert.ok(error(result, 'UNKNOWN_FIELDS').fields.includes('unexpected'));
  assert.ok(error(result, 'SLUG_MISMATCH'));
  assert.ok(error(result, 'INVALID_TIER'));
  assert.ok(error(result, 'NEXT_ACTION_REQUIRED'));
  assert.deepEqual(error(result, 'UNSAFE_ARTIFACT_PATHS').artifacts, ['escape']);
  assert.deepEqual(error(result, 'MISSING_ARTIFACTS').artifacts, ['missing']);
  assert.equal(state.slug, 'wrong-folder');
});

test('requires phase-specific canonical artifact pointers', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-required-artifacts-'));
  const { projectDirectory } = makeProject(root, 'review-project', {
    phase: 'REVIEW',
    artifacts: {},
  });

  const result = validateProject(projectDirectory);

  assert.equal(result.ok, false);
  assert.deepEqual(error(result, 'MISSING_REQUIRED_ARTIFACT_POINTERS').artifacts, [
    'build',
    'context',
    'gate_build',
    'gate_plan',
    'spec',
  ]);
});

test('rejects artifact symlinks that resolve outside the project root', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-artifact-symlink-'));
  const outside = path.join(root, 'outside.md');
  fs.writeFileSync(outside, 'outside\n');
  const { projectDirectory, state } = makeProject(root, 'symlink-project', { phase: 'INTAKE' });
  if (!symlinkOrSkip(t, outside, path.join(projectDirectory, 'external-context.md'))) return;
  fs.writeFileSync(
    path.join(projectDirectory, 'project.json'),
    `${JSON.stringify({ ...state, phase: 'INTAKE', artifacts: { context: 'external-context.md' } }, null, 2)}\n`
  );

  const result = validateProject(projectDirectory);

  assert.equal(result.ok, false);
  assert.deepEqual(error(result, 'EXTERNAL_ARTIFACT_PATHS').artifacts, ['context']);
});

test('only contained regular artifact files may supply gate evidence and inputs', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-gate-containment-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { projectDirectory, state } = makeProject(root, 'verified-project');
  const spec = path.join(projectDirectory, 'spec.md');
  const outside = path.join(root, 'outside.md');
  fs.copyFileSync(spec, outside);
  const gate = path.join(projectDirectory, 'gate-plan.json');
  if (!symlinkOrSkip(t, spec, path.join(projectDirectory, 'contained-spec.md'))) return;
  if (!symlinkOrSkip(t, gate, path.join(projectDirectory, 'contained-gate.json'))) return;
  if (!symlinkOrSkip(t, outside, path.join(projectDirectory, 'external-spec.md'))) return;
  state.artifacts.spec = 'contained-spec.md';
  state.artifacts.gate_plan = 'contained-gate.json';
  assert.deepEqual(projectState.validateProjectState(projectDirectory, state).errors, []);

  fs.mkdirSync(path.join(projectDirectory, 'directory.md'));
  const read = t.mock.method(fs, 'readFileSync');
  for (const [filename, code] of [
    ['external-spec.md', 'EXTERNAL_ARTIFACT_PATHS'],
    ['../outside.md', 'UNSAFE_ARTIFACT_PATHS'],
    ['not-found.md', 'MISSING_ARTIFACTS'],
    ['directory.md', 'NON_FILE_ARTIFACT_PATHS'],
  ]) {
    read.mock.resetCalls();
    state.artifacts.spec = filename;
    const result = projectState.validateProjectState(projectDirectory, state);
    assert.deepEqual(result.errors, [{ code, artifacts: ['spec'] }, { code: 'INVALID_GATE_ARTIFACTS', artifacts: ['gate_plan'] }]);
    assert.deepEqual(read.mock.calls.map(({ arguments: [file] }) => file), [fs.realpathSync(gate)]);
  }
});

test('requires successful gate artifacts for phases that depend on them', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-gate-state-'));
  const { projectDirectory } = makeProject(root, 'gate-project', { phase: 'REVIEW' });
  fs.writeFileSync(path.join(projectDirectory, 'gate-plan.json'), 'not-json\n');
  fs.writeFileSync(path.join(projectDirectory, 'gate-build.json'), '{"ok":false,"errors":[]}\n');

  const result = validateProject(projectDirectory);

  assert.equal(result.ok, false);
  assert.deepEqual(error(result, 'INVALID_GATE_ARTIFACTS').artifacts, ['gate_plan']);
  assert.deepEqual(error(result, 'FAILED_GATE_ARTIFACTS').artifacts, ['gate_build']);
});

test('rejects gate artifacts whose input hashes no longer match current artifacts', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-stale-gate-'));
  const { projectDirectory } = makeProject(root, 'stale-gate-project', { phase: 'REVIEW' });
  fs.appendFileSync(path.join(projectDirectory, 'spec.md'), '\nChanged after gate.\n');

  const result = validateProject(projectDirectory);

  assert.equal(result.ok, false);
  assert.deepEqual(error(result, 'STALE_GATE_ARTIFACTS').artifacts, ['gate_build', 'gate_plan']);
});

test('recomputes gate semantics instead of trusting forged passing evidence', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-forged-gate-'));
  const { projectDirectory } = makeProject(root, 'forged-gate-project', { phase: 'REVIEW' });
  const buildPath = path.join(projectDirectory, 'build.md');
  fs.appendFileSync(buildPath, '- `lib/uncited.js` — Uncited change.\n');
  const gatePath = path.join(projectDirectory, 'gate-build.json');
  const forged = JSON.parse(fs.readFileSync(gatePath, 'utf8'));
  forged.input_hashes.build = digestText(fs.readFileSync(buildPath, 'utf8'));
  fs.writeFileSync(gatePath, JSON.stringify(forged));

  const result = validateProject(projectDirectory);

  assert.equal(result.ok, false);
  assert.deepEqual(error(result, 'FAILED_GATE_ARTIFACTS').artifacts, ['gate_build']);
});

test('complete state requires a null next action', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-complete-state-'));
  const { projectDirectory } = makeProject(root, 'complete-project', {
    status: 'complete',
    phase: 'DELIVER',
    next_action: 'Do more work.',
  });

  const result = validateProject(projectDirectory);

  assert.equal(result.ok, false);
  assert.ok(error(result, 'COMPLETED_PROJECT_HAS_NEXT_ACTION'));
});

test('requires a canonical UTC ISO timestamp', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-timestamp-'));
  const { projectDirectory } = makeProject(root, 'timestamp-project', {
    updated_at: '08/21/2026 12:00 PM',
  });

  const result = validateProject(projectDirectory);

  assert.equal(result.ok, false);
  assert.ok(error(result, 'INVALID_UPDATED_AT'));
});

test('atomically applies an allowed project phase transition', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-transition-'));
  const { projectDirectory, state } = makeProject(root, 'transition-project', { phase: 'INTAKE' });
  const next = {
    ...state,
    phase: 'PLAN',
    updated_at: '2026-08-21T12:01:00.000Z',
    next_action: 'Dispatch Peter with the intake contract.',
  };

  const result = transitionProject(projectDirectory, next, state.updated_at);

  assert.equal(result.ok, true);
  assert.equal(result.previous_phase, 'INTAKE');
  assert.equal(result.state.phase, 'PLAN');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(projectDirectory, 'project.json'), 'utf8')), next);
  assert.deepEqual(fs.readdirSync(projectDirectory).filter((name) => name.includes('.tmp')), []);
});

test('both transition paths capture only committed rework and delivery, never implied acceptance', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10x-capture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { projectDirectory, state } = makeProject(root, 'example', { phase: 'REVIEW' });
  const log = path.join(projectDirectory, 'learning.json');
  const next = { ...state, phase: 'PLAN', updated_at: '2026-08-21T12:01:00.000Z' };
  assert.equal(transitionProject(projectDirectory, next, next.updated_at).ok, false);
  assert.equal(fs.existsSync(log), false);
  assert.equal(transitionProject(projectDirectory, next, state.updated_at).learning.signal, 'spec-dispute');
  const { advancePhase } = require('../assets/runtime/phase-runner');
  const advance = (targetPhase) => advancePhase({ projectDirectory, targetPhase, workspaceRoot: root });
  assert.equal(advance('BUILD').ok, true);
  assert.equal(advance('REVIEW').ok, true);
  const review = path.join(projectDirectory, 'review.md');
  fs.writeFileSync(review, [
    '## Verdict: REQUEST_CHANGES', '## Findings',
    '1. **[MAJOR]** - Wrong behavior (AC1) - `lib/example.js:12`',
    '   Proof: `lib/example.js:12` returns the wrong value for an empty list.',
  ].join('\n'));
  assert.equal(advance('TEST').ok, false);
  const back = advance('BUILD');
  assert.equal(back.ok, true, JSON.stringify(back.errors));
  assert.equal(back.learning.signal, 'review-rework');
  fs.writeFileSync(review, '## Verdict: APPROVE\n');
  assert.equal(advance('REVIEW').ok, true);
  assert.equal(advance('TEST').ok, true);
  assert.equal(advance('BUILD').learning.signal, 'test-rework');
  assert.equal(advance('REVIEW').ok, true);
  assert.equal(advance('TEST').ok, true);
  assert.equal(advance('DELIVER').learning.signal, 'delivered');
  assert.deepEqual(JSON.parse(fs.readFileSync(log)).events.map((e) => e.signal),
    ['spec-dispute', 'review-rework', 'test-rework', 'delivered']);
});

test('an unavailable learning log reports capture failure without undoing a committed transition', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10x-capture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { projectDirectory, state } = makeProject(root, 'broken-log', { phase: 'TEST' });
  const log = path.join(projectDirectory, 'learning.json');
  fs.writeFileSync(log, 'broken');
  const next = { ...state, phase: 'BUILD', updated_at: '2026-08-21T12:01:00.000Z' };
  const result = transitionProject(projectDirectory, next, state.updated_at);
  assert.equal(result.ok, true);
  assert.equal(result.learning.code, 'LEARNING_CAPTURE_FAILED');
  assert.deepEqual(validateProject(projectDirectory).state, next);
  assert.equal(fs.readFileSync(log, 'utf8'), 'broken');
});

test('rejects illegal, stale, and terminal transitions without mutating state', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-rejected-transition-'));
  const { projectDirectory, state } = makeProject(root, 'rejected-project', { phase: 'INTAKE' });
  const statePath = path.join(projectDirectory, 'project.json');
  const before = fs.readFileSync(statePath, 'utf8');

  const illegal = transitionProject(projectDirectory, {
    ...state,
    phase: 'REVIEW',
    updated_at: '2026-08-21T12:01:00.000Z',
  }, state.updated_at);
  assert.ok(error(illegal, 'ILLEGAL_PHASE_TRANSITION'));
  assert.equal(fs.readFileSync(statePath, 'utf8'), before);

  const stale = transitionProject(projectDirectory, {
    ...state,
    phase: 'PLAN',
  }, state.updated_at);
  assert.ok(error(stale, 'UPDATED_AT_NOT_ADVANCED'));
  assert.equal(fs.readFileSync(statePath, 'utf8'), before);

  const completed = {
    ...state,
    status: 'complete',
    phase: 'DELIVER',
    next_action: null,
    updated_at: '2026-08-21T12:02:00.000Z',
  };
  fs.writeFileSync(statePath, `${JSON.stringify(completed, null, 2)}\n`);
  const terminal = transitionProject(projectDirectory, {
    ...completed,
    title: 'Changed after completion',
    updated_at: '2026-08-21T12:03:00.000Z',
  }, completed.updated_at);
  assert.ok(error(terminal, 'TERMINAL_PROJECT'));
  assert.equal(JSON.parse(fs.readFileSync(statePath, 'utf8')).title, completed.title);
});

test('rejects a stale transition after another caller advances the project', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-concurrent-transition-'));
  const { projectDirectory, state } = makeProject(root, 'concurrent-project', { phase: 'REVIEW' });
  const first = transitionProject(projectDirectory, {
    ...state,
    phase: 'BUILD',
    updated_at: '2026-08-21T12:01:00.000Z',
  }, state.updated_at);
  assert.equal(first.ok, true);

  const second = transitionProject(projectDirectory, {
    ...state,
    phase: 'TEST',
    updated_at: '2026-08-21T12:02:00.000Z',
  }, state.updated_at);

  assert.equal(second.ok, false);
  assert.ok(error(second, 'STATE_VERSION_MISMATCH'));
  assert.equal(validateProject(projectDirectory).state.phase, 'BUILD');
});

test('generates PROJECTS.md from validated project states in slug order', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-registry-'));
  makeProject(root, 'zeta-project', {
    title: 'Zeta | Project',
    tier: 'complex',
    phase: 'REVIEW',
    updated_at: '2026-08-20T10:00:00.000Z',
  });
  makeProject(root, 'alpha-project', {
    title: 'Alpha Project',
    status: 'complete',
    phase: 'DELIVER',
    next_action: null,
    updated_at: '2026-08-21T10:00:00.000Z',
  });

  const registry = generateRegistry(root);

  assert.ok(registry.indexOf('Alpha Project') < registry.indexOf('Zeta \\| Project'));
  assert.match(registry, /\| Alpha Project \| standard_clear \| complete \| DELIVER \|/);
  assert.match(registry, /\[projects\/alpha-project\/\]\(<projects\/alpha-project\/>\)/);
  assert.match(registry, /2026-08-21/);
});

test.describe('D4 transition lock recovery', () => {
  function lockFixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-lock-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const { projectDirectory, state } = makeProject(root, 'lock-project');
    const next = { ...state, updated_at: '2026-08-21T12:01:00.000Z', next_action: 'Finish the build.' };
    return { projectDirectory, state, next, lockPath: path.join(projectDirectory, '.project-transition.lock') };
  }

  test('D4 blocks live, unreadable, and permission-unknown fresh owners', async (t) => {
    for (const kind of ['live', 'malformed', 'permission denied']) {
      await t.test(kind, (t) => {
        const { projectDirectory, state, next, lockPath } = lockFixture(t);
        const contents = kind === 'malformed' ? '{partial' : JSON.stringify({ pid: process.pid, created_at: new Date().toISOString() });
        fs.writeFileSync(lockPath, contents);
        const rename = fs.renameSync;
        t.mock.method(fs, 'renameSync', (from, to) => {
          assert.notEqual(to, lockPath, 'must not rename over an existing legacy lock');
          return rename(from, to);
        });
        if (kind === 'permission denied') {
          t.mock.method(process, 'kill', () => { throw Object.assign(new Error('permission denied'), { code: 'EPERM' }); });
        }
        const result = transitionProject(projectDirectory, next, state.updated_at);
        assert.equal(result.ok, false);
        assert.ok(error(result, 'PROJECT_TRANSITION_LOCKED'));
        assert.equal(result.lock_reclaimed, false);
        assert.equal(fs.readFileSync(lockPath, 'utf8'), contents);
        assert.deepEqual(validateProject(projectDirectory).state, state);
      });
    }
  });

  test('D4 reclaims dead, expired live, and old metadata-free owner records', async (t) => {
    const child = spawnSync(process.execPath, ['-e', ''], { timeout: 2500 });
    assert.equal(child.status, 0);
    for (const kind of ['dead', 'expired live', 'old metadata-free', 'version mismatch']) {
      await t.test(kind, (t) => {
        const { projectDirectory, state, next, lockPath } = lockFixture(t);
        const fresh = new Date().toISOString();
        const old = new Date(Date.now() - 11 * 60_000);
        const expired = kind !== 'dead';
        if (kind === 'old metadata-free') {
          fs.writeFileSync(lockPath, '');
          fs.utimesSync(lockPath, old, old);
        } else {
          fs.mkdirSync(lockPath);
          fs.writeFileSync(path.join(lockPath, 'owner-10000000-1000-4000-8000-000000000000'), JSON.stringify({
            pid: kind === 'dead' ? child.pid : process.pid,
            created_at: expired ? old.toISOString() : fresh,
          }));
        }
        const mismatch = kind === 'version mismatch';
        const result = transitionProject(projectDirectory, next, mismatch ? next.updated_at : state.updated_at);
        assert.equal(result.lock_reclaimed, true);
        assert.equal(result.ok, !mismatch);
        if (mismatch) assert.ok(error(result, 'STATE_VERSION_MISMATCH'));
        assert.deepEqual(validateProject(projectDirectory).state, mismatch ? state : next);
        assert.equal(fs.existsSync(lockPath), false);
      });
    }
  });

  test('D4 simultaneous reclaim attempts commit only one successor', async (t) => {
    const { projectDirectory, state, next, lockPath } = lockFixture(t);
    fs.mkdirSync(lockPath);
    fs.writeFileSync(path.join(lockPath, 'owner-10000000-1000-4000-8000-000000000000'), JSON.stringify({
      pid: process.pid, created_at: new Date(Date.now() - 11 * 60_000).toISOString(),
    }));
    const transition = `const [modulePath, dir, draft, expected] = process.argv.slice(1);
      console.log(JSON.stringify(require(modulePath).transitionProject(dir, JSON.parse(draft), expected)));`;
    const attempt = (draft) => promisify(execFile)(
      process.execPath,
      ['-e', transition, require.resolve('../assets/runtime/project-state'), projectDirectory, JSON.stringify(draft), state.updated_at],
      { timeout: 3000 }
    ).then(({ stdout }) => JSON.parse(stdout));
    const results = await Promise.all([attempt(next), attempt({ ...next, next_action: 'A competing next action.' })]);
    const winners = results.filter((result) => result.ok);
    assert.equal(winners.length, 1);
    assert.equal(results.filter((result) => result.lock_reclaimed).length, 1);
    assert.deepEqual(validateProject(projectDirectory).state, winners[0].state);
    assert.ok(results.some((result) => error(result, 'PROJECT_TRANSITION_LOCKED') || error(result, 'STATE_VERSION_MISMATCH')));
    assert.equal(fs.existsSync(lockPath), false);
  });

  test('D4 a live commit is pinned through the atomic state replacement', (t) => {
    const { projectDirectory, state, next, lockPath } = lockFixture(t);
    const committing = 'commit-10000000-1000-4000-8000-000000000000';
    fs.mkdirSync(lockPath);
    fs.writeFileSync(path.join(lockPath, committing), JSON.stringify({
      pid: process.pid, created_at: new Date(Date.now() - 11 * 60_000).toISOString(),
    }));
    const result = transitionProject(projectDirectory, next, state.updated_at);
    assert.ok(error(result, 'PROJECT_TRANSITION_LOCKED'));
    assert.equal(result.lock_reclaimed, false);
    assert.deepEqual(validateProject(projectDirectory).state, state);
    assert.deepEqual(fs.readdirSync(lockPath), [committing]);
  });

  test('D4 a displaced owner cannot commit or remove the successor record', (t) => {
    const { projectDirectory, state, next, lockPath } = lockFixture(t);
    const successor = path.join(lockPath, 'owner-10000000-1000-4000-8000-000000000000');
    const rename = fs.renameSync;
    let inspectedOwner;
    t.mock.method(fs, 'renameSync', (from, to) => {
      if (path.dirname(from) === lockPath && path.basename(to).startsWith('commit-')) {
        inspectedOwner = JSON.parse(fs.readFileSync(from, 'utf8'));
        fs.unlinkSync(from);
        fs.writeFileSync(successor, JSON.stringify({ pid: process.pid, created_at: new Date().toISOString() }));
      }
      return rename(from, to);
    });
    const result = transitionProject(projectDirectory, next, state.updated_at);
    assert.equal(inspectedOwner?.pid, process.pid);
    assert.ok(Number.isFinite(Date.parse(inspectedOwner.created_at)));
    assert.equal(result.ok, false);
    assert.ok(error(result, 'PROJECT_TRANSITION_LOCKED'));
    assert.deepEqual(validateProject(projectDirectory).state, state);
    assert.deepEqual(fs.readdirSync(lockPath), [path.basename(successor)]);
    assert.deepEqual(fs.readdirSync(projectDirectory).filter((file) => file.endsWith('.tmp')), []);
  });
});

test('registry generation preserves and labels legacy projects during migration', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-legacy-registry-'));
  makeProject(root, 'managed-project');
  const legacyDirectory = path.join(root, 'legacy-project');
  const unregisteredDirectory = path.join(root, 'unregistered-project');
  fs.mkdirSync(legacyDirectory);
  fs.mkdirSync(unregisteredDirectory);
  fs.writeFileSync(path.join(legacyDirectory, 'CONTEXT.md'), '# Legacy\n');

  const existing = [
    '# 10x Squad Projects',
    '',
    '| Project | Tier | Status | Path | Last Active |',
    '|---------|------|--------|------|-------------|',
    '| Legacy \\| Name | Standard (clear) | COMPLETE | [projects/legacy-project/](projects/legacy-project/) | 2026-07-01 |',
    '',
  ].join('\n');

  const registry = generateRegistry(root, existing);
  const regenerated = generateRegistry(root, registry);

  assert.match(registry, /\| Legacy \\\| Name \| Standard \(clear\) \| COMPLETE \| UNMANAGED \|/);
  assert.match(regenerated, /\| Legacy \\\| Name \| Standard \(clear\) \| COMPLETE \| UNMANAGED \|/);
  assert.match(registry, /\| unregistered-project \| unmanaged \| unmanaged \| UNMANAGED \|/);
  assert.match(registry, /Legacy projects remain visible but must receive `project\.json` before resumption/);
});

test('D7 registry escapes all cells and round-trips bare and angle-delimited links', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-escaped-registry-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const slug = 'legacy [account] (archive)';
  fs.mkdirSync(path.join(root, slug));
  makeProject(root, 'managed-project', { title: 'Managed \\| [title]\r\nnext line' });
  const title = 'Legacy \\| [title]';
  const tier = 'Custom | tier';
  const status = 'HELD [local] \\ support';
  const phase = 'REVIEW | RETRY';
  const old = String.raw`| Legacy \\\| \[title\] | Custom \| tier | HELD \[local\] \\ support | REVIEW \| RETRY | no | [projects/${slug}/](projects/${slug}/) | 2026-07 |`;

  const first = generateRegistry(root, old);
  assert.match(first, /\(<projects\/legacy%20%5Baccount%5D%20\(archive\)\/>\)/);
  assert.ok(first.includes(String.raw`Managed \\\| \[title\] next line`));
  assert.equal(generateRegistry(root, first), first);
  const rows = first.split('\n').filter((line) => line.startsWith('|')).slice(2);
  assert.deepEqual(rows.map((row) => splitMarkdownRow(row).length), [7, 7]);
  assert.deepEqual(loadProjectRecords(root, first).find((record) => record.slug === slug), {
    slug, title, tier, status, phase, updated_at: '2026-07', managed: false,
  });
});

test('control CLI validates state and writes a generated registry', (t) => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-state-cli-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const projectsRoot = path.join(workspace, '10x-squad-artifacts', 'projects');
  const { projectDirectory } = makeProject(projectsRoot, 'cli-project');
  const registryPath = path.join(workspace, '10x-squad-artifacts', 'PROJECTS.md');

  const validation = spawnSync(process.execPath, [controlPath, 'validate-project', '--project', projectDirectory], {
    cwd: workspace,
    encoding: 'utf8',
  });

  assert.equal(validation.status, 0, validation.stderr || validation.stdout);
  assert.equal(JSON.parse(validation.stdout).ok, true);

  const generation = spawnSync(
    process.execPath,
    [controlPath, 'generate-registry', '--projects-root', projectsRoot, '--output', registryPath],
    { cwd: workspace, encoding: 'utf8' }
  );
  assert.equal(generation.status, 0, generation.stderr || generation.stdout);
  assert.deepEqual(JSON.parse(generation.stdout), { ok: true, projects: 1, output: registryPath });
  assert.match(fs.readFileSync(registryPath, 'utf8'), /cli project/);
});

test('generate-registry loads once, emits the same mixed records, and syncs the managed dashboard', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-registry-load-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const previousXdg = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = root;
  t.after(() => {
    if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previousXdg;
  });
  const projectsRoot = path.join(root, 'projects');
  const { projectDirectory } = makeProject(projectsRoot, 'managed');
  fs.mkdirSync(path.join(projectsRoot, 'legacy'));
  const unmanaged = path.join(projectsRoot, 'unmanaged');
  fs.mkdirSync(unmanaged);
  const existing = '| Legacy | lite | COMPLETE | [projects/legacy/](projects/legacy/) | 2026-07-01 |\n';
  const output = path.join(root, 'PROJECTS.md');
  fs.writeFileSync(output, existing);
  const expected = generateRegistry(projectsRoot, existing);
  const stat = t.mock.method(fs, 'statSync');
  const log = t.mock.method(console, 'log', () => {});
  const command = require(controlPath).main;
  assert.equal(command(['node', controlPath, 'generate-registry', '--projects-root', projectsRoot, '--output', output]), 0);
  assert.equal(stat.mock.calls.filter(({ arguments: [file] }) => file === unmanaged).length, 1);
  assert.deepEqual(log.mock.calls.map(({ arguments: [line] }) => JSON.parse(line)), [{ ok: true, projects: 3, output }]);
  assert.equal(fs.readFileSync(output, 'utf8'), expected);
  assert.match(fs.readFileSync(path.join(projectDirectory, 'dashboard.html'), 'utf8'), /Workflow Monitor/);
  assert.match(fs.readFileSync(path.join(projectDirectory, 'board-state.js'), 'utf8'), /__10X_BOARD_UPDATE/);
  assert.equal(fs.existsSync(path.join(projectsRoot, 'legacy', 'dashboard.html')), false);
  assert.equal(fs.existsSync(path.join(unmanaged, 'dashboard.html')), false);
});

test('control CLI applies a validated project transition', () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-transition-cli-'));
  const { projectDirectory, state } = makeProject(workspace, 'cli-transition', { phase: 'INTAKE' });
  const nextStatePath = path.join(workspace, 'next-state.json');
  fs.writeFileSync(nextStatePath, JSON.stringify({
    ...state,
    phase: 'PLAN',
    updated_at: '2026-08-21T12:01:00.000Z',
  }));

  const result = spawnSync(
    process.execPath,
    [
      controlPath,
      'transition-project',
      '--project',
      projectDirectory,
      '--state',
      nextStatePath,
      '--expected-updated-at',
      state.updated_at,
    ],
    { cwd: workspace, encoding: 'utf8' }
  );

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.equal(JSON.parse(result.stdout).state.phase, 'PLAN');
  assert.equal(validateProject(projectDirectory).state.phase, 'PLAN');
});