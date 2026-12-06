// The progress report on hand-built states: every figure of the grid and every line under it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PROGRESS_ROWS, progressData, progressGrid, progressMarkdown } from '../converging-review/scripts/lib/progress.mjs';
import { loadThresholds } from '../converging-review/scripts/lib/util.mjs';

const thresholds = loadThresholds();
const at = minute => new Date(Date.UTC(2030, 0, 1, 10, minute, 0)).toISOString();

let serial = 0;
const finding = (round, locus, bucket = 'SHOULD-DEFER', confidence = 'MED') => ({
  uid: `r${round}.X-${++serial}`,
  agent: 'av',
  round,
  locus,
  test: 'Bug-recurrence',
  bucket,
  confidence,
  evidence: [],
});
const blocker = (round, locus) => finding(round, locus, 'MUST-FIX', 'HIGH');
const question = (round, locus) => finding(round, locus, 'CLARIFICATION');

/** A recorded round; `closed` rounds carry the summary the gate writes. */
function round(n, findings, extra = {}) {
  return { n, findings, planLines: 100 + n, startedAt: at(n * 10), recordedAt: at(n * 10 + 3), closed: false, verdict: { decision: 'fix', reason: null }, ...extra };
}
const closed = (refixLines = 0, applied = 1) => ({
  closed: true,
  fixSummary: { applied, rejected: 0, deferred: 0, openQuestions: 0, addedLines: 4, replacedLines: 4, refixLines, hunks: 1, gateIterations: 1 },
});
const card = (id, roundNumber, findings, disposition = 'applied', extra = {}) => ({ id, round: roundNumber, findings: findings.map(f => f.uid), disposition, status: 'settled', loci: [], ...extra });
const state = (rounds, fixes = [], extra = {}) => ({ planId: 'demo', rounds, fixes, pending: null, ...extra });
const figures = (data, key) => data.rounds.map(entry => entry[key]);

test('one column per round; the column of a closed round adds up', () => {
  const r1 = [blocker(1, ['design#d1']), finding(1, ['tasks#1.1']), finding(1, ['tasks#1.2']), question(1, ['design#d2'])];
  const r2 = [finding(2, ['tasks#1.1', 'tasks#3.1']), finding(2, ['tasks#4.1'])];
  const data = progressData(
    state(
      [
        round(1, r1, { ...closed(), closedAt: at(10 + 42), gate: { recorded: 2, history: [
          { iteration: 1, at: at(30), failed: [{ card: 'F-1', reason: 'x' }], collateral: [{ locus: 'tasks#9', issue: 'broken link' }] },
          { iteration: 2, at: at(40), failed: [{ card: 'F-1', reason: 'x again' }], collateral: [{ locus: 'tasks#9', issue: 'broken link' }] },
        ] } }),
        round(2, r2),
      ],
      [card('F-1', 1, [r1[0], r1[3]]), card('F-2', 1, [r1[1]], 'rejected'), card('F-3', 1, [r1[2]], 'deferred')]
    ),
    thresholds
  );
  // found 1 + 2 + 1 = applied 2 + rejected 1 + deferred 1.
  // The same card failing twice and the same collateral defect reported twice count once each.
  assert.deepEqual(data.rounds[0], { round: 1, mustFix: 1, shouldDefer: 2, questions: 1, repeat: '—', applied: 2, rejected: 1, deferred: 1, sentBack: 2, refix: 0, planLines: 101, minutes: '42' });
  // Round 2 is still being fixed: only what the review itself produced is known.
  assert.deepEqual(data.rounds[1], { round: 2, mustFix: 0, shouldDefer: 2, questions: 0, repeat: 1, applied: '…', rejected: '…', deferred: '…', sentBack: '…', refix: '…', planLines: 102, minutes: '…' });
  assert.equal(data.headline, '**demo** · round 2 · limit 12 · trend: converging');
  // Every line of the grid has a figure for every round.
  for (const row of PROGRESS_ROWS) for (const entry of data.rounds) assert.ok(row.key in entry, `round ${entry.round} lacks "${row.key}"`);
});

test('repeat places counts findings that land where an earlier round already had one', () => {
  const data = progressData(
    state([
      round(1, [finding(1, ['a']), finding(1, ['b'])], closed()),
      round(2, [finding(2, ['c'])], closed()),
      // One finding in a place of round 1, one in a place of round 2, one in a new place,
      // one auto-rejected (it flags nothing) and one with no place at all.
      round(3, [finding(3, ['a', 'z']), finding(3, ['c']), finding(3, ['d']), finding(3, ['b'], 'AUTO-REJECT', 'LOW'), finding(3, [])], closed()),
      round(4, [finding(4, ['d'])]),
    ]),
    thresholds
  );
  assert.deepEqual(figures(data, 'repeat'), ['—', 0, 2, 1]);
  assert.deepEqual(data.mostFlagged.shown, [
    { locus: 'a', rounds: [1, 3] },
    { locus: 'c', rounds: [2, 3] },
    { locus: 'd', rounds: [3, 4] },
  ]);
  assert.equal(data.mostFlagged.more, 0);
});

test('most flagged places: most rounds first, three at most, the rest counted', () => {
  const places = ['p1', 'p2', 'p3', 'p4', 'p5'];
  const data = progressData(
    state([
      round(1, places.map(place => finding(1, [place])), closed()),
      round(2, places.map(place => finding(2, [place])), closed()),
      round(3, [finding(3, ['p4']), finding(3, ['once'])]),
    ]),
    thresholds
  );
  assert.deepEqual(data.mostFlagged.shown[0], { locus: 'p4', rounds: [1, 2, 3] });
  assert.equal(data.mostFlagged.shown.length, 3);
  assert.equal(data.mostFlagged.more, 2);
  assert.ok(!progressMarkdown(state([round(1, [finding(1, ['x'])])]), thresholds).includes('Most flagged'));
});

test('minutes are wall-clock time of a closed round', () => {
  const minutes = (startedAt, closedAt, extra = {}) => progressData(state([round(1, [], { ...closed(), startedAt, closedAt, ...extra })]), thresholds).rounds[0].minutes;
  assert.equal(minutes(at(0), at(0)), '<1');
  assert.equal(minutes(at(0), at(7)), '7');
  assert.equal(minutes(undefined, at(7)), '—');
  // A round closed before `closedAt` was recorded: the last gate run stands in for it.
  assert.equal(minutes(at(0), undefined, { gate: { recorded: 1, history: [{ iteration: 1, at: at(12), failed: [], collateral: [] }] } }), '12');
});

test('open: what still waits for the user', () => {
  const r1 = [question(1, ['a']), blocker(1, ['b']), finding(1, ['c']), finding(1, ['d'])];
  const r2 = [finding(2, ['e'])];
  const data = progressData(
    state(
      [round(1, r1, closed()), round(2, r2, { ...closed(), quarantined: ['pm'] })],
      [
        card('F-1', 1, [r1[0]], 'needs-user', { status: 'open', question: 'Which?' }),
        card('F-2', 1, [r1[1]], 'applied', { status: 'settled', userDecision: 'Keep it.' }),
        card('F-3', 2, [r2[0]], 'applied', { status: 'failed' }),
      ]
    ),
    thresholds
  );
  assert.deepEqual(data.open, [
    '1 question to you (F-1)',
    '1 fix failed the gate and is not repaired yet (F-3)',
    '1 fix kept at risk by your decision (F-2)',
    'findings left without a decision: 2 in round 1',
    'round 2 ran without reviewer(s): pm',
  ]);

  // Fixes closed without a verifier's check are open until a later round has looked at them.
  const unverified = { afterRun: 1, objection: 'x' };
  const cards = [card('F-1', 1, [r1[1]], 'applied', { unverified }), card('F-2', 1, [r1[2]], 'rejected', { unverified })];
  const afterRound1 = progressData(state([round(1, r1.slice(1, 3), closed())], cards), thresholds);
  assert.deepEqual(afterRound1.open, ['2 fixes changed after the gate ran and not checked again (F-1, F-2)']);
  assert.match(afterRound1.advice, /^continue — run round 2: it checks the 2 fixes the gate did not verify\.$/);
  const inReview = progressData(state([round(1, r1.slice(1, 3), closed())], cards, { pending: { n: 2, planLines: 10 } }), thresholds);
  assert.deepEqual(inReview.open, []);
  const afterRound2 = progressData(state([round(1, r1.slice(1, 3), closed()), round(2, [], { closed: true, verdict: { decision: 'converged', reason: null } })], cards), thresholds);
  assert.deepEqual(afterRound2.open, []);
  assert.match(afterRound2.advice, /^stop — the plan is ready/);
  // An answered question is not open; findings of the round in progress are work, not leftovers.
  const quiet = progressData(
    state([round(1, [question(1, ['a'])], closed()), round(2, [finding(2, ['b'])])], [card('F-1', 1, [], 'needs-user', { answered: true, answer: 'A.' })]),
    thresholds
  );
  assert.deepEqual(quiet.open, ['findings left without a decision: 1 in round 1']);
});

test('advice restates the decision the scripts already took', () => {
  const adviceOf = (rounds, fixes = [], extra = {}) => progressData(state(rounds, fixes, extra), thresholds).advice;
  const one = [finding(1, ['a'])];

  assert.match(adviceOf([round(1, one)]), /^continue — deal with the 1 finding of round 1, then run the next round\.$/);
  assert.match(adviceOf([round(1, one, { finalRound: true })]), /^apply the 1 finding of round 1, then stop — no blocker is left\.$/);
  assert.match(adviceOf([round(1, one, closed())]), /^continue — the fixes of round 1 passed the gate; run round 2/);
  assert.match(adviceOf([round(1, one, closed(0, 0))]), /^stop — the plan is ready/);
  assert.match(adviceOf([round(1, [], { closed: true, verdict: { decision: 'converged', reason: null } })]), /^stop — the plan is ready/);
  assert.match(adviceOf([], [], { pending: { n: 1, planLines: 10 } }), /^wait — the reviewers of round 1 are at work\.$/);

  const many = Array.from({ length: thresholds.replanMustFixThreshold + 1 }, () => blocker(1, ['a']));
  assert.match(adviceOf([round(1, many)]), /^consider re-planning to a smaller scope — 4 blockers in one round \(more than 3\)\.$/);

  const guarded = round(1, one, { verdict: { decision: 'ask', reason: 'refix-stall' } });
  assert.match(adviceOf([guarded]), /^stop and decide — fix phases mostly rewrite earlier fixes\.$/);
  assert.match(progressData(state([guarded]), thresholds).headline, / · guard fired: refix-stall$/);

  // A fix the gate failed is repaired; one that failed twice is the user's to rule on.
  const failedRun = iteration => ({ iteration, at: at(iteration), failed: [{ card: 'F-1', reason: 'x' }], collateral: [] });
  const failedCard = [card('F-1', 1, one, 'applied', { status: 'failed' })];
  assert.match(adviceOf([round(1, one, { gate: { recorded: 1, history: [failedRun(1)] } })], failedCard), /^repair the 1 fix the gate failed and record the repair, then close the round\.$/);
  assert.match(adviceOf([round(1, one, { gate: { recorded: 2, history: [failedRun(1), failedRun(2)] } })], failedCard), /^rule on the 1 fix that failed the gate twice: restore the text, keep it at risk, or stop\.$/);

  const asked = [question(1, ['a'])];
  assert.match(adviceOf([round(1, asked, closed(0, 0))], [card('F-1', 1, asked, 'needs-user', { status: 'open' })]), /^answer the 1 open question/);
});

test('every guard the verdict can raise has its few words', () => {
  const source = readFileSync(new URL('../converging-review/scripts/lib/metrics.mjs', import.meta.url), 'utf-8');
  const reasons = [...source.matchAll(/ask\('([a-z0-9-]+)'/g)].map(match => match[1]);
  assert.ok(reasons.length >= 9);
  for (const reason of reasons) {
    const advice = progressData(state([round(1, [finding(1, ['a'])], { verdict: { decision: 'ask', reason } })]), thresholds).advice;
    assert.ok(!advice.includes(reason), `no plain-words explanation for the guard "${reason}"`);
  }
});

test('rounds imported from the previous version show what is known and nothing else', () => {
  const legacy = { n: 1, legacy: true, findings: [{ ...blocker(1, []), section: 'step 4' }] };
  const data = progressData(state([legacy]), thresholds);
  assert.deepEqual(data.rounds[0], { round: 1, mustFix: 1, shouldDefer: 0, questions: 0, repeat: '—', applied: '—', rejected: '—', deferred: '—', sentBack: '—', refix: '—', planLines: '—', minutes: '—' });
  assert.match(data.advice, /^continue — run the next round/);
  assert.deepEqual(data.open, []);
});

test('markdown: a headline, the grid in a code block, then the lines that have something to say', () => {
  const r1 = [finding(1, ['a'])];
  const text = progressMarkdown(state([round(1, r1, closed()), round(2, [finding(2, ['a'])])], [card('F-1', 1, r1)]), thresholds);
  // No close time and no gate run on record for round 1: the time it was recorded stands in (3 minutes in).
  assert.equal(
    text,
    [
      '**demo** · round 2 · limit 12 · trend: oscillating',
      '',
      '```text',
      '                       R1    R2',
      'Found',
      '  MUST-FIX              0     0',
      '  SHOULD-DEFER          1     1',
      '  Questions             0     0',
      '  in repeat places      —     1',
      'Decided',
      '  applied               1     …',
      '  rejected              0     …',
      '  deferred              0     …',
      'Gate sent back          0     …',
      'Re-edited fix lines     0     …',
      'Plan lines            101   102',
      'Minutes                 3     …',
      '```',
      '',
      '- **Most flagged places:** `a` (rounds 1, 2)',
      '- **Advice:** continue — deal with the 1 finding of round 2, then run the next round.',
      '',
    ].join('\n')
  );
  assert.equal(progressMarkdown(state([]), thresholds), '**demo** · no round has been started yet.\n');
});

test('the grid is fixed-width: every line ends in the same column, numbers are right-aligned', () => {
  const entry = (n, planLines) => ({ round: n, mustFix: n, shouldDefer: 10 + n, questions: 0, repeat: n === 1 ? '—' : 3, applied: 12, rejected: 0, deferred: '…', sentBack: 1, refix: 0, planLines, minutes: '<1' });
  const grid = progressGrid([entry(1, 950), entry(2, 1020)]);
  const dataLines = grid.filter(line => line !== 'Found' && line !== 'Decided');
  assert.equal(grid.length, 1 + PROGRESS_ROWS.length + 2);
  assert.deepEqual([...new Set(dataLines.map(line => line.length))].length, 1, 'lines differ in length');
  assert.equal(grid[0].trimStart(), 'R1     R2');
  assert.ok(grid.includes('Plan lines             950   1020'));
  assert.ok(grid.includes('  in repeat places       —      3'));
  // Labels of grouped lines are indented under the group name.
  assert.equal(grid[1], 'Found');
  assert.ok(grid[2].startsWith('  MUST-FIX '));
});

test('a long review stays narrow: closer columns, then only the last rounds', () => {
  const many = n => Array.from({ length: n }, (_, i) => round(i + 1, [finding(i + 1, [`p${i}`])], { ...closed(), planLines: 2500 + i }));
  const gridOf = text => text.slice(text.indexOf('```text\n') + 8, text.lastIndexOf('\n```')).split('\n');
  const widest = lines => Math.max(...lines.map(line => line.length));

  // Few rounds: columns three spaces apart.
  assert.ok(gridOf(progressMarkdown(state(many(3)), thresholds)).includes('Plan lines            2500   2501   2502'));
  // Twelve rounds of a large plan: two spaces apart, and the grid still fits.
  const twelve = gridOf(progressMarkdown(state(many(12)), thresholds));
  assert.ok(widest(twelve) <= 100, `the grid of 12 rounds is ${widest(twelve)} wide`);
  assert.ok(twelve.some(line => line.startsWith('Plan lines           2500  2501  2502')));

  const fifteen = progressMarkdown(state(many(15)), thresholds);
  const grid = gridOf(fifteen);
  assert.match(grid[0].trim(), /^R4 .* R15$/);
  assert.ok(!/\bR3\b/.test(grid[0]));
  assert.match(fifteen, /- \*\*Not shown:\*\* rounds 1–3 \(the grid holds the last 12 rounds; `state\.mjs show` has all of them\)/);
});
