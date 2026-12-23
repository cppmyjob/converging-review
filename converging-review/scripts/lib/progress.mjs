// The progress report: what the user needs in order to decide whether to go on. A grid with one
// line per figure and one column per round, and a few lines under it. It is rendered here, not
// by the orchestrator, so that every round shows the same thing in the same shape and nobody
// counts by hand.
//
// Rounds run across and figures run down because the figures have long names and the rounds do
// not: the grid stays narrow however many figures there are, and each line reads as a trend.

import { isClarification, isMustFix, isOpenQuestion, isShouldDefer, isUsersEdit, needsCard } from './findings.mjs';
import { computeMetrics, roundCounts } from './metrics.mjs';

const PENDING = '…'; // the round is still being worked on
const NA = '—'; // does not apply, or was never recorded

/** The lines of the grid, top to bottom. Lines of one group are printed under the group's name. */
export const PROGRESS_ROWS = [
  { key: 'mustFix', group: 'Found', label: 'MUST-FIX' },
  { key: 'shouldDefer', group: 'Found', label: 'SHOULD-DEFER' },
  { key: 'questions', group: 'Found', label: 'Questions' },
  { key: 'repeat', group: 'Found', label: 'in repeat places' },
  { key: 'applied', group: 'Decided', label: 'applied' },
  { key: 'rejected', group: 'Decided', label: 'rejected' },
  { key: 'deferred', group: 'Decided', label: 'deferred' },
  { key: 'sentBack', group: null, label: 'Gate sent back' },
  { key: 'refix', group: null, label: 'Re-edited fix lines' },
  { key: 'planLines', group: null, label: 'Plan lines' },
  { key: 'minutes', group: null, label: 'Minutes' },
];

/** The grid shows the last rounds when a review runs longer than this; the rest is named below it. */
const MAX_ROUNDS_SHOWN = 12;
/** Columns are set three spaces apart, two when the grid would otherwise be wider than this. */
const MAX_WIDTH = 100;

/** Why a guard stopped the loop, in a few words. Keys are the `reason` values of the verdict. */
const GUARDS = {
  'livelock-escape': 'blockers keep resurfacing and their number is not going down',
  'novelty-stall-escape': 'every recent round found a blocker in a place never flagged before',
  'recurring-locus': 'the same place gets findings round after round',
  'refix-stall': 'fix phases mostly rewrite earlier fixes',
  'yield-stall': 'the number of findings has stopped going down',
  'max-rounds': 'the round limit is reached and findings remain',
  'partial-coverage': 'a reviewer produced no usable output',
  'round-1-quiet': 'round 1 found nothing and no claim was checked against an artefact',
};

/** A finding a reviewer raised and the orchestrator kept: it marks its places as flagged. */
const raised = finding => isMustFix(finding) || isShouldDefer(finding) || isClarification(finding);

const plural = (n, noun, many = `${noun}s`) => `${n} ${n === 1 ? noun : many}`;
const fixes = n => plural(n, 'fix', 'fixes');

function minutesBetween(start, end) {
  const from = Date.parse(start);
  const to = Date.parse(end);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return NA;
  const minutes = (to - from) / 60000;
  return minutes < 1 ? '<1' : String(Math.round(minutes));
}

/** When a round was closed. Rounds recorded before `closedAt` existed fall back to the last gate run. */
function closedAt(round) {
  if (round.closedAt) return round.closedAt;
  const history = (round.gate && round.gate.history) || [];
  if (history.length > 0) return history[history.length - 1].at;
  return round.recordedAt || null;
}

function roundFigures(state, round, isLast, repeat, thresholds) {
  const counts = roundCounts(round, thresholds);
  const found = { round: round.n, mustFix: counts.mustFix, shouldDefer: counts.shouldDefer, questions: counts.clarifications, repeat };
  const rest = value => ({ applied: value, rejected: value, deferred: value, sentBack: value, refix: value });
  if (round.legacy) return { ...found, ...rest(NA), planLines: NA, minutes: NA };
  if (isLast && !round.closed) return { ...found, ...rest(PENDING), planLines: round.planLines ?? NA, minutes: PENDING };

  // Findings, not cards: the column then adds up — found = applied + rejected + deferred + open.
  const cards = state.fixes.filter(fix => fix.round === round.n);
  const findingsOn = disposition => cards.filter(card => card.disposition === disposition).reduce((sum, card) => sum + card.findings.length, 0);
  const history = (round.gate && round.gate.history) || [];
  const failed = new Set(history.flatMap(run => (run.failed || []).map(entry => entry.card)));
  const collateral = new Set(history.flatMap(run => (run.collateral || []).map(entry => `${entry.locus}|${entry.issue}`)));
  return {
    ...found,
    applied: findingsOn('applied'),
    rejected: findingsOn('rejected'),
    deferred: findingsOn('deferred'),
    sentBack: failed.size + collateral.size,
    refix: round.fixSummary ? round.fixSummary.refixLines : round.closed ? 0 : NA,
    planLines: round.planLines ?? NA,
    minutes: round.closed ? minutesBetween(round.startedAt, closedAt(round)) : NA,
  };
}

/** Things that still wait for the user, across all rounds. */
function openItems(state, thresholds) {
  const items = [];
  const ids = cards => cards.map(card => card.id).join(', ');

  const questions = state.fixes.filter(isOpenQuestion);
  if (questions.length > 0) items.push(`${plural(questions.length, 'question')} to you (${ids(questions)})`);

  const failed = state.fixes.filter(fix => fix.status === 'failed');
  if (failed.length > 0) items.push(`${fixes(failed.length)} failed the gate and ${failed.length === 1 ? 'is' : 'are'} not repaired yet (${ids(failed)})`);

  const atRisk = state.fixes.filter(fix => fix.disposition === 'applied' && fix.userDecision && !isUsersEdit(fix));
  if (atRisk.length > 0) items.push(`${fixes(atRisk.length)} kept at risk by your decision (${ids(atRisk)})`);

  // Fixes the last round closed without a verifier's check; a later round has looked at them by then.
  const lastRound = state.rounds[state.rounds.length - 1];
  const unchecked = lastRound && !state.pending ? state.fixes.filter(fix => fix.unverified && fix.round === lastRound.n) : [];
  const unverified = unchecked.filter(fix => !isUsersEdit(fix));
  if (unverified.length > 0) items.push(`${fixes(unverified.length)} changed after the gate ran and not checked again (${ids(unverified)})`);
  const own = unchecked.filter(isUsersEdit);
  if (own.length > 0) items.push(`${plural(own.length, 'edit')} of yours nobody has checked yet (${ids(own)})`);

  // Findings a round left behind when the next one was started with --force.
  const left = [];
  state.rounds.forEach((round, i) => {
    if (round.legacy || (i === state.rounds.length - 1 && !round.closed)) return;
    const carded = new Set(state.fixes.filter(fix => fix.round === round.n).flatMap(fix => fix.findings));
    const undecided = (round.findings || []).filter(finding => needsCard(finding, thresholds) && !carded.has(finding.uid)).length;
    if (undecided > 0) left.push(`${undecided} in round ${round.n}`);
  });
  if (left.length > 0) items.push(`findings left without a decision: ${left.join(', ')}`);

  const last = state.rounds[state.rounds.length - 1];
  if (last && (last.quarantined || []).length > 0) items.push(`round ${last.n} ran without reviewer(s): ${last.quarantined.join(', ')}`);
  return items;
}

/** Places flagged in two or more rounds, most rounds first. */
function mostFlagged(state, limit = 3) {
  const places = new Map();
  state.rounds.forEach(round => {
    for (const finding of (round.findings || []).filter(raised)) {
      for (const locus of finding.locus || []) {
        if (!places.has(locus)) places.set(locus, { locus, rounds: new Set(), findings: 0 });
        const entry = places.get(locus);
        entry.rounds.add(round.n);
        entry.findings++;
      }
    }
  });
  const repeated = [...places.values()].filter(entry => entry.rounds.size >= 2);
  repeated.sort((p, q) => q.rounds.size - p.rounds.size || q.findings - p.findings);
  return {
    shown: repeated.slice(0, limit).map(entry => ({ locus: entry.locus, rounds: [...entry.rounds].sort((p, q) => p - q) })),
    more: Math.max(0, repeated.length - limit),
  };
}

/** One sentence that restates what the scripts already decided; it adds no rule of its own. */
function advice(state, thresholds) {
  if (state.pending) return `wait — the reviewers of round ${state.pending.n} are at work.`;
  const last = state.rounds[state.rounds.length - 1];
  if (!last) return null;
  const counts = roundCounts(last, thresholds);
  const openQuestions = state.fixes.filter(isOpenQuestion).length;
  const decision = last.verdict ? last.verdict.decision : null;
  const ready = 'stop — the plan is ready: nothing is left to apply.';

  if (!last.closed) {
    if (last.legacy) return `continue — run the next round; round ${last.n} was imported from the previous version of the skill.`;
    if (decision === 'ask') return `stop and decide — ${GUARDS[last.verdict.reason] || last.verdict.reason}.`;
    const failed = state.fixes.filter(fix => fix.round === last.n && fix.status === 'failed');
    if (failed.length > 0) {
      const history = (last.gate && last.gate.history) || [];
      const timesFailed = card => history.filter(run => (run.failed || []).some(entry => entry.card === card.id)).length;
      const twice = failed.filter(card => timesFailed(card) >= 2).length;
      if (twice > 0) return `rule on the ${fixes(twice)} that failed the gate twice: restore the text, keep it at risk, or stop.`;
      return `repair the ${fixes(failed.length)} the gate failed and record the repair, then close the round.`;
    }
    const todo = counts.actionable + counts.clarifications;
    if (todo === 0 && openQuestions > 0) return `answer the ${plural(openQuestions, 'open question')}; the review cannot finish while ${openQuestions === 1 ? 'it is' : 'they are'} open.`;
    if (todo === 0) return `close round ${last.n} with the fix gate, then run round ${last.n + 1}: the plan was edited while the reviewers were reading it.`;
    if (last.finalRound) return `apply the ${plural(todo, 'finding')} of round ${last.n}, then stop — no blocker is left.`;
    if (counts.mustFix > thresholds.replanMustFixThreshold) {
      return `consider re-planning to a smaller scope — ${counts.mustFix} blockers in one round (more than ${thresholds.replanMustFixThreshold}).`;
    }
    return `continue — deal with the ${plural(todo, 'finding')} of round ${last.n}, then run the next round.`;
  }

  if (openQuestions > 0) return `answer the ${plural(openQuestions, 'open question')}; the review cannot finish while ${openQuestions === 1 ? 'it is' : 'they are'} open.`;
  const unverified = state.fixes.filter(fix => fix.unverified && fix.round === last.n).length;
  if (unverified > 0) return `continue — run round ${last.n + 1}: it checks the ${fixes(unverified)} the gate did not verify.`;
  const applied = last.fixSummary ? last.fixSummary.applied : 0;
  const missing = last.partialAccepted ? [] : last.quarantined || [];
  if (missing.length > 0 && (last.finalRound || applied === 0)) return `continue — run round ${last.n + 1}: ${missing.join(', ')} gave no usable output in round ${last.n}.`;
  if (decision === 'converged' || last.finalRound || applied === 0) return ready;
  return `continue — the fixes of round ${last.n} passed the gate; run round ${last.n + 1} to check the changed text.`;
}

/** The report as data. */
export function progressData(state, thresholds) {
  const rounds = [];
  const flaggedBefore = new Set();
  state.rounds.forEach((round, i) => {
    const flagged = (round.findings || []).filter(raised);
    const repeat = i === 0 ? NA : flagged.filter(finding => (finding.locus || []).some(locus => flaggedBefore.has(locus))).length;
    for (const finding of flagged) for (const locus of finding.locus || []) flaggedBefore.add(locus);
    rounds.push(roundFigures(state, round, i === state.rounds.length - 1, repeat, thresholds));
  });
  if (state.pending) {
    const open = Object.fromEntries(PROGRESS_ROWS.map(row => [row.key, PENDING]));
    rounds.push({ ...open, round: state.pending.n, planLines: state.pending.planLines ?? NA });
  }

  const last = state.rounds[state.rounds.length - 1];
  const headline = [`**${state.planId}**`];
  if (state.pending) headline.push(`round ${state.pending.n} in review`);
  else if (last) headline.push(`round ${last.n}`);
  headline.push(`limit ${thresholds.maxRounds}`);
  if (last) {
    headline.push(`trend: ${computeMetrics(state, thresholds).trajectoryLabel}`);
    if (!last.closed && last.verdict && last.verdict.decision === 'ask') headline.push(`guard fired: ${last.verdict.reason}`);
  }

  return {
    headline: headline.join(' · '),
    rounds,
    open: openItems(state, thresholds),
    mostFlagged: mostFlagged(state),
    advice: advice(state, thresholds),
  };
}

/**
 * The grid as lines of fixed-width text: figures down, rounds across, numbers right-aligned.
 * It goes into a code block, so it looks the same in a terminal, in a file and in a diff.
 */
export function progressGrid(rounds) {
  const headers = rounds.map(entry => `R${entry.round}`);
  const cells = PROGRESS_ROWS.map(row => rounds.map(entry => String(entry[row.key])));
  const labels = PROGRESS_ROWS.map(row => (row.group ? `  ${row.label}` : row.label));
  const labelWidth = Math.max(...labels.map(label => label.length));
  const cellWidth = Math.max(...headers.map(header => header.length), ...cells.flat().map(cell => cell.length));
  const gap = labelWidth + rounds.length * (cellWidth + 3) > MAX_WIDTH ? 2 : 3;
  const line = (label, values) => (label.padEnd(labelWidth) + values.map(value => ' '.repeat(gap) + value.padStart(cellWidth)).join('')).trimEnd();

  const out = [line('', headers)];
  let group = null;
  PROGRESS_ROWS.forEach((row, i) => {
    if (row.group && row.group !== group) out.push(row.group);
    group = row.group;
    out.push(line(labels[i], cells[i]));
  });
  return out;
}

/** The report as markdown, to be shown to the user as it is. */
export function progressMarkdown(state, thresholds) {
  if (state.rounds.length === 0 && !state.pending) return `**${state.planId}** · no round has been started yet.\n`;
  const data = progressData(state, thresholds);
  const shown = data.rounds.slice(-MAX_ROUNDS_SHOWN);
  const out = [data.headline, '', '```text', ...progressGrid(shown), '```'];

  const lines = [];
  if (shown.length < data.rounds.length) {
    const hidden = data.rounds.length - shown.length;
    lines.push(`- **Not shown:** round${hidden === 1 ? ' 1' : `s 1–${data.rounds[hidden - 1].round}`} (the grid holds the last ${MAX_ROUNDS_SHOWN} rounds; \`state.mjs show\` has all of them)`);
  }
  if (data.open.length > 0) lines.push(`- **Open:** ${data.open.join(' · ')}`);
  if (data.mostFlagged.shown.length > 0) {
    const places = data.mostFlagged.shown.map(entry => `\`${entry.locus}\` (rounds ${entry.rounds.join(', ')})`);
    lines.push(`- **Most flagged places:** ${places.join(' · ')}${data.mostFlagged.more > 0 ? ` · and ${data.mostFlagged.more} more` : ''}`);
  }
  if (data.advice) lines.push(`- **Advice:** ${data.advice}`);
  if (lines.length > 0) out.push('', ...lines);
  return out.join('\n') + '\n';
}
