#!/usr/bin/env node
// Where else does the plan say this? Run before patching, so every statement of the same fact
// is changed in one go instead of being found as a contradiction in the next round.
//
// Usage:
//   node ripple.mjs <plan-id> --term "<text>" [--term "<text>" ...]
//   node ripple.mjs <plan-id> --locus <locus-id>
//
//   --term    literal text (case-insensitive): an identifier, a number, a phrase
//   --locus   list the identifiers this place mentions and where else each of them occurs

import { assemble, buildIndex, currentSources, resolveLocus } from './lib/plan.mjs';
import { requireState, resolveStateRoot } from './lib/store.mjs';
import { CliError, parseArgs, runCli } from './lib/util.mjs';

const HELP = `Usage:
  node ripple.mjs <plan-id> --term "<text>" [--term "<text>" ...]
  node ripple.mjs <plan-id> --locus <locus-id>
Lists every place of the plan that mentions the term(s), with file and line.`;

const clip = (value, max) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

/** Identifier-like tokens of a text: code spans, file:line references, section and task ids, CamelCase names. */
function candidateTerms(lines) {
  const found = new Set();
  for (const line of lines) {
    for (const match of line.matchAll(/`([^`\n]{2,80})`/g)) found.add(match[1].trim());
    for (const match of line.matchAll(/\b[\w./\\-]+\.[A-Za-z]{1,5}:\d+(?:-\d+)?/g)) found.add(match[0]);
    for (const match of line.matchAll(/\b[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+\b/g)) found.add(match[0]);
    for (const match of line.matchAll(/\b[a-z]+(?:_[a-z0-9]+)+\b/g)) found.add(match[0]);
    for (const match of line.matchAll(/\b[A-Z]{1,3}\d+[a-z]?\b/g)) found.add(match[0]);
  }
  return [...found].filter(term => term.length >= 2);
}

runCli(() => {
  const { positional, options } = parseArgs(process.argv.slice(2), { valueOptions: ['locus', 'term'] });
  // --term may repeat and may contain commas, so every occurrence is collected by hand.
  const argv = process.argv.slice(2);
  const terms = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === '--term' && i + 1 < argv.length) terms.push(argv[i + 1]);
  if (options.help || positional.length === 0) {
    process.stdout.write(HELP + '\n');
    return undefined;
  }
  const planId = positional[0];
  const state = requireState(resolveStateRoot(), planId);
  const sources = currentSources(state);
  const staged = assemble(sources.files, sources.root);
  const index = buildIndex(staged);

  const search = (term, excludeLocus) => {
    const needle = term.toLowerCase();
    const hits = [];
    staged.lines.forEach((line, i) => {
      if (staged.origin[i] === 0 || !line.toLowerCase().includes(needle)) return;
      const locus = index.lineLocus[i];
      if (excludeLocus && locus === excludeLocus) return;
      const file = staged.files.find(entry => i >= entry.start && i < entry.end);
      hits.push({ locus, file: file ? file.rel : '', line: staged.origin[i], text: clip(line.trim(), 160) });
    });
    return hits;
  };

  if (options.locus) {
    const locus = resolveLocus(options.locus, index);
    if (!locus) throw new CliError(`unknown place "${options.locus}"; ids are listed in the reviewer context block`);
    const own = staged.lines.filter((_, i) => index.lineLocus[i] === locus);
    const shared = candidateTerms(own)
      .map(term => {
        const hits = search(term, locus);
        return { term, elsewhere: hits.length, places: [...new Set(hits.map(hit => hit.locus).filter(Boolean))] };
      })
      .filter(entry => entry.elsewhere > 0)
      .sort((p, q) => q.elsewhere - p.elsewhere)
      .slice(0, 25);
    return {
      ok: true,
      planId,
      locus,
      sharedTerms: shared,
      next: shared.length > 0 ? 'These identifiers also occur in other places. Run --term on the ones your fix changes the meaning of.' : 'Nothing this place names occurs anywhere else.',
    };
  }

  if (terms.length === 0) throw new CliError(`give --term or --locus\n${HELP}`);
  const results = terms.map(term => {
    const hits = search(term, null);
    return { term, occurrences: hits.length, places: [...new Set(hits.map(hit => hit.locus).filter(Boolean))], hits };
  });
  return {
    ok: true,
    planId,
    results,
    next: 'Every hit states or relies on the same thing. Change all of them in one patch, or note in the card why a hit is unaffected.',
  };
});
