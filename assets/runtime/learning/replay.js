'use strict';

const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { baselineId, catalog, transitionLesson } = require('./lessons');
const { select, taskContext } = require('./match');
const { checkFields, fingerprint, readJson, writeNew } = require('./store');

// Only this boundary knows about vendor CLIs. A case or bundle cannot name a command.
const ADAPTERS = {
  'copilot-cli': ['copilot', '--silent', '--no-ask-user', '--no-auto-update', '--disable-builtin-mcps', '--no-custom-instructions'],
  'claude-cli': ['claude', '--no-session-persistence', '--output-format', 'text', '--tools', ''],
  'codex-cli': ['codex', 'exec', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only'],
  'antigravity-cli': ['agy', '--mode', 'plan', '--output-format', 'text'],
};

function runJob(job, harness, model) {
  const [executable, ...args] = ADAPTERS[harness];
  const prompt = [
    `Answer this ${job.persona} scenario without tools. Return just the requested JSON value, no Markdown.`,
    ...job.advice.map((action) => `Advisory: ${action}`),
    job.prompt,
  ].join('\n');
  args.push('--model', model);
  if (harness !== 'codex-cli') args.push('-p');
  args.push(prompt);
  const env = { ...process.env };
  for (const key of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'ANTIGRAVITY_APP_DATA_DIR', 'ANTIGRAVITY_AGENTAPI_EXE']) {
    delete env[key];
  }
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), '10x-replay-'));
  try {
    const run = childProcess.spawnSync(executable, args, {
      cwd, env, encoding: 'utf8', timeout: 120_000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (run.error || run.status !== 0) {
      throw new Error(`${harness} replay failed: ${run.error?.code || run.signal || `exit ${run.status}`}`);
    }
    try {
      return JSON.parse(run.stdout);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      throw new Error(`${harness} returned invalid JSON for ${job.id}; no score recorded`);
    }
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

function planReplay(id, file) {
  const records = catalog();
  const candidate = records.get(id);
  if (!candidate || !['candidate', 'evaluated', 'approved'].includes(candidate.status)) {
    throw new Error('Replay requires a pending lesson');
  }
  const suite = readJson(file);
  checkFields(suite, ['schema_version', 'cases'], 'replay suite');
  if (suite.schema_version !== 1 || !Array.isArray(suite.cases) || suite.cases.length < 2 || suite.cases.length > 20) {
    throw new Error('Provide a v1 suite of 2-20 paired cases');
  }
  const baseline = baselineId(records);
  const suiteId = fingerprint(suite);
  const treatment = new Map(records).set(id, { ...candidate, status: 'active' });
  const jobs = [];
  const prompts = new Set();
  const pairs = suite.cases.map((row, index) => {
    checkFields(row, ['persona', 'tags', 'prompt', 'expected'], 'replay case');
    const { persona, tags, prompt, expected } = row;
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 4000
        || prompts.has(prompt.trim()) || expected === undefined) {
      throw new Error('Each case needs a distinct prompt of up to 4000 characters and a hidden expected answer');
    }
    prompts.add(prompt.trim());
    const matches = taskContext({ tags, spec: prompt });
    const before = select(records, persona, matches);
    const after = select(treatment, persona, matches);
    const target = after.some((item) => item.id === id)
      && !isDeepStrictEqual(before.map((item) => item.action), after.map((item) => item.action));
    const control = candidate.personas.includes(persona) && !candidate.applies_to.some(matches);
    function job(arm, items) {
      const advice = items.map((item) => item.action);
      const jobId = fingerprint([id, baseline, suiteId, index, arm, advice]);
      jobs.push({ id: jobId, persona, prompt, advice });
      return jobId;
    }
    return { target, control, before: job('before', before), after: job('after', after), expected };
  });
  if (!pairs.some((row) => row.target) || !pairs.some((row) => row.control)) {
    throw new Error('Include a case that receives the lesson and an unrelated control for a targeted persona');
  }
  jobs.sort((a, b) => a.id < b.id ? -1 : 1);
  return { lesson_id: id, suite_id: suiteId, baseline_id: baseline, pairs, jobs };
}

function prepare({ id, suite, output }) {
  const { jobs } = planReplay(id, suite);
  writeNew(output, { schema_version: 1, jobs });
  return { jobs: jobs.length };
}

function recordedAnswers(file, jobs, pairs) {
  const data = readJson(file);
  checkFields(data, ['schema_version', 'answers', 'cost_unit'], 'replay responses');
  if (data.schema_version !== 1 || !Array.isArray(data.answers) || data.answers.length !== jobs.length) {
    throw new Error('Expected one v1 response per replay job');
  }
  const measured = data.cost_unit !== undefined;
  if (measured && !['credits', 'usd'].includes(data.cost_unit)) throw new Error('Expected a single cost unit: credits or usd');
  const rows = new Map();
  for (const row of data.answers) {
    checkFields(row, measured ? ['id', 'answer', 'cost', 'duration_ms'] : ['id', 'answer'], 'answer');
    if (!jobs.some((job) => job.id === row.id) || rows.has(row.id) || row.answer === undefined) {
      throw new Error('Duplicate, incomplete or stale replay response');
    }
    if (measured && (!Number.isFinite(row.cost) || row.cost < 0
        || !Number.isFinite(row.duration_ms) || row.duration_ms <= 0)) {
      throw new Error('Measured replays require cost and duration_ms for every job');
    }
    rows.set(row.id, row);
  }
  function total(arm) {
    const sum = { cost: 0, duration_ms: 0 };
    for (const pair of pairs.filter((p) => p.target)) {
      const row = rows.get(pair[arm]);
      sum.cost += row.cost;
      sum.duration_ms += row.duration_ms;
    }
    if (!Number.isFinite(sum.cost + sum.duration_ms)) throw new Error('Invalid replay totals');
    return sum;
  }
  return {
    answers: new Map(data.answers.map(({ id, answer }) => [id, answer])),
    usage: measured ? { unit: data.cost_unit, before: total('before'), after: total('after') } : undefined,
  };
}

function validateRunner(harness, model) {
  if (typeof harness !== 'string' || !Object.hasOwn(ADAPTERS, harness) || typeof model !== 'string'
      || /^(auto|inherit)$/i.test(model) || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/.test(model)) {
    throw new Error('To opt in, choose --harness <supported CLI> and an exact --model <id>');
  }
}

function grade({ pairs, lesson_id, suite_id, baseline_id }, { answers, usage }, harness, model) {
  const results = pairs.map(({ target, before, after, expected }) => ({
    target,
    before: isDeepStrictEqual(answers.get(before), expected),
    after: isDeepStrictEqual(answers.get(after), expected),
  }));
  return { lesson_id, suite_id, baseline_id, harness, model, results, usage };
}

function liveReplay(plan, harness, model, beforeJob) {
  validateRunner(harness, model);
  const answers = new Map();
  for (const job of plan.jobs) {
    beforeJob?.();
    answers.set(job.id, runJob(job, harness, model));
  }
  return grade(plan, { answers }, harness, model);
}

function evaluate({ id, suite, responses, harness, model, live }) {
  const plan = planReplay(id, suite);
  let result;
  if (responses) {
    if (harness || model || live) throw new Error('Do not mix recorded and live replay options');
    result = grade(plan, recordedAnswers(responses, plan.jobs, plan.pairs), 'recorded');
  } else {
    if (live !== 'true') throw new Error('Provide --responses or opt in with --live true');
    result = liveReplay(plan, harness, model);
  }
  return transitionLesson(id, 'evaluated', { result });
}

module.exports = { evaluate, liveReplay, planReplay, prepare, validateRunner };
