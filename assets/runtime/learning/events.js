'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { checkFields, fingerprint, isId, readJson, updateJson } = require('./store');

const PHASES = {
  einstein: 'DELIBERATE', peter: 'PLAN', linus: 'BUILD',
  cobalt: 'REVIEW', sentinel: 'REVIEW', ralph: 'TEST',
};
const INCIDENTS = [
  'correction', 'review-rework', 'test-rework', 'spec-dispute', 'deliberation-dispute',
  'no-progress', 'cost-overrun', 'recurred',
];
const SIGNALS = [...INCIDENTS, 'delivered', 'accepted', 'scope-change', 'helpful'];
const eventsPath = (project) => path.join(project, 'learning.json');

function readEvents(file) {
  const data = readJson(file, { schema_version: 1, run_id: randomUUID(), events: [] });
  checkFields(data, ['schema_version', 'run_id', 'events'], 'event log');
  if (data.schema_version !== 1 || typeof data.run_id !== 'string' || !Array.isArray(data.events)
      || data.events.some((e) => !isId(e?.id) || !SIGNALS.includes(e.signal)
        || (['helpful', 'recurred'].includes(e.signal) && (!isId(e.lesson_id) || !e.persona))
        || (e.lesson_id !== undefined && !isId(e.lesson_id))
        || (e.persona !== undefined && !Object.hasOwn(PHASES, e.persona)))) {
    throw new Error(`Invalid learning event log: ${file}`);
  }
  return data;
}

function recordEvent(project, { signal, persona, lesson_id, note, key, transition }) {
  if (!SIGNALS.includes(signal)) throw new Error(`Expected a signal: ${SIGNALS.join(', ')}`);
  if (persona !== undefined && !Object.hasOwn(PHASES, persona)) throw new Error('Unknown persona');
  if (['helpful', 'recurred'].includes(signal)) {
    if (!isId(lesson_id) || !persona) throw new Error('Lesson feedback requires --lesson and --persona');
  } else if (lesson_id !== undefined) {
    throw new Error('Only helpful and recurred signals take --lesson');
  }
  if (note !== undefined && (typeof note !== 'string' || note.length > 1000)) {
    throw new Error('Keep private notes to 1000 characters or fewer');
  }
  return updateJson(eventsPath(project), readEvents, (data) => {
    const id = fingerprint([data.run_id, signal, persona, lesson_id, key ?? note, transition?.at]);
    const previous = data.events.find((e) => e.id === id);
    if (!previous) {
      data.events.push({
        id, signal, at: transition?.at || new Date().toISOString(), persona, lesson_id, note, transition,
      });
    }
    return { ok: true, id, signal, duplicate: Boolean(previous) };
  });
}

function captureTransition(project, before, after) {
  const edge = `${before.phase}:${after.phase}`;
  const signal = {
    'REVIEW:BUILD': 'review-rework',
    'REVIEW:PLAN': 'spec-dispute',
    'TEST:BUILD': 'test-rework',
  }[edge] || (after.status === 'complete' ? 'delivered' : null);
  if (!signal) return undefined;

  // A committed transition must never be retried because an advisory record failed.
  try {
    return recordEvent(project, {
      signal,
      transition: {
        from: before.phase, to: after.phase, at: after.updated_at, tier: after.tier,
        artifacts: { ...before.artifacts, ...after.artifacts },
      },
    });
  } catch (error) {
    return { ok: false, signal, code: 'LEARNING_CAPTURE_FAILED', message: error.message };
  }
}

function incident(project, id) {
  const event = readEvents(eventsPath(project)).events.find((e) => e.id === id);
  if (!event || !INCIDENTS.includes(event.signal)) throw new Error('Expected a captured incident for this project');
  return event.id;
}

function report({ project, 'projects-root': root }) {
  if (Boolean(root) === Boolean(project)) throw new Error('Supply either --project or --projects-root');
  if (project && !fs.statSync(project).isDirectory()) throw new Error('Expected a project directory');
  const directories = project ? [project] : fs.readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory()).map((entry) => path.join(root, entry.name));
  const signals = {};
  const outcomes = { accepted_without_correction: 0, corrected: 0, unknown: 0 };
  const feedback = {};
  const seen = new Set();
  let events;
  for (const directory of directories) {
    const run = readEvents(eventsPath(directory));
    if (!run.events.length || seen.has(run.run_id)) continue;
    seen.add(run.run_id);
    const types = new Set();
    for (const e of run.events) {
      signals[e.signal] = (signals[e.signal] || 0) + 1;
      types.add(e.signal);
      if (e.signal === 'helpful' || e.signal === 'recurred') {
        const counts = feedback[`${e.lesson_id}:${e.persona}`] ??= { helpful: 0, recurred: 0 };
        counts[e.signal]++;
      }
    }
    if (types.has('correction')) outcomes.corrected++;
    else if (types.has('accepted')) outcomes.accepted_without_correction++;
    else if (types.has('delivered')) outcomes.unknown++;
    if (project) events = run.events.map(({ id, signal, at }) => ({ id, signal, at }));
  }
  const known = outcomes.accepted_without_correction + outcomes.corrected;
  return {
    runs: seen.size, signals, outcomes, feedback, events,
    acceptance_rate: known ? outcomes.accepted_without_correction / known : null,
  };
}

module.exports = { PHASES, captureTransition, incident, recordEvent, report };
