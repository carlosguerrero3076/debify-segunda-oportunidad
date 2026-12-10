# Debify — Módulo de documentación (sustituto de Parallel)

Software propio para reemplazar Parallel (600 €/mes) en el único uso que
Debify le da hoy: enviar a cada cliente un enlace por email con un
cuestionario guiado que recopila la información y documentos exigidos por la
Ley Concursal / Ley de Segunda Oportunidad, mostrando en todo momento el %
de expediente completado, hasta que el abogado puede redactar la demanda.

## Cómo funciona (resumen)

1. El abogado da de alta un expediente desde el panel interno con el nombre
   y email del cliente.
2. El sistema genera un enlace único y personal, y "envía" un email al
   cliente (de momento simulado, ver más abajo).
3. El cliente abre el enlace, sin necesidad de registrarse, y va rellenando
   campos y subiendo documentos organizados por bloques (identidad,
   ingresos, cuentas bancarias, deudas, patrimonio, crédito público).
4. El % de completado se recalcula al instante, en global y por bloque.
5. El abogado ve el estado de todos los expedientes desde el panel, puede
   rechazar un documento con un motivo (el cliente lo ve y lo vuelve a
   subir), y descargar toda la documentación de un expediente en un .zip.
6. Al llegar al 100 %, el sistema avisa automáticamente al equipo legal.

El checklist de bloques y documentos **no está grabado a fuego en el
código**: se edita desde "Configuración del checklist" en el panel, así que
si el despacho cambia de criterio o la ley cambia, no hace falta tocar nada
de programación.

## Requisitos

- Node.js **22.5 o superior** (usa el módulo nativo `node:sqlite`, por eso
  no hace falta instalar nada con `npm install`: este proyecto no tiene
  dependencias externas). Comprueba tu versión con `node -v`.

  > Nota: en el entorno donde se ha construido este proyecto no había acceso
  > al registro de npm, así que todo está hecho con la librería estándar de
  > Node (servidor HTTP, base de datos SQLite embebida, generación de ZIP).
  > Es intencionado y no falta nada por instalar. Si en vuestro entorno de
  > desarrollo sí tenéis acceso a npm y preferís usar Express/Postgres/etc.,
  > es una migración sencilla porque toda la lógica de datos está aislada en
  > `db.js`.

## Puesta en marcha

```bash
# 1. Copiar la configuración de ejemplo (opcional, funciona sin hacerlo)
cp .env.example .env
# Edita .env y cambia especialmente ADMIN_KEY antes de usarlo en serio.

# 2. Arrancar
node server.js
```

Verás algo así:

```
Panel interno:  http://localhost:3000/admin/?key=cambia-esta-clave
```

Abre esa URL en el navegador (la clave se guarda automáticamente para no
tener que volver a escribirla). Desde ahí:

- **Expedientes**: crea un expediente nuevo → se genera el enlace del
  cliente y se registra el email "enviado".
- **Configuración del checklist**: añade, edita o elimina bloques y
  documentos/campos.

El enlace de cada cliente tiene esta forma:
`http://localhost:3000/cliente/?token=xxxxxxxx` — no necesita contraseña,
el token del enlace es su acceso.

## Envío de emails (importante)

**De momento los emails NO se envían de verdad.** Se escriben en
`data/emails.log` y en la consola del servidor, para poder probar todo el
flujo sin depender de un proveedor. Cuando queráis activarlo:

1. Contratad un proveedor transaccional (SendGrid, Postmark, Amazon SES, o
   vuestro propio SMTP).
2. Editad `lib/mailer.js` y sustituid el cuerpo de `enviarEmail()` por la
   llamada real a la API de ese proveedor (hay un ejemplo comentado con
   SendGrid dentro del archivo). El resto de la aplicación no cambia.

## Recordatorios automáticos

`scripts/enviar-recordatorios.js` avisa a los clientes que llevan 3 o 7 días
sin actividad y no han llegado al 100 %. No depende de que el servidor esté
encendido. Para automatizarlo, añadid una tarea programada (cron) que lo
ejecute una vez al día, por ejemplo:

```
0 9 * * *  cd /ruta/al/proyecto && node scripts/enviar-recordatorios.js
```

## Seguridad — pendiente antes de producción

Este MVP resuelve la funcionalidad, pero antes de usarlo con datos reales
de clientes hay que reforzar:

- **Autenticación real del panel interno.** Ahora mismo se protege con una
  única clave compartida (`ADMIN_KEY`). Para un despacho con varios
  abogados hace falta login por usuario y registro de quién hace qué
  (ya existe una tabla `auditoria` que registra las acciones, pero no
  usuarios identificados individualmente).
- **HTTPS** en producción (este servidor de ejemplo habla HTTP plano;
  desplegadlo detrás de un proxy con TLS, o añadid un certificado).
- **Copias de seguridad** periódicas de `data/debify.sqlite` y de la
  carpeta `uploads/` (ahí vive toda la documentación de los clientes).
- Revisar con vuestro DPO/asesoría el tratamiento de datos personales y
  financieros (RGPD) — cifrado en reposo del volumen donde corra esto,
  política de retención y borrado, etc.

## Estructura del proyecto

```
server.js                  Servidor HTTP y rutas de la API
db.js                       Base de datos (SQLite embebida) y lógica de negocio
lib/mailer.js                Envío de emails (stub, sustituible)
lib/zip.js                   Generador de .zip sin dependencias
scripts/enviar-recordatorios.js   Recordatorios de inactividad
public/admin/                Panel interno (abogados/administración)
public/cliente/               Formulario público del cliente
data/                         Base de datos y log de emails (se crea sola)
uploads/                       Documentos subidos por los clientes
```

## Próximos pasos sugeridos

- Añadir firma electrónica antes de la fase de redacción.
- Añadir verificación automática (OCR) de los documentos subidos.
- Login individual por abogado, con permisos.
- Cuando se aborde la sustitución de HubSpot, decidir si ese módulo vive en
  el mismo proyecto o en uno separado que comparta la misma base de datos
  de clientes.


## Cuentas de empleados y portal de cliente (diciembre 2026)

### Acceso del equipo (sustituye la clave única)
- Cada persona entra en `/admin/` con **su email y su contraseña** (mín. 12
  caracteres, letras y números). Sesión en cookie HttpOnly de 12 h.
- Roles (tabla `ROLES` en `lib/auth.js`):
  - **Administración**: todo, incluidas cuentas, configuración del checklist e impagados.
  - **Ventas**: ver/crear expedientes, ficha, comentarios, propuestas, ver impagados.
  - **Documental**: ver/crear expedientes, ficha, comentarios, ver/validar/rechazar documentos, recordatorios.
  - **Abogados**: ver expedientes, ficha, fases, comentarios, ver/validar/rechazar documentos, ver impagados.
- **Primer arranque**: si no hay ninguna cuenta, `/admin/` pide la clave
  actual (`ADMIN_KEY`) para crear la primera cuenta admin. A partir de ahí la
  clave única ya no abre el panel (salvo `PERMITIR_CLAVE_ADMIN=1`, solo para
  una transición).
- Altas desde "Empleados y accesos": el sistema genera una contraseña
  provisional que se muestra una sola vez; el empleado debe cambiarla al entrar.
- Todo queda en la tabla `auditoria` con el email de quien lo hizo.

### Chat interno (`/admin/?vista=chat`)

- General está disponible para todo el equipo activo. Administración asigna los
  otros cuatro canales. Por defecto no tienen miembros; al añadir a alguien, solo
  puede ver los mensajes nuevos. La baja corta el acceso en el servidor.
- Los mensajes directos se limitan a la pareja de empleados. Administración no
  puede leer los directos ajenos desde el panel ni abrir canales a los que no pertenece.
- Solo cuentas individuales del equipo. Mensajes de texto, sin expedientes,
  adjuntos, integración externa, envíos de correo ni notificaciones fuera de Debify.
- La versión inicial no tiene borrado/retención configurables. El historial vive en
  el SQLite persistente de Debify. Usar para coordinación interna, no para archivos
  ni información de clientes.

### Recuperar contraseña de equipo (`/admin/`)
Con `ADMIN_RESET_ORIGIN=https://admin.debify.es` y el proveedor Resend ya
configurado, el acceso de equipo muestra «¿Has olvidado la contraseña?».
El enlace solo llega al correo registrado de una cuenta activa y caduca
tras 30 minutos. La aplicación nunca registra su contenido, ni siquiera en
modo simulado. El token se guarda solo como hash y la URL lo lleva en un
fragmento que no se envía al servidor al abrir la página. Cambiar la contraseña
consume el enlace y cierra todas las sesiones de esa cuenta. No modifica el
portal de clientes. Para desactivar la función, elimina `ADMIN_RESET_ORIGIN`.

### Portal del cliente (`/portal/`)
- El cliente escribe su email y recibe un enlace de un solo uso (30 min).
  Solo ve los expedientes de ese email: fase, % aportado y % validado,
  documentos pendientes / a corregir / en revisión / validados, pagado y
  pendiente (si el panel de cobros lo ha sincronizado) y próximos pasos.
- Los enlaces personales de documentación (`/cliente/?token=`) siguen
  funcionando y tienen un botón "Mi área privada".

### Sincronización desde el panel de cobros
`POST /api/sync/panel` con `Authorization: Bearer <SYNC_KEY>` y
`{"origen":"panel","filas":[{"codigo":"DEB02640","email":"…","nombre":"…","fase":"…","pagado":0,"debe":0,"total":0,"proxima_cuota":"…","proximos_pasos":["…"]}]}`.
Solo inserta o actualiza (nunca borra). El código DEB se enlaza con el
expediente por el campo "Código en el panel de cobros" de la ficha, o por
email si es único.

### Variables de entorno nuevas
| Variable | Para qué |
|---|---|
| `BASE_URL` | URL pública (https) — activa cookies `Secure` y HSTS |
| `SYNC_KEY` | clave larga aleatoria para la sincronización del panel |
| `SYNC_ORIGINS` | orígenes del navegador permitidos para la sincronización (CORS), separados por comas |
| `DROPBOX_APP_KEY`, `DROPBOX_APP_SECRET`, `DROPBOX_REFRESH_TOKEN` | app de Dropbox (carpeta de aplicación). Con las tres, al llegar un expediente al 100 % validado se suben sus documentos a `/Expedientes/<id> - <nombre>/` (una sola vez; si falla, se reintenta cada hora). `DROPBOX_CARPETA` cambia la carpeta raíz |
| `PERMITIR_CLAVE_ADMIN` | `1` solo durante la transición; por defecto desactivado |

### Avisos al cliente por % validado (diciembre 2026)
Cada vez que el equipo pulsa **Validar** (y en un repaso cada hora) se
comprueba el % de documentación obligatoria validada del expediente
(`lib/avisos-validacion.js`):
- **Hitos 25 %, 50 %, 75 % y 90 %** → correo corto al cliente: "Llevas un X %
  de tu documentación validada… Te queda un Y % para finalizar", con su enlace
  personal y la lista de lo que falta (a corregir, pendiente de aportar y en
  revisión). Un solo correo por hito y expediente; si se cruzan varios de
  golpe, solo se envía el más alto y los inferiores quedan marcados.
- **100 % validado** → correo "Documentación completa" (gracias, el equipo ya
  la tiene y qué viene después). Una sola vez por expediente y sin correo de
  hito a la vez. El aviso interno que ya había al 100 % aportado no cambia.
- Lo enviado queda en `expedientes.hitos_validacion_enviados` (JSON) y
  `expedientes.completa_cliente_enviado_at`, y en `auditoria`
  (`aviso_cliente_hito`, `aviso_cliente_completa`, `aviso_cliente_error`).
- Si el % baja (un rechazo o un documento nuevo anulan una validación) no se
  borra nada: los hitos ya enviados no se reenvían.
- Si un envío falla, se deshace la reserva y se reintenta en el siguiente
  repaso horario o validación.
- Mismo mailer y remitente (`EMAIL_FROM`) que el resto. El recordatorio de
  48 h de inactividad (`scripts/enviar-recordatorios.js`) sigue igual.
- Al desplegar, los expedientes empiezan en 0 % validado (la validación es
  nueva), así que no se envía ningún aviso hasta que el equipo valide.

### Pruebas
`npm test` (Node ≥ 22.5): base de datos temporal y datos ficticios; el
mailer se sustituye por un simulador, nunca se envían correos reales.
