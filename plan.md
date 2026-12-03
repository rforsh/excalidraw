# Plan: Reset rotation (Shift+R)

## Change

Add a "Reset rotation" action. Shift+R sets the angle of every selected rotated element back to 0, with its bound text, in one undo step. The context menu and the command palette offer it only when a selected element is rotated, and the help dialog lists the shortcut.

Size: one new action plus wiring, about the size of the Builder I hexagon change.

## Contract both slices share

- Action export `actionResetRotation`, name `"resetRotation"`, from `packages/excalidraw/actions/actionResetRotation.ts`.
- Label key `labels.resetRotation`, English text "Reset rotation".
- Shortcut Shift+R. Nothing uses Shift+R today: R alone picks the rectangle tool, and `findShapeByKey` skips plain-key tools when Shift is held.

## Slice A: the action and its shortcut

Files:

- `packages/excalidraw/actions/actionResetRotation.ts` (new)
- `packages/excalidraw/actions/actionResetRotation.test.tsx` (new)
- `packages/excalidraw/actions/index.ts`
- `packages/excalidraw/actions/types.ts` (`ActionName`)
- `packages/excalidraw/actions/shortcuts.ts` (`ShortcutName`, `shortcutMap`)
- `packages/excalidraw/locales/en.json`

Failing tests first, in `actionResetRotation.test.tsx`:

1. Shift+R on a selected rotated rectangle sets its angle to 0.
2. Shift+R also sets the angle of the rectangle's bound text to 0.
3. Shift+R with two rotated elements selected resets both, and leaves an unselected rotated element alone.
4. Undo after Shift+R restores the original angle.
5. Shift+R with nothing rotated adds no undo entry.

## Slice B: where users find it

Files:

- `packages/excalidraw/components/App.tsx` (context menu list)
- `packages/excalidraw/components/HelpDialog.tsx`
- `packages/excalidraw/components/CommandPalette/CommandPalette.tsx`
- `packages/excalidraw/tests/resetRotation.surfaces.test.tsx` (new)

Failing tests first, in `resetRotation.surfaces.test.tsx`:

1. The context menu on a rotated selected rectangle has a "resetRotation" item.
2. The context menu on an unrotated selected rectangle has no "resetRotation" item.
3. The help dialog lists "Reset rotation" with Shift+R.

## Parallel

A and B share no files. B depends only on the contract above, so both can be built at once. B's tests pass only once A's action exists.

## Done when

- The eight tests above pass.
- The existing `contextmenu.test.tsx` and `actionFlip.test.tsx` still pass.
- `yarn test:typecheck` is clean and `yarn fix` leaves no diff.
- In `yarn start`, rotating a rectangle with text and pressing Shift+R squares it up.
