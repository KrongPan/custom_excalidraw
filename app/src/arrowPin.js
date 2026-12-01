/* ------------------------------------------------------------- arrow pins */
/**
 * Keep a bound arrow endpoint at the exact outline point it was attached to.
 *
 * Excalidraw stores a binding as `focus` + `gap`. A focus is not a free point:
 * it lies on one of four rays from the shape's centre (box corners for a
 * rectangle, edge midpoints for a diamond), so whenever the shape moves or the
 * arrow's free end is dragged the engine recomputes the endpoint towards one of
 * those rays and the tip slides along the edge.
 *
 * This module remembers the attach point as a normalised position `[u, v]`
 * inside the bound shape (rotation aware) and rewrites the endpoint back onto
 * that point after every edit. `gap` is set to 0 so the tip sits on the stroke
 * instead of floating a few pixels away. Dragging the bound end itself is the
 * one action that re-picks the point; moving the shape, resizing it, rotating
 * it or dragging the arrow's free end keeps the stored one.
 *
 * Pure data in, data out: no Excalidraw imports, so node can test it.
 */
import { bumpElement } from "./table.js";

/** Binding gap stored on a pinned side: the arrowhead tip touches the stroke. */
export const PIN_GAP = 0;
/** Below this the endpoint is already at the pin; above it the user re-picked. */
const APPLY_EPS = 0.05;
const SAME_EPS = 1e-6;
/** A moved bound end that lands this far from the pin counts as a re-pick. */
const REPICK_EPS = 0.75;
const PROPORTIONAL_RADIUS = 0.25;
const ADAPTIVE_RADIUS = 32;

const RECTANGULOIDS = new Set([
  "rectangle",
  "text",
  "image",
  "iframe",
  "embeddable",
  "frame",
  "magicframe",
]);

export function rotatePoint(x, y, cx, cy, angle) {
  if (!angle) return [x, y];
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const dx = x - cx;
  const dy = y - cy;
  return [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
}

function centerOf(el) {
  return [el.x + el.width / 2, el.y + el.height / 2];
}

function radiusOf(el) {
  const type = el.roundness?.type;
  if (type == null) return 0;
  const base = Math.min(el.width, el.height);
  if (type === 1 || type === 2) return base * PROPORTIONAL_RADIUS;
  if (type === 3) {
    const fixed = el.roundness?.value ?? ADAPTIVE_RADIUS;
    const cutoff = fixed / PROPORTIONAL_RADIUS;
    return base <= cutoff ? base * PROPORTIONAL_RADIUS : fixed;
  }
  return 0;
}

function nearestOnSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2)) : 0;
  const x = x1 + t * dx;
  const y = y1 + t * dy;
  return { x, y, d: Math.hypot(px - x, py - y) };
}

function nearestOnPolyline(px, py, points) {
  let best = null;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const hit = nearestOnSegment(px, py, a[0], a[1], b[0], b[1]);
    if (!best || hit.d < best.d) best = hit;
  }
  return best;
}

/** Nearest point on a (possibly rounded) rectangle border. */
function nearestOnRoundedRect(px, py, x, y, width, height, radius) {
  const r = Math.max(0, Math.min(radius, width / 2, height / 2));
  const cx = x + width / 2;
  const cy = y + height / 2;
  const halfW = width / 2;
  const halfH = height / 2;
  const qx = Math.abs(px - cx) - (halfW - r);
  const qy = Math.abs(py - cy) - (halfH - r);
  const signX = px < cx ? -1 : 1;
  const signY = py < cy ? -1 : 1;

  if (qx > 0 && qy > 0) {
    const len = Math.hypot(qx, qy) || 1;
    return {
      x: cx + signX * (halfW - r + (qx / len) * r),
      y: cy + signY * (halfH - r + (qy / len) * r),
    };
  }
  if (qx <= 0 && qy <= 0) {
    const candidates = [
      { x, y: py, d: Math.abs(px - x) },
      { x: x + width, y: py, d: Math.abs(x + width - px) },
      { x: px, y, d: Math.abs(py - y) },
      { x: px, y: y + height, d: Math.abs(y + height - py) },
    ];
    candidates.sort((a, b) => a.d - b.d);
    return candidates[0];
  }
  if (qx > 0) {
    return { x: px < cx ? x : x + width, y: Math.max(y + r, Math.min(cy + (py - cy), y + height - r)) };
  }
  return { x: Math.max(x + r, Math.min(px, x + width - r)), y: py < cy ? y : y + height };
}

/** Nearest point on an ellipse, sampled then refined (x/y are absolute). */
function nearestOnEllipse(px, py, cx, cy, rx, ry) {
  if (!rx || !ry) return { x: cx, y: cy };
  const angleOf = (t) => [cx + rx * Math.cos(t), cy + ry * Math.sin(t)];
  let bestT = 0;
  let bestD = Infinity;
  const samples = 360;
  for (let i = 0; i < samples; i += 1) {
    const t = (i / samples) * Math.PI * 2;
    const [x, y] = angleOf(t);
    const d = (x - px) ** 2 + (y - py) ** 2;
    if (d < bestD) {
      bestD = d;
      bestT = t;
    }
  }
  let lo = bestT - Math.PI / samples;
  let hi = bestT + Math.PI / samples;
  for (let i = 0; i < 40; i += 1) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    const [x1, y1] = angleOf(m1);
    const [x2, y2] = angleOf(m2);
    if ((x1 - px) ** 2 + (y1 - py) ** 2 < (x2 - px) ** 2 + (y2 - py) ** 2) hi = m2;
    else lo = m1;
  }
  const [x, y] = angleOf((lo + hi) / 2);
  return { x, y };
}

/** Nearest point on the shape's visible outline, in unrotated local space. */
function nearestOnOutline(el, px, py) {
  if (el.type === "ellipse") {
    const [cx, cy] = centerOf(el);
    return nearestOnEllipse(px, py, cx, cy, el.width / 2, el.height / 2);
  }
  if (el.type === "diamond") {
    const points = [
      [el.x + el.width / 2, el.y],
      [el.x + el.width, el.y + el.height / 2],
      [el.x + el.width / 2, el.y + el.height],
      [el.x, el.y + el.height / 2],
    ];
    return nearestOnPolyline(px, py, points);
  }
  if (RECTANGULOIDS.has(el.type) || el.type == null) {
    return nearestOnRoundedRect(px, py, el.x, el.y, el.width, el.height, radiusOf(el));
  }
  return nearestOnRoundedRect(px, py, el.x, el.y, el.width, el.height, 0);
}

/** Scene point of a normalised pin on the current shape. */
export function pointFromPin(el, pin) {
  if (!el || !pin || !(el.width > 0) || !(el.height > 0)) return null;
  let lx = el.x + pin.u * el.width;
  let ly = el.y + pin.v * el.height;
  if (RECTANGULOIDS.has(el.type) && radiusOf(el) > 0) {
    const hit = nearestOnRoundedRect(lx, ly, el.x, el.y, el.width, el.height, radiusOf(el));
    lx = hit.x;
    ly = hit.y;
  }
  const [cx, cy] = centerOf(el);
  return rotatePoint(lx, ly, cx, cy, el.angle);
}

/** Normalised pin of a scene point: nearest point on the outline, rotation aware. */
export function pinFromPoint(el, x, y) {
  const [cx, cy] = centerOf(el);
  const [lx, ly] = rotatePoint(x, y, cx, cy, -el.angle);
  const hit = nearestOnOutline(el, lx, ly);
  return {
    u: el.width ? (hit.x - el.x) / el.width : 0.5,
    v: el.height ? (hit.y - el.y) / el.height : 0.5,
  };
}

/** Scene point of a local arrow point, honouring the arrow's own rotation. */
export function arrowEndPoint(arrow, index) {
  const point = arrow.points[index];
  if (!point) return null;
  const xs = arrow.points.map((p) => p[0]);
  const ys = arrow.points.map((p) => p[1]);
  const cx = arrow.x + (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = arrow.y + (Math.min(...ys) + Math.max(...ys)) / 2;
  return rotatePoint(arrow.x + point[0], arrow.y + point[1], cx, cy, arrow.angle);
}

/** Copy of `arrow` whose `index` endpoint sits exactly on `global`. */
function withEndpoint(arrow, index, global) {
  const points = arrow.points.map((point) => [point[0], point[1]]);
  const xs = arrow.points.map((p) => p[0]);
  const ys = arrow.points.map((p) => p[1]);
  const cx = arrow.x + (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = arrow.y + (Math.min(...ys) + Math.max(...ys)) / 2;
  // Inverse of arrowEndPoint: undo the element rotation, then make the
  // point local to the element origin (matches pointFromAbsoluteCoords).
  const [gx, gy] = rotatePoint(global[0], global[1], cx, cy, -arrow.angle);
  const lx = gx - arrow.x;
  const ly = gy - arrow.y;

  let x = arrow.x;
  let y = arrow.y;
  if (index === 0) {
    // Mirror LinearElementEditor.movePoints: keep points[0] where it is and
    // move the element origin instead, so the local-first-point invariant holds.
    const offsetX = lx - points[0][0];
    const offsetY = ly - points[0][1];
    for (const point of points) {
      point[0] -= offsetX;
      point[1] -= offsetY;
    }
    const nextXs = points.map((p) => p[0]);
    const nextYs = points.map((p) => p[1]);
    const dX = (Math.min(...xs) + Math.max(...xs)) / 2 - (Math.min(...nextXs) + Math.max(...nextXs)) / 2;
    const dY = (Math.min(...ys) + Math.max(...ys)) / 2 - (Math.min(...nextYs) + Math.max(...nextYs)) / 2;
    const [rx, ry] = rotatePoint(offsetX, offsetY, dX, dY, arrow.angle);
    x += rx;
    y += ry;
  } else {
    points[index] = [lx, ly];
  }

  const nextXs = points.map((p) => p[0]);
  const nextYs = points.map((p) => p[1]);
  return {
    x,
    y,
    width: Math.max(...nextXs) - Math.min(...nextXs),
    height: Math.max(...nextYs) - Math.min(...nextYs),
    points,
  };
}

function sameShape(a, b) {
  if (!a || !b) return false;
  return (
    Math.abs(a.x - b.x) <= SAME_EPS &&
    Math.abs(a.y - b.y) <= SAME_EPS &&
    Math.abs(a.width - b.width) <= SAME_EPS &&
    Math.abs(a.height - b.height) <= SAME_EPS &&
    Math.abs((a.angle || 0) - (b.angle || 0)) <= SAME_EPS
  );
}

function shapeOf(el) {
  return { x: el.x, y: el.y, width: el.width, height: el.height, angle: el.angle || 0 };
}

function distance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function samePoint(a, b) {
  if (!a || !b) return a === b;
  return Math.abs(a[0] - b[0]) <= SAME_EPS && Math.abs(a[1] - b[1]) <= SAME_EPS;
}

function isRelationArrow(arrow) {
  const relation = arrow.customData?.relation;
  return Boolean(relation?.fromGrid && relation?.toGrid);
}

/**
 * One arrow's pinned sides. Returns `{ arrow, changed }`; `arrow` is the same
 * reference when nothing needed rewriting.
 */
function pinOneArrow(arrow, elementsMap, create) {
  const last = arrow.points.length - 1;
  const sides = [
    { key: "start", bindingKey: "startBinding", index: 0 },
    { key: "end", bindingKey: "endBinding", index: last },
  ];
  const oldPins = arrow.customData?.arrowPin;
  const nextPins = { ...(oldPins || {}) };
  let changed = false;
  let working = arrow;
  let bindings = null;

  for (const side of sides) {
    const binding = arrow[side.bindingKey];
    const stored = oldPins?.[side.key];

    if (!binding || !binding.elementId) {
      if (stored) {
        delete nextPins[side.key];
        changed = true;
      }
      continue;
    }

    const shape = elementsMap.get(binding.elementId);
    if (!shape || shape.isDeleted) continue;

    const current = arrowEndPoint(working, side.index);
    const otherIndex = side.index === 0 ? last : 0;
    const otherCurrent = otherIndex === side.index ? null : arrowEndPoint(working, otherIndex);
    if (!current) continue;

    let pin = stored && stored.elementId === binding.elementId ? stored : null;
    const snapshot = shapeOf(shape);

    if (pin) {
      const shapeMoved = !sameShape(pin.shape, snapshot);
      // Moving the arrow's free end makes the engine recompute this endpoint
      // too; that is not the person re-picking the bound point.
      const otherMoved =
        Array.isArray(pin.other) &&
        otherCurrent != null &&
        distance(pin.other, otherCurrent) > REPICK_EPS;
      if (shapeMoved) {
        pin = { ...pin, shape: snapshot, other: otherCurrent };
      } else if (otherMoved) {
        pin = { ...pin, other: otherCurrent };
      } else {
        const expected = pointFromPin(shape, pin);
        // With both the shape and the other end still, only a bound-end drag
        // can have moved this endpoint: the person picked a new point.
        if (expected && distance(current, expected) > REPICK_EPS) {
          pin = {
            ...pinFromPoint(shape, current[0], current[1]),
            elementId: shape.id,
            shape: snapshot,
            other: otherCurrent,
          };
        } else if (!Array.isArray(pin.other)) {
          pin = { ...pin, other: otherCurrent };
        }
      }
    } else if (create) {
      pin = {
        ...pinFromPoint(shape, current[0], current[1]),
        elementId: shape.id,
        shape: snapshot,
        other: otherCurrent,
      };
    } else {
      continue;
    }

    const target = pointFromPin(shape, pin);
    if (target && distance(current, target) > APPLY_EPS) {
      // Apply straight away so a second pinned side is measured against the
      // already-corrected geometry (a connector bound at both ends).
      working = { ...working, ...withEndpoint(working, side.index, target) };
      changed = true;
    }

    if (binding.gap !== PIN_GAP) {
      bindings = bindings || {};
      bindings[side.bindingKey] = { ...binding, gap: PIN_GAP };
      changed = true;
    }

    if (
      stored?.u !== pin.u ||
      stored?.v !== pin.v ||
      !sameShape(stored?.shape, pin.shape) ||
      stored?.elementId !== pin.elementId ||
      !samePoint(stored?.other, pin.other)
    ) {
      changed = true;
    }
    nextPins[side.key] = pin;
  }

  if (!changed) return { arrow, changed: false };

  const geometry = bindings || {};

  const customData = { ...(arrow.customData || {}) };
  if (nextPins.start || nextPins.end) customData.arrowPin = nextPins;
  else delete customData.arrowPin;

  const patch = { ...geometry, customData: Object.keys(customData).length ? customData : undefined };
  return { arrow: bumpElement(working, patch), changed: true };
}

/**
 * Pin every bound arrow in `elements` to its stored attach point.
 *
 * `create: false` only re-applies pins that are already stored (used on load,
 * so merely opening an old board never edits it). Returns the new array or
 * `null` when nothing changed.
 */
export function pinArrowEnds(elements, options = {}) {
  const create = options.create !== false;
  const elementsMap = new Map();
  for (const el of elements) {
    if (!el.isDeleted) elementsMap.set(el.id, el);
  }

  let changed = false;
  const next = elements.map((el) => {
    if (!el || el.type !== "arrow" || el.isDeleted || el.elbowed) return el;
    if (isRelationArrow(el)) return el;
    const result = pinOneArrow(el, elementsMap, create);
    if (result.changed) changed = true;
    return result.arrow;
  });

  return changed ? next : null;
}

/** True when `point` sits on the element's outline within `tolerance` px. */
export function isPointOnOutline(el, x, y, tolerance = 0.5) {
  const [cx, cy] = centerOf(el);
  const [lx, ly] = rotatePoint(x, y, cx, cy, -el.angle);
  const hit = nearestOnOutline(el, lx, ly);
  return Math.hypot(hit.x - lx, hit.y - ly) <= tolerance;
}

/**
 * Focus hint for an end that was just bound. Excalidraw only reads it when it
 * recomputes a bound endpoint on its own (a shape drag with gap 0), and that
 * target is always an interior point on the box diagonal; this value aims that
 * point at the tip's own quadrant, so the tip drifts as little as the engine
 * allows. The stored pin is what owns the real point.
 */
function focusForTip(shape, tip) {
  if (!(shape.width > 0) || !(shape.height > 0)) return 0;
  const [cx, cy] = centerOf(shape);
  const [lx, ly] = rotatePoint(tip[0], tip[1], cx, cy, -(shape.angle || 0));
  const ratio = (Math.abs((lx - cx) / (shape.width / 2)) + Math.abs((ly - cy) / (shape.height / 2))) / 2;
  return Math.min(1, Math.max(0.05, ratio));
}

/**
 * Bind a free arrow end to the shape it already touches and store its pin. This
 * is the reverse magnet's release: the shape was nudged until its outline met
 * the tip, so the arrow's own geometry is left exactly where it is. Returns the
 * new elements array, or null when the end is no longer free or its tip has
 * drifted off the outline.
 */
export function bindArrowEndToShape(elements, end, tolerance = 1.5) {
  const { arrowId, index, shapeId } = end || {};
  const elementsMap = new Map();
  for (const el of elements) {
    if (!el.isDeleted) elementsMap.set(el.id, el);
  }
  const arrow = elementsMap.get(arrowId);
  const shape = elementsMap.get(shapeId);
  if (!arrow || !shape || arrow.type !== "arrow") return null;
  if (arrow.elbowed || isRelationArrow(arrow)) return null;
  const last = arrow.points.length - 1;
  if (index !== 0 && index !== last) return null;
  const bindingKey = index === 0 ? "startBinding" : "endBinding";
  if (arrow[bindingKey]) return null; // something bound it meanwhile

  const tip = arrowEndPoint(arrow, index);
  if (!tip || !isPointOnOutline(shape, tip[0], tip[1], tolerance)) return null;

  const side = index === 0 ? "start" : "end";
  const pin = {
    ...pinFromPoint(shape, tip[0], tip[1]),
    elementId: shape.id,
    shape: shapeOf(shape),
    other: arrowEndPoint(arrow, index === 0 ? last : 0),
  };
  const customData = { ...(arrow.customData || {}) };
  customData.arrowPin = { ...(arrow.customData?.arrowPin || {}), [side]: pin };
  const binding = { elementId: shape.id, focus: focusForTip(shape, tip), gap: PIN_GAP };
  // Excalidraw keeps a binding from both sides: the shape's own list is what
  // makes it carry the arrow along and unbind it when the shape goes away.
  const bound = shape.boundElements || [];
  const boundElements = bound.some((entry) => entry.type === "arrow" && entry.id === arrow.id)
    ? bound
    : [...bound, { type: "arrow", id: arrow.id }];

  return elements.map((el) => {
    if (el.id === arrow.id) return bumpElement(el, { [bindingKey]: binding, customData });
    if (el.id === shape.id) return bumpElement(el, { boundElements });
    return el;
  });
}
