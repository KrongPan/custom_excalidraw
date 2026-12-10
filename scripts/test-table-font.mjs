#!/usr/bin/env node
/**
 * scripts/test-table-font.mjs — a label keeps its look across a table rebuild.
 *
 * Pure model, no browser and no server: build a table, restyle a few labels the
 * way the text toolbar does, rebuild the table the way the update button, a row
 * or column resize, an insert/remove, or a merge does, and assert every label
 * still carries the same font family, size, alignment and colour.
 *
 *   node scripts/test-table-font.mjs
 */

import assert from "node:assert/strict";
import {
  attachCellText,
  buildGrid,
  cellSpan,
  cellTexts,
  gridMetrics,
  healGrid,
  isGridCell,
  mergeGridRange,
  resizeGridColumn,
  resizeGridRow,
  textStyle,
} from "../app/src/table.js";

const fails = [];
let passed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (error) {
    fails.push(name);
    console.log(`FAIL  ${name} — ${error.message}`);
  }
}

const MONO = 3;
const BOLD_SIZE = 20;
const CUSTOM = {
  fontFamily: MONO,
  fontSize: BOLD_SIZE,
  textAlign: "center",
  verticalAlign: "top",
  strokeColor: "#c92a2a",
};

function build(columns, rows) {
  const { elements } = buildGrid({ columns, rows, width: 520, height: 260, color: "blue", headerRow: true });
  const gridId = elements.filter((el) => isGridCell(el)).at(0).customData.grid;
  return { elements, gridId };
}

/** Put a label in a few cells, the way typing into the editor does. */
function fill(elements, gridId, values) {
  const out = [...elements];
  const cells = out.filter((el) => isGridCell(el, gridId) && !el.isDeleted);
  for (const [slot, value] of Object.entries(values)) {
    const [r, c] = slot.split(":").map(Number);
    const cell = cells.find((el) => el.customData.r === r && el.customData.c === c);
    if (!cell) continue;
    out.push(
      attachCellText(cell, value, {
        groupIds: cell.groupIds ?? [],
        customData: { grid: gridId, r, c },
        id: `${cell.id}-t`,
      }),
    );
  }
  return out;
}

/** The same collection the rebuild does, then restyle the found labels. */
function restyle(elements, gridId, slots, style) {
  const byId = new Map(elements.map((el) => [el.id, el]));
  const labels = cellTexts(elements, byId);
  const ids = new Set([...labels.values()].map((el) => el.id));
  return elements.map((el) => {
    if (!ids.has(el.id)) return el;
    const meta = el.customData ?? {};
    if (!slots.includes(`${meta.r}:${meta.c}`)) return el;
    return { ...el, ...style, version: el.version + 1, versionNonce: 3 };
  });
}

/** Rebuild exactly like App.jsx applyGrid: new cells by slot, labels re-attached with their style. */
function rebuild(elements, gridId, { columns, rows, colWidths, rowHeights, map = (r, c) => [r, c] }) {
  const mine = elements.filter((el) => el.customData?.grid === gridId && !el.isDeleted);
  const cells = mine.filter((el) => isGridCell(el, gridId));
  const byId = new Map(mine.map((el) => [el.id, el]));
  const labels = cellTexts(
    elements.filter((el) => el.containerId && cells.some((cell) => cell.id === el.containerId)),
    byId,
  );
  const originX = Math.min(...mine.map((el) => el.x));
  const originY = Math.min(...mine.map((el) => el.y));
  const { elements: fresh } = buildGrid({
    columns,
    rows,
    width: gridMetrics(elements, gridId).bounds.width,
    height: gridMetrics(elements, gridId).bounds.height,
    colWidths,
    rowHeights,
    color: mine.find((el) => el.customData?.grid === gridId && el.type === "rectangle")?.strokeColor,
    headerRow: true,
    gridId,
    idPrefix: gridId,
  });
  const restored = [];
  for (const el of fresh.map((el) => ({ ...el, x: el.x + originX, y: el.y + originY }))) {
    if (!isGridCell(el, gridId)) continue;
    const { r, c } = el.customData;
    const source = map(r, c);
    if (!source) continue;
    const label = labels.get(`${source[0]}:${source[1]}`);
    if (!label?.text) continue;
    restored.push(
      attachCellText(el, label.text, {
        groupIds: el.groupIds ?? [],
        customData: { grid: gridId, r, c },
        id: `${el.id}-t`,
        style: textStyle(label),
      }),
    );
  }
  const keep = elements.filter((el) => !(el.customData?.grid === gridId && !el.isDeleted));
  return [...keep, ...fresh, ...restored];
}

function styleOf(elements, gridId, slot) {
  const byId = new Map(elements.map((el) => [el.id, el]));
  const label = cellTexts(elements, byId).get(slot);
  assert.ok(label, `no label in ${slot}`);
  return { text: label.text, ...textStyle(label) };
}

const { elements: base, gridId } = build(3, 3);
const filled = fill(base, gridId, { "0:0": "ID", "0:1": "Total", "1:0": "สวัสดี", "2:2": "sum(12, 34)" });
const styled = restyle(filled, gridId, ["0:0", "0:1", "2:2"], CUSTOM);

check("a restyled label really carries the custom look", () => {
  const probe = styleOf(styled, gridId, "0:1");
  assert.equal(probe.fontFamily, MONO);
  assert.equal(probe.fontSize, BOLD_SIZE);
  assert.equal(probe.strokeColor, "#c92a2a");
  assert.equal(probe.textAlign, "center");
  assert.equal(probe.verticalAlign, "top");
});

check("adding a row keeps every label's look", () => {
  const next = rebuild(styled, gridId, { columns: 3, rows: 4 });
  for (const slot of ["0:1", "2:2"]) {
    const probe = styleOf(next, gridId, slot);
    for (const key of Object.keys(CUSTOM)) assert.equal(probe[key], CUSTOM[key], `${slot} ${key}`);
  }
});

check("adding a column keeps every label's look", () => {
  const next = rebuild(styled, gridId, { columns: 4, rows: 3 });
  assert.equal(styleOf(next, gridId, "0:1").fontFamily, MONO);
  assert.equal(styleOf(next, gridId, "0:1").fontSize, BOLD_SIZE);
});

check("removing the first column keeps the look of the shifted labels", () => {
  // column 0 disappears, so old column 2 is the new column 1
  const next = rebuild(styled, gridId, { columns: 2, rows: 3, map: (r, c) => [r, c + 1] });
  const probe = styleOf(next, gridId, "0:0");
  assert.equal(probe.text, "Total");
  assert.equal(probe.fontFamily, MONO);
  assert.equal(probe.strokeColor, "#c92a2a");
});

check("a resize keeps the look of untouched labels", () => {
  const wider = resizeGridColumn(styled, gridId, 0, 220, { rewrap: false }).elements;
  const probe = styleOf(wider, gridId, "2:2");
  assert.equal(probe.fontFamily, MONO);
  assert.equal(probe.fontSize, BOLD_SIZE);
  assert.equal(probe.textAlign, "center");
});

check("a row resize that rewraps does not reset family or colour", () => {
  const shorter = resizeGridRow(styled, gridId, 0, 90, { rewrap: true }).elements;
  const probe = styleOf(shorter, gridId, "0:1");
  assert.equal(probe.fontFamily, MONO);
  assert.equal(probe.strokeColor, "#c92a2a");
  assert.equal(probe.verticalAlign, "top");
});

check("merging keeps the surviving label's look", () => {
  const merged = mergeGridRange(styled, gridId, { r0: 0, c0: 0, r1: 0, c1: 1 }).elements;
  const cells = merged.filter((el) => isGridCell(el, gridId) && !el.isDeleted);
  const span = cells.find((el) => {
    const { rowSpan, colSpan } = cellSpan(el);
    return rowSpan === 1 && colSpan === 2;
  });
  assert.ok(span, "no merged cell");
  const label = merged.find((el) => !el.isDeleted && el.containerId === span.id);
  assert.ok(label, "merged cell lost its label");
  assert.equal(label.fontFamily, MONO);
  assert.equal(label.strokeColor, "#c92a2a");
  assert.equal(label.text, "ID", "the top-left label hosts the merged cell");
});

check("merging tombstones the swallowed label instead of dropping it", () => {
  const before = cellTexts(styled, new Map(styled.map((el) => [el.id, el]))).get("0:1");
  const merged = mergeGridRange(styled, gridId, { r0: 0, c0: 0, r1: 0, c1: 1 }).elements;
  const after = merged.find((el) => el.id === before.id);
  assert.ok(after, "the swallowed label vanished from the scene");
  assert.equal(after.isDeleted, true);
  assert.equal(after.fontFamily, MONO, "its style is still there for an undo");
});

check("healGrid leaves a label that fits alone", () => {
  const healed = healGrid(styled, gridId) ?? styled;
  const probe = styleOf(healed, gridId, "0:1");
  assert.equal(probe.fontFamily, MONO);
  assert.equal(probe.fontSize, BOLD_SIZE);
  assert.equal(probe.strokeColor, "#c92a2a");
});

check("Thai text keeps its look through a rebuild", () => {
  const next = rebuild(styled, gridId, { columns: 3, rows: 4 });
  const probe = styleOf(next, gridId, "1:0");
  assert.equal(probe.text, "สวัสดี");
  assert.equal(probe.fontFamily, 2, "Thai label must stay on the default sans face");
});

console.log(`\n${passed}/${passed + fails.length} checks passed`);
if (fails.length) process.exit(1);
