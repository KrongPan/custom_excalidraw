/* ------------------------------------------------------------------ constants */

const FONT_SANS = 2; // Helvetica
const FONT_MONO = 3; // Cascadia Code
const LINE_HEIGHT = 1.25;
const CELL_PAD_X = 12;
const CELL_PAD_Y = 8;
const HEADER_FONT = 13;
const CELL_FONT = 13;
const TITLE_FONT = 16;
const SUBTITLE_FONT = 12;
const TITLE_GAP = 10;
const MUTED = "#868e96";
const MIN_COL_W = 56;
const MAX_COL_W = 460;
const MIN_ROW_H = 30;
const HEADER_H = 34;

const INK = "#1e1e1e";
const RULE = "#dee2e6";

const PALETTE = {
  gray: { fill: "#f1f3f5", stroke: "#868e96" },
  blue: { fill: "#e7f5ff", stroke: "#1971c2" },
  green: { fill: "#d3f9d8", stroke: "#2f9e44" },
  yellow: { fill: "#fff3bf", stroke: "#f08c00" },
  orange: { fill: "#ffe8cc", stroke: "#e8590c" },
  red: { fill: "#ffe3e3", stroke: "#e03131" },
  violet: { fill: "#f3f0ff", stroke: "#6741d9" },
  cyan: { fill: "#e3fafc", stroke: "#0c8599" },
};

/* ------------------------------------------------------------- text measuring */

// Helvetica advance widths (per 1000 units, /1000 => em fraction), plus fallbacks.
const HELV = {
  " ": 0.278, "!": 0.278, '"': 0.355, "#": 0.556, $: 0.556, "%": 0.889, "&": 0.667,
  "'": 0.191, "(": 0.333, ")": 0.333, "*": 0.389, "+": 0.584, ",": 0.278, "-": 0.333,
  ".": 0.278, "/": 0.278, ":": 0.278, ";": 0.278, "<": 0.584, "=": 0.584, ">": 0.584,
  "?": 0.556, "@": 1.015, "[": 0.278, "\\": 0.278, "]": 0.278, "^": 0.469, _: 0.556,
  "`": 0.333, "{": 0.334, "|": 0.26, "}": 0.334, "~": 0.584,
  a: 0.556, b: 0.556, c: 0.5, d: 0.556, e: 0.556, f: 0.278, g: 0.556, h: 0.556,
  i: 0.222, j: 0.222, k: 0.5, l: 0.222, m: 0.833, n: 0.556, o: 0.556, p: 0.556,
  q: 0.556, r: 0.333, s: 0.5, t: 0.278, u: 0.556, v: 0.5, w: 0.722, x: 0.5,
  y: 0.5, z: 0.5,
  A: 0.667, B: 0.667, C: 0.722, D: 0.722, E: 0.667, F: 0.611, G: 0.778, H: 0.722,
  I: 0.278, J: 0.5, K: 0.667, L: 0.556, M: 0.833, N: 0.722, O: 0.778, P: 0.667,
  Q: 0.778, R: 0.722, S: 0.667, T: 0.611, U: 0.722, V: 0.667, W: 0.944, X: 0.667,
  Y: 0.667, Z: 0.611,
};

const THAI_MARKS = new Set([
  0x0e31, 0x0e34, 0x0e35, 0x0e36, 0x0e37, 0x0e38, 0x0e39, 0x0e3a,
  0x0e47, 0x0e48, 0x0e49, 0x0e4a, 0x0e4b, 0x0e4c, 0x0e4d, 0x0e4e,
]);

function isWideScript(code) {
  return (
    (code >= 0x0e00 && code <= 0x0e7f) || // Thai
    (code >= 0x1100 && code <= 0x11ff) || // Hangul Jamo
    (code >= 0x2e80 && code <= 0xa4cf) || // CJK
    (code >= 0xac00 && code <= 0xd7af) || // Hangul
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xff00 && code <= 0xff60)
  );
}

function charEm(ch) {
  const code = ch.codePointAt(0);
  if (code === undefined) return 0;
  if (THAI_MARKS.has(code)) return 0.32;
  if (isWideScript(code)) return code <= 0x0e7f ? 0.6 : 1;
  if (code >= 0x0300 && code <= 0x036f) return 0.2;
  return HELV[ch] ?? 0.58;
}

function measure(text, fontSize, fontFamily) {
  if (fontFamily === FONT_MONO) return text.length * 0.6 * fontSize;
  let em = 0;
  for (const ch of text) em += charEm(ch);
  return em * fontSize;
}

/** Greedy wrap; breaks long tokens (and unspaced Thai) character by character. */
function wrap(text, maxWidth, fontSize, fontFamily) {
  const paragraphs = String(text).split("\n");
  const out = [];
  for (const para of paragraphs) {
    if (para === "") {
      out.push("");
      continue;
    }
    const words = para.split(/(\s+)/).filter((w) => w !== "");
    let line = "";
    for (const word of words) {
      const candidate = line + word;
      if (measure(candidate, fontSize, fontFamily) <= maxWidth || line === "") {
        if (measure(word, fontSize, fontFamily) > maxWidth) {
          // single token wider than the cell: hard-break it
          let chunk = "";
          for (const ch of word) {
            if (measure(chunk + ch, fontSize, fontFamily) > maxWidth && chunk !== "") {
              out.push(chunk);
              chunk = ch;
            } else {
              chunk += ch;
            }
          }
          line = chunk;
        } else {
          line = candidate;
        }
      } else {
        out.push(line.trimEnd());
        line = word.trimStart();
      }
    }
    out.push(line.trimEnd());
  }
  return out.length ? out : [""];
}

/* ------------------------------------------------------------- element output */

let seedState = (Date.now() ^ (Math.random() * 0xffffffff)) >>> 0;
function rnd() {
  seedState = (seedState + 0x6d2b79f5) | 0;
  let t = Math.imul(seedState ^ (seedState >>> 15), 1 | seedState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const randInt = (n) => Math.floor(rnd() * n);

let idSeq = 0;
function nextId(prefix = "t") {
  idSeq += 1;
  return `${prefix}${idSeq.toString(36)}${randInt(1e9).toString(36)}`;
}

const round = (n) => Math.round(n * 100) / 100;
const stamp = Date.now();

function base(type, x, y, width, height, o = {}) {
  return {
    id: o.id ?? nextId(type[0]),
    type,
    x: round(x),
    y: round(y),
    width: round(width),
    height: round(height),
    angle: 0,
    strokeColor: o.strokeColor ?? INK,
    backgroundColor: o.backgroundColor ?? "transparent",
    fillStyle: "solid",
    strokeWidth: o.strokeWidth ?? 1,
    strokeStyle: o.strokeStyle ?? "solid",
    roughness: o.roughness ?? 1,
    opacity: 100,
    groupIds: o.groupIds ?? [],
    frameId: null,
    roundness: o.roundness ?? null,
    seed: randInt(2 ** 31),
    version: 1,
    versionNonce: randInt(2 ** 31),
    isDeleted: false,
    boundElements: null,
    updated: stamp,
    link: null,
    locked: false,
  };
}

function rect(x, y, w, h, o = {}) {
  return base("rectangle", x, y, w, h, o);
}

function line(x, y, w, o = {}) {
  return {
    ...base("line", x, y, w, 0, { strokeWidth: 1, strokeColor: RULE, ...o }),
    points: [
      [0, 0],
      [round(w), 0],
    ],
    lastCommittedPoint: null,
    startBinding: null,
    endBinding: null,
    startArrowhead: null,
    endArrowhead: null,
  };
}

function vline(x, y, h, o = {}) {
  return {
    ...base("line", x, y, 0, h, { strokeWidth: 1, strokeColor: RULE, ...o }),
    points: [
      [0, 0],
      [0, round(h)],
    ],
    lastCommittedPoint: null,
    startBinding: null,
    endBinding: null,
    startArrowhead: null,
    endArrowhead: null,
  };
}

function text(x, y, value, fontSize, fontFamily, o = {}) {
  const lines = value.split("\n");
  const w = Math.max(...lines.map((l) => measure(l, fontSize, fontFamily)));
  const h = lines.length * fontSize * LINE_HEIGHT;
  return {
    ...base("text", x, y, w, h, { strokeColor: o.color ?? INK, roughness: 0, ...o }),
    text: value,
    originalText: value,
    fontSize,
    fontFamily,
    textAlign: "left",
    verticalAlign: "top",
    containerId: null,
    autoResize: true,
    lineHeight: LINE_HEIGHT,
    baseline: Math.round(fontSize * 0.9),
  };
}

/* ------------------------------------------------------------------- building */

function normalizeSpec(raw) {
  const spec = Array.isArray(raw) ? { tables: raw } : raw;
  if (!spec || !Array.isArray(spec.tables) || spec.tables.length === 0) {
    throw new Error("spec must contain a non-empty 'tables' array (or be an array of tables)");
  }
  return spec;
}

function normalizeColumns(table) {
  const cols = table.columns ?? [];
  if (!Array.isArray(cols) || cols.length === 0) {
    throw new Error(`table "${table.title ?? "?"}" has no columns`);
  }
  return cols.map((c) => {
    const col = typeof c === "string" ? { header: c } : { ...c };
    col.header = String(col.header ?? "");
    col.align = col.align ?? "left";
    return col;
  });
}

function buildTable(table, specDefaults) {
  const cols = normalizeColumns(table);
  const rows = (table.rows ?? []).map((r) =>
    cols.map((_, i) => (r[i] === undefined || r[i] === null ? "" : String(r[i]))),
  );
  const colorName = table.color ?? specDefaults.color ?? "gray";
  const palette = PALETTE[colorName] ?? PALETTE.gray;
  const fontSize = table.fontSize ?? specDefaults.fontSize ?? CELL_FONT;
  const fontFamily = (table.mono ?? specDefaults.mono) ? FONT_MONO : FONT_SANS;
  const groupId = nextId("g");
  const rounded = table.round ?? specDefaults.round ?? false;

  // natural column widths from header + cells, honoring explicit widths
  const widths = cols.map((col, i) => {
    if (col.width) return Math.max(MIN_COL_W, Math.min(MAX_COL_W, col.width));
    let widest = measure(col.header, HEADER_FONT, fontFamily);
    for (const row of rows) widest = Math.max(widest, measure(row[i], fontSize, fontFamily));
    return Math.max(MIN_COL_W, Math.min(MAX_COL_W, Math.ceil(widest + CELL_PAD_X * 2 + 6)));
  });

  // wrap every cell once; row height is driven by the tallest cell in the row
  const inner = widths.map((w) => w - CELL_PAD_X * 2);
  const headerLines = cols.map((col, i) => wrap(col.header, inner[i], HEADER_FONT, fontFamily));
  const bodyLines = rows.map((row) =>
    row.map((cell, i) => wrap(cell, inner[i], fontSize, fontFamily)),
  );
  const headerH = Math.max(
    HEADER_H,
    Math.max(...headerLines.map((l) => l.length)) * HEADER_FONT * LINE_HEIGHT + CELL_PAD_Y * 2,
  );
  const rowHeights = bodyLines.map((cells) =>
    Math.max(
      MIN_ROW_H,
      Math.max(...cells.map((l) => l.length)) * fontSize * LINE_HEIGHT + CELL_PAD_Y * 2,
    ),
  );
  const cardW = widths.reduce((a, b) => a + b, 0);
  const cardH = headerH + rowHeights.reduce((a, b) => a + b, 0);

  const elements = [];
  const g = (el) => {
    el.groupIds = [groupId];
    elements.push(el);
    return el;
  };

  const titleText = table.title ? String(table.title) : null;
  const subtitleText = table.subtitle ? String(table.subtitle) : null;
  const titleH =
    (titleText ? TITLE_FONT * LINE_HEIGHT : 0) +
    (subtitleText ? SUBTITLE_FONT * LINE_HEIGHT + 2 : 0) +
    (titleText || subtitleText ? TITLE_GAP : 0);
  const originX = 0;
  const originY = titleH;

  // card + header
  g(
    rect(originX, originY, cardW, cardH, {
      strokeColor: palette.stroke,
      backgroundColor: "#ffffff",
      roundness: rounded ? { type: 3 } : null,
      strokeWidth: 1,
    }),
  );
  g(
    rect(originX, originY, cardW, headerH, {
      strokeColor: palette.stroke,
      backgroundColor: palette.fill,
      roundness: rounded ? { type: 3 } : null,
      strokeWidth: 1,
    }),
  );

  if (titleText) {
    g(text(originX, 0, titleText, TITLE_FONT, FONT_SANS, { color: INK, roughness: 0 }));
  }
  if (subtitleText) {
    const y = titleText ? TITLE_FONT * LINE_HEIGHT : 0;
    g(text(originX, y, subtitleText, SUBTITLE_FONT, FONT_SANS, { color: MUTED, roughness: 0 }));
  }

  // header labels
  let cx = originX;
  cols.forEach((col, i) => {
    const lines = headerLines[i];
    const w = Math.max(...lines.map((l) => measure(l, HEADER_FONT, fontFamily)));
    const x =
      col.align === "right"
        ? cx + widths[i] - CELL_PAD_X - w
        : col.align === "center"
          ? cx + (widths[i] - w) / 2
          : cx + CELL_PAD_X;
    const y = originY + (headerH - lines.length * HEADER_FONT * LINE_HEIGHT) / 2;
    g(text(x, y, lines.join("\n"), HEADER_FONT, fontFamily, { color: INK, roughness: 0 }));
    cx += widths[i];
  });

  // body rows
  let rowTop = originY + headerH;
  bodyLines.forEach((cells, r) => {
    const rowH = rowHeights[r];
    if (r > 0) g(line(originX, rowTop, cardW));
    let x = originX;
    cells.forEach((lines, i) => {
      if (lines.length === 1 && lines[0] === "") {
        x += widths[i];
        return;
      }
      const w = Math.max(...lines.map((l) => measure(l, fontSize, fontFamily)));
      const col = cols[i];
      const tx =
        col.align === "right"
          ? x + widths[i] - CELL_PAD_X - w
          : col.align === "center"
            ? x + (widths[i] - w) / 2
            : x + CELL_PAD_X;
      const ty = rowTop + (rowH - lines.length * fontSize * LINE_HEIGHT) / 2;
      g(text(tx, ty, lines.join("\n"), fontSize, fontFamily, { color: INK, roughness: 0 }));
      x += widths[i];
    });
    rowTop += rowH;
  });

  return {
    elements,
    width: Math.max(
      cardW,
      titleText ? measure(titleText, TITLE_FONT, FONT_SANS) : 0,
      subtitleText ? measure(subtitleText, SUBTITLE_FONT, FONT_SANS) : 0,
    ),
    height: titleH + cardH,
  };
}

function layout(tables, columns, gapX, gapY) {
  const grid = [];
  tables.forEach((t, i) => {
    const col = i % columns;
    const row = Math.floor(i / columns);
    (grid[row] ??= []);
    grid[row][col] = t;
  });

  const colW = new Array(columns).fill(0);
  const rowH = new Array(grid.length).fill(0);
  grid.forEach((row, r) => {
    row.forEach((t, c) => {
      if (!t) return;
      colW[c] = Math.max(colW[c], t.width);
      rowH[r] = Math.max(rowH[r], t.height);
    });
  });

  const xAt = [];
  let acc = 0;
  for (let c = 0; c < columns; c += 1) {
    xAt.push(acc);
    acc += colW[c] + gapX;
  }
  const yAt = [];
  acc = 0;
  for (let r = 0; r < grid.length; r += 1) {
    yAt.push(acc);
    acc += rowH[r] + gapY;
  }

  const placed = [];
  tables.forEach((t, i) => {
    const c = i % columns;
    const r = Math.floor(i / columns);
    placed.push({ ...t, x: xAt[c], y: yAt[r] });
  });
  return placed;
}

/* ------------------------------------------------------------- browser wrapper */

/**
 * Build a grid of tables as Excalidraw elements.
 *
 * @param {object} input
 * @param {object[]} input.tables   table specs (title/subtitle/color/columns/rows)
 * @param {number} [input.columns]  grid columns for the layout
 * @param {number} [input.gapX]
 * @param {number} [input.gapY]
 * @returns {{elements: object[], width: number, height: number}}
 */
export function buildTables({ tables, columns = 1, gapX = 80, gapY = 60 }) {
  if (!Array.isArray(tables) || tables.length === 0) {
    throw new Error("buildTables needs at least one table");
  }
  const built = tables.map((table) => buildTable(table, {}));
  const placed = layout(built, Math.max(1, columns | 0), gapX, gapY);

  const elements = [];
  let maxX = 0;
  let maxY = 0;
  for (const table of placed) {
    for (const el of table.elements) {
      el.x = round(el.x + table.x);
      el.y = round(el.y + table.y);
      if (el.type === "line") el.points = el.points.map(([px, py]) => [round(px), round(py)]);
      elements.push(el);
      maxX = Math.max(maxX, el.x + (el.width || 0));
      maxY = Math.max(maxY, el.y + (el.height || 0));
    }
  }
  return { elements, width: maxX, height: maxY };
}

/* --------------------------------------------------------------- empty grid */

const clampInt = (value, lo, hi, fallback) => {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
};

/**
 * Build an empty row × column grid with an explicit overall width and height.
 *
 * Cells are plain rectangles in one group: no hidden text element is created up
 * front. Double-clicking a cell (or pressing Enter with it selected) makes
 * Excalidraw create the bound text on demand, so only cells that actually hold
 * something carry a text element.
 *
 * @param {object} input
 * @param {number} [input.columns] 1–20
 * @param {number} [input.rows]    1–50
 * @param {number} [input.width]   overall width in px, 80–4000
 * @param {number} [input.height]  overall height in px, 40–4000
 * @param {string} [input.color]   PALETTE key for the header row
 * @param {boolean}[input.headerRow]
 * @param {string} [input.title]
 * @param {string} [input.subtitle]
 * @returns {{elements: object[], width: number, height: number, columns: number, rows: number}}
 */
/**
 * Bound text element for one cell, used when a grid is rebuilt and its cells
 * already hold text (a cell with no text carries no element at all).
 */
/** Widest single word — the narrowest a wrapped line can become. */
function longestWord(text, fontSize, fontFamily) {
  let widest = 1;
  for (const word of String(text).split(/\s+/)) {
    if (!word) continue;
    widest = Math.max(widest, measure(word, fontSize, fontFamily));
  }
  return widest;
}

/**
 * Largest font size (8…20) whose longest word still fits `inner`.
 * Narrow columns get smaller text instead of glyphs spilling into the next cell.
 */
export function fitFontSize(value, inner, prefer, fontFamily = FONT_SANS) {
  let size = Math.max(8, Math.min(20, Math.round(prefer) || CELL_FONT));
  while (size > 8 && longestWord(value, size, fontFamily) * 1.15 > inner) size -= 1;
  return size;
}

/**
 * Font size and wrapped lines for a value inside a box, both dimensions considered:
 * shrink until the wrapped text is no taller than the box, and when even the
 * smallest size cannot hold the whole value, keep the lines that fit and mark the
 * cut — the untouched string stays in originalText, so editing brings it back.
 */
function fitTextToBox(value, maxWidth, maxHeight, prefer, fontFamily = FONT_SANS) {
  const floor = 7;
  let size = Math.max(floor, Math.min(20, Math.round(prefer) || CELL_FONT));
  let lines = wrap(value, maxWidth, size, fontFamily);
  while (size > floor && lines.length * size * LINE_HEIGHT > maxHeight) {
    size -= 1;
    lines = wrap(value, maxWidth, size, fontFamily);
  }
  const room = Math.max(1, Math.floor(maxHeight / (size * LINE_HEIGHT)));
  if (lines.length > room) {
    lines = lines.slice(0, room);
    const last = lines[lines.length - 1];
    lines[lines.length - 1] = last.length > 1 ? `${last.slice(0, -1)}…` : "…";
  }
  return { fontSize: size, lines };
}

/** The label of every filled cell, keyed `row:col`. Tombstones never count. */
export function cellTexts(elements, cellById) {
  const out = new Map();
  for (const el of elements) {
    // a tombstone still carries its old text: letting it through brought a
    // deleted generation back the next time the table was rebuilt
    if (el.type !== "text" || el.isDeleted || !el.text || !el.containerId) continue;
    const cellMeta = cellById.get(el.containerId)?.customData;
    if (!cellMeta) continue;
    out.set(`${cellMeta.r}:${cellMeta.c}`, el);
  }
  return out;
}

/** The parts of a label's look that a rebuild must carry over. */
export function textStyle(el) {
  return {
    fontFamily: el.fontFamily,
    fontSize: el.fontSize,
    textAlign: el.textAlign,
    verticalAlign: el.verticalAlign,
    strokeColor: el.strokeColor,
    lineHeight: el.lineHeight,
  };
}

export function attachCellText(cell, value, { groupIds = [], customData, id, style } = {}) {
  const padX = Math.min(CELL_PAD_X, Math.max(4, cell.width * 0.12));
  const innerWidth = Math.max(8, cell.width - padX * 2);
  // a label the user restyled keeps its own font: a rebuild recreates the element,
  // and a recreated label that only got its string back came back monochrome,
  // left-aligned and in the default face
  const family = style?.fontFamily ?? FONT_SANS;
  const preferred = Math.max(8, Math.min(20, Math.round(cell.height * 0.36)));
  const fontSize =
    Number(style?.fontSize) > 0 ? Number(style.fontSize) : fitFontSize(value, innerWidth, preferred, family);
  const top = style?.verticalAlign === "top" ? cell.y + Math.min(CELL_PAD_Y, 6) : cell.y + cell.height / 2 - (fontSize * LINE_HEIGHT) / 2;
  const inner = text(cell.x + padX, top, value, fontSize, family, {
    roughness: 0,
    groupIds,
    ...(style?.strokeColor ? { color: style.strokeColor } : {}),
    ...(id ? { id } : {}),
  });
  // text() hardcodes containerId/verticalAlign/autoResize — bind the cell by hand
  inner.containerId = cell.id;
  inner.verticalAlign = style?.verticalAlign ?? "middle";
  inner.autoResize = false;
  inner.textAlign = style?.textAlign ?? "left";
  if (Number(style?.lineHeight) > 0) inner.lineHeight = style.lineHeight;
  inner.width = round(innerWidth);
  inner.height = round(fontSize * LINE_HEIGHT);
  if (customData) inner.customData = customData;
  cell.boundElements = [{ id: inner.id, type: "text" }];
  return inner;
}

/** Equal split, or the given sizes rescaled so they still sum to `total`. */
function fitSizes(parts, count, total, min = 1) {
  const equal = total / count;
  const usable =
    Array.isArray(parts) && parts.length === count
      ? parts.map((n) => (Number.isFinite(n) && n > 0 ? n : equal))
      : null;
  const base = usable ?? Array.from({ length: count }, () => equal);
  const sum = base.reduce((a, b) => a + b, 0);
  const sizes = (!(sum > 0) ? base.map(() => 1) : base).map((n) => (n / (sum > 0 ? sum : count)) * total);
  if (!(min > 0)) return sizes;

  // Scale proportionally, then lift every track that fell under the minimum and
  // take the difference back from the tracks that are still above it. Proportional
  // scaling alone turns a 40px column into a 12px sliver when the total shrinks.
  for (let pass = 0; pass < count; pass += 1) {
    const small = [];
    const big = [];
    sizes.forEach((size, i) => {
      if (size < min - 1e-6) small.push(i);
      else big.push(i);
    });
    if (!small.length) break;
    const deficit = small.reduce((acc, i) => acc + (min - sizes[i]), 0);
    small.forEach((i) => {
      sizes[i] = min;
    });
    if (!big.length) break;
    const room = big.reduce((acc, i) => acc + (sizes[i] - min), 0);
    if (!(room > 0)) break;
    const take = Math.min(deficit, room);
    big.forEach((i) => {
      sizes[i] -= ((sizes[i] - min) / room) * take;
    });
  }
  // rounding happens in edgesOf(); keep the sum exact here
  const drift = total - sizes.reduce((a, b) => a + b, 0);
  let widest = 0;
  sizes.forEach((size, i) => {
    if (size > sizes[widest]) widest = i;
  });
  sizes[widest] += drift;
  return sizes;
}

/** Running edge offsets: cells tile exactly, no rounding gaps between columns. */
function edgesOf(sizes) {
  const edges = [0];
  for (let i = 0; i < sizes.length; i += 1) {
    edges.push(round(edges[i] + sizes[i]));
  }
  return edges;
}

/**
 * Pad (with the average) or trim a row-height / column-width list to `count`.
 * Used when a grid is rebuilt with a different number of rows or columns.
 */
export function matchSizes(parts, count) {
  const list = Array.isArray(parts) ? parts.filter((n) => Number.isFinite(n) && n > 0) : [];
  if (!list.length || count <= 0) return [];
  if (list.length === count) return list.slice();
  if (list.length > count) return list.slice(0, count);
  const avg = list.reduce((a, b) => a + b, 0) / list.length;
  return [...list, ...Array.from({ length: count - list.length }, () => avg)];
}

/* -------------------------------------------------------- grid cell / frame */

/**
 * True only for a live cell of a grid. The transparent table frame shares the
 * grid's customData but carries no row/column slot, so geometry, resize and
 * selection code must never count it as a cell.
 */
export function isGridCell(el, gridId) {
  if (!el || el.type !== "rectangle" || el.isDeleted) return false;
  const cd = el.customData;
  if (!cd || !cd.grid) return false;
  if (gridId != null && cd.grid !== gridId) return false;
  return Number.isFinite(cd.r) && Number.isFinite(cd.c);
}

/**
 * How many tracks a cell covers. A plain cell is 1 x 1; merging cells keeps the
 * top-left element and writes the span it swallowed into its customData.
 */
export function cellSpan(el) {
  const cd = el?.customData;
  if (!cd) return { rowSpan: 1, colSpan: 1 };
  const rowSpan = Number.isFinite(cd.rowSpan) && cd.rowSpan > 1 ? cd.rowSpan | 0 : 1;
  const colSpan = Number.isFinite(cd.colSpan) && cd.colSpan > 1 ? cd.colSpan | 0 : 1;
  return { rowSpan, colSpan };
}

/** Bounds of the tracks a cell covers, as half-open indices [r0, r1] / [c0, c1]. */
function cellRange(el) {
  const r0 = el.customData.r | 0;
  const c0 = el.customData.c | 0;
  const { rowSpan, colSpan } = cellSpan(el);
  return { r0, c0, r1: r0 + rowSpan - 1, c1: c0 + colSpan - 1, rowSpan, colSpan };
}

/** True when any cell of the grid covers more than one track. */
export function hasMergedCells(elements, gridId) {
  return gridCells(elements, gridId).some((el) => {
    const { rowSpan, colSpan } = cellSpan(el);
    return rowSpan > 1 || colSpan > 1;
  });
}

/** True only for a live table frame — the invisible rectangle arrows bind to. */
export function isGridFrame(el, gridId) {
  if (!el || el.type !== "rectangle" || el.isDeleted) return false;
  const cd = el.customData;
  if (!cd || cd.frame !== true) return false;
  return gridId == null || cd.grid === gridId;
}

/** A fresh grid id, shaped like the ones buildGrid mints on its own. */
export function newGridId() {
  return nextId("grid");
}

/** Copy of `el` with `patch` applied and its version bumped (change detection). */
export function bumpElement(el, patch) {
  return {
    ...el,
    ...patch,
    version: (el.version || 0) + 1,
    versionNonce: randInt(2 ** 31),
    updated: Date.now(),
  };
}

/**
 * Visual bounds of one table: every live cell plus its title/subtitle texts.
 * Frames are ignored — otherwise a stale frame would feed its own size back in.
 * Returns null when the grid has no live cell.
 */
export function tableBounds(elements, gridId) {
  const list = elements || [];
  const cells = list.filter((el) => isGridCell(el, gridId));
  if (!cells.length) {
    // An ER class has no cells; its visible frame is the node bounds that hover
    // handles and connector bindings use. Look at deleted frames too: undoing a
    // delete or repairing a relation must be able to revive the same element.
    const frame = list.find(
      (el) =>
        el.type === "rectangle" &&
        el.customData?.grid === gridId &&
        el.customData?.frame === true &&
        el.customData?.class === true,
    );
    if (!frame) return null;
    return {
      left: round(frame.x),
      top: round(frame.y),
      right: round(frame.x + frame.width),
      bottom: round(frame.y + frame.height),
      width: round(frame.width),
      height: round(frame.height),
      centerX: round(frame.x + frame.width / 2),
      centerY: round(frame.y + frame.height / 2),
    };
  }
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const el of cells) {
    left = Math.min(left, el.x);
    top = Math.min(top, el.y);
    right = Math.max(right, el.x + el.width);
    bottom = Math.max(bottom, el.y + el.height);
  }
  for (const el of list) {
    if (el.type !== "text" || el.isDeleted) continue;
    const cd = el.customData;
    if (!cd || cd.grid !== gridId || (!cd.title && !cd.subtitle)) continue;
    left = Math.min(left, el.x);
    top = Math.min(top, el.y);
    right = Math.max(right, el.x + el.width);
    bottom = Math.max(bottom, el.y + el.height);
  }
  return {
    left: round(left),
    top: round(top),
    right: round(right),
    bottom: round(bottom),
    width: round(right - left),
    height: round(bottom - top),
    centerX: round((left + right) / 2),
    centerY: round((top + bottom) / 2),
  };
}

/**
 * Keep one table's frame on its bounds. Returns a new element array, or null when
 * nothing changed. `create` inserts the frame before the grid's first element so
 * it stays behind the cells; without it a missing frame is left alone (old boards
 * are migrated lazily, when a relation needs them, not on load).
 */
export function ensureGridFrame(elements, gridId, { create = false } = {}) {
  const list = elements || [];
  const bounds = tableBounds(list, gridId);
  if (!bounds) return null;

  // look at deleted elements too: the heal pass sees the scene including
  // tombstones, and a deleted frame must be reused under its own id instead of
  // being duplicated when its cells are still alive
  const existing = list.find(
    (el) => el.type === "rectangle" && el.customData?.frame === true && el.customData?.grid === gridId,
  );
  if (existing) {
    const patch = {};
    if (existing.isDeleted) patch.isDeleted = false;
    if (Math.abs(existing.x - bounds.left) > 0.5) patch.x = bounds.left;
    if (Math.abs(existing.y - bounds.top) > 0.5) patch.y = bounds.top;
    if (Math.abs(existing.width - bounds.width) > 0.5) patch.width = bounds.width;
    if (Math.abs(existing.height - bounds.height) > 0.5) patch.height = bounds.height;
    if (!Object.keys(patch).length) return null;
    return list.map((el) => (el === existing ? bumpElement(existing, patch) : el));
  }

  if (!create) return null;

  const frame = {
    ...base("rectangle", bounds.left, bounds.top, bounds.width, bounds.height, {
      id: `${gridId}-frame`,
      strokeColor: "transparent",
      backgroundColor: "transparent",
      strokeWidth: 1,
      roughness: 0,
      groupIds: [`g${gridId}`],
    }),
    updated: Date.now(),
    customData: { grid: gridId, frame: true },
  };
  const at = list.findIndex((el) => el.customData?.grid === gridId);
  const out = list.slice();
  out.splice(at < 0 ? list.length : at, 0, frame);
  return out;
}

export function buildGrid({
  columns = 3,
  rows = 4,
  width = 520,
  height = 220,
  color = "blue",
  headerRow = true,
  title,
  subtitle,
  gridId,
  idPrefix,
  colWidths,
  rowHeights,
} = {}) {
  const gid = gridId ?? nextId("grid");
  const meta = { grid: gid, color, headerRow };
  // one group for the whole grid: single click selects / drags the table as a unit
  const groupId = `g${gid}`;
  // A rebuild of an existing grid can pin element ids to the grid id + slot, so
  // the same cell keeps the same id when its size or position changes. Undo then
  // moves cells around instead of swapping in a second generation of cells.
  const pin = typeof idPrefix === "string" && idPrefix ? idPrefix : "";
  const idFor = pin ? (key) => `${pin}-${key}` : () => nextId("rect"[0]);
  const cols = clampInt(columns, 1, 20, 3);
  const lines = clampInt(rows, 1, 50, 4);
  // a track never goes below its minimum: a 9-column table cannot be 200px wide,
  // it grows to 9 x 40 instead of turning every column into an unreadable sliver
  const cardW = clampInt(Math.max(width, cols * GRID_MIN_COL_W), 80, 4000, 520);
  const cardH = clampInt(Math.max(height, lines * GRID_MIN_ROW_H), 40, 4000, 220);
  const palette = PALETTE[color] ?? PALETTE.gray;

  const titleText = title ? String(title).trim() : "";
  const subtitleText = subtitle ? String(subtitle).trim() : "";
  const titleH =
    (titleText ? TITLE_FONT * LINE_HEIGHT : 0) +
    (subtitleText ? SUBTITLE_FONT * LINE_HEIGHT + 2 : 0) +
    (titleText || subtitleText ? TITLE_GAP : 0);

  const elements = [];
  if (titleText) {
    const head = text(0, 0, titleText, TITLE_FONT, FONT_SANS, {
      roughness: 0,
      groupIds: [groupId],
      ...(pin ? { id: idFor("title") } : {}),
    });
    head.customData = { grid: gid, title: true };
    elements.push(head);
  }
  if (subtitleText) {
    const sub = text(0, titleText ? TITLE_FONT * LINE_HEIGHT : 0, subtitleText, SUBTITLE_FONT, FONT_SANS, {
      strokeColor: MUTED,
      roughness: 0,
      groupIds: [groupId],
      ...(pin ? { id: idFor("sub") } : {}),
    });
    sub.customData = { grid: gid, subtitle: true };
    elements.push(sub);
  }

  // sizes are optional: without them the grid is uniform, with them the shape
  // the user dragged out earlier survives a rebuild
  const colEdges = edgesOf(fitSizes(colWidths, cols, cardW, GRID_MIN_COL_W));
  const rowEdges = edgesOf(fitSizes(rowHeights, lines, cardH, GRID_MIN_ROW_H));

  for (let r = 0; r < lines; r += 1) {
    const header = headerRow && r === 0;
    for (let c = 0; c < cols; c += 1) {
      const x = colEdges[c];
      const y = titleH + rowEdges[r];
      const cell = rect(x, y, colEdges[c + 1] - colEdges[c], rowEdges[r + 1] - rowEdges[r], {
        strokeColor: header ? palette.stroke : RULE,
        backgroundColor: header ? palette.fill : "#ffffff",
        roughness: 0,
        strokeWidth: 1,
        groupIds: [groupId],
        ...(pin ? { id: idFor(`r${r}c${c}`) } : {}),
      });
      // cw/rh are the sizes this cell is *meant* to have: Excalidraw may grow a
      // container to fit its text, and a table with one column has no sibling to
      // compare against, so each cell remembers the tiling it was built with.
      cell.customData = { ...meta, rows: lines, cols, r, c, cw: cell.width, rh: cell.height };
      elements.push(cell);
    }
  }

  return { elements, width: cardW, height: titleH + cardH, columns: cols, rows: lines };
}

/* ------------------------------------------------------------ grid geometry */

const GRID_MIN_ROW_H = 24;
const GRID_MAX_ROW_H = 1200;
const GRID_MIN_COL_W = 40;
const GRID_MAX_COL_W = 1600;

/**
 * Cells built by this module remember the row height and column width they were
 * created (or resized) with, so a single-cell table can be put back on its
 * tiling even though it has no sibling to compare against.
 */
function remembersSize(cell) {
  return Number(cell.customData?.rh) > 0 && Number(cell.customData?.cw) > 0;
}

/**
 * Per-track sizes of one grid, in track order.
 *
 * A plain cell remembers its own row height / column width (`rh` in
 * `customData`); a merged cell also carries the size of every track it covers
 * (`rowSizes` / `colSizes`), captured when it was merged or last resized. This
 * is what keeps a whole-row merge, or a merge of the entire table, measurable:
 * otherwise every track it swallows loses the plain cell that described it.
 */
function trackSizes(elements, gridId, axis) {
  const rowsMode = axis === "row";
  const sizes = new Map();
  const put = (index, value) => {
    const size = Number(value);
    if (Number.isFinite(size) && size > 0 && !sizes.has(index)) sizes.set(index, round(size));
  };
  for (const cell of gridCells(elements, gridId)) {
    const cd = cell.customData ?? {};
    const { r0, c0, r1, c1 } = cellRange(cell);
    const start = rowsMode ? r0 : c0;
    const span = rowsMode ? r1 - r0 + 1 : c1 - c0 + 1;
    const saved = rowsMode ? cd.rowSizes : cd.colSizes;
    if (span > 1 && Array.isArray(saved) && saved.length === span && saved.every((n) => Number(n) > 0)) {
      saved.forEach((size, i) => put(start + i, size));
      continue;
    }
    if (span === 1) put(start, Number(rowsMode ? cd.rh : cd.cw) || (rowsMode ? cell.height : cell.width));
  }
  return sizes;
}

/** Sizes of the tracks in [from, to], or null when one of them is unknown. */
function trackRun(elements, gridId, axis, from, to) {
  const all = trackSizes(elements, gridId, axis);
  const run = [];
  for (let i = from; i <= to; i += 1) {
    if (!all.has(i)) return null;
    run.push(all.get(i));
  }
  return run;
}

/**
 * The value a majority of `values` agree on (rounded to 0.01); the median when
 * nothing has a majority. One mutant cell must not win against its siblings.
 */
function consensus(values) {
  const counts = new Map();
  for (const value of values) {
    const key = Math.round(value * 100) / 100;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const sorted = [...values].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  let best = null;
  let bestCount = 0;
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  const winners = [...counts].filter(([, count]) => count === bestCount);
  return winners.length === 1 ? best : median;
}

/**
 * Snap the cells of one grid back onto the tiling their siblings describe.
 *
 * Excalidraw grows a container when its bound text does not fit
 * (`redrawTextBoundingBox` in excalidraw: `if (metrics.height > maxContainerHeight)
 * mutateElement(container, { height: nextHeight })`), so typing a long value into
 * a narrow cell inflates that one cell and its row stops lining up with the rest.
 * Our table is the authority — a single cell growing is never intended — so the
 * deviating cell is put back on the row/column edges the other cells agree on.
 *
 * Returns the repaired element array, or null when the grid already lines up.
 */
export function snapGridTracks(elements, gridId) {
  const cells = gridCells(elements, gridId);
  if (cells.length < 2 && !cells.every(remembersSize)) return null;

  // Every track needs a size, but not every track needs a plain cell: a merged
  // cell remembers the sizes of the tracks it covers, so a whole-row (or even
  // whole-table) merge still leaves the grid measurable.
  const spans = cells.map((cell) => ({ cell, ...cellSpan(cell) }));
  const rowIntents = new Map();
  const colIntents = new Map();
  const push = (map, index, value) => {
    const size = Number(value);
    if (!Number.isFinite(size) || size <= 0) return;
    if (!map.has(index)) map.set(index, []);
    map.get(index).push(round(size));
  };
  for (const { cell, rowSpan, colSpan } of spans) {
    const cd = cell.customData ?? {};
    const r0 = cd.r | 0;
    const c0 = cd.c | 0;
    if (rowSpan > 1 && Array.isArray(cd.rowSizes) && cd.rowSizes.length === rowSpan) {
      cd.rowSizes.forEach((size, i) => push(rowIntents, r0 + i, size));
    }
    if (colSpan > 1 && Array.isArray(cd.colSizes) && cd.colSizes.length === colSpan) {
      cd.colSizes.forEach((size, i) => push(colIntents, c0 + i, size));
    }
    if (rowSpan === 1) push(rowIntents, r0, Number(cd.rh) || cell.height);
    if (colSpan === 1) push(colIntents, c0, Number(cd.cw) || cell.width);
  }
  const lastRow = Math.max(...spans.map(({ cell, rowSpan }) => (cell.customData.r | 0) + rowSpan - 1));
  const lastCol = Math.max(...spans.map(({ cell, colSpan }) => (cell.customData.c | 0) + colSpan - 1));
  const knownRows = trackSizes(elements, gridId, "row");
  const knownCols = trackSizes(elements, gridId, "col");

  const top = Math.min(...cells.map((cell) => cell.y));
  const left = Math.min(...cells.map((cell) => cell.x));
  const rowTop = new Map();
  const rowHeight = new Map();
  const colLeft = new Map();
  const colWidth = new Map();
  let cursor = top;
  for (let r = 0; r <= lastRow; r += 1) {
    const intents = rowIntents.get(r);
    const height = intents?.length ? consensus(intents) : knownRows.get(r);
    if (!height) return null;
    rowTop.set(r, cursor);
    rowHeight.set(r, height);
    cursor += height;
  }
  cursor = left;
  for (let c = 0; c <= lastCol; c += 1) {
    const intents = colIntents.get(c);
    const width = intents?.length ? consensus(intents) : knownCols.get(c);
    if (!width) return null;
    colLeft.set(c, cursor);
    colWidth.set(c, width);
    cursor += width;
  }

  let changed = false;
  const out = (elements || []).map((el) => {
    if (!isGridCell(el, gridId)) return el;
    const { r0, c0, r1, c1 } = cellRange(el);
    let width = 0;
    let height = 0;
    for (let c = c0; c <= c1; c += 1) width += colWidth.get(c) ?? 0;
    for (let r = r0; r <= r1; r += 1) height += rowHeight.get(r) ?? 0;
    const geometry = { x: colLeft.get(c0), y: rowTop.get(r0), width: round(width), height: round(height) };
    if (
      Math.abs(el.x - geometry.x) < 0.5 &&
      Math.abs(el.y - geometry.y) < 0.5 &&
      Math.abs(el.width - geometry.width) < 0.5 &&
      Math.abs(el.height - geometry.height) < 0.5
    ) {
      return el;
    }
    changed = true;
    return { ...el, ...geometry };
  });
  return changed ? out : null;
}

/**
 * Re-wrap / shrink the bound texts of one grid so each one stays inside its cell.
 * Typing into Excalidraw grows the text to whatever the editor used, which spills
 * out of a narrow or short cell; returns null when everything already fits.
 */
export function fitCellTexts(elements, gridId) {
  const cells = gridCells(elements, gridId);
  if (!cells.length) return null;
  const box = new Map(cells.map((cell) => [cell.id, cell]));
  let changed = false;
  const out = (elements || []).map((el) => {
    if (el.type !== "text" || el.isDeleted || !el.containerId) return el;
    const cell = box.get(el.containerId);
    if (!cell) return el;
    const spills =
      el.x < cell.x - 0.5 ||
      el.y < cell.y - 0.5 ||
      el.x + el.width > cell.x + cell.width + 0.5 ||
      el.y + el.height > cell.y + cell.height + 0.5;
    const next = spills ? refitCellText(el, cell, true) : el;
    // a label typed straight onto the canvas (double-click on a cell) is bound by
    // Excalidraw and knows nothing about the grid: stamp the slot on it, so every
    // later pass — save, peer patch, undo — can tell whose label it is
    const meta = el.customData || {};
    const slotStale = meta.grid !== gridId || meta.r !== cell.customData?.r || meta.c !== cell.customData?.c;
    const moved =
      next.text !== el.text ||
      next.fontSize !== el.fontSize ||
      next.x !== el.x ||
      next.y !== el.y ||
      next.width !== el.width ||
      next.height !== el.height;
    if (!slotStale && !moved) return el;
    changed = true;
    if (!slotStale) return next;
    return { ...next, customData: { ...meta, grid: gridId, r: cell.customData?.r, c: cell.customData?.c } };
  });
  return changed ? out : null;
}

/**
 * Bring a grid back to a consistent shape after anything touched it: first put
 * every cell back on the tiling (a cell that Excalidraw grew for its text must
 * not be allowed to warp its row), then shrink the texts into the restored
 * boxes. Returns null when the grid was already consistent.
 */
export function healGrid(elements, gridId) {
  // Two live cells in one slot is not a shape the grid model can describe: the
  // newer edit wins and the stale twin is tombstoned, so a race between two
  // updates can never leave a table that double-covers a cell.
  const deduped = dropDuplicateCells(elements, gridId) ?? elements;
  const covered = dropCoveredCells(deduped, gridId) ?? deduped;
  const filled = fillCoveredHoles(covered, gridId) ?? covered;
  const rebound = rebindOrphanTexts(filled, gridId) ?? filled;
  const merged = normalizeGridMeta(rebound, gridId) ?? rebound;
  const single = oneTextPerCell(merged, gridId) ?? merged;
  const snapped = snapGridTracks(single, gridId) ?? single;
  const fitted = fitCellTexts(snapped, gridId) ?? snapped;
  // an existing frame follows the new bounds; a missing one is not created here
  // (old boards migrate lazily, when a relation needs their frame)
  const framed = ensureGridFrame(fitted, gridId, { create: false }) ?? fitted;
  return framed === elements ? null : framed;
}

/**
 * A cell shows one label. When a merge, a paste or a peer patch leaves two texts
 * bound to the same cell they overlap and fight for the slot, so the label the
 * user made first stays and the rest are tombstoned (undo brings them back).
 */
function oneTextPerCell(elements, gridId) {
  const cells = new Set((elements || []).filter((el) => !el.isDeleted && isGridCell(el, gridId)).map((el) => el.id));
  if (!cells.size) return null;
  const seen = new Set();
  const losers = new Set();
  for (const el of elements || []) {
    if (el.isDeleted || el.type !== "text" || !el.containerId || !cells.has(el.containerId)) continue;
    if (seen.has(el.containerId)) losers.add(el.id);
    else seen.add(el.containerId);
  }
  if (!losers.size) return null;
  return elements.map((el) => (losers.has(el.id) ? bumpElement(el, { isDeleted: true }) : el));
}

/**
 * rows and cols are not independent facts: they are how many slots the cells
 * cover. An undo or a peer patch can restore only some cells of a rebuild, and
 * then one table claims two sizes at once. The geometry decides, the cells
 * follow it — color and header are copied from the majority for the same reason.
 */
function normalizeGridMeta(elements, gridId) {
  const cells = (elements || []).filter((el) => !el.isDeleted && isGridCell(el, gridId));
  if (cells.length < 2) return null;
  const rows = Math.max(...cells.map((el) => (el.customData.r | 0) + Math.max(1, cellSpan(el).rowSpan)));
  const cols = Math.max(...cells.map((el) => (el.customData.c | 0) + Math.max(1, cellSpan(el).colSpan)));
  const tally = (read) => {
    const counts = new Map();
    for (const el of cells) {
      const value = read(el);
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  };
  const color = tally((el) => el.customData.color);
  const headerRow = tally((el) => Boolean(el.customData.headerRow));
  let touched = false;
  const out = elements.map((el) => {
    if (el.isDeleted || !isGridCell(el, gridId)) return el;
    const cd = el.customData;
    if ((cd.rows | 0) === rows && (cd.cols | 0) === cols && cd.color === color && Boolean(cd.headerRow) === headerRow) return el;
    touched = true;
    return bumpElement(el, { customData: { ...cd, rows, cols, color, headerRow } });
  });
  return touched ? out : null;
}

/**
 * A cell that a rebuild replaced with a new id leaves its text behind: the
 * rectangle is gone under that id but the label still points at it. The text is
 * re-bound to the cell that owns its slot (or, for a label typed by hand with
 * no slot of its own, the cell it sits in) and that cell remembers the label,
 * instead of the text lingering as an orphan that never saves or renders again.
 */
function rebindOrphanTexts(elements, gridId) {
  const live = (elements || []).filter((el) => !el.isDeleted && el.type === "rectangle" && isGridCell(el, gridId));
  if (!live.length) return null;
  const byId = new Set(live.map((el) => el.id));
  const rebind = new Map();
  for (const el of elements || []) {
    if (el.isDeleted || el.type !== "text" || !el.containerId || byId.has(el.containerId)) continue;
    const r = el.customData?.r;
    const c = el.customData?.c;
    // Geometry decides. A slot number alone is not proof of ownership: every
    // table has a cell at r0c0, so a slot-only match let each grid's heal steal
    // the other's label and hand it back on the next pass (two heals, one text,
    // versions climbing forever, the label always bound to the wrong table).
    const cx = el.x + el.width / 2;
    const cy = el.y + el.height / 2;
    const inside = live.filter(
      (cell) => cx >= cell.x - 1 && cx <= cell.x + cell.width + 1 && cy >= cell.y - 1 && cy <= cell.y + cell.height + 1,
    );
    const sameSlot = (cell) => (cell.customData.r | 0) === r && (cell.customData.c | 0) === c;
    const host =
      inside.find(sameSlot) ??
      inside[0] ??
      // nothing contains it: only take it by slot when the label itself claims
      // this grid, so a text left between two tables is not adopted at random
      (typeof r === "number" && typeof c === "number" && el.customData?.grid === gridId
        ? live.find(sameSlot)
        : null);
    if (host) rebind.set(el.id, host);
  }
  if (!rebind.size) return null;
  const held = new Map();
  for (const [textId, host] of rebind) {
    const list = held.get(host.id) ?? [];
    list.push(textId);
    held.set(host.id, list);
  }
  return elements.map((el) => {
    const host = rebind.get(el.id);
    if (host) {
      return bumpElement(el, {
        containerId: host.id,
        customData: { ...el.customData, grid: host.customData.grid, r: host.customData.r, c: host.customData.c },
      });
    }
    const ids = held.get(el.id);
    if (!ids) return el;
    const boundElements = (el.boundElements || []).filter((b) => b.type !== "text");
    return bumpElement(el, { boundElements: [...boundElements, ...ids.map((id) => ({ type: "text", id }))] });
  });
}

/**
 * A grid with a merged cell always tiles it: no slot inside the block's bounds
 * can be empty, because a person cannot delete one interior cell of a table.
 * A rebuild that shrank a span, a peer patch or an undo can still leave a hole
 * (the uncovered slot has no cell any more), so put a plain cell back there.
 * A grid without merges is left alone: its cells are the user's to keep.
 */
function fillCoveredHoles(elements, gridId) {
  const cells = (elements || []).filter((el) => isGridCell(el, gridId));
  const spans = cells.filter((el) => {
    const { rowSpan, colSpan } = cellSpan(el);
    return rowSpan > 1 || colSpan > 1;
  });
  if (!spans.length) return null;
  const metrics = gridMetrics(elements, gridId);
  if (!metrics) return null;
  const covered = new Set();
  for (const el of cells) {
    const { r0, c0, r1, c1 } = cellRange(el);
    for (let r = r0; r <= r1; r += 1) for (let c = c0; c <= c1; c += 1) covered.add(`${r}:${c}`);
  }
  const template = cells.find((el) => {
    const { rowSpan, colSpan } = cellSpan(el);
    return rowSpan === 1 && colSpan === 1;
  }) ?? cells[0];
  const base = { ...template.customData };
  delete base.rowSpan;
  delete base.colSpan;
  delete base.rowSizes;
  delete base.colSizes;
  const extra = [];
  // a hole is usually the cell that was there before (an undo, a shrunken
  // span) rather than a new slot: reviving the tombstone keeps its id, so the
  // text bound to it comes back with it instead of being orphaned
  const ghosts = (elements || []).filter(
    (el) => el.isDeleted && el.type === "rectangle" && el.customData?.grid === gridId && typeof el.customData.r === "number",
  );
  const revived = new Map();
  const revivedTexts = [];
  const reviveCell = (ghost, row, col) => {
    const sized = { x: round(col.left), y: round(row.top), width: round(col.width), height: round(row.height) };
    revived.set(ghost.id, bumpElement(ghost, {
      isDeleted: false,
      ...sized,
      customData: { ...ghost.customData, cw: round(col.width), rh: round(row.height) },
    }));
    for (const text of elements) {
      if (text.isDeleted && text.type === "text" && text.containerId === ghost.id) {
        revivedTexts.push(bumpElement(text, { isDeleted: false, containerId: ghost.id }));
      }
    }
  };
  for (const row of metrics.rows) {
    for (const col of metrics.cols) {
      if (covered.has(`${row.r}:${col.c}`)) continue;
      const ghost = ghosts.find((el) => !revived.has(el.id) && (el.customData.r | 0) === row.r && (el.customData.c | 0) === col.c);
      if (ghost) {
        reviveCell(ghost, row, col);
        continue;
      }
      extra.push({
        ...template,
        id: nextId("rect"[0]),
        x: round(col.left),
        y: round(row.top),
        width: round(col.width),
        height: round(row.height),
        seed: randInt(2 ** 31),
        version: 1,
        versionNonce: randInt(2 ** 31),
        updated: Date.now(),
        boundElements: null,
        customData: { ...base, r: row.r, c: col.c, cw: round(col.width), rh: round(row.height) },
      });
    }
  }
  if (!extra.length && !revived.size) return null;
  const kept = elements.map((el) => revived.get(el.id) ?? el);
  return [...kept.filter((el) => !revivedTexts.some((text) => text.id === el.id)), ...revivedTexts, ...extra];
}

/**
 * A merged cell covers its slots. A plain cell left alive inside that span is
 * not a table any longer: two cells double-cover the block, so the covered one
 * is tombstoned (with its text) and the span wins. Same for a smaller merge that
 * sits inside a bigger one. Without this, a rebuild, a peer patch or an undo can
 * leave the old cells of a merge alive next to the block that swallowed them.
 */
function dropCoveredCells(elements, gridId) {
  const cells = (elements || []).filter((el) => isGridCell(el, gridId));
  const spans = cells
    .map((el) => ({ el, ...cellSpan(el) }))
    .filter((entry) => entry.rowSpan > 1 || entry.colSpan > 1)
    .sort((a, b) => b.el.width * b.el.height - a.el.width * a.el.height || (b.el.version || 0) - (a.el.version || 0));
  if (!spans.length) return null;
  const kept = [];
  const losers = new Set();
  for (const entry of spans) {
    const r0 = entry.el.customData.r | 0;
    const c0 = entry.el.customData.c | 0;
    const r1 = r0 + entry.rowSpan - 1;
    const c1 = c0 + entry.colSpan - 1;
    const swallowed = kept.some((host) => r0 >= host.r0 && r1 <= host.r1 && c0 >= host.c0 && c1 <= host.c1);
    if (swallowed) losers.add(entry.el.id);
    else kept.push({ host: entry.el, r0, c0, r1, c1 });
  }
  for (const el of cells) {
    const { rowSpan, colSpan } = cellSpan(el);
    if (rowSpan > 1 || colSpan > 1) continue;
    const r = el.customData.r | 0;
    const c = el.customData.c | 0;
    if (kept.some((host) => host.host.id !== el.id && r >= host.r0 && r <= host.r1 && c >= host.c0 && c <= host.c1)) {
      losers.add(el.id);
    }
  }
  if (!losers.size) return null;
  return elements.map((el) => {
    if (losers.has(el.id)) return bumpElement(el, { isDeleted: true, containerId: null });
    if (el.type === "text" && el.containerId && losers.has(el.containerId)) return bumpElement(el, { isDeleted: true, containerId: null });
    return el;
  });
}

/** Tombstone every live cell that shares a slot with a newer one. */
function dropDuplicateCells(elements, gridId) {
  const groups = new Map();
  for (const el of elements || []) {
    if (!isGridCell(el, gridId)) continue;
    const key = `${el.customData.r | 0}:${el.customData.c | 0}`;
    const list = groups.get(key) ?? [];
    list.push(el);
    groups.set(key, list);
  }
  const losers = new Set();
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const [keep] = [...list].sort((a, b) => (b.version || 0) - (a.version || 0) || b.width * b.height - a.width * a.height);
    for (const el of list) if (el !== keep) losers.add(el.id);
  }
  if (!losers.size) return null;
  return elements.map((el) => {
    if (losers.has(el.id)) return bumpElement(el, { isDeleted: true });
    if (el.type === "text" && el.containerId && losers.has(el.containerId)) return bumpElement(el, { isDeleted: true });
    return el;
  });
}

/** Rectangle cells of one grid, deleted ones excluded; the frame is not a cell. */
function gridCells(elements, gridId) {
  return (elements || []).filter((el) => isGridCell(el, gridId));
}

/**
 * Row heights / column widths of a grid, derived from the cells themselves:
 * the grid carries no size metadata, so its geometry is the only truth — and a
 * table the user resized by hand still reports real numbers.
 */
export function gridMetrics(elements, gridId) {
  const cells = gridCells(elements, gridId);
  if (!cells.length) return null;
  const rowTop = new Map();
  const rowBottom = new Map();
  const colLeft = new Map();
  const colRight = new Map();
  for (const cell of cells) {
    // a merged cell owns the tracks it starts on and ends on, not the ones it
    // covers in between: its full height must not be read as one row's height
    const { r0, c0, r1, c1 } = cellRange(cell);
    rowTop.set(r0, Math.min(rowTop.get(r0) ?? Infinity, cell.y));
    rowBottom.set(r1, Math.max(rowBottom.get(r1) ?? -Infinity, cell.y + cell.height));
    colLeft.set(c0, Math.min(colLeft.get(c0) ?? Infinity, cell.x));
    colRight.set(c1, Math.max(colRight.get(c1) ?? -Infinity, cell.x + cell.width));
  }
  // A merge that swallowed every cell of a track leaves no outside cell to
  // measure it; the merged cell's own per-track sizes fill those holes.
  for (const cell of cells) {
    const cd = cell.customData ?? {};
    const { r0, c0, r1, c1 } = cellRange(cell);
    if (r1 > r0 && Array.isArray(cd.rowSizes) && cd.rowSizes.length === r1 - r0 + 1) {
      let cursor = rowTop.get(r0) ?? cell.y;
      cd.rowSizes.forEach((size, i) => {
        if (!(Number(size) > 0)) return;
        rowTop.set(r0 + i, round(cursor));
        rowBottom.set(r0 + i, round(cursor + Number(size)));
        cursor += Number(size);
      });
    }
    if (c1 > c0 && Array.isArray(cd.colSizes) && cd.colSizes.length === c1 - c0 + 1) {
      let cursor = colLeft.get(c0) ?? cell.x;
      cd.colSizes.forEach((size, i) => {
        if (!(Number(size) > 0)) return;
        colLeft.set(c0 + i, round(cursor));
        colRight.set(c0 + i, round(cursor + Number(size)));
        cursor += Number(size);
      });
    }
  }
  const rows = [...rowTop.keys()]
    .sort((a, b) => a - b)
    .map((r) => ({ r, top: round(rowTop.get(r)), height: round(rowBottom.get(r) - rowTop.get(r)) }));
  const cols = [...colLeft.keys()]
    .sort((a, b) => a - b)
    .map((c) => ({ c, left: round(colLeft.get(c)), width: round(colRight.get(c) - colLeft.get(c)) }));
  const left = cols.length ? cols[0].left : 0;
  const top = rows.length ? rows[0].top : 0;
  const right = cols.length ? cols[cols.length - 1].left + cols[cols.length - 1].width : 0;
  const bottom = rows.length ? rows[rows.length - 1].top + rows[rows.length - 1].height : 0;
  return {
    rows,
    cols,
    bounds: { left, top, right, bottom, width: round(right - left), height: round(bottom - top) },
  };
}

/** Cell text after its cell moved or changed width: rewrapped and centred. */
function refitCellText(el, box, rewrap) {
  const family = el.fontFamily ?? FONT_SANS;
  const padX = Math.min(CELL_PAD_X, Math.max(4, box.width * 0.12));
  const maxWidth = Math.max(8, box.width - padX * 2);
  // Excalidraw re-lays a bound label out of `originalText` on its own after our
  // write (it re-wraps it and centres the result by that measurement), so a label
  // whose `text` we broke into lines has to carry those lines in `originalText`
  // too — otherwise its pass puts a two-line label where a one-line one belongs
  // and the text hangs out of the cell. The pristine string keeps its home in
  // customData.full, which is what a later refit re-wraps from.
  const source = el.customData?.full ?? el.originalText ?? el.text ?? "";
  let fontSize = el.fontSize || CELL_FONT;
  let width = el.width;
  let height = el.height;
  let value = el.text;
  if (rewrap) {
    // the preferred size follows the cell height, so widening a column grows the text back
    const preferred = Math.max(8, Math.min(20, Math.round(box.height * 0.36)));
    const fitted = fitTextToBox(source, maxWidth, Math.max(8, box.height), preferred, family);
    fontSize = fitted.fontSize;
    const lines = fitted.lines;
    width = round(maxWidth);
    height = round(lines.length * fontSize * LINE_HEIGHT);
    // Excalidraw re-wraps a bound label from `originalText` itself, with its own
    // measurement, on the next pass; giving it its own line breaks here is what
    // made the label and the canvas disagree (a two-line label centred as if it
    // were one line). Keep the run as typed and let it own the breaks: the size
    // we picked is still the one that makes its wrap fit the cell.
    value = source;
  }
  return {
    ...el,
    x: round(box.x + (box.width - width) / 2),
    y: round(box.y + (box.height - height) / 2),
    width: round(width),
    height: round(height),
    text: value,
    originalText: value,
    ...(value !== el.text || el.customData?.full ? { customData: { ...el.customData, full: source } } : {}),
    fontSize,
    // a repair has to outrank the copy the store already holds, or Excalidraw
    // keeps its own layout (it only takes elements whose version is newer)
    version: (el.version || 1) + 1,
    versionNonce: randInt(1e9),
    updated: Date.now(),
  };
}

function resizeTrack(elements, gridId, { axis, index, size, min, max, rewrap = true }) {
  const rowsMode = axis === "row";
  const metrics = gridMetrics(elements, gridId);
  const track = metrics ? (rowsMode ? metrics.rows : metrics.cols) : [];
  const current = track.find((t) => (rowsMode ? t.r : t.c) === index);
  if (!current) return { elements, changed: 0, size: null, previous: null };

  const previous = rowsMode ? current.height : current.width;
  const wanted = Number(size);
  const next = round(
    Math.max(min, Math.min(max, Number.isFinite(wanted) && wanted > 0 ? wanted : previous)),
  );
  if (Math.abs(next - previous) < 0.5) return { elements, changed: 0, size: previous, previous };

  const delta = round(next - previous);
  const cells = gridCells(elements, gridId);
  const boxes = new Map();
  for (const cell of cells) {
    // a merged cell takes the drag when the resized track is one of its own:
    // the track it starts on gets the new size, one it covers stretches by delta
    const { r0, c0, r1, c1 } = cellRange(cell);
    const from = rowsMode ? r0 : c0;
    const to = rowsMode ? r1 : c1;
    const box = { x: cell.x, y: cell.y, width: cell.width, height: cell.height };
    if (index >= from && index <= to) {
      // the cell keeps whatever size it had and takes the track's delta: for a
      // plain cell that lands on `next`, for a merged one it stretches by delta
      if (rowsMode) box.height = cell.height + delta;
      else box.width = cell.width + delta;
    } else if (from > index) {
      if (rowsMode) box.y = cell.y + delta;
      else box.x = cell.x + delta;
    }
    if (box.x !== cell.x || box.y !== cell.y || box.width !== cell.width || box.height !== cell.height) {
      boxes.set(cell.id, box);
    }
  }
  if (!boxes.size) return { elements, changed: 0, size: previous, previous };

  const cellById = new Map(cells.map((el) => [el.id, el]));
  const now = Date.now();
  let changed = 0;
  const out = (elements || []).map((el) => {
    const box = boxes.get(el.id);
    if (box) {
      changed += 1;
      // the track that was resized remembers its new size; a shifted cell keeps its own
      const moved = box.width !== el.width ? { cw: box.width } : box.height !== el.height ? { rh: box.height } : null;
      // a merged cell also has to remember the track inside it, or the per-track
      // memory it carries would put the old size back on the next heal
      const span = cellRange(el);
      const count = rowsMode ? span.r1 - span.r0 + 1 : span.c1 - span.c0 + 1;
      const start = rowsMode ? span.r0 : span.c0;
      let sizes = null;
      if (count > 1 && index >= start && index < start + count) {
        const key = rowsMode ? "rowSizes" : "colSizes";
        const saved = el.customData?.[key];
        sizes = Array.isArray(saved) && saved.length === count ? [...saved] : null;
        if (!sizes) {
          const known = trackSizes(elements, gridId, axis);
          sizes = [];
          for (let i = 0; i < count; i += 1) {
            sizes.push(known.get(start + i) ?? round((rowsMode ? el.height : el.width) / count));
          }
        }
        sizes[index - start] = next;
      }
      const patch = moved || sizes ? { ...moved, ...(sizes ? { [rowsMode ? "rowSizes" : "colSizes"]: sizes } : {}) } : null;
      return {
        ...el,
        ...box,
        ...(patch && el.customData ? { customData: { ...el.customData, ...patch } } : {}),
        version: (el.version || 1) + 1,
        versionNonce: randInt(1e9),
        updated: now,
      };
    }
    if (!el.isDeleted && el.type === "text" && el.containerId && boxes.has(el.containerId)) {
      const cell = cellById.get(el.containerId);
      const nextBox = boxes.get(el.containerId);
      // a column change always re-wraps; a row change only has to when the track
      // got shorter than the text it holds, otherwise a label sized for the old
      // height is re-centred into a cell it no longer fits (and Excalidraw then
      // keeps it there, because our own fit pass only runs on later changes)
      const taller = el.height > nextBox.height + 0.5;
      const patched = refitCellText(el, nextBox, rewrap && (nextBox.width !== cell.width || taller));
      changed += 1;
      return { ...patched, version: (el.version || 1) + 1, versionNonce: randInt(1e9), updated: now };
    }
    return el;
  });
  return { elements: out, changed, size: next, previous };
}

/* ------------------------------------------------------------ merge / split */

/**
 * Merge the cells covering one rectangular range of tracks into a single cell.
 *
 * The top-left cell survives (same id, so its text stays bound); the cells it
 * swallows are removed together with their texts. A merge is refused when the
 * range is not fully tiled by whole cells, or when any row/column inside it
 * would be left without a plain cell to describe its size — the table's
 * geometry is derived from its cells, so a track with no witness has no size.
 */
export function mergeGridRange(elements, gridId, range) {
  const list = elements || [];
  const cells = gridCells(list, gridId);
  const r0 = Math.min(Number(range?.r0) | 0, Number(range?.r1) | 0);
  const r1 = Math.max(Number(range?.r0) | 0, Number(range?.r1) | 0);
  const c0 = Math.min(Number(range?.c0) | 0, Number(range?.c1) | 0);
  const c1 = Math.max(Number(range?.c0) | 0, Number(range?.c1) | 0);
  if (r1 <= r0 && c1 <= c0) return { elements: list, changed: 0, reason: "single" };

  const touching = cells.filter((cell) => {
    const span = cellRange(cell);
    return span.r1 >= r0 && span.r0 <= r1 && span.c1 >= c0 && span.c0 <= c1;
  });
  const inside = touching.filter((cell) => {
    const span = cellRange(cell);
    return span.r0 >= r0 && span.r1 <= r1 && span.c0 >= c0 && span.c1 <= c1;
  });
  // a range only merges when nothing pokes out of it: half a neighbour would leave a hole
  if (!inside.length || inside.length !== touching.length) return { elements: list, changed: 0, reason: "range" };

  const cover = new Set();
  for (const cell of inside) {
    const span = cellRange(cell);
    for (let r = span.r0; r <= span.r1; r += 1) {
      for (let c = span.c0; c <= span.c1; c += 1) cover.add(`${r}:${c}`);
    }
  }
  for (let r = r0; r <= r1; r += 1) {
    for (let c = c0; c <= c1; c += 1) {
      if (!cover.has(`${r}:${c}`)) return { elements: list, changed: 0, reason: "range" };
    }
  }

  const rowSizes = trackRun(list, gridId, "row", r0, r1);
  const colSizes = trackRun(list, gridId, "col", c0, c1);
  if (!rowSizes) return { elements: list, changed: 0, reason: "row" };
  if (!colSizes) return { elements: list, changed: 0, reason: "col" };

  const left = Math.min(...inside.map((el) => el.x));
  const top = Math.min(...inside.map((el) => el.y));
  const right = Math.max(...inside.map((el) => el.x + el.width));
  const bottom = Math.max(...inside.map((el) => el.y + el.height));
  const host =
    inside.find((el) => {
      const span = cellRange(el);
      return span.r0 === r0 && span.c0 === c0;
    }) ?? inside[0];
  const drop = new Set(inside.filter((el) => el.id !== host.id).map((el) => el.id));
  // The swallowed cells and their texts are tombstoned, never removed: the save
  // path merges boards by keeping elements it was not sent, so an element that
  // simply disappears here would come back on reload or from the other tab.
  const dropText = new Set(
    list.filter((el) => el.type === "text" && el.containerId && drop.has(el.containerId)).map((el) => el.id),
  );

  const merged = bumpElement(host, {
    x: round(left),
    y: round(top),
    width: round(right - left),
    height: round(bottom - top),
    customData: {
      ...host.customData,
      r: r0,
      c: c0,
      rowSpan: r1 - r0 + 1,
      colSpan: c1 - c0 + 1,
      cw: round(right - left),
      rh: round(bottom - top),
      rowSizes,
      colSizes,
    },
  });
  // The words of the top-left cell win; when that cell is empty but the range
  // is growing an existing merged block, the block's own words follow it up to
  // the new host instead of vanishing.
  const textIn = (cellIdValue) =>
    list.find((el) => el.type === "text" && !el.isDeleted && el.containerId === cellIdValue);
  const donor =
    (textIn(host.id) && host) ||
    inside
      .filter((el) => {
        const span = cellRange(el);
        return span.r1 > span.r0 || span.c1 > span.c0;
      })
      .sort((a, b) => a.customData.r - b.customData.r || a.customData.c - b.customData.c)
      .find((el) => textIn(el.id));
  const hostText = donor ? textIn(donor.id) : null;
  const centred = hostText
    ? bumpElement(hostText, { ...refitCellText(hostText, merged, true), containerId: merged.id })
    : null;

  const out = [];
  for (const el of list) {
    if (el.id === host.id) {
      out.push(merged);
      continue;
    }
    if (el.id === centred?.id) {
      out.push(centred);
      continue;
    }
    if (drop.has(el.id)) {
      out.push(bumpElement(el, { isDeleted: true, containerId: null }));
      continue;
    }
    if (dropText.has(el.id)) {
      out.push(bumpElement(el, { isDeleted: true, containerId: null }));
      continue;
    }
    out.push(el);
  }
  return { elements: healGrid(out, gridId) ?? out, changed: 1, cellId: merged.id };
}

/** Split a merged cell back into the plain cells of its tracks. */
export function splitGridCell(elements, gridId, cellId) {
  const list = dropDuplicateCells(elements || [], gridId) ?? (elements || []);
  const cell = gridCells(list, gridId).find((el) => el.id === cellId);
  if (!cell) return { elements: list, changed: 0, reason: "missing" };
  const { rowSpan, colSpan } = cellSpan(cell);
  if (rowSpan <= 1 && colSpan <= 1) return { elements: list, changed: 0, reason: "single" };
  const metrics = gridMetrics(list, gridId);
  if (!metrics) return { elements: list, changed: 0, reason: "missing" };
  const { r0, c0, r1, c1 } = cellRange(cell);
  const cd = cell.customData ?? {};
  // The merged cell carries the size of every track it covers; fall back to the
  // grid metrics for cells merged before that memory existed.
  const savedRows =
    Array.isArray(cd.rowSizes) && cd.rowSizes.length === rowSpan && cd.rowSizes.every((n) => Number(n) > 0)
      ? cd.rowSizes.map(Number)
      : null;
  const savedCols =
    Array.isArray(cd.colSizes) && cd.colSizes.length === colSpan && cd.colSizes.every((n) => Number(n) > 0)
      ? cd.colSizes.map(Number)
      : null;
  let rows = metrics.rows.filter((row) => row.r >= r0 && row.r <= r1);
  let cols = metrics.cols.filter((col) => col.c >= c0 && col.c <= c1);
  if (savedRows) {
    let cursor = Math.min(cell.y, rows[0]?.top ?? cell.y);
    rows = savedRows.map((height, i) => {
      const entry = { r: r0 + i, top: round(cursor), height: round(height) };
      cursor += height;
      return entry;
    });
  }
  if (savedCols) {
    let cursor = Math.min(cell.x, cols[0]?.left ?? cell.x);
    cols = savedCols.map((width, i) => {
      const entry = { c: c0 + i, left: round(cursor), width: round(width) };
      cursor += width;
      return entry;
    });
  }
  if (rows.length !== rowSpan || cols.length !== colSpan) return { elements: list, changed: 0, reason: "range" };

  const groupIds = cell.groupIds?.length ? cell.groupIds : [`g${gridId}`];
  const plainCd = (source, r, c, width, height) => {
    const next = { ...source, r, c, cw: round(width), rh: round(height) };
    delete next.rowSpan;
    delete next.colSpan;
    delete next.rowSizes;
    delete next.colSizes;
    return next;
  };
  // Cells swallowed by an earlier merge are still in the scene as tombstones.
  // Reviving them (same ids, same text binding) is what keeps undo/redo and a
  // reload from duplicating the cell that the split is bringing back.
  const tombstones = new Map();
  for (const el of list) {
    if (el.type !== "rectangle" || !el.isDeleted) continue;
    const other = el.customData;
    if (!other || other.grid !== gridId || !Number.isFinite(other.r) || !Number.isFinite(other.c)) continue;
    const r = other.r | 0;
    const c = other.c | 0;
    if (r < r0 || r > r1 || c < c0 || c > c1) continue;
    const key = `${r}:${c}`;
    if (!tombstones.has(key)) tombstones.set(key, el);
  }
  const liveText = (cellIdValue) => list.find((el) => el.type === "text" && !el.isDeleted && el.containerId === cellIdValue);
  const leftoverText = (dead) => {
    const bound = Array.isArray(dead.boundElements) ? dead.boundElements : [];
    return bound.filter((entry) => !list.some((el) => el.id === entry.id && el.type === "text" && el.isDeleted));
  };

  const fresh = [];
  const hostText = liveText(cell.id);
  let first = true;
  for (const row of rows) {
    for (const col of cols) {
      const box = {
        x: round(col.left),
        y: round(row.top),
        width: round(col.width),
        height: round(row.height),
      };
      if (first) {
        const revived = bumpElement(cell, { ...box, customData: plainCd(cd, row.r, col.c, box.width, box.height) });
        fresh.push(revived);
        if (hostText) {
          fresh.push(bumpElement(hostText, refitCellText(hostText, { ...box }, true)));
        }
        first = false;
        continue;
      }
      const found = tombstones.get(`${row.r}:${col.c}`);
      // Only a tombstone that still describes *this* box is the cell the split
      // is bringing back. One left by an earlier generation (a row or column
      // dropped since, a merge whose tracks moved) carries stale geometry and
      // reviving it would put a cell back where the table no longer has a slot.
      const dead =
        found &&
        Math.abs(found.x - box.x) <= 1.5 &&
        Math.abs(found.y - box.y) <= 1.5 &&
        Math.abs(found.width - box.width) <= 1.5 &&
        Math.abs(found.height - box.height) <= 1.5
          ? found
          : null;
      if (dead) {
        fresh.push(
          bumpElement(dead, {
            ...box,
            isDeleted: false,
            groupIds,
            boundElements: leftoverText(dead),
            customData: plainCd(dead.customData ?? {}, row.r, col.c, box.width, box.height),
          }),
        );
        continue;
      }
      fresh.push({
        ...cell,
        ...box,
        id: nextId("rect"[0]),
        groupIds,
        seed: randInt(2 ** 31),
        boundElements: null,
        version: 1,
        versionNonce: randInt(2 ** 31),
        updated: Date.now(),
        customData: plainCd(cd, row.r, col.c, box.width, box.height),
      });
    }
  }

  const added = new Set(fresh.map((el) => el.id));
  const out = [];
  for (const el of list) {
    if (el.id === cell.id) {
      out.push(...fresh);
      continue;
    }
    if (added.has(el.id)) continue;
    out.push(el);
  }
  return { elements: healGrid(out, gridId) ?? out, changed: 1, cellIds: fresh.map((el) => el.id) };
}

/**
 * Re-apply merge spans to a freshly rebuilt grid: cells that were merged keep
 * their single element (and its text) instead of coming back as loose cells.
 * `rects` are given in the new track numbering.
 */
export function applySpanRects(cells, gridId, rects) {
  let out = cells || [];
  for (const rect of rects || []) {
    const r0 = Number(rect?.r) | 0;
    const c0 = Number(rect?.c) | 0;
    const rowSpan = Number(rect?.rowSpan) > 1 ? Number(rect.rowSpan) | 0 : 1;
    const colSpan = Number(rect?.colSpan) > 1 ? Number(rect.colSpan) | 0 : 1;
    if (rowSpan <= 1 && colSpan <= 1) continue;
    const r1 = r0 + rowSpan - 1;
    const c1 = c0 + colSpan - 1;
    const inside = out.filter((el) => {
      if (!isGridCell(el, gridId)) return false;
      const r = el.customData.r | 0;
      const c = el.customData.c | 0;
      return r >= r0 && r <= r1 && c >= c0 && c <= c1;
    });
    if (inside.length !== rowSpan * colSpan) continue;
    const left = Math.min(...inside.map((el) => el.x));
    const top = Math.min(...inside.map((el) => el.y));
    const right = Math.max(...inside.map((el) => el.x + el.width));
    const bottom = Math.max(...inside.map((el) => el.y + el.height));
    const host = inside.find((el) => (el.customData.r | 0) === r0 && (el.customData.c | 0) === c0) ?? inside[0];
    // every covered track is a plain cell right now, so its size can be read
    // before the merge hides it
    const rowSizes = [];
    const colSizes = [];
    for (let i = 0; i < rowSpan; i += 1) {
      rowSizes.push(round(inside.find((el) => (el.customData.r | 0) === r0 + i)?.height ?? 0));
    }
    for (let i = 0; i < colSpan; i += 1) {
      colSizes.push(round(inside.find((el) => (el.customData.c | 0) === c0 + i)?.width ?? 0));
    }
    const merged = bumpElement(host, {
      x: round(left),
      y: round(top),
      width: round(right - left),
      height: round(bottom - top),
      customData: {
        ...host.customData,
        r: r0,
        c: c0,
        rowSpan,
        colSpan,
        cw: round(right - left),
        rh: round(bottom - top),
        rowSizes,
        colSizes,
      },
    });
    const dropped = new Set(inside.filter((el) => el.id !== host.id).map((el) => el.id));
    const hostText = out.find((el) => el.type === "text" && !el.isDeleted && el.containerId === host.id);
    const centred = hostText ? { ...bumpElement(hostText, refitCellText(hostText, merged, true)) } : null;
    out = out.filter((el) => {
      if (el.type === "text" && el.containerId && dropped.has(el.containerId)) return false;
      return el.id === host.id || el.id === centred?.id || !inside.includes(el);
    });
    out = out.map((el) => (el.id === host.id ? merged : el.id === centred?.id ? centred : el));
  }
  return out;
}

/**
 * Grow/shrink one row: rows below shift, that row's text stays centred.
 * `rewrap: false` skips the text measuring pass — used for live previews, where
 * only the final size needs properly rewrapped text.
 */
export function resizeGridRow(elements, gridId, r, height, { rewrap = true } = {}) {
  return resizeTrack(elements, gridId, {
    axis: "row",
    index: Number(r) | 0,
    size: height,
    min: GRID_MIN_ROW_H,
    max: GRID_MAX_ROW_H,
    rewrap,
  });
}

/** Grow/shrink one column: columns to the right shift, text rewraps. */
export function resizeGridColumn(elements, gridId, c, width, { rewrap = true } = {}) {
  return resizeTrack(elements, gridId, {
    axis: "col",
    index: Number(c) | 0,
    size: width,
    min: GRID_MIN_COL_W,
    max: GRID_MAX_COL_W,
    rewrap,
  });
}

export { PALETTE };
export { rect as makeRect, line as makeLine, text as makeText, measure as measureText };
