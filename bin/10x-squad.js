#!/usr/bin/env node

'use strict';

const packageJson = require('../package.json');
const { installTenXSquad, uninstallTenXSquad } = require('../lib/installer');
const { main: runControl } = require('../assets/runtime/control');

const CONTROL_COMMANDS = [
  'validate-handoff',
  'validate-review',
  'verify-build',
  'partition-plan',
  'build-packet',
  'review-packet',
  'learn',
  'advance-phase',
  'validate-project',
  'transition-project',
  'generate-registry',
  'render-board',
  'serve-board',
  'toggle-ui',
  'open-dashboard',
  'detect-surface',
];

function printHelp() {
  console.log(`Usage: 10x-squad <command> [options]

Commands:
  install                 Install 10x Squad workspace customization assets
  uninstall               Remove the assets install writes, leaving
                          .10x-squad/model-routing.json untouched
  validate-handoff        Validate D#/AC#/K# traceability across Markdown artifacts
  validate-review         Deterministically filter review findings against spec contract
  verify-build            Verify build File Plan scope and syntax/lint checks pre-review
  partition-plan          Analyze File Plan cohesion for single vs parallel Builder batches
  build-packet            Compile a scoped builder packet with relevant active lessons
  review-packet           Compile a scoped review packet with relevant active lessons
  learn                   Record feedback, replay, review and manage lessons (learn --help)
  advance-phase           Composite runner: run gate, advance project.json, update registry,
                          and resolve next persona model profiles in one call
  validate-project        Validate one project.json and its artifact pointers
  transition-project      Atomically apply an allowed project state transition
  generate-registry       Generate PROJECTS.md from validated project states
  render-board            Render live ASCII, ANSI, HTML, or Markdown/Mermaid workflow board
  serve-board             Start a loopback live dashboard server for VS Code / Agents
  toggle-ui               Enable, disable, toggle, or inspect automatic Workflow Monitor UI
  open-dashboard          Render a project's Workflow Monitor and open it in the default
                          browser (Windows, macOS, Linux); prints its file: URL
  detect-surface          Report the Claude Code or Antigravity routing surface from
                          the calling shell's environment

Options:
  -d, --directory <path>  Target project directory
  --harness <name>        Install target: copilot | codex | claude | antigravity | all
                          Dashboard commands: exact routing ID (e.g. copilot-cli)
  --workspace-root <path> Dashboard config root for projects in custom locations
  --brief <path>          Optional deliberation brief for validate-handoff
  --spec <path>           Technical spec for validate-handoff / validate-review
  --build <path>          Optional build changelist for validate-handoff
  --review <path>         Review artifact for validate-review
  --sentinel-review <path>
                          Optional Sentinel review artifact for validate-review
  --previous-review <path>
                          Optional prior-cycle review artifact for validate-review
  --project <path>        Project directory for state validation/transition/render-board
  --format <name>         Board format: ascii | ansi | html | markdown | json
  --state <path>          Proposed project.json for transition-project
  --expected-updated-at <timestamp>
                          Current project.json version for transition-project
  --projects-root <path>  Project directories for generate-registry
  --output <path>         PROJECTS.md destination for generate-registry
  -h, --help              Show help
  -v, --version           Show version`);
}

// A shadowed skill reads on disk as correct while the harness runs an older
// copy, and reloading never helps because nothing is cached. Name the stale
// paths explicitly so the symptom is not mistaken for a caching problem.
function printShadowWarning(shadowed = []) {
  if (shadowed.length === 0) {
    return;
  }

  console.error('');
  console.error('warning: skills installed in multiple discovery roots at different revisions');

  for (const { skillName, copies } of shadowed) {
    console.error(`  ${skillName}`);
    for (const { root, current } of copies) {
      console.error(`    ${root}/${skillName}  ${current ? '(current)' : '(STALE)'}`);
    }
  }

  console.error('');
  console.error('A harness can load these skill copies together, so a stale');
  console.error('copy can shadow the current one and reloading will not clear it.');
  console.error('Fix: run `10x-squad install` with no --harness flag to sync installed trees.');
  console.error('Review any stale copies in roots the installer does not own separately.');
}

function parseInstallOptions(args) {
  const options = {};

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];

    if (arg === '-d' || arg === '--directory') {
      const directory = args[index + 1];
      if (!directory || directory.startsWith('-')) {
        throw new Error(`${arg} requires a path`);
      }
      options.directory = directory;
      index += 1;
      continue;
    }

    if (arg === '--harness') {
      const harness = args[index + 1];
      if (!harness || harness.startsWith('-')) {
        throw new Error(`${arg} requires a name`);
      }
      options.harness = harness;
      index += 1;
      continue;
    }

    if (arg === '-h' || arg === '--help') {
      options.help = true;
      continue;
    }

    throw new Error(`Unknown option: ${arg}`);
  }

  return options;
}

function main(argv) {
  const args = argv.slice(2);
  const command = args[0];

  if (!command || command === '-h' || command === '--help') {
    printHelp();
    return 0;
  }

  if (command === '-v' || command === '--version') {
    console.log(packageJson.version);
    return 0;
  }

  if (['-d', '--directory', '--harness'].includes(command) && (!args[1] || args[1].startsWith('-'))) {
    console.error(`10x-squad: ${command} requires a ${command === '--harness' ? 'name' : 'path'}`);
    return 1;
  }

  if (!['install', 'uninstall', ...CONTROL_COMMANDS].includes(command)) {
    console.error(`Unknown command: ${command}`);
    printHelp();
    return 1;
  }

  if (CONTROL_COMMANDS.includes(command)) {
    return runControl([process.execPath, 'control.js', command, ...args.slice(1)]);
  }

  try {
    const options = parseInstallOptions(args.slice(1));
    if (options.help) {
      printHelp();
      return 0;
    }

    if (command === 'uninstall') {
      const result = uninstallTenXSquad({ directory: options.directory, harness: options.harness });
      console.log(
        `Removed ${result.removed.length} 10x Squad asset(s) (${result.harnesses.join(', ')}) from ${result.targetDirectory}`
      );
      return 0;
    }

    const result = installTenXSquad({ directory: options.directory, harness: options.harness });
    console.log(`Installed 10x Squad assets (${result.harnesses.join(', ')}) into ${result.targetDirectory}`);
    printShadowWarning(result.shadowed);
    for (const entrypoint of result.staleEntrypoints) {
      console.error(`warning: stale 10x-squad entrypoint: ${entrypoint}`);
    }
    return 0;
  } catch (err) {
    console.error(`10x-squad ${command} failed: ${err.message}`);
    return 1;
  }
}

if (require.main === module) {
  process.exitCode = main(process.argv);
}

module.exports = {
  CONTROL_COMMANDS,
  main,
  parseInstallOptions,
};
