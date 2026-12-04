# CLAUDE.md

## Project Structure

Excalidraw is a **monorepo** with a clear separation between the core library and the application:

- **`packages/excalidraw/`** - Main React component library published to npm as `@excalidraw/excalidraw`
- **`excalidraw-app/`** - Full-featured web application (excalidraw.com) that uses the library
- **`packages/`** - Core packages: `@excalidraw/common`, `@excalidraw/element`, `@excalidraw/math`, `@excalidraw/utils`
- **`examples/`** - Integration examples (NextJS, browser script)

## Development Workflow

1. **Package Development**: Work in `packages/*` for editor features
2. **App Development**: Work in `excalidraw-app/` for app-specific features
3. **Testing**: Run the tests that cover your change before committing. Use `yarn test:update` only when a snapshot change is intended, and read the `.snap` diff.
4. **Type Safety**: Use `yarn test:typecheck` to verify TypeScript

## Development Commands

```bash
yarn install --frozen-lockfile  # once per new worktree; node_modules is not shared
yarn start                      # app at http://localhost:3001 (port from VITE_APP_PORT), opens a browser
yarn test:app --watch=false     # all vitest tests once; plain `yarn test:app` stays in watch mode
yarn test:app --watch=false <path/to/file.test.tsx>  # one test file
yarn test:typecheck             # tsc over the whole repo
yarn test:code                  # eslint, fails on any warning (--max-warnings=0)
yarn fix                        # prettier --write, then eslint --fix
yarn test:update                # all tests, rewriting snapshots
```

## Verify before calling a change done

1. The tests for the files you touched pass: `yarn test:app --watch=false <files>`.
2. `yarn test:typecheck` is clean.
3. `yarn fix` leaves no diff and `yarn test:code` passes.
4. For a UI change, run `yarn start` and use the change in the browser.

## Gotchas

- The husky pre-commit hook is a no-op (`lint-staged` is commented out), so nothing lints on commit. Run `yarn fix` yourself.
- `.env.development`, `.env.production` and `.env.test` are committed. Do not read or print them. The deny rules in `.claude/settings.json` and the PreToolUse hook `.claude/hooks/guard-secrets.mjs` refuse the common ways to do it (file tools, `cat`, globs, symlinks, env dumps, secret variables). The hook is a best-effort pattern check, not a sandbox, so a command that builds a path at run time can get past it. Treat a block as a rule, not a puzzle.
- Check the hook with `node .claude/hooks/tests/run.mjs`. It runs every sample in `.claude/hooks/tests/samples.json` through the command in `settings.json` and exits 1 on any wrong exit code. Run it after any change to the hook or the rules.
- Edits to `.claude/hooks/**` and `.claude/settings.json` ask for approval, so the hook can be maintained but not changed silently.
- Single test files run with `yarn test:app --watch=false <file>`, which asks for approval. The full run is pre-approved.
- Actions live in `packages/excalidraw/actions/`. An action's `keyTest` handles its key; the label shown in menus is in `actions/shortcuts.ts` and the help dialog lists it in `components/HelpDialog.tsx`. Tests sit beside the action or in `packages/excalidraw/tests/`.

## Tooling in this harness

The repo is TypeScript (React, Vite, Vitest with jsdom, ESLint, Prettier) in a Yarn workspace.

- Language server. `.claude/settings.json` enables the `typescript-lsp` plugin from `claude-plugins-official`, which gives Claude go-to-definition, references and type errors. A repo cannot register a language server in settings, so it comes from a plugin. Each person installs it once with `claude plugin install typescript-lsp@claude-plugins-official --scope project` and needs `npm install -g typescript-language-server typescript` on their PATH.
- Browser. `.mcp.json` registers the Playwright MCP server (headless, version pinned). Claude Code asks you to approve it the first time. It drives Google Chrome, so Chrome must be installed. Use it to check UI changes in the running app.
- Formatting. A PostToolUse hook, `.claude/hooks/format-edited.mjs`, runs Prettier on each file Claude edits and never blocks an edit. Check it with `node .claude/hooks/tests/format-check.mjs "$PWD"`.
- Rules. `.claude/rules/` holds instructions that load only when Claude touches matching files (locale files, test files).
- `/verify`. A skill that runs the checks under "Verify before calling a change done" and, for a UI change, drives the app in the browser.

@AGENTS.md

## Architecture Notes

### Package System

- Uses Yarn workspaces for monorepo management
- Internal packages use path aliases (see `vitest.config.mts`)
- Build system uses esbuild for packages, Vite for the app
- TypeScript throughout with strict configuration
