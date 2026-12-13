const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const net = require('node:net');
const raiz = path.join(__dirname, '..');

test('las dudas del cliente solo llegan a su expediente y al personal autorizado de Documental', async t => {
  const sock = net.createServer();
  await new Promise(r => sock.listen(0, '127.0.0.1', r));
  const port = sock.address().port;
  await new Promise(r => sock.close(r));
  const base = `http://127.0.0.1:${port}`;
  const dir = mkdtempSync(path.join(tmpdir(), 'debify-mensajes-test-'));
  const env = {PORT:String(port), BASE_URL:base, STORAGE_DIR:dir};
  const {a,b} = JSON.parse(execFileSync(process.execPath, ['-e', `
    const d=require('./db'), auth=require('./lib/auth');
    for (const rol of ['admin','documental','abogados','ventas']) {
      d.crearEmpleado({email:rol+'@example.invalid',nombre:rol,rol,pass_hash:auth.hashPassword('Prueba local 2026'),debe_cambiar:0},'test');
    }
    const a=d.crearExpediente({nombre:'Caso ficticio A',email:'misma@example.invalid'});
    const b=d.crearExpediente({nombre:'Caso ficticio B',email:'misma@example.invalid'});
    d.crearComentario(a.id,'equipo','Nota interna de prueba');
    console.log(JSON.stringify({a,b}));
  `], {env,cwd:raiz}).toString());
  const app = spawn(process.execPath,['server.js'],{env,cwd:raiz});
  t.after(async () => {
    if (app.exitCode === null && app.signalCode === null) { const closed=once(app,'exit');app.kill();await closed; }
    rmSync(dir,{recursive:true,force:true});
  });
  for (let i=0;i<50;i++) { try {if ((await fetch(base+'/api/auth/estado')).ok) break;} catch {} await new Promise(r=>setTimeout(r,20)); }
  const client = ex => `/api/cliente/${ex.token}/mensajes-documental`;
  const staff = ex => `/api/admin/expedientes/${ex.id}/mensajes-documental`;
  const invoke = (url,{body,auth,csrf=true}={}) => fetch(base+url,{
    method:body === undefined ? 'GET':'POST',
    headers:{...(body === undefined ? {} : {'Content-Type':'application/json',...(csrf?{'X-Requested-With':'debify'}:{})}), ...(auth?{Cookie:auth}:{})},
    body:body === undefined ? undefined : JSON.stringify(body),
  });
  const login = async rol => {
    const r = await invoke('/api/auth/login',{body:{email:rol+'@example.invalid',password:'Prueba local 2026'}});
    assert.equal(r.status,200);return r.headers.get('set-cookie').split(';')[0];
  };
  const msg = '¿Puedo adjuntar el justificante en dos PDF?\nAclaración: «2026». <b>Texto</b>';
  assert.equal((await invoke(client(a),{body:{texto:'   '}})).status,400);
  assert.equal((await invoke(client(a),{body:{texto:'a'.repeat(2001)}})).status,400);
  assert.equal((await invoke(client(a),{body:{texto:msg},csrf:false})).status,403);
  const post = await invoke(client(a),{body:{texto:`  ${msg}  `,expediente_id:b.id,autor:'Equipo'}});
  assert.equal(post.status,201);
  const {mensaje} = await post.json();
  assert.equal(mensaje.texto,msg);
  assert.deepEqual(Object.keys(mensaje).sort(),['created_at','id','texto']);
  const own = await invoke(client(a));
  assert.match(own.headers.get('cache-control'),/no-store/);
  assert.deepEqual(await own.json(),{mensajes:[mensaje]});
  assert.deepEqual(await invoke(client(b)).then(r=>r.json()),{mensajes:[]});
  assert.equal((await invoke(client({token:'no-valido'}))).status,404);
  assert.equal((await invoke(staff(a))).status,401);

  for (const rol of ['admin','documental','abogados','ventas']) {
    const auth = await login(rol);
    const visible = ['admin','documental'].includes(rol);
    const response = await invoke(staff(a),{auth});
    assert.equal(response.status,visible ? 200 : 403,rol);
    if (visible) {
      const data = await response.json();
      assert.deepEqual(data,{mensajes:[mensaje]});
      assert.deepEqual(await invoke(staff(b),{auth}).then(r=>r.json()),{mensajes:[]});
    }
    const {expedientes} = await invoke('/api/admin/documental',{auth}).then(r=>r.json());
    assert.equal(expedientes.find(e=>e.id===a.id).consultasCliente,visible ? 1 : undefined);
    assert.equal(expedientes.find(e=>e.id===b.id).consultasCliente,visible ? 0 : undefined);
  }
  const notas = await invoke(`/api/admin/expedientes/${a.id}/comentarios`,{auth:await login('admin')}).then(r=>r.json());
  assert.deepEqual(notas.comentarios.map(m=>m.texto),['Nota interna de prueba']);
});
