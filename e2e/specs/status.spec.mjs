import { test, expect } from "../helpers/fixtures.mjs";
import { boardCard, openCatalog, openBoardMenu, trackStatusWrites } from "../helpers/ui.mjs";

const unique = (label) => `${label} ${Date.now()} ${Math.random().toString(36).slice(2, 6)}`;

async function roomWith(api, label, { boards = 1 } = {}) {
  const room = await api.createRoom({ name: unique(label), color: "teal" });
  const statuses = await api.statuses(room.id);
  const byName = Object.fromEntries(statuses.statuses.map((status) => [status.name, status]));
  const made = [];
  for (let index = 0; index < boards; index += 1) {
    const board = await api.createBoard({ name: unique(`${label} board`), roomId: room.id });
    await api.renameBoard(board.id, `${label} board ${index + 1}`);
    made.push({ ...board, title: `${label} board ${index + 1}` });
  }
  return { room, statuses, byName, defaultStatusId: statuses.defaultStatusId, boards: made };
}

const statusSection = (page, id) => page.locator(`section.board-section[data-section-kind="status"][data-status="${id}"]`);
const metaOf = async (api, id) => (await api.call(`/api/boards/${id}/meta`)).data;

test.describe("status view", () => {
  test("a card dragged into another status column changes its status", async ({ alicePage: page, api }) => {
    const seeded = await roomWith(api, "Drag status", { boards: 2 });
    const target = seeded.byName.Done;
    await openCatalog(page, { room: seeded.room.id });
    await expect(statusSection(page, target.id)).toBeVisible();
    const card = boardCard(page, seeded.boards[0].title);
    await expect(card).toHaveAttribute("draggable", "true");
    expect((await metaOf(api, seeded.boards[0].id)).statusId).toBe(seeded.defaultStatusId);

    await card.dragTo(statusSection(page, target.id).locator(".sect-head"));
    await expect
      .poll(async () => (await metaOf(api, seeded.boards[0].id)).statusId, { timeout: 10_000 })
      .toBe(target.id);
    await expect(statusSection(page, target.id).locator(`.card[data-slug="${seeded.boards[0].id}"]`)).toBeVisible();
    // the keyboard/touch way into the same move stays available in this view
    const menu = await openBoardMenu(page, seeded.boards[0].title);
    await expect(menu.locator('[data-action="open-status"]')).toBeVisible();
    await page.keyboard.press("Escape");
  });

  test("a card dropped near the bottom of an empty Kanban column still moves", async ({ alicePage: page, api }) => {
    const seeded = await roomWith(api, "Tall drop", { boards: 1 });
    // make Done empty so the only landing area is the empty space below the header
    const target = seeded.byName.Done;
    await openCatalog(page, { room: seeded.room.id });
    await page.locator('.view-btn[data-view="kanban"]').click();
    await expect(page.locator('body[data-view="kanban"]')).toBeVisible();
    const column = statusSection(page, target.id);
    await expect(column).toBeVisible();
    const box = await column.boundingBox();
    expect(box.height).toBeGreaterThan(300);
    // 80% of the viewport: far below the last card (there is none) and inside the column
    const viewport = page.viewportSize();
    const dropY = Math.min(box.height - 12, Math.max(12, viewport.height * 0.8 - box.y));
    const card = boardCard(page, seeded.boards[0].title);
    await card.dragTo(column, { targetPosition: { x: Math.round(box.width / 2), y: Math.round(dropY) } });
    await expect
      .poll(async () => (await metaOf(api, seeded.boards[0].id)).statusId, { timeout: 10_000 })
      .toBe(target.id);
  });

  test("Kanban columns share one height, reach the viewport bottom, and their whole body is the grid", async ({ alicePage: page, api }) => {
    // the one board sits in ToDo, so the two empty columns must still stand as
    // tall as the filled one and stay a full drop zone
    const seeded = await roomWith(api, "Column size", { boards: 1 });
    await openCatalog(page, { room: seeded.room.id });
    await page.locator('.view-btn[data-view="kanban"]').click();
    await expect(page.locator('body[data-view="kanban"]')).toBeVisible();
    // a fold remembered from the card view must not empty a column
    const column = statusSection(page, seeded.byName.Done.id);
    await expect(column).toBeVisible();
    // empty: the seed lands new boards in the room's default (InProgress)
    const heights = await page.evaluate(() => {
      const strip = [...document.querySelectorAll('.board-section[data-section-kind="status"]')];
      return strip.map((section) => {
        const box = section.getBoundingClientRect();
        const grid = section.querySelector(".grid").getBoundingClientRect();
        const head = section.querySelector(".sect-head").getBoundingClientRect();
        return { height: Math.round(box.height), top: Math.round(box.top), bottom: Math.round(box.bottom), width: Math.round(box.width), grid: Math.round(grid.height), head: Math.round(head.height), collapsed: section.dataset.collapsed };
      });
    });
    expect(heights).toHaveLength(3);
    const [first, ...rest] = heights;
    for (const one of rest) expect(Math.abs(one.height - first.height)).toBeLessThanOrEqual(1);
    expect(first.height).toBeGreaterThanOrEqual(360);
    // the column reaches the bottom of the viewport (a taller page scrolls to it)
    expect(first.bottom).toBeGreaterThanOrEqual(page.viewportSize().height - 40);
    for (const one of heights) {
      expect(one.collapsed).toBe("0");
      // the grid is the rest of the column below the header: no dead strip below it
      expect(one.head + one.grid).toBeGreaterThanOrEqual(one.height - 2);
    }
    // a drop near the bottom of the empty column lands in it. A column's box
    // reaches below the fold once the strip scrolls, so aim at a point inside
    // the viewport that is still well below the header
    const box = await column.boundingBox();
    const dropY = Math.min(Math.round(page.viewportSize().height * 0.8), Math.round(box.height - 20)) - Math.round(box.y);
    expect(await page.evaluate(([x, y]) => {
      const hit = document.elementFromPoint(x, y);
      return Boolean(hit && hit.closest('section.board-section[data-section-kind="status"]'));
    }, [Math.round(box.x + box.width / 2), Math.round(box.y + dropY)])).toBe(true);
    const target = seeded.byName.Done.id;
    await boardCard(page, seeded.boards[0].title).dragTo(column, {
      targetPosition: { x: Math.round(box.width / 2), y: dropY },
    });
    await expect.poll(async () => (await metaOf(api, seeded.boards[0].id)).statusId, { timeout: 10_000 }).toBe(target);
  });

  test("a fold kept from the card view does not hide a Kanban column's cards", async ({ alicePage: page, api }) => {
    const seeded = await roomWith(api, "Fold to kanban", { boards: 2 });
    await openCatalog(page, { room: seeded.room.id });
    const filled = statusSection(page, seeded.statuses.defaultStatusId);
    await filled.locator(".sect-toggle").click();
    await expect(filled).toHaveAttribute("data-collapsed", "1");
    await page.locator('.view-btn[data-view="kanban"]').click();
    await expect(page.locator('body[data-view="kanban"]')).toBeVisible();
    const column = statusSection(page, seeded.statuses.defaultStatusId);
    await expect(column).toHaveAttribute("data-collapsed", "0");
    await expect(column.locator(".card")).toHaveCount(2);
  });

  test("a status added and renamed in the manager is still there after a reload", async ({ alicePage: page, api }) => {
    const seeded = await roomWith(api, "Manage status", { boards: 1 });
    await openCatalog(page, { room: seeded.room.id });
    const name = unique("ส่งตรวจ");
    const renamed = unique("กำลังตรวจ");
    await page.locator("#status-manage").click();
    await expect(page.locator("#status-modal")).toBeVisible();
    await page.locator("#status-name-input").fill(name);
    await page.locator("#status-create").click();
    await expect(page.locator("#status-list .status-row-item").filter({ hasText: name })).toBeVisible();
    const added = (await api.statuses(seeded.room.id)).statuses.find((status) => status.name === name);
    expect(added).toBeTruthy();
    const row = page.locator(`#status-list .status-row-item[data-status-id="${added.id}"]`);
    await row.locator('[data-status-act="edit"]').click();
    await row.locator(".tag-row-name").fill(renamed);
    await row.locator('[data-status-act="save"]').click();
    await expect(row).toContainText(renamed);
    await expect
      .poll(async () => (await api.statuses(seeded.room.id)).statuses.find((status) => status.id === added.id)?.name)
      .toBe(renamed);
    await page.locator("#status-close").click();
    await page.reload();
    await expect(page.locator("#boards")).toBeVisible();
    const section = statusSection(page, added.id);
    await expect(section).toBeVisible();
    await expect(section.locator(".sect-head")).toContainText(renamed);
  });

  test("a folded status column is still folded after a reload", async ({ alicePage: page, api }) => {
    const seeded = await roomWith(api, "Fold persists", { boards: 2 });
    await openCatalog(page, { room: seeded.room.id });
    const section = statusSection(page, seeded.defaultStatusId);
    await section.locator(".sect-toggle").click();
    await expect(section).toHaveAttribute("data-collapsed", "1");
    await page.reload();
    await expect(page.locator("#boards")).toBeVisible();
    const after = statusSection(page, seeded.defaultStatusId);
    await expect(after).toBeVisible();
    await expect(after).toHaveAttribute("data-collapsed", "1");
  });

  test("the Tag view is static: no drag and no move-by-status menu", async ({ alicePage: page, api }) => {
    const seeded = await roomWith(api, "Tag static", { boards: 1 });
    const board = seeded.boards[0];
    const before = (await metaOf(api, board.id)).statusId;
    await api.createTag(seeded.room.id, { name: unique("tag") });
    await openCatalog(page, { room: seeded.room.id });
    await page.locator('[data-groupby="tag"]').click();
    await expect(page.locator('[data-groupby="tag"]')).toHaveAttribute("aria-checked", "true");
    const card = boardCard(page, board.title);
    await expect(card).toHaveAttribute("draggable", "false");
    const columns = page.locator('section.board-section[data-section-kind="tag"]');
    expect(await columns.count()).toBeGreaterThan(0);
    // dragging at a column sends no status write at all
    const writes = trackStatusWrites(page);
    await card.dragTo(columns.first().locator(".sect-head"), { timeout: 5_000 }).catch(() => {});
    expect(writes.writes).toHaveLength(0);
    writes.stop();
    expect((await metaOf(api, board.id)).statusId).toBe(before);
    // the same holds on a phone: Tag frames are static there too
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator("#filterbar")).toBeVisible();
    await expect(card).toHaveAttribute("draggable", "false");
    expect(await page.locator('section.board-section[data-section-kind="tag"] [draggable="true"]').count()).toBe(0);
    // the Tag view is static: the card menu does not carry a status move either
    const menu = await openBoardMenu(page, board.title);
    await expect(menu.locator('[data-action="open-status"]')).toHaveCount(0);
    await expect(menu.locator('[data-action="commit-status"]')).toHaveCount(0);
    await page.keyboard.press("Escape");
  });

  test("folding the filter bar keeps its toggle and the header type switch in reach", async ({ alicePage: page, api }) => {
    const seeded = await roomWith(api, "Fold", { boards: 2 });
    await openCatalog(page, { room: seeded.room.id });
    const toggle = page.locator("#bar-toggle");
    const kindSwitch = page.locator("#type-filter");
    // the type choice is the header's segmented control; the bar never repeats it
    await expect(page.locator(".bar-row.bar-type")).toHaveCount(0);
    await expect(kindSwitch).toBeVisible();
    // the switch still filters; these two boards are Excalidraw
    await kindSwitch.locator('[data-type="drawdb"]').click();
    await expect(kindSwitch.locator('[data-type="drawdb"]')).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("article.card:visible")).toHaveCount(0);
    await kindSwitch.locator('[data-type="all"]').click();
    await expect(page.locator("article.card:visible")).toHaveCount(2);
    // the fold button paints a chevron, not an empty square
    await expect(toggle.locator("svg")).toBeVisible();
    await toggle.click();
    await expect(page.locator("html")).toHaveAttribute("data-bar", "folded");
    // the bar is out of the way…
    await expect(page.locator("#filterbar")).toBeHidden();
    // …but the toggle that reopens it and the type switch are not
    const box = await toggle.boundingBox();
    expect(box).not.toBeNull();
    expect(box.width).toBeGreaterThan(0);
    expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize().height);
    await expect(kindSwitch).toBeVisible();
    await toggle.click();
    await expect(page.locator("html")).toHaveAttribute("data-bar", "open");
    await expect(page.locator("#filterbar")).toBeVisible();
  });

  test("the filter bar never squeezes a chip narrower than its text", async ({ alicePage: page, api }) => {
    const seeded = await roomWith(api, "Clips", { boards: 3 });
    await openCatalog(page, { room: seeded.room.id });
    const measure = () =>
      page.evaluate(() => {
        const out = [];
        const groups = [
          ["#filterbar", ".bar-label, .chip, .viewby-btn, .bar-ghost, .bar-ghost .ghost-label"],
          ["#type-filter", ".type-btn"],
        ];
        for (const [label, selector] of groups) {
          const root = document.querySelector(label);
          if (!root) continue;
          for (const el of root.querySelectorAll(selector)) {
            const style = getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden" || el.hidden) continue;
            const box = el.getBoundingClientRect();
            if (box.width === 0) continue;
            if (el.scrollWidth > el.clientWidth + 1) {
              out.push(`${label}: "${el.textContent.trim()}" wants ${el.scrollWidth}px in ${el.clientWidth}px`);
            }
          }
        }
        // a row's label and its content sit on one line, not stacked in a column
        for (const row of document.querySelectorAll("#filterbar .bar-row")) {
          if (row.hidden) continue;
          const labelBox = row.querySelector(".bar-label")?.getBoundingClientRect();
          const contentBox = row.querySelector(".bar-content")?.getBoundingClientRect();
          if (labelBox && contentBox && Math.abs(labelBox.top + labelBox.height / 2 - (contentBox.top + contentBox.height / 2)) > 12) {
            out.push(`#filterbar: "${row.textContent.trim()}" is stacked`);
          }
        }
        return out;
      });

    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(150);
      expect(await measure(), `clipped filter chips at ${viewport.width}px`).toEqual([]);
    }
  });

  test("the status manager deletes into the preselected default and disables the last delete", async ({ alicePage: page, api }) => {
    const seeded = await roomWith(api, "Manager", { boards: 1 });
    const review = await api.createStatus(seeded.room.id, { name: unique("Review"), color: "rose" });
    await api.setBoardStatus(seeded.boards[0].id, review.id);
    await openCatalog(page, { room: seeded.room.id });
    await page.locator("#status-manage").click();
    await expect(page.locator("#status-modal")).toBeVisible();
    const row = page.locator(`.status-row-item[data-status-id="${review.id}"]`);
    await expect(row).toContainText(review.name);
    await row.locator('[data-status-act="del"]').click();
    await expect(page.locator("#status-del-modal")).toBeVisible();
    // the room default (InProgress) is already picked, so confirm is one click
    await expect(page.locator("#status-del-target")).toHaveValue(seeded.defaultStatusId);
    await page.locator("#status-del-confirm").click();
    await expect(page.locator("#status-del-modal")).toBeHidden();
    await expect
      .poll(async () => (await metaOf(api, seeded.boards[0].id)).statusId)
      .toBe(seeded.defaultStatusId);

    // leave one status: its delete button is disabled before the server 409 can happen
    for (const status of seeded.statuses.statuses.filter((one) => one.id !== seeded.defaultStatusId)) {
      await api.deleteStatus(seeded.room.id, status.id, seeded.defaultStatusId);
    }
    await openCatalog(page, { room: seeded.room.id });
    await page.locator("#status-manage").click();
    const lastRow = page.locator(`.status-row-item[data-status-id="${seeded.defaultStatusId}"]`);
    await expect(lastRow).toHaveCount(1);
    await expect(lastRow.locator('[data-status-act="del"]')).toBeDisabled();
  });

  test("the status manager keeps its labels and rows inside the dialog", async ({ alicePage: page, api }) => {
    const seeded = await roomWith(api, "Manager fit", { boards: 3 });
    await api.createStatus(seeded.room.id, { name: unique("Waiting client"), color: "rose" });

    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await openCatalog(page, { room: seeded.room.id });
      await page.locator("#status-manage").click();
      await expect(page.locator("#status-modal")).toBeVisible();
      await page.waitForTimeout(120);

      const layout = await page.evaluate(() => {
        const out = [];
        const modal = document.querySelector("#status-modal .modal-card").getBoundingClientRect();
        const list = document.querySelector("#status-list");
        const listBox = list.getBoundingClientRect();
        if (modal.left < -1 || modal.right > window.innerWidth + 1) out.push(`dialog at ${modal.left}..${modal.right}`);
        const hint = document.getElementById("status-modal-sub");
        if (getComputedStyle(hint).textAlign !== "left") out.push("hint is not left aligned");
        if (hint.scrollWidth > hint.clientWidth + 1) out.push("hint overflows");
        for (const row of document.querySelectorAll(".status-row-item")) {
          const rowBox = row.getBoundingClientRect();
          if (rowBox.right > listBox.right + 1 || rowBox.left < listBox.left - 1) out.push(`row outside list: ${row.textContent.trim()}`);
          for (const button of row.querySelectorAll("button")) {
            if (button.scrollWidth > button.clientWidth + 1) out.push(`button clipped: ${button.textContent.trim() || button.getAttribute("aria-label")}`);
          }
        }
        return out;
      });
      expect(layout, `manager overflow at ${viewport.width}px`).toEqual([]);

      // the inline editor uses the same word buttons; they must not clip either
      await page.locator('.status-row-item [data-status-act="edit"]').first().click();
      const editLayout = await page.evaluate(() => {
        const out = [];
        const list = document.getElementById("status-list").getBoundingClientRect();
        const row = document.querySelector(".status-row-item [data-status-act=save]")?.closest(".status-row-item");
        if (!row) return ["editor did not open"];
        const rowBox = row.getBoundingClientRect();
        if (rowBox.right > list.right + 1 || rowBox.left < list.left - 1) out.push("editor row outside list");
        for (const button of row.querySelectorAll("button")) {
          if (button.scrollWidth > button.clientWidth + 1) out.push(`editor button clipped: ${button.textContent.trim()}`);
        }
        const save = row.querySelector("[data-status-act=save]")?.getBoundingClientRect();
        const cancel = row.querySelector("[data-status-act=cancel]")?.getBoundingClientRect();
        if (save && cancel && Math.abs(save.top - cancel.top) > 1) out.push("save and cancel sit on different rows");
        return out;
      });
      expect(editLayout, `manager editor overflow at ${viewport.width}px`).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(page.locator("#status-modal")).toBeHidden();
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test("Escape closes the status manager and its delete dialog", async ({ alicePage: page, api }) => {
    const seeded = await roomWith(api, "Escape", { boards: 2 });
    await openCatalog(page, { room: seeded.room.id });
    await page.locator("#status-manage").click();
    const manager = page.locator("#status-modal");
    await expect(manager).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(manager).toBeHidden();
    await expect(page.locator("#status-manage")).toBeFocused();

    // the delete dialog is the modal above the manager, so it closes first
    await page.locator("#status-manage").click();
    const doomed = seeded.statuses.statuses.find((one) => one.id !== seeded.defaultStatusId);
    await page.locator(`.status-row-item[data-status-id="${doomed.id}"] [data-status-act="del"]`).click();
    const confirm = page.locator("#status-del-modal");
    await expect(confirm).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(confirm).toBeHidden();
    await expect(manager).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(manager).toBeHidden();
    // nothing was deleted
    await expect
      .poll(async () => (await api.statuses(seeded.room.id)).statuses.some((one) => one.id === doomed.id))
      .toBe(true);
  });
});

test.describe("the room rail", () => {
  test("keeps one width across views and snaps back from the phone drawer", async ({ alicePage: page, api }) => {
    const seeded = await roomWith(api, "Rail width", { boards: 6 });
    await api.createTag(seeded.room.id, { name: unique("rail tag") });
    await openCatalog(page, { room: seeded.room.id });

    const rail = page.locator("#sidebar");
    const width = () => rail.evaluate((node) => Math.round(node.getBoundingClientRect().width));
    const watchWidthTransitions = () =>
      rail.evaluate((node) => {
        window.__railWidthTransitions = [];
        node.addEventListener("transitionrun", (event) => {
          if (event.propertyName === "width") window.__railWidthTransitions.push(getComputedStyle(node).width);
        });
      });
    const widthTransitions = () => page.evaluate(() => window.__railWidthTransitions || []);

    expect(await width()).toBe(240);
    await watchWidthTransitions();
    await page.locator('[data-groupby="tag"]').click();
    await expect(page.locator('[data-groupby="tag"]')).toHaveAttribute("aria-checked", "true");
    await page.waitForTimeout(260);
    expect(await width()).toBe(240);
    expect(await widthTransitions()).toEqual([]);

    // crossing the drawer breakpoint and coming back must not make the rail
    // animate through the drawer width: a capture in that window showed 257px
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(80);
    expect(await width()).toBe(264);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(80);
    expect(await width()).toBe(240);
    expect(await widthTransitions()).toEqual([]);
  });

  test("stays at the top while the catalogue scrolls, expanded and collapsed", async ({ alicePage: page, api }) => {
    const seeded = await roomWith(api, "Rail", { boards: 24 });
    await openCatalog(page, { room: seeded.room.id });
    // make the page tall enough to scroll
    await page.evaluate(() => window.scrollTo(0, 0));
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    expect(height).toBeGreaterThan(page.viewportSize().height * 1.5);
    await page.evaluate(() => window.scrollTo(0, window.innerHeight));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    let box = await page.locator("#sidebar").boundingBox();
    expect(Math.round(box.y)).toBe(0);
    await expect(page.locator("#search-input")).toBeVisible();
    // the search panel still hangs under the field, not at the old scroll origin
    const field = await page.locator("#search-input").boundingBox();
    await page.locator("#search-input").click();
    await page.locator("#search-input").fill(seeded.boards[0].title.slice(0, 12));
    await expect(page.locator("#search-panel")).toBeVisible();
    const panel = await page.locator("#search-panel").boundingBox();
    expect(panel.y).toBeGreaterThanOrEqual(field.y);
    expect(panel.y).toBeLessThan(page.viewportSize().height);
    await page.keyboard.press("Escape");

    await page.locator("#side-collapse").click();
    await expect(page.locator("html")).toHaveAttribute("data-side", "collapsed");
    box = await page.locator("#sidebar").boundingBox();
    expect(Math.round(box.y)).toBe(0);
    await expect(page.locator("#search-input")).toBeVisible();
  });

  test("on a phone the rail is a fixed drawer and the page behind it cannot scroll", async ({ alicePage: page, api }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    const seeded = await roomWith(api, "Drawer", { boards: 18 });
    await openCatalog(page, { room: seeded.room.id });
    await page.evaluate(() => window.scrollTo(0, 200));
    const before = await page.evaluate(() => window.scrollY);
    await page.locator("#side-toggle").click();
    await expect(page.locator("body")).toHaveAttribute("data-drawer", "open");
    const side = page.locator("#sidebar");
    await expect(side).toBeVisible();
    const box = await side.boundingBox();
    expect(Math.round(box.y)).toBe(0);
    expect(await side.evaluate((node) => getComputedStyle(node).position)).toBe("fixed");
    expect(await page.evaluate(() => getComputedStyle(document.body).overflow)).toBe("hidden");
    await page.mouse.move(200, 400);
    await page.mouse.wheel(0, 600);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => window.scrollY)).toBe(before);
  });
});
