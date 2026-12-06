// Convergence metrics and the verdict decision tree.
//
// Keys are (locus id, triggered test). Locus ids are stable across rounds, so a place that is
// flagged again produces the same key again; that is what P-index, Jaccard and the recurrence
// guard measure.

import { findingKeys, isActionable, isClarification, isHigh, isMustFix, isShouldDefer } from './findings.mjs';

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

  // Recurrence: the same place carried a blocker in several different rounds.
  const blockedRounds = new Map();
  rounds.forEach((r, i) => {
    for (const finding of (r.findings || []).filter(isMustFix)) {
      for (const locus of finding.locus || []) {
        if (!blockedRounds.has(locus)) blockedRounds.set(locus, new Set());
        blockedRounds.get(locus).add(i + 1);
      }
    }
  });
  const recurringLoci = [...blockedRounds.entries()]
    .filter(([, set]) => set.size >= thresholds.recurrenceThreshold)
    .map(([locus, set]) => ({ locus, rounds: [...set].sort((p, q) => p - q) }));
  // Ask again only every second repeat, so one stubborn place does not interrupt every round.
  const recurrenceEscape = recurringLoci.some(
    entry => entry.rounds.includes(round) && (entry.rounds.length - thresholds.recurrenceThreshold) % 2 === 0
  );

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
  let refixStall = false;
  if (fixed.length >= thresholds.refixStallRounds) {
    refixStall = fixed
      .slice(-thresholds.refixStallRounds)
      .every(r => r.fixSummary.refixLines / r.fixSummary.replacedLines >= thresholds.refixStallRatio);
  }

  // Cap-overflow spike: truncation hides enough blockers to fake a clean round.
  const inBucketMustFix = (last.findings || []).filter(f => isMustFix(f) && !f.isCapOverflow).length;
  const overflowByAgent = {};
  for (const finding of last.findings || []) {
    if (finding.isCapOverflow) overflowByAgent[finding.agent] = (overflowByAgent[finding.agent] || 0) + 1;
  }
  const capOverflowSpike =
    inBucketMustFix === 0 && Object.values(overflowByAgent).some(count => count >= thresholds.capOverflowMustFixThreshold);

  // Trans-round escalation: share of HIGH among MUST-FIX strictly increasing.
  let transRoundEscalation = false;
  if (round >= thresholds.transRoundEscalationMinRounds) {
    const ratios = rounds.slice(-thresholds.transRoundEscalationMinRounds).map(r => {
      const mustFix = (r.findings || []).filter(f => f.bucket === 'MUST-FIX');
      return mustFix.length === 0 ? 0 : mustFix.filter(isHigh).length / mustFix.length;
    });
    transRoundEscalation = ratios.every((value, i) => i === 0 || value > ratios[i - 1]);
  }

  // Confidence-collapse: several quiet rounds in a row on a plan that has been changed.
  let confidenceCollapse = false;
  if (round >= thresholds.confidenceCollapseRounds && state.fixes.some(fix => fix.disposition === 'applied')) {
    confidenceCollapse = counts.slice(-thresholds.confidenceCollapseRounds).every(c => c.mustFix === 0);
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
    recurrenceEscape,
    yieldStall,
    refixStall,
    capOverflowSpike,
    transRoundEscalation,
    confidenceCollapse,
    antiOverconfidenceWarning,
    trajectoryLabel,
  };
}

const ESCAPE_OPTIONS = {
  'livelock-escape': ['scope-reduce-to-MVP', 'change-approach', 'continue-fixing-at-risk'],
  'novelty-stall-escape': ['scope-reduce-to-MVP', 'change-approach', 'stop-and-keep-backlog', 'continue-one-more-round-at-risk'],
  'recurring-locus': ['decide-this-place-myself', 'continue-fixing', 'stop-here'],
  'refix-stall': ['stop-here-apply-nothing-more', 'continue-one-more-round', 'change-approach'],
  'yield-stall': ['apply-this-round-then-stop', 'continue-one-more-round', 'stop-without-applying'],
  'max-rounds': ['apply-this-round-then-stop', 'continue-one-more-round', 'stop-without-applying'],
  'cap-overflow-clarification': ['manual-sanity-check', 'scope-reduce-to-MVP', 'proceed-anyway'],
  'partial-coverage': ['re-run-the-missing-reviewers', 'accept-partial-coverage'],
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
  const openQuestions = state.fixes.filter(fix => fix.disposition === 'needs-user' && !fix.answered && !fix.userDecision).length;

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
    const places = metrics.recurringLoci.filter(entry => entry.rounds.includes(round)).map(entry => `${entry.locus} (rounds ${entry.rounds.join(', ')})`);
    verdict = ask('recurring-locus', `The same place keeps getting a blocker: ${places.join('; ')}. Patching it again is unlikely to settle it; it needs a decision.`, 'halt');
  } else if (metrics.refixStall) {
    verdict = ask('refix-stall', `Refix-stall: in the last ${thresholds.refixStallRounds} fix phases at least ${Math.round(thresholds.refixStallRatio * 100)}% of the rewritten lines were lines written by earlier fix phases.`, 'halt');
  } else if (metrics.yieldStall) {
    verdict = ask('yield-stall', `Yield-stall: the number of findings to apply has not gone down over the last ${thresholds.yieldStallWindow} rounds.`, 'apply-this-round-then-stop');
  } else if (round >= thresholds.maxRounds && (counts.actionable > 0 || counts.clarifications > 0)) {
    verdict = ask('max-rounds', `Round ${round} reached the limit of ${thresholds.maxRounds} rounds and there are still findings.`, 'apply-this-round-then-stop');
  } else if (metrics.capOverflowSpike) {
    verdict = ask('cap-overflow-clarification', `Cap-overflow of ${thresholds.capOverflowMustFixThreshold} or more for one reviewer while the visible MUST-FIX bucket is empty: the clean look may be hiding work.`, 'manual-sanity-check');
  } else if (counts.actionable === 0 && counts.clarifications === 0) {
    const av = (last.counters || {}).av || {};
    if (quarantined.length > 0) {
      verdict = ask('partial-coverage', `No findings, but reviewer(s) ${quarantined.join(', ')} produced no usable output this round.`, 're-run-the-missing-reviewers');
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
  if (metrics.confidenceCollapse) notes.push(`no blocker for ${thresholds.confidenceCollapseRounds} rounds in a row on a plan that was changed: a manual sanity check is cheap insurance`);
  if (metrics.transRoundEscalation) notes.push('the share of HIGH among MUST-FIX has been rising: re-check the HIGH classifications');
  if (metrics.antiOverconfidenceWarning) notes.push('4 or more findings with at least 60% HIGH: re-test the HIGH ones');
  if (quarantined.length > 0 && verdict.reason !== 'partial-coverage') notes.push(`partial coverage: no usable output from ${quarantined.join(', ')}`);
  if (notes.length > 0) verdict.notes = notes;
  verdict.trajectoryLabel = metrics.trajectoryLabel;
  return verdict;
}
