# Output Format Specification

## Contents
- Per-finding format
- JSON marker block schema
- Plain-text trailer
- How the orchestrator reads an output
- Quarantine policy
- Fix-gate verifier output

## Per-finding format

A reviewer writes each finding once, as an object of the JSON marker block; there is no prose version beside it. Before the block it writes at most a short note: whether the fixes listed under "Check these first" hold, which candidates it rejected and by which rule, the result of any extra check its prompt asked for, and what it could not verify. The fields are listed under the schema below. Different agents emphasise different fields per their mandate, but all fields are common.

## JSON marker block schema

Every reviewer ends its output with a JSON block fenced with FOUR backticks (the methodology's chosen fence — distinguishes from inline three-backtick code examples). The block contains a sentinel field `_marker: "self-critique-final"` that the parser uses to identify it.

The orchestrator works from this block alone. A finding that exists only in the prose above it is not recorded.

````json
{
  "_marker": "self-critique-final",
  "agent": "artefact-verifier",
  "round": 3,
  "counters": {
    "auto_rejected": 1,
    "kept": 1,
    "to_clarification": 1,
    "final_high": 1,
    "med": 0,
    "low": 0,
    "claims_checked": 14
  },
  "findings": [
    {
      "id": "AV-1",
      "locus": ["tasks#5.1", "design#d6"],
      "section": "tasks 5.1 / design D6",
      "test": "Claim-unresolvable",
      "confidence": "HIGH",
      "bucket": "MUST-FIX",
      "claim": "What is wrong, and what goes wrong because of it.",
      "quote": "The plan text the finding is about, verbatim.",
      "evidence": ["src/Service.cs:120 — what the artefact shows"],
      "fix": "One or two sentences: the minimal change.",
      "reopens": null
    },
    {
      "id": "AV-C1",
      "locus": ["design#d2"],
      "section": "design D2",
      "test": "Claim-unresolvable",
      "confidence": "MED",
      "bucket": "REQUIRES CLARIFICATION",
      "question": "The doubt, in one phrase.",
      "options": ["Option A", "Option B"],
      "recommended": "Option A",
      "default": "Option A",
      "evidence": ["plan: design#d2 — the sentence that can be read both ways"]
    }
  ]
}
````

| Field | Meaning |
|---|---|
| `agent` | `artefact-verifier`, `logic-contradictions`, `completeness` or `pre-mortem` |
| `round` | The round number from the context block |
| `counters` | Self-critique counts; `claims_checked` (Artefact Verifier only) is the number of plan claims an artefact was opened for |
| `id` | `AV-1`, `LC-2`, …; clarification items `AV-C1`, … The orchestrator prefixes the round: `r3.AV-1` |
| `locus` | Ids from the locus index of the context block, copied exactly; several when the finding spans places, the one to be changed first |
| `section` | The same place in words, for the human reader |
| `test` | Triggered test name: `Claim-unresolvable`, `Internal-contradiction`, `Bug-recurrence`, `Evidence`, `Common-case` or one of the other shared tests; two tests are written `X + Y` |
| `confidence` | `HIGH`, `MED` (default) or `LOW` |
| `bucket` | `MUST-FIX`, `SHOULD-DEFER` or `REQUIRES CLARIFICATION` |
| `claim` | What is wrong, one sentence |
| `quote` | The plan text the finding is about, verbatim |
| `evidence` | What the agent checked, each entry `where — what it shows`; `[]` when nothing was checked |
| `fix` | The minimal change, one or two sentences |
| `reopens` | The ledger entry this finding overturns, or `null` |
| `question`, `options`, `recommended`, `default` | Clarification items only, in place of `claim` / `quote` / `fix`; their `evidence` says what the doubt rests on |

## Plain-text trailer

Immediately after the JSON block every reviewer emits a single-line counter summary:

```
Self-critique log: auto-rejected=N, kept=M, to-CLARIFICATION=K, final HIGH=H, MED=L, LOW=W
```

The trailer cannot carry findings. Its role is to tell a reviewer that found nothing from a reviewer whose findings were lost.

## How the orchestrator reads an output

`record.mjs` parses each saved output in this order:

1. The LAST fenced block (three or more backticks) that parses as JSON and carries `_marker: "self-critique-final"`. Earlier blocks are examples and are skipped.
2. Failing that, an unfenced JSON object carrying the marker.
3. The only repair attempted on malformed JSON is removing trailing commas; a repaired block is reported in `warnings`.
4. No usable JSON, and the trailer reports `kept=0` and `to-CLARIFICATION=0` → an empty result (the reviewer found nothing and only the block is broken).
5. Anything else → the reviewer is reported for re-dispatch. Nothing is recorded for the round until every reviewer is either readable or explicitly quarantined.

Normalisation of what was read:

- `confidence` other than HIGH / LOW becomes MED.
- A `MUST-FIX` that is not HIGH becomes `SHOULD-DEFER`; anything LOW becomes `AUTO-REJECT` and is not acted on.
- `locus` entries are matched against the index (case-insensitive; "tasks 5.1" and "design D6" are tolerated). An unknown id is reported in `warnings`; a finding with no resolved locus falls back to its section text as the convergence key.
- A finding with `reopens` that is not HIGH or has no evidence becomes `REJECTED-RELITIGATION` and is not acted on; `warnings` names it. The exception is an entry the previous round closed without a verifier's check: a finding about it counts like any other.
- Per-agent MUST-FIX caps (AV 5, others 3): overflow moves to `SHOULD-DEFER` with `isCapOverflow`, and still counts as a blocker.

## Quarantine policy

If a reviewer's output cannot be read:

- Re-dispatch the same reviewer up to 2 times (3 total attempts including the initial).
- API errors (429, overload, network, timeout) consume the same retry budget.
- Mixed parse-failure + API-error counts cumulatively (a budget of 2 means at most 2 re-dispatches regardless of error type).

After exhausting retries, `record.mjs <plan-id> --quarantine <agent>` records the round with partial coverage:

- The quarantined reviewer is named in the verdict notes.
- A round with nothing left to apply does not count as converged while a reviewer is missing: the verdict asks the user to run another round or to accept partial coverage (`gate.mjs begin <plan-id> --accept-partial-coverage`). On silence another round runs once; when the same reviewer is missing again, the review stops.
- The quarantine is per round — the next round dispatches all four again.

## Fix-gate verifier output

The `cr-fix-verifier` agent ends its output with one JSON block fenced with four backticks, carrying `_marker: "fix-gate-final"`:

````json
{
  "_marker": "fix-gate-final",
  "round": 3,
  "iteration": 1,
  "cards": [
    {"card": "F-12", "verdict": "PASS", "reason": "src/Service.cs:120 confirms the hook name the fix writes."},
    {"card": "F-13", "verdict": "FAIL", "reason": "tasks#2.1 still names the old handler."}
  ],
  "collateral": [
    {"locus": "design#d4", "issue": "D4 still says the check runs before the lookup; the fix moved it after."}
  ]
}
````

`gate.mjs record` requires a verdict for every card the gate handed out. A missing verdict or an unreadable block exits with code 3 and the verifier is dispatched again.
