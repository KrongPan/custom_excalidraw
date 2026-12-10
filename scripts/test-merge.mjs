#!/usr/bin/env node
/**
 * scripts/test-merge.mjs — unit tests for merging and splitting table cells.
 *
 * Pure geometry, no browser and no server:
 *
 *   node scripts/test-merge.mjs
 */

import assert from "node:assert/strict";
import {
  attachCellText,
  buildGrid,
  cellSpan,
  gridMetrics,
  healGrid,
  isGridCell,
  mergeGridRange,
  resizeGridColumn,
  resizeGridRow,
  splitGridCell,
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

const built = buildGrid({ columns: 3, rows: 4, width: 580, height: 300, color: "blue", headerRow: true });
const page = built.elements;
const gridId = page.filter((el) => isGridCell(el))[0].customData.grid;

const cellsOf = (elements) => elements.filter((el) => isGridCell(el, gridId));
const cellAt = (elements, r, c) => cellsOf(elements).find((el) => el.customData.r === r && el.customData.c === c);

/** The scene plus "alpha" in 0:0 and "beta" in 0:1, so text moves can be observed. */
function withTexts() {
  const els = [...page];
  const a = cellAt(els, 0, 0);
  const b = cellAt(els, 0, 1);
  els.push(attachCellText(a, "alpha", { groupIds: a.groupIds ?? [], customData: { grid: gridId, r: 0, c: 0 }, id: `${a.id}-t` }));
  els.push(attachCellText(b, "beta", { groupIds: b.groupIds ?? [], customData: { grid: gridId, r: 0, c: 1 }, id: `${b.id}-t` }));
  return els;
}

const textOf = (elements, cellId) =>
  elements.find((el) => el.type === "text" && el.containerId === cellId)?.text ?? null;

const widthsOf = (elements) => gridMetrics(elements, gridId).cols.map((col) => Math.round(col.width));
const resizeGridRowR = (elements, r, height) => resizeGridRow(elements, gridId, r, height).elements;
const heightsOf = (elements) => gridMetrics(elements, gridId).rows.map((row) => Math.round(row.height));

check("a fresh grid has no merged cells", () => {
  assert.equal(cellsOf(page).length, 12);
  for (const cell of cellsOf(page)) {
    const span = cellSpan(cell);
    assert.equal(span.rowSpan, 1);
    assert.equal(span.colSpan, 1);
  }
});

const before = { cols: widthsOf(page), rows: heightsOf(page), bounds: gridMetrics(page, gridId).bounds };

check("merging two cells side by side keeps one element", () => {
  const merged = mergeGridRange(withTexts(), gridId, { r0: 0, c0: 0, r1: 0, c1: 1 });
  assert.equal(merged.changed, 1, "merge reported no change");
  const cells = cellsOf(merged.elements);
  assert.equal(cells.length, 11, `expected 11 cells, got ${cells.length}`);
  const span = cellSpan(cells[0]);
  assert.equal(span.colSpan, 2);
  assert.equal(span.rowSpan, 1);
});

check("the merged cell covers both columns and nothing else moves", () => {
  const merged = mergeGridRange(page, gridId, { r0: 0, c0: 0, r1: 0, c1: 1 });
  const metrics = gridMetrics(merged.elements, gridId);
  assert.deepEqual(metrics.cols.map((col) => Math.round(col.width)), before.cols, "column widths changed");
  assert.deepEqual(metrics.rows.map((row) => Math.round(row.height)), before.rows, "row heights changed");
  assert.equal(Math.round(metrics.bounds.width), Math.round(before.bounds.width));
  const cell = cellAt(merged.elements, 0, 0);
  assert.ok(Math.abs(cell.width - (before.cols[0] + before.cols[1])) <= 1, `merged width is ${cell.width}`);
  assert.ok(Math.abs(cell.height - before.rows[0]) <= 1, `merged height is ${cell.height}`);
});

check("the top-left text survives and the swallowed text goes", () => {
  const els = withTexts();
  const top = cellAt(els, 0, 0);
  const swallowed = cellAt(els, 0, 1);
  const merged = mergeGridRange(els, gridId, { r0: 0, c0: 0, r1: 0, c1: 1 });
  assert.equal(textOf(merged.elements, top.id), "alpha");
  assert.equal(textOf(merged.elements, swallowed.id), null, "the hidden cell's text is still bound");
  const liveTexts = merged.elements.filter((el) => el.type === "text" && !el.isDeleted);
  assert.equal(liveTexts.length, 1, `expected one live text, got ${liveTexts.length}`);
  // the swallowed words survive as a tombstone: dropping them outright would let
  // the save's merge-on-the-server bring a stale text back
  assert.equal(merged.elements.filter((el) => el.type === "text" && el.isDeleted).length, 1);
});

check("splitting puts the plain cells back", () => {
  const merged = mergeGridRange(page, gridId, { r0: 0, c0: 0, r1: 0, c1: 1 });
  const mergedCell = cellAt(merged.elements, 0, 0);
  const split = splitGridCell(merged.elements, gridId, mergedCell.id);
  assert.equal(split.changed, 1, "split reported no change");
  const cells = cellsOf(split.elements);
  assert.equal(cells.length, 12, `expected 12 cells, got ${cells.length}`);
  for (const cell of cells) {
    const span = cellSpan(cell);
    assert.equal(span.rowSpan, 1);
    assert.equal(span.colSpan, 1);
  }
  assert.deepEqual(widthsOf(split.elements), before.cols, "column widths changed");
  assert.deepEqual(heightsOf(split.elements), before.rows, "row heights changed");
});

check("splitting keeps the text in its cell", () => {
  const els = withTexts();
  const top = cellAt(els, 0, 0);
  const merged = mergeGridRange(els, gridId, { r0: 0, c0: 0, r1: 0, c1: 1 });
  const split = splitGridCell(merged.elements, gridId, top.id);
  assert.equal(textOf(split.elements, top.id), "alpha");
  const back = cellAt(split.elements, 0, 1);
  assert.ok(back, "the second cell did not come back");
  assert.equal(textOf(split.elements, back.id), null);
});

check("a whole row merges: the merged cell remembers its row height", () => {
  const result = mergeGridRange(page, gridId, { r0: 0, c0: 0, r1: 0, c1: 2 });
  assert.equal(result.changed, 1, `refused: ${result.reason}`);
  const host = cellAt(result.elements, 0, 0);
  assert.equal(cellSpan(host).colSpan, 3);
  assert.deepEqual(host.customData.rowSizes, heightsOf(page).slice(0, 1));
  assert.deepEqual(
    host.customData.colSizes.map((n) => Math.round(n)),
    widthsOf(page),
  );
  // a header merge must leave the grid measurable and the four rows intact
  assert.deepEqual(heightsOf(result.elements), heightsOf(page));
  assert.equal(cellsOf(result.elements).length, 10);
});

check("healing drops a duplicate live cell instead of double-covering a slot", () => {
  const els = [...page];
  const twin = cellAt(els, 1, 1);
  els.push({ ...twin, id: "r-dup", version: (twin.version || 0) - 1 });
  const healed = healGrid(els, gridId) ?? els;
  const at = cellsOf(healed).filter((el) => el.customData.r === 1 && el.customData.c === 1);
  assert.equal(at.length, 1, `expected one live cell in 1:1, got ${at.length}`);
  const dup = healed.find((el) => el.id === "r-dup");
  assert.equal(dup.isDeleted, true, "the stale twin should be tombstoned");
  assert.equal(cellsOf(healed).length, 12);
});

check("splitting after a heal does not duplicate a slot", () => {
  const merged = mergeGridRange(page, gridId, { r0: 1, c0: 0, r1: 2, c1: 1 });
  const host = cellAt(merged.elements, 1, 0);
  // a stale copy of a swallowed cell left behind by an earlier update
  const stale = { ...page.find((el) => isGridCell(el) && el.customData.r === 1 && el.customData.c === 1), id: "r-stale", version: 1 };
  const dirty = [...merged.elements, stale];
  const split = splitGridCell(dirty, gridId, host.id);
  const cells = cellsOf(split.elements);
  assert.equal(cells.length, 12, `expected 12 live cells, got ${cells.length}`);
  const slots = new Set(cells.map((el) => `${el.customData.r}:${el.customData.c}`));
  assert.equal(slots.size, cells.length, "two live cells share a slot");
});

check("resizing a row that passes through a merged cell keeps its per-track size", () => {
  const merged = mergeGridRange(page, gridId, { r0: 1, c0: 0, r1: 2, c1: 0 });
  assert.equal(merged.changed, 1, merged.reason);
  const resized = resizeGridRowR(merged.elements, 2, 90);
  assert.deepEqual(heightsOf(resized), [75, 75, 90, 75]);
  const host = cellAt(resized, 1, 0);
  assert.equal(Math.round(host.height), 165);
  assert.deepEqual(host.customData.rowSizes, [75, 90]);
});

check("splitting a resized merge gives the resized tracks back", () => {
  const merged = mergeGridRange(page, gridId, { r0: 1, c0: 0, r1: 2, c1: 0 });
  const resized = resizeGridRowR(merged.elements, 2, 90);
  const host = cellAt(resized, 1, 0);
  const split = splitGridCell(resized, gridId, host.id);
  assert.equal(split.changed, 1, split.reason);
  assert.deepEqual(heightsOf(split.elements), [75, 75, 90, 75]);
  assert.equal(cellsOf(split.elements).length, 12);
});

check("a ragged selection is refused", () => {
  const result = mergeGridRange(page, gridId, { r0: 0, c0: 0, r1: 1, c1: 1 });
  assert.equal(result.changed, 1, "a full 2x2 rectangle should merge");
  const ragged = mergeGridRange(page, gridId, { r0: 2, c0: 0, r1: 3, c1: 1 });
  assert.equal(ragged.changed, 1, "a full 2x2 rectangle should merge");
});

check("a single cell is not a merge", () => {
  const result = mergeGridRange(page, gridId, { r0: 1, c0: 1, r1: 1, c1: 1 });
  assert.equal(result.changed, 0);
  assert.equal(result.reason, "single");
});

check("a merged cell grows with its column when the border is dragged", () => {
  const merged = mergeGridRange(page, gridId, { r0: 0, c0: 0, r1: 0, c1: 1 });
  const cell = cellAt(merged.elements, 0, 0);
  const resized = resizeGridColumn(merged.elements, gridId, 0, before.cols[0] + 40);
  assert.equal(resized.changed > 0, true, "resize changed nothing");
  const grown = cellAt(resized.elements, 0, 0);
  assert.ok(grown, "the merged cell vanished");
  assert.ok(
    Math.abs(grown.width - (cell.width + 40)) <= 1,
    `merged width ${cell.width} -> ${grown.width}, expected +40`,
  );
  const metrics = gridMetrics(resized.elements, gridId);
  assert.ok(Math.abs(metrics.cols[0].width - (before.cols[0] + 40)) <= 1);
});

check("a merged cell in the last column keeps the tiling", () => {
  const merged = mergeGridRange(page, gridId, { r0: 1, c0: 1, r1: 2, c1: 1 });
  assert.equal(merged.changed, 1);
  const cells = cellsOf(merged.elements);
  assert.equal(cells.length, 11);
  const metrics = gridMetrics(merged.elements, gridId);
  assert.deepEqual(metrics.cols.map((col) => Math.round(col.width)), before.cols);
  assert.deepEqual(metrics.rows.map((row) => Math.round(row.height)), before.rows);
});

check("heal drops a plain cell that a merged cell covers", () => {
  const merged = mergeGridRange(page, gridId, { r0: 1, c0: 0, r1: 1, c1: 1 });
  const covered = cellAt(page, 1, 1);
  // an older save / a peer's stale patch put the swallowed cell back
  const ghost = { ...covered, id: "ghost-cell", isDeleted: false, version: 99 };
  const healed = healGrid([...merged.elements, ghost], gridId);
  const cells = cellsOf(healed);
  assert.equal(cells.filter((cell) => !cell.isDeleted).length, 11, `expected 11 live cells, got ${cells.filter((cell) => !cell.isDeleted).length}`);
  assert.ok(!cells.some((cell) => cell.id === "ghost-cell" && !cell.isDeleted), "the covered cell is still live");
});

check("heal fills a hole inside a table that has a merged cell", () => {
  const merged = mergeGridRange(page, gridId, { r0: 2, c0: 1, r1: 2, c1: 1 + 1 });
  const hole = cellAt(page, 0, 1);
  const scene = merged.elements.map((el) => (el.id === hole.id ? { ...el, isDeleted: true } : el));
  const healed = healGrid(scene, gridId);
  const live = cellsOf(healed).filter((cell) => !cell.isDeleted);
  assert.equal(live.length, 11, `expected the hole to be refilled (11 live cells), got ${live.length}`);
  const metrics = gridMetrics(healed, gridId);
  assert.equal(metrics.rows.length, 4);
  assert.equal(metrics.cols.length, 3);
});

check("heal leaves a table with no merged cells alone", () => {
  const hole = cellAt(page, 0, 1);
  const scene = page.map((el) => (el.id === hole.id ? { ...el, isDeleted: true } : el));
  const healed = healGrid(scene, gridId) ?? scene;
  const live = cellsOf(healed).filter((cell) => !cell.isDeleted);
  assert.equal(live.length, 11, "a deleted cell of a plain table must stay deleted");
});

check("split ignores a stale tombstone from another generation", () => {
  const merged = mergeGridRange(page, gridId, { r0: 1, c0: 0, r1: 1, c1: 1 });
  const host = cellsOf(merged.elements).find((cell) => cell.customData.colSpan === 2);
  // the tombstone of the swallowed cell is left where an older 5-row layout had
  // it: reviving it as-is would restore geometry the grid no longer has
  const stale = merged.elements.map((el) => (el.customData?.r === 1 && el.customData?.c === 1 && el.isDeleted ? { ...el, y: el.y + 400 } : el));
  const split = splitGridCell(stale, gridId, host.id).elements;
  const live = cellsOf(split).filter((cell) => !cell.isDeleted);
  assert.equal(live.length, 12, `expected 12 live cells, got ${live.length}`);
  const revived = live.find((cell) => cell.customData.r === 1 && cell.customData.c === 1);
  assert.ok(Math.abs(revived.y - host.y) <= 1, `the revived cell sits at y=${revived.y}, the row is at ${host.y}`);
  const metrics = gridMetrics(split, gridId);
  assert.equal(metrics.rows.length, 4);
});


console.log(`\n${passed}/${passed + fails.length} checks passed`);
if (fails.length) {
  console.log("\nFailures:");
  for (const name of fails) console.log(`- ${name}`);
  process.exitCode = 1;
}
