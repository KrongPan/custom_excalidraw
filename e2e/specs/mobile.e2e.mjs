import assert from "node:assert/strict";
import { api, cardByTitle, el, openBoard, openCatalog, runtime, waitGone, waitUntil } from "../support/ui.mjs";

const info = runtime();

async function noHorizontalOverflow() {
  const metrics = await browser.execute(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
    body: document.body.scrollWidth,
  }));
  assert.ok(metrics.scroll <= metrics.client + 1, `page scrolls sideways: ${JSON.stringify(metrics)}`);
}

describe("@mobile catalogue and editor", () => {
  it("opens the room drawer, closes it with the scrim and never scrolls sideways", async () => {
    await openCatalog({ room: info.room.id });
    await noHorizontalOverflow();
    const toggle = await el("#side-toggle");
    await toggle.click();
    await waitUntil(async () => (await browser.execute(() => document.body.dataset.drawer)) === "open", "drawer did not open");
    assert.ok(await (await el("#sidebar")).isDisplayed());
    await (await el("#side-scrim")).click();
    await waitUntil(async () => (await browser.execute(() => document.body.dataset.drawer || "")) !== "open", "drawer did not close");
    await noHorizontalOverflow();
  });

  it("keeps the board cards and the new-board link reachable at 375px", async () => {
    await openCatalog({ room: info.room.id });
    const card = await cardByTitle("Sprint 42");
    assert.ok(card, "seeded card missing on mobile");
    assert.ok(await (await el("#new-board")).isDisplayed());
    await noHorizontalOverflow();
  });

  it("loads a board in the narrow viewport with a usable canvas and toolbar", async () => {
    await openBoard(info.boards[0].id);
    assert.ok(await (await el(".excalidraw__canvas.interactive")).isDisplayed());
    const box = await (await el(".excalidraw__canvas.interactive")).getSize();
    assert.ok(box.width > 200 && box.height > 300, `canvas too small: ${JSON.stringify(box)}`);
    await noHorizontalOverflow();
  });

  it("creates a board from the mobile catalogue and opens it", async () => {
    await openCatalog({ room: info.room.id });
    await (await el("#new-board")).click();
    await waitUntil(async () => /\/b\/[A-Za-z0-9_-]+$/.test(await browser.getUrl()), "new board did not open");
    await el(".excalidraw");
    const id = new URL(await browser.getUrl()).pathname.split("/").pop();
    const meta = await (await api().request(`/api/boards/${id}/meta`)).json();
    assert.equal(meta.roomId, info.room.id);
  });
});
