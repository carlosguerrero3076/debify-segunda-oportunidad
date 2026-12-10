const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const auth = require('../lib/auth');

const raiz = path.join(__dirname, '..');
const email = 'equipo-prueba@example.invalid';
const inactivo = 'inactivo-prueba@example.invalid';
const otra = 'segundo-equipo-prueba@example.invalid';
const inicial = () => `Prueba1-${randomBytes(16).toString('hex')}`;
const pausa = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function conServidor(t, { activo = true, fallo = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'debify-reset-test-'));
  const buzon = path.join(dir, 'resend.jsonl');
  const s = net.createServer();
  await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
  const port = s.address().port;
  await new Promise((resolve, reject) => s.close((err) => err ? reject(err) : resolve()));
  const base = `http://127.0.0.1:${port}`;
  // No se heredan claves ni rutas a datos reales.
  const env = {
    NODE_ENV: 'test', PORT: String(port), STORAGE_DIR: dir, BASE_URL: base,
    ADMIN_RESET_ORIGIN: activo ? base : '', RESEND_API_KEY: 'no-es-una-clave-real',
    BUZON_PRUEBA: buzon, FORZAR_ERROR_RESEND: fallo ? '1' : '', EMAIL_FROM: 'Debify <prueba@example.invalid>',
  };
  const pw = inicial();
  const hash = auth.hashPassword(pw);
  const datos = [[email, 'Equipo de prueba'], [inactivo, 'Inactivo de prueba'], [otra, 'Otro equipo de prueba']];
  execFileSync(process.execPath, ['-e', `const d=require('./db'); const [datos,hash]=JSON.parse(process.argv[1]);
    for (const [email,nombre] of datos) {
      const e=d.crearEmpleado({email,nombre,rol:'admin',pass_hash:hash,debe_cambiar:0},'prueba');
      if (email.startsWith('inactivo')) d.actualizarEmpleado(e.id,{activo:false},'prueba');
    }`, JSON.stringify([datos, hash])], { cwd: raiz, env });
  const app = spawn(process.execPath, ['--require', './tests/fixtures/resend-falso.cjs', 'server.js'], { cwd: raiz, env });
  let consola = '';
  [app.stdout, app.stderr].forEach((stream) => stream.on('data', (buf) => { consola += buf.toString(); }));
  const db = new DatabaseSync(path.join(dir, 'data/debify.sqlite'));
  t.after(async () => {
    db.close();
    if (app.exitCode === null && app.signalCode === null) {
      const cerrada = once(app, 'exit');
      app.kill();
      await cerrada;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (let n = 0; n < 60; n++) {
    if (consola.includes('Panel interno:')) break;
    assert.equal(app.exitCode, null);
    await pausa(20);
  }
  assert.match(consola, /Panel interno:/);
  const req = (ruta, { body, cookie, csrf = true } = {}) => fetch(base + ruta, {
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    headers: { 'Content-Type': 'application/json', ...(csrf ? { 'X-Requested-With': 'debify' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
  });
  const leerBuzon = () => fs.existsSync(buzon) ? fs.readFileSync(buzon, 'utf8').trim().split('\n').map(JSON.parse) : [];
  async function esperarBuzon(n) {
    for (let i = 0; i < 60; i++) {
      const m = leerBuzon();
      if (m.length >= n) return m;
      await pausa(20);
    }
    assert.fail('No llegó el correo ficticio');
  }
  const tokenDe = (m) => m.text.match(/#restablecer=([A-Za-z0-9_-]{43})/)[1];
  return { db, req, pw, base, leerBuzon, esperarBuzon, tokenDe, consola: () => consola, log: () => fs.readFileSync(path.join(dir, 'data/emails.log'), 'utf8') };
}

const recuperar = '/api/auth/recuperar';
const restablecer = '/api/auth/restablecer';
const login = '/api/auth/login';
const estado = '/api/auth/estado';

async function obtenerSesion(req, email, password) {
  const r = await req(login, { body: { email, password } });
  assert.equal(r.status, 200);
  return r.headers.get('set-cookie').split(';')[0];
}

test('correo de recuperación aislado, uso único atómico y cierre selectivo de sesiones', async (t) => {
  const a = await conServidor(t);
  const cookie1 = await obtenerSesion(a.req, email, a.pw);
  const cookie2 = await obtenerSesion(a.req, email, a.pw);
  const cookieOtra = await obtenerSesion(a.req, otra, a.pw);
  assert.equal((await a.req(recuperar, { body: { email }, csrf: false })).status, 403);
  const [r1, r2, r3] = await Promise.all([email.toUpperCase(), 'desconocido@example.invalid', inactivo].map((mail) => a.req(recuperar, { body: { email: mail } })));
  const resultados = await Promise.all([r1, r2, r3].map(async (r) => [r.status, await r.json()]));
  assert.deepEqual(resultados[0], resultados[1]);
  assert.deepEqual(resultados[0], resultados[2]);
  const [m] = await a.esperarBuzon(1);
  assert.deepEqual(m.to, [email]);
  assert.ok(m.text.includes(`${a.base}/admin/#restablecer=`));
  const token = a.tokenDe(m);
  const r = a.db.prepare('SELECT token_hash, expires_at FROM restablecimientos_empleado').get();
  assert.ok(r.token_hash !== token && r.token_hash === auth.sha256(token));
  assert.ok(Date.parse(r.expires_at) - Date.now() <= 1800000 && Date.parse(r.expires_at) - Date.now() > 1740000);
  await a.req(recuperar, { body: { email } });
  assert.equal((await a.req('/admin/#restablecer=' + token)).status, 200);
  assert.equal((await a.req(restablecer)).status, 404);
  assert.equal((await a.req(restablecer, { csrf: false, body: { token, nueva: inicial() } })).status, 403);
  assert.equal((await a.req(restablecer, { body: { token, nueva: 'corta' } })).status, 400);
  assert.equal((await a.req(estado, { cookie: cookie1 }).then((r) => r.json())).empleado.email, email);
  const nueva = inicial();
  const intentos = await Promise.all([nueva, nueva].map((pw) => a.req(restablecer, { body: { token, nueva: pw } })));
  assert.deepEqual(intentos.map((r) => r.status).sort(), [200, 400]);
  assert.match(intentos.find((r) => r.status === 200).headers.get('set-cookie'), /Max-Age=0/);
  for (const cookie of [cookie1, cookie2]) assert.equal((await a.req(estado, { cookie }).then((r) => r.json())).empleado, null);
  assert.equal((await a.req(estado, { cookie: cookieOtra }).then((r) => r.json())).empleado.email, otra);
  assert.equal((await a.req(login, { body: { email, password: a.pw } })).status, 401);
  await obtenerSesion(a.req, email, nueva);
  assert.equal(a.leerBuzon().length, 1);
  for (const log of [a.consola(), a.log()]) assert.ok(!log.includes(token));
});

test('enlaces vencidos o invalidados administrativamente no cambian contraseñas', async (t) => {
  const a = await conServidor(t);
  await a.req(recuperar, { body: { email } });
  const [m] = await a.esperarBuzon(1);
  const token = a.tokenDe(m);
  a.db.prepare('UPDATE restablecimientos_empleado SET expires_at = ?').run('2000-01-01T00:00:00.000Z');
  assert.equal((await a.req(restablecer, { body: { token, nueva: inicial() } })).status, 400);
  await a.req(recuperar, { body: { email } });
  const [, m2] = await a.esperarBuzon(2);
  const cookie = await obtenerSesion(a.req, email, a.pw);
  const nueva = inicial();
  assert.equal((await a.req('/api/auth/password', { cookie, body: { actual: a.pw, nueva } })).status, 200);
  assert.equal((await a.req(restablecer, { body: { token: a.tokenDe(m2), nueva: inicial() } })).status, 400);
  await obtenerSesion(a.req, email, nueva);
});

test('un rechazo del proveedor no deja un enlace activo ni registra el token', async (t) => {
  const a = await conServidor(t, { fallo: true });
  assert.equal((await a.req(recuperar, { body: { email } })).status, 200);
  const [m] = await a.esperarBuzon(1);
  for (let i = 0; i < 60 && !a.consola().includes('EMAIL FALLIDO'); i++) await pausa(20);
  assert.equal(a.db.prepare('SELECT count(*) AS n FROM restablecimientos_empleado').get().n, 0);
  for (const log of [a.consola(), a.log()]) assert.ok(!log.includes(a.tokenDe(m)));
  await obtenerSesion(a.req, email, a.pw);
});

test('sin activar la recuperación no se envía correo y el login sigue funcionando', async (t) => {
  const a = await conServidor(t, { activo: false });
  assert.equal((await a.req(estado).then((r) => r.json())).permiteRestablecer, false);
  assert.equal((await a.req(recuperar, { body: { email } })).status, 503);
  assert.equal(a.leerBuzon().length, 0);
  await obtenerSesion(a.req, email, a.pw);
});

test('alta de equipo envía enlace, no comparte contraseña y conserva permisos de Ventas', async (t) => {
  const a = await conServidor(t);
  const admin = await obtenerSesion(a.req, email, a.pw);
  const destinatario = 'alta-ventas@example.invalid';
  const ruta = '/api/admin/empleados';
  const body={email:destinatario,nombre:'Persona de prueba',rol:'ventas'};
  assert.equal((await a.req(ruta,{body})).status,401);
  assert.equal((await a.req(ruta,{body,cookie:admin,csrf:false})).status,403);
  const r=await a.req(ruta,{body,cookie:admin});
  assert.equal(r.status,201);
  const j=await r.json();
  assert.equal(j.passwordProvisional,undefined);
  assert.equal(j.empleado.rol,'ventas');assert.equal(j.empleado.debe_cambiar,1);
  assert.equal(j.invitacion.estado,'aceptado');assert.ok(j.invitacion.referencia);
  const [m]=await a.esperarBuzon(1);
  assert.deepEqual(m.to,[destinatario]);assert.match(m.subject,/activa tu cuenta/);
  const match=m.text.match(/(https?:\/\/\S+\/admin\/#activar=([A-Za-z0-9_-]{43}))/);assert.ok(match);
  assert.equal((await fetch(match[1])).status,200);
  const repetir=await a.req(`${ruta}/${j.empleado.id}/invitar`,{cookie:admin,body:{}});
  assert.equal((await repetir.json()).invitacion.estado,'enlace_vigente');
  assert.equal(a.leerBuzon().length,1);
  const token=match[2];const nueva=inicial();
  assert.doesNotMatch(a.log(),new RegExp(token));
  assert.equal((await a.req(restablecer,{body:{token,nueva}})).status,200);
  assert.equal((await a.req(restablecer,{body:{token,nueva:inicial()}})).status,400);
  const ventas=await obtenerSesion(a.req,destinatario,nueva);
  assert.equal((await a.req(ruta,{cookie:ventas})).status,403);
  assert.equal((await a.req('/api/admin/expedientes',{cookie:ventas})).status,200);
  assert.equal((await a.req(`${ruta}/${j.empleado.id}/invitar`,{cookie:admin,body:{}})).status,409);
});

test('si el proveedor rechaza la invitación no queda enlace vigente y se puede reintentar', async (t) => {
  const a=await conServidor(t,{fallo:true});
  const admin=await obtenerSesion(a.req,email,a.pw);
  const r=await a.req('/api/admin/empleados',{cookie:admin,body:{email:'alta-fallo@example.invalid',nombre:'Fallo ficticio',rol:'documental'}});
  const j=await r.json();assert.equal(r.status,201);assert.equal(j.invitacion.estado,'fallo');
  assert.equal(a.db.prepare('SELECT count(*) AS n FROM restablecimientos_empleado WHERE empleado_id=?').get(j.empleado.id).n,0);
  const retry=await a.req(`/api/admin/empleados/${j.empleado.id}/invitar`,{cookie:admin,body:{}});
  assert.equal((await retry.json()).invitacion.estado,'fallo');
  assert.equal(a.db.prepare('SELECT count(*) AS n FROM empleados WHERE id=?').get(j.empleado.id).n,1);
  assert.equal(a.db.prepare('SELECT count(*) AS n FROM restablecimientos_empleado WHERE empleado_id=?').get(j.empleado.id).n,0);
});

test('sin correo configurado no se crea una cuenta a medias', async (t) => {
  const a=await conServidor(t,{activo:false});
  const admin=await obtenerSesion(a.req,email,a.pw);
  const r=await a.req('/api/admin/empleados',{cookie:admin,body:{email:'alta-no-config@example.invalid',nombre:'Alta ficticia',rol:'abogados'}});
  assert.equal(r.status,503);
  assert.equal(a.db.prepare('SELECT id FROM empleados WHERE email=?').get('alta-no-config@example.invalid'),undefined);
});
