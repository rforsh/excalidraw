import React from "react";

import { KEYS } from "@excalidraw/common";

import type { Radians } from "@excalidraw/math";

import { Excalidraw } from "../index";

import { API } from "./helpers/api";
import { Keyboard, Pointer, UI } from "./helpers/ui";
import { render, screen } from "./test-utils";

const mouse = new Pointer("mouse");

const openContextMenuOnRect = (angle: number) => {
  const rect = API.createElement({
    type: "rectangle",
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    angle: angle as Radians,
  });
  API.setElements([rect]);
  API.setSelectedElements([rect]);
  // The centre stays inside the rectangle at any angle.
  mouse.rightClickAt(50, 50);
  return UI.queryContextMenu();
};

describe("reset rotation surfaces", () => {
  beforeEach(async () => {
    await render(<Excalidraw handleKeyboardGlobally={true} />);
  });

  it("the context menu offers resetRotation on a rotated element", () => {
    const menu = openContextMenuOnRect(0.5);
    expect(menu?.querySelector('li[data-testid="resetRotation"]')).not.toBe(
      null,
    );
  });

  it("the context menu hides resetRotation on an unrotated element", () => {
    const menu = openContextMenuOnRect(0);
    expect(menu).not.toBe(null);
    expect(menu?.querySelector('li[data-testid="resetRotation"]')).toBe(null);
  });

  it("the help dialog lists Reset rotation with Shift+R", () => {
    Keyboard.keyPress(KEYS.QUESTION_MARK);

    const label = screen.getByText("Reset rotation");
    const row = label.closest(".HelpDialog__shortcut");
    expect(row?.textContent).toMatch(/Shift/);
    expect(row?.textContent).toMatch(/R$/);
  });
});
