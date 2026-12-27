// Review state on disk: one folder per plan, keyed by a stable plan id.
//
//   <state root>/<planId>/state.json        rounds and the ledger of fix cards (a card carries the user's answer it rests on)
//   <state root>/<planId>/ledger.md         the same ledger, readable by a person
//   <state root>/<planId>/plan.rN.md        staged copy the reviewers of round N read
//   <state root>/<planId>/ctx.rN.<agent>.md context block of a reviewer
//   <state root>/<planId>/out.rN.<agent>.txt reviewer output saved by the orchestrator
//   <state root>/<planId>/gate.rN.K.md      fix-gate context, iteration K

import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { ledgerMarkdown } from './context.mjs';
import { CliError, readJson, upper, writeFileAtomic } from './util.mjs';

export const SCHEMA = 2;
export const REVIEWERS = ['av', 'lc', 'cm', 'pm'];
/** The agents' own names: the files in agents/ and the `name` field inside them. */
export const AGENT_NAMES = {
  av: 'cr-artefact-verifier',
  lc: 'cr-logic-contradictions',
  cm: 'cr-completeness',
  pm: 'cr-pre-mortem',
  gate: 'cr-fix-verifier',
};

/**
 * The name the Agent tool knows an agent by. Claude Code puts the plugin's name in front of every
 * agent that comes from a plugin; agents copied into an agents folder keep their own names.
 * In a plugin the manifest lies next to the skill folder. The path is taken as the script was
 * called, with links left alone: a skill folder linked from a clone is not a plugin.
 */
export function agentType(agent, script = process.argv[1]) {
  const manifest = join(dirname(resolve(script)), '..', '..', '.claude-plugin', 'plugin.json');
  return existsSync(manifest) ? `${readJson(manifest).name}:${AGENT_NAMES[agent]}` : AGENT_NAMES[agent];
}

const samePath = (p, q) => (process.platform === 'win32' ? p.toLowerCase() === q.toLowerCase() : p === q);

/**
 * The nearest ancestor that looks like a project root (has `.git` or `.claude`), or null.
 * The home folder has a `.claude` of its own (user settings); that does not make it a project.
 */
function findProjectRoot(cwd) {
  // Canonical spelling on both sides: a Windows temp path may arrive in its short 8.3 form.
  const canonical = path => {
    try {
      return realpathSync.native(path);
    } catch {
      return resolve(path);
    }
  };
  const home = canonical(homedir());
  let dir = canonical(cwd);
  for (;;) {
    if (existsSync(join(dir, '.git')) || (!samePath(dir, home) && existsSync(join(dir, '.claude')))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** The folder the agents work in: paths a plan mentions are usually relative to it. */
export function resolveProjectRoot(cwd = process.cwd()) {
  return findProjectRoot(cwd) || resolve(cwd);
}

/**
 * Where review state lives: the nearest ancestor that looks like a project root, so running a
 * script from a sub-folder does not scatter state folders around. Falls back to the home folder.
 */
export function resolveStateRoot(cwd = process.cwd()) {
  if (process.env.CR_STATE_DIR) return resolve(process.env.CR_STATE_DIR);
  return join(findProjectRoot(cwd) || homedir(), '.claude', 'converging-review', 'state');
}

export const paths = {
  dir: (root, planId) => join(root, planId),
  state: (root, planId) => join(root, planId, 'state.json'),
  ledger: (root, planId) => join(root, planId, 'ledger.md'),
  plan: (root, planId, n) => join(root, planId, `plan.r${n}.md`),
  planMeta: (root, planId, n) => join(root, planId, `plan.r${n}.meta.json`),
  context: (root, planId, n, agent) => join(root, planId, `ctx.r${n}.${agent}.md`),
  output: (root, planId, n, agent) => join(root, planId, `out.r${n}.${agent}.txt`),
  fixedPlan: (root, planId, n, k) => join(root, planId, `plan.r${n}.fixed${k}.md`),
  fixedMeta: (root, planId, n, k) => join(root, planId, `plan.r${n}.fixed${k}.meta.json`),
  gateContext: (root, planId, n, k) => join(root, planId, `gate.r${n}.${k}.md`),
  gateOutput: (root, planId, n, k) => join(root, planId, `gate.r${n}.${k}.out.txt`),
};

export function newState(planId, sourceRoot) {
  return {
    schema: SCHEMA,
    planId,
    sourceRoot,
    sources: [],
    createdAt: new Date().toISOString(),
    pending: null,
    rounds: [],
    fixes: [],
  };
}

export function loadState(root, planId) {
  const path = paths.state(root, planId);
  if (!existsSync(path)) return null;
  let state;
  try {
    state = readJson(path);
  } catch (err) {
    throw new CliError(`state file is not valid JSON: ${path} (${err.message})`);
  }
  if (state.schema !== SCHEMA) {
    throw new CliError(`state file has schema ${state.schema}, this skill writes schema ${SCHEMA}: ${path}`);
  }
  return state;
}

export function requireState(root, planId) {
  if (!planId) throw new CliError('plan id is required (it is printed by begin.mjs)');
  const state = loadState(root, planId);
  if (!state) {
    const known = listPlans(root).map(plan => plan.planId);
    throw new CliError(
      `no review state for plan id "${planId}" under ${root}; run begin.mjs first` +
        (known.length ? ` (known plan ids: ${known.join(', ')})` : '')
    );
  }
  return state;
}

/** Save the state and refresh the readable ledger next to it. */
export function saveState(root, state) {
  writeFileAtomic(paths.state(root, state.planId), JSON.stringify(state, null, 1) + '\n');
  writeFileAtomic(paths.ledger(root, state.planId), ledgerMarkdown(state));
}

export function listPlans(root) {
  if (!existsSync(root)) return [];
  const plans = [];
  for (const name of readdirSync(root).sort()) {
    const path = join(root, name, 'state.json');
    if (!existsSync(path) || !statSync(path).isFile()) continue;
    try {
      const state = readJson(path);
      plans.push({ planId: name, rounds: state.rounds?.length ?? 0, createdAt: state.createdAt ?? null });
    } catch {
      plans.push({ planId: name, rounds: null, error: 'unreadable state.json' });
    }
  }
  return plans;
}

/** The round that is currently open for recording, or the last recorded one. */
export function lastRound(state) {
  return state.rounds.length > 0 ? state.rounds[state.rounds.length - 1] : null;
}

/**
 * Import a state file written by the previous version of the skill (flat <hash>.json).
 * Old findings carry no locus ids, so their convergence keys fall back to the section text.
 */
export function convertLegacyRounds(legacy) {
  if (!legacy || !Array.isArray(legacy.rounds)) throw new CliError('legacy state has no "rounds" array');
  return legacy.rounds.map((round, index) => {
    const n = index + 1;
    const seen = new Map();
    const findings = (round.findings || []).map((finding, position) => {
      const confidence = ['HIGH', 'MED', 'LOW'].includes(upper(finding.confidence)) ? upper(finding.confidence) : 'MED';
      const rawBucket = upper(finding.bucket ?? finding.severity).replace(/_/g, '-');
      let bucket = 'SHOULD-DEFER';
      if (rawBucket === 'MUST-FIX') bucket = confidence === 'HIGH' ? 'MUST-FIX' : 'SHOULD-DEFER';
      else if (rawBucket.includes('CLARIF')) bucket = 'CLARIFICATION';
      else if (rawBucket.includes('REJECT') || confidence === 'LOW') bucket = 'AUTO-REJECT';
      const id = String(finding.id || `X-${position + 1}`);
      const count = (seen.get(id) || 0) + 1;
      seen.set(id, count);
      return {
        uid: `r${n}.${count === 1 ? id : `${id}~${count}`}`,
        id,
        agent: finding.agent || 'unknown',
        round: n,
        locus: [],
        section: String(finding.section ?? ''),
        test: String(finding.test ?? ''),
        confidence,
        bucket,
        isCapOverflow: Boolean(finding.isCapOverflow),
        originalBucket: finding.isCapOverflow ? 'MUST-FIX' : undefined,
        claim: '',
        quote: '',
        evidence: [],
        fix: '',
        reopens: null,
      };
    });
    return {
      n,
      legacy: true,
      revisionHash: round.revisionHash ?? null,
      recordedAt: round.timestamp ?? null,
      quarantined: round.quarantined || round.quarantineAgents || [],
      capOverflowAgents: round.capOverflowAgents || [],
      findings,
    };
  });
}
