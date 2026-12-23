import test from 'node:test';
import assert from 'node:assert/strict';
import { computeMetrics, computeVerdict } from '../converging-review/scripts/lib/metrics.mjs';
import { loadThresholds } from '../converging-review/scripts/lib/util.mjs';

const base = loadThresholds();
let serial = 0;
const blocker = (locus, test_ = 'Bug-recurrence') => ({ uid: `u${++serial}`, agent: 'av', locus: [locus], test: test_, confidence: 'HIGH', bucket: 'MUST-FIX', evidence: [] });
const remark = (locus = 'tasks#9') => ({ uid: `u${++serial}`, agent: 'lc', locus: [locus], test: 'Internal-contradiction', confidence: 'MED', bucket: 'SHOULD-DEFER', evidence: [] });
const question = () => ({ uid: `u${++serial}`, agent: 'pm', locus: [], test: 'Evidence', confidence: 'MED', bucket: 'CLARIFICATION', evidence: [] });
const state = (rounds, extra = {}) => ({
  planId: 'p',
  fixes: [],
  answers: [],
  rounds: rounds.map((findings, i) => (Array.isArray(findings) ? { n: i + 1, findings, quarantined: [], counters: {} } : { n: i + 1, quarantined: [], counters: {}, ...findings })),
  ...extra,
});
const verdictOf = (s, thresholds = base) => computeVerdict(s, computeMetrics(s, thresholds), thresholds);

test('findings to apply lead to the fix phase', () => {
  const verdict = verdictOf(state([[blocker('tasks#1'), remark(), question()]]));
  assert.equal(verdict.decision, 'fix');
  assert.equal(verdict.replanAdvised, undefined);
  assert.match(verdict.message, /1 MUST-FIX, 1 SHOULD-DEFER, 1 clarification/);
});

test('more blockers than the threshold adds the re-plan advice, the loop still goes on', () => {
  const verdict = verdictOf(state([[blocker('a#1'), blocker('a#2'), blocker('a#3'), blocker('a#4')]]));
  assert.equal(verdict.decision, 'fix');
  assert.equal(verdict.replanAdvised, true);
});

test('a round with nothing to apply converges', () => {
  const converged = verdictOf(state([[remark()], []]));
  assert.equal(converged.decision, 'converged');

  // Auto-rejected and relitigation findings are not something to apply.
  const noise = [
    { uid: 'x1', agent: 'lc', locus: [], test: 't', confidence: 'LOW', bucket: 'AUTO-REJECT', evidence: [] },
    { uid: 'x2', agent: 'lc', locus: [], test: 't', confidence: 'MED', bucket: 'REJECTED-RELITIGATION', evidence: [] },
  ];
  assert.equal(verdictOf(state([[remark()], noise])).decision, 'converged');
});

test('a quiet first round is confirmed unless the artefact verifier reports checked claims', () => {
  const quiet = verdictOf(state([[]]));
  assert.equal(quiet.decision, 'ask');
  assert.equal(quiet.reason, 'round-1-quiet');

  const checked = verdictOf(state([{ findings: [], counters: { av: { claims_checked: 12 } } }]));
  assert.equal(checked.decision, 'converged');
});

test('a repeated place is asked about when a finding of this round is about it, not when one only mentions it', () => {
  const about = (main, ...mentioned) => ({ ...remark(main), locus: [main, ...mentioned] });
  const rounds = (...list) => state(list.map(findings => [findings].flat()));

  // Flagged in four rounds, but the only finding left is about something else: the review was almost done.
  const mentioned = rounds(about('proposal#what-changes'), about('proposal#what-changes', 'tasks#1'), about('tasks#2'), about('proposal#what-changes'), about('tasks#3', 'proposal#what-changes'));
  assert.deepEqual(computeMetrics(mentioned, base).recurringLoci, [{ locus: 'proposal#what-changes', rounds: [1, 2, 4, 5] }]);
  assert.equal(computeMetrics(mentioned, base).recurrenceEscape, false);

  // One step was wrong four rounds in a row, first in passing, then as the subject; the section named beside it is not asked about.
  const step = rounds(about('tasks#1'), about('design#context', 'tasks#8.2', 'design#d10'), about('design#risks', 'tasks#8.2', 'design#d10'), about('tasks#8.2', 'design#d10'), about('tasks#8.2', 'design#d10'));
  const verdict = verdictOf(step);
  assert.equal(verdict.reason, 'recurring-locus');
  assert.match(verdict.message, /round after round: tasks#8\.2 \(rounds 2, 3, 4, 5\)\. /);

  // Every second time counts from the first question, not from the fourth round that names the place.
  const d1 = about('design#d1');
  const later = [d1, d1, d1, about('tasks#9', 'design#d1'), d1, d1, d1];
  const asked = [4, 5, 6, 7].filter(n => computeMetrics(rounds(...later.slice(0, n)), base).recurrenceEscape);
  assert.deepEqual(asked, [5, 7]);

  // The question belongs to the round with the finding: when the next one finds nothing, the plan is ready.
  assert.equal(verdictOf(rounds(d1, d1, d1, d1)).reason, 'recurring-locus');
  assert.equal(verdictOf(rounds(d1, d1, d1, d1, [])).decision, 'converged');

  // A finding whose places could not be resolved has none to count.
  assert.deepEqual(computeMetrics(rounds({ ...remark(), locus: [] }), base).recurringLoci, []);
});

test('missing reviewer output blocks a clean verdict', () => {
  const verdict = verdictOf(state([[remark()], { findings: [], quarantined: ['lc'] }]));
  assert.equal(verdict.decision, 'ask');
  assert.equal(verdict.reason, 'partial-coverage');
});

test('an unanswered question to the user keeps the review open', () => {
  const s = state([[question()], []], { fixes: [{ id: 'F-1', round: 1, disposition: 'needs-user', answered: false, findings: [] }] });
  const verdict = verdictOf(s);
  assert.equal(verdict.decision, 'fix');
  assert.match(verdict.message, /still open/);
  s.fixes[0].answered = true;
  assert.equal(verdictOf(s).decision, 'converged');
});

test('stop rule "no-blockers": remarks are applied through the gate, then the loop stops', () => {
  const thresholds = { ...base, stopRule: 'no-blockers' };
  const verdict = verdictOf(state([[blocker('a#1')], [remark(), remark()]]), thresholds);
  assert.equal(verdict.decision, 'fix');
  assert.equal(verdict.finalRound, true);
  // The default rule goes on to another round instead.
  assert.equal(verdictOf(state([[blocker('a#1')], [remark(), remark()]])).finalRound, undefined);
});

test('apply scope "must-fix": remarks alone do not keep the loop going', () => {
  const thresholds = { ...base, applyScope: 'must-fix' };
  assert.equal(verdictOf(state([[blocker('a#1')], [remark(), remark()]]), thresholds).decision, 'converged');
});

test('the same place with findings in four rounds asks for a decision, blockers or not', () => {
  const rounds = [[remark('design#d3')], [remark('design#d3')], [blocker('a#1')], [remark('design#d3')], [blocker('design#d3', 'Claim-unresolvable')]];
  const metrics = computeMetrics(state(rounds), base);
  assert.deepEqual(metrics.recurringLoci, [{ locus: 'design#d3', rounds: [1, 2, 4, 5] }]);
  const verdict = computeVerdict(state(rounds), metrics, base);
  assert.equal(verdict.decision, 'ask');
  assert.equal(verdict.reason, 'recurring-locus');
  assert.match(verdict.message, /design#d3 \(rounds 1, 2, 4, 5\)/);

  // Three rounds is not yet a pattern, and the very next repeat does not ask again.
  assert.equal(computeMetrics(state(rounds.slice(0, 4)), base).recurrenceEscape, false);
  assert.equal(computeMetrics(state([...rounds, [blocker('design#d3')]]), base).recurrenceEscape, false);
  assert.equal(computeMetrics(state([...rounds, [blocker('design#d3')], [blocker('design#d3')]]), base).recurrenceEscape, true);
});

test('livelock: blockers resurface, overlap with the previous round is low, the count does not fall', () => {
  const rounds = [[blocker('a#1'), blocker('a#2')], [blocker('a#3')], [blocker('a#1'), blocker('a#2')]];
  const metrics = computeMetrics(state(rounds), base);
  assert.equal(metrics.pIndex, 1 / 3);
  assert.equal(metrics.jaccard, 0);
  assert.equal(metrics.livelock, true);
  assert.equal(computeVerdict(state(rounds), metrics, base).reason, 'livelock-escape');
});

test('novelty-stall: every recent round blocks a place never flagged before', () => {
  const rounds = [1, 2, 3, 4, 5].map(i => [blocker(`a#${i}`)]);
  const metrics = computeMetrics(state(rounds), base);
  assert.equal(metrics.pIndex, 1);
  assert.equal(metrics.noveltyStall, true);
  assert.equal(computeVerdict(state(rounds), metrics, base).reason, 'novelty-stall-escape');
  assert.equal(computeMetrics(state(rounds.slice(0, 4)), base).noveltyStall, false);

  // A round whose only blocker repeats an earlier place breaks the pattern.
  const repeat = [...rounds.slice(0, 4), [blocker('a#1')]];
  assert.equal(computeMetrics(state(repeat), base).noveltyStall, false);
});

test('yield-stall: the number of findings to apply stops going down', () => {
  const sizes = [5, 3, 3, 4];
  const rounds = sizes.map(size => Array.from({ length: size }, (_, i) => remark(`t#${++serial}-${i}`)));
  const verdict = verdictOf(state(rounds));
  assert.equal(verdict.decision, 'ask');
  assert.equal(verdict.reason, 'yield-stall');
  assert.equal(verdict.defaultOnSilence, 'apply-this-round-then-stop');
  // Still falling: no stall.
  const falling = [5, 4, 3, 2].map(size => Array.from({ length: size }, (_, i) => remark(`t#${++serial}-${i}`)));
  assert.equal(verdictOf(state(falling)).decision, 'fix');
});

test('refix-stall: recent fix phases mostly rewrote earlier fixes', () => {
  const round = (findings, replacedLines, refixLines) => ({ findings, fixSummary: { replacedLines, refixLines, addedLines: replacedLines } });
  // The number of findings falls from round to round, so only the refix guard can fire.
  const remarks = count => Array.from({ length: count }, () => remark(`a#${++serial}`));
  const stalled = state([round(remarks(4), 30, 0), round(remarks(3), 20, 12), round(remarks(2), 20, 15), remarks(1)]);
  const verdict = verdictOf(stalled);
  assert.equal(verdict.decision, 'ask');
  assert.equal(verdict.reason, 'refix-stall');

  const healthy = state([round(remarks(4), 30, 0), round(remarks(3), 20, 12), round(remarks(2), 20, 4), remarks(1)]);
  assert.equal(verdictOf(healthy).decision, 'fix');
  // Nothing left to apply: the plan has converged, whatever the fix phases looked like.
  const done = state([round(remarks(4), 30, 0), round(remarks(3), 20, 12), round(remarks(2), 20, 15), []]);
  assert.equal(verdictOf(done).decision, 'converged');
  // A small fix phase since then: the rewriting has stopped, so the guard does not fire on old rounds.
  const over = state([round(remarks(5), 20, 12), round(remarks(4), 20, 15), round(remarks(3), 5, 0), remarks(2)]);
  assert.equal(verdictOf(over).decision, 'fix');
  // A handful of lines is too small a sample to call a stall.
  const tiny = state([round([remark('a#1')], 4, 4), round([remark('a#2')], 4, 4), [remark('a#3')]]);
  assert.equal(verdictOf(tiny).decision, 'fix');
});

test('the round limit asks instead of looping on', () => {
  const thresholds = { ...base, maxRounds: 3, yieldStallMinRound: 99 };
  const rounds = [[remark('a#1'), remark('a#2')], [remark('a#3')], [remark('a#4')]];
  const verdict = verdictOf(state(rounds), thresholds);
  assert.equal(verdict.decision, 'ask');
  assert.equal(verdict.reason, 'max-rounds');
});

test('the trajectory is reported round by round', () => {
  const metrics = computeMetrics(state([[blocker('a#1'), remark()], [remark()]]), base);
  assert.deepEqual(metrics.trajectory, [
    { round: 1, mustFix: 1, shouldDefer: 1, clarifications: 0 },
    { round: 2, mustFix: 0, shouldDefer: 1, clarifications: 0 },
  ]);
  assert.equal(metrics.trajectoryLabel, 'converging');
});
