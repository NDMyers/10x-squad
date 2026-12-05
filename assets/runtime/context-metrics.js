'use strict';

// Harness-neutral context measurements from a session transcript: how large the
// context was on each model call, how often the harness compacted, and how much
// of the input was served from cache. Reads Copilot CLI/app events.jsonl,
// Claude Code transcript .jsonl and Codex rollout .jsonl (or .jsonl.zst on a
// Node with zstd support). Antigravity keeps no readable per-call log.

const fs = require('node:fs');
const zlib = require('node:zlib');

const HARNESSES = ['copilot', 'claude', 'codex'];
const DEFAULT_THRESHOLDS = [200_000, 272_000];

function readTranscript(filePath) {
  let buffer = fs.readFileSync(filePath);
  if (filePath.endsWith('.zst')) {
    if (typeof zlib.zstdDecompressSync !== 'function') {
      throw new Error('This Node.js has no zstd support (needs 22.15+); decompress the .zst file first');
    }
    buffer = zlib.zstdDecompressSync(buffer);
  }
  return buffer
    .toString('utf8')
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
  for (const event of events) {
    if (event.type === 'session.compaction_complete' && !event.agentId && event.data?.success !== false) {
      compactions += 1;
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
  return { calls, compactions };
}

function claudeCalls(events) {
  const byRequest = new Map();
  let compactions = 0;
  for (const event of events) {
    if (event.type === 'system' && event.subtype === 'compact_boundary' && !event.isSidechain) {
      compactions += 1;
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
  return { calls: [...byRequest.values()], compactions };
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

const READERS = { copilot: copilotCalls, claude: claudeCalls, codex: codexCalls };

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
  const events = readTranscript(filePath).filter((event) => !(Date.parse(event.timestamp) < sinceMs));
  const resolved = harness === 'auto' ? detectHarness(events) : harness;
  if (!HARNESSES.includes(resolved)) {
    return { ok: false, error: harness === 'auto' ? 'UNRECOGNIZED_TRANSCRIPT' : 'UNSUPPORTED_HARNESS', supported: HARNESSES };
  }

  const { calls, compactions } = READERS[resolved](events);
  const main = calls.filter((call) => call.main);
  const sub = calls.filter((call) => !call.main);
  return {
    ok: true,
    harness: resolved,
    source: filePath,
    thresholds,
    orchestrator: { ...summarizeCalls(main, thresholds), compactions },
    subagents: sub.length ? summarizeCalls(sub, thresholds) : null,
  };
}

module.exports = { DEFAULT_THRESHOLDS, HARNESSES, detectHarness, summarizeContext };
