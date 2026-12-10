// lib/mailer.js
//
// Envio de notificaciones por email a traves de Resend (resend.com).
// Usa solo "fetch" nativo de Node (>=18), sin instalar el SDK de Resend,
// para no depender de npm en el servidor.
//
// Variables de entorno:
//   RESEND_API_KEY  - clave de API de Resend (obligatoria para envio real)
//   EMAIL_FROM      - remitente, ej. "Debify <notificaciones@debify.es>"
//                     Mientras el dominio de Debify no este verificado en
//                     Resend, hay que usar el remitente de pruebas
//                     "onboarding@resend.dev" (Resend solo entrega, en ese
//                     caso, al email con el que os registrasteis en Resend).
//
// Si RESEND_API_KEY no esta configurada, cae al modo simulado anterior
// (log en consola + data/emails.log) para poder seguir probando sin clave.

const fs = require('node:fs');
const path = require('node:path');

// IMPORTANTE - PERSISTENCIA: usa STORAGE_DIR (Disco persistente en Render)
// si esta definida, igual que db.js y server.js, para que el log de emails
// tambien sobreviva a los reinicios del servicio.
const STORAGE_DIR = process.env.STORAGE_DIR || path.join(__dirname, '..');
const LOG_DIR = path.join(STORAGE_DIR, 'data');
if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });
const LOG_PATH = path.join(LOG_DIR, 'emails.log');
const RESEND_API_KEY = process.env.RESEND_API_KEY;
const EMAIL_FROM = process.env.EMAIL_FROM || 'Debify <onboarding@resend.dev>';

function registrarLog(to, subject, body, extra) {
  const fecha = new Date().toISOString();
  const linea = `\n[${fecha}] Para: ${to}\nAsunto: ${subject}\n${body}\n${extra ? extra + '\n' : ''}${'-'.repeat(60)}\n`;
  try {
    fs.appendFileSync(LOG_PATH, linea, 'utf8');
  } catch (err) {
    console.error('No se pudo escribir en emails.log:', err.message);
  }
}

// "sensible: true" -> el cuerpo no se copia en data/emails.log (p. ej. los
// enlaces de acceso de un solo uso al portal del cliente).
async function enviarEmail({ to, subject, body, html, attachments, sensible = false, privado = false }) {
  // (En modo simulado, sin RESEND_API_KEY, sí se registra para poder probar.)
  const bodyLog = (privado || (sensible && RESEND_API_KEY)) ? '[contenido omitido en el registro: incluye un enlace de acceso]' : body;
  if (!RESEND_API_KEY) {
    registrarLog(to, subject, bodyLog, '(SIMULADO: falta RESEND_API_KEY)');
    console.log(`\n📧  [EMAIL SIMULADO, sin RESEND_API_KEY] → ${to}\n    Asunto: ${subject}\n`);
    return { simulado: true };
  }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      ...(privado ? { signal: AbortSignal.timeout(10000) } : {}),
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: EMAIL_FROM,
        to: [to],
        subject,
        text: body,
        ...(html ? { html } : {}),
        ...(attachments?.length ? { attachments } : {}),
      }),
    });

    const data = await res.json().catch(() => ({}));

    if (!res.ok) {
      const detalle = privado ? `(ERROR Resend ${res.status})` : `(ERROR Resend ${res.status}: ${JSON.stringify(data)})`;
      registrarLog(to, subject, bodyLog, detalle);
      console.error(`\n📧  [EMAIL FALLIDO] → ${to}\n    ${detalle}\n`);
      return { simulado: false, error: data };
    }

    registrarLog(to, subject, bodyLog, `(ENVIADO, id Resend: ${data.id})`);
    console.log(`\n📧  [EMAIL ENVIADO] → ${to}  (id: ${data.id})\n`);
    return { simulado: false, id: data.id };
  } catch (err) {
    const motivo = privado ? 'no se pudo contactar con el proveedor' : err.message;
    registrarLog(to, subject, bodyLog, `(ERROR de red: ${motivo})`);
    console.error(`\n📧  [EMAIL FALLIDO] → ${to}\n    Error de red: ${motivo}\n`);
    return { simulado: false, error: err.message };
  }
}

module.exports = { enviarEmail };
