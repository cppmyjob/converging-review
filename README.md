# Converging Review

A tool for critically reviewing a plan **before** it is applied. It launches 4 independent, adversarial reviewers, each with a different "lens" on the plan, runs their findings through a strict filter, applies them through a **verified fix phase**, and iteratively drives the plan toward **full convergence** — the state where a new review round finds nothing left to apply.

## Why it's needed

Even after Claude Code's planning mode, a plan **can still contain errors** — and the more complex the plan, the more likely. In large multi-step plans the pieces stop fitting together: step 6 relies on an artefact that step 2 renamed; two decisions silently contradict each other; the "happy path" is spelled out, but the very first real scenario breaks it. Such defects aren't visible on a quick read, sail through `ExitPlanMode` — and only surface during implementation, where fixing them costs an order of magnitude more.

The core trap: **a model cannot reliably review its own plan**. The same blind spots that produced the defect prevent it from noticing it during self-review — the model tends to rubber-stamp its own plan. The remedy is several **independent** reviewers, each with its own adversarial optics, plus deterministic convergence tracking that keeps the review from spinning in place forever.

## Which agents are launched, and why

**4 reviewer subagents** are launched in parallel, each a separate role with a narrow mandate. The split is deliberate: one model in one role will always find less than four specialized perspectives that don't know about each other's findings.

| Agent | Role | What it looks for |
|---|---|---|
| 🧾 **Artefact Verifier** | Bureaucrat — literal reading, zero interpretation | Checks the plan's claims **against reality**: do the files, signatures, skill files, and tools the plan references actually exist (`file:line`). The only reviewer that checks the plan's claims one by one; Completeness and Pre-mortem look outside the plan only where their own scenario needs it. |
| ⚖️ **Logic Contradictions** | Lawyer — hostile reading | **Direct contradictions** between steps that make a consistent implementation impossible. Not "ambiguity" — an actual conflict. |
| 🐞 **Completeness** | Debugger — step-by-step replay | Replays the original scenario from the "Context" section step by step and looks for **gaps that lead to a recurrence** of the original problem. |
| 📟 **Pre-mortem** | On-call operator — pager in week one | **Operational failure modes**: what breaks in the first week under normal user behaviour (requiring evidence, not speculation). |

A fifth agent works between rounds:

| Agent | Role | What it does |
|---|---|---|
| 🔍 **Fix Verifier** | Inspector — signs off a repair or sends it back | Checks every fix against the diff and the real artefacts **before the next round sees it**: does it close the finding, is every statement it writes true, did it change every place that says the same thing. |

**What this gives you:**

- **Independence kills self-review bias** — agents don't see each other's findings and don't "agree among themselves," so they catch what self-review misses.
- **Parallel lenses = broad coverage** — contradictions, non-existent artefacts, recurrences, and operational risks are caught simultaneously, not sequentially.
- **A filter against noise** — auto-reject patterns cut out scope creep and "what if"; four tests and confidence scoring tell blockers (MUST-FIX) from smaller defects (SHOULD-DEFER). Both are reported, verified and dealt with.
- **Fixes that land the first time** — every finding is verified before it is written into the plan, and every fix is checked before it is reviewed.
- **Convergence instead of an endless argument** — deterministic guards recognize when a plan genuinely converges versus when the review is "treading water," and stop the loop in time.

## Rounds and convergence

The review is **iterative** — it runs in rounds, and that's where the name comes from. One round is:

```
review (4 reviewers) → record → fix phase → fix gate (1 verifier on the diff)
```

Each round produces findings in three buckets: real blockers (**MUST-FIX**), smaller or not yet verified defects (**SHOULD-DEFER**), and questions to you (**REQUIRES CLARIFICATION**). All of them are dealt with: verified first, then applied, rejected with the evidence that refutes them, or put to you. Round after round the number of findings to apply should **fall** — e.g. `5 → 3 → 1 → 0`. A round that leaves **nothing to apply** means the plan has converged and is ready for `ExitPlanMode`.

And if the number *stops* falling, the tool doesn't loop forever — it halts and asks you:

- **livelock** — blockers keep resurfacing while the count doesn't fall;
- **novelty-stall** — every round blocks a place that was never flagged before;
- **recurring place** — the same place gets findings in four different rounds: it needs a decision, not one more patch (livelock and novelty-stall count blockers only);
- **refix-stall** — fix phases mostly rewrite text that earlier fix phases wrote;
- **yield-stall** — the number of findings to apply hasn't gone down for three rounds;
- a hard limit on the number of rounds.

Convergence is the goal, and the mechanics are built to guarantee the review either reaches it or tells you honestly that it can't.

Three switches in [`converging-review/config/thresholds.json`](converging-review/config/thresholds.json) change the policy:

| Switch | Default | Alternative |
|---|---|---|
| `stopRule` | `no-findings` — run until a round leaves nothing to apply | `no-blockers` — at the first round without a MUST-FIX, apply its remarks through the fix gate and stop |
| `applyScope` | `all` — MUST-FIX and SHOULD-DEFER are both applied | `must-fix` — SHOULD-DEFER findings are reported and left alone |
| `gateMaxIterations` | `1` — the fix verifier runs once per round. A fix it fails is repaired and closed as unverified; the reviewers of the next round are pointed at it first | `2` — the repair is checked by a second verifier run (about the price of the first); a fix that fails twice goes to the user |

A project can override single values without editing the installed skill: point the environment variable `CR_THRESHOLDS` at a JSON file such as `{"gateMaxIterations": 2}`.

## The fix phase — why a review needs one

A review round can only *find* defects. What happens between rounds decides whether the review converges. In my experience the classic failure is this: a fix is written into the plan without being checked, or it changes one place out of several that state the same fact — and the next round's blocker is the fix itself. The review ends up reviewing its own repairs, round after round.

So the fix is part of the tool, with five rules:

1. **Verify before you write.** Every finding — a blocker or a remark — is checked against the code and the documents first. Confirmed → applied. Refuted → rejected, with the line that refutes it. Unclear → a question to you.
2. **Patch every place at once.** A helper lists every place of the plan that states the same thing; they are changed in one patch.
3. **One patch per place.** Findings of different reviewers about the same place are merged.
4. **Check the fix before the next round.** A script and one agent look at the diff only: an edit no finding accounts for, a re-edit of an earlier fix, a bloated fix, a statement nobody verified. A fix that fails is repaired on the spot.
5. **Keep a ledger of decisions.** Reviewers of later rounds see what was decided and on what evidence, and can overturn a decision only with an exact citation that proves it wrong.

The review's history lives in that ledger, **outside the plan**: nothing is appended to your plan files, and a Changelog section a plan already has is not shown to the reviewers.

## Not just plans

Although the tool is tuned for plans, it can review **any artefact that has an "intent" and an "implementation of that intent"**: a design document or spec, a prompt, another skill, a set of code changes (diff/PR), requirements. The methodology adapts its notions to the artefact type — what counts as an "artefact," how to "verify" it, and what the "unit of fix size" is (for code it's ~20 lines, for a prompt a paragraph, for a document a bullet). The type is taken from the plan itself, and one plan may mix types.

A plan may be **several files reviewed as one** — for example a change folder with a proposal, a design, specs and tasks.

## The cost

Yes, 4 parallel agents and several rounds cost **noticeably more tokens and time** than a single pass. But in my view, **getting the foundation right at the start pays for itself many times over**: a defect caught at the plan stage costs a paragraph of text, while the same defect surfacing in implementation costs hours of debugging, rework, and a cascade of related fixes. It's cheaper to spend tokens on a converging plan than to untangle the consequences of one that never fit together.

The fix gate follows the same logic one level down: one agent reading a diff is far cheaper than four agents re-reading the whole plan to find out that a fix was wrong.

## How it differs from Dynamic Workflow

Conceptually it's close to **Dynamic Workflow** — it's also a fan-out across several agents — but it solves a different problem and, in my opinion, does it better for its case. Dynamic Workflow orchestrates the **execution** of work (decompose a task and do it in parallel). Converging Review doesn't do the work — it **adversarially reviews the plan before any work has started**, and adds what a plain fan-out lacks: fixed adversarial roles, a strict findings filter, a verified fix phase, and **cross-round convergence tracking** that drives the plan to a stable state rather than just collecting opinions in a single pass.

---

Its purpose is the preventive review of a plan/design/prompt **before** `ExitPlanMode`, not a post-mortem of changes already made.

The repository contains **two forms of the same tool**:

| Form | What it is | Who it's for |
|---|---|---|
| [`converging-review.md`](converging-review.md) | A single self-contained prompt document with the entire methodology | If you don't want to run scripts — just feed this file to the model |
| [`converging-review/`](converging-review/) | A full Claude Code skill: the same prompt + Node scripts + subagents | If you want deterministic mechanics (state, convergence guards, the fix gate's checks) |

**The skill was born from the md document** and follows the same method. The main difference is execution: the document relies entirely on the model, while the skill offloads state, metrics and the fix gate's mechanical checks to deterministic Node scripts. The document also keeps a few rules of its own, for example it gives the agents every tool. Anyone wary of running scripts can simply use `converging-review.md`.

---

## `converging-review.md` — the methodology in one file

A self-contained prompt: "launch 4 parallel Opus agents, each with its own mandate + shared rules, then fix and repeat." It contains everything needed for the review without any infrastructure:

- **4 agents** — Artefact Verifier (bureaucrat), Logic Contradictions (lawyer), Completeness (debugger), Pre-mortem (on-call operator).
- **4-test pre-filter** — Bug-recurrence / No-new-abstractions / Not-discoverable / Not-already-addressed: a finding counts as a blocker only if it passes all 4.
- **Confidence scoring** — HIGH → MUST-FIX, MED → SHOULD-DEFER, LOW → auto-reject. Guards against overconfidence.
- **Auto-reject patterns** — scope creep, observability polish, paranoid what-if, "admin forgot X," multi-host fantasies.
- **Fix phase** — the five rules above, with a fifth agent checking the diff.
- **Convergence tracking** — P-index, livelock, novelty-stall, recurring place, trajectory label, computed from a review ledger kept next to the plan.

The model reads the document itself, plays the roles, and computes the metrics "in its head."

---

## `converging-review/` — the same tool as a skill

The same prompt, but the mechanics are offloaded to deterministic helpers, and the agents run as full Claude Code subagents. The orchestrator works in 7 steps (see [`converging-review/SKILL.md`](converging-review/SKILL.md)):

1. **Begin** — stage the plan (one file or several), index its places, write the reviewer context blocks. `begin.mjs`
2. **Dispatch** — 4 reviewers **in parallel**, each reading its context block and the plan from files.
3. **Record** — parse the outputs, apply caps, store the round, compute metrics and the verdict. `record.mjs`
4. **Present** — findings tables + progress report + verdict; ask the user when a guard fired.
5. **Fix phase** — verify, find every place (`ripple.mjs`), patch, write a ledger card per finding (`fix.mjs`).
6. **Fix gate** — deterministic checks on the diff, then one verifier agent (`gate.mjs`).
7. **Report** — progress report and ledger (`state.mjs`).

Steps 1–6 repeat until a round leaves nothing to apply.

After the review of every round, and again when the round closes, the user is shown the **progress report** — written by the script, printed as it is:

> **add-upload-retry** · round 2 · limit 12 · trend: converging
>
> ```text
>                       R1   R2
> Found
>   MUST-FIX             1    0
>   SHOULD-DEFER         8    4
>   Questions            4    0
>   in repeat places     —    4
> Decided
>   applied             13    …
>   rejected             0    …
>   deferred             0    …
> Gate sent back         1    …
> Re-edited fix lines    0    …
> Plan lines            36   38
> Minutes               14    …
> ```
>
> - **Most flagged places:** `tasks#2.1` (rounds 1, 2) · `tasks#1.3` (rounds 1, 2)
> - **Advice:** continue — deal with the 4 findings of round 2, then run the next round.

One line per figure, one column per round, so each line reads as a trend: what the review found, what became of it, how many fixes the gate sent back, how many lines of earlier fixes were rewritten, how the plan grows, how long the round took. The grid is fixed-width text and stays narrow however long the review runs. Under it: what waits for the user, the places that keep getting flagged, and one sentence of advice. The figures are defined in [`references/edge-cases.md`](converging-review/references/edge-cases.md).

### Structure

```
converging-review/
├── SKILL.md                       # entry point: the orchestrator's 7 steps
├── examples.md                    # few-shot examples: findings, a fix card, the gate
├── agents/                        # the 5 sub-agents, copied to ~/.claude/agents/
│   ├── cr-artefact-verifier.md    # reviewer 1 — bureaucrat
│   ├── cr-logic-contradictions.md # reviewer 2 — lawyer
│   ├── cr-completeness.md         # reviewer 3 — debugger
│   ├── cr-pre-mortem.md           # reviewer 4 — on-call operator
│   └── cr-fix-verifier.md         # the fix gate — inspector
├── config/
│   └── thresholds.json            # thresholds, limits and the three policy switches
├── references/                    # reference docs included from SKILL.md
│   ├── fix-phase.md               # cards, the five rules of a patch, the gate
│   ├── confidence-rubric.md       # 4-test pre-filter + confidence levels
│   ├── auto-reject-patterns.md    # finding auto-rejection patterns
│   ├── output-format.md           # JSON marker schema + trailer + quarantine
│   └── edge-cases.md              # state layout, place ids, formulas, verdict order
└── scripts/                       # deterministic Node helpers (ESM, .mjs)
    ├── begin.mjs                  # start a round
    ├── record.mjs                 # record a round, print the verdict
    ├── ripple.mjs                 # where else does the plan say this?
    ├── fix.mjs                    # ledger cards: add / update / list
    ├── gate.mjs                   # fix gate: begin / record
    ├── state.mjs                  # show / progress / ledger / list / adopt
    └── lib/                       # shared modules (plan, diff, findings, metrics, …)
tests/                             # node --test suite for the scripts (not installed)
```

Every script prints one JSON document, names the next step in `next`, and answers `--help`.

Review state is stored per plan under `<project>/.claude/converging-review/state/<plan-id>/` (fallback — `~/.claude/...`): the rounds, the ledger (`ledger.md` is the readable copy), the copy of the plan each round reviewed. The plan id is the plan's file or folder name — not a hash of its text — so the history survives every edit. Writes are atomic (`tmp` + `rename`). Add `.claude/converging-review/state/` to your `.gitignore`.

### Verdict (first match wins)

1. Livelock (round ≥ 3) → ask the user.
2. Novelty-stall (round ≥ 5) → ask.
3. The same place blocked in 3 rounds → ask.
4. Refix-stall → ask.
5. Yield-stall (round ≥ 4) → ask.
6. Round limit reached → ask.
7. Nothing to apply, nothing open, all four reviewers heard → **converged** (`ExitPlanMode`). Round 1 with no findings and no artefact checked → ask first.
8. Otherwise → fix phase, fix gate, next round. More than 3 MUST-FIX in a round adds the advice to re-plan to a smaller scope.

---

## Installation

The skill and its sub-agents live in two different places — Claude Code discovers each by directory, so both copies are required.

```bash
# 1. The skill itself (the "/." matters: without it an installed copy is not replaced)
mkdir -p ~/.claude/skills/converging-review
cp -r converging-review/. ~/.claude/skills/converging-review/

# 2. The 5 sub-agents (SKILL.md dispatches them by name and hard-errors if they are missing)
mkdir -p ~/.claude/agents
cp converging-review/agents/cr-*.md ~/.claude/agents/
```

The same commands upgrade an installed copy. Always do both steps: the agents and the scripts share one contract. Claude Code picks up the new files within seconds. If it does not see the agents, restart it.

For a project-local install, use `.claude/skills/` and `.claude/agents/` inside the repository instead of `~/.claude/`.

Requirements: Node.js 18 or newer (the helper scripts are ESM `.mjs`, no dependencies) and a Claude Code build that accepts `subagent_type` for custom agents.

To uninstall, remove `~/.claude/skills/converging-review` and the five `~/.claude/agents/cr-*.md` files.

### Permissions

`SKILL.md` pre-approves the skill's own scripts (`Bash(node ${CLAUDE_SKILL_DIR}/scripts/*)`, not any `node` command) and `Write` (the orchestrator saves reviewer outputs and ledger cards into the state folder). Edits to your plan files in the fix phase are **not** pre-approved: they follow your session's normal permission mode. The state folder lies under `.claude`, which Claude Code treats as a protected path: depending on the permission mode it may ask before each file is saved there. `CR_STATE_DIR` moves the state to a folder of your choice.

### Upgrading from the first version

- The seven old scripts are replaced by the six listed above; `SKILL.md` no longer pipes plan text through the shell.
- State moved from flat `<hash>.json` files to one folder per plan. To continue a review that is in progress: `node scripts/state.mjs adopt <plan-id> <old-state.json>`, then `begin.mjs`.
- The plan no longer needs a Changelog with `### vN` sections, and the skill no longer writes one.
- Copy the agents again: there is a fifth one, and the four reviewers have a new output contract.

### Model and effort

Nothing here pins a model or a reasoning effort. The skill and all five agents run at the session effort you set with `/config`, and on the session model: the agents declare `model: inherit`, and `SKILL.md` declares no model at all — for both the skill and the agent parsers, an absent `model` and `model: inherit` resolve to the same thing, no override.

That is a deliberate divergence from `converging-review.md`, whose first line asks for "4 parallel Opus agents". If you want that guarantee back regardless of which model the session is on, replace `model: inherit` with `model: opus` in the `agents/cr-*.md` files.

---

## How to use

The typical scenario is **right after drafting a plan, without leaving plan mode**.

### Option 1 — the skill (with mechanics and metrics)

Close the plan-mode questionnaire and invoke the skill command in the console:

```
/converging-review until convergence
```

With no plan argument the skill picks up the active plan itself. You can also pass it explicitly: `/converging-review <plan-path>`, a folder or several files that make up one plan, or inline text. Without "until convergence" it runs one review round and asks before applying anything.

### Option 2 — just the md document (no scripts)

If you don't want to run scripts — close the plan-mode questionnaire and type something like this in the console:

> Analyze your plan using `converging-review.md` until full convergence is reached.

The model will read the document, run the plan through the 4 roles, fix it by the rules of the fix phase, and iterate rounds until a round leaves nothing to apply or a guard stops the loop.

Both options follow the same method — choose based on whether you need the deterministic mechanics of the scripts or "review in the model's head" is enough.

---

## Development

```bash
node --test tests/*.test.mjs
```

The suite covers the line diff, plan staging and place ids, output parsing, metrics and the verdict, an end-to-end run of the scripts over three rounds with a fix phase and a fix gate, and the consistency of the agent files and reference docs with the scripts. It uses synthetic plans and canned agent outputs; no model is called.

---

## Compatibility

It was developed and tested on **Claude Code**. But there's nothing Claude-specific in the methodology itself — the core is just a prompt plus a fan-out of independent agents and a few deterministic helper scripts. So it should port to **other agentic systems** that support subagents/parallel fan-out and tool use (file read, search, web). The `converging-review.md` form is the most portable: it's a plain prompt with no infrastructure, so you can feed it to almost any capable agent. The skill form relies on Claude Code's subagent dispatch and `.mjs` helpers, so porting it would mean adapting those two pieces to the target platform.

## When NOT to use it

- Plans <50 lines with single-step changes (overkill).
- After `ExitPlanMode` is already approved (the review is preventive, not retrospective).
- Pure refactor PRs with no plan artefact.
- Documents without a "what we're going to do" structure (specs, schemas, READMEs without steps).
- A prompt or a skill that is not under version control: the fix phase edits the file in place, so there has to be a way back.
