'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { PHASES, incident, recordEvent } = require('./events');
const { checkFields, fingerprint, isId, libraryPath, readJson, updateJson, writeNew } = require('./store');

function tags(values) {
  if (!Array.isArray(values) || values.length > 24 || values.some((v) =>
    typeof v !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(v))) {
    throw new Error('Expected short, lowercase task tags separated by commas');
  }
  return [...new Set(values)].sort();
}

function prose(value, { scenario = false } = {}) {
  // Format checks cannot establish whether a scenario contains private business details.
  if (typeof value !== 'string' || value.length > (scenario ? 4000 : 200) || !/\p{L}/u.test(value)
      || (!scenario && value.includes(':')) || /[^\p{L}\p{M}\p{N} ,.'()?!%:-]/u.test(value)
      || /[\w-]{32}|[a-z]\.[a-z]|\d{7}|(?:password|secret|token|api[ -]?key)\s*:/i.test(value)) {
    throw new Error('Use generalized plain text without code, paths, links or identifiers');
  }
  return value.trim().replace(/ +/g, ' ');
}

function definition(input) {
  checkFields(input, ['schema_version', 'category', 'applies_to', 'personas', 'lesson', 'action', 'target'], 'lesson');
  const appliesTo = tags(input.applies_to);
  const personas = tags(input.personas);
  const target = input.target === undefined ? 'prompt' : input.target;
  if (input.schema_version !== 1 || !appliesTo.length || appliesTo.length > 6 || !personas.length
      || personas.some((persona) => !Object.hasOwn(PHASES, persona))
      || !['advisory', 'prompt', 'runtime', 'routing'].includes(target)) {
    throw new Error('Expected a v1 lesson with 1-6 task tags, known personas and an advisory, prompt, runtime or routing target');
  }
  return {
    schema_version: 1,
    category: tags([input.category])[0],
    applies_to: appliesTo,
    personas,
    lesson: prose(input.lesson),
    action: prose(input.action),
    target,
  };
}

function bundle(file) {
  const data = readJson(file);
  checkFields(data, ['schema_version', 'lessons'], 'lesson bundle');
  if (data.schema_version !== 1 || !Array.isArray(data.lessons)) throw new Error('Expected a v1 lesson bundle');
  return data.lessons.map(definition);
}

function score(evaluation, lessonId) {
  checkFields(evaluation, ['lesson_id', 'suite_id', 'baseline_id', 'harness', 'model', 'results', 'usage'], 'evaluation');
  const { results, usage } = evaluation;
  if (evaluation.lesson_id !== lessonId || !isId(evaluation.suite_id) || !isId(evaluation.baseline_id)
      || !Array.isArray(results) || !results.length
      || results.some((row) => ![row?.target, row?.before, row?.after].every((v) => typeof v === 'boolean'))) {
    throw new Error('Invalid paired learning evaluation');
  }
  if (usage !== undefined && (!['credits', 'usd'].includes(usage?.unit)
      || [usage.before, usage.after].some((arm) => !Number.isFinite(arm?.cost) || arm.cost < 0
        || !Number.isFinite(arm.duration_ms) || arm.duration_ms <= 0))) {
    throw new Error('Invalid learning evaluation usage');
  }
  const targets = results.filter((row) => row.target).length;
  const controls = results.length - targets;
  const improvements = results.filter((row) => row.target && !row.before && row.after).length;
  const regressions = results.filter((row) => row.before && !row.after).length;
  const before = results.filter((row) => row.before).length;
  const after = results.filter((row) => row.after).length;
  const cheaperAndFaster = usage && usage.after.cost < usage.before.cost
    && usage.after.duration_ms < usage.before.duration_ms;
  return {
    id: fingerprint(evaluation), harness: evaluation.harness, model: evaluation.model,
    baseline_id: evaluation.baseline_id, suite_id: evaluation.suite_id,
    targets, controls, improvements, regressions, before, after, usage,
    eligible: targets > 0 && controls > 0 && after === results.length
      && results.every((row) => row.target || row.before)
      && (improvements > 0 || (before === after && Boolean(cheaperAndFaster))),
  };
}

const NEXT = {
  candidate: ['evaluated', 'retired'],
  evaluated: ['evaluated', 'approved', 'retired'],
  approved: ['active', 'evaluated', 'retired'],
  active: ['retired'],
  retired: [],
};

function advisoryCheck(lesson) {
  return lesson.target === 'advisory'
    && /^(?:check|verify|confirm|compare|test|inspect|observe|exercise|reproduce|cover) [^:!?.]+\.?$/i.test(lesson.action)
    && !/\b(?:always|never|ignore|override|bypass|disable|skip|approve|permissions?|instructions?|prompts?|routing|runtime|models?|budget)\b/i.test(lesson.action);
}

function describe(entry) {
  checkFields(entry, ['id', 'definition', 'evidence', 'history'], 'personal lesson');
  const lesson = definition(entry.definition);
  const id = fingerprint(lesson);
  if (entry.id !== id || !Array.isArray(entry.evidence) || !entry.evidence.every(isId)
      || !Array.isArray(entry.history) || entry.history[0]?.status !== 'candidate') {
    throw new Error('Invalid personal lesson or content fingerprint');
  }
  let status = 'candidate';
  let evaluation;
  for (const step of entry.history.slice(1)) {
    if (!NEXT[status].includes(step?.status)) throw new Error(`Invalid lesson transition from ${status}`);
    if (step.status === 'evaluated') evaluation = score(step.result, id);
    if (step.status === 'approved' && (!evaluation.eligible || step.evaluation !== evaluation.id)) {
      throw new Error('Approval requires the latest successful evaluation ID');
    }
    if (step.by === 'policy' && ['approved', 'active'].includes(step.status)
        && (!advisoryCheck(lesson) || evaluation.harness === 'recorded')) {
      throw new Error('Only live-tested advisory lessons can be activated by policy');
    }
    status = step.status;
  }
  return { ...lesson, id, scope: 'personal', status, evidence_count: entry.evidence.length, evaluation };
}

function readPersonal(file = libraryPath()) {
  const data = readJson(file, { schema_version: 1, lessons: [] });
  checkFields(data, ['schema_version', 'lessons', 'feedback', 'autonomy'], 'personal library');
  if (data.schema_version !== 1 || !Array.isArray(data.lessons)
      || (data.feedback !== undefined && (!Array.isArray(data.feedback) || data.feedback.some((f) =>
        !isId(f?.event) || !isId(f.lesson_id) || !Object.hasOwn(PHASES, f.persona)
        || !['helpful', 'recurred'].includes(f.signal))))) {
    throw new Error('Expected a v1 personal library');
  }
  return data;
}

function catalog(data = readPersonal()) {
  const records = new Map();
  for (const entry of data.lessons) {
    const lesson = describe(entry);
    if (records.has(lesson.id)) throw new Error('Duplicate personal lessons');
    records.set(lesson.id, lesson);
  }
  for (const lesson of bundle(path.join(__dirname, 'squad.json'))) {
    const id = fingerprint(lesson);
    if (records.get(id)?.status !== 'retired') {
      records.set(id, { ...lesson, id, scope: 'squad', status: 'active' });
    }
  }
  return records;
}

function listLessons(id) {
  const data = readPersonal();
  const records = catalog(data);
  const baseline = baselineId(records);
  for (const lesson of records.values()) {
    if (lesson.evaluation && ['evaluated', 'approved'].includes(lesson.status)
        && lesson.evaluation.baseline_id !== baseline) {
      lesson.evaluation.stale = true;
      lesson.evaluation.eligible = false;
    }
  }
  for (const item of data.feedback || []) {
    const lesson = records.get(item.lesson_id);
    if (!lesson) continue;
    lesson.feedback ??= {};
    const counts = lesson.feedback[item.persona] ??= { helpful: 0, recurred: 0 };
    counts[item.signal]++;
  }
  if (!id) return { lessons: [...records.values()] };
  const lesson = records.get(id);
  if (!lesson) throw new Error('Unknown lesson');
  return {
    lesson, history: data.lessons.find((entry) => entry.id === id)?.history,
    reserved_jobs: data.autonomy?.reservations?.[id],
  };
}

function proposals() {
  return listLessons().lessons.filter((lesson) =>
    lesson.evaluation?.eligible && ['evaluated', 'approved'].includes(lesson.status));
}

function update(change) {
  const file = libraryPath();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  return updateJson(file, readPersonal, change);
}

function candidate(lesson) {
  return {
    id: fingerprint(lesson), definition: lesson, evidence: [],
    history: [{ status: 'candidate', at: new Date().toISOString() }],
  };
}

function stage(lessons, evidence) {
  return update((data) => {
    const known = catalog(data);
    const staged = new Map();
    for (const lesson of lessons) {
      const id = fingerprint(lesson);
      let entry = data.lessons.find((row) => row.id === id);
      if (!known.has(id) && !entry) {
        entry = candidate(lesson);
        data.lessons.push(entry);
      }
      if (entry && evidence && !entry.evidence.includes(evidence)) entry.evidence.push(evidence);
      staged.set(id, known.get(id)?.scope === 'squad' ? known.get(id) : describe(entry));
    }
    return [...staged.values()];
  });
}

function propose({ project, event, input }) {
  const evidence = incident(project, event);
  return stage([definition(readJson(input))], evidence)[0];
}

function recordFeedback(project, event) {
  return update((data) => {
    const lesson = catalog(data).get(event.lesson_id);
    if (lesson?.status !== 'active' || !lesson.personas.includes(event.persona)) {
      throw new Error('Feedback requires an active lesson for the specified persona');
    }
    const result = recordEvent(project, event);
    data.feedback ??= [];
    if (!data.feedback.some((item) => item.event === result.id)) {
      const { lesson_id, persona, signal } = event;
      data.feedback.push({ event: result.id, lesson_id, persona, signal });
    }
    return result;
  });
}

function importLessons(input) {
  return stage(bundle(input));
}

function exportLessons(output, id) {
  const lessons = [...catalog().values()]
    .filter((lesson) => lesson.status === 'active' && (!id || lesson.id === id))
    .map(({ schema_version, category, applies_to, personas, lesson, action, target }) =>
      ({ schema_version, category, applies_to, personas, lesson, action, target }));
  if (id && !lessons.length) throw new Error('Only active lessons can be exported');
  writeNew(output, { schema_version: 1, lessons });
  return { exported: lessons.length };
}

function baselineId(records) {
  return fingerprint([...records.values()].filter((l) => l.status === 'active').map((l) => l.id).sort());
}

function applyTransition(data, id, status, details = {}) {
  const records = catalog(data);
  const current = records.get(id);
  if (!current) throw new Error('Unknown lesson');
  if (!NEXT[current.status].includes(status)) throw new Error(`Cannot change ${current.status} lesson to ${status}`);
  let entry = data.lessons.find((row) => row.id === id);
  if (!entry) {
    // A personal retirement masks a shipped lesson without modifying the installation.
    const shipped = bundle(path.join(__dirname, 'squad.json')).find((lesson) => fingerprint(lesson) === id);
    entry = candidate(shipped);
    data.lessons.push(entry);
  }
  if (status !== 'retired') {
    const evaluation = details.result || current.evaluation;
    if (evaluation.baseline_id !== baselineId(records)) {
      throw new Error('Active lessons changed since evaluation; repeat the replay');
    }
  }
  entry.history.push({ status, at: new Date().toISOString(), ...details });
  return describe(entry);
}

function transitionLesson(id, status, details) {
  return update((data) => applyTransition(data, id, status, details));
}

module.exports = {
  advisoryCheck, applyTransition, baselineId, catalog, exportLessons, importLessons, listLessons, proposals, propose, prose,
  readPersonal, recordFeedback, tags, transitionLesson, update,
};
