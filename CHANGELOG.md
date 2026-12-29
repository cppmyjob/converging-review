# Changelog

`claude plugin list` shows the version of an installed plugin. The version of a copy is in the first lines of its `SKILL.md`, under `metadata`.

## 2.2.1 (2026-12-29)

"The plan is ready" now means a little more.

**Fixed**

- A review could end with "the plan is ready" while a sentence of the plan was false in a case the review itself had named. The agent that checks the fixes now sends such a fix back: the plan has to cover the case or say that it does not.
- Reviewers of a later round saw only the first 400 characters of an earlier decision, and the end is often where it says what was left out. They now see all of it.

Copy the agents as well when you update. A review in progress goes on where it was.

## 2.2.0 (2026-12-27)

One command to install.

**New**

- The skill is now also a Claude Code plugin: `/plugin install nm --marketplace cppmyjob/converging-review`. `nm` is the name of the plugin; the command is still `/converging-review`, and Claude Code writes it out as `/nm:converging-review`. The review itself has not changed.
- The [README](README.md#settings-and-details) says what is different for a plugin: updating, uninstalling, permissions, the model, and keeping Claude from starting the skill on its own.

**Changed**

- The scripts tell Claude the names of the review agents, because Claude Code puts the plugin's name in front of them. Copied files keep the names they had.

Copying the files works as before. To change to the plugin, delete the copied files first: with both installed, `/converging-review` starts the copied skill.

## 2.1.0 (2026-12-23)

Fewer rights for the skill, and fewer needless stops.

**Changed**

- The Write tool is no longer pre-approved. It let Claude change any file without asking, and it did nothing for the review's own notes: Claude Code protects the `.claude` folder and in some modes asks about them either way. The [README](README.md#settings-and-details) now says how to avoid those questions.
- The review no longer stops because a finding mentions, in passing, a place that has had findings in four rounds. It stops when a finding is about such a place. In four long trial reviews the old rule stopped three, two of them for nothing.
- Where Claude can wait for a reviewer (`claude -p`, the Agent SDK), it now does. The pre-approved scripts then stay pre-approved until the review is over.
- `begin.mjs` refuses an option it does not know instead of passing over it.

**Fixed**

- When you accept a round in which a reviewer gave no answer, the skill remembers it. Before, it could ask again if the check of the fixes had stopped for another reason.

Copy the agents as well when you update. A review in progress goes on where it was.

## 2.0.0 (2026-12-23)

The review now fixes the plan itself, and checks its own fixes.

**New**

- Every finding is checked before anything is written. It is then fixed in the plan, rejected with the line that disproves it, left out as beyond the plan's scope, or put to you as a question.
- A fifth agent, the Fix Verifier, checks the fixes before the next round sees them.
- The decisions are kept in a ledger outside the plan. Later rounds can reopen one only with evidence.
- A progress report after every round.
- Several files, or a folder, can be reviewed as one plan.
- The review also stops and asks when the same place keeps getting findings, when it mostly rewrites earlier fixes, when the number of findings no longer goes down, and after 12 rounds.
- Policy switches in `config/thresholds.json`, and `CR_THRESHOLDS` to override single values for one project.

**Changed**

- The review ends when a round leaves nothing to fix. Version 1 ended at the first round without a blocker.
- Reviewers report every defect that has a consequence, and the small ones are fixed too.
- The third fix in a row to the same text has to rewrite it without making it longer.
- Of all shell commands, only the skill's own scripts are pre-approved. The Write tool now is as well.
- The skill no longer reads its history from a Changelog in the plan, so the plan needs no `### vN` sections.

**Upgrading from version 1**

1. Delete the old copy, `~/.claude/skills/converging-review`. Six of its scripts no longer exist, and copying over it would leave them behind.
2. Run `git pull` in your clone, then the last three install commands from the [README](README.md#quick-start). Copy the agents as well: there is a new one, and the other four have changed.
3. To go on with a review that is in progress, run this in the project folder, then start the skill with `--id <plan-id>`:
   `node "$HOME/.claude/skills/converging-review/scripts/state.mjs" adopt <plan-id> <old-state.json>`

## 1.0.0 (2026-11-26)

Four reviewers in parallel, a filter that separates blockers from remarks, and round-by-round tracking that notices when a review goes in circles. The same method as a single Markdown file.
