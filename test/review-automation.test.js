'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { installTenXSquad } = require('../lib/installer');

const now = Date.parse('2026-01-01T12:10:00Z');
const approval = `## Product Check
NOT_RUN - diff only
## Verdict: APPROVE
## Findings
None.
## Summary
The new branch preserves the empty result.`;
const changes = `## Verdict: REQUEST_CHANGES
## Findings
1. **[MAJOR]** (DETERMINISTIC_BUG) - \`src/count.js:12\`
   Empty input overwrites the stored count.
   Proof: \`sync.js:5\` passes an empty array, replacing 10 with 0.
## Summary
Preserve the previous value on empty input.`;

function pull(number, overrides = {}) {
  return {
    number, state: 'open', draft: false, user: { login: 'author' },
    requested_reviewers: [{ login: 'Octocat' }],
    head: { sha: 'a'.repeat(40) }, base: { sha: 'b'.repeat(40), repo: { full_name: 'Example/Service' } },
    ...overrides,
  };
}

function fixture(t, settings = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'squad-reviews-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  installTenXSquad({ directory: dir, harness: 'copilot' });
  const { run } = require(path.join(dir, '.10x-squad', 'runtime', 'review-automation.js'));
  const skill = path.join(dir, '.github', 'skills', '10x-squad-configure-review-automation');
  function example(file) {
    const text = fs.readFileSync(path.join(skill, file), 'utf8');
    return JSON.parse(text.match(/```json\r?\n([\s\S]*?)\r?\n\s*```/)[1]);
  }
  const setup = example('SKILL.md');
  const search = example('references/run.md');
  const [ping] = search.requests;
  Object.assign(setup.settings, { sources: ['github'] }, settings);
  const root = path.join(dir, 'private-state');
  const gh = { login: 'octocat', pulls: [pull(42)], reviews: [], writes: [] };
  function api(endpoint, { pages, body } = {}) {
    if (endpoint === 'user') return { login: gh.login };
    if (endpoint === 'repos/example/service') return { full_name: 'Example/Service' };
    if (endpoint === 'repos/example/service/pulls?state=open&per_page=100' && pages) return gh.pulls;
    const pr = gh.pulls.find((item) => endpoint.split('/')[4] === String(item.number));
    assert.ok(pr, `unexpected endpoint ${endpoint}`);
    if (endpoint.endsWith('/reviews?per_page=100') && pages) return gh.reviews;
    if (endpoint.endsWith(`/${pr.number}`)) return pr;
    assert.equal(endpoint, `repos/example/service/pulls/${pr.number}/reviews`);
    gh.writes.push(body);
    if (gh.loseResponse) throw new Error('Connection interrupted');
    return {
      user: { login: 'Octocat' }, commit_id: body.commit_id,
      state: body.event === 'APPROVE' ? 'APPROVED' : 'CHANGES_REQUESTED',
      html_url: `https://github.com/example/service/pull/${pr.number}#pullrequestreview-7`,
    };
  }
  function execute(command, args, { input }) {
    assert.equal(command, 'gh');
    assert.deepEqual(args.slice(0, 3), ['api', '--hostname', 'github.com']);
    const endpoint = args[3];
    if (args.includes('POST')) {
      assert.deepEqual(args.slice(4), ['--method', 'POST', '--input', '-']);
      return JSON.stringify(api(endpoint, { body: JSON.parse(input) }));
    }
    const pages = endpoint.includes('per_page=');
    assert.deepEqual(args.slice(4), pages ? ['--paginate', '--slurp'] : []);
    const response = api(endpoint, { pages });
    return JSON.stringify(pages ? [response.slice(0, 1), response.slice(1)] : response);
  }
  function write(name, data) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
    return file;
  }
  const call = (...args) => run(args, { execute, root, now });
  const plan = () => call('plan', write('setup.json', setup));
  function save() {
    const { id } = plan();
    return call('save', path.join(dir, 'setup.json'), id).id;
  }
  function prepare(job, context = {}) {
    write('context.json', { ...job, complete: true, sensitive: false, tier: 'standard_clear', ...context });
    write('spec.md', 'Do not replace the stored count on empty input.');
    write('review.md', approval);
    return call('route', job.id, dir);
  }
  return { dir, root, gh, setup, search, ping, call, write, plan, save, prepare };
}

test('no profile is saved without native capabilities, explicit scope and an unchanged preview', (t) => {
  const f = fixture(t);
  const { settings, capabilities } = f.setup;
  delete capabilities.schedule;
  assert.throws(f.plan, /schedule/);
  capabilities.schedule = 'save_workflow';
  settings.sources = ['github', 'teams'];
  delete capabilities.teams_read;
  assert.throws(f.plan, /teams_read/);
  settings.sources = ['email'];
  assert.throws(f.plan, /Only github and teams/);
  settings.sources = ['github'];
  settings.repositories = ['example/*'];
  assert.throws(f.plan, /owner\/repo/);
  settings.repositories = ['example/service'];
  const preview = f.plan();
  settings.auto_submit = ['APPROVE'];
  assert.throws(f.plan, /review_write/);
  capabilities.review_write = 'authorized reviews';
  assert.throws(() => f.call('save', f.write('setup.json', f.setup), preview.id), /changed since preview/);
  assert.equal(fs.existsSync(f.root), false);
  assert.deepEqual(f.gh.writes, []);
});

test('unavailable Work IQ never suppresses a direct GitHub request or authorizes a Teams-only PR', (t) => {
  const f = fixture(t, { sources: ['github', 'teams'] });
  const profile = f.save();
  const original = f.call('profile', profile);
  const inputs = [
    undefined, f.write('empty.json', []), f.write('blocked.json', { status: 'blocked', requests: [f.ping] }),
    f.write('broken.json', '{'), path.join(f.dir, 'missing.json'),
  ];
  for (const [index, file] of inputs.entries()) {
    f.gh.pulls = [pull(42, { requested_reviewers: [] }), pull(43 + index)];
    const result = file ? f.call('scan', profile, file) : f.call('scan', profile);
    assert.equal(result.teams.status, 'unavailable');
    assert.ok(result.teams.reason);
    assert.deepEqual(result.jobs.map((j) => [j.number, j.direct]), [[43 + index, true]]);
  }
  assert.deepEqual(f.call('profile', profile), original);
  assert.equal(fs.existsSync(path.join(f.root, 'ping')), false);
  assert.deepEqual(f.gh.writes, []);
});

test('a Teams-only job distinguishes a blocked search from a limited or normal result and never falls back to GitHub requests', (t) => {
  const f = fixture(t, { sources: ['teams'] });
  const profile = f.save();
  assert.throws(() => f.call('scan', profile), /Teams-only poll blocked/);
  for (const status of ['partial', 'searched']) {
    const result = f.call('scan', profile, f.write('teams.json', { status, requests: [] }));
    assert.equal(result.teams.status, status);
    assert.deepEqual(result.jobs, []);
  }
  assert.deepEqual(fs.readdirSync(f.root), ['profile']);
});

test('scans both sources once per head, respects the cap and ignores unrelated Teams and GitHub activity', (t) => {
  const f = fixture(t, { sources: ['github', 'teams'], max_reviews: 1 });
  const profile = f.save();
  const other = { requested_reviewers: [] };
  f.gh.pulls.push(pull(43, other), pull(44, other), pull(45, { draft: true }),
    pull(46, { user: { login: 'OCTOCAT' } }), pull(47, { state: 'closed' }));
  const extra = { ...f.ping, kind: 'dm', pr: 'https://github.com/Example/Service/pull/43/files#diff-1' };
  const unrelated = { ...f.ping, pr: 'https://github.com/example/service/pull/44' };
  const signals = f.write('teams.json', { status: 'searched', requests: [
    f.ping, extra, null, { ...unrelated, sent_at: '2025-12-31T23:00:00Z' },
    { ...unrelated, sent_at: '2026-01-01T12:00:00' }, { ...unrelated, inbound: false },
    { ...unrelated, message: 'https://example.com/l/message/thread/id' },
    { ...unrelated, kind: 'channel' }, { ...unrelated, review_requested: false },
    { ...unrelated, pr: 'https://github.com.example.net/example/service/pull/44' },
    { ...unrelated, pr: 'https://github.com/elsewhere/service/pull/44' },
  ] });
  const first = f.call('scan', profile, signals);
  assert.deepEqual(first.teams, { status: 'partial', skipped: 9 });
  assert.equal(first.deferred, 1);
  assert.deepEqual(first.jobs.map((j) => j.number), [42]);
  const second = f.call('scan', profile, signals);
  assert.deepEqual(second.jobs.map((j) => j.number), [43]);
  assert.deepEqual(f.call('scan', profile, signals).jobs, []);
  for (const pr of f.gh.pulls) pr.head.sha = 'c'.repeat(40);
  const next = f.call('scan', profile, signals);
  assert.deepEqual(next.jobs.map((j) => j.number), [42]);
  assert.equal(next.deferred, 0, 'an old Teams message is not a request on every subsequent push');
});

test('human mode keeps the proposal private and binds confirmation to the exact review and live PR', (t) => {
  const f = fixture(t);
  const profile = f.save();
  assert.throws(() => f.call('scan', profile, f.write('teams.json', f.search)), /only when Teams is enabled/);
  const [job] = f.call('scan', profile).jobs;
  assert.deepEqual(f.prepare(job), [{ persona: 'cobalt' }]);
  const result = f.call('finish', job.id, f.dir);
  assert.equal(result.status, 'awaiting_confirmation');
  assert.deepEqual(f.gh.writes, []);
  const { fingerprint, body } = f.call('show', job.id);
  assert.equal(result.fingerprint, undefined);
  assert.throws(() => f.call('submit', job.id, 'yes'), /confirmation/);
  const confirm = () => f.call('submit', job.id, fingerprint);
  const pr = f.gh.pulls[0];
  f.gh.login = 'other';
  assert.throws(confirm, /account changed/);
  f.gh.login = 'octocat';
  pr.requested_reviewers = [];
  assert.throws(confirm, /request changed/);
  pr.requested_reviewers = [{ login: 'octocat' }];
  pr.head.sha = 'c'.repeat(40);
  assert.throws(confirm, /PR or review request changed/);
  pr.head.sha = job.head;
  f.gh.reviews = [{ user: { login: 'octocat' }, state: 'PENDING' }];
  assert.throws(confirm, /pending review/);
  f.gh.reviews = [];
  assert.deepEqual(f.gh.writes, []);
  assert.equal(confirm().state, 'APPROVED');
  assert.deepEqual(f.gh.writes, [{ commit_id: job.head, event: 'APPROVE', body: body.body }]);
  assert.throws(confirm, /already attempted/);
  assert.equal(f.gh.writes.length, 1);
});

test('a Teams-only automation can approve a linked PR without a GitHub reviewer assignment', (t) => {
  const f = fixture(t, { sources: ['teams'], auto_submit: ['APPROVE'] });
  f.setup.capabilities.review_write = 'authorized reviews';
  f.gh.pulls = [pull(41), pull(42, { requested_reviewers: [] })];
  const profile = f.save();
  const { jobs, teams } = f.call('scan', profile, f.write('teams.json', { ...f.search, status: 'partial' }));
  assert.equal(teams.status, 'partial');
  assert.deepEqual(jobs.map((job) => job.number), [42]);
  const [job] = jobs;
  f.prepare(job);
  assert.throws(() => f.call('finish', job.id, f.dir, '--dry-run'), /Expected plan/);
  assert.deepEqual(f.gh.writes, []);
  const receipt = f.call('finish', job.id, f.dir);
  assert.equal(receipt.state, 'APPROVED');
  assert.match(receipt.url, /pull\/42#/);
  assert.deepEqual(f.call('show', job.id), receipt);
  assert.equal(f.gh.writes[0].commit_id, job.head);
  assert.equal(f.gh.writes[0].event, 'APPROVE');
});

test('review-only models require exact live IDs and dual review before an automatic change request', (t) => {
  const f = fixture(t, { auto_submit: ['REQUEST_CHANGES'], routing: { cobalt: 'model-one', sentinel: 'auto' } });
  Object.assign(f.setup.capabilities, { review_write: 'authorized reviews', select_model: 'task.model' });
  f.setup.catalog = {
    harness: 'copilot-cli', source: 'harness', checked_at: new Date(now).toISOString(),
    models: ['model-one', 'model-two', 'auto'],
  };
  assert.throws(f.plan, /exact Cobalt/);
  f.setup.settings.routing.sentinel = 'model-two';
  const [job] = f.call('scan', f.save()).jobs;
  assert.deepEqual(f.prepare(job, { sensitive: true }), [
    { persona: 'cobalt', model: 'model-one' }, { persona: 'sentinel', model: 'model-two' },
  ]);
  const finish = () => f.call('finish', job.id, f.dir);
  assert.throws(finish, /sentinel-review\.md/);
  f.write('sentinel-review.md', changes.replace('DETERMINISTIC_BUG', 'AC99'));
  assert.throws(finish, /1 demoted/);
  f.write('sentinel-review.md', changes.replace('REQUEST_CHANGES', 'SPEC_DISPUTE'));
  assert.throws(finish, /SPEC_DISPUTE/);
  assert.deepEqual(f.gh.writes, []);
  f.write('sentinel-review.md', changes);
  assert.equal(finish().state, 'CHANGES_REQUESTED');
  assert.equal(f.gh.writes.length, 1);
  assert.equal(f.gh.writes[0].event, 'REQUEST_CHANGES');
  assert.match(f.gh.writes[0].body, /Empty input overwrites/);
});

test('squad routing follows the trusted workspace without modifying its profile or authorizing other verdicts', (t) => {
  const f = fixture(t, { routing: 'squad', auto_submit: ['REQUEST_CHANGES'] });
  const original = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = f.dir;
  t.after(() => {
    if (original === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = original;
  });
  f.setup.settings.routing_root = f.dir;
  Object.assign(f.setup.capabilities, { review_write: 'authorized reviews', select_model: 'task.model' });
  const { TIER_KEYS, PERSONA_KEYS } = require('../assets/skills/10x-squad-configure-tiers/scripts/routing-constants');
  const assignments = Object.fromEntries(PERSONA_KEYS.map((name) =>
    [name, Object.fromEntries(TIER_KEYS.map((tier) => [tier, `${name}-${tier}`]))]));
  const config = { schema_version: 3, updated_at: new Date(now).toISOString(), harnesses: { 'copilot-cli': { assignments } } };
  const file = f.write('.10x-squad/model-routing.json', config);
  const [job] = f.call('scan', f.save()).jobs;
  const routes = f.prepare(job, { tier: 'complex' });
  assert.deepEqual(routes.map((r) => r.model), ['cobalt-complex', 'sentinel-complex']);
  f.write('sentinel-review.md', approval);
  assert.equal(f.call('finish', job.id, f.dir).status, 'awaiting_confirmation');
  assert.deepEqual(f.gh.writes, []);
  assert.equal(fs.readFileSync(file, 'utf8'), JSON.stringify(config));
});

test('automatic approval fails closed on partial evidence and never retries an uncertain POST', (t) => {
  const f = fixture(t, { auto_submit: ['APPROVE'] });
  f.setup.capabilities.review_write = 'authorized reviews';
  const profile = f.save();
  const [job] = f.call('scan', profile).jobs;
  assert.throws(() => f.prepare(job, { complete: false }), /Incomplete/);
  f.prepare(job);
  const finish = () => f.call('finish', job.id, f.dir);
  f.write('review.md', approval.replace('APPROVE', 'REQUEST_CHANGES'));
  assert.throws(finish, /inconsistent/);
  assert.deepEqual(f.gh.writes, []);
  f.write('review.md', approval);
  f.gh.loseResponse = true;
  assert.throws(finish, /interrupted/);
  const saved = f.call('show', job.id);
  assert.equal(saved.status, 'unconfirmed');
  assert.deepEqual(f.call('scan', profile).jobs, []);
  assert.throws(() => f.call('submit', job.id, saved.fingerprint), /already attempted/);
  assert.equal(f.gh.writes.length, 1);
  assert.equal(f.gh.writes[0].event, 'APPROVE');
});
