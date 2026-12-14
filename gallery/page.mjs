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
// The palette is shared: a dot means the same thing in both places.
const ROOM_COLORS = ["violet", "blue", "teal", "amber", "rose", "slate"];

// JSON that is safe inside <script>: a board title must not be able to close
// the tag or start a comment.
// The same six names as the room palette: a tag, a status chip and a room dot
// then mean the same colour in both places, in light and dark.
const TAG_COLOR_NAMES = ["violet", "blue", "teal", "amber", "rose", "slate"];

function tagColorOf(value) {
  return TAG_COLOR_NAMES.includes(value) ? value : "slate";
}

// One tag on a card: its colour is the background.
function tagChipMarkup(tag) {
  const color = tagColorOf(tag && tag.color);
  const name = String((tag && tag.name) || "");
  return `<span class="tag-chip" data-tag-id="${escapeHtml(tag.id)}" data-name="${escapeHtml(
    name,
  )}" data-color="${color}" title="${escapeHtml(name)}"><span class="tag-name">${escapeHtml(name)}</span></span>`;
}

function tagChipsMarkup(details, { slug = "", limit = 3 } = {}) {
  const list = (Array.isArray(details) ? details : []).filter(
    (tag) => tag && typeof tag.id === "string" && tag.id && typeof tag.name === "string" && tag.name,
  );
  const shown = limit > 0 ? list.slice(0, limit) : list;
  const rest = list.length - shown.length;
  return `<div class="tag-chips" data-slug="${escapeHtml(slug)}">${shown
    .map((tag) => tagChipMarkup(tag))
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

// The board's one status, drawn as a chip above its tags. Every board has one,
// so a missing status is a row that has not loaded yet — not a state to name.
// A reader gets the plain chip; a writer gets the same pill as the button that
// opens the picker, so the control looks the same before and after the first
// paint of the catalogue.
function statusChipMarkup(status, { button = false } = {}) {
  const tag = button ? "button" : "span";
  const picker = button ? ' type="button" aria-haspopup="true" aria-expanded="false" title="เปลี่ยนสถานะ"' : "";
  if (!status || typeof status.id !== "string" || !status.id) {
    return `<${tag} class="status-chip none as-button" data-status-id="" hidden${picker}></${tag}>`;
  }
  const color = tagColorOf(status.color);
  const name = String(status.name || "");
  const title = button ? "เปลี่ยนสถานะ" : escapeHtml(name);
  return `<${tag} class="status-chip as-button" data-status-id="${escapeHtml(status.id)}" data-name="${escapeHtml(
    name,
  )}" data-color="${color}" title="${title}"${picker}><span class="status-dot" aria-hidden="true"></span><span class="status-name">${escapeHtml(
    name,
  )}</span></${tag}>`;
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
  /* The room's tag vocabulary, optional: the build renders without a
     catalogue, and a deployment without tags simply has none. */
  const tagList = (Array.isArray(catalogue && catalogue.tags) ? catalogue.tags : [])
    .filter((tag) => tag && typeof tag.id === "string" && tag.id && typeof tag.name === "string" && tag.name)
    .map((tag) => ({
      id: tag.id,
      name: String(tag.name),
      color: tagColorOf(tag.color),
      order: Number.isFinite(tag.order) ? tag.order : 0,
      boardCount: Number(tag.boardCount) || 0,
    }));
  /* The room's statuses, in their own order: at most one per board. The
     build renders without a catalogue, so an empty list is normal. */
  const statusList = (Array.isArray(catalogue && catalogue.statuses) ? catalogue.statuses : [])
    .filter((status) => status && typeof status.id === "string" && status.id && typeof status.name === "string" && status.name)
    .map((status) => ({
      id: status.id,
      name: String(status.name),
      color: tagColorOf(status.color),
      order: Number.isFinite(status.order) ? status.order : 0,
      boardCount: Number(status.boardCount) || 0,
    }))
    .sort((a, b) => a.order - b.order);
  // AUTH_MODE=none has one identity and no member list: the dialog says so
  // instead of pretending it can manage people
  const noneMode = Boolean(catalogue && catalogue.noneMode);
  const canManageRoom = Boolean(catalogue && catalogue.canManage);
  // Tagging is working in a room, so any member may do it; deleting a tag is
  // the owner's call (the server answers 403 otherwise).
  const canEditTags = Boolean(catalogue && catalogue.canEditTags) || roomList.length === 0;
  // A room's statuses are its own workflow steps: the same people who tag
  // boards keep them. A reopen may revoke this right, and the card chips build
  // their menus from this copy, so it is re-read on every open.

  let canEditStatuses = Boolean(catalogue && catalogue.canEditStatuses) || roomList.length === 0;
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
  // Working in a room is membership; deleting a board from under everybody in
  // the room is the owner's call (the API answers 403 to a member), so
  // a member's card never offers the button. No rooms at all is the pre-rooms
  // deployment, where there is no role to ask.
  const mayDeleteBoards = !showRooms || canManageRoom;
  // a viewer reads the room: no new board, no rename, no move, no status or
  // tag editing. The server refuses these too, so this only keeps the page honest.
  const canWriteHere = !showRooms || Boolean(catalogue && catalogue.canWrite);
  /* Membership is decided on the server; for the first paint the same
     catalogue answers whether the pill already looks like a control. */
  const paintedCanWrite = () => canWriteHere;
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
    <p class="modal-hint">สถานะของกระดานนี้จะเปลี่ยนเป็นสถานะเริ่มต้นของห้องปลายทาง เพราะสถานะเป็นของแต่ละห้อง</p>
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
      // data-status is only the first-paint hint from meta.json; the API's
      // answer wins once it arrives (see loadStatuses below).
      const statusHint = entry.statusId ? String(entry.statusId) : "";
      // data-weight only drives the bento spans; every other view ignores it.
      // data-elements is what the packer ranks a section's tiles by, so the big
      // tile goes to the busiest board in that section rather than to a board
      // that happens to clear a fixed threshold.
      return `      <article class="card" data-testid="board-card" data-slug="${escapeHtml(entry.slug)}" data-can-delete="${mayDeleteBoards ? "1" : ""}" data-type="${type}" data-weight="${escapeHtml(
        entry.weight || "small",
      )}" data-elements="${escapeHtml(String(entry.elements ?? 0))}" data-updated="${escapeHtml(
        String(Date.parse(entry.updated) || Number(entry.updated) || 0),
      )}" data-status="${escapeHtml(statusHint)}" data-status-name="${escapeHtml(
        statusHint ? (statusList.find((status) => status.id === statusHint)?.name || "") : "",
      )}" data-search="${escapeHtml(
        `${entry.title} ${entry.subtitle} ${entry.slug} ${type === "drawdb" ? "drawdb" : "excalidraw"}`.toLowerCase(),
      )}">
        <a class="shot" href="${href}" aria-label="เปิด ${escapeHtml(entry.title)}">${preview}</a>
        <div class="body">
          <div class="card-head"><h2><a class="title-link" href="${href}">${escapeHtml(entry.title)}</a></h2><span class="type-badge" data-type="${type}" title="${type === "drawdb" ? "แผนภาพฐานข้อมูล" : "กระดาน Excalidraw"}">${type === "drawdb" ? "drawDB" : "Excalidraw"}</span></div>
          ${entry.subtitle ? `<p class="sub">${escapeHtml(entry.subtitle)}</p>` : ""}
          <p class="meta" title="${escapeHtml(metaTooltip(entry))}">${escapeHtml(bits.join(" · "))}</p>
          <div class="body-meta-row"><div class="status-row" data-slug="${escapeHtml(entry.slug)}"${statusHint ? ` data-status-id="${escapeHtml(statusHint)}"` : ""}>${statusChipMarkup(
            statusHint ? { id: statusHint, ...(statusList.find((status) => status.id === statusHint) || {}) } : null,
            { button: paintedCanWrite() },
          )}</div></div>
          ${tagChipsMarkup(entry.tagDetails, { slug: entry.slug, limit: 3 })}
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

  // The filter bar always ships open, and the toggle beside the room title is
  // the only way to fold it: whatever a fold remembered from before does not
  // hide the bar without a control to bring it back.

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
    /* status dots are muted label colours (data, like chart series), so the one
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
  input[type="search"], button.card-status {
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
  /* --- the view bar: second header row, filter chips, section headings --- */
  /* One aligned grid: a fixed label column and a content column, so ดูตาม,
     สถานะ and Tag all start on the same x. Rows are 8px apart; the chips are one
     scrolling line instead of a wrapping block. */
  #filterbar {
    display: grid; grid-template-columns: 64px minmax(0, 1fr);
    align-items: center; gap: 8px 10px;
    margin: 0; padding: 10px 22px 2px; border-top: 1px solid var(--line);
  }
  #filterbar[hidden] { display: none; }

  /* Every row is display:contents, so its label and content are placed by the
     bar's own two-column grid and stay on one line. A row must not become a
     grid item itself: it would land in the label column and stack its chips. */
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
  #filterbar .spacer { flex: 1 1 auto; min-width: 0; }
  /* the segmented ดูตาม control: 28px high, flat, one subtle selected fill */
  .viewby {
    display: inline-flex; align-items: center; gap: 1px; padding: 1px; flex: none;
    border: 1px solid var(--line); border-radius: 7px; background: var(--surface-2);
  }
  .viewby-btn {
    font: inherit; font-size: 11.5px; height: 26px; padding: 0 10px; cursor: pointer;
    border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--muted);
    white-space: nowrap;
  }
  .viewby-btn:hover { color: var(--ink); background: var(--surface-hover); }
  .viewby-btn[aria-checked="true"] {
    background: var(--surface); color: var(--accent-text); font-weight: 600;
    border-color: var(--line); box-shadow: 0 1px 1px rgb(0 0 0 / 4%);
  }
  .viewby-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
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
  .tag-manage[hidden], #tag-manage[hidden], #status-manage[hidden] { display: none; }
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
  /* tag-mode frames reuse the status section shell; their heading is a tag */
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
  /* Frame หุบ/กางได้: ลูกศรหมุน 90° แล้วกริดของเฟรมนั้นซ่อน แต่หัวข้อยังอยู่ */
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
  /* การค้นหาต้องโชว์ของที่เจอเสมอ แม้เฟรมนั้นจะถูกหุบไว้ */
  #sections.searching .board-section[data-collapsed="1"] .grid { display: grid; }
  .sect-btn {
    font: inherit; font-size: 11px; padding: 3px 8px; cursor: pointer; border-radius: var(--radius);
    border: 1px solid var(--line-strong); background: var(--surface); color: var(--muted);
  }
  .sect-btn:hover { color: var(--ink); border-color: var(--line-strong); background: var(--surface-hover); }
  .sect-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .sect-btn.danger:hover { color: var(--danger); border-color: var(--danger); background: var(--danger-bg-hover); }
  /* --- the board's status -------------------------------------------------
     The card carries one chip, and — where the reader may write — the same
     chip is the trigger of a single-choice menu: a board has one status or
     none, so the list is a radio group. The menu is fixed-positioned like the
     tag picker, so a 393px screen never pushes it sideways. */
  /* one row per card: the plain chip (always) and, for writers in the status
     view, the chip that is the status picker */
  .status-row { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin: 7px 0 0; min-width: 0; }
  .status-row[hidden] { display: none; }
  .status-pick { position: relative; display: inline-flex; min-width: 0; }
  .status-pick[hidden] { display: none; }
  .status-chip {
    --status: var(--g-slate);
    display: inline-flex; align-items: center; gap: 5px; min-width: 0; max-width: 100%;
    padding: 1px 8px; border-radius: 999px; font-size: 10.5px; line-height: 1.6;
    color: var(--ink);
    border: 1px solid color-mix(in srgb, var(--status) 42%, var(--line));
    background: color-mix(in srgb, var(--status) 15%, transparent);
  }
  .status-chip .status-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .status-chip .status-dot {
    width: 6px; height: 6px; border-radius: 50%; flex: none; background: var(--status);
  }
  .status-chip[data-color="violet"] { --status: var(--g-violet); }
  .status-chip[data-color="blue"] { --status: var(--g-blue); }
  .status-chip[data-color="teal"] { --status: var(--g-teal); }
  .status-chip[data-color="amber"] { --status: var(--g-amber); }
  .status-chip[data-color="rose"] { --status: var(--g-rose); }
  .status-chip[data-color="slate"] { --status: var(--g-slate); }
  .status-chip.none {
    --status: var(--g-slate);
    background: transparent; border-style: dashed; color: var(--muted);
  }
  /* The picker's chip is the same pill: a button in the status view, a plain
     span in the Tag view, where nothing on a card is clickable to move it. */
  .status-pick > .status-chip { margin: 0; }
  /* The card's own pill is the button: it hovers and opens like any other
     control, and reads as open while its menu is up. A reader's span does
     neither, because it is not a control. */
  .status-chip.as-button {
    font: inherit; font-size: 10.5px; cursor: pointer; text-align: left;
  }
  /* the button resets the family, not the size: keep the pill's line */
  .status-chip.as-button .status-dot { width: 6px; height: 6px; }
  .status-chip.as-button:hover { border-color: var(--accent); }
  .status-chip.as-button:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .status-chip.as-button[aria-expanded="true"] { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-soft); }
  .card.menu-open .status-chip.as-button { border-color: var(--accent); }
  button.card-status {
    font: inherit; font-size: 10.5px; padding: 1px 7px 1px 8px; cursor: pointer;
    max-width: 100%; min-width: 0;
  }
  button.card-status .lbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  button.card-status .chev { display: inline-flex; flex: none; transition: transform .14s ease; color: var(--muted); }
  button.card-status:hover { border-color: var(--accent); }
  button.card-status:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  button.card-status[aria-expanded="true"] { border-color: var(--accent); }
  button.card-status[aria-expanded="true"] .chev { transform: rotate(180deg); }
  .status-menu {
    position: fixed; z-index: 88; display: flex; flex-direction: column; gap: 1px;
    margin: 0; padding: 4px;
    border: 1px solid var(--line-strong); border-radius: var(--radius);
    background: var(--surface); box-shadow: var(--shadow-pop);
    max-height: 190px; overflow: auto; overscroll-behavior: contain;
  }
  .status-menu[hidden] { display: none; }
  .status-menu label {
    display: flex; align-items: center; gap: 7px; padding: 4px 6px; border-radius: 6px;
    font-size: 11.5px; color: var(--ink); cursor: pointer;
  }
  .status-menu label:hover { background: var(--surface-hover); }
  .status-menu input[type="radio"] {
    width: 13px; height: 13px; margin: 0; flex: none; accent-color: var(--accent); cursor: pointer;
  }
  .status-menu input[type="radio"]:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .status-menu label[data-current="1"] { background: var(--accent-soft); color: var(--accent-text); }
  /* --- ห้อง ---------------------------------------------------------------
     The switcher sits in the header and the per-card status menu under the
     status chip. Both are popovers in the card/header flow, never fixed-position
     menus, so a 393px screen cannot push them sideways. */
  /* the room rail beside the boards: one link per room, the active one filled
     with the accent wash; on a phone the same rail slides in as a drawer */
  .shell { display: flex; align-items: stretch; min-height: 100vh; }
  /* the column gutter: the board grid and the footer both read it, so the
     timestamp starts on the same line as the first card at every width */
  .main { flex: 1; min-width: 0; display: flex; flex-direction: column; --gutter: 22px; }
  .side {
    flex: none; width: 240px; padding: 14px 12px 18px;
    position: sticky; top: 0; align-self: flex-start;
    height: 100vh; height: 100dvh; max-height: 100dvh;
    overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain;
    background: var(--surface); border-right: 1px solid var(--line);
  }
  /* only a reader folding the rail animates its width; a viewport that crosses
     the drawer breakpoint snaps, so a screenshot or a resize cannot catch the
     rail between 240px and the drawer's 264px */
  html[data-side-anim="1"] .side { transition: width .18s ease, padding .18s ease; }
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
  .picks .status-pick, .picks .room-pick { margin-top: 0; }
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
  /* ---------------------------------------------------- collapsible view bar - */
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
     the bar instead of snapping. .bar-clip keeps the chips from spilling out
     of a zero-height row. */
  .bar-wrap { display: grid; grid-template-rows: 1fr; min-height: 0; }
  .bar-clip { min-height: 0; overflow: hidden; }
  html[data-bar="folded"] .bar-wrap,
  header[data-bar="folded"] .bar-wrap { grid-template-rows: 0fr; }
  /* a folded bar takes no space, no clicks and no Tab stops; the visibility
     flip is delayed to the end of the close (see below) so the fade is seen */
  html[data-bar="folded"] #filterbar,
  header[data-bar="folded"] #filterbar { opacity: 0; visibility: hidden; pointer-events: none; }
  /* a :focus-visible rule on a chip or a button outranks the 0,1,0 rule above,
     so the buttons are named again: a folded bar is out of reach in the gap
     between the paint and the inert flag */
  html[data-bar-empty="1"] #filterbar { pointer-events: auto; }
  html[data-bar="folded"] #filterbar button,
  header[data-bar="folded"] #filterbar button { visibility: hidden; }
  /* ยังไม่มี tag: the bar holds the only way to create the first tag, so a
     saved fold must not hide it. The preference stays untouched and folds the
     bar again as soon as the first tag exists. */
  html[data-bar-empty="1"] .bar-wrap,
  header[data-bar-empty="1"] .bar-wrap { grid-template-rows: 1fr; }
  html[data-bar-empty="1"] #filterbar,
  header[data-bar-empty="1"] #filterbar { opacity: 1; visibility: visible; }
  /* transitions arrive only after the first paint (html[data-bar-anim]), so a
     page that boots folded paints folded instead of animating itself shut */
  html[data-bar-anim="1"] .bar-wrap { transition: grid-template-rows .24s ease-out; }
  html[data-bar-anim="1"] #filterbar {
    transition: opacity .24s ease-out, visibility 0s linear 0s;
  }
  html[data-bar-anim="1"][data-bar="folded"] .bar-wrap { transition-timing-function: ease-in; }
  html[data-bar-anim="1"][data-bar="folded"] #filterbar {
    transition: opacity .24s ease-in, visibility 0s linear .24s;
  }
  @media (prefers-reduced-motion: reduce) {
    .side, html[data-side="collapsed"] .side { transition: none; }
    html[data-bar-anim="1"] .bar-wrap,
    html[data-bar-anim="1"] #filterbar,
    html[data-bar-anim="1"][data-bar="folded"] .bar-wrap,
    html[data-bar-anim="1"][data-bar="folded"] #filterbar,
    .bar-toggle .chev { transition: none; }
  }
  /* still filtering by a status or tag while the bar is folded: a dot says so */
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
     sit on a flat surface strip at its foot, with controls floating in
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
  body[data-view="bento"] .card .status-pick { position: relative; margin: 0; min-width: 0; max-width: none; }
  body[data-view="bento"] .card .room-pick { max-width: none; }
  body[data-view="bento"] .room-pick-menu {
    position: absolute; right: 0; left: auto; top: calc(100% + 6px); width: 172px;
    margin-top: 0; z-index: 8; box-shadow: var(--shadow-pop);
  }
  body[data-view="bento"] button.card-status,
  body[data-view="bento"] button.card-room {
    /* the chip floats over the picture, so it needs a solid backing of its own */
    width: auto; max-width: 100%; padding: 3px 7px; font-size: 10.5px; border-radius: var(--radius);
    background: var(--surface); border-color: var(--line-strong);
  }
  body[data-view="bento"] button.card-status .chev { display: none; }
    position: absolute; right: 0; left: auto; top: calc(100% + 6px); width: 172px;
    margin-top: 0; z-index: 8; box-shadow: var(--shadow-pop);
  }
  /* the open menu hangs past the tile, so that tile has to sit above its neighbours */
  body[data-view="bento"] .card:has(button.card-status[aria-expanded="true"]),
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
    flex-direction: row; align-items: stretch; gap: 12px;
    overflow-x: auto; overflow-y: hidden;
    padding: 2px 2px 12px;
    scrollbar-width: thin;
    overscroll-behavior-x: contain;
  }
  /* A Kanban header is dot + name + count; rename/delete chrome belongs to the
     card layout, where there is room for it. */
  body[data-view="kanban"] .board-section .sect-tags,
  body[data-view="kanban"] .board-section .sect-btn { display: none; }
  /* A column keeps its width and never shrinks to fill the strip: with three
     statuses the strip fits, with more it scrolls, and a drag to an off-screen
     column auto-scrolls toward it. The phone layout below restores the 85vw
     column, and a min-width floor would beat that percentage, so the width
     lives in one base rule and the phone rule resets it. */
  body[data-view="kanban"] .board-section {
    flex: 0 0 280px;
    /* every column reaches the bottom of the viewport (or the scroll area,
       when that is taller) so its empty lower half is still a drop zone. The
       header above changes height with its filter rows and the fold, so
       boot.js measures the free space into --kanban-fill; the fallback keeps
       the first paint close before that number exists. */
    height: max(360px, var(--kanban-fill, calc(100dvh - 190px)));
    max-height: none;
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
      /* the base rule's flex shorthand would otherwise pin the width back to 280px */
      flex: 0 0 85vw; width: 85vw; min-width: 0;
      height: max(340px, var(--kanban-fill, calc(100dvh - 235px)));
      scroll-snap-align: start;
    }
  }
  /* On a phone only the bars that change what you see stay pinned: title,
     layout controls and search. The filter chips scroll away with the page, so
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
    /* the page behind the open drawer stays put, so the rail's own scroll is
       the only one; closing restores the reader's place */
    body[data-drawer="open"] { overflow: hidden; }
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
  .search-hit-status, .search-hit-tag { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .search-hit-status::before { content: "·"; margin-right: 5px; color: var(--line-strong); }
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
    #filterbar {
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
    body[data-view="bento"] .room-pick-menu {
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
  .status-del-picker { display: block; margin: 12px 0 5px; font-size: 12px; font-weight: 600; color: var(--ink); }
  .status-del-target {
    width: 100%; height: 32px; padding: 0 8px; font: inherit; font-size: 12.5px;
    color: var(--ink); background: var(--surface); border: 1px solid var(--line-strong);
    border-radius: var(--radius); cursor: pointer;
  }
  .status-del-target:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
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
  /* the status manager labels its edit/save/cancel controls in words, so those
     buttons take their text width instead of the tag manager's 26px icon box */
  .tag-row button.tag-row-edit,
  .tag-row button.tag-row-save,
  .tag-row button.tag-row-cancel {
    width: auto; min-width: 26px; padding: 0 7px; white-space: nowrap;
  }
  .status-list { display: flex; flex-direction: column; gap: 6px; margin: 2px 0 14px; max-height: 42vh; overflow: auto; }
  /* this hint explains the room's status model; it reads as a paragraph, not as
     a right-aligned footnote, and wraps inside the dialog on a phone */
  #status-modal .modal-hint {
    margin: 4px 0 12px !important; text-align: left; overflow-wrap: anywhere;
  }
  @media (max-width: 520px) {
    .status-row-item { flex-wrap: wrap; row-gap: 5px; }
    .status-row-item .tag-row-title { flex: 1 1 calc(100% - 26px); }
    .status-row-item .tag-row-count { margin-right: auto; }
    .status-row-item button.tag-row-btn { height: 28px; }
    /* the inline editor gets two tidy rows: name, then colour + save + cancel */
    .status-row-item:has(.tag-row-name) {
      display: grid; grid-template-columns: minmax(0, 1fr) auto auto;
      align-items: center; gap: 6px;
    }
    .status-row-item:has(.tag-row-name) .tag-row-name { grid-column: 1 / -1; width: 100%; }
    .status-row-item:has(.tag-row-name) .tag-row-color { width: 100%; min-width: 0; }
  }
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
  .themebtn, .view-btn, .chip, .sect-toggle, .sect-btn, .iconbtn,
  .card-status, .card-room, .room-btn, .room-act, .app-link, .primary, .ghost, .dangerbtn,
  #server-banner .banner-retry, #server-banner .banner-close {
    position: relative;
  }
  .themebtn::before, .bar-toggle::before, .view-btn::before, .chip::before,
  .sect-toggle::before, .sect-btn::before, .iconbtn::before,
  .card-status::before, .app-link::before, .primary::before, .ghost::before,
  .dangerbtn::before, #server-banner .banner-retry::before, #server-banner .banner-close::before {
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
    #filterbar { grid-template-columns: 56px minmax(0, 1fr); gap: 7px 8px; }
    .viewby-btn { padding: 0 8px; }
    #tag-manage { width: 28px; padding: 0; }
    #tag-manage .ghost-label { display: none; }
  }
  @media (max-width: 520px) {
    .chip, .chip .n, .sect-count, .sect-btn, .bar-summary,
    .status-menu label, footer { font-size: 12px; }
    .meta { font-size: 13px; }
    button.card-status { font-size: 11.5px; }
    body[data-view="bento"] button.card-status,
    body[data-view="bento"] button.card-room { font-size: 12px; }
    body[data-view="bento"] .card[data-weight="large"] .meta { font-size: 13px; }
  }
</style>
</head>
<body data-view="card" data-room="${escapeHtml(roomId)}">
<div id="tag-popover" class="tag-menu floating" role="dialog" aria-label="เลือก tag" hidden></div>
<div id="card-menu" class="card-menu floating" role="menu" aria-label="ตัวเลือกกระดาน" hidden></div>
<script>
/* Runs before the first paint: the saved layout and a folded view bar are
   already right on the first frame, so nothing jumps once the page settles. */
try {
  var savedView = localStorage.getItem("boards-view");
  document.body.dataset.view = ["list", "bento", "kanban"].includes(savedView) ? savedView : "card";
} catch (err) {
  document.body.dataset.view = "card";
}
try {
  // the fold is saved per room, the same way the view and the sidebar are
  var savedRoom = document.body.dataset.room;
  if (
    savedRoom &&
    !["all", "starred"].includes(savedRoom) &&
    localStorage.getItem("boards-bar:" + savedRoom) === "folded"
  ) {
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
    <span class="bar-summary" id="bar-summary" hidden data-testid="bar-summary"><span class="txt"></span></span>
    <button type="button" class="bar-toggle" id="bar-toggle" aria-controls="filterbar" aria-expanded="true" aria-label="ย่อตัวกรอง" title="ย่อตัวกรอง"><span class="chev" aria-hidden="true">${ICON_CHEVRON}</span></button>
    <div class="type-filter" id="type-filter" role="group" aria-label="กรองตามชนิดกระดาน">
      <button type="button" class="type-btn" data-type="all" aria-pressed="true">ทั้งหมด</button>
      <button type="button" class="type-btn" data-type="excalidraw" aria-pressed="false">Excalidraw</button>
      <button type="button" class="type-btn" data-type="drawdb" aria-pressed="false">drawDB</button>
    </div>
    <span class="grow"></span>
    <input type="search" id="q" placeholder="ค้นหากระดาน…" aria-label="ค้นหากระดาน" autocomplete="off" spellcheck="false">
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
  <div id="filterwrap" class="bar-wrap">
    <div class="bar-clip">
      <!-- The fold only arrives with the script: before it runs the nested
           rows below keep the bar at its full height, which is what a page
           without a script shows. -->
      <script>
      try {
        if (document.documentElement.getAttribute("data-bar") === "folded") {
          document.currentScript.previousElementSibling.inert = true;
        }
      } catch (err) {}
      </script>
      <div id="filterbar">
        <div class="bar-row bar-view">
          <span class="bar-label" id="viewby-label">มุมมอง</span>
          <div class="bar-content">
            <div id="groupby" class="viewby" role="radiogroup" aria-labelledby="viewby-label">
              <button type="button" class="viewby-btn" data-groupby="status" role="radio" aria-checked="true" tabindex="0">สถานะ</button>
              <button type="button" class="viewby-btn" data-groupby="tag" role="radio" aria-checked="false" tabindex="-1">Tag</button>
            </div>
            <span class="spacer"></span>
            <button id="status-manage" class="bar-ghost" type="button"${canEditStatuses ? "" : " hidden"}><svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 8.5l3 3 7.5-7.5"/><path d="M2.5 13.5h11"/></svg><span class="ghost-label">จัดการสถานะ</span></button>
            <button id="tag-manage" class="bar-ghost" type="button"${canEditTags ? "" : " hidden"}><svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 3.5h7l4 4.5-4 4.5h-7z"/><circle cx="5.5" cy="8" r=".9" fill="currentColor" stroke="none"/></svg><span class="ghost-label">จัดการ tag</span></button>
          </div>
        </div>
        <div class="bar-row" id="statusbar" data-groupby-row="status">
          <span class="bar-label">สถานะ</span>
          <div class="bar-content">
            <div class="chip-scroll" data-chips="status"><div id="status-chips" role="group" aria-label="กรองตามสถานะ"></div></div>
          </div>
        </div>
        <div class="bar-row" id="tagbar" data-groupby-row="tag" hidden>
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
<div class="modal" id="status-modal" hidden>
  <div class="modal-card tag-modal-card" role="dialog" aria-modal="true" aria-labelledby="status-modal-title" tabindex="-1">
    <h2 id="status-modal-title">จัดการสถานะ</h2>
    <p class="modal-hint" id="status-modal-sub">สถานะเป็นของห้องนี้ — ใช้กำกับว่ากระดานแต่ละใบทําถึงไหน แต่ละกระดานมีได้สถานะเดียว</p>
    <div class="status-list" id="status-list"></div>
    <form class="tag-create status-create" id="status-form" novalidate>
      <label class="field" for="status-name-input">
        <span>สถานะใหม่</span>
        <input id="status-name-input" maxlength="40" autocomplete="off" spellcheck="false" placeholder="ชื่อสถานะ" required>
      </label>
      <fieldset class="colors" id="status-color-new">
        <legend>สีของสถานะ</legend>
        <label class="swatch" title="ม่วง" style="--sw: var(--g-violet)"><input type="radio" name="status-color" value="violet" aria-label="ม่วง"><span></span></label>
        <label class="swatch" title="น้ำเงิน" style="--sw: var(--g-blue)"><input type="radio" name="status-color" value="blue" aria-label="น้ำเงิน"><span></span></label>
        <label class="swatch" title="เขียวน้ำทะเล" style="--sw: var(--g-teal)"><input type="radio" name="status-color" value="teal" aria-label="เขียวน้ำทะเล"><span></span></label>
        <label class="swatch" title="เหลืองอำพัน" style="--sw: var(--g-amber)"><input type="radio" name="status-color" value="amber" aria-label="เหลืองอำพัน"><span></span></label>
        <label class="swatch" title="ชมพู" style="--sw: var(--g-rose)"><input type="radio" name="status-color" value="rose" aria-label="ชมพู"><span></span></label>
        <label class="swatch" title="เทา" style="--sw: var(--g-slate)"><input type="radio" name="status-color" value="slate" aria-label="เทา" checked><span></span></label>
      </fieldset>
      <button class="primary" type="submit" id="status-create">เพิ่มสถานะ</button>
      <button class="ghost" type="button" id="status-close">ปิด</button>
    </form>
    <p class="modal-note" id="status-note" hidden></p>
  </div>
</div>
<div class="modal" id="status-del-modal" hidden>
  <div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="status-del-title" tabindex="-1">
    <h2 id="status-del-title">ลบสถานะนี้?</h2>
    <p id="status-del-detail"></p>
    <label class="status-del-picker" id="status-del-picker" for="status-del-target">ย้ายกระดานไปที่</label>
    <select id="status-del-target" class="status-del-target" aria-label="ย้ายกระดานไปสถานะ"></select>
    <div class="modal-actions">
      <button class="ghost" type="button" id="status-del-cancel">ยกเลิก</button>
      <button class="dangerbtn" type="button" id="status-del-confirm">ลบสถานะ</button>
    </div>
  </div>
</div>
<div class="modal" id="tag-modal" hidden>
  <div class="modal-card tag-modal-card" role="dialog" aria-modal="true" aria-labelledby="tag-modal-title" tabindex="-1">
    <h2 id="tag-modal-title">จัดการ tag</h2>
    <p class="modal-hint" id="tag-modal-sub">tag ใช้ติดกระดานในห้องนี้ — ลบแล้วจะหลุดจากทุกกระดานที่ใช้อยู่</p>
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
<script type="module">
  import { boot } from "/gallery/boot.js";
  window.addEventListener("error", (event) => { window.__bootError = String((event.error && event.error.stack) || event.message); });
  // What this page is showing: the room, the rooms the viewer may pick, and
  // whether there is a user system at all. Rendered per request, so it always
  // matches the boards above it.
  boot(${jsonForScript({
    roomId,
    noneMode,
    canManage: canManageRoom,
    canEditTags,
    canWrite: canWriteHere,
    // the glyphs cards added at runtime need; the markup below uses the same
    // strings, so a board fetched later looks like the ones rendered with it
    icons: { download: ICON_DOWNLOAD, trash: ICON_TRASH, pencil: ICON_PENCIL, chevron: ICON_CHEVRON, check: ICON_CHECK },
    me: me ? { id: me.id, name: me.name } : null,
    authMode: authMode || "none",
    loginUrl: authMode ? "/auth/login" : null,
    rooms: roomList.map((room) => ({ ...room })),
    tags: tagList,
    statuses: statusList,
    canEditStatuses,
    // the room the markup was rendered for: statuses belong to a room, so a
    // room swapped in by switchRoom() is re-fetched before it may be edited
    statusRoom: roomId,
  })});
</script>
</body>
</html>
`;
}

