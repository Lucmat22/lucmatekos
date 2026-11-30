# LucmatekOS

> **Pieza de portafolio de Lucas Matías Guanin Chusin (Lucmatek, Quito, Ecuador).**
> Sistema real, usado en producción por Lucmatek para operar su servicio técnico.
> Esta copia pública está **saneada**: no incluye el `.env` real (el `.env.example` trae las claves vacías), ni bases de datos SQLite, ni respaldos, ni fotos de servicios de clientes.
> **Datos demo:** copia `.env.example` a `.env`, ejecuta `npm run setup` y el seed crea el administrador inicial con los valores `SEED_ADMIN_*` que definas (si omites la clave, genera una temporal y la muestra una sola vez en consola). Desde el panel puedes registrar clientes y órdenes de ejemplo.


Sistema interno para registrar clientes, sucursales, equipos, componentes, ordenes de servicio, materiales, fotos, reportes y feedback validado por numero de servicio.

## Puesta en marcha rapida (Windows)

```powershell
cd 10_APPS_Y_SITIOS\LucmatekOS
.\start.bat
```

`start.bat` instala dependencias, genera el cliente de Prisma, sincroniza la base de datos, completa el `SETUP_TOKEN` del `.env` y arranca el servidor. En Linux/macOS usa `./start.sh`.

## Puesta en marcha local

```powershell
cd 10_APPS_Y_SITIOS\LucmatekOS
Copy-Item .env.example .env
npm run setup
npm run dev
```

El script `npm run setup` equivale a instalar dependencias, generar Prisma, verificar el `.env`, sincronizar la base y crear el administrador inicial, todo en un solo comando.

## Variables del `.env`

| Variable | Obligatoria | Descripción |
|---|---|---|
| `DATABASE_URL` | Sí | `file:./dev.db` (base SQLite). |
| `PORT` | No | Puerto del servidor; por defecto `4000`. |
| `SESSION_SECRET` | Sí | Frase larga y aleatoria para firmar las sesiones. |
| `PUBLIC_BASE_URL` | Sí | URL pública de la app, p. ej. `https://app.lucmatek.com`. |
| `PUBLIC_SITE_ORIGIN` | Sí | Orígenes permitidos para la API pública, separados por comas. |
| `SETUP_TOKEN` | Sí | Token privado para `/__lucmatek_setup` y diagnóstico. Lo genera `npm run fix-env` si falta. |
| `SMTP_*` | Recom. | Credenciales del correo saliente. |
| `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` | No | Solo para crear/cambiar el administrador con `npm run seed`. |

Abrir: `http://localhost:4000`

Si Prisma devuelve un `Schema engine error` vacio en Windows, usa este fallback:

```powershell
npx prisma migrate diff --from-empty --to-schema-datamodel .\prisma\schema.prisma --script | npx prisma db execute --stdin --schema .\prisma\schema.prisma
npm run prisma:generate
```

Usuario inicial por defecto:

- Email: `admin@lucmatek.com`
- Clave: se genera al ejecutar `npm run seed` y aparece una sola vez en la terminal.

Tambien puedes definir `SEED_ADMIN_EMAIL` y `SEED_ADMIN_PASSWORD` antes de ejecutar el seed. Cambia la clave apenas se use por primera vez.

En hostings sin consola, LucmatekOS puede inicializarse al arrancar si defines:

- `AUTO_PRISMA_PUSH=true`
- `SETUP_TOKEN=un_token_privado_temporal`
- `SEED_ADMIN_EMAIL=admin@lucmatek.com`
- `SEED_ADMIN_PASSWORD=una_clave_segura_temporal`

Con eso crea/sincroniza la base SQLite y crea el primer administrador automaticamente si todavia no existe uno.
Si no tienes consola y necesitas forzar la inicializacion desde navegador, abre `/__lucmatek_setup?token=TU_SETUP_TOKEN`.

## Correos

Configura SMTP en `.env` o desde `/app/emails` con un usuario administrador. La configuracion guardada desde la interfaz tiene prioridad sobre `.env`.

Si SMTP no esta configurado, el sistema registra el intento en la tabla `EmailLog` y lo imprime como simulacion para pruebas. Los correos de claves/restablecimiento se registran con contenido sensible omitido.

La pagina publica `Lucmatek.com/index.html` envia el formulario a `/api/public/contact` cuando esta publicada en el mismo dominio. Si se abre como archivo local, intenta usar `http://localhost:4000/api/public/contact`.

## Integracion con el tema WordPress

El tema `LucmatekWPTheme/lucmatek` puede registrar los formularios publicos como leads dentro de LucmatekOS.

En WordPress abre `Apariencia > Personalizar > Integraciones Lucmatek` y configura:

- `LucmatekOS API publica`: `https://lucmatek.com/api/public` o `https://app.lucmatek.com/api/public`
- `URL de acceso a LucmatekOS`: `https://lucmatek.com/app` o `https://app.lucmatek.com/app`

Tambien puedes definirlo en `wp-config.php`:

```php
define('LUCMATEKOS_API_BASE', 'https://lucmatek.com/api/public');
define('LUCMATEKOS_APP_URL', 'https://lucmatek.com/app');
```

Si esa API no esta configurada o no responde, el tema conserva el envio anterior por `wp_mail` como respaldo.

## Backups

```powershell
npm run backup
```

El backup copia `prisma/dev.db` en `backups/` con fecha y hora, verifica la integridad del snapshot SQLite, guarda su checksum y conserva automaticamente solo los 10 backups mas recientes.

## Scripts disponibles

| Comando | Descripción |
|---|---|
| `npm run setup` | Instalación completa: dependencias, Prisma, `.env` y administrador inicial. |
| `npm run dev` / `start` | Arranca el servidor. |
| `npm run hosting` | Arranca el punto de entrada para hostings (`hosting-server.js`). |
| `npm run fix-env` | Verifica y completa el `.env` (genera `SETUP_TOKEN` si falta). |
| `npm run seed` | Crea/ajusta el administrador inicial. |
| `npm run backup` | Backup verificado de la base de datos. |
| `npm run prisma:generate` | Genera el cliente de Prisma. |

## Flujo principal

1. Admin crea tecnicos.
2. Admin/tecnico registra clientes, sucursales, equipos y componentes.
3. Se crea una orden de servicio con numero unico.
4. Se asignan tecnicos, equipos, tareas, materiales e imagenes.
5. Al finalizar, se genera reporte y se envia correo al cliente.
6. El cliente comenta usando su numero de servicio cuando el trabajo ya esta finalizado.

## Antes de subir a produccion

- No subas `.env`, `prisma/dev.db`, `prisma/sessions.sqlite`, `backups/`, `uploads/` ni `node_modules/`.
- Define `SESSION_SECRET`, `PUBLIC_BASE_URL`, `PUBLIC_SITE_ORIGIN` y SMTP en el servidor.
- Ejecuta `npx prisma db push` en la base de datos de produccion antes del primer arranque.
- Si compartiste una clave SMTP durante pruebas, rota esa clave antes de publicar.

## Auditoría de agosto 2026 — cambios aplicados

Este proyecto fue auditado y mejorado en agosto de 2026. Los cambios principales son:

- **Sesiones persistentes**: las sesiones ahora se guardan en `prisma/sessions.sqlite` (con `connect-sqlite3`), por lo que los usuarios no se cierran sesión al reiniciar el servidor.
- **Seguridad anti-traversal**: la eliminación de fotos de servicios valida que la ruta pertenezca a `uploads/service-photos/` antes de borrar nada.
- **Setup protegido**: `/__lucmatek_setup` y `/__lucmatek_boot_error` solo aceptan `SETUP_TOKEN`; `SEED_ADMIN_PASSWORD` dejó de funcionar como token de administración.
- **Health check mejorado**: `/__lucmatek_health` ahora devuelve JSON con el estado del runtime, el uptime y la conexión a la base de datos.
- **Seed robusto**: `npm run seed` ya no falla ni modifica la clave del administrador existente a menos que definas `SEED_ADMIN_PASSWORD`.
- **Backups verificados**: con chequeo de integridad SQLite, checksum y retención automática de 10 copias.
- **Punto de entrada consistente**: `hosting-server.js` usa el mismo puerto por defecto (4000) y la misma política de tokens.
- **Arranque guiado**: `start.bat` / `start.sh` y `npm run setup` automatizan la puesta en marcha y completan el `SETUP_TOKEN` del `.env`.
