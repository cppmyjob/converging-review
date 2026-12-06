// What changed between two staged copies of a plan, expressed in loci.

import { diffLines, toHunks } from './diff.mjs';

const blank = line => line.trim() === '';

/** Per-place line counts of the difference between the previous round's plan and this one. */
export function changedLoci(prev, prevIndex, cur, curIndex) {
  const { aToB, bToA } = diffLines(prev.lines, cur.lines);
  const tally = new Map();
  const bump = (locus, field) => {
    if (!locus) return;
    if (!tally.has(locus)) tally.set(locus, { locus, added: 0, removed: 0 });
    tally.get(locus)[field]++;
  };
  bToA.forEach((a, j) => {
    if (a === -1 && !blank(cur.lines[j])) bump(curIndex.lineLocus[j], 'added');
  });
  aToB.forEach((b, i) => {
    if (b !== -1 || blank(prev.lines[i])) return;
    const locus = prevIndex.lineLocus[i];
    if (locus) bump(curIndex.byId.has(locus.toLowerCase()) ? locus : `${locus} (removed)`, 'removed');
  });
  return [...tally.values()];
}

function sourcePosition(staged, lineIndex) {
  const file = staged.files.find(entry => lineIndex >= entry.start && lineIndex < entry.end);
  if (!file) return { file: '', line: 0 };
  let i = Math.min(lineIndex, staged.lines.length - 1);
  while (i > file.start && staged.origin[i] === 0) i--;
  return { file: file.rel, line: staged.origin[i] || 1 };
}

/**
 * Describe the edits between `before` (what the reviewers saw) and `after` (the plan now).
 * `originRounds[i]` is the round in whose snapshot line i of `before` first appeared; a removed
 * line with an origin above 1 was written by an earlier fix phase, so removing it is a re-edit.
 */
export function describeChange(before, beforeIndex, after, afterIndex, originRounds) {
  const { aToB, bToA } = diffLines(before.lines, after.lines);
  const hunks = [];
  const stats = { hunks: 0, addedLines: 0, replacedLines: 0, refixLines: 0 };

  for (const hunk of toHunks(aToB, bToA)) {
    const removed = [];
    for (let i = hunk.aStart; i < hunk.aEnd; i++) {
      if (before.origin[i] === 0) continue;
      removed.push({ text: before.lines[i], locus: beforeIndex.lineLocus[i], origin: originRounds ? originRounds[i] : 1 });
    }
    const added = [];
    for (let j = hunk.bStart; j < hunk.bEnd; j++) {
      if (after.origin[j] === 0) continue;
      added.push({ text: after.lines[j], locus: afterIndex.lineLocus[j] });
    }
    const realRemoved = removed.filter(entry => !blank(entry.text));
    const realAdded = added.filter(entry => !blank(entry.text));
    if (realRemoved.length === 0 && realAdded.length === 0) continue; // whitespace-only change

    const loci = new Set();
    for (const entry of [...realAdded, ...realRemoved]) if (entry.locus) loci.add(entry.locus);
    if (loci.size === 0) {
      // A pure deletion of a whole place: attribute it to the place the cut now sits in.
      const neighbour = afterIndex.lineLocus[Math.min(hunk.bStart, after.lines.length - 1)] ?? afterIndex.lineLocus[hunk.bStart - 1];
      if (neighbour) loci.add(neighbour);
    }

    const refix = realRemoved.filter(entry => entry.origin > 1);
    const position = realAdded.length > 0 ? sourcePosition(after, hunk.bStart) : sourcePosition(before, hunk.aStart);

    // Up to two lines of context on each side, taken from the new text. Context is unchanged
    // text only: it stops at a line another hunk added (shown there with "+") and never crosses
    // into another file (a marker or separator line, origin 0, ends the file).
    const isContext = j => after.origin[j] !== 0 && bToA[j] !== -1;
    const contextBefore = [];
    for (let j = hunk.bStart - 1; j >= 0 && contextBefore.length < 2 && isContext(j); j--) {
      contextBefore.unshift(after.lines[j]);
    }
    const contextAfter = [];
    for (let j = hunk.bEnd; j < after.lines.length && contextAfter.length < 2 && isContext(j); j++) {
      contextAfter.push(after.lines[j]);
    }

    hunks.push({
      loci: [...loci],
      file: position.file,
      line: position.line,
      removed: removed.map(entry => entry.text),
      added: added.map(entry => entry.text),
      addedCount: realAdded.length,
      removedCount: realRemoved.length,
      refix: refix.map(entry => ({ locus: entry.locus, afterRound: entry.origin - 1 })),
      contextBefore,
      contextAfter,
    });
    stats.hunks++;
    stats.addedLines += realAdded.length;
    stats.replacedLines += realRemoved.length;
    stats.refixLines += refix.length;
  }
  return { hunks, stats };
}

/** Render a hunk as an indented diff (indentation, not fences: plan text may contain fences). */
export function renderHunk(hunk, maxLines = 120) {
  const out = [`    @@ ${hunk.loci.join(', ') || '(no locus)'} — ${hunk.file}:${hunk.line} @@`];
  const body = [
    ...hunk.contextBefore.map(line => `      ${line}`),
    ...hunk.removed.map(line => `    - ${line}`),
    ...hunk.added.map(line => `    + ${line}`),
    ...hunk.contextAfter.map(line => `      ${line}`),
  ];
  if (body.length > maxLines) {
    out.push(...body.slice(0, maxLines), `    … ${body.length - maxLines} more line(s) not shown; read the plan files for the rest`);
  } else {
    out.push(...body);
  }
  return out.join('\n');
}
