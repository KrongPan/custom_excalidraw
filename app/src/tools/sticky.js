/* Sticky notes: one rounded rectangle with a text element bound to it.

   The browser side (StickyNote.jsx) only decides when to place one; the shape,
   the colour table and the repair pass live here so they can be tested without
   a browser (scripts/test-sticky.mjs).

   The repair pass exists because Excalidraw lays container text out on its own
   terms: after an edit it drops the text back to its 5 px bound-text padding and
   grows the container to text + 10 px. A note wants a real margin, so healNotes
   puts the text back on the note's own padding and keeps the paper tall enough
   for what was typed, the way the grid heal fixes table cells after an edit.

   The second repair pass is Thai line breaking: Excalidraw has no Thai word
   segmentation, so it breaks a note's text mid-word (sometimes between a base
   character and its tone mark). wrapBoundTexts rewraps such text at
   Intl.Segmenter word boundaries and writes real newlines into `text`, leaving
   `originalText` untouched, so nothing invisible reaches the scene or the copy
   buffer. */

import { fontStringFor, wrapText } from "../thaiWrap.js";

export const NOTE_KIND = "sticky-note";
export const NOTE_SIZE = 200;
export const NOTE_PAD = 16;
export const NOTE_FONT = 20;
export const NOTE_LINE_HEIGHT = 1.25;
export const NOTE_STORAGE_KEY = "boards-note-color";
export const NOTE_DEFAULT_COLOR = "yellow";
export const NOTE_LABEL = "โน้ต (N)";

/* Paper and its border: the stroke is the same family one step darker, so the
   note still reads as one sheet on a light or a dark board (Excalidraw inverts
   the whole canvas in dark mode, so every element keeps its own colours). */
export const NOTE_COLORS = [
  { key: "yellow", label: "เหลือง", fill: "#fff3bf", stroke: "#f08c00" },
  { key: "pink", label: "ชมพู", fill: "#ffdeeb", stroke: "#d6336c" },
  { key: "green", label: "เขียว", fill: "#d3f9d8", stroke: "#2f9e44" },
  { key: "blue", label: "ฟ้า", fill: "#e7f5ff", stroke: "#1971c2" },
  { key: "purple", label: "ม่วง", fill: "#f3f0ff", stroke: "#6741d9" },
];

const INK = "#1e1e1e";
const FONT_HAND = 1; // Excalidraw's hand-drawn font, the editor default
const round = (n) => Math.round(n * 100) / 100;

let seq = 0;

function nextId() {
  seq += 1;
  return `note-${Date.now().toString(36)}-${seq.toString(36)}`;
}

const randInt = (n) => Math.floor(Math.random() * n);

/** The palette entry for a key, falling back to the default colour. */
export function noteColor(key) {
  return NOTE_COLORS.find((color) => color.key === key) ?? NOTE_COLORS[0];
}

/** Colour picked last time, or the default when storage is empty or unreadable. */
export function readNoteColor(storage) {
  try {
    const value = storage?.getItem?.(NOTE_STORAGE_KEY);
    return NOTE_COLORS.some((color) => color.key === value) ? value : NOTE_DEFAULT_COLOR;
  } catch {
    return NOTE_DEFAULT_COLOR;
  }
}

export function rememberNoteColor(storage, key) {
  try {
    if (NOTE_COLORS.some((color) => color.key === key)) {
      storage?.setItem?.(NOTE_STORAGE_KEY, key);
    }
  } catch {
    /* storage off: the colour still holds for this session */
  }
}

function textFor(paper, value = "") {
  const lines = String(value).split("\n");
  return {
    id: nextId(),
    type: "text",
    x: round(paper.x + NOTE_PAD),
    y: round(paper.y + NOTE_PAD),
    width: round(paper.width - NOTE_PAD * 2),
    height: round(Math.max(1, lines.length) * NOTE_FONT * NOTE_LINE_HEIGHT),
    angle: 0,
    strokeColor: INK,
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 1,
    strokeStyle: "solid",
    roughness: 0,
    opacity: 100,
    groupIds: [],
    frameId: null,
    roundness: null,
    seed: randInt(2 ** 31),
    version: 1,
    versionNonce: randInt(2 ** 31),
    isDeleted: false,
    boundElements: [],
    updated: Date.now(),
    link: null,
    locked: false,
    text: value,
    originalText: value,
    fontSize: NOTE_FONT,
    fontFamily: FONT_HAND,
    textAlign: "left",
    verticalAlign: "top",
    containerId: paper.id,
    lineHeight: NOTE_LINE_HEIGHT,
    baseline: Math.round(NOTE_FONT * 0.9),
    autoResize: false,
  };
}

/**
 * A note centred on the scene point, as the two elements to add:
 * `{ rect, text }` with the text bound to the rectangle both ways.
 */
export function buildStickyNote({ x, y, color = NOTE_DEFAULT_COLOR, size = NOTE_SIZE }) {
  const paper = noteColor(color);
  const rect = {
    id: nextId(),
    type: "rectangle",
    x: round(x - size / 2),
    y: round(y - size / 2),
    width: size,
    height: size,
    angle: 0,
    strokeColor: paper.stroke,
    backgroundColor: paper.fill,
    fillStyle: "solid",
    strokeWidth: 1,
    strokeStyle: "solid",
    roughness: 0,
    opacity: 100,
    groupIds: [],
    frameId: null,
    roundness: { type: 3 },
    seed: randInt(2 ** 31),
    version: 1,
    versionNonce: randInt(2 ** 31),
    isDeleted: false,
    boundElements: [],
    updated: Date.now(),
    link: null,
    locked: false,
    customData: { kind: NOTE_KIND },
  };
  const text = textFor(rect);
  rect.boundElements = [{ type: "text", id: text.id }];
  return { rect, text };
}

/** Is this element one of our notes (a paper, not the text inside it)? */
export function isStickyNote(element) {
  return element?.type === "rectangle" && element.customData?.kind === NOTE_KIND;
}

/**
 * Put every note back on its padding: text at NOTE_PAD from the top-left corner,
 * and the paper at least as tall as the text plus that padding on both sides.
 * Only grows (a note the user resized bigger stays bigger) and only when
 * something is off, so a second pass returns null and the onChange loop stops.
 */
export function healNotes(elements) {
  const index = new Map();
  for (let i = 0; i < elements.length; i += 1) index.set(elements[i].id, i);
  let out = null;
  for (const paper of elements) {
    if (paper.isDeleted || !isStickyNote(paper)) continue;
    const bound = paper.boundElements?.find((entry) => entry.type === "text");
    const text = bound ? elements[index.get(bound.id)] : null;
    if (!text || text.type !== "text" || text.isDeleted) continue;
    const x = round(paper.x + NOTE_PAD);
    const y = round(paper.y + NOTE_PAD);
    const height = round(Math.max(paper.height, text.height + NOTE_PAD * 2));
    const moved = Math.abs(text.x - x) > 0.01 || Math.abs(text.y - y) > 0.01;
    const grown = Math.abs(height - paper.height) > 0.01;
    if (!moved && !grown) continue;
    out = out ?? elements.slice();
    if (moved) out[index.get(text.id)] = { ...text, x, y };
    if (grown) out[index.get(paper.id)] = { ...paper, height };
  }
  return out;
}

/* Excalidraw's own bound-text padding; its wrapper uses container.width - 10. */
const BOUND_PADDING = 5;

/* Which width Excalidraw wraps this text at, and whether we own that width:
   a note wraps inside its own margin and keeps the text at that width; a plain
   container follows Excalidraw's 5 px padding and keeps its own text width; a
   fixed-width free text element wraps at its box. Anything else (an ellipse or
   a diamond gives its text a halved width, a free text that grows by itself has
   no wrap at all) is left to Excalidraw. */
function wrapTarget(element, byId) {
  if (element.type === "text") {
    if (element.isDeleted || element.width <= 0) return null;
    if (!element.containerId) {
      return element.autoResize === false ? { maxWidth: round(element.width), own: false } : null;
    }
    const container = byId.get(element.containerId);
    if (!container || container.isDeleted || container.type !== "rectangle") return null;
    if (isStickyNote(container)) {
      return { maxWidth: round(container.width - NOTE_PAD * 2), own: true };
    }
    return { maxWidth: round(container.width - BOUND_PADDING * 2), own: false };
  }
  return null;
}

/**
 * Rewrap Thai text so lines end at word boundaries instead of mid-word: notes,
 * text bound to a plain rectangle, and fixed-width free text elements. Every
 * other shape is left alone.
 *
 * Only `text` changes (plus the height that follows from the new line count),
 * and only when our wrap differs from what is stored, so one edit costs one
 * repair and an idle board keeps returning null.
 */
export function wrapThaiTexts(elements, measure) {
  if (typeof measure !== "function") return null;
  const byId = new Map();
  for (const element of elements) byId.set(element.id, element);
  let out = null;
  for (let i = 0; i < elements.length; i += 1) {
    const text = elements[i];
    if (text.type !== "text") continue;
    const target = wrapTarget(text, byId);
    if (!target || !(target.maxWidth > 0)) continue;
    const source = text.originalText || text.text;
    /* wrapText decides: Thai text always, any other text only when a line
       would run past the space available. */
    if (!source) continue;
    const font = fontStringFor(text);
    const wrapped = wrapText(source, target.maxWidth, (value) => measure(value, font));
    if (text.text === wrapped) continue;
    out = out ?? elements.slice();
    out[i] = {
      ...text,
      text: wrapped,
      width: target.own ? target.maxWidth : text.width,
      height: round(wrapped.split("\n").length * text.fontSize * text.lineHeight),
    };
  }
  return out;
}
