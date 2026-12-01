import { useEffect, useRef } from "react";
import { AWAY_EPS, findArrowEndSnap, findMagnetSnap, freeArrowEnds, isMagnetShape, outlineDistance } from "./arrowMagnet.js";
import { bindArrowEndToShape } from "./arrowPin.js";

/* The live half of the magnetic arrow tip.

   Excalidraw 0.18.1 puts an arrow end exactly under the pointer while it is
   being dragged and only looks for a binding on release. Instead of writing the
   scene mid-drag (one save per frame), this overlay re-labels the coordinates of
   the pointer events Excalidraw is about to read: while the dragged end is near
   a shape, every pointermove and the pointerup report the snapped point, so the
   arrow is drawn at the magnet and released there. Excalidraw then binds that
   end and the existing arrowPin pass keeps it. The dot on the canvas is only
   feedback: it reads the same snap the events carry.

   Which end is being dragged comes from the engine itself — `newElement` while
   an arrow is being drawn, `editingLinearElement.selectedPointsIndices` while an
   existing endpoint is dragged — so whole-arrow moves and midpoint edits are
   left alone. Alt/Option while dragging switches the magnet off.

   The reverse direction runs on the same listeners: while a selection drag moves
   shapes, the shape whose outline comes near a free arrow end is carried a few
   px further so its outline touches that end exactly. Excalidraw places every
   dragged element at its pointerdown position plus the cumulative pointer delta,
   so the offset is measured against that same un-nudged position. The release
   then binds the arrow end and stores its pin; the arrow itself never moves. */

/** Reuse the geometry of a move while it stays inside this many screen px. */
const STILL = 0.75;

export default function ArrowMagnet({ apiRef, canvasRef }) {
  const rootRef = useRef(null);
  const dotRef = useRef(null);
  const ringRef = useRef(null);
  const dragRef = useRef(null);
  const snapRef = useRef(null);
  const frameRef = useRef(0);

  useEffect(() => {
    const host = canvasRef.current;
    if (!host) return undefined;


    const zoomOf = (state) => state.zoom?.value || 1;

    const sceneOf = (event, state) => {
      const zoom = zoomOf(state);
      return {
        x: (event.clientX - (state.offsetLeft || 0)) / zoom - (state.scrollX || 0),
        y: (event.clientY - (state.offsetTop || 0)) / zoom - (state.scrollY || 0),
      };
    };

    const clientOf = (point, state) => {
      const zoom = zoomOf(state);
      return {
        x: (point.x + (state.scrollX || 0)) * zoom + (state.offsetLeft || 0),
        y: (point.y + (state.scrollY || 0)) * zoom + (state.offsetTop || 0),
      };
    };

    /** Make the event Excalidraw reads report `point` instead of the pointer. */
    const rewire = (event, point) => {
      const values = {
        clientX: point.x,
        clientY: point.y,
        pageX: point.x + window.scrollX,
        pageY: point.y + window.scrollY,
        offsetX: point.x,
        offsetY: point.y,
      };
      for (const key of Object.keys(values)) {
        Object.defineProperty(event, key, { configurable: true, get: () => values[key] });
      }
    };

    const hide = () => {
      const root = rootRef.current;
      if (root) root.style.display = "none";
    };

    /* Paint loop: the dot has to follow zooming and scrolling while the pointer
       is still, so it is placed per frame instead of once per move. */
    const loop = () => {
      frameRef.current = 0;
      const snap = snapRef.current;
      const api = apiRef.current;
      const root = rootRef.current;
      const dot = dotRef.current;
      const ring = ringRef.current;
      if (!snap || !api || !root || !dot) {
        hide();
        return;
      }
      const state = api.getAppState();
      const zoom = zoomOf(state);
      const rect = host.getBoundingClientRect();
      const left = (snap.x + (state.scrollX || 0)) * zoom + (state.offsetLeft || 0) - rect.left;
      const top = (snap.y + (state.scrollY || 0)) * zoom + (state.offsetTop || 0) - rect.top;
      root.style.display = "block";
      dot.style.left = `${left}px`;
      dot.style.top = `${top}px`;
      if (ring) {
        ring.style.display = snap.anchor ? "block" : "none";
        if (snap.anchor) {
          ring.style.left = `${left}px`;
          ring.style.top = `${top}px`;
        }
      }
      frameRef.current = window.requestAnimationFrame(loop);
    };

    const stopLoop = () => {
      if (frameRef.current) {
        window.cancelAnimationFrame(frameRef.current);
        frameRef.current = 0;
      }
    };

    const startLoop = () => {
      if (!frameRef.current) frameRef.current = window.requestAnimationFrame(loop);
    };

    /** Forget the pulled position a drag is carrying, without ending the drag. */
    const clearPull = (drag) => {
      if (!drag) return;
      drag.mode = null;
      drag.lastOffset = { x: 0, y: 0 };
      drag.snap = null;
    };

    const drop = () => {
      clearPull(dragRef.current);
      snapRef.current = null;
      stopLoop();
      hide();
    };

    /** The arrow end under the pointer, or null when nothing is being dragged. */
    const draggedEnd = (state, elements) => {
      const draft = state.newElement;
      if (draft && draft.type === "arrow" && draft.points?.length) {
        return { arrow: draft, index: draft.points.length - 1 };
      }
      const editing = state.editingLinearElement;
      if (!editing) return null;
      const arrow = elements.find((el) => el.id === editing.elementId && el.type === "arrow" && !el.isDeleted);
      if (!arrow || arrow.customData?.relation) return null;
      const chosen = editing.selectedPointsIndices || [];
      if (chosen.length !== 1) return null; // both ends or a midpoint: not one tip
      const last = arrow.points.length - 1;
      if (chosen[0] === last) return { arrow, index: last };
      if (chosen[0] === 0) return { arrow, index: 0 };
      return null;
    };

    /** The shape the arrow's far end sits on, which must not attract the tip. */
    const farShapeId = (arrow, index) => {
      const binding = index === 0 ? arrow.endBinding : arrow.startBinding;
      const pin = arrow.customData?.arrowPin;
      const stored = index === 0 ? pin?.end : pin?.start;
      return binding?.elementId || stored?.elementId || null;
    };

    /* The far shape keeps its pull until the pointer is clearly off it, so a tip
       that starts on a shape does not jump back to that shape's own outline. */
    const exclusions = (elements, end, pointer, zoom, drag) => {
      const exclude = new Set();
      const id = farShapeId(end.arrow, end.index);
      if (!id) return exclude;
      const shape = elements.find((el) => el.id === id && !el.isDeleted);
      if (!shape) return exclude;
      const away = outlineDistance(shape, pointer.x, pointer.y, zoom);
      if (drag.away == null) drag.away = away;
      if (away > drag.away + AWAY_EPS) exclude.add(id);
      return exclude;
    };

    /** Pull the arrow end being dragged to the nearest shape. */
    const trackArrow = (event, state, elements, end, drag) => {
      const pointer = sceneOf(event, state);
      const zoom = zoomOf(state);
      const exclude = exclusions(elements, end, pointer, zoom, drag);
      const hit = findMagnetSnap(elements, pointer.x, pointer.y, zoom, { exclude });
      if (!hit) return false;
      snapRef.current = { x: hit.x, y: hit.y, anchor: hit.anchor };
      rewire(event, clientOf({ x: hit.x, y: hit.y }, state));
      return true;
    };

    /**
     * Pull the dragged shapes so the nearest free arrow end sits on the outline
     * of one of them, and rewire the event for that extra offset.
     */
    const trackShape = (event, state, elements, drag) => {
      drag.mode = "shape";
      drag.lastOffset = { x: 0, y: 0 };
      const pointer = sceneOf(event, state);
      /* The engine places every dragged element at its position on pointerdown
         plus the pointer's travel since then, so the nudge has to be measured
         against that same un-nudged position, never against what is on screen. */
      const step = { x: pointer.x - drag.origin.x, y: pointer.y - drag.origin.y };
      const selected = state.selectedElementIds || {};
      const shapes = [];
      for (const el of elements) {
        const start = drag.start.get(el.id);
        if (!selected[el.id] || !start) continue;
        shapes.push({ ...el, x: start.x + step.x, y: start.y + step.y });
      }
      if (!shapes.length) return false;
      const ends = freeArrowEnds(elements, new Set(Object.keys(selected)));
      if (!ends.length) return false;

      const hit = findArrowEndSnap(shapes, ends, zoomOf(state));
      if (!hit) return false;

      const offset = { x: hit.tip.x - hit.x, y: hit.tip.y - hit.y };
      drag.lastOffset = offset;
      drag.snap = { arrowId: hit.end.element.id, index: hit.end.index, shapeId: hit.shape.id };
      snapRef.current = { x: hit.tip.x, y: hit.tip.y, anchor: hit.anchor };
      rewire(event, clientOf({ x: pointer.x + offset.x, y: pointer.y + offset.y }, state));
      return true;
    };

    /** Snap whatever the pointer is dragging and rewire the event for it. */
    const track = (event) => {
      const drag = dragRef.current;
      const api = apiRef.current;
      if (!drag || !api || event.pointerId !== drag.pointerId) return false;
      if (event.altKey) {
        clearPull(drag);
        return false;
      }
      const state = api.getAppState();
      const elements = api.getSceneElements();
      const end = draggedEnd(state, elements);
      if (end) {
        drag.mode = "arrow";
        drag.snap = null;
        drag.lastOffset = { x: 0, y: 0 };
        return trackArrow(event, state, elements, end, drag);
      }
      /* Element moves follow the pointer only under the selection tool, and the
         engine owns the grid: a shape that is being grid-snapped must not be
         nudged off it. */
      if (state.activeTool?.type !== "selection" || !state.selectedElementsAreBeingDragged) return false;
      if (state.gridModeEnabled && state.gridSize) return false;
      return trackShape(event, state, elements, drag);
    };

    /* Release: once Excalidraw has finished the gesture, bind the arrow end that
       the shape was pulled to and store its pin. The arrow does not move. */
    const bindOnRelease = (api, snap) => {
      if (!apiRef.current || apiRef.current !== api) return;
      const next = bindArrowEndToShape(api.getSceneElements(), snap);
      if (next) api.updateScene({ elements: next, captureUpdate: "NEVER" });
    };

    const onDown = (event) => {
      drop();
      dragRef.current = null;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      const api = apiRef.current;
      if (!api) return;
      const state = api.getAppState();
      /* Excalidraw drags every element from the position it had at pointerdown,
         including the one this very press is about to select, so the snapshot
         cannot wait for the selection to settle. */
      const start = new Map();
      for (const el of api.getSceneElements()) {
        if (isMagnetShape(el)) start.set(el.id, { x: el.x, y: el.y });
      }
      dragRef.current = {
        pointerId: event.pointerId,
        away: null,
        at: null,
        mode: null,
        origin: sceneOf(event, state),
        start,
        lastOffset: { x: 0, y: 0 },
        snap: null,
      };
    };

    const onMove = (event) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      /* a pointer that has not really moved keeps the snap the arrow is drawn
         at; anything else gets a fresh pass, so a fast drag is never stale */
      if (drag.at && Math.abs(event.clientX - drag.at[0]) <= STILL && Math.abs(event.clientY - drag.at[1]) <= STILL) {
        const snap = snapRef.current;
        const api = apiRef.current;
        if (!snap || !api || event.altKey) return;
        if (drag.mode === "shape") {
          /* the engine re-applies the full delta on every move, so the pulled
             offset has to ride along even when the pointer rests */
          const state = api.getAppState();
          const pointer = sceneOf(event, state);
          rewire(event, clientOf({ x: pointer.x + drag.lastOffset.x, y: pointer.y + drag.lastOffset.y }, state));
          return;
        }
        rewire(event, clientOf(snap, api.getAppState()));
        return;
      }
      drag.at = [event.clientX, event.clientY];
      if (track(event)) startLoop();
      else drop();
    };

    const onUp = (event) => {
      const drag = dragRef.current;
      const api = apiRef.current;
      let pending = null;
      /* the release is the same pass as a move: it lands on the snap the arrow
         was drawn at, which is where Excalidraw then binds and pins it */
      if (drag && drag.pointerId === event.pointerId) {
        track(event);
        pending = drag.snap;
      }
      dragRef.current = null;
      drop();
      if (pending && api) window.setTimeout(() => bindOnRelease(api, pending), 0);
    };

    const onCancel = () => {
      dragRef.current = null;
      drop();
    };

    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
    return () => {
      stopLoop();
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onCancel, true);
    };
  }, [apiRef, canvasRef]);

  return (
    <div className="arrow-magnet" ref={rootRef} aria-hidden="true">
      <div className="arrow-magnet-ring" ref={ringRef} />
      <div className="arrow-magnet-dot" ref={dotRef} />
    </div>
  );
}
