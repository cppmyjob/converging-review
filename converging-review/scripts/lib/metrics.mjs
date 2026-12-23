// Convergence metrics and the verdict decision tree.
//
// Keys are (locus id, triggered test). Locus ids are stable across rounds, so a place that is
// flagged again produces the same key again; that is what P-index, Jaccard and the recurrence
// guard measure.

import { findingKeys, isActionable, isClarification, isHigh, isMustFix, isOpenQuestion, isShouldDefer, needsCard } from './findings.mjs';

function highKeys(round) {
  const keys = new Set();
  for (const finding of round.findings || []) {
    if (isHigh(finding)) for (const key of findingKeys(finding)) keys.add(key);
  }
  return keys;
}

export function roundCounts(round, thresholds) {
  const findings = round.findings || [];
  return {
    mustFix: findings.filter(isMustFix).length,
    shouldDefer: findings.filter(isShouldDefer).length,
    clarifications: findings.filter(isClarification).length,
    actionable: findings.filter(finding => isActionable(finding, thresholds)).length,
    rejectedRelitigation: findings.filter(finding => finding.bucket === 'REJECTED-RELITIGATION').length,
    autoRejected: findings.filter(finding => finding.bucket === 'AUTO-REJECT').length,
  };
}

export function computeMetrics(state, thresholds) {
  const rounds = state.rounds;
  const round = rounds.length;
  if (round === 0) return { round: 0 };

  const last = rounds[round - 1];
  const prev = round >= 2 ? rounds[round - 2] : null;
  const counts = rounds.map(r => roundCounts(r, thresholds));
  const current = counts[round - 1];
  const keySets = rounds.map(highKeys);

  // Jaccard overlap of HIGH keys with the previous round.
  let jaccard = null;
  if (prev) {
    const a = keySets[round - 1];
    const b = keySets[round - 2];
    const union = new Set([...a, ...b]);
    const inter = [...a].filter(key => b.has(key)).length;
    jaccard = union.size === 0 ? 0 : inter / union.size;
  }

  // P-index: share of HIGH keys that showed up in exactly one round (fixed and never resurfaced).
  let pIndex = null;
  if (round >= 2) {
    const seen = new Map();
    keySets.forEach(keys => keys.forEach(key => seen.set(key, (seen.get(key) || 0) + 1)));
    const persisted = [...seen.values()].filter(times => times === 1).length;
    pIndex = seen.size === 0 ? 1 : persisted / seen.size;
  }

  // Livelock: low persistence AND low overlap AND the blocker count is not going down.
  let livelock = false;
  if (round >= 2 && pIndex !== null && jaccard !== null) {
    const notDecreasing = current.mustFix >= counts[round - 2].mustFix;
    livelock = pIndex < thresholds.livelockPIndexMax && jaccard < thresholds.livelockJaccardMax && notDecreasing;
  }

  // Novelty-stall: each of the last N rounds produced a HIGH key never seen in any earlier round.
  let noveltyStall = false;
  if (round >= thresholds.noveltyStallMinRound && round >= thresholds.noveltyStallWindow) {
    noveltyStall = true;
    for (let i = round - thresholds.noveltyStallWindow; i < round; i++) {
      const earlier = new Set();
      for (let j = 0; j < i; j++) keySets[j].forEach(key => earlier.add(key));
      if (![...keySets[i]].some(key => !earlier.has(key))) noveltyStall = false;
    }
  }

  // Recurrence: the same place got findings in several different rounds. Not only blockers: the loop runs on every
  // finding that gets applied, and the third patch in a row to one text has already been a rewrite (patchChainMax).
  const flaggedRounds = new Map();
  const mainRounds = new Map(); // the rounds with a finding about the place, that is, one that names it first
  rounds.forEach((r, i) => {
    for (const finding of (r.findings || []).filter(entry => isActionable(entry, thresholds))) {
      (finding.locus || []).forEach((locus, position) => {
        for (const map of position === 0 ? [flaggedRounds, mainRounds] : [flaggedRounds]) {
          if (!map.has(locus)) map.set(locus, new Set());
          map.get(locus).add(i + 1);
        }
      });
    }
  });
  const recurringLoci = [...flaggedRounds.entries()]
    .filter(([, set]) => set.size >= thresholds.recurrenceThreshold)
    .map(([locus, set]) => ({ locus, rounds: [...set].sort((p, q) => p - q) }));
  // Ask when a finding of this round is about such a place. One that only mentions it says nothing about whether the
  // place is settled, and broad sections such as "What Changes" are mentioned all the time.
  // Ask again only every second time, so one stubborn place does not interrupt every round.
  const unsettledLoci = recurringLoci.filter(({ locus, rounds: named }) => {
    const reasons = named.slice(thresholds.recurrenceThreshold - 1).filter(n => mainRounds.get(locus)?.has(n));
    return reasons[reasons.length - 1] === round && reasons.length % 2 === 1;
  });

  // Yield-stall: the number of findings to apply has stopped going down.
  let yieldStall = false;
  if (round >= thresholds.yieldStallMinRound && round >= thresholds.yieldStallWindow && current.actionable > 0) {
    yieldStall = true;
    for (let i = round - thresholds.yieldStallWindow + 1; i < round; i++) {
      if (counts[i].actionable < counts[i - 1].actionable) yieldStall = false;
    }
  }

  // Refix-stall: most of what recent fix phases rewrote was text written by earlier fix phases.
  const fixed = rounds.filter(r => r.fixSummary && r.fixSummary.replacedLines >= thresholds.refixStallMinLines);
  // The latest of them must be the one just before this review round: a small fix phase since then means it stopped.
  let refixStall = false;
  if (fixed.length >= thresholds.refixStallRounds && fixed[fixed.length - 1].n >= last.n - 1) {
    refixStall = fixed
      .slice(-thresholds.refixStallRounds)
      .every(r => r.fixSummary.refixLines / r.fixSummary.replacedLines >= thresholds.refixStallRatio);
  }

  // Anti-overconfidence: many findings, most of them HIGH.
  const lastFindings = (last.findings || []).filter(f => f.bucket !== 'AUTO-REJECT');
  const antiOverconfidenceWarning =
    lastFindings.length >= 4 && lastFindings.filter(isHigh).length / lastFindings.length >= thresholds.antiOverconfidencePctHigh;

  // Trajectory label over the count that decides when the loop stops.
  const series = counts.map(c => (thresholds.stopRule === 'no-blockers' ? c.mustFix : c.actionable));
  let trajectoryLabel;
  if (livelock) trajectoryLabel = 'diverging (livelock)';
  else if (noveltyStall) trajectoryLabel = 'productively non-converging (novelty-stall)';
  else if (round < 2) trajectoryLabel = 'N/A (round 1)';
  else if (series.every((value, i) => i === 0 || value <= series[i - 1]) && series[round - 1] < series[0]) {
    trajectoryLabel = 'converging';
  } else trajectoryLabel = 'oscillating';

  return {
    round,
    counts: current,
    trajectory: counts.map((c, i) => ({ round: i + 1, mustFix: c.mustFix, shouldDefer: c.shouldDefer, clarifications: c.clarifications })),
    jaccard,
    pIndex,
    livelock,
    noveltyStall,
    recurringLoci,
    unsettledLoci,
    recurrenceEscape: unsettledLoci.length > 0,
    yieldStall,
    refixStall,
    antiOverconfidenceWarning,
    trajectoryLabel,
  };
}

const ESCAPE_OPTIONS = {
  'livelock-escape': ['scope-reduce-to-MVP', 'change-approach', 'continue-fixing-at-risk'],
  'novelty-stall-escape': ['scope-reduce-to-MVP', 'change-approach', 'stop-and-keep-backlog', 'continue-one-more-round-at-risk'],
  'recurring-locus': ['decide-this-place-myself', 'continue-fixing', 'stop-here'],
  'refix-stall': ['stop-here-apply-nothing-more', 'apply-this-round-then-stop', 'continue-one-more-round', 'change-approach'],
  'yield-stall': ['apply-this-round-then-stop', 'continue-one-more-round', 'stop-without-applying'],
  'max-rounds': ['apply-this-round-then-stop', 'continue-one-more-round', 'stop-without-applying'],
  'partial-coverage': ['run-another-round', 'accept-partial-coverage'],
  'round-1-quiet': ['confirm-plan-is-trivial', 'request-deeper-artefact-pass'],
};

/**
 * Decide what happens after a recorded round. First match wins.
 *   ask       - a guard fired; the user chooses (options and the default on silence are given)
 *   fix       - there are findings to deal with: run the fix phase, then the next round
 *   converged - nothing left to apply, nothing open
 */
export function computeVerdict(state, metrics, thresholds) {
  const last = state.rounds[state.rounds.length - 1];
  const { counts, round } = metrics;
  const quarantined = last.quarantined || [];
  const openQuestions = state.fixes.filter(isOpenQuestion).length;

  const ask = (decision, message, defaultOnSilence) => ({
    decision: 'ask',
    reason: decision,
    message,
    requiresUserChoice: true,
    options: ESCAPE_OPTIONS[decision],
    defaultOnSilence,
  });

  let verdict;
  if (metrics.livelock && round >= 3 && counts.mustFix >= 1) {
    verdict = ask('livelock-escape', 'Livelock: blockers keep resurfacing, overlap with the previous round is low, and the blocker count is not going down.', 'halt');
  } else if (metrics.noveltyStall) {
    verdict = ask('novelty-stall-escape', `Novelty-stall: each of the last ${thresholds.noveltyStallWindow} rounds produced a blocker at a place never flagged before.`, 'halt');
  } else if (metrics.recurrenceEscape) {
    const places = metrics.unsettledLoci.map(entry => `${entry.locus} (rounds ${entry.rounds.join(', ')})`);
    verdict = ask('recurring-locus', `The same place gets findings round after round: ${places.join('; ')}. Patching it again is unlikely to settle it; it needs a decision.`, 'halt');
  } else if (metrics.refixStall && counts.actionable + counts.clarifications > 0) {
    verdict = ask('refix-stall', `Refix-stall: in the last ${thresholds.refixStallRounds} fix phases at least ${Math.round(thresholds.refixStallRatio * 100)}% of the rewritten lines were lines written by earlier fix phases.`, 'halt');
  } else if (metrics.yieldStall) {
    verdict = ask('yield-stall', `Yield-stall: the number of findings to apply has not gone down over the last ${thresholds.yieldStallWindow} rounds.`, 'apply-this-round-then-stop');
  } else if (round >= thresholds.maxRounds && (counts.actionable > 0 || counts.clarifications > 0)) {
    verdict = ask('max-rounds', `Round ${round} reached the limit of ${thresholds.maxRounds} rounds and there are still findings.`, 'apply-this-round-then-stop');
  } else if (counts.actionable === 0 && counts.clarifications === 0) {
    const av = (last.counters || {}).av || {};
    if (quarantined.length > 0) {
      // A reviewer lost twice in a row will not come back by itself: do not pay for round after round in the user's absence.
      const before = state.rounds[state.rounds.length - 2];
      const again = Boolean(before) && quarantined.some(agent => (before.quarantined || []).includes(agent));
      verdict = ask('partial-coverage', `No findings, but reviewer(s) ${quarantined.join(', ')} produced no usable output this round${again ? ', nor in the round before' : ''}.`, again ? 'halt' : 'run-another-round');
    } else if (openQuestions > 0) {
      verdict = { decision: 'fix', message: `No new findings, but ${openQuestions} question(s) to the user are still open.`, requiresUserChoice: false };
    } else if (round === 1 && !(Number(av.claims_checked) > 0)) {
      verdict = ask('round-1-quiet', 'Round 1 found nothing and the Artefact Verifier reported no checked claims: confirm the plan is trivial or ask for a deeper artefact pass.', 'hold-and-confirm');
    } else {
      verdict = { decision: 'converged', message: `Converged at round ${round}: nothing left to apply, no open questions, full reviewer coverage.`, requiresUserChoice: false };
    }
  } else if (thresholds.stopRule === 'no-blockers' && counts.mustFix === 0 && counts.clarifications === 0) {
    verdict = { decision: 'fix', finalRound: true, message: `No blockers in round ${round}. Apply the ${counts.shouldDefer} SHOULD-DEFER finding(s) through the fix phase and the fix gate, then stop.`, requiresUserChoice: false };
  } else {
    const parts = [`${counts.mustFix} MUST-FIX`, `${counts.shouldDefer} SHOULD-DEFER`, `${counts.clarifications} clarification(s)`];
    verdict = { decision: 'fix', message: `Round ${round}: ${parts.join(', ')}. Run the fix phase, then the next round.`, requiresUserChoice: false };
    if (counts.mustFix > thresholds.replanMustFixThreshold) {
      verdict.replanAdvised = true;
      verdict.message += ` More than ${thresholds.replanMustFixThreshold} blockers in one round: consider re-planning to a smaller scope instead of patching.`;
    }
  }

  const notes = [];
  if (metrics.antiOverconfidenceWarning) notes.push('4 or more findings with at least 60% HIGH: re-test the HIGH ones');
  if (quarantined.length > 0 && verdict.reason !== 'partial-coverage') notes.push(`partial coverage: no usable output from ${quarantined.join(', ')}`);
  const carded = new Set(state.fixes.flatMap(fix => fix.findings || []));
  const undecided = state.rounds.slice(0, -1).filter(r => !r.legacy).flatMap(r => r.findings || []).filter(finding => needsCard(finding, thresholds) && !carded.has(finding.uid)).length;
  if (undecided > 0) notes.push(`${undecided} finding(s) of earlier rounds never got a decision, and the reviewers of this round were not told about them: tell the user before you call the plan ready`);
  if (notes.length > 0) verdict.notes = notes;
  verdict.trajectoryLabel = metrics.trajectoryLabel;
  return verdict;
}
