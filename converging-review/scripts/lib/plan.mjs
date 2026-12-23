// Resolving, staging and indexing the plan under review.
//
// A plan is one file or several files reviewed as one document. Staging produces the copy the
// reviewers read: line endings normalised, review history (Changelog / vN sections) removed,
// files joined with marker lines. The locus index gives every heading and numbered task a
// stable id, so a finding can name the place it is about in a way that survives edits.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { CliError, normalizeText, readJson, sha, slugify, writeFileAtomic } from './util.mjs';

const MARKDOWN_EXT = new Set(['.md', '.markdown', '.mdx', '.txt', '']);
const GENERIC_LABELS = new Set([
  'plan', 'plans', 'tasks', 'design', 'proposal', 'spec', 'specs', 'readme', 'index', 'notes', 'draft', 'doc', 'docs',
]);
const HISTORY_HEADING = /^(change\s*log|revision history|review history)\b/i;
// Only a bare "v2" is a history entry. "v1 endpoint" is a section about version 1 of something: plan text.
const VERSION_HEADING = /^v\d+$/i;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const TASK = /^\s*[-*+]\s+\[[ xX]\]\s+\**(\d+(?:\.\d+)*[a-z]?)\**(?=$|[\s:.)—–-])\s*[.:)]?\s*(.*)$/;
const ID_END = '(?=$|[\\s:.)\\u2014\\u2013-])';

const pathKey = path => (process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path));

// ---------------------------------------------------------------------------------------------
// Sources

/**
 * Turn command-line inputs into an ordered list of files.
 * No input: the newest plan-mode file. A directory: every markdown file under it.
 */
export function collectSources(inputs, cwd = process.cwd()) {
  if (inputs.length === 0) {
    const auto = newestPlanFile(cwd);
    return { files: [auto], root: dirname(auto), label: basename(auto, extname(auto)), kind: 'auto-detect' };
  }
  const files = [];
  const seen = new Set();
  const add = file => {
    const key = pathKey(file);
    if (!seen.has(key)) {
      seen.add(key);
      files.push(resolve(file));
    }
  };
  let label = null;
  for (const input of inputs) {
    const abs = resolve(cwd, input);
    if (!existsSync(abs)) throw new CliError(`source not found: ${abs}`);
    if (statSync(abs).isDirectory()) {
      const found = walkMarkdown(abs);
      if (found.length === 0) throw new CliError(`directory has no markdown files: ${abs}`);
      found.forEach(add);
      if (inputs.length === 1) label = basename(abs);
    } else {
      add(abs);
      if (inputs.length === 1) label = basename(abs, extname(abs));
    }
  }
  const root = commonRoot(files);
  if (label === null) label = basename(root);
  return { files, root, label, kind: files.length > 1 ? 'multi-file' : 'file' };
}

/**
 * The plan's files as they are now. A plan given as a directory is walked again, so a file
 * created by a fix is picked up; otherwise the recorded file list is used.
 */
export function currentSources(state) {
  if (Array.isArray(state.inputs) && state.inputs.length > 0 && state.inputs.every(input => existsSync(input))) {
    const sources = collectSources(state.inputs, state.sourceRoot);
    return { files: sources.files, root: state.sourceRoot };
  }
  const missing = (state.sources || []).filter(file => !existsSync(file));
  if (missing.length > 0) throw new CliError(`plan source file(s) no longer exist: ${missing.join(', ')}`);
  return { files: state.sources, root: state.sourceRoot };
}

/** The plan as it is now, staged in memory: what the reviewers would read if a round began this minute. */
export function currentText(state) {
  const sources = currentSources(state);
  return assemble(sources.files, sources.root).lines.join('\n');
}

function newestPlanFile(cwd) {
  let newest = null;
  let newestTime = 0;
  for (const dir of [join(cwd, '.claude', 'plans'), join(homedir(), '.claude', 'plans')]) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.md')) continue;
      const full = join(dir, name);
      const st = statSync(full);
      if (st.isFile() && st.mtimeMs > newestTime) {
        newestTime = st.mtimeMs;
        newest = full;
      }
    }
  }
  if (!newest) {
    throw new CliError('no plan found in ./.claude/plans or ~/.claude/plans; pass the plan file(s) or a directory');
  }
  return newest;
}

/** Markdown files under a directory in reading order: proposal, design, the rest, tasks last. */
function walkMarkdown(dir) {
  const found = [];
  const walk = current => {
    for (const name of readdirSync(current).sort()) {
      if (name.startsWith('.') || name === 'node_modules') continue;
      const full = join(current, name);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (['.md', '.markdown', '.mdx'].includes(extname(name).toLowerCase())) found.push(full);
    }
  };
  walk(dir);
  const rank = file => {
    const rel = relative(dir, file).split(sep).join('/').toLowerCase();
    if (rel === 'proposal.md') return 0;
    if (rel === 'design.md') return 1;
    if (rel === 'tasks.md') return 3;
    return 2;
  };
  return found
    .map(file => ({ file, rank: rank(file), rel: relative(dir, file).split(sep).join('/') }))
    .sort((p, q) => p.rank - q.rank || (p.rel < q.rel ? -1 : p.rel > q.rel ? 1 : 0))
    .map(entry => entry.file);
}

function commonRoot(files) {
  if (files.length === 1) return dirname(files[0]);
  const parts = files.map(file => dirname(file).split(sep));
  const first = parts[0];
  let depth = first.length;
  for (const other of parts.slice(1)) {
    let i = 0;
    while (i < depth && i < other.length && pathKey(first[i]) === pathKey(other[i])) i++;
    depth = i;
  }
  return first.slice(0, depth).join(sep) || sep;
}

/**
 * Stable identity of a plan. It must not depend on the plan's text: the text changes with every
 * fix, and the review history has to survive that.
 */
export function derivePlanId(sources, explicit) {
  const clean = value =>
    String(value)
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^[-.]+|[-.]+$/g, '')
      .slice(0, 48);
  if (explicit !== undefined && explicit !== null && explicit !== true) {
    const id = clean(explicit);
    if (!id) throw new CliError(`--id "${explicit}" has no usable characters (use a-z, 0-9, ".", "_", "-")`);
    return id;
  }
  const id = clean(sources.label);
  if (!id || GENERIC_LABELS.has(id)) {
    const anchor = sources.files.length === 1 ? sources.files[0] : sources.root;
    return `${id || 'plan'}-${sha(pathKey(anchor), 8)}`;
  }
  return id;
}

// ---------------------------------------------------------------------------------------------
// Staging

/** Track fenced code blocks: returns the fence state after `line`. */
function nextFence(line, fence) {
  const match = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return fence;
  const char = match[1][0];
  const length = match[1].length;
  if (!fence) return { char, length };
  if (fence.char === char && length >= fence.length && match[2].trim() === '') return null;
  return fence;
}

/** Indices of the lines to keep once Changelog blocks and vN sections are removed, and the headings that went. */
function stripHistory(source) {
  const keep = [];
  const removed = [];
  let fence = null;
  let skipLevel = 0;
  for (let i = 0; i < source.length; i++) {
    const line = source[i];
    const insideFence = fence !== null;
    fence = nextFence(line, fence);
    const heading = !insideFence && fence === null ? HEADING.exec(line) : null;
    if (heading) {
      const level = heading[1].length;
      const title = cleanTitle(heading[2]);
      if (HISTORY_HEADING.test(title) || VERSION_HEADING.test(title)) {
        if (skipLevel === 0 || level <= skipLevel) {
          skipLevel = level;
          removed.push(line.trim());
        }
        continue;
      }
      if (skipLevel > 0 && level <= skipLevel) skipLevel = 0;
    }
    if (skipLevel === 0) keep.push(i);
  }
  return { keep, removed };
}

/** Short unique key per file, used as the prefix of locus ids: tasks, design, billing/spec. */
function uniqueFileKeys(files, root) {
  const rels = files.map(file => relative(root, file).split(sep).join('/'));
  const segments = rels.map(rel => {
    const parts = rel.split('/');
    const last = parts.pop();
    const stem = last.replace(/^\.+/, '').replace(/\.[^.]*$/, '') || last.replace(/^\.+/, '');
    return [...parts, stem].map(part => part.toLowerCase());
  });
  const keyAt = (parts, depth) => parts.slice(-depth).join('/');
  return segments.map((parts, index) => {
    for (let depth = 1; depth <= parts.length; depth++) {
      const key = keyAt(parts, depth);
      const clash = segments.some((other, j) => j !== index && keyAt(other, Math.min(depth, other.length)) === key);
      if (!clash) return key;
    }
    return parts.join('/');
  });
}

/**
 * Build the staged copy of the plan.
 * Returns parallel arrays: `lines` (staged text), `origin` (1-based line in the source file, 0 for
 * marker and separator lines), plus per-file ranges.
 */
export function assemble(files, root) {
  const multi = files.length > 1;
  const keys = multi ? uniqueFileKeys(files, root) : [''];
  const lines = [];
  const origin = [];
  const meta = [];
  files.forEach((abs, index) => {
    const rel = relative(root, abs).split(sep).join('/');
    const markdown = MARKDOWN_EXT.has(extname(abs).toLowerCase());
    const source = normalizeText(readFileSync(abs, 'utf-8')).split('\n');
    if (source.length > 0 && source[source.length - 1] === '') source.pop();
    const { keep, removed } = markdown ? stripHistory(source) : { keep: source.map((_, i) => i), removed: [] };
    const start = lines.length;
    if (multi) {
      lines.push(`===== FILE: ${rel} =====`, '');
      origin.push(0, 0);
    }
    for (const i of keep) {
      lines.push(source[i].replace(/\s+$/, ''));
      origin.push(i + 1);
    }
    // Drop blank lines left dangling at the end of a file by history removal.
    while (lines.length > start && origin[origin.length - 1] !== 0 && lines[lines.length - 1] === '') {
      lines.pop();
      origin.pop();
    }
    if (multi) {
      lines.push('');
      origin.push(0);
    }
    meta.push({
      rel,
      abs,
      key: keys[index],
      markdown,
      start,
      end: lines.length,
      sourceLines: source.length,
      historyLinesRemoved: source.length - keep.length,
      historyHeadings: removed,
    });
  });
  return { lines, origin, files: meta, multi };
}

export function saveSnapshot(textPath, metaPath, staged) {
  writeFileAtomic(textPath, staged.lines.join('\n') + '\n');
  writeFileAtomic(metaPath, JSON.stringify({ multi: staged.multi, files: staged.files, origin: staged.origin }) + '\n');
}

export function loadSnapshot(textPath, metaPath) {
  const text = normalizeText(readFileSync(textPath, 'utf-8'));
  const lines = text.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const meta = readJson(metaPath);
  return { lines, origin: meta.origin, files: meta.files, multi: meta.multi };
}

// ---------------------------------------------------------------------------------------------
// Locus index

function cleanTitle(raw) {
  return String(raw)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Stable id of a heading: an id token the heading starts with, otherwise a slug of its words. */
export function headingId(rawTitle) {
  const title = cleanTitle(rawTitle);
  let m;
  if ((m = new RegExp(`^([A-Za-z][A-Za-z0-9]{0,7}(?:-\\d+)+)${ID_END}`).exec(title))) return m[1].toLowerCase();
  if ((m = new RegExp(`^([A-Za-z]{1,3}\\d+[a-z]?)${ID_END}`).exec(title))) return m[1].toLowerCase();
  if ((m = new RegExp(`^(\\d+(?:\\.\\d+)*[a-z]?)${ID_END}`).exec(title))) return m[1].toLowerCase();
  if ((m = /^requirement:\s*(.+)$/i.exec(title))) return `req-${slugify(m[1]) || 'untitled'}`;
  if ((m = /^scenario:\s*(.+)$/i.exec(title))) return `scn-${slugify(m[1]) || 'untitled'}`;
  if ((m = /^step\s+(\d+[a-z]?)\b/i.exec(title))) return `step-${m[1].toLowerCase()}`;
  return slugify(title) || 'section';
}

/**
 * Index the staged plan.
 * Returns `loci` (in document order), `lineLocus` (id of the place each staged line belongs to)
 * and `byId` (lower-cased id -> canonical id).
 */
export function buildIndex(staged) {
  const loci = [];
  const lineLocus = new Array(staged.lines.length).fill(null);
  const byId = new Map();

  for (const file of staged.files) {
    const prefix = staged.multi ? `${file.key}#` : '';
    const used = new Map();
    const register = (id, title, kind, lineIndex) => {
      const count = (used.get(id) || 0) + 1;
      used.set(id, count);
      const full = `${prefix}${count === 1 ? id : `${id}~${count}`}`;
      loci.push({ id: full, title, kind, file: file.rel, line: lineIndex + 1 });
      byId.set(full.toLowerCase(), full);
      return full;
    };

    let top = null;
    let heading = null;
    let task = null;
    let fence = null;
    for (let i = file.start; i < file.end; i++) {
      if (staged.origin[i] === 0) continue; // marker and separator lines belong to no place
      const line = staged.lines[i];
      if (file.markdown) {
        const insideFence = fence !== null;
        fence = nextFence(line, fence);
        if (!insideFence && fence === null) {
          const h = HEADING.exec(line);
          const t = h ? null : TASK.exec(line);
          if (h) {
            heading = register(headingId(h[2]), cleanTitle(h[2]), 'heading', i);
            task = null;
          } else if (t) {
            task = register(t[1].toLowerCase(), cleanTitle(`${t[1]} ${t[2]}`), 'task', i);
          }
        }
      }
      if (task === null && heading === null && top === null && line.trim() !== '') {
        top = register('(top)', file.rel, 'file', i);
      }
      lineLocus[i] = task ?? heading ?? top;
    }
  }
  return { loci, lineLocus, byId };
}

/**
 * Resolve what an agent wrote in `locus` to a canonical id, tolerating case and a few
 * near-miss spellings ("tasks.md 5.1", "design D6"). Returns null when nothing matches.
 */
export function resolveLocus(raw, index) {
  const wanted = String(raw ?? '').trim().toLowerCase();
  if (!wanted) return null;
  if (index.byId.has(wanted)) return index.byId.get(wanted);
  const split = /^(.+?)(?:\.md)?\s*[#\s:>›]\s*(.+)$/.exec(wanted);
  if (split) {
    const candidate = `${split[1].trim()}#${split[2].trim()}`;
    if (index.byId.has(candidate)) return index.byId.get(candidate);
  }
  const tail = wanted.includes('#') ? wanted.split('#').pop() : wanted;
  const hits = index.loci.filter(locus => locus.id.split('#').pop().toLowerCase() === tail);
  return hits.length === 1 ? hits[0].id : null;
}

/** Whether the plan states its original problem (the Completeness agent and Test 1 need it). */
export function hasContextSection(staged) {
  return staged.lines.some(line => /^#{1,3}\s*(?:\d+(?:\.\d+)*[.)]?\s+)?(?:context|контекст)(?![\p{L}\p{N}])/iu.test(line));
}
