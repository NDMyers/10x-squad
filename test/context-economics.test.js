'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const packageRoot = path.resolve(__dirname, '..');
const controlPath = path.join(packageRoot, 'assets', 'runtime', 'control.js');
const { summarizeContext } = require('../assets/runtime/context-metrics');
const { buildResumePack, compressRange } = require('../assets/runtime/resume-pack');
const { REQUIRED_FIELDS, lintText } = require('../assets/runtime/dispatch-lint');
const { validateProject } = require('../assets/runtime/project-state');
const { validateHandoff } = require('../assets/runtime/handoff-validator');
const { composeVivaldi, harnessEntrypoints } = require('../lib/compose');

const tempDirectories = [];
function tempDir() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-econ-'));
  tempDirectories.push(directory);
  return directory;
}
test.after(() => {
  for (const directory of tempDirectories) fs.rmSync(directory, { recursive: true, force: true });
});

function writeJsonl(directory, name, events) {
  const file = path.join(directory, name);
  fs.writeFileSync(file, `${events.map((event) => JSON.stringify(event)).join('\n')}\n`);
  return file;
}

function control(...args) {
  return spawnSync(process.execPath, [controlPath, ...args], { encoding: 'utf8' });
}

test('context-metrics reads Copilot events: orchestrator vs subagent context, cache share, compactions', () => {
  const usage = (agentId, inputTokens, cacheRead) => ({
    type: 'session.usage_record',
    ...(agentId ? { agentId } : {}),
    timestamp: '2026-01-01T00:00:00.000Z',
    data: {
      usage: {
        inputTokens,
        outputTokens: 10,
        copilotUsage: { tokenDetails: [{ tokenType: 'cache_read', tokenCount: cacheRead }] },
      },
    },
  });
  const file = writeJsonl(tempDir(), 'events.jsonl', [
    usage(null, 100_000, 90_000),
    usage(null, 300_000, 270_000),
    { type: 'session.compaction_complete', timestamp: '2026-01-01T00:01:00.000Z', data: { success: true } },
    { type: 'session.compaction_complete', agentId: 'sub-1', timestamp: '2026-01-01T00:01:30.000Z', data: { success: true } },
    usage('sub-1', 50_000, 25_000),
  ]);

  const result = summarizeContext(file);
  assert.equal(result.harness, 'copilot');
  assert.equal(result.orchestrator.calls, 2);
  assert.equal(result.orchestrator.peak_context_tokens, 300_000);
  assert.equal(result.orchestrator.compactions, 1);
  assert.equal(result.orchestrator.cache_read_share, 0.9);
  assert.deepEqual(result.orchestrator.calls_over['272000'], { calls: 1, share: 0.5 });
  assert.equal(result.subagents.calls, 1);
  assert.equal(result.subagents.cache_read_share, 0.5);
  assert.equal(result.subagents.compactions, 1);
});

test('context-metrics reads Claude Code transcripts: dedupes streamed requests, counts compact boundaries', () => {
  const assistant = (requestId, usage, extra = {}) => ({
    type: 'assistant',
    requestId,
    sessionId: 's',
    timestamp: '2026-01-01T00:00:00.000Z',
    message: { id: `m-${requestId}`, usage },
    ...extra,
  });
  const file = writeJsonl(tempDir(), 'claude.jsonl', [
    assistant('r1', { input_tokens: 2, cache_read_input_tokens: 40_000, cache_creation_input_tokens: 10_000, output_tokens: 5 }),
    assistant('r1', { input_tokens: 2, cache_read_input_tokens: 40_000, cache_creation_input_tokens: 10_000, output_tokens: 9 }),
    { type: 'system', subtype: 'compact_boundary', sessionId: 's', timestamp: '2026-01-01T00:01:00.000Z' },
    assistant('r2', { input_tokens: 1, cache_read_input_tokens: 8_000, cache_creation_input_tokens: 1_000, output_tokens: 5 }),
    assistant('r3', { input_tokens: 1, cache_read_input_tokens: 5_000, cache_creation_input_tokens: 0, output_tokens: 5 }, { isSidechain: true }),
  ]);

  const result = summarizeContext(file);
  assert.equal(result.harness, 'claude');
  assert.equal(result.orchestrator.calls, 2);
  assert.equal(result.orchestrator.peak_context_tokens, 50_002);
  assert.equal(result.orchestrator.compactions, 1);
  assert.equal(result.subagents.calls, 1);
});

test('context-metrics reads Codex rollouts: last-call context, repeated token_count rows, compacted records', () => {
  const tokenCount = (total, last, cached) => ({
    type: 'event_msg',
    timestamp: '2026-01-01T00:00:00.000Z',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: { total_tokens: total },
        last_token_usage: { input_tokens: last, cached_input_tokens: cached, output_tokens: 1 },
      },
    },
  });
  const file = writeJsonl(tempDir(), 'rollout.jsonl', [
    { type: 'session_meta', payload: {} },
    tokenCount(1000, 1000, 0),
    tokenCount(1000, 1000, 0),
    tokenCount(3500, 2500, 2000),
    { type: 'compacted', payload: {} },
  ]);

  const result = summarizeContext(file);
  assert.equal(result.harness, 'codex');
  assert.equal(result.orchestrator.calls, 2);
  assert.equal(result.orchestrator.peak_context_tokens, 2500);
  assert.equal(result.orchestrator.compactions, 1);
  assert.equal(result.subagents, null);
});

test('context-metrics groups a Codex session with its sub-agent rollouts from any member file', () => {
  const home = tempDir();
  const day = (...parts) => {
    const directory = path.join(home, ...parts);
    fs.mkdirSync(directory, { recursive: true });
    return directory;
  };
  const tokenCount = (total, context) => ({
    type: 'event_msg',
    timestamp: '2026-01-01T00:00:00.000Z',
    payload: {
      type: 'token_count',
      info: {
        total_token_usage: { total_tokens: total },
        last_token_usage: { input_tokens: context, cached_input_tokens: 0, output_tokens: 1 },
      },
    },
  });
  const meta = (payload) => ({ type: 'session_meta', timestamp: '2026-01-01T00:00:00.000Z', payload });
  const parent = writeJsonl(day('sessions', '2026', '01', '01'), 'rollout-2026-01-01T00-00-00-root.jsonl', [
    meta({ id: 'root', session_id: 'root', source: 'cli' }),
    tokenCount(100_000, 100_000),
    { type: 'compacted', payload: {} },
    tokenCount(150_000, 50_000),
  ]);
  writeJsonl(day('sessions', '2026', '01', '02'), 'rollout-2026-01-02T00-00-00-child.jsonl', [
    meta({ id: 'child', session_id: 'root', parent_thread_id: 'root', source: { subagent: { thread_spawn: { parent_thread_id: 'root', depth: 1 } } } }),
    tokenCount(60_000, 60_000),
    { type: 'compacted', payload: {} },
  ]);
  const grandchild = writeJsonl(day('archived_sessions'), 'rollout-2026-01-02T01-00-00-grandchild.jsonl', [
    meta({ id: 'grandchild', source: { subagent: { thread_spawn: { parent_thread_id: 'child', depth: 2 } } } }),
    tokenCount(70_000, 70_000),
  ]);
  writeJsonl(day('sessions', '2026', '01', '01'), 'rollout-2026-01-01T02-00-00-other.jsonl', [
    meta({ id: 'other', session_id: 'other', source: 'cli' }),
    tokenCount(900_000, 900_000),
  ]);

  const fromParent = summarizeContext(parent);
  assert.deepEqual(fromParent.session, { id: 'root', orchestrator_file: parent, subagent_files: 2 });
  assert.equal(fromParent.orchestrator.calls, 2);
  assert.equal(fromParent.orchestrator.peak_context_tokens, 100_000);
  assert.equal(fromParent.orchestrator.compactions, 1);
  assert.equal(fromParent.subagents.calls, 2);
  assert.equal(fromParent.subagents.peak_context_tokens, 70_000);
  assert.equal(fromParent.subagents.compactions, 1);

  const fromGrandchild = summarizeContext(grandchild);
  assert.deepEqual(
    { session: fromGrandchild.session, orchestrator: fromGrandchild.orchestrator, subagents: fromGrandchild.subagents },
    { session: fromParent.session, orchestrator: fromParent.orchestrator, subagents: fromParent.subagents }
  );
});

test('context-metrics refuses a transcript it cannot identify and rejects bad thresholds on the CLI', () => {
  const dir = tempDir();
  const unknown = writeJsonl(dir, 'other.jsonl', [{ hello: 'world' }]);
  assert.deepEqual(summarizeContext(unknown).ok, false);

  const cli = control('context-metrics', '--file', unknown, '--thresholds', 'abc');
  assert.equal(cli.status, 2);
  assert.match(cli.stderr, /positive token counts/);
});

test('Codex discovery reads only bounded headers and preserves split UTF-8 and EOF records', (t) => {
  const directory = tempDir();
  const meta = (payload) => ({ type: 'session_meta', payload });
  const tokenCount = (input) => ({
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: { total_token_usage: { total_tokens: input + 1 }, last_token_usage: { input_tokens: input, output_tokens: 1 } },
    },
  });
  const id = 'root-💡';
  const main = writeJsonl(directory, 'rollout-root.jsonl', [meta({ id }), tokenCount(100)]);
  const prefix = '{"type":"session_meta","payload":{"id":"child","padding":"';
  const suffix = '","parent_thread_id":"root-';
  const padding = 'x'.repeat(4095 - Buffer.byteLength(prefix + suffix));
  const childHeader = `${prefix}${padding}${suffix}💡"}}`;
  const child = path.join(directory, 'rollout-child.jsonl');
  assert.equal(Buffer.from(childHeader).indexOf(Buffer.from('💡')), 4095);
  fs.writeFileSync(child, `${childHeader}\r\n${JSON.stringify(tokenCount(200))}\r\n`);
  fs.writeFileSync(path.join(directory, 'rollout-no-newline.jsonl'), JSON.stringify(meta({ id: 'eof', session_id: id })));
  fs.writeFileSync(path.join(directory, 'rollout-empty.jsonl'), '');
  fs.writeFileSync(path.join(directory, 'rollout-malformed.jsonl'), `not JSON\n${JSON.stringify(meta({ id: 'ignored', session_id: id }))}`);
  const other = writeJsonl(directory, 'rollout-unrelated.jsonl', [meta({ id: 'unrelated' })]);
  const size = fs.statSync(other).size;
  fs.truncateSync(other, size + 8 * 1024 * 1024);

  const opened = new Set();
  const openSync = fs.openSync;
  const readSync = fs.readSync;
  let bytesRead = 0;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    const fd = openSync(file, ...args);
    if (file === other) opened.add(fd);
    else opened.delete(fd);
    return fd;
  });
  t.mock.method(fs, 'readSync', (fd, ...args) => {
    const count = readSync(fd, ...args);
    if (opened.has(fd)) bytesRead += count;
    return count;
  });
  const wholeFile = t.mock.method(fs, 'readFileSync');
  for (const extra of [0, 16 * 1024 * 1024]) {
    fs.truncateSync(other, size + 8 * 1024 * 1024 + extra);
    bytesRead = 0;
    const summary = summarizeContext(main);
    assert.ok(bytesRead >= size && bytesRead <= size + 4096, `header discovery read ${bytesRead} bytes`);
    assert.deepEqual(summary.session, { id, orchestrator_file: main, subagent_files: 2 });
    assert.equal(summary.orchestrator.peak_context_tokens, 100);
    assert.equal(summary.subagents.peak_context_tokens, 200);
    assert.equal(summary.subagents.calls, 1);
  }
  assert.ok(!wholeFile.mock.calls.some(({ arguments: [file] }) => file === other));
});

test('Codex compressed rollout grouping and the unsupported-runtime diagnostic still work', (t) => {
  const directory = tempDir();
  const main = writeJsonl(directory, 'rollout-root.jsonl', [{ type: 'session_meta', payload: { id: 'root' } }]);
  const archive = path.join(directory, 'rollout-child.jsonl.zst');
  const header = JSON.stringify({ type: 'session_meta', payload: { id: 'child', session_id: 'root' } });
  const decompress = Object.getOwnPropertyDescriptor(zlib, 'zstdDecompressSync');
  if (typeof zlib.zstdCompressSync === 'function') {
    fs.writeFileSync(archive, zlib.zstdCompressSync(Buffer.from(`${header}\n`)));
    assert.equal(summarizeContext(main).session.subagent_files, 1);
    assert.equal(summarizeContext(archive).session.id, 'root');
    t.after(() => Object.defineProperty(zlib, 'zstdDecompressSync', decompress));
    Object.defineProperty(zlib, 'zstdDecompressSync', { ...decompress, value: undefined });
  } else {
    fs.writeFileSync(archive, header);
  }
  assert.equal(summarizeContext(main).session.subagent_files, 0);
  assert.throws(() => summarizeContext(archive), { message: 'This Node.js has no zstd support (needs 22.15+); decompress the .zst file first' });
});

function makeProject(root, overrides = {}) {
  const projectDirectory = path.join(root, 'demo-project');
  fs.mkdirSync(projectDirectory, { recursive: true });
  const spec = [
    '## Acceptance Criteria',
    '1. (AC1) One.',
    '2. (AC2) Two.',
    '3. (AC3) Three.',
    '4. (AC4) Four.',
    '5. (AC6) Six.',
    '',
    '## Constraints',
    '1. (K1) MUST NOT change behavior.',
    '',
  ].join('\n');
  const files = { 'CONTEXT.md': '# demo\n', 'spec.md': spec };
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(projectDirectory, name), text);
  fs.writeFileSync(path.join(projectDirectory, 'gate-plan.json'), `${JSON.stringify(validateHandoff({ spec }))}\n`);
  const state = {
    schema_version: 1,
    slug: 'demo-project',
    title: 'Demo project',
    tier: 'standard_clear',
    status: 'active',
    phase: 'BUILD',
    updated_at: '2026-08-21T12:00:00.000Z',
    next_action: 'Dispatch Linus.',
    unresolved_questions: ['Which locale?'],
    artifacts: { context: 'CONTEXT.md', spec: 'spec.md', gate_plan: 'gate-plan.json' },
    ...overrides,
  };
  fs.writeFileSync(path.join(projectDirectory, 'project.json'), `${JSON.stringify(state, null, 2)}\n`);
  return projectDirectory;
}

test('compressRange collapses runs of three or more and keeps gaps', () => {
  assert.equal(compressRange(['AC1', 'AC2', 'AC3', 'AC4', 'AC6']), 'AC1-AC4,AC6');
  assert.equal(compressRange(['K1', 'K2']), 'K1,K2');
});

test('resume-pack is built from disk: phase, next action, anchors, pointers, carried note', () => {
  const root = tempDir();
  const projectDirectory = makeProject(root, { voice: 'plain' });
  const pack = buildResumePack({
    projectDirectory,
    workspaceRoot: root,
    note: 'review cycles used 1 of 2',
    write: true,
  });

  assert.equal(pack.ok, true);
  assert.match(pack.seed, /phase=BUILD tier=standard_clear status=active voice=plain/);
  assert.match(pack.seed, /next: Dispatch Linus\./);
  assert.match(pack.seed, /open: Which locale\?/);
  assert.match(pack.seed, /carry: review cycles used 1 of 2/);
  assert.match(pack.seed, /trace ids: spec\.md K1 AC1-AC4,AC6/);
  assert.ok(pack.seed.includes(path.join(projectDirectory, 'spec.md')));
  assert.equal(pack.written, path.join(projectDirectory, 'resume.md'));
  assert.equal(fs.readFileSync(pack.written, 'utf8'), pack.seed);
  assert.ok(pack.bytes < 2000, `seed should stay small, got ${pack.bytes} bytes`);
  assert.equal(validateProject(projectDirectory).ok, true, 'writing resume.md must not disturb project validation');
});

test('resume-pack reports branch, head and exact dirty paths for a git workspace', () => {
  const workspace = tempDir();
  const git = (...args) => spawnSync('git', ['-C', workspace, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' });
  assert.equal(git('init', '-q').status, 0);
  fs.writeFileSync(path.join(workspace, 'tracked.txt'), 'a\n');
  git('add', '.');
  assert.equal(git('commit', '-q', '-m', 'init').status, 0);
  fs.writeFileSync(path.join(workspace, 'tracked.txt'), 'b\n');
  fs.writeFileSync(path.join(workspace, 'new.txt'), 'c\n');

  const pack = buildResumePack({ projectDirectory: makeProject(tempDir()), workspaceRoot: workspace });
  assert.match(pack.seed, /dirty=2 untracked=1/);
  assert.match(pack.seed, /dirty paths: (tracked\.txt, new\.txt|new\.txt, tracked\.txt)\n/);
});

test('resume-pack refuses an invalid project and does not write', () => {
  const projectDirectory = makeProject(tempDir(), { phase: 'REVIEW' });
  const pack = buildResumePack({ projectDirectory, workspaceRoot: packageRoot, write: true });
  assert.equal(pack.ok, false);
  assert.ok(pack.errors.length > 0);
  assert.equal(fs.existsSync(path.join(projectDirectory, 'resume.md')), false);
});

test('resume-pack works through the CLI and rejects a malformed voice', () => {
  const root = tempDir();
  const good = makeProject(root);
  const cli = control('resume-pack', '--project', good, '--workspace-root', packageRoot);
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(JSON.parse(cli.stdout).ok, true);

  const badRoot = tempDir();
  const bad = makeProject(badRoot, { voice: 'chatty' });
  const result = validateProject(bad);
  assert.equal(result.ok, false);
  assert.equal(result.errors.find((entry) => entry.code === 'INVALID_VOICE').actual, 'chatty');
});

const GOOD_PACKET = [
  'Voice: plain',
  'Workspace: /work/demo',
  'Read first: /work/demo/spec.md, /work/demo/builder-state.md',
  'Constraints: K1, K3',
  'Task: Build AC1-AC4.',
  'Return: ## Changelist, ## Deviations, ## Observed',
  'Done when: the feature runs and is observed. Budget: 200 calls.',
].join('\n');

test('lint-dispatch passes a well-formed packet and flags boilerplate, missing fields and restated text', () => {
  const clean = lintText(GOOD_PACKET);
  assert.deepEqual(clean.warnings, []);
  assert.equal(clean.metrics.field_coverage, '5/5');
  assert.ok(clean.metrics.pointers >= 2);

  const noisy = lintText(
    'You are Linus, a senior builder. Please build the thing. Sentinel owns security; Ralph owns tests.',
    { kind: 'dispatch' }
  );
  const codes = noisy.warnings.map((warning) => warning.code);
  for (const code of ['RESTATES_PERSONA', 'PLEASANTRIES', 'RESTATES_OWNERSHIP', 'MISSING_FIELDS']) {
    assert.ok(codes.includes(code), `expected ${code} in ${codes}`);
  }

  const reference = 'one two three four five six seven eight nine ten eleven twelve';
  const copied = lintText(reference, { kind: 'text', references: [reference] });
  assert.equal(copied.metrics.duplicate_share, 1);
  assert.ok(copied.warnings.some((warning) => warning.code === 'RESTATES_LOADED_TEXT'));

  const long = lintText(`${GOOD_PACKET}\n${'detail '.repeat(1500)}`);
  assert.ok(long.warnings.some((warning) => warning.code === 'OVER_SIZE'));
});

test('lint-dispatch CLI is advisory by default and fails only with --strict true', () => {
  const dir = tempDir();
  const file = path.join(dir, 'payload.md');
  fs.writeFileSync(file, 'Please do the thing.\n');
  assert.equal(control('lint-dispatch', '--file', file).status, 0);
  assert.equal(control('lint-dispatch', '--file', file, '--strict', 'true').status, 1);
});

test('the shipped prompts carry the new doctrine on every harness', () => {
  const core = fs.readFileSync(path.join(packageRoot, 'assets', 'vivaldi', 'core.md'), 'utf8');
  for (const field of REQUIRED_FIELDS) {
    assert.ok(core.includes(`${field}:`), `Dispatch Packet in core.md must name the ${field} field`);
  }
  for (const harness of Object.keys(harnessEntrypoints)) {
    const composed = composeVivaldi(harness);
    assert.match(composed, /resume-pack/, `${harness} must carry the restart protocol`);
    assert.match(composed, /Fresh orchestrator chat/, `${harness} must say how to open a fresh chat`);
  }
});

test('AC7: composed dispatches and shipped skills make packets first reads without transferring reviewer ownership', () => {
  const boundedTest = /at most \*\*one\*\* explicitly allowlisted, targeted test command per Step 4 BUILD pass[^\n]*\*\*30 seconds\*\* wall time/;
  for (const harness of Object.keys(harnessEntrypoints)) {
    const text = composeVivaldi(harness);
    assert.match(text, /put `build-packet\.md` first in `Read first:` alongside canonical `spec\.md`/);
    assert.match(text, /When `review-packet\.md` is available[^\n]*put it first in `Read first:` for Cobalt \(and for Sentinel in `sentinel` mode/);
    assert.match(text, boundedTest);
    assert.match(text, /an absent allowlist means skip[^\n]*without claiming independent verification/);
    assert.match(text, /Linus does NOT run full test suites, E2E suites, or repo-wide builds during Step 4[^\n]*Ralph owns independent test execution and falsification/);
    assert.match(text, /complete literal diff against the exact declared base SHA[^\n]*do not present it or Sentinel's review as complete/);
  }

  const skill = (name) => fs.readFileSync(path.join(packageRoot, 'assets', 'skills', name, 'SKILL.md'), 'utf8');
  const linus = skill('10x-linus-build');
  assert.match(linus, /When `build-packet\.md` is provided, read it first[^\n]*Batch independent file reads and permitted non-overlapping edits in parallel/);
  assert.match(linus, /never bypasses `spec\.md`, trace gates, or `## Observed`/);
  assert.match(linus, boundedTest);
  assert.match(linus, /If no allowlisted command is given, skip tests[^\n]*Record the command and outcome \(or skip\)[^\n]*without claiming independent verification/);
  assert.match(linus, /Never run full test suites, E2E suites, or repo-wide builds during Step 4/);

  const cobalt = skill('10x-cobalt-review');
  assert.match(cobalt, /When `review-packet\.md` is provided, read it first[^\n]*batch independent file reads in parallel/);
  assert.match(cobalt, /check `## Elided \/ Unreviewed` and inspect any relevant coverage gaps directly[^\n]*never bypasses canonical `spec\.md`, `## Product Check`, or independent verification/);

  const sentinel = skill('10x-sentinel-review');
  assert.match(sentinel, /When a Sentinel-mode `review-packet\.md` is provided, read it first[^\n]*batch independent boundary file reads in parallel/);
  assert.match(sentinel, /MUST NOT replace the complete literal diff against the declared base SHA \(including new files\)[^\n]*disclose the evidence gap explicitly and do not claim a complete Sentinel review/);
});

test('every persona skill has a short Voice block that protects evidence', () => {
  const skills = fs.readdirSync(path.join(packageRoot, 'assets', 'skills')).filter((name) => /^10x-(einstein|peter|linus|cobalt|sentinel|ralph)/.test(name));
  assert.equal(skills.length, 6);
  for (const name of skills) {
    const text = fs.readFileSync(path.join(packageRoot, 'assets', 'skills', name, 'SKILL.md'), 'utf8');
    const block = /\n## Voice\n\n([\s\S]*?)(?:\n## |\s*$)/.exec(text);
    assert.ok(block, `${name} needs a Voice section`);
    assert.ok(block[1].split(/\s+/).filter(Boolean).length <= 120, `${name} Voice block must stay within 120 words`);
    assert.match(block[1], /never shortens/);
  }
});
