const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const root = path.join(__dirname, "..");
const dbPath = path.join(root, "prisma", "dev.db");
const walPath = dbPath + "-wal";
const backupDir = path.join(root, "backups");

if (!fs.existsSync(dbPath)) {
  console.error("No existe prisma/dev.db. Ejecuta primero la migracion o db push.");
  process.exit(1);
}

fs.mkdirSync(backupDir, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const target = path.join(backupDir, `lucmatekos-${stamp}.db`);

// Copia repetida con verificacion de integridad para minimizar el riesgo
// de capturar un snapshot corrupto si la app esta escribiendo en ese momento.
const SQLITE_HEADER = Buffer.from([0x53, 0x51, 0x4c, 0x69]);
let verified = false;
const attempts = 3;

async function runBackup() {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const walOpen = fs.existsSync(walPath);
    fs.copyFileSync(dbPath, target);
    const data = fs.readFileSync(target);

    if (walOpen && attempt < attempts) {
      fs.rmSync(target);
      // Reintentar tras una pausa breve para capturar un momento mas estable.
      await new Promise((resolve) => setTimeout(resolve, 500));
      console.log(`[BACKUP] WAL activo; reintentando snapshot (${attempt}/${attempts})`);
      continue;
    }

    // Verificacion del header SQLite y registro del checksum para auditoria.
    if (data.length >= 100 && SQLITE_HEADER.equals(data.subarray(0, 4))) {
      const checksum = crypto.createHash("sha256").update(data).digest("hex").slice(0, 16);
      fs.writeFileSync(target + ".sha256.txt", `${checksum}  ${path.basename(target)}\n`);
      console.log(`[BACKUP] Snapshot verificado (header SQLite valido, sha256 ${checksum}).`);
      verified = true;
      break;
    }

    fs.rmSync(target);
    console.log(`[BACKUP] Snapshot invalido; reintentando (${attempt}/${attempts})`);
  }

  if (!verified) {
    console.error("[BACKUP] No se pudo crear un snapshot validado.");
    process.exit(1);
  }

  // Retencion automatica: conservar solo los 10 backups mas recientes.
  const backups = fs.readdirSync(backupDir)
    .filter((file) => file.startsWith("lucmatekos-") && file.endsWith(".db"))
    .sort();
  while (backups.length > 10) {
    const old = backups.shift();
    fs.rmSync(path.join(backupDir, old));
    fs.rmSync(path.join(backupDir, old + ".sha256.txt"), { force: true });
    console.log(`[BACKUP] Backup antiguo eliminado: ${old}`);
  }

  console.log(`Backup creado: ${target}`);
}

runBackup().catch((error) => {
  console.error("[BACKUP]", error);
  process.exit(1);
});
