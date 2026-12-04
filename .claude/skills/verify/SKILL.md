---
name: verify
description: Use this skill before you call a change done. It runs the repo's checks in order (type check, formatting, lint, tests for the changed files) and reports each result. For a UI change it also drives the app in a browser through the Playwright MCP server.
---

# Verify

Run these in order and stop at the first failure. Report the command and its result for each step.

1. `yarn test:typecheck`. It must finish with no errors.
2. `yarn test:other`, then `yarn test:code`. Both only read files. `test:other` lists files Prettier would change and `test:code` fails on any warning. If either fails, run `yarn fix`, read what it changed, and start again at step 1.
3. Find the changed files with `git diff --name-only $(git merge-base HEAD master)` plus `git ls-files --others --exclude-standard`. This covers committed, uncommitted and new untracked files.
4. Run the tests for them. Run `yarn test:app --watch=false <file>` for each changed test file and for the test beside each changed source file. If a changed file has no test, say so. If nothing maps to a test, run `yarn test:app --watch=false`.
5. UI changes only.
   - Start the app in the background with `yarn start`. It installs packages first, then Vite serves the app at `http://localhost:3001` and also opens the default browser, so ignore that window.
   - Wait until the port answers, then open it with the `playwright` MCP server, use the changed feature and take a screenshot. Say which screens you saw.
   - Stop the server when you are done.
   - The MCP server drives Google Chrome, so Chrome must be installed. If the server is not approved or Chrome is missing, say so and do not claim the UI works.

A passing check list is the whole report. Do not claim the change works from the code alone.
