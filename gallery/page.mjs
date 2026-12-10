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
  // three layouts for the board list: two tall cards, rows, and a bento tile set
  const ICON_VIEW_CARD =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3.5" y="3.5" width="7" height="17" rx="1.8"/><rect x="13.5" y="3.5" width="7" height="17" rx="1.8"/></svg>';
  const ICON_VIEW_LIST =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3" y="4" width="4.5" height="4.5" rx="1.2"/><path d="M10.5 6.2h10.5"/><rect x="3" y="9.8" width="4.5" height="4.5" rx="1.2"/><path d="M10.5 12h10.5"/><rect x="3" y="15.5" width="4.5" height="4.5" rx="1.2"/><path d="M10.5 17.8h10.5"/></svg>';
  const ICON_VIEW_BENTO =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="3" y="3" width="9.5" height="9.5" rx="1.8"/><rect x="15" y="3" width="6" height="4.5" rx="1.4"/><rect x="15" y="10" width="6" height="11" rx="1.8"/><rect x="3" y="15" width="9.5" height="6" rx="1.4"/></svg>';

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
      role: room.role === "owner" || room.role === "member" ? room.role : null,
      boardCount: Number(room.boardCount) || 0,
    }));
  const activeRoom =
    roomList.find((room) => room.id === (catalogue && catalogue.roomId)) ||
    roomList.find((room) => room.everyone) ||
    roomList[0] ||
    null;
  const roomId = activeRoom ? activeRoom.id : "";
  // AUTH_MODE=none has one identity and no member list: the dialog says so
  // instead of pretending it can manage people
  const noneMode = Boolean(catalogue && catalogue.noneMode);
  const canManageRoom = Boolean(catalogue && catalogue.canManage);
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
  // Making a room is open to anyone the server lets in (the API has no role
  // gate); a signed-out visitor in oidc mode would only get a 401, so no button.
  const canCreateRoom = showRooms && (!authMode || Boolean(me));
  // Rooms are links, not script: each one is a plain /?room=<id> URL, so a
  // reload, a bookmark or a shared link opens that room with no JavaScript.
  const roomRows = roomList
    .map((room) => {
      const on = room.id === roomId;
      return `        <a class="room-row" href="/?room=${encodeURIComponent(room.id)}" data-room="${escapeHtml(room.id)}"${
        on ? ' aria-current="page"' : ""
      } title="${escapeHtml(room.name)} — ${room.boardCount} กระดาน">
          <span class="dot ${room.color}"></span>
          <span class="room-row-name">${escapeHtml(room.name)}</span>
          <span class="room-row-count" title="จำนวนกระดาน">${room.boardCount}</span>
        </a>`;
    })
    .join("\n");
  const currentRoom = roomList.find((room) => room.id === roomId) || null;
  const roomTitle = currentRoom ? currentRoom.name : "Boards";
  const roomSidebar = showRooms
    ? `  <aside class="side" id="sidebar" aria-label="ห้อง">
    <div class="side-brand"><img src="/gallery/logo-64.png" alt="" width="24" height="24" decoding="async"><b>Boards</b><span class="grow"></span><button type="button" class="side-close" id="side-close" aria-label="ปิดรายการห้อง"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" /></svg></button></div>
    <div class="side-head"><span>ห้องของฉัน</span><span class="side-head-meta"><span class="side-count" id="side-count" title="จำนวนห้อง">${roomList.length} ห้อง</span></span></div>
    <nav class="side-rooms" id="side-rooms" aria-label="รายชื่อห้อง">
${roomRows}
    </nav>
    <div class="side-foot">
      <button type="button" class="room-act" id="room-new"${canCreateRoom ? "" : " hidden"}>+ ห้องใหม่</button>
      <button type="button" class="room-act" id="room-edit">จัดการห้องนี้</button>${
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
        <input id="room-add-id" type="text" autocomplete="off" spellcheck="false" placeholder="user id หรืออีเมล" aria-label="user id หรืออีเมลของสมาชิกใหม่">
        <select id="room-add-role" aria-label="บทบาทของสมาชิกใหม่">
          <option value="member">สมาชิก</option>
          <option value="owner">เจ้าของ</option>
        </select>
        <button class="ghost" type="button" id="room-add-btn">เพิ่ม</button>
      </div>
      <p class="room-member-hint">พิมพ์ id ผู้ใช้จากระบบยืนยันตัวตน — อีเมลจะใช้ได้เมื่อตรงกับ id ที่ระบบภายในเก็บไว้</p>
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
      return `      <article class="card" data-slug="${escapeHtml(entry.slug)}" data-type="${type}" data-weight="${escapeHtml(
        entry.weight || "small",
      )}" data-elements="${escapeHtml(String(entry.elements ?? 0))}" data-group="${escapeHtml(
        entry.groupId || "",
      )}" data-groups="${escapeHtml(groupHints.join(" "))}" data-search="${escapeHtml(
        `${entry.title} ${entry.subtitle} ${entry.slug} ${type === "drawdb" ? "drawdb" : "excalidraw"}`.toLowerCase(),
      )}">
        <a class="shot" href="${href}" aria-label="เปิด ${escapeHtml(entry.title)}">${preview}</a>
        <div class="body">
          <div class="card-head"><h2><a class="title-link" href="${href}">${escapeHtml(entry.title)}</a></h2><span class="type-badge" data-type="${type}" title="${type === "drawdb" ? "แผนภาพฐานข้อมูล" : "กระดาน Excalidraw"}">${type === "drawdb" ? "drawDB" : "Excalidraw"}</span></div>
          ${entry.subtitle ? `<p class="sub">${escapeHtml(entry.subtitle)}</p>` : ""}
          <p class="meta" title="${escapeHtml(metaTooltip(entry))}">${escapeHtml(bits.join(" · "))}</p>
          <div class="picks">
            <div class="group-pick" hidden>
              <button type="button" class="card-group" data-slug="${escapeHtml(
                entry.slug,
              )}" aria-haspopup="true" aria-expanded="false" aria-label="กลุ่มของ ${escapeHtml(
                entry.title,
              )}"><span class="lbl">ไม่มีกลุ่ม</span><span class="chev">${ICON_CHEVRON}</span></button>
              <div class="group-menu" hidden></div>
            </div>
            <div class="room-pick"${showRooms && roomList.length > 1 ? "" : " hidden"}>
              <button type="button" class="card-room" data-slug="${escapeHtml(
                entry.slug,
              )}" aria-haspopup="true" aria-expanded="false" aria-label="ย้าย ${escapeHtml(
                entry.title,
              )} ไปห้องอื่น"><span class="lbl">ย้ายห้อง</span><span class="chev">${ICON_CHEVRON}</span></button>
              <div class="room-pick-menu" hidden></div>
            </div>
          </div>
          <div class="actions">
            <a class="primary" href="${href}">เปิด</a>
            <span class="grow"></span>
            <button class="iconbtn rename" type="button" data-id="${escapeHtml(
              entry.slug,
            )}" aria-label="แก้ชื่อ ${escapeHtml(entry.title)}" title="แก้ชื่อกระดาน">${ICON_PENCIL}<span>แก้ชื่อ</span></button>
            <a class="iconbtn" href="${download}" download aria-label="ดาวน์โหลด ${escapeHtml(
              entry.title,
            )}" title="ดาวน์โหลด">${ICON_DOWNLOAD}</a>
            ${
              mayDeleteBoards
                ? `<button class="iconbtn danger del" type="button" data-id="${escapeHtml(
                    entry.slug,
                  )}" aria-label="ลบ ${escapeHtml(entry.title)}" title="ลบ">${ICON_TRASH}<span>ลบ</span></button>`
                : ""
            }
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
  #groupbar {
    display: flex; align-items: center; flex-wrap: wrap; gap: 7px;
    margin: 8px 0 0; padding: 8px 22px 0; border-top: 1px solid var(--line);
  }
  #groupbar[hidden] { display: none; }
  #group-chips { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
  #group-chips[hidden] { display: none; }
  .chip {
    display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 9px;
    border-radius: var(--radius); cursor: pointer; white-space: nowrap;
    border: 1px solid var(--line); background: var(--surface-2); color: var(--ink);
    font: inherit; font-size: 11.5px;
    transition: background .12s ease, border-color .12s ease;
  }
  .chip:hover { background: var(--surface-hover); border-color: var(--line-strong); }
  .chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .chip[aria-pressed="true"] { background: var(--accent-soft); border-color: var(--accent); font-weight: 600; }
  .chip .n { color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; font-weight: 400; }
  .chip[aria-pressed="true"] .n { color: var(--accent-text); }
  #group-new {
    display: inline-flex; align-items: center; gap: 4px; height: 26px; padding: 0 9px;
    border-radius: var(--radius); cursor: pointer; font: inherit; font-size: 11.5px;
    border: 1px dashed var(--line-strong); background: transparent; color: var(--muted);
  }
  #group-new:hover { color: var(--ink); border-color: var(--line-strong); background: var(--surface-2); }
  #group-new:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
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
    display: flex; flex-direction: column; gap: 1px; margin-top: 5px; padding: 4px;
    border: 1px solid var(--line-strong); border-radius: var(--radius);
    background: var(--surface); box-shadow: none;
    max-height: 190px; overflow: auto; overscroll-behavior: contain;
  }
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
    display: flex; flex-direction: column; gap: 1px; margin-top: 5px; padding: 4px;
    border: 1px solid var(--line-strong); border-radius: var(--radius);
    background: var(--surface); box-shadow: none;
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
  .room-member-list .mb-name {
    flex: 1; min-width: 0; font-size: 12px; color: var(--ink);
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  }
  .room-member-list .mb-name small { color: var(--muted); font-size: 10.5px; margin-left: 4px; }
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
  .room-add input {
    flex: 1; min-width: 0; height: 28px; padding: 0 8px; font: inherit; font-size: 12.5px;
    color: var(--ink); background: var(--surface);
    border: 1px solid var(--line-strong); border-radius: var(--radius); outline: none;
  }
  .room-add input:focus { border-color: var(--accent); box-shadow: var(--ring); }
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
  @media (max-width: 520px) {
    .room-btn { max-width: 148px; font-size: 11.5px; }
    .room-menu { width: 240px; }
    .room-actions { gap: 6px; }
    .room-actions .grow { display: none; }
    .room-actions .ghost, .room-actions .primary, .room-actions .dangerbtn { flex: 1 1 auto; }
    .room-add { flex-wrap: wrap; }
    .room-add input { flex: 1 1 100%; }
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
      "sub meta pick actions";
  }
  body[data-view="list"] .body h2 { grid-area: title; }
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
    input[type="search"] { order: 4; flex: 1 1 100%; width: 100%; }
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
      position: static; top: auto; left: auto; right: auto; width: auto; margin-top: 5px;
      box-shadow: none;
    }
    body[data-view="bento"] .group-menu {
      position: static; top: auto; left: auto; right: auto; width: auto; margin-top: 5px;
      box-shadow: none;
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
    background: var(--toast-bg); border: 1px solid var(--line);
    box-shadow: var(--shadow-pop);
    opacity: 0; pointer-events: none;
    transition: opacity .16s ease, transform .16s ease;
  }
  #toast[hidden] { display: none; }
  #toast.on { opacity: 1; transform: translateX(-50%) translateY(0); }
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
<script>
/* Runs before the first paint: the saved layout and a folded group bar are
   already right on the first frame, so nothing jumps once the page settles. */
try {
  var savedView = localStorage.getItem("boards-view");
  document.body.dataset.view = savedView === "list" || savedView === "bento" ? savedView : "card";
} catch (err) {
  document.body.dataset.view = "card";
}
try {
  if (localStorage.getItem("boards-bar") === "folded") {
    document.documentElement.setAttribute("data-bar", "folded");
  }
} catch (err) {}
</script>
<div class="shell">
${roomSidebar}  <div class="layout-scrim" id="side-scrim" hidden></div>
  <div class="main">
<header>
  <div class="top">
    ${
      showRooms
        ? `<button type="button" class="side-toggle" id="side-toggle" aria-controls="sidebar" aria-expanded="false" aria-label="เปิดรายการห้อง" title="ห้อง"><span class="side-bars" aria-hidden="true"></span></button>
    `
        : ""
    }<h1 id="room-title">${escapeHtml(roomTitle)}</h1>
    <span class="count" id="count">${entries.length} กระดาน</span>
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
      </div>
      <button class="themebtn" type="button" id="theme-toggle" aria-label="สลับเป็นโหมดมืด" title="สลับธีม"><span class="theme-glyph" aria-hidden="true">☾</span></button>
      <a class="app-link" id="new-board" href="${newBoardHref}">+ กระดานใหม่</a>
${authBlock}    </div>
  </div>
  <div id="groupwrap" class="group-wrap">
    <div class="group-clip">
      <div id="groupbar" hidden>
        <div id="group-chips" role="group" aria-label="กรองตามกลุ่ม"></div>
        <button id="group-new" type="button">+ กลุ่มใหม่</button>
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
    me: me ? { id: me.id, name: me.name } : null,
    authMode: authMode || "none",
    loginUrl: authMode ? "/auth/login" : null,
    rooms: roomList.map((room) => ({ ...room })),
  })};
  const q = document.getElementById("q");
  const boardsEl = document.getElementById("boards");
  const count = document.getElementById("count");
  const empty = document.getElementById("empty");
  const groupbar = document.getElementById("groupbar");
  const groupChips = document.getElementById("group-chips");
  const groupNew = document.getElementById("group-new");
  const toastEl = document.getElementById("toast");
  const banner = document.getElementById("server-banner");
  const bannerText = banner.querySelector(".banner-text");
  const NO_BOARDS_TEXT = "ยังไม่มีกระดานในเซิร์ฟเวอร์นี้ — กด “+ กระดานใหม่” เพื่อเริ่ม";
  const NO_MATCH_TEXT = "ไม่พบกระดานที่ตรงกับชื่อนี้";
  const NO_GROUP_TEXT = "ไม่มีกระดานในกลุ่มนี้ — เลือก “ทั้งหมด” หรือย้ายกระดานเข้ากลุ่มนี้";
  // the page shows one room, so "empty" is empty here, not empty everywhere
  const ROOM_EMPTY_TEXT = "ห้องนี้ยังไม่มีกระดาน — กด “+ กระดานใหม่” เพื่อเริ่ม";
  const SERVER_DOWN_TEXT =
    "เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ — รายการที่เห็นคือชุดที่สร้างไว้ตอน build จึงอาจไม่ใช่ข้อมูลล่าสุด";
  const STALE_LIST_TEXT = "เซิร์ฟเวอร์ไม่ได้ส่งรายการกระดานมา — ยังแสดงชุดที่สร้างไว้แทน";
  const GROUPS_DOWN_TEXT = "โหลดรายการกลุ่มไม่สำเร็จ — แสดงกระดานทั้งหมดโดยไม่แบ่งกลุ่ม";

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
    card.hidden = false;
    return card;
  }

  /* ---------------------------------------------------------------- rooms */
  /* One room per request: the server renders ?room=<id> (or the cookie) and
     sends only that room's boards. Switching is therefore "fetch the page the
     other room would render and swap its board area in", not a client-side
     filter over boards the viewer never received — and it keeps the URL in
     step through history.replaceState without a reload. */
  let rooms = Array.isArray(CATALOGUE.rooms) ? CATALOGUE.rooms.slice() : [];
  let currentRoom = CATALOGUE.roomId || (rooms.length ? rooms[0].id : "");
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
  const roomEditBtn = document.getElementById("room-edit");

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
      roomEditBtn.textContent = room && room.role === "owner" ? "จัดการห้องนี้" : "ดูรายละเอียดห้อง";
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
    closeDrawer(false);
    hideRoomPicks(false);
    hideMenus(false);
    openMenu = null;
    openRoomPick = null;
    boardsEl.innerHTML = nextBoards.innerHTML;
    const nextCount = doc.getElementById("count");
    if (nextCount) count.textContent = nextCount.textContent;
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
    // groups belong to a room, so the chips and sections are loaded again
    groups = [];
    groupsLoaded = false;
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
      .then(() => loadGroups())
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
    const trigger = pick.querySelector("button.card-room");
    if (trigger) trigger.setAttribute("aria-expanded", "true");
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

  boardsEl.addEventListener("click", (event) => {
    const trigger = event.target.closest && event.target.closest("button.card-room");
    if (trigger) {
      event.preventDefault();
      const card = trigger.closest(".card");
      if (!card) return;
      if (openRoomPick && openRoomPick.slug === card.dataset.slug) hideRoomPicks(true);
      else {
        hideMenus(false);
        showRoomPick(card);
      }
      return;
    }
    const row = event.target.closest && event.target.closest(".room-pick-menu button[data-room]");
    if (!row) return;
    event.preventDefault();
    const card = row.closest(".card");
    if (card) openMove(card.dataset.slug, row.dataset.room);
  });

  /* ---- the move confirmation ---- */
  const moveModal = document.getElementById("move-modal");
  const moveDetail = document.getElementById("move-detail");
  const moveNote = document.getElementById("move-note");
  const moveConfirm = document.getElementById("move-confirm");
  let moveState = null;
  let moveBusy = false;

  function openMove(slug, roomId) {
    if (!moveModal || moveBusy) return;
    const title = cardTitle(slug);
    moveState = { slug, roomId, title };
    moveDetail.textContent = "“" + title + "” จะย้ายไปห้อง “" + roomNameOf(roomId) + "” และหายไปจากห้องนี้";
    moveNote.hidden = true;
    moveNote.textContent = "";
    moveModal._trigger = boardsEl.querySelector('.card[data-slug="' + safeId(slug) + '"] button.card-room');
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
  let roomEditId = null;
  let roomBusy = false;
  let roomMembers = [];
  let roomDeleteArmed = 0;
  /* the caller's role inside the room being edited; AUTH_MODE=none answers
     "owner" for every room, so that mode never has to explain permissions */
  let myRoomRole = null;

  function roomIsOwner() {
    return noneMode || myRoomRole === "owner";
  }

  function roleName(role) {
    return role === "owner" ? "เจ้าของ" : "สมาชิก";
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
      const name = document.createElement("span");
      name.className = "mb-name";
      name.textContent = member.userId;
      if (member.userId === meId) {
        const meTag = document.createElement("small");
        meTag.textContent = "(คุณ)";
        name.appendChild(meTag);
      }
      row.appendChild(name);
      const select = document.createElement("select");
      select.setAttribute("aria-label", "บทบาทของ " + member.userId);
      for (const role of ["owner", "member"]) {
        const option = document.createElement("option");
        option.value = role;
        option.textContent = roleName(role);
        if (member.role === role) option.selected = true;
        select.appendChild(option);
      }
      select.disabled = !owner;
      select.addEventListener("change", () => changeRoomRole(member.userId, select.value));
      row.appendChild(select);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "mb-remove";
      remove.textContent = "นำออก";
      remove.setAttribute("aria-label", "นำ " + member.userId + " ออกจากห้อง");
      remove.hidden = !owner;
      remove.addEventListener("click", () => removeRoomMember(member.userId));
      row.appendChild(remove);
      frag.appendChild(row);
    }
    roomMemberList.replaceChildren(frag);
    roomAddBox.hidden = !owner || noneMode;
  }

  function applyRoomReadonly() {
    const owner = roomIsOwner();
    roomNameInput.readOnly = !owner;
    for (const input of roomColorsBox.querySelectorAll("input")) input.disabled = !owner;
    roomForm.dataset.readonly = owner ? "0" : "1";
    roomDeleteBtn.hidden = !owner;
    if (!owner) {
      roomSub.textContent = "คุณเป็นสมาชิกของห้องนี้ — เปลี่ยนชื่อ สี และสมาชิกได้เฉพาะเจ้าของห้อง";
    }
  }

  function openRoomModal(room, trigger) {
    if (!roomModal || roomBusy) return;
    roomEditId = room ? room.id : null;
    myRoomRole = room ? room.role : "owner";
    roomMembers = [];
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
        if (data && data.room && (data.room.role === "owner" || data.room.role === "member")) {
          myRoomRole = data.room.role;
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

  function addRoomMember() {
    if (!roomEditId || roomBusy) return;
    const userId = roomAddId.value.trim();
    if (!userId) {
      roomAddId.focus();
      return;
    }
    const role = roomAddRole.value === "owner" ? "owner" : "member";
    roomBusy = true;
    roomAddBtn.disabled = true;
    apiJson("POST", "/api/rooms/" + encodeURIComponent(roomEditId) + "/members", { userId, role })
      .then(({ ok, status, data }) => {
        roomBusy = false;
        roomAddBtn.disabled = false;
        if (!ok) {
          showMembersNote(
            status === 409
              ? "“" + userId + "” เป็นสมาชิกของห้องนี้อยู่แล้ว"
              : status === 403
                ? "เฉพาะเจ้าของห้องเท่านั้นที่เพิ่มสมาชิกได้"
                : "เพิ่มสมาชิกไม่สำเร็จ — ตรวจ id แล้วลองอีกครั้ง",
          );
          return;
        }
        const member = data && data.member ? data.member : { userId, role };
        roomMembers = roomMembers.filter((item) => item.userId !== member.userId).concat([member]);
        roomAddId.value = "";
        renderRoomMembers();
        syncLeaveVisibility();
        toast("เพิ่ม “" + member.userId + "” เป็น" + roleName(member.role) + "แล้ว");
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
    roomAddId.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      addRoomMember();
    });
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
    const trigger = pick.querySelector("button.card-group");
    if (trigger) trigger.setAttribute("aria-expanded", "true");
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
    openMenu = null;
    if (refocus && state) {
      const card = boardsEl.querySelector('.card[data-slug="' + safeId(state.slug) + '"]');
      const trigger = card && card.querySelector("button.card-group");
      if (trigger) trigger.focus();
    }
  }

  function openCardMenu(card, focusValue) {
    hideMenus(false);
    showMenu(card, focusValue);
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
  // Cards are laid out into one section per group plus a final "ไม่มีกลุ่ม"
  // section. A board is filed under exactly one group, so it appears in exactly
  // one section (or under __none__). The master nodes stay detached.
  function layout() {
    const slugs = [...prototypes.keys()];
    /* no groups (backend without the API, or none created yet): keep the
       original flat grid and its id, so the page looks untouched */
    if (!groups.length) {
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
      renderChips();
      restoreOpenMenu();
      restoreOpenRoomPick();
      return;
    }
    const keys = groups.map((group) => group.id).concat([NONE_KEY]);
    const buckets = new Map();
    for (const key of keys) buckets.set(key, []);
    for (const slug of slugs) {
      const own = groupOf(slug);
      // a stale id (the group vanished behind this page's back) reads as none
      if (own && buckets.has(own)) buckets.get(own).push(slug);
      else buckets.get(NONE_KEY).push(slug);
    }
    const frag = document.createDocumentFragment();
    for (const key of keys) {
      const group = groupById(key);
      const section = document.createElement("section");
      section.className = "board-section";
      section.dataset.group = key;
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
      for (const slug of buckets.get(key)) {
        const card = cardCopy(slug, key);
        if (card) gridBox.appendChild(card);
      }
      section.appendChild(gridBox);
      applyCollapsed(section);
      frag.appendChild(section);
    }
    let box = document.getElementById("sections");
    if (!box) {
      box = document.createElement("div");
      box.id = "sections";
    }
    boardsEl.replaceChildren(box);
    box.replaceChildren(frag);
    syncMenus();
    renderChips();
    restoreOpenMenu();
    restoreOpenRoomPick();
  }

  function renderChips() {
    // zero groups: the bar keeps only the "+ กลุ่มใหม่" chip, so there is no
    // "ทั้งหมด" row to show and nothing to filter by
    if (!groups.length) {
      groupChips.replaceChildren();
      return;
    }
    const frag = document.createDocumentFragment();
    const all = document.createElement("button");
    all.className = "chip";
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
      chip.type = "button";
      chip.dataset.group = group.id;
      chip.setAttribute("aria-pressed", activeGroup === group.id ? "true" : "false");
      chip.appendChild(dotFor(group.color));
      chip.appendChild(document.createTextNode(group.name + " "));
      const n = document.createElement("span");
      n.className = "n";
      n.textContent = String(countIn(group.id));
      chip.appendChild(n);
      frag.appendChild(chip);
    }
    groupChips.replaceChildren(frag);
  }

  /* ---------------------------------------------------------------- filter */
  function applyFilter() {
    const needle = q.value.trim().toLowerCase();
    // ค้นหาต้องกางให้เห็นของที่เจอ — ปล่อยว่างแล้วกลับไปหุบตามที่ตั้งไว้
    const sectionsBox = document.getElementById("sections");
    if (sectionsBox) sectionsBox.classList.toggle("searching", Boolean(needle));
    const shown = new Set();
    for (const card of cards()) {
      const slug = card.dataset.slug;
      const hit = !needle || (searchText.get(slug) || "").includes(needle);
      // a chip narrows to that group's own section
      const inChip = activeGroup === "all" || (card.dataset.section || "") === activeGroup;
      const inType = activeType === "all" || (card.dataset.type || "excalidraw") === activeType;
      card.hidden = !hit || !inChip || !inType;
      if (!card.hidden) shown.add(slug);
    }
    for (const section of boardsEl.querySelectorAll(".board-section")) {
      const seen = new Set();
      let visible = 0;
      for (const card of section.querySelectorAll(".card")) {
        if (card.hidden || seen.has(card.dataset.slug)) continue;
        seen.add(card.dataset.slug);
        visible += 1;
      }
      section.hidden = visible === 0;
      const total = section.querySelector(".sect-count");
      if (total) total.textContent = String(visible);
    }
    const scoped = Boolean(needle) || activeGroup !== "all" || activeType !== "all";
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
    const rename = card.querySelector(".rename");
    if (rename) {
      rename.dataset.id = id;
      rename.setAttribute("aria-label", "แก้ชื่อ " + name);
      rename.title = "แก้ชื่อกระดาน";
    }
    const del = card.querySelector(".del");
    if (del) {
      del.dataset.id = id;
      del.setAttribute("aria-label", "ลบ " + name);
    }
    const pick = card.querySelector("button.card-group");
    if (pick) pick.setAttribute("aria-label", "กลุ่มของ " + name);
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
  const VIEWS = ["card", "list", "bento"];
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
    // the spans belong to bento only; the other two views keep their own grid
    syncBento();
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
    if (barToggle) {
      if (groupsSettled) barToggle.hidden = groups.length === 0;
      barToggle.setAttribute("aria-expanded", folded ? "false" : "true");
      barToggle.title = folded ? "ขยายกลุ่ม" : "ย่อกลุ่ม";
      barToggle.setAttribute("aria-label", barToggle.title);
      // a filter that is still on while its chips are hidden needs a hint dot
      if (folded && activeGroup !== "all") barToggle.dataset.filter = "1";
      else delete barToggle.dataset.filter;
    }
    const filtered = folded && activeGroup !== "all" ? groupById(activeGroup) : null;
    if (barSummary) {
      const label = barSummary.querySelector(".txt");
      if (label) label.textContent = filtered ? "กรอง: " + filtered.name : "";
      barSummary.hidden = !filtered;
    }
    // the bar now folds by collapsing its grid row, so it keeps its DOM: only
    // "no groups at all" still removes it. inert keeps the chips out of the tab
    // order and the a11y tree from the first frame of the close.
    // An empty-but-loaded catalogue keeps the bar for its one child, the
    // "+ กลุ่มใหม่" chip that creates the first group.
    const hasGroups = groups.length > 0;
    groupbar.hidden = !groupsLoaded;
    groupChips.hidden = !hasGroups;
    if (groupsLoaded && !hasGroups) document.documentElement.setAttribute("data-bar-empty", "1");
    else document.documentElement.removeAttribute("data-bar-empty");
    if (groupWrap) groupWrap.inert = folded && hasGroups;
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

  function normalizeGroup(raw) {
    if (!raw || typeof raw.id !== "string" || !raw.id) return null;
    return {
      id: raw.id,
      name: String(raw.name || "").trim() || raw.id,
      color: COLORS.includes(raw.color) ? raw.color : "slate",
      count: Number.isFinite(raw.count) ? raw.count : 0,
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
    const openTrigger = target.closest && target.closest("button.card-group");
    if (openTrigger) {
      const card = openTrigger.closest(".card");
      if (!card) return;
      const menu = card.querySelector(".group-menu");
      if (menu && !menu.hidden) hideMenus(false);
      else openCardMenu(card, null);
      return;
    }
    const create = target.closest && target.closest(".group-menu .group-create");
    if (create) {
      const card = create.closest(".card");
      if (!card) return;
      const trigger = card.querySelector("button.card-group");
      hideMenus(false);
      openGroupModal(null, trigger, card.dataset.slug);
      return;
    }
    // choosing a row is the whole write: same id = nothing changed, just close
    const row = target.closest && target.closest(".group-menu input[type=radio]");
    if (row) {
      const card = row.closest(".card");
      if (!card) return;
      const slug = card.dataset.slug;
      const nextId = row.value || "";
      if (nextId === groupOf(slug)) {
        hideMenus(true);
        return;
      }
      commitGroup(slug, nextId);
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

  // an outside click closes the menu; a click inside it (another tick) does not
  document.addEventListener("pointerdown", (event) => {
    if (!openMenu) return;
    if (event.target.closest && event.target.closest(".group-pick")) return;
    hideMenus(false);
  });

  groupNew.addEventListener("click", () => openGroupModal(null, groupNew));

  document.getElementById("del-cancel").addEventListener("click", closeDelete);
  modal.addEventListener("pointerdown", (event) => {
    if (event.target === modal) closeDelete();
  });

  /* ------------------------------------------------------- new board type */
  const typeModal = document.getElementById("type-modal");
  const newBoard = document.getElementById("new-board");
  let typeBusy = false;

  function openTypeModal() {
    if (!typeModal.hidden || typeBusy) return;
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
  newBoard.addEventListener("click", (event) => {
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
    else if (openMenu) hideMenus(true);
    else if (openRoomPick) hideRoomPicks(true);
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
            '<div class="picks"><div class="group-pick" hidden><button type="button" class="card-group" aria-haspopup="true" aria-expanded="false">' +
            '<span class="lbl">ไม่มีกลุ่ม</span><span class="chev">' + ICONS.chevron + '</span></button>' +
            '<div class="group-menu" hidden></div></div>' +
            '<div class="room-pick" hidden><button type="button" class="card-room" aria-haspopup="true" aria-expanded="false">' +
            '<span class="lbl">ย้ายห้อง</span><span class="chev">' + ICONS.chevron + '</span></button>' +
            '<div class="room-pick-menu" hidden></div></div></div>' +
            '<div class="actions">' +
            '<a class="primary" href="' + href + '">เปิด</a><span class="grow"></span>' +
            '<button class="iconbtn rename" type="button" aria-label="แก้ชื่อกระดาน" title="แก้ชื่อกระดาน">' +
            ICONS.pencil + '<span>แก้ชื่อ</span></button>' +
            '<a class="iconbtn" download aria-label="ดาวน์โหลด" title="ดาวน์โหลด">' + ICONS.download + '</a>' +
            (mayDeleteHere()
              ? '<button class="iconbtn danger del" type="button" aria-label="ลบกระดาน" title="ลบ">' +
                ICONS.trash + '<span>ลบ</span></button>'
              : "") +
            '</div></div>';
          card.querySelector(".rename").dataset.id = board.id;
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
  layout();
  applyFilter();
  syncSidebar();
  bootBoards();
  loadGroups();

</script>
</body>
</html>
`;
}
