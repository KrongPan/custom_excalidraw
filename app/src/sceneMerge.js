/**
 * Element-wise scene merging, shared by the editor and the server.
 *
 * Excalidraw has no merge algorithm of its own: a save is a whole scene, and
 * two tabs editing different shapes at the same time would otherwise replace
 * each other's work. Every element carries a `version` that grows on each edit
 * and a `versionNonce` that breaks ties, so the newer copy of one element can
 * be kept independently of every other element. A deletion is an element with
 * `isDeleted: true`, not a missing one: dropping ids because an incoming scene
 * lacks them is exactly how a stale save erases newer work.
 */

export const VOLATILE_KEYS = ["version", "versionNonce", "updated"];

/** The same element without the fields Excalidraw bumps on every rewrite. */
export function stableElement(element) {
  if (!element || typeof element !== "object") return "";
  const copy = { ...element };
  for (const key of VOLATILE_KEYS) delete copy[key];
  try {
    return JSON.stringify(copy);
  } catch {
    return String(element.id);
  }
}

/**
 * Is `a` a newer revision of the same element than `b`?
 *
 * Version wins, then the unsigned nonce. Boards written before versions were
 * recorded (and hand-made test scenes) carry neither: for those, different
 * content means the incoming copy is the edit, because there is no revision
 * number to compare. Real Excalidraw elements always take the first branch.
 */
export function fresher(a, b) {
  const av = Number(a?.version) || 0;
  const bv = Number(b?.version) || 0;
  if (av !== bv) return av > bv;
  const an = (Number(a?.versionNonce) || 0) >>> 0;
  const bn = (Number(b?.versionNonce) || 0) >>> 0;
  if (an !== bn) return an > bn;
  return stableElement(a) !== stableElement(b);
}

/**
 * Merge two versions of the same board, element by element.
 *
 * Returns the merged list, whether the incoming scene changed anything, and
 * whether the local side holds ids the sender lacks. The local order is kept
 * as the drawing order: reordering on every remote update made both sides look
 * different from each other and they would bounce the same scene forever.
 */
export function mergeElements(local, remote) {
  const mine = Array.isArray(local) ? local : [];
  const theirs = Array.isArray(remote) ? remote : [];
  const byId = new Map(mine.map((el) => [el.id, el]));
  const remoteIds = new Set(theirs.map((el) => el.id));
  let changed = false;

  for (const el of theirs) {
    if (!el || typeof el.id !== "string") continue;
    const current = byId.get(el.id);
    if (!current || fresher(el, current)) {
      byId.set(el.id, el);
      changed = true;
    }
  }

  // do we hold anything the sender does not? then our copy has to be published,
  // otherwise the next reload loses it
  const extraElements = mine.filter((el) => !remoteIds.has(el.id));
  const extra = extraElements.length > 0;
  if (!changed) return { elements: mine, changed: false, extra, extraElements };

  const merged = mine.map((el) => byId.get(el.id));
  const placed = new Set(merged.map((el) => el.id));
  for (const el of theirs) {
    if (!placed.has(el.id)) {
      placed.add(el.id);
      merged.push(byId.get(el.id));
    }
  }
  return { elements: merged, changed: true, extra, extraElements };
}

/**
 * Merge whole scenes. App state comes from the incoming scene, except the
 * board's theme: a peer's save carries that peer's UI preference, so an update
 * that also changes elements must not repaint the board. A theme-only save (the
 * toggle) has no element changes and is allowed through.
 */
export function mergeScene(current, incoming) {
  const base = current && typeof current === "object" ? current : {};
  const next = incoming && typeof incoming === "object" ? incoming : {};
  const nextElements = Array.isArray(next.elements) ? next.elements : [];
  // pre-version clients (and tests) send a full scene with no element versions:
  // there is no way to order those elements, so keep the old replace contract.
  // A versioned scene always merges, which is what protects live boards.
  const legacy = nextElements.length > 0 && !nextElements.some((el) => Number.isFinite(el.version));
  const merged = legacy
    ? { elements: nextElements, changed: true, extra: false, extraElements: [] }
    : mergeElements(base.elements, nextElements);
  const elementsChanged = merged.changed || merged.extra;
  // the sender's appState is the board's appState: spreading the local one in
  // first would leak this server's defaults into every scene and make an
  // otherwise unchanged save look different on disk
  const appState = { ...(next.appState || {}) };
  const baseTheme = base.appState?.theme;
  if (elementsChanged && (baseTheme === "light" || baseTheme === "dark")) {
    appState.theme = baseTheme;
  } else if (appState.theme !== "light" && appState.theme !== "dark" && baseTheme) {
    appState.theme = baseTheme;
  }
  const files = { ...(base.files || {}), ...(next.files || {}) };
  return {
    scene: { ...base, ...next, elements: merged.elements, appState, files },
    changed: elementsChanged,
    extra: merged.extra,
    extraElements: merged.extraElements,
  };
}
