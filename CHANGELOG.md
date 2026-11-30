# CHANGELOG — Revisión y Correcciones LucmatekOS

## 2026-08-14 — Auditoría y mejoras de funcionamiento

### Seguridad
- `removeServicePhotoFiles` (eliminación de fotos de servicios) ahora valida que la ruta pertenezca a `uploads/service-photos/`, previniendo borrado arbitrario de archivos por path traversal.
- `/__lucmatek_setup` (server.js) y `/__lucmatek_boot_error` y `/__lucmatek_setup` (hosting-server.js) solo se autorizan con `SETUP_TOKEN`; `SEED_ADMIN_PASSWORD` dejó de funcionar como token de administración.
- Adición de `.gitignore` para evitar subir accidentalmente `.env`, la base de datos, sesiones, backups, uploads y dependencias.

### Estabilidad y funcionamiento
- Sesiones persistentes: el servidor ahora guarda las sesiones en `prisma/sessions.sqlite` (vía `connect-sqlite3`), por lo que los usuarios no se cierran sesión al reiniciar el servidor.
- `/__lucmatek_health` devuelve JSON con estado del runtime, uptime y salud de la base de datos (HTTP 503 si la BD no responde).
- `npm run seed` ya no aborta cuando falta `SEED_ADMIN_PASSWORD` y no modifica la clave del administrador existente salvo que se defina explícitamente.
- `npm run backup` verifica la integridad del snapshot SQLite, registra su checksum y retiene automáticamente los 10 backups más recientes.
- `hosting-server.js` usa el mismo puerto por defecto (`4000`) que `src/server.js`.

### Puesta en marcha
- Nuevos scripts: `start.bat` / `start.sh` (puesta en marcha completa guiada) y `npm run setup` / `npm run hosting` / `npm run fix-env`.
- `scripts/fix-env.js` genera un `SETUP_TOKEN` seguro si falta y reporta las variables críticas ausentes del `.env`.
- `package.json` declara la dependencia `connect-sqlite3`.


## 2026-05-13 - Configuracion manual de correo

- Agregada tabla `AppSetting` para guardar configuraciones internas sin editar `.env`.
- Agregada interfaz admin en `/app/emails` para cambiar servidor SMTP, usuario/correo de envio, remitente visible, correo receptor, puerto, TLS y SSL.
- `sendMail` ahora usa configuracion guardada en base de datos con prioridad sobre variables `.env`.
- El formulario conserva la clave SMTP actual si el campo de password se deja vacio.
- El formulario de contacto publico y reenvios internos usan el `MAIL_TO` configurado desde LucmatekOS.

## 2026-05-13 - Seguridad de acceso, borrado e informes

- Agregado captcha matematico simple en login, recuperacion de clave y feedback publico.
- Agregado flujo "Olvide mi clave" con enlace temporal por correo y vencimiento de 30 minutos.
- Agregada opcion admin para generar nueva clave temporal a tecnicos/lideres.
- Agregada eliminacion controlada de servicios solo para administradores, limpiando tareas, materiales, fotos, feedback y asignaciones.
- Cambiada numeracion de servicios a secuencial desde `LM-0000`; el siguiente servicio sera `LM-0001`.
- Agregado panel interno de informes en `/app/reports`.
- Agregado boton para abrir informe e imprimir/guardar como PDF desde el navegador.

## 2026-05-13 - Flujo operativo, roles y captura movil

- Agregado rol `LEAD_TECH` para lider tecnico/jefe de trabajo.
- Restringida la creacion, edicion, cancelacion y finalizacion de servicios a `ADMIN` y `LEAD_TECH`.
- Tecnicos operativos mantienen registro de ejecucion: tareas, materiales, fotos y verificacion de equipos asignados.
- Agregada pantalla de edicion de servicio para cambiar sucursal, agenda, alcance y tecnicos asignados.
- Agregados presets con opcion "Otro" para tareas, materiales, unidades, alcance, estados recibidos/entregados, resumen, diagnostico y recomendaciones.
- Agregada trazabilidad de quien verifico equipos, quien registro tareas y quien registro materiales.
- Mejorado el detalle del servicio con pasos visuales: equipos, tareas, evidencia y cierre.
- Mejoras responsive para celular: navegacion horizontal, tarjetas apiladas, botones de ancho completo y formularios mas comodos.

**Fecha:** 2026-05-12  
**Revisado por:** Antigravity AI (Agentes especializados)

---

## ðŸ”´ ERRORES CRÃTICOS CORREGIDOS

### 1. `public/app.css` â€” ARCHIVO FALTANTE (CREADO)
- **Problema:** `layout.js` referencia `<link rel="stylesheet" href="/app.css">` pero el archivo **no existÃ­a** en `/public/`. La app se renderizaba completamente sin estilos.
- **SoluciÃ³n:** Creado `public/app.css` completo con sistema de diseÃ±o premium: tema oscuro, tipografÃ­a Inter, paleta de marca naranja/Ã¡mbar, componentes para sidebar, cards, KPIs, tablas, formularios, badges de estado, grid de fotos, y estilos de impresiÃ³n.

### 2. `src/routes/app.js` â€” BUG EN CREACIÃ“N DE USUARIOS (lÃ­nea 109-126)
- **Problema:** El campo `password` se propagaba directamente al objeto Prisma con `...data` + `password: undefined`. Prisma rechaza campos desconocidos â†’ crash 500.
- **SoluciÃ³n:** DestructuraciÃ³n correcta: `const { password, ...userData } = data;` y solo se pasa `userData` + `passwordHash` a Prisma.

### 3. `src/routes/app.js` â€” VALIDACIÃ“N ZOD SIN TRY-CATCH
- **Problema:** Todas las llamadas `schema.parse(req.body)` lanzaban excepciones no capturadas cuando la validaciÃ³n fallaba â†’ error 500 genÃ©rico en vez de 400.
- **Archivos afectados:** CreaciÃ³n de usuarios, clientes, servicios.
- **SoluciÃ³n:** Envuelto cada `.parse()` en try-catch, retornando HTTP 400 con mensaje descriptivo para errores de validaciÃ³n.

### 4. `src/routes/app.js` â€” NULL POINTER EN CREACIÃ“N DE SERVICIO
- **Problema:** `branch` podÃ­a ser `null` si el `branchId` no existÃ­a, causando `Cannot read property 'clientId' of null`.
- **SoluciÃ³n:** Agregado check `if (!branch) return res.status(400).send("Sucursal no encontrada.");`

### 5. `src/server.js` â€” DOTENV NO ENCUENTRA .env
- **Problema:** `require("dotenv").config()` sin path explÃ­cito. Si el CWD no es la raÃ­z del proyecto, las variables de entorno no se cargan.
- **SoluciÃ³n:** `require("dotenv").config({ path: path.join(__dirname, "..", ".env") });`

### 6. `src/server.js` â€” DIRECTORIO DE UPLOADS NO EXISTE
- **Problema:** Multer intenta escribir en `uploads/service-photos/` pero el directorio podrÃ­a no existir â†’ crash `ENOENT`.
- **SoluciÃ³n:** `fs.mkdirSync(uploadDir, { recursive: true });` al inicio del servidor.

---

## ðŸŸ¡ VULNERABILIDADES DE SEGURIDAD CORREGIDAS

### 7. `src/lib/mail.js` â€” XSS EN PLANTILLAS DE EMAIL
- **Problema:** Datos de usuario (nombre, empresa, mensaje) se insertaban directamente en HTML sin escapar. Un atacante podÃ­a inyectar scripts vÃ­a el formulario de contacto.
- **SoluciÃ³n:** Creada funciÃ³n `esc()` que sanitiza todos los datos antes de insertarlos en el HTML de correos.

### 8. `src/lib/service-number.js` â€” Math.random() INSEGURO
- **Problema:** `Math.random()` no es criptogrÃ¡ficamente seguro; posible predicciÃ³n de nÃºmeros de servicio.
- **SoluciÃ³n:** Reemplazado por `crypto.randomBytes(4)` del mÃ³dulo nativo.

### 9. `src/server.js` â€” SESSION_SECRET SIN ADVERTENCIA
- **Problema:** El fallback `"dev-only-change-me"` se usaba silenciosamente en producciÃ³n.
- **SoluciÃ³n:** Agregado `console.warn()` cuando el secret no estÃ¡ configurado o es el valor por defecto.

### 10. `src/routes/app.js` â€” FEEDBACK SIN VALIDACIÃ“N NUMÃ‰RICA
- **Problema:** Los campos rating/quality/communication/punctuality aceptaban cualquier valor (NaN, negativos, >5).
- **SoluciÃ³n:** ValidaciÃ³n explÃ­cita `isNaN(v) || v < 1 || v > 5` con respuesta 400.

---

## ðŸŸ¢ MEJORAS IMPLEMENTADAS

### 11. `src/lib/prisma.js` â€” SINGLETON PATTERN
- Implementado patrÃ³n singleton para evitar agotamiento de conexiones durante recargas en desarrollo (`global.__prisma`).
- ConfiguraciÃ³n de logging condicional (warn+error en dev, solo error en prod).

### 12. `src/views/layout.js` â€” MEJORAS DE LAYOUT
- SEO: Agregados meta tags `description` y `robots: noindex, nofollow` (app interna).
- Performance: Agregados `preconnect` a Google Fonts.
- UX: Soporte para mensajes flash (`.flash-error`, `.flash-success`).
- i18n: Status badges ahora muestran texto en espaÃ±ol (Programado, En progreso, Finalizado, Cancelado).
- UI: BotÃ³n de logout muestra nombre del usuario.

### 13. `src/routes/app.js` â€” NUEVO: RUTA /app/leads
- Agregada vista de administraciÃ³n de leads para que el enlace del sidebar funcione.
- Solo accesible por administradores (`requireAdmin`).

### 14. `src/server.js` â€” PÃGINAS DE ERROR ESTILIZADAS
- Las pÃ¡ginas 404 y 500 ahora usan el CSS de la app en vez de texto plano.
- Error handler usa `_next` (convenciÃ³n para parÃ¡metro no usado).

### 15. `src/lib/mail.js` â€” EMAIL NO CRASHEA LA REQUEST
- `sendMail` ya no re-lanza excepciones de SMTP. Retorna `{ error: message }` para que el flujo principal no se interrumpa.
- Plantillas de email mejoradas con diseÃ±o inline profesional (tablas, colores de marca, botones CTA).

### 16. `src/routes/app.js` â€” VALIDACIÃ“N DE EMAIL EN CLIENTES
- Schema de email de cliente actualizado a `z.string().email().optional().or(z.literal(""))` para validar formato cuando se proporciona.
- Campos vacÃ­os se guardan como `null` en vez de strings vacÃ­os.

### 17. `src/middleware/auth.js` â€” ROBUSTEZ
- Agregado null-check para `req.session` (previene crash si el middleware de sesiÃ³n falla).
- Expone usuario via `res.locals.user` para acceso en templates.

---

## ðŸ“ ARCHIVOS MODIFICADOS

| Archivo | AcciÃ³n |
|---|---|
| `public/app.css` | **CREADO** â€” Sistema de diseÃ±o completo |
| `src/server.js` | Corregido dotenv, uploads, error pages, session warning |
| `src/routes/app.js` | Corregido user creation, validaciÃ³n, null checks, leads |
| `src/routes/auth.js` | Sin cambios (correcto) |
| `src/routes/public.js` | Sin cambios (correcto) |
| `src/views/layout.js` | Mejorado SEO, flash, i18n, font preconnect |
| `src/lib/mail.js` | Corregido XSS, mejorado templates, no re-throw |
| `src/lib/prisma.js` | Singleton pattern, logging condicional |
| `src/lib/service-number.js` | crypto.randomBytes en vez de Math.random |
| `src/middleware/auth.js` | Null checks, res.locals |
| `prisma/schema.prisma` | Sin cambios (correcto) |
| `src/seed.js` | Sin cambios (correcto) |

---

## ðŸš€ PRÃ“XIMOS PASOS RECOMENDADOS

1. **CSRF Protection** â€” Instalar `csurf` o implementar tokens anti-CSRF en formularios POST.
2. **Rate limiting por ruta** â€” Login deberÃ­a tener su propio rate limiter mÃ¡s agresivo.
3. **PaginaciÃ³n** â€” Las listas de servicios/clientes/leads crecerÃ¡n. Implementar paginaciÃ³n.
4. **Cascading deletes** â€” Definir `onDelete: Cascade` en relaciones del schema Prisma.
5. **Tests** â€” Agregar suite de tests con Jest o Vitest para rutas crÃ­ticas.
6. **Backup automÃ¡tico** â€” SQLite se puede copiar periÃ³dicamente como backup.



