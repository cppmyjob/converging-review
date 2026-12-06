// Line diff (Myers O(ND)) and line provenance across plan snapshots.
// Used to tell reviewers what changed between rounds and to detect re-editing of earlier fixes.

/**
 * Diff two arrays of lines.
 * Returns `{ aToB, bToA }`: for every line, its index in the other array, or -1 when the line
 * was deleted (a side) or inserted (b side). Matches are monotone, so the maps describe a
 * valid edit script. When the two sides differ by more than `maxD` edits the differing middle
 * is reported as one replaced block instead of being aligned line by line.
 */
export function diffLines(a, b, maxD = 4000) {
  const aToB = new Int32Array(a.length).fill(-1);
  const bToA = new Int32Array(b.length).fill(-1);

  // Trim the common prefix and suffix first: real edits are local, and this keeps D small.
  let start = 0;
  const shortest = Math.min(a.length, b.length);
  while (start < shortest && a[start] === b[start]) {
    aToB[start] = start;
    bToA[start] = start;
    start++;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
    aToB[endA] = endB;
    bToA[endB] = endA;
  }

  const n = endA - start;
  const m = endB - start;
  if (n === 0 || m === 0) return { aToB, bToA };

  // Intern the middle lines as integers so the inner loop compares numbers.
  const ids = new Map();
  const intern = line => {
    let id = ids.get(line);
    if (id === undefined) {
      id = ids.size;
      ids.set(line, id);
    }
    return id;
  };
  const x = new Int32Array(n);
  const y = new Int32Array(m);
  for (let i = 0; i < n; i++) x[i] = intern(a[start + i]);
  for (let j = 0; j < m; j++) y[j] = intern(b[start + j]);

  const pairs = myersPairs(x, y, maxD);
  if (pairs === null) return { aToB, bToA };
  for (const [i, j] of pairs) {
    aToB[start + i] = start + j;
    bToA[start + j] = start + i;
  }
  return { aToB, bToA };
}

/** Matched index pairs of a shortest edit script, or null when it needs more than `maxD` edits. */
function myersPairs(x, y, maxD) {
  const n = x.length;
  const m = y.length;
  const max = n + m;
  const offset = max;
  const v = new Int32Array(2 * max + 2);
  // trace[d] is V as it stood after round d-1, restricted to diagonals -(d-1)..(d-1),
  // which are the only ones round d reads back.
  const trace = [null];
  let found = -1;

  for (let d = 0; d <= max; d++) {
    if (d > maxD) return null;
    if (d > 0) trace[d] = v.slice(offset - (d - 1), offset + (d - 1) + 1);
    let done = false;
    for (let k = -d; k <= d; k += 2) {
      let i;
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        i = v[offset + k + 1]; // step down: a line inserted from y
      } else {
        i = v[offset + k - 1] + 1; // step right: a line deleted from x
      }
      let j = i - k;
      while (i < n && j < m && x[i] === y[j]) {
        i++;
        j++;
      }
      v[offset + k] = i;
      if (i >= n && j >= m) {
        done = true;
        break;
      }
    }
    if (done) {
      found = d;
      break;
    }
  }

  // Walk back from (n, m), collecting the diagonal (equal-line) steps.
  const pairs = [];
  let i = n;
  let j = m;
  for (let d = found; d > 0; d--) {
    const prev = trace[d];
    const base = d - 1; // position of diagonal 0 inside prev
    const k = i - j;
    let prevK;
    if (k === -d || (k !== d && prev[base + k - 1] < prev[base + k + 1])) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevI = prev[base + prevK];
    const prevJ = prevI - prevK;
    while (i > prevI && j > prevJ) {
      i--;
      j--;
      pairs.push([i, j]);
    }
    i = prevI;
    j = prevJ;
  }
  while (i > 0 && j > 0) {
    i--;
    j--;
    pairs.push([i, j]);
  }
  return pairs;
}

/**
 * Group the edit script into hunks: maximal runs of deleted and inserted lines.
 * Indices are 0-based, `End` is exclusive. A pure insertion has aStart === aEnd.
 */
export function toHunks(aToB, bToA) {
  const hunks = [];
  const n = aToB.length;
  const m = bToA.length;
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && aToB[i] === j) {
      i++;
      j++;
      continue;
    }
    const aStart = i;
    const bStart = j;
    while (i < n && aToB[i] === -1) i++;
    while (j < m && bToA[j] === -1) j++;
    if (i === aStart && j === bStart) throw new Error('inconsistent diff maps');
    hunks.push({ aStart, aEnd: i, bStart, bEnd: j });
  }
  return hunks;
}

/**
 * For a chain of snapshots (oldest first) return, for every line of the last one, the 1-based
 * position of the snapshot in which that line first appeared. Lines of the original draft get 1;
 * a line that first shows up in snapshot k was written by the edits made after round k-1.
 */
export function provenance(snapshots) {
  if (snapshots.length === 0) return new Int32Array(0);
  let origin = new Int32Array(snapshots[0].length).fill(1);
  for (let s = 1; s < snapshots.length; s++) {
    const { bToA } = diffLines(snapshots[s - 1], snapshots[s]);
    const next = new Int32Array(snapshots[s].length);
    for (let j = 0; j < next.length; j++) {
      next[j] = bToA[j] === -1 ? s + 1 : origin[bToA[j]];
    }
    origin = next;
  }
  return origin;
}
