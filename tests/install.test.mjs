// The two ways to install the skill, as the README gives them: as a plugin and by copying files.
// Claude Code names the agents differently in each, and the scripts have to know which one it is.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKILL = join(REPO, 'converging-review');
const TICKS4 = '````';
const read = (...parts) => readFileSync(join(...parts), 'utf-8').replace(/\r\n/g, '\n');
const manifest = JSON.parse(read(REPO, '.claude-plugin', 'plugin.json'));
const marketplace = JSON.parse(read(REPO, '.claude-plugin', 'marketplace.json'));
const agentFiles = readdirSync(join(SKILL, 'agents')).sort();

const work = realpathSync.native(mkdtempSync(join(tmpdir(), 'cr-install-')));
test.after(() => rmSync(work, { recursive: true, force: true }));

/** The names Claude Code gives to the agents of a folder: the `name` field, behind the plugin's name if there is one. */
const loaded = (files, plugin) => files.map(file => `${plugin ? `${plugin}:` : ''}${/^name: (.+)$/m.exec(read(file))[1]}`).sort();

/** Take one round as far as the fix verifier and return every agent the scripts ask for. */
function dispatched(skill, name) {
  const project = join(work, name);
  mkdirSync(join(project, '.claude'), { recursive: true });
  writeFileSync(join(project, 'plan.md'), '## Context\nThe form stays locked.\n\n## Tasks\n- [ ] 1.1 Unlock the form in `onError`\n');
  const run = (script, ...args) => {
    const { CR_STATE_DIR, CR_THRESHOLDS, ...env } = process.env;
    const result = spawnSync(process.execPath, [join(skill, 'scripts', script), ...args], { cwd: project, env, encoding: 'utf-8' });
    assert.equal(result.status, 0, `${script}: ${result.stdout}${result.stderr}`);
    return JSON.parse(result.stdout);
  };
  const begin = run('begin.mjs', 'plan.md');
  for (const [agent, reviewer] of Object.entries(begin.reviewers)) {
    const findings = agent === 'av' ? [{ id: 'AV-1', confidence: 'HIGH', bucket: 'MUST-FIX', locus: ['plan#1.1'], section: 'Tasks', test: 'Claim-unresolvable', quote: 'onError', evidence: ['form.ts:2'], claim: 'no onError', fix: 'onFailure' }] : [];
    const body = JSON.stringify({ _marker: 'self-critique-final', agent, round: 1, counters: { final_high: findings.length, claims_checked: 1 }, findings });
    writeFileSync(reviewer.saveOutputTo, `${TICKS4}json\n${body}\n${TICKS4}\n\nSelf-critique log: auto-rejected=0, kept=${findings.length}, to-CLARIFICATION=0, final HIGH=${findings.length}, MED=0, LOW=0\n`);
  }
  assert.equal(run('record.mjs', begin.planId).verdict.decision, 'fix');
  writeFileSync(join(project, 'plan.md'), read(project, 'plan.md').replace('onError', 'onFailure'));
  const cards = join(project, 'cards.json');
  writeFileSync(cards, JSON.stringify([{ findings: ['r1.AV-1'], disposition: 'applied', loci: ['plan#1.1'], decision: 'onFailure unlocks the form.', evidence: ['form.ts:2'] }]));
  run('fix.mjs', 'add', begin.planId, '--file', cards);
  const gate = run('gate.mjs', 'begin', begin.planId);
  assert.equal(gate.next, 'dispatch');
  return [...Object.values(begin.reviewers).map(reviewer => reviewer.agentType), gate.verifier.agentType].sort();
}

test('the plugin manifest names the skill and every agent file', () => {
  assert.equal(manifest.skills, './converging-review');
  assert.ok(existsSync(join(REPO, manifest.skills, 'SKILL.md')));
  // Claude Code does not look for agents outside agents/ in the root: one that is not listed is not loaded.
  assert.deepEqual([...manifest.agents].sort(), agentFiles.map(name => `./converging-review/agents/${name}`));
});

test('the command in the README installs this plugin from this repository', () => {
  const entry = marketplace.plugins.find(plugin => plugin.name === manifest.name);
  assert.ok(entry, `marketplace.json does not list ${manifest.name}`);
  assert.equal(entry.source, './');
  const repository = manifest.repository.replace('https://github.com/', '');
  const readme = read(REPO, 'README.md');
  const start = readme.slice(readme.indexOf('## Quick start'), readme.indexOf('## A real review'));
  const command = `/plugin install ${manifest.name} --marketplace ${repository}`;
  assert.ok(start.includes(`\n${command}\n`), `the quick start lacks "${command}"`);
  assert.ok(start.indexOf(command) < start.indexOf('git clone'), 'the one command comes before copying files');
  for (const [, id] of readme.matchAll(/claude plugin (?:update|uninstall) (\S+?)`/g)) assert.equal(id, `${manifest.name}@${marketplace.name}`);
  // The rule that keeps Claude from starting the skill: the skill's own name behind the plugin's.
  const skill = /^name: (.+)$/m.exec(read(SKILL, 'SKILL.md'))[1];
  assert.ok(readme.includes(`"deny": ["Skill(${manifest.name}:${skill})"]`));
  // The permission rule: where Claude Code keeps the plugin, with the version left open.
  assert.ok(readme.includes(`/.claude/plugins/cache/${marketplace.name}/${manifest.name}/*/converging-review/scripts/*)`));
});

test('installed as a plugin, the scripts ask for the agents by their plugin names', () => {
  const root = join(work, 'cache', marketplace.name, manifest.name, manifest.version);
  for (const part of ['.claude-plugin', 'converging-review']) cpSync(join(REPO, part), join(root, part), { recursive: true });
  const names = dispatched(join(root, manifest.skills), 'as-plugin');
  assert.deepEqual(names, loaded(manifest.agents.map(file => join(root, file)), manifest.name));
  assert.ok(names.includes('nm:cr-fix-verifier'));
});

test('installed by copying files, the scripts ask for the agents by their own names', () => {
  const home = join(work, 'home', '.claude');
  // What the three copy commands of the README do; they are checked to be there.
  const readme = read(REPO, 'README.md');
  for (const command of ['mkdir -p ~/.claude/skills ~/.claude/agents', 'cp -r converging-review ~/.claude/skills/', 'cp converging-review/agents/cr-*.md ~/.claude/agents/']) {
    assert.ok(readme.includes(`\n${command}\n`), `the README lacks "${command}"`);
  }
  cpSync(SKILL, join(home, 'skills', basename(SKILL)), { recursive: true });
  cpSync(join(SKILL, 'agents'), join(home, 'agents'), { recursive: true });
  const names = dispatched(join(home, 'skills', 'converging-review'), 'as-copy');
  assert.deepEqual(names, loaded(agentFiles.map(name => join(home, 'agents', name))));
  assert.ok(names.includes('cr-fix-verifier'));
});

test('a skill folder linked from a clone counts as copied: its agents are not from a plugin', () => {
  const skills = join(work, 'linked', '.claude', 'skills');
  mkdirSync(skills, { recursive: true });
  symlinkSync(SKILL, join(skills, 'converging-review'), 'junction');
  assert.deepEqual(dispatched(join(skills, 'converging-review'), 'as-link'), agentFiles.map(name => name.replace(/\.md$/, '')));
});
