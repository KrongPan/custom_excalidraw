#!/usr/bin/env node
/**
 * scripts/test-thai-wrap.mjs — unit tests for the Thai line-breaking helpers.
 *
 * Excalidraw has no Thai word segmentation; app/src/thaiWrap.js wraps at
 * Intl.Segmenter word boundaries instead. This runs that pure code with a stub
 * measure function, so it needs no browser, no server and no network:
 *
 *   node scripts/test-thai-wrap.mjs
 */

import assert from "node:assert/strict";
import {
  THAI_MARK,
  fontStringFor,
  hasThai,
  splitUnit,
  startsWithMark,
  wordUnits,
  wrapLine,
  wrapText,
  wrapThaiTexts,
} from "../app/src/thaiWrap.js";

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

/* A stub font: Thai clusters are 12 px, Latin letters 9 px, spaces 6 px. */
const widthOf = (value) => {
  let total = 0;
  for (const part of new Intl.Segmenter("th", { granularity: "grapheme" }).segment(String(value))) {
    const cluster = part.segment;
    if (/\s/u.test(cluster)) total += 6;
    else if (/[\u0e00-\u0e7f]/u.test(cluster)) total += 12;
    else total += 9;
  }
  return total;
};
const measure = (value) => widthOf(value);

const SENTENCE =
  "และส่งรายงานสรุปยอดขายประจำเดือนให้หัวหน้าภายในวันศุกร์ก่อนเที่ยง ตรวจตัวเลขกับฝ่ายบัญชีอีกรอบ";
const INVISIBLE = /[\u200b-\u200f\u2060\ufeff]/u;
const words = (value) => [...new Intl.Segmenter("th", { granularity: "word" }).segment(value)]
  .filter((part) => part.isWordLike)
  .map((part) => part.segment);

check("hasThai tells Thai text from English", () => {
  assert.equal(hasThai("และส่งรายงาน"), true);
  assert.equal(hasThai("hello world"), false);
  assert.equal(hasThai("ตาราง 1.2 table"), true);
  assert.equal(hasThai(""), false);
  assert.equal(hasThai(undefined), false);
});

check("startsWithMark spots a leading combining mark", () => {
  assert.equal(startsWithMark("้อ่าน"), true);
  assert.equal(startsWithMark("น", true), false);
  assert.equal(startsWithMark("อ่าน"), false);
  assert.equal(startsWithMark("ิ"), true);
  assert.equal(startsWithMark("่"), true);
  assert.equal(THAI_MARK.test("ั"), true);
  assert.equal(THAI_MARK.test("ิ"), true);
});

check("wordUnits keeps words whole and glues the space behind them", () => {
  assert.deepEqual(wordUnits("และส่ง รายงาน"), ["และ", "ส่ง ", "รายงาน"]);
  assert.deepEqual(wordUnits("hello world"), ["hello ", "world"]);
  assert.deepEqual(wordUnits("ตรวจตัวเลขกับฝ่ายบัญชี"), ["ตรวจ", "ตัวเลข", "กับ", "ฝ่าย", "บัญชี"]);
});

check("a wrapped Thai paragraph breaks only at word boundaries", () => {
  const lines = wrapLine(SENTENCE, 168, measure);
  assert.ok(lines.length > 1, "the sentence must wrap at 168 px");
  for (const line of lines) assert.ok(measure(line) <= 168, `line wider than 168: ${line}`);
  const boundaries = new Set([0]);
  let at = 0;
  for (const part of new Intl.Segmenter("th", { granularity: "word" }).segment(SENTENCE)) {
    at += part.segment.length;
    boundaries.add(at); // a break is allowed after any whole unit, space included
  }
  let offset = lines[0].length;
  for (const line of lines.slice(1)) {
    while (offset < SENTENCE.length && SENTENCE[offset] === " ") offset += 1; // trimmed space
    assert.ok(boundaries.has(offset), `line starts inside a word at ${offset}: ${line}`);
    offset += line.length;
  }
  assert.equal(offset, SENTENCE.length);
});

check("no wrapped line starts with a Thai combining mark", () => {
  const lines = wrapLine(SENTENCE, 168, measure);
  for (const line of lines) assert.equal(startsWithMark(line), false, `starts with a mark: ${line}`);
  const tight = wrapLine(SENTENCE, 40, measure);
  for (const line of tight) assert.equal(startsWithMark(line), false, `starts with a mark: ${line}`);
});

check("every word of the sentence survives the wrap", () => {
  const wrapped = wrapText(SENTENCE, 168, measure);
  assert.deepEqual(words(wrapped), words(SENTENCE));
  assert.equal(wrapped.replace(/\s/gu, ""), SENTENCE.replace(/\s/gu, ""));
  assert.equal(wrapped.split("\n").length, wrapLine(SENTENCE, 168, measure).length);
});

check("a word wider than the line splits at grapheme clusters only", () => {
  const word = "สวัสดีครับผมชื่อปานวัฒน์";
  const pieces = splitUnit(word, 30, measure);
  assert.ok(pieces.length > 1);
  assert.equal(pieces.join(""), word);
  for (const piece of pieces) {
    assert.equal(startsWithMark(piece), false, `split starts with a mark: ${piece}`);
    assert.ok(measure(piece) <= 30 + 12, "a single cluster may overflow on its own");
  }
  const lines = wrapLine(word, 30, measure);
  for (const line of lines) assert.equal(startsWithMark(line), false);
  assert.equal(lines.join(""), word);
});

check("a tone mark never begins a chunk of a split word", () => {
  const lines = wrapLine("กิ่ก้กึก๋ก์ก์กิ่", 12, measure);
  assert.ok(lines.length > 1);
  for (const line of lines) assert.equal(startsWithMark(line), false, `mark at line start: ${line}`);
  assert.equal(lines.join(""), "กิ่ก้กึก๋ก์ก์กิ่");
});

check("an English line that fits keeps Excalidraw's wrapping", () => {
  const english = "one two three four five six seven";
  assert.ok(measure(english) > 200);
  assert.equal(wrapText(english, measure(english) + 2, measure), english);
  const mixed = `งานนี้ ${english}`;
  const wrapped = wrapText(mixed, 80, measure);
  assert.equal(wrapped.split(/\s+/u).join(" "), mixed, "every word survives, in order");
  assert.equal(wrapped.replace(/\s/gu, ""), mixed.replace(/\s/gu, ""));
  for (const line of wrapped.split("\n")) assert.ok(measure(line) <= 80);
});

check("an English line wider than the space is rebuilt, not clipped", () => {
  const english = "one two three four five six seven eight nine ten eleven twelve";
  const wrapped = wrapText(english, 168, measure);
  const lines = wrapped.split("\n");
  assert.ok(lines.length > 1, "expected more than one line");
  for (const line of lines) {
    assert.ok(measure(line) <= 168, `${line} is ${measure(line)} wide`);
    assert.match(line, /^\S+( \S+)*$/, "a break only between words");
  }
  assert.equal(lines.join(" "), english);
  assert.equal(wrapText(wrapped, 168, measure), wrapped);
});

check("a word wider than the line is hard-broken instead of overflowing", () => {
  const url = "รายงาน https://example.com/boards/2026/november/weekly-summary-of-the-quarter";
  const wrapped = wrapText(url, 168, measure);
  const lines = wrapped.split("\n");
  assert.ok(lines.length > 1);
  for (const line of lines) assert.ok(measure(line) <= 168, `${line} is ${measure(line)} wide`);
  assert.equal(wrapped.replace(/\s+/g, ""), url.replace(/\s+/g, ""));
  assert.equal(wrapText(wrapped, 168, measure), wrapped);
});

check("mixed Thai and English wraps at word boundaries and fits", () => {
  const mixed = "ประชุม meeting กับทีม design วันจันทร์";
  const wrapped = wrapText(mixed, 100, measure);
  const lines = wrapped.split("\n");
  assert.ok(lines.length > 1);
  for (const line of lines) {
    assert.ok(measure(line) <= 100, `${line} is ${measure(line)} wide`);
    assert.equal(startsWithMark(line), false);
  }
  const boundaries = new Set([0]);
  let at = 0;
  for (const part of new Intl.Segmenter("th", { granularity: "word" }).segment(mixed)) {
    at += part.segment.length;
    boundaries.add(at);
  }
  let cursor = 0;
  for (const line of lines.slice(0, -1)) {
    const at2 = mixed.indexOf(line, cursor);
    assert.ok(at2 >= 0, `line not found in the source: ${line}`);
    cursor = at2 + line.length;
    while (mixed[cursor] === " ") cursor += 1;
    assert.ok(boundaries.has(cursor), `break at ${cursor} is inside a word`);
  }
  /* a break between two Thai words carries no space, so compare characters */
  assert.equal(lines.join("").replace(/\s+/g, ""), mixed.replace(/\s+/g, ""));
});

check("wrapping is a fixed point", () => {
  const once = wrapText(SENTENCE, 168, measure);
  assert.equal(wrapText(once, 168, measure), once);
  const tight = wrapText(SENTENCE, 60, measure);
  assert.equal(wrapText(tight, 60, measure), tight);
});

check("no invisible characters are introduced", () => {
  assert.equal(INVISIBLE.test(wrapText(SENTENCE, 168, measure)), false);
  assert.equal(INVISIBLE.test(wrapText(SENTENCE, 40, measure)), false);
  assert.equal(wrapText(SENTENCE, 168, measure).includes("\u200b"), false);
});

check("paragraph structure and a line that already fits are kept", () => {
  assert.equal(wrapText("สั้น", 168, measure), "สั้น");
  const two = wrapText(`${SENTENCE}\n${SENTENCE}`, 168, measure);
  assert.equal(two.split("\n").length, wrapLine(SENTENCE, 168, measure).length * 2);
  assert.equal(wrapText("", 168, measure), "");
  assert.equal(wrapText(SENTENCE, 0, measure), SENTENCE);
  assert.equal(wrapText(SENTENCE, 168, null), SENTENCE);
});

check("a wider line means fewer lines, a narrower one more", () => {
  const wide = wrapLine(SENTENCE, 300, measure).length;
  const middle = wrapLine(SENTENCE, 168, measure).length;
  const narrow = wrapLine(SENTENCE, 90, measure).length;
  assert.ok(wide <= middle && middle <= narrow, `${wide} / ${middle} / ${narrow}`);
});

/* The repair reads the wrap box off the text element, so these fixtures only
   need the fields it looks at. */
const textElement = (extra) => ({
  id: "t",
  type: "text",
  width: 250,
  height: 25,
  fontSize: 20,
  lineHeight: 1.25,
  fontFamily: 1,
  text: SENTENCE,
  originalText: SENTENCE,
  isDeleted: false,
  ...extra,
});

check("a rectangle's bound text wraps inside its stored box", () => {
  const elements = [
    { id: "r", type: "rectangle", width: 300, isDeleted: false },
    textElement({ id: "t", containerId: "r", width: 250 }),
  ];
  const out = wrapThaiTexts(elements, measure);
  assert.ok(out);
  const wrapped = out[1];
  assert.equal(wrapped.originalText, SENTENCE);
  assert.notEqual(wrapped.text, SENTENCE);
  for (const line of wrapped.text.split("\n")) assert.ok(measure(line) <= 250.5, line);
  assert.equal(wrapped.height, wrapped.text.split("\n").length * 20 * 1.25);
  assert.equal(elements[1].text, SENTENCE, "the input is not mutated");
  assert.equal(wrapThaiTexts(out, measure), null, "wrapping again finds nothing");
});

check("a fixed-width free text wraps at its own width", () => {
  const out = wrapThaiTexts([textElement({ id: "f", width: 200, autoResize: false })], measure);
  assert.ok(out);
  assert.notEqual(out[0].text, SENTENCE);
  for (const line of out[0].text.split("\n")) assert.ok(measure(line) <= 200.5, line);
});

check("growing free text, an ellipse's bound text and a deleted box are left alone", () => {
  const growing = textElement({ id: "a", width: 900 });
  const ellipse = { id: "e", type: "ellipse", width: 300, isDeleted: false };
  const inside = textElement({ id: "et", containerId: "e", width: 145 });
  const gone = { id: "g", type: "rectangle", width: 260, isDeleted: true };
  const orphan = textElement({ id: "o", containerId: "g", width: 250 });
  assert.equal(wrapThaiTexts([growing, ellipse, inside, gone, orphan], measure), null);
});

check("fontStringFor matches the shorthand Excalidraw measures with", () => {
  assert.equal(fontStringFor({ fontSize: 20, fontFamily: 1 }), "20px Virgil, Segoe UI Emoji");
  assert.equal(fontStringFor({ fontSize: 16, fontFamily: 2 }), "16px Helvetica, Segoe UI Emoji");
  assert.equal(fontStringFor({ fontSize: 20, fontFamily: 5 }), "20px Excalifont, Xiaolai, Segoe UI Emoji");
  assert.equal(fontStringFor({ fontSize: 20, fontFamily: 7 }), '20px "Lilita One", Segoe UI Emoji');
  assert.equal(fontStringFor({}), "20px Virgil, Segoe UI Emoji");
});

console.log(`\n${passed}/${passed + fails.length} checks passed`);
if (fails.length) {
  console.log("\nFailures:");
  for (const name of fails) console.log(`- ${name}`);
  process.exitCode = 1;
}
