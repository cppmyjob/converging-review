#!/usr/bin/env node
// Look at review state: the round table, the ledger, the list of plans. Read-only, except `adopt`.
//
// Usage:
//   node state.mjs show <plan-id>                 round-by-round summary and what is open (JSON)
//   node state.mjs progress <plan-id>             the progress report for the user (markdown): a grid
//                                                 with one column per round, what is open, the advice
//   node state.mjs ledger <plan-id>               the ledger as markdown (also kept in ledger.md)
//   node state.mjs list                           plans with review state in this project
//   node state.mjs adopt <plan-id> <legacy.json>  import rounds written by the previous version
//                                                 of the skill (flat <hash>.json state file)

import { existsSync } from 'node:fs';
import { ledgerMarkdown } from './lib/context.mjs';
import { needsCard } from './lib/findings.mjs';
import { computeMetrics, roundCounts } from './lib/metrics.mjs';
import { progressMarkdown } from './lib/progress.mjs';
import { convertLegacyRounds, lastRound, listPlans, loadState, newState, paths, requireState, resolveStateRoot, saveState } from './lib/store.mjs';
import { CliError, loadThresholds, parseArgs, readJson, runCli } from './lib/util.mjs';

const HELP = `Usage:
  node state.mjs show <plan-id>
  node state.mjs progress <plan-id>
  node state.mjs ledger <plan-id>
  node state.mjs list
  node state.mjs adopt <plan-id> <legacy-state.json>`;

runCli(() => {
  const { positional, options } = parseArgs(process.argv.slice(2));
  if (options.help || positional.length === 0) {
    process.stdout.write(HELP + '\n');
    return undefined;
  }
  const [command, planId, extra] = positional;
  const thresholds = loadThresholds();
  const root = resolveStateRoot();

  if (command === 'list') return { ok: true, stateRoot: root, plans: listPlans(root) };

  if (command === 'ledger') {
    process.stdout.write(ledgerMarkdown(requireState(root, planId)));
    return undefined;
  }

  if (command === 'progress') {
    process.stdout.write(progressMarkdown(requireState(root, planId), thresholds));
    return undefined;
  }

  if (command === 'show') {
    const state = requireState(root, planId);
    const round = lastRound(state);
    const metrics = computeMetrics(state, thresholds);
    const carded = round ? new Set(state.fixes.filter(fix => fix.round === round.n).flatMap(fix => fix.findings)) : new Set();
    return {
      ok: true,
      planId,
      stateDir: paths.dir(root, planId),
      ledgerFile: paths.ledger(root, planId),
      sources: state.sources,
      openRound: state.pending ? state.pending.n : null,
      rounds: state.rounds.map(entry => ({
        round: entry.n,
        ...roundCounts(entry, thresholds),
        verdict: entry.verdict ? entry.verdict.reason || entry.verdict.decision : entry.legacy ? 'legacy' : null,
        closed: Boolean(entry.closed),
        quarantined: entry.quarantined || [],
        fix: entry.fixSummary || null,
      })),
      trajectoryLabel: metrics.trajectoryLabel ?? null,
      recurringLoci: metrics.recurringLoci ?? [],
      lastRound: round
        ? {
            round: round.n,
            uncardedFindings: (round.findings || []).filter(finding => needsCard(finding, thresholds) && !carded.has(finding.uid)).map(finding => finding.uid),
            cardsNotThroughGate: state.fixes.filter(fix => fix.round === round.n && fix.disposition !== 'needs-user' && fix.status !== 'settled').map(fix => fix.id),
            openQuestions: state.fixes.filter(fix => fix.disposition === 'needs-user' && !fix.answered).map(fix => ({ card: fix.id, question: fix.question })),
          }
        : null,
      ledgerEntries: state.fixes.length,
    };
  }

  if (command === 'adopt') {
    if (!planId || !extra) throw new CliError(`adopt needs a plan id and a legacy state file\n${HELP}`);
    if (!existsSync(extra)) throw new CliError(`legacy state file not found: ${extra}`);
    const existing = loadState(root, planId);
    if (existing && existing.rounds.length > 0) {
      throw new CliError(`"${planId}" already has ${existing.rounds.length} recorded round(s); adopt only works on a plan with no rounds yet`);
    }
    const rounds = convertLegacyRounds(readJson(extra));
    const state = existing || newState(planId, null);
    state.rounds = rounds;
    state.adoptedFrom = extra;
    saveState(root, state);
    return {
      ok: true,
      planId,
      adoptedRounds: rounds.length,
      note: 'Imported findings carry no place ids, so the convergence metrics treat them by section text. The next round continues the numbering.',
      next: `node begin.mjs <plan file(s) or directory> --id ${planId}`,
    };
  }

  throw new CliError(`unknown command "${command}"\n${HELP}`);
});
