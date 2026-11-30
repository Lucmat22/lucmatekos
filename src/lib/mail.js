const nodemailer = require("nodemailer");
const { prisma } = require("./prisma");

/**
 * Escape HTML in email templates to prevent XSS.
 */
function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

const MAIL_SETTING_KEYS = [
  "SMTP_HOST",
  "SMTP_PORT",
  "SMTP_SECURE",
  "SMTP_REQUIRE_TLS",
  "SMTP_USER",
  "SMTP_PASS",
  "MAIL_FROM",
  "MAIL_TO"
];

function boolValue(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  return ["true", "1", "yes", "on"].includes(String(value).toLowerCase());
}

async function getStoredSettings() {
  const settings = await prisma.appSetting.findMany({
    where: { key: { in: MAIL_SETTING_KEYS } }
  });
  return Object.fromEntries(settings.map((setting) => [setting.key, setting.value]));
}

async function getMailConfig() {
  const stored = await getStoredSettings();
  return {
    smtpHost: stored.SMTP_HOST || process.env.SMTP_HOST || "",
    smtpPort: Number(stored.SMTP_PORT || process.env.SMTP_PORT || 587),
    smtpSecure: boolValue(stored.SMTP_SECURE, process.env.SMTP_SECURE === "true"),
    smtpRequireTls: boolValue(stored.SMTP_REQUIRE_TLS, process.env.SMTP_REQUIRE_TLS === "true"),
    smtpUser: stored.SMTP_USER || process.env.SMTP_USER || "",
    smtpPass: stored.SMTP_PASS || process.env.SMTP_PASS || "",
    mailFrom: stored.MAIL_FROM || process.env.MAIL_FROM || "Lucmatek <contacto@lucmatek.com>",
    mailTo: stored.MAIL_TO || process.env.MAIL_TO || "recepcion@lucmatek.com"
  };
}

async function saveMailConfig(input) {
  const current = await getMailConfig();
  const values = {
    SMTP_HOST: input.smtpHost,
    SMTP_PORT: String(input.smtpPort || 587),
    SMTP_SECURE: input.smtpSecure ? "true" : "false",
    SMTP_REQUIRE_TLS: input.smtpRequireTls ? "true" : "false",
    SMTP_USER: input.smtpUser,
    SMTP_PASS: input.smtpPass || current.smtpPass,
    MAIL_FROM: input.mailFrom,
    MAIL_TO: input.mailTo
  };

  await prisma.$transaction(Object.entries(values).map(([key, value]) => prisma.appSetting.upsert({
    where: { key },
    create: { key, value: String(value || "") },
    update: { value: String(value || "") }
  })));
}

function hasSmtpConfig(config) {
  return Boolean(config.smtpHost && config.smtpUser && config.smtpPass);
}

function safeLogBody(subject, body) {
  const sensitive = /clave|password|restablecer|reset|temporal/i.test(subject || "");
  if (sensitive) return "[contenido sensible omitido]";
  return String(body || "").replace(/\s+/g, " ").trim().slice(0, 1200);
}

function createTransporter(config) {
  return nodemailer.createTransport({
    host: config.smtpHost,
    port: config.smtpPort,
    secure: config.smtpSecure,
    requireTLS: config.smtpRequireTls,
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 12000,
    auth: {
      user: config.smtpUser,
      pass: config.smtpPass
    },
    tls: {
      minVersion: "TLSv1.2"
    }
  });
}

/**
 * Send an email. If SMTP is not configured, logs the email
 * to the database and console instead.
 */
async function sendMail({ to, subject, html, text }) {
  const body = text || html.replace(/<[^>]+>/g, " ");
  const logBody = safeLogBody(subject, body);
  const config = await getMailConfig();

  if (!hasSmtpConfig(config)) {
    await prisma.emailLog.create({
      data: { to, subject, body: logBody, status: "NO_SMTP_CONFIG" }
    });
    console.log(`[EMAIL MOCK] ${to} | ${subject}\n${logBody.substring(0, 200)}...`);
    return { mocked: true };
  }

  try {
    const transporter = createTransporter(config);
    await transporter.sendMail({
      from: config.mailFrom,
      to,
      subject,
      html,
      text: body
    });
    await prisma.emailLog.create({ data: { to, subject, body: logBody, status: "SENT" } });
    return { sent: true };
  } catch (error) {
    await prisma.emailLog.create({
      data: { to, subject, body: logBody, status: "ERROR", error: error.message }
    });
    console.error("[EMAIL ERROR]", error.message);
    // Email failure should not crash the main workflow.
    return { error: error.message };
  }
}

function leadOwnerEmail({ lead }) {
  return `
    <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px">
      <h2 style="color:#f97316;border-bottom:2px solid #f97316;padding-bottom:12px">Nuevo contacto desde Lucmatek.com</h2>
      <table style="width:100%;border-collapse:collapse;margin-top:16px">
        <tr><td style="padding:8px 0;font-weight:bold;color:#64748b;width:120px">Nombre:</td><td style="padding:8px 0">${esc(lead.name)}</td></tr>
        <tr><td style="padding:8px 0;font-weight:bold;color:#64748b">Empresa:</td><td style="padding:8px 0">${esc(lead.company || "-")}</td></tr>
        <tr><td style="padding:8px 0;font-weight:bold;color:#64748b">Servicio:</td><td style="padding:8px 0">${esc(lead.service || "-")}</td></tr>
        <tr><td style="padding:8px 0;font-weight:bold;color:#64748b">Telefono:</td><td style="padding:8px 0">${esc(lead.phone || "-")}</td></tr>
        <tr><td style="padding:8px 0;font-weight:bold;color:#64748b">Email:</td><td style="padding:8px 0">${esc(lead.email || "-")}</td></tr>
      </table>
      <div style="margin-top:16px;padding:16px;background:#f8fafc;border-radius:8px">
        <p style="font-weight:bold;color:#64748b;margin:0 0 8px">Mensaje:</p>
        <p style="margin:0">${esc(lead.message || "-")}</p>
      </div>
    </div>
  `;
}

function leadClientEmail({ lead }) {
  return `
    <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px">
      <h2 style="color:#f97316">Recibimos tu solicitud en Lucmatek</h2>
      <p>Hola <strong>${esc(lead.name)}</strong>, gracias por contactarnos.</p>
      <p>Registramos tu solicitud sobre <strong>${esc(lead.service || "servicios Lucmatek")}</strong>. Te responderemos para coordinar la revision inicial.</p>
      <div style="margin-top:16px;padding:16px;background:#f8fafc;border-radius:8px">
        <p style="font-weight:bold;color:#64748b;margin:0 0 8px">Tu mensaje:</p>
        <p style="margin:0">${esc(lead.message || "Sin mensaje adicional.")}</p>
      </div>
      <hr style="margin:24px 0;border:none;border-top:1px solid #e2e8f0">
      <p style="color:#94a3b8;font-size:14px">Lucmatek<br>Quito, Ecuador</p>
    </div>
  `;
}

function serviceCompletedEmail({ service }) {
  const baseUrl = process.env.PUBLIC_BASE_URL || "http://localhost:4000";
  const reportPath = service.publicReportToken
    ? `/service/report/${esc(service.publicReportToken)}`
    : `/service/${esc(service.serviceNumber)}/report`;
  return `
    <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px">
      <h2 style="color:#f97316;border-bottom:2px solid #f97316;padding-bottom:12px">Servicio Lucmatek finalizado</h2>
      <p>El servicio <strong>${esc(service.serviceNumber)}</strong> fue marcado como finalizado.</p>
      <table style="width:100%;border-collapse:collapse;margin-top:16px">
        <tr><td style="padding:8px 0;font-weight:bold;color:#64748b;width:130px">Cliente:</td><td style="padding:8px 0">${esc(service.client.name)}</td></tr>
        <tr><td style="padding:8px 0;font-weight:bold;color:#64748b">Sucursal:</td><td style="padding:8px 0">${esc(service.branch.name)}</td></tr>
      </table>
      <div style="margin-top:16px;padding:16px;background:#f8fafc;border-radius:8px">
        <p style="font-weight:bold;color:#64748b;margin:0 0 8px">Resumen:</p>
        <p style="margin:0">${esc(service.summary || "-")}</p>
      </div>
      <div style="margin-top:12px;padding:16px;background:#f8fafc;border-radius:8px">
        <p style="font-weight:bold;color:#64748b;margin:0 0 8px">Recomendaciones:</p>
        <p style="margin:0">${esc(service.recommendations || "-")}</p>
      </div>
      <div style="margin-top:24px;text-align:center">
        <a href="${esc(baseUrl)}${reportPath}" style="display:inline-block;background:#f97316;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:bold;margin:4px">Ver reporte</a>
        <a href="${esc(baseUrl)}/service/${esc(service.serviceNumber)}/feedback" style="display:inline-block;background:#1e293b;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:bold;margin:4px">Dar feedback</a>
      </div>
      <p style="margin-top:24px;color:#94a3b8;font-size:14px;text-align:center">Numero de servicio: <strong>${esc(service.serviceNumber)}</strong></p>
    </div>
  `;
}

function passwordResetEmail({ user, resetUrl }) {
  return `
    <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px">
      <h2 style="color:#f97316;border-bottom:2px solid #f97316;padding-bottom:12px">Restablecer acceso a LucmatekOS</h2>
      <p>Hola <strong>${esc(user.fullName)}</strong>, recibimos una solicitud para restablecer tu clave.</p>
      <p>Este enlace vence en 30 minutos. Si no solicitaste el cambio, puedes ignorar este correo.</p>
      <div style="margin-top:24px;text-align:center">
        <a href="${esc(resetUrl)}" style="display:inline-block;background:#f97316;color:#fff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:bold">Crear nueva clave</a>
      </div>
      <p style="margin-top:24px;color:#64748b;font-size:13px;word-break:break-all">${esc(resetUrl)}</p>
    </div>
  `;
}

function adminPasswordResetEmail({ user, temporaryPassword }) {
  return `
    <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px">
      <h2 style="color:#f97316;border-bottom:2px solid #f97316;padding-bottom:12px">Nueva clave temporal LucmatekOS</h2>
      <p>Hola <strong>${esc(user.fullName)}</strong>, un administrador genero una nueva clave temporal para tu cuenta.</p>
      <div style="margin-top:16px;padding:16px;background:#f8fafc;border-radius:8px">
        <p style="font-weight:bold;color:#64748b;margin:0 0 8px">Clave temporal:</p>
        <p style="font-size:22px;font-weight:bold;margin:0">${esc(temporaryPassword)}</p>
      </div>
      <p style="margin-top:16px;color:#64748b">Ingresa y cambiala cuando sea posible.</p>
    </div>
  `;
}

module.exports = {
  sendMail,
  getMailConfig,
  saveMailConfig,
  leadOwnerEmail,
  leadClientEmail,
  serviceCompletedEmail,
  passwordResetEmail,
  adminPasswordResetEmail
};
