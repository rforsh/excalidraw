import { CODES, KEYS } from "@excalidraw/common";
import {
  CaptureUpdateAction,
  getBoundTextElement,
  isArrowElement,
  isElbowArrow,
  updateBindings,
  updateFrameMembershipOfSelectedElements,
} from "@excalidraw/element";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { Radians } from "@excalidraw/math";

import { register } from "./register";

import type { AppClassProperties, AppState } from "../types";

const NO_ROTATION = 0 as Radians;

// Elbow arrows route themselves, so their angle is never edited directly.
const isResettable = (el: ExcalidrawElement) =>
  el.angle !== 0 && !isElbowArrow(el);

// Shared by predicate, keyTest and perform so the menu, the shortcut and the
// action itself always agree on whether there is anything to reset.
const getResettableTargets = (appState: AppState, app: AppClassProperties) =>
  app.scene.getSelectedElements(appState).filter(isResettable);

export const actionResetRotation = register({
  name: "resetRotation",
  label: "labels.resetRotation",
  trackEvent: { category: "element" },
  predicate: (elements, appState, _, app) =>
    getResettableTargets(appState, app).length > 0,
  perform: (elements, appState, _, app) => {
    const targets = getResettableTargets(appState, app);
    // No-op: return false so no undo entry is recorded.
    if (!targets.length) {
      return false;
    }

    const elementsMap = app.scene.getNonDeletedElementsMap();
    for (const el of targets) {
      app.scene.mutateElement(el, { angle: NO_ROTATION });
      updateBindings(el, app.scene, appState, {
        renderEnvironment: app.renderEnvironment,
      });
      const boundText = getBoundTextElement(el, elementsMap);
      if (boundText && !isArrowElement(el)) {
        app.scene.mutateElement(boundText, { angle: NO_ROTATION });
      }
    }

    return {
      // Mirrors actionFlip. Outside a drag isElementInFrame always reports
      // true, so this changes nothing today; it keeps membership correct if
      // that check ever starts applying to bounds changes from actions.
      elements: updateFrameMembershipOfSelectedElements(
        app.scene.getElementsIncludingDeleted(),
        appState,
        app,
      ),
      appState,
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    };
  },
  // Only claim Shift+R when something would change; otherwise the key falls
  // through to the host app and other handlers (and no no-op is tracked).
  keyTest: (event, appState, _, app) =>
    event.shiftKey &&
    event.code === CODES.R &&
    !event[KEYS.CTRL_OR_CMD] &&
    !event.altKey &&
    getResettableTargets(appState, app).length > 0,
});
