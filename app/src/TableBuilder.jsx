import { useEffect, useRef, useState } from "react";

const COLORS = ["gray", "blue", "green", "yellow", "orange", "red", "violet", "cyan"];

const LIMITS = {
  columns: [1, 20],
  rows: [1, 50],
  width: [80, 4000],
  height: [40, 4000],
};

function clamp(value, [lo, hi], fallback) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

function NumberField({ label, value, limits, fallback, step = 1, onChange }) {
  return (
    <label>
      {label}
      <input
        type="number"
        aria-label={label}
        min={limits[0]}
        max={limits[1]}
        step={step}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => onChange(clamp(value, limits, fallback))}
      />
    </label>
  );
}

export default function TableBuilder({ open, onClose, onInsert, selected, cells, onMerge, onSplit, onUpdate }) {
  const [title, setTitle] = useState("");
  const [columns, setColumns] = useState(3);
  const [rows, setRows] = useState(4);
  const [width, setWidth] = useState(520);
  const [height, setHeight] = useState(240);
  const [color, setColor] = useState("blue");
  const [headerRow, setHeaderRow] = useState(true);
  const [note, setNote] = useState(null);

  // The form mirrors the table once — when the panel opens on it, or when the
  // selection moves to another table. It must not re-seed on every later change
  // of that table's metadata: a heal rewrites width/height while the form is
  // open, and re-seeding then puts back the values the user just edited (ticking
  // the header box flipped it back within 600ms because one of those fields had
  // been normalised underneath).
  const seeded = useRef({ open: false, grid: null });
  // true from the first keystroke until the update lands: while it is set the
  // form is the user's, and the table moving underneath must not overwrite it
  const dirty = useRef(false);
  const edit = (set) => (value) => {
    dirty.current = true;
    set(value);
  };
  useEffect(() => {
    // a click elsewhere can clear the cell selection for a moment while the
    // panel stays open: treat a missing selection as "same table", or the form
    // re-seeds from the old flags and undoes the edit that just happened
    const grid = selected?.grid ?? seeded.current.grid;
    const fresh = open && (!seeded.current.open || seeded.current.grid !== grid);
    // an undo or another client's update rewrites the table under the form: a
    // panel still showing the old flags turns the next update into a no-op that
    // re-sends them, so follow the scene while the user has nothing in flight
    const drifted =
      !dirty.current &&
      !!selected &&
      (selected.cols !== columns ||
        selected.rows !== rows ||
        (selected.color || color) !== color ||
        (selected.headerRow ?? headerRow) !== headerRow ||
        (selected.title ?? "") !== title);
    seeded.current = { open, grid };
    if (!(fresh || drifted) || !selected) return;
    setColumns(selected.cols);
    setRows(selected.rows);
    if (selected.width) setWidth(selected.width);
    if (selected.height) setHeight(selected.height);
    setTitle(selected.title ?? "");
    // look and header flag are fields the update button sends as well: a form
    // still showing the previous table's colour would repaint this one
    if (selected.color) setColor(selected.color);
    if (typeof selected.headerRow === "boolean") setHeaderRow(selected.headerRow);
  }, [open, selected, columns, rows, color, headerRow, title]);

  const cellW = Math.max(1, Math.round(width / Math.max(1, columns)));
  const cellH = Math.max(1, Math.round(height / Math.max(1, rows)));

  const run = (fn, label) => {
    try {
      const count = fn();
      // the form and the scene agree again: follow the scene from here on
      dirty.current = false;
      setNote({ ok: true, text: `${label} · ${count} elements` });
    } catch (error) {
      setNote({ ok: false, text: error?.message || String(error) });
    }
  };

  const insert = () => {
    try {
      const count = onInsert({
        title: String(title).trim() || undefined,
        color,
        headerRow,
        columns: clamp(columns, LIMITS.columns, 3),
        rows: clamp(rows, LIMITS.rows, 4),
        width: clamp(width, LIMITS.width, 520),
        height: clamp(height, LIMITS.height, 240),
      });
      setNote({ ok: true, text: `แทรกตารางแล้ว · ${count} elements` });
    } catch (error) {
      setNote({ ok: false, text: error?.message || String(error) });
    }
  };

  return (
    <aside data-testid="table-panel" className={`panel${open ? " open" : ""}`} aria-hidden={!open} inert={!open}>
      <div className="panel-head">
        <span className="panel-title">ตาราง</span>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="ปิด" title="ปิด">
          <svg
            width="15"
            height="15"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>

      <div className="panel-body">
        <label>
          หัวเรื่อง (ไม่บังคับ)
          <input value={title} onChange={(e) => edit(setTitle)(e.target.value)} placeholder="inventory.lot" />
        </label>

        {/* A table that is already on the canvas grows, shrinks and resizes on the
            canvas itself: + / - on all four edges for whole rows and columns, and
            a border drag for one track's size. Keeping a second set of the same
            controls here only let the two disagree, so the panel keeps the jobs
            the canvas cannot do — heading, colour and header row. */}
        {selected ? (
          <p className="hint">
            เลือกอยู่: ตาราง {selected.cols} × {selected.rows} — ลากขอบช่องเพื่อยืดแถว/คอลัมน์ หรือกด + / − ที่ขอบบน-ล่าง
            (แถว) และซ้าย-ขวา (คอลัมน์) บนตัวตาราง
          </p>
        ) : (
          <>
            <div className="row">
              <NumberField label="จำนวนคอลัมน์" value={columns} limits={LIMITS.columns} fallback={3} onChange={edit(setColumns)} />
              <NumberField label="จำนวนแถว" value={rows} limits={LIMITS.rows} fallback={4} onChange={edit(setRows)} />
            </div>

            <div className="row">
              <NumberField label="ความกว้างรวม (px)" value={width} limits={LIMITS.width} fallback={520} step={10} onChange={edit(setWidth)} />
              <NumberField label="ความสูงรวม (px)" value={height} limits={LIMITS.height} fallback={240} step={10} onChange={edit(setHeight)} />
            </div>
          </>
        )}

        {/* A cell can be picked on its own (shift-click adds more), so this is
            where a block becomes one cell and a merged cell becomes cells again. */}
        {cells ? (
          <div className="cell-edits">
            <span className="hint">
              {cells.count === 1
                ? `เลือกช่อง ${cells.rows} × ${cells.cols}`
                : `เลือก ${cells.count} ช่อง · ${cells.rows} × ${cells.cols}`}
            </span>
            <div className="row">
              <button
                type="button"
                className="btn grow"
                disabled={!cells.canMerge}
                onClick={() => run(() => onMerge(), "รวมช่องแล้ว")}
              >
                รวมช่อง
              </button>
              <button
                type="button"
                className="btn grow"
                disabled={!cells.canSplit}
                onClick={() => run(() => onSplit(), "แยกช่องแล้ว")}
              >
                แยกช่อง
              </button>
            </div>
            <p className="hint">
              {cells.canMerge
                ? "ช่องบนซ้ายเก็บข้อความไว้ ช่องอื่นในบล็อกถูกล้าง"
                : cells.canSplit
                  ? "ช่องนี้ถูกรวมไว้ — แยกกลับเป็นช่องเดี่ยวได้"
                  : "กด Shift+คลิกเพื่อเลือกหลายช่องให้ติดกันแล้วรวม"}
            </p>
          </div>
        ) : null}

        <div className="row">
          <label className="grow">
            สีหัวตาราง
            <select value={color} onChange={(e) => edit(setColor)(e.target.value)}>
              {COLORS.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={headerRow} onChange={(e) => edit(setHeaderRow)(e.target.checked)} />
            แถวแรกเป็นหัวตาราง
          </label>
        </div>

        {selected ? null : (
          <p className="hint">
            {columns} × {rows} ช่อง · {width}×{height} px · ช่องละ ~{cellW}×{cellH} px — จะวางต่อท้ายด้านขวาของกระดาน
          </p>
        )}

        {selected && (
          <button
            type="button"
            className="btn primary wide"
            onClick={() =>
              run(
                () =>
                  onUpdate({
                    columns: clamp(columns, LIMITS.columns, 3),
                    rows: clamp(rows, LIMITS.rows, 4),
                    width: clamp(width, LIMITS.width, 520),
                    height: clamp(height, LIMITS.height, 240),
                    // the heading, colour and header flag are edited in the same
                    // panel, so the update button has to carry them too
                    title: title.trim(),
                    color,
                    headerRow,
                  }),
                "อัปเดตตารางแล้ว",
              )
            }
          >
            อัปเดตหัวตาราง สี และแถวหัว
          </button>
        )}

        <button type="button" className={`btn wide${selected ? "" : " primary"}`} onClick={insert}>
          แทรกตารางใหม่
        </button>

        {note && <p className={note.ok ? "note ok" : "note bad"}>{note.text}</p>}
      </div>
    </aside>
  );
}
