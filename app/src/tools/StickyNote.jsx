import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { viewportCoordsToSceneCoords } from "@excalidraw/excalidraw";
import {
  NOTE_COLORS,
  NOTE_DEFAULT_COLOR,
  NOTE_LABEL,
  buildStickyNote,
} from "./sticky.js";

/* Sticky notes.
   One click on the board drops a note; the note is selected and its text opens
   for typing straight away, then the tool hands control back to the selection.

   0.18.1 exposes no startTextEditing on the public API, so the editor cannot be
   opened through updateScene ({appState:{editingTextElement}} is accepted but
   renders nothing). The one path that works is the editor's own double click on
   the canvas, which is what openEditor repeats once the new elements are in the
   scene. While the tool is armed an overlay covers the canvases, the same way
   the lasso keeps Excalidraw from starting its own selection. */

const HINT = "คลิกบนกระดานเพื่อแปะโน้ต · N หรือ Esc เพื่อยกเลิก";
const COLORS_W = 168;
const EDGE = 10;
const GAP = 8;

export const IconNote = () => (
  <svg
    width={17}
    height={17}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.6}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M5.4 4.2h13.2v9.9l-4.5 4.5H5.4z" />
    <path d="M18.6 14.1h-4.5v4.5" />
    <path d="M8.4 8.4h7.2M8.4 11.7h4.8" />
  </svg>
);

/* The text editor only opens from Excalidraw's own double click: keep clicking
   the note until its editor is on screen, but never more than a few times. */
function openEditor(canvasRef, apiRef, rectId, clientX, clientY) {
  let frames = 0;
  let clicks = 0;
  const tick = () => {
    const api = apiRef.current;
    const canvas = canvasRef.current?.querySelector("canvas.excalidraw__canvas.interactive");
    const placed = api?.getSceneElements?.().some((element) => element.id === rectId);
    if (canvas && placed) {
      if (document.querySelector("textarea.excalidraw-wysiwyg")) return;
      if (clicks >= 4) return;
      clicks += 1;
      canvas.dispatchEvent(
        new MouseEvent("dblclick", {
          clientX,
          clientY,
          bubbles: true,
          cancelable: true,
          view: window,
          button: 0,
        }),
      );
    }
    frames += 1;
    if (frames < 40) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

export default function StickyNote({
  apiRef,
  canvasRef,
  host,
  armed,
  onArmedChange,
  color = NOTE_DEFAULT_COLOR,
  onColorChange,
  showButton = true,
  onFit,
}) {
  const buttonRef = useRef(null);
  const popRef = useRef(null);
  const [pos, setPos] = useState(null);
  const colorRef = useRef(color);
  colorRef.current = color;

  const place = useCallback(() => {
    const button = buttonRef.current;
    const pop = popRef.current;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const left = Math.min(Math.max(EDGE, rect.left), Math.max(EDGE, vw - COLORS_W - EDGE));
    const height = pop ? pop.getBoundingClientRect().height : 0;
    const below = rect.bottom + GAP;
    const vh = document.documentElement.clientHeight;
    const top = height && below + height > vh - EDGE ? Math.max(EDGE, rect.top - GAP - height) : below;
    setPos({ left: Math.round(left), top: Math.round(top) });
  }, []);

  useLayoutEffect(() => {
    if (!armed || !showButton) {
      setPos(null);
      return;
    }
    place();
  }, [armed, place, showButton, color]);

  /* N arms the tool, the way Excalidraw arms its own tools by letter. A note
     being typed in owns the keyboard, so that wins over the shortcut. */
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== "n" && event.key !== "N") return;
      const target = event.target;
      if (target?.closest?.("input, textarea, select, [contenteditable='true']")) return;
      if (apiRef.current?.getAppState?.().editingTextElement) return;
      event.preventDefault();
      onArmedChange(!armed);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [apiRef, armed, onArmedChange]);

  useEffect(() => {
    if (!armed) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onArmedChange(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [armed, onArmedChange]);

  /* Phones have no room for a second row: report once per row whether the note
     button still fits inside Excalidraw's own mobile island. */
  useLayoutEffect(() => {
    if (!onFit || !host || !showButton) return;
    const row = buttonRef.current?.closest(".App-toolbar");
    if (!row) return;
    const box = row.getBoundingClientRect();
    const view = document.documentElement.clientWidth;
    onFit(box.left >= 1 && box.right <= view - 1 && row.scrollWidth <= row.clientWidth + 1);
  }, [host, onFit, showButton]);

  const drop = (event) => {
    const api = apiRef.current;
    if (!api) return;
    event.preventDefault();
    event.stopPropagation();
    const { clientX, clientY } = event;
    const scene = viewportCoordsToSceneCoords({ clientX, clientY }, api.getAppState());
    const { rect, text } = buildStickyNote({ x: scene.x, y: scene.y, color: colorRef.current });
    api.updateScene({
      elements: [...api.getSceneElements(), rect, text],
      appState: { selectedElementIds: { [rect.id]: true } },
    });
    // the tool is a stamp, not a mode: one note, then back to selecting
    api.setActiveTool({ type: "selection" });
    onArmedChange(false);
    openEditor(canvasRef, apiRef, rect.id, clientX, clientY);
  };

  const toggle = () => onArmedChange(!armed);

  const canvasEl = canvasRef?.current;

  const overlay =
    armed && canvasEl
      ? createPortal(
          <div
            className="note-overlay"
            style={{
              position: "absolute",
              inset: 0,
              zIndex: 5,
              cursor: "copy",
              touchAction: "none",
              userSelect: "none",
            }}
            onPointerDown={drop}
            onContextMenu={(event) => event.preventDefault()}
          >
            <div className="note-hint">{HINT}</div>
          </div>,
          canvasEl,
        )
      : null;

  const button =
    showButton && host ? (
      <button
        ref={buttonRef}
        type="button"
        className={`tools-note${armed ? " active" : ""}`}
        onClick={toggle}
        aria-label={NOTE_LABEL}
        aria-pressed={armed}
        title={NOTE_LABEL}
      >
        <IconNote />
      </button>
    ) : null;

  const colors =
    armed && pos && showButton
      ? createPortal(
          <div
            ref={popRef}
            className="note-colors"
            role="group"
            aria-label="สีของโน้ต"
            style={{ left: `${pos.left}px`, top: `${pos.top}px`, width: `${COLORS_W}px` }}
          >
            {NOTE_COLORS.map((entry) => (
              <button
                key={entry.key}
                type="button"
                className={`note-swatch${entry.key === color ? " active" : ""}`}
                style={{ background: entry.fill, borderColor: entry.stroke }}
                onClick={() => onColorChange?.(entry.key)}
                aria-label={entry.label}
                aria-pressed={entry.key === color}
                title={entry.label}
              >
                <span style={{ background: entry.stroke }} />
              </button>
            ))}
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      {button ? createPortal(button, host) : null}
      {colors}
      {overlay}
    </>
  );
}
