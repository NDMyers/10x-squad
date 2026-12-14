'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { posixShell, requiresPosixShell, symlinkOrSkip } = require('./support/platform');

const packageRoot = path.resolve(__dirname, '..');
const cliPath = path.join(packageRoot, 'bin', '10x-squad.js');

const skillNames = [
  '10x-einstein-deliberation',
  '10x-peter-spec',
  '10x-linus-build',
  '10x-cobalt-review',
  '10x-sentinel-review',
  '10x-ralph-test',
  '10x-squad-configure-review-automation',
  '10x-squad-configure-tiers',
  '10x-squad-toggle-ui',
];

function walkFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

const {
  PERSONA_AGENTS,
  composeClaudePersonaAgent,
  composeAntigravityPersonaAgent,
  composeVivaldi,
  composePersonaAgents,
} = require('../lib/compose');
const { antigravityHomeMirrorAssets, detectShadowedSkills, installTenXSquad, uninstallTenXSquad } = require('../lib/installer');

// Same CLI-style args as runCli, but returns the structured install result so
// the shadow report can be asserted directly rather than scraped from stderr.
function runInstall(args, workspace) {
  const harnessIndex = args.indexOf('--harness');
  return installTenXSquad({
    directory: workspace,
    cwd: workspace,
    harness: harnessIndex === -1 ? undefined : args[harnessIndex + 1],
  });
}

function skillAssets(skillsRoot) {
  return skillNames.flatMap((skillName) => {
    const skillDir = path.join(packageRoot, 'assets', 'skills', skillName);
    return walkFiles(skillDir).map((source) => ({
      source,
      target: path.posix.join(skillsRoot, skillName, path.relative(skillDir, source).split(path.sep).join('/')),
    }));
  });
}

// Mirrors lib/installer.js's per-harness manifest literally, so a manifest
// change has to be made in two places on purpose rather than drift silently.
const harnessAssets = {
  copilot: [
    { contents: () => composeVivaldi('copilot'), target: path.posix.join('.github', 'agents', '10x-squad.agent.md') },
    ...composePersonaAgents().map((agent) => ({
      contents: agent.contents,
      target: path.posix.join('.github', 'agents', `${agent.name}.agent.md`),
    })),
    ...skillAssets(path.posix.join('.github', 'skills')),
  ],
  codex: [
    {
      contents: () => composeVivaldi('codex'),
      target: path.posix.join('.agents', 'skills', '10x-squad-vivaldi', 'SKILL.md'),
    },
    {
      source: path.join(packageRoot, 'assets', 'vivaldi', 'openai.yaml'),
      target: path.posix.join('.agents', 'skills', '10x-squad-vivaldi', 'agents', 'openai.yaml'),
    },
    ...skillAssets(path.posix.join('.agents', 'skills')),
  ],
  claude: [
    { contents: () => composeVivaldi('claude'), target: path.posix.join('.claude', 'skills', '10x-squad', 'SKILL.md') },
    ...Object.keys(PERSONA_AGENTS).map((persona) => ({
      contents: () => composeClaudePersonaAgent(persona),
      target: path.posix.join('.claude', 'agents', `${PERSONA_AGENTS[persona].name}.md`),
    })),
    ...skillAssets(path.posix.join('.claude', 'skills')),
  ],
  antigravity: [
    { contents: () => composeVivaldi('antigravity'), target: path.posix.join('.agents', 'skills', '10x-squad', 'SKILL.md') },
    ...Object.keys(PERSONA_AGENTS).map((persona) => ({
      contents: () => composeAntigravityPersonaAgent(persona),
      target: path.posix.join('.agents', 'agents', `${PERSONA_AGENTS[persona].name}.md`),
    })),
    ...skillAssets(path.posix.join('.agents', 'skills')),
  ],
};

const assets = Array.from(
  [...harnessAssets.copilot, ...harnessAssets.codex, ...harnessAssets.claude, ...harnessAssets.antigravity]
    .reduce((byTarget, asset) => {
      if (!byTarget.has(asset.target)) {
        byTarget.set(asset.target, asset);
      }
      return byTarget;
    }, new Map())
    .values()
);

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), '10x-squad-installer-'));
}

function runCli(args, cwd) {
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    encoding: 'utf8',
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result;
}

function expectedContent(asset) {
  return asset.contents ? asset.contents() : fs.readFileSync(asset.source, 'utf8');
}

function assertInstalledAssets(workspace, expected = assets) {
  for (const asset of expected) {
    const targetContent = fs.readFileSync(path.join(workspace, asset.target), 'utf8');
    assert.equal(targetContent, expectedContent(asset), asset.target);
  }
}

test('install writes 10x Squad assets into the current working directory by default', () => {
  const workspace = makeTempDir();

  runCli(['install'], workspace);

  assertInstalledAssets(workspace);
  assert.equal(fs.existsSync(path.join(workspace, '_cat')), false);
});

test('install --directory writes 10x Squad assets into the explicit target directory', () => {
  const cwd = makeTempDir();
  const workspace = path.join(cwd, 'target-project');
  fs.mkdirSync(workspace);

  runCli(['install', '--directory', workspace], cwd);

  assertInstalledAssets(workspace);
  assert.equal(fs.existsSync(path.join(workspace, '_cat')), false);
});

test('install --directory fails when the explicit target directory does not exist', () => {
  const cwd = makeTempDir();
  const workspace = path.join(cwd, 'missing-project');

  const result = spawnSync(process.execPath, [cliPath, 'install', '--directory', workspace], {
    cwd,
    encoding: 'utf8',
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Target directory does not exist/);
  assert.equal(fs.existsSync(workspace), false);
  assert.equal(fs.existsSync(path.join(cwd, '.github')), false);
});

test('rerunning install replaces owned assets and preserves unrelated workspace customizations', () => {
  const workspace = makeTempDir();
  const unrelatedAgent = path.join(workspace, '.github', 'agents', 'custom.agent.md');
  const unrelatedSkill = path.join(workspace, '.github', 'skills', 'custom-skill', 'SKILL.md');

  for (const asset of assets) {
    const target = path.join(workspace, asset.target);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, 'stale content\n');
  }
  fs.mkdirSync(path.dirname(unrelatedAgent), { recursive: true });
  fs.mkdirSync(path.dirname(unrelatedSkill), { recursive: true });
  fs.writeFileSync(unrelatedAgent, 'keep agent\n');
  fs.writeFileSync(unrelatedSkill, 'keep skill\n');

  runCli(['install'], workspace);

  assertInstalledAssets(workspace);
  assert.equal(fs.readFileSync(unrelatedAgent, 'utf8'), 'keep agent\n');
  assert.equal(fs.readFileSync(unrelatedSkill, 'utf8'), 'keep skill\n');
});

test('install rejects a symlinked owned target without modifying its external destination', (t) => {
  const workspace = makeTempDir();
  const external = path.join(makeTempDir(), 'external-control.js');
  fs.writeFileSync(external, 'do not overwrite\n');
  const target = path.join(workspace, '.10x-squad', 'runtime', 'control.js');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (!symlinkOrSkip(t, external, target)) return;

  const result = spawnSync(process.execPath, [cliPath, 'install', '--directory', workspace], {
    cwd: packageRoot,
    encoding: 'utf8',
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /symbolic link/i);
  assert.equal(fs.readFileSync(external, 'utf8'), 'do not overwrite\n');
});

test('install rejects a symlinked parent directory without writing outside the workspace', (t) => {
  const workspace = makeTempDir();
  const external = makeTempDir();
  // A junction needs no privilege on Windows and is still reported as a link.
  if (!symlinkOrSkip(t, external, path.join(workspace, '.github'), 'junction')) return;

  const result = spawnSync(process.execPath, [cliPath, 'install', '--directory', workspace], {
    cwd: packageRoot,
    encoding: 'utf8',
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /symbolic link/i);
  assert.deepEqual(fs.readdirSync(external), []);
});

test('install rechecks owned paths after creating the parent directory', (t) => {
  const workspace = makeTempDir();
  const outside = makeTempDir();
  t.after(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });
  const probe = path.join(workspace, 'probe');
  if (!symlinkOrSkip(t, outside, probe, 'junction')) return;
  fs.unlinkSync(probe);

  const runtime = path.join(workspace, '.10x-squad', 'runtime');
  const mkdir = fs.mkdirSync;
  t.mock.method(fs, 'mkdirSync', (directory, options) => {
    const result = mkdir(directory, options);
    if (directory === runtime) {
      fs.rmdirSync(runtime);
      fs.symlinkSync(outside, runtime, 'junction');
    }
    return result;
  });
  assert.throws(() => installTenXSquad({ directory: workspace }), /symbolic link/i);
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('install does not create or modify CAT installation files', () => {
  const workspace = makeTempDir();
  const catConfig = path.join(workspace, '_cat', 'config.yaml');
  const catArtifact = path.join(workspace, '_cat', 'artifacts', 'keep.md');

  fs.mkdirSync(path.dirname(catArtifact), { recursive: true });
  fs.writeFileSync(catConfig, 'not: valid: cat: config\n');
  fs.writeFileSync(catArtifact, 'preserve cat artifact\n');

  runCli(['install'], workspace);

  assertInstalledAssets(workspace);
  assert.equal(fs.readFileSync(catConfig, 'utf8'), 'not: valid: cat: config\n');
  assert.equal(fs.readFileSync(catArtifact, 'utf8'), 'preserve cat artifact\n');
});

test('configure-tiers skill installs as a complete package with nested resources', () => {
  const workspace = makeTempDir();

  runCli(['install'], workspace);

  const skillRoot = path.join(workspace, '.github', 'skills', '10x-squad-configure-tiers');
  for (const rel of [
    'SKILL.md',
    path.join('scripts', 'model-tier-config.js'),
    path.join('scripts', 'model-id-resolver.js'),
    path.join('scripts', 'routing-constants.js'),
    path.join('references', 'config-format.md'),
    path.join('references', 'model-resolution.md'),
    path.join('agents', 'openai.yaml'),
  ]) {
    assert.ok(fs.existsSync(path.join(skillRoot, rel)), `missing nested resource ${rel}`);
  }
});

test('every nested skill resource is copied byte-for-byte', () => {
  const workspace = makeTempDir();

  runCli(['install'], workspace);

  for (const skillName of skillNames) {
    const skillDir = path.join(packageRoot, 'assets', 'skills', skillName);
    for (const source of walkFiles(skillDir)) {
      const target = path.join(workspace, '.github', 'skills', skillName, path.relative(skillDir, source));
      assert.deepEqual(fs.readFileSync(target), fs.readFileSync(source), target);
    }
  }
});

test('asset enumeration is deterministic and sorted within each skill', () => {
  const script = "process.stdout.write(JSON.stringify(require('./lib/installer.js').assetsFor('all').map((a) => a.target)))";
  const runs = [0, 1].map(() => {
    const result = spawnSync(process.execPath, ['-e', script], { cwd: packageRoot, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  });
  assert.equal(runs[0], runs[1]);

  // Sortedness is a per-skill-directory invariant. Each harness installs the
  // same skills under its own root, so scope the check to one root at a time.
  const targets = JSON.parse(runs[0]);
  for (const skillsRoot of [path.posix.join('.github', 'skills'), path.posix.join('.agents', 'skills')]) {
    for (const skillName of skillNames) {
      const prefix = path.posix.join(skillsRoot, skillName) + '/';
      const inSkill = targets.filter((t) => t.startsWith(prefix));
      assert.ok(inSkill.length >= 1, `no assets enumerated for ${skillsRoot}/${skillName}`);
      assert.deepEqual(inSkill, [...inSkill].sort(), `assets for ${skillsRoot}/${skillName} must be sorted`);
    }
  }
});

test('reinstall preserves .10x-squad/model-routing.json and stays idempotent', () => {
  const workspace = makeTempDir();
  const configFile = path.join(workspace, '.10x-squad', 'model-routing.json');
  fs.mkdirSync(path.dirname(configFile), { recursive: true });
  fs.writeFileSync(configFile, '{"sentinel":"preserve-me"}\n');

  runCli(['install'], workspace);
  assert.equal(fs.readFileSync(configFile, 'utf8'), '{"sentinel":"preserve-me"}\n');

  runCli(['install'], workspace);
  assert.equal(fs.readFileSync(configFile, 'utf8'), '{"sentinel":"preserve-me"}\n');
  assertInstalledAssets(workspace);
});

// Copilot loads .github/skills, .agents/skills and .claude/skills all at once, so
// the same skill name under two roots is loaded twice and one copy shadows the
// other. A full install keeps them identical; these cover the drift cases.
const skillRoots = {
  copilot: path.posix.join('.github', 'skills'),
  codex: path.posix.join('.agents', 'skills'),
};

function staleCopy(workspace, root, skillName = '10x-squad-configure-tiers') {
  const target = path.join(workspace, root, skillName, 'SKILL.md');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, '# stale build\n');
}

test('a full install leaves both harness trees identical and reports no shadowing', () => {
  const workspace = makeTempDir();

  const result = runInstall(['install'], workspace);

  assert.deepEqual(result.shadowed, []);
});

test('a single-harness install reports the other root left behind at an older revision', () => {
  const workspace = makeTempDir();
  staleCopy(workspace, skillRoots.codex);

  const result = runInstall(['install', '--harness', 'copilot'], workspace);

  assert.equal(result.shadowed.length, 1);
  const [shadow] = result.shadowed;
  assert.equal(shadow.skillName, '10x-squad-configure-tiers');
  assert.deepEqual(shadow.staleRoots, [skillRoots.codex]);
  assert.deepEqual(
    shadow.copies.map((copy) => [copy.root, copy.current]),
    [[skillRoots.copilot, true], [skillRoots.codex, false]]
  );
});

test('copilotHomeMirrorAssets mirrors agents and complete skills to .copilot', () => {
  const { copilotHomeMirrorAssets } = require('../lib/installer');
  const mirrored = copilotHomeMirrorAssets();
  assert.equal(mirrored.length, 7 + skillAssets(path.posix.join('.copilot', 'skills')).length);
  assert.ok(mirrored.some((a) => a.target === path.posix.join('.copilot', 'agents', '10x-squad.agent.md')));
  assert.ok(mirrored.some((a) => a.target === path.posix.join('.copilot', 'agents', '10x-linus.agent.md')));
  assert.ok(mirrored.some((a) => a.target === path.posix.join(
    '.copilot', 'skills', '10x-squad-configure-tiers', 'scripts', 'model-tier-config.js'
  )));
});


test('reinstalling every harness clears a previously shadowed skill', () => {
  const workspace = makeTempDir();
  staleCopy(workspace, skillRoots.codex);

  assert.equal(runInstall(['install', '--harness', 'copilot'], workspace).shadowed.length, 1);
  assert.deepEqual(runInstall(['install'], workspace).shadowed, []);
});

test('a stale copy in .claude/skills shadows an install that did not include the Claude harness', () => {
  const workspace = makeTempDir();
  staleCopy(workspace, path.posix.join('.claude', 'skills'));

  const result = runInstall(['install', '--harness', 'copilot'], workspace);

  assert.equal(result.shadowed.length, 1);
  assert.deepEqual(result.shadowed[0].staleRoots, [path.posix.join('.claude', 'skills')]);
});

test('a full install rewrites a stale .claude/skills copy, so nothing is shadowed', () => {
  const workspace = makeTempDir();
  staleCopy(workspace, path.posix.join('.claude', 'skills'));

  const result = runInstall(['install'], workspace);

  assert.deepEqual(result.shadowed, []);
});

test('one stale copy alone is not reported — it shadows nothing', () => {
  const workspace = makeTempDir();
  staleCopy(workspace, skillRoots.codex);

  // No install: the Codex tree is the only copy present, so nothing is hidden.
  assert.deepEqual(detectShadowedSkills(workspace), []);
});

test('a missing file makes a copy stale, not merely edited bytes', () => {
  const workspace = makeTempDir();
  runInstall(['install'], workspace);
  fs.rmSync(path.join(workspace, skillRoots.codex, '10x-squad-configure-tiers', 'scripts', 'routing-constants.js'));

  const shadowed = detectShadowedSkills(workspace);

  assert.equal(shadowed.length, 1);
  assert.deepEqual(shadowed[0].staleRoots, [skillRoots.codex]);
});

test('the install command warns on stderr and still exits 0', () => {
  const workspace = makeTempDir();
  staleCopy(workspace, skillRoots.codex);

  const result = spawnSync(process.execPath, [cliPath, 'install', '--harness', 'copilot'], {
    cwd: workspace,
    encoding: 'utf8',
  });

  // Shadowing is a warning, never a failure: the requested install did succeed.
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /multiple discovery roots at different revisions/);
  assert.match(result.stderr, /10x-squad-configure-tiers/);
  assert.match(result.stderr, /\(STALE\)/);
  assert.match(result.stderr, /reloading will not clear it/);
  assert.match(result.stderr, /no --harness flag/);
});

test('a clean install prints no shadow warning', () => {
  const workspace = makeTempDir();

  const result = spawnSync(process.execPath, [cliPath, 'install'], { cwd: workspace, encoding: 'utf8' });

  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /discovery roots/);
});

test('install warns on a lone stale 10x-squad entrypoint and alongside a current one', (t) => {
  const workspace = makeTempDir();
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const stale = '.github/skills/10x-squad/SKILL.md';
  const unrelated = '.github/skills/third-party/SKILL.md';
  for (const file of [stale, unrelated]) {
    fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true });
    fs.writeFileSync(path.join(workspace, file), 'Older entrypoint\n');
  }
  for (const harness of ['copilot', 'claude']) {
    const result = runCli(['install', '--harness', harness], workspace);
    assert.match(result.stderr, /stale 10x-squad entrypoint: \.github\/skills\/10x-squad\/SKILL\.md/);
    assert.doesNotMatch(result.stderr, /third-party|\.claude\/skills/);
    assert.equal(fs.readFileSync(path.join(workspace, stale), 'utf8'), 'Older entrypoint\n');
  }
});

test('either current family render is recognized in any discovery root', (t) => {
  const workspace = makeTempDir();
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  for (const [root, family] of [['.claude', 'antigravity'], ['.agents', 'claude']]) {
    const file = path.join(workspace, root, 'skills', '10x-squad', 'SKILL.md');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, composeVivaldi(family).replace(/\n/g, '\r\n'));
  }
  assert.doesNotMatch(runCli(['install', '--harness', 'codex'], workspace).stderr, /stale 10x-squad entrypoint/);
});

test('bin value flags reject missing and option-like values without side effects', (t) => {
  const workspace = makeTempDir();
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const cli = (...args) => spawnSync(process.execPath, [cliPath, ...args], { encoding: 'utf8', cwd: workspace });
  for (const command of ['install', 'uninstall']) {
    for (const [flag, kind] of [['-d', 'path'], ['--directory', 'path'], ['--harness', 'name']]) {
      for (const tail of [[], ['--help'], ['-v']]) {
        const result = cli(command, flag, ...tail);
        assert.equal(result.status, 1, `${command} ${flag} ${tail.join(' ')}`);
        assert.ok(result.stderr.includes(`${flag} requires a ${kind}`), result.stderr);
      }
    }
  }
  for (const args of [['-d', '--help'], ['--directory', '--help']]) {
    const result = cli(...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /requires a path/);
  }
  assert.match(cli('--help').stdout, /^Usage:/);
  assert.match(cli('install', '--help').stdout, /^Usage:/);
  assert.deepEqual(fs.readdirSync(workspace), []);
});

test('uninstall removes every installed asset', () => {
  const workspace = makeTempDir();
  runCli(['install'], workspace);

  runCli(['uninstall'], workspace);

  for (const asset of assets) {
    assert.equal(fs.existsSync(path.join(workspace, asset.target)), false, asset.target);
  }
});

test('uninstall preserves .10x-squad/model-routing.json', () => {
  const workspace = makeTempDir();
  const configFile = path.join(workspace, '.10x-squad', 'model-routing.json');
  fs.mkdirSync(path.dirname(configFile), { recursive: true });
  fs.writeFileSync(configFile, '{"sentinel":"preserve-me"}\n');

  runCli(['install'], workspace);
  runCli(['uninstall'], workspace);

  // Routing configuration is user data, never part of the asset manifest.
  assert.equal(fs.readFileSync(configFile, 'utf8'), '{"sentinel":"preserve-me"}\n');
});

test('uninstall leaves unrelated agents and skills in shared roots alone', () => {
  const workspace = makeTempDir();
  const foreignSkill = path.join(workspace, '.github', 'skills', 'other-bundle-skill', 'SKILL.md');
  const foreignAgent = path.join(workspace, '.github', 'agents', 'other.agent.md');

  runCli(['install'], workspace);
  fs.mkdirSync(path.dirname(foreignSkill), { recursive: true });
  fs.writeFileSync(foreignSkill, 'keep me\n');
  fs.writeFileSync(foreignAgent, 'keep me\n');

  runCli(['uninstall'], workspace);

  assert.equal(fs.readFileSync(foreignSkill, 'utf8'), 'keep me\n');
  assert.equal(fs.readFileSync(foreignAgent, 'utf8'), 'keep me\n');
  // A shared root still holding another bundle's files must survive.
  assert.equal(fs.existsSync(path.join(workspace, '.github', 'skills')), true);
});

test('uninstall prunes roots it emptied', () => {
  const workspace = makeTempDir();
  runCli(['install'], workspace);

  runCli(['uninstall'], workspace);

  assert.equal(fs.existsSync(path.join(workspace, '.github')), false);
  assert.equal(fs.existsSync(path.join(workspace, '.agents')), false);
});

test('uninstall --harness removes only that harness tree', () => {
  const workspace = makeTempDir();
  runCli(['install'], workspace);

  runCli(['uninstall', '--harness', 'claude'], workspace);

  assert.equal(fs.existsSync(path.join(workspace, '.claude')), false);
  assertInstalledAssets(workspace, harnessAssets.copilot);
  assertInstalledAssets(workspace, harnessAssets.codex);
  assertInstalledAssets(workspace, harnessAssets.antigravity);
});

test('install --harness antigravity writes .agents/skills/10x-squad, .agents/agents/10x-*.md, and coexists with codex', () => {
  const workspace = makeTempDir();
  runCli(['install', '--harness', 'codex'], workspace);
  runCli(['install', '--harness', 'antigravity'], workspace);

  assertInstalledAssets(workspace, harnessAssets.codex);
  assertInstalledAssets(workspace, harnessAssets.antigravity);
  assert.equal(fs.existsSync(path.join(workspace, '.agents', 'skills', '10x-squad', 'SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(workspace, '.agents', 'agents', '10x-einstein.md')), true);

  runCli(['uninstall', '--harness', 'codex'], workspace);
  assert.equal(fs.existsSync(path.join(workspace, '.agents', 'skills', '10x-squad-vivaldi')), false);
  assertInstalledAssets(workspace, harnessAssets.antigravity);

  runCli(['uninstall', '--harness', 'antigravity'], workspace);
  assert.equal(fs.existsSync(path.join(workspace, '.agents')), false);
});

test('antigravityHomeMirrorAssets mirrors Antigravity entrypoint, personas, and skills under .gemini/config', () => {
  const mirrorTargets = new Set(antigravityHomeMirrorAssets().map((asset) => asset.target));
  assert.ok(mirrorTargets.has('.gemini/config/skills/10x-squad/SKILL.md'));
  assert.ok(mirrorTargets.has('.gemini/config/agents/10x-einstein.md'));
  assert.ok(mirrorTargets.has('.gemini/config/skills/10x-linus-build/SKILL.md'));
});

test('home mirror manifests keep workspace bytes and order, and uninstall only owned files', (t) => {
  const workspace = makeTempDir();
  const home = makeTempDir();
  t.after(() => {
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });
  t.mock.method(os, 'homedir', () => home);
  const { assetsFor, copilotHomeMirrorAssets } = require('../lib/installer');
  const mirrors = [copilotHomeMirrorAssets(), antigravityHomeMirrorAssets()];
  for (const [index, [harness, workspaceRoot, homeRoot]] of [
    ['copilot', '.github', '.copilot'], ['antigravity', '.agents', '.gemini/config'],
  ].entries()) {
    const expected = harnessAssets[harness].map((asset) => ({
      target: homeRoot + asset.target.slice(workspaceRoot.length), content: expectedContent(asset),
    }));
    assert.deepEqual(mirrors[index].map((asset) => ({ target: asset.target, content: expectedContent(asset) })), expected);
  }
  const mirrorTargets = mirrors.flat().map(({ target }) => target);
  assert.ok(assetsFor('all', { targetDirectory: workspace }).every(({ target }) => !mirrorTargets.includes(target)));
  const result = installTenXSquad({ directory: home });
  assert.deepEqual(result.installed.slice(-mirrorTargets.length), mirrorTargets);
  assertInstalledAssets(home, mirrors.flat());
  const unrelated = path.join(home, '.copilot', 'agents', 'unrelated.agent.md');
  fs.writeFileSync(unrelated, 'local customization');
  uninstallTenXSquad({ directory: home });
  assert.ok(mirrorTargets.every((target) => !fs.existsSync(path.join(home, target))));
  assert.equal(fs.readFileSync(unrelated, 'utf8'), 'local customization');
});

test('fresh install deploys the standalone dashboard renderer and source-only sync tracks it', { skip: requiresPosixShell() }, (t) => {
  const workspace = makeTempDir();
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  runCli(['install', '--harness', 'all'], workspace);
  const renderer = '.10x-squad/runtime/dashboard-html.js';
  assert.deepEqual(fs.readFileSync(path.join(workspace, renderer)), fs.readFileSync(path.join(packageRoot, 'assets/runtime/dashboard-html.js')));
  fs.writeFileSync(path.join(workspace, 'project.json'), JSON.stringify({
    slug: 'deployed', title: 'Deployed renderer', phase: 'TRIAGE', status: 'active', tier: 'lite',
    updated_at: '2026-12-06T00:00:00.000Z', next_action: 'Choose a tier.',
  }));
  const installed = (args) => spawnSync(process.execPath, args, { cwd: workspace, encoding: 'utf8', env: { ...process.env, NODE_PATH: '' } });
  const html = installed(['.10x-squad/runtime/control.js', 'render-board', '--project', '.', '--format', 'html']);
  assert.equal(html.status, 0, html.stderr);
  assert.match(html.stdout, /"title":"Deployed renderer"/);
  const skillRoot = '.github/skills/10x-squad-configure-tiers/scripts';
  const routing = installed(['-e', `
    const config = require('./${skillRoot}/model-tier-config.js');
    require('./${skillRoot}/model-id-resolver.js');
    const profile = { assignments: config.expandDefaultAll('fixture-model') };
    const workspaceConfig = config.upsertProfile(null, 'copilot-cli', profile, new Date().toISOString());
    console.log(config.resolve({ workspaceConfig, harness: 'copilot-cli', tier: 'lite', persona: 'linus' }).model);
  `]);
  assert.equal(routing.status, 0, routing.stderr);
  assert.equal(routing.stdout.trim(), 'fixture-model');

  const checkSync = () => spawnSync(posixShell(), [path.join(packageRoot, 'evals', 'check-sync.sh'), '--source-only'], {
    cwd: workspace, encoding: 'utf8', env: { ...process.env, SQUAD_ROOT: workspace },
  });
  const current = checkSync();
  assert.equal(current.status, 0, current.stdout + current.stderr);
  assert.match(current.stdout, /dashboard-html\.js: live == assets/);
  fs.rmSync(path.join(workspace, renderer));
  const missing = checkSync();
  assert.equal(missing.status, 1, missing.stdout + missing.stderr);
  assert.match(missing.stdout, /dashboard-html\.js: missing/);
});

test('targeted uninstall removes the shared runtime when no installed harness remains', () => {
  const workspace = makeTempDir();
  runCli(['install', '--harness', 'copilot'], workspace);

  runCli(['uninstall', '--harness', 'copilot'], workspace);

  assert.equal(fs.existsSync(path.join(workspace, '.github')), false);
  assert.equal(fs.existsSync(path.join(workspace, '.10x-squad', 'runtime')), false);
});

test('uninstall is idempotent and succeeds when nothing is installed', () => {
  const workspace = makeTempDir();

  const first = runCli(['uninstall'], workspace);
  assert.match(first.stdout, /Removed 0 10x Squad asset\(s\)/);

  runCli(['install'], workspace);
  runCli(['uninstall'], workspace);
  runCli(['uninstall'], workspace);
});

test('uninstall rejects an unknown harness without removing anything', () => {
  const workspace = makeTempDir();
  runCli(['install'], workspace);

  const result = spawnSync(process.execPath, [cliPath, 'uninstall', '--harness', 'nonsense'], {
    cwd: workspace,
    encoding: 'utf8',
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unknown harness: nonsense/);
  assertInstalledAssets(workspace);
});

test('package remains independent from @corpay/ai-dlc-toolkit', () => {
  const packageJson = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));

  assert.equal(packageJson.name, '10x-squad');
  assert.deepEqual(packageJson.bin, { '10x-squad': 'bin/10x-squad.js' });
  assert.equal(Object.hasOwn(packageJson, 'dependencies'), false);
});

test('install --harness copilot writes only the Copilot tree', () => {
  const workspace = makeTempDir();

  runCli(['install', '--harness', 'copilot'], workspace);

  assertInstalledAssets(workspace, harnessAssets.copilot);
  assert.equal(fs.existsSync(path.join(workspace, '.github')), true);
  assert.equal(fs.existsSync(path.join(workspace, '.agents')), false);
});

test('install --harness codex writes only the Codex tree', () => {
  const workspace = makeTempDir();

  runCli(['install', '--harness', 'codex'], workspace);

  assertInstalledAssets(workspace, harnessAssets.codex);
  assert.equal(fs.existsSync(path.join(workspace, '.agents')), true);
  assert.equal(fs.existsSync(path.join(workspace, '.github')), false);
  assert.equal(fs.existsSync(path.join(workspace, '.claude')), false);
});

test('install --harness claude writes only the Claude Code tree', () => {
  const workspace = makeTempDir();

  runCli(['install', '--harness', 'claude'], workspace);

  assertInstalledAssets(workspace, harnessAssets.claude);
  assert.equal(fs.existsSync(path.join(workspace, '.claude', 'skills', '10x-squad', 'SKILL.md')), true);
  for (const persona of Object.values(PERSONA_AGENTS)) {
    assert.equal(fs.existsSync(path.join(workspace, '.claude', 'agents', `${persona.name}.md`)), true, persona.name);
  }
  assert.equal(fs.existsSync(path.join(workspace, '.10x-squad', 'runtime', 'surface.js')), true);
  assert.equal(fs.existsSync(path.join(workspace, '.github')), false);
  assert.equal(fs.existsSync(path.join(workspace, '.agents')), false);
});

test('installed review handoffs retain full base-specific diff evidence and Sentinel stays read-only', () => {
  const installations = [
    {
      harness: 'copilot',
      vivaldi: path.join('.github', 'agents', '10x-squad.agent.md'),
      sentinel: path.join('.github', 'agents', '10x-sentinel.agent.md'),
      tools: /^tools:\n  - "read"\n  - "search"\n  - "marrow\/\*"$/m,
    },
    {
      harness: 'claude',
      vivaldi: path.join('.claude', 'skills', '10x-squad', 'SKILL.md'),
      sentinel: path.join('.claude', 'agents', '10x-sentinel.md'),
      tools: /^tools: Read, Grep, Glob$/m,
    },
    {
      harness: 'antigravity',
      vivaldi: path.join('.agents', 'skills', '10x-squad', 'SKILL.md'),
      sentinel: path.join('.agents', 'agents', '10x-sentinel.md'),
      tools: /^tools:\n  - read_file$/m,
    },
  ];

  assert.deepEqual(PERSONA_AGENTS.sentinel.tools, ['read', 'search', 'marrow/*']);
  for (const installation of installations) {
    const workspace = makeTempDir();
    runCli(['install', '--harness', installation.harness], workspace);

    const handoff = fs.readFileSync(path.join(workspace, installation.vivaldi), 'utf8');
    assert.match(handoff, /complete literal diff against the exact declared base SHA/i, installation.harness);
    assert.match(handoff, /Label the diff with that SHA/i, installation.harness);
    assert.match(handoff, /including new files/i, installation.harness);
    assert.match(handoff, /If the complete diff cannot be supplied, disclose that the evidence is incomplete/i, installation.harness);
    assert.match(handoff, /stop without guessing or substituting another revision/i, installation.harness);

    const sentinel = fs.readFileSync(path.join(workspace, installation.sentinel), 'utf8');
    const frontmatter = sentinel.match(/^---\n([\s\S]*?)\n---/)[1];
    assert.match(frontmatter, installation.tools, `${installation.harness} Sentinel tools`);
    assert.doesNotMatch(frontmatter, /execute|Bash|run_command|manage_task|terminal/i, `${installation.harness} Sentinel must not have shell access`);
  }
});

test('a Claude install never writes Claude Code settings', () => {
  // Permission for the runtime comes from the skill's allowed-tools, so the
  // installer has no reason to touch the user's .claude/settings*.json.
  const workspace = makeTempDir();
  fs.mkdirSync(path.join(workspace, '.claude'));
  fs.writeFileSync(path.join(workspace, '.claude', 'settings.json'), '{"keep":true}\n');

  runCli(['install', '--harness', 'claude'], workspace);
  runCli(['uninstall', '--harness', 'claude'], workspace);

  assert.equal(fs.readFileSync(path.join(workspace, '.claude', 'settings.json'), 'utf8'), '{"keep":true}\n');
  assert.equal(fs.existsSync(path.join(workspace, '.claude', 'settings.local.json')), false);
  assert.equal(fs.existsSync(path.join(workspace, '.claude', 'agents')), false, 'emptied agents dir is pruned');
});

test('uninstalling Claude keeps the runtime while another harness remains', () => {
  const workspace = makeTempDir();

  runCli(['install', '--harness', 'claude'], workspace);
  runCli(['install', '--harness', 'codex'], workspace);
  runCli(['uninstall', '--harness', 'claude'], workspace);

  assert.equal(fs.existsSync(path.join(workspace, '.claude')), false);
  assert.equal(fs.existsSync(path.join(workspace, '.10x-squad', 'runtime', 'control.js')), true);
  assertInstalledAssets(workspace, harnessAssets.codex);
});

test('install defaults to every harness', () => {
  const workspace = makeTempDir();

  runCli(['install'], workspace);

  assertInstalledAssets(workspace);
  assert.equal(fs.existsSync(path.join(workspace, '.github', 'agents', '10x-squad.agent.md')), true);
  assert.equal(fs.existsSync(path.join(workspace, '.agents', 'skills', '10x-squad-vivaldi', 'SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(workspace, '.agents', 'skills', '10x-squad', 'SKILL.md')), true);
  assert.equal(fs.existsSync(path.join(workspace, '.agents', 'agents', '10x-einstein.md')), true);
  assert.equal(fs.existsSync(path.join(workspace, '.claude', 'skills', '10x-squad', 'SKILL.md')), true);
});

test('install rejects an unknown harness without writing anything', () => {
  const workspace = makeTempDir();

  const result = spawnSync(process.execPath, [cliPath, 'install', '--harness', 'nonsense'], {
    cwd: workspace,
    encoding: 'utf8',
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Unknown harness: nonsense/);
  assert.equal(fs.existsSync(path.join(workspace, '.github')), false);
  assert.equal(fs.existsSync(path.join(workspace, '.agents')), false);
});

test('Codex install ships no .codex/agents definitions', () => {
  // spawn_agent exposes no agent-name parameter, so custom agent TOMLs are not
  // addressable dispatch targets (docs/codex-harness-spike.md, C10). Shipping
  // them would install files nothing can reach.
  const workspace = makeTempDir();

  runCli(['install', '--harness', 'codex'], workspace);

  assert.equal(fs.existsSync(path.join(workspace, '.codex')), false);
});
