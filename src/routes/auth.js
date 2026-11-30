const express = require("express");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const rateLimit = require("express-rate-limit");
const { z } = require("zod");
const { prisma } = require("../lib/prisma");
const { createCaptcha, verifyCaptcha } = require("../lib/captcha");
const { sendMail, passwordResetEmail } = require("../lib/mail");
const { layout, escapeHtml } = require("../views/layout");

const router = express.Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  standardHeaders: true,
  legacyHeaders: false,
  message: "Demasiados intentos. Intenta nuevamente en 15 minutos."
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
  captcha: z.string().min(1)
});

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

router.get("/", (req, res) => {
  if (req.session.user) return res.redirect("/app");
  res.redirect("/login");
});

router.get("/login", (req, res) => {
  const captchaQuestion = createCaptcha(req);
  res.send(layout({
    title: "Ingreso",
    content: `<section class="login-card">
      <h1>LucmatekOS</h1>
      <p>Sistema interno de ordenes de servicio, equipos y reportes.</p>
      <form method="post" action="/login" class="stack">
        <label>Email<input type="email" name="email" required autocomplete="username"></label>
        <label>Clave<input type="password" name="password" required autocomplete="current-password"></label>
        <label>Verificacion: ${escapeHtml(captchaQuestion)}<input name="captcha" required inputmode="numeric" autocomplete="off"></label>
        <button class="primary">Ingresar</button>
      </form>
      <p class="auth-link"><a href="/forgot-password">Olvide mi clave</a></p>
    </section>`
  }));
});

router.post("/login", loginLimiter, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Credenciales invalidas.");
  if (!verifyCaptcha(req, parsed.data.captcha)) {
    return res.status(400).send("Verificacion incorrecta. Vuelve a intentarlo.");
  }

  const user = await prisma.user.findUnique({ where: { email: parsed.data.email } });
  if (!user || !user.active) return res.status(401).send("Usuario no autorizado.");

  const valid = await bcrypt.compare(parsed.data.password, user.passwordHash);
  if (!valid) return res.status(401).send("Usuario o clave incorrectos.");

  req.session.regenerate((error) => {
    if (error) return res.status(500).send("No se pudo iniciar sesion.");
    req.session.user = {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role
    };
    res.redirect("/app");
  });
});

router.get("/forgot-password", (req, res) => {
  const captchaQuestion = createCaptcha(req);
  res.send(layout({
    title: "Restablecer clave",
    content: `<section class="login-card">
      <h1>Restablecer clave</h1>
      <p>Te enviaremos un enlace si el correo pertenece a un usuario activo.</p>
      <form method="post" action="/forgot-password" class="stack">
        <label>Email<input type="email" name="email" required autocomplete="username"></label>
        <label>Verificacion: ${escapeHtml(captchaQuestion)}<input name="captcha" required inputmode="numeric" autocomplete="off"></label>
        <button class="primary">Enviar enlace</button>
      </form>
      <p class="auth-link"><a href="/login">Volver a ingreso</a></p>
    </section>`
  }));
});

router.post("/forgot-password", loginLimiter, async (req, res) => {
  const parsed = z.object({
    email: z.string().email(),
    captcha: z.string().min(1)
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).send("Datos invalidos.");
  if (!verifyCaptcha(req, parsed.data.captcha)) {
    return res.status(400).send("Verificacion incorrecta. Vuelve a intentarlo.");
  }

  const user = await prisma.user.findUnique({ where: { email: parsed.data.email } });
  if (user?.active) {
    const token = crypto.randomBytes(32).toString("hex");
    await prisma.passwordReset.create({
      data: {
        userId: user.id,
        tokenHash: hashToken(token),
        expiresAt: new Date(Date.now() + 30 * 60 * 1000)
      }
    });
    const baseUrl = process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get("host")}`;
    await sendMail({
      to: user.email,
      subject: "Restablecer clave LucmatekOS",
      html: passwordResetEmail({ user, resetUrl: `${baseUrl}/reset-password/${token}` })
    });
  }

  res.send(layout({
    title: "Solicitud recibida",
    content: `<section class="login-card"><h1>Revisa tu correo</h1><p>Si el usuario existe y esta activo, recibira un enlace para crear una nueva clave.</p><a class="secondary" href="/login">Volver</a></section>`
  }));
});

router.get("/reset-password/:token", async (req, res) => {
  const reset = await prisma.passwordReset.findUnique({
    where: { tokenHash: hashToken(req.params.token) },
    include: { user: true }
  });
  if (!reset || reset.usedAt || reset.expiresAt < new Date() || !reset.user.active) {
    return res.status(404).send("Enlace invalido o vencido.");
  }
  const captchaQuestion = createCaptcha(req);
  res.send(layout({
    title: "Nueva clave",
    content: `<section class="login-card">
      <h1>Nueva clave</h1>
      <p>Usuario: <strong>${escapeHtml(reset.user.email)}</strong></p>
      <form method="post" action="/reset-password/${escapeHtml(req.params.token)}" class="stack">
        <label>Nueva clave<input type="password" name="password" required minlength="8" autocomplete="new-password"></label>
        <label>Confirmar clave<input type="password" name="confirmPassword" required minlength="8" autocomplete="new-password"></label>
        <label>Verificacion: ${escapeHtml(captchaQuestion)}<input name="captcha" required inputmode="numeric" autocomplete="off"></label>
        <button class="primary">Guardar clave</button>
      </form>
    </section>`
  }));
});

router.post("/reset-password/:token", loginLimiter, async (req, res) => {
  const parsed = z.object({
    password: z.string().min(8),
    confirmPassword: z.string().min(8),
    captcha: z.string().min(1)
  }).safeParse(req.body);
  if (!parsed.success || parsed.data.password !== parsed.data.confirmPassword) {
    return res.status(400).send("La clave no es valida o no coincide.");
  }
  if (!verifyCaptcha(req, parsed.data.captcha)) {
    return res.status(400).send("Verificacion incorrecta. Vuelve a intentarlo.");
  }
  const reset = await prisma.passwordReset.findUnique({
    where: { tokenHash: hashToken(req.params.token) },
    include: { user: true }
  });
  if (!reset || reset.usedAt || reset.expiresAt < new Date() || !reset.user.active) {
    return res.status(404).send("Enlace invalido o vencido.");
  }

  await prisma.$transaction([
    prisma.user.update({
      where: { id: reset.userId },
      data: { passwordHash: await bcrypt.hash(parsed.data.password, 12) }
    }),
    prisma.passwordReset.update({
      where: { id: reset.id },
      data: { usedAt: new Date() }
    })
  ]);

  res.send(layout({
    title: "Clave actualizada",
    content: `<section class="login-card"><h1>Clave actualizada</h1><p>Ya puedes ingresar con tu nueva clave.</p><a class="primary" href="/login">Ingresar</a></section>`
  }));
});

router.post("/logout", (req, res) => {
  req.session.destroy(() => res.redirect("/login"));
});

module.exports = router;
