/* What Excalidraw is in the middle of right now.

   0.18 dropped `draggingElement` and `editingElement`. The live gesture shows
   up in the narrow fields instead: a group drag sets
   `selectedElementsAreBeingDragged`, the resize/rotate handles set
   `resizingElement` / `isResizing` / `isRotating`, a marquee or a fresh shape
   sets `selectionElement` / `newElement`, an open text editor sets
   `editingTextElement`, and point editing of a line keeps `isEditing` on the
   selected LinearElementEditor (that editor exists for every *selected* line,
   so `isEditing` is the part that means "open").

   A scene that came from the other side of the socket, or a repair pass over a
   table, must stay out of all of them: applying it would move the shape the
   user is holding. */

export function sceneIsBusy(appState) {
  if (!appState) return false;
  const linear = appState.selectedLinearElement;
  return Boolean(
    appState.selectedElementsAreBeingDragged ||
      appState.resizingElement ||
      appState.selectionElement ||
      appState.newElement ||
      appState.multiElement ||
      appState.isResizing ||
      appState.isRotating ||
      appState.editingTextElement ||
      (linear && (linear.isEditing || linear.isDragging)),
  );
}
