/**
 * Thai line breaking for Excalidraw text.
 *
 * Excalidraw 0.18 only knows break opportunities at whitespace, hyphens and CJK
 * characters, so a line of Thai is one long token and its wrapper falls back to
 * breaking one character at a time: words are cut in half and a tone mark can
 * even start a line. There is no styling hook that changes that, so we wrap the
 * text ourselves, at boundaries the browser already knows from
 * `Intl.Segmenter("th", { granularity: "word" })`, and hand Excalidraw the
 * result with real newlines. Nothing invisible is written: no zero-width space,
 * so copy, search and the saved `originalText` stay clean, and the editor keeps
 * editing the unwrapped source.
 *
 * This module is pure (no React, no DOM at import time) so the node tests can
 * drive it with any measure function.
 */

export const THAI_TEXT = /[\u0e00-\u0e7f]/;

/** Combining marks that must never open a line (tone marks, vowels, thanthakhat). */
export const THAI_MARK = /[\u0e31\u0e34-\u0e3a\u0e47-\u0e4e]/;

/* Browsers without Intl.Segmenter (Safari before 14.1) keep the old behaviour:
   one unit per paragraph means no break opportunity and no rewrite. */
const segmenter = (granularity) => {
  try {
    return typeof Intl !== "undefined" && Intl.Segmenter
      ? new Intl.Segmenter("th", { granularity })
      : null;
  } catch {
    return null;
  }
};

const WORD = segmenter("word");
const GRAPHEME = segmenter("grapheme");

/** Does this paragraph contain Thai script at all? */
export function hasThai(value) {
  return THAI_TEXT.test(String(value ?? ""));
}

/** True when the first character is a Thai combining mark. */
export function startsWithMark(value) {
  return THAI_MARK.test(String(value ?? "").charAt(0));
}

/**
 * Break opportunities of one paragraph, as words that carry their trailing
 * spaces: the segmenter reports spaces and punctuation separately, and a break
 * is allowed after them, so they belong to the word in front.
 */
export function wordUnits(line) {
  const source = String(line ?? "");
  if (!WORD || !source) return [source];
  const units = [];
  let prefix = "";
  for (const part of WORD.segment(source)) {
    const value = part.segment;
    if (part.isWordLike) {
      units.push(prefix + value);
      prefix = "";
    } else if (units.length) {
      units[units.length - 1] += value;
    } else {
      prefix += value;
    }
  }
  if (prefix) units.push(prefix);
  return units.length ? units : [source];
}

/**
 * A single word wider than the line, cut at grapheme cluster boundaries: a base
 * character always travels with its marks, so no line starts with one.
 */
export function splitUnit(unit, maxWidth, measure) {
  const pieces = [];
  let piece = "";
  const clusters = GRAPHEME ? GRAPHEME.segment(String(unit ?? "")) : Array.from(String(unit ?? ""));
  for (const part of clusters) {
    const value = typeof part === "string" ? part : part.segment;
    if (piece && measure(piece + value) > maxWidth) {
      pieces.push(piece);
      piece = value;
    } else {
      piece += value;
    }
  }
  if (piece) pieces.push(piece);
  return pieces;
}

const trimEnd = (value) => value.replace(/\s+$/u, "");

/** Greedy word wrap of one paragraph; the measure function gets whole strings. */
export function wrapLine(line, maxWidth, measure) {
  const source = String(line ?? "");
  if (!source || !(maxWidth > 0) || measure(source) <= maxWidth) return [source];
  const lines = [];
  let current = "";
  const flush = () => {
    if (!current) return;
    lines.push(trimEnd(current));
    current = "";
  };
  for (const unit of wordUnits(source)) {
    const candidate = current + unit;
    if (measure(trimEnd(candidate)) <= maxWidth) {
      current = candidate;
      continue;
    }
    flush();
    const pieces = measure(trimEnd(unit)) <= maxWidth ? [unit] : splitUnit(unit, maxWidth, measure);
    for (let i = 0; i < pieces.length - 1; i += 1) lines.push(trimEnd(pieces[i]));
    current = pieces[pieces.length - 1];
  }
  flush();
  return lines.length ? lines : [source];
}

/**
 * Re-wrap a whole text value. A paragraph is rebuilt when it holds Thai (whose
 * breaks Excalidraw does not know) or when one of its lines is wider than the
 * space available, whichever script it is in; a paragraph that already fits
 * and has no Thai is left exactly as it is. A wrapped paragraph is a fixed
 * point (every line fits), so a second pass returns the same string and the
 * repair loop stops.
 */
export function wrapText(text, maxWidth, measure) {
  const source = String(text ?? "");
  if (typeof measure !== "function" || !(maxWidth > 0)) return source;
  const fits = (line) => measure(line) <= maxWidth + 0.5;
  return source
    .split("\n")
    .map((line) => (hasThai(line) || !fits(line) ? wrapLine(line, maxWidth, measure).join("\n") : line))
    .join("\n");
}

/** Excalidraw's font families, by the numeric id stored on the element. */
const FAMILIES = {
  1: "Virgil",
  2: "Helvetica",
  3: "Cascadia",
  4: "Virgil",
  5: "Excalifont",
  6: "Nunito",
  7: "Lilita One",
  8: "Comic Shanns",
  9: "Liberation Sans",
};

const quoteFamily = (name) => (/\s/.test(name) ? `"${name}"` : name);

/** The CSS font shorthand Excalidraw itself measures with. */
export function fontStringFor(element) {
  const name = FAMILIES[element?.fontFamily] ?? FAMILIES[1];
  const size = element?.fontSize || 20;
  const stacked = name === "Excalifont" ? `${quoteFamily(name)}, Xiaolai` : quoteFamily(name);
  return `${size}px ${stacked}, Segoe UI Emoji`;
}

/** A canvas measurer, or null where there is no DOM (node tests pass their own). */
export function createMeasure() {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  let font = "";
  return (value, nextFont) => {
    if (nextFont && nextFont !== font) {
      ctx.font = nextFont;
      font = nextFont;
    }
    return ctx.measureText(String(value ?? "")).width;
  };
}

const round = (n) => Math.round(n * 100) / 100;

/* Which width Excalidraw wraps a text element at, or null when it decides by
   itself: text bound to a rectangle wraps inside its own text box (Excalidraw
   stores that box as container width minus its padding), and a fixed-width free
   text (autoResize false) wraps at its own box. An ellipse or a diamond halves
   its bound text width, and free text that grows by itself has no wrap at all,
   so those are left to Excalidraw. Reading the text's own width rather than the
   container's keeps an older board that has its own padding where it was. */
function wrapTarget(element, byId) {
  if (element.type !== "text") return null;
  if (element.isDeleted || !(element.width > 0)) return null;
  if (element.containerId) {
    const container = byId.get(element.containerId);
    if (!container || container.isDeleted || container.type !== "rectangle") return null;
  } else if (element.autoResize !== false) {
    return null;
  }
  return round(element.width);
}

/**
 * Rewrap text bound to a rectangle and fixed-width free text so Thai lines end
 * at word boundaries and no line runs past the space available. Every other
 * shape is left alone.
 *
 * Only `text` changes (plus the height that follows from the new line count),
 * and only when our wrap differs from what is stored, so one edit costs one
 * repair and an idle board keeps returning null. `originalText` is never
 * touched, and the wrapped text is a fixed point, so there is no save loop.
 */
export function wrapThaiTexts(elements, measure) {
  if (typeof measure !== "function") return null;
  const byId = new Map();
  for (const element of elements) byId.set(element.id, element);
  let out = null;
  for (let i = 0; i < elements.length; i += 1) {
    const text = elements[i];
    const maxWidth = wrapTarget(text, byId);
    if (!maxWidth || !(maxWidth > 0)) continue;
    const source = text.originalText || text.text;
    if (!source) continue;
    const font = fontStringFor(text);
    const wrapped = wrapText(source, maxWidth, (value) => measure(value, font));
    if (text.text === wrapped) continue;
    out = out ?? elements.slice();
    out[i] = {
      ...text,
      text: wrapped,
      height: round(wrapped.split("\n").length * text.fontSize * text.lineHeight),
    };
  }
  return out;
}
