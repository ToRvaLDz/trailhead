'use strict';
// Strict readers for the user's own settings files (settings.json, hooks.json,
// config.toml), which the installer reads, edits and writes back (#456).
// Only a missing or blank file counts as empty. Anything else that cannot be
// read or understood throws, so the caller stops before it writes: falling back
// to an empty object here would replace the user's file with ours.
// Messages name the file and never quote its content, which can hold secrets
// (JSON.parse errors do quote it, so they are not passed on).
const fs = require('fs');

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isAbsent = (v) => v === undefined || v === null;

function refuse(file, problem) {
  return new Error(`✗ ${file} ${problem}.\n  The file was left as it is. Fix it, then run this again.`);
}

function readSettingsText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return '';
    throw refuse(file, `exists but cannot be read (${e.code || 'unknown error'})`);
  }
}

// The part of the hooks block the installer edits: each named event is a list
// of groups, each with an optional list of hooks. Returns the problem, or null.
function hooksProblem(settings, events) {
  const { hooks } = settings;
  if (isAbsent(hooks)) return null;
  if (!isObject(hooks)) return '`hooks` is not an object';
  for (const event of events) {
    const groups = hooks[event];
    if (isAbsent(groups)) continue;
    if (!Array.isArray(groups)) return `\`hooks.${event}\` is not a list`;
    for (const [i, group] of groups.entries()) {
      const key = `hooks.${event}[${i}]`;
      if (!isObject(group)) return `\`${key}\` is not an object`;
      if (isAbsent(group.hooks)) continue;
      if (!Array.isArray(group.hooks)) return `\`${key}.hooks\` is not a list`;
      const bad = group.hooks.findIndex((h) => !isObject(h) || !(isAbsent(h.command) || typeof h.command === 'string'));
      if (bad !== -1) return `\`${key}.hooks[${bad}]\` is not a valid hook`;
    }
  }
  return null;
}

// Read a JSON settings file whose hooks block the installer edits. `events`
// lists the hook events it touches; the shape of any other is not its business.
function readHookSettings(file, events) {
  const text = readSettingsText(file).replace(/^\uFEFF/, '');
  if (text.trim() === '') return {};
  let settings;
  try {
    settings = JSON.parse(text);
  } catch {
    throw refuse(file, 'is not valid JSON');
  }
  if (!isObject(settings)) throw refuse(file, 'is not a JSON object');
  const problem = hooksProblem(settings, events);
  if (problem) throw refuse(file, `has an unexpected shape: ${problem}`);
  return settings;
}

module.exports = { readSettingsText, readHookSettings };
