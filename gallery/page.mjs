#!/usr/bin/env node
/**
 * gallery/page.mjs — the catalogue page template.
 *
 * One template, two callers: gallery/build.mjs renders it for the static
 * snapshot, and app/server.mjs renders it per request so a signed-in viewer
 * only ever receives the rooms they may see. Everything the page paints lives
 * in this file, so the two paths cannot drift apart.
 */

const THAI_MONTHS = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];

function formatDay(ms) {
  const d = new Date(ms);
  return `${d.getDate()} ${THAI_MONTHS[d.getMonth()]}`;
}

function formatDate(ms) {
  const d = new Date(ms);
  return `${d.getDate()} ${THAI_MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

// The footer's "อัปเดต …" line: the card date words plus the clock time. The
// build and the server both hand over a timestamp string; anything that does
// not parse as one is shown as it came.
function formatStamp(value) {
  const raw = value == null ? "" : String(value);
  const ms = typeof value === "number" ? value : Date.parse(raw);
  if (!raw || !Number.isFinite(ms)) return raw;
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${formatDate(ms)}, ${hh}:${mm}`;
}

/**
 * Hover title of a card's meta line: when the board last changed, and — once
 * someone's name is on that save — who it was. Boards that predate actors and
 * anonymous ones keep the plain date.
 */
function metaTooltip(entry) {
  const when = formatDate(entry.updated);
  return entry.updatedBy ? `${when} · แก้ล่าสุดโดย ${entry.updatedBy}` : when;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Same shape the server writes, so a hand-edited .rooms.json cannot put text
// where an id belongs.
const ROOM_ID_RE = /^room_[0-9a-f]{8}$/;
// The palette is the group palette: a dot means the same thing in both places.
const ROOM_COLORS = ["violet", "blue", "teal", "amber", "rose", "slate"];

// JSON that is safe inside <script>: a board title must not be able to close
// the tag or start a comment.
// The same six names as the group palette: a tag chip and a group dot then
// mean the same thing in both places, in light and dark.
const TAG_COLOR_NAMES = ["violet", "blue", "teal", "amber", "rose", "slate"];
// A small "group" glyph on an inherited tag; the chip's title carries the name.
const TAG_GROUP_ICON =
  '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" focusable="false"><path d="M8.5 11a3.2 3.2 0 1 0 0-6.4 3.2 3.2 0 0 0 0 6.4Z"/><path d="M2.5 19.4a6 6 0 0 1 12 0"/><path d="M16.2 5.2a3.2 3.2 0 0 1 0 6.2"/><path d="M17.4 13.8a6 6 0 0 1 4.1 5.6"/></svg>';

function tagColorOf(value) {
  return TAG_COLOR_NAMES.includes(value) ? value : "slate";
}

// One tag on a card: its colour is the background, and a tag inherited from
// the board's group is drawn as an outline with a small group icon so the two
// are distinguishable without relying on colour alone.
function tagChipMarkup(tag, groupNames) {
  const inherited = tag && tag.source === "group";
  const color = tagColorOf(tag && tag.color);
  const name = String((tag && tag.name) || "");
  const groupName = (groupNames && groupNames[tag.sourceId]) || "กลุ่ม";
  const title = inherited ? `มาจากกลุ่ม ${groupName}` : name;
  return `<span class="tag-chip${inherited ? " inherited" : ""}" data-tag-id="${escapeHtml(
    tag.id,
  )}" data-name="${escapeHtml(name)}" data-color="${color}" data-source="${
    inherited ? "group" : "board"
  }"${inherited ? ` data-source-id="${escapeHtml(tag.sourceId || "")}"` : ""} title="${escapeHtml(
    title,
  )}">${inherited ? '<span class="tag-group-icon" aria-hidden="true">' + TAG_GROUP_ICON + "</span>" : ""}<span class="tag-name">${escapeHtml(
    name,
  )}</span></span>`;
}

function tagChipsMarkup(details, groupNames, { slug = "", limit = 3 } = {}) {
  const list = (Array.isArray(details) ? details : []).filter(
    (tag) => tag && typeof tag.id === "string" && tag.id && typeof tag.name === "string" && tag.name,
  );
  const shown = limit > 0 ? list.slice(0, limit) : list;
  const rest = list.length - shown.length;
  return `<div class="tag-chips" data-slug="${escapeHtml(slug)}">${shown
    .map((tag) => tagChipMarkup(tag, groupNames))
    .join("")}${
    rest > 0
      ? `<span class="tag-chip more" title="${escapeHtml(
          list
            .slice(limit)
            .map((tag) => tag.name)
            .join(", "),
        )}">+${rest}</span>`
      : ""
  }</div>`;
}

function jsonForScript(value) {
  return JSON.stringify(value === undefined ? null : value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/* -------------------------------------------------------------------- page */

export function renderPage(entries, generatedAt, catalogue = null) {
  const ICON_DOWNLOAD =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 4v11"/><path d="M7.5 11.5L12 16l4.5-4.5"/><path d="M5 20h14"/></svg>';
  const ICON_TRASH =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 7h16"/><path d="M9 7V5h6v2"/><path d="M6 7l1 13h10l1-13"/></svg>';
  const ICON_PENCIL =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3z"/></svg>';
  const ICON_CHEVRON =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M6 9l6 6 6-6"/></svg>';
  const ICON_CHECK =
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5 12.5l4.5 4.5L19 7"/></svg>';
  const ICON_SEARCH =
    '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/></svg>';
  const ICON_MORE =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>';
  // three layouts for the board list: two tall cards, rows, and a bento tile set
  const ICON_VIEW_CARD =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3.5" y="3.5" width="7" height="17" rx="1.8"/><rect x="13.5" y="3.5" width="7" height="17" rx="1.8"/></svg>';
  const ICON_VIEW_LIST =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3" y="4" width="4.5" height="4.5" rx="1.2"/><path d="M10.5 6.2h10.5"/><rect x="3" y="9.8" width="4.5" height="4.5" rx="1.2"/><path d="M10.5 12h10.5"/><rect x="3" y="15.5" width="4.5" height="4.5" rx="1.2"/><path d="M10.5 17.8h10.5"/></svg>';
  const ICON_VIEW_BENTO =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3" y="3" width="9.5" height="9.5" rx="1.8"/><rect x="15" y="3" width="6" height="4.5" rx="1.4"/><rect x="15" y="10" width="6" height="11" rx="1.8"/><rect x="3" y="15" width="9.5" height="6" rx="1.4"/></svg>';
  // four layouts: cards, rows, bento tiles, and columns with a header each
  const ICON_VIEW_KANBAN =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3" y="3.5" width="5" height="17" rx="1.4"/><rect x="9.5" y="3.5" width="5" height="17" rx="1.4"/><rect x="16" y="3.5" width="5" height="17" rx="1.4"/><path d="M3.8 7.5h3.4M10.3 7.5h3.4M16.8 7.5h3.4"/></svg>';

  /* ---- rooms ---------------------------------------------------------------
     One request renders one room. `entries` is already filtered by the caller
     (app/server.mjs filters per request; the build writes the everyone room's
     snapshot), so this block only decides what the switcher offers and which
     room the page says it is showing. */
  const roomList = (Array.isArray(catalogue && catalogue.rooms) ? catalogue.rooms : [])
    .filter((room) => room && ROOM_ID_RE.test(String(room.id || "")))
    .map((room) => ({
      id: room.id,
      name: String(room.name || room.id),
      color: ROOM_COLORS.includes(room.color) ? room.color : "slate",
      everyone: room.everyone === true,
      role: room.role === "owner"
        ? "owner"
        : room.role === "member" || room.role === "editor"
          ? "editor"
          : room.role === "viewer"
            ? "viewer"
            : null,
      boardCount: Number(room.boardCount) || 0,
    }));
  const activeRoom =
    roomList.find((room) => room.id === (catalogue && catalogue.roomId)) ||
    roomList.find((room) => room.everyone) ||
    roomList[0] ||
    null;
  const roomId = activeRoom ? activeRoom.id : "";
  /* The room's tag vocabulary and the names of its groups, both optional: the
     build renders without a catalogue, and a deployment without tags simply
     has none. */
  const tagList = (Array.isArray(catalogue && catalogue.tags) ? catalogue.tags : [])
    .filter((tag) => tag && typeof tag.id === "string" && tag.id && typeof tag.name === "string" && tag.name)
    .map((tag) => ({
      id: tag.id,
      name: String(tag.name),
      color: tagColorOf(tag.color),
      order: Number.isFinite(tag.order) ? tag.order : 0,
      boardCount: Number(tag.boardCount) || 0,
      groupCount: Number(tag.groupCount) || 0,
    }));
  const groupNames = {};
  if (catalogue && catalogue.groupNames && typeof catalogue.groupNames === "object") {
    for (const [id, name] of Object.entries(catalogue.groupNames)) {
      if (typeof name === "string" && name) groupNames[id] = name;
    }
  }
  // AUTH_MODE=none has one identity and no member list: the dialog says so
  // instead of pretending it can manage people
  const noneMode = Boolean(catalogue && catalogue.noneMode);
  const canManageRoom = Boolean(catalogue && catalogue.canManage);
  // Tagging is working in a room, so any member may do it; deleting a tag is
  // the owner's call (the server answers 403 otherwise).
  const canEditTags = Boolean(catalogue && catalogue.canEditTags) || roomList.length === 0;
  const me =
    catalogue && catalogue.me && typeof catalogue.me.id === "string"
      ? { id: catalogue.me.id, name: String(catalogue.me.name || "") }
      : null;
  const authMode = catalogue && catalogue.authMode === "oidc" ? "oidc" : null;
  const loginHref =
    authMode && !me && typeof catalogue.loginHref === "string" ? catalogue.loginHref : "";
  // The header shows who is signed in. In oidc mode a signed-out visitor can
  // start a login when the page is reachable at all; with AUTH_REQUIRED on the
  // server redirects before this template renders.
  const authBlock = !authMode
    ? ""
    : me
      ? `      <span class="auth-user" title="${escapeHtml(me.name || me.id)}">
        <span class="auth-name">${escapeHtml(me.name || me.id)}</span>
        <form class="auth-logout" method="post" action="/auth/logout"><button type="submit" class="auth-btn">ออกจากระบบ</button></form>
      </span>
`
      : loginHref
        ? `      <a class="auth-btn auth-link" href="${escapeHtml(loginHref)}">เข้าสู่ระบบ</a>
`
        : "";
  // build.mjs renders without a catalogue: no rooms in the markup then
  const showRooms = roomList.length > 0;
  // Working in a room is membership; deleting a board or a group from under
  // everybody in it is the owner's call (the API answers 403 to a member), so
  // a member's card never offers the button. No rooms at all is the pre-rooms
  // deployment, where there is no role to ask.
  const mayDeleteBoards = !showRooms || canManageRoom;
  // a viewer reads the room: no new board, no rename, no move, no group or tag
  // editing. The server refuses these too, so this only keeps the page honest.
  const canWriteHere = !showRooms || Boolean(catalogue && catalogue.canWrite);
  // Making a room is open to anyone the server lets in (the API has no role
  // gate); a signed-out visitor in oidc mode would only get a 401, so no button.
  const canCreateRoom = showRooms && (!authMode || Boolean(me));
  // Rooms are links, not script: each one is a plain /?room=<id> URL, so a
  // reload, a bookmark or a shared link opens that room with no JavaScript.
  const roomRows = roomList
    .map((room) => {
      const on = room.id === roomId;
      return `        <a class="room-row" data-testid="room-row" href="/?room=${encodeURIComponent(room.id)}" data-room="${escapeHtml(room.id)}"${
        on ? ' aria-current="page"' : ""
      } title="${escapeHtml(room.name)} — ${room.boardCount} กระดาน">
          <span class="dot ${room.color}"></span>
          <span class="room-initial" aria-hidden="true">${escapeHtml(Array.from(room.name)[0] || "")}</span>
          <span class="room-row-name">${escapeHtml(room.name)}</span>
          <span class="room-row-count" title="จำนวนกระดาน">${room.boardCount}</span>
        </a>`;
    })
    .join("\n");
  const currentRoom = roomList.find((room) => room.id === roomId) || null;
  const roomTitle = currentRoom ? currentRoom.name : "Boards";
  const roomSidebar = showRooms
    ? `  <aside class="side" id="sidebar" aria-label="ห้อง">
    <div class="side-brand"><img src="/gallery/logo-64.png" alt="" width="24" height="24" decoding="async"><b>Boards</b><span class="grow"></span><button type="button" class="side-collapse" id="side-collapse" aria-controls="sidebar" aria-expanded="true" aria-label="ย่อแถบห้อง" title="ย่อแถบห้อง"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M7.5 2.5L4 6l3.5 3.5" /></svg></button><button type="button" class="side-close" id="side-close" aria-label="ปิดรายการห้อง"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" /></svg></button></div>
    <div class="side-search" id="side-search">
      <div class="side-search-field">
        <span class="side-search-icon" aria-hidden="true">${ICON_SEARCH}</span>
        <input type="search" id="search-input" class="side-search-input" placeholder="ค้นทุกห้อง…" aria-label="ค้นหากระดานทุกห้องที่คุณเข้าถึงได้" autocomplete="off" spellcheck="false" role="combobox" aria-expanded="false" aria-controls="search-panel" aria-autocomplete="list">
        <kbd class="side-search-key" id="search-key" aria-hidden="true">/</kbd>
      </div>
      <div class="search-panel" id="search-panel" role="listbox" aria-label="ผลการค้นหากระดานทุกห้อง" hidden></div>
    </div>
    <div class="side-head"><span>ห้องของฉัน</span><span class="side-head-meta"><span class="side-count" id="side-count" title="จำนวนห้อง">${roomList.length} ห้อง</span></span></div>
    <nav class="side-rooms" id="side-rooms" aria-label="รายชื่อห้อง">
${roomRows}
    </nav>
    <div class="side-foot">
      <button type="button" class="room-act" id="room-new" title="ห้องใหม่" aria-label="ห้องใหม่"${canCreateRoom ? "" : " hidden"}><span class="room-act-icon" aria-hidden="true">+</span><span class="room-act-label">ห้องใหม่</span></button>
      <button type="button" class="room-act" id="room-edit" title="จัดการห้องนี้" aria-label="จัดการห้องนี้"><span class="room-act-icon" aria-hidden="true">⚙</span><span class="room-act-label">จัดการห้องนี้</span></button>${
        noneMode ? `\n      <p class="room-note">ยังไม่ได้เชื่อมระบบผู้ใช้ — ทุกคนเห็นทุกห้อง</p>` : ""
      }
    </div>
  </aside>
`
    : "";
  const roomModals = showRooms
    ? `<div class="modal" id="room-modal" hidden>
  <form class="modal-card room-card" id="room-form" role="dialog" aria-modal="true" aria-labelledby="room-modal-title" novalidate tabindex="-1">
    <h2 id="room-modal-title">ห้องใหม่</h2>
    <p id="room-modal-sub">ตั้งชื่อห้องและเลือกสี — ห้องช่วยแยกกระดานของแต่ละทีม</p>
    <label class="field" for="room-name">
      <span>ชื่อห้อง</span>
      <input id="room-name" maxlength="40" autocomplete="off" spellcheck="false" required>
    </label>
    <fieldset class="colors" id="room-colors">
      <legend>สีของห้อง</legend>
      <label class="swatch" title="ม่วง" style="--sw: var(--g-violet)"><input type="radio" name="room-color" value="violet" aria-label="ม่วง" checked><span></span></label>
      <label class="swatch" title="น้ำเงิน" style="--sw: var(--g-blue)"><input type="radio" name="room-color" value="blue" aria-label="น้ำเงิน"><span></span></label>
      <label class="swatch" title="เขียวน้ำทะเล" style="--sw: var(--g-teal)"><input type="radio" name="room-color" value="teal" aria-label="เขียวน้ำทะเล"><span></span></label>
      <label class="swatch" title="เหลืองอำพัน" style="--sw: var(--g-amber)"><input type="radio" name="room-color" value="amber" aria-label="เหลืองอำพัน"><span></span></label>
      <label class="swatch" title="ชมพู" style="--sw: var(--g-rose)"><input type="radio" name="room-color" value="rose" aria-label="ชมพู"><span></span></label>
      <label class="swatch" title="เทา" style="--sw: var(--g-slate)"><input type="radio" name="room-color" value="slate" aria-label="เทา"><span></span></label>
    </fieldset>
    <section class="room-members" id="room-members" hidden>
      <h3>สมาชิก <span id="room-member-count" class="room-member-count"></span></h3>
      <ul id="room-member-list" class="room-member-list"></ul>
      <div class="room-add" id="room-add">
        <div class="person-search">
          <input id="room-add-id" type="text" autocomplete="off" spellcheck="false" placeholder="ค้นหาชื่อหรืออีเมล" aria-label="ค้นหาชื่อหรืออีเมลของสมาชิกใหม่" role="combobox" aria-expanded="false" aria-controls="room-add-results" aria-autocomplete="list">
          <div class="person-menu" id="room-add-results" role="listbox" aria-label="ผลการค้นหาบุคคล" hidden></div>
        </div>
        <select id="room-add-role" aria-label="บทบาทของสมาชิกใหม่">
          <option value="editor">แก้ไขได้</option>
          <option value="owner">เจ้าของ</option>
          <option value="viewer">ดูอย่างเดียว</option>
        </select>
        <button class="ghost" type="button" id="room-add-btn" disabled>เพิ่ม</button>
      </div>
      <p class="room-member-hint">พิมพ์อย่างน้อย 2 ตัวอักษรเพื่อค้นหาชื่อหรืออีเมล แล้วเลือกคนและบทบาทก่อนกดเพิ่ม</p>
    </section>
    <p class="modal-note" id="room-note" hidden></p>
    <p class="modal-note" id="room-members-note" hidden></p>
    <div class="modal-actions room-actions">
      <button class="ghost room-leave" type="button" id="room-leave">ออกจากห้อง</button>
      <button class="dangerbtn room-delete" type="button" id="room-delete">ลบห้อง</button>
      <span class="grow"></span>
      <button class="ghost" type="button" id="room-cancel">ยกเลิก</button>
      <button class="primary" type="submit" id="room-save">สร้างห้อง</button>
    </div>
  </form>
</div>
<div class="modal" id="move-modal" hidden>
  <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="move-title" tabindex="-1">
    <h2 id="move-title">ย้ายกระดานไปห้องอื่น?</h2>
    <p id="move-detail"></p>
    <p class="modal-hint">กลุ่มของกระดานนี้จะถูกล้าง เพราะกลุ่มเป็นของห้องเดิม</p>
    <p class="modal-note" id="move-note" hidden></p>
    <div class="modal-actions">
      <button class="ghost" type="button" id="move-cancel">ยกเลิก</button>
      <button class="primary" type="button" id="move-confirm">ย้ายห้อง</button>
    </div>
  </div>
</div>
`
    : "";

  const newBoardHref = roomId ? `/new?room=${encodeURIComponent(roomId)}` : "/new";

  const cards = entries
    .map((entry, index) => {
      const type = entry.type === "drawdb" ? "drawdb" : "excalidraw";
      const href = `/${type === "drawdb" ? "d" : "b"}/${encodeURIComponent(entry.slug)}`;
      const download =
        type === "drawdb"
          ? `/api/boards/${encodeURIComponent(entry.slug)}/diagram/export`
          : `/scenes/${entry.slug}.excalidraw`;
      // The first row loads with the page; everything below waits for the
      // scroll. width/height are the PNG's own pixels, so a lazy thumb never
      // shifts the grid once it arrives.
      const eager = index < 3;
      const size =
        entry.thumbWidth && entry.thumbHeight
          ? ` width="${entry.thumbWidth}" height="${entry.thumbHeight}"`
          : "";
      const preview = entry.thumb
        ? `<img src="/gallery/thumbs/${entry.slug}.png?${entry.mtime}" alt=""${size} loading="${eager ? "eager" : "lazy"}"${eager ? ' fetchpriority="high"' : ""}>`
        : `<span class="placeholder">ยังไม่มีภาพตัวอย่าง</span>`;
      const bits =
        type === "drawdb"
          ? ["แผนภาพฐานข้อมูล", entry.sizeLabel, formatDay(entry.updated)].filter(Boolean)
          : [
              `${entry.elements} องค์ประกอบ`,
              entry.frames ? `${entry.frames} เฟรม` : null,
              `${entry.sizeLabel}`,
              formatDay(entry.updated),
            ].filter(Boolean);
      // data-group/data-groups are only hints from meta.json; the server's
      // /api/groups answer wins once it arrives (see loadMembership below).
      // the board's one group; data-groups is only the first-paint hint
      const groupHints = entry.groupId ? [entry.groupId] : [];
      // data-weight only drives the bento spans; every other view ignores it.
      // data-elements is what the packer ranks a section's tiles by, so the big
      // tile goes to the busiest board in that section rather than to a board
      // that happens to clear a fixed threshold.
      return `      <article class="card" data-testid="board-card" data-slug="${escapeHtml(entry.slug)}" data-can-delete="${mayDeleteBoards ? "1" : ""}" data-type="${type}" data-weight="${escapeHtml(
        entry.weight || "small",
      )}" data-elements="${escapeHtml(String(entry.elements ?? 0))}" data-updated="${escapeHtml(
        String(Date.parse(entry.updated) || Number(entry.updated) || 0),
      )}" data-group="${escapeHtml(
        entry.groupId || "",
      )}" data-group-name="${escapeHtml(groupNames[entry.groupId] || "")}" data-groups="${escapeHtml(groupHints.join(" "))}" data-search="${escapeHtml(
        `${entry.title} ${entry.subtitle} ${entry.slug} ${type === "drawdb" ? "drawdb" : "excalidraw"}`.toLowerCase(),
      )}">
        <a class="shot" href="${href}" aria-label="เปิด ${escapeHtml(entry.title)}">${preview}</a>
        <div class="body">
          <div class="card-head"><h2><a class="title-link" href="${href}">${escapeHtml(entry.title)}</a></h2><span class="type-badge" data-type="${type}" title="${type === "drawdb" ? "แผนภาพฐานข้อมูล" : "กระดาน Excalidraw"}">${type === "drawdb" ? "drawDB" : "Excalidraw"}</span></div>
          ${entry.subtitle ? `<p class="sub">${escapeHtml(entry.subtitle)}</p>` : ""}
          <p class="meta" title="${escapeHtml(metaTooltip(entry))}">${escapeHtml(bits.join(" · "))}</p>
          ${tagChipsMarkup(entry.tagDetails, groupNames, { slug: entry.slug, limit: 3 })}
          <div class="picks">
            <div class="tag-pick" hidden>
              <button type="button" class="card-tags" data-slug="${escapeHtml(
                entry.slug,
              )}" aria-haspopup="true" aria-expanded="false" aria-label="tag ของ ${escapeHtml(
                entry.title,
              )}"><span class="lbl">tag</span><span class="chev">${ICON_CHEVRON}</span></button>
            </div>
          </div>
          <div class="actions">
            <a class="primary" href="${href}">เปิด</a>
            <span class="grow"></span>
            <a class="iconbtn" href="${download}" download aria-label="ดาวน์โหลด ${escapeHtml(
              entry.title,
            )}" title="ดาวน์โหลด">${ICON_DOWNLOAD}</a>
            <button class="iconbtn card-menu-btn" type="button" data-id="${escapeHtml(
              entry.slug,
            )}" aria-haspopup="menu" aria-expanded="false" aria-label="ตัวเลือกอื่นสำหรับ ${escapeHtml(
              entry.title,
            )}" title="ตัวเลือกอื่น">${ICON_MORE}</button>
          </div>
        </div>
      </article>`;
    })
    .join("\n");

  // meta.json already knows whether any board sits in a group; with none the fold
  // button has nothing to fold, so it ships hidden and the API answer decides.
  const hasGroupHints = entries.some(
    (entry) => (Array.isArray(entry.groupIds) && entry.groupIds.length > 0) || entry.groupId,
  );

  return `<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<link rel="icon" type="image/png" sizes="32x32" href="/gallery/logo-32.png">
<link rel="apple-touch-icon" sizes="180x180" href="/gallery/logo-180.png">
<meta name="theme-color" content="#f7f7f8">
<title>Excalidraw boards</title>
<script>
/* Runs before the first paint so a dark-theme visitor never sees the light page
   flash. The stored choice wins; light is the default and the OS is never
   consulted (a light product, not an OS-following one). */
try {
  var savedTheme = localStorage.getItem("boards-theme");
  if (savedTheme !== "dark" && savedTheme !== "light") savedTheme = "light";
  document.documentElement.setAttribute("data-theme", savedTheme);
} catch (err) {
  document.documentElement.setAttribute("data-theme", "light");
}
/* theme-color is the one browser chrome token CSS cannot reach */
try {
  var themeMeta = document.querySelector('meta[name="theme-color"]');
  if (themeMeta) {
    themeMeta.setAttribute(
      "content",
      document.documentElement.getAttribute("data-theme") === "dark" ? "#0f1011" : "#f7f7f8",
    );
  }
} catch (err) {}
</script>
<style>
  /* Linear-style product tokens: flat neutral surfaces, hairline borders, one
     indigo accent. Both themes live here; light is the default. */
  :root {
    color-scheme: light;
    --bg: #f7f7f8;
    --surface: #ffffff;
    --surface-2: #fafafa;
    --surface-hover: #f2f2f3;
    --line: #e6e6e9;
    --line-strong: #d6d6db;
    --ink: #1b1b1f;
    --muted: #6b6b74;
    --accent: #5e6ad2;
    --accent-text: #4f5bc4;
    --accent-hover: #4f5bc4;
    --accent-soft: rgba(94, 106, 210, 0.1);
    --accent-ink: #ffffff;
    --radius: 6px;
    --radius-card: 8px;
    --ring: 0 0 0 1px var(--accent);
    --danger: #b42318;
    --danger-hover: #912018;
    --danger-line: #f0c2bd;
    --danger-bg: #fdf3f2;
    --danger-bg-hover: #fbe7e5;
    --hold-fill: rgba(180, 35, 24, 0.22);
    --scrim: rgba(20, 20, 30, 0.32);
    --shadow-pop: 0 8px 24px rgba(20, 20, 30, 0.1);
    --toast-bg: #1b1b1f;
    --toast-ink: #f7f7f8;
    /* group dots are muted label colours (data, like chart series), so the one
       saturated accent stays reserved for actions, focus and selection */
    --g-violet: #7a6bb5;
    --g-blue: #5877a8;
    --g-teal: #4b8a7d;
    --g-amber: #a07d3f;
    --g-rose: #a55f74;
    --g-slate: #6f7480;
  }
  [data-theme="dark"] {
    color-scheme: dark;
    --bg: #0f1011;
    --surface: #17181a;
    --surface-2: #1c1d20;
    --surface-hover: #222327;
    --line: #28292d;
    --line-strong: #3a3b41;
    --ink: #e9e9ec;
    --muted: #9a9aa3;
    --accent: #5e6ad2;
    --accent-text: #8b95f0;
    --accent-hover: #6b76dd;
    --accent-soft: rgba(94, 106, 210, 0.18);
    --accent-ink: #ffffff;
    --ring: 0 0 0 1px var(--accent);
    --danger: #f87171;
    --danger-hover: #ef4444;
    --danger-line: #4a2a2a;
    --danger-bg: #241617;
    --danger-bg-hover: #2f1a1b;
    --hold-fill: rgba(248, 113, 113, 0.28);
    --scrim: rgba(0, 0, 0, 0.62);
    --shadow-pop: 0 8px 24px rgba(0, 0, 0, 0.5);
    --toast-bg: #e9e9ec;
    --toast-ink: #17181a;
    --g-violet: #a79ae0;
    --g-blue: #8aa8d6;
    --g-teal: #7fc3b5;
    --g-amber: #d0b078;
    --g-rose: #d392a4;
    --g-slate: #a6a9b4;
  }
  html { background: var(--bg); }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    padding: 0 0 44px;
    background: var(--bg);
    color: var(--ink);
    font: 13.5px/1.5 Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans Thai", "Thonburi", "Leelawadee UI", sans-serif;
    font-feature-settings: "cv02", "cv03", "cv04", "cv11";
    -webkit-font-smoothing: antialiased;
  }
  ::selection { background: var(--accent-soft); }
  /* slim product bar: full-bleed, hairline bottom, content held to the grid */
  header {
    position: sticky; top: 0; z-index: 20;
    margin: 0; padding: 9px 0;
    border-bottom: 1px solid var(--line);
    background: var(--surface);
  }
  .top { display: flex; flex-wrap: wrap; align-items: center; gap: 9px; padding: 0 22px; }
  /* the phone layout pulls these three into one row; wider screens keep them
     as direct flex items of .top */
  .bar-actions { display: contents; }
  h1 { margin: 0; font-size: 15px; font-weight: 600; letter-spacing: -0.01em; }
  .brand { width: 22px; height: 22px; flex: none; }
  .count { color: var(--muted); font-size: 12px; white-space: nowrap; }
  .grow { flex: 1; }
  input[type="search"], button.card-group {
    color: var(--ink); background: var(--surface-2);
    border: 1px solid var(--line); outline: none;
    box-shadow: none;
  }
  input[type="search"] {
    width: 220px; max-width: 100%; height: 28px; padding: 0 9px; font: inherit; font-size: 12.5px;
    border-radius: var(--radius);
  }
  input[type="search"]::placeholder { color: var(--muted); }
  input[type="search"]:focus { border-color: var(--accent); box-shadow: var(--ring); outline: none; }
  .app-link {
    display: inline-flex; align-items: center; color: var(--accent-ink); text-decoration: none; white-space: nowrap;
    background: var(--accent);
    border: 1px solid var(--accent);
    height: 28px; padding: 0 10px; border-radius: var(--radius); font-size: 12.5px; font-weight: 500;
  }
  .app-link:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
  .app-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .themebtn {
    display: inline-flex; align-items: center; justify-content: center;
    width: 28px; height: 28px; padding: 0; line-height: 1; font-size: 13px; cursor: pointer;
    border-radius: var(--radius); border: 1px solid var(--line);
    background: var(--surface); color: var(--ink);
  }
  .themebtn:hover { background: var(--surface-hover); border-color: var(--line-strong); }
  .themebtn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  /* who is signed in: a quiet chip, the same one the editor shows */
  .auth-user {
    display: inline-flex; align-items: center; gap: 3px;
    height: 28px; padding: 0 3px 0 9px; min-width: 0;
    border: 1px solid var(--line); border-radius: var(--radius);
    background: var(--surface); font-size: 12.5px;
  }
  .auth-name {
    max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    font-weight: 500; color: var(--ink);
  }
  .auth-logout { display: inline-flex; margin: 0; }
  .auth-btn {
    display: inline-flex; align-items: center; height: 22px; padding: 0 7px;
    border: 0; border-radius: 4px; background: none;
    color: var(--muted); font: inherit; font-size: 12px; cursor: pointer;
    text-decoration: none; white-space: nowrap;
  }
  .auth-btn:hover { background: var(--accent-soft); color: var(--accent-text); }
  .auth-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  a.auth-link {
    height: 28px; padding: 0 10px; border: 1px solid var(--line);
    background: var(--surface); color: var(--ink); font-size: 12.5px;
  }
  a.auth-link:hover { background: var(--surface-hover); border-color: var(--line-strong); color: var(--accent-text); }
  /* the main column carries the gutter: the sidebar sits flush to the viewport
     edge, the boards start where its border ends */
  #boards { padding: 18px var(--gutter) 0; }
  .grid {
    display: grid; gap: 15px;
    grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  }
  /* --- groups: second header row, filter chips, section headings --------- */
  /* One aligned grid: a fixed label column and a content column, so มุมมอง,
     กลุ่ม and Tag all start on the same x. Rows are 8px apart; the chips are one
     scrolling line instead of a wrapping block. */
  #groupbar {
    display: grid; grid-template-columns: 64px minmax(0, 1fr);
    align-items: center; gap: 8px 10px;
    margin: 0; padding: 10px 22px 2px; border-top: 1px solid var(--line);
  }
  #groupbar[hidden] { display: none; }
  .bar-row { display: contents; }
  .bar-row[hidden] { display: none; }
  .bar-label {
    grid-column: 1; align-self: center; font-size: 11px; font-weight: 500;
    color: var(--muted); white-space: nowrap; letter-spacing: .01em;
  }
  .bar-content {
    grid-column: 2; display: flex; align-items: center; gap: 8px;
    min-width: 0; max-width: 100%;
  }
  .bar-content .grow { flex: 1 1 0; min-width: 0; }
  #groupbar .spacer { flex: 1 1 auto; min-width: 0; }
  /* the segmented ดูตาม control: 28px high, flat, one subtle selected fill */
  .groupby {
    display: inline-flex; align-items: center; gap: 1px; padding: 1px; flex: none;
    border: 1px solid var(--line); border-radius: 7px; background: var(--surface-2);
  }
  .groupby-btn {
    font: inherit; font-size: 11.5px; height: 26px; padding: 0 10px; cursor: pointer;
    border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--muted);
    white-space: nowrap;
  }
  .groupby-btn:hover { color: var(--ink); background: var(--surface-hover); }
  .groupby-btn[aria-checked="true"] {
    background: var(--surface); color: var(--accent-text); font-weight: 600;
    border-color: var(--line); box-shadow: 0 1px 1px rgb(0 0 0 / 4%);
  }
  .groupby-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  /* a ghost action: no dashed outline, no border until hover */
  .bar-ghost, .tag-manage {
    display: inline-flex; align-items: center; justify-content: center; gap: 5px;
    height: 28px; padding: 0 8px; flex: none; font: inherit; font-size: 11.5px;
    border: 1px solid transparent; border-radius: 6px; background: transparent;
    color: var(--muted); white-space: nowrap; cursor: pointer;
  }
  .bar-ghost:hover, .tag-manage:hover { color: var(--ink); background: var(--surface-hover); }
  .bar-ghost:focus-visible, .tag-manage:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .bar-ghost svg { width: 13px; height: 13px; flex: none; }
  .bar-icon { width: 28px; padding: 0; font-size: 17px; line-height: 1; }
  .tag-manage[hidden], #tag-manage[hidden] { display: none; }
  .kanban-cols { display: inline-flex; }
  .kanban-cols[hidden] { display: none; }
  #tagbar[hidden] { display: none; }
  /* one line that scrolls; the fade only appears when the row really overflows */
  .chip-scroll {
    display: flex; align-items: center; min-width: 0; flex: 1 1 auto;
    overflow-x: auto; overflow-y: hidden; scrollbar-width: none;
    padding: 1px 2px; margin: -1px -2px;
  }
  .chip-scroll::-webkit-scrollbar { display: none; }
  .chip-scroll[data-overflow="1"] {
    mask-image: linear-gradient(to right, #000 calc(100% - 22px), transparent);
    -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 22px), transparent);
  }
  #group-chips, #tag-chips {
    display: flex; align-items: center; flex-wrap: nowrap; gap: 6px; min-width: 0;
  }
  #group-chips[hidden], #tag-chips[hidden] { display: none; }
  .chip, .tag-filter-chip {
    display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 9px;
    border-radius: 7px; cursor: pointer; white-space: nowrap; flex: none;
    max-width: 200px; min-width: 0;
    border: 1px solid var(--line); background: var(--surface-2); color: var(--ink);
    font: inherit; font-size: 11.5px;
    transition: background .12s ease, border-color .12s ease, color .12s ease;
  }
  .chip:hover, .tag-filter-chip:hover { background: var(--surface-hover); border-color: var(--line-strong); }
  .chip:focus-visible, .tag-filter-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .chip[aria-pressed="true"], .tag-filter-chip[aria-pressed="true"] {
    background: var(--accent-soft); border-color: transparent;
    color: var(--accent-text); font-weight: 600;
  }
  .chip-name {
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0;
  }
  .chip .n, .tag-filter-chip .n {
    color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; font-weight: 400; flex: none;
  }
  .chip[aria-pressed="true"] .n, .tag-filter-chip[aria-pressed="true"] .n { color: var(--accent-text); }
  .chip .n.zero, .tag-filter-chip .n.zero { opacity: .55; }
  .tag-filter-chip .tag-dot {
    width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--tag, var(--g-slate));
    box-shadow: 0 0 0 1px var(--line);
  }
  /* the group row's add action stays at the end while the chips scroll */
  #group-new { color: var(--muted); }
  #group-new[hidden] { display: none; }
  /* --- tag chips on cards, list rows and bento tiles --------------------- */
  .tag-chips { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; margin: 7px 0 0; min-width: 0; }
  .tag-chips:empty { display: none; }
  .tag-chip {
    --tag: var(--g-slate);
    display: inline-flex; align-items: center; gap: 4px; min-width: 0; max-width: 100%;
    padding: 1px 7px; border-radius: 999px; font-size: 10.5px; line-height: 1.6;
    color: var(--ink);
    border: 1px solid color-mix(in srgb, var(--tag) 42%, var(--line));
    background: color-mix(in srgb, var(--tag) 15%, transparent);
  }
  .tag-chip .tag-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tag-chip[data-color="violet"] { --tag: var(--g-violet); }
  .tag-chip[data-color="blue"] { --tag: var(--g-blue); }
  .tag-chip[data-color="teal"] { --tag: var(--g-teal); }
  .tag-chip[data-color="amber"] { --tag: var(--g-amber); }
  .tag-chip[data-color="rose"] { --tag: var(--g-rose); }
  .tag-chip[data-color="slate"] { --tag: var(--g-slate); }
  .tag-chip.inherited {
    background: transparent; border-style: dashed; color: var(--tag);
    border-color: color-mix(in srgb, var(--tag) 52%, var(--line));
  }
  .tag-chip .tag-group-icon { display: inline-flex; align-items: center; flex: none; color: var(--muted); }
  .tag-chip.more { color: var(--muted); border-style: dotted; background: transparent; }
  /* --- the board's tag picker ------------------------------------------ */
  .tag-pick { position: relative; min-width: 0; }
  .tag-pick[hidden] { display: none; }
  button.card-tags {
    display: flex; align-items: center; justify-content: space-between; gap: 6px;
    width: 100%; min-width: 0; font: inherit; font-size: 11.5px; padding: 4px 7px;
    border-radius: var(--radius); border: 1px solid var(--line-strong); cursor: pointer; text-align: left;
    background: var(--surface); color: var(--muted);
  }
  button.card-tags:hover { border-color: var(--accent); color: var(--ink); }
  button.card-tags:focus-visible { border-color: var(--accent); outline: 2px solid var(--accent); outline-offset: 1px; }
  button.card-tags[aria-expanded="true"] { border-color: var(--accent); color: var(--ink); }
  .card-tags .lbl { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .card-tags .chev { display: inline-flex; flex: none; transition: transform .14s ease; }
  .card-tags[aria-expanded="true"] .chev { transform: rotate(180deg); }
  .tag-menu {
    display: flex; flex-direction: column; gap: 4px; margin-top: 5px; padding: 5px;
    border: 1px solid var(--line-strong); border-radius: var(--radius);
    background: var(--surface); min-width: 0;
  }
  .tag-menu[hidden] { display: none; }
  /* One popover for every tag trigger, rendered on <body>: no card overflow or
     hover transform can clip it, and it never changes a card's height. */
  #tag-popover {
    position: fixed; z-index: 90; margin: 0; padding: 6px;
    width: min(280px, calc(100vw - 16px)); max-width: calc(100vw - 16px);
    max-height: min(70vh, 380px); overflow: hidden;
    border: 1px solid var(--line-strong); border-radius: 9px;
    background: var(--surface); box-shadow: var(--shadow-pop);
    text-align: left;
  }
  #tag-popover[hidden] { display: none; }
  /* One overflow menu for every card action. Like the tag popover it lives on
     <body>, so a card's clipping or a hover lift can never cut it off. */
  #card-menu {
    position: fixed; z-index: 92; margin: 0; padding: 5px;
    width: 208px; max-width: calc(100vw - 16px);
    max-height: min(70vh, 340px); overflow-y: auto; overscroll-behavior: contain;
    border: 1px solid var(--line-strong); border-radius: 9px;
    background: var(--surface); box-shadow: var(--shadow-pop);
    text-align: left;
  }
  #card-menu[hidden] { display: none; }
  .card-menu-head {
    display: flex; align-items: center; gap: 6px; min-height: 26px;
    padding: 0 4px 4px 6px; color: var(--muted); font-size: 11px; font-weight: 600;
  }
  .card-menu-back {
    display: inline-flex; align-items: center; justify-content: center;
    width: 24px; height: 24px; padding: 0; border: 0; border-radius: 5px;
    color: var(--muted); background: transparent; cursor: pointer;
  }
  .card-menu-back:hover, .card-menu-back:focus-visible { background: var(--surface-2); color: var(--ink); outline: none; }
  .card-menu-back svg { transform: rotate(90deg); }
  .card-menu-item {
    display: flex; align-items: center; gap: 8px; width: 100%; min-height: 34px;
    padding: 5px 8px; border: 0; border-radius: 6px;
    color: var(--ink); background: transparent;
    font: inherit; font-size: 12.5px; text-align: left; cursor: pointer;
  }
  .card-menu-item:hover, .card-menu-item:focus-visible { background: var(--surface-2); outline: none; }
  .card-menu-item .mi-icon { flex: none; display: inline-flex; width: 16px; justify-content: center; color: var(--muted); }
  .card-menu-item .mi-label { flex: none; }
  .card-menu-item .mi-hint {
    margin-left: auto; max-width: 94px; overflow: hidden; white-space: nowrap;
    text-overflow: ellipsis; color: var(--muted); font-size: 11px;
  }
  .card-menu-item .mi-check { flex: none; margin-left: auto; color: var(--accent); }
  .card-menu-item.danger { color: var(--danger); }
  .card-menu-item.danger .mi-icon { color: var(--danger); }
  .card-menu-item.danger:hover, .card-menu-item.danger:focus-visible { background: var(--danger-bg); }
  .card-menu-sep { height: 1px; margin: 4px 6px; background: var(--line); }
  .card-menu-note {
    display: flex; align-items: flex-start; gap: 8px; padding: 7px 8px;
    color: var(--muted); font-size: 11.5px; line-height: 1.35;
  }
  .card-menu-note .mi-icon { flex: none; display: inline-flex; width: 16px; justify-content: center; color: var(--muted); }
  .card-menu-note b { display: block; color: var(--ink); font-size: 12px; font-weight: 600; }
  .card-menu-note small { display: block; margin-top: 2px; font-size: 11px; }
  #tag-popover .tag-options { max-height: none; flex: 1 1 auto; min-height: 0; }
  #tag-popover .tag-search { flex: none; }
  .tag-search {
    width: 100%; height: 28px; padding: 0 8px; font: inherit; font-size: 12px;
    color: var(--ink); background: var(--surface-2);
    border: 1px solid var(--line-strong); border-radius: 6px; outline: none;
  }
  .tag-search:focus { border-color: var(--accent); box-shadow: var(--ring); }
  .tag-options { display: flex; flex-direction: column; gap: 1px; max-height: 190px; overflow: auto; overscroll-behavior: contain; }
  .tag-option {
    display: flex; align-items: center; gap: 7px; padding: 4px 6px; border-radius: 6px;
    font-size: 11.5px; color: var(--ink); cursor: pointer; min-width: 0;
  }
  .tag-option:hover { background: var(--surface-hover); }
  .tag-option input[type="checkbox"] {
    width: 13px; height: 13px; margin: 0; flex: none; accent-color: var(--accent); cursor: pointer;
  }
  .tag-option input[type="checkbox"]:disabled { cursor: not-allowed; opacity: .7; }
  .tag-option:has(input:disabled) { color: var(--muted); cursor: default; }
  .tag-option .tag-dot {
    width: 9px; height: 9px; border-radius: 50%; flex: none; background: var(--tag, var(--g-slate));
    box-shadow: 0 0 0 1px var(--line);
  }
  .tag-option .opt-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .tag-option .opt-from { flex: none; font-size: 10px; color: var(--muted); }
  .tag-note { margin: 3px 2px 0; font-size: 10.5px; line-height: 1.45; color: var(--muted); }
  .tag-note[hidden] { display: none; }
  .tag-empty { padding: 6px; font-size: 11.5px; color: var(--muted); }
  /* --- the group header carries the group's own tags --------------------- */
  .sect-tags { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; min-width: 0; margin-left: 2px; }
  .sect-tags .tag-chips { margin: 0; }
  .sect-tag-pick { position: relative; display: inline-flex; }
  .sect-tag-btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 3px;
    height: 20px; padding: 0 6px; font: inherit; font-size: 10.5px; cursor: pointer;
    border: 1px dashed var(--line-strong); border-radius: 999px;
    background: transparent; color: var(--muted);
  }
  .sect-tag-btn:hover { color: var(--ink); background: var(--surface-2); }
  .sect-tag-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  /* tag-mode frames reuse the group section shell; their heading is a tag */
  .tag-sect-swatch { width: 9px; height: 9px; border-radius: 50%; flex: none; background: var(--tag, var(--g-slate)); }
  .board-section.drop-target {
    outline: 2px dashed var(--accent); outline-offset: 6px; border-radius: var(--radius);
    background: color-mix(in srgb, var(--accent) 5%, transparent);
  }
  .board-section.drop-target .sect-head h2 { color: var(--accent-text); }
  .board-section.drop-target.drop-refused {
    outline-color: var(--danger, #c0392b);
    background: color-mix(in srgb, var(--danger, #c0392b) 6%, transparent);
  }
  .board-section.drop-target.drop-refused .sect-head h2 { color: var(--danger, #c0392b); }
  .card.dragging { opacity: .45; }
  .card[draggable="true"] { cursor: grab; }
  .card[draggable="true"]:active { cursor: grabbing; }
  .dot {
    width: 8px; height: 8px; border-radius: 50%; flex: none;
    background: var(--g-slate); box-shadow: 0 0 0 1px var(--line);
  }
  .dot.violet { background: var(--g-violet); }
  .dot.blue { background: var(--g-blue); }
  .dot.teal { background: var(--g-teal); }
  .dot.amber { background: var(--g-amber); }
  .dot.rose { background: var(--g-rose); }
  .dot.slate { background: var(--g-slate); }
  #sections { display: flex; flex-direction: column; gap: 22px; }
  .board-section[hidden] { display: none; }
  .sect-head { display: flex; align-items: center; gap: 8px; margin: 0 0 10px; padding: 0 2px; min-height: 24px; }
  .sect-head h2 { margin: 0; font-size: 13px; font-weight: 600; letter-spacing: .1px; }
  .sect-count { color: var(--muted); font-size: 11.5px; font-variant-numeric: tabular-nums; }
  .sect-head h2 + .sect-count { margin-right: 2px; }
  /* กลุ่มหุบ/กางได้: ลูกศรหมุน 90° แล้วกริดของกลุ่มนั้นซ่อน แต่หัวข้อยังอยู่ */
  .sect-toggle {
    display: inline-flex; align-items: center; justify-content: center;
    width: 21px; height: 21px; padding: 0; margin-left: -3px; border-radius: 6px;
    border: 1px solid transparent; background: transparent; color: var(--muted);
    cursor: pointer; transition: transform .16s ease, background .12s ease, color .12s ease;
  }
  .sect-toggle:hover { background: var(--surface-hover); color: var(--ink); }
  .sect-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .board-section[data-collapsed="1"] .sect-toggle { transform: rotate(-90deg); }
  .board-section[data-collapsed="1"] .grid { display: none; }
  /* การค้นหาต้องโชว์ของที่เจอเสมอ แม้กลุ่มนั้นจะถูกหุบไว้ */
  #sections.searching .board-section[data-collapsed="1"] .grid { display: grid; }
  .sect-btn {
    font: inherit; font-size: 11px; padding: 3px 8px; cursor: pointer; border-radius: var(--radius);
    border: 1px solid var(--line-strong); background: var(--surface); color: var(--muted);
  }
  .sect-btn:hover { color: var(--ink); border-color: var(--line-strong); background: var(--surface-hover); }
  .sect-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .sect-btn.danger:hover { color: var(--danger); border-color: var(--danger); background: var(--danger-bg-hover); }
  /* กลุ่มของกระดาน: a compact single-choice list. The trigger keeps the old
     .card-group class so existing selectors/CSS still find it; the menu sits in
     the card's flow, so on a 393px screen it can never poke out sideways or be
     clipped by the rounded card. */
  .group-pick { position: relative; margin-top: 8px; min-width: 0; }
  .group-pick[hidden] { display: none; }
  button.card-group {
    display: flex; align-items: center; justify-content: space-between; gap: 6px;
    width: 100%; min-width: 0; font: inherit; font-size: 11.5px; padding: 4px 7px;
    border-radius: var(--radius); border-color: var(--line-strong); cursor: pointer; text-align: left;
  }
  button.card-group:hover { border-color: var(--accent); }
  button.card-group:focus-visible { border-color: var(--accent); outline: 2px solid var(--accent); outline-offset: 1px; }
  button.card-group[aria-expanded="true"] { border-color: var(--accent); }
  .card-group .lbl { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .card-group .chev { display: inline-flex; flex: none; transition: transform .14s ease; }
  .card-group[aria-expanded="true"] .chev { transform: rotate(180deg); }
  .group-menu {
    position: fixed; z-index: 88; display: flex; flex-direction: column; gap: 1px;
    margin: 0; padding: 4px;
    border: 1px solid var(--line-strong); border-radius: var(--radius);
    background: var(--surface); box-shadow: var(--shadow-pop);
    max-height: 190px; overflow: auto; overscroll-behavior: contain;
  }
  /* a transformed ancestor would make position:fixed local to the card */
  .card.menu-open, .card.kanban-move-open { transform: none; }
  .group-menu[hidden] { display: none; }
  .group-menu label {
    display: flex; align-items: center; gap: 7px; padding: 4px 6px; border-radius: 6px;
    font-size: 11.5px; color: var(--ink); cursor: pointer;
  }
  .group-menu label:hover { background: var(--surface-hover); }
  .group-menu input[type="radio"] {
    width: 13px; height: 13px; margin: 0; flex: none; accent-color: var(--accent); cursor: pointer;
  }
  .group-menu input[type="radio"]:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .group-menu label[data-current="1"] { background: var(--accent-soft); color: var(--accent-text); }
  /* no groups yet: the popover's one action is creating the first one */
  .group-menu .group-create {
    font: inherit; font-size: 11px; text-align: left; margin-top: 1px; padding: 5px 6px;
    border: 1px dashed var(--accent); border-radius: 6px;
    background: transparent; color: var(--accent-text); cursor: pointer;
  }
  .group-menu .group-create:hover { background: var(--accent-soft); }
  .group-menu .group-create:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  /* --- ห้อง ---------------------------------------------------------------
     The switcher sits in the header and the per-card move control under the
     group pick. Both are popovers in the card/header flow, never fixed-position
     menus, so a 393px screen cannot push them sideways. */
  /* the room rail beside the boards: one link per room, the active one filled
     with the accent wash; on a phone the same rail slides in as a drawer */
  .shell { display: flex; align-items: stretch; min-height: 100vh; }
  /* the column gutter: the board grid and the footer both read it, so the
     timestamp starts on the same line as the first card at every width */
  .main { flex: 1; min-width: 0; display: flex; flex-direction: column; --gutter: 22px; }
  .side {
    flex: none; width: 240px; padding: 14px 12px 18px;
    transition: width .18s ease, padding .18s ease;
    position: sticky; top: 0; align-self: flex-start;
    height: 100vh; max-height: 100vh; overflow: auto; overscroll-behavior: contain;
    background: var(--surface); border-right: 1px solid var(--line);
  }
  .side-brand {
    display: flex; align-items: center; gap: 8px;
    margin: 0 0 14px; padding: 2px 8px 0;
  }
  .side-brand img { width: 24px; height: 24px; flex: none; }
  .side-brand b { font-size: 14px; font-weight: 600; letter-spacing: -0.01em; }
  /* desktop-only collapse; the mobile drawer keeps its own close button */
  .side-collapse { display: none; }
  @media (min-width: 901px) {
    .side-collapse {
      display: inline-flex; align-items: center; justify-content: center;
      width: 24px; height: 24px; flex: none; padding: 0; cursor: pointer;
      border: 1px solid var(--line); border-radius: 6px;
      background: var(--surface-2); color: var(--muted);
    }
    .side-collapse:hover { background: var(--surface-hover); color: var(--ink); }
    .side-collapse:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .side-collapse svg { width: 11px; height: 11px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; transition: transform .18s ease; }
    html[data-side="collapsed"] .side { width: 56px; padding: 14px 6px 18px; overflow-x: hidden; }
    html[data-side="collapsed"] .side-brand { justify-content: center; padding: 0; margin-bottom: 10px; }
    html[data-side="collapsed"] .side-brand img,
    html[data-side="collapsed"] .side-brand b,
    html[data-side="collapsed"] .side-head,
    html[data-side="collapsed"] .room-row-name,
    html[data-side="collapsed"] .room-row-count,
    html[data-side="collapsed"] .room-act-label,
    html[data-side="collapsed"] .room-note { display: none; }
    html[data-side="collapsed"] .side-collapse svg { transform: rotate(180deg); }
    html[data-side="collapsed"] .room-row { justify-content: center; padding: 7px 0; }
    html[data-side="collapsed"] .room-row .dot { width: 10px; height: 10px; }
    html[data-side="collapsed"] .room-initial {
      display: block; font-size: 12px; font-weight: 600; line-height: 1;
      color: var(--muted); letter-spacing: 0;
    }
    html[data-side="collapsed"] .room-row[aria-current="page"] .room-initial { color: var(--accent-text); }
    html[data-side="collapsed"] .side-foot { margin-top: 10px; padding-top: 8px; align-items: center; }
    html[data-side="collapsed"] .room-act { justify-content: center; width: 100%; padding: 7px 0; color: var(--muted); }
    html[data-side="collapsed"] .room-act:hover { color: var(--accent-text); }
    html[data-side="collapsed"] .room-act-icon { font-size: 15px; line-height: 1; }
  }
  .side-head {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    margin: 0 0 6px; padding: 0 8px; font-size: 10.5px; font-weight: 600;
    letter-spacing: .3px; color: var(--muted);
  }
  .side-head-meta { display: flex; align-items: center; gap: 6px; }
  .side-count { font-weight: 400; font-variant-numeric: tabular-nums; }
  /* the drawer's own close button: under 900px the header toggle is behind the
     scrim, so the panel needs a way out that does not rely on the keyboard */
  .side-close { display: none; }
  .side-rooms { display: flex; flex-direction: column; gap: 1px; }
  .room-row {
    display: flex; align-items: center; gap: 8px; min-height: 28px; padding: 6px 8px;
    border-radius: var(--radius); color: var(--ink); text-decoration: none;
    font-size: 12.5px; line-height: 1.3;
  }
  .room-row:hover { background: var(--surface-hover); color: var(--ink); text-decoration: none; }
  .room-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
  .room-row[aria-current="page"] { background: var(--accent-soft); color: var(--accent-text); font-weight: 600; }
  .room-row-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .room-initial { display: none; }
  .room-row-count { color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; font-weight: 400; }
  .room-row[aria-current="page"] .room-row-count { color: var(--accent-text); }
  .side-foot {
    display: flex; flex-direction: column; gap: 1px; margin-top: 8px; padding-top: 7px;
    border-top: 1px solid var(--line);
  }
  .room-act {
    display: flex; align-items: center; gap: 5px; font: inherit; font-size: 12px; text-align: left;
    padding: 6px 8px; border: 0; border-radius: var(--radius); background: transparent;
    color: var(--accent-text); cursor: pointer;
  }
  .room-act:hover { background: var(--surface-hover); }
  .room-act:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
  .room-act[hidden] { display: none; }
  .room-note { margin: 6px 8px 0; font-size: 11px; line-height: 1.5; color: var(--muted); }
  /* the drawer toggle only exists under 900px, where the rail would eat the page */
  .side-toggle { display: none; }
  .layout-scrim[hidden] { display: none; }
  /* the two card popovers share one column so list/bento layouts move them as a
     unit instead of leaving one of them behind */
  .picks { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
  .picks .group-pick, .picks .room-pick { margin-top: 0; }
  .room-pick { position: relative; min-width: 0; }
  .room-pick[hidden] { display: none; }
  button.card-room {
    display: flex; align-items: center; justify-content: space-between; gap: 6px;
    width: 100%; min-width: 0; font: inherit; font-size: 11.5px; padding: 4px 7px;
    color: var(--ink); background: var(--surface-2); cursor: pointer; text-align: left;
    border: 1px solid var(--line); border-radius: var(--radius);
    box-shadow: none;
  }
  button.card-room:hover { border-color: var(--accent); }
  button.card-room:focus-visible { border-color: var(--accent); outline: 2px solid var(--accent); outline-offset: 1px; }
  button.card-room[aria-expanded="true"] { border-color: var(--accent); }
  .card-room .lbl { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .card-room .chev { display: inline-flex; flex: none; transition: transform .14s ease; }
  .card-room[aria-expanded="true"] .chev { transform: rotate(180deg); }
  .room-pick-menu {
    position: fixed; z-index: 88; display: flex; flex-direction: column; gap: 1px;
    margin: 0; padding: 4px;
    border: 1px solid var(--line-strong); border-radius: var(--radius);
    background: var(--surface); box-shadow: var(--shadow-pop);
    max-height: 190px; overflow: auto; overscroll-behavior: contain;
  }
  .room-pick-menu[hidden] { display: none; }
  .room-pick-menu button {
    display: flex; align-items: center; gap: 7px; width: 100%; padding: 5px 6px;
    border: 0; border-radius: 6px; background: transparent; color: var(--ink);
    font: inherit; font-size: 11.5px; text-align: left; cursor: pointer;
  }
  .room-pick-menu button:hover { background: var(--accent-soft); }
  .room-pick-menu button:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
  .room-pick-menu .rm-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* the dialog has more rows than the others, so it gets a slightly wider card */
  .modal-card.room-card { width: min(460px, 100%); }
  .room-members { margin: 0 0 14px; }
  .room-members[hidden] { display: none; }
  .room-members h3 { margin: 0 0 7px; font-size: 12px; font-weight: 600; color: var(--ink); }
  .room-member-count { font-weight: 400; color: var(--muted); font-size: 11px; }
  .room-member-list {
    list-style: none; margin: 0 0 9px; padding: 0; display: flex; flex-direction: column; gap: 4px;
    max-height: 168px; overflow: auto; overscroll-behavior: contain;
  }
  .room-member-list li {
    display: flex; align-items: center; gap: 7px; padding: 4px 7px; border-radius: var(--radius);
    border: 1px solid var(--line); background: var(--surface-2);
  }
  .room-member-list .mb-person {
    flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px;
  }
  .room-member-list .mb-name {
    font-size: 12px; color: var(--ink); font-weight: 550;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .room-member-list .mb-name small { color: var(--muted); font-size: 10.5px; margin-left: 4px; font-weight: 400; }
  .room-member-list .mb-email {
    font-size: 10.5px; color: var(--muted); line-height: 1.35;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .room-member-list select {
    font: inherit; font-size: 11.5px; height: 26px; padding: 0 5px; border-radius: var(--radius);
    color: var(--ink); background: var(--surface); border: 1px solid var(--line-strong);
  }
  .room-member-list .mb-remove {
    font: inherit; font-size: 11px; padding: 3px 7px; border-radius: var(--radius); cursor: pointer;
    border: 1px solid var(--line-strong); background: transparent; color: var(--muted);
  }
  .room-member-list .mb-remove:hover { color: var(--danger); border-color: var(--danger); background: var(--danger-bg); }
  .room-member-list .mb-empty { border: 1px dashed var(--line-strong); color: var(--muted); font-size: 11.5px; }
  .room-add { display: flex; gap: 6px; align-items: center; }
  .room-add[hidden] { display: none; }
  .person-search { position: relative; flex: 1; min-width: 0; }
  .room-add input {
    width: 100%; min-width: 0; height: 28px; padding: 0 8px; font: inherit; font-size: 12.5px;
    color: var(--ink); background: var(--surface);
    border: 1px solid var(--line-strong); border-radius: var(--radius); outline: none;
  }
  .room-add input:focus { border-color: var(--accent); box-shadow: var(--ring); }
  .person-menu {
    position: absolute; z-index: 4; top: calc(100% + 4px); left: 0; right: 0;
    display: flex; flex-direction: column; gap: 1px; padding: 4px;
    max-height: 196px; overflow: auto; overscroll-behavior: contain;
    border: 1px solid var(--line-strong); border-radius: var(--radius);
    background: var(--surface); box-shadow: 0 12px 28px rgba(16, 24, 40, .16);
  }
  :root[data-theme="dark"] .person-menu { box-shadow: 0 14px 30px rgba(0, 0, 0, .48); }
  .person-menu[hidden] { display: none; }
  .person-option {
    display: flex; flex-direction: column; gap: 1px; width: 100%; padding: 6px 7px;
    border: 0; border-radius: 6px; background: transparent; color: var(--ink);
    font: inherit; text-align: left; cursor: pointer;
  }
  .person-option:hover, .person-option[data-active="1"] { background: var(--accent-soft); }
  .person-option:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
  .person-option .person-name {
    font-size: 12px; font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .person-option .person-email {
    font-size: 10.5px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .person-empty { margin: 0; padding: 8px 7px; font-size: 11.5px; color: var(--muted); }
  .room-add select {
    font: inherit; font-size: 12px; height: 28px; padding: 0 5px; border-radius: var(--radius);
    color: var(--ink); background: var(--surface); border: 1px solid var(--line-strong);
  }
  .room-member-hint { margin: 6px 0 0; font-size: 11px; line-height: 1.5; color: var(--muted); }
  .room-actions { flex-wrap: wrap; }
  .room-leave[hidden], .room-delete[hidden] { display: none; }
  .room-delete[data-armed="1"] { background: var(--danger); border-color: var(--danger); color: var(--accent-ink); }
  /* a member sees the room read-only: the fields stay visible (so the dialog
     still explains itself) but stop accepting input, and the owner-only row
     controls leave */
  .room-card[data-readonly="1"] #room-name { color: var(--muted); }
  .room-card[data-readonly="1"] .room-member-list select { opacity: .85; }
  .room-card[data-readonly="1"] .mb-remove,
  .room-card[data-readonly="1"] .room-add { display: none; }
  .room-card[data-readonly="1"] #room-add-btn { display: none; }
  .room-add button:disabled { opacity: .55; cursor: default; }
  @media (max-width: 520px) {
    .room-btn { max-width: 148px; font-size: 11.5px; }
    .room-menu { width: 240px; }
    .room-actions { gap: 6px; }
    .room-actions .grow { display: none; }
    .room-actions .ghost, .room-actions .primary, .room-actions .dangerbtn { flex: 1 1 auto; }
    .room-add { flex-wrap: wrap; }
    .person-search { flex: 1 1 100%; }
    .person-menu { max-height: 40vh; }
  }

  .card {
    display: flex; flex-direction: column; overflow: hidden;
    background: var(--surface);
    border: 1px solid var(--line); border-radius: var(--radius-card);
    /* A card is always its own stacking context. The bento preview is a
       negative-z child painted above the card's surface; without this, that
       only happened during :hover, when transform created a stacking context,
       so the picture looked hover-revealed and stayed hidden on touch. */
    isolation: isolate;
    transition: border-color .14s ease, transform .14s ease;
  }
  /* .card sets display:flex, which would otherwise override the hidden attribute
     and make the search box look broken (cards stayed on screen). */
  .card[hidden] { display: none; }
  .card:hover {
    border-color: var(--line-strong);
    transform: translateY(-1px);
  }
  /* The preview owns its whole box: cover crops whatever overflows instead of
     letterboxing a wide board into a thin strip between surface bands. Top
     center is where a board usually starts (the drawing grows down from its
     first element); a board taller than the box keeps that top strip while its
     middle columns stay in view. */
  .shot {
    display: flex; align-items: center; justify-content: center; text-decoration: none;
    aspect-ratio: 16 / 10; padding: 0; overflow: hidden;
    background: var(--surface-2);
    border-bottom: 1px solid var(--line);
  }
  .shot img {
    width: 100%; height: 100%; max-width: none; max-height: none;
    object-fit: cover; object-position: center top;
  }
  /* the empty state still needs breathing room now that .shot has no padding;
     max-width keeps the bare list thumbnail (96px) from clipping the words */
  .placeholder { color: var(--muted); font-size: 12px; padding: 0 8px; max-width: 100%; text-align: center; }
  .body { display: flex; flex-direction: column; gap: 2px; padding: 10px 11px 11px; }
  /* A card row stretches every card to the tallest one. Letting the body take
     the rest of the card and pushing the pickers + actions down keeps those
     controls on one line across the row even when a title wraps to a second
     line. List and bento lay their bodies out themselves, so this stays here. */
  body[data-view="card"] .body { flex: 1; }
  body[data-view="card"] .picks { margin-top: auto; }
  /* long board names should wrap inside the card, not get sliced at its edge */
  h2 { margin: 0; font-size: 13.5px; font-weight: 600; line-height: 1.35; letter-spacing: -0.01em; overflow-wrap: anywhere; }
  /* the title opens the board the way the preview does; every other control in
     the card is its own button or link, so it never inherits this navigation */
  .title-link { color: inherit; text-decoration: none; }
  .title-link:hover { text-decoration: underline; text-underline-offset: 2px; }
  .title-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 4px; }
  .sub { margin: 0; color: var(--muted); font-size: 11.5px; }
  .meta {
    margin: 0; color: var(--muted); font-size: 11px; line-height: 1.45;
    font-variant-numeric: tabular-nums; overflow-wrap: anywhere;
  }
  .actions { display: flex; align-items: center; gap: 6px; margin-top: 8px; }
  .primary {
    display: inline-flex; align-items: center; height: 28px; text-decoration: none;
    background: var(--accent);
    color: var(--accent-ink); font-size: 12px; font-weight: 500; padding: 0 10px; border-radius: var(--radius);
    border: 1px solid var(--accent);
  }
  .primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
  .primary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  button.primary { font: inherit; font-size: 12px; cursor: pointer; padding: 0 10px; height: 28px; border-radius: var(--radius); }
  .iconbtn {
    display: inline-flex; align-items: center; justify-content: center; gap: 4px;
    height: 28px; padding: 0 7px; border-radius: var(--radius); cursor: pointer;
    border: 1px solid var(--line);
    background: var(--surface);
    color: var(--muted);
    font: inherit; font-size: 11.5px; text-decoration: none;
    transition: border-color .12s ease, color .12s ease, background .12s ease;
  }
  .iconbtn:hover { background: var(--surface-hover); border-color: var(--line-strong); color: var(--ink); }
  .iconbtn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; opacity: 1; }
  .iconbtn.rename span { display: inline; }
  .iconbtn.danger { color: var(--danger); border-color: var(--line); background: var(--surface); }
  .iconbtn.danger:hover { border-color: var(--danger-line); background: var(--danger-bg-hover); }
  .iconbtn:disabled { opacity: .4; cursor: default; }
  /* ------------------------------------------------------- board types ----- */
  .type-filter {
    display: inline-flex; align-items: center; gap: 2px; padding: 2px;
    border-radius: var(--radius); border: 1px solid var(--line); background: var(--surface-2);
  }
  .type-btn {
    height: 24px; padding: 0 8px; cursor: pointer;
    border: 1px solid transparent; border-radius: 4px;
    background: transparent; color: var(--muted);
    font: inherit; font-size: 11.5px;
  }
  .type-btn:hover { color: var(--ink); background: var(--surface-hover); }
  .type-btn[aria-pressed="true"] { color: var(--ink); background: var(--accent-soft); border-color: var(--accent); }
  .type-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .card-head { display: flex; align-items: center; gap: 6px; min-width: 0; }
  .card-head h2 { min-width: 0; }
  .type-badge {
    flex: none; display: inline-block; padding: 1px 6px; vertical-align: 1px;
    border: 1px solid var(--line); border-radius: 999px;
    color: var(--muted); background: var(--surface-2);
    font-size: 9.5px; font-weight: 550; letter-spacing: 0; white-space: nowrap;
  }
  .type-badge[data-type="drawdb"] { color: var(--g-teal); border-color: color-mix(in srgb, var(--g-teal) 45%, var(--line)); background: color-mix(in srgb, var(--g-teal) 12%, transparent); }
  .type-badge[data-type="excalidraw"] { color: var(--g-violet); border-color: color-mix(in srgb, var(--g-violet) 40%, var(--line)); background: color-mix(in srgb, var(--g-violet) 10%, transparent); }

  /* modal choice cards for "+ กระดานใหม่" */
  .type-choices { display: grid; gap: 9px; margin: 14px 0 4px; }
  .type-choice {
    display: flex; align-items: center; gap: 12px; width: 100%; padding: 13px 14px;
    border: 1px solid var(--line); border-radius: var(--radius); cursor: pointer;
    background: var(--surface); color: var(--ink); text-align: left;
  }
  .type-choice:hover { border-color: var(--accent); background: var(--surface-hover); }
  .type-choice:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .type-choice .glyph {
    display: grid; place-items: center; width: 38px; height: 38px; flex: none;
    border-radius: 10px; background: var(--accent-soft); color: var(--accent-text);
  }
  .type-choice strong { display: block; font-size: 13.5px; font-weight: 600; }
  .type-choice span { display: block; margin-top: 1px; color: var(--muted); font-size: 11.5px; }
  .type-choice:disabled { opacity: .5; cursor: default; }

  /* ------------------------------------------------------- view switch ----- */
  .view-switch {
    display: inline-flex; align-items: center; gap: 2px; padding: 2px;
    border-radius: var(--radius); border: 1px solid var(--line); background: var(--surface-2);
  }
  .view-btn {
    display: inline-flex; align-items: center; justify-content: center;
    width: 26px; height: 24px; padding: 0; cursor: pointer;
    border: 1px solid transparent; border-radius: 4px;
    background: transparent; color: var(--muted);
    transition: background .12s ease, color .12s ease, border-color .12s ease;
  }
  .view-btn:hover { color: var(--ink); background: var(--surface-hover); }
  .view-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  /* the active pill follows <body data-view>, which the pre-paint script sets,
     so the switch is already correct on the very first frame */
  body[data-view="card"] .view-btn[data-view="card"],
  body[data-view="list"] .view-btn[data-view="list"],
  body[data-view="bento"] .view-btn[data-view="bento"] {
    color: var(--ink); background: var(--accent-soft); border-color: var(--accent);
  }
  /* -------------------------------------------------- collapsible group bar - */
  .bar-toggle {
    position: relative; display: inline-flex; align-items: center; justify-content: center;
    width: 28px; height: 28px; padding: 0; cursor: pointer;
    border-radius: var(--radius); border: 1px solid var(--line);
    background: var(--surface); color: var(--ink);
    transition: background .12s ease, border-color .12s ease, color .12s ease;
  }
  .bar-toggle:hover { background: var(--surface-hover); border-color: var(--line-strong); }
  .bar-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .bar-toggle[hidden] { display: none; }
  .bar-toggle .chev { display: inline-flex; transition: transform .18s ease; }
  header[data-bar="folded"] .bar-toggle .chev,
  html[data-bar="folded"] .bar-toggle .chev { transform: rotate(180deg); }
  /* html[data-bar] is the pre-paint hook: it folds the bar before the header's
     own script state exists, so a folded bar never flashes on load. The fold is
     a one-cell grid whose row goes 1fr -> 0fr: the wrapper's height follows the
     transition every frame, so the header and the cards under it resize with
     the bar instead of snapping. .group-clip keeps the chips from spilling out
     of a zero-height row. */
  .group-wrap { display: grid; grid-template-rows: 1fr; }
  .group-clip { min-height: 0; overflow: hidden; }
  html[data-bar="folded"] .group-wrap,
  header[data-bar="folded"] .group-wrap { grid-template-rows: 0fr; }
  /* a folded bar takes no space, no clicks and no Tab stops; the visibility
     flip is delayed to the end of the close (see below) so the fade is seen */
  html[data-bar="folded"] #groupbar,
  header[data-bar="folded"] #groupbar { opacity: 0; visibility: hidden; }
  /* ยังไม่มีกลุ่ม: the bar holds the only way to create the first group, so a
     saved fold must not hide it. The preference stays untouched and folds the
     bar again as soon as the first group exists. */
  html[data-bar-empty="1"] .group-wrap,
  header[data-bar-empty="1"] .group-wrap { grid-template-rows: 1fr; }
  html[data-bar-empty="1"] #groupbar,
  header[data-bar-empty="1"] #groupbar { opacity: 1; visibility: visible; }
  /* transitions arrive only after the first paint (html[data-bar-anim]), so a
     page that boots folded paints folded instead of animating itself shut */
  html[data-bar-anim="1"] .group-wrap { transition: grid-template-rows .24s ease-out; }
  html[data-bar-anim="1"] #groupbar {
    transition: opacity .24s ease-out, visibility 0s linear 0s;
  }
  html[data-bar-anim="1"][data-bar="folded"] .group-wrap { transition-timing-function: ease-in; }
  html[data-bar-anim="1"][data-bar="folded"] #groupbar {
    transition: opacity .24s ease-in, visibility 0s linear .24s;
  }
  @media (prefers-reduced-motion: reduce) {
    .side, html[data-side="collapsed"] .side { transition: none; }
    html[data-bar-anim="1"] .group-wrap,
    html[data-bar-anim="1"] #groupbar,
    html[data-bar-anim="1"][data-bar="folded"] .group-wrap,
    html[data-bar-anim="1"][data-bar="folded"] #groupbar,
    .bar-toggle .chev { transition: none; }
  }
  /* still filtering by a group while the bar is folded: a dot says so */
  .bar-toggle[data-filter="1"] { border-color: var(--accent); color: var(--accent-text); }
  .bar-toggle[data-filter="1"]::after {
    content: ""; position: absolute; top: 4px; right: 4px; width: 6px; height: 6px;
    border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 2px var(--surface);
  }
  .bar-summary {
    display: inline-flex; align-items: center; min-width: 0; max-width: 190px; height: 26px;
    padding: 0 8px; border-radius: var(--radius); font-size: 11.5px; color: var(--muted);
    border: 1px solid var(--line); background: var(--surface-2);
  }
  .bar-summary[hidden] { display: none; }
  .bar-summary .txt { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  /* --------------------------------------------------------- list view ----- */
  body[data-view="list"] .grid { display: flex; flex-direction: column; gap: 10px; }
  body[data-view="list"] .card { flex-direction: row; align-items: center; border-radius: var(--radius-card); }
  body[data-view="list"] .shot {
    flex: 0 0 132px; width: 132px; height: 86px; aspect-ratio: auto;
    border-bottom: 0; border-right: 1px solid var(--line);
    border-radius: 7px 0 0 7px;
  }
  body[data-view="list"] .body {
    flex: 1 1 auto; min-width: 0;
    display: grid; align-items: center; row-gap: 2px; column-gap: 16px; padding: 10px 13px;
    grid-template-columns: minmax(0, 1fr) auto auto auto;
    grid-template-areas:
      "title meta pick actions"
      "sub meta pick actions"
      "tags tags tags tags";
  }
  body[data-view="list"] .body h2 { grid-area: title; }
  body[data-view="list"] .tag-chips { grid-area: tags; margin: 2px 0 0; }
  body[data-view="list"] .sub { grid-area: sub; }
  body[data-view="list"] .meta { grid-area: meta; max-width: none; }
  body[data-view="list"] .picks { grid-area: pick; margin-top: 0; min-width: 118px; max-width: 190px; }
  body[data-view="list"] .actions { grid-area: actions; margin-top: 0; flex-wrap: nowrap; }
  /* -------------------------------------------------------- bento view ----- */
  /* An even column count per breakpoint, never auto-fill: a 2-column tile in an
     odd (or simply mismatched) grid leaves one column empty at the end of the
     row, which is what used to stop the tiles two thirds of the way across.
     The client packer (see syncBento) reads the resolved count from here, so
     these numbers stay the only place columns are decided. */
  /* One row unit at every width, and the packer never asks for more than two of
     them: a tile tops out at 2 × 175 + 15 = 365px tall, while a single-row tile
     is a 175px strip instead of the 132px sliver it used to be. Only the column
     count changes between breakpoints. */
  body[data-view="bento"] .grid {
    grid-template-columns: repeat(6, minmax(0, 1fr));
    grid-auto-rows: 175px;
    grid-auto-flow: dense;
  }
  @media (max-width: 1199px) {
    body[data-view="bento"] .grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  }
  @media (max-width: 809px) {
    body[data-view="bento"] .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
  body[data-view="bento"] .card { position: relative; overflow: visible; border-radius: var(--radius-card); }
  body[data-view="bento"] .card .shot {
    position: absolute; inset: 0; z-index: -1; aspect-ratio: auto; padding: 0;
    border-bottom: 0; border-radius: var(--radius-card);
  }
  /* a bento tile is a picture: the preview covers the whole tile and the words
     sit on a flat surface strip at its foot, with the group pick floating in
     the opposite corner so the strip only has to hold the name and the buttons.
     The negative z-index keeps the picture under the flow without taking .body
     out of it — that way the pick can anchor to the tile itself. */
  body[data-view="bento"] .card .shot img {
    width: 100%; height: 100%; max-width: none; max-height: none; object-fit: cover;
    /* bento has always centred its crop; keep that look untouched */
    object-position: center;
  }
  body[data-view="bento"] .card .body {
    margin-top: auto; padding: 20px 10px 8px;
    border-radius: 0 0 var(--radius-card) var(--radius-card);
    display: grid; align-items: center; column-gap: 6px;
    grid-template-columns: minmax(0, 1fr) auto;
    background: var(--surface);
  }
  body[data-view="bento"] .card .body h2 {
    grid-area: 1 / 1 / 2 / 2; font-size: 13px; line-height: 1.3;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
  }
  body[data-view="bento"] .card .sub,
  body[data-view="bento"] .card .meta { display: none; }
  body[data-view="bento"] .card .tag-chips { grid-column: 1 / -1; grid-row: 3; margin: 4px 0 0; gap: 3px; }
  body[data-view="bento"] .card .tag-chip { font-size: 9.5px; padding: 0 6px; }
  body[data-view="bento"] .card[data-weight="large"] .meta {
    display: block; grid-area: 2 / 1 / 3 / 3; margin-top: 3px; font-size: 10.5px;
  }
  /* the packer knows the tile it actually painted: a board that is "large" by
     its own weight can still land in a one-column tile, where the count would
     be cut off halfway */
  body[data-view="bento"] .card[data-tile="narrow"] .meta { display: none; }
  body[data-view="bento"] .card .picks {
    position: absolute; top: 8px; right: 8px; z-index: 2;
    flex-direction: row; align-items: flex-start; gap: 5px;
    margin: 0; min-width: 0; max-width: calc(100% - 16px);
  }
  body[data-view="bento"] .card .group-pick { position: relative; margin: 0; min-width: 0; max-width: none; }
  body[data-view="bento"] .card .room-pick { max-width: none; }
  body[data-view="bento"] .room-pick-menu {
    position: absolute; right: 0; left: auto; top: calc(100% + 6px); width: 172px;
    margin-top: 0; z-index: 8; box-shadow: var(--shadow-pop);
  }
  body[data-view="bento"] button.card-group,
  body[data-view="bento"] button.card-room {
    /* the chip floats over the picture, so it needs a solid backing of its own */
    width: auto; max-width: 100%; padding: 3px 7px; font-size: 10.5px; border-radius: var(--radius);
    background: var(--surface); border-color: var(--line-strong);
  }
  body[data-view="bento"] .group-menu {
    position: absolute; right: 0; left: auto; top: calc(100% + 6px); width: 172px;
    margin-top: 0; z-index: 8; box-shadow: var(--shadow-pop);
  }
  /* the open menu hangs past the tile, so that tile has to sit above its neighbours */
  body[data-view="bento"] .card:has(button.card-group[aria-expanded="true"]),
  body[data-view="bento"] .card:has(button.card-room[aria-expanded="true"]) { z-index: 9; }
  body[data-view="bento"] .card .actions {
    grid-area: 1 / 2 / 2 / 3; margin-top: 0; gap: 4px; flex-wrap: nowrap;
  }
  body[data-view="bento"] .card .actions .primary,
  body[data-view="bento"] .card .actions .grow { display: none; }
  body[data-view="bento"] .card .iconbtn { height: 25px; padding: 0 6px; }
  body[data-view="bento"] .card .iconbtn span { display: none; }
  /* A tile narrower than BENTO_NARROW (see syncBento) has no room for three
     buttons beside its name: they drop under it, so the title keeps the tile's
     whole width and stays on one line with an ellipsis instead of wrapping into
     a second line against the buttons. */
  body[data-view="bento"] .card[data-fit="stack"] .body {
    grid-template-columns: minmax(0, 1fr); row-gap: 6px;
  }
  body[data-view="bento"] .card[data-fit="stack"] .body h2 {
    grid-area: 1 / 1 / 2 / 2; display: block;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  body[data-view="bento"] .card[data-fit="stack"] .title-link {
    display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  body[data-view="bento"] .card[data-fit="stack"] .actions {
    grid-area: 2 / 1 / 3 / 2; justify-content: flex-end;
  }
  body[data-view="bento"] .card[data-weight="large"] { grid-column: span 2; grid-row: span 2; }
  body[data-view="bento"] .card[data-weight="wide"] { grid-column: span 2; }
  body[data-view="bento"] .card[data-weight="tall"] { grid-row: span 2; }
  /* the new .grid rules tie the collapse rule on specificity but come later, so
     a collapsed section has to be re-hidden explicitly in both views */
  body[data-view="list"] .board-section[data-collapsed="1"] .grid,
  body[data-view="bento"] .board-section[data-collapsed="1"] .grid { display: none; }
  body[data-view="list"] #sections.searching .board-section[data-collapsed="1"] .grid { display: flex; }
  body[data-view="bento"] #sections.searching .board-section[data-collapsed="1"] .grid { display: grid; }
  /* ------------------------------------------------------ kanban view ----- */
  /* The strip of columns is its own horizontal scroller: the page still
     scrolls vertically, and each column body scrolls on its own under a
     header that never leaves the column. */
  body[data-view="kanban"] #boards { padding-bottom: 16px; }
  body[data-view="kanban"] #sections {
    flex-direction: row; align-items: flex-start; gap: 12px;
    overflow-x: auto; overflow-y: hidden;
    padding: 2px 2px 12px;
    scrollbar-width: thin;
    overscroll-behavior-x: contain;
  }
  /* A Kanban header is dot + name + count; group tags and rename/delete
     chrome belong to the group layout, where there is room for them. */
  body[data-view="kanban"] .board-section .sect-tags,
  body[data-view="kanban"] .board-section .sect-btn { display: none; }
  body[data-view="kanban"] .board-section {
    flex: 0 0 280px; width: 280px;
    max-height: calc(100dvh - 190px);
    display: flex; flex-direction: column;
    border: 1px solid var(--line); border-radius: var(--radius-card);
    background: var(--surface-2);
    overflow: hidden;
  }
  body[data-view="kanban"] .board-section > .sect-head {
    position: sticky; top: 0; z-index: 2; flex: none;
    margin: 0; padding: 9px 10px; min-height: 38px;
    background: var(--surface-2);
    border-bottom: 1px solid var(--line);
  }
  body[data-view="kanban"] .sect-head h2 {
    flex: 1 1 auto; min-width: 0; font-size: 12.5px;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  body[data-view="kanban"] .sect-head .sect-btn,
  body[data-view="kanban"] .sect-head .sect-toggle { flex: none; white-space: nowrap; }
  body[data-view="kanban"] .sect-count {
    flex: none; padding: 1px 7px; border-radius: 999px;
    background: var(--surface); border: 1px solid var(--line); font-size: 10.5px;
  }
  /* a column is always open: collapsing belongs to the stacked views */
  body[data-view="kanban"] .sect-toggle { display: none; }
  body[data-view="kanban"] .board-section .grid {
    flex: 1 1 auto; min-height: 0;
    display: flex; flex-direction: column; gap: 8px;
    padding: 8px; overflow-y: auto; overscroll-behavior-y: contain;
  }
  body[data-view="kanban"] .board-section[data-collapsed="1"] .grid { display: flex; }
  body[data-view="kanban"] .card {
    display: grid; grid-template-columns: 76px minmax(0, 1fr);
    grid-template-areas: "shot body" "move move";
    align-items: start; overflow: hidden; border-radius: 8px;
  }
  body[data-view="kanban"] .card:hover { transform: none; }
  body[data-view="kanban"] .card .shot {
    grid-area: shot; width: 76px; height: 58px; aspect-ratio: auto;
    border-bottom: 0; border-right: 1px solid var(--line); border-radius: 0;
  }
  /* a compact thumbnail is too narrow for the full empty-state sentence */
  body[data-view="kanban"] .card .shot .placeholder { font-size: 0; padding: 0; }
  body[data-view="kanban"] .card .shot .placeholder::after { content: "ไม่มีภาพ"; font-size: 8.5px; }
  body[data-view="kanban"] .card .body {
    grid-area: body; min-width: 0; padding: 7px 8px; gap: 3px;
  }
  body[data-view="kanban"] .card .sub,
  body[data-view="kanban"] .card .meta,
  body[data-view="kanban"] .card .picks { display: none; }
  body[data-view="kanban"] .card .card-head { gap: 5px; }
  body[data-view="kanban"] .card-head h2 { font-size: 12.5px; line-height: 1.3; }
  body[data-view="kanban"] .card .type-badge { font-size: 8.5px; padding: 0 4px; }
  body[data-view="kanban"] .card .tag-chips { margin: 0; gap: 3px; }
  body[data-view="kanban"] .card .tag-chip { font-size: 9.5px; padding: 1px 5px; }
  body[data-view="kanban"] .card .actions { margin-top: 2px; }
  body[data-view="kanban"] .card .actions .grow { display: none; }
  body[data-view="kanban"] .card .actions .iconbtn { display: inline-flex; width: 22px; height: 22px; padding: 0; }
  body[data-view="kanban"] .card .actions .primary { height: 22px; padding: 0 8px; font-size: 10.5px; }
  body[data-view="kanban"] .board-section.drop-target { outline-offset: -3px; }
  /* touch/keyboard move: an inline disclosure, never clipped by the column */
  .kanban-move { border-top: 1px solid var(--line); background: color-mix(in srgb, var(--surface-2) 60%, var(--surface)); }
  .kanban-move summary {
    list-style: none; cursor: pointer; padding: 5px 8px 6px;
    color: var(--muted); font-size: 10.5px; line-height: 1.35; white-space: nowrap;
  }
  .kanban-move summary::-webkit-details-marker { display: none; }
  .kanban-move summary::after { content: " ▾"; }
  .kanban-move[open] summary::after { content: " ▴"; }
  .kanban-move summary:hover { color: var(--ink); }
  .kanban-move summary:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .kanban-move-list {
    position: fixed; z-index: 88; display: flex; flex-wrap: wrap; gap: 4px;
    padding: 6px; max-height: 220px; overflow: auto; overscroll-behavior: contain;
    border: 1px solid var(--line-strong); border-radius: var(--radius);
    background: var(--surface); box-shadow: var(--shadow-pop);
  }
  .kanban-move-list[hidden] { display: none; }
  .kanban-move-list button {
    display: inline-flex; align-items: center; gap: 4px;
    max-width: 100%; padding: 2px 6px; cursor: pointer;
    border: 1px solid var(--line); border-radius: var(--radius);
    background: var(--surface); color: var(--ink);
    font: inherit; font-size: 10.5px;
  }
  .kanban-move-list button:hover { border-color: var(--accent); background: var(--surface-hover); }
  .kanban-move-list button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .kanban-move-list .dot { width: 7px; height: 7px; }
  @media (max-width: 640px) {
    body[data-view="kanban"] #sections { scroll-snap-type: x mandatory; gap: 10px; }
    body[data-view="kanban"] .board-section {
      flex-basis: 85vw; width: 85vw; max-height: calc(100dvh - 235px);
      scroll-snap-align: start;
    }
  }
  /* On a phone only the bars that change what you see stay pinned: title,
     layout controls and search. The group chips scroll away with the page, so
     the header can never eat the viewport. display:contents lets each bar be
     sticky on its own without changing the DOM. */
  /* the rail becomes a drawer: a header toggle opens it over the boards with a
     scrim behind, so a 375px screen keeps its whole width for cards */
  @media (max-width: 900px) {
    .side-toggle {
      display: inline-flex; align-items: center; justify-content: center;
      width: 30px; height: 30px; flex: none; padding: 0; cursor: pointer;
      border: 1px solid var(--line); border-radius: var(--radius);
      background: var(--surface-2); color: var(--ink);
    }
    .side-toggle:hover { background: var(--surface-hover); border-color: var(--line-strong); }
    .side-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .side-bars { position: relative; display: block; width: 12px; height: 1.5px; border-radius: 1px; background: currentColor; }
    .side-bars::before, .side-bars::after {
      content: ""; position: absolute; left: 0; width: 12px; height: 1.5px;
      border-radius: 1px; background: currentColor;
    }
    .side-bars::before { top: -4px; }
    .side-bars::after { top: 4px; }
    .side {
      position: fixed; top: 0; bottom: 0; left: 0; z-index: 46;
      width: 264px; max-width: 84vw; height: 100dvh; max-height: none; padding: 16px 12px 24px;
      background: var(--surface); border-right: 1px solid var(--line);
      box-shadow: var(--shadow-pop); transform: translateX(-104%); visibility: hidden;
      transition: transform .18s ease, visibility .18s ease;
    }
    body[data-drawer="open"] .side { transform: none; visibility: visible; }
    .side-close {
      display: inline-flex; align-items: center; justify-content: center;
      width: 24px; height: 24px; padding: 0; flex: none; cursor: pointer;
      border: 1px solid var(--line); border-radius: 6px;
      background: var(--surface-2); color: var(--muted);
    }
    .side-close:hover { background: var(--surface-hover); color: var(--ink); }
    .side-close:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .side-close svg { width: 10px; height: 10px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; }
    .layout-scrim { position: fixed; inset: 0; z-index: 45; background: var(--scrim); }
  }
  /* --- search across rooms ------------------------------------------------
     The box lives in the rail; its results float in a panel that hangs over the
     board grid rather than pushing it down, so typing never reflows the cards.
     On a phone the same box rides in the header drawer (or the sheet below),
     because the rail is off-screen there. */
  .side-search { position: relative; margin: 0 0 12px; }
  .side-search-field { position: relative; display: flex; align-items: center; }
  .side-search-icon {
    position: absolute; left: 8px; display: inline-flex; color: var(--muted);
    pointer-events: none;
  }
  .side-search-icon svg { width: 13px; height: 13px; }
  /* input.side-search-input ... outranks the generic input[type="search"] rule
     above, whose padding and 220px width would otherwise win on specificity and
     leave the typed text under the magnifier. */
  input.side-search-input {
    width: 100%; height: 28px; margin: 0; padding: 0 30px 0 27px;
    font: inherit; font-size: 12px; color: var(--ink);
    border: 1px solid var(--line); border-radius: var(--radius);
    background: var(--surface-2);
  }
  .side-search-input::placeholder { color: var(--muted); }
  .side-search-input:hover { border-color: var(--line-strong); }
  .side-search-input:focus { outline: 2px solid var(--accent); outline-offset: -1px; border-color: transparent; background: var(--surface); }
  /* a native clear affordance would sit on top of the shortcut hint */
  .side-search-input::-webkit-search-cancel-button { display: none; }
  .side-search-key {
    position: absolute; right: 7px; display: inline-flex; align-items: center; justify-content: center;
    min-width: 15px; height: 15px; padding: 0 3px; pointer-events: none;
    font: inherit; font-size: 10px; line-height: 1; color: var(--muted);
    border: 1px solid var(--line); border-radius: 4px; background: var(--surface);
  }
  .side-search-input:focus + .side-search-key,
  .side-search-input:not(:placeholder-shown) + .side-search-key { display: none; }
  html[data-side="collapsed"] .side-search { margin: 0 0 10px; }
  html[data-side="collapsed"] .side-search-input { padding: 0; cursor: pointer; }
  html[data-side="collapsed"] .side-search-icon { position: static; margin: 0 auto; }
  html[data-side="collapsed"] .side-search-key { display: none; }
  .search-panel {
    position: absolute; top: calc(100% + 6px); left: 0; z-index: 50;
    width: 320px; max-width: calc(100vw - 24px); max-height: min(60vh, 440px);
    overflow: auto; overscroll-behavior: contain;
    padding: 5px; background: var(--surface); border: 1px solid var(--line-strong);
    border-radius: var(--radius-card); box-shadow: var(--shadow-pop);
  }
  .search-panel[hidden] { display: none; }
  /* On a desktop the panel is fixed: the rail scrolls and clips its own
     children, so an absolutely positioned panel was cut off at 240px. The
     script supplies the anchor (under the field, clamped into the viewport). */
  @media (min-width: 901px) {
    .search-panel {
      position: fixed;
      top: var(--search-panel-top, 60px);
      left: var(--search-panel-left, 12px);
      width: var(--search-panel-width, 440px);
      max-width: calc(100vw - 16px);
      max-height: var(--search-panel-max-height, min(60vh, 440px));
    }
  }
  /* folded rail: the opened box widens out of the strip instead of typing
     into a 44px hole */
  html[data-side="collapsed"] .side:focus-within,
  html[data-side="collapsed"] .side-search:focus-within { overflow: visible; }
  @media (min-width: 901px) {
    html[data-side="collapsed"] .side-search:focus-within { position: absolute; left: 6px; top: 50px; width: 228px; z-index: 51; }
    html[data-side="collapsed"] .side-search:focus-within .side-search-input { padding: 0 30px 0 27px; background: var(--surface); }
    html[data-side="collapsed"] .side-search:focus-within .side-search-icon { position: absolute; left: 8px; margin: 0; }
    html[data-side="collapsed"] .side-search:focus-within .side-search-key { display: none; }
  }
  .search-room { padding: 2px 0 4px; }
  .search-room + .search-room { border-top: 1px solid var(--line); margin-top: 3px; padding-top: 5px; }
  .search-room-name {
    display: flex; align-items: center; gap: 6px; padding: 4px 7px 3px;
    font-size: 10.5px; font-weight: 600; letter-spacing: .3px; color: var(--muted);
    white-space: nowrap;
  }
  /* the name ellipsizes; the count never does (the inner span is the ellipsis box) */
  .search-room-name > span:first-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .search-room-count { flex: none; font-weight: 400; font-variant-numeric: tabular-nums; }
  .search-hit {
    display: flex; align-items: center; gap: 8px; padding: 6px 7px;
    border-radius: var(--radius); color: var(--ink); text-decoration: none; cursor: pointer;
  }
  .search-hit:hover { background: var(--surface-hover); color: var(--ink); text-decoration: none; }
  .search-hit[aria-selected="true"] { background: var(--accent-soft); color: var(--accent-text); }
  .search-hit:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
  .search-hit-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .search-hit-title { font-size: 12.5px; line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .search-hit-meta {
    display: flex; align-items: center; gap: 5px; min-width: 0;
    font-size: 10.5px; line-height: 1.3; color: var(--muted);
  }
  .search-hit[aria-selected="true"] .search-hit-meta { color: var(--accent-text); }
  .search-hit-group, .search-hit-tag { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .search-hit-group::before { content: "·"; margin-right: 5px; color: var(--line-strong); }
  .search-hit-tag { flex: none; max-width: 45%; padding: 0 5px; border-radius: 99px; background: var(--surface-2); }
  .search-hit[aria-selected="true"] .search-hit-tag { background: color-mix(in srgb, var(--accent) 18%, transparent); }
  .search-mark { padding: 0; border-radius: 2px; background: color-mix(in srgb, var(--accent) 22%, transparent); color: inherit; font-weight: 600; }
  .search-hit[aria-selected="true"] .search-mark { background: color-mix(in srgb, var(--accent) 34%, transparent); }
  .search-type {
    flex: none; display: inline-flex; align-items: center; justify-content: center;
    width: 20px; height: 20px; border-radius: 5px; background: var(--surface-2); color: var(--muted);
  }
  .search-type svg { width: 12px; height: 12px; }
  .search-hit[aria-selected="true"] .search-type { background: var(--surface); color: var(--accent-text); }
  .search-empty, .search-loading {
    padding: 12px 9px; font-size: 12px; line-height: 1.5; color: var(--muted);
  }
  .search-empty q { color: var(--ink); font-style: normal; }
  .search-foot {
    display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between;
    gap: 2px 10px; padding: 5px 7px 3px; font-size: 10px; line-height: 1.7;
    color: var(--muted); border-top: 1px solid var(--line); margin-top: 3px;
  }
  .search-foot-keys { white-space: nowrap; }
  .search-foot kbd[data-key] { display: inline-block; min-width: 14px; padding: 0 3px; border: 1px solid var(--line); border-bottom-width: 2px; border-radius: 4px; background: var(--surface-2); color: var(--ink); font: inherit; font-size: 9.5px; line-height: 14px; text-align: center; }
  /* the in-header search button only exists under 900px, where the rail is a
     drawer and has no visible box of its own */
  .side-search-toggle { display: none; }
  @media (max-width: 900px) {
    .side-search-toggle {
      display: inline-flex; align-items: center; gap: 5px; flex: none;
      height: 30px; padding: 0 9px; font: inherit; font-size: 12px; cursor: pointer;
      border: 1px solid var(--line); border-radius: var(--radius);
      background: var(--surface-2); color: var(--ink);
    }
    .side-search-toggle:hover { background: var(--surface-hover); border-color: var(--line-strong); }
    .side-search-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .side-search-toggle svg { width: 13px; height: 13px; }
    /* the sheet: the same field and panel, pinned under the header, so typing
       on a phone never has to open the room drawer first */
    .side-search[data-sheet="1"] {
      position: fixed; left: 8px; right: 8px; top: 52px; z-index: 47; margin: 0;
      padding: 8px; background: var(--surface); border: 1px solid var(--line-strong);
      border-radius: var(--radius-card); box-shadow: var(--shadow-pop);
    }
    .search-panel { position: static; width: auto; max-width: none; max-height: min(58vh, 420px); border: 0; box-shadow: none; padding: 4px 0 0; }
    .search-scrim { position: fixed; inset: 0; z-index: 44; background: var(--scrim); }
  }
  @media (max-width: 420px) {
    .side-search-toggle-label { display: none; }
    .side-search-toggle { width: 30px; padding: 0; justify-content: center; }
  }
  @media (max-width: 640px) {
    header { display: contents; }
    .top {
      position: sticky; top: 8px; z-index: 20;
      max-width: none; margin: 0; padding: 8px 14px;
      border: 0; border-bottom: 1px solid var(--line); border-radius: 0;
      background: var(--surface);
    }
    /* the field keeps its own fill, so a card scrolling underneath the bar can
       never read through the search box */
    input[type="search"] { background: var(--surface); }
    .main { --gutter: 14px; }
    #boards { padding: 14px var(--gutter) 0; }
    #groupbar {
      max-width: none; margin: 0 0 18px; padding: 8px 14px;
      border: 0; border-bottom: 1px solid var(--line); border-radius: 0;
      background: var(--surface);
    }
  }
  /* On a phone the header is three rows: title and count, then the layout
     controls with the new-board button (wrapped once so they cannot drift
     apart), then a full-width search. */
  @media (max-width: 520px) {
    .top > .grow { display: none; }
    #count { order: 1; }
    /* the chips scroll sideways on a phone, so the fold chevron would only
       sit next to the room name looking like a room menu: drop it */
    #bar-toggle { display: none; }
    .bar-summary { display: none; }
    .bar-actions { display: flex; flex: 1 1 100%; align-items: center; gap: 9px; order: 3; }
    .bar-actions #view-switch { order: 0; }
    .bar-actions #theme-toggle { order: 1; margin-left: auto; }
    .bar-actions .app-link { order: 2; }
    .bar-actions .auth-user, .bar-actions a.auth-link { order: 3; }
    #q { order: 4; flex: 1 1 100%; width: 100%; }
  }
  /* list rows on a narrow screen: smaller thumbnail, text stacked next to the actions */
  @media (max-width: 640px) {
    /* a phone row has no room for a side column, so the text stacks under the
       title and the actions keep the full width of the body */
    body[data-view="list"] .shot { flex: 0 0 96px; width: 96px; height: 64px; align-self: center; }
    body[data-view="list"] .body {
      display: flex; flex-direction: column; align-items: stretch;
      gap: 3px; padding: 9px 11px;
    }
    body[data-view="list"] .meta { max-width: none; }
    body[data-view="list"] .actions { margin-top: 6px; flex-wrap: wrap; }
    body[data-view="list"] .picks { min-width: 0; max-width: 100%; margin-top: 6px; }
  }
  /* bento on a phone: one column, and the tile falls back to a stacked card */
  @media (max-width: 520px) {
    body[data-view="bento"] .grid { grid-template-columns: 1fr; grid-auto-rows: auto; grid-auto-flow: row; }
    body[data-view="bento"] .card,
    body[data-view="bento"] .card[data-weight="large"],
    body[data-view="bento"] .card[data-weight="wide"],
    body[data-view="bento"] .card[data-weight="tall"] { grid-column: auto; grid-row: auto; }
    body[data-view="bento"] .card .shot {
      position: static; inset: auto; z-index: auto; aspect-ratio: 16 / 10; padding: 0;
      border-radius: var(--radius-card) var(--radius-card) 0 0;
    }
    body[data-view="bento"] .card .body {
      display: flex; flex-direction: column; align-items: stretch; gap: 3px;
      margin-top: 0; padding: 10px 11px 11px; border-radius: 0 0 var(--radius-card) var(--radius-card); background: none;
    }
    /* the tile is a stacked card again, so the pick goes back into the flow */
    body[data-view="bento"] .card .picks {
      position: static; top: auto; right: auto; max-width: 100%; margin-top: 8px;
      flex-direction: column; gap: 5px;
    }
    body[data-view="bento"] .room-pick-menu,
    body[data-view="bento"] .group-menu {
      position: fixed; top: auto; left: auto; right: auto; width: auto; margin: 0;
      box-shadow: var(--shadow-pop);
    }
    body[data-view="bento"] .card .body h2 { display: block; font-size: 14.5px; }
    body[data-view="bento"] .card .sub,
    body[data-view="bento"] .card .meta,
    body[data-view="bento"] .card[data-weight="large"] .meta { display: block; grid-column: auto; }
    body[data-view="bento"] .card .picks { grid-column: auto; }
    body[data-view="bento"] .card .actions { grid-column: auto; }
    body[data-view="bento"] .card .actions .primary { display: inline-flex; }
    body[data-view="bento"] .card .actions .grow { display: block; }
  }
  @media (max-width: 560px) {
    .sect-toggle { width: 26px; height: 26px; margin-left: -5px; }
  }
  @media (max-width: 420px) {
    .iconbtn.rename span, .iconbtn.danger span { display: none; }
    .sect-btn { padding: 3px 6px; font-size: 10.5px; }
  }
  .modal {
    position: fixed; inset: 0; z-index: 50; display: grid; place-items: center;
    background: var(--scrim);
    padding: 20px;
  }
  .modal[hidden] { display: none; }
  .modal-card {
    width: min(420px, 100%); max-height: calc(100vh - 40px); overflow: auto;
    background: var(--surface);
    border: 1px solid var(--line); border-radius: var(--radius-card); padding: 18px 18px 14px;
    box-shadow: var(--shadow-pop);
  }
  .modal-card h2 { margin: 0 0 8px; font-size: 15px; font-weight: 600; letter-spacing: -0.01em; }
  .modal-card p { margin: 0 0 16px; font-size: 12.5px; line-height: 1.55; color: var(--muted); }
  /* the board name leads the delete confirmation; the file id trails it muted */
  #del-detail { margin: 0 0 16px; }
  #del-detail .del-name { margin: 0 0 3px; font-size: 13px; font-weight: 600; color: var(--ink); }
  #del-detail .del-file { margin: 0; font-size: 12px; line-height: 1.5; color: var(--muted); word-break: break-all; }
  .modal-actions { display: flex; justify-content: flex-end; align-items: center; gap: 8px; }
  .field { display: flex; flex-direction: column; gap: 6px; margin: 0 0 14px; }
  .field span { font-size: 11.5px; color: var(--muted); }
  .field input {
    width: 100%; height: 30px; padding: 0 9px; font: inherit; font-size: 13px;
    color: var(--ink); background: var(--surface-2);
    border: 1px solid var(--line-strong); border-radius: var(--radius); outline: none;
  }
  .field input:focus { border-color: var(--accent); box-shadow: var(--ring); }
  .colors { display: flex; gap: 8px; flex-wrap: wrap; border: 0; margin: 0 0 15px; padding: 0; min-width: 0; }
  .colors legend { font-size: 11.5px; color: var(--muted); padding: 0 0 7px; }
  .swatch { position: relative; display: inline-flex; cursor: pointer; }
  .swatch input { position: absolute; inset: 0; margin: 0; opacity: 0; cursor: pointer; }
  .swatch span {
    display: block; width: 25px; height: 25px; border-radius: 50%;
    background: var(--sw); border: 1px solid var(--line-strong);
  }
  .swatch input:checked + span { box-shadow: 0 0 0 2px var(--bg), 0 0 0 4px var(--sw); }
  .swatch input:focus-visible + span { outline: 2px solid var(--accent); outline-offset: 3px; }
  /* --- จัดการ tag --------------------------------------------------------- */
  .modal-card.tag-modal-card { width: min(560px, 100%); }
  .tag-list { display: flex; flex-direction: column; gap: 5px; margin: 2px 0 14px; max-height: 42vh; overflow: auto; }
  .tag-row {
    display: flex; align-items: center; gap: 6px; min-width: 0;
    padding: 5px; border: 1px solid var(--line); border-radius: var(--radius); background: var(--surface-2);
  }
  .tag-row .tag-dot { width: 10px; height: 10px; border-radius: 50%; flex: none; background: var(--tag, var(--g-slate)); }
  .tag-row input.tag-row-name {
    flex: 1 1 100px; min-width: 0; height: 28px; padding: 0 7px; font: inherit; font-size: 12.5px;
    color: var(--ink); background: var(--surface); border: 1px solid var(--line-strong);
    border-radius: 6px; outline: none;
  }
  .tag-row input.tag-row-name:focus { border-color: var(--accent); box-shadow: var(--ring); }
  .tag-row select.tag-row-color {
    flex: none; height: 28px; padding: 0 4px; font: inherit; font-size: 11.5px;
    color: var(--ink); background: var(--surface); border: 1px solid var(--line-strong); border-radius: 6px;
  }
  .tag-row .tag-row-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12.5px; }
  .tag-row .tag-row-count { flex: none; font-size: 10.5px; color: var(--muted); white-space: nowrap; }
  .tag-row .tag-row-kanban {
    display: inline-flex; align-items: center; gap: 4px; flex: none;
    font-size: 10.5px; color: var(--muted); cursor: pointer; white-space: nowrap;
  }
  .tag-row .tag-row-kanban input { accent-color: var(--accent); width: 13px; height: 13px; margin: 0; cursor: pointer; }
  .tag-row .tag-row-kanban:hover { color: var(--ink); }
  .tag-row button.tag-row-btn {
    flex: none; width: 26px; height: 26px; padding: 0; font: inherit; font-size: 13px; line-height: 1;
    cursor: pointer; border: 1px solid var(--line-strong); border-radius: 6px;
    background: var(--surface); color: var(--muted);
  }
  .tag-row button.tag-row-btn:hover { color: var(--ink); background: var(--surface-hover); }
  .tag-row button.tag-row-btn:disabled { opacity: .35; cursor: default; }
  .tag-row button.tag-row-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .tag-row button.tag-row-del:hover { color: var(--danger); border-color: var(--danger); background: var(--danger-bg-hover); }
  .tag-row .tag-row-save[data-dirty="1"] { color: var(--accent-text); border-color: var(--accent); }
  .tag-create {
    display: flex; flex-wrap: wrap; align-items: flex-end; gap: 8px;
    margin-top: 2px; padding-top: 12px; border-top: 1px solid var(--line);
  }
  .tag-create .field { flex: 1 1 150px; margin: 0; }
  .tag-create .colors { flex: 1 1 auto; margin: 0; gap: 5px; align-items: center; }
  .tag-create .colors legend { padding: 0 0 5px; }
  .tag-create .swatch span { width: 19px; height: 19px; }
  .tag-create .primary { height: 30px; flex: none; }
  .tag-empty-row { padding: 10px 6px; font-size: 12px; color: var(--muted); }
  .dangerbtn {
    font: inherit; font-size: 12.5px; cursor: pointer; height: 30px; padding: 0 11px; border-radius: var(--radius);
    color: var(--accent-ink); background: var(--danger);
    border: 1px solid var(--danger);
  }
  .dangerbtn:hover { background: var(--danger-hover); border-color: var(--danger-hover); }
  .dangerbtn:disabled { opacity: .6; cursor: default; filter: none; }
  .modal-note { margin: -4px 0 12px !important; font-size: 12px !important; color: var(--danger) !important; }
  .ghost {
    font: inherit; font-size: 12.5px; height: 30px; padding: 0 10px; cursor: pointer;
    border-radius: var(--radius); border: 1px solid var(--line-strong);
    background: var(--surface); color: var(--ink);
  }
  .ghost:hover { border-color: var(--line-strong); background: var(--surface-hover); }
  .modal-hint { margin: 12px 0 0 !important; font-size: 11.5px !important; color: var(--muted) !important; text-align: right; }
  .holdbtn {
    position: relative; overflow: hidden; min-width: 168px; justify-content: center;
    display: inline-flex; align-items: center; height: 30px; padding: 0 12px; border-radius: var(--radius);
    border: 1px solid var(--danger-line); background: var(--danger-bg); color: var(--danger);
    font: inherit; font-size: 12.5px; cursor: pointer; user-select: none; touch-action: none;
  }
  .holdbtn .fill {
    position: absolute; left: 0; top: 0; bottom: 0; width: 0; pointer-events: none;
    background: var(--hold-fill);
  }
  .holdbtn .lbl { position: relative; }
  .holdbtn:disabled { cursor: default; }
  footer { margin: 26px 0 0; padding: 0 var(--gutter); color: var(--muted); font-size: 11px; }
  .empty { margin: 38px 0; color: var(--muted); font-size: 13px; }
  /* shown only when the catalogue and the server disagree: the static cards
     stay put and this banner explains why they may be stale */
  #server-banner {
    display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
    max-width: 1136px; margin: 0 auto 14px; padding: 8px 12px;
    border: 1px solid var(--danger-line); border-radius: var(--radius);
    background: var(--surface); color: var(--ink); font-size: 12.5px;
  }
  #server-banner[hidden] { display: none; }
  #server-banner .banner-text { flex: 1 1 220px; min-width: 0; line-height: 1.45; }
  #server-banner .banner-retry,
  #server-banner .banner-close {
    font: inherit; font-size: 12.5px; height: 28px; cursor: pointer; border-radius: var(--radius);
    border: 1px solid var(--line-strong); background: var(--surface); color: var(--ink);
  }
  #server-banner .banner-retry { padding: 0 10px; border-color: var(--accent); background: var(--accent-soft); }
  #server-banner .banner-close { padding: 0 8px; }
  #toast {
    position: fixed; left: 50%; bottom: 22px; z-index: 60;
    transform: translateX(-50%) translateY(8px);
    max-width: min(420px, calc(100% - 32px)); padding: 8px 12px; border-radius: var(--radius);
    font-size: 12.5px; line-height: 1.4; color: var(--toast-ink);
    /* the background stays fully opaque from the first painted frame: a
       translucent toast over a card is unreadable, especially for errors */
    background: var(--toast-bg); border: 1px solid color-mix(in srgb, var(--toast-ink) 28%, var(--toast-bg));
    box-shadow: var(--shadow-pop);
    visibility: hidden; pointer-events: none;
    transition: transform .16s ease;
  }
  #toast[hidden] { display: none; }
  #toast.on { visibility: visible; transform: translateX(-50%) translateY(0); }
  /* Touch targets: these controls keep their painted size but grow a
     transparent 40px hit area. ::before only, because .bar-toggle::after is
     the filter dot. Segments of the view switch grow vertically only — 40px
     wide segments would overlap and steal each other's taps. */
  .themebtn, .view-btn, .chip, #group-new, .sect-toggle, .sect-btn, .iconbtn,
  .card-group, .card-room, .room-btn, .room-act, .app-link, .primary, .ghost, .dangerbtn,
  .group-menu .group-create, #server-banner .banner-retry, #server-banner .banner-close {
    position: relative;
  }
  .themebtn::before, .bar-toggle::before, .view-btn::before, .chip::before,
  #group-new::before, .sect-toggle::before, .sect-btn::before, .iconbtn::before,
  .card-group::before, .app-link::before, .primary::before, .ghost::before,
  .dangerbtn::before, .group-menu .group-create::before, #server-banner .banner-retry::before, #server-banner .banner-close::before {
    content: ""; position: absolute; left: 50%; top: 50%;
    width: max(100%, 40px); height: max(100%, 40px);
    transform: translate(-50%, -50%);
  }
  .view-btn::before { width: 100%; }
  @media (max-width: 640px) {
    .card .actions .primary::before,
    .card .actions .iconbtn::before { width: max(100%, 44px); height: max(100%, 44px); }
  }
  @media (max-width: 640px) {
    #groupbar { grid-template-columns: 56px minmax(0, 1fr); gap: 7px 8px; }
    .groupby-btn { padding: 0 8px; }
    #tag-manage { width: 28px; padding: 0; }
    #tag-manage .ghost-label { display: none; }
  }
  @media (max-width: 520px) {
    .chip, .chip .n, #group-new, .sect-count, .sect-btn, .bar-summary,
    .group-menu label, .group-menu .group-create, footer { font-size: 12px; }
    .meta { font-size: 13px; }
    button.card-group { font-size: 12px; }
    body[data-view="bento"] button.card-group,
    body[data-view="bento"] button.card-room { font-size: 12px; }
    body[data-view="bento"] .card[data-weight="large"] .meta { font-size: 13px; }
  }
</style>
</head>
<body data-view="card">
<div id="tag-popover" class="tag-menu floating" role="dialog" aria-label="เลือก tag" hidden></div>
<div id="card-menu" class="card-menu floating" role="menu" aria-label="ตัวเลือกกระดาน" hidden></div>
<script>
/* Runs before the first paint: the saved layout and a folded group bar are
   already right on the first frame, so nothing jumps once the page settles. */
try {
  var savedView = localStorage.getItem("boards-view");
  document.body.dataset.view = ["list", "bento", "kanban"].includes(savedView) ? savedView : "card";
} catch (err) {
  document.body.dataset.view = "card";
}
try {
  if (localStorage.getItem("boards-bar") === "folded") {
    document.documentElement.setAttribute("data-bar", "folded");
  }
} catch (err) {}
try {
  if (localStorage.getItem("boards-sidebar") === "collapsed") {
    document.documentElement.setAttribute("data-side", "collapsed");
  }
} catch (err) {}
</script>
<div class="shell">
${roomSidebar}  <div class="layout-scrim" id="side-scrim" hidden></div>
  <div class="search-scrim" id="search-scrim" hidden></div>
  <div class="main">
<header>
  <div class="top">
    ${
      showRooms
        ? `<button type="button" class="side-toggle" id="side-toggle" aria-controls="sidebar" aria-expanded="false" aria-label="เปิดรายการห้อง" title="ห้อง"><span class="side-bars" aria-hidden="true"></span></button>
    `
        : ""
    }<button type="button" class="side-search-toggle" id="search-toggle" aria-controls="sidebar" aria-expanded="false" aria-label="เปิดช่องค้นทุกห้อง" title="ค้นทุกห้อง (/)">${ICON_SEARCH}<span class="side-search-toggle-label" aria-hidden="true">ค้นทุกห้อง</span></button><h1 id="room-title" data-testid="room-title">${escapeHtml(roomTitle)}</h1>
    <span class="count" data-testid="board-count" id="count">${entries.length} กระดาน</span>
    <div class="type-filter" id="type-filter" role="group" aria-label="กรองตามชนิดกระดาน">
      <button type="button" class="type-btn" data-type="all" aria-pressed="true">ทั้งหมด</button>
      <button type="button" class="type-btn" data-type="excalidraw" aria-pressed="false">Excalidraw</button>
      <button type="button" class="type-btn" data-type="drawdb" aria-pressed="false">drawDB</button>
    </div>
    <span class="grow"></span>
    <input type="search" id="q" placeholder="ค้นหากระดาน…" aria-label="ค้นหากระดาน" autocomplete="off" spellcheck="false">
    <button type="button" id="bar-toggle" class="bar-toggle" aria-expanded="true" aria-controls="groupbar" title="ย่อกลุ่ม" aria-label="ย่อกลุ่ม"${hasGroupHints ? "" : " hidden"}><span class="chev">${ICON_CHEVRON}</span></button>
    <span id="bar-summary" class="bar-summary" hidden aria-live="polite"><span class="txt"></span></span>
    <div class="bar-actions">
      <div id="view-switch" class="view-switch" role="radiogroup" aria-label="รูปแบบการแสดงผล">
        <button type="button" class="view-btn" data-view="card" role="radio" aria-checked="true" title="การ์ด" tabindex="0">${ICON_VIEW_CARD}</button>
        <button type="button" class="view-btn" data-view="list" role="radio" aria-checked="false" title="รายการ" tabindex="-1">${ICON_VIEW_LIST}</button>
        <button type="button" class="view-btn" data-view="bento" role="radio" aria-checked="false" title="เบนโต" tabindex="-1">${ICON_VIEW_BENTO}</button>
        <button type="button" class="view-btn" data-view="kanban" role="radio" aria-checked="false" title="คันบัน" tabindex="-1">${ICON_VIEW_KANBAN}</button>
      </div>
      <button class="themebtn" type="button" id="theme-toggle" aria-label="สลับเป็นโหมดมืด" title="สลับธีม"><span class="theme-glyph" aria-hidden="true">☾</span></button>
      ${canWriteHere ? `<a class="app-link" id="new-board" href="${newBoardHref}">+ กระดานใหม่</a>` : ""}
${authBlock}    </div>
  </div>
  <div id="groupwrap" class="group-wrap">
    <div class="group-clip">
      <div id="groupbar" hidden>
        <div class="bar-row bar-view">
          <span class="bar-label" id="groupby-label">มุมมอง</span>
          <div class="bar-content">
            <div id="groupby" class="groupby" role="radiogroup" aria-labelledby="groupby-label">
              <button type="button" class="groupby-btn" data-groupby="group" role="radio" aria-checked="true" tabindex="0">กลุ่ม</button>
              <button type="button" class="groupby-btn" data-groupby="tag" role="radio" aria-checked="false" tabindex="-1">Tag</button>
            </div>
            <span class="spacer"></span>
            <button id="kanban-cols" class="bar-ghost kanban-cols" type="button" hidden>คอลัมน์</button>
            <button id="tag-manage" class="bar-ghost" type="button"${canEditTags ? "" : " hidden"}><svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 3.5h7l4 4.5-4 4.5h-7z"/><circle cx="5.5" cy="8" r=".9" fill="currentColor" stroke="none"/></svg><span class="ghost-label">จัดการ tag</span></button>
          </div>
        </div>
        <div class="bar-row bar-groups">
          <span class="bar-label">กลุ่ม</span>
          <div class="bar-content">
            <div class="chip-scroll" data-chips="group"><div id="group-chips" role="group" aria-label="กรองตามกลุ่ม"></div></div>
            <button id="group-new" class="bar-ghost bar-icon" type="button" aria-label="กลุ่มใหม่" title="กลุ่มใหม่"${canWriteHere ? "" : " hidden"}>+</button>
          </div>
        </div>
        <div class="bar-row" id="tagbar" hidden>
          <span class="bar-label">Tag</span>
          <div class="bar-content">
            <div class="chip-scroll" data-chips="tag"><div id="tag-chips" role="group" aria-label="กรองตาม tag"></div></div>
          </div>
        </div>
      </div>
    </div>
  </div>
</header>
<div id="server-banner" role="alert" hidden>
  <span class="banner-text"></span>
  <button class="banner-retry" type="button">ลองอีกครั้ง</button>
  <button class="banner-close" type="button" aria-label="ปิดข้อความแจ้งเตือน" title="ปิด">✕</button>
</div>
<main id="boards">
<div id="sections">
<div class="grid" id="grid">
${cards}
</div>
</div>
</main>
<p class="empty" id="empty" hidden></p>
<footer>อัปเดต ${escapeHtml(formatStamp(generatedAt))}</footer>
  </div>
</div>
<div class="modal" id="type-modal" hidden>
  <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="type-title" tabindex="-1">
    <h2 id="type-title">สร้างกระดานใหม่</h2>
    <p class="modal-hint">เลือกชนิดกระดานที่จะสร้างในห้องนี้</p>
    <div class="type-choices">
      <button type="button" class="type-choice" data-type="excalidraw">
        <span class="glyph" aria-hidden="true">${ICON_PENCIL}</span>
        <span><strong>Excalidraw</strong><span>วาดแผนภาพ อธิบายไอเดีย และทำ wireframe</span></span>
      </button>
      <button type="button" class="type-choice" data-type="drawdb">
        <span class="glyph" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><ellipse cx="12" cy="5.5" rx="7" ry="2.6"/><path d="M5 5.5v6c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6v-6"/><path d="M5 11.5v6c0 1.4 3.1 2.6 7 2.6s7-1.2 7-2.6v-6"/></svg></span>
        <span><strong>drawDB</strong><span>ออกแบบฐานข้อมูล ตาราง ความสัมพันธ์ และ SQL</span></span>
      </button>
    </div>
    <div class="modal-actions">
      <button class="ghost" type="button" id="type-cancel">ยกเลิก</button>
    </div>
  </div>
</div>
<div class="modal" id="del-modal" hidden>
  <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="del-title" tabindex="-1">
    <h2 id="del-title">ลบกระดานนี้?</h2>
    <div id="del-detail">
      <p class="del-name"></p>
      <p class="del-file"></p>
    </div>
    <div class="modal-actions">
      <button class="ghost" type="button" id="del-cancel">ยกเลิก</button>
      <button class="holdbtn" type="button" id="del-hold">
        <span class="fill"></span><span class="lbl">กดค้างเพื่อลบ</span>
      </button>
    </div>
    <p class="modal-hint">กดปุ่มค้างไว้ประมาณ 1 วินาทีเพื่อยืนยัน</p>
  </div>
</div>
<div class="modal" id="rename-modal" hidden>
  <form class="modal-card" id="rename-form" role="dialog" aria-modal="true" aria-labelledby="rename-title" novalidate tabindex="-1">
    <h2 id="rename-title">แก้ชื่อกระดาน</h2>
    <p>ชื่อนี้จะแสดงในหน้ารวมและในหน้าแก้ไขทันที</p>
    <label class="field" for="rename-input">
      <span>ชื่อกระดาน</span>
      <input id="rename-input" maxlength="120" autocomplete="off" spellcheck="false" required>
    </label>
    <p class="modal-note" id="rename-note" hidden></p>
    <div class="modal-actions">
      <button class="ghost" type="button" id="rename-cancel">ยกเลิก</button>
      <button class="primary" type="submit" id="rename-save">บันทึกชื่อ</button>
    </div>
  </form>
</div>
<div class="modal" id="group-modal" hidden>
  <form class="modal-card" id="group-form" role="dialog" aria-modal="true" aria-labelledby="group-modal-title" novalidate tabindex="-1">
    <h2 id="group-modal-title">กลุ่มใหม่</h2>
    <p id="group-modal-sub">ตั้งชื่อกลุ่มเพื่อจัดกระดานในหน้ารวมนี้</p>
    <label class="field" for="group-name">
      <span>ชื่อกลุ่ม</span>
      <input id="group-name" maxlength="60" autocomplete="off" spellcheck="false" required>
    </label>
    <fieldset class="colors" id="group-colors">
      <legend>สีของกลุ่ม</legend>
      <label class="swatch" title="ม่วง" style="--sw: var(--g-violet)"><input type="radio" name="group-color" value="violet" aria-label="ม่วง" checked><span></span></label>
      <label class="swatch" title="น้ำเงิน" style="--sw: var(--g-blue)"><input type="radio" name="group-color" value="blue" aria-label="น้ำเงิน"><span></span></label>
      <label class="swatch" title="เขียวน้ำทะเล" style="--sw: var(--g-teal)"><input type="radio" name="group-color" value="teal" aria-label="เขียวน้ำทะเล"><span></span></label>
      <label class="swatch" title="เหลืองอำพัน" style="--sw: var(--g-amber)"><input type="radio" name="group-color" value="amber" aria-label="เหลืองอำพัน"><span></span></label>
      <label class="swatch" title="ชมพู" style="--sw: var(--g-rose)"><input type="radio" name="group-color" value="rose" aria-label="ชมพู"><span></span></label>
      <label class="swatch" title="เทา" style="--sw: var(--g-slate)"><input type="radio" name="group-color" value="slate" aria-label="เทา"><span></span></label>
    </fieldset>
    <p class="modal-note" id="group-note" hidden></p>
    <div class="modal-actions">
      <button class="ghost" type="button" id="group-cancel">ยกเลิก</button>
      <button class="primary" type="submit" id="group-save">บันทึกกลุ่ม</button>
    </div>
  </form>
</div>
<div class="modal" id="group-del-modal" hidden>
  <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="group-del-title" tabindex="-1">
    <h2 id="group-del-title">ลบกลุ่มนี้?</h2>
    <p id="group-del-detail"></p>
    <div class="modal-actions">
      <button class="ghost" type="button" id="group-del-cancel">ยกเลิก</button>
      <button class="dangerbtn" type="button" id="group-del-confirm">ลบกลุ่ม</button>
    </div>
  </div>
</div>
<div class="modal" id="tag-modal" hidden>
  <div class="modal-card tag-modal-card" role="dialog" aria-modal="true" aria-labelledby="tag-modal-title" tabindex="-1">
    <h2 id="tag-modal-title">จัดการ tag</h2>
    <p class="modal-hint" id="tag-modal-sub">tag ใช้ติดกระดานและกลุ่มในห้องนี้ — ลบแล้วจะหลุดจากทุกที่ที่ใช้อยู่</p>
    <div class="tag-list" id="tag-list"></div>
    <form class="tag-create" id="tag-form" novalidate>
      <label class="field" for="tag-name-input">
        <span>tag ใหม่</span>
        <input id="tag-name-input" maxlength="40" autocomplete="off" spellcheck="false" placeholder="ชื่อ tag" required>
      </label>
      <fieldset class="colors" id="tag-color-new">
        <legend>สีของ tag</legend>
        <label class="swatch" title="ม่วง" style="--sw: var(--g-violet)"><input type="radio" name="tag-color" value="violet" aria-label="ม่วง"><span></span></label>
        <label class="swatch" title="น้ำเงิน" style="--sw: var(--g-blue)"><input type="radio" name="tag-color" value="blue" aria-label="น้ำเงิน"><span></span></label>
        <label class="swatch" title="เขียวน้ำทะเล" style="--sw: var(--g-teal)"><input type="radio" name="tag-color" value="teal" aria-label="เขียวน้ำทะเล"><span></span></label>
        <label class="swatch" title="เหลืองอำพัน" style="--sw: var(--g-amber)"><input type="radio" name="tag-color" value="amber" aria-label="เหลืองอำพัน"><span></span></label>
        <label class="swatch" title="ชมพู" style="--sw: var(--g-rose)"><input type="radio" name="tag-color" value="rose" aria-label="ชมพู"><span></span></label>
        <label class="swatch" title="เทา" style="--sw: var(--g-slate)"><input type="radio" name="tag-color" value="slate" aria-label="เทา" checked><span></span></label>
      </fieldset>
      <button class="primary" type="submit" id="tag-create">เพิ่ม tag</button>
    </form>
    <p class="modal-note" id="tag-note" hidden></p>
    <div class="modal-actions">
      <button class="ghost" type="button" id="tag-close">ปิด</button>
    </div>
  </div>
</div>
<div class="modal" id="tag-del-modal" hidden>
  <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="tag-del-title" tabindex="-1">
    <h2 id="tag-del-title">ลบ tag นี้?</h2>
    <p id="tag-del-detail"></p>
    <div class="modal-actions">
      <button class="ghost" type="button" id="tag-del-cancel">ยกเลิก</button>
      <button class="dangerbtn" type="button" id="tag-del-confirm">ลบ tag</button>
    </div>
  </div>
</div>
${roomModals}
<p id="toast" role="status" aria-live="polite" hidden></p>
<script>
  /* What this page is showing: the room, the rooms the viewer may pick, and
     whether there is a user system at all. Rendered per request, so it always
     matches the boards above it. */
  const CATALOGUE = ${jsonForScript({
    roomId,
    noneMode,
    canManage: canManageRoom,
    canEditTags,
    canWrite: canWriteHere,
    me: me ? { id: me.id, name: me.name } : null,
    authMode: authMode || "none",
    loginUrl: authMode ? "/auth/login" : null,
    rooms: roomList.map((room) => ({ ...room })),
    tags: tagList,
    groupNames,
  })};
  // A viewer gets a catalogue without the affordances whose only possible
  // answer is 403. No rooms at all keeps the pre-rooms build behaviour.
  const canWriteHere = !CATALOGUE.rooms.length || Boolean(CATALOGUE.canWrite);
  const q = document.getElementById("q");
  const boardsEl = document.getElementById("boards");
  const count = document.getElementById("count");
  const empty = document.getElementById("empty");
  const groupbar = document.getElementById("groupbar");
  const groupChips = document.getElementById("group-chips");
  const groupNew = document.getElementById("group-new");
  const tagbar = document.getElementById("tagbar");
  const tagChipsEl = document.getElementById("tag-chips");
  const tagManage = document.getElementById("tag-manage");
  const kanbanCols = document.getElementById("kanban-cols");
  const tagPopover = document.getElementById("tag-popover");
  const groupby = document.getElementById("groupby");
  const toastEl = document.getElementById("toast");
  const banner = document.getElementById("server-banner");
  const bannerText = banner.querySelector(".banner-text");
  const NO_BOARDS_TEXT = "ยังไม่มีกระดานในเซิร์ฟเวอร์นี้ — กด “+ กระดานใหม่” เพื่อเริ่ม";
  const NO_MATCH_TEXT = "ไม่พบกระดานที่ตรงกับชื่อนี้";
  const NO_GROUP_TEXT = "ไม่มีกระดานในกลุ่มนี้ — เลือก “ทั้งหมด” หรือย้ายกระดานเข้ากลุ่มนี้";
  const NO_TAG_TEXT = "ไม่มีกระดานที่ใช้ tag นี้ — เลือก “ทั้งหมด” หรือติด tag ให้กระดานก่อน";
  // the page shows one room, so "empty" is empty here, not empty everywhere
  const ROOM_EMPTY_TEXT = canWriteHere
    ? "ห้องนี้ยังไม่มีกระดาน — กด “+ กระดานใหม่” เพื่อเริ่ม"
    : "ห้องนี้ยังไม่มีกระดาน";
  const SERVER_DOWN_TEXT =
    "เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ — รายการที่เห็นคือชุดที่สร้างไว้ตอน build จึงอาจไม่ใช่ข้อมูลล่าสุด";
  const STALE_LIST_TEXT = "เซิร์ฟเวอร์ไม่ได้ส่งรายการกระดานมา — ยังแสดงชุดที่สร้างไว้แทน";
  const GROUPS_DOWN_TEXT = "โหลดรายการกลุ่มไม่สำเร็จ — แสดงกระดานทั้งหมดโดยไม่แบ่งกลุ่ม";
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
    loadGroups();
    loadTags();
  });
  banner.querySelector(".banner-close").addEventListener("click", hideBanner);

  // The page has exactly one empty state. Boot, the search box and the group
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
            : NO_GROUP_TEXT;
    empty.hidden = shown.size !== 0;
  }

  // the same glyphs the built page uses, so cards added at runtime look identical
  const ICONS = {
    download: ${JSON.stringify(ICON_DOWNLOAD)},
    trash: ${JSON.stringify(ICON_TRASH)},
    pencil: ${JSON.stringify(ICON_PENCIL)},
    chevron: ${JSON.stringify(ICON_CHEVRON)},
    check: ${JSON.stringify(ICON_CHECK)},
    group: ${JSON.stringify(TAG_GROUP_ICON)},
  };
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
  // กรองด้วยชิป: "all" = ทุกกลุ่ม, otherwise a group id
  let activeGroup = "all";
  // ชนิดกระดานไม่ขึ้นกับห้อง: ตัวกรองนี้คงอยู่เมื่อสลับห้อง
  let activeType = "all";
  let groups = [];
  /* The room's tag vocabulary, and every board's effective tags (own first,
     then inherited from its group). Both are replaced from the API whenever the
     room changes; the first paint seeds them from the server-rendered chips. */
  let tags = Array.isArray(CATALOGUE.tags) ? CATALOGUE.tags.map((tag) => ({ ...tag })) : [];
  const boardTags = new Map();
  let tagsLoaded = Array.isArray(CATALOGUE.tags) && CATALOGUE.tags.length > 0;
  let tagsSettled = tagsLoaded;
  let activeTag = "all";
  /* ดูตาม: "group" | "tag", remembered per room in localStorage. A private-mode
     browser still switches; it just forgets on reload. Older pages allowed
     "none"; that value now falls back to กลุ่ม. */
  const GROUPBY_KEY = "boards-group-by";
  function readGroupBy(roomId) {
    try {
      const raw = window.localStorage.getItem(GROUPBY_KEY + ":" + roomId);
      if (raw === "group" || raw === "tag") return raw;
      if (raw === "none") window.localStorage.removeItem(GROUPBY_KEY + ":" + roomId);
    } catch (error) {
      /* private mode */
    }
    return "group";
  }
  let groupBy = "group";
  /* The one open tag picker: a board's, or a group header's. Like openMenu it
     survives layout() so a background tick cannot close it on the user. */
  let openTagPicker = null;
  /* Drag state: the slug being dragged and the tag frame it came from. */
  let dragState = null;
  let tagDeleteTarget = null;
  let tagBusy = false;
  /* board slug -> the one group it is filed under (a missing entry = ไม่มีกลุ่ม).
     /api/groups + /api/boards groupId win over the data-group hint the build
     wrote into each card. */
  const membership = new Map();
  /* one master card per board, cloned into the section it is filed under. A
     board belongs to a single group, so exactly one copy is on screen.
     data-slug stays the board identity on every copy. */
  const prototypes = new Map();
  // board slug -> lowercase search haystack, built once per card so typing does
  // not re-lowercase every title on every keystroke
  const searchText = new Map();
  /* The one open group menu, remembered across layout(): a tick rebuilds the
     sections, and the menu must stay open under the pointer for the next tick. */
  let openMenu = null;
  /* The boards a picked cross-room search result may be showing here: a Set of
     slugs while the panel is narrowing the grid, null when it is not. */
  let searchFilter = null;

  /* ซึ่งกลุ่มที่ผู้ใช้หุบไว้ — จำใน localStorage เพื่อให้เปิดหน้ามาแล้วยังหุบอยู่ */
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
    return collapsed.has(section.dataset.group);
  }

  function applyCollapsed(section) {
    const on = collapsedNow(section);
    section.dataset.collapsed = on ? "1" : "0";
    const toggle = section.querySelector(".sect-toggle");
    if (toggle) {
      toggle.setAttribute("aria-expanded", on ? "false" : "true");
      toggle.title = on ? "กางกลุ่มนี้" : "หุบกลุ่มนี้";
      toggle.setAttribute("aria-label", (on ? "กางกลุ่ม " : "หุบกลุ่ม ") + (section.dataset.name || ""));
    }
  }

  function toggleSection(section) {
    const key = section.dataset.group;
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

  function groupById(id) {
    for (const group of groups) if (group.id === id) return group;
    return null;
  }

  /* a board's group id, or "" when it is under ไม่มีกลุ่ม. A stale id — the
     group was deleted elsewhere — also reads as none, never as a dangling row. */
  function groupOf(slug) {
    const raw = membership.get(slug);
    const first = Array.isArray(raw) ? raw.find((id) => id) : raw && typeof raw === "string" ? raw : "";
    return first && groupById(first) ? first : "";
  }

  function countIn(groupId) {
    let n = 0;
    for (const slug of prototypes.keys()) if (groupOf(slug) === groupId) n += 1;
    return n;
  }

  /* ------------------------------------------------------------- tag state */
  function tagById(id) {
    for (const tag of tags) if (tag.id === id) return tag;
    return null;
  }

  function groupNameOf(id) {
    const group = id ? groupById(id) : null;
    if (group) return group.name;
    const fallback = CATALOGUE.groupNames && CATALOGUE.groupNames[id];
    return typeof fallback === "string" && fallback ? fallback : "กลุ่ม";
  }

  function boardTagsOf(slug) {
    return boardTags.get(slug) || [];
  }

  function hasTag(slug, tagId) {
    return boardTagsOf(slug).some((tag) => tag.id === tagId);
  }

  function inheritedTagOf(slug, tagId) {
    return boardTagsOf(slug).find((tag) => tag.id === tagId && tag.source === "group") || null;
  }

  function tagChipNode(tag) {
    const chip = document.createElement("span");
    const inherited = tag.source === "group";
    chip.className = "tag-chip" + (inherited ? " inherited" : "");
    chip.dataset.tagId = tag.id;
    chip.dataset.name = tag.name;
    chip.dataset.color = COLORS.includes(tag.color) ? tag.color : "slate";
    chip.dataset.source = inherited ? "group" : "board";
    if (inherited) chip.dataset.sourceId = tag.sourceId || "";
    chip.title = inherited ? "มาจากกลุ่ม " + groupNameOf(tag.sourceId) : tag.name;
    if (inherited) {
      const icon = document.createElement("span");
      icon.className = "tag-group-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.innerHTML = ICONS.group;
      chip.appendChild(icon);
    }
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
    for (const box of boardsEl.querySelectorAll(".tag-chips[data-slug]")) {
      fillTagChips(box, boardTagsOf(box.dataset.slug), 3);
    }
  }

  /* The first paint writes the chips as HTML. Reading them back means a room
     switch keeps the tags of the room being shown before its API answers. */
  function hydrateBoardTagsFromDom(root) {
    boardTags.clear();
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
          source: chip.dataset.source === "group" ? "group" : "board",
          sourceId: chip.dataset.sourceId || null,
        });
      }
      boardTags.set(slug, list);
    }
  }

  function upsertBoardTagLocal(slug, tag) {
    const list = boardTagsOf(slug).slice();
    if (!list.some((entry) => entry.id === tag.id)) {
      list.push({ id: tag.id, name: tag.name, color: tag.color, source: "board", sourceId: null });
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
        tag.id === fromId
          ? { id: toTag.id, name: toTag.name, color: toTag.color, source: "board", sourceId: null }
          : tag,
      ),
    );
  }

  function tagCountFor(tagId) {
    let boards = 0;
    let groupsUsed = 0;
    for (const list of boardTags.values()) {
      if (list.some((tag) => tag.id === tagId && tag.source === "board")) boards += 1;
    }
    for (const group of groups) {
      if (Array.isArray(group.tagDetails) && group.tagDetails.some((tag) => tag.id === tagId)) groupsUsed += 1;
    }
    return { boards, groups: groupsUsed };
  }

  function menuLabel(id) {
    const group = id ? groupById(id) : null;
    return group ? group.name : "ไม่มีกลุ่ม";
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
    const memberOf = groupOf(slug);
    card.dataset.group = memberOf || "";
    card.dataset.groupName = memberOf ? groupNameOf(memberOf) : "ไม่มีกลุ่ม";
    card.hidden = false;
    // Native HTML5 drag: no library, and every drop has a picker equivalent
    // for touch and keyboard users, so drag stays an enhancement.
    card.draggable = canManageBoardsHere();
    return card;
  }

  /* The keyboard/touch twin of a drop: one button per other column. A group
     move is the same PATCH as commitGroup; a tag move is the same swap/add/
     remove as dropOnTagFrame, including the inherited-tag refusal. */
  function kanbanMove(card, sectionKey) {
    const current =
      groupBy === "group"
        ? sectionKey
        : sectionKey === "__notag__"
          ? ""
          : sectionKey.startsWith("tag:")
            ? sectionKey.slice(4)
            : "";
    const options =
      groupBy === "group"
        ? groups
            .map((group) => ({ kind: "group", value: group.id, label: group.name, color: group.color }))
            .concat([{ kind: "group", value: "", label: "ไม่มีกลุ่ม", color: "slate" }])
        : tags
            .filter((tag) => tag.kanban)
            .map((tag) => ({ kind: "tag", value: tag.id, label: tag.name, color: tag.color }))
            .concat([{ kind: "tag", value: "", label: "ไม่มี tag", color: "slate" }]);
    const others = options.filter((option) => option.value !== current);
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
      btn.dataset.moveKind = option.kind;
      btn.dataset.moveTo = option.value;
      if (option.kind === "tag") btn.dataset.fromTag = current;
      btn.appendChild(dotFor(option.color));
      btn.appendChild(document.createTextNode(option.label));
      list.appendChild(btn);
    }
    details.appendChild(list);
    return details;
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
    membership.clear();
    for (const card of cards()) {
      registerCard(card);
      const hints = (card.dataset.groups || "").split(/\s+/).filter(Boolean);
      // one group per board: a hint from an older many-to-many build keeps its first
      if (hints.length) membership.set(card.dataset.slug, hints.slice(0, 1));
      else if (card.dataset.group) membership.set(card.dataset.slug, [card.dataset.group]);
    }
    // the fresh markup carries the room's first-paint tag chips; read them
    // before the API answers so the cards do not lose their tags on the swap
    hydrateBoardTagsFromDom(boardsEl);
    // groups belong to a room, so the chips and sections are loaded again
    groups = [];
    groupsLoaded = false;
    groupsSettled = false;
    activeGroup = "all";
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
      .then(() => Promise.all([loadGroups(), loadTags()]))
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
        '.board-section[data-group="' + safeId(state.section) + '"] .card[data-slug="' + safeId(state.slug) + '"]',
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
    syncModals();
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
        membership.delete(job.slug);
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
      showRoomNote("กดอีกครั้งเพื่อลบห้องนี้ — กระดานและกลุ่มต้องว่างก่อน");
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
              ? "ห้องนี้ยังมีกระดานหรือกลุ่มอยู่ — ย้ายหรือลบให้หมดก่อนจึงจะลบห้องได้"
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

  /* ------------------------------------------------------------ group menu */
  function showMenu(card, focusValue) {
    const pick = card.querySelector(".group-pick");
    const menu = pick && pick.querySelector(".group-menu");
    if (!menu || pick.hidden) return;
    menu.hidden = false;
    card.classList.add("menu-open");
    const trigger = pick.querySelector("button.card-group");
    if (trigger) {
      trigger.setAttribute("aria-expanded", "true");
      positionFloatingPanel(menu, trigger, { width: 220, maxHeight: 220 });
    }
    openMenu = { slug: card.dataset.slug, section: card.dataset.section || "", focus: focusValue || null };
    // keyboard opens on the current choice (arrow keys then walk the list)
    const box = focusValue
      ? menu.querySelector('input[type="radio"][value="' + safeId(focusValue) + '"]')
      : menu.querySelector('input[type="radio"]:checked');
    if (box) {
      try { box.focus({ preventScroll: true }); } catch (error) { box.focus(); }
    }
  }

  function hideMenus(refocus) {
    const state = openMenu;
    hideRoomPicks(false);
    for (const menu of boardsEl.querySelectorAll(".group-menu")) menu.hidden = true;
    for (const trigger of boardsEl.querySelectorAll("button.card-group")) {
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
      const card = boardsEl.querySelector('.card[data-slug="' + safeId(state.slug) + '"]');
      const trigger = card && card.querySelector("button.card-group");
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

  function restoreOpenMenu() {
    if (!openMenu) return;
    const state = openMenu;
    openMenu = null;
    let card = null;
    if (state.section) {
      card = boardsEl.querySelector(
        '.board-section[data-group="' + safeId(state.section) + '"] .card[data-slug="' + safeId(state.slug) + '"]',
      );
    }
    if (!card) card = boardsEl.querySelector('.card[data-slug="' + safeId(state.slug) + '"]');
    if (!card) return;
    showMenu(card, state.focus);
  }

  /* Every copy gets its own trigger + menu; the label reads the one group name
     or ไม่มีกลุ่ม. Rebuilt whenever groups or membership change. */
  function syncMenus() {
    for (const pick of boardsEl.querySelectorAll(".group-pick")) {
      const card = pick.closest(".card");
      if (!card) continue;
      const slug = card.dataset.slug;
      const own = groupOf(slug);
      // while /api/groups is unknown the control stays hidden; once it answers,
      // even with zero groups, this is the board's way into the first one
      pick.hidden = !groupsLoaded;
      const trigger = pick.querySelector("button.card-group");
      if (trigger) {
        trigger.dataset.slug = slug;
        trigger.setAttribute("aria-label", "กลุ่มของ " + cardTitle(slug));
        trigger.setAttribute("aria-expanded", openMenu && openMenu.slug === slug ? "true" : "false");
        const lbl = trigger.querySelector(".lbl");
        if (lbl) lbl.textContent = menuLabel(own);
      }
      const menu = pick.querySelector(".group-menu");
      if (!menu) continue;
      const frag = document.createDocumentFragment();
      if (!groups.length) {
        // zero groups: no checklist to show, only the way to make the first one
        const add = document.createElement("button");
        add.type = "button";
        add.className = "group-create";
        add.textContent = "+ กลุ่มใหม่";
        add.setAttribute("aria-label", "สร้างกลุ่มใหม่และใส่ " + cardTitle(slug) + " ไว้ในกลุ่ม");
        frag.appendChild(add);
        menu.replaceChildren(frag);
        menu.hidden = !(openMenu && openMenu.slug === slug);
        continue;
      }
      // single choice: the radio group is the board's whole membership, so
      // picking a row is one PATCH and closes the popover
      const addRow = (value, text, checked) => {
        const label = document.createElement("label");
        if (checked) label.dataset.current = "1";
        const box = document.createElement("input");
        box.type = "radio";
        box.name = "group-of-" + slug;
        box.value = value;
        box.checked = checked;
        box.setAttribute("aria-label", text);
        label.appendChild(box);
        label.appendChild(document.createTextNode(text));
        frag.appendChild(label);
      };
      addRow("", "ไม่มีกลุ่ม", !own);
      for (const group of groups) addRow(group.id, group.name, own === group.id);
      const add = document.createElement("button");
      add.type = "button";
      add.className = "group-create";
      add.textContent = "+ กลุ่มใหม่";
      add.setAttribute("aria-label", "สร้างกลุ่มใหม่และใส่ " + cardTitle(slug) + " ไว้ในกลุ่ม");
      frag.appendChild(add);
      menu.replaceChildren(frag);
      menu.hidden = !(openMenu && openMenu.slug === slug);
    }
    // the room pick lives on the same card, so it is rebuilt on the same pass
    syncRoomPicks();
  }

  /* ------------------------------------------------------------- tag picker */
  /* A tag menu is a checkbox list, not a radio list: a board or a group can
     carry many tags. Inherited tags are drawn checked and disabled, because the
     only place they can change is the group — the note under the list says so. */
  function tagListForScope(scope) {
    if (!scope) return [];
    if (scope.kind === "group") {
      const group = groupById(scope.id);
      return group && Array.isArray(group.tagDetails) ? group.tagDetails : [];
    }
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
    let inheritedCount = 0;
    for (const tag of tags) {
      const inherited = scope.kind === "board" ? inheritedTagOf(scope.id, tag.id) : null;
      if (inherited) inheritedCount += 1;
      const label = document.createElement("label");
      label.className = "tag-option" + (inherited ? " disabled" : "");
      label.dataset.tagOption = tag.id;
      const box = document.createElement("input");
      box.type = "checkbox";
      box.dataset.tagId = tag.id;
      box.checked = scopeHasTag(scope, tag.id);
      // the server refuses to unlink an inherited tag; the checkbox says so
      box.disabled = Boolean(inherited);
      if (inherited) box.title = "tag นี้มาจากกลุ่ม " + groupNameOf(inherited.sourceId);
      box.setAttribute("aria-label", tag.name + (inherited ? " (มาจากกลุ่ม " + groupNameOf(inherited.sourceId) + ")" : ""));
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
      if (inherited) {
        const from = document.createElement("span");
        from.className = "opt-from";
        from.textContent = "จากกลุ่ม";
        label.appendChild(from);
      }
      options.appendChild(label);
    }
    menu.appendChild(search);
    menu.appendChild(options);
    if (inheritedCount > 0) {
      const note = document.createElement("p");
      note.className = "tag-note";
      note.textContent = "tag ที่มาจากกลุ่มแก้ได้ที่กลุ่มเท่านั้น — เปลี่ยนที่หัวกลุ่ม หรือเมนูกลุ่มของกระดาน";
      menu.appendChild(note);
    }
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
    let trigger = null;
    if (state.kind === "board") {
      const card =
        (state.section &&
          boardsEl.querySelector(
            '.board-section[data-group="' + safeId(state.section) + '"] .card[data-slug="' + safeId(state.id) + '"]',
          )) ||
        boardsEl.querySelector('.card[data-slug="' + safeId(state.id) + '"]');
      trigger = card && card.querySelector("button.card-tags");
    } else {
      trigger = boardsEl.querySelector(
        '.sect-tag-btn[data-group="' + safeId(state.id) + '"][data-section="' + safeId(state.section || "") + '"]',
      );
    }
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
  const CARD_MENU_ICON_GROUP =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M3.5 7.5h6l2 2h9v9h-17z"/><path d="M3.5 7.5v-2h6l2 2"/></svg>';
  const CARD_MENU_ICON_ROOM =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M9.5 4.5v15"/></svg>';
  const CARD_MENU_ICON_COLUMN =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3.5" y="4.5" width="4.5" height="15" rx="1"/><rect x="9.75" y="4.5" width="4.5" height="15" rx="1"/><rect x="16" y="4.5" width="4.5" height="15" rx="1"/></svg>';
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
        '.board-section[data-group="' + safeId(section) + '"] .card[data-slug="' + safeId(slug) + '"] button.card-menu-btn',
      );
      if (scoped) return scoped;
    }
    return boardsEl.querySelector('.card[data-slug="' + safeId(slug) + '"] button.card-menu-btn');
  }

  function cardMenuRow({ action, label, icon, hint, dot, danger, checked, value }) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "card-menu-item" + (danger ? " danger" : "");
    row.dataset.action = action;
    if (value !== undefined) row.dataset.value = value;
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

  function kanbanColumnOptions(sectionKey) {
    if (groupBy === "group") {
      const current = sectionKey || "";
      return groups
        .map((group) => ({ kind: "group", value: group.id, label: group.name, color: group.color, current }))
        .concat([{ kind: "group", value: "", label: "ไม่มีกลุ่ม", color: "slate", current }]);
    }
    if (groupBy === "tag") {
      const current =
        sectionKey === "__notag__" ? "" : sectionKey && sectionKey.startsWith("tag:") ? sectionKey.slice(4) : "";
      return tags
        .filter((tag) => tag.kanban)
        .map((tag) => ({ kind: "tag", value: tag.id, label: tag.name, color: tag.color, current }))
        .concat([{ kind: "tag", value: "", label: "ไม่มี tag", color: "slate", current }]);
    }
    return [];
  }

  /* Fill the panel for the current screen: the action list, or one of the
     pickers it drills into. The panel itself never moves out of the DOM. */
  function renderCardMenu() {
    const state = cardMenuState;
    if (!state) return;
    const slug = state.slug;
    cardMenu.replaceChildren();
    cardMenu.dataset.slug = slug;
    cardMenu.dataset.view = state.view;
    if (state.view === "group") {
      cardMenu.appendChild(cardMenuHead("ย้ายไปกลุ่ม"));
      const current = groupOf(slug);
      for (const group of groups) {
        cardMenu.appendChild(
          cardMenuRow({
            action: "commit-group",
            value: group.id,
            label: group.name,
            dot: group.color,
            checked: group.id === current,
          }),
        );
      }
      cardMenu.appendChild(
        cardMenuRow({ action: "commit-group", value: "", label: "ไม่มีกลุ่ม", dot: "slate", checked: current === "" }),
      );
      cardMenu.appendChild(cardMenuRow({ action: "new-group", label: "+ กลุ่มใหม่", icon: CARD_MENU_ICON_GROUP }));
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
    if (state.view === "kanban") {
      cardMenu.appendChild(cardMenuHead("ย้ายไปคอลัมน์"));
      for (const option of kanbanColumnOptions(state.section)) {
        if (option.value === option.current) continue;
        cardMenu.appendChild(
          cardMenuRow({
            action: "kanban-move",
            value: option.value,
            label: option.label,
            dot: option.color,
            checked: false,
          }),
        );
      }
      return;
    }
    const currentGroup = groupById(groupOf(slug));
    if (canManageBoardsHere() && groups.length) {
      cardMenu.appendChild(
        cardMenuRow({
          action: "open-group",
          label: "ย้ายไปกลุ่ม",
          icon: CARD_MENU_ICON_GROUP,
          hint: currentGroup ? currentGroup.name : "ไม่มีกลุ่ม",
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
    const columns = currentView() === "kanban" ? kanbanColumnOptions(state.section) : [];
    if (canManageBoardsHere() && columns.some((option) => option.value !== option.current)) {
      cardMenu.appendChild(
        cardMenuRow({
          action: "open-kanban",
          label: "ย้ายไปคอลัมน์",
          icon: CARD_MENU_ICON_COLUMN,
          hint: "คอลัมน์อื่น",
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
      section: card.dataset.section || "",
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

  function closeCardMenu(refocus) {
    const state = cardMenuState;
    if (!state) return;
    cardMenuState = null;
    cardMenu.hidden = true;
    cardMenu.replaceChildren();
    delete cardMenu.dataset.view;
    for (const card of boardsEl.querySelectorAll(".card.menu-open")) card.classList.remove("menu-open");
    const trigger = state.trigger && state.trigger.isConnected ? state.trigger : null;
    if (trigger) trigger.setAttribute("aria-expanded", "false");
    if (refocus && trigger) trigger.focus();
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
    const row = event.target.closest && event.target.closest("[data-action]");
    if (!row || !cardMenuState) return;
    event.preventDefault();
    const state = cardMenuState;
    const action = row.dataset.action;
    if (action === "back") {
      showCardMenuView("root");
      return;
    }
    if (action === "open-group") return showCardMenuView("group");
    if (action === "open-room") return showCardMenuView("room");
    if (action === "open-kanban") return showCardMenuView("kanban");
    if (action === "commit-group") {
      const nextId = row.dataset.value || "";
      closeCardMenu(false);
      if (nextId === groupOf(state.slug)) return;
      commitGroup(state.slug, nextId);
      return;
    }
    if (action === "new-group") {
      const trigger = state.trigger;
      closeCardMenu(false);
      openGroupModal(null, trigger, state.slug);
      return;
    }
    if (action === "move-room") {
      const trigger = state.trigger;
      closeCardMenu(false);
      openMove(state.slug, row.dataset.value, trigger);
      return;
    }
    if (action === "kanban-move") {
      const to = row.dataset.value || "";
      closeCardMenu(false);
      const option = kanbanColumnOptions(state.section).find((entry) => entry.value === to);
      if (option && option.kind === "group") commitGroup(state.slug, to);
      else dropOnTagFrame(state.slug, option ? option.current : "", to);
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
      const group = card.querySelector(".group-menu:not([hidden])");
      if (group) positionFloatingPanel(group, card.querySelector("button.card-group"), { width: 220, maxHeight: 220 });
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
    for (const pick of boardsEl.querySelectorAll(".sect-tag-pick")) {
      const trigger = pick.querySelector(".sect-tag-btn");
      if (!trigger) continue;
      const groupId = trigger.dataset.group;
      const section = trigger.dataset.section || "";
      pick.hidden = !allowed;
      const open = allowed && activePickerState("group", groupId, section);
      trigger.setAttribute("aria-expanded", open ? "true" : "false");
      if (open) activeTrigger = trigger;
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
    const groupTags = new Map();
    for (const group of groups) groupTags.set(group.id, (group.tagDetails || []).map((tag) => ({ ...tag })));
    return { boards, groupTags };
  }

  function restoreTagState(snapshot) {
    boardTags.clear();
    for (const [slug, list] of snapshot.boards) boardTags.set(slug, list.map((tag) => ({ ...tag })));
    for (const group of groups) {
      const list = snapshot.groupTags.get(group.id);
      group.tagDetails = list ? list.map((tag) => ({ ...tag })) : [];
    }
  }

  function applyBoardTagsFromApi(slug, list) {
    if (!Array.isArray(list)) return;
    boardTags.set(
      slug,
      list.map((tag) => ({
        id: tag.id,
        name: tag.name,
        color: COLORS.includes(tag.color) ? tag.color : "slate",
        source: tag.source === "group" ? "group" : "board",
        sourceId: tag.sourceId || null,
      })),
    );
  }

  function applyGroupTagsEverywhere(groupId, list) {
    const group = groupById(groupId);
    const clean = (Array.isArray(list) ? list : []).map((tag) => ({
      id: tag.id,
      name: tag.name,
      color: COLORS.includes(tag.color) ? tag.color : "slate",
      source: "board",
      sourceId: null,
    }));
    if (group) group.tagDetails = clean.map((tag) => ({ ...tag }));
    for (const slug of prototypes.keys()) {
      if (groupOf(slug) !== groupId) continue;
      const own = boardTagsOf(slug).filter((tag) => tag.source !== "group");
      boardTags.set(
        slug,
        own.concat(clean.map((tag) => ({ ...tag, source: "group", sourceId: groupId }))),
      );
    }
  }

  function renderTagViews() {
    syncBarChrome();
    layout();
    applyFilter();
  }

  function tagUrl(scope, tagId) {
    if (scope.kind === "group") {
      const base = "/api/groups/" + encodeURIComponent(scope.id) + "/tags";
      return tagId ? base + "/" + encodeURIComponent(tagId) : base;
    }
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
    const scope = { kind: menu.dataset.kind === "group" ? "group" : "board", id: menu.dataset.id };
    const tag = tagById(box.dataset.tagId);
    if (!tag) return;
    const on = box.checked;
    const snapshot = snapshotTagState();
    const had = scopeHasTag(scope, tag.id);
    if (scope.kind === "group") {
      const current = (groupById(scope.id)?.tagDetails || []).slice();
      const next = on
        ? current.some((entry) => entry.id === tag.id)
          ? current
          : current.concat([{ ...tag }])
        : current.filter((entry) => entry.id !== tag.id);
      applyGroupTagsEverywhere(scope.id, next);
    } else if (on) {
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
        if (scope.kind === "group") applyGroupTagsEverywhere(scope.id, data.tags || []);
        else applyBoardTagsFromApi(scope.id, data.tags || []);
        renderTagViews();
        toast(on ? "ติด tag “" + tag.name + "” แล้ว" : "เอา tag “" + tag.name + "” ออกแล้ว");
      })
      .catch((error) => {
        restoreTagState(snapshot);
        renderTagViews();
        const status = Number(error && error.message) || 0;
        toast(
          status === 409
            ? "tag นี้มาจากกลุ่ม — เปลี่ยนที่กลุ่มเท่านั้น"
            : "บันทึก tag ไม่สำเร็จ — คืนค่าเดิมแล้ว",
          "error",
        );
        if (scope.kind === "group") void had;
      })
      .finally(() => {
        tagBusy = false;
        menu.removeAttribute("aria-busy");
      });
  }

  /* --------------------------------------------------- drag between frames */
  /* A drag carries a board and the frame it started in. By กลุ่ม the frame is
     the target group; by Tag it is the source tag, which is what the swap needs.
     Inherited tags are never draggable: the board does not own the link, so the
     only honest answer is to refuse and point at the group. */
  function clearDropTargets() {
    for (const section of boardsEl.querySelectorAll(".board-section.drop-target, .board-section.drop-refused")) {
      section.classList.remove("drop-target", "drop-refused");
    }
    for (const card of boardsEl.querySelectorAll(".card.dragging")) card.classList.remove("dragging");
  }

  function dragFrame(event) {
    return event.target.closest ? event.target.closest(".board-section") : null;
  }

  function frameTagOf(section) {
    return section && section.dataset.sectionKind === "tag" ? section.dataset.tag || "" : "";
  }

  function canDropOnFrame(section) {
    if (!dragState || !section) return false;
    if (groupBy === "group") {
      if (section.dataset.sectionKind === "tag") return false;
      return (section.dataset.group || "") !== (dragState.frameKey || "");
    }
    if (groupBy === "tag") {
      if (section.dataset.sectionKind !== "tag") return false;
      return (section.dataset.group || "") !== (dragState.frameKey || "");
    }
    return false;
  }

  function dragRefusalText(inherited) {
    if (!inherited) return "ย้าย tag ไม่ได้ — เปลี่ยนที่กลุ่มของกระดานแทน";
    return "tag “" + inherited.name + "” มาจากกลุ่ม " + groupNameOf(inherited.sourceId) + " — เปลี่ยนที่กลุ่มเท่านั้น";
  }

  // A drop from a tag frame whose link belongs to the group can only be
  // refused; the section still highlights, in the refusal colour, so the
  // reason arrives on drop instead of the drag silently doing nothing.
  function dragWouldRefuse() {
    return Boolean(
      dragState && groupBy === "tag" && dragState.tagId && inheritedTagOf(dragState.slug, dragState.tagId),
    );
  }

  /* Move one board between groups. Membership is optimistic; the meta answer
     brings the effective tags, because a new group may add inherited ones. */
  function dropOnGroupFrame(slug, sectionKey) {
    const nextId = sectionKey === NONE_KEY ? "" : sectionKey;
    const before = groupOf(slug);
    if ((before || "") === nextId) return;
    const title = cardTitle(slug);
    if (nextId) membership.set(slug, [nextId]);
    else membership.delete(slug);
    layout();
    applyFilter();
    apiJson("PATCH", "/api/boards/" + encodeURIComponent(slug) + "/meta", { groupId: nextId || null })
      .then(({ ok, status, data }) => {
        if (!ok) throw new Error(String(status));
        if (Array.isArray(data.tagDetails)) applyBoardTagsFromApi(slug, data.tagDetails);
        paintTagChips();
        const group = nextId ? groupById(nextId) : null;
        toast(group ? "ย้าย “" + title + "” ไป " + group.name + " แล้ว" : "ย้าย “" + title + "” ไปไม่มีกลุ่มแล้ว");
      })
      .catch((error) => {
        if (before) membership.set(slug, [before]);
        else membership.delete(slug);
        layout();
        applyFilter();
        const status = Number(error && error.message) || 0;
        toast(status === 404 ? "ไม่พบกลุ่มนี้แล้ว — คืนกระดานที่เดิม" : "ย้ายกลุ่มไม่สำเร็จ — คืนค่าเดิมแล้ว", "error");
      });
  }

  /* Move one tag link for a board. An empty source is the drag that started in
     ไม่มี tag (add), and an empty target means remove. Everything else is a
     swap that leaves the board's other tags alone. */
  function dropOnTagFrame(slug, fromTagId, toTagId) {
    if (fromTagId === toTagId) return;
    const inheritedSource = fromTagId ? inheritedTagOf(slug, fromTagId) : null;
    if (inheritedSource) {
      toast(dragRefusalText(inheritedSource), "error");
      return;
    }
    const tag = toTagId ? tagById(toTagId) : null;
    if (!tag && toTagId) return;
    const snapshot = snapshotTagState();
    if (fromTagId && toTagId) replaceBoardTagLocal(slug, fromTagId, tag);
    else if (toTagId) upsertBoardTagLocal(slug, tag);
    else removeBoardTagLocal(slug, fromTagId);
    layout();
    applyFilter();
    const request = !toTagId
      ? apiJson("DELETE", "/api/boards/" + encodeURIComponent(slug) + "/tags/" + encodeURIComponent(fromTagId))
      : !fromTagId
        ? apiJson("POST", "/api/boards/" + encodeURIComponent(slug) + "/tags", { tagId: toTagId })
        : apiJson("POST", "/api/boards/" + encodeURIComponent(slug) + "/tags/swap", { from: fromTagId, to: toTagId });
    request
      .then(({ ok, status, data }) => {
        if (!ok) throw new Error(String(status));
        if (Array.isArray(data.tags)) applyBoardTagsFromApi(slug, data.tags);
        paintTagChips();
        toast(
          !toTagId
            ? "เอา tag ออกจาก “" + cardTitle(slug) + "” แล้ว"
            : !fromTagId
              ? "ติด tag “" + tag.name + "” แล้ว"
              : "เปลี่ยน tag เป็น “" + tag.name + "” แล้ว",
        );
      })
      .catch((error) => {
        restoreTagState(snapshot);
        layout();
        applyFilter();
        const status = Number(error && error.message) || 0;
        toast(
          status === 409
            ? dragRefusalText(inheritedTagOf(slug, fromTagId))
            : "บันทึก tag ไม่สำเร็จ — คืนค่าเดิมแล้ว",
          "error",
        );
      });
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
    if (!card || !canManageBoardsHere()) return;
    const section = card.closest(".board-section");
    if (!section) return;
    dragState = {
      slug: card.dataset.slug,
      frameKey: section.dataset.group || "",
      tagId: frameTagOf(section),
    };
    card.classList.add("dragging");
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      try { event.dataTransfer.setData("text/plain", dragState.slug); } catch (error) { /* old browsers */ }
    }
  });

  boardsEl.addEventListener("dragover", (event) => {
    if (!dragState || !canManageBoardsHere()) return;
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
      if (dragWouldRefuse()) section.classList.add("drop-refused");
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
    const refused = dragWouldRefuse();
    dragState = null;
    clearDropTargets();
    if (refused) {
      toast(dragRefusalText(inheritedTagOf(state.slug, state.tagId)), "error");
      return;
    }
    if (groupBy === "group") dropOnGroupFrame(state.slug, section.dataset.group || "");
    else if (groupBy === "tag") dropOnTagFrame(state.slug, state.tagId, frameTagOf(section));
  });

  boardsEl.addEventListener("dragend", () => {
    dragState = null;
    clearDropTargets();
  });

  /* The "ย้ายไป…" disclosure is the drop without a pointer drag. It reuses the
     two commit paths, so the optimistic move, the toast and the rollback are
     exactly the ones a drag gets. */
  boardsEl.addEventListener("click", (event) => {
    const item = event.target.closest && event.target.closest(".kanban-move-list button");
    if (!item) return;
    const card = item.closest(".card");
    const details = item.closest(".kanban-move");
    if (details) details.open = false;
    if (!card) return;
    const slug = card.dataset.slug;
    const to = item.dataset.moveTo || "";
    if (item.dataset.moveKind === "group") commitGroup(slug, to);
    else dropOnTagFrame(slug, item.dataset.fromTag || "", to);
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

  /* Choosing a row is the board's whole membership: one PATCH with groupId
     (null for ไม่มีกลุ่ม), the popover closes at once, and the card moves to its
     new section. A failed write puts the membership back and says so. */
  function commitGroup(slug, nextId, message) {
    const before = groupOf(slug);
    const title = cardTitle(slug);
    if (nextId) membership.set(slug, [nextId]);
    else membership.delete(slug);
    hideMenus(false);
    layout();
    applyFilter();
    apiJson("PATCH", "/api/boards/" + encodeURIComponent(slug) + "/meta", { groupId: nextId || null })
      .then(({ ok, status }) => {
        if (!ok) throw new Error(String(status));
        const group = nextId ? groupById(nextId) : null;
        toast(message || (group ? "ตั้งกลุ่มของ “" + title + "” เป็น " + group.name : "ย้าย “" + title + "” ไปไม่มีกลุ่มแล้ว"));
      })
      .catch((error) => {
        // put back what the server still holds, then re-render from it
        if (before) membership.set(slug, [before]);
        else membership.delete(slug);
        layout();
        applyFilter();
        const status = Number(error && error.message) || 0;
        toast(
          status === 404
            ? "ไม่พบกลุ่มหรือกระดานนี้แล้ว — ยังไม่ได้บันทึก"
            : "บันทึกกลุ่มไม่สำเร็จ (เซิร์ฟเวอร์ไม่รับค่า)",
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

  // Cards are laid out into one section per group plus a final "ไม่มีกลุ่ม"
  // section. A board is filed under exactly one group, so it appears in exactly
  // one section (or under __none__). The master nodes stay detached.
  function layout() {
    if (cardMenuState) closeCardMenu(false);
    const slugs = [...prototypes.keys()];
    const kanban = currentView() === "kanban";
    // Kanban always keeps its columns, even the lone "ไม่มีกลุ่ม" one: an empty
    // board is still a place to drop work. The other views keep the flat grid.
    const groupFrames = groupBy === "group" && (groups.length > 0 || kanban);
    const tagFrames = groupBy === "tag" && (tagsLoaded || kanban);
    /* no frames (flat view, no groups, or the groups API is down): keep the
       original flat grid and its id, so the page looks untouched */
    if (!groupFrames && !tagFrames) {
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
    if (groupFrames) {
      const keys = groups.map((group) => group.id).concat([NONE_KEY]);
      const buckets = new Map();
      for (const key of keys) buckets.set(key, []);
      for (const slug of slugs) {
        const own = groupOf(slug);
        // a stale id (the group vanished behind this page's back) reads as none
        if (own && buckets.has(own)) buckets.get(own).push(slug);
        else buckets.get(NONE_KEY).push(slug);
      }
      for (const key of keys) {
        const group = groupById(key);
        const section = document.createElement("section");
        section.className = "board-section";
        section.dataset.group = key;
        section.dataset.sectionKind = "group";
        const label = group ? group.name : "ไม่มีกลุ่ม";
        section.dataset.name = label;
        const head = document.createElement("div");
        head.className = "sect-head";
        head.appendChild(dotFor(group ? group.color : "slate"));
        const name = document.createElement("h2");
        name.className = "sect-name";
        name.textContent = label;
        head.appendChild(name);
        const total = document.createElement("span");
        total.className = "sect-count";
        total.textContent = String(buckets.get(key).length);
        head.appendChild(total);
        if (group) {
          head.appendChild(groupTagHead(group, key));
          const rename = document.createElement("button");
          rename.className = "sect-btn";
          rename.type = "button";
          rename.dataset.act = "group-rename";
          rename.dataset.group = group.id;
          rename.textContent = "แก้ชื่อ";
          rename.setAttribute("aria-label", "แก้ชื่อกลุ่ม " + group.name);
          head.appendChild(rename);
          // a member works with the room's groups but does not delete them
          if (mayDeleteHere()) {
            const del = document.createElement("button");
            del.className = "sect-btn danger";
            del.type = "button";
            del.dataset.act = "group-del";
            del.dataset.group = group.id;
            del.textContent = "ลบ";
            del.setAttribute("aria-label", "ลบกลุ่ม " + group.name);
            head.appendChild(del);
          }
        }
        const toggle = document.createElement("button");
        toggle.className = "sect-toggle";
        toggle.type = "button";
        toggle.dataset.act = "section-toggle";
        toggle.dataset.group = key;
        toggle.setAttribute("aria-expanded", "true");
        toggle.title = "หุบกลุ่มนี้";
        toggle.setAttribute("aria-label", "หุบกลุ่ม " + label);
        toggle.innerHTML = ICONS.chevron;
        head.prepend(toggle);
        section.appendChild(head);
        const gridBox = document.createElement("div");
        gridBox.className = "grid";
        gridBox.id = "grid-" + key;
        toggle.setAttribute("aria-controls", gridBox.id);
        for (const slug of newestFirst(buckets.get(key))) {
          const card = cardCopy(slug, key);
          if (card) gridBox.appendChild(card);
        }
        section.appendChild(gridBox);
        applyCollapsed(section);
        frag.appendChild(section);
      }
    } else {
      /* ดูตาม Tag: one frame per tag the room has, plus ไม่มี tag. A board with
         several effective tags appears in each of those frames on purpose.
         In Kanban only the tags flagged as columns get a frame; a board whose
         tags are all off-column has no column and reads as ไม่มี tag. */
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
      for (const item of sections) {
        const section = document.createElement("section");
        section.className = "board-section";
        section.dataset.group = item.key;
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
        toggle.dataset.group = item.key;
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
    restoreOpenMenu();
    restoreOpenTagPicker();
    restoreOpenRoomPick();
  }

  /* A group header carries the group's own tags and (for people with rights)
     the popover that edits them. The chips are the same shape cards use, so a
     group tag and an inherited chip read as the same object. */
  function groupTagHead(group, sectionKey) {
    const wrap = document.createElement("div");
    wrap.className = "sect-tags";
    const chipBox = document.createElement("div");
    chipBox.className = "tag-chips";
    fillTagChips(chipBox, Array.isArray(group.tagDetails) ? group.tagDetails : [], 0);
    wrap.appendChild(chipBox);
    if (canManageBoardsHere()) {
      const pick = document.createElement("div");
      pick.className = "sect-tag-pick";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "sect-tag-btn";
      btn.dataset.act = "group-tags";
      btn.dataset.group = group.id;
      btn.dataset.section = sectionKey;
      btn.setAttribute("aria-haspopup", "true");
      btn.setAttribute("aria-expanded", "false");
      btn.setAttribute("aria-label", "tag ของกลุ่ม " + group.name);
      btn.textContent = "+ tag";
      pick.appendChild(btn);
      wrap.appendChild(pick);
    }
    return wrap;
  }

  function syncChipScroll() {
    for (const scroll of document.querySelectorAll(".chip-scroll")) {
      scroll.dataset.overflow = scroll.scrollWidth > scroll.clientWidth + 1 ? "1" : "0";
    }
  }

  function renderChips() {
    // zero groups: the bar keeps only the "+ กลุ่มใหม่" chip, so there is no
    // "ทั้งหมด" row to show and nothing to filter by
    if (!groups.length) {
      groupChips.replaceChildren();
      syncChipScroll();
      return;
    }
    const frag = document.createDocumentFragment();
    const all = document.createElement("button");
    all.className = "chip";
    all.dataset.testid = "group-chip";
    all.type = "button";
    all.dataset.group = "all";
    all.setAttribute("aria-pressed", activeGroup === "all" ? "true" : "false");
    all.textContent = "ทั้งหมด ";
    const total = document.createElement("span");
    total.className = "n";
    total.textContent = String(prototypes.size);
    all.appendChild(total);
    frag.appendChild(all);
    for (const group of groups) {
      const chip = document.createElement("button");
      chip.className = "chip";
      chip.dataset.testid = "group-chip";
      chip.type = "button";
      chip.dataset.group = group.id;
      chip.title = group.name;
      chip.setAttribute("aria-pressed", activeGroup === group.id ? "true" : "false");
      chip.appendChild(dotFor(group.color));
      const name = document.createElement("span");
      name.className = "chip-name";
      name.textContent = group.name;
      chip.appendChild(name);
      const n = document.createElement("span");
      const count = countIn(group.id);
      n.className = "n" + (count ? "" : " zero");
      n.textContent = String(count);
      chip.appendChild(n);
      frag.appendChild(chip);
    }
    groupChips.replaceChildren(frag);
    syncChipScroll();
  }

  function effectiveTagCount(tagId) {
    let n = 0;
    for (const slug of prototypes.keys()) if (hasTag(slug, tagId)) n += 1;
    return n;
  }

  function renderTagFilterChips() {
    if (!tags.length) {
      tagbar.hidden = true;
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
     the header (this room), the group and tag chips, the kind filter and the
     cross-room search panel all narrow the same grid through it. */
  function boardMatches(card, needle) {
    const slug = card.dataset.slug;
    const hit = !needle || (searchText.get(slug) || "").includes(needle);
    // chips filter by the board's membership, not by the frame it is drawn
    // in: in tag mode the same board can sit in several frames
    const inChip = activeGroup === "all" || groupOf(slug) === activeGroup;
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
      // a Kanban column stays on screen when empty: it is still a drop target
      section.hidden = currentView() !== "kanban" && visible === 0;
      const total = section.querySelector(".sect-count");
      if (total) total.textContent = String(visible);
    }
    const scoped = Boolean(needle) || activeGroup !== "all" || activeTag !== "all" || activeType !== "all" || Boolean(searchFilter);
    count.textContent = scoped
      ? shown.size + " จาก " + prototypes.size
      : prototypes.size + " กระดาน";
    updateEmpty(shown);
    // the folded bar mirrors the chip row: filter dot, or the group name itself
    syncBarChrome();
    // how many tiles a section is left with decides the spans, so every path
    // that can change what is visible ends here
    syncBento();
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

  /* Which of a hit's three texts the server ranked on: "" for a title, "group"
     or "tag" otherwise, with the offset inside that text. */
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
    for (const group of grouped.values()) {
      parts.push('<div class="search-room">');
      parts.push('<div class="search-room-name"><span>' + escapeHtml(group.name) + '</span><span class="search-room-count">' + group.hits.length + "</span></div>");
      for (const hit of group.hits) {
        const title = hit.title || "ไม่มีชื่อ";
        const match = hitMatch(hit);
        const titleMark = match && match.field === "title" ? markText(title, match.at, match.length) : escapeHtml(title);
        const groupMark = match && match.field === "group" && hit.groupName ? markText(hit.groupName, match.at, match.length) : escapeHtml(hit.groupName || "");
        const tags = Array.isArray(hit.tags) ? hit.tags : [];
        // a tag match only ever ranks on the first tag that answered
        let tagMarked = false;
        const tagHtml = tags.map((tag) => {
          const needle = foldText(hit.q);
          const at = match && match.field === "tag" && !tagMarked && needle ? foldText(tag.name).indexOf(needle) : -1;
          if (at >= 0) tagMarked = true;
          const label = at >= 0 ? markText(tag.name, at, needle.length) : escapeHtml(tag.name);
          return '<span class="search-hit-tag" title="แท็ก' + (tag.source === "group" ? "จากกลุ่ม" : "") + '">' + label + "</span>";
        }).join("");
        const meta = (hit.groupName ? '<span class="search-hit-group" title="กลุ่ม">' + groupMark + "</span>" : "") + tagHtml;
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

  /* -------------------------------------------------- collapsible group bar */
  const BAR_KEY = "boards-bar";
  const headerEl = document.querySelector("header");
  const barToggle = document.getElementById("bar-toggle");
  const barSummary = document.getElementById("bar-summary");
  window.addEventListener("resize", syncChipScroll);
  if (typeof ResizeObserver === "function") {
    const chipObserver = new ResizeObserver(syncChipScroll);
    for (const box of document.querySelectorAll(".chip-scroll")) chipObserver.observe(box);
  }
  const groupWrap = document.getElementById("groupwrap");
  // the pre-paint script parked the saved choice on <html>, which also lets CSS
  // hide the bar before this script runs; from here the flag is the source
  let barFoldedState = document.documentElement.getAttribute("data-bar") === "folded";
  // true once /api/groups has answered: only then is "no groups at all" a fact,
  // so the button is not hidden on a guess while the request is still open
  let groupsSettled = false;
  // true only after a successful answer: an empty list is still a fact (show
  // the first-group affordances), while a failed request knows nothing
  let groupsLoaded = false;

  function syncBarChrome() {
    const folded = barFoldedState;
    document.documentElement.setAttribute("data-bar", folded ? "folded" : "open");
    if (headerEl) headerEl.dataset.bar = folded ? "folded" : "open";
    const hasGroups = groups.length > 0;
    const hasTags = tags.length > 0;
    const hasBarContent = hasGroups || hasTags;
    if (barToggle) {
      if (groupsSettled && tagsSettled) barToggle.hidden = !hasBarContent;
      barToggle.setAttribute("aria-expanded", folded ? "false" : "true");
      barToggle.title = folded ? "ขยายตัวกรอง" : "ย่อตัวกรอง";
      barToggle.setAttribute("aria-label", barToggle.title);
      // a filter that is still on while its chips are hidden needs a hint dot
      const filtering = activeGroup !== "all" || activeTag !== "all";
      if (folded && filtering) barToggle.dataset.filter = "1";
      else delete barToggle.dataset.filter;
    }
    const filteredGroup = activeGroup !== "all" ? groupById(activeGroup) : null;
    const filteredTag = activeTag !== "all" ? tagById(activeTag) : null;
    if (barSummary) {
      const label = barSummary.querySelector(".txt");
      const parts = [];
      if (filteredGroup) parts.push(filteredGroup.name);
      if (filteredTag) parts.push(filteredTag.name);
      if (label) label.textContent = parts.length ? "กรอง: " + parts.join(" · ") : "";
      barSummary.hidden = parts.length === 0;
    }
    // the bar now folds by collapsing its grid row, so it keeps its DOM: only
    // "nothing to filter at all" still removes it. inert keeps the chips out
    // of the tab order and the a11y tree from the first frame of the close.
    groupbar.hidden = !groupsLoaded && !tagsLoaded;
    groupChips.hidden = !hasGroups;
    if (tagbar) tagbar.hidden = !hasTags;
    if (tagManage) tagManage.hidden = !canManageBoardsHere();
    if (kanbanCols) {
      // same gate as the tag manager button: whoever may edit tags may choose
      // which of them are Kanban columns
      kanbanCols.hidden = !(currentView() === "kanban" && groupBy === "tag" && !tagManage.hidden);
    }
    updateGroupByButtons();
    if ((groupsLoaded || tagsLoaded) && !hasBarContent) {
      document.documentElement.setAttribute("data-bar-empty", "1");
    } else {
      document.documentElement.removeAttribute("data-bar-empty");
    }
    if (groupWrap) groupWrap.inert = folded && hasBarContent;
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
    if (next !== "group" && next !== "tag") return;
    groupBy = next;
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

  function setBar(folded, remember) {
    barFoldedState = folded;
    if (remember) {
      try {
        localStorage.setItem(BAR_KEY, folded ? "folded" : "open");
      } catch (err) {
        /* private mode: still folds for this page */
      }
    }
    syncBarChrome();
  }

  if (barToggle) barToggle.addEventListener("click", () => setBar(!barFoldedState, true));
  syncBarChrome();
  // arm the fold transition only after the first paint: a page that boots
  // folded has to be folded on frame one, not animate itself shut on load
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      document.documentElement.setAttribute("data-bar-anim", "1");
    });
  });

  /* ---------------------------------------------------------------- groups */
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

  function groupErrorText(status) {
    if (status === 409) return "มีชื่อกลุ่มนี้อยู่แล้ว";
    if (status === 400) return "ชื่อกลุ่มไม่ถูกต้อง — ต้องไม่ว่างและไม่ยาวเกิน 60 ตัวอักษร";
    if (status === 404) return "ไม่พบกลุ่มนี้แล้ว อาจถูกลบจากที่อื่น";
    return "บันทึกกลุ่มไม่สำเร็จ";
  }

  function normalizeTag(raw) {
    if (!raw || typeof raw.id !== "string" || !raw.id) return null;
    return {
      id: raw.id,
      name: String(raw.name || "").trim() || raw.id,
      color: COLORS.includes(raw.color) ? raw.color : "slate",
      order: Number.isFinite(raw.order) ? raw.order : 0,
      kanban: raw.kanban === true,
      boardCount: Number.isFinite(raw.boardCount) ? raw.boardCount : 0,
      groupCount: Number.isFinite(raw.groupCount) ? raw.groupCount : 0,
    };
  }

  function normalizeGroup(raw) {
    if (!raw || typeof raw.id !== "string" || !raw.id) return null;
    return {
      id: raw.id,
      name: String(raw.name || "").trim() || raw.id,
      color: COLORS.includes(raw.color) ? raw.color : "slate",
      count: Number.isFinite(raw.count) ? raw.count : 0,
      tagDetails: (Array.isArray(raw.tagDetails) ? raw.tagDetails : []).map(normalizeTag).filter(Boolean),
    };
  }

  function loadGroups() {
    return fetch("/api/groups?room=" + encodeURIComponent(currentRoom))
      .then((res) => {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.json();
      })
      .then((data) => {
        if (!data || !Array.isArray(data.groups)) throw new Error("bad /api/groups answer");
        groups = data.groups.map(normalizeGroup).filter(Boolean);
        if (!groupById(activeGroup)) activeGroup = "all";
        groupsLoaded = true;
        groupsSettled = true;
        syncBarChrome();
        layout();
        applyFilter();
        return true;
      })
      .catch((error) => {
        groups = [];
        groupsSettled = true;
        groupsLoaded = false;
        showBanner(GROUPS_DOWN_TEXT);
        console.warn("boot: /api/groups failed", error);
        syncBarChrome();
        return false;
      });
  }

  /* The room's tag vocabulary, with how many boards and groups use each one.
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

  // The catalogue is a static page, so membership comes from the API: prefer the
  // groupId on /api/boards when the server sends one, otherwise ask each board's
  // meta endpoint. Only the first id counts — a board holds one group.
  function idsForBoard(board) {
    const raw = board && Array.isArray(board.groupIds) ? board.groupIds : [];
    const first = raw.find((id) => typeof id === "string" && id);
    if (first) return [first];
    if (board && typeof board.groupId === "string" && board.groupId) return [board.groupId];
    return [];
  }

  function loadMembership(boards) {
    const list = [...prototypes.keys()];
    const hasInline = boards.some(
      (board) =>
        board &&
        (Array.isArray(board.groupIds) ||
          Object.prototype.hasOwnProperty.call(board, "groupId")),
    );
    if (hasInline) {
      for (const board of boards) {
        if (!board || typeof board.id !== "string" || !prototypes.has(board.id)) continue;
        const ids = idsForBoard(board);
        if (ids.length) membership.set(board.id, ids);
        else membership.delete(board.id);
      }
      layout();
      applyFilter();
      return;
    }
    if (typeof fetch !== "function" || list.length === 0) return;
    const jobs = list.map((slug) =>
      fetch("/api/boards/" + encodeURIComponent(slug) + "/meta")
        .then((res) => (res.ok ? res.json() : null))
        .then((meta) => {
          if (!meta) return;
          const ids = idsForBoard(meta);
          if (ids.length) membership.set(slug, ids);
          else membership.delete(slug);
        })
        .catch(() => {}),
    );
    Promise.all(jobs).then(() => {
      layout();
      applyFilter();
    });
  }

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
    const order = ["group", "tag"];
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

  tagManage.addEventListener("click", () => openTagManager(tagManage));
  if (kanbanCols) kanbanCols.addEventListener("click", () => openTagManager(kanbanCols));

  groupChips.addEventListener("click", (event) => {
    const chip = event.target.closest(".chip");
    if (!chip || !groupChips.contains(chip)) return;
    const next = chip.dataset.group;
    activeGroup = next === "all" || groupById(next) ? next : "all";
    for (const other of groupChips.querySelectorAll(".chip")) {
      other.setAttribute("aria-pressed", other.dataset.group === activeGroup ? "true" : "false");
    }
    applyFilter();
  });

  const typeFilter = document.getElementById("type-filter");
  typeFilter.addEventListener("click", (event) => {
    const button = event.target.closest(".type-btn");
    if (!button) return;
    const next = button.dataset.type;
    activeType = next === "excalidraw" || next === "drawdb" ? next : "all";
    for (const other of typeFilter.querySelectorAll(".type-btn")) {
      other.setAttribute("aria-pressed", other.dataset.type === activeType ? "true" : "false");
    }
    applyFilter();
  });

  /* ------------------------------------------------------- group dialogs */
  const groupModal = document.getElementById("group-modal");
  const groupForm = document.getElementById("group-form");
  const groupName = document.getElementById("group-name");
  const groupNote = document.getElementById("group-note");
  const groupSave = document.getElementById("group-save");
  const groupTitle = document.getElementById("group-modal-title");
  const groupSub = document.getElementById("group-modal-sub");
  const groupColors = document.getElementById("group-colors");
  let groupEditId = null;
  let groupBusy = false;
  // set when the dialog was opened from a board's popover: the board joins the
  // group as soon as the server has created it
  let groupAssignSlug = null;

  function pickedColor() {
    const picked = groupColors.querySelector('input[name="group-color"]:checked');
    return picked && COLORS.includes(picked.value) ? picked.value : "violet";
  }

  function setPickedColor(color) {
    const wanted = groupColors.querySelector('input[name="group-color"][value="' + safeId(color) + '"]');
    const first = groupColors.querySelector('input[name="group-color"]');
    if (wanted) wanted.checked = true;
    else if (first) first.checked = true;
  }

  function openGroupModal(group, trigger, assignSlug) {
    if (!groupModal.hidden) return;
    groupEditId = group ? group.id : null;
    groupAssignSlug = group ? null : assignSlug || null;
    groupBusy = false;
    groupTitle.textContent = group ? "แก้ชื่อกลุ่ม" : "กลุ่มใหม่";
    groupSub.textContent = group
      ? "เปลี่ยนชื่อหรือสีของกลุ่มนี้ — กระดานข้างในไม่ถูกย้าย"
      : groupAssignSlug
        ? "ตั้งชื่อกลุ่มแรก — กระดาน “" + cardTitle(groupAssignSlug) + "” จะถูกใส่ในกลุ่มนี้"
        : "ตั้งชื่อกลุ่มเพื่อจัดกระดานในหน้ารวมนี้";
    groupSave.textContent = group ? "บันทึกการแก้ไข" : "สร้างกลุ่ม";
    groupNote.hidden = true;
    groupNote.textContent = "";
    groupName.value = group ? group.name : "";
    setPickedColor(group ? group.color : "violet");
    groupModal.hidden = false;
    groupModal._trigger = trigger || null;
    groupName.focus();
    groupName.select();
    requestAnimationFrame(() => {
      if (document.activeElement !== groupName) {
        groupName.focus();
        groupName.select();
      }
    });
  }

  function closeGroupModal() {
    if (groupBusy) return;
    const trigger = groupModal._trigger;
    groupModal.hidden = true;
    syncModals();
    groupModal._trigger = null;
    groupEditId = null;
    groupAssignSlug = null;
    if (trigger && trigger.isConnected) trigger.focus();
  }

  function showGroupNote(text) {
    groupNote.textContent = text;
    groupNote.hidden = false;
  }

  groupForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (groupBusy) return;
    const name = groupName.value.trim();
    if (!name) {
      showGroupNote("ชื่อกลุ่มต้องไม่ว่าง");
      groupName.focus();
      return;
    }
    const color = pickedColor();
    const editing = groupEditId;
    groupBusy = true;
    groupSave.disabled = true;
    groupSave.textContent = "กำลังบันทึก…";
    groupNote.hidden = true;
    const job = editing
      ? apiJson("PATCH", "/api/groups/" + encodeURIComponent(editing), { name, color })
      : apiJson("POST", "/api/groups", { name, color, roomId: currentRoom });
    job
      .then(({ ok, status, data }) => {
        if (!ok) throw new Error(groupErrorText(status));
        const group = normalizeGroup(data && data.group);
        if (!group) throw new Error("เซิร์ฟเวอร์ตอบกลับไม่ถูกต้อง");
        const assignSlug = groupAssignSlug;
        const firstGroup = !editing && groups.length === 0;
        if (editing) {
          const old = groupById(editing);
          const keep = old ? old.name : editing;
          groups = groups.map((item) => (item.id === group.id ? group : item));
          toast("แก้ชื่อกลุ่มเป็น “" + group.name + "” แล้ว" + (keep === group.name ? "" : ""));
        } else {
          groups = groups.concat([group]);
          // from a board's popover the combined toast comes after the PATCH
          if (!assignSlug) toast("สร้างกลุ่ม “" + group.name + "” แล้ว");
        }
        groupBusy = false;
        groupSave.disabled = false;
        groupSave.textContent = editing ? "บันทึกการแก้ไข" : "สร้างกลุ่ม";
        const trigger = groupModal._trigger;
        groupModal.hidden = true;
        syncModals();
        groupModal._trigger = null;
        groupEditId = null;
        groupAssignSlug = null;
        // the first group turns the flat grid into sections and reveals the
        // chips and the fold toggle; the saved fold is dropped for this page
        // only, so the group that was just created is visible
        if (firstGroup) barFoldedState = false;
        syncBarChrome();
        layout();
        applyFilter();
        if (assignSlug) {
          // the board's one group becomes the new one, replacing what it had
          commitGroup(
            assignSlug,
            group.id,
            "สร้างกลุ่ม “" + group.name + "” แล้ว และใส่ “" + cardTitle(assignSlug) + "” ไว้ในกลุ่มนี้",
          );
        } else if (trigger && trigger.isConnected) {
          trigger.focus();
        }
      })
      .catch((err) => {
        groupBusy = false;
        groupSave.disabled = false;
        groupSave.textContent = editing ? "บันทึกการแก้ไข" : "สร้างกลุ่ม";
        showGroupNote(err && err.message ? err.message : "บันทึกกลุ่มไม่สำเร็จ");
        groupName.focus();
      });
  });

  document.getElementById("group-cancel").addEventListener("click", closeGroupModal);
  groupModal.addEventListener("pointerdown", (event) => {
    if (event.target === groupModal) closeGroupModal();
  });

  /* ------------------------------------------------------ delete a group */
  const gdelModal = document.getElementById("group-del-modal");
  const gdelDetail = document.getElementById("group-del-detail");
  const gdelConfirm = document.getElementById("group-del-confirm");
  let gdelGroup = null;
  let gdelBusy = false;

  function openGroupDelete(group, trigger) {
    if (!gdelModal.hidden) return;
    gdelGroup = group;
    gdelBusy = false;
    const n = countIn(group.id);
    gdelDetail.textContent =
      "ลบกลุ่ม “" + group.name + "” — กระดาน " + n + " ใบจะย้ายไปอยู่ที่ “ไม่มีกลุ่ม” และไม่ถูกลบ";
    gdelConfirm.disabled = false;
    gdelConfirm.textContent = "ลบกลุ่ม";
    gdelModal.hidden = false;
    gdelModal._trigger = trigger || null;
    gdelConfirm.focus();
  }

  function closeGroupDelete() {
    if (gdelBusy) return;
    const trigger = gdelModal._trigger;
    gdelModal.hidden = true;
    syncModals();
    gdelModal._trigger = null;
    gdelGroup = null;
    if (trigger && trigger.isConnected) trigger.focus();
  }

  gdelConfirm.addEventListener("click", () => {
    if (gdelBusy || !gdelGroup) return;
    const group = gdelGroup;
    const local = countIn(group.id);
    gdelBusy = true;
    gdelConfirm.disabled = true;
    gdelConfirm.textContent = "กำลังลบ…";
    apiJson("DELETE", "/api/groups/" + encodeURIComponent(group.id))
      .then(({ ok, status, data }) => {
        if (!ok) {
          throw new Error(status === 403 ? "เฉพาะเจ้าของห้องที่ลบกลุ่มได้" : groupErrorText(status));
        }
        const moved = data && Number.isFinite(data.moved) ? data.moved : local;
        groups = groups.filter((item) => item.id !== group.id);
        let toNone = 0;
        for (const [slug, ids] of [...membership.entries()]) {
          const next = (Array.isArray(ids) ? ids : []).filter((id) => id !== group.id);
          if (next.length) membership.set(slug, next);
          else {
            membership.delete(slug);
            toNone += 1;
          }
        }
        if (activeGroup === group.id) activeGroup = "all";
        gdelBusy = false;
        gdelConfirm.disabled = false;
        gdelConfirm.textContent = "ลบกลุ่ม";
        const trigger = gdelModal._trigger;
        gdelModal.hidden = true;
        syncModals();
        gdelModal._trigger = null;
        gdelGroup = null;
        layout();
        applyFilter();
        // one group per board: every member of the deleted group lands under
        // ไม่มีกลุ่ม, so there is no "still in another group" to report
        const away = toNone || moved;
        toast(
          "ลบกลุ่ม “" + group.name + "” แล้ว · " +
            (away ? "ย้าย " + away + " ใบไปไม่มีกลุ่ม" : "ไม่มีกระดานถูกย้าย"),
        );
        if (trigger && trigger.isConnected) trigger.focus();
      })
      .catch((err) => {
        gdelBusy = false;
        gdelConfirm.disabled = false;
        gdelConfirm.textContent = "ลบกลุ่ม";
        toast(err && err.message ? err.message : "ลบกลุ่มไม่สำเร็จ", "error");
      });
  });

  document.getElementById("group-del-cancel").addEventListener("click", closeGroupDelete);
  gdelModal.addEventListener("pointerdown", (event) => {
    if (event.target === gdelModal) closeGroupDelete();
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
    if (!groupModal.hidden && !groupBusy) closeGroupModal();
    if (!gdelModal.hidden && !gdelBusy) closeGroupDelete();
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
        membership.delete(id);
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
    const groupTagTrigger = target.closest && target.closest(".sect-tag-btn");
    if (groupTagTrigger) {
      event.preventDefault();
      if (!canManageBoardsHere() || !tagsLoaded) return;
      const groupId = groupTagTrigger.dataset.group || "";
      const section = groupTagTrigger.dataset.section || "";
      if (activePickerState("group", groupId, section)) hideTagMenus(true);
      else openTagPickerFor("group", groupId, section, true, groupTagTrigger);
      return;
    }
    // a picker owns all of its clicks: the checkboxes write through change, and
    // letting a click fall through would close the menu on its first use
    if (target.closest && target.closest(".tag-menu")) return;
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
    if (sect && sect.dataset.act) {
      const group = groupById(sect.dataset.group);
      if (!group) return;
      event.preventDefault();
      if (sect.dataset.act === "group-rename") openGroupModal(group, sect);
      else if (sect.dataset.act === "group-del") openGroupDelete(group, sect);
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

  // the radio group is the single-choice list, so the write happens on the
  // click that picks a row (a radio's change never fires for the current row)
  boardsEl.addEventListener("keydown", (event) => {
    if (!openMenu) return;
    const box = event.target;
    if (!box || box.type !== "radio" || !box.closest(".group-menu")) return;
    // Space is the native radio activation (it arrives as a click below)
    if (event.key === "Enter") {
      event.preventDefault();
      const card = box.closest(".card");
      if (!card) return;
      const nextId = box.value || "";
      if (nextId === groupOf(card.dataset.slug)) hideMenus(true);
      else commitGroup(card.dataset.slug, nextId);
    }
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
      (event.target.closest("#card-menu") || event.target.closest("button.card-menu-btn"));
    if (cardMenuState && !insideCardMenu) closeCardMenu(false);
  });

  groupNew.addEventListener("click", () => openGroupModal(null, groupNew));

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
    tagNote.hidden = true;
    tagNote.textContent = "";
    tagNameInput.value = "";
    tagModal.hidden = false;
    tagModal._trigger = trigger || null;
    renderTagManager();
    loadTags().then(() => {
      if (!tagModal.hidden) renderTagManager();
    });
    tagNameInput.focus();
  }

  function closeTagManager() {
    if (tagManagerBusy) return;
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
      const groupsUsed = Math.max(Number(tag.groupCount) || 0, usage.groups);
      const count = document.createElement("span");
      count.className = "tag-row-count";
      count.textContent = boards + " กระดาน · " + groupsUsed + " กลุ่ม";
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
      .catch(() => showTagNote("จัดลำดับ tag ไม่สำเร็จ"))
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
      "ใช้กับ " + usage.boards + " กระดาน และ " + usage.groups + " กลุ่ม — การลบจะเอา tag นี้ออกจากทุกที่";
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
          "ใช้กับ " +
          (fresh.boardCount || 0) +
          " กระดาน และ " +
          (fresh.groupCount || 0) +
          " กลุ่ม — การลบจะเอา tag นี้ออกจากทุกที่";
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
        for (const group of groups) {
          if (!Array.isArray(group.tagDetails)) continue;
          group.tagDetails = group.tagDetails.filter((entry) => entry.id !== tag.id);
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
  syncModals();

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    // a dialog is modal, so it is what Escape must close first, even if a card
    // menu was left open underneath the scrim
    // a page the build wrote for a deployment without rooms has no dialogs:
    // Escape must still close the card menus it does have
    if (roomModal && !roomModal.hidden) closeRoomModal();
    else if (moveModal && !moveModal.hidden) closeMove();
    else if (!typeModal.hidden) closeTypeModal();
    else if (!groupModal.hidden) closeGroupModal();
    else if (!gdelModal.hidden) closeGroupDelete();
    else if (!renameModal.hidden) closeRename();
    else if (!modal.hidden) closeDelete();
    else if (tagDelModal && !tagDelModal.hidden) closeTagDelete();
    else if (tagModal && !tagModal.hidden) closeTagManager();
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
            membership.delete(slug);
            removed += 1;
          }
        }
        // Renames in the editor only write the sidecar, so the static card keeps
        // the name it was built with. Refresh it here instead of keeping two
        // names for the same board until someone rebuilds the catalogue.
        const byId = new Map(boards.map((board) => [board.id, board]));
        for (const slug of [...prototypes.keys()]) {
          const board = byId.get(slug);
          if (!board) continue;
          updateCardTitle(slug, board.title || board.id, board.subtitle || "");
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
          card.dataset.group = "";
          card.dataset.groups = "";
          card.dataset.search = (board.id + " " + (board.title || "") + " " + type).toLowerCase();
          card.innerHTML =
            shot +
            '<div class="body"><div class="card-head"><h2><a class="title-link" href="' + href + '"></a></h2>' + badge + '</div><p class="meta"></p>' +
            (canWriteHere
              ? '<div class="picks"><div class="group-pick" hidden><button type="button" class="card-group" aria-haspopup="true" aria-expanded="false">' +
                '<span class="lbl">ไม่มีกลุ่ม</span><span class="chev">' + ICONS.chevron + '</span></button>' +
                '<div class="group-menu" hidden></div></div>' +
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
          added += 1;
        }
        if (added || removed) {
          layout();
          applyFilter();
        }
        // a short answer cannot describe the boards it omits, so keep the
        // membership the builder wrote instead of asking each board's meta
        if (!stale) loadMembership(boards);
      })
      .catch((error) => {
        showBanner(SERVER_DOWN_TEXT);
        console.warn("boot: /api/boards failed", error);
      });
  }

  // start from the group hints the builder wrote, then let the API correct them
  for (const card of cards()) {
    registerCard(card);
    const hints = (card.dataset.groups || "").split(/\s+/).filter(Boolean);
    if (hints.length) membership.set(card.dataset.slug, hints.slice(0, 1));
    else if (card.dataset.group) membership.set(card.dataset.slug, [card.dataset.group]);
  }
  hydrateBoardTagsFromDom(boardsEl);
  layout();
  applyFilter();
  syncSidebar();
  bootBoards();
  loadGroups();
  loadTags();

</script>
</body>
</html>
`;
}
