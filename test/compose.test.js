'use strict';

// Vivaldi's doctrine has one source (assets/vivaldi/core.md) and two harness
// entrypoints composed from it. These tests hold the composition honest: the
// shared body must be genuinely shared, and each dispatch section must carry
// only its own surface's contract.

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const {
  composeVivaldi,
  composePersonaAgent,
  composePersonaAgents,
  composeClaudePersonaAgent,
  composeAntigravityPersonaAgent,
  ANTIGRAVITY_TOOL_MAP,
  harnessEntrypoints,
  PERSONA_AGENTS,
} = require('../lib/compose');

const vivaldiRoot = path.resolve(__dirname, '..', 'assets', 'vivaldi');

function frontmatterAndBody(raw) {
  const m = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  assert.ok(m, 'composed entrypoint must have YAML frontmatter');
  return { frontmatter: m[1], body: m[2] };
}

test('composition is deterministic', () => {
  for (const harness of Object.keys(harnessEntrypoints)) {
    assert.equal(composeVivaldi(harness), composeVivaldi(harness), `${harness} composition must be stable`);
  }
});

test('an unknown harness is rejected rather than silently composed', () => {
  assert.throws(() => composeVivaldi('gemini'), /Unknown Vivaldi harness: gemini/);
});

test('core.md carries the dispatch marker and no dispatch content of its own', () => {
  const core = fs.readFileSync(path.join(vivaldiRoot, 'core.md'), 'utf8');

  assert.ok(core.includes('{{DISPATCH}}\n'), 'core.md must contain the {{DISPATCH}} marker');
  assert.ok(!core.includes('## Model Routing'), 'core.md must not carry a Model Routing section');
});

test('every harness entrypoint shares the same core body', () => {
  const core = fs.readFileSync(path.join(vivaldiRoot, 'core.md'), 'utf8');
  const [shared] = core.split('{{DISPATCH}}\n');

  for (const harness of Object.keys(harnessEntrypoints)) {
    const { body } = frontmatterAndBody(composeVivaldi(harness));
    assert.ok(body.startsWith(shared), `${harness} entrypoint must start with the shared core body`);
  }
});

test('each entrypoint composes in exactly one Model Routing section', () => {
  for (const harness of Object.keys(harnessEntrypoints)) {
    const { body } = frontmatterAndBody(composeVivaldi(harness));
    const occurrences = body.split('## Model Routing').length - 1;
    assert.equal(occurrences, 1, `${harness} must have exactly one Model Routing section`);
    assert.ok(!body.includes('{{DISPATCH}}'), `${harness} must not leak the dispatch marker`);
  }
});

for (const [family, mismatch, nativeEnv, foreignEnv, key] of [
  ['claude', 'NOT_CLAUDE_CODE', { CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli' }, { ANTIGRAVITY_APP_DATA_DIR: 'antigravity-cli' }, 'claude-cli'],
  ['antigravity', 'NOT_ANTIGRAVITY', { ANTIGRAVITY_APP_DATA_DIR: 'antigravity' }, { CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli' }, 'antigravity-desktop'],
]) {
  test(`${family} puts the family guard and one-line redirect before the introduction`, () => {
    const { body } = frontmatterAndBody(composeVivaldi(family));
    const guard = body.indexOf('## Startup Surface Guard');
    const intro = body.indexOf('On first invocation,');
    assert.ok(guard >= 0 && guard < intro);
    const guardText = body.slice(guard, body.indexOf('## Model Routing'));
    const suffix = `runtime/control.js detect-surface --family ${family}`;
    assert.ok(guardText.includes(`node .10x-squad/${suffix}`));
    assert.ok(guardText.includes(`Only if the workspace script is absent, use \`node ~/.10x-squad/${suffix}\``));
    const redirect = guardText.split('\n').find((line) => line.includes(mismatch));
    assert.match(redirect, /stop and show only: “This is the .* entrypoint\. Use Copilot: `\/agent 10x-squad`, or Codex: `\$10x-squad-vivaldi`\.”$/);
    assert.match(guardText, /keep the returned harness as `<detected-surface>`, then continue to Vivaldi's introduction/);
    assert.match(guardText, /Any other outcome → continue to Vivaldi's introduction without a routing key/);
    assert.match(body, /Unverified surface — before the first resolver call[\s\S]+stop and report `error`, `message`, and `signals`/);
    assert.match(body, /--harness <detected-surface>/);

    const control = path.join(vivaldiRoot, '..', 'runtime', 'control.js');
    const detect = (env) => {
      const result = spawnSync(process.execPath, [control, 'detect-surface', '--family', family], { env, encoding: 'utf8' });
      assert.equal(result.stderr, '');
      return { status: result.status, ...JSON.parse(result.stdout) };
    };
    const native = detect(nativeEnv);
    assert.equal(native.status, 0);
    assert.equal(native.harness, key);
    const foreign = detect(foreignEnv);
    assert.equal(foreign.status, 1);
    assert.equal(foreign.error, mismatch);
  });
}

test('shared trace gates invoke the installed deterministic runtime', () => {
  const core = fs.readFileSync(path.join(vivaldiRoot, 'core.md'), 'utf8');

  assert.match(core, /node \.10x-squad\/runtime\/control\.js validate-handoff/);
  assert.match(core, /gate-plan\.json/);
  assert.match(core, /gate-build\.json/);
  assert.match(core, /nonzero exit/i);
  assert.doesNotMatch(core, /Vivaldi runs a \*\*mechanical\*\* check — string-match/);
});

test('project state is validated and the registry is generated rather than manually edited', () => {
  const core = fs.readFileSync(path.join(vivaldiRoot, 'core.md'), 'utf8');

  assert.match(core, /project\.json/);
  assert.match(core, /control\.js validate-project/);
  assert.match(core, /control\.js transition-project/);
  assert.match(core, /control\.js generate-registry/);
  assert.doesNotMatch(core, /Append a row to `10x-squad-artifacts\/PROJECTS\.md`/);
  assert.doesNotMatch(core, /Update `PROJECTS\.md` status column/);
});

test('Vivaldi state transitions follow the runtime phase graph', () => {
  const core = fs.readFileSync(path.join(vivaldiRoot, 'core.md'), 'utf8');

  assert.match(core, /INTAKE.*to PLAN before dispatching Peter/is);
  assert.match(core, /PLAN.*to BUILD/is);
  assert.match(core, /BUILD.*to REVIEW before dispatching reviewers/is);
  assert.match(core, /REVIEW.*to TEST or DELIVER/is);
  assert.match(core, /TEST.*to DELIVER/is);
  const saveSpec = core.indexOf('save spec to `projects/{task-slug}/spec.md`');
  const runPlanGate = core.indexOf('run the PLAN trace gate');
  assert.notEqual(saveSpec, -1, 'spec persistence instruction must exist');
  assert.notEqual(runPlanGate, -1, 'PLAN trace gate instruction must exist');
  assert.ok(saveSpec < runPlanGate, 'spec must exist before PLAN validation');
});

test('no entrypoint pins a parent model', () => {
  for (const harness of Object.keys(harnessEntrypoints)) {
    const { frontmatter } = frontmatterAndBody(composeVivaldi(harness));
    assert.ok(!/^model\s*:/m.test(frontmatter), `${harness} parent model must stay manually selected`);
  }
});

test('the Codex entrypoint is named as a skill and the Copilot one as an agent', () => {
  const codex = frontmatterAndBody(composeVivaldi('codex'));
  const copilot = frontmatterAndBody(composeVivaldi('copilot'));

  assert.match(codex.frontmatter, /^name: 10x-squad-vivaldi$/m);
  assert.match(copilot.frontmatter, /^name: 10x-squad$/m);
  assert.match(frontmatterAndBody(composeVivaldi('claude')).frontmatter, /^name: 10x-squad$/m);
  assert.match(frontmatterAndBody(composeVivaldi('antigravity')).frontmatter, /^name: 10x-squad$/m);
});

test('dispatch sections do not cross surfaces', () => {
  const codex = composeVivaldi('codex');
  const copilot = composeVivaldi('copilot');

  // Copilot's actuators must not appear in the Codex contract.
  for (const copilotOnly of ['runSubagent', 'copilot-cli', 'context_tier` argument']) {
    assert.ok(!codex.includes(copilotOnly), `Codex entrypoint must not reference ${copilotOnly}`);
  }

  // ...and Codex's must not appear in Copilot's.
  for (const codexOnly of ['spawn_agent', 'codex-app', 'wait_agent']) {
    assert.ok(!copilot.includes(codexOnly), `Copilot entrypoint must not reference ${codexOnly}`);
  }

  // Claude Code's and Antigravity's actuators and surfaces must not leak into Copilot/Codex, nor theirs into Claude/Antigravity.
  const claude = composeVivaldi('claude');
  const antigravity = composeVivaldi('antigravity');
  for (const claudeOnly of ['subagent_type', 'claude-desktop', 'claude-cli', 'detect-surface']) {
    assert.ok(!copilot.includes(claudeOnly), `Copilot entrypoint must not reference ${claudeOnly}`);
    assert.ok(!codex.includes(claudeOnly), `Codex entrypoint must not reference ${claudeOnly}`);
  }
  for (const agyOnly of ['antigravity-cli', 'antigravity-desktop', 'invoke_subagent']) {
    assert.ok(!copilot.includes(agyOnly), `Copilot entrypoint must not reference ${agyOnly}`);
    assert.ok(!codex.includes(agyOnly), `Codex entrypoint must not reference ${agyOnly}`);
    assert.ok(!claude.includes(agyOnly), `Claude entrypoint must not reference ${agyOnly}`);
  }
  for (const foreign of ['runSubagent', 'spawn_agent', 'wait_agent', 'codex-app', 'copilot-cli']) {
    assert.ok(!claude.includes(foreign), `Claude entrypoint must not reference ${foreign}`);
    assert.ok(!antigravity.includes(foreign), `Antigravity entrypoint must not reference ${foreign}`);
  }
  for (const claudeOnly of ['subagent_type', 'claude-desktop', 'claude-cli']) {
    assert.ok(!antigravity.includes(claudeOnly), `Antigravity entrypoint must not reference ${claudeOnly}`);
  }
});

test('composition is identical whatever the checkout line endings are', () => {
  // A Windows checkout with core.autocrlf=true must compose the same bytes.
  const fsModule = require('node:fs');
  const original = fsModule.readFileSync;
  const expected = Object.keys(harnessEntrypoints).map((harness) => composeVivaldi(harness));
  fsModule.readFileSync = function crlf(file, ...rest) {
    const content = original.call(this, file, ...rest);
    return typeof content === 'string' ? content.replace(/\n/g, '\r\n') : content;
  };
  try {
    const actual = Object.keys(harnessEntrypoints).map((harness) => composeVivaldi(harness));
    assert.deepEqual(actual, expected);
  } finally {
    fsModule.readFileSync = original;
  }
});

test('the Codex dispatch contract separates surface detection from call shape', () => {
  const codex = composeVivaldi('codex');

  // Probe I2: both surfaces default to the v1 toolset and either can be moved to
  // v2 by a flag, so the call shape does NOT follow from the surface. Conflating
  // them would be wrong on both surfaces at once.
  assert.match(codex, /Detect each separately\. Neither predicts the other\./);

  // v1 has no task_name and its wait is keyed by the returned agent_id, which is
  // unrecoverable once discarded (no list_agents on that toolset).
  assert.match(codex, /no `task_name` parameter/, 'must state that v1 has no task_name');
  assert.match(codex, /agent_id/, 'must state how a v1 child is collected');

  // The two signals that do NOT discriminate — both surfaces resolve the same
  // binary on PATH and report the same version.
  assert.match(
    codex,
    /Do not use the `codex` binary path or `codex --version` to identify the surface/,
    'must rule out the two signals that failed in Probe F7'
  );
});

test('the Codex dispatch contract states its surface limits', () => {
  const codex = composeVivaldi('codex');

  // Each of these is a spike finding that must survive editing.
  assert.match(codex, /--harness <detected-surface>/, 'must resolve with the detected surface, not a hardcoded key');
  assert.match(codex, /CODEX_INTERNAL_ORIGINATOR_OVERRIDE/, 'must state the surface discriminator (C11)');
  assert.match(codex, /root session only/i, 'must require the root session (max_depth defaults to 1)');
  assert.match(codex, /model.*and.*reasoning_effort.*must exist/i, 'must gate on the actuator existing, not on a feature flag');
  assert.match(codex, /no agent-name or `agent_type` parameter/i, 'must state that custom agent TOMLs are unaddressable');
  assert.match(codex, /Never claim executed-model verification on Codex/i, 'must forbid claiming identity verification');
  assert.match(codex, /`context_tier` has no Codex analog|context_tier` resolves to `auto`/, 'must neutralize context_tier');
});

test('composed review handoffs give Sentinel the complete literal diff and its exact base SHA', () => {
  for (const harness of Object.keys(harnessEntrypoints)) {
    const composed = composeVivaldi(harness);
    assert.match(composed, /complete literal diff against the exact declared base SHA/i, `${harness} must require a literal base-specific diff`);
    assert.match(composed, /Label the diff with that SHA/i, `${harness} must label the diff provenance`);
    assert.match(composed, /changed-file names, summaries, or spec-derived descriptions are not substitutes/i);
    assert.match(composed, /including new files/i);
    assert.match(composed, /If the complete diff cannot be supplied, disclose that the evidence is incomplete/i);
    assert.match(composed, /if it cannot be established, stop without guessing or substituting another revision/i);
    assert.match(composed, /^\| \*\*Sentinel\*\* \|.*\| Changed-file set \+ complete literal diff labeled with the exact declared base SHA \(see Step 5\) \|/m,
      `${harness} context matrix must permit Sentinel's diff evidence`);
  }
});

test('composePersonaAgents produces six scoped Copilot subagents with minimal tools and no MCP inheritance', () => {
  const agents = composePersonaAgents();
  assert.equal(agents.length, 6);
  assert.deepEqual(
    agents.map((a) => a.persona).sort(),
    Object.keys(PERSONA_AGENTS).sort()
  );

  for (const { persona, name, contents } of agents) {
    assert.equal(name, `10x-${persona}`);
    const { frontmatter, body } = frontmatterAndBody(contents());
    assert.match(frontmatter, new RegExp(`^name: ${name}$`, 'm'));
    assert.match(frontmatter, /^user-invocable: false$/m);
    assert.match(frontmatter, /^agents: \[\]$/m);
    assert.match(frontmatter, /^tools:\n(?:\s+-\s+\S+\n)+/m);
    assert.doesNotMatch(frontmatter, /github-mcp|atlassian|figma|lucid/i);
    assert.ok(body.trim().length > 100, `${name} body must carry the persona skill body`);
  }

  // Linus and Ralph get edit + execute; Cobalt is read + search + execute; Sentinel is read + search only
  const linusFm = frontmatterAndBody(composePersonaAgent('linus')).frontmatter;
  assert.match(linusFm, /- "edit"/);
  assert.match(linusFm, /- "execute"/);

  const cobaltFm = frontmatterAndBody(composePersonaAgent('cobalt')).frontmatter;
  assert.doesNotMatch(cobaltFm, /- "edit"/);
  assert.match(cobaltFm, /- "execute"/);

  const sentinelFm = frontmatterAndBody(composePersonaAgent('sentinel')).frontmatter;
  assert.doesNotMatch(sentinelFm, /- "edit"/);
  assert.doesNotMatch(sentinelFm, /- "execute"/);

  const claudeSentinelFm = frontmatterAndBody(composeClaudePersonaAgent('sentinel')).frontmatter;
  assert.match(claudeSentinelFm, /^tools: Read, Grep, Glob$/m);
  assert.doesNotMatch(claudeSentinelFm, /\bBash\b/);

  const antigravitySentinelFm = frontmatterAndBody(composeAntigravityPersonaAgent('sentinel')).frontmatter;
  assert.doesNotMatch(antigravitySentinelFm, /run_command|manage_task|edit_file|write_file/);

  for (const [persona, spec] of Object.entries(PERSONA_AGENTS)) {
    const agyFm = frontmatterAndBody(composeAntigravityPersonaAgent(persona)).frontmatter;
    assert.match(agyFm, /^subagent: true$/m);
    assert.match(agyFm, /^mainAgent: false$/m);
    for (const tool of spec.tools) {
      for (const mapped of ANTIGRAVITY_TOOL_MAP[tool] || []) {
        assert.match(agyFm, new RegExp(`^  - ${mapped}$`, 'm'));
      }
    }
  }
});
