// Parsing and normalising reviewer output: JSON marker block, trailer, buckets, caps, loci, keys.

import { resolveLocus } from './plan.mjs';
import { upper } from './util.mjs';

export const REVIEW_MARKER = 'self-critique-final';
export const GATE_MARKER = 'fix-gate-final';

/** Fields every finding carries in the JSON marker block (clarifications add question/options). */
export const FINDING_FIELDS = ['id', 'locus', 'section', 'test', 'confidence', 'bucket', 'claim', 'quote', 'evidence', 'fix', 'reopens'];

const TRAILER =
  /Self-critique log:\s*auto-rejected=(\d+),\s*kept=(\d+),\s*to-CLARIFICATION=(\d+),\s*final HIGH=(\d+),\s*MED=(\d+),\s*LOW=(\d+)/i;

// ---------------------------------------------------------------------------------------------
// Extraction

function tryParse(body) {
  try {
    return { value: JSON.parse(body), repaired: false };
  } catch {
    /* fall through to the one repair we allow */
  }
  try {
    // The only tolerated defect: trailing commas before a closing bracket.
    return { value: JSON.parse(body.replace(/,\s*([}\]])/g, '$1')), repaired: true };
  } catch (err) {
    return { value: null, error: err.message };
  }
}

/** The object literal that starts at `open`, or null when its braces never balance. */
function balancedObject(text, open) {
  let depth = 0;
  let inString = false;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(open, i + 1);
    }
  }
  return null;
}

/**
 * Find the last JSON object carrying `"_marker": <marker>`.
 * Fenced blocks are preferred (earlier ones are examples and are skipped by taking the last);
 * an unfenced object is accepted as a fallback.
 */
export function extractMarkedJson(text, marker) {
  const fenced = [];
  const fence = /(`{3,})[ \t]*[A-Za-z0-9_-]*[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*\1(?!`)/g;
  let match;
  while ((match = fence.exec(text)) !== null) fenced.push(match[2]);

  let lastError = null;
  for (let i = fenced.length - 1; i >= 0; i--) {
    if (!fenced[i].includes('_marker')) continue;
    const parsed = tryParse(fenced[i]);
    if (parsed.value && parsed.value._marker === marker) return parsed;
    if (!parsed.value) lastError = parsed.error;
  }

  const needle = text.lastIndexOf('"_marker"');
  if (needle !== -1) {
    let open = text.lastIndexOf('{', needle);
    for (let attempts = 0; open !== -1 && attempts < 200; attempts++) {
      const body = balancedObject(text, open);
      if (body && body.includes('"_marker"')) {
        const parsed = tryParse(body);
        if (parsed.value && parsed.value._marker === marker) return parsed;
        if (!parsed.value) lastError = parsed.error;
      }
      open = open === 0 ? -1 : text.lastIndexOf('{', open - 1);
    }
  }
  return { value: null, error: lastError };
}

export function parseTrailer(text) {
  const m = TRAILER.exec(text);
  if (!m) return null;
  return {
    auto_rejected: Number(m[1]),
    kept: Number(m[2]),
    to_clarification: Number(m[3]),
    final_high: Number(m[4]),
    med: Number(m[5]),
    low: Number(m[6]),
  };
}

/**
 * Parse one reviewer's output.
 * A reviewer whose findings cannot be recovered is never treated as "found nothing": it is
 * reported for re-dispatch. The trailer alone is accepted only when it reports zero findings.
 */
export function parseReviewOutput(text) {
  const warnings = [];
  const json = extractMarkedJson(text, REVIEW_MARKER);
  const trailer = parseTrailer(text);

  if (json.value) {
    const raw = json.value;
    if (!Array.isArray(raw.findings)) {
      return { ok: false, quarantine: true, reason: 'the JSON marker block has no "findings" array' };
    }
    if (json.repaired) warnings.push('JSON marker block needed repair (trailing commas removed)');
    const counters = raw.counters && typeof raw.counters === 'object' ? raw.counters : trailer;
    if (trailer && raw.counters && Number(raw.counters.final_high) !== trailer.final_high) {
      warnings.push('counters in the JSON block and in the trailer disagree');
    }
    return { ok: true, source: 'json', findings: raw.findings, counters, declaredRound: raw.round ?? null, warnings };
  }

  if (trailer && trailer.kept === 0 && trailer.to_clarification === 0) {
    warnings.push('JSON marker block missing or malformed; the trailer reports zero findings, accepted as an empty result');
    return { ok: true, source: 'trailer', findings: [], counters: trailer, declaredRound: null, warnings };
  }

  const reason = trailer
    ? `JSON marker block missing or malformed${json.error ? ` (${json.error})` : ''}, while the trailer reports ` +
      `${trailer.kept} kept finding(s) and ${trailer.to_clarification} clarification(s): their content cannot be recovered`
    : 'neither a JSON marker block nor the plain-text trailer was found';
  return { ok: false, quarantine: true, reason };
}

// ---------------------------------------------------------------------------------------------
// Normalisation

const text = value => (value === null || value === undefined ? '' : String(value).trim());
const list = value => (Array.isArray(value) ? value : value === null || value === undefined || value === '' ? [] : [value]);

function normConfidence(raw) {
  const value = upper(raw);
  if (value === 'HIGH') return 'HIGH';
  if (value === 'LOW') return 'LOW';
  return 'MED'; // MED is the documented default
}

function normBucket(raw, confidence) {
  const value = upper(raw).replace(/_/g, '-');
  if (confidence === 'LOW' || value.includes('REJECT')) return 'AUTO-REJECT';
  if (value.includes('CLARIF')) return 'CLARIFICATION';
  if (value === 'MUST-FIX' || value === 'MUSTFIX') return confidence === 'HIGH' ? 'MUST-FIX' : 'SHOULD-DEFER';
  return 'SHOULD-DEFER';
}

/**
 * Bring a raw finding into the stored shape and resolve its loci against the index.
 * `takenUids` keeps uids unique across the four reviewers of a round.
 */
export function normalizeFinding(raw, agent, round, position, index, takenUids) {
  const warnings = [];
  const confidence = normConfidence(raw.confidence);
  const bucket = normBucket(raw.bucket ?? raw.severity, confidence);
  const id = text(raw.id) || `${agent.toUpperCase()}-${position + 1}`;

  let uid = `r${round}.${id}`;
  for (let n = 2; takenUids.has(uid.toLowerCase()); n++) uid = `r${round}.${id}~${n}`;
  takenUids.add(uid.toLowerCase());

  const locus = [];
  const unresolved = [];
  for (const entry of list(raw.locus).map(text).filter(Boolean)) {
    const resolved = resolveLocus(entry, index);
    if (resolved) {
      if (!locus.includes(resolved)) locus.push(resolved);
    } else {
      unresolved.push(entry);
    }
  }
  if (unresolved.length > 0) warnings.push(`unknown locus id(s): ${unresolved.join(', ')}`);
  if (locus.length === 0 && bucket !== 'CLARIFICATION' && bucket !== 'AUTO-REJECT') {
    warnings.push('no locus id resolved; the convergence key falls back to the section text');
  }

  const finding = {
    uid,
    id,
    agent,
    round,
    locus,
    section: text(raw.section),
    test: list(raw.test).map(text).filter(Boolean).join(' + '),
    confidence,
    bucket,
    isCapOverflow: false,
    claim: text(raw.claim),
    quote: text(raw.quote),
    evidence: list(raw.evidence).map(text).filter(Boolean),
    fix: text(raw.fix),
    reopens: text(raw.reopens) || null,
  };
  if (bucket === 'CLARIFICATION') {
    finding.question = text(raw.question) || finding.claim;
    // A clarification is often written as a question only: the question is then what it claims.
    if (!finding.claim) finding.claim = finding.question;
    finding.options = list(raw.options).map(text).filter(Boolean);
    finding.recommended = text(raw.recommended) || null;
    finding.default = text(raw.default) || null;
  }
  if ((bucket === 'MUST-FIX' || bucket === 'SHOULD-DEFER') && !finding.claim) {
    warnings.push('finding has no "claim"; the fix phase has only the section label to go on');
  }
  if (warnings.length > 0) finding.warnings = warnings;
  return finding;
}

/**
 * Per-agent MUST-FIX caps. Overflow moves to SHOULD-DEFER but keeps counting as a blocker
 * (`isCapOverflow` + `originalBucket`), so truncation never looks like convergence.
 */
export function applyCaps(findings, caps) {
  const overflow = {};
  const taken = {};
  const rank = { HIGH: 0, MED: 1, LOW: 2 };
  const ordered = findings
    .map((finding, position) => ({ finding, position }))
    .sort((p, q) => rank[p.finding.confidence] - rank[q.finding.confidence] || p.position - q.position);
  for (const { finding } of ordered) {
    if (finding.bucket !== 'MUST-FIX') continue;
    const cap = caps[finding.agent] ?? 5;
    taken[finding.agent] = (taken[finding.agent] || 0) + 1;
    if (taken[finding.agent] > cap) {
      finding.bucket = 'SHOULD-DEFER';
      finding.isCapOverflow = true;
      finding.originalBucket = 'MUST-FIX';
      overflow[finding.agent] = (overflow[finding.agent] || 0) + 1;
    }
  }
  return Object.entries(overflow).map(([agent, count]) => ({ agent, count }));
}

/**
 * A finding that reopens a settled fix must prove the fix wrong: HIGH confidence and evidence.
 * Anything weaker is an opinion about text that was already decided, and is set aside.
 * A fix the previous round closed without a verifier's check is not settled yet: the reviewers of
 * this round are asked to check it, so what they find about it counts like any other finding.
 */
export function applyReopenRule(finding, fixes) {
  if (!finding.reopens) return;
  const target = fixes.find(fix => fix.id.toLowerCase() === finding.reopens.toLowerCase());
  if (!target) {
    finding.warnings = [...(finding.warnings || []), `"reopens" names an unknown ledger entry (${finding.reopens}); ignored`];
    finding.reopens = null;
    return;
  }
  finding.reopens = target.id;
  const unchecked = target.unverified && target.round === finding.round - 1;
  if (!unchecked && (finding.confidence !== 'HIGH' || finding.evidence.length === 0)) {
    finding.preFilterBucket = finding.bucket;
    finding.bucket = 'REJECTED-RELITIGATION';
  }
}

// ---------------------------------------------------------------------------------------------
// Classification and keys

export const isHigh = finding => finding.confidence === 'HIGH';
export const isMustFix = finding =>
  isHigh(finding) && (finding.bucket === 'MUST-FIX' || (finding.isCapOverflow && finding.originalBucket === 'MUST-FIX'));
export const isShouldDefer = finding => finding.bucket === 'SHOULD-DEFER' && !isMustFix(finding);
export const isClarification = finding => finding.bucket === 'CLARIFICATION';

/** Findings the fix phase must deal with, under the configured apply scope. */
export function isActionable(finding, thresholds) {
  return isMustFix(finding) || (thresholds.applyScope !== 'must-fix' && isShouldDefer(finding));
}

/** Findings that need a ledger card before the round can be closed. */
export function needsCard(finding, thresholds) {
  return isActionable(finding, thresholds) || isClarification(finding);
}

/** The chain of fixes a card continues: earlier cards first, the card itself last. One id: it patches text no fix wrote. */
export function patchChain(card, fixes) {
  const parents = [].concat(card.amends || [], card.reopens || []).map(id => fixes.find(fix => fix.id === id)).filter(fix => fix && fix.disposition === 'applied' && fix !== card);
  const longest = parents.map(parent => patchChain(parent, fixes)).sort((p, q) => q.length - p.length)[0] || [];
  return [...longest, card.id];
}

/** A card whose question the user has neither answered nor ruled on. It outlives its round: the answer may come in any later one. */
export const isOpenQuestion = fix => fix.disposition === 'needs-user' && !fix.answered && !fix.userDecision;

/** An edit the user made while the round was open: it answers no finding, and neither the verifier nor a reviewer has seen it. */
export const isUsersEdit = fix => fix.disposition === 'applied' && (fix.findings || []).length === 0 && !fix.answers;

/**
 * Convergence keys of a finding: one per (locus, test). Without a resolved locus the key falls
 * back to the normalised section text, which matches across rounds only by luck.
 */
export function findingKeys(finding) {
  const tests = String(finding.test || 'unknown')
    .split('+')
    .map(part => part.toLowerCase().trim())
    .filter(Boolean);
  const places =
    finding.locus && finding.locus.length > 0
      ? finding.locus
      : [`text:${String(finding.section || '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 100) || 'unknown'}`];
  const keys = [];
  for (const place of places) for (const test of tests.length ? tests : ['unknown']) keys.push(`${place}::${test}`);
  return keys;
}

/**
 * Group findings for the fix phase. Findings that name exactly the same places are about one
 * piece of text: one group, one patch. Groups that share only some of their places are linked
 * through `overlaps`, so their patches are decided together without being forced onto one card.
 * (Merging everything that shares any place chains a whole small plan into a single group.)
 * Returns groups ordered blockers first, then by first appearance.
 */
export function groupForFix(findings) {
  const byPlaces = new Map();
  for (const finding of findings) {
    const loci = [...new Set(finding.locus || [])];
    // A finding with no resolved place cannot be matched to another one: it stands alone.
    const key = loci.length > 0 ? [...loci].sort().join('|') : `finding:${finding.uid}`;
    if (!byPlaces.has(key)) byPlaces.set(key, { loci, members: [] });
    byPlaces.get(key).members.push(finding);
  }
  const groups = [...byPlaces.values()].map(({ loci, members }) => ({
    loci,
    findings: members.map(member => member.uid),
    agents: [...new Set(members.map(member => member.agent))],
    hasMustFix: members.some(isMustFix),
    needsUser: members.some(isClarification),
  }));
  groups.sort((p, q) => Number(q.hasMustFix) - Number(p.hasMustFix));
  const named = groups.map((group, i) => ({ group: `G${i + 1}`, ...group }));
  for (const group of named) {
    group.overlaps = named.filter(other => other !== group && other.loci.some(locus => group.loci.includes(locus))).map(other => other.group);
  }
  return named;
}
