'use strict';

const { checkFields, isId } = require('./store');
const { advisoryCheck, applyTransition, baselineId, catalog, propose, prose, readPersonal, update } = require('./lessons');
const { liveReplay, planReplay, validateRunner } = require('./replay');

function status(data) {
  if (data.autonomy === undefined) {
    return { mode: 'manual', revision: 0, max_jobs: 0, reserved_jobs: 0, remaining_jobs: 0 };
  }
  checkFields(data.autonomy, ['mode', 'revision', 'harness', 'model', 'max_jobs', 'reservations'], 'learning policy');
  const { mode, revision, harness, model, max_jobs, reservations } = data.autonomy;
  if (!['manual', 'auto'].includes(mode) || !Number.isSafeInteger(revision) || revision < 1
      || !Number.isSafeInteger(max_jobs) || max_jobs < 1
      || !reservations || typeof reservations !== 'object' || Array.isArray(reservations)) {
    throw new Error('Invalid learning policy');
  }
  if (mode === 'auto') validateRunner(harness, model);
  let reserved = 0;
  for (const [id, jobs] of Object.entries(reservations)) {
    if (!isId(id) || !Number.isSafeInteger(jobs) || jobs < 4 || jobs > 40 || jobs % 2 !== 0) {
      throw new Error('Invalid learning budget reservation');
    }
    reserved += jobs;
  }
  if (reserved > max_jobs) throw new Error('Learning reservations exceed the authorized budget');
  return {
    mode, revision, harness, model, max_jobs,
    reserved_jobs: reserved, remaining_jobs: mode === 'auto' ? max_jobs - reserved : 0,
  };
}

function policy({ mode, harness, model, 'max-jobs': limit }) {
  if (mode === undefined && !harness && !model && !limit) return status(readPersonal());
  if (mode === 'auto') {
    validateRunner(harness, model);
    if (limit === undefined) throw new Error('Automatic learning requires an explicit --max-jobs budget');
  } else if (mode !== 'manual' || harness || model || limit) {
    throw new Error('Use --mode manual alone, or --mode auto with --harness, --model and --max-jobs');
  }
  return update((data) => {
    const previous = status(data);
    const maxJobs = mode === 'auto' ? limit : previous.max_jobs;
    if (mode === previous.mode && harness === previous.harness && model === previous.model
        && maxJobs === previous.max_jobs) return previous;
    data.autonomy = {
      mode, harness, model, max_jobs: maxJobs, revision: previous.revision + 1,
      reservations: data.autonomy?.reservations || {},
    };
    return status(data);
  });
}

function checkAuthorization(data, authorization, plan, requireReservation = true) {
  const current = status(data);
  if (current.mode !== 'auto' || current.revision !== authorization.revision
      || current.model !== authorization.model || current.harness !== authorization.harness
      || (requireReservation && data.autonomy.reservations[plan.lesson_id] !== plan.jobs.length)) {
    throw new Error('Learning authorization changed; automatic replay stopped');
  }
  const records = catalog(data);
  if (records.get(plan.lesson_id)?.status !== 'candidate' || baselineId(records) !== plan.baseline_id) {
    throw new Error('Lesson or active baseline changed; automatic replay stopped');
  }
  return current;
}

function reserve(plan, authorization) {
  return update((data) => {
    const current = checkAuthorization(data, authorization, plan, false);
    if (Object.hasOwn(data.autonomy.reservations, plan.lesson_id)) return { status: 'already_reserved' };
    if (plan.jobs.length > current.remaining_jobs) {
      return { status: 'budget_exhausted', required_jobs: plan.jobs.length, remaining_jobs: current.remaining_jobs };
    }
    // Debit the whole pair set before starting any client. A crash must not free
    // an unknown amount of spent budget or let another workspace replay it.
    data.autonomy.reservations[plan.lesson_id] = plan.jobs.length;
    return { status: 'reserved', jobs: plan.jobs.length };
  });
}

function submit(options) {
  const lesson = propose(options);
  const authorization = status(readPersonal());
  if (authorization.mode !== 'auto') return { lesson, automation: { status: 'manual' } };
  if (lesson.status !== 'candidate') return { lesson, automation: { status: 'already_processed' } };
  if (!options.suite) return { lesson, automation: { status: 'needs_suite' } };
  const plan = planReplay(lesson.id, options.suite);
  for (const job of plan.jobs) prose(job.prompt, { scenario: true });
  const reservation = reserve(plan, authorization);
  if (reservation.status !== 'reserved') return { lesson, automation: reservation };

  const result = liveReplay(plan, authorization.harness, authorization.model, () => {
    checkAuthorization(readPersonal(), authorization, plan);
  });
  return update((data) => {
    const current = checkAuthorization(data, authorization, plan);
    const automation = { jobs: reservation.jobs, remaining_jobs: current.remaining_jobs };
    const evaluated = applyTransition(data, lesson.id, 'evaluated', { by: 'policy', result });
    if (!evaluated.evaluation.eligible) {
      return {
        ok: false, code: 'LESSON_NOT_IMPROVED', lesson: evaluated,
        automation: { ...automation, status: 'not_improved' },
      };
    }
    if (!advisoryCheck(evaluated)) {
      return { lesson: evaluated, automation: { ...automation, status: 'review_required' } };
    }
    applyTransition(data, lesson.id, 'approved', { by: 'policy', evaluation: evaluated.evaluation.id });
    const active = applyTransition(data, lesson.id, 'active', { by: 'policy' });
    return { lesson: active, automation: { ...automation, status: 'activated' } };
  });
}

module.exports = { policy, submit };
