# Fix Phase and Fix Gate

## Contents
- Why the fix phase exists
- Cards and dispositions
- The five rules of a patch
- Fix gate: deterministic checks
- Fix gate: the verifier agent
- When to ask the user
- The ledger

## Why the fix phase exists

A review round can only find defects. What happens between rounds decides whether the review converges. A fix written without being checked, or one that changes a single place out of several that state the same fact, comes back as the next round's blocker — and then the review is reviewing its own repairs.

The fix phase makes every change verified, complete and no bigger than the finding. The fix gate checks it while a mistake still costs a paragraph, not a round.

## Cards and dispositions

Every finding that needs dealing with ends on exactly one ledger card: MUST-FIX, SHOULD-DEFER and REQUIRES CLARIFICATION (with `applyScope: "must-fix"` in `config/thresholds.json`, SHOULD-DEFER findings are left out). One card may cover several findings. A `fixPlan` group holds the findings that name exactly the same places: one patch, hence one card. Groups that share only some places list each other in `overlaps`; they are decided together, and end on one card when the result is a single change.

| Disposition | When | Required fields |
|---|---|---|
| `applied` | The claim was verified and the plan was changed | `findings` (or `answers`), `loci`, `decision`, `evidence`; optional `terms`, `amends`, `reopens` |
| `rejected` | Verification refuted the claim | `findings`, `reason`, `evidence` |
| `deferred` | The claim is true but lies outside what the plan sets out to do | `findings`, `reason` |
| `needs-user` | It takes a decision only the user can make | `findings`, `question`; later `answered`, `answer` |

Field meanings:

- `findings` — finding ids as `record.mjs` printed them (`r2.AV-1`).
- `loci` — every place the patch touched, as locus ids. A place the fix created (a new task) is valid.
- `decision` — what the plan now states, in one or two sentences. Reviewers of later rounds read this line.
- `evidence` — what you checked before writing the change: an artefact (`path:line — what it shows`) or, for a change that only makes the plan consistent with itself, the plan place it follows (`plan: design#d1 — the sentence`).
- `terms` — the identifiers or phrases you ran `ripple.mjs` with. The gate lists where they still occur outside the card's places.
- `answer` — what the user answered to a clarification the card covers. Valid on any disposition. It is shown to the verifier as given by the user, apart from the evidence: an answer cannot be checked against an artefact, and a verifier that is not told about it will doubt the fix.
- `answers` — on an `applied` card, in place of `findings`: id of an answered `needs-user` card of an earlier round. The edit follows from what the user said, not from a finding of this round. The question and the answer are shown to the verifier.
- `amends` — id of an earlier applied card whose text this patch adjusts while its decision still holds. A list of ids (`["F-1", "F-4"]`) when the patch adjusts text of several cards: the gate wants every one of them declared.
- `reopens` — id of a settled card of an earlier round whose decision this patch overturns, or a list of ids. An answer of the user can be overturned only by the user. Otherwise accepted when the card covers a HIGH finding that carries evidence, when it follows from what the user said (`answer`, `answers` or `userDecision`), or when the previous round closed the reopened card without a verifier's check. The ledger marks the reopened card as overturned.
- A chain of fixes: a card that `amends` or `reopens` a card which itself did so is the third patch in a row to the same text. Only the first `patchChainMax` (2) patches in a row may add to a text: the gate refuses a later one that makes the rewritten text longer, counted in words. `userDecision` lifts the refusal.
- `userDecision` — the user's own ruling on the card, recorded after the gate escalated ("keep as is, at risk", "restored, leave unfixed"). It settles the card without the verifier. Valid on any disposition. An `applied` card that carries it needs no `findings`: this is how an edit the user made while the round was open is recorded; the reviewers of the next round are told to check it first. When such an edit, or one that followed from an answer, is taken back: restore the text and make the card `deferred` with a `reason` and `userDecision`.

Commands:

```bash
node scripts/fix.mjs add <plan-id> --file <cards.json>     # a JSON array of cards
node scripts/fix.mjs update <plan-id> --file <card.json>   # {"id": "F-3", ...changed fields}
node scripts/fix.mjs list <plan-id>                        # cards of the round, findings still uncarded
```

`add` is all-or-nothing: one invalid card and none is added. `update` works on cards of the current round and puts the card back in the gate. On an open question of an earlier round it records the answer and nothing else. Any other card of an earlier round is settled history; to overturn it, write a new card with `reopens`.

## The five rules of a patch

1. **Verify before you write.** Check the finding's claim against the plan text and, when it says anything about code, files, APIs or behaviour, against the artefact itself. A MED finding is unverified by definition. A claim that does not hold is `rejected`, with the line that refutes it. Every statement the patch itself makes about something outside the plan must be one you have just checked.
2. **Patch every place at once.** A plan states the same fact in several places — a decision, the requirement that follows from it, the task that implements it, the check that verifies it. Run `ripple.mjs --locus <id>` to see which identifiers of the place occur elsewhere and `ripple.mjs --term "<text>"` to list every occurrence. Each hit is changed in the same patch or consciously left alone.
3. **One patch per place.** Findings of different reviewers about the same place are reconciled into one change. Two reviewers proposing incompatible fixes for one place is a question for the user, not a reason to write both.
4. **Stay inside the finding.** Replace text in place; do not leave the old statement next to the new one. No new sections, tasks or mechanisms the finding did not ask for. No review history in the plan — no "the previous revision said", no Changelog entry. Budget: `fixBudgetLines` (20) added lines per finding; a fix that needs more is a re-plan decision for the user.
5. **Leave settled decisions alone.** Text written by an earlier fix is touched only on purpose: `amends` when the earlier decision still holds, `reopens` when a HIGH finding with evidence, or the user, overturns it.

Patches go to the plan's source files. The staged copies in the state folder (`plan.rN.md`) are snapshots for the reviewers and for the diff; editing them changes nothing.

## Fix gate: deterministic checks

`gate.mjs begin` compares the plan as the reviewers of the round saw it with the plan as it is now.

Blocking — the verifier is not dispatched until these are gone:

| Flag | Cause | Remedy |
|---|---|---|
| Findings without a card | A finding of the round is on no card | `fix.mjs add` |
| Edit no applied card accounts for | A changed place is named by no applied card (also when the stray edit sits right next to a legitimate one) | Add the place to the card's `loci`, or undo the edit if it is your own. An edit the user made stays: an `applied` card with `userDecision` and no `findings` |
| Applied card that changed nothing | No change in any place the card names | Make the change, or change the disposition |
| Re-edit of an earlier fix | Lines written by an earlier applied card were replaced, and no covering card declares `amends` or `reopens` | Declare it, or restore the text |
| Unverified repair | The last gate run reported collateral defects and no card is back in the gate | `fix.mjs update` on the card responsible |

Advisory — reported, not blocking:

- **Over budget** — a card added more than `fixBudgetLines` lines per finding.
- **History in the plan** — added lines read like review history ("the previous revision…", "round 3 found…").
- **Same term elsewhere** — a term from the card's `terms` still occurs outside the card's places.

The gate also measures the change: lines added, lines replaced, and how many of the replaced lines had been written by earlier fix phases (`refixLines`). Those numbers feed the refix-stall guard and the ledger.

## Fix gate: the verifier agent

With no blocking flag, `gate.mjs begin` writes a context block and names one agent to dispatch, `cr-fix-verifier`. It gets every card that is not settled yet — applied, rejected and deferred — with the findings behind it, the recorded decision and evidence, and the diff of the card's places.

The verifier answers PASS or FAIL per card:

- an applied card passes when the change closes the finding, every claim it writes checks out against the artefact and holds in every case the plan allows, no other place still states the old version or promises the opposite, and nothing next to it broke; extra text fails it only when it makes claims nobody verified;
- a rejected card passes when the recorded evidence really refutes the finding;
- a deferred card passes when the finding really is out of scope.

It may also report collateral defects: damage a fix did in a place no card names.

`gate.mjs record` reads the verdicts:

| Result | `next` |
|---|---|
| Every card passed, no collateral, a question to the user is open (of this round or an earlier one) | `ask-user` |
| Every card passed, no collateral, nothing was applied or the round was the final one, every reviewer was heard (or the user accepted partial coverage) | `converged` |
| Every card passed, no collateral | `next-round` |
| The plan was edited while the verifier was at work | `resolve-blocking` |
| A card failed for the first time, or collateral was reported | `repair` |
| A card failed for the second time | `escalate` |

**How many times the verifier runs.** `gateMaxIterations` (1) times per round at most: once. A second run would check nothing but the repair of what the first run failed, at about the price of the first.

On `repair`: correct the plan, record what changed with `fix.mjs update` on the responsible card, run `gate.mjs begin` again. What happens then depends on whether a verifier run is left (`verifierRunsLeft` in the answer):

- **No run left** (the default). `gate.mjs begin` closes the round. The repaired cards are settled and marked as not verified by the gate; so is any card written after the verifier ran. The ledger shows the mark, the progress report lists them under "Open", and the context block of the next round's reviewers opens with "Check these first", naming each card and the objection the verifier raised before the repair. A round that closes with such a card always leads to another round: unchecked text is never the last word.
- **A run left** (`gateMaxIterations` set to 2). The verifier is dispatched again for the cards that are not settled. It is shown, per card, the verdict of the previous run and what changed in the card's places since, plus the collateral defects that run reported. A card it fails again goes to the user.

A failed card for which no repair was recorded keeps the verifier's objection: `gate.mjs begin` answers `escalate` for it instead of closing the round.

On `escalate`: repair the card and record the repair if you can; otherwise the user rules on each failed card. Keep the fix at risk → `fix.mjs update` with `"userDecision"`. Restore the original text → undo the edit, then `fix.mjs update` with `"disposition": "deferred"`, a `reason` and `"userDecision"`. Either way the card is settled, and `gate.mjs begin` closes the round.

A round is closed when its gate passes, or when every card the verifier failed has a recorded repair and no verifier run is left. `begin.mjs` refuses to open the next round before that. `--force` overrides: a fix the gate failed goes to the next round as not verified, and findings without a card are dropped.

## When to ask the user

Ask (AskUserQuestion) instead of deciding yourself when:

- two reviewers propose incompatible fixes for the same place, or a finding has two valid resolutions;
- the fix would change what the plan sets out to do;
- the fix needs more than the line budget;
- you cannot verify a claim and cannot refute it either;
- the gate answers `escalate` and you cannot repair the card yourself.

An unanswered question becomes a `needs-user` card. The review does not converge while one is open.

## The ledger

`state.json` holds the cards; `ledger.md` next to it is the same content for a person to read: the progress report (a grid with one column per round — see "Progress report" in [edge-cases.md](edge-cases.md)) and one line per decision. `state.mjs ledger <plan-id>` prints it.

The ledger replaces the plan's Changelog as the review's memory. Reviewers of later rounds get it in their context block under "Settled decisions" — the decision and its evidence, not just a label — and may reopen an entry only with a HIGH finding that carries evidence; an entry the gate did not verify may be contested in the next round like any other text.
