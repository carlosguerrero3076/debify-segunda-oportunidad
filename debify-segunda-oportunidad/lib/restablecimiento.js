const auth = require('./auth');
const db = require('../db');
const { enviarEmail } = require('./mailer');

const MINUTOS = 30;
const RESPUESTA = 'Si ese correo corresponde a una cuenta activa, recibirás un enlace para restablecer tu contraseña. Revisa también el correo no deseado.';
const TOKEN_VALIDO = /^[A-Za-z0-9_-]{43}$/;

function origenConfigurado() {
  try {
    const u = new URL(process.env.ADMIN_RESET_ORIGIN);
    const local = process.env.NODE_ENV === 'test' && u.protocol === 'http:' && u.hostname === '127.0.0.1';
    if ((!local && u.protocol !== 'https:') || u.username || u.password || u.pathname !== '/' || u.search || u.hash) return null;
    return u.origin;
  } catch { return null; }
}
const origen = process.env.RESEND_API_KEY ? origenConfigurado() : null;

async function enviarEnlace(email, { alta = false } = {}) {
  if (!origen) return { estado: 'no_configurado' };
  const empleado = db.getEmpleadoConHashPorEmail(email);
  if (!empleado?.activo || (alta && (!empleado.debe_cambiar || empleado.last_login_at))) return { estado:'no_aplica' };
  const token = auth.tokenAleatorio();
  const tokenHash = auth.sha256(token);
  if (!db.crearRestablecimientoEmpleado(empleado.id, tokenHash, MINUTOS)) return { estado:'enlace_vigente' };
  // Solo los intentos que podrían enviar correo consumen el cupo global.
  if (!auth.limitar('recuperar-cuenta:' + empleado.id, 3, 15 * 60000)
    || !auth.limitar('recuperar-global', 120, 15 * 60000)) {
    db.descartarRestablecimientoEmpleado(tokenHash);
    return { estado:'limite' };
  }
  const link = `${origen}/admin/#${alta ? 'activar' : 'restablecer'}=${token}`;
  const cabecera = alta ? 'Tu cuenta de equipo en Debify está preparada. Abre este enlace para elegir tu contraseña y activar el acceso:' : 'Has pedido restablecer tu contraseña del panel de equipo de Debify. Abre este enlace y elige una nueva contraseña:';
  const nota = alta ? 'Si no esperabas esta invitación, ignora este correo.' : 'Si no lo has pedido, ignora este correo: tu contraseña no se ha cambiado.';
  const envio = await enviarEmail({
    to: empleado.email,
    subject: alta ? 'Debify: activa tu cuenta del panel de equipo' : 'Debify: restablece tu contraseña del panel de equipo',
    body: `${cabecera}\n\n${link}\n\nEl enlace caduca en ${MINUTOS} minutos y solo se puede usar una vez. ${nota}`,
    privado: true,
  });
  if (envio.simulado || !envio.id) {
    db.descartarRestablecimientoEmpleado(tokenHash);
    return { estado:'fallo' };
  }
  return { estado:'aceptado', referencia:envio.id };
}

module.exports = { habilitado: !!origen, RESPUESTA, TOKEN_VALIDO, enviarEnlace };
