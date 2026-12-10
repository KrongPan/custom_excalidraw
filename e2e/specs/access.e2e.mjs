import assert from "node:assert/strict";
import { api, cardByTitle, el, goto, openBoard, openCatalog, runtime, waitUntil } from "../support/ui.mjs";

const info = runtime();

describe("@desktop access and security", () => {
  it("does not offer delete controls to a plain member", async () => {
    await openCatalog({ who: "bob", room: info.room.id });
    const card = await cardByTitle("Sprint 42");
    assert.ok(card, "bob cannot see the shared room's board");
    assert.equal(await (await card.$("button.danger.del")).isExisting(), false, "bob was offered a delete button");
    assert.equal((await api("bob").request(`/api/boards/${info.boards[0].id}`, { method: "DELETE" })).status, 404);
  });

  it("refuses a board in a room the caller is not a member of", async () => {
    const studioBoard = info.boards.find((board) => board.roomId === info.studio.id);
    assert.ok(studioBoard, "studio seed missing");
    await goto("bob", `/b/${studioBoard.id}`);
    await el(".fatal");
    assert.ok((await (await el(".fatal")).getText()).length > 0);
    assert.equal((await api("bob").request(`/api/boards/${studioBoard.id}`)).status, 404);
  });

  it("shows a clear error for a board that does not exist", async () => {
    await goto("alice", "/b/board-does-not-exist-e2e");
    await el(".fatal");
    assert.ok((await (await el(".fatal")).getText()).length > 0);
    assert.equal((await api().request("/api/boards/board-does-not-exist-e2e")).status, 404);
    assert.equal((await api().request("/api/boards/..%2Fserver.mjs")).status, 404);
  });

  it("reports health and the running commit", async () => {
    const response = await api().request("/api/health");
    assert.equal(response.status, 200);
    const health = await response.json();
    assert.equal(health.ok, true);
    assert.ok(typeof health.commit === "string" && health.commit.length > 0, "health commit missing");
    await waitUntil(async () => (await api().request("/api/health")).status === 200, "health endpoint flapped");
  });

  it("lets the owner delete a board but not a member", async () => {
    const board = await api().createBoard({ name: "delete-permission", roomId: info.room.id });
    assert.equal((await api("bob").request(`/api/boards/${board.id}`, { method: "DELETE" })).status, 403);
    assert.equal((await api().request(`/api/boards/${board.id}`, { method: "DELETE" })).status, 200);
    assert.equal((await api().request(`/api/boards/${board.id}`)).status, 404);
  });
});
