#!/usr/bin/env node
'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { hasSensitiveSurface } = require('./context-packet');
const { digestText, extractSection, withoutFencedBlocks } = require('./handoff-validator');
const { loadModelTierConfig, resolvePersonaProfile } = require('./model-resolver');
const { TIER_KEYS } = require('./project-state');
const { validateReview } = require('./review-validator');

const REVIEWERS = ['cobalt', 'sentinel'];
const EVENTS = { APPROVE: 'APPROVED', REQUEST_CHANGES: 'CHANGES_REQUESTED' };
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const TEAMS_MESSAGE = /^https:\/\/teams\.microsoft\.com\/l\/message\/[^/?#\s]+\/[^/?#\s]+(?:[?#]\S*)?$/i;
const PR_LINK = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/pull\/([1-9]\d*)(?:\/(?:files|commits|checks))?\/?(?:[?#]\S*)?$/i;
const ZONED_TIMESTAMP = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/;
const hash = (value) => digestText(JSON.stringify(value));
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function github(execute, endpoint, { pages = false, body } = {}) {
  const args = ['api', '--hostname', 'github.com', endpoint];
  if (pages) args.push('--paginate', '--slurp');
  if (body) args.push('--method', 'POST', '--input', '-');
  const result = JSON.parse(execute('gh', args, {
    encoding: 'utf8', input: JSON.stringify(body), timeout: 60000, maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, GH_PROMPT_DISABLED: '1' },
  }));
  return pages ? result.flat() : result;
}

function checkIdentity(api, policy) {
  check(api('user').login?.toLowerCase() === policy.reviewer, 'GitHub account changed; check the signed-in reviewer.');
}

function resolver(harness) {
  // Load code only from the trusted installation, never from the PR being reviewed.
  const loaded = loadModelTierConfig({ workspaceRoot: path.resolve(__dirname, '../..'), harness });
  check(loaded.ok, loaded.message);
  return loaded;
}

function routes(policy, tier, reviewers) {
  const { harness, routing } = policy;
  check(TIER_KEYS.includes(tier), 'Expected a canonical squad work tier.');
  if (routing === 'native') return reviewers.map((persona) => ({ persona }));
  if (routing !== 'squad') return reviewers.map((persona) => ({ persona, model: routing[persona] }));
  const { config } = resolver(harness);
  return reviewers.map((persona) => {
    const result = resolvePersonaProfile({ config, workspaceRoot: policy.routing_root, harness, tier, persona });
    check(result.ok, result.errors?.join('; '));
    return result.profile;
  });
}

function plan({ settings, capabilities, catalog }, api) {
  check(settings && typeof settings === 'object', 'Expected review automation settings.');
  const { harness, reviewer, repositories, sources, teams_minutes, max_reviews, auto_submit = [], routing } = settings;
  check(typeof harness === 'string' && /^[a-z][a-z0-9-]+$/.test(harness), 'Identify the actual dispatch surface.');
  check(typeof reviewer === 'string' && /^[\w-]+$/.test(reviewer), 'Expected a GitHub login.');
  check(Array.isArray(repositories) && repositories.length && repositories.every((repo) =>
    typeof repo === 'string' && /^[\w-]+\/[\w.-]+$/.test(repo) && !/\/\.\.?$/.test(repo)), 'List exact owner/repo targets.');
  check(Array.isArray(sources) && sources.length && sources.every((s) => ['github', 'teams'].includes(s)),
    'Only github and teams are supported sources.');
  check(Number.isSafeInteger(max_reviews) && max_reviews > 0, 'Set a positive max_reviews per run.');
  check(Array.isArray(auto_submit) && auto_submit.every((event) => typeof event === 'string' && Object.hasOwn(EVENTS, event)),
    'auto_submit must list only explicitly authorized review events.');
  check(routing === 'native' || routing === 'squad' || (routing && typeof routing === 'object' && !Array.isArray(routing)),
    'Choose native, squad or review-only routing.');
  const required = ['schedule', 'manage', 'private_results', 'dispatch'];
  if (sources.includes('teams')) {
    required.push('teams_read');
    check(Number.isSafeInteger(teams_minutes) && teams_minutes > 0, 'Set a positive Teams lookback in minutes.');
  }
  if (auto_submit.length) required.push('review_write');
  if (routing !== 'native') required.push('select_model');
  for (const name of required) {
    check(typeof capabilities?.[name] === 'string' && capabilities[name].trim(), `Missing native capability: ${name}`);
  }

  const policy = {
    harness, reviewer: reviewer.toLowerCase(), repositories: [...new Set(repositories.map((r) => r.toLowerCase()))],
    sources, max_reviews, auto_submit, routing,
  };
  if (sources.includes('teams')) policy.teams_minutes = teams_minutes;
  if (routing === 'squad') {
    check(typeof settings.routing_root === 'string' && path.isAbsolute(settings.routing_root),
      'Specify the absolute path to the trusted routing workspace.');
    policy.routing_root = fs.realpathSync(settings.routing_root);
    check(fs.statSync(policy.routing_root).isDirectory(), 'Routing workspace must be a directory.');
  } else if (routing !== 'native') {
    const { prepareCatalog } = require(path.join(path.dirname(resolver(harness).path), 'model-id-resolver.js'));
    const { models } = prepareCatalog(catalog, harness);
    check(Object.keys(routing).length === REVIEWERS.length &&
      REVIEWERS.every((r) => models.includes(routing[r])), 'Choose exact Cobalt and Sentinel models from the live catalog.');
  }
  const profiles = routing === 'squad'
    ? Object.fromEntries(TIER_KEYS.map((tier) => [tier, routes(policy, tier, REVIEWERS)]))
    : routes(policy, 'standard_clear', REVIEWERS);
  checkIdentity(api, policy);
  for (const repo of policy.repositories) {
    const info = api(`repos/${repo}`);
    check(info.full_name?.toLowerCase() === repo && !info.archived, `Unavailable or renamed repository: ${repo}`);
  }
  return { id: hash(policy), policy, profiles };
}

// Each stage is write-once. In particular, a lost POST response must not make the next poll send again.
function records(root) {
  check(path.isAbsolute(root), 'Review state must be outside disposable worktrees. Use an absolute XDG_STATE_HOME.');
  function file(stage, id) {
    check(typeof id === 'string' && /^[a-f0-9]{64}$/.test(id), 'Invalid review or profile ID.');
    return path.join(root, stage, `${id}.json`);
  }
  return {
    has: (stage, id) => fs.existsSync(file(stage, id)),
    get: (stage, id) => readJson(file(stage, id)),
    add(stage, id, data) {
      const target = file(stage, id);
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      try {
        fs.writeFileSync(target, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
        return true;
      } catch (error) {
        if (error.code === 'EEXIST') return false;
        throw error;
      }
    },
  };
}

function teamsRequestKey(signal, policy, now) {
  if (!['dm', 'mention'].includes(signal?.kind) || signal.inbound !== true || signal.review_requested !== true) return null;
  const { message, sent_at, pr } = signal;
  if (typeof message !== 'string' || !TEAMS_MESSAGE.test(message)) return null;
  if (typeof sent_at !== 'string' || !ZONED_TIMESTAMP.test(sent_at)) return null;
  const age = now - Date.parse(sent_at);
  if (!Number.isFinite(age) || age < 0 || age > policy.teams_minutes * 60000) return null;
  const match = typeof pr === 'string' && PR_LINK.exec(pr);
  if (!match || !policy.repositories.includes(match[1].toLowerCase()) || !Number.isSafeInteger(Number(match[2]))) return null;
  return `${match[1].toLowerCase()}#${match[2]}`;
}

function teamsRequests(file, policy, store, now) {
  const requests = new Map();
  const unavailable = (reason) => ({ requests, report: { status: 'unavailable', reason } });
  if (!file) return unavailable('No usable Work IQ search results supplied.');

  let search;
  try {
    search = readJson(file);
  } catch (error) {
    if (error instanceof SyntaxError) return unavailable('Invalid Teams input JSON.');
    if (error.syscall) return unavailable(`Cannot read Teams input (${error.code}).`);
    throw error;
  }
  if (!['searched', 'partial'].includes(search?.status) || !Array.isArray(search.requests)) {
    return unavailable('Missing or unsuccessful Work IQ search status or request list.');
  }

  let skipped = 0;
  for (const signal of search.requests) {
    const key = teamsRequestKey(signal, policy, now);
    if (!key) {
      skipped++;
      continue;
    }
    const id = hash([policy.reviewer, key, signal.message.split(/[?#]/)[0]]);
    if (store.has('ping', id)) continue;
    if (!requests.has(key)) requests.set(key, []);
    requests.get(key).push(id);
  }
  return { requests, report: { status: skipped ? 'partial' : search.status, skipped } };
}

function requested(pr, reviewer) {
  return pr.requested_reviewers?.some((user) => user.login?.toLowerCase() === reviewer) === true;
}

function eligible(pr, repo, reviewer) {
  return pr.state === 'open' && pr.draft === false && pr.user?.login && pr.user.login.toLowerCase() !== reviewer &&
    pr.base?.repo?.full_name?.toLowerCase() === repo && Number.isSafeInteger(pr.number) && pr.number > 0 &&
    SHA.test(pr.head?.sha) && SHA.test(pr.base.sha);
}

function alreadyReviewed(api, endpoint, reviewer, head) {
  const reviews = api(`${endpoint}/reviews?per_page=100`, { pages: true });
  return reviews.some((r) => r.user?.login?.toLowerCase() === reviewer &&
    (r.state === 'PENDING' || r.commit_id === head));
}

function scan(profile, policy, teamsFile, { api, store, now }) {
  const watchGitHub = policy.sources.includes('github');
  const watchTeams = policy.sources.includes('teams');
  check(teamsFile === undefined || (watchTeams && teamsFile && !teamsFile.startsWith('-')),
    'Supply a Teams results file only when Teams is enabled.');
  const { requests: pings, report } = watchTeams ? teamsRequests(teamsFile, policy, store, now) : { requests: new Map() };
  if (!watchGitHub && report.status === 'unavailable') throw new Error(`Teams-only poll blocked: ${report.reason}`);
  checkIdentity(api, policy);
  const candidates = [];
  let deferred = 0;
  for (const repo of policy.repositories) {
    if (!watchGitHub && ![...pings.keys()].some((key) => key.startsWith(`${repo}#`))) continue;
    const pulls = api(`repos/${repo}/pulls?state=open&per_page=100`, { pages: true });
    for (const pr of pulls) {
      if (!eligible(pr, repo, policy.reviewer)) continue;
      const direct = watchGitHub && requested(pr, policy.reviewer);
      const messages = pings.get(`${repo}#${pr.number}`) || [];
      if (!direct && !messages.length) continue;
      const head = pr.head.sha;
      const id = hash([policy.reviewer, repo, pr.number, head]);
      const claimed = store.has('claim', id);
      if (!claimed && candidates.length >= policy.max_reviews) {
        deferred++;
        continue;
      }
      if (claimed || alreadyReviewed(api, `repos/${repo}/pulls/${pr.number}`, policy.reviewer, head)) {
        for (const message of messages) store.add('ping', message, id);
        continue;
      }
      candidates.push({ id, profile, repo, number: pr.number, head, base: pr.base.sha, direct, messages });
    }
  }
  const jobs = [];
  for (const { messages, ...job } of candidates) {
    if (!store.add('claim', job.id, job)) continue;
    for (const message of messages) store.add('ping', message, job.id);
    jobs.push(job);
  }
  return { jobs, deferred, ...(report && { teams: report }) };
}

function reviewPacket(job, dir) {
  const context = readJson(path.join(dir, 'context.json'));
  const spec = fs.readFileSync(path.join(dir, 'spec.md'), 'utf8');
  check(context.id === job.id && context.head === job.head && context.base === job.base &&
    context.complete === true && typeof context.sensitive === 'boolean' && spec.trim(), 'Incomplete or mismatched PR evidence.');
  const dual = context.tier === 'complex' || context.sensitive || hasSensitiveSurface(spec);
  return { spec, tier: context.tier, reviewers: dual ? REVIEWERS : ['cobalt'] };
}

function proposal(job, packet, dir) {
  const review = fs.readFileSync(path.join(dir, 'review.md'), 'utf8');
  const sentinelReview = packet.reviewers.includes('sentinel')
    ? fs.readFileSync(path.join(dir, 'sentinel-review.md'), 'utf8') : undefined;
  const gate = validateReview({ spec: packet.spec, review, sentinelReview });
  const event = gate.effective_verdict;
  check(gate.ok && Object.hasOwn(EVENTS, event) && gate.counts.demoted === 0,
    `Review needs human attention: ${event}; ${gate.counts.demoted} demoted; ${JSON.stringify(gate.errors)}`);
  const sections = [`10x Squad diff review of \`${job.head}\` (product not run).`];
  for (const persona of packet.reviewers) {
    const text = persona === 'cobalt' ? review : sentinelReview;
    const summary = extractSection(text, 'Summary').trim();
    const findings = extractSection(text, 'Findings').trim();
    const blocking = gate.verified_findings.filter((finding) => finding.source === persona);
    const advisory = gate.advisory_findings.filter((finding) => finding.source === persona);
    check((withoutFencedBlocks(text).match(/^##\s+Verdict:/gm) || []).length === 1 && summary &&
      (blocking.length + advisory.length || /^none\.?$/i.test(findings)) &&
      blocking.every((finding) => finding.stated_proof) &&
      gate.stated_verdicts[persona] === (blocking.length ? 'REQUEST_CHANGES' : 'APPROVE'),
      `Incomplete or inconsistent ${persona} review; do not post.`);
    sections.push(`**${persona === 'cobalt' ? 'Cobalt' : 'Sentinel'}:** ${summary}`);
    if (blocking.length + advisory.length) sections.push(findings);
  }
  check(event === 'APPROVE' || gate.verified_findings.length, 'No verified blocker for a change request.');
  check(gate.product_check?.status === 'NOT_RUN' && !gate.product_check.not_graded.length,
    'Diff-only review cannot certify product criteria; escalate to a human.');
  return { commit_id: job.head, event, body: sections.join('\n\n') };
}

function publish(job, policy, body, { api, store }) {
  check(body.commit_id === job.head && Object.hasOwn(EVENTS, body.event) && body.body?.trim(),
    'Invalid or outdated review proposal.');
  const endpoint = `repos/${job.repo}/pulls/${job.number}`;
  checkIdentity(api, policy);
  check(!alreadyReviewed(api, endpoint, policy.reviewer, job.head), 'Existing or pending review; not submitting.');
  const pr = api(endpoint);
  check(eligible(pr, job.repo, policy.reviewer) && pr.number === job.number && pr.head.sha === job.head &&
    pr.base.sha === job.base && (!job.direct || requested(pr, policy.reviewer)), 'PR or review request changed; not submitting.');
  check(store.add('sending', job.id, hash(body)), 'Submission already attempted. Check GitHub; do not retry.');
  const result = api(`${endpoint}/reviews`, { body });
  check(result.commit_id === job.head && result.user?.login?.toLowerCase() === policy.reviewer &&
    result.state === EVENTS[body.event] && result.html_url, 'Unconfirmed review. Check GitHub; do not retry.');
  const receipt = { state: result.state, url: result.html_url };
  store.add('posted', job.id, receipt);
  return receipt;
}

function run(args, { execute = execFileSync, root, now = Date.now() } = {}) {
  const [action, id, input] = args;
  const arity = { plan: 2, save: 3, profile: 2, route: 3, finish: 3, show: 2, submit: 3 };
  check(action === 'scan' ? [2, 3].includes(args.length) : arity[action] === args.length,
    'Expected plan FILE, save FILE ID, profile ID, scan ID [TEAMS], route ID DIR, finish ID DIR, show ID or submit ID FINGERPRINT.');
  const state = process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state');
  const store = records(root || path.join(state, '10x-squad', 'review-automation'));
  const api = (endpoint, options) => github(execute, endpoint, options);
  const env = { api, store, now };
  if (action === 'plan' || action === 'save') {
    const result = plan(readJson(id), api);
    if (action === 'save') {
      check(input === result.id, 'Settings changed since preview. Review the new plan.');
      if (!store.add('profile', input, result.policy)) {
        check(hash(store.get('profile', input)) === input, 'Stored profile does not match preview.');
      }
    }
    return result;
  }
  const job = ['profile', 'scan'].includes(action) ? null : store.get('claim', id);
  const profile = job ? job.profile : id;
  const policy = store.get('profile', profile);
  check(hash(policy) === profile, 'Stored profile changed. Reconfigure the automation.');
  if (action === 'profile') return policy;
  if (action === 'scan') return scan(profile, policy, input, env);
  check(job.id === id && hash([policy.reviewer, job.repo, job.number, job.head]) === id &&
    policy.repositories.includes(job.repo) && policy.sources.includes(job.direct ? 'github' : 'teams'),
    'Review claim does not match the saved scope.');
  if (action === 'show' && !store.has('proposal', id)) return { status: 'incomplete', job };
  if (action === 'route' || action === 'finish') {
    const packet = reviewPacket(job, input);
    const profiles = routes(policy, packet.tier, packet.reviewers);
    const scope = hash([packet, profiles]);
    if (action === 'route') {
      if (!store.add('packet', id, scope)) check(store.get('packet', id) === scope, 'Review scope changed.');
      return profiles;
    }
    check(store.get('packet', id) === scope, 'Review scope or routing changed after dispatch.');
    const body = proposal(job, packet, input);
    check(store.add('proposal', id, body), 'A proposal already exists. Inspect it with show.');
    if (policy.auto_submit.includes(body.event)) return publish(job, policy, body, env);
    return { status: 'awaiting_confirmation', job, body };
  }
  const body = store.get('proposal', id);
  const fingerprint = hash([job, body]);
  if (action === 'submit') {
    check(input === fingerprint, 'Explicit confirmation must match this exact proposal.');
    return publish(job, policy, body, env);
  }
  if (store.has('posted', id)) return store.get('posted', id);
  const status = store.has('sending', id) ? 'unconfirmed' : 'awaiting_confirmation';
  return { status, job, body, fingerprint };
}

if (require.main === module) {
  try {
    console.log(JSON.stringify(run(process.argv.slice(2))));
  } catch (error) {
    console.error(JSON.stringify({ error: error.message }));
    process.exitCode = 2;
  }
}

module.exports = { run };
