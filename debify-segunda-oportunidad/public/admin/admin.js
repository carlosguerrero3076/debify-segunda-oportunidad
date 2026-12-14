// admin.js — lógica del panel interno. Vanilla JS, sin frameworks.

// Acceso con cuenta individual (cookie de sesión HttpOnly). La antigua clave
// única ya no se guarda en el navegador: se borra si quedaba de antes.
try { localStorage.removeItem('debify_admin_key'); } catch (e) {}
// Los fragmentos no llegan al servidor. Quitamos el token de la barra
// de direcciones inmediatamente y solo lo conservamos en memoria.
const fragmento = new URLSearchParams(location.hash.slice(1));
const ES_ALTA = fragmento.has('activar');
let TOKEN_RESTABLECER = ES_ALTA ? fragmento.get('activar') : fragmento.get('restablecer');
const ES_ENLACE_RESTABLECER = ES_ALTA || fragmento.has('restablecer');
if (ES_ALTA) document.querySelector('#restablecer-form h1').textContent='Activa tu cuenta de Debify';
if (ES_ENLACE_RESTABLECER || new URLSearchParams(location.search).get('key')) {
  history.replaceState({}, '', location.pathname);
}

let YO = null; // empleado con sesión iniciada

async function apiBase(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'debify',
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && url.startsWith('/api/admin')) {
    mostrarGate('login', 'Tu sesión ha caducado. Vuelve a entrar.');
    throw new Error('unauthorized');
  }
  if (res.status === 403 && data.debeCambiar) {
    mostrarGate('password');
    throw new Error('debe cambiar contraseña');
  }
  if (!res.ok) throw new Error(data.error || 'Error desconocido');
  return data;
}

function api(path, options = {}) {
  return apiBase(`/api/admin${path}`, options);
}

function puede(permiso) {
  if (!YO) return false;
  return YO.permisos.includes('*') || YO.permisos.includes(permiso);
}

function mostrarGate(modo, error, estado) {
  window.debifyChat.cerrar();
  document.getElementById('app').classList.add('hidden');
  document.getElementById('gate').classList.remove('hidden');
  ['gate-form', 'bootstrap-form', 'password-form', 'recuperar-form', 'restablecer-form'].forEach((id) => document.getElementById(id).classList.add('hidden'));
  const form = { login: 'gate-form', bootstrap: 'bootstrap-form', password: 'password-form', recuperar: 'recuperar-form', restablecer: 'restablecer-form' }[modo] || 'gate-form';
  document.getElementById(form).classList.remove('hidden');
  document.getElementById('pw-cancelar').classList.toggle('hidden', !(modo === 'password' && YO && !YO.debeCambiar));
  document.getElementById('pw-provisional').classList.toggle('hidden', !(YO && YO.debeCambiar));
  const err = document.getElementById('gate-error');
  err.textContent = error || '';
  err.classList.toggle('hidden', !error);
  const aviso = document.getElementById('gate-estado');
  aviso.textContent = estado || '';
  aviso.classList.toggle('hidden', !estado);
}

function mostrarApp() {
  document.getElementById('gate').classList.add('hidden');
  document.getElementById('app').classList.remove('hidden');
  document.getElementById('sesion-nombre').textContent = YO.nombre;
  document.getElementById('sesion-rol').textContent = `${YO.rolLabel} · ${YO.email}`;
  document.getElementById('btn-cambiar-password').classList.toggle('hidden', YO.via !== 'sesion');
  document.querySelectorAll('.nav-btn[data-permiso]').forEach((b) => b.classList.toggle('hidden', !puede(b.dataset.permiso)));
  const cfg = document.querySelector('.nav-btn[data-view="config"]');
  if (cfg) cfg.classList.toggle('hidden', !puede('config'));
  document.getElementById('btn-nuevo-expediente')?.classList.toggle('hidden', !puede('expedientes.crear'));
  document.querySelectorAll('.nav-btn[data-view]').forEach(b => b.classList.toggle('hidden', !puedeVista(b.dataset.view)));
  document.querySelectorAll('[data-area-ir]').forEach(b=>b.classList.toggle('hidden',!puedeVista(b.dataset.areaIr)));
  document.querySelectorAll('.sidebar-seccion').forEach(g => {
    if (g.classList.contains('sidebar-seccion-final')) return;
    const paginas = [...g.querySelectorAll('.nav-btn[data-view]')];
    g.classList.toggle('hidden', paginas.length ? paginas.every(b => b.classList.contains('hidden')) : rolOperativo());
  });
  document.getElementById('btn-nuevo-documental').classList.toggle('hidden', !puede('expedientes.crear'));
  cargarVista(new URLSearchParams(location.search).get('vista') || vistaInicial());
}

async function intentarEntrar() {
  try {
    const estado = await apiBase('/api/auth/estado');
    document.getElementById('abrir-recuperar').classList.toggle('hidden', !estado.permiteRestablecer);
    document.getElementById('recuperar-manual').classList.toggle('hidden', !!estado.permiteRestablecer);
    if (estado.empleado) {
      YO = estado.empleado;
      if (YO.debeCambiar) return mostrarGate('password');
      return mostrarApp();
    }
    mostrarGate(estado.sinEmpleados ? 'bootstrap' : 'login');
  } catch (err) {
    mostrarGate('login', 'No se ha podido conectar con el servidor.');
  }
}

document.getElementById('gate-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await apiBase('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: document.getElementById('gate-email').value.trim(),
        password: document.getElementById('gate-password').value,
      }),
    });
    document.getElementById('gate-password').value = '';
    intentarEntrar();
  } catch (err) {
    mostrarGate('login', err.message);
  }
});

function limpiarRestablecimiento() {
  TOKEN_RESTABLECER = null;
  document.getElementById('restablecer-form').reset();
}

function abrirRecuperacion() {
  limpiarRestablecimiento();
  const email = document.getElementById('recuperar-email');
  email.value = document.getElementById('gate-email').value.trim();
  mostrarGate('recuperar');
  email.focus();
}

document.getElementById('abrir-recuperar').addEventListener('click', abrirRecuperacion);
document.getElementById('restablecer-otro').addEventListener('click', abrirRecuperacion);
document.querySelectorAll('[data-gate-volver]').forEach((boton) => boton.addEventListener('click', () => {
  limpiarRestablecimiento();
  intentarEntrar();
}));

document.getElementById('recuperar-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const boton = form.querySelector('button[type="submit"]');
  boton.disabled = true;
  try {
    const { mensaje } = await apiBase('/api/auth/recuperar', {
      method: 'POST', body: JSON.stringify({ email: document.getElementById('recuperar-email').value.trim() }),
    });
    mostrarGate('recuperar', null, mensaje);
  } catch (err) {
    mostrarGate('recuperar', err.message);
  } finally { boton.disabled = false; }
});

document.getElementById('restablecer-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  const nueva = document.getElementById('restablecer-nueva').value;
  if (nueva !== document.getElementById('restablecer-confirmar').value) {
    return mostrarGate('restablecer', 'Las contraseñas no coinciden.');
  }
  const boton = form.querySelector('button[type="submit"]');
  boton.disabled = true;
  try {
    await apiBase('/api/auth/restablecer', {
      method: 'POST', body: JSON.stringify({ token: TOKEN_RESTABLECER, nueva }),
    });
    YO = null;
    limpiarRestablecimiento();
    document.getElementById('gate-password').value = '';
    document.getElementById('abrir-recuperar').classList.remove('hidden');
    document.getElementById('recuperar-manual').classList.add('hidden');
    mostrarGate('login', null, 'Contraseña restablecida. Ya puedes entrar con la nueva contraseña.');
    document.getElementById('gate-email').focus();
  } catch (err) {
    form.reset();
    mostrarGate('restablecer', err.message);
  } finally { boton.disabled = false; }
});

document.getElementById('bootstrap-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await apiBase('/api/auth/bootstrap', {
      method: 'POST',
      body: JSON.stringify({
        clave: document.getElementById('bs-clave').value,
        nombre: document.getElementById('bs-nombre').value.trim(),
        email: document.getElementById('bs-email').value.trim(),
        password: document.getElementById('bs-password').value,
      }),
    });
    intentarEntrar();
  } catch (err) {
    mostrarGate('bootstrap', err.message);
  }
});

document.getElementById('password-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const nueva = document.getElementById('pw-nueva').value;
  if (nueva !== document.getElementById('pw-nueva2').value) return mostrarGate('password', 'Las dos contraseñas nuevas no coinciden');
  try {
    await apiBase('/api/auth/password', {
      method: 'POST',
      body: JSON.stringify({ actual: document.getElementById('pw-actual').value, nueva }),
    });
    ['pw-actual', 'pw-nueva', 'pw-nueva2'].forEach((id) => (document.getElementById(id).value = ''));
    intentarEntrar();
  } catch (err) {
    mostrarGate('password', err.message);
  }
});
document.getElementById('pw-cancelar').addEventListener('click', () => mostrarApp());
document.getElementById('btn-cambiar-password').addEventListener('click', () => mostrarGate('password'));
document.getElementById('btn-logout').addEventListener('click', async () => {
  await apiBase('/api/auth/logout', { method: 'POST', body: '{}' }).catch(() => {});
  YO = null;
  mostrarGate('login');
});

// ---------------------------------------------------------------------
// EMPLEADOS Y ACCESOS (solo admin)
// ---------------------------------------------------------------------
async function cargarEmpleados() {
  const { empleados, roles, esSuperadmin } = await api('/empleados');
  const tbody = document.getElementById('tabla-empleados');
  tbody.innerHTML = empleados
    .map(
      (e) => `<tr>
        <td data-columna="Nombre">${escapeHtml(e.nombre)}</td>
        <td data-columna="Email">${escapeHtml(e.email)}</td>
        <td data-columna="Rol"><div class="emp-roles" data-id="${e.id}" role="group" aria-label="Roles de ${escapeHtml(e.nombre)}" style="display:flex;flex-wrap:wrap;gap:.2rem .8rem">${Object.entries(roles)
          .filter(([k]) => k !== 'superadmin' || esSuperadmin || (e.roles || [e.rol]).includes('superadmin'))
          .map(([k, v]) => `<label style="display:flex;gap:.3rem;align-items:center"><input type="checkbox" value="${k}" ${(e.roles || [e.rol]).includes(k) ? 'checked' : ''} ${!esSuperadmin && (k === 'superadmin' || (e.roles || [e.rol]).includes('superadmin')) ? 'disabled' : ''}>${escapeHtml(v)}</label>`)
          .join('')}</div></td>
        <td data-columna="Estado">${e.activo ? (e.debe_cambiar ? 'Activa · pendiente de cambiar contraseña' : 'Activa') : '<span style="color:#b3261e">Desactivada</span>'}</td>
        <td data-columna="Último acceso">${e.last_login_at ? fmtFechaHora(e.last_login_at) : '—'}</td>
        <td data-columna="Acciones"><div style="display:flex; flex-wrap:wrap; gap:.3rem">
          ${e.activo && e.debe_cambiar && !e.last_login_at ? `<button class="btn-secondary emp-invitar" data-id="${e.id}">Enviar invitación</button>` : ''}
          <button class="btn-secondary emp-reset" data-id="${e.id}">Restablecer contraseña</button>
          <button class="${e.activo ? 'btn-danger' : 'btn-secondary'} emp-activo" data-id="${e.id}" data-activo="${e.activo ? 0 : 1}">${e.activo ? 'Desactivar' : 'Reactivar'}</button>
        </div></td>
      </tr>`
    )
    .join('');
  tbody.querySelectorAll('.emp-roles').forEach((grupo) =>
    grupo.addEventListener('change', async () => {
      const elegidos = [...grupo.querySelectorAll('input:checked')].map((i) => i.value);
      try {
        if (!elegidos.length) throw new Error('Elige al menos un rol');
        await api(`/empleados/${grupo.dataset.id}`, { method: 'PUT', body: JSON.stringify({ roles: elegidos }) });
      } catch (err) {
        alert(err.message);
      }
      cargarEmpleados();
    })
  );
  tbody.querySelectorAll('.emp-activo').forEach((b) =>
    b.addEventListener('click', async () => {
      const activar = b.dataset.activo === '1';
      if (!activar && !confirm('¿Desactivar esta cuenta? Se cerrarán sus sesiones y no podrá entrar hasta que la reactives.')) return;
      try {
        await api(`/empleados/${b.dataset.id}`, { method: 'PUT', body: JSON.stringify({ activo: activar }) });
      } catch (err) {
        alert(err.message);
      }
      cargarEmpleados();
    })
  );
  tbody.querySelectorAll('.emp-invitar').forEach((b)=>b.addEventListener('click',async()=>{
    const destino=b.closest('tr').children[1].textContent;
    if (!confirm(`¿Enviar el enlace de activación a ${destino}?`)) return;
    b.disabled=true;
    try {
      const { invitacion } = await api(`/empleados/${b.dataset.id}/invitar`, { method:'POST', body:'{}' });
      mostrarEstadoInvitacion(destino, invitacion, false);
    } catch (err) { alert(err.message); }
    finally { b.disabled=false; }
  }));
  tbody.querySelectorAll('.emp-reset').forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm('¿Generar una contraseña provisional nueva? La actual dejará de valer y se cerrarán sus sesiones.')) return;
      const { passwordProvisional } = await api(`/empleados/${b.dataset.id}/restablecer`, { method: 'POST', body: '{}' });
      mostrarPasswordProvisional(passwordProvisional);
      cargarEmpleados();
    })
  );
  try {
    const { ultima, configurada } = await api('/sync');
    document.getElementById('sync-estado').textContent = !configurada
      ? 'Sincronización con el panel de cobros: sin configurar (falta SYNC_KEY en Render).'
      : ultima
      ? `Última sincronización con el panel de cobros: ${fmtFechaHora(ultima.created_at)} · ${ultima.recibidos} clientes (${ultima.creados} nuevos, ${ultima.actualizados} actualizados).`
      : 'Sincronización con el panel de cobros: configurada, todavía sin ningún envío.';
  } catch (e) {}
}

function mostrarPasswordProvisional(pw) {
  abrirModal(`
    <h3>Contraseña provisional</h3>
    <p>Cópiala y házsela llegar a la persona por un canal seguro (en persona o por teléfono). <b>No se volverá a mostrar.</b> Al entrar, tendrá que cambiarla.</p>
    <div class="pw-box">${escapeHtml(pw)}</div>
    <div class="modal-acciones"><button class="btn-primary" id="modal-ok">Hecho</button></div>
  `);
  document.getElementById('modal-ok').addEventListener('click', cerrarModal);
}

function mostrarEstadoInvitacion(destino, invitacion, creada) {
  const mensajes = {
    aceptado: 'El proveedor de correo ha aceptado el envío. Esto no confirma que haya llegado a la bandeja de entrada.',
    enlace_vigente: 'Ya hay un enlace vigente. No se ha enviado otro correo. Pide a la persona que revise su bandeja y el correo no deseado.',
    fallo: 'No se ha enviado el correo. Puedes volver a intentarlo con «Enviar invitación».',
    no_configurado: 'El envío de invitaciones no está configurado.',
    limite: 'No se ha enviado otro correo. Espera antes de volver a intentarlo.',
    no_aplica: 'Esta cuenta ya no está pendiente de su primer acceso.',
  };
  abrirModal(`<h3>${creada ? 'Cuenta creada' : 'Invitación de equipo'}</h3><p>Destinatario: <b>${escapeHtml(destino)}</b></p><p role="status">${mensajes[invitacion.estado] || 'No he podido confirmar el estado del envío.'}</p>${invitacion.referencia ? `<p class="muted">Referencia del envío: ${escapeHtml(invitacion.referencia)}</p>` : ''}<div class="modal-acciones"><button class="btn-primary" id="modal-ok">Hecho</button></div>`);
  document.getElementById('modal-ok').addEventListener('click', cerrarModal);
}

document.getElementById('btn-nuevo-empleado').addEventListener('click', async () => {
  const { roles, esSuperadmin } = await api('/empleados');
  abrirModal(`
    <h3>Invitar al panel de equipo</h3>
    <p>Comprueba el email y los roles (puedes marcar más de uno). Se enviará un enlace para que la persona elija su contraseña.</p>
    <form id="form-nuevo-empleado">
      <label>Nombre<input name="nombre" required /></label>
      <label>Email<input name="email" type="email" required /></label>
      <fieldset style="border:0;padding:0;margin:.6rem 0"><legend>Roles</legend>${Object.entries(roles).filter(([k]) => k !== 'superadmin' || esSuperadmin).map(([k, v]) => `<label style="display:flex;flex-direction:row;justify-content:flex-start;align-items:center;gap:.5rem;text-align:left;margin:.2rem 0"><input type="checkbox" name="roles" value="${k}" style="width:auto;margin:0"><span>${escapeHtml(v)}</span></label>`).join('')}</fieldset>
      <div class="modal-acciones">
        <button type="button" class="btn-secondary" id="modal-cancelar">Cancelar</button>
        <button type="submit" class="btn-primary">Crear cuenta y enviar invitación</button>
      </div>
    </form>
  `);
  document.getElementById('modal-cancelar').addEventListener('click', cerrarModal);
  document.getElementById('form-nuevo-empleado').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    if (!fd.getAll('roles').length) { alert('Elige al menos un rol'); return; }
    const boton=e.target.querySelector('[type=submit]');
    boton.disabled=true;
    try {
      const { empleado, invitacion } = await api('/empleados', {
        method: 'POST',
        body: JSON.stringify({ nombre: fd.get('nombre'), email: fd.get('email'), roles: fd.getAll('roles') }),
      });
      mostrarEstadoInvitacion(empleado.email, invitacion, true);
      cargarEmpleados();
    } catch (err) {
      alert(err.message);
      boton.disabled=false;
    }
  });
});

// --- Navegación entre vistas ---
document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => cargarVista(btn.dataset.view));
});

const rolesYO = () => (YO?.roles && YO.roles.length ? YO.roles : [YO?.rol]);
const rolOperativo = () => rolesYO().every((r) => ['abogados','documental'].includes(r));
function vistaInicial() { const r=rolesYO(); return r.every((x)=>x==='abogados'||x==='documental') ? (r.includes('abogados') ? 'abogados' : 'documental') : 'expedientes'; }
function vistaPermitidaPorRol(r, v) {
  if (r==='abogados') return ['abogados','preparar-demandas','documental'].includes(v);
  if (r==='documental') return v==='documental';
  return true;
}
function puedeVista(v) {
  if (v==='chat') return YO?.via==='sesion';
  if (!rolesYO().some((r) => vistaPermitidaPorRol(r, v))) return false;
  const permisos={ administracion:'empleados', ventas:'propuestas', expedientes:'expedientes.ver', documental:'expedientes.ver', abogados:'expedientes.fase', 'preparar-demandas':'expedientes.fase', propuestas:'propuestas', impagados:'impagos.ver', config:'config', empleados:'empleados' };
  return Object.hasOwn(permisos,v) && puede(permisos[v]);
}
document.querySelectorAll('[data-area-ir]').forEach(b=>b.addEventListener('click',()=>cargarVista(b.dataset.areaIr)));
document.getElementById('abg-ir-redactar').addEventListener('click',()=>cargarVista('preparar-demandas'));
function marcarNavegacion(nombre) {
  document.querySelectorAll('.nav-btn[data-view]').forEach(b => {
    const activo = b.dataset.view === nombre;
    const tablero = b.dataset.view === 'abogados';
    b.classList.toggle('active', activo || (({abogados:'preparar-demandas',administracion:'impagados',ventas:'propuestas'})[b.dataset.view] === nombre));
    if (activo && (!tablero || b.hasAttribute('data-tablero-nav'))) b.setAttribute('aria-current','page');
    else b.removeAttribute('aria-current');
  });
}
function cargarVista(nombre) {
  if (!puedeVista(nombre)) nombre=vistaInicial();
  if (!puedeVista(nombre)) return;
  if (nombre !== 'propuestas') { ++cargaVistaPropuestas; document.getElementById('contenido-propuestas').replaceChildren(); }
  else document.getElementById('detalle-contenido').replaceChildren();
  document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
  marcarNavegacion(nombre);
  document.getElementById(`view-${nombre}`)?.classList.remove('hidden');

  if (nombre === 'chat') window.debifyChat.abrir(api);
  else window.debifyChat.cerrar();
  if (nombre === 'expedientes') cargarExpedientes();
  if (nombre === 'documental') cargarDocumental();
  if (nombre === 'abogados') cargarAbogados();
  if (nombre === 'preparar-demandas' && puede('expedientes.fase')) cargarPrepararDemandas();
  if (nombre === 'propuestas' && puede('propuestas')) cargarVistaPropuestas();
  if (nombre === 'impagados') cargarImpagados();
  if (nombre === 'config') cargarConfig();
  if (nombre === 'empleados') cargarEmpleados();
}

// ---------------------------------------------------------------------
// EXPEDIENTES
// ---------------------------------------------------------------------

function fmtFecha(iso) {
  return new Date(iso).toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' });
}

function badgeEstado(estado) {
  const mapa = {
    en_progreso: ['En progreso', 'badge-progreso'],
    completo: ['Completo', 'badge-completo'],
    en_redaccion: ['En redacción', 'badge-redaccion'],
  };
  const [texto, clase] = mapa[estado] || [estado, 'badge-progreso'];
  return `<span class="badge ${clase}">${texto}</span>`;
}

// Cache local de las fases posibles (se piden una vez al servidor).
let FASES_CACHE = null;
async function obtenerFases() {
  if (!FASES_CACHE) {
    const { fases } = await api('/fases');
    FASES_CACHE = fases;
  }
  return FASES_CACHE;
}

function etiquetaFase(valor, fases) {
  return fases.find((f) => f.value === valor)?.label || valor;
}

async function cargarExpedientes() {
  const tbody = document.getElementById('tabla-expedientes');
  const vacio = document.getElementById('expedientes-vacio');
  const buscar = document.getElementById('exp-buscar');
  const selector = document.getElementById('exp-fase');
  const resumen = document.getElementById('resumen-expedientes');
  const recuento = document.getElementById('exp-recuento');
  const limpiar = document.getElementById('exp-limpiar');
  const fasePrev = selector.value;
  recuento.textContent = 'Cargando expedientes…';
  let expedientes, fases;
  try { [{ expedientes }, fases] = await Promise.all([api('/expedientes'), obtenerFases()]); }
  catch { recuento.textContent = 'No se pudo cargar la lista. Vuelve a abrir Expedientes.'; return; }
  selector.replaceChildren(new Option('Todas las fases',''));
  for (const f of fases) selector.add(new Option(f.label,f.value));
  selector.value = fases.some(f => f.value === fasePrev) ? fasePrev : '';
  const tonos = { documental:'doc', redaccion_demanda:'amber', demanda_presentada:'blue', proceso_en_marcha:'purple', nombramiento_ac:'purple', solicitud_epi:'blue', concesion_exoneracion:'green', denegacion:'red' };
  const tarjetas = [ ['Total de expedientes',expedientes.length,'blue'], ['En fase documental',expedientes.filter(e=>e.fase==='documental').length,'doc'], ['Con exoneración concedida',expedientes.filter(e=>e.fase==='concesion_exoneracion').length,'green'] ];
  resumen.innerHTML = tarjetas.map(([label,n,tono]) => `<article class="exp-tarjeta exp-${tono}"><span>${label}</span><strong>${n.toLocaleString('es-ES')}</strong></article>`).join('');
  const normalizar = (v) => String(v ?? '').toLocaleLowerCase('es').normalize('NFD').replace(/\p{Diacritic}/gu,'');
  const pintar = () => {
    const q = normalizar(buscar.value.trim());
    limpiar.disabled = !(buscar.value || selector.value);
    const filas = expedientes.filter(e => (!selector.value || e.fase===selector.value) && [e.nombre,e.email,e.codigo].some(d=>normalizar(d).includes(q)));
    recuento.textContent = `${filas.length} de ${expedientes.length} expedientes`;
    vacio.classList.toggle('hidden', filas.length>0);
    vacio.textContent = expedientes.length ? 'No hay expedientes con estos filtros.' : 'Todavía no hay expedientes.';
    tbody.closest('table').classList.toggle('hidden',filas.length===0);
    tbody.innerHTML = filas.map(exp => `
      <tr data-id="${exp.id}" class="fila-expediente">
        <td data-label="Cliente"><div class="exp-identidad"><strong>${escapeHtml(exp.nombre)}</strong><small>${exp.codigo ? `<b class="exp-codigo">${escapeHtml(exp.codigo)}</b>` : ''}<span>${escapeHtml(exp.email)}</span></small></div></td>
        <td data-label="Fase actual"><span class="exp-fase-chip exp-${tonos[exp.fase] || 'doc'}">${escapeHtml(etiquetaFase(exp.fase,fases))}</span></td>
        <td data-label="Abogado y alta"><div>${escapeHtml(exp.abogado || 'Sin asignar')}<small>Alta: ${fmtFecha(exp.created_at)}</small></div></td>
        <td><button class="btn-secondary" type="button" data-id="${exp.id}" data-origen="expedientes" aria-label="Ver expediente de ${escapeHtml(exp.nombre)}">Abrir ficha <span aria-hidden="true">›</span></button></td>
      </tr>`).join('');
  };
  tbody.onclick = (e) => {
    const id = e.target.closest('tr[data-id]')?.dataset.id;
    if (id) abrirDetalle(Number(id), 'expedientes');
  };
  limpiar.onclick = () => { buscar.value=''; selector.value=''; pintar(); buscar.focus(); };
  buscar.oninput = pintar;
  selector.onchange = pintar;
  pintar();
}

// ---------------------------------------------------------------------
// DOCUMENTAL (seguimiento de la recopilación de documentos por expediente)
// ---------------------------------------------------------------------

let cargaAbogados = 0;
let moviendoAbogados = false;
async function cargarAbogados({ aviso = '', error = false, enfocar = null } = {}) {
  const turno = ++cargaAbogados;
  const $ = id => document.getElementById(`abg-${id}`);
  const campo = $('buscar'), filtro = $('etapa'), tablero = $('tablero'), estado = $('estado');
  const alerta = $('aviso'), reintentar = $('reintentar');
  const dialogo = $('confirmar');
  const normalizar = v => String(v ?? '').toLocaleLowerCase('es').normalize('NFD').replace(/\p{Diacritic}/gu,'');
  tablero.replaceChildren();
  campo.oninput = filtro.onchange = tablero.onchange = tablero.onclick = null;
  filtro.disabled = true;
  alerta.textContent = aviso;
  alerta.hidden = !aviso;
  alerta.classList.toggle('abg-error', error);
  reintentar.hidden = true;
  reintentar.onclick = () => cargarAbogados();
  estado.textContent = 'Cargando expedientes…';
  try {
    const { expedientes, etapas } = await api('/abogados');
    if (turno !== cargaAbogados) return;
    const etapaAnterior = filtro.value;
    filtro.replaceChildren(new Option('Todas las etapas', ''), ...etapas.map(e => new Option(e.label, e.value)));
    filtro.value = etapas.some(e => e.value === etapaAnterior) ? etapaAnterior : '';
    filtro.disabled = false;
    const destinos = etapas.filter(e => e.movible);
    const pintar = () => {
      const consulta = normalizar(campo.value.trim());
      const visibles = new Map(etapas.map(e => [e.value, []]));
      let cantidad = 0;
      for (const exp of expedientes) {
        if (filtro.value && exp.etapa !== filtro.value) continue;
        if (![exp.nombre, exp.codigo, exp.abogado].some(v => normalizar(v).includes(consulta))) continue;
        visibles.get(exp.etapa)?.push(exp);
        cantidad++;
      }
      estado.textContent = cantidad ? `${cantidad} de ${expedientes.length} expedientes` : 'No hay expedientes con estos filtros.';
      tablero.dataset.filtrado = String(Boolean(filtro.value));
      tablero.innerHTML = etapas.filter(e => (!filtro.value || e.value === filtro.value) && (e.value !== 'sin_confirmar' || visibles.get(e.value).length || filtro.value))
        .map(etapa => {
          const casos = visibles.get(etapa.value);
          return `<section class="abg-columna" aria-labelledby="abg-col-${escapeHtml(etapa.value)}" data-etapa="${escapeHtml(etapa.value)}">
            <header class="abg-columna-titulo"><span class="abg-punto" aria-hidden="true"></span><h3 id="abg-col-${escapeHtml(etapa.value)}">${escapeHtml(etapa.label)}</h3><span class="abg-contador">${casos.length}</span></header>
            ${casos.length ? casos.map(exp => `<article class="abg-ficha">
              ${exp.codigo ? `<span class="abg-codigo">${escapeHtml(exp.codigo)}</span>` : ''}
              <h4>${escapeHtml(exp.nombre)}</h4>
              <p>${escapeHtml(exp.abogado || 'Sin abogado asignado')}</p>
              <div class="abg-acciones"><button type="button" class="btn-secondary" data-abg-id="${Number(exp.id)}" aria-label="Abrir ficha de ${escapeHtml(exp.nombre)}">Abrir ficha</button>
                <select data-abg-mover="${Number(exp.id)}" aria-label="Mover a otra etapa: ${escapeHtml(exp.nombre)}" ${moviendoAbogados ? 'disabled' : ''}>
                  <option value="">Mover a…</option>${destinos.filter(d => d.value !== exp.etapa && !(d.value === 'documental' && exp.etapa === 'documentacion_completa')).map(d => `<option value="${escapeHtml(d.value)}">${escapeHtml(d.label)}</option>`).join('')}
                </select>
              </div>
            </article>`).join('') : '<p class="abg-vacio">Sin expedientes</p>'}
          </section>`;
        }).join('');
    };
    campo.oninput = filtro.onchange = pintar;
    tablero.onclick = e => {
      const id = Number(e.target.closest('[data-abg-id]')?.dataset.abgId);
      if (id) abrirDetalle(id, 'abogados');
    };
    tablero.onchange = e => {
      const selector = e.target.closest('select[data-abg-mover]');
      if (!selector || moviendoAbogados || dialogo.open) return;
      const exp = expedientes.find(f => f.id === Number(selector.dataset.abgMover));
      const destino = destinos.find(f => f.value === selector.value);
      selector.value = '';
      if (!exp || !destino) return;
      const anterior = etapas.find(f => f.value === exp.etapa);
      // Volver a Documental puede situar la ficha en la columna automática de validación.
      const avisoDocumental = destino.value === 'documental' ? ' Si el checklist ya está validado, el cliente verá «Documentación completa».' : '';
      $('confirmar-texto').textContent = `${exp.nombre}: de «${anterior.label}» a «${destino.label}». En el perfil privado se mostrará «${destino.etiquetaCliente}».${avisoDocumental}`;
      dialogo.returnValue = '';
      dialogo.addEventListener('close', async () => {
        if (dialogo.returnValue !== 'mover') return;
        moviendoAbogados = true;
        tablero.querySelectorAll('select[data-abg-mover]').forEach(s => { s.disabled = true; });
        alerta.hidden = false;
        alerta.classList.remove('abg-error');
        alerta.textContent = 'Guardando el cambio de etapa…';
        let resultado;
        try {
          await api(`/expedientes/${exp.id}/fase`, { method:'PUT', body:JSON.stringify({ fase:destino.value, esperada:{ etapa: exp.etapa, revision: exp.revision } }) });
          resultado = { aviso: `Etapa de ${exp.nombre} actualizada.`, enfocar: exp.id };
          if (filtro.value) filtro.value = '';
        } catch (err) {
          const conflicto = err.message.startsWith('La etapa cambió');
          resultado = { aviso: conflicto ? err.message : 'No se pudo confirmar el cambio. Revisa la etapa actual antes de volver a intentarlo.', error: true, enfocar: exp.id };
        } finally {
          moviendoAbogados = false;
        }
        if (!document.getElementById('view-abogados').classList.contains('hidden') && !document.getElementById('app').classList.contains('hidden')) cargarAbogados(resultado);
      }, { once: true });
      dialogo.showModal();
    };
    pintar();
    if (enfocar && !document.getElementById('app').classList.contains('hidden') && !document.getElementById('view-abogados').classList.contains('hidden')) {
      (tablero.querySelector(`select[data-abg-mover="${Number(enfocar)}"]`) || campo).focus();
    }
  } catch {
    if (turno === cargaAbogados) {
      estado.textContent = 'No se pudo cargar el tablero.';
      reintentar.hidden = false;
    }
  }
}

async function cargarPrepararDemandas() {
  const buscar = document.getElementById('dem-buscar');
  const filtro = document.getElementById('dem-filtro');
  const cuerpo = document.getElementById('dem-filas');
  const estado = document.getElementById('dem-estado');
  cuerpo.replaceChildren(); buscar.oninput = filtro.onchange = null;
  estado.textContent = 'Cargando expedientes…';
  document.getElementById('dem-listos').textContent = '–';
  document.getElementById('dem-redaccion').textContent = '–';
  try {
    const { filas } = await api('/preparar-demandas');
    document.getElementById('dem-listos').textContent = filas.filter(f=>f.estado==='lista').length;
    document.getElementById('dem-redaccion').textContent = filas.filter(f=>f.estado==='redaccion').length;
    const pintar = () => {
      const q = buscar.value.trim().toLocaleLowerCase('es');
      const visibles = filas.filter(f=>(!filtro.value || filtro.value===f.estado) && [f.nombre,f.codigo,f.abogado].some(x=>String(x||'').toLocaleLowerCase('es').includes(q)));
      estado.textContent = visibles.length ? `${visibles.length} de ${filas.length} expedientes` : filas.length ? 'No hay expedientes con esos filtros.' : 'No hay expedientes listos para revisar ni en redacción.';
      cuerpo.innerHTML = visibles.map(f=>`<tr><td data-label="Expediente"><strong>${escapeHtml(f.nombre)}</strong>${f.codigo?`<small>${escapeHtml(f.codigo)}</small>`:''}</td><td data-label="Abogado">${escapeHtml(f.abogado || 'Sin asignar')}</td><td data-label="Validada">${Number(f.validado)} de ${Number(f.total)} requisitos</td><td data-label="Estado"><span class="badge ${f.estado==='lista'?'badge-completo':'badge-redaccion'}">${f.estado==='lista'?'Listo para revisar':'En redacción'}</span></td><td data-label="Acciones"><button class="btn-secondary" type="button" data-dem-id="${Number(f.id)}" data-dem-origen="preparar-demandas-documental">Ver checklist</button> <button class="btn-secondary" type="button" data-dem-id="${Number(f.id)}" data-dem-origen="preparar-demandas">Abrir ficha</button></td></tr>`).join('');
    };
    buscar.oninput = filtro.onchange = pintar;
    cuerpo.onclick = e => {const b=e.target.closest('button[data-dem-id]');if(b)abrirDetalle(Number(b.dataset.demId),b.dataset.demOrigen);};
    pintar();
  } catch (err) { estado.textContent = 'No se ha podido cargar la cola. Vuelve a abrir Redactar demandas para reintentar.'; }
}

let cargaDocumental = 0;
async function cargarDocumental() {
  const turno = ++cargaDocumental;
  const tbody = document.getElementById('tabla-documental');
  const vacio = document.getElementById('documental-vacio');
  const recuento = document.getElementById('recuento-documental');
  const buscar = document.getElementById('buscar-documental');
  const filtro = document.getElementById('filtro-documental');
  const limpiar = document.getElementById('doc-limpiar');
  const estados = {
    revision: ['Por revisar', 'badge-redaccion'],
    pendientes: ['Por aportar o corregir', 'badge-fase'],
    completos: ['Obligatorios validados', 'badge-completo'],
    'sin-checklist': ['Sin requisitos obligatorios', 'badge-fase'],
  };
  recuento.textContent = 'Cargando Documental…';
  vacio.classList.add('hidden');
  tbody.replaceChildren();
  buscar.oninput = filtro.onchange = limpiar.onclick = null;
  for (const id of ['doc-total','doc-progreso','doc-revision','doc-completos']) document.getElementById(id).textContent = '…';
  try {
    const [{ expedientes }, fases] = await Promise.all([api('/documental'), obtenerFases()]);
    if (turno !== cargaDocumental) return;
    const filas = expedientes.map(exp => {
      const {total, aportados, validados} = exp.avanceDocumental || {};
      const espera = aportados - validados;
      const estado = !total ? 'sin-checklist' : validados === total ? 'completos' : espera > 0 ? 'revision' : 'pendientes';
      return {exp,total,aportados,validados,espera,estado};
    });
    const conChecklist=filas.filter(f=>f.total>0);
    const promedio=conChecklist.length ? Math.round(conChecklist.reduce((acc,f)=>acc+100*f.aportados/f.total,0)/conChecklist.length)+' %' : 'Sin datos';
    for(const [id,valor] of [['doc-total',filas.length],['doc-progreso',promedio],['doc-revision',filas.filter(f=>f.espera>0).length],['doc-completos',filas.filter(f=>f.estado==='completos').length]]) document.getElementById(id).textContent=valor;
    const orden=Object.keys(estados);
    filas.sort((a,b)=>orden.indexOf(a.estado)-orden.indexOf(b.estado));
    const metrica=(n,t,label,tono)=>{const pct=Math.round(100*n/t);return `<div class="doc-metrica ${tono}"><span><b>${pct} %</b> ${label}</span><progress value="${n}" max="${t}" aria-label="${label}: ${n} de ${t}"></progress></div>`;};
    const pintar = () => {
      const q = buscar.value.trim().toLocaleLowerCase('es');
      const visibles = filas.filter(({exp,estado}) => (!filtro.value || estado === filtro.value) && [exp.nombre,exp.codigo,exp.email].some(x => String(x || '').toLocaleLowerCase('es').includes(q)));
      recuento.textContent = `${visibles.length} de ${filas.length} expedientes`;
      vacio.classList.toggle('hidden', visibles.length > 0);
      vacio.textContent = filas.length ? 'No hay expedientes que coincidan. Prueba a limpiar los filtros.' : 'Todavía no hay expedientes en Documental.';
      tbody.innerHTML = visibles.map(({exp,total,aportados,validados,espera,estado}) => `<tr>
        <td data-label="Expediente"><div><strong>${escapeHtml(exp.nombre)}</strong>${exp.codigo ? `<small>${escapeHtml(exp.codigo)}</small>` : ''}</div></td>
        <td data-label="Checklist"><div>${total ? metrica(aportados,total,'aportado','doc-subido')+metrica(validados,total,'validado','doc-validado') : '<span>Sin requisitos obligatorios</span>'}</div></td>
        <td data-label="Seguimiento"><div>${espera>0 ? `<span class="doc-senal exp-amber">${espera} ${espera===1?'requisito':'requisitos'} por revisar por Debify</span>` : `<span class="doc-senal ${estado==='completos'?'exp-green':'exp-doc'}">${estados[estado][0]}</span>`}${Number.isSafeInteger(exp.consultasCliente) && exp.consultasCliente > 0 ? `<small>${exp.consultasCliente} ${exp.consultasCliente === 1 ? 'comentario del cliente' : 'comentarios del cliente'}</small>` : ''}</div></td>
        <td data-label="Subidas a Debify"><span class="doc-ultima-subida">${Number.isInteger(exp.diasSinSubirDebify) && exp.diasSinSubirDebify >= 0 ? `${exp.diasSinSubirDebify} ${exp.diasSinSubirDebify === 1 ? 'día' : 'días'} sin subir` : 'Sin subida registrada'}</span></td>
        <td data-label="Fase"><div><span class="badge badge-fase">${escapeHtml(etiquetaFase(exp.fase,fases))}</span><small>${badgeEstado(exp.estado)}</small></div></td>
        <td><button type="button" class="btn-secondary" data-id="${Number(exp.id)}" aria-label="Abrir checklist de ${escapeHtml(exp.nombre)}">Abrir checklist</button></td></tr>`).join('');
    };
    buscar.oninput = filtro.onchange = pintar;
    limpiar.onclick = () => { buscar.value = ''; filtro.value = ''; pintar(); buscar.focus(); };
    tbody.onclick = e => {
      const id = Number(e.target.closest('button[data-id]')?.dataset.id);
      if (id) abrirDetalle(id,'documental');
    };
    pintar();
  } catch {
    if (turno === cargaDocumental) recuento.textContent = 'No se pudo cargar Documental. Vuelve a abrir la vista para intentarlo de nuevo.';
  }
}

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Igual que escapeHtml, pero convierte además las URLs en enlaces clicables
// (los textos de ayuda de muchas preguntas incluyen el enlace al trámite).
function linkificar(str) {
  const escapado = escapeHtml(str);
  return escapado.replace(/(https?:\/\/[^\s<]+[^\s<.,;:)])/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
}

const TIPOS_PREVISTOS_UI = { lso_sin_masa: 'LSO sin masa', lso_con_masa: 'LSO con masa', concurso_empresa: 'Concurso de empresa' };
function abrirAltaExpediente(origen) {
  abrirModal(`
    <h3>Nuevo expediente</h3>
    <p>Indica el nombre de la persona o la razón social de la empresa y un correo de contacto.</p>
    <form id="form-nuevo-expediente">
      <div class="alta-exp-campos">
        <label>Nombre de la persona o contacto<input type="text" name="nombre" autocomplete="name" /></label>
        <label>Razón social<input type="text" name="razon_social" autocomplete="organization" maxlength="200" /></label>
        <label>Email de contacto (obligatorio)<input type="email" name="email" autocomplete="email" required /></label>
        <label>Tipo previsto (opcional)<select name="tipo_previsto"><option value="">Sin decidir</option>${Object.entries(TIPOS_PREVISTOS_UI).map(([id, nombre]) => `<option value="${id}">${nombre}</option>`).join('')}</select></label>
      </div>
      <details class="alta-exp-opcionales"><summary>Más datos de contacto y deuda (opcional)</summary><div class="alta-exp-campos">
        <label>Teléfono (opcional)<input type="tel" name="telefono" autocomplete="tel" /></label>
        <label>DNI/NIE (opcional)<input type="text" name="dni" /></label>
        <label>Domicilio (opcional)<input type="text" name="domicilio" /></label>
        <label>Deuda total aproximada (€, opcional)<input type="number" step="0.01" min="0" name="deuda_total" /></label>
      </div></details>
      ${puede('comentarios') ? '<label>Comentario interno (opcional)<textarea name="comentario_interno" rows="3" maxlength="4000" aria-describedby="alta-exp-privado"></textarea></label><p id="alta-exp-privado" class="muted">Solo lo ve el equipo. No se incluye en el correo ni en el portal del cliente.</p>' : ''}
      ${puede('propuestas')?`<details class="alta-exp-opcionales"><summary>Registrar aceptación de una propuesta previa (opcional)</summary>
        <p class="muted">Solo si has verificado el pago y tienes la referencia exacta de una oferta ya registrada. No registra una firma ni comprueba el pago.</p>
        <div class="alta-exp-campos"><label>Origen de la propuesta<select name="fuente_oferta"><option value="">Sin vincular</option><option value="parallel">Parallel</option><option value="claude">Claude</option></select></label>
        <label>Referencia exacta de la oferta<input name="ref_oferta" maxlength="100" autocomplete="off" /></label></div>
        <label class="oferta-pago-confirmacion"><input type="checkbox" name="confirma_pago_oferta" value="si" /> He comprobado el pago y marco esta oferta como aceptada</label></details>`:''}
      <p id="alta-exp-estado" role="status"></p>
      <div class="modal-acciones">
        <button type="button" class="btn-secondary" id="modal-cancelar">Cancelar</button>
        <button type="submit" class="btn-primary">Crear y enviar enlace</button>
      </div>
    </form>
  `);
  const form = document.getElementById('form-nuevo-expediente');
  const estado = form.querySelector('#alta-exp-estado');
  const boton = form.querySelector('button[type=submit]');
  form.elements.nombre.focus();
  document.getElementById('modal-cancelar').addEventListener('click', cerrarModal);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (boton.disabled) return;
    const body = Object.fromEntries(new FormData(form).entries());
    if (!body.nombre.trim() && !body.razon_social.trim()) {
      estado.textContent = 'Escribe el nombre de la persona o la razón social.';
      form.elements.nombre.focus();
      return;
    }
    boton.disabled = true;
    try {
      const { link } = await api('/expedientes', { method: 'POST', body: JSON.stringify(body) });
      cerrarModal();
      if (origen==='documental') cargarDocumental(); else cargarExpedientes();
      abrirModal(`
        <h3>Expediente creado</h3>
        <p>El sistema ha intentado enviar el correo de acceso al cliente. Eso no confirma la entrega.</p>
        <label>Enlace de Documental<input type="text" readonly value="${escapeHtml(link)}" onclick="this.select()" /></label>
        <div class="modal-acciones"><button class="btn-primary" id="modal-ok">Entendido</button></div>
      `);
      document.getElementById('modal-ok').addEventListener('click', cerrarModal);
    } catch (err) {
      estado.textContent = err.message;
      boton.disabled = false;
    }
  });
}
document.getElementById('btn-nuevo-expediente').addEventListener('click', () => abrirAltaExpediente('expedientes'));
document.getElementById('btn-nuevo-documental').addEventListener('click', () => abrirAltaExpediente('documental'));

// ---------------------------------------------------------------------
// IMPAGADOS (recobro de honorarios)
// ---------------------------------------------------------------------

function etiquetaNivelAviso(impago) {
  if (impago.estado === 'pagado') return '<span class="badge badge-completo">Pagado</span>';
  const mapa = {
    0: ['Pendiente de primer aviso', 'badge-progreso'],
    1: ['Recordatorio enviado', 'badge-progreso'],
    2: ['Suspensión notificada', 'badge-redaccion'],
  };
  if (impago.nivel_aviso >= 3) return '<span class="badge badge-danger">Aviso previo a reclamación judicial</span>';
  const [texto, clase] = mapa[impago.nivel_aviso] || [`Nivel ${impago.nivel_aviso}`, 'badge-progreso'];
  return `<span class="badge ${clase}">${texto}</span>`;
}

async function marcarImpagoPagado(id, onDone) {
  if (!confirm('Si ya has comprobado el cobro, confirma para marcar esta cuota como pagada y detener sus próximos avisos. Esta acción no cobra ni verifica el pago.')) return;
  try { await api(`/impagos/${id}/pagado`, { method: 'POST', body: '{}' }); if (onDone) onDone(); } catch (err) { alert('No se ha marcado como pagado. ' + err.message); }
}

async function cargarImpagados() {
  const { impagos } = await api('/impagos');
  const tbody = document.getElementById('tabla-impagados');
  const vacio = document.getElementById('impagados-vacio');

  if (impagos.length === 0) {
    tbody.innerHTML = '';
    vacio.classList.remove('hidden');
    return;
  }
  vacio.classList.add('hidden');

  tbody.innerHTML = impagos
    .map(
      (imp) => `
    <tr data-id="${imp.id}">
      <td data-columna="Cliente">${escapeHtml(imp.cliente_nombre)}</td>
      <td data-columna="Importe">${Number(imp.importe).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</td>
      <td data-columna="Concepto">${escapeHtml(imp.concepto || '—')}</td>
      <td data-columna="Fecha de impago">${fmtFecha(imp.fecha_impago)}</td>
      <td data-columna="Estado y aviso">${etiquetaNivelAviso(imp)}</td>
      <td data-columna="Acciones">
        <button class="btn-secondary" data-id="${imp.expediente_id}" data-accion="ver">Ver expediente</button>
        ${imp.estado === 'pendiente' && puede('impagos.gestionar') ? `<button class="btn-secondary" data-id="${imp.id}" data-accion="pagado">Marcar pagado</button>` : ''}
      </td>
    </tr>`
    )
    .join('');

  tbody.querySelectorAll('button[data-accion="ver"]').forEach((btn) => {
    btn.addEventListener('click', () => abrirDetalle(Number(btn.dataset.id), 'impagados'));
  });
  tbody.querySelectorAll('button[data-accion="pagado"]').forEach((btn) => {
    btn.addEventListener('click', () => marcarImpagoPagado(Number(btn.dataset.id), cargarImpagados));
  });
}

// ---------------------------------------------------------------------
// DETALLE DE EXPEDIENTE
// ---------------------------------------------------------------------

let vistaOrigenDetalle = 'expedientes';
let turnoDetalle = 0;
let pestanaFicha = 'datos';

document.getElementById('btn-volver').addEventListener('click', () => cargarVista(vistaOrigenDetalle === 'preparar-demandas-documental' ? 'preparar-demandas' : vistaOrigenDetalle));

async function abrirDetalle(id, origen) {
  vistaOrigenDetalle = origen || 'expedientes';
  pestanaFicha = origen === 'impagados' ? 'impagos' : 'datos';
  document.querySelectorAll('.view').forEach((v) => v.classList.add('hidden'));
  document.getElementById('view-detalle').classList.remove('hidden');
  document.getElementById('detalle-contenido').textContent = 'Cargando expediente…';
  marcarNavegacion(vistaOrigenDetalle === 'preparar-demandas-documental' ? 'preparar-demandas' : vistaOrigenDetalle);

  document.getElementById('btn-volver').textContent = origen?.startsWith('preparar-demandas') ? '← Volver a Redactar demandas' : origen === 'abogados' ? '← Volver a Abogados' : origen === 'documental' ? '← Volver a Documental' : '← Volver a Expedientes';
  await renderDetalle(id);
  document.getElementById('ficha-titulo')?.focus({preventScroll:true});
}

function renderFichaCliente(expediente) {
  return `
    <div class="bloque-card ficha-datos-card">
      <div class="ficha-datos-titulo">
        <h3>Datos del cliente</h3>
        <p class="ficha-auto">Los cambios se guardan al salir del campo.</p>
      </div>
      <div class="ficha-grupos">
        <fieldset class="ficha-grupo"><legend>Identificación</legend>
          ${expediente.razon_social ? `<dl class="ficha-tipo"><dt>Razón social</dt><dd>${escapeHtml(expediente.razon_social)}</dd></dl>` : ''}
          <label for="ficha-dni">DNI/NIE</label><input type="text" id="ficha-dni" value="${escapeHtml(expediente.dni || '')}" />
          <label for="ficha-domicilio">Domicilio</label><input type="text" id="ficha-domicilio" value="${escapeHtml(expediente.domicilio || '')}" />
        </fieldset>
        <fieldset class="ficha-grupo"><legend>Expediente y cobros</legend>
          <dl class="ficha-tipo"><dt>Tipo previsto</dt><dd>${escapeHtml(TIPOS_PREVISTOS_UI[expediente.tipo_previsto] || 'Sin decidir')}</dd></dl>
          <label for="ficha-codigo">Código en el panel de cobros</label><input type="text" id="ficha-codigo" placeholder="DEB… o CDEB…" value="${escapeHtml(expediente.codigo || '')}" />
          <label for="ficha-deuda">Deuda total aproximada (€)</label><input type="number" step="0.01" min="0" id="ficha-deuda" value="${expediente.deuda_total ?? ''}" />
        </fieldset>
      </div>
    </div>`;
}

async function renderDetalle(id) {
  const turno = ++turnoDetalle;
  const esDocumental = ['documental','preparar-demandas-documental'].includes(vistaOrigenDetalle);
  const peticiones = [api(`/expedientes/${id}`), obtenerFases()];
  if (!esDocumental) {
    peticiones.push(api(`/expedientes/${id}/comentarios`), rolOperativo() ? Promise.resolve(null) : api(`/expedientes/${id}/propuestas`), puede('impagos.ver') ? api(`/expedientes/${id}/impagos`) : Promise.resolve({impagos:[]}));
  }
  const [{ expediente, progreso, link, seguimiento }, fases, comentariosRes, propuestasRes, impagosRes] = await Promise.all(peticiones);
  if (turno !== turnoDetalle) return;
  const cont = document.getElementById('detalle-contenido');

  const faseActual = seguimiento?.etiquetaEquipo || fases.find(f => f.value === expediente.fase)?.label || 'Sin fase registrada';
  const opcionesFase = fases.map(f => `<option value="${f.value}">${escapeHtml(f.label)}</option>`).join('');
  const enlaceSeccion = (id, texto) => `<button type="button" class="btn-secondary ficha-salto" data-ir="${id}">${texto}</button>`;
  const cabecera = `
    <header class="detalle-header ficha-hero">
      <div class="ficha-identidad">
        <p class="exp-kicker">${esDocumental ? 'Documental · Seguimiento' : (vistaOrigenDetalle==='abogados' || vistaOrigenDetalle==='preparar-demandas') ? 'Abogados · Ficha jurídica' : 'Expedientes · Ficha interna'}</p>
        <h2 id="ficha-titulo" tabindex="-1">${escapeHtml(expediente.nombre)}</h2>
        <p class="ficha-contacto">${escapeHtml(expediente.email)}${expediente.telefono ? ' · ' + escapeHtml(expediente.telefono) : ''}</p>
        <p class="ficha-meta">Abogado: <b>${escapeHtml(expediente.abogado || 'Sin asignar')}</b> <span>Alta: <b>${fmtFecha(expediente.created_at)}</b></span></p>
      </div>
      <div class="ficha-estado">
        <p class="ficha-etiqueta">Fase actual</p><strong id="ficha-fase-actual">${escapeHtml(faseActual)}</strong>
        <details class="ficha-editar-fase" ${puede('expedientes.fase') ? '' : 'hidden'}><summary>Cambiar fase</summary>
          <form id="ficha-form-fase"><p class="ficha-aviso">Al guardar, el cliente verá la nueva etapa en su área privada.</p><label>Nueva fase<select id="select-fase">
            <option value="">Selecciona una etapa</option>${opcionesFase}
          </select></label><button class="btn-primary" type="submit" disabled>Guardar fase</button><button id="ficha-cancelar-fase" class="btn-secondary" type="button">Cancelar</button></form>
        </details>
        <p id="ficha-fase-estado" role="status" class="ficha-aviso"></p>
      </div>
      ${esDocumental ? `<nav class="ficha-atajos" aria-label="Acciones del expediente">${enlaceSeccion('ficha-checklist','Revisar checklist')}
        <button class="btn-secondary" id="btn-copiar-enlace">Copiar enlace del cliente</button>
        <button class="btn-secondary" id="btn-descargar-zip">Descargar documentos (.zip)</button>
        ${puede('expedientes.fase') && progreso.porcentajeTotal >= 100 && expediente.estado !== 'en_redaccion' ? '<button class="btn-primary" id="btn-marcar-redaccion">Marcar como «en redacción»</button>' : ''}
      </nav>` : ''}
    </header>`;
  if (esDocumental) {
    const consultas = puede('documental.mensajes') ? '<section class="bloque-card" aria-labelledby="ficha-consultas-titulo"><h3 id="ficha-consultas-titulo">Comentarios y dudas del cliente</h3><p class="muted">Mensajes enviados desde Documental para este expediente. No son notas internas.</p><div id="ficha-consultas-contenido" aria-live="polite">Cargando comentarios…</div></section>' : '';
    cont.innerHTML = `${cabecera}${consultas}<section id="ficha-checklist" tabindex="-1" aria-label="Checklist documental"><div class="ficha-progreso"><div><b>${progreso.porcentajeTotal}%</b> aportado</div><div><b>${progreso.porcentajeValidado}%</b> validado</div><div>${badgeEstado(expediente.estado)}</div></div>${progreso.bloques.map((b) => renderBloqueDetalle(id, b)).join('')}</section>
       <div class="detalle-acciones"><button type="button" class="btn-secondary" id="btn-descargar-zip-final">Descargar todos los documentos (.zip)</button></div>`;
    const consultasCont = cont.querySelector('#ficha-consultas-contenido');
    if (consultasCont) api(`/expedientes/${id}/mensajes-documental`).then(({ mensajes }) => {
      if (!consultasCont.isConnected) return;
      consultasCont.innerHTML = mensajes.length ? `${mensajes.length === 100 ? '<p class="muted">Se muestran los 100 comentarios más recientes.</p>' : ''}<ol class="lista-comentarios" style="list-style:none;padding:0">${mensajes.map(m => `<li class="comentario"><div class="comentario-cabecera"><b>Cliente</b> <time datetime="${escapeHtml(m.created_at)}">${fmtFechaHora(m.created_at)}</time></div><p class="comentario-texto" style="white-space:pre-wrap;overflow-wrap:anywhere">${escapeHtml(m.texto)}</p></li>`).join('')}</ol>` : '<p class="muted">El cliente aún no ha enviado comentarios.</p>';
    }).catch(() => { consultasCont.textContent = 'No se han podido cargar los comentarios. Vuelve a abrir el expediente para reintentar.'; });
  } else {
    const vistas = [
      ['datos', 'Datos del cliente', renderFichaCliente(expediente)],
      ['comentarios', 'Comentarios internos', renderComentarios(comentariosRes.comentarios), comentariosRes.comentarios.length],
      ...(!propuestasRes ? [] : [['propuestas', puede('propuestas') ? 'Propuestas' : 'Historial de propuestas', puede('propuestas') ? renderPropuestas(propuestasRes.propuestas, expediente) : `<div class="bloque-card"><h3>Historial de propuestas</h3>${renderHistorialPropuestas(propuestasRes.propuestas)}</div>`]]),
    ];
    if (puede('impagos.ver')) vistas.push(['impagos', 'Impagados', renderImpagos(impagosRes.impagos)]);
    if (!vistas.some(([k]) => k === pestanaFicha)) pestanaFicha = 'datos';
    cont.innerHTML = `${cabecera}<div class="ficha-pestanas" role="tablist" aria-label="Secciones del expediente">
      ${vistas.map(([k, texto, , n]) => `<button type="button" role="tab" data-ficha="${k}" id="tab-ficha-${k}" aria-controls="ficha-${k}">${texto}${n !== undefined ? ` <span class="ficha-cuenta">${n}</span>` : ''}</button>`).join('')}
      </div>
      ${vistas.map(([k, , contenido]) => `<section id="ficha-${k}" data-panel-ficha="${k}" role="tabpanel" tabindex="0" aria-labelledby="tab-ficha-${k}">${contenido}</section>`).join('')}`;
    const tabs = Array.from(cont.querySelectorAll('[data-ficha]'));
    const activar = k => {
      pestanaFicha = k;
      for (const btn of tabs) {
        const elegida = btn.dataset.ficha === k;
        btn.setAttribute('aria-selected', String(elegida));
        btn.tabIndex = elegida ? 0 : -1;
      }
      cont.querySelectorAll('[data-panel-ficha]').forEach(p => { p.hidden = p.dataset.panelFicha !== k; });
    };
    tabs.forEach((btn, i) => {
      btn.addEventListener('click', () => activar(btn.dataset.ficha));
      btn.addEventListener('keydown', e => {
        const j = { ArrowRight:(i+1)%tabs.length, ArrowLeft:(i+tabs.length-1)%tabs.length, Home:0, End:tabs.length-1 }[e.key];
        if (j === undefined) return;
        e.preventDefault(); activar(tabs[j].dataset.ficha); tabs[j].focus();
      });
    });
    activar(pestanaFicha);
  }

  cont.querySelectorAll('.ficha-salto').forEach(b => b.addEventListener('click', () => {
    const destino = document.getElementById(b.dataset.ir);
    destino.focus({preventScroll:true}); destino.scrollIntoView({block:'start'});
  }));
  const formFase = document.getElementById('ficha-form-fase');
  const selectFase = document.getElementById('select-fase');
  const guardarFase = formFase.querySelector('button');
  const avisoFase = document.getElementById('ficha-fase-estado');
  let etapaGuardada = seguimiento;
  selectFase.addEventListener('change', () => { guardarFase.disabled = !selectFase.value || selectFase.value === etapaGuardada?.value; avisoFase.textContent = ''; });
  document.getElementById('ficha-cancelar-fase').addEventListener('click', () => {
    if (selectFase.disabled) return;
    selectFase.value = ''; guardarFase.disabled = true; avisoFase.textContent = '';
    formFase.parentElement.open = false;
    formFase.parentElement.querySelector('summary').focus({preventScroll:true});
  });
  formFase.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fase = selectFase.value;
    if (!fase || fase === etapaGuardada?.value || guardarFase.disabled) return;
    guardarFase.disabled = true; selectFase.disabled = true;
    try {
      const esperada = etapaGuardada && { etapa: etapaGuardada.value, revision: etapaGuardada.revision };
      const nueva = await api(`/expedientes/${id}/fase`, { method:'PUT', body:JSON.stringify({fase, esperada}) });
      etapaGuardada = nueva.seguimiento;
      document.getElementById('ficha-fase-actual').textContent = etapaGuardada.etiquetaEquipo;
      selectFase.value = '';
      formFase.parentElement.open = false;
      formFase.parentElement.querySelector('summary').focus({preventScroll:true});
      avisoFase.textContent = 'Fase guardada.';
    } catch (err) { avisoFase.textContent = 'No se ha guardado. ' + err.message; }
    finally { selectFase.disabled = false; guardarFase.disabled = !selectFase.value || selectFase.value === etapaGuardada?.value; }
  });

  if (esDocumental) {
    document.getElementById('btn-copiar-enlace').addEventListener('click', () => {
      navigator.clipboard?.writeText(link);
      alert('Enlace copiado:\n' + link);
    });
    const descargarZip = () => { window.open(`/api/admin/expedientes/${id}/descargar`, '_blank', 'noopener'); };
    document.getElementById('btn-descargar-zip').addEventListener('click', descargarZip);
    document.getElementById('btn-descargar-zip-final').addEventListener('click', descargarZip);
    document.getElementById('btn-marcar-redaccion')?.addEventListener('click', async () => {
      await api(`/expedientes/${id}/marcar-redaccion`, { method: 'POST', body: '{}' });
      renderDetalle(id);
    });

    cont.querySelectorAll('.btn-validar, .btn-desvalidar').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const quitar = btn.classList.contains('btn-desvalidar');
        try {
          const r = await api(`/expedientes/${id}/item/${btn.dataset.itemId}/validar`, { method: quitar ? 'DELETE' : 'POST', body: '{}' });
          if (r.avisoCliente) {
            alert(r.avisoCliente.tipo === 'completa'
              ? 'Documentación 100 % validada: se ha enviado al cliente el correo «Documentación completa».'
              : `El cliente ha llegado al ${r.avisoCliente.hito} % validado: se le ha enviado el aviso con lo que le falta.`);
          }
        } catch (err) {
          alert(err.message);
        }
        renderDetalle(id);
      });
    });

    cont.querySelectorAll('.btn-rechazar').forEach((btn) => {
      btn.addEventListener('click', () => {
        const itemId = btn.dataset.itemId;
        abrirModal(`
          <h3>Solicitar corrección</h3>
          <p class="muted">Explica al cliente qué debe corregir o volver a aportar en este punto.</p>
          <form id="form-rechazo">
            <textarea name="motivo" rows="4" placeholder="Ej: El extracto bancario no incluye los últimos 2 meses" required></textarea>
            <div class="modal-acciones">
              <button type="button" class="btn-secondary" id="modal-cancelar">Cancelar</button>
              <button type="submit" class="btn-primary">Enviar al cliente</button>
            </div>
          </form>
        `);
        document.getElementById('modal-cancelar').addEventListener('click', cerrarModal);
        document.getElementById('form-rechazo').addEventListener('submit', async (e) => {
          e.preventDefault();
          const motivo = new FormData(e.target).get('motivo');
          await api(`/expedientes/${id}/item/${itemId}/rechazar`, {
            method: 'POST',
            body: JSON.stringify({ motivo }),
          });
          cerrarModal();
          renderDetalle(id);
        });
      });
    });

    return;
  }

  // --- A partir de aquí, solo para la vista "Expedientes" (ficha de cliente) ---

  async function guardarFichaCliente() {
    const dni = document.getElementById('ficha-dni').value.trim();
    const domicilio = document.getElementById('ficha-domicilio').value.trim();
    const deuda_total = document.getElementById('ficha-deuda').value;
    await api(`/expedientes/${id}/datos-cliente`, {
      method: 'PUT',
      body: JSON.stringify({ dni, domicilio, deuda_total }),
    });
  }
  ['ficha-dni', 'ficha-domicilio', 'ficha-deuda'].forEach((elId) => {
    document.getElementById(elId).addEventListener('change', guardarFichaCliente);
  });
  document.getElementById('ficha-codigo')?.addEventListener('change', async (e) => {
    try {
      await api(`/expedientes/${id}/codigo`, { method: 'PUT', body: JSON.stringify({ codigo: e.target.value.trim() }) });
    } catch (err) {
      alert(err.message);
    }
  });


  document.getElementById('form-comentario')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const texto = (fd.get('texto') || '').toString().trim();
    if (!texto) return;
    await api(`/expedientes/${id}/comentarios`, { method: 'POST', body: JSON.stringify({ texto }) });
    renderDetalle(id);
  });

  vincularFormularioPropuesta(cont, id, expediente, async () => { const r=await api(`/expedientes/${id}/propuestas`); const historial=cont.querySelector('#historial-propuestas'); if(historial)historial.innerHTML=renderHistorialPropuestas(r.propuestas); });

  document.getElementById('form-impago')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const importe = Number(fd.get('importe'));
    if (!importe || importe <= 0) return alert('El importe debe ser mayor que 0');
    const concepto = (fd.get('concepto') || '').toString().trim();
    const fecha_impago = fd.get('fecha_impago') || '';
    await api(`/expedientes/${id}/impagos`, {
      method: 'POST',
      body: JSON.stringify({ importe, concepto, fecha_impago }),
    });
    renderDetalle(id);
  });

  cont.querySelectorAll('.btn-pagado-impago').forEach((btn) => {
    btn.addEventListener('click', () => marcarImpagoPagado(Number(btn.dataset.id), () => renderDetalle(id)));
  });
}

function renderBloqueDetalle(expedienteId, bloque) {
  return `
    <div class="bloque-card">
      <div class="bloque-card-header">
        <h3>${escapeHtml(bloque.nombre)}</h3>
        <span class="muted">${bloque.completados}/${bloque.total} · ${bloque.porcentaje}%</span>
      </div>
      ${bloque.items
        .map((item) => {
          const r = item.respuesta;
          const estado = r ? r.estado : 'pendiente';
          let valorHtml = '';
          const urlDocumento = `/api/admin/expedientes/${expedienteId}/item/${item.id}/archivo`;
          if (r?.estado === 'aportado') {
            valorHtml = item.tipo === 'documento'
              ? `<div class="item-valor">📎 <a href="${urlDocumento}" target="_blank" rel="noopener">${escapeHtml(r.archivo_nombre || 'documento subido')}</a></div>`
              : `<div class="item-valor">"${escapeHtml(r.valor_texto)}"</div>`;
          } else if (r?.estado === 'rechazado') {
            valorHtml = `<div class="item-valor" style="color:#b3261e">Motivo del rechazo: ${escapeHtml(r.motivo_rechazo)}</div>`;
            if (item.tipo === 'documento' && r.archivo_nombre) {
              valorHtml += `<div class="item-valor"><a href="${urlDocumento}" target="_blank" rel="noopener">Ver el documento rechazado</a></div>`;
            }
          }
          return `
          <div class="item-row">
            <div>
              <div class="item-label">${escapeHtml(item.etiqueta)} ${item.obligatorio ? '' : '<span class="muted">(opcional)</span>'}</div>
              ${item.ayuda ? `<div class="item-ayuda">${linkificar(item.ayuda)}</div>` : ''}
              ${valorHtml}
            </div>
            <div class="item-estado">
              <span class="estado-dot ${estado === 'aportado' && r.validado_at ? 'validado' : estado}" title="${estado === 'aportado' && r.validado_at ? 'Validado' : estado}"></span>
              ${estado === 'aportado' && r.validado_at ? `<span class="item-validado">✔ validado ${fmtFecha(r.validado_at)}</span>` : ''}
              ${estado === 'aportado' && item.tipo === 'documento' ? `<a class="btn-secondary" style="text-decoration:none" href="${urlDocumento}" target="_blank" rel="noopener">Ver</a>` : ''}
              ${estado === 'aportado' && puede('documentos.revisar') ? (r.validado_at
                ? `<button class="btn-secondary btn-desvalidar" data-item-id="${item.id}">Quitar validación</button>`
                : `<button class="btn-validar" data-item-id="${item.id}">Validar</button>`) : ''}
              ${estado === 'aportado' && puede('documentos.revisar') ? `<button class="btn-danger btn-rechazar" data-item-id="${item.id}">Rechazar</button>` : ''}
            </div>
          </div>`;
        })
        .join('')}
    </div>
  `;
}

function fmtFechaHora(iso) {
  return new Date(iso).toLocaleString('es-ES', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function renderComentarios(comentarios) {
  return `
    <div class="bloque-card ficha-notas">
      <div class="bloque-card-header">
        <h3>Comentarios internos</h3>
        <span class="muted">Solo visibles para el equipo, nunca para el cliente</span>
      </div>
      <form id="form-comentario" class="form-comentario">
        <p class="muted" style="margin:0">Se firmará como ${escapeHtml(YO ? YO.nombre : '')}.</p>
        <textarea aria-label="Comentario interno" name="texto" rows="2" placeholder="Escribe una nota sobre este expediente..." required></textarea>
        <button type="submit" class="btn-primary">Añadir comentario</button>
      </form>
      ${
        comentarios.length === 0
          ? '<p class="muted" style="margin-top:.75rem">Todavía no hay comentarios.</p>'
          : `<div class="lista-comentarios">
              ${comentarios
                .map(
                  (c) => `
                <div class="comentario">
                  <div class="comentario-cabecera">
                    <strong>${escapeHtml(c.autor)}</strong>
                    <span class="muted">${fmtFechaHora(c.created_at)}</span>
                  </div>
                  <div class="comentario-texto">${escapeHtml(c.texto)}</div>
                </div>`
                )
                .join('')}
            </div>`
      }
    </div>
  `;
}

function badgePropuesta(estado) {
  return estado === 'aceptada'
    ? '<span class="badge badge-completo">Aceptada</span>'
    : '<span class="badge badge-progreso">Enviada, pendiente de aceptar</span>';
}

function etiquetaTipoPropuesta(tipo) {
  const mapa = {
    segunda_oportunidad: 'Ley de Segunda Oportunidad',
    concurso_empresa: 'Concurso de Acreedores Express',
  };
  return mapa[tipo] || 'Texto libre';
}

// ---------------------------------------------------------------------
// Plantillas de propuesta de honorarios (LSO / Concurso de Empresa Express)
// Generan el texto completo a partir de los datos del formulario. El
// abogado puede editar el resultado en la propia caja de texto antes de
// enviarlo.
// ---------------------------------------------------------------------

function fmtEuros(n) {
  const num = Number(n);
  if (!num && num !== 0) return '';
  return num.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtFechaLarga(valor) {
  const d = valor ? new Date(valor) : new Date();
  return d.toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });
}

function bloqueFormaPago(datos) {
  if (datos.formaPago === 'pronto') {
    return (
      `OPCIÓN PRONTO PAGO: pago único de todo el procedimiento, con un importe de ${fmtEuros(datos.importePronto)} € (IVA incluido).`
    );
  }
  return (
    `CUOTA MENSUAL: ${datos.numCuotas || '__'} cuotas de ${fmtEuros(datos.cuotaImporte)} € al mes (IVA incluido).`
  );
}

function generarTextoSegundaOportunidad(datos) {
  const gastosProcurador = datos.gastosProcurador ? `${fmtEuros(datos.gastosProcurador)} € +IVA, pago único` : '200,00 € +IVA, pago único';
  return `PROPUESTA DE SERVICIOS PROFESIONALES
Ley de la Segunda Oportunidad

En Barcelona, a ${fmtFechaLarga(datos.fecha)}

A la atención de D./Dña. ${datos.nombre}, con DNI/NIE ${datos.dni || '__'}, con domicilio en ${datos.direccion || '__'}.

Como continuación a las conversaciones mantenidas en fechas recientes, le remitimos nuestra propuesta de servicios profesionales para el asesoramiento en el Concurso Consecutivo conforme a la Ley de la Segunda Oportunidad, de acuerdo con la Ley 16/2022, de 5 de septiembre, de reforma del texto refundido de la Ley Concursal.

1. ALCANCE DE NUESTROS SERVICIOS
La presente propuesta comprende los trabajos a realizar para el/la Sr./Sra. ${datos.nombre} conforme a la Ley 16/2022, de 5 de septiembre.

El servicio contratado, además del asesoramiento en su materia durante todo el proceso, incluye:
FASE I: Estudio y recopilación de la documentación.
FASE II: Asesoramiento y formulario.
FASE III: Concurso consecutivo y sentencia.

I.- Estudio y análisis de la situación financiera del cliente.
II.- Recopilación de la documentación e información necesaria para llevar a cabo el procedimiento concursal.
III.- Interposición de la demanda judicial para el concurso consecutivo y su tramitación con la finalidad de alcanzar un plan de pagos o la exoneración de las deudas.

La suma global que se presupuesta es retribución básica del servicio encomendado y no incluye otros servicios profesionales que puedan derivar del inicialmente encargado ni las incidencias o recursos que pudieran plantearse, incluso dentro de la primera instancia.

2. EQUIPO DE TRABAJO
Debify ALSP, S.L., con CIF B42718080, es un despacho profesional especializado en la Ley de la Segunda Oportunidad y concurso de empresa.

3. HONORARIOS
3.1 General
Precio total ${datos.formaPago === 'pronto' ? '(con pronto pago)' : 'fraccionado'}: ${fmtEuros(datos.importeTotal)} € +IVA.

Forma de pago:
${bloqueFormaPago(datos)}

Gastos y suplidos: no incluidos en los honorarios. Procurador de los Tribunales: ${gastosProcurador}.

El sistema de pago de DEBIFY se realiza mediante la plataforma de pago colaboradora WANNME, que enviará un enlace por email y sms para elegir el método de pago.

3.2 Facturación y pago
Las facturas se emiten todos los días 1 de cada mes y se cobran ese mismo día. Los trabajos se iniciarán con el cobro de la primera cuota de honorarios.

La prestación de los servicios profesionales por parte de DEBIFY estará condicionada al cumplimiento por el Cliente de las obligaciones económicas asumidas: DEBIFY no procederá a la presentación de la demanda mientras el Cliente no haya satisfecho, al menos, el cincuenta por ciento (50%) del importe total de los honorarios pactados, ni presentará el escrito de solicitud de exoneración del pasivo insatisfecho (EPI) mientras el Cliente no haya satisfecho, al menos, el noventa por ciento (90%) de dichos honorarios. La falta de pago facultará a DEBIFY para suspender las actuaciones profesionales hasta la regularización de las cantidades pendientes.

3.3 Plan de pagos
En caso de tener que elaborar un plan de pagos, los informes semestrales tienen un coste extra de 60 € +IVA por cada informe.

4. DURACIÓN
El presente contrato tendrá la duración necesaria para la realización de los servicios contratados hasta la finalización del proceso o hasta que el Cliente solicite el cese de la prestación de los servicios.

5. CONDICIONES GENERALES
5.1 El incumplimiento del pago de más de 2 mensualidades tendrá como consecuencia la posibilidad de que Debify paralice la prestación del servicio.
5.2 En caso de impago, Debify podrá reclamar judicialmente la totalidad de las mensualidades correspondientes a los trabajos realizados, así como los gastos de devolución, intereses y demás conceptos contenidos en la Ley 3/2004, de 29 de diciembre, de lucha contra la morosidad.
5.3 No se tendrá derecho a la devolución de ninguna cantidad abonada en caso de mala fe, falta de diligencia del cliente, inadmisión de la demanda por errores profesionales ajenos a Debify, desacuerdo del cliente con terceros que impida finalizar el procedimiento, o falta/retraso en el pago de los honorarios.
5.4 El presente contrato quedará extinguido por: a) vencimiento del plazo estipulado, b) cumplimiento de la prestación de los servicios, c) mutuo acuerdo de las partes y d) incumplimiento contractual de las partes.
5.5 Costes de estudio y preparación del expediente: transcurrido el plazo legal de desistimiento, DEBIFY no devolverá las cantidades abonadas por el CLIENTE hasta un importe máximo de MIL EUROS (1.000 €), correspondientes a los servicios ya efectivamente realizados.
5.6 En los supuestos en que se realice un plan de pagos, el cliente asume el posible riesgo de liquidación de la vivienda habitual, la cual se intentará proteger y salvar en todo momento.

6. TRANSPARENCIA
EL CLIENTE se obliga a remitir y facilitar al despacho toda la documentación e información necesaria para el estudio y tramitación del asunto, y a informar de todos los bienes y derechos de su titularidad (vivienda habitual, vehículos, contrato de alquiler, etc.).

El CLIENTE reconoce haber sido informado y acepta la posibilidad de subasta de los bienes que sean de su propiedad en el mismo proceso.

El despacho no asume ninguna función relativa a la verificación de autenticidad, completitud y exactitud de la información que EL CLIENTE proporcione, y no asume responsabilidad en caso de información incompleta, falsa o inexacta, incumplimiento de obligaciones por parte del CLIENTE, no aportación de documentación necesaria, o cualquier acción sobre bienes y derechos llevada a cabo sin conocimiento del despacho.

7. EL CLIENTE HACE CONSTAR
Que ha sido informado por el despacho de las obligaciones que se derivan de la normativa que regula la Ley de Segunda Oportunidad, y manifiesta lo siguiente:
a) Que se encuentra en situación de insolvencia.
b) Que no ha sido condenado en sentencia firme por delitos contra el patrimonio, el orden socioeconómico, falsedad documental, la Hacienda Pública, la Seguridad Social o los derechos de los trabajadores en los 10 años anteriores.
c) Que no ha alcanzado un acuerdo extrajudicial de pagos con los acreedores u obtenida homologación judicial de un acuerdo de refinanciación ni ha sido declarado en concurso de acreedores en los últimos 5 años.
d) Que no se encuentra negociando con sus acreedores un acuerdo de refinanciación ni tiene una solicitud de concurso de acreedores admitida a trámite.
e) Que es conocedor de que cualquier acuerdo extrajudicial de pagos o extinción de deudas no afectará a las deudas con las administraciones públicas.
f) Que mientras dure el procedimiento se compromete a no utilizar tarjetas de crédito, endeudarse ni pedir créditos, ni realizar compras o ventas de bienes muebles o inmuebles relevantes.
g) El cliente otorga su consentimiento expreso para la cesión del presente contrato de prestación de servicios.
h) El CLIENTE queda informado de que la exoneración del pasivo insatisfecho podrá ser denegada si el órgano judicial aprecia sobreendeudamiento negligente o temerario.
i) El CLIENTE se obliga a cumplimentar de forma completa, veraz y en plazo los formularios habilitados en la plataforma de Debify, imprescindibles para la correcta preparación y presentación de la demanda.

8. DATOS DE CARÁCTER PERSONAL
En cumplimiento de la normativa sobre protección de datos de carácter personal, el Cliente queda informado de que sus datos personales quedan incorporados en ficheros cuya responsabilidad corresponde a DEBIFY ALSP, S.L. Para el ejercicio de sus derechos, el Cliente podrá dirigirse a info@debify.es.

Ambas partes firman el presente Encargo de Servicios Profesionales en señal de conformidad con los términos que en esta propuesta se describen.`;
}

function generarTextoConcursoEmpresa(datos) {
  return `PROPUESTA DE SERVICIOS PROFESIONALES
Concurso de Acreedores Express

En Barcelona, a ${fmtFechaLarga(datos.fecha)}

A la atención de D./Dña. ${datos.nombre}, con DNI/NIE ${datos.dni || '__'}, en representación de ${datos.razonSocial || '__'}, con CIF ${datos.cifEmpresa || '__'} y domicilio en ${datos.direccion || '__'}.

Como continuación a las conversaciones mantenidas en fechas recientes, le remitimos nuestra propuesta de servicios profesionales para el acompañamiento en el concurso de acreedores exprés de ${datos.razonSocial || '__'}, con CIF ${datos.cifEmpresa || '__'} y domicilio en ${datos.direccion || '__'}.

1. ALCANCE DE NUESTROS SERVICIOS
La presente propuesta comprende los trabajos a realizar conforme al Real Decreto Legislativo 1/2020, por el que se aprueba el texto refundido de la Ley Concursal.

El procedimiento que incluye el servicio es el siguiente:
FASE I: Estudio documentación.
FASE II: Redacción demanda de concurso.
FASE III: Seguimiento proceso.
FASE IV: Auto de declaración de concurso y conclusión del mismo.

I.- Revisión de documentación para confección de demanda de concurso, con recomendación de ajustes al balance de situación.
II.- Redacción de demanda de concurso y anexo de documentación conforme a la Ley. Contratación de procurador y presentación de la demanda al juzgado.
III.- Seguimiento judicial de la demanda de concurso de acreedores.
IV.- Cierre del concurso de acreedores y seguimiento de extinción de la sociedad en el Registro Mercantil.

La suma global que se presupuesta es retribución básica del servicio encomendado y no incluye otros servicios profesionales que puedan derivar del inicialmente encargado ni las incidencias o recursos que pudieran plantearse. En caso de acuerdo o desistimiento unilateral por parte del cliente, no se devolverá ninguna cantidad.

2. EQUIPO DE TRABAJO
Debify ALSP, S.L., con CIF B42718080, es un despacho profesional especializado en la Ley de la Segunda Oportunidad y concurso de empresa.

3. HONORARIOS
3.1 General
Precio total: ${fmtEuros(datos.importeTotal)} € +IVA.
No están incluidos los gastos de Procurador y posibles gastos de registro mercantil${datos.gastosProcurador ? `, que ascienden a ${fmtEuros(datos.gastosProcurador)} € (IVA incluido)` : ''}.

Forma de pago:
${bloqueFormaPago(datos)}

El sistema de pago de DEBIFY se realiza mediante la plataforma de pago colaboradora WANNME, que enviará un enlace por email y sms para elegir el método de pago.

3.2 Facturación y pago
Las facturas son pagaderas de acuerdo con los datos incluidos en las mismas, en el plazo de un mes a contar desde la fecha de su emisión. Los trabajos se iniciarán con el cobro de la primera partida de honorarios. En caso de acuerdo o desistimiento unilateral por parte del cliente, no se devolverá ninguna cantidad.

3.3 Plan de pagos
En caso de tener que elaborar un plan de pagos, los informes semestrales tienen un coste extra de 60 € +IVA por cada informe.

4. DURACIÓN
El presente contrato tendrá la duración necesaria para la realización de los servicios contratados hasta la finalización del proceso o hasta que el Cliente solicite el cese de la prestación de los servicios.

5. CONDICIONES GENERALES
5.1 La presente propuesta constituye el acuerdo completo entre el Cliente y Debify Alsp, SL, en adelante "DEBIFY", en relación con los servicios descritos.
5.2 No se incluyen honorarios de procurador, suplidos, desplazamientos y tasas.
5.3 El incumplimiento del pago de una mensualidad tendrá como consecuencia la posibilidad de que Debify paralice la prestación del servicio.
5.4 En caso de impago, Debify podrá reclamar judicialmente la totalidad de las mensualidades correspondientes a los trabajos realizados, así como los gastos de devolución, intereses y demás conceptos contenidos en la Ley 3/2004, de 29 de diciembre, de lucha contra la morosidad.
5.5 El cliente autoriza la cesión del presente contrato.
5.6 Costes de estudio y preparación del expediente: transcurrido el plazo legal de desistimiento, DEBIFY no devolverá las cantidades abonadas por el CLIENTE hasta un importe máximo de MIL EUROS (1.000 €), correspondientes a los servicios ya efectivamente realizados.

6. TRANSPARENCIA
EL CLIENTE se obliga a remitir y facilitar al despacho toda la documentación e información necesaria para el estudio y tramitación del asunto, y a informar de todos los bienes y derechos de su titularidad. El despacho no asume ninguna función relativa a la verificación de autenticidad, completitud y exactitud de la información que EL CLIENTE proporcione.

7. EL CLIENTE HACE CONSTAR
a) Que se encuentra en situación de insolvencia.
b) Que no ha sido condenado en sentencia firme por delitos contra el patrimonio, el orden socioeconómico, falsedad documental, la Hacienda Pública, la Seguridad Social o los derechos de los trabajadores en los 10 años anteriores.
c) Que no ha alcanzado un acuerdo extrajudicial de pagos con los acreedores u obtenida homologación judicial de un acuerdo de refinanciación ni ha sido declarado en concurso de acreedores en los últimos 5 años.
d) Que no se encuentra negociando con sus acreedores un acuerdo de refinanciación ni tiene una solicitud de concurso de acreedores admitida a trámite.
e) Que es conocedor de que cualquier acuerdo extrajudicial de pagos o extinción de deudas no afectará a las deudas con las administraciones públicas.
f) Que mientras dure el procedimiento se compromete a no utilizar tarjetas de crédito, endeudarse ni pedir créditos, ni realizar compras o ventas de bienes muebles o inmuebles relevantes.
g) El cliente otorga su consentimiento expreso para la cesión del presente contrato de prestación de servicios.

8. DATOS DE CARÁCTER PERSONAL
En cumplimiento de la normativa sobre protección de datos de carácter personal, el Cliente queda informado de que sus datos personales quedan incorporados en ficheros cuya responsabilidad corresponde a DEBIFY ALSP, S.L. Para el ejercicio de sus derechos, el Cliente podrá dirigirse a info@debify.es.

Ambas partes firman el presente Encargo de Servicios Profesionales en señal de conformidad con los términos que en esta propuesta se describen.`;
}

function leerDatosFormularioPropuesta(form, expediente) {
  const fd = new FormData(form);
  return {
    nombre: (fd.get('p_nombre') || expediente.nombre || '').toString().trim(),
    dni: (fd.get('p_dni') || '').toString().trim(),
    direccion: (fd.get('p_direccion') || '').toString().trim(),
    razonSocial: (fd.get('p_razon_social') || '').toString().trim(),
    cifEmpresa: (fd.get('p_cif_empresa') || '').toString().trim(),
    fecha: (fd.get('p_fecha') || '').toString().trim(),
    importeTotal: fd.get('p_importe_total'),
    formaPago: (fd.get('p_forma_pago') || 'cuota').toString(),
    cuotaImporte: fd.get('p_cuota_importe'),
    numCuotas: fd.get('p_num_cuotas'),
    importePronto: fd.get('p_importe_pronto'),
    gastosProcurador: fd.get('p_gastos_procurador'),
  };
}

function actualizarCamposPlantilla(cont) {
  const tipo = cont.querySelector('#select-tipo-propuesta').value;
  cont.querySelector('#campos-plantilla-propuesta').classList.toggle('hidden', tipo === 'libre');
  cont.querySelector('#campos-empresa-propuesta').classList.toggle('hidden', tipo !== 'concurso_empresa');
  const formaPago = cont.querySelector('input[name="p_forma_pago"]:checked')?.value || 'cuota';
  cont.querySelector('#campos-forma-cuota').classList.toggle('hidden', formaPago !== 'cuota');
  cont.querySelector('#campos-forma-pronto').classList.toggle('hidden', formaPago !== 'pronto');
}

async function cargarHistoricoPropuestas(turno) {
  const cuerpo=document.getElementById('prop-historico-filas'), estado=document.getElementById('prop-historico-estado');
  const buscar=document.getElementById('prop-historico-buscar'), filtro=document.getElementById('prop-historico-filtro');
  cuerpo.replaceChildren(); estado.textContent='Cargando propuestas…'; buscar.oninput=filtro.onchange=null;
  const fecha=v=>{const d=new Date(v);return v && Number.isFinite(+d)?new Intl.DateTimeFormat('es-ES',{dateStyle:'medium',timeStyle:'short',timeZone:'Europe/Madrid'}).format(d):'Sin fecha';};
  try {
    const {propuestas,aceptacionesManuales=[]}=await api('/propuestas');
    const registros=[...propuestas,...aceptacionesManuales.map(p=>({...p,id:p.referencia,estado:'aceptada_manual',aceptada_at:p.aceptada_manual_at}))].sort((a,b)=>String(b.creada_at||b.enviada_at||'').localeCompare(String(a.creada_at||a.enviada_at||'')));
    if(turno!==cargaVistaPropuestas)return;
    const pintar=()=>{
      const q=buscar.value.trim().toLocaleLowerCase('es');
      const lista=registros.filter(p=>(!filtro.value||(['borrador','confirmado','no_confirmado','legado','procesando'].includes(filtro.value)?p.estado_envio===filtro.value:p.estado===filtro.value))&&[p.nombre,p.codigo,String(p.id),'#'+p.id].some(v=>String(v||'').toLocaleLowerCase('es').includes(q)));
      estado.textContent=filtro.value==='firmada'?'Firma no disponible: no hay una fuente de firmas vinculada a Debify.':lista.length?`${lista.length} de ${registros.length} propuestas`:registros.length?'No hay resultados para esos filtros.':'Aún no hay propuestas registradas en Debify.';
      cuerpo.innerHTML=lista.map(p=>`<tr><td data-label="Cliente"><strong>${escapeHtml(p.nombre||'Sin cliente asignado')}</strong><small>${p.fuente?`${escapeHtml(p.fuente)} · `:'#'}${escapeHtml(p.id)}${p.codigo?' · '+escapeHtml(p.codigo):''}</small></td><td data-label="Registro de envío"><div>${escapeHtml(({borrador:"Borrador · sin enviar",procesando:"Envío pendiente de confirmación",confirmado:"Aceptado por el proveedor",no_confirmado:"Intento sin confirmación",legado:"Registro previo · sin acuse"})[p.estado_envio]||"Registro externo")}<small>${escapeHtml(fecha(p.enviada_at||p.intento_at||p.creada_at))}</small>${p.estado_envio==='borrador'?`<button type="button" data-editar-borrador="${Number(p.id)}" class="btn-secondary">Editar borrador</button>`:''}${p.expediente_id && Number.isSafeInteger(p.id)?` <button type="button" data-ver-propuesta="${Number(p.id)}" aria-expanded="false" class="btn-secondary">Ver propuesta</button>`:''}</div></td><td data-label="Aceptación"><div>${p.estado.startsWith('aceptada')?`<span class="badge badge-completo">${p.estado==='aceptada_manual'?'Aceptación manual al alta':'Aceptada online'}</span><small>${escapeHtml(fecha(p.aceptada_at))}</small>`:'Sin aceptación registrada'}</div></td><td data-label="Firma"><div></div></td></tr>`).join('');
    };
    buscar.oninput=filtro.onchange=pintar; pintar();
  }catch{if(turno===cargaVistaPropuestas) estado.textContent='No se pudo cargar el histórico. Vuelve a abrir Propuestas para reintentar.';}
}

let cargaVistaPropuestas = 0;
async function cargarVistaPropuestas() {
  const turno = ++cargaVistaPropuestas;
  cargarHistoricoPropuestas(turno);
  const cont = document.getElementById('contenido-propuestas');
  const nueva = document.getElementById('btn-nueva-propuesta');
  cont.replaceChildren();
  nueva.setAttribute('aria-expanded', 'false');
  nueva.onclick = () => {
    const existente = cont.querySelector('#select-tipo-propuesta');
    if (existente) { existente.focus(); return; }
    abrirEditor();
  };
  document.getElementById('prop-historico-filas').onclick=async e=>{
    const botonVer=e.target.closest('[data-ver-propuesta]');
    if(botonVer){
      const fila=botonVer.closest('tr'), abierta=fila.nextElementSibling;
      if(abierta&&abierta.classList.contains('prop-detalle')){abierta.remove();botonVer.setAttribute('aria-expanded','false');botonVer.textContent='Ver propuesta';return;}
      const idVer=Number(botonVer.dataset.verPropuesta);
      botonVer.disabled=true; botonVer.textContent='Cargando…';
      try{
        const {propuesta}=await api('/propuestas/'+idVer+'/detalle');
        if(turno!==cargaVistaPropuestas || !fila.isConnected)return;
        const fmt=v=>{const d=new Date(v);return v&&Number.isFinite(+d)?new Intl.DateTimeFormat('es-ES',{dateStyle:'medium',timeZone:'Europe/Madrid'}).format(d):null;};
        const aceptada=propuesta.estado==='aceptada'?fmt(propuesta.aceptada_at):null;
        const detalle=document.createElement('tr');
        detalle.className='prop-detalle';
        detalle.innerHTML=`<td colspan="4"><div class="prop-detalle-caja"><p class="muted">Copia de la propuesta registrada en Debify${aceptada?`, aceptada online el ${escapeHtml(aceptada)}`:''}. No es el documento firmado: la firma no está vinculada.</p><div class="prop-detalle-texto">${escapeHtml(propuesta.texto||'Esta propuesta no tiene texto guardado.')}</div></div></td>`;
        fila.after(detalle); botonVer.setAttribute('aria-expanded','true'); botonVer.textContent='Cerrar propuesta';
      }catch(err){if(turno===cargaVistaPropuestas && fila.isConnected)document.getElementById('prop-historico-estado').textContent=err.message; botonVer.textContent='Ver propuesta';}
      finally{botonVer.disabled=false;}
      return;
    }
    const id=Number(e.target.closest('[data-editar-borrador]')?.dataset.editarBorrador);
    if(!id)return;
    try{const {propuesta}=await api('/propuestas/'+id);await abrirEditor(propuesta);cont.scrollIntoView({block:'start'});}
    catch(err){document.getElementById('prop-historico-estado').textContent=err.message;}
  };
  async function abrirEditor(borrador=null) {
    nueva.setAttribute('aria-expanded', 'true');
    cont.innerHTML = renderPropuestas([], {}, { editorIndependiente: true });
    const estado = cont.querySelector('#estado-propuestas');
    const selector = cont.querySelector('#elegir-expediente-propuesta');
    const buscar = cont.querySelector('#buscar-expediente-propuesta');
    const historial = cont.querySelector('#historial-propuestas');
    const enviar = cont.querySelector('#form-propuesta button[type="submit"]');
    const aviso = cont.querySelector('#aviso-envio-propuesta');
    const destinatario = cont.querySelector('#destinatario-propuesta');
    let expedientes = [];
    let secuencia = 0;
    let seleccionado = null;
    let intento = false;
    let destinoBorrador=borrador?.expediente_id||null;
    if(destinoBorrador)cont.querySelector('#btn-guardar-borrador').disabled=true;
    cont.querySelector('#btn-cerrar-propuesta').onclick=()=>{cont.replaceChildren();nueva.setAttribute('aria-expanded','false');nueva.focus();};
    if(borrador){cont.querySelector('#textarea-propuesta').value=borrador.texto||'';cont.querySelector('#select-tipo-propuesta').value=borrador.tipo||'libre';}
    const vigente = () => turno === cargaVistaPropuestas && selector.isConnected;
    const actualizarBoton = () => {
      enviar.disabled = !seleccionado || intento;
      aviso.textContent = seleccionado ? 'La propuesta solo se enviará cuando confirmes.' : 'Para enviar, primero selecciona y verifica el expediente destinatario.';
    };
    const mostrarResultados = () => {
      const conservar = selector.value;
      const filtro = buscar.value.trim().toLocaleLowerCase('es');
      const fil = expedientes.filter(e => [e.nombre,e.codigo,e.email].some(x => String(x||'').toLocaleLowerCase('es').includes(filtro)));
      const opciones = fil.slice(0,100);
      if (conservar && !opciones.some(e => String(e.id) === conservar)) {
        const actual = expedientes.find(e => String(e.id) === conservar);
        if (actual) opciones.unshift(actual);
      }
      selector.replaceChildren(new Option('Selecciona un expediente',''));
      for (const e of opciones) selector.add(new Option([e.codigo,e.nombre,e.email].filter(Boolean).join(' · '), e.id));
      selector.value = conservar;
      estado.textContent = fil.length > 100 ? 'Afina la búsqueda para encontrar el expediente.' : fil.length ? '' : 'No hay expedientes que coincidan con la búsqueda.';
    };
    const abrir = async () => {
      const n = ++secuencia;
      const id = Number(selector.value);
      seleccionado = null;
      cont.querySelector('#btn-guardar-borrador').disabled=!!id;
      actualizarBoton();
      historial.replaceChildren();
      destinatario.textContent = id ? 'Verificando el destinatario…' : 'Aún no has elegido destinatario.';
      if (!id) return;
      try {
        const [{ expediente }, { propuestas }] = await Promise.all([api(`/expedientes/${id}`), api(`/expedientes/${id}/propuestas`)]);
        if (!vigente() || n !== secuencia) return;
        if (!expediente.email) { destinatario.textContent = 'El expediente no tiene correo. No se puede enviar la propuesta.'; return; }
        seleccionado = { id, expediente };
        cont.querySelector('#btn-guardar-borrador').disabled=false;
        destinatario.textContent = 'Destinatario: ' + expediente.email;
        historial.innerHTML = renderHistorialPropuestas(propuestas, true);
        actualizarBoton();
      } catch (err) { if (vigente() && n === secuencia) destinatario.textContent = 'No se pudo verificar el destinatario: ' + err.message; }
    };
    buscar.oninput = mostrarResultados;
    selector.onchange = abrir;
    vincularFormularioPropuesta(cont, null, {}, async () => {
      await cargarHistoricoPropuestas(turno);
      intento=false;
    }, () => seleccionado, (valor) => {
      intento = valor;
      selector.disabled = valor;
      buscar.disabled = valor;
      actualizarBoton();
    },borrador||null);
    actualizarCamposPlantilla(cont);
    actualizarBoton();
    cont.querySelector('#select-tipo-propuesta').focus();
    api('/expedientes').then(res => {
      if (!vigente()) return;
      expedientes = res.expedientes;
      selector.disabled = false;
      buscar.disabled = false;
      if(destinoBorrador){const e=expedientes.find(e=>e.id===destinoBorrador);if(e)selector.add(new Option(e.nombre,e.id));selector.value=String(destinoBorrador);}
      mostrarResultados();
      if(destinoBorrador&&selector.value){destinoBorrador=null;abrir();}
    }).catch(err => { if (vigente()) estado.textContent = 'No se pudieron cargar los expedientes. Puedes continuar redactando.'; });
  }
}

function vincularFormularioPropuesta(cont, id, expediente, alEnviar, destinoActual = () => ({ id, expediente }), bloquear = () => {}, borradorInicial=null) {
  if (!puede('propuestas')) return;
  const selectTipoPropuesta = cont.querySelector('#select-tipo-propuesta');
  if (selectTipoPropuesta) {
    const contDetalle = cont;
    actualizarCamposPlantilla(contDetalle);
    selectTipoPropuesta.addEventListener('change', () => actualizarCamposPlantilla(contDetalle));
    contDetalle.querySelectorAll('input[name="p_forma_pago"]').forEach((r) => {
      r.addEventListener('change', () => actualizarCamposPlantilla(contDetalle));
    });
    cont.querySelector('#btn-generar-propuesta')?.addEventListener('click', () => {
      const form = cont.querySelector('#form-propuesta');
      const datos = leerDatosFormularioPropuesta(form, destinoActual()?.expediente || expediente);
      const tipo = selectTipoPropuesta.value;
      let texto = '';
      if (tipo === 'segunda_oportunidad') texto = generarTextoSegundaOportunidad(datos);
      else if (tipo === 'concurso_empresa') texto = generarTextoConcursoEmpresa(datos);
      cont.querySelector('#textarea-propuesta').value = texto;
    });
  }

  const form=cont.querySelector('#form-propuesta');
  if(!form)return;
  let idBorrador=borradorInicial?.id||null, revision=borradorInicial?.revision||0, ocupado=false;
  const clave=crypto.randomUUID(), guardar=form.querySelector('#btn-guardar-borrador'), aviso=form.querySelector('#estado-borrador');
  async function registrar(){
    const fd=new FormData(form), destino=destinoActual();
    const body=JSON.stringify({clave,revision,texto:String(fd.get('texto')||'').trim(),tipo:fd.get('tipo'),expediente_id:destino?.id||null});
    const r=await api(idBorrador?`/propuestas/${idBorrador}`:'/propuestas',{method:idBorrador?'PUT':'POST',body});
    idBorrador=r.propuesta.id; revision=r.propuesta.revision;
    return idBorrador;
  }
  guardar.onclick=async()=>{
    if(ocupado)return;
    ocupado=true;guardar.disabled=true;bloquear(true);
    try{const n=await registrar();await alEnviar();aviso.textContent=`Borrador #${n} guardado. No se ha enviado ningún correo.`;}
    catch(e){aviso.textContent=e.message;}
    finally{ocupado=false;guardar.disabled=false;bloquear(false);}
  };
  form.addEventListener('submit',async e=>{
    e.preventDefault();
    if(ocupado)return;
    const destino=destinoActual(),texto=String(new FormData(form).get('texto')||'').trim();
    if(!texto||!destino?.id||!destino.expediente?.email){aviso.textContent='Completa el texto y verifica el destinatario antes de enviar.';return;}
    if(!window.confirm(`Enviar esta propuesta a ${destino.expediente.email}?`))return;
    ocupado=true;guardar.disabled=true;bloquear(true);
    const b=form.querySelector('button[type=submit]');b.disabled=true;let finalizada=false;
    try{
      const n=await registrar(),r=await api(`/propuestas/${n}/enviar`,{method:'POST',body:JSON.stringify({revision,email_confirmado:destino.expediente.email})});
      finalizada=true;await alEnviar();
      aviso.textContent=r.estado_envio==='confirmado'?`La propuesta #${n} quedó registrada y el proveedor aceptó el correo. Esto no confirma la entrega.`:`La propuesta #${n} sigue en el listado. El envío no está confirmado; no vuelvas a enviarla sin comprobarlo.`;
    }catch(err){aviso.textContent=err.message;await alEnviar();}
    finally{ocupado=finalizada;guardar.disabled=finalizada;bloquear(false);b.disabled=finalizada;}
  });
}

function renderPropuestas(propuestas, expediente, { editorIndependiente = false } = {}) {
  return `
    <div class="bloque-card">
      <div class="bloque-card-header">
        <h3>${editorIndependiente ? 'Nueva propuesta' : 'Propuesta de honorarios'}</h3>
        <span class="muted">Aceptación sencilla (check + nombre), no es firma electrónica formal</span>
      </div>
      ${editorIndependiente ? '<button type="button" class="btn-secondary" id="btn-cerrar-propuesta">Cerrar editor</button>' : ''}
      <form id="form-propuesta" class="form-comentario">
        <label for="select-tipo-propuesta" class="muted">Plantilla</label>
        <select id="select-tipo-propuesta" name="tipo">
          <option value="segunda_oportunidad">Ley de Segunda Oportunidad</option>
          <option value="concurso_empresa">Concurso de Acreedores Express</option>
          <option value="libre">Texto libre (sin plantilla)</option>
        </select>

        <div id="campos-plantilla-propuesta" class="campos-plantilla-propuesta">
          <div class="campos-fila">
            <label>Nombre completo<input type="text" name="p_nombre" value="${escapeHtml(expediente?.nombre || '')}" /></label>
            <label>DNI/NIE<input type="text" name="p_dni" /></label>
          </div>
          <label>Domicilio<input type="text" name="p_direccion" /></label>

          <div id="campos-empresa-propuesta" class="campos-fila hidden">
            <label>Razón social de la empresa<input type="text" name="p_razon_social" /></label>
            <label>CIF de la empresa<input type="text" name="p_cif_empresa" /></label>
          </div>

          <div class="campos-fila">
            <label>Fecha de la propuesta<input type="date" name="p_fecha" /></label>
            <label>Importe total honorarios (€, +IVA)<input type="number" step="0.01" min="0" name="p_importe_total" /></label>
          </div>

          <label class="muted">Forma de pago</label>
          <div class="campos-fila">
            <label class="fila-check"><input type="radio" name="p_forma_pago" value="cuota" checked /> Cuota mensual</label>
            <label class="fila-check"><input type="radio" name="p_forma_pago" value="pronto" /> Pronto pago (importe único)</label>
          </div>
          <div id="campos-forma-cuota" class="campos-fila">
            <label>Importe de la cuota (€/mes)<input type="number" step="0.01" min="0" name="p_cuota_importe" /></label>
            <label>Número de cuotas<input type="number" step="1" min="1" name="p_num_cuotas" /></label>
          </div>
          <div id="campos-forma-pronto" class="campos-fila hidden">
            <label>Importe único con descuento (€, IVA incluido)<input type="number" step="0.01" min="0" name="p_importe_pronto" /></label>
          </div>

          <label>Gastos de procurador (€, opcional)<input type="number" step="0.01" min="0" name="p_gastos_procurador" /></label>

          <button type="button" id="btn-generar-propuesta" class="btn-secondary">Generar texto de la propuesta</button>
        </div>

        <label for="textarea-propuesta" class="muted">Texto de la propuesta</label>
        <textarea name="texto" id="textarea-propuesta" rows="8" placeholder="Escribe aquí el texto de la propuesta de honorarios que recibirá el cliente, o genera uno a partir de una plantilla de arriba..." required></textarea>
        ${editorIndependiente ? `<fieldset class="exp-lista panel-lista"><legend>Expediente destinatario</legend>
          <div class="exp-filtros"><label>Buscar por nombre, código o correo<input id="buscar-expediente-propuesta" type="search" autocomplete="off" disabled /></label><label>Expediente<select id="elegir-expediente-propuesta" aria-label="Expediente" disabled><option value="">Selecciona un expediente</option></select></label></div>
          <p id="estado-propuestas" class="exp-recuento" role="status">Cargando expedientes…</p><p id="destinatario-propuesta" role="status">Aún no has elegido destinatario.</p></fieldset>
          <p id="aviso-envio-propuesta" class="muted">Para enviar, selecciona el expediente destinatario.</p>` : ''}
        <p id="estado-borrador" role="status"></p><button type="button" id="btn-guardar-borrador" class="btn-secondary">Guardar borrador</button>
        <button type="submit" class="btn-primary" ${editorIndependiente ? 'disabled aria-describedby="aviso-envio-propuesta"' : ''}>Enviar propuesta al cliente</button>
      </form>
      ${editorIndependiente ? '<div id="historial-propuestas"></div>' : renderHistorialPropuestas(propuestas)}
    </div>`;
}

function renderHistorialPropuestas(propuestas, resumen = false) {
  const aceptadas = propuestas.filter(p => p.estado === 'aceptada').length;
  const pendientes = propuestas.filter(p => p.estado !== 'aceptada' && p.estado_envio === 'confirmado').length;
  return `${resumen ? `<div class="panel-resumen-propuesta"><span class="exp-fase-chip exp-amber">${pendientes} pendientes de aceptar</span> <span class="exp-fase-chip exp-green">${aceptadas} aceptadas</span></div>` : ''}${
        propuestas.length === 0
          ? '<p class="muted" style="margin-top:.75rem">Todavía no hay propuestas registradas.</p>'
          : `<div class="lista-comentarios">
              ${propuestas
                .map(
                  (p) => `
                <div class="comentario">
                  <div class="comentario-cabecera">
                    ${p.estado_envio==='borrador'?'<span class="badge badge-progreso">Borrador · sin enviar</span>':p.estado_envio==='procesando'?'<span class="badge badge-progreso">Envío pendiente de confirmación</span>':p.estado_envio==='no_confirmado'?'<span class="badge badge-progreso">Intento sin confirmación</span>':p.estado_envio==='legado'&&p.estado!=='aceptada'?'<span class="badge badge-progreso">Registro previo · sin acuse</span>':badgePropuesta(p.estado)}
                    <span class="badge badge-fase">${escapeHtml(etiquetaTipoPropuesta(p.tipo))}</span>
                    <span class="muted">${p.enviada_at ? fmtFechaHora(p.enviada_at) : 'Sin envío confirmado'}</span>
                  </div>
                  ${
                    p.estado === 'aceptada'
                      ? `<div class="item-valor" style="color:var(--verde)">Aceptada por ${escapeHtml(p.aceptada_nombre)} el ${fmtFechaHora(p.aceptada_at)} — <a href="/propuesta/?token=${p.token}" target="_blank" rel="noopener">ver / descargar</a></div>`
                      : !['legado','confirmado'].includes(p.estado_envio)?'':`<div class="item-valor"><a href="/propuesta/?token=${p.token}" target="_blank" rel="noopener">ver enlace del cliente</a></div>`
                  }
                  <div class="comentario-texto muted" style="margin-top:.4rem">${escapeHtml(p.texto)}</div>
                </div>`
                )
                .join('')}
            </div>`
      }`;
}

function renderImpagos(impagos) {
  return `
    <div class="bloque-card">
      <div class="bloque-card-header">
        <h3>Impagados</h3>
        <span class="muted">Consulta los avisos y el estado de cada cuota.</span>
      </div>
      ${puede('impagos.gestionar') ? `      <form id="form-impago" class="form-comentario">
        <input type="number" step="0.01" min="0.01" name="importe" placeholder="Importe (€)" required />
        <input type="text" name="concepto" placeholder="Concepto (opcional)" />
        <label class="muted" style="margin-top:.25rem">Fecha del impago</label>
        <input type="date" name="fecha_impago" />
        <p class="muted">Comprueba el importe y la fecha. Al registrarlo entrará en la próxima revisión automática de avisos.</p><button type="submit" class="btn-primary">Registrar impago</button>
      </form>` : ''}
      ${
        impagos.length === 0
          ? '<p class="muted" style="margin-top:.75rem">No hay impagos registrados en este expediente.</p>'
          : `<div class="lista-comentarios">
              ${impagos
                .map(
                  (imp) => `
                <div class="comentario">
                  <div class="comentario-cabecera">
                    <strong>${Number(imp.importe).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</strong>
                    ${etiquetaNivelAviso(imp)}
                    <span class="muted">Impago desde el ${fmtFecha(imp.fecha_impago)}</span>
                  </div>
                  ${imp.concepto ? `<div class="comentario-texto muted">${escapeHtml(imp.concepto)}</div>` : ''}
                  ${
                    imp.estado === 'pendiente'
                      ? (puede('impagos.gestionar') ? `<div class="detalle-acciones" style="margin-top:.4rem"><button class="btn-secondary btn-pagado-impago" data-id="${imp.id}">Marcar como pagado</button></div>` : '')
                      : `<div class="item-valor" style="color:var(--verde)">Pagado el ${fmtFechaHora(imp.pagado_at)}</div>`
                  }
                </div>`
                )
                .join('')}
            </div>`
      }
    </div>
  `;
}

// ---------------------------------------------------------------------
// CONFIGURACIÓN DEL CHECKLIST
// ---------------------------------------------------------------------

async function cargarConfig() {
  const { bloques } = await api('/config');
  const cont = document.getElementById('config-bloques');
  cont.innerHTML = bloques.map(renderBloqueConfig).join('');
  bindConfigEvents();
}

function renderBloqueConfig(bloque) {
  return `
  <div class="bloque-config" data-bloque-id="${bloque.id}">
    <div class="bloque-config-header">
      <input type="text" class="input-nombre-bloque" aria-label="Nombre del bloque" value="${escapeHtml(bloque.nombre)}" data-bloque-id="${bloque.id}" />
      <div>
        <button class="btn-secondary btn-add-item" data-bloque-id="${bloque.id}">+ item</button>
        <button class="btn-danger btn-del-bloque" data-bloque-id="${bloque.id}">Eliminar bloque</button>
      </div>
    </div>
    ${bloque.items
      .map(
        (item) => `
      <div class="item-config-row" data-item-id="${item.id}">
        <select class="item-tipo" aria-label="Tipo de pregunta">
          <option value="documento" ${item.tipo === 'documento' ? 'selected' : ''}>Documento</option>
          <option value="campo" ${item.tipo === 'campo' ? 'selected' : ''}>Campo de texto</option>
        </select>
        <input type="text" class="item-etiqueta" value="${escapeHtml(item.etiqueta)}" placeholder="Etiqueta" aria-label="Etiqueta de la pregunta" />
        <label><input type="checkbox" class="item-obligatorio" ${item.obligatorio ? 'checked' : ''}/> obligatorio</label>
        <button class="btn-danger btn-del-item" data-item-id="${item.id}" title="Eliminar">✕</button>
      </div>
    `
      )
      .join('')}
  </div>`;
}

function bindConfigEvents() {
  const cont = document.getElementById('config-bloques');

  cont.querySelectorAll('.input-nombre-bloque').forEach((input) => {
    input.addEventListener('change', async () => {
      await api(`/config/bloque/${input.dataset.bloqueId}`, {
        method: 'PUT',
        body: JSON.stringify({ nombre: input.value, orden: 0 }),
      });
    });
  });

  cont.querySelectorAll('.btn-del-bloque').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('¿Eliminar este bloque y todos sus items? Esta acción no se puede deshacer.')) return;
      await api(`/config/bloque/${btn.dataset.bloqueId}`, { method: 'DELETE' });
      cargarConfig();
    });
  });

  cont.querySelectorAll('.btn-add-item').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api('/config/item', {
        method: 'POST',
        body: JSON.stringify({
          bloque_id: Number(btn.dataset.bloqueId),
          tipo: 'documento',
          etiqueta: 'Nuevo documento',
          obligatorio: 1,
          orden: 99,
        }),
      });
      cargarConfig();
    });
  });

  cont.querySelectorAll('.item-config-row').forEach((row) => {
    const guardar = async () => {
      const itemId = row.dataset.itemId;
      await api(`/config/item/${itemId}`, {
        method: 'PUT',
        body: JSON.stringify({
          tipo: row.querySelector('.item-tipo').value,
          etiqueta: row.querySelector('.item-etiqueta').value,
          obligatorio: row.querySelector('.item-obligatorio').checked ? 1 : 0,
          orden: 0,
        }),
      });
    };
    row.querySelector('.item-tipo').addEventListener('change', guardar);
    row.querySelector('.item-etiqueta').addEventListener('change', guardar);
    row.querySelector('.item-obligatorio').addEventListener('change', guardar);
    row.querySelector('.btn-del-item').addEventListener('click', async () => {
      await api(`/config/item/${row.dataset.itemId}`, { method: 'DELETE' });
      cargarConfig();
    });
  });
}

document.getElementById('btn-nuevo-bloque').addEventListener('click', async () => {
  await api('/config/bloque', { method: 'POST', body: JSON.stringify({ nombre: 'Nuevo bloque', orden: 99 }) });
  cargarConfig();
});

document.getElementById('btn-restablecer-definitivo').addEventListener('click', async () => {
  const ok1 = confirm(
    '¿Restablecer el checklist documental al formulario definitivo (Parallel, sept. 2026)?\n\n' +
      'Esto BORRA todos los bloques y preguntas actuales y los sustituye por los del formulario definitivo. ' +
      'Si algún cliente ya había respondido o subido documentos para las preguntas actuales, esas respuestas se perderán.'
  );
  if (!ok1) return;
  const ok2 = confirm('Esta acción no se puede deshacer. ¿Seguro que quieres continuar?');
  if (!ok2) return;
  await api('/config/reset-checklist', { method: 'POST', body: '{}' });
  cargarConfig();
  alert('Checklist restablecido al formulario definitivo.');
});

// ---------------------------------------------------------------------
// Modal genérico
// ---------------------------------------------------------------------

function abrirModal(html) {
  document.getElementById('modal').innerHTML = html;
  document.getElementById('modal-backdrop').classList.remove('hidden');
}
function cerrarModal() {
  document.getElementById('modal-backdrop').classList.add('hidden');
}
document.getElementById('modal-backdrop').addEventListener('click', (e) => {
  if (e.target.id === 'modal-backdrop') cerrarModal();
});

// --- Arranque ---
if (ES_ENLACE_RESTABLECER) {
  const valido = /^[A-Za-z0-9_-]{43}$/.test(TOKEN_RESTABLECER || '');
  mostrarGate('restablecer', valido ? null : 'El enlace no es válido. Solicita uno nuevo.');
  document.querySelector('#restablecer-form button[type="submit"]').disabled = !valido;
  if (valido) document.getElementById('restablecer-nueva').focus();
} else {
  intentarEntrar();
          }
