/**
 * The save queue's bookkeeping, kept out of App.jsx so it can be tested without
 * a browser (scripts/test-save-queue.mjs).
 *
 * A save is not "done" because some ack arrived: the socket echoes the saveId of
 * the message it acknowledges, and only that message is settled. Anything the
 * editor queued while that message was in flight stays pending, so an ack for an
 * older body can never make the pill claim a newer edit was saved.
 *
 * Bodies are opaque strings here: the editor passes the serialized payload it
 * already keeps in `pending`, so none of this needs to understand a scene.
 */

/** A book starts like a freshly loaded board: on disk, nothing owed. */
export function createSaveBook(saved = null) {
  return {
    pending: null, // newest body the editor wants written, acked or not
    lastSaved: saved, // newest body known to be on the server
    lastSent: null, // newest body handed to the socket, for duplicate checks
    inFlight: new Map(), // saveId -> body, in send order
    nextId: 1,
  };
}

/** The body in `pending` (or an identical edit) has already left this tab. */
export function isSaveInFlight(book, body) {
  if (book.lastSent === body) return true;
  for (const sent of book.inFlight.values()) if (sent === body) return true;
  return false;
}

/** Hand a body to the socket and return the id its ack will carry. */
export function markSaveSent(book, body) {
  const saveId = book.nextId;
  book.nextId += 1;
  book.inFlight.set(saveId, body);
  book.lastSent = body;
  return saveId;
}

const newestInFlight = (book) => {
  let newest = null;
  for (const body of book.inFlight.values()) newest = body;
  return newest || null;
};

/** Whether a save is still owed to the server (pending, in flight, or both). */
export function isSaving(book) {
  return book.pending !== null || book.inFlight.size > 0;
}

/**
 * Settle one ack. `saveId` is what the server echoed; an old server sends none,
 * in which case the oldest send is settled (there is nothing better to match
 * on). A stale or duplicated id settles nothing at all, so a late ack from
 * before a restore cannot overwrite the state that restore installed.
 */
export function ackSave(book, saveId) {
  const { acked, settled } = takeInFlight(book, saveId);
  if (!settled) {
    return { settled: false, acked: null, pending: book.pending, stillSaving: isSaving(book) };
  }
  book.lastSaved = acked;
  if (book.pending === acked) book.pending = null;
  book.lastSent = newestInFlight(book);
  return { settled: true, acked, pending: book.pending, stillSaving: isSaving(book) };
}

/**
 * Settle a failed write. The body stays in `pending` so the retry (or the next
 * edit) sends it again; the in-flight entry goes away so a late ack for it
 * cannot settle a save that failed.
 */
export function failSave(book, saveId) {
  const { acked, settled } = takeInFlight(book, saveId);
  if (!settled) {
    return { settled: false, acked: null, pending: book.pending, stillSaving: isSaving(book) };
  }
  book.lastSent = newestInFlight(book);
  // nothing newer is queued, so the failed body is what still has to be written
  if (book.pending === null) book.pending = acked;
  return { settled: true, acked, pending: book.pending, stillSaving: isSaving(book) };
}

function takeInFlight(book, saveId) {
  if (Number.isSafeInteger(saveId) && book.inFlight.has(saveId)) {
    const body = book.inFlight.get(saveId);
    book.inFlight.delete(saveId);
    return { acked: body, settled: true };
  }
  if (saveId == null && book.inFlight.size > 0) {
    const [oldestId, body] = book.inFlight.entries().next().value;
    book.inFlight.delete(oldestId);
    return { acked: body, settled: true };
  }
  return { acked: null, settled: false };
}

/** Everything was replaced by an authoritative scene (load, restore, delete). */
export function resetSaveBook(book, saved = null) {
  book.pending = null;
  book.lastSaved = saved;
  book.lastSent = null;
  book.inFlight.clear();
}

/** The owed save at the moment a history restore is about to replace the board. */
export function snapshotForRestore(book) {
  return { pending: book.pending, lastSaved: book.lastSaved };
}

/**
 * The restore failed, so the board on disk is still the old one: whatever the
 * restore's staleness guard made the editor drop is owed again. Return whether
 * a save must be re-armed; the caller flushes it.
 */
export function restoreAfterFailure(book, snapshot) {
  const dropped = Boolean(snapshot && snapshot.pending) && book.pending === null;
  if (dropped) {
    book.pending = snapshot.pending;
    book.lastSaved = snapshot.lastSaved;
    // it is not in flight any more: the caller has to send it again
    book.lastSent = null;
  }
  return { resumed: dropped, pending: book.pending, stillSaving: isSaving(book) };
}
