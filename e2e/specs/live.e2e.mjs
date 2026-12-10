import assert from "node:assert/strict";
import { api, drawShape, el, openBoard, runtime, scene, waitScene, waitSaved } from "../support/ui.mjs";

const info = runtime();
const unique = (prefix) => `${prefix} ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

async function openSecondUser(id) {
  const first = await browser.getWindowHandle();
  await browser.newWindow(`${info.users.bob.origin}/b/${encodeURIComponent(id)}`);
  const handles = await browser.getWindowHandles();
  const second = handles.find((handle) => handle !== first);
  await browser.switchToWindow(second);
  await el(".excalidraw");
  await waitScene(() => true, "bob editor did not boot");
  return { first, second };
}

describe("@desktop live sync", () => {
  it("shows edits from a second signed-in user without a reload", async () => {
    const board = await api().createBoard({ name: unique("live"), roomId: info.room.id });
    await openBoard(board.id);

    const windows = await openSecondUser(board.id);
    await drawShape("o", { x: 780, y: 360, width: 140, height: 110 });
    await waitSaved();

    await browser.switchToWindow(windows.first);
    await waitScene(
      (elements) => elements.some((element) => element.type === "ellipse"),
      "alice never saw bob's ellipse",
      20_000,
    );

    await drawShape("r", { x: 420, y: 380, width: 160, height: 100 });
    await waitSaved();
    await browser.switchToWindow(windows.second);
    await waitScene(
      (elements) => elements.some((element) => element.type === "rectangle"),
      "bob never saw alice's rectangle",
      20_000,
    );

    await browser.closeWindow();
    await browser.switchToWindow(windows.first);
    assert.ok((await scene()).some((element) => element.type === "rectangle"));
  });

  it("keeps both users' elements when the same board is saved twice", async () => {
    const board = await api().createBoard({ name: unique("live-merge"), roomId: info.room.id });
    await openBoard(board.id);
    const windows = await openSecondUser(board.id);

    await drawShape("d", { x: 760, y: 320, width: 120, height: 120 });
    await browser.switchToWindow(windows.first);
    await drawShape("r", { x: 460, y: 320, width: 150, height: 110 });
    await waitSaved();
    await browser.switchToWindow(windows.second);
    await waitScene(
      (elements) => elements.some((element) => element.type === "diamond") && elements.some((element) => element.type === "rectangle"),
      "the two edits did not converge",
      20_000,
    );

    await browser.closeWindow();
    await browser.switchToWindow(windows.first);
  });
});
