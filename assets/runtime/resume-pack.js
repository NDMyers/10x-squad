'use strict';

// Deterministic resume pack: everything a fresh orchestrator context needs to
// continue a project, read from disk rather than recalled or summarized by a
// model. Identifier ranges, artifact pointers, workspace identity and dirty state
// are extracted mechanically; judgement calls the disk cannot know (review and
// retry counts, authorized budgets) travel only through --note.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { validateProject } = require('./project-state');

const TRACE_PREFIXES = ['D', 'K', 'AC', 'Q'];
const RESUME_FILE = 'resume.md';
const MAX_DIRTY_PATHS = 15;

function compressRange(ids) {
  const parsed = ids.map((id) => ({ id, prefix: /^[A-Z]+/.exec(id)[0], n: Number(id.replace(/\D/g, '')) }));
  const out = [];
  for (let i = 0; i < parsed.length; ) {
    let j = i;
    while (j + 1 < parsed.length && parsed[j + 1].prefix === parsed[i].prefix && parsed[j + 1].n === parsed[j].n + 1) j += 1;
    out.push(j - i >= 2 ? `${parsed[i].id}-${parsed[j].id}` : parsed.slice(i, j + 1).map((p) => p.id).join(','));
    i = j + 1;
  }
  return out.join(',');
}

function traceAnchors(text) {
  const parts = [];
  for (const prefix of TRACE_PREFIXES) {
    const ids = [...new Set([...text.matchAll(new RegExp(String.raw`\b${prefix}(\d+)\b`, 'g'))].map((m) => Number(m[1])))].sort((a, b) => a - b);
    if (ids.length > 0) parts.push(compressRange(ids.map((n) => `${prefix}${n}`)));
  }
  return parts.join(' ');
}

function git(root, args, { trim = true } = {}) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) return null;
  return trim ? result.stdout.trim() : result.stdout;
}

function workspaceState(root) {
  const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch === null) return null;
  const status = git(root, ['status', '--porcelain'], { trim: false }) || '';
  const lines = status.split(/\r?\n/).filter(Boolean);
  return {
    branch,
    head: (git(root, ['rev-parse', '--short=12', 'HEAD']) || 'unknown'),
    dirty: lines.length,
    untracked: lines.filter((line) => line.startsWith('??')).length,
    paths: lines.slice(0, MAX_DIRTY_PATHS).map((line) => line.slice(3)),
  };
}

function renderSeed({ state, projectDir, workspaceRoot, workspace, pointers, onDemand, anchors, note }) {
  const lines = [
    `RESUME 10x-squad project ${state.slug} as Vivaldi in a fresh context. Disk is canonical; distrust any recalled summary.`,
    `phase=${state.phase} tier=${state.tier} status=${state.status} voice=${state.voice || 'terse'}`,
    `next: ${state.next_action ?? 'none'}`,
  ];
  if (state.unresolved_questions.length > 0) lines.push(`open: ${state.unresolved_questions.join(' | ')}`);
  if (note) lines.push(`carry: ${note}`);
  lines.push(`project: ${projectDir}`);
  if (workspace) {
    lines.push(`workspace: ${workspaceRoot} branch=${workspace.branch} head=${workspace.head} dirty=${workspace.dirty} untracked=${workspace.untracked}`);
    if (workspace.paths.length > 0) lines.push(`dirty paths: ${workspace.paths.join(', ')}`);
  } else {
    lines.push(`workspace: ${workspaceRoot} (not a git checkout or git unavailable)`);
  }
  lines.push(`read in order: ${pointers.join(', ')}`);
  if (onDemand.length > 0) lines.push(`on disk, read only when the phase needs it: ${onDemand.join(', ')}`);
  if (anchors.length > 0) lines.push(`trace ids: ${anchors.join('; ')}`);
  lines.push(
    'then: run validate-project; never advance a phase from memory; keep review/retry counts and budgets from carry:.'
  );
  return `${lines.join('\n')}\n`;
}

function buildResumePack({ projectDirectory, workspaceRoot = process.cwd(), note, write = false } = {}) {
  const projectDir = path.resolve(projectDirectory);
  const validation = validateProject(projectDir);
  if (!validation.ok) return { ok: false, errors: validation.errors };

  const state = validation.state;
  const workspaceAbs = path.resolve(workspaceRoot);
  const absoluteOf = (name) => (state.artifacts[name] ? path.resolve(projectDir, state.artifacts[name]) : null);
  const builderState = path.join(projectDir, 'builder-state.md');
  const pointers = [
    path.join(projectDir, 'project.json'),
    absoluteOf('context'),
    fs.existsSync(builderState) ? builderState : null,
    absoluteOf('spec'),
    absoluteOf('brief'),
  ].filter(Boolean);
  const onDemand = ['build', 'review', 'tests'].map(absoluteOf).filter(Boolean);
  const anchors = [];
  for (const name of ['brief', 'spec', 'build']) {
    const absolute = absoluteOf(name);
    const found = absolute && traceAnchors(fs.readFileSync(absolute, 'utf8'));
    if (found) anchors.push(`${path.basename(absolute)} ${found}`);
  }

  const seed = renderSeed({
    state,
    projectDir,
    workspaceRoot: workspaceAbs,
    workspace: workspaceState(workspaceAbs),
    pointers,
    onDemand,
    anchors,
    note,
  });

  let written = null;
  if (write) {
    written = path.join(projectDir, RESUME_FILE);
    fs.writeFileSync(written, seed);
  }
  const launchPrompt = `You are Vivaldi, the 10x Squad orchestrator. Resume project ${state.slug}: read ${written || path.join(projectDir, RESUME_FILE)} and follow it.`;
  return { ok: true, seed, launch_prompt: launchPrompt, bytes: Buffer.byteLength(seed), written };
}

module.exports = { RESUME_FILE, buildResumePack, compressRange };
