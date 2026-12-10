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
    "deletedAt" DATETIME
);
INSERT INTO "new_Board" ("createdAt", "createdById", "createdByName", "deletedAt", "id", "roomId", "subtitle", "tags", "title", "updatedAt", "updatedById", "updatedByName", "updatedBySoft") SELECT "createdAt", "createdById", "createdByName", "deletedAt", "id", "roomId", "subtitle", "tags", "title", "updatedAt", "updatedById", "updatedByName", "updatedBySoft" FROM "Board";
DROP TABLE "Board";
ALTER TABLE "new_Board" RENAME TO "Board";
CREATE INDEX "Board_roomId_idx" ON "Board"("roomId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
