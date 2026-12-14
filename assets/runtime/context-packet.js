'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  digestText,
  extractProseSection,
  parseExperienceCriteria,
  withoutFencedBlocks,
} = require('./handoff-validator');
const { parseBuildFiles, parseFilePlan } = require('./build-verifier');
const { appendPacketLessons } = require('./learning/match');

const BUILD_PACKET_FILE = 'build-packet.md';
const REVIEW_PACKET_FILE = 'review-packet.md';
const VALID_MODES = new Set(['cobalt', 'sentinel']);
const DEFAULT_MAX_HUNK_LINES = 40;
const BINARY_PROBE_BYTES = 8192;
const MAX_UNTRACKED_READ_BYTES = 256 * 1024;

const SENSITIVE_PLACEHOLDER = /^(?:none|n\/a|na|not applicable|no sensitive surfaces?(?:\s+(?:touched|affected|identified|declared|in\s+this\s+\w+))?|none declared|none identified|none applicable|nil|null|—|–|-|--)(?:(?:\s*[—–:-]\s*.*)|\s*\([^)]*\))?$/i;

const SQL_INTERP_RE = /(?:\+|\$\{|#\{|%s|\bformat[ \t]*\()/i;
const SQL_CONCAT_OP_RE = /(?:\+|\$\{|#\{)/;
const SQL_POST_CONCAT_CLAUSE_RE = /\b(?:FROM|WHERE|INTO|VALUES)\b/i;
const SQL_CLAUSE_SEQUENCES = [
  [/\bSELECT\b/i, /\bFROM\b/i, SQL_INTERP_RE],
  [/\bINSERT\b/i, /\bINTO\b/i, SQL_INTERP_RE],
  [/\bUPDATE\b/i, /\bSET\b/i, SQL_INTERP_RE],
  [/\bDELETE\b/i, /\bFROM\b/i, SQL_INTERP_RE],
  [/\bDROP[ \t]+TABLE\b/i, SQL_INTERP_RE],
  [/\bALTER[ \t]+TABLE\b/i, SQL_INTERP_RE],
  [/\bWHERE\b/i, /=/, SQL_INTERP_RE],
  [SQL_CONCAT_OP_RE, SQL_POST_CONCAT_CLAUSE_RE],
];

function hasOrderedMatch(text, regexes) {
  let offset = 0;
  for (const regex of regexes) {
    const slice = offset === 0 ? text : text.slice(offset);
    const match = regex.exec(slice);
    if (!match) return false;
    offset += match.index + match[0].length;
  }
  return true;
}

function hasSqlConcat(lineText) {
  if (!SQL_INTERP_RE.test(lineText)) return false;
  return SQL_CLAUSE_SEQUENCES.some((sequence) => hasOrderedMatch(lineText, sequence));
}

const SINK_RULES = [
  { name: 'execSync', pattern: /\bexecSync\s*\(/ },
  { name: 'exec', pattern: /\bexec\s*\(/ },
  { name: 'spawn', pattern: /\bspawn(?:Sync)?\s*\(/ },
  { name: 'eval', pattern: /\beval\s*\(/ },
  { name: 'Function(', pattern: /\bFunction\s*\(/ },
  { name: 'innerHTML', pattern: /\binnerHTML\b/ },
  { name: 'dangerouslySetInnerHTML', pattern: /\bdangerouslySetInnerHTML\b/ },
  { name: 'realpath', pattern: /\brealpath(?:Sync)?\b/ },
  { name: 'unlink', pattern: /\bunlink(?:Sync)?\b/ },
  { name: 'rmSync', pattern: /\brmSync\b/ },
  { name: 'Host', pattern: /\bHost\b|headers(?:\[['"]host['"]\]|\.host\b)|x-forwarded-host/i, sensitiveHostOnly: false },
  { name: 'redirect', pattern: /\bredirect(?:_to|To|Url|Uri)?\b/i },
  {
    name: 'sql-concat',
    test: hasSqlConcat,
  },
  {
    name: 'secret-token-literal',
    pattern: /(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk_(?:live|test)_[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,}|-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/,
  },
  {
    name: 'secret-token-literal',
    pattern: /\b(?:api[_-]?key|secret(?:[_-]?key)?|(?:(?:auth|access|refresh|bearer|api|session)[_-]?)?token|private[_-]?key|client[_-]?secret|password|passwd)\b\s*[:=]\s*['"](?!<[^>]+>|YOUR_|REPLACE_|EXAMPLE|process\.env)[^'"\s]{8,}['"]/i,
  },
];

function codeUnitSort(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function toPosix(relPath) {
  return relPath.split(path.sep).join('/').replace(/^\.\//, '');
}

function canonicalRealpath(p) {
  return typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(p) : fs.realpathSync(p);
}

function normalizePathCase(p) {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

function isInsideRoot(realRoot, targetRealPath) {
  const rel = path.relative(normalizePathCase(realRoot), normalizePathCase(targetRealPath));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function nearestExistingRealpath(targetPath) {
  let current = targetPath;
  while (true) {
    try {
      return canonicalRealpath(current);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }
}

function validateRelativeWithinRoot(realRoot, relPath, { trim = false } = {}) {
  if (typeof relPath !== 'string' || relPath.length === 0 || relPath.includes('\0')) {
    return { ok: false, reason: 'invalid path' };
  }
  const normalized = toPosix(trim ? relPath.trim() : relPath);
  if (path.isAbsolute(relPath) || path.posix.isAbsolute(normalized)) {
    return { ok: false, reason: 'absolute path not allowed' };
  }
  if (normalized.split('/').includes('..')) {
    return { ok: false, reason: 'path traversal outside root' };
  }
  const candidate = path.resolve(realRoot, normalized);
  if (!isInsideRoot(realRoot, candidate)) {
    return { ok: false, reason: 'path escapes root' };
  }

  let lstat = null;
  try {
    lstat = fs.lstatSync(candidate);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      return { ok: false, reason: error.message };
    }
  }

  if (lstat !== null) {
    let resolvedReal;
    try {
      resolvedReal = canonicalRealpath(candidate);
    } catch {
      return { ok: false, reason: 'unresolvable symlink' };
    }
    if (!isInsideRoot(realRoot, resolvedReal)) {
      return { ok: false, reason: 'symlink escapes repository root' };
    }
    let stat;
    try {
      stat = fs.statSync(resolvedReal);
    } catch (error) {
      return { ok: false, reason: error.message };
    }
    return {
      ok: true,
      exists: true,
      isFile: stat.isFile(),
      isDirectory: stat.isDirectory(),
      isSymlink: lstat.isSymbolicLink(),
      fullPath: resolvedReal,
      relativePath: normalized,
    };
  }

  const ancestorReal = nearestExistingRealpath(path.dirname(candidate));
  if (!ancestorReal || !isInsideRoot(realRoot, ancestorReal)) {
    return { ok: false, reason: 'parent symlink escapes repository root' };
  }
  return {
    ok: true,
    exists: false,
    isFile: false,
    isDirectory: false,
    isSymlink: false,
    fullPath: candidate,
    relativePath: normalized,
  };
}

function validateDirectory(dirPath, code, label) {
  if (typeof dirPath !== 'string' || dirPath.trim().length === 0) {
    return { ok: false, error: { code, message: `${label} is required` } };
  }
  const resolved = path.resolve(dirPath);
  if (!fs.existsSync(resolved)) {
    return { ok: false, error: { code, message: `${label} does not exist: ${dirPath}` } };
  }
  let real;
  try {
    real = canonicalRealpath(resolved);
  } catch (error) {
    return { ok: false, error: { code, message: `${label} cannot be resolved: ${error.message}` } };
  }
  if (!fs.statSync(real).isDirectory()) {
    return { ok: false, error: { code, message: `${label} is not a directory: ${dirPath}` } };
  }
  return { ok: true, realPath: real };
}

function resolveProjectArtifactPath(realProjectDir, explicitPath, defaultName) {
  const candidate = explicitPath ? path.resolve(explicitPath) : path.join(realProjectDir, defaultName);
  let lstat = null;
  try {
    lstat = fs.lstatSync(candidate);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      return { ok: false, error: { code: 'INVALID_ARTIFACT_PATH', message: error.message } };
    }
  }
  if (lstat === null) {
    return { ok: true, exists: false, fullPath: candidate };
  }
  let realFile;
  try {
    realFile = canonicalRealpath(candidate);
  } catch {
    return { ok: false, error: { code: 'UNSAFE_ARTIFACT_PATH', message: `Unresolvable symlink: ${candidate}` } };
  }
  if (!isInsideRoot(realProjectDir, realFile)) {
    return { ok: false, error: { code: 'EXTERNAL_ARTIFACT_PATH', message: `Artifact escapes project directory: ${candidate}` } };
  }
  if (!fs.statSync(realFile).isFile()) {
    return { ok: false, error: { code: 'NON_FILE_ARTIFACT_PATH', message: `Artifact is not a file: ${candidate}` } };
  }
  return { ok: true, exists: true, fullPath: realFile };
}

function safeWritePacket(realProjectDir, filename, content) {
  const target = path.join(realProjectDir, filename);
  let lstat = null;
  try {
    lstat = fs.lstatSync(target);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (lstat !== null) {
    if (lstat.isSymbolicLink()) {
      const realTarget = canonicalRealpath(target);
      if (!isInsideRoot(realProjectDir, realTarget)) {
        throw new Error(`Refusing to write through symlink outside project directory: ${filename}`);
      }
    } else if (!lstat.isFile()) {
      throw new Error(`Target packet path is not a regular file: ${filename}`);
    }
  }
  fs.writeFileSync(target, content, 'utf8');
  return target;
}

function cleanSensitiveLine(rawLine) {
  let text = rawLine.trim();
  text = text.replace(/^(?:>\s*)+/, '');
  text = text.replace(/^(?:[-*+]|\d+[.)])\s+/, '');
  text = text.replace(/^\*{1,2}(.+?)\*{1,2}$/, '$1').replace(/^_(.+?)_$/, '$1').replace(/^`(.+?)`$/, '$1');
  text = text.trim();
  text = text.replace(/[.;:]+$/, '').trim();
  if (/^\(.+\)$/.test(text)) {
    const inner = text.slice(1, -1).trim();
    if (SENSITIVE_PLACEHOLDER.test(inner)) {
      return inner;
    }
  }
  return text;
}

function isSubstantiveSensitiveToken(rawText) {
  const cleaned = cleanSensitiveLine(rawText);
  if (!cleaned) return false;
  return !SENSITIVE_PLACEHOLDER.test(cleaned);
}

function hasSensitiveSurface(specText) {
  if (typeof specText !== 'string' || specText.length === 0) {
    return false;
  }
  const prose = withoutFencedBlocks(specText);
  const section = extractProseSection(prose, (line) => /^##[ \t]+Sensitive Surface\b/i.test(line));
  if (section === null) {
    return false;
  }
  const withoutComments = section.replace(/<!--[\s\S]*?-->/g, '');
  const lines = withoutComments.split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trim();
    if (!trimmed) continue;
    if (/^\|?[\s:|-]+\|?$/.test(trimmed) && trimmed.includes('-')) continue;

    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      const next = (lines[index + 1] || '').trim();
      if (next.startsWith('|') && /^[\s|:-]+$/.test(next)) {
        continue;
      }
      const cells = trimmed.slice(1, -1).split('|');
      if (cells.some((cell) => isSubstantiveSensitiveToken(cell))) {
        return true;
      }
      continue;
    }

    if (isSubstantiveSensitiveToken(trimmed)) {
      return true;
    }
  }
  return false;
}

function extractSensitiveLines(specText) {
  if (typeof specText !== 'string' || !hasSensitiveSurface(specText)) {
    return [];
  }
  const prose = withoutFencedBlocks(specText);
  const section = extractProseSection(prose, (line) => /^##[ \t]+Sensitive Surface\b/i.test(line)) || '';
  const withoutComments = section.replace(/<!--[\s\S]*?-->/g, '');
  const out = [];
  for (const line of withoutComments.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (isSubstantiveSensitiveToken(trimmed)) {
      out.push(trimmed);
    }
  }
  return out;
}

function isPathLikeToken(token) {
  if (!token || /\s/.test(token) || token.includes('://')) return false;
  if (/^(?:AC|D|K|Q|EC|B)\d+$/i.test(token)) return false;
  return token.includes('/') || /^[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,8}$/.test(token);
}

function extractSensitiveFiles(specText) {
  const lines = extractSensitiveLines(specText);
  const files = new Set();
  for (const line of lines) {
    for (const match of line.matchAll(/`([^`\n]+)`/g)) {
      const candidate = toPosix(match[1].trim());
      if (isPathLikeToken(candidate)) {
        files.add(candidate);
      }
    }
    const withoutBackticks = line.replace(/`[^`\n]+`/g, ' ');
    for (const token of withoutBackticks.split(/[\s,;()]+/)) {
      const cleaned = token.replace(/^['"]|['".,;:]+$/g, '');
      const candidate = toPosix(cleaned);
      if (candidate.includes('/') && isPathLikeToken(candidate)) {
        files.add(candidate);
      }
    }
  }
  return [...files].sort(codeUnitSort);
}

function isSensitiveFilePath(relPath, sensitiveEntries) {
  if (!relPath || sensitiveEntries.length === 0) return false;
  const normalized = toPosix(relPath);
  return sensitiveEntries.some((entry) => {
    if (entry.endsWith('/')) {
      return normalized.startsWith(entry);
    }
    return normalized === entry;
  });
}

function safeGitEnv(configPairs = []) {
  const env = { ...process.env };
  const stripKeys = [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    'GIT_CONFIG',
    'GIT_CONFIG_PARAMETERS',
    'GIT_CONFIG_COUNT',
    'GIT_CONFIG_GLOBAL',
    'GIT_CONFIG_SYSTEM',
    'GIT_EXTERNAL_DIFF',
    'GIT_PAGER',
    'GIT_EDITOR',
    'GIT_SEQUENCE_EDITOR',
    'GIT_SSH_COMMAND',
  ];
  for (const key of stripKeys) {
    delete env[key];
  }
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_CONFIG_KEY_') || key.startsWith('GIT_CONFIG_VALUE_')) {
      delete env[key];
    }
  }
  env.GIT_TERMINAL_PROMPT = '0';
  env.LC_ALL = 'C';
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.GIT_ATTR_NOSYSTEM = '1';
  env.GIT_CONFIG_GLOBAL = process.platform === 'win32' ? 'NUL' : '/dev/null';
  if (configPairs.length > 0) {
    env.GIT_CONFIG_COUNT = String(configPairs.length);
    configPairs.forEach(([key, value], index) => {
      env[`GIT_CONFIG_KEY_${index}`] = key;
      env[`GIT_CONFIG_VALUE_${index}`] = value;
    });
  }
  return env;
}

function runGit(realRepoRoot, args, { configPairs = [] } = {}) {
  return spawnSync(
    'git',
    [
      '--no-optional-locks',
      '-c', 'core.quotepath=false',
      '-c', 'core.fsmonitor=false',
      '-c', 'core.attributesfile=',
      '-c', 'diff.external=',
      '-c', 'diff.mnemonicPrefix=false',
      '-c', 'diff.noprefix=false',
      ...args,
    ],
    {
      cwd: realRepoRoot,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 50 * 1024 * 1024,
      env: safeGitEnv(configPairs),
    }
  );
}

function getRepoFilterAndDiffNeutralizeConfig(realRepoRoot) {
  const cfg = runGit(realRepoRoot, [
    'config',
    '--includes',
    '--name-only',
    '--null',
    '--get-regexp',
    '^(filter|diff)\\.',
  ]);
  if (cfg.error) {
    return { ok: false, error: { code: 'GIT_CONFIG_FAILED', message: cfg.error.message } };
  }
  if (cfg.status !== 0 && cfg.status !== 1) {
    return {
      ok: false,
      error: {
        code: 'GIT_CONFIG_FAILED',
        message: (cfg.stderr || `git config inspection failed (exit ${cfg.status})`).trim(),
      },
    };
  }
  const keys = cfg.status === 0
    ? [...new Set(cfg.stdout.split('\0').filter(Boolean))].sort(codeUnitSort)
    : [];
  const overrides = new Map();
  for (const key of keys) {
    const filterMatch = /^filter\.(.+)\.(clean|smudge|process|required)$/.exec(key);
    if (filterMatch) {
      const [, filterName, prop] = filterMatch;
      if (prop === 'required') {
        overrides.set(key, 'false');
      } else {
        overrides.set(key, '');
        overrides.set(`filter.${filterName}.required`, 'false');
      }
      continue;
    }
    const diffMatch = /^diff\.(.+)\.(command|textconv|external|cachetextconv)$/.exec(key);
    if (diffMatch) {
      overrides.set(key, diffMatch[2] === 'cachetextconv' ? 'false' : '');
    }
  }
  const configPairs = [...overrides.entries()];
  if (configPairs.length > 0) {
    const probeKey = 'tenx.neutralizeProbe';
    const probeValue = crypto.randomBytes(12).toString('hex');
    const probe = runGit(
      realRepoRoot,
      ['config', '--get', probeKey],
      { configPairs: [...configPairs, [probeKey, probeValue]] }
    );
    if (probe.error || probe.status !== 0 || probe.stdout.trim() !== probeValue) {
      return {
        ok: false,
        error: {
          code: 'GIT_CONFIG_NEUTRALIZE_FAILED',
          message: (
            (probe.error && probe.error.message)
            || probe.stderr
            || 'Git rejected or ignored GIT_CONFIG_COUNT neutralization pairs (Git >= 2.31 required)'
          ).trim(),
        },
      };
    }
  }
  return { ok: true, configPairs };
}

function validateGitRepository(realRepoRoot) {
  const top = runGit(realRepoRoot, ['rev-parse', '--show-toplevel']);
  if (top.error) {
    return { ok: false, error: { code: 'GIT_UNAVAILABLE', message: top.error.message } };
  }
  if (top.status !== 0) {
    return {
      ok: false,
      error: {
        code: 'NOT_A_GIT_REPO',
        message: (top.stderr || 'Directory is not inside a Git repository').trim(),
      },
    };
  }
  const toplevelReal = canonicalRealpath(top.stdout.trim());
  if (!isInsideRoot(toplevelReal, realRepoRoot)) {
    return {
      ok: false,
      error: { code: 'INVALID_REPO_ROOT', message: 'Repository root does not belong to resolved git worktree' },
    };
  }
  if (normalizePathCase(realRepoRoot) !== normalizePathCase(toplevelReal)) {
    return {
      ok: false,
      error: {
        code: 'SUBDIRECTORY_REPO_ROOT',
        message: `Repository root must be the Git worktree toplevel (${toplevelReal}), not a subdirectory (${realRepoRoot})`,
      },
    };
  }
  return { ok: true, toplevel: toplevelReal };
}

function resolveReviewBase(realRepoRoot, base) {
  if (base !== undefined) {
    if (typeof base !== 'string' || base.trim().length === 0) {
      return { ok: false, error: { code: 'INVALID_REVIEW_BASE', base, message: 'Explicit --base must be a non-empty commit reference' } };
    }
    const trimmed = base.trim();
    if (trimmed.startsWith('-') || /\s/.test(trimmed) || trimmed.includes('\0')) {
      return { ok: false, error: { code: 'INVALID_REVIEW_BASE', base: trimmed, message: `Unsafe --base reference: ${trimmed}` } };
    }
    const resolved = runGit(realRepoRoot, ['rev-parse', '--verify', `${trimmed}^{commit}`]);
    if (resolved.status !== 0) {
      return {
        ok: false,
        error: {
          code: 'INVALID_REVIEW_BASE',
          base: trimmed,
          message: `Cannot resolve explicit base commit '${trimmed}': ${(resolved.stderr || 'unknown revision').trim()}`,
        },
      };
    }
    return { ok: true, requested: trimmed, sha: resolved.stdout.trim() };
  }

  const head = runGit(realRepoRoot, ['rev-parse', '--verify', 'HEAD^{commit}']);
  if (head.status !== 0) {
    return {
      ok: false,
      error: {
        code: 'INVALID_REVIEW_BASE',
        base: 'HEAD',
        message: `Cannot resolve HEAD commit: ${(head.stderr || 'no commits').trim()}`,
      },
    };
  }
  return { ok: true, requested: 'HEAD', sha: head.stdout.trim() };
}

function extractFilePlanDescriptions(specText) {
  const prose = withoutFencedBlocks(specText);
  const section = extractProseSection(prose, 'File Plan (file path + one-line change description each)')
    || extractProseSection(prose, 'File Plan')
    || extractProseSection(prose, (heading) => /^##\s+File Plan\b/i.test(heading))
    || '';
  const descriptions = new Map();
  for (const line of section.split(/\r?\n/)) {
    const match = /^\s*(?:[-*+]|\d+[.)])\s+(?:\*\*)?(?:`([^`\n]+)`|([^\s`*]+))(?:\*\*)?\s*(?:—|–|--|-|:)\s*(.+)$/.exec(line);
    if (!match) continue;
    const filePath = (match[1] || match[2] || '').trim();
    const note = match[3].trim();
    if (filePath && note && !descriptions.has(filePath)) {
      descriptions.set(filePath, note);
    }
  }
  return descriptions;
}

function extractContractEntries(specText) {
  const prose = withoutFencedBlocks(specText);
  const parseList = (heading, prefix) => {
    const section = extractProseSection(prose, heading) || '';
    const items = [];
    for (const line of section.split(/\r?\n/)) {
      const match = new RegExp(String.raw`^\s*(?:\d+[.)]|[-*+])\s+\((${prefix}\d+[^)]*)\)\s+(.+)$`).exec(line);
      if (match) {
        items.push({ id: match[1].trim(), text: match[2].trim() });
      }
    }
    return items;
  };
  const edgeSection = extractProseSection(prose, 'Edge Cases') || '';
  const edgeCases = [];
  for (const line of edgeSection.split(/\r?\n/)) {
    const match = /^\s*(?:\d+[.)]|[-*+])\s+(.+)$/.exec(line);
    if (match) edgeCases.push(match[1].trim());
  }
  const decisionIds = [...new Set([...prose.matchAll(/\bD(\d+)\b/g)].map((m) => `D${m[1]}`))]
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));

  return {
    summary: (extractProseSection(prose, 'Summary') || '').trim(),
    acceptanceCriteria: parseList('Acceptance Criteria', 'AC'),
    constraints: parseList('Constraints', 'K'),
    experienceCriteria: parseList('Experience Criteria', 'Q'),
    experienceIds: parseExperienceCriteria(specText),
    edgeCases,
    decisions: decisionIds,
  };
}

function extractFileSymbols(fullPath, relPath) {
  const ext = path.extname(relPath).toLowerCase();
  if (!['.js', '.cjs', '.mjs', '.ts', '.tsx', '.jsx', '.rb', '.py', '.go'].includes(ext)) {
    return [];
  }
  let text;
  try {
    text = fs.readFileSync(fullPath, 'utf8');
  } catch {
    return [];
  }
  const symbols = new Set();
  const exportBlockMatch = /module\.exports\s*=\s*\{([\s\S]*?)\};?/m.exec(text);
  if (exportBlockMatch) {
    for (const token of exportBlockMatch[1].matchAll(/\b([A-Za-z_$][A-Za-z0-9_$]*)\b/g)) {
      if (token[1] && !/^[A-Z0-9_]+$/.test(token[1])) symbols.add(token[1]);
      if (symbols.size >= 6) break;
    }
  }
  const patterns = [
    /^export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm,
    /^(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/gm,
    /^class\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/gm,
    /^\s*(?:def|class|module)\s+([A-Za-z_][A-Za-z0-9_?!]*)/gm,
    /^func\s+(?:\([^)]+\)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(/gm,
  ];
  for (const pattern of patterns) {
    if (symbols.size >= 6) break;
    for (const match of text.matchAll(pattern)) {
      if (match[1]) symbols.add(match[1]);
      if (symbols.size >= 6) break;
    }
  }
  return [...symbols].slice(0, 6);
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function escapeControlChars(text) {
  return String(text).replace(/[\x00-\x1f\x7f]/g, (ch) => {
    if (ch === '\r') return '\\r';
    if (ch === '\n') return '\\n';
    if (ch === '\t') return '\\t';
    return `\\x${ch.charCodeAt(0).toString(16).padStart(2, '0')}`;
  });
}

function formatMarkdownCodeSpan(text, { inTable = false } = {}) {
  let safe = escapeControlChars(text);
  if (inTable) {
    safe = safe.replace(/\|/g, '\\|');
  }
  let maxBackticks = 0;
  for (const match of safe.matchAll(/`+/g)) {
    if (match[0].length > maxBackticks) maxBackticks = match[0].length;
  }
  const delim = '`'.repeat(maxBackticks + 1);
  const needsPadding = safe.startsWith('`')
    || safe.endsWith('`')
    || (safe.startsWith(' ') && safe.endsWith(' ') && /\S/.test(safe));
  return needsPadding ? `${delim} ${safe} ${delim}` : `${delim}${safe}${delim}`;
}

function formatMarkdownTableText(text) {
  return escapeControlChars(text).replace(/\|/g, '\\|');
}

function compileBuildPacket({ projectDirectory, repoRoot, specPath, nextLessons, write = true } = {}) {
  const projectCheck = validateDirectory(projectDirectory, 'INVALID_PROJECT_DIR', 'Project directory');
  if (!projectCheck.ok) return { ok: false, errors: [projectCheck.error] };

  const repoCheck = validateDirectory(repoRoot, 'INVALID_REPO_ROOT', 'Repository root');
  if (!repoCheck.ok) return { ok: false, errors: [repoCheck.error] };

  const realProjectDir = projectCheck.realPath;
  const realRepoRoot = repoCheck.realPath;

  const specCheck = resolveProjectArtifactPath(realProjectDir, specPath, 'spec.md');
  if (!specCheck.ok) return { ok: false, errors: [specCheck.error] };
  if (!specCheck.exists) {
    return {
      ok: false,
      errors: [{ code: 'MISSING_SPEC_ARTIFACT', message: `spec.md not found in ${realProjectDir}` }],
    };
  }

  const specText = fs.readFileSync(specCheck.fullPath, 'utf8');
  const specHash = digestText(specText);
  const contract = extractContractEntries(specText);
  const sensitive = hasSensitiveSurface(specText);
  const sensitiveLines = extractSensitiveLines(specText);
  const plannedFiles = parseFilePlan(specText);
  const descriptions = extractFilePlanDescriptions(specText);

  const existing = [];
  const plannedAdditions = [];
  const skipped = [];

  for (const relPath of plannedFiles) {
    const check = validateRelativeWithinRoot(realRepoRoot, relPath, { trim: true });
    const note = descriptions.get(relPath) || '—';
    if (!check.ok) {
      skipped.push({ path: relPath, reason: check.reason, note });
      continue;
    }
    if (check.exists && check.isFile) {
      const content = fs.readFileSync(check.fullPath);
      const isBinary = content.subarray(0, BINARY_PROBE_BYTES).includes(0);
      const lineCount = isBinary ? null : content.toString('utf8').split(/\r?\n/).length;
      const symbols = isBinary ? [] : extractFileSymbols(check.fullPath, check.relativePath);
      existing.push({
        path: check.relativePath,
        lines: lineCount,
        bytes: content.length,
        binary: isBinary,
        symbols,
        note,
      });
    } else if (check.exists && check.isDirectory) {
      skipped.push({ path: check.relativePath, reason: 'path is a directory', note });
    } else {
      const parentDir = path.posix.dirname(check.relativePath);
      const parentCheck = parentDir === '.' ? { ok: true, exists: true } : validateRelativeWithinRoot(realRepoRoot, parentDir);
      plannedAdditions.push({
        path: check.relativePath,
        parent_exists: Boolean(parentCheck.ok && parentCheck.exists),
        note,
      });
    }
  }

  const acIds = contract.acceptanceCriteria.map((entry) => entry.id.split(/\s+/)[0]);
  const kIds = contract.constraints.map((entry) => entry.id.split(/\s+/)[0]);
  const qIds = contract.experienceCriteria.map((entry) => entry.id.split(/\s+/)[0]);

  const lines = [
    '# Build Packet',
    '',
    `- **Spec:** ${formatMarkdownCodeSpan(path.basename(specCheck.fullPath))} (sha256: \`${specHash.slice(0, 12)}\`)`,
    `- **Repository:** ${formatMarkdownCodeSpan(path.basename(realRepoRoot))}`,
    `- **Trace IDs:** AC: ${acIds.length ? acIds.join(', ') : 'none'} | K: ${kIds.length ? kIds.join(', ') : 'none'} | Q: ${qIds.length ? qIds.join(', ') : 'none'} | D: ${contract.decisions.length ? contract.decisions.join(', ') : 'none'}`,
    `- **Sensitive Surface:** ${sensitive ? 'YES' : 'NO'}`,
    `- **File Plan:** ${existing.length} existing, ${plannedAdditions.length} planned addition(s)${skipped.length ? `, ${skipped.length} skipped` : ''}`,
    '',
  ];

  if (contract.summary) {
    lines.push('## Scope Summary', '', contract.summary, '');
  }

  const learning = appendPacketLessons(lines, ['linus'], { spec: specText, files: plannedFiles }, nextLessons);
  lines.push('## Contract Index', '');
  if (contract.acceptanceCriteria.length > 0) {
    lines.push('### Acceptance Criteria');
    for (const item of contract.acceptanceCriteria) {
      lines.push(`- (${item.id}) ${item.text}`);
    }
    lines.push('');
  }
  if (contract.constraints.length > 0) {
    lines.push('### Constraints');
    for (const item of contract.constraints) {
      lines.push(`- (${item.id}) ${item.text}`);
    }
    lines.push('');
  }
  if (contract.experienceCriteria.length > 0) {
    lines.push('### Experience Criteria');
    for (const item of contract.experienceCriteria) {
      lines.push(`- (${item.id}) ${item.text}`);
    }
    lines.push('');
  }
  if (contract.edgeCases.length > 0) {
    lines.push('### Edge Cases');
    contract.edgeCases.forEach((entry, idx) => {
      lines.push(`${idx + 1}. ${entry}`);
    });
    lines.push('');
  }

  lines.push('## File Plan', '');
  lines.push('### Existing Files to Modify');
  if (existing.length === 0) {
    lines.push('None.', '');
  } else {
    lines.push('| Path | Lines | Size | Key Symbols | Plan Note |');
    lines.push('|---|---:|---:|---|---|');
    for (const file of existing) {
      const symbolText = file.symbols.length > 0 ? file.symbols.map((s) => formatMarkdownCodeSpan(s, { inTable: true })).join(', ') : '—';
      const lineText = file.binary ? 'binary' : String(file.lines);
      lines.push(`| ${formatMarkdownCodeSpan(file.path, { inTable: true })} | ${lineText} | ${formatBytes(file.bytes)} | ${symbolText} | ${formatMarkdownTableText(file.note)} |`);
    }
    lines.push('');
  }

  lines.push('### Planned Additions (New Files)');
  if (plannedAdditions.length === 0) {
    lines.push('None.', '');
  } else {
    lines.push('| Path | Parent Dir | Plan Note |');
    lines.push('|---|---|---|');
    for (const file of plannedAdditions) {
      lines.push(`| ${formatMarkdownCodeSpan(file.path, { inTable: true })} | ${file.parent_exists ? 'exists' : 'create'} | ${formatMarkdownTableText(file.note)} |`);
    }
    lines.push('');
  }

  if (skipped.length > 0) {
    lines.push('### Skipped File Plan Entries');
    for (const entry of skipped) {
      lines.push(`- ${formatMarkdownCodeSpan(entry.path)} — ${escapeControlChars(entry.reason)}`);
    }
    lines.push('');
  }

  lines.push('## Sensitive Surface', '');
  if (sensitiveLines.length > 0) {
    for (const entry of sensitiveLines) {
      lines.push(entry.startsWith('-') ? entry : `- ${entry}`);
    }
  } else {
    lines.push('None.');
  }
  lines.push('');

  lines.push(
    '## Execution Notes',
    '',
    '- Read canonical `spec.md` for full rationale whenever a contract detail needs clarification.',
    '- Batch independent reads of existing File Plan targets in parallel; batch non-overlapping edits in parallel.',
    '- Run what you build and report every `AC#` and `Q#` under `## Observed`.',
    ''
  );

  const markdown = `${lines.join('\n')}`;
  let artifactPath = path.join(realProjectDir, BUILD_PACKET_FILE);
  if (write) {
    artifactPath = safeWritePacket(realProjectDir, BUILD_PACKET_FILE, markdown);
  }

  const result = {
    ok: true,
    packet_type: 'build',
    learning,
    artifact_path: artifactPath,
    relative_path: BUILD_PACKET_FILE,
    spec_sha256: specHash,
    sensitive_surface: sensitive,
    trace_ids: {
      decisions: contract.decisions,
      acceptance_criteria: acIds,
      constraints: kIds,
      experience_criteria: qIds,
    },
    file_plan: {
      existing: existing.map((item) => item.path),
      planned_additions: plannedAdditions.map((item) => item.path),
      skipped: skipped.map((item) => ({ path: item.path, reason: item.reason })),
    },
    bytes: Buffer.byteLength(markdown, 'utf8'),
    errors: [],
  };
  if (!write) result.markdown = markdown;
  return result;
}

function scanLineSinks(lineText, lineNumber) {
  const hits = new Set();
  for (const rule of SINK_RULES) {
    if (rule.name === 'exec' && /\bexecSync\s*\(/.test(lineText) && !/\bexec\s*\(/.test(lineText.replace(/\bexecSync\s*\(/g, ''))) {
      continue;
    }
    if (rule.name === 'Host') {
      if (/\bHost\b/.test(lineText) || /headers(?:\[['"]host['"]\]|\.host\b)|x-forwarded-host/i.test(lineText)) {
        hits.add(rule.name);
      }
      continue;
    }
    const matched = typeof rule.test === 'function' ? rule.test(lineText) : rule.pattern.test(lineText);
    if (matched) {
      hits.add(rule.name);
    }
  }
  return [...hits].sort(codeUnitSort).map((rule) => ({ rule, line: lineNumber }));
}

function unquoteGitPath(raw) {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\(["\\])/g, '$1');
  }
  return trimmed;
}

function parseGitDiffHeaderPaths(diffHeaderLine) {
  const rest = diffHeaderLine.slice('diff --git '.length);
  if (rest.startsWith('"')) {
    const match = /^"a\/((?:[^"\\]|\\.)+)"\s+"b\/((?:[^"\\]|\\.)+)"$/.exec(rest);
    if (match) {
      return {
        oldPath: unquoteGitPath(`"${match[1]}"`),
        newPath: unquoteGitPath(`"${match[2]}"`),
      };
    }
  }
  const marker = ' b/';
  const splitIdx = rest.indexOf(marker);
  if (rest.startsWith('a/') && splitIdx !== -1) {
    return {
      oldPath: rest.slice(2, splitIdx),
      newPath: rest.slice(splitIdx + marker.length),
    };
  }
  return { oldPath: rest, newPath: rest };
}

function parseUnifiedDiff(diffText) {
  if (!diffText) return [];
  const lines = diffText.split(/\r?\n/);
  const files = [];
  let current = null;
  let currentHunk = null;
  let oldLine = 0;
  let newLine = 0;
  let oldRemaining = 0;
  let newRemaining = 0;

  const finishHunk = () => {
    if (current && currentHunk) {
      current.hunks.push(currentHunk);
      currentHunk = null;
    }
    oldRemaining = 0;
    newRemaining = 0;
  };
  const finishFile = () => {
    finishHunk();
    if (current) {
      files.push(current);
      current = null;
    }
  };

  for (const line of lines) {
    if (currentHunk && (oldRemaining > 0 || newRemaining > 0)) {
      if (line.startsWith('\\')) {
        currentHunk.lines.push(line);
        continue;
      }
      if (line.startsWith('+')) {
        currentHunk.lines.push(line);
        current.added += 1;
        const hits = scanLineSinks(line.slice(1), newLine);
        if (hits.length > 0) currentHunk.sinks.push(...hits);
        newLine += 1;
        newRemaining -= 1;
        continue;
      }
      if (line.startsWith('-')) {
        currentHunk.lines.push(line);
        current.removed += 1;
        oldLine += 1;
        oldRemaining -= 1;
        continue;
      }
      if (line.startsWith(' ')) {
        currentHunk.lines.push(line);
        oldLine += 1;
        newLine += 1;
        oldRemaining -= 1;
        newRemaining -= 1;
        continue;
      }
      finishHunk();
    } else if (currentHunk && line.startsWith('\\')) {
      currentHunk.lines.push(line);
      continue;
    }

    if (line.startsWith('diff --git ')) {
      finishFile();
      const { oldPath, newPath } = parseGitDiffHeaderPaths(line);
      current = {
        oldPath,
        newPath,
        status: 'modified',
        similarity: null,
        isRename: false,
        isCopy: false,
        isBinary: false,
        added: 0,
        removed: 0,
        hunks: [],
      };
      continue;
    }
    if (!current) continue;

    if (!currentHunk) {
      if (line.startsWith('similarity index ')) {
        const match = /^similarity index (\d+)%/.exec(line);
        if (match) current.similarity = Number(match[1]);
        continue;
      }
      if (line.startsWith('rename from ')) {
        current.oldPath = unquoteGitPath(line.slice('rename from '.length));
        current.isRename = true;
        continue;
      }
      if (line.startsWith('rename to ')) {
        current.newPath = unquoteGitPath(line.slice('rename to '.length));
        current.isRename = true;
        continue;
      }
      if (line.startsWith('copy from ')) {
        current.oldPath = unquoteGitPath(line.slice('copy from '.length));
        current.isCopy = true;
        continue;
      }
      if (line.startsWith('copy to ')) {
        current.newPath = unquoteGitPath(line.slice('copy to '.length));
        current.isCopy = true;
        continue;
      }
      if (line.startsWith('new file mode ')) {
        current.status = 'added';
        continue;
      }
      if (line.startsWith('deleted file mode ')) {
        current.status = 'deleted';
        continue;
      }
      if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
        current.isBinary = true;
        continue;
      }
      if (line.startsWith('--- a/')) {
        current.oldPath = unquoteGitPath(line.slice('--- a/'.length));
        continue;
      }
      if (line.startsWith('+++ b/')) {
        current.newPath = unquoteGitPath(line.slice('+++ b/'.length));
        continue;
      }
    }

    const hunkHeader = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
    if (hunkHeader) {
      finishHunk();
      oldLine = Number(hunkHeader[1]);
      newLine = Number(hunkHeader[3]);
      const oldCount = hunkHeader[2] === undefined ? 1 : Number(hunkHeader[2]);
      const newCount = hunkHeader[4] === undefined ? 1 : Number(hunkHeader[4]);
      oldRemaining = oldCount;
      newRemaining = newCount;
      currentHunk = {
        header: line,
        oldStart: oldLine,
        oldCount,
        newStart: newLine,
        newCount,
        lines: [],
        sinks: [],
      };
      continue;
    }
  }
  finishFile();

  for (const file of files) {
    if (file.isRename) {
      file.status = file.similarity === 100 && file.hunks.length === 0 ? 'renamed-100' : 'renamed-edited';
    } else if (file.isCopy) {
      file.status = file.similarity === 100 && file.hunks.length === 0 ? 'copied-100' : 'copied-edited';
    }
  }
  return files;
}

function fenceForContent(text) {
  let maxRun = 2;
  for (const match of text.matchAll(/`+/g)) {
    if (match[0].length > maxRun) maxRun = match[0].length;
  }
  return '`'.repeat(maxRun + 1);
}

function formatHunkRange(hunk) {
  const oldEnd = hunk.oldCount > 0 ? hunk.oldStart + hunk.oldCount - 1 : hunk.oldStart;
  const newEnd = hunk.newCount > 0 ? hunk.newStart + hunk.newCount - 1 : hunk.newStart;
  return `-${hunk.oldStart}..-${oldEnd} / +${hunk.newStart}..+${newEnd}`;
}

function computeElidedNewRange(hunk, retainedCount) {
  let currentNew = hunk.newStart;
  let firstElidedNew = null;
  let lastElidedNew = null;
  for (let i = 0; i < hunk.lines.length; i += 1) {
    const line = hunk.lines[i];
    const advancesNew = line.startsWith('+') || line.startsWith(' ');
    if (i >= retainedCount && advancesNew) {
      if (firstElidedNew === null) firstElidedNew = currentNew;
      lastElidedNew = currentNew;
    }
    if (advancesNew) currentNew += 1;
  }
  if (firstElidedNew !== null) {
    return `+${firstElidedNew}..+${lastElidedNew}`;
  }
  return formatHunkRange(hunk);
}

function readFileCapped(fullPath, maxBytes) {
  const fd = fs.openSync(fullPath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    const totalBytes = stat.size;
    const cap = Math.min(totalBytes, maxBytes + 1);
    const buf = Buffer.allocUnsafe(cap > 0 ? cap : 0);
    let offset = 0;
    while (offset < cap) {
      const n = fs.readSync(fd, buf, offset, cap - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    const truncated = offset > maxBytes || totalBytes > maxBytes;
    const sliceLen = truncated ? Math.min(offset, maxBytes) : offset;
    return {
      buffer: buf.subarray(0, sliceLen),
      truncated,
      totalBytes: Math.max(totalBytes, offset),
    };
  } finally {
    fs.closeSync(fd);
  }
}

function compileReviewPacket({
  projectDirectory,
  repoRoot,
  base,
  mode = 'cobalt',
  sharedReview = false,
  nextLessons,
  specPath,
  buildPath,
  maxHunkLines = DEFAULT_MAX_HUNK_LINES,
  write = true,
} = {}) {
  if (!VALID_MODES.has(mode)) {
    return {
      ok: false,
      errors: [{ code: 'INVALID_PACKET_MODE', mode, message: `Mode must be 'cobalt' or 'sentinel', got '${mode}'` }],
    };
  }
  const hunkLimit = Number.isInteger(maxHunkLines) && maxHunkLines > 0 ? maxHunkLines : DEFAULT_MAX_HUNK_LINES;

  const projectCheck = validateDirectory(projectDirectory, 'INVALID_PROJECT_DIR', 'Project directory');
  if (!projectCheck.ok) return { ok: false, errors: [projectCheck.error] };

  const repoCheck = validateDirectory(repoRoot, 'INVALID_REPO_ROOT', 'Repository root');
  if (!repoCheck.ok) return { ok: false, errors: [repoCheck.error] };

  const realProjectDir = projectCheck.realPath;
  const realRepoRoot = repoCheck.realPath;

  const gitCheck = validateGitRepository(realRepoRoot);
  if (!gitCheck.ok) return { ok: false, errors: [gitCheck.error] };

  const baseCheck = resolveReviewBase(realRepoRoot, base);
  if (!baseCheck.ok) return { ok: false, errors: [baseCheck.error] };

  const specCheck = resolveProjectArtifactPath(realProjectDir, specPath, 'spec.md');
  if (!specCheck.ok) return { ok: false, errors: [specCheck.error] };
  if (!specCheck.exists) {
    return {
      ok: false,
      errors: [{ code: 'MISSING_SPEC_ARTIFACT', message: `spec.md not found in ${realProjectDir}` }],
    };
  }

  const buildCheck = resolveProjectArtifactPath(realProjectDir, buildPath, 'build.md');
  if (!buildCheck.ok) return { ok: false, errors: [buildCheck.error] };

  const specText = fs.readFileSync(specCheck.fullPath, 'utf8');
  const specHash = digestText(specText);
  const buildText = buildCheck.exists ? fs.readFileSync(buildCheck.fullPath, 'utf8') : null;
  const contract = extractContractEntries(specText);
  const sensitive = hasSensitiveSurface(specText);
  const sensitiveFiles = extractSensitiveFiles(specText);
  const plannedSet = new Set(parseFilePlan(specText).map(toPosix));
  const changelistSet = new Set(buildText ? parseBuildFiles(buildText).allFiles.map(toPosix) : []);

  const neutralize = getRepoFilterAndDiffNeutralizeConfig(realRepoRoot);
  if (!neutralize.ok) {
    return { ok: false, errors: [neutralize.error] };
  }

  const diffRun = runGit(
    realRepoRoot,
    [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '-M',
      '-C',
      '--find-renames=90',
      baseCheck.sha,
      '--',
    ],
    { configPairs: neutralize.configPairs }
  );
  if (diffRun.error || diffRun.status !== 0) {
    return {
      ok: false,
      errors: [{
        code: 'GIT_DIFF_FAILED',
        message: ((diffRun.error && diffRun.error.message) || diffRun.stderr || 'git diff failed').trim(),
      }],
    };
  }

  const diffFiles = parseUnifiedDiff(diffRun.stdout);
  const seenNewPaths = new Set(diffFiles.map((f) => toPosix(f.newPath)));
  const elisions = [];

  const untrackedRun = runGit(
    realRepoRoot,
    ['ls-files', '--others', '--exclude-standard', '-z'],
    { configPairs: neutralize.configPairs }
  );
  let untrackedRaw = [];
  if (untrackedRun.error || untrackedRun.status !== 0) {
    const reason = untrackedRun.error
      ? untrackedRun.error.message
      : (untrackedRun.stderr || `exit ${untrackedRun.status}`).trim();
    elisions.push({
      path: '(untracked files)',
      reason: `git ls-files failed: ${reason}`,
      range: 'n/a',
    });
  } else {
    untrackedRaw = untrackedRun.stdout.split('\0').filter(Boolean).sort(codeUnitSort);
  }

  for (const relPath of untrackedRaw) {
    const posixRel = toPosix(relPath);
    if (seenNewPaths.has(posixRel)) continue;
    const check = validateRelativeWithinRoot(realRepoRoot, posixRel, { trim: false });
    if (!check.ok) {
      elisions.push({
        path: posixRel,
        reason: check.reason,
        range: 'n/a',
      });
      continue;
    }
    if (isInsideRoot(realProjectDir, check.fullPath)) {
      elisions.push({
        path: posixRel,
        reason: 'excluded (inside project artifact directory)',
        range: 'n/a',
      });
      continue;
    }
    if (!check.exists) {
      elisions.push({
        path: posixRel,
        reason: 'untracked entry no longer exists',
        range: 'n/a',
      });
      continue;
    }
    if (check.isDirectory) {
      elisions.push({
        path: posixRel,
        reason: posixRel.endsWith('/')
          ? 'nested git repository or untracked directory (not descended)'
          : 'directory entry (not a regular file)',
        range: 'n/a',
      });
      continue;
    }
    if (!check.isFile) {
      elisions.push({
        path: posixRel,
        reason: 'non-regular file (not read)',
        range: 'n/a',
      });
      continue;
    }

    let readResult;
    try {
      readResult = readFileCapped(check.fullPath, MAX_UNTRACKED_READ_BYTES);
    } catch (error) {
      elisions.push({
        path: posixRel,
        reason: `unreadable untracked file: ${error.message}`,
        range: 'n/a',
      });
      continue;
    }

    const { buffer: rawBuffer, truncated, totalBytes } = readResult;
    const isBinary = rawBuffer.subarray(0, BINARY_PROBE_BYTES).includes(0);
    if (isBinary) {
      diffFiles.push({
        oldPath: posixRel,
        newPath: posixRel,
        status: 'untracked',
        similarity: null,
        isRename: false,
        isCopy: false,
        isBinary: true,
        added: 0,
        removed: 0,
        hunks: [],
      });
      continue;
    }

    if (truncated) {
      elisions.push({
        path: posixRel,
        reason: `untracked file exceeds read cap (read ${formatBytes(rawBuffer.length)} of ${formatBytes(totalBytes)})`,
        range: `bytes ${rawBuffer.length}..${totalBytes}`,
      });
    }

    const text = rawBuffer.toString('utf8');
    const rawLines = text.length === 0 ? [] : text.replace(/\r?\n$/, '').split(/\r?\n/);
    const hunkLines = [];
    const sinks = [];
    rawLines.forEach((lineText, idx) => {
      const lineNumber = idx + 1;
      hunkLines.push(`+${lineText}`);
      const hits = scanLineSinks(lineText, lineNumber);
      if (hits.length > 0) sinks.push(...hits);
    });
    diffFiles.push({
      oldPath: posixRel,
      newPath: posixRel,
      status: 'untracked',
      similarity: null,
      isRename: false,
      isCopy: false,
      isBinary: false,
      truncatedRead: truncated,
      added: rawLines.length,
      removed: 0,
      hunks: rawLines.length > 0
        ? [{
            header: `@@ -0,0 +1,${rawLines.length} @@`,
            oldStart: 0,
            oldCount: 0,
            newStart: 1,
            newCount: rawLines.length,
            lines: hunkLines,
            sinks,
          }]
        : [],
    });
  }

  // Deterministic ordering by newPath then oldPath
  diffFiles.sort((a, b) => codeUnitSort(a.newPath, b.newPath) || codeUnitSort(a.oldPath, b.oldPath));

  const pureMoves = [];
  const sinkSummary = [];
  const coverageRows = [];
  const renderedSections = [];

  for (const file of diffFiles) {
    const oldPosix = toPosix(file.oldPath);
    const newPosix = toPosix(file.newPath);
    const displayPath = file.isRename || file.isCopy ? `${oldPosix} → ${newPosix}` : newPosix;
    const isFileSensitive = isSensitiveFilePath(oldPosix, sensitiveFiles) || isSensitiveFilePath(newPosix, sensitiveFiles);
    const inSpecScope = plannedSet.has(newPosix) || plannedSet.has(oldPosix) || changelistSet.has(newPosix) || changelistSet.has(oldPosix);

    const fileSinks = [];
    for (const hunk of file.hunks) {
      for (const hit of hunk.sinks) {
        fileSinks.push(hit);
      }
    }
    fileSinks.sort((a, b) => a.line - b.line || codeUnitSort(a.rule, b.rule));
    const uniqueSinkLabels = [...new Set(fileSinks.map((hit) => `${hit.rule}@L${hit.line}`))];
    if (uniqueSinkLabels.length > 0) {
      sinkSummary.push({ path: displayPath, tags: uniqueSinkLabels, hits: fileSinks });
    }

    if (file.isBinary) {
      elisions.push({
        path: displayPath,
        reason: 'binary file (no text ranges)',
        range: 'n/a',
      });
      coverageRows.push({
        path: displayPath,
        status: file.status === 'untracked' ? 'untracked (binary)' : 'binary',
        lines: '—',
        sinks: '—',
        sensitive: isFileSensitive,
        packetDiff: 'elided (binary)',
        inScope: inSpecScope,
      });
      continue;
    }

    if (file.status === 'renamed-100') {
      pureMoves.push({ oldPath: oldPosix, newPath: newPosix });
      coverageRows.push({
        path: displayPath,
        status: 'renamed (100%)',
        lines: '+0 / -0',
        sinks: '—',
        sensitive: isFileSensitive,
        packetDiff: 'collapsed move',
        inScope: inSpecScope,
      });
      continue;
    }

    let fileElided = Boolean(file.truncatedRead);
    const renderedHunks = [];
    for (const hunk of file.hunks) {
      const protectedInSentinel = mode === 'sentinel' && (isFileSensitive || hunk.sinks.length > 0);
      if (!protectedInSentinel && hunk.lines.length > hunkLimit) {
        fileElided = true;
        const retained = hunk.lines.slice(0, hunkLimit);
        const range = computeElidedNewRange(hunk, hunkLimit);
        elisions.push({
          path: displayPath,
          reason: `hunk exceeds packet line budget (retained ${hunkLimit} of ${hunk.lines.length} lines)`,
          range,
        });
        renderedHunks.push({
          header: hunk.header,
          body: [...retained, `... [elided ${hunk.lines.length - hunkLimit} lines; range ${range}]`].join('\n'),
          sinks: [...new Set(hunk.sinks.map((hit) => `${hit.rule}@L${hit.line}`))],
        });
      } else {
        renderedHunks.push({
          header: hunk.header,
          body: hunk.lines.join('\n'),
          sinks: [...new Set(hunk.sinks.map((hit) => `${hit.rule}@L${hit.line}`))],
        });
      }
    }

    const statusLabel = file.status === 'renamed-edited'
      ? `renamed (${file.similarity ?? '?'}%, edited)`
      : file.status === 'untracked'
        ? 'untracked (new)'
        : file.status;

    coverageRows.push({
      path: displayPath,
      status: statusLabel,
      lines: `+${file.added} / -${file.removed}`,
      sinks: uniqueSinkLabels.length ? uniqueSinkLabels.map((tag) => `\`${tag}\``).join(', ') : '—',
      sensitive: isFileSensitive,
      packetDiff: renderedHunks.length === 0 ? 'empty file' : (fileElided ? 'partial (see Elided)' : 'full'),
      inScope: inSpecScope,
    });

    if (renderedHunks.length > 0) {
      renderedSections.push({
        displayPath,
        statusLabel,
        added: file.added,
        removed: file.removed,
        sensitive: isFileSensitive,
        sinkLabels: uniqueSinkLabels,
        hunks: renderedHunks,
      });
    }
  }

  const modeTitle = mode === 'sentinel' ? 'Sentinel' : 'Cobalt';
  const lines = [
    `# Review Packet (${modeTitle} Mode)`,
    '',
    `- **Base SHA:** \`${baseCheck.sha}\` (requested: ${formatMarkdownCodeSpan(baseCheck.requested)})`,
    `- **Mode:** \`${mode}\``,
    `- **Spec:** ${formatMarkdownCodeSpan(path.basename(specCheck.fullPath))} (sha256: \`${specHash.slice(0, 12)}\`)`,
    `- **Build artifact:** ${buildCheck.exists ? formatMarkdownCodeSpan(path.basename(buildCheck.fullPath)) : 'absent'}`,
    `- **Sensitive Surface:** ${sensitive ? 'YES' : 'NO'}`,
    `- **Changed Files:** ${coverageRows.length} (${pureMoves.length} pure move(s), ${renderedSections.length} file(s) with hunks, ${elisions.length} elision(s))`,
    `- **Notice:** Sink tags are inspection cues, not findings.${mode === 'sentinel' ? ` This packet does not substitute for Sentinel's complete literal diff against \`${baseCheck.sha}\` (including new files); supply the complete literal diff separately whenever any content is elided.` : ''}`,
    '',
  ];

  const learning = appendPacketLessons(lines, sharedReview ? ['cobalt', 'sentinel'] : [mode], {
    spec: specText, files: [...plannedSet, ...changelistSet],
  }, nextLessons);
  lines.push('## Contract Checklist', '');
  lines.push('### Acceptance Criteria');
  if (contract.acceptanceCriteria.length > 0) {
    for (const item of contract.acceptanceCriteria) {
      lines.push(`- (${item.id}) ${item.text}`);
    }
  } else {
    lines.push('None.');
  }
  lines.push('');

  lines.push('### Constraints');
  if (contract.constraints.length > 0) {
    for (const item of contract.constraints) {
      lines.push(`- (${item.id}) ${item.text}`);
    }
  } else {
    lines.push('None.');
  }
  lines.push('');

  lines.push('### Experience Criteria');
  if (contract.experienceCriteria.length > 0) {
    for (const item of contract.experienceCriteria) {
      lines.push(`- (${item.id}) ${item.text}`);
    }
  } else {
    lines.push('None.');
  }
  lines.push('');

  lines.push('## Coverage Manifest', '');
  if (coverageRows.length === 0) {
    lines.push('No changes against base SHA.', '');
  } else {
    lines.push('| Path | Status | Lines (+/-) | Sink Cues | Sensitive | Packet Diff |');
    lines.push('|---|---|---:|---|---|---|');
    for (const row of coverageRows) {
      lines.push(`| ${formatMarkdownCodeSpan(row.path, { inTable: true })} | ${row.status} | ${row.lines} | ${row.sinks} | ${row.sensitive ? 'yes' : 'no'} | ${row.packetDiff} |`);
    }
    lines.push('');
  }

  lines.push('## Security Sink Cues', '');
  if (sinkSummary.length === 0) {
    lines.push('None.', '');
  } else {
    for (const entry of sinkSummary) {
      lines.push(`- ${formatMarkdownCodeSpan(entry.path)} — ${entry.tags.map((t) => `\`${t}\``).join(', ')}`);
    }
    lines.push('');
  }

  lines.push('## Collapsed Pure Moves', '');
  if (pureMoves.length === 0) {
    lines.push('None.', '');
  } else {
    for (const move of pureMoves) {
      lines.push(`- ${formatMarkdownCodeSpan(move.oldPath)} → ${formatMarkdownCodeSpan(move.newPath)} (100% identical move)`);
    }
    lines.push('');
  }

  lines.push('## Changed Hunks', '');
  if (renderedSections.length === 0) {
    lines.push('None.', '');
  } else {
    for (const section of renderedSections) {
      const badges = [];
      if (section.sensitive) badges.push('sensitive');
      if (section.sinkLabels.length > 0) badges.push(`sinks: ${section.sinkLabels.join(', ')}`);
      const badgeStr = badges.length > 0 ? ` [${badges.join(' | ')}]` : '';
      lines.push(`### ${formatMarkdownCodeSpan(section.displayPath)} (${section.statusLabel}, +${section.added}/-${section.removed})${badgeStr}`, '');
      for (const hunk of section.hunks) {
        const blockText = `${hunk.header}\n${hunk.body}`;
        const fence = fenceForContent(blockText);
        if (hunk.sinks.length > 0) {
          lines.push(`- Sink cues: ${hunk.sinks.map((s) => `\`${s}\``).join(', ')}`);
        }
        lines.push(`${fence}diff`, blockText, fence, '');
      }
    }
  }

  lines.push('## Elided / Unreviewed', '');
  if (elisions.length === 0) {
    lines.push('None.', '');
  } else {
    for (const item of elisions) {
      lines.push(`- ${formatMarkdownCodeSpan(item.path)} — ${escapeControlChars(item.reason)} — range: ${escapeControlChars(item.range)}`);
    }
    lines.push('');
  }

  const markdown = `${lines.join('\n')}`;
  let artifactPath = path.join(realProjectDir, REVIEW_PACKET_FILE);
  if (write) {
    artifactPath = safeWritePacket(realProjectDir, REVIEW_PACKET_FILE, markdown);
  }

  const result = {
    ok: true,
    packet_type: 'review',
    mode,
    learning,
    base_requested: baseCheck.requested,
    base_sha: baseCheck.sha,
    artifact_path: artifactPath,
    relative_path: REVIEW_PACKET_FILE,
    spec_sha256: specHash,
    sensitive_surface: sensitive,
    changed_files: coverageRows.length,
    pure_moves: pureMoves,
    sink_hits: sinkSummary.map((entry) => ({ path: entry.path, tags: entry.tags })),
    elisions,
    complete_diff_in_packet: elisions.length === 0 && pureMoves.length === 0,
    bytes: Buffer.byteLength(markdown, 'utf8'),
    errors: [],
  };
  if (!write) result.markdown = markdown;
  return result;
}

module.exports = {
  BUILD_PACKET_FILE,
  DEFAULT_MAX_HUNK_LINES,
  REVIEW_PACKET_FILE,
  compileBuildPacket,
  compileReviewPacket,
  escapeControlChars,
  extractSensitiveFiles,
  formatMarkdownCodeSpan,
  formatMarkdownTableText,
  hasSensitiveSurface,
  parseUnifiedDiff,
  scanLineSinks,
};
