# Examples

## Contents
- Example 1: Correct AV finding (HIGH MUST-FIX with verifiable artefact)
- Example 2: Correct REQUIRES CLARIFICATION (two readings that both work)
- Example 3: Auto-rejected scope creep
- Example 4: Cap-overflow round (AV produces 7 HIGHs)
- Example 5: Novelty-stall escape (round 5 with 3 fresh-locus HIGHs)
- Example 6: A finding becomes a fix card and passes the gate
- Example 7: An unverified fix is caught by the gate, not by the next round
- Example 8: Relitigation versus a legitimate reopening

---

## Example 1 — Correct AV finding (HIGH MUST-FIX)

The plan unlocks a form when `RetryPolicy` raises `exhausted`, and the class raises no events: it only computes the delay before the next attempt. As the reviewer reports it, in the JSON marker block:

```json
{
  "id": "AV-1",
  "locus": ["tasks#1.2", "design#d2"],
  "section": "tasks 1.2 / design D2",
  "test": "Claim-unresolvable",
  "confidence": "HIGH",
  "bucket": "MUST-FIX",
  "claim": "RetryPolicy raises no events, so nothing unlocks the form after the last attempt.",
  "quote": "Unlock the form when `RetryPolicy` raises `exhausted`",
  "evidence": ["src/RetryPolicy.ts:12 — nextDelay(attempt) is the only member of the class"],
  "fix": "Unlock the form where UploadClient.send returns the error of the last attempt; say so in task 1.2 and in D2.",
  "reopens": null
}
```

Why this is HIGH and not MED:
- The evidence is an exact line of the artefact, and the plan quote is verbatim.
- The plan text has a single interpretation.
- All 4 tests pass without context guesses. Test 3 decides: this is not a wrong name the implementer corrects on the spot. The whole of task 1.2 rests on an event that does not exist, so its approach has to change; without that the form stays locked, which is the problem the Context section describes.

---

## Example 2 — Correct REQUIRES CLARIFICATION

D1 says the client retries three times, task 2.1 tests five attempts, and nothing in the plan says which number is meant.

```json
{
  "id": "LC-C1",
  "locus": ["design#d1", "tasks#2.1"],
  "section": "design D1 / tasks 2.1",
  "test": "Internal-contradiction",
  "confidence": "MED",
  "bucket": "REQUIRES CLARIFICATION",
  "question": "Three attempts (D1) or five (task 2.1)?",
  "options": ["Three", "Five"],
  "recommended": "Three",
  "default": "Three",
  "evidence": ["plan: design#d1 — retries three times", "plan: tasks#2.1 — tests five attempts"]
}
```

Why CLARIFICATION and not MUST-FIX or SHOULD-DEFER:
- The happy path works with either number, so the contradiction does not block it.
- Only the user can choose. A doubt an artefact can settle (does this flag exist, is this name right) is not a question for the user: it is checked against the artefact.
- Cap: ≤2 CLARIFICATION items per agent. The orchestrator asks all of them, at most 4 per AskUserQuestion call.

---

## Example 3 — Auto-rejected scope creep

Candidate finding (BEFORE Cleanup pass):
> "Plan should also handle the case where the user reviews multiple plans
>  in parallel (multi-plan dashboard mode)."

Cleanup pass: matches "Should also handle <other feature>" auto-reject pattern.
Action: REMOVE during Cleanup. Do NOT bucket as SHOULD-DEFER.

Why auto-reject and not SHOULD-DEFER:
- Multi-plan dashboard is OUT OF SCOPE for this plan (plan is for a single-plan reviewer).
- Adding it would require a new abstraction layer (dashboard / aggregator), violating Test 2 (No-new-abstractions).
- Auto-reject patterns exist precisely to prevent SHOULD-DEFER bucket from filling with scope creep.

---

## Example 4 — Cap-overflow round

Round 5 outputs (hypothetical):

```
AV (Bureaucrat): 7 HIGH MUST-FIX findings
LC (Lawyer): 1 HIGH MUST-FIX
CM (Debugger): 0 HIGH
PM (On-call): 0 HIGH
```

Orchestrator post-processing applies caps (AV cap = 5):

- mustFix = [AV-1, AV-2, AV-3, AV-4, AV-5, LC-1] (6 items in MUST-FIX bucket)
- shouldDefer = [AV-6 (capOverflow=true, originalBucket=MUST-FIX), AV-7 (capOverflow=true)]
- capOverflowAgents = [{ agent: "av", count: 2 }]

Cap-overflow is reported (count > 0 for AV):
- `record.mjs` prints a warning: "av: 2 MUST-FIX finding(s) over the cap were moved to SHOULD-DEFER; they still count as blockers". Tell the user: the visible MUST-FIX bucket is truncated, a manual sanity check or a scope reduction to MVP is worth considering.
- Counts and convergence metrics (P-index, Jaccard, recurrence) STILL count AV-6 and AV-7 as blockers (cap-overflow doesn't hide work from the trajectory tracker), and both get a fix card like any other finding.

---

## Example 5 — Novelty-stall escape

Round 5 of a plan that has been "fixed" 4 times. Trajectory:

| Round | HIGH MUST-FIX | Locus | Intersection-key seen before? |
|---|---|---|---|
| 1 | 1 | (Step 1, Bug-recurrence) | — |
| 2 | 1 | (Step 3, Internal-contradiction) | NO |
| 3 | 1 | (Step 5, Evidence) | NO |
| 4 | 1 | (Step 2, Common-case) | NO |
| 5 | 1 | (Step 7, Claim-unresolvable) | NO |

`record.mjs` computes:
- Round ≥ 5: ✓
- Last 3 rounds (3, 4, 5) each produced ≥1 HIGH MUST-FIX: ✓
- Each of those rounds has a key NOT seen in any earlier round: ✓
- Result: noveltyStall = TRUE.

Verdict: the novelty-stall guard fires.
- `decision: "ask"`, `reason: "novelty-stall-escape"`
- Message: "Novelty-stall: each of the last 3 rounds produced a blocker at a place never flagged before."
- AskUserQuestion options: scope-reduce-to-MVP / change-approach / stop-and-keep-backlog / continue-one-more-round-at-risk
- Default on silence: halt (stop without declaring the plan ready)

This catches plans that are "productive" (each round closes the previous bug) but never actually converge — every fix introduces a fresh bug at a new locus. The plan is producing motion without progress; user must decide whether to scope down or accept the backlog.

The opposite pattern has its own guard: when a finding is about a place that has now had findings in four different rounds, the verdict is `reason: "recurring-locus"` — that place needs a decision, not one more patch.

---

## Example 6 — A finding becomes a fix card and passes the gate

Round 1, finding `r1.AV-1` (HIGH MUST-FIX) at `tasks#1.2` and `design#d2`: the plan tells the implementer to unlock the form in `UploadForm.onError`, and the class has no such handler.

Fix phase:

1. **Verify.** Open `src/UploadForm.ts`: line 41 declares `onFailure(error)`. The claim holds.
2. **Ripple.** `ripple.mjs <plan-id> --term "onError"` → two hits: `tasks#1.2` and `design#d2`. Both are changed.
3. **Patch.** In both places `onError` is replaced by `onFailure`. Nothing is added next to it.
4. **Card.**

```json
[{"findings": ["r1.AV-1"], "disposition": "applied",
  "loci": ["tasks#1.2", "design#d2"],
  "decision": "Task 1.2 and D2 name the real hook, UploadForm.onFailure.",
  "evidence": ["src/UploadForm.ts:41 — onFailure(error) {"],
  "terms": ["onError"]}]
```

Gate: `gate.mjs begin` finds two hunks, both in places the card names, no flags → `next: "dispatch"`. The verifier opens `src/UploadForm.ts:41`, confirms the name, searches the plan for a leftover `onError`, finds none → `{"card": "F-1", "verdict": "PASS", ...}`. `gate.mjs record` → `next: "next-round"`.

Round 2 reviewers see in their context block:

```
- [F-1 · round 1 · applied] `tasks#1.2`, `design#d2` — Task 1.2 and D2 name the real hook, UploadForm.onFailure. — evidence: src/UploadForm.ts:41 — onFailure(error) {
```

---

## Example 7 — An unverified fix is caught by the gate, not by the next round

Finding: "task 2.1 does not say how the test makes an upload fail". The fixer writes into task 2.1: "make the upload fail by throwing from `UploadClient.send`" — a statement about the code that nobody checked.

Without a gate, the next round's Artefact Verifier opens the code, sees that `send` catches its own exceptions and returns an error result, and raises a new HIGH MUST-FIX: the test would pass without the failure path ever running. One whole round — four reviewers over the entire plan — was spent finding a defect the fix itself introduced.

With the gate, the verifier checks rule 2 ("every claim it writes is true") on the diff of that one card, opens the same code, and answers:

```json
{"card": "F-7", "verdict": "FAIL", "reason": "src/UploadClient.ts:88-97 — send() catches its own exceptions and returns an error result, so throwing there does not fail the upload."}
```

`gate.mjs record` → `next: "repair"`, `verifierRunsLeft: 0`. The fixer names a point that does propagate and records it with `fix.mjs update`; `gate.mjs begin` then closes the round without a second verifier run. F-7 is marked as not verified, and the reviewers of the next round are told to check it first. They never see the wrong version.

---

## Example 8 — Relitigation versus a legitimate reopening

Ledger entry from round 1:

```
- [F-1 · round 1 · applied] `tasks#1.2`, `design#d2` — Task 1.2 and D2 name the real hook, UploadForm.onFailure. — evidence: src/UploadForm.ts:41
```

Round 2, the Lawyer writes:

```json
{"id": "LC-1", "locus": ["tasks#1.2"], "confidence": "MED", "bucket": "SHOULD-DEFER",
 "claim": "onFailure would read better as onError.", "evidence": [], "reopens": "F-1"}
```

An opinion about settled text, no evidence → `record.mjs` sets its bucket to `REJECTED-RELITIGATION`. It is kept in the state for the record and nothing is done with it.

Round 2, the Debugger writes:

```json
{"id": "CM-1", "locus": ["tasks#1.2"], "confidence": "HIGH", "bucket": "MUST-FIX",
 "claim": "onFailure runs on every failed attempt, so the form unlocks before the last retry.",
 "evidence": ["src/UploadForm.ts:44 — called on every failed attempt"], "reopens": null}
```

A different defect in the same place: a normal finding. Its fix touches the line F-1 wrote, so the gate demands a declaration, and the card says `"amends": "F-1"` — the hook name F-1 decided still stands, the sentence around it changes.

Had the Debugger shown that `onFailure` itself is the wrong hook, the finding would carry `"reopens": "F-1"` with the artefact line as evidence, and the card would carry `"reopens": "F-1"` too.
