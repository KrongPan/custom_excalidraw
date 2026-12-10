-- CreateTable
CREATE TABLE "Tag" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "roomId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL,
    "order" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "BoardTag" (
    "boardId" TEXT NOT NULL,
    "tagId" TEXT NOT NULL,

    PRIMARY KEY ("boardId", "tagId"),
    CONSTRAINT "BoardTag_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "Board" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "BoardTag_tagId_fkey" FOREIGN KEY ("tagId") REFERENCES "Tag" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "GroupTag" (
    "groupId" TEXT NOT NULL,
    "tagId" TEXT NOT NULL,

    PRIMARY KEY ("groupId", "tagId"),
    CONSTRAINT "GroupTag_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "Category" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "GroupTag_tagId_fkey" FOREIGN KEY ("tagId") REFERENCES "Tag" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "Tag_roomId_order_idx" ON "Tag"("roomId", "order");

-- CreateIndex
CREATE INDEX "BoardTag_tagId_idx" ON "BoardTag"("tagId");

-- CreateIndex
CREATE INDEX "GroupTag_tagId_idx" ON "GroupTag"("tagId");

-- hand-written: seed each existing room with the three default tags. Ids derive from the room
-- id so this migration and db.mjs seed the same rows. Existing boards get no
-- tag links: tags start empty and are assigned later.
INSERT INTO "Tag" ("id", "roomId", "name", "color", "order", "createdAt", "updatedAt")
SELECT 'tag_' || substr("id", 6, 8) || '_todo', "id", 'ToDo', 'slate', 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP FROM "Room";

INSERT INTO "Tag" ("id", "roomId", "name", "color", "order", "createdAt", "updatedAt")
SELECT 'tag_' || substr("id", 6, 8) || '_in_progress', "id", 'InProgress', 'amber', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP FROM "Room";

INSERT INTO "Tag" ("id", "roomId", "name", "color", "order", "createdAt", "updatedAt")
SELECT 'tag_' || substr("id", 6, 8) || '_done', "id", 'Done', 'teal', 2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP FROM "Room";
