![Four reviewers question a worried plan that stands on their desk under a lamp. Bureaucrat: onError doesn't exist. Lawyer: Three tries here, five tries there. Debugger: So the form stays locked. Again. On-call: And reset() wipes the file. Below them: round 1, 10 findings; round 2, 2 findings; round 3, 0 findings.](assets/hero.svg)

# Converging Review

**A [Claude Code](https://code.claude.com/docs) skill that picks your plan apart before you build it, fixes it, and repeats until a round leaves nothing to fix.**

From my experience: after 88 runs on real plans, the first round never came up empty, and in 62 of them it found a mistake that the skill considers serious. ([Where the numbers come from](https://nomagic.dev/posts/converging-review/), as of December 24, 2026.)

This is an adversarial review of the plan: four reviewers read it at the same time, each looking for a different kind of mistake. Every finding is checked against the plan and your code, the plan is fixed, and another agent checks the fixes. That is one round. The review ends when a round leaves nothing to fix. If the rounds start going in circles, it stops and asks you.

The speech bubbles in the picture sum up findings of [a real review](#a-real-review).

**[Quick start](#quick-start)** · [With OpenSpec](#with-openspec) · [A real review](#a-real-review) · [Why not just ask for a review?](#why-not-just-ask-for-a-review) · [How it works](#how-it-works) · [When to use it](#when-to-use-it) · [Settings and details](#settings-and-details)

On my blog: [why I check big plans](https://nomagic.dev/posts/converging-review/), [the workflow this skill is part of](https://nomagic.dev/posts/agent-workflow/), and [what that workflow changed, in numbers](https://nomagic.dev/posts/did-ai-make-us-faster/).

## Quick start

You need git, Node.js 18 or newer and Claude Code 2.1.275 or newer. In Claude Code, type:

```
/plugin install nm --marketplace cppmyjob/converging-review
```

If Claude Code asks whether to add the marketplace, which is this repository, press `y`. If it asks where to install, `Install for you` means all your projects. `nm` is the name of the plugin.

<details>
<summary>Or copy the files yourself</summary>

This is the way if your Claude Code is older, or if you want to change the skill or its agents. Use one way or the other: with both, `/converging-review` starts the copied skill. `npx skills add` is not enough: it copies the skill, but leaves its five agents where Claude Code does not look for them, and the review cannot run without them.

```bash
git clone https://github.com/cppmyjob/converging-review.git
cd converging-review
mkdir -p ~/.claude/skills ~/.claude/agents
cp -r converging-review ~/.claude/skills/
cp converging-review/agents/cr-*.md ~/.claude/agents/
```

The same for Windows PowerShell:

```powershell
git clone https://github.com/cppmyjob/converging-review.git
cd converging-review
New-Item -ItemType Directory -Force ~/.claude/skills, ~/.claude/agents | Out-Null
Copy-Item -Recurse -Force converging-review ~/.claude/skills/
Copy-Item -Force converging-review/agents/cr-*.md ~/.claude/agents/
```

</details>

To check, type `/conv` in Claude Code: the menu offers `converging-review`. Once you start it, the plugin's command reads `/nm:converging-review`; that is the same command. If one of the five agents is missing, the skill says so and stops.

**Start with one round.** Ask Claude to write the plan for some big task to a file, and give the skill its path:

```
/converging-review docs/plan.md
```

The skill shows you what it found and asks before it changes the plan. At API prices, one round cost me about $7 to $10 on a real plan of 473 lines at `xhigh` effort, and $1 on the 15-line example below at `medium`.

**Then go on to the end.** Choose that when the skill asks, or say it at once:

```
/converging-review docs/plan.md until convergence
```

You get a report after every round and a summary at the end. By then the plan in the file is fixed. For the same 473 lines the whole review cost $25 at `medium` and $40 at `xhigh`. [Is it worth it?](#why-not-just-ask-for-a-review)

- **A plan in a folder:** give the path of the folder. For OpenSpec, see [below](#with-openspec).
- **Plan mode:** when Claude asks you to approve the plan, press `Esc` and type `/converging-review`, without a path. You stay in plan mode, and the review works there. Afterwards ask Claude to show you the plan for approval again. In December 2026 plan mode [stopped working for some people](https://github.com/anthropics/claude-code/issues/117134). If you are one of them, use a file.
- **Stopping:** you can interrupt a review. What has been recorded stays on disk, and the next start on the same plan goes on from there.

**What did the first round find in your plan?** Please [tell me in an issue](https://github.com/cppmyjob/converging-review/issues/new). One line is enough, and "nothing useful" is an answer too.

## With OpenSpec

An [OpenSpec](https://openspec.dev) change is one plan in several files, and it is easy for them to contradict each other. The skill reviews the whole folder as one plan. Run it after `/openspec-propose` and before `/openspec-apply-change`, with the name of your change:

```
/converging-review openspec/changes/<name>
```

The reviewers get `proposal.md`, `design.md`, the specs and `tasks.md` as one text, and the fixes go into the same files. `until convergence` works here too.

- **No `design.md`?** OpenSpec does not always need one, but the `## Context` section is usually there, and without it the Debugger has nothing to work from. Add a short `## Context` to `proposal.md` that says what goes wrong now, and keep `## Why`: `openspec validate` accepts both.
- **Other notes in the folder,** such as test reports? Every `.md` file in it is taken as part of the plan. List the files you want instead of the folder.

## A real review

This plan is invented, but the review of it is real. There are two mistakes and a trap in it. One mistake is in plain sight; for the rest you have to open the code.

```markdown
# Retry failed uploads

## Context
When an upload fails, the form stays locked and the user has to reload the page and lose the file.

## D1 Retry
The client retries a failed upload three times through `RetryPolicy`, with a pause of 2 seconds between attempts.

## D2 Unlock
The form unlocks in `UploadForm.onError` after the last attempt has failed, and the chosen file stays selected.

## Tasks
- [ ] 1.1 Add `RetryPolicy` with five attempts in `src/RetryPolicy.ts` and use it in `UploadClient.send`.
- [ ] 1.2 Unlock the form in `UploadForm.onError`.
- [ ] 2.1 Test that the form unlocks after the third attempt and that the file is still selected.
```

<details>
<summary>The code this plan is about</summary>

```ts
// src/UploadClient.ts
export class UploadClient {
  async send(file: File): Promise<void> {
    const response = await fetch('/upload', { method: 'POST', body: file });
    if (!response.ok) throw new Error(`upload failed: ${response.status}`);
  }
}
```

```ts
// src/UploadForm.ts
export class UploadForm {
  private locked = false;
  private file: File | null = null;
  constructor(private client: { send(file: File): Promise<void> }) {}
  async submit(file: File) {
    this.locked = true;
    this.file = file;
    try {
      await this.client.send(file);
      this.reset();
    } catch (error) {
      this.onFailure(error as Error);
    }
  }
  // Called once for every failed request.
  onFailure(error: Error) {
    console.error(error.message);
  }
  reset() {
    this.locked = false;
    this.file = null;
  }
}
```

</details>

Follow tasks 1.1 and 1.2 to the letter, and the form stays locked: the bug the plan was meant to fix. One finding from each reviewer in round 1, shortened:

| Reviewer | Finding |
|---|---|
| 🧾 **Bureaucrat** | `UploadForm.onError` does not exist. The form calls `onFailure`. |
| ⚖️ **Lawyer** | The plan retries three times in D1 and makes five attempts in task 1.1, while the test expects the third attempt to be the last. |
| 🐞 **Debugger** | Add an `onError` as the plan says, and nothing will ever call it. The form stays locked, which is the original bug. |
| 📟 **On-call** | The same missing handler, with a warning: `reset()`, the obvious way to unlock the form, also clears the user's file. |

What changed in the plan:

```diff
 ## D1 Retry
-The client retries a failed upload three times through `RetryPolicy`, …
+The client makes at most three upload attempts in total, including the first, …

 ## D2 Unlock
-The form unlocks in `UploadForm.onError` after the last attempt has failed, …
+The form unlocks in `UploadForm.onFailure` after the last attempt has failed, …

 ## Tasks
-- [ ] 1.1 Add `RetryPolicy` with five attempts …
+- [ ] 1.1 Add `RetryPolicy` with three attempts …
-- [ ] 1.2 Unlock the form in `UploadForm.onError`.
+- [ ] 1.2 Unlock the form in `UploadForm.onFailure` without calling `reset()`, which also clears the file, …
```

The number of attempts became three because the plan's own test expects it. If neither the plan nor the code had settled it, the review would have asked.

Round 1 brought ten findings, because the reviewers do not see each other's work and several of them reported the same defect. They came down to two fixes: the handler, with its warning about `reset()`, and the number of attempts. Two more findings were true but beyond the plan's scope. Both findings of round 2 were about one comment in the code, `Called once for every failed request`: retries make it false, so task 1.2 now has it changed. Round 3 found nothing.

This is the best of six reviews of this plan. The other five made the same two fixes, but did not write the warning about `reset()` into the plan.

## Why not just ask for a review?

Often that is enough. Open a fresh session, because the one that wrote the plan tends to approve it, and ask it to check the plan against the code and against itself. Here is how the two compare:

| | One fresh session, asked once | This skill |
|---|---|---|
| A real plan of 473 lines, `medium` effort | 5 of the 7 real problems, in each of three tries.<br>3 minutes, $2.50 | 6 of 7.<br>19 minutes, $25 |
| The same plan, `xhigh` | 5, 5 and 6 of 7.<br>4 minutes, $3 | All 7.<br>35 minutes, $40 |
| What you end up with | A list | A fixed plan |
| The 15-line plan above, `medium` | Both mistakes and the trap, in each of three tries.<br>20 seconds, $0.08 | Both mistakes in each of six reviews, the trap in one of them.<br>2 to 5 minutes, $1.80 to $2.93 |

So for a small plan, just ask. On a big one the skill costs ten times as much or more, and this is what you get for it:

- **It found more:** one or two real problems beyond a single pass.
- **It does the work.** Every finding is checked before the plan is touched. What proves true is fixed in every place that says the same thing.
- **It checks its own fixes.** In my experience this is where reviews go wrong: nobody checks a fix, and the next round is spent finding out that it was wrong. In the two long reviews this check sent four things back, among them a recovery step that would not have worked.
- **It reads the fixed plan again**, until a round leaves nothing to fix: 20 → 6 → 1 → 0 findings at `xhigh`, 11 → 11 → 3 → 2 → 0 at `medium`.

Whether that is worth it depends on what a mistake costs you. A defect caught in the plan costs a paragraph of text. The same defect caught in the code can cost hours.

<details>
<summary>How this was measured</summary>

All runs used Claude Opus 5.6. Costs are at API prices; on a subscription the same work counts towards your usage limits. The big plan was reviewed without web access, against a snapshot of the code it is about.

Two Claude judges, working independently, went through all eight reviews of the big plan without knowing where they came from, and checked every problem against the plan and the code. They agreed on the same seven real problems and on who had found them. Most of the other findings were minor. One of the problems the skill fixed turned out not to be a problem.

This is one plan, and one skill review per effort level: an impression, not a benchmark. The plan is private work, so its numbers are all I can show.

</details>

## How it works

One round has four steps.

**1. Four reviewers read the plan.** Each starts without your conversation, has one job, and does not see what the others say in the same round. A finding quotes the plan, and a claim about the code points at the line. "What if…" and "it should also handle…" are thrown out.

| Agent | Reads the plan like | Looks for |
|---|---|---|
| 🧾 **Artefact Verifier** | a bureaucrat, literally | Files, functions, tools and documents that do not exist or do not work the way the plan says |
| ⚖️ **Logic Contradictions** | a hostile lawyer | Two parts of the plan that cannot both be followed |
| 🐞 **Completeness** | a debugger replaying the bug | Steps of the original problem that would still go wrong |
| 📟 **Pre-mortem** | the operator on call in week one | What breaks in normal use after the release |

**2. Your session checks every finding** against the plan and the code before it writes anything. A finding ends in one of four ways: fixed in the plan, rejected with the line that disproves it, left out as beyond the plan's scope, or put to you as a question.

**3. A fifth agent, the 🔍 Fix Verifier, checks the fixes.** It looks only at the changes and flags any that miss the point, state something untrue, or leave the old version standing elsewhere. What it sends back is repaired at once, and the next round looks there first.

**4. A script counts and decides:** another round, ready, or a question to you. The model decides about single findings, never about whether the review is done.

The decisions and their evidence go to a ledger outside the plan. The plan stays free of review notes, and later rounds do not reopen a settled question without new evidence.

This is the last report of the review above:

```text
                      R1   R2   R3
Found
  MUST-FIX             1    0    0
  SHOULD-DEFER         9    2    0
  Questions            0    0    0
  in repeat places     —    2    0
Decided
  applied              8    2    0
  rejected             0    0    0
  deferred             2    0    0
Gate sent back         0    0    0
Re-edited fix lines    0    1    0
Plan lines            15   15   15
Minutes                2    1   <1
```

`MUST-FIX` is a defect that stops the plan from working and that the reviewer is sure of; reviewers use it sparingly. `SHOULD-DEFER` is a smaller or unproven defect. Despite the name, it is checked in the same round, and fixed if it proves true. `deferred` counts the findings beyond the plan's scope, "Gate sent back" the fixes that the Fix Verifier rejected. [Every line is explained here](converging-review/references/edge-cases.md#progress-report).

### When it stops

The plan is ready when a round leaves nothing to fix and no question to you is open. The review stops earlier and asks you when it no longer gets anywhere:

- the number of findings has not gone down for three rounds;
- the same place has had findings in four rounds, so it needs a decision and not another patch;
- two rounds in a row mostly rewrote earlier fixes (a round that replaces fewer than ten lines does not count);
- `MUST-FIX` findings keep coming back, or every round finds one in a new place;
- there is still something to fix after 12 rounds.

## When to use it

**Good for**

- a big plan whose steps depend on each other, when a mistake would be expensive;
- a change described in several files, such as a proposal, a design, specs and tasks: they are reviewed as one plan;
- a design document that says what will be done;
- a prompt or a skill, if it is under version control: the review edits the file itself, so there has to be a way back.

**Not for**

- a small plan: ask a fresh session instead;
- a plan you have already approved;
- a refactoring pull request without a plan;
- text that does not say what will be done, such as a schema or a README.

## The one-file version

[`converging-review.md`](converging-review.md) is the method as a single prompt, with no scripts and nothing to install. Put the file where the model can read it and say:

> Analyze your plan using `converging-review.md` until full convergence is reached.

The model then keeps the score itself, so the counting is only as good as its attention. This is also the easiest form to take to another agent that can run subagents and read files. The numbers on this page are for the skill; the one-file version has not been measured.

## Settings and details

<details>
<summary><b>Keep Claude from starting it on its own</b></summary>

Claude may start this skill by itself when it has a big plan ready. It then runs one round and asks before it goes on. If you want to be the only one who starts it:

- **Plugin:** put this into `~/.claude/settings.json`. The command still works when you type it.

  ```json
  { "permissions": { "deny": ["Skill(nm:converging-review)"] } }
  ```

- **Copied files:** open `/skills`, highlight `converging-review` and press `Space` until it says `user-only`. For a plugin this menu changes nothing.

</details>

<details>
<summary><b>Change the rules</b></summary>

Three switches in [`config/thresholds.json`](converging-review/config/thresholds.json) set the policy:

| Switch | Default | Alternative |
|---|---|---|
| `stopRule` | `no-findings`: go on until a round leaves nothing to fix | `no-blockers`: stop after the first round without a `MUST-FIX`, once its smaller findings are fixed |
| `applyScope` | `all`: fix `SHOULD-DEFER` findings too | `must-fix`: only report them |
| `gateMaxIterations` | `1`: fixes are checked once per round. One that fails is repaired, and the next round looks at it first | `2`: the repair is checked as well, for about the price of the first check. A fix that fails twice goes to you |

The limits of the stop rules are in the same file. To change single values without touching the installed skill, point the environment variable `CR_THRESHOLDS` at a JSON file such as `{"gateMaxIterations": 2}`: under `env` in the project's `.claude/settings.json` for one project, in `~/.claude/settings.json` for all. With the plugin, always do it this way: every update brings its own copy of `thresholds.json`.

</details>

<details>
<summary><b>Permissions, and the files it writes</b></summary>

- The reviewers can read files and search the project and the web. They cannot edit anything.
- The plan's own files are the only files of yours that the review is meant to change.
- Pre-approved, so Claude does not ask: the skill's own scripts (not every `node` command), reading and searching files, web search and fetch, and starting the reviewers. The scripts write nothing but the history of the review. For every other change, to the plan or to anything else, your session's permission mode decides.
- The history of a review is kept in `<project>/.claude/converging-review/state/<plan>/`: `ledger.md` with every decision and its evidence, and the plan as each round read it, from the first round on. Add `.claude/converging-review/state/` to your `.gitignore`.
- Claude Code protects the `.claude` folder. In `auto` mode it decides by itself whether the review may save its notes there, and so it does in plan mode if you have `auto` mode. Otherwise it asks; you can allow it for the whole session.
- What a skill has pre-approved holds for one turn of the conversation, so Claude may ask about the scripts again later in a review.

To be asked neither about the notes nor about the scripts, put this into `~/.claude/settings.json`, with the full path of your home folder (on Windows `C:/Users/you/…`, with forward slashes), and `.converging-review/` into your `.gitignore`. Leave it out if you review in plan mode, where Claude may not write to such a folder.

```json
{
  "env": { "CR_STATE_DIR": ".converging-review" },
  "permissions": {
    "allow": [
      "Bash(node /home/you/.claude/plugins/cache/converging-review/nm/*/converging-review/scripts/*)",
      "Edit(.converging-review/**)"
    ]
  }
}
```

This is the path of the plugin; the first `*` stands for its version, so the rule outlives an update. If you copied the files, the line is `"Bash(node /home/you/.claude/skills/converging-review/scripts/*)"`.

</details>

<details>
<summary><b>Model and effort</b></summary>

The skill and its agents run on your session's model and at your session's effort. Nothing is pinned.

- **Copied files:** to pin the agents, replace `model: inherit` with, for example, `model: opus` in `~/.claude/agents/cr-*.md`.
- **Plugin:** an update would undo such a change. What you can set is one model for all subagents, not only for these five: `"CLAUDE_CODE_SUBAGENT_MODEL": "opus"` and `"CLAUDE_CODE_SUBAGENT_MODEL_FORCE": "1"` under `env` in `~/.claude/settings.json`. To pin only these five, copy the files instead.

</details>

<details>
<summary><b>Update, install for one project, uninstall</b></summary>

[CHANGELOG.md](CHANGELOG.md) says what is new. The current version was tested with Claude Code 2.1.358.

**Plugin.** These commands are for your shell, not for the Claude Code prompt:

- **Update:** `claude plugin update nm@converging-review`, then restart Claude Code. New versions do not come by themselves, unless you turn on auto-update for `converging-review` on the Marketplaces tab of `/plugin`. `claude plugin list` shows the version you have.
- **One project:** when Claude Code asks where to install, choose `in this repo only`. If it does not ask, run `claude plugin install nm --marketplace cppmyjob/converging-review --scope local` in the project folder (this needs Claude Code 2.1.292 or newer).
- **Uninstall:** `claude plugin uninstall nm@converging-review`, then `claude plugin marketplace remove converging-review`.
- **From copied files to the plugin:** delete the copied files as described below, then install the plugin. A review in progress goes on where it was.

**Copied files**

- **Update:** run `git pull` in the cloned folder, then the last three install commands again. Always copy both parts, because the agents and the scripts belong together. The version you have is in the first lines of `~/.claude/skills/converging-review/SKILL.md`.
- **One project:** use `.claude/skills/` and `.claude/agents/` inside the project instead of `~/.claude/`.
- **Uninstall:** delete `~/.claude/skills/converging-review` and the five `~/.claude/agents/cr-*.md` files.

Claude Code picks up copied files within seconds. If it does not see the agents, restart it.

</details>

<details>
<summary><b>What is in this repository</b></summary>

```
.claude-plugin/               what makes this repository installable as a plugin
converging-review.md          the method as a single prompt
converging-review/            the skill
├── SKILL.md                  what Claude does in a round, step by step
├── agents/                   the four reviewers and the fix verifier
├── scripts/                  state, counting, stop rules, checks of the fixes (Node, no dependencies)
├── config/thresholds.json    switches and limits
├── references/               the rules in detail
└── examples.md               good and bad findings, a fix, a caught mistake
tests/                        tests of the scripts, of both ways to install, and of the docs against the scripts
```

Good places to start reading: [SKILL.md](converging-review/SKILL.md), [what findings look like](converging-review/examples.md), [how fixes are made and checked](converging-review/references/fix-phase.md), [what counts as a blocker](converging-review/references/confidence-rubric.md).

To run the tests: `node --test`. They use made-up plans and canned answers, call no model and cost nothing.

</details>

## License

[MIT](LICENSE)
