#!/usr/bin/env node

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { validateHandoff } = require('./handoff-validator');
const { loadProjectRecords, renderRegistry, transitionProject, validateProject } = require('./project-state');
const { validateReview } = require('./review-validator');
const { openDashboard, parseBoardPort, renderBoard, serveBoard, syncProjectDashboard, toggleUi } = require('./workflow-board');
const { partitionFilePlan, verifyBuild } = require('./build-verifier');
const { advancePhase } = require('./phase-runner');
const { recordCost } = require('./cost-recorder');
const { detectSurface } = require('./surface');
const { summarizeContext } = require('./context-metrics');
const { buildResumePack } = require('./resume-pack');
const { lintFile } = require('./dispatch-lint');
const {
  BUILD_PACKET_FILE,
  REVIEW_PACKET_FILE,
  compileBuildPacket,
  compileReviewPacket,
} = require('./context-packet');

function removeStalePacketIfProjectExists(projectDirectory, filename) {
  if (typeof projectDirectory !== 'string' || projectDirectory.trim().length === 0) return false;
  const resolvedDir = path.resolve(projectDirectory);
  try {
    if (!fs.statSync(resolvedDir).isDirectory()) return false;
  } catch {
    return false;
  }
  const target = path.join(resolvedDir, filename);
  try {
    const lstat = fs.lstatSync(target);
    if (lstat.isFile() || lstat.isSymbolicLink()) {
      fs.rmSync(target, { force: true });
      return true;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') return false;
  }
  return false;
}

function parseHandoffOptions(args) {
  const options = parseNamedPaths(args, [], ['brief', 'spec', 'build']);
  if (!options.spec) {
    throw new Error('validate-handoff requires --spec');
  }
  return options;
}

function runHandoffValidation(paths) {
  return validateHandoff({
    brief: paths.brief === undefined ? undefined : fs.readFileSync(paths.brief, 'utf8'),
    spec: fs.readFileSync(paths.spec, 'utf8'),
    build: paths.build === undefined ? undefined : fs.readFileSync(paths.build, 'utf8'),
  });
}

function parseNamedPaths(args, required, optional = [], readers = {}) {
  const options = {};
  const allowed = new Set([...required, ...optional].map((name) => `--${name}`));

  for (let index = 0; index < args.length; index += 2) {
    const arg = args[index];
    const value = args[index + 1];
    if (!allowed.has(arg)) {
      throw new Error(`Unknown option: ${arg}`);
    }
    const name = arg.slice(2);
    if (Object.hasOwn(readers, name)) {
      options[name] = readers[name](value);
      continue;
    }
    if (!value || value.startsWith('-')) {
      throw new Error(`${arg} requires a path`);
    }
    options[name] = value;
  }

  for (const name of required) {
    if (!options[name]) {
      throw new Error(`--${name} is required`);
    }
  }
  return options;
}

function runReviewValidation(paths) {
  return validateReview({
    spec: fs.readFileSync(paths.spec, 'utf8'),
    review: fs.readFileSync(paths.review, 'utf8'),
    sentinelReview: paths['sentinel-review'] === undefined ? undefined : fs.readFileSync(paths['sentinel-review'], 'utf8'),
    previousReview: paths['previous-review'] === undefined ? undefined : fs.readFileSync(paths['previous-review'], 'utf8'),
  });
}

function parseToggleUiOptions(args) {
  const options = { mode: 'toggle', scope: 'global' };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--on' || arg === '--enable') {
      options.mode = 'on';
    } else if (arg === '--off' || arg === '--disable') {
      options.mode = 'off';
    } else if (arg === '--toggle') {
      options.mode = 'toggle';
    } else if (arg === '--status') {
      options.mode = 'status';
    } else if (['--mode', '--scope', '--workspace-root', '--project', '--harness', '--repo-root'].includes(arg)) {
      const val = args[i + 1];
      if (!val || val.startsWith('-')) throw new Error(`${arg} requires a value`);
      options[arg.slice(2)] = val;
      i += 1;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return options;
}

function main(argv) {
  const [command, ...args] = argv.slice(2);
  if (![
    'validate-handoff',
    'validate-review',
    'verify-build',
    'partition-plan',
    'build-packet',
    'review-packet',
    'advance-phase',
    'record-cost',
    'validate-project',
    'transition-project',
    'generate-registry',
    'render-board',
    'serve-board',
    'toggle-ui',
    'open-dashboard',
    'detect-surface',
    'context-metrics',
    'resume-pack',
    'lint-dispatch',
    'learn',
  ].includes(command)) {
    console.error(
      'usage: control.js <validate-handoff|validate-review|verify-build|partition-plan|build-packet|review-packet|advance-phase|record-cost|validate-project|transition-project|generate-registry|render-board|serve-board|toggle-ui|open-dashboard|detect-surface|context-metrics|resume-pack|lint-dispatch|learn> [options]'
    );
    return 2;
  }

  try {
    if (command === 'learn') {
      const { HELP, runLearning } = require('./learning');
      if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
        console.log(HELP);
        return 0;
      }
      const result = { ok: true, ...runLearning(args, parseNamedPaths) };
      console.log(JSON.stringify(result));
      return result.ok ? 0 : 1;
    }

    if (command === 'toggle-ui') {
      const opts = parseToggleUiOptions(args);
      const result = toggleUi({
        mode: opts.mode,
        scope: opts.scope,
        workspaceRoot: opts['workspace-root'],
        projectDirectory: opts.project,
        harness: opts.harness,
        repoRoot: opts['repo-root'],
      });
      console.log(JSON.stringify(result));
      return 0;
    }

    if (command === 'context-metrics') {
      const options = parseNamedPaths(args, ['file'], ['harness', 'thresholds', 'since']);
      const thresholds = options.thresholds === undefined ? undefined : options.thresholds.split(',').map(Number);
      if (thresholds && thresholds.some((value) => !Number.isFinite(value) || value <= 0)) {
        throw new Error('--thresholds must be comma-separated positive token counts');
      }
      const result = summarizeContext(options.file, { harness: options.harness, thresholds, since: options.since });
      console.log(JSON.stringify(result));
      return result.ok ? 0 : 1;
    }

    if (command === 'resume-pack') {
      const options = parseNamedPaths(args, ['project'], ['workspace-root', 'note', 'write']);
      const result = buildResumePack({
        projectDirectory: options.project,
        workspaceRoot: options['workspace-root'],
        note: options.note,
        write: options.write === 'true',
      });
      console.log(JSON.stringify(result));
      return result.ok ? 0 : 1;
    }

    if (command === 'lint-dispatch') {
      const options = parseNamedPaths(args, ['file'], ['kind', 'against', 'max-chars', 'strict']);
      const result = lintFile(options.file, {
        kind: options.kind,
        against: options.against === undefined ? [] : options.against.split(','),
        maxChars: options['max-chars'] === undefined ? undefined : Number(options['max-chars']),
      });
      console.log(JSON.stringify(result));
      return options.strict === 'true' && result.warnings.length > 0 ? 1 : 0;
    }

    if (command === 'detect-surface') {
      const options = parseNamedPaths(args, [], ['family']);
      const result = detectSurface(process.env, { family: options.family });
      console.log(JSON.stringify(result));
      return result.ok ? 0 : 1;
    }

    if (command === 'open-dashboard') {
      const options = parseNamedPaths(args, ['project'], ['workspace-root', 'repo-root', 'harness', 'dry-run']);
      const result = openDashboard(options.project, {
        workspaceRoot: options['workspace-root'],
        repoRoot: options['repo-root'],
        harness: options.harness,
        dryRun: options['dry-run'] === 'true',
      });
      console.log(JSON.stringify(result));
      return result.ok ? 0 : 1;
    }

    if (command === 'validate-handoff') {
      const paths = parseHandoffOptions(args);
      const result = runHandoffValidation(paths);
      try {
        syncProjectDashboard(path.dirname(path.resolve(paths.spec)));
      } catch {}
      console.log(JSON.stringify(result));
      return result.ok ? 0 : 1;
    }

    if (command === 'validate-review') {
      const options = parseNamedPaths(args, ['spec', 'review'], ['sentinel-review', 'previous-review']);
      const result = runReviewValidation(options);
      try {
        syncProjectDashboard(path.dirname(path.resolve(options.spec)));
      } catch {}
      console.log(JSON.stringify(result));
      return result.ok ? 0 : 1;
    }

    if (command === 'verify-build') {
      const options = parseNamedPaths(args, ['spec', 'build'], ['repo-root', 'enforce-file-plan']);
      const result = verifyBuild({
        spec: fs.readFileSync(options.spec, 'utf8'),
        build: fs.readFileSync(options.build, 'utf8'),
        repoRoot: options['repo-root'],
        enforceFilePlan: options['enforce-file-plan'] === 'true',
      });
      try {
        syncProjectDashboard(path.dirname(path.resolve(options.spec)), {
          repoRoot: options['repo-root'],
        });
      } catch {}
      console.log(JSON.stringify(result));
      return result.ok ? 0 : 1;
    }

    if (command === 'partition-plan') {
      const options = parseNamedPaths(args, ['spec'], ['repo-root']);
      const result = partitionFilePlan({
        spec: fs.readFileSync(options.spec, 'utf8'),
        repoRoot: options['repo-root'],
      });
      console.log(JSON.stringify(result));
      return 0;
    }

    if (command === 'build-packet') {
      const options = parseNamedPaths(args, ['project', 'repo-root'], ['spec']);
      const result = compileBuildPacket({
        projectDirectory: options.project,
        repoRoot: options['repo-root'],
        specPath: options.spec,
      });
      if (!result.ok) {
        result.stale_removed = removeStalePacketIfProjectExists(options.project, BUILD_PACKET_FILE);
      }
      console.log(JSON.stringify(result));
      return result.ok ? 0 : 1;
    }

    if (command === 'review-packet') {
      const options = parseNamedPaths(args, ['project', 'repo-root'], ['base', 'mode', 'spec', 'build', 'max-hunk-lines']);
      const maxHunkLines = options['max-hunk-lines'] === undefined ? undefined : Number(options['max-hunk-lines']);
      if (maxHunkLines !== undefined && (!Number.isInteger(maxHunkLines) || maxHunkLines <= 0)) {
        removeStalePacketIfProjectExists(options.project, REVIEW_PACKET_FILE);
        throw new Error('--max-hunk-lines must be a positive integer');
      }
      const result = compileReviewPacket({
        projectDirectory: options.project,
        repoRoot: options['repo-root'],
        base: options.base,
        mode: options.mode || 'cobalt',
        specPath: options.spec,
        buildPath: options.build,
        maxHunkLines,
      });
      if (!result.ok) {
        result.stale_removed = removeStalePacketIfProjectExists(options.project, REVIEW_PACKET_FILE);
      }
      console.log(JSON.stringify(result));
      return result.ok ? 0 : 1;
    }

    if (command === 'advance-phase') {
      const options = parseNamedPaths(
        args,
        ['project', 'to'],
        ['next-action', 'repo-root', 'workspace-root', 'harness', 'enforce-file-plan', 'record-cost', 'base']
      );
      const result = advancePhase({
        projectDirectory: options.project,
        targetPhase: options.to,
        nextAction: options['next-action'],
        repoRoot: options['repo-root'],
        workspaceRoot: options['workspace-root'],
        harness: options.harness,
        enforceFilePlan: options['enforce-file-plan'] === 'true',
        recordCost: options['record-cost'] === 'true',
        base: options.base,
      });
      console.log(JSON.stringify(result));
      return result.ok ? 0 : 1;
    }

    if (command === 'record-cost') {
      const options = parseNamedPaths(args, ['project'], ['events', 'session-id', 'since', 'overwrite']);
      const result = recordCost({
        projectDirectory: options.project,
        eventsPath: options.events,
        sessionId: options['session-id'],
        since: options.since,
        overwrite: options.overwrite === 'true',
      });
      console.log(JSON.stringify(result));
      return result.ok ? 0 : 1;
    }

    if (command === 'render-board') {
      const options = parseNamedPaths(
        args,
        ['project'],
        ['format', 'workspace-root', 'repo-root', 'harness']
      );
      process.stdout.write(
        renderBoard(options.project, {
          format: options.format || 'ascii',
          workspaceRoot: options['workspace-root'],
          repoRoot: options['repo-root'],
          harness: options.harness,
        })
      );
      return 0;
    }

    if (command === 'serve-board') {
      const options = parseNamedPaths(
        args,
        ['project'],
        ['port', 'workspace-root', 'repo-root', 'harness'],
        { port: parseBoardPort }
      );
      serveBoard({
        projectDirectory: options.project,
        port: options.port,
        workspaceRoot: options['workspace-root'],
        repoRoot: options['repo-root'],
        harness: options.harness,
      }).then(({ url, port }) => {
        console.log(JSON.stringify({ ok: true, url, port, project: options.project }));
      }, (error) => {
        process.exitCode = reportBoardStartupError(error);
      });
      return 0;
    }

    if (command === 'validate-project') {
      const options = parseNamedPaths(args, ['project'], ['workspace-root', 'harness']);
      const result = validateProject(options.project);
      if (result.ok) {
        try {
          result.ui = syncProjectDashboard(options.project, { workspaceRoot: options['workspace-root'], harness: options.harness });
        } catch {}
      }
      console.log(JSON.stringify(result));
      return result.ok ? 0 : 1;
    }

    if (command === 'transition-project') {
      const options = parseNamedPaths(args, ['project', 'state', 'expected-updated-at'], ['workspace-root']);
      const nextState = JSON.parse(fs.readFileSync(options.state, 'utf8'));
      const result = transitionProject(options.project, nextState, options['expected-updated-at']);
      if (result.ok) {
        try {
          result.ui = syncProjectDashboard(options.project, { workspaceRoot: options['workspace-root'] });
        } catch {}
      }
      console.log(JSON.stringify(result));
      return result.ok ? 0 : 1;
    }

    const options = parseNamedPaths(args, ['projects-root', 'output']);
    const existingRegistry = fs.existsSync(options.output) ? fs.readFileSync(options.output, 'utf8') : '';
    const projects = loadProjectRecords(options['projects-root'], existingRegistry);
    fs.mkdirSync(path.dirname(path.resolve(options.output)), { recursive: true });
    fs.writeFileSync(options.output, renderRegistry(projects));
    try {
      for (const entry of fs.readdirSync(options['projects-root'], { withFileTypes: true })) {
        if (entry.isDirectory()) {
          syncProjectDashboard(path.join(options['projects-root'], entry.name));
        }
      }
    } catch {}
    console.log(JSON.stringify({ ok: true, projects: projects.length, output: options.output }));
    return 0;
  } catch (error) {
    if (command === 'serve-board') return reportBoardStartupError(error);
    console.error(`10x-squad ${command} failed: ${error.message}`);
    return 2;
  }
}

function reportBoardStartupError(error) {
  console.log(JSON.stringify({ ok: false, error: error.message }));
  return 2;
}

if (require.main === module) {
  process.exitCode = main(process.argv);
}

module.exports = {
  main,
  parseHandoffOptions,
  parseNamedPaths,
  runHandoffValidation,
  runReviewValidation,
};