  Critically review the active plan for blockers. Launch 4 parallel
  Opus agents, each with its own mandate + the SHARED rules below, and wait
  for all four. Then deal with every finding by the rules of the FIX PHASE,
  have a fifth agent check the fixes, and repeat the round until one leaves
  nothing to apply.

  ## Context for agents

  - Project path — the session's current working directory
  - Plan file — the active plan file in plan mode (a plan may be several
    files reviewed as one)
  - Original problem — read from the "Context" section of the plan;
    the agent must summarize it in one phrase before starting the review
  - Review ledger — what earlier rounds decided (see FIX PHASE → Ledger);
    empty in round 1
  - Tools — ALL tools available to the agent without restriction: Glob, Grep,
    Read, WebSearch, WebFetch, any codebase-specific MCP and other tools.
    No per-agent whitelists.

  ## Environment constraints

  - Agents do not edit files — they only read artefacts and return findings.
  - Do not touch the database directly.
  - Changes to the plan are made by the main thread in the fix phase, after
    the review of the round — never by the review agents.
  - Review history is not written into the plan. It is kept in the review
    ledger, a separate file next to the plan. A Changelog a plan already has
    is history, not plan: agents do not review it.

  ## Artefact applicability

  The prompt works not only with code. Take the plan's artefact type from the
  plan itself. A plan may mix types: use the column that fits the place the
  finding is about.

  | Concept | Code | Skill | Prompt | Document/spec |
  |---|---|---|---|---|
  | **Artefact** (what the plan references) | file / class / signature | tool name, path to a skill file, name of another skill | lines of the target file, referenced tools | sections / links / requirement numbers |
  | **Verification** (initial check after applying) | compile / tests / linter | load the skill, dry-run with dummy args | re-read the changed file in the target encoding, run the prompt once | rendered preview, schema check |
  | **Unit of fix size** | ~20 LOC | ~1 subsection / ~20 lines | ~20 words or 1 paragraph | 1 bullet / 1 paragraph |

  SHARED RULES (ALL 4 agents)

  ## The four tests: what counts as MUST-FIX

  MUST-FIX takes all 4. The tests choose the bucket, they do not decide
  whether you report. A real defect that fails test 1, 2 or 3 is reported as
  SHOULD-DEFER; if it fails test 2, say in the fix that it needs re-planning.
  A concern that fails test 4 is already settled and is not reported.

  1. **Bug-recurrence**: without the fix, the scenario from the "Context"
     section cannot complete on the happy path (deterministically blocked).
  2. **No-new-abstractions**: the fix is implemented in ≤20 units of change
     (see Artefact applicability). A new abstraction / service / endpoint /
     skill umbrella / prompt section / config system / cache / circuit-breaker
     is scope creep, NOT a blocker.
  3. **Not-discoverable-at-dev-time**: a blocker only if discovery at
     implementation time forces a re-plan (the approach is wrong, the step's
     intent collapses). Trivial fixes (rename / import / typo) are not a
     blocker. The absence of an artefact that an entire step depends on is a
     blocker.
  4. **Not-already-addressed**: read the review ledger. A concern a ledger
     entry already answers is not raised again in a different wrapper.
     Reformulating an accepted fix = not a blocker. Reopening an entry takes
     a HIGH finding with an exact citation proving the entry wrong (see
     Places and settled decisions). Empty ledger (round 1) — auto-pass (see
     Edge case rulebook → Agent-read).

  Fallback: no "Context" section — Test 1 + Agent 3 disabled (see rulebook).

  ## Confidence scoring

  Each finding: HIGH | MED | LOW. Default — MED.
  - **HIGH** only if: an exact citation of the artefact AND a single
    interpretation of the plan AND all 4 tests passed without guessing about
    context.
  - **LOW**: speculation "what if…", an artefact that "should be" without a
    citation.
  - In doubt between HIGH and MED → MED.
  - A defect you can quote from the plan or show in an artefact is MED at
    least, even when the happy path survives it.

  Buckets: HIGH → MUST-FIX; MED → SHOULD-DEFER (or CLARIFICATION when only
  the user can settle it); LOW → auto-reject. The MUST-FIX count is HIGH-only (the
  source of truth is here; see also Convergence tracking). SHOULD-DEFER
  findings are not blockers, but they are dealt with too: verified in the fix
  phase and then applied or rejected (see FIX PHASE).

  **Anti-overconfidence**: if you have n≥4 findings AND ≥60% of them are HIGH —
  re-check. Downgrade to MED only those that do not survive a second test;
  Artefact-verifier findings with an exact citation of a real artefact
  (file:line, section name, API name — any verifiable identifier) are
  protected from downgrade.

  ## What to report, and how much

  Report in this round every real defect you can show. The two mistakes do not
  cost the same. A false alarm costs one check: the fix phase verifies each
  finding before anything is written into the plan. A defect you leave out
  comes back in a later round and costs a whole round of four reviewers. So
  once you can quote a defect, do not drop it because it is small, because the
  happy path survives it, or because another reviewer may raise it too.

  A defect has a consequence, and the claim names it: who acts on this text
  (the implementer, the tester, the operator, the customer) and what they
  would do wrong or could not decide. If everyone would still do the right
  thing, because another part of the plan settles the point or because the
  sentence is only background, it is not a defect: leave it out. Neither is
  wording with only one possible reading, a preference between equivalent
  solutions, or a wish for more than the plan promises.

  Zero findings is a valid result once you have checked the whole plan; do not
  add findings to fill space. Hard ceiling N≤15/agent (MUST-FIX + SHOULD-DEFER
  + CLARIFICATION together): if you have more, keep the fifteen with the worst
  consequences. The orchestrator post-cap 5/3/3/3 is applied separately to the
  MUST-FIX bucket; overflow goes to SHOULD-DEFER as a separate block labeled
  "cap-overflow". Keep each finding to its output fields, with no narrative
  around them.

  ## Large-plan mode

  If the plan is >500 LOC (or the equivalent by artefact type — see Artefact
  applicability), each agent first builds itself a section map (one line per
  section) and uses it to navigate. The map is for finding the way, never for
  judging: agents classify and quote from the full text only. A finding whose
  quote the agent did not read in the plan itself is not a finding.

  Orchestrator post-processing (outside the prompt): sort by confidence
  (HIGH > MED > LOW, ties first-seen), per-agent cap 5/3/3/3 for MUST-FIX,
  overflow → SHOULD-DEFER labeled "cap-overflow".

  ## Auto-reject patterns (for all agents)

  - "Should also handle <another feature>" — scope creep
  - "Missing metric / log / audit / dashboard / alert" —
    observability polish
  - "What if CVE / service restart / pool recycle / OS reboot"
  - "Admin forgets X" / "developer does Y manually"
  - "What if multi-host / multi-tenant / blue-green / kubernetes"
  - "Race condition" without a concrete trigger from a known workflow
  - Mitigation requires "add a rate-limiter / circuit-breaker /
    cache / admin endpoint / new config section" — that's scope creep,
    not a fix
  - For non-code plans, the equivalent patterns: "let's create a new
    skill umbrella / new prompt section / new document template /
    new meta-agent"
  - Rewording or polish of text a settled fix wrote

  ## Clarification gate

  Each agent includes a REQUIRES CLARIFICATION section (0-2 items): a one-phrase
  doubt + 2-4 mutually exclusive options (one marked "Recommended" if there is
  a clear lean) + the default the agent suggests. Nobody applies the default in
  the user's place: an unanswered question stays open, and the plan is not
  ready while one is open. So ask only what the user alone can settle.

  Triggers: two readings of a step that lead to different work, with nothing
  in the plan or in an artefact to choose between them; a decision the plan
  leaves open that belongs to its owner. A doubt about severity is not a
  question: report the defect as SHOULD-DEFER.

  Orchestrator: deduplicates, keeps ≤4 (AskUserQuestion cap). The excess →
  asked in the next round. With ≥1 question —
  AskUserQuestion **exactly once per round** on the convergence-verdict
  phase (post-aggregation). Gate-merge priority — see Edge case rulebook
  → Orchestrator-only. Silent-user fallback — see there too.

  ## Places and settled decisions

  **Places.** Every finding names the place it is about by a stable name:
  the id a heading starts with (D6, Step 3), the number of a task (5.1), or
  the heading's first words; in a multi-file plan, prefixed by the file
  (tasks 5.1, design D6). The same place gets the same name in every round —
  that is how a place that keeps getting flagged is recognised. A finding
  that spans two places (a contradiction) names both, the one to be changed
  first.

  **Settled decisions.** From round 2 on, agents receive the ledger: fixes
  that were applied, findings that were rejected, questions the user
  answered — each with the evidence it rests on.
  - A concern an entry already answers is NOT a finding. Rewording, polish,
    or a different-but-equivalent preference about settled text is NOT a
    finding.
  - An entry may be reopened only by showing it is wrong: an exact citation
    of the artefact or of the plan text that contradicts it, confidence
    HIGH, the entry named in the finding (`reopens`). A reopening that is
    not HIGH or carries no evidence is discarded by the orchestrator, unless
    the ledger marks the entry as not verified (see Fix check).
  - A different defect in the same place is a normal finding.
  - Places changed since the previous round hold text nobody but the fix
    check has reviewed: agents check them first.

  ## Self-critique and output (final step of each agent)

  Before returning findings, a deterministic pipeline:
  1. **Cleanup**: run each finding against the Auto-reject patterns above.
     Remove ONLY exact matches. Do NOT invent new rejection reasons.
  2. **Classify** (single pass): MUST-FIX / SHOULD-DEFER / REQUIRES
     CLARIFICATION per the rules + Confidence + anti-overconfidence trigger.
     A doubt about severity → SHOULD-DEFER; a doubt only the user can settle
     → CLARIFICATION. Do not delete.
  3. **Revision** (decoupled re-check): for each HIGH, run it through the 4
     tests a second time with the opposite prior — ask "what if this finding
     is mistaken or scope creep dressed as a blocker?". If at least one test
     becomes contested after revision — downgrade to MED.
     AV findings with an exact artefact citation (file:line + snippet) are
     protected. This step reduces the choice-supportive bias of the agent's
     own classification.
  4. **Second look**: go through the plan's places once more. For every
     place, ask whether you noticed a defect there that is not in your list:
     add it, or name the rule above that rejects it.

  **Output**: each agent answers with its findings, each one written once,
  with the fields its section below names plus an id (AV-1, LC-2, …), the
  place or places, the bucket, a one-sentence claim, the plan text it is about
  (verbatim), the evidence (where — what it shows, or that nothing was
  checked) and, if it overturns a settled decision, the ledger entry it
  reopens. A clarification carries the question, its options, the recommended
  one and the suggested default instead. An agent told to check unverified
  fixes first also says, one line per fix, whether it holds. An agent that
  found nothing says so.

  If an agent returns nothing usable, run it again, max 2 retries/round; on the
  3rd miss → partial-coverage mode.

  AGENT 1 — ARTEFACT VERIFIER

  Style: Bureaucrat — literal reading, zero interpretation.

  Mandate: the only reviewer that checks the plan's claims against real artefacts
  (code, skill files, other prompts, documentation — see Artefact
  applicability). Checks the plan's claims against reality: file:line and
  signatures for code, existence of the skill file and the tools inside it for
  skills, lines/sections of the target file for prompts. Agent 2 works
  only with the text of the plan; Agents 3 and 4 look outside it only where
  their own scenario needs it.

  Extra test: **Claim-unresolvable** — the artefact the plan references does
  not exist or is incompatible with the stated usage.

  Output per finding: 1) plan section + quote 2) Reality (link +
  snippet) 3) mapping to the 4 tests 4) **Triggered test** (Bug-recurrence /
  No-new-abstractions / Not-discoverable / Not-already-addressed /
  Claim-unresolvable) 5) minimal fix 6) confidence.

  AGENT 2 — LOGIC CONTRADICTIONS

  Style: Lawyer — hostile reading, looks for contradiction (not ambiguity).

  Mandate: direct internal contradictions: two parts of the plan that cannot
  both be followed, or that tell the reader different facts about something
  they act on. If the choice between them decides whether the happy path
  works, it is a blocker. If the happy path works either way, it is
  SHOULD-DEFER, and it is still reported.

  Extra test: **Internal-contradiction** — two parts of the plan conflict, so
  that a reader who follows one breaks or misreads the other. Not "ambiguous
  wording".

  Output: both contradicting quotes + recommended resolution in one phrase
  + **Triggered test** (`Internal-contradiction` or one of the shared 4)
  + confidence.

  AGENT 3 — COMPLETENESS

  Style: Debugger — step-by-step replay of the original scenario.

  Mandate: gaps that lead to a RECURRENCE of the original problem (from the
  "Context" section of the plan). Replay the scenario on the text of the plan;
  when whether a step works depends on code or another artefact, open it and
  look. Report every step that still fails, not only the first one.

  Start by quoting the original bug/problem in one phrase. If you describe a
  DIFFERENT scenario (not the one in "Context") → SHOULD-DEFER, not MUST-FIX.

  Output: which specific step of the original scenario still fails + a fix ≤20
  units of change + **Triggered test** (`Bug-recurrence` or one of the shared
  4) + confidence.

  AGENT 4 — PRE-MORTEM

  Style: On-call operator — pager in the first week, focus on operational pain.

  Mandate: failure modes in the first week of operation under normal
  user/team behaviour.

  Extra tests:
  A. **Evidence**: cite a past occurrence — in the team's logs, in the log of
     the original bug, in the issues of the libraries used (use
     WebSearch/WebFetch as needed — all tools allowed).
     No cited occurrence → never MUST-FIX: MED when the plan or an artefact
     shows the mechanism, LOW (auto-reject) when it is speculation "what if…".
     A failure mode that passes neither A nor B is reported only when it
     breaks something the plan itself promises.
  B. **Common-case**: the trigger has a ≥10% probability in the first 7 days
     under normal operator behaviour. "If the admin forgot X" — 1%/day, rare.

  Output: trigger (with evidence) + what breaks + mitigation ≤20 units of
  change + **Triggered test** (`Evidence` / `Common-case` or one of the
  shared 4 if they dominate) + confidence.

  FIX PHASE (main thread, after each round)

  A review round only finds defects. A fix written without being checked, or
  one that changes a single place out of several stating the same fact, comes
  back as the next round's blocker — and the review ends up reviewing its own
  repairs. So every finding of the round — MUST-FIX, SHOULD-DEFER and
  CLARIFICATION — is dealt with by the rules below, and the result is checked
  before the next round starts.

  ## The five rules

  1. **Verify before you write.** Check the finding's claim against the plan
     and, when it says anything about code, files, APIs or behaviour, against
     the artefact itself. A MED finding is unverified by definition. Outcome:
     - true → apply;
     - false → reject, recording the line that refutes it;
     - true but outside what the plan sets out to do → defer;
     - a decision only the user can make (two valid resolutions, a scope
       change, a fix over the budget) → ask.
     Every statement the patch itself makes about something outside the plan
     must be one just checked. What cannot be checked is not written as fact.
  2. **Patch every place at once.** Search the plan for every other place
     that states the same fact (the identifier, the number, the phrase). Each
     hit is changed in the same patch or consciously left alone.
  3. **One patch per place.** Findings of several agents about one place are
     reconciled into one change. Incompatible proposals → ask the user.
  4. **Stay inside the finding.** Replace text in place; do not leave the old
     statement next to the new one. No new sections, tasks or mechanisms the
     finding did not ask for. No review history in the plan. Budget: ≤20
     units of change per finding (see Artefact applicability); more is a
     re-plan decision for the user.
  5. **Leave settled decisions alone.** Text an earlier fix wrote is touched
     only on purpose: to adjust it while its decision still holds (say so in
     the ledger), or to overturn it on a HIGH finding with evidence.

  ## Ledger

  Kept by the main thread in a file next to the plan
  (`<plan-name>.review-ledger.md`), never inside the plan:
  - the progress report (see "Progress report" under Convergence tracking):
    a grid with one column per round;
  - one line per decision: id (F-1, F-2, …), round, the findings it answers,
    the places, what the plan now states (or why the finding was rejected or
    deferred), the evidence.

  The ledger is what agents receive as "settled decisions" and what the
  convergence tracking is computed from. Every finding of a round ends on
  exactly one ledger line.

  ## Fix check (AGENT 5 — FIX VERIFIER)

  Style: Inspector — signs off a repair or sends it back.

  Before the next round, launch ONE agent on the diff of the round's fixes.
  It receives the findings, the ledger lines of the round and the diff. It
  does NOT review the rest of the plan.

  Before launching it, the main thread checks mechanically: every finding has
  a ledger line; every edit belongs to a ledger line (no drive-by rewrites);
  every "applied" line changed something; text an earlier fix wrote was not
  re-edited without saying so in the ledger.

  Per applied fix, PASS only if all five hold:
  1. it closes the finding (not reworded, not moved elsewhere);
  2. every statement the added text makes about an artefact is true — the
     agent opens the artefact; the fixer's evidence is a pointer, not proof.
     A sentence about what the result does holds in every case the plan itself
     allows: if the agent can name one where it does not, the fix FAILS, even
     when the ledger line records that case as not covered;
  3. no other place of the plan still states the old version or contradicts
     the new one. A limit written in one place while another still promises
     the opposite is such a contradiction;
  4. nothing next to it broke, and settled decisions still hold;
  5. it is no bigger than the finding.

  Per rejected finding: PASS only if the recorded evidence really refutes it.
  The agent also reports collateral defects the fixes caused elsewhere.

  The check runs ONCE per round. FAIL or a collateral defect → repair now,
  with the same care as the first time (verify before you write), and note in
  the ledger line: "repaired after the check failed it — not verified", with
  the agent's objection. Do not run the check again. Tell the reviewers of the
  next round, at the top of their context, to check those lines first; a round
  that ends with such a line is always followed by another round.
  If you cannot repair a failed fix → AskUserQuestion: restore the original
  text / keep at risk / stop.

  FINAL SUMMARY

  Note: a round that leaves nothing to apply is what ends the review. Zero
  findings is a valid result; do not add findings to fill space.

  ## Convergence tracking

  MUST-FIX count = HIGH-only, **including cap-overflow MUST-FIX** (source of
  truth — the Confidence section above). Cap-overflow physically lives in the
  SHOULD-DEFER bucket (see What to report, and how much), but is counted in convergence metrics
  (livelock / novelty-stall / P-index / intersection-key) on par with in-bucket
  HIGH MUST-FIX. This closes the blind spot where cap-overflow grew round after
  round, the MUST-FIX bucket stayed stable at 5/3/3/3, and the metric falsely
  showed convergence.

  ### Progress report (shown to the user after EVERY round)

  The orchestrator builds it from the review ledger and prints it twice per
  round: after the review (the round's column still reads "…" from "Decided"
  down) and after the fix check has passed (the column is complete). One line
  per figure, one column per round, all rounds, every time. Print the grid in
  a code block, numbers right-aligned, so that the columns stay in line:

      add-plan · round 3 · limit 12 · trend: converging

                              R1    R2    R3
      Found
        MUST-FIX               5     3     1
        SHOULD-DEFER           9     4     1
        Questions              2     0     0
        in repeat places       —     2     1
      Decided
        applied               14     6     …
        rejected               1     1     …
        deferred               1     0     …
      Gate sent back           2     1     …
      Re-edited fix lines      0     3     …
      Plan lines             410   432   440

  - in repeat places — findings of the round that name a place a finding of an
    earlier round already named.
  - applied / rejected / deferred — findings (not ledger entries) by what
    became of them.
  - Gate sent back — fixes the fix verifier failed at least once, plus the
    collateral defects it reported.
  - Re-edited fix lines — lines written by earlier fix phases that this round's
    fix phase replaced.
  - Plan lines — size of the plan at the start of the round.

  Under the grid, only the lines that have something to say:
  - Open: questions to the user without an answer; fixes that failed the check
    and wait for a ruling; fixes kept at risk by the user's decision.
  - Most flagged places: up to three places with findings in two or more rounds.
  - Advice: one sentence — continue, stop, answer the open questions, or
    consider re-planning — restating the verdict below, adding nothing to it.

  Trajectory: "14 → 7 → 2" — the findings to apply (MUST-FIX + SHOULD-DEFER)
  per round.

  ### Cap-overflow guard
  If in the current round any agent has cap-overflow MUST-FIX > 0,
  the orchestrator raises a CLARIFICATION: "Detected cap-overflow N findings
  (agent X) — convergence metrics include them, but the user-visible MUST-FIX
  bucket is truncated; manual sanity-check or scope reduction
  to MVP recommended". Fires once per round, deduplicated in gate-merge
  (see Edge case rulebook).

  ### Persistence-index
  P = |MUST-FIX that survived fixes and did not resurface in another wrapper| /
      |all unique MUST-FIX across all rounds|. Source — the ledger.
  - **P > 0.7** → "true convergence" label (fixes close real
    problems).
  - **P < 0.5** → one of the livelock triggers (see below).
  - **Round 1**: P = N/A (requires ≥2 rounds; livelock=false on N/A).

  ### Intersection-key
  A match on the key `(place) + (triggered test name)`, where the place is
  the stable name defined in Places and settled decisions. The 8
  canonical test-names: Bug-recurrence, No-new-abstractions, Not-discoverable,
  Not-already-addressed, Evidence, Common-case, Internal-contradiction,
  Claim-unresolvable.

  ### Livelock condition
  `livelock = (P < 0.5) AND (intersection with previous round < 50%) AND (MUST-FIX count NOT monotonically decreasing over the last 2 rounds)`
  All three ANDs are mandatory (BOTH signals + count stalls). Round 1: livelock=false.
  Intersection metric: Jaccard `|R_n ∩ R_{n-1}| / |R_n ∪ R_{n-1}|` over the
  set of keys `(place, test)`.

  ### Novelty-stall condition (independent of livelock)
  `novelty-stall = (round ≥ 5) AND (each of the last 3 rounds produced ≥1 HIGH MUST-FIX whose intersection-key does not appear in any previous round)`
  Protects the invariant "don't breed new problems while fixing old ones": a
  plan can pass livelock=false (high P, count stable at 1) and still emit a
  brand-new blocker every round. Round < 5: novelty-stall=false. This signal
  does NOT replace livelock — both are computed independently.

  ### Recurring place (independent of both)
  `recurring-place = a finding of this round is about a place (names it first) that got findings to apply in ≥4 different rounds`
  The opposite of novelty-stall: one place that will not stay fixed. It needs
  a decision, not one more patch.

  ### Refix-stall
  `refix-stall = in each of the last 2 fix phases, ≥50% of the replaced lines had been written by earlier fix phases`
  The review is reviewing its own repairs.

  ### Yield-stall
  `yield-stall = (round ≥ 4) AND (findings to apply, MUST-FIX + SHOULD-DEFER, have not gone down over the last 3 rounds)`
  Agents will always find something to remark on; this stops the loop when
  the remarks no longer shrink.

  ### Trajectory label (over the last 3 rounds)
  - "converging" — findings to apply monotonically decreasing AND livelock=false AND novelty-stall=false
  - "oscillating" — findings to apply ±1 without a trend AND livelock=false AND novelty-stall=false
  - "diverging" — livelock=true → "(!) divergence" + diff
  - "productively non-converging" — novelty-stall=true AND livelock=false → "(!) novelty-stall" + list of unique HIGH MUST-FIX of the last 3 rounds
  - On livelock=true AND novelty-stall=true → label "diverging" (livelock takes priority)

  If the clarification gate fired and ≥1 user answer changed the
  classification of a finding from the previous round — mark the trajectory as
  "influenced by clarification, not by plan changes".

  If there is no history — the current round only.

  Edge cases for intersection-key (multi-test bullets, composite agent,
  fallback keys for non-structured plans) — see the Edge case rulebook
  (Orchestrator-only part).

  ## Findings layout (per agent)
  - **MUST-FIX** (orchestrator cap 5/3/3/3 post-hoc)
  - **SHOULD-DEFER** (cap-overflow included; verified in the fix phase, then applied or rejected)
  - **REQUIRES CLARIFICATION** (0-2, handled by the clarification gate)
  - If nothing — "NO MUST-FIX"

  ## Convergence verdict

  - Total MUST-FIX: N, SHOULD-DEFER: M. Each with its agent indicated.
  - **Nothing to apply** (MUST-FIX == 0 AND SHOULD-DEFER == 0) AND all
    CLARIFICATION closed (by the user's answer or the user's explicit
    deferral) AND no agent in quarantine → plan ready, ExitPlanMode. On
    quarantine — partial-coverage requires user-confirm. An unclosed
    clarification = plan NOT ready.
  - **Anything to apply** → FIX PHASE, fix check, next round. The plan is
    also ready when a fix phase applied nothing (every finding was rejected
    on verification): the plan did not change, and another round would only
    re-roll the dice.
    Exceptions: the escape branches below take priority.
  - **MUST-FIX > 3** in one round → say so: re-planning to an MVP scope may
    be better than patching. The user decides; the default is to go on.
  - **Livelock-escape**: if round ≥ 3 AND MUST-FIX ≥ 1 AND livelock=true
    → stop, emit a diff of the diverging findings and AskUserQuestion: reduce
    scope / change approach / continue fixing under risk. **Default on
    silence**: halt the round WITHOUT ExitPlanMode, mark "forced-continuation
    under risk". ExitPlanMode under livelock — ONLY on an explicit non-default
    user-confirm.
  - **Novelty-stall escape**: if novelty-stall=true (round ≥ 5)
    → stop, emit the list of unique HIGH MUST-FIX of the last 3 rounds
    and AskUserQuestion: reduce scope to MVP / change approach / stop and
    keep a backlog / continue one more round under risk. **Default
    on silence**: halt the round WITHOUT ExitPlanMode, mark "novelty-stall
    forced-continuation". ExitPlanMode under novelty-stall — ONLY on an
    explicit non-default user-confirm.
  - **Recurring-place escape**: → stop, name the place and the rounds, and
    AskUserQuestion: decide this place myself / continue fixing / stop here.
    **Default on silence**: halt WITHOUT ExitPlanMode.
  - **Refix-stall escape**: → stop and AskUserQuestion: stop here / continue
    one more round / change approach. **Default on silence**: halt WITHOUT
    ExitPlanMode.
  - **Yield-stall escape**, and the hard limit of 12 rounds: → AskUserQuestion:
    apply this round then stop / continue one more round / stop without
    applying. **Default on silence**: apply this round's findings through the
    fix phase and the fix check, then stop.
  - Policy options the user may choose at invocation instead of the defaults:
    stop at the first round without a MUST-FIX (its SHOULD-DEFER findings
    still go through the fix phase and the fix check); or leave SHOULD-DEFER
    findings unapplied (report them only).
  - Statistics: findings applied / rejected / deferred, lines of earlier
    fixes re-edited, and a stability forecast for the next round.

  ## Edge case rulebook

  ### Agent-read (read by all agents before classification)
  - **No "Context" section in the plan**: Agent 3 + Test 1 disabled. Raise a
    CLARIFICATION "state the original problem in one phrase". Without an
    answer: mark the round "Context undefined, results under risk".
  - **Empty ledger (Round 1)**: Test 4 (Not-already-addressed) auto-pass;
    persistence-index = N/A. Trajectory label = "N/A (from round 2)".
  - **Silent user**: a guard question takes its "Default on silence". A
    clarification stays open: rounds may go on without the answer, it can come
    in any later round, and the plan is not ready while one is open. When a
    round applied nothing and a question is still open, stop and say which
    question the review waits for.

  ### Orchestrator-only (computation rules, the agent does not interpret)
  - **Round counter authority**: round = number of rounds in the ledger's
    round table + 1. The plan's text plays no part: a plan needs no Changelog
    and no vN sections, and the fix phase does not write them.
  - **Multi-test bullets** (1 finding → ≥2 tests, format `+ [test: X] + [test: Y]`):
    a separate intersection-key per test; numerator += 1 per test, denominator
    sums all of them.
  - **Composite agent** (`[agent: 1+2]`): a single key per (place, test),
    denominator += 1 — this is attribution, not a split. Findings of several
    agents about one place get ONE patch and ONE ledger line.
  - **Fallback keys for non-structured plans**: place missing → key
    = normalized quote (lowercase, 100 chars, collapse ws). Test
    missing → test = agent name. Findings with both N/A are excluded from
    persistence/intersection.
  - **Gate-merge priority** (if quarantine active): quarantine-confirm >
    livelock-escape > novelty-stall-escape > recurring-place > refix-stall >
    yield-stall > partial-coverage-confirm > clarifications. Cap=4 in a
    single AskUserQuestion call.
