// The skill states the same contract in several places: agent files, reference docs, SKILL.md,
// thresholds and the scripts. These tests fail when one of them drifts away from the others.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FINDING_FIELDS,
  GATE_MARKER,
  extractMarkedJson,
  normalizeFinding,
  parseReviewOutput,
} from '../converging-review/scripts/lib/findings.mjs';
import { PROGRESS_ROWS } from '../converging-review/scripts/lib/progress.mjs';
import { AGENT_NAMES, REVIEWERS } from '../converging-review/scripts/lib/store.mjs';
import { loadThresholds } from '../converging-review/scripts/lib/util.mjs';

const SKILL = join(dirname(fileURLToPath(import.meta.url)), '..', 'converging-review');
const read = (...parts) => readFileSync(join(SKILL, ...parts), 'utf-8').replace(/\r\n/g, '\n');
const REVIEWER_NAMES = { av: 'artefact-verifier', lc: 'logic-contradictions', cm: 'completeness', pm: 'pre-mortem' };

// Places the documentation examples refer to.
const ids = ['tasks#5.1', 'design#d6', 'design#d2'];
const index = { loci: ids.map(id => ({ id })), byId: new Map(ids.map(id => [id, id])) };

function assertReviewExample(text, label, expectedAgent) {
  const parsed = parseReviewOutput(`${text}\nSelf-critique log: auto-rejected=1, kept=1, to-CLARIFICATION=1, final HIGH=1, MED=0, LOW=0\n`);
  assert.equal(parsed.ok, true, `${label}: the example does not parse`);
  assert.equal(parsed.source, 'json', label);
  assert.deepEqual(parsed.warnings, [], label);
  const raw = extractMarkedJson(text, 'self-critique-final').value;
  if (expectedAgent) assert.equal(raw.agent, expectedAgent, `${label}: wrong "agent" literal`);

  const [finding, clarification] = parsed.findings;
  assert.deepEqual(Object.keys(finding), FINDING_FIELDS, `${label}: finding fields differ from FINDING_FIELDS`);
  for (const field of ['question', 'options', 'recommended', 'default']) {
    assert.ok(field in clarification, `${label}: the clarification example lacks "${field}"`);
  }
  const taken = new Set();
  const normal = normalizeFinding(finding, 'av', 3, 0, index, taken);
  assert.equal(normal.bucket, 'MUST-FIX', label);
  assert.equal(normal.warnings, undefined, `${label}: ${normal.warnings}`);
  const asked = normalizeFinding(clarification, 'av', 3, 1, index, taken);
  assert.equal(asked.bucket, 'CLARIFICATION', label);
  assert.equal(asked.warnings, undefined, `${label}: ${asked.warnings}`);
  // The counters of the example describe the example.
  assert.equal(raw.counters.kept, parsed.findings.length - 1, `${label}: counters.kept`);
  assert.equal(raw.counters.to_clarification, 1, `${label}: counters.to_clarification`);
  assert.equal(raw.counters.final_high, 1, `${label}: counters.final_high`);
}

function assertGateExample(text, label) {
  const parsed = extractMarkedJson(text, GATE_MARKER).value;
  assert.ok(parsed, `${label}: the gate example does not parse`);
  assert.ok(Array.isArray(parsed.cards) && parsed.cards.length > 0, label);
  for (const entry of parsed.cards) {
    assert.match(entry.card, /^F-\d+$/, label);
    assert.ok(['PASS', 'FAIL'].includes(entry.verdict), label);
    assert.ok(entry.reason, label);
  }
  assert.ok(Array.isArray(parsed.collateral), label);
}

test('reviewer agent files: the output example is what the parser accepts', () => {
  for (const agent of REVIEWERS) {
    const file = `${AGENT_NAMES[agent]}.md`;
    const text = read('agents', file);
    assert.match(text, new RegExp(`^name: ${AGENT_NAMES[agent]}$`, 'm'), file);
    assertReviewExample(text.slice(text.indexOf('## Output contract')), file, REVIEWER_NAMES[agent]);
  }
});

test('reviewer agent files share one set of rules, word for word', () => {
  const shared = agent => {
    const text = read('agents', `${AGENT_NAMES[agent]}.md`);
    const start = text.indexOf('## Environment constraints');
    const end = text.indexOf('## Output contract');
    assert.ok(start !== -1 && end > start, agent);
    return text.slice(start, end);
  };
  const reference = shared('av');
  for (const agent of REVIEWERS.slice(1)) assert.equal(shared(agent), reference, `${AGENT_NAMES[agent]}.md drifted from cr-artefact-verifier.md`);
});

test('the reviewers name the place to be changed first: the guard against repeated places relies on it', () => {
  for (const agent of REVIEWERS) assert.match(read('agents', `${AGENT_NAMES[agent]}.md`), /lists both, the one to be changed first\./);
  assert.match(read('references', 'output-format.md'), /several when the finding spans places, the one to be changed first/);
});

test('the skill pre-approves its own scripts, reading and the reviewers, and nothing that changes a file', () => {
  const allowed = /^allowed-tools: (.+)$/m.exec(read('SKILL.md'))[1];
  const scripts = 'Bash(node ${CLAUDE_SKILL_DIR}/scripts/*)';
  assert.ok(allowed.includes(scripts), allowed);
  assert.deepEqual(allowed.replace(scripts, '').trim().split(' ').sort(), ['Agent', 'AskUserQuestion', 'Glob', 'Grep', 'Read', 'WebFetch', 'WebSearch']);
});

test('the fix verifier and the gate agree on the verdict format', () => {
  const text = read('agents', `${AGENT_NAMES.gate}.md`);
  assert.match(text, new RegExp(`^name: ${AGENT_NAMES.gate}$`, 'm'));
  assertGateExample(text.slice(text.indexOf('## Output contract')), `${AGENT_NAMES.gate}.md`);
});

test('reference docs show the same formats', () => {
  const text = read('references', 'output-format.md');
  assertReviewExample(text.slice(text.indexOf('## JSON marker block schema'), text.indexOf('## Plain-text trailer')), 'output-format.md', 'artefact-verifier');
  assertGateExample(text.slice(text.indexOf('## Fix-gate verifier output')), 'output-format.md');
});

test('SKILL.md names scripts and agents that exist, and every script is documented', () => {
  const skill = read('SKILL.md');
  const scripts = readdirSync(join(SKILL, 'scripts')).filter(name => name.endsWith('.mjs'));
  for (const name of scripts) assert.ok(skill.includes(`scripts/${name}`), `SKILL.md never mentions scripts/${name}`);
  for (const match of skill.matchAll(/scripts\/([a-z-]+\.mjs)/g)) {
    assert.ok(scripts.includes(match[1]), `SKILL.md mentions scripts/${match[1]}, which does not exist`);
  }
  for (const [agent, name] of Object.entries(AGENT_NAMES)) {
    const source = agent === 'gate' ? 'verifier' : `reviewers.${agent}`;
    const line = skill.split('\n').find(entry => entry.includes(`Agent(subagent_type: <${source}.agentType>, prompt: <${source}.prompt>)`));
    assert.ok(line?.includes(name), `SKILL.md never dispatches ${name} by the name the script gives`);
    assert.ok(existsSync(join(SKILL, 'agents', `${name}.md`)), `agents/${name}.md is missing`);
  }
  // A name written out would be wrong in one of the two ways to install.
  assert.doesNotMatch(skill, /subagent_type: "/);
  const agentFiles = readdirSync(join(SKILL, 'agents')).map(name => name.replace(/\.md$/, '')).sort();
  assert.deepEqual(agentFiles, Object.values(AGENT_NAMES).sort());
  for (const match of skill.matchAll(/\]\((references\/[a-z-]+\.md|examples\.md)\)/g)) {
    assert.ok(existsSync(join(SKILL, match[1])), `SKILL.md links to ${match[1]}, which does not exist`);
  }
});

test('the card example in SKILL.md uses the dispositions fix.mjs accepts', () => {
  const skill = read('SKILL.md');
  const block = /```json\n(\[\n[\s\S]*?\n\])\n```/.exec(skill);
  assert.ok(block, 'no card example found in SKILL.md');
  const cards = JSON.parse(block[1]);
  assert.deepEqual(cards.map(card => card.disposition), ['applied', 'rejected', 'deferred', 'needs-user']);
  const fixSource = read('scripts', 'fix.mjs');
  for (const card of cards) assert.ok(fixSource.includes(`'${card.disposition}'`), card.disposition);
  assert.ok(cards[0].loci.length > 0 && cards[0].decision && cards[0].evidence.length > 0);
});

test('nothing refers to the scripts this version removed', () => {
  const removed = /scripts\/(resolve-plan|inject-context|parse-output|caps|metrics|verdict)\.mjs|\b(resolve-plan|inject-context|parse-output)\.mjs/;
  const files = [
    'SKILL.md',
    'examples.md',
    ...readdirSync(join(SKILL, 'references')).map(name => join('references', name)),
    ...readdirSync(join(SKILL, 'agents')).map(name => join('agents', name)),
  ];
  for (const file of files) assert.ok(!removed.test(read(file)), `${file} still refers to a removed script`);
  const readme = readFileSync(join(SKILL, '..', 'README.md'), 'utf-8');
  assert.ok(!/\b(resolve-plan|inject-context|parse-output|caps|verdict)\.mjs/.test(readme), 'README.md still refers to a removed script');
});

test('every threshold the scripts read is defined, and the docs quote the real values', () => {
  const thresholds = loadThresholds();
  const sources = ['begin.mjs', 'record.mjs', 'fix.mjs', 'gate.mjs', 'ripple.mjs', 'state.mjs']
    .map(name => read('scripts', name))
    .concat(readdirSync(join(SKILL, 'scripts', 'lib')).map(name => read('scripts', 'lib', name)));
  const used = new Set();
  for (const source of sources) for (const match of source.matchAll(/thresholds\.([A-Za-z]+)/g)) used.add(match[1]);
  used.delete('json');
  for (const key of used) assert.ok(key in thresholds, `thresholds.json has no "${key}"`);

  // Docs write a threshold as `name` (value); the value must be the configured one.
  let quoted = 0;
  for (const file of [join('references', 'edge-cases.md'), join('references', 'fix-phase.md')]) {
    for (const match of read(file).matchAll(/`([A-Za-z]+)` \((\d+)(%?)\)/g)) {
      const [, key, value, percent] = match;
      if (!(key in thresholds)) continue;
      quoted++;
      const configured = percent ? Math.round(thresholds[key] * 100) : thresholds[key];
      assert.equal(Number(value), configured, `${file} quotes ${key} as ${value}${percent}, thresholds.json says ${configured}${percent}`);
    }
  }
  // Guard against the check passing because the pattern stopped matching anything.
  assert.ok(quoted >= 10, `only ${quoted} threshold quotes were found in the docs`);
  assert.ok(['no-findings', 'no-blockers'].includes(thresholds.stopRule));
  assert.ok(['all', 'must-fix'].includes(thresholds.applyScope));
});

test('the progress report is documented line by line, and SKILL.md has it shown', () => {
  const reference = read('references', 'edge-cases.md');
  const section = reference.slice(reference.indexOf('### Progress report'), reference.indexOf('### Convergence metric formulas'));
  assert.ok(section.length > 0, 'edge-cases.md has no "Progress report" section');
  for (const row of PROGRESS_ROWS) assert.ok(section.includes(row.label), `edge-cases.md does not explain the line "${row.label}"`);
  for (const group of new Set(PROGRESS_ROWS.map(row => row.group).filter(Boolean))) assert.ok(section.includes(group), `edge-cases.md does not name the group "${group}"`);
  for (const line of ['**Open**', '**Most flagged places**', '**Advice**']) assert.ok(section.includes(line), `edge-cases.md does not explain ${line}`);

  const skill = read('SKILL.md');
  assert.match(skill, /### The progress report/);
  assert.match(skill, /Print it exactly as given/);
  assert.ok(skill.includes('scripts/state.mjs progress <plan-id>'));
  // The README shows the real grid (inside a block quote): every line of it, in the script's own words.
  const readme = readFileSync(join(SKILL, '..', 'README.md'), 'utf-8').replace(/\r\n/g, '\n').replace(/^> ?/gm, '');
  for (const row of PROGRESS_ROWS) {
    const line = `\n${row.group ? '  ' : ''}${row.label} `;
    assert.ok(readme.includes(line), `README.md shows a progress grid without the line "${row.label}"`);
  }
});

test('SKILL.md, the plugin and the newest entry of the changelog name one version', () => {
  const version = /^metadata:\n {2}version: "(\d+\.\d+\.\d+)"$/m.exec(read('SKILL.md'))?.[1];
  assert.ok(version, 'SKILL.md names no version under metadata');
  const newest = /^## (\d+\.\d+\.\d+) \(\d{4}-\d{2}-\d{2}\)$/m.exec(read('..', 'CHANGELOG.md'))?.[1];
  assert.equal(newest, version, `the newest entry of CHANGELOG.md is ${newest}, SKILL.md says ${version}`);
  // Claude Code offers an update only when the plugin's version has changed.
  const plugin = JSON.parse(read('..', '.claude-plugin', 'plugin.json')).version;
  assert.equal(plugin, version, `plugin.json says ${plugin}, SKILL.md says ${version}`);
});

test('the README and the changelog link only to files and headings that exist', () => {
  // GitHub's heading anchors: lower case, punctuation dropped, spaces turned into hyphens. A "# line" in a code block is no heading.
  const anchors = text => new Set([...text.replace(/^```[\s\S]*?^```$/gm, '').matchAll(/^#{1,6} (.+)$/gm)].map(([, title]) => `#${title.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/ /g, '-')}`));
  let checked = 0;
  for (const name of ['README.md', 'CHANGELOG.md']) {
    const text = read('..', name);
    const targets = [...text.matchAll(/\]\(([^)\s]+)\)|<img src="([^"]+)"/g)].map(match => match[1] ?? match[2]);
    for (const target of targets.filter(entry => !/^https?:/.test(entry))) {
      const [file, anchor] = target.split('#');
      const path = join(SKILL, '..', file || name);
      assert.ok(existsSync(path), `${name} links to ${file}, which does not exist`);
      if (anchor) assert.ok(anchors(readFileSync(path, 'utf-8').replace(/\r\n/g, '\n')).has(`#${anchor}`), `${name} links to #${anchor}, and there is no such heading`);
      checked++;
    }
  }
  assert.ok(checked >= 10, `only ${checked} links were found`);
});

test('every script explains itself with --help', () => {
  for (const name of readdirSync(join(SKILL, 'scripts')).filter(entry => entry.endsWith('.mjs'))) {
    const result = spawnSync(process.execPath, [join(SKILL, 'scripts', name), '--help'], { encoding: 'utf-8' });
    assert.equal(result.status, 0, `${name} --help exited with ${result.status}: ${result.stderr}`);
    assert.match(result.stdout, /^Usage:/, `${name} --help prints no usage`);
  }
});
