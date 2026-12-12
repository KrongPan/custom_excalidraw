-- Every board always has a status: tighten "Board"."statusId" from TEXT (nullable)
-- to TEXT NOT NULL, keeping the foreign key but now RESTRICTing the delete.
--
-- Prisma cannot alter a column in place on SQLite, so this is the table-rebuild
-- pattern. RESTRICT is the load-bearing half: a status that still holds boards
-- cannot be deleted, so the API has to move those boards to the status the owner
-- picked first — which is what makes "deleting a status moves its boards" true
-- even if two requests race. Until now the key was SET NULL and the store
-- cleared the column behind the API's back.
--
-- The earlier migration (20261212130000_room_status) already creates the board
-- table with the final shape and backfills InProgress, so on a fresh database
-- this one finds every row filled and rebuilds to the same shape. On a database
-- that ran the earlier version while statusId was still nullable, it is the
-- migration that makes the rule true.

-- Any board still without a status takes its own room's InProgress (the room
-- default), exactly what the migration that created the statuses does.
UPDATE "Board"
SET "statusId" = 'sts_' || substr("roomId", 6, 8) || '_in_progress'
WHERE "statusId" IS NULL;

PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;

CREATE TABLE "new_Board" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "roomId" TEXT NOT NULL,
    "title" TEXT,
    "subtitle" TEXT,
    "tags" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "createdById" TEXT,
    "createdByName" TEXT,
    "updatedById" TEXT,
    "updatedByName" TEXT,
    "updatedBySoft" BOOLEAN NOT NULL DEFAULT false,
    "type" TEXT NOT NULL DEFAULT 'excalidraw',
    "drawdbVersion" INTEGER NOT NULL DEFAULT 0,
    "deletedAt" DATETIME,
    "statusId" TEXT NOT NULL,
    CONSTRAINT "Board_statusId_fkey" FOREIGN KEY ("statusId") REFERENCES "Status" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_Board" ("createdAt", "createdById", "createdByName", "deletedAt", "drawdbVersion", "id", "roomId", "statusId", "subtitle", "tags", "title", "type", "updatedAt", "updatedById", "updatedByName", "updatedBySoft")
SELECT "createdAt", "createdById", "createdByName", "deletedAt", "drawdbVersion", "id", "roomId", "statusId", "subtitle", "tags", "title", "type", "updatedAt", "updatedById", "updatedByName", "updatedBySoft" FROM "Board";
DROP TABLE "Board";
ALTER TABLE "new_Board" RENAME TO "Board";
CREATE INDEX "Board_roomId_idx" ON "Board"("roomId");
CREATE INDEX "Board_statusId_idx" ON "Board"("statusId");

PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
