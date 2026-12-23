import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assemble,
  buildIndex,
  collectSources,
  derivePlanId,
  hasContextSection,
  headingId,
  resolveLocus,
} from '../converging-review/scripts/lib/plan.mjs';

function fixture(files) {
  const dir = mkdtempSync(join(tmpdir(), 'cr-plan-'));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true });
    writeFileSync(join(dir, name), content, 'utf-8');
  }
  return dir;
}

test('heading ids: id tokens win, otherwise a slug', () => {
  assert.equal(headingId('D6 — Retry policy'), 'd6');
  assert.equal(headingId('D4a — Which timeout applies'), 'd4a');
  assert.equal(headingId('5. Backend — the upload endpoint'), '5');
  assert.equal(headingId('9.3a Check the retry path'), '9.3a');
  assert.equal(headingId('ABC-123 — Retry a failed upload'), 'abc-123');
  assert.equal(headingId('Requirement: A failed upload can be retried'), 'req-a-failed-upload-can-be');
  assert.equal(headingId('Scenario: `Several` uploads fail'), 'scn-several-uploads-fail');
  assert.equal(headingId('Step 3: migrate'), 'step-3');
  assert.equal(headingId('Risks / Trade-offs'), 'risks-trade-offs');
  assert.equal(headingId('Шаг 3 — миграция данных'), 'шаг-3-миграция-данных');
});

test('the Context section is recognised in any case, numbered, and in Russian', () => {
  const has = line => hasContextSection({ lines: ['# Plan', line, 'text'] });
  for (const line of ['## Context', '## context', '## 1. Context', '### 2.1 Context and goals', '## Контекст']) assert.equal(has(line), true, line);
  for (const line of ['## Contextual menu', '## Background', 'Context', '#### Context']) assert.equal(has(line), false, line);
});

test('a section about version 1 of something is plan text, not review history', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cr-plan-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'versions.md');
  writeFileSync(file, ['## Context', 'x', '## v1 endpoint', 'Keep it for one release.', '### v2', 'history entry', '## v2 endpoint', 'New.', ''].join('\n'));
  const staged = assemble([file], dir);
  const text = staged.lines.join('\n');
  assert.ok(text.includes('Keep it for one release.'));
  assert.ok(text.includes('## v2 endpoint'));
  assert.ok(!text.includes('history entry'));
  assert.deepEqual(staged.files[0].historyHeadings, ['### v2']);
});

test('single-file plan: history is left out, code fences are respected', () => {
  const dir = fixture({
    'plan.md': [
      'Intro line before any heading.',
      '',
      '## Context',
      'The original problem.',
      '',
      '## Steps',
      '- [ ] 1.1 First task',
      '  continuation of the first task',
      '- [x] **1.2** Second task',
      '',
      '```md',
      '## Changelog',
      'this heading is inside a code block and stays',
      '```',
      '',
      '### v1',
      'standalone history section',
      '',
      '### Notes',
      'kept',
      '',
      '## Changelog',
      '',
      '### v2 — after round 1',
      'history entry',
      '',
      '## Appendix',
      'kept too',
      '',
    ].join('\r\n'),
  });
  try {
    const sources = collectSources([join(dir, 'plan.md')]);
    const staged = assemble(sources.files, sources.root);
    const text = staged.lines.join('\n');
    assert.ok(!text.includes('history entry'));
    assert.ok(!text.includes('standalone history section'));
    assert.ok(text.includes('this heading is inside a code block and stays'));
    assert.ok(text.includes('kept too'));
    assert.ok(!text.includes('\r'));
    // "### v1" section (3 lines) + "## Changelog" block up to "## Appendix" (5 lines).
    assert.equal(staged.files[0].historyLinesRemoved, 8);
    assert.ok(hasContextSection(staged));

    const index = buildIndex(staged);
    assert.deepEqual(
      index.loci.map(locus => locus.id),
      ['(top)', 'context', 'steps', '1.1', '1.2', 'notes', 'appendix']
    );
    const lineOf = needle => staged.lines.findIndex(line => line.includes(needle));
    assert.equal(index.lineLocus[lineOf('continuation of the first task')], '1.1');
    assert.equal(index.lineLocus[lineOf('inside a code block')], '1.2');
    assert.equal(index.lineLocus[lineOf('Intro line')], '(top)');
    // Every kept line still points at its line in the source file.
    assert.equal(staged.origin[lineOf('kept too')], 28);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('multi-file plan: reading order, unique file keys, markers, non-markdown files', () => {
  const dir = fixture({
    'tasks.md': '## 1. Work\n- [ ] 1.1 Do it\n- [ ] 1.2 Check it\n',
    'design.md': '## Context\nWhy.\n\n## Decisions\n\n### D1 — First\ntext\n\n### D1 — First\nduplicate title\n',
    'proposal.md': '## Why\nBecause.\n',
    'specs/alpha/spec.md': '### Requirement: Alpha works\n#### Scenario: happy path\nok\n',
    'specs/beta/spec.md': '### Requirement: Beta works\nok\n',
    'meta.yaml': '# not a heading\nkey: value\n',
  });
  try {
    const sources = collectSources([dir]);
    assert.deepEqual(
      sources.files.map(file => file.slice(dir.length + 1).replace(/\\/g, '/')),
      ['proposal.md', 'design.md', 'specs/alpha/spec.md', 'specs/beta/spec.md', 'tasks.md']
    );

    const withYaml = collectSources([dir, join(dir, 'meta.yaml')]);
    const staged = assemble(withYaml.files, withYaml.root);
    assert.ok(staged.multi);
    assert.ok(staged.lines.includes('===== FILE: specs/alpha/spec.md ====='));
    assert.deepEqual(
      staged.files.map(file => file.key),
      ['proposal', 'design', 'alpha/spec', 'beta/spec', 'tasks', 'meta']
    );

    const index = buildIndex(staged);
    const ids = index.loci.map(locus => locus.id);
    assert.ok(ids.includes('design#d1'));
    assert.ok(ids.includes('design#d1~2'));
    assert.ok(ids.includes('alpha/spec#req-alpha-works'));
    assert.ok(ids.includes('alpha/spec#scn-happy-path'));
    assert.ok(ids.includes('tasks#1.2'));
    assert.ok(ids.includes('meta#(top)'));
    assert.ok(!ids.some(id => id.includes('not-a-heading')));

    assert.equal(resolveLocus('tasks#1.2', index), 'tasks#1.2');
    assert.equal(resolveLocus('TASKS#1.2', index), 'tasks#1.2');
    assert.equal(resolveLocus('tasks.md 1.2', index), 'tasks#1.2');
    assert.equal(resolveLocus('design D1', index), 'design#d1');
    assert.equal(resolveLocus('1.2', index), 'tasks#1.2');
    assert.equal(resolveLocus('req-beta-works', index), 'beta/spec#req-beta-works');
    assert.equal(resolveLocus('tasks 1.2 (the check)', index), null);
    assert.equal(resolveLocus('', index), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('plan id does not depend on the plan text', () => {
  const dir = fixture({ 'change-42/tasks.md': '## 1. Work\n', 'change-42/design.md': '## Context\n', 'solo/plan.md': '# Plan\n' });
  try {
    const change = collectSources([join(dir, 'change-42')]);
    assert.equal(derivePlanId(change), 'change-42');
    assert.equal(derivePlanId(change, 'My Plan!'), 'my-plan');

    const files = collectSources([join(dir, 'change-42', 'design.md'), join(dir, 'change-42', 'tasks.md')]);
    assert.equal(derivePlanId(files), 'change-42');

    // A generic file name alone would collide across projects, so it gets a path hash.
    const solo = collectSources([join(dir, 'solo', 'plan.md')]);
    const id = derivePlanId(solo);
    assert.match(id, /^plan-[0-9a-f]{8}$/);
    writeFileSync(join(dir, 'solo', 'plan.md'), '# Plan\nchanged text\n', 'utf-8');
    assert.equal(derivePlanId(collectSources([join(dir, 'solo', 'plan.md')])), id);

    assert.throws(() => derivePlanId(solo, '!!!'), /no usable characters/);
    assert.throws(() => collectSources([join(dir, 'missing.md')]), /source not found/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
