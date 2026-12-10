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

async function enviarEnlace(email) {
  const empleado = db.getEmpleadoConHashPorEmail(email);
  if (!empleado?.activo) return;
  const token = auth.tokenAleatorio();
  const tokenHash = auth.sha256(token);
  if (!db.crearRestablecimientoEmpleado(empleado.id, tokenHash, MINUTOS)) return;
  // Solo los intentos que podrían enviar correo consumen el cupo global.
  // Ni las direcciones inexistentes ni los duplicados pueden agotarlo.
  if (!auth.limitar('recuperar-cuenta:' + empleado.id, 3, 15 * 60000)
    || !auth.limitar('recuperar-global', 120, 15 * 60000)) {
    db.descartarRestablecimientoEmpleado(tokenHash);
    return;
  }
  const link = `${origen}/admin/#restablecer=${token}`;
  const envio = await enviarEmail({
    to: empleado.email,
    subject: 'Debify: restablece tu contraseña del panel de equipo',
    body: `Has pedido restablecer tu contraseña del panel de equipo de Debify. Abre este enlace y elige una nueva contraseña:\n\n${link}\n\nEl enlace caduca en ${MINUTOS} minutos y solo se puede usar una vez. Si no lo has pedido, ignora este correo: tu contraseña no se ha cambiado.`,
    privado: true,
  });
  if (envio.simulado || !envio.id) db.descartarRestablecimientoEmpleado(tokenHash);
}

module.exports = { habilitado: !!origen, RESPUESTA, TOKEN_VALIDO, enviarEnlace };
