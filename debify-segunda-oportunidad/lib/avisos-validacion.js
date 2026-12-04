// lib/avisos-validacion.js
//
// Avisos al CLIENTE según el % de documentación VALIDADA por el equipo:
//
//  - Hitos 25 %, 50 %, 75 % y 90 %: un correo corto "Llevas un X %, te queda
//    un Y % para finalizar" con su enlace personal y la lista de lo que falta.
//    Un solo correo por hito y expediente. Si se cruzan varios hitos de golpe
//    se envía solo el más alto y los inferiores quedan marcados como enviados.
//  - 100 %: correo "Documentación completa" (gracias, el equipo ya la tiene y
//    qué viene después). Una sola vez por expediente. Al llegar al 100 % no se
//    envía además ningún correo de hito.
//
// Qué se ha enviado queda guardado en la tabla expedientes:
//   hitos_validacion_enviados  -> JSON, p. ej. [25,50]
//   completa_cliente_enviado_at -> fecha del correo de "completa"
// Si el % baja (un rechazo o un documento nuevo anulan una validación), no se
// borra nada: los hitos ya enviados no se vuelven a enviar.
//
// Se reserva el hito ANTES de enviar (para que dos validaciones casi
// simultáneas no manden dos correos). Si el envío falla, la reserva se
// deshace para reintentarlo en la siguiente comprobación (cada hora o en la
// siguiente validación).
//
// Usa el mismo mailer y el mismo remitente que el resto (lib/mailer.js).
// El recordatorio de 48 h (scripts/enviar-recordatorios.js) no cambia.

const db = require('../db');
const dropbox = require('./dropbox');
const mailer = require('./mailer'); // (se llama como mailer.enviarEmail para poder simularlo en las pruebas)

const HITOS = [25, 50, 75, 90];

function baseUrl() {
  return process.env.BASE_URL || 'http://localhost:3000';
}

function listaQueFalta(perfil) {
  const d = perfil.documentacion;
  const lineas = [];
  if (d.aCorregir.length) {
    lineas.push('A corregir (te lo hemos devuelto):');
    d.aCorregir.forEach((i) => lineas.push(`  - ${i.etiqueta}${i.motivo ? ` (motivo: ${i.motivo})` : ''}`));
  }
  if (d.pendientes.length) {
    lineas.push('Pendiente de aportar:');
    d.pendientes.forEach((i) => lineas.push(`  - ${i.etiqueta}`));
  }
  if (d.enRevision.length) {
    lineas.push('Ya lo has subido y lo estamos revisando (no tienes que hacer nada):');
    d.enRevision.forEach((i) => lineas.push(`  - ${i.etiqueta}`));
  }
  return lineas.join('\n');
}

function correoHito(exp, hito, pct, perfil) {
  const link = `${baseUrl()}/cliente/?token=${exp.token}`;
  const falta = Math.max(0, 100 - pct);
  return {
    to: exp.email,
    subject: `Debify — Llevas un ${pct}% de tu documentación validada`,
    body:
      `Hola ${exp.nombre},\n\n` +
      `¡Buen avance! Llevas un ${pct}% de tu documentación validada por nuestro equipo. ` +
      `Te queda un ${falta}% para finalizar.\n\n` +
      `Lo que falta:\n${listaQueFalta(perfil) || '  (nada pendiente por tu parte; lo estamos revisando)'}\n\n` +
      `Puedes seguir desde tu enlace personal:\n${link}\n\n` +
      `Un saludo,\nEquipo Debify`,
    hito,
  };
}

function correoCompleta(exp) {
  return {
    to: exp.email,
    subject: 'Debify — Documentación completa',
    body:
      `Hola ${exp.nombre},\n\n` +
      `¡Gracias! Tu documentación está completa: nuestro equipo ya la tiene toda revisada y validada.\n\n` +
      `¿Qué viene ahora? Tu abogada empieza a preparar y redactar la demanda con la información que nos has dado. ` +
      `Cuando esté presentada en el juzgado te avisaremos. Si necesitáramos algo más, te escribiríamos.\n\n` +
      `Puedes ver en qué punto está tu expediente en tu área privada:\n${baseUrl()}/portal/\n\n` +
      `Un saludo,\nEquipo Debify`,
  };
}

function leerHitos(exp) {
  try {
    const v = JSON.parse(exp.hitos_validacion_enviados || '[]');
    return Array.isArray(v) ? v.map(Number) : [];
  } catch {
    return [];
  }
}

function guardarHitos(id, hitos) {
  db.db.prepare('UPDATE expedientes SET hitos_validacion_enviados = ? WHERE id = ?').run(JSON.stringify(hitos), id);
}

// Decide (sin enviar nada) qué aviso toca. Exportada para las pruebas.
//   -> { tipo: 'completa' } | { tipo: 'hito', hito, marcar: [...] } | null
function decidirAviso(pct, enviados, completaEnviada, totalObligatorios) {
  if (!totalObligatorios) return null;
  if (pct >= 100) return completaEnviada ? null : { tipo: 'completa' };
  const nuevos = HITOS.filter((h) => pct >= h && !enviados.includes(h));
  if (!nuevos.length) return null;
  return { tipo: 'hito', hito: Math.max(...nuevos), marcar: nuevos };
}

// Comprueba un expediente y envía el aviso que toque (como mucho uno).
// Devuelve lo enviado o null.
async function comprobarAvisosValidacion(expedienteId) {
  const exp = db.getExpedientePorId(expedienteId);
  if (!exp) return null;
  const progreso = db.calcularProgreso(exp.id);
  const pct = progreso.porcentajeValidado;
  const enviados = leerHitos(exp);
  // Documental completa (100 % validado): subida automática a Dropbox (una sola vez,
  // sin bloquear la validación; si falla se reintenta en el repaso horario).
  if (pct >= 100 && progreso.totalObligatorios && dropbox.configurado() && !exp.dropbox_subido_at) {
    dropbox.subirExpedienteCompleto(exp.id).catch((err) => console.error(`Dropbox (expediente ${exp.id}):`, err.message));
  }
  const decision = decidirAviso(pct, enviados, !!exp.completa_cliente_enviado_at, progreso.totalObligatorios);
  if (!decision) return null;

  if (decision.tipo === 'completa') {
    // Reserva atómica: solo la primera llamada consigue poner la fecha.
    const r = db.db
      .prepare('UPDATE expedientes SET completa_cliente_enviado_at = ? WHERE id = ? AND completa_cliente_enviado_at IS NULL')
      .run(new Date().toISOString(), exp.id);
    if (!r.changes) return null;
    // Al llegar al 100 % ya no tiene sentido enviar hitos pendientes.
    guardarHitos(exp.id, Array.from(new Set([...enviados, ...HITOS])).sort((a, b) => a - b));
    const resultado = await mailer.enviarEmail(correoCompleta(exp));
    if (resultado && resultado.error) {
      db.db.prepare('UPDATE expedientes SET completa_cliente_enviado_at = NULL WHERE id = ?').run(exp.id);
      guardarHitos(exp.id, enviados);
      db.registrarAuditoria(exp.id, 'sistema', 'aviso_cliente_error', 'documentación completa (se reintentará)');
      return null;
    }
    db.registrarAuditoria(exp.id, 'sistema', 'aviso_cliente_completa', '100% validado');
    return { tipo: 'completa', pct };
  }

  const nuevaLista = Array.from(new Set([...enviados, ...decision.marcar])).sort((a, b) => a - b);
  // Reserva: solo si nadie ha cambiado la lista desde que la leímos.
  const r = db.db
    .prepare('UPDATE expedientes SET hitos_validacion_enviados = ? WHERE id = ? AND COALESCE(hitos_validacion_enviados, ?) = ?')
    .run(JSON.stringify(nuevaLista), exp.id, '[]', exp.hitos_validacion_enviados || '[]');
  if (!r.changes) return null;
  const perfil = db.perfilCliente(exp);
  const resultado = await mailer.enviarEmail(correoHito(exp, decision.hito, pct, perfil));
  if (resultado && resultado.error) {
    guardarHitos(exp.id, enviados);
    db.registrarAuditoria(exp.id, 'sistema', 'aviso_cliente_error', `hito ${decision.hito}% (se reintentará)`);
    return null;
  }
  db.registrarAuditoria(
    exp.id, 'sistema', 'aviso_cliente_hito',
    `hito ${decision.hito}% (validado ${pct}%)${decision.marcar.length > 1 ? `; también marcados sin enviar: ${decision.marcar.filter((h) => h !== decision.hito).join(', ')}%` : ''}`
  );
  return { tipo: 'hito', hito: decision.hito, pct };
}

// Repaso periódico (cada hora, desde server.js): reintenta envíos fallidos y
// cubre cualquier cambio de % que no pasara por el botón "Validar".
async function comprobarTodosAvisosValidacion() {
  let n = 0;
  for (const e of db.listarExpedientes()) {
    try {
      if (await comprobarAvisosValidacion(e.id)) n += 1;
    } catch (err) {
      console.error(`Avisos de validación (expediente ${e.id}):`, err.message);
    }
  }
  if (n) console.log(`Avisos de validación enviados: ${n}`);
  return n;
}

module.exports = { HITOS, decidirAviso, comprobarAvisosValidacion, comprobarTodosAvisosValidacion };
