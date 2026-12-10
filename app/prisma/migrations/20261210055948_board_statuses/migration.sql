-- AlterTable
ALTER TABLE "Board" ADD COLUMN "statusId" TEXT;

-- CreateTable
CREATE TABLE "Status" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "roomId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL,
    "order" INTEGER NOT NULL,
    "kind" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE INDEX "Status_roomId_order_idx" ON "Status"("roomId", "order");

-- CreateIndex
CREATE INDEX "Board_statusId_idx" ON "Board"("statusId");

-- Seed each existing room with the three default statuses. Ids are derived from
-- the room id so this migration and db.mjs seed the same rows.
INSERT INTO "Status" ("id", "roomId", "name", "color", "order", "kind", "isDefault", "createdAt", "updatedAt")
SELECT 'status_' || substr("id", 6, 8) || '_todo', "id", 'ToDo', 'slate', 0, 'todo', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP FROM "Room";

INSERT INTO "Status" ("id", "roomId", "name", "color", "order", "kind", "isDefault", "createdAt", "updatedAt")
SELECT 'status_' || substr("id", 6, 8) || '_in_progress', "id", 'InProgress', 'amber', 1, 'in_progress', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP FROM "Room";

INSERT INTO "Status" ("id", "roomId", "name", "color", "order", "kind", "isDefault", "createdAt", "updatedAt")
SELECT 'status_' || substr("id", 6, 8) || '_done', "id", 'Done', 'teal', 2, 'done', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP FROM "Room";

-- Existing boards start in their room's ToDo; a board whose room no longer
-- exists stays unset (it is already an admin-only orphan).
UPDATE "Board"
SET "statusId" = (
    SELECT "Status"."id" FROM "Status"
    WHERE "Status"."roomId" = "Board"."roomId" AND "Status"."kind" = 'todo'
    ORDER BY "Status"."order" ASC LIMIT 1
)
WHERE "roomId" IS NOT NULL
  AND EXISTS (SELECT 1 FROM "Room" WHERE "Room"."id" = "Board"."roomId");
