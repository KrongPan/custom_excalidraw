import assert from "node:assert/strict";
import { goto, el, api } from "../support/ui.mjs";

describe("smoke", () => {
  it("loads the catalogue as alice through the identity proxy", async () => {
    const rooms = await api("alice").rooms();
    assert.ok(rooms.length > 0);
    await goto("alice");
    await el("#boards");
    assert.match(await (await $("body")).getText(), /Boards|กระดาน/);
  });
});
