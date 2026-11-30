const path = require("path");
const fs = require("fs");
const { execFileSync } = require("child_process");
const bcrypt = require("bcryptjs");

const appRoot = path.join(__dirname, "..");

function prismaCliPath() {
  return path.join(appRoot, "node_modules", "prisma", "build", "index.js");
}

function sqliteDatabasePath() {
  const databaseUrl = process.env.DATABASE_URL || "file:./dev.db";
  if (!databaseUrl.startsWith("file:")) return null;

  const rawPath = databaseUrl.replace(/^file:/, "");
  if (path.isAbsolute(rawPath)) return rawPath;
  return path.join(appRoot, "prisma", rawPath);
}

function runPrisma(args, options = {}) {
  return execFileSync(process.execPath, [prismaCliPath(), ...args], {
    cwd: appRoot,
    env: process.env,
    stdio: options.input ? ["pipe", "inherit", "inherit"] : "inherit",
    input: options.input
  });
}

function runInitialSqlFallback() {
  const script = execFileSync(process.execPath, [
    prismaCliPath(),
    "migrate",
    "diff",
    "--from-empty",
    "--to-schema-datamodel",
    "prisma/schema.prisma",
    "--script"
  ], {
    cwd: appRoot,
    env: process.env,
    encoding: "utf8"
  });

  runPrisma(["db", "execute", "--stdin", "--schema", "prisma/schema.prisma"], { input: script });
}

function runPrismaDbPush({ force = false } = {}) {
  if (!force && process.env.NODE_ENV === "production") return;
  if (!force && process.env.AUTO_PRISMA_PUSH === "false") return;

  try {
    runPrisma(["db", "push", "--skip-generate"]);
  } catch (error) {
    const dbPath = sqliteDatabasePath();
    if (!dbPath || fs.existsSync(dbPath)) throw error;
    console.warn("[BOOTSTRAP] prisma db push fallo. Aplicando schema inicial como fallback.");
    runInitialSqlFallback();
  }
}

async function ensureAdmin() {
  const adminPassword = process.env.SEED_ADMIN_PASSWORD || process.env.RESET_ADMIN_PASSWORD;
  if (!adminPassword) {
    console.warn("[BOOTSTRAP] SEED_ADMIN_PASSWORD no configurado. No se creara admin automatico.");
    return;
  }

  const { prisma } = require("./lib/prisma");
  const adminEmail = process.env.SEED_ADMIN_EMAIL || "admin@lucmatek.com";
  const existingAdmin = await prisma.user.findFirst({ where: { role: "ADMIN" } });
  if (existingAdmin) {
    if (process.env.RESET_ADMIN_PASSWORD) {
      await prisma.user.update({
        where: { id: existingAdmin.id },
        data: {
          email: adminEmail,
          passwordHash: await bcrypt.hash(process.env.RESET_ADMIN_PASSWORD, 12),
          active: true
        }
      });
      console.log(`[BOOTSTRAP] Admin actualizado: ${adminEmail}`);
    }
    return;
  }

  await prisma.user.create({
    data: {
      email: adminEmail,
      passwordHash: await bcrypt.hash(adminPassword, 12),
      fullName: "Administrador Lucmatek",
      role: "ADMIN"
    }
  });
  console.log(`[BOOTSTRAP] Admin inicial creado: ${adminEmail}`);
}

async function ensureRuntime(options = {}) {
  try {
    runPrismaDbPush({ force: options.force });
    await ensureAdmin();
    return { ok: true };
  } catch (error) {
    if (!options.soft) throw error;
    console.error("[BOOTSTRAP ERROR]", error);
    return {
      ok: false,
      message: error.message,
      stack: error.stack
    };
  }
}

module.exports = { ensureRuntime, ensureAdmin };
