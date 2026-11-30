PRAGMA foreign_keys=OFF;

CREATE TABLE IF NOT EXISTS "Catalog" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "clientId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "externalSiteUrl" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "Catalog_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "CatalogAccess" (
  "catalogId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "role" TEXT NOT NULL DEFAULT 'VIEWER',
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("catalogId", "userId"),
  CONSTRAINT "CatalogAccess_catalogId_fkey" FOREIGN KEY ("catalogId") REFERENCES "Catalog" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CatalogAccess_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "CatalogProduct" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "catalogId" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "description" TEXT,
  "category" TEXT,
  "mayorPrice" REAL,
  "finalPrice" REAL,
  "currency" TEXT NOT NULL DEFAULT 'USD',
  "inWeb" BOOLEAN NOT NULL DEFAULT false,
  "comments" TEXT,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "lastAction" TEXT,
  "lastChangedAt" DATETIME,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL,
  CONSTRAINT "CatalogProduct_catalogId_fkey" FOREIGN KEY ("catalogId") REFERENCES "Catalog" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "CatalogChange" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "catalogId" TEXT NOT NULL,
  "productId" TEXT,
  "code" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "description" TEXT,
  "mayorPrice" REAL,
  "finalPrice" REAL,
  "inWeb" BOOLEAN NOT NULL DEFAULT false,
  "comments" TEXT,
  "source" TEXT NOT NULL DEFAULT 'manual',
  "createdById" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CatalogChange_catalogId_fkey" FOREIGN KEY ("catalogId") REFERENCES "Catalog" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CatalogChange_productId_fkey" FOREIGN KEY ("productId") REFERENCES "CatalogProduct" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "CatalogChange_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "CatalogImportBatch" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "catalogId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "fileName" TEXT,
  "totalRows" INTEGER NOT NULL DEFAULT 0,
  "productsUpserted" INTEGER NOT NULL DEFAULT 0,
  "changesCreated" INTEGER NOT NULL DEFAULT 0,
  "errorsJson" TEXT,
  "createdById" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CatalogImportBatch_catalogId_fkey" FOREIGN KEY ("catalogId") REFERENCES "Catalog" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "CatalogImportBatch_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "Catalog_clientId_idx" ON "Catalog"("clientId");
CREATE INDEX IF NOT EXISTS "Catalog_active_idx" ON "Catalog"("active");
CREATE INDEX IF NOT EXISTS "CatalogAccess_userId_idx" ON "CatalogAccess"("userId");
CREATE INDEX IF NOT EXISTS "CatalogProduct_catalogId_idx" ON "CatalogProduct"("catalogId");
CREATE INDEX IF NOT EXISTS "CatalogProduct_code_idx" ON "CatalogProduct"("code");
CREATE INDEX IF NOT EXISTS "CatalogProduct_description_idx" ON "CatalogProduct"("description");
CREATE UNIQUE INDEX IF NOT EXISTS "CatalogProduct_catalogId_code_key" ON "CatalogProduct"("catalogId", "code");
CREATE INDEX IF NOT EXISTS "CatalogChange_catalogId_idx" ON "CatalogChange"("catalogId");
CREATE INDEX IF NOT EXISTS "CatalogChange_productId_idx" ON "CatalogChange"("productId");
CREATE INDEX IF NOT EXISTS "CatalogChange_code_idx" ON "CatalogChange"("code");
CREATE INDEX IF NOT EXISTS "CatalogChange_action_idx" ON "CatalogChange"("action");
CREATE INDEX IF NOT EXISTS "CatalogChange_createdAt_idx" ON "CatalogChange"("createdAt");
CREATE INDEX IF NOT EXISTS "CatalogImportBatch_catalogId_idx" ON "CatalogImportBatch"("catalogId");
CREATE INDEX IF NOT EXISTS "CatalogImportBatch_createdAt_idx" ON "CatalogImportBatch"("createdAt");

PRAGMA foreign_keys=ON;
