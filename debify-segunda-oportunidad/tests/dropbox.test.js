// Pruebas de la subida a Dropbox (sin red: fetch simulado, datos ficticios).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

delete process.env.RESEND_API_KEY;
process.env.STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'debify-dbx-'));
process.env.BASE_URL = 'https://ejemplo.invalid';

const db = require('../db');
const mailer = require('../lib/mailer');
mailer.enviarEmail = async () => ({ simulado: true });
const dropbox = require('../lib/dropbox');
const { comprobarAvisosValidacion } = require('../lib/avisos-validacion');

let llamadas = [];
let fallar = false;
global.fetch = async (url, opts) => {
  if (String(url).includes('oauth2/token')) {
    return { ok: true, json: async () => ({ access_token: 'tok-falso', expires_in: 14400 }) };
  }
  if (fallar) return { ok: false, status: 500, text: async () => 'error simulado' };
  llamadas.push({ url: String(url), arg: JSON.parse(opts.headers['Dropbox-API-Arg']), len: opts.body.length });
  return { ok: true, text: async () => '{}' };
};

function expedienteCompleto(nombre) {
  const e = db.crearExpediente({ nombre, email: `${nombre.toLowerCase().replace(/\W+/g, '.')}@example.invalid` });
  const items = db.calcularProgreso(e.id).bloques.flatMap((b) => b.items).filter((i) => i.obligatorio).map((i) => i.id);
  const carpeta = path.join(process.env.STORAGE_DIR, 'uploads', String(e.id));
  fs.mkdirSync(carpeta, { recursive: true });
  items.forEach((id, n) => {
    const destino = path.join(carpeta, `${id}-${n}.pdf`);
    fs.writeFileSync(destino, `contenido ficticio ${n}`);
    db.upsertRespuesta(e.id, id, { estado: 'aportado', archivo_nombre: `Documentación ñ ${n}?.pdf`, archivo_path: path.relative(path.join(__dirname, '..'), destino) });
    db.validarRespuesta(e.id, id, 'prueba@example.invalid');
  });
  return { id: e.id, n: items.length };
}

test('sin variables de Dropbox no hace nada', async () => {
  delete process.env.DROPBOX_REFRESH_TOKEN;
  assert.equal(dropbox.configurado(), false);
  assert.equal(await dropbox.subirExpedienteCompleto(1), null);
});

test('sube todos los documentos una sola vez al llegar al 100 %', async () => {
  process.env.DROPBOX_APP_KEY = 'k'; process.env.DROPBOX_APP_SECRET = 's'; process.env.DROPBOX_REFRESH_TOKEN = 'r';
  const x = expedienteCompleto('Cliente Prueba Uno');
  llamadas = [];
  const r1 = await dropbox.subirExpedienteCompleto(x.id);
  assert.equal(r1.ok, true);
  assert.equal(llamadas.length, x.n);
  assert.match(llamadas[0].arg.path, new RegExp(`^/Expedientes/${x.id} - Cliente Prueba Uno/`));
  assert.ok(!/[?<>:"|*]/.test(llamadas[0].arg.path.replace(/^\/Expedientes\/[^/]+\//, '')));
  assert.equal(llamadas[0].arg.mode, 'overwrite');
  const r2 = await dropbox.subirExpedienteCompleto(x.id);
  assert.equal(r2, null); // ya subido
  assert.equal(llamadas.length, x.n);
  assert.ok(db.getExpedientePorId(x.id).dropbox_subido_at);
});

test('si falla, no marca como subido y se puede reintentar', async () => {
  const x = expedienteCompleto('Cliente Prueba Dos');
  llamadas = []; fallar = true;
  const r1 = await dropbox.subirExpedienteCompleto(x.id);
  assert.equal(r1.ok, false);
  assert.equal(db.getExpedientePorId(x.id).dropbox_subido_at, null);
  fallar = false;
  const r2 = await dropbox.subirExpedienteCompleto(x.id);
  assert.equal(r2.ok, true);
  assert.equal(llamadas.length, x.n);
});

test('el aviso de validación completa dispara la subida', async () => {
  const x = expedienteCompleto('Cliente Prueba Tres');
  llamadas = [];
  await comprobarAvisosValidacion(x.id);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(llamadas.length, x.n);
});

test('cabecera con caracteres no ASCII queda escapada', () => {
  assert.ok(!/[^\x00-\x7f]/.test(dropbox.cabeceraArg({ path: '/ñ/á' })));
});
