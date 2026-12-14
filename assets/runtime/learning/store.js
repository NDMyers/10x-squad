'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { digestText } = require('../handoff-validator');

const fingerprint = (value) => digestText(JSON.stringify(value));
const isId = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function checkFields(value, allowed, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some((key) => !allowed.includes(key))) {
    throw new Error(`Invalid ${label}: expected an object with only ${allowed.join(', ')}`);
  }
}

function libraryPath() {
  const base = process.env.XDG_CONFIG_HOME?.trim() || path.join(os.homedir(), '.config');
  if (!path.isAbsolute(base)) throw new Error('XDG_CONFIG_HOME must be absolute for personal learning');
  const squad = path.join(base, '10x-squad');
  const directory = path.join(squad, 'learning');
  for (const dir of [squad, directory]) {
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw new Error(`Not a learning directory: ${dir}`);
  }
  return path.join(directory, 'library.json');
}

function readJson(file, missing) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat && missing !== undefined) return missing;
  if (!stat?.isFile()) throw new Error(`Expected a regular learning file: ${file}`);
  const raw = fs.readFileSync(file, 'utf8');
  try {
    return JSON.parse(raw);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new Error(`Invalid learning JSON: ${file}`);
  }
}

function writeNew(file, data) {
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
}

// Hold the writer lock only for the read/modify/rename, never during a replay.
function updateJson(file, read, change) {
  const lock = `${file}.lock`;
  try {
    fs.writeFileSync(lock, `${process.pid}\n`, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    throw new Error(`Learning store locked: ${lock}. Retry after the current writer finishes.`);
  }
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    const data = read(file);
    const result = change(data);
    writeNew(temp, data);
    fs.renameSync(temp, file);
    return result;
  } finally {
    fs.rmSync(temp, { force: true });
    fs.unlinkSync(lock);
  }
}

module.exports = { checkFields, fingerprint, isId, libraryPath, readJson, updateJson, writeNew };
