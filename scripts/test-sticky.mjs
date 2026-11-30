#!/usr/bin/env node
/**
 * scripts/test-sticky.mjs — unit tests for the sticky-note helpers.
 *
 * Runs the pure note geometry, palette and repair code in
 * app/src/tools/sticky.js, so it needs no browser, no server and no network:
 *
 *   node scripts/test-sticky.mjs
 */

import assert from "node:assert/strict";
import {
  NOTE_COLORS,
  NOTE_DEFAULT_COLOR,
  NOTE_KIND,
  NOTE_PAD,
  NOTE_SIZE,
  NOTE_STORAGE_KEY,
  buildStickyNote,
  healNotes,
  isStickyNote,
  noteColor,
  readNoteColor,
  rememberNoteColor,
  wrapThaiTexts,
} from "../app/src/tools/sticky.js";
import { startsWithMark } from "../app/src/thaiWrap.js";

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

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
  };
}

const brokenStorage = {
  getItem() {
    throw new Error("storage is off");
  },
  setItem() {
    throw new Error("storage is off");
  },
};

check("the palette has five papers and a default among them", () => {
  assert.equal(NOTE_COLORS.length, 5);
  const keys = NOTE_COLORS.map((color) => color.key);
  assert.deepEqual([...new Set(keys)], keys);
  assert.ok(keys.includes(NOTE_DEFAULT_COLOR));
  for (const color of NOTE_COLORS) {
    assert.match(color.fill, /^#[0-9a-f]{6}$/i);
    assert.match(color.stroke, /^#[0-9a-f]{6}$/i);
    assert.notEqual(color.fill.toLowerCase(), color.stroke.toLowerCase(), `${color.key} keeps fill and border apart`);
    assert.ok(color.label.length > 0, `${color.key} has a Thai label`);
  }
});

check("noteColor folds every key onto its paper and falls back to yellow", () => {
  assert.equal(noteColor("pink").fill, "#ffdeeb");
  assert.equal(noteColor("purple").stroke, "#6741d9");
  assert.equal(noteColor(NOTE_DEFAULT_COLOR).key, NOTE_DEFAULT_COLOR);
  assert.equal(noteColor("chartreuse").key, NOTE_DEFAULT_COLOR);
  assert.equal(noteColor(undefined).key, NOTE_DEFAULT_COLOR);
});

check("the remembered colour is read only when it is one of ours", () => {
  assert.equal(readNoteColor(memoryStorage()), NOTE_DEFAULT_COLOR);
  assert.equal(readNoteColor(memoryStorage({ [NOTE_STORAGE_KEY]: "pink" })), "pink");
  assert.equal(readNoteColor(memoryStorage({ [NOTE_STORAGE_KEY]: "chartreuse" })), NOTE_DEFAULT_COLOR);
  assert.equal(readNoteColor(brokenStorage), NOTE_DEFAULT_COLOR);
  assert.equal(readNoteColor(undefined), NOTE_DEFAULT_COLOR);
});

check("remembering the colour stores known keys only and never throws", () => {
  const storage = memoryStorage();
  rememberNoteColor(storage, "green");
  assert.equal(storage.data.get(NOTE_STORAGE_KEY), "green");
  rememberNoteColor(storage, "chartreuse");
  assert.equal(storage.data.get(NOTE_STORAGE_KEY), "green");
  rememberNoteColor(brokenStorage, "blue");
  rememberNoteColor(undefined, "blue");
});

const built = buildStickyNote({ x: 640, y: 360, color: "yellow" });
const paper = built.rect;
const text = built.text;

check("a note is one 200 px paper with the hand-drawn text style", () => {
  assert.equal(paper.type, "rectangle");
  assert.equal(paper.width, NOTE_SIZE);
  assert.equal(paper.height, NOTE_SIZE);
  assert.deepEqual(paper.roundness, { type: 3 });
  assert.equal(paper.fillStyle, "solid");
  assert.equal(paper.strokeWidth, 1);
  assert.equal(paper.roughness, 0);
  assert.equal(paper.opacity, 100);
  assert.equal(paper.backgroundColor, "#fff3bf");
  assert.equal(paper.strokeColor, "#f08c00");
  assert.deepEqual(paper.customData, { kind: NOTE_KIND });
  assert.equal(paper.isDeleted, false);
  assert.ok(isStickyNote(paper));
  assert.equal(isStickyNote(text), false);
  assert.equal(isStickyNote({ type: "rectangle" }), false);
});

check("the note is centred on the point it was dropped at", () => {
  assert.equal(paper.x, 640 - NOTE_SIZE / 2);
  assert.equal(paper.y, 360 - NOTE_SIZE / 2);
  const elsewhere = buildStickyNote({ x: -120, y: 44 });
  assert.equal(elsewhere.rect.x, -120 - NOTE_SIZE / 2);
  assert.equal(elsewhere.rect.y, 44 - NOTE_SIZE / 2);
});

check("the paper and its text are bound to each other both ways", () => {
  assert.deepEqual(paper.boundElements, [{ type: "text", id: text.id }]);
  assert.equal(text.containerId, paper.id);
  assert.equal(text.type, "text");
  assert.notEqual(text.id, paper.id);
});

check("the text sits on the note's padding, left and top, and wraps inside", () => {
  assert.equal(text.x, paper.x + NOTE_PAD);
  assert.equal(text.y, paper.y + NOTE_PAD);
  assert.equal(text.width, NOTE_SIZE - NOTE_PAD * 2);
  assert.equal(text.textAlign, "left");
  assert.equal(text.verticalAlign, "top");
  assert.equal(text.fontSize, 20);
  assert.equal(text.text, "");
  assert.equal(text.originalText, "");
  assert.equal(text.strokeColor, "#1e1e1e");
});

check("notes never share ids", () => {
  const other = buildStickyNote({ x: 0, y: 0, color: "blue" });
  assert.notEqual(other.rect.id, paper.id);
  assert.notEqual(other.text.id, paper.id);
  assert.notEqual(other.rect.id, other.text.id);
  assert.equal(other.rect.backgroundColor, "#e7f5ff");
});

check("a smaller paper keeps the inner width positive", () => {
  const small = buildStickyNote({ x: 0, y: 0, size: 120 });
  assert.equal(small.rect.width, 120);
  assert.equal(small.text.width, 120 - NOTE_PAD * 2);
  assert.equal(small.text.x, small.rect.x + NOTE_PAD);
});

check("an untouched note needs no repair", () => {
  assert.equal(healNotes([paper, text]), null);
  assert.equal(healNotes([]), null);
});

check("text dropped onto Excalidraw's own padding is put back on the note's", () => {
  const edited = { ...text, x: paper.x + 5, y: paper.y + 5, text: "hello", originalText: "hello", height: 25 };
  const healed = healNotes([paper, edited]);
  assert.ok(healed, "a repair was returned");
  const after = healed.find((el) => el.id === text.id);
  assert.equal(after.x, paper.x + NOTE_PAD);
  assert.equal(after.y, paper.y + NOTE_PAD);
  assert.equal(after.text, "hello");
  assert.equal(healNotes(healed), null, "the second pass has nothing left to do");
  assert.equal(edited.x, paper.x + 5, "the scene is not mutated in place");
});

check("a note grows to hold long text but never shrinks", () => {
  const long = { ...text, text: "x".repeat(400), originalText: "x".repeat(400), height: 400 };
  const healed = healNotes([paper, long]);
  assert.ok(healed);
  const grown = healed.find((el) => el.id === paper.id);
  assert.equal(grown.height, 400 + NOTE_PAD * 2);
  const tall = { ...paper, height: 600 };
  const shrink = healNotes([tall, { ...text, height: 25 }]);
  assert.equal(shrink, null, "a paper the user made taller stays as it is");
});

check("deleted and foreign pieces are left alone", () => {
  const foreign = { ...paper, id: "plain-rect", customData: { kind: "table-cell" } };
  const strayText = { ...text, containerId: foreign.id };
  assert.equal(healNotes([foreign, strayText]), null);
  const deletedPaper = { ...paper, isDeleted: true };
  const moved = { ...text, x: 0, y: 0 };
  assert.equal(healNotes([deletedPaper, moved]), null);
  const deletedText = { ...text, isDeleted: true, x: 0, y: 0 };
  assert.equal(healNotes([paper, deletedText]), null);
  const unbound = { ...paper, boundElements: [] };
  assert.equal(healNotes([unbound, { ...text, x: 0, y: 0 }]), null);
});

check("a batch of notes is repaired in one pass", () => {
  const a = buildStickyNote({ x: 100, y: 100 });
  const b = buildStickyNote({ x: 400, y: 100, color: "pink" });
  const scene = [
    a.rect,
    { ...a.text, x: a.rect.x + 5, y: a.rect.y + 5, height: 120 },
    b.rect,
    { ...b.text, height: 260 },
  ];
  const healed = healNotes(scene);
  assert.ok(healed);
  const aText = healed.find((el) => el.id === a.text.id);
  const bPaper = healed.find((el) => el.id === b.rect.id);
  assert.equal(aText.x, a.rect.x + NOTE_PAD);
  assert.equal(bPaper.height, 260 + NOTE_PAD * 2);
  assert.equal(healNotes(healed), null);
});

/* ---- Thai line breaking inside containers ------------------------------- */

/* Thai clusters are 12 px, Latin letters 9 px, spaces 6 px — wide enough that a
   200 px note only fits a few words per line. */
const stubMeasure = (value) => {
  let total = 0;
  for (const part of new Intl.Segmenter("th", { granularity: "grapheme" }).segment(String(value))) {
    const cluster = part.segment;
    if (/\s/u.test(cluster)) total += 6;
    else if (/[\u0e00-\u0e7f]/u.test(cluster)) total += 12;
    else total += 9;
  }
  return total;
};

const THAI_SENTENCE =
  "และส่งรายงานสรุปยอดขายประจำเดือนให้หัวหน้าภายในวันศุกร์ก่อนเที่ยง ตรวจตัวเลขกับฝ่ายบัญชีอีกรอบ";

function containerNote(value, extra = {}) {
  const { rect, text } = buildStickyNote({ x: 100, y: 100, color: "yellow" });
  /* What Excalidraw leaves behind after an edit: a char-wrapped body and the
     clean source in originalText. A body that already fits (no Thai in it)
     stays as it is. */
  const body = /[\u0e00-\u0e7f]/u.test(value)
    ? "และส่งรายงานสรุปยอ\nอดขายประจำเดือนให้หั\nวัหน้าภายในวันศุกร์ก่อนเที่ยง"
    : value;
  return {
    rect: { ...rect, ...extra },
    text: { ...text, text: body, originalText: value },
  };
}

check("a note's Thai text is rewrapped at word boundaries", () => {
  const { rect, text } = containerNote(THAI_SENTENCE);
  const wrapped = wrapThaiTexts([rect, text], stubMeasure);
  assert.ok(wrapped, "the char-wrapped note must be repaired");
  const fixed = wrapped.find((el) => el.id === text.id);
  const paper = wrapped.find((el) => el.id === rect.id);
  const lines = fixed.text.split("\n");
  assert.ok(lines.length > 1);
  for (const line of lines) {
    assert.ok(stubMeasure(line) <= 168, `line wider than the note's margin: ${line}`);
    assert.equal(startsWithMark(line), false, `line starts with a mark: ${line}`);
  }
  assert.equal(fixed.originalText, THAI_SENTENCE, "the source must stay clean");
  assert.equal(fixed.width, 168);
  assert.equal(fixed.height, lines.length * 20 * 1.25);
  assert.equal(paper.height, rect.height, "the note itself is not touched here");
  assert.equal(fixed.text.includes("\u200b"), false);
});

check("the wrap repair is a fixed point, so a save loop cannot start", () => {
  const { rect, text } = containerNote(THAI_SENTENCE);
  const once = wrapThaiTexts([rect, text], stubMeasure);
  assert.equal(wrapThaiTexts(once, stubMeasure), null);
});

check("an untouched English note needs no repair", () => {
  const { rect, text } = containerNote("hello world");
  assert.equal(wrapThaiTexts([rect, text], stubMeasure), null);
});

check("a plain rectangle wraps at Excalidraw's own 5 px padding", () => {
  const box = { id: "box", type: "rectangle", width: 200, height: 100, boundElements: [{ type: "text", id: "box-text" }] };
  const text = {
    id: "box-text",
    type: "text",
    text: "และส่งรายงาน",
    originalText: THAI_SENTENCE,
    x: 5,
    y: 5,
    width: 190,
    height: 25,
    fontSize: 20,
    lineHeight: 1.25,
    fontFamily: 2,
    containerId: "box",
  };
  const wrapped = wrapThaiTexts([box, text], stubMeasure);
  assert.ok(wrapped);
  const fixed = wrapped.find((el) => el.id === "box-text");
  assert.equal(fixed.width, 190, "a plain container keeps Excalidraw's width");
  for (const line of fixed.text.split("\n")) assert.ok(stubMeasure(line) <= 190);
});

check("a fixed-width free text element wraps at its own box", () => {
  const free = {
    id: "free",
    type: "text",
    x: 10,
    y: 10,
    width: 168,
    height: 50,
    text: "และส่งรายงานสรุป",
    originalText: THAI_SENTENCE,
    fontSize: 20,
    lineHeight: 1.25,
    fontFamily: 1,
    containerId: null,
    autoResize: false,
  };
  const wrapped = wrapThaiTexts([free], stubMeasure);
  assert.ok(wrapped);
  const fixed = wrapped[0];
  const lines = fixed.text.split("\n");
  assert.ok(lines.length > 1);
  for (const line of lines) {
    assert.ok(stubMeasure(line) <= 168);
    assert.equal(startsWithMark(line), false);
  }
  assert.equal(fixed.width, 168, "the box keeps its width");
  assert.equal(fixed.height, lines.length * 20 * 1.25);
  assert.equal(fixed.originalText, THAI_SENTENCE);
  assert.equal(wrapThaiTexts(wrapped, stubMeasure), null);
});

check("a free text element that grows by itself is left alone", () => {
  const free = { id: "grow", type: "text", width: 168, text: "และส่ง", originalText: THAI_SENTENCE, fontSize: 20, lineHeight: 1.25, autoResize: true };
  assert.equal(wrapThaiTexts([free], stubMeasure), null);
});

check("an ellipse keeps Excalidraw's own halved width", () => {
  const oval = { id: "oval", type: "ellipse", width: 200, height: 100, boundElements: [{ type: "text", id: "oval-text" }] };
  const text = { id: "oval-text", type: "text", text: "และส่ง", originalText: THAI_SENTENCE, fontSize: 20, lineHeight: 1.25 };
  assert.equal(wrapThaiTexts([oval, text], stubMeasure), null);
});

check("a deleted note and a missing measurer are left alone", () => {
  const { rect, text } = containerNote(THAI_SENTENCE);
  assert.equal(wrapThaiTexts([{ ...rect, isDeleted: true }, text], stubMeasure), null);
  assert.equal(wrapThaiTexts([rect, text], null), null);
});

console.log(`\n${passed}/${passed + fails.length} checks passed`);
if (fails.length) {
  console.log("\nFailures:");
  for (const name of fails) console.log(`- ${name}`);
  process.exitCode = 1;
}
