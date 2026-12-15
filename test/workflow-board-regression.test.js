'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const test = require('node:test');
const vm = require('node:vm');

const workflowBoard = require('../assets/runtime/workflow-board');
const { inspectProjectBoard, renderBoard, renderHtmlDashboard, serveBoard, syncProjectDashboard } = workflowBoard;
const { PERSONA_KEYS, TIER_KEYS } = require('../assets/skills/10x-squad-configure-tiers/scripts/routing-constants');
const engine = require('../assets/skills/10x-squad-configure-tiers/scripts/model-tier-config');

const cliPath = path.resolve(__dirname, '../bin/10x-squad.js');

const spec = `
## Summary
Update the service.

## File Plan
- \`src/service.js\` — Update the service.

## Acceptance Criteria
1. (AC1) The service works.

## Sensitive Surface
- Service boundary.
`;

const build = '## Changelist\n- `src/service.js` (AC1) — Updated the service.\n';
const review = '## Verdict: APPROVE\n\n## Findings\nNone.\n';

function writeAt(directory, name, content, timestamp) {
  const file = path.join(directory, name);
  fs.writeFileSync(file, content);
  fs.utimesSync(file, timestamp / 1000, timestamp / 1000);
}

function createProject(t, { phase = 'REVIEW', nextAction, now = Date.now(), canonical = false } = {}) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), '10x board regression-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const directory = canonical ? path.join(workspace, '10x-squad-artifacts', 'projects', 'example') : workspace;
  fs.mkdirSync(directory, { recursive: true });
  writeAt(directory, 'CONTEXT.md', '# Test\n', now - 40000);
  writeAt(directory, 'spec.md', spec, now - 35000);
  writeAt(directory, 'build.md', build, now - 30000);
  writeAt(directory, 'gate-build.json', '{"ok":true}', now - 30000);
  writeAt(directory, 'review.md', review, now - 20000);
  const state = {
    schema_version: 1,
    slug: path.basename(directory),
    title: 'Board regression',
    tier: 'standard_clear',
    status: 'active',
    phase,
    updated_at: new Date(now - 30000).toISOString(),
    next_action: nextAction || 'Dispatch Cobalt, Sentinel, and Ralph in the verification wave.',
    unresolved_questions: [],
    artifacts: {
      context: 'CONTEXT.md',
      spec: 'spec.md',
      build: 'build.md',
      review: 'review.md',
    },
  };
  fs.writeFileSync(path.join(directory, 'project.json'), JSON.stringify(state));
  return { directory, workspace, state, now };
}

function writeState(directory, state) {
  fs.writeFileSync(path.join(directory, 'project.json'), JSON.stringify(state));
}

function writeRouting(file, harnesses, version = 3) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  engine.atomicWriteJson(file, { schema_version: version, updated_at: '2026-01-01T00:00:00Z', harnesses });
}

function tierRow(value) {
  return Object.fromEntries(TIER_KEYS.map((tier) => [tier, typeof value === 'function' ? value(tier) : value]));
}

function routingProfile(prefix) {
  return { assignments: Object.fromEntries(PERSONA_KEYS.map((persona) =>
    [persona, tierRow((tier) => `${prefix}-${persona}-${tier}`)])) };
}

function routingFiles(workspace) {
  const homedir = path.join(workspace, 'home');
  const env = { XDG_CONFIG_HOME: path.join(workspace, 'xdg config') };
  const files = engine.configPaths({ workspaceRoot: workspace, env, homedir });
  return { ...files, options: { env, homedir } };
}

function boardStateScript(file) {
  let board;
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { window: { __10X_BOARD_UPDATE: (value) => { board = value; } } });
  return JSON.parse(JSON.stringify(board));
}

function boardEvents(reader) {
  const decoder = new TextDecoder();
  let buffer = '';
  return async (matches) => {
    let timeout;
    try {
      return await Promise.race([
        (async () => {
          while (true) {
            const end = buffer.indexOf('\n\n');
            if (end !== -1) {
              const entry = buffer.slice(0, end);
              buffer = buffer.slice(end + 2);
              const data = entry.split('\n').find((line) => line.startsWith('data: '));
              if (!data) continue;
              const board = JSON.parse(data.slice(6));
              if (matches(board)) return board;
            } else {
              const next = await reader.read();
              assert.equal(next.done, false);
              buffer += decoder.decode(next.value, { stream: true });
            }
          }
        })(),
        new Promise((_, reject) => {
          timeout = setTimeout(() => reject(new Error('Timed out waiting for a matching board event')), 2500);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  };
}

test('parallel verification keeps Ralph on the original timeline across phase and action changes', (t) => {
  const { directory, state, now } = createProject(t);
  const first = inspectProjectBoard(directory);
  const verify = first.cards.find((card) => card.id === 'verify');
  const ralph = verify.agents.find((agent) => agent.id === 'ralph');
  assert.equal(ralph.started_at_ms, now - 30000);
  assert.ok(Math.abs(first.timing.verify_ms - (Date.now() - (now - 30000))) < 1000);
  assert.equal(verify.started_at_ms, now - 30000);

  state.next_action = 'Wait for the remaining verifiers.';
  state.updated_at = new Date(now - 5000).toISOString();
  writeState(directory, state);
  const waiting = inspectProjectBoard(directory);
  const waitingRalph = waiting.cards.find((card) => card.id === 'verify').agents.find((agent) => agent.id === 'ralph');
  assert.equal(waitingRalph.state, 'active');
  assert.equal(waitingRalph.started_at_ms, now - 30000);

  state.phase = 'TEST';
  state.next_action = 'Verify Ralph test execution results.';
  state.updated_at = new Date(now).toISOString();
  writeState(directory, state);
  const testing = inspectProjectBoard(directory);
  const testingRalph = testing.cards.find((card) => card.id === 'verify').agents.find((agent) => agent.id === 'ralph');
  assert.equal(testingRalph.started_at_ms, now - 30000);
  assert.ok(Math.abs(testing.timing.verify_ms - (Date.now() - (now - 30000))) < 1000);
});

test('sequential test execution starts at TEST and counts the elapsed review time only once', (t) => {
  const { directory, state, now } = createProject(t, { nextAction: 'Dispatch Cobalt and Sentinel for review.' });
  inspectProjectBoard(directory);
  state.phase = 'TEST';
  state.next_action = 'Dispatch Ralph for tests.';
  state.updated_at = new Date(now - 5000).toISOString();
  writeState(directory, state);

  const board = inspectProjectBoard(directory);
  const ralph = board.cards.find((card) => card.id === 'verify').agents.find((agent) => agent.id === 'ralph');
  assert.equal(ralph.started_at_ms, now - 5000);
  assert.ok(Math.abs(board.timing.verify_ms - (Date.now() - (now - 30000))) < 1000);
});

test('a spec dispute invalidates the old build and keeps one loop through rebuild and review', (t) => {
  const { directory, state, now } = createProject(t, {
    phase: 'PLAN',
    nextAction: 'Revise the disputed spec.',
  });
  writeAt(directory, 'review.md', '## Verdict: SPEC_DISPUTE\n', now - 20000);
  writeAt(directory, 'spec.md', `${spec}\nRevised scope.\n`, now - 10000);
  state.updated_at = new Date(now - 19000).toISOString();
  writeState(directory, state);

  const replanning = inspectProjectBoard(directory);
  assert.equal(replanning.cards.find((card) => card.id === 'build').state, 'queued');
  assert.equal(replanning.cards.find((card) => card.id === 'build').agents[0].state, 'queued');
  assert.equal(replanning.timing.non_linear.total_loops, 1);
  assert.equal(replanning.timing.non_linear.loopbacks.length, 1);

  state.phase = 'BUILD';
  state.next_action = 'Rebuild against the revised spec.';
  state.updated_at = new Date(now - 9000).toISOString();
  writeState(directory, state);
  const rebuilding = inspectProjectBoard(directory);
  assert.equal(rebuilding.cards.find((card) => card.id === 'build').state, 'active');
  assert.equal(rebuilding.timing.non_linear.total_loops, 1);

  writeAt(directory, 'build.md', `${build}\nRebuilt.\n`, now - 5000);
  state.phase = 'REVIEW';
  state.next_action = 'Dispatch Cobalt, Sentinel, and Ralph in the verification wave.';
  state.updated_at = new Date(now - 4000).toISOString();
  writeState(directory, state);
  const reviewing = inspectProjectBoard(directory);
  assert.equal(reviewing.cards.find((card) => card.id === 'build').state, 'done');
  assert.equal(reviewing.cards.find((card) => card.id === 'verify').agents[0].state, 'active');
  assert.equal(reviewing.timing.non_linear.total_loops, 1);
  assert.equal(reviewing.timing.non_linear.loopbacks[0].reason, 'SPEC_DISPUTE');

  writeAt(directory, 'review.md', '## Verdict: REQUEST_CHANGES\n', now - 3000);
  state.phase = 'BUILD';
  state.next_action = 'Fix the new review findings.';
  state.updated_at = new Date(now - 2000).toISOString();
  writeState(directory, state);
  const nextRework = inspectProjectBoard(directory);
  assert.equal(nextRework.timing.non_linear.total_loops, 2);
  assert.equal(nextRework.timing.non_linear.cycles.build, 3);
  assert.equal(nextRework.timing.non_linear.loopbacks[1].reason, 'REQUEST_CHANGES');
});

test('an inferred loop remains in history after review resumes, including legacy telemetry', (t) => {
  const { directory, state, now } = createProject(t, { phase: 'BUILD', nextAction: 'Fix review findings.' });
  const rework = inspectProjectBoard(directory);
  assert.equal(rework.timing.non_linear.total_loops, 1);
  assert.equal(rework.timing.non_linear.loopbacks.length, 1);

  const telemetryPath = path.join(directory, 'telemetry.json');
  const telemetry = JSON.parse(fs.readFileSync(telemetryPath, 'utf8'));
  telemetry.loopbacks = [];
  fs.writeFileSync(telemetryPath, JSON.stringify(telemetry));
  state.phase = 'REVIEW';
  state.updated_at = new Date(now).toISOString();
  writeState(directory, state);

  const reviewing = inspectProjectBoard(directory);
  assert.equal(reviewing.timing.non_linear.total_loops, 1);
  assert.equal(reviewing.timing.non_linear.loopbacks.length, 1);
  assert.equal(reviewing.timing.non_linear.cycles.build, 2);
});

test('inspection probes each artifact once and reads regular-file content once', (t) => {
  const { directory, state, now } = createProject(t, { phase: 'BUILD' });
  writeAt(directory, 'gate-plan.json', '', now - 35000);
  fs.rmSync(path.join(directory, 'review.md'));
  fs.mkdirSync(path.join(directory, 'review.md'));
  fs.utimesSync(path.join(directory, 'review.md'), (now - 20000) / 1000, (now - 20000) / 1000);
  state.artifacts.sentinel_review = './review.md';
  writeState(directory, state);

  const stat = t.mock.method(fs, 'statSync');
  const exists = t.mock.method(fs, 'existsSync');
  const read = t.mock.method(fs, 'readFileSync');
  const board = inspectProjectBoard(directory, { persistTelemetry: false });
  const filenames = ['CONTEXT.md', 'brief.md', 'spec.md', 'gate-plan.json', 'build.md',
    'gate-build.json', 'review.md', 'tests.md'];
  const contentFiles = ['spec.md', 'gate-plan.json', 'build.md', 'gate-build.json'];
  for (const name of filenames) {
    const file = path.join(directory, name);
    const calls = (spy) => spy.mock.calls.filter(({ arguments: [target] }) => target === file).length;
    assert.equal(calls(stat), 1, name);
    assert.equal(calls(exists), 0, name);
    assert.equal(calls(read), Number(contentFiles.includes(name)), name);
  }
  assert.equal(board.session_log.find(({ actor }) => actor === 'validate-review').time, new Date(now - 20000).toISOString().slice(11, 19));
  assert.equal(board.timing.non_linear.total_loops, 1);
  assert.equal(board.timing.non_linear.loopbacks[0].from, 'REVIEW');
  assert.equal(board.counts.built_files, 1);
});

test('invalid telemetry is reported instead of silently discarded', async (t) => {
  const { directory } = createProject(t);
  fs.writeFileSync(path.join(directory, 'telemetry.json'), '{invalid');
  assert.throws(() => inspectProjectBoard(directory), /telemetry/i);
  const { server, url } = await serveBoard({ projectDirectory: directory, port: 0 });
  try {
    const response = await fetch(`${url}/api/board`);
    assert.equal(response.status, 500);
    assert.match((await response.json()).error, /telemetry/i);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('board server leaves externally seeded telemetry untouched and still broadcasts project changes', async (t) => {
  const { directory, state, now } = createProject(t);
  inspectProjectBoard(directory);
  const telemetryPath = path.join(directory, 'telemetry.json');
  const initialMtime = fs.statSync(telemetryPath).mtimeMs;
  const initialTelemetry = fs.readFileSync(telemetryPath);
  const { server, url } = await serveBoard({ projectDirectory: directory, port: 0 });
  let reader;
  try {
    const response = await fetch(`${url}/api/board`);
    assert.equal(response.status, 200);
    await response.json();
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(fs.statSync(telemetryPath).mtimeMs, initialMtime);

    const events = await fetch(`${url}/api/events`);
    reader = events.body.getReader();
    state.phase = 'BUILD';
    state.next_action = 'Fix the review findings.';
    state.updated_at = new Date(now).toISOString();
    writeState(directory, state);

    const refreshed = await boardEvents(reader)((board) => board.state.phase === 'BUILD');
    assert.equal(refreshed.state.next_action, 'Fix the review findings.');
    assert.equal(fs.statSync(telemetryPath).mtimeMs, initialMtime);
    assert.deepEqual(fs.readFileSync(telemetryPath), initialTelemetry);
  } finally {
    if (reader) await reader.cancel();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('D2 normal HTML and JSON reads never create telemetry; offline sync still writes', async (t) => {
  const { directory } = createProject(t);
  const files = fs.readdirSync(directory);
  const { server, url } = await serveBoard({ projectDirectory: directory, port: 0 });
  try {
    assert.match(await (await fetch(url)).text(), /Workflow Monitor/);
    assert.equal((await (await fetch(`${url}/api/board`)).json()).state.phase, 'REVIEW');
    assert.deepEqual(fs.readdirSync(directory), files);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  const sync = syncProjectDashboard(directory, { force: true, spawnWatcher: false });
  assert.match(fs.readFileSync(sync.dashboard_path, 'utf8'), /Workflow Monitor/);
  assert.match(fs.readFileSync(sync.state_js_path, 'utf8'), /__10X_BOARD_UPDATE/);
  assert.ok(fs.existsSync(path.join(directory, 'telemetry.json')));
});

test('precomputed board sync writes the same files without inspecting project state again', (t) => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  const { directory, state } = createProject(t, { now });
  t.mock.method(Date, 'now', () => now);
  const options = { force: true, spawnWatcher: false };
  for (const complete of [false, true]) {
    if (complete) {
      writeState(directory, { ...state, phase: 'DELIVER', status: 'complete', next_action: null });
    }
    const board = inspectProjectBoard(directory);
    const fresh = syncProjectDashboard(directory, options);
    const html = fs.readFileSync(fresh.dashboard_path);
    const payload = fs.readFileSync(fresh.state_js_path);
    const read = t.mock.method(fs, 'readFileSync');
    assert.deepEqual(syncProjectDashboard(directory, { ...options, board }), fresh);
    assert.ok(!read.mock.calls.some(({ arguments: [filename] }) => filename === path.join(directory, 'project.json')));
    read.mock.restore();
    assert.deepEqual(fs.readFileSync(fresh.dashboard_path), html);
    assert.deepEqual(fs.readFileSync(fresh.state_js_path), payload);
    assert.equal(fs.existsSync(path.join(directory, '.board-watcher.pid')), false);
  }
});

test('board routing shows exact profiles for all eight harness IDs and separates the parent advisory', (t) => {
  const { directory, workspace, state } = createProject(t, { canonical: true });
  const files = routingFiles(workspace);
  const keys = ['antigravity-cli', 'antigravity-desktop', 'claude-cli', 'claude-desktop',
    'codex-app', 'codex-cli', 'copilot-cli', 'copilot-vscode'];
  const configured = Object.fromEntries(keys.map((harness) => [harness, routingProfile(harness)]));
  configured['copilot-cli'].dispatch_settings = Object.fromEntries(PERSONA_KEYS.map((persona) =>
    [persona, tierRow({ reasoning_effort: persona === 'linus' ? 'high' : 'low', context_tier: 'long_context' })]));
  configured['copilot-cli'].advisory = {
    vivaldi: tierRow({ model: 'recommended-parent', reasoning_effort: 'xhigh' }),
  };
  writeRouting(files.workspace, configured);
  writeRouting(files.global, { 'copilot-cli': routingProfile('shadowed-global') });
  for (const harness of keys) {
    const options = { ...files.options, harness, format: 'json' };
    const { profiles } = JSON.parse(renderBoard(directory, options));
    assert.equal(profiles.routing.scope, 'workspace');
    assert.equal(profiles.routing.source, 'explicit');
    for (const persona of PERSONA_KEYS) {
      assert.equal(profiles[persona].model, `${harness}-${persona}-${state.tier}`);
      const copilot = harness === 'copilot-cli';
      assert.equal(profiles[persona].reasoning_effort, copilot ? (persona === 'linus' ? 'high' : 'low') : 'auto');
      assert.equal(profiles[persona].context_tier, copilot ? 'long_context' : 'auto');
    }
    assert.equal(profiles.vivaldi.advisory, harness === 'copilot-cli');
  }
  for (const format of ['ascii', 'ansi', 'markdown', 'html']) {
    const output = renderBoard(directory, { ...files.options, harness: 'copilot-cli', format });
    assert.match(output, /workspace configuration · explicit selection/);
    assert.match(output, /copilot-cli-linus-standard(?:_|&#95;)clear/);
    assert.match(output, /recommended-parent/);
    assert.match(output, /long_context/);
    if (format !== 'html') assert.match(output, /parent advisory \(not the active model\)/);
  }
  const client = dashboardClient(renderBoard(directory, { ...files.options, harness: 'copilot-cli', format: 'html' }));
  assert.equal(client.element('routing-linus-settings').textContent, 'Reasoning: high\nContext: long_context');
  assert.equal(client.element('viv-model').textContent, 'recommended-parent');
  assert.match(client.element('routing-advisory').textContent, /not the active model.*recommended-parent/);
  assert.equal(fs.existsSync(path.join(directory, '.board-routing.json')), false);
});

test('sole inference deduplicates scopes; competing IDs and unlocated workspaces require an explicit choice', (t) => {
  const { directory, workspace } = createProject(t, { canonical: true });
  const customProject = createProject(t).directory;
  const files = routingFiles(workspace);
  writeRouting(files.workspace, { 'codex-cli': { assignments: tierRow('workspace-model') } }, 1);
  writeRouting(files.global, { 'codex-cli': { assignments: tierRow('global-model') } }, 1);
  const read = (project, options) => JSON.parse(renderBoard(project, { ...files.options, ...options, format: 'json' })).profiles;
  assert.equal(read(directory).routing.source, 'sole');
  assert.equal(read(directory).ralph.model, 'workspace-model');
  assert.equal(read(customProject).routing_error.code, 'WORKSPACE_ROOT_REQUIRED');
  assert.equal(read(customProject, { workspaceRoot: workspace }).ralph.model, 'workspace-model');
  writeRouting(files.global, {
    'codex-cli': { assignments: tierRow('global-model') },
    'codex-app': { assignments: tierRow('workspace-model') },
  }, 1);
  const profiles = read(directory);
  assert.equal(profiles.routing_error.code, 'HARNESS_REQUIRED');
  assert.deepEqual(profiles.routing.candidates, ['codex-app', 'codex-cli']);
  assert.equal(profiles.linus.model, 'unresolved');
  assert.equal(read(directory, { harness: 'codex-app' }).routing.scope, 'global');
  assert.equal(read(directory, { harness: 'copilot-cli' }).routing_error.code, 'MODEL_ROUTING_PROFILE_MISSING');
  assert.equal(read(directory, { harness: '__proto__' }).routing_error.code, 'INVALID_HARNESS');
  assert.equal(read(directory, { workspaceRoot: path.join(workspace, 'absent') }).routing_error.code, 'INVALID_WORKSPACE_ROOT');
  assert.equal(fs.existsSync(path.join(directory, '.board-routing.json')), false);
});

test('canonical saved selections follow a copied workspace while legacy and custom roots remain readable', (t) => {
  const { directory, workspace } = createProject(t, { canonical: true });
  const copy = createProject(t, { canonical: true });
  const custom = createProject(t);
  const files = routingFiles(workspace);
  const options = { ...files.options, force: true, spawnWatcher: false };
  const read = (project) => JSON.parse(renderBoard(project, { ...files.options, format: 'json' })).profiles;
  const selection = (project) => path.join(project, '.board-routing.json');
  const harness = 'codex-cli';
  writeRouting(files.workspace, { [harness]: routingProfile('original') });
  writeRouting(routingFiles(copy.workspace).workspace, { [harness]: routingProfile('copy') });
  syncProjectDashboard(directory, { ...options, workspaceRoot: workspace });
  assert.equal(fs.existsSync(selection(directory)), false);
  syncProjectDashboard(directory, { ...options, workspaceRoot: workspace, harness });
  assert.deepEqual(JSON.parse(fs.readFileSync(selection(directory))), { version: 1, harness });
  fs.copyFileSync(selection(directory), selection(copy.directory));
  assert.match(read(copy.directory).linus.model, /^copy-/);

  const absolute = { version: 1, workspaceRoot: workspace, harness };
  fs.writeFileSync(selection(directory), JSON.stringify(absolute));
  assert.match(read(directory).linus.model, /^original-/);
  syncProjectDashboard(directory, { ...options, harness });
  assert.deepEqual(JSON.parse(fs.readFileSync(selection(directory))), { version: 1, harness });
  for (const project of [custom.directory, copy.directory]) {
    syncProjectDashboard(project, { ...options, workspaceRoot: workspace, harness });
    assert.deepEqual(JSON.parse(fs.readFileSync(selection(project))), absolute);
    assert.match(read(project).linus.model, /^original-/);
  }

  const destination = path.join(copy.workspace, '10x-squad-artifacts', 'projects', 'moved');
  fs.renameSync(directory, destination);
  assert.match(read(destination).linus.model, /^copy-/);
  const override = JSON.parse(renderBoard(destination, {
    ...files.options, workspaceRoot: workspace, harness, format: 'json',
  })).profiles;
  assert.equal(override.routing.source, 'explicit');
  assert.match(override.linus.model, /^original-/);
  assert.match(read(destination).linus.model, /^copy-/);
});

test('phase refresh seeds only an explicit dispatch harness and respects a saved dashboard choice', (t) => {
  const { directory, workspace, state } = createProject(t, { canonical: true, phase: 'INTAKE' });
  const files = routingFiles(workspace);
  const copilot = { 'copilot-cli': routingProfile('copilot') };
  const codex = { 'codex-cli': routingProfile('codex') };
  const initial = path.join(directory, '.board-routing.initial.json');
  const selection = path.join(directory, '.board-routing.json');
  const env = { ...process.env, ...files.options.env, SQUAD_DISABLE_WATCHER: '1' };
  const cli = (command, args, status = 0) => {
    const result = spawnSync(process.execPath, [cliPath, command, '--project', directory, ...args],
      { encoding: 'utf8', env, cwd: os.tmpdir() });
    assert.equal(result.status, status, result.stderr || result.stdout);
    return JSON.parse(result.stdout);
  };
  const advance = (to, ...args) => cli('advance-phase', ['--to', to, '--workspace-root', workspace, ...args]);
  const published = () => boardStateScript(path.join(directory, 'board-state.js')).profiles;
  writeRouting(files.workspace, copilot);
  advance('PLAN');
  assert.equal(published().routing.source, 'sole');
  assert.equal(fs.existsSync(initial), false);
  assert.equal(fs.existsSync(selection), false);

  writeState(directory, state);
  writeRouting(files.workspace, { ...copilot, ...codex });
  const failure = cli('advance-phase', ['--to', 'PLAN', '--workspace-root', workspace, '--harness', 'codex-app'], 1);
  assert.equal(failure.errors[0].code, 'NEXT_DISPATCH_RESOLUTION_FAILED');
  assert.equal(fs.existsSync(initial), false);
  const before = cli('render-board', ['--format', 'json']);
  assert.equal(before.state.phase, 'INTAKE');
  assert.equal(before.profiles.routing_error.code, 'HARNESS_REQUIRED');

  const legacyRoot = { version: 1, workspaceRoot: workspace };
  fs.writeFileSync(selection, JSON.stringify(legacyRoot));
  const seeded = advance('PLAN', '--harness', 'codex-cli');
  assert.match(seeded.next_dispatches.profiles[0].model, /^codex-/);
  assert.deepEqual(JSON.parse(fs.readFileSync(initial)), { version: 1, harness: 'codex-cli' });
  assert.deepEqual(JSON.parse(fs.readFileSync(selection)), legacyRoot);
  assert.equal(published().routing.harness, 'codex-cli');
  assert.equal(published().routing.source, 'saved');

  const kept = advance('BUILD', '--harness', 'copilot-cli');
  assert.match(kept.next_dispatches.profiles[0].model, /^copilot-/);
  assert.equal(published().routing.harness, 'codex-cli');
  cli('open-dashboard', ['--harness', 'copilot-cli', '--dry-run', 'true']);
  assert.equal(published().routing.harness, 'copilot-cli');
  assert.equal(JSON.parse(fs.readFileSync(initial)).harness, 'codex-cli');
});

test('file writers share persisted selection without publishing a transient CLI or HTTP override', async (t) => {
  const { directory, workspace, state } = createProject(t, { canonical: true, phase: 'INTAKE' });
  const files = routingFiles(workspace);
  writeRouting(files.workspace, { 'copilot-cli': routingProfile('copilot'), 'codex-cli': routingProfile('codex') });
  const env = { ...process.env, ...files.options.env, SQUAD_DISABLE_WATCHER: '1' };
  const cli = (...args) => {
    const result = spawnSync(process.execPath, [cliPath, ...args], { encoding: 'utf8', env, cwd: os.tmpdir() });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return JSON.parse(result.stdout);
  };
  const args = ['--project', directory];
  const opened = cli('open-dashboard', ...args, '--workspace-root', workspace, '--harness', 'codex-cli', '--dry-run', 'true');
  const selectionFile = path.join(directory, '.board-routing.json');
  const selected = fs.readFileSync(selectionFile, 'utf8');
  for (const command of [
    ['validate-project', ...args],
    ['generate-registry', '--projects-root', path.dirname(directory), '--output', path.join(workspace, 'registry.md')],
    ['validate-handoff', '--spec', path.join(directory, 'spec.md'), '--build', path.join(directory, 'build.md')],
    ['toggle-ui', '--status', ...args],
    ['open-dashboard', ...args, '--dry-run', 'true'],
  ]) {
    cli(...command);
    const board = boardStateScript(path.join(directory, 'board-state.js'));
    assert.equal(board.profiles.routing.source, 'saved');
    assert.match(board.profiles.peter.model, /^codex-/);
    const client = dashboardClient(fs.readFileSync(opened.dashboard_path, 'utf8'));
    assert.equal(client.element('routing-peter-model').textContent, board.profiles.peter.model);
  }
  const advanced = cli('advance-phase', ...args, '--workspace-root', workspace, '--harness', 'copilot-cli', '--to', 'PLAN');
  assert.match(advanced.next_dispatches.profiles[0].model, /^copilot-/);
  assert.equal(boardStateScript(path.join(directory, 'board-state.js')).profiles.routing.harness, 'codex-cli');
  const nextPath = path.join(directory, 'next.json');
  const gate = cli('validate-handoff', '--spec', path.join(directory, 'spec.md'));
  fs.writeFileSync(path.join(directory, 'gate-plan.json'), JSON.stringify(gate));
  fs.writeFileSync(nextPath, JSON.stringify({
    ...state, phase: 'BUILD', updated_at: new Date(Date.now() + 1000).toISOString(),
    artifacts: { ...state.artifacts, gate_plan: 'gate-plan.json' },
  }));
  cli('transition-project', ...args, '--state', nextPath, '--expected-updated-at', advanced.updated_at);
  assert.equal(boardStateScript(path.join(directory, 'board-state.js')).profiles.routing.harness, 'codex-cli');
  const preview = cli('render-board', ...args, '--format', 'json', '--harness', 'copilot-cli');
  assert.equal(preview.profiles.routing.harness, 'copilot-cli');
  const { server, url } = await serveBoard({
    projectDirectory: directory, ...files.options, harness: 'copilot-cli', port: 0,
  });
  try {
    assert.equal((await (await fetch(`${url}/api/board`)).json()).profiles.routing.harness, 'copilot-cli');
    assert.equal(fs.readFileSync(selectionFile, 'utf8'), selected);
    assert.equal(boardStateScript(path.join(directory, 'board-state.js')).profiles.routing.harness, 'codex-cli');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  fs.writeFileSync(selectionFile, '{"version":1,"workspaceRoot":"relative","harness":"__proto__"}');
  assert.equal(cli('render-board', ...args, '--format', 'json').profiles.routing_error.code, 'INVALID_BOARD_CONTEXT');
  cli('open-dashboard', ...args, '--workspace-root', workspace, '--harness', 'copilot-cli', '--dry-run', 'true');
  assert.equal(boardStateScript(path.join(directory, 'board-state.js')).profiles.routing.harness, 'copilot-cli');
});

test('model config diagnostics are scoped, actionable, and never leak file contents or errors', (t) => {
  const { directory, workspace } = createProject(t, { canonical: true });
  const files = routingFiles(workspace);
  const read = (options = {}) => JSON.parse(renderBoard(directory, {
    ...files.options, harness: 'copilot-cli', format: 'json', ...options,
  })).profiles;
  assert.equal(read().routing_error.code, 'MODEL_ROUTING_CONFIG_MISSING');
  const homeFile = engine.configPaths({ env: {}, homedir: files.options.homedir }).global;
  writeRouting(homeFile, { 'copilot-cli': { assignments: tierRow('home-model'),
    dispatch_settings: tierRow({ reasoning_effort: 'high', context_tier: 'default' }) } }, 2);
  assert.equal(read({ env: {} }).linus.model, 'home-model');
  assert.equal(read({ env: {} }).cobalt.context_tier, 'default');
  writeRouting(files.global, { 'copilot-cli': routingProfile('fallback') });
  fs.mkdirSync(path.dirname(files.workspace), { recursive: true });
  fs.writeFileSync(files.workspace, '{"private-value": "<secret>"');
  const invalid = read();
  assert.equal(invalid.routing_error.code, 'INVALID_MODEL_ROUTING_CONFIG');
  assert.match(invalid.routing_error.message, /workspace model-routing.json.*Repair/);
  assert.equal(invalid.peter.model, 'unresolved');
  assert.doesNotMatch(JSON.stringify(invalid), /secret|private-value|fallback|10x board regression/);
  fs.rmSync(files.workspace);
  fs.mkdirSync(files.workspace);
  assert.equal(read().routing_error.code, 'UNREADABLE_MODEL_ROUTING_CONFIG');
  fs.rmdirSync(files.workspace);
  t.mock.method(engine, 'resolve', () => { throw new Error('confidential resolver path'); });
  const failure = read();
  assert.equal(failure.routing_error.code, 'MODEL_ROUTING_RESOLUTION_FAILED');
  assert.doesNotMatch(JSON.stringify(failure), /confidential/);
});

test('model IDs stay inert in the browser profile list and Markdown', (t) => {
  const { directory, workspace } = createProject(t, { canonical: true });
  const files = routingFiles(workspace);
  const model = 'vendor</script><img src=x onerror=alert(1)>`&|';
  writeRouting(files.workspace, { 'copilot-vscode': { assignments: tierRow(model) } }, 1);
  const html = renderBoard(directory, { ...files.options, format: 'html' });
  assert.doesNotMatch(html, /<img src=x/);
  const client = dashboardClient(html);
  assert.equal(client.element('routing-peter-model').textContent, model);
  assert.equal(client.element('viv-model').textContent, 'Not configured');
  const markdown = renderBoard(directory, { ...files.options, format: 'markdown' });
  assert.doesNotMatch(markdown, /<img src=x/);
  assert.match(markdown, /vendor&#60;\/script&#62;/);
});

test('streamed boards refresh on tier changes, config replacement, removal, and repair', async (t) => {
  const { directory, workspace, state } = createProject(t, { canonical: true });
  const files = routingFiles(workspace);
  writeRouting(files.global, { 'codex-app': routingProfile('global') });
  writeRouting(files.workspace, { 'codex-app': routingProfile('before') });
  const { server, url } = await serveBoard({ projectDirectory: directory, ...files.options, port: 0 });
  const checkParity = async (event) => {
    const api = await fetch(`${url}/api/board`);
    const page = await fetch(url);
    assert.equal(api.status, 200);
    assert.equal(page.status, 200);
    const expected = JSON.parse(renderBoard(directory, { ...files.options, format: 'json' })).profiles;
    assert.deepEqual(event.profiles, expected);
    assert.deepEqual((await api.json()).profiles, expected);
    const client = dashboardClient(await page.text());
    assert.equal(client.element('routing-peter-model').textContent, expected.peter.model);
  };
  let reader;
  try {
    reader = (await fetch(`${url}/api/events`)).body.getReader();
    const read = boardEvents(reader);
    await checkParity(await read((board) => board.profiles.peter.model === 'before-peter-standard_clear'));
    writeState(directory, { ...state, tier: 'complex' });
    await read((board) => board.profiles.peter.model === 'before-peter-complex');
    writeRouting(files.workspace, { 'codex-app': routingProfile('after') });
    await read((board) => board.profiles.peter.model === 'after-peter-complex');
    fs.rmSync(files.workspace);
    await read((board) => board.profiles.peter.model === 'global-peter-complex');
    fs.writeFileSync(files.workspace, 'broken');
    const broken = await read((board) => board.profiles.routing_error?.code === 'INVALID_MODEL_ROUTING_CONFIG');
    assert.equal(broken.profiles.peter.model, 'unresolved');
    await checkParity(broken);
    writeRouting(files.workspace, { 'codex-app': routingProfile('repaired') });
    await checkParity(await read((board) => board.profiles.peter.model === 'repaired-peter-complex'));
  } finally {
    if (reader) await reader.cancel();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('a running file watcher adopts a new selection and refreshes both generated files', async (t) => {
  const { directory, workspace, state } = createProject(t, { canonical: true });
  const files = routingFiles(workspace);
  writeRouting(files.workspace, { 'copilot-cli': routingProfile('first'), 'codex-cli': routingProfile('second') });
  const options = { ...files.options, spawnWatcher: false };
  const { dashboard_path, state_js_path } = syncProjectDashboard(directory, { ...options, harness: 'copilot-cli' });
  const child = spawn(process.execPath, ['-e',
    'require(process.argv[1]).watchProjectDashboard(process.argv[2])',
    require.resolve('../assets/runtime/workflow-board'), directory],
  { env: { ...process.env, ...files.options.env }, stdio: 'ignore', windowsHide: true });
  const exit = once(child, 'exit');
  async function waitFor(model) {
    const until = Date.now() + 4000;
    while (Date.now() < until) {
      if (boardStateScript(state_js_path).profiles.peter?.model === model) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.fail(`Watcher did not write ${model}`);
  }
  try {
    await waitFor('first-peter-standard_clear');
    syncProjectDashboard(directory, { ...options, harness: 'codex-cli' });
    writeState(directory, { ...state, tier: 'complex' });
    writeRouting(files.workspace, { 'codex-cli': routingProfile('updated') });
    await waitFor('updated-peter-complex');
    assert.equal(dashboardClient(fs.readFileSync(dashboard_path, 'utf8')).element('routing-peter-model').textContent,
      'updated-peter-complex');
    fs.rmSync(files.workspace);
    await waitFor('unresolved');
    writeRouting(files.workspace, { 'codex-cli': routingProfile('repaired') });
    await waitFor('repaired-peter-complex');
    fs.writeFileSync(dashboard_path, 'Legacy writer');
    fs.writeFileSync(state_js_path, 'window.__10X_BOARD_UPDATE({ profiles: {} });');
    await waitFor('repaired-peter-complex');
    assert.match(fs.readFileSync(dashboard_path, 'utf8'), /repaired-peter-complex/);
  } finally {
    child.kill();
    await exit;
  }
});

test('D2 fixed HTTP surface rejects missing state and unlisted routes or Hosts', async (t) => {
  assert.equal(Object.hasOwn(workflowBoard, 'runLiveSimulationOnDisk'), false);
  const { directory } = createProject(t);
  const statePath = path.join(directory, 'project.json');
  const state = fs.readFileSync(statePath);
  fs.unlinkSync(statePath);
  const files = fs.readdirSync(directory);
  await assert.rejects(serveBoard({ projectDirectory: directory, port: 0 }), /Missing project\.json/);
  assert.deepEqual(fs.readdirSync(directory), files);
  fs.writeFileSync(statePath, state);

  const { server, port } = await serveBoard({ projectDirectory: directory, port: 0 });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const request = (url, host, method = 'GET') => new Promise((resolve, reject) => {
    const headers = host === undefined ? {} : { Host: host };
    const req = http.request({ host: '127.0.0.1', port, path: url, method, headers, setHost: false }, (res) => {
      resolve(res.statusCode);
      res.destroy();
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(server.address().address, '127.0.0.1');
  assert.ok(port > 0);
  assert.equal(await request('/', `127.0.0.1:${port}`), 200);
  assert.equal(await request('/?view=live', `127.0.0.1:${port}`), 200);
  assert.equal(await request('/api/board', `localhost:${port}`), 200);
  assert.equal(await request('/api/events', `localhost:${port}`), 200);
  for (const host of [undefined, `other.invalid:${port}`, 'localhost:0', '127.0.0.1']) {
    assert.equal(await request('/api/board', host), 403);
  }
  assert.equal(await request('/api/simulate', `localhost:${port}`, 'POST'), 404);
  assert.equal(await request('/unlisted', `localhost:${port}`), 404);
  assert.equal(fs.existsSync(path.join(directory, 'telemetry.json')), false);
});

function dashboardClient(html) {
  const elements = new Map();
  const element = (id) => {
    if (!elements.has(id)) {
      elements.set(id, {
        style: {},
        setAttribute() {},
        removeAttribute() {},
        querySelector: () => element(`${id}-head`),
        addEventListener(type, handler) { this[type] = handler; },
      });
    }
    return elements.get(id);
  };
  const initialData = /<script id="initial-board" type="application\/json">([^]*?)<\/script>/.exec(html);
  if (initialData) element('initial-board').textContent = initialData[1];
  let frame;
  let nextId = 0;
  const requests = [];
  const context = {
    document: {
      getElementById: (id) => id.startsWith('comet-') ? null : element(id),
      querySelector: () => null,
    },
    window: { location: { protocol: 'http:' }, addEventListener() {} },
    performance: { now: () => 0 },
    requestAnimationFrame: (callback) => { frame = callback; return ++nextId; },
    cancelAnimationFrame() {},
    setInterval() {},
    fetch(url) { requests.push(url); return Promise.resolve(); },
  };
  vm.runInNewContext(/<script>([\s\S]+)<\/script>/.exec(html)[1], context);
  return { context, element, requests, animate: (ms) => frame(ms) };
}

test('D3 dashboard escapes inert punctuation once on initial render and update', (t) => {
  const { directory } = createProject(t);
  const board = inspectProjectBoard(directory);
  let client;
  for (const label of ['Initial', 'Refreshed']) {
    const text = `${label} < 3 > &copy; "team" 'notes'`;
    const encoded = `${label} &lt; 3 &gt; &amp;copy; &quot;team&quot; &#39;notes&#39;`;
    board.state.title = text;
    board.state.next_action = text;
    board.cards[0].model = text;
    board.cards[0].agents[0].model = text;
    board.session_log[0].text = text;
    if (!client) client = dashboardClient(renderHtmlDashboard(board));
    else client.context.window.__10X_BOARD_UPDATE(board);
    const { element } = client;

    assert.equal(element('bottom-summary').innerHTML, encoded);
    assert.equal(element('win-title').textContent, text);
    assert.ok(element('pcard-prof-plan').innerHTML.startsWith(`<span class="c-blue">${encoded}</span>`));
    assert.ok(element('ag-meta-plan-0').innerHTML.includes(`<span class="meta-chip model mono">${encoded}</span>`));
    assert.ok(element('session-log').innerHTML.includes(`<span title="${encoded}">${encoded}</span>`));
    assert.match(element('lbl-spec').innerHTML, /<span class="c-muted">/);
    assert.doesNotMatch(element('cards-row').innerHTML, /onclick=/);
  }
  client.element('pcard-plan-head').click();
  assert.match(client.element('pcard-drawer-plan').className, /collapsed/);
});

test('D2 simulation animates client-side without making a request', (t) => {
  const { directory } = createProject(t);
  const { context, element, requests, animate } = dashboardClient(renderHtmlDashboard(inspectProjectBoard(directory)));
  context.triggerSimulation();
  animate(300);
  assert.equal(element('sim-btn').textContent, 'Running...');
  assert.match(element('session-log').innerHTML, /Routing task to Plan group/);
  assert.deepEqual(requests, []);
});

test('both renderer exports share rework wiring and SVG geometry', (t) => {
  const { directory } = createProject(t, { phase: 'BUILD' });
  assert.equal(renderHtmlDashboard, require('../assets/runtime/dashboard-html').renderHtmlDashboard);
  const { context, element } = dashboardClient(renderHtmlDashboard(inspectProjectBoard(directory)));
  const attributes = new Map();
  const tracked = ['path-fanout-2', 'track-fanout-2', 'path-fanin-0', 'arr-fanout-2'];
  for (const id of tracked) {
    element(id).setAttribute = (key, value) => attributes.set(`${id}.${key}`, value);
  }
  context.applyStageVisuals('rework-to-build');
  assert.equal(element('gate-node').className, 'gate-node gate-active');
  assert.equal(element('cl-verify-2').className, 'code-line hl');
  assert.equal(attributes.get('path-fanout-2.class'), 'wire-base wire-active-amber wire-dashed');
  assert.equal(attributes.get('path-fanin-0.class'), 'wire-base wire-done');
  context.applyStageVisuals('signoff');
  assert.equal(element('gate-node').className, 'gate-node');
  assert.equal(element('left-rail').className, 'left-rail receiving');
  assert.equal(attributes.get('path-fanout-2.class'), 'wire-base wire-done');

  Object.assign(element('cards-row'), { clientWidth: 300, offsetHeight: 200 });
  ['plan', 'build', 'verify'].forEach((id, index) => {
    Object.assign(element(`pcard-${id}`), { offsetLeft: 100 * index, offsetWidth: 100, offsetTop: 0, offsetHeight: 180 });
  });
  context.syncSvgGeometry();
  assert.equal(attributes.get('path-fanout-2.d'), 'M 150 0 L 150 13 L 250 13 L 250 22');
  assert.equal(attributes.get('track-fanout-2.d'), attributes.get('path-fanout-2.d'));
  assert.equal(attributes.get('path-fanin-0.d'), 'M 50 -20 L 50 14 L 150 14 L 150 24');
  assert.equal(attributes.get('arr-fanout-2.points'), '246.5,20 250.0,26 253.5,20');
});

function serveCli(project, ...port) {
  return spawnSync(process.execPath, [cliPath, 'serve-board', '--project', project, '--port', ...port], {
    encoding: 'utf8', timeout: 2500,
  });
}

function assertStartupError(result, reason) {
  assert.ifError(result.error);
  assert.equal(result.status, 2, result.stderr || result.stdout);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout.trim().split('\n').length, 1);
  const body = JSON.parse(result.stdout);
  assert.equal(body.ok, false);
  assert.match(body.error, reason);
}

test('D9 invalid board ports exit 2 with one JSON diagnostic', async (t) => {
  const { directory } = createProject(t);
  for (const token of [undefined, '', ' ', '-1', '1.5', 'non-numeric', '65536', '--help']) {
    await t.test(`port ${JSON.stringify(token)}`, () => {
      assertStartupError(serveCli(directory, ...(token === undefined ? [] : [token])), /--port.*integer.*0.*65535/);
    });
  }
  assert.equal(fs.existsSync(path.join(directory, 'telemetry.json')), false);
});

test('D9 occupied loopback port exits 2 promptly and with no watcher leak', async (t) => {
  const { directory } = createProject(t);
  const blocker = http.createServer().listen(0, '127.0.0.1');
  await once(blocker, 'listening');
  t.after(() => new Promise((resolve) => blocker.close(resolve)));
  assertStartupError(serveCli(directory, String(blocker.address().port)), /EADDRINUSE/);
});

test('serve-board still attempts port 4100 when the port is omitted', async (t) => {
  const { directory } = createProject(t);
  let started;
  try {
    started = await serveBoard({ projectDirectory: directory });
  } catch (error) {
    assert.equal(error.code, 'EADDRINUSE');
    assert.equal(error.port, 4100);
    return;
  }
  t.after(() => new Promise((resolve) => started.server.close(resolve)));
  assert.equal(started.port, 4100);
});
