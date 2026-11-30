/**
 * Completa y valida el archivo .env de LucmatekOS.
 *
 * Genera un SETUP_TOKEN seguro si no existe y reporta las variables
 * criticas que siguen faltando o vacias. Nunca sobrescribe valores
 * ya configurados ni expone sus contenidos.
 *
 * Uso: node scripts/fix-env.js
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const envPath = path.join(__dirname, "..", ".env");
if (!fs.existsSync(envPath)) {
  console.error("No se encontro .env. Copia .env.example a .env y vuelve a intentarlo:");
  console.error("  Copy-Item .env.example .env   (PowerShell)");
  process.exit(1);
}

const content = fs.readFileSync(envPath, "utf8");
const lines = content.split("\n");
const present = new Set();
const result = [];

for (const line of lines) {
  const trimmed = line.trim();
  if (trimmed && !trimmed.startsWith("#")) {
    const key = trimmed.split("=")[0];
    const value = trimmed.slice(key.length + 1);
    present.add(key);
    if (key === "SETUP_TOKEN" && !value) {
      // Generar token seguro solo si la clave existe pero esta vacia.
      result.push(`SETUP_TOKEN=${crypto.randomBytes(24).toString("hex")}`);
      console.log("[SETUP] SETUP_TOKEN generado y completado en .env");
      continue;
    }
    result.push(line);
  } else {
    result.push(line);
  }
}

if (!present.has("SETUP_TOKEN")) {
  result.push("");
  result.push(`SETUP_TOKEN=${crypto.randomBytes(24).toString("hex")}`);
  console.log("[SETUP] SETUP_TOKEN agregado al final de .env");
}

fs.writeFileSync(envPath, result.join("\n"));

// Reportar variables criticas que siguen faltando o vacias,
// analizando el contenido YA actualizado (con el SETUP_TOKEN generado).
const updated = result.join("\n");
const required = [
  { key: "DATABASE_URL", hint: "file:./dev.db" },
  { key: "PORT", hint: "4000" },
  { key: "SESSION_SECRET", hint: "una frase larga y aleatoria" },
  { key: "PUBLIC_BASE_URL", hint: "https://app.lucmatek.com" },
  { key: "PUBLIC_SITE_ORIGIN", hint: "https://lucmatek.com,https://app.lucmatek.com" },
  { key: "SETUP_TOKEN", hint: "ya generado, mantenlo privado" },
  { key: "SEED_ADMIN_EMAIL", hint: "admin@lucmatek.com (opcional)" },
  { key: "SEED_ADMIN_PASSWORD", hint: "clave inicial segura para el primer admin" }
];

const missing = required.filter(({ key }) => {
  const line = updated.split("\n").find((l) => l.trim().startsWith(key + "="));
  return !line || !line.split("=").slice(1).join("=").trim();
});

if (missing.length) {
  console.log("\nVariables que siguen faltando o vacias en .env:");
  for (const { key, hint } of missing) {
    console.log(`  ${key}=${hint}`);
  }
  console.log("\nSEED_ADMIN_EMAIL y SEED_ADMIN_PASSWORD son necesarias para");
  console.log("crear el primer administrador con 'npm run seed'.");
} else {
  console.log("\nTodas las variables criticas estan configuradas.");
}

console.log("\nListo. Verifica el .env y arranca con: npm run dev");
