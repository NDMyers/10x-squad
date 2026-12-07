'use strict';

function parseFlagPairs(args) {
  const options = {};
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if (!key?.startsWith('--') || value === undefined) throw new Error('options must be --name value pairs');
    options[key.slice(2)] = value;
  }
  return options;
}

module.exports = { parseFlagPairs };
