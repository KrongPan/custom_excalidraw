import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Excalidraw, MainMenu } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import ErrorBoundary from "./ErrorBoundary.jsx";
import { sceneIsBusy } from "./busy.js";
import { LANG_CODE } from "./i18n.js";
import TableBuilder from "./TableBuilder.jsx";
import ErBuilder from "./ErBuilder.jsx";
import HistoryPanel from "./HistoryPanel.jsx";
import { VOLATILE_KEYS, fresher, mergeElements } from "./sceneMerge.js";
import {
  buildClass,
  classRowAt,
  describeClass,
  healClass,
  isClassGrid,
  removeClassRows,
  toggleClass,
  updateClass,
} from "./class.js";
import RelationPanel from "./RelationPanel.jsx";
import RelationWaypoints from "./RelationWaypoints.jsx";
import GridAddControl from "./GridAddControl.jsx";
import GridResizeControl from "./GridResizeControl.jsx";
import ErRowControls from "./ErRowControls.jsx";
import LassoTool, { IconLasso } from "./tools/LassoTool.jsx";
import { createMeasure, wrapThaiTexts } from "./thaiWrap.js";
import ToolMenu from "./ToolMenu.jsx";
import {
  applySpanRects,
  attachCellText,
  buildGrid,
  cellSpan,
  cellTexts,
  textStyle,
  healGrid,
  gridMetrics,
  isGridCell,
  matchSizes,
  mergeGridRange,
  resizeGridColumn,
  resizeGridRow,
  splitGridCell,
} from "./table.js";
import { applyCardinalityToElements, connectGrids, describeRelation, syncRelations } from "./relations.js";
import {
  ackSave,
  createSaveBook,
  failSave,
  isSaveInFlight,
  isSaving,
  markSaveSent,
  resetSaveBook,
  restoreAfterFailure,
  snapshotForRestore,
} from "./saveQueue.js";

const SAVE_DELAY = 900; // http fallback (no websocket)
const LIVE_DELAY = 300; // websocket push while several people edit
const ARM_DELAY = 1200; // ignore the onChange burst that follows the initial load
const FETCH_TIMEOUT = 15000; // a stalled board request must not hang the editor forever
const SAVE_APP_STATE = [
  "viewBackgroundColor",
  "gridSize",
  "gridStep",
  "gridModeEnabled",
  "theme",
  /* the minimap is Excalidraw's own now, and its footer toggle writes here */
  "minimapEnabled",
];
const measureText = createMeasure(); // canvas metrics for the Thai wrap pass

/* The merge/split buttons need to know what is picked: one cell that may be
   split, or a block that may be merged into one. The merge dry-run is the honest
   test — it refuses a ragged selection and one that would orphan a track. */
const sameCellSel = (a, b) => (a?.key ?? "") === (b?.key ?? "");

function describeCellSelection(elements, picked) {
  if (!picked?.length) return null;
  const grid = picked[0].grid;
  if (!picked.every((cell) => cell.grid === grid)) return null;
  if (picked.length === 1) {
    const cell = picked[0];
    return {
      key: `${cell.id}:${cell.rowSpan}x${cell.colSpan}`,
      grid,
      count: 1,
      rows: cell.rowSpan,
      cols: cell.colSpan,
      canMerge: false,
      canSplit: cell.rowSpan > 1 || cell.colSpan > 1,
    };
  }
  const r0 = Math.min(...picked.map((cell) => cell.r));
  const r1 = Math.max(...picked.map((cell) => cell.r + cell.rowSpan - 1));
  const c0 = Math.min(...picked.map((cell) => cell.c));
  const c1 = Math.max(...picked.map((cell) => cell.c + cell.colSpan - 1));
  const probe = mergeGridRange(elements, grid, { r0, c0, r1, c1 });
  return {
    key: `${picked.map((cell) => cell.id).sort().join(",")}:${probe.changed ? 1 : 0}`,
    grid,
    count: picked.length,
    rows: r1 - r0 + 1,
    cols: c1 - c0 + 1,
    canMerge: probe.changed === 1,
    canSplit: false,
  };
}

/* A merged rectangle survives an inserted track: it moves down/right when the
   new track lands above or before it, grows when the track lands inside it, and
   stays put when the track lands after it. */
const spanOnInsert = (axis, at) => (span) => {
  if (axis === "row") {
    if (at <= span.r) return { ...span, r: span.r + 1 };
    if (at <= span.r + span.rowSpan - 1) return { ...span, rowSpan: span.rowSpan + 1 };
    return span;
  }
  if (at <= span.c) return { ...span, c: span.c + 1 };
  if (at <= span.c + span.colSpan - 1) return { ...span, colSpan: span.colSpan + 1 };
  return span;
};

/* A merged rectangle survives a dropped track: it moves up when a track above
   it went, shrinks when one of its own tracks went, and stays put otherwise.
   When it falls back to a single cell there is nothing left to merge. */
const spanOnDrop = (axis, at) => (span) => {
  const rows = axis === "row";
  const start = rows ? span.r : span.c;
  const size = rows ? span.rowSpan : span.colSpan;
  if (at < start) return rows ? { ...span, r: start - 1 } : { ...span, c: start - 1 };
  if (at > start + size - 1) return span;
  const left = size - 1;
  const other = rows ? span.colSpan : span.rowSpan;
  if (left <= 1 && other <= 1) return null;
  return rows ? { ...span, rowSpan: left } : { ...span, colSpan: left };
};

/* Inline icons: the board chrome needs only a back arrow, a tools glyph and the
   table button, not an icon dependency. */
const icon = {
  width: 16,
  height: 16,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": "true",
  focusable: "false",
};

const IconBack = () => (
  <svg {...icon}>
    <path d="M15 5l-7 7 7 7" />
  </svg>
);
/* The table button lives in the drawing tools row, so it borrows their metrics. */
const IconTable = () => (
  <svg {...icon} width={17} height={17} strokeWidth={1.6}>
    <rect x="2.4" y="3.4" width="12.6" height="12.2" rx="2.1" />
    <path d="M2.4 7.3h12.6M6.6 7.3v8.3M10.8 7.3v8.3" />
    <path d="M19.6 15.6v5.6M16.8 18.4h5.6" strokeWidth={2.1} />
  </svg>
);

/* ER plugin: a class box with a title bar and two content sections. */
const IconEr = () => (
  <svg {...icon} width={17} height={17} strokeWidth={1.6}>
    <rect x="3" y="3" width="18" height="18" rx="2.4" />
    <path d="M3 9.2h18M3 14.6h18" />
    <path d="M6.2 6.4h4" strokeWidth={1.9} />
    <path d="M6.2 12h6M6.2 17.2h8" />
  </svg>
);

/* Theme toggle: a moon while light, a sun while dark. */
const IconMoon = () => (
  <svg {...icon} width={17} height={17} strokeWidth={1.6}>
    <path d="M20.2 14.8A8.2 8.2 0 1 1 9.6 3.8a6.6 6.6 0 0 0 10.6 11z" />
  </svg>
);
const IconSun = () => (
  <svg {...icon} width={17} height={17} strokeWidth={1.6}>
    <circle cx="12" cy="12" r="4.1" />
    <path d="M12 2.6v2.2M12 19.2v2.2M2.6 12h2.2M19.2 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M18.7 5.3l-1.6 1.6M6.9 17.1l-1.6 1.6" />
  </svg>
);

/* Same pen Excalidraw uses for the laser tool, drawn at the row's icon size. */
const IconLaser = () => (
  <svg {...icon} viewBox="0 0 20 20" width={18} height={18}>
    <g transform="rotate(90 10 10)" strokeWidth={1.5}>
      <path d="m9.644 13.69 7.774-7.773a2.357 2.357 0 0 0-3.334-3.334l-7.773 7.774L8 12l1.643 1.69Z" />
      <path d="m13.25 3.417 3.333 3.333M10 10l2-2M5 15l3-3M2.156 17.894l1-1M5.453 19.029l-.144-1.407M2.377 11.887l.866 1.118M8.354 17.273l-1.194-.758M.953 14.652l1.408.13" />
    </g>
  </svg>
);

/* History: a clock with its hand running back, one size under the table icon. */
const IconClock = () => (
  <svg {...icon} width={17} height={17} strokeWidth={1.6}>
    <circle cx="12" cy="12" r="8.4" />
    <path d="M12 7.4V12l3.1 1.9" />
    <path d="M3.2 12a8.8 8.8 0 0 1 2.2-5.7" strokeWidth={1.9} />
  </svg>
);

/* Excalidraw keeps image, frame, embed, autoshape, bucketfill and mermaid in
   its own ⋮ dropdown. That dropdown would be a second overflow button next to
   the app's, so its rows move into the app menu and borrow these glyphs. */
const IconImage = () => (
  <svg {...icon} width={17} height={17} strokeWidth={1.6}>
    <rect x="3" y="4.2" width="18" height="15.6" rx="2.4" />
    <circle cx="8.4" cy="9.4" r="1.7" />
    <path d="M21 16.2l-5.1-5-8.2 8.6" />
  </svg>
);

const IconFrame = () => (
  <svg {...icon} width={17} height={17} strokeWidth={1.6}>
    <path d="M7.4 3v18M16.6 3v18M3 7.4h18M3 16.6h18" />
  </svg>
);

const IconEmbed = () => (
  <svg {...icon} width={17} height={17} strokeWidth={1.6}>
    <path d="M10.2 13.8l-1.6 1.6a3.9 3.9 0 0 1-5.5-5.5l2.6-2.6a3.9 3.9 0 0 1 5.5 0" />
    <path d="M13.8 10.2l1.6-1.6a3.9 3.9 0 0 1 5.5 5.5l-2.6 2.6a3.9 3.9 0 0 1-5.5 0" />
    <path d="M9.6 14.4l4.8-4.8" />
  </svg>
);

const IconAutoShape = () => (
  <svg {...icon} width={17} height={17} strokeWidth={1.6}>
    <rect x="3" y="8.4" width="12.6" height="12.6" rx="2.2" />
    <path d="M17.4 2.4l1.1 3.1 3.1 1.1-3.1 1.1-1.1 3.1-1.1-3.1-3.1-1.1 3.1-1.1z" />
  </svg>
);

const IconFill = () => (
  <svg {...icon} width={17} height={17} strokeWidth={1.6}>
    <path d="M9.3 3.6l7.8 7.8a1.6 1.6 0 0 1 0 2.3l-4.6 4.6a1.6 1.6 0 0 1-2.3 0L3 11.1z" />
    <path d="M6.4 6.5L4.2 4.3M19.4 15.6c1 1.3 1.6 2.2 1.6 2.9a1.6 1.6 0 1 1-3.2 0c0-.7.6-1.6 1.6-2.9z" />
  </svg>
);

const IconMermaid = () => (
  <svg {...icon} width={17} height={17} strokeWidth={1.6}>
    <rect x="2.6" y="3.2" width="7" height="5.4" rx="1.4" />
    <rect x="14.4" y="15.4" width="7" height="5.4" rx="1.4" />
    <path d="M6.1 8.6v5.6a2.4 2.4 0 0 0 2.4 2.4h5.9" />
  </svg>
);

/* The caption that opens the Excalidraw rows in the overflow menu; the phone
   ☰ menu uses it to keep those rows out (the native ⋮ is there). */
const EXCALIDRAW_GROUP = "เครื่องมือ Excalidraw";

/* "แขก 42" has to render as one Thai cluster, not a dotted-circle vowel: a
   leading vowel (เ แ โ ใ ไ) is its own grapheme cluster, so glue it to the
   consonant that follows. */
const THAI_LEADING_VOWEL = /^[\u0E40-\u0E44]$/;

function avatarInitial(name) {
  const text = String(name || "").trim();
  if (!text) return "?";
  try {
    const clusters = [...new Intl.Segmenter("th", { granularity: "grapheme" }).segment(text)].map(
      (part) => part.segment,
    );
    const first = clusters[0] || "?";
    const glyph =
      THAI_LEADING_VOWEL.test(first) && clusters[1] ? `${first}${clusters[1]}` : first;
    return glyph.toUpperCase();
  } catch {
    return text.slice(0, 1).toUpperCase();
  }
}

/* White lettering disappears on the sand/yellow peer colours. */
function avatarInk(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex || ""));
  if (!match) return "#ffffff";
  const n = Number.parseInt(match[1], 16);
  const luma = 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
  return luma > 168 ? "#23232b" : "#ffffff";
}

/**
 * The parts of a scene that a reader would call "the same picture".
 * Excalidraw bumps `version`/`versionNonce`/`updated` on elements whenever it
 * rewrites them — including when it merely applies what a peer sent — so two
 * boards can look identical yet keep writing each other's bytes forever.
 */
let stableCache = { body: "", stable: "" };
function stableOf(body) {
  if (!body) return "";
  if (stableCache.body === body) return stableCache.stable;
  let stable = body;
  try {
    const scene = JSON.parse(body);
    scene.elements = (scene.elements || []).map((el) => {
      const copy = { ...el };
      for (const key of VOLATILE_KEYS) delete copy[key];
      return copy;
    });
    stable = JSON.stringify(scene);
  } catch {
    stable = body;
  }
  stableCache = { body, stable };
  return stable;
}

/**
 * What a scene holds, ignoring app state and order. A restore replaces the whole
 * board, and Excalidraw can still hand back the board it replaced one frame
 * later; this is how that echo is recognised.
 */
function sceneKey(elements) {
  return (elements || [])
    .map((el) => `${el.id}:${el.version}:${el.versionNonce}:${el.isDeleted ? 1 : 0}`)
    .sort()
    .join("|");
}

function payloadFor(elements, appState, files) {
  const picked = {};
  for (const key of SAVE_APP_STATE) {
    if (appState && appState[key] !== undefined) picked[key] = appState[key];
  }
  return JSON.stringify({
    type: "excalidraw",
    version: 2,
    source: "boards-server",
    elements,
    appState: picked,
    files: files || {},
  });
}

/* The catalogue's room palette, by name: the badge next to the back button uses
   the same dot a room has there. */
const ROOM_HEX = {
  violet: "#6d5bd0",
  blue: "#2f6fd0",
  teal: "#0f8f7e",
  amber: "#a86a00",
  rose: "#c0345f",
  slate: "#59617a",
};
const ROOM_ID_RE = /^room_[0-9a-f]{8}$/;

/** `?room=` on /new: the room the new board should be filed in. */
function readRoomParam() {
  try {
    const room = new URLSearchParams(window.location.search).get("room") || "";
    return ROOM_ID_RE.test(room) ? room : "";
  } catch {
    return "";
  }
}

function readBoardId() {
  const match = window.location.pathname.match(/^\/b\/([^/]+)\/?$/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    // a hand-edited or truncated link (`/b/%E0%A4`) is not a board id: let the
    // boot path show its "cannot open board" page instead of throwing here,
    // outside every error boundary
    return null;
  }
}

function guestName() {
  try {
    const saved = window.localStorage.getItem("boards-name");
    if (saved) return saved;
    const name = `แขก ${Math.floor(10 + Math.random() * 90)}`;
    window.localStorage.setItem("boards-name", name);
    return name;
  } catch {
    return "แขก";
  }
}

/**
 * Who this tab is, according to the server. With the default AUTH_MODE=none the
 * answer is `{ anonymous: true }`, so the editor keeps its self-chosen guest
 * name; once a real identity is configured the server's name wins everywhere and
 * the guest name is never sent again. `settled` flips once, either way, so the
 * live connection can wait for it instead of announcing a name it will replace.
 */
function useMe() {
  const [state, setState] = useState({ user: null, auth: null, settled: false });
  useEffect(() => {
    let alive = true;
    (async () => {
      let user = null;
      let auth = null;
      try {
        const res = await fetch("/api/me", { signal: AbortSignal.timeout(FETCH_TIMEOUT) });
        const data = res.ok ? await res.json() : null;
        if (data && data.authMode === "oidc") {
          auth = { authMode: "oidc", loginUrl: data.loginUrl || "/auth/login" };
        }
        if (data && !data.anonymous && (data.name || data.id)) user = data;
      } catch {
        /* an old server without /api/me just looks anonymous */
      }
      if (alive) setState({ user, auth, settled: true });
    })();
    return () => {
      alive = false;
    };
  }, []);
  return state;
}

/** /auth/login with the page to come back to, for the top-right sign-in link. */
const loginHref = (base) =>
  `${base}?returnTo=${encodeURIComponent(window.location.pathname + window.location.search)}`;

const TAB_SID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * One id per tab, kept in sessionStorage: it survives a reload (so the server
 * can replace this tab's previous socket instead of counting a phantom guest)
 * and still differs between two tabs of the same board.
 */
function tabSid() {
  try {
    const saved = window.sessionStorage.getItem("boards-tab-sid");
    if (saved && TAB_SID_RE.test(saved)) return saved;
    const uuid = window.crypto?.randomUUID?.() || `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
    const sid = uuid.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
    window.sessionStorage.setItem("boards-tab-sid", sid);
    return sid;
  } catch {
    return `t${Math.random().toString(36).slice(2, 12)}`;
  }
}

/* The drawing tools float above the canvas in a fixed row: no grip to move them
   and no fold button — they always sit centred, and only the extra tools change. */
const THEME_KEY = "boards-theme";
const TOOLS_MARGIN = 8;

/* Below this width Excalidraw swaps in its own mobile row and our extra controls
   step aside; the same breakpoint as the stylesheet. */
const isPhone = () => window.matchMedia("(max-width: 560px)").matches;

/* A remote scene that lands in the middle of a gesture waits for it, but only
   this long: a guard that never clears must not swallow the other side's work. */
const REMOTE_HOLD_MS = 4000;
const REMOTE_HOLD_STEP = 200;

/* 0.18 dropped `scrollToContent` for the viewport API. Reveal elements without
   touching the zoom — what `fitToContent: false` did — so a fresh table or a
   rebuilt class comes into view at the size the board is already at. */
/** The scene as Excalidraw holds it, tombstones included. A table rebuild has to
 * be committed against this, never against the live-only slice: updateScene
 * replaces the whole scene, so passing 8 live cells silently deletes the
 * tombstones of the previous generation and the next peer merge brings them
 * back with higher versions, undoing whatever the user just did. */
function withTombstones(api) {
  return api?.getSceneElementsIncludingDeleted?.() ?? api.getSceneElements();
}

function revealElements(api, elements) {
  if (!api?.setViewport || !elements?.length) return;
  try {
    api.setViewport({ target: elements, fit: "none", animation: true });
  } catch {
    /* the reveal is a nicety */
  }
}

export default function App() {
  const boardId = useRef(readBoardId()).current;
  // the board's room, when the server knows one: the badge and the way back
  const [roomId, setRoomId] = useState("");
  const [room, setRoom] = useState(null);

  const [phase, setPhase] = useState("loading"); // loading | ready | error
  const [scene, setScene] = useState(null);
  const [fatal, setFatal] = useState(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [erPanelOpen, setErPanelOpen] = useState(false);
  const [toolsMenuOpen, setToolsMenuOpen] = useState(false);
  const [lassoArmed, setLassoArmed] = useState(false);
  const [selectedGrid, setSelectedGrid] = useState(null);
  const [selectedClass, setSelectedClass] = useState(null);
  const [activeClassRows, setActiveClassRows] = useState([]);
  const [selectedRelation, setSelectedRelation] = useState(null);
  // class grids highlighted together — the ER panel links two of them
  const [classPicks, setClassPicks] = useState([]);
  // the picked table cells (one, or a block built with shift-click) — the merge
  // and split buttons act on exactly this, and nothing when it is null
  const [cellSel, setCellSel] = useState(null);
  const [peers, setPeers] = useState([]);
  const [live, setLive] = useState("connecting"); // connecting | open | closed
  // a viewer reads the board but cannot change it; the server says so on the
  // socket welcome and refuses every write independently
  const [canWrite, setCanWrite] = useState(true);
  const [title, setTitle] = useState(boardId || "");
  // what this browser picked last, written only when someone picks a theme
  const readBrowserTheme = useCallback(() => {
    try {
      return window.localStorage.getItem(THEME_KEY) === "dark" ? "dark" : "light";
    } catch {
      return "light";
    }
  }, []);
  // the page is already painted in one theme by the time React runs — the shell
  // carries the board's from the server, the head script fills the rest in — so
  // start from that value instead of repainting the first frame in the other one
  const [theme, setTheme] = useState(() => {
    const painted = document.documentElement.dataset.theme;
    return painted === "dark" || painted === "light" ? painted : readBrowserTheme();
  });
  // the board's saved theme wins, but a board that never stored one opens in
  // whatever this browser used last; `themeRef` is the same value for the save
  // path, which must never write the theme Excalidraw happens to carry
  const themePrefRef = useRef(readBrowserTheme());
  const themeRef = useRef(theme);
  const [toolsEpoch, setToolsEpoch] = useState(0);
  // the phone layout has no overflow row, so the extra tools move into ☰
  const [phone, setPhone] = useState(isPhone);
  // DOM slot inside the drawing tools row; the table button is portalled into it.
  const [tableSlot, setTableSlot] = useState(null);
  // DOM slot inside Excalidraw's top-right menu row (next to Library), when that
  // row exists. Phones have no such row, so the stack falls back to the corner.
  const [presenceHost, setPresenceHost] = useState(null);
  // the laser is a pointer mode rather than a shape, so its row button follows
  // the active tool instead of holding a toggle of its own
  const [laserOn, setLaserOn] = useState(false);
  // "saved" | "saving" | "error": the pill in the top-right corner tells the board's save state
  const [saveState, setSaveState] = useState({ kind: "saved", at: 0 });
  // a signed-in user is named by the server; everyone else keeps the guest name
  // this browser remembers (and may still choose to change later)
  const { user: me, auth, settled: meSettled } = useMe();
  const authRef = useRef(null);
  useEffect(() => {
    authRef.current = auth;
  }, [auth]);
  // an expired session is not a board error: in oidc mode the browser goes to
  // the provider and comes back to this same board instead of showing a 401
  const bounceToLogin = useCallback(() => {
    const current = authRef.current;
    if (current?.authMode !== "oidc") return false;
    window.location.assign(loginHref(current.loginUrl));
    return true;
  }, []);
  const [guest] = useState(() => guestName());
  const displayName = me?.name || guest;
  // The soft name rides along with writes as a header, percent-encoded: header
  // values are Latin-1, so a Thai name would otherwise be mangled or rejected.
  // The ref keeps this callback stable so the boot effect never re-runs on it.
  const displayNameRef = useRef(displayName);
  useEffect(() => {
    displayNameRef.current = displayName;
  }, [displayName]);
  const actorHeaders = useCallback(
    () => (displayNameRef.current ? { "x-boards-name": encodeURIComponent(displayNameRef.current) } : {}),
    [],
  );
  const [historyOpen, setHistoryOpen] = useState(false);
  const [toast, setToast] = useState(null); // { text, at } — brief confirmation over the canvas
  // the html element carries the theme so the page chrome and the canvas agree
  useEffect(() => {
    themeRef.current = theme;
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    // the browser paints its own chrome from this tag, so it has to follow the
    // board's theme rather than the light one baked into index.html
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = theme === "dark" ? "#0f1011" : "#f7f7f8";
    // only this board's own memory is written here: the theme this tab is
    // showing is what a reload should paint before the scene arrives. The
    // browser-wide key is written by chooseTheme alone, so opening a dark board
    // does not become "this browser's last choice" for every other board.
    if (boardId) {
      try {
        window.localStorage.setItem(`${THEME_KEY}:${boardId}`, theme);
      } catch {
        /* private mode: the page still paints, just not before the first frame */
      }
    }
  }, [theme, boardId]);

  const apiRef = useRef(null);
  const wsRef = useRef(null);
  const sidRef = useRef("");
  if (!sidRef.current) sidRef.current = tabSid();
  const meRef = useRef(null);
  // pending / saved / in-flight save bodies and the ids their acks carry
  const saveRef = useRef(createSaveBook());
  // set while our own heal write is in flight, so its echo onChange does not
  // heal the same scene a second time
  const healEchoRef = useRef(false);
  const sceneDirtyAtRef = useRef(0); // last moment any write reached the scene
  // the board generation this tab has seen; a restore bumps it so saves and
  // frames composed before it can be refused instead of undoing the restore
  const boardEpochRef = useRef(0);
  // applyRemote is defined after the HTTP save path; this lets that path adopt
  // the authoritative scene the server sends back without a circular dependency
  const applyRemoteRef = useRef(null);
  // the save state a history restore found, restored if the restore fails
  const restoreSnapshotRef = useRef(null);
  // The scene the canvas held right before a restore: the onChange Excalidraw
  // fires when updateScene commits still carries it, and saving that echo would
  // write the replaced board back over the restore.
  const staleSceneRef = useRef(null);
  const staleUntilRef = useRef(0);
  const timerRef = useRef(0);
  const armedAtRef = useRef(0);
  const armReplayRef = useRef(null); // an edit that arrived before the board was armed
  const armTimerRef = useRef(0);
  const onChangeRef = useRef(null);
  const remoteRef = useRef(null);
  const remoteTimerRef = useRef(0);
  const remoteHoldRef = useRef(0); // when a deferred remote scene started waiting
  // Remote laser trails are Excalidraw collaborators: the component already
  // knows how to fade a trail for every collaborator whose pointer is a laser.
  const collabRef = useRef(new Map());
  const collabFrameRef = useRef(0);
  const pointerSentRef = useRef(0);
  const goneRef = useRef(false);
  const canWriteRef = useRef(true);
  const presenceRef = useRef(null);
  const canvasRef = useRef(null);
  const resizeDragRef = useRef(null); // scene as it was before the current slider drag
  const resizeFrameRef = useRef(0);
  const sceneEpochRef = useRef(0); // bumped whenever something other than a drag edits a table

  /** Drop any half-finished slider drag: its base scene may already be outdated. */
  const forgetResizeDrag = useCallback(() => {
    sceneEpochRef.current += 1;
    resizeDragRef.current = null;
    if (resizeFrameRef.current) {
      cancelAnimationFrame(resizeFrameRef.current);
      resizeFrameRef.current = 0;
    }
  }, []);
  const toolsRef = useRef(null);

  /* ---------------------------------------------------------------- boot */

  useEffect(() => {
    let alive = true;

    (async () => {
      if (window.location.pathname === "/new") {
        // the catalogue hands over the room it is showing, so a board created
        // from inside a room lands in it instead of the default one
        const wanted = readRoomParam();
        const res = await fetch("/api/boards", {
          method: "POST",
          headers: { "content-type": "application/json", ...actorHeaders() },
          body: wanted ? JSON.stringify({ roomId: wanted }) : "{}",
          signal: AbortSignal.timeout(FETCH_TIMEOUT),
        });
        if (res.status === 401 && bounceToLogin()) return;
        if (!res.ok) throw new Error(`สร้างกระดานไม่สำเร็จ (${res.status})`);
        const created = await res.json();
        window.location.replace(`/b/${encodeURIComponent(created.id)}`);
        return;
      }

      if (!boardId) {
        // a /b/ path that cannot be decoded is an invalid link, not a missing id
        throw new Error(
          /^\/b\//.test(window.location.pathname) ? "ลิงก์กระดานไม่ถูกต้อง" : "ไม่มีรหัสกระดานใน URL",
        );
      }

      // scene + sidecar together; a missing/broken sidecar must never block the
      // editor, so the meta request resolves to null instead of rejecting
      const encoded = encodeURIComponent(boardId);
      const [res, metaRes] = await Promise.all([
        fetch(`/api/boards/${encoded}`, { signal: AbortSignal.timeout(FETCH_TIMEOUT) }),
        fetch(`/api/boards/${encoded}/meta`, { signal: AbortSignal.timeout(FETCH_TIMEOUT) }).catch(() => null),
      ]);
      if (res.status === 401 && bounceToLogin()) return;
      if (!res.ok) throw new Error(`โหลดกระดาน ${boardId} ไม่ได้ (${res.status})`);
      const data = await res.json();
      const meta = metaRes && metaRes.ok ? await metaRes.json().catch(() => null) : null;
      if (!alive) return;
      const loadedTitle = typeof meta?.title === "string" && meta.title.trim() ? meta.title : boardId;
      const loadedRoom = typeof meta?.roomId === "string" && ROOM_ID_RE.test(meta.roomId) ? meta.roomId : "";
      setRoomId(loadedRoom);
      armedAtRef.current = Date.now() + ARM_DELAY;
      saveRef.current.lastSaved = payloadFor(data.elements || [], data.appState || {}, data.files || {});
      setSaveState({ kind: "saved", at: Date.now() });
      setTitle(loadedTitle);
      // a board that stored a theme keeps it; one that never did follows the
      // last choice made in this browser
      const storedTheme = data.appState && data.appState.theme;
      const nextTheme =
        storedTheme === "dark" || storedTheme === "light" ? storedTheme : themePrefRef.current;
      themeRef.current = nextTheme;
      setTheme(nextTheme);
      setScene(data);
      setPhase("ready");
    })().catch((error) => {
      if (!alive) return;
      document.title = "ไม่พบกระดาน · Excalidraw boards";
      const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
      setFatal(timedOut ? "หมดเวลาโหลดกระดาน ลองโหลดหน้านี้อีกครั้ง" : error?.message || String(error));
      setPhase("error");
    });

    return () => {
      alive = false;
    };
  }, [boardId]);

  // the room's name and colour, for the badge: the id is already written in the
  // sidecar, but names and colours change in the catalogue, so they are looked up
  useEffect(() => {
    if (!roomId) {
      setRoom(null);
      return undefined;
    }
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/rooms", { signal: AbortSignal.timeout(FETCH_TIMEOUT) });
        if (!res.ok) return;
        const data = await res.json();
        const found = Array.isArray(data?.rooms) ? data.rooms.find((entry) => entry.id === roomId) : null;
        if (alive && found) setRoom(found);
      } catch {
        /* a badge is a nicety: a failed look-up must never touch the board */
      }
    })();
    return () => {
      alive = false;
    };
  }, [roomId]);

  // the tab title follows the board name (and any rename from another viewer)
  useEffect(() => {
    if (phase === "ready") document.title = `${title} · Excalidraw boards`;
  }, [phase, title]);

  /* ------------------------------------------------------ floating draw tools */

  // Excalidraw owns the drawing-tool island. Detach its row from the menu grid
  // and hold it as a fixed row centred above the canvas: it cannot be moved and
  // it has no fold button, so the only thing that changes its place is its own
  // width (and the save pill that shares the top band on the right).
  /* Phones keep Excalidraw's own mobile tool row: it is already sized for the
     small island, and floating it would push the row past the screen edge. */

  // Excalidraw mounts its toolbar a frame or two after the board becomes ready,
  // and re-renders it as a fresh node now and then. Poll for a while instead of
  // looking once: bump the epoch whenever the row is there but our table slot is
  // not, so both the first mount and a later replacement get the slot.
  useEffect(() => {
    if (phase !== "ready") return undefined;
    let cancelled = false;
    let timer = 0;
    const startedAt = performance.now();
    const look = () => {
      if (cancelled) return;
      if (!isPhone()) {
        const row = canvasRef.current?.querySelector(".App-toolbar");
        const stack = row?.querySelector(".Stack.Stack_horizontal");
        if (stack && !row.querySelector(".tools-table-slot")) setToolsEpoch((value) => value + 1);
      }
      if (performance.now() - startedAt < 20000) timer = window.setTimeout(look, 200);
    };
    look();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [phase]);

  useEffect(() => {
    if (phase !== "ready" || isPhone()) return undefined;
    const el = canvasRef.current?.querySelector(".App-toolbar");
    if (!el) return undefined;
    const stack = el.querySelector(":scope > .Stack.Stack_horizontal") || el.querySelector(".Stack.Stack_horizontal");
    if (!stack) return undefined;
    toolsRef.current = el;
    // measured before the class lands, so this is the row Excalidraw gave it
    const natural = el.getBoundingClientRect();
    // The back button, the menu row and the docked status share one centre line.
    // Sit the row on that line rather than on Excalidraw's own top inset, which
    // moved up between releases (14 -> 4 in 0.18 next).
    const band = canvasRef.current?.querySelector(".FixedSideContainer_side_top");
    const bandRect = band?.getBoundingClientRect();
    const centre = bandRect?.height ? bandRect.top + bandRect.height / 2 : natural.top + natural.height / 2;
    el.style.top = `${Math.round(Math.max(TOOLS_MARGIN, centre - natural.height / 2))}px`;
    el.classList.add("tools-floating");

    // The table button is a React portal, not DOM surgery: this span only marks
    // where in the row it belongs (at the end of the drawing tools).
    const slot = document.createElement("span");
    slot.className = "tools-table-slot";

    stack.append(slot);
    setTableSlot(slot);

    // The save pill and the avatars share this band on the right. The row starts
    // narrow (the portalled buttons arrive a beat later) and grows as they land,
    // so a row measured early slides under them: watch the row's own size and
    // re-centre it in whatever free space is left.
    const keepClear = () => {
      const corner = document.querySelector(".top-actions");
      if (!corner) return;
      const rect = el.getBoundingClientRect();
      if (!rect.width) return;
      const viewW = document.documentElement.clientWidth || window.innerWidth;
      const limit = Math.max(rect.width + TOOLS_MARGIN, corner.getBoundingClientRect().left - TOOLS_MARGIN);
      const centred = Math.round((viewW - rect.width) / 2);
      const next = Math.max(TOOLS_MARGIN, Math.min(centred, limit - rect.width));
      if (Math.abs(rect.left - next) < 1) return;
      el.style.left = `${next}px`;
    };
    keepClear();
    const rowObserver = new ResizeObserver(keepClear);
    rowObserver.observe(el);
    const clearTimer = window.setTimeout(keepClear, 120);
    window.addEventListener("resize", keepClear);

    // React re-renders the tool row on theme/tool changes; keep the table slot at
    // the end of the row.
    const keepSlot = () => {
      if (!stack.contains(slot)) stack.append(slot);
    };
    const observer = new MutationObserver(keepSlot);
    observer.observe(stack, { childList: true });

    return () => {
      observer.disconnect();
      rowObserver.disconnect();
      window.clearTimeout(clearTimer);
      window.removeEventListener("resize", keepClear);
      slot.remove();
      setTableSlot(null);
      el.classList.remove("tools-floating");
      el.style.left = "";
      el.style.top = "";
      if (toolsRef.current === el) toolsRef.current = null;
    };
  }, [phase, toolsEpoch]);

  /* Crossing the phone line swaps in Excalidraw's mobile row, so the float effect
     has to run again (float on desktop, clean up on phones). Excalidraw refreshes
     its own breakpoints from a ResizeObserver that does not re-render, so on this
     resize the old desktop row stays until the next one: force a render after the
     observer has caught up. */
  useEffect(() => {
    if (phase !== "ready") return undefined;
    const query = window.matchMedia("(max-width: 560px)");
    // the ☰ menu carries the extra tools on phones and drops them on desktop
    const sync = () => setPhone(query.matches);
    sync();
    let frame = 0;
    const onChange = () => {
      sync();
      setToolsEpoch((epoch) => epoch + 1);
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          frame = 0;
          apiRef.current?.refresh();
        });
      });
    };
    query.addEventListener("change", onChange);
    return () => {
      cancelAnimationFrame(frame);
      query.removeEventListener("change", onChange);
    };
  }, [phase]);

  /* The avatar stack lives in Excalidraw's own top-right menu row, immediately
     left of the Library button. That row is unmounted on phones, so the stack
     falls back to the pinned corner pill there. */
  useEffect(() => {
    if (phase !== "ready") return undefined;
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    let host = null;
    let queued = false;

    const attach = () => {
      if (isPhone()) {
        // the desktop row scrolls out of the phone viewport, so the stack goes
        // back to the pinned corner instead of docking
        if (host) {
          host.remove();
          host = null;
        }
        setPresenceHost(null);
        return;
      }
      const row = canvas.querySelector(".layer-ui__wrapper__top-right");
      if (!row) {
        if (host) {
          host = null;
          setPresenceHost(null);
        }
        return;
      }
      if (!host || !host.isConnected) {
        host = document.createElement("span");
        host.className = "presence-slot";
        row.insertBefore(host, row.firstChild);
        setPresenceHost(host);
      } else if (row.firstElementChild !== host) {
        // keep the stack immediately left of the Library button, whatever
        // order Excalidraw re-renders its own row in
        row.insertBefore(host, row.firstElementChild);
      }
    };

    const schedule = () => {
      if (queued) return;
      queued = true;
      window.requestAnimationFrame(() => {
        queued = false;
        attach();
      });
    };

    attach();
    // the menu is rebuilt on tool/theme/zen changes, and it disappears entirely
    // when the viewport turns into a phone one
    const observer = new MutationObserver(schedule);
    observer.observe(canvas, { childList: true, subtree: true });
    window.addEventListener("resize", schedule);

    return () => {
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      if (host) host.remove();
      setPresenceHost(null);
    };
  }, [phase, toolsEpoch]);

  /* ---------------------------------------------------------------- saving */

  const saveOverHttp = useCallback(async () => {
    const book = saveRef.current;
    const body = book.pending;
    if (!body || !boardId || goneRef.current) return;
    try {
      const res = await fetch(`/api/boards/${encodeURIComponent(boardId)}`, {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "x-board-epoch": String(boardEpochRef.current),
          ...actorHeaders(),
        },
        body,
        signal: AbortSignal.timeout(FETCH_TIMEOUT),
      });
      if (res.status === 409) {
        // a history restore happened while this save was on the wire: the
        // server refused it, and this tab adopts the board that replaced ours
        let payload = null;
        try {
          payload = await res.json();
        } catch {
          /* no body: the next GET still shows the restored board */
        }
        if (Number.isSafeInteger(payload?.epoch)) boardEpochRef.current = payload.epoch;
        if (payload?.scene?.elements) applyRemoteRef.current?.(payload.scene, { restore: true });
        else setSaveState({ kind: "error", at: Date.now() });
        return;
      }
      if (res.status === 404 || res.status === 410) {
        // somebody deleted the board while this tab was saving: do not keep
        // retrying a PUT that the server will refuse every time
        goneRef.current = true;
        resetSaveBook(saveRef.current);
        setFatal("กระดานนี้ถูกลบไปแล้ว");
        return;
      }
      if (res.status === 401 && bounceToLogin()) return;
      if (!res.ok) throw new Error(await res.text());
      // the server merges element-by-element, so its scene may contain newer
      // elements this tab did not have; adopt them rather than staying stale
      let saved = null;
      try {
        saved = await res.json();
      } catch {
        /* an older server answered without a body */
      }
      if (saved?.scene?.elements) {
        if (Number.isSafeInteger(saved.epoch)) boardEpochRef.current = saved.epoch;
        applyRemoteRef.current?.(saved.scene);
      } else {
        book.lastSaved = body;
      }
      // only the save this request carried is settled; an edit queued while it
      // was in flight is still owed and must leave the pill on "saving"
      if (book.pending === body) book.pending = null;
      setSaveState((state) =>
        isSaving(book) ? (state.kind === "saving" ? state : { kind: "saving", at: state.at }) : { kind: "saved", at: Date.now() },
      );
    } catch (error) {
      console.error("[save]", error);
      setSaveState({ kind: "error", at: Date.now() });
    }
  }, [boardId, actorHeaders, bounceToLogin]);

  const flush = useCallback(() => {
    const book = saveRef.current;
    const ws = wsRef.current;
    const body = book.pending;
    if (!body || goneRef.current) return;
    // this exact body already left the tab: its ack is the one that settles it
    if (isSaveInFlight(book, body)) return;
    // A restore replaces the board as a whole: whatever timer was armed with the
    // board it replaced must not write that board back over it.
    if (staleSceneRef.current && Date.now() < staleUntilRef.current) {
      try {
        if (sceneKey(JSON.parse(body).elements) === staleSceneRef.current) {
          book.pending = null;
          return;
        }
      } catch {
        /* unreadable body: let the save path report it */
      }
    }
    if (ws && ws.readyState === 1) {
      const saveId = markSaveSent(book, body);
      try {
        ws.send(
          JSON.stringify({ type: "update", saveId, epoch: boardEpochRef.current, scene: JSON.parse(body) }),
        );
        return;
      } catch {
        // the socket died between the check and the send: this save is not in
        // flight after all, and the HTTP path owns it now
        failSave(book, saveId);
      }
    }
    void saveOverHttp();
  }, [saveOverHttp]);

  /** Queue a change: websocket first, plain HTTP when the socket is down. */
  const queueSave = useCallback(
    (elements, appState, files) => {
      if (!boardId || goneRef.current || !canWriteRef.current) return;
      // Always persist the tombstones as well. The store merges by id and keeps
      // every element a save does not mention, so a live-only snapshot lets a
      // cell that a merge deleted come back on the next reload or peer sync.
      const scene = apiRef.current?.getSceneElementsIncludingDeleted?.() ?? elements;
      // the one place a theme reaches the disk: whatever appState Excalidraw
      // hands over (a heal pass, a peer's frame echoed back, a body built before
      // the toggle settled) is stamped with the choice this tab is showing, so a
      // board can only ever be saved in the theme its reader picked
      const body = payloadFor(scene, { ...appState, theme: themeRef.current }, files);
      const book = saveRef.current;
      if (staleSceneRef.current && Date.now() < staleUntilRef.current && sceneKey(scene) === staleSceneRef.current) {
        book.pending = null;
        return;
      }
      // Excalidraw fires onChange for cursor and selection movement too; without
      // this an identical body would re-arm the debounce forever and the save
      // would never actually happen.
      if (body === book.pending) return;
      if (body === book.lastSaved) {
        book.pending = null;
        // an undone edit can land back on exactly what is on disk
        setSaveState((state) => (state.kind === "saving" ? { kind: "saved", at: state.at || Date.now() } : state));
        return;
      }
      if (isSaveInFlight(book, body)) {
        // an edit that came back to a body already on the wire is covered by
        // that save: replace whatever newer body was pending, or it would be
        // written even though the canvas no longer shows it
        book.pending = body;
        window.clearTimeout(timerRef.current);
        return;
      }
      // Same picture, only books bumped: writing it would push the peer to bump
      // theirs and the two boards would trade the file forever.
      if (book.lastSaved && stableOf(body) === stableOf(book.lastSaved)) {
        book.pending = null;
        book.lastSaved = body;
        // an ack still in flight carries the same picture and would only undo
        // this adoption; forget it together with the rest of the queue
        book.inFlight.clear();
        book.lastSent = null;
        setSaveState((state) => (state.kind === "saved" ? state : { kind: "saved", at: state.at || Date.now() }));
        return;
      }
      book.pending = body;
      setSaveState((state) => (state.kind === "saving" ? state : { kind: "saving", at: state.at }));
      window.clearTimeout(timerRef.current);
      const ws = wsRef.current;
      // a hidden tab has its timers throttled to about one tick a second, so a
      // change made there would sit unsaved; write it out right away instead
      if (document.visibilityState === "hidden") {
        flush();
        return;
      }
      timerRef.current = window.setTimeout(flush, ws && ws.readyState === 1 ? LIVE_DELAY : SAVE_DELAY);
    },
    [boardId, flush],
  );

  /* One place decides the theme. The page, this browser's memory and the
     board's saved scene all move together here, so the toggle, Excalidraw's own
     theme action and the boot fallback cannot drift apart. */
  const chooseTheme = useCallback(
    (next) => {
      if (next !== "dark" && next !== "light") return;
      themeRef.current = next;
      setTheme(next);
      try {
        // the browser-wide key is this browser's last choice, nothing else;
        // the board's own copy is written by the theme effect below
        window.localStorage.setItem(THEME_KEY, next);
      } catch {
        /* private mode: the choice still holds for this session */
      }
      const api = apiRef.current;
      if (!api || goneRef.current) return;
      queueSave(api.getSceneElements(), { ...api.getAppState(), theme: next }, api.getFiles());
    },
    [queueSave],
  );

  /* The board remembers the theme it was last saved in, so a flip has to reach
     the scene; the localStorage copy only decides which page opens first. */
  const toggleTheme = useCallback(() => {
    chooseTheme(theme === "dark" ? "light" : "dark");
  }, [theme, chooseTheme]);

  /** A failed save leaves the pill clickable: send the current scene again. */
  // Nothing can be in flight here, so a pill stuck on "saving" would be wrong:
  // that happens when a dropped queue entry takes its timer with it. `lastSent`
  // and the in-flight map are cleared by every ack, so this can finally fire
  // after the first save too (they used to stay set for the life of the tab).
  useEffect(() => {
    if (saveState.kind !== "saving") return undefined;
    const book = saveRef.current;
    const timer = window.setTimeout(() => {
      if (!isSaving(book)) {
        setSaveState((state) => (state.kind === "saving" ? { kind: "saved", at: state.at || Date.now() } : state));
      }
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [saveState.kind, saveState.at]);

  const retrySave = useCallback(() => {
    if (saveState.kind === "saving") return;
    const api = apiRef.current;
    if (!api || goneRef.current) return;
    const book = saveRef.current;
    book.inFlight.clear();
    book.lastSent = null;
    book.pending = null;
    queueSave(api.getSceneElements(), api.getAppState(), api.getFiles());
  }, [queueSave, saveState.kind]);

  /* ---------------------------------------------------------------- history */

  /* Two entry points share it: the ⋮ overflow row (desktop, where it fits the
     toolbar island) and Excalidraw's own ☰ menu (every width, phones included). */
  const openHistory = useCallback(() => {
    setPanelOpen(false);
    setErPanelOpen(false);
    setHistoryOpen(true);
  }, []);

  /* The tab also receives the restored scene over its socket, so by the time the
     HTTP reply lands the canvas may already show it. The board being replaced is
     therefore taken before the request goes out. */
  const beginRestore = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    // a restore that never lands must give back exactly this: the save it found
    // owed, and the guard of any restore that was already in progress
    restoreSnapshotRef.current = {
      save: snapshotForRestore(saveRef.current),
      staleScene: staleSceneRef.current,
      staleUntil: staleUntilRef.current,
    };
    staleSceneRef.current = sceneKey(api.getSceneElementsIncludingDeleted?.() ?? api.getSceneElements());
    staleUntilRef.current = Date.now() + 3000;
  }, []);

  /* The restore request failed, so the board on disk was never replaced. Put
     back the save its staleness guard made the editor drop, drop the guard
     itself, and show the error instead of a pill stuck on "saving" forever. */
  const restoreFailed = useCallback(() => {
    const snapshot = restoreSnapshotRef.current;
    // no attempt is open: a later failure (reloading the history list) must not
    // roll back a restore that already landed
    if (!snapshot) return;
    restoreSnapshotRef.current = null;
    staleSceneRef.current = snapshot?.staleScene ?? null;
    staleUntilRef.current = snapshot?.staleUntil ?? 0;
    const book = saveRef.current;
    const result = restoreAfterFailure(book, snapshot?.save);
    window.clearTimeout(timerRef.current);
    if (result.pending) {
      // the restored pending save is owed again; send it like any other edit
      timerRef.current = window.setTimeout(flush, LIVE_DELAY);
    }
    setSaveState((state) =>
      result.stillSaving ? { kind: "saving", at: state.at || Date.now() } : { kind: "error", at: Date.now() },
    );
    setToast({ text: "กู้คืนไม่สำเร็จ", at: Date.now() });
  }, [flush]);

  /* The server already wrote the restored scene, so the canvas adopts it and
     treats it as saved: queueing a write here would race the restored version
     with whatever the tab held a moment earlier. */
  const applyRestored = useCallback(
    (restored) => {
      window.clearTimeout(timerRef.current);
      timerRef.current = 0;
      remoteRef.current = null;
      const api = apiRef.current;
      const elements = Array.isArray(restored?.elements) ? restored.elements : [];
      if (!api || goneRef.current) {
        restoreSnapshotRef.current = null;
        resetSaveBook(saveRef.current);
        return;
      }
      const incomingFiles = restored?.files && typeof restored.files === "object" ? restored.files : {};
      const knownFiles = api.getFiles() || {};
      const missingFiles = Object.values(incomingFiles).filter(
        (file) => file && typeof file.id === "string" && !knownFiles[file.id],
      );
      if (missingFiles.length) {
        try {
          api.addFiles(missingFiles);
        } catch (error) {
          console.error("[history] files", error);
        }
      }
      forgetResizeDrag();
      if (!staleSceneRef.current) {
        // a restore that did not announce itself still needs its replaced board
        staleSceneRef.current = sceneKey(api.getSceneElementsIncludingDeleted?.() ?? api.getSceneElements());
      }
      staleUntilRef.current = Date.now() + 900;
      // a restore is the whole board, not a delta: replace rather than merge,
      // and tell the store (NEVER, so restoring adds no undo step of its own)
      api.updateScene({ elements, captureUpdate: "NEVER" });
      const body = payloadFor(api.getSceneElements(), api.getAppState(), api.getFiles());
      window.clearTimeout(timerRef.current);
      resetSaveBook(saveRef.current, body);
      restoreSnapshotRef.current = null;
      setSaveState({ kind: "saved", at: Date.now() });
      setToast({ text: "กู้คืนแล้ว", at: Date.now() });
    },
    [forgetResizeDrag],
  );

  useEffect(() => {
    if (!toast) return undefined;
    const timer = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  /** Everything the table panel needs to know about one grid. */
  const describeGrid = useCallback((elements, gridId) => {
    const rects = elements.filter((el) => isGridCell(el, gridId));
    if (!rects.length) return null;
    const metrics = gridMetrics(elements, gridId);
    const first = rects[0].customData;
    // a merged cell covers several tracks: count to its far edge, not its start
    const rows = Math.max(...rects.map((x) => (x.customData?.r ?? 0) + cellSpan(x).rowSpan));
    const cols = Math.max(...rects.map((x) => (x.customData?.c ?? 0) + cellSpan(x).colSpan));
    const merged = rects.filter((x) => {
      const span = cellSpan(x);
      return span.rowSpan > 1 || span.colSpan > 1;
    }).length;
    const head = elements.find((el) => !el.isDeleted && el.type === "text" && el.customData?.grid === gridId && el.customData?.title);
    return {
      kind: "grid",
      grid: gridId,
      rows,
      cols,
      color: first.color,
      headerRow: first.headerRow,
      // the panel edits the heading in place, so it has to know the current one
      title: head?.text ?? "",
      width: metrics ? Math.round(metrics.bounds.width) : 0,
      height: metrics ? Math.round(metrics.bounds.height) : 0,
      rowHeights: metrics ? metrics.rows.map((row) => Math.round(row.height)) : [],
      colWidths: metrics ? metrics.cols.map((col) => Math.round(col.width)) : [],
      merged,
    };
  }, []);

  const sameGridInfo = (a, b) =>
    !!a &&
    !!b &&
    a.title === b.title &&
    a.grid === b.grid &&
    a.rows === b.rows &&
    a.cols === b.cols &&
    a.width === b.width &&
    a.height === b.height &&
    a.color === b.color &&
    a.headerRow === b.headerRow &&
    a.merged === b.merged &&
    a.rowHeights.join() === b.rowHeights.join() &&
    a.colWidths.join() === b.colWidths.join();

  const sameClassInfo = (a, b) =>
    !!a &&
    !!b &&
    a.grid === b.grid &&
    a.title === b.title &&
    a.width === b.width &&
    a.collapsed === b.collapsed &&
    a.fields.join("\n") === b.fields.join("\n") &&
    a.methods.join("\n") === b.methods.join("\n");

  /* A relation panel only needs to re-render when it moves to another arrow or
     the cardinality changes; selection noise around it must not rebuild it. */
  const sameRelation = (a, b) => {
    if (!a && !b) return true;
    if (!a || !b) return false;
    return a.arrowId === b.arrowId && a.fromGrid === b.fromGrid && a.toGrid === b.toGrid && a.preset === b.preset;
  };

  /* Two class nodes picked together are the ER tool's pair to link; ordering is
     the click order, so the arrow starts at the first one picked. */
  const sameClassPicks = (a, b) =>
    a.length === b.length && a.every((pick, i) => pick.grid === b[i].grid && pick.title === b[i].title);

  const onChange = useCallback(
    (elements, appState, files) => {
      // every write (Excalidraw's own included) marks the scene as moving
      sceneDirtyAtRef.current = Date.now();
      // Which table is selected has to follow the scene from the first click, even
      // during the load burst: dropping those events left the panel saying "no
      // table" for a cell the person had just clicked. Only saving waits.
      let hit = null;
      let classHit = null;
      const selectedIds = appState?.selectedElementIds || {};
      for (const el of elements) {
        if (selectedIds[el.id] && el.customData?.grid) {
          const gridId = el.customData.grid;
          if (isClassGrid(elements, gridId)) {
            classHit = describeClass(elements, gridId);
          } else {
            hit = describeGrid(elements, gridId);
          }
          break;
        }
      }
      setSelectedGrid((prev) => (sameGridInfo(prev, hit) ? prev : hit));
      setSelectedClass((prev) => (sameClassInfo(prev, classHit) ? prev : classHit));
      const laserNext = appState?.activeTool?.type === "laser";
      setLaserOn((prev) => (prev === laserNext ? prev : laserNext));

      // The relation panel edits one arrow at a time: show it only while exactly
      // one relation arrow is selected, so a box-select never opens it.
      const pickedArrows = elements.filter(
        (el) => selectedIds[el.id] && el.type === "arrow" && el.customData?.relation && !el.isDeleted,
      );
      const relation = pickedArrows.length === 1 ? describeRelation(pickedArrows[0]) : null;
      setSelectedRelation((prev) => (sameRelation(prev, relation) ? prev : relation));

      const picks = [];
      for (const el of elements) {
        const gridId = el.customData?.grid;
        if (!selectedIds[el.id] || !gridId || el.isDeleted) continue;
        if (picks.some((pick) => pick.grid === gridId)) continue;
        if (!isClassGrid(elements, gridId)) continue;
        picks.push({ grid: gridId, title: describeClass(elements, gridId)?.title || "class" });
      }
      setClassPicks((prev) => (sameClassPicks(prev, picks) ? prev : picks));

      const cellPicks = [];
      for (const el of elements) {
        if (!selectedIds[el.id] || el.isDeleted || !isGridCell(el)) continue;
        const { rowSpan, colSpan } = cellSpan(el);
        cellPicks.push({
          id: el.id,
          grid: el.customData.grid,
          r: el.customData.r | 0,
          c: el.customData.c | 0,
          rowSpan,
          colSpan,
        });
      }
      const cellSummary = describeCellSelection(elements, cellPicks);
      setCellSel((prev) => (sameCellSel(prev, cellSummary) ? prev : cellSummary));

      // A matching scene inside the window is the board the restore replaced:
      // saving it would put the old elements back over the restored ones.
      if (staleSceneRef.current && Date.now() < staleUntilRef.current && sceneKey(elements) === staleSceneRef.current) {
        return;
      }

      if (Date.now() < armedAtRef.current) {
        // The burst that follows a load is Excalidraw restoring what the file
        // already holds: identical body, nothing to write, and the pill must not
        // pretend otherwise.
        const early = payloadFor(elements, appState, files);
        if (early === saveRef.current.lastSaved || isSaveInFlight(saveRef.current, early)) return;
        // An edit can also land before the board is armed. Dropping it left the
        // canvas changed while the pill said "saved"; keep the newest and replay
        // it once arming is done.
        armReplayRef.current = { elements, appState, files };
        window.clearTimeout(armTimerRef.current);
        armTimerRef.current = window.setTimeout(() => {
          const replay = armReplayRef.current;
          armReplayRef.current = null;
          if (replay && !goneRef.current) onChangeRef.current?.(replay.elements, replay.appState, replay.files);
        }, Math.max(30, armedAtRef.current - Date.now() + 40));
        setSaveState((state) => (state.kind === "saving" ? state : { kind: "saving", at: state.at }));
        return;
      }

      // Text typed into a cell arrives at whatever size the editor used, and
      // Excalidraw grows the container it is bound to when the text does not fit,
      // so one edit can inflate a single cell and warp its row. Put the tiling
      // back and shrink the text into it once the edit is committed; the second
      // pass finds nothing to do, so this settles instead of looping.
      const api = apiRef.current;
      // Heal the scene this change describes, never a later read. A rebuild
      // (split, merge, insert) is followed by its own onChange; healing the
      // *previous* generation from the store writes the old grid back over the
      // new one, which is why "+1" and "update" looked like they did nothing.
      const scene = elements;
      // the heal write itself comes back as one onChange: repair it once, not
      // again (syncRelations bumps versions, so a second pass is not guaranteed
      // to settle on its own)
      if (healEchoRef.current) {
        healEchoRef.current = false;
        queueSave(elements, appState, files);
        return;
      }
      // Excalidraw 0.18 keys: a group drag sets selectedElementsAreBeingDragged,
      // not a `draggingElement` field. The heal pass must stay out of every
      // live gesture, otherwise syncRelations and Excalidraw's own bound-arrow
      // update fight each other and the connector flickers while a table moves.
      const busy = sceneIsBusy(appState);
      // a slider drag is our own gesture: a repair written with NEVER between two
      // eventual previews would cut that drag out of its single undo step
      const previewing = Boolean(resizeDragRef.current);

      if (!busy && !previewing) {
        const grids = new Set(
          scene.filter((el) => el.customData?.grid && !el.isDeleted).map((el) => el.customData.grid),
        );
        let healed = scene;
        let touched = false;
        for (const gridId of grids) {
          const next = isClassGrid(healed, gridId)
            ? healClass(healed, gridId)
            : healGrid(healed, gridId);
          if (next) {
            healed = next;
            touched = true;
          }
        }
        // frames, bindings and endpoints follow the tables after any move,
        // resize, rebuild or undo; a repair like the grid heal above
        const synced = syncRelations(healed);
        if (synced) {
          healed = synced;
          touched = true;
        }
        // Thai has no break opportunity Excalidraw knows, so its wrapper cuts a
        // line mid-word (or between a base character and its tone mark). Wrap at
        // real word boundaries; the second pass finds the same text, so this
        // settles instead of looping.
        const rewrapped = wrapThaiTexts(healed, measureText);
        if (rewrapped) {
          healed = rewrapped;
          touched = true;
        }
        if (touched) {
          window.requestAnimationFrame(() => {
            // a repair, not user intent: keep it out of the undo history so a
            // later Cmd+Z still steps over the edit that needed repairing
            if (apiRef.current === api) {
              healEchoRef.current = true;
              api.updateScene({ elements: healed, captureUpdate: "NEVER" });
            }
          });
          return;
        }
      }

      queueSave(elements, appState, files);
    },
    [describeGrid, queueSave],
  );

  // the arming timer outlives the render that scheduled it, so it calls through a ref
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  // Selecting an ER class opens its editor; the normal table panel is a
  // different context and closes. Closing the ER panel manually stays closed
  // until another class is selected.
  useEffect(() => {
    // keep a row that belongs to the newly selected class (the pointerdown
    // handler sets it first), but clear targets left over from another class
    setActiveClassRows((prev) =>
      prev.length && prev[0].grid === (selectedClass?.grid ?? null) ? prev : [],
    );
    if (selectedClass) {
      setErPanelOpen(true);
      setPanelOpen(false);
    } else {
      setErPanelOpen(false);
    }
  }, [selectedClass?.grid]);

  /** Re-align class content to its frame after load/selection/drag. */
  const repairClasses = useCallback((api) => {
    if (!api) return;
    const scene = api.getSceneElements();
    let healed = scene;
    const grids = new Set(
      scene
        .filter((el) => el.customData?.grid && !el.isDeleted)
        .map((el) => el.customData.grid),
    );
    for (const gridId of grids) {
      if (!isClassGrid(healed, gridId)) continue;
      const next = healClass(healed, gridId);
      if (next) healed = next;
    }
    if (healed !== scene) api.updateScene({ elements: healed, captureUpdate: "NEVER" });
  }, []);

  useEffect(() => {
    if (!selectedClass) return;
    repairClasses(apiRef.current);
  }, [selectedClass?.grid, repairClasses]);

  useEffect(() => {
    if (phase !== "ready") return undefined;
    const host = canvasRef.current;
    if (!host) return undefined;
    const onUp = () => window.setTimeout(() => repairClasses(apiRef.current), 0);
    host.addEventListener("pointerup", onUp, true);
    const loadTimer = window.setTimeout(() => repairClasses(apiRef.current), 300);
    return () => {
      host.removeEventListener("pointerup", onUp, true);
      window.clearTimeout(loadTimer);
    };
  }, [phase, repairClasses]);

  // flush on hide (covers tab close / switching away far more reliably than unload)
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") {
        window.clearTimeout(timerRef.current);
        flush();
      }
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", flush);
      window.clearTimeout(timerRef.current);
    };
  }, [flush]);

  /* ------------------------------------------------------------- realtime */

  /** One collaborator update per frame: pointer packets arrive faster than the
      canvas needs to re-render, and each one would otherwise set state. */
  const flushCollaborators = useCallback(() => {
    if (collabFrameRef.current) return;
    collabFrameRef.current = window.requestAnimationFrame(() => {
      collabFrameRef.current = 0;
      apiRef.current?.updateScene({ collaborators: new Map(collabRef.current) });
    });
  }, []);

  /** Send our laser trail to the board. Excalidraw reports scene coordinates,
      so peers can draw it without knowing our scroll or zoom. */
  const sendLaserPointer = useCallback(({ pointer, button }) => {
    if (!pointer || pointer.tool !== "laser") return;
    const ws = wsRef.current;
    if (!ws || ws.readyState !== 1) return;
    // the release is the one packet that must never be dropped
    if (button !== "up") {
      const now = performance.now();
      if (now - pointerSentRef.current < 33) return;
      pointerSentRef.current = now;
    }
    ws.send(
      JSON.stringify({
        type: "pointer",
        tool: pointer.tool,
        x: pointer.x,
        y: pointer.y,
        button: button === "down" ? "down" : "up",
      }),
    );
  }, []);

  /** A peer left: its trail has to go with it, or it would linger forever. */
  const pruneCollaborators = useCallback(
    (peers) => {
      const alive = new Set((peers || []).map((peer) => peer.id));
      let changed = false;
      for (const id of collabRef.current.keys()) {
        if (alive.has(id)) continue;
        collabRef.current.delete(id);
        changed = true;
      }
      if (changed) flushCollaborators();
    },
    [flushCollaborators],
  );

  /** Apply a scene that came from the other side of the websocket. */
  const applyRemote = useCallback((remote, options = {}) => {
    const api = apiRef.current;
    if (!api || !remote) return;
    const state = api.getAppState();

    // never yank elements out from under a live gesture: a drag, a resize, a
    // rotation, a shape being drawn, or an open text / point editor. The update
    // waits for the gesture instead of being dropped, but not forever.
    if (sceneIsBusy(state)) {
      const since = remoteHoldRef.current || Date.now();
      if (Date.now() - since < REMOTE_HOLD_MS) {
        remoteHoldRef.current = since;
        remoteRef.current = { scene: remote, options };
        window.clearTimeout(remoteTimerRef.current);
        remoteTimerRef.current = window.setTimeout(() => {
          const next = remoteRef.current;
          remoteRef.current = null;
          if (next) applyRemote(next.scene, next.options);
        }, REMOTE_HOLD_STEP);
        return;
      }
    }
    remoteHoldRef.current = 0;

    // this scene did not come from our slider: the drag base is stale now
    forgetResizeDrag();

    // Images live outside the element list: an image element only points at a
    // file id in `files`. Without the binary, the other side gets a blank image
    // (and can reject the whole scene), so merge files before the elements.
    const incomingFiles = remote.files && typeof remote.files === "object" ? remote.files : {};
    const knownFiles = api.getFiles() || {};
    const missingFiles = Object.values(incomingFiles).filter(
      (file) => file && typeof file.id === "string" && !knownFiles[file.id],
    );
    if (missingFiles.length) {
      try {
        api.addFiles(missingFiles);
      } catch (error) {
        console.error("[live] files", error);
      }
    }

    // A patch carries only elements this tab was missing. It is added to the
    // canvas without touching the save queue: the write it corrects has
    // already settled, and a newer local edit may still be pending.
    if (options.patch) {
      const book = saveRef.current;
      const wasSaving = isSaving(book);
      // merge against tombstones too: a correction that carries an older copy
      // of a shape this tab replaced or deleted must not bring that copy back
      // (a merged cell's swallowed cells, a dropped row's rectangles)
      const local = api.getSceneElementsIncludingDeleted();
      const merged = mergeElements(local, remote.elements || []);
      if (merged.changed) api.updateScene({ elements: merged.elements });
      const full = api.getSceneElements();
      // no local edit was owed when this correction arrived: adopt Excalidraw's
      // normalised version as saved, and drop the echo its onChange just queued
      if (!wasSaving) {
        window.clearTimeout(timerRef.current);
        book.pending = null;
        book.lastSaved = payloadFor(full, api.getAppState(), api.getFiles());
        setSaveState({ kind: "saved", at: Date.now() });
      }
      return;
    }

    // A restore is authoritative: the version it installed is the whole board,
    // so local elements it does not contain must be dropped instead of being
    // merged back (the merge below would treat them as this tab's own work).
    if (options.restore) {
      api.updateScene({ elements: remote.elements || [] });
      const restoredBody = payloadFor(api.getSceneElements(), api.getAppState(), api.getFiles());
      window.clearTimeout(timerRef.current);
      resetSaveBook(saveRef.current, restoredBody);
      restoreSnapshotRef.current = null;
      setSaveState((state) => (state.kind === "saving" ? { kind: "saved", at: Date.now() } : state));
      return;
    }

    const local = api.getSceneElementsIncludingDeleted();
    const merged = mergeElements(local, remote.elements || []);
    if (merged.changed) api.updateScene({ elements: merged.elements });

    const full = api.getSceneElements();
    const body = payloadFor(full, api.getAppState(), api.getFiles());
    const book = saveRef.current;
    window.clearTimeout(timerRef.current);
    book.pending = null;
    // a queued write was just dropped; if what we now hold is what the file says,
    // say so instead of leaving the pill claiming a save that will never happen
    if (body === book.lastSaved || (book.lastSaved && stableOf(body) === stableOf(book.lastSaved))) {
      setSaveState((state) => (state.kind === "saving" ? { kind: "saved", at: Date.now() } : state));
    }

    if (merged.extra) {
      // the file on disk is the sender's scene, which lacks what we drew while
      // their update was in flight: publish ours on top of it
      book.lastSaved = payloadFor(remote.elements || [], api.getAppState(), api.getFiles());
      book.lastSent = null;
      queueSave(full, api.getAppState(), api.getFiles());
    } else {
      // nothing of ours is missing over there; treat the applied scene as saved
      // instead of bouncing it back. Excalidraw normalises elements as it
      // applies them, so both sides would otherwise look dirty forever.
      book.lastSaved = body;
      // the queued save was dropped just above: the pill must not stay "saving"
      setSaveState((state) => (state.kind === "saving" ? { kind: "saved", at: Date.now() } : state));
    }
  }, [forgetResizeDrag, queueSave]);

  useEffect(() => {
    applyRemoteRef.current = applyRemote;
  }, [applyRemote]);

  useEffect(() => {
    // the socket introduces this tab by name, so it waits the one local request
    // it takes to learn whether a real name exists
    if (phase !== "ready" || !boardId || !meSettled) return undefined;

    let closed = false;
    let retry = 0;
    let reconnectTimer = 0;

    /* One backoff for both ways the socket can fail. A constructor throw never
       reaches onclose, so it used to leave the page offline for good. */
    const scheduleReconnect = () => {
      reconnectTimer = window.setTimeout(connect, Math.min(5000, 600 * 2 ** Math.min(retry, 4)));
      retry += 1;
    };

    const connect = () => {
      const existing = wsRef.current;
      // one socket per tab: a second one would show up as a second person
      if (existing && (existing.readyState === 0 || existing.readyState === 1)) return;
      if (existing) {
        wsRef.current = null;
        try {
          existing.close(1000, "reconnecting");
        } catch {
          /* already gone */
        }
      }
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const url = `${proto}//${window.location.host}/ws/board/${encodeURIComponent(boardId)}?name=${encodeURIComponent(displayName)}&sid=${encodeURIComponent(sidRef.current)}`;
      let ws;
      try {
        ws = new WebSocket(url);
      } catch {
        setLive("closed");
        scheduleReconnect();
        return;
      }
      wsRef.current = ws;
      setLive("connecting");


      ws.onopen = () => {
        if (closed) return;
        retry = 0;
        setLive("open");
      };

      ws.onmessage = (event) => {
        let message;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        if (message.type === "welcome") {
          if (Number.isSafeInteger(message.epoch)) boardEpochRef.current = message.epoch;
          meRef.current = message.you;
          if (typeof message.canWrite === "boolean") {
            canWriteRef.current = message.canWrite;
            setCanWrite(message.canWrite);
          }
        } else if (message.type === "presence") {
          const list = Array.isArray(message.peers) ? message.peers : [];
          setPeers(list);
          pruneCollaborators(list);
        } else if (message.type === "pointer") {
          // a peer's laser: keep only the latest point per person, the trail
          // itself is drawn from the collaborator entry by Excalidraw
          if (!message.from || message.from === meRef.current?.id) return;
          const x = Number(message.x);
          const y = Number(message.y);
          if (!Number.isFinite(x) || !Number.isFinite(y)) return;
          collabRef.current.set(message.from, {
            // renderCursor:false keeps the avatar arrow out of the way: this is
            // a laser, and the board already shows presence in its own pill
            pointer: {
              x,
              y,
              tool: "laser",
              // the trail wears the same colour as the sender's name
              laserColor: message.color || "red",
              renderCursor: false,
            },
            button: message.button === "down" ? "down" : "up",
          });
          flushCollaborators();
        } else if (message.type === "update") {
          if (Number.isSafeInteger(message.epoch)) boardEpochRef.current = message.epoch;
          applyRemote(message.scene, { restore: Boolean(message.restore), patch: Boolean(message.patch) });
        } else if (message.type === "saved") {
          // settle exactly the save this acknowledges: an edit queued while it
          // was in flight is still owed and must go out now, not be reported saved
          const result = ackSave(saveRef.current, Number.isSafeInteger(message.saveId) ? message.saveId : null);
          if (!result.settled) return;
          window.clearTimeout(timerRef.current);
          if (result.pending) {
            if (document.visibilityState === "hidden") void flush();
            else timerRef.current = window.setTimeout(flush, LIVE_DELAY);
          }
          setSaveState((state) =>
            result.pending || result.stillSaving
              ? { kind: "saving", at: state.at || Date.now() }
              : { kind: "saved", at: Date.now() },
          );
        } else if (message.type === "save-failed") {
          // keep nothing "in flight" so the retry can send the same scene again
          failSave(saveRef.current, Number.isSafeInteger(message.saveId) ? message.saveId : null);
          window.clearTimeout(timerRef.current);
          setSaveState({ kind: "error", at: Date.now() });
        } else if (message.type === "deleted") {
          // do not let a pending flush PUT the file straight back
          goneRef.current = true;
          window.clearTimeout(timerRef.current);
          window.clearTimeout(remoteTimerRef.current);
          resetSaveBook(saveRef.current);
          setFatal("กระดานนี้ถูกลบไปแล้ว");
        } else if (message.type === "meta") {
          // someone else renamed the board: the tab title follows it
          if (typeof message.title === "string" && message.title) {
            setTitle(message.title);
          }
        }
      };

      ws.onclose = (event) => {
        if (wsRef.current === ws) wsRef.current = null;
        if (closed) return;
        setLive("closed");
        setPeers([]);
        collabRef.current.clear();
        flushCollaborators();
        // whatever the socket did not confirm still has to reach the server
        if (saveRef.current.pending) void saveOverHttp();
        // 4001 = another page carrying this tab's session id took the slot over
        // (a reload whose old page was still alive); reconnecting would fight it
        if (event?.code === 4001) return;
        scheduleReconnect();
      };

      ws.onerror = () => {};
    };

    // closing on the way out is what keeps the guest list honest; the server
    // heartbeat is the fallback for browsers that never get to run this
    const onPageHide = () => {
      const ws = wsRef.current;
      wsRef.current = null;
      if (!ws) return;
      try {
        ws.close(1000, "pagehide");
      } catch {
        /* already gone */
      }
    };
    const onPageShow = (event) => {
      if (event.persisted) connect(); // restored from the back/forward cache
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);

    connect();

    return () => {
      closed = true;
      window.clearTimeout(reconnectTimer);
      window.clearTimeout(remoteTimerRef.current);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws) ws.close();
    };
  }, [phase, boardId, meSettled, displayName, applyRemote, saveOverHttp, pruneCollaborators, flushCollaborators]);

  /* grouped cells: a double-click isolates the cell inside the group instead of
     typing, so follow it with an Enter to start editing the bound text. */
  useEffect(() => {
    const onDoubleClick = () => {
      window.setTimeout(() => {
        const api = apiRef.current;
        if (!api) return;
        const state = api.getAppState();
        if (!state.editingGroupId) return;
        const ids = Object.keys(state.selectedElementIds || {});
        if (ids.length !== 1) return;
        const el = api.getSceneElements().find((item) => item.id === ids[0]);
        // the transparent frame also carries customData.grid, but it must never
        // become a text container: only real cells and class lines enter edit mode
        if (!isGridCell(el) && !el?.customData?.classLine && !el?.customData?.classTitle) return;
        const host = document.querySelector(".excalidraw") ?? document.body;
        host.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            code: "Enter",
            keyCode: 13,
            which: 13,
            bubbles: true,
            cancelable: true,
          }),
        );
      }, 60);
    };
    window.addEventListener("dblclick", onDoubleClick, true);
    return () => window.removeEventListener("dblclick", onDoubleClick, true);
  }, []);

  /* ---------------------------------------------------------------- tables */

  /* ------------------------------------------------------------- grid sizing */

  const gridElements = useCallback((gridId) => {
    const api = apiRef.current;
    if (!api) return [];
    return api.getSceneElements().filter((el) => el.customData?.grid === gridId);
  }, []);

  const applyGrid = useCallback(
    // `mapText` maps a rebuilt cell's r/c back to the track it came from. Texts
    // are keyed by r:c, so a track inserted or dropped anywhere would otherwise
    // hand every cell below it its neighbour's words.
    // `mapSpan` moves the merged rectangles of the old grid onto the new tracks;
    // a span that loses its size (a track dropped out of it) comes back plain.
    (meta, spec, { mapText, mapSpan } = {}) => {
      const api = apiRef.current;
      if (!api) throw new Error("editor ยังไม่พร้อม");
      if (!meta?.grid) throw new Error("คลิกเลือกช่องในตารางก่อน");

      forgetResizeDrag();
      // rebuild on the scene *with* tombstones: a cell an earlier merge hid is
      // still part of the table, and dropping it here would let the save's
      // merge-on-the-server bring it back next to the fresh generation
      const all = api.getSceneElementsIncludingDeleted?.() ?? api.getSceneElements();
      const mine = all.filter((el) => el.customData?.grid === meta.grid && !el.isDeleted);
      if (!mine.length) throw new Error("ไม่พบตารางที่เลือก");

      const cells = mine.filter((el) => isGridCell(el, meta.grid));
      const originX = Math.min(...mine.map((el) => el.x));
      const originY = Math.min(...mine.map((el) => el.y));

      const map = typeof mapText === "function" ? mapText : null;
      const byId = new Map(mine.map((el) => [el.id, el]));
      const cellIds = new Set(mine.filter((el) => isGridCell(el, meta.grid)).map((el) => el.id));
      // a cell's text is bound by containerId, not by customData: pick up both
      // shapes so older boards (whose text lost customData) migrate cleanly
      // the label of every filled slot. Its style travels with it: a rebuild
      // recreates the label element, and one that only got its string back came
      // back in the default face, size, alignment and colour
      const labels = cellTexts(
        all.filter((el) => el.containerId && cellIds.has(el.containerId)),
        byId,
      );
      const staleText = new Set(
        all.filter((el) => el.type === "text" && el.containerId && cellIds.has(el.containerId)).map((el) => el.id),
      );

      const headEl = mine.find((el) => el.customData?.title);
      const subEl = mine.find((el) => el.customData?.subtitle);

      // the panel may ask for a new colour / header flag in the same update
      const color = spec.color ?? meta.color;
      const headerRow = spec.headerRow ?? meta.headerRow;

      const { elements } = buildGrid({
        columns: spec.columns,
        rows: spec.rows,
        width: spec.width,
        height: spec.height,
        colWidths: matchSizes(spec.colWidths ?? meta.colWidths, spec.columns),
        rowHeights: matchSizes(spec.rowHeights ?? meta.rowHeights, spec.rows),
        color,
        headerRow,
        gridId: meta.grid,
        // pin ids to the grid + slot: the rebuilt cells replace the old ones in
        // place, so one undo steps between two clean generations instead of
        // leaving the previous generation alive next to this one
        idPrefix: meta.grid,
        title: spec.title ?? headEl?.text ?? "",
        subtitle: spec.subtitle ?? subEl?.text ?? "",
      });

      const spans = [];
      for (const el of cells) {
        const { rowSpan, colSpan } = cellSpan(el);
        if (rowSpan === 1 && colSpan === 1) continue;
        spans.push({ r: el.customData.r | 0, c: el.customData.c | 0, rowSpan, colSpan });
      }
      const moveSpan = typeof mapSpan === "function" ? mapSpan : (span) => span;
      const merged = spans.map(moveSpan).filter(Boolean);

      const placed = applySpanRects(
        elements.map((el) => ({ ...el, x: el.x + originX, y: el.y + originY })),
        meta.grid,
        merged,
      );
      // cells carry no text element until they hold something — restore the ones with text
      const restored = [];
      for (const el of placed) {
        if (!isGridCell(el, meta.grid)) continue;
        const { r: nr, c: nc } = el.customData;
        const source = map ? map(nr, nc) : [nr, nc];
        if (!source) continue;
        const label = labels.get(`${source[0]}:${source[1]}`);
        if (!label?.text) continue;
        const value = label.text;
        const style = textStyle(label);
        const { r, c } = el.customData;
        restored.push(
          attachCellText(el, value, {
            groupIds: el.groupIds ?? [],
            customData: { grid: meta.grid, r, c },
            id: `${el.id}-t`,
            style,
          }),
        );
      }
      // Excalidraw's updateScene drops an element that is not *newer* than the
      // one in the scene (version, then versionNonce). A rebuild recycles ids by
      // slot (`${grid}-r0c0`), so a slot the table used before is very likely to
      // still have a tombstone — and that tombstone is usually *newer* than the
      // fresh cell, because every rebuild lifts what it writes. A rebuild that
      // ignored this was dropped by the store, which then kept the deleted copy
      // as the truth for that id: the canvas showed a live cell the store had
      // recorded as deleted, and the next undo restored a whole old generation.
      // Lift every rebuilt element past *every* namesake in the scene.
      // every id the scene knows, tombstones included: the store is built from
      // exactly this list, so no rebuilt element may come in under one of them
      const floors = new Map(all.map((el) => [el.id, el.version ?? 0]));
      const rebuilt = [...placed, ...restored].map((el) => ({
        ...el,
        version: Math.max(el.version ?? 1, (floors.get(el.id) ?? 0) + 1),
        versionNonce: Math.floor(Math.random() * 2 ** 31),
        updated: Date.now(),
      }));
      const rebuiltIds = new Set(rebuilt.map((el) => el.id));

      // Rebuild in place, not at the end of the scene: the frame must stay
      // below its cells (and the table below later elements), exactly like a
      // freshly inserted grid. Old generations are kept as tombstones instead
      // of being dropped: an id that leaves the scene while the store still
      // knows it can never be reconciled, and the next rebuild or peer merge
      // brings it back at a stale version.
      const nextElements = [];
      let rebuiltPlaced = false;
      for (const el of all) {
        const isMine = el.customData?.grid === meta.grid || staleText.has(el.id);
        if (!isMine) {
          nextElements.push(el);
          continue;
        }
        if (!rebuiltPlaced) {
          nextElements.push(...rebuilt);
          rebuiltPlaced = true;
        }
        // the rebuilt element replaces this slot in place
        if (rebuiltIds.has(el.id)) continue;
        if (el.isDeleted) {
          // an older generation's tombstone: keep it, so its id (and its
          // version) stay in the scene the store is built from
          nextElements.push(el);
          continue;
        }
        // a live element the rebuild no longer writes: tombstone it with a
        // version above the live copy, otherwise the store sees no change and
        // the deletion never reaches the undo stack
        nextElements.push({
          ...el,
          isDeleted: true,
          version: (el.version ?? 0) + 1,
          versionNonce: Math.floor(Math.random() * 2 ** 31),
          updated: Date.now(),
        });
      }
      if (!rebuiltPlaced) nextElements.push(...rebuilt);
      api.updateScene({
        elements: nextElements,
        // a rebuild keeps no selection: ids are positional, so the old pick
        // would land on a different cell (and the edge pills would stay up)
        appState: { selectedElementIds: {} },
        // one rebuild = one undo step; without this Excalidraw coalesces several
        // rebuilds into one entry and an undo lands on a half-applied scene
        captureUpdate: "IMMEDIATELY",
      });
      revealElements(api, rebuilt);
      settleGridsSoon();
      const after = api.getSceneElements();
      setSelectedGrid(describeGrid(after, meta.grid));
      const saved = api.getSceneElementsIncludingDeleted?.() ?? after;
      queueSave(saved, api.getAppState(), api.getFiles());
      return rebuilt.length;
    },
    [describeGrid, forgetResizeDrag, queueSave],
  );

  const growGrid = useCallback(
    (meta, axis, at) => {
      const mine = gridElements(meta?.grid);
      const metrics = gridMetrics(mine, meta?.grid);
      if (!metrics) throw new Error("คลิกเลือกช่องในตารางก่อน");
      const rowHeights = metrics.rows.map((row) => Math.round(row.height));
      const colWidths = metrics.cols.map((col) => Math.round(col.width));
      const avgRow = Math.round(rowHeights.reduce((a, b) => a + b, 0) / Math.max(1, rowHeights.length));
      const avgCol = Math.round(colWidths.reduce((a, b) => a + b, 0) / Math.max(1, colWidths.length));
      if (axis === "row") {
        // the boundary index is where the new row starts: 0 is above the first
        // row, rowHeights.length is below the last one
        const insertAt = Math.max(0, Math.min(Math.round(at ?? rowHeights.length), rowHeights.length));
        return applyGrid(
          meta,
          {
            columns: meta.cols,
            rows: meta.rows + 1,
            width: metrics.bounds.width,
            height: metrics.bounds.height + avgRow,
            rowHeights: [...rowHeights.slice(0, insertAt), avgRow, ...rowHeights.slice(insertAt)],
            colWidths,
          },
          {
            mapText: (r, c) => (r === insertAt ? null : [r < insertAt ? r : r - 1, c]),
            mapSpan: spanOnInsert("row", insertAt),
          },
        );
      }
      const insertAt = Math.max(0, Math.min(Math.round(at ?? colWidths.length), colWidths.length));
      return applyGrid(
        meta,
        {
          columns: meta.cols + 1,
          rows: meta.rows,
          width: metrics.bounds.width + avgCol,
          height: metrics.bounds.height,
          rowHeights,
          colWidths: [...colWidths.slice(0, insertAt), avgCol, ...colWidths.slice(insertAt)],
        },
        {
          mapText: (r, c) => (c === insertAt ? null : [r, c < insertAt ? c : c - 1]),
          mapSpan: spanOnInsert("col", insertAt),
        },
      );
    },
    [applyGrid, gridElements],
  );

  /** Drop one row or column of a table, keeping every other cell's text. */
  const shrinkGrid = useCallback(
    (meta, axis, at) => {
      const mine = gridElements(meta?.grid);
      const metrics = gridMetrics(mine, meta?.grid);
      if (!metrics) throw new Error("คลิกเลือกช่องในตารางก่อน");
      const rowHeights = metrics.rows.map((row) => Math.round(row.height));
      const colWidths = metrics.cols.map((col) => Math.round(col.width));
      if (axis === "row") {
        if (rowHeights.length <= 1) return 0;
        const dropAt = Math.max(0, Math.min(Math.round(at ?? rowHeights.length - 1), rowHeights.length - 1));
        return applyGrid(
          meta,
          {
            columns: meta.cols,
            rows: meta.rows - 1,
            width: metrics.bounds.width,
            height: Math.max(1, metrics.bounds.height - rowHeights[dropAt]),
            rowHeights: rowHeights.filter((_, index) => index !== dropAt),
            colWidths,
          },
          // every surviving row below the dropped one moves up, so its old r is
          // one more than the new one
          { mapText: (r, c) => [r < dropAt ? r : r + 1, c], mapSpan: spanOnDrop("row", dropAt) },
        );
      }
      if (colWidths.length <= 1) return 0;
      const dropAt = Math.max(0, Math.min(Math.round(at ?? colWidths.length - 1), colWidths.length - 1));
      return applyGrid(
        meta,
        {
          columns: meta.cols - 1,
          rows: meta.rows,
          width: Math.max(1, metrics.bounds.width - colWidths[dropAt]),
          height: metrics.bounds.height,
          rowHeights,
          colWidths: colWidths.filter((_, index) => index !== dropAt),
        },
        { mapText: (r, c) => [r, c < dropAt ? c : c + 1], mapSpan: spanOnDrop("col", dropAt) },
      );
    },
    [applyGrid, gridElements],
  );

  /**
   * Excalidraw re-centres a bound label itself whenever it believes the cell
   * moved, and it does that after our write (an update inside the same tick is
   * replayed from the scene it already held, and its own layout settle lands a
   * beat later still). The repair therefore cannot be a single pass: sweep a few
   * times, keep the last word, and stop as soon as nothing spills. Without it a
   * row shrunk to its minimum keeps a label sized for the old height, and the
   * next hydrate reads a text that hangs out of its cell. Every write is a
   * repair (NEVER), so the sweep adds no undo step.
   */
  const settleTimersRef = useRef([]);
  const settleGridsSoon = useCallback(() => {
    for (const timer of settleTimersRef.current) clearTimeout(timer);
    let retries = 0;
    const repair = () => {
      const api = apiRef.current;
      // a new drag owns the next write: a repair now would cut that gesture out
      if (!api || resizeDragRef.current) return;
      // the scene is still moving (a pill click or Excalidraw's own layout is
      // mid-write): wait for calm instead of writing over it
      if (Date.now() - sceneDirtyAtRef.current < 220 && retries < 8) {
        retries += 1;
        settleTimersRef.current.push(setTimeout(repair, 160));
        return;
      }
      // an open text editor owns the label under it: rewriting the element now
      // left the editor holding the tail of the old value, and the next typing
      // step landed on top of that tail
      if (sceneIsBusy(api.getAppState()) && retries < 8) {
        retries += 1;
        settleTimersRef.current.push(setTimeout(repair, 160));
        return;
      }
      const scene = api.getSceneElementsIncludingDeleted?.() ?? api.getSceneElements();
      const grids = new Set(
        scene.filter((el) => el.customData?.grid && !el.isDeleted).map((el) => el.customData.grid),
      );
      let healed = scene;
      let touched = false;
      for (const gridId of grids) {
        const next = healGrid(healed, gridId);
        if (next) {
          healed = next;
          touched = true;
        }
      }
      if (!touched) return;
      healEchoRef.current = true;
      api.updateScene({ elements: healed, captureUpdate: "NEVER" });
    };
    settleTimersRef.current = [120, 260, 420, 620, 900].map((ms) => setTimeout(repair, ms));
  }, []);
  useEffect(() => () => settleTimersRef.current.forEach(clearTimeout), []);

  /* --------------------------------------------------- table row/column sizes */

  /**
   * Resize one track of the selected grid. `capture` decides how Excalidraw
   * records the change ("EVENTUALLY" for live previews, folded into the next
   * capture; "IMMEDIATELY" for real work), `rewrap: false` skips the text
   * measuring pass while a slider is moving, and `newerThan` (id -> version)
   * lifts the result past the versions the previews already wrote.
   */
  const applyResize = useCallback(
    (meta, axis, index, size, { base, rewrap = true, capture = "IMMEDIATELY", newerThan } = {}) => {
      const api = apiRef.current;
      if (!api || !meta?.grid) throw new Error("คลิกเลือกช่องในตารางก่อน");
      const source = base ?? withTombstones(api);
      const resize = axis === "row" ? resizeGridRow : resizeGridColumn;
      const result = resize(source, meta.grid, index, size, { rewrap });
      if (!result.changed) return null;
      // hand over the finished shape, not a half-finished one: every text has to
      // fit its cell before the entry is captured, otherwise Excalidraw grows the
      // cell itself right after the update and the undo/redo pair disagrees
      let healed = healGrid(result.elements, meta.grid) ?? result.elements;
      if (newerThan) {
        // 0.18 only counts an element as changed when its version is newer than
        // the one in the live scene, so a capture replayed from the pre-drag
        // scene has to step past the versions the previews already wrote
        healed = healed.map((el) => ({
          ...el,
          version: Math.max(el.version, (newerThan.get(el.id) ?? 0) + 1),
          versionNonce: Math.floor(Math.random() * 2 ** 31),
          updated: Date.now(),
        }));
      }
      api.updateScene({ elements: healed, captureUpdate: capture });
      // the label Excalidraw re-centres right after this write is repaired once
      // the drag is over; a preview must not be disturbed by it
      if (capture === "IMMEDIATELY") settleGridsSoon();
      return result;
    },
    [settleGridsSoon],
  );

  /** Live feedback while a slider is dragged: never undoable, never saved. */
  const previewResize = useCallback(
    (meta, axis, index, size) => {
      const api = apiRef.current;
      if (!api || !meta?.grid) return;
      const drag = resizeDragRef.current;
      if (!drag || drag.grid !== meta.grid || drag.axis !== axis || drag.index !== index || drag.epoch !== sceneEpochRef.current) {
        // remember where the drag started so the commit can replay it as one step
        resizeDragRef.current = {
          grid: meta.grid,
          axis,
          index,
          epoch: sceneEpochRef.current,
          elements: withTombstones(api),
        };
      }
      if (resizeFrameRef.current) return;
      resizeFrameRef.current = requestAnimationFrame(() => {
        resizeFrameRef.current = 0;
        // EVENTUALLY, not NEVER: 0.18 moves the history snapshot forward on a
        // NEVER update, and it also ignores elements whose version is not newer
        // than the live scene's. Keeping the previews eventual leaves the
        // snapshot on the pre-drag scene and lets the commit below record the
        // whole drag as exactly one step.
        applyResize(meta, axis, index, size, { rewrap: false, capture: "EVENTUALLY" });
      });
    },
    [applyResize],
  );

  /** Final size: one undo step and one save, however many previews came before. */
  const commitResize = useCallback(
    (meta, axis, index, size) => {
      const api = apiRef.current;
      if (!api || !meta?.grid) throw new Error("คลิกเลือกช่องในตารางก่อน");
      if (resizeFrameRef.current) {
        cancelAnimationFrame(resizeFrameRef.current);
        resizeFrameRef.current = 0;
      }
      const drag = resizeDragRef.current;
      resizeDragRef.current = null;
      const sameDrag =
        drag && drag.grid === meta.grid && drag.axis === axis && drag.index === index && drag.epoch === sceneEpochRef.current;
      // the previews are pending eventual changes: this capture folds them in, so
      // the entry spans the whole drag. Replaying from the pre-drag scene keeps
      // the final size exact instead of the last preview's rounded one, and the
      // version lift below is what makes the store take these elements at all.
      const liveVersions = new Map(withTombstones(api).map((el) => [el.id, el.version]));
      const result = applyResize(meta, axis, index, size, {
        base: sameDrag ? drag.elements : undefined,
        rewrap: true,
        capture: "IMMEDIATELY",
        newerThan: liveVersions,
      });
      const after = api.getSceneElements();
      if (result) {
        setSelectedGrid(describeGrid(after, meta.grid));
        queueSave(after, api.getAppState(), api.getFiles());
      }
      return Boolean(result);
    },
    [applyResize, describeGrid, queueSave],
  );

  /** Border drag from the canvas: preview while dragging, one commit on release. */
  const previewGridResize = useCallback(
    (gridId, axis, index, size) => {
      const api = apiRef.current;
      if (!api) return;
      const meta = describeGrid(api.getSceneElements(), gridId);
      if (meta) previewResize(meta, axis, index, size);
    },
    [describeGrid, previewResize],
  );

  const commitGridResize = useCallback(
    (gridId, axis, index, size) => {
      const api = apiRef.current;
      if (!api) return false;
      const meta = describeGrid(api.getSceneElements(), gridId);
      if (!meta) return false;
      return commitResize(meta, axis, index, size);
    },
    [describeGrid, commitResize],
  );

  const insertTable = useCallback(
    (spec) => {
      const api = apiRef.current;
      if (!api) throw new Error("editor ยังไม่พร้อม");

      const { elements: fresh } = buildGrid(spec);
      const current = withTombstones(api);

      let right = -Infinity;
      for (const el of current) {
        if (el.isDeleted) continue;
        right = Math.max(right, el.x + (el.width || 0));
      }
      const offsetX = Number.isFinite(right) ? Math.round(right) + 120 : 0;
      const placed = fresh.map((el) => ({ ...el, x: el.x + offsetX }));

      // IMMEDIATELY: dropping a table on the board is a gesture of its own, so
      // it gets its own undo step, and the store learns about the new elements
      // either way — a scene it never saw would be replayed as new by the next
      // capture, which used to drag the whole table into the resize's step.
      api.updateScene({ elements: [...current, ...placed], captureUpdate: "IMMEDIATELY" });
      revealElements(api, placed);

      queueSave(api.getSceneElements(), api.getAppState(), api.getFiles());
      return placed.length;
    },
    [queueSave],
  );

  /** Rebuild a selected UML class from the panel. */
  const applyClass = useCallback(
    (meta, spec) => {
      const api = apiRef.current;
      if (!api) throw new Error("editor ยังไม่พร้อม");
      if (!meta?.grid) throw new Error("คลิกเลือก UML class ก่อน");
      const result = updateClass(withTombstones(api), meta.grid, {
        ...spec,
        kind: "class",
      });
      if (!result) return 0;
      const selectedElementIds = {};
      for (const el of result.elements) {
        if (el.customData?.grid === meta.grid) selectedElementIds[el.id] = true;
      }
      api.updateScene({
        elements: result.elements,
        appState: { selectedElementIds },
        captureUpdate: "IMMEDIATELY",
      });
      const after = api.getSceneElements();
      setSelectedClass(describeClass(after, meta.grid));
      revealElements(api, after.filter((el) => el.customData?.grid === meta.grid));
      queueSave(after, api.getAppState(), api.getFiles());
      return result.count;
    },
    [queueSave],
  );

  /** Add a fields/methods row below the selected ER row. */
  const addClassRow = useCallback(
    ({ grid, section, index }) => {
      const api = apiRef.current;
      if (!api) return;
      const spec = describeClass(api.getSceneElements(), grid);
      if (!spec) return;
      const key = section === "fields" ? "fields" : "methods";
      const lines = [...(spec[key] || [])];
      const insertAt = Math.min(Math.max(0, index + 1), lines.length);
      lines.splice(
        insertAt,
        0,
        section === "fields" ? "+ field: type" : "+ method(type): type",
      );
      const result = updateClass(withTombstones(api), grid, { [key]: lines });
      if (!result) return;
      const selectedElementIds = {};
      for (const el of result.elements) {
        if (el.customData?.grid === grid) selectedElementIds[el.id] = true;
      }
      api.updateScene({
        elements: result.elements,
        appState: { selectedElementIds },
        captureUpdate: "IMMEDIATELY",
      });
      setActiveClassRows([{ grid, section, index: insertAt }]);
      queueSave(api.getSceneElements(), api.getAppState(), api.getFiles());
    },
    [queueSave],
  );

  /** Delete every selected fields/methods row in one undo step. */
  const deleteClassRows = useCallback(
    (rows) => {
      const api = apiRef.current;
      const first = rows?.[0];
      if (!api || !first) return;
      const spec = describeClass(api.getSceneElements(), first.grid);
      if (!spec) return;
      const selected = rows.filter((row) => row.grid === first.grid);
      const { fields, methods } = removeClassRows(spec, selected);
      const result = updateClass(withTombstones(api), first.grid, { fields, methods });
      if (!result) return;
      const selectedElementIds = {};
      for (const el of result.elements) {
        if (el.customData?.grid === first.grid) selectedElementIds[el.id] = true;
      }
      api.updateScene({
        elements: result.elements,
        appState: { selectedElementIds },
        captureUpdate: "IMMEDIATELY",
      });
      setActiveClassRows([]);
      queueSave(api.getSceneElements(), api.getAppState(), api.getFiles());
    },
    [queueSave],
  );

  /** ER toolbar button: place a default class at the viewport centre. */
  const insertErClass = useCallback(() => {
    const api = apiRef.current;
    const host = canvasRef.current;
    if (!api || !host) return;
    const built = buildClass({
      title: "Classname",
      fields: ["+ field: type", "+ field: type", "+ field: type"],
      methods: ["+ method(type): type"],
      width: 320,
    });
    const state = api.getAppState();
    const zoom = state.zoom?.value || 1;
    const rect = host.getBoundingClientRect();
    const sceneX = rect.width / 2 / zoom - (state.scrollX || 0);
    const sceneY = rect.height / 2 / zoom - (state.scrollY || 0);
    const frame = built.elements.find((el) => el.id === built.frameId);
    if (!frame) return;
    // A new class must land on empty, visible canvas: the first one goes to the
    // centre (stepping past any table already there), the next ones beside the
    // last class, and the result is clamped back into the viewport so a class is
    // never placed off-screen behind the panels.
    const viewLeft = -(state.scrollX || 0);
    const viewTop = -(state.scrollY || 0);
    const viewRight = viewLeft + rect.width / zoom;
    const viewBottom = viewTop + rect.height / zoom;
    const classes = api
      .getSceneElements()
      .filter((el) => !el.isDeleted && el.customData?.class === true && el.customData?.frame === true);
    let dx;
    let dy;
    if (classes.length) {
      const right = Math.max(...classes.map((el) => el.x + el.width));
      const leftmost = Math.min(...classes.map((el) => el.x));
      const top = Math.min(...classes.map((el) => el.y));
      const bottom = Math.max(...classes.map((el) => el.y + el.height));
      // beside the last class first, then a new row under them, then their left
      const fits = (x, y) =>
        x >= viewLeft + 24 &&
        y >= viewTop + 24 &&
        x + frame.width <= viewRight - 24 &&
        y + frame.height <= viewBottom - 24;
      const spots = [
        { x: right + 80, y: top },
        { x: leftmost, y: bottom + 60 },
        { x: leftmost - frame.width - 80, y: top },
      ];
      const spot = spots.find((candidate) => fits(candidate.x, candidate.y)) || spots[0];
      dx = Math.round(spot.x);
      dy = Math.round(spot.y);
    } else {
      dx = Math.round(sceneX - frame.width / 2);
      dy = Math.round(sceneY - frame.height / 2);
      const taken = api
        .getSceneElements()
        .filter((el) => !el.isDeleted && el.width && el.height && el.customData?.grid);
      const inside = (x, y) =>
        taken.some((el) => x >= el.x && x <= el.x + el.width && y >= el.y && y <= el.y + el.height);
      for (let step = 0; step < 10 && inside(dx + frame.width / 2, dy + frame.height / 2); step += 1) {
        dx += 80;
        dy += 80;
      }
    }
    dx = Math.round(Math.max(viewLeft + 24, Math.min(dx, viewRight - frame.width - 24)));
    dy = Math.round(Math.max(viewTop + 24, Math.min(dy, viewBottom - frame.height - 24)));
    const placed = built.elements.map((el) => ({ ...el, x: el.x + dx, y: el.y + dy }));
    const selectedElementIds = {};
    for (const el of placed) selectedElementIds[el.id] = true;
    api.updateScene({
      elements: [...withTombstones(api), ...placed],
      appState: { selectedElementIds },
      captureUpdate: "IMMEDIATELY",
    });
    queueSave(api.getSceneElements(), api.getAppState(), api.getFiles());
    setPanelOpen(false);
    setErPanelOpen(true);
  }, [canvasRef, queueSave]);

  /** The `+`/`-` pills: insert at the hovered line or drop the hovered track. */
  const changeGridFromHandle = useCallback(
    (gridId, axis, kind, delta, at, line = null) => {
      const api = apiRef.current;
      if (!api) return;
      try {
        const sceneNow = api.getSceneElements();
        if (kind === "class" || isClassGrid(sceneNow, gridId)) {
          // a class has one column of lines: + adds a field/method above the
          // hovered line, - drops the hovered one
          const spec = describeClass(sceneNow, gridId);
          if (!spec) return;
          if (delta > 0) {
            const section = line?.section === "methods" ? "methods" : "fields";
            const lines = spec[section] || [];
            addClassRow({ grid: gridId, section, index: line ? line.index - 1 : lines.length - 1 });
            return;
          }
          if (!line) return;
          const section = line.section === "methods" ? "methods" : "fields";
          const kept = removeClassRows(spec, [{ section, index: line.index }]);
          const result = updateClass(sceneNow, gridId, { fields: kept.fields, methods: kept.methods });
          if (!result) return;
          const selectedElementIds = {};
          for (const el of result.elements) {
            if (el.customData?.grid === gridId) selectedElementIds[el.id] = true;
          }
          api.updateScene({
            elements: result.elements,
            appState: { selectedElementIds },
            captureUpdate: "IMMEDIATELY",
          });
          setActiveClassRows([]);
          queueSave(api.getSceneElements(), api.getAppState(), api.getFiles());
          return;
        }
        const meta = describeGrid(sceneNow, gridId);
        if (!meta) return;
        if (delta > 0) growGrid(meta, axis, at);
        else shrinkGrid(meta, axis, at);
      } catch (error) {
        console.error("resize grid from handle failed", error);
      }
    },
    [addClassRow, describeGrid, growGrid, queueSave, shrinkGrid],
  );

  /* A click on one cell picks that cell instead of the whole grouped table, so
     the grid can later act on a single cell (split/merge) rather than on every
     element of the table. Inside the table's group Excalidraw keeps one member
     selectable; the next click outside the group leaves it again. */
  /**
   * Excalidraw touches the selection again while the same click finishes (a cell
   * that carries a text element makes it pick the whole group), so a pick is
   * asserted once more on the next frame unless the click opened a text editor.
   */
  const assertSelection = useCallback((selectedElementIds, selectedGroupIds = {}) => {
    const api = apiRef.current;
    if (!api) return;
    const wanted = Object.keys(selectedElementIds).sort().join(",");
    const wantedGroups = Object.keys(selectedGroupIds).sort().join(",");
    // late enough that Excalidraw's own pointerup state has settled, early enough
    // that a person sees only the pick they asked for; a focused textarea means a
    // double click opened the cell editor and must be left alone
    setTimeout(() => {
      const focus = document.activeElement;
      if (focus && focus.tagName === "TEXTAREA") return;
      const state = api.getAppState();
      const now = Object.keys(state.selectedElementIds || {}).sort().join(",");
      const nowGroups = Object.keys(state.selectedGroupIds || {}).sort().join(",");
      if (now === wanted && nowGroups === wantedGroups) return;
      api.updateScene({
        appState: { selectedElementIds, selectedGroupIds, editingGroupId: null },
        captureUpdate: "NEVER",
      });
    }, 60);
  }, []);

  const pickCell = useCallback((hit, options = {}) => {
    const api = apiRef.current;
    if (!api || !hit || hit.kind === "class") return;
    if (hit.mode === "grid") {
      // a press on a table line takes the whole table, so the panel edits it;
      // selecting the members as their group draws one box instead of per-cell ones
      const selectedElementIds = {};
      const selectedGroupIds = {};
      for (const el of api.getSceneElements()) {
        if (el.isDeleted || el.customData?.grid !== hit.grid) continue;
        selectedElementIds[el.id] = true;
        for (const groupId of el.groupIds || []) selectedGroupIds[groupId] = true;
      }
      api.updateScene({ appState: { selectedElementIds, selectedGroupIds, editingGroupId: null }, captureUpdate: "NEVER" });
      assertSelection(selectedElementIds, selectedGroupIds);
      return;
    }
    if (hit.mode !== "cell") return;
    const scene = api.getSceneElements();
    const cell = scene.find(
      (el) =>
        !el.isDeleted &&
        el.customData?.grid === hit.grid &&
        Number(el.customData?.r) === hit.row &&
        Number(el.customData?.c) === hit.col,
    );
    if (!cell) return;
    const selectedElementIds = {};
    if (options.additive) {
      // shift/meta-click builds a block to merge: keep the cells already picked
      // and toggle this one, so a second click takes it back out
      const now = api.getAppState().selectedElementIds || {};
      for (const el of scene) {
        if (el.isDeleted || !now[el.id] || !isGridCell(el)) continue;
        selectedElementIds[el.id] = true;
      }
    }
    if (selectedElementIds[cell.id]) delete selectedElementIds[cell.id];
    else selectedElementIds[cell.id] = true;
    api.updateScene({
      appState: {
        selectedElementIds,
        selectedGroupIds: {},
        // staying out of Excalidraw's group-edit mode keeps the cell a normal
        // selection: a click on empty canvas or Escape clears it again
        editingGroupId: null,
      },
      captureUpdate: "NEVER",
    });
    assertSelection(selectedElementIds);
  }, [assertSelection]);

  /** The picked cells as one list, straight off the live selection. */
  const pickedCells = useCallback(() => {
    const api = apiRef.current;
    if (!api) return [];
    const selected = api.getAppState().selectedElementIds || {};
    const out = [];
    for (const el of api.getSceneElements()) {
      if (el.isDeleted || !selected[el.id] || !isGridCell(el)) continue;
      const { rowSpan, colSpan } = cellSpan(el);
      out.push({
        id: el.id,
        grid: el.customData.grid,
        r: el.customData.r | 0,
        c: el.customData.c | 0,
        rowSpan,
        colSpan,
      });
    }
    return out;
  }, []);

  /** Merge the picked block into its top-left cell (that cell keeps the text). */
  const mergeSelectedCells = useCallback(() => {
    const api = apiRef.current;
    if (!api) return 0;
    const pick = pickedCells();
    if (pick.length < 2) throw new Error("คลิกเลือกอย่างน้อย 2 ช่องก่อน");
    const grid = pick[0].grid;
    if (!pick.every((cell) => cell.grid === grid)) throw new Error("รวมได้ทีละตาราง");
    const r0 = Math.min(...pick.map((cell) => cell.r));
    const r1 = Math.max(...pick.map((cell) => cell.r + cell.rowSpan - 1));
    const c0 = Math.min(...pick.map((cell) => cell.c));
    const c1 = Math.max(...pick.map((cell) => cell.c + cell.colSpan - 1));
    const before = api.getSceneElementsIncludingDeleted?.() ?? api.getSceneElements();
    const result = mergeGridRange(before, grid, { r0, c0, r1, c1 });
    if (!result.changed) throw new Error("รวมได้เฉพาะช่องที่อยู่ติดกันเป็นสี่เหลี่ยม");
    api.updateScene({
      elements: result.elements,
      appState: { selectedElementIds: { [result.cellId]: true }, selectedGroupIds: {}, editingGroupId: null },
      captureUpdate: "IMMEDIATELY",
    });
    const after = api.getSceneElements();
    setSelectedGrid(describeGrid(after, grid));
    // tombstones matter: the swallowed cells are only deleted, so the save has
    // to carry them or a reload (or the peer tab) would bring them back
    const saved = api.getSceneElementsIncludingDeleted?.() ?? after;
    queueSave(saved, api.getAppState(), api.getFiles());
    return result.changed;
  }, [describeGrid, pickedCells, queueSave]);

  /** Split the one picked merged cell back into its tracks. */
  const splitSelectedCell = useCallback(() => {
    const api = apiRef.current;
    if (!api) return 0;
    const pick = pickedCells();
    if (pick.length !== 1) throw new Error("เลือกช่องที่ถูกรวมไว้ช่องเดียว");
    // split from the scene *with* tombstones: the cells an earlier merge
    // swallowed are still there, and reviving them keeps their ids (and the
    // text they own) instead of minting a new generation on every split
    const input = api.getSceneElementsIncludingDeleted?.() ?? api.getSceneElements();
    const result = splitGridCell(input, pick[0].grid, pick[0].id);
    if (!result.changed) throw new Error("ช่องนี้ไม่ได้ถูกรวมไว้");
    api.updateScene({
      elements: result.elements,
      appState: { selectedElementIds: { [result.cellIds[0]]: true }, selectedGroupIds: {}, editingGroupId: null },
      captureUpdate: "IMMEDIATELY",
    });
    const after = api.getSceneElements();
    setSelectedGrid(describeGrid(after, pick[0].grid));
    const saved = api.getSceneElementsIncludingDeleted?.() ?? after;
    queueSave(saved, api.getAppState(), api.getFiles());
    return result.changed;
  }, [describeGrid, pickedCells, queueSave]);

  /** ER tool: link the two picked classes with one crowfoot arrow. */
  const connectPickedClasses = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    const [from, to] = classPicks;
    if (!from || !to) return;
    try {
      const result = connectGrids(api.getSceneElements(), from.grid, to.grid);
      api.updateScene({ elements: result.elements, captureUpdate: "IMMEDIATELY" });
      queueSave(api.getSceneElements(), api.getAppState(), api.getFiles());
    } catch (error) {
      console.error("connect classes failed", error);
    }
  }, [classPicks, queueSave]);

  /** Persist the scene after a waypoint drag (the drag itself is live). */
  const commitRelationRoute = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    queueSave(api.getSceneElements(), api.getAppState(), api.getFiles());
  }, [queueSave]);

  /** Change the cardinality heads of one selected relation arrow. */
  const setRelationPreset = useCallback(
    (arrowId, presetId) => {
      const api = apiRef.current;
      if (!api) return;
      const next = applyCardinalityToElements(api.getSceneElements(), arrowId, presetId);
      if (!next) return;
      api.updateScene({ elements: next, captureUpdate: "IMMEDIATELY" });
      queueSave(api.getSceneElements(), api.getAppState(), api.getFiles());
    },
    [queueSave],
  );

  /* Which cell did the user just click? The table panel uses it to aim the
     row/column size fields and the overlay highlights that row and column. */
  /* The +/- control is a scene element, so it travels with the class. Catching
     its pointerdown before Excalidraw selects the group keeps the click a
     toggle instead of a drag/selection. */
  useEffect(() => {
    if (phase !== "ready") return undefined;
    const host = canvasRef.current;
    if (!host) return undefined;
    const onDown = (event) => {
      const api = apiRef.current;
      if (!api || event.button !== 0) return;
      const state = api.getAppState();
      const zoom = state.zoom?.value || 1;
      const rect = host.getBoundingClientRect();
      const sceneX = (event.clientX - rect.left) / zoom - (state.scrollX || 0);
      const sceneY = (event.clientY - rect.top) / zoom - (state.scrollY || 0);
      const hit = api
        .getSceneElements()
        .find(
          (el) =>
            !el.isDeleted &&
            el.customData?.classToggle &&
            sceneX >= el.x &&
            sceneX <= el.x + el.width &&
            sceneY >= el.y &&
            sceneY <= el.y + el.height,
        );
      if (!hit) return;
      event.preventDefault();
      event.stopPropagation();
      const result = toggleClass(api.getSceneElements(), hit.customData.grid);
      if (!result) return;
      const selectedElementIds = {};
      for (const el of result.elements) {
        if (el.customData?.grid === hit.customData.grid) selectedElementIds[el.id] = true;
      }
      api.updateScene({
        elements: result.elements,
        appState: { selectedElementIds },
        captureUpdate: "IMMEDIATELY",
      });
      setActiveClassRows([]);
      queueSave(api.getSceneElements(), api.getAppState(), api.getFiles());
    };
    host.addEventListener("pointerdown", onDown, true);
    return () => host.removeEventListener("pointerdown", onDown, true);
  }, [phase, queueSave, scene]);

  /* Which ER fields/methods row was clicked? The row overlay uses this to
     highlight the band and show its +/− controls. */
  useEffect(() => {
    if (phase !== "ready") return undefined;
    const host = canvasRef.current;
    if (!host) return undefined;
    const onDown = (event) => {
      const api = apiRef.current;
      if (!api || event.button !== 0) return;
      if (
        event.target instanceof Element &&
        event.target.closest(".er-row-controls, .relation-panel, .panel, .Island, .App-toolbar")
      ) {
        return;
      }
      const state = api.getAppState();
      const zoom = state.zoom?.value || 1;
      const rect = host.getBoundingClientRect();
      const sceneX = (event.clientX - rect.left) / zoom - (state.scrollX || 0);
      const sceneY = (event.clientY - rect.top) / zoom - (state.scrollY || 0);
      const elements = api.getSceneElements();
      let grid = null;
      for (const el of elements) {
        if (!el.customData?.class || !el.customData?.frame || el.isDeleted) continue;
        if (
          sceneX >= el.x &&
          sceneX <= el.x + el.width &&
          sceneY >= el.y &&
          sceneY <= el.y + el.height
        ) {
          grid = el.customData.grid;
        }
      }
      if (!grid) {
        setActiveClassRows([]);
        return;
      }
      const row = classRowAt(elements, grid, sceneX, sceneY);
      if (!row) {
        setActiveClassRows([]);
        return;
      }
      const target = { grid: row.grid, section: row.section, index: row.index };
      const shift = event.shiftKey;
      setActiveClassRows((prev) => {
        if (!shift) return [target];
        if (!prev.length || prev[0].grid !== target.grid) return [target];
        const exists = prev.some(
          (item) =>
            item.section === target.section && item.index === target.index,
        );
        return exists
          ? prev.filter(
              (item) =>
                !(item.section === target.section && item.index === target.index),
            )
          : [...prev, target];
      });
    };
    host.addEventListener("pointerdown", onDown, true);
    return () => host.removeEventListener("pointerdown", onDown, true);
  }, [phase, scene]);

  /* ---------------------------------------------------------------- render */

  if (phase === "error") {
    return (
      <div className="fatal">
        <h1>เปิดกระดานไม่ได้</h1>
        <p>{fatal}</p>
        <a className="btn" href="/">
          ← กลับไปแกลเลอรี
        </a>
      </div>
    );
  }

  if (phase === "loading") {
    return <div className="fatal loading">กำลังโหลดกระดาน…</div>;
  }

  const others = peers.filter((p) => p.id !== meRef.current?.id);
  const peopleLabel = `${peers.length} คน`;
  const peopleTitle = others.length ? others.map((p) => p.name).join(", ") : "ยังไม่มีคนอื่นเข้ามาในกระดานนี้";
  const MAX_AVATARS = 4;
  const shownPeers = peers.slice(0, MAX_AVATARS);
  const extraPeers = Math.max(0, peers.length - shownPeers.length);
  const presenceLabel = `คนในกระดานนี้ ${peers.length} คน`;
  // The stack only says who is here. Whether the board is online is part of the
  // save pill now, so a lost connection leaves the corner to that one status.
  const presenceOpen = live === "open";

  const savedTime = saveState.at
    ? new Date(saveState.at).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" })
    : "";
  // One status for the whole board. The write state and the connection used to
  // be two indicators side by side, which read as a contradiction ("saved" next
  // to a red "offline"); they share this pill instead, in that order of weight:
  // a failed write wins (it is the only one you can act on), then a lost
  // connection, then the two transient states, then the quiet "saved".
  const status =
    saveState.kind === "error"
      ? "error"
      : live === "closed"
        ? "offline"
        : live === "connecting"
          ? "connecting"
          : saveState.kind === "saving"
            ? "saving"
            : "saved";
  const savedLine =
    saveState.kind === "error"
      ? "บันทึกไม่สำเร็จ กดเพื่อลองใหม่"
      : saveState.kind === "saving"
        ? "กำลังบันทึกการเปลี่ยนแปลง"
        : savedTime
          ? `บันทึกแล้วเมื่อ ${savedTime}`
          : "บันทึกแล้ว";
  const liveLine =
    live === "open"
      ? "เชื่อมต่อกับกระดานนี้อยู่"
      : live === "connecting"
        ? "กำลังเชื่อมต่อกับกระดานนี้"
        : "ขาดการเชื่อมต่อ การแก้ไขยังถูกเก็บไว้ และจะซิงก์ให้เมื่อกลับมา";
  // Whichever half the pill shows, the tooltip always carries both.
  const statusTitle = `${savedLine}\n${liveLine}`;
  const statusText =
    status === "error"
      ? "บันทึกไม่สำเร็จ"
      : status === "offline"
        ? "ออฟไลน์"
        : status === "connecting"
          ? "กำลังเชื่อมต่อ…"
          : status === "saving"
            ? "กำลังบันทึก…"
            : "บันทึกแล้ว";
  const statusLabel = status === "saved" ? `${savedLine}. ${liveLine}` : `${statusText}. ${savedLine}. ${liveLine}`;
  // The pill is a disabled control while there is nothing to click, and Chrome
  // drops the tooltip of a disabled control, so the wrapper carries the words.
  const viewOnlyBadge = (
    <span className="view-only" data-testid="view-only" role="status" title="คุณอยู่ในห้องนี้แบบดูอย่างเดียว — แก้ไขกระดานไม่ได้">
      <span className="view-only-dot" aria-hidden="true" />
      ดูอย่างเดียว
    </span>
  );
  const savePill = (
    <span className="save-status" title={statusTitle}>
      <button
        type="button"
        className={`save-pill ${status}`}
        data-testid="save-status"
        data-state={status}
        onClick={retrySave}
        // a status while nothing can be done; a real button again when a click retries
        role={status === "error" ? undefined : "status"}
        aria-live="polite"
        aria-label={statusLabel}
        disabled={status !== "error"}
      >
        <span className="save-dot" aria-hidden="true" />
        <span className="save-text">{statusText}</span>
        {savedTime && (status === "saved" || status === "offline") ? (
          <span className="save-time">{savedTime}</span>
        ) : null}
      </button>
    </span>
  );

  const themeButton = (
    <button
      type="button"
      className="theme-toggle"
      onClick={toggleTheme}
      aria-label={theme === "dark" ? "สลับเป็นโหมดสว่าง" : "สลับเป็นโหมดมืด"}
      aria-pressed={theme === "dark"}
      title={theme === "dark" ? "โหมดสว่าง" : "โหมดมืด"}
    >
      {theme === "dark" ? <IconSun /> : <IconMoon />}
    </button>
  );

  const authControls = auth?.authMode === "oidc" ? (
    me ? (
      <span className="auth-user" title={me.email || me.name || me.id}>
        <span className="auth-name">{me.name || me.id}</span>
        <form className="auth-logout" method="post" action="/auth/logout">
          <button type="submit" className="auth-btn">ออกจากระบบ</button>
        </form>
      </span>
    ) : (
      <a className="auth-btn" href={loginHref(auth.loginUrl)}>เข้าสู่ระบบ</a>
    )
  ) : null;

  const presenceNode = (
    <div
      className={`presence${presenceHost ? " docked" : ""}${presenceOpen ? "" : " idle"}`}
      ref={presenceRef}
      title={peopleTitle}
      aria-label={presenceLabel}
      aria-hidden={presenceOpen ? undefined : "true"}
    >
      {presenceOpen ? (
        <>
          <span className="presence-avatars">
            {shownPeers.map((peer) => (
              <span
                key={peer.id}
                className="presence-avatar"
                style={{ background: peer.color, color: avatarInk(peer.color) }}
                title={peer.name}
              >
                {avatarInitial(peer.name)}
              </span>
            ))}
            {extraPeers > 0 && (
              <span className="presence-avatar presence-more" title={peopleTitle}>
                +{extraPeers}
              </span>
            )}
          </span>
          <span className="presence-count">{peopleLabel}</span>
        </>
      ) : null}
    </div>
  );

  /* Table and lasso used to sit in the row as their own buttons. They are
     extras, not drawing tools, so they live behind one overflow button the way
     excalidraw.com keeps its own "More tools" menu. */
  const toolMenuItems = [
    {
      key: "laser",
      label: "เลเซอร์พอยต์",
      hint: "กดค้างแล้วลาก",
      icon: <IconLaser />,
      active: laserOn,
      onSelect: () => {
        const api = apiRef.current;
        if (!api) return;
        const on = api.getAppState().activeTool?.type === "laser";
        api.setActiveTool({ type: on ? "selection" : "laser" });
      },
    },
    {
      key: "table",
      label: "สร้างตาราง",
      hint: "ตาราง · UML",
      icon: <IconTable />,
      active: panelOpen,
      onSelect: () => {
        setErPanelOpen(false);
        setPanelOpen((value) => !value);
      },
    },
    {
      key: "er",
      label: "ER diagram",
      hint: "class · ความสัมพันธ์",
      icon: <IconEr />,
      active: erPanelOpen,
      onSelect: () => {
        setPanelOpen(false);
        setErPanelOpen((value) => !value);
      },
    },
    {
      key: "history",
      label: "ประวัติ",
      hint: "ดูย้อนหลัง · กู้คืน",
      icon: <IconClock />,
      active: historyOpen,
      onSelect: () => {
        if (historyOpen) setHistoryOpen(false);
        else openHistory();
      },
    },
    {
      key: "lasso",
      label: "เลือกแบบบ่วง",
      hint: "ลากเส้นรอบ",
      icon: <IconLasso />,
      active: lassoArmed,
      onSelect: () => setLassoArmed((value) => !value),
    },
    /* Excalidraw's own ⋮ is hidden on desktop (see style.css) so this menu is
       the row's only overflow; these rows are the same calls its dropdown made.
       On phones the native button stays and this group is left out of ☰. */
    {
      key: "image",
      group: EXCALIDRAW_GROUP,
      label: "แทรกรูปภาพ",
      hint: "9",
      icon: <IconImage />,
      onSelect: () => apiRef.current?.setActiveTool({ type: "image" }),
    },
    {
      key: "frame",
      group: EXCALIDRAW_GROUP,
      label: "กรอบ",
      hint: "F",
      icon: <IconFrame />,
      onSelect: () => apiRef.current?.setActiveTool({ type: "frame" }),
    },
    {
      key: "embeddable",
      group: EXCALIDRAW_GROUP,
      label: "ฝังเว็บ",
      icon: <IconEmbed />,
      onSelect: () => apiRef.current?.setActiveTool({ type: "embeddable" }),
    },
    {
      key: "autoshape",
      group: EXCALIDRAW_GROUP,
      label: "วาดเป็นรูปร่าง",
      hint: "⇧X",
      icon: <IconAutoShape />,
      onSelect: () => apiRef.current?.setActiveTool({ type: "autoshape" }),
    },
    {
      key: "bucketfill",
      group: EXCALIDRAW_GROUP,
      label: "เทสี",
      hint: "B",
      icon: <IconFill />,
      onSelect: () => apiRef.current?.setActiveTool({ type: "bucketfill" }),
    },
    {
      key: "mermaid",
      group: EXCALIDRAW_GROUP,
      label: "Mermaid เป็น Excalidraw",
      icon: <IconMermaid />,
      /* 0.18's imperative API has no setOpenDialog, so this opens the same
         dialog Excalidraw's own row does by setting the appState field behind
         it; SAVE_APP_STATE does not carry openDialog, so nothing is stored. */
      onSelect: () =>
        apiRef.current?.updateScene({
          appState: { openDialog: { name: "ttd", tab: "mermaid" } },
        }),
    },
  ];

  return (
    <div className={`shell${panelOpen ? " panel-open" : ""}`}>
      {presenceHost ? (
        createPortal(
          <span className="top-actions docked">
            {canWrite ? savePill : viewOnlyBadge}
            {themeButton}
            {authControls}
            {presenceNode}
          </span>,
          presenceHost,
        )
      ) : (
        <span className="top-actions">
          {canWrite ? savePill : viewOnlyBadge}
          {themeButton}
          {authControls}
          {presenceNode}
        </span>
      )}
      <ToolMenu
        host={tableSlot}
        open={toolsMenuOpen}
        onOpenChange={setToolsMenuOpen}
        items={toolMenuItems}
      />
      <LassoTool
        apiRef={apiRef}
        canvasRef={canvasRef}
        armed={lassoArmed}
        onArmedChange={setLassoArmed}
        showButton={false}
      />
      <a
        className="back-fab"
        data-testid="back-to-catalog"
        href={roomId ? `/?room=${encodeURIComponent(roomId)}` : "/"}
        aria-label={room ? `กลับไปหน้ารวมกระดาน ห้อง ${room.name}` : "กลับไปหน้ารวมกระดาน"}
        title={room ? `กลับไปห้อง ${room.name}` : "กลับไปหน้ารวมกระดาน"}
      >
        <IconBack />
      </a>

      <div className="canvas" ref={canvasRef}>
        <ErrorBoundary boardId={boardId}>
          <Excalidraw
            langCode={LANG_CODE}
            theme={theme}
            viewModeEnabled={!canWrite}
            initialData={{
              elements: scene.elements || [],
              /* Excalidraw keeps its minimap off until someone asks for it; the
                 board has always had one, so it starts on and the footer toggle
                 (button-minimap) turns it off for good. */
              appState: { minimapEnabled: true, ...(scene.appState || {}), theme },
              files: scene.files || {},
              scrollToContent: true,
            }}
            onChange={onChange}
            onThemeChange={chooseTheme}
            onPointerUpdate={sendLaserPointer}
            onExcalidrawAPI={(api) => {
              apiRef.current = api;
              window.__boardsApi = api; // handy for the e2e harness
            }}
          >
            {/* Excalidraw's ☰ menu is the only entry point that fits a phone: the
                ⋮ row hides at 560px, this one exists at every width. Passing a
                MainMenu replaces the built-in one, so its default items are
                listed here in the same order to keep the menu as it was. */}
            <MainMenu>
              {/* where this board lives: the back button's tooltip says the same
                  thing, but the menu is where a phone can read it without a hover */}
              {room ? (
                <MainMenu.ItemCustom>
                  <span className="room-line" data-testid="main-menu-room" title={`กระดานนี้อยู่ในห้อง ${room.name}`}>
                    <i className="room-dot" style={{ background: ROOM_HEX[room.color] || ROOM_HEX.violet }} />
                    <span className="room-line-name">{room.name}</span>
                  </span>
                </MainMenu.ItemCustom>
              ) : null}
              <MainMenu.DefaultItems.LoadScene />
              <MainMenu.DefaultItems.SaveToActiveFile />
              <MainMenu.DefaultItems.Export />
              <MainMenu.DefaultItems.SaveAsImage />
              <MainMenu.DefaultItems.SearchMenu />
              <MainMenu.DefaultItems.Help />
              <MainMenu.DefaultItems.ClearCanvas />
              <MainMenu.Separator />
              <MainMenu.Item icon={<IconClock />} data-testid="main-menu-history" onSelect={openHistory}>
                ประวัติ
              </MainMenu.Item>
              <MainMenu.Separator />
              {/* The phone row is Excalidraw's own bottom dock and it is full at
                  393 px, so the extra tools move in here instead of the ⋮ row;
                  on the desktop they stay in the row and this group is absent. */}
              {phone ? (
                <MainMenu.Group title="เครื่องมือเพิ่มเติม">
                  {toolMenuItems
                    .filter((item) => item.key !== "history" && item.group !== EXCALIDRAW_GROUP)
                    .map((item) => (
                      <MainMenu.Item
                        key={item.key}
                        icon={item.icon}
                        data-testid={`main-menu-${item.key}`}
                        onSelect={item.onSelect}
                      >
                        {item.label}
                      </MainMenu.Item>
                    ))}
                </MainMenu.Group>
              ) : null}
              <MainMenu.Separator />
              <MainMenu.Group title="Excalidraw links">
                <MainMenu.DefaultItems.Socials />
              </MainMenu.Group>
              <MainMenu.Separator />
              <MainMenu.DefaultItems.ToggleTheme />
              <MainMenu.DefaultItems.ChangeCanvasBackground />
            </MainMenu>
          </Excalidraw>
        </ErrorBoundary>
        <GridAddControl
          apiRef={apiRef}
          canvasRef={canvasRef}
          onChange={changeGridFromHandle}
          onPick={pickCell}
        />
        <GridResizeControl
          apiRef={apiRef}
          canvasRef={canvasRef}
          onPreview={previewGridResize}
          onCommit={commitGridResize}
        />
        <ErRowControls
          apiRef={apiRef}
          canvasRef={canvasRef}
          activeRows={activeClassRows}
          onAdd={addClassRow}
          onDelete={deleteClassRows}
        />
        <RelationPanel
          apiRef={apiRef}
          canvasRef={canvasRef}
          selected={selectedRelation}
          onApply={setRelationPreset}
        />
        <RelationWaypoints
          apiRef={apiRef}
          canvasRef={canvasRef}
          selected={selectedRelation}
          onCommit={commitRelationRoute}
        />
      </div>

      <TableBuilder
        open={panelOpen}
        onClose={() => setPanelOpen(false)}
        onInsert={insertTable}
        selected={selectedGrid}
        cells={cellSel}
        onMerge={mergeSelectedCells}
        onSplit={splitSelectedCell}
        onUpdate={(spec) => applyGrid(selectedGrid, spec)}
      />

      <ErBuilder
        open={erPanelOpen}
        onClose={() => setErPanelOpen(false)}
        selected={selectedClass}
        picks={classPicks}
        onInsert={insertErClass}
        onConnect={connectPickedClasses}
        onUpdate={(spec) => applyClass(selectedClass, spec)}
      />

      <HistoryPanel
        open={historyOpen}
        boardId={boardId}
        onClose={() => setHistoryOpen(false)}
        onRestore={applyRestored}
        onRestoreStart={beginRestore}
        onRestoreFailed={restoreFailed}
      />

      {toast ? (
        <div className="toast" role="status" aria-live="polite">
          {toast.text}
        </div>
      ) : null}
    </div>
  );
}
