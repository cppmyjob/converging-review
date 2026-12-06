// Shared helpers for the converging-review scripts. No dependencies beyond Node built-ins.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, mkdirSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Numeric thresholds and policy switches shared by every script. */
/**
 * The skill's thresholds and policy switches. A JSON file named by CR_THRESHOLDS overrides
 * single top-level keys, so a project can set its own policy without editing the installed skill.
 */
export function loadThresholds() {
  const defaults = JSON.parse(readFileSync(join(HERE, '..', '..', 'config', 'thresholds.json'), 'utf-8'));
  const file = process.env.CR_THRESHOLDS;
  if (!file) return defaults;
  let overrides;
  try {
    overrides = JSON.parse(readFileSync(file, 'utf-8'));
  } catch (err) {
    throw new CliError(`CR_THRESHOLDS names a file that cannot be read as JSON: ${file} (${err.message})`);
  }
  return { ...defaults, ...overrides };
}

export function sha(text, length = 12) {
  return createHash('sha256').update(text).digest('hex').slice(0, length);
}

/** Strip a BOM and normalise line endings, so hashes and diffs do not depend on the platform. */
export function normalizeText(raw) {
  return String(raw).replace(/^﻿/, '').replace(/\r\n?/g, '\n');
}

/** Lower-case slug of the first words of a title. Keeps Unicode letters so non-English plans work. */
export function slugify(text, maxWords = 5, maxLength = 40) {
  const words = String(text)
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  let slug = words.slice(0, maxWords).join('-');
  if (slug.length > maxLength) slug = slug.slice(0, maxLength).replace(/-+$/, '');
  return slug;
}

/** Write through a temp file and rename, so a crash never leaves a half-written file behind. */
export function writeFileAtomic(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp.${process.pid}`;
  try {
    writeFileSync(tmp, content, 'utf-8');
    renameSync(tmp, path);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      /* nothing to clean up */
    }
    throw err;
  }
}

export function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf-8'));
}

/** An expected failure: reported as JSON on stdout with a specific exit code. */
export class CliError extends Error {
  constructor(message, code = 2, extra = {}) {
    super(message);
    this.code = code;
    this.extra = extra;
  }
}

export function emit(result) {
  process.stdout.write(JSON.stringify(result, null, 1) + '\n');
}

/**
 * Run a script body. Every script prints exactly one JSON document on stdout:
 * the result on success, `{ ok: false, error }` on failure.
 * Exit codes: 0 ok, 2 usage or input error, 3 an agent must be re-dispatched, 4 plan id conflict.
 */
export async function runCli(main) {
  try {
    const result = await main();
    if (result !== undefined) emit(result);
  } catch (err) {
    if (err instanceof CliError) {
      emit({ ok: false, error: err.message, ...err.extra });
      process.stderr.write(`${err.message}\n`);
      process.exitCode = err.code;
      return;
    }
    emit({ ok: false, error: `internal error: ${err.message}` });
    process.stderr.write(`${err.stack || err.message}\n`);
    process.exitCode = 1;
  }
}

/**
 * Minimal argv parser.
 * `valueOptions` take one value, `listOptions` may repeat or be comma-separated, everything
 * else that starts with `--` is a boolean flag. Returns `{ positional, options }`.
 */
export function parseArgs(argv, { valueOptions = [], listOptions = [] } = {}) {
  const positional = [];
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    const name = arg.slice(2);
    if (valueOptions.includes(name)) {
      if (i + 1 >= argv.length) throw new CliError(`option --${name} needs a value`);
      options[name] = argv[++i];
    } else if (listOptions.includes(name)) {
      if (i + 1 >= argv.length) throw new CliError(`option --${name} needs a value`);
      const values = argv[++i].split(',').map(v => v.trim()).filter(Boolean);
      options[name] = (options[name] || []).concat(values);
    } else {
      options[name] = true;
    }
  }
  return { positional, options };
}

export function readStdin() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.on('data', chunk => chunks.push(chunk));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    process.stdin.on('error', reject);
  });
}

export const upper = value => String(value ?? '').toUpperCase().trim();
