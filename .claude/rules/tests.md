---
paths:
  - "**/*.test.ts"
  - "**/*.test.tsx"
  - "packages/excalidraw/tests/**"
---

# Tests

- The runner is Vitest with the jsdom environment and canvas mocks (`vitest.config.mts`, `setupTests.ts`). There is no real canvas, so assert on element state, not pixels.
- Run one file with `yarn test:app --watch=false <path>`. Plain `yarn test:app` starts watch mode in a terminal.
- Use `yarn test:update` only when a snapshot change is intended, and read the `.snap` diff before you keep it.
- Put a test beside the code it covers, or in `packages/excalidraw/tests/` for editor behavior.
