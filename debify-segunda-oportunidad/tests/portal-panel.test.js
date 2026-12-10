const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, rmSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const net = require('node:net');
const raiz = path.join(__dirname, '..');

test('el portal muestra solo presupuestos aceptados del expediente e impide abrir copias ajenas', async (t) => {
  const s = net.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  const base = `http://127.0.0.1:${port}`;
  const dir = mkdtempSync(path.join(tmpdir(), 'debify-panel-test-'));
  const env = {PORT:String(port), BASE_URL:base, STORAGE_DIR:dir, SYNC_KEY:'solo-pruebas-aisladas'};
  const casos = JSON.parse(execFileSync(process.execPath, ['-e', `const d=require('./db');
    const a=d.crearExpediente({nombre:'Demo propio',email:'prueba@example.invalid',codigo:'DEBDEMO1'});
    const b=d.crearExpediente({nombre:'Demo ajeno',email:'otro@example.invalid',codigo:'DEBDEMO2'});
    const c=d.crearExpediente({nombre:'Demo mismo correo',email:a.email,codigo:'DEBDEMO3'});
    const x=d.crearPropuesta(a.id,'Aceptación ficticia <script>no ejecutar</script>');
    const y=d.crearPropuesta(a.id,'Presupuesto sin aceptar');
    const z=d.crearPropuesta(b.id,'Presupuesto ajeno');
    d.aceptarPropuesta(x.token,{nombre:'Titular ficticio',ip:'127.0.0.1'});
    d.aceptarPropuesta(z.token,{nombre:'Otra persona ficticia'});
    console.log(JSON.stringify({a,b,c,x,y,z}));`], { env, cwd:raiz }).toString());
  const app = spawn(process.execPath, ['server.js'], {env,cwd:raiz});
  t.after(async () => {
    if (app.exitCode === null && app.signalCode === null) { const closed=once(app,'exit');app.kill();await closed; }
    rmSync(dir,{recursive:true,force:true});
  });
  for (let i=0;i<50;i++) { try {if ((await fetch(base+'/api/auth/estado')).ok) break;} catch {} await new Promise((r)=>setTimeout(r,20)); }
  const opts = {method:'POST', headers:{'Content-Type':'application/json','X-Requested-With':'debify'}};
  const sync = async (bearer) => fetch(base+'/api/sync/panel', {...opts,headers:{...opts.headers,...(bearer?{Authorization:`Bearer ${bearer}`}:{})},body:JSON.stringify({filas:[
    { codigo:'DEBDEMO1', email:casos.a.email, fase:'Proceso en marcha', pagado:250, debe:150, total:400,
      proxima_cuota:'15/01/2027 · 75 €', proximos_pasos:['Revisar el justificante ficticio.'] },
    { codigo:'DEBDEMO3', email:casos.b.email, fase:'No debe mostrarse', pagado:888, debe:888 },
  ]})});
  assert.equal((await sync()).status,401);
  const aceptado = await sync(env.SYNC_KEY);
  assert.equal(aceptado.status,200);
  const resultado = await aceptado.json();
  assert.equal(resultado.recibidos,2);
  assert.equal(resultado.creados,2);
  const cookieDe = async (ex) => {
    const r=await fetch(base+'/api/portal/desde-enlace',{...opts,body:JSON.stringify({token:ex.token})});
    assert.equal(r.status,200); return r.headers.get('set-cookie').split(';')[0];
  };
  const cookie=await cookieDe(casos.a);
  const get=(ruta, cook=cookie)=>fetch(base+ruta,{headers:cook?{Cookie:cook}:{}});
  const yo=await get('/api/portal/yo');
  assert.equal(yo.status,200);
  const {expedientes}=await yo.json();
  assert.equal(expedientes.length,1);
  const p=expedientes[0];
  assert.deepEqual(p.propuestas.map((x)=>x.id),[casos.x.id]);
  assert.equal(p.fase.label,'Proceso en marcha');
  assert.deepEqual(
    [p.pagos.pagado,p.pagos.pendiente,p.pagos.total,p.pagos.proximaCuota],
    [250,150,400,'15/01/2027 · 75 €'],
  );
  assert.ok(p.pagos.actualizado);
  assert.ok(p.proximosPasos.includes('Revisar el justificante ficticio.'));
  const ajeno=await get('/api/portal/yo',await cookieDe(casos.b)).then(r=>r.json());
  assert.equal(ajeno.expedientes[0].pagos,null);
  const otroMismo=await get('/api/portal/yo',await cookieDe(casos.c)).then(r=>r.json());
  assert.equal(otroMismo.expedientes[0].pagos,null);
  assert.notEqual(otroMismo.expedientes[0].fase.label,'No debe mostrarse');
  const ver=(a,b,cook=cookie)=>get(`/api/portal/presupuesto/${a}/${b}`,cook);
  assert.equal((await ver(casos.a.id,casos.x.id,'')).status,401);
  assert.equal((await ver(casos.a.id,casos.y.id)).status,404);
  assert.equal((await ver(casos.b.id,casos.z.id)).status,404);
  assert.equal((await ver(casos.a.id,casos.z.id)).status,404);
  const propia=await ver(casos.a.id,casos.x.id);
  assert.equal(propia.status,200);
  assert.match(propia.headers.get('cache-control'),/no-store/);
  const {propuesta}=await propia.json();
  assert.deepEqual(Object.keys(propuesta).sort(),['aceptada_at','aceptada_nombre','texto']);
  assert.equal(propuesta.texto,'Aceptación ficticia <script>no ejecutar</script>');
  assert.equal(readFileSync(path.join(raiz,'public/portal/index.html'),'utf8').includes('Acceso privado de clientes'),true);
});
