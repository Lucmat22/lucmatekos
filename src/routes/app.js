const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const zlib = require("zlib");
const express = require("express");
const bcrypt = require("bcryptjs");
const multer = require("multer");
const rateLimit = require("express-rate-limit");
const { z } = require("zod");

const { prisma } = require("../lib/prisma");
const { createServiceNumber } = require("../lib/service-number");
const { createCaptcha, verifyCaptcha } = require("../lib/captcha");
const { sendMail, getMailConfig, saveMailConfig, leadOwnerEmail, serviceCompletedEmail, adminPasswordResetEmail } = require("../lib/mail");
const { requireAuth, requireAdmin, requireServiceManager, canManageServices } = require("../middleware/auth");
const { layout, escapeHtml, statusBadge } = require("../views/layout");

const router = express.Router();

const feedbackLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 6,
  standardHeaders: true,
  legacyHeaders: false,
  message: "Demasiados intentos de feedback. Intenta nuevamente mas tarde."
});

const upload = multer({
  storage: multer.diskStorage({
    destination: path.join(__dirname, "..", "..", "uploads", "service-photos"),
    filename: (req, file, cb) => {
      const extensions = {
        "image/jpeg": ".jpg",
        "image/png": ".png",
        "image/webp": ".webp",
        "image/gif": ".gif"
      };
      cb(null, `${Date.now()}-${crypto.randomBytes(10).toString("hex")}${extensions[file.mimetype] || ".bin"}`);
    }
  }),
  fileFilter: (req, file, cb) => {
    if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.mimetype)) {
      return cb(new Error("Solo se permiten imagenes JPG, PNG, WEBP o GIF."));
    }
    cb(null, true);
  },
  limits: { fileSize: 7 * 1024 * 1024 }
});

const catalogUpload = multer({
  storage: multer.memoryStorage(),
  fileFilter: (req, file, cb) => {
    const ok = [
      "text/csv",
      "text/plain",
      "text/tab-separated-values",
      "application/vnd.ms-excel",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    ].includes(file.mimetype) || /\.(csv|tsv|txt|xlsx)$/i.test(file.originalname);
    if (!ok) return cb(new Error("Sube un archivo XLSX, CSV, TSV o TXT exportado desde Excel."));
    cb(null, true);
  },
  limits: { fileSize: 10 * 1024 * 1024 }
});

function page(req, res, title, content) {
  res.send(layout({ title, user: req.session.user, content }));
}

function value(v) {
  return escapeHtml(v || "");
}

function option(value, label, selected) {
  return `<option value="${escapeHtml(value)}" ${selected ? "selected" : ""}>${escapeHtml(label)}</option>`;
}

function roleLabel(role) {
  const labels = {
    ADMIN: "Administrador",
    LEAD_TECH: "Lider tecnico",
    TECHNICIAN: "Tecnico",
    CLIENT: "Cliente"
  };
  return labels[role] || role;
}

function serviceWhereFor(user) {
  return canManageServices(user) ? {} : { technicians: { some: { userId: user.id } } };
}

function selectWithOther({ name, id, label, options, selected = "", otherLabel = "Otro / escribir manualmente", required = false }) {
  return `<label>${escapeHtml(label)}<select name="${escapeHtml(name)}" ${id ? `id="${escapeHtml(id)}"` : ""} ${required ? "required" : ""} data-other-select="#${escapeHtml(id)}Other">
    ${options.map((item) => option(item.value, item.label, item.value === selected)).join("")}
    ${option("OTHER_CUSTOM", otherLabel, selected === "OTHER_CUSTOM")}
  </select></label>
  <label id="${escapeHtml(id)}Other" hidden>${escapeHtml(otherLabel)}<input name="${escapeHtml(name)}Other" disabled></label>`;
}

function presetSelect({ label, target, options }) {
  return `<label>${escapeHtml(label)}<select data-fill-target="${escapeHtml(target)}">
    <option value="">Selecciona una plantilla rapida</option>
    ${options.map((text) => option(text, text.length > 90 ? `${text.slice(0, 90)}...` : text, false)).join("")}
  </select></label>`;
}

function fieldValue(primary, custom) {
  return primary === "OTHER_CUSTOM" ? nullable(custom) : nullable(primary);
}

function optionalText(maxLength) {
  return z.preprocess(
    (value) => value === undefined || value === null || value === "" ? undefined : value,
    z.string().trim().max(maxLength).optional()
  );
}

function optionalNumber(schema) {
  return z.preprocess(
    (value) => value === undefined || value === null || value === "" ? undefined : value,
    schema.optional()
  );
}

function createTemporaryPassword() {
  return `Luc-${crypto.randomBytes(12).toString("hex")}`;
}

function createPublicReportToken() {
  return crypto.randomBytes(24).toString("hex");
}

function publicReportPath(service) {
  return `/service/report/${service.publicReportToken}`;
}

async function removeServicePhotoFiles(photos) {
  const uploadRoot = path.resolve(__dirname, "..");
  const allowedPrefix = path.join(uploadRoot, "uploads", "service-photos");
  await Promise.all((photos || []).map(async (photo) => {
    if (!photo?.path) return;
    const filePath = path.resolve(uploadRoot, photo.path);
    // Previene path traversal: solo se permite eliminar archivos dentro de uploads/service-photos.
    if (!filePath.startsWith(allowedPrefix + path.sep) && filePath !== allowedPrefix) {
      console.warn("[PHOTO CLEANUP] Ruta ignorada por seguridad:", photo.path);
      return;
    }
    try {
      await fs.promises.unlink(filePath);
    } catch (_error) {
      // The database record matters more than a missing local file during cleanup.
    }
  }));
}

const taskCategoryOptions = [
  { value: "Mantenimiento termico", label: "Mantenimiento termico" },
  { value: "Diagnostico de hardware", label: "Diagnostico de hardware" },
  { value: "Almacenamiento y respaldo", label: "Almacenamiento y respaldo" },
  { value: "Red y cableado", label: "Red y cableado" },
  { value: "Software y sistema operativo", label: "Software y sistema operativo" },
  { value: "Web y SEO", label: "Web y SEO" }
];

const taskTitleOptions = [
  { value: "Limpieza interna y externa del equipo", label: "Limpieza interna y externa" },
  { value: "Cambio de pasta termica premium", label: "Cambio de pasta termica" },
  { value: "Revision de ventiladores y flujo de aire", label: "Revision de ventilacion" },
  { value: "Auditoria SMART de disco y estado de almacenamiento", label: "Auditoria SMART / disco" },
  { value: "Verificacion de seriales y componentes", label: "Verificacion de seriales" },
  { value: "Cableado y certificacion visual de punto de red", label: "Cableado de punto de red" },
  { value: "Optimizacion web tecnica y SEO local", label: "Optimizacion web / SEO" }
];

const materialOptions = [
  { value: "Pasta termica premium", label: "Pasta termica premium", unit: "aplicacion" },
  { value: "Alcohol isopropilico", label: "Alcohol isopropilico", unit: "ml" },
  { value: "Cable UTP Cat6", label: "Cable UTP Cat6", unit: "m" },
  { value: "Conector RJ45", label: "Conector RJ45", unit: "u" },
  { value: "Patch cord", label: "Patch cord", unit: "u" },
  { value: "Bridas / organizadores", label: "Bridas / organizadores", unit: "u" },
  { value: "SSD / almacenamiento", label: "SSD / almacenamiento", unit: "u" }
];

const serviceScopePresets = [
  "Mantenimiento termico preventivo, limpieza interna, revision de ventilacion y auditoria basica de disco.",
  "Diagnostico corporativo de rendimiento: temperatura, throttling, disco, RAM, arranque y riesgos de continuidad.",
  "Cableado de red: revision de ruta, ponchado, ordenamiento, pruebas de continuidad y documentacion del punto.",
  "Modernizacion web y SEO local: diagnostico tecnico, velocidad, estructura, indexacion y presencia en busqueda local."
];

const receivedStatePresets = [
  "Equipo recibido encendido, con serial visible y accesorios declarados por el cliente.",
  "Equipo recibido con lentitud reportada, temperatura elevada y ventilacion pendiente de revision.",
  "Equipo recibido sin encender para revision preventiva y registro fotografico inicial.",
  "Punto de red recibido sin certificacion previa; se documenta ubicacion, ruta y estado fisico visible."
];

const deliveredStatePresets = [
  "Equipo entregado encendido, serial verificado, limpieza realizada y pruebas basicas aprobadas.",
  "Equipo entregado con temperaturas normalizadas, ventilacion revisada y recomendaciones registradas.",
  "Equipo entregado con almacenamiento auditado y observaciones de riesgo documentadas.",
  "Punto de red entregado organizado, etiquetado y con prueba visual/funcional registrada."
];

const summaryPresets = [
  "Se realizo una intervencion preventiva enfocada en restaurar rendimiento, reducir riesgo termico y documentar el estado fisico del equipo.",
  "Se completo el trabajo en sitio con verificacion de seriales, evidencia fotografica y registro de tareas/materiales utilizados.",
  "El servicio permitio identificar riesgos tecnicos, aplicar correcciones prioritarias y dejar recomendaciones para continuidad operativa."
];

const diagnosticPresets = [
  "Se encontro acumulacion de polvo y transferencia termica degradada, con riesgo de throttling bajo carga sostenida.",
  "El almacenamiento fue revisado mediante parametros SMART y observacion operativa; se dejan recomendaciones segun criticidad.",
  "La red/punto intervenido presentaba oportunidad de ordenamiento, etiquetado y documentacion para reducir fallos futuros.",
  "La presencia web requiere optimizacion tecnica, estructura SEO local y mejoras de rendimiento para convertir mejor."
];

const recommendationPresets = [
  "Programar mantenimiento preventivo cada 4 a 6 meses por condiciones de altura, polvo y uso continuo.",
  "Respaldar informacion critica antes de upgrades mayores y monitorear salud de discos de forma periodica.",
  "Mantener inventario de seriales actualizado para evitar confusiones de activos en futuras visitas.",
  "Ejecutar una segunda fase de modernizacion web/SEO si el objetivo es captar clientes desde busquedas locales."
];

function formatDate(value) {
  if (!value) return "-";
  return new Date(value).toLocaleString("es-EC", { dateStyle: "medium", timeStyle: "short" });
}

function componentLines(components) {
  if (!components?.length) return "<small>Componentes: sin detalle serializado.</small>";
  return `<small>Componentes: ${components.map((c) => `${escapeHtml(c.category)} ${escapeHtml(c.name)}${c.serial ? ` / S-N ${escapeHtml(c.serial)}` : ""}`).join(" | ")}</small>`;
}

function taskMeta(task) {
  const meta = [
    task.fromLocation || task.toLocation ? `${escapeHtml(task.fromLocation || "-")} -> ${escapeHtml(task.toLocation || "-")}` : "",
    task.durationMinutes ? `${task.durationMinutes} min` : ""
  ].filter(Boolean);
  return meta.length ? ` <small>${meta.join(" | ")}</small>` : "";
}

function serviceRecipient(service) {
  return service.branch.email || service.client.email || null;
}

function nullable(value) {
  const text = typeof value === "string" ? value.trim() : value;
  return text === "" ? null : text;
}

function optionalDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

async function requireServiceAccess(req, res, next) {
  if (canManageServices(req.session.user)) return next();
  const assignment = await prisma.serviceTechnician.findUnique({
    where: {
      serviceOrderId_userId: {
        serviceOrderId: req.params.id,
        userId: req.session.user.id
      }
    }
  });
  if (!assignment) return res.status(403).send("No tienes acceso a este servicio.");
  next();
}

async function ensureServiceOpen(serviceId) {
  const service = await prisma.serviceOrder.findUnique({ where: { id: serviceId } });
  if (!service) return { ok: false, status: 404, message: "Servicio no encontrado." };
  if (["COMPLETED", "CANCELLED"].includes(service.status)) {
    return { ok: false, status: 409, message: "Este servicio ya esta cerrado y no admite cambios." };
  }
  return { ok: true, service };
}

async function requireServiceOpen(req, res, next) {
  const open = await ensureServiceOpen(req.params.id);
  if (!open.ok) return res.status(open.status).send(open.message);
  req.serviceOpen = open.service;
  next();
}

function canSeeAllCatalogs(user) {
  return ["ADMIN", "LEAD_TECH"].includes(user?.role);
}

function catalogRoleWeight(role) {
  return { VIEWER: 1, EDITOR: 2, OWNER: 3 }[role] || 0;
}

function userCatalogRole(user, catalog) {
  if (canSeeAllCatalogs(user)) return "OWNER";
  const access = catalog.access?.find((entry) => entry.userId === user.id && entry.active);
  return access?.role || null;
}

function canEditCatalog(user, catalog) {
  return catalogRoleWeight(userCatalogRole(user, catalog)) >= catalogRoleWeight("EDITOR");
}

function canMarkCatalogWeb(user, catalog) {
  if (canSeeAllCatalogs(user)) return true;
  const access = catalog.access?.find((entry) => entry.userId === user.id && entry.active);
  return access?.role === "OWNER";
}

function canDeleteCatalogHistory(user, catalog) {
  if (canSeeAllCatalogs(user)) return true;
  const access = catalog.access?.find((entry) => entry.userId === user.id && entry.active);
  return access?.role === "OWNER";
}

async function loadCatalogForUser(req, id, extraInclude = {}) {
  const include = {
    client: true,
    access: { include: { user: true } },
    ...extraInclude
  };
  const catalog = await prisma.catalog.findFirst({
    where: canSeeAllCatalogs(req.session.user)
      ? { id, active: true }
      : { id, active: true, access: { some: { userId: req.session.user.id, active: true } } },
    include
  });
  return catalog;
}

async function requireCatalogAccess(req, res, next) {
  const catalog = await loadCatalogForUser(req, req.params.id || req.params.catalogId);
  if (!catalog) return res.status(404).send("Catalogo no encontrado o sin acceso.");
  req.catalog = catalog;
  next();
}

function requireCatalogEditor(req, res, next) {
  if (!req.catalog || !canEditCatalog(req.session.user, req.catalog)) {
    return res.status(403).send("No tienes permiso para editar este catalogo.");
  }
  next();
}

function requireCatalogWebMarker(req, res, next) {
  if (!req.catalog || !canMarkCatalogWeb(req.session.user, req.catalog)) {
    return res.status(403).send("No tienes permiso para marcar cambios como aplicados en web.");
  }
  next();
}

function requireCatalogHistoryDelete(req, res, next) {
  if (!req.catalog || !canDeleteCatalogHistory(req.session.user, req.catalog)) {
    return res.status(403).send("No tienes permiso para borrar registros del historial.");
  }
  next();
}

function catalogActionLabel(action) {
  const labels = {
    AGOTADO: "Agotado",
    ACTUALIZAR: "Actualizar",
    NUEVO: "Nuevo",
    PENDIENTE: "Pendiente",
    REMATE: "Remate",
    WEB: "Web"
  };
  return labels[action] || action;
}

function catalogRoleLabel(role) {
  const labels = {
    VIEWER: "Solo revisar",
    EDITOR: "Puede procesar, importar y reportar",
    OWNER: "Puede procesar, reportar y marcar Web OK"
  };
  return labels[role] || roleLabel(role);
}

function catalogActionBadge(action) {
  const key = String(action || "PENDIENTE").toLowerCase();
  return `<span class="catalog-badge catalog-badge-${escapeHtml(key)}">${escapeHtml(catalogActionLabel(action || "PENDIENTE"))}</span>`;
}

function catalogTabLink(catalogId, tab, current, label, hint = "") {
  return `<a class="${tab === current ? "active" : ""}" href="/app/catalogs/${escapeHtml(catalogId)}?tab=${escapeHtml(tab)}">
    <strong>${escapeHtml(label)}</strong>${hint ? `<small>${escapeHtml(hint)}</small>` : ""}
  </a>`;
}

function catalogTabs(catalogId, current, canEdit, isAdmin) {
  const tabs = [
    ["process", "Procesar", "cargar cambios"],
    ["search", "Buscar", "codigo o descripcion"],
    ["history", "Historial", "todos los cambios"],
    ["report", "Reporte", "resumen por fecha"],
    ["prices", "Lista de Precios", "base del cliente"],
    ["web", "Buscar en Web", "pendientes"],
    ["overview", "Resumen", "actividad"]
  ];
  if (isAdmin) tabs.push(["access", "Accesos"]);
  return `<nav class="catalog-tabs">${tabs
    .filter(([tab]) => canEdit || !["process"].includes(tab))
    .map(([tab, label, hint]) => catalogTabLink(catalogId, tab, current, label, hint))
    .join("")}</nav>`;
}

function catalogClientHelp(role, canEdit) {
  if (canEdit) {
    return "Puedes procesar cambios, cargar listas de precios, marcar web y exportar reportes. No puedes administrar usuarios ni borrar informacion.";
  }
  return role === "VIEWER"
    ? "Puedes revisar productos, historial, reportes y exportar informacion; no puedes modificar registros."
    : "Tu acceso permite revisar el catalogo asignado.";
}

function money(value) {
  return value === null || value === undefined || value === "" ? "-" : `$${Number(value).toFixed(2).replace(/\.00$/, "")}`;
}

function toCatalogNumber(value) {
  if (value === undefined || value === null || value === "") return null;
  let raw = String(value).replace(/[$\s]/g, "").trim();
  if (!raw) return null;
  if (raw.includes(",") && raw.includes(".")) {
    raw = raw.lastIndexOf(",") > raw.lastIndexOf(".")
      ? raw.replace(/\./g, "").replace(",", ".")
      : raw.replace(/,/g, "");
  } else if (raw.includes(",")) {
    raw = raw.replace(",", ".");
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeCatalogCode(value) {
  return String(value || "").trim().toUpperCase();
}

function decodeTextBuffer(buffer) {
  const text = buffer.toString("utf8");
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function isXlsxUpload(file) {
  return /\.xlsx$/i.test(file?.originalname || "")
    || file?.mimetype === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
}

function decodeXmlText(value) {
  const entities = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'" };
  return String(value || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (_match, entity) => {
      const key = String(entity).toLowerCase();
      if (key[0] === "#") {
        const code = key[1] === "x" ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : "";
      }
      return entities[key] || "";
    });
}

function findZipDirectory(buffer) {
  const start = Math.max(0, buffer.length - 66000);
  for (let i = buffer.length - 22; i >= start; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) return i;
  }
  throw new Error("El archivo XLSX no tiene una estructura valida.");
}

function readZipEntries(buffer) {
  const directoryOffset = findZipDirectory(buffer);
  const totalEntries = buffer.readUInt16LE(directoryOffset + 10);
  let offset = buffer.readUInt32LE(directoryOffset + 16);
  const entries = new Map();
  for (let i = 0; i < totalEntries && offset + 46 <= buffer.length; i += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.slice(offset + 46, offset + 46 + nameLength).toString("utf8").replace(/\\/g, "/");
    if (localOffset + 30 <= buffer.length && buffer.readUInt32LE(localOffset) === 0x04034b50) {
      const localNameLength = buffer.readUInt16LE(localOffset + 26);
      const localExtraLength = buffer.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      const data = buffer.slice(dataStart, dataStart + compressedSize);
      if (method === 0) entries.set(name, data.toString("utf8"));
      if (method === 8) entries.set(name, zlib.inflateRawSync(data).toString("utf8"));
    }
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function xmlTextRuns(xml) {
  const parts = [];
  const textRegex = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
  let textMatch;
  while ((textMatch = textRegex.exec(xml))) parts.push(decodeXmlText(textMatch[1]));
  return parts.length ? parts.join("") : "";
}

function readSharedStrings(entries) {
  const xml = entries.get("xl/sharedStrings.xml");
  if (!xml) return [];
  const strings = [];
  const itemRegex = /<si(?:\s[^>]*)?>[\s\S]*?<\/si>/g;
  let itemMatch;
  while ((itemMatch = itemRegex.exec(xml))) strings.push(xmlTextRuns(itemMatch[0]));
  return strings;
}

function columnIndex(column) {
  return String(column || "").toUpperCase().split("").reduce((total, char) => {
    const code = char.charCodeAt(0);
    return code >= 65 && code <= 90 ? (total * 26) + (code - 64) : total;
  }, 0) - 1;
}

function xlsxCellValue(attrs, body, sharedStrings) {
  const type = attrs.match(/\bt="([^"]+)"/)?.[1] || "";
  if (type === "inlineStr") return xmlTextRuns(body);
  const valueMatch = body.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/);
  if (!valueMatch) return xmlTextRuns(body);
  const raw = decodeXmlText(valueMatch[1]);
  if (type === "s") return sharedStrings[Number(raw)] || "";
  if (type === "b") return raw === "1" ? "TRUE" : "FALSE";
  return raw;
}

function parseWorksheetRows(xml, sharedStrings) {
  const rows = [];
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch;
  while ((rowMatch = rowRegex.exec(xml))) {
    const cells = [];
    let nextColumn = 0;
    const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let cellMatch;
    while ((cellMatch = cellRegex.exec(rowMatch[1]))) {
      const reference = cellMatch[1].match(/\br="([A-Z]+)\d+"/i);
      const idx = reference ? columnIndex(reference[1]) : nextColumn;
      cells[idx] = xlsxCellValue(cellMatch[1], cellMatch[2], sharedStrings);
      nextColumn = idx + 1;
    }
    if (cells.some((cell) => String(cell || "").trim())) rows.push(cells);
  }
  return rows;
}

function parseXlsxRows(buffer) {
  const entries = readZipEntries(buffer);
  const sharedStrings = readSharedStrings(entries);
  const sheets = [...entries.keys()]
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
    .sort((a, b) => Number(a.match(/sheet(\d+)/i)?.[1] || 0) - Number(b.match(/sheet(\d+)/i)?.[1] || 0));
  if (!sheets.length) throw new Error("El XLSX no contiene hojas de calculo legibles.");
  return sheets.flatMap((sheet) => parseWorksheetRows(entries.get(sheet), sharedStrings));
}

function splitCsvLine(line, separator) {
  const cells = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        quoted = !quoted;
      }
    } else if (char === separator && !quoted) {
      cells.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  cells.push(current);
  return cells.map((cell) => cell.trim());
}

function parseDelimited(text) {
  const clean = String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (!clean) return [];
  const lines = clean.split("\n").filter((line) => line.trim());
  const separator = ["\t", ";", ","]
    .map((sep) => ({ sep, count: splitCsvLine(lines[0], sep).length }))
    .sort((a, b) => b.count - a.count)[0].sep;
  return lines.map((line) => splitCsvLine(line, separator));
}

function keyIndex(headers, candidates, fallback) {
  const normalized = headers.map((header) => String(header || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""));
  for (const candidate of candidates) {
    const idx = normalized.findIndex((header) => header.includes(candidate));
    if (idx >= 0) return idx;
  }
  return fallback;
}

function parseCatalogRows(text, kind) {
  const rows = parseDelimited(text);
  if (!rows.length) return [];
  const headers = rows[0];
  const hasHeader = headers.some((cell) => /codigo|code|sku|accion|descripcion|mayor|final|web/i.test(cell));
  const dataRows = hasHeader ? rows.slice(1) : rows;
  const priceMayorFallback = kind === "prices" && !hasHeader && headers.length >= 6 ? 3 : 2;
  const priceFinalFallback = kind === "prices" && !hasHeader && headers.length >= 6 ? 5 : 3;
  const idx = {
    date: hasHeader ? keyIndex(headers, ["fecha", "date"], 0) : 0,
    code: hasHeader ? keyIndex(headers, ["codigo", "code", "sku"], kind === "changes" ? 1 : 0) : (kind === "changes" ? 1 : 0),
    action: hasHeader ? keyIndex(headers, ["accion", "action", "estado"], 2) : 2,
    desc: hasHeader ? keyIndex(headers, ["descripcion", "description", "nombre"], kind === "changes" ? 3 : 1) : (kind === "changes" ? 3 : 1),
    mayor: hasHeader ? keyIndex(headers, ["mayor", "wholesale"], kind === "changes" ? 4 : priceMayorFallback) : (kind === "changes" ? 4 : priceMayorFallback),
    final: hasHeader ? keyIndex(headers, ["final", "retail"], kind === "changes" ? 5 : priceFinalFallback) : (kind === "changes" ? 5 : priceFinalFallback),
    web: hasHeader ? keyIndex(headers, ["web"], 6) : 6,
    comments: hasHeader ? keyIndex(headers, ["coment", "comment", "nota"], 7) : 7
  };

  return dataRows.map((cells) => ({
    date: cells[idx.date] || "",
    code: normalizeCatalogCode(cells[idx.code]),
    action: normalizeCatalogAction(cells[idx.action]),
    description: cells[idx.desc] || "",
    mayorPrice: toCatalogNumber(cells[idx.mayor]),
    finalPrice: toCatalogNumber(cells[idx.final]),
    inWeb: /^(true|si|sí|1|x|ok|web|checked|listo)$/i.test(cells[idx.web] || ""),
    comments: cells[idx.comments] || ""
  })).filter((row) => /^[A-Z0-9][A-Z0-9._-]{1,60}$/.test(row.code));
}

function parseCatalogPriceRowsFromMatrix(rows) {
  const byCode = new Map();
  for (const cells of rows) {
    const code = normalizeCatalogCode(cells[0]);
    if (!/^TEG\d+$/i.test(code) || byCode.has(code)) continue;
    byCode.set(code, {
      date: "",
      code,
      action: "ACTUALIZAR",
      description: String(cells[1] || "").trim(),
      mayorPrice: toCatalogNumber(cells[3]),
      finalPrice: toCatalogNumber(cells[5]),
      inWeb: false,
      comments: ""
    });
  }
  return [...byCode.values()];
}

function parseCatalogPriceRowsFromXlsx(buffer) {
  return parseCatalogPriceRowsFromMatrix(parseXlsxRows(buffer));
}

function parseCatalogPriceRowsFromText(text) {
  return parseCatalogPriceRowsFromMatrix(parseDelimited(text));
}

function parseCatalogUploadRows(file, kind) {
  if (kind === "prices") {
    if (!isXlsxUpload(file)) {
      throw new Error("Para Lista de Precios sube el Excel .xlsx original de Tegnamax. No uses CSV.");
    }
    return parseCatalogPriceRowsFromXlsx(file.buffer);
  }
  if (isXlsxUpload(file)) {
    throw new Error("El archivo XLSX se usa para Lista de Precios. Para historial, sube CSV o TSV.");
  }
  return parseCatalogRows(decodeTextBuffer(file.buffer), kind);
}

function normalizeCatalogAction(value) {
  const raw = String(value || "ACTUALIZAR").trim().toUpperCase();
  if (raw.includes("AGOT")) return "AGOTADO";
  if (raw.includes("NUEV")) return "NUEVO";
  if (raw.includes("PEND")) return "PENDIENTE";
  if (raw.includes("REM")) return "REMATE";
  if (raw.includes("WEB")) return "WEB";
  return "ACTUALIZAR";
}

function parseCatalogTextChanges(text, priceList = {}) {
  let action = "PENDIENTE";
  const today = new Date().toLocaleDateString("es-EC");
  const rows = [];
  String(text || "").split(/\r?\n/).forEach((raw) => {
    const line = raw.trim();
    if (!line) return;
    const up = line.toUpperCase().replace(/:$/, "");
    if (["AGOTADO", "AGOTADOS"].includes(up)) { action = "AGOTADO"; return; }
    if (["ACTUALIZAR", "ACTUALIZADOS"].includes(up)) { action = "ACTUALIZAR"; return; }
    if (["NUEVO", "NUEVOS"].includes(up)) { action = "NUEVO"; return; }
    if (["PENDIENTE", "PENDIENTES"].includes(up)) { action = "PENDIENTE"; return; }
    if (["REMATE", "REMATES", "LIQUIDACION", "LIQUIDACION"].includes(up)) { action = "REMATE"; return; }
    const match = line.match(/[A-Z]{2,}\d+[A-Z0-9._-]*/i);
    if (!match) return;
    const code = normalizeCatalogCode(match[0]);
    const info = priceList[code] || {};
    rows.push({
      date: today,
      code,
      action,
      description: action === "AGOTADO" ? "" : (info.description || ""),
      mayorPrice: info.mayorPrice ?? null,
      finalPrice: info.finalPrice ?? null,
      inWeb: false,
      comments: line.replace(match[0], "").replace(/^[\s\-:]+/, "").trim()
    });
  });
  return rows;
}

function csvCell(value) {
  let raw = String(value ?? "");
  if (/^[=+\-@]/.test(raw)) raw = `'${raw}`;
  return `"${raw.replace(/"/g, '""')}"`;
}

async function upsertCatalogRows({ catalogId, rows, source, createdById, createChanges, updateWebState = true }) {
  let productsUpserted = 0;
  let changesCreated = 0;
  for (const row of rows) {
    const product = await prisma.catalogProduct.upsert({
      where: { catalogId_code: { catalogId, code: row.code } },
      update: {
        description: row.description || undefined,
        mayorPrice: row.mayorPrice,
        finalPrice: row.finalPrice,
        ...(updateWebState ? { inWeb: row.inWeb } : {}),
        comments: row.comments || undefined,
        lastAction: createChanges ? row.action : undefined,
        lastChangedAt: createChanges ? new Date() : undefined
      },
      create: {
        catalogId,
        code: row.code,
        description: row.description || null,
        mayorPrice: row.mayorPrice,
        finalPrice: row.finalPrice,
        inWeb: row.inWeb,
        comments: row.comments || null,
        lastAction: createChanges ? row.action : null,
        lastChangedAt: createChanges ? new Date() : null
      }
    });
    productsUpserted += 1;
    if (createChanges) {
      await prisma.catalogChange.create({
        data: {
          catalogId,
          productId: product.id,
          code: row.code,
          action: row.action,
          description: row.description || null,
          mayorPrice: row.mayorPrice,
          finalPrice: row.finalPrice,
          inWeb: row.inWeb,
          comments: row.comments || null,
          source,
          createdById
        }
      });
      changesCreated += 1;
    }
  }
  return { productsUpserted, changesCreated };
}

function catalogQuery(req) {
  const q = String(req.query.q || "").trim();
  const action = String(req.query.action || "");
  const web = String(req.query.web || "");
  const from = String(req.query.from || "");
  const to = String(req.query.to || "");
  return { q, action, web, from, to };
}

function catalogProductWhere(catalogId, filters) {
  const where = { catalogId, active: true };
  if (filters.q) {
    where.OR = [
      { code: { contains: filters.q.toUpperCase() } },
      { description: { contains: filters.q } },
      { comments: { contains: filters.q } }
    ];
  }
  if (filters.action && filters.action !== "ALL") where.lastAction = filters.action;
  if (filters.web === "ok") where.inWeb = true;
  if (filters.web === "pending") where.inWeb = false;
  return where;
}

function catalogChangeWhere(catalogId, filters) {
  const where = { catalogId, NOT: { source: "web-toggle" } };
  if (filters.q) {
    where.OR = [
      { code: { contains: filters.q.toUpperCase() } },
      { description: { contains: filters.q } },
      { comments: { contains: filters.q } }
    ];
  }
  if (filters.action && filters.action !== "ALL") where.action = filters.action;
  if (filters.web === "ok") where.inWeb = true;
  if (filters.web === "pending") where.inWeb = false;
  if (filters.from || filters.to) {
    where.createdAt = {};
    if (filters.from) where.createdAt.gte = new Date(`${filters.from}T00:00:00`);
    if (filters.to) where.createdAt.lte = new Date(`${filters.to}T23:59:59`);
  }
  return where;
}

function catalogFilterForm(catalog, filters, tab, includeDates = false, includeWeb = true) {
  return `<form method="get" action="/app/catalogs/${catalog.id}" class="catalog-filters">
    <input type="hidden" name="tab" value="${escapeHtml(tab)}">
    <label>Buscar codigo o descripcion<input name="q" value="${value(filters.q)}" placeholder="TEG01933, micro SD, cambiar imagen..."></label>
    <label>Accion<select name="action">
      ${option("ALL", "Todas", !filters.action || filters.action === "ALL")}
      ${["AGOTADO", "ACTUALIZAR", "NUEVO", "PENDIENTE", "REMATE", "WEB"].map((action) => option(action, catalogActionLabel(action), filters.action === action)).join("")}
    </select></label>
    ${includeWeb ? `<label>Web<select name="web">
      ${option("", "Todos", !filters.web)}
      ${option("pending", "Pendiente web", filters.web === "pending")}
      ${option("ok", "Web OK", filters.web === "ok")}
    </select></label>` : ""}
    ${includeDates ? `<label>Desde<input type="date" name="from" value="${value(filters.from)}"></label><label>Hasta<input type="date" name="to" value="${value(filters.to)}"></label>` : ""}
    <button class="secondary">Filtrar</button>
  </form>`;
}

function catalogWebState(value) {
  return value
    ? `<span class="catalog-web-state ok">Si esta en web</span>`
    : `<span class="catalog-web-state pending">Pendiente web</span>`;
}

function catalogWebButton({ catalogId, target, targetId, inWeb }) {
  return `<button type="button" class="web-toggle ${inWeb ? "ok" : "pending"}" data-web-toggle data-web-key="${escapeHtml(`${target}-${targetId}`)}" data-url="/app/catalogs/${catalogId}/${target}/${targetId}/web" title="${inWeb ? "Este registro ya fue aplicado en la web. Puedes devolverlo a pendiente." : "Marca este registro cuando ya lo aplicaste en la web."}">
    <span>${inWeb ? "Web OK" : "Pendiente web"}</span>
    <strong>${inWeb ? "Reabrir pendiente" : "Marcar como Web OK"}</strong>
  </button>`;
}

function catalogHistoryDeleteButton({ catalogId, changeId }) {
  return `<span class="confirm-inline" data-history-delete-wrap>
    <button type="button" class="history-delete" data-history-delete-prompt aria-expanded="false" title="Borrar este registro del historial">Borrar</button>
    <span class="history-delete-confirm" hidden aria-hidden="true">
      <small>Seguro?</small>
      <button type="button" data-history-delete data-url="/app/catalogs/${catalogId}/changes/${changeId}/delete">Eliminar</button>
      <button type="button" data-history-delete-cancel>Cancelar</button>
    </span>
  </span>`;
}

function catalogWebLinks(catalog, code) {
  if (!catalog.externalSiteUrl || !code) return "";
  const url = catalog.externalSiteUrl.replace(/\/$/, "");
  const q = encodeURIComponent(code);
  return `<div class="catalog-web-links">
    <a target="_blank" rel="noopener" href="${escapeHtml(url)}/?s=${q}">Buscar tienda</a>
    <a target="_blank" rel="noopener" href="${escapeHtml(url)}/wp-admin/edit.php?s=${q}&post_type=product">Buscar WordPress</a>
  </div>`;
}

function catalogWebToggleResponse(req, res, catalogId, inWeb, fallbackTab) {
  const returnTab = ["web", "search", "history", "prices", "overview"].includes(req.body.returnTab)
    ? req.body.returnTab
    : fallbackTab;
  const fallbackUrl = `/app/catalogs/${catalogId}?tab=${returnTab}`;
  const returnUrl = String(req.body.returnUrl || "");
  const safeReturnUrl = returnUrl.startsWith(`/app/catalogs/${catalogId}`)
    && !returnUrl.startsWith("//")
    && !/[\r\n]/.test(returnUrl)
    ? returnUrl
    : fallbackUrl;
  const payload = {
    ok: true,
    inWeb,
    stateText: inWeb ? "Si esta en web" : "Pendiente web",
    stateClass: inWeb ? "ok" : "pending",
    buttonStateText: inWeb ? "Web OK" : "Pendiente web",
    buttonActionText: inWeb ? "Reabrir pendiente" : "Marcar como Web OK",
    buttonTitle: inWeb
      ? "Este registro ya fue aplicado en la web. Puedes devolverlo a pendiente."
      : "Marca este registro cuando ya lo aplicaste en la web."
  };
  if (req.get("X-Requested-With") === "fetch" || req.accepts(["json", "html"]) === "json") {
    return res.json(payload);
  }
  return res.redirect(safeReturnUrl);
}

function wantsJson(req) {
  return req.get("X-Requested-With") === "fetch" || req.accepts(["json", "html"]) === "json";
}

function catalogTableShell(headers, rows, emptyText, extraClass = "") {
  return `<div class="catalog-table ${extraClass}">
    <div class="catalog-table-head">${headers.map((header) => `<span>${escapeHtml(header)}</span>`).join("")}</div>
    ${rows || `<p class="catalog-empty">${escapeHtml(emptyText)}</p>`}
  </div>`;
}

function catalogReportByDate(changes) {
  const rows = new Map();
  const totals = { total: 0, AGOTADO: 0, ACTUALIZAR: 0, NUEVO: 0, PENDIENTE: 0, REMATE: 0, WEB: 0, web: 0 };
  changes.forEach((change) => {
    const day = formatDate(change.createdAt);
    if (!rows.has(day)) rows.set(day, { date: day, total: 0, AGOTADO: 0, ACTUALIZAR: 0, NUEVO: 0, PENDIENTE: 0, REMATE: 0, WEB: 0, web: 0 });
    const row = rows.get(day);
    const action = change.action || "PENDIENTE";
    row.total += 1;
    totals.total += 1;
    if (row[action] !== undefined) row[action] += 1;
    if (totals[action] !== undefined) totals[action] += 1;
    if (change.inWeb) {
      row.web += 1;
      totals.web += 1;
    }
  });
  return { rows: Array.from(rows.values()), totals };
}

function catalogQuickLinks(catalog) {
  if (!catalog.externalSiteUrl) {
    return `<p class="field-hint">Configura una URL externa del catalogo para activar accesos rapidos a tienda, busqueda web o panel del cliente.</p>`;
  }
  const url = catalog.externalSiteUrl.replace(/\/$/, "");
  const encoded = encodeURIComponent(catalog.name);
  const isTegnamax = /tegnamax/i.test(`${catalog.name} ${url}`);
  if (isTegnamax) {
    return `<div class="catalog-actions-grid">
      <a class="secondary" target="_blank" rel="noopener" href="${escapeHtml(url)}/?s=${encoded}">Buscar en Tegnamax.com</a>
      <a class="secondary" target="_blank" rel="noopener" href="${escapeHtml(url)}/tienda/">Ver todos los productos</a>
      <a class="secondary" target="_blank" rel="noopener" href="${escapeHtml(url)}/wp-admin/">Panel WordPress</a>
      <a class="secondary" target="_blank" rel="noopener" href="${escapeHtml(url)}/wp-admin/edit.php?post_type=product">Lista de productos WordPress</a>
    </div>`;
  }
  return `<div class="catalog-actions-grid">
    <a class="secondary" target="_blank" rel="noopener" href="${escapeHtml(url)}">Abrir tienda</a>
    <a class="secondary" target="_blank" rel="noopener" href="${escapeHtml(url)}/?s=${encoded}">Buscar en tienda</a>
    <a class="secondary" target="_blank" rel="noopener" href="${escapeHtml(url)}/wp-admin/edit.php?post_type=product">Productos WooCommerce</a>
    <a class="secondary" target="_blank" rel="noopener" href="https://www.google.com/search?q=site:${encodeURIComponent(url)}+${encoded}">Buscar en Google</a>
  </div>`;
}

async function createServiceWithRetry(data) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return await prisma.$transaction(async (tx) => {
        const counter = await tx.appCounter.upsert({
          where: { key: "serviceNumber" },
          create: { key: "serviceNumber", value: 1 },
          update: { value: { increment: 1 } }
        });
        return tx.serviceOrder.create({
          data: {
            ...data,
            serviceNumber: createServiceNumber(counter.value - 1),
            publicReportToken: createPublicReportToken()
          }
        });
      });
    } catch (err) {
      if (err.code !== "P2002") throw err;
    }
  }
  throw new Error("No se pudo generar un numero de servicio unico.");
}

async function getService(idOrNumber) {
  return prisma.serviceOrder.findFirst({
    where: { OR: [{ id: idOrNumber }, { serviceNumber: idOrNumber }] },
    include: {
      client: true,
      branch: true,
      technicians: { include: { user: true } },
      equipment: { include: { equipment: { include: { components: true } } } },
      tasks: true,
      materials: { include: { inventoryItem: true } },
      photos: true,
      feedback: true
    }
  });
}

function parseLines(value) {
  return String(value || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function buildStorageJson(rawLines) {
  const lines = parseLines(rawLines);
  return lines.length ? JSON.stringify(lines.map((line) => ({ detalle: line }))) : null;
}

function buildChecklist(data) {
  return JSON.stringify({
    traeCargador: data.traeCargador === "true",
    bateriaOk: data.bateriaOk === "true",
    pantallaOk: data.pantallaOk === "true",
    tecladoOk: data.tecladoOk === "true",
    traeCablePoder: data.traeCablePoder === "true",
    traeMonitor: data.traeMonitor === "true",
    traeTecladoExterno: data.traeTecladoExterno === "true",
    traeMouse: data.traeMouse === "true"
  });
}

function stockStatus(total, min) {
  if (total <= 0) return `<span class="badge badge-cancelled">Agotado</span>`;
  if (total <= min) return `<span class="badge badge-in_progress">Bajo</span>`;
  return `<span class="badge badge-completed">Normal</span>`;
}

async function createIntakeNumber() {
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const counter = await prisma.appCounter.upsert({
        where: { key: `intake:${today}` },
        create: { key: `intake:${today}`, value: 1 },
        update: { value: { increment: 1 } }
      });
      return `ING-${today}-${String(counter.value).padStart(3, "0")}`;
    } catch (err) {
      if (err.code !== "P2002") throw err;
    }
  }
  throw new Error("No se pudo generar numero de ingreso.");
}

async function ensureDefaultInventoryLocation(userId) {
  const existing = await prisma.inventoryLocation.findFirst({ where: { name: "Taller Lucmatek", active: true } });
  if (existing) return existing;
  return prisma.inventoryLocation.create({
    data: { name: "Taller Lucmatek", type: "TALLER", notes: `Creado automaticamente por ${userId}` }
  });
}

async function applyInventoryMovement({ itemId, locationId, type, quantity, unitCost, reason, notes, referenceType, referenceId, createdById }) {
  return prisma.$transaction(async (tx) => {
    const current = await tx.inventoryBalance.findUnique({
      where: { itemId_locationId: { itemId, locationId } }
    });
    const before = current?.quantity || 0;
    const signedQuantity = type === "OUT" ? -Math.abs(quantity) : type === "ADJUSTMENT" ? quantity - before : Math.abs(quantity);
    const after = before + signedQuantity;
    if (after < 0) throw new Error("Stock insuficiente para registrar la salida.");

    await tx.inventoryBalance.upsert({
      where: { itemId_locationId: { itemId, locationId } },
      create: { itemId, locationId, quantity: after },
      update: { quantity: after }
    });

    return tx.inventoryMovement.create({
      data: {
        itemId,
        locationId,
        type,
        quantity: signedQuantity,
        stockBefore: before,
        stockAfter: after,
        unitCost,
        reason,
        notes,
        referenceType,
        referenceId,
        createdById
      }
    });
  });
}

router.get("/app", requireAuth, async (req, res) => {
  const serviceWhere = serviceWhereFor(req.session.user);
  const [clients, services, completed, leads] = await Promise.all([
    prisma.client.count(),
    prisma.serviceOrder.count({ where: serviceWhere }),
    prisma.serviceOrder.count({ where: { ...serviceWhere, status: "COMPLETED" } }),
    req.session.user.role === "ADMIN" ? prisma.lead.count() : Promise.resolve(0)
  ]);

  const recentServices = await prisma.serviceOrder.findMany({
    where: serviceWhere,
    take: 8,
    orderBy: { createdAt: "desc" },
    include: { client: true, branch: true }
  });

  page(req, res, "Dashboard", `<header class="page-head">
      <div><p class="eyebrow">Operacion</p><h1>Panel LucmatekOS</h1></div>
      ${canManageServices(req.session.user) ? '<a class="primary" href="/app/services/new">Nuevo servicio</a>' : ""}
    </header>
    <section class="kpis">
      <article><strong>${clients}</strong><span>Clientes</span></article>
      <article><strong>${services}</strong><span>Servicios</span></article>
      <article><strong>${completed}</strong><span>Finalizados</span></article>
      <article><strong>${leads}</strong><span>Leads web</span></article>
    </section>
    <section class="panel">
      <h2>Servicios recientes</h2>
      <div class="table">
        ${recentServices.map((s) => `<a class="table-row" href="/app/services/${s.id}">
          <span><strong>${escapeHtml(s.serviceNumber)}</strong><small>${escapeHtml(s.client.name)} / ${escapeHtml(s.branch.name)}</small></span>
          ${statusBadge(s.status)}
        </a>`).join("") || "<p>No hay servicios registrados.</p>"}
      </div>
    </section>`);
});

router.get("/app/users", requireAdmin, async (req, res) => {
  const users = await prisma.user.findMany({ orderBy: { createdAt: "desc" } });
  page(req, res, "Tecnicos", `<header class="page-head"><div><p class="eyebrow">Equipo</p><h1>Tecnicos y administradores</h1></div></header>
    <section class="split-panel">
      <form method="post" action="/app/users" class="panel stack">
        <h2>Crear perfil</h2>
        <label>Nombre completo<input name="fullName" required></label>
        <label>Email<input type="email" name="email" required></label>
        <label>Telefono<input name="phone"></label>
        <label>Rol<select name="role">
          ${option("TECHNICIAN", "Tecnico operativo", true)}
          ${option("LEAD_TECH", "Lider tecnico / jefe de trabajo", false)}
          ${option("CLIENT", "Cliente con acceso a catalogos", false)}
          ${option("ADMIN", "Admin", false)}
        </select></label>
        <p class="field-hint">El lider tecnico puede gestionar servicios. El cliente solo entra a catalogos asignados.</p>
        <label>Clave temporal<input type="password" name="password" required minlength="8"></label>
        <button class="primary">Crear tecnico</button>
      </form>
      <section class="panel">
        <h2>Usuarios</h2>
        ${users.map((u) => `<div class="list-item user-row">
          <div><strong>${escapeHtml(u.fullName)}</strong><span>${escapeHtml(u.email)} - ${roleLabel(u.role)} - ${u.active ? "Activo" : "Inactivo"}</span></div>
          <form method="post" action="/app/users/${u.id}/reset-password"><button class="secondary" type="submit">Nueva clave</button></form>
        </div>`).join("")}
      </section>
    </section>`);
});

router.post("/app/users", requireAdmin, async (req, res) => {
  try {
    const schema = z.object({
      fullName: z.string().min(2),
      email: z.string().email(),
      phone: z.string().optional(),
      role: z.enum(["ADMIN", "LEAD_TECH", "TECHNICIAN", "CLIENT"]),
      password: z.string().min(8)
    });
    const data = schema.parse(req.body);
    const { password, ...userData } = data;
    await prisma.user.create({
      data: {
        ...userData,
        passwordHash: await bcrypt.hash(password, 12)
      }
    });
    res.redirect("/app/users");
  } catch (err) {
    if (err.name === "ZodError") return res.status(400).send("Datos invalidos: " + err.issues.map(i => i.message).join(", "));
    throw err;
  }
});

router.post("/app/users/:id/reset-password", requireAdmin, async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.params.id } });
  if (!user) return res.status(404).send("Usuario no encontrado.");
  const temporaryPassword = createTemporaryPassword();
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await bcrypt.hash(temporaryPassword, 12) }
  });
  await sendMail({
    to: user.email,
    subject: "Nueva clave temporal LucmatekOS",
    html: adminPasswordResetEmail({ user, temporaryPassword })
  });
  page(req, res, "Clave temporal", `<section class="login-card">
    <h1>Clave temporal generada</h1>
    <p>Usuario: <strong>${escapeHtml(user.fullName)}</strong></p>
    <div class="secret-box">${escapeHtml(temporaryPassword)}</div>
    <p>Tambien se envio al correo del usuario si SMTP esta disponible.</p>
    <a class="primary" href="/app/users">Volver a usuarios</a>
  </section>`);
});

router.get("/app/intakes", requireAuth, async (req, res) => {
  const [intakes, branches, users] = await Promise.all([
    prisma.technicalIntake.findMany({
      orderBy: { createdAt: "desc" },
      take: 80,
      include: { client: true, branch: true, equipment: true, serviceOrder: true, createdBy: true }
    }),
    prisma.branch.findMany({ include: { client: true }, orderBy: { name: "asc" } }),
    prisma.user.findMany({ where: { active: true }, orderBy: { fullName: "asc" } })
  ]);
  const currentTechChecked = (id) => id === req.session.user.id ? "checked" : "";

  page(req, res, "Ingreso tecnico", `<header class="page-head">
      <div><p class="eyebrow">Recepcion tecnica</p><h1>Ingreso tecnico de equipos</h1><p>Registro tipo taller: cliente, seriales, checklist, apertura autorizada y orden de servicio vinculada.</p></div>
    </header>
    <section class="split-panel">
      <form method="post" action="/app/intakes" class="panel stack wide-form">
        <h2>Nuevo ingreso</h2>
        <label>Cliente/sucursal existente<select name="branchId">
          <option value="">Crear cliente nuevo o usar datos escritos abajo</option>
          ${branches.map((b) => option(b.id, `${b.client.name} / ${b.name}`, false)).join("")}
        </select></label>
        <div class="form-grid">
          <label>Cedula / RUC<input name="customerLegalId" placeholder="Opcional"></label>
          <label>Nombre cliente<input name="customerName" required></label>
          <label>Telefono<input name="customerPhone"></label>
          <label>Email<input type="email" name="customerEmail"></label>
        </div>
        <div class="form-grid">
          <label>Tipo de equipo<select name="equipmentType">${["LAPTOP", "PC", "NETWORK", "PERIPHERAL", "OTHER"].map((type) => option(type, type, type === "LAPTOP")).join("")}</select></label>
          <label>Marca<input name="brand"></label>
          <label>Modelo<input name="model"></label>
          <label>Serie principal<input name="serial"></label>
          <label>Codigo interno<input name="assetTag"></label>
          <label>Pantalla<input name="screen" placeholder="15.6, 24, N/A"></label>
        </div>
        <div class="form-grid">
          <label>CPU<input name="cpu" placeholder="Intel i5, Ryzen 5..."></label>
          <label>GPU<input name="gpu" placeholder="Integrada, RTX, Radeon..."></label>
          <label>RAM<input name="ramSummary" placeholder="16GB DDR4 x2"></label>
        </div>
        <label>Almacenamiento / discos<textarea name="storageText" placeholder="SSD NVMe 512GB S/N...\nHDD 1TB S/N..."></textarea></label>
        <label>Repuestos o piezas declaradas<textarea name="replacementText" placeholder="Cargador, mouse, teclado, memoria, disco nuevo..."></textarea></label>
        <fieldset><legend>Checklist de recepcion</legend>
          <label class="check"><input type="checkbox" name="powerOn" value="true"> Enciende al recibir</label>
          <label class="check"><input type="checkbox" name="openingApproved" value="true"> Cliente autoriza apertura del equipo</label>
          <label class="check"><input type="checkbox" name="traeCargador" value="true"> Trae cargador</label>
          <label class="check"><input type="checkbox" name="bateriaOk" value="true"> Bateria visible/operativa</label>
          <label class="check"><input type="checkbox" name="pantallaOk" value="true"> Pantalla sin novedad visible</label>
          <label class="check"><input type="checkbox" name="tecladoOk" value="true"> Teclado sin novedad visible</label>
          <label class="check"><input type="checkbox" name="traeCablePoder" value="true"> Cable de poder</label>
          <label class="check"><input type="checkbox" name="traeMonitor" value="true"> Monitor</label>
          <label class="check"><input type="checkbox" name="traeTecladoExterno" value="true"> Teclado externo</label>
          <label class="check"><input type="checkbox" name="traeMouse" value="true"> Mouse</label>
        </fieldset>
        <label>Estado fisico recibido<textarea name="physicalState" placeholder="Rayones, bisagras, tornillos, manchas, golpes, puertos, pantalla..."></textarea></label>
        <label>Accesorios declarados<textarea name="accessoriesText" placeholder="Cargador HP 65W S/N..., mouse Logitech..., maletin..."></textarea></label>
        <label>Clave/PIN entregado <input name="passwordHint" placeholder="Evita escribir claves sensibles completas si no hace falta"></label>
        ${presetSelect({ label: "Trabajo solicitado rapido", target: "[name='requestedWork']", options: serviceScopePresets })}
        <label>Trabajo solicitado<textarea name="requestedWork" required></textarea></label>
        <fieldset><legend>Tecnicos asignados a la orden</legend>
          ${users.map((u) => `<label class="check"><input type="checkbox" name="technicianIds" value="${u.id}" ${currentTechChecked(u.id)}> ${escapeHtml(u.fullName)} (${roleLabel(u.role)})</label>`).join("")}
        </fieldset>
        <button class="primary">Crear ingreso + orden de servicio</button>
      </form>
      <section class="panel table">
        <h2>Ingresos recientes</h2>
        ${intakes.map((i) => `<a class="table-row" href="${i.serviceOrder ? `/app/services/${i.serviceOrder.id}` : "#"}">
          <span><strong>${escapeHtml(i.intakeNumber)}</strong><small>${escapeHtml(i.customerName)} / ${escapeHtml(i.equipmentType)} ${escapeHtml(i.brand || "")} ${escapeHtml(i.model || "")} / S-N ${escapeHtml(i.serial || "-")}</small></span>
          <span><small>${escapeHtml(i.serviceOrder?.serviceNumber || "Sin orden")} / ${formatDate(i.createdAt)}</small></span>
        </a>`).join("") || "<p>No hay ingresos tecnicos registrados.</p>"}
      </section>
    </section>`);
});

router.post("/app/intakes", requireAuth, async (req, res) => {
  const schema = z.object({
    branchId: z.string().optional(),
    customerLegalId: optionalText(40),
    customerName: z.string().min(2).max(150),
    customerPhone: optionalText(60),
    customerEmail: z.string().email().optional().or(z.literal("")),
    equipmentType: z.enum(["PC", "LAPTOP", "NETWORK", "PERIPHERAL", "OTHER"]),
    brand: optionalText(80),
    model: optionalText(120),
    serial: optionalText(120),
    assetTag: optionalText(120),
    screen: optionalText(80),
    cpu: optionalText(140),
    gpu: optionalText(140),
    ramSummary: optionalText(140),
    storageText: optionalText(1600),
    replacementText: optionalText(1600),
    powerOn: z.string().optional(),
    openingApproved: z.string().optional(),
    traeCargador: z.string().optional(),
    bateriaOk: z.string().optional(),
    pantallaOk: z.string().optional(),
    tecladoOk: z.string().optional(),
    traeCablePoder: z.string().optional(),
    traeMonitor: z.string().optional(),
    traeTecladoExterno: z.string().optional(),
    traeMouse: z.string().optional(),
    physicalState: optionalText(1800),
    accessoriesText: optionalText(1800),
    passwordHint: optionalText(180),
    requestedWork: z.string().min(4).max(2200),
    technicianIds: z.union([z.string(), z.array(z.string())]).optional()
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Datos de ingreso tecnico invalidos.");
  const data = parsed.data;

  let branch = data.branchId ? await prisma.branch.findUnique({ where: { id: data.branchId }, include: { client: true } }) : null;
  if (!branch) {
    const client = await prisma.client.create({
      data: {
        type: "PERSON",
        name: data.customerName.trim(),
        legalId: data.customerLegalId || null,
        phone: data.customerPhone || null,
        email: nullable(data.customerEmail),
        branches: { create: { name: "Matriz", phone: data.customerPhone || null, email: nullable(data.customerEmail) } }
      },
      include: { branches: true }
    });
    branch = { ...client.branches[0], client };
  }

  const intakeNumber = await createIntakeNumber();
  const techIds = data.technicianIds ? (Array.isArray(data.technicianIds) ? data.technicianIds : [data.technicianIds]) : [req.session.user.id];
  const service = await createServiceWithRetry({
    clientId: branch.clientId,
    branchId: branch.id,
    scope: data.requestedWork,
    createdById: req.session.user.id,
    technicians: { create: [...new Set(techIds)].map((userId) => ({ userId })) }
  });

  const equipment = await prisma.equipment.create({
    data: {
      branchId: branch.id,
      type: data.equipmentType,
      brand: data.brand || null,
      model: data.model || null,
      serial: data.serial || null,
      assetTag: data.assetTag || null,
      notes: data.physicalState || null
    }
  });

  const components = [
    data.cpu ? { category: "CPU", name: data.cpu } : null,
    data.gpu ? { category: "GPU", name: data.gpu } : null,
    data.ramSummary ? { category: "RAM", name: data.ramSummary } : null,
    data.screen ? { category: "MONITOR", name: `Pantalla ${data.screen}`, capacity: data.screen } : null,
    ...parseLines(data.storageText).map((line) => ({ category: "STORAGE", name: line })),
    ...parseLines(data.accessoriesText).map((line) => ({ category: "OTHER", name: line }))
  ].filter(Boolean);
  if (components.length) {
    await prisma.component.createMany({ data: components.map((component) => ({ equipmentId: equipment.id, ...component })) });
  }

  await prisma.serviceEquipment.create({
    data: {
      serviceOrderId: service.id,
      equipmentId: equipment.id,
      serialVerified: Boolean(data.serial),
      checkedById: req.session.user.id,
      checkedAt: new Date(),
      receivedState: data.physicalState || null,
      notes: data.accessoriesText || null
    }
  });

  await prisma.technicalIntake.create({
    data: {
      intakeNumber,
      status: "LINKED_TO_SERVICE",
      clientId: branch.clientId,
      branchId: branch.id,
      equipmentId: equipment.id,
      serviceOrderId: service.id,
      createdById: req.session.user.id,
      customerLegalId: data.customerLegalId || null,
      customerName: data.customerName.trim(),
      customerPhone: data.customerPhone || null,
      customerEmail: nullable(data.customerEmail),
      equipmentType: data.equipmentType,
      brand: data.brand || null,
      model: data.model || null,
      serial: data.serial || null,
      assetTag: data.assetTag || null,
      powerOn: data.powerOn === "true",
      openingApproved: data.openingApproved === "true",
      passwordHint: data.passwordHint || null,
      physicalState: data.physicalState || null,
      accessoriesText: data.accessoriesText || null,
      requestedWork: data.requestedWork,
      ramSummary: data.ramSummary || null,
      storageJson: buildStorageJson(data.storageText),
      cpu: data.cpu || null,
      gpu: data.gpu || null,
      screen: data.screen || null,
      replacementJson: buildStorageJson(data.replacementText),
      checklistJson: buildChecklist(data)
    }
  });

  res.redirect(`/app/services/${service.id}`);
});

router.get("/app/inventory", requireAuth, async (req, res) => {
  await ensureDefaultInventoryLocation(req.session.user.id);
  const [items, locations, movements, branches] = await Promise.all([
    prisma.inventoryItem.findMany({
      orderBy: { name: "asc" },
      include: { balances: { include: { location: true } } }
    }),
    prisma.inventoryLocation.findMany({ where: { active: true }, orderBy: { name: "asc" }, include: { branch: { include: { client: true } } } }),
    prisma.inventoryMovement.findMany({ orderBy: { createdAt: "desc" }, take: 30, include: { item: true, location: true, createdBy: true } }),
    prisma.branch.findMany({ orderBy: { name: "asc" }, include: { client: true } })
  ]);
  const itemOptions = items.map((item) => option(item.id, `${item.sku} / ${item.name}`, false)).join("");
  const locationOptions = locations.map((location) => option(location.id, `${location.name}${location.branch ? ` / ${location.branch.client.name}` : ""}`, false)).join("");
  const branchOptions = branches.map((branch) => option(branch.id, `${branch.client.name} / ${branch.name}`, false)).join("");

  page(req, res, "Inventario", `<header class="page-head">
      <div><p class="eyebrow">Stock tecnico</p><h1>Inventario Lucmatek</h1><p>Materiales, repuestos, movimientos y consumo conectado a servicios.</p></div>
      <div class="head-actions"><a class="secondary" href="/app/services">Servicios</a></div>
    </header>
    <section class="kpis">
      <article><strong>${items.length}</strong><span>Items</span></article>
      <article><strong>${items.filter((item) => item.balances.reduce((sum, b) => sum + b.quantity, 0) <= item.stockMin).length}</strong><span>Stock bajo</span></article>
      <article><strong>${locations.length}</strong><span>Ubicaciones</span></article>
      <article><strong>${movements.length}</strong><span>Movimientos recientes</span></article>
    </section>
    <section class="split-panel">
      <section class="panel table">
        <h2>Stock actual</h2>
        ${items.map((item) => {
          const total = item.balances.reduce((sum, balance) => sum + balance.quantity, 0);
          return `<div class="table-row">
            <span><strong>${escapeHtml(item.sku)} / ${escapeHtml(item.name)}</strong><small>${escapeHtml(item.category || "General")} / Min ${item.stockMin} ${escapeHtml(item.unit)}</small></span>
            <span>${stockStatus(total, item.stockMin)} <strong>${total} ${escapeHtml(item.unit)}</strong></span>
          </div>`;
        }).join("") || "<p>Sin items de inventario.</p>"}
      </section>
      <section class="panel stack">
        <h2>Movimiento rapido</h2>
        <form method="post" action="/app/inventory/movements" class="stack">
          <label>Item<select name="itemId" required>${itemOptions}</select></label>
          <label>Ubicacion<select name="locationId" required>${locationOptions}</select></label>
          <label>Tipo<select name="type">${option("IN", "Entrada", true)}${option("OUT", "Salida", false)}${option("ADJUSTMENT", "Ajuste a cantidad exacta", false)}</select></label>
          <label>Cantidad<input type="number" step="0.01" min="0" name="quantity" required></label>
          <label>Costo unitario<input type="number" step="0.01" min="0" name="unitCost"></label>
          <label>Motivo<input name="reason" placeholder="Compra, consumo, ajuste, devolucion"></label>
          <label>Notas<textarea name="notes"></textarea></label>
          <button class="primary">Registrar movimiento</button>
        </form>
      </section>
    </section>
    <section class="split-panel">
      <form method="post" action="/app/inventory/items" class="panel stack">
        <h2>Nuevo item</h2>
        <label>SKU<input name="sku" required placeholder="TERM-PASTA-001"></label>
        <label>Nombre<input name="name" required placeholder="Pasta termica premium"></label>
        <label>Categoria<input name="category" placeholder="Consumible, repuesto, cableado"></label>
        <label>Unidad<input name="unit" value="u"></label>
        <label>Stock minimo<input type="number" step="0.01" name="stockMin" value="1"></label>
        <label>Costo unitario<input type="number" step="0.01" name="unitCost"></label>
        <label>Stock inicial<input type="number" step="0.01" min="0" name="initialQuantity" placeholder="Opcional"></label>
        <label>Ubicacion inicial<select name="initialLocationId"><option value="">Taller Lucmatek</option>${locationOptions}</select></label>
        <label>Proveedor<input name="supplier"></label>
        <label>Notas<textarea name="notes"></textarea></label>
        <button class="primary">Crear item</button>
      </form>
      <form method="post" action="/app/inventory/locations" class="panel stack">
        <h2>Nueva ubicacion</h2>
        <label>Nombre<input name="name" required placeholder="Taller Lucmatek, Mochila Lucas, Bodega Norte"></label>
        <label>Tipo<input name="type" value="TALLER"></label>
        <label>Sucursal vinculada<select name="branchId"><option value="">Sin sucursal especifica</option>${branchOptions}</select></label>
        <label>Direccion<input name="address"></label>
        <label>Notas<textarea name="notes"></textarea></label>
        <button class="primary">Crear ubicacion</button>
      </form>
    </section>
    <section class="panel table">
      <h2>Historial reciente</h2>
      ${movements.map((m) => `<div class="table-row">
        <span><strong>${escapeHtml(m.type)} / ${escapeHtml(m.item.name)}</strong><small>${escapeHtml(m.location.name)} / ${escapeHtml(m.reason || "-")} / ${formatDate(m.createdAt)}</small></span>
        <span>${m.quantity > 0 ? "+" : ""}${m.quantity} | ${m.stockBefore} -> ${m.stockAfter}</span>
      </div>`).join("") || "<p>Sin movimientos.</p>"}
    </section>`);
});

router.post("/app/inventory/items", requireAuth, requireServiceManager, async (req, res) => {
  const parsed = z.object({
    sku: z.string().min(2).max(80),
    name: z.string().min(2).max(160),
    category: optionalText(80),
    unit: z.string().min(1).max(30),
    stockMin: optionalNumber(z.coerce.number().min(0).max(100000)),
    unitCost: optionalNumber(z.coerce.number().min(0).max(100000)),
    initialQuantity: optionalNumber(z.coerce.number().min(0).max(100000)),
    initialLocationId: optionalText(80),
    supplier: optionalText(160),
    notes: optionalText(1200)
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Datos de inventario invalidos.");
  const item = await prisma.inventoryItem.create({
    data: {
      sku: parsed.data.sku.trim().toUpperCase(),
      name: parsed.data.name.trim(),
      category: parsed.data.category,
      unit: parsed.data.unit,
      stockMin: parsed.data.stockMin ?? 0,
      unitCost: parsed.data.unitCost ?? null,
      supplier: parsed.data.supplier,
      notes: parsed.data.notes,
      createdById: req.session.user.id
    }
  });
  if (parsed.data.initialQuantity && parsed.data.initialQuantity > 0) {
    const defaultLocation = parsed.data.initialLocationId
      ? { id: parsed.data.initialLocationId }
      : await ensureDefaultInventoryLocation(req.session.user.id);
    await applyInventoryMovement({
      itemId: item.id,
      locationId: defaultLocation.id,
      type: "IN",
      quantity: parsed.data.initialQuantity,
      unitCost: parsed.data.unitCost ?? null,
      reason: "Stock inicial",
      createdById: req.session.user.id
    });
  }
  res.redirect("/app/inventory");
});

router.post("/app/inventory/locations", requireAuth, requireServiceManager, async (req, res) => {
  const parsed = z.object({
    name: z.string().min(2).max(160),
    type: z.string().min(2).max(80),
    branchId: optionalText(80),
    address: optionalText(240),
    notes: optionalText(1200)
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Datos de ubicacion invalidos.");
  await prisma.inventoryLocation.create({ data: { ...parsed.data, branchId: parsed.data.branchId || null } });
  res.redirect("/app/inventory");
});

router.post("/app/inventory/movements", requireAuth, async (req, res) => {
  const parsed = z.object({
    itemId: z.string().min(1),
    locationId: z.string().min(1),
    type: z.enum(["IN", "OUT", "ADJUSTMENT"]),
    quantity: z.coerce.number().min(0).max(100000),
    unitCost: optionalNumber(z.coerce.number().min(0).max(100000)),
    reason: optionalText(160),
    notes: optionalText(1200)
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Movimiento invalido.");
  try {
    await applyInventoryMovement({
      ...parsed.data,
      createdById: req.session.user.id
    });
  } catch (error) {
    return res.status(400).send(error.message);
  }
  res.redirect("/app/inventory");
});

router.get("/app/catalogs", requireAuth, async (req, res) => {
  const where = canSeeAllCatalogs(req.session.user)
    ? { active: true }
    : { active: true, access: { some: { userId: req.session.user.id, active: true } } };
  const [catalogs, clients] = await Promise.all([
    prisma.catalog.findMany({
      where,
      orderBy: { updatedAt: "desc" },
      include: {
        client: true,
        products: { select: { id: true } },
        changes: { select: { id: true } },
        access: { include: { user: true } }
      }
    }),
    canSeeAllCatalogs(req.session.user)
      ? prisma.client.findMany({ orderBy: { name: "asc" } })
      : []
  ]);
  if (req.session.user.role === "CLIENT" && catalogs.length === 1) {
    return res.redirect(`/app/catalogs/${catalogs[0].id}?tab=process`);
  }
  const clientOnly = req.session.user.role === "CLIENT";

  page(req, res, "Catalogos cliente", `<header class="page-head">
      <div><p class="eyebrow">Control comercial</p><h1>${clientOnly ? "Tus catalogos asignados" : "Catalogos de clientes"}</h1><p>${clientOnly ? "Solo veras los catalogos que Lucmatek te asigno." : "Controla productos, agotados, actualizaciones, remates, estado web y reportes por cliente."}</p></div>
    </header>
    ${clientOnly ? "" : `<section class="catalog-guide">
      <article><strong>1. Crear acceso</strong><span>Como admin creas el usuario cliente y le asignas un catalogo con permiso de revisar o cargar cambios.</span></article>
      <article><strong>2. Cliente carga cambios</strong><span>El cliente entra solo a sus catalogos. Puede pegar listas por bloques, importar CSV o buscar productos segun su permiso.</span></article>
      <article><strong>3. Lucmatek marca Web</strong><span>Cuando el cambio ya fue aplicado en la tienda, se marca como Web OK y queda en historial.</span></article>
    </section>`}
    ${req.session.user.role === "ADMIN" ? `<section class="panel">
      <form method="post" action="/app/catalogs" class="settings-grid">
        <label>Cliente<select name="clientId" required>${clients.map((client) => option(client.id, client.name, false)).join("")}</select></label>
        <label>Nombre del catalogo<input name="name" required placeholder="Tegnamax - productos web"></label>
        <label>URL externa<input name="externalSiteUrl" placeholder="https://tegnamax.com"></label>
        <label>Descripcion<input name="description" placeholder="Control de cambios para tienda, productos o lista de precios"></label>
        <button class="primary">Crear catalogo</button>
      </form>
    </section>` : ""}
    <section class="kpis">
      <article><strong>${catalogs.length}</strong><span>Catalogos</span></article>
      <article><strong>${catalogs.reduce((sum, c) => sum + c.products.length, 0)}</strong><span>Productos registrados</span></article>
      <article><strong>${catalogs.reduce((sum, c) => sum + c.changes.length, 0)}</strong><span>Cambios historicos</span></article>
    </section>
    <section class="panel table">
      <h2>Catalogos disponibles</h2>
      ${catalogs.map((catalog) => `<a class="table-row" href="/app/catalogs/${catalog.id}">
        <span><strong>${escapeHtml(catalog.name)}</strong><small>${escapeHtml(catalog.client.name)} / ${catalog.products.length} productos / ${catalog.changes.length} cambios</small></span>
        <span><small>${catalog.access.length} acceso(s) / ${formatDate(catalog.updatedAt)}</small></span>
      </a>`).join("") || "<p>No hay catalogos disponibles.</p>"}
    </section>`);
});

router.post("/app/catalogs", requireAuth, requireServiceManager, async (req, res) => {
  const parsed = z.object({
    clientId: z.string().min(1),
    name: z.string().min(2).max(160),
    externalSiteUrl: optionalText(240),
    description: optionalText(800)
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Datos de catalogo invalidos.");
  const catalog = await prisma.catalog.create({ data: parsed.data });
  res.redirect(`/app/catalogs/${catalog.id}`);
});

router.get("/app/catalogs/:id", requireAuth, requireCatalogAccess, async (req, res) => {
  const filters = catalogQuery(req);
  const tab = ["overview", "process", "search", "history", "report", "prices", "web", "access"].includes(req.query.tab)
    ? req.query.tab
    : "process";
  const stableHistoryFilters = ["history", "web"].includes(tab)
    ? { ...filters, web: "" }
    : filters;
  const isAdmin = req.session.user.role === "ADMIN";
  const [catalog, users, counts, products, changes, batches] = await Promise.all([
    loadCatalogForUser(req, req.params.id, {
      access: { include: { user: true } },
      client: true,
      _count: { select: { products: true, changes: true } }
    }),
    isAdmin ? prisma.user.findMany({ where: { active: true }, orderBy: { fullName: "asc" } }) : [],
    Promise.all([
      prisma.catalogProduct.count({ where: { catalogId: req.params.id, active: true } }),
      prisma.catalogChange.count({ where: catalogChangeWhere(req.params.id, {}) }),
      prisma.catalogProduct.count({ where: { catalogId: req.params.id, active: true, lastAction: "AGOTADO" } }),
      prisma.catalogProduct.count({ where: { catalogId: req.params.id, active: true, lastAction: "ACTUALIZAR" } }),
      prisma.catalogProduct.count({ where: { catalogId: req.params.id, active: true, lastAction: "NUEVO" } }),
      prisma.catalogProduct.count({ where: { catalogId: req.params.id, active: true, inWeb: true } }),
      prisma.catalogProduct.count({ where: { catalogId: req.params.id, active: true, inWeb: false } })
    ]),
    prisma.catalogProduct.findMany({
      where: catalogProductWhere(req.params.id, filters),
      orderBy: [{ lastChangedAt: "desc" }, { code: "asc" }],
      take: tab === "prices" ? 220 : 140
    }),
    prisma.catalogChange.findMany({
      where: catalogChangeWhere(req.params.id, stableHistoryFilters),
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: tab === "report" ? 2000 : 220,
      include: { createdBy: true }
    }),
    prisma.catalogImportBatch.findMany({
      where: { catalogId: req.params.id },
      orderBy: { createdAt: "desc" },
      take: 12,
      include: { createdBy: true }
    })
  ]);
  const canEdit = canEditCatalog(req.session.user, catalog);
  const currentTab = !canEdit && tab === "process" ? "search" : tab;
  const canMarkWeb = canMarkCatalogWeb(req.session.user, catalog);
  const canDeleteHistory = canDeleteCatalogHistory(req.session.user, catalog);
  const role = userCatalogRole(req.session.user, catalog);
  const [totalProducts, totalChanges, agotados, actualizar, nuevos, webOk, webPending] = counts;
  const priceMap = Object.fromEntries(products.map((product) => [product.code, product]));
  const header = `<section class="catalog-console">
      <div class="catalog-topbar">
        <div class="catalog-brand"><strong>${escapeHtml(catalog.name)}</strong><span>${escapeHtml(catalog.client.name)} / ${escapeHtml(catalogRoleLabel(role))}</span></div>
        <div class="catalog-counters">
          <article><strong>${totalProducts}</strong><span>Total</span></article>
          <article><strong>${agotados}</strong><span>Agotados</span></article>
          <article><strong>${actualizar}</strong><span>Actualizar</span></article>
          <article><strong>${nuevos}</strong><span>Nuevos</span></article>
          <article><strong>${webOk}</strong><span>Web OK</span></article>
          <article><strong>${webPending}</strong><span>Pend. web</span></article>
        </div>
        <div class="catalog-exit"><a class="secondary" href="/app/catalogs">Catalogos</a></div>
      </div>
      ${catalogTabs(catalog.id, currentTab, canEdit, isAdmin)}
    </section>
    <header class="page-head catalog-head">
      <div><p class="eyebrow">Control comercial</p><h1>${escapeHtml(catalog.name)}</h1><p>${escapeHtml(catalogClientHelp(role, canEdit))}</p></div>
      <div class="head-actions">
        <a class="secondary" href="/app/catalogs/${catalog.id}/export/products">Exportar lista</a>
        <a class="secondary" href="/app/catalogs/${catalog.id}/export/changes">Exportar historial</a>
        ${catalog.externalSiteUrl ? `<a class="secondary" target="_blank" rel="noopener" href="${escapeHtml(catalog.externalSiteUrl)}">Abrir web</a>` : ""}
      </div>
    </header>`;

  const productRows = products.map((product) => `<div class="catalog-table-row">
    <div><strong>${escapeHtml(product.code)}</strong><small>${escapeHtml(product.description || "Sin descripcion")}</small></div>
    <span data-label="Mayor">${money(product.mayorPrice)}</span>
    <span data-label="Final">${money(product.finalPrice)}</span>
    <span data-label="Accion">${catalogActionBadge(product.lastAction)}</span>
    <span data-label="Web">${catalogWebState(product.inWeb)}</span>
    <div class="row-actions catalog-row-actions catalog-row-actions-products">
      ${catalogWebLinks(catalog, product.code)}
      ${canMarkWeb ? catalogWebButton({ catalogId: catalog.id, target: "products", targetId: product.id, inWeb: product.inWeb }) : ""}
    </div>
  </div>`).join("");
  const changeRows = changes.map((change) => `<div class="catalog-table-row">
    <div><strong>${escapeHtml(change.code)}</strong><small>${escapeHtml(change.description || priceMap[change.code]?.description || "-")} ${change.comments ? `/ ${escapeHtml(change.comments)}` : ""}</small></div>
    <span data-label="Accion">${catalogActionBadge(change.action)}</span>
    <span data-label="Web">${catalogWebState(change.inWeb)}</span>
    <span data-label="Fecha">${formatDate(change.createdAt)}</span>
    <span data-label="Usuario">${escapeHtml(change.createdBy?.fullName || "Sistema")}</span>
    <div class="row-actions catalog-row-actions catalog-row-actions-history">
      ${catalogWebLinks(catalog, change.code)}
      ${canMarkWeb ? catalogWebButton({ catalogId: catalog.id, target: "changes", targetId: change.id, inWeb: change.inWeb }) : ""}
      ${canDeleteHistory ? catalogHistoryDeleteButton({ catalogId: catalog.id, changeId: change.id }) : ""}
    </div>
  </div>`).join("");
  const report = catalogReportByDate(changes);
  const reportRows = report.rows.map((row) => `<div class="catalog-report-row">
    <strong>${escapeHtml(row.date)}</strong>
    <span>${row.total}</span>
    <span>${row.AGOTADO || "-"}</span>
    <span>${row.ACTUALIZAR || "-"}</span>
    <span>${row.NUEVO || "-"}</span>
    <span>${row.PENDIENTE || "-"}</span>
    <span>${row.REMATE || "-"}</span>
    <span>${row.web || "-"}</span>
  </div>`).join("");
  const exportParams = new URLSearchParams();
  if (filters.q) exportParams.set("q", filters.q);
  if (filters.action) exportParams.set("action", filters.action);
  if (filters.web && !["history", "web"].includes(currentTab)) exportParams.set("web", filters.web);
  if (filters.from) exportParams.set("from", filters.from);
  if (filters.to) exportParams.set("to", filters.to);
  const exportQuery = exportParams.toString();

  const tabContent = {
    overview: `<section class="split-panel">
      <section class="panel">
        <h2>Como se usa este catalogo</h2>
        <div class="catalog-guide compact">
          <article><strong>Procesar</strong><span>Pega bloques con AGOTADOS, ACTUALIZAR, NUEVOS, PENDIENTES o REMATES.</span></article>
          <article><strong>Buscar</strong><span>Encuentra un codigo y revisa precio, historial y estado web.</span></article>
          <article><strong>Web</strong><span>Marca cada cambio como Web OK cuando ya lo actualizaste en la tienda.</span></article>
        </div>
      </section>
      <section class="panel table">
        <h2>Ultimas importaciones</h2>
        ${batches.map((batch) => `<div class="table-row"><span><strong>${escapeHtml(batch.kind)}</strong><small>${escapeHtml(batch.fileName || "Carga manual")} / ${batch.totalRows} filas / ${batch.productsUpserted} productos</small></span><span><small>${formatDate(batch.createdAt)}</small></span></div>`).join("") || "<p>Sin importaciones registradas.</p>"}
      </section>
    </section>
    <section class="panel catalog-results"><div class="catalog-section-title"><h2>Actividad reciente</h2><a class="secondary" href="/app/catalogs/${catalog.id}?tab=history">Ver historial completo</a></div>${catalogTableShell(["Cambio", "Accion", "Web", "Fecha", "Usuario", ""], changeRows, "Sin historial.")}</section>`,
    process: canEdit ? `<section class="split-panel">
      <form method="post" action="/app/catalogs/${catalog.id}/process-text" class="panel stack catalog-process-card">
        <h2>Procesar Cambios de Inventario</h2>
        <p class="field-hint">Pega el texto con los codigos. Escribe el encabezado de accion en su propia linea.</p>
        <textarea name="changesText" required placeholder="AGOTADOS:\nTEG01933\nTEG00845\n\nACTUALIZAR:\nTEG01444 cambiar imagen\nTEG00093\n\nNUEVOS:\nTEG02000"></textarea>
        <div class="row-actions left"><button class="primary">Procesar Codigos</button><button class="secondary" type="reset">Limpiar</button></div>
      </form>
      <aside class="panel stack catalog-help-card">
        <h2>Encabezados validos</h2>
        <div class="catalog-action-help">
          <span>${catalogActionBadge("AGOTADO")}<small>Sin desc/precio</small></span>
          <span>${catalogActionBadge("ACTUALIZAR")}<small>Actualiza info</small></span>
          <span>${catalogActionBadge("NUEVO")}<small>Nuevo producto</small></span>
          <span>${catalogActionBadge("PENDIENTE")}<small>Pendiente</small></span>
          <span>${catalogActionBadge("REMATE")}<small>Remates / liquidacion</small></span>
        </div>
        <p class="field-hint">Comentarios despues del codigo: <code>TEG00789 - Cambiar imagen</code></p>
        ${totalProducts ? "" : `<div class="catalog-warning"><strong>Sin lista de precios</strong><span>Ve a Lista de Precios y carga el XLSX original de Tegnamax o un CSV/TSV exportado desde Excel.</span></div>`}
      </aside>
      <form method="post" action="/app/catalogs/${catalog.id}/products" class="panel stack">
        <h2>Producto manual</h2>
        <label>Codigo / SKU<input name="code" required placeholder="TEG01444"></label>
        <label>Descripcion<input name="description"></label>
        <div class="form-grid"><label>Mayor c/IVA<input name="mayorPrice" type="number" step="0.01" min="0"></label><label>Final c/IVA<input name="finalPrice" type="number" step="0.01" min="0"></label></div>
        <label class="check"><input type="checkbox" name="inWeb" value="true"> Ya esta actualizado en web</label>
        <label>Comentarios<textarea name="comments"></textarea></label>
        <button class="primary">Guardar producto</button>
      </form>
    </section>` : `<section class="panel"><h2>Sin permiso de carga</h2><p>Tu acceso actual permite revisar, buscar y exportar, pero no modificar este catalogo.</p></section>`,
    search: `<section class="panel"><div class="catalog-section-title"><h2>Buscar Producto</h2><span>Lista de Precios + historial del codigo</span></div>${catalogFilterForm(catalog, filters, "search")} ${catalogTableShell(["Producto", "Mayor c/IVA", "Final c/IVA", "Accion", "Web", ""], productRows, "No hay productos que coincidan con la busqueda.", "catalog-results")}</section>`,
    history: `<section class="panel"><div class="catalog-section-title"><h2>Historial Completo</h2><div class="head-actions"><a class="secondary" href="/app/catalogs/${catalog.id}/export/changes${exportQuery ? `?${escapeHtml(exportQuery)}` : ""}">Exportar CSV</a>${canEdit ? `<a class="secondary" href="/app/catalogs/${catalog.id}?tab=prices">Importar CSV/TSV</a>` : ""}</div></div>${catalogFilterForm(catalog, { ...filters, web: "" }, "history", true, false)}${catalogTableShell(["Cambio", "Accion", "Web", "Fecha", "Usuario", ""], changeRows, "No hay historial que coincida con los filtros.", "catalog-results")}</section>`,
    report: `<section class="panel"><div class="catalog-section-title"><h2>Reporte de Gestion</h2><div class="head-actions"><a class="secondary" href="/app/catalogs/${catalog.id}/export/changes${exportQuery ? `?${escapeHtml(exportQuery)}` : ""}">Exportar datos del reporte</a><button class="secondary" onclick="window.print()">Imprimir / PDF</button></div></div><p class="field-hint">Filtra por fecha o accion y genera el resumen operativo para el cliente.</p><div class="catalog-report-grid">
        <article><strong>${report.totals.total || totalChanges}</strong><span>Total cambios</span></article>
        <article><strong>${new Set(changes.map((change) => change.code)).size}</strong><span>Prod. unicos</span></article>
        <article><strong>${agotados}</strong><span>Productos agotados</span></article>
        <article><strong>${actualizar}</strong><span>Productos por actualizar</span></article>
        <article><strong>${nuevos}</strong><span>Nuevos</span></article>
        <article><strong>${webPending}</strong><span>Pendientes de web</span></article>
        <article><strong>${report.totals.web}</strong><span>Web OK en rango</span></article>
        <article><strong>${report.rows.length}</strong><span>Dias con actividad</span></article>
      </div>${catalogFilterForm(catalog, filters, "report", true)}
      <div class="catalog-report-table">
        <div class="catalog-report-head"><span>Fecha</span><span>Total</span><span>Agot.</span><span>Actual.</span><span>Nuevos</span><span>Pend.</span><span>Rem.</span><span>Web</span></div>
        ${reportRows || `<p class="catalog-empty">Sin registros en el rango seleccionado.</p>`}
      </div></section>`,
    prices: `<section class="split-panel">
      ${canEdit ? `<form method="post" action="/app/catalogs/${catalog.id}/import-price-list" enctype="multipart/form-data" class="panel stack">
        <h2>Lista de Precios</h2>
        <p class="field-hint">Sube el Excel original .xlsx de Tegnamax. No se adivinan encabezados: A=Codigo, B=Descripcion, D=Mayor c/IVA y F=Final c/IVA.</p>
        <input type="file" name="file" accept=".xlsx" required>
        <button class="primary">Importar lista de precios</button>
      </form>
      <form method="post" action="/app/catalogs/${catalog.id}/import-changes" enctype="multipart/form-data" class="panel stack">
        <h2>Importar Historial</h2>
        <p class="field-hint">Columnas: Fecha, Codigo, Accion, Descripcion, Mayor, Final, Web, Comentarios.</p>
        <input type="file" name="file" accept=".csv,.tsv,.txt" required>
        <button class="primary">Importar historial CSV/TSV</button>
      </form>` : `<section class="panel"><h2>Lista de Precios</h2><p>Tu acceso actual permite revisar y exportar la lista, pero no importarla.</p></section>`}
      <section class="panel full-span"><div class="catalog-section-title"><h2>Productos cargados</h2><a class="secondary" href="/app/catalogs/${catalog.id}/export/products">Exportar lista</a></div>${catalogFilterForm(catalog, filters, "prices")}${catalogTableShell(["Producto", "Mayor c/IVA", "Final c/IVA", "Accion", "Web", ""], productRows, "No hay productos cargados en la lista de precios.", "catalog-results")}</section>
    </section>`,
    web: `<section class="split-panel"><section class="panel"><h2>Buscar en Tegnamax.com</h2><p class="field-hint">Trabaja sobre la misma cola de cambios. Al marcar Web OK, el codigo no se mueve ni desaparece.</p>${catalogQuickLinks(catalog)}</section><section class="panel"><div class="catalog-section-title"><h2>Cola de trabajo web</h2><span>El estado Web se marca por fila y no filtra ni mueve tu lista de trabajo.</span></div>${catalogFilterForm(catalog, { ...filters, web: "" }, "web", true, false)}${catalogTableShell(["Cambio", "Accion", "Web", "Fecha", "Usuario", ""], changeRows, "No hay cambios en la cola con esos filtros.", "catalog-results")}</section></section>`,
    access: isAdmin ? `<section class="split-panel">
      <form method="post" action="/app/catalogs/${catalog.id}/client-user" class="panel stack">
        <h2>Crear cliente para este catalogo</h2>
        <p class="field-hint">Este usuario entrara directo a su catalogo asignado y no vera clientes, servicios, tecnicos, leads ni correos.</p>
        <label>Nombre completo<input name="fullName" required placeholder="Tegnamax Operaciones"></label>
        <label>Email<input type="email" name="email" required placeholder="operaciones@cliente.com"></label>
        <label>Telefono<input name="phone"></label>
        <label>Clave temporal<input type="password" name="password" required minlength="8"></label>
        <label>Permiso<select name="role">${option("EDITOR", "Procesar, subir precios y reportar", true)}${option("VIEWER", "Solo revisar y exportar", false)}${option("OWNER", "Procesar, reportar y marcar Web OK", false)}</select></label>
        <button class="primary">Crear y asignar acceso</button>
      </form>
      <section class="panel">
      <h2>Accesos del cliente</h2>
      <p class="field-hint">Asigna aqui usuarios ya existentes. Para clientes externos usa rol Cliente y permiso Editor si deben cargar listas/procesar.</p>
      <form method="post" action="/app/catalogs/${catalog.id}/access" class="settings-grid">
        <label>Usuario<select name="userId" required>${users.map((user) => option(user.id, `${user.fullName} / ${user.email} / ${roleLabel(user.role)}`, false)).join("")}</select></label>
        <label>Permiso<select name="role">${option("VIEWER", "Solo revisar", true)}${option("EDITOR", "Procesar, subir precios y reportar", false)}${option("OWNER", "Procesar, reportar y marcar Web OK", false)}</select></label>
        <button class="primary">Asignar acceso</button>
      </form>
      <div class="inline-list">${catalog.access.map((entry) => `<div class="list-item user-row"><div><strong>${escapeHtml(entry.user.fullName)}</strong><span>${escapeHtml(entry.user.email)} / ${escapeHtml(catalogRoleLabel(entry.role))} / Web OK: ${entry.role === "OWNER" ? "Permitido" : "No"} / ${entry.active ? "Activo" : "Inactivo"}</span></div><form method="post" action="/app/catalogs/${catalog.id}/access/${entry.userId}/toggle"><button class="secondary">${entry.active ? "Desactivar" : "Activar"}</button></form></div>`).join("") || "<p>Sin usuarios asignados.</p>"}</div>
      </section>
    </section>` : `<section class="panel"><h2>Accesos</h2><p>No tienes permiso para administrar accesos.</p></section>`
  }[currentTab];

  page(req, res, catalog.name, `${header}${tabContent}`);
});

router.post("/app/catalogs/:id/access", requireAuth, requireAdmin, requireCatalogAccess, async (req, res) => {
  const parsed = z.object({
    userId: z.string().min(1),
    role: z.enum(["VIEWER", "EDITOR", "OWNER"])
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Acceso invalido.");
  await prisma.catalogAccess.upsert({
    where: { catalogId_userId: { catalogId: req.catalog.id, userId: parsed.data.userId } },
    update: { role: parsed.data.role, active: true },
    create: { catalogId: req.catalog.id, userId: parsed.data.userId, role: parsed.data.role }
  });
  res.redirect(`/app/catalogs/${req.catalog.id}?tab=access`);
});

router.post("/app/catalogs/:id/client-user", requireAuth, requireAdmin, requireCatalogAccess, async (req, res) => {
  const parsed = z.object({
    fullName: z.string().min(2).max(120),
    email: z.string().email(),
    phone: optionalText(80),
    password: z.string().min(8),
    role: z.enum(["VIEWER", "EDITOR", "OWNER"])
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Datos de cliente invalidos.");
  const user = await prisma.user.upsert({
    where: { email: parsed.data.email },
    update: {
      fullName: parsed.data.fullName,
      phone: parsed.data.phone || null,
      role: "CLIENT",
      active: true,
      passwordHash: await bcrypt.hash(parsed.data.password, 12)
    },
    create: {
      fullName: parsed.data.fullName,
      email: parsed.data.email,
      phone: parsed.data.phone || null,
      role: "CLIENT",
      passwordHash: await bcrypt.hash(parsed.data.password, 12)
    }
  });
  await prisma.catalogAccess.upsert({
    where: { catalogId_userId: { catalogId: req.catalog.id, userId: user.id } },
    update: { role: parsed.data.role, active: true },
    create: { catalogId: req.catalog.id, userId: user.id, role: parsed.data.role }
  });
  res.redirect(`/app/catalogs/${req.catalog.id}?tab=access`);
});

router.post("/app/catalogs/:id/access/:userId/toggle", requireAuth, requireAdmin, requireCatalogAccess, async (req, res) => {
  const access = await prisma.catalogAccess.findUnique({
    where: { catalogId_userId: { catalogId: req.catalog.id, userId: req.params.userId } }
  });
  if (!access) return res.status(404).send("Acceso no encontrado.");
  await prisma.catalogAccess.update({
    where: { catalogId_userId: { catalogId: req.catalog.id, userId: req.params.userId } },
    data: { active: !access.active }
  });
  res.redirect(`/app/catalogs/${req.catalog.id}?tab=access`);
});

router.post("/app/catalogs/:id/products/:productId/web", requireAuth, requireCatalogAccess, requireCatalogWebMarker, async (req, res) => {
  const product = await prisma.catalogProduct.findFirst({
    where: { id: req.params.productId, catalogId: req.catalog.id }
  });
  if (!product) return res.status(404).send("Producto no encontrado.");
  const nextValue = !product.inWeb;
  await prisma.catalogProduct.update({
    where: { id: product.id },
    data: { inWeb: nextValue }
  });
  return catalogWebToggleResponse(req, res, req.catalog.id, nextValue, "web");
});

router.post("/app/catalogs/:id/changes/:changeId/web", requireAuth, requireCatalogAccess, requireCatalogWebMarker, async (req, res) => {
  const change = await prisma.catalogChange.findFirst({
    where: { id: req.params.changeId, catalogId: req.catalog.id }
  });
  if (!change) return res.status(404).send("Cambio no encontrado.");
  const nextValue = !change.inWeb;
  await prisma.$transaction([
    prisma.catalogChange.update({ where: { id: change.id }, data: { inWeb: nextValue } }),
    prisma.catalogProduct.updateMany({
      where: { catalogId: req.catalog.id, code: change.code },
      data: { inWeb: nextValue }
    })
  ]);
  return catalogWebToggleResponse(req, res, req.catalog.id, nextValue, "web");
});

router.post("/app/catalogs/:id/changes/:changeId/delete", requireAuth, requireCatalogAccess, requireCatalogHistoryDelete, async (req, res) => {
  const change = await prisma.catalogChange.findFirst({
    where: { id: req.params.changeId, catalogId: req.catalog.id }
  });
  if (!change) return res.status(404).send("Registro no encontrado.");
  await prisma.catalogChange.delete({ where: { id: change.id } });
  if (wantsJson(req)) return res.json({ ok: true, deletedId: change.id });
  return res.redirect(`/app/catalogs/${req.catalog.id}?tab=history`);
});

router.post("/app/catalogs/:id/products", requireAuth, requireCatalogAccess, requireCatalogEditor, async (req, res) => {
  const parsed = z.object({
    code: z.string().min(2).max(80),
    description: optionalText(400),
    mayorPrice: optionalNumber(z.coerce.number().min(0).max(1000000)),
    finalPrice: optionalNumber(z.coerce.number().min(0).max(1000000)),
    inWeb: z.string().optional(),
    comments: optionalText(1000)
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Producto invalido.");
  const row = {
    code: normalizeCatalogCode(parsed.data.code),
    action: "ACTUALIZAR",
    description: parsed.data.description || "",
    mayorPrice: parsed.data.mayorPrice ?? null,
    finalPrice: parsed.data.finalPrice ?? null,
    inWeb: parsed.data.inWeb === "true",
    comments: parsed.data.comments || ""
  };
  await upsertCatalogRows({ catalogId: req.catalog.id, rows: [row], source: "manual", createdById: req.session.user.id, createChanges: true });
  res.redirect(`/app/catalogs/${req.catalog.id}?tab=web`);
});

router.post("/app/catalogs/:id/process-text", requireAuth, requireCatalogAccess, requireCatalogEditor, async (req, res) => {
  const parsed = z.object({ changesText: z.string().min(2).max(20000) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Texto invalido.");
  const priceList = Object.fromEntries((await prisma.catalogProduct.findMany({ where: { catalogId: req.catalog.id } })).map((p) => [p.code, p]));
  const rows = parseCatalogTextChanges(parsed.data.changesText, priceList);
  if (!rows.length) return res.status(400).send("No se encontraron codigos validos.");
  const result = await upsertCatalogRows({ catalogId: req.catalog.id, rows, source: "texto", createdById: req.session.user.id, createChanges: true });
  await prisma.catalogImportBatch.create({
    data: {
      catalogId: req.catalog.id,
      kind: "TEXT_CHANGES",
      totalRows: rows.length,
      productsUpserted: result.productsUpserted,
      changesCreated: result.changesCreated,
      createdById: req.session.user.id
    }
  });
  res.redirect(`/app/catalogs/${req.catalog.id}?tab=web`);
});

router.post("/app/catalogs/:id/import-price-list", requireAuth, requireCatalogAccess, requireCatalogEditor, catalogUpload.single("file"), async (req, res) => {
  if (!req.file) return res.status(400).send("Archivo requerido.");
  let rows;
  try {
    rows = parseCatalogUploadRows(req.file, "prices").map((row) => ({ ...row, action: "ACTUALIZAR" }));
  } catch (error) {
    return res.status(400).send(error.message || "No se pudo leer la lista de precios.");
  }
  if (!rows.length) return res.status(400).send("El archivo no contiene productos validos.");
  const result = await upsertCatalogRows({ catalogId: req.catalog.id, rows, source: "lista-precios", createdById: req.session.user.id, createChanges: false, updateWebState: false });
  await prisma.catalogImportBatch.create({
    data: {
      catalogId: req.catalog.id,
      kind: "PRICE_LIST",
      fileName: req.file.originalname,
      totalRows: rows.length,
      productsUpserted: result.productsUpserted,
      createdById: req.session.user.id
    }
  });
  res.redirect(`/app/catalogs/${req.catalog.id}?tab=prices`);
});

router.post("/app/catalogs/:id/import-changes", requireAuth, requireCatalogAccess, requireCatalogEditor, catalogUpload.single("file"), async (req, res) => {
  if (!req.file) return res.status(400).send("Archivo requerido.");
  let rows;
  try {
    rows = parseCatalogUploadRows(req.file, "changes");
  } catch (error) {
    return res.status(400).send(error.message || "No se pudo leer el historial.");
  }
  if (!rows.length) return res.status(400).send("El archivo no contiene cambios validos.");
  const result = await upsertCatalogRows({ catalogId: req.catalog.id, rows, source: "csv-historial", createdById: req.session.user.id, createChanges: true });
  await prisma.catalogImportBatch.create({
    data: {
      catalogId: req.catalog.id,
      kind: "CHANGE_HISTORY",
      fileName: req.file.originalname,
      totalRows: rows.length,
      productsUpserted: result.productsUpserted,
      changesCreated: result.changesCreated,
      createdById: req.session.user.id
    }
  });
  res.redirect(`/app/catalogs/${req.catalog.id}?tab=web`);
});

router.get("/app/catalogs/:id/export/products", requireAuth, requireCatalogAccess, async (req, res) => {
  const products = await prisma.catalogProduct.findMany({ where: catalogProductWhere(req.catalog.id, catalogQuery(req)), orderBy: { code: "asc" } });
  const csv = [
    "Codigo,Descripcion,Mayor c/IVA,Final c/IVA,Web,Comentarios",
    ...products.map((p) => [p.code, p.description, p.mayorPrice, p.finalPrice, p.inWeb ? "TRUE" : "FALSE", p.comments].map(csvCell).join(","))
  ].join("\n");
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${req.catalog.name.replace(/[^a-z0-9_-]+/gi, "-")}-productos.csv"`);
  res.send(`\ufeff${csv}`);
});

router.get("/app/catalogs/:id/export/changes", requireAuth, requireCatalogAccess, async (req, res) => {
  const changes = await prisma.catalogChange.findMany({ where: catalogChangeWhere(req.catalog.id, catalogQuery(req)), orderBy: [{ createdAt: "desc" }, { id: "desc" }] });
  const csv = [
    "Fecha,Codigo,Accion,Descripcion,Mayor c/IVA,Final c/IVA,Estado Web,Comentarios",
    ...changes.map((c) => [c.createdAt.toLocaleDateString("es-EC"), c.code, c.action, c.description, c.mayorPrice, c.finalPrice, c.inWeb ? "TRUE" : "FALSE", c.comments].map(csvCell).join(","))
  ].join("\n");
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${req.catalog.name.replace(/[^a-z0-9_-]+/gi, "-")}-historial.csv"`);
  res.send(`\ufeff${csv}`);
});

router.get("/app/clients", requireAuth, async (req, res) => {
  const clients = await prisma.client.findMany({ orderBy: { name: "asc" }, include: { branches: true } });
  page(req, res, "Clientes", `<header class="page-head"><div><p class="eyebrow">Base de clientes</p><h1>Clientes y sucursales</h1></div></header>
    <section class="split-panel">
      <form method="post" action="/app/clients" class="panel stack">
        <h2>Registrar cliente</h2>
        <label>Tipo<select name="type">${option("COMPANY", "Empresa", true)}${option("PERSON", "Persona", false)}</select></label>
        <label>Nombre / razon social<input name="name" required></label>
        <label>RUC / Cedula<input name="legalId"></label>
        <label>Email<input type="email" name="email"></label>
        <label>Telefono<input name="phone"></label>
        <label>Notas<textarea name="notes"></textarea></label>
        <button class="primary">Guardar cliente</button>
      </form>
      <section class="panel">
        <h2>Registrados</h2>
        ${clients.map((c) => `<a class="list-item" href="/app/clients/${c.id}">
          <strong>${escapeHtml(c.name)}</strong><span>${c.branches.length} sucursal(es)  /  ${escapeHtml(c.phone || "-")}</span>
        </a>`).join("") || "<p>No hay clientes.</p>"}
      </section>
    </section>`);
});

router.post("/app/clients", requireAuth, async (req, res) => {
  try {
    const schema = z.object({
      type: z.enum(["COMPANY", "PERSON"]),
      name: z.string().min(2),
      legalId: z.string().optional(),
      email: z.string().email().optional().or(z.literal("")),
      phone: z.string().optional(),
      notes: z.string().optional()
    });
    const data = schema.parse(req.body);
    const client = await prisma.client.create({
      data: {
        type: data.type,
        name: data.name.trim(),
        legalId: nullable(data.legalId),
        email: nullable(data.email),
        phone: nullable(data.phone),
        notes: nullable(data.notes),
        branches: { create: { name: "Matriz", email: nullable(data.email), phone: nullable(data.phone) } }
      }
    });
    res.redirect(`/app/clients/${client.id}`);
  } catch (err) {
    if (err.name === "ZodError") return res.status(400).send("Datos invalidos.");
    throw err;
  }
});

router.get("/app/clients/:id", requireAuth, async (req, res) => {
  const client = await prisma.client.findUnique({
    where: { id: req.params.id },
    include: { branches: { include: { equipment: { include: { components: true } } } } }
  });
  if (!client) return res.status(404).send("Cliente no encontrado.");

  const branchOptions = client.branches.map((b) => option(b.id, b.name, false)).join("");

  page(req, res, client.name, `<header class="page-head">
      <div><p class="eyebrow">Cliente</p><h1>${escapeHtml(client.name)}</h1><p>${escapeHtml(client.email || "")} ${escapeHtml(client.phone || "")}</p></div>
      <a class="primary" href="/app/services/new?clientId=${client.id}">Nuevo servicio</a>
    </header>
    <section class="split-panel">
      <form method="post" action="/app/clients/${client.id}/branches" class="panel stack">
        <h2>Nueva sucursal</h2>
        <label>Nombre<input name="name" required placeholder="Matriz, Bodega, Local Norte"></label>
        <label>Direccion<input name="address"></label>
        <label>Contacto<input name="contactName"></label>
        <label>Email<input type="email" name="email"></label>
        <label>Telefono<input name="phone"></label>
        <button class="primary">Agregar sucursal</button>
      </form>
      <form method="post" action="/app/equipment" class="panel stack">
        <h2>Nuevo equipo</h2>
        <input type="hidden" name="clientId" value="${client.id}">
        <label>Sucursal<select name="branchId" required>${branchOptions}</select></label>
        <label>Tipo<select name="type" data-equipment-type="client">${["PC", "LAPTOP", "NETWORK", "PERIPHERAL", "OTHER"].map((t) => option(t, t, false)).join("")}</select></label>
        <p class="field-hint" data-component-guide="client">Al guardar se abre la ficha tecnica para registrar seriales internos.</p>
        <label>Marca<input name="brand"></label>
        <label>Modelo<input name="model"></label>
        <label>Serie principal<input name="serial"></label>
        <label>Codigo interno / asset tag<input name="assetTag"></label>
        <button class="primary">Registrar equipo</button>
      </form>
    </section>
    <section class="panel">
      <h2>Sucursales y equipos</h2>
      ${client.branches.map((b) => `<article class="branch-block">
        <h3>${escapeHtml(b.name)}</h3><p>${escapeHtml(b.address || "")}</p>
        ${b.equipment.map((e) => `<div class="equipment-card">
          <div><strong>${escapeHtml(e.type)}  /  ${escapeHtml(e.brand || "")} ${escapeHtml(e.model || "")}</strong><span>Serie: ${escapeHtml(e.serial || "-")}  /  Asset: ${escapeHtml(e.assetTag || "-")}</span></div>
          <a href="/app/equipment/${e.id}">Componentes</a>
        </div>`).join("") || "<p>Sin equipos registrados.</p>"}
      </article>`).join("")}
    </section>
    <script>
      (() => {
        const guides = {
          PC: "Despues de registrar: CPU, GPU si aplica, RAM, almacenamiento, motherboard, PSU, cooling, monitor, teclado y mouse.",
          LAPTOP: "Despues de registrar: CPU, RAM, almacenamiento, bateria, cargador, cooling, teclado integrado y perifericos entregados.",
          NETWORK: "Despues de registrar: router/switch/AP, puertos, fuente, cables, rack, ubicacion y punto de red asociado.",
          PERIPHERAL: "Despues de registrar: serial del periferico, receptor USB, cable, estado fisico y equipo asociado.",
          OTHER: "Despues de registrar: componentes o accesorios relevantes y cualquier identificador visible."
        };
        const select = document.querySelector("[data-equipment-type='client']");
        const guide = document.querySelector("[data-component-guide='client']");
        if (!select || !guide) return;
        const update = () => { guide.textContent = guides[select.value] || guides.PC; };
        select.addEventListener("change", update);
        update();
      })();
    </script>`);
});

router.post("/app/clients/:id/branches", requireAuth, async (req, res) => {
  const schema = z.object({
    name: z.string().min(2),
    address: z.string().optional(),
    contactName: z.string().optional(),
    email: z.string().email().optional().or(z.literal("")),
    phone: z.string().optional()
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Datos de sucursal invalidos.");
  await prisma.branch.create({
    data: {
      clientId: req.params.id,
      name: parsed.data.name.trim(),
      address: nullable(parsed.data.address),
      contactName: nullable(parsed.data.contactName),
      email: nullable(parsed.data.email),
      phone: nullable(parsed.data.phone)
    }
  });
  res.redirect(`/app/clients/${req.params.id}`);
});

router.post("/app/equipment", requireAuth, async (req, res) => {
  const schema = z.object({
    clientId: z.string(),
    branchId: z.string(),
    type: z.enum(["PC", "LAPTOP", "NETWORK", "PERIPHERAL", "OTHER"]),
    brand: z.string().optional(),
    model: z.string().optional(),
    serial: z.string().optional(),
    assetTag: z.string().optional()
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Datos de equipo invalidos.");
  const data = parsed.data;
  const equipment = await prisma.equipment.create({
    data: {
      branchId: data.branchId,
      type: data.type,
      brand: nullable(data.brand),
      model: nullable(data.model),
      serial: nullable(data.serial),
      assetTag: nullable(data.assetTag)
    }
  });
  res.redirect(`/app/equipment/${equipment.id}`);
});

router.get("/app/equipment/:id", requireAuth, async (req, res) => {
  const equipment = await prisma.equipment.findUnique({
    where: { id: req.params.id },
    include: { branch: { include: { client: true } }, components: true }
  });
  if (!equipment) return res.status(404).send("Equipo no encontrado.");

  const categories = ["CPU", "GPU", "RAM", "STORAGE", "MOTHERBOARD", "PSU", "MONITOR", "KEYBOARD", "MOUSE", "CHARGER", "BATTERY", "CABLE", "NETWORK_DEVICE", "CASE", "COOLING", "OTHER"];
  page(req, res, "Equipo", `<header class="page-head">
      <div><p class="eyebrow">Equipo</p><h1>${escapeHtml(equipment.type)} ${escapeHtml(equipment.brand || "")} ${escapeHtml(equipment.model || "")}</h1><p>${escapeHtml(equipment.branch.client.name)}  /  ${escapeHtml(equipment.branch.name)}</p></div>
      <a class="secondary" href="/app/clients/${equipment.branch.client.id}">Volver al cliente</a>
    </header>
    <section class="split-panel">
      <form method="post" action="/app/equipment/${equipment.id}/components" class="panel stack">
        <h2>Registrar componente serializado</h2>
        <label>Categoria<select name="category">${categories.map((c) => option(c, c, false)).join("")}</select></label>
        <label>Nombre<input name="name" required placeholder="RAM Kingston 16GB, SSD NVMe, Mouse Logitech"></label>
        <label>Serie<input name="serial"></label>
        <label>Capacidad<input name="capacity" placeholder="16GB, 1TB, 650W"></label>
        <label>Marca<input name="brand"></label>
        <label>Modelo<input name="model"></label>
        <label>Notas<textarea name="notes"></textarea></label>
        <button class="primary">Agregar componente</button>
      </form>
      <section class="panel">
        <h2>Componentes</h2>
        ${equipment.components.map((c) => `<div class="list-item"><strong>${escapeHtml(c.category)}  /  ${escapeHtml(c.name)}</strong><span>Serie: ${escapeHtml(c.serial || "-")}  /  ${escapeHtml(c.capacity || "")}</span></div>`).join("") || "<p>Sin componentes registrados.</p>"}
      </section>
    </section>`);
});

router.post("/app/equipment/:id/components", requireAuth, async (req, res) => {
  const schema = z.object({
    category: z.enum(["CPU", "GPU", "RAM", "STORAGE", "MOTHERBOARD", "PSU", "MONITOR", "KEYBOARD", "MOUSE", "CHARGER", "BATTERY", "CABLE", "NETWORK_DEVICE", "CASE", "COOLING", "OTHER"]),
    name: z.string().min(2),
    serial: z.string().optional(),
    capacity: z.string().optional(),
    brand: z.string().optional(),
    model: z.string().optional(),
    notes: z.string().optional()
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Datos de componente invalidos.");
  await prisma.component.create({
    data: {
      equipmentId: req.params.id,
      category: parsed.data.category,
      name: parsed.data.name.trim(),
      serial: nullable(parsed.data.serial),
      capacity: nullable(parsed.data.capacity),
      brand: nullable(parsed.data.brand),
      model: nullable(parsed.data.model),
      notes: nullable(parsed.data.notes)
    }
  });
  res.redirect(`/app/equipment/${req.params.id}`);
});

router.get("/app/services", requireAuth, async (req, res) => {
  const where = serviceWhereFor(req.session.user);
  const services = await prisma.serviceOrder.findMany({
    where,
    orderBy: { createdAt: "desc" },
    include: { client: true, branch: true }
  });
  page(req, res, "Servicios", `<header class="page-head"><div><p class="eyebrow">Ordenes</p><h1>Servicios registrados</h1></div>${canManageServices(req.session.user) ? '<a class="primary" href="/app/services/new">Nuevo servicio</a>' : ""}</header>
    <section class="panel table">${services.map((s) => `<a class="table-row" href="/app/services/${s.id}">
      <span><strong>${escapeHtml(s.serviceNumber)}</strong><small>${escapeHtml(s.client.name)}  /  ${escapeHtml(s.branch.name)}</small></span>${statusBadge(s.status)}
    </a>`).join("") || "<p>No hay servicios.</p>"}</section>`);
});

router.get("/app/services/new", requireAuth, requireServiceManager, async (req, res) => {
  const [clients, users] = await Promise.all([
    prisma.client.findMany({ include: { branches: { include: { equipment: true } } }, orderBy: { name: "asc" } }),
    prisma.user.findMany({ where: { active: true }, orderBy: { fullName: "asc" } })
  ]);
  page(req, res, "Nuevo servicio", `<header class="page-head"><div><p class="eyebrow">Nuevo trabajo</p><h1>Crear orden de servicio</h1></div></header>
    <form method="post" action="/app/services" class="panel stack wide-form">
      <label>Cliente y sucursal<select name="branchId" required>
        ${clients.flatMap((c) => c.branches.map((b) => option(b.id, `${c.name} / ${b.name}`, b.clientId === req.query.clientId))).join("")}
      </select></label>
      <label>Fecha programada<input type="datetime-local" name="scheduledAt"></label>
      ${presetSelect({ label: "Plantilla de alcance", target: "[name='scope']", options: serviceScopePresets })}
      <label>Alcance inicial<textarea name="scope" placeholder="Mantenimiento termico, cableado de red, revision de discos, modernizacion web..."></textarea></label>
      <fieldset><legend>Tecnicos asignados</legend>${users.map((u) => `<label class="check"><input type="checkbox" name="technicianIds" value="${u.id}"> ${escapeHtml(u.fullName)} (${roleLabel(u.role)})</label>`).join("")}</fieldset>
      <button class="primary">Crear servicio</button>
    </form>`);
});

router.post("/app/services", requireAuth, requireServiceManager, async (req, res) => {
  try {
    const schema = z.object({
      branchId: z.string(),
      scheduledAt: z.string().optional(),
      scope: z.string().optional(),
      technicianIds: z.union([z.string(), z.array(z.string())]).optional()
    });
    const data = schema.parse(req.body);
    const branch = await prisma.branch.findUnique({ where: { id: data.branchId } });
    if (!branch) return res.status(400).send("Sucursal no encontrada.");
    const techIds = data.technicianIds ? (Array.isArray(data.technicianIds) ? data.technicianIds : [data.technicianIds]) : [];
    const service = await createServiceWithRetry({
      clientId: branch.clientId,
      branchId: branch.id,
      scheduledAt: optionalDate(data.scheduledAt),
      scope: nullable(data.scope),
      createdById: req.session.user.id,
      technicians: { create: techIds.map((userId) => ({ userId })) }
    });
    res.redirect(`/app/services/${service.id}`);
  } catch (err) {
    if (err.name === "ZodError") return res.status(400).send("Datos invalidos.");
    throw err;
  }
});

router.get("/app/services/:id/edit", requireAuth, requireServiceManager, requireServiceAccess, async (req, res) => {
  const [service, clients, users] = await Promise.all([
    getService(req.params.id),
    prisma.client.findMany({ include: { branches: true }, orderBy: { name: "asc" } }),
    prisma.user.findMany({ where: { active: true }, orderBy: { fullName: "asc" } })
  ]);
  if (!service) return res.status(404).send("Servicio no encontrado.");
  const assignedIds = new Set(service.technicians.map((item) => item.userId));
  const scheduledAt = service.scheduledAt ? new Date(service.scheduledAt).toISOString().slice(0, 16) : "";

  page(req, res, `Editar ${service.serviceNumber}`, `<header class="page-head">
      <div><p class="eyebrow">Gestion de servicio</p><h1>Editar ${escapeHtml(service.serviceNumber)}</h1></div>
      <a class="secondary" href="/app/services/${service.id}">Volver</a>
    </header>
    <form method="post" action="/app/services/${service.id}/edit" class="panel stack wide-form">
      <label>Cliente y sucursal<select name="branchId" required>
        ${clients.flatMap((client) => client.branches.map((branch) => option(branch.id, `${client.name} / ${branch.name}`, branch.id === service.branchId))).join("")}
      </select></label>
      <label>Fecha programada<input type="datetime-local" name="scheduledAt" value="${escapeHtml(scheduledAt)}"></label>
      ${presetSelect({ label: "Plantilla de alcance", target: "[name='scope']", options: serviceScopePresets })}
      <label>Alcance inicial<textarea name="scope">${value(service.scope)}</textarea></label>
      <fieldset><legend>Tecnicos asignados</legend>
        ${users.map((user) => `<label class="check"><input type="checkbox" name="technicianIds" value="${user.id}" ${assignedIds.has(user.id) ? "checked" : ""}> ${escapeHtml(user.fullName)} (${roleLabel(user.role)})</label>`).join("")}
      </fieldset>
      <button class="primary">Guardar cambios</button>
    </form>
    ${req.session.user.role === "ADMIN" ? `<section class="panel danger-zone">
      <h2>Zona critica</h2>
      <p>Eliminar un servicio borra tareas, materiales, equipos asociados al servicio, fotos, feedback e informe. No elimina el cliente ni los equipos maestros.</p>
      <form method="post" action="/app/services/${service.id}/delete" onsubmit="return confirm('Eliminar definitivamente el servicio ${escapeHtml(service.serviceNumber)}?')">
        <button class="danger">Eliminar servicio</button>
      </form>
    </section>` : ""}`);
});

router.post("/app/services/:id/edit", requireAuth, requireServiceManager, requireServiceAccess, async (req, res) => {
  const schema = z.object({
    branchId: z.string(),
    scheduledAt: z.string().optional(),
    scope: z.string().optional(),
    technicianIds: z.union([z.string(), z.array(z.string())]).optional()
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Datos de servicio invalidos.");
  const branch = await prisma.branch.findUnique({ where: { id: parsed.data.branchId } });
  if (!branch) return res.status(400).send("Sucursal no encontrada.");
  const technicianIds = parsed.data.technicianIds
    ? (Array.isArray(parsed.data.technicianIds) ? parsed.data.technicianIds : [parsed.data.technicianIds])
    : [];

  await prisma.$transaction([
    prisma.serviceTechnician.deleteMany({ where: { serviceOrderId: req.params.id } }),
    prisma.serviceOrder.update({
      where: { id: req.params.id },
      data: {
        clientId: branch.clientId,
        branchId: branch.id,
        scheduledAt: optionalDate(parsed.data.scheduledAt),
        scope: nullable(parsed.data.scope)
      }
    }),
    ...technicianIds.map((userId) => prisma.serviceTechnician.create({
      data: { serviceOrderId: req.params.id, userId }
    }))
  ]);
  res.redirect(`/app/services/${req.params.id}`);
});

router.post("/app/services/:id/delete", requireAuth, requireAdmin, async (req, res) => {
  const service = await prisma.serviceOrder.findUnique({
    where: { id: req.params.id },
    include: { photos: true }
  });
  if (!service) return res.status(404).send("Servicio no encontrado.");

  await prisma.$transaction([
    prisma.feedback.deleteMany({ where: { serviceOrderId: service.id } }),
    prisma.servicePhoto.deleteMany({ where: { serviceOrderId: service.id } }),
    prisma.serviceMaterial.deleteMany({ where: { serviceOrderId: service.id } }),
    prisma.serviceTask.deleteMany({ where: { serviceOrderId: service.id } }),
    prisma.serviceEquipment.deleteMany({ where: { serviceOrderId: service.id } }),
    prisma.serviceTechnician.deleteMany({ where: { serviceOrderId: service.id } }),
    prisma.serviceOrder.delete({ where: { id: service.id } })
  ]);
  await removeServicePhotoFiles(service.photos);
  res.redirect("/app/services");
});

router.get("/app/services/:id", requireAuth, requireServiceAccess, async (req, res) => {
  const service = await getService(req.params.id);
  if (!service) return res.status(404).send("Servicio no encontrado.");
  const [branchEquipment, inventoryItems, inventoryLocations] = await Promise.all([
    prisma.equipment.findMany({ where: { branchId: service.branchId }, orderBy: { createdAt: "desc" } }),
    prisma.inventoryItem.findMany({
      where: { active: true },
      orderBy: { name: "asc" },
      include: { balances: { include: { location: true } } }
    }),
    prisma.inventoryLocation.findMany({ where: { active: true }, orderBy: { name: "asc" } })
  ]);
  const assignedIds = new Set(service.equipment.map((e) => e.equipmentId));
  const canEditService = canManageServices(req.session.user);
  const inventoryItemOptions = inventoryItems.map((item) => {
    const total = item.balances.reduce((sum, balance) => sum + balance.quantity, 0);
    return option(item.id, `${item.sku} / ${item.name} (${total} ${item.unit})`, false);
  }).join("");
  const inventoryLocationOptions = inventoryLocations.map((location) => option(location.id, location.name, false)).join("");

  page(req, res, service.serviceNumber, `<header class="page-head">
      <div><p class="eyebrow">Servicio</p><h1>${escapeHtml(service.serviceNumber)}</h1><p>${escapeHtml(service.client.name)}  /  ${escapeHtml(service.branch.name)}</p></div>
      <div class="head-actions">${statusBadge(service.status)}${canEditService ? `<a class="secondary" href="/app/services/${service.id}/edit">Editar servicio</a>` : ""}</div>
    </header>
    <section class="workflow-strip">
      <span class="${service.equipment.length ? "done" : ""}">1. Equipos</span>
      <span class="${service.tasks.length ? "done" : ""}">2. Tareas</span>
      <span class="${service.photos.length ? "done" : ""}">3. Evidencia</span>
      <span class="${service.status === "COMPLETED" ? "done" : ""}">4. Cierre</span>
    </section>
    <section class="service-grid-page">
      <section class="panel">
        <h2>Datos del trabajo</h2>
        <p><strong>Alcance:</strong> ${escapeHtml(service.scope || "-")}</p>
        <p><strong>Programado:</strong> ${formatDate(service.scheduledAt)}</p>
        <p><strong>Inicio:</strong> ${formatDate(service.startedAt)} | <strong>Cierre:</strong> ${formatDate(service.completedAt)}</p>
        <p><strong>Tecnicos:</strong> ${service.technicians.map((t) => escapeHtml(t.user.fullName)).join(", ") || "-"}</p>
        <p><strong>Feedback del cliente:</strong> ${service.feedback ? `${service.feedback.rating}/5` : "Pendiente"}</p>
        <div class="inline-actions">
          <form method="post" action="/app/services/${service.id}/status"><input type="hidden" name="status" value="IN_PROGRESS"><button class="secondary">Marcar en progreso</button></form>
          ${canEditService ? `<form method="post" action="/app/services/${service.id}/status"><input type="hidden" name="status" value="CANCELLED"><button class="danger">Cancelar</button></form>` : ""}
        </div>
        ${service.publicReportToken ? `<a class="secondary" href="${publicReportPath(service)}" target="_blank">Ver reporte publico</a>` : ""}
        ${service.publicReportToken ? `<a class="secondary" href="${publicReportPath(service)}?print=1" target="_blank">PDF / imprimir</a>` : ""}
      </section>
      <form method="post" action="/app/services/${service.id}/equipment" class="panel stack">
        <h2>Equipos revisados</h2>
        <label>Equipo existente<select name="equipmentId">${branchEquipment.filter((e) => !assignedIds.has(e.id)).map((e) => option(e.id, `${e.type} ${e.brand || ""} ${e.model || ""} / S-N ${e.serial || "-"}`, false)).join("")}</select></label>
        <label class="check"><input type="checkbox" name="serialVerified" value="true"> Serial verificado en sitio</label>
        ${presetSelect({ label: "Estado recibido rapido", target: "[name='receivedState']", options: receivedStatePresets })}
        <label>Estado recibido<textarea name="receivedState"></textarea></label>
        <label>Notas<textarea name="notes"></textarea></label>
        <button class="primary">Agregar a servicio</button>
      </form>
      <form method="post" action="/app/services/${service.id}/equipment/new" class="panel stack">
        <h2>Equipo nuevo en esta visita</h2>
        <label>Tipo<select name="type" data-equipment-type="service">${["PC", "LAPTOP", "NETWORK", "PERIPHERAL", "OTHER"].map((t) => option(t, t, false)).join("")}</select></label>
        <p class="field-hint" data-component-guide="service">Registra el activo y luego completa sus componentes serializados.</p>
        <label>Marca<input name="brand"></label>
        <label>Modelo<input name="model"></label>
        <label>Serie principal<input name="serial"></label>
        <label>Codigo interno / asset tag<input name="assetTag"></label>
        ${presetSelect({ label: "Estado recibido rapido", target: "[name='receivedState']", options: receivedStatePresets })}
        <label>Estado recibido<textarea name="receivedState"></textarea></label>
        <label class="check"><input type="checkbox" name="serialVerified" value="true"> Serial verificado en sitio</label>
        <button class="primary">Crear equipo y agregarlo</button>
      </form>
      <form method="post" action="/app/services/${service.id}/tasks" class="panel stack">
        <h2>Tareas realizadas</h2>
        ${selectWithOther({ name: "category", id: "taskCategory", label: "Categoria", options: taskCategoryOptions })}
        ${selectWithOther({ name: "title", id: "taskTitle", label: "Titulo", options: taskTitleOptions, required: true })}
        <label>Descripcion<textarea name="description"></textarea></label>
        <label>Desde<input name="fromLocation" placeholder="Rack, oficina, punto A"></label>
        <label>Hasta<input name="toLocation" placeholder="Punto B, escritorio, patch panel"></label>
        <label>Minutos<input type="number" name="durationMinutes" min="0"></label>
        <button class="primary">Agregar tarea</button>
      </form>
      <form method="post" action="/app/services/${service.id}/materials" class="panel stack">
        <h2>Materiales usados</h2>
        <label>Descontar de inventario<select name="inventoryItemId" data-inventory-item>
          <option value="">Registrar manualmente, sin descontar stock</option>
          ${inventoryItemOptions}
        </select></label>
        <label>Ubicacion de salida<select name="inventoryLocationId">
          <option value="">Usar Taller Lucmatek por defecto</option>
          ${inventoryLocationOptions}
        </select></label>
        <label>Material<select name="name" required data-autofill data-other-select="#materialNameOther">
          ${materialOptions.map((item) => `<option value="${escapeHtml(item.value)}" data-field-unit="${escapeHtml(item.unit)}">${escapeHtml(item.label)}</option>`).join("")}
          ${option("OTHER_CUSTOM", "Otro / escribir manualmente", false)}
        </select></label>
        <label id="materialNameOther" hidden>Otro material<input name="nameOther" disabled placeholder="Ej. organizador, canaleta, adaptador"></label>
        <label>Cantidad<input type="number" step="0.01" name="quantity" value="1"></label>
        ${selectWithOther({ name: "unit", id: "materialUnit", label: "Unidad", options: [
          { value: "u", label: "Unidad" },
          { value: "m", label: "Metro" },
          { value: "ml", label: "Mililitro" },
          { value: "aplicacion", label: "Aplicacion" },
          { value: "hora", label: "Hora tecnica" },
          { value: "kit", label: "Kit" }
        ] })}
        <label>Costo unitario<input type="number" step="0.01" name="unitCost"></label>
        <button class="primary">Agregar material</button>
      </form>
      <form method="post" enctype="multipart/form-data" action="/app/services/${service.id}/photos" class="panel stack">
        <h2>Fotos</h2>
        <label>Imagen<input type="file" name="photo" accept="image/*" required></label>
        <label>Descripcion<input name="caption"></label>
        <button class="primary">Subir evidencia</button>
      </form>
      ${canEditService ? `<form method="post" action="/app/services/${service.id}/finalize" class="panel stack">
        <h2>Finalizar y generar reporte</h2>
        ${presetSelect({ label: "Resumen rapido", target: "[name='summary']", options: summaryPresets })}
        <label>Resumen ejecutivo<textarea name="summary" required>${value(service.summary)}</textarea></label>
        ${presetSelect({ label: "Diagnostico rapido", target: "[name='diagnostics']", options: diagnosticPresets })}
        <label>Diagnostico tecnico<textarea name="diagnostics">${value(service.diagnostics)}</textarea></label>
        ${presetSelect({ label: "Recomendacion rapida", target: "[name='recommendations']", options: recommendationPresets })}
        <label>Recomendaciones<textarea name="recommendations">${value(service.recommendations)}</textarea></label>
        <h3>Estado de entrega por equipo</h3>
        ${service.equipment.map((se) => `${presetSelect({ label: `Entrega rapida - ${se.equipment.type} ${se.equipment.brand || ""} ${se.equipment.model || ""}`, target: `[name='deliveredState_${se.id}']`, options: deliveredStatePresets })}<label>${escapeHtml(se.equipment.type)} ${escapeHtml(se.equipment.brand || "")} ${escapeHtml(se.equipment.model || "")}<textarea name="deliveredState_${se.id}" placeholder="Pruebas finales, limpieza entregada, accesorios devueltos...">${value(se.deliveredState)}</textarea></label>`).join("") || "<p>Asigna al menos un equipo antes de finalizar.</p>"}
        <button class="danger">Finalizar servicio y notificar cliente</button>
      </form>` : `<section class="panel"><h2>Cierre del servicio</h2><p>Un administrador o lider tecnico debe revisar el registro y finalizar el reporte para el cliente.</p></section>`}
    </section>
    <section class="panel">
      <h2>Resumen registrado</h2>
      <h3>Equipos</h3>${service.equipment.map((se) => `<div class="list-item"><strong>${escapeHtml(se.equipment.type)} ${escapeHtml(se.equipment.brand || "")} ${escapeHtml(se.equipment.model || "")}</strong><span>Serie ${escapeHtml(se.equipment.serial || "-")}  /  Verificado: ${se.serialVerified ? "Si" : "No"}</span></div>`).join("") || "<p>Sin equipos asignados.</p>"}
      <h3>Tareas</h3>${service.tasks.map((t) => `<div class="list-item"><strong>${escapeHtml(t.category)}  /  ${escapeHtml(t.title)}</strong><span>${escapeHtml(t.description || "")} ${t.fromLocation || t.toLocation ? `  /  ${escapeHtml(t.fromLocation || "-")} -> ${escapeHtml(t.toLocation || "-")}` : ""}</span></div>`).join("") || "<p>Sin tareas.</p>"}
      <h3>Materiales</h3>${service.materials.map((m) => `<div class="list-item"><strong>${escapeHtml(m.name)}</strong><span>${m.quantity} ${escapeHtml(m.unit || "")}  /  ${m.unitCost ? `$${m.unitCost}` : ""}${m.inventoryItem ? `  /  Inventario: ${escapeHtml(m.inventoryItem.sku)}` : ""}</span></div>`).join("") || "<p>Sin materiales.</p>"}
      <h3>Fotos</h3><div class="photo-grid">${service.photos.map((p) => `<figure><img src="/${escapeHtml(p.path)}" alt=""><figcaption>${escapeHtml(p.caption || "")}</figcaption></figure>`).join("")}</div>
    </section>`);
});

router.post("/app/services/:id/status", requireAuth, requireServiceAccess, async (req, res) => {
  const open = await ensureServiceOpen(req.params.id);
  if (!open.ok) return res.status(open.status).send(open.message);
  const statusSchema = z.object({ status: z.enum(["IN_PROGRESS", "CANCELLED"]) });
  const parsed = statusSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Estado invalido.");
  if (parsed.data.status === "CANCELLED" && !canManageServices(req.session.user)) {
    return res.status(403).send("Solo administradores o lideres tecnicos pueden cancelar servicios.");
  }
  const data = {
    status: parsed.data.status,
    startedAt: parsed.data.status === "IN_PROGRESS" ? new Date() : undefined
  };
  await prisma.serviceOrder.update({ where: { id: req.params.id }, data });
  res.redirect(`/app/services/${req.params.id}`);
});

router.post("/app/services/:id/equipment", requireAuth, requireServiceAccess, async (req, res) => {
  const open = await ensureServiceOpen(req.params.id);
  if (!open.ok) return res.status(open.status).send(open.message);
  const schema = z.object({
    equipmentId: z.string(),
    serialVerified: z.string().optional(),
    receivedState: z.string().optional(),
    notes: z.string().optional()
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Equipo invalido.");
  const data = parsed.data;
  const [service, equipment] = await Promise.all([
    prisma.serviceOrder.findUnique({ where: { id: req.params.id } }),
    prisma.equipment.findUnique({ where: { id: data.equipmentId } })
  ]);
  if (!service || !equipment || equipment.branchId !== service.branchId) {
    return res.status(400).send("El equipo no pertenece a la sucursal de este servicio.");
  }
  await prisma.serviceEquipment.create({
    data: {
      serviceOrderId: req.params.id,
      equipmentId: data.equipmentId,
      serialVerified: data.serialVerified === "true",
      checkedById: data.serialVerified === "true" ? req.session.user.id : null,
      checkedAt: data.serialVerified === "true" ? new Date() : null,
      receivedState: nullable(data.receivedState),
      notes: nullable(data.notes)
    }
  });
  res.redirect(`/app/services/${req.params.id}`);
});

router.post("/app/services/:id/equipment/new", requireAuth, requireServiceAccess, async (req, res) => {
  const open = await ensureServiceOpen(req.params.id);
  if (!open.ok) return res.status(open.status).send(open.message);
  const schema = z.object({
    type: z.enum(["PC", "LAPTOP", "NETWORK", "PERIPHERAL", "OTHER"]),
    brand: z.string().optional(),
    model: z.string().optional(),
    serial: z.string().optional(),
    assetTag: z.string().optional(),
    serialVerified: z.string().optional(),
    receivedState: z.string().optional()
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Datos de equipo invalidos.");
  const service = open.service;
  if (!service) return res.status(404).send("Servicio no encontrado.");
  const equipment = await prisma.equipment.create({
    data: {
      branchId: service.branchId,
      type: parsed.data.type,
      brand: nullable(parsed.data.brand),
      model: nullable(parsed.data.model),
      serial: nullable(parsed.data.serial),
      assetTag: nullable(parsed.data.assetTag)
    }
  });
  await prisma.serviceEquipment.create({
    data: {
      serviceOrderId: service.id,
      equipmentId: equipment.id,
      serialVerified: parsed.data.serialVerified === "true",
      checkedById: parsed.data.serialVerified === "true" ? req.session.user.id : null,
      checkedAt: parsed.data.serialVerified === "true" ? new Date() : null,
      receivedState: nullable(parsed.data.receivedState)
    }
  });
  res.redirect(`/app/equipment/${equipment.id}`);
});

router.post("/app/services/:id/tasks", requireAuth, requireServiceAccess, async (req, res) => {
  const open = await ensureServiceOpen(req.params.id);
  if (!open.ok) return res.status(open.status).send(open.message);
  const schema = z.object({
    category: z.string().optional(),
    categoryOther: z.string().optional(),
    title: z.string().min(2),
    titleOther: z.string().optional(),
    description: z.string().optional(),
    fromLocation: z.string().optional(),
    toLocation: z.string().optional(),
    durationMinutes: optionalNumber(z.coerce.number().int().min(0).max(1440))
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Datos de tarea invalidos.");
  const category = fieldValue(parsed.data.category, parsed.data.categoryOther) || "General";
  const title = fieldValue(parsed.data.title, parsed.data.titleOther);
  if (!title) return res.status(400).send("Titulo de tarea requerido.");
  await prisma.serviceTask.create({
    data: {
      serviceOrderId: req.params.id,
      category,
      title,
      description: nullable(parsed.data.description),
      fromLocation: nullable(parsed.data.fromLocation),
      toLocation: nullable(parsed.data.toLocation),
      durationMinutes: parsed.data.durationMinutes ?? null,
      createdById: req.session.user.id,
      status: "DONE"
    }
  });
  res.redirect(`/app/services/${req.params.id}`);
});

router.post("/app/services/:id/materials", requireAuth, requireServiceAccess, async (req, res) => {
  const open = await ensureServiceOpen(req.params.id);
  if (!open.ok) return res.status(open.status).send(open.message);
  const schema = z.object({
    inventoryItemId: optionalText(80),
    inventoryLocationId: optionalText(80),
    name: z.string().min(2),
    nameOther: z.string().optional(),
    quantity: optionalNumber(z.coerce.number().positive().max(100000)),
    unit: z.string().optional(),
    unitOther: z.string().optional(),
    unitCost: optionalNumber(z.coerce.number().min(0).max(100000))
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Datos de material invalidos.");
  const name = fieldValue(parsed.data.name, parsed.data.nameOther);
  const unit = fieldValue(parsed.data.unit, parsed.data.unitOther);
  if (!name) return res.status(400).send("Material requerido.");
  const quantity = parsed.data.quantity ?? 1;
  let inventoryItem = null;
  let inventoryLocationId = parsed.data.inventoryLocationId || null;
  if (parsed.data.inventoryItemId) {
    inventoryItem = await prisma.inventoryItem.findUnique({ where: { id: parsed.data.inventoryItemId } });
    if (!inventoryItem) return res.status(400).send("Item de inventario no encontrado.");
    if (!inventoryLocationId) {
      const defaultLocation = await ensureDefaultInventoryLocation(req.session.user.id);
      inventoryLocationId = defaultLocation.id;
    }
    try {
      await applyInventoryMovement({
        itemId: inventoryItem.id,
        locationId: inventoryLocationId,
        type: "OUT",
        quantity,
        unitCost: parsed.data.unitCost ?? inventoryItem.unitCost ?? null,
        reason: `Consumo en servicio ${open.service.serviceNumber}`,
        notes: name,
        referenceType: "SERVICE_ORDER",
        referenceId: req.params.id,
        createdById: req.session.user.id
      });
    } catch (error) {
      return res.status(400).send(error.message);
    }
  }
  await prisma.serviceMaterial.create({
    data: {
      serviceOrderId: req.params.id,
      inventoryItemId: inventoryItem?.id || null,
      name: inventoryItem?.name || name,
      quantity,
      unit: inventoryItem?.unit || unit,
      unitCost: parsed.data.unitCost ?? inventoryItem?.unitCost ?? null,
      createdById: req.session.user.id
    }
  });
  res.redirect(`/app/services/${req.params.id}`);
});

router.post("/app/services/:id/photos", requireAuth, requireServiceAccess, requireServiceOpen, upload.single("photo"), async (req, res) => {
  if (req.file) {
    await prisma.servicePhoto.create({
      data: {
        serviceOrderId: req.params.id,
        uploadedById: req.session.user.id,
        filename: req.file.originalname,
        path: `uploads/service-photos/${req.file.filename}`,
        caption: nullable(req.body.caption)
      }
    });
  }
  res.redirect(`/app/services/${req.params.id}`);
});

router.post("/app/services/:id/finalize", requireAuth, requireServiceManager, requireServiceAccess, async (req, res) => {
  const serviceBefore = await getService(req.params.id);
  if (!serviceBefore) return res.status(404).send("Servicio no encontrado.");
  if (["COMPLETED", "CANCELLED"].includes(serviceBefore.status)) {
    return res.status(409).send("Este servicio ya esta cerrado y no admite cambios.");
  }
  if (!serviceBefore.equipment.length) return res.status(400).send("No puedes finalizar sin equipos asignados.");
  if (!serviceBefore.tasks.length) return res.status(400).send("No puedes finalizar sin tareas registradas.");
  if (!serviceBefore.equipment.some((item) => item.serialVerified)) {
    return res.status(400).send("Verifica al menos un serial antes de finalizar.");
  }
  const summary = nullable(req.body.summary);
  if (!summary || summary.length < 12) return res.status(400).send("El resumen ejecutivo debe ser mas detallado.");

  await Promise.all(serviceBefore.equipment.map((item) => {
    const deliveredState = nullable(req.body[`deliveredState_${item.id}`]);
    return prisma.serviceEquipment.update({
      where: { id: item.id },
      data: { deliveredState }
    });
  }));

  await prisma.serviceOrder.update({
    where: { id: req.params.id },
    data: {
      status: "COMPLETED",
      completedAt: new Date(),
      summary,
      diagnostics: nullable(req.body.diagnostics),
      recommendations: nullable(req.body.recommendations)
    }
  });
  const service = await getService(req.params.id);
  const email = serviceRecipient(service);
  if (email) {
    await sendMail({
      to: email,
      subject: `Reporte de servicio Lucmatek ${service.serviceNumber}`,
      html: serviceCompletedEmail({ service })
    });
  }
  res.redirect(`/app/services/${req.params.id}`);
});

router.get("/app/reports", requireAuth, requireServiceManager, async (req, res) => {
  const services = await prisma.serviceOrder.findMany({
    where: { status: "COMPLETED" },
    orderBy: { completedAt: "desc" },
    include: { client: true, branch: true, feedback: true }
  });
  page(req, res, "Informes", `<header class="page-head"><div><p class="eyebrow">Informes</p><h1>Reportes finalizados</h1></div></header>
    <section class="panel table">
      ${services.map((service) => `<div class="table-row report-row">
        <span><strong>${escapeHtml(service.serviceNumber)}</strong><small>${escapeHtml(service.client.name)} - ${escapeHtml(service.branch.name)} - ${formatDate(service.completedAt)}${service.feedback ? ` - Feedback ${service.feedback.rating}/5` : ""}</small></span>
        <span class="row-actions">
          <a class="secondary" href="/app/services/${service.id}">Abrir</a>
          <a class="secondary" href="/service/${service.serviceNumber}/report" target="_blank">Ver informe</a>
          <a class="primary" href="/service/${service.serviceNumber}/report?print=1" target="_blank">PDF</a>
        </span>
      </div>`).join("") || "<p>No hay informes finalizados todavia.</p>"}
    </section>`);
});

router.get("/service/report/:token", async (req, res) => {
  const service = await prisma.serviceOrder.findUnique({
    where: { publicReportToken: req.params.token },
    include: {
      client: true,
      branch: true,
      technicians: { include: { user: true } },
      equipment: { include: { equipment: { include: { components: true } } } },
      tasks: true,
      materials: true,
      photos: true,
      feedback: true
    }
  });
  if (!service) return res.status(404).send("Servicio no encontrado.");
  if (service.status !== "COMPLETED") return res.status(404).send("Reporte no disponible.");
  res.send(layout({
    title: `Reporte ${service.serviceNumber}`,
    content: `<article class="report">
      <div class="report-actions"><button class="primary" onclick="window.print()">Guardar como PDF / imprimir</button></div>
      <h1>Reporte de servicio ${escapeHtml(service.serviceNumber)}</h1>
      <p><strong>Cliente:</strong> ${escapeHtml(service.client.name)}</p>
      <p><strong>Sucursal:</strong> ${escapeHtml(service.branch.name)} | ${escapeHtml(service.branch.address || "")}</p>
      <p><strong>Fechas:</strong> Programado ${formatDate(service.scheduledAt)} | Inicio ${formatDate(service.startedAt)} | Cierre ${formatDate(service.completedAt)}</p>
      <p><strong>Tecnicos:</strong> ${service.technicians.map((t) => escapeHtml(t.user.fullName)).join(", ") || "-"}</p>
      <h2>Resumen ejecutivo</h2><p>${escapeHtml(service.summary || "-")}</p>
      <h2>Diagnostico tecnico</h2><p>${escapeHtml(service.diagnostics || "-")}</p>
      <h2>Recomendaciones</h2><p>${escapeHtml(service.recommendations || "-")}</p>
      <h2>Equipos y seriales verificados</h2>
      ${service.equipment.map((se) => `<div class="report-block"><p><strong>${escapeHtml(se.equipment.type)} ${escapeHtml(se.equipment.brand || "")} ${escapeHtml(se.equipment.model || "")}</strong> | Serie ${escapeHtml(se.equipment.serial || "-")} | Verificado: ${se.serialVerified ? "Si" : "No"}</p><p>Estado recibido: ${escapeHtml(se.receivedState || "-")}</p><p>Estado entregado: ${escapeHtml(se.deliveredState || "-")}</p>${componentLines(se.equipment.components)}</div>`).join("") || "<p>-</p>"}
      <h2>Tareas realizadas</h2>
      ${service.tasks.map((t) => `<p><strong>${escapeHtml(t.category)}:</strong> ${escapeHtml(t.title)}. ${escapeHtml(t.description || "")}${taskMeta(t)}</p>`).join("") || "<p>-</p>"}
      <h2>Materiales usados</h2>
      ${service.materials.map((m) => `<p>${escapeHtml(m.name)} | ${m.quantity} ${escapeHtml(m.unit || "")}${m.unitCost ? ` | Costo unitario $${m.unitCost}` : ""}</p>`).join("") || "<p>-</p>"}
      <h2>Evidencia fotografica</h2><div class="photo-grid">${service.photos.map((p) => `<figure><img src="/${escapeHtml(p.path)}" alt=""><figcaption>${escapeHtml(p.caption || "")}</figcaption></figure>`).join("") || "<p>-</p>"}</div>
      <p class="print-note">Puede imprimir esta pagina como PDF desde el navegador.</p>
    </article>${req.query.print === "1" ? `<script>window.addEventListener("load", () => setTimeout(() => window.print(), 350));</script>` : ""}`
  }));
});

router.get("/service/:serviceNumber/report-legacy", async (req, res) => {
  return res.redirect(`/service/${req.params.serviceNumber}/report`);
  const service = await getService(req.params.serviceNumber);
  if (!service) return res.status(404).send("Servicio no encontrado.");
  if (service.status !== "COMPLETED") return res.status(404).send("Reporte no disponible.");
  res.send(layout({
    title: `Reporte ${service.serviceNumber}`,
    content: `<article class="report">
      <h1>Reporte de servicio ${escapeHtml(service.serviceNumber)}</h1>
      <p><strong>Cliente:</strong> ${escapeHtml(service.client.name)}</p>
      <p><strong>Sucursal:</strong> ${escapeHtml(service.branch.name)}  /  ${escapeHtml(service.branch.address || "")}</p>
      <p><strong>Estado:</strong> ${escapeHtml(service.status)}</p>
      <h2>Resumen</h2><p>${escapeHtml(service.summary || "-")}</p>
      <h2>Diagnostico</h2><p>${escapeHtml(service.diagnostics || "-")}</p>
      <h2>Recomendaciones</h2><p>${escapeHtml(service.recommendations || "-")}</p>
      <h2>Equipos</h2>${service.equipment.map((se) => `<p>${escapeHtml(se.equipment.type)} ${escapeHtml(se.equipment.brand || "")} ${escapeHtml(se.equipment.model || "")}  /  Serie ${escapeHtml(se.equipment.serial || "-")}</p>`).join("") || "<p>-</p>"}
      <h2>Tareas</h2>${service.tasks.map((t) => `<p><strong>${escapeHtml(t.category)}:</strong> ${escapeHtml(t.title)}. ${escapeHtml(t.description || "")}</p>`).join("") || "<p>-</p>"}
      <h2>Materiales</h2>${service.materials.map((m) => `<p>${escapeHtml(m.name)}  /  ${m.quantity} ${escapeHtml(m.unit || "")}</p>`).join("") || "<p>-</p>"}
      <p class="print-note">Puede imprimir esta pagina como PDF desde el navegador.</p>
      </article>`
  }));
});

router.get("/service/:serviceNumber/report", async (_req, res) => {
  res.status(404).send("Reporte no disponible desde numero de servicio. Usa el enlace enviado al cliente.");
});

router.get("/service/:serviceNumber/feedback", async (req, res) => {
  const service = await prisma.serviceOrder.findUnique({
    where: { serviceNumber: req.params.serviceNumber },
    include: { client: true, feedback: true }
  });
  if (!service) return res.status(404).send("Numero de servicio no valido.");
  if (service.status !== "COMPLETED") return res.status(404).send("Feedback disponible solo cuando el servicio este finalizado.");
  if (service.feedback) {
    return res.send(layout({ title: "Feedback recibido", content: `<section class="login-card"><h1>Gracias</h1><p>Ya registramos el comentario para ${escapeHtml(service.serviceNumber)}.</p></section>` }));
  }
  const captchaQuestion = createCaptcha(req);
  res.send(layout({
    title: "Feedback",
    content: `<section class="login-card feedback-card">
      <h1>Calidad del servicio</h1>
      <p>Servicio: <strong>${escapeHtml(service.serviceNumber)}</strong></p>
      <form method="post" action="/service/${service.serviceNumber}/feedback" class="stack">
        <label>Calificacion general (1-5)<input type="number" name="rating" min="1" max="5" required></label>
        <label>Calidad tecnica (1-5)<input type="number" name="quality" min="1" max="5" required></label>
        <label>Comunicacion (1-5)<input type="number" name="communication" min="1" max="5" required></label>
        <label>Puntualidad (1-5)<input type="number" name="punctuality" min="1" max="5" required></label>
        <label class="check"><input type="checkbox" name="satisfied" value="true"> Estoy satisfecho con el servicio</label>
        <label>Comentario<textarea name="comment"></textarea></label>
        <label>Que mejorarias<textarea name="improvements"></textarea></label>
        <label>Verificacion: ${escapeHtml(captchaQuestion)}<input name="captcha" required inputmode="numeric" autocomplete="off"></label>
        <label class="check"><input type="checkbox" name="publicConsent" value="true"> Autorizo usar mi comentario como testimonio publico sin datos sensibles</label>
        <button class="primary">Enviar comentario</button>
      </form>
    </section>`
  }));
});

router.post("/service/:serviceNumber/feedback", feedbackLimiter, async (req, res) => {
  const service = await prisma.serviceOrder.findUnique({ where: { serviceNumber: req.params.serviceNumber } });
  if (!service) return res.status(404).send("Numero de servicio no valido.");
  if (service.status !== "COMPLETED") return res.status(404).send("Feedback disponible solo cuando el servicio este finalizado.");
  const existing = await prisma.feedback.findUnique({ where: { serviceOrderId: service.id } });
  if (existing) return res.redirect(`/service/${service.serviceNumber}/feedback`);

  const parsed = z.object({
    rating: z.coerce.number().int().min(1).max(5),
    quality: z.coerce.number().int().min(1).max(5),
    communication: z.coerce.number().int().min(1).max(5),
    punctuality: z.coerce.number().int().min(1).max(5),
    satisfied: z.string().optional(),
    comment: optionalText(1200),
    improvements: optionalText(1200),
    publicConsent: z.string().optional(),
    captcha: z.string().min(1).max(12)
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Datos de feedback invalidos.");
  if (!verifyCaptcha(req, parsed.data.captcha)) {
    return res.status(400).send("Verificacion incorrecta. Vuelve a intentarlo.");
  }
  await prisma.feedback.create({
    data: {
      serviceOrderId: service.id,
      rating: parsed.data.rating,
      quality: parsed.data.quality,
      communication: parsed.data.communication,
      punctuality: parsed.data.punctuality,
      satisfied: parsed.data.satisfied === "true",
      comment: parsed.data.comment || null,
      improvements: parsed.data.improvements || null,
      publicConsent: parsed.data.publicConsent === "true"
    }
  });
  res.redirect(`/service/${service.serviceNumber}/feedback`);
});

/* â”€â”€ Leads management (Admin) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
router.get("/app/leads", requireAdmin, async (req, res) => {
  const leads = await prisma.lead.findMany({ orderBy: { createdAt: "desc" } });
  page(req, res, "Leads", `<header class="page-head"><div><p class="eyebrow">Prospectos</p><h1>Leads del sitio web</h1></div></header>
    <section class="panel table">${leads.map((l) => `<div class="table-row">
      <span><strong>${escapeHtml(l.name)}</strong><small>${escapeHtml(l.company || "-")}  /  ${escapeHtml(l.email || "-")}  /  ${escapeHtml(l.phone || "-")}</small></span>
      <span><small>${new Date(l.createdAt).toLocaleDateString("es-EC")}</small></span>
    </div>`).join("") || "<p>No hay leads registrados.</p>"}</section>`);
});

router.get("/app/emails", requireAdmin, async (req, res) => {
  const [emails, services, leads, mailConfig] = await Promise.all([
    prisma.emailLog.findMany({ orderBy: { createdAt: "desc" }, take: 80 }),
    prisma.serviceOrder.findMany({
      where: { status: "COMPLETED" },
      orderBy: { completedAt: "desc" },
      take: 40,
      include: { client: true, branch: true }
    }),
    prisma.lead.findMany({ orderBy: { createdAt: "desc" }, take: 40 }),
    getMailConfig()
  ]);
  page(req, res, "Correos", `<header class="page-head"><div><p class="eyebrow">SMTP y notificaciones</p><h1>Correos del sistema</h1></div></header>
    <section class="panel stack">
      <h2>Configuracion de envio</h2>
      <p class="field-hint">Estos valores se guardan en LucmatekOS y tienen prioridad sobre el archivo .env. Deja la clave SMTP vacia si no quieres cambiarla.</p>
      <form method="post" action="/app/emails/settings" class="settings-grid">
        <label>Servidor SMTP<input name="smtpHost" value="${escapeHtml(mailConfig.smtpHost)}" required placeholder="mail.lucmatek.com"></label>
        <label>Puerto<input type="number" name="smtpPort" value="${escapeHtml(mailConfig.smtpPort)}" required></label>
        <label>Usuario SMTP / correo de envio<input type="email" name="smtpUser" value="${escapeHtml(mailConfig.smtpUser)}" required></label>
        <label>Clave SMTP<input type="password" name="smtpPass" placeholder="Dejar vacio para conservar la actual"></label>
        <label>Remitente visible<input name="mailFrom" value="${escapeHtml(mailConfig.mailFrom)}" required placeholder="Lucmatek <recepcion@lucmatek.com>"></label>
        <label>Correo interno de recepcion<input type="email" name="mailTo" value="${escapeHtml(mailConfig.mailTo)}" required></label>
        <label class="check"><input type="checkbox" name="smtpRequireTls" value="true" ${mailConfig.smtpRequireTls ? "checked" : ""}> Requerir TLS</label>
        <label class="check"><input type="checkbox" name="smtpSecure" value="true" ${mailConfig.smtpSecure ? "checked" : ""}> SSL directo</label>
        <button class="primary">Guardar configuracion</button>
      </form>
    </section>
    <section class="split-panel">
      <form method="post" action="/app/emails/test" class="panel stack">
        <h2>Prueba SMTP</h2>
        <label>Enviar prueba a<input type="email" name="to" value="${escapeHtml(mailConfig.mailTo)}" required></label>
        <button class="primary">Enviar correo de prueba</button>
      </form>
      <section class="panel stack">
        <h2>Reenviar</h2>
        <form method="post" action="/app/emails/resend-service" class="stack">
          <label>Reporte de servicio<select name="serviceId">${services.map((s) => option(s.id, `${s.serviceNumber} / ${s.client.name} / ${s.branch.name}`, false)).join("")}</select></label>
          <button class="secondary">Reenviar reporte</button>
        </form>
        <form method="post" action="/app/emails/resend-lead" class="stack">
          <label>Lead web<select name="leadId">${leads.map((l) => option(l.id, `${l.name} / ${l.email || l.phone || "-"}`, false)).join("")}</select></label>
          <button class="secondary">Reenviar lead interno</button>
        </form>
      </section>
    </section>
    <section class="panel table">
      <h2>Historial</h2>
      ${emails.map((email) => `<div class="table-row">
        <span><strong>${escapeHtml(email.status)} | ${escapeHtml(email.subject)}</strong><small>${escapeHtml(email.to)} | ${new Date(email.createdAt).toLocaleString("es-EC")}${email.error ? ` | Error: ${escapeHtml(email.error)}` : ""}</small></span>
      </div>`).join("") || "<p>No hay correos registrados.</p>"}
    </section>`);
});

router.post("/app/emails/test", requireAdmin, async (req, res) => {
  const parsed = z.object({ to: z.string().email() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Correo destino invalido.");
  await sendMail({
    to: parsed.data.to,
    subject: "Prueba SMTP LucmatekOS",
    html: "<p>LucmatekOS puede enviar correos correctamente.</p>"
  });
  res.redirect("/app/emails");
});

router.post("/app/emails/settings", requireAdmin, async (req, res) => {
  const parsed = z.object({
    smtpHost: z.string().min(2),
    smtpPort: z.coerce.number().int().min(1).max(65535),
    smtpUser: z.string().email(),
    smtpPass: z.string().optional(),
    mailFrom: z.string().min(3),
    mailTo: z.string().email(),
    smtpRequireTls: z.string().optional(),
    smtpSecure: z.string().optional()
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Configuracion SMTP invalida.");
  await saveMailConfig({
    ...parsed.data,
    smtpRequireTls: parsed.data.smtpRequireTls === "true",
    smtpSecure: parsed.data.smtpSecure === "true"
  });
  res.redirect("/app/emails");
});

router.post("/app/emails/resend-service", requireAdmin, async (req, res) => {
  const parsed = z.object({ serviceId: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Servicio invalido.");
  const service = await getService(parsed.data.serviceId);
  if (!service || service.status !== "COMPLETED") return res.status(404).send("Reporte no disponible.");
  const to = serviceRecipient(service);
  if (!to) return res.status(400).send("El cliente o sucursal no tiene correo.");
  await sendMail({
    to,
    subject: `Reenvio reporte de servicio Lucmatek ${service.serviceNumber}`,
    html: serviceCompletedEmail({ service })
  });
  res.redirect("/app/emails");
});

router.post("/app/emails/resend-lead", requireAdmin, async (req, res) => {
  const parsed = z.object({ leadId: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Lead invalido.");
  const lead = await prisma.lead.findUnique({ where: { id: parsed.data.leadId } });
  if (!lead) return res.status(404).send("Lead no encontrado.");
  const mailConfig = await getMailConfig();
  await sendMail({
    to: mailConfig.mailTo,
    subject: `Reenvio lead Lucmatek: ${lead.name}`,
    html: leadOwnerEmail({ lead })
  });
  res.redirect("/app/emails");
});

module.exports = router;

