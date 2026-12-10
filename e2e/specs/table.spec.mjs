import { test, expect } from "../helpers/fixtures.mjs";
import {
  hoverGridEdge,
  hoverGridLine,
  openBoard,
  openTableBuilder,
  scene,
  sceneToClient,
  settle,
  tableGeometry,
  waitSaved,
  waitScene,
} from "../helpers/ui.mjs";

const unique = (prefix) => `${prefix} ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

async function insertTable(page) {
  const panel = await openTableBuilder(page);
  await panel.locator('input[placeholder="inventory.lot"]').fill("inventory.lot");
  await panel.getByRole("button", { name: "แทรกตารางใหม่" }).click();
  await waitScene(page, (elements) => elements.some((element) => element.customData?.grid), "table inserted");
  await waitSaved(page);
  const elements = await scene(page);
  const grid = elements.find((element) => element.customData?.grid).customData.grid;
  return { panel, grid, geometry: await tableGeometry(page, grid) };
}

async function cellPoint(page, x, y) {
  return sceneToClient(page, x, y);
}

async function clickCell(page, x, y, shift = false) {
  const point = await cellPoint(page, x, y);
  if (shift) await page.keyboard.down("Shift");
  await page.mouse.click(point.x, point.y);
  if (shift) await page.keyboard.up("Shift");
  await page.waitForTimeout(150);
}

test.describe("table builder", () => {
  test("inserts a 3x2 table, changes the header colour and keeps the cell count", async ({ alicePage: page, api, runtime }) => {
    const board = await api.createBoard({ name: unique("table"), roomId: runtime.room.id });
    await api.renameBoard(board.id, "Table colour");
    await openBoard(page, board.id);
    const { panel, grid, geometry } = await insertTable(page);
    expect(geometry.rects).toBeGreaterThanOrEqual(6);

    await clickCell(page, geometry.left + 30, geometry.top + 20);
    await expect(panel).toContainText("เลือกอยู่");
    await panel.locator("select").selectOption("violet");
    await panel.getByRole("button", { name: /อัปเดตหัวตาราง/ }).click();
    await waitSaved(page);
    await waitScene(page, (elements) => {
      const header = elements.find(
        (element) => element.customData?.grid === grid && element.type === "rectangle" && Math.abs(element.y - geometry.top) < 1,
      );
      return Boolean(header && header.backgroundColor && header.backgroundColor !== "#ffffff");
    }, "header colour changed");
    const after = await tableGeometry(page, grid);
    expect(after.rects).toBe(geometry.rects);
  });

  test("types into a cell and keeps the text after reload", async ({ alicePage: page, api, runtime }) => {
    const board = await api.createBoard({ name: unique("table"), roomId: runtime.room.id });
    await api.renameBoard(board.id, "Table text");
    await openBoard(page, board.id);
    const { grid, geometry } = await insertTable(page);
    // a body cell centre, away from the header and the resize lines
    const cell = (await scene(page)).find(
      (element) => !element.isDeleted && element.type === "rectangle" && element.customData?.grid === grid && element.customData.r === 1 && element.customData.c === 0,
    );
    const point = await cellPoint(page, cell.x + cell.width / 2, cell.y + cell.height / 2);
    await page.keyboard.press("Escape");
    await page.mouse.dblclick(point.x, point.y);
    const editor = page.locator("textarea").last();
    await editor.waitFor({ state: "visible" });
    await editor.fill("Lot 42");
    await page.keyboard.press("Escape");
    await settle(page);

    const elements = await scene(page);
    const text = elements.find((element) => element.type === "text" && element.text === "Lot 42");
    expect(text).toBeTruthy();
    await page.reload();
    await openBoard(page, board.id);
    await waitScene(page, (items) => items.some((element) => element.type === "text" && element.text === "Lot 42"), "cell text after reload");
  });

  test("adds and removes a column and a row from the canvas controls", async ({ alicePage: page, api, runtime }) => {
    const board = await api.createBoard({ name: unique("table"), roomId: runtime.room.id });
    await api.renameBoard(board.id, "Table edges");
    await openBoard(page, board.id);
    const { grid, geometry } = await insertTable(page);
    const base = geometry.rects;
    const rects = (await scene(page)).filter((element) => !element.isDeleted && element.type === "rectangle" && element.customData?.grid === grid);
    const top = Math.min(...rects.map((element) => element.y));
    const roots = [...new Set(rects.filter((element) => Math.abs(element.y - top) < 1).map((element) => element.x))].sort((a, b) => a - b);

    await hoverGridLine(page, "col", roots[1], geometry);
    const addCol = page.locator('.grid-add-insert[data-axis="col"]');
    await expect(addCol).toBeVisible();
    await addCol.click();
    await waitScene(page, (elements) => elements.filter((element) => !element.isDeleted && element.customData?.grid === grid && element.type === "rectangle").length > base, "column added");
    await waitSaved(page);

    await hoverGridEdge(page, "bottom", await tableGeometry(page, grid), (await tableGeometry(page, grid)).left + 50);
    const delCol = page.locator(".grid-add-col-del");
    await expect(delCol).toBeVisible();
    await delCol.click();
    await waitScene(page, (elements) => elements.filter((element) => !element.isDeleted && element.customData?.grid === grid && element.type === "rectangle").length === base, "column removed");
    await waitSaved(page);

    const now = await tableGeometry(page, grid);
    const rowY = now.top + (now.bottom - now.top) / 4;
    await hoverGridLine(page, "row", rowY, now);
    const addRow = page.locator('.grid-add-insert[data-axis="row"]');
    await expect(addRow).toBeVisible();
    await addRow.click();
    await waitScene(page, (elements) => elements.filter((element) => !element.isDeleted && element.customData?.grid === grid && element.type === "rectangle").length > base, "row added");
    await waitSaved(page);

    await hoverGridEdge(page, "right", await tableGeometry(page, grid), (await tableGeometry(page, grid)).top + 40);
    const delRow = page.locator(".grid-add-row-del");
    await expect(delRow).toBeVisible();
    await delRow.click();
    await waitScene(page, (elements) => elements.filter((element) => !element.isDeleted && element.customData?.grid === grid && element.type === "rectangle").length === base, "row removed");
    await waitSaved(page);
  });

  test("resizes a table from its grid line and persists the new size", async ({ alicePage: page, api, runtime }) => {
    const board = await api.createBoard({ name: unique("table"), roomId: runtime.room.id });
    await api.renameBoard(board.id, "Table resize");
    await openBoard(page, board.id);
    const { grid, geometry } = await insertTable(page);
    const width = geometry.right - geometry.left;
    const body = (await scene(page)).find((element) => !element.isDeleted && element.type === "rectangle" && element.customData?.grid === grid && element.customData.r === 1 && element.customData.c === 0);
    const edgeY = body.y + body.height / 2;
    const point = await hoverGridEdge(page, "right", geometry, edgeY);
    await expect(page.locator(".grid-resize-line")).toHaveClass(/col/);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.move(point.x + 90, point.y, { steps: 12 });
    await page.mouse.up();
    await waitScene(page, (elements) => {
      const boxes = elements.filter((element) => !element.isDeleted && element.type === "rectangle" && element.customData?.grid === grid);
      const left = Math.min(...boxes.map((element) => element.x));
      return Math.max(...boxes.map((element) => element.x + element.width)) - left > width + 30;
    }, "width grew");
    await waitSaved(page);
    const after = await tableGeometry(page, grid);
    expect(after.right - after.left).toBeGreaterThan(width + 30);
    await page.reload();
    await openBoard(page, board.id);
    const reloaded = await tableGeometry(page, grid);
    expect(reloaded.right - reloaded.left).toBeGreaterThan(width + 30);
  });

  test("merges two selected cells and splits them again", async ({ alicePage: page, api, runtime }) => {
    const board = await api.createBoard({ name: unique("table"), roomId: runtime.room.id });
    await api.renameBoard(board.id, "Table merge");
    await openBoard(page, board.id);
    const { panel, grid, geometry } = await insertTable(page);
    const cellWidth = (geometry.right - geometry.left) / 3;
    await clickCell(page, geometry.left + 20, geometry.top + 20);
    await clickCell(page, geometry.left + cellWidth + 20, geometry.top + 20, true);
    const merge = panel.getByRole("button", { name: "รวมช่อง" });
    await expect(merge).toBeEnabled();
    await merge.click();
    await waitScene(page, (elements) => elements.some((element) => element.customData?.grid === grid && (element.customData?.colSpan || 1) > 1), "cells merged");
    await waitSaved(page);

    await clickCell(page, geometry.left + 30, geometry.top + 20);
    const split = panel.getByRole("button", { name: "แยกช่อง" });
    await expect(split).toBeEnabled();
    await split.click();
    await waitScene(page, (elements) => !elements.some((element) => element.customData?.grid === grid && (element.customData?.colSpan || 1) > 1), "cells split");
    await waitSaved(page);
  });

  test("one undo after a resize restores the old geometry", async ({ alicePage: page, api, runtime }) => {
    const board = await api.createBoard({ name: unique("table"), roomId: runtime.room.id });
    await api.renameBoard(board.id, "Table undo");
    await openBoard(page, board.id);
    const { grid, geometry } = await insertTable(page);
    const width = geometry.right - geometry.left;
    const body = (await scene(page)).find((element) => !element.isDeleted && element.type === "rectangle" && element.customData?.grid === grid && element.customData.r === 1 && element.customData.c === 0);
    const point = await hoverGridEdge(page, "right", geometry, body.y + body.height / 2);
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.move(point.x + 90, point.y, { steps: 10 });
    await page.mouse.up();
    await waitSaved(page);
    await page.waitForTimeout(500);
    await page.locator(".excalidraw__canvas.interactive").click({ position: { x: 700, y: 500 } });
    await page.keyboard.press("Meta+z");
    await page.waitForTimeout(700);
    const after = await tableGeometry(page, grid);
    expect(after.right - after.left).toBeCloseTo(width, 0);
  });

  test("turning the header row off and on repaints the first row", async ({ alicePage: page, api, runtime }) => {
    const board = await api.createBoard({ name: unique("table"), roomId: runtime.room.id });
    await api.renameBoard(board.id, "Table header toggle");
    await openBoard(page, board.id);
    const { panel, grid, geometry } = await insertTable(page);
    const headerCells = async () =>
      (await scene(page)).filter(
        (element) =>
          !element.isDeleted &&
          element.type === "rectangle" &&
          element.customData?.grid === grid &&
          element.customData.r === 0,
      );

    const before = await headerCells();
    expect(before.length).toBe(3);
    expect(before.some((element) => element.backgroundColor !== "#ffffff")).toBe(true);

    await clickCell(page, geometry.left + 30, geometry.top + 20);
    const toggle = panel.getByLabel("แถวแรกเป็นหัวตาราง");
    await expect(toggle).toBeChecked();
    await toggle.uncheck();
    await panel.getByRole("button", { name: /อัปเดตหัวตาราง/ }).click();
    await waitSaved(page);
    await waitScene(
      page,
      (elements) =>
        elements
          .filter((element) => !element.isDeleted && element.customData?.grid === grid && element.customData.r === 0)
          .every((element) => element.backgroundColor === "#ffffff"),
      "header row painted as body",
    );

    await clickCell(page, geometry.left + 30, geometry.top + 20);
    await toggle.check();
    await panel.getByRole("button", { name: /อัปเดตหัวตาราง/ }).click();
    await waitSaved(page);
    await waitScene(
      page,
      (elements) =>
        elements
          .filter((element) => !element.isDeleted && element.customData?.grid === grid && element.customData.r === 0)
          .every((element) => element.backgroundColor !== "#ffffff"),
      "header row painted again",
    );
  });

  test("keeps a label's font, size and alignment through update, row insert and resize", async ({ alicePage: page, api, runtime }) => {
    const board = await api.createBoard({ name: unique("table"), roomId: runtime.room.id });
    await api.renameBoard(board.id, "Table label style");
    await openBoard(page, board.id);
    const { panel, grid, geometry } = await insertTable(page);
    const cell = (await scene(page)).find(
      (element) =>
        !element.isDeleted &&
        element.type === "rectangle" &&
        element.customData?.grid === grid &&
        element.customData.r === 1 &&
        element.customData.c === 0,
    );
    const point = await cellPoint(page, cell.x + cell.width / 2, cell.y + cell.height / 2);
    await page.keyboard.press("Escape");
    await page.mouse.dblclick(point.x, point.y);
    const editor = page.locator("textarea").last();
    await editor.waitFor({ state: "visible" });
    await editor.fill("Styled lot");
    await page.keyboard.press("Escape");
    await settle(page);

    let label = (await scene(page)).find((element) => element.type === "text" && element.text === "Styled lot");
    expect(label).toBeTruthy();
    // style through Excalidraw's own text panel, not a table control: the table
    // panel has no font field and must not grow one just to satisfy a test
    const labelPoint = await cellPoint(page, label.x + label.width / 2, label.y + label.height / 2);
    await page.mouse.click(labelPoint.x, labelPoint.y);
    const styles = page.locator("div.selected-shape-actions");
    await expect(styles).toBeVisible();
    await styles.locator('[data-testid="font-family-normal"]').click();
    await styles.locator('label:has([data-testid="fontSize-large"])').click();
    await styles.locator('label:has([data-testid="align-left"])').click();
    await settle(page);

    label = (await scene(page)).find((element) => element.type === "text" && element.text === "Styled lot");
    expect(label.fontFamily).toBe(6);
    expect(label.fontSize).toBe(28);
    expect(label.textAlign).toBe("left");

    // a table update rebuilds every cell; the label style has to travel with it
    await clickCell(page, geometry.left + 30, geometry.top + 20);
    await panel.getByRole("button", { name: /อัปเดตหัวตาราง/ }).click();
    await waitSaved(page);
    label = (await scene(page)).find((element) => element.type === "text" && element.text === "Styled lot");
    expect(label.fontFamily).toBe(6);
    expect(label.fontSize).toBe(28);
    expect(label.textAlign).toBe("left");

    // then add a row at the bottom edge and widen the table
    await hoverGridEdge(page, "bottom", await tableGeometry(page, grid));
    await page.locator('.grid-add-btn[aria-label="แทรกแถวหรือคอลัมน์ตรงเส้นนี้"]').click();
    await waitScene(
      page,
      (elements) => elements.some((element) => !element.isDeleted && element.customData?.grid === grid && element.customData.r === 4),
      "row inserted",
    );
    label = (await scene(page)).find((element) => element.type === "text" && element.text === "Styled lot");
    expect(label.fontFamily).toBe(6);
    expect(label.fontSize).toBe(28);
    expect(label.textAlign).toBe("left");
    const grown = await tableGeometry(page, grid);
    const body = (await scene(page)).find(
      (element) => !element.isDeleted && element.type === "rectangle" && element.customData?.grid === grid && element.customData.r === 1 && element.customData.c === 0,
    );
    const edge = await hoverGridEdge(page, "right", grown, body.y + body.height / 2);
    await page.mouse.move(edge.x, edge.y);
    await page.mouse.down();
    await page.mouse.move(edge.x + 70, edge.y, { steps: 10 });
    await page.mouse.up();
    await waitSaved(page);

    label = (await scene(page)).find((element) => element.type === "text" && element.text === "Styled lot");
    expect(label).toBeTruthy();
    expect(label.fontFamily).toBe(6);
    expect(label.fontSize).toBe(28);
    expect(label.textAlign).toBe("left");
  });
});
