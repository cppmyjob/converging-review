# Changelog

The version of an installed copy is in the first lines of its `SKILL.md`, under `metadata`.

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
