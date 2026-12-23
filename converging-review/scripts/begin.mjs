#!/usr/bin/env node
// Start a review round: stage the plan, index it, write the four reviewer context blocks.
//
// Usage: node begin.mjs [<plan file | directory> ...] [--id <plan-id>] [--force]
//   no source        with --id: the sources recorded for that plan; otherwise the newest
//                    file in ./.claude/plans or ~/.claude/plans
//   one file         a single-file plan
//   several files    one plan made of several files, in the order given
//   a directory      every markdown file under it (proposal, design, the rest, tasks last)
//   --id <plan-id>   identity of the plan; defaults to the file or folder name
//   --force          start the round although the previous one was not closed by the fix gate
//
// Prints one JSON document: plan id, round number, the plan file the reviewers read, and for
// each reviewer the agent type, the prompt to dispatch it with, and where to save its output.

import { changedLoci } from './lib/changes.mjs';
import { dispatchPrompt, reviewerContext } from './lib/context.mjs';
import { isHigh, needsCard } from './lib/findings.mjs';
import { assemble, buildIndex, collectSources, currentSources, derivePlanId, hasContextSection, loadSnapshot, saveSnapshot } from './lib/plan.mjs';
import { AGENT_TYPES, REVIEWERS, lastRound, loadState, newState, paths, resolveProjectRoot, resolveStateRoot, saveState } from './lib/store.mjs';
import { CliError, loadThresholds, parseArgs, runCli, sha, writeFileAtomic } from './lib/util.mjs';
import { existsSync, renameSync } from 'node:fs';
import { resolve } from 'node:path';

const HELP = `Usage: node begin.mjs [<plan file | directory> ...] [--id <plan-id>] [--force]
Starts a review round. Run it from the project folder. Prints JSON with the reviewer prompts.`;

const samePath = (a, b) =>
  process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b);

/** What is still open from the last recorded round, in words. */
function unfinishedBusiness(state, thresholds) {
  const round = lastRound(state);
  // Rounds imported from the previous skill version were never carded; they are history only.
  if (!round || round.legacy) return [];
  const open = [];
  const carded = new Set(state.fixes.filter(fix => fix.round === round.n).flatMap(fix => fix.findings));
  const uncarded = (round.findings || []).filter(finding => needsCard(finding, thresholds) && !carded.has(finding.uid));
  if (uncarded.length > 0) open.push(`${uncarded.length} finding(s) of round ${round.n} have no ledger card: ${uncarded.map(f => f.uid).join(', ')}`);
  const unsettled = state.fixes.filter(fix => fix.round === round.n && fix.disposition !== 'needs-user' && fix.status !== 'settled');
  if (unsettled.length > 0) open.push(`${unsettled.length} card(s) of round ${round.n} have not passed the fix gate: ${unsettled.map(f => f.id).join(', ')}`);
  return open;
}

runCli(() => {
  const { positional, options } = parseArgs(process.argv.slice(2), { valueOptions: ['id'] });
  // A misspelt option must not be passed over: the round would start without what it asks for.
  const unknown = Object.keys(options).find(name => !['id', 'force', 'help'].includes(name));
  if (unknown) throw new CliError(`unknown option --${unknown}\n${HELP}`);
  if (options.help) {
    process.stdout.write(HELP + '\n');
    return undefined;
  }
  const thresholds = loadThresholds();
  const root = resolveStateRoot();

  // With only --id, reuse the sources recorded for that plan.
  let sources;
  let inputs;
  if (positional.length === 0 && options.id) {
    const known = loadState(root, derivePlanId({ label: '', files: [], root: '' }, options.id));
    if (!known || !known.sources || known.sources.length === 0) {
      throw new CliError(`no recorded sources for plan id "${options.id}"; pass the plan file(s) or a directory`);
    }
    const current = currentSources(known);
    sources = { files: current.files, root: current.root, label: options.id, kind: current.files.length > 1 ? 'multi-file' : 'file' };
    inputs = known.inputs || null;
  } else {
    sources = collectSources(positional);
    inputs = positional.length > 0 ? positional.map(input => resolve(input)) : [sources.files[0]];
  }

  const planId = derivePlanId(sources, options.id);
  const state = loadState(root, planId) || newState(planId, sources.root);
  if (state.rounds.length > 0 && state.sourceRoot && !samePath(state.sourceRoot, sources.root) && !options.force) {
    throw new CliError(
      `plan id "${planId}" already belongs to a plan in ${state.sourceRoot}; this one is in ${sources.root}. Pass a distinct --id, or --force to continue that review with these files.`,
      4
    );
  }
  const open = unfinishedBusiness(state, thresholds);
  if (open.length > 0 && !options.force) {
    throw new CliError(`the previous round is not closed: ${open.join('; ')}. Finish the fix phase and the fix gate, or pass --force.`, 2, { open });
  }

  const warnings = [];
  const round = state.rounds.length + 1;
  const staged = assemble(sources.files, sources.root);
  if (!staged.lines.some(line => line.trim() !== '')) throw new CliError('the plan is empty');
  if (open.length > 0) {
    // --force. A fix the gate failed, or never saw, is not settled: the reviewers of this round look at it first.
    const previous = lastRound(state);
    for (const fix of state.fixes) {
      if (fix.round !== previous.n || fix.disposition === 'needs-user' || fix.status === 'settled') continue;
      fix.unverified = { afterRun: previous.gate ? previous.gate.recorded : 0, objection: fix.gateReason || null };
      fix.status = 'settled';
    }
    warnings.push(`started with --force while something was left open: ${open.join('; ')}. The reviewers are not told about findings without a card`);
  }
  const index = buildIndex(staged);
  const planFile = paths.plan(root, planId, round);
  saveSnapshot(planFile, paths.planMeta(root, planId, round), staged);

  // What changed since the reviewers last looked.
  let changed = null;
  if (round > 1) {
    const prevText = paths.plan(root, planId, round - 1);
    const prevMeta = paths.planMeta(root, planId, round - 1);
    if (existsSync(prevText) && existsSync(prevMeta)) {
      const prev = loadSnapshot(prevText, prevMeta);
      changed = changedLoci(prev, buildIndex(prev), staged, index);
    } else {
      warnings.push(`no stored copy of the plan from round ${round - 1}; reviewers are not told what changed`);
    }
  }

  // Anti-overconfidence hint carried over from the last round.
  let hint = '';
  const last = lastRound(state);
  if (last) {
    const kept = (last.findings || []).filter(finding => finding.bucket !== 'AUTO-REJECT');
    const high = kept.filter(isHigh).length;
    if (kept.length >= 4 && high / kept.length >= thresholds.antiOverconfidencePctHigh) {
      hint = `**Anti-overconfidence hint**: the previous round had ${high}/${kept.length} findings at HIGH (trigger: ${Math.round(thresholds.antiOverconfidencePctHigh * 100)}%). Re-test every HIGH candidate this round; downgrade via the decoupled revision unless it is protected by an exact artefact citation.`;
    }
  }

  const contextPresent = hasContextSection(staged);
  if (!contextPresent) {
    warnings.push('the plan has no "Context" section, so Test 1 and the Completeness reviewer are off in this round. If the plan states the original problem under another heading, add a short "## Context" section that repeats it and run begin.mjs again; do not rename a heading another tool reads (OpenSpec requires "## Why")');
  }
  // The round may be begun again. Answers given to the same text still hold; answers to another text do not.
  const revisionHash = sha(staged.lines.join('\n'));
  const sameText = Boolean(state.pending) && state.pending.n === round && state.pending.revisionHash === revisionHash;
  const kept = [];
  const setAside = [];
  const reviewers = {};
  for (const agent of REVIEWERS) {
    const contextFile = paths.context(root, planId, round, agent);
    writeFileAtomic(
      contextFile,
      reviewerContext({
        agent,
        state,
        round,
        planFile,
        planLines: staged.lines.length,
        contextPresent,
        index,
        changed,
        hint,
        projectRoot: resolveProjectRoot(),
        sourceRoot: sources.root,
        sourceFiles: staged.files.map(file => file.rel),
      })
    );
    reviewers[agent] = {
      agentType: AGENT_TYPES[agent],
      prompt: dispatchPrompt(agent, round, contextFile, planFile, staged.lines.length),
      saveOutputTo: paths.output(root, planId, round, agent),
    };
    const output = reviewers[agent].saveOutputTo;
    if (existsSync(output)) {
      if (!sameText) renameSync(output, `${output}.stale`);
      (sameText ? kept : setAside).push(agent);
    }
  }
  if (kept.length > 0) warnings.push(`this round was begun before on the same text: the saved output of ${kept.join(', ')} still holds, dispatch only the other reviewers`);
  if (setAside.length > 0) warnings.push(`the saved output of ${setAside.join(', ')} answers another text of the plan and was set aside (*.stale): dispatch all four reviewers`);

  const historyLinesRemoved = staged.files.reduce((sum, file) => sum + file.historyLinesRemoved, 0);
  if (historyLinesRemoved > 0) {
    const headings = staged.files.flatMap(file => file.historyHeadings).map(heading => `"${heading}"`);
    warnings.push(
      `${historyLinesRemoved} line(s) of Changelog / vN history were left out of the reviewed copy, under: ${headings.join(', ')}. Review history lives in the ledger. ` +
        'If one of these is part of the plan, the reviewers do not see it: rename the heading and run begin.mjs again'
    );
  }

  state.sourceRoot = sources.root;
  state.sources = sources.files;
  if (inputs) state.inputs = inputs;
  state.pending = { n: round, startedAt: sameText ? state.pending.startedAt : new Date().toISOString(), revisionHash, planLines: staged.lines.length };
  saveState(root, state);

  return {
    ok: true,
    planId,
    round,
    stateDir: paths.dir(root, planId),
    planFile,
    planLines: staged.lines.length,
    sourceRoot: sources.root,
    sourceFiles: staged.files.map(file => file.rel),
    places: index.loci.length,
    contextSectionPresent: contextPresent,
    changedPlaces: changed ? changed.length : null,
    ledgerEntries: state.fixes.length,
    reviewers,
    next: `Dispatch the four reviewers in ONE message (parallel). Save each reply's final JSON block and trailer line to its saveOutputTo path, then run: node record.mjs ${planId}`,
    warnings,
  };
});
