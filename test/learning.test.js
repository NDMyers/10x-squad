'use strict';

const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { homeEnv, symlinkOrSkip } = require('./support/platform');
const { installTenXSquad, uninstallTenXSquad } = require('../lib/installer');
const { parseNamedPaths } = require('../assets/runtime/control');
const { runLearning } = require('../assets/runtime/learning');
const { recordEvent, report } = require('../assets/runtime/learning/events');
const { libraryPath } = require('../assets/runtime/learning/store');

const root = path.resolve(__dirname, '..');
const cli = path.join(root, 'bin', '10x-squad.js');
const example = path.join(root, 'evals', 'learning', 'display-scaling');
const lessonFile = path.join(example, 'lesson.json');
const suite = path.join(example, 'suite.json');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const lesson = read(lessonFile);

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), '10x learning '));
  const previous = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = path.join(dir, 'private home', 'config');
  t.after(() => {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const json = (name, data) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, JSON.stringify(data));
    return file;
  };
  const project = path.join(dir, 'private-workspace-name');
  fs.mkdirSync(project);
  const learn = (...args) => runLearning(args, parseNamedPaths);
  const propose = (input = lessonFile) => {
    const e = learn('record', '--project', project, '--signal', 'test-rework');
    return learn('propose', '--project', project, '--event', e.id, '--input', input).lesson;
  };
  return { dir, json, project, learn, propose };
}

function answerJobs(file, action = lesson.action) {
  const jobs = read(file).jobs;
  assert.equal(jobs.length, 4);
  assert.equal(jobs.filter((j) => j.advice.includes(action)).length, 1);
  return {
    schema_version: 1,
    answers: jobs.map(({ id, prompt, advice, ...other }) => {
      assert.deepEqual(Object.keys(other), ['persona']);
      const answer = prompt.includes('canvas') ? (advice.includes(action) ? ['A', 'B', 'C'] : ['A']) : ['A', 'C'];
      return { id, answer };
    }),
  };
}

function autonomousFixture(t) {
  const setup = fixture(t);
  const { learn, project } = setup;
  const event = learn('record', '--project', project, '--signal', 'correction', '--note', 'PRIVATE INCIDENT');
  const submit = (input = lessonFile, cases = suite) => learn('propose', '--project', project,
    '--event', event.id, '--input', input, '--suite', cases);
  const authorize = (jobs) => learn('policy', '--mode', 'auto', '--harness', 'claude-cli',
    '--model', 'example', '--max-jobs', String(jobs)).policy;
  const replay = (command, args) => {
    assert.equal(command, 'claude');
    assert.equal(args[args.indexOf('--model') + 1], 'example');
    const prompt = args.at(-1);
    assert.doesNotMatch(prompt, /PRIVATE INCIDENT|private-workspace-name|expected/);
    const answer = prompt.includes('canvas') ? (prompt.includes('Advisory:') ? ['A', 'B', 'C'] : ['A']) : ['A', 'C'];
    return { status: 0, stdout: JSON.stringify(answer) };
  };
  const client = t.mock.method(childProcess, 'spawnSync', replay);
  return { ...setup, authorize, submit, client, replay };
}

test('learning is manual until explicitly authorized; an insufficient cap starts no part of a suite', (t) => {
  const { learn, authorize, submit, client, json } = autonomousFixture(t);
  assert.equal(learn('policy').policy.mode, 'manual');
  assert.equal(submit().automation.status, 'manual');
  for (const invalid of [0, -1, 1.5, 'NaN', 'Infinity', '9007199254740992']) {
    assert.throws(() => authorize(invalid), /positive integer/);
  }
  assert.throws(() => learn('policy', '--mode', 'auto', '--harness', 'other', '--model', 'example', '--max-jobs', '10'), /supported CLI/);
  assert.throws(() => learn('policy', '--mode', 'auto', '--harness', 'codex-cli', '--model', 'auto', '--max-jobs', '10'), /exact/);
  authorize(3);
  assert.deepEqual(submit().automation, { status: 'budget_exhausted', required_jobs: 4, remaining_jobs: 3 });
  assert.equal(learn('policy').policy.reserved_jobs, 0);
  authorize(4);
  const privateSuite = read(suite);
  privateSuite.cases[0].prompt = 'Read /Users/private/example.js';
  assert.throws(() => submit(lessonFile, json('private.json', privateSuite)), /generalized/);
  assert.equal(learn('policy').policy.reserved_jobs, 0);
  const file = libraryPath();
  const data = read(file);
  delete data.autonomy.reservations;
  fs.writeFileSync(file, JSON.stringify(data));
  assert.throws(() => submit(), /Invalid learning policy/);
  assert.equal(client.mock.callCount(), 0);
});

test('a personal policy persists across CLI installs but cannot promote imports or recorded scores', (t) => {
  const { dir, project, json, learn } = fixture(t);
  const invoke = (executable, ...args) => {
    const run = childProcess.spawnSync(process.execPath, [executable, 'learn', ...args], {
      cwd: project, encoding: 'utf8', env: { ...process.env, ...homeEnv(dir) },
    });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    return JSON.parse(run.stdout);
  };
  const configured = invoke(cli, 'policy', '--mode', 'auto', '--harness', 'codex-cli', '--model', 'example', '--max-jobs', '12');
  installTenXSquad({ directory: project, harness: 'claude' });
  const installed = path.join(project, '.10x-squad', 'runtime', 'control.js');
  assert.deepEqual(invoke(installed, 'policy'), configured);
  const input = json('approved.json', { schema_version: 1, lessons: [lesson] });
  const imported = invoke(installed, 'import', '--input', input).lessons[0];
  assert.equal(imported.status, 'candidate');
  const jobs = path.join(dir, 'jobs.json');
  learn('prepare', '--id', imported.id, '--suite', suite, '--output', jobs);
  const scored = invoke(installed, 'evaluate', '--id', imported.id, '--suite', suite,
    '--responses', json('recorded.json', answerJobs(jobs)));
  assert.equal(scored.lesson.evaluation.eligible, true);
  assert.equal(scored.lesson.status, 'evaluated');
  assert.equal(invoke(installed, 'policy').policy.remaining_jobs, 12);
  invoke(installed, 'policy', '--mode', 'manual');
  assert.equal(invoke(cli, 'policy').policy.mode, 'manual');
});

test('one shared reservation protects overlapping installs and activates proven advice without another command', (t) => {
  const { dir, project, learn, json, authorize, client, replay, submit } = autonomousFixture(t);
  const other = path.join(dir, 'other workspace');
  fs.mkdirSync(other);
  installTenXSquad({ directory: other, harness: 'codex' });
  const installed = require(path.join(other, '.10x-squad', 'runtime', 'learning'));
  const second = (...args) => installed.runLearning(args, parseNamedPaths);
  const event = second('record', '--project', other, '--signal', 'test-rework');
  const another = json('second.json', { ...lesson, action: 'Verify small windows.' });
  const propose = (input) => second('propose', '--project', other, '--event', event.id, '--input', input, '--suite', suite);
  const original = authorize(4);
  client.mock.mockImplementationOnce((command, args) => {
    assert.equal(second('policy').policy.remaining_jobs, 0);
    assert.equal(propose(lessonFile).automation.status, 'already_reserved');
    assert.equal(propose(another).automation.status, 'budget_exhausted');
    return replay(command, args);
  });
  const result = submit();
  assert.equal(client.mock.callCount(), 4);
  assert.equal(result.automation.status, 'activated');
  assert.equal(result.lesson.status, 'active');
  const { id } = result.lesson;
  const history = second('list', '--id', id).history;
  assert.deepEqual(history.map((step) => step.status), ['candidate', 'evaluated', 'approved', 'active']);
  assert.ok(history.slice(1).every((step) => step.by === 'policy'));
  assert.equal(history[2].evaluation, result.lesson.evaluation.id);
  assert.equal(second('match', '--persona', 'ralph', '--tags', lesson.applies_to.join(',')).lessons[0].id, id);
  assert.deepEqual(learn('proposals').proposals, []);
  assert.equal(submit().automation.status, 'already_processed');
  assert.equal(authorize(4).revision, original.revision);
  second('policy', '--mode', 'manual');
  assert.equal(propose(another).automation.status, 'manual');
  assert.equal(authorize(4).remaining_jobs, 0);
  assert.equal(authorize(8).remaining_jobs, 4);
  assert.equal(client.mock.callCount(), 4);
  const exported = path.join(project, 'export.json');
  learn('export', '--output', exported);
  assert.doesNotMatch(fs.readFileSync(exported, 'utf8'), /reservations|autonomy|example|policy|PRIVATE INCIDENT/);
});

test('proven governance changes and ambiguous advice still require a human decision', (t) => {
  const { learn, json, authorize, submit } = autonomousFixture(t);
  authorize(20);
  for (const [i, change] of [
    { target: 'prompt' }, { target: 'runtime' }, { target: 'routing' },
    { target: undefined, action: 'Check intermediate zoom.' },
    { target: 'advisory', action: 'Check and override the model routing.' },
  ].entries()) {
    const result = submit(json(`proposal-${i}.json`, { ...lesson, ...change }));
    assert.equal(result.automation.status, 'review_required');
    assert.equal(result.lesson.status, 'evaluated');
    assert.equal(result.lesson.evaluation.eligible, true);
    assert.throws(() => learn('activate', '--id', result.lesson.id), /Cannot change/);
  }
  const pending = learn('proposals').proposals;
  assert.equal(pending.length, 5);
  assert.deepEqual(learn('match', '--persona', 'ralph', '--tags', lesson.applies_to.join(',')).lessons, []);
  learn('approve', '--id', pending[0].id, '--evaluation', pending[0].evaluation.id);
  assert.equal(learn('activate', '--id', pending[0].id).lesson.status, 'active');
});

test('a failed or interrupted replay cannot promote, replenish or silently retry', (t) => {
  const { learn, json, authorize, submit, client } = autonomousFixture(t);
  authorize(8);
  client.mock.mockImplementation(() => ({ status: 0, stdout: '[]' }));
  const result = submit();
  assert.equal(result.code, 'LESSON_NOT_IMPROVED');
  assert.equal(result.lesson.status, 'evaluated');
  assert.equal(submit().automation.status, 'already_processed');
  const other = json('second.json', { ...lesson, action: 'Test fractional scaling.' });
  client.mock.mockImplementation(() => ({ status: 1 }));
  assert.throws(() => submit(other), /replay failed/);
  assert.equal(submit(other).automation.status, 'already_reserved');
  assert.equal(learn('policy').policy.reserved_jobs, 8);
  assert.equal(client.mock.callCount(), 5);
  assert.deepEqual(learn('proposals').proposals, []);
  assert.ok(learn('list').lessons.every((l) => l.status !== 'active'));
});

test('revoking consent during a replay stops further launches and vetoes even the last result', (t) => {
  const { learn, json, authorize, submit, client, replay } = autonomousFixture(t);
  authorize(8);
  for (const revokeAt of [1, 4]) {
    let calls = 0;
    client.mock.mockImplementation((command, args) => {
      if (++calls === revokeAt) {
        learn('policy', '--mode', 'manual');
        authorize(8);
      }
      return replay(command, args);
    });
    const draft = json('revoked.json', { ...lesson, category: `trial-${revokeAt}` });
    assert.throws(() => submit(draft), /authorization changed/);
    assert.equal(calls, revokeAt);
  }
  assert.ok(learn('list').lessons.every((l) => l.status === 'candidate'));
  assert.equal(learn('policy').policy.remaining_jobs, 0);
});

test('an approved generalization travels between four independent installs, never its private evidence', (t) => {
  const { dir, json, project } = fixture(t);
  const install = (harness) => {
    const directory = path.join(dir, harness);
    fs.mkdirSync(directory);
    installTenXSquad({ directory, harness });
    return path.join(directory, '.10x-squad', 'runtime', 'control.js');
  };
  const copilot = install('copilot');
  const claude = install('claude');
  const codex = install('codex');
  const agy = install('antigravity');
  const invoke = (executable, ...args) => {
    const result = childProcess.spawnSync(process.execPath, [executable, ...args], {
      cwd: path.dirname(executable), encoding: 'utf8', env: { ...process.env, ...homeEnv(dir) },
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return JSON.parse(result.stdout);
  };
  const record = ['learn', 'record', '--project', project, '--signal', 'correction', '--note', 'PRIVATE INCIDENT'];
  const event = invoke(copilot, ...record);
  assert.equal(invoke(copilot, ...record).duplicate, true);
  assert.equal(fs.existsSync(libraryPath()), false);
  const propose = ['learn', 'propose', '--project', project, '--event', event.id, '--input'];
  const { id } = invoke(copilot, ...propose, lessonFile).lesson;
  const reordered = json('ordered.json', { ...lesson, personas: [...lesson.personas].reverse() });
  assert.equal(invoke(copilot, ...propose, reordered).lesson.evidence_count, 1);
  const again = invoke(copilot, ...record, '--key', 'second-incident');
  const duplicate = invoke(copilot, 'learn', 'propose', '--project', project, '--event', again.id, '--input', reordered);
  assert.equal(duplicate.lesson.id, id);
  assert.equal(duplicate.lesson.evidence_count, 2);

  const match = ['learn', 'match', '--persona', 'ralph', '--tags', 'display-scaling,responsive-ui'];
  assert.deepEqual(invoke(codex, ...match).lessons, []);
  const jobs = path.join(dir, 'jobs.json');
  invoke(claude, 'learn', 'prepare', '--id', id, '--suite', suite, '--output', jobs);
  const responses = json('answers.json', answerJobs(jobs));
  const replay = invoke(claude, 'learn', 'evaluate', '--id', id, '--suite', suite, '--responses', responses);
  const { evaluation } = replay.lesson;
  assert.equal(evaluation.before, 1);
  assert.equal(evaluation.after, 2);
  assert.equal(evaluation.eligible, true);
  assert.equal(invoke(cli, 'learn', 'proposals').proposals[0].action, lesson.action);
  invoke(cli, 'learn', 'approve', '--id', id, '--evaluation', evaluation.id);
  assert.deepEqual(invoke(agy, ...match).lessons, []);
  invoke(cli, 'learn', 'activate', '--id', id);
  assert.deepEqual(invoke(agy, ...match).lessons, [{ id, action: lesson.action }]);
  assert.deepEqual(invoke(codex, 'learn', 'match', '--persona', 'peter', '--tags', 'display-scaling,responsive-ui').lessons, []);
  assert.deepEqual(invoke(codex, 'learn', 'match', '--persona', 'ralph', '--tags', 'responsive-ui').lessons, []);

  const unrelated = path.join(dir, 'codex');
  const feedback = ['learn', 'record', '--project', unrelated, '--signal', 'helpful',
    '--lesson', id, '--persona', 'ralph', '--note', 'PRIVATE INCIDENT'];
  invoke(codex, ...feedback);
  assert.equal(invoke(agy, ...feedback).duplicate, true);
  assert.equal(invoke(claude, 'learn', 'list', '--id', id).lesson.feedback.ralph.helpful, 1);
  assert.equal(invoke(copilot, 'learn', 'report', '--project', unrelated).feedback[`${id}:ralph`].helpful, 1);
  fs.writeFileSync(path.join(unrelated, 'spec.md'), '## Summary\r\nResponsive UI: change display scaling.\r\n');
  const packet = () => invoke(codex, 'build-packet', '--project', unrelated, '--repo-root', unrelated);
  const first = packet();
  assert.deepEqual(first.learning.ids, [id]);
  const markdown = fs.readFileSync(first.artifact_path, 'utf8');
  assert.ok(markdown.includes(lesson.action));
  assert.ok(!markdown.includes(lesson.lesson));
  assert.doesNotMatch(markdown, /PRIVATE INCIDENT|private-workspace-name/);
  assert.doesNotMatch(fs.readFileSync(libraryPath(), 'utf8'), /PRIVATE INCIDENT|private-workspace-name|laptop|terminal/);

  const output = path.join(dir, 'approved.json');
  invoke(agy, 'learn', 'export', '--output', output);
  assert.deepEqual(read(output), {
    schema_version: 1, lessons: [{ ...lesson, personas: [...lesson.personas].sort(), applies_to: [...lesson.applies_to].sort() }],
  });
  uninstallTenXSquad({ directory: unrelated, harness: 'codex' });
  installTenXSquad({ directory: unrelated, harness: 'codex' });
  assert.deepEqual(packet().learning.ids, [id]);
  invoke(cli, 'learn', 'retire', '--id', id);
  assert.equal(invoke(claude, 'learn', 'import', '--input', output).lessons[0].status, 'retired');
  assert.deepEqual(packet().learning.ids, []);
  assert.ok(!fs.readFileSync(first.artifact_path, 'utf8').includes(lesson.action));

  delete process.env.XDG_CONFIG_HOME;
  assert.equal(invoke(claude, 'learn', 'import', '--input', output).lessons[0].status, 'candidate');
  assert.ok(fs.existsSync(path.join(dir, '.config', '10x-squad', 'learning', 'library.json')));
  assert.deepEqual(invoke(copilot, ...match).lessons, []);
});

test('no bypass for an untested lesson, mismatched answers, stale approval or a regression', (t) => {
  const { dir, json, learn, propose } = fixture(t);
  const { id } = propose();
  const jobs = path.join(dir, 'jobs.json');
  const prepare = ['prepare', '--id', id, '--output', jobs, '--suite'];
  const [target] = read(suite).cases;
  const noControl = json('no-control.json', {
    schema_version: 1, cases: [target, { ...target, prompt: 'Another target' }],
  });
  assert.throws(() => learn(...prepare, noControl), /unrelated control/);
  assert.throws(() => learn('activate', '--id', id), /Cannot change/);
  assert.throws(() => learn('approve', '--id', id, '--evaluation', 'pretend'), /Cannot change/);
  assert.throws(() => learn('export', '--id', id, '--output', jobs), /Only active/);
  learn(...prepare, suite);
  const answers = answerJobs(jobs);
  const evaluate = (data) => learn('evaluate', '--id', id, '--suite', suite, '--responses', json('result.json', data));
  assert.throws(() => evaluate({ ...answers, answers: answers.answers.slice(1) }), /one v1 response/);
  const stale = structuredClone(answers);
  stale.answers[0].id = stale.answers[1].id;
  assert.throws(() => evaluate(stale), /Duplicate/);
  const first = evaluate(answers).lesson.evaluation;
  assert.throws(() => learn('approve', '--id', id, '--evaluation', 'wrong'), /latest successful/);
  const unchanged = structuredClone(answers);
  unchanged.answers.find((a) => a.answer.length === 1).answer = ['A', 'B', 'C'];
  assert.equal(evaluate(unchanged).ok, false);
  const bad = structuredClone(answers);
  for (const row of bad.answers.filter((a) => a.answer.length === 2)) row.answer = ['B'];
  assert.equal(evaluate(bad).code, 'LESSON_NOT_IMPROVED');
  assert.throws(() => learn('approve', '--id', id, '--evaluation', first.id), /latest successful/);
  assert.deepEqual(learn('proposals').proposals, []);
  assert.equal(learn('list', '--id', id).history.filter((h) => h.status === 'evaluated').length, 3);
});

test('another workspace changing the baseline invalidates prepared jobs and outstanding approval', (t) => {
  const { dir, json, learn, propose } = fixture(t);
  const approve = (candidate) => {
    const { id } = candidate;
    const jobs = path.join(dir, `${id}.json`);
    learn('prepare', '--id', id, '--suite', suite, '--output', jobs);
    const responses = json(`${id}-answers.json`, answerJobs(jobs, candidate.action));
    const { evaluation } = learn('evaluate', '--id', id, '--suite', suite, '--responses', responses).lesson;
    learn('approve', '--id', id, '--evaluation', evaluation.id);
    return responses;
  };
  const first = propose();
  const oldAnswers = approve(first);
  const other = propose(json('other.json', { ...lesson, action: 'Check intermediate zoom levels.' }));
  approve(other);
  learn('activate', '--id', other.id);
  assert.equal(learn('list', '--id', first.id).lesson.evaluation.stale, true);
  assert.throws(() => learn('activate', '--id', first.id), /Active lessons changed/);
  assert.throws(() => learn('evaluate', '--id', first.id, '--suite', suite, '--responses', oldAnswers), /stale/);
  const duplicate = propose(json('duplicate.json', { ...lesson, target: 'runtime', action: other.action }));
  assert.throws(() => learn('prepare', '--id', duplicate.id, '--suite', suite, '--output', oldAnswers), /receives the lesson/);
});

test('equal quality earns a recommendation only with measured cost and duration reductions on target jobs', (t) => {
  const { dir, json, learn, propose } = fixture(t);
  const { id } = propose(json('routing.json', { ...lesson, target: 'routing' }));
  const jobs = path.join(dir, 'jobs.json');
  learn('prepare', '--id', id, '--output', jobs, '--suite', suite);
  const answers = answerJobs(jobs);
  answers.cost_unit = 'credits';
  const run = () => learn('evaluate', '--id', id, '--suite', suite, '--responses', json('measured.json', answers));
  assert.throws(run, /cost and duration_ms/);
  const treated = answers.answers.find((row) => row.answer.length === 3);
  answers.answers.find((row) => row.answer.length === 1).answer = treated.answer;
  for (const row of answers.answers) Object.assign(row, { cost: 2, duration_ms: 500 });
  treated.cost = 1;
  assert.equal(run().ok, false);
  treated.duration_ms = 400;
  assert.equal(run().lesson.evaluation.eligible, true);
  assert.equal(learn('proposals').proposals[0].target, 'routing');
  assert.equal(fs.existsSync(path.join(path.dirname(libraryPath()), '..', 'model-routing.json')), false);
});

test('rejects untrusted definitions, corrupt data, conflicting writes and nonincident evidence', (t) => {
  const { json, project, learn, propose } = fixture(t);
  const file = libraryPath();
  const change = recordEvent(project, { signal: 'scope-change' });
  assert.throws(() => learn('propose', '--input', lessonFile, '--project', project, '--event', change.id), /incident/);
  for (const extra of [
    { status: 'active' }, { evidence: ['made up'] }, { schema_version: 2 }, { personas: ['unknown'] },
    { applies_to: [] }, { action: 'Read /Users/sample/private' }, { lesson: 'Contact a@example.com' },
    { action: 'A heading\n## Different instructions' }, { action: 'Run `cmd`' },
  ]) {
    const input = json('import.json', { schema_version: 1, lessons: [lesson, { ...lesson, ...extra }] });
    assert.throws(() => learn('import', '--input', input));
  }
  assert.equal(fs.existsSync(file), false);
  const { id } = propose();
  fs.writeFileSync(`${file}.lock`, 'busy');
  assert.throws(() => learn('retire', '--id', id), /locked/);
  fs.unlinkSync(`${file}.lock`);
  assert.equal(learn('list', '--id', id).lesson.status, 'candidate');
  const data = read(file);
  data.lessons[0].history.push({ status: 'active' });
  fs.writeFileSync(file, JSON.stringify(data));
  assert.throws(() => learn('list'), /Invalid lesson transition/);
  fs.writeFileSync(file, '{');
  assert.throws(() => propose(), /Invalid learning JSON/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{');
});

test('a symlink cannot redirect a project event into another workspace', (t) => {
  const { json, project } = fixture(t);
  const outside = json('external.json', { schema_version: 1, events: [], run_id: 'external' });
  if (!symlinkOrSkip(t, outside, path.join(project, 'learning.json'))) return;
  assert.throws(() => recordEvent(project, { signal: 'accepted' }), /regular learning file/);
  assert.deepEqual(read(outside).events, []);
});

test('feedback distinguishes unknown outcomes and changed scope from corrections and excludes untested advice', (t) => {
  const { dir, project, learn, propose } = fixture(t);
  const { id } = propose();
  for (const name of ['one', 'two', 'three']) {
    const location = path.join(dir, name);
    fs.mkdirSync(location);
    recordEvent(location, { signal: 'delivered' });
  }
  const aggregate = () => report({ 'projects-root': dir });
  assert.equal(aggregate().acceptance_rate, null);
  recordEvent(path.join(dir, 'one'), { signal: 'accepted' });
  recordEvent(path.join(dir, 'two'), { signal: 'correction' });
  recordEvent(path.join(dir, 'two'), { signal: 'accepted' });
  recordEvent(path.join(dir, 'three'), { signal: 'scope-change' });
  assert.throws(() => learn('record', '--project', project, '--signal', 'helpful', '--lesson', id, '--persona', 'linus'), /active lesson/);
  assert.deepEqual(aggregate().outcomes, { accepted_without_correction: 1, corrected: 1, unknown: 1 });
  assert.equal(aggregate().acceptance_rate, 0.5);
  assert.deepEqual(aggregate().feedback, {});
});

test('all four live adapters require opt-in and receive fresh directories, no answer keys or permission overrides', (t) => {
  const { learn, propose } = fixture(t);
  const { id } = propose();
  const seen = new Set();
  const spy = t.mock.method(childProcess, 'spawnSync', (command, args, options) => {
    assert.equal(options.shell, undefined);
    assert.ok(!seen.has(options.cwd));
    seen.add(options.cwd);
    assert.deepEqual(fs.readdirSync(options.cwd), []);
    assert.doesNotMatch(args.join(' '), /allow-all-tools|skip-permissions|expected|A","B"/);
    assert.equal(args[args.indexOf('--model') + 1], 'example');
    const prompt = args.at(-1);
    const answer = prompt.includes('canvas') ? (prompt.includes(lesson.action) ? ['A', 'B', 'C'] : ['A']) : ['A', 'C'];
    return { status: 0, stdout: JSON.stringify(answer) };
  });
  const run = ['evaluate', '--suite', suite, '--id', id, '--model', 'example', '--harness'];
  assert.throws(() => learn(...run, 'copilot-cli'), /opt in/);
  assert.throws(() => learn(...run, 'copilot-cli', '--live', 'true', '--model', 'other'), /Duplicate/);
  assert.throws(() => learn('evaluate', '--suite', suite, '--id', id, '--model', 'auto',
    '--harness', 'claude-cli', '--live', 'true'), /opt in/);
  assert.equal(spy.mock.callCount(), 0);
  for (const [harness, command] of [
    ['copilot-cli', 'copilot'], ['codex-cli', 'codex'], ['claude-cli', 'claude'], ['antigravity-cli', 'agy'],
  ]) {
    const result = learn(...run, harness, '--live', 'true');
    assert.equal(result.lesson.evaluation.eligible, true);
    assert.deepEqual(spy.mock.calls.slice(-4).map((call) => call.arguments[0]), Array(4).fill(command));
  }
  assert.equal(seen.size, 16);
  assert.ok([...seen].every((cwd) => !fs.existsSync(cwd)));
  spy.mock.mockImplementation(() => ({ status: 0, stdout: 'not JSON' }));
  assert.throws(() => learn(...run, 'claude-cli', '--live', 'true'), /no score recorded/);
});
