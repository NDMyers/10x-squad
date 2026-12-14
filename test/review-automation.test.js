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

function message(number, overrides = {}) {
  return {
    id: String(number), chatId: '19:peer@thread.v2', messageType: 'message',
    createdDateTime: '2026-01-01T12:00:00Z', from: { user: { id: 'peer' } }, mentions: [],
    body: { contentType: 'text', content: `Please review https://github.com/example/service/pull/${number}` },
    ...overrides,
  };
}

function graphFixture(account) {
  const graph = {
    calls: [], me: { id: 'viewer', userPrincipalName: account.toUpperCase(), userType: 'Member' },
    chatType: 'oneOnOne', members: [{ userId: 'viewer' }, { userId: 'peer' }], messages: [],
    search({ from }) {
      const hits = graph.messages.slice(from, from + 1).map(({ id, chatId, channelIdentity, createdDateTime, webUrl }) => ({
        hitId: `hit-${id}`, summary: 'Please review https://github.com/example/service/pull/999',
        resource: { '@odata.type': '#microsoft.graph.chatMessage', id, chatId, channelIdentity, createdDateTime, webUrl },
      }));
      return { value: [{ hitsContainers: [{ hits, total: hits.length, moreResultsAvailable: from + hits.length < graph.messages.length }] }] };
    },
    execute(command, args) {
      assert.equal(args[0], command === 'az' ? 'rest' : 'request');
      const url = new URL(args[args.indexOf('--url') + 1]);
      assert.equal(url.origin, 'https://graph.microsoft.com');
      const route = decodeURIComponent(url.pathname);
      const method = args[args.indexOf('--method') + 1];
      graph.calls.push({ command, method, route });
      if (route === '/v1.0/search/query') {
        assert.equal(method, 'post');
        const { requests } = JSON.parse(args[args.indexOf('--body') + 1]);
        assert.equal(requests.length, 1);
        assert.deepEqual(requests[0].entityTypes, ['chatMessage']);
        graph.calls.at(-1).search = requests[0];
        return graph.search(requests[0]);
      }
      assert.equal(method, 'get');
      if (route === '/v1.0/me') return graph.me;
      if (route === '/v1.0/me/chats/19:peer@thread.v2') return { id: '19:peer@thread.v2', chatType: graph.chatType };
      if (route === '/v1.0/chats/19:peer@thread.v2/members') return { value: graph.members };
      return graph.messages.find((m) => route.endsWith(`/${m.id}`));
    },
  };
  return graph;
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
  const graph = graphFixture(setup.teams_account);
  Object.assign(setup.settings, { sources: ['github'] }, settings);
  const root = path.join(dir, 'private-state');
  const gh = { login: 'octocat', pulls: [pull(42)], reviews: [], writes: [], calls: [] };
  function api(endpoint, { pages, body } = {}) {
    gh.calls.push(endpoint);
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
    if (command === 'az' || command === 'm365') return JSON.stringify(graph.execute(command, args));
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
  function teams(action, profile, ...args) {
    return call(action, profile, setup.capabilities.teams_read, setup.teams_account, ...args);
  }
  function prepare(job, context = {}) {
    write('context.json', { ...job, complete: true, sensitive: false, tier: 'standard_clear', ...context });
    write('spec.md', 'Do not replace the stored count on empty input.');
    write('review.md', approval);
    return call('route', job.id, dir);
  }
  return { dir, root, gh, setup, graph, teams, call, write, plan, save, prepare };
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
  capabilities.teams_read = 'workiq-local-ask_work_iq';
  assert.throws(f.plan, /Work IQ ask/);
  assert.deepEqual(f.graph.calls, []);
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

test('Teams failure or unverifiable emptiness blocks both sources before scanning or claiming', (t) => {
  const f = fixture(t, { sources: ['github', 'teams'] });
  const profile = f.save();
  const before = f.call('profile', profile);
  f.gh.calls.length = 0;
  assert.throws(() => f.call('scan', profile), /Teams source/);
  assert.throws(() => f.call('scan', profile, f.write('teams.json', [])), /Expected plan/);
  assert.throws(() => f.call('scan', profile, 'graph-az', 'other@example.org'), /does not match/);
  const original = f.graph.search;
  for (const response of [
    [], { status: 'blocked', messages: [] }, { response: 'No matching Teams messages' },
    { value: [{ hitsContainers: [{ total: 0, hits: [] }] }] },
    { value: [{ hitsContainers: [{ total: 1, hits: [], moreResultsAvailable: false }] }] },
    { value: [{ hitsContainers: [{ total: 0, hits: [], moreResultsAvailable: true }] }] },
  ]) {
    f.graph.search = () => response;
    assert.throws(() => f.teams('scan', profile), /Teams search blocked/);
  }
  f.graph.search = () => { throw new Error('private account details'); };
  assert.throws(() => f.teams('scan', profile), { message: /^Teams search blocked: graph-az search read failed; check delegated sign-in and read permissions\.$/ });
  f.graph.search = original;
  assert.deepEqual(f.teams('teams-check', profile), {
    start: '2026-01-01T11:10:00.000Z', end: '2026-01-01T12:10:00.000Z', candidate_count: 0,
  });
  assert.deepEqual(f.call('profile', profile), before);
  assert.deepEqual(f.gh.calls, []);
  assert.deepEqual(fs.readdirSync(f.root), ['profile']);
  assert.deepEqual(f.teams('scan', profile).jobs.map((j) => j.number), [42]);
});

test('a matching email on a guest account does not prove the Teams directory, even when the CLI is signed in', (t) => {
  const f = fixture(t, { sources: ['github', 'teams'] });
  const profile = f.save();
  f.gh.calls.length = 0;
  f.graph.calls.length = 0;
  f.graph.me = {
    id: 'guest', mail: f.setup.teams_account, userType: 'Guest',
    userPrincipalName: 'reviewer_example.org#EXT#@external.onmicrosoft.com',
  };
  assert.throws(() => f.teams('teams-check', profile), /guest identity/);
  assert.deepEqual(f.graph.calls.map((call) => call.route), ['/v1.0/me']);
  assert.deepEqual(f.gh.calls, []);
  assert.deepEqual(fs.readdirSync(f.root), ['profile']);
});

test('missing source evidence, mismatched participants and edits cannot become an empty or approved poll', (t) => {
  const f = fixture(t, { sources: ['teams', 'github'] });
  const profile = f.save();
  f.gh.calls.length = 0;
  const scan = (...args) => f.teams('scan', profile, ...args);
  for (const [fields, reason] of [
    [{ from: {} }, /sender attribution/],
    [{ createdDateTime: 'just now' }, /timestamp/],
    [{ mentions: [{ mentioned: { user: { displayName: 'viewer' } } }] }, /mention attribution/],
    [{ webUrl: 'https://teams.microsoft.com/l/message/19:other@thread.v2/42' }, /permalink/],
    [{ body: undefined, summary: 'See PR 42' }, /body unavailable/],
  ]) {
    f.graph.messages = [message(42, fields)];
    assert.throws(() => scan(), reason);
  }
  f.graph.messages = [message(42)];
  const { candidates } = scan();
  const file = f.write('decisions.json', { [candidates[0].id]: true });
  f.graph.messages[0].body.content = 'No review needed https://github.com/example/service/pull/42';
  assert.throws(() => scan(file), /evidence changed/);
  f.graph.members[0].userId = 'other';
  assert.throws(() => scan(), /DM participants/);
  assert.deepEqual(f.gh.calls, []);
  assert.deepEqual(fs.readdirSync(f.root), ['profile']);
});

test('a direct personal mention is required outside DMs, and the signed-in identity must stay fixed', (t) => {
  const f = fixture(t, { sources: ['teams'] });
  const profile = f.save();
  f.graph.chatType = 'group';
  f.graph.messages = [
    message(42), message(43, { mentions: [{ mentioned: { user: { id: 'other' } } }] }),
    message(44, { mentions: [{ mentioned: { user: { id: 'viewer' } } }] }),
  ];
  const result = f.teams('scan', profile);
  assert.equal(result.status, 'classify');
  assert.deepEqual(result.candidates.map((c) => c.key), ['example/service#44']);
  const original = f.graph.search;
  f.graph.search = (query) => {
    f.graph.me = { ...f.graph.me, id: 'switched-account' };
    return original(query);
  };
  assert.throws(() => f.teams('scan', profile), /changed during search/);
  assert.deepEqual(fs.readdirSync(f.root), ['profile']);
});

test('scans both sources once per head, respects the cap and ignores unrelated Teams and GitHub activity', (t) => {
  const f = fixture(t, { sources: ['github', 'teams'], max_reviews: 1 });
  const profile = f.save();
  const other = { requested_reviewers: [] };
  f.gh.pulls.push(pull(43, other), pull(44, other), pull(45, { draft: true }),
    pull(46, { user: { login: 'OCTOCAT' } }), pull(47, { state: 'closed' }));
  f.graph.messages = [
    message(42), message(43, { body: { contentType: 'html', content: 'Review <a href="https://github.com/Example/Service/pull/43/files#diff-1">this</a>?' } }),
    message(44, { body: { contentType: 'text', content: 'FYI https://github.com/example/service/pull/44' } }),
    message(45, { createdDateTime: '2025-12-31T23:00:00Z' }), message(46, { from: { user: { id: 'viewer' } } }),
    message(47, { body: { contentType: 'text', content: 'https://github.com.example.net/example/service/pull/44' } }),
    message(48, { body: { contentType: 'text', content: 'https://github.com/elsewhere/service/pull/44' } }),
    message(49, { body: { contentType: 'html', content: '<a href="https://example.org/">https://github.com/example/service/pull/44</a>' } }),
  ];
  const { candidates } = f.teams('scan', profile);
  assert.deepEqual(candidates.map((c) => c.key), ['example/service#42', 'example/service#43', 'example/service#44']);
  assert.deepEqual(candidates[0], {
    id: candidates[0].id, key: 'example/service#42', kind: 'dm', sender: 'peer', recipient: 'viewer',
    message: 'https://teams.microsoft.com/l/message/19%3Apeer%40thread.v2/42?context=%7B%22contextType%22%3A%22chat%22%7D',
    sent_at: '2026-01-01T12:00:00Z', pr: 'https://github.com/example/service/pull/42', body: message(42).body,
  });
  const decisions = f.write('decisions.json', Object.fromEntries(candidates.map((c) => [c.id, !c.body.content.startsWith('FYI')])));
  const first = f.teams('scan', profile, decisions);
  assert.equal(first.deferred, 1);
  assert.deepEqual(first.jobs.map((j) => j.number), [42]);
  const second = f.teams('scan', profile, decisions);
  assert.deepEqual(second.jobs.map((j) => j.number), [43]);
  assert.deepEqual(f.teams('scan', profile, decisions).jobs, []);
  for (const pr of f.gh.pulls) pr.head.sha = 'c'.repeat(40);
  const next = f.teams('scan', profile, decisions);
  assert.deepEqual(next.jobs.map((j) => j.number), [42]);
  assert.equal(next.deferred, 0, 'an old Teams message is not a request on every subsequent push');
});

test('human mode keeps the proposal private and binds confirmation to the exact review and live PR', (t) => {
  const f = fixture(t);
  const profile = f.save();
  assert.throws(() => f.teams('teams-check', profile), /Teams source/);
  const [job] = f.call('scan', profile).jobs;
  assert.deepEqual(f.graph.calls, []);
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
  f.setup.capabilities.teams_read = 'graph-m365';
  f.gh.pulls = [pull(41), pull(42, { requested_reviewers: [] })];
  const profile = f.save();
  f.graph.calls.length = 0;
  const channel = { chatId: null, channelIdentity: { teamId: 'eng', channelId: '19:eng@thread.tacv2' } };
  f.graph.messages = [
    message(41, { ...channel, webUrl: 'https://teams.microsoft.com/l/message/19:eng@thread.tacv2/41',
      mentions: [{ mentioned: { conversation: { id: 'viewer' } } }] }),
    message(42, { ...channel, webUrl: 'https://teams.microsoft.com/l/message/19:eng@thread.tacv2/42?parentMessageId=12',
      replyToId: '12', mentions: [{ mentioned: { user: { id: 'viewer' } } }] }),
  ];
  const { candidates } = f.teams('scan', profile);
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].kind, 'mention');
  assert.equal(candidates[0].pr, 'https://github.com/example/service/pull/42');
  assert.ok(f.graph.calls.every(({ command }) => command === 'm365'));
  assert.ok(f.graph.calls.some(({ route }) => route === '/v1.0/teams/eng/channels/19:eng@thread.tacv2/messages/12/replies/42'));
  const searches = f.graph.calls.filter((c) => c.search).map((c) => c.search);
  assert.deepEqual(searches.map((s) => s.from), [0, 1]);
  assert.match(searches[0].query.queryString, /to:"reviewer@example.org".*IsMentioned:true.*sent>=2026-01-01T11:10.*sent<=2026-01-01T12:10/);
  const { jobs } = f.teams('scan', profile, f.write('decisions.json', { [candidates[0].id]: true }));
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
