import React from "react";

import { CODES } from "@excalidraw/common";
import { CaptureUpdateAction } from "@excalidraw/element";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { Radians } from "@excalidraw/math";

import { Excalidraw } from "../index";
import { API } from "../tests/helpers/api";
import { Keyboard } from "../tests/helpers/ui";
import { fireEvent, render } from "../tests/test-utils";

import { actionResetRotation } from "./actionResetRotation";

const { h } = window;

const ANGLE = 0.5 as Radians;

const pressShiftR = () => {
  Keyboard.withModifierKeys({ shift: true }, () => {
    Keyboard.codePress(CODES.R);
  });
};

const angleOf = (el: ExcalidrawElement) => API.getElement(el).angle;

// Puts one selected rectangle in the scene (bypassing the store).
const selectRect = (angle = 0 as Radians) => {
  const rect = API.createElement({ type: "rectangle", id: "rect", angle });
  API.setElements([rect]);
  API.setSelectedElements([rect]);
  return rect;
};

describe("actionResetRotation (Shift+R)", () => {
  beforeEach(async () => {
    await render(<Excalidraw handleKeyboardGlobally={true} />);
  });

  it("sets the angle of a selected rotated rectangle to 0", () => {
    const rect = selectRect(ANGLE);

    pressShiftR();

    expect(angleOf(rect)).toBe(0);
  });

  it("also resets the rectangle's bound text", () => {
    const rect = API.createElement({
      type: "rectangle",
      id: "rect",
      angle: ANGLE,
      boundElements: [{ type: "text", id: "label" }],
    });
    const label = API.createElement({
      type: "text",
      id: "label",
      text: "hello",
      containerId: "rect",
      angle: ANGLE,
    });
    API.setElements([rect, label]);
    API.setSelectedElements([rect]);

    pressShiftR();

    expect(angleOf(rect)).toBe(0);
    expect(angleOf(label)).toBe(0);
  });

  it("resets every selected element and leaves unselected ones alone", () => {
    const a = API.createElement({ type: "rectangle", id: "a", angle: ANGLE });
    const b = API.createElement({
      type: "ellipse",
      id: "b",
      x: 200,
      angle: ANGLE,
    });
    const c = API.createElement({
      type: "diamond",
      id: "c",
      x: 400,
      angle: ANGLE,
    });
    API.setElements([a, b, c]);
    API.setSelectedElements([a, b]);

    pressShiftR();

    expect(angleOf(a)).toBe(0);
    expect(angleOf(b)).toBe(0);
    expect(angleOf(c)).toBe(ANGLE);
  });

  it("is undone in one step", () => {
    const rect = API.createElement({
      type: "rectangle",
      id: "rect",
      angle: ANGLE,
    });
    // setElements bypasses the store, so undo would have no starting snapshot
    // to return to. Commit the starting scene through updateScene instead.
    API.updateScene({
      elements: [rect],
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    API.setSelectedElements([rect]);

    pressShiftR();
    expect(angleOf(rect)).toBe(0);

    Keyboard.undo();
    expect(angleOf(rect)).toBe(ANGLE);
  });

  it("perform returns false when nothing selected is rotated", () => {
    // Calls perform directly: Shift+R never reaches it in this case (keyTest
    // fails), and an unchanged scene records no undo entry either way, so only
    // the return value shows the early `return false` is still there.
    selectRect();

    expect(
      actionResetRotation.perform(
        h.app.scene.getElementsIncludingDeleted(),
        h.state,
        null,
        h.app,
      ),
    ).toBe(false);
  });

  it("leaves Shift+R unhandled when nothing selected is rotated", () => {
    selectRect();
    const toolBefore = h.state.activeTool.type;

    // fireEvent returns false only if a handler called preventDefault.
    const notPrevented = fireEvent.keyDown(document, {
      // key too, so a fall-through to the rectangle tool (keyed on "r"/"R")
      // would show up as a tool change.
      key: "R",
      code: CODES.R,
      shiftKey: true,
    });

    expect(notPrevented).toBe(true);
    expect(h.state.activeTool.type).toBe(toolBefore);
    expect(h.history.isUndoStackEmpty).toBe(true);
  });
});
