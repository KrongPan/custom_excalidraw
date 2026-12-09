import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { exportScene } from "@excalidraw/excalidraw";

/** Thai month abbreviations, matching the "27 พ.ย." label the panel shows. */
const THAI_MONTHS = [
  "ม.ค.",
  "ก.พ.",
  "มี.ค.",
  "เม.ย.",
  "พ.ค.",
  "มิ.ย.",
  "ก.ค.",
  "ส.ค.",
  "ก.ย.",
  "ต.ค.",
  "พ.ย.",
  "ธ.ค.",
];

const timeFormat = new Intl.DateTimeFormat("th-TH", {
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZone: "Asia/Bangkok",
});

/** Today's YYYY-MM-DD in the board's timezone, so "วันนี้" agrees with the server. */
function todayKey() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
}

function shiftKey(key, days) {
  const [year, month, day] = key.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
}

function thaiClock(iso) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  return timeFormat.format(at);
}

function thaiDay(key) {
  const [year, month, day] = key.split("-").map(Number);
  if (!year || !month || !day) return key;
  return `${day} ${THAI_MONTHS[month - 1]}`;
}

function beYear(year) {
  return String(Number(year) + 543);
}

/** Row label: a Thai date for daily snapshots, a relative/absolute time otherwise. */
function rowLabel(tier, entry, today) {
  if (tier === "daily") {
    const key = entry.date || entry.name.slice(0, 10);
    const withYear = key.slice(0, 4) === today.slice(0, 4) ? "" : ` ${beYear(key.slice(0, 4))}`;
    return `${thaiDay(key)}${withYear}`;
  }
  const dayOf = (value) => new Date(value).toLocaleDateString("en-CA", { timeZone: "Asia/Bangkok" });
  const saved = dayOf(entry.savedAt);
  const clock = thaiClock(entry.savedAt);
  if (saved === today) return `วันนี้ ${clock}`;
  if (saved === shiftKey(today, -1)) return `เมื่อวาน ${clock}`;
  const withYear = saved.slice(0, 4) === today.slice(0, 4) ? "" : ` ${beYear(saved.slice(0, 4))}`;
  return `${thaiDay(saved)}${withYear} ${clock}`;
}

function sizeLabel(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} ไบต์`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

function IconClose() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true" focusable="false">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

function IconRestore() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M4 11a8 8 0 1 1 2.7 6" />
      <path d="M4 5v6h6" />
    </svg>
  );
}

function IconArrow() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

/**
 * Right-side history sheet: the two snapshot tiers, a read-only preview built
 * with exportScene, and the restore flow with an inline confirm.
 *
 * The parent owns the restore request (it applies the scene to the canvas), so
 * this component only reports the chosen version through onRestore.
 */
export default function HistoryPanel({ open, boardId, onClose, onRestore, onRestoreStart, onRestoreFailed }) {
  const [list, setList] = useState({ phase: "idle", error: null, changes: [], daily: [], every: 0, days: 0 });
  const [selected, setSelected] = useState(null);
  const [preview, setPreview] = useState({ phase: "idle", svg: null, count: 0, error: null });
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  const sheetRef = useRef(null);
  const closeRef = useRef(null);
  const lastTriggerRef = useRef(null);
  const today = useMemo(() => todayKey(), []);

  const load = useCallback(async () => {
    if (!boardId) return;
    setList((current) => ({ ...current, phase: current.changes.length || current.daily.length ? "refreshing" : "loading", error: null }));
    try {
      const res = await fetch(`/api/boards/${encodeURIComponent(boardId)}/history`, { cache: "no-store" });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        throw new Error(res.status === 404 ? "ไม่พบกระดานนี้ในเซิร์ฟเวอร์" : `โหลดประวัติไม่สำเร็จ (${res.status})`);
      }
      setList({
        phase: "ready",
        error: null,
        changes: Array.isArray(data.changes) ? data.changes : [],
        daily: Array.isArray(data.daily) ? data.daily : [],
        every: Number(data.every) || 0,
        days: Number(data.days) || 0,
      });
    } catch (error) {
      setList((current) => ({ ...current, phase: "error", error: error.message || "โหลดประวัติไม่สำเร็จ" }));
    }
  }, [boardId]);

  // Opening the sheet always starts from a fresh list and no selection.
  useEffect(() => {
    if (!open) {
      setSelected(null);
      setConfirming(false);
      setNotice(null);
      return;
    }
    lastTriggerRef.current = document.activeElement;
    setSelected(null);
    setConfirming(false);
    setNotice(null);
    load();
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => closeRef.current?.focus({ preventScroll: true }), 40);
    return () => window.clearTimeout(timer);
  }, [open]);

  // Hand focus back to the tools trigger so keyboard users keep their place.
  useEffect(() => {
    if (open) return undefined;
    const previous = lastTriggerRef.current;
    lastTriggerRef.current = null;
    if (previous && previous.isConnected && typeof previous.focus === "function") {
      previous.focus({ preventScroll: true });
    } else {
      document.querySelector(".tools-more")?.focus({ preventScroll: true });
    }
    return undefined;
  }, [open]);

  // Escape closes the preview first, then the sheet; Tab stays inside.
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (confirming) setConfirming(false);
        else if (selected) setSelected(null);
        else onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const root = sheetRef.current;
      if (!root) return;
      const items = Array.from(root.querySelectorAll(FOCUSABLE)).filter((node) => node.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (!root.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, selected, confirming, onClose]);

  // Load the chosen snapshot and draw it with Excalidraw's own SVG exporter.
  useEffect(() => {
    if (!open || !selected) {
      setPreview({ phase: "idle", svg: null, count: 0, error: null });
      return undefined;
    }
    let cancelled = false;
    setPreview({ phase: "loading", svg: null, count: 0, error: null });
    (async () => {
      try {
        const url = `/api/boards/${encodeURIComponent(boardId)}/history/${selected.tier}/${encodeURIComponent(selected.name)}`;
        const res = await fetch(url, { cache: "no-store" });
        if (!res.ok) throw new Error(res.status === 404 ? "ไม่พบฉบับนี้แล้ว" : `โหลดตัวอย่างไม่สำเร็จ (${res.status})`);
        const scene = await res.json();
        const elements = Array.isArray(scene?.elements) ? scene.elements : [];
        let svg = null;
        if (elements.length) {
          try {
            const node = await exportScene({
              type: "svg",
              data: {
                elements,
                appState: { ...(scene?.appState || {}), viewBackgroundColor: scene?.appState?.viewBackgroundColor || "#ffffff" },
                files: scene?.files || {},
              },
              config: {
                canvasBackgroundColor: scene?.appState?.viewBackgroundColor || "#ffffff",
                padding: 16,
              },
            });
            svg = node?.outerHTML || null;
          } catch {
            svg = null;
          }
        }
        if (!cancelled) {
          setPreview(
            svg
              ? { phase: "ready", svg, count: elements.length, error: null }
              : {
                  phase: "ready",
                  svg: null,
                  count: elements.length,
                  error: elements.length ? "แสดงตัวอย่างไม่ได้ — กู้คืนได้ตามปกติ" : null,
                },
          );
        }
      } catch (error) {
        if (!cancelled) setPreview({ phase: "error", svg: null, count: 0, error: error.message || "โหลดตัวอย่างไม่สำเร็จ" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, boardId, selected]);

  const restore = async () => {
    if (!selected || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      // tell the editor which board is about to be replaced before the request
      // leaves: the restored scene also arrives over the socket, and by the time
      // this reply lands the canvas may already show it
      onRestoreStart?.();
      const res = await fetch(`/api/boards/${encodeURIComponent(boardId)}/history/restore`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tier: selected.tier, name: selected.name }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        if (res.status === 404) throw new Error("ไม่พบฉบับนี้แล้ว — รีเฟรชรายการ");
        throw new Error(data?.error ? `กู้คืนไม่สำเร็จ (${res.status})` : "กู้คืนไม่สำเร็จ");
      }
      await onRestore?.(data);
      setConfirming(false);
      setSelected(null);
      await load();
    } catch (error) {
      // the editor got the same failure: it must hand back the save the attempt
      // dropped instead of leaving its pill stuck on "saving"
      onRestoreFailed?.();
      setConfirming(false);
      setNotice({ kind: "bad", text: error.message || "กู้คืนไม่สำเร็จ" });
    } finally {
      setBusy(false);
    }
  };

  const sections = [
    {
      tier: "daily",
      title: "รายวัน",
      entries: list.daily,
      empty: "ยังไม่มีฉบับรายวัน — ระบบจะเก็บให้เมื่อขึ้นวันใหม่",
    },
    {
      tier: "changes",
      title: `ทุก ${list.every || 30} การบันทึก`,
      entries: list.changes,
      empty: `ยังไม่มีฉบับบันทึก — ระบบจะเก็บทุกการบันทึกที่ ${list.every || 30}`,
    },
  ];
  const selectedLabel = selected ? rowLabel(selected.tier, selected, today) : "";

  return (
    <aside
      ref={sheetRef}
      className={`history-sheet${open ? " open" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label="ประวัติกระดาน"
      aria-hidden={open ? undefined : "true"}
      inert={open ? undefined : ""}
    >
      <header className="history-head">
        <div className="history-heading">
          <h2 className="history-title">ประวัติกระดาน</h2>
          <p className="history-sub">
            {list.days > 0
              ? `เก็บอัตโนมัติทุก ${list.every || 30} การบันทึก · ย้อนหลัง ${list.days} วัน`
              : `เก็บอัตโนมัติทุก ${list.every || 30} การบันทึก`}
          </p>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="ปิดประวัติ" ref={closeRef}>
          <IconClose />
        </button>
      </header>

      <div className="history-body">
        {selected ? (
          <div className="history-preview" data-tier={selected.tier} data-name={selected.name}>
            <div className="history-preview-head">
              <button type="button" className="history-back" onClick={() => setSelected(null)} aria-label="กลับไปยังรายการประวัติ">
                <IconArrow />
                <span>ย้อนกลับ</span>
              </button>
              <span className="history-chip">{selectedLabel}</span>
              <span className="history-size" data-bytes={selected.bytes}>
                {sizeLabel(selected.bytes)}
              </span>
            </div>
            <div className="history-preview-stage" data-count={preview.count} aria-busy={preview.phase === "loading" ? "true" : undefined}>
              {preview.phase === "loading" ? <p className="history-empty">กำลังโหลดตัวอย่าง…</p> : null}
              {preview.phase === "error" ? <p className="note bad">{preview.error}</p> : null}
              {preview.phase === "ready" && preview.svg ? (
                <div className="history-preview-svg" data-elements={preview.count} dangerouslySetInnerHTML={{ __html: preview.svg }} />
              ) : null}
              {preview.phase === "ready" && !preview.svg ? (
                <p className="history-empty">{preview.error || (preview.count ? "แสดงตัวอย่างไม่ได้" : "ฉบับนี้ไม่มีองค์ประกอบ")}</p>
              ) : null}
            </div>
            <p className="history-preview-note">ตัวอย่างนี้เป็นภาพอ่านอย่างเดียว — ยังไม่เปลี่ยนกระดานจนกว่าจะกดกู้คืน</p>
            {notice ? <p className={`note ${notice.kind}`}>{notice.text}</p> : null}
            {confirming ? (
              <div className="history-confirm" role="group" aria-label="ยืนยันการกู้คืน">
                <p>แทนที่กระดานด้วยฉบับนี้? ฉบับปัจจุบันจะถูกเก็บไว้ในประวัติ</p>
                <div className="history-actions">
                  <button type="button" className="btn" onClick={() => setConfirming(false)} disabled={busy}>
                    ยกเลิก
                  </button>
                  <button type="button" className="btn primary" onClick={restore} disabled={busy} data-action="restore-confirm">
                    {busy ? "กำลังกู้คืน…" : "ยืนยัน"}
                  </button>
                </div>
              </div>
            ) : (
              <div className="history-actions">
                <button type="button" className="btn primary" onClick={() => setConfirming(true)} disabled={preview.phase !== "ready"} data-action="restore">
                  <IconRestore />
                  <span>กู้คืนฉบับนี้</span>
                </button>
                <button type="button" className="btn" onClick={() => setSelected(null)}>
                  ปิด
                </button>
              </div>
            )}
          </div>
        ) : (
          <>
            {list.phase === "loading" || list.phase === "idle" ? <p className="history-empty">กำลังโหลดประวัติ…</p> : null}
            {list.phase === "error" ? (
              <div className="history-error">
                <p className="note bad">{list.error}</p>
                <button type="button" className="btn" onClick={load}>
                  ลองอีกครั้ง
                </button>
              </div>
            ) : null}
            {list.phase === "ready" || list.phase === "refreshing"
              ? sections.map((section) => (
                  <section className="history-section" data-tier={section.tier} key={section.tier}>
                    <h3 className="history-section-title">
                      {section.title}
                      <span className="history-count">{section.entries.length}</span>
                    </h3>
                    {section.entries.length ? (
                      <ul className="history-list">
                        {section.entries.map((entry) => (
                          <li key={entry.name}>
                            <button
                              type="button"
                              className="history-row"
                              data-tier={section.tier}
                              data-name={entry.name}
                              data-bytes={entry.bytes}
                              onClick={() => {
                                setNotice(null);
                                setConfirming(false);
                                setSelected({ tier: section.tier, name: entry.name, bytes: entry.bytes, savedAt: entry.savedAt, date: entry.date });
                              }}
                            >
                              <span className="history-row-main">
                                <span className="history-row-label">{rowLabel(section.tier, entry, today)}</span>
                                {entry.by?.name ? (
                                  <span className="history-row-by">โดย {entry.by.name}</span>
                                ) : null}
                              </span>
                              <span className="history-row-size">{sizeLabel(entry.bytes)}</span>
                              <span className="history-row-go" aria-hidden="true">
                                <IconArrow />
                              </span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="history-empty">{section.empty}</p>
                    )}
                  </section>
                ))
              : null}
            {list.phase === "ready" || list.phase === "refreshing" ? (
              <p className="history-hint">แตะรายการเพื่อดูตัวอย่างก่อนกู้คืน · ฉบับปัจจุบันจะถูกเก็บไว้เสมอ</p>
            ) : null}
          </>
        )}
      </div>
    </aside>
  );
}
