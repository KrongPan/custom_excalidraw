-- CreateTable
CREATE TABLE "Status" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "roomId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL,
    "order" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- hand-written: (a0) the three statuses every existing room starts with. The ids derive from the
-- room id so the server's room-creation seeding and this migration agree. InProgress is the room's
-- default, so it exists in every room this migration can see a board in.
INSERT INTO "Status" ("id", "roomId", "name", "color", "order", "createdAt", "updatedAt")
SELECT 'sts_' || substr("r"."id", 6, 8) || '_todo', "r"."id", 'ToDo', 'slate', 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Room" AS "r"
WHERE NOT EXISTS (SELECT 1 FROM "Status" AS "s" WHERE "s"."roomId" = "r"."id");

INSERT INTO "Status" ("id", "roomId", "name", "color", "order", "createdAt", "updatedAt")
SELECT 'sts_' || substr("r"."id", 6, 8) || '_in_progress', "r"."id", 'InProgress', 'amber', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Room" AS "r"
WHERE NOT EXISTS (SELECT 1 FROM "Status" AS "s" WHERE "s"."id" = 'sts_' || substr("r"."id", 6, 8) || '_in_progress');

INSERT INTO "Status" ("id", "roomId", "name", "color", "order", "createdAt", "updatedAt")
SELECT 'sts_' || substr("r"."id", 6, 8) || '_done', "r"."id", 'Done', 'teal', 2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Room" AS "r"
WHERE NOT EXISTS (SELECT 1 FROM "Status" AS "s" WHERE "s"."id" = 'sts_' || substr("r"."id", 6, 8) || '_done');

-- hand-written: (a3) "Board"."statusId" arrives with this migration, but (a2) and the backfills run
-- before the table rebuild that installs it, so the column is added here first: nullable, and a
-- board that came from a group brings its old status id (status_xxxxxxxx) for (a2) to re-key.
ALTER TABLE "Board" ADD COLUMN "statusId" TEXT;

-- hand-written: (a1) a board whose room is missing from the database still needs a room to hold
-- its status, so it is filed into the open default room first, exactly as the server's roomless
-- board migration would file it; when there is no such room, the board does not exist either.
INSERT OR IGNORE INTO "Room" ("id", "name", "color", "everyone", "createdAt", "updatedAt")
SELECT 'room_' || lower(hex(randomblob(4))), 'Boards', 'violet', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
WHERE EXISTS (SELECT 1 FROM "Board" AS "b" WHERE NOT EXISTS (SELECT 1 FROM "Room" AS "r" WHERE "r"."id" = "b"."roomId"))
  AND NOT EXISTS (SELECT 1 FROM "Room" AS "r" WHERE "r"."everyone" = 1);

UPDATE "Board"
SET "roomId" = COALESCE("roomId", (SELECT "r"."id" FROM "Room" AS "r" WHERE "r"."everyone" = 1 ORDER BY "r"."createdAt", "r"."id" LIMIT 1))
WHERE NOT EXISTS (SELECT 1 FROM "Room" AS "r" WHERE "r"."id" = "Board"."roomId");

DELETE FROM "Board" WHERE "roomId" IS NULL;

INSERT INTO "Status" ("id", "roomId", "name", "color", "order", "createdAt", "updatedAt")
SELECT 'sts_' || substr("r"."id", 6, 8) || '_in_progress', "r"."id", 'InProgress', 'amber', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Room" AS "r"
WHERE NOT EXISTS (SELECT 1 FROM "Status" AS "s" WHERE "s"."id" = 'sts_' || substr("r"."id", 6, 8) || '_in_progress');

-- hand-written: (a2) re-key the statuses of a room whose id is not shaped room_XXXXXXXX (the
-- default room used to be a bare hex id), so a board and its status share the same suffix.
INSERT INTO "Status" ("id", "roomId", "name", "color", "order", "createdAt", "updatedAt")
SELECT 'sts_' || substr("r"."id", 6, 8) || '_' || substr("s"."id", 18), "r"."id", "s"."name", "s"."color", "s"."order", "s"."createdAt", "s"."updatedAt"
FROM "Room" AS "r" JOIN "Status" AS "s" ON "s"."roomId" = "r"."id"
WHERE substr("r"."id", 1, 5) <> 'room_'
  AND NOT EXISTS (SELECT 1 FROM "Status" AS "t" WHERE "t"."id" = 'sts_' || substr("r"."id", 6, 8) || '_' || substr("s"."id", 18));

UPDATE "Board"
SET "statusId" = 'sts_' || substr("Board"."roomId", 6, 8) || '_' || substr("Board"."statusId", 18)
WHERE EXISTS (SELECT 1 FROM "Room" AS "r" WHERE "r"."id" = "Board"."roomId" AND substr("r"."id", 1, 5) <> 'room_');

DELETE FROM "Status"
WHERE EXISTS (SELECT 1 FROM "Room" AS "r" WHERE "r"."id" = "Status"."roomId" AND substr("r"."id", 1, 5) <> 'room_');

-- hand-written: (b) carry each board's old default tag over to the matching status. A board with
-- several defaults takes the most advanced one: Done beats InProgress beats ToDo. Every other
-- board, including the ones that lived in a dropped group, starts at its room's InProgress.
-- a re-keyed status' old id is gone (it was deleted in (a2)), so the pointer is cleared here and
-- the tag pass below files the board by its old default, exactly like a board with no status
UPDATE "Board"
SET "statusId" = NULL
WHERE "statusId" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "Status" AS "s" WHERE "s"."id" = "Board"."statusId");

UPDATE "Board"
SET "statusId" = 'sts_' || substr("Board"."roomId", 6, 8) || '_done'
WHERE EXISTS (
    SELECT 1 FROM "BoardTag"
    WHERE "BoardTag"."boardId" = "Board"."id"
      AND "BoardTag"."tagId" = 'tag_' || substr("Board"."roomId", 6, 8) || '_done'
);

UPDATE "Board"
SET "statusId" = 'sts_' || substr("Board"."roomId", 6, 8) || '_in_progress'
WHERE "statusId" IS NULL AND EXISTS (
    SELECT 1 FROM "BoardTag"
    WHERE "BoardTag"."boardId" = "Board"."id"
      AND "BoardTag"."tagId" = 'tag_' || substr("Board"."roomId", 6, 8) || '_in_progress'
);

UPDATE "Board"
SET "statusId" = 'sts_' || substr("Board"."roomId", 6, 8) || '_todo'
WHERE "statusId" IS NULL AND EXISTS (
    SELECT 1 FROM "BoardTag"
    WHERE "BoardTag"."boardId" = "Board"."id"
      AND "BoardTag"."tagId" = 'tag_' || substr("Board"."roomId", 6, 8) || '_todo'
);

UPDATE "Board"
SET "statusId" = 'sts_' || substr("Board"."roomId", 6, 8) || '_in_progress'
WHERE "statusId" IS NULL;

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Board" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "title" TEXT,
    "subtitle" TEXT,
    "tags" JSONB,
    "roomId" TEXT,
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
INSERT INTO "new_Board" ("createdAt", "createdById", "createdByName", "deletedAt", "drawdbVersion", "id", "roomId", "statusId", "subtitle", "tags", "title", "type", "updatedAt", "updatedById", "updatedByName", "updatedBySoft") SELECT "createdAt", "createdById", "createdByName", "deletedAt", "drawdbVersion", "id", "roomId", "statusId", "subtitle", "tags", "title", "type", "updatedAt", "updatedById", "updatedByName", "updatedBySoft" FROM "Board";
DROP TABLE "Board";
ALTER TABLE "new_Board" RENAME TO "Board";
CREATE INDEX "Board_roomId_idx" ON "Board"("roomId");
CREATE INDEX "Board_statusId_idx" ON "Board"("statusId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "Status_roomId_order_idx" ON "Status"("roomId", "order");

-- hand-written: (d) groups are gone. Boards that were in a group keep their room and simply have
-- no group; group-to-tag inheritance goes with them.
DROP INDEX IF EXISTS "BoardCategory_categoryId_idx";
DROP INDEX IF EXISTS "Category_roomId_name_idx";
DROP INDEX IF EXISTS "Category_roomId_idx";
DROP INDEX IF EXISTS "GroupTag_tagId_idx";
PRAGMA foreign_keys=OFF;
DROP TABLE "BoardCategory";
DROP TABLE "Category";
DROP TABLE "GroupTag";
PRAGMA foreign_keys=ON;
