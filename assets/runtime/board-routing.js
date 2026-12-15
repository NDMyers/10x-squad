'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const sourceEngine = '../skills/10x-squad-configure-tiers/scripts/model-tier-config.js';
const installedEngine = './board-routing-engine/model-tier-config.js';
const contextFile = '.board-routing.json';
const initialContextFile = '.board-routing.initial.json';
const harnesses = [
  'antigravity-cli', 'antigravity-desktop', 'claude-cli', 'claude-desktop',
  'codex-app', 'codex-cli', 'copilot-cli', 'copilot-vscode',
];
const personas = ['einstein', 'peter', 'linus', 'cobalt', 'sentinel', 'ralph'];
const configure = 'Run /10x-squad-configure-tiers to configure model routing.';

function atomicBoardWrite(file, text, { createOnly = false } = {}) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { flag: 'wx' });
    if (createOnly) {
      try {
        fs.linkSync(tmp, file);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    } else {
      fs.renameSync(tmp, file);
    }
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function workspaceDirectory(value) {
  if (typeof value !== 'string' || !value.trim() || /[\u0000-\u001f]/.test(value)) return null;
  const root = path.resolve(value);
  try {
    return fs.statSync(root, { throwIfNoEntry: false })?.isDirectory() ? root : null;
  } catch {
    return null;
  }
}

function projectWorkspace(directory) {
  const projects = path.dirname(directory);
  const artifacts = path.dirname(projects);
  const equal = (actual, expected) => process.platform === 'win32'
    ? actual.toLowerCase() === expected : actual === expected;
  if (equal(path.basename(projects), 'projects') && equal(path.basename(artifacts), '10x-squad-artifacts')) {
    return path.dirname(artifacts);
  }
  return null;
}

function readSelection(directory, file, canonicalRoot) {
  try {
    const text = fs.readFileSync(path.join(directory, file), 'utf8');
    const record = JSON.parse(text);
    if (record?.version !== 1) return { invalid: true };
    const { workspaceRoot, harness } = record;
    const validRoot = workspaceRoot === undefined
      ? canonicalRoot && harness !== undefined
      : typeof workspaceRoot === 'string' && path.isAbsolute(workspaceRoot)
        && workspaceDirectory(workspaceRoot) === workspaceRoot;
    if (validRoot && (harnesses.includes(harness) || (file === contextFile && harness === undefined))) {
      return { record };
    }
  } catch (error) {
    if (error.code === 'ENOENT') return {};
  }
  return { invalid: true };
}

function readBoardSelection(directory, canonicalRoot) {
  const saved = readSelection(directory, contextFile, canonicalRoot);
  if (saved.invalid || saved.record?.harness) return saved;
  const initial = readSelection(directory, initialContextFile, canonicalRoot);
  if (!initial.record) return initial.invalid ? initial : saved;
  return { record: { ...initial.record, ...saved.record } };
}

function diagnostic(code, message) {
  return { code, message };
}

function selectContext(directory, options = {}) {
  const canonicalRoot = projectWorkspace(directory);
  const { record, invalid } = readBoardSelection(directory, canonicalRoot);
  const { harness, workspaceRoot } = options;
  const explicitHarness = harness !== undefined;
  if (explicitHarness && !harnesses.includes(harness)) {
    return { error: diagnostic('INVALID_HARNESS', `Use --harness with a supported ID: ${harnesses.join(', ')}.`) };
  }
  if (invalid && !explicitHarness) {
    return { error: diagnostic('INVALID_BOARD_CONTEXT',
      'Saved dashboard selection is invalid. Run open-dashboard with --harness and --workspace-root to replace it.') };
  }
  const explicitRoot = workspaceRoot !== undefined && (explicitHarness || !record);
  const root = explicitRoot ? workspaceDirectory(workspaceRoot) : record?.workspaceRoot || canonicalRoot;
  const selected = harness ?? record?.harness;
  const source = explicitHarness ? 'explicit' : selected ? 'saved' : null;
  if (!root) {
    return { harness: selected, source, error: explicitRoot
      ? diagnostic('INVALID_WORKSPACE_ROOT', 'Use --workspace-root with an existing workspace directory.')
      : diagnostic('WORKSPACE_ROOT_REQUIRED',
        'Workspace unknown for this project location. Pass --workspace-root <workspace> and, if needed, --harness <id>.') };
  }
  return { workspaceRoot: root, harness: selected, source,
    save: explicitHarness || (explicitRoot && !record) };
}

function saveBoardContext(directory, options) {
  const context = selectContext(directory, options);
  if (context.error) return context;
  const initial = !context.harness && harnesses.includes(options.initialHarness);
  if (context.save || initial) {
    const canonicalRoot = projectWorkspace(directory);
    const record = {
      version: 1,
      workspaceRoot: canonicalRoot && path.relative(canonicalRoot, context.workspaceRoot) === ''
        ? undefined : context.workspaceRoot,
      harness: initial ? options.initialHarness : context.harness,
    };
    if (record.harness || record.workspaceRoot) {
      // A dispatch seed cannot overwrite an explicit board choice, even during a concurrent save.
      atomicBoardWrite(path.join(directory, initial ? initialContextFile : contextFile),
        `${JSON.stringify(record)}\n`, { createOnly: initial || !record.harness });
    }
  }
  return initial ? selectContext(directory) : context;
}

function loadEngine() {
  const entry = fs.existsSync(path.join(__dirname, installedEngine)) ? installedEngine : sourceEngine;
  return require(entry);
}

function resolveBoardProfiles(directory, tier, options) {
  const context = selectContext(directory, options);
  let { harness, source } = context;
  const unresolved = () => ({
    model: 'unresolved', reasoning_effort: 'unresolved', context_tier: 'unresolved', tier,
    ...(harness ? { harness } : {}),
  });
  const fail = (error, candidates) => ({
    ...Object.fromEntries(personas.map((persona) => [persona, unresolved()])),
    vivaldi: { advisory: false, tier },
    routing: routingDetails(harness, source, null, candidates),
    routing_error: error,
  });
  if (context.error) return fail(context.error);

  let engine;
  try {
    engine = loadEngine();
  } catch {
    return fail(diagnostic('MODEL_ROUTING_RESOLVER_UNAVAILABLE',
      'The dashboard routing resolver could not load. Reinstall or update 10x Squad and reopen the dashboard.'));
  }
  try {
    const files = engine.configPaths({ workspaceRoot: context.workspaceRoot, env: options.env, homedir: options.homedir });
    const configs = {};
    for (const [scope, file] of Object.entries(files)) {
      const { status, config } = engine.readConfigFile(file);
      if (status === 'corrupt') {
        return fail(diagnostic('INVALID_MODEL_ROUTING_CONFIG',
          `The ${scope} model-routing.json is malformed or has invalid settings. Repair or replace it. ${configure}`));
      }
      if (status === 'io_error') {
        return fail(diagnostic('UNREADABLE_MODEL_ROUTING_CONFIG',
          `The ${scope} model-routing.json is unreadable. Check that it is a readable file, then reopen the dashboard.`));
      }
      if (status === 'ok') configs[`${scope}Config`] = config;
    }
    if (!configs.workspaceConfig && !configs.globalConfig) {
      return fail(diagnostic('MODEL_ROUTING_CONFIG_MISSING',
        `No workspace or global model-routing.json found. ${configure}`));
    }
    if (!harness) {
      const candidates = harnesses.filter((key) =>
        Object.values(configs).some((config) => Object.hasOwn(config.harnesses, key)));
      if (candidates.length > 1) {
        return fail(diagnostic('HARNESS_REQUIRED',
          `Multiple harnesses are configured: ${candidates.join(', ')}. Run open-dashboard --project <project> --harness <id>.`), candidates);
      }
      if (!candidates.length) {
        return fail(diagnostic('MODEL_ROUTING_PROFILE_MISSING', `No supported harness profiles are configured. ${configure}`));
      }
      [harness] = candidates;
      source = 'sole';
    }
    if (!Object.values(configs).some((config) => Object.hasOwn(config.harnesses, harness))) {
      return fail(diagnostic('MODEL_ROUTING_PROFILE_MISSING', `No profile for ${harness} in workspace or global configuration. ${configure}`));
    }

    const profiles = {};
    for (const persona of personas) {
      const result = engine.resolve({ ...configs, harness, tier, persona });
      if (!result.ok || result.harness !== harness || result.tier !== tier || result.persona !== persona
          || !['model', 'reasoning_effort', 'context_tier'].every((field) => typeof result[field] === 'string' && result[field].trim())
          || engine.isForbiddenAssignment(result.model)
          || !['workspace', 'global'].includes(result.scope)) {
        throw new Error('Invalid board routing result');
      }
      const { model, reasoning_effort, context_tier } = result;
      profiles[persona] = { model, reasoning_effort, context_tier, tier, harness };
      profiles.routing ??= routingDetails(harness, source, result.scope);
    }
    const advisory = engine.resolveAdvisory({ ...configs, harness, tier });
    if (!advisory.ok) throw new Error('Invalid board advisory result');
    profiles.vivaldi = advisory.advisory
      ? { advisory: true, model: advisory.model, reasoning_effort: advisory.reasoning_effort, tier, harness }
      : { advisory: false, tier, harness };
    return profiles;
  } catch {
    return fail(diagnostic('MODEL_ROUTING_RESOLUTION_FAILED',
      'Could not resolve models for this tier. Check the dashboard configuration or update 10x Squad.'));
  }
}

function routingDetails(harness, source, scope, candidates) {
  const basis = { explicit: 'explicit selection', saved: 'saved selection', sole: 'sole configured harness' }[source];
  const summary = harness
    ? `${harness} · ${scope ? `${scope} configuration · ` : ''}${basis}`
    : 'No harness selected';
  return { harness: harness ?? null, source, scope, summary, ...(candidates ? { candidates } : {}) };
}

module.exports = {
  atomicBoardWrite, personas, resolveBoardProfiles, saveBoardContext, selectContext,
};
