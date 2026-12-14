const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const net = require('node:net');
const raiz = path.join(__dirname, '..');
const auth = require('../lib/auth');

const PERMISOS_PRUEBA = ['*', 'empleados', 'sync', 'config', 'propuestas', 'comentarios', 'impagos.ver', 'impagos.gestionar',
  'expedientes.ver', 'expedientes.crear', 'expedientes.editar', 'expedientes.fase', 'documentos.ver', 'documentos.revisar', 'recordatorios', 'admin-solo'];

test('las cuentas existentes (sin roles_extra) conservan exactamente sus permisos', () => {
  for (const rol of ['admin', 'ventas', 'documental', 'abogados']) {
    const roles = auth.rolesDe({ rol, roles_extra: '' });
    assert.deepEqual(roles, [rol]);
    for (const p of PERMISOS_PRUEBA) assert.equal(auth.tienePermisoRoles(roles, p), auth.tienePermiso(rol, p), `${rol}/${p}`);
    assert.deepEqual(auth.permisosDe(roles), auth.ROLES[rol].permisos);
  }
  assert.deepEqual(auth.rolesDe({ rol: 'ventas' }), ['ventas']); // columna ausente
});

test('combinar roles da la unión y nunca más', () => {
  const vd = auth.normalizarRoles(['ventas', 'documental']);
  assert.deepEqual(vd.roles, ['ventas', 'documental']);
  const perms = new Set(auth.permisosDe(vd.roles));
  const esperado = new Set([...auth.ROLES.ventas.permisos, ...auth.ROLES.documental.permisos]);
  assert.deepEqual([...perms].sort(), [...esperado].sort());
  for (const p of ['empleados', 'sync', 'config', 'impagos.gestionar', 'expedientes.fase']) assert.equal(auth.tienePermisoRoles(vd.roles, p), false, p);
  assert.equal(auth.tienePermisoRoles(vd.roles, 'documental.mensajes'), true); // viene de Documental
  const va = auth.normalizarRoles(['ventas', 'abogados']);
  assert.equal(auth.tienePermisoRoles(va.roles, 'documental.mensajes'), false);
  assert.equal(auth.tienePermisoRoles(va.roles, 'empleados'), false);
  assert.equal(auth.tienePermisoRoles(va.roles, 'expedientes.fase'), true);
  assert.deepEqual(auth.permisosDe(['ventas', 'admin']), ['*']);
  assert.ok(auth.normalizarRoles([]).error);
  assert.ok(auth.normalizarRoles(['inventado']).error);
  const sa = auth.normalizarRoles(['superadmin']);
  assert.equal(sa.rol, 'admin'); // superadmin implica admin y el principal sigue siendo uno de los clásicos
  assert.equal(sa.roles_extra, 'superadmin');
});

test('migración: una base antigua sin roles_extra se amplía sin cambiar roles ni permisos', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'debify-roles-mig-'));
  try {
    const out = execFileSync(process.execPath, ['-e', `
      const fs=require('fs'),path=require('path');
      fs.mkdirSync(path.join(process.env.STORAGE_DIR,'data'),{recursive:true});
      const {DatabaseSync}=require('node:sqlite');
      const old=new DatabaseSync(path.join(process.env.STORAGE_DIR,'data','debify.sqlite'));
      old.exec("CREATE TABLE empleados (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE COLLATE NOCASE, nombre TEXT NOT NULL, rol TEXT NOT NULL CHECK(rol IN ('admin','ventas','documental','abogados')), pass_hash TEXT NOT NULL, activo INTEGER NOT NULL DEFAULT 1, debe_cambiar INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, created_by TEXT, last_login_at TEXT)");
      for (const [e,r] of [['a@example.invalid','admin'],['v@example.invalid','ventas'],['d@example.invalid','documental'],['g@example.invalid','abogados']]) old.prepare("INSERT INTO empleados (email,nombre,rol,pass_hash,created_at) VALUES (?,?,?,?,?)").run(e,e,r,'x','2026-01-01');
      old.close();
      const d=require('./db'), auth=require('./lib/auth');
      const filas=d.listarEmpleados().map(e=>[e.email,e.rol,e.roles_extra,auth.rolesDe(e).join('+')]);
      console.log(JSON.stringify({filas, supers:d.contarSuperadminsActivos(), asignado:d.asegurarSuperadmin('a@example.invalid'), otra:d.asegurarSuperadmin('a@example.invalid'), final:d.getEmpleadoPorId(1)}));
    `], { env: { STORAGE_DIR: dir }, cwd: raiz }).toString();
    const r = JSON.parse(out.trim().split('\n').pop());
    assert.deepEqual(r.filas.sort(), [['a@example.invalid', 'admin', '', 'admin'], ['d@example.invalid', 'documental', '', 'documental'], ['g@example.invalid', 'abogados', '', 'abogados'], ['v@example.invalid', 'ventas', '', 'ventas']]);
    assert.equal(r.supers, 0);
    assert.equal(r.asignado, 'a@example.invalid');
    assert.equal(r.otra, null); // idempotente
    assert.equal(r.final.rol, 'admin'); // una versión anterior seguiría viendo admin
    assert.equal(r.final.roles_extra, 'superadmin');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('API: roles combinados, Súper administrador protegido y último admin/súper admin', async (t) => {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  const base = `http://127.0.0.1:${port}`;
  const dir = mkdtempSync(path.join(tmpdir(), 'debify-roles-api-'));
  const env = { PORT: String(port), BASE_URL: base, STORAGE_DIR: dir, SUPERADMIN_EMAIL: 'carlos@example.invalid' };
  const pw = 'Prueba local 2026';
  const casos = JSON.parse(execFileSync(process.execPath, ['-e', `const d=require('./db'), auth=require('./lib/auth');
    const mk=(email,rol)=>d.crearEmpleado({email,nombre:email.split('@')[0],rol,pass_hash:auth.hashPassword('${pw}'),debe_cambiar:0},'test').id;
    const ids={carlos:mk('carlos@example.invalid','admin'),laura:mk('laura@example.invalid','admin'),vent:mk('vent@example.invalid','ventas'),abog:mk('abog@example.invalid','abogados'),doc:mk('doc@example.invalid','documental'),prueba:mk('prueba@example.invalid','ventas')};
    const x=d.crearExpediente({nombre:'Demo',email:'cli@example.invalid',codigo:'DEBROL1'});
    console.log(JSON.stringify({ids,exp:x.id}));`], { env, cwd: raiz }).toString().trim().split('\n').pop());
  const app = spawn(process.execPath, ['server.js'], { env, cwd: raiz });
  t.after(async () => {
    if (app.exitCode === null && app.signalCode === null) { const closed = once(app, 'exit'); app.kill(); await closed; }
    rmSync(dir, { recursive: true, force: true });
  });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + '/api/auth/estado')).ok) break; } catch {} await new Promise((r) => setTimeout(r, 30)); }
  const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'debify' };
  const cookies = {};
  const login = async (n) => {
    if (cookies[n]) return cookies[n];
    const r = await fetch(base + '/api/auth/login', { method: 'POST', headers: H, body: JSON.stringify({ email: n + '@example.invalid', password: pw }) });
    assert.equal(r.status, 200, 'login ' + n); return (cookies[n] = r.headers.get('set-cookie').split(';')[0]);
  };
  const call = async (n, method, ruta, body) => {
    const r = await fetch(base + ruta, { method, headers: { ...H, Cookie: await login(n) }, body: body ? JSON.stringify(body) : undefined });
    let data = null; try { data = await r.json(); } catch {}
    return { status: r.status, data };
  };
  const ids = casos.ids;

  // Arranque: la cuenta admin existente de Carlos pasa a Súper administrador; nadie más cambia.
  const lista = (await call('carlos', 'GET', '/api/admin/empleados')).data.empleados;
  const porEmail = Object.fromEntries(lista.map((e) => [e.email.split('@')[0], e]));
  assert.deepEqual(porEmail.carlos.roles, ['admin', 'superadmin']);
  assert.equal(porEmail.carlos.rol, 'admin');
  for (const n of ['laura']) assert.deepEqual(porEmail[n].roles, ['admin']);
  assert.deepEqual(porEmail.vent.roles, ['ventas']);
  assert.deepEqual(porEmail.abog.roles, ['abogados']);
  assert.deepEqual(porEmail.doc.roles, ['documental']);
  assert.equal(lista.length, 6); // ninguna cuenta nueva

  // Permisos efectivos de los roles de siempre, sin cambios.
  const fase = (n) => call(n, 'PUT', `/api/admin/expedientes/${casos.exp}/fase`, { fase: 'redaccion_demanda' });
  assert.equal((await fase('doc')).status, 403);
  assert.equal((await fase('abog')).status, 200);
  assert.equal((await call('vent', 'GET', '/api/admin/empleados')).status, 403);
  assert.equal((await call('abog', 'GET', '/api/admin/empleados')).status, 403);
  assert.equal((await call('laura', 'GET', '/api/admin/empleados')).status, 200);
  assert.equal((await call('vent', 'GET', '/api/admin/expedientes')).status, 200);

  // Perfil: permisos = unión; Administración sigue con '*'.
  const estado = async (n) => (await fetch(base + '/api/auth/estado', { headers: { Cookie: await login(n) } })).json();
  assert.deepEqual((await estado('laura')).empleado.permisos, ['*']);
  assert.equal((await estado('laura')).empleado.esSuperadmin, false);
  assert.equal((await estado('carlos')).empleado.esSuperadmin, true);

  // Un administrador normal NO puede asignarse ni asignar Súper administrador, ni tocar esa cuenta.
  assert.equal((await call('laura', 'PUT', `/api/admin/empleados/${ids.laura}`, { roles: ['admin', 'superadmin'] })).status, 403);
  assert.equal((await call('laura', 'PUT', `/api/admin/empleados/${ids.vent}`, { roles: ['ventas', 'superadmin'] })).status, 403);
  assert.equal((await call('laura', 'POST', '/api/admin/empleados', { nombre: 'X', email: 'x@example.invalid', roles: ['superadmin'] })).status, 403);
  assert.equal((await call('laura', 'PUT', `/api/admin/empleados/${ids.carlos}`, { activo: false })).status, 403);
  assert.equal((await call('laura', 'PUT', `/api/admin/empleados/${ids.carlos}`, { roles: ['admin'] })).status, 403);
  assert.equal((await call('laura', 'POST', `/api/admin/empleados/${ids.carlos}/restablecer`)).status, 403);
  assert.equal((await call('laura', 'POST', `/api/admin/empleados/${ids.carlos}/invitar`)).status, 403);
  assert.deepEqual((await call('carlos', 'GET', '/api/admin/empleados')).data.empleados.find((e) => e.id === ids.carlos).roles, ['admin', 'superadmin']);

  // Combinar roles: ventas + abogados = unión, sin gestión de usuarios.
  const antes = await call('laura', 'PUT', `/api/admin/empleados/${ids.prueba}`, { roles: ['ventas', 'abogados'] });
  assert.equal(antes.status, 200);
  assert.deepEqual(antes.data.empleado.roles_extra, 'abogados');
  assert.equal((await fase('prueba')).status, 200); // por abogados
  assert.equal((await call('prueba', 'GET', '/api/admin/expedientes')).status, 200); // por ventas/abogados
  assert.equal((await call('prueba', 'GET', '/api/admin/empleados')).status, 403);
  assert.equal((await call('prueba', 'PUT', `/api/admin/empleados/${ids.prueba}`, { roles: ['admin'] })).status, 403);
  assert.deepEqual((await estado('prueba')).empleado.roles, ['ventas', 'abogados']);
  // Quitar un rol deja solo el otro.
  assert.equal((await call('laura', 'PUT', `/api/admin/empleados/${ids.prueba}`, { roles: ['ventas'] })).status, 200);
  assert.equal((await fase('prueba')).status, 403);
  // Roles inválidos o vacíos.
  assert.equal((await call('laura', 'PUT', `/api/admin/empleados/${ids.prueba}`, { roles: [] })).status, 400);
  assert.equal((await call('laura', 'PUT', `/api/admin/empleados/${ids.prueba}`, { roles: ['x'] })).status, 400);
  // Compatibilidad: la forma antigua {rol} sigue funcionando.
  assert.equal((await call('laura', 'PUT', `/api/admin/empleados/${ids.prueba}`, { rol: 'documental' })).status, 200);

  // Último Súper administrador y último admin.
  assert.equal((await call('carlos', 'PUT', `/api/admin/empleados/${ids.carlos}`, { roles: ['admin'] })).status, 400);
  assert.equal((await call('carlos', 'PUT', `/api/admin/empleados/${ids.carlos}`, { activo: false })).status, 400);
  assert.equal((await call('carlos', 'PUT', `/api/admin/empleados/${ids.laura}`, { activo: false })).status, 200); // Laura sí se puede desactivar
  assert.equal((await call('carlos', 'PUT', `/api/admin/empleados/${ids.carlos}`, { roles: ['ventas'] })).status, 400);
  assert.equal((await call('carlos', 'GET', '/api/admin/empleados')).status, 200); // Carlos conserva acceso total
  // Un Súper administrador sí puede asignar el rol a otro; entonces ya se puede relevar al primero.
  assert.equal((await call('carlos', 'PUT', `/api/admin/empleados/${ids.laura}`, { activo: true, roles: ['admin', 'superadmin'] })).status, 200);
  assert.equal((await call('carlos', 'PUT', `/api/admin/empleados/${ids.carlos}`, { roles: ['admin'] })).status, 200);
});
