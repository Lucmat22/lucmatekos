const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env") });
require("express-async-errors");

const fs = require("fs");
const express = require("express");
const session = require("express-session");
const SQLiteStore = require("connect-sqlite3")(session);
const helmet = require("helmet");
const cors = require("cors");
const morgan = require("morgan");
const rateLimit = require("express-rate-limit");
const { ensureRuntime } = require("./bootstrap");

const authRoutes = require("./routes/auth");
const appRoutes = require("./routes/app");
const publicRoutes = require("./routes/public");

/* ── Ensure upload directories exist ──────────────────────── */
const uploadDir = path.join(__dirname, "..", "uploads", "service-photos");
fs.mkdirSync(uploadDir, { recursive: true });

const app = express();
const port = Number(process.env.PORT || 4000);

/* ── Security ─────────────────────────────────────────────── */
app.set("trust proxy", 1);
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      "default-src": ["'self'"],
      "base-uri": ["'self'"],
      "font-src": ["'self'", "https://fonts.gstatic.com"],
      "form-action": ["'self'"],
      "frame-ancestors": ["'none'"],
      "img-src": ["'self'", "data:"],
      "script-src": ["'self'", "'unsafe-inline'"],
      "style-src": ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"]
    }
  }
}));
const allowedOrigins = (process.env.PUBLIC_SITE_ORIGIN || "http://localhost:4000")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
app.use((req, res, next) => {
  if (!req.path.startsWith("/api/public")) return next();
  return cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes("*") || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(null, false);
    },
    credentials: false
  })(req, res, next);
});
app.use(morgan("dev"));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));
app.use(express.json({ limit: "10mb" }));
app.use(express.static(path.join(__dirname, "..", "public")));
app.use("/uploads", express.static(path.join(__dirname, "..", "uploads")));

/* ── Sessions ─────────────────────────────────────────────── */
const sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret || sessionSecret === "cambia-esto-por-un-secreto-largo") {
  console.warn("[WARN] SESSION_SECRET no configurado. Usando valor de desarrollo inseguro.");
}

const sessionsDir = path.join(__dirname, "..", "prisma");
fs.mkdirSync(sessionsDir, { recursive: true });

app.use(session({
  secret: sessionSecret || "dev-only-change-me-before-production",
  resave: false,
  saveUninitialized: false,
  store: new SQLiteStore({
    db: "sessions.sqlite",
    dir: sessionsDir,
    table: "Session",
    concurrentDB: true
  }),
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 1000 * 60 * 60 * 8
  }
}));

/* ── Rate limiting ────────────────────────────────────────── */
function normalizeHostname(hostname = "") {
  return hostname.toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
}

function isLoopback(hostname = "") {
  const normalized = normalizeHostname(hostname);
  return ["localhost", "127.0.0.1", "::1"].includes(normalized);
}

function isSameOrigin(req) {
  const fetchSite = req.get("sec-fetch-site");
  if (["same-origin", "same-site", "none"].includes(fetchSite)) return true;

  const source = req.get("origin") || req.get("referer");
  if (!source) return process.env.NODE_ENV !== "production";

  try {
    const sourceUrl = new URL(source);
    const requestUrl = new URL(`${req.protocol}://${req.get("host")}`);
    if (sourceUrl.host === requestUrl.host) return true;

    return (
      isLoopback(sourceUrl.hostname) &&
      isLoopback(requestUrl.hostname) &&
      sourceUrl.port === requestUrl.port
    );
  } catch (_error) {
    return process.env.NODE_ENV !== "production";
  }
}

app.use((req, res, next) => {
  const mutates = ["POST", "PUT", "PATCH", "DELETE"].includes(req.method);
  const internalPath = req.path.startsWith("/app") || req.path === "/logout";
  if (!mutates || !internalPath || !req.session?.user) return next();
  if (!isSameOrigin(req)) return res.status(403).send("Solicitud bloqueada por seguridad.");
  next();
});

const publicLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false
});

/* ── Routes ───────────────────────────────────────────────── */
function setupTokenMatches(req) {
  const expected = process.env.SETUP_TOKEN;
  if (!expected) {
    // Sin SETUP_TOKEN el setup no debe autorizarse nunca, aunque exista
    // SEED_ADMIN_PASSWORD (es un dato de semilla, no un token de runtime).
    console.warn("[SETUP] SETUP_TOKEN no esta definido. /__lucmatek_setup no autorizara solicitudes.");
    return false;
  }
  return req.query.token === expected;
}

const startedAt = Date.now();

app.get("/__lucmatek_health", async (req, res) => {
  // Estado del runtime: activo, uptime y salud de la base de datos.
  try {
    const { prisma } = require("./lib/prisma");
    await prisma.$queryRaw`SELECT 1`;
    const uptimeSeconds = Math.floor((Date.now() - startedAt) / 1000);
    res.type("application/json").send(JSON.stringify({
      ok: true,
      runtime: "activo",
      uptimeSeconds,
      database: "conectada"
    }));
  } catch (error) {
    res.status(503).type("application/json").send(JSON.stringify({
      ok: false,
      runtime: "activo",
      database: "error: " + (error.message || String(error))
    }));
  }
});

app.get("/__lucmatek_setup", async (req, res) => {
  if (!setupTokenMatches(req)) return res.status(404).send("Ruta no encontrada.");

  const result = await ensureRuntime({ soft: true, force: true });
  const body = [
    "LucmatekOS setup",
    `ok: ${result.ok}`,
    result.message ? `message: ${result.message}` : "",
    result.stack && process.env.NODE_ENV !== "production" ? result.stack : ""
  ].filter(Boolean).join("\n\n");

  res.type("text/plain").status(result.ok ? 200 : 500).send(body);
});

app.use(authRoutes);
app.use("/api/public", publicLimiter, publicRoutes);
app.use("/", appRoutes);

/* ── 404 ──────────────────────────────────────────────────── */
app.use((req, res) => {
  res.status(404).send(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>404</title>
    <link rel="stylesheet" href="/app.css"></head><body>
    <main class="public-shell"><section class="login-card" style="text-align:center">
      <h1>404</h1><p>Ruta no encontrada.</p>
      <a class="primary" href="/" style="margin-top:1rem;display:inline-block">Volver al inicio</a>
    </section></main></body></html>`);
});

/* ── Error handler ────────────────────────────────────────── */
app.use((error, req, res, _next) => {
  if (error instanceof SyntaxError && "body" in error) {
    return res.status(400).json({ ok: false, message: "JSON invalido." });
  }
  console.error("[ERROR]", error);
  const message = process.env.NODE_ENV === "production"
    ? "Error interno del servidor"
    : error.stack;
  res.status(500).send(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Error</title>
    <link rel="stylesheet" href="/app.css"></head><body>
    <main class="public-shell"><section class="login-card">
      <h1>Error</h1><pre style="white-space:pre-wrap;font-size:0.8rem;color:#94a3b8">${message}</pre>
    </section></main></body></html>`);
});

/* ── Start ────────────────────────────────────────────────── */
async function start() {
  app.listen(port, () => {
    console.log(`LucmatekOS listo en http://localhost:${port}`);
    if (process.env.BOOTSTRAP_ON_START === "true") {
      ensureRuntime({ soft: true }).then((result) => {
        if (!result.ok) console.error("[BOOTSTRAP] Inicializacion pendiente. Usa /__lucmatek_setup con SETUP_TOKEN.");
      });
    }
  });
}

start().catch((error) => {
  console.error("[STARTUP ERROR]", error);
  process.exit(1);
});
