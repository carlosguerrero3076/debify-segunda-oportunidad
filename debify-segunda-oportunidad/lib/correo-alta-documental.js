const { readFileSync } = require('node:fs');
const path = require('node:path');

const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const TELEFONO = '932 20 94 53';
const TELEFONO_ENLACE = 'tel:+34932209453';
const dibujos = ['perfil','documental'];
const incrustadas = () => dibujos.map(id => ({ filename:`${id}.png`, content_id:`debify-guia-${id}`, content:readFileSync(path.join(__dirname,'imagenes-correo',`${id}.png`)).toString('base64') }));
const dibujo = (id, alt) => `<img src="cid:debify-guia-${id}" alt="${esc(alt)}" width="320" style="display:block;width:100%;max-width:480px;height:auto;margin:12px 0 0;border:0">`;
const enlace = (url, texto, principal = false) => `<a href="${esc(url)}" style="display:inline-block;background:${principal?'#165c40':'#e6f3eb'};color:${principal?'#ffffff':'#154b36'};text-decoration:none;font-weight:bold;border:1px solid #21694d;border-radius:8px;padding:13px 16px">${texto}</a>`;

function correoAltaDocumental({nombre, email, enlacePortal, enlaceDocumental, portal, horas}) {
  const subject = 'Debify: acceso privado y documentación de tu expediente';
  const intro = 'En tu área privada puedes ver en qué etapa está tu expediente, los próximos pasos y el avance de tu documentación.';
  const aviso = `El enlace de acceso es personal, funciona una sola vez y caduca en ${horas} horas.`;
  const razon = 'Te pedimos estos datos y documentos para comprobar tu situación y preparar tu expediente. Solo tienes que aportar lo que indique tu lista.';
  const subir = 'En Documental, abre un requisito y pulsa «Más info» si no sabes qué se pide. Rellena el dato o elige el archivo. En «Pendientes» puedes ver si falta algo, si debes corregirlo o si ya lo estamos revisando.';
  const final = 'Usa Documental para subir archivos. No envíes documentos ni datos personales como respuesta a este correo.';
  const body = `Hola ${nombre},\n\n${intro}\n\n1. Entra en tu área privada:\n${enlacePortal}\n${aviso} Si ha caducado o ya lo usaste, pide otro enlace aquí:\n${portal}\n\n2. Completa tu Documental:\n${enlaceDocumental}\n${razon}\n${subir}\n\n¿Necesitas ayuda? Llámanos al ${TELEFONO}.\n${final}\n\nEquipo Debify`;
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;background:#edf4f1;color:#173d36;font:16px/1.55 Arial,sans-serif">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#edf4f1"><tr><td align="center" style="padding:12px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#fff;border-radius:16px;overflow:hidden;text-align:left">
  <tr><td style="padding:22px;background:#123c34;color:#fff"><div style="font-weight:bold;color:#cfead6">DEBIFY · GUÍA DE ACCESO</div><h1 style="font-size:27px;line-height:1.18;margin:8px 0 0;color:#fff">Tu expediente, paso a paso</h1></td></tr>
  <tr><td style="padding:18px 21px 7px"><p style="margin:0 0 8px">Hola ${esc(nombre)},</p><p style="margin:0">${intro}</p></td></tr>
  <tr><td style="padding:12px 21px 16px"><h2 style="font-size:20px;margin:0 0 8px">1. Entra en tu área privada</h2>${enlace(enlacePortal,'Entrar en mi área privada',true)}<p style="font-size:14px;color:#3c6359;margin:10px 0 0">${aviso} Si ya no funciona, <a href="${esc(portal)}" style="color:#125a3a">pide otro enlace</a>.</p>${dibujo('perfil','Ejemplo del perfil: etapa actual y Próximos pasos y documental.')}</td></tr>
  <tr><td style="padding:15px 21px 16px;border-top:1px solid #e0ece6"><h2 style="font-size:20px;margin:0 0 7px">2. Completa tu Documental</h2><p style="margin:0 0 8px">${razon}</p><p style="margin:0 0 12px">${subir}</p>${enlace(enlaceDocumental,'Abrir mi lista de documentos')}${dibujo('documental','Ejemplo de Documental: usa Más info y elige un archivo.')}</td></tr>
  <tr><td style="padding:15px 21px 20px;background:#e6f3eb"><h2 style="font-size:19px;margin:0 0 5px">¿Necesitas ayuda?</h2><p style="margin:0 0 8px">Llámanos al <a href="${TELEFONO_ENLACE}" style="color:#125a3a;font-weight:bold">${TELEFONO}</a> si no sabes qué aportar o tienes problemas para subirlo.</p><p style="margin:0;color:#3c6359;font-size:14px">${final}</p><p style="margin:10px 0 0;font-weight:bold">Equipo Debify</p></td></tr></table></td></tr></table></body></html>`;
  return {to:email,subject,body,html,attachments:incrustadas(),privado:true};
}
module.exports = { correoAltaDocumental };
