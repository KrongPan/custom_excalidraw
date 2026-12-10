import { test, expect } from "../helpers/fixtures.mjs";
import { drawShape, openBoard, scene, waitSaved, waitScene } from "../helpers/ui.mjs";

const unique = (prefix) => `${prefix} ${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

test.describe("live sync", () => {
  test("shows edits from a second signed-in user without a reload", async ({ alicePage, bobPage, api, runtime }) => {
    const board = await api.createBoard({ name: unique("live"), roomId: runtime.room.id });
    await openBoard(alicePage, board.id);
    await openBoard(bobPage, board.id);

    await drawShape(alicePage, "o", { x: 760, y: 340, width: 140, height: 110 });
    await waitSaved(alicePage);
    await waitScene(bobPage, (elements) => elements.some((element) => element.type === "ellipse"), "bob never saw alice's ellipse", 20_000);

    await drawShape(bobPage, "r", { x: 420, y: 360, width: 160, height: 100 });
    await waitSaved(bobPage);
    await waitScene(alicePage, (elements) => elements.some((element) => element.type === "rectangle"), "alice never saw bob's rectangle", 20_000);

    const types = (await scene(alicePage)).map((element) => element.type);
    expect(types).toContain("ellipse");
    expect(types).toContain("rectangle");
  });

  test("keeps both users' elements when the same board is saved twice", async ({ alicePage, bobPage, api, runtime }) => {
    const board = await api.createBoard({ name: unique("live-merge"), roomId: runtime.room.id });
    await openBoard(alicePage, board.id);
    await openBoard(bobPage, board.id);

    await drawShape(alicePage, "d", { x: 760, y: 300, width: 120, height: 120 });
    await waitSaved(alicePage);
    await waitScene(bobPage, (elements) => elements.some((element) => element.type === "diamond"), "bob never saw the diamond");

    await drawShape(bobPage, "r", { x: 440, y: 320, width: 150, height: 110 });
    await waitSaved(bobPage);
    await waitScene(
      alicePage,
      (elements) => elements.some((element) => element.type === "diamond") && elements.some((element) => element.type === "rectangle"),
      "the two edits did not converge",
      20_000,
    );
    await waitSaved(alicePage);

    const saved = await api.board(board.id);
    const elements = saved.elements || [];
    expect(elements.some((element) => element.type === "diamond")).toBe(true);
    expect(elements.some((element) => element.type === "rectangle")).toBe(true);
  });
});
