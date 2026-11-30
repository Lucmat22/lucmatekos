require("dotenv").config();

const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const { prisma } = require("./lib/prisma");
const { ensureRuntime } = require("./bootstrap");

async function main() {
  const runtime = await ensureRuntime({ soft: true });
  if (!runtime.ok) {
    console.warn("[SEED] El bootstrap no pudo completarse. El seed continuara de todos modos; revisa el error anterior.");
  }

  const adminEmail = process.env.SEED_ADMIN_EMAIL || "admin@lucmatek.com";

  const adminPassword = process.env.SEED_ADMIN_PASSWORD || `Luc-${crypto.randomBytes(12).toString("hex")}`;
  const passwordHash = await bcrypt.hash(adminPassword, 12);

  const existing = await prisma.user.findFirst({ where: { role: "ADMIN" } });

  if (existing) {
    if (process.env.SEED_ADMIN_PASSWORD) {
      await prisma.user.update({
        where: { id: existing.id },
        data: { email: adminEmail, passwordHash, active: true }
      });
      console.log("[SEED] Admin actualizado con la nueva clave.");
    } else if (existing.email !== adminEmail || !existing.active) {
      await prisma.user.update({
        where: { id: existing.id },
        data: { email: adminEmail, active: true }
      });
      console.log("[SEED] Admin existente ajustado (email/estado) sin cambiar su clave.");
    } else {
      console.log("[SEED] Admin existente intacto. Define SEED_ADMIN_PASSWORD para cambiar su clave.");
    }
  } else {
    await prisma.user.create({
      data: {
        email: adminEmail,
        passwordHash,
        fullName: "Administrador Lucmatek",
        role: "ADMIN",
        active: true
      }
    });
    console.log(`[SEED] Admin inicial creado: ${adminEmail}`);
  }

  if (!process.env.SEED_ADMIN_PASSWORD) {
    console.log(`Clave temporal generada: ${adminPassword}`);
    console.log("Guardala ahora y cambiala despues del primer ingreso.");
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
