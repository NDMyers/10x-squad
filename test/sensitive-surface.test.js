'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { hasSensitiveSurface } = require('../assets/runtime/context-packet');
const { advancePhase } = require('../assets/runtime/phase-runner');
const { inspectProjectBoard } = require('../assets/runtime/workflow-board');

const tempDirs = [];
test.after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenx-sensitive-'));
  tempDirs.push(dir);
  return dir;
}

function buildSpec(sensitiveBlock) {
  return [
    '## Summary',
    'Test sensitive surface routing.',
    '',
    '## Architecture',
    'Single service update.',
    '',
    '## File Plan (file path + one-line change description each)',
    '- `src/service.js` — Service update',
    '',
    '## Acceptance Criteria',
    '1. (AC1) Works cleanly.',
    '',
    sensitiveBlock,
  ].join('\n');
}

test('AC5: hasSensitiveSurface distinguishes substantive declarations from absent/placeholder/fenced headings', () => {
  assert.equal(hasSensitiveSurface(buildSpec('')), false);
  assert.equal(hasSensitiveSurface(buildSpec('## Sensitive Surface\n')), false);
  assert.equal(hasSensitiveSurface(buildSpec('## Sensitive Surface\n   \n\t\n')), false);
  assert.equal(hasSensitiveSurface(buildSpec('## Sensitive Surface\nNone\n')), false);
  assert.equal(hasSensitiveSurface(buildSpec('## Sensitive Surface\nNone.\n')), false);
  assert.equal(hasSensitiveSurface(buildSpec('## Sensitive Surface\nN/A\n')), false);
  assert.equal(hasSensitiveSurface(buildSpec('## Sensitive Surface\n- None\n')), false);
  assert.equal(
    hasSensitiveSurface(buildSpec('## Sensitive Surface\nNone — pure documentation and formatting change.\n')),
    false
  );
  assert.equal(
    hasSensitiveSurface(buildSpec('## Sensitive Surface\nNo sensitive surfaces touched.\n')),
    false
  );

  // Heading inside fenced code block MUST NOT trigger
  assert.equal(
    hasSensitiveSurface(
      buildSpec(['## Notes', '```markdown', '## Sensitive Surface', '- auth/login.js — example', '```'].join('\n'))
    ),
    false
  );

  // Substantive declarations MUST trigger
  assert.equal(
    hasSensitiveSurface(buildSpec('## Sensitive Surface\n- `src/auth.js` — JWT session validation\n')),
    true
  );
  assert.equal(
    hasSensitiveSurface(buildSpec('## Sensitive Surface\nNone for UI.\n- `src/payments.js` — Stripe webhook signature\n')),
    true
  );
});

test('AC5: phase-runner and workflow-board agree on Sentinel routing for placeholder vs substantive Sensitive Surface and Complex tier', () => {
  function setupWorkspace({ slug, tier = 'standard_clear', sensitiveBlock }) {
    const root = makeTempDir();
    const project = path.join(root, 'projects', slug);
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(path.join(project, 'CONTEXT.md'), '# Context\n');
    const artifacts = { context: 'CONTEXT.md', spec: 'spec.md' };
    let specText = buildSpec(sensitiveBlock);
    if (tier === 'complex') {
      fs.writeFileSync(
        path.join(project, 'brief.md'),
        '## Decision Table\n| ID | Decision | Rationale |\n|---|---|---|\n| D1 | Keep service bounded. | Security boundary. |\n'
      );
      artifacts.brief = 'brief.md';
      specText = specText.replace('1. (AC1) Works cleanly.', '1. (AC1 ← D1) Works cleanly.');
    }
    fs.writeFileSync(path.join(project, 'spec.md'), specText);
    fs.writeFileSync(
      path.join(project, 'project.json'),
      JSON.stringify(
        {
          schema_version: 1,
          slug,
          title: slug,
          tier,
          status: 'active',
          phase: 'PLAN',
          updated_at: '2026-01-01T00:00:00.000Z',
          next_action: 'Build.',
          unresolved_questions: [],
          artifacts,
        },
        null,
        2
      )
    );
    const toBuild = advancePhase({ projectDirectory: project, targetPhase: 'BUILD' });
    assert.equal(toBuild.ok, true, JSON.stringify(toBuild));
    fs.writeFileSync(
      path.join(project, 'build.md'),
      [
        '## Changelist',
        tier === 'complex'
          ? '- `src/service.js` (AC1 ← D1) — Implemented update.'
          : '- `src/service.js` (AC1) — Implemented update.',
        '',
        '## Deviations',
        'None.',
        '',
        '## Observed',
        '- (AC1) OBSERVED — Verified.',
        '',
      ].join('\n')
    );
    return { root, project };
  }

  const hasSentinelOnBoard = (board) =>
    board.cards.find((c) => c.id === 'verify').agents.some((a) => a.id === 'sentinel');

  // 1. Placeholder ("None.") -> neither phase-runner nor workflow-board triggers Sentinel
  const placeholder = setupWorkspace({
    slug: 'placeholder-case',
    sensitiveBlock: '## Sensitive Surface\nNone.\n',
  });
  const phAdv = advancePhase({ projectDirectory: placeholder.project, targetPhase: 'REVIEW' });
  assert.equal(phAdv.ok, true, JSON.stringify(phAdv));
  assert.equal(phAdv.next_personas.includes('sentinel'), false);

  const phBoard = inspectProjectBoard(placeholder.project);
  assert.equal(phBoard.counts.sensitive_surface, false);
  assert.equal(hasSentinelOnBoard(phBoard), false);

  // 2. Substantive declaration -> BOTH phase-runner and workflow-board trigger Sentinel
  const substantive = setupWorkspace({
    slug: 'substantive-case',
    sensitiveBlock: '## Sensitive Surface\n- `src/service.js` — handles bearer tokens\n',
  });
  const subAdv = advancePhase({ projectDirectory: substantive.project, targetPhase: 'REVIEW' });
  assert.equal(subAdv.ok, true, JSON.stringify(subAdv));
  assert.equal(subAdv.next_personas.includes('sentinel'), true);

  const subBoard = inspectProjectBoard(substantive.project);
  assert.equal(subBoard.counts.sensitive_surface, true);
  assert.equal(hasSentinelOnBoard(subBoard), true);

  // 3. Complex tier without Sensitive Surface -> BOTH still trigger Sentinel
  const complex = setupWorkspace({
    slug: 'complex-case',
    tier: 'complex',
    sensitiveBlock: '## Sensitive Surface\nNone.\n',
  });
  const cmpAdv = advancePhase({ projectDirectory: complex.project, targetPhase: 'REVIEW' });
  assert.equal(cmpAdv.ok, true, JSON.stringify(cmpAdv));
  assert.equal(cmpAdv.next_personas.includes('sentinel'), true);

  const cmpBoard = inspectProjectBoard(complex.project);
  assert.equal(cmpBoard.counts.sensitive_surface, false);
  assert.equal(hasSentinelOnBoard(cmpBoard), true);
});
