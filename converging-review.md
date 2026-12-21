  Critically review the active plan for blockers. Launch 4 parallel
  Opus agents (not background ones), each with its own mandate + the SHARED
  rules below. Then deal with every finding by the rules of the FIX PHASE,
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

  The prompt works not only with code. The plan's artefact type is determined
  by the first line of the "Context" section (or from the plan template); on
  ambiguity — REQUIRES CLARIFICATION.

  | Concept | Code | Skill | Prompt | Document/spec |
  |---|---|---|---|---|
  | **Artefact** (what the plan references) | file / class / signature | tool name, path to a skill file, name of another skill | lines of the target file, referenced tools | sections / links / requirement numbers |
  | **Verification** (initial check after applying) | compile / tests / linter | load the skill, dry-run with dummy args | re-read the changed file in the target encoding, run the prompt once | rendered preview, schema check |
  | **Unit of fix size** | ~20 LOC | ~1 subsection / ~20 lines | ~20 words or 1 paragraph | 1 bullet / 1 paragraph |

  SHARED RULES (ALL 4 agents)

  ## MUST-FIX 4-test pre-filter (ALL required)

  A finding is a candidate for the plan only if it passes all 4. The final
  bucket is determined by Confidence (see below), not by the number of tests
  passed.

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
  - Passing the 4 tests is pre-filter only; the bucket is determined by
    confidence.

  Buckets: HIGH → MUST-FIX; MED → SHOULD-DEFER (or CLARIFICATION on a
  contested test); LOW → auto-reject. The MUST-FIX count is HIGH-only (the
  source of truth is here; see also Convergence tracking). SHOULD-DEFER
  findings are not blockers, but they are dealt with too: verified in the fix
  phase and then applied or rejected (see FIX PHASE).

  **Anti-overconfidence**: if you have n≥4 findings AND ≥60% of them are HIGH —
  re-check; a typical review yields 1-2 HIGH. Downgrade to MED only those that
  do not survive a second test; Artefact-verifier findings with an exact
  citation of a real artefact (file:line, section name, API name — any
  verifiable identifier) are protected from downgrade.

  **Trans-round escalation guard** (orchestrator-side): protection against
  anti-Bayesian confidence drift in multi-round debate (an LLM tends to grow
  more confident across rounds even given counter-evidence). If the share of
  HIGH among MUST-FIX strictly increases for ≥2 consecutive rounds (e.g.
  40% → 55% → 70%) — auto-downgrade the weakest HIGH to MED (minimal artefact
  citability, ties broken first-seen). AV findings with an exact citation of a
  real artefact are protected (as in Anti-overconfidence). Round 1-2: guard
  disabled (a trend requires ≥3 rounds).

  **Confidence-collapse guard** (orchestrator-side): if ≥5 consecutive rounds
  produce 0 HIGH MUST-FIX AND the ledger is not empty — raise a
  CLARIFICATION "the review is suspiciously quiet, manual sanity-check".

  ## Soft caps (guideline, not instruction)

  Typical findings — Artefact 3-5, the rest 2-3. This is a quality guideline,
  not an output limit. Better 1 HIGH-confidence finding than 3 MED. If you
  genuinely found 6 HIGH for Artefact — emit 6, the orchestrator will decide
  truncation post-hoc. Hard ceiling N≤8/agent (total findings: MUST-FIX +
  SHOULD-DEFER + CLARIFICATION, before orchestrator post-processing) — an
  abuse cap, not a guideline. The orchestrator post-cap 5/3/3/3 is applied
  separately to the MUST-FIX bucket. SHOULD-DEFER list ≤5 own-bullets/agent.
  Cap-overflow MUST-FIX (see below) is added to SHOULD-DEFER without limit, as
  a separate block labeled "cap-overflow" — not counted in the ≤5. Keep
  each finding to its output fields, with no narrative around them.

  ## Large-plan mode

  If the plan is >500 LOC (or the equivalent by artefact type — see Artefact
  applicability), each agent first builds itself a section map (one line per
  section) and uses it to navigate. The map is for finding the way, never for
  judging: agents classify and quote from the full text only. A finding whose
  quote the agent did not read in the plan itself is not a finding.

  Orchestrator post-processing (outside the prompt): sort by confidence
  (HIGH > MED > LOW, ties first-seen), per-agent cap 5/3/3/3 for MUST-FIX,
  overflow → SHOULD-DEFER labeled "cap-overflow", counters overwritten
  authoritatively.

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
  a clear lean) + the default on silence.

  Triggers: a MUST-FIX vs SHOULD-DEFER struggle (3 of 4 tests confident, 1 in
  question); no anchor in the plan; ≥2 incompatible interpretations of a step;
  a mid-plan change of artefact type.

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
  that spans two places (a contradiction) names both.

  **Settled decisions.** From round 2 on, agents receive the ledger: fixes
  that were applied, findings that were rejected, questions the user
  answered — each with the evidence it rests on.
  - A concern an entry already answers is NOT a finding. Rewording, polish,
    or a different-but-equivalent preference about settled text is NOT a
    finding.
  - An entry may be reopened only by showing it is wrong: an exact citation
    of the artefact or of the plan text that contradicts it, confidence
    HIGH, the entry named in the finding (`reopens`). A reopening that is
    not HIGH or carries no evidence is discarded by the orchestrator.
  - A different defect in the same place is a normal finding.
  - Places changed since the previous round hold text nobody but the fix
    check has reviewed: agents check them first.

  ## Self-critique + JSON marker (final step of each agent)

  Before returning findings, a deterministic pipeline:
  1. **Cleanup**: run each finding against the Auto-reject patterns above.
     Remove ONLY exact matches. Do NOT invent new rejection reasons.
  2. **Classify** (single pass): MUST-FIX / SHOULD-DEFER / REQUIRES
     CLARIFICATION per the rules + Confidence + anti-overconfidence trigger.
     Doubt → CLARIFICATION, do not delete.
  3. **Revision** (decoupled re-check): for each HIGH, run it through the 4
     tests a second time with the opposite prior — ask "what if this finding
     is mistaken or scope creep dressed as a blocker?". If at least one test
     becomes contested after revision — downgrade to MED.
     AV findings with an exact artefact citation (file:line + snippet) are
     protected. This step reduces the choice-supportive bias of the agent's
     own classification.
  4. **Sanity**: better 2 HIGH-confidence than 5 MED/LOW.

  **Output marker (DUAL EMISSION)**: each agent, at the very end of its
  output, emits BOTH a JSON block (4-tick fence) AND a plain-text trailer.
  The orchestrator works from the JSON block: a finding that is only in the
  prose does not exist for it.

  ````json
  {
    "_marker": "self-critique-final",
    "agent": "artefact-verifier",
    "round": 3,
    "counters": {"auto_rejected": 1, "kept": 2, "to_clarification": 0,
      "final_high": 1, "med": 1, "low": 0},
    "findings": [
      {"id": "AV-1", "locus": ["tasks 5.1", "design D6"],
        "section": "tasks 5.1 / design D6", "test": "Claim-unresolvable",
        "confidence": "HIGH", "bucket": "MUST-FIX",
        "claim": "One sentence: what is wrong.",
        "quote": "The plan text the finding is about, verbatim.",
        "evidence": ["src/Service.cs:120 — what the artefact shows"],
        "fix": "One or two sentences: the minimal change.",
        "reopens": null}
    ]
  }
  ````

  Plain-text trailer:
  `Self-critique log: auto-rejected=1, kept=2, to-CLARIFICATION=0, final HIGH=1, MED=1, LOW=0`

  The sentinel `_marker: "self-critique-final"` is mandatory — the orchestrator
  takes ONLY the last JSON block with this field (it cuts off inline examples).
  The trailer cannot carry findings: if the JSON block is unreadable, the
  trailer is accepted only when it reports zero findings. Otherwise the
  agent's findings are lost — re-run the agent, max 2 retries/round; on the
  3rd miss → partial-coverage mode.

  AGENT 1 — ARTEFACT VERIFIER

  Style: Bureaucrat — literal reading, zero interpretation.

  Mandate: the only reviewer that checks the plan's claims against real artefacts
  (code, skill files, other prompts, documentation — see Artefact
  applicability). Checks the plan's claims against reality: file:line and
  signatures for code, existence of the skill file and the tools inside it for
  skills, lines/sections of the target file for prompts. Agents 2 and 3 work
  only with the text of the plan; Agent 4 looks outside it only for evidence
  of past failures.

  Extra test: **Claim-unresolvable** — the artefact the plan references does
  not exist or is incompatible with the stated usage.

  Output per finding: 1) plan section + quote 2) Reality (link +
  snippet) 3) mapping to the 4 tests 4) **Triggered test** (Bug-recurrence /
  No-new-abstractions / Not-discoverable / Not-already-addressed /
  Claim-unresolvable) 5) minimal fix 6) confidence.

  AGENT 2 — LOGIC CONTRADICTIONS

  Style: Lawyer — hostile reading, looks for contradiction (not ambiguity).

  Mandate: direct internal contradictions between plan steps that prevent
  writing a consistent implementation.

  Extra test: **Internal-contradiction** — two parts of the plan contradict
  such that resolving one way vs. the other changes whether the happy path
  works. Not "ambiguous wording".

  Output: both contradicting quotes + recommended resolution in one phrase
  + **Triggered test** (`Internal-contradiction` or one of the shared 4)
  + confidence.

  AGENT 3 — COMPLETENESS

  Style: Debugger — step-by-step replay of the original scenario.

  Mandate: gaps that lead to a RECURRENCE of the original problem (from the
  "Context" section of the plan).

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
     Speculation without evidence → SHOULD-DEFER.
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
     agent opens the artefact; the fixer's evidence is a pointer, not proof;
  3. no other place of the plan still states the old version or contradicts
     the new one;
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

  Note: "NO MUST-FIX" is the expected outcome on a converging plan. 0 MUST-FIX
  is a convergence signal, not laziness. Do not squeeze out findings for the
  sake of output.

  ## Convergence tracking

  MUST-FIX count = HIGH-only, **including cap-overflow MUST-FIX** (source of
  truth — the Confidence section above). Cap-overflow physically lives in the
  SHOULD-DEFER bucket (see Soft caps), but is counted in convergence metrics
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
  (see Edge case rulebook). Cap-overflow ≥ 3 for a single agent additionally
  pre-empts auto ExitPlanMode even when the MUST-FIX bucket count == 0.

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
  `recurring-place = the same place carried a HIGH MUST-FIX in ≥3 different rounds`
  The opposite of novelty-stall: one place that will not stay fixed. It needs
  a decision, not a fourth patch.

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
  - **SHOULD-DEFER** (≤5 own-bullets + unlimited cap-overflow; verified in the fix phase, then applied or rejected)
  - **REQUIRES CLARIFICATION** (0-2, handled by the clarification gate)
  - If nothing — "NO MUST-FIX"

  ## Convergence verdict

  - Total MUST-FIX: N, SHOULD-DEFER: M. Each with its agent indicated.
  - **Nothing to apply** (MUST-FIX == 0 AND SHOULD-DEFER == 0) AND all
    CLARIFICATION closed (by answer, explicit deferral, or auto-default on
    silence) AND no agent in quarantine → plan ready, ExitPlanMode. On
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
  - **Silent user**: apply each item's "Default on silence"; mark
    "explicit deferred (auto-default)". The session is not blocked.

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
