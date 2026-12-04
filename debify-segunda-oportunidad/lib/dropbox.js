// lib/dropbox.js
//
// Subida automática a Dropbox de la documentación de un expediente cuando la
// documental queda completa (100 % validado), como hacía Parallel.
//
// Sin dependencias: solo fetch (Node 22). Variables de entorno (Render):
//   DROPBOX_APP_KEY, DROPBOX_APP_SECRET, DROPBOX_REFRESH_TOKEN
//   DROPBOX_CARPETA   (opcional) carpeta raíz dentro de la app, por defecto "/Expedientes"
// Sin esas tres variables no hace nada (configurado() == false).
//
// La app de Dropbox es de tipo "carpeta de aplicación": solo ve su propia
// carpeta (Aplicaciones/Debify Documental). Los ficheros se suben con
// mode=overwrite, así repetir la subida no duplica nada.

const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');

const RAIZ_APP = path.join(__dirname, '..');

function configurado() {
  return !!(process.env.DROPBOX_APP_KEY && process.env.DROPBOX_APP_SECRET && process.env.DROPBOX_REFRESH_TOKEN);
}

let tokenCache = { valor: null, caduca: 0 };

async function obtenerToken() {
  if (tokenCache.valor && Date.now() < tokenCache.caduca - 60000) return tokenCache.valor;
  const basic = Buffer.from(`${process.env.DROPBOX_APP_KEY}:${process.env.DROPBOX_APP_SECRET}`).toString('base64');
  const r = await fetch('https://api.dropbox.com/oauth2/token', {
    method: 'POST',
    headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: process.env.DROPBOX_REFRESH_TOKEN }),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new Error(`Dropbox token: ${d.error_description || d.error || r.status}`);
  tokenCache = { valor: d.access_token, caduca: Date.now() + (d.expires_in || 14400) * 1000 };
  return tokenCache.valor;
}

// Dropbox-API-Arg va en una cabecera: los caracteres no ASCII se escapan.
function cabeceraArg(obj) {
  return JSON.stringify(obj).replace(/[\u007f-\uffff]/g, (c) => '\\u' + ('0000' + c.charCodeAt(0).toString(16)).slice(-4));
}

function limpiar(nombre) {
  return String(nombre || 'sin-nombre').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '_').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '') || 'sin-nombre';
}

function carpetaExpediente(exp) {
  const raiz = '/' + String(process.env.DROPBOX_CARPETA || '/Expedientes').replace(/^\/+|\/+$/g, '');
  return `${raiz}/${exp.id} - ${limpiar(exp.nombre)}`;
}

async function subirFichero(rutaDropbox, buffer) {
  const token = await obtenerToken();
  const r = await fetch('https://content.dropboxapi.com/2/files/upload', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/octet-stream',
      'Dropbox-API-Arg': cabeceraArg({ path: rutaDropbox, mode: 'overwrite', autorename: false, mute: true }),
    },
    body: buffer,
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error(`Dropbox subida ${r.status}: ${t.slice(0, 200)}`);
  }
}

// Sube todos los documentos de un expediente. Devuelve { subidos, fallidos, total }.
async function subirExpediente(exp) {
  const base = carpetaExpediente(exp);
  const respuestas = db.getRespuestasPorExpediente(exp.id).filter((r) => r.archivo_path);
  let subidos = 0;
  const fallidos = [];
  for (const r of respuestas) {
    const abs = path.join(RAIZ_APP, r.archivo_path);
    try {
      if (!fs.existsSync(abs)) throw new Error('fichero no encontrado en el servidor');
      await subirFichero(`${base}/${r.item_id}-${limpiar(r.archivo_nombre || path.basename(abs))}`, fs.readFileSync(abs));
      subidos += 1;
    } catch (err) {
      fallidos.push(`${r.archivo_nombre || r.archivo_path}: ${err.message}`);
    }
  }
  return { subidos, fallidos, total: respuestas.length, carpeta: base };
}

// Reserva + subida + registro. Seguro ante llamadas simultáneas y repetidas:
// solo sube una vez; si falla, libera la reserva y se reintenta en el repaso horario.
async function subirExpedienteCompleto(expedienteId) {
  if (!configurado()) return null;
  const exp = db.getExpedientePorId(expedienteId);
  if (!exp) return null;
  const hace30 = 'subiendo:' + new Date(Date.now() - 30 * 60000).toISOString();
  const r = db.db
    .prepare("UPDATE expedientes SET dropbox_subido_at = ? WHERE id = ? AND (dropbox_subido_at IS NULL OR (dropbox_subido_at LIKE 'subiendo:%' AND dropbox_subido_at < ?))")
    .run('subiendo:' + new Date().toISOString(), exp.id, hace30);
  if (!r.changes) return null;
  try {
    const res = await subirExpediente(exp);
    if (res.fallidos.length) {
      db.db.prepare('UPDATE expedientes SET dropbox_subido_at = NULL WHERE id = ?').run(exp.id);
      db.registrarAuditoria(exp.id, 'sistema', 'dropbox_error', `${res.subidos}/${res.total} subidos; fallo: ${res.fallidos.join(' | ').slice(0, 300)} (se reintentará)`);
      return { ...res, ok: false };
    }
    db.db.prepare('UPDATE expedientes SET dropbox_subido_at = ? WHERE id = ?').run(new Date().toISOString(), exp.id);
    db.registrarAuditoria(exp.id, 'sistema', 'dropbox_subido', `${res.subidos} documentos en ${res.carpeta}`);
    return { ...res, ok: true };
  } catch (err) {
    db.db.prepare('UPDATE expedientes SET dropbox_subido_at = NULL WHERE id = ?').run(exp.id);
    db.registrarAuditoria(exp.id, 'sistema', 'dropbox_error', `${String(err.message).slice(0, 300)} (se reintentará)`);
    return { ok: false, error: err.message };
  }
}

module.exports = { configurado, subirExpediente, subirExpedienteCompleto, carpetaExpediente, limpiar, cabeceraArg };
