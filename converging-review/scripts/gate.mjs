#!/usr/bin/env node
// The fix gate: check the fixes of a round before any reviewer sees them.
//
// Usage:
//   node gate.mjs begin <plan-id>    deterministic checks on the diff + context for the verifier
//        [--accept-partial-coverage]  the user accepts this round without the reviewers that gave no output
//   node gate.mjs record <plan-id>   record the verifier's verdicts and say what happens next
//
// The verifier runs `gateMaxIterations` times per round at most (once by default). A fix it fails
// is repaired; with no run left the repair is closed unverified and the reviewers of the next
// round are pointed at it. A fix that fails twice goes to the user.
//
// `begin` compares the plan as the reviewers saw it with the plan as it is now and reports:
//   blocking  findings without a card, edits no card accounts for, cards that changed nothing,
//             re-edits of text written by an earlier fix without "amends" or "reopens"
//   advisory  fixes over the line budget, review history written into the plan,
//             the same term still present elsewhere
// With no blocking flag it writes the context for the cr-fix-verifier agent.

import { existsSync, readFileSync } from 'node:fs';
import { describeChange, renderHunk } from './lib/changes.mjs';
import { gateContext } from './lib/context.mjs';
import { provenance } from './lib/diff.mjs';
import { GATE_MARKER, extractMarkedJson, isOpenQuestion, isUsersEdit, needsCard, patchChain } from './lib/findings.mjs';
import { assemble, buildIndex, currentSources, currentText, loadSnapshot, saveSnapshot } from './lib/plan.mjs';
import { progressMarkdown } from './lib/progress.mjs';
import { agentType, lastRound, paths, requireState, resolveProjectRoot, resolveStateRoot, saveState } from './lib/store.mjs';
import { CliError, loadThresholds, parseArgs, runCli, upper, writeFileAtomic } from './lib/util.mjs';

const HELP = `Usage:
  node gate.mjs begin <plan-id> [--accept-partial-coverage]
                                   check the fixes of the round, write the verifier's context
  node gate.mjs record <plan-id>   record the verifier's verdicts`;

const HISTORY_PROSE =
  /\b(previous|earlier|prior|former)\s+(revision|round|version|draft)\b|\b(v\d+|round\s+\d+)\s+(said|claimed|stated|told|found|replaced|removed|introduced)\b|\bconverging-review round\b/i;

/** For each line of the reviewed copy: the round in whose copy it first appeared. */
function originRounds(root, planId, round) {
  const chain = [];
  let first = round;
  for (let n = round; n >= 1; n--) {
    const text = paths.plan(root, planId, n);
    const meta = paths.planMeta(root, planId, n);
    if (!existsSync(text) || !existsSync(meta)) break;
    chain.unshift(loadSnapshot(text, meta).lines);
    first = n;
  }
  const relative = provenance(chain);
  // Lines of the oldest stored copy count as original text.
  return Array.from(relative, value => (value === 1 ? 1 : first + value - 1));
}

function closeRound(state, round, stats, iterations, thresholds) {
  const cards = state.fixes.filter(fix => fix.round === round.n);
  const count = disposition => cards.filter(card => card.disposition === disposition).length;
  // The user's word settles the user's own edit, but nobody has checked it: the next round looks at it first.
  for (const card of cards) if (isUsersEdit(card) && !card.unverified) card.unverified = { afterRun: iterations, objection: null };
  round.fixSummary = {
    applied: count('applied'),
    rejected: count('rejected'),
    deferred: count('deferred'),
    // Of every round, not only this one: the review does not converge while any question is open.
    openQuestions: state.fixes.filter(isOpenQuestion).length,
    addedLines: stats.addedLines,
    replacedLines: stats.replacedLines,
    refixLines: stats.refixLines,
    hunks: stats.hunks,
    gateIterations: iterations,
    unverified: cards.filter(card => card.unverified).length,
  };
  round.closed = true;
  round.closedAt = new Date().toISOString();
  const summary = round.fixSummary;
  // The round is over: the user sees where the review stands before anything else happens.
  const progress = progressMarkdown(state, thresholds);
  if (summary.openQuestions > 0) {
    const onSilence = summary.applied > 0
      ? `If the user does not answer, go on all the same, the answer can be recorded later: node begin.mjs --id ${state.planId}`
      : 'If the user does not answer, stop and say which question the review waits for: this round applied nothing, so another one would read the same plan.';
    return { next: 'ask-user', progress, message: `${summary.openQuestions} question(s) to the user are still open. Ask them, record the answers with fix.mjs update, apply what follows from them, and run the gate again. ${onSilence}` };
  }
  if (summary.unverified > 0) {
    // Text nobody has checked must not be the last word: one more round looks at it.
    const ids = own => cards.filter(card => card.unverified && isUsersEdit(card) === own).map(card => card.id);
    const parts = [];
    if (ids(false).length > 0) parts.push(`${ids(false).join(', ')} ${ids(false).length === 1 ? 'was' : 'were'} changed after the fix verifier ran and not checked again`);
    if (ids(true).length > 0) parts.push(`${ids(true).join(', ')}: the user's own edit, which the fix verifier does not check`);
    return {
      next: 'next-round',
      progress,
      message: `The round is closed. ${parts.join('; ')}; the reviewers of the next round are told to look there first. Start the next round: node begin.mjs --id ${state.planId}`,
    };
  }
  const missing = round.partialAccepted ? [] : round.quarantined || [];
  if (missing.length > 0 && (round.finalRound || summary.applied === 0)) {
    return {
      next: 'next-round',
      progress,
      message: `Nothing is left to apply, but ${missing.join(', ')} gave no usable output in this round, so not every reviewer has seen the plan. Start the next round: node begin.mjs --id ${state.planId}. If the user accepts the review without ${missing.join(', ')}: node gate.mjs begin ${state.planId} --accept-partial-coverage`,
    };
  }
  if (round.finalRound) {
    return { next: 'converged', progress, message: 'The last round had no blockers and its findings passed the fix gate. The review is complete.' };
  }
  if (summary.applied === 0) {
    return { next: 'converged', progress, message: 'No finding of this round survived verification, so the plan did not change. The review is complete.' };
  }
  return { next: 'next-round', progress, message: `The fixes passed the gate. Start the next round: node begin.mjs --id ${state.planId}` };
}

runCli(() => {
  const { positional, options } = parseArgs(process.argv.slice(2));
  if (options.help || positional.length === 0) {
    process.stdout.write(HELP + '\n');
    return undefined;
  }
  const [command, planId] = positional;
  const thresholds = loadThresholds();
  const root = resolveStateRoot();
  const state = requireState(root, planId);
  const round = lastRound(state);
  if (!round) throw new CliError(`no recorded round for "${planId}"`);
  if (state.pending) throw new CliError(`round ${state.pending.n} is already open for "${planId}"; the gate belongs to a recorded round`);
  const n = round.n;
  round.gate = round.gate || { recorded: 0, history: [] };

  if (command === 'begin') {
    if (options['accept-partial-coverage']) {
      // Saved at once: the gate may stop below on a flag, and the user is not to be asked the same thing twice.
      round.partialAccepted = true;
      saveState(root, state);
    }
    const cards = state.fixes.filter(fix => fix.round === n);
    const findingsByUid = new Map((round.findings || []).map(finding => [finding.uid, finding]));
    const blocking = [];
    const advisory = [];

    const carded = new Set(cards.flatMap(card => card.findings));
    const uncarded = (round.findings || []).filter(finding => needsCard(finding, thresholds) && !carded.has(finding.uid));
    if (uncarded.length > 0) blocking.push(`findings without a card: ${uncarded.map(finding => finding.uid).join(', ')}`);

    const beforeText = paths.plan(root, planId, n);
    const beforeMeta = paths.planMeta(root, planId, n);
    if (!existsSync(beforeText) || !existsSync(beforeMeta)) throw new CliError(`the reviewed copy of round ${n} is missing: ${beforeText}`);
    const before = loadSnapshot(beforeText, beforeMeta);
    const beforeIndex = buildIndex(before);
    const sources = currentSources(state);
    const after = assemble(sources.files, sources.root);
    const afterIndex = buildIndex(after);
    const change = describeChange(before, beforeIndex, after, afterIndex, originRounds(root, planId, n));

    // Attribute every hunk to the applied cards that name one of its places.
    const applied = cards.filter(card => card.disposition === 'applied');
    const hunksOf = new Map(applied.map(card => [card.id, []]));
    const unattributed = [];
    const strayPlaces = new Set();
    const refixSeen = new Set();
    for (const hunk of change.hunks) {
      const covering = applied.filter(card => card.loci.some(locus => hunk.loci.includes(locus)));
      // Every place a hunk touches must be named by some applied card: an edit to a neighbouring
      // place must not ride along under a card that only names the place next to it.
      const stray = hunk.loci.filter(locus => !applied.some(card => card.loci.includes(locus)));
      if (covering.length === 0 || stray.length > 0) {
        for (const locus of stray.length > 0 ? stray : ['(no place)']) strayPlaces.add(locus);
        unattributed.push(renderHunk(hunk, 40));
      }
      if (covering.length === 0) continue;
      for (const card of covering) hunksOf.get(card.id).push(hunk);

      for (const entry of hunk.refix) {
        const earlier = state.fixes.filter(fix => fix.round === entry.afterRound && fix.disposition === 'applied' && fix.loci.includes(entry.locus));
        if (earlier.length === 0) continue;
        const declared = covering.some(card => earlier.some(fix => [].concat(card.amends || [], card.reopens || []).includes(fix.id)));
        const key = `${entry.locus}|${earlier.map(fix => fix.id).join(',')}`;
        if (!declared && !refixSeen.has(key)) {
          refixSeen.add(key);
          blocking.push(
            `re-edit of text written by ${earlier.map(fix => fix.id).join(', ')} (after round ${entry.afterRound}) at ${entry.locus}, covered by ${covering.map(card => card.id).join(', ')}: ` +
              'set "amends" on the covering card if the earlier decision still holds, "reopens" if it is overturned (that takes a HIGH finding with evidence, or the user\'s own word), or restore the text if the user did not write it. ' +
              'Either field takes a list when the patch touches text of several earlier cards'
          );
        }
      }
    }
    if (unattributed.length > 0) {
      blocking.push(
        `edit(s) that no applied card accounts for, at: ${[...strayPlaces].join(', ')} (${unattributed.length} hunk(s), listed under "unattributed"): ` +
          'add the place to the "loci" of the card that made the edit (fix.mjs update), or undo the edit if it is your own. ' +
          'An edit the user made stays: record it as an applied card with "userDecision": "the user\'s own edit" and no findings (fix.mjs add)'
      );
    }

    // Per-run details of each applied card; shown to the verifier, never stored in the ledger.
    const details = new Map();
    for (const card of applied) {
      const hunks = hunksOf.get(card.id);
      const detail = { flags: [], residue: [], diff: [] };
      details.set(card.id, detail);
      if (hunks.length === 0) {
        blocking.push(`${card.id} is marked applied but nothing changed in ${card.loci.join(', ')}`);
        continue;
      }
      const addedLines = hunks.reduce((sum, hunk) => sum + hunk.addedCount, 0);
      const budget = thresholds.fixBudgetLines * Math.max(1, card.findings.length);
      if (addedLines > budget) {
        detail.flags.push(`over budget: ${addedLines} lines added for ${card.findings.length} finding(s), budget ${budget}`);
        advisory.push(`${card.id} adds ${addedLines} lines for ${card.findings.length} finding(s) (budget ${budget}): a fix this size is a re-plan decision for the user`);
      }
      // The next patch in a chain of fixes of fixes may not make the text it rewrites longer.
      const chain = patchChain(card, state.fixes);
      if (chain.length > thresholds.patchChainMax) {
        const words = lines => lines.join(' ').split(/\s+/).filter(Boolean).length;
        const rewritten = hunks.filter(hunk => hunk.refix.length > 0);
        const was = words(rewritten.flatMap(hunk => hunk.removed));
        const now = words(rewritten.flatMap(hunk => hunk.added));
        detail.flags.push(`patch number ${chain.length} in a row to the same text (${chain.join(' → ')}): the place was to be rewritten more simply, not extended`);
        if (now > was && !card.userDecision) {
          blocking.push(
            `${card.id} is patch number ${chain.length} in a row to the same text (${chain.join(' → ')}) and makes it longer: ${now} words instead of ${was}. ` +
              'Every patch so far added detail, and the next round found a hole in it. Write the place anew: state the rule once, in no more words than you replace, leave out what the plan does not need to say, ' +
              'and name in "decision" what you left out on purpose. If it cannot be shorter without losing something the plan must say, ask the user'
          );
        }
      }
      const prose = hunks.flatMap(hunk => hunk.added).filter(line => HISTORY_PROSE.test(line));
      if (prose.length > 0) {
        detail.flags.push('writes review history into the plan');
        advisory.push(`${card.id} writes review history into the plan ("${prose[0].trim().slice(0, 100)}"): history belongs in the ledger`);
      }
      for (const term of card.terms || []) {
        const needle = term.toLowerCase();
        after.lines.forEach((line, i) => {
          if (after.origin[i] === 0 || !line.toLowerCase().includes(needle)) return;
          const locus = afterIndex.lineLocus[i];
          if (locus && card.loci.includes(locus)) return;
          const file = after.files.find(entry => i >= entry.start && i < entry.end);
          detail.residue.push({ term, locus, file: file ? file.rel : '', line: after.origin[i], text: line.trim() });
        });
      }
      if (detail.residue.length > 0) advisory.push(`${card.id}: ${detail.residue.length} other occurrence(s) of its terms outside its places`);
      detail.diff = hunks.map(hunk => renderHunk(hunk));
    }

    const iteration = round.gate.recorded + 1;
    const toVerify = cards.filter(card => card.disposition !== 'needs-user' && card.status !== 'settled');
    const lastRun = round.gate.history[round.gate.history.length - 1];

    // A repeat run checks a repair: tell the verifier what the previous run said about each card
    // and what changed since the copy that run looked at.
    let repair = null;
    if (lastRun) {
      const gatedText = paths.fixedPlan(root, planId, n, lastRun.iteration);
      const gatedMeta = paths.fixedMeta(root, planId, n, lastRun.iteration);
      if (existsSync(gatedText) && existsSync(gatedMeta)) {
        const gated = loadSnapshot(gatedText, gatedMeta);
        repair = describeChange(gated, buildIndex(gated), after, afterIndex, null);
      }
    }
    const previousVerdict = card => {
      for (let i = round.gate.history.length - 1; i >= 0; i--) {
        const hit = round.gate.history[i].failed.find(entry => entry.card === card.id);
        if (hit) return { iteration: round.gate.history[i].iteration, reason: hit.reason };
      }
      return null;
    };
    const repairDiff = card =>
      repair && card.loci ? repair.hunks.filter(hunk => card.loci.some(locus => hunk.loci.includes(locus))).map(hunk => renderHunk(hunk)) : null;

    if (toVerify.length === 0 && lastRun && lastRun.collateral.length > 0 && !lastRun.repairsClosed) {
      // A card the user has ruled on is settled and does not come back to the gate. What was recorded on it after the
      // run answers the report, and the next round is told to look there.
      const answered = cards.filter(card => card.updatedAt && card.updatedAt >= lastRun.at);
      if (answered.length === 0) {
        blocking.push(
          'the last gate run reported collateral defects and no card is back in the gate: record the repair on the card whose fix caused it (fix.mjs update), so the repair is verified'
        );
      } else if (blocking.length === 0) {
        const report = lastRun.collateral.map(item => `side defect at ${item.locus}: ${item.issue}`).join(' | ');
        for (const card of answered) card.unverified = { afterRun: round.gate.recorded, objection: report };
        lastRun.repairsClosed = true;
      }
    }
    const base = { ok: true, planId, round: n, iteration, stats: change.stats, blocking, advisory };

    if (blocking.length > 0) {
      return { ...base, next: 'resolve-blocking', unattributed, message: 'Resolve every blocking flag (fix.mjs add / update, or edit the plan), then run gate.mjs begin again. The verifier is not dispatched yet.' };
    }
    if (toVerify.length === 0) {
      const outcome = closeRound(state, round, change.stats, round.gate.recorded, thresholds);
      saveState(root, state);
      return { ...base, ...outcome, fixSummary: round.fixSummary };
    }
    if (iteration > thresholds.gateMaxIterations) {
      // No verifier run is left in this round (gateMaxIterations).
      const stuck = toVerify.filter(card => card.status === 'failed');
      if (stuck.length > 0) {
        // The verifier's objection stands and nothing was recorded against it: the user rules.
        return {
          ...base,
          next: 'escalate',
          failed: stuck.map(card => ({ card: card.id, reason: card.gateReason || 'not verified' })),
          message: `The fix verifier failed these cards and no verifier run is left in this round. Either repair them and record the repair (fix.mjs update), or ask the user: restore the original text for them, keep them as they are at risk, or stop. Record the user's ruling on each card with fix.mjs update ("userDecision": "..."; when the text was restored, also change the disposition to "deferred"). Then run gate.mjs begin again.`,
        };
      }
      // What is left was changed after the verifier ran: a repair of a failed fix, or a card written
      // later. It is closed as it stands and handed to the reviewers of the next round as unchecked.
      for (const card of toVerify) {
        const previous = previousVerdict(card);
        const side = lastRun ? lastRun.collateral.filter(item => (card.loci || []).includes(item.locus)).map(item => `side defect at ${item.locus}: ${item.issue}`) : [];
        card.status = 'settled';
        card.unverified = { afterRun: round.gate.recorded, objection: [previous ? previous.reason : null, ...side].filter(Boolean).join(' | ') || null };
      }
      if (lastRun) lastRun.repairsClosed = true;
      const outcome = closeRound(state, round, change.stats, round.gate.recorded, thresholds);
      saveState(root, state);
      return { ...base, ...outcome, closedUnverified: toVerify.map(card => card.id), fixSummary: round.fixSummary };
    }

    const afterFile = paths.fixedPlan(root, planId, n, iteration);
    saveSnapshot(afterFile, paths.fixedMeta(root, planId, n, iteration), after);
    const contextFile = paths.gateContext(root, planId, n, iteration);
    const outputFile = paths.gateOutput(root, planId, n, iteration);
    writeFileAtomic(
      contextFile,
      gateContext({
        state,
        round: n,
        iteration,
        maxIterations: thresholds.gateMaxIterations,
        beforeFile: beforeText,
        afterFile,
        cards: toVerify.map(card => {
          const previous = previousVerdict(card);
          return { ...card, ...(details.get(card.id) || {}), previous, repairDiff: previous ? repairDiff(card) : null };
        }),
        findingsByUid,
        blocking,
        advisory,
        unattributed,
        stats: change.stats,
        previousCollateral: lastRun ? lastRun.collateral : [],
        projectRoot: resolveProjectRoot(),
        sourceRoot: sources.root,
        sourceFiles: after.files.map(file => file.rel),
        ledgerFile: paths.ledger(root, planId),
      })
    );
    round.gate.pending = { iteration, cards: toVerify.map(card => card.id), stats: change.stats };
    saveState(root, state);
    return {
      ...base,
      next: 'dispatch',
      verifier: {
        agentType: agentType('gate'),
        prompt: `Converging Review fix gate, round ${n}, iteration ${iteration}. Your context block (the cards to verify, their diffs, the output contract) is in ${contextFile}. Read ALL of it, verify every card against the diff and the real artefacts, and end with the JSON marker block it specifies.`,
        saveOutputTo: outputFile,
      },
      cardsToVerify: toVerify.map(card => card.id),
      message: `Dispatch ONE ${agentType('gate')} agent with this prompt, save its final JSON block to saveOutputTo, then run: node gate.mjs record ${planId}`,
    };
  }

  if (command === 'record') {
    const pending = round.gate.pending;
    if (!pending) throw new CliError(`no gate iteration is open for "${planId}"; run gate.mjs begin first (and resolve its blocking flags)`);
    const outputFile = paths.gateOutput(root, planId, n, pending.iteration);
    const redispatch = reason =>
      new CliError(reason, 3, { redispatch: ['gate'], next: 'Dispatch the fix verifier again with the same prompt, save its output, run gate.mjs record again.' });
    if (!existsSync(outputFile)) throw redispatch(`verifier output not found: ${outputFile}`);
    const parsed = extractMarkedJson(readFileSync(outputFile, 'utf-8'), GATE_MARKER);
    if (!parsed.value || !Array.isArray(parsed.value.cards)) {
      throw redispatch(`the verifier output has no usable "${GATE_MARKER}" JSON block${parsed.error ? ` (${parsed.error})` : ''}`);
    }
    const verdicts = new Map(parsed.value.cards.map(entry => [String(entry.card || entry.fix || '').toLowerCase(), entry]));
    const missing = pending.cards.filter(id => !verdicts.has(id.toLowerCase()));
    if (missing.length > 0) throw redispatch(`the verifier gave no verdict for: ${missing.join(', ')}`);

    const failed = [];
    for (const id of pending.cards) {
      const card = state.fixes.find(fix => fix.id === id);
      const entry = verdicts.get(id.toLowerCase());
      if (upper(entry.verdict) === 'PASS') {
        card.status = 'settled';
        delete card.gateReason;
      } else {
        card.status = 'failed';
        card.gateReason = String(entry.reason || 'no reason given').trim();
        failed.push({ card: id, reason: card.gateReason });
      }
    }
    const collateral = (Array.isArray(parsed.value.collateral) ? parsed.value.collateral : [])
      .filter(item => item && (item.issue || item.locus))
      .map(item => ({ locus: String(item.locus || ''), issue: String(item.issue || '').trim() }));

    round.gate.recorded = pending.iteration;
    round.gate.history.push({ iteration: pending.iteration, at: new Date().toISOString(), failed, collateral, stats: pending.stats });
    round.gate.pending = null;

    const base = { ok: true, planId, round: n, iteration: pending.iteration, passed: pending.cards.length - failed.length, failed, collateral };
    if (failed.length === 0 && collateral.length === 0) {
      const gated = loadSnapshot(paths.fixedPlan(root, planId, n, pending.iteration), paths.fixedMeta(root, planId, n, pending.iteration));
      if (gated.lines.join('\n') !== currentText(state)) {
        saveState(root, state);
        return { ...base, next: 'resolve-blocking', message: `The cards passed, but the plan was edited while the verifier was at work and nobody has checked that edit. Run gate.mjs begin ${planId} again: it names the places no card accounts for.` };
      }
      const outcome = closeRound(state, round, pending.stats, pending.iteration, thresholds);
      saveState(root, state);
      return { ...base, ...outcome, fixSummary: round.fixSummary };
    }
    saveState(root, state);
    // A fix that fails the verifier a second time is not patched a third time: the user rules.
    const earlier = round.gate.history.slice(0, -1);
    const again = failed.filter(entry => earlier.some(run => run.failed.some(before => before.card === entry.card)));
    if (again.length > 0) {
      return {
        ...base,
        next: 'escalate',
        failedTwice: again.map(entry => entry.card),
        message: `${again.map(entry => entry.card).join(', ')} failed the fix verifier twice. Ask the user: restore the original text for the failed cards, keep them as they are at risk, or stop. Record the ruling on each card with fix.mjs update ("userDecision": "..."; when the text was restored, also change the disposition to "deferred"), then run gate.mjs begin again.`,
      };
    }
    const runsLeft = Math.max(0, thresholds.gateMaxIterations - pending.iteration);
    const repair = `Repair the failed cards and the collateral defects now: edit the plan and record what changed with fix.mjs update (this puts the card back in the gate). A collateral defect is repaired under the card whose fix caused it. Then run gate.mjs begin ${planId} again.`;
    return {
      ...base,
      next: 'repair',
      verifierRunsLeft: runsLeft,
      message:
        runsLeft > 0
          ? `${repair} The verifier then checks the repair.`
          : `${repair} The verifier runs ${thresholds.gateMaxIterations === 1 ? 'once' : `${thresholds.gateMaxIterations} times`} per round, so the repair is not checked again: the round closes with the repaired cards marked as unverified, and the reviewers of the next round are told to look there first. Repair with the same care as the first time — verify before you write.`,
    };
  }

  throw new CliError(`unknown command "${command}"\n${HELP}`);
});
