// lib/auth.js
//
// Autenticación del panel interno (cuentas individuales de empleados con
// roles) y del portal de cliente (acceso por enlace de un solo uso enviado
// al email del expediente). Solo librería estándar de Node.
//
// - Contraseñas: scrypt con sal aleatoria (node:crypto), comparación en
//   tiempo constante.
// - Sesiones: token aleatorio de 32 bytes en cookie HttpOnly + SameSite=Lax
//   (+ Secure cuando BASE_URL es https). En la base de datos solo se guarda
//   el hash SHA-256 del token, nunca el token.
// - Limitación de intentos en memoria por IP y por email.

const crypto = require('node:crypto');

// ---------------------------------------------------------------------
// Roles y permisos
// ---------------------------------------------------------------------
// Cada ruta del panel exige un permiso; cada rol tiene una lista de
// permisos. "admin" los tiene todos. Para cambiar quién puede hacer qué,
// basta con tocar esta tabla.
const ROLES = {
  admin: { label: 'Administración', permisos: ['*'] },
  superadmin: { label: 'Súper administrador', permisos: ['*'] },
  ventas: {
    label: 'Ventas',
    permisos: ['expedientes.ver', 'expedientes.crear', 'expedientes.editar', 'comentarios', 'propuestas', 'impagos.ver'],
  },
  documental: {
    label: 'Documental',
    permisos: [
      'expedientes.ver', 'expedientes.crear',
      'documentos.ver', 'documentos.revisar', 'recordatorios', 'documental.mensajes',
    ],
  },
  abogados: {
    label: 'Abogados',
    permisos: [
      'expedientes.ver', 'expedientes.editar', 'expedientes.fase', 'comentarios',
      'documentos.ver', 'documentos.revisar',
    ],
  },
};

function tienePermiso(rol, permiso) {
  const r = ROLES[rol];
  if (!r) return false;
  return r.permisos.includes('*') || r.permisos.includes(permiso);
}

// ---------------------------------------------------------------------
// Varios roles por empleado
// ---------------------------------------------------------------------
// El rol principal sigue en la columna "rol" (uno de los cuatro de siempre,
// para que una versión anterior siga funcionando). Los demás roles van en
// "roles_extra" separados por comas. Los permisos efectivos son la UNIÓN de
// los de cada rol: combinar roles nunca da más que la suma de sus partes.
// "superadmin" es un rol explícito que siempre va con "admin" como principal:
// tiene los mismos permisos que Administración, pero solo él puede asignarlo,
// quitarlo o tocar una cuenta que lo tenga.
const ROL_SUPERADMIN = 'superadmin';

function rolesDe(e) {
  if (!e) return [];
  const out = [];
  const anadir = (r) => { if (r && ROLES[r] && !out.includes(r)) out.push(r); };
  anadir(e.rol);
  String(e.roles_extra || '').split(',').map((x) => x.trim()).forEach(anadir);
  return out;
}

// Normaliza una selección de roles. Devuelve { rol, roles_extra, roles } o
// { error }. superadmin implica admin; el principal nunca es superadmin.
function normalizarRoles(lista) {
  const vistos = [];
  for (const r of Array.isArray(lista) ? lista : []) {
    const k = String(r || '').trim();
    if (!ROLES[k]) return { error: 'Rol no válido' };
    if (!vistos.includes(k)) vistos.push(k);
  }
  if (!vistos.length) return { error: 'Elige al menos un rol' };
  if (vistos.includes(ROL_SUPERADMIN) && !vistos.includes('admin')) vistos.push('admin');
  const principal = vistos.find((r) => r !== ROL_SUPERADMIN);
  const extra = vistos.filter((r) => r !== principal);
  return { rol: principal, roles_extra: extra.join(','), roles: [principal, ...extra] };
}

function tienePermisoRoles(roles, permiso) {
  return (roles || []).some((r) => tienePermiso(r, permiso));
}

function permisosDe(roles) {
  const set = new Set();
  for (const r of roles || []) for (const p of ROLES[r]?.permisos || []) set.add(p);
  return set.has('*') ? ['*'] : [...set];
}

function etiquetaRoles(roles) {
  return (roles || []).map((r) => ROLES[r]?.label || r).join(' + ');
}

function esSuperadmin(roles) {
  return (roles || []).includes(ROL_SUPERADMIN);
}

function esAdmin(roles) {
  return (roles || []).includes('admin');
}

// ---------------------------------------------------------------------
// Contraseñas
// ---------------------------------------------------------------------
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

function verificarPassword(password, almacenado) {
  try {
    const [alg, N, r, p, saltB64, hashB64] = String(almacenado || '').split('$');
    if (alg !== 'scrypt') return false;
    const esperado = Buffer.from(hashB64, 'base64');
    const calculado = crypto.scryptSync(password, Buffer.from(saltB64, 'base64'), esperado.length, {
      N: Number(N), r: Number(r), p: Number(p),
    });
    return esperado.length === calculado.length && crypto.timingSafeEqual(esperado, calculado);
  } catch {
    return false;
  }
}

// Requisitos mínimos de contraseña: 12 caracteres, con letras y números.
function validarPassword(password) {
  const p = String(password || '');
  if (p.length < 12) return 'La contraseña debe tener al menos 12 caracteres';
  if (!/[A-Za-zÀ-ÿ]/.test(p) || !/[0-9]/.test(p)) return 'La contraseña debe combinar letras y números';
  return null;
}

// Contraseña provisional legible (para el alta de un empleado).
function passwordProvisional() {
  const abc = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(16);
  let s = '';
  for (const b of bytes) s += abc[b % abc.length];
  return s.slice(0, 4) + '-' + s.slice(4, 8) + '-' + s.slice(8, 12) + '-' + s.slice(12, 16);
}

// ---------------------------------------------------------------------
// Tokens y cookies
// ---------------------------------------------------------------------
function tokenAleatorio() {
  return crypto.randomBytes(32).toString('base64url');
}

function sha256(texto) {
  return crypto.createHash('sha256').update(String(texto)).digest('hex');
}

function igualesSeguro(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function leerCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  raw.split(';').forEach((par) => {
    const i = par.indexOf('=');
    if (i < 0) return;
    const k = par.slice(0, i).trim();
    const v = par.slice(i + 1).trim();
    if (k) {
      try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
    }
  });
  return out;
}

function cookieSesion(nombre, valor, { maxAgeSeg, segura }) {
  const partes = [
    `${nombre}=${encodeURIComponent(valor)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (segura) partes.push('Secure');
  if (maxAgeSeg != null) partes.push(`Max-Age=${maxAgeSeg}`);
  return partes.join('; ');
}

// ---------------------------------------------------------------------
// Limitación de intentos (en memoria; se reinicia con el servicio)
// ---------------------------------------------------------------------
const intentos = new Map(); // clave -> { n, desde }
function limitar(clave, max, ventanaMs) {
  const ahora = Date.now();
  const e = intentos.get(clave);
  if (!e || ahora - e.desde > ventanaMs) {
    intentos.set(clave, { n: 1, desde: ahora });
    return true;
  }
  e.n += 1;
  return e.n <= max;
}
function limpiarIntentos(clave) {
  intentos.delete(clave);
}
setInterval(() => {
  const ahora = Date.now();
  for (const [k, e] of intentos) if (ahora - e.desde > 60 * 60 * 1000) intentos.delete(k);
}, 10 * 60 * 1000).unref();

module.exports = {
  ROLES,
  tienePermiso,
  ROL_SUPERADMIN,
  rolesDe,
  normalizarRoles,
  tienePermisoRoles,
  permisosDe,
  etiquetaRoles,
  esSuperadmin,
  esAdmin,
  hashPassword,
  verificarPassword,
  validarPassword,
  passwordProvisional,
  tokenAleatorio,
  sha256,
  igualesSeguro,
  leerCookies,
  cookieSesion,
  limitar,
  limpiarIntentos,
};
