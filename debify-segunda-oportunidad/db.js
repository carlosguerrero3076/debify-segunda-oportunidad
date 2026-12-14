// db.js
// Capa de datos. Usa el modulo nativo node:sqlite (Node >= 22.5) para no
// depender de paquetes externos ni de instalar nada con npm: el proyecto
// funciona con "node server.js" y ya esta.
//
// IMPORTANTE - PERSISTENCIA: en Render (y en cualquier hosting con disco
// efimero) los archivos escritos en la carpeta del proyecto desaparecen
// cada vez que el servicio se reinicia o "duerme". Para que los expedientes
// y documentos no se pierdan, hay que montar un Disco persistente y decirle
// a la app donde esta, con la variable de entorno STORAGE_DIR (por ejemplo
// STORAGE_DIR=/var/data). Sin esa variable, se sigue guardando dentro del
// proyecto como hasta ahora (valido solo para desarrollo local).
//
// Si en el futuro preferis Postgres/MySQL (por ejemplo para compartir base
// de datos con el resto del software de Debify), esta es la unica capa que
// habria que reescribir: el resto de la aplicacion solo llama a las
// funciones exportadas aqui.

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const STORAGE_DIR = process.env.STORAGE_DIR || __dirname;
const DATA_DIR = path.join(STORAGE_DIR, 'data');
const DB_PATH = path.join(DATA_DIR, 'debify.sqlite');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS bloques (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  orden INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bloque_id INTEGER NOT NULL REFERENCES bloques(id) ON DELETE CASCADE,
  tipo TEXT NOT NULL CHECK(tipo IN ('campo','documento')),
  etiqueta TEXT NOT NULL,
  ayuda TEXT,
  obligatorio INTEGER NOT NULL DEFAULT 1,
  orden INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS expedientes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  email TEXT NOT NULL,
  telefono TEXT,
  abogado TEXT,
  token TEXT UNIQUE NOT NULL,
  estado TEXT NOT NULL DEFAULT 'en_progreso',
  created_at TEXT NOT NULL,
  last_activity_at TEXT NOT NULL,
  recordatorio_3d_enviado INTEGER NOT NULL DEFAULT 0,
  recordatorio_7d_enviado INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS respuestas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  expediente_id INTEGER NOT NULL REFERENCES expedientes(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  estado TEXT NOT NULL DEFAULT 'pendiente' CHECK(estado IN ('pendiente','aportado','rechazado')),
  valor_texto TEXT,
  archivo_nombre TEXT,
  archivo_path TEXT,
  motivo_rechazo TEXT,
  updated_at TEXT,
  UNIQUE(expediente_id, item_id)
);

CREATE TABLE IF NOT EXISTS auditoria (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  expediente_id INTEGER NOT NULL,
  actor TEXT NOT NULL,
  accion TEXT NOT NULL,
  detalle TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS comentarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  expediente_id INTEGER NOT NULL REFERENCES expedientes(id) ON DELETE CASCADE,
  autor TEXT NOT NULL,
  texto TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Las dudas de clientes nunca comparten tabla con las notas internas.
CREATE TABLE IF NOT EXISTS documental_mensajes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  expediente_id INTEGER NOT NULL REFERENCES expedientes(id) ON DELETE CASCADE,
  texto TEXT NOT NULL CHECK(length(texto) BETWEEN 1 AND 2000),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_documental_mensajes_expediente ON documental_mensajes(expediente_id, id DESC);

CREATE TABLE IF NOT EXISTS propuestas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  expediente_id INTEGER NOT NULL REFERENCES expedientes(id) ON DELETE CASCADE,
  texto TEXT NOT NULL,
  token TEXT UNIQUE NOT NULL,
  estado TEXT NOT NULL DEFAULT 'enviada' CHECK(estado IN ('enviada','aceptada')),
  enviada_at TEXT NOT NULL,
  aceptada_at TEXT,
  aceptada_nombre TEXT,
  aceptada_ip TEXT
);

CREATE TABLE IF NOT EXISTS ofertas_previas (
  fuente TEXT NOT NULL CHECK(fuente IN ('parallel','claude')),
  referencia TEXT NOT NULL,
  enviada_at TEXT NOT NULL,
  expediente_id INTEGER UNIQUE REFERENCES expedientes(id) ON DELETE RESTRICT,
  aceptada_manual_at TEXT,
  aceptada_manual_por TEXT,
  PRIMARY KEY (fuente, referencia)
);

CREATE TABLE IF NOT EXISTS impagos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  expediente_id INTEGER NOT NULL REFERENCES expedientes(id) ON DELETE CASCADE,
  importe REAL NOT NULL,
  concepto TEXT,
  fecha_impago TEXT NOT NULL,
  estado TEXT NOT NULL DEFAULT 'pendiente' CHECK(estado IN ('pendiente','pagado')),
  pagado_at TEXT,
  nivel_aviso INTEGER NOT NULL DEFAULT 0,
  ultimo_aviso_at TEXT,
  created_at TEXT NOT NULL
);
`);

// --- Migracion: columna para el recordatorio recurrente cada 48h ---
// (las columnas recordatorio_3d_enviado / recordatorio_7d_enviado se dejan
// tal cual, sin usarlas ya, para no romper filas antiguas)
try {
  db.exec('ALTER TABLE expedientes ADD COLUMN ultimo_recordatorio_at TEXT');
} catch (err) {
  // ya existe la columna (SQLite no soporta "ADD COLUMN IF NOT EXISTS")
}

// --- Migracion: fase del expediente (mas alla de la recopilacion documental:
// redaccion, presentacion, proceso judicial...) ---
try {
  db.exec("ALTER TABLE expedientes ADD COLUMN fase TEXT NOT NULL DEFAULT 'documental'");
} catch (err) {
  // ya existe la columna
}

// --- Migracion: tipo de plantilla usada para generar el texto de la
// propuesta de honorarios (segunda_oportunidad / concurso_empresa / libre) ---
try {
  db.exec('ALTER TABLE propuestas ADD COLUMN tipo TEXT');
} catch (err) {
  // ya existe la columna
}

// Mantener IDs, tokens e historial anterior. «enviada» legado no tenía acuse del proveedor.
if (!db.prepare('PRAGMA table_info(propuestas)').all().some(c=>c.name==='estado_envio')) {
  db.exec(`BEGIN IMMEDIATE;
    CREATE TEMP TABLE propuesta_v1_secuencia AS SELECT seq FROM sqlite_sequence WHERE name='propuestas';
    CREATE TABLE propuestas_v2 (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      expediente_id INTEGER REFERENCES expedientes(id) ON DELETE CASCADE,
      texto TEXT NOT NULL DEFAULT '', token TEXT UNIQUE NOT NULL,
      estado TEXT NOT NULL DEFAULT 'enviada' CHECK(estado IN ('enviada','aceptada')),
      creada_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, enviada_at TEXT, aceptada_at TEXT, aceptada_nombre TEXT, aceptada_ip TEXT, tipo TEXT,
      estado_envio TEXT NOT NULL DEFAULT 'legado' CHECK(estado_envio IN ('borrador','procesando','confirmado','no_confirmado','legado')),
      intento_at TEXT, proveedor_id TEXT, clave_borrador TEXT UNIQUE, revision INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO propuestas_v2(id,expediente_id,texto,token,estado,creada_at,enviada_at,aceptada_at,aceptada_nombre,aceptada_ip,tipo,estado_envio)
      SELECT id,expediente_id,texto,token,estado,enviada_at,enviada_at,aceptada_at,aceptada_nombre,aceptada_ip,tipo,'legado' FROM propuestas;
    DROP TABLE propuestas;
    ALTER TABLE propuestas_v2 RENAME TO propuestas;
    INSERT INTO sqlite_sequence (name,seq) SELECT 'propuestas',seq FROM propuesta_v1_secuencia WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name='propuestas');
    UPDATE sqlite_sequence SET seq=max(seq,coalesce((SELECT seq FROM propuesta_v1_secuencia),0)) WHERE name='propuestas';
    DROP TABLE propuesta_v1_secuencia;
    COMMIT;`);
}

// --- Migracion: datos personales del cliente en la ficha de "Expedientes"
// (independientes del checklist documental, que vive solo en "Documental") ---
try {
  db.exec('ALTER TABLE expedientes ADD COLUMN dni TEXT');
} catch (err) {
  // ya existe la columna
}
try {
  db.exec('ALTER TABLE expedientes ADD COLUMN domicilio TEXT');
} catch (err) {
  // ya existe la columna
}
try {
  db.exec('ALTER TABLE expedientes ADD COLUMN deuda_total REAL');
} catch (err) {
  // ya existe la columna
}

// --- Migracion: codigo del expediente en el panel de cobros (DEB.../CDEB...)
// para enlazar con la sincronizacion del panel ---
try {
  db.exec('ALTER TABLE expedientes ADD COLUMN codigo TEXT');
} catch (err) {
  // ya existe la columna
}
// Datos opcionales del alta interna. No determinan la fase del expediente.
const columnasAlta = new Set(db.prepare('PRAGMA table_info(expedientes)').all().map(c => c.name));
if (!columnasAlta.has('razon_social')) db.exec('ALTER TABLE expedientes ADD COLUMN razon_social TEXT');
if (!columnasAlta.has('tipo_previsto')) db.exec('ALTER TABLE expedientes ADD COLUMN tipo_previsto TEXT');
const TIPOS_PREVISTOS = Object.freeze({ lso_sin_masa: 'LSO sin masa', lso_con_masa: 'LSO con masa', concurso_empresa: 'Concurso de empresa' });

// --- Migracion: validacion de cada respuesta por el equipo (% validado) ---
try {
  db.exec('ALTER TABLE respuestas ADD COLUMN validado_at TEXT');
} catch (err) {}
try {
  db.exec('ALTER TABLE respuestas ADD COLUMN validado_por TEXT');
} catch (err) {}

// --- Migracion: avisos al cliente por % validado (hitos 25/50/75/90 y 100%) ---
try {
  db.exec('ALTER TABLE expedientes ADD COLUMN hitos_validacion_enviados TEXT');
} catch (err) {}
try {
  db.exec('ALTER TABLE expedientes ADD COLUMN completa_cliente_enviado_at TEXT');
} catch (err) {}
try {
  db.exec('ALTER TABLE expedientes ADD COLUMN dropbox_subido_at TEXT');
} catch (err) {}

// --- Cuentas de empleados, sesiones, acceso de clientes y sincronizacion ---
db.exec(`
CREATE TABLE IF NOT EXISTS empleados (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  nombre TEXT NOT NULL,
  rol TEXT NOT NULL CHECK(rol IN ('admin','ventas','documental','abogados')),
  pass_hash TEXT NOT NULL,
  activo INTEGER NOT NULL DEFAULT 1,
  debe_cambiar INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  created_by TEXT,
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS sesiones_empleado (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  empleado_id INTEGER NOT NULL REFERENCES empleados(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip TEXT,
  ua TEXT
);
CREATE TABLE IF NOT EXISTS restablecimientos_empleado (
  empleado_id INTEGER PRIMARY KEY REFERENCES empleados(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS accesos_cliente (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL COLLATE NOCASE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  ip TEXT
);
CREATE TABLE IF NOT EXISTS invitaciones_portal_alta (
  token_hash TEXT PRIMARY KEY,
  expediente_id INTEGER NOT NULL REFERENCES expedientes(id) ON DELETE CASCADE,
  email TEXT NOT NULL COLLATE NOCASE,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sesiones_cliente (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  email TEXT COLLATE NOCASE,
  expediente_id INTEGER,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip TEXT
);
CREATE TABLE IF NOT EXISTS panel_resumen (
  codigo TEXT PRIMARY KEY,
  email TEXT COLLATE NOCASE,
  nombre TEXT,
  datos_json TEXT NOT NULL,
  actualizado_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  origen TEXT,
  recibidos INTEGER,
  creados INTEGER,
  actualizados INTEGER,
  detalle TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_panel_resumen_email ON panel_resumen(email);
`);

// Fases del ciclo de vida completo del expediente (mas alla de "estado",
// que solo controla la recopilacion documental con el cliente).
const FASES = [
  { value: 'documental', label: 'Documental' },
  { value: 'redaccion_demanda', label: 'Redacción de demanda' },
  { value: 'demanda_presentada', label: 'Demanda presentada' },
  { value: 'proceso_en_marcha', label: 'Proceso en marcha' },
  { value: 'nombramiento_ac', label: 'Nombramiento de AC' },
  { value: 'solicitud_epi', label: 'Solicitud de EPI' },
  { value: 'concesion_exoneracion', label: 'Concesión de exoneración' },
  { value: 'denegacion', label: 'Denegación' },
];

// Etiquetas públicas explícitas: el portal no serializa el texto de fase del panel de cobros.
const FASES_CLIENTE = new Map([
  ['documental', 'Recopilación de documentación'],
  ['documentacion_completa', 'Documentación completa'],
  ['redaccion_demanda', 'Redacción de demanda'],
  ['demanda_presentada', 'Demanda presentada'],
  ['proceso_en_marcha', 'Proceso en marcha'],
  ['nombramiento_ac', 'Nombramiento de administración concursal'],
  ['solicitud_epi', 'Solicitud de exoneración'],
  ['concesion_exoneracion', 'Exoneración concedida'],
  ['denegacion', 'Exoneración denegada'],
  ['sin_confirmar', 'Etapa por confirmar'],
]);
const FASES_TABLERO = [
  { ...FASES[0], movible: true },
  { value: 'documentacion_completa', label: 'Documentación completa', movible: false },
  ...FASES.slice(1).map(f => ({ ...f, movible: true })),
  { value: 'sin_confirmar', label: 'Por confirmar', movible: false },
].map(f => ({ ...f, etiquetaCliente: FASES_CLIENTE.get(f.value) }));

function normalizarFase(fase) {
  return fase.trim().normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/\s+/g, ' ');
}
const FASES_LEGADAS = new Map(FASES.flatMap(f => [[f.value, f.value], [normalizarFase(f.label), f.value], [normalizarFase(FASES_CLIENTE.get(f.value)), f.value]]));
const cambiosDeFase = db.prepare(`SELECT id, created_at FROM auditoria WHERE expediente_id = ? AND accion = 'fase_cambiada' ORDER BY id DESC LIMIT 1`);
const resumenPorCodigo = db.prepare('SELECT * FROM panel_resumen WHERE codigo = ?');
const obligatoriosTablero = db.prepare('SELECT COUNT(*) AS total FROM items WHERE obligatorio <> 0');
const validadosTablero = db.prepare(`SELECT COUNT(*) AS total FROM respuestas AS r JOIN items AS i ON i.id = r.item_id
  WHERE r.expediente_id = ? AND i.obligatorio <> 0 AND r.estado = 'aportado' AND r.validado_at IS NOT NULL AND r.validado_at <> ''`);

function resumenPropioPorCodigo(exp) {
  const fila = exp.codigo && resumenPorCodigo.get(String(exp.codigo).toUpperCase());
  if (!fila || (fila.email && fila.email.toLowerCase() !== String(exp.email || '').toLowerCase())) return null;
  try { return { ...JSON.parse(fila.datos_json), codigo: fila.codigo, actualizado_at: fila.actualizado_at }; } catch { return null; }
}

function etapaExpediente(exp, { panel = resumenPropioPorCodigo(exp), cambio = cambiosDeFase.get(exp.id), progreso, totalObligatorios } = {}) {
  let value = FASES.some(f => f.value === exp.fase) ? exp.fase : 'sin_confirmar';
  let actualizado = cambio?.created_at ?? null;
  // Antes de la primera decisión local, conservar etapas históricas conocidas sin copiar texto libre.
  const anterior = panel?.fase;
  if (!cambio && anterior != null && anterior !== '') {
    const legada = typeof anterior === 'string' ? normalizarFase(anterior) : '';
    value = FASES_LEGADAS.get(legada) || (legada === 'documentacion completa' || legada === 'documentacion_completa' ? 'documental' : 'sin_confirmar');
    actualizado = value === 'sin_confirmar' ? null : panel.actualizado_at;
  }
  if (value === 'documental') {
    const total = progreso?.totalObligatorios ?? totalObligatorios ?? obligatoriosTablero.get().total;
    if (total > 0 && (progreso?.validadosObligatorios ?? validadosTablero.get(exp.id).total) === total) {
      value = 'documentacion_completa';
      actualizado = null; // la fecha de una fase jurídica no fecha la validación de todo el checklist
    } else if (!cambio && typeof anterior === 'string' && ['documentacion completa', 'documentacion_completa'].includes(normalizarFase(anterior))) {
      value = 'sin_confirmar';
      actualizado = null;
    }
  }
  return { value, label: FASES_CLIENTE.get(value), actualizado, revision: cambio?.id ?? 0 };
}

function seguimientoExpediente(exp, progreso) {
  const { value, label, actualizado, revision } = etapaExpediente(exp, { progreso });
  return { value, label, actualizado, revision, etiquetaEquipo: FASES_TABLERO.find(f => f.value === value).label };
}

function listarExpedientesAbogados() {
  const totalObligatorios = obligatoriosTablero.get().total;
  const cambios = new Map(db.prepare(`SELECT a.expediente_id, a.id, a.created_at FROM auditoria AS a
    JOIN (SELECT MAX(id) AS id FROM auditoria WHERE accion = 'fase_cambiada' GROUP BY expediente_id) AS ultimo ON ultimo.id = a.id`).all()
    .map(a => [a.expediente_id, a]));
  return db.prepare('SELECT id,nombre,codigo,abogado,fase,email FROM expedientes ORDER BY created_at DESC, id DESC').all()
    .map(exp => {
      const { id, nombre, codigo, abogado } = exp;
      const { value, revision } = etapaExpediente(exp, { totalObligatorios, cambio: cambios.get(id) ?? null });
      return { id, nombre, codigo, abogado, etapa: value, revision };
    });
}

// --- Checklist documental "definitivo" (formulario PARALLEL_CLIENTES - sept.
// 2026), editable luego desde el panel de Configuración. Se usa tanto para
// sembrar una base de datos nueva y vacia como para poder restablecer una ya
// existente a esta version desde el panel (ver resetChecklistABloquesDefinitivos). ---
function bloquesChecklistDefinitivo() {
  return [
    {
      nombre: 'Datos personales y familiares',
      items: [
        ['campo', 'Nombre completo', null, 1],
        ['campo', 'DNI / NIE', null, 1],
        ['documento', 'DNI', null, 1],
        ['campo', 'Número de teléfono', null, 1],
        ['campo', 'Nacionalidad', null, 1],
        ['campo', 'Ciudad de nacimiento', null, 1],
        ['documento', 'Certificado de nacimiento', 'https://sede.mjusticia.gob.es/es/tramites/certificado-nacimiento', 1],
        ['documento', 'Certificado de antecedentes penales', 'https://sede.mjusticia.gob.es/es/tramites/certificado-antecedentes (validez de 3 meses)', 1],
        ['campo', 'Estado civil', null, 1],
        ['documento', 'Certificado de matrimonio', 'https://sede.mjusticia.gob.es/es/tramites/certificado-matrimonio (solo si aplica)', 0],
        ['campo', '¿Tiene hijos o personas dependientes de los que se haga cargo?', null, 1],
        ['campo', 'Domicilio actual', null, 1],
        ['campo', 'Provincia', null, 1],
        ['documento', 'Certificado de empadronamiento', 'Solicitar en el ayuntamiento de tu localidad', 1],
      ],
    },
    {
      nombre: 'Situación económica y laboral',
      items: [
        ['campo', '¿Tiene cuenta/s bancaria/s? Indique la/s cuenta/s de las que es titular', null, 1],
        ['documento', 'Certificado de saldo de cuentas bancarias (incluso si es negativo)', 'Solicitar en la app o web de la entidad bancaria', 1],
        ['documento', 'Movimientos bancarios de los últimos 12 meses', 'De todas las cuentas indicadas en el punto anterior', 1],
        ['campo', '¿Dispone de participaciones, acciones, depósitos financieros o pensiones de jubilación?', null, 1],
        ['campo', 'Situación laboral', null, 1],
        ['documento', 'Informe de vida laboral', 'https://portal.seg-social.gob.es/wps/portal/importass/importass/Categorias/Vida+laboral+e+informes/Informes+sobre+tu+situacion+laboral/Informe+de+tu+vida+laboral', 1],
        ['campo', 'Ingresos mensuales (salario neto, pensión o, si es autónomo, estimación descontando gastos de explotación)', null, 1],
        ['documento', 'Documento que justifique ingresos', 'Trabajador por cuenta ajena: últimas 3 nóminas. Autónomo: modelo 303 (IVA) y 130 (IRPF) de los últimos 3 trimestres. Desempleado/pensionista: certificado de prestación o de pensión de la Seguridad Social.', 1],
        ['documento', 'Rentas de los 3 últimos ejercicios (o certificado de no presentación)', 'https://www2.agenciatributaria.gob.es/wlpl/BUCV-JDIT/AutenticaDniNieContrasteh', 1],
      ],
    },
    {
      nombre: 'Insolvencia y deudas',
      items: [
        ['campo', 'Hechos de los que deriva la situación de insolvencia (puede indicar varios)', null, 1],
        ['campo', 'Explicación detallada de cómo llegó a la situación de insolvencia y valoración de la situación actual', 'Es importante detallar para qué se solicitaron los créditos, por qué se tuvo que dejar de pagar, etc. Es la base para que el juez valore la buena fe.', 1],
        ['documento', 'Certificado de deudas con la Seguridad Social', 'https://portal.seg-social.gob.es/wps/portal/importass/importass/Categorias/Consulta+de+pagos+y+deudas/CCertificado+de+estar+al+corriente+en+las+obligaciones+de+la+Seguridad+Social', 1],
        ['documento', 'Certificado de deudas con la Agencia Tributaria', 'https://www2.agenciatributaria.gob.es/wlpl/BUCV-JDIT/AutenticaDniNieContrasteh', 1],
        ['documento', 'Certificado de riesgos CIRBE (Banco de España)', "https://sedeelectronica.bde.es/sede/es/tramites/solicitud-informes-riesgos-cirbe-p58.html — Paso 1: 'Ciudadanos'. Paso 2: 'Electrónico'. Paso 3: 'Obtener mi informe de riesgos por medios electrónicos' con certificado digital. Paso 4: 'Petición de informe'.", 1],
        ['campo', 'Acreedores (indique todos, puede añadir varios)', null, 1],
        ['documento', 'Documentos que justifiquen la deuda de cada acreedor', 'Es importante que se identifique bien el importe adeudado.', 1],
        ['documento', 'Contratos con los acreedores', null, 0],
        ['campo', 'Importe aproximado adeudado y motivo/destino de la deuda, por cada acreedor', 'Indique una cantidad de deuda por cada acreedor, sin ambigüedad: el deudor tiene la carga de aportar la información necesaria para que el juez verifique el cumplimiento de los requisitos de buena fe.', 1],
      ],
    },
    {
      nombre: 'Bienes y patrimonio',
      items: [
        ['campo', '¿Dispone de vivienda en propiedad?', null, 1],
        ['campo', '¿Ha vendido, donado o enajenado una vivienda en propiedad en los últimos 2 años?', null, 1],
        ['documento', 'Nota de localización del Registro de Bienes Inmuebles', 'https://sede.registradores.org/site/invitado/propiedad/busqueda?nr=true#noback', 1],
        ['campo', '¿Dispone de vehículo en propiedad?', null, 1],
        ['documento', 'Informe de vehículos a su nombre (DGT)', "https://sede.dgt.gob.es/es/vehiculos/informacion-de-vehiculos/informe-de-un-vehiculo/ — Elegir 'Informe detallado' y luego 'Informe vehículos a mi nombre'.", 1],
        ['campo', 'Otros bienes o activos (identifique y especifique su valor de mercado)', 'Por ejemplo, % de una propiedad, terrenos u otros vehículos.', 0],
      ],
    },
    {
      nombre: 'Gastos',
      items: [
        ['campo', 'Gastos fijos mensuales detallados', 'Sea concreto, es imprescindible para el plan de pagos. Ejemplos: alimentación, luz, agua, gas, telefonía, internet, alquiler/hipoteca, gasolina, transporte, seguros, educación, mascotas, gastos extraordinarios, etc.', 1],
      ],
    },
  ];
}

function insertarBloquesChecklist(bloques) {
  const insBloque = db.prepare('INSERT INTO bloques (nombre, orden) VALUES (?, ?)');
  const insItem = db.prepare(
    'INSERT INTO items (bloque_id, tipo, etiqueta, ayuda, obligatorio, orden) VALUES (?, ?, ?, ?, ?, ?)'
  );

  bloques.forEach((bloque, bIdx) => {
    insBloque.run(bloque.nombre, bIdx);
    const bloqueId = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
    bloque.items.forEach((item, iIdx) => {
      const [tipo, etiqueta, ayuda, obligatorio] = item;
      insItem.run(bloqueId, tipo, etiqueta, ayuda, obligatorio, iIdx);
    });
  });
}

function seedChecklistSiVacio() {
  const { count } = db.prepare('SELECT COUNT(*) AS count FROM bloques').get();
  if (count > 0) return;
  insertarBloquesChecklist(bloquesChecklistDefinitivo());
}
seedChecklistSiVacio();

// Restablece TODO el checklist documental (bloques + items) a la version
// "definitiva". ¡Ojo!: borra los bloques/items actuales, lo que arrastra en
// cascada (ON DELETE CASCADE) las respuestas que los clientes hubieran dado
// ya a esas preguntas concretas. Se usa desde un boton explicito en el panel
// de Configuracion, con doble confirmacion en el navegador.
function resetChecklistABloquesDefinitivos() {
  db.exec('DELETE FROM bloques'); // cascada -> items -> respuestas
  insertarBloquesChecklist(bloquesChecklistDefinitivo());
  return getChecklist();
}

// ---------- Helpers ----------
function nowIso() {
  return new Date().toISOString();
}

function generarToken() {
  return crypto.randomBytes(24).toString('base64url');
}

function registrarAuditoria(expedienteId, actor, accion, detalle) {
  db.prepare(
    'INSERT INTO auditoria (expediente_id, actor, accion, detalle, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(expedienteId, actor, accion, detalle ?? null, nowIso());
}

// ---------- Checklist / configuracion ----------
function getChecklist() {
  const bloques = db.prepare('SELECT * FROM bloques ORDER BY orden, id').all();
  const items = db.prepare('SELECT * FROM items ORDER BY orden, id').all();
  return bloques.map((b) => ({
    ...b,
    items: items.filter((i) => i.bloque_id === b.id),
  }));
}

function crearBloque({ nombre, orden }) {
  db.prepare('INSERT INTO bloques (nombre, orden) VALUES (?, ?)').run(
    nombre,
    orden ?? 0
  );
  return Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
}

function actualizarBloque(id, { nombre, orden }) {
  db.prepare('UPDATE bloques SET nombre = ?, orden = ? WHERE id = ?').run(
    nombre,
    orden ?? 0,
    id
  );
}

function eliminarBloque(id) {
  db.prepare('DELETE FROM bloques WHERE id = ?').run(id);
}

function crearItem({ bloque_id, tipo, etiqueta, ayuda, obligatorio, orden }) {
  db.prepare(
    'INSERT INTO items (bloque_id, tipo, etiqueta, ayuda, obligatorio, orden) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(bloque_id, tipo, etiqueta, ayuda ?? null, obligatorio ? 1 : 0, orden ?? 0);
  return Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
}

function actualizarItem(id, { tipo, etiqueta, ayuda, obligatorio, orden }) {
  db.prepare(
    'UPDATE items SET tipo = ?, etiqueta = ?, ayuda = ?, obligatorio = ?, orden = ? WHERE id = ?'
  ).run(tipo, etiqueta, ayuda ?? null, obligatorio ? 1 : 0, orden ?? 0, id);
}

function eliminarItem(id) {
  db.prepare('DELETE FROM items WHERE id = ?').run(id);
}

// ---------- Expedientes ----------
function crearExpediente({ nombre, email, telefono, abogado, dni, domicilio, deuda_total, codigo }) {
  const token = generarToken();
  const ts = nowIso();
  db.prepare(
    `INSERT INTO expedientes (nombre, email, telefono, abogado, token, estado, created_at, last_activity_at, dni, domicilio, deuda_total)
     VALUES (?, ?, ?, ?, ?, 'en_progreso', ?, ?, ?, ?, ?)`
  ).run(
    nombre,
    email,
    telefono ?? null,
    abogado ?? null,
    token,
    ts,
    ts,
    dni ?? null,
    domicilio ?? null,
    deuda_total ?? null
  );
  const id = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
  if (codigo) db.prepare('UPDATE expedientes SET codigo = ? WHERE id = ?').run(String(codigo).trim().toUpperCase(), id);
  registrarAuditoria(id, 'sistema', 'expediente_creado', `Alta de expediente para ${email}`);
  return getExpedientePorId(id);
}

function crearExpedienteEquipo(datos, { razonSocial, tipoPrevisto, comentario, actor, ofertaAceptada }) {
  db.exec('SAVEPOINT alta_equipo');
  try {
    const exp = crearExpediente(datos);
    db.prepare('UPDATE expedientes SET razon_social = ?, tipo_previsto = ? WHERE id = ?').run(razonSocial || null, tipoPrevisto || null, exp.id);
    if (comentario) crearComentario(exp.id, actor, comentario);
    if (ofertaAceptada) {
      const {fuente,referencia}=ofertaAceptada;
      const r=db.prepare(`UPDATE ofertas_previas SET expediente_id=?, aceptada_manual_at=?, aceptada_manual_por=?
        WHERE fuente=? AND referencia=? AND expediente_id IS NULL AND aceptada_manual_at IS NULL`).run(exp.id,nowIso(),actor,fuente,referencia);
      if(r.changes!==1){const e=new Error('La oferta no está verificada o ya está vinculada. No se ha dado de alta al cliente.');e.code='OFERTA_ALTA_NO_DISPONIBLE';throw e;}
      registrarAuditoria(exp.id,actor,'oferta_previa_aceptada',`${fuente}:${referencia}`);
    }
    const resultado = getExpedientePorId(exp.id);
    db.exec('RELEASE alta_equipo');
    return resultado;
  } catch (err) {
    db.exec('ROLLBACK TO alta_equipo');
    db.exec('RELEASE alta_equipo');
    throw err;
  }
}

function actualizarDatosCliente(id, { dni, domicilio, deuda_total }, actor = 'abogado') {
  db.prepare('UPDATE expedientes SET dni = ?, domicilio = ?, deuda_total = ? WHERE id = ?').run(
    dni ?? null,
    domicilio ?? null,
    deuda_total ?? null,
    id
  );
  registrarAuditoria(id, actor, 'datos_cliente_actualizados', null);
  return getExpedientePorId(id);
}

function getExpedientePorId(id) {
  return db.prepare('SELECT * FROM expedientes WHERE id = ?').get(id);
}

function getExpedientePorToken(token) {
  return db.prepare('SELECT * FROM expedientes WHERE token = ?').get(token);
}

function listarExpedientes() {
  return db.prepare('SELECT * FROM expedientes ORDER BY created_at DESC').all();
}

function actualizarEstadoExpediente(id, estado) {
  db.prepare('UPDATE expedientes SET estado = ? WHERE id = ?').run(estado, id);
}

function tocarActividad(id) {
  db.prepare('UPDATE expedientes SET last_activity_at = ? WHERE id = ?').run(nowIso(), id);
}

function actualizarFase(id, fase) {
  if (!FASES.some((f) => f.value === fase)) throw new Error('Fase desconocida');
  db.prepare('UPDATE expedientes SET fase = ? WHERE id = ?').run(fase, id);
}

function cambiarFaseConAuditoria(id, fase, actor, esperada) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const exp = getExpedientePorId(id);
    let resultado = 'no_encontrado';
    if (exp) {
      const actual = etapaExpediente(exp);
      if (esperada && (esperada.etapa !== actual.value || esperada.revision !== actual.revision)) resultado = 'desactualizado';
      else {
        actualizarFase(id, fase);
        registrarAuditoria(id, actor, 'fase_cambiada', fase);
        resultado = { seguimiento: seguimientoExpediente({ ...exp, fase }) };
      }
    }
    db.exec('COMMIT');
    return resultado;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// ---------- Comentarios internos (solo visibles para el equipo, nunca para el cliente) ----------
function crearComentario(expedienteId, autor, texto) {
  const ts = nowIso();
  db.prepare(
    'INSERT INTO comentarios (expediente_id, autor, texto, created_at) VALUES (?, ?, ?, ?)'
  ).run(expedienteId, autor, texto, ts);
  registrarAuditoria(expedienteId, autor || 'abogado', 'comentario_anadido', texto.slice(0, 200));
}

function crearMensajeDocumental(expedienteId, texto) {
  const created_at = new Date().toISOString();
  const { lastInsertRowid } = db.prepare('INSERT INTO documental_mensajes (expediente_id, texto, created_at) VALUES (?, ?, ?)').run(expedienteId, texto, created_at);
  return { id: Number(lastInsertRowid), texto, created_at };
}

function listarMensajesDocumental(expedienteId) {
  return db.prepare(`SELECT id, texto, created_at FROM documental_mensajes
    WHERE expediente_id = ? ORDER BY id DESC LIMIT 100`).all(expedienteId);
}

function contarMensajesDocumental() {
  return new Map(db.prepare('SELECT expediente_id, count(*) AS total FROM documental_mensajes GROUP BY expediente_id').all().map(r => [r.expediente_id, r.total]));
}

function listarComentarios(expedienteId) {
  return db
    .prepare('SELECT * FROM comentarios WHERE expediente_id = ? ORDER BY created_at DESC')
    .all(expedienteId);
}

// ---------- Propuestas de honorarios (aceptación simple, sin firma electrónica formal) ----------
function crearPropuesta(expedienteId, texto, tipo, actor = 'abogado') {
  const token = generarToken();
  const ts = nowIso();
  db.prepare(
    `INSERT INTO propuestas (expediente_id, texto, token, estado, creada_at, enviada_at, tipo, estado_envio) VALUES (?, ?, ?, 'enviada', ?, ?, ?, 'legado')`
  ).run(expedienteId, texto, token, ts, ts, tipo || null);
  const id = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
  registrarAuditoria(expedienteId, actor, 'propuesta_enviada', null);
  return getPropuestaPorId(id);
}

function getPropuestaPorId(id) {
  return db.prepare('SELECT * FROM propuestas WHERE id = ?').get(id);
}

function getPropuestaPorToken(token) {
  return db.prepare('SELECT * FROM propuestas WHERE token = ?').get(token);
}

function listarPropuestasPorExpediente(expedienteId) {
  return db
    .prepare('SELECT * FROM propuestas WHERE expediente_id = ? ORDER BY creada_at DESC, id DESC')
    .all(expedienteId);
}

function aceptarPropuesta(token, { nombre, ip }) {
  const propuesta = getPropuestaPorToken(token);
  if (!propuesta) return null;
  if (propuesta.estado === 'aceptada') return propuesta; // ya aceptada, idempotente
  const ts = nowIso();
  db.prepare(
    `UPDATE propuestas SET estado = 'aceptada', aceptada_at = ?, aceptada_nombre = ?, aceptada_ip = ? WHERE id = ?`
  ).run(ts, nombre, ip ?? null, propuesta.id);
  registrarAuditoria(propuesta.expediente_id, 'cliente', 'propuesta_aceptada', `Firmado por: ${nombre}`);
  return getPropuestaPorId(propuesta.id);
}

// ---------- Impagados (recobro de honorarios) ----------
function crearImpago(expedienteId, { importe, concepto, fecha_impago }, actor = 'abogado') {
  const ts = nowIso();
  db.prepare(
    `INSERT INTO impagos (expediente_id, importe, concepto, fecha_impago, estado, nivel_aviso, created_at)
     VALUES (?, ?, ?, ?, 'pendiente', 0, ?)`
  ).run(expedienteId, importe, concepto ?? null, fecha_impago || ts, ts);
  const id = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
  registrarAuditoria(expedienteId, actor, 'impago_registrado', `Importe: ${importe} €`);
  return getImpagoPorId(id);
}

function getImpagoPorId(id) {
  return db.prepare('SELECT * FROM impagos WHERE id = ?').get(id);
}

function listarImpagosPorExpediente(expedienteId) {
  return db
    .prepare('SELECT * FROM impagos WHERE expediente_id = ? ORDER BY created_at DESC')
    .all(expedienteId);
}

// Lista todos los impagos con datos basicos del expediente, para la seccion
// "Impagados" del menu (mas recientes / pendientes primero).
function listarImpagos() {
  return db
    .prepare(
      `SELECT impagos.*, expedientes.nombre AS cliente_nombre, expedientes.email AS cliente_email
       FROM impagos
       JOIN expedientes ON expedientes.id = impagos.expediente_id
       ORDER BY (impagos.estado = 'pendiente') DESC, impagos.fecha_impago ASC`
    )
    .all();
}

function marcarImpagoPagado(id, actor = 'abogado') {
  const ts = nowIso();
  db.prepare(`UPDATE impagos SET estado = 'pagado', pagado_at = ? WHERE id = ?`).run(ts, id);
  const impago = getImpagoPorId(id);
  if (impago) registrarAuditoria(impago.expediente_id, actor, 'impago_pagado', `Importe: ${impago.importe} €`);
  return impago;
}

function actualizarAvisoImpago(id, nivel) {
  db.prepare('UPDATE impagos SET nivel_aviso = ?, ultimo_aviso_at = ? WHERE id = ?').run(nivel, nowIso(), id);
}

// ---------- Respuestas (progreso del expediente) ----------
function getRespuestasPorExpediente(expedienteId) {
  return db
    .prepare('SELECT * FROM respuestas WHERE expediente_id = ?')
    .all(expedienteId);
}

function upsertRespuesta(expedienteId, itemId, campos) {
  const existente = db
    .prepare('SELECT * FROM respuestas WHERE expediente_id = ? AND item_id = ?')
    .get(expedienteId, itemId);

  const base = {
    estado: campos.estado,
    valor_texto: campos.valor_texto ?? null,
    archivo_nombre: campos.archivo_nombre ?? null,
    archivo_path: campos.archivo_path ?? null,
    motivo_rechazo: campos.motivo_rechazo ?? null,
    updated_at: nowIso(),
  };

  if (existente) {
    db.prepare(
      `UPDATE respuestas SET estado=?, valor_texto=?, archivo_nombre=?, archivo_path=?, motivo_rechazo=?, updated_at=?
       WHERE id = ?`
    ).run(
      base.estado,
      base.valor_texto,
      base.archivo_nombre,
      base.archivo_path,
      base.motivo_rechazo,
      base.updated_at,
      existente.id
    );
    // Cualquier cambio (nuevo documento, nuevo texto o rechazo) anula la
    // validacion anterior: hay que volver a revisarlo.
    db.prepare('UPDATE respuestas SET validado_at = NULL, validado_por = NULL WHERE id = ?').run(existente.id);
  } else {
    db.prepare(
      `INSERT INTO respuestas (expediente_id, item_id, estado, valor_texto, archivo_nombre, archivo_path, motivo_rechazo, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      expedienteId,
      itemId,
      base.estado,
      base.valor_texto,
      base.archivo_nombre,
      base.archivo_path,
      base.motivo_rechazo,
      base.updated_at
    );
  }
  tocarActividad(expedienteId);
}

// ---------- Calculo de progreso ----------
// Solo los items marcados como "obligatorio" cuentan para el % (los
// opcionales se muestran pero no bloquean el 100%). Un item se considera
// completado cuando su respuesta esta en estado "aportado".
function calcularProgreso(expedienteId) {
  const checklist = getChecklist();
  const respuestas = getRespuestasPorExpediente(expedienteId);
  const respuestaPorItem = new Map(respuestas.map((r) => [r.item_id, r]));

  let totalObligatorios = 0;
  let completadosObligatorios = 0;
  let validadosObligatorios = 0;

  const bloques = checklist.map((bloque) => {
    let bloqueTotal = 0;
    let bloqueCompletados = 0;

    const items = bloque.items.map((item) => {
      const respuesta = respuestaPorItem.get(item.id) || null;
      const estado = respuesta ? respuesta.estado : 'pendiente';

      if (item.obligatorio) {
        bloqueTotal += 1;
        totalObligatorios += 1;
        if (estado === 'aportado') {
          bloqueCompletados += 1;
          completadosObligatorios += 1;
          if (respuesta.validado_at) validadosObligatorios += 1;
        }
      }

      return { ...item, respuesta: respuesta && {
        estado: respuesta.estado,
        valor_texto: respuesta.valor_texto,
        archivo_nombre: respuesta.archivo_nombre,
        motivo_rechazo: respuesta.motivo_rechazo,
        updated_at: respuesta.updated_at,
        validado_at: respuesta.estado === 'aportado' ? respuesta.validado_at || null : null,
      } };
    });

    const porcentaje = bloqueTotal === 0 ? 100 : Math.round((bloqueCompletados / bloqueTotal) * 100);
    return { ...bloque, items, porcentaje, completados: bloqueCompletados, total: bloqueTotal };
  });

  const porcentajeTotal =
    totalObligatorios === 0 ? 100 : Math.round((completadosObligatorios / totalObligatorios) * 100);

  const porcentajeValidado =
    totalObligatorios === 0 ? 100 : Math.round((validadosObligatorios / totalObligatorios) * 100);

  return { bloques, porcentajeTotal, porcentajeValidado, totalObligatorios, completadosObligatorios, validadosObligatorios };
}

// ---------- Validacion de respuestas por el equipo ----------
function validarRespuesta(expedienteId, itemId, actor) {
  const r = db
    .prepare('SELECT * FROM respuestas WHERE expediente_id = ? AND item_id = ?')
    .get(expedienteId, itemId);
  if (!r || r.estado !== 'aportado') return false;
  db.prepare('UPDATE respuestas SET validado_at = ?, validado_por = ? WHERE id = ?').run(nowIso(), actor, r.id);
  registrarAuditoria(expedienteId, actor, 'item_validado', `item ${itemId}`);
  return true;
}

function quitarValidacion(expedienteId, itemId, actor) {
  db.prepare('UPDATE respuestas SET validado_at = NULL, validado_por = NULL WHERE expediente_id = ? AND item_id = ?')
    .run(expedienteId, itemId);
  registrarAuditoria(expedienteId, actor, 'item_validacion_retirada', `item ${itemId}`);
}

function actualizarCodigoExpediente(id, codigo, actor) {
  const c = codigo ? String(codigo).trim().toUpperCase() : null;
  db.prepare('UPDATE expedientes SET codigo = ? WHERE id = ?').run(c, id);
  registrarAuditoria(id, actor, 'codigo_actualizado', c);
}

// ---------- Empleados (cuentas individuales con rol) ----------
// Varios roles: el principal sigue en "rol" (CHECK original, compatible con
// versiones anteriores); el resto va en roles_extra, separado por comas.
// Las cuentas existentes quedan con roles_extra = '' (mismo rol y permisos).
try {
  db.exec("ALTER TABLE empleados ADD COLUMN roles_extra TEXT NOT NULL DEFAULT ''");
} catch (err) {}
const CAMPOS_EMPLEADO = 'id, email, nombre, rol, roles_extra, activo, debe_cambiar, created_at, created_by, last_login_at';

function contarEmpleados() {
  return Number(db.prepare('SELECT COUNT(*) AS n FROM empleados').get().n);
}
function listarEmpleados() {
  return db.prepare(`SELECT ${CAMPOS_EMPLEADO} FROM empleados ORDER BY activo DESC, nombre`).all();
}
function getEmpleadoPorId(id) {
  return db.prepare(`SELECT ${CAMPOS_EMPLEADO} FROM empleados WHERE id = ?`).get(id);
}
function getEmpleadoConHashPorEmail(email) {
  return db.prepare('SELECT * FROM empleados WHERE email = ?').get(String(email || '').trim());
}
function getHashEmpleado(id) {
  const r = db.prepare('SELECT pass_hash FROM empleados WHERE id = ?').get(id);
  return r ? r.pass_hash : null;
}
function crearEmpleado({ email, nombre, rol, roles_extra = '', pass_hash, debe_cambiar = 1 }, actor) {
  db.prepare(
    'INSERT INTO empleados (email, nombre, rol, roles_extra, pass_hash, activo, debe_cambiar, created_at, created_by) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)'
  ).run(String(email).trim(), String(nombre).trim(), rol, String(roles_extra || ''), pass_hash, debe_cambiar ? 1 : 0, nowIso(), actor || null);
  const id = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
  registrarAuditoria(0, actor || 'sistema', 'empleado_creado', `${email} (${[rol, roles_extra].filter(Boolean).join(',')})`);
  return getEmpleadoPorId(id);
}
function actualizarEmpleado(id, { nombre, rol, roles_extra, activo }, actor) {
  const e = getEmpleadoPorId(id);
  if (!e) return null;
  db.prepare('UPDATE empleados SET nombre = ?, rol = ?, roles_extra = ?, activo = ? WHERE id = ?').run(
    nombre != null ? String(nombre).trim() : e.nombre,
    rol != null ? rol : e.rol,
    roles_extra != null ? String(roles_extra) : e.roles_extra,
    activo != null ? (activo ? 1 : 0) : e.activo,
    id
  );
  if (activo === false || activo === 0) {
    cerrarSesionesEmpleado(id);
    db.prepare('DELETE FROM restablecimientos_empleado WHERE empleado_id = ?').run(id);
  }
  registrarAuditoria(0, actor, 'empleado_actualizado', `${e.email}: ${JSON.stringify({ nombre, rol, roles_extra, activo })}`);
  return getEmpleadoPorId(id);
}
function cambiarPasswordEmpleado(id, pass_hash, { debe_cambiar = 0 } = {}, actor) {
  db.prepare('DELETE FROM restablecimientos_empleado WHERE empleado_id = ?').run(id);
  db.prepare('UPDATE empleados SET pass_hash = ?, debe_cambiar = ? WHERE id = ?').run(pass_hash, debe_cambiar ? 1 : 0, id);
  const e = getEmpleadoPorId(id);
  registrarAuditoria(0, actor || (e && e.email) || 'sistema', debe_cambiar ? 'password_restablecida' : 'password_cambiada', e && e.email);
}
function contarAdminsActivos() {
  return Number(db.prepare("SELECT COUNT(*) AS n FROM empleados WHERE rol = 'admin' AND activo = 1").get().n);
}
function contarSuperadminsActivos() {
  return Number(db.prepare("SELECT COUNT(*) AS n FROM empleados WHERE activo = 1 AND (',' || roles_extra || ',') LIKE '%,superadmin,%'").get().n);
}
// Arranque: si no hay ningún Súper administrador activo, se lo da a la cuenta
// admin YA EXISTENTE con ese email (no crea cuentas ni toca a nadie más).
function asegurarSuperadmin(email) {
  if (!email || contarSuperadminsActivos() > 0) return null;
  const e = db.prepare("SELECT id, email, roles_extra FROM empleados WHERE email = ? AND activo = 1 AND rol = 'admin'").get(String(email).trim());
  if (!e) return null;
  const extra = String(e.roles_extra || '').split(',').filter(Boolean);
  extra.push('superadmin');
  db.prepare('UPDATE empleados SET roles_extra = ? WHERE id = ?').run(extra.join(','), e.id);
  registrarAuditoria(0, 'sistema', 'superadmin_asignado', e.email);
  return e.email;
}

// Un enlace vigente por cuenta. Repetir la petición no invalida un enlace
// entregado ni vuelve a enviar correo hasta que caduque.
function crearRestablecimientoEmpleado(id, tokenHash, minutos) {
  const ahora = new Date();
  return db.prepare(`
    INSERT INTO restablecimientos_empleado (empleado_id, token_hash, expires_at) VALUES (?, ?, ?)
    ON CONFLICT(empleado_id) DO UPDATE SET token_hash = excluded.token_hash, expires_at = excluded.expires_at
    WHERE restablecimientos_empleado.expires_at <= ?
  `).run(id, tokenHash, new Date(ahora.getTime() + minutos * 60000).toISOString(), ahora.toISOString()).changes === 1;
}
function descartarRestablecimientoEmpleado(tokenHash) {
  db.prepare('DELETE FROM restablecimientos_empleado WHERE token_hash = ?').run(tokenHash);
}
function empleadoParaRestablecimiento(tokenHash) {
  return db.prepare(`
    SELECT e.id, e.email FROM restablecimientos_empleado r
    JOIN empleados e ON e.id = r.empleado_id
    WHERE r.token_hash = ? AND r.expires_at > ? AND e.activo = 1
  `).get(tokenHash, nowIso());
}
function completarRestablecimientoEmpleado(tokenHash, passHash) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const e = empleadoParaRestablecimiento(tokenHash);
    if (e) {
      cambiarPasswordEmpleado(e.id, passHash, { debe_cambiar: 0 }, e.email);
      cerrarSesionesEmpleado(e.id);
    }
    db.exec('COMMIT');
    return !!e;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// ---------- Sesiones de empleado ----------
function crearSesionEmpleado(empleadoId, tokenHash, horas, { ip, ua } = {}) {
  const ahora = new Date();
  const exp = new Date(ahora.getTime() + horas * 3600 * 1000);
  db.prepare(
    'INSERT INTO sesiones_empleado (token_hash, empleado_id, created_at, expires_at, ip, ua) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(tokenHash, empleadoId, ahora.toISOString(), exp.toISOString(), ip || null, (ua || '').slice(0, 300));
  db.prepare('UPDATE empleados SET last_login_at = ? WHERE id = ?').run(ahora.toISOString(), empleadoId);
}
function getSesionEmpleado(tokenHash) {
  const s = db
    .prepare(
      `SELECT s.id AS sesion_id, s.expires_at, e.id, e.email, e.nombre, e.rol, e.roles_extra, e.activo, e.debe_cambiar
       FROM sesiones_empleado s JOIN empleados e ON e.id = s.empleado_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash);
  if (!s) return null;
  if (s.expires_at < nowIso() || !s.activo) {
    db.prepare('DELETE FROM sesiones_empleado WHERE id = ?').run(s.sesion_id);
    return null;
  }
  return s;
}
function cerrarSesionEmpleado(tokenHash) {
  db.prepare('DELETE FROM sesiones_empleado WHERE token_hash = ?').run(tokenHash);
}
function cerrarSesionesEmpleado(empleadoId, excepto) {
  if (excepto) db.prepare('DELETE FROM sesiones_empleado WHERE empleado_id = ? AND token_hash <> ?').run(empleadoId, excepto);
  else db.prepare('DELETE FROM sesiones_empleado WHERE empleado_id = ?').run(empleadoId);
}

// ---------- Acceso de clientes al portal ----------
function expedientesPorEmail(email) {
  return db
    .prepare('SELECT * FROM expedientes WHERE lower(email) = lower(?) ORDER BY created_at DESC')
    .all(String(email || '').trim());
}
function crearAccesoCliente(email, tokenHash, minutos, ip) {
  const ahora = new Date();
  db.prepare('INSERT INTO accesos_cliente (token_hash, email, created_at, expires_at, ip) VALUES (?, ?, ?, ?, ?)').run(
    tokenHash, String(email).trim(), ahora.toISOString(), new Date(ahora.getTime() + minutos * 60000).toISOString(), ip || null
  );
}
// Consume un enlace de acceso (un solo uso). Devuelve el email o null.
function consumirAccesoCliente(tokenHash) {
  const a = db.prepare('SELECT * FROM accesos_cliente WHERE token_hash = ?').get(tokenHash);
  if (!a || a.used_at || a.expires_at < nowIso()) return null;
  db.prepare('UPDATE accesos_cliente SET used_at = ? WHERE id = ?').run(nowIso(), a.id);
  return a.email;
}
function crearInvitacionPortalAlta(expediente, tokenHash, horas) {
  db.prepare(`INSERT INTO invitaciones_portal_alta (token_hash, expediente_id, email, expires_at)
    VALUES (?, ?, ?, ?)`).run(tokenHash, expediente.id, expediente.email.trim(), new Date(Date.now() + horas * 3600000).toISOString());
}
function consumirInvitacionPortalAlta(tokenHash) {
  return db.prepare(`DELETE FROM invitaciones_portal_alta AS i
    WHERE i.token_hash = ? AND i.expires_at > ? AND EXISTS (
      SELECT 1 FROM expedientes AS e WHERE e.id = i.expediente_id AND trim(e.email) = i.email COLLATE NOCASE
    ) RETURNING expediente_id`).get(tokenHash, nowIso()) || null;
}
function crearSesionCliente(tokenHash, { email, expedienteId, horas, ip }) {
  const ahora = new Date();
  db.prepare(
    'INSERT INTO sesiones_cliente (token_hash, email, expediente_id, created_at, expires_at, ip) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(tokenHash, email || null, expedienteId || null, ahora.toISOString(), new Date(ahora.getTime() + horas * 3600000).toISOString(), ip || null);
}
function getSesionCliente(tokenHash) {
  const s = db.prepare('SELECT * FROM sesiones_cliente WHERE token_hash = ?').get(tokenHash);
  if (!s) return null;
  if (s.expires_at < nowIso()) {
    db.prepare('DELETE FROM sesiones_cliente WHERE id = ?').run(s.id);
    return null;
  }
  return s;
}
function cerrarSesionCliente(tokenHash) {
  db.prepare('DELETE FROM sesiones_cliente WHERE token_hash = ?').run(tokenHash);
}
// Expedientes que puede ver una sesion de cliente: los de su email, o el
// unico expediente al que entro con su enlace personal.
function expedientesDeSesionCliente(s) {
  if (s.expediente_id) {
    const e = getExpedientePorId(s.expediente_id);
    return e ? [e] : [];
  }
  return s.email ? expedientesPorEmail(s.email) : [];
}
function limpiarCaducados() {
  const ahora = nowIso();
  db.prepare('DELETE FROM sesiones_empleado WHERE expires_at < ?').run(ahora);
  db.prepare('DELETE FROM restablecimientos_empleado WHERE expires_at <= ?').run(ahora);
  db.prepare('DELETE FROM sesiones_cliente WHERE expires_at < ?').run(ahora);
  db.prepare('DELETE FROM invitaciones_portal_alta WHERE expires_at <= ?').run(ahora);
  db.prepare('DELETE FROM accesos_cliente WHERE expires_at < ?').run(new Date(Date.now() - 7 * 86400000).toISOString());
}

// ---------- Sincronizacion desde el panel de cobros (claude.ai) ----------
// El panel envia un resumen por cliente (fase, pagado, pendiente, proximos
// pasos). Aqui solo se inserta o actualiza: nunca se borra nada.
function guardarResumenPanel(filas, origen) {
  let creados = 0;
  let actualizados = 0;
  const ts = nowIso();
  const get = db.prepare('SELECT codigo FROM panel_resumen WHERE codigo = ?');
  const ins = db.prepare('INSERT INTO panel_resumen (codigo, email, nombre, datos_json, actualizado_at) VALUES (?, ?, ?, ?, ?)');
  const upd = db.prepare('UPDATE panel_resumen SET email = ?, nombre = ?, datos_json = ?, actualizado_at = ? WHERE codigo = ?');
  db.exec('BEGIN');
  try {
    for (const f of filas) {
      const codigo = String(f.codigo || '').trim().toUpperCase();
      if (!codigo) continue;
      const email = f.email ? String(f.email).trim() : null;
      const nombre = f.nombre ? String(f.nombre).trim() : null;
      const datos = JSON.stringify(f);
      if (get.get(codigo)) {
        upd.run(email, nombre, datos, ts, codigo);
        actualizados += 1;
      } else {
        ins.run(codigo, email, nombre, datos, ts);
        creados += 1;
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  db.prepare('INSERT INTO sync_log (origen, recibidos, creados, actualizados, created_at) VALUES (?, ?, ?, ?, ?)').run(
    origen || null, filas.length, creados, actualizados, ts
  );
  return { recibidos: filas.length, creados, actualizados, at: ts };
}
function ultimaSincronizacion() {
  return db.prepare('SELECT * FROM sync_log ORDER BY id DESC LIMIT 1').get() || null;
}
function getResumenPanelDeExpediente(exp) {
  let r = null;
  if (exp.codigo) r = db.prepare('SELECT * FROM panel_resumen WHERE codigo = ?').get(String(exp.codigo).toUpperCase());
  if (!r && exp.email) {
    const porEmail = db.prepare('SELECT * FROM panel_resumen WHERE lower(email) = lower(?)').all(exp.email);
    if (porEmail.length === 1) r = porEmail[0]; // solo si no hay ambiguedad
  }
  if (!r) return null;
  try {
    return { ...JSON.parse(r.datos_json), codigo: r.codigo, actualizado_at: r.actualizado_at };
  } catch {
    return null;
  }
}

// ---------- Perfil privado del cliente ----------
const PASOS_POR_FASE = {
  documental: 'En esta etapa se reúne y revisa la documentación del expediente.',
  redaccion_demanda: 'El expediente está en redacción de demanda. Esta etapa no indica que la demanda esté presentada.',
  demanda_presentada: 'La demanda está presentada. Ahora hay que esperar a que el juzgado la admita a trámite.',
  proceso_en_marcha: 'El procedimiento consta como en marcha en el juzgado.',
  nombramiento_ac: 'El juzgado ha nombrado administración concursal. Puede que necesitemos información adicional.',
  solicitud_epi: 'Se ha solicitado la exoneración del pasivo insatisfecho (EPI). Estamos a la espera de la resolución.',
  concesion_exoneracion: 'Consta concedida la exoneración.',
  denegacion: 'La resolución de exoneración consta como denegada.',
};

function perfilCliente(exp, { soloCodigoPanel = false } = {}) {
  const progreso = calcularProgreso(exp.id);
  const pendientes = [];
  const enRevision = [];
  const validados = [];
  const aCorregir = [];
  for (const b of progreso.bloques) {
    for (const it of b.items) {
      const r = it.respuesta;
      const base = { bloque: b.nombre, etiqueta: it.etiqueta, tipo: it.tipo, obligatorio: !!it.obligatorio };
      if (!r || r.estado === 'pendiente') {
        if (it.obligatorio) pendientes.push(base);
      } else if (r.estado === 'rechazado') {
        aCorregir.push({ ...base, motivo: r.motivo_rechazo || '' });
      } else if (r.validado_at) {
        validados.push({ ...base, fecha: r.validado_at });
      } else {
        enRevision.push({ ...base, fecha: r.updated_at });
      }
    }
  }
  const fase = FASES.find((f) => f.value === exp.fase) || FASES[0];
  // En el área privada no asociamos pagos o estado por solo correo. Una
  // misma dirección puede tener varios expedientes independientes.
  const panel = soloCodigoPanel ? resumenPropioPorCodigo(exp) : getResumenPanelDeExpediente(exp);
  const cambioLocal = soloCodigoPanel ? cambiosDeFase.get(exp.id) : null;
  // Mantener el criterio previo de compatibilidad de los próximos pasos ya publicados.
  // No reutilizar ese texto como etiqueta pública ni vincularlo al tablero.
  const etiquetaAnterior = cambioLocal ? fase.label : panel?.fase || fase.label;
  const faseConSeguimiento = etapaExpediente(exp, { panel: soloCodigoPanel ? panel : resumenPropioPorCodigo(exp), cambio: soloCodigoPanel ? cambioLocal : cambiosDeFase.get(exp.id), progreso });
  const faseVisible = { value: faseConSeguimiento.value, label: faseConSeguimiento.label, actualizado: faseConSeguimiento.actualizado };
  const faseSincronizadaDistinta = panel?.fase && panel.fase !== etiquetaAnterior;
  const pasos = [];
  if (aCorregir.length) pasos.push(aCorregir.length === 1 ? 'Corrige el documento que te hemos devuelto.' : `Corrige los ${aCorregir.length} documentos que te hemos devuelto.`);
  if (pendientes.length) pasos.push(pendientes.length === 1 ? 'Aporta el documento obligatorio pendiente.' : `Aporta los ${pendientes.length} documentos obligatorios pendientes.`);
  if (enRevision.length) pasos.push(enRevision.length === 1 ? 'El equipo está revisando un documento que ya has subido.' : `El equipo está revisando ${enRevision.length} documentos que ya has subido.`);
  if (panel && !faseSincronizadaDistinta && Array.isArray(panel.proximos_pasos)) panel.proximos_pasos.forEach((p) => pasos.push(String(p)));
  if (etiquetaAnterior === fase.label && (fase.value !== 'redaccion_demanda' || cambioLocal || !soloCodigoPanel)) pasos.push(PASOS_POR_FASE[fase.value]);
  return {
    expediente: { id: exp.id, codigo: exp.codigo || (panel && panel.codigo) || null, nombre: exp.nombre, alta: exp.created_at },
    fase: faseVisible,
    documentacion: {
      porcentajeAportado: progreso.porcentajeTotal,
      porcentajeValidado: progreso.porcentajeValidado,
      totalObligatorios: progreso.totalObligatorios,
      aportados: progreso.completadosObligatorios,
      validadosObligatorios: progreso.validadosObligatorios,
      pendientes,
      aCorregir,
      enRevision,
      validados,
    },
    pagos: panel
      ? {
          pagado: panel.pagado ?? null,
          pendiente: panel.debe ?? null,
          total: panel.total ?? null,
          cuotasPendientes: panel.cuotas_pendientes ?? null,
          proximaCuota: panel.proxima_cuota ?? null,
          actualizado: panel.actualizado_at,
        }
      : null,
    proximosPasos: pasos.filter(Boolean),
  };
}

module.exports = {
  db,
  nowIso,
  registrarAuditoria,
  getChecklist,
  resetChecklistABloquesDefinitivos,
  crearBloque,
  actualizarBloque,
  eliminarBloque,
  crearItem,
  actualizarItem,
  eliminarItem,
  crearExpediente,
  crearExpedienteEquipo,
  TIPOS_PREVISTOS,
  actualizarDatosCliente,
  getExpedientePorId,
  getExpedientePorToken,
  listarExpedientes,
  actualizarEstadoExpediente,
  tocarActividad,
  getRespuestasPorExpediente,
  upsertRespuesta,
  calcularProgreso,
  FASES,
  FASES_TABLERO,
  listarExpedientesAbogados,
  seguimientoExpediente,
  actualizarFase,
  cambiarFaseConAuditoria,
  crearComentario,
  listarComentarios,
  crearMensajeDocumental,
  listarMensajesDocumental,
  contarMensajesDocumental,
  crearPropuesta,
  getPropuestaPorId,
  getPropuestaPorToken,
  listarPropuestasPorExpediente,
  aceptarPropuesta,
  crearImpago,
  getImpagoPorId,
  listarImpagosPorExpediente,
  listarImpagos,
  marcarImpagoPagado,
  actualizarAvisoImpago,
  validarRespuesta,
  quitarValidacion,
  actualizarCodigoExpediente,
  contarEmpleados,
  listarEmpleados,
  getEmpleadoPorId,
  getEmpleadoConHashPorEmail,
  getHashEmpleado,
  crearEmpleado,
  actualizarEmpleado,
  cambiarPasswordEmpleado,
  crearRestablecimientoEmpleado,
  descartarRestablecimientoEmpleado,
  empleadoParaRestablecimiento,
  completarRestablecimientoEmpleado,
  contarAdminsActivos,
  contarSuperadminsActivos,
  asegurarSuperadmin,
  crearSesionEmpleado,
  getSesionEmpleado,
  cerrarSesionEmpleado,
  cerrarSesionesEmpleado,
  expedientesPorEmail,
  crearAccesoCliente,
  crearInvitacionPortalAlta,
  consumirInvitacionPortalAlta,
  consumirAccesoCliente,
  crearSesionCliente,
  getSesionCliente,
  cerrarSesionCliente,
  expedientesDeSesionCliente,
  limpiarCaducados,
  guardarResumenPanel,
  ultimaSincronizacion,
  getResumenPanelDeExpediente,
  perfilCliente,
};
