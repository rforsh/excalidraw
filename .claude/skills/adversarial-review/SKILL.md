---
name: adversarial-review
description: Use this skill to review the current branch before a pull request. It runs the security-reviewer subagent, /code-review and /security-review on the branch diff, merges every finding into one table, and fixes only the rows the user marks.
---

# Adversarial review

Edit nothing until the user has marked the findings.

## 1. Read the diff

Find the base branch. Use the one the user named. Otherwise use the branch this one was created from, and if you are not sure which that is, ask before going on. Then read `git diff <base>`, which covers committed and uncommitted changes, and `git status --porcelain -uall`, which lists each untracked file. Without `-uall`, a new folder shows up as one entry. Together these are the review set.

## 2. Run three reviews in parallel

Start all three in one turn, each given the base branch and the review set from step 1:

- The `security-reviewer` subagent.
- `/code-review`.
- `/security-review`.

## 3. Merge the findings into one table

One row per finding. Merge duplicates and name every source that found it. Sort by severity: critical, high, medium, low.

| #   | Severity | file:line | Finding | Source | Fix now or log |
| --- | -------- | --------- | ------- | ------ | -------------- |

Leave the last column for the user. Add your recommendation in brackets, such as `[fix now]`.

## 4. Stop

Edit nothing during the review. Show the table and ask the user to mark each row fix now or log. Wait for the marks.

## 5. After the marks

1. Fix only the rows marked fix now.
2. Run `/simplify` as the last cleanup pass over the changed files.
3. Rerun every check in `CLAUDE.md` under "Verify before calling a change done" (tests, type check, `yarn fix` and `yarn test:code`, and the browser check for a UI change).
4. Report each row as fixed or logged, with the test, type check and lint results.

Use only built-in commands and this repo's subagents. Do not use plugins.
