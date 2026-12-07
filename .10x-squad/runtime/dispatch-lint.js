'use strict';

// Deterministic, advisory lint for the text agents hand each other (dispatch
// payloads) and the text they hand back. It measures; it never rewrites and it
// never judges quality. Thresholds are unvalidated defaults chosen from observed
// payload sizes, not from a benchmark of brief length versus outcome.

const fs = require('node:fs');

const REQUIRED_FIELDS = ['Workspace', 'Read first', 'Task', 'Return', 'Done when'];
const OPTIONAL_FIELDS = ['Voice', 'Scope', 'Constraints'];
const DEFAULTS = { maxChars: 6000, maxDuplicateShare: 0.15, ngram: 8 };

const PERSONA_RESTATEMENT = /^\s*you are (?:the )?(?:a |an )?(?:10x-)?(?:einstein|peter|linus|cobalt|sentinel|ralph|senior|expert)\b/im;
const PLEASANTRY = /\b(?:please|thank you|thanks|i would like you to|i'd like you to|kindly)\b/i;
const OWNERSHIP_BOILERPLATE = /\b(?:sentinel|ralph|cobalt|linus|peter|einstein) owns\b/i;
const POINTER = /(?:[A-Za-z]:\\|\/|\.\/|\.\.\/)[\w.@\-/\\]+\.[A-Za-z0-9]+|(?:[\w.-]+\/)+[\w.-]+\.[A-Za-z0-9]+/g;
const TRACE_ID = /\b(?:AC|D|K|Q)\d+\b/g;

function words(text) {
  return text.toLowerCase().match(/[\p{L}\p{N}_./#-]+/gu) || [];
}

function ngrams(tokens, size) {
  const grams = [];
  for (let i = 0; i + size <= tokens.length; i += 1) grams.push(tokens.slice(i, i + size).join(' '));
  return grams;
}

function duplicateShare(text, references, size) {
  const grams = ngrams(words(text), size);
  if (grams.length === 0 || references.length === 0) return 0;
  const known = new Set(references.flatMap((reference) => ngrams(words(reference), size)));
  return grams.filter((gram) => known.has(gram)).length / grams.length;
}

function syllables(word) {
  const groups = word.toLowerCase().replace(/[^a-z]/g, '').replace(/e$/, '').match(/[aeiouy]+/g);
  return Math.max(1, groups ? groups.length : 0);
}

function readability(text) {
  const prose = text.replace(/```[\s\S]*?```/g, ' ').replace(POINTER, ' ');
  const sentences = prose.split(/[.!?]+(?:\s|$)|\n{2,}/).map((part) => part.trim()).filter((part) => /[A-Za-z]/.test(part));
  const tokens = prose.match(/[A-Za-z]+(?:'[a-z]+)?/g) || [];
  if (sentences.length === 0 || tokens.length === 0) return { sentences: 0, avg_sentence_words: 0, fk_grade: 0 };
  const wordsPerSentence = tokens.length / sentences.length;
  const syllablesPerWord = tokens.reduce((sum, token) => sum + syllables(token), 0) / tokens.length;
  return {
    sentences: sentences.length,
    avg_sentence_words: Math.round(wordsPerSentence * 10) / 10,
    fk_grade: Math.round((0.39 * wordsPerSentence + 11.8 * syllablesPerWord - 15.59) * 10) / 10,
  };
}

function fieldsPresent(text, names) {
  return names.filter((name) => new RegExp(String.raw`^\s*[-*]?\s*\**${name}\**\s*:`, 'im').test(text));
}

function lintText(text, { kind = 'dispatch', references = [], maxChars = DEFAULTS.maxChars, maxDuplicateShare = DEFAULTS.maxDuplicateShare } = {}) {
  const tokens = words(text);
  const fenced = (text.match(/```[\s\S]*?```/g) || []).reduce((sum, block) => sum + block.length, 0);
  const pointers = (text.match(POINTER) || []).length;
  const traceIds = new Set(text.match(TRACE_ID) || []).size;
  const share = duplicateShare(text, references, DEFAULTS.ngram);

  const metrics = {
    chars: text.length,
    words: tokens.length,
    est_tokens: Math.ceil(text.length / 4),
    pointers,
    pointers_per_100_words: tokens.length ? Math.round((pointers / tokens.length) * 1000) / 10 : 0,
    trace_ids: traceIds,
    fenced_share: text.length ? Math.round((fenced / text.length) * 1000) / 1000 : 0,
    duplicate_share: Math.round(share * 1000) / 1000,
    ...readability(text),
  };

  const warnings = [];
  if (text.length > maxChars) warnings.push({ code: 'OVER_SIZE', limit: maxChars, actual: text.length });
  if (share > maxDuplicateShare) warnings.push({ code: 'RESTATES_LOADED_TEXT', limit: maxDuplicateShare, actual: metrics.duplicate_share });
  if (PERSONA_RESTATEMENT.test(text)) warnings.push({ code: 'RESTATES_PERSONA' });
  if (OWNERSHIP_BOILERPLATE.test(text)) warnings.push({ code: 'RESTATES_OWNERSHIP' });
  if (PLEASANTRY.test(text)) warnings.push({ code: 'PLEASANTRIES' });
  if (metrics.fenced_share > 0.5 && pointers === 0) warnings.push({ code: 'INLINES_INSTEAD_OF_POINTING', fenced_share: metrics.fenced_share });

  if (kind === 'dispatch') {
    const present = fieldsPresent(text, [...REQUIRED_FIELDS, ...OPTIONAL_FIELDS]);
    metrics.field_coverage = `${REQUIRED_FIELDS.filter((name) => present.includes(name)).length}/${REQUIRED_FIELDS.length}`;
    const missing = REQUIRED_FIELDS.filter((name) => !present.includes(name));
    if (missing.length > 0) warnings.push({ code: 'MISSING_FIELDS', fields: missing });
  }

  return { ok: true, kind, metrics, warnings };
}

function lintFile(filePath, options = {}) {
  const { against = [], ...rest } = options;
  return lintText(fs.readFileSync(filePath, 'utf8'), {
    ...rest,
    references: against.map((reference) => fs.readFileSync(reference, 'utf8')),
  });
}

module.exports = { DEFAULTS, OPTIONAL_FIELDS, REQUIRED_FIELDS, lintFile, lintText };
