/**
 * The hosted drawDB shell: a thin, Thai-first frame around the vendored editor.
 * It owns the board title, the save state, version history and the download,
 * and the editor inside owns nothing but the diagram.
 */

const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );

export function renderDrawdbShell({ id, title, updatedAt = null, readOnly = false }) {
  const safeTitle = esc(title || id);
  const config = JSON.stringify({ id, title: title || id, updatedAt, readOnly }).replace(/</g, "\\u003c");

  return `<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<script>
/* paint the shell in the last theme before the first frame; the editor's own
   settings live in localStorage under "settings" */
try {
  if (localStorage.getItem("drawdb-shell-theme") === "dark") {
    document.documentElement.dataset.theme = "dark";
  }
} catch (e) {}
</script>
<title>${safeTitle} · drawDB</title>
<style>
:root {
  --ink: #1c1f2a;
  --muted: #667085;
  --line: #e3e5ee;
  --brand: #4a5bd6;
  --surface: #fff;
  --bg: #f6f7fb;
  --btn-hover: #fafbff;
  --row-hover: #f7f8fc;
  --ink-soft: #344054;
  --alert-bg: #fffaeb;
  --alert-line: #fedf89;
  --alert-ink: #7a2e0e;
}
:root[data-theme="dark"] {
  --ink: #e7e9f2;
  --muted: #98a2b3;
  --line: #2b2f3c;
  --brand: #8b97ff;
  --surface: #151822;
  --bg: #0f1117;
  --btn-hover: #1c202c;
  --row-hover: #1a1e29;
  --ink-soft: #d0d5dd;
  --alert-bg: #2a2113;
  --alert-line: #5b4318;
  --alert-ink: #fec84b;
}
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg);
  color: var(--ink);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans Thai", "IBM Plex Sans Thai", sans-serif;
}
button, a { font: inherit; }
.btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 11px;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: var(--surface);
  color: var(--ink-soft);
  text-decoration: none;
  font-size: 13px;
  font-weight: 550;
  cursor: pointer;
}
.btn:hover { border-color: #c9cddb; background: var(--btn-hover); }
.btn.primary { border-color: var(--brand); background: var(--brand); color: #fff; }
.btn.primary:hover { background: #3f4fc4; }
.btn:focus-visible, .row button:focus-visible {
  outline: 3px solid rgba(74, 91, 214, .35);
  outline-offset: 1px;
}
.alert {
  position: fixed;
  z-index: 20;
  top: 52px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 10px;
  width: min(560px, calc(100vw - 16px));
  padding: 8px 12px;
  border: 1px solid var(--alert-line);
  border-radius: 8px;
  background: var(--alert-bg);
  color: var(--alert-ink);
  box-shadow: 0 8px 24px rgba(16, 24, 40, .14);
  font-size: 13px;
}
.alert[hidden] { display: none; }
.readonly-bar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 30px;
  border-bottom: 1px solid var(--line);
  background: var(--surface);
  color: var(--muted);
  font-size: 12px;
  font-weight: 550;
}
.readonly-bar[hidden] { display: none; }
.readonly-bar .dot {
  width: 7px; height: 7px; border-radius: 50%;
  background: var(--brand);
}
.alert button { margin-left: auto; }
.frame-wrap { position: relative; flex: 1; min-height: 0; background: var(--surface); }
iframe { display: block; width: 100%; height: 100%; border: 0; background: var(--surface); }
.drawer {
  position: fixed;
  z-index: 10;
  top: 0;
  right: 0;
  bottom: 0;
  width: min(390px, 100vw);
  display: flex;
  flex-direction: column;
  background: var(--surface);
  border-left: 1px solid var(--line);
  box-shadow: -18px 0 40px rgba(16, 24, 40, .12);
  transform: translateX(102%);
  transition: transform .2s ease;
}
.drawer.open { transform: none; }
.drawer header { display: flex; align-items: center; gap: 8px; padding: 14px 16px; border-bottom: 1px solid var(--line); }
.drawer h2 { margin: 0; flex: 1; font-size: 14px; }
.drawer .body { overflow: auto; padding: 10px 12px 24px; }
.drawer-foot {
  flex: none; padding: 11px 16px; border-top: 1px solid var(--line);
  color: var(--muted); font-size: 11.5px;
}
.drawer-foot a { color: var(--brand); text-decoration: none; }
.drawer-foot a:hover { text-decoration: underline; }
.drawer h3 { margin: 14px 6px 6px; color: var(--muted); font-size: 11px; font-weight: 650; text-transform: uppercase; letter-spacing: .04em; }
.row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 8px;
  border-radius: 9px;
}
.row:hover { background: var(--row-hover); }
.row time { flex: 1; font-size: 12.5px; color: var(--ink-soft); }
.row small { color: var(--muted); font-size: 11px; }
.row button { height: 28px; padding: 0 9px; font-size: 12px; }
.empty { padding: 18px 8px; color: var(--muted); font-size: 13px; }
.scrim {
  position: fixed;
  z-index: 9;
  inset: 0;
  background: rgba(16, 24, 40, .22);
  opacity: 0;
  pointer-events: none;
  transition: opacity .2s ease;
}
.scrim.open { opacity: 1; pointer-events: auto; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
@media (max-width: 720px) {
  .alert { top: 46px; }
}
</style>
</head>
<body>
<span class="sr-only" id="state" data-state="idle" role="status" aria-live="polite">${readOnly ? "ดูอย่างเดียว" : "พร้อมแก้ไข"}</span>

<div class="readonly-bar" id="readonly" ${readOnly ? "" : "hidden"}>
  <span class="dot" aria-hidden="true"></span>
  <span>ดูอย่างเดียว</span>
</div>

<div class="alert" id="conflict" hidden>
  <span id="conflict-text">แผนภาพถูกแก้ไขจากแท็บอื่น</span>
  <button class="btn" type="button" id="conflict-reload">โหลดเวอร์ชันล่าสุด</button>
</div>

<main class="frame-wrap">
  <iframe id="frame" title="ตัวแก้ไข drawDB" src="/drawdb/editor/diagrams/${encodeURIComponent(id)}?title=${encodeURIComponent(title || id)}" allow="clipboard-read; clipboard-write"></iframe>
</main>

<div class="scrim" id="scrim"></div>
<aside class="drawer" id="history" aria-labelledby="history-title" aria-hidden="true">
  <header>
    <h2 id="history-title">ประวัติเวอร์ชัน</h2>
    <button class="btn" type="button" id="history-close" aria-label="ปิดประวัติ">ปิด</button>
  </header>
  <div class="body" id="history-body"><p class="empty">กำลังโหลด…</p></div>
  <footer class="drawer-foot">
    <a href="https://github.com/KrongPan/custom_excalidraw" target="_blank" rel="noopener">Source</a>
    · drawDB fork, AGPL-3.0
  </footer>
</aside>

<script>
(() => {
  "use strict";
  const board = ${config};
  const frame = document.getElementById("frame");
  const stateEl = document.getElementById("state");
  const conflict = document.getElementById("conflict");
  const conflictText = document.getElementById("conflict-text");
  const drawer = document.getElementById("history");
  const scrim = document.getElementById("scrim");
  const historyBody = document.getElementById("history-body");
  const STATE_TEXT = { saving: "กำลังบันทึก…", saved: "บันทึกแล้ว", error: "บันทึกไม่สำเร็จ", conflict: "มีเวอร์ชันใหม่" };

  function setState(state) {
    stateEl.dataset.state = state;
    stateEl.textContent = STATE_TEXT[state] || "พร้อมแก้ไข";
  }

  function showConflict(text) {
    conflictText.textContent = text || "แผนภาพถูกแก้ไขจากแท็บอื่น";
    conflict.hidden = false;
    setState("conflict");
  }

  window.addEventListener("message", (event) => {
    if (event.origin !== location.origin) return;
    if (event.source !== frame.contentWindow) return;
    const data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.boardId && data.boardId !== board.id) return;
    if (data.type === "drawdb:state" && STATE_TEXT[data.state]) {
      setState(data.state);
      if (data.state !== "conflict") conflict.hidden = true;
    } else if (data.type === "drawdb:history-open") {
      openHistory();
    } else if (data.type === "drawdb:conflict") {
      showConflict(data.message);
    } else if (data.type === "drawdb:theme") {
      const mode = data.mode === "dark" ? "dark" : "light";
      document.documentElement.dataset.theme = mode;
      try { localStorage.setItem("drawdb-shell-theme", mode); } catch (e) {}
    } else if (data.type === "drawdb:exit") {
      location.href = "/";
    }
  });

  document.getElementById("conflict-reload").addEventListener("click", () => {
    conflict.hidden = true;
    frame.src = frame.src;
  });

  function fmtBytes(n) {
    if (!Number.isFinite(n) || n <= 0) return "";
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return Math.round(n / 1024) + " KB";
    return (n / 1024 / 1024).toFixed(1) + " MB";
  }

  function row(snapshot) {
    const el = document.createElement("div");
    el.className = "row";
    const time = document.createElement("time");
    time.dateTime = snapshot.at;
    time.textContent = new Date(snapshot.at).toLocaleString("th-TH", {
      dateStyle: "short", timeStyle: "short", timeZone: "Asia/Bangkok",
    });
    const size = document.createElement("small");
    size.textContent = fmtBytes(snapshot.bytes);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn";
    button.dataset.name = snapshot.name;
    button.textContent = "ย้อนกลับ";
    el.append(time, size, button);
    return el;
  }

  function renderHistory(data) {
    historyBody.replaceChildren();
    const tiers = [
      ["การเปลี่ยนแปลงล่าสุด", data.changes || []],
      ["รายชั่วโมง (30 วัน)", data.daily || []],
    ];
    let any = false;
    for (const [label, rows] of tiers) {
      if (!rows.length) continue;
      any = true;
      const h = document.createElement("h3");
      h.textContent = label;
      historyBody.append(h);
      for (const snapshot of rows) historyBody.append(row(snapshot));
    }
    if (!any) {
      const p = document.createElement("p");
      p.className = "empty";
      p.textContent = "ยังไม่มีประวัติ — จะมีเมื่อมีการบันทึกครั้งถัดไป";
      historyBody.append(p);
    }
  }

  async function openHistory() {
    drawer.classList.add("open");
    scrim.classList.add("open");
    drawer.setAttribute("aria-hidden", "false");
    historyBody.innerHTML = '<p class="empty">กำลังโหลด…</p>';
    try {
      const res = await fetch("/api/boards/" + encodeURIComponent(board.id) + "/diagram/history", { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      renderHistory(await res.json());
    } catch (error) {
      historyBody.innerHTML = '<p class="empty">โหลดประวัติไม่สำเร็จ</p>';
    }
  }

  function closeHistory() {
    drawer.classList.remove("open");
    scrim.classList.remove("open");
    drawer.setAttribute("aria-hidden", "true");
  }

  document.getElementById("history-close").addEventListener("click", closeHistory);
  scrim.addEventListener("click", closeHistory);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeHistory();
  });

  historyBody.addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-name]");
    if (!button) return;
    if (!confirm("ย้อนกลับไปเวอร์ชันนี้? การแก้ไขที่ยังไม่บันทึกในแท็บนี้จะหายไป")) return;
    button.disabled = true;
    try {
      const res = await fetch("/api/boards/" + encodeURIComponent(board.id) + "/diagram/history/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: button.dataset.name }),
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      closeHistory();
      conflict.hidden = true;
      frame.src = frame.src;
    } catch (error) {
      button.disabled = false;
      alert("ย้อนกลับไม่สำเร็จ: " + error.message);
    }
  });
})();
</script>
</body>
</html>`;
}
