-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Tag" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "roomId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL,
    "order" INTEGER NOT NULL,
    "kanban" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);
INSERT INTO "new_Tag" ("color", "createdAt", "id", "name", "order", "roomId", "updatedAt") SELECT "color", "createdAt", "id", "name", "order", "roomId", "updatedAt" FROM "Tag";
DROP TABLE "Tag";
ALTER TABLE "new_Tag" RENAME TO "Tag";
CREATE INDEX "Tag_roomId_order_idx" ON "Tag"("roomId", "order");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- hand-written: the three starter tags become the first Kanban columns in
-- every room that already has them. Ids are the ones db.mjs seeds
-- (tag_<room suffix>_<key>), so renamed starter tags keep their column too.
UPDATE "Tag" SET "kanban" = true
WHERE "id" GLOB 'tag_*_todo'
   OR "id" GLOB 'tag_*_in_progress'
   OR "id" GLOB 'tag_*_done';
