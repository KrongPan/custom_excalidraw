/*
 * Hosted-board adapter for the vendored drawDB build.
 *
 * The upstream editor is unchanged except for a handful of marked hooks: when
 * it runs under /drawdb it stores the one diagram through this app's API
 * instead of IndexedDB, reports save state to the shell, and refuses the
 * gist/share paths that would call an outside service.
 */
import { createElement } from "react";
import { toPng } from "html-to-image";
import { HostedActions, HostedLeading } from "./HostedHeader.jsx";

const API = "/api";

let version = 0;
let boardId = "";
let queue = Promise.resolve();
let previewTimer = 0;

export function isHosted() {
  return (
    typeof window !== "undefined" &&
    (window.location.pathname === "/drawdb" ||
      window.location.pathname.startsWith("/drawdb/"))
  );
}

function currentBoardId() {
  if (boardId) return boardId;
  const match = window.location.pathname.match(
    /\/editor\/diagrams\/([^/?#]+)/,
  );
  if (!match) return "";
  boardId = decodeURIComponent(match[1]);
  try {
    sessionStorage.setItem("drawdb.hostedBoard", boardId);
  } catch {
    /* private mode */
  }
  return boardId;
}

export function hostedBoardId() {
  return currentBoardId();
}

/** The editor can ask the shell to open its version-history drawer. */
export function hostedOpenHistory() {
  post({ type: "drawdb:history-open" });
}

/** The board name travels in the frame URL so a new diagram opens named. */
export function hostedInitialTitle() {
  if (!isHosted()) return "";
  try {
    return new URLSearchParams(window.location.search).get("title") || "";
  } catch {
    return "";
  }
}

function post(message) {
  if (window.parent === window) return;
  window.parent.postMessage(message, window.location.origin);
}

export function hostedExit() {
  post({ type: "drawdb:exit" });
}

/** The hosted chip is Thai and short; other builds keep their locale. */
export function hostedSavedAt(date = new Date()) {
  if (!isHosted()) return date.toLocaleString();
  return date.toLocaleTimeString("th-TH", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Bangkok",
  });
}

async function readError(res) {
  const body = await res.json().catch(() => null);
  return body?.error || `HTTP ${res.status}`;
}


/**
 * A stored diagram may predate a drawDB release (or come from a partial API
 * write). The editor assumes every collection is an array and the canvas has a
 * transform, so fill only the missing parts; a complete payload is untouched.
 */
function normalizeDiagram(diagram) {
  return {
    ...diagram,
    database: diagram.database || "generic",
    name: diagram.name || "Untitled Diagram",
    tables: Array.isArray(diagram.tables) ? diagram.tables : [],
    references: Array.isArray(diagram.references) ? diagram.references : [],
    notes: Array.isArray(diagram.notes) ? diagram.notes : [],
    areas: Array.isArray(diagram.areas) ? diagram.areas : [],
    views: Array.isArray(diagram.views) ? diagram.views : [],
    types: Array.isArray(diagram.types) ? diagram.types : [],
    enums: Array.isArray(diagram.enums) ? diagram.enums : [],
    sqlHeader: typeof diagram.sqlHeader === "string" ? diagram.sqlHeader : "",
    pan: diagram.pan && typeof diagram.pan === "object" ? diagram.pan : { x: 0, y: 0 },
    zoom: Number(diagram.zoom) || 1,
  };
}

/** Load the board's diagram + version. A board with no diagram yet is null. */
async function cloudLoad(id) {
  boardId = id;
  const res = await fetch(`${API}/boards/${encodeURIComponent(id)}/diagram`, {
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  if (!res.ok) throw Object.assign(new Error(await readError(res)), { status: res.status });
  const data = await res.json();
  version = Number(data.version) || 0;
  post({ type: "drawdb:loaded", version });
  const canWrite = data.canWrite !== false;
  if (!data.diagram) {
    // A viewer still needs the read-only editor, not the "new diagram" state:
    // an empty document that the workspace opens with readOnly already set.
    return canWrite ? null : { ...normalizeDiagram({}), canWrite: false };
  }
  return { ...normalizeDiagram(data.diagram), canWrite };
}

/** One save at a time: a second edit waits for the first version bump. */
function cloudSave(payload) {
  const run = queue.then(() => saveNow(payload));
  queue = run.catch(() => {});
  return run;
}

async function saveNow(payload) {
  const id = payload?.diagramId || currentBoardId();
  if (!id) throw new Error("missing board id");
  boardId = id;
  post({ type: "drawdb:state", state: "saving" });
  const res = await fetch(`${API}/boards/${encodeURIComponent(id)}/diagram`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ version, diagram: payload }),
  });
  if (res.status === 409) {
    // Keep the stale version: reloading is the only way this tab may write
    // again, so an old tab can never quietly overwrite the newer diagram.
    post({ type: "drawdb:conflict", version });
    const error = Object.assign(new Error("diagram was saved elsewhere"), {
      status: 409,
      conflict: true,
    });
    post({ type: "drawdb:state", state: "conflict" });
    throw error;
  }
  if (!res.ok) {
    post({ type: "drawdb:state", state: "error" });
    throw Object.assign(new Error(await readError(res)), { status: res.status });
  }
  const data = await res.json();
  version = Number(data.version) || version + 1;
  post({ type: "drawdb:state", state: "saved", at: data.updatedAt || null });
  schedulePreview();
  return data;
}

/**
 * A catalogue thumbnail made by drawDB's own html-to-image export path,
 * scaled down and uploaded next to the diagram. Best effort: a board without
 * a preview falls back to the catalogue's placeholder.
 */
function schedulePreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    uploadPreview().catch((error) => {
      // a thumbnail is optional, but a silent failure is impossible to debug
      console.warn("[drawdb] preview upload failed:", error);
    });
  }, 1500);
}

async function uploadPreview() {
  const id = currentBoardId();
  const canvas = document.getElementById("canvas");
  if (!id || !canvas) return;
  const dataUrl = await toPng(canvas, {
    pixelRatio: 1,
    backgroundColor: "#ffffff",
    skipFonts: true,
  });
  const image = await new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = dataUrl;
  });
  const maxWidth = 640;
  const maxHeight = 400;
  const scale = Math.min(1, maxWidth / image.width, maxHeight / image.height);
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const out = document.createElement("canvas");
  out.width = width;
  out.height = height;
  const context = out.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);
  const blob = await new Promise((resolve) => out.toBlob(resolve, "image/png"));
  if (!blob) return;
  const res = await fetch(
    `${API}/boards/${encodeURIComponent(id)}/diagram/preview`,
    {
      method: "PUT",
      headers: { "content-type": "image/png" },
      body: blob,
    },
  );
  if (res.ok) post({ type: "drawdb:preview", at: Date.now() });
}


/**
 * Mirror drawDB's light/dark setting to the host shell, and keep doing it when
 * the user flips the editor's theme toggle. The editor remains the owner of the
 * setting; the shell only follows so the frame and the chrome never disagree.
 */
export function initHostedTheme() {
  if (!isHosted()) return;
  const send = () => {
    const mode = document.body.getAttribute("theme-mode");
    if (mode === "light" || mode === "dark") post({ type: "drawdb:theme", mode });
  };
  new MutationObserver(send).observe(document.body, {
    attributes: true,
    attributeFilter: ["theme-mode"],
  });
  send();
}

export const hostedExtensions = isHosted()
  ? {
      cloudLoad,
      cloudSave,
      "header-leading": createElement(HostedLeading),
      "header-actions-end": createElement(HostedActions),
    }
  : undefined;
