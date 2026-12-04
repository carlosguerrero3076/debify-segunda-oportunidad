// Pruebas de los avisos al cliente por % validado (hitos y "completa").
// Ejecutar: npm test   (usa un directorio temporal y datos ficticios;
// nunca envía correos reales: se borra RESEND_API_KEY antes de cargar nada)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

delete process.env.RESEND_API_KEY;
process.env.STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'debify-test-'));
process.env.BASE_URL = 'https://ejemplo.invalid';

const db = require('../db');
const mailer = require('../lib/mailer');
const { decidirAviso, comprobarAvisosValidacion } = require('../lib/avisos-validacion');

// Captura los correos en lugar de enviarlos.
let enviados = [];
let fallar = false;
mailer.enviarEmail = async (m) => {
  if (fallar) return { simulado: false, error: 'fallo simulado' };
  enviados.push(m);
  return { simulado: true };
};

function nuevoExpediente(nombre) {
  const e = db.crearExpediente({ nombre, email: `${nombre.toLowerCase().replace(/\W+/g, '.')}@example.invalid` });
  const obligatorios = db.calcularProgreso(e.id).bloques.flatMap((b) => b.items).filter((i) => i.obligatorio).map((i) => i.id);
  return { id: e.id, obligatorios };
}
function aportarYValidar(id, itemId) {
  db.upsertRespuesta(id, itemId, { estado: 'aportado', valor_texto: 'ficticio' });
  assert.ok(db.validarRespuesta(id, itemId, 'prueba@example.invalid'));
}
const pct = (id) => db.calcularProgreso(id).porcentajeValidado;
// Valida puntos hasta alcanzar al menos el % pedido.
function validarHasta(x, objetivo) {
  for (const it of x.obligatorios) {
    if (pct(x.id) >= objetivo) break;
    const r = db.calcularProgreso(x.id).bloques.flatMap((b) => b.items).find((i) => i.id === it).respuesta;
    if (!r || !r.validado_at) aportarYValidar(x.id, it);
  }
}

test('decidirAviso: reglas', () => {
  assert.strictEqual(decidirAviso(10, [], false, 36), null);
  assert.deepStrictEqual(decidirAviso(25, [], false, 36), { tipo: 'hito', hito: 25, marcar: [25] });
  assert.deepStrictEqual(decidirAviso(80, [], false, 36), { tipo: 'hito', hito: 75, marcar: [25, 50, 75] });
  assert.deepStrictEqual(decidirAviso(92, [25, 50], false, 36), { tipo: 'hito', hito: 90, marcar: [75, 90] });
  assert.strictEqual(decidirAviso(60, [25, 50, 75], false, 36), null); // bajó tras un rechazo
  assert.deepStrictEqual(decidirAviso(100, [25], false, 36), { tipo: 'completa' });
  assert.strictEqual(decidirAviso(100, [25], true, 36), null);
  assert.strictEqual(decidirAviso(100, [], false, 0), null); // sin puntos obligatorios
});

test('recorrido completo: 25, 50, salto a 90 (solo el más alto), rechazo sin reenvío y completa una vez', async () => {
  enviados = [];
  const x = nuevoExpediente('Cliente Ficticio Uno');
  assert.ok(x.obligatorios.length >= 8);

  validarHasta(x, 10);
  assert.strictEqual(await comprobarAvisosValidacion(x.id), null, 'por debajo de 25 no hay aviso');

  validarHasta(x, 25);
  assert.strictEqual((await comprobarAvisosValidacion(x.id)).hito, 25);
  assert.strictEqual(await comprobarAvisosValidacion(x.id), null, 'el hito 25 no se repite');

  validarHasta(x, 50);
  assert.strictEqual((await comprobarAvisosValidacion(x.id)).hito, 50);

  validarHasta(x, 90); // cruza 75 y 90 de golpe
  const r = await comprobarAvisosValidacion(x.id);
  assert.strictEqual(r.hito, 90, 'solo el hito más alto');
  assert.deepStrictEqual(JSON.parse(db.getExpedientePorId(x.id).hitos_validacion_enviados), [25, 50, 75, 90]);

  // Rechazo de un punto validado: el % baja; no se reenvía nada.
  const validado = x.obligatorios[0];
  db.upsertRespuesta(x.id, validado, { estado: 'rechazado', motivo_rechazo: 'ilegible (ficticio)' });
  assert.ok(pct(x.id) < 90);
  assert.strictEqual(await comprobarAvisosValidacion(x.id), null);
  aportarYValidar(x.id, validado);
  assert.strictEqual(await comprobarAvisosValidacion(x.id), null, 'al volver a subir de 90 no se reenvía');

  // 100 %: correo "Documentación completa", una sola vez.
  validarHasta(x, 100);
  assert.strictEqual((await comprobarAvisosValidacion(x.id)).tipo, 'completa');
  assert.strictEqual(await comprobarAvisosValidacion(x.id), null);
  // Aunque luego baje y vuelva al 100 %, no se repite.
  db.upsertRespuesta(x.id, validado, { estado: 'rechazado', motivo_rechazo: 'otra vez (ficticio)' });
  aportarYValidar(x.id, validado);
  assert.strictEqual(await comprobarAvisosValidacion(x.id), null);

  // Orden de correos: hito 25, hito 50, hito 90 (el 75 no se envía) y completa.
  assert.deepStrictEqual(enviados.map((m) => m.hito ?? 'completa'), [25, 50, 90, 'completa']);
  // El asunto lleva el % real validado (p. ej. 92 % al cruzar el hito 90).
  assert.match(enviados[2].subject, /Llevas un 9\d% de tu documentación validada/);
  // Contenido del correo de hito: % llevado, % que queda, enlace personal y lista de lo que falta.
  const h50 = enviados[1];
  assert.match(h50.body, /Llevas un \d+% de tu documentación validada/);
  assert.match(h50.body, /Te queda un \d+% para finalizar/);
  assert.match(h50.body, /https:\/\/ejemplo\.invalid\/cliente\/\?token=/);
  assert.match(h50.body, /Pendiente de aportar:\n  - /);
  assert.strictEqual(h50.to, db.getExpedientePorId(x.id).email);
  assert.match(enviados[3].body, /documentación está completa/);
  assert.match(enviados[3].body, /redactar la demanda/);
});

test('salto directo de 0 a 100 %: solo el correo de completa, ningún hito', async () => {
  enviados = [];
  const x = nuevoExpediente('Cliente Ficticio Dos');
  x.obligatorios.forEach((it) => aportarYValidar(x.id, it));
  assert.strictEqual((await comprobarAvisosValidacion(x.id)).tipo, 'completa');
  assert.strictEqual(enviados.length, 1);
  assert.strictEqual(enviados[0].subject, 'Debify — Documentación completa');
});

test('si el envío falla, se deshace la reserva y se reintenta después', async () => {
  enviados = [];
  const x = nuevoExpediente('Cliente Ficticio Tres');
  validarHasta(x, 25);
  fallar = true;
  assert.strictEqual(await comprobarAvisosValidacion(x.id), null);
  assert.strictEqual(db.getExpedientePorId(x.id).hitos_validacion_enviados, '[]');
  fallar = false;
  assert.strictEqual((await comprobarAvisosValidacion(x.id)).hito, 25);
  assert.strictEqual(enviados.length, 1);
});

test('dos comprobaciones simultáneas envían un solo correo', async () => {
  enviados = [];
  const x = nuevoExpediente('Cliente Ficticio Cuatro');
  validarHasta(x, 50);
  const rs = await Promise.all([comprobarAvisosValidacion(x.id), comprobarAvisosValidacion(x.id)]);
  assert.strictEqual(rs.filter(Boolean).length, 1);
  assert.strictEqual(enviados.length, 1);
});
