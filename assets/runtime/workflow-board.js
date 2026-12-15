'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');
const { extractIds, extractSection, validateHandoff } = require('./handoff-validator');
const { validateReview } = require('./review-validator');
const { partitionFilePlan, verifyBuild } = require('./build-verifier');
const {
  atomicBoardWrite, personas, resolveBoardProfiles, saveBoardContext, selectContext,
} = require('./board-routing');
const { renderHtmlDashboard } = require('./dashboard-html');
const { hasSensitiveSurface } = require('./context-packet');

const PHASE_ORDER = ['TRIAGE', 'DELIBERATE', 'INTAKE', 'PLAN', 'BUILD', 'REVIEW', 'TEST', 'DELIVER'];
const ARTIFACT_FILES = {
  context: 'CONTEXT.md',
  brief: 'brief.md',
  spec: 'spec.md',
  gate_plan: 'gate-plan.json',
  build: 'build.md',
  gate_build: 'gate-build.json',
  review: 'review.md',
  sentinel_review: 'sentinel-review.md',
  tests: 'tests.md',
};

function readBoardArtifacts(projectDirectory, artifacts) {
  const stats = {};
  const content = {};
  const observations = new Map();
  for (const [name, filename] of Object.entries(ARTIFACT_FILES)) {
    const relativePath = artifacts[name] || filename;
    if (typeof relativePath !== 'string') continue;
    const fullPath = path.resolve(projectDirectory, relativePath);
    if (!observations.has(fullPath)) {
      let stat;
      try {
        stat = fs.statSync(fullPath, { throwIfNoEntry: false });
      } catch {}
      observations.set(fullPath, { stat });
    }
    const observation = observations.get(fullPath);
    const { stat } = observation;
    if (!stat) continue;
    stats[name] = {
      mtimeMs: stat.mtimeMs,
      birthtimeMs: stat.birthtimeMs || stat.mtimeMs,
      iso: stat.mtime.toISOString(),
    };
    if (name !== 'context' && stat.isFile()) {
      observation.content ??= fs.readFileSync(fullPath, 'utf8');
      content[name] = observation.content;
    }
  }
  return { stats, content };
}

function formatDurationMs(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) {
    return secs > 0 ? `${mins}m ${String(secs).padStart(2, '0')}s` : `${mins}m`;
  }
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}h ${remMins}m`;
}

function loadAndUpdateTelemetry(projectDirectory, state, stats, options = {}) {
  const telemetryPath = path.join(projectDirectory, 'telemetry.json');
  let telemetry = {
    schema_version: 1,
    current_phase: null,
    phase_entered_at: {},
    phase_accumulated_ms: {},
    cycle_counts: { plan: 1, build: 1, verify: 1 },
    ralph_started_in_review: false,
    loopbacks: [],
    last_loopback: null,
  };

  const cache = options.telemetryCache;
  const previousContent = fs.existsSync(telemetryPath) ? fs.readFileSync(telemetryPath, 'utf8') : undefined;
  if (cache?.value && cache.content === previousContent) {
    telemetry = cache.value;
  } else if (previousContent !== undefined) {
    let parsed;
    try {
      parsed = JSON.parse(previousContent);
    } catch (error) {
      throw new Error(`Invalid telemetry file ${telemetryPath}: ${error.message}`, { cause: error });
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`Invalid telemetry file ${telemetryPath}: expected an object`);
    }
    telemetry = {
      ...telemetry,
      ...parsed,
      phase_entered_at: { ...telemetry.phase_entered_at, ...(parsed.phase_entered_at || {}) },
      phase_accumulated_ms: { ...telemetry.phase_accumulated_ms, ...(parsed.phase_accumulated_ms || {}) },
      cycle_counts: { ...telemetry.cycle_counts, ...(parsed.cycle_counts || {}) },
      loopbacks: Array.isArray(parsed.loopbacks) ? parsed.loopbacks : [],
    };
  }

  const lastLoopback = telemetry.last_loopback;
  if (
    lastLoopback &&
    !telemetry.loopbacks.some(
      (loop) =>
        loop.at === lastLoopback.at &&
        loop.from === lastLoopback.from &&
        loop.to === lastLoopback.to &&
        loop.cycle === lastLoopback.cycle
    )
  ) {
    telemetry.loopbacks.push(lastLoopback);
  }

  const nowIso = state.updated_at || new Date().toISOString();
  const nowMs = Date.parse(nowIso) || Date.now();
  const prevPhase = telemetry.current_phase;

  if (prevPhase && prevPhase !== state.phase) {
    const enteredIso = telemetry.phase_entered_at[prevPhase];
    const enteredMs = enteredIso ? Date.parse(enteredIso) : null;
    if (enteredMs && nowMs > enteredMs) {
      telemetry.phase_accumulated_ms[prevPhase] =
        (telemetry.phase_accumulated_ms[prevPhase] || 0) + (nowMs - enteredMs);
    }

    const prevIdx = PHASE_ORDER.indexOf(prevPhase);
    const nextIdx = PHASE_ORDER.indexOf(state.phase);
    if (prevIdx > nextIdx && nextIdx >= 0) {
      if (state.phase === 'BUILD' && ['REVIEW', 'TEST'].includes(prevPhase)) {
        telemetry.cycle_counts.build = (telemetry.cycle_counts.build || 1) + 1;
        const loop = {
          from: prevPhase,
          to: 'BUILD',
          reason: prevPhase === 'TEST' ? 'FAILURES_FOUND' : 'REQUEST_CHANGES',
          cycle: telemetry.cycle_counts.build,
          at: nowIso,
        };
        telemetry.loopbacks.push(loop);
        telemetry.last_loopback = loop;
      } else if (state.phase === 'PLAN' && prevPhase === 'REVIEW') {
        telemetry.cycle_counts.plan = (telemetry.cycle_counts.plan || 1) + 1;
        const loop = {
          from: 'REVIEW',
          to: 'PLAN',
          reason: 'SPEC_DISPUTE',
          cycle: telemetry.cycle_counts.plan,
          at: nowIso,
        };
        telemetry.loopbacks.push(loop);
        telemetry.last_loopback = loop;
      }
    } else if (state.phase === 'REVIEW' && (telemetry.cycle_counts.build || 1) > (telemetry.cycle_counts.verify || 1)) {
      telemetry.cycle_counts.verify = telemetry.cycle_counts.build;
    }
  }

  if (telemetry.current_phase !== state.phase) {
    telemetry.current_phase = state.phase;
    telemetry.phase_entered_at[state.phase] = nowIso;
    if (state.phase === 'REVIEW') {
      telemetry.ralph_started_in_review = false;
    }
  }
  if (state.phase === 'REVIEW' && /\bralph\b/i.test(state.next_action || '')) {
    telemetry.ralph_started_in_review = true;
  }

  // Artifact-based loopback inference (when review.md or tests.md already exists during BUILD or PLAN)
  const hasDownstreamVerifyArtifact = Boolean(stats.review || stats.sentinel_review || stats.tests);
  if (state.phase === 'BUILD' && hasDownstreamVerifyArtifact) {
    telemetry.cycle_counts.build = Math.max(telemetry.cycle_counts.build || 1, 2);
    if (!telemetry.last_loopback) {
      const fromTests = stats.tests && (!stats.review || stats.tests.mtimeMs >= stats.review.mtimeMs);
      telemetry.last_loopback = {
        from: fromTests ? 'TEST' : 'REVIEW',
        to: 'BUILD',
        reason: fromTests ? 'FAILURES_FOUND' : 'REQUEST_CHANGES',
        cycle: telemetry.cycle_counts.build,
        at: nowIso,
      };
      telemetry.loopbacks.push(telemetry.last_loopback);
    }
  } else if (state.phase === 'PLAN' && (hasDownstreamVerifyArtifact || Boolean(stats.build))) {
    telemetry.cycle_counts.plan = Math.max(telemetry.cycle_counts.plan || 1, 2);
    if (!telemetry.last_loopback) {
      telemetry.last_loopback = {
        from: 'REVIEW',
        to: 'PLAN',
        reason: 'SPEC_DISPUTE',
        cycle: telemetry.cycle_counts.plan,
        at: nowIso,
      };
      telemetry.loopbacks.push(telemetry.last_loopback);
    }
  }

  if (options.persistTelemetry !== false) {
    const content = `${JSON.stringify(telemetry, null, 2)}\n`;
    if (content !== previousContent) {
      fs.writeFileSync(telemetryPath, content);
    }
  }
  if (cache) {
    cache.content = previousContent;
    cache.value = telemetry;
  }

  return telemetry;
}

function clamp01(value) {
  if (!Number.isFinite(value)) return 1;
  return Math.max(0, Math.min(1, value));
}

function formatBar(score, width = 6) {
  const filled = Math.round(clamp01(score) * width);
  return `${'█'.repeat(filled)}${'░'.repeat(Math.max(0, width - filled))}`;
}

function sharpnessLabel(score) {
  return score >= 0.8 ? 'sharp' : 'split';
}

function computeSharpness(input) {
  return scoreBoard(input).sharpness;
}

function scoreBoard({ brief, spec, build, review, sentinelReview, repoRoot }) {
  let specTrace = 1.0;
  let buildScope = 1.0;
  let reviewFilter = 1.0;
  let verifiedCount = 0;
  let submittedBlockingCount = 0;
  let demotedCount = 0;
  let advisoryCount = 0;
  let effectiveVerdict = null;
  let builtFilesCount = 0;

  if (spec) {
    const handoff = validateHandoff({ brief, spec, build });
    const acCount = handoff.acceptance_criteria.length;
    const kCount = Array.isArray(handoff.constraints) ? handoff.constraints.length : 0;
    const totalContractItems = Math.max(1, acCount + kCount);
    const planErrors = handoff.errors.filter(
      (e) => !e.code.includes('BUILD') && !e.code.includes('CHANGELIST') && !e.code.includes('UNIMPLEMENTED')
    );
    specTrace = clamp01(1 - planErrors.length / totalContractItems);

    if (build) {
      const unimplementedAc =
        handoff.errors.find((e) => e.code === 'UNIMPLEMENTED_ACCEPTANCE_CRITERIA')?.ids.length || 0;
      const unimplementedK =
        handoff.errors.find((e) => e.code === 'UNIMPLEMENTED_CONSTRAINTS')?.ids.length || 0;
      const buildCheck = verifyBuild({ spec, build, repoRoot, enforceFilePlan: false });
      builtFilesCount = buildCheck.cited_files.length;
      const driftCount = buildCheck.warnings.reduce((acc, w) => acc + (w.files ? w.files.length : 1), 0);
      buildScope = clamp01(1 - (unimplementedAc + unimplementedK + driftCount * 0.25) / totalContractItems);
    }
  }

  if (spec && review) {
    const reviewResult = validateReview({ spec, review, sentinelReview });
    submittedBlockingCount = reviewResult.counts.blocking_submitted;
    verifiedCount = reviewResult.counts.verified_blocking;
    demotedCount = reviewResult.counts.demoted;
    advisoryCount = reviewResult.counts.advisory;
    effectiveVerdict = reviewResult.effective_verdict;
    reviewFilter =
      submittedBlockingCount === 0
        ? 1.0
        : clamp01(1 - verifiedCount / Math.max(1, submittedBlockingCount));
  }

  const overall = Number(((specTrace + buildScope + reviewFilter) / 3).toFixed(2));
  return {
    builtFilesCount,
    sharpness: {
      spec_trace: Number(specTrace.toFixed(2)),
      build_scope: Number(buildScope.toFixed(2)),
      review_filter: Number(reviewFilter.toFixed(2)),
      overall,
      label: sharpnessLabel(overall),
      verified_blocking: verifiedCount,
      submitted_blocking: submittedBlockingCount,
      demoted_blocking: demotedCount,
      advisory_count: advisoryCount,
      effective_verdict: effectiveVerdict,
    },
  };
}

function phaseStatus(currentPhase, projectStatus, cardPhases) {
  if (projectStatus === 'complete' || currentPhase === 'DELIVER') {
    return { state: 'done', pct: 100, badge: '✓ done' };
  }
  const currentIdx = PHASE_ORDER.indexOf(currentPhase);
  const indices = cardPhases.map((p) => PHASE_ORDER.indexOf(p)).filter((i) => i >= 0);
  const minIdx = Math.min(...indices);
  const maxIdx = Math.max(...indices);

  if (currentIdx > maxIdx) {
    return { state: 'done', pct: 100, badge: '✓ done' };
  }
  if (currentIdx >= minIdx && currentIdx <= maxIdx) {
    const span = Math.max(1, maxIdx - minIdx + 1);
    const offset = currentIdx - minIdx + 1;
    const pct = Math.min(90, Math.round((offset / span) * 75));
    return { state: 'active', pct, badge: `● ${currentPhase.toLowerCase()}` };
  }
  return { state: 'queued', pct: 0, badge: '· queued' };
}

function buildSessionLog(stats, state, sharpness, profiles, counts, partition, timing) {
  const events = [];
  const fmtTime = (iso) => (iso ? iso.slice(11, 19) : state.updated_at.slice(11, 19));

  const contextTime = stats.context?.iso;
  if (contextTime) {
    events.push({
      time: fmtTime(contextTime),
      actor: 'vivaldi',
      role: 'thinker',
      text: `triage -> tier ${state.tier} · initialized project ${state.slug}`,
    });
  }

  const briefTime = stats.brief?.iso;
  if (briefTime && counts.decisions > 0) {
    events.push({
      time: fmtTime(briefTime),
      actor: 'einstein',
      role: 'thinker',
      text: `brief.md synthesized · ${counts.decisions} decision trace IDs (D1..D${counts.decisions})`,
    });
  }

  const specTime = stats.spec?.iso;
  if (specTime && counts.acceptance_criteria > 0) {
    events.push({
      time: fmtTime(specTime),
      actor: 'peter',
      role: 'thinker',
      text: `spec.md locked · ${counts.acceptance_criteria} AC# · ${counts.constraints} K# negative constraints`,
    });
  }

  const gatePlanTime = stats.gate_plan?.iso;
  if (gatePlanTime) {
    events.push({
      time: fmtTime(gatePlanTime),
      actor: 'control.js',
      role: 'gate',
      text: `spec_trace   -> gate-plan.json p=${sharpness.spec_trace.toFixed(2)} ${sharpnessLabel(sharpness.spec_trace)} -> ${partition.mode}`,
    });
  }

  const buildTime = stats.build?.iso;
  if (buildTime) {
    events.push({
      time: fmtTime(buildTime),
      actor: `linus (${profiles.linus.model})`,
      role: 'builder',
      text: `patched ${counts.built_files} file(s) · build_scope p=${sharpness.build_scope.toFixed(2)} ${sharpnessLabel(sharpness.build_scope)}`,
    });
  }

  const reviewTime = stats.review?.iso;
  if (reviewTime) {
    const kept = sharpness.verified_blocking;
    const total = sharpness.submitted_blocking;
    const demoted = sharpness.demoted_blocking;
    events.push({
      time: fmtTime(reviewTime),
      actor: 'validate-review',
      role: 'verifier',
      text: `filtered review.md · ${kept} of ${total} blocking kept (${demoted} demoted) -> ${sharpness.effective_verdict || 'APPROVE'}`,
    });
  }

  if (timing && timing.non_linear && Array.isArray(timing.non_linear.loopbacks)) {
    for (const lp of timing.non_linear.loopbacks) {
      events.push({
        time: fmtTime(lp.at),
        actor: 'control.js',
        role: 'gate',
        text: `↺ ${lp.reason} (${lp.from} -> ${lp.to}) · routed to Cycle ${lp.cycle}`,
      });
    }
  }

  const testsTime = stats.tests?.iso;
  if (testsTime) {
    events.push({
      time: fmtTime(testsTime),
      actor: 'ralph',
      role: 'verifier',
      text: `executed AC# test suite -> tests.md verified`,
    });
  }

  events.push({
    time: fmtTime(state.updated_at),
    actor: 'vivaldi',
    role: 'thinker',
    text:
      state.phase === 'DELIVER' || state.status === 'complete'
        ? `signs off · verified changes ready for delivery (${timing ? timing.total_label : 'done'})`
        : `${state.phase.toLowerCase()} · ${state.next_action || 'awaiting next transition'}`,
  });

  return events.slice(-7);
}

function inspectProjectBoard(projectDirectory, options = {}) {
  projectDirectory = path.resolve(projectDirectory);
  const statePath = path.join(projectDirectory, 'project.json');
  if (!fs.existsSync(statePath)) {
    throw new Error(`Missing project.json in ${projectDirectory}`);
  }
  const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const { stats, content } = readBoardArtifacts(projectDirectory, state.artifacts || {});
  const { brief, spec, build, review, sentinel_review: sentinelReview, tests } = content;

  const dIds = brief ? extractIds(extractSection(brief, 'Decision Table'), 'D') : [];
  const acIds = spec ? extractIds(extractSection(spec, 'Acceptance Criteria'), 'AC') : [];
  const kIds = spec ? extractIds(extractSection(spec, 'Constraints'), 'K') : [];
  const sensitiveSurface = spec ? hasSensitiveSurface(spec) : false;
  const partition = spec
    ? partitionFilePlan({ spec, repoRoot: options.repoRoot })
    : { mode: 'single_builder', file_count: 0, batches: [] };
  const { sharpness, builtFilesCount } = scoreBoard({
    brief,
    spec,
    build,
    review,
    sentinelReview,
    repoRoot: options.repoRoot,
  });

  const profiles = resolveBoardProfiles(projectDirectory, state.tier, options);

  const headerBytes = [brief, spec]
    .filter(Boolean)
    .reduce((acc, text) => acc + Buffer.byteLength(text.split(/##\s+Appendix/i)[0], 'utf8'), 0);
  const contextKb = Number(Math.max(0.4, headerBytes / 1024).toFixed(1));

  const phaseIdx = PHASE_ORDER.indexOf(state.phase);
  const isProjectComplete = state.phase === 'DELIVER' || state.status === 'complete';
  const hasGatePlan = Boolean(content.gate_plan);
  const hasGateBuild = Boolean(content.gate_build);

  const telemetry = loadAndUpdateTelemetry(projectDirectory, state, stats, {
    persistTelemetry: options.persistTelemetry !== false,
    telemetryCache: options.telemetryCache,
  });

  const latestVerifyMs = Math.max(
    stats.review?.mtimeMs || 0,
    stats.sentinel_review?.mtimeMs || 0,
    stats.tests?.mtimeMs || 0
  );
  const isBuildLoopback =
    state.phase === 'BUILD' && ((telemetry.cycle_counts.build || 1) > 1 || latestVerifyMs > 0);
  const isPlanLoopback =
    state.phase === 'PLAN' &&
    ((telemetry.cycle_counts.plan || 1) > 1 || latestVerifyMs > 0 || Boolean(stats.build));

  const includeEinstein =
    Boolean(brief) || ['standard_ambiguous', 'complex'].includes(state.tier) || state.phase === 'DELIBERATE';
  const includeSentinel = Boolean(sentinelReview) || sensitiveSurface || state.tier === 'complex';
  const includeRalph = Boolean(tests) || !['trivial', 'lite'].includes(state.tier);

  const einsteinDone = Boolean(brief) || phaseIdx > PHASE_ORDER.indexOf('DELIBERATE') || isProjectComplete;
  const einsteinActive = !einsteinDone && state.phase === 'DELIBERATE';

  const specFreshForPlanCycle =
    Boolean(spec) && (!isPlanLoopback || !latestVerifyMs || (stats.spec && stats.spec.mtimeMs > latestVerifyMs));
  const peterDone =
    (specFreshForPlanCycle && (phaseIdx > PHASE_ORDER.indexOf('PLAN') || (hasGatePlan && !isPlanLoopback))) ||
    isProjectComplete;
  const peterActive = !peterDone && ['INTAKE', 'PLAN'].includes(state.phase);

  const buildFreshForBuildCycle =
    Boolean(build) &&
    !isPlanLoopback &&
    (!stats.spec || (stats.build && stats.build.mtimeMs >= stats.spec.mtimeMs)) &&
    (!isBuildLoopback || !latestVerifyMs || (stats.build && stats.build.mtimeMs > latestVerifyMs));
  const linusDone =
    (buildFreshForBuildCycle && (phaseIdx > PHASE_ORDER.indexOf('BUILD') || (hasGateBuild && !isBuildLoopback))) ||
    isProjectComplete;
  const linusActive = !linusDone && state.phase === 'BUILD';

  const reviewFreshForBuild =
    Boolean(review) &&
    !isBuildLoopback &&
    !isPlanLoopback &&
    (!stats.build || !stats.review || stats.review.mtimeMs >= stats.build.mtimeMs);
  const cobaltDone = reviewFreshForBuild || phaseIdx > PHASE_ORDER.indexOf('REVIEW') || isProjectComplete;
  const cobaltActive = !cobaltDone && state.phase === 'REVIEW';

  const sentinelHasOutput =
    Boolean(sentinelReview) ||
    (Boolean(review) && /##\s+Threat Model|##\s+Surfaces Reviewed/i.test(review));
  const sentinelFreshForBuild =
    sentinelHasOutput &&
    !isBuildLoopback &&
    !isPlanLoopback &&
    (!stats.build ||
      ((stats.sentinel_review?.mtimeMs || stats.review?.mtimeMs || 0) >= stats.build.mtimeMs));
  const sentinelDone = sentinelFreshForBuild || phaseIdx > PHASE_ORDER.indexOf('REVIEW') || isProjectComplete;
  const sentinelActive = !sentinelDone && state.phase === 'REVIEW';

  const testsFreshForBuild =
    Boolean(tests) &&
    !isBuildLoopback &&
    !isPlanLoopback &&
    (!stats.build || !stats.tests || stats.tests.mtimeMs >= stats.build.mtimeMs);
  const ralphDone = testsFreshForBuild || phaseIdx > PHASE_ORDER.indexOf('TEST') || isProjectComplete;
  const ralphDispatchedInReview = state.phase === 'REVIEW' && telemetry.ralph_started_in_review;
  const ralphActive = !ralphDone && (state.phase === 'TEST' || ralphDispatchedInReview);

  const nowMs = Date.now();
  const candidateStarts = Object.values(stats)
    .filter(Boolean)
    .flatMap((s) => [s.birthtimeMs, s.mtimeMs])
    .filter((v) => Number.isFinite(v) && v > 0);
  const earliestEnteredMs = Object.values(telemetry.phase_entered_at || {})
    .map((iso) => Date.parse(iso))
    .filter((v) => Number.isFinite(v) && v > 0);
  const projectStartMs =
    candidateStarts.length > 0 || earliestEnteredMs.length > 0
      ? Math.min(...candidateStarts, ...earliestEnteredMs)
      : Date.parse(state.updated_at) || nowMs;

  const einsteinStartMs = projectStartMs;
  const einsteinEndMs =
    stats.brief?.mtimeMs || (einsteinDone ? stats.spec?.birthtimeMs || stats.spec?.mtimeMs || projectStartMs : null);
  const einsteinDurMs = einsteinDone && einsteinEndMs
    ? Math.max(1000, einsteinEndMs - einsteinStartMs)
    : einsteinActive
      ? Math.max(1000, nowMs - einsteinStartMs)
      : 0;

  const peterStartMs = isPlanLoopback
    ? latestVerifyMs || Date.parse(telemetry.phase_entered_at.PLAN || '') || projectStartMs
    : stats.brief?.mtimeMs || projectStartMs;
  const peterEndMs = peterDone
    ? stats.spec?.mtimeMs || stats.gate_plan?.mtimeMs || Date.parse(state.updated_at) || peterStartMs
    : null;
  const peterDurMs = peterDone && peterEndMs
    ? Math.max(1000, peterEndMs - peterStartMs)
    : peterActive
      ? Math.max(1000, nowMs - peterStartMs)
      : 0;

  const linusStartMs = isBuildLoopback
    ? latestVerifyMs || Date.parse(telemetry.phase_entered_at.BUILD || '') || projectStartMs
    : stats.spec?.mtimeMs || stats.gate_plan?.mtimeMs || Date.parse(telemetry.phase_entered_at.BUILD || '') || projectStartMs;
  const linusEndMs = linusDone
    ? stats.build?.mtimeMs || stats.gate_build?.mtimeMs || Date.parse(state.updated_at) || linusStartMs
    : null;
  const linusDurMs = linusDone && linusEndMs
    ? Math.max(1000, linusEndMs - linusStartMs)
    : linusActive
      ? Math.max(1000, nowMs - linusStartMs)
      : 0;

  const reviewStartMs =
    stats.build?.mtimeMs ||
    stats.gate_build?.mtimeMs ||
    Date.parse(telemetry.phase_entered_at.REVIEW || '') ||
    projectStartMs;
  const cobaltEndMs = cobaltDone
    ? stats.review?.mtimeMs || stats.tests?.mtimeMs || Date.parse(state.updated_at) || reviewStartMs
    : null;
  const cobaltDurMs = cobaltDone && cobaltEndMs
    ? Math.max(1000, cobaltEndMs - reviewStartMs)
    : cobaltActive
      ? Math.max(1000, nowMs - reviewStartMs)
      : 0;

  const sentinelEndMs = sentinelDone
    ? stats.sentinel_review?.mtimeMs || stats.review?.mtimeMs || stats.tests?.mtimeMs || Date.parse(state.updated_at) || reviewStartMs
    : null;
  const sentinelDurMs = sentinelDone && sentinelEndMs
    ? Math.max(1000, sentinelEndMs - reviewStartMs)
    : sentinelActive
      ? Math.max(1000, nowMs - reviewStartMs)
      : 0;

  const ralphStartMs = telemetry.ralph_started_in_review
    ? reviewStartMs
    : Date.parse(telemetry.phase_entered_at.TEST || '') || reviewStartMs;
  const ralphEndMs = ralphDone
    ? stats.tests?.mtimeMs || Date.parse(state.updated_at) || ralphStartMs
    : null;
  const ralphDurMs = ralphDone && ralphEndMs
    ? Math.max(1000, ralphEndMs - ralphStartMs)
    : ralphActive
      ? Math.max(1000, nowMs - ralphStartMs)
      : 0;

  const planCycle = telemetry.cycle_counts.plan || 1;
  const buildCycle = telemetry.cycle_counts.build || 1;
  const verifyCycle = Math.max(telemetry.cycle_counts.verify || 1, buildCycle > 1 && ['REVIEW', 'TEST', 'DELIVER'].includes(state.phase) ? buildCycle : 1);

  const planAgents = [
    ...(includeEinstein
      ? [
          {
            id: 'einstein',
            name: 'Einstein',
            role: 'Research & Brief',
            model: profiles.einstein.model,
            effort: profiles.einstein.reasoning_effort,
            tier: state.tier,
            pct: einsteinDone ? 100 : einsteinActive ? 60 : 0,
            state: einsteinDone ? 'done' : einsteinActive ? 'active' : 'queued',
            duration_ms: einsteinDurMs,
            duration_label: formatDurationMs(einsteinDurMs),
            started_at_ms: einsteinActive ? Math.round(einsteinStartMs) : null,
            cycle: 1,
            task: brief
              ? `brief.md · ${dIds.length} decision(s) (${dIds.join(', ') || 'D#'})`
              : einsteinActive
                ? 'Running: synthesizing domain context & decision table'
                : 'Queued for deliberation',
          },
        ]
      : []),
    {
      id: 'peter',
      name: 'Peter',
      role: 'Spec & Architecture',
      model: profiles.peter.model,
      effort: profiles.peter.reasoning_effort,
      tier: state.tier,
      pct: peterDone ? 100 : specFreshForPlanCycle ? 85 : peterActive ? 65 : 0,
      state: peterDone ? 'done' : peterActive ? 'active' : 'queued',
      duration_ms: peterDurMs,
      duration_label: formatDurationMs(peterDurMs),
      started_at_ms: peterActive ? Math.round(peterStartMs) : null,
      cycle: planCycle,
      task: peterDone
        ? `spec.md · ${acIds.length} AC# + ${kIds.length} K# constraints`
        : isPlanLoopback
          ? `Cycle ${planCycle} (SPEC_DISPUTE): amending spec.md`
          : peterActive
            ? 'Running: compiling acceptance criteria & K# constraints'
            : 'Queued for spec authoring',
    },
  ];

  const buildAgents = [
    {
      id: 'linus',
      name: 'Linus',
      role:
        partition.mode === 'parallel_batches'
          ? `Builder (${partition.batches.length} batches)`
          : 'Builder (Isolated)',
      model: profiles.linus.model,
      effort: profiles.linus.reasoning_effort,
      tier: state.tier,
      pct: linusDone ? 100 : buildFreshForBuildCycle ? 85 : linusActive ? 65 : 0,
      state: linusDone ? 'done' : linusActive ? 'active' : 'queued',
      duration_ms: linusDurMs,
      duration_label: formatDurationMs(linusDurMs),
      started_at_ms: linusActive ? Math.round(linusStartMs) : null,
      cycle: buildCycle,
      task: linusDone
        ? `build.md · ${builtFilesCount || partition.file_count} file(s) patched${buildCycle > 1 ? ` (Cycle ${buildCycle})` : ' & syntax verified'}`
        : isBuildLoopback
          ? `Cycle ${buildCycle} (${telemetry.last_loopback?.reason || 'REWORK'}): fixing verify findings`
          : linusActive
            ? `Running: implementing ${partition.file_count || 3} planned file(s)`
            : `Queued for ${partition.file_count || 3} planned file(s)`,
    },
  ];

  const verifyAgents = [
    {
      id: 'cobalt',
      name: 'Cobalt',
      role: 'Code Review',
      model: profiles.cobalt.model,
      effort: profiles.cobalt.reasoning_effort,
      tier: state.tier,
      pct: cobaltDone ? 100 : cobaltActive ? 70 : 0,
      state: cobaltDone ? 'done' : cobaltActive ? 'active' : 'queued',
      duration_ms: cobaltDurMs,
      duration_label: formatDurationMs(cobaltDurMs),
      started_at_ms: cobaltActive ? Math.round(reviewStartMs) : null,
      cycle: verifyCycle,
      task: cobaltDone
        ? `review.md · ${sharpness.verified_blocking} blocking, ${sharpness.demoted_blocking} demoted`
        : isBuildLoopback && review
          ? `Returned ${sharpness.verified_blocking || 1} blocking finding(s) -> Build`
          : cobaltActive
            ? `Running${verifyCycle > 1 ? ` (Cycle ${verifyCycle})` : ''}: auditing diff against AC# & K#`
            : 'Queued for code review',
    },
    ...(includeSentinel
      ? [
          {
            id: 'sentinel',
            name: 'Sentinel',
            role: 'Security Audit',
            model: profiles.sentinel.model,
            effort: profiles.sentinel.reasoning_effort,
            tier: state.tier,
            pct: sentinelDone ? 100 : sentinelActive ? 65 : 0,
            state: sentinelDone ? 'done' : sentinelActive ? 'active' : 'queued',
            duration_ms: sentinelDurMs,
            duration_label: formatDurationMs(sentinelDurMs),
            started_at_ms: sentinelActive ? Math.round(reviewStartMs) : null,
            cycle: verifyCycle,
            task: sentinelDone
              ? sensitiveSurface
                ? 'Tenant isolation, SQL & money-math surface verified'
                : 'Security invariant & boundary check complete'
              : isBuildLoopback && sentinelHasOutput
                ? 'Returned security finding(s) -> Build'
                : sentinelActive
                  ? `Running${verifyCycle > 1 ? ` (Cycle ${verifyCycle})` : ''}: auditing sensitive surface`
                  : 'Queued for security audit',
          },
        ]
      : []),
    ...(includeRalph
      ? [
          {
            id: 'ralph',
            name: 'Ralph',
            role: 'Test Suite',
            model: profiles.ralph.model,
            effort: profiles.ralph.reasoning_effort,
            tier: state.tier,
            pct: ralphDone ? 100 : ralphActive ? 55 : 0,
            state: ralphDone ? 'done' : ralphActive ? 'active' : 'queued',
            duration_ms: ralphDurMs,
            duration_label: formatDurationMs(ralphDurMs),
            started_at_ms: ralphActive ? Math.round(ralphStartMs) : null,
            cycle: verifyCycle,
            task: ralphDone
              ? 'tests.md · AC# regression suite passing'
              : isBuildLoopback && tests
                ? 'Returned test failure(s) -> Build'
                : ralphActive
                  ? `Running${verifyCycle > 1 ? ` (Cycle ${verifyCycle})` : ''}: executing targeted spec suite`
                  : 'Queued for test verification',
          },
        ]
      : []),
  ];

  function deriveCardStatus(cardId, cardAgents, cardPhases, cycleCount) {
    const base = phaseStatus(state.phase, state.status, cardPhases);
    const doneCount = cardAgents.filter((a) => a.state === 'done').length;
    const activeCount = cardAgents.filter((a) => a.state === 'active').length;
    const avgPct = Math.round(
      cardAgents.reduce((sum, a) => sum + (Number(a.pct) || 0), 0) / Math.max(1, cardAgents.length)
    );
    if (cardId === 'verify' && (isBuildLoopback || isPlanLoopback)) {
      return {
        state: 'rework',
        pct: 100,
        badge: isPlanLoopback ? '↺ dispute -> plan' : '↺ rework -> build',
      };
    }
    if (base.state === 'done' || (doneCount === cardAgents.length && cardAgents.length > 0 && activeCount === 0)) {
      return {
        state: 'done',
        pct: 100,
        badge: cycleCount > 1 ? `✓ done (${cycleCount}x)` : '✓ done',
      };
    }
    if (base.state === 'active' || activeCount > 0) {
      const pct = Math.max(15, Math.min(95, avgPct || base.pct));
      const badge =
        cycleCount > 1
          ? `↻ cycle ${cycleCount} · ${state.phase.toLowerCase()}`
          : cardAgents.length > 1 && doneCount > 0
            ? `● ${doneCount}/${cardAgents.length} done`
            : `● ${state.phase.toLowerCase()}`;
      return { state: 'active', pct, badge };
    }
    return { state: 'queued', pct: 0, badge: '· queued' };
  }

  const allAgents = [...planAgents, ...buildAgents, ...verifyAgents];
  const totalAgents = allAgents.length;
  const completedAgents = isProjectComplete
    ? totalAgents
    : allAgents.filter((a) => a.state === 'done').length;
  const activeAgents = isProjectComplete
    ? 0
    : allAgents.filter((a) => a.state === 'active').length;

  const planStageDurMs = planAgents.reduce((sum, a) => sum + (a.duration_ms || 0), 0);
  const buildStageDurMs = buildAgents.reduce((sum, a) => sum + (a.duration_ms || 0), 0);
  const verifyParallelWaveMs = Math.max(cobaltDurMs, includeSentinel ? sentinelDurMs : 0);
  const ralphElapsedSinceReview = includeRalph && ralphDurMs > 0
    ? Math.max(0, ralphStartMs - reviewStartMs) + ralphDurMs
    : 0;
  const verifyStageDurMs = Math.max(verifyParallelWaveMs, ralphElapsedSinceReview);

  const cards = [
    {
      id: 'plan',
      title: 'Plan',
      color: 'blue',
      lane: includeEinstein ? 'Einstein · Peter' : 'Peter',
      model: profiles.peter.model,
      effort: profiles.peter.reasoning_effort,
      tier: state.tier,
      cycle: planCycle,
      duration_ms: planStageDurMs,
      duration_label: formatDurationMs(planStageDurMs),
      started_at_ms: planAgents.some((a) => a.state === 'active') ? Math.round(nowMs - planStageDurMs) : null,
      detail: `${acIds.length} AC · ${kIds.length} K constraints`,
      subdetail: dIds.length > 0 ? `traces ${dIds.length} D# decisions` : 'spec + K# contract',
      ...deriveCardStatus('plan', planAgents, ['DELIBERATE', 'INTAKE', 'PLAN'], planCycle),
      agents: planAgents,
    },
    {
      id: 'build',
      title: 'Build',
      color: 'orange',
      lane: 'Linus',
      model: profiles.linus.model,
      effort: profiles.linus.reasoning_effort,
      tier: state.tier,
      cycle: buildCycle,
      duration_ms: buildStageDurMs,
      duration_label: formatDurationMs(buildStageDurMs),
      started_at_ms: buildAgents.some((a) => a.state === 'active') ? Math.round(nowMs - buildStageDurMs) : null,
      detail:
        partition.mode === 'parallel_batches'
          ? `${partition.batches.length} isolated batches`
          : 'isolated implementation',
      subdetail: `${builtFilesCount || partition.file_count} file(s) in scope`,
      ...deriveCardStatus('build', buildAgents, ['BUILD'], buildCycle),
      agents: buildAgents,
    },
    {
      id: 'verify',
      title: 'Verify',
      color: 'orange',
      lane: verifyAgents.map((a) => a.name).join(' · '),
      model: `${profiles.cobalt.model}`,
      effort: profiles.cobalt.reasoning_effort,
      tier: state.tier,
      cycle: verifyCycle,
      duration_ms: verifyStageDurMs,
      duration_label: formatDurationMs(verifyStageDurMs),
      started_at_ms: verifyAgents.some((a) => a.state === 'active') ? Math.round(nowMs - verifyStageDurMs) : null,
      detail: review
        ? `${sharpness.verified_blocking}/${sharpness.submitted_blocking} blocking kept`
        : tests
          ? 'cross-checks all'
          : 'contract + test gate',
      subdetail:
        sharpness.demoted_blocking > 0
          ? `${sharpness.demoted_blocking} nit(s) demoted`
          : 'cross-checks AC# & K#',
      ...deriveCardStatus('verify', verifyAgents, ['REVIEW', 'TEST'], verifyCycle),
      agents: verifyAgents,
    },
  ];

  const cardsWithTime = cards.filter((c) => c.duration_ms > 0);
  const slowestCard =
    cardsWithTime.length >= 2
      ? cardsWithTime.reduce((best, c) => (c.duration_ms > best.duration_ms ? c : best), cardsWithTime[0])
      : cardsWithTime[0] || null;
  if (slowestCard && cardsWithTime.length >= 2) {
    slowestCard.is_bottleneck = true;
  }

  const agentsWithTime = allAgents.filter((a) => a.duration_ms > 0);
  const slowestAgent =
    agentsWithTime.length >= 2
      ? agentsWithTime.reduce((best, a) => (a.duration_ms > best.duration_ms ? a : best), agentsWithTime[0])
      : agentsWithTime[0] || null;
  if (slowestAgent && agentsWithTime.length >= 2) {
    slowestAgent.is_bottleneck = true;
  }

  const totalDurationMs = planStageDurMs + buildStageDurMs + verifyStageDurMs;
  const timing = {
    total_ms: totalDurationMs,
    total_label: formatDurationMs(totalDurationMs),
    plan_ms: planStageDurMs,
    plan_label: formatDurationMs(planStageDurMs),
    build_ms: buildStageDurMs,
    build_label: formatDurationMs(buildStageDurMs),
    verify_ms: verifyStageDurMs,
    verify_label: formatDurationMs(verifyStageDurMs),
    bottleneck_stage: slowestCard ? slowestCard.title : null,
    bottleneck_stage_label: slowestCard ? `${slowestCard.title} (${slowestCard.duration_label})` : '—',
    bottleneck_agent: slowestAgent ? slowestAgent.name : null,
    bottleneck_agent_label: slowestAgent ? `${slowestAgent.name} (${slowestAgent.duration_label})` : '—',
    non_linear: {
      active: isBuildLoopback || isPlanLoopback,
      mode: isPlanLoopback ? 'dispute-to-plan' : isBuildLoopback ? 'rework-to-build' : null,
      reason: isPlanLoopback
        ? 'SPEC_DISPUTE'
        : isBuildLoopback
          ? telemetry.last_loopback?.reason || 'REQUEST_CHANGES'
          : null,
      total_loops: telemetry.loopbacks.length || (isBuildLoopback || isPlanLoopback ? 1 : 0),
      cycles: {
        plan: planCycle,
        build: buildCycle,
        verify: verifyCycle,
      },
      loopbacks: telemetry.loopbacks,
    },
  };

  const counts = {
    decisions: dIds.length,
    acceptance_criteria: acIds.length,
    constraints: kIds.length,
    planned_files: partition.file_count,
    built_files: builtFilesCount,
    sensitive_surface: sensitiveSurface,
    completed_agents: completedAgents,
    active_agents: activeAgents,
    total_agents: totalAgents,
    context_kb: contextKb,
  };

  const sessionLog = buildSessionLog(stats, state, sharpness, profiles, counts, partition, timing);

  return {
    state,
    sharpness,
    profiles,
    partition,
    counts,
    timing,
    cards,
    session_log: sessionLog,
  };
}

function padRight(text, width) {
  const str = String(text);
  return str.length >= width ? str.slice(0, width) : `${str}${' '.repeat(width - str.length)}`;
}

function routingLines(profiles, safeText) {
  const label = (name) => name[0].toUpperCase() + name.slice(1);
  const lines = [`Model routing: ${profiles.routing.summary}`];
  if (profiles.routing_error) lines.push(profiles.routing_error.message);
  if (!profiles.routing_error) {
    for (const persona of personas) {
      const { model, reasoning_effort, context_tier } = profiles[persona];
      lines.push(`${label(persona)}: ${safeText(model)} · reasoning: ${reasoning_effort} · context: ${context_tier}`);
    }
  }
  const advisory = profiles.vivaldi;
  lines.push(advisory.advisory
    ? `Vivaldi parent advisory (not the active model): ${safeText(advisory.model)} · reasoning: ${advisory.reasoning_effort}`
    : `Vivaldi parent advisory: ${profiles.routing_error ? 'unavailable' : 'not configured'}`);
  return lines;
}

function terminalText(value) {
  return value.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');
}

function markdownText(value) {
  return value.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
    .replace(/[&<>"'\\`*_{}\[\]()#|!~]/g, (char) => `&#${char.charCodeAt(0)};`);
}

function renderAsciiBoard(board) {
  const { state, sharpness, cards, counts, profiles } = board;
  const header = `10X SQUAD WORKFLOW BOARD · ${state.tier.toUpperCase()} · PHASE: ${state.phase} (${state.status})`;
  const lines = [
    '┌──────────────────────────────────────────────────────────────────────────────┐',
    `│ ${padRight(header, 76)} │`,
    '│ ■ Thinker · plans   ■ Builder · ships   ■ Verifier · gates   ■ Runtime · lock│',
    '├──────────────────────────┬───────────────────────────────────────────────────┤',
    '│ VIVALDI · orchestrator   │ CONTRACT SHARPNESS & DETERMINISTIC GATE           │',
    `│ ◆ phase: ${padRight(state.phase, 15)} │ spec_trace   [${formatBar(sharpness.spec_trace)}] ${sharpness.spec_trace.toFixed(2)} ${padRight(sharpnessLabel(sharpness.spec_trace), 6)}              │`,
    `│   tier:  ${padRight(state.tier, 15)} │ build_scope  [${formatBar(sharpness.build_scope)}] ${sharpness.build_scope.toFixed(2)} ${padRight(sharpnessLabel(sharpness.build_scope), 6)}              │`,
    `│   AC/K:  ${padRight(`${counts.acceptance_criteria} AC / ${counts.constraints} K`, 15)} │ review_gate  [${formatBar(sharpness.review_filter)}] ${sharpness.review_filter.toFixed(2)} ${padRight(sharpnessLabel(sharpness.review_filter), 6)}              │`,
    '│   lean header <= 1.5k    │ sharp -> Builder lane (1-pass) | split -> Thinker │',
    '│   script filters first   ├─────────────────┬─────────────────┬───────────────┤',
  ];

  const [c1, c2, c3] = cards;
  lines.push(
    `│ ◇ agents: ${padRight(`${counts.completed_agents}/${counts.total_agents}`, 14)} │ ${padRight(c1.title, 15)} │ ${padRight(c2.title, 15)} │ ${padRight(c3.title, 13)} │`,
    `│   ctx:    ${padRight(`${counts.context_kb}k`, 14)} │ ${padRight(terminalText(c1.model), 15)} │ ${padRight(terminalText(c2.model), 15)} │ ${padRight(terminalText(c3.model), 13)} │`,
    `│                          │ [${formatBar(c1.pct / 100, 5)}] ${padRight(`${c1.pct}%`, 7)} │ [${formatBar(c2.pct / 100, 5)}] ${padRight(`${c2.pct}%`, 7)} │ [${formatBar(c3.pct / 100, 5)}] ${padRight(`${c3.pct}%`, 5)} │`,
    `│ ◇ next:                  │ ${padRight(c1.detail, 15)} │ ${padRight(c2.detail, 15)} │ ${padRight(c3.detail, 13)} │`,
    `│   ${padRight(state.next_action || 'complete', 22)} │ ${padRight(c1.badge, 15)} │ ${padRight(c2.badge, 15)} │ ${padRight(c3.badge, 13)} │`,
    '├──────────────────────────┴─────────────────┴─────────────────┴───────────────┤'
  );

  for (const entry of (board.session_log || []).slice(-4)) {
    const logLine = `${entry.time}  ${padRight(terminalText(entry.actor), 16)} ${entry.text}`;
    lines.push(`│ ${padRight(logLine, 76)} │`);
  }

  lines.push(
    '├──────────────────────────────────────────────────────────────────────────────┤',
    `│ workflow [${state.phase.toLowerCase()}]   agents [${counts.completed_agents}/${counts.total_agents}]   sharpness [${sharpness.overall.toFixed(2)} ${sharpness.label}]   updated [${state.updated_at.slice(11, 19)}] │`,
    '└──────────────────────────────────────────────────────────────────────────────┘',
    '',
    ...routingLines(profiles, terminalText)
  );

  return `${lines.join('\n')}\n`;
}

function renderAnsiBoard(board) {
  const raw = renderAsciiBoard(board);
  return raw
    .replace(/10X SQUAD WORKFLOW BOARD[^\n]*/g, '\x1b[1;38;2;167;139;250m$&\x1b[0m')
    .replace(/■ Thinker/g, '\x1b[38;2;167;139;250m■ Thinker\x1b[0m')
    .replace(/■ Builder/g, '\x1b[38;2;56;189;248m■ Builder\x1b[0m')
    .replace(/■ Verifier/g, '\x1b[38;2;251;146;60m■ Verifier\x1b[0m')
    .replace(/■ Runtime/g, '\x1b[38;2;74;222;128m■ Runtime\x1b[0m')
    .replace(/█+/g, '\x1b[38;2;74;222;128m$&\x1b[0m')
    .replace(/✓ done/g, '\x1b[38;2;74;222;128m✓ done\x1b[0m');
}

function renderMarkdownBoard(board) {
  const { state, sharpness, cards, profiles } = board;
  const [planCard, buildCard, verifyCard] = cards;

  return [
    `### 10x Squad Workflow Board — \`${state.slug}\` (\`${state.tier}\` · \`${state.phase}\`)`,
    '',
    '| Layer | Metric / Role | Progress | Status / Sharpness |',
    '|-------|---------------|----------|--------------------|',
    `| **Contract Sharpness** | \`spec_trace\` / \`build_scope\` / \`review_gate\` | \`[${formatBar(sharpness.overall)}]\` | **${sharpness.overall.toFixed(2)} (${sharpness.label})** |`,
    `| **1. Plan** | ${planCard.lane} (${planCard.detail}) | \`[${formatBar(planCard.pct / 100)}]\` ${planCard.pct}% | ${planCard.badge} |`,
    `| **2. Build** | ${buildCard.lane} (${buildCard.detail}) | \`[${formatBar(buildCard.pct / 100)}]\` ${buildCard.pct}% | ${buildCard.badge} |`,
    `| **3. Verify** | ${verifyCard.lane} (${verifyCard.detail}) | \`[${formatBar(verifyCard.pct / 100)}]\` ${verifyCard.pct}% | ${verifyCard.badge} |`,
    '',
    ...routingLines(profiles, markdownText).map((line) => `- ${line.replace(/</g, '&lt;')}`),
    '',
    '```mermaid',
    'flowchart TB',
    `  Vivaldi["Vivaldi Orchestrator\\nTier: ${state.tier} | Phase: ${state.phase}"]:::thinker`,
    `  Plan["PLAN · ${planCard.lane}\\n${planCard.detail} (${planCard.badge})"]:::scan`,
    `  Gate["CONTROL.JS · CONTRACT & SHARPNESS GATE\\nspec ${sharpness.spec_trace.toFixed(2)} · build ${sharpness.build_scope.toFixed(2)} · review ${sharpness.review_filter.toFixed(2)} (${sharpness.label})"]:::gate`,
    `  Build["BUILD · ${buildCard.lane}\\n${buildCard.detail} (${buildCard.badge})"]:::ship`,
    `  Verify["VERIFY · ${verifyCard.lane}\\n${verifyCard.detail} (${verifyCard.badge})"]:::ship`,
    '  SignOff["DELIVER · Vivaldi Sign-Off\\nVerified findings only"]:::thinker',
    '  Vivaldi --> Plan --> Gate',
    '  Gate --> Build & Verify --> SignOff',
    '  classDef thinker stroke:#a78bfa,fill:#1a162b,color:#ede9fe,stroke-width:2px;',
    '  classDef gate stroke:#4ade80,fill:#12261e,color:#dcfce7,stroke-width:2px;',
    '  classDef scan stroke:#38bdf8,fill:#112233,color:#e0f2fe,stroke-width:2px;',
    '  classDef ship stroke:#fb923c,fill:#2a1b12,color:#ffedd5,stroke-width:2px;',
    '```',
    '',
  ].join('\n');
}

function renderBoard(projectDirectory, options = {}) {
  const format = options.format || 'ascii';
  const board = inspectProjectBoard(projectDirectory, options);
  if (format === 'json') {
    return `${JSON.stringify(board)}\n`;
  }
  if (format === 'markdown') {
    return renderMarkdownBoard(board);
  }
  if (format === 'html') {
    return renderHtmlDashboard(board);
  }
  if (format === 'ansi') {
    return renderAnsiBoard(board);
  }
  if (format === 'ascii') {
    return renderAsciiBoard(board);
  }
  throw new Error(`Unknown board format: ${format}. Accepted formats: ascii, ansi, html, markdown, json`);
}

function parseBoardPort(value) {
  const port = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`--port must be an integer from 0 to 65535 (received ${value === undefined ? 'no value' : JSON.stringify(value)})`);
  }
  return port;
}

async function serveBoard({ projectDirectory, workspaceRoot, repoRoot, harness, env, homedir, port = 4100 }) {
  const listenPort = parseBoardPort(port);
  const resolvedProjectDir = path.resolve(projectDirectory);
  if (!fs.existsSync(path.join(resolvedProjectDir, 'project.json'))) {
    throw new Error(`Missing project.json in ${resolvedProjectDir}`);
  }

  const clients = new Set();
  const boardOptions = { workspaceRoot, repoRoot, harness, env, homedir, persistTelemetry: false, telemetryCache: {} };
  const readBoard = () => inspectProjectBoard(resolvedProjectDir, boardOptions);
  let liveTier;
  let liveProfiles;
  const event = (board) => `event: board\ndata: ${JSON.stringify(board)}\n\n`;
  const broadcast = () => {
    if (clients.size === 0) return;
    try {
      const board = readBoard();
      liveTier = board.state.tier;
      liveProfiles = JSON.stringify(board.profiles);
      const payload = event(board);
      for (const res of clients) res.write(payload);
    } catch {
      console.error('10x-squad board update failed. Check project state and dashboard configuration.');
    }
  };

  let debounceTimer = null;
  const watcher = fs.watch(resolvedProjectDir, (_event, filename) => {
    if (filename && filename.toString() === 'telemetry.json') return;
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(broadcast, 25);
  });
  const configTimer = setInterval(() => {
    if (clients.size && JSON.stringify(resolveBoardProfiles(resolvedProjectDir, liveTier, boardOptions)) !== liveProfiles) {
      broadcast();
    }
  }, 750);

  let allowedHosts;
  const server = http.createServer({ requireHostHeader: false }, (req, res) => {
    const hosts = req.headersDistinct.host;
    if (hosts?.length !== 1 || !allowedHosts.has(hosts[0])) {
      res.writeHead(403).end();
      return;
    }

    const pathname = req.url.split('?', 1)[0];
    try {
      if (pathname === '/api/events') {
        const board = readBoard();
        if (!clients.size) {
          liveTier = board.state.tier;
          liveProfiles = JSON.stringify(board.profiles);
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        res.write(event(board));
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }

      if (pathname === '/api/board') {
        const board = readBoard();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify(board));
        return;
      }

      if (pathname !== '/') {
        res.writeHead(404).end();
        return;
      }

      const board = readBoard();
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(renderHtmlDashboard(board, { live: true }));
    } catch {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Could not read the board. Check project state, telemetry, and dashboard configuration.' }));
    }
  });

  function closeWatcher() {
    clearTimeout(debounceTimer);
    clearInterval(configTimer);
    watcher.close();
  }
  server.once('close', closeWatcher);
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(listenPort, '127.0.0.1', () => {
        server.removeListener('error', reject);
        const { port: boundPort } = server.address();
        allowedHosts = new Set([`127.0.0.1:${boundPort}`, `localhost:${boundPort}`]);
        resolve();
      });
    });
  } catch (error) {
    server.removeListener('close', closeWatcher);
    closeWatcher();
    throw error;
  }

  const address = server.address();
  return { server, port: address.port, url: `http://127.0.0.1:${address.port}` };
}

function uiConfigPaths({ workspaceRoot, env = process.env, homedir = os.homedir() } = {}) {
  const xdg =
    env.XDG_CONFIG_HOME && env.XDG_CONFIG_HOME.trim() !== ''
      ? env.XDG_CONFIG_HOME
      : path.join(homedir, '.config');
  return {
    workspace: workspaceRoot ? path.join(workspaceRoot, '.10x-squad', 'ui.json') : null,
    global: path.join(xdg, '10x-squad', 'ui.json'),
  };
}

function readUiConfigFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && typeof parsed.enabled === 'boolean') {
      return parsed;
    }
  } catch {
    return null;
  }
  return null;
}

function getUiConfig({ workspaceRoot, env, homedir } = {}) {
  const paths = uiConfigPaths({ workspaceRoot, env, homedir });
  const wsCfg = readUiConfigFile(paths.workspace);
  if (wsCfg) {
    return {
      ok: true,
      enabled: wsCfg.enabled,
      auto_open: wsCfg.auto_open !== false && wsCfg.enabled,
      scope: 'workspace',
      path: paths.workspace,
      updated_at: wsCfg.updated_at || null,
    };
  }
  const globCfg = readUiConfigFile(paths.global);
  if (globCfg) {
    return {
      ok: true,
      enabled: globCfg.enabled,
      auto_open: globCfg.auto_open !== false && globCfg.enabled,
      scope: 'global',
      path: paths.global,
      updated_at: globCfg.updated_at || null,
    };
  }
  return {
    ok: true,
    enabled: true,
    auto_open: true,
    scope: 'default',
    path: paths.global,
    updated_at: null,
  };
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const watcherPidFile = '.board-live-watcher.pid';
const dashboardFile = 'dashboard.html';
const stateJsFile = 'board-state.js';

function watcherPid(directory) {
  try {
    return Number(fs.readFileSync(path.join(directory, watcherPidFile), 'utf8'));
  } catch {
    return null;
  }
}

function fileSignature(directory, files) {
  return JSON.stringify(files.map((file) => {
    const stat = fs.statSync(path.join(directory, file), { throwIfNoEntry: false });
    return [file, stat?.mtimeMs, stat?.ctimeMs, stat?.size];
  }));
}

function watchProjectDashboard(directory, options = {}) {
  const pidPath = path.join(directory, watcherPidFile);
  atomicBoardWrite(pidPath, `${process.pid}\n`);
  const statePath = path.join(directory, 'project.json');
  let ended = false;
  let lastInputs;
  let lastOutputs;
  let tier;
  let lastProfiles;
  const check = () => {
    if (watcherPid(directory) !== process.pid || !fs.existsSync(statePath)) return stop();
    try {
      const inputs = fileSignature(directory, fs.readdirSync(directory).filter((file) =>
        !file.startsWith('.') && /\.(?:md|json)$/.test(file) && file !== 'telemetry.json').sort());
      const outputs = fileSignature(directory, [dashboardFile, stateJsFile]);
      if (inputs !== lastInputs) tier = JSON.parse(fs.readFileSync(statePath, 'utf8')).tier;
      const profiles = JSON.stringify(resolveBoardProfiles(directory, tier, options));
      if (inputs === lastInputs && profiles === lastProfiles && outputs === lastOutputs) return;
      const sync = syncProjectDashboard(directory, { ...options, spawnWatcher: false });
      if (!sync.dashboard_path) return;
      lastInputs = inputs;
      lastProfiles = profiles;
      lastOutputs = fileSignature(directory, [dashboardFile, stateJsFile]);
      if (!ended) {
        const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
        if (state.phase === 'DELIVER' || state.status === 'complete') {
          ended = true;
          setTimeout(stop, 1500).unref();
        }
      }
    } catch {}
  };
  const timer = setInterval(check, 750);
  const expiry = setTimeout(stop, 20 * 60 * 1000);
  function stop() {
    clearInterval(timer);
    clearTimeout(expiry);
    if (watcherPid(directory) === process.pid) fs.rmSync(pidPath, { force: true });
  }
  check();
}

function ensureProjectWatcher(resolvedProjectDir, options = {}) {
  if (
    options.spawnWatcher === false ||
    process.env.NODE_TEST_CONTEXT ||
    process.env.SQUAD_DISABLE_WATCHER === '1'
  ) {
    return;
  }
  if (isProcessAlive(watcherPid(resolvedProjectDir))) return;
  const watcherScript = 'require(process.argv[1]).watchProjectDashboard(process.argv[2], JSON.parse(process.argv[3]))';
  const watcherOptions = JSON.stringify({
    repoRoot: options.repoRoot ? path.resolve(options.repoRoot) : undefined,
    force: options.force,
    homedir: options.homedir,
  });

  try {
    const child = spawn(process.execPath, ['-e', watcherScript, __filename, resolvedProjectDir, watcherOptions], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, ...options.env },
    });
    child.on('error', () => {});
    child.unref();
  } catch {}
}

function syncProjectDashboard(projectDirectory, options = {}) {
  const resolvedProjectDir = path.resolve(projectDirectory);
  const hasState = fs.existsSync(path.join(resolvedProjectDir, 'project.json'));
  const context = hasState && (options.harness !== undefined || options.workspaceRoot !== undefined
    || options.initialHarness !== undefined)
    ? saveBoardContext(resolvedProjectDir, options) : selectContext(resolvedProjectDir, options);
  const ui = getUiConfig({
    workspaceRoot: context.workspaceRoot,
    env: options.env,
    homedir: options.homedir,
  });
  if (!hasState || (!ui.enabled && !options.force)) {
    return {
      enabled: ui.enabled,
      auto_open: ui.auto_open,
      scope: ui.scope,
      dashboard_path: null,
    };
  }
  const boardOptions = context.error ? options : { ...options, workspaceRoot: undefined, harness: undefined };
  const dashboardPath = path.join(resolvedProjectDir, dashboardFile);
  const stateJsPath = path.join(resolvedProjectDir, stateJsFile);
  let board = options.board;
  const profilesMatch = () => board && JSON.stringify(board.profiles) ===
    JSON.stringify(resolveBoardProfiles(resolvedProjectDir, board.state.tier, boardOptions));
  // Another local writer can select a harness while these two files are being published.
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!profilesMatch()) board = inspectProjectBoard(resolvedProjectDir, boardOptions);
    atomicBoardWrite(dashboardPath, renderHtmlDashboard(board, { live: true }));
    const data = JSON.stringify(JSON.stringify(board)).replace(/</g, '\\u003c');
    atomicBoardWrite(stateJsPath, `window.__10X_BOARD_UPDATE && window.__10X_BOARD_UPDATE(JSON.parse(${data}));\n`);
    if (profilesMatch()) break;
  }
  if (board.state.status === 'active' && board.state.phase !== 'DELIVER') {
    ensureProjectWatcher(resolvedProjectDir, { ...options, force: options.force && !ui.enabled });
  }
  return {
    enabled: ui.enabled,
    auto_open: ui.auto_open,
    scope: ui.scope,
    dashboard_path: dashboardPath,
    dashboard_url: dashboardUrl(dashboardPath),
    state_js_path: stateJsPath,
  };
}

function toggleUi({
  mode = 'toggle',
  scope = 'global',
  workspaceRoot,
  projectDirectory,
  harness,
  repoRoot,
  env,
  homedir,
} = {}) {
  const current = getUiConfig({ workspaceRoot, env, homedir });
  if (mode === 'status') {
    const sync = projectDirectory
      ? syncProjectDashboard(projectDirectory, { workspaceRoot, repoRoot, harness, env, homedir })
      : null;
    return {
      ...current,
      dashboard_path: sync ? sync.dashboard_path : null,
      dashboard_url: sync ? dashboardUrl(sync.dashboard_path) : null,
    };
  }

  let nextEnabled;
  if (mode === 'on' || mode === 'enable' || mode === 'true') {
    nextEnabled = true;
  } else if (mode === 'off' || mode === 'disable' || mode === 'false') {
    nextEnabled = false;
  } else if (mode === 'toggle') {
    nextEnabled = !current.enabled;
  } else {
    throw new Error(`Invalid toggle-ui mode: ${mode}. Expected on, off, toggle, or status.`);
  }

  const paths = uiConfigPaths({ workspaceRoot, env, homedir });
  const targetScope = scope === 'workspace' ? 'workspace' : 'global';
  const targetPath = targetScope === 'workspace' ? paths.workspace : paths.global;
  if (!targetPath) {
    throw new Error('workspaceRoot is required when scope is "workspace".');
  }

  const updatedAt = new Date().toISOString();
  const payload = {
    schema_version: 1,
    enabled: nextEnabled,
    auto_open: nextEnabled,
    updated_at: updatedAt,
  };
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, `${JSON.stringify(payload, null, 2)}\n`);

  let dashboardPath = null;
  if (nextEnabled && projectDirectory) {
    const sync = syncProjectDashboard(projectDirectory, {
      workspaceRoot,
      repoRoot,
      harness,
      env,
      homedir,
    });
    dashboardPath = sync.dashboard_path;
  }

  return {
    ok: true,
    enabled: nextEnabled,
    auto_open: nextEnabled,
    scope: targetScope,
    path: targetPath,
    updated_at: updatedAt,
    dashboard_path: dashboardPath,
    dashboard_url: dashboardUrl(dashboardPath),
  };
}

// A file: URL built by hand from a Windows path (file://C:...) is invalid;
// pathToFileURL yields file:///C:/... on Windows and file:///... elsewhere.
function dashboardUrl(dashboardPath) {
  return dashboardPath ? pathToFileURL(path.resolve(dashboardPath)).href : null;
}

// The platform's default URL handler, invoked without a shell so no path or
// URL character is ever re-parsed. rundll32's FileProtocolHandler is what
// Windows' own "open URL" verb uses and needs no cmd.exe quoting.
function browserOpener(url, platform = process.platform) {
  if (platform === 'win32') return { command: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] };
  if (platform === 'darwin') return { command: 'open', args: [url] };
  return { command: 'xdg-open', args: [url] };
}

// Opens the project's dashboard for harnesses without an integrated browser
// tool (Claude Code, Codex, Copilot CLI). Regenerates it first so the page is
// never older than project.json. Never throws for a missing opener: the URL is
// always returned so the agent can hand it to the user instead.
function openDashboard(projectDirectory, options = {}) {
  const context = selectContext(path.resolve(projectDirectory), options);
  if (['INVALID_HARNESS', 'INVALID_WORKSPACE_ROOT'].includes(context.error?.code)) {
    return { ok: false, opened: false, url: null, reason: context.error.code, message: context.error.message };
  }
  const sync = syncProjectDashboard(projectDirectory, { ...options, force: true });
  const dashboardPath = sync.dashboard_path;
  if (!dashboardPath) {
    return { ok: false, opened: false, url: null, reason: 'NO_PROJECT_STATE' };
  }
  const url = dashboardUrl(dashboardPath);
  if (options.dryRun) {
    return { ok: true, opened: false, url, dashboard_path: dashboardPath, opener: browserOpener(url, options.platform) };
  }
  const opener = browserOpener(url, options.platform);
  const result = spawnSync(opener.command, opener.args, { stdio: 'ignore', windowsHide: true, timeout: 15000 });
  const opened = !result.error && (result.status === 0 || result.status === null);
  return {
    ok: true,
    opened,
    url,
    dashboard_path: dashboardPath,
    ...(opened ? {} : { reason: result.error ? result.error.code || result.error.message : `exit ${result.status}` }),
  };
}

module.exports = {
  browserOpener,
  computeSharpness,
  dashboardUrl,
  openDashboard,
  getUiConfig,
  inspectProjectBoard,
  renderAnsiBoard,
  renderAsciiBoard,
  renderBoard,
  renderHtmlDashboard,
  renderMarkdownBoard,
  parseBoardPort,
  serveBoard,
  syncProjectDashboard,
  toggleUi,
  uiConfigPaths,
  watchProjectDashboard,
};
