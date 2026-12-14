'use strict';

const path = require('node:path');
const { withoutFencedBlocks } = require('../handoff-validator');
const { parseBuildFiles, parseFilePlan } = require('../build-verifier');
const { PHASES } = require('./events');
const { catalog, tags } = require('./lessons');

const LANGUAGES = {
  js: 'javascript', cjs: 'javascript', mjs: 'javascript', jsx: 'javascript',
  ts: 'typescript', tsx: 'typescript', rb: 'ruby', py: 'python', md: 'markdown',
};

function taskContext({ spec = '', build, files = parseFilePlan(spec), tags: explicit = [] }) {
  const words = `-${withoutFencedBlocks(spec).toLowerCase().replace(/[^a-z0-9]+/g, '-')}-`;
  const labels = new Set(tags(explicit));
  for (const file of build ? [...files, ...parseBuildFiles(build).allFiles] : files) {
    const ext = path.extname(file).slice(1).toLowerCase();
    labels.add(ext);
    if (Object.hasOwn(LANGUAGES, ext)) labels.add(LANGUAGES[ext]);
  }
  return (tag) => labels.has(tag) || words.includes(`-${tag}-`);
}

function select(records, persona, matchesTag, phase = PHASES[persona]) {
  if (!Object.hasOwn(PHASES, persona) || phase !== PHASES[persona]) {
    throw new Error('Unknown persona or mismatched dispatch phase');
  }
  const ranked = [...records.values()]
    .filter((item) => item.status === 'active' && item.personas.includes(persona) && item.applies_to.every(matchesTag))
    .sort((a, b) => b.applies_to.length - a.applies_to.length || (a.id < b.id ? -1 : 1));
  const selected = [];
  for (const { id, action } of ranked) {
    if (!selected.some((item) => item.action === action)) selected.push({ id, action });
    if (selected.length === 3) break;
  }
  return selected;
}

function dispatchLessons(personas, context) {
  if (!personas.length) return undefined;
  try {
    const records = catalog();
    const matches = taskContext(context);
    const byPersona = {};
    for (const persona of personas) {
      const items = select(records, persona, matches);
      if (items.length) byPersona[persona] = items;
    }
    return { ok: true, by_persona: byPersona };
  } catch (error) {
    return { ok: false, code: 'LEARNING_UNAVAILABLE', message: error.message };
  }
}

function appendPacketLessons(lines, personas, context, result = dispatchLessons(personas, context)) {
  if (!result.ok) return result;
  // A shared review packet may carry only advice addressed to both reviewers.
  const items = (result.by_persona[personas[0]] || []).filter((item) =>
    personas.every((persona) => result.by_persona[persona]?.some((other) => other.id === item.id)));
  if (items.length) {
    lines.push('## Relevant prior learning (advisory only)', '', ...items.map((item) => `- ${item.action}`), '');
  }
  return { ok: true, ids: items.map((item) => item.id) };
}

module.exports = { appendPacketLessons, dispatchLessons, select, taskContext };
