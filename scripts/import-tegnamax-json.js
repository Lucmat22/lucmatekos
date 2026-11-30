require("dotenv").config();

const fs = require("fs");
const path = require("path");
const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient();

function arg(name, fallback = "") {
  const prefix = `--${name}=`;
  const found = process.argv.find((item) => item.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
}

function readJson(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function toNumber(value) {
  if (value === undefined || value === null || value === "") return null;
  const parsed = Number(String(value).replace(/[$,\s]/g, "").replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
}

function action(value) {
  const raw = String(value || "ACTUALIZAR").toUpperCase();
  if (raw.includes("AGOT")) return "AGOTADO";
  if (raw.includes("NUEV")) return "NUEVO";
  if (raw.includes("PEND")) return "PENDIENTE";
  if (raw.includes("REM")) return "REMATE";
  if (raw.includes("WEB")) return "WEB";
  return "ACTUALIZAR";
}

async function ensureCatalog() {
  const catalogId = arg("catalogId");
  if (catalogId) {
    const catalog = await prisma.catalog.findUnique({ where: { id: catalogId } });
    if (!catalog) throw new Error(`Catalogo no existe: ${catalogId}`);
    return catalog;
  }

  const clientName = arg("client", "Tegnamax");
  const catalogName = arg("catalog", "Tegnamax - control web");
  let client = await prisma.client.findFirst({ where: { name: clientName } });
  if (!client) {
    client = await prisma.client.create({
      data: {
        type: "COMPANY",
        name: clientName,
        branches: { create: { name: "Matriz" } }
      }
    });
  }

  const existing = await prisma.catalog.findFirst({
    where: { clientId: client.id, name: catalogName }
  });
  if (existing) return existing;

  return prisma.catalog.create({
    data: {
      clientId: client.id,
      name: catalogName,
      externalSiteUrl: arg("site", "https://tegnamax.com"),
      description: "Migrado desde Control Tegnamax JSON"
    }
  });
}

async function main() {
  const dataDir = arg("dataDir");
  if (!dataDir) {
    throw new Error("Uso: node scripts/import-tegnamax-json.js --dataDir=/ruta/teg_data [--client=Tegnamax] [--catalog=\"Tegnamax - control web\"]");
  }

  const catalog = await ensureCatalog();
  const priceList = readJson(path.join(dataDir, "teg-pl.json"), {});
  const history = readJson(path.join(dataDir, "teg-hist.json"), []);

  let products = 0;
  for (const [codeRaw, item] of Object.entries(priceList || {})) {
    const code = String(codeRaw || "").trim().toUpperCase();
    if (!code) continue;
    await prisma.catalogProduct.upsert({
      where: { catalogId_code: { catalogId: catalog.id, code } },
      update: {
        description: item.desc || item.description || null,
        mayorPrice: toNumber(item.pM || item.pMayor),
        finalPrice: toNumber(item.pF || item.pFinal)
      },
      create: {
        catalogId: catalog.id,
        code,
        description: item.desc || item.description || null,
        mayorPrice: toNumber(item.pM || item.pMayor),
        finalPrice: toNumber(item.pF || item.pFinal)
      }
    });
    products += 1;
  }

  let changes = 0;
  for (const row of Array.isArray(history) ? history : []) {
    const code = String(row.code || "").trim().toUpperCase();
    if (!code) continue;
    const product = await prisma.catalogProduct.upsert({
      where: { catalogId_code: { catalogId: catalog.id, code } },
      update: {
        description: row.desc || row.description || undefined,
        mayorPrice: toNumber(row.pM || row.pMayor),
        finalPrice: toNumber(row.pF || row.pFinal),
        inWeb: Boolean(row.web || row.estadoWeb),
        lastAction: action(row.action || row.accion),
        lastChangedAt: new Date()
      },
      create: {
        catalogId: catalog.id,
        code,
        description: row.desc || row.description || null,
        mayorPrice: toNumber(row.pM || row.pMayor),
        finalPrice: toNumber(row.pF || row.pFinal),
        inWeb: Boolean(row.web || row.estadoWeb),
        lastAction: action(row.action || row.accion),
        lastChangedAt: new Date()
      }
    });
    await prisma.catalogChange.create({
      data: {
        catalogId: catalog.id,
        productId: product.id,
        code,
        action: action(row.action || row.accion),
        description: row.desc || row.description || null,
        mayorPrice: toNumber(row.pM || row.pMayor),
        finalPrice: toNumber(row.pF || row.pFinal),
        inWeb: Boolean(row.web || row.estadoWeb),
        comments: row.cmt || row.comments || null,
        source: "tegnamax-json"
      }
    });
    changes += 1;
  }

  await prisma.catalogImportBatch.create({
    data: {
      catalogId: catalog.id,
      kind: "TEGNAMAX_JSON",
      fileName: dataDir,
      totalRows: products + changes,
      productsUpserted: products,
      changesCreated: changes
    }
  });

  console.log(`Catalogo: ${catalog.name} (${catalog.id})`);
  console.log(`Productos importados/actualizados: ${products}`);
  console.log(`Cambios historicos importados: ${changes}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
