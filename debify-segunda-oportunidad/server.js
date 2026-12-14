// server.js
//
// Servidor HTTP del modulo de recopilacion documental de Debify.
// Escrito solo con la libreria estandar de Node.js (http, fs, node:sqlite):
// en este entorno no hay acceso al registro de npm, y de este modo el
// proyecto arranca en cualquier maquina con "node server.js", sin
// "npm install" previo. Requiere Node.js 22.5 o superior (por node:sqlite).
//
// Estructura:
//  - Sirve el frontend estatico (public/admin y public/cliente).
//  - Expone /api/admin/... para el panel interno (abogados/administracion).
//  - Expone /api/cliente/:token/... para el formulario del cliente.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const db = require('./db');
const { enviarEmail } = require('./lib/mailer');
const { crearZip } = require('./lib/zip');
const auth = require('./lib/auth');
const chat = require('./lib/chat');
const restablecimiento = require('./lib/restablecimiento');
const { comprobarAvisosValidacion, comprobarTodosAvisosValidacion } = require('./lib/avisos-validacion');
const { correoAltaDocumental } = require('./lib/correo-alta-documental');
const { ejecutarRecordatorios } = require('./scripts/enviar-recordatorios');
const { ejecutarAvisosImpago } = require('./scripts/enviar-avisos-impago');

const PORT = process.env.PORT || 3000;
const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;
const ADMIN_KEY = process.env.ADMIN_KEY || 'cambia-esta-clave';
// Clave para que el panel de cobros (claude.ai) envíe su resumen diario.
const SYNC_KEY = process.env.SYNC_KEY || '';
// Orígenes del navegador desde los que se acepta la sincronización (CORS),
// separados por comas. Vacío = solo llamadas servidor a servidor.
const SYNC_ORIGINS = (process.env.SYNC_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
// Transición: con PERMITIR_CLAVE_ADMIN=1 la clave única antigua sigue abriendo
// el panel (como rol admin). Por defecto queda desactivada: cada empleado
// entra con su cuenta. La clave solo sirve para crear la primera cuenta admin.
const PERMITIR_CLAVE_ADMIN = process.env.PERMITIR_CLAVE_ADMIN === '1';
const COOKIE_SEGURA = BASE_URL.startsWith('https://');
const COOKIE_EMPLEADO = 'dbf_e';
const COOKIE_CLIENTE = 'dbf_c';
const HORAS_SESION_EMPLEADO = 12;
const HORAS_SESION_CLIENTE = 12;
const MINUTOS_ENLACE_CLIENTE = 30;
const HORAS_INVITACION_PORTAL_ALTA = 48;

// IMPORTANTE - PERSISTENCIA: si STORAGE_DIR esta definida (por ejemplo
// /var/data, apuntando a un Disco persistente de Render), los archivos
// subidos por los clientes se guardan ahi y sobreviven a los reinicios del
// servicio. Sin esa variable, se guardan dentro del proyecto (solo valido
// para desarrollo local, se pierden en cada reinicio en hosting con disco
// efimero).
const STORAGE_DIR = process.env.STORAGE_DIR || __dirname;
const UPLOADS_DIR = path.join(STORAGE_DIR, 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const PUBLIC_DIR = path.join(__dirname, 'public');

// ---------------------------------------------------------------------
// Utilidades HTTP
// ---------------------------------------------------------------------

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    ...cabecerasSeguridad(),
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function cabecerasSeguridad() {
  const h = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    // Los enlaces de cliente llevan un token en la URL: que no se filtre
    // a otras webs a través de la cabecera Referer.
    'Referrer-Policy': 'no-referrer',
  };
  if (COOKIE_SEGURA) h['Strict-Transport-Security'] = 'max-age=31536000';
  return h;
}

function sendError(res, status, mensaje) {
  sendJson(res, status, { error: mensaje });
}

function readJsonBody(req, maxBytes = 28 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    let excedido = false;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        // No cortamos la conexión (el proxy daría un 502): seguimos leyendo sin guardar
        // y respondemos 413 con un mensaje claro al terminar.
        chunks.length = 0;
        excedido = true;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (excedido) {
        const e = new Error('El archivo supera el límite de 20 MB');
        e.status = 413;
        return reject(e);
      }
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        reject(new Error('JSON inválido'));
      }
    });
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.pdf': 'application/pdf',
};

function serveStatic(res, filePath) {
  fs.readFile(filePath, (err, data) => {
    if (err) return sendError(res, 404, 'No encontrado');
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { ...cabecerasSeguridad(), 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
}

function clavePorDefecto() {
  return !process.env.ADMIN_KEY || ADMIN_KEY === 'cambia-esta-clave';
}

function ipDe(req) {
  const xff = req.headers['x-forwarded-for'];
  if (xff) return xff.split(',')[0].trim();
  return req.socket?.remoteAddress || null;
}

// Identifica al empleado que hace la petición (cookie de sesión). Devuelve
// { id, email, nombre, rol, debe_cambiar } o null.
function empleadoDeLaPeticion(req) {
  const token = auth.leerCookies(req)[COOKIE_EMPLEADO];
  if (token) {
    const s = db.getSesionEmpleado(auth.sha256(token));
    if (s) return { id: s.id, email: s.email, nombre: s.nombre, rol: s.rol, roles: auth.rolesDe(s), debe_cambiar: !!s.debe_cambiar, via: 'sesion' };
  }
  if (PERMITIR_CLAVE_ADMIN && !clavePorDefecto()) {
    const key = req.headers['x-admin-key'];
    if (key && auth.igualesSeguro(key, ADMIN_KEY)) {
      return { id: 0, email: 'clave-compartida', nombre: 'Clave compartida (transición)', rol: 'admin', roles: ['admin'], debe_cambiar: false, via: 'clave' };
    }
  }
  return null;
}

// Peticiones que cambian datos con sesión por cookie: exigen la cabecera
// X-Requested-With (un formulario de otra web no puede añadirla) -> CSRF.
function esEscritura(req) {
  return !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
}
function cabeceraAntiCsrf(req) {
  return req.headers['x-requested-with'] === 'debify';
}

// Permiso que exige cada ruta del panel (ver ROLES en lib/auth.js).
function permisoRuta(method, sub) {
  const [a, , c, , e] = sub;
  if (a === 'propuestas') return 'propuestas';
  if (a === 'empleados') return 'empleados';
  if (a === 'sync') return 'sync';
  if (a === 'config') return method === 'GET' ? 'expedientes.ver' : 'config';
  if (a === 'abogados') return 'expedientes.fase';
  if (a === 'documental') return 'expedientes.ver';
  if (a === 'preparar-demandas') return 'expedientes.fase';
  if (a === 'fases') return 'expedientes.ver';
  if (a === 'recordatorios') return 'recordatorios';
  if (a === 'impagos') return method === 'GET' && sub.length === 1 ? 'impagos.ver' : 'impagos.gestionar';
  if (a === 'expedientes') {
    if (sub.length === 1) return method === 'POST' ? 'expedientes.crear' : 'expedientes.ver';
    if (sub.length === 2) return 'expedientes.ver';
    if (c === 'item') return e === 'archivo' ? 'documentos.ver' : 'documentos.revisar';
    if (c === 'descargar') return 'documentos.ver';
    if (c === 'marcar-redaccion' || c === 'fase') return 'expedientes.fase';
    if (c === 'datos-cliente' || c === 'codigo') return 'expedientes.editar';
    if (c === 'comentarios') return 'comentarios';
    if (c === 'mensajes-documental') return 'documental.mensajes';
    if (c === 'propuestas') return method === 'GET' ? 'expedientes.ver' : 'propuestas';
    if (c === 'impagos') return method === 'GET' ? 'impagos.ver' : 'impagos.gestionar';
    if (c === 'perfil-cliente') return 'expedientes.ver';
  }
  return 'admin-solo';
}

// Los roles operativos no pueden entrar en áreas ajenas usando la API directa.
function accesoAreaAdmin(rol, metodo, sub) {
  if (!['abogados','documental'].includes(rol)) return true;
  const [a, id, c] = sub;
  if (a === 'documental' || a === 'fases') return metodo === 'GET' && sub.length === 1;
  if (rol === 'abogados' && ['abogados','preparar-demandas'].includes(a)) return metodo === 'GET' && sub.length === 1;
  if (a === 'recordatorios') return rol === 'documental';
  if (a === 'expedientes' && sub.length === 1) return rol === 'documental' && metodo === 'POST';
  if (a !== 'expedientes' || !/^\d+$/.test(id || '')) return false;
  if (sub.length === 2) return metodo === 'GET';
  if (['item','descargar'].includes(c)) return true;
  if (c === 'mensajes-documental') return rol === 'documental' && metodo === 'GET' && sub.length === 3;
  return rol === 'abogados' && ['fase','marcar-redaccion','datos-cliente','codigo','comentarios'].includes(c);
}

// ---------------------------------------------------------------------
// Progreso -> texto legible para notificaciones
// ---------------------------------------------------------------------

function resumenPendientes(progreso) {
  const bloquesIncompletos = progreso.bloques.filter((b) => b.porcentaje < 100);
  if (bloquesIncompletos.length === 0) return 'Ya no falta nada, ¡expediente completo!';
  return bloquesIncompletos
    .map((b) => `- ${b.nombre}: ${b.completados}/${b.total} completado (${b.porcentaje}%)`)
    .join('\n');
}

function enlaceCliente(token) {
  return `${BASE_URL}/cliente/?token=${token}`;
}

// ---------------------------------------------------------------------
// Rutas: ADMIN (panel interno de abogados / administración)
// ---------------------------------------------------------------------

async function handleAdminApi(req, res, url) {
  const empleado = empleadoDeLaPeticion(req);
  if (!empleado) {
    return sendError(res, 401, 'Sesión no iniciada o caducada. Entra con tu cuenta.');
  }
  if (empleado.via === 'sesion' && esEscritura(req) && !cabeceraAntiCsrf(req)) {
    return sendError(res, 403, 'Petición rechazada (falta la cabecera de seguridad)');
  }
  if (empleado.debe_cambiar) {
    return sendJson(res, 403, { error: 'Tienes que cambiar tu contraseña provisional antes de continuar', debeCambiar: true });
  }

  const parts = url.pathname.split('/').filter(Boolean); // ['api','admin', ...]
  const sub = parts.slice(2); // tras 'api','admin'
  // Chat solo con sesión individual. La pertenencia se aplica dentro del módulo.
  if (sub[0] === 'chat') {
    const r = await chat.ruta(req, url, sub, empleado, readJsonBody);
    return sendJson(res, r.status, r.data);
  }
  const permiso = permisoRuta(req.method, sub);
  // Con varios roles basta con que UNO permita la acción completa (área y permiso).
  if (!empleado.roles.some((r) => accesoAreaAdmin(r, req.method, sub) && auth.tienePermiso(r, permiso))) {
    return sendError(res, 403, `Tu rol (${auth.etiquetaRoles(empleado.roles)}) no tiene permiso para esta acción`);
  }
  const actor = empleado.email;

  // --- Empleados (solo admin) ---
  if (sub[0] === 'empleados') return handleEmpleados(req, res, sub, empleado);

  // GET /api/admin/sync -> estado de la última sincronización con el panel de cobros
  if (req.method === 'GET' && sub.length === 1 && sub[0] === 'sync') {
    return sendJson(res, 200, { ultima: db.ultimaSincronizacion(), configurada: !!SYNC_KEY });
  }

  // POST /api/admin/expedientes/:id/item/:itemId/validar  (DELETE = quitar validación)
  if (
    (req.method === 'POST' || req.method === 'DELETE') &&
    sub.length === 5 && sub[0] === 'expedientes' && sub[2] === 'item' && sub[4] === 'validar'
  ) {
    const id = Number(sub[1]);
    const itemId = Number(sub[3]);
    if (!db.getExpedientePorId(id)) return sendError(res, 404, 'Expediente no encontrado');
    if (req.method === 'DELETE') {
      db.quitarValidacion(id, itemId, actor);
      return sendJson(res, 200, { ok: true, progreso: db.calcularProgreso(id) });
    }
    if (!db.validarRespuesta(id, itemId, actor)) {
      return sendError(res, 400, 'Solo se puede validar un punto que el cliente ya ha aportado');
    }
    // Aviso al cliente si cruza un hito (25/50/75/90 %) o llega al 100 % validado.
    let aviso = null;
    try {
      aviso = await comprobarAvisosValidacion(id);
    } catch (err) {
      console.error('Aviso de validación:', err.message);
    }
    return sendJson(res, 200, { ok: true, progreso: db.calcularProgreso(id), avisoCliente: aviso });
  }

  // PUT /api/admin/expedientes/:id/codigo  { codigo }  -> código DEB del panel de cobros
  if (req.method === 'PUT' && sub.length === 3 && sub[0] === 'expedientes' && sub[2] === 'codigo') {
    const id = Number(sub[1]);
    if (!db.getExpedientePorId(id)) return sendError(res, 404, 'Expediente no encontrado');
    const body = await readJsonBody(req);
    const codigo = (body.codigo || '').toString().trim();
    if (codigo && !/^C?DEB[0-9A-Z]{3,}$/i.test(codigo)) return sendError(res, 400, 'Código no válido (ej. DEB02640 o CDEB00381)');
    db.actualizarCodigoExpediente(id, codigo || null, actor);
    return sendJson(res, 200, { expediente: db.getExpedientePorId(id) });
  }

  // GET /api/admin/expedientes/:id/perfil-cliente -> lo mismo que verá el cliente en su portal
  if (req.method === 'GET' && sub.length === 3 && sub[0] === 'expedientes' && sub[2] === 'perfil-cliente') {
    const exp = db.getExpedientePorId(Number(sub[1]));
    if (!exp) return sendError(res, 404, 'Expediente no encontrado');
    return sendJson(res, 200, { perfil: db.perfilCliente(exp) });
  }

  // GET o POST /api/admin/recordatorios/probar
  // Fuerza ahora mismo la comprobación de recordatorios de 48h (sin esperar
  // a que pasen esas 48h de verdad). Pensado solo para probar que el envío
  // funciona correctamente. Acepta GET (para poder probarlo abriendo la URL
  // directamente en el navegador) y POST con {"horasAviso": N} en el body,
  // o ?horasAviso=N como parámetro en la URL, para forzar el umbral.
  if (
    (req.method === 'GET' || req.method === 'POST') &&
    sub.length === 2 &&
    sub[0] === 'recordatorios' &&
    sub[1] === 'probar'
  ) {
    const body = req.method === 'POST' ? await readJsonBody(req).catch(() => ({})) : {};
    const horasAvisoQuery = url.searchParams.get('horasAviso');
    const horasAviso =
      typeof body.horasAviso === 'number'
        ? body.horasAviso
        : horasAvisoQuery !== null
        ? Number(horasAvisoQuery)
        : undefined;
    const opciones = typeof horasAviso === 'number' && !Number.isNaN(horasAviso) ? { horasAviso } : undefined;
    const enviados = await ejecutarRecordatorios(opciones);
    return sendJson(res, 200, { enviados });
  }

  // Cola interna de preparación. Usa la misma etapa efectiva que el tablero.
  if (req.method === 'GET' && sub.length === 1 && sub[0] === 'preparar-demandas') {
    const filas = [];
    for (const exp of db.listarExpedientesAbogados()) {
      if (!['documentacion_completa', 'redaccion_demanda'].includes(exp.etapa)) continue;
      const p = db.calcularProgreso(exp.id);
      filas.push({ id:exp.id, nombre:exp.nombre, codigo:exp.codigo, abogado:exp.abogado,
        estado:exp.etapa === 'documentacion_completa' ? 'lista' : 'redaccion',
        validado:p.validadosObligatorios, total:p.totalObligatorios });
    }
    return sendJson(res,200,{ filas });
  }

  // Listas específicas por área: sólo devuelven los campos que muestra cada vista.
  if (req.method === 'GET' && sub.length === 1 && ['abogados','documental'].includes(sub[0])) {
    if (sub[0] === 'abogados') return sendJson(res, 200, { expedientes: db.listarExpedientesAbogados(), etapas: db.FASES_TABLERO });
    // No cuentan texto, accesos, revisiones del equipo ni actividad de otros sistemas.
    const ultimaSubida = new Map(db.db.prepare(`
      SELECT expediente_id, MAX(created_at) AS fecha FROM auditoria
      WHERE actor='cliente' AND accion='documento_subido' GROUP BY expediente_id
    `).all().map(r => [r.expediente_id, r.fecha]));
    const ahora = Date.now();
    const mensajes = auth.tienePermisoRoles(empleado.roles, 'documental.mensajes') && empleado.via === 'sesion' ? db.contarMensajesDocumental() : null;

    const expedientes = db.listarExpedientes().map(({id,nombre,codigo,email,fase,estado}) => {
      const p=db.calcularProgreso(id);
      const fecha = Date.parse(ultimaSubida.get(id));
      const diasSinSubirDebify = Number.isFinite(fecha) && fecha <= ahora ? Math.floor((ahora - fecha) / 86400000) : null;
      return { id,nombre,codigo,email,fase,estado,diasSinSubirDebify,...(mensajes ? { consultasCliente: mensajes.get(id) || 0 } : {}),avanceDocumental:{ total:p.totalObligatorios, aportados:p.completadosObligatorios, validados:p.validadosObligatorios } };
    });
    return sendJson(res, 200, { expedientes });
  }

  // GET /api/admin/expedientes
  if (req.method === 'GET' && sub.length === 1 && sub[0] === 'expedientes') {
    const expedientes = db.listarExpedientes().map((exp) => {
      const progreso = db.calcularProgreso(exp.id);
      return { ...exp, porcentaje: progreso.porcentajeTotal, avanceDocumental: {
        total: progreso.totalObligatorios, aportados: progreso.completadosObligatorios,
        validados: progreso.validadosObligatorios,
      } };
    });
    return sendJson(res, 200, { expedientes });
  }

  // POST /api/admin/expedientes
  if (req.method === 'POST' && sub.length === 1 && sub[0] === 'expedientes') {
    const body = await readJsonBody(req);
    const texto = (k) => typeof body[k] === 'string' ? body[k].trim() : '';
    const razonSocial = texto('razon_social');
    const tipoPrevisto = texto('tipo_previsto');
    const comentario = texto('comentario_interno');
    const nombre = texto('nombre') || razonSocial;
    const email = texto('email');
    if (!nombre || !email) return sendError(res, 400, 'Indica un nombre o razón social, y un email');
    if (razonSocial.length > 200 || comentario.length > 4000) return sendError(res, 400, 'Razón social o comentario demasiado largo');
    if (tipoPrevisto && !Object.hasOwn(db.TIPOS_PREVISTOS, tipoPrevisto)) return sendError(res, 400, 'Tipo previsto no válido');
    if (comentario && !auth.tienePermisoRoles(empleado.roles, 'comentarios')) return sendError(res, 403, 'Tu rol no permite añadir comentarios internos');
    const fuenteOferta=texto('fuente_oferta'),refOferta=texto('ref_oferta'),confirmaOferta=body.confirma_pago_oferta === 'si';
    let ofertaAceptada;
    if(fuenteOferta || refOferta || confirmaOferta) {
      if (!auth.tienePermisoRoles(empleado.roles, 'propuestas')) return sendError(res, 403, 'Tu rol no permite registrar la aceptación de una propuesta');
      if(!confirmaOferta || !['parallel','claude'].includes(fuenteOferta) || !/^[A-Za-z0-9_-]{3,100}$/.test(refOferta))
        return sendError(res,400,'Selecciona la fuente, indica la referencia exacta y confirma que has comprobado el pago.');
      ofertaAceptada={fuente:fuenteOferta,referencia:refOferta};
    }
    let expediente;
    try { expediente = db.crearExpedienteEquipo({
      nombre,
      email,
      telefono: body.telefono,
      abogado: body.abogado,
      dni: body.dni,
      domicilio: body.domicilio,
      deuda_total: body.deuda_total ? Number(body.deuda_total) : null,
      codigo: body.codigo && /^C?DEB[0-9A-Z]{3,}$/i.test(String(body.codigo).trim()) ? body.codigo : null,
    }, { razonSocial, tipoPrevisto, comentario, actor, ofertaAceptada }); }
    catch(e){if(e.code==='OFERTA_ALTA_NO_DISPONIBLE')return sendError(res,409,e.message);throw e;}
    const link = enlaceCliente(expediente.token);
    const invitacion = auth.tokenAleatorio();
    db.crearInvitacionPortalAlta(expediente, auth.sha256(invitacion), HORAS_INVITACION_PORTAL_ALTA);
    const enlacePortal = `${BASE_URL}/portal/#invitacion=${invitacion}`;

    await enviarEmail(correoAltaDocumental({
      nombre: expediente.nombre, email: expediente.email,
      enlacePortal, enlaceDocumental: link, portal: `${BASE_URL}/portal/`,
      horas: HORAS_INVITACION_PORTAL_ALTA,
    }));

    return sendJson(res, 201, { expediente, link });
  }

  // GET /api/admin/expedientes/:id
  if (req.method === 'GET' && sub.length === 2 && sub[0] === 'expedientes') {
    const id = Number(sub[1]);
    const expediente = db.getExpedientePorId(id);
    if (!expediente) return sendError(res, 404, 'Expediente no encontrado');
    const progreso = db.calcularProgreso(id);
    return sendJson(res, 200, { expediente, progreso, link: enlaceCliente(expediente.token), ...(auth.tienePermisoRoles(empleado.roles, 'expedientes.fase') ? { seguimiento: db.seguimientoExpediente(expediente, progreso) } : {}) });
  }

  // POST /api/admin/expedientes/:id/item/:itemId/rechazar
  if (
    req.method === 'POST' &&
    sub.length === 5 &&
    sub[0] === 'expedientes' &&
    sub[2] === 'item' &&
    sub[4] === 'rechazar'
  ) {
    const id = Number(sub[1]);
    const itemId = Number(sub[3]);
    return rechazarItem(req, res, id, itemId, actor);
  }

  // GET /api/admin/expedientes/:id/item/:itemId/archivo -> abre el documento subido
  // (para que el abogado pueda revisarlo antes de aceptarlo o rechazarlo)
  if (
    req.method === 'GET' &&
    sub.length === 5 &&
    sub[0] === 'expedientes' &&
    sub[2] === 'item' &&
    sub[4] === 'archivo'
  ) {
    const id = Number(sub[1]);
    const itemId = Number(sub[3]);
    const respuesta = db
      .getRespuestasPorExpediente(id)
      .find((r) => r.item_id === itemId);
    if (!respuesta || !respuesta.archivo_path) {
      return sendError(res, 404, 'Este documento no existe o todavía no se ha subido');
    }
    const abs = path.join(__dirname, respuesta.archivo_path);
    if (!fs.existsSync(abs)) {
      return sendError(res, 404, 'El archivo ya no está disponible en el servidor');
    }
    const ext = path.extname(respuesta.archivo_nombre || abs).toLowerCase();
    const contentType = MIME[ext] || 'application/octet-stream';
    const data = fs.readFileSync(abs);
    res.writeHead(200, {
      'Content-Type': contentType,
      // "inline" para que PDFs e imágenes se abran en el navegador en vez de forzar descarga
      'Content-Disposition': `inline; filename="${(respuesta.archivo_nombre || 'documento').replace(/"/g, '')}"`,
      'Content-Length': data.length,
    });
    return res.end(data);
  }

  // POST /api/admin/expedientes/:id/marcar-redaccion
  if (
    req.method === 'POST' &&
    sub.length === 3 &&
    sub[0] === 'expedientes' &&
    sub[2] === 'marcar-redaccion'
  ) {
    const id = Number(sub[1]);
    const expediente = db.getExpedientePorId(id);
    if (!expediente) return sendError(res, 404, 'Expediente no encontrado');
    db.actualizarEstadoExpediente(id, 'en_redaccion');
    db.registrarAuditoria(id, actor, 'marcado_en_redaccion', null);
    return sendJson(res, 200, { ok: true });
  }

  // GET /api/admin/fases -> lista de fases posibles (para pintar el desplegable)
  if (req.method === 'GET' && sub.length === 1 && sub[0] === 'fases') {
    return sendJson(res, 200, { fases: db.FASES });
  }

  // PUT /api/admin/expedientes/:id/fase   { fase }
  if (req.method === 'PUT' && sub.length === 3 && sub[0] === 'expedientes' && sub[2] === 'fase') {
    if (!/^[1-9]\d{0,14}$/.test(sub[1])) return sendError(res, 404, 'Expediente no encontrado');
    const id = Number(sub[1]);
    let body;
    try { body = await readJsonBody(req, 2048); }
    catch (err) { return sendError(res, err.status === 413 ? 413 : 400, 'No se pudo leer el cambio de fase'); }
    if (!body || !db.FASES.some(f => f.value === body.fase)) return sendError(res, 400, 'Fase desconocida');
    const espera = body.esperada;
    if (espera !== undefined && (!espera || !db.FASES_TABLERO.some(f => f.value === espera.etapa) || !Number.isSafeInteger(espera.revision) || espera.revision < 0)) {
      return sendError(res, 400, 'No se pudo identificar la etapa anterior');
    }
    const resultado = db.cambiarFaseConAuditoria(id, body.fase, actor, espera);
    if (resultado === 'no_encontrado') return sendError(res, 404, 'Expediente no encontrado');
    if (resultado === 'desactualizado') return sendError(res, 409, 'La etapa cambió desde que cargaste la vista. Compruébala antes de mover el expediente.');
    return sendJson(res, 200, { ok: true, ...resultado });
  }

  // PUT /api/admin/expedientes/:id/datos-cliente   { dni, domicilio, deuda_total }
  if (req.method === 'PUT' && sub.length === 3 && sub[0] === 'expedientes' && sub[2] === 'datos-cliente') {
    const id = Number(sub[1]);
    const expediente = db.getExpedientePorId(id);
    if (!expediente) return sendError(res, 404, 'Expediente no encontrado');
    const body = await readJsonBody(req);
    const actualizado = db.actualizarDatosCliente(id, {
      dni: body.dni,
      domicilio: body.domicilio,
      deuda_total: body.deuda_total !== '' && body.deuda_total != null ? Number(body.deuda_total) : null,
    }, actor);
    return sendJson(res, 200, { expediente: actualizado });
  }

  // Las consultas de clientes solo se leen con sesión individual en Documental o Administración.
  if (req.method === 'GET' && sub.length === 3 && sub[0] === 'expedientes' && sub[2] === 'mensajes-documental') {
    if (empleado.via !== 'sesion') return sendError(res, 403, 'Entra con tu cuenta individual');
    if (!/^[1-9]\d{0,14}$/.test(sub[1])) return sendError(res, 404, 'Expediente no encontrado');
    const id = Number(sub[1]);
    if (!db.getExpedientePorId(id)) return sendError(res, 404, 'Expediente no encontrado');
    return sendJson(res, 200, { mensajes: db.listarMensajesDocumental(id) });
  }

  // GET /api/admin/expedientes/:id/comentarios
  if (req.method === 'GET' && sub.length === 3 && sub[0] === 'expedientes' && sub[2] === 'comentarios') {
    const id = Number(sub[1]);
    const expediente = db.getExpedientePorId(id);
    if (!expediente) return sendError(res, 404, 'Expediente no encontrado');
    return sendJson(res, 200, { comentarios: db.listarComentarios(id) });
  }

  // POST /api/admin/expedientes/:id/comentarios   { autor, texto }
  if (req.method === 'POST' && sub.length === 3 && sub[0] === 'expedientes' && sub[2] === 'comentarios') {
    const id = Number(sub[1]);
    const expediente = db.getExpedientePorId(id);
    if (!expediente) return sendError(res, 404, 'Expediente no encontrado');
    const body = await readJsonBody(req);
    const texto = (body.texto || '').toString().trim();
    // El autor es siempre el empleado con sesión iniciada (no un texto libre).
    const autor = empleado.nombre ? `${empleado.nombre} (${empleado.email})` : empleado.email;
    if (!texto) return sendError(res, 400, 'El comentario no puede estar vacío');
    db.crearComentario(id, autor, texto);
    return sendJson(res, 201, { comentarios: db.listarComentarios(id) });
  }

  if (req.method === 'GET' && sub.length === 1 && sub[0] === 'propuestas') {
    // Resumen comercial: no exponer textos contractuales, enlaces ni prueba privada del cliente.
    const propuestas = db.db.prepare(`SELECT p.id, p.expediente_id, e.nombre, e.codigo, p.tipo, p.estado,
      p.creada_at,p.enviada_at,p.aceptada_at,p.estado_envio,p.intento_at FROM propuestas p LEFT JOIN expedientes e ON e.id = p.expediente_id
      ORDER BY p.creada_at DESC, p.id DESC`).all();
    const aceptacionesManuales=db.db.prepare(`SELECT o.fuente,o.referencia,o.enviada_at,o.aceptada_manual_at,e.nombre,e.codigo
      FROM ofertas_previas o JOIN expedientes e ON e.id=o.expediente_id WHERE o.aceptada_manual_at IS NOT NULL ORDER BY o.aceptada_manual_at DESC`).all();
    return sendJson(res,200,{propuestas,aceptacionesManuales,origen:'debify',firmasDisponibles:false});
  }

  // GET /api/admin/expedientes/:id/propuestas -> historial de propuestas de honorarios
  if (req.method === 'GET' && sub.length === 3 && sub[0] === 'expedientes' && sub[2] === 'propuestas') {
    const id = Number(sub[1]);
    const expediente = db.getExpedientePorId(id);
    if (!expediente) return sendError(res, 404, 'Expediente no encontrado');
    return sendJson(res, 200, { propuestas: db.listarPropuestasPorExpediente(id).map(({clave_borrador,proveedor_id,token,...p})=>({...p,...(['confirmado','legado'].includes(p.estado_envio)?{token}:{})})) });
  }

  // El borrador se conserva aunque no haya destinatario ni texto. Enviar reutiliza su ID.
  if (sub[0] === 'propuestas') {
    const publico=p=>({id:p.id,expediente_id:p.expediente_id,texto:p.texto,tipo:p.tipo,estado_envio:p.estado_envio,revision:p.revision});
    if(req.method==='GET' && sub.length===2){
      const p=db.getPropuestaPorId(Number(sub[1]));
      return p && p.estado_envio==='borrador'?sendJson(res,200,{propuesta:publico(p)}):sendError(res,404,'Borrador no disponible');
    }
    if(req.method==='GET' && sub.length===3 && sub[2]==='detalle'){
      // El detalle comercial no abre expedientes inaccesibles desde su historial ni devuelve enlaces privados.
      const p=db.getPropuestaPorId(Number(sub[1]));
      if(!p || !p.expediente_id || !db.getExpedientePorId(p.expediente_id))return sendError(res,404,'No hay una propuesta vinculada disponible');
      const rutaCaso=['expedientes',String(p.expediente_id),'propuestas'];
      if(!empleado.roles.some((r)=>accesoAreaAdmin(r,'GET',rutaCaso) && auth.tienePermiso(r,permisoRuta('GET',rutaCaso))))return sendError(res,403,'No tienes acceso al historial de este expediente');
      return sendJson(res,200,{propuesta:{texto:p.texto,estado:p.estado,aceptada_at:p.aceptada_at}});
    }
    if(req.method==='POST' && sub.length===1){
      const b=await readJsonBody(req), clave=b.clave;
      if(typeof clave!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clave))return sendError(res,400,'Falta la referencia del borrador');
      const texto=typeof b.texto==='string'?b.texto.trim():'';
      const tipo=['segunda_oportunidad','concurso_empresa','libre'].includes(b.tipo)?b.tipo:null;
      const target=Number(b.expediente_id)||null;
      if(target&&!db.getExpedientePorId(target))return sendError(res,404,'Expediente no encontrado');
      db.db.prepare(`INSERT INTO propuestas(expediente_id,texto,tipo,token,creada_at,clave_borrador,estado_envio)
        VALUES(?,?,?,?,?,?,'borrador') ON CONFLICT(clave_borrador) DO NOTHING`).run(target,texto,tipo,auth.tokenAleatorio(),new Date().toISOString(),clave);
      return sendJson(res,201,{propuesta:publico(db.db.prepare('SELECT * FROM propuestas WHERE clave_borrador=?').get(clave))});
    }
    if(req.method==='PUT' && sub.length===2){
      const id=Number(sub[1]), b=await readJsonBody(req);
      const texto=typeof b.texto==='string'?b.texto.trim():'';
      const tipo=['segunda_oportunidad','concurso_empresa','libre'].includes(b.tipo)?b.tipo:null;
      const target=Number(b.expediente_id)||null;
      if(target&&!db.getExpedientePorId(target))return sendError(res,404,'Expediente no encontrado');
      if(db.db.prepare("UPDATE propuestas SET texto=?,tipo=?,expediente_id=?,revision=revision+1 WHERE id=? AND revision=? AND estado_envio='borrador'").run(texto,tipo,target,id,Number(b.revision??-1)).changes!==1)
        return sendError(res,409,'La propuesta ya no se puede editar como borrador');
      return sendJson(res,200,{propuesta:publico(db.getPropuestaPorId(id))});
    }
    if(req.method==='POST' && sub.length===3 && sub[2]==='enviar'){
      const id=Number(sub[1]), b=await readJsonBody(req), p=db.getPropuestaPorId(id);
      if(!p)return sendError(res,404,'Propuesta no encontrada');
      if(p.estado_envio!=='borrador')return sendJson(res,200,{estado_envio:p.estado_envio});
      if(p.revision!==b.revision)return sendError(res,409,'El borrador cambió. Vuelve a abrirlo y verifica su contenido antes de enviar.');
      const exp=p.expediente_id&&db.getExpedientePorId(p.expediente_id);
      if(!p.texto.trim()||!exp?.email||exp.email!==b.email_confirmado)return sendError(res,400,'Verifica el texto y el correo actual del destinatario antes de enviar');
      // El estado se reserva antes de la llamada. Repetir una petición no vuelve a mandar el correo.
      if(db.db.prepare("UPDATE propuestas SET estado_envio='procesando',intento_at=? WHERE id=? AND estado_envio='borrador'").run(new Date().toISOString(),id).changes!==1)
        return sendJson(res,200,{estado_envio:db.getPropuestaPorId(id).estado_envio});
      const link=`${BASE_URL}/propuesta/?token=${p.token}`;
      let resultado;
      try { resultado=await enviarEmail({
      to: exp.email,
      privado: true,
      subject: 'Debify — Propuesta de honorarios',
      body:
        `Hola ${exp.nombre},\n\n` +
        `Te hacemos llegar la propuesta de honorarios para tu expediente. Puedes leerla y confirmarla en este enlace:\n\n` +
        `${link}\n\n` +
        `Un saludo,\nEquipo Debify`,
      }); } catch {}
      const confirmado=!!(resultado?.id && !resultado.simulado && !resultado.error);
      const estado_envio=confirmado?'confirmado':'no_confirmado';
      db.db.prepare('UPDATE propuestas SET estado_envio=?,enviada_at=?,proveedor_id=? WHERE id=?').run(estado_envio,confirmado?new Date().toISOString():null,confirmado?resultado.id:null,id);
      db.registrarAuditoria(exp.id,actor,confirmado?'propuesta_envio_confirmado':'propuesta_envio_no_confirmado',`propuesta ${id}`);
      return sendJson(res,200,{estado_envio,...(confirmado?{link}:{})});
    }
  }

  // GET /api/admin/impagos -> listado global para la sección "Impagados" del menú
  if (req.method === 'GET' && sub.length === 1 && sub[0] === 'impagos') {
    return sendJson(res, 200, { impagos: db.listarImpagos() });
  }

  // GET/POST /api/admin/impagos/probar -> fuerza ahora mismo la comprobación
  // de avisos de impago (sin esperar a los 30 días / 7 días reales). Solo
  // para pruebas.
  if ((req.method === 'GET' || req.method === 'POST') && sub.length === 2 && sub[0] === 'impagos' && sub[1] === 'probar') {
    const enviados = await ejecutarAvisosImpago();
    return sendJson(res, 200, { enviados });
  }

  // POST /api/admin/impagos/:id/pagado -> marca el impago como pagado y detiene los avisos
  if (req.method === 'POST' && sub.length === 3 && sub[0] === 'impagos' && sub[2] === 'pagado') {
    const id = Number(sub[1]);
    const impago = db.getImpagoPorId(id);
    if (!impago) return sendError(res, 404, 'Impago no encontrado');
    const actualizado = db.marcarImpagoPagado(id, actor);
    return sendJson(res, 200, { impago: actualizado });
  }

  // GET /api/admin/expedientes/:id/impagos -> historial de impagos de un expediente
  if (req.method === 'GET' && sub.length === 3 && sub[0] === 'expedientes' && sub[2] === 'impagos') {
    const id = Number(sub[1]);
    const expediente = db.getExpedientePorId(id);
    if (!expediente) return sendError(res, 404, 'Expediente no encontrado');
    return sendJson(res, 200, { impagos: db.listarImpagosPorExpediente(id) });
  }

  // POST /api/admin/expedientes/:id/impagos   { importe, concepto, fecha_impago }
  if (req.method === 'POST' && sub.length === 3 && sub[0] === 'expedientes' && sub[2] === 'impagos') {
    const id = Number(sub[1]);
    const expediente = db.getExpedientePorId(id);
    if (!expediente) return sendError(res, 404, 'Expediente no encontrado');
    const body = await readJsonBody(req);
    const importe = Number(body.importe);
    if (!importe || importe <= 0) return sendError(res, 400, 'El importe debe ser un número mayor que 0');

    const impago = db.crearImpago(id, {
      importe,
      concepto: body.concepto || null,
      fecha_impago: body.fecha_impago ? new Date(body.fecha_impago).toISOString() : db.nowIso(),
    }, actor);
    return sendJson(res, 201, { impago });
  }

  // GET /api/admin/expedientes/:id/descargar  -> ZIP con todos los documentos
  if (
    req.method === 'GET' &&
    sub.length === 3 &&
    sub[0] === 'expedientes' &&
    sub[2] === 'descargar'
  ) {
    const id = Number(sub[1]);
    const expediente = db.getExpedientePorId(id);
    if (!expediente) return sendError(res, 404, 'Expediente no encontrado');

    const respuestas = db.getRespuestasPorExpediente(id).filter((r) => r.archivo_path);
    const entradas = [];
    for (const r of respuestas) {
      const abs = path.join(__dirname, r.archivo_path);
      if (fs.existsSync(abs)) {
        entradas.push({ name: r.archivo_nombre || path.basename(abs), data: fs.readFileSync(abs) });
      }
    }
    if (entradas.length === 0) {
      return sendError(res, 404, 'Este expediente todavía no tiene documentos subidos');
    }
    const zipBuffer = crearZip(entradas);
    const nombreZip = `expediente-${id}-${expediente.nombre.replace(/[^a-z0-9]+/gi, '_')}.zip`;
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${nombreZip}"`,
      'Content-Length': zipBuffer.length,
    });
    return res.end(zipBuffer);
  }

  // GET /api/admin/config -> checklist completo (bloques + items)
  if (req.method === 'GET' && sub.length === 1 && sub[0] === 'config') {
    return sendJson(res, 200, { bloques: db.getChecklist() });
  }

  // POST /api/admin/config/bloque
  if (req.method === 'POST' && sub.length === 2 && sub[0] === 'config' && sub[1] === 'bloque') {
    const body = await readJsonBody(req);
    if (!body.nombre) return sendError(res, 400, 'El bloque necesita un nombre');
    const id = db.crearBloque({ nombre: body.nombre, orden: body.orden ?? 99 });
    return sendJson(res, 201, { id });
  }

  // PUT /api/admin/config/bloque/:id
  if (req.method === 'PUT' && sub.length === 3 && sub[0] === 'config' && sub[1] === 'bloque') {
    const body = await readJsonBody(req);
    db.actualizarBloque(Number(sub[2]), body);
    return sendJson(res, 200, { ok: true });
  }

  // DELETE /api/admin/config/bloque/:id
  if (req.method === 'DELETE' && sub.length === 3 && sub[0] === 'config' && sub[1] === 'bloque') {
    db.eliminarBloque(Number(sub[2]));
    return sendJson(res, 200, { ok: true });
  }

  // POST /api/admin/config/item
  if (req.method === 'POST' && sub.length === 2 && sub[0] === 'config' && sub[1] === 'item') {
    const body = await readJsonBody(req);
    if (!body.bloque_id || !body.etiqueta || !body.tipo) {
      return sendError(res, 400, 'bloque_id, tipo y etiqueta son obligatorios');
    }
    const id = db.crearItem(body);
    return sendJson(res, 201, { id });
  }

  // PUT /api/admin/config/item/:id
  if (req.method === 'PUT' && sub.length === 3 && sub[0] === 'config' && sub[1] === 'item') {
    const body = await readJsonBody(req);
    db.actualizarItem(Number(sub[2]), body);
    return sendJson(res, 200, { ok: true });
  }

  // DELETE /api/admin/config/item/:id
  if (req.method === 'DELETE' && sub.length === 3 && sub[0] === 'config' && sub[1] === 'item') {
    db.eliminarItem(Number(sub[2]));
    return sendJson(res, 200, { ok: true });
  }

  // POST /api/admin/config/reset-checklist -> BORRA todos los bloques/items
  // actuales (y en cascada las respuestas que los clientes ya hubieran dado a
  // esas preguntas) y los sustituye por la version "definitiva" del checklist.
  // Accion irreversible, pensada para lanzarse una sola vez desde el panel.
  if (req.method === 'POST' && sub.length === 2 && sub[0] === 'config' && sub[1] === 'reset-checklist') {
    const bloques = db.resetChecklistABloquesDefinitivos();
    db.registrarAuditoria(0, actor, 'checklist_restablecido', null);
    return sendJson(res, 200, { bloques });
  }

  return sendError(res, 404, 'Ruta de administración no encontrada');
}

async function rechazarItem(req, res, expedienteId, itemId, actor) {
  const expediente = db.getExpedientePorId(expedienteId);
  if (!expediente) return sendError(res, 404, 'Expediente no encontrado');
  const body = await readJsonBody(req);
  const motivo = body.motivo || 'No se ha especificado el motivo';

  const existente = db
    .getRespuestasPorExpediente(expedienteId)
    .find((r) => r.item_id === itemId);

  db.upsertRespuesta(expedienteId, itemId, {
    estado: 'rechazado',
    valor_texto: existente?.valor_texto ?? null,
    archivo_nombre: existente?.archivo_nombre ?? null,
    archivo_path: existente?.archivo_path ?? null,
    motivo_rechazo: motivo,
  });
  db.registrarAuditoria(expedienteId, actor, 'item_rechazado', `item ${itemId}: ${motivo}`);

  if (expediente.estado !== 'en_progreso') {
    db.actualizarEstadoExpediente(expedienteId, 'en_progreso');
  }

  await enviarEmail({
    to: expediente.email,
    subject: 'Debify — Necesitamos que revises un documento de tu expediente',
    body:
      `Hola ${expediente.nombre},\n\n` +
      `Hemos revisado tu expediente y necesitamos que corrijas lo siguiente:\n\n` +
      `${motivo}\n\n` +
      `Puedes hacerlo desde tu enlace personal:\n${enlaceCliente(expediente.token)}\n\n` +
      `Un saludo,\nEquipo Debify`,
  });

  return sendJson(res, 200, { ok: true });
}

// ---------------------------------------------------------------------
// Rutas: PROPUESTA DE HONORARIOS (público, por token propio de la propuesta)
// ---------------------------------------------------------------------
// Aceptación sencilla (checkbox + botón), NO es una firma electrónica
// formal/cualificada: sirve para dejar constancia de que el cliente ha
// leído y aceptado la propuesta antes de empezar a trabajar en el caso.

function ipDelCliente(req) {
  const xff = req.headers['x-forwarded-for'];
  if (xff) return xff.split(',')[0].trim();
  return req.socket?.remoteAddress || null;
}

async function handlePropuestaApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api','propuesta', token, ...]
  const token = parts[2];
  const propuesta = token && db.getPropuestaPorToken(token);
  if (!propuesta || !['confirmado','legado'].includes(propuesta.estado_envio)) return sendError(res, 404, 'Enlace no válido o propuesta no encontrada');

  const sub = parts.slice(3);

  // GET /api/propuesta/:token
  if (req.method === 'GET' && sub.length === 0) {
    const expediente = db.getExpedientePorId(propuesta.expediente_id);
    return sendJson(res, 200, {
      propuesta: {
        texto: propuesta.texto,
        estado: propuesta.estado,
        enviada_at: propuesta.enviada_at,
        aceptada_at: propuesta.aceptada_at,
        aceptada_nombre: propuesta.aceptada_nombre,
      },
      cliente: { nombre: expediente?.nombre || '' },
    });
  }

  // POST /api/propuesta/:token/aceptar   { nombre }
  if (req.method === 'POST' && sub.length === 1 && sub[0] === 'aceptar') {
    const body = await readJsonBody(req);
    const nombre = (body.nombre || '').toString().trim();
    if (!nombre) return sendError(res, 400, 'Escribe tu nombre completo para confirmar la aceptación');

    const actualizada = db.aceptarPropuesta(token, { nombre, ip: ipDelCliente(req) });
    return sendJson(res, 200, {
      propuesta: {
        texto: actualizada.texto,
        estado: actualizada.estado,
        aceptada_at: actualizada.aceptada_at,
        aceptada_nombre: actualizada.aceptada_nombre,
      },
    });
  }

  return sendError(res, 404, 'Ruta no encontrada');
}

// ---------------------------------------------------------------------
// Rutas: CLIENTE (formulario público por token)
// ---------------------------------------------------------------------

function expedienteParaCliente(expediente) {
  // No exponemos el token de vuelta ni datos internos innecesarios.
  return {
    id: expediente.id,
    nombre: expediente.nombre,
    estado: expediente.estado,
  };
}

async function handleClienteApi(req, res, url) {
  const parts = url.pathname.split('/').filter(Boolean); // ['api','cliente', token, ...]
  const token = parts[2];
  const expediente = token && db.getExpedientePorToken(token);
  if (!expediente) return sendError(res, 404, 'Enlace no válido o expediente no encontrado');

  const sub = parts.slice(3);

  // GET /api/cliente/:token  -> estado del expediente + checklist con progreso
  if (req.method === 'GET' && sub.length === 0) {
    const progreso = db.calcularProgreso(expediente.id);
    return sendJson(res, 200, { expediente: expedienteParaCliente(expediente), progreso });
  }

  // El enlace personal del checklist identifica el expediente. No se toma ningún ID del cuerpo.
  if (sub.length === 1 && sub[0] === 'mensajes-documental') {
    if (req.method === 'GET') return sendJson(res, 200, { mensajes: db.listarMensajesDocumental(expediente.id) });
    if (req.method === 'POST') {
      if (!cabeceraAntiCsrf(req)) return sendError(res, 403, 'Petición rechazada');
      let body;
      try { body = await readJsonBody(req, 24 * 1024); }
      catch (err) {
        if (err.status === 413) return sendError(res, 413, 'El comentario es demasiado largo');
        if (err.status === 400) return sendError(res, 400, 'No hemos podido leer el comentario');
        throw err;
      }
      const texto = typeof body?.texto === 'string' ? body.texto.replace(/\r\n?/g, '\n').trim() : '';
      if (!texto || texto.length > 2000 || texto.includes('\0')) return sendError(res, 400, 'Escribe entre 1 y 2.000 caracteres');
      if (!auth.limitar(`mensaje-documental:${expediente.id}`, 12, 10 * 60000)) {
        return sendError(res, 429, 'Has enviado varios comentarios en poco tiempo. Vuelve a intentarlo en unos minutos.');
      }
      return sendJson(res, 201, { mensaje: db.crearMensajeDocumental(expediente.id, texto) });
    }
  }

  // GET /api/cliente/:token/perfil -> perfil privado (fase, documentos, pagos, próximos pasos)
  if (req.method === 'GET' && sub.length === 1 && sub[0] === 'perfil') {
    return sendJson(res, 200, { perfil: db.perfilCliente(expediente) });
  }

  // POST /api/cliente/:token/item/:itemId/texto   { valor }
  if (req.method === 'POST' && sub.length === 3 && sub[0] === 'item' && sub[2] === 'texto') {
    const itemId = Number(sub[1]);
    const body = await readJsonBody(req);
    const valor = (body.valor ?? '').toString().trim();
    if (!valor) return sendError(res, 400, 'El valor no puede estar vacío');

    db.upsertRespuesta(expediente.id, itemId, {
      estado: 'aportado',
      valor_texto: valor,
    });
    db.registrarAuditoria(expediente.id, 'cliente', 'campo_respondido', `item ${itemId}`);

    return finalizarActualizacion(res, expediente);
  }

  // POST /api/cliente/:token/item/:itemId/archivo   { nombre, contenido_base64 }
  if (req.method === 'POST' && sub.length === 3 && sub[0] === 'item' && sub[2] === 'archivo') {
    const itemId = Number(sub[1]);
    const body = await readJsonBody(req);
    const { nombre, contenido_base64: contenidoBase64 } = body;
    if (!nombre || !contenidoBase64) {
      return sendError(res, 400, 'Faltan el nombre o el contenido del archivo');
    }

    let buffer;
    try {
      buffer = Buffer.from(contenidoBase64, 'base64');
    } catch (err) {
      return sendError(res, 400, 'Archivo inválido');
    }
    if (buffer.length === 0) return sendError(res, 400, 'El archivo está vacío');
    if (buffer.length > 20 * 1024 * 1024) {
      return sendError(res, 400, 'El archivo supera el límite de 20 MB');
    }

    const carpetaExpediente = path.join(UPLOADS_DIR, String(expediente.id));
    if (!fs.existsSync(carpetaExpediente)) fs.mkdirSync(carpetaExpediente, { recursive: true });

    const nombreSeguro = `${itemId}-${Date.now()}-${nombre.replace(/[^a-zA-Z0-9._-]+/g, '_')}`;
    const destino = path.join(carpetaExpediente, nombreSeguro);
    fs.writeFileSync(destino, buffer);

    const rutaRelativa = path.relative(__dirname, destino);
    db.upsertRespuesta(expediente.id, itemId, {
      estado: 'aportado',
      archivo_nombre: nombre,
      archivo_path: rutaRelativa,
    });
    db.registrarAuditoria(expediente.id, 'cliente', 'documento_subido', `item ${itemId}: ${nombre}`);

    return finalizarActualizacion(res, expediente);
  }

  return sendError(res, 404, 'Ruta de cliente no encontrada');
}

// Tras cada respuesta del cliente: recalcula progreso, marca 100% si toca,
// y avisa al abogado por email la primera vez que se completa.
async function finalizarActualizacion(res, expediente) {
  const progreso = db.calcularProgreso(expediente.id);

  if (progreso.porcentajeTotal >= 100 && expediente.estado === 'en_progreso') {
    db.actualizarEstadoExpediente(expediente.id, 'completo');
    db.registrarAuditoria(expediente.id, 'sistema', 'expediente_completado', null);

    await enviarEmail({
      to: 'documentacion@debify.es', // TODO: usar el email real del abogado asignado (campo "abogado")
      subject: `Debify — Expediente de ${expediente.nombre} completo al 100%`,
      body:
        `El cliente ${expediente.nombre} (${expediente.email}) ha completado toda la documentación obligatoria.\n\n` +
        `Ya se puede revisar y redactar la demanda.\n\n` +
        `Panel: ${BASE_URL}/admin/ (entra con tu cuenta de empleado)`,
    });
  }

  const expedienteActualizado = db.getExpedientePorId(expediente.id);
  return sendJson(res, 200, {
    expediente: expedienteParaCliente(expedienteActualizado),
    progreso,
  });
}

// ---------------------------------------------------------------------
// Rutas: AUTENTICACIÓN DE EMPLEADOS (/api/auth/...)
// ---------------------------------------------------------------------

function empleadoPublico(e) {
  if (!e) return null;
  return {
    id: e.id, email: e.email, nombre: e.nombre, rol: e.rol,
    roles: e.roles || auth.rolesDe(e),
    rolLabel: auth.etiquetaRoles(e.roles || auth.rolesDe(e)),
    esSuperadmin: auth.esSuperadmin(e.roles || auth.rolesDe(e)),
    debeCambiar: !!e.debe_cambiar, via: e.via || 'sesion',
    permisos: auth.permisosDe(e.roles || auth.rolesDe(e)),
  };
}

function iniciarSesionEmpleado(req, res, empleadoId) {
  const token = auth.tokenAleatorio();
  db.crearSesionEmpleado(empleadoId, auth.sha256(token), HORAS_SESION_EMPLEADO, {
    ip: ipDe(req), ua: req.headers['user-agent'],
  });
  res.setHeader('Set-Cookie', auth.cookieSesion(COOKIE_EMPLEADO, token, {
    maxAgeSeg: HORAS_SESION_EMPLEADO * 3600, segura: COOKIE_SEGURA,
  }));
  return token;
}

async function handleAuthApi(req, res, url) {
  const sub = url.pathname.split('/').filter(Boolean).slice(2); // tras 'api','auth'
  if (esEscritura(req) && !cabeceraAntiCsrf(req)) {
    return sendError(res, 403, 'Petición rechazada (falta la cabecera de seguridad)');
  }

  // GET /api/auth/estado -> ¿hay cuentas creadas? ¿quién soy?
  if (req.method === 'GET' && sub[0] === 'estado') {
    const e = empleadoDeLaPeticion(req);
    return sendJson(res, 200, {
      sinEmpleados: db.contarEmpleados() === 0,
      permiteRestablecer: restablecimiento.habilitado,
      empleado: empleadoPublico(e),
      roles: Object.fromEntries(Object.entries(auth.ROLES).map(([k, v]) => [k, v.label])),
    });
  }

  // POST /api/auth/bootstrap { clave, email, nombre, password }
  // Solo funciona mientras NO exista ninguna cuenta: crea la primera cuenta
  // admin, demostrando que se conoce la clave de administración actual.
  if (req.method === 'POST' && sub[0] === 'bootstrap') {
    if (db.contarEmpleados() > 0) return sendError(res, 409, 'Ya existen cuentas. Pide el alta a un administrador.');
    if (clavePorDefecto()) return sendError(res, 400, 'Configura antes ADMIN_KEY en Render (no vale la clave de ejemplo).');
    if (!auth.limitar('bootstrap:' + ipDe(req), 5, 15 * 60000)) return sendError(res, 429, 'Demasiados intentos. Espera 15 minutos.');
    const body = await readJsonBody(req);
    if (!auth.igualesSeguro(body.clave, ADMIN_KEY)) return sendError(res, 401, 'Clave de administración incorrecta');
    const email = (body.email || '').toString().trim();
    const nombre = (body.nombre || '').toString().trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !nombre) return sendError(res, 400, 'Nombre y email válidos obligatorios');
    const err = auth.validarPassword(body.password);
    if (err) return sendError(res, 400, err);
    const e = db.crearEmpleado({ email, nombre, rol: 'admin', pass_hash: auth.hashPassword(body.password), debe_cambiar: 0 }, 'bootstrap con clave de administración');
    iniciarSesionEmpleado(req, res, e.id);
    return sendJson(res, 201, { empleado: empleadoPublico(e) });
  }

  // POST /api/auth/login { email, password }
  if (req.method === 'POST' && sub[0] === 'login') {
    const body = await readJsonBody(req);
    const email = (body.email || '').toString().trim().toLowerCase();
    const ip = ipDe(req);
    if (!auth.limitar('login-ip:' + ip, 20, 15 * 60000) || !auth.limitar('login-email:' + email, 8, 15 * 60000)) {
      return sendError(res, 429, 'Demasiados intentos. Espera 15 minutos.');
    }
    const e = db.getEmpleadoConHashPorEmail(email);
    // Se calcula el hash aunque no exista la cuenta, para no revelar por el
    // tiempo de respuesta qué emails tienen cuenta.
    const ok = auth.verificarPassword(String(body.password || ''), e ? e.pass_hash : auth.hashPassword('x'));
    if (!e || !ok || !e.activo) {
      db.registrarAuditoria(0, email || 'desconocido', 'login_fallido', ip);
      return sendError(res, 401, 'Email o contraseña incorrectos');
    }
    auth.limpiarIntentos('login-email:' + email);
    iniciarSesionEmpleado(req, res, e.id);
    db.registrarAuditoria(0, e.email, 'login', ip);
    return sendJson(res, 200, { empleado: empleadoPublico(db.getEmpleadoPorId(e.id)) });
  }

  // El correo solo se envía al destinatario ya registrado. Un resultado
  // idéntico y la entrega diferida no confirman si existe la cuenta.
  if (req.method === 'POST' && sub.length === 1 && sub[0] === 'recuperar') {
    if (!restablecimiento.habilitado) return sendError(res, 503, 'Ahora no se puede enviar el correo. Ponte en contacto con un administrador.');
    const { email: entrada } = await readJsonBody(req, 4096) || {};
    const email = typeof entrada === 'string' ? entrada.trim().toLowerCase() : '';
    if (email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return sendError(res, 400, 'Escribe un correo válido');
    sendJson(res, 200, { ok: true, mensaje: restablecimiento.RESPUESTA });
    setImmediate(() => restablecimiento.enviarEnlace(email).catch(() => console.error('No se pudo tramitar el restablecimiento de una cuenta de equipo')));
    return;
  }

  // Abrir el enlace nunca cambia la cuenta. Solo un POST válido consume el
  // token y cambia la contraseña; tampoco abre una sesión automáticamente.
  if (req.method === 'POST' && sub.length === 1 && sub[0] === 'restablecer') {
    if (!restablecimiento.habilitado) return sendError(res, 503, 'El restablecimiento no está disponible');
    const { token, nueva } = await readJsonBody(req, 4096) || {};
    if (typeof nueva !== 'string') return sendError(res, 400, 'Escribe la nueva contraseña');
    if (nueva.length > 128) return sendError(res, 400, 'La contraseña no puede tener más de 128 caracteres');
    const error = auth.validarPassword(nueva);
    if (error) return sendError(res, 400, error);
    const mensaje = 'El enlace no es válido, ya se usó o ha caducado. Solicita uno nuevo.';
    if (typeof token !== 'string' || !restablecimiento.TOKEN_VALIDO.test(token)) return sendError(res, 400, mensaje);
    const tokenHash = auth.sha256(token);
    const empleado = db.empleadoParaRestablecimiento(tokenHash);
    if (!empleado) return sendError(res, 400, mensaje);
    // Aplicar el límite de operaciones costosas solo tras verificar el token.
    if (!auth.limitar('restablecer-global', 200, 15 * 60000)) return sendError(res, 429, 'Demasiados intentos. Inténtalo más tarde.');
    if (!db.completarRestablecimientoEmpleado(tokenHash, auth.hashPassword(nueva))) return sendError(res, 400, mensaje);
    auth.limpiarIntentos('login-email:' + empleado.email.toLowerCase());
    res.setHeader('Set-Cookie', auth.cookieSesion(COOKIE_EMPLEADO, '', { maxAgeSeg: 0, segura: COOKIE_SEGURA }));
    return sendJson(res, 200, { ok: true });
  }

  // POST /api/auth/logout
  if (req.method === 'POST' && sub[0] === 'logout') {
    const token = auth.leerCookies(req)[COOKIE_EMPLEADO];
    if (token) db.cerrarSesionEmpleado(auth.sha256(token));
    res.setHeader('Set-Cookie', auth.cookieSesion(COOKIE_EMPLEADO, '', { maxAgeSeg: 0, segura: COOKIE_SEGURA }));
    return sendJson(res, 200, { ok: true });
  }

  // POST /api/auth/password { actual, nueva }
  if (req.method === 'POST' && sub[0] === 'password') {
    const e = empleadoDeLaPeticion(req);
    if (!e || e.via !== 'sesion') return sendError(res, 401, 'Sesión no iniciada');
    const body = await readJsonBody(req);
    if (!auth.verificarPassword(String(body.actual || ''), db.getHashEmpleado(e.id))) {
      return sendError(res, 400, 'La contraseña actual no es correcta');
    }
    const err = auth.validarPassword(body.nueva);
    if (err) return sendError(res, 400, err);
    if (body.nueva === body.actual) return sendError(res, 400, 'La nueva contraseña debe ser distinta');
    db.cambiarPasswordEmpleado(e.id, auth.hashPassword(body.nueva), { debe_cambiar: 0 }, e.email);
    // Cierra el resto de sesiones abiertas de esa cuenta.
    db.cerrarSesionesEmpleado(e.id, auth.sha256(auth.leerCookies(req)[COOKIE_EMPLEADO]));
    return sendJson(res, 200, { ok: true });
  }

  return sendError(res, 404, 'Ruta no encontrada');
}

async function invitarEmpleado(e, yo) {
  const resultado = await restablecimiento.enviarEnlace(e.email, { alta:true });
  db.registrarAuditoria(0, yo.email, 'invitacion_empleado_' + resultado.estado, `empleado ${e.id}${resultado.referencia ? ' / Resend ' + resultado.referencia : ''}`);
  return resultado;
}

// /api/admin/empleados... (solo rol admin)
async function handleEmpleados(req, res, sub, yo) {
  if (req.method === 'GET' && sub.length === 1) {
    return sendJson(res, 200, {
      empleados: db.listarEmpleados().map((x) => ({ ...x, roles: auth.rolesDe(x) })),
      roles: Object.fromEntries(Object.entries(auth.ROLES).map(([k, v]) => [k, v.label])),
      esSuperadmin: auth.esSuperadmin(yo.roles),
    });
  }
  if (req.method === 'POST' && sub.length === 1) {
    const body = await readJsonBody(req);
    const email = (body.email || '').toString().trim();
    const nombre = (body.nombre || '').toString().trim();
    const sel = auth.normalizarRoles(Array.isArray(body.roles) ? body.roles : [(body.rol || '').toString()]);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !nombre) return sendError(res, 400, 'Nombre y email válidos obligatorios');
    if (sel.error) return sendError(res, 400, sel.error);
    if (auth.esSuperadmin(sel.roles) && !auth.esSuperadmin(yo.roles)) return sendError(res, 403, 'Solo un Súper administrador puede asignar ese rol');
    if (db.getEmpleadoConHashPorEmail(email)) return sendError(res, 409, 'Ya existe una cuenta con ese email');
    if (!restablecimiento.habilitado) return sendError(res, 503, 'El envío de invitaciones no está configurado. No se ha creado ninguna cuenta.');
    const e = db.crearEmpleado({ email, nombre, rol: sel.rol, roles_extra: sel.roles_extra, pass_hash: auth.hashPassword(auth.tokenAleatorio()), debe_cambiar: 1 }, yo.email);
    const invitacion = await invitarEmpleado(e, yo);
    return sendJson(res, 201, { empleado: e, invitacion });
  }
  const id = Number(sub[1]);
  const e = db.getEmpleadoPorId(id);
  if (!e) return sendError(res, 404, 'Empleado no encontrado');
  const rolesActuales = auth.rolesDe(e);
  // Una cuenta de Súper administrador solo la puede tocar otro Súper administrador.
  if (auth.esSuperadmin(rolesActuales) && !auth.esSuperadmin(yo.roles)) {
    return sendError(res, 403, 'Solo un Súper administrador puede modificar una cuenta de Súper administrador');
  }
  if (req.method === 'PUT' && sub.length === 2) {
    const body = await readJsonBody(req);
    let sel = null;
    if (Array.isArray(body.roles) || body.rol != null) {
      sel = auth.normalizarRoles(Array.isArray(body.roles) ? body.roles : [String(body.rol)]);
      if (sel.error) return sendError(res, 400, sel.error);
      if (auth.esSuperadmin(sel.roles) !== auth.esSuperadmin(rolesActuales) && !auth.esSuperadmin(yo.roles)) {
        return sendError(res, 403, 'Solo un Súper administrador puede asignar o quitar ese rol');
      }
    }
    const nuevos = sel ? sel.roles : rolesActuales;
    const desactiva = body.activo === false || body.activo === 0;
    const quitaAdmin = auth.esAdmin(rolesActuales) && e.activo && (!auth.esAdmin(nuevos) || desactiva);
    if (quitaAdmin && db.contarAdminsActivos() <= 1) return sendError(res, 400, 'Debe quedar al menos una cuenta admin activa');
    const quitaSuper = auth.esSuperadmin(rolesActuales) && e.activo && (!auth.esSuperadmin(nuevos) || desactiva);
    if (quitaSuper && db.contarSuperadminsActivos() <= 1) return sendError(res, 400, 'Debe quedar al menos un Súper administrador activo');
    return sendJson(res, 200, { empleado: db.actualizarEmpleado(id, { nombre: body.nombre, rol: sel ? sel.rol : undefined, roles_extra: sel ? sel.roles_extra : undefined, activo: body.activo }, yo.email) });
  }
  if (req.method === 'POST' && sub.length === 3 && sub[2] === 'invitar') {
    if (!e.activo || !e.debe_cambiar || e.last_login_at) return sendError(res, 409, 'Esta cuenta no está pendiente de su primer acceso.');
    return sendJson(res, 200, { invitacion: await invitarEmpleado(e, yo) });
  }
  if (req.method === 'POST' && sub.length === 3 && sub[2] === 'restablecer') {
    const provisional = auth.passwordProvisional();
    db.cambiarPasswordEmpleado(id, auth.hashPassword(provisional), { debe_cambiar: 1 }, yo.email);
    db.cerrarSesionesEmpleado(id);
    return sendJson(res, 200, { passwordProvisional: provisional });
  }
  return sendError(res, 404, 'Ruta no encontrada');
}

// ---------------------------------------------------------------------
// Rutas: SINCRONIZACIÓN desde el panel de cobros (/api/sync/panel)
// ---------------------------------------------------------------------
function cabecerasCors(req) {
  const origin = req.headers.origin;
  if (origin && SYNC_ORIGINS.includes(origin)) {
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    };
  }
  return {};
}

async function handleSyncApi(req, res, url) {
  const cors = cabecerasCors(req);
  Object.entries(cors).forEach(([k, v]) => res.setHeader(k, v));
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    return res.end();
  }
  if (!SYNC_KEY) return sendError(res, 503, 'Sincronización no configurada (falta SYNC_KEY en Render)');
  const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!auth.igualesSeguro(bearer, SYNC_KEY)) return sendError(res, 401, 'Clave de sincronización incorrecta');
  if (req.method === 'POST' && url.pathname === '/api/sync/panel') {
    const body = await readJsonBody(req, 15 * 1024 * 1024);
    const filas = Array.isArray(body.filas) ? body.filas : null;
    if (!filas) return sendError(res, 400, 'Formato: { "filas": [ { "codigo": "DEB…", … } ] }');
    if (filas.length > 20000) return sendError(res, 400, 'Demasiadas filas en un solo envío');
    const r = db.guardarResumenPanel(filas, (body.origen || 'panel').toString().slice(0, 100));
    return sendJson(res, 200, r);
  }
  return sendError(res, 404, 'Ruta no encontrada');
}

// ---------------------------------------------------------------------
// Rutas: PORTAL DEL CLIENTE (/api/portal/...)
// ---------------------------------------------------------------------
// Acceso individual: el cliente escribe su email y recibe un enlace de un
// solo uso (caduca en 30 min). Al abrirlo se crea una sesión (cookie
// HttpOnly) limitada a los expedientes de ese email. Cada cliente solo ve
// lo suyo. Los enlaces personales antiguos (?token=) siguen valiendo y
// abren una sesión limitada a ese único expediente.

function sesionClienteDeLaPeticion(req) {
  const token = auth.leerCookies(req)[COOKIE_CLIENTE];
  if (!token) return null;
  return db.getSesionCliente(auth.sha256(token));
}

function abrirSesionCliente(req, res, { email, expedienteId }) {
  const token = auth.tokenAleatorio();
  db.crearSesionCliente(auth.sha256(token), { email, expedienteId, horas: HORAS_SESION_CLIENTE, ip: ipDe(req) });
  res.setHeader('Set-Cookie', auth.cookieSesion(COOKIE_CLIENTE, token, {
    maxAgeSeg: HORAS_SESION_CLIENTE * 3600, segura: COOKIE_SEGURA,
  }));
}

async function handlePortalApi(req, res, url) {
  const sub = url.pathname.split('/').filter(Boolean).slice(2); // tras 'api','portal'
  if (esEscritura(req) && !cabeceraAntiCsrf(req)) {
    return sendError(res, 403, 'Petición rechazada (falta la cabecera de seguridad)');
  }

  // POST /api/portal/acceso { email } -> envía el enlace de acceso si hay expediente
  if (req.method === 'POST' && sub[0] === 'acceso') {
    const body = await readJsonBody(req);
    const email = (body.email || '').toString().trim().toLowerCase();
    const respuesta = {
      ok: true,
      mensaje: 'Si ese email corresponde a un expediente de Debify, recibirás en unos minutos un enlace para entrar. Caduca en 30 minutos y solo sirve una vez.',
    };
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return sendError(res, 400, 'Escribe un email válido');
    if (!auth.limitar('portal-ip:' + ipDe(req), 20, 60 * 60000) || !auth.limitar('portal-email:' + email, 4, 60 * 60000)) {
      return sendError(res, 429, 'Has pedido varios enlaces seguidos. Espera un rato y revisa tu correo (también la carpeta de spam).');
    }
    const exps = db.expedientesPorEmail(email);
    if (exps.length) {
      const token = auth.tokenAleatorio();
      db.crearAccesoCliente(email, auth.sha256(token), MINUTOS_ENLACE_CLIENTE, ipDe(req));
      const link = `${BASE_URL}/portal/entrar?t=${token}`;
      await enviarEmail({
        to: exps[0].email,
        subject: 'Debify — Tu enlace para entrar en tu área privada',
        body:
          `Hola ${exps[0].nombre},\n\n` +
          `Has pedido entrar en tu área privada de Debify. Pulsa este enlace (caduca en ${MINUTOS_ENLACE_CLIENTE} minutos y solo sirve una vez):\n\n` +
          `${link}\n\n` +
          `Si no lo has pedido tú, ignora este mensaje: nadie podrá entrar sin acceso a tu correo.\n\n` +
          `Un saludo,\nEquipo Debify`,
        sensible: true,
      });
      db.registrarAuditoria(exps[0].id, 'cliente', 'portal_enlace_solicitado', null);
    }
    return sendJson(res, 200, respuesta);
  }

  // POST: el lector de correo puede abrir el enlace sin gastar la invitación.
  if (req.method === 'POST' && sub[0] === 'invitacion' && sub.length === 1) {
    const body = await readJsonBody(req);
    const token = typeof body.token === 'string' ? body.token : '';
    const acceso = /^[A-Za-z0-9_-]{43}$/.test(token) ? db.consumirInvitacionPortalAlta(auth.sha256(token)) : null;
    if (!acceso) return sendError(res, 404, 'Este enlace ya se usó, ha caducado o no es válido.');
    abrirSesionCliente(req, res, { expedienteId: acceso.expediente_id });
    db.registrarAuditoria(acceso.expediente_id, 'cliente', 'portal_acceso_invitacion_alta', null);
    return sendJson(res, 200, { ok: true });
  }

  // POST /api/portal/desde-enlace { token } -> sesión con el enlace personal existente
  if (req.method === 'POST' && sub[0] === 'desde-enlace') {
    const body = await readJsonBody(req);
    if (!auth.limitar('portal-enlace:' + ipDe(req), 30, 15 * 60000)) return sendError(res, 429, 'Demasiados intentos');
    const exp = body.token && db.getExpedientePorToken(String(body.token));
    if (!exp) return sendError(res, 404, 'Enlace no válido');
    abrirSesionCliente(req, res, { expedienteId: exp.id });
    return sendJson(res, 200, { ok: true });
  }

  // GET /api/portal/yo -> perfil privado de cada expediente del cliente
  if (req.method === 'GET' && sub[0] === 'yo') {
    const s = sesionClienteDeLaPeticion(req);
    if (!s) return sendError(res, 401, 'Sesión no iniciada o caducada');
    const exps = db.expedientesDeSesionCliente(s);
    return sendJson(res, 200, {
      expedientes: exps.map((e) => {
        const propuestas = db.db.prepare(`SELECT id, aceptada_at FROM propuestas
          WHERE expediente_id = ? AND estado = 'aceptada' AND aceptada_at IS NOT NULL
          ORDER BY aceptada_at DESC, id DESC`).all(e.id);
        return { ...db.perfilCliente(e, { soloCodigoPanel: true }), propuestas, enlaceDocumentacion: enlaceCliente(e.token) };
      }),
    });
  }

  // Copia de un presupuesto aceptado, solo dentro de la sesión del
  // expediente. No se entrega el token de propuesta ni IP de aceptación.
  if (req.method === 'GET' && sub[0] === 'presupuesto' && sub.length === 3) {
    const s = sesionClienteDeLaPeticion(req);
    if (!s) return sendError(res, 401, 'Sesión no iniciada o caducada');
    if (!sub.slice(1).every((v) => /^[1-9]\d{0,14}$/.test(v))) return sendError(res, 404, 'Presupuesto no disponible');
    const [expedienteId, propuestaId] = sub.slice(1).map(Number);
    if (!db.expedientesDeSesionCliente(s).some((e) => e.id === expedienteId)) return sendError(res, 404, 'Presupuesto no disponible');
    const propuesta = db.db.prepare(`SELECT texto, aceptada_at, aceptada_nombre FROM propuestas
      WHERE id = ? AND expediente_id = ? AND estado = 'aceptada' AND aceptada_at IS NOT NULL`).get(propuestaId, expedienteId);
    if (!propuesta) return sendError(res, 404, 'Presupuesto no disponible');
    return sendJson(res, 200, { propuesta });
  }

  // POST /api/portal/salir
  if (req.method === 'POST' && sub[0] === 'salir') {
    const token = auth.leerCookies(req)[COOKIE_CLIENTE];
    if (token) db.cerrarSesionCliente(auth.sha256(token));
    res.setHeader('Set-Cookie', auth.cookieSesion(COOKIE_CLIENTE, '', { maxAgeSeg: 0, segura: COOKIE_SEGURA }));
    return sendJson(res, 200, { ok: true });
  }

  return sendError(res, 404, 'Ruta no encontrada');
}

// GET /portal/entrar?t=... -> consume el enlace de un solo uso y abre sesión
function entrarPortal(req, res, url) {
  const t = url.searchParams.get('t') || '';
  const email = t ? db.consumirAccesoCliente(auth.sha256(t)) : null;
  if (!email) {
    res.writeHead(302, { ...cabecerasSeguridad(), Location: '/portal/?error=enlace' });
    return res.end();
  }
  abrirSesionCliente(req, res, { email });
  const exps = db.expedientesPorEmail(email);
  if (exps[0]) db.registrarAuditoria(exps[0].id, 'cliente', 'portal_acceso', ipDe(req));
  res.writeHead(302, { ...cabecerasSeguridad(), Location: '/portal/' });
  return res.end();
}

// ---------------------------------------------------------------------
// Servidor HTTP y enrutado principal
// ---------------------------------------------------------------------

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  try {
    // --- API ---
    if (url.pathname.startsWith('/api/admin')) {
      return await handleAdminApi(req, res, url);
    }
    if (url.pathname.startsWith('/api/cliente')) {
      return await handleClienteApi(req, res, url);
    }
    if (url.pathname.startsWith('/api/propuesta')) {
      return await handlePropuestaApi(req, res, url);
    }
    if (url.pathname.startsWith('/api/auth/')) {
      return await handleAuthApi(req, res, url);
    }
    if (url.pathname.startsWith('/api/portal/')) {
      return await handlePortalApi(req, res, url);
    }
    if (url.pathname.startsWith('/api/sync/')) {
      return await handleSyncApi(req, res, url);
    }
    if (url.pathname === '/portal/entrar') {
      return entrarPortal(req, res, url);
    }

    // --- Frontend estático ---
    if (url.pathname === '/' ) {
      res.writeHead(302, { Location: '/admin/' });
      return res.end();
    }

    if (url.pathname === '/admin' || url.pathname === '/admin/') {
      return serveStatic(res, path.join(PUBLIC_DIR, 'admin', 'index.html'));
    }
    if (url.pathname === '/cliente' || url.pathname === '/cliente/') {
      return serveStatic(res, path.join(PUBLIC_DIR, 'cliente', 'index.html'));
    }
    if (url.pathname === '/propuesta' || url.pathname === '/propuesta/') {
      return serveStatic(res, path.join(PUBLIC_DIR, 'propuesta', 'index.html'));
    }
    if (url.pathname === '/portal' || url.pathname === '/portal/') {
      return serveStatic(res, path.join(PUBLIC_DIR, 'portal', 'index.html'));
    }
    if (url.pathname.startsWith('/portal/')) {
      return serveStatic(res, path.join(PUBLIC_DIR, 'portal', url.pathname.replace('/portal/', '')));
    }
    if (url.pathname.startsWith('/admin/')) {
      return serveStatic(res, path.join(PUBLIC_DIR, 'admin', url.pathname.replace('/admin/', '')));
    }
    if (url.pathname.startsWith('/cliente/')) {
      return serveStatic(res, path.join(PUBLIC_DIR, 'cliente', url.pathname.replace('/cliente/', '')));
    }
    if (url.pathname.startsWith('/propuesta/')) {
      return serveStatic(res, path.join(PUBLIC_DIR, 'propuesta', url.pathname.replace('/propuesta/', '')));
    }

    return sendError(res, 404, 'No encontrado');
  } catch (err) {
    console.error(err);
    if (err && err.status === 413) return sendError(res, 413, err.message);
    return sendError(res, 500, 'Error interno del servidor: ' + err.message);
  }
});

// Súper administrador: se da a la cuenta admin ya existente de Carlos si aún no hay ninguno.
try {
  const concedido = db.asegurarSuperadmin(process.env.SUPERADMIN_EMAIL || 'cguerrero@debify.es');
  if (concedido) console.log('Súper administrador asignado a la cuenta existente', concedido);
} catch (err) {
  console.error('Súper administrador:', err.message);
}

server.listen(PORT, () => {
  console.log(`\nDebify · módulo de documentación (Segunda Oportunidad)`);
  console.log(`Panel interno:  ${BASE_URL}/admin/`);
  console.log(`Portal cliente: ${BASE_URL}/portal/`);
  if (PERMITIR_CLAVE_ADMIN) console.log('AVISO: PERMITIR_CLAVE_ADMIN=1, la clave única sigue abriendo el panel (transición).');
  console.log(`(los enlaces de cada cliente se generan al crear su expediente)\n`);
});

// ---------------------------------------------------------------------
// Recordatorios automáticos cada 48h de inactividad
// ---------------------------------------------------------------------
// Se comprueba cada hora, mientras el servidor está encendido, si algún
// expediente lleva 48h sin actividad y sin estar al 100%. No hace falta un
// Cron Job aparte de Render: un servicio aparte no podría leer el mismo
// disco persistente donde está la base de datos.
const UNA_HORA_MS = 60 * 60 * 1000;
function comprobarRecordatorios() {
  ejecutarRecordatorios().catch((err) => {
    console.error('Error comprobando recordatorios:', err.message);
  });
}
comprobarRecordatorios(); // primera comprobación nada más arrancar
setInterval(() => { try { db.limpiarCaducados(); } catch (e) { console.error(e.message); } }, UNA_HORA_MS);
// Repaso horario de avisos por % validado (reintenta envíos fallidos).
setInterval(() => { comprobarTodosAvisosValidacion().catch((e) => console.error('Avisos de validación:', e.message)); }, UNA_HORA_MS);
setInterval(comprobarRecordatorios, UNA_HORA_MS);

// ---------------------------------------------------------------------
// Avisos automáticos de impagados (recordatorio -> suspensión -> juzgado)
// ---------------------------------------------------------------------
function comprobarAvisosImpago() {
  ejecutarAvisosImpago().catch((err) => {
    console.error('Error comprobando avisos de impago:', err.message);
  });
}
comprobarAvisosImpago(); // primera comprobación nada más arrancar
setInterval(comprobarAvisosImpago, UNA_HORA_MS);
