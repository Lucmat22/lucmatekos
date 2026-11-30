const express = require("express");
const { z } = require("zod");
const { prisma } = require("../lib/prisma");
const { sendMail, getMailConfig, leadOwnerEmail, leadClientEmail } = require("../lib/mail");

const router = express.Router();

const leadSchema = z.object({
  name: z.string().min(2).max(120),
  company: z.string().max(160).optional().or(z.literal("")),
  service: z.string().max(160).optional().or(z.literal("")),
  phone: z.string().max(60).optional().or(z.literal("")),
  email: z.string().email().optional().or(z.literal("")),
  message: z.string().max(2000).optional().or(z.literal("")),
  source: z.string().max(80).optional().or(z.literal("")),
  website: z.string().max(120).optional().or(z.literal(""))
});

router.post("/contact", async (req, res) => {
  try {
    const parsed = leadSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ ok: false, message: "Revisa los datos del formulario." });
    }
    if (parsed.data.website) {
      return res.status(400).json({ ok: false, message: "Solicitud rechazada." });
    }

    const { website: _website, ...leadData } = parsed.data;
    const lead = await prisma.lead.create({ data: leadData });

    res.json({
      ok: true,
      message: "Solicitud registrada. Recibiras una confirmacion por correo si ingresaste email."
    });

    setTimeout(async () => {
      try {
        const mailConfig = await getMailConfig();
        await Promise.allSettled([
          sendMail({
            to: mailConfig.mailTo,
            subject: `Nuevo contacto Lucmatek: ${lead.name}`,
            html: leadOwnerEmail({ lead })
          }),
          lead.email ? sendMail({
            to: lead.email,
            subject: `Lucmatek recibio tu solicitud`,
            html: leadClientEmail({ lead })
          }) : Promise.resolve()
        ]);
      } catch (error) {
        console.error("[LEAD EMAIL ERROR]", error.message);
      }
    }, 0);
  } catch (error) {
    console.error("[PUBLIC CONTACT ERROR]", error);
    return res.status(500).json({
      ok: false,
      message: "No se pudo registrar la solicitud. Escribenos por WhatsApp directo."
    });
  }
});

module.exports = router;
