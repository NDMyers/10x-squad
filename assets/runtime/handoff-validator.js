'use strict';

const crypto = require('node:crypto');

function digestText(value) {
  return value === undefined ? null : crypto.createHash('sha256').update(value).digest('hex');
}

function numericTraceSort(left, right) {
  return Number(left.replace(/\D/g, '')) - Number(right.replace(/\D/g, ''));
}

function uniqueSorted(values) {
  return [...new Set(values)].sort(numericTraceSort);
}

function withoutFencedBlocks(markdown) {
  let fence = null;
  return markdown.split(/\r?\n/).map((line) => {
    if (fence) {
      const closer = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (closer && closer[1][0] === fence[0] && closer[1].length >= fence.length) fence = null;
      return '';
    }
    const opener = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (opener && (opener[1][0] === '~' || !opener[2].includes('`'))) {
      fence = opener[1];
      return '';
    }
    return line;
  }).join('\n');
}

function extractIds(text, prefix) {
  return extractProseIds(withoutFencedBlocks(text), prefix);
}

function extractProseIds(text, prefix) {
  const pattern = new RegExp(String.raw`\b${prefix}(\d+)\b`, 'g');
  return uniqueSorted([...text.matchAll(pattern)].map((match) => `${prefix}${match[1]}`));
}

function extractSection(markdown, heading) {
  return extractProseSection(withoutFencedBlocks(markdown), heading) ?? '';
}

function extractProseSection(prose, heading) {
  const matches = typeof heading === 'string' ? (line) => line === `## ${heading}` : heading;
  const lines = prose.split('\n');
  const start = lines.findIndex((line) => matches(line.trim()));
  if (start === -1) {
    return null;
  }

  const end = lines.findIndex((line, index) => index > start && /^##\s+/.test(line));
  return lines.slice(start + 1, end === -1 ? undefined : end).join('\n');
}

function decisionTableIds(prose) {
  const table = extractProseSection(prose, 'Decision Table') ?? '';
  return uniqueSorted(
    table
      .split(/\r?\n/)
      .map((line) => /^\s*\|\s*(D\d+)\s*\|/.exec(line))
      .filter(Boolean)
      .map((match) => match[1])
  );
}

function parseIdList(text, prefixes) {
  const allowedPrefixes = Array.isArray(prefixes) ? prefixes : [prefixes];
  const values = text.split(',').map((value) => value.trim());
  const pattern = new RegExp(String.raw`^(?:${allowedPrefixes.join('|')})\d+$`);
  return values.length > 0 && values.every((value) => pattern.test(value)) ? values : null;
}

function splitCitationGroup(group, itemPrefixes = ['AC']) {
  const unicodeArrow = group.indexOf('←');
  const asciiArrow = group.indexOf('<-');
  if (unicodeArrow !== -1 && asciiArrow !== -1) {
    return null;
  }

  const arrowIndex = unicodeArrow !== -1 ? unicodeArrow : asciiArrow;
  const arrowLength = unicodeArrow !== -1 ? 1 : 2;
  if (arrowIndex === -1) {
    const items = parseIdList(group.trim(), itemPrefixes);
    return {
      items,
      acceptanceCriteria: items ? items.filter((id) => id.startsWith('AC')) : null,
      constraints: items ? items.filter((id) => id.startsWith('K')) : null,
      decisions: [],
    };
  }
  const arrow = group.slice(arrowIndex + arrowLength);
  if (arrow.includes('←') || arrow.includes('<-')) {
    return null;
  }
  const items = parseIdList(group.slice(0, arrowIndex).trim(), itemPrefixes);
  return {
    items,
    acceptanceCriteria: items ? items.filter((id) => id.startsWith('AC')) : null,
    constraints: items ? items.filter((id) => id.startsWith('K')) : null,
    decisions: parseIdList(arrow.trim(), ['D']),
  };
}

function parseCitation(citation, itemPrefixes = ['AC']) {
  const groups = [];
  for (const rawGroup of citation.split(';')) {
    const group = splitCitationGroup(rawGroup.trim(), itemPrefixes);
    if (!group?.items || !group?.decisions) {
      return null;
    }
    groups.push(group);
  }
  return groups.length > 0 ? groups : null;
}

function parseNumberedCitedSection(section, itemPrefix) {
  const entries = [];
  const malformedIds = [];

  for (const line of section.split('\n')) {
    const citedIds = extractProseIds(line, itemPrefix);
    if (citedIds.length === 0) {
      continue;
    }

    const prefix = /^\s*\d+[.)]\s+\(/.exec(line);
    const closingParenthesis = prefix === null ? -1 : line.indexOf(')', prefix[0].length);
    const citation = closingParenthesis === -1 ? '' : line.slice(prefix[0].length, closingParenthesis);
    const citationGroups = parseCitation(citation, [itemPrefix]);
    const itemIds = citationGroups?.flatMap((group) => group.items) || [];
    const decisionIds = citationGroups?.flatMap((group) => group.decisions) || [];
    const hasDescription = closingParenthesis !== -1 && line.slice(closingParenthesis + 1).trim().length > 0;
    if (!citationGroups || !hasDescription || itemIds.length !== 1 || citedIds.length !== 1 || citedIds[0] !== itemIds[0]) {
      malformedIds.push(...citedIds);
      continue;
    }
    entries.push({ id: itemIds[0], decisions: uniqueSorted(decisionIds) });
  }

  return { entries, malformedIds: uniqueSorted(malformedIds) };
}

function parseChangelistLine(line, index) {
  if (line.trim().length === 0) {
    return {
      citedAcceptanceCriteria: [],
      citedConstraints: [],
      citedDecisions: [],
      entry: null,
      malformed: false,
      line: index + 1,
    };
  }

  const citedAcceptanceCriteria = extractProseIds(line, 'AC');
  const citedConstraints = extractProseIds(line, 'K');
  const citedDecisions = extractProseIds(line, 'D');
  const supportEntry = /^\s*-\s+`[^`]+`\s+\(support\)\s+(?:—|--|-)\s+\S/.test(line);
  if (supportEntry) {
    return {
      citedAcceptanceCriteria: [],
      citedConstraints: [],
      citedDecisions: [],
      entry: null,
      malformed: false,
      line: index + 1,
    };
  }
  if (citedAcceptanceCriteria.length === 0 && citedConstraints.length === 0 && citedDecisions.length === 0) {
    return { citedAcceptanceCriteria, citedConstraints, citedDecisions, entry: null, malformed: true, line: index + 1 };
  }

  const prefix = /^\s*-\s+`/.exec(line);
  const closingBacktick = prefix === null ? -1 : line.indexOf('`', prefix[0].length);
  const afterPath = closingBacktick === -1 ? '' : line.slice(closingBacktick + 1).trimStart();
  const closingParenthesis = afterPath.startsWith('(') ? afterPath.indexOf(')') : -1;
  const citation = closingParenthesis === -1 ? '' : afterPath.slice(1, closingParenthesis);
  const summary = closingParenthesis === -1 ? '' : afterPath.slice(closingParenthesis + 1).trimStart();
  const citationGroups = parseCitation(citation, ['AC', 'K']);
  if (!citationGroups || !/^(?:—|--|-)\s+\S/.test(summary)) {
    return { citedAcceptanceCriteria, citedConstraints, citedDecisions, entry: null, malformed: true, line: index + 1 };
  }
  return {
    citedAcceptanceCriteria,
    citedConstraints,
    citedDecisions,
    malformed: false,
    line: index + 1,
    entry: {
      acceptanceCriteria: uniqueSorted(citationGroups.flatMap((group) => group.acceptanceCriteria)),
      constraints: uniqueSorted(citationGroups.flatMap((group) => group.constraints)),
      decisions: uniqueSorted(citationGroups.flatMap((group) => group.decisions)),
    },
  };
}

function parseChangelist(prose) {
  const parsedLines = (extractProseSection(prose, 'Changelist') ?? '')
    .split('\n')
    .map((line, index) => parseChangelistLine(line, index));
  const entries = parsedLines.flatMap((line) => (line.entry === null ? [] : [line.entry]));
  const malformedIds = parsedLines.filter((line) => line.malformed).flatMap((line) => line.citedAcceptanceCriteria);
  const malformedConstraintIds = parsedLines.filter((line) => line.malformed).flatMap((line) => line.citedConstraints);
  const allAcceptanceCriteria = parsedLines.flatMap((line) => line.citedAcceptanceCriteria);
  const allConstraints = parsedLines.flatMap((line) => line.citedConstraints);
  const allDecisions = parsedLines.flatMap((line) => line.citedDecisions);
  const malformedLines = parsedLines.filter((line) => line.malformed).map((line) => line.line);

  return {
    entries,
    malformedIds: uniqueSorted(malformedIds),
    malformedConstraintIds: uniqueSorted(malformedConstraintIds),
    malformedLines,
    allAcceptanceCriteria: uniqueSorted(allAcceptanceCriteria),
    allConstraints: uniqueSorted(allConstraints),
    allDecisions: uniqueSorted(allDecisions),
  };
}

// Experience criteria (`Q#`) are the qualities no assertion can decide — look,
// feel, polish. They are graded by someone using the running product, so the
// spec only has to name them; the build and the review must then account for
// every one of them.
function parseExperienceCriteria(spec) {
  return experienceIdsIn(withoutFencedBlocks(spec));
}

function experienceIdsIn(prose) {
  const ids = [];
  for (const line of (extractProseSection(prose, 'Experience Criteria') ?? '').split('\n')) {
    const match = /^\s*\d+[.)]\s+\((Q\d+)\)\s+\S/.exec(line);
    if (match) {
      ids.push(match[1]);
    }
  }
  return ids;
}

// `## Observed` is the builder's account of running the thing it built. A
// passing gate proves the trace chain is intact, never that the product works;
// this section is where the build says what was actually seen, and — just as
// important — what was not.
function parseObserved(prose) {
  const section = extractProseSection(prose, 'Observed');
  const observed = [];
  const notObserved = [];
  const malformedLines = [];

  (section ?? '').split('\n').forEach((line, index) => {
    if (line.trim().length === 0 || !/^\s*-\s+/.test(line)) {
      return;
    }
    const match = /^\s*-\s+\(([^)]+)\)\s+(OBSERVED|NOT_OBSERVED)\s+(?:—|--|-)\s+\S/.exec(line);
    const ids = match ? parseIdList(match[1], ['AC', 'Q']) : null;
    if (!ids) {
      malformedLines.push(index + 1);
      return;
    }
    (match[2] === 'OBSERVED' ? observed : notObserved).push(...ids);
  });

  // A criterion claimed both ways is not observed: the conservative reading wins.
  const notObservedSet = new Set(notObserved);
  return {
    declared: section !== null,
    observed: uniqueSorted(observed.filter((id) => !notObservedSet.has(id))),
    notObserved: uniqueSorted(notObserved),
    malformedLines,
  };
}

function difference(left, right) {
  const rightSet = new Set(right);
  return left.filter((value) => !rightSet.has(value));
}

function duplicateIds(values) {
  const seen = new Set();
  const duplicates = new Set();
  for (const value of values) {
    if (seen.has(value)) {
      duplicates.add(value);
    }
    seen.add(value);
  }
  return [...duplicates].sort(numericTraceSort);
}

function addError(errors, code, ids) {
  if (ids.length > 0) {
    errors.push({ code, ids });
  }
}

function validateHandoff({ brief, spec, build }) {
  if (typeof spec !== 'string') {
    throw new TypeError('spec must be a string');
  }
  if (build !== undefined && typeof build !== 'string') {
    throw new TypeError('build must be a string when provided');
  }
  if (brief !== undefined && typeof brief !== 'string') {
    throw new TypeError('brief must be a string when provided');
  }

  const specProse = withoutFencedBlocks(spec);
  const buildProse = build === undefined ? null : withoutFencedBlocks(build);
  const decisions = brief === undefined ? [] : decisionTableIds(withoutFencedBlocks(brief));
  const parsedCriteria = parseNumberedCitedSection(extractProseSection(specProse, 'Acceptance Criteria') ?? '', 'AC');
  const entries = parsedCriteria.entries;
  const acceptanceCriteria = uniqueSorted(entries.map((entry) => entry.id));
  const constraintsSection = extractProseSection(specProse, 'Constraints') ?? '';
  const hasConstraintsSection = constraintsSection.trim().length > 0;
  const parsedConstraints = parseNumberedCitedSection(constraintsSection, 'K');
  const constraintEntries = parsedConstraints.entries;
  const constraints = uniqueSorted(constraintEntries.map((entry) => entry.id));
  const specDecisionIds = extractProseIds(specProse, 'D');
  const changelist = buildProse === null ? null : parseChangelist(buildProse);
  const implementedAcceptanceCriteria = changelist === null
    ? []
    : uniqueSorted(changelist.entries.flatMap((entry) => entry.acceptanceCriteria));
  const implementedConstraints = changelist === null
    ? []
    : uniqueSorted(changelist.entries.flatMap((entry) => entry.constraints));
  const errors = [];

  if (acceptanceCriteria.length === 0) {
    errors.push({ code: 'NO_ACCEPTANCE_CRITERIA', ids: [] });
  }
  addError(errors, 'MALFORMED_ACCEPTANCE_CRITERIA', parsedCriteria.malformedIds);
  addError(errors, 'DUPLICATE_ACCEPTANCE_CRITERIA', duplicateIds(entries.map((entry) => entry.id)));

  if (hasConstraintsSection) {
    addError(errors, 'MALFORMED_CONSTRAINTS', parsedConstraints.malformedIds);
    addError(errors, 'DUPLICATE_CONSTRAINTS', duplicateIds(constraintEntries.map((entry) => entry.id)));
  }

  if (brief !== undefined) {
    const criteriaWithoutDecisions = entries.filter((entry) => entry.decisions.length === 0).map((entry) => entry.id);
    const constraintsWithoutDecisions = constraintEntries
      .filter((entry) => entry.decisions.length === 0)
      .map((entry) => entry.id);
    const consumedDecisions = uniqueSorted([
      ...entries.flatMap((entry) => entry.decisions),
      ...constraintEntries.flatMap((entry) => entry.decisions),
    ]);
    const deferredDecisions = extractProseIds(extractProseSection(specProse, 'Deferred Decisions') ?? '', 'D');

    addError(errors, 'ACCEPTANCE_CRITERIA_WITHOUT_DECISIONS', uniqueSorted(criteriaWithoutDecisions));
    addError(errors, 'CONSTRAINTS_WITHOUT_DECISIONS', uniqueSorted(constraintsWithoutDecisions));
    addError(errors, 'UNKNOWN_SPEC_DECISIONS', difference(specDecisionIds, decisions));
    addError(errors, 'UNCONSUMED_DECISIONS', difference(decisions, [...consumedDecisions, ...deferredDecisions]));
    if (changelist !== null) {
      addError(errors, 'UNKNOWN_BUILD_DECISIONS', difference(changelist.allDecisions, decisions));
    }
  }

  if (changelist !== null) {
    addError(errors, 'MALFORMED_CHANGELIST_CITATIONS', changelist.malformedIds);
    addError(errors, 'MALFORMED_CHANGELIST_CONSTRAINTS', changelist.malformedConstraintIds);
    if (changelist.malformedLines.length > 0) {
      errors.push({ code: 'MALFORMED_CHANGELIST_ENTRIES', lines: changelist.malformedLines });
    }
    addError(
      errors,
      'UNKNOWN_BUILD_ACCEPTANCE_CRITERIA',
      difference(changelist.allAcceptanceCriteria, acceptanceCriteria)
    );
    addError(
      errors,
      'UNIMPLEMENTED_ACCEPTANCE_CRITERIA',
      difference(acceptanceCriteria, implementedAcceptanceCriteria)
    );
    if (hasConstraintsSection || changelist.allConstraints.length > 0) {
      addError(errors, 'UNKNOWN_BUILD_CONSTRAINTS', difference(changelist.allConstraints, constraints));
      addError(errors, 'UNIMPLEMENTED_CONSTRAINTS', difference(constraints, implementedConstraints));
    }
  }

  const experienceIds = experienceIdsIn(specProse);
  const experienceCriteria = uniqueSorted(experienceIds);
  addError(errors, 'DUPLICATE_EXPERIENCE_CRITERIA', duplicateIds(experienceIds));

  const observedSection = buildProse === null ? null : parseObserved(buildProse);
  let observation = null;
  if (observedSection !== null && (observedSection.declared || experienceCriteria.length > 0)) {
    const reportable = [...acceptanceCriteria, ...experienceCriteria];
    const reported = [...observedSection.observed, ...observedSection.notObserved];
    if (observedSection.malformedLines.length > 0) {
      errors.push({ code: 'MALFORMED_OBSERVED_ENTRIES', lines: observedSection.malformedLines });
    }
    addError(errors, 'UNKNOWN_OBSERVED_IDS', difference(reported, reportable));
    // Opt-in strictness: a spec that names experience criteria obliges the
    // build to say, for each one, whether it was seen. Acceptance criteria stay
    // advisory here so builds that predate `## Observed` still pass.
    addError(errors, 'UNREPORTED_EXPERIENCE_CRITERIA', difference(experienceCriteria, reported));
    observation = {
      declared: observedSection.declared,
      observed: observedSection.observed.filter((id) => reportable.includes(id)),
      not_observed: observedSection.notObserved.filter((id) => reportable.includes(id)),
      unreported: difference(reportable, reported),
    };
  }

  const result = {
    ok: errors.length === 0,
    decisions,
    acceptance_criteria: acceptanceCriteria,
    input_hashes: {
      brief: digestText(brief),
      spec: digestText(spec),
      build: digestText(build),
    },
    errors,
  };
  if (hasConstraintsSection || (changelist !== null && changelist.allConstraints.length > 0)) {
    result.constraints = constraints;
  }
  if (experienceCriteria.length > 0) {
    result.experience_criteria = experienceCriteria;
  }
  if (observation !== null) {
    result.observation = observation;
  }
  return result;
}

module.exports = {
  digestText,
  extractIds,
  extractProseSection,
  extractSection,
  parseExperienceCriteria,
  validateHandoff,
  withoutFencedBlocks,
};