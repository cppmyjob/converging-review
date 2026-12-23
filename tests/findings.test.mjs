import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCaps,
  applyReopenRule,
  extractMarkedJson,
  findingKeys,
  groupForFix,
  isActionable,
  isMustFix,
  isShouldDefer,
  normalizeFinding,
  parseReviewOutput,
} from '../converging-review/scripts/lib/findings.mjs';

const TICKS4 = '````';
const TRAILER = (kept, clar = 0, high = 0, med = 0) =>
  `Self-critique log: auto-rejected=0, kept=${kept}, to-CLARIFICATION=${clar}, final HIGH=${high}, MED=${med}, LOW=0`;
const block = body => `${TICKS4}json\n${body}\n${TICKS4}`;
const marker = findings =>
  JSON.stringify({ _marker: 'self-critique-final', agent: 'artefact-verifier', round: 2, counters: { final_high: 1 }, findings });

const index = {
  loci: [{ id: 'tasks#1.1' }, { id: 'tasks#1.2' }, { id: 'design#d1' }],
  byId: new Map([['tasks#1.1', 'tasks#1.1'], ['tasks#1.2', 'tasks#1.2'], ['design#d1', 'design#d1']]),
};
const normalize = (raw, agent = 'av', taken = new Set()) => normalizeFinding(raw, agent, 2, 0, index, taken);

test('the last marked JSON block is the result; earlier ones are examples', () => {
  const output = [
    'Example of the format:',
    block(marker([{ id: 'AV-9', confidence: 'HIGH', bucket: 'MUST-FIX' }])),
    'Some prose with a ```js\ncode block\n``` in it.',
    block(marker([{ id: 'AV-1', confidence: 'HIGH', bucket: 'MUST-FIX' }, { id: 'AV-2', confidence: 'MED', bucket: 'SHOULD-DEFER' }])),
    TRAILER(2, 0, 1, 1),
  ].join('\n\n');
  const result = parseReviewOutput(output);
  assert.equal(result.ok, true);
  assert.equal(result.source, 'json');
  assert.deepEqual(result.findings.map(f => f.id), ['AV-1', 'AV-2']);
  assert.equal(result.declaredRound, 2);
  assert.deepEqual(result.warnings, []);
});

test('trailing commas are repaired, and the repair is reported', () => {
  const body = '{ "_marker": "self-critique-final", "findings": [ {"id": "AV-1", "confidence": "HIGH", "bucket": "MUST-FIX"}, ], }';
  const result = parseReviewOutput(`${block(body)}\n${TRAILER(1, 0, 1)}`);
  assert.equal(result.ok, true);
  assert.equal(result.findings.length, 1);
  assert.match(result.warnings.join(' '), /repair/);
});

test('an unfenced marker object is still found', () => {
  const result = parseReviewOutput(`Findings below.\n${marker([{ id: 'AV-1', confidence: 'MED', bucket: 'SHOULD-DEFER', claim: 'a {brace} in "text"' }])}\n${TRAILER(1, 0, 0, 1)}`);
  assert.equal(result.ok, true);
  assert.equal(result.findings[0].claim, 'a {brace} in "text"');
});

test('lost findings are never read as "found nothing"', () => {
  // Broken JSON, trailer says two findings were kept: their content is gone, so re-dispatch.
  const broken = '{ "_marker": "self-critique-final", "findings": [ {"id": "AV-1" "confidence": "HIGH"} ] }';
  const lost = parseReviewOutput(`${block(broken)}\n${TRAILER(2, 0, 2)}`);
  assert.equal(lost.ok, false);
  assert.equal(lost.quarantine, true);
  assert.match(lost.reason, /cannot be recovered/);

  // Broken JSON, trailer says nothing was kept: a genuine empty result.
  const empty = parseReviewOutput(`${block(broken)}\n${TRAILER(0)}`);
  assert.equal(empty.ok, true);
  assert.equal(empty.source, 'trailer');
  assert.deepEqual(empty.findings, []);

  assert.equal(parseReviewOutput('I reviewed the plan and it looks fine.').ok, false);
  assert.equal(parseReviewOutput(block('{ "_marker": "self-critique-final", "findings": "none" }')).ok, false);
  // A clarification counted by the trailer is content too.
  assert.equal(parseReviewOutput(`${block(broken)}\n${TRAILER(0, 1)}`).ok, false);
});

test('a block with a different marker is not a review result', () => {
  const gate = JSON.stringify({ _marker: 'fix-gate-final', cards: [] });
  assert.equal(extractMarkedJson(block(gate), 'self-critique-final').value, null);
  assert.deepEqual(extractMarkedJson(block(gate), 'fix-gate-final').value.cards, []);
});

test('buckets follow confidence', () => {
  assert.equal(normalize({ confidence: 'HIGH', bucket: 'MUST-FIX' }).bucket, 'MUST-FIX');
  assert.equal(normalize({ confidence: 'MED', bucket: 'MUST-FIX' }).bucket, 'SHOULD-DEFER');
  assert.equal(normalize({ confidence: 'high', bucket: 'must_fix' }).bucket, 'MUST-FIX');
  assert.equal(normalize({ confidence: 'MED', bucket: 'REQUIRES CLARIFICATION' }).bucket, 'CLARIFICATION');
  assert.equal(normalize({ confidence: 'MED', bucket: 'REQUIRES-CLARIFICATION' }).bucket, 'CLARIFICATION');
  assert.equal(normalize({ confidence: 'LOW', bucket: 'SHOULD-DEFER' }).bucket, 'AUTO-REJECT');
  assert.equal(normalize({ bucket: 'SHOULD-DEFER' }).confidence, 'MED');
  assert.equal(normalize({ confidence: 'MED', severity: 'SHOULD-DEFER' }).bucket, 'SHOULD-DEFER');
});

test('loci are resolved against the index; uids stay unique', () => {
  const taken = new Set();
  const first = normalize({ id: 'AV-1', locus: ['tasks#1.2', 'Design D1', 'nowhere'], confidence: 'HIGH', bucket: 'MUST-FIX', claim: 'x' }, 'av', taken);
  assert.deepEqual(first.locus, ['tasks#1.2', 'design#d1']);
  assert.equal(first.uid, 'r2.AV-1');
  assert.match(first.warnings.join(' '), /unknown locus id\(s\): nowhere/);

  const second = normalize({ id: 'AV-1', locus: 'tasks#1.1', confidence: 'MED', bucket: 'SHOULD-DEFER', claim: 'y' }, 'lc', taken);
  assert.equal(second.uid, 'r2.AV-1~2');
  assert.deepEqual(second.locus, ['tasks#1.1']);

  const bare = normalize({ confidence: 'MED', bucket: 'SHOULD-DEFER', section: 'somewhere' }, 'pm', taken);
  assert.equal(bare.uid, 'r2.PM-1');
  assert.match(bare.warnings.join(' '), /no locus id resolved/);
  assert.match(bare.warnings.join(' '), /no "claim"/);
});

test('caps move overflow to SHOULD-DEFER but keep it counted as a blocker', () => {
  const findings = Array.from({ length: 7 }, (_, i) =>
    normalizeFinding({ id: `AV-${i + 1}`, locus: 'tasks#1.1', confidence: 'HIGH', bucket: 'MUST-FIX', claim: 'c' }, 'av', 1, i, index, new Set())
  );
  findings.push(normalizeFinding({ id: 'LC-1', locus: 'tasks#1.2', confidence: 'MED', bucket: 'SHOULD-DEFER', claim: 'c' }, 'lc', 1, 0, index, new Set()));
  const overflow = applyCaps(findings, { av: 5, lc: 3, cm: 3, pm: 3 });
  assert.deepEqual(overflow, [{ agent: 'av', count: 2 }]);
  assert.equal(findings.filter(f => f.bucket === 'MUST-FIX').length, 5);
  assert.equal(findings.filter(isMustFix).length, 7);
  assert.equal(findings.filter(isShouldDefer).length, 1);
  assert.deepEqual(findings.filter(f => f.isCapOverflow).map(f => f.id), ['AV-6', 'AV-7']);
});

test('reopening a settled fix takes HIGH confidence and evidence', () => {
  const fixes = [{ id: 'F-3', disposition: 'applied' }];
  const weak = normalize({ locus: 'tasks#1.1', confidence: 'MED', bucket: 'SHOULD-DEFER', claim: 'c', reopens: 'f-3' });
  applyReopenRule(weak, fixes);
  assert.equal(weak.bucket, 'REJECTED-RELITIGATION');
  assert.equal(weak.reopens, 'F-3');
  assert.equal(isActionable(weak, { applyScope: 'all' }), false);

  const noEvidence = normalize({ locus: 'tasks#1.1', confidence: 'HIGH', bucket: 'MUST-FIX', claim: 'c', reopens: 'F-3' });
  applyReopenRule(noEvidence, fixes);
  assert.equal(noEvidence.bucket, 'REJECTED-RELITIGATION');

  const strong = normalize({ locus: 'tasks#1.1', confidence: 'HIGH', bucket: 'MUST-FIX', claim: 'c', reopens: 'F-3', evidence: ['src/a.cs:10 — shows otherwise'] });
  applyReopenRule(strong, fixes);
  assert.equal(strong.bucket, 'MUST-FIX');

  const unknown = normalize({ locus: 'tasks#1.1', confidence: 'MED', bucket: 'SHOULD-DEFER', claim: 'c', reopens: 'F-99' });
  applyReopenRule(unknown, fixes);
  assert.equal(unknown.reopens, null);
  assert.equal(unknown.bucket, 'SHOULD-DEFER');
});

test('a fix nobody verified can be contested by the next round without HIGH', () => {
  const contest = round => { const finding = normalize({ locus: 'tasks#1.1', confidence: 'MED', bucket: 'SHOULD-DEFER', claim: 'c', reopens: 'F-3' }); finding.round = round; return finding; };
  const fixes = [{ id: 'F-3', round: 1, disposition: 'applied', unverified: { afterRun: 1, objection: 'o' } }];
  const next = contest(2);
  applyReopenRule(next, fixes);
  assert.equal(next.bucket, 'SHOULD-DEFER');
  // One round of reviewers has looked at it by then: from there on it is as settled as any other fix.
  const later = contest(3);
  applyReopenRule(later, fixes);
  assert.equal(later.bucket, 'REJECTED-RELITIGATION');
});

test('convergence keys are locus × test', () => {
  assert.deepEqual(findingKeys({ locus: ['tasks#1.1', 'design#d1'], test: 'Internal-contradiction' }), [
    'tasks#1.1::internal-contradiction',
    'design#d1::internal-contradiction',
  ]);
  assert.deepEqual(findingKeys({ locus: ['tasks#1.1'], test: 'Evidence + Common-case' }), ['tasks#1.1::evidence', 'tasks#1.1::common-case']);
  assert.deepEqual(findingKeys({ locus: [], section: '  Step  4 ', test: '' }), ['text:step 4::unknown']);
});

test('apply scope decides whether SHOULD-DEFER is actionable', () => {
  const deferred = normalize({ locus: 'tasks#1.1', confidence: 'MED', bucket: 'SHOULD-DEFER', claim: 'c' });
  assert.equal(isActionable(deferred, { applyScope: 'all' }), true);
  assert.equal(isActionable(deferred, { applyScope: 'must-fix' }), false);
});

const groupInput = (uid, locus, bucket, confidence) => ({ uid, locus, bucket, confidence, agent: uid.slice(3, 5).toLowerCase() });

test('findings about exactly the same places form one fix group, blockers first', () => {
  const groups = groupForFix([
    groupInput('r1.LC-1', ['design#d1'], 'SHOULD-DEFER', 'MED'),
    groupInput('r1.PM-1', ['tasks#1.1'], 'SHOULD-DEFER', 'MED'),
    groupInput('r1.AV-1', ['tasks#1.2', 'design#d1'], 'MUST-FIX', 'HIGH'),
    groupInput('r1.CM-1', ['design#d1', 'tasks#1.2'], 'MUST-FIX', 'HIGH'),
    groupInput('r1.PM-2', [], 'CLARIFICATION', 'MED'),
    groupInput('r1.PM-3', [], 'CLARIFICATION', 'MED'),
  ]);
  assert.deepEqual(groups.map(group => group.findings), [['r1.AV-1', 'r1.CM-1'], ['r1.LC-1'], ['r1.PM-1'], ['r1.PM-2'], ['r1.PM-3']]);
  assert.equal(groups[0].group, 'G1');
  assert.equal(groups[0].hasMustFix, true);
  assert.deepEqual(groups[0].loci, ['tasks#1.2', 'design#d1']);
  assert.deepEqual(groups[0].agents, ['av', 'cm']);
  // Sharing one place links two groups without merging them.
  assert.deepEqual(groups[0].overlaps, ['G2']);
  assert.deepEqual(groups[1].overlaps, ['G1']);
  assert.deepEqual(groups[2].overlaps, []);
  // Findings with no resolved place are never matched to one another.
  assert.equal(groups[3].needsUser, true);
  assert.deepEqual(groups[3].overlaps, []);
});

test('a chain of shared places does not pull a whole plan into one group', () => {
  const groups = groupForFix([
    groupInput('r1.AV-1', ['design#context', 'tasks#1.3'], 'SHOULD-DEFER', 'MED'),
    groupInput('r1.LC-1', ['tasks#1.3', 'design#d2'], 'SHOULD-DEFER', 'MED'),
    groupInput('r1.CM-1', ['design#d2', 'tasks#2'], 'SHOULD-DEFER', 'MED'),
  ]);
  assert.equal(groups.length, 3);
  assert.deepEqual(groups.map(group => group.overlaps), [['G2'], ['G1', 'G3'], ['G2']]);
});

test('a clarification written as a question only is described by its question', () => {
  const asked = normalize({ id: 'AV-C1', locus: 'design#d1', section: 'design D1', bucket: 'REQUIRES CLARIFICATION', confidence: 'MED', question: 'Three attempts or five?', options: ['Three', 'Five'] });
  assert.equal(asked.claim, 'Three attempts or five?');
  const both = normalize({ id: 'AV-C2', locus: 'design#d1', bucket: 'REQUIRES CLARIFICATION', confidence: 'MED', claim: 'The count is stated twice.', question: 'Which count?' });
  assert.equal(both.claim, 'The count is stated twice.');
  assert.equal(both.question, 'Which count?');
});
