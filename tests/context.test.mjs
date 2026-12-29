// What the reviewers of a later round are told about earlier decisions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ledgerLines } from '../converging-review/scripts/lib/context.mjs';

const long = end => `${'The plan now says how a saved form is checked. '.repeat(20)}${end}`;
const card = (id, fields) => ({ id, round: 1, status: 'settled', findings: ['r1.AV-1'], loci: ['d2'], ...fields });
const lineOf = fix => {
  const lines = ledgerLines({ fixes: [fix] });
  assert.equal(lines.length, 1);
  return lines[0];
};

test('the ledger shows what settles a point whole, whatever its length', () => {
  const end = 'Not covered: a form that stays open while the task goes away and comes back.';
  assert.ok(lineOf(card('F-1', { disposition: 'applied', decision: long(end), evidence: ['src/a.ts:1 — x'] })).includes(`${end} — evidence: src/a.ts:1`));
  assert.ok(lineOf(card('F-2', { disposition: 'rejected', reason: long(end), evidence: ['src/a.ts:1 — x'] })).includes(`${end} — evidence: src/a.ts:1`));
  assert.ok(lineOf(card('F-3', { disposition: 'deferred', reason: long(end) })).endsWith(end));
  const asked = lineOf(card('F-4', { disposition: 'needs-user', status: 'open', question: long('Cover it?'), answered: true, answer: long('Only the first case.') }));
  assert.ok(asked.includes('Cover it? — answered: '));
  assert.ok(asked.endsWith('Only the first case.'));
  const ruled = lineOf(card('F-5', { disposition: 'applied', decision: 'Short.', evidence: ['plan: d1 — x'], answer: long('Yes to both.'), userDecision: long('Keep as is.') }));
  assert.ok(ruled.includes('Yes to both. — user decision: '));
  assert.ok(ruled.endsWith('Keep as is.'));
});

test('a decision stays on one line, and its evidence may be cut', () => {
  const line = lineOf(card('F-1', { disposition: 'applied', decision: 'First line.\n\n  Second line.', evidence: [long('the end of the evidence')] }));
  assert.ok(line.includes('First line. Second line. — evidence: '));
  assert.ok(!line.includes('\n'));
  assert.ok(line.endsWith('…'));
  assert.ok(!line.includes('the end of the evidence'));
});

test('the fix check refuses a sentence that is false in a case the plan allows, in the skill and in the standalone prompt', () => {
  const read = path => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8').replace(/\s+/g, ' ');
  for (const path of ['../converging-review/agents/cr-fix-verifier.md', '../converging-review.md']) {
    const text = read(path);
    assert.match(text, /holds? in every case the plan itself allows/, path);
    assert.match(text, /records (the|that) case as not covered/, path);
    assert.match(text, /A limit written in one place while another still promises the opposite is such a contradiction/, path);
  }
});
