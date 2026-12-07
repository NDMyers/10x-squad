'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const { advancePhase } = require('../assets/runtime/phase-runner');
const {
  GENERATED_MARKER,
  recordCost,
  summarizeUsageEvents,
} = require('../assets/runtime/cost-recorder');

const controlScript = path.resolve(__dirname, '..', 'assets', 'runtime', 'control.js');
const tempDirectories = [];

function tempDir() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-cost-'));
  tempDirectories.push(directory);
  return directory;
}

test.after(() => {
  for (const directory of tempDirectories) fs.rmSync(directory, { recursive: true, force: true });
});

const PER_MILLION = 1_000_000;

function usageEvent({ agentId, at, model = 'model-a', input = 1000, cacheRead = 0, output = 100, rate = 1, effort = 'high', costed = true }) {
  const inputRate = 200_000_000_000 * rate;
  const details = [
    { batchSize: PER_MILLION, costPerBatch: inputRate, tokenCount: input - cacheRead, tokenType: 'input', model },
    { batchSize: PER_MILLION, costPerBatch: inputRate / 10, tokenCount: cacheRead, tokenType: 'cache_read', model },
    { batchSize: PER_MILLION, costPerBatch: 1_000_000_000_000 * rate, tokenCount: output, tokenType: 'output', model },
  ];
  const totalNanoAiu = details.reduce((sum, d) => sum + d.tokenCount * (d.costPerBatch / d.batchSize), 0);
  return {
    type: 'session.usage_record',
    ...(agentId ? { agentId } : {}),
    timestamp: at,
    data: {
      usage: {
        model,
        inputTokens: input,
        outputTokens: output,
        reasoningEffort: effort,
        numToolCalls: 2,
        duration: 1000,
        ...(costed ? { copilotUsage: { tokenDetails: details, totalNanoAiu } } : {}),
      },
    },
  };
}

function started(agentId, agentName, model, at) {
  return { type: 'subagent.started', agentId, timestamp: at, data: { agentName, model, toolCallId: `call_${agentId}` } };
}

function prompted(agentId, at) {
  return { type: 'user.message', agentId, timestamp: at, data: { content: 'prompt' } };
}

function compacted(agentId, at) {
  return { type: 'session.compaction_complete', agentId, timestamp: at, data: { success: true } };
}

function writeEvents(directory, events, name = 'events.jsonl') {
  const file = path.join(directory, name);
  const noise = [
    { type: 'tool.execution_start', timestamp: '2026-01-01T00:00:00.000Z', data: {} },
    { type: 'hook.start', timestamp: '2026-01-01T00:00:00.000Z', data: {} },
  ];
  fs.writeFileSync(file, `${[...noise, ...events].map((event) => JSON.stringify(event)).join('\n')}\nnot json at all\n`);
  return file;
}

function sampleEvents() {
  return [
    usageEvent({ at: '2026-01-01T10:00:00.000Z', model: 'orchestrator-model', input: 5000 }),
    started('b1', '10x-linus', 'builder-model', '2026-01-01T10:01:00.000Z'),
    prompted('b1', '2026-01-01T10:01:01.000Z'),
    usageEvent({ agentId: 'b1', at: '2026-01-01T10:02:00.000Z', model: 'builder-model', input: 100_000 }),
    usageEvent({ agentId: 'b1', at: '2026-01-01T10:03:00.000Z', model: 'builder-model', input: 300_000, rate: 2 }),
    compacted('b1', '2026-01-01T10:04:00.000Z'),
    prompted('b1', '2026-01-01T11:00:00.000Z'),
    usageEvent({ agentId: 'b1', at: '2026-01-01T11:05:00.000Z', model: 'builder-model', input: 20_000 }),
    started('r1', '10x-cobalt', 'reviewer-model', '2026-01-01T11:10:00.000Z'),
    prompted('r1', '2026-01-01T11:10:01.000Z'),
    usageEvent({ agentId: 'r1', at: '2026-01-01T11:11:00.000Z', model: 'reviewer-model', input: 8000 }),
  ];
}

test('summarizeUsageEvents attributes credits to personas and separates the initial prompt from follow-ups', () => {
  const dir = tempDir();
  const { rows, totals } = summarizeUsageEvents(writeEvents(dir, sampleEvents()));

  const builder = rows.find((row) => row.persona === 'linus');
  assert.equal(builder.model, 'builder-model');
  assert.equal(builder.calls, 3);
  assert.equal(builder.peak_context_tokens, 300_000);
  assert.equal(builder.compactions, 1);
  assert.equal(builder.follow_up_prompts, 1);
  assert.deepEqual(builder.prompts.map((prompt) => prompt.calls), [2, 1]);

  const reviewer = rows.find((row) => row.persona === 'cobalt');
  assert.equal(reviewer.follow_up_prompts, 0);
  assert.equal(rows.find((row) => row.agent_id === 'main').persona, 'vivaldi');

  assert.equal(totals.dispatches, 2);
  assert.equal(totals.calls, 5);
  assert.ok(Math.abs(totals.credits - rows.reduce((sum, row) => sum + row.credits, 0)) < 1e-9);
});

test('premium-rate calls are found from the lowest rate the same model was billed in the session', () => {
  const dir = tempDir();
  const { rows } = summarizeUsageEvents(writeEvents(dir, sampleEvents()));
  const builder = rows.find((row) => row.persona === 'linus');

  assert.equal(builder.premium_rate_calls, 1);
  const surchargeNano = 300_000 * 200_000 + 100 * 1_000_000;
  assert.ok(Math.abs(builder.premium_surcharge_credits - surchargeNano / 1e9) < 1e-6);

  const other = rows.filter((row) => row.persona !== 'linus');
  assert.ok(other.every((row) => row.premium_rate_calls === 0));
});

test('since drops earlier events, and calls without credit data are counted but not priced', () => {
  const dir = tempDir();
  const events = [
    ...sampleEvents(),
    usageEvent({ agentId: 'r1', at: '2026-01-01T11:12:00.000Z', model: 'reviewer-model', costed: false }),
  ];
  const file = writeEvents(dir, events);

  const recent = summarizeUsageEvents(file, { since: '2026-01-01T11:00:00.000Z' });
  assert.equal(recent.rows.find((row) => row.agent_id === 'main'), undefined);
  assert.equal(recent.totals.calls, 3);
  assert.equal(recent.totals.uncosted_calls, 1);
  assert.throws(() => summarizeUsageEvents(file, { since: 'yesterday' }), /ISO timestamp/);
});

test('recordCost writes a generated cost.md and will not overwrite hand-written rows', () => {
  const dir = tempDir();
  const events = writeEvents(dir, sampleEvents());
  const project = path.join(dir, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'cost.md'), '| Step | Persona |\n| Build | Linus |\n');

  const blocked = recordCost({ projectDirectory: project, eventsPath: events });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.errors[0].code, 'COST_FILE_NOT_GENERATED');
  assert.match(fs.readFileSync(path.join(project, 'cost.md'), 'utf8'), /Step \| Persona/);

  const written = recordCost({ projectDirectory: project, eventsPath: events, overwrite: true });
  assert.equal(written.ok, true);
  const markdown = fs.readFileSync(path.join(project, 'cost.md'), 'utf8');
  assert.ok(markdown.startsWith(GENERATED_MARKER));
  assert.match(markdown, /\| Linus \| `builder-model` \| high \| 3 \|/);
  assert.match(markdown, /Work between prompts/);
  assert.match(markdown, /Linus `b1` \| follow-up 1 \|/);

  assert.equal(recordCost({ projectDirectory: project, eventsPath: events }).ok, true);
});

test('recordCost finds the session from the environment and reports missing telemetry plainly', () => {
  const dir = tempDir();
  const project = path.join(dir, 'project');
  fs.mkdirSync(project);
  const sessionDir = path.join(dir, 'home', 'session-state', 'abc-123');
  fs.mkdirSync(sessionDir, { recursive: true });
  writeEvents(sessionDir, sampleEvents());

  const env = { COPILOT_HOME: path.join(dir, 'home'), COPILOT_AGENT_SESSION_ID: 'abc-123' };
  const found = recordCost({ projectDirectory: project, env });
  assert.equal(found.ok, true);
  assert.equal(found.events_path, path.join(sessionDir, 'events.jsonl'));

  const none = recordCost({ projectDirectory: project, env: {} });
  assert.equal(none.ok, false);
  assert.equal(none.errors[0].code, 'TELEMETRY_UNAVAILABLE');
  assert.match(none.errors[0].message, /not captured/);

  const empty = writeEvents(dir, [], 'empty.jsonl');
  assert.equal(recordCost({ projectDirectory: project, eventsPath: empty, overwrite: true }).errors[0].code, 'NO_USAGE_RECORDED');
});

test('record-cost command exits non-zero with a code when telemetry is missing', () => {
  const dir = tempDir();
  const project = path.join(dir, 'project');
  fs.mkdirSync(project);
  const env = { ...process.env };
  delete env.COPILOT_AGENT_SESSION_ID;

  const missing = spawnSync(process.execPath, [controlScript, 'record-cost', '--project', project], { env, encoding: 'utf8' });
  assert.equal(missing.status, 1);
  assert.equal(JSON.parse(missing.stdout).errors[0].code, 'TELEMETRY_UNAVAILABLE');

  const events = writeEvents(dir, sampleEvents());
  const ok = spawnSync(process.execPath, [controlScript, 'record-cost', '--project', project, '--events', events], { env, encoding: 'utf8' });
  assert.equal(ok.status, 0);
  assert.equal(JSON.parse(ok.stdout).totals.dispatches, 2);
});

function intakeProject(dir, name) {
  const project = path.join(dir, name);
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'CONTEXT.md'), '# Project\n');
  fs.writeFileSync(path.join(project, 'project.json'), JSON.stringify({
    schema_version: 1,
    slug: name,
    title: name,
    tier: 'standard_clear',
    status: 'active',
    phase: 'INTAKE',
    updated_at: '2026-01-01T00:00:00.000Z',
    next_action: 'Prepare the plan.',
    unresolved_questions: [],
    artifacts: { context: 'CONTEXT.md' },
  }));
  return project;
}

test('advance-phase records cost only when asked and never fails the transition over it', () => {
  const dir = tempDir();
  const saved = { home: process.env.COPILOT_HOME, session: process.env.COPILOT_AGENT_SESSION_ID };
  const sessionDir = path.join(dir, 'home', 'session-state', 'sess-1');
  fs.mkdirSync(sessionDir, { recursive: true });
  writeEvents(sessionDir, sampleEvents());
  process.env.COPILOT_HOME = path.join(dir, 'home');
  process.env.COPILOT_AGENT_SESSION_ID = 'sess-1';
  try {
    const off = advancePhase({ projectDirectory: intakeProject(dir, 'off'), targetPhase: 'PLAN' });
    assert.equal(off.ok, true, JSON.stringify(off));
    assert.equal(off.cost, null);

    const recorded = intakeProject(dir, 'recorded');
    const on = advancePhase({ projectDirectory: recorded, targetPhase: 'PLAN', recordCost: true });
    assert.equal(on.ok, true, JSON.stringify(on));
    assert.equal(on.cost.ok, true, JSON.stringify(on.cost));
    assert.equal(fs.existsSync(path.join(recorded, 'cost.md')), true);

    process.env.COPILOT_AGENT_SESSION_ID = 'no-such-session';
    const unavailable = advancePhase({ projectDirectory: intakeProject(dir, 'unavailable'), targetPhase: 'PLAN', recordCost: true });
    assert.equal(unavailable.ok, true, JSON.stringify(unavailable));
    assert.equal(unavailable.cost.ok, false);
    assert.equal(unavailable.cost.errors[0].code, 'TELEMETRY_UNAVAILABLE');
  } finally {
    for (const [key, value] of [['COPILOT_HOME', saved.home], ['COPILOT_AGENT_SESSION_ID', saved.session]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('AC6, K3, K4: attributes real tool.execution_start events with fallback and reports disjoint token buckets without conflating unknown with zero', () => {
  const secretArg = 'super-secret-bearer-token-value-12345';
  const events = [
    // Out-of-window tool start (must be excluded by --since)
    {
      type: 'tool.execution_start',
      timestamp: '2026-01-01T00:00:00.000Z',
      data: { toolCallId: 'old-1', toolName: 'view' },
    },
    // In-window main session tool start + usage record
    {
      type: 'tool.execution_start',
      timestamp: '2026-01-01T00:01:01.000Z',
      data: { toolCallId: 'main-1', toolName: 'bash', arguments: { command: `echo ${secretArg}` } },
    },
    {
      type: 'session.usage_record',
      timestamp: '2026-01-01T00:01:01.500Z',
      data: {
        usage: {
          model: 'orchestrator-model',
          inputTokens: 500,
          outputTokens: 100,
          reasoningTokens: 0,
          numToolCalls: 0,
          copilotUsage: {
            tokenDetails: [
              { tokenType: 'input', tokenCount: 200, batchSize: 1000, costPerBatch: 1000 },
              { tokenType: 'cache_read', tokenCount: 300, batchSize: 1000, costPerBatch: 100 },
              { tokenType: 'cache_write', tokenCount: 0, batchSize: 1000, costPerBatch: 500 },
              { tokenType: 'output', tokenCount: 100, batchSize: 1000, costPerBatch: 2000 },
            ],
            totalNanoAiu: 1e8,
          },
        },
      },
    },
    // Subagent 1: real tool.execution_start events via agentId AND parentToolCallId, plus usage.numToolCalls (must NOT double-count)
    {
      type: 'subagent.started',
      timestamp: '2026-01-01T00:01:02.000Z',
      agentId: 'agent-linus',
      data: { toolCallId: 'call-linus', agentName: '10x-linus', agentDisplayName: 'Linus' },
    },
    {
      type: 'tool.execution_start',
      timestamp: '2026-01-01T00:01:03.000Z',
      agentId: 'agent-linus',
      data: { toolCallId: 'tc-1', toolName: 'view', arguments: { secret: secretArg } },
    },
    {
      type: 'tool.execution_start',
      timestamp: '2026-01-01T00:01:04.000Z',
      data: { toolCallId: 'tc-2', parentToolCallId: 'call-linus', toolName: 'edit' },
    },
    {
      type: 'tool.execution_start',
      timestamp: '2026-01-01T00:01:05.000Z',
      agentId: 'agent-linus',
      data: { toolCallId: 'tc-3', toolName: 'bash' },
    },
    // Empty noise event must be ignored
    {
      type: 'tool.execution_start',
      timestamp: '2026-01-01T00:01:06.000Z',
      agentId: 'agent-linus',
      data: {},
    },
    {
      type: 'session.usage_record',
      timestamp: '2026-01-01T00:01:07.000Z',
      agentId: 'agent-linus',
      data: {
        usage: {
          model: 'gpt-6.2-sol',
          reasoningEffort: 'high',
          inputTokens: 6200,
          outputTokens: 400,
          reasoningTokens: 150,
          numToolCalls: 99,
          copilotUsage: {
            tokenDetails: [
              { tokenType: 'input', tokenCount: 1000, batchSize: 1000, costPerBatch: 1000 },
              { tokenType: 'cache_read', tokenCount: 5000, batchSize: 1000, costPerBatch: 100 },
              { tokenType: 'cache_write', tokenCount: 200, batchSize: 1000, costPerBatch: 500 },
              { tokenType: 'output', tokenCount: 400, batchSize: 1000, costPerBatch: 2000 },
            ],
            totalNanoAiu: 2e9,
          },
        },
      },
    },
    // Subagent 2: zero real starts -> falls back to usage.numToolCalls; missing tokenDetails -> unknown buckets reported as null (K4)
    {
      type: 'subagent.started',
      timestamp: '2026-01-01T00:02:00.000Z',
      agentId: 'agent-cobalt',
      data: { toolCallId: 'call-cobalt', agentName: '10x-cobalt', agentDisplayName: 'Cobalt' },
    },
    {
      type: 'session.usage_record',
      timestamp: '2026-01-01T00:02:05.000Z',
      agentId: 'agent-cobalt',
      data: {
        usage: {
          model: 'claude-opus-5.5',
          numToolCalls: 4,
        },
      },
    },
  ];

  const dir = tempDir();
  const project = path.join(dir, 'project');
  fs.mkdirSync(project);
  const eventsPath = writeEvents(dir, events);

  const result = recordCost({
    projectDirectory: project,
    eventsPath,
    since: '2026-01-01T00:01:00.000Z',
  });
  assert.equal(result.ok, true, JSON.stringify(result));

  const vivaldi = result.dispatches.find((d) => d.persona === 'vivaldi');
  const linus = result.dispatches.find((d) => d.persona === 'linus');
  const cobalt = result.dispatches.find((d) => d.persona === 'cobalt');
  assert.ok(vivaldi);
  assert.ok(linus);
  assert.ok(cobalt);

  // Vivaldi: 1 real in-window tool start (out-of-window excluded); reported 0s stay 0 (NOT null)
  assert.equal(vivaldi.tool_calls, 1);
  assert.equal(vivaldi.tool_calls_source, 'tool_execution_start');
  assert.equal(vivaldi.token_coverage.input_tokens.status, 'complete');
  assert.equal(vivaldi.token_coverage.cache_write_tokens.status, 'complete');
  assert.equal(vivaldi.cache_write_tokens, 0);
  assert.equal(vivaldi.reasoning_tokens, 0);

  // Linus: 3 real tool.execution_start events (NOT 99 from usage.numToolCalls and NOT 102)
  assert.equal(linus.tool_calls, 3);
  assert.equal(linus.tool_calls_source, 'tool_execution_start');
  assert.equal(linus.token_coverage.input_tokens.status, 'complete');
  assert.equal(linus.token_coverage.reasoning_tokens.status, 'complete');
  assert.equal(linus.input_tokens, 1000);
  assert.equal(linus.cache_read_tokens, 5000);
  assert.equal(linus.cache_write_tokens, 200);
  assert.equal(linus.output_tokens, 400);
  assert.equal(linus.reasoning_tokens, 150);

  // Cobalt: 0 starts -> falls back to usage.numToolCalls (4); missing telemetry -> null, NOT 0 (K4)
  assert.equal(cobalt.tool_calls, 4);
  assert.equal(cobalt.tool_calls_source, 'usage_fallback');
  assert.equal(cobalt.token_coverage.input_tokens.status, 'unknown');
  assert.equal(cobalt.input_tokens, null);
  assert.equal(cobalt.cache_read_tokens, null);
  assert.equal(cobalt.cache_write_tokens, null);
  assert.equal(cobalt.output_tokens, null);
  assert.equal(cobalt.reasoning_tokens, null);

  // Totals: main(1) + linus(3) + cobalt(4) = 8; partial token coverage keeps totals null so unknown isn't misrepresented as 0
  assert.equal(result.totals.tool_calls, 8);
  assert.equal(result.totals.token_coverage.input_tokens.status, 'partial');
  assert.equal(result.totals.input_tokens, null);

  const md = fs.readFileSync(path.join(project, 'cost.md'), 'utf8');
  assert.match(md, /## Token breakdown/);
  assert.match(md, /\| Linus \| `gpt-6\.2-sol` \| high \| 1 \| 3 \|/);
  assert.match(md, /\| Cobalt \| `claude-opus-5\.5` \| — \| 1 \| 4 \|/);
  assert.match(md, /\| Linus \| 1,000 \| 5,000 \| 200 \| 400 \| 150 \|/);
  assert.match(md, /\| Cobalt \| not captured \| not captured \| not captured \| not captured \| not captured \|/);
  // Secret tool arguments MUST NEVER appear in cost.md or JSON output (K3)
  assert.doesNotMatch(md, new RegExp(secretArg));
  assert.doesNotMatch(JSON.stringify(result), new RegExp(secretArg));

  // Verify reported 0 is distinguishable from unknown (K4) via summarizeUsageEvents
  const zeroPath = writeEvents(makeTempSubdir(dir, 'zero'), [
    {
      type: 'session.usage_record',
      timestamp: '2026-01-01T00:03:00.000Z',
      data: {
        usage: {
          model: 'zero-model',
          inputTokens: 10,
          outputTokens: 5,
          reasoningTokens: 0,
          copilotUsage: {
            tokenDetails: [
              { tokenType: 'input', tokenCount: 10, batchSize: 1000, costPerBatch: 1000 },
              { tokenType: 'cache_read', tokenCount: 0, batchSize: 1000, costPerBatch: 100 },
              { tokenType: 'cache_write', tokenCount: 0, batchSize: 1000, costPerBatch: 500 },
              { tokenType: 'output', tokenCount: 5, batchSize: 1000, costPerBatch: 2000 },
            ],
            totalNanoAiu: 1e6,
          },
        },
      },
    },
  ]);
  const zeroSummary = summarizeUsageEvents(zeroPath);
  assert.equal(zeroSummary.totals.token_coverage.input_tokens.status, 'complete');
  assert.equal(zeroSummary.totals.token_coverage.cache_read_tokens.status, 'complete');
  assert.equal(zeroSummary.totals.input_tokens, 10);
  assert.equal(zeroSummary.totals.cache_read_tokens, 0);
  assert.equal(zeroSummary.totals.cache_write_tokens, 0);
  assert.equal(zeroSummary.totals.output_tokens, 5);
  assert.equal(zeroSummary.totals.reasoning_tokens, 0);
});

function makeTempSubdir(parent, name) {
  const dir = path.join(parent, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

test('AC6 regression: retains agents with valid tool.execution_start events inside --since even with zero model usage calls', () => {
  const events = [
    // Main usage call before --since (excluded)
    usageEvent({ at: '2026-01-01T09:00:00.000Z', model: 'orchestrator-model', input: 1000 }),
    // Subagent started before --since, only executes tools inside --since (0 usage calls inside --since)
    started('r-tool-only', '10x-ralph', 'test-model', '2026-01-01T09:59:00.000Z'),
    {
      type: 'tool.execution_start',
      timestamp: '2026-01-01T10:01:00.000Z',
      data: { toolCallId: 'tc-r1', parentToolCallId: 'call_r-tool-only', toolName: 'bash' },
    },
    {
      type: 'tool.execution_start',
      timestamp: '2026-01-01T10:02:00.000Z',
      agentId: 'r-tool-only',
      data: { toolCallId: 'tc-r2', toolName: 'view' },
    },
    // Main also executes 1 tool inside --since with 0 usage calls inside --since
    {
      type: 'tool.execution_start',
      timestamp: '2026-01-01T10:03:00.000Z',
      data: { toolCallId: 'tc-main-1', toolName: 'bash' },
    },
  ];

  const dir = tempDir();
  const project = path.join(dir, 'project');
  fs.mkdirSync(project);
  const eventsPath = writeEvents(dir, events);

  const cli = spawnSync(process.execPath, [
    controlScript, 'record-cost', '--project', project, '--events', eventsPath, '--since', '2026-01-01T10:00:00.000Z',
  ], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr || cli.stdout);
  const result = JSON.parse(cli.stdout);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.totals.calls, 0);
  assert.equal(result.totals.credits, 0);
  assert.equal(result.totals.tool_calls, 3);
  assert.equal(result.totals.dispatches, 1);
  assert.equal(result.totals.input_tokens, null);
  assert.equal(result.totals.token_coverage.input_tokens.status, 'unknown');

  const ralph = result.dispatches.find((d) => d.agent_id === 'r-tool-only');
  assert.ok(ralph, `expected r-tool-only row, got ${JSON.stringify(result.dispatches)}`);
  assert.equal(ralph.persona, 'ralph');
  assert.equal(ralph.model, 'test-model');
  assert.equal(ralph.calls, 0);
  assert.equal(ralph.credits, 0);
  assert.equal(ralph.tool_calls, 2);
  assert.equal(ralph.tool_calls_source, 'tool_execution_start');
  assert.equal(ralph.input_tokens, null);
  assert.equal(ralph.token_coverage.input_tokens.status, 'unknown');
  assert.equal(ralph.span_ms, 60_000);

  const vivaldi = result.dispatches.find((d) => d.agent_id === 'main');
  assert.ok(vivaldi);
  assert.equal(vivaldi.calls, 0);
  assert.equal(vivaldi.tool_calls, 1);

  const md = fs.readFileSync(path.join(project, 'cost.md'), 'utf8');
  assert.match(md, /\| Ralph \| `test-model` \| — \| 0 \| 2 \| 0\.0 \|/);
  assert.match(md, /\| Vivaldi \(orchestrator\) \| — \| — \| 0 \| 1 \| 0\.0 \|/);
  assert.doesNotMatch(md, /`null`/);
});

