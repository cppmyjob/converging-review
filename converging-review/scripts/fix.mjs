#!/usr/bin/env node
// Ledger cards: what was done with each finding of the round, and why.
//
// Usage:
//   node fix.mjs add <plan-id> [--file <cards.json>]      cards as a JSON array (file or stdin)
//   node fix.mjs update <plan-id> [--file <card.json>]    one card patch: { "id": "F-3", ...fields }
//   node fix.mjs list <plan-id>                           cards of the round, findings still uncarded
//
// A card covers one or more findings and has one disposition:
//   applied     { findings, disposition, loci, decision, evidence, terms?, amends?, reopens? }
//   rejected    { findings, disposition, reason, evidence }
//   deferred    { findings, disposition, reason }
//   needs-user  { findings, disposition, question, answered?, answer? }
// An applied card may carry "answers" (the id of an answered needs-user card) instead of "findings":
// the edit follows from the user's answer to a question of an earlier round.
// "amends" and "reopens" take the id of an earlier applied card, or a list of ids.
// Any card may carry "answer": what the user answered to a clarification the card covers.
// Any card may carry "userDecision": the user's ruling after the gate escalated; it settles the card.
// An applied card with "userDecision" needs no findings: that is how an edit the user made is recorded.

import { existsSync, readFileSync } from 'node:fs';
import { isHigh, isOpenQuestion, needsCard } from './lib/findings.mjs';
import { assemble, buildIndex, currentSources, loadSnapshot, resolveLocus } from './lib/plan.mjs';
import { lastRound, paths, requireState, resolveStateRoot, saveState } from './lib/store.mjs';
import { CliError, loadThresholds, parseArgs, readStdin, runCli } from './lib/util.mjs';

const HELP = `Usage:
  node fix.mjs add <plan-id> [--file <cards.json>]     add cards (JSON array)
  node fix.mjs update <plan-id> [--file <card.json>]   patch one card: { "id": "F-3", ... }
  node fix.mjs list <plan-id>                          show cards and uncarded findings
Dispositions: applied | rejected | deferred | needs-user. See references/fix-phase.md.`;

const DISPOSITIONS = ['applied', 'rejected', 'deferred', 'needs-user'];
const strings = value => (Array.isArray(value) ? value : value ? [value] : []).map(item => String(item).trim()).filter(Boolean);
const filled = value => typeof value === 'string' && value.trim().length > 0;

async function readJsonInput(options) {
  let raw;
  if (options.file) {
    if (!existsSync(options.file)) throw new CliError(`file not found: ${options.file}`);
    raw = readFileSync(options.file, 'utf-8');
  } else {
    raw = await readStdin();
  }
  try {
    return JSON.parse(raw.replace(/^﻿/, ''));
  } catch (err) {
    throw new CliError(`input is not valid JSON: ${err.message}`);
  }
}

/** Loci may name places of the reviewed copy or places the fix itself created. */
function locusResolver(root, state, round) {
  const indexes = [];
  try {
    const sources = currentSources(state);
    indexes.push(buildIndex(assemble(sources.files, sources.root)));
  } catch {
    /* sources unreadable: fall back to the reviewed copy */
  }
  const text = paths.plan(root, state.planId, round.n);
  const meta = paths.planMeta(root, state.planId, round.n);
  if (existsSync(text) && existsSync(meta)) indexes.push(buildIndex(loadSnapshot(text, meta)));
  return raw => {
    for (const index of indexes) {
      const hit = resolveLocus(raw, index);
      if (hit) return hit;
    }
    return null;
  };
}

/** Validate a card and return it in stored shape, or collect what is wrong with it. */
function buildCard(input, context, errors, label) {
  const { round, findingsByUid, taken, state, resolve } = context;
  const fail = message => errors.push(`${label}: ${message}`);

  const findings = strings(input.findings);
  const answerIds = strings(input.answers);
  if (answerIds.length > 1) fail(`"answers" takes one id (got ${answerIds.join(', ')}): write one card per answer`);
  const answers = answerIds[0] || null;
  const question = answers && state.fixes.find(fix => fix.id.toLowerCase() === answers.toLowerCase());
  if (answers && !(question && question.disposition === 'needs-user' && question.answered)) {
    fail(`"answers" must name a needs-user card whose answer is recorded (got "${answers}")`);
  }
  // An edit the user made themselves answers no finding: "userDecision" says whose it is. Such an edit, or one that
  // followed from an answer, can be taken back: the text is restored and the card becomes "deferred" on the user's word.
  const usersWord = ['applied', 'deferred'].includes(String(input.disposition || '').toLowerCase()) && filled(input.userDecision);
  const applied = String(input.disposition || '').toLowerCase() === 'applied';
  if (answers && !applied && !usersWord) fail('"answers" belongs on an applied card: it says why the plan was edited. If that edit was taken back, make the card "deferred" and add "userDecision"');
  if (findings.length === 0 && !(answers && applied) && !usersWord) fail('"findings" must list at least one finding uid');
  const covered = [];
  for (const uid of findings) {
    const finding = findingsByUid.get(uid.toLowerCase());
    if (!finding) fail(`unknown finding "${uid}" (round ${round.n} has: ${[...findingsByUid.values()].map(f => f.uid).join(', ') || 'none'})`);
    else if (taken.has(finding.uid) && taken.get(finding.uid) !== input.id) fail(`finding ${finding.uid} already has card ${taken.get(finding.uid)}`);
    else covered.push(finding);
  }

  const disposition = String(input.disposition || '').toLowerCase();
  if (!DISPOSITIONS.includes(disposition)) {
    fail(`"disposition" must be one of ${DISPOSITIONS.join(', ')}`);
    return null;
  }

  const card = { findings: covered.map(finding => finding.uid), disposition };
  const evidence = strings(input.evidence);

  if (disposition === 'applied') {
    if (!filled(input.decision)) fail('an applied card needs "decision": one or two sentences saying what the plan now states');
    const loci = [];
    for (const raw of strings(input.loci)) {
      const hit = resolve(raw);
      if (hit) {
        if (!loci.includes(hit)) loci.push(hit);
      } else fail(`unknown place "${raw}" in "loci"`);
    }
    if (loci.length === 0) fail('an applied card needs "loci": every place the patch touched');
    if (evidence.length === 0) fail('an applied card needs "evidence": what you checked before writing the change (artefact file:line, or the plan place the change is made consistent with)');
    Object.assign(card, { loci, decision: String(input.decision || '').trim(), evidence, terms: strings(input.terms) });

    // One patch may touch text written by several earlier cards: each field takes one id or a list,
    // and is stored as a list.
    for (const field of ['amends', 'reopens']) {
      const ids = [];
      for (const raw of strings(input[field])) {
        const target = state.fixes.find(fix => fix.id.toLowerCase() === raw.toLowerCase());
        const fits = target && target.round < round.n && (field === 'reopens' ? !isOpenQuestion(target) : target.disposition === 'applied');
        if (!fits) {
          fail(`"${field}" must name ${field === 'reopens' ? 'a settled' : 'an applied'} card of an earlier round (got "${raw}")`);
        } else if (!ids.includes(target.id)) ids.push(target.id);
      }
      if (ids.length > 0) card[field] = ids;
    }
    const unchecked = id => state.fixes.some(fix => fix.id === id && fix.unverified && fix.round === round.n - 1);
    const userSaid = filled(input.answer) || filled(input.userDecision) || Boolean(question);
    const usersAnswers = (card.reopens || []).filter(id => state.fixes.some(fix => fix.id === id && fix.disposition === 'needs-user'));
    if (usersAnswers.length > 0 && !userSaid) fail(`${usersAnswers.join(', ')} is what the user decided, and only the user can overturn it: ask, and put what they say in "answer"`);
    if (card.reopens && !userSaid && !card.reopens.every(unchecked) && !covered.some(finding => isHigh(finding) && finding.evidence.length > 0)) {
      fail(`"reopens" overturns ${card.reopens.join(', ')}; that takes a HIGH finding with evidence, or the user's own word ("answer"), and this card has neither`);
    }
  } else if (disposition === 'rejected') {
    if (!filled(input.reason)) fail('a rejected card needs "reason": what makes the finding wrong');
    if (evidence.length === 0) fail('a rejected card needs "evidence": the artefact or plan text that refutes the finding');
    Object.assign(card, { reason: String(input.reason || '').trim(), evidence });
  } else if (disposition === 'deferred') {
    if (!filled(input.reason)) fail('a deferred card needs "reason": why this is outside the plan\'s scope');
    Object.assign(card, { reason: String(input.reason || '').trim(), evidence });
  } else {
    if (!filled(input.question)) fail('a needs-user card needs "question"');
    Object.assign(card, { question: String(input.question || '').trim(), answered: Boolean(input.answered), answer: filled(input.answer) ? input.answer.trim() : null });
    if (card.answered && !card.answer) fail('"answered": true needs "answer"');
  }
  // The user's answer a card rests on (a clarification answered before the fix was written).
  // The verifier cannot check it against anything, so it is recorded as given, not as evidence.
  if (disposition !== 'needs-user' && filled(input.answer)) card.answer = input.answer.trim();
  if (question) {
    card.answers = question.id;
    card.answer = card.answer || question.answer;
  }
  // The user's own ruling on a card (after the gate escalated) settles it without the verifier.
  if (filled(input.userDecision)) card.userDecision = input.userDecision.trim();
  return card;
}

function statusOf(card) {
  if (card.userDecision) return 'settled';
  if (card.disposition === 'needs-user') return card.answered ? 'settled' : 'open';
  return 'pending-gate';
}

function uncarded(state, round, thresholds) {
  const carded = new Set(state.fixes.filter(fix => fix.round === round.n).flatMap(fix => fix.findings));
  return (round.findings || []).filter(finding => needsCard(finding, thresholds) && !carded.has(finding.uid)).map(finding => finding.uid);
}

runCli(async () => {
  const { positional, options } = parseArgs(process.argv.slice(2), { valueOptions: ['file'] });
  if (options.help || positional.length === 0) {
    process.stdout.write(HELP + '\n');
    return undefined;
  }
  const [command, planId] = positional;
  const thresholds = loadThresholds();
  const root = resolveStateRoot();
  const state = requireState(root, planId);
  const round = lastRound(state);
  if (!round) throw new CliError(`no recorded round for "${planId}"; run begin.mjs and record.mjs first`);
  if (state.pending) throw new CliError(`round ${state.pending.n} is already open for "${planId}"; cards belong to a recorded round`);

  const findingsByUid = new Map((round.findings || []).map(finding => [finding.uid.toLowerCase(), finding]));
  const taken = new Map();
  for (const fix of state.fixes.filter(entry => entry.round === round.n)) for (const uid of fix.findings) taken.set(uid, fix.id);

  if (command === 'list') {
    return {
      ok: true,
      planId,
      round: round.n,
      cards: state.fixes.filter(fix => fix.round === round.n).map(fix => ({ id: fix.id, disposition: fix.disposition, status: fix.status, findings: fix.findings, loci: fix.loci })),
      uncarded: uncarded(state, round, thresholds),
    };
  }

  const context = { round, findingsByUid, taken, state, resolve: locusResolver(root, state, round) };
  const errors = [];

  if (command === 'add') {
    const input = await readJsonInput(options);
    const cards = Array.isArray(input) ? input : [input];
    if (cards.length === 0) throw new CliError('no cards given');
    const built = [];
    const claimed = new Map();
    cards.forEach((raw, i) => {
      const label = `card #${i + 1}`;
      const card = buildCard(raw || {}, context, errors, label);
      if (!card) return;
      for (const uid of card.findings) {
        if (claimed.has(uid)) errors.push(`${label}: finding ${uid} is also covered by ${claimed.get(uid)} in this batch`);
        claimed.set(uid, label);
      }
      built.push(card);
    });
    if (errors.length > 0) throw new CliError(`nothing was added: ${errors.length} problem(s)`, 2, { errors });
    const added = [];
    for (const card of built) {
      const id = `F-${state.fixes.length + 1}`;
      state.fixes.push({ id, round: round.n, ...card, status: statusOf(card), createdAt: new Date().toISOString() });
      added.push({ id, disposition: card.disposition, findings: card.findings });
    }
    round.closed = false;
    saveState(root, state);
    const left = uncarded(state, round, thresholds);
    return {
      ok: true,
      planId,
      round: round.n,
      added,
      uncarded: left,
      next: left.length > 0 ? `${left.length} finding(s) still need a card: ${left.join(', ')}` : `Every finding has a card. Run: node gate.mjs begin ${planId}`,
    };
  }

  if (command === 'update') {
    const patch = await readJsonInput(options);
    if (!patch || !patch.id) throw new CliError('an update needs "id" (for example "F-3")');
    const existing = state.fixes.find(fix => fix.id.toLowerCase() === String(patch.id).toLowerCase());
    if (!existing) throw new CliError(`unknown card "${patch.id}"`);
    if (existing.round !== round.n && isOpenQuestion(existing)) {
      // Only the answer is new. An edit that follows from it belongs to the round in which it is made.
      const { id, answered, answer, userDecision, ...rest } = patch;
      if (Object.keys(rest).length > 0 || !((answered === true && filled(answer)) || filled(userDecision))) {
        throw new CliError(
          `${existing.id} is an open question of round ${existing.round}: record what the user said ("answered": true, "answer": "..."). ` +
            `If the plan has to change because of it, add a card of this round with "answers": "${existing.id}"`
        );
      }
      if (answered === true && filled(answer)) Object.assign(existing, { answered: true, answer: answer.trim() });
      if (filled(userDecision)) existing.userDecision = userDecision.trim();
      Object.assign(existing, { status: statusOf(existing), updatedAt: new Date().toISOString() });
      round.closed = false;
      saveState(root, state);
      return { ok: true, planId, round: round.n, updated: { id: existing.id, disposition: existing.disposition, status: existing.status }, uncarded: uncarded(state, round, thresholds) };
    }
    if (existing.round !== round.n) {
      throw new CliError(`${existing.id} belongs to round ${existing.round} and is settled history; to overturn it, add a new card with "reopens": "${existing.id}"`);
    }
    const merged = { ...existing, ...patch, id: existing.id };
    const card = buildCard(merged, context, errors, existing.id);
    if (errors.length > 0 || !card) throw new CliError(`${existing.id} was not updated: ${errors.length} problem(s)`, 2, { errors });
    for (const key of Object.keys(existing)) if (!['id', 'round', 'createdAt'].includes(key)) delete existing[key];
    Object.assign(existing, card, { status: statusOf(card), updatedAt: new Date().toISOString() });
    round.closed = false;
    saveState(root, state);
    return { ok: true, planId, round: round.n, updated: { id: existing.id, disposition: existing.disposition, status: existing.status }, uncarded: uncarded(state, round, thresholds) };
  }

  throw new CliError(`unknown command "${command}"\n${HELP}`);
});
