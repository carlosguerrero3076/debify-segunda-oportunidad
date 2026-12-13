const {test}=require('node:test');const a=require('node:assert/strict');const fs=require('node:fs');const {spawn,execFileSync}=require('node:child_process');const {once}=require('node:events');const net=require('node:net');const path=require('node:path');
test('cola de demandas usa validación exacta, respeta roles y refleja cambios de fase sin exponer tokens',async t=>{
 const socket=net.createServer();await new Promise(r=>socket.listen(0,'127.0.0.1',r));const port=socket.address().port;await new Promise(r=>socket.close(r));
 const base=`http://127.0.0.1:${port}`,root=path.resolve(__dirname,'..'),dir=fs.mkdtempSync('/tmp/debify-demandas-');const env={PORT:String(port),BASE_URL:base,STORAGE_DIR:dir};
 const ids=JSON.parse(execFileSync(process.execPath,['-e',`const d=require('./db'),a=require('./lib/auth');for(const rol of ['abogados','abogados2','ventas','documental','admin'])d.crearEmpleado({email:rol+'@example.invalid',nombre:rol,rol:rol==='abogados2'?'abogados':rol,pass_hash:a.hashPassword('Ensayo local 2398'),debe_cambiar:0},'prueba');const ids={};for(const k of ['listo','aportado','redaccion','presentado','rechazado'])ids[k]=d.crearExpediente({nombre:k,email:k+'@example.invalid',abogado:k==='listo'?'Abogada ficticia 1':'Abogado ficticio 2'}).id;for(const k of ['listo','aportado','rechazado'])for(const i of d.getChecklist().flatMap(b=>b.items).filter(i=>i.obligatorio)){d.upsertRespuesta(ids[k],i.id,{estado:'aportado',valor_texto:'ensayo'});if(k!=='aportado')d.validarRespuesta(ids[k],i.id,'ensayo');}const primero=d.getChecklist().flatMap(b=>b.items).find(i=>i.obligatorio);d.upsertRespuesta(ids.rechazado,primero.id,{estado:'rechazado',motivo_rechazo:'ensayo'});d.actualizarFase(ids.redaccion,'redaccion_demanda');d.actualizarFase(ids.presentado,'demanda_presentada');const ev=d.db.prepare('INSERT INTO auditoria(expediente_id,actor,accion,created_at) VALUES(?,?,?,?)'),ago=n=>new Date(Date.now()-n*86400000-60000).toISOString();ev.run(ids.listo,'cliente','documento_subido',ago(9));ev.run(ids.listo,'cliente','documento_subido',ago(3));ev.run(ids.listo,'cliente','campo_respondido',ago(0));ev.run(ids.listo,'documental','item_validado',ago(0));ev.run(ids.aportado,'cliente','campo_respondido',ago(0));ev.run(ids.aportado,'documental','documento_subido',ago(0));ev.run(ids.redaccion,'cliente','documento_subido',ago(-2));console.log(JSON.stringify(ids));`],{env,cwd:root,encoding:'utf8'}));
 const app=spawn(process.execPath,['server.js'],{env,cwd:root});t.after(async()=>{if(app.exitCode===null&&app.signalCode===null){const c=once(app,'exit');app.kill();await c;}fs.rmSync(dir,{force:true,recursive:true});});
 for(let i=0;i<70;i++){try{if((await fetch(base+'/api/auth/estado')).ok)break;}catch{}await new Promise(r=>setTimeout(r,25));}
 const post={method:'POST',headers:{'Content-Type':'application/json','X-Requested-With':'debify'}};
 const cookie=async rol=>{const x=await fetch(base+'/api/auth/login',{...post,body:JSON.stringify({email:rol+'@example.invalid',password:'Ensayo local 2398'})});a.equal(x.status,200);return x.headers.get('set-cookie').split(';')[0];};
 const ruta=base+'/api/admin/preparar-demandas';const get=c=>fetch(ruta,{headers:c?{Cookie:c}:{}});
 a.equal((await get()).status,401);a.equal((await get(await cookie('ventas'))).status,403);a.equal((await get(await cookie('documental'))).status,403);
 const c=await cookie('abogados');let res=await get(c);a.equal(res.status,200);a.equal(res.headers.get('cache-control'),'no-store');let {filas}=await res.json();a.deepEqual(filas.map(f=>f.id).sort(),[ids.listo,ids.redaccion].sort());a.deepEqual(Object.keys(filas[0]).sort(),['abogado','codigo','estado','id','nombre','total','validado']);a.equal(filas.find(f=>f.id===ids.listo).estado,'lista');
 for (const rol of ['abogados','abogados2']) {
  const ck=await cookie(rol);
  const lista=await fetch(base+'/api/admin/abogados',{headers:{Cookie:ck}}).then(x=>x.json());
  const cola=await get(ck).then(x=>x.json());
  a.deepEqual(cola.filas.map(x=>x.id).sort(),[ids.listo,ids.redaccion].sort());
  for (const fila of cola.filas) {
   const anterior=lista.expedientes.find(x=>x.id===fila.id);a.ok(anterior);a.equal(fila.abogado,anterior.abogado);
   a.equal((await fetch(base+'/api/admin/expedientes/'+fila.id,{headers:{Cookie:ck}})).status,200);
  }
 }
 const req=(ruta,ck,method='GET',body)=>fetch(base+'/api/admin'+ruta,{method,headers:{...post.headers,Cookie:ck},...(body===undefined?{}:{body:JSON.stringify(body)})});
 for (const rol of ['abogados','documental']) {
   const ck=await cookie(rol);
   const lista=await req('/documental',ck); a.equal(lista.status,200);
   const lectura=await lista.clone().json();const dia=id=>lectura.expedientes.find(x=>x.id===id).diasSinSubirDebify;a.equal(dia(ids.listo),3);a.equal(dia(ids.aportado),null);a.equal(dia(ids.redaccion),null);
   a.deepEqual(Object.keys((await lista.json()).expedientes[0]).sort(),['avanceDocumental','codigo',...(rol==='documental'?['consultasCliente']:[]),'diasSinSubirDebify','email','estado','fase','id','nombre']);
   for(const ruta of ['/expedientes','/config','/impagos','/sync','/empleados',`/expedientes/${ids.listo}/propuestas`,`/expedientes/${ids.listo}/impagos`,`/expedientes/${ids.listo}/perfil-cliente`]) a.equal((await req(ruta,ck)).status,403,`${rol} ${ruta}`);
   a.equal((await req('/expedientes',ck,'POST',{nombre:'Alta ficticia',email:'alta@example.invalid'})).status,rol==='documental'?201:403);
   a.equal((await req(`/expedientes/${ids.listo}`,ck)).status,200);
   a.equal((await req('/abogados',ck)).status,rol==='abogados'?200:403);
   if(rol==='documental') {
     a.equal((await req(`/expedientes/${ids.listo}/fase`,ck,'PUT',{fase:'demanda_presentada'})).status,403);
     a.equal((await req(`/expedientes/${ids.listo}/datos-cliente`,ck,'PUT',{dni:'NO DEBE GUARDARSE'})).status,403);
   }
 }
 const admin=await cookie('admin'), ventas=await cookie('ventas');
 for(const ruta of ['/abogados','/documental','/expedientes','/impagos','/config','/empleados',`/expedientes/${ids.listo}/propuestas`]) a.equal((await req(ruta,admin)).status,200,ruta);
 for(const ruta of ['/documental','/expedientes','/impagos',`/expedientes/${ids.listo}/propuestas`]) a.equal((await req(ruta,ventas)).status,200,ruta);
 a.equal((await req('/abogados',ventas)).status,403);
 const change=await fetch(base+`/api/admin/expedientes/${ids.listo}/fase`,{...post,method:'PUT',headers:{...post.headers,Cookie:c},body:JSON.stringify({fase:'redaccion_demanda'})});a.equal(change.status,200);({filas}=await (await get(c)).json());a.equal(filas.find(f=>f.id===ids.listo).estado,'redaccion');
});
