'use strict';

const fs = require('node:fs');
const { recordEvent, report } = require('./events');
const {
  catalog, exportLessons, importLessons, listLessons, proposals, recordFeedback, transitionLesson,
} = require('./lessons');
const { policy, submit } = require('./autonomy');
const { select, taskContext } = require('./match');
const { evaluate, prepare } = require('./replay');

const HELP = `Usage: learn <action> [options]
  policy   [--mode manual | --mode auto --harness CLI --model MODEL --max-jobs N]
  record   --project DIR --signal NAME [--key KEY] [--note TEXT] [--persona NAME] [--lesson ID]
  report   --project DIR | --projects-root DIR
  propose  --project DIR --event ID --input LESSON.json [--suite SUITE.json]
  list     [--id ID]
  prepare  --id ID --suite SUITE.json --output JOBS.json
  evaluate --id ID --suite SUITE.json (--responses ANSWERS.json | --live true --harness CLI --model MODEL)
  proposals
  approve  --id ID --evaluation EVALUATION_ID
  activate --id ID
  retire   --id ID
  match    --persona NAME [--phase PHASE] [--tags TAG,TAG] [--spec FILE]
  export   --output BUNDLE.json [--id ID]
  import   --input BUNDLE.json

Use an existing project directory. Only record explicit feedback as accepted or correction.
Lesson: {"schema_version":1,"target":"advisory","category":"verification-gap","applies_to":["display-scaling"],"personas":["ralph"],"lesson":"A fix can regress other widths.","action":"Verify several viewport widths."}
Suite: {"schema_version":1,"cases":[{"persona":"ralph","tags":["display-scaling"],"prompt":"...","expected":["..."]}, ...]}
Include a targeted case and an unrelated control. Give only the prepared jobs to the runner.
Responses: {"schema_version":1,"answers":[{"id":"JOB_ID","answer":["..."]}, ...]}
Live CLI adapters (may spend credits): copilot-cli, codex-cli, claude-cli, antigravity-cli.
Manual by default. In auto mode, propose --suite sends synthetic jobs to the configured provider.
The shared lifetime cap counts CLI launches, not credits. Each case reserves two jobs, even on failure.
Only proven advisory checks can auto-activate. Prompt, runtime and routing changes need explicit approval.`;

function parseJobLimit(value) {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error('Set --max-jobs to a positive integer number of CLI invocations');
  }
  return Number(value);
}

function runLearning([action, ...args], parse) {
  const options = (required, optional, readers) => parse(args, required, optional, readers);
  const flags = args.filter((_, index) => index % 2 === 0);
  if (new Set(flags).size !== flags.length) throw new Error('Duplicate learning option');
  if (args.includes('-h')) throw new Error('Use learn --help for help');
  switch (action) {
    case 'policy':
      return { policy: policy(options([], ['mode', 'harness', 'model', 'max-jobs'], { 'max-jobs': parseJobLimit })) };
    case 'record': {
      const { project, lesson, ...event } = options(['project', 'signal'], ['key', 'note', 'persona', 'lesson']);
      return lesson ? recordFeedback(project, { ...event, lesson_id: lesson }) : recordEvent(project, event);
    }
    case 'report':
      return report(options([], ['project', 'projects-root']));
    case 'propose':
      return submit(options(['project', 'event', 'input'], ['suite']));
    case 'list':
      return listLessons(options([], ['id']).id);
    case 'prepare':
      return prepare(options(['id', 'suite', 'output']));
    case 'evaluate': {
      const lesson = evaluate(options(['id', 'suite'], ['responses', 'harness', 'model', 'live']));
      return lesson.evaluation.eligible ? { lesson } : { ok: false, code: 'LESSON_NOT_IMPROVED', lesson };
    }
    case 'proposals':
      options([]);
      return { proposals: proposals() };
    case 'approve': {
      const { id, evaluation } = options(['id', 'evaluation']);
      return { lesson: transitionLesson(id, 'approved', { evaluation }) };
    }
    case 'activate':
    case 'retire':
      return { lesson: transitionLesson(options(['id']).id, action === 'activate' ? 'active' : 'retired') };
    case 'match': {
      const { persona, phase, spec, tags } = options(['persona'], ['phase', 'spec', 'tags']);
      if (!tags && !spec) throw new Error('Supply --tags or --spec');
      const matches = taskContext({ spec: spec && fs.readFileSync(spec, 'utf8'), tags: tags?.split(',') });
      return { lessons: select(catalog(), persona, matches, phase) };
    }
    case 'export': {
      const { output, id } = options(['output'], ['id']);
      return exportLessons(output, id);
    }
    case 'import':
      return { lessons: importLessons(options(['input']).input) };
    default:
      throw new Error(HELP);
  }
}

module.exports = { HELP, runLearning };
