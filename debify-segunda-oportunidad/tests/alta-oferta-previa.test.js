const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {spawn,execFileSync}=require('node:child_process');
const {once}=require('node:events');
const net=require('node:net');
const path=require('node:path');
test('aceptación al alta exige intención y oferta inequívoca y no acredita firma',async t=>{
 const sock=net.createServer();await new Promise(r=>sock.listen(0,'127.0.0.1',r));const port=sock.address().port;await new Promise(r=>sock.close(r));
 const root=path.resolve(__dirname,'..'),dir=fs.mkdtempSync('/tmp/debify-oferta-simulada-');const base=`http://127.0.0.1:${port}`,buzon=path.join(dir,'correo.jsonl'),env={PORT:String(port),BASE_URL:base,STORAGE_DIR:dir,BUZON_PRUEBA:buzon,RESEND_API_KEY:'simulado'};
 const node=(s)=>execFileSync(process.execPath,['-e',s],{env,cwd:root,encoding:'utf8'});
 node(`const d=require('./db'),a=require('./lib/auth');for(const rol of ['admin','ventas','documental','abogados'])d.crearEmpleado({email:rol+'@example.invalid',nombre:rol,rol,pass_hash:a.hashPassword('Ensayo local 2398'),debe_cambiar:0},'ensayo');for(const [f,r] of [['parallel','OFERTA-123'],['claude','OFERTA-123']])d.db.prepare('INSERT INTO ofertas_previas(fuente,referencia,enviada_at) VALUES(?,?,?)').run(f,r,new Date().toISOString())`);
 const app=spawn(process.execPath,['--require','./tests/fixtures/resend-falso.cjs','server.js'],{env,cwd:root});t.after(async()=>{if(app.exitCode===null&&app.signalCode===null){const end=once(app,'exit');app.kill();await end}fs.rmSync(dir,{recursive:true,force:true});});
 for(let i=0;i<100;i++){try{if((await fetch(base+'/api/auth/estado')).ok)break;}catch{}await new Promise(r=>setTimeout(r,25));}
 const headers={'Content-Type':'application/json','X-Requested-With':'debify'};const post=(p,j,cookie)=>fetch(base+p,{method:'POST',headers:{...headers,...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(j)});
 const ck={};for(const rol of ['admin','ventas','documental','abogados']){const r=await post('/api/auth/login',{email:rol+'@example.invalid',password:'Ensayo local 2398'});assert.equal(r.status,200);ck[rol]=r.headers.get('set-cookie').split(';')[0];}
 const oferta={fuente_oferta:'parallel',ref_oferta:'OFERTA-123',confirma_pago_oferta:'si'};const alta=(rol,name,op={})=>post('/api/admin/expedientes',{nombre:name,email:name.toLowerCase()+'@example.invalid',...op},ck[rol]);
 assert.equal((await alta('documental','Denegada',oferta)).status,403);
 assert.equal((await alta('abogados','Denegada',oferta)).status,403);
 assert.equal((await alta('ventas','NoConfirmada',{...oferta,confirma_pago_oferta:''})).status,400);
 assert.equal((await alta('admin','ReferenciaAjena',{...oferta,ref_oferta:'NO-EXISTE'})).status,409);
 assert.equal((await alta('documental','AltaSinOferta')).status,201);
 assert.equal((await alta('ventas','AltaVerificada',oferta)).status,201);
 assert.equal((await alta('admin','AltaDuplicada',oferta)).status,409);
 const list=await fetch(base+'/api/admin/propuestas',{headers:{Cookie:ck.ventas}}).then(r=>r.json());
 assert.equal(list.propuestas.length,0);assert.equal(list.firmasDisponibles,false);assert.equal(list.aceptacionesManuales.length,1);
 assert.equal(list.aceptacionesManuales[0].fuente,'parallel');assert.equal(list.aceptacionesManuales[0].referencia,'OFERTA-123');assert.equal(list.aceptacionesManuales[0].nombre,'AltaVerificada');
 const snap=JSON.parse(node(`const d=require('./db');console.log(JSON.stringify({altas:d.db.prepare('SELECT nombre FROM expedientes ORDER BY nombre').all().map(r=>r.nombre),otra:d.db.prepare("SELECT expediente_id FROM ofertas_previas WHERE fuente='claude'").get().expediente_id,nota:d.db.prepare("SELECT count(*) AS n FROM auditoria WHERE accion='oferta_previa_aceptada'").get().n}));`));
 assert.deepEqual(snap,{altas:['AltaSinOferta','AltaVerificada'],otra:null,nota:1});
 const correos=fs.readFileSync(buzon,'utf8').trim().split('\n').map(x=>JSON.parse(x)).map(x=>x.to).flat().sort();assert.deepEqual(correos,['altasinoferta@example.invalid','altaverificada@example.invalid']);
});

test('el registro de Honorarios conserva el ID, el borrador vacío y un único intento por propuesta',async t=>{
 const sock=net.createServer();await new Promise(r=>sock.listen(0,'127.0.0.1',r));const port=sock.address().port;await new Promise(r=>sock.close(r));
 const root=path.resolve(__dirname,'..'),dir=fs.mkdtempSync('/tmp/debify-honorarios-flujo-');const base=`http://127.0.0.1:${port}`,buzon=path.join(dir,'correo.jsonl'),env={PORT:String(port),BASE_URL:base,STORAGE_DIR:dir,BUZON_PRUEBA:buzon,RESEND_API_KEY:'simulado',DESTINO_FALLIDO:'fallo@example.invalid'};
 const node=(s)=>execFileSync(process.execPath,['-e',s],{env,cwd:root,encoding:'utf8'});
 node(`const d=require('./db'),a=require('./lib/auth');for(const rol of ['admin','ventas','abogados','documental'])d.crearEmpleado({email:rol+'@example.invalid',nombre:rol,rol,pass_hash:a.hashPassword('Ensayo local 2398'),debe_cambiar:0},'ensayo');for(const correo of ['cliente','fallo'])d.crearExpediente({nombre:'Ensayo '+correo,email:correo+'@example.invalid'});`);
 const app=spawn(process.execPath,['--require','./tests/fixtures/resend-falso.cjs','server.js'],{env,cwd:root});t.after(async()=>{if(app.exitCode===null&&app.signalCode===null){const end=once(app,'exit');app.kill();await end}fs.rmSync(dir,{recursive:true,force:true});});
 for(let i=0;i<100;i++){try{if((await fetch(base+'/api/auth/estado')).ok)break;}catch{}await new Promise(r=>setTimeout(r,25));}
 const call=(p,method='GET',j,cookie)=>fetch(base+p,{method,headers:{'Content-Type':'application/json','X-Requested-With':'debify',...(cookie?{Cookie:cookie}:{})},...(j?{body:JSON.stringify(j)}:{})});
 const login=async rol=>(await call('/api/auth/login','POST',{email:rol+'@example.invalid',password:'Ensayo local 2398'})).headers.get('set-cookie').split(';')[0];
 const cookie=await login('ventas'), otro=await login('abogados'), ruta='/api/admin/propuestas', uuid=require('node:crypto').randomUUID;
 const clave=uuid(), crear=()=>call(ruta,'POST',{clave},cookie).then(r=>r.json());
 const [a,b]=await Promise.all([crear(),crear()]);assert.equal(a.propuesta.id,b.propuesta.id);assert.equal(a.propuesta.texto,'');assert.equal(a.propuesta.expediente_id,null);assert.equal(a.propuesta.estado_envio,'borrador');assert.equal(a.propuesta.token,undefined);
 const uri=ruta+'/'+a.propuesta.id;assert.equal((await call(uri,'GET',null,otro)).status,403);
 assert.equal((await call(uri+'/detalle','GET',null,cookie)).status,404);
 const desdeOtra=await call(ruta,'GET',null,await login('ventas')).then(r=>r.json());assert.deepEqual(desdeOtra.propuestas.map(p=>p.id),[a.propuesta.id]);assert.equal(desdeOtra.propuestas[0].enviada_at,null);
 const enviar=(path,correo,revision=0)=>call(path+'/enviar','POST',{email_confirmado:correo,revision},cookie);
 assert.equal((await enviar(uri,'cliente@example.invalid')).status,400);assert.equal(fs.existsSync(buzon),false);
 const update=await call(uri,'PUT',{revision:0,expediente_id:1,tipo:'libre',texto:'Propuesta de ensayo'},cookie).then(r=>r.json());assert.equal(update.propuesta.id,a.propuesta.id);
 assert.equal((await enviar(uri,'equivocado@example.invalid',1)).status,400);
 assert.equal((await enviar(uri,'cliente@example.invalid',0)).status,409);
 await Promise.all([enviar(uri,'cliente@example.invalid',1),enviar(uri,'cliente@example.invalid',1)]);
 const ok=await enviar(uri,'cliente@example.invalid').then(r=>r.json());assert.equal(ok.estado_envio,'confirmado');
 assert.equal((await call(uri,'GET',null,cookie)).status,404);
 const detalleUri=uri+'/detalle';
 for(const autorizado of [cookie,await login('admin')]){
   const r=await call(detalleUri,'GET',null,autorizado);
   assert.equal(r.status,200);
   const payload=await r.json();
   assert.deepEqual(Object.keys(payload.propuesta).sort(),['aceptada_at','estado','texto']);
   assert.equal(payload.propuesta.texto,'Propuesta de ensayo');
   assert.equal(payload.propuesta.aceptada_at,null);
 }
 for(const [c,code] of [[otro,403],[await login('documental'),403],[undefined,401]]){
   const r=await call(detalleUri,'GET',null,c);
   assert.equal(r.status,code);
   assert.equal((await r.json()).propuesta,undefined);
 }
 const bad=await call(ruta,'POST',{clave:uuid(),expediente_id:2,tipo:'libre',texto:'Propuesta de ensayo fallida'},cookie).then(r=>r.json());const uriBad=ruta+'/'+bad.propuesta.id;
 const fail=await enviar(uriBad,'fallo@example.invalid').then(r=>r.json());assert.equal(fail.estado_envio,'no_confirmado');assert.equal(fail.link,undefined);assert.equal((await enviar(uriBad,'fallo@example.invalid').then(r=>r.json())).estado_envio,'no_confirmado');
 const mails=fs.readFileSync(buzon,'utf8').trim().split('\n').map(s=>JSON.parse(s).to[0]);assert.deepEqual(mails,['cliente@example.invalid','fallo@example.invalid']);
 const rows=(await call(ruta,'GET',null,cookie).then(r=>r.json())).propuestas;assert.equal(rows.length,2);assert.ok(rows.find(p=>p.id===a.propuesta.id).enviada_at);assert.equal(rows.find(p=>p.id===bad.propuesta.id).enviada_at,null);
});

test('la migración conserva historial, enlaces, referencias y secuencia de la base anterior',t=>{
 const dir=fs.mkdtempSync('/tmp/debify-migracion-honorarios-'),root=path.resolve(__dirname,'..'),env={...process.env,STORAGE_DIR:dir};t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const run=s=>execFileSync(process.execPath,['-e',s],{env,cwd:root,encoding:'utf8'});
 const legacy=`CREATE TABLE IF NOT EXISTS propuestas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  expediente_id INTEGER NOT NULL REFERENCES expedientes(id) ON DELETE CASCADE,
  texto TEXT NOT NULL,
  token TEXT UNIQUE NOT NULL,
  estado TEXT NOT NULL DEFAULT 'enviada' CHECK(estado IN ('enviada','aceptada')),
  enviada_at TEXT NOT NULL,
  aceptada_at TEXT,
  aceptada_nombre TEXT,
  aceptada_ip TEXT
);`;
 const antes=JSON.parse(run(`const d=require('./db');const ex=d.crearExpediente({nombre:'Local legado',email:'antiguo@example.invalid'});d.db.exec('DROP TABLE propuestas;'+${JSON.stringify(legacy)}+' ALTER TABLE propuestas ADD COLUMN tipo TEXT;');const ins=d.db.prepare("INSERT INTO propuestas(expediente_id,texto,token,estado,enviada_at,aceptada_at,aceptada_nombre,aceptada_ip,tipo) VALUES(?,?,?,?,?,?,?,?,?)");ins.run(ex.id,'original','token-a','aceptada','2026-12-09','2026-12-10','Ensayo','127.0.0.1','libre');ins.run(ex.id,'segunda','token-b','enviada','2026-12-09',null,null,null,'libre');ins.run(ex.id,'tercera','token-c','enviada','2026-12-09',null,null,null,'libre');d.db.prepare('DELETE FROM propuestas WHERE id=3').run();console.log(JSON.stringify(d.db.prepare('SELECT * FROM propuestas ORDER BY id').all()));`));
 const res=JSON.parse(run(`const d=require('./db');const filas=d.db.prepare('SELECT * FROM propuestas ORDER BY id').all();const alta=d.db.prepare("INSERT INTO propuestas (texto,token,creada_at,estado_envio) VALUES ('','solo-test',CURRENT_TIMESTAMP,'borrador')").run();console.log(JSON.stringify({filas,id:Number(alta.lastInsertRowid),fk:d.db.prepare('PRAGMA foreign_key_check').all(),integridad:d.db.prepare('PRAGMA quick_check').get().quick_check}));`));
 assert.equal(res.integridad,'ok');assert.deepEqual(res.fk,[]);assert.equal(res.id,4);assert.equal(res.filas.length,2);
 for(const [i,fila] of res.filas.entries()){assert.equal(fila.estado_envio,'legado');assert.equal(fila.creada_at,antes[i].enviada_at);assert.deepEqual(Object.fromEntries(Object.keys(antes[i]).map(k=>[k,fila[k]])),antes[i]);}
 const retro=JSON.parse(run(`const d=require('./db');const id=d.db.prepare("INSERT INTO propuestas(expediente_id,texto,token,estado,enviada_at,tipo) VALUES(1,'compatibilidad','token-retro','enviada',CURRENT_TIMESTAMP,'libre')").run().lastInsertRowid;console.log(JSON.stringify(d.getPropuestaPorId(id)));`));
 assert.equal(retro.id,5);assert.equal(retro.estado_envio,'legado');assert.ok(retro.token);assert.ok(retro.enviada_at);

});
