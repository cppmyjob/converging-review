#!/usr/bin/env node
// Record a review round from the saved reviewer outputs: parse, validate, cap, classify,
// store, and decide what happens next.
//
// Usage: node record.mjs <plan-id> [--quarantine <agent>[,<agent>]]
//   --quarantine   reviewers (av, lc, cm, pm) to leave out after their retries are spent;
//                  the round is then recorded with partial coverage
//
// Exit code 3 means nothing was recorded: one or more reviewers produced no usable output and
// must be dispatched again (the JSON names them and says why).

import { existsSync, readFileSync } from 'node:fs';
import { applyCaps, applyReopenRule, groupForFix, isClarification, needsCard, normalizeFinding, parseReviewOutput, patchChain } from './lib/findings.mjs';
import { computeMetrics, computeVerdict, roundCounts } from './lib/metrics.mjs';
import { buildIndex, currentText, loadSnapshot } from './lib/plan.mjs';
import { progressMarkdown } from './lib/progress.mjs';
import { REVIEWERS, paths, requireState, resolveStateRoot, saveState } from './lib/store.mjs';
import { CliError, loadThresholds, parseArgs, runCli, sha } from './lib/util.mjs';

const HELP = `Usage: node record.mjs <plan-id> [--quarantine <agent>[,<agent>]]
Records the round opened by begin.mjs from the saved reviewer outputs and prints the verdict.`;

const clip = (value, max) => {
  const flat = String(value ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

runCli(() => {
  const { positional, options } = parseArgs(process.argv.slice(2), { listOptions: ['quarantine'] });
  if (options.help) {
    process.stdout.write(HELP + '\n');
    return undefined;
  }
  const thresholds = loadThresholds();
  const root = resolveStateRoot();
  const planId = positional[0];
  const state = requireState(root, planId);
  if (!state.pending) throw new CliError(`no round is open for "${planId}"; run begin.mjs first`);

  const round = state.pending.n;
  const quarantined = (options.quarantine || []).map(agent => agent.toLowerCase());
  const unknown = quarantined.filter(agent => !REVIEWERS.includes(agent));
  if (unknown.length > 0) throw new CliError(`unknown reviewer in --quarantine: ${unknown.join(', ')} (use ${REVIEWERS.join(', ')})`);
  if (quarantined.length === REVIEWERS.length) throw new CliError('every reviewer is quarantined: there is nothing to record');

  const staged = loadSnapshot(paths.plan(root, planId, round), paths.planMeta(root, planId, round));
  const index = buildIndex(staged);

  // Parse every reviewer first; record nothing unless all of them are usable.
  const parsed = {};
  const reasons = {};
  for (const agent of REVIEWERS) {
    if (quarantined.includes(agent)) continue;
    const file = paths.output(root, planId, round, agent);
    if (!existsSync(file)) {
      reasons[agent] = `output file not found: ${file}`;
      continue;
    }
    const result = parseReviewOutput(readFileSync(file, 'utf-8'));
    if (result.ok) parsed[agent] = result;
    else reasons[agent] = result.reason;
  }
  if (Object.keys(reasons).length > 0) {
    throw new CliError(`no usable output from: ${Object.keys(reasons).join(', ')}`, 3, {
      redispatch: Object.keys(reasons),
      reasons,
      retryBudget: thresholds.parseRetryBudget,
      next: `Dispatch these reviewers again with the same prompt, save their output, run record.mjs again. After ${thresholds.parseRetryBudget} retries, pass --quarantine <agent> to record the round with partial coverage.`,
    });
  }

  const warnings = [];
  const takenUids = new Set();
  const findings = [];
  const counters = {};
  for (const agent of REVIEWERS) {
    const result = parsed[agent];
    if (!result) continue;
    counters[agent] = result.counters || null;
    for (const warning of result.warnings) warnings.push(`${agent}: ${warning}`);
    if (result.declaredRound !== null && Number(result.declaredRound) !== round) {
      warnings.push(`${agent}: the output declares round ${result.declaredRound}, the open round is ${round}`);
    }
    if (result.findings.length > thresholds.hardCeilingPerAgent) {
      warnings.push(`${agent}: ${result.findings.length} findings exceed the ceiling of ${thresholds.hardCeilingPerAgent} per reviewer`);
    }
    result.findings.forEach((raw, position) => {
      if (!raw || typeof raw !== 'object') {
        warnings.push(`${agent}: finding #${position + 1} is not an object; skipped`);
        return;
      }
      const finding = normalizeFinding(raw, agent, round, position, index, takenUids);
      applyReopenRule(finding, state.fixes);
      findings.push(finding);
    });
  }
  for (const finding of findings.filter(entry => entry.bucket === 'REJECTED-RELITIGATION')) {
    warnings.push(`${finding.uid} would reopen ${finding.reopens} without HIGH confidence and evidence; it was set aside: ${clip(finding.claim || finding.section, 200)}`);
  }
  const capOverflowAgents = applyCaps(findings, thresholds.perAgentCaps);
  for (const entry of capOverflowAgents) {
    warnings.push(`${entry.agent}: ${entry.count} MUST-FIX finding(s) over the cap were moved to SHOULD-DEFER; they still count as blockers`);
  }

  const record = {
    n: round,
    revisionHash: state.pending.revisionHash,
    startedAt: state.pending.startedAt,
    recordedAt: new Date().toISOString(),
    planLines: state.pending.planLines,
    quarantined,
    counters,
    capOverflowAgents,
    findings,
    closed: false,
  };
  state.rounds.push(record);
  state.pending = null;

  const metrics = computeMetrics(state, thresholds);
  const verdict = computeVerdict(state, metrics, thresholds);
  // The reviewers read a stored copy. Text written since then has been read by nobody, so the plan is not ready.
  if (verdict.decision === 'converged' && sha(currentText(state)) !== record.revisionHash) {
    verdict.decision = 'fix';
    verdict.message = `No findings, but the plan was edited while the reviewers were reading it, and nobody has reviewed that edit. Run gate.mjs begin ${planId}: it names the places. Record the edit, then run the next round.`;
  }
  record.verdict = { decision: verdict.decision, reason: verdict.reason ?? null };
  if (verdict.finalRound) record.finalRound = true;
  if (verdict.decision === 'converged') {
    record.closed = true;
    record.closedAt = record.recordedAt;
  }
  saveState(root, state);

  const toCard = findings.filter(finding => needsCard(finding, thresholds));
  const groups = groupForFix(toCard);
  // A place whose last fix was already a fix of a fix: the next patch of that text has to rewrite it.
  for (const group of groups) {
    const chains = state.fixes.filter(fix => fix.disposition === 'applied' && (fix.loci || []).some(locus => group.loci.includes(locus))).map(fix => patchChain(fix, state.fixes));
    const longest = chains.sort((p, q) => q.length - p.length)[0] || [];
    if (longest.length >= thresholds.patchChainMax) group.chain = longest;
  }
  const groupOf = new Map(groups.flatMap(group => group.findings.map(uid => [uid, group.group])));
  const next = {
    converged: 'Present the result to the user. Nothing is left to apply.',
    ask: 'Ask the user with AskUserQuestion (options and the default on silence are in the verdict). If the answer is to go on, continue with the fix phase.',
    fix: `Fix phase: for every group, verify the claims, run ripple.mjs, patch the plan sources, write a ledger card (fix.mjs add ${planId}). Decide groups that list each other in "overlaps" together: they touch the same places. When every finding has a card: node gate.mjs begin ${planId}`,
  }[verdict.decision];

  return {
    ok: true,
    planId,
    round,
    verdict,
    // Markdown for the user, shown as it is: the table of all rounds and what is open.
    progress: progressMarkdown(state, thresholds),
    counts: roundCounts(record, thresholds),
    metrics: {
      trajectory: metrics.trajectory,
      jaccard: metrics.jaccard,
      pIndex: metrics.pIndex,
      livelock: metrics.livelock,
      noveltyStall: metrics.noveltyStall,
      yieldStall: metrics.yieldStall,
      refixStall: metrics.refixStall,
      recurringLoci: metrics.recurringLoci,
    },
    findings: findings.map(finding => ({
      uid: finding.uid,
      agent: finding.agent,
      bucket: finding.isCapOverflow ? 'SHOULD-DEFER (cap-overflow, counts as MUST-FIX)' : finding.bucket,
      confidence: finding.confidence,
      locus: finding.locus,
      test: finding.test,
      claim: clip(finding.claim || finding.section, 200),
      ...(finding.reopens ? { reopens: finding.reopens } : {}),
      ...(finding.warnings ? { warnings: finding.warnings } : {}),
    })),
    // Clarifications of one group are about the same places: usually one question asked twice.
    clarifications: findings.filter(isClarification).map(finding => ({
      uid: finding.uid,
      group: groupOf.get(finding.uid) ?? null,
      question: finding.question,
      options: finding.options,
      recommended: finding.recommended,
      default: finding.default,
      ...(finding.evidence.length > 0 ? { evidence: finding.evidence } : {}),
    })),
    fixPlan: { groups },
    capOverflowAgents,
    quarantined,
    warnings,
    next,
  };
});
