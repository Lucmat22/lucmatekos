require("dotenv").config();

const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const { prisma } = require("./lib/prisma");
const { ensureRuntime } = require("./bootstrap");

async function main() {
  // Sincroniza el schema de la base de datos (modo suave para no detener el seed).
  const runtime = await ensureRuntime({ soft: true });
  if (!runtime.ok) {
    console.warn("[SEED] El bootstrap no pudo completarse. El seed continuara de todos modos; revisa el error anterior.");
  }

  const adminEmail = process.env.SEED_ADMIN_EMAIL || "admin@lucmatek.com";

  // Clave explicita desde .env, o una temporal generada y mostrada una sola vez.
  const adminPassword = process.env.SEED_ADMIN_PASSWORD || `Luc-${crypto.randomBytes(12).toString("hex")}`;
  const passwordHash = await bcrypt.hash(adminPassword, 12);

  const existing = await prisma.user.findFirst({ where: { role: "ADMIN" } });

  if (existing) {
    // Mantener al admin existente pero asegurar su estado activo.
    // Si no se definio SEED_ADMIN_PASSWORD, la clave NO se toca (evita
    // bloqueos accidentales del administrador en produccion).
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
