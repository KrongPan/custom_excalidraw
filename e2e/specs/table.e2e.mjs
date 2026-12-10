import assert from "node:assert/strict";
import {
  api,
  clickAt,
  hoverGridEdge,
  openBoard,
  openTableBuilder,
  runtime,
  scene,
  sceneToClient,
  tableGeometry,
  waitScene,
  waitSaved,
} from "../support/ui.mjs";

const info = runtime();
const unique = (prefix) => `${prefix} ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

async function boardWithTable(title) {
  const board = await api().createBoard({ name: unique("table"), roomId: info.room.id });
  await api().renameBoard(board.id, title);
  await openBoard(board.id);
  await openTableBuilder();
  await (await $('aside.panel.open input[placeholder="inventory.lot"]')).setValue("inventory.lot");
  await browser.execute(() => {
    const button = [...document.querySelectorAll("aside.panel.open button")].find((node) => node.textContent.includes("แทรกตารางใหม่"));
    if (!button) throw new Error("insert-table button not found");
    button.click();
  });
  await waitScene((elements) => elements.some((element) => element.customData?.grid), "table not inserted");
  await waitSaved();
  const elements = await scene();
  return { id: board.id, grid: elements.find((element) => element.customData?.grid).customData.grid };
}

async function fill(label, value) {
  const input = await $(`aside.panel.open input[aria-label="${label}"]`);
  await input.setValue(String(value));
}

describe("@desktop table builder", () => {
  it("inserts a table, changes the header colour and keeps the cell count", async () => {
    const { grid } = await boardWithTable("Table colour");
    const before = await tableGeometry(grid);
    assert.ok(before.rects >= 6, `expected cells for a 3x2 grid, got ${before.rects}`);

    const point = await sceneToClient(before.left + 30, before.top + 20);
    await clickAt(point);
    await browser.waitUntil(async () => (await (await $("aside.panel.open")).getText()).includes("เลือกอยู่"), {
      timeout: 5_000,
      timeoutMsg: "clicking a cell did not select the grid",
    });
    await (await $("aside.panel.open select")).selectByAttribute("value", "violet");
    await browser.execute(() => {
      const button = [...document.querySelectorAll("aside.panel.open button")].find((node) => node.textContent.includes("อัปเดตหัวตาราง"));
      if (!button) throw new Error("update button not found");
      button.click();
    });
    await waitSaved();
    await waitScene((elements) => {
      const header = elements.find(
        (element) => element.customData?.grid === grid && element.type === "rectangle" && element.y === before.top,
      );
      return header && header.backgroundColor && header.backgroundColor !== "#ffffff";
    }, "header colour did not change");

    const after = await tableGeometry(grid);
    assert.equal(after.rects, before.rects, "changing the header colour changed the cells");
  });

  it("keeps the table and its header text after a reload", async () => {
    const { id, grid } = await boardWithTable("Table reload");
    const cells = (await scene()).filter((element) => element.customData?.grid === grid);
    const headerText = cells.find((element) => element.type === "text");
    assert.ok(headerText?.text, "header text missing");
    await browser.refresh();
    await openBoard(id);
    await waitScene((elements) => elements.some((element) => element.customData?.grid === grid), "table gone after reload");
    const restored = (await scene()).filter((element) => element.customData?.grid === grid);
    assert.ok(restored.some((element) => element.type === "text" && element.text === headerText.text));
  });

  it("adds a column from the canvas edge control", async () => {
    const { grid } = await boardWithTable("Table add column");
    const before = await tableGeometry(grid);
    await hoverGridEdge("right", before);
    const add = await $("#grid-add-control, .grid-add");
    assert.ok(await add.isExisting(), "edge control did not appear");
    await (await $('.grid-add-btn.grid-add-insert[data-axis="col"][data-at="0"]')).click().catch(async () => {
      await browser.execute(() => {
        const button = document.querySelector(".grid-add-btn.grid-add-insert");
        if (!button) throw new Error("insert control missing");
        button.click();
      });
    });
    await waitScene((elements) => {
      const rects = elements.filter((element) => !element.isDeleted && element.customData?.grid === grid && element.type === "rectangle");
      return rects.length > 6;
    }, "column was not added");
    await waitSaved();
  });
});
