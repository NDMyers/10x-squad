'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const packageRoot = path.resolve(__dirname, '..');
const cliPath = path.join(packageRoot, 'bin', '10x-squad.js');
const controlScript = path.join(packageRoot, 'assets', 'runtime', 'control.js');
const {
  BUILD_PACKET_FILE,
  REVIEW_PACKET_FILE,
  compileBuildPacket,
  compileReviewPacket,
  escapeControlChars,
  formatMarkdownCodeSpan,
  formatMarkdownTableText,
  scanLineSinks,
} = require('../assets/runtime/context-packet');
const { advancePhase } = require('../assets/runtime/phase-runner');

const tempDirs = [];
test.after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function makeTempDir(prefix = 'tenx-packet-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd, args) {
  const res = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test Author',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test Author',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
  assert.equal(res.status, 0, `git ${args.join(' ')} failed: ${res.stderr}`);
  return res.stdout.trim();
}

function createFixtureRepo() {
  const repo = makeTempDir('tenx-repo-');
  git(repo, ['init']);
  git(repo, ['config', 'user.email', 'test@example.com']);
  git(repo, ['config', 'user.name', 'Test Author']);

  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(repo, 'src', 'app.js'),
    [
      'function greet(name) {',
      '  return `Hello ${name}`;',
      '}',
      '',
      'module.exports = { greet };',
      '',
    ].join('\n')
  );
  fs.writeFileSync(
    path.join(repo, 'src', 'pure-source.js'),
    Array.from({ length: 25 }, (_, i) => `const line${i + 1} = 'stable-content-${i + 1}';`).join('\n') +
      '\nmodule.exports = { line1 };\n'
  );
  fs.writeFileSync(
    path.join(repo, 'src', 'rename-me.js'),
    Array.from({ length: 20 }, (_, i) => `const item${i + 1} = ${i + 1};`).join('\n') +
      '\nmodule.exports = { item1 };\n'
  );

  git(repo, ['add', '.']);
  git(repo, ['commit', '-m', 'Initial commit']);
  const baseSha = git(repo, ['rev-parse', 'HEAD']);
  return { repo, baseSha };
}

function createProjectDir(parent, {
  slug = 'fixture-project',
  phase = 'BUILD',
  tier = 'standard_clear',
  sensitiveSurface = 'None.',
  filePlan = [
    '- `src/app.js` — Update greeting and add helper',
    '- `src/new-feature.js` — Create new feature module',
  ],
  includeBuild = false,
} = {}) {
  const project = path.join(parent, slug);
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'CONTEXT.md'), '# Context\n');

  const spec = [
    '## Summary',
    'Fixture spec for deterministic build and review packets.',
    '',
    '## Architecture',
    'Modifies src/app.js and adds src/new-feature.js.',
    '',
    '## File Plan (file path + one-line change description each)',
    ...filePlan,
    '',
    '## Acceptance Criteria',
    '1. (AC1) Greeting works with user input.',
    '2. (AC2) New feature exports cleanly.',
    '',
    '## Constraints',
    '1. (K1) MUST NOT shell out unsafely.',
    '',
    '## Experience Criteria',
    '1. (Q1) Packet stays scannable and accurate.',
    '',
    '## Sensitive Surface',
    sensitiveSurface,
    '',
  ].join('\n');

  fs.writeFileSync(path.join(project, 'spec.md'), spec);

  const artifacts = { context: 'CONTEXT.md', spec: 'spec.md' };
  if (phase === 'BUILD' || phase === 'REVIEW') {
    fs.writeFileSync(path.join(project, 'gate-plan.json'), JSON.stringify({ ok: true }));
    artifacts.gate_plan = 'gate-plan.json';
  }
  if (includeBuild) {
    fs.writeFileSync(
      path.join(project, 'build.md'),
      [
        '## Changelist',
        '- `src/app.js` (AC1, K1) — Updated greeting helper.',
        '- `src/new-feature.js` (AC2) — Added new feature.',
        '',
        '## Deviations',
        'None.',
        '',
        '## Observed',
        '- (AC1, AC2, Q1) OBSERVED — Verified locally.',
        '',
      ].join('\n')
    );
    artifacts.build = 'build.md';
  }

  fs.writeFileSync(
    path.join(project, 'project.json'),
    JSON.stringify(
      {
        schema_version: 1,
        slug,
        title: 'Fixture Project',
        tier,
        status: 'active',
        phase,
        updated_at: '2026-01-01T00:00:00.000Z',
        next_action: 'Proceed.',
        unresolved_questions: [],
        artifacts,
      },
      null,
      2
    )
  );
  return project;
}

test('AC1: compileBuildPacket generates deterministic build-packet.md with inventory, symbols, and contracts', () => {
  const { repo } = createFixtureRepo();
  const project = createProjectDir(makeTempDir('tenx-proj-'), {
    sensitiveSurface: '- `src/app.js` — external input handling',
  });

  const first = compileBuildPacket({ projectDirectory: project, repoRoot: repo });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.artifact_path, fs.realpathSync.native(path.join(project, BUILD_PACKET_FILE)));
  assert.equal(first.markdown, undefined);
  assert.equal(first.sensitive_surface, true);
  assert.deepEqual(first.file_plan.existing, ['src/app.js']);
  assert.deepEqual(first.file_plan.planned_additions, ['src/new-feature.js']);

  const content1 = fs.readFileSync(first.artifact_path, 'utf8');
  assert.match(content1, /# Build Packet/);
  assert.match(content1, /## Acceptance Criteria/);
  assert.match(content1, /AC1/);
  assert.match(content1, /K1/);
  assert.match(content1, /Q1/);
  assert.match(content1, /`src\/app\.js` \| 6 \| .* \| `greet`/);
  assert.match(content1, /`src\/new-feature\.js` \| exists \|/);
  assert.match(content1, /## Sensitive Surface/);
  assert.match(content1, /## Execution Notes/);

  const second = compileBuildPacket({ projectDirectory: project, repoRoot: repo });
  assert.equal(second.ok, true);
  assert.equal(fs.readFileSync(second.artifact_path, 'utf8'), content1);

  const cli = spawnSync(
    process.execPath,
    [controlScript, 'build-packet', '--project', project, '--repo-root', repo],
    { encoding: 'utf8' }
  );
  assert.equal(cli.status, 0, cli.stderr);
  const parsed = JSON.parse(cli.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.artifact_path, first.artifact_path);
  assert.equal(parsed.file_plan.existing.length, 1);
  assert.equal(parsed.file_plan.planned_additions.length, 1);
});

test('packets bound relevant advice, isolate reviewers, and honor personal retirement of shipped lessons', (t) => {
  const { repo, baseSha } = createFixtureRepo();
  const workspace = makeTempDir();
  const projectDirectory = createProjectDir(workspace, {
    phase: 'PLAN', includeBuild: true, sensitiveSurface: '- `src/app.js` - input handling',
  });
  const install = spawnSync(process.execPath, [cliPath, 'install', '--harness', 'codex', '-d', workspace]);
  assert.equal(install.status, 0);
  const runtime = path.join(workspace, '.10x-squad', 'runtime');
  const control = path.join(runtime, 'control.js');
  const previous = process.env.XDG_CONFIG_HOME;
  process.env.XDG_CONFIG_HOME = path.join(workspace, 'config');
  t.after(() => {
    if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previous;
  });
  const advice = (personas, action, applies_to = ['javascript']) => ({
    schema_version: 1, category: 'verification', applies_to, personas, lesson: 'A previous check missed a case.', action,
  });
  const lessons = [
    ...['One', 'Two', 'Three', 'Four'].map((action) => advice(['linus'], action)),
    advice(['linus'], 'More specific', ['javascript', 'greeting']),
    advice(['linus'], 'Unrelated', ['migration']),
    advice(['cobalt'], 'Product only'),
    advice(['sentinel'], 'Data only'),
    advice(['cobalt', 'sentinel'], 'Common check'),
    advice(['ralph'], 'Test only'),
  ];
  fs.writeFileSync(path.join(runtime, 'learning', 'squad.json'), JSON.stringify({ schema_version: 1, lessons }));
  const { advancePhase: advance } = require(path.join(runtime, 'phase-runner'));
  const { compileReviewPacket: review, compileBuildPacket: build } = require(path.join(runtime, 'context-packet'));
  const config = { projectDirectory, repoRoot: repo, base: baseSha };
  const builder = advance({ ...config, targetPhase: 'BUILD' });
  const items = builder.next_lessons.by_persona.linus;
  assert.equal(items.length, 3);
  assert.equal(items[0].action, 'More specific');
  assert.deepEqual(builder.packet.learning.ids, items.map((item) => item.id));
  const content = fs.readFileSync(builder.packet.artifact_path, 'utf8');
  assert.doesNotMatch(content, /Unrelated|Product only|Test only|Data only/);
  const verify = advance({ ...config, targetPhase: 'REVIEW' });
  const shared = fs.readFileSync(verify.packet.artifact_path, 'utf8');
  assert.match(shared, /Common check/);
  assert.doesNotMatch(shared, /Product only|Data only|Test only|More specific/);
  assert.equal(verify.next_lessons.by_persona.ralph[0].action, 'Test only');
  const cobalt = review({ ...config, write: false }).markdown;
  assert.match(cobalt, /Product only/);
  assert.doesNotMatch(cobalt, /Data only/);
  const sentinel = review({ ...config, mode: 'sentinel', write: false }).markdown;
  assert.match(sentinel, /Data only/);
  assert.doesNotMatch(sentinel, /Product only/);
  const retired = spawnSync(process.execPath, [control, 'learn', 'retire', '--id', items[0].id], { encoding: 'utf8' });
  assert.equal(retired.status, 0, retired.stderr);
  assert.doesNotMatch(build({ ...config, write: false }).markdown, /More specific/);
  fs.writeFileSync(path.join(process.env.XDG_CONFIG_HOME, '10x-squad', 'learning', 'library.json'), '{');
  const fallback = build({ ...config, write: false });
  assert.equal(fallback.learning.code, 'LEARNING_UNAVAILABLE');
  assert.doesNotMatch(fallback.markdown, /Relevant prior learning/);
  assert.match(fallback.markdown, /## Contract Index/);
});

test('AC3, AC4, K2, K3: compileReviewPacket collapses pure moves, retains edited renames, handles binaries, tags sinks without echoing secrets, and enforces sentinel mode', () => {
  const { repo, baseSha } = createFixtureRepo();

  // 1. 100% pure move
  git(repo, ['mv', 'src/pure-source.js', 'src/pure-moved.js']);

  // 2. Edited rename (high similarity >= 90%, plus 1 substantive edit)
  git(repo, ['mv', 'src/rename-me.js', 'src/renamed-edited.js']);
  const renamedContent = fs.readFileSync(path.join(repo, 'src', 'renamed-edited.js'), 'utf8');
  fs.writeFileSync(
    path.join(repo, 'src', 'renamed-edited.js'),
    renamedContent.replace('const item1 = 1;', 'const item1 = 999;')
  );

  // 3. Substantive edit with multiple security sinks + secret literal that MUST NOT be echoed
  const fakeSecret = 'sk_live_SUPERSECRET_9876543210abcdef';
  fs.writeFileSync(
    path.join(repo, 'src', 'app.js'),
    [
      'const { execSync } = require("child_process");',
      'function greet(name) {',
      `  const apiKey = "${fakeSecret}";`,
      '  const out = execSync("echo " + name);',
      '  const query = `SELECT * FROM users WHERE name = ${name}`;',
      '  return `${out}:${query}:${apiKey.length}`;',
      '}',
      'module.exports = { greet };',
      '',
    ].join('\n')
  );

  // 4. Untracked new file with large hunk to trigger elision in cobalt mode
  const manyLines = Array.from({ length: 120 }, (_, i) => `const extra${i + 1} = ${i + 1};`).join('\n');
  fs.writeFileSync(path.join(repo, 'src', 'new-feature.js'), `${manyLines}\nmodule.exports = { extra1 };\n`);

  // 5. Binary file
  fs.writeFileSync(path.join(repo, 'src', 'icon.bin'), Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x00, 0x89]));

  const project = createProjectDir(makeTempDir('tenx-proj-rev-'), {
    sensitiveSurface: '- `src/app.js` — auth and shell boundary',
    includeBuild: true,
  });

  // Cobalt mode with small maxHunkLines to exercise elision
  const cobalt = compileReviewPacket({
    projectDirectory: project,
    repoRoot: repo,
    base: baseSha,
    mode: 'cobalt',
    maxHunkLines: 30,
  });
  assert.equal(cobalt.ok, true, JSON.stringify(cobalt));
  assert.equal(cobalt.base_sha, baseSha);
  assert.equal(cobalt.mode, 'cobalt');
  assert.equal(cobalt.pure_moves.length, 1);
  assert.equal(cobalt.complete_diff_in_packet, false);
  assert.equal(cobalt.markdown, undefined);

  const cobaltMd = fs.readFileSync(cobalt.artifact_path, 'utf8');
  assert.match(cobaltMd, new RegExp(baseSha));
  // Pure move collapsed, NOT dumped as full diff lines
  assert.match(cobaltMd, /## Collapsed Pure Moves/);
  assert.match(cobaltMd, /`src\/pure-source\.js` → `src\/pure-moved\.js` \(100% identical move\)/);
  assert.doesNotMatch(cobaltMd, /stable-content-10/);
  // Edited rename retained with full changed hunk
  assert.match(cobaltMd, /`src\/rename-me\.js → src\/renamed-edited\.js`/);
  assert.match(cobaltMd, /\+const item1 = 999;/);
  // Binary file noted cleanly
  assert.match(cobaltMd, /`src\/icon\.bin`.*binary/i);
  // Untracked new file included + elided hunk logged
  assert.match(cobaltMd, /`src\/new-feature\.js`/);
  assert.match(cobaltMd, /## Elided \/ Unreviewed/);
  assert.match(cobaltMd, /retained 30 of/);
  // Security sink hits tagged by rule + line, NEVER echoing the secret value (K3)
  assert.match(cobaltMd, /## Security Sink Cues/);
  assert.match(cobaltMd, /`secret-token-literal@L3`/);
  assert.match(cobaltMd, /`execSync@L4`/);
  assert.match(cobaltMd, /`sql-concat@L5`/);
  const sinkSection = cobaltMd.slice(cobaltMd.indexOf('## Security Sink Cues'), cobaltMd.indexOf('## Changed Hunks'));
  assert.doesNotMatch(sinkSection, new RegExp(fakeSecret));

  // Sentinel mode retains full hunks on sensitive-surface + sink-hit files even with low maxHunkLines
  const sentinel = compileReviewPacket({
    projectDirectory: project,
    repoRoot: repo,
    base: baseSha,
    mode: 'sentinel',
    maxHunkLines: 2,
  });
  assert.equal(sentinel.ok, true, JSON.stringify(sentinel));
  assert.equal(sentinel.mode, 'sentinel');
  assert.equal(sentinel.complete_diff_in_packet, false);
  const sentinelMd = fs.readFileSync(sentinel.artifact_path, 'utf8');
  assert.match(sentinelMd, /# Review Packet \(Sentinel Mode\)/);
  assert.match(sentinelMd, /does not substitute for Sentinel's complete literal diff/i);
  // src/app.js is both sensitive-surface and sink-hit -> all its lines retained despite maxHunkLines=2
  assert.match(sentinelMd, /SELECT \* FROM users/);
  assert.match(sentinelMd, /module\.exports = \{ greet \};/);
});

test('K1, EC2: safe git execution never invokes external diff drivers, rejects invalid --base without HEAD fallback, and blocks symlink escapes', () => {
  const { repo, baseSha } = createFixtureRepo();
  const markerPath = path.join(makeTempDir('tenx-marker-'), 'pwned.txt');
  const evilScript = path.join(repo, 'evil-diff.sh');
  fs.writeFileSync(evilScript, `#!/bin/sh\necho pwned > "${markerPath}"\n`, { mode: 0o755 });
  git(repo, ['config', 'diff.external', evilScript]);

  fs.appendFileSync(path.join(repo, 'src', 'app.js'), '// touched\n');
  const statusBefore = git(repo, ['status', '--porcelain']);

  const project = createProjectDir(makeTempDir('tenx-proj-k1-'), { includeBuild: true });
  const ok = compileReviewPacket({
    projectDirectory: project,
    repoRoot: repo,
    base: baseSha,
    mode: 'cobalt',
  });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(fs.existsSync(markerPath), false, 'diff.external must never execute');
  assert.equal(git(repo, ['status', '--porcelain']), statusBefore, 'worktree/index must stay untouched');

  // Invalid base SHA must fail fast (no fallback to HEAD)
  const badBase = compileReviewPacket({
    projectDirectory: project,
    repoRoot: repo,
    base: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
  });
  assert.equal(badBase.ok, false);
  assert.equal(badBase.errors[0].code, 'INVALID_REVIEW_BASE');

  // Symlink escaping repo root is rejected in build-packet without leaking outside content
  const outsideDir = makeTempDir('tenx-outside-');
  const secretOutside = path.join(outsideDir, 'outside-secret.js');
  fs.writeFileSync(secretOutside, 'exports.TOP_SECRET_SYMBOL = 1;\n');
  fs.symlinkSync(secretOutside, path.join(repo, 'src', 'escape.js'));

  const escapeProject = createProjectDir(makeTempDir('tenx-proj-esc-'), {
    filePlan: ['- `src/escape.js` — Symlink escaping repo root'],
  });
  const escaped = compileBuildPacket({ projectDirectory: escapeProject, repoRoot: repo });
  assert.equal(escaped.ok, true);
  assert.equal(escaped.file_plan.skipped.length, 1);
  const escapedMd = fs.readFileSync(escaped.artifact_path, 'utf8');
  assert.doesNotMatch(escapedMd, /TOP_SECRET_SYMBOL/);
  assert.match(escapedMd, /Skipped File Plan Entries/);
});

test('AC2, EC2: advancePhase auto-emits packets only on succeeded transitions with --repo-root and clears stale packets on failure', () => {
  const { repo, baseSha } = createFixtureRepo();
  fs.appendFileSync(path.join(repo, 'src', 'app.js'), '// updated for review\n');
  fs.writeFileSync(path.join(repo, 'src', 'new-feature.js'), 'exports.ready = true;\n');

  const workspace = makeTempDir('tenx-adv-');
  const project = createProjectDir(workspace, {
    phase: 'PLAN',
    sensitiveSurface: 'None.',
  });

  // Without --repo-root, no packet is emitted
  const noRepo = advancePhase({ projectDirectory: project, targetPhase: 'BUILD' });
  assert.equal(noRepo.ok, true, JSON.stringify(noRepo));
  assert.equal(noRepo.packet, null);
  assert.equal(fs.existsSync(path.join(project, BUILD_PACKET_FILE)), false);

  // With --repo-root, PLAN -> BUILD emits build-packet.md
  const project2 = createProjectDir(makeTempDir('tenx-adv2-'), {
    phase: 'PLAN',
    sensitiveSurface: 'None.',
  });
  const toBuild = advancePhase({
    projectDirectory: project2,
    targetPhase: 'BUILD',
    repoRoot: repo,
  });
  assert.equal(toBuild.ok, true, JSON.stringify(toBuild));
  assert.equal(toBuild.packet?.ok, true, 'successful PLAN → BUILD must report the packet');
  assert.equal(fs.existsSync(path.join(project2, BUILD_PACKET_FILE)), true);

  // Add valid build.md and transition BUILD -> REVIEW with valid base
  fs.writeFileSync(
    path.join(project2, 'build.md'),
    [
      '## Changelist',
      '- `src/app.js` (AC1, K1) — Updated greeting.',
      '- `src/new-feature.js` (AC2) — Added new feature.',
      '',
      '## Deviations',
      'None.',
      '',
      '## Observed',
      '- (AC1, AC2, Q1) OBSERVED — Verified locally.',
      '',
    ].join('\n')
  );
  const toReview = advancePhase({
    projectDirectory: project2,
    targetPhase: 'REVIEW',
    repoRoot: repo,
    base: baseSha,
  });
  assert.equal(toReview.ok, true, JSON.stringify(toReview));
  assert.equal(toReview.packet.ok, true);
  assert.equal(toReview.packet.mode, 'cobalt');
  assert.equal(fs.existsSync(path.join(project2, REVIEW_PACKET_FILE)), true);

  fs.copyFileSync(path.join(project2, 'build.md'), path.join(project, 'build.md'));
  const noRepoReview = advancePhase({ projectDirectory: project, targetPhase: 'REVIEW' });
  assert.equal(noRepoReview.ok, true, JSON.stringify(noRepoReview));
  assert.equal(noRepoReview.packet, null);
  assert.equal(fs.existsSync(path.join(project, REVIEW_PACKET_FILE)), false);

  // Stale packet is removed if packet generation fails on a subsequent BUILD -> REVIEW
  const project3 = createProjectDir(makeTempDir('tenx-adv3-'), {
    phase: 'PLAN',
    sensitiveSurface: 'None.',
  });
  const prep3 = advancePhase({ projectDirectory: project3, targetPhase: 'BUILD' });
  assert.equal(prep3.ok, true, JSON.stringify(prep3));
  fs.writeFileSync(
    path.join(project3, 'build.md'),
    [
      '## Changelist',
      '- `src/app.js` (AC1, K1) — Updated greeting.',
      '- `src/new-feature.js` (AC2) — Added new feature.',
      '',
      '## Deviations',
      'None.',
      '',
      '## Observed',
      '- (AC1, AC2, Q1) OBSERVED — Verified locally.',
      '',
    ].join('\n')
  );
  const stalePath = path.join(project3, REVIEW_PACKET_FILE);
  fs.writeFileSync(stalePath, '# Stale Review Packet\n');

  const withBadBase = advancePhase({
    projectDirectory: project3,
    targetPhase: 'REVIEW',
    repoRoot: repo,
    base: '0000000000000000000000000000000000000000',
  });
  assert.equal(withBadBase.ok, true, JSON.stringify(withBadBase));
  assert.equal(withBadBase.packet.ok, false);
  assert.equal(withBadBase.packet.stale_removed, true);
  assert.equal(fs.existsSync(stalePath), false);

  // Rejected transition does NOT emit a packet
  const rejectedProject = createProjectDir(makeTempDir('tenx-adv-rej-'), {
    phase: 'PLAN',
    includeBuild: false,
  });
  const prepRej = advancePhase({ projectDirectory: rejectedProject, targetPhase: 'BUILD' });
  assert.equal(prepRej.ok, true, JSON.stringify(prepRej));
  const rejected = advancePhase({
    projectDirectory: rejectedProject,
    targetPhase: 'REVIEW',
    repoRoot: repo,
    base: baseSha,
  });
  assert.equal(rejected.ok, false);
  assert.equal(fs.existsSync(path.join(rejectedProject, REVIEW_PACKET_FILE)), false);
});

test('AC1, AC2, AC3, AC8: installed runtime emits packets through both commands and real phase gates', () => {
  const { repo, baseSha } = createFixtureRepo();
  const app = path.join(repo, 'src', 'app.js');
  fs.appendFileSync(app, '// committed after explicit base\n');
  git(repo, ['add', 'src/app.js']);
  git(repo, ['commit', '-m', 'Advance HEAD past review base']);
  const headSha = git(repo, ['rev-parse', 'HEAD']);
  fs.appendFileSync(app, '// staged change\n');
  git(repo, ['add', 'src/app.js']);
  fs.appendFileSync(app, 'exports.workingTree = true;\n');
  fs.writeFileSync(path.join(repo, 'src', 'new-feature.js'), 'exports.untrackedFeature = true;\n');

  const install = spawnSync(
    process.execPath,
    [cliPath, 'install', '--harness', 'copilot', '--directory', repo],
    { encoding: 'utf8' }
  );
  assert.equal(install.status, 0, install.stderr);

  const installedControl = path.join(repo, '.10x-squad', 'runtime', 'control.js');
  const installedPacketModule = path.join(repo, '.10x-squad', 'runtime', 'context-packet.js');
  assert.equal(fs.existsSync(installedControl), true);
  assert.equal(fs.existsSync(installedPacketModule), true);

  const project = createProjectDir(makeTempDir('tenx-standalone-proj-'), { phase: 'PLAN', includeBuild: true });
  const cli = (command, ...options) => {
    const run = spawnSync(process.execPath, [
      installedControl, command, '--project', project, '--repo-root', repo, ...options,
    ], { cwd: repo, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr || run.stdout);
    const result = JSON.parse(run.stdout);
    assert.equal(result.ok, true, run.stdout);
    return result;
  };

  const toBuild = cli('advance-phase', '--to', 'BUILD');
  assert.equal(toBuild.packet.artifact_path, fs.realpathSync.native(path.join(project, BUILD_PACKET_FILE)));
  const buildBytes = fs.readFileSync(toBuild.packet.artifact_path);
  assert.deepEqual(fs.readFileSync(cli('build-packet').artifact_path), buildBytes);

  const toReview = cli('advance-phase', '--to', 'REVIEW', '--base', baseSha);
  assert.equal(toReview.packet.base_sha, baseSha);
  assert.equal(toReview.packet.artifact_path, fs.realpathSync.native(path.join(project, REVIEW_PACKET_FILE)));
  const explicitBytes = fs.readFileSync(toReview.packet.artifact_path);
  const explicit = cli('review-packet', '--base', baseSha);
  assert.equal(explicit.base_sha, baseSha);
  assert.equal(explicit.artifact_path, toReview.packet.artifact_path);
  assert.deepEqual(fs.readFileSync(explicit.artifact_path), explicitBytes);
  const implicit = cli('review-packet');
  assert.equal(implicit.base_sha, headSha);
  const implicitText = fs.readFileSync(implicit.artifact_path, 'utf8');
  assert.match(explicitBytes.toString(), /^\+\/\/ committed after explicit base$/m);
  assert.doesNotMatch(implicitText, /^\+\/\/ committed after explicit base$/m);
  assert.match(implicitText, /^\+\/\/ staged change$/m);
  assert.match(implicitText, /^\+exports\.workingTree = true;$/m);
  assert.match(implicitText, /^\+exports\.untrackedFeature = true;$/m);
});

test('K1 regression: repo .git/config filter.evil.clean + .gitattributes never executes during compileReviewPacket', () => {
  const { repo, baseSha } = createFixtureRepo();
  const markerDir = makeTempDir('tenx-filter-marker-');
  const filterMarker = path.join(markerDir, 'filter-pwned.txt').replace(/\\/g, '/');
  const diffMarker = path.join(markerDir, 'diff-pwned.txt').replace(/\\/g, '/');

  // Configure malicious clean/smudge/process filter (even with required=true) and custom diff driver
  git(repo, ['config', 'filter.evil.clean', `sh -c 'echo filter-pwned > "${filterMarker}"; cat'`]);
  git(repo, ['config', 'filter.evil.smudge', `sh -c 'echo smudge-pwned > "${filterMarker}"; cat'`]);
  git(repo, ['config', 'filter.evil.required', 'true']);
  git(repo, ['config', 'diff.evildrv.command', `sh -c 'echo diff-pwned > "${diffMarker}"'`]);
  git(repo, ['config', 'diff.evildrv.textconv', `sh -c 'echo textconv-pwned > "${diffMarker}"'`]);

  fs.writeFileSync(path.join(repo, '.gitattributes'), '* filter=evil diff=evildrv\n');
  fs.appendFileSync(path.join(repo, 'src', 'app.js'), '// modified under evil filter\n');
  assert.equal(git(repo, ['check-attr', 'filter', 'diff', '--', 'src/app.js']), 'src/app.js: filter: evil\nsrc/app.js: diff: evildrv');

  const project = createProjectDir(makeTempDir('tenx-proj-filter-'), { includeBuild: true });
  const result = compileReviewPacket({
    projectDirectory: project,
    repoRoot: repo,
    base: baseSha,
    mode: 'sentinel',
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(fs.existsSync(filterMarker), false, 'filter.evil.clean must NEVER execute');
  assert.equal(fs.existsSync(diffMarker), false, 'diff.evildrv.command/textconv must NEVER execute');
  const md = fs.readFileSync(result.artifact_path, 'utf8');
  assert.match(md, /modified under evil filter/);
});

test('AC4, K2 regression: untracked files use -z (no C-quoting), nested repos/oversized/project-dir entries are disclosed in elisions with complete_diff_in_packet=false', () => {
  const { repo, baseSha } = createFixtureRepo();

  // 1. Untracked filename Git would C-quote without -z
  const specialRelPath = process.platform === 'win32' ? 'src/café file.js' : 'src/tab\tfile.js';
  fs.writeFileSync(path.join(repo, specialRelPath), 'const x = eval(userInput);\n');

  // 2. Nested git repository directory (reported by git ls-files as 'nested-repo/')
  const nestedRepo = path.join(repo, 'nested-repo');
  fs.mkdirSync(nestedRepo, { recursive: true });
  git(nestedRepo, ['init']);
  fs.writeFileSync(path.join(nestedRepo, 'secret.js'), 'execSync(cmd);\n');

  // Without the other omissions, the nested repo alone must mark coverage incomplete.
  const nestedOnlyProject = createProjectDir(makeTempDir('tenx-proj-nested-'), { includeBuild: true });
  const nestedOnly = compileReviewPacket({ projectDirectory: nestedOnlyProject, repoRoot: repo, base: baseSha });
  assert.equal(nestedOnly.ok, true, JSON.stringify(nestedOnly));
  assert.ok(
    nestedOnly.sink_hits.some((entry) => entry.path === specialRelPath && entry.tags.includes('eval@L1')),
    `expected sink hit for ${JSON.stringify(specialRelPath)}, got: ${JSON.stringify(nestedOnly.sink_hits)}`
  );
  assert.deepEqual(nestedOnly.elisions.map((e) => e.path), ['nested-repo/']);
  assert.equal(nestedOnly.complete_diff_in_packet, false);

  // 3. Oversized untracked file (> 256 KB read cap)
  const hugeContent = 'a'.repeat(270 * 1024);
  fs.writeFileSync(path.join(repo, 'src', 'huge.txt'), hugeContent);

  // 4. Project dir inside repo root (untracked project artifacts must be disclosed as elided)
  const projectInsideRepo = createProjectDir(path.join(repo, '.10x-projects'), { includeBuild: true });

  const result = compileReviewPacket({
    projectDirectory: projectInsideRepo,
    repoRoot: repo,
    base: baseSha,
    mode: 'cobalt',
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.complete_diff_in_packet, false);

  // Nested repo directory disclosed under elisions
  assert.ok(
    result.elisions.some((e) => e.path === 'nested-repo/' && /nested git repository|directory/i.test(e.reason)),
    `expected nested-repo/ elision, got: ${JSON.stringify(result.elisions)}`
  );

  // Oversized untracked file disclosed under elisions
  assert.ok(
    result.elisions.some((e) => e.path === 'src/huge.txt' && /read cap/i.test(e.reason)),
    `expected src/huge.txt cap elision, got: ${JSON.stringify(result.elisions)}`
  );

  // Project artifact directory exclusion disclosed under elisions
  assert.ok(
    result.elisions.some((e) => e.path.startsWith('.10x-projects/') && /project artifact directory/i.test(e.reason)),
    `expected project-dir elision, got: ${JSON.stringify(result.elisions)}`
  );

  const md = fs.readFileSync(result.artifact_path, 'utf8');
  const elidedSection = md.slice(md.indexOf('## Elided / Unreviewed'));
  assert.match(elidedSection, /nested-repo\//);
  assert.match(elidedSection, /src\/huge\.txt/);
  assert.doesNotMatch(md, /execSync\(cmd\)/, 'must not descend into the nested repo');
});

test('K1, AC3 regression: subdirectory --repo-root is rejected with SUBDIRECTORY_REPO_ROOT', () => {
  const { repo, baseSha } = createFixtureRepo();
  const subdir = path.join(repo, 'src');
  const project = createProjectDir(makeTempDir('tenx-proj-subdir-'), { includeBuild: true });

  const result = compileReviewPacket({
    projectDirectory: project,
    repoRoot: subdir,
    base: baseSha,
    mode: 'cobalt',
  });
  assert.equal(result.ok, false);
  assert.equal(result.errors[0].code, 'SUBDIRECTORY_REPO_ROOT');
  assert.equal(fs.existsSync(path.join(project, REVIEW_PACKET_FILE)), false);
});

test('AC3, AC4 regression: +++/--- inside >120-line hunks are parsed as hunk lines, sinks tagged, retained in sentinel mode, and sql-concat is non-backtracking', () => {
  const { repo, baseSha } = createFixtureRepo();

  // Build a >120-line edit in src/app.js containing an added line starting with ++ (diff line starts with +++)
  const paddingLines = Array.from({ length: 130 }, (_, i) => `const pad${i + 1} = ${i + 1};`);
  fs.writeFileSync(
    path.join(repo, 'src', 'app.js'),
    [
      'function run(userInput) {',
      '  let i = 0;',
      ...paddingLines,
      '++i; exec(userInput);',
      '  return i;',
      '}',
      'module.exports = { run };',
      '',
    ].join('\n')
  );

  const project = createProjectDir(makeTempDir('tenx-proj-hunk-'), {
    sensitiveSurface: 'None.',
    includeBuild: true,
  });

  const sentinel = compileReviewPacket({
    projectDirectory: project,
    repoRoot: repo,
    base: baseSha,
    mode: 'sentinel',
    maxHunkLines: 120,
  });
  assert.equal(sentinel.ok, true, JSON.stringify(sentinel));
  const appSink = sentinel.sink_hits.find((entry) => entry.path === 'src/app.js');
  assert.ok(appSink, `expected sink hit on src/app.js, got ${JSON.stringify(sentinel.sink_hits)}`);
  assert.ok(
    appSink.tags.some((tag) => tag.startsWith('exec@L')),
    `expected exec@L... sink tag, got ${JSON.stringify(appSink.tags)}`
  );

  // Because exec sink was detected inside the >120-line hunk, Sentinel mode MUST retain the entire hunk without elision
  assert.equal(sentinel.elisions.length, 0, `expected no elision in sentinel mode, got ${JSON.stringify(sentinel.elisions)}`);
  assert.equal(sentinel.complete_diff_in_packet, true);
  const md = fs.readFileSync(sentinel.artifact_path, 'utf8');
  const diff = git(repo, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', baseSha, '--', 'src/app.js']);
  const hunk = diff.slice(diff.indexOf('\n@@ ') + 1);
  assert.ok(hunk.split('\n').length > 120);
  assert.match(hunk, /\+\+\+i; exec\(userInput\);/);
  assert.ok(md.includes(`\`\`\`diff\n${hunk}\n\`\`\``), 'Sentinel must retain the entire literal hunk');

  // Non-backtracking sql-concat performance check on long adversarial line
  const start = Date.now();
  const pathological = `${'SELECT '.repeat(20000)}FROM nothing`;
  assert.deepEqual(scanLineSinks(pathological, 1), []);
  assert.ok(Date.now() - start < 500, 'sql-concat scan must finish linearly without backtracking');
});
test('Cobalt MINOR #1 & #3 regression: broadened secret-token-literal cues without echoing values and stale packet removal on standalone CLI failure', () => {
  const bareTokenSecret = 'tok_value_998877665544';
  const bareSecretVal = 'my_plain_secret_value_99';
  const stripeTest = 'sk_test_1234567890abcdef1234';
  const stripeLive = 'sk_live_abcdef1234567890abcd';

  assert.deepEqual(scanLineSinks(`const token = "${bareTokenSecret}";`, 1), [{ rule: 'secret-token-literal', line: 1 }]);
  assert.deepEqual(scanLineSinks(`const secret = '${bareSecretVal}';`, 2), [{ rule: 'secret-token-literal', line: 2 }]);
  assert.deepEqual(scanLineSinks(`sendHeader("${stripeTest}");`, 3), [{ rule: 'secret-token-literal', line: 3 }]);
  assert.deepEqual(scanLineSinks(`sendHeader("${stripeLive}");`, 4), [{ rule: 'secret-token-literal', line: 4 }]);

  // Verify review packet never echoes secret values in Security Sink Cues
  const { repo, baseSha } = createFixtureRepo();
  fs.writeFileSync(
    path.join(repo, 'src', 'app.js'),
    [
      `const token = "${bareTokenSecret}";`,
      `const secret = "${bareSecretVal}";`,
      `const stripe = "${stripeTest}";`,
      'module.exports = { token, secret, stripe };',
      '',
    ].join('\n')
  );
  const project = createProjectDir(makeTempDir('tenx-proj-sec-'), { includeBuild: true });
  const rev = compileReviewPacket({ projectDirectory: project, repoRoot: repo, base: baseSha });
  assert.equal(rev.ok, true, JSON.stringify(rev));
  const md = fs.readFileSync(rev.artifact_path, 'utf8');
  const sinkSection = md.slice(md.indexOf('## Security Sink Cues'), md.indexOf('## Changed Hunks'));
  assert.match(sinkSection, /secret-token-literal@L1/);
  assert.match(sinkSection, /secret-token-literal@L2/);
  assert.match(sinkSection, /secret-token-literal@L3/);
  assert.doesNotMatch(sinkSection, new RegExp(bareTokenSecret));
  assert.doesNotMatch(sinkSection, new RegExp(bareSecretVal));
  assert.doesNotMatch(sinkSection, new RegExp(stripeTest));

  // Standalone control.js build-packet removes stale build-packet.md on failure
  const staleProject = makeTempDir('tenx-proj-stale-cli-');
  const staleBuildPath = path.join(staleProject, BUILD_PACKET_FILE);
  fs.writeFileSync(staleBuildPath, '# Stale Build Packet\n');
  const buildFail = spawnSync(
    process.execPath,
    [controlScript, 'build-packet', '--project', staleProject, '--repo-root', repo],
    { encoding: 'utf8' }
  );
  assert.equal(buildFail.status, 1);
  assert.equal(JSON.parse(buildFail.stdout).stale_removed, true);
  assert.equal(fs.existsSync(staleBuildPath), false, 'stale build-packet.md must be removed on failure');

  // Standalone control.js review-packet removes stale review-packet.md on failure
  const staleReviewPath = path.join(project, REVIEW_PACKET_FILE);
  fs.writeFileSync(staleReviewPath, '# Stale Review Packet\n');
  const reviewFail = spawnSync(
    process.execPath,
    [controlScript, 'review-packet', '--project', project, '--repo-root', repo, '--base', '0000000000000000000000000000000000000000'],
    { encoding: 'utf8' }
  );
  assert.equal(reviewFail.status, 1);
  assert.equal(JSON.parse(reviewFail.stdout).stale_removed, true);
  assert.equal(fs.existsSync(staleReviewPath), false, 'stale review-packet.md must be removed on failure');
});

test('Sentinel Cycle 2 MAJOR #1 (K1): filter/diff driver subsection containing "=" is neutralized via GIT_CONFIG_COUNT and never executes', () => {
  const { repo, baseSha } = createFixtureRepo();
  const markerDir = makeTempDir('tenx-filter-eq-marker-');
  const filterMarker = path.join(markerDir, 'filter-eq-pwned.txt').replace(/\\/g, '/');
  const diffMarker = path.join(markerDir, 'diff-eq-pwned.txt').replace(/\\/g, '/');

  // Append [filter "a=b"] and [diff "x=y"] directly to .git/config (subsection names contain '=')
  fs.appendFileSync(
    path.join(repo, '.git', 'config'),
    [
      '',
      '[filter "a=b"]',
      `\tclean = sh -c 'echo filter-eq-pwned > "${filterMarker}"; cat'`,
      '\trequired = true',
      '[diff "x=y"]',
      `\tcommand = sh -c 'echo diff-eq-pwned > "${diffMarker}"'`,
      `\ttextconv = sh -c 'echo textconv-eq-pwned > "${diffMarker}"'`,
      '\tcachetextconv = true',
      '',
    ].join('\n')
  );

  fs.writeFileSync(path.join(repo, '.gitattributes'), '* filter=a=b diff=x=y\n');
  fs.appendFileSync(path.join(repo, 'src', 'app.js'), '// modified under equals-in-filter-name\n');
  assert.equal(
    git(repo, ['check-attr', 'filter', 'diff', '--', 'src/app.js']),
    'src/app.js: filter: a=b\nsrc/app.js: diff: x=y'
  );

  const project = createProjectDir(makeTempDir('tenx-proj-filter-eq-'), { includeBuild: true });
  const result = compileReviewPacket({
    projectDirectory: project,
    repoRoot: repo,
    base: baseSha,
    mode: 'sentinel',
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(fs.existsSync(filterMarker), false, '[filter "a=b"] clean command must NEVER execute');
  assert.equal(fs.existsSync(diffMarker), false, '[diff "x=y"] command/textconv must NEVER execute');
  const md = fs.readFileSync(result.artifact_path, 'utf8');
  assert.match(md, /modified under equals-in-filter-name/);
});

test('Sentinel Cycle 2 MINOR #2 (K2): control chars, backticks, and table pipes in file paths are escaped in Markdown tables, code spans, and Elided bullets', () => {
  const weirdTextPath = 'src/a`b|c\td.js';
  const weirdElidedPath = '`bad|pipe\r\n\tfile`';
  assert.equal(escapeControlChars(weirdTextPath), 'src/a`b|c\\td.js');
  assert.equal(escapeControlChars(weirdElidedPath), '`bad|pipe\\r\\n\\tfile`');
  assert.equal(formatMarkdownCodeSpan(weirdTextPath), '``src/a`b|c\\td.js``');
  assert.equal(formatMarkdownCodeSpan(weirdTextPath, { inTable: true }), '``src/a`b\\|c\\td.js``');
  assert.equal(formatMarkdownCodeSpan(weirdElidedPath), '`` `bad|pipe\\r\\n\\tfile` ``');
  assert.equal(formatMarkdownCodeSpan(weirdElidedPath, { inTable: true }), '`` `bad\\|pipe\\r\\n\\tfile` ``');
  assert.equal(formatMarkdownTableText(weirdTextPath), 'src/a`b\\|c\\td.js');
  assert.equal(formatMarkdownTableText(weirdElidedPath), '`bad\\|pipe\\r\\n\\tfile`');

  const { repo, baseSha } = createFixtureRepo();
  const windows = process.platform === 'win32';
  const textPath = windows ? 'src/a`b.js' : weirdTextPath;
  const elidedPath = windows ? '`bad_bin_file`' : weirdElidedPath;
  fs.writeFileSync(path.join(repo, textPath), 'const out = eval(input);\n');
  fs.writeFileSync(path.join(repo, elidedPath), Buffer.from([0x00, 0x01, 0x02, 0x03]));

  const project = createProjectDir(makeTempDir('tenx-proj-md-escape-'), { includeBuild: true });
  const result = compileReviewPacket({
    projectDirectory: project,
    repoRoot: repo,
    base: baseSha,
    mode: 'cobalt',
  });
  assert.equal(result.ok, true, JSON.stringify(result));

  const md = fs.readFileSync(result.artifact_path, 'utf8');
  if (windows) {
    assert.ok(md.includes('| ``src/a`b.js`` |'));
    assert.ok(md.includes('| `` `bad_bin_file` `` |'));
    assert.ok(md.includes('- ``src/a`b.js`` — `eval@L1`'));
    assert.ok(md.includes('### ``src/a`b.js`` (untracked (new), +1/-0)'));
    assert.ok(md.includes('- `` `bad_bin_file` `` — binary file (no text ranges)'));
    return;
  }

  // 1. Coverage Manifest table rows must not contain raw control chars or split on unescaped pipes
  const coverageSection = md.slice(md.indexOf('## Coverage Manifest'), md.indexOf('## Security Sink Cues'));
  const tableRows = coverageSection.split('\n').filter((line) => line.startsWith('| '));
  assert.equal(tableRows.length, 3, `expected header + 2 file rows, got:\n${coverageSection}`);
  for (const row of tableRows) {
    assert.equal(/[\r\t]/.test(row), false, `table row must not contain raw CR/tab: ${JSON.stringify(row)}`);
    const unescapedPipes = row.replace(/\\\|/g, '').split('|').length - 1;
    assert.equal(unescapedPipes, 7, `expected exactly 7 column pipes in row: ${row}`);
  }
  assert.ok(
    coverageSection.includes('| ``src/a`b\\|c\\td.js`` |'),
    `expected multi-backtick + escaped pipe + escaped tab in Coverage Manifest:\n${coverageSection}`
  );
  assert.ok(
    coverageSection.includes('| `` `bad\\|pipe\\r\\n\\tfile` `` |'),
    `expected escaped CR/LF/tab + pipe + padded backtick-safe span in Coverage Manifest:\n${coverageSection}`
  );

  // 2. Security Sink Cues and Changed Hunks heading use safe multi-backtick code spans and escaped control chars
  const sinkSection = md.slice(md.indexOf('## Security Sink Cues'), md.indexOf('## Collapsed Pure Moves'));
  assert.ok(sinkSection.includes('- ``src/a`b|c\\td.js`` — `eval@L1`'), `unexpected Security Sink Cues:\n${sinkSection}`);
  assert.equal(/\t/.test(sinkSection), false, 'Security Sink Cues must not contain raw tab');

  const hunksSection = md.slice(md.indexOf('## Changed Hunks'), md.indexOf('## Elided / Unreviewed'));
  assert.ok(hunksSection.includes('### ``src/a`b|c\\td.js`` (untracked (new), +1/-0)'), `unexpected Changed Hunks heading:\n${hunksSection}`);

  // 3. Elided / Unreviewed bullet must stay on one line with escaped CR/LF/tab and safe code span
  const elidedSection = md.slice(md.indexOf('## Elided / Unreviewed'));
  const elidedBullets = elidedSection.split('\n').filter((line) => line.startsWith('- '));
  assert.equal(elidedBullets.length, 1, `expected single elision bullet:\n${elidedSection}`);
  assert.equal(/[\r\t]/.test(elidedBullets[0]), false, 'Elided bullet must not contain raw CR/tab');
  assert.ok(
    elidedBullets[0].startsWith('- `` `bad|pipe\\r\\n\\tfile` `` — binary file (no text ranges)'),
    `unexpected Elided bullet: ${elidedBullets[0]}`
  );
});

