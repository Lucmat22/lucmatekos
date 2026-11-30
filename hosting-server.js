const fs = require("fs");
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, ".env") });

const port = Number(process.env.PORT || 4000);
const logPath = path.join(__dirname, "startup-error.log");
let bootError = null;

function recordError(error) {
  bootError = error;
  const message = `[${new Date().toISOString()}]\n${error?.stack || error?.message || String(error)}\n\n`;
  try {
    fs.appendFileSync(logPath, message);
  } catch (_error) {
    // Ignore logging failures; the HTTP diagnostics still expose the error.
  }
  console.error("[HOSTING STARTUP ERROR]", error);
}

process.on("uncaughtException", recordError);
process.on("unhandledRejection", recordError);

function startFallback(error) {
  recordError(error);
  const http = require("http");
  http.createServer((req, res) => {
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(`LucmatekOS fallback activo\n\n${bootError?.stack || bootError?.message || bootError}\n`);
  }).listen(port, () => {
    console.log(`LucmatekOS fallback listo en puerto ${port}`);
  });
}

try {
  const express = require("express");
  const session = require("express-session");
  const helmet = require("helmet");
  const cors = require("cors");
  const morgan = require("morgan");
  const rateLimit = require("express-rate-limit");
  const { ensureRuntime } = require("./src/bootstrap");

  const app = express();

  app.get("/__lucmatek_health", (_req, res) => {
    res.type("text/plain").send("LucmatekOS hosting runtime activo");
  });

  app.get("/__lucmatek_boot_error", (req, res) => {
    // Solo SETUP_TOKEN autoriza las rutas de diagnostico/administracion.
    // SEED_ADMIN_PASSWORD es un dato de semilla y no debe cumplir ese rol.
    const expected = process.env.SETUP_TOKEN;
    if (!expected || req.query.token !== expected) return res.status(404).send("Ruta no encontrada.");
    res.type("text/plain").send(bootError ? (bootError.stack || bootError.message || String(bootError)) : "Sin errores de arranque registrados.");
  });

  app.listen(port, () => {
    console.log(`LucmatekOS hosting entry listo en puerto ${port}`);

    try {
      fs.mkdirSync(path.join(__dirname, "uploads", "service-photos"), { recursive: true });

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

      const allowedOrigins = (process.env.PUBLIC_SITE_ORIGIN || "https://lucmatek.com")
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
      app.use(express.static(path.join(__dirname, "public")));
      app.use("/uploads", express.static(path.join(__dirname, "uploads")));

      app.use(session({
        secret: process.env.SESSION_SECRET || "dev-only-change-me-before-production",
        resave: false,
        saveUninitialized: false,
        cookie: {
          httpOnly: true,
          sameSite: "lax",
          secure: process.env.NODE_ENV === "production",
          maxAge: 1000 * 60 * 60 * 8
        }
      }));

      const publicLimiter = rateLimit({
        windowMs: 15 * 60 * 1000,
        limit: 30,
        standardHeaders: true,
        legacyHeaders: false
      });

      app.get("/__lucmatek_setup", async (req, res) => {
        const expected = process.env.SETUP_TOKEN;
        if (!expected || req.query.token !== expected) return res.status(404).send("Ruta no encontrada.");
        const result = await ensureRuntime({ soft: true, force: true });
        res.type("text/plain").status(result.ok ? 200 : 500).send(`LucmatekOS setup\nok: ${result.ok}${result.message ? `\nmessage: ${result.message}` : ""}`);
      });

      app.use(require("./src/routes/auth"));
      app.use("/api/public", publicLimiter, require("./src/routes/public"));
      app.use("/", require("./src/routes/app"));

      app.use((req, res) => {
        res.status(404).send("Ruta no encontrada.");
      });

      app.use((error, _req, res, _next) => {
        recordError(error);
        res.status(500).send(process.env.NODE_ENV === "production" ? "Error interno del servidor" : String(error.stack || error.message || error));
      });

      ensureRuntime({ soft: true }).then((result) => {
        if (!result.ok) recordError(new Error(result.stack || result.message || "Bootstrap pendiente."));
      });
    } catch (error) {
      recordError(error);
    }
  });
} catch (error) {
  startFallback(error);
}
