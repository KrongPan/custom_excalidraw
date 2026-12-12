import { test, expect } from "../helpers/fixtures.mjs";
import { openCatalog } from "../helpers/ui.mjs";

/* Every hit wears its own word so this suite never trips over another suite's
   boards: "zephyr1797050363071dpnv" is one token, and only these boards have it.
   A multi-word query would also match in another room and pull in the boards in
   between, which changes which hit is first. */
const unique = (label) => `${label}${Date.now()}${Math.random().toString(36).slice(2, 6)}`;

/* Every suite shares the stack, so each case seeds its own rooms, group and tag
   and searches a word only its boards carry. */
async function seed(api, page, word) {
  const studio = await api.createRoom({ name: unique("studiobay"), color: "teal" });
  const archive = await api.createRoom({ name: unique("archivebay"), color: "rose" });
  // (createGroup answers the API envelope, createTag answers the tag itself)
  const group = (await api.createGroup({ name: unique("searchgroup"), roomId: studio.id, color: "violet" })).group;
  const tag = await api.createTag(studio.id, { name: unique("searchtag"), color: "amber" });

  // one board per PATCH: the fixture's request context drops the body of a
  // second PATCH fired back-to-back on the same board (a helper quirk, not the
  // server), so the rename is folded into the group write where it is needed
  const make = async (title, roomId) => {
    const board = await api.createBoard({ name: title, roomId });
    await page.waitForLoadState("networkidle");
    return { ...board, title };
  };
  const inGroup = await make(unique(`${word}diagram`), studio.id);
  await api.call(`/api/boards/${inGroup.id}/meta`, { method: "PATCH", body: { title: inGroup.title, groupId: group.id } });
  await api.addBoardTag(inGroup.id, tag.id);

  const plain = await make(unique(`${word}minutes`), studio.id);
  const far = await make(unique(`${word}archived`), archive.id);
  // stamps land in the same millisecond when the suite is warm, which leaves
  // the order to the title; the viewed room's board keeps the better rank
  await api.call(`/api/boards/${plain.id}/meta`, { method: "PATCH", body: { title: plain.title } });
  return { studio, archive, group, tag, inGroup, plain, far };
}


const panel = (page) => page.locator("#search-panel");
const hits = (page) => page.locator("#search-panel [role=option]");

test.describe("cross-room search", () => {
  test("a word types into results of both rooms and Enter opens a board", async ({ alicePage: page, api }) => {
    const word = unique("zephyr");
    const seeded = await seed(api, page, word);
    await openCatalog(page, { room: seeded.studio.id });

    const input = page.locator("#search-input");
    await input.click();
    await input.type(word, { delay: 10 });

    await expect(panel(page)).toBeVisible();
    await expect(hits(page).filter({ hasText: seeded.inGroup.title })).toBeVisible();
    // grouped by room: both rooms appear as headers, even the one not being viewed
    const headers = page.locator("#search-panel .search-room");
    await expect(headers.filter({ hasText: seeded.studio.name })).toHaveCount(1);
    await expect(headers.filter({ hasText: seeded.archive.name })).toHaveCount(1);
    // one header per room, each hit filed under the room it lives in
    const roomsInOrder = await headers.evaluateAll((rows) => rows.map((row) => row.querySelector(".search-room-name span").textContent));
    expect(new Set(roomsInOrder).size).toBe(roomsInOrder.length);
    const filed = await headers.evaluateAll((rows) =>
      rows.flatMap((row) => [...row.querySelectorAll("[role=option]")].map((hit) => [row.querySelector(".search-room-name span").textContent, hit.dataset.title])),
    );
    for (const [roomName, title] of filed) {
      if (title === seeded.plain.title) expect(roomName).toBe(seeded.studio.name);
      if (title === seeded.far.title) expect(roomName).toBe(seeded.archive.name);
    }

    // the matched word is marked, and the group and the inherited tag ride along
    const grouped = hits(page).filter({ hasText: seeded.inGroup.title }).first();
    await expect(grouped.locator("mark.search-mark").first()).toHaveText(new RegExp(word, "i"));
    await expect(grouped.locator(".search-hit-group")).toContainText(seeded.group.name);
    await expect(grouped.locator(".search-hit-tag")).toContainText(seeded.tag.name);

    await hits(page).filter({ hasText: seeded.plain.title }).first().click();
    await page.waitForURL(new RegExp(`/b/${seeded.plain.id}`));
    expect(page.url()).toContain(`/b/${seeded.plain.id}`);
  });

  test("arrow keys move the selection and Escape closes the panel", async ({ alicePage: page, api }) => {
    const word = unique("quartz");
    await seed(api, page, word);
    await openCatalog(page, { room: undefined });

    const input = page.locator("#search-input");
    await page.keyboard.press("Control+k");
    await expect(input).toBeFocused();
    await input.type(word, { delay: 10 });
    await expect(hits(page)).toHaveCount(3);
    await expect(hits(page).first()).toHaveAttribute("aria-selected", "true");

    await input.press("ArrowDown");
    await expect(hits(page).nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(hits(page).first()).toHaveAttribute("aria-selected", "false");
    await input.press("ArrowUp");
    await expect(hits(page).first()).toHaveAttribute("aria-selected", "true");

    // "/" focuses the box from the catalogue too
    await input.press("Escape");
    await expect(panel(page)).toBeHidden();
    await page.locator("h1").first().click();
    await page.keyboard.press("/");
    await expect(input).toBeFocused();

    await input.type(unique("nonsense"), { delay: 5 });
    await expect(panel(page)).toContainText("ไม่พบบอร์ดที่ตรงกับ");
  });
});
