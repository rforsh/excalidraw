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
- `.env.development`, `.env.production` and `.env.test` are committed. Do not read or print them; the harness hooks block it.
- Edit only `packages/excalidraw/locales/en.json`. Crowdin owns every other locale file (see AGENTS.md).
- Actions live in `packages/excalidraw/actions/`. An action's `keyTest` handles its key; the label shown in menus is in `actions/shortcuts.ts` and the help dialog lists it in `components/HelpDialog.tsx`. Tests sit beside the action or in `packages/excalidraw/tests/`.

@AGENTS.md

## Architecture Notes

### Package System

- Uses Yarn workspaces for monorepo management
- Internal packages use path aliases (see `vitest.config.mts`)
- Build system uses esbuild for packages, Vite for the app
- TypeScript throughout with strict configuration
