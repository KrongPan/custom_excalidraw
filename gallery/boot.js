export function boot(CATALOGUE) {
  // A viewer gets a catalogue without the affordances whose only possible
  // answer is 403. No rooms at all keeps the pre-rooms build behaviour.
  const canWriteHere = !CATALOGUE.rooms.length || Boolean(CATALOGUE.canWrite);
  // room statuses are edited by the same people who may manage the room
  const canEditStatuses = Boolean(CATALOGUE.canEditStatuses);
  const q = document.getElementById("q");
  const boardsEl = document.getElementById("boards");
  const count = document.getElementById("count");
  const empty = document.getElementById("empty");
  const filterwrap = document.getElementById("filterwrap");
  // the filter bar folds from the chevron beside the room title; the saved
  // choice is a room-level preference, like the view and the sort
  const BAR_KEY = "boards-bar";
  const filterbar = document.getElementById("filterbar");
  const statusbar = document.getElementById("statusbar");
  const statusChipsEl = document.getElementById("status-chips");
  const statusManage = document.getElementById("status-manage");
  const tagbar = document.getElementById("tagbar");
  const tagChipsEl = document.getElementById("tag-chips");
  const tagManage = document.getElementById("tag-manage");
  const tagPopover = document.getElementById("tag-popover");
  const groupby = document.getElementById("groupby");
  // the boards' one status is a filter people keep on, so its chip row is
  // always visible; the tag row only when a tag is the thing being shown
  if (statusbar) statusbar.hidden = false;
  const toastEl = document.getElementById("toast");
  const banner = document.getElementById("server-banner");
  const bannerText = banner.querySelector(".banner-text");
  const NO_BOARDS_TEXT = "ยังไม่มีกระดานในเซิร์ฟเวอร์นี้ — กด “+ กระดานใหม่” เพื่อเริ่ม";
  const NO_MATCH_TEXT = "ไม่พบกระดานที่ตรงกับชื่อนี้";
  const NO_STATUS_TEXT = "ไม่มีกระดานในสถานะนี้ — เลือก “ทั้งหมด” หรือย้ายกระดานเข้าสถานะนี้";
  const NO_TAG_TEXT = "ไม่มีกระดานที่ใช้ tag นี้ — เลือก “ทั้งหมด” หรือติด tag ให้กระดานก่อน";
  // the page shows one room, so "empty" is empty here, not empty everywhere
  const ROOM_EMPTY_TEXT = canWriteHere
    ? "ห้องนี้ยังไม่มีกระดาน — กด “+ กระดานใหม่” เพื่อเริ่ม"
    : "ห้องนี้ยังไม่มีกระดาน";
  const SERVER_DOWN_TEXT =
    "เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ — รายการที่เห็นคือชุดที่สร้างไว้ตอน build จึงอาจไม่ใช่ข้อมูลล่าสุด";
  const STALE_LIST_TEXT = "เซิร์ฟเวอร์ไม่ได้ส่งรายการกระดานมา — ยังแสดงชุดที่สร้างไว้แทน";
  const STATUSES_DOWN_TEXT = "โหลดรายการสถานะไม่สำเร็จ — แสดงกระดานทั้งหมดโดยไม่แบ่งสถานะ";
  // a cross-room search that found boards, none of which live in this room
  const NO_SEARCH_RESULT_TEXT = "ไม่มีผลลัพธ์ในห้องนี้ — ผลจากห้องอื่นเปิดได้จากช่องค้นหาด้านบน";

  function showBanner(text) {
    bannerText.textContent = text;
    banner.hidden = false;
  }

  function hideBanner() {
    banner.hidden = true;
  }

  banner.querySelector(".banner-retry").addEventListener("click", () => {
    hideBanner();
    bootBoards();
    loadStatuses();
    loadTags();
  });
  banner.querySelector(".banner-close").addEventListener("click", hideBanner);

  // The page has exactly one empty state. Boot, the search box and the filter
  // chips all funnel through applyFilter, so the text always matches why the
  // grid is empty instead of guessing when the HTML was written.
  function updateEmpty(shown) {
    empty.textContent = !prototypes.size
      ? CATALOGUE.rooms.length
        ? ROOM_EMPTY_TEXT
        : NO_BOARDS_TEXT
      : q.value.trim()
        ? NO_MATCH_TEXT
        : searchFilter
          ? NO_SEARCH_RESULT_TEXT
          : activeTag !== "all"
            ? NO_TAG_TEXT
            : NO_STATUS_TEXT;
    empty.hidden = shown.size !== 0;
  }

  // the same glyphs the built page uses, so cards added at runtime look identical
  // the same glyphs the built page uses, so cards added at runtime look identical
  const ICONS = CATALOGUE.icons;
  const COLORS = ["violet", "blue", "teal", "amber", "rose", "slate"];
  // same short months the builder uses, so a card added at runtime reads Thai
  const TH_MONTHS = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
  function thaiDay(ms) {
    const date = new Date(ms);
    return date.getDate() + " " + TH_MONTHS[date.getMonth()];
  }
  function thaiDate(ms) {
    return thaiDay(ms) + " " + new Date(ms).getFullYear();
  }
  const NONE_KEY = "__none__";
  // กรองด้วยชิปสถานะ: "all" = ทุกสถานะ, otherwise a status id
  let activeStatus = "all";
  // ชนิดกระดานไม่ขึ้นกับห้อง: ตัวกรองนี้คงอยู่เมื่อสลับห้อง
  let activeType = "all";
  /* The room's statuses, in their own order (Status rows), and every board's
     one status id. Both are replaced from the API whenever the room changes;
     the first paint seeds them from CATALOGUE.statuses. */
  let statuses = Array.isArray(CATALOGUE.statuses) ? CATALOGUE.statuses.map((status) => ({ ...status })) : [];
  // the room's default status: where new boards land and where a deleted
  // status sends its boards unless the dialog picks another one
  let defaultStatusId = typeof CATALOGUE.defaultStatusId === "string" ? CATALOGUE.defaultStatusId : "";
  // true once /api/rooms/<id>/statuses has answered for this room
  let statusesLoaded = statuses.length > 0;
  let statusesSettled = false;
  // the room the statuses on screen belong to: the markup's room until a
  // switchRoom() swap lands, then the room that was swapped in
  let shownStatusRoom = CATALOGUE.statusRoom || "";
  const boardStatus = new Map();
  /* The room's tag vocabulary and every board's tags. Both are replaced from
     the API whenever the room changes; the first paint seeds them from the
     server-rendered chips. */
  let tags = Array.isArray(CATALOGUE.tags) ? CATALOGUE.tags.map((tag) => ({ ...tag })) : [];
  const boardTags = new Map();
  let tagsLoaded = Array.isArray(CATALOGUE.tags) && CATALOGUE.tags.length > 0;
  let tagsSettled = tagsLoaded;
  let activeTag = "all";
  /* ดูตาม: "status" | "tag", remembered per room in localStorage. A private-mode
     browser still switches; it just forgets on reload. Older pages wrote
     "group" or "none"; both now fall back to สถานะ. */
  const GROUPBY_KEY = "boards-group-by";
  function readGroupBy(roomId) {
    try {
      const raw = window.localStorage.getItem(GROUPBY_KEY + ":" + roomId);
      if (raw === "status" || raw === "tag") return raw;
    } catch (error) {
      /* private mode */
    }
    return "status";
  }
  let groupBy = "status";
  /* The one open tag picker. Like openMenu it survives layout() so a background
     tick cannot close it on the user. */
  let openTagPicker = null;
  /* Drag state: the slug being dragged and the tag frame it came from. */
  let dragState = null;
  let tagDeleteTarget = null;
  let tagBusy = false;
  /* one master card per board, cloned into the section it is filed under. A
     board has at most one status, so exactly one copy is on screen.
     data-slug stays the board identity on every copy. */
  const prototypes = new Map();
  // board slug -> lowercase search haystack, built once per card so typing does
  // not re-lowercase every title on every keystroke
  const searchText = new Map();
  /* The one open card menu, remembered across layout(): a tick rebuilds the
     sections, and the menu must stay open under the pointer for the next tick. */
  let openMenu = null;
  /* The boards a picked cross-room search result may be showing here: a Set of
     slugs while the panel is narrowing the grid, null when it is not. */
  let searchFilter = null;

  /* ซึ่งหัวข้อ (หรือคอลัมน์สถานะ) ที่ผู้ใช้หุบไว้ — จำใน localStorage */
  const COLLAPSE_KEY = "boards-collapsed";
  const collapsed = (() => {
    try {
      const raw = JSON.parse(window.localStorage.getItem(COLLAPSE_KEY) || "[]");
      return new Set(Array.isArray(raw) ? raw.filter((key) => typeof key === "string") : []);
    } catch (error) {
      return new Set();
    }
  })();

  function saveCollapsed() {
    try {
      window.localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...collapsed]));
    } catch (error) {
      /* private mode: ยังหุบ/กางได้ในหน้านี้ */
    }
  }

  function collapsedNow(section) {
    return collapsed.has(section.dataset.frame);
  }

  function applyCollapsed(section) {
    const on = collapsedNow(section);
    section.dataset.collapsed = on ? "1" : "0";
    const toggle = section.querySelector(".sect-toggle");
    if (toggle) {
      toggle.setAttribute("aria-expanded", on ? "false" : "true");
      toggle.title = on ? "กางหัวข้อนี้" : "หุบหัวข้อนี้";
      toggle.setAttribute("aria-label", (on ? "กาง " : "หุบ ") + (section.dataset.name || ""));
    }
  }

  function toggleSection(section) {
    const key = section.dataset.frame;
    if (collapsed.has(key)) collapsed.delete(key);
    else collapsed.add(key);
    saveCollapsed();
    applyCollapsed(section);
    // a collapsed section has no box to measure, so its tiles are packed when
    // it comes back
    syncBento();
  }

  function safeId(id) {
    return window.CSS && CSS.escape ? CSS.escape(String(id)) : String(id).replace(/"/g, '\\"');
  }

  function cards() {
    return [...boardsEl.querySelectorAll(".card")];
  }

  function cardsFor(slug) {
    return [...boardsEl.querySelectorAll('.card[data-slug="' + safeId(slug) + '"]')];
  }

  function cardTitle(slug) {
    const proto = prototypes.get(slug);
    const h2 = proto && proto.querySelector("h2");
    return h2 ? h2.textContent : slug;
  }

  /* ---------------------------------------------------------- status state */
  function statusById(id) {
    for (const status of statuses) if (status.id === id) return status;
    return null;
  }

  /* A board's status id. "" means the id no longer resolves — a status deleted
     elsewhere — and the next read of the statuses repairs it. */
  function statusOf(slug) {
    const raw = boardStatus.get(slug);
    return raw && statusById(raw) ? raw : "";
  }

  function statusNameOf(id) {
    const status = id ? statusById(id) : null;
    return status ? status.name : "";
  }

  function statusCountIn(statusId) {
    let n = 0;
    for (const slug of prototypes.keys()) if (statusOf(slug) === statusId) n += 1;
    return n;
  }

  /* Every board has a status, so the columns are exactly the room's statuses:
     there is no "no status" column to drop into or to clear into. */
  function statusColumns() {
    return [...statuses];
  }

  /* The status frames stand next to each other, in the room's order: the
     statuses a board actually sits in, then one frame per status left empty
     (where a card can be dropped), then a status the filter hides comes back
     in place as soon as a board in it shows. The room's own order wins over
     "filled first" — a status without boards is never filed away from the
     step it belongs to on the board. */
  function statusesInFrameOrder(keys) {
    const used = new Set(keys);
    const filled = statusColumns().filter((column) => used.has(column.id));
    const rest = statusColumns().filter((column) => !used.has(column.id));
    return filled.concat(rest);
  }

  /* ------------------------------------------------------------- tag state */
  function tagById(id) {
    for (const tag of tags) if (tag.id === id) return tag;
    return null;
  }

  function boardTagsOf(slug) {
    return boardTags.get(slug) || [];
  }

  function hasTag(slug, tagId) {
    return boardTagsOf(slug).some((tag) => tag.id === tagId);
  }

  function tagChipNode(tag) {
    const chip = document.createElement("span");
    chip.className = "tag-chip";
    chip.dataset.tagId = tag.id;
    chip.dataset.name = tag.name;
    chip.dataset.color = COLORS.includes(tag.color) ? tag.color : "slate";
    chip.title = tag.name;
    const name = document.createElement("span");
    name.className = "tag-name";
    name.textContent = tag.name;
    chip.appendChild(name);
    return chip;
  }

  function fillTagChips(box, list, limit) {
    box.replaceChildren();
    const shown = limit > 0 ? list.slice(0, limit) : list;
    for (const tag of shown) box.appendChild(tagChipNode(tag));
    const rest = list.length - shown.length;
    if (rest > 0) {
      const more = document.createElement("span");
      more.className = "tag-chip more";
      more.textContent = "+" + rest;
      more.title = list.slice(shown.length).map((tag) => tag.name).join(", ");
      box.appendChild(more);
    }
  }

  function paintTagChips() {
    paintStatusChips();
    for (const box of boardsEl.querySelectorAll(".tag-chips[data-slug]")) {
      fillTagChips(box, boardTagsOf(box.dataset.slug), 3);
    }
  }

  /* The status chip on a card, in slate for a stale/none id. The pill is the
     picker trigger in the catalogue (options.button): a click opens the status
     list in place. Before the statuses load it stays a plain span. */
  function statusChipNode(statusId, options = {}) {
    const status = statusId ? statusById(statusId) : null;
    const chip = document.createElement(options.button ? "button" : "span");
    if (options.button) {
      chip.type = "button";
      chip.className = "status-chip as-button";
    }
    chip.dataset.statusId = status ? status.id : "";
    if (!status) {
      // every board has a status; this is "not loaded yet", kept silent
      chip.className = "status-chip none" + (options.button ? " as-button" : "");
      chip.hidden = true;
      return chip;
    }
    chip.className = "status-chip" + (options.button ? " as-button" : "");
    chip.dataset.name = status.name;
    chip.dataset.color = COLORS.includes(status.color) ? status.color : "slate";
    chip.title = status.name;
    const dot = document.createElement("span");
    dot.className = "status-dot";
    dot.setAttribute("aria-hidden", "true");
    const name = document.createElement("span");
    name.className = "status-name";
    name.textContent = status.name;
    chip.append(dot, name);
    return chip;
  }

  function paintStatusChips() {
    // one painter for the row pill: the trigger where a picker exists, a plain
    // chip anywhere else (see syncMenus, which owns the picker itself)
    for (const card of boardsEl.querySelectorAll(".card[data-slug]")) {
      const slug = card.dataset.slug;
      const id = statusOf(slug);
      card.dataset.status = id;
      card.dataset.statusName = id ? statusNameOf(id) : "";
      const row = card.querySelector(".status-row[data-slug]") || card.querySelector(".status-row");
      if (!row) continue;
      row.dataset.slug = slug;
      if (id) row.dataset.statusId = id;
      else delete row.dataset.statusId;
      const pick = card.querySelector(".status-pick");
      if (pick && !pick.hidden) paintStatusTrigger(card, row, slug, id);
      else {
        const chip = statusChipNode(id);
        chip.dataset.slug = slug;
        row.replaceChildren(chip);
      }
    }
  }


  /* The first paint writes the chips as HTML. Reading them back means a room
     switch keeps the states of the room being shown before its API answers. */
  function hydrateBoardStateFromDom(root) {
    boardTags.clear();
    boardStatus.clear();
    for (const row of root.querySelectorAll(".status-row[data-slug]")) {
      const slug = row.dataset.slug;
      if (!slug) continue;
      const chip = row.querySelector(".status-chip");
      const id = chip && chip.dataset.statusId ? chip.dataset.statusId : "";
      boardStatus.set(slug, id);
    }
    for (const box of root.querySelectorAll(".tag-chips[data-slug]")) {
      const slug = box.dataset.slug;
      if (!slug) continue;
      const list = [];
      for (const chip of box.querySelectorAll(".tag-chip[data-tag-id]")) {
        if (!chip.dataset.name) continue;
        list.push({
          id: chip.dataset.tagId,
          name: chip.dataset.name,
          color: COLORS.includes(chip.dataset.color) ? chip.dataset.color : "slate",
        });
      }
      boardTags.set(slug, list);
    }
  }

  function upsertBoardTagLocal(slug, tag) {
    const list = boardTagsOf(slug).slice();
    if (!list.some((entry) => entry.id === tag.id)) {
      list.push({ id: tag.id, name: tag.name, color: tag.color });
    }
    boardTags.set(slug, list);
  }

  function removeBoardTagLocal(slug, tagId) {
    boardTags.set(
      slug,
      boardTagsOf(slug).filter((tag) => tag.id !== tagId),
    );
  }

  function replaceBoardTagLocal(slug, fromId, toTag) {
    const list = boardTagsOf(slug);
    if (list.some((tag) => tag.id === toTag.id)) {
      removeBoardTagLocal(slug, fromId);
      return;
    }
    boardTags.set(
      slug,
      list.map((tag) =>
        tag.id === fromId ? { id: toTag.id, name: toTag.name, color: toTag.color } : tag,
      ),
    );
  }

  function tagCountFor(tagId) {
    let boards = 0;
    for (const list of boardTags.values()) {
      if (list.some((tag) => tag.id === tagId)) boards += 1;
    }
    return { boards };
  }

  function dotFor(color) {
    const dot = document.createElement("span");
    dot.className = "dot " + (COLORS.includes(color) ? color : "slate");
    dot.setAttribute("aria-hidden", "true");
    return dot;
  }

  function toast(text, kind) {
    // errors stay long enough to read twice; confirmations can go sooner
    const hold = kind === "error" ? 4000 : 2600;
    toastEl.textContent = text;
    toastEl.hidden = false;
    requestAnimationFrame(() => toastEl.classList.add("on"));
    clearTimeout(toast.hideTimer);
    clearTimeout(toast.offTimer);
    toast.hideTimer = setTimeout(() => {
      toastEl.classList.remove("on");
      toast.offTimer = setTimeout(() => { toastEl.hidden = true; }, 220);
    }, hold);
  }

  /* ----------------------------------------------------------- card copies */
  // A board that only exists in the /api/boards answer has no scene bounds here,
  // so its bento span falls back to the element count. Same thresholds as the
  // build (gallery/build.mjs sceneWeight), so both kinds of card agree.
  function weightFor(elements, width, height) {
    const count = Number(elements) || 0;
    const w = Math.max(0, Number(width) || 0);
    const h = Math.max(0, Number(height) || 0);
    const area = w * h;
    if (count >= 60 || area >= 1500000) return "large";
    if (count >= 25 || area >= 600000) return "wide";
    if (h > w * 1.6 && area >= 250000) return "tall";
    return "small";
  }

  function registerCard(card) {
    if (!card || !card.dataset.slug) return;
    card.hidden = false;
    prototypes.set(card.dataset.slug, card);
    searchText.set(card.dataset.slug, (card.dataset.search || "").toLowerCase());
  }

  function cardCopy(slug, sectionKey) {
    const proto = prototypes.get(slug);
    if (!proto) return null;
    const card = proto.cloneNode(true);
    card.dataset.section = sectionKey;
    card.dataset.frame = sectionKey;
    card.hidden = false;
    // Native HTML5 drag: no library, and every drop has a picker equivalent
    // for touch and keyboard users, so drag stays an enhancement. Only the
    // status view has columns to drop into; the Tag view is read-only.
    card.draggable = canManageBoardsHere() && groupBy === "status";
    return card;
  }

  /* The keyboard/touch twin of a drop: one button per other status column.
     Only the status view can move a board, so neither the Tag view nor its
     Kanban layout gets this menu. */
  function kanbanMove(card, sectionKey) {
    if (groupBy !== "status" || !canManageBoardsHere()) return null;
    const options = statusColumns().map((column) => ({
      value: column.id,
      label: column.name,
      color: column.none ? "slate" : column.color,
    }));
    const others = options.filter((option) => option.value !== sectionKey);
    if (!others.length) return null;
    const details = document.createElement("details");
    details.className = "kanban-move";
    const summary = document.createElement("summary");
    summary.textContent = "ย้ายไป…";
    summary.title = "ย้ายไปคอลัมน์อื่น";
    summary.setAttribute("aria-label", "ย้าย " + cardTitle(card.dataset.slug) + " ไปคอลัมน์อื่น");
    details.appendChild(summary);
    const list = document.createElement("div");
    list.className = "kanban-move-list";
    list.hidden = true;
    for (const option of others) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.dataset.moveKind = "status";
      btn.dataset.moveTo = option.value;
      btn.appendChild(dotFor(option.color));
      btn.appendChild(document.createTextNode(option.label));
      list.appendChild(btn);
    }
    details.appendChild(list);
    return details;
  }

  /* Kanban cards carry ย้ายไป… because the column strip has no room header to
     drop into on a phone. The menu is rebuilt with every layout(). */
  function showKanbanMoves() {
    for (const nav of boardsEl.querySelectorAll(".kanban-move")) nav.remove();
    for (const card of boardsEl.querySelectorAll(".card")) {
      const section = card.closest(".board-section");
      if (!section) continue;
      const nav = kanbanMove(card, section.dataset.frame || "");
      if (!nav) continue;
      const foot = card.querySelector(".kanban-foot") || card.querySelector(".body") || card;
      foot.appendChild(nav);
    }
  }

  /* ---------------------------------------------------------------- rooms */
  /* One room per request: the server renders ?room=<id> (or the cookie) and
     sends only that room's boards. Switching is therefore "fetch the page the
     other room would render and swap its board area in", not a client-side
     filter over boards the viewer never received — and it keeps the URL in
     step through history.replaceState without a reload. */
  let rooms = Array.isArray(CATALOGUE.rooms) ? CATALOGUE.rooms.slice() : [];
  let currentRoom = CATALOGUE.roomId || (rooms.length ? rooms[0].id : "");
  groupBy = readGroupBy(currentRoom);
  const noneMode = Boolean(CATALOGUE.noneMode);
  const meId = CATALOGUE.me && CATALOGUE.me.id ? CATALOGUE.me.id : null;
  let roomBusySwitch = false;

  /* Deleting is owner-only on the server, so the page does not offer it where
     the answer would be a 403: the current room's role is already in the page.
     A page built with no rooms at all has no role to ask — keep the button. */
  /* A room's statuses are its own workflow steps: the same people who tag
     boards keep them, and only for the room the page is actually showing — a
     room swapped in by switchRoom() re-reads its list before it is editable. */
  function canEditStatusesHere() {
    if (!canEditStatuses) return false;
    if (CATALOGUE.rooms.length === 0) return true;
    return Boolean(shownStatusRoom) && shownStatusRoom === currentRoom;
  }

  function mayDeleteHere() {
    if (noneMode || rooms.length === 0) return true;
    const room = roomById(currentRoom);
    return Boolean(room && room.role === "owner");
  }

  /* Working in a room is the editor's and the owner's. It covers tagging and
     every other board write — dragging, moving, renaming — because a viewer
     who could drag a board into a Kanban column would be writing with the
     pointer what the server refuses over HTTP. The server checks the same
     lines; this only decides what the page offers. Deleting a tag or a board
     itself is an owner's call, canDeleteTagsHere / mayDeleteHere below. */
  function canManageBoardsHere() {
    if (noneMode || rooms.length === 0) return true;
    const room = roomById(currentRoom);
    return Boolean(room && (room.role === "owner" || room.role === "editor" || room.role === "member"));
  }

  function canDeleteTagsHere() {
    if (noneMode || rooms.length === 0) return true;
    const room = roomById(currentRoom);
    return Boolean(room && room.role === "owner");
  }

  function roomById(id) {
    for (const room of rooms) if (room.id === id) return room;
    return null;
  }

  function roomNameOf(id) {
    const room = roomById(id);
    return room ? room.name : "ห้องอื่น";
  }

  function rememberRoom(id) {
    try {
      localStorage.setItem("boards-room", id);
    } catch (error) {
      /* private mode: the ?room= in the URL still carries the choice */
    }
    try {
      document.cookie = "boards-room=" + encodeURIComponent(id) + "; path=/; max-age=31536000; samesite=lax";
    } catch (error) {
      /* no cookies: the server falls back to the default room */
    }
  }

  /* ---- the room rail ---- */
  const sideRoomsEl = document.getElementById("side-rooms");
  const sideToggle = document.getElementById("side-toggle");
  const sideScrim = document.getElementById("side-scrim");
  const sideClose = document.getElementById("side-close");
  const sideCollapse = document.getElementById("side-collapse");
  const roomEditBtn = document.getElementById("room-edit");

  /* On desktop the rail folds to a dot-only 56px strip. The flag lives on
     <html> and the pre-paint script already read it, so a remembered state
     never flashes the wide rail first. */
  const SIDEBAR_KEY = "boards-sidebar";
  function sidebarCollapsed() {
    return document.documentElement.getAttribute("data-side") === "collapsed";
  }
  function syncSideCollapse() {
    if (!sideCollapse) return;
    const collapsed = sidebarCollapsed();
    sideCollapse.setAttribute("aria-expanded", collapsed ? "false" : "true");
    sideCollapse.title = collapsed ? "ขยายแถบห้อง" : "ย่อแถบห้อง";
    sideCollapse.setAttribute("aria-label", sideCollapse.title);
  }
  function setSidebarCollapsed(collapsed, remember) {
    if (collapsed) document.documentElement.setAttribute("data-side", "collapsed");
    else document.documentElement.removeAttribute("data-side");
    syncSideCollapse();
    if (!remember) return;
    try { window.localStorage.setItem(SIDEBAR_KEY, collapsed ? "collapsed" : "expanded"); } catch (error) { /* private mode */ }
  }
  syncSideCollapse();
  if (sideCollapse) {
    sideCollapse.addEventListener("click", () => setSidebarCollapsed(!sidebarCollapsed(), true));
  }
  document.addEventListener("keydown", (event) => {
    if (event.key !== "[" || event.metaKey || event.ctrlKey || event.altKey) return;
    if (window.innerWidth <= 900) return;
    const target = event.target;
    const tag = target && target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (target && target.isContentEditable)) return;
    event.preventDefault();
    setSidebarCollapsed(!sidebarCollapsed(), true);
  });

  /* Under 900px the rail is a drawer. Opening and closing only flips one body
     flag, so the slide and the scrim are pure CSS. */
  function drawerOpen() {
    return document.body.dataset.drawer === "open";
  }

  function openDrawer() {
    if (!sideRoomsEl) return;
    document.body.dataset.drawer = "open";
    if (sideToggle) sideToggle.setAttribute("aria-expanded", "true");
    if (sideScrim) sideScrim.hidden = false;
    const on = sideRoomsEl.querySelector('.room-row[aria-current="page"]') || sideRoomsEl.querySelector(".room-row");
    if (on) on.focus({ preventScroll: true });
  }

  function closeDrawer(refocus) {
    if (!drawerOpen()) return;
    delete document.body.dataset.drawer;
    if (sideToggle) sideToggle.setAttribute("aria-expanded", "false");
    if (sideScrim) sideScrim.hidden = true;
    if (refocus && sideToggle) sideToggle.focus();
    // the rail is leaving the screen again: the search box follows it back in
    if (typeof placeSearchField === "function") placeSearchField();
  }

  function dotNode(color) {
    const dot = document.createElement("span");
    dot.className = "dot " + (COLORS.includes(color) ? color : "slate");
    dot.setAttribute("aria-hidden", "true");
    return dot;
  }

  /* The rail is rebuilt from the room list, which is what /api/rooms last
     said: a rename, a new room or a board count change all land here. Each
     row keeps its plain href, so the middle-click and "open in new tab" paths
     still work without this script. */
  function syncSidebar() {
    const room = roomById(currentRoom);
    if (roomEditBtn) {
      const label = room && room.role === "owner" ? "จัดการห้องนี้" : "ดูรายละเอียดห้อง";
      const span = roomEditBtn.querySelector(".room-act-label");
      if (span) span.textContent = label;
      roomEditBtn.title = label;
      roomEditBtn.setAttribute("aria-label", label);
    }
    if (!sideRoomsEl) return;
    const frag = document.createDocumentFragment();
    for (const item of rooms) {
      const on = item.id === currentRoom;
      const row = document.createElement("a");
      row.className = "room-row";
      row.href = "/?room=" + encodeURIComponent(item.id);
      row.dataset.room = item.id;
      row.title = item.name + " — " + (item.boardCount || 0) + " กระดาน";
      if (on) row.setAttribute("aria-current", "page");
      row.appendChild(dotNode(item.color));
      const initial = document.createElement("span");
      initial.className = "room-initial";
      initial.setAttribute("aria-hidden", "true");
      initial.textContent = Array.from(item.name)[0] || "";
      row.appendChild(initial);
      const name = document.createElement("span");
      name.className = "room-row-name";
      name.textContent = item.name;
      row.appendChild(name);
      const total = document.createElement("span");
      total.className = "room-row-count";
      total.textContent = String(item.boardCount || 0);
      total.title = "จำนวนกระดาน";
      row.appendChild(total);
      frag.appendChild(row);
    }
    sideRoomsEl.replaceChildren(frag);
  }

  function refreshRooms() {
    return fetch("/api/rooms")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("HTTP " + res.status))))
      .then((data) => {
        if (!data || !Array.isArray(data.rooms)) return false;
        rooms = data.rooms;
        syncSidebar();
        syncRoomPicks();
        return true;
      })
      .catch(() => false);
  }

  /* The board area of the page the other room would have rendered: cards,
     counts and the empty state come from the server, so nothing here depends on
     guessing which boards the viewer is allowed to see. */
  function adoptRoom(id, doc) {
    const nextBoards = doc.getElementById("boards");
    if (!nextBoards) throw new Error("no board area in the answer");
    currentRoom = id;
    groupBy = readGroupBy(id);
    // the fold is a room preference too: the room just adopted brings its own
    barFolded = readBarFolded(id);
    tags = [];
    boardTags.clear();
    tagsLoaded = false;
    tagsSettled = false;
    activeTag = "all";
    openTagPicker = null;
    closeCardMenu(false);
    closeDrawer(false);
    hideRoomPicks(false);
    hideMenus(false);
    openMenu = null;
    openRoomPick = null;
    boardsEl.innerHTML = nextBoards.innerHTML;
    const nextCount = doc.getElementById("count");
    if (nextCount) count.textContent = nextCount.textContent;
    // the heading is part of the room view too: swapping only the grid left the
    // previous room's name above the new room's boards
    const nextTitle = doc.getElementById("room-title");
    if (nextTitle) {
      const heading = document.getElementById("room-title");
      if (heading) heading.textContent = nextTitle.textContent;
      document.title = doc.title;
    }
    const nextEmpty = doc.getElementById("empty");
    if (nextEmpty) {
      empty.textContent = nextEmpty.textContent;
      empty.hidden = nextEmpty.hidden;
    }
    const nextNew = doc.getElementById("new-board");
    const mineNew = document.getElementById("new-board");
    if (nextNew && mineNew) mineNew.setAttribute("href", nextNew.getAttribute("href"));
    // the markup is fresh, so the card registry is rebuilt from it exactly the
    // way the first paint built it
    prototypes.clear();
    searchText.clear();
    for (const card of cards()) registerCard(card);
    // the fresh markup carries the room's first-paint status and tag chips;
    // read them before the API answers so the cards keep their states on the swap
    hydrateBoardStateFromDom(boardsEl);
    // statuses belong to a room, so the chips and sections are loaded again
    statuses = [];
    statusesLoaded = false;
    statusesSettled = false;
    activeStatus = "all";
    // whose chips the page is showing: the manager only edits its own room
    shownStatusRoom = id;
    q.value = "";
    syncSidebar();
  }

  /* The room lives in the URL. A pick pushes (so Back walks the rooms you
     visited), and a room the page settles itself replaces the entry. */
  function pointUrlAtRoom(id, mode) {
    if (mode === "none") return;
    const url = id ? "/?room=" + encodeURIComponent(id) : "/";
    try {
      if (mode === "push") history.pushState({ room: id || "" }, "", url);
      else history.replaceState({ room: id || "" }, "", url);
    } catch (error) {
      /* history is unavailable in a sandboxed frame; the cookie still works */
    }
  }

  function switchRoom(id, { mode = "push" } = {}) {
    if (!id || roomBusySwitch) return;
    if (id === currentRoom) {
      closeDrawer(true);
      return;
    }
    roomBusySwitch = true;
    rememberRoom(id);
    pointUrlAtRoom(id, mode);
    closeDrawer(false);
    fetch("/?room=" + encodeURIComponent(id), { headers: { accept: "text/html" }, credentials: "same-origin" })
      .then((res) => {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.text();
      })
      .then((text) => {
        adoptRoom(id, new DOMParser().parseFromString(text, "text/html"));
        return refreshRooms();
      })
      .then(() => Promise.all([loadStatuses(), loadTags()]))
      .then(() => {
        layout();
        applyFilter();
        bootBoards();
      })
      .catch((error) => {
        console.warn("switch room failed", error);
        // never leave half of one room's cards beside another room's chip
        location.href = "/?room=" + encodeURIComponent(id);
      })
      .then(() => {
        roomBusySwitch = false;
      });
  }

  if (sideRoomsEl) {
    sideRoomsEl.addEventListener("click", (event) => {
      const row = event.target.closest(".room-row");
      if (!row || !row.dataset.room) return;
      // a modified click opens the room in a new tab: leave the href alone
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
      event.preventDefault();
      switchRoom(row.dataset.room, { mode: "push" });
    });
    // the rows are links, so the arrows only have to walk them
    sideRoomsEl.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const rows = [...sideRoomsEl.querySelectorAll(".room-row")];
      if (!rows.length) return;
      event.preventDefault();
      const at = rows.indexOf(document.activeElement);
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = rows[(at + step + rows.length) % rows.length];
      if (next) next.focus();
    });
  }

  if (sideToggle) {
    sideToggle.addEventListener("click", () => {
      if (drawerOpen()) closeDrawer(true);
      else openDrawer();
    });
  }
  if (sideScrim) sideScrim.addEventListener("click", () => closeDrawer(true));
  if (sideClose) sideClose.addEventListener("click", () => closeDrawer(true));
  if (roomEditBtn) roomEditBtn.addEventListener("click", () => openRoomModal(roomById(currentRoom), roomEditBtn));
  const roomNewBtn = document.getElementById("room-new");
  if (roomNewBtn) roomNewBtn.addEventListener("click", () => openRoomModal(null, roomNewBtn));

  /* Back and Forward land on another ?room=: adopt that room instead of
     reloading, so the browser history matches the rail. */
  window.addEventListener("popstate", () => {
    const id = roomFromLocation();
    if (!id || id === currentRoom || roomBusySwitch) return;
    switchRoom(id, { mode: "none" });
  });

  function roomFromLocation() {
    try {
      const params = new URLSearchParams(location.search);
      const id = params.get("room") || "";
      return ROOM_ID_RE.test(id) ? id : "";
    } catch (error) {
      return "";
    }
  }

  /* A plain / after the URL forgot the room: the last room this browser opened
     decides, without a reload. */
  function lastRoomFromStorage() {
    try {
      const id = localStorage.getItem("boards-room") || "";
      return ROOM_ID_RE.test(id) ? id : "";
    } catch (error) {
      return "";
    }
  }

  if (!roomFromLocation()) {
    const last = lastRoomFromStorage();
    if (last && last !== currentRoom && roomById(last)) switchRoom(last, { mode: "replace" });
  }

  /* ---- moving one board to another room (per card) ---- */
  let openRoomPick = null;

  function showRoomPick(card, focusRoom) {
    const pick = card.querySelector(".room-pick");
    const menu = pick && pick.querySelector(".room-pick-menu");
    if (!menu || pick.hidden) return;
    menu.hidden = false;
    card.classList.add("menu-open");
    const trigger = pick.querySelector("button.card-room");
    if (trigger) {
      trigger.setAttribute("aria-expanded", "true");
      positionFloatingPanel(menu, trigger, { width: 230, maxHeight: 220 });
    }
    openRoomPick = { slug: card.dataset.slug, section: card.dataset.section || "", focus: focusRoom || null };
    if (focusRoom) {
      const row = menu.querySelector('button[data-room="' + safeId(focusRoom) + '"]');
      if (row) row.focus();
    }
  }

  function hideRoomPicks(refocus) {
    const state = openRoomPick;
    for (const menu of boardsEl.querySelectorAll(".room-pick-menu")) menu.hidden = true;
    for (const trigger of boardsEl.querySelectorAll("button.card-room")) {
      trigger.setAttribute("aria-expanded", "false");
    }
    for (const card of boardsEl.querySelectorAll(".card.menu-open")) card.classList.remove("menu-open");
    openRoomPick = null;
    if (refocus && state) {
      const card = boardsEl.querySelector('.card[data-slug="' + safeId(state.slug) + '"]');
      const trigger = card && card.querySelector("button.card-room");
      if (trigger) trigger.focus();
    }
  }

  function restoreOpenRoomPick() {
    if (!openRoomPick) return;
    const state = openRoomPick;
    openRoomPick = null;
    let card = null;
    if (state.section) {
      card = boardsEl.querySelector(
        '.board-section[data-frame="' + safeId(state.section) + '"] .card[data-slug="' + safeId(state.slug) + '"]',
      );
    }
    if (!card) card = boardsEl.querySelector('.card[data-slug="' + safeId(state.slug) + '"]');
    if (!card) return;
    showRoomPick(card, state.focus);
  }

  /* Every copy of a card gets the list of the other rooms; with a single room
     there is nowhere to move to, so the control stays out of the markup. */
  function syncRoomPicks() {
    for (const pick of boardsEl.querySelectorAll(".room-pick")) {
      const card = pick.closest(".card");
      if (!card) continue;
      const slug = card.dataset.slug;
      pick.hidden = rooms.length < 2;
      const trigger = pick.querySelector("button.card-room");
      if (trigger) {
        trigger.dataset.slug = slug;
        trigger.setAttribute("aria-expanded", openRoomPick && openRoomPick.slug === slug ? "true" : "false");
      }
      const menu = pick.querySelector(".room-pick-menu");
      if (!menu) continue;
      const frag = document.createDocumentFragment();
      for (const room of rooms) {
        if (room.id === currentRoom) continue;
        const row = document.createElement("button");
        row.type = "button";
        row.dataset.room = room.id;
        row.appendChild(dotNode(room.color));
        const name = document.createElement("span");
        name.className = "rm-name";
        name.textContent = room.name;
        row.appendChild(name);
        frag.appendChild(row);
      }
      menu.replaceChildren(frag);
      menu.hidden = !(openRoomPick && openRoomPick.slug === slug);
    }
  }

  /* ---- the move confirmation ---- */
  const moveModal = document.getElementById("move-modal");
  const moveDetail = document.getElementById("move-detail");
  const moveNote = document.getElementById("move-note");
  const moveConfirm = document.getElementById("move-confirm");
  let moveState = null;
  let moveBusy = false;

  function openMove(slug, roomId, trigger) {
    if (!moveModal || moveBusy) return;
    const title = cardTitle(slug);
    moveState = { slug, roomId, title };
    moveDetail.textContent = "“" + title + "” จะย้ายไปห้อง “" + roomNameOf(roomId) + "” และหายไปจากห้องนี้";
    moveNote.hidden = true;
    moveNote.textContent = "";
    moveModal._trigger =
      (trigger && trigger.isConnected && trigger) ||
      boardsEl.querySelector('.card[data-slug="' + safeId(slug) + '"] button.card-menu-btn');
    moveModal.hidden = false;
    moveConfirm.focus();
  }

  function closeMove() {
    if (!moveModal || moveBusy) return;
    const trigger = moveModal._trigger;
    moveModal.hidden = true;
    syncModals();
    moveModal._trigger = null;
    moveState = null;
    if (trigger && trigger.isConnected) trigger.focus();
  }

  function doMove() {
    if (!moveState || moveBusy) return;
    const job = moveState;
    const target = roomNameOf(job.roomId);
    moveBusy = true;
    moveConfirm.disabled = true;
    moveConfirm.textContent = "กำลังย้าย…";
    apiJson("PATCH", "/api/boards/" + encodeURIComponent(job.slug) + "/meta", { roomId: job.roomId })
      .then(({ ok, status }) => {
        moveBusy = false;
        moveConfirm.disabled = false;
        moveConfirm.textContent = "ย้ายห้อง";
        if (!ok) throw new Error(String(status));
        // the board is in the other room now: it leaves this one for good
        prototypes.delete(job.slug);
        searchText.delete(job.slug);
        boardStatus.delete(job.slug);
        moveModal.hidden = true;
        syncModals();
        moveModal._trigger = null;
        moveState = null;
        layout();
        applyFilter();
        refreshRooms();
        toast("ย้าย “" + job.title + "” ไปห้อง “" + target + "” แล้ว");
      })
      .catch((error) => {
        moveBusy = false;
        moveConfirm.disabled = false;
        moveConfirm.textContent = "ย้ายห้อง";
        const status = Number(error && error.message) || 0;
        moveNote.textContent =
          status === 404
            ? "ไม่พบกระดานหรือห้องนี้แล้ว — ยังไม่ได้ย้าย"
            : status === 403
              ? "คุณไม่มีสิทธิ์ย้ายกระดานนี้"
              : "ย้ายไม่สำเร็จ (เซิร์ฟเวอร์ไม่รับค่า)";
        moveNote.hidden = false;
      });
  }

  if (moveModal) {
    document.getElementById("move-cancel").addEventListener("click", closeMove);
    moveConfirm.addEventListener("click", doMove);
    moveModal.addEventListener("pointerdown", (event) => {
      if (event.target === moveModal) closeMove();
    });
  }

  /* ---- the room dialog: create, rename, colour, members, leave, delete ---- */
  const roomModal = document.getElementById("room-modal");
  const roomForm = document.getElementById("room-form");
  const roomNameInput = document.getElementById("room-name");
  const roomNote = document.getElementById("room-note");
  const roomColorsBox = document.getElementById("room-colors");
  const roomMembersBox = document.getElementById("room-members");
  const roomMemberList = document.getElementById("room-member-list");
  const roomMemberCount = document.getElementById("room-member-count");
  const roomMembersNote = document.getElementById("room-members-note");
  const roomTitle = document.getElementById("room-modal-title");
  const roomSub = document.getElementById("room-modal-sub");
  const roomSave = document.getElementById("room-save");
  const roomLeaveBtn = document.getElementById("room-leave");
  const roomDeleteBtn = document.getElementById("room-delete");
  const roomAddBox = document.getElementById("room-add");
  const roomAddId = document.getElementById("room-add-id");
  const roomAddRole = document.getElementById("room-add-role");
  const roomAddBtn = document.getElementById("room-add-btn");
  const roomAddResults = document.getElementById("room-add-results");
  let roomEditId = null;
  let roomBusy = false;
  let roomMembers = [];
  let roomDeleteArmed = 0;
  /* the caller's role inside the room being edited; AUTH_MODE=none answers
     "owner" for every room, so that mode never has to explain permissions */
  let myRoomRole = null;
  /* the person picked from the search results; adding always needs one, so the
     button can never post a bare id again */
  let roomPicked = null;
  let roomSearchTimer = 0;
  let roomSearchSeq = 0;
  let roomResults = [];
  let roomResultIndex = -1;

  function roomIsOwner() {
    return noneMode || myRoomRole === "owner";
  }

  function roleName(role) {
    if (role === "owner") return "เจ้าของ";
    if (role === "viewer") return "ดูอย่างเดียว";
    return "แก้ไขได้";
  }

  function personName(member) {
    return member && typeof member.name === "string" && member.name ? member.name : member && member.userId ? member.userId : "ไม่ทราบชื่อ";
  }

  function pickedRoomColor() {
    const picked = roomColorsBox.querySelector('input[name="room-color"]:checked');
    return picked && COLORS.includes(picked.value) ? picked.value : "violet";
  }

  function setRoomColor(color) {
    const wanted = roomColorsBox.querySelector('input[name="room-color"][value="' + safeId(color) + '"]');
    const first = roomColorsBox.querySelector('input[name="room-color"]');
    if (wanted) wanted.checked = true;
    else if (first) first.checked = true;
  }

  function showRoomNote(text) {
    roomNote.textContent = text;
    roomNote.hidden = false;
  }

  function showMembersNote(text) {
    roomMembersNote.textContent = text;
    roomMembersNote.hidden = false;
  }

  function syncLeaveVisibility() {
    const mine = Boolean(meId) && roomMembers.some((member) => member.userId === meId);
    roomLeaveBtn.hidden = !roomEditId || noneMode || !mine;
  }

  function renderRoomMembers() {
    roomMembersBox.hidden = noneMode;
    roomMemberCount.textContent = roomMembers.length ? String(roomMembers.length) : "";
    const owner = roomIsOwner();
    const frag = document.createDocumentFragment();
    if (!roomMembers.length) {
      const emptyRow = document.createElement("li");
      emptyRow.className = "mb-empty";
      emptyRow.textContent = noneMode
        ? "โหมดนี้ไม่มีระบบผู้ใช้ — ทุกคนที่เข้าได้เห็นห้องนี้"
        : "ยังไม่มีใครเป็นสมาชิกของห้องนี้";
      frag.appendChild(emptyRow);
    }
    for (const member of roomMembers) {
      const row = document.createElement("li");
      const person = document.createElement("span");
      person.className = "mb-person";
      const name = document.createElement("span");
      name.className = "mb-name";
      name.textContent = personName(member);
      if (member.userId === meId) {
        const meTag = document.createElement("small");
        meTag.textContent = "(คุณ)";
        name.appendChild(meTag);
      }
      person.appendChild(name);
      if (member.email) {
        const email = document.createElement("span");
        email.className = "mb-email";
        email.textContent = member.email;
        person.appendChild(email);
      }
      row.appendChild(person);
      const current = member.role === "member" ? "editor" : member.role;
      const select = document.createElement("select");
      select.setAttribute("aria-label", "บทบาทของ " + personName(member));
      for (const role of ["owner", "editor", "viewer"]) {
        const option = document.createElement("option");
        option.value = role;
        option.textContent = roleName(role);
        if (current === role) option.selected = true;
        select.appendChild(option);
      }
      select.disabled = !owner;
      select.addEventListener("change", () => changeRoomRole(member.userId, select.value));
      row.appendChild(select);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "mb-remove";
      remove.textContent = "นำออก";
      remove.setAttribute("aria-label", "นำ " + personName(member) + " ออกจากห้อง");
      remove.hidden = !owner;
      remove.addEventListener("click", () => removeRoomMember(member.userId));
      row.appendChild(remove);
      frag.appendChild(row);
    }
    roomMemberList.replaceChildren(frag);
    roomAddBox.hidden = !owner || noneMode;
    if (roomAddBox.hidden) resetPersonSearch();
  }

  function applyRoomReadonly() {
    const owner = roomIsOwner();
    roomNameInput.readOnly = !owner;
    for (const input of roomColorsBox.querySelectorAll("input")) input.disabled = !owner;
    roomForm.dataset.readonly = owner ? "0" : "1";
    roomDeleteBtn.hidden = !owner;
    if (myRoomRole === "viewer") {
      roomSub.textContent = "คุณอยู่ในห้องนี้แบบดูอย่างเดียว — เปลี่ยนชื่อ สี และสมาชิกได้เฉพาะเจ้าของห้อง";
    } else if (!owner) {
      roomSub.textContent = "คุณเป็นสมาชิกของห้องนี้ — เปลี่ยนชื่อ สี และสมาชิกได้เฉพาะเจ้าของห้อง";
    }
  }

  function openRoomModal(room, trigger) {
    if (!roomModal || roomBusy) return;
    roomEditId = room ? room.id : null;
    myRoomRole = room ? room.role : "owner";
    roomMembers = [];
    resetPersonSearch();
    roomBusy = false;
    roomNote.hidden = true;
    roomNote.textContent = "";
    roomMembersNote.hidden = true;
    roomMembersNote.textContent = "";
    roomTitle.textContent = room ? "จัดการห้อง" : "ห้องใหม่";
    roomSub.textContent = room
      ? "เปลี่ยนชื่อหรือสีของห้อง และดูแลว่าใครอยู่ในห้องนี้"
      : "ตั้งชื่อห้องและเลือกสี — สร้างเสร็จจะสลับมาที่ห้องนี้ทันที";
    roomSave.textContent = room ? "บันทึกการแก้ไข" : "สร้างห้อง";
    roomNameInput.value = room ? room.name : "";
    setRoomColor(room ? room.color : "violet");
    roomLeaveBtn.hidden = true;
    roomDeleteBtn.hidden = !room;
    renderRoomMembers();
    applyRoomReadonly();
    roomModal.hidden = false;
    syncModals();
    roomModal._trigger = trigger || null;
    roomNameInput.focus();
    roomNameInput.select();
    if (!room) return;
    // the member list is the one thing the page cannot render for us
    fetch("/api/rooms/" + encodeURIComponent(room.id) + "/members")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("HTTP " + res.status))))
      .then((data) => {
        if (roomModal.hidden || roomEditId !== room.id) return;
        if (data && data.room) {
          const role = data.room.role === "member" ? "editor" : data.room.role;
          if (role === "owner" || role === "editor" || role === "viewer") myRoomRole = role;
        }
        roomMembers = Array.isArray(data && data.members) ? data.members : [];
        renderRoomMembers();
        syncLeaveVisibility();
        applyRoomReadonly();
      })
      .catch(() => {
        showMembersNote("โหลดรายชื่อสมาชิกไม่สำเร็จ — ปิดแล้วเปิดใหม่อีกครั้ง");
      });
  }

  function closeRoomModal() {
    if (!roomModal || roomBusy) return;
    disarmRoomDelete();
    const trigger = roomModal._trigger;
    roomModal.hidden = true;
    syncModals();
    roomModal._trigger = null;
    roomEditId = null;
    roomMembers = [];
    myRoomRole = null;
    resetPersonSearch();
    if (trigger && trigger.isConnected) trigger.focus();
  }

  function leaveCurrentRoom() {
    if (!roomEditId || roomBusy) return;
    const id = roomEditId;
    const name = roomNameOf(id);
    roomBusy = true;
    roomLeaveBtn.disabled = true;
    apiJson("DELETE", "/api/rooms/" + encodeURIComponent(id) + "/members/" + encodeURIComponent(meId))
      .then(({ ok, status }) => {
        roomBusy = false;
        roomLeaveBtn.disabled = false;
        if (!ok) {
          showRoomNote(
            status === 409
              ? "ต้องมีเจ้าของห้องอย่างน้อยหนึ่งคน — ตั้งคนอื่นเป็นเจ้าของก่อน"
              : "ออกจากห้องไม่สำเร็จ",
          );
          return;
        }
        roomModal.hidden = true;
        syncModals();
        toast("ออกจากห้อง “" + name + "” แล้ว");
        goToRoomAfterWrite("");
      })
      .catch(() => {
        roomBusy = false;
        roomLeaveBtn.disabled = false;
        showRoomNote("เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ — ยังไม่ได้ออกจากห้อง");
      });
  }

  /**
   * Deleting a room is one tap away from saving it in this layout, so the
   * button arms itself first and only a second tap inside four seconds goes
   * through. Any other action in the dialog disarms it again.
   */
  function disarmRoomDelete() {
    if (!roomDeleteArmed) return;
    clearTimeout(roomDeleteArmed);
    roomDeleteArmed = 0;
    if (roomDeleteBtn) {
      roomDeleteBtn.removeAttribute("data-armed");
      roomDeleteBtn.textContent = "ลบห้อง";
    }
  }

  function armRoomDelete() {
    if (!roomEditId || roomBusy) return;
    if (!roomDeleteArmed) {
      roomDeleteBtn.setAttribute("data-armed", "1");
      roomDeleteBtn.textContent = "ยืนยันลบห้อง";
      roomDeleteArmed = setTimeout(disarmRoomDelete, 4000);
      showRoomNote("กดอีกครั้งเพื่อลบห้องนี้ — ต้องไม่มีกระดานเหลืออยู่ในห้อง");
      return;
    }
    disarmRoomDelete();
    deleteCurrentRoom();
  }

  function deleteCurrentRoom() {
    if (!roomEditId || roomBusy) return;
    disarmRoomDelete();
    const id = roomEditId;
    const name = roomNameOf(id);
    roomBusy = true;
    roomSave.disabled = true;
    roomDeleteBtn.disabled = true;
    apiJson("DELETE", "/api/rooms/" + encodeURIComponent(id))
      .then(({ ok, status }) => {
        roomBusy = false;
        roomSave.disabled = false;
        roomDeleteBtn.disabled = false;
        if (!ok) {
          showRoomNote(
            status === 409
              ? "ห้องนี้ยังมีกระดานอยู่ — ย้ายหรือลบให้หมดก่อนจึงจะลบห้องได้"
              : status === 403
                ? "เฉพาะเจ้าของห้องเท่านั้นที่ลบห้องได้"
                : "ลบห้องไม่สำเร็จ",
          );
          return;
        }
        roomModal.hidden = true;
        syncModals();
        toast("ลบห้อง “" + name + "” แล้ว");
        goToRoomAfterWrite("");
      })
      .catch(() => {
        roomBusy = false;
        roomSave.disabled = false;
        roomDeleteBtn.disabled = false;
        showRoomNote("เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ — ยังไม่ได้ลบห้อง");
      });
  }

  function changeRoomRole(userId, role) {
    if (!roomEditId || roomBusy) return;
    roomBusy = true;
    apiJson("PATCH", "/api/rooms/" + encodeURIComponent(roomEditId) + "/members/" + encodeURIComponent(userId), { role })
      .then(({ ok, status }) => {
        roomBusy = false;
        if (!ok) {
          renderRoomMembers();
          showMembersNote(
            status === 409 ? "ต้องมีเจ้าของห้องอย่างน้อยหนึ่งคน" : "เปลี่ยนบทบาทไม่สำเร็จ",
          );
          return;
        }
        roomMembers = roomMembers.map((member) => (member.userId === userId ? { ...member, role } : member));
        renderRoomMembers();
        syncLeaveVisibility();
        toast("ตั้ง “" + userId + "” เป็น" + roleName(role) + "แล้ว");
      })
      .catch(() => {
        roomBusy = false;
        renderRoomMembers();
        showMembersNote("เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ — บทบาทยังไม่เปลี่ยน");
      });
  }

  function removeRoomMember(userId) {
    if (!roomEditId || roomBusy) return;
    roomBusy = true;
    apiJson("DELETE", "/api/rooms/" + encodeURIComponent(roomEditId) + "/members/" + encodeURIComponent(userId))
      .then(({ ok, status }) => {
        roomBusy = false;
        if (!ok) {
          showMembersNote(
            status === 409 ? "ต้องมีเจ้าของห้องอย่างน้อยหนึ่งคน — ตั้งคนอื่นก่อน" : "นำสมาชิกออกไม่สำเร็จ",
          );
          return;
        }
        roomMembers = roomMembers.filter((member) => member.userId !== userId);
        renderRoomMembers();
        syncLeaveVisibility();
        toast("นำ “" + userId + "” ออกจากห้องแล้ว");
      })
      .catch(() => {
        roomBusy = false;
        showMembersNote("เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ — สมาชิกยังอยู่");
      });
  }

  function resetPersonSearch() {
    clearTimeout(roomSearchTimer);
    roomSearchTimer = 0;
    roomSearchSeq += 1;
    roomPicked = null;
    roomResults = [];
    roomResultIndex = -1;
    if (roomAddId) {
      roomAddId.value = "";
      roomAddId.setAttribute("aria-expanded", "false");
      roomAddId.removeAttribute("aria-activedescendant");
    }
    if (roomAddResults) {
      roomAddResults.hidden = true;
      roomAddResults.replaceChildren();
    }
    if (roomAddBtn) roomAddBtn.disabled = true;
  }

  function closePersonResults() {
    if (!roomAddResults) return;
    roomAddResults.hidden = true;
    roomAddId.setAttribute("aria-expanded", "false");
    roomAddId.removeAttribute("aria-activedescendant");
  }

  function pickPerson(person) {
    roomPicked = person;
    roomAddId.value = person.name || person.email || person.id;
    roomAddId.setAttribute("aria-expanded", "false");
    roomAddId.removeAttribute("aria-activedescendant");
    if (roomAddResults) roomAddResults.hidden = true;
    roomAddBtn.disabled = false;
    roomAddRole.focus();
  }

  function paintPersonResults() {
    if (!roomAddResults) return;
    roomAddResults.replaceChildren();
    if (!roomResults.length) {
      const empty = document.createElement("p");
      empty.className = "person-empty";
      empty.textContent = "ไม่พบชื่อหรืออีเมลที่ตรงกัน";
      roomAddResults.appendChild(empty);
      roomAddResults.hidden = false;
      roomAddId.setAttribute("aria-expanded", "true");
      roomAddId.removeAttribute("aria-activedescendant");
      return;
    }
    roomResults.forEach((person, index) => {
      const option = document.createElement("button");
      option.type = "button";
      option.className = "person-option";
      option.id = "room-add-person-" + index;
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", index === roomResultIndex ? "true" : "false");
      if (index === roomResultIndex) option.dataset.active = "1";
      const name = document.createElement("span");
      name.className = "person-name";
      name.textContent = person.name || person.email || person.id;
      const email = document.createElement("span");
      email.className = "person-email";
      email.textContent = person.email || person.id;
      option.append(name, email);
      // keep focus in the input: the list is a suggestion list, not a form row
      option.addEventListener("pointerdown", (event) => event.preventDefault());
      option.addEventListener("click", () => pickPerson(person));
      roomAddResults.appendChild(option);
    });
    roomAddResults.hidden = false;
    roomAddId.setAttribute("aria-expanded", "true");
    const active = roomResultIndex >= 0 ? "room-add-person-" + roomResultIndex : null;
    if (active) roomAddId.setAttribute("aria-activedescendant", active);
    else roomAddId.removeAttribute("aria-activedescendant");
  }

  function movePersonResult(delta) {
    if (!roomResults.length) return;
    const count = roomResults.length;
    roomResultIndex = (roomResultIndex + delta + count) % count;
    paintPersonResults();
    const active = roomAddResults.querySelector('[data-active="1"]');
    if (active && active.scrollIntoView) active.scrollIntoView({ block: "nearest" });
  }

  function searchPeople() {
    const q = roomAddId.value.trim();
    roomPicked = null;
    roomAddBtn.disabled = true;
    roomResults = [];
    roomResultIndex = -1;
    if (q.length < 2) {
      closePersonResults();
      return;
    }
    const seq = ++roomSearchSeq;
    fetch("/api/users?q=" + encodeURIComponent(q), { headers: { accept: "application/json" } })
      .then((res) => (res.ok ? res.json() : { users: [] }))
      .then((data) => {
        if (seq !== roomSearchSeq || roomModal.hidden) return;
        const alreadyIn = new Set(roomMembers.map((member) => member.userId));
        roomResults = (Array.isArray(data && data.users) ? data.users : []).filter(
          (person) => !alreadyIn.has(person.id),
        );
        roomResultIndex = roomResults.length ? 0 : -1;
        paintPersonResults();
      })
      .catch(() => {
        if (seq !== roomSearchSeq || roomModal.hidden) return;
        roomResults = [];
        roomResultIndex = -1;
        paintPersonResults();
      });
  }

  if (roomAddId) {
    roomAddId.addEventListener("input", () => {
      clearTimeout(roomSearchTimer);
      roomSearchTimer = setTimeout(searchPeople, 220);
    });
    roomAddId.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (roomAddResults.hidden) searchPeople();
        else movePersonResult(1);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        movePersonResult(-1);
      } else if (event.key === "Enter") {
        if (roomResults.length && !roomAddResults.hidden) {
          event.preventDefault();
          pickPerson(roomResults[Math.max(0, roomResultIndex)]);
        }
      } else if (event.key === "Escape" && !roomAddResults.hidden) {
        event.preventDefault();
        closePersonResults();
      }
    });
    roomAddId.addEventListener("blur", () => {
      // a mousedown on an option prevents the blur; a real one just closes
      setTimeout(() => {
        if (document.activeElement !== roomAddId) closePersonResults();
      }, 120);
    });
  }

  function addRoomMember() {
    if (!roomEditId || roomBusy) return;
    if (!roomPicked) {
      roomAddId.focus();
      return;
    }
    const person = roomPicked;
    const role = ["owner", "editor", "viewer"].includes(roomAddRole.value) ? roomAddRole.value : "editor";
    roomBusy = true;
    roomAddBtn.disabled = true;
    apiJson("POST", "/api/rooms/" + encodeURIComponent(roomEditId) + "/members", {
      userId: person.id,
      role,
    })
      .then(({ ok, status, data }) => {
        roomBusy = false;
        roomAddBtn.disabled = false;
        if (!ok) {
          showMembersNote(
            status === 409
              ? "“" + (person.name || person.email || person.id) + "” เป็นสมาชิกของห้องนี้อยู่แล้ว"
              : status === 403
                ? "เฉพาะเจ้าของห้องเท่านั้นที่เพิ่มสมาชิกได้"
                : "เพิ่มสมาชิกไม่สำเร็จ — ลองอีกครั้ง",
          );
          return;
        }
        const member = data && data.member
          ? data.member
          : { userId: person.id, role, name: person.name, email: person.email };
        roomMembers = roomMembers.filter((item) => item.userId !== member.userId).concat([member]);
        resetPersonSearch();
        renderRoomMembers();
        syncLeaveVisibility();
        toast("เพิ่ม “" + personName(member) + "” เป็น" + roleName(member.role) + "แล้ว");
      })
      .catch(() => {
        roomBusy = false;
        roomAddBtn.disabled = false;
        showMembersNote("เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ — ยังไม่ได้เพิ่มสมาชิก");
      });
  }

  /* Creating or deleting a room changes which rooms exist, so the page is
     reopened on the room that makes sense afterwards instead of re-rendering
     half of it here. */
  function goToRoomAfterWrite(id) {
    rememberRoom(id);
    location.href = id ? "/?room=" + encodeURIComponent(id) : "/";
  }

  function submitRoom(event) {
    event.preventDefault();
    if (roomBusy) return;
    const name = roomNameInput.value.trim();
    if (!name) {
      showRoomNote("ชื่อห้องต้องไม่ว่าง");
      roomNameInput.focus();
      return;
    }
    const color = pickedRoomColor();
    const editing = roomEditId;
    if (editing && !roomIsOwner()) {
      closeRoomModal();
      return;
    }
    roomBusy = true;
    roomSave.disabled = true;
    roomSave.textContent = "กำลังบันทึก…";
    const job = editing
      ? apiJson("PATCH", "/api/rooms/" + encodeURIComponent(editing), { name, color })
      : apiJson("POST", "/api/rooms", { name, color });
    job
      .then(({ ok, status, data }) => {
        if (!ok) throw new Error(String(status));
        const room = data && data.room;
        if (!room || typeof room.id !== "string") throw new Error("bad answer");
        roomBusy = false;
        roomSave.disabled = false;
        roomSave.textContent = editing ? "บันทึกการแก้ไข" : "สร้างห้อง";
        roomModal.hidden = true;
        syncModals();
        toast(editing ? "บันทึกห้อง “" + room.name + "” แล้ว" : "สร้างห้อง “" + room.name + "” แล้ว");
        goToRoomAfterWrite(room.id);
      })
      .catch((error) => {
        roomBusy = false;
        roomSave.disabled = false;
        roomSave.textContent = editing ? "บันทึกการแก้ไข" : "สร้างห้อง";
        const status = Number(error && error.message) || 0;
        showRoomNote(
          status === 409
            ? "มีห้องชื่อนี้อยู่แล้ว"
            : status === 400
              ? "ชื่อห้องไม่ถูกต้อง — ต้องไม่ว่างและไม่ยาวเกิน 40 ตัวอักษร"
              : "บันทึกห้องไม่สำเร็จ",
        );
      });
  }

  if (roomForm) {
    roomForm.addEventListener("submit", submitRoom);
    document.getElementById("room-cancel").addEventListener("click", closeRoomModal);
    roomDeleteBtn.addEventListener("click", armRoomDelete);
    roomLeaveBtn.addEventListener("click", leaveCurrentRoom);
    roomAddBtn.addEventListener("click", addRoomMember);
    roomModal.addEventListener("pointerdown", (event) => {
      if (event.target === roomModal) closeRoomModal();
    });
  }

  /* Closing every card popover, and re-opening the one a rebuild should keep. */
  function hideMenus(refocus) {
    const state = openMenu;
    hideRoomPicks(false);
    for (const menu of boardsEl.querySelectorAll(".status-menu")) menu.hidden = true;
    for (const trigger of boardsEl.querySelectorAll('[data-role="status-trigger"]')) {
      trigger.setAttribute("aria-expanded", "false");
    }
    for (const card of boardsEl.querySelectorAll(".card.menu-open")) card.classList.remove("menu-open");
    hideTagPopover();
    for (const trigger of boardsEl.querySelectorAll("button.card-tags, .sect-tag-btn")) {
      trigger.setAttribute("aria-expanded", "false");
    }
    openTagPicker = null;
    openMenu = null;
    if (refocus && state) {
      const card = menuCardFor(state.slug, state.section);
      const trigger = card && statusTriggerOf(card);
      if (trigger) trigger.focus();
    }
  }

  function hideTagMenus(refocus) {
    const state = openTagPicker;
    openTagPicker = null;
    hideTagPopover();
    for (const trigger of boardsEl.querySelectorAll("button.card-tags, .sect-tag-btn")) {
      trigger.setAttribute("aria-expanded", "false");
    }
    if (!refocus || !state) return;
    const trigger = tagTriggerFor(state);
    if (trigger) trigger.focus();
  }

  /** A card's status trigger: the badge itself, which is a button in the status view. */
  function statusTriggerOf(card) {
    return card ? card.querySelector('.status-row .status-chip.as-button[data-role="status-trigger"]') : null;
  }

  function menuCardFor(slug, section) {
    if (section) {
      const card = boardsEl.querySelector(
        '.board-section[data-frame="' + safeId(section) + '"] .card[data-slug="' + safeId(slug) + '"]',
      );
      if (card) return card;
    }
    return boardsEl.querySelector('.card[data-slug="' + safeId(slug) + '"]');
  }

  function showMenu(card, focusValue, anchor) {
    const picks = [...card.querySelectorAll(".status-pick")];
    const pick = picks.find((node) => !node.hidden && node.querySelector(".status-menu"));
    const menu = pick && pick.querySelector(".status-menu");
    // A card carries one picker however many rows it grew; the visible one wins
    if (!menu) return;
    menu.hidden = false;
    card.classList.add("menu-open");
    const trigger = anchor || statusTriggerOf(card);
    if (trigger) {
      trigger.setAttribute("aria-expanded", "true");
      positionFloatingPanel(menu, trigger, { width: 220, maxHeight: 220 });
    }
    openMenu = {
      slug: card.dataset.slug,
      section: card.dataset.section || "",
      focus: focusValue || null,
      trigger: trigger || null,
    };
    // keyboard opens on the current choice (arrow keys then walk the list)
    const box = focusValue
      ? menu.querySelector('input[type="radio"][value="' + safeId(focusValue) + '"]')
      : menu.querySelector('input[type="radio"]:checked');
    if (box) {
      try { box.focus({ preventScroll: true }); } catch (error) { box.focus(); }
    }
  }

  function restoreOpenMenu() {
    if (!openMenu) return;
    const state = openMenu;
    openMenu = null;
    const card = menuCardFor(state.slug, state.section);
    if (!card) return;
    // the copy that was clicked is a fresh node: anchor the menu on the one
    // that sits in the same layout now
    showMenu(card, state.focus, statusTriggerOf(card));
  }

  /* Every copy gets its own menu behind the row's status pill; the pill reads
     the board's one status. Rebuilt whenever statuses or a board's status
     change. */
  function syncMenus() {
    for (const card of boardsEl.querySelectorAll(".card[data-slug]")) {
      const slug = card.dataset.slug;
      const own = statusOf(slug);
      // The picker hangs off the badge in every catalogue layout and in both
      // group modes: moving a board is a write on the board, not a layout
      // choice. The trigger is the row's own pill, made a button; the pill
      // exists for every viewer, but only a writer gets a menu to open.
      const row = card.querySelector(".status-row[data-slug]") || card.querySelector(".status-row");
      if (!row) continue;
      if (statusesLoaded && statuses.length > 0) paintStatusTrigger(card, row, slug, own);
      let pick = card.querySelector(".status-pick");
      const wanted = canEditStatusesHere() && statusesLoaded && statuses.length > 0;
      if (wanted && !pick) {
        pick = document.createElement("div");
        pick.className = "status-pick";
        pick.hidden = true;
        const menu = document.createElement("div");
        menu.className = "status-menu";
        menu.hidden = true;
        pick.appendChild(menu);
        const row = card.querySelector(".status-row[data-slug]") || card.querySelector(".status-row");
        if (row) row.after(pick);
        else card.querySelector(".body") ? card.querySelector(".body").appendChild(pick) : card.appendChild(pick);
      }
      // the pill stays where it always was: it is the trigger, not a duplicate
      row.hidden = false;
      if (pick) pick.hidden = !wanted;
      const menu = pick && pick.querySelector(".status-menu");
      if (!menu) continue;
      const frag = document.createDocumentFragment();
      // single choice: the radio group is the board's whole status, so picking
      // a row is one PUT and closes the popover
      const addRow = (value, text, checked) => {
        const label = document.createElement("label");
        if (checked) label.dataset.current = "1";
        const box = document.createElement("input");
        box.type = "radio";
        box.name = "status-of-" + slug;
        box.value = value;
        box.checked = checked;
        box.setAttribute("aria-label", text);
        label.appendChild(box);
        label.appendChild(document.createTextNode(text));
        frag.appendChild(label);
      };
      for (const status of statuses) addRow(status.id, status.name, own === status.id);
      menu.replaceChildren(frag);
      menu.hidden = !(openMenu && openMenu.slug === slug);
    }
    // the room pick lives on the same card, so it is rebuilt on the same pass;
    // its own gate is the room count, which may not have changed with a status
    syncRoomPicks();
  }

  /* The badge as the status trigger: clicking it opens the status list right
     under it, so a board's step changes where the step is written. */
  function paintStatusTrigger(card, row, slug, own) {
    const chip = statusChipNode(own, { button: true });
    chip.dataset.slug = slug;
    chip.dataset.role = "status-trigger";
    chip.setAttribute("aria-haspopup", "true");
    chip.setAttribute("aria-expanded", openMenu && openMenu.slug === slug ? "true" : "false");
    chip.setAttribute("aria-label", "สถานะของ " + cardTitle(slug) + " — " + (statusNameOf(own) || "ยังไม่ทราบ"));
    chip.title = "เปลี่ยนสถานะ";
    row.replaceChildren(chip);
    return chip;
  }


  /* ------------------------------------------------------------- tag picker */
  /* A tag menu is a checkbox list, not a radio list: a board carries many
     tags. Tags have no defaults any more, so a room with none offers the way
     to make the first one. */
  function tagListForScope(scope) {
    if (!scope) return [];
    return boardTagsOf(scope.id);
  }

  function scopeHasTag(scope, tagId) {
    return tagListForScope(scope).some((tag) => tag.id === tagId);
  }

  function fillTagMenu(menu, scope, query) {
    menu.dataset.kind = scope.kind;
    menu.dataset.id = scope.id;
    menu.replaceChildren();
    const search = document.createElement("input");
    search.type = "search";
    search.className = "tag-search";
    search.placeholder = "ค้นหา tag";
    search.setAttribute("aria-label", "ค้นหา tag");
    search.value = query || "";
    search.autocomplete = "off";
    search.spellcheck = false;
    const options = document.createElement("div");
    options.className = "tag-options";
    if (!tags.length) {
      const none = document.createElement("div");
      none.className = "tag-empty";
      none.textContent = "ยังไม่มี tag ในห้องนี้ — สร้างได้ที่ “จัดการ tag”";
      options.appendChild(none);
    }
    for (const tag of tags) {
      const label = document.createElement("label");
      label.className = "tag-option";
      label.dataset.tagOption = tag.id;
      const box = document.createElement("input");
      box.type = "checkbox";
      box.dataset.tagId = tag.id;
      box.checked = scopeHasTag(scope, tag.id);
      box.setAttribute("aria-label", tag.name);
      label.appendChild(box);
      const dot = document.createElement("span");
      dot.className = "tag-dot";
      dot.dataset.color = tag.color;
      dot.style.setProperty("--tag", "var(--g-" + tag.color + ")");
      dot.setAttribute("aria-hidden", "true");
      label.appendChild(dot);
      const name = document.createElement("span");
      name.className = "opt-name";
      name.textContent = tag.name;
      label.appendChild(name);
      options.appendChild(label);
    }
    menu.appendChild(search);
    menu.appendChild(options);
    menu.hidden = false;
    search.addEventListener("input", () => {
      const needle = search.value.trim().toLowerCase();
      if (openTagPicker) openTagPicker.query = search.value;
      for (const option of options.querySelectorAll(".tag-option")) {
        const text = (option.querySelector(".opt-name")?.textContent || "").toLowerCase();
        option.hidden = Boolean(needle) && !text.includes(needle);
      }
    });
    if (query) {
      const needle = query.trim().toLowerCase();
      for (const option of options.querySelectorAll(".tag-option")) {
        const text = (option.querySelector(".opt-name")?.textContent || "").toLowerCase();
        option.hidden = Boolean(needle) && !text.includes(needle);
      }
    }
    return search;
  }

  function activePickerState(kind, id, section) {
    return Boolean(
      openTagPicker &&
        openTagPicker.kind === kind &&
        openTagPicker.id === id &&
        (openTagPicker.section || "") === (section || ""),
    );
  }

  function hideTagPopover() {
    if (!tagPopover) return;
    tagPopover.hidden = true;
    tagPopover.replaceChildren();
    delete tagPopover.dataset.kind;
    delete tagPopover.dataset.id;
    delete tagPopover.dataset.section;
  }

  function tagTriggerFor(state) {
    if (!state) return null;
    if (state.trigger && state.trigger.isConnected) return state.trigger;
    const card =
      (state.section &&
        boardsEl.querySelector(
          '.board-section[data-frame="' + safeId(state.section) + '"] .card[data-slug="' + safeId(state.id) + '"]',
        )) ||
      boardsEl.querySelector('.card[data-slug="' + safeId(state.id) + '"]');
    const trigger = card && card.querySelector("button.card-tags");
    if (trigger) state.trigger = trigger;
    return trigger;
  }

  /* Shared placement for the card menus: below the trigger, flipped above
     when there is no room, clamped to the viewport. The panel is fixed, so it
     never adds height to the card or gets clipped by it. */
  function positionFloatingPanel(panel, anchor, { width = 0, maxHeight = 190 } = {}) {
    if (!panel || !anchor) return;
    const rect = anchor.getBoundingClientRect();
    const gutter = 8;
    const gap = 6;
    const w = Math.min(width || Math.max(180, rect.width), window.innerWidth - gutter * 2);
    panel.style.width = w + "px";
    panel.style.maxHeight = Math.min(maxHeight, window.innerHeight - gutter * 2) + "px";
    const h = panel.getBoundingClientRect().height;
    const left = Math.min(Math.max(gutter, rect.left), window.innerWidth - w - gutter);
    let top = rect.bottom + gap;
    if (top + h > window.innerHeight - gutter) {
      const above = rect.top - h - gap;
      top = above >= gutter ? above : Math.max(gutter, window.innerHeight - h - gutter);
    }
    panel.style.left = Math.round(left) + "px";
    panel.style.top = Math.round(top) + "px";
  }

  /* ---- one overflow menu for every card action ---- */
  const cardMenu = document.getElementById("card-menu");
  let cardMenuState = null;
  const CARD_MENU_ICON_NEXT =
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M9 5l7 7-7 7"/></svg>';
  const CARD_MENU_ICON_STATUS =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="8.5"/><path d="M8.2 12.4l2.6 2.6 4.9-5.1"/></svg>';
  const CARD_MENU_ICON_ROOM =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M9.5 4.5v15"/></svg>';
  const CARD_MENU_ICON_LOCK =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="4.5" y="10.5" width="15" height="9.5" rx="2"/><path d="M8 10.5V7.8a4 4 0 0 1 8 0v2.7"/></svg>';

  function canDeleteBoardsHere() {
    return rooms.length === 0 || Boolean(CATALOGUE.canManage);
  }

  function cardMenuTriggerFor(slug, section) {
    if (cardMenuState && cardMenuState.trigger && cardMenuState.trigger.isConnected) {
      return cardMenuState.trigger;
    }
    if (section) {
      const scoped = boardsEl.querySelector(
        '.board-section[data-frame="' + safeId(section) + '"] .card[data-slug="' + safeId(slug) + '"] button.card-menu-btn',
      );
      if (scoped) return scoped;
    }
    return boardsEl.querySelector('.card[data-slug="' + safeId(slug) + '"] button.card-menu-btn');
  }

  /* The panel's own rows: the close path closes on any click outside the menu,
     and a fixed-position panel is a sibling of its trigger, not a child. A
     button inside is still inside for the purpose that matters. */
  /* The panel's own rows: the close path closes on any click outside the menu,
     and a fixed-position panel is a sibling of its trigger, not a child. A
     button inside is still inside for the purpose that matters. */
  function inCardMenu(target) {
    return Boolean(target && target.closest && target.closest("#card-menu"));
  }

  function cardMenuRow({ action, label, icon, hint, dot, danger, checked, value }) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "card-menu-item" + (danger ? " danger" : "");
    row.dataset.action = action;
    if (value !== undefined) row.dataset.value = value;
    // A status write: done on pointerdown, which fires before the panel empties,
    // so the acted-on row never sits in the DOM while the write is in flight.
    if (action === "commit-status" && cardMenuState) {
      row.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        // Let the press finish first: an outside press closes the panel, and an
        // emptied panel would leave the click with nothing to land on. A real
        // pointer always completes its click; keyboard and assistive input may
        // not, so a committed row also lets go of itself.
        closeWhenSettled(row, () => {
          const slug = cardMenuState && cardMenuState.slug;
          if (!slug) return;
          closeCardMenu(false);
          if (value && value !== statusOf(slug)) commitStatus(slug, value);
        });
      });
    }
    row.setAttribute("role", value !== undefined ? "menuitemradio" : "menuitem");
    if (value !== undefined) row.setAttribute("aria-checked", checked ? "true" : "false");
    row.tabIndex = -1;
    if (dot) {
      const mark = document.createElement("span");
      mark.className = "mi-icon";
      mark.appendChild(dotFor(dot));
      row.appendChild(mark);
    } else if (icon) {
      const mark = document.createElement("span");
      mark.className = "mi-icon";
      mark.innerHTML = icon;
      row.appendChild(mark);
    }
    const text = document.createElement("span");
    text.className = "mi-label";
    text.textContent = label;
    row.appendChild(text);
    if (checked) {
      const check = document.createElement("span");
      check.className = "mi-check";
      check.innerHTML = ICONS.check;
      row.appendChild(check);
    } else if (hint) {
      const tail = document.createElement("span");
      tail.className = "mi-hint";
      tail.textContent = hint;
      row.appendChild(tail);
    }
    return row;
  }

  function cardMenuHead(title) {
    const head = document.createElement("div");
    head.className = "card-menu-head";
    const back = document.createElement("button");
    back.type = "button";
    back.className = "card-menu-back";
    back.dataset.action = "back";
    back.setAttribute("role", "menuitem");
    back.setAttribute("aria-label", "กลับไปตัวเลือกกระดาน");
    back.title = "กลับ";
    back.tabIndex = -1;
    back.innerHTML = ICONS.chevron;
    head.appendChild(back);
    const label = document.createElement("span");
    label.textContent = title;
    head.appendChild(label);
    return head;
  }

  /* The status view's columns as menu rows. Only that view carries a status,
     so a Kenban tag column has nothing to move a board between. */
  /* Fill the panel for the current screen: the action list, or one of the
     pickers it drills into. The panel itself never moves out of the DOM. */
  function renderCardMenu() {
    const state = cardMenuState;
    if (!state) return;
    const slug = state.slug;
    cardMenu.replaceChildren();
    cardMenu.dataset.slug = slug;
    cardMenu.dataset.view = state.view;
    if (state.view === "status") {
      cardMenu.appendChild(cardMenuHead("ย้ายไปสถานะ"));
      const current = statusOf(slug);
      for (const status of statuses) {
        cardMenu.appendChild(
          cardMenuRow({
            action: "commit-status",
            value: status.id,
            label: status.name,
            dot: status.color,
            checked: status.id === current,
          }),
        );
      }
      return;
    }
    if (state.view === "room") {
      cardMenu.appendChild(cardMenuHead("ย้ายไปห้อง"));
      for (const room of rooms) {
        if (room.id === currentRoom) continue;
        cardMenu.appendChild(
          cardMenuRow({ action: "move-room", value: room.id, label: room.name, dot: room.color }),
        );
      }
      return;
    }
    // the menu carries the move in every view: a card in the Tag view or a
    // narrow screen has no drag to offer, and the status is the same board field
    if (canManageBoardsHere() && statuses.length) {
      cardMenu.appendChild(
        cardMenuRow({
          action: "open-status",
          label: "ย้ายไปสถานะ",
          icon: CARD_MENU_ICON_STATUS,
          hint: statusNameOf(statusOf(slug)),
        }),
      );
    }
    if (canManageBoardsHere() && rooms.length > 1) {
      cardMenu.appendChild(
        cardMenuRow({
          action: "open-room",
          label: "ย้ายไปห้อง",
          icon: CARD_MENU_ICON_ROOM,
          hint: roomNameOf(currentRoom),
        }),
      );
    }
    if (canManageBoardsHere()) {
      cardMenu.appendChild(cardMenuRow({ action: "rename", label: "เปลี่ยนชื่อ", icon: ICONS.pencil }));
    }
    if (canDeleteBoardsHere()) {
      const sep = document.createElement("div");
      sep.className = "card-menu-sep";
      sep.setAttribute("role", "separator");
      cardMenu.appendChild(sep);
      cardMenu.appendChild(cardMenuRow({ action: "delete", label: "ลบกระดาน", icon: ICONS.trash, danger: true }));
    }
    // A viewer gets no actions at all, but the trigger still opens: say why
    // instead of showing an empty popover that looks broken.
    if (!canManageBoardsHere() && !canDeleteBoardsHere()) {
      const note = document.createElement("div");
      note.className = "card-menu-note";
      note.setAttribute("role", "note");
      note.innerHTML =
        '<span class="mi-icon">' +
        CARD_MENU_ICON_LOCK +
        "</span><span><b>ดูอย่างเดียว</b><small>ไม่มีสิทธิ์แก้ไขหรือย้ายกระดานในห้องนี้</small></span>";
      cardMenu.appendChild(note);
    }
  }

  function focusCardMenuItem(index = 0) {
    const items = [...cardMenu.querySelectorAll('[role="menuitem"], [role="menuitemradio"]')];
    if (!items.length) return;
    const next = Math.max(0, Math.min(items.length - 1, index));
    items[next].focus({ preventScroll: true });
  }

  function placeCardMenu() {
    if (!cardMenuState) return;
    const trigger = cardMenuState.trigger;
    if (!trigger || !trigger.isConnected) {
      closeCardMenu(false);
      return;
    }
    positionFloatingPanel(cardMenu, trigger, { width: 208, maxHeight: 340 });
  }

  function openCardMenu(card, trigger) {
    if (!card || !cardMenu) return;
    closeCardMenu(false);
    cardMenuState = {
      slug: card.dataset.slug,
      trigger: trigger || card.querySelector("button.card-menu-btn"),
      view: "root",
    };
    renderCardMenu();
    cardMenu.hidden = false;
    card.classList.add("menu-open");
    if (cardMenuState.trigger) cardMenuState.trigger.setAttribute("aria-expanded", "true");
    placeCardMenu();
    focusCardMenuItem(0);
  }

  /* A row acts when its press has finished clicking, not when it starts:
     a control that removes itself from the panel mid-press swallows its own
     click, and a mouse press always ends in a click on the same target. */
  function closeWhenSettled(row, commit) {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("click", onClick, true);
      setTimeout(commit, 0);
    };
    /* The panel changes under the pointer between press and release: it
       empties, and is put back by the end of the press. So the event that ends
       the press is often aimed at nothing. What still happens in order is the
       release, then the click, on whatever is under the pointer. The release
       alone is enough: a click always follows a release on the same press, and
       a press whose release was lost still settles after a beat. */
    const onPointerUp = () => finish();
    const onClick = () => finish();
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("click", onClick, true);
    setTimeout(finish, 300);
  }

  /* The test seam: what the panel is showing, for a test that has to drive a
     real pointer, and the pointer-free twin of a pill click (the menu the "ทำ…"
     dialog offers on touch). Both are read-only or call an existing path; the
     tests that name them are the only callers. */
  Object.defineProperty(window, "__boardsTestApi", {
    configurable: true,
    value: Object.freeze({
      cardMenu: () => describeCardMenu(),
      openStatusPicker: (slug) => {
        const card = menuCardFor(slug, "");
        if (!card) return false;
        showMenu(card, statusOf(slug) || "", statusTriggerOf(card));
        return Boolean(cardMenuState);
      },
    }),
  });

  function describeCardMenu() {
    if (!cardMenuState) return { open: false };
    const rect = cardMenu.getBoundingClientRect();
    return {
      open: !cardMenu.hidden,
      slug: cardMenuState.slug,
      view: cardMenuState.view,
      inDocument: document.body.contains(cardMenu),
      box: [rect.left, rect.top, rect.width, rect.height],
      rows: [...cardMenu.querySelectorAll("[data-action]")].map((row) => ({
        action: row.dataset.action,
        value: row.dataset.value === undefined ? null : row.dataset.value,
        box: (() => {
          const r = row.getBoundingClientRect();
          return [r.left, r.top, r.width, r.height];
        })(),
      })),
    };
  }

  function closeCardMenu(refocus) {
    const state = cardMenuState;
    // A row that commits on pointerdown empties the panel before the press
    // finishes travelling, so the click that follows has nowhere to land: the
    // panel is shuffled out of the document and back once the input settles.
    const trigger = state && state.trigger;
    if (!state) return;
    cardMenuState = null;
    cardMenu.hidden = true;
    cardMenu.replaceChildren();
    delete cardMenu.dataset.view;
    for (const card of boardsEl.querySelectorAll(".card.menu-open")) card.classList.remove("menu-open");
    const focusTarget = trigger && trigger.isConnected ? trigger : null;
    if (focusTarget) focusTarget.setAttribute("aria-expanded", "false");
    if (refocus && focusTarget) focusTarget.focus();
    // A press must never take aim at a hidden panel the moment it empties, and
    // real pointer input would land on the page beneath it while it is out of
    // the document; so the panel waits for the end of the input it is in.
    const settle = () => {
      if (!cardMenuState && !document.body.contains(cardMenu)) document.body.appendChild(cardMenu);
      window.removeEventListener("pointerup", settle, true);
    };
    if (!document.body.contains(cardMenu)) {
      window.addEventListener("pointerup", settle, true);
      setTimeout(settle, 0);
    }
  }

  function showCardMenuView(view) {
    if (!cardMenuState) return;
    cardMenuState.view = view;
    renderCardMenu();
    placeCardMenu();
    focusCardMenuItem(0);
  }

  cardMenu.addEventListener("keydown", (event) => {
    const items = [...cardMenu.querySelectorAll('[role="menuitem"], [role="menuitemradio"]')];
    if (!items.length) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeCardMenu(true);
      }
      return;
    }
    const at = items.indexOf(document.activeElement);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeCardMenu(true);
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      const step = event.shiftKey ? -1 : 1;
      const next = (at + step + items.length) % items.length;
      items[next].focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") {
      return;
    }
    event.preventDefault();
    let next = at < 0 ? 0 : at;
    if (event.key === "ArrowDown") next = (at + 1) % items.length;
    else if (event.key === "ArrowUp") next = (at - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else next = items.length - 1;
    items[next].focus();
  });

  cardMenu.addEventListener("click", (event) => {
    // the click bubbles up from a row that is still in the panel: read the panel
    // before the row goes, because an emptied panel has no rows left to read
    if (!cardMenuState) return;
    const row = event.target.closest && event.target.closest("[data-action]");
    if (!row) return;
    event.preventDefault();
    // the pointerdown handler above already committed this row
    if (row.dataset.action === "commit-status") return;
    const state = cardMenuState;
    const action = row.dataset.action;
    if (action === "back") {
      showCardMenuView("root");
      return;
    }
    if (action === "open-status") return showCardMenuView("status");
    if (action === "open-room") return showCardMenuView("room");
    if (action === "move-room") {
      const trigger = state.trigger;
      closeCardMenu(false);
      openMove(state.slug, row.dataset.value, trigger);
      return;
    }
    if (action === "rename") {
      const trigger = state.trigger;
      const title = cardTitle(state.slug);
      closeCardMenu(false);
      openRename(state.slug, title, trigger);
      return;
    }
    if (action === "delete") {
      const trigger = state.trigger;
      closeCardMenu(false);
      openDelete(state.slug, trigger);
    }
  });

  /* The in-card menus are fixed, so they keep their anchor while the page
     scrolls instead of closing under the pointer. */
  function positionOpenCardMenus() {
    for (const card of boardsEl.querySelectorAll(".card.menu-open")) {
      const status = card.querySelector(".status-menu:not([hidden])");
      if (status) positionFloatingPanel(status, openMenu && openMenu.trigger, { width: 220, maxHeight: 260 });
      const room = card.querySelector(".room-pick-menu:not([hidden])");
      if (room) positionFloatingPanel(room, card.querySelector("button.card-room"), { width: 230, maxHeight: 220 });
    }
  }

  /* Anchor the popover under its trigger, flip it above when the bottom of the
     viewport is too close, and keep it inside the side gutters. */
  function positionTagPopover() {
    if (!openTagPicker || !tagPopover || tagPopover.hidden) return;
    const trigger = tagTriggerFor(openTagPicker);
    if (!trigger) {
      hideTagMenus(false);
      return;
    }
    const rect = trigger.getBoundingClientRect();
    const gutter = 8;
    const gap = 6;
    const width = Math.min(280, Math.max(180, window.innerWidth - gutter * 2));
    tagPopover.style.width = width + "px";
    tagPopover.style.maxHeight = Math.min(380, window.innerHeight - gutter * 2) + "px";
    const height = tagPopover.getBoundingClientRect().height;
    let left = Math.min(Math.max(gutter, rect.left), window.innerWidth - width - gutter);
    let top = rect.bottom + gap;
    if (top + height > window.innerHeight - gutter) {
      const above = rect.top - height - gap;
      top = above >= gutter ? above : Math.max(gutter, window.innerHeight - height - gutter);
    }
    tagPopover.style.left = Math.round(left) + "px";
    tagPopover.style.top = Math.round(top) + "px";
  }

  function syncTagPickers() {
    const allowed = canManageBoardsHere() && tagsLoaded;
    let activeTrigger = null;
    for (const pick of boardsEl.querySelectorAll(".tag-pick")) {
      const card = pick.closest(".card");
      if (!card) continue;
      const slug = card.dataset.slug;
      const section = card.dataset.section || "";
      pick.hidden = !allowed;
      const trigger = pick.querySelector("button.card-tags");
      const open = allowed && activePickerState("board", slug, section);
      if (trigger) {
        trigger.setAttribute("aria-expanded", open ? "true" : "false");
        trigger.setAttribute("aria-label", "tag ของ " + cardTitle(slug));
        const lbl = trigger.querySelector(".lbl");
        if (lbl) {
          const count = boardTagsOf(slug).length;
          lbl.textContent = count ? "tag (" + count + ")" : "tag";
        }
        if (open) activeTrigger = trigger;
      }
    }
    if (!allowed || !openTagPicker) {
      hideTagPopover();
      return;
    }
    if (activeTrigger) openTagPicker.trigger = activeTrigger;
    fillTagMenu(
      tagPopover,
      { kind: openTagPicker.kind, id: openTagPicker.id },
      openTagPicker.query || "",
    );
    tagPopover.dataset.section = openTagPicker.section || "";
    positionTagPopover();
    requestAnimationFrame(positionTagPopover);
  }

  function focusTagSearch() {
    const search = tagPopover && tagPopover.querySelector(".tag-search");
    if (search) {
      try { search.focus({ preventScroll: true }); } catch (error) { search.focus(); }
      const end = search.value.length;
      try { search.setSelectionRange(end, end); } catch (error) { /* search inputs vary */ }
    }
  }

  function openTagPickerFor(kind, id, section, focusSearch, trigger) {
    hideMenus(false);
    openTagPicker = {
      kind,
      id,
      section: section || "",
      query: "",
      focus: Boolean(focusSearch),
      trigger: trigger || null,
    };
    syncTagPickers();
    if (focusSearch) focusTagSearch();
  }

  function restoreOpenTagPicker() {
    if (!openTagPicker) return;
    // layout() already rebuilt the popover through syncTagPickers(); this
    // only puts the caret back where the user left it
    if (openTagPicker.focus) focusTagSearch();
    requestAnimationFrame(positionTagPopover);
  }

  function snapshotTagState() {
    const boards = new Map();
    for (const [slug, list] of boardTags) boards.set(slug, list.map((tag) => ({ ...tag })));
    return { boards };
  }

  function restoreTagState(snapshot) {
    boardTags.clear();
    for (const [slug, list] of snapshot.boards) boardTags.set(slug, list.map((tag) => ({ ...tag })));
  }

  function applyBoardTagsFromApi(slug, list) {
    if (!Array.isArray(list)) return;
    boardTags.set(
      slug,
      list.map((tag) => ({
        id: tag.id,
        name: tag.name,
        color: COLORS.includes(tag.color) ? tag.color : "slate",
      })),
    );
  }

  function renderTagViews() {
    syncBarChrome();
    layout();
    applyFilter();
  }

  function tagUrl(scope, tagId) {
    const base = "/api/boards/" + encodeURIComponent(scope.id) + "/tags";
    return tagId ? base + "/" + encodeURIComponent(tagId) : base;
  }

  /* One checkbox is one write. The view changes first, the request follows, and
     a refusal puts the earlier map back and says why. */
  function commitTagToggle(box) {
    const menu = box.closest(".tag-menu");
    if (!menu || tagBusy) {
      if (tagBusy) box.checked = !box.checked;
      return;
    }
    const scope = { kind: "board", id: menu.dataset.id };
    const tag = tagById(box.dataset.tagId);
    if (!tag) return;
    const on = box.checked;
    const snapshot = snapshotTagState();
    if (on) {
      upsertBoardTagLocal(scope.id, tag);
    } else {
      removeBoardTagLocal(scope.id, tag.id);
    }
    renderTagViews();
    tagBusy = true;
    menu.setAttribute("aria-busy", "true");
    box.disabled = true;
    const request = on
      ? apiJson("POST", tagUrl(scope), { tagId: tag.id })
      : apiJson("DELETE", tagUrl(scope, tag.id));
    request
      .then(({ ok, status, data }) => {
        if (!ok) throw new Error(String(status));
        applyBoardTagsFromApi(scope.id, data.tags || []);
        renderTagViews();
        toast(on ? "ติด tag “" + tag.name + "” แล้ว" : "เอา tag “" + tag.name + "” ออกแล้ว");
      })
      .catch((error) => {
        restoreTagState(snapshot);
        renderTagViews();
        toast("บันทึก tag ไม่สำเร็จ — คืนค่าเดิมแล้ว", "error");
      })
      .finally(() => {
        tagBusy = false;
        menu.removeAttribute("aria-busy");
      });
  }

  /* --------------------------------------------------- drag between frames */
  /* A drag carries a board and the frame it started in. The status view is the
     only one where a frame is a status column, so the only one where a drop
     writes anything. */
  function clearDropTargets() {
    for (const section of boardsEl.querySelectorAll(".board-section.drop-target, .board-section.drop-refused")) {
      section.classList.remove("drop-target", "drop-refused");
    }
    for (const card of boardsEl.querySelectorAll(".card.dragging")) card.classList.remove("dragging");
  }

  function dragFrame(event) {
    return event.target.closest ? event.target.closest(".board-section") : null;
  }

  /* Dragging is the status view's alone. By Tag the cards are static, so no
     frame accepts a drop and the drag handlers below never start one. */
  function canDropOnFrame(section) {
    if (!dragState || !section || groupBy !== "status") return false;
    if (section.dataset.sectionKind !== "status") return false;
    return true;
  }

  /* The frame a drag came from stays inert: the column strip marks it as a
     refused place while the card is over it, and a drop there writes nothing. */
  function isOwnFrame(section) {
    return Boolean(dragState && section) && (section.dataset.frame || "") === (dragState.frameKey || "");
  }

  // <details> does not bubble toggle, so the wrapper listens in capture phase.
  // The list is fixed-positioned: the card never grows when it opens.
  boardsEl.addEventListener(
    "toggle",
    (event) => {
      const details = event.target.closest && event.target.closest(".kanban-move");
      if (!details) return;
      const card = details.closest(".card");
      const list = details.querySelector(".kanban-move-list");
      const summary = details.querySelector("summary");
      if (details.open) {
        for (const other of boardsEl.querySelectorAll(".kanban-move[open]")) {
          if (other !== details) other.open = false;
        }
        if (list) list.hidden = false;
        if (card) card.classList.add("kanban-move-open");
        if (list && summary) positionFloatingPanel(list, summary, { width: 220, maxHeight: 220 });
      } else {
        if (list) list.hidden = true;
        if (card) card.classList.remove("kanban-move-open");
      }
    },
    true,
  );

  boardsEl.addEventListener("dragstart", (event) => {
    hideMenus(false);
    const card = event.target.closest && event.target.closest(".card");
    if (!card || !canManageBoardsHere() || groupBy !== "status") return;
    const section = card.closest(".board-section");
    if (!section || section.dataset.sectionKind !== "status") return;
    dragState = {
      slug: card.dataset.slug,
      frameKey: section.dataset.frame || "",
    };
    card.classList.add("dragging");
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      try { event.dataTransfer.setData("text/plain", dragState.slug); } catch (error) { /* old browsers */ }
    }
  });

  boardsEl.addEventListener("dragover", (event) => {
    if (!dragState || !canManageBoardsHere() || groupBy !== "status") return;
    // Near a horizontal edge, keep the column strip moving with the pointer so
    // a drag can reach a column that is off screen.
    if (currentView() === "kanban") {
      const strip = document.getElementById("sections") || boardsEl;
      const box = strip.getBoundingClientRect();
      if (event.clientX > box.right - 90) strip.scrollLeft += 18;
      else if (event.clientX < box.left + 90) strip.scrollLeft -= 18;
    }
    const section = dragFrame(event);
    if (!section || !canDropOnFrame(section)) {
      clearDropTargets();
      return;
    }
    if (isOwnFrame(section)) {
      // highlighted on purpose: the frame answers "here, where it already is"
      // by turning red, and the drop that follows writes nothing
      clearDropTargets();
      section.classList.add("drop-target", "drop-refused");
      return;
    }
    // preventDefault is what makes the section a drop zone at all
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    if (!section.classList.contains("drop-target")) {
      clearDropTargets();
      if (dragState) {
        const source = boardsEl.querySelector('.card[data-slug="' + safeId(dragState.slug) + '"].dragging');
        if (source) source.classList.add("dragging");
      }
      section.classList.add("drop-target");
    }
  });

  boardsEl.addEventListener("dragleave", (event) => {
    const section = dragFrame(event);
    if (!section) return;
    const next = event.relatedTarget;
    if (next && section.contains(next)) return;
    section.classList.remove("drop-target");
  });

  boardsEl.addEventListener("drop", (event) => {
    if (!dragState || !canManageBoardsHere()) return;
    const section = dragFrame(event);
    if (!section || !canDropOnFrame(section)) return;
    event.preventDefault();
    const state = dragState;
    if (isOwnFrame(section)) {
      // the card went back where it was: no write, and the toast says why
      dragState = null;
      clearDropTargets();
      toast("“" + cardTitle(state.slug) + "” อยู่ในคอลัมน์นี้อยู่แล้ว — ไม่ได้ย้าย");
      return;
    }
    dragState = null;
    clearDropTargets();
    commitStatus(state.slug, section.dataset.frame || "");
  });

  boardsEl.addEventListener("dragend", () => {
    dragState = null;
    clearDropTargets();
  });

  /* The "ย้ายไป…" disclosure is the drop without a pointer drag. It reuses the
     same commit path, so the optimistic move, the toast and the rollback are
     exactly the ones a drag gets. */
  boardsEl.addEventListener("click", (event) => {
    const item = event.target.closest && event.target.closest(".kanban-move-list button");
    if (!item) return;
    const card = item.closest(".card");
    const details = item.closest(".kanban-move");
    if (details) details.open = false;
    if (!card || groupBy !== "status" || !canManageBoardsHere()) return;
    const to = item.dataset.moveTo || "";
    if ((statusOf(card.dataset.slug) || "") === to) return;
    commitStatus(card.dataset.slug, to);
  });
  // one disclosure at a time, like the other popovers
  boardsEl.addEventListener(
    "toggle",
    (event) => {
      const open = event.target.closest && event.target.closest(".kanban-move");
      if (!open || !open.open) return;
      for (const other of boardsEl.querySelectorAll(".kanban-move[open]")) {
        if (other !== open) other.open = false;
      }
    },
    true,
  );

  /* Choosing a row (or dropping a card) is the board's whole status: one PUT
     with statusId, the popover closes at once, and the card moves to its new
     section. Every board keeps a status, so there is no null to write. A
     failed write puts the status back and says so. */
  function commitStatus(slug, nextId, message) {
    const before = statusOf(slug);
    const title = cardTitle(slug);
    if (!nextId || !statusById(nextId) || before === nextId) return;
    boardStatus.set(slug, nextId);
    hideMenus(false);
    layout();
    applyFilter();
    const applyBoards = (list) => {
      // the answer carries the room's boards; take the status of this one so a
      // move made elsewhere in the same second is not lost
      if (!Array.isArray(list)) return;
      for (const board of list) {
        if (!board || !board.slug) continue;
        if (board.slug === slug) continue;
        if (board.statusId) boardStatus.set(board.slug, board.statusId);
        else boardStatus.delete(board.slug);
      }
    };
    apiJson("PUT", "/api/boards/" + encodeURIComponent(slug) + "/status", { statusId: nextId })
      .then(({ ok, status, data }) => {
        if (!ok) throw new Error(String(status));
        applyBoards(data && data.boards);
        layout();
        applyFilter();
        const picked = statusById(nextId);
        toast(message || "ตั้งสถานะของ “" + title + "” เป็น " + picked.name);
      })
      .catch((error) => {
        // put back what the server still holds, then re-render from it
        if (before) boardStatus.set(slug, before);
        else boardStatus.delete(slug);
        layout();
        applyFilter();
        const status = Number(error && error.message) || 0;
        toast(
          status === 404
            ? "ไม่พบสถานะหรือกระดานนี้แล้ว — ยังไม่ได้บันทึก"
            : "บันทึกสถานะไม่สำเร็จ (เซิร์ฟเวอร์ไม่รับค่า)",
          "error",
        );
      });
  }

  /* ---------------------------------------------------------------- layout */
  // Kanban columns read like a board: the freshest work sits at the top.
  // Everywhere else keeps the catalogue's own order.
  function newestFirst(slugs) {
    if (currentView() !== "kanban") return slugs;
    const updated = (slug) => Number(prototypes.get(slug)?.dataset.updated) || 0;
    return slugs.slice().sort((a, b) => updated(b) - updated(a));
  }

  // Cards are laid out into one section per status
  // section. A board has at most one status, so it appears in exactly one
  // section (or under the none key). The master nodes stay detached.
  /* A status view without a status list is not the layout: before the list
     answers (or after a build that shipped no statuses) the flat grid below
     would file every board under สถานะไม่ทราบ. Show the flat grid while the
     load is out, then lay out again once it answers. */
  const statusListPending = () => groupBy === "status" && !statusesLoaded && !statuses.length;

  /* One frame for one status: head (dot, name, count, fold toggle) and an empty
     grid the caller fills. The status view and the Tag view share it, so a
     column looks and folds the same whichever way the room is grouped. */
  function statusSectionNode(column, cards) {
    const key = column.id;
    const section = document.createElement("section");
    section.className = "board-section";
    if (column.none) section.classList.add("none");
    section.dataset.frame = key;
    section.dataset.sectionKind = "status";
    section.dataset.name = column.name;
    if (column.id) {
      section.dataset.status = column.id;
      section.dataset.statusColor = column.color;
    }
    const head = document.createElement("div");
    head.className = "sect-head";
    head.appendChild(dotFor(column.none ? "slate" : column.color));
    const name = document.createElement("h2");
    name.className = "sect-name";
    name.textContent = column.name;
    head.appendChild(name);
    const total = document.createElement("span");
    total.className = "sect-count";
    total.textContent = String((cards || []).length);
    head.appendChild(total);
    const toggle = document.createElement("button");
    toggle.className = "sect-toggle";
    toggle.type = "button";
    toggle.dataset.act = "section-toggle";
    toggle.dataset.frame = key;
    toggle.setAttribute("aria-expanded", "true");
    toggle.title = "หุบกรอบนี้";
    toggle.setAttribute("aria-label", "หุบกรอบ " + column.name);
    toggle.innerHTML = ICONS.chevron;
    head.prepend(toggle);
    section.appendChild(head);
    const gridBox = document.createElement("div");
    gridBox.className = "grid";
    gridBox.id = "grid-" + key.replace(/[^A-Za-z0-9_-]/g, "_");
    toggle.setAttribute("aria-controls", gridBox.id);
    section.appendChild(gridBox);
    // A folded frame is a stacked-view idea. In Kanban the frame is a column,
    // never folded (its toggle is hidden), so it is built open — otherwise a
    // fold kept from the card view would leave the column with no cards at all.
    section.dataset.collapsed = "0";
    if (currentView() !== "kanban") applyCollapsed(section);
    return section;
  }

  let layoutGen = 0;
  /* Tag view: the status column sets the frame loop draws before the tag ones */
  let statusSlots = null;
  function layout() {
    layoutGen += 1;
    if (cardMenuState) {
      closeCardMenu(false);
    }
    const slugs = [...prototypes.keys()];
    const kanban = currentView() === "kanban";
    // Kanban always keeps its columns, even an empty one: an empty
    // board is still a place to drop work. The other views keep the frames too,
    // because the status view is what a reader opens the page in.
    const statusFrames = groupBy === "status" && (statusesLoaded || statuses.length > 0);
    // a room without tags still groups by status when the reader asks for tags:
    // the status column sets the page, like the status view does
    const tagFrames = groupBy === "tag" && (tagsLoaded || tags.length > 0 || statusesLoaded || statuses.length > 0);
    /* no statuses to draw at all: keep the original flat grid and its id, so a
       room whose status API failed still shows every board */
    if (!statusFrames && !tagFrames) {
      const flat = document.createElement("div");
      flat.className = "grid";
      flat.id = "grid";
      for (const slug of slugs) {
        const card = cardCopy(slug, "");
        if (card) flat.appendChild(card);
      }
      let box = document.getElementById("sections");
      if (!box) {
        box = document.createElement("div");
        box.id = "sections";
      }
      boardsEl.replaceChildren(box);
      box.replaceChildren(flat);
      syncMenus();
      syncTagPickers();
      paintTagChips();
      renderChips();
      renderTagFilterChips();
      restoreOpenMenu();
      restoreOpenTagPicker();
      restoreOpenRoomPick();
      return;
    }
    const frag = document.createDocumentFragment();
    if (statusFrames) {
      const keys = statusColumns().map((column) => column.id);
      const buckets = new Map();
      for (const key of keys) buckets.set(key, []);
      // every board has a status, so nothing can fall outside a column; one that
      // still does (a board whose status vanished behind this page's back) stays
      // in the first column rather than opening an empty one
      const first = keys[0] || "";
      for (const slug of slugs) {
        const own = statusOf(slug);
        if (own && buckets.has(own)) buckets.get(own).push(slug);
        else if (buckets.has(first)) buckets.get(first).push(slug);
      }
      for (const column of statusesInFrameOrder(keys)) {
        const key = column.id;
        const section = statusSectionNode(column, buckets.get(key));
        const gridBox = section.querySelector(".grid");
        for (const slug of newestFirst(buckets.get(key))) {
          const card = cardCopy(slug, key);
          if (card) gridBox.appendChild(card);
        }
        frag.appendChild(section);
      }
    } else {
      /* ดูตาม Tag: one frame per tag the room has, plus ไม่มี tag. A board with
         several tags appears in each of those frames on purpose. In Kanban
         only the tags flagged as columns get a frame; a board whose tags are
         all off-column has no column and reads as ไม่มี tag. Nothing here is
         draggable — the status view is the only place a card moves. */
      const columnTags = kanban ? tags.filter((tag) => tag.kanban) : tags;
      const columnIds = new Set(columnTags.map((tag) => tag.id));
      const keys = columnTags.map((tag) => "tag:" + tag.id);
      const buckets = new Map();
      for (const key of keys) buckets.set(key, []);
      const noTagBoards = [];
      for (const slug of slugs) {
        const ids = [...new Set(boardTagsOf(slug).map((tag) => tag.id))].filter(
          (id) => tagById(id) && (!kanban || columnIds.has(id)),
        );
        if (!ids.length) {
          noTagBoards.push(slug);
          continue;
        }
        for (const id of ids) {
          const key = "tag:" + id;
          if (buckets.has(key)) buckets.get(key).push(slug);
        }
      }
      const sections = columnTags.map((tag) => ({
        key: "tag:" + tag.id,
        tag,
        label: tag.name,
        color: tag.color,
        boards: buckets.get("tag:" + tag.id) || [],
      }));
      sections.push({ key: "__notag__", tag: null, label: "ไม่มี tag", color: "slate", boards: noTagBoards });
      // สถานะ stands first, as its own column set: the room's statuses in their
      // order, with the boards that carry no tag in the status each one sits in,
      // and a status nobody is in left open so it still says its place.
      statusSlots = null;
      if (!kanban && groupBy === "tag") {
        const byStatus = new Map();
        for (const slug of slugs) {
          const own = statusOf(slug) || "";
          if (!byStatus.has(own)) byStatus.set(own, []);
          byStatus.get(own).push(slug);
        }
        const slotSections = statusColumns().map((column) => ({
          key: "status:" + column.id,
          column,
          boards: byStatus.get(column.id) || [],
        }));
        const columnIds = new Set(statusColumns().map((column) => column.id));
        const stray = [];
        for (const [own, list] of byStatus) if (!columnIds.has(own)) stray.push(...list);
        if (stray.length) {
          const first = slotSections[0];
          if (first) first.boards = first.boards.concat(stray);
        }
        statusSlots = slotSections;
      }
      for (const item of statusSlots || []) {
        const section = statusSectionNode(item.column, item.boards);
        section.dataset.statusSlot = "1";
        if (!kanban) {
          const gridBox = section.querySelector(".grid");
          for (const slug of newestFirst(item.boards)) {
            const card = cardCopy(slug, item.key);
            if (card) gridBox.appendChild(card);
          }
        }
        frag.appendChild(section);
      }
      for (const item of sections) {
        const section = document.createElement("section");
        section.className = "board-section";
        section.dataset.frame = item.key;
        section.dataset.sectionKind = "tag";
        section.dataset.name = item.label;
        if (item.tag) {
          section.dataset.tag = item.tag.id;
          section.dataset.tagColor = item.tag.color;
        }
        const head = document.createElement("div");
        head.className = "sect-head";
        const swatch = document.createElement("span");
        swatch.className = "tag-sect-swatch";
        swatch.dataset.color = item.color;
        swatch.style.setProperty("--tag", "var(--g-" + item.color + ")");
        swatch.setAttribute("aria-hidden", "true");
        head.appendChild(swatch);
        const name = document.createElement("h2");
        name.className = "sect-name";
        name.textContent = item.label;
        head.appendChild(name);
        const total = document.createElement("span");
        total.className = "sect-count";
        total.textContent = String(item.boards.length);
        head.appendChild(total);
        const toggle = document.createElement("button");
        toggle.className = "sect-toggle";
        toggle.type = "button";
        toggle.dataset.act = "section-toggle";
        toggle.dataset.frame = item.key;
        toggle.setAttribute("aria-expanded", "true");
        toggle.title = "หุบกรอบนี้";
        toggle.setAttribute("aria-label", "หุบกรอบ " + item.label);
        toggle.innerHTML = ICONS.chevron;
        head.prepend(toggle);
        section.appendChild(head);
        const gridBox = document.createElement("div");
        gridBox.className = "grid";
        gridBox.id = "grid-" + item.key.replace(/[^A-Za-z0-9_-]/g, "_");
        toggle.setAttribute("aria-controls", gridBox.id);
        for (const slug of newestFirst(item.boards)) {
          const card = cardCopy(slug, item.key);
          if (card && item.tag) card.dataset.fromTag = item.tag.id;
          if (card) gridBox.appendChild(card);
        }
        section.appendChild(gridBox);
        applyCollapsed(section);
        frag.appendChild(section);
      }
    }
    let box = document.getElementById("sections");
    if (!box) {
      box = document.createElement("div");
      box.id = "sections";
    }
    boardsEl.replaceChildren(box);
    box.replaceChildren(frag);
    syncMenus();
    syncTagPickers();
    paintTagChips();
    renderChips();
    renderTagFilterChips();
    renderTypeChips();
    restoreOpenMenu();
    restoreOpenTagPicker();
    restoreOpenRoomPick();
  }

  function syncChipScroll() {
    for (const scroll of document.querySelectorAll(".chip-scroll")) {
      scroll.dataset.overflow = scroll.scrollWidth > scroll.clientWidth + 1 ? "1" : "0";
    }
  }

  /* The bar's ชนิด row: the same choice as the header's segmented control,
     so a bar fold leaves nothing to filter by outside the bar. */
  const TYPE_CHIPS = [
    { id: "all", name: "ทั้งหมด" },
    { id: "excalidraw", name: "Excalidraw" },
    { id: "drawdb", name: "drawDB" },
  ];

  function renderTypeChips() {
    const box = document.getElementById("type-chips");
    if (!box) return;
    const frag = document.createDocumentFragment();
    for (const type of TYPE_CHIPS) {
      const chip = document.createElement("button");
      chip.className = "chip";
      chip.dataset.testid = "type-chip";
      chip.type = "button";
      chip.dataset.type = type.id;
      chip.title = type.name;
      chip.setAttribute("aria-pressed", activeType === type.id ? "true" : "false");
      chip.textContent = type.name;
      frag.appendChild(chip);
    }
    box.replaceChildren(frag);
  }

  const typeChipsEl = document.getElementById("type-chips");
  if (typeChipsEl) {
    typeChipsEl.addEventListener("click", (event) => {
      const chip = event.target.closest(".chip[data-type]");
      if (!chip) return;
      const next = chip.dataset.type;
      activeType = next === "excalidraw" || next === "drawdb" ? next : "all";
      const typeFilterBox = document.getElementById("type-filter");
      if (typeFilterBox) {
        for (const other of typeFilterBox.querySelectorAll(".type-btn")) {
          other.setAttribute("aria-pressed", other.dataset.type === activeType ? "true" : "false");
        }
      }
      renderTypeChips();
      applyFilter();
    });
  }

  /* The status filter row: "ทั้งหมด" plus one chip per status and one for
     a status. The count is how many boards a real drop would put there. */
  function renderChips() {
    const frag = document.createDocumentFragment();
    const all = document.createElement("button");
    all.className = "chip";
    all.dataset.testid = "status-chip";
    all.type = "button";
    all.dataset.status = "all";
    all.title = "ทุกสถานะ";
    all.setAttribute("aria-pressed", activeStatus === "all" ? "true" : "false");
    all.textContent = "ทั้งหมด ";
    const total = document.createElement("span");
    total.className = "n";
    total.textContent = String(prototypes.size);
    all.appendChild(total);
    frag.appendChild(all);
    for (const column of statusColumns()) {
      const chip = document.createElement("button");
      chip.className = "chip";
      chip.dataset.testid = "status-chip";
      chip.type = "button";
      chip.dataset.status = column.id;
      chip.title = column.name;
      if (column.none) chip.dataset.none = "1";
      chip.setAttribute("aria-pressed", activeStatus === column.id ? "true" : "false");
      chip.appendChild(dotFor(column.none ? "slate" : column.color));
      const name = document.createElement("span");
      name.className = "chip-name";
      name.textContent = column.name;
      chip.appendChild(name);
      const n = document.createElement("span");
      const count = statusCountIn(column.id);
      n.className = "n" + (count ? "" : " zero");
      n.textContent = String(count);
      chip.appendChild(n);
      frag.appendChild(chip);
    }
    statusChipsEl.replaceChildren(frag);
    syncChipScroll();
  }

  function effectiveTagCount(tagId) {
    let n = 0;
    for (const slug of prototypes.keys()) if (hasTag(slug, tagId)) n += 1;
    return n;
  }

  function renderTagFilterChips() {
    if (!tags.length) {
      tagbar.hidden = groupBy !== "tag";
      tagChipsEl.replaceChildren();
      syncChipScroll();
      return;
    }
    tagbar.hidden = false;
    const frag = document.createDocumentFragment();
    const all = document.createElement("button");
    all.className = "tag-filter-chip";
    all.type = "button";
    all.dataset.tag = "all";
    all.setAttribute("aria-pressed", activeTag === "all" ? "true" : "false");
    all.textContent = "ทั้งหมด ";
    const total = document.createElement("span");
    total.className = "n";
    total.textContent = String(prototypes.size);
    all.appendChild(total);
    frag.appendChild(all);
    for (const tag of tags) {
      const chip = document.createElement("button");
      chip.className = "tag-filter-chip";
      chip.type = "button";
      chip.dataset.tag = tag.id;
      chip.title = tag.name;
      chip.setAttribute("aria-pressed", activeTag === tag.id ? "true" : "false");
      const dot = document.createElement("span");
      dot.className = "tag-dot";
      dot.dataset.color = tag.color;
      dot.style.setProperty("--tag", "var(--g-" + tag.color + ")");
      dot.setAttribute("aria-hidden", "true");
      chip.appendChild(dot);
      const name = document.createElement("span");
      name.className = "chip-name";
      name.textContent = tag.name;
      chip.appendChild(name);
      const n = document.createElement("span");
      const count = effectiveTagCount(tag.id);
      n.className = "n" + (count ? "" : " zero");
      n.textContent = String(count);
      chip.appendChild(n);
      frag.appendChild(chip);
    }
    tagChipsEl.replaceChildren(frag);
    syncChipScroll();
  }

  /* ---------------------------------------------------------------- filter */
  /* The one rule for "does this board answer what is being asked": the box in
     the header (this room), the status and tag chips, the kind filter and the
     cross-room search panel all narrow the same grid through it. */
  function boardMatches(card, needle) {
    const slug = card.dataset.slug;
    const hit = !needle || (searchText.get(slug) || "").includes(needle);
    // chips filter by the board's own status, not by the frame it is drawn
    // in: in tag mode the same board can sit in several frames
    const inChip = activeStatus === "all" || (statusOf(slug) || "") === activeStatus;
    const inTag = activeTag === "all" || hasTag(slug, activeTag);
    const inType = activeType === "all" || (card.dataset.type || "excalidraw") === activeType;
    // a board opened from the search panel outlives its room's page, so only
    // results picked while the panel has results on screen narrow further
    const inSearch = !searchFilter || searchFilter.has(slug);
    return hit && inChip && inTag && inType && inSearch;
  }

  function applyFilter() {
    const needle = q.value.trim().toLowerCase();
    // ค้นหาต้องกางให้เห็นของที่เจอ — ปล่อยว่างแล้วกลับไปหุบตามที่ตั้งไว้
    const sectionsBox = document.getElementById("sections");
    if (sectionsBox) sectionsBox.classList.toggle("searching", Boolean(needle));
    const shown = new Set();
    for (const card of cards()) {
      card.hidden = !boardMatches(card, needle);
      if (!card.hidden) shown.add(card.dataset.slug);
    }
    for (const section of boardsEl.querySelectorAll(".board-section")) {
      const seen = new Set();
      let visible = 0;
      for (const card of section.querySelectorAll(".card")) {
        if (card.hidden || seen.has(card.dataset.slug)) continue;
        seen.add(card.dataset.slug);
        visible += 1;
      }
      // a Kanban column and a status frame stay on screen when empty: both are
      // still a drop target, and one frame per status is the point of the view
      const keepsEmpty = currentView() === "kanban" || section.dataset.sectionKind === "status";
      section.hidden = !keepsEmpty && visible === 0;
      const total = section.querySelector(".sect-count");
      if (total) total.textContent = String(visible);
    }
    const scoped = Boolean(needle) || activeStatus !== "all" || activeTag !== "all" || activeType !== "all" || Boolean(searchFilter);
    count.textContent = scoped
      ? shown.size + " จาก " + prototypes.size
      : prototypes.size + " กระดาน";
    updateEmpty(shown);
    // the folded bar mirrors the chip row: filter dot, or the status name itself
    syncBarChrome();
    // how many tiles a section is left with decides the spans, so every path
    // that can change what is visible ends here
    syncBento();
    // a filtered-out card keeps its picker's menu closed but its trigger fresh
    if (openMenu && shown.size && !shown.has(openMenu.slug)) hideMenus(false);
    syncMenus();
  }

  /* ------------------------------------------------------- search all rooms */
  /* The room filter above only knows the boards of this page. This one asks the
     server, which applies the same read rule the rail uses, so a board that
     lives in a room the caller cannot read never comes back at all. */
  const SEARCH_DEBOUNCE = 160;
  const searchBox = document.getElementById("side-search");
  const searchInput = document.getElementById("search-input");
  const searchPanel = document.getElementById("search-panel");
  const searchToggle = document.getElementById("search-toggle");
  const searchScrim = document.getElementById("search-scrim");
  const canSearch = CATALOGUE.rooms.length > 0 && !CATALOGUE.noneMode;
  let searchTimer = 0;
  let searchSerial = 0;
  let searchHits = [];
  let searchCursor = -1;
  let searchSeq = 0;
  let searchShown = false;

  function searchSheet() {
    return searchBox && searchBox.dataset.sheet === "1";
  }

  function drawerOpenNow() {
    return document.body.dataset.drawer === "open";
  }

  /* The rail is a scrolling box and clipped its desktop panel at 240px. The
     panel therefore leaves the rail for <body> while open; the field's own rect
     anchors it, then the box is clamped to the viewport. The phone sheet keeps
     the panel in normal flow, so this only runs wide. */
  function placeSearchPanel() {
    if (!searchPanel) return;
    if (window.innerWidth <= 900) {
      // the phone sheet owns the panel; a static box belongs inside the sheet
      if (searchBox && searchPanel.parentElement !== searchBox) searchBox.appendChild(searchPanel);
      return;
    }
    // Chrome still clips a fixed box by the rail's overflow:auto, so the panel
    // has to leave the rail entirely and live on <body>.
    if (searchPanel.parentElement !== document.body) document.body.appendChild(searchPanel);
  }

  function positionSearchPanel() {
    if (!searchPanel || searchPanel.hidden) return;
    placeSearchPanel();
    if (window.innerWidth <= 900) return;
    const anchor = (searchBox && searchBox.querySelector(".side-search-field")) || searchInput;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const width = Math.min(440, window.innerWidth - 16);
    const left = Math.max(8, Math.min(Math.round(rect.left), window.innerWidth - width - 8));
    const top = Math.round(rect.bottom + 6);
    const maxHeight = Math.max(120, Math.min(440, window.innerHeight - top - 8));
    searchPanel.style.setProperty("--search-panel-left", left + "px");
    searchPanel.style.setProperty("--search-panel-top", top + "px");
    searchPanel.style.setProperty("--search-panel-width", width + "px");
    searchPanel.style.setProperty("--search-panel-max-height", maxHeight + "px");
  }

  /* Under 900px the box lives in the header sheet if the rail is not open: the
     same field and panel, pinned under the header, so search never opens the
     room drawer first. Closed, it goes back inside the rail. */
  const sideSearchBox = searchBox && searchBox.parentElement;

  function placeSearchField() {
    if (!searchBox || !sideSearchBox) return;
    if (searchSheet() && drawerOpenNow()) {
      delete searchBox.dataset.sheet;
      sideSearchBox.insertBefore(searchBox, sideSearchBox.firstChild);
      if (searchScrim) searchScrim.hidden = true;
      return;
    }
    if (!searchSheet() && window.innerWidth <= 900 && document.getElementById("sidebar") && !drawerOpenNow()) {
      searchBox.dataset.sheet = "1";
      document.body.appendChild(searchBox);
      if (searchScrim) searchScrim.hidden = !searchShown;
    }
  }

  function foldText(text) {
    return String(text == null ? "" : text).replace(/[a-z]/g, (ch) => ch.toUpperCase()).toLowerCase();
  }

  /* The catalogue script is its own scope: escapeHtml above is node-side only,
     so the panel brings its own copy before it writes any title into HTML. */
  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  /* The footer tip names real key caps. A template literal keeps the tags out
     of the source, because the client script has no room for a broken regex. */
  function escapeTip(parts) {
    return parts
      .map((part) => (part.key ? '<kbd data-key="' + escapeHtml(part.key) + '">' + escapeHtml(part.key) + "</kbd>" : escapeHtml(part)))
      .join("");
  }

  /* The server says which field answered and where, so the panel marks the same
     letters it ranked on instead of hunting the title. */
  function markText(text, at, length) {
    const raw = String(text == null ? "" : text);
    if (typeof at !== "number" || at < 0 || !length) return escapeHtml(raw);
    const flat = foldText(raw);
    if (at + length > flat.length) return escapeHtml(raw);
    const end = at + length;
    return escapeHtml(raw.slice(0, at)) + '<mark class="search-mark">' + escapeHtml(raw.slice(at, end)) + "</mark>" + escapeHtml(raw.slice(end));
  }

  /* Which of a hit's texts the server ranked on: "title", "status" or "tag",
     with the offset inside that text. */
  function hitMatch(hit) {
    const match = hit && hit.match ? hit.match : null;
    if (!match || !match.field) return null;
    return { field: match.field, at: Number(match.at), length: Number(match.length) };
  }

  function typeIcon(type) {
    return type === "drawdb"
      ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><path d="M10 6.5h4.5a2.5 2.5 0 0 1 2.5 2.5v5"/><path d="M6.5 10v4.5a2.5 2.5 0 0 0 2.5 2.5h5"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 17.5L9 6l5.5 11"/><path d="M5.8 13.5h6.4"/><path d="M17 10.5v5a2 2 0 0 0 2 2h1"/></svg>';
  }

  function searchRoomLabel(hit) {
    return hit.roomName || "ห้อง";
  }

  function paintSearch() {
    if (!searchPanel) return;
    const grouped = new Map();
    for (const hit of searchHits) {
      if (!grouped.has(hit.roomId)) grouped.set(hit.roomId, { name: searchRoomLabel(hit), hits: [] });
      grouped.get(hit.roomId).hits.push(hit);
    }
    const parts = [];
    let index = 0;
    for (const bucket of grouped.values()) {
      parts.push('<div class="search-room">');
      parts.push('<div class="search-room-name"><span>' + escapeHtml(bucket.name) + '</span><span class="search-room-count">' + bucket.hits.length + "</span></div>");
      for (const hit of bucket.hits) {
        const title = hit.title || "ไม่มีชื่อ";
        const match = hitMatch(hit);
        const titleMark = match && match.field === "title" ? markText(title, match.at, match.length) : escapeHtml(title);
        const statusMark =
          match && match.field === "status" && hit.statusName ? markText(hit.statusName, match.at, match.length) : escapeHtml(hit.statusName || "");
        const tags = Array.isArray(hit.tags) ? hit.tags : [];
        // a tag match only ever ranks on the first tag that answered
        let tagMarked = false;
        const tagHtml = tags.map((tag) => {
          const needle = foldText(hit.q);
          const at = match && match.field === "tag" && !tagMarked && needle ? foldText(tag.name).indexOf(needle) : -1;
          if (at >= 0) tagMarked = true;
          const label = at >= 0 ? markText(tag.name, at, needle.length) : escapeHtml(tag.name);
          return '<span class="search-hit-tag" title="แท็ก">' + label + "</span>";
        }).join("");
        const meta = (hit.statusName ? '<span class="search-hit-status" title="สถานะ">' + statusMark + "</span>" : "") + tagHtml;
        const href = "/" + (hit.type === "drawdb" ? "d" : "b") + "/" + encodeURIComponent(hit.id);
        parts.push(
          '<a class="search-hit" id="search-hit-' + index + '" role="option" aria-selected="false" href="' + escapeHtml(href) + '" data-index="' + index + '" data-title="' + escapeHtml(title) + '">' +
            '<span class="search-type" title="' + (hit.type === "drawdb" ? "ไดอะแกรม" : "กระดานวาด") + '">' + typeIcon(hit.type) + "</span>" +
            '<span class="search-hit-body"><span class="search-hit-title">' + titleMark + '</span>' + (meta ? '<span class="search-hit-meta">' + meta + "</span>" : "") + "</span>" +
          "</a>"
        );
        index += 1;
      }
      parts.push("</div>");
    }
    const qNow = searchInput ? searchInput.value.trim() : "";
    if (!qNow) {
      searchPanel.innerHTML = "";
      return;
    }
    if (!searchHits.length) {
      searchPanel.innerHTML = searchSeq < searchSerial ? '<div class="search-loading">กำลังค้น…</div>' : '<div class="search-empty"><q>' + escapeHtml(qNow) + "</q> ไม่พบบอร์ดที่ตรงกับคำนี้</div>";
    } else {
      searchPanel.innerHTML = parts.join("") + '<div class="search-foot"><span class="search-foot-sort">เรียงตามความใกล้เคียงกับคำค้น</span><span class="search-foot-keys">' + escapeTip([{ key: "↑" }, " ", { key: "↓" }, " เลื่อน · ", { key: "Enter" }, " เปิด · ", { key: "Esc" }, " ปิด"]) + "</span></div>";
    }
    setCursor(searchCursor);
  }

  function setCursor(at) {
    const rows = searchPanel ? [...searchPanel.querySelectorAll(".search-hit")] : [];
    searchCursor = rows.length ? Math.max(0, Math.min(at, rows.length - 1)) : -1;
    rows.forEach((row, index) => {
      const on = index === searchCursor;
      row.setAttribute("aria-selected", on ? "true" : "false");
      if (!on) return;
      row.scrollIntoView({ block: "nearest" });
    });
    if (searchInput) {
      if (searchCursor >= 0) searchInput.setAttribute("aria-activedescendant", "search-hit-" + searchCursor);
      else searchInput.removeAttribute("aria-activedescendant");
    }
  }

  function closeSearch({ restore } = {}) {
    searchShown = false;
    searchSerial += 1;
    clearTimeout(searchTimer);
    searchTimer = 0;
    if (searchPanel) {
      searchPanel.hidden = true;
      searchPanel.innerHTML = "";
    }
    if (searchScrim) searchScrim.hidden = true;
    if (searchInput) {
      searchInput.setAttribute("aria-expanded", "false");
      searchInput.removeAttribute("aria-activedescendant");
      if (restore !== false) searchInput.value = "";
    }
    searchHits = [];
    searchCursor = -1;
    if (searchBox && searchBox.dataset.sheet === "1" && searchBox.parentElement === document.body) {
      searchBox.removeAttribute("data-sheet");
      if (sideSearchBox) sideSearchBox.insertBefore(searchBox, sideSearchBox.firstChild);
    }
    if (searchToggle) searchToggle.setAttribute("aria-expanded", "false");
    if (document.body.dataset.roomScope) delete document.body.dataset.roomScope;
  }

  function openSearchResults() {
    if (!searchPanel) return;
    searchShown = true;
    searchPanel.hidden = false;
    positionSearchPanel();
    if (searchInput) searchInput.setAttribute("aria-expanded", "true");
    if (searchScrim && searchBox && searchBox.dataset.sheet === "1") searchScrim.hidden = false;
  }

  function renderSearch() {
    const qNow = searchInput ? searchInput.value.trim() : "";
    const serial = ++searchSerial;
    clearTimeout(searchTimer);
    searchTimer = 0;
    if (!qNow) {
      searchHits = [];
      searchCursor = -1;
      if (searchPanel) searchPanel.hidden = true;
      if (searchInput) searchInput.setAttribute("aria-expanded", "false");
      if (document.body.dataset.roomScope) delete document.body.dataset.roomScope;
      if (searchScrim) searchScrim.hidden = true;
      return;
    }
    searchSeq = serial;
    searchHits = [];
    searchCursor = -1;
    openSearchResults();
    if (searchPanel) searchPanel.innerHTML = '<div class="search-loading">กำลังค้น…</div>';
    fetch("/api/search?q=" + encodeURIComponent(qNow), { headers: { accept: "application/json" }, credentials: "same-origin" })
      .then((res) => {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then((body) => {
        // a slower answer for an older word never lands on top of a newer one
        if (serial !== searchSerial) return;
        if (!searchInput || searchInput.value.trim() !== qNow) return;
        searchHits = Array.isArray(body && body.boards) ? body.boards : [];
        searchHits.forEach((hit) => { hit.q = qNow; });
        if (canNarrowGrid()) narrowGrid();
        paintSearch();
        if (searchHits.length) setCursor(0);
      })
      .catch((error) => {
        if (serial !== searchSerial) return;
        console.warn("search failed", error);
        searchHits = [];
        if (searchPanel) searchPanel.innerHTML = '<div class="search-empty">ค้นไม่สำเร็จ — ลองอีกครั้ง</div>';
      });
  }

  /* Picking a result from another room has nothing to do with this page, so the
     grid stays as it is; a result that lives here narrows the grid behind the
     panel, which makes it obvious which card is about to open. */
  function canNarrowGrid() {
    return searchHits.every((hit) => hit.roomId === currentRoom);
  }

  function narrowGrid() {
    document.body.dataset.roomScope = "1";
    searchFilter = new Set(searchHits.map((hit) => slugForSearch(hit)).filter(Boolean));
    if (searchFilter.size) applyFilter();
    else {
      searchFilter = null;
      if (document.body.dataset.roomScope) delete document.body.dataset.roomScope;
      applyFilter();
    }
  }

  function slugForSearch(hit) {
    const id = String(hit && hit.id ? hit.id : "");
    return prototypes.has(id) ? id : "";
  }

  function openHit(hit, newTab) {
    if (!hit) return;
    const href = "/" + (hit.type === "drawdb" ? "d" : "b") + "/" + encodeURIComponent(hit.id);
    closeSearch();
    if (newTab) window.open(href, "_blank", "noopener");
    else location.assign(href);
  }

  function activeHit() {
    if (!searchPanel) return null;
    const rows = [...searchPanel.querySelectorAll(".search-hit")];
    return rows[searchCursor] || null;
  }

  if (searchInput && searchPanel) {
    // A folded rail (or the drawer's own header) shows just the icon: the box
    // then widens over the rail while it is open, so the typing still lands in
    // the field that is on screen.
    searchBox.addEventListener("click", (event) => {
      if (window.innerWidth <= 900) return;
      if (!sidebarCollapsed()) return;
      if (event.target.closest(".side-search-input")) return;
      event.preventDefault();
      openSearchField();
    });
    searchInput.addEventListener("input", () => {
      clearTimeout(searchTimer);
      const value = searchInput.value;
      searchTimer = setTimeout(renderSearch, SEARCH_DEBOUNCE);
      if (!value.trim()) renderSearch();
      else openSearchResults();
    });
    searchInput.addEventListener("focus", () => {
      if (searchInput.value.trim()) renderSearch();
    });
    searchInput.addEventListener("keydown", (event) => {
      const rows = [...searchPanel.querySelectorAll(".search-hit")];
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (!rows.length) return;
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setCursor(searchCursor < 0 ? (step > 0 ? 0 : rows.length - 1) : (searchCursor + step + rows.length) % rows.length);
        return;
      }
      if (event.key === "Enter") {
        const pick = activeHit();
        if (!pick) return;
        event.preventDefault();
        openHit(searchHits[Number(pick.dataset.index)], event.metaKey || event.ctrlKey);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        if (searchInput.value) {
          searchInput.value = "";
          renderSearch();
        } else {
          closeSearch();
          searchInput.blur();
        }
      }
    });
    searchPanel.addEventListener("click", (event) => {
      const row = event.target.closest(".search-hit");
      if (!row) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
      event.preventDefault();
      openHit(searchHits[Number(row.dataset.index)], false);
    });
    searchPanel.addEventListener("mousemove", (event) => {
      const row = event.target.closest(".search-hit");
      if (!row) return;
      const at = Number(row.dataset.index);
      if (at !== searchCursor) setCursor(at);
    });
  }
  if (searchScrim) {
    searchScrim.addEventListener("click", () => {
      closeSearch();
      if (searchToggle) searchToggle.focus();
    });
  }

  /* One way in from anywhere: ‘/’ or ⌘/Ctrl+K, unless the caret is already in a
     field. Opening from the header toggle (or under 900px) opens the sheet. */
  function openSearchField() {
    placeSearchField();
    if (searchToggle) searchToggle.setAttribute("aria-expanded", "true");
    if (searchInput) {
      searchInput.focus();
      searchInput.select();
    }
    if (searchInput && searchInput.value.trim()) renderSearch();
    else openSearchResults();
  }

  if (searchToggle) {
    searchToggle.addEventListener("click", () => {
      const on = searchShown && searchInput === document.activeElement;
      if (on) {
        closeSearch();
        searchToggle.setAttribute("aria-expanded", "false");
        return;
      }
      openSearchField();
    });
  }
  document.addEventListener("keydown", (event) => {
    if (!canSearch) return;
    const target = event.target;
    const tag = target && target.tagName;
    const typing = tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (target && target.isContentEditable);
    const slash = event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey;
    const combo = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && (event.key === "k" || event.key === "K");
    if (!slash && !combo) return;
    if (slash && typing) return;
    event.preventDefault();
    openSearchField();
  });
  if (window.matchMedia) {
    const phone = window.matchMedia("(max-width: 900px)");
    const onWidth = () => {
      if (searchShown) {
        if (phone.matches) placeSearchField();
        else if (searchBox && searchBox.parentElement === document.body) {
          searchBox.removeAttribute("data-sheet");
          if (sideSearchBox) sideSearchBox.insertBefore(searchBox, sideSearchBox.firstChild);
          if (searchScrim) searchScrim.hidden = true;
        }
        placeSearchPanel();
        positionSearchPanel();
      }
    };
    if (phone.addEventListener) phone.addEventListener("change", onWidth);
    // While the panel is open it must keep following the field: the rail and
    // the page both scroll, and a viewport resize moves the anchor too.
    window.addEventListener("resize", () => { if (searchShown) positionSearchPanel(); });
    window.addEventListener("scroll", () => { if (searchShown) positionSearchPanel(); }, { passive: true, capture: true });
  }

  /* ----------------------------------------------------------- bento tiles */
  /* The CSS picks an even column count; how many tiles a section actually has
     is only known here. Spans are written inline and always add up to the
     whole grid: an odd leftover is stretched over the band that is missing
     it, which is what keeps a section's rows from stopping short of the right
     edge. Card and list view never carry a span (the fallback spans stay in
     the CSS for the no-JS case). */
  // A tile is never wider than this × its own height. 3.2 instead of 2.5 keeps
  // every row full without turning each one into a 470px wall of preview.
  const BENTO_RATIO = 3.2;
  // Two row units is the tallest a tile ever gets, so a row stays readable no
  // matter what a section holds; the row unit itself is set in the bento CSS.
  const BENTO_MAX_ROWS = 2;
  // Under this width three card buttons cannot sit beside the name without
  // squeezing it, so the CSS stacks them under it ([data-fit="stack"]).
  const BENTO_NARROW = 300;

  function bentoMetrics(grid) {
    const style = getComputedStyle(grid);
    const columns = style.gridTemplateColumns.split(" ").filter((part) => part.endsWith("px")).length;
    const gap = parseFloat(style.columnGap) || 0;
    const rowHeight = parseFloat(style.gridAutoRows) || 0;
    const width = grid.clientWidth;
    if (columns < 2 || !rowHeight || !width) return null;
    return { columns, gap, rowHeight, cell: (width - gap * (columns - 1)) / columns };
  }

  // big tiles are the widest third of the section: relative, so twelve boards all
  // above the "large" threshold do not become twelve 2×2 tiles. The build's own
  // weight comes first (it already says which boards deserve room, and the CSS
  // fallback reads it too); the element count only breaks ties inside a weight,
  // so a board of four big rectangles cannot outrank a full-width canvas
  const BENTO_WEIGHT_RANK = { large: 3, wide: 2, tall: 1, small: 0 };
  function bentoBig(cards) {
    const order = new Map(cards.map((card, index) => [card, index]));
    const ranked = cards.slice().sort((a, b) => {
      const byWeight = (BENTO_WEIGHT_RANK[b.dataset.weight] || 0) - (BENTO_WEIGHT_RANK[a.dataset.weight] || 0);
      if (byWeight) return byWeight;
      const byElements = (Number(b.dataset.elements) || 0) - (Number(a.dataset.elements) || 0);
      return byElements || order.get(a) - order.get(b);
    });
    const take = Math.max(1, Math.round(cards.length / 3));
    return new Set(ranked.slice(0, take));
  }

  function bentoBands(cards, metrics) {
    const { columns, gap, rowHeight, cell } = metrics;
    const big = bentoBig(cards);
    const bands = [];
    let band = null;
    for (const card of cards) {
      const width = big.has(card) ? 2 : 1;
      // only start a new band once this tile would not fit in the current one
      if (!band || band.sum + width > columns) {
        band = { cards: [], widths: [], sum: 0 };
        bands.push(band);
      }
      band.cards.push(card);
      band.widths.push(width);
      band.sum += width;
    }
    // a last band holding a single tile would be one wide banner under a wall of
    // tiles, so tiles come down from the band above while it can spare them (the
    // bands keep DOM order, the moved tile just changes band). Only a lone tile
    // is worth breaking up: a pair of tiles is a legitimate last row, and
    // splitting more than that flattens the whole section into one tile size
    const minTiles = 2;
    for (let i = bands.length - 1; i > 0; i -= 1) {
      const last = bands[i];
      const before = bands[i - 1];
      while (last.cards.length < minTiles && before.cards.length > minTiles) {
        const width = before.widths.pop();
        before.sum -= width;
        last.cards.unshift(before.cards.pop());
        last.widths.unshift(width);
        last.sum += width;
      }
    }
    // a band that came up short of the column count is scaled up until it fills
    // the row exactly: every tile keeps its share of the row and the largest
    // remainder takes the columns that rounding leaves over, so a 2-column tile
    // still reads about twice as wide as a 1-column one after the stretch
    // instead of every tile drifting towards the same size
    for (const b of bands) {
      if (b.sum === columns) continue;
      const scaled = b.widths.map((width) => (width * columns) / b.sum);
      const widths = scaled.map((value) => Math.floor(value));
      let left = columns - widths.reduce((sum, value) => sum + value, 0);
      const byRemainder = scaled
        .map((value, index) => ({ index, rest: value - Math.floor(value) }))
        .sort((a, b) => b.rest - a.rest || a.index - b.index);
      for (const item of byRemainder) {
        if (left <= 0) break;
        widths[item.index] += 1;
        left -= 1;
      }
      // rounding hands out at most one column per tile, but a band of one or two
      // tiles can still come short of the row, so the rest goes round robin
      for (let index = 0; left > 0; index = (index + 1) % widths.length) {
        widths[index] += 1;
        left -= 1;
      }
      b.widths = widths;
      b.sum = columns;
    }
    return bands.map((b) => {
      const widest = Math.max(...b.widths);
      const tileWidth = widest * cell + (widest - 1) * gap;
      // A section holding a single board is a banner row, not a full-height
      // poster: it keeps the whole width but only one row of height. Everything
      // else takes as many rows as the flattest allowed shape needs, up to two.
      const wanted =
        b.cards.length === 1
          ? 1
          : Math.ceil((tileWidth / BENTO_RATIO + gap) / (rowHeight + gap));
      const rows = Math.min(BENTO_MAX_ROWS, Math.max(1, wanted));
      return { cards: b.cards, widths: b.widths, rows };
    });
  }

  // "this tile missed the packer" — cheap enough to redo on every rebuild and
  // every resize, and it never touches the data-weight the card CSS is built on
  function syncBento() {
    const bento = currentView() === "bento";
    for (const grid of boardsEl.querySelectorAll(".grid")) {
      // spans from the previous column count would themselves create implicit
      // columns, so the grid is measured with none of them in place: clearing
      // and re-measuring is one reflow, and the repaint after it is the only
      // one the reader ever sees
      for (const card of grid.children) {
        if (!card.style.gridColumn) continue;
        card.style.gridColumn = "";
        card.style.gridRow = "";
        delete card.dataset.tile;
        delete card.dataset.fit;
      }
      if (!bento) continue;
      const shown = [...grid.children].filter((node) => node.classList?.contains("card") && !node.hidden);
      const metrics = shown.length ? bentoMetrics(grid) : null;
      if (!metrics) continue;
      for (const band of bentoBands(shown, metrics)) {
        band.cards.forEach((card, index) => {
          const width = band.widths[index];
          const tileWidth = width * metrics.cell + (width - 1) * metrics.gap;
          card.style.gridColumn = "span " + width;
          card.style.gridRow = "span " + band.rows;
          card.dataset.tile = width > 1 ? "wide" : "narrow";
          // the words are laid out from the width the tile actually got, not from
          // its column count: one column is 274px on a wide page and 203px on a
          // narrow one, and only the second has to stack its buttons
          if (tileWidth < BENTO_NARROW) card.dataset.fit = "stack";
        });
      }
    }
  }

  // the spans depend on the column count the media queries resolve to, which a
  // resize can change under a layout that is otherwise fine
  let bentoTimer = 0;
  window.addEventListener("resize", () => {
    clearTimeout(bentoTimer);
    bentoTimer = setTimeout(syncBento, 120);
  });

  function fmtSize(bytes) {
    if (bytes > 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + " MB";
    return Math.round(bytes / 1024) + " KB";
  }

  // One place updates every place a board name appears on a card copy, so a
  // rename in the editor, from this dialog, or from the API all converge.
  function paintCardTitle(card, id, title, subtitle) {
    if (!card) return;
    const name = title || id;
    const sub = subtitle || "";
    const titleLink = card.querySelector("h2 .title-link");
    const h2 = card.querySelector("h2");
    if (titleLink) titleLink.textContent = name;
    else if (h2) h2.textContent = name;
    card.dataset.search = (id + " " + name + " " + sub).toLowerCase();
    searchText.set(id, card.dataset.search);
    const shot = card.querySelector("a.shot");
    if (shot) shot.setAttribute("aria-label", "เปิด " + name);
    const menu = card.querySelector("button.card-menu-btn");
    if (menu) {
      menu.dataset.id = id;
      menu.setAttribute("aria-label", "ตัวเลือกอื่นสำหรับ " + name);
      menu.title = "ตัวเลือกอื่น";
    }
    const download = card.querySelector(".actions a[download]");
    if (download) download.setAttribute("aria-label", "ดาวน์โหลด " + name);
  }

  function updateCardTitle(slug, title, subtitle) {
    const proto = prototypes.get(slug);
    if (proto) paintCardTitle(proto, slug, title, subtitle);
    for (const card of cardsFor(slug)) paintCardTitle(card, slug, title, subtitle);
  }

  // 120ms is short enough to feel live and long enough to coalesce fast typing
  let filterTimer = 0;
  let lastQuery = q.value;
  q.addEventListener("input", () => {
    // a several-character drop (paste, autofill) is one intent and filters at
    // once; single keystrokes wait for the pause so a burst filters once
    const jumped = Math.abs(q.value.length - lastQuery.length) > 2;
    lastQuery = q.value;
    clearTimeout(filterTimer);
    filterTimer = jumped ? 0 : setTimeout(applyFilter, 120);
    if (jumped) applyFilter();
  });

  /* ----------------------------------------------------------------- theme */
  const themeBtn = document.getElementById("theme-toggle");
  const themeGlyph = themeBtn.querySelector(".theme-glyph");

  function currentTheme() {
    return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
  }

  function paintThemeButton() {
    const dark = currentTheme() === "dark";
    themeGlyph.textContent = dark ? "☀" : "☾";
    themeBtn.setAttribute("aria-label", dark ? "สลับเป็นโหมดสว่าง" : "สลับเป็นโหมดมืด");
    themeBtn.title = dark ? "ใช้โหมดสว่าง" : "ใช้โหมดมืด";
  }

  function setTheme(theme, remember) {
    document.documentElement.setAttribute("data-theme", theme);
    // the mobile browser chrome should follow the page, not stay light above
    // a dark catalogue
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) {
      themeMeta.setAttribute("content", theme === "dark" ? "#0f1011" : "#f7f7f8");
    }
    if (remember) {
      try {
        localStorage.setItem("boards-theme", theme);
      } catch (err) {}
    }
    paintThemeButton();
  }

  themeBtn.addEventListener("click", () => {
    setTheme(currentTheme() === "dark" ? "light" : "dark", true);
  });
  paintThemeButton();
  const schemeQuery = matchMedia("(prefers-color-scheme: dark)");
  const onSchemeChange = (event) => {
    let stored = null;
    try {
      stored = localStorage.getItem("boards-theme");
    } catch (err) {}
    if (stored !== "dark" && stored !== "light") setTheme(event.matches ? "dark" : "light", false);
  };
  if (schemeQuery.addEventListener) schemeQuery.addEventListener("change", onSchemeChange);

  /* ------------------------------------------------------------ view modes */
  const VIEWS = ["card", "list", "bento", "kanban"];
  const VIEW_KEY = "boards-view";
  const viewSwitch = document.getElementById("view-switch");
  const viewBtns = viewSwitch ? [...viewSwitch.querySelectorAll(".view-btn")] : [];

  function currentView() {
    return VIEWS.includes(document.body.dataset.view) ? document.body.dataset.view : "card";
  }

  // aria-checked follows the <body> attribute the pre-paint script already set,
  // so the switch is never briefly on the wrong item
  function paintViewSwitch() {
    const mode = currentView();
    for (const btn of viewBtns) {
      const on = btn.dataset.view === mode;
      btn.setAttribute("aria-checked", on ? "true" : "false");
      btn.tabIndex = on ? 0 : -1;
    }
  }

  function setView(mode, remember) {
    const next = VIEWS.includes(mode) ? mode : "card";
    document.body.dataset.view = next;
    if (remember) {
      try {
        localStorage.setItem(VIEW_KEY, next);
      } catch (err) {
        /* private mode: still switches for this page */
      }
    }
    paintViewSwitch();
    updateGroupByButtons();
    // the spans belong to bento only; the other views keep their own grid
    syncBento();
    syncBarChrome();
    layout();
    applyFilter();
  }

  if (viewSwitch) {
    viewSwitch.addEventListener("click", (event) => {
      const btn = event.target.closest(".view-btn");
      if (!btn || !VIEWS.includes(btn.dataset.view)) return;
      setView(btn.dataset.view, true);
    });
    // a radiogroup: the arrow keys move the choice and the focus together
    viewSwitch.addEventListener("keydown", (event) => {
      if (!event.target.closest(".view-btn")) return;
      const at = VIEWS.indexOf(currentView());
      let next = null;
      if (event.key === "ArrowRight" || event.key === "ArrowDown") next = VIEWS[(at + 1) % VIEWS.length];
      else if (event.key === "ArrowLeft" || event.key === "ArrowUp")
        next = VIEWS[(at + VIEWS.length - 1) % VIEWS.length];
      else if (event.key === "Home") next = VIEWS[0];
      else if (event.key === "End") next = VIEWS[VIEWS.length - 1];
      if (!next) return;
      event.preventDefault();
      setView(next, true);
      const target = viewBtns.find((btn) => btn.dataset.view === next);
      if (target) target.focus();
    });
  }
  paintViewSwitch();

  /* ----------------------------------------------------- the filter bar */
  /* มุมมอง (สถานะ / Tag) and the two chip rows for the choice that is on. A
     room always has statuses, so the status row is never empty; the tag row
     exists only while Tag is the thing being shown. */
  window.addEventListener("resize", syncChipScroll);
  if (typeof ResizeObserver === "function") {
    const chipObserver = new ResizeObserver(syncChipScroll);
    for (const box of document.querySelectorAll(".chip-scroll")) chipObserver.observe(box);
  }

  // first script statement: proves which script instance is running
  function syncBarChrome() {
    const groupingByTag = groupBy === "tag";
    // the bar holds ดูตาม สถานะ/Tag, the chips and the managers; it stays in
    // the room even when nothing is loaded yet, so a fold kept from before
    // still has a toggle to unfold it with
    if (filterbar) filterbar.hidden = false;
    if (statusbar) statusbar.hidden = groupingByTag;
    if (tagbar) tagbar.hidden = !groupingByTag;
    if (statusManage) statusManage.hidden = !(canEditStatusesHere() && !groupingByTag);
    if (tagManage) tagManage.hidden = !(canManageBoardsHere() && groupingByTag);
    updateGroupByButtons();
    syncBarFold();
    syncBarSummary();
  }

  /* The fold: a room-level preference, written the same way as the view. A
     folded bar gives its height back to the boards and keeps a one-line
     summary of the choice it hides, plus a dot when a filter is still on. */
  // the choice is saved per room, like the view-by and the sidebar; the
  // pre-paint script in page.mjs parks the saved room's choice on <html> so CSS
  // can fold the bar before this script runs, and from here the flag is the
  // source (read back from it, so the two can never disagree)
  function readBarFolded(roomId) {
    try {
      const raw = window.localStorage.getItem(BAR_KEY + ":" + roomId);
      if (raw === "folded" || raw === "open") return raw === "folded";
    } catch (error) {
      /* private mode */
    }
    return document.documentElement.getAttribute("data-bar") === "folded";
  }
  let barFolded = readBarFolded(currentRoom);

  function setBarFolded(next, remember) {
    barFolded = Boolean(next);
    if (remember) {
      try {
        localStorage.setItem(BAR_KEY + ":" + currentRoom, barFolded ? "folded" : "open");
      } catch (error) {
        /* private mode: the choice still applies to this page */
      }
    }
    syncBarFold();
    syncBarSummary();
  }

  function syncBarFold() {
    const root = document.documentElement;
    // the flags the CSS reads: folded/unfolded, and whether the fold animates
    // (only after the first paint, so a page that boots folded stays folded)
    root.dataset.bar = barFolded ? "folded" : "open";
    const headerEl = document.querySelector("header");
    if (headerEl) headerEl.dataset.bar = barFolded ? "folded" : "open";
    document.body.dataset.bar = barFolded ? "folded" : "open";
    // transitions arrive only after the first paint, so a page that boots
    // folded paints folded instead of animating itself shut on load
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        root.dataset.barAnim = "1";
      });
    });
    const toggle = document.getElementById("bar-toggle");
    if (toggle) {
      toggle.setAttribute("aria-expanded", barFolded ? "false" : "true");
      const label = barFolded ? "ขยายตัวกรอง" : "ย่อตัวกรอง";
      toggle.setAttribute("aria-label", label);
      toggle.title = label;
      // a filter that is still on while its chips are hidden needs a hint dot
      const filtering = activeStatus !== "all" || activeTag !== "all" || activeType !== "all";
      if (barFolded && filtering) toggle.dataset.filter = "1";
      else delete toggle.dataset.filter;
    }
  }

  // folded, the bar says what it hides: the view and every filter in force
  function syncBarSummary() {
    const summary = document.getElementById("bar-summary");
    if (!summary) return;
    const text = summary.querySelector(".txt");
    const parts = [groupBy === "tag" ? "Tag" : "สถานะ"];
    if (activeStatus !== "all") parts.push("สถานะ: " + statusNameOf(activeStatus));
    if (activeTag !== "all") {
      const tag = tags.find((one) => one.id === activeTag);
      parts.push("Tag: " + (tag ? tag.name : ""));
    }
    if (activeType !== "all") parts.push(activeType === "drawdb" ? "drawDB" : "Excalidraw");
    summary.hidden = !barFolded;
    if (text) text.textContent = parts.join(" · ");
  }

  const barToggleEl = document.getElementById("bar-toggle");
  if (barToggleEl) {
    barToggleEl.addEventListener("click", () => setBarFolded(!barFolded, true));
  }

  function updateGroupByButtons() {
    if (!groupby) return;
    for (const button of groupby.querySelectorAll("[data-groupby]")) {
      const on = button.dataset.groupby === groupBy;
      button.setAttribute("aria-checked", on ? "true" : "false");
      button.tabIndex = on ? 0 : -1;
    }
  }

  function setGroupBy(next, remember) {
    if (next !== "status" && next !== "tag") return;
    groupBy = next;
    // In the Tag view a card is static: no picker, no drag, no "ย้ายไป…". The
    // plain chip stays, because a board still has to say where it is; layout()
    // re-runs the menus and the drag flag from the new view.
    if (remember) {
      try {
        localStorage.setItem(GROUPBY_KEY + ":" + currentRoom, next);
      } catch (error) {
        /* private mode: the choice still applies to this page */
      }
    }
    syncBarChrome();
    layout();
    applyFilter();
  }

  /* --------------------------------------------------- ดูตาม: status or tag */
  function apiJson(method, url, body) {
    const init = { method };
    if (body !== undefined) {
      init.headers = { "content-type": "application/json" };
      init.body = JSON.stringify(body);
    }
    return fetch(url, init).then((res) => {
      // an expired session is not a catalogue error: go through the provider
      // and come back to this same room instead of toasting a 401
      if (res.status === 401 && CATALOGUE.authMode === "oidc" && CATALOGUE.loginUrl) {
        location.assign(
          CATALOGUE.loginUrl + "?returnTo=" + encodeURIComponent(location.pathname + location.search),
        );
      }
      return res
        .json()
        .catch(() => ({}))
        .then((data) => ({ ok: res.ok, status: res.status, data }));
    });
  }

  /* A room's statuses, in their own order. Statuses belong to a room, so the
     list is re-read on every room change and never cached across rooms. */
  /* One tag as the page keeps it. kanban is the per-tag "คอลัมน์" flag; the
     list endpoint may omit it, so a PATCH answer and the re-read agree. */
  function normalizeTag(raw) {
    if (!raw || typeof raw.id !== "string" || !raw.id) return null;
    return {
      id: raw.id,
      name: String(raw.name || "").trim() || raw.id,
      color: COLORS.includes(raw.color) ? raw.color : "slate",
      order: Number.isFinite(raw.order) ? raw.order : 0,
      boardCount: Number.isFinite(raw.boardCount) ? raw.boardCount : 0,
      kanban: raw.kanban === true,
    };
  }

  function normalizeStatus(raw) {
    if (!raw || typeof raw.id !== "string" || !raw.id) return null;
    return {
      id: raw.id,
      name: String(raw.name || "").trim() || raw.id,
      color: COLORS.includes(raw.color) ? raw.color : "slate",
      order: Number.isFinite(raw.order) ? raw.order : 0,
      boardCount: Number.isFinite(raw.boardCount) ? raw.boardCount : 0,
    };
  }

  function loadStatuses() {
    if (!currentRoom) {
      statusesLoaded = false;
      statusesSettled = true;
      syncBarChrome();
      return Promise.resolve(false);
    }
    return fetch("/api/rooms/" + encodeURIComponent(currentRoom) + "/statuses")
      .then((res) => {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then((data) => {
        if (!data || !Array.isArray(data.statuses)) throw new Error("bad /api/rooms/:id/statuses answer");
        statuses = data.statuses.map(normalizeStatus).filter(Boolean);
        defaultStatusId = typeof data.defaultStatusId === "string" ? data.defaultStatusId : "";
        if (activeStatus !== "all" && !statusById(activeStatus)) activeStatus = "all";
        statusesLoaded = true;
        statusesSettled = true;
        syncBarChrome();
        layout();
        applyFilter();
        return true;
      })
      .catch((error) => {
        statusesSettled = true;
        // the markup's own list still files and labels the boards
        statusesLoaded = statuses.length > 0;
        if (activeStatus !== "all" && !statusById(activeStatus)) activeStatus = "all";
        // the list in the markup is the page's whole status vocabulary: if the
        // build shipped none and the API fails too, say the view is ungrouped
        if (!statuses.length) showBanner(STATUSES_DOWN_TEXT);
        console.warn("boot: /api/rooms/:id/statuses failed", error);
        syncBarChrome();
        return false;
      });
  }

  /* The room's tag vocabulary, with how many boards use each one.
     /api/rooms/<id>/tags is readable by anyone who can see the room; writing is
     checked per request by the server. */
  function loadTags() {
    if (!currentRoom) {
      tagsSettled = true;
      syncBarChrome();
      return Promise.resolve(false);
    }
    return fetch("/api/rooms/" + encodeURIComponent(currentRoom) + "/tags")
      .then((res) => {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then((data) => {
        if (!data || !Array.isArray(data.tags)) throw new Error("bad /api/rooms/:id/tags answer");
        tags = data.tags.map(normalizeTag).filter(Boolean);
        if (activeTag !== "all" && !tagById(activeTag)) activeTag = "all";
        tagsLoaded = true;
        tagsSettled = true;
        syncBarChrome();
        layout();
        applyFilter();
        return true;
      })
      .catch((error) => {
        tagsSettled = true;
        // a server-rendered vocabulary still labels chips and filters the view
        tagsLoaded = tags.length > 0;
        if (activeTag !== "all" && !tagById(activeTag)) activeTag = "all";
        console.warn("boot: /api/rooms/:id/tags failed", error);
        syncBarChrome();
        return false;
      });
  }

  /* The catalogue is a static page, so the cards carry what they were built
     with; the list below replaces them as soon as the API answers. */

  /* ดูตาม is a separate switch from card/list/bento: it changes how the same
     filtered set is filed, not what is in it. A radio group gets the native
     arrow keys because the two choices are one choice. */
  groupby.addEventListener("click", (event) => {
    const button = event.target.closest("[data-groupby]");
    if (!button || !groupby.contains(button)) return;
    setGroupBy(button.dataset.groupby, true);
  });

  groupby.addEventListener("keydown", (event) => {
    const button = event.target.closest("[data-groupby]");
    if (!button) return;
    const order = ["status", "tag"];
    let at = order.indexOf(button.dataset.groupby);
    if (at < 0) at = 0;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") at = (at + 1) % order.length;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") at = (at + order.length - 1) % order.length;
    else if (event.key === "Home") at = 0;
    else if (event.key === "End") at = order.length - 1;
    else return;
    event.preventDefault();
    setGroupBy(order[at], true);
    const next = groupby.querySelector('[data-groupby="' + order[at] + '"]');
    if (next) next.focus();
  });

  tagChipsEl.addEventListener("click", (event) => {
    const chip = event.target.closest(".tag-filter-chip");
    if (!chip || !tagChipsEl.contains(chip)) return;
    const next = chip.dataset.tag;
    activeTag = next === "all" || tagById(next) ? next : "all";
    layout();
    applyFilter();
    syncBarChrome();
  });

  statusChipsEl.addEventListener("click", (event) => {
    const chip = event.target.closest(".chip");
    if (!chip || !statusChipsEl.contains(chip)) return;
    const next = chip.dataset.status;
    activeStatus = next === "all" || statusById(next) ? next : "all";
    layout();
    applyFilter();
    renderChips();
  });

  statusManage.addEventListener("click", () => openStatusManager(statusManage));
  if (tagManage) tagManage.addEventListener("click", () => openTagManager(tagManage));

  const typeFilter = document.getElementById("type-filter");
  typeFilter.addEventListener("click", (event) => {
    const button = event.target.closest(".type-btn");
    if (!button) return;
    const next = button.dataset.type;
    activeType = next === "excalidraw" || next === "drawdb" ? next : "all";
    for (const other of typeFilter.querySelectorAll(".type-btn")) {
      other.setAttribute("aria-pressed", other.dataset.type === activeType ? "true" : "false");
    }
    renderTypeChips();
    applyFilter();
  });

  /* ------------------------------------------------------ status manager */
  /* Statuses are the room's workflow steps (ToDo / InProgress / Done and
     whatever else the room adds). Each row is name + colour + order; deleting
     one leaves its boards without a status rather than inventing another. */
  const statusModal = document.getElementById("status-modal");
  const statusListEl = document.getElementById("status-list");
  const statusForm = document.getElementById("status-form");
  const statusNameInput = document.getElementById("status-name-input");
  const statusColorNew = document.getElementById("status-color-new");
  const statusCreateBtn = document.getElementById("status-create");
  const statusNote = document.getElementById("status-note");
  const statusDelModal = document.getElementById("status-del-modal");
  const statusDelTitle = document.getElementById("status-del-title");
  const statusDelDetail = document.getElementById("status-del-detail");
  const statusDelConfirm = document.getElementById("status-del-confirm");
  const statusDelCancel = document.getElementById("status-del-cancel");
  const statusDelTarget = document.getElementById("status-del-target");
  const statusDelPicker = document.getElementById("status-del-picker");
  let statusEditId = null;
  let statusManagerBusy = false;
  let statusDeleteTarget = null;
  let statusDelBusy = false;

  function pickedNewStatusColor() {
    const picked = statusColorNew && statusColorNew.querySelector('input[name="status-color"]:checked');
    return picked && COLORS.includes(picked.value) ? picked.value : "slate";
  }

  function openStatusManager(trigger) {
    if (!canEditStatusesHere()) return;
    statusEditId = null;
    statusNote.hidden = true;
    statusNote.textContent = "";
    statusNameInput.value = "";
    statusModal.hidden = false;
    statusModal._trigger = trigger || null;
    renderStatusManager();
    loadStatuses().then(() => {
      if (!statusModal.hidden) renderStatusManager();
    });
    statusNameInput.focus();
  }

  function closeStatusManager() {
    if (statusManagerBusy) return;
    const trigger = statusModal._trigger;
    statusModal.hidden = true;
    syncModals();
    statusModal._trigger = null;
    statusEditId = null;
    if (trigger && trigger.isConnected) trigger.focus();
  }

  function showStatusNote(text) {
    statusNote.textContent = text;
    statusNote.hidden = false;
  }

  function statusRowButtons(name, at, last) {
    const up = document.createElement("button");
    up.type = "button";
    up.className = "tag-row-btn tag-row-move";
    up.dataset.statusAct = "up";
    up.disabled = at === 0;
    up.textContent = "↑";
    up.title = "เลื่อนขึ้น";
    up.setAttribute("aria-label", "เลื่อนสถานะ " + name + " ขึ้น");
    const down = document.createElement("button");
    down.type = "button";
    down.className = "tag-row-btn tag-row-move";
    down.dataset.statusAct = "down";
    down.disabled = at === last;
    down.textContent = "↓";
    down.title = "เลื่อนลง";
    down.setAttribute("aria-label", "เลื่อนสถานะ " + name + " ลง");
    return { up, down };
  }

  function renderStatusManager() {
    statusListEl.replaceChildren();
    if (!statuses.length) {
      const none = document.createElement("p");
      none.className = "muted tag-empty";
      none.textContent = "ห้องนี้ยังไม่มีสถานะ — เพิ่มสถานะแรกด้านล่าง";
      statusListEl.appendChild(none);
      return;
    }
    for (let at = 0; at < statuses.length; at += 1) {
      const status = statuses[at];
      const row = document.createElement("div");
      row.className = "tag-row status-row-item";
      row.dataset.statusId = status.id;
      row.dataset.testid = "status-row";
      if (status.id === statusEditId) {
        const input = document.createElement("input");
        input.className = "tag-row-name";
        input.value = status.name;
        input.maxLength = 40;
        input.setAttribute("aria-label", "ชื่อสถานะ");
        const select = document.createElement("select");
        select.className = "tag-row-color";
        select.setAttribute("aria-label", "สีของสถานะ");
        for (const color of COLORS) {
          const option = document.createElement("option");
          option.value = color;
          option.textContent = TAG_COLOR_NAMES[color] || color;
          option.selected = color === status.color;
          select.appendChild(option);
        }
        const save = document.createElement("button");
        save.type = "button";
        save.className = "tag-row-btn tag-row-save";
        save.dataset.statusAct = "save";
        save.textContent = "บันทึก";
        const cancel = document.createElement("button");
        cancel.type = "button";
        cancel.className = "tag-row-btn tag-row-cancel";
        cancel.dataset.statusAct = "cancel";
        cancel.textContent = "ยกเลิก";
        row.append(input, select, save, cancel);
        statusListEl.appendChild(row);
        continue;
      }
      const dot = document.createElement("span");
      dot.className = "tag-dot";
      dot.dataset.color = status.color;
      dot.style.setProperty("--tag", "var(--g-" + status.color + ")");
      dot.setAttribute("aria-hidden", "true");
      const name = document.createElement("span");
      name.className = "tag-row-title";
      name.textContent = status.name;
      name.title = status.name;
      const count = document.createElement("span");
      count.className = "tag-row-count";
      count.textContent = statusCountIn(status.id) + " กระดาน";
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "tag-row-btn tag-row-edit";
      edit.dataset.statusAct = "edit";
      edit.textContent = "แก้ไข";
      const { up, down } = statusRowButtons(status.name, at, statuses.length - 1);
      row.append(dot, name, count, up, down, edit);
      const del = document.createElement("button");
      del.type = "button";
      del.className = "tag-row-btn tag-row-del";
      del.dataset.statusAct = "del";
      // the room keeps one status: its boards would have nowhere to move
      del.disabled = statuses.length <= 1;
      del.title = del.disabled ? "ห้องต้องมีสถานะอย่างน้อยหนึ่งสถานะ" : "ลบสถานะ";
      del.setAttribute("aria-label", "ลบสถานะ " + status.name);
      del.innerHTML = ICONS.trash;
      row.appendChild(del);
      statusListEl.appendChild(row);
    }
  }

  function saveStatusEdit(row) {
    const status = statusById(row.dataset.statusId);
    if (!status || statusManagerBusy) return;
    const input = row.querySelector(".tag-row-name");
    const select = row.querySelector(".tag-row-color");
    const name = input ? input.value.trim() : "";
    const color = select && COLORS.includes(select.value) ? select.value : status.color;
    if (!name) {
      showStatusNote("ชื่อสถานะต้องไม่ว่าง");
      if (input) input.focus();
      return;
    }
    statusManagerBusy = true;
    const url = "/api/rooms/" + encodeURIComponent(currentRoom) + "/statuses/" + encodeURIComponent(status.id);
    apiJson("PATCH", url, { name, color })
      .then(({ ok, status: code, data }) => {
        if (!ok) throw new Error(String(code));
        const fresh = normalizeStatus(data && data.status);
        if (fresh) statuses = statuses.map((entry) => (entry.id === fresh.id ? fresh : entry));
        statusEditId = null;
        statusNote.hidden = true;
        return loadStatuses();
      })
      .then(() => {
        renderStatusManager();
        layout();
        applyFilter();
        toast("บันทึกสถานะแล้ว");
      })
      .catch((error) => {
        const code = Number(error && error.message) || 0;
        showStatusNote(code === 409 ? "มีชื่อสถานะนี้อยู่แล้ว" : "บันทึกสถานะไม่สำเร็จ");
      })
      .finally(() => {
        statusManagerBusy = false;
      });
  }

  function moveStatus(statusId, delta) {
    if (statusManagerBusy) return;
    const at = statuses.findIndex((status) => status.id === statusId);
    const to = at + delta;
    if (at < 0 || to < 0 || to >= statuses.length) return;
    statusManagerBusy = true;
    const next = statuses.slice();
    const [moved] = next.splice(at, 1);
    next.splice(to, 0, moved);
    const url = "/api/rooms/" + encodeURIComponent(currentRoom) + "/statuses/" + encodeURIComponent(statusId);
    // the API takes the whole new order, not one board's index
    apiJson("PATCH", url, { order: next.map((entry) => entry.id) })
      .then(({ ok, status: code }) => {
        if (!ok) throw new Error(String(code));
        return loadStatuses();
      })
      .then(() => {
        renderStatusManager();
        layout();
        applyFilter();
      })
      .catch(() => showStatusNote("จัดลำดับสถานะไม่สำเร็จ"))
      .finally(() => {
        statusManagerBusy = false;
      });
  }

  function openStatusDelete(status, trigger) {
    if (!status || !canEditStatusesHere()) return;
    statusDeleteTarget = status;
    statusDelBusy = false;
    statusDelConfirm.textContent = "ลบสถานะ";
    const targets = statuses.filter((entry) => entry.id !== status.id);
    const selected = targets.some((entry) => entry.id === defaultStatusId)
      ? defaultStatusId
      : targets[0] && targets[0].id;
    statusDelTarget.replaceChildren();
    for (const entry of targets) {
      const option = document.createElement("option");
      option.value = entry.id;
      option.textContent = entry.name;
      option.selected = entry.id === selected;
      statusDelTarget.appendChild(option);
    }
    statusDelTarget.hidden = targets.length === 0;
    statusDelPicker.hidden = targets.length === 0;
    statusDelConfirm.disabled = targets.length === 0;
    const n = statusCountIn(status.id);
    statusDelTitle.textContent = "ลบสถานะ “" + status.name + "” ?";
    statusDelDetail.textContent = n > 0
      ? "กระดาน " + n + " ใบจะย้ายไปสถานะที่เลือก — ตัวกระดานเองไม่ถูกลบ"
      : "ยังไม่มีกระดานที่ใช้สถานะนี้";
    statusDelModal.hidden = false;
    statusDelModal._trigger = trigger || null;
    if (statuses.length > 1) statusDelConfirm.focus();
    else statusDelCancel.focus();
  }

  function closeStatusDelete() {
    if (statusDelBusy) return;
    const trigger = statusDelModal._trigger;
    statusDelModal.hidden = true;
    syncModals();
    statusDelModal._trigger = null;
    statusDeleteTarget = null;
    if (trigger && trigger.isConnected) trigger.focus();
  }

  statusDelConfirm.addEventListener("click", () => {
    if (statusDelBusy || !statusDeleteTarget || statuses.length <= 1) return;
    const status = statusDeleteTarget;
    const moveTo = statusDelTarget.value;
    if (!moveTo) return;
    statusDelBusy = true;
    statusDelConfirm.disabled = true;
    statusDelConfirm.textContent = "กำลังลบ…";
    apiJson("DELETE", "/api/rooms/" + encodeURIComponent(currentRoom) + "/statuses/" + encodeURIComponent(status.id), {
      moveTo,
    })
      .then(({ ok, status: code, data }) => {
        if (!ok) throw new Error(String(code));
        statuses = statuses.filter((entry) => entry.id !== status.id);
        if (typeof data && typeof data.defaultStatusId === "string") defaultStatusId = data.defaultStatusId;
        let moved = 0;
        for (const [slug, id] of [...boardStatus.entries()]) {
          if (id !== status.id) continue;
          boardStatus.set(slug, moveTo);
          moved += 1;
        }
        if (activeStatus === status.id) activeStatus = moveTo;
        statusDelBusy = false;
        statusDelConfirm.disabled = false;
        statusDelConfirm.textContent = "ลบสถานะ";
        statusDelModal.hidden = true;
        syncModals();
        statusDelModal._trigger = null;
        statusDeleteTarget = null;
        renderStatusManager();
        layout();
        applyFilter();
        const target = statusById(moveTo);
        toast(
          "ลบสถานะ “" + status.name + "” แล้ว" +
            (moved ? " · ย้าย " + moved + " ใบไป “" + (target ? target.name : "สถานะอื่น") + "”" : ""),
        );
      })
      .catch(() => {
        statusDelBusy = false;
        statusDelConfirm.disabled = statuses.length <= 1;
        statusDelConfirm.textContent = "ลบสถานะ";
        showStatusNote("ลบสถานะไม่สำเร็จ");
      });
  });

  statusListEl.addEventListener("click", (event) => {
    const button = event.target.closest("[data-status-act]");
    if (!button) return;
    const row = button.closest(".status-row-item");
    if (!row) return;
    const status = statusById(row.dataset.statusId);
    const act = button.dataset.statusAct;
    if (act === "edit") {
      statusEditId = row.dataset.statusId;
      statusNote.hidden = true;
      renderStatusManager();
      const input = statusListEl.querySelector(".tag-row-name");
      if (input) {
        input.focus();
        input.select();
      }
    } else if (act === "cancel") {
      statusEditId = null;
      renderStatusManager();
    } else if (act === "save") {
      saveStatusEdit(row);
    } else if (act === "up") {
      moveStatus(row.dataset.statusId, -1);
    } else if (act === "down") {
      moveStatus(row.dataset.statusId, 1);
    } else if (act === "del" && status) {
      openStatusDelete(status, button);
    }
  });

  statusListEl.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    const input = event.target.closest(".tag-row-name");
    if (!input) return;
    event.preventDefault();
    const row = input.closest(".status-row-item");
    if (row) saveStatusEdit(row);
  });

  statusForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (statusManagerBusy) return;
    const name = statusNameInput.value.trim();
    if (!name) {
      showStatusNote("ชื่อสถานะต้องไม่ว่าง");
      statusNameInput.focus();
      return;
    }
    statusManagerBusy = true;
    statusCreateBtn.disabled = true;
    statusNote.hidden = true;
    apiJson("POST", "/api/rooms/" + encodeURIComponent(currentRoom) + "/statuses", {
      name,
      color: pickedNewStatusColor(),
    })
      .then(({ ok, status: code, data }) => {
        if (!ok) throw new Error(String(code));
        const fresh = normalizeStatus(data && data.status);
        if (fresh && !statusById(fresh.id)) statuses = statuses.concat([fresh]);
        statusNameInput.value = "";
        return loadStatuses();
      })
      .then(() => {
        renderStatusManager();
        layout();
        applyFilter();
        toast("เพิ่มสถานะแล้ว");
        statusNameInput.focus();
      })
      .catch((error) => {
        const code = Number(error && error.message) || 0;
        showStatusNote(code === 409 ? "มีชื่อสถานะนี้อยู่แล้ว" : "เพิ่มสถานะไม่สำเร็จ");
      })
      .finally(() => {
        statusManagerBusy = false;
        statusCreateBtn.disabled = false;
      });
  });

  document.getElementById("status-close").addEventListener("click", closeStatusManager);
  document.getElementById("status-del-cancel").addEventListener("click", closeStatusDelete);
  statusModal.addEventListener("pointerdown", (event) => {
    if (event.target === statusModal) closeStatusManager();
  });
  statusDelModal.addEventListener("pointerdown", (event) => {
    if (event.target === statusDelModal) closeStatusDelete();
  });

  /* ----------------------------------------------------- rename a board */
  const renameModal = document.getElementById("rename-modal");
  const renameForm = document.getElementById("rename-form");
  const renameInput = document.getElementById("rename-input");
  const renameNote = document.getElementById("rename-note");
  const renameSave = document.getElementById("rename-save");
  let renameId = null;
  let renameBusy = false;

  function openRename(id, title, trigger) {
    if (!renameModal.hidden) return;
    if (!modal.hidden && !deleting) closeDelete();
    renameId = id;
    renameBusy = false;
    renameNote.hidden = true;
    renameNote.textContent = "";
    renameInput.value = title || id;
    renameModal.hidden = false;
    renameModal._trigger = trigger || null;
    renameInput.focus();
    renameInput.select();
    // Some browsers need a frame before the input is focusable after [hidden] is removed.
    requestAnimationFrame(() => {
      if (document.activeElement !== renameInput) {
        renameInput.focus();
        renameInput.select();
      }
    });
  }

  function closeRename() {
    if (renameBusy) return;
    const trigger = renameModal._trigger;
    renameModal.hidden = true;
    syncModals();
    renameModal._trigger = null;
    renameId = null;
    if (trigger && trigger.isConnected) trigger.focus();
  }

  function showRenameNote(text) {
    renameNote.textContent = text;
    renameNote.hidden = false;
  }

  renameForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (renameBusy || !renameId) return;
    const id = renameId;
    const next = renameInput.value.trim();
    if (!next) {
      showRenameNote("ชื่อต้องไม่ว่าง");
      renameInput.focus();
      return;
    }
    renameBusy = true;
    renameSave.disabled = true;
    renameSave.textContent = "กำลังบันทึก…";
    renameNote.hidden = true;
    fetch("/api/boards/" + encodeURIComponent(id) + "/meta", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: next }),
    })
      .then((res) => {
        if (!res.ok) throw new Error(String(res.status));
        return res.json();
      })
      .then((meta) => {
        updateCardTitle(id, (meta && meta.title) || next, meta && meta.subtitle);
        const trigger = renameModal._trigger;
        renameBusy = false;
        renameSave.disabled = false;
        renameSave.textContent = "บันทึกชื่อ";
        renameModal.hidden = true;
        syncModals();
        renameModal._trigger = null;
        renameId = null;
        if (trigger && trigger.isConnected) trigger.focus();
        applyFilter();
      })
      .catch((err) => {
        renameBusy = false;
        renameSave.disabled = false;
        renameSave.textContent = "บันทึกชื่อ";
        showRenameNote("บันทึกชื่อไม่สำเร็จ" + (err && err.message ? " (" + err.message + ")" : ""));
        renameInput.focus();
      });
  });

  document.getElementById("rename-cancel").addEventListener("click", closeRename);
  renameModal.addEventListener("pointerdown", (event) => {
    if (event.target === renameModal) closeRename();
  });

  /* ---------------------------------------------------- delete a board */
  // delete a board from the catalogue: custom dialog + hold-to-confirm button
  const modal = document.getElementById("del-modal");
  const detail = document.getElementById("del-detail");
  const holdBtn = document.getElementById("del-hold");
  const holdFill = holdBtn.querySelector(".fill");
  const holdLbl = holdBtn.querySelector(".lbl");
  const HOLD_MS = 1100;
  let pendingId = null;
  let holdRaf = 0;
  let holdStart = 0;
  let deleting = false;
  let deleteTrigger = null;

  // A dialog takes focus when it opens, so the control that opened it is who
  // gets focus back on close. If that control is gone (the card was deleted),
  // the search box is the nearest sensible place.
  function restoreFocus(trigger) {
    if (trigger && trigger.isConnected && !trigger.closest("[inert]")) trigger.focus();
    else q.focus();
  }

  function openDelete(id, trigger) {
    if (!renameModal.hidden && !renameBusy) closeRename();
    pendingId = id;
    deleteTrigger = trigger || null;
    deleting = false;
    detail.querySelector(".del-name").textContent = cardTitle(id);
    detail.querySelector(".del-file").textContent =
      id + ".excalidraw จะถูกลบถาวรพร้อมประวัติเซฟย้อนหลัง กู้คืนไม่ได้";
    holdFill.style.width = "0%";
    holdLbl.textContent = "กดค้างเพื่อลบ";
    holdBtn.disabled = false;
    modal.hidden = false;
    holdBtn.focus();
  }

  function closeDelete() {
    if (deleting) return;
    cancelAnimationFrame(holdRaf);
    holdRaf = 0;
    holdFill.style.width = "0%";
    modal.hidden = true;
    syncModals();
    pendingId = null;
    const trigger = deleteTrigger;
    deleteTrigger = null;
    restoreFocus(trigger);
  }

  function stopHold() {
    if (deleting) return;
    cancelAnimationFrame(holdRaf);
    holdRaf = 0;
    holdFill.style.width = "0%";
  }

  /* A role can change while this page is open (a member made owner, an owner
     demoted), so the 403 has to read as itself: "try again" would invite a
     press that can never work for them. */
  function boardDeleteErrorText(status) {
    if (status === 403) return "เฉพาะเจ้าของห้องที่ลบกระดานได้";
    if (status === 404) return "ไม่พบกระดานนี้แล้ว";
    return "ลบไม่สำเร็จ พอกดค้างอีกครั้ง";
  }

  function finishHold() {
    cancelAnimationFrame(holdRaf);
    holdRaf = 0;
    deleting = true;
    holdBtn.disabled = true;
    holdLbl.textContent = "กำลังลบ...";
    holdFill.style.width = "100%";
    const id = pendingId;
    fetch("/api/boards/" + encodeURIComponent(id), { method: "DELETE" })
      .then((res) => {
        if (!res.ok) throw new Error(boardDeleteErrorText(res.status));
        for (const card of cardsFor(id)) card.remove();
        prototypes.delete(id);
        searchText.delete(id);
        boardStatus.delete(id);
        deleting = false;
        modal.hidden = true;
        syncModals();
        pendingId = null;
        const trigger = deleteTrigger;
        deleteTrigger = null;
        layout();
        applyFilter();
        restoreFocus(trigger);
      })
      .catch((error) => {
        deleting = false;
        holdBtn.disabled = false;
        holdLbl.textContent = (error && error.message) || "ลบไม่สำเร็จ พอกดค้างอีกครั้ง";
        holdFill.style.width = "0%";
      });
  }

  function tickHold() {
    const ratio = Math.min(1, (performance.now() - holdStart) / HOLD_MS);
    holdFill.style.width = ratio * 100 + "%";
    if (ratio >= 1) {
      finishHold();
      return;
    }
    holdRaf = requestAnimationFrame(tickHold);
  }

  function startHold(event) {
    if (deleting || !pendingId) return;
    event.preventDefault();
    holdStart = performance.now();
    if (holdBtn.setPointerCapture && event.pointerId !== undefined) {
      try { holdBtn.setPointerCapture(event.pointerId); } catch (err) {}
    }
    cancelAnimationFrame(holdRaf);
    holdRaf = requestAnimationFrame(tickHold);
  }

  // one delegated handler for the whole catalogue: cards are cloned between
  // sections, so the listener lives on the wrapper that never gets replaced
  boardsEl.addEventListener("click", (event) => {
    const target = event.target;
    // tag chips are buttons, but a click on one opens a picker instead of the
    // board: opening a board from here would make tagging a navigation
    const cardTags = target.closest && target.closest("button.card-tags");
    if (cardTags) {
      event.preventDefault();
      if (!canManageBoardsHere() || !tagsLoaded) return;
      const card = cardTags.closest(".card");
      if (!card) return;
      const slug = card.dataset.slug;
      const section = card.dataset.section || "";
      if (activePickerState("board", slug, section)) hideTagMenus(true);
      else openTagPickerFor("board", slug, section, true, cardTags);
      return;
    }
    // a picker owns all of its clicks: the checkboxes write through change, and
    // letting a click fall through would close the menu on its first use
    if (target.closest && target.closest(".tag-menu")) return;
    // the status badge on a card is the menu trigger; a click on the menu's own
    // radios is handled by change and must not toggle the menu shut
    const statusTrigger = target.closest && target.closest('.status-chip[data-role="status-trigger"]');
    if (statusTrigger) {
      event.preventDefault();
      const card = statusTrigger.closest(".card");
      const pick = card && [...card.querySelectorAll(".status-pick")].find((node) => !node.hidden);
      if (!card || !pick) return;
      const open = openMenu && openMenu.slug === card.dataset.slug && openMenu.section === (card.dataset.section || "");
      if (open) {
        hideMenus(true);
        return;
      }
      hideMenus(false);
      showMenu(card, null, statusTrigger);
      return;
    }
    if (target.closest && target.closest(".status-menu")) return;
    const menuTrigger = target.closest && target.closest("button.card-menu-btn");
    if (menuTrigger) {
      event.preventDefault();
      const card = menuTrigger.closest(".card");
      if (!card) return;
      if (cardMenuState && cardMenuState.trigger === menuTrigger) closeCardMenu(true);
      else openCardMenu(card, menuTrigger);
      return;
    }
    const sect = target.closest && target.closest("[data-act]");
    if (sect && sect.dataset.act === "section-toggle") {
      event.preventDefault();
      const section = sect.closest(".board-section");
      if (section) toggleSection(section);
      return;
    }
    const rename = target.closest && target.closest(".rename");
    if (rename && !rename.disabled) {
      event.preventDefault();
      const card = rename.closest(".card");
      const h2 = card && card.querySelector("h2");
      if (rename.dataset.id) openRename(rename.dataset.id, h2 ? h2.textContent : "", rename);
      return;
    }
    const btn = target.closest && target.closest(".del");
    if (!btn || btn.disabled) return;
    event.preventDefault();
    const id = btn.dataset.id;
    if (id) openDelete(id, btn);
  });

  // a tag checkbox is one write; the menu is rebuilt by the optimistic redraw,
  // so the listener has to be delegation rather than per-checkbox
  boardsEl.addEventListener("change", (event) => {
    const box = event.target;
    if (!box || box.type !== "checkbox" || !box.closest(".tag-menu") || box.disabled) return;
    commitTagToggle(box);
  });

  // the picker lives on <body>, outside the boards wrapper, so it needs its
  // own delegation for the checkbox writes
  if (tagPopover) {
    tagPopover.addEventListener("change", (event) => {
      const box = event.target;
      if (!box || box.type !== "checkbox" || box.disabled) return;
      commitTagToggle(box);
    });
    tagPopover.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        hideTagMenus(true);
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const boxes = Array.from(
        tagPopover.querySelectorAll(".tag-option:not([hidden]) input[type=checkbox]:not(:disabled)"),
      );
      if (!boxes.length) return;
      event.preventDefault();
      const current = boxes.indexOf(document.activeElement);
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next =
        current < 0
          ? event.key === "ArrowDown"
            ? 0
            : boxes.length - 1
          : (current + step + boxes.length) % boxes.length;
      boxes[next].focus();
    });
  }

  // the status menu is a single-choice list, so the write happens on the
  // click that picks a row (a radio's change never fires for the current row)
  boardsEl.addEventListener("keydown", (event) => {
    if (!openMenu) return;
    const box = event.target;
    if (!box || box.type !== "radio" || !box.closest(".status-menu")) return;
    // Space is the native radio activation (it arrives as a click below)
    if (event.key === "Enter") {
      event.preventDefault();
      const card = box.closest(".card");
      if (!card) return;
      commitStatus(card.dataset.slug, box.value || "");
    }
  });
  boardsEl.addEventListener("change", (event) => {
    const box = event.target;
    if (!box || box.type !== "radio" || !box.closest(".status-menu") || box.disabled) return;
    if (!canManageBoardsHere()) return;
    const card = box.closest(".card");
    if (!card) return;
    commitStatus(card.dataset.slug, box.value || "");
  });

  // Floating menus follow their triggers while the page scrolls; closing them
  // mid-scroll would steal the click that caused the scroll.
  window.addEventListener(
    "scroll",
    (event) => {
      if (openTagPicker) requestAnimationFrame(positionTagPopover);
      if (cardMenuState) requestAnimationFrame(placeCardMenu);
    },
    true,
  );
  window.addEventListener("resize", () => {
    if (openTagPicker) requestAnimationFrame(positionTagPopover);
    if (cardMenuState) requestAnimationFrame(placeCardMenu);
  });

  // an outside click closes the menu; a click inside it (another tick) does not
  document.addEventListener("pointerdown", (event) => {
    const insideTag =
      event.target.closest &&
      (event.target.closest(".tag-pick") ||
        event.target.closest(".sect-tag-pick") ||
        event.target.closest(".tag-menu"));
    if (openTagPicker && !insideTag) hideTagMenus(false);
    const insideCardMenu =
      event.target.closest &&
      (inCardMenu(event.target) || event.target.closest("button.card-menu-btn"));
    if (cardMenuState && !insideCardMenu) closeCardMenu(false);
  });

  document.getElementById("del-cancel").addEventListener("click", closeDelete);
  modal.addEventListener("pointerdown", (event) => {
    if (event.target === modal) closeDelete();
  });

  /* -------------------------------------------------------- tag manager */
  const TAG_COLOR_NAMES = {
    violet: "ม่วง",
    blue: "น้ำเงิน",
    teal: "เขียวน้ำทะเล",
    amber: "เหลืองอำพัน",
    rose: "ชมพู",
    slate: "เทา",
  };
  const tagModal = document.getElementById("tag-modal");
  const tagForm = document.getElementById("tag-form");
  const tagNameInput = document.getElementById("tag-name-input");
  const tagColorNew = document.getElementById("tag-color-new");
  const tagCreateBtn = document.getElementById("tag-create");
  const tagNote = document.getElementById("tag-note");
  const tagListEl = document.getElementById("tag-list");
  const tagDelModal = document.getElementById("tag-del-modal");
  const tagDelTitle = document.getElementById("tag-del-title");
  const tagDelDetail = document.getElementById("tag-del-detail");
  const tagDelConfirm = document.getElementById("tag-del-confirm");
  let tagEditId = null;
  let tagManagerBusy = false;
  let tagDelBusy = false;

  function pickedNewTagColor() {
    const picked = tagColorNew.querySelector('input[name="tag-color"]:checked');
    return picked && COLORS.includes(picked.value) ? picked.value : "slate";
  }

  function openTagManager(trigger) {
    if (!canManageBoardsHere()) return;
    tagEditId = null;
    tagManagerBusy = false;
    tagNote.hidden = true;
    tagNote.textContent = "";
    tagNameInput.value = "";
    tagCreateBtn.disabled = false;
    tagModal.hidden = false;
    tagModal._trigger = trigger || null;
    renderTagManager();
    // a re-read only matters when the vocabulary actually changed; re-rendering
    // rows under the user's hands eats a click aimed at the add button
    const signature = () => tags.map((tag) => tag.id + ":" + tag.name + ":" + tag.color + ":" + tag.order).join("|");
    const before = signature();
    loadTags().then(() => {
      if (tagModal.hidden || tagEditId || tagManagerBusy) return;
      if (signature() !== before) renderTagManager();
    });
    tagNameInput.focus();
  }

  function closeTagManager() {
    if (tagManagerBusy) return;
    tagCreateBtn.disabled = false;
    const trigger = tagModal._trigger;
    tagModal.hidden = true;
    syncModals();
    tagModal._trigger = null;
    tagEditId = null;
    if (trigger && trigger.isConnected) trigger.focus();
  }

  function showTagNote(text) {
    tagNote.textContent = text;
    tagNote.hidden = false;
  }

  function renderTagManager() {
        tagListEl.replaceChildren();
    if (!tags.length) {
      const none = document.createElement("p");
      none.className = "muted tag-empty";
      none.textContent = "ห้องนี้ยังไม่มี tag";
      tagListEl.appendChild(none);
      return;
    }
    for (let at = 0; at < tags.length; at += 1) {
      const tag = tags[at];
      const row = document.createElement("div");
      row.className = "tag-row";
      row.dataset.tagId = tag.id;
      if (tagEditId === tag.id) {
        row.classList.add("editing");
        const input = document.createElement("input");
        input.type = "text";
        input.className = "tag-row-name";
        input.value = tag.name;
        input.maxLength = 40;
        input.setAttribute("aria-label", "ชื่อ tag");
        const select = document.createElement("select");
        select.className = "tag-row-color";
        select.setAttribute("aria-label", "สีของ tag");
        for (const color of COLORS) {
          const option = document.createElement("option");
          option.value = color;
          option.textContent = TAG_COLOR_NAMES[color];
          option.selected = color === tag.color;
          select.appendChild(option);
        }
        const save = document.createElement("button");
        save.type = "button";
        save.className = "tag-row-btn tag-row-save";
        save.dataset.tagAct = "save";
        save.textContent = "บันทึก";
        const cancel = document.createElement("button");
        cancel.type = "button";
        cancel.className = "tag-row-btn tag-row-cancel";
        cancel.dataset.tagAct = "cancel";
        cancel.textContent = "ยกเลิก";
        row.append(input, select, save, cancel);
        tagListEl.appendChild(row);
        continue;
      }
      const dot = document.createElement("span");
      dot.className = "tag-dot";
      dot.dataset.color = tag.color;
      dot.style.setProperty("--tag", "var(--g-" + tag.color + ")");
      dot.setAttribute("aria-hidden", "true");
      const name = document.createElement("span");
      name.className = "tag-row-title";
      name.textContent = tag.name;
      name.title = tag.name;
      const usage = tagCountFor(tag.id);
      const boards = Math.max(Number(tag.boardCount) || 0, usage.boards);
      const count = document.createElement("span");
      count.className = "tag-row-count";
      count.textContent = boards + " กระดาน";
      // per-room and shared: this checkbox is the column switch the Kanban bar
      // opens, so both places read and write the same Tag.kanban flag
      const kanbanLabel = document.createElement("label");
      kanbanLabel.className = "tag-row-kanban";
      kanbanLabel.title = "แสดงเป็นคอลัมน์ Kanban";
      const kanbanBox = document.createElement("input");
      kanbanBox.type = "checkbox";
      kanbanBox.dataset.tagId = tag.id;
      kanbanBox.checked = Boolean(tag.kanban);
      kanbanBox.setAttribute("aria-label", "แสดง tag " + tag.name + " เป็นคอลัมน์ Kanban");
      const kanbanText = document.createElement("span");
      kanbanText.textContent = "คอลัมน์";
      kanbanLabel.append(kanbanBox, kanbanText);
      const up = document.createElement("button");
      up.type = "button";
      up.className = "tag-row-btn tag-row-move";
      up.dataset.tagAct = "up";
      up.disabled = at === 0;
      up.textContent = "↑";
      up.title = "เลื่อนขึ้น";
      up.setAttribute("aria-label", "เลื่อน tag " + tag.name + " ขึ้น");
      const down = document.createElement("button");
      down.type = "button";
      down.className = "tag-row-btn tag-row-move";
      down.dataset.tagAct = "down";
      down.disabled = at === tags.length - 1;
      down.textContent = "↓";
      down.title = "เลื่อนลง";
      down.setAttribute("aria-label", "เลื่อน tag " + tag.name + " ลง");
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "tag-row-btn tag-row-edit";
      edit.dataset.tagAct = "edit";
      edit.textContent = "แก้ไข";
      row.append(dot, name, count, kanbanLabel, up, down, edit);
      if (canDeleteTagsHere()) {
        const del = document.createElement("button");
        del.type = "button";
        del.className = "tag-row-btn tag-row-del";
        del.dataset.tagAct = "del";
        del.title = "ลบ tag";
        del.setAttribute("aria-label", "ลบ tag " + tag.name);
        del.innerHTML = ICONS.trash;
        row.appendChild(del);
      }
      tagListEl.appendChild(row);
    }
  }

  function saveTagEdit(row) {
    const tag = tagById(row.dataset.tagId);
    if (!tag || tagManagerBusy) return;
    const input = row.querySelector(".tag-row-name");
    const select = row.querySelector(".tag-row-color");
    const name = input ? input.value.trim() : "";
    const color = select && COLORS.includes(select.value) ? select.value : tag.color;
    if (!name) {
      showTagNote("ชื่อ tag ต้องไม่ว่าง");
      if (input) input.focus();
      return;
    }
    tagManagerBusy = true;
    tagCreateBtn.disabled = true;
    apiJson("PATCH", "/api/rooms/" + encodeURIComponent(currentRoom) + "/tags/" + encodeURIComponent(tag.id), {
      name,
      color,
    })
      .then(({ ok, status, data }) => {
        if (!ok) throw new Error(String(status));
        const fresh = normalizeTag(data && data.tag);
        if (fresh) tags = tags.map((entry) => (entry.id === fresh.id ? fresh : entry));
        tagEditId = null;
        tagNote.hidden = true;
        return loadTags();
      })
      .then(() => {
        renderTagManager();
        renderTagViews();
        toast("บันทึก tag แล้ว");
      })
      .catch((error) => {
        const status = Number(error && error.message) || 0;
        showTagNote(status === 409 ? "มีชื่อ tag นี้อยู่แล้ว" : "บันทึก tag ไม่สำเร็จ");
        tagCreateBtn.disabled = false;
      })
      .finally(() => {
        tagManagerBusy = false;
        tagCreateBtn.disabled = false;
      });
  }

  function moveTag(tagId, delta) {
    if (tagManagerBusy) return;
    const at = tags.findIndex((tag) => tag.id === tagId);
    const to = at + delta;
    if (at < 0 || to < 0 || to >= tags.length) return;
    tagManagerBusy = true;
    apiJson("PATCH", "/api/rooms/" + encodeURIComponent(currentRoom) + "/tags/" + encodeURIComponent(tagId), {
      order: to,
    })
      .then(({ ok, status }) => {
        if (!ok) throw new Error(String(status));
        return loadTags();
      })
      .then(() => {
        renderTagManager();
        renderTagViews();
      })
      .catch(() => {
        showTagNote("จัดลำดับ tag ไม่สำเร็จ");
        tagCreateBtn.disabled = false;
      })
      .finally(() => {
        tagManagerBusy = false;
      });
  }

  /* One checkbox is one PATCH: the room shares the column set, so everyone's
     next Kanban render reads the same flag. A refusal restores the box. */
  function commitKanbanColumn(box) {
    const tag = tagById(box.dataset.tagId);
    if (!tag || tagManagerBusy) {
      if (tagManagerBusy) box.checked = !box.checked;
      return;
    }
    const next = box.checked;
    tagManagerBusy = true;
    tagCreateBtn.disabled = true;
    apiJson("PATCH", "/api/rooms/" + encodeURIComponent(currentRoom) + "/tags/" + encodeURIComponent(tag.id), {
      kanban: next,
    })
      .then(({ ok, status, data }) => {
        if (!ok) throw new Error(String(status));
        const fresh = normalizeTag(data && data.tag);
        if (fresh) tags = tags.map((entry) => (entry.id === fresh.id ? fresh : entry));
        return loadTags();
      })
      .then(() => {
        renderTagManager();
        renderTagViews();
        // a column can appear or disappear while the board is looking at it
        if (currentView() === "kanban") {
          layout();
          applyFilter();
        }
        toast(next ? "แสดง “" + tag.name + "” เป็นคอลัมน์ Kanban แล้ว" : "เอา “" + tag.name + "” ออกจากคอลัมน์แล้ว");
      })
      .catch(() => {
        box.checked = !next;
        showTagNote("บันทึกคอลัมน์ Kanban ไม่สำเร็จ");
      })
      .finally(() => {
        tagManagerBusy = false;
        tagCreateBtn.disabled = false;
      });
  }

  function openTagDelete(tag, trigger) {
    if (!tag || !canDeleteTagsHere()) return;
    tagDeleteTarget = tag;
    tagDelBusy = false;
    tagDelConfirm.disabled = false;
    tagDelConfirm.textContent = "ลบ tag";
    tagDelTitle.textContent = "ลบ tag “" + tag.name + "” ?";
    const usage = tagCountFor(tag.id);
    tagDelDetail.textContent =
      "ใช้กับ " + usage.boards + " กระดาน — การลบจะเอา tag นี้ออกจากทุกที่";
    tagDelModal.hidden = false;
    tagDelModal._trigger = trigger || null;
    tagDelConfirm.focus();
    // the server's counts are the truth; the local map can miss links made
    // from another tab since this page loaded
    fetch("/api/rooms/" + encodeURIComponent(currentRoom) + "/tags")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        const fresh = data && Array.isArray(data.tags) ? data.tags.find((entry) => entry.id === tag.id) : null;
        if (!fresh || tagDelModal.hidden || !tagDeleteTarget || tagDeleteTarget.id !== tag.id) return;
        tagDelDetail.textContent =
          "ใช้กับ " + (fresh.boardCount || 0) + " กระดาน — การลบจะเอา tag นี้ออกจากทุกที่";
      })
      .catch(() => {});
  }

  function closeTagDelete() {
    if (tagDelBusy) return;
    const trigger = tagDelModal._trigger;
    tagDelModal.hidden = true;
    syncModals();
    tagDelModal._trigger = null;
    tagDeleteTarget = null;
    if (trigger && trigger.isConnected) trigger.focus();
  }

  tagListEl.addEventListener("click", (event) => {
    const button = event.target.closest("[data-tag-act]");
    if (!button) return;
    const row = button.closest(".tag-row");
    if (!row) return;
    const tag = tagById(row.dataset.tagId);
    const act = button.dataset.tagAct;
    if (act === "edit") {
      tagEditId = row.dataset.tagId;
      tagNote.hidden = true;
      renderTagManager();
      const input = tagListEl.querySelector(".tag-row-name");
      if (input) {
        input.focus();
        input.select();
      }
    } else if (act === "cancel") {
      tagEditId = null;
      renderTagManager();
    } else if (act === "save") {
      saveTagEdit(row);
    } else if (act === "up" && tag) {
      moveTag(tag.id, -1);
    } else if (act === "down" && tag) {
      moveTag(tag.id, 1);
    } else if (act === "del" && tag) {
      openTagDelete(tag, button);
    }
  });

  tagListEl.addEventListener("change", (event) => {
    const box = event.target.closest('input[type="checkbox"][data-tag-id]');
    if (box) commitKanbanColumn(box);
  });

  tagListEl.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    const input = event.target.closest(".tag-row-name");
    if (!input) return;
    event.preventDefault();
    const row = input.closest(".tag-row");
    if (row) saveTagEdit(row);
  });

  tagForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (tagManagerBusy) return;
    const name = tagNameInput.value.trim();
        if (!name) {
      showTagNote("ชื่อ tag ต้องไม่ว่าง");
      tagNameInput.focus();
      return;
    }
    tagManagerBusy = true;
    tagCreateBtn.disabled = true;
    tagNote.hidden = true;
    apiJson("POST", "/api/rooms/" + encodeURIComponent(currentRoom) + "/tags", {
      name,
      color: pickedNewTagColor(),
    })
      .then(({ ok, status, data }) => {
        if (!ok) throw new Error(String(status));
        const fresh = normalizeTag(data && data.tag);
        if (fresh && !tagById(fresh.id)) tags = tags.concat([fresh]);
        tagNameInput.value = "";
        return loadTags();
      })
      .then(() => {
        renderTagManager();
        renderTagViews();
        toast("เพิ่ม tag แล้ว");
        tagNameInput.focus();
      })
      .catch((error) => {
        const status = Number(error && error.message) || 0;
        showTagNote(status === 409 ? "มีชื่อ tag นี้อยู่แล้ว" : "เพิ่ม tag ไม่สำเร็จ");
      })
      .finally(() => {
        tagManagerBusy = false;
        tagCreateBtn.disabled = false;
      });
  });

  tagDelConfirm.addEventListener("click", () => {
    const tag = tagDeleteTarget;
    if (!tag || tagDelBusy) return;
    tagDelBusy = true;
    tagDelConfirm.disabled = true;
    tagDelConfirm.textContent = "กำลังลบ…";
    apiJson("DELETE", "/api/rooms/" + encodeURIComponent(currentRoom) + "/tags/" + encodeURIComponent(tag.id))
      .then(({ ok, status }) => {
        if (!ok) throw new Error(String(status));
        tags = tags.filter((entry) => entry.id !== tag.id);
        for (const [slug, list] of boardTags) {
          boardTags.set(slug, list.filter((entry) => entry.id !== tag.id));
        }
        for (const card of cards()) {
          if (!Array.isArray(card.tagDetails)) continue;
          card.tagDetails = card.tagDetails.filter((entry) => entry.id !== tag.id);
        }
        if (activeTag === tag.id) activeTag = "all";
        tagDelBusy = false;
        tagDelConfirm.disabled = false;
        tagDelConfirm.textContent = "ลบ tag";
        tagDelModal.hidden = true;
        syncModals();
        tagDelModal._trigger = null;
        tagDeleteTarget = null;
        renderTagManager();
        renderTagViews();
        toast("ลบ tag “" + tag.name + "” แล้ว");
      })
      .catch((error) => {
        tagDelBusy = false;
        tagDelConfirm.disabled = false;
        tagDelConfirm.textContent = "ลบ tag";
        const status = Number(error && error.message) || 0;
        tagDelDetail.textContent =
          status === 403 ? "เฉพาะเจ้าของห้องเท่านั้นที่ลบ tag ได้" : "ลบ tag ไม่สำเร็จ";
      });
  });

  document.getElementById("tag-close").addEventListener("click", closeTagManager);
  document.getElementById("tag-del-cancel").addEventListener("click", closeTagDelete);
  tagModal.addEventListener("pointerdown", (event) => {
    if (event.target === tagModal) closeTagManager();
  });
  tagDelModal.addEventListener("pointerdown", (event) => {
    if (event.target === tagDelModal) closeTagDelete();
  });

  /* ------------------------------------------------------- new board type */
  const typeModal = document.getElementById("type-modal");
  const newBoard = document.getElementById("new-board");
  let typeBusy = false;

  function openTypeModal() {
    if (!typeModal.hidden || typeBusy || !canWriteHere) return;
    typeModal.hidden = false;
    typeModal._trigger = newBoard;
    const card = typeModal.querySelector(".modal-card");
    if (card) card.focus();
  }

  function closeTypeModal() {
    if (typeModal.hidden) return;
    typeModal.hidden = true;
    const trigger = typeModal._trigger;
    typeModal._trigger = null;
    if (trigger && trigger.isConnected) trigger.focus();
  }

  // progressive enhancement: without JS the link still opens the Excalidraw
  // editor, the only kind that existed before drawDB
  newBoard?.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openTypeModal();
  });

  document.getElementById("type-cancel").addEventListener("click", closeTypeModal);
  typeModal.addEventListener("pointerdown", (event) => {
    if (event.target === typeModal) closeTypeModal();
  });

  typeModal.addEventListener("click", async (event) => {
    const choice = event.target.closest(".type-choice");
    if (!choice || typeBusy) return;
    const type = choice.dataset.type === "drawdb" ? "drawdb" : "excalidraw";
    typeBusy = true;
    for (const button of typeModal.querySelectorAll(".type-choice")) button.disabled = true;
    try {
      const res = await fetch("/api/boards", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roomId: currentRoom || undefined, type }),
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const created = await res.json();
      if (!created || !created.id) throw new Error("no board id");
      location.href = "/" + (type === "drawdb" ? "d" : "b") + "/" + encodeURIComponent(created.id);
    } catch (error) {
      typeBusy = false;
      for (const button of typeModal.querySelectorAll(".type-choice")) button.disabled = false;
      toast("สร้างกระดานไม่สำเร็จ", "error");
    }
  });

  /* ------------------------------------------------------------ modal trap */
  // While a dialog is open the rest of the page is inert, so Tab, clicks and
  // screen-reader navigation stay inside it. The open set is read from the DOM
  // on every change, which also covers the submit paths that hide a dialog
  // without going through closeX().
  function syncModals() {
    const anyOpen = [...document.querySelectorAll(".modal")].some((box) => !box.hidden);
    for (const child of document.body.children) {
      if (child.tagName === "SCRIPT" || child.classList.contains("modal")) continue;
      // the toast is a live region, not a control: keep it announcing
      if (child === toastEl) continue;
      child.inert = anyOpen;
    }
  }

  function topModal() {
    const open = [...document.querySelectorAll(".modal")].filter((box) => !box.hidden);
    return open.length ? open[open.length - 1] : null;
  }

  function focusablesIn(root) {
    const selector = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';
    return [...root.querySelectorAll(selector)].filter(
      (el) => !el.disabled && el.getClientRects().length > 0,
    );
  }

  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Tab") return;
      const box = topModal();
      if (!box) return;
      const card = box.querySelector(".modal-card");
      if (!card) return;
      const items = focusablesIn(card);
      if (!items.length) {
        event.preventDefault();
        card.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      const inside = card.contains(active);
      if (event.shiftKey) {
        if (!inside || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!inside || active === last) {
        event.preventDefault();
        first.focus();
      }
    },
    true,
  );

  for (const box of document.querySelectorAll(".modal")) {
    new MutationObserver(syncModals).observe(box, {
      attributes: true,
      attributeFilter: ["hidden"],
    });
  }

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    // a dialog is modal, so it is what Escape must close first, even if a card
    // menu was left open underneath the scrim
    // a page the build wrote for a deployment without rooms has no dialogs:
    // Escape must still close the card menus it does have
    if (roomModal && !roomModal.hidden) closeRoomModal();
    else if (moveModal && !moveModal.hidden) closeMove();
    else if (!typeModal.hidden) closeTypeModal();
    else if (!renameModal.hidden) closeRename();
    else if (!modal.hidden) closeDelete();
    else if (tagDelModal && !tagDelModal.hidden) closeTagDelete();
    else if (tagModal && !tagModal.hidden) closeTagManager();
    else if (statusDelModal && !statusDelModal.hidden) closeStatusDelete();
    else if (statusModal && !statusModal.hidden) closeStatusManager();
    else if (cardMenuState) closeCardMenu(true);
    else if (openTagPicker) hideTagMenus(true);
    else if (drawerOpen()) closeDrawer(true);
  });
  holdBtn.addEventListener("pointerdown", startHold);
  holdBtn.addEventListener("pointerup", stopHold);
  holdBtn.addEventListener("pointercancel", stopHold);
  holdBtn.addEventListener("keydown", (event) => {
    if ((event.key === " " || event.key === "Enter") && !event.repeat) startHold(event);
  });
  holdBtn.addEventListener("keyup", (event) => {
    if (event.key === " " || event.key === "Enter") stopHold();
  });

  // Boards saved through the editor may not have a rendered preview yet: list
  // them straight from the API so nothing on the server is invisible. The
  // banner's retry button calls this again; a failure must not blank the page,
  // because the cards on screen are the last known good state.
  function bootBoards() {
    return fetch("/api/boards?room=" + encodeURIComponent(currentRoom))
      .then((res) => {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then((data) => {
        if (!data || !Array.isArray(data.boards)) throw new Error("bad /api/boards answer");
        const boards = data.boards;
        const alive = new Set(boards.map((board) => board.id));
        // An empty answer while the page shows cards is stale data, not a set of
        // deletions: pruning on it would wipe a grid that was fine a moment ago.
        // Keep the built cards, say so, and let the retry button ask again. Any
        // non-empty answer is trusted, so a board deleted elsewhere still goes.
        const stale = boards.length === 0 && prototypes.size > 0;
        let removed = 0;
        if (stale) showBanner(STALE_LIST_TEXT);
        // The page is a snapshot: a board deleted after the last build must not
        // stay clickable here until someone rebuilds the catalog.
        if (!stale) {
          for (const slug of [...prototypes.keys()]) {
            if (alive.has(slug)) continue;
            prototypes.delete(slug);
            searchText.delete(slug);
            boardStatus.delete(slug);
            removed += 1;
          }
        }
        // Renames in the editor only write the sidecar, so the static card keeps
        // the name it was built with. Refresh it here instead of keeping two
        // names for the same board until someone rebuilds the catalogue.
        const byId = new Map(boards.map((board) => [board.id, board]));
        let restatus = false;
        for (const slug of [...prototypes.keys()]) {
          const board = byId.get(slug);
          if (!board) continue;
          updateCardTitle(slug, board.title || board.id, board.subtitle || "");
          // this answer may land after a move the page already made: the
          // server's row is newer than the one the page was built from
          if (!stale && (boardStatus.get(slug) || "") !== (board.statusId || "")) {
            if (board.statusId) boardStatus.set(slug, board.statusId);
            else boardStatus.delete(slug);
            restatus = true;
          }
        }
        if (restatus) {
          layout();
          applyFilter();
        }
        const known = new Set(prototypes.keys());
        let added = 0;
        for (const board of boards) {
          if (known.has(board.id)) continue;
          const type = board.type === "drawdb" ? "drawdb" : "excalidraw";
          const encoded = encodeURIComponent(board.id);
          const href = "/" + (type === "drawdb" ? "d" : "b") + "/" + encoded;
          const download =
            type === "drawdb"
              ? "/api/boards/" + encoded + "/diagram/export"
              : "/scenes/" + encoded + ".excalidraw";
          const shot =
            type === "drawdb"
              ? '<a class="shot" href="' + href + '"><img src="/preview/' + encoded + '.png" alt="" loading="lazy"></a>'
              : '<a class="shot" href="' + href + '"><span class="placeholder">บันทึกบนเซิร์ฟเวอร์</span></a>';
          const badge =
            type === "drawdb"
              ? '<span class="type-badge" data-type="drawdb" title="แผนภาพฐานข้อมูล">drawDB</span>'
              : '<span class="type-badge" data-type="excalidraw" title="กระดาน Excalidraw">Excalidraw</span>';
          const card = document.createElement("article");
          card.className = "card";
          card.dataset.slug = board.id;
          card.dataset.type = type;
          card.dataset.weight = weightFor(type === "drawdb" ? 0 : board.elements);
          card.dataset.elements = String(board.elements ?? 0);
          const statusName = statusNameOf(board.statusId || "");
          card.dataset.status = board.statusId || "";
          card.dataset.statusName = board.statusId ? statusName : "";
          card.dataset.search = (board.id + " " + (board.title || "") + " " + type).toLowerCase();
          card.innerHTML =
            shot +
            '<div class="body"><div class="card-head"><h2><a class="title-link" href="' + href + '"></a></h2>' + badge + '</div><p class="meta"></p>' +
            '<div class="status-row" data-slug="' + board.id + '"></div>' +
            (canWriteHere
              ? '<div class="picks"><div class="status-pick" hidden><div class="status-menu" hidden></div></div>' +
                '<div class="room-pick" hidden><button type="button" class="card-room" aria-haspopup="true" aria-expanded="false">' +
                '<span class="lbl">ย้ายห้อง</span><span class="chev">' + ICONS.chevron + '</span></button>' +
                '<div class="room-pick-menu" hidden></div></div></div>'
              : '<div class="picks"></div>') +
            '<div class="actions">' +
            '<a class="primary" href="' + href + '">เปิด</a><span class="grow"></span>' +
            (canWriteHere
              ? '<button class="iconbtn rename" type="button" aria-label="แก้ชื่อกระดาน" title="แก้ชื่อกระดาน">' +
                ICONS.pencil + '<span>แก้ชื่อ</span></button>'
              : '') +
            '<a class="iconbtn" download aria-label="ดาวน์โหลด" title="ดาวน์โหลด">' + ICONS.download + '</a>' +
            (mayDeleteHere()
              ? '<button class="iconbtn danger del" type="button" aria-label="ลบกระดาน" title="ลบ">' +
                ICONS.trash + '<span>ลบ</span></button>'
              : "") +
            '</div></div>';
          const rename = card.querySelector(".rename");
          if (rename) rename.dataset.id = board.id;
          const del = card.querySelector(".del");
          if (del) del.dataset.id = board.id;
          card.querySelector(".meta").textContent =
            type === "drawdb"
              ? "แผนภาพฐานข้อมูล · " + fmtSize(board.bytes) + " · " + thaiDay(board.updated)
              : (board.elements ?? "?") + " องค์ประกอบ · " + fmtSize(board.bytes) + " · " + thaiDay(board.updated);
          card.querySelector(".meta").title = thaiDate(board.updated);
          card.querySelector("a.iconbtn").href = download;
          paintCardTitle(card, board.id, board.title || board.id, board.subtitle || "");
          registerCard(card);
          if (board.statusId) boardStatus.set(board.id, board.statusId);
          else boardStatus.delete(board.id);
          added += 1;
        }
        if (added || removed) {
          layout();
          applyFilter();
        }

      })
      .catch((error) => {
        showBanner(SERVER_DOWN_TEXT);
        console.warn("boot: /api/boards failed", error);
      });
  }

  // start from the status hints the builder wrote, then let the API correct them
  for (const card of cards()) registerCard(card);
  hydrateBoardStateFromDom(boardsEl);
  syncBarChrome();
  // use the markup's statuses for the first paint when the build shipped them;
  // otherwise the flat grid stands until /api/rooms/:id/statuses answers and
  // lays the status view out itself
  if (!statusListPending()) layout();
  // the markup's own statuses and tags are the first vocabulary; loadTags and
  // loadStatuses only re-render what changed, so the bars start painted
  renderChips();
  renderTagFilterChips();
  renderTypeChips();
  // every dialog is declared by now; the observers above only fire on change
  syncModals();
  applyFilter();
  syncSidebar();
  bootBoards();
  loadStatuses();
  loadTags();
}
