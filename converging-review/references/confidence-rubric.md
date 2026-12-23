# Confidence Rubric and 4-test Pre-filter

Background for the orchestrator. The reviewers do not read this file: what they apply is in their own definitions (`agents/cr-*.md`), and where the two differ, the definitions hold.

## Contents
- 4-test pre-filter (what counts as MUST-FIX)
- Confidence levels (HIGH / MED / LOW)
- Anti-overconfidence trigger
- Decoupled critique-revision pipeline

## 4-test pre-filter

MUST-FIX takes ALL FOUR tests below. The tests choose the bucket, they do not decide whether a defect is reported. A real defect that fails test 1, 2 or 3 is reported as SHOULD-DEFER; if it fails test 2, the fix says that it needs re-planning. A concern that fails test 4 is already settled and is not reported.

### Test 1 — Bug-recurrence

Without the fix, the scenario from the plan's Context section cannot complete on happy path (deterministically blocked). For non-code artefacts, "happy path" maps to the artefact's primary completion criterion (skill triggers correctly, prompt produces specified output, document section renders, etc.).

### Test 2 — No-new-abstractions

The fix is implementable in ≤20 units of change (see the Artefact applicability table in any of the four reviewer agent definitions, such as `agents/cr-artefact-verifier.md`, for unit definitions per artefact type). A new abstraction, service, endpoint, skill umbrella, prompt section, config system, cache, or circuit-breaker is **scope creep, NOT a blocker**.

### Test 3 — Not-discoverable-at-dev-time

The concern is a blocker only if discovery during implementation forces a re-plan (the approach is wrong, the step's intent collapses). Trivial fixes during implementation (renames, imports, typos) are NOT blockers. Absence of an artefact on which an entire step depends IS a blocker.

### Test 4 — Not-already-addressed

Read the "Settled decisions (ledger)" section of the context block: what earlier rounds decided, with the evidence behind each decision. A concern an entry already answers → NOT a finding. Reformulating an accepted fix → NOT a finding. Reopening an entry takes a HIGH finding with evidence that the entry is wrong, named in `reopens`; an entry the gate did not verify may be contested in the next round without HIGH. Empty ledger (round 1) → auto-pass.

### Fallbacks

- No "Context" section → Test 1 disabled, cr-completeness agent disabled (see edge-cases.md → Reviewer cases).
- Empty ledger (round 1) → Test 4 auto-passes.

## Confidence levels

Every finding gets HIGH / MED / LOW. Default is MED.

### HIGH

Awarded only when ALL of these hold:
- Exact citation of the artefact (file path + line number, section heading, API name, verbatim snippet — any verifiable identifier).
- A single dominant interpretation of the plan text.
- All four pre-filter tests pass without context guesses.

### MED

A real defect that is not a blocker (it fails test 1, 2 or 3), or a plausible one with an ambiguous interpretation, no exact citation, or a test contested under a reasonable counter-prior. A defect that can be quoted from the plan or shown in an artefact is MED at least. Default when in doubt.

### LOW

Speculation ("what if…"), or an artefact that "should be" there without a verbatim citation. Failing a test never makes a shown defect LOW.

### Tie-break rules

- Doubt between HIGH and MED → MED.
- Confidence determines the bucket: HIGH → MUST-FIX, MED → SHOULD-DEFER (or CLARIFICATION when only the user can settle it), LOW → auto-reject.

## Anti-overconfidence trigger

If an agent has n≥4 findings AND ≥60% are HIGH, re-test every HIGH: 60%+ HIGH at n≥4 suggests the agent is over-flagging. Downgrade to MED only those that fail the second-pass 4-test re-check. Findings with verifiable artefact citations (Artefact-verifier outputs in particular) are protected from this downgrade.

## Decoupled critique-revision pipeline (per finding)

After classification, each agent runs the following pipeline before emitting findings. This is a deterministic 4-step procedure executed in order.

### Step 1 — Cleanup

Run each finding through the auto-reject patterns (see auto-reject-patterns.md). Remove ONLY exact matches. Do NOT invent new rejection reasons. The patterns reject wishes for more than the plan promises, not a gap in something the plan itself promises or relies on.

### Step 2 — Classify

Bucket each survivor: MUST-FIX / SHOULD-DEFER / REQUIRES CLARIFICATION based on the 4-test pass/contestation pattern + Confidence + anti-overconfidence trigger. A doubt about severity → SHOULD-DEFER; a doubt only the user can settle → CLARIFICATION. Never silently delete.

### Step 3 — Revision (decoupled re-check)

For each HIGH, run the 4-test pre-filter a SECOND time with the OPPOSITE prior — ask "what if this finding is mistaken or scope creep dressed as a blocker?". If at least one test becomes contested under the opposite prior, downgrade to MED.

This step decouples generation (initial classification) from measurement (revised classification), reducing choice-supportive bias of the agent's own first-pass output (see arXiv 2404.09127 / CRITIC frameworks).

Findings with exact verifiable artefact citations (file:line + snippet) are protected from this downgrade.

### Step 4 — Second look

Go down the locus index once more. For every place: was a defect noticed there that is not in the list? Add it, or name the rule that rejects it. Zero findings is a valid result once the whole plan has been checked; do not manufacture findings to fill space.
