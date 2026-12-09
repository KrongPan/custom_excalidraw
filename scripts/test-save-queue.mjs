#!/usr/bin/env node
/**
 * scripts/test-save-queue.mjs — the save queue's bookkeeping (app/src/saveQueue.js).
 *
 * The editor keeps one save "book" per open board: what is pending, what is on
 * the wire waiting for an ack, and what the server already stored. These checks
 * pin the rules a review found broken:
 *
 *   ack          an ack settles exactly the save it names; an edit queued while
 *                that save was in flight is still owed and keeps the pill honest
 *   old server   an ack without a saveId settles the oldest send
 *   failure      a failed save stays pending so the retry can resend it
 *   restore      a failed history restore hands back the save it made the
 *                editor drop, and lifts the "nothing to save" state afterwards
 *
 *   node scripts/test-save-queue.mjs
 *
 * Uses only Node built-ins: the module is plain ESM with no browser imports.
 */

import assert from "node:assert/strict";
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
} from "../app/src/saveQueue.js";

let passed = 0;
const failures = [];

function step(name, fn) {
  try {
    fn();
    passed += 1;
    process.stdout.write(`  ✓ ${name}\n`);
  } catch (error) {
    failures.push({ name, error });
    process.stdout.write(`  ✗ ${name}\n    ${error?.message || error}\n`);
  }
}

process.stdout.write("\nacknowledgements\n");

step("an ack settles only the save it names", () => {
  const book = createSaveBook("disk");
  const id = markSaveSent(book, "A");
  book.pending = "B"; // the edit made while A was in flight
  const result = ackSave(book, id);
  assert.equal(result.settled, true);
  assert.equal(result.acked, "A");
  assert.equal(book.lastSaved, "A");
  assert.equal(book.pending, "B", "the newer edit must stay pending");
  assert.equal(result.stillSaving, true);
});

step("the pending edit survives with its ack still to come", () => {
  const book = createSaveBook("disk");
  const first = markSaveSent(book, "A");
  book.pending = "B";
  ackSave(book, first);
  const second = markSaveSent(book, "B");
  const result = ackSave(book, second);
  assert.equal(book.lastSaved, "B");
  assert.equal(book.pending, null);
  assert.equal(result.stillSaving, false);
});

step("a stale or duplicated saveId settles nothing", () => {
  const book = createSaveBook("disk");
  const id = markSaveSent(book, "A");
  ackSave(book, id);
  const again = ackSave(book, id);
  assert.equal(again.settled, false);
  assert.equal(book.lastSaved, "A");
});

step("an ack with no saveId settles the oldest send (old server)", () => {
  const book = createSaveBook("disk");
  markSaveSent(book, "A");
  const second = markSaveSent(book, "B");
  book.pending = "B";
  const result = ackSave(book, null);
  assert.equal(result.settled, true);
  assert.equal(result.acked, "A");
  assert.equal(book.lastSaved, "A");
  assert.equal(book.inFlight.has(second), true, "the newer save is still on the wire");
  assert.equal(book.pending, "B");
});

step("a body already on the wire is recognised as in flight", () => {
  const book = createSaveBook("disk");
  markSaveSent(book, "A");
  assert.equal(isSaveInFlight(book, "A"), true);
  assert.equal(isSaveInFlight(book, "B"), false);
});

process.stdout.write("\nfailures\n");

step("a failed save stays pending so it can be resent", () => {
  const book = createSaveBook("disk");
  const id = markSaveSent(book, "A");
  const result = failSave(book, id);
  assert.equal(result.settled, true);
  assert.equal(book.pending, "A");
  assert.equal(book.inFlight.size, 0);
  assert.equal(book.lastSent, null);
  assert.equal(isSaving(book), true);
});

step("a failed save is no longer in flight", () => {
  const book = createSaveBook("disk");
  const id = markSaveSent(book, "A");
  failSave(book, id);
  assert.equal(isSaveInFlight(book, "A"), false);
  const late = ackSave(book, id);
  assert.equal(late.settled, false, "a late ack cannot settle a failed save");
  assert.equal(book.pending, "A");
});

step("the stuck-saving watchdog sees a quiet book", () => {
  const book = createSaveBook("disk");
  const id = markSaveSent(book, "A");
  ackSave(book, id);
  assert.equal(isSaving(book), false, "no pending and no in-flight means quiet");
});

process.stdout.write("\nhistory restore\n");

step("a failed restore resumes the save its guard dropped", () => {
  const book = createSaveBook("disk");
  book.pending = "A";
  const snapshot = snapshotForRestore(book);
  book.pending = null; // the staleness guard dropped it
  const result = restoreAfterFailure(book, snapshot);
  assert.equal(result.resumed, true);
  assert.equal(book.pending, "A");
  assert.equal(book.lastSaved, "disk");
  assert.equal(book.lastSent, null, "the resumed save has to be sent again");
  assert.equal(result.stillSaving, true);
});

step("a failed restore keeps a save that was never dropped", () => {
  const book = createSaveBook("disk");
  book.pending = "A";
  const snapshot = snapshotForRestore(book);
  const result = restoreAfterFailure(book, snapshot);
  assert.equal(result.resumed, false);
  assert.equal(book.pending, "A");
  assert.equal(result.stillSaving, true);
});

step("a restore that installed a board leaves nothing owed", () => {
  const book = createSaveBook("disk");
  book.pending = "A";
  markSaveSent(book, "A");
  resetSaveBook(book, "restored");
  assert.equal(book.pending, null);
  assert.equal(book.lastSaved, "restored");
  assert.equal(book.inFlight.size, 0);
  assert.equal(isSaving(book), false);
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log("\nFailures:");
  for (const item of failures) console.log(`- ${item.name}: ${item.error?.message || item.error}`);
  process.exit(1);
}
