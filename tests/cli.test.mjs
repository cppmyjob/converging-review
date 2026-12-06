// End-to-end run of the scripts on a synthetic plan: three rounds with a fix phase and a fix gate,
// reviewer and verifier outputs supplied as files. No model is involved.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'converging-review', 'scripts');
const TICKS4 = '````';

// Canonical spelling: on Windows the temp folder may come back in its short 8.3 form.
const work = realpathSync.native(mkdtempSync(join(tmpdir(), 'cr-cli-')));
const stateDir = join(work, 'state');
const planDir = join(work, 'change-7');
// Mark the work folder as the project, whatever markers its ancestors happen to carry.
mkdirSync(join(work, '.claude'));

function run(script, args, input, env = {}) {
  const result = spawnSync(process.execPath, [join(SCRIPTS, script), ...args], {
    cwd: work,
    env: { ...process.env, CR_STATE_DIR: stateDir, ...env },
    input,
    encoding: 'utf-8',
  });
  let json = null;
  try {
    json = JSON.parse(result.stdout);
  } catch {
    /* some commands print text */
  }
  return { code: result.status, json, stdout: result.stdout, stderr: result.stderr };
}

function write(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, 'utf-8');
}

// The verifier runs once per round by default. A project that wants every repair verified
// raises the limit through CR_THRESHOLDS; the tests of that path run the scripts this way.
const twoRunsFile = join(work, 'two-verifier-runs.json');
write(twoRunsFile, JSON.stringify({ gateMaxIterations: 2 }));
const runWithSecondVerifierRun = (script, args, input) => run(script, args, input, { CR_THRESHOLDS: twoRunsFile });

const edit = (file, from, to) => {
  const path = join(planDir, file);
  const before = readFileSync(path, 'utf-8');
  assert.ok(before.includes(from), `"${from}" not found in ${file}`);
  write(path, before.replace(from, to));
};

function reviewerOutput(agent, round, findings) {
  const high = findings.filter(f => f.confidence === 'HIGH').length;
  const clar = findings.filter(f => /CLARIF/.test(f.bucket)).length;
  const body = JSON.stringify({ _marker: 'self-critique-final', agent, round, counters: { final_high: high, claims_checked: 3 }, findings }, null, 1);
  return `Findings follow.\n\n${TICKS4}json\n${body}\n${TICKS4}\n\nSelf-critique log: auto-rejected=0, kept=${findings.length - clar}, to-CLARIFICATION=${clar}, final HIGH=${high}, MED=${findings.length - clar - high}, LOW=0\n`;
}

function gateOutput(round, iteration, cards, collateral = []) {
  const body = JSON.stringify({ _marker: 'fix-gate-final', round, iteration, cards, collateral }, null, 1);
  return `Verdicts follow.\n\n${TICKS4}json\n${body}\n${TICKS4}\n`;
}

/** Save the four reviewer outputs of the open round. */
function saveOutputs(begin, byAgent) {
  const names = { av: 'artefact-verifier', lc: 'logic-contradictions', cm: 'completeness', pm: 'pre-mortem' };
  for (const agent of Object.keys(begin.reviewers)) {
    write(begin.reviewers[agent].saveOutputTo, reviewerOutput(names[agent], begin.round, byAgent[agent] || []));
  }
}

/** The figures of one line of the progress grid, one per round. */
function gridLine(progress, label) {
  const line = progress.split('\n').find(entry => entry.trim().startsWith(label));
  assert.ok(line, `the progress grid has no line "${label}"`);
  return line.trim().slice(label.length).trim().split(/\s+/);
}

test.after(() => rmSync(work, { recursive: true, force: true }));

test('a review runs from the first round to convergence', async t => {
  write(join(planDir, 'proposal.md'), '## Why\nUsers cannot retry a failed upload.\n\n## Changelog\n\n### v2\nold history that reviewers must not see\n');
  write(
    join(planDir, 'design.md'),
    '## Context\nA failed upload leaves the form locked.\n\n## Decisions\n\n### D1 — Retry policy\nThe client retries three times through `RetryPolicy`.\n\n### D2 — Unlock\nThe form unlocks after the last retry.\n'
  );
  write(
    join(planDir, 'tasks.md'),
    '## 1. Client\n- [ ] 1.1 Add `RetryPolicy` with three attempts\n- [ ] 1.2 Unlock the form in `UploadForm.onError`\n\n## 2. Checks\n- [ ] 2.1 Test that the form unlocks after three attempts\n'
  );

  let begin;
  await t.test('round 1 is staged without the Changelog and with a place index', () => {
    const result = run('begin.mjs', [planDir]);
    assert.equal(result.code, 0, result.stderr);
    begin = result.json;
    assert.equal(begin.planId, 'change-7');
    assert.equal(begin.round, 1);
    assert.deepEqual(begin.sourceFiles, ['proposal.md', 'design.md', 'tasks.md']);
    assert.equal(begin.contextSectionPresent, true);
    assert.match(begin.warnings.join(' '), /Changelog/);
    assert.ok(!readFileSync(begin.planFile, 'utf-8').includes('old history'));

    const context = readFileSync(join(begin.stateDir, 'ctx.r1.av.md'), 'utf-8');
    assert.match(context, /`tasks#1\.2` — 1\.2 Unlock the form/);
    assert.match(context, /`design#d1` — D1 — Retry policy/);
    assert.ok(!context.includes('Settled decisions'));
    assert.ok(!context.includes('Changed since the previous round'));
    // The staged copy lives in the state folder: the reviewer is told where the real files are.
    assert.ok(context.includes(`**Project folder**: ${work}\n`), context.split('\n').find(line => line.includes('Project folder')));
    assert.ok(context.includes(`**Plan source files**: ${planDir} — proposal.md, design.md, tasks.md`));
    assert.equal(begin.reviewers.av.agentType, 'cr-artefact-verifier');
    assert.ok(begin.reviewers.lc.prompt.includes(begin.planFile));
  });

  await t.test('a reviewer whose findings are lost is sent back, nothing is recorded', () => {
    saveOutputs(begin, {});
    write(begin.reviewers.lc.saveOutputTo, `${TICKS4}json\n{ "_marker": "self-critique-final", "findings": [ {"id": "LC-1" "confidence": "MED"} ] }\n${TICKS4}\nSelf-critique log: auto-rejected=0, kept=1, to-CLARIFICATION=0, final HIGH=0, MED=1, LOW=0\n`);
    const result = run('record.mjs', ['change-7']);
    assert.equal(result.code, 3);
    assert.deepEqual(result.json.redispatch, ['lc']);
    assert.match(result.json.reasons.lc, /cannot be recovered/);
    assert.equal(run('state.mjs', ['show', 'change-7']).json.rounds.length, 0);
  });

  await t.test('round 1 is recorded: a blocker, a remark, a question', () => {
    saveOutputs(begin, {
      av: [{ id: 'AV-1', locus: ['tasks#1.2', 'design#d2'], section: 'tasks 1.2 / D2', test: 'Claim-unresolvable', confidence: 'HIGH', bucket: 'MUST-FIX', claim: 'UploadForm has no onError handler; the hook is onFailure.', quote: 'Unlock the form in `UploadForm.onError`', evidence: ['src/UploadForm.ts:41 — onFailure(error) {'], fix: 'Name onFailure in task 1.2 and in D2.', reopens: null }],
      lc: [{ id: 'LC-1', locus: ['tasks#2.1'], section: 'tasks 2.1', test: 'Internal-contradiction', confidence: 'MED', bucket: 'SHOULD-DEFER', claim: 'The test should also cover a fourth attempt.', quote: 'after three attempts', evidence: [], fix: 'Add a fourth attempt.', reopens: null }],
      pm: [{ id: 'PM-C1', locus: ['design#d1'], section: 'D1', test: 'Evidence', bucket: 'REQUIRES CLARIFICATION', confidence: 'MED', question: 'Should retries back off?', options: ['Fixed delay', 'Exponential'], recommended: 'Fixed delay', default: 'Fixed delay' }],
    });
    const result = run('record.mjs', ['change-7']);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.json.verdict.decision, 'fix');
    assert.deepEqual(result.json.counts, { mustFix: 1, shouldDefer: 1, clarifications: 1, actionable: 2, rejectedRelitigation: 0, autoRejected: 0 });
    assert.deepEqual(result.json.findings.map(f => f.uid), ['r1.AV-1', 'r1.LC-1', 'r1.PM-C1']);
    assert.equal(result.json.clarifications[0].question, 'Should retries back off?');
    assert.equal(result.json.fixPlan.groups.length, 3);
    assert.equal(result.json.fixPlan.groups[0].hasMustFix, true);
    assert.deepEqual(result.json.fixPlan.groups.map(group => group.overlaps), [[], [], []]);
    // A question is tied to its group, so the same question from two reviewers is asked once.
    const asked = result.json.fixPlan.groups.find(group => group.findings.includes('r1.PM-C1'));
    assert.equal(result.json.clarifications[0].group, asked.group);
    assert.equal(result.json.findings.find(f => f.uid === 'r1.PM-C1').claim, 'Should retries back off?');
    // The progress report comes with the round: the fix columns of the round are still open.
    assert.match(result.json.progress, /^\*\*change-7\*\* · round 1 · limit 12 · trend: N\/A \(round 1\)\n/);
    assert.deepEqual(gridLine(result.json.progress, 'MUST-FIX'), ['1']);
    assert.deepEqual(gridLine(result.json.progress, 'Questions'), ['1']);
    assert.deepEqual(gridLine(result.json.progress, 'applied'), ['…']);
    assert.deepEqual(gridLine(result.json.progress, 'Plan lines'), ['27']);
    assert.match(result.json.progress, /- \*\*Advice:\*\* continue — deal with the 3 findings of round 1, then run the next round\./);
  });

  await t.test('the next round cannot start and the gate does not open while findings have no card', () => {
    const next = run('begin.mjs', ['--id', 'change-7']);
    assert.equal(next.code, 2);
    assert.match(next.json.error, /not closed/);
    const gate = run('gate.mjs', ['begin', 'change-7']);
    assert.equal(gate.json.next, 'resolve-blocking');
    assert.match(gate.json.blocking.join(' '), /findings without a card: r1\.AV-1, r1\.LC-1, r1\.PM-C1/);
  });

  await t.test('a card is refused unless it says what it rests on', () => {
    const bad = run('fix.mjs', ['add', 'change-7'], JSON.stringify([{ findings: ['r1.AV-1'], disposition: 'applied', loci: ['tasks#1.2'], decision: 'Task 1.2 names onFailure.' }, { findings: ['r1.LC-1'], disposition: 'rejected', reason: 'No.' }]));
    assert.equal(bad.code, 2);
    assert.equal(bad.json.errors.length, 2);
    assert.match(bad.json.errors[0], /needs "evidence"/);
    assert.equal(run('fix.mjs', ['list', 'change-7']).json.cards.length, 0);
  });

  await t.test('cards are added from a file', () => {
    const cards = join(work, 'cards.json');
    write(cards, JSON.stringify([
      { findings: ['r1.AV-1'], disposition: 'applied', loci: ['tasks#1.2', 'design D2'], decision: 'Task 1.2 and D2 name the real hook, UploadForm.onFailure.', evidence: ['src/UploadForm.ts:41 — onFailure(error) {'], terms: ['onError'] },
      { findings: ['r1.LC-1'], disposition: 'rejected', reason: 'D1 fixes the number of attempts at three; a fourth attempt does not exist.', evidence: ['plan: design#d1 "retries three times"'] },
      { findings: ['r1.PM-C1'], disposition: 'needs-user', question: 'Should retries back off?' },
    ]));
    const result = run('fix.mjs', ['add', 'change-7', '--file', cards]);
    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(result.json.added.map(card => card.id), ['F-1', 'F-2', 'F-3']);
    assert.deepEqual(result.json.uncarded, []);
  });

  await t.test('the gate blocks an applied card that changed nothing, and an edit no card accounts for', () => {
    const idle = run('gate.mjs', ['begin', 'change-7']);
    assert.equal(idle.json.next, 'resolve-blocking');
    assert.match(idle.json.blocking.join(' '), /F-1 is marked applied but nothing changed/);

    edit('tasks.md', 'Unlock the form in `UploadForm.onError`', 'Unlock the form in `UploadForm.onFailure`');
    edit('design.md', 'The form unlocks after the last retry.', 'The form unlocks in `UploadForm.onFailure` after the last retry.');
    edit('tasks.md', 'Add `RetryPolicy` with three attempts', 'Add `RetryPolicy` with three attempts and jitter');
    const stray = run('gate.mjs', ['begin', 'change-7']);
    assert.equal(stray.json.next, 'resolve-blocking');
    // The stray edit sits on the line next to the legitimate one, inside the same hunk.
    assert.match(stray.json.blocking.join(' '), /no applied card accounts for, at: tasks#1\.1 \(1 hunk/);
    assert.match(stray.json.unattributed[0], /three attempts and jitter/);

    edit('tasks.md', 'three attempts and jitter', 'three attempts');
  });

  let gate;
  await t.test('with no blocking flag the verifier gets the cards and their diffs', () => {
    gate = run('gate.mjs', ['begin', 'change-7']).json;
    assert.equal(gate.next, 'dispatch');
    assert.deepEqual(gate.blocking, []);
    assert.deepEqual(gate.cardsToVerify, ['F-1', 'F-2']);
    assert.equal(gate.verifier.agentType, 'cr-fix-verifier');
    assert.deepEqual(gate.stats, { hunks: 2, addedLines: 2, replacedLines: 2, refixLines: 0 });
    const context = readFileSync(join(begin.stateDir, 'gate.r1.1.md'), 'utf-8');
    assert.match(context, /### F-1 — applied — findings r1\.AV-1/);
    assert.match(context, /@@ tasks#1\.2 — tasks\.md:3 @@/);
    assert.match(context, /- - \[ \] 1\.2 Unlock the form in `UploadForm\.onError`/);
    assert.match(context, /\+ - \[ \] 1\.2 Unlock the form in `UploadForm\.onFailure`/);
    // Context lines of a hunk never come from the neighbouring file.
    assert.match(context, /\+ The form unlocks in `UploadForm\.onFailure` after the last retry\.\n {4}@@ tasks#1\.2/);
    assert.match(context, /### F-2 — rejected — findings r1\.LC-1/);
    assert.ok(!context.includes('F-3'));
    assert.ok(context.includes(`**Project folder**: ${work}\n`));
    assert.ok(!context.includes('repeat run'));
  });

  await t.test('a failed card is repaired and closed without a second verifier run; an open question holds the round', () => {
    write(gate.verifier.saveOutputTo, gateOutput(1, 1, [{ card: 'F-1', verdict: 'PASS', reason: 'Matches src/UploadForm.ts:41.' }, { card: 'F-2', verdict: 'FAIL', reason: 'The rejection cites no line of the plan.' }]));
    const first = run('gate.mjs', ['record', 'change-7']).json;
    assert.equal(first.next, 'repair');
    assert.deepEqual(first.failed, [{ card: 'F-2', reason: 'The rejection cites no line of the plan.' }]);
    assert.equal(first.verifierRunsLeft, 0);
    assert.match(first.message, /The verifier runs once per round, so the repair is not checked again/);

    // Until a repair is recorded the verifier's objection stands: the round cannot simply be closed.
    const ignored = run('gate.mjs', ['begin', 'change-7']).json;
    assert.equal(ignored.next, 'escalate');
    assert.deepEqual(ignored.failed, [{ card: 'F-2', reason: 'The rejection cites no line of the plan.' }]);

    const update = run('fix.mjs', ['update', 'change-7'], JSON.stringify({ id: 'F-2', evidence: ['plan: design.md D1 — "The client retries three times through `RetryPolicy`."'] }));
    assert.equal(update.json.updated.status, 'pending-gate');
    const again = run('gate.mjs', ['begin', 'change-7']).json;
    // No second run: the repaired card is closed as unverified. The open question still holds the round.
    assert.equal(again.next, 'ask-user');
    assert.deepEqual(again.closedUnverified, ['F-2']);
    assert.ok(!existsSync(join(begin.stateDir, 'gate.r1.2.md')), 'a second verifier run was prepared');
    assert.match(again.progress, /- \*\*Open:\*\* 1 question to you \(F-3\) · 1 fix changed after the gate ran and not checked again \(F-2\)\n/);
    assert.match(again.progress, /- \*\*Advice:\*\* answer the 1 open question; the review cannot finish while it is open\./);

    run('fix.mjs', ['update', 'change-7'], JSON.stringify({ id: 'F-3', answered: true, answer: 'Fixed delay; no plan change.' }));
    const closed = run('gate.mjs', ['begin', 'change-7']).json;
    assert.equal(closed.next, 'next-round');
    assert.match(closed.message, /F-2 was changed after the fix verifier ran and not checked again; the reviewers of the next round are told to look there first/);
    // The round is over: its column is complete and the advice names the next step.
    for (const [label, value] of [['applied', '1'], ['rejected', '1'], ['deferred', '0'], ['Gate sent back', '1'], ['Re-edited fix lines', '0'], ['Minutes', '<1']]) {
      assert.deepEqual(gridLine(closed.progress, label), [value], label);
    }
    assert.match(closed.progress, /- \*\*Open:\*\* 1 fix changed after the gate ran and not checked again \(F-2\)\n/);
    assert.match(closed.progress, /- \*\*Advice:\*\* continue — run round 2: it checks the 1 fix the gate did not verify\./);
    assert.deepEqual(closed.fixSummary, { applied: 1, rejected: 1, deferred: 0, openQuestions: 0, addedLines: 2, replacedLines: 2, refixLines: 0, hunks: 2, gateIterations: 1, unverified: 1 });
  });

  await t.test('round 2 tells reviewers what changed and what is settled', () => {
    begin = run('begin.mjs', ['--id', 'change-7']).json;
    assert.equal(begin.round, 2);
    assert.equal(begin.changedPlaces, 2);
    // While the reviewers are at work the report shows the round as open.
    const waiting = run('state.mjs', ['progress', 'change-7']).stdout;
    assert.match(waiting, /^\*\*change-7\*\* · round 2 in review · limit 12 · /);
    assert.match(waiting, /\n +R1 +R2\n/);
    assert.deepEqual(gridLine(waiting, 'MUST-FIX'), ['1', '…']);
    assert.deepEqual(gridLine(waiting, 'Plan lines'), ['27', '27']);
    assert.match(waiting, /- \*\*Advice:\*\* wait — the reviewers of round 2 are at work\./);
    const context = readFileSync(join(begin.stateDir, 'ctx.r2.lc.md'), 'utf-8');
    assert.match(context, /## Changed since the previous round[\s\S]*`tasks#1\.2` \(\+1\/−1 lines\)/);
    assert.match(context, /\[F-1 · round 1 · applied\] `tasks#1\.2`, `design#d2` — Task 1\.2 and D2 name the real hook/);
    assert.match(context, /\[F-2 · round 1 · rejected · NOT verified by the gate\] findings r1\.LC-1 — rejected: D1 fixes the number of attempts/);
    assert.match(context, /\[F-3 · round 1 · needs-user\] question: Should retries back off\? — answered: Fixed delay/);
    // The reviewers are pointed at what the single verifier run did not get to check.
    assert.match(context, /## Check these first: fixes the fix gate did not verify\n[^\n]+\n\n- F-2 \(rejected\) — the verifier's objection before the repair: The rejection cites no line of the plan\.\n/);
    assert.ok(context.indexOf('## Check these first') < context.indexOf('## Settled decisions'));
  });

  await t.test('an opinion about a settled fix is set aside; a new defect in the same place is not', () => {
    saveOutputs(begin, {
      lc: [{ id: 'LC-1', locus: ['tasks#1.2'], section: 'tasks 1.2', test: 'Internal-contradiction', confidence: 'MED', bucket: 'SHOULD-DEFER', claim: 'onFailure would read better as onError.', quote: 'onFailure', evidence: [], fix: 'Rename back.', reopens: 'F-1' }],
      cm: [{ id: 'CM-1', locus: ['tasks#1.2'], section: 'tasks 1.2', test: 'Bug-recurrence', confidence: 'HIGH', bucket: 'MUST-FIX', claim: 'onFailure runs before the last retry, so the form unlocks too early.', quote: 'Unlock the form in `UploadForm.onFailure`', evidence: ['src/UploadForm.ts:44 — called on every failed attempt'], fix: 'Unlock only when the policy is exhausted.', reopens: null }],
    });
    const result = run('record.mjs', ['change-7']).json;
    assert.equal(result.counts.rejectedRelitigation, 1);
    assert.equal(result.counts.mustFix, 1);
    assert.equal(result.findings.find(f => f.uid === 'r2.LC-1').bucket, 'REJECTED-RELITIGATION');
    assert.deepEqual(result.fixPlan.groups.map(group => group.findings), [['r2.CM-1']]);
  });

  await t.test('re-editing text written by an earlier fix has to be declared', () => {
    run('fix.mjs', ['add', 'change-7'], JSON.stringify([{ findings: ['r2.CM-1'], disposition: 'applied', loci: ['tasks#1.2'], decision: 'Task 1.2 unlocks only when RetryPolicy is exhausted.', evidence: ['src/UploadForm.ts:44 — onFailure is called on every failed attempt'] }]));
    edit('tasks.md', 'Unlock the form in `UploadForm.onFailure`', 'Unlock the form in `UploadForm.onFailure` once `RetryPolicy` is exhausted');
    const blocked = run('gate.mjs', ['begin', 'change-7']).json;
    assert.equal(blocked.next, 'resolve-blocking');
    assert.match(blocked.blocking.join(' '), /re-edit of text written by F-1 \(after round 1\) at tasks#1\.2, covered by F-4/);
    assert.equal(blocked.stats.refixLines, 1);

    const bad = run('fix.mjs', ['update', 'change-7'], JSON.stringify({ id: 'F-4', amends: 'F-9' }));
    assert.equal(bad.code, 2);
    run('fix.mjs', ['update', 'change-7'], JSON.stringify({ id: 'F-4', amends: 'F-1' }));
    const open = run('gate.mjs', ['begin', 'change-7']).json;
    assert.equal(open.next, 'dispatch');
    const context = readFileSync(join(begin.stateDir, 'gate.r2.1.md'), 'utf-8');
    assert.match(context, /Amends earlier fix F-1/);
    write(open.verifier.saveOutputTo, gateOutput(2, 1, [{ card: 'F-4', verdict: 'PASS', reason: 'ok' }]));
    assert.equal(run('gate.mjs', ['record', 'change-7']).json.next, 'next-round');
  });

  await t.test('a settled card of an earlier round cannot be rewritten', () => {
    const result = run('fix.mjs', ['update', 'change-7'], JSON.stringify({ id: 'F-1', decision: 'something else' }));
    assert.equal(result.code, 2);
    assert.match(result.json.error, /settled history/);
  });

  await t.test('a round with nothing to apply converges', () => {
    begin = run('begin.mjs', ['--id', 'change-7']).json;
    assert.equal(begin.round, 3);
    saveOutputs(begin, {});
    const result = run('record.mjs', ['change-7']).json;
    assert.equal(result.verdict.decision, 'converged');
    assert.deepEqual(result.metrics.trajectory.map(entry => entry.mustFix), [1, 1, 0]);
    assert.match(result.progress, /- \*\*Advice:\*\* stop — the plan is ready/);
  });

  await t.test('state can be inspected and the ledger is readable', () => {
    const show = run('state.mjs', ['show', 'change-7']).json;
    assert.deepEqual(show.rounds.map(entry => entry.closed), [true, true, true]);
    assert.equal(show.rounds[1].fix.refixLines, 1);
    assert.deepEqual(show.lastRound.uncardedFindings, []);

    // The progress report: a grid with one column per round, what is open, the advice.
    const progress = run('state.mjs', ['progress', 'change-7']).stdout;
    assert.match(progress, /^\*\*change-7\*\* · round 3 · limit 12 · trend: converging\n/);
    // The grid is fenced, so the terminal keeps its columns.
    assert.match(progress, /\n\n```text\n +R1 +R2 +R3\nFound\n/);
    const expected = {
      // Round 1: a blocker applied, a remark rejected, a question answered; the gate sent one card back.
      // Round 2: the finding is in a place round 1 already flagged, and its fix rewrote a line of an earlier fix.
      'MUST-FIX': ['1', '1', '0'],
      'SHOULD-DEFER': ['1', '0', '0'],
      Questions: ['1', '0', '0'],
      'in repeat places': ['—', '1', '0'],
      applied: ['1', '1', '0'],
      rejected: ['1', '0', '0'],
      deferred: ['0', '0', '0'],
      'Gate sent back': ['1', '0', '0'],
      'Re-edited fix lines': ['0', '1', '0'],
      'Plan lines': ['27', '27', '27'],
      Minutes: ['<1', '<1', '<1'],
    };
    for (const [label, values] of Object.entries(expected)) assert.deepEqual(gridLine(progress, label), values, label);
    assert.match(progress, /- \*\*Most flagged places:\*\* `tasks#1\.2` \(rounds 1, 2\)\n/);
    assert.match(progress, /- \*\*Advice:\*\* stop — the plan is ready/);
    assert.ok(!progress.includes('**Open:**'));

    const ledger = run('state.mjs', ['ledger', 'change-7']).stdout;
    assert.ok(ledger.includes(progress.trimEnd()), 'the ledger opens with the same progress report');
    assert.match(ledger, /\[F-4 · round 2 · applied\]/);
    assert.equal(readFileSync(show.ledgerFile, 'utf-8'), ledger);
    assert.deepEqual(run('state.mjs', ['list']).json.plans.map(plan => plan.planId), ['change-7']);
  });

  await t.test('ripple finds every place that states the same thing', () => {
    const byTerm = run('ripple.mjs', ['change-7', '--term', 'RetryPolicy']).json;
    assert.equal(byTerm.results[0].occurrences, 3);
    assert.deepEqual(byTerm.results[0].places, ['design#d1', 'tasks#1.1', 'tasks#1.2']);
    assert.equal(byTerm.results[0].hits[0].file, 'design.md');
    assert.equal(byTerm.results[0].hits[0].line, 7);

    // Options may come before the plan id, and a term may be given more than once.
    const reordered = run('ripple.mjs', ['--term', 'RetryPolicy', '--term', 'three attempts', 'change-7']).json;
    assert.deepEqual(reordered.results.map(entry => [entry.term, entry.occurrences]), [['RetryPolicy', 3], ['three attempts', 2]]);

    const byLocus = run('ripple.mjs', ['change-7', '--locus', 'tasks 1.2']).json;
    assert.equal(byLocus.locus, 'tasks#1.2');
    const shared = Object.fromEntries(byLocus.sharedTerms.map(entry => [entry.term, entry.places]));
    assert.deepEqual(shared['UploadForm.onFailure'], ['design#d2']);
    assert.deepEqual(shared.RetryPolicy, ['design#d1', 'tasks#1.1']);
  });
});

test('one plan id cannot silently serve two different plans', () => {
  const other = join(work, 'elsewhere', 'change-7');
  write(join(other, 'tasks.md'), '## 1. Other\n- [ ] 1.1 Something else\n');
  const result = run('begin.mjs', [other]);
  assert.equal(result.code, 4);
  assert.match(result.json.error, /already belongs to a plan in/);
});

test('one verifier run: a repaired fix goes to the next round marked as unverified', () => {
  const dir = join(work, 'single-run');
  const plan = (stepOne, stepTwo = 'Tell the user when the export is ready.') => `## Context\nThe export times out.\n\n## Step 1\n${stepOne}\n\n## Step 2\n${stepTwo}\n`;
  write(join(dir, 'plan.md'), plan('Raise the timeout to 30 seconds.'));
  const begin = run('begin.mjs', [join(dir, 'plan.md'), '--id', 'single-run']).json;
  saveOutputs(begin, { av: [{ id: 'AV-1', locus: ['step-1'], section: 'Step 1', test: 'Claim-unresolvable', confidence: 'HIGH', bucket: 'MUST-FIX', claim: 'The timeout is set in minutes, not seconds.', quote: '30 seconds', evidence: ['config/export.yaml:3 — timeoutMinutes: 1'], fix: 'Use minutes.', reopens: null }] });
  assert.equal(run('record.mjs', ['single-run']).json.verdict.decision, 'fix');
  run('fix.mjs', ['add', 'single-run'], JSON.stringify([{ findings: ['r1.AV-1'], disposition: 'applied', loci: ['step-1'], decision: 'Step 1 raises the timeout to 2 minutes.', evidence: ['config/export.yaml:3 — timeoutMinutes: 1'] }]));
  write(join(dir, 'plan.md'), plan('Raise the timeout to 2 minutes.'));

  const gate = run('gate.mjs', ['begin', 'single-run']).json;
  assert.equal(gate.next, 'dispatch');
  write(gate.verifier.saveOutputTo, gateOutput(1, 1, [{ card: 'F-1', verdict: 'FAIL', reason: 'The setting is capped at 1 minute.' }], [{ locus: 'step-2', issue: 'Step 2 still promises nothing about the new limit.' }]));
  const recorded = run('gate.mjs', ['record', 'single-run']).json;
  assert.equal(recorded.next, 'repair');
  assert.equal(recorded.verifierRunsLeft, 0);

  // The repair answers the failed card and the collateral defect, and is recorded on the card.
  write(join(dir, 'plan.md'), plan('Raise the cap and the timeout to 2 minutes.', 'Tell the user, within 2 minutes, when the export is ready.'));
  const update = run('fix.mjs', ['update', 'single-run'], JSON.stringify({ id: 'F-1', loci: ['step-1', 'step-2'], decision: 'Step 1 raises the cap and the timeout to 2 minutes; step 2 states the same limit.' }));
  assert.equal(update.code, 0, update.stderr);
  const closed = run('gate.mjs', ['begin', 'single-run']).json;
  assert.equal(closed.next, 'next-round');
  assert.deepEqual(closed.closedUnverified, ['F-1']);
  assert.equal(closed.fixSummary.unverified, 1);
  assert.equal(closed.fixSummary.gateIterations, 1);
  // The failed card and the collateral defect: two defects that did not reach the reviewers as they were.
  assert.deepEqual(gridLine(closed.progress, 'Gate sent back'), ['2']);
  // Asking the gate again changes nothing: the recorded repair answered the collateral report.
  assert.equal(run('gate.mjs', ['begin', 'single-run']).json.next, 'next-round');
  assert.match(run('state.mjs', ['ledger', 'single-run']).stdout, /\[F-1 · round 1 · applied · NOT verified by the gate\]/);

  const next = run('begin.mjs', ['--id', 'single-run']).json;
  assert.equal(next.round, 2);
  const context = readFileSync(join(next.stateDir, 'ctx.r2.av.md'), 'utf-8');
  assert.match(context, /- F-1 \(applied, `step-1`, `step-2`\) — the verifier's objection before the repair: The setting is capped at 1 minute\./);

  // Round 2 looked at the repair and found nothing: the review is done and nothing is open.
  saveOutputs(next, {});
  const final = run('record.mjs', ['single-run']).json;
  assert.equal(final.verdict.decision, 'converged');
  assert.ok(!final.progress.includes('**Open:**'));
  assert.match(final.progress, /- \*\*Advice:\*\* stop — the plan is ready/);
});

test('one patch may adjust text of several earlier fixes: each of them has to be declared', () => {
  const dir = join(work, 'two-amends');
  const plan = (stepOne, stepTwo) => `## Context\nThe export times out.\n\n## Step 1\n${stepOne}\n\n## Step 2\n${stepTwo}\n`;
  write(join(dir, 'plan.md'), plan('Raise the timeout to 30 seconds.', 'Tell the user when the export is ready.'));
  let begin = run('begin.mjs', [join(dir, 'plan.md'), '--id', 'two-amends']).json;
  saveOutputs(begin, {
    av: [{ id: 'AV-1', locus: ['step-1'], section: 'Step 1', test: 'Claim-unresolvable', confidence: 'HIGH', bucket: 'MUST-FIX', claim: 'The timeout is set in minutes, not seconds.', quote: '30 seconds', evidence: ['config/export.yaml:3 — timeoutMinutes: 1'], fix: 'Use minutes.', reopens: null }],
    cm: [{ id: 'CM-1', locus: ['step-2'], section: 'Step 2', test: 'Bug-recurrence', confidence: 'MED', bucket: 'SHOULD-DEFER', claim: 'Step 2 does not say how the user is told.', quote: 'Tell the user', evidence: ['plan: step-2 — no channel named'], fix: 'Name the channel.', reopens: null }],
  });
  assert.equal(run('record.mjs', ['two-amends']).json.verdict.decision, 'fix');
  write(join(dir, 'plan.md'), plan('Raise the timeout to 2 minutes.', 'Tell the user by e-mail when the export is ready.'));
  run('fix.mjs', ['add', 'two-amends'], JSON.stringify([
    { findings: ['r1.AV-1'], disposition: 'applied', loci: ['step-1'], decision: 'Step 1 raises the timeout to 2 minutes.', evidence: ['config/export.yaml:3 — timeoutMinutes: 1'] },
    { findings: ['r1.CM-1'], disposition: 'applied', loci: ['step-2'], decision: 'Step 2 tells the user by e-mail.', evidence: ['plan: step-2 — no channel named'] },
  ]));
  let gate = run('gate.mjs', ['begin', 'two-amends']).json;
  assert.equal(gate.next, 'dispatch');
  write(gate.verifier.saveOutputTo, gateOutput(1, 1, [{ card: 'F-1', verdict: 'PASS', reason: 'ok' }, { card: 'F-2', verdict: 'PASS', reason: 'ok' }]));
  assert.equal(run('gate.mjs', ['record', 'two-amends']).json.next, 'next-round');

  // Round 2: one finding about both places; its patch rewrites a line of F-1 and a line of F-2.
  begin = run('begin.mjs', ['--id', 'two-amends']).json;
  saveOutputs(begin, {
    lc: [{ id: 'LC-1', locus: ['step-1', 'step-2'], section: 'Step 1 / Step 2', test: 'Internal-contradiction', confidence: 'MED', bucket: 'SHOULD-DEFER', claim: 'Step 2 promises no time limit although step 1 sets one.', quote: 'Tell the user by e-mail', evidence: ['plan: step-1 — 2 minutes'], fix: 'State the limit in both steps.', reopens: null }],
  });
  assert.equal(run('record.mjs', ['two-amends']).json.verdict.decision, 'fix');
  write(join(dir, 'plan.md'), plan('Raise the timeout to 2 minutes for every export.', 'Tell the user by e-mail, within 2 minutes, when the export is ready.'));
  const card = { findings: ['r2.LC-1'], disposition: 'applied', loci: ['step-1', 'step-2'], decision: 'Both steps state the 2-minute limit.', evidence: ['plan: step-1 — 2 minutes'] };
  assert.equal(run('fix.mjs', ['add', 'two-amends'], JSON.stringify([{ ...card, amends: 'F-1' }])).code, 0);

  // Declaring one of the two earlier cards is not enough.
  const blocked = run('gate.mjs', ['begin', 'two-amends']).json;
  assert.equal(blocked.next, 'resolve-blocking');
  assert.equal(blocked.stats.refixLines, 2);
  assert.equal(blocked.blocking.length, 1);
  assert.match(blocked.blocking[0], /re-edit of text written by F-2 \(after round 1\) at step-2, covered by F-3/);

  // An unknown id in the list is refused; a list of both earlier cards opens the gate.
  assert.equal(run('fix.mjs', ['update', 'two-amends'], JSON.stringify({ id: 'F-3', amends: ['F-1', 'F-9'] })).code, 2);
  assert.equal(run('fix.mjs', ['update', 'two-amends'], JSON.stringify({ id: 'F-3', amends: ['F-1', 'F-2'] })).code, 0);
  gate = run('gate.mjs', ['begin', 'two-amends']).json;
  assert.equal(gate.next, 'dispatch');
  assert.match(readFileSync(join(begin.stateDir, 'gate.r2.1.md'), 'utf-8'), /- Amends earlier fixes F-1, F-2: each of the earlier decisions must still hold after this change\./);
});

test('a threshold override that cannot be read is an error, not a silent default', () => {
  const result = run('state.mjs', ['list'], undefined, { CR_THRESHOLDS: join(work, 'missing.json') });
  assert.equal(result.code, 2);
  assert.match(result.json.error, /CR_THRESHOLDS names a file that cannot be read as JSON/);
});

test('with a second verifier run: a fix that fails twice is settled by the user, not by a third try', () => {
  const dir = join(work, 'stubborn');
  write(join(dir, 'plan.md'), '## Context\nThe export times out.\n\n## Step 1\nRaise the timeout to 30 seconds.\n');
  const begin = runWithSecondVerifierRun('begin.mjs', [join(dir, 'plan.md'), '--id', 'stubborn']).json;
  saveOutputs(begin, { av: [{ id: 'AV-1', locus: ['step-1'], section: 'Step 1', test: 'Claim-unresolvable', confidence: 'HIGH', bucket: 'MUST-FIX', claim: 'The timeout is set in minutes, not seconds.', quote: '30 seconds', evidence: ['config/export.yaml:3 — timeoutMinutes: 1'], fix: 'Use minutes.', reopens: null }] });
  assert.equal(runWithSecondVerifierRun('record.mjs', ['stubborn']).json.verdict.decision, 'fix');
  runWithSecondVerifierRun('fix.mjs', ['add', 'stubborn'], JSON.stringify([{ findings: ['r1.AV-1'], disposition: 'applied', loci: ['step-1'], decision: 'Step 1 raises the timeout to 2 minutes.', evidence: ['config/export.yaml:3 — timeoutMinutes: 1'] }]));
  write(join(dir, 'plan.md'), '## Context\nThe export times out.\n\n## Step 1\nRaise the timeout to 2 minutes.\n');

  for (const iteration of [1, 2]) {
    const gate = runWithSecondVerifierRun('gate.mjs', ['begin', 'stubborn']).json;
    assert.equal(gate.next, 'dispatch');
    assert.equal(gate.iteration, iteration);
    write(gate.verifier.saveOutputTo, gateOutput(1, iteration, [{ card: 'F-1', verdict: 'FAIL', reason: 'The setting is capped at 1 minute.' }]));
    const recorded = runWithSecondVerifierRun('gate.mjs', ['record', 'stubborn']).json;
    assert.equal(recorded.next, iteration === 1 ? 'repair' : 'escalate');
    if (iteration === 1) runWithSecondVerifierRun('fix.mjs', ['update', 'stubborn'], JSON.stringify({ id: 'F-1', decision: 'Step 1 raises the timeout to 2 minutes (the cap is lifted too).' }));
  }
  // No third verifier run.
  const stuck = runWithSecondVerifierRun('gate.mjs', ['begin', 'stubborn']).json;
  assert.equal(stuck.next, 'escalate');
  assert.deepEqual(stuck.failed, [{ card: 'F-1', reason: 'The setting is capped at 1 minute.' }]);
  assert.equal(runWithSecondVerifierRun('begin.mjs', ['--id', 'stubborn']).code, 2);

  const ruled = runWithSecondVerifierRun('fix.mjs', ['update', 'stubborn'], JSON.stringify({ id: 'F-1', userDecision: 'Keep 2 minutes; the cap is being removed separately.' })).json;
  assert.equal(ruled.updated.status, 'settled');
  const closed = runWithSecondVerifierRun('gate.mjs', ['begin', 'stubborn']).json;
  assert.equal(closed.next, 'next-round');
  assert.match(runWithSecondVerifierRun('state.mjs', ['ledger', 'stubborn']).stdout, /\[F-1 · round 1 · applied\].*user decision: Keep 2 minutes/);
  assert.equal(runWithSecondVerifierRun('begin.mjs', ['--id', 'stubborn']).json.round, 2);
});

test('the verifier sees the user\'s answer; with a second run it sees the repair and what it answers', () => {
  const dir = join(work, 'answered');
  const tasks = (first, extra = '') => `## 1. Client\n- [ ] 1.1 Add \`RetryPolicy\` with ${first}\n- [ ] 1.2 Wire it into the form\n\n## 2. Checks\n- [ ] 2.1 Test the last attempt\n${extra}`;
  write(join(dir, 'tasks.md'), tasks('five attempts'));
  const begin = runWithSecondVerifierRun('begin.mjs', [join(dir, 'tasks.md'), '--id', 'answered']).json;
  saveOutputs(begin, {
    lc: [{ id: 'LC-C1', locus: ['tasks#1.1'], section: 'tasks 1.1', test: 'Internal-contradiction', confidence: 'MED', bucket: 'REQUIRES CLARIFICATION', question: 'Three attempts or five?', options: ['Three', 'Five'], recommended: 'Three', default: 'Three' }],
    cm: [{ id: 'CM-1', locus: ['tasks#2'], section: 'tasks 2', test: 'Bug-recurrence', confidence: 'MED', bucket: 'SHOULD-DEFER', claim: 'Nothing checks the pause between attempts.', quote: '2.1 Test the last attempt', evidence: ['plan: tasks#2 — one test only'], fix: 'Add a test.', reopens: null }],
  });
  assert.equal(runWithSecondVerifierRun('record.mjs', ['answered']).json.verdict.decision, 'fix');

  write(join(dir, 'tasks.md'), tasks('three attempts', '- [ ] 2.2 Test the pause\n'));
  const added = runWithSecondVerifierRun('fix.mjs', ['add', 'answered'], JSON.stringify([
    { findings: ['r1.LC-C1'], disposition: 'applied', loci: ['tasks#1.1'], decision: 'Task 1.1 says three attempts.', evidence: ['plan: tasks#2.1 — the test covers the last attempt'], answer: 'Three.' },
    { findings: ['r1.CM-1'], disposition: 'applied', loci: ['tasks#2.2'], decision: 'New test 2.2 checks the pause.', evidence: ['plan: tasks#2 — no test of the pause'] },
  ]));
  assert.equal(added.code, 0, added.stderr);

  const gate = runWithSecondVerifierRun('gate.mjs', ['begin', 'answered']).json;
  assert.equal(gate.next, 'dispatch');
  const context = readFileSync(join(begin.stateDir, 'gate.r1.1.md'), 'utf-8');
  assert.match(context, /Finding r1\.LC-C1 \[MED CLARIFICATION, Internal-contradiction, agent lc\]: Three attempts or five\?/);
  assert.match(context, /- options offered: Three \| Five/);
  assert.match(context, /- User's answer the card rests on: Three\./);
  // Context of a hunk is unchanged text only: the line the other card added is not shown as context.
  // (A plan made of one file has place ids without a file prefix.)
  assert.ok(context.includes('@@ 1.1 — tasks.md:2 @@'));
  const firstHunk = context.slice(context.indexOf('@@ 1.1'), context.indexOf('### F-2'));
  assert.ok(firstHunk.includes('1.2 Wire it into the form'));
  assert.ok(!firstHunk.includes('2.2 Test the pause'));

  write(gate.verifier.saveOutputTo, gateOutput(1, 1, [{ card: 'F-1', verdict: 'PASS', reason: 'Follows the answer.' }, { card: 'F-2', verdict: 'FAIL', reason: 'The plan defines no pause to test.' }], [{ locus: '1.2', issue: 'Task 1.2 does not say where the pause is set.' }]));
  assert.equal(runWithSecondVerifierRun('gate.mjs', ['record', 'answered']).json.next, 'repair');

  write(join(dir, 'tasks.md'), tasks('three attempts and a 2-second pause', '- [ ] 2.2 Test the pause\n'));
  const update = runWithSecondVerifierRun('fix.mjs', ['update', 'answered'], JSON.stringify({ id: 'F-2', loci: ['tasks#2.2', 'tasks#1.1'], decision: 'Task 1.1 defines a 2-second pause and test 2.2 checks it.' }));
  assert.equal(update.code, 0, update.stderr);
  const again = runWithSecondVerifierRun('gate.mjs', ['begin', 'answered']).json;
  assert.equal(again.next, 'dispatch');
  assert.deepEqual(again.cardsToVerify, ['F-2']);
  const repeat = readFileSync(join(begin.stateDir, 'gate.r1.2.md'), 'utf-8');
  assert.match(repeat, /- Verdict of gate iteration 1: FAIL — The plan defines no pause to test\./);
  // Only what changed after the previous run, not the whole fix again.
  const repair = repeat.slice(repeat.indexOf('- What the fixer changed since that run:'), repeat.indexOf('- Places:'));
  assert.match(repair, /- - \[ \] 1\.1 Add `RetryPolicy` with three attempts\n {4}\+ - \[ \] 1\.1 Add `RetryPolicy` with three attempts and a 2-second pause/);
  assert.ok(!repair.includes('2.2 Test the pause'));
  assert.match(repeat, /## Collateral defects the previous run reported[\s\S]*`1\.2` — Task 1\.2 does not say where the pause is set\./);

  write(again.verifier.saveOutputTo, gateOutput(1, 2, [{ card: 'F-2', verdict: 'PASS', reason: 'The pause is defined and tested.' }]));
  assert.equal(runWithSecondVerifierRun('gate.mjs', ['record', 'answered']).json.next, 'next-round');
  assert.match(runWithSecondVerifierRun('state.mjs', ['ledger', 'answered']).stdout, /\[F-1 · round 1 · applied\] `1\.1` — Task 1\.1 says three attempts\..* — user's answer: Three\./);
});

test('history of the previous skill version can be adopted', () => {
  const legacy = join(work, 'legacy.json');
  // The last imported round still has findings: they are history and must not block the next round.
  write(legacy, JSON.stringify({ canonicalHash: 'abc', rounds: [{ round: 1, findings: [{ id: 'AV-1', agent: 'av', section: 'step 4', test: 'Claim-unresolvable', confidence: 'HIGH', bucket: 'MUST-FIX' }, { id: 'LC-1', agent: 'lc', section: 'step 2', test: 'Internal-contradiction', confidence: 'MED', bucket: 'REQUIRES CLARIFICATION' }] }, { round: 2, findings: [{ id: 'PM-1', agent: 'pm', section: 'step 5', test: 'Evidence', confidence: 'MED', bucket: 'SHOULD-DEFER' }], quarantined: [] }] }));
  const solo = join(work, 'solo', 'rollout.md');
  write(solo, '## Context\nThe rollout stalls.\n\n## Step 1\nDo the thing.\n');

  const adopted = run('state.mjs', ['adopt', 'rollout', legacy]);
  assert.equal(adopted.code, 0, adopted.stderr);
  assert.equal(adopted.json.adoptedRounds, 2);
  const show = run('state.mjs', ['show', 'rollout']).json;
  assert.deepEqual(show.rounds.map(entry => [entry.mustFix, entry.shouldDefer, entry.clarifications]), [[1, 0, 1], [0, 1, 0]]);

  const begin = run('begin.mjs', [solo]);
  assert.equal(begin.code, 0, begin.stderr);
  assert.equal(begin.json.planId, 'rollout');
  assert.equal(begin.json.round, 3);
  assert.ok(existsSync(begin.json.reviewers.pm.saveOutputTo.replace('out.r3.pm.txt', 'ctx.r3.pm.md')));
  assert.equal(run('state.mjs', ['adopt', 'rollout', legacy]).code, 2);
});
