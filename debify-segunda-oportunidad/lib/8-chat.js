'use strict';
const {db,nowIso,registrarAuditoria}=require('../db');
const canales=[['general','General','Noticias y anuncios del despacho.'],['urgente-abogados','Urgente Abogados','Coordinación urgente del equipo jurídico.'],['administracion-recobro','Administración Recobro','Coordinación de administración y recobro.'],['ventas','Ventas','Coordinación del equipo comercial.'],['formacion','Formación','Material y consultas de formación.'],['documental','Documental','Coordinación del equipo de documental.']];
const canalPorId=new Map(canales.map(([id,nombre,descripcion])=>[id,{id,nombre,descripcion}]));

db.exec(`
CREATE TABLE IF NOT EXISTS chat_miembros (
  canal TEXT NOT NULL,
  empleado_id INTEGER NOT NULL REFERENCES empleados(id) ON DELETE CASCADE,
  desde_id INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (canal,empleado_id)
);
CREATE TABLE IF NOT EXISTS chat_mensajes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversacion TEXT NOT NULL,
  autor_id INTEGER NOT NULL REFERENCES empleados(id),
  texto TEXT NOT NULL,
  clave TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(autor_id,clave)
);
CREATE INDEX IF NOT EXISTS chat_mensajes_conversacion ON chat_mensajes(conversacion,id);
CREATE TABLE IF NOT EXISTS chat_lecturas (
  empleado_id INTEGER NOT NULL REFERENCES empleados(id) ON DELETE CASCADE,
  conversacion TEXT NOT NULL,
  leido_id INTEGER NOT NULL,
  PRIMARY KEY(empleado_id,conversacion)
);`);

const canalClave=id=>`c:${id}`;
const dmClave=(a,b)=>`d:${Math.min(a,b)}:${Math.max(a,b)}`;
const persona=id=>db.prepare('SELECT id,nombre FROM empleados WHERE id=? AND activo=1').get(id);
const safeId=s=>/^\d+$/.test(s || '') && Number.isSafeInteger(Number(s)) && Number(s)>0 ? Number(s) : null;
function acceso(tipo,id,yo){
  if(tipo==='canales' && canalPorId.has(id)){
    const conv=canalClave(id);
    if(id==='general') return {conv,desde:0};
    const m=db.prepare('SELECT desde_id FROM chat_miembros WHERE canal=? AND empleado_id=?').get(id,yo.id);
    return m && {conv,desde:m.desde_id};
  }
  if(tipo==='directos'){
    const p=safeId(id);
    if(p && p!==yo.id && persona(p)) return {conv:dmClave(yo.id,p),desde:0};
  }
}
const sinLeer=(conv,desde,yo)=>db.prepare(`SELECT COUNT(*) AS n FROM chat_mensajes WHERE conversacion=? AND autor_id<>? AND id>max(?,coalesce((SELECT leido_id FROM chat_lecturas WHERE empleado_id=? AND conversacion=?),0))`).get(conv,yo.id,desde,yo.id,conv).n;
function indice(yo){
  const directos=db.prepare('SELECT id,nombre FROM empleados WHERE activo=1 AND id<>? ORDER BY nombre COLLATE NOCASE,id').all(yo.id).map(p=>({...p,sinLeer:sinLeer(dmClave(yo.id,p.id),0,yo)}));
  return {yo:yo.id,gestiona:(yo.roles||[yo.rol]).includes('admin'),canales:canales.flatMap(([id])=>{
    const c=acceso('canales',id,yo);
    return c ? [{...canalPorId.get(id),sinLeer:sinLeer(c.conv,c.desde,yo)}] : [];
  }),directos};
}
const error=(status,error)=>({status,data:{error}});
const ok=(data,status=200)=>({status,data});
async function ruta(req,url,sub,yo,leer){
  const [raiz,tipo,id,accion]=sub, method=req.method;
  if(raiz!=='chat' || yo.via!=='sesion' || !yo.id) return error(403,'Usa tu cuenta individual de Debify.');
  if(sub.length===1 && method==='GET') return ok(indice(yo));
  if(tipo==='miembros'){
    if(!(yo.roles||[yo.rol]).includes('admin')) return error(403,'Solo Administración gestiona miembros.');
    if(sub.length===2 && method==='GET') return ok({canales:canales.filter(([k])=>k!=='general').map(([k])=>({...canalPorId.get(k),miembros:db.prepare('SELECT m.empleado_id AS id FROM chat_miembros m JOIN empleados e ON e.id=m.empleado_id AND e.activo=1 WHERE m.canal=? ORDER BY m.empleado_id').all(k).map(x=>x.id)})),personas:db.prepare('SELECT id,nombre,rol FROM empleados WHERE activo=1 ORDER BY nombre COLLATE NOCASE,id').all()});
    if(sub.length!==4 || id==='general' || !canalPorId.has(id) || !['PUT','DELETE'].includes(method)) return error(404,'Esta opción no existe.');
    const p=safeId(accion);
    if(!p || (method==='PUT' && !persona(p))) return error(404,'Ese empleado no está disponible.');
    const r=method==='PUT' ? db.prepare(`INSERT OR IGNORE INTO chat_miembros(canal,empleado_id,desde_id) VALUES(?,?,coalesce((SELECT max(id) FROM chat_mensajes WHERE conversacion=?),0))`).run(id,p,canalClave(id)) : db.prepare('DELETE FROM chat_miembros WHERE canal=? AND empleado_id=?').run(id,p);
    if(r.changes) registrarAuditoria(0,yo.email,method==='PUT'?'chat_canal_alta':'chat_canal_baja',`${id}: empleado ${p}`);
    return ok({guardado:true});
  }
  if(sub.length!==4 || !['mensajes','lectura'].includes(accion)) return error(404,'Esta opción no existe.');
  if(!acceso(tipo,id,yo)) return error(404,'Conversación no disponible.');
  if(accion==='mensajes' && method==='GET'){
    const {conv,desde}=acceso(tipo,id,yo);
    const antes=safeId(url.searchParams.get('antes')), despues=safeId(url.searchParams.get('despues'));
    const base=`SELECT m.id,m.autor_id AS autor,m.texto,m.created_at AS fecha,e.nombre FROM chat_mensajes m JOIN empleados e ON e.id=m.autor_id WHERE m.conversacion=? AND m.id>?`;
    const filas=despues ? db.prepare(base+' ORDER BY m.id ASC LIMIT 51').all(conv,Math.max(desde,despues)) : antes ? db.prepare(base+' AND m.id<? ORDER BY m.id DESC LIMIT 51').all(conv,desde,antes) : db.prepare(base+' ORDER BY m.id DESC LIMIT 51').all(conv,desde);
    const mensajes=filas.slice(0,50); if(!despues) mensajes.reverse();
    return ok({mensajes,mas:filas.length>50});
  }
  if(!((accion==='mensajes' && method==='POST') || (accion==='lectura' && method==='PUT'))) return error(404,'Esta opción no existe.');
  const datos=await leer(req,32*1024);
  // Comprobar de nuevo tras leer el cuerpo: una baja puede ocurrir durante la subida.
  const c=acceso(tipo,id,yo);
  if(!c || !persona(yo.id)) return error(404,'Conversación no disponible.');
  if(accion==='lectura'){
    const n=safeId(String(datos?.id ?? ''));
    if(!n || n<=c.desde || !db.prepare('SELECT 1 FROM chat_mensajes WHERE id=? AND conversacion=?').get(n,c.conv)) return error(400,'Mensaje no válido.');
    db.prepare(`INSERT INTO chat_lecturas VALUES(?,?,?) ON CONFLICT(empleado_id,conversacion) DO UPDATE SET leido_id=max(leido_id,excluded.leido_id)`).run(yo.id,c.conv,n);
    return ok({guardado:true});
  }
  const texto=typeof datos?.texto==='string'?datos.texto.trim():'';
  const clave=typeof datos?.clave==='string'?datos.clave:'';
  if(!texto || [...texto].length>2000 || !/^[a-zA-Z0-9_-]{16,64}$/.test(clave)) return error(400,'Escribe un mensaje de hasta 2.000 caracteres.');
  const anterior=db.prepare('SELECT id,conversacion,texto FROM chat_mensajes WHERE autor_id=? AND clave=?').get(yo.id,clave);
  if(anterior) return anterior.conversacion===c.conv && anterior.texto===texto ? ok({id:anterior.id}) : error(409,'Ese envío ya se usó para otro mensaje.');
  const r=db.prepare('INSERT INTO chat_mensajes(conversacion,autor_id,texto,clave,created_at) VALUES(?,?,?,?,?)').run(c.conv,yo.id,texto,clave,nowIso());
  return ok({id:Number(r.lastInsertRowid)},201);
}
module.exports={ruta};

