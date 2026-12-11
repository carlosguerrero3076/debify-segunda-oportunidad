const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const net = require('node:net');

const raiz = resolve(__dirname, '..');

test('Abogados y su portal resuelven la misma etapa sin ampliar accesos', async t => {
  const socket = net.createServer();
  await new Promise(r => socket.listen(0, '127.0.0.1', r));
  const port = socket.address().port;
  await new Promise(r => socket.close(r));
  const base = `http://127.0.0.1:${port}`;
  const dir = mkdtempSync(join(tmpdir(), 'tablero-abogados-'));
  const env = { PORT: String(port), BASE_URL: base, STORAGE_DIR: dir };
  const cli = source => execFileSync(process.execPath, ['-e', source], { cwd: raiz, env, encoding: 'utf8' });
  const casos = JSON.parse(cli(`
    const d = require('./db'), a = require('./lib/auth');
    const hash=a.hashPassword('Solo prueba local 90210');
    for (const rol of ['admin','abogados','documental','ventas']) d.crearEmpleado({email:rol+'@example.invalid',nombre:'Cuenta ficticia '+rol,rol,pass_hash:hash,debe_cambiar:0},'fixture');
    const crear=(k,n,email)=>d.crearExpediente({ nombre:n,email:email||k+'@example.invalid',codigo:'DEB'+k.toUpperCase() });
    const mio=crear('mio','Titular ficticio'), otro=crear('otro','Ajeno ficticio'),
      completo=crear('completo','Checklist validado',mio.email), aportado=crear('aportado','Checklist aportado'),
      legado=crear('legado','Estado histórico conocido'), legadoCompleto=crear('legadocompleto','Histórico no validado');
    d.crearComentario(mio.id,'equipo','MARCA COMENTARIO EQUIPO');
    d.crearImpago(mio.id,{importe:500,concepto:'MARCA NOTA DE COBRO'});
    for (const it of d.getChecklist().flatMap(b=>b.items).filter(i=>i.obligatorio)) {
      for(const exp of [aportado,completo]) d.upsertRespuesta(exp.id,it.id,{estado:'aportado',valor_texto:'ficticio'});
      d.validarRespuesta(completo.id,it.id,'fixture');
    }
    d.guardarResumenPanel([
      {codigo:mio.codigo,email:mio.email,fase:'MARCA ETAPA INTERNA',pagado:150,debe:20,proximos_pasos:['Instrucción para ti publicada en el perfil.']},
      {codigo:legado.codigo,email:legado.email,fase:'   NOMBRAMIENTO DE AC  '},
      {codigo:legadoCompleto.codigo,email:legadoCompleto.email,fase:'Documentación completa'},
      {codigo:otro.codigo,email:mio.email,fase:'Demanda presentada',pagado:8554}
    ],'fixture');
    console.log(JSON.stringify({mio,otro,completo,aportado,legado,legadoCompleto}));`));
  const app = spawn(process.execPath, ['server.js'], { cwd: raiz, env });
  t.after(async () => {
    if (app.exitCode === null && app.signalCode === null) { const salio = once(app, 'exit'); app.kill(); await salio; }
    rmSync(dir, { force:true, recursive:true });
  });
  await once(app.stdout, 'data');
  const h = { 'X-Requested-With': 'debify', 'Content-Type': 'application/json' };
  const pedir = (path, cookie, opts={}) => fetch(base + path, { ...opts, headers: { ...opts.headers, ...(cookie ? { Cookie: cookie } : {}) } });
  const cookieDe = async (ruta, datos) => {
    const r = await pedir(ruta, '', { method:'POST',headers:h,body:JSON.stringify(datos) });
    assert.equal(r.status, 200);
    return r.headers.get('set-cookie').split(';')[0];
  };
  const empleados = {};
  for (const rol of ['admin','abogados','documental','ventas']) empleados[rol] = await cookieDe('/api/auth/login', { email:rol+'@example.invalid',password:'Solo prueba local 90210' });
  const cliente = {};
  for (const [k, e] of Object.entries(casos)) cliente[k] = await cookieDe('/api/portal/desde-enlace', { token:e.token });
  const rutaTablero = '/api/admin/abogados';
  const rutaYo = '/api/portal/yo';
  assert.equal((await pedir(rutaTablero)).status, 401);
  assert.equal((await pedir(rutaYo)).status, 401);
  for (const rol of ['documental','ventas']) assert.equal((await pedir(rutaTablero,empleados[rol])).status,403);
  assert.equal((await pedir(rutaTablero,cliente.mio)).status,401);
  assert.equal((await pedir(rutaYo,empleados.abogados)).status,401);
  const tablero = async (ck=empleados.abogados) => {
    const r = await pedir(rutaTablero, ck);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    return r.json();
  };
  const perfil = async k => {
    const r = await pedir(rutaYo, cliente[k]);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const { expedientes } = await r.json();
    assert.deepEqual(expedientes.map(e => e.expediente.id), [casos[k].id]);
    return expedientes[0];
  };
  const inicial = await tablero();
  assert.deepEqual((await tablero(empleados.admin)).expedientes, inicial.expedientes);
  assert.equal(inicial.expedientes.length, Object.keys(casos).length);
  for (const k of Object.keys(casos)) {
    const f = inicial.expedientes.find(e => e.id === casos[k].id);
    assert.deepEqual(Object.keys(f).sort(), ['abogado','codigo','etapa','id','nombre','revision']);
    assert.equal((await perfil(k)).fase.value, f.etapa);
    const ficha = await pedir(`/api/admin/expedientes/${f.id}`, empleados.abogados).then(r => r.json());
    assert.equal(ficha.seguimiento.value, f.etapa);
  }
  assert.equal((await perfil('completo')).fase.label, 'Documentación completa');
  assert.equal((await perfil('aportado')).fase.label, 'Recopilación de documentación');
  assert.equal((await perfil('legado')).fase.label, 'Nombramiento de administración concursal');
  assert.equal((await perfil('legadoCompleto')).fase.label, 'Etapa por confirmar');
  const p = await perfil('mio');
  assert.deepEqual(p.fase, { value:'sin_confirmar',label:'Etapa por confirmar',actualizado:null });
  assert.equal(p.pagos.pagado,150);
  assert.ok(p.proximosPasos.includes('Instrucción para ti publicada en el perfil.'));
  assert.doesNotMatch(JSON.stringify(p), /MARCA ETAPA INTERNA|MARCA NOTA DE COBRO|MARCA COMENTARIO EQUIPO|Ajeno ficticio/);
  assert.equal((await perfil('otro')).pagos, null);

  const actual = (await tablero()).expedientes.find(e=>e.id===casos.mio.id);
  const esperada = { etapa:actual.etapa,revision:actual.revision };
  const cambiar = (cookie, fase, headers=h) => pedir(`/api/admin/expedientes/${casos.mio.id}/fase`, cookie, { method:'PUT',headers,body:JSON.stringify({ fase,esperada }) });
  for (const rol of ['documental','ventas']) assert.equal((await cambiar(empleados[rol], 'redaccion_demanda')).status,403);
  assert.equal((await cambiar(cliente.mio, 'redaccion_demanda')).status,401);
  assert.equal((await cambiar(empleados.abogados, 'redaccion_demanda', {'Content-Type':'application/json'})).status,403);
  assert.equal((await cambiar(empleados.abogados, 'documentacion_completa')).status,400);
  const respuestaCambio = await cambiar(empleados.abogados, 'redaccion_demanda');
  assert.equal(respuestaCambio.status,200);
  assert.equal((await respuestaCambio.json()).seguimiento.etiquetaEquipo,'Redacción de demanda');
  assert.equal((await cambiar(empleados.admin, 'demanda_presentada')).status,409);
  const nuevo = await perfil('mio');
  assert.equal(nuevo.fase.label,'Redacción de demanda');
  assert.ok(nuevo.fase.actualizado);
  assert.equal(nuevo.pagos.pagado,150);
  assert.doesNotMatch(JSON.stringify(nuevo), /MARCA ETAPA INTERNA|MARCA NOTA DE COBRO|MARCA COMENTARIO EQUIPO|Ajeno ficticio/);
  assert.equal((await perfil('otro')).fase.label, 'Recopilación de documentación');
  assert.equal((await perfil('completo')).fase.label, 'Documentación completa');
  const aud = JSON.parse(cli(`const d=require('./db'); console.log(JSON.stringify(d.db.prepare("SELECT actor,detalle FROM auditoria WHERE accion='fase_cambiada'").all()));`));
  assert.deepEqual(aud,[{actor:'abogados@example.invalid',detalle:'redaccion_demanda'}]);
});
