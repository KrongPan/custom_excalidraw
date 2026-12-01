/* ---------------------------------------------------------- arrow magnets */
/**
 * The geometry half of the magnetic arrow tip: given a scene point and the
 * current zoom, work out the shape it should be pulled to and the exact outline
 * point the tip lands on. The rule the pointer layer follows:
 *
 * - within MAGNET_ZONE screen px of an outline, inside or outside, the tip sits
 *   on the nearest outline point;
 * - within ANCHOR_ZONE screen px of a corner, an edge midpoint or (for an
 *   ellipse) one of its four cardinal points, the tip jumps to that anchor;
 * - once stuck to a shape the tip stays on it out to STICKY_ZONE screen px, so
 *   sliding along an edge or crossing it never drops the magnet by accident;
 * - further away nothing happens and Excalidraw places the tip freely.
 *
 * Anchors get a small head start (ANCHOR_PULL) when two shapes compete, so
 * corners feel sticky without stealing a tip that clearly belongs elsewhere.
 * Every radius is in screen pixels, so the pull feels identical at any zoom.
 *
 * The reverse direction is below: the same pull with the roles swapped, so a
 * dragged shape is nudged until its outline touches a free arrow end.
 *
 * Pure data in, data out: no Excalidraw imports, so node can test it.
 */
import { arrowEndPoint, pinFromPoint, pointFromPin, rotatePoint } from "./arrowPin.js";

/** How far from an outline, in screen px, the tip starts to be pulled. */
export const MAGNET_ZONE = 48;
/** How far from a corner or edge midpoint, in screen px, the anchor takes over. */
export const ANCHOR_ZONE = 16;
/** How far out a tip that already caught a shape may drift before it lets go. */
export const STICKY_ZONE = 72;
/** Screen px of head start an anchor gets when a nearer outline competes. */
const ANCHOR_PULL = 4;
/** A bound end this much farther out than at drag start is clearly leaving. */
export const AWAY_EPS = 8;

/** Shapes Excalidraw will bind an arrow to and whose outline we can project. */
const MAGNET_TYPES = new Set(["rectangle", "diamond", "ellipse", "text", "image"]);

/* Corners first, then edge midpoints: the order is also the anchor priority. */
const RECT_ANCHORS = [[0, 0], [0.5, 0], [1, 0], [1, 0.5], [1, 1], [0.5, 1], [0, 1], [0, 0.5]];
const DIAMOND_ANCHORS = [[0.5, 0], [0.75, 0.25], [1, 0.5], [0.75, 0.75], [0.5, 1], [0.25, 0.75], [0, 0.5], [0.25, 0.25]];
const ELLIPSE_ANCHORS = [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]];

/**
 * A shape the magnet may pull to: bindable, visible, unlocked, and the outer
 * frame only — a table or ER entity collapses to its frame, never its cells.
 */
export function isMagnetShape(el) {
  if (!el || el.isDeleted || el.locked) return false;
  if (!MAGNET_TYPES.has(el.type)) return false;
  if (!(el.width > 0) || !(el.height > 0)) return false;
  if (el.containerId) return false; // text living inside another element
  if (el.customData?.grid && el.customData?.frame !== true) return false; // table/entity innards
  return true;
}

/** Normalised anchors of a shape, in the same space arrowPin pins use. */
export function anchorPins(el) {
  if (el.type === "ellipse") return ELLIPSE_ANCHORS;
  if (el.type === "diamond") return DIAMOND_ANCHORS;
  return RECT_ANCHORS;
}

/** Scene coordinates of a pin on a shape, or null when it cannot be placed. */
const pinPoint = (el, pin) => {
  const point = pointFromPin(el, pin);
  return point ? { x: point[0], y: point[1] } : null;
};

/** Screen-pixel distance from a scene point to a shape's outline. */
export function outlineDistance(el, x, y, zoom = 1) {
  const point = pinPoint(el, pinFromPoint(el, x, y));
  if (!point) return Infinity;
  return Math.hypot(point.x - x, point.y - y) * (zoom > 0 ? zoom : 1);
}

/**
 * Snap one shape's outline to a scene point, or null when the point is out of
 * range. `score` ranks candidates across shapes: anchors carry ANCHOR_PULL.
 * `reach` widens the outline radius for a shape the tip is already stuck to.
 */
export function snapToShape(el, x, y, zoom = 1, { reach = MAGNET_ZONE } = {}) {
  const scale = zoom > 0 ? zoom : 1;
  const [cx, cy] = [el.x + el.width / 2, el.y + el.height / 2];
  let best = null;
  for (const [u, v] of anchorPins(el)) {
    /* an anchor is measured where the corner looks, before a rounded corner
       pulls it inwards, and lands on the outline point it projects to */
    const [ax, ay] = rotatePoint(el.x + u * el.width, el.y + v * el.height, cx, cy, el.angle);
    const distance = Math.hypot(ax - x, ay - y) * scale;
    if (distance > ANCHOR_ZONE) continue;
    const point = pinPoint(el, { u, v });
    if (!point) continue;
    const score = distance - ANCHOR_PULL;
    if (!best || score < best.score) {
      best = { x: point.x, y: point.y, anchor: true, pin: { u, v }, distance, score };
    }
  }
  if (best) return best;

  const pin = pinFromPoint(el, x, y);
  const point = pinPoint(el, pin);
  if (!point) return null;
  const distance = Math.hypot(point.x - x, point.y - y) * scale;
  if (distance > reach) return null;
  return { x: point.x, y: point.y, anchor: false, pin, distance, score: distance };
}

/**
 * A table or ER entity whose frame element has not been written yet still reads
 * as one rectangle: the union of its cells. Returns those synthetic boxes.
 */
function gridFrames(elements) {
  const open = new Map();
  const framed = new Set();
  for (const el of elements) {
    const grid = el.customData?.grid;
    if (!grid) continue;
    if (el.isDeleted || el.locked) continue;
    if (el.customData.frame === true) {
      framed.add(grid);
      continue;
    }
    if (!(el.width > 0) || !(el.height > 0)) continue;
    const box = open.get(grid);
    if (!box) {
      open.set(grid, { x: el.x, y: el.y, right: el.x + el.width, bottom: el.y + el.height });
      continue;
    }
    box.x = Math.min(box.x, el.x);
    box.y = Math.min(box.y, el.y);
    box.right = Math.max(box.right, el.x + el.width);
    box.bottom = Math.max(box.bottom, el.y + el.height);
  }
  const boxes = [];
  for (const [grid, box] of open) {
    if (framed.has(grid)) continue; // the real frame already competes
    boxes.push({ id: `grid:${grid}`, type: "rectangle", x: box.x, y: box.y, width: box.right - box.x, height: box.bottom - box.y, angle: 0 });
  }
  return boxes;
}

/**
 * The shape nearest a scene point whose outline is in range, or null.
 * `exclude` holds element ids to skip (the arrow's own far shape). `sticky` is
 * the shape the tip already caught: it keeps the tip out to STICKY_ZONE even
 * when another shape's outline is closer, which is what makes the magnet hold.
 */
export function findMagnetSnap(elements, x, y, zoom = 1, { exclude, sticky } = {}) {
  const scale = zoom > 0 ? zoom : 1;
  const reach = MAGNET_ZONE / scale;
  const candidates = [];
  for (const el of elements) {
    if (!isMagnetShape(el)) continue;
    if (exclude && exclude.has(el.id)) continue;
    candidates.push(el);
  }
  for (const box of gridFrames(elements)) {
    if (exclude && exclude.has(box.id)) continue;
    candidates.push(box);
  }

  /* Hysteresis first: a caught shape keeps the tip until it is clearly gone,
     so moving along an edge or just past a corner does not flicker. */
  if (sticky) {
    for (const el of candidates) {
      if (el.id !== sticky) continue;
      const hit = keepShape(el, x, y, scale);
      if (hit) return hit;
    }
  }

  let best = null;
  for (const el of candidates) {
    // cheap rejection before the outline projection: rotation swings the box
    const slack = el.angle ? Math.hypot(el.width, el.height) / 2 : 0;
    const pad = reach + slack;
    if (x < el.x - pad || x > el.x + el.width + pad) continue;
    if (y < el.y - pad || y > el.y + el.height + pad) continue;
    const hit = snapToShape(el, x, y, scale);
    if (!hit) continue;
    if (!best || hit.score < best.score) {
      best = { element: el, x: hit.x, y: hit.y, anchor: hit.anchor, pin: hit.pin, distance: hit.distance, score: hit.score };
    }
  }
  return best;
}

/** One caught shape at the wider station-keeping radius, or null. */
function keepShape(el, x, y, scale) {
  const hit = snapToShape(el, x, y, scale, { reach: STICKY_ZONE / scale });
  if (!hit) return null;
  return { element: el, x: hit.x, y: hit.y, anchor: hit.anchor, pin: hit.pin, distance: hit.distance, score: hit.score };
}

/* -------------------------------------------- reverse magnets (shape drag) */
/**
 * Free arrow ends in the scene: one entry per endpoint that nothing is bound to
 * yet. `skip` holds element ids to leave out (the drag selection itself, so an
 * arrow that moves with the shapes never pulls them). Arrows with their own
 * routing — table/ER relations, elbow arrows — are not magnet targets.
 */
export function freeArrowEnds(elements, skip) {
  const live = new Set();
  for (const el of elements) {
    if (!el.isDeleted) live.add(el.id);
  }
  const ends = [];
  for (const el of elements) {
    if (el.type !== "arrow" || el.isDeleted || el.elbowed) continue;
    if (skip && skip.has(el.id)) continue;
    if (el.customData?.relation || el.customData?.grid) continue;
    const last = (el.points?.length || 0) - 1;
    if (last < 1) continue;
    if (!isBound(el.startBinding, live)) ends.push({ element: el, index: 0 });
    if (!isBound(el.endBinding, live)) ends.push({ element: el, index: last });
  }
  return ends;
}

/** A binding only holds an end while the element it names is still on the board. */
function isBound(binding, live) {
  return Boolean(binding?.elementId) && live.has(binding.elementId);
}

/**
 * The nearest (dragged shape outline -> free arrow end) pull, or null when no
 * tip is in range. `shapes` are the dragged shapes where the pointer alone would
 * put them; the winner's `x`/`y` is the outline point and `tip` the arrow end.
 * `sticky` is the pull that already caught: it holds out to STICKY_ZONE so the
 * shape does not let go the moment the pointer drifts past the tip.
 */
export function findArrowEndSnap(shapes, ends, zoom = 1, { sticky } = {}) {
  const scale = zoom > 0 ? zoom : 1;
  if (sticky) {
    const caught = catchArrowEnd(shapes, ends, scale, sticky, STICKY_ZONE);
    if (caught) return caught;
  }
  let best = null;
  for (const end of ends) {
    const point = arrowEndPoint(end.element, end.index);
    if (!point) continue;
    const tip = { x: point[0], y: point[1] };
    for (const el of shapes) {
      const hit = snapToShape(el, tip.x, tip.y, scale);
      if (!hit) continue;
      if (!best || hit.score < best.score) {
        best = { shape: el, end, tip, x: hit.x, y: hit.y, anchor: hit.anchor, distance: hit.distance, score: hit.score };
      }
    }
  }
  return best;
}

/** One already-caught (shape, arrow end) pair at a wider radius, or null. */
function catchArrowEnd(shapes, ends, scale, sticky, reach) {
  for (const end of ends) {
    if (end.element.id !== sticky.arrowId || end.index !== sticky.index) continue;
    const point = arrowEndPoint(end.element, end.index);
    if (!point) return null;
    const tip = { x: point[0], y: point[1] };
    for (const el of shapes) {
      if (el.id !== sticky.shapeId) continue;
      const hit = snapToShape(el, tip.x, tip.y, scale, { reach: reach / scale });
      if (!hit) return null;
      return { shape: el, end, tip, x: hit.x, y: hit.y, anchor: hit.anchor, distance: hit.distance, score: hit.score };
    }
  }
  return null;
}
