import test from 'node:test';
import assert from 'node:assert/strict';
import { diffLines, provenance, toHunks } from '../converging-review/scripts/lib/diff.mjs';

/** Length of the longest common subsequence, by plain dynamic programming. */
function lcsLength(a, b) {
  const row = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    let diagonal = 0;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j];
      row[j] = a[i - 1] === b[j - 1] ? diagonal + 1 : Math.max(row[j], row[j - 1]);
      diagonal = above;
    }
  }
  return row[b.length];
}

/** The maps must describe matching lines, in increasing order on both sides. */
function assertValid(a, b, { aToB, bToA }) {
  let last = -1;
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    const j = aToB[i];
    if (j === -1) continue;
    assert.equal(a[i], b[j], `matched lines differ at a[${i}] / b[${j}]`);
    assert.equal(bToA[j], i, 'maps are not inverse of each other');
    assert.ok(j > last, 'matches are not monotone');
    last = j;
    matches++;
  }
  assert.equal(Array.from(bToA).filter(i => i !== -1).length, matches);
  return matches;
}

test('identical inputs match line for line', () => {
  const lines = ['a', 'b', 'c'];
  const result = diffLines(lines, [...lines]);
  assert.deepEqual(Array.from(result.aToB), [0, 1, 2]);
  assert.deepEqual(toHunks(result.aToB, result.bToA), []);
});

test('insertion, deletion and replacement are located', () => {
  const inserted = diffLines(['a', 'c'], ['a', 'b', 'c']);
  assert.deepEqual(toHunks(inserted.aToB, inserted.bToA), [{ aStart: 1, aEnd: 1, bStart: 1, bEnd: 2 }]);

  const deleted = diffLines(['a', 'b', 'c'], ['a', 'c']);
  assert.deepEqual(toHunks(deleted.aToB, deleted.bToA), [{ aStart: 1, aEnd: 2, bStart: 1, bEnd: 1 }]);

  const replaced = diffLines(['a', 'b', 'c'], ['a', 'x', 'y', 'c']);
  assert.deepEqual(toHunks(replaced.aToB, replaced.bToA), [{ aStart: 1, aEnd: 2, bStart: 1, bEnd: 3 }]);
});

test('empty sides', () => {
  assert.deepEqual(toHunks(...Object.values(diffLines([], ['a']))), [{ aStart: 0, aEnd: 0, bStart: 0, bEnd: 1 }]);
  assert.deepEqual(toHunks(...Object.values(diffLines(['a'], []))), [{ aStart: 0, aEnd: 1, bStart: 0, bEnd: 0 }]);
  assert.deepEqual(toHunks(...Object.values(diffLines([], []))), []);
});

test('random inputs: the edit script is valid and shortest', () => {
  let seed = 12345;
  const random = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let run = 0; run < 300; run++) {
    const alphabet = 2 + Math.floor(random() * 5);
    const make = () => Array.from({ length: Math.floor(random() * 40) }, () => String.fromCharCode(97 + Math.floor(random() * alphabet)));
    const a = make();
    const b = make();
    const matches = assertValid(a, b, diffLines(a, b));
    assert.equal(matches, lcsLength(a, b), `not a shortest script for ${a.join('')} -> ${b.join('')}`);
  }
});

test('very different inputs fall back to one replaced block', () => {
  const a = Array.from({ length: 50 }, (_, i) => `a${i}`);
  const b = Array.from({ length: 50 }, (_, i) => `b${i}`);
  const result = diffLines(['same', ...a, 'tail'], ['same', ...b, 'tail'], 10);
  assert.deepEqual(toHunks(result.aToB, result.bToA), [{ aStart: 1, aEnd: 51, bStart: 1, bEnd: 51 }]);
});

test('provenance names the snapshot a line first appeared in', () => {
  const r1 = ['title', 'one', 'two', 'three'];
  const r2 = ['title', 'one', 'two fixed', 'three'];
  const r3 = ['title', 'one', 'two fixed', 'added in r3', 'three'];
  assert.deepEqual(Array.from(provenance([r1])), [1, 1, 1, 1]);
  assert.deepEqual(Array.from(provenance([r1, r2])), [1, 1, 2, 1]);
  assert.deepEqual(Array.from(provenance([r1, r2, r3])), [1, 1, 2, 3, 1]);
});
