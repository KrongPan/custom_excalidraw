import assert from "node:assert/strict";
import {
  api,
  clickAt,
  drawShape,
  el,
  openBoard,
  openHistory,
  openTableBuilder,
  runtime,
  scene,
  waitGone,
  waitScene,
  waitSaved,
} from "../support/ui.mjs";

const info = runtime();
const unique = (prefix) => `${prefix} ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

async function newBoard(title) {
  const board = await api().createBoard({ name: unique("editor"), roomId: info.room.id });
  await api().renameBoard(board.id, title);
  return board.id;
}

describe("@desktop editor", () => {
  it("draws shapes and Thai text, saves them and restores them after reload", async () => {
    const id = await newBoard("Editor persistence");
    await openBoard(id);
    await drawShape("r", { x: 460, y: 280, width: 190, height: 120 });
    await waitScene((elements) => elements.some((element) => element.type === "rectangle"), "rectangle not drawn");

    await browser.keys(["t"]);
    await clickAt({ x: 740, y: 300 });
    await browser.execute(() => {
      const box = document.querySelector(".excalidraw-textarea, textarea");
      if (!box) throw new Error("text editor did not open");
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      setter.call(box, "ทดสอบข้อความไทย");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await browser.keys(["Escape"]);
    await waitScene(
      (elements) => elements.some((element) => element.type === "text" && element.text.includes("ทดสอบข้อความไทย")),
      "Thai text not added",
    );
    await waitSaved();

    await browser.refresh();
    await el(".excalidraw");
    await waitScene(
      (elements) =>
        elements.some((element) => element.type === "rectangle") &&
        elements.some((element) => element.type === "text" && element.text.includes("ทดสอบข้อความไทย")),
      "scene did not come back after reload",
    );
  });

  it("inserts a table from the extra-tools menu and saves the grid", async () => {
    const id = await newBoard("Editor table");
    await openBoard(id);
    const panel = await openTableBuilder();
    assert.ok(await panel.isDisplayed());
    await browser.execute(() => {
      const button = [...document.querySelectorAll("aside.panel.open button")].find((node) => node.textContent.includes("แทรกตารางใหม่"));
      if (!button) throw new Error("insert-table button not found");
      button.click();
    });
    await waitScene(
      (elements) => elements.some((element) => element.customData?.grid),
      "table cells not inserted",
    );
    await waitSaved();
    await browser.refresh();
    await el(".excalidraw");
    await waitScene((elements) => elements.some((element) => element.customData?.grid), "table did not persist");
  });

  it("opens the history panel with saved versions and closes it", async () => {
    const id = await newBoard("Editor history");
    await openBoard(id);
    await drawShape("o", { x: 500, y: 320, width: 150, height: 120 });
    await waitSaved();
    await browser.pause(400);
    await openHistory();
    await browser.waitUntil(async () => (await $$("button.history-row")).length >= 1, {
      timeout: 10_000,
      timeoutMsg: "no history rows",
    });
    await (await el('[aria-label="ปิดประวัติ"]')).click();
    await waitGone(".history-body");
  });


});
