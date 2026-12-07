'use strict';

// Harness-neutral context measurements from a session transcript: how large the
// context was on each model call, how often the harness compacted, and how much
// of the input was served from cache. Reads Copilot CLI/app events.jsonl,
// Claude Code transcript .jsonl and Codex rollout .jsonl (or .jsonl.zst on a
// Node with zstd support). Codex writes each sub-agent to its own rollout, so a
// Codex file is measured together with every rollout of the same session.
// Antigravity writes per-response token counts to an undocumented
// brain/<id>/.system_generated/logs/transcript.jsonl; there is no reader for it yet.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const HARNESSES = ['copilot', 'claude', 'codex'];
const DEFAULT_THRESHOLDS = [200_000, 272_000];
const CODEX_ROLLOUT = /^rollout-.*\.jsonl(\.zst)?$/;
const CODEX_SESSION_DIRECTORIES = ['sessions', 'archived_sessions'];

function readText(filePath) {
  let buffer = fs.readFileSync(filePath);
  if (filePath.endsWith('.zst')) {
    if (typeof zlib.zstdDecompressSync !== 'function') {
      throw new Error('This Node.js has no zstd support (needs 22.15+); decompress the .zst file first');
    }
    buffer = zlib.zstdDecompressSync(buffer);
  }
  return buffer.toString('utf8');
}

function readRolloutHeader(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const chunks = [];
    for (;;) {
      const chunk = Buffer.allocUnsafe(4096);
      const length = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (length === 0) break;
      const data = chunk.subarray(0, length);
      const newline = data.indexOf(0x0a);
      chunks.push(newline === -1 ? data : data.subarray(0, newline));
      if (newline !== -1) break;
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function readFirstEvent(filePath) {
  try {
    const header = filePath.endsWith('.zst') ? readText(filePath).split('\n', 1)[0] : readRolloutHeader(filePath);
    return JSON.parse(header);
  } catch {
    return null;
  }
}

function readTranscript(filePath) {
  return readText(filePath)
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function detectHarness(events) {
  for (const event of events.slice(0, 200)) {
    if (typeof event.type === 'string' && event.type.startsWith('session.')) return 'copilot';
    if (['session_meta', 'turn_context', 'response_item', 'event_msg', 'compacted'].includes(event.type)) return 'codex';
    if (event.sessionId && (event.message || event.isSidechain !== undefined)) return 'claude';
  }
  return null;
}

function copilotCalls(events) {
  const calls = [];
  let compactions = 0;
  let subagentCompactions = 0;
  for (const event of events) {
    if (event.type === 'session.compaction_complete' && event.data?.success !== false) {
      if (event.agentId) subagentCompactions += 1;
      else compactions += 1;
    } else if (event.type === 'session.usage_record' && event.data?.usage) {
      const usage = event.data.usage;
      const cacheRead = (usage.copilotUsage?.tokenDetails || [])
        .filter((detail) => detail.tokenType === 'cache_read')
        .reduce((sum, detail) => sum + (detail.tokenCount || 0), 0);
      calls.push({
        at: event.timestamp,
        main: !event.agentId,
        context: usage.inputTokens || 0,
        cacheRead,
        output: usage.outputTokens || 0,
      });
    }
  }
  return { calls, compactions, subagentCompactions };
}

function claudeCalls(events) {
  const byRequest = new Map();
  let compactions = 0;
  let subagentCompactions = 0;
  for (const event of events) {
    if (event.type === 'system' && event.subtype === 'compact_boundary') {
      if (event.isSidechain) subagentCompactions += 1;
      else compactions += 1;
    } else if (event.type === 'assistant' && event.message?.usage) {
      const usage = event.message.usage;
      const key = event.requestId || event.message.id || event.uuid;
      const context = (usage.input_tokens || 0) + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0);
      byRequest.set(key, {
        at: event.timestamp,
        main: !event.isSidechain,
        context,
        cacheRead: usage.cache_read_input_tokens || 0,
        output: usage.output_tokens || 0,
      });
    }
  }
  return { calls: [...byRequest.values()], compactions, subagentCompactions };
}

function codexCalls(events) {
  const calls = [];
  let compactions = 0;
  let lastTotal = null;
  for (const event of events) {
    if (event.type === 'compacted') {
      compactions += 1;
    } else if (event.type === 'event_msg' && event.payload?.type === 'token_count' && event.payload.info) {
      const { total_token_usage: total, last_token_usage: last } = event.payload.info;
      if (!last || !total || total.total_tokens === lastTotal) continue;
      lastTotal = total.total_tokens;
      calls.push({
        at: event.timestamp,
        main: true,
        context: last.input_tokens || 0,
        cacheRead: last.cached_input_tokens || 0,
        output: last.output_tokens || 0,
      });
    }
  }
  return { calls, compactions };
}

function codexMeta(event) {
  const meta = event?.type === 'session_meta' ? event.payload || {} : {};
  return {
    id: meta.id,
    root: meta.session_id,
    parent: meta.parent_thread_id ?? meta.source?.subagent?.thread_spawn?.parent_thread_id,
  };
}

function codexRootId(meta, metas) {
  let current = meta;
  for (let hops = 0; hops < 64; hops += 1) {
    if (current.root) return current.root;
    if (!current.parent) return current.id;
    const parent = metas.get(current.parent);
    if (!parent) return current.parent;
    current = parent.meta;
  }
  return current.id;
}

function listRollouts(directory, recursive, found = []) {
  let entries;
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (recursive) listRollouts(full, true, found);
    } else if (CODEX_ROLLOUT.test(entry.name)) {
      found.push(full);
    }
  }
  return found;
}

// Codex stores rollouts under <codex home>/sessions/YYYY/MM/DD and
// archived_sessions; a sub-agent can land in a different day folder from its parent.
function codexCandidateFiles(filePath) {
  for (let current = path.dirname(filePath); path.dirname(current) !== current; current = path.dirname(current)) {
    if (CODEX_SESSION_DIRECTORIES.includes(path.basename(current))) {
      const home = path.dirname(current);
      return CODEX_SESSION_DIRECTORIES.flatMap((name) => listRollouts(path.join(home, name), true));
    }
  }
  return listRollouts(path.dirname(filePath), false);
}

// Every rollout whose session_meta shares this file's top-level session: the
// orchestrator's own calls are main, every descendant sub-agent's are not.
function codexSessionCalls(filePath, allEvents, keep) {
  const own = codexMeta(allEvents[0]);
  if (!own.id) return { ...codexCalls(allEvents.filter(keep)), subagentCompactions: 0, session: null };

  const self = path.resolve(filePath);
  const metas = new Map([[own.id, { file: self, meta: own }]]);
  for (const file of codexCandidateFiles(self)) {
    if (file === self) continue;
    const meta = codexMeta(readFirstEvent(file));
    if (meta.id && !metas.has(meta.id)) metas.set(meta.id, { file, meta });
  }

  const rootId = codexRootId(own, metas);
  const calls = [];
  let compactions = 0;
  let subagentCompactions = 0;
  let orchestratorFile = null;
  let subagentFiles = 0;
  for (const { file, meta } of metas.values()) {
    if (codexRootId(meta, metas) !== rootId) continue;
    const main = meta.id === rootId;
    const result = codexCalls((file === self ? allEvents : readTranscript(file)).filter(keep));
    if (main) {
      orchestratorFile = file;
      compactions += result.compactions;
    } else {
      subagentFiles += 1;
      subagentCompactions += result.compactions;
    }
    calls.push(...result.calls.map((call) => ({ ...call, main })));
  }
  return {
    calls,
    compactions,
    subagentCompactions,
    session: { id: rootId, orchestrator_file: orchestratorFile, subagent_files: subagentFiles },
  };
}

const READERS = { copilot: copilotCalls, claude: claudeCalls };

function percentile(sorted, fraction) {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))];
}

function round(value, places = 3) {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function summarizeCalls(calls, thresholds) {
  const contexts = calls.map((call) => call.context).sort((a, b) => a - b);
  const totalContext = contexts.reduce((sum, value) => sum + value, 0);
  const totalCacheRead = calls.reduce((sum, call) => sum + call.cacheRead, 0);
  return {
    calls: calls.length,
    peak_context_tokens: contexts.length ? contexts[contexts.length - 1] : 0,
    median_context_tokens: percentile(contexts, 0.5),
    p90_context_tokens: percentile(contexts, 0.9),
    cache_read_share: totalContext ? round(totalCacheRead / totalContext) : null,
    output_tokens: calls.reduce((sum, call) => sum + call.output, 0),
    calls_over: Object.fromEntries(
      thresholds.map((threshold) => {
        const over = calls.filter((call) => call.context > threshold).length;
        return [String(threshold), { calls: over, share: calls.length ? round(over / calls.length) : 0 }];
      })
    ),
  };
}

function summarizeContext(filePath, { harness = 'auto', thresholds = DEFAULT_THRESHOLDS, since } = {}) {
  const sinceMs = since === undefined ? -Infinity : Date.parse(since);
  if (since !== undefined && !Number.isFinite(sinceMs)) {
    throw new Error(`--since must be an ISO timestamp, got: ${since}`);
  }
  const keep = (event) => !(Date.parse(event.timestamp) < sinceMs);
  const allEvents = readTranscript(filePath);
  const events = allEvents.filter(keep);
  const resolved = harness === 'auto' ? detectHarness(events) : harness;
  if (!HARNESSES.includes(resolved)) {
    return { ok: false, error: harness === 'auto' ? 'UNRECOGNIZED_TRANSCRIPT' : 'UNSUPPORTED_HARNESS', supported: HARNESSES };
  }

  const { calls, compactions, subagentCompactions, session } =
    resolved === 'codex' ? codexSessionCalls(filePath, allEvents, keep) : READERS[resolved](events);
  const main = calls.filter((call) => call.main);
  const sub = calls.filter((call) => !call.main);
  return {
    ok: true,
    harness: resolved,
    source: filePath,
    ...(session ? { session } : {}),
    thresholds,
    orchestrator: { ...summarizeCalls(main, thresholds), compactions },
    subagents: sub.length || subagentCompactions ? { ...summarizeCalls(sub, thresholds), compactions: subagentCompactions } : null,
  };
}

module.exports = { DEFAULT_THRESHOLDS, HARNESSES, detectHarness, summarizeContext };
