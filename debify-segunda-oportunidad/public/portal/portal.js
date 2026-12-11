const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'debify' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = (n) => n == null || n === '' || !Number.isFinite(Number(n)) ? 'No disponible' : Number(n).toLocaleString('es-ES', { style:'currency', currency:'EUR' });
const fecha = (iso) => !iso || !Number.isFinite(Date.parse(iso)) ? '' : new Date(iso).toLocaleDateString('es-ES');
const porcentaje = (n) => Math.max(0, Math.min(100, Math.round(Number(n) || 0)));
const $ = (id) => document.getElementById(id);
let expedientes = [];
let activo = 0;
let seccion = 'pasos';

function mostrar(id) {
  ['pantalla-acceso','pantalla-invitacion','app'].forEach((x) => $(x).classList.toggle('hidden', x !== id));
}
function mensajeAcceso(texto) {
  $('acceso-msg').textContent = texto;
  $('acceso-msg').classList.remove('hidden');
}
function enlaceDocumental(p) {
  try {
    const u = new URL(p.enlaceDocumentacion, location.origin);
    if (u.pathname === '/cliente/' && u.searchParams.has('token')) return `/cliente/?${new URLSearchParams({ token: u.searchParams.get('token') })}`;
  } catch {}
  return '';
}
function listado(items, extra) {
  if (!items.length) return '<p class="muted">No hay documentos en esta categoría.</p>';
  return `<ul class="lista">${items.map((i) => `<li>${esc(i.etiqueta)}<small>${esc(i.bloque)}${extra ? extra(i) : ''}</small></li>`).join('')}</ul>`;
}
function titulo(t, intro) {
  return `<header class="cab-seccion"><h2 tabindex="-1" id="titulo-seccion">${t}</h2><p class="muted">${intro}</p></header>`;
}
function barra(label, n, color = '') {
  const v = porcentaje(n);
  return `<div class="metrica"><span>${label}<b>${v}%</b></span><progress class="${color}" max="100" value="${v}" aria-label="${label}">${v}%</progress></div>`;
}
function verPasos(p) {
  const d = p.documentacion;
  const doc = enlaceDocumental(p);
  const acciones = d.pendientes.length + d.aCorregir.length;
  return `${titulo('Próximos pasos y documental','Consulta qué toca ahora y sube los documentos de tu expediente.')}
    <div class="grid-portal">
      <article class="tarjeta"><h3>Qué toca ahora</h3>${p.proximosPasos.length ? `<ol class="pasos">${p.proximosPasos.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>` : '<p class="muted">Tu equipo aún no ha publicado los próximos pasos.</p>'}
        ${doc ? `<p class="muted">En Documental puedes completar datos y subir archivos. Usa «Más info» cuando no sepas qué te piden.</p><a class="btn" href="${esc(doc)}">${acciones ? 'Continuar documentación' : 'Consultar documentación'} <span aria-hidden="true">→</span></a>` : ''}
      </article>
      <article class="tarjeta"><h3>Qué significan los porcentajes</h3><p><b>Aportado:</b> lo que has enviado. <b>Validado:</b> lo que el equipo ya ha revisado y dado por bueno.</p>
        ${Number(d.totalObligatorios) > 0 ? `<p class="muted">${Number(d.aportados)} de ${Number(d.totalObligatorios)} requisitos obligatorios aportados. El equipo ha validado ${Number(d.validadosObligatorios)}.</p>` : '<p class="muted">Todavía no hay requisitos obligatorios.</p>'}
      </article>
    </div>`;
}
function verPendientes(p) {
  const d = p.documentacion;
  const doc = enlaceDocumental(p);
  const acciones = d.pendientes.length + d.aCorregir.length;
  const instrucciones = acciones
    ? (doc ? 'Abre Documental para corregir lo que te hemos devuelto o aportar lo que falta.' : 'Consulta la lista y contacta con Debify para continuar.')
    : d.enRevision.length ? 'No tienes que aportar ni corregir nada ahora. Debify está revisando lo que enviaste.'
    : 'No tienes requisitos obligatorios pendientes de aportar ni documentos devueltos.';
  const grupo = (etiqueta, items, extra, abrir = false) => `<details ${abrir && items.length ? 'open' : ''}><summary>${etiqueta} <span>${items.length}</span></summary>${listado(items, extra)}</details>`;
  return `${titulo('Pendientes','Separa lo que te toca hacer de lo que ya está revisando Debify.')}
    <div class="portal-pendientes">
      <article class="tarjeta pendiente-accion">
        <h3>${acciones ? 'Te toca a ti' : 'No tienes tareas pendientes'}</h3>
        <p class="muted">${instrucciones}</p>
        ${acciones && doc ? `<a class="btn" href="${esc(doc)}">Ir a Documental <span aria-hidden="true">→</span></a>` : ''}
        ${grupo('Por corregir', d.aCorregir, i => i.motivo ? ' · Motivo: ' + esc(i.motivo) : '', true)}
        ${grupo('Por aportar', d.pendientes, null, !d.aCorregir.length)}
      </article>
      <article class="tarjeta pendiente-equipo"><h3>Lo que ya enviaste</h3><p class="muted">No hace falta volver a subir estos documentos.</p>
        ${grupo('En revisión', d.enRevision)}
        ${grupo('Validados', d.validados, i => i.fecha ? ' · ' + fecha(i.fecha) : '')}
      </article>
    </div>`;
}
function verPresupuesto(p) {
  const propuestas = p.propuestas || [];
  return `${titulo('Presupuesto del proceso','Consulta las propuestas de honorarios que ya has aceptado.')}
    <article class="tarjeta"><h3>Presupuesto firmado</h3><p class="muted">No hay una copia firmada disponible en este portal. Si la necesitas, contacta con tu equipo de Debify.</p></article>
    ${propuestas.length ? `<article class="tarjeta seccion"><h3>Aceptaciones registradas en Debify</h3><p class="muted">Estas copias muestran la propuesta y su aceptación online; no sustituyen el documento firmado. Para ver o aceptar una propuesta pendiente, usa el enlace de su correo.</p>
      <ul class="lista">${propuestas.map((v) => `<li><span class="estado-presupuesto">Aceptación online</span> ${fecha(v.aceptada_at)} <button type="button" class="btn-sec abrir-presupuesto" data-propuesta="${Number(v.id)}">Ver copia de la aceptación</button><div class="detalle-presupuesto" aria-live="polite"></div></li>`).join('')}</ul></article>` : '<article class="tarjeta seccion"><h3>Propuestas de honorarios</h3><p class="muted">Todavía no hay aceptaciones registradas. Si has recibido una propuesta pendiente, puedes leerla y aceptarla desde el enlace de su correo.</p></article>'}`;
}
function verEstado(p) {
  const actualizada = fecha(p.fase.actualizado);
  return `${titulo('Estado del proceso','Consulta en qué etapa está tu expediente y qué significa.')}
    <article class="tarjeta"><h3>Etapa actual</h3><p><span class="fase">${esc(p.fase.label || 'Sin etapa registrada')}</span></p>
      <p class="muted">${p.fase.value === 'sin_confirmar' ? 'Tu equipo aún no ha confirmado la etapa actual.' : actualizada ? `Etapa actualizada el ${actualizada}.` : 'Etapa registrada en tu expediente de Debify.'}</p>
      ${p.proximosPasos.length ? `<h3>Próximos pasos</h3><ol class="pasos">${p.proximosPasos.map(x => `<li>${esc(x)}</li>`).join('')}</ol>` : ''}
    </article>`;
}
function verPagos(p) {
  const pg = p.pagos;
  const pagado = pg?.pagado != null && pg.pagado !== '' ? Number(pg.pagado) : NaN;
  const pendiente = pg?.pendiente != null && pg.pendiente !== '' ? Number(pg.pendiente) : NaN;
  const graficoPago = Number.isFinite(pagado) && Number.isFinite(pendiente) && pagado >= 0 && pendiente >= 0 && pagado + pendiente > 0;
  return `${titulo('Pagos del proceso','Consulta el último resumen de pagos disponible para este expediente.')}
    <article class="tarjeta"><h3>Resumen de pagos</h3>${pg ? `<div class="cifras"><div class="cifra">Pagado<b>${eur(pg.pagado)}</b></div><div class="cifra">Pendiente<b>${eur(pg.pendiente)}</b></div><div class="cifra">Total de honorarios<b>${eur(pg.total)}</b></div></div>
      ${graficoPago ? barra('Proporción pagada', 100 * pagado / (pagado + pendiente), 'verde') : ''}
      ${pg.proximaCuota ? `<p>Próxima cuota: <b>${esc(pg.proximaCuota)}</b></p>` : ''}
      <p class="muted">${fecha(pg.actualizado) ? `Última sincronización: ${fecha(pg.actualizado)}.` : 'Sin fecha de sincronización disponible.'}</p>` : '<p class="muted">Todavía no hay datos de pagos disponibles para este expediente.</p>'}</article>`;
}
const vistas = { presupuesto:verPresupuesto, pasos:verPasos, pendientes:verPendientes, estado:verEstado, pagos:verPagos };

function render() {
  const p = expedientes[activo];
  const menu = $('menu-panel');
  menu.classList.toggle('hidden', !p);
  if (!p) {
    $('perfiles').innerHTML = '<div class="tarjeta"><h1>No hay expedientes disponibles</h1><p>Si esperabas ver uno aquí, contacta con tu equipo de Debify.</p></div>';
    return;
  }
  for (const b of menu.querySelectorAll('button')) {
    if (b.dataset.seccion === seccion) b.setAttribute('aria-current','page');
    else b.removeAttribute('aria-current');
  }
  const d = p.documentacion;
  const fase = p.fase.label || 'Sin etapa registrada';
  const total = Number(d.totalObligatorios);
  const pct = (etiqueta, valor, clase = '') => `<div class="portada-metrica ${clase}"><strong>${porcentaje(valor)}%</strong><span>${etiqueta}</span><progress max="100" value="${porcentaje(valor)}" aria-label="${etiqueta}">${porcentaje(valor)}%</progress></div>`;
  const portada = !['estado','pagos'].includes(seccion);
  $('perfiles').innerHTML = `<header class="hero perfil-portada"><div class="portada-identidad"><p class="eyebrow">Mi expediente${p.expediente.codigo ? ` · ${esc(p.expediente.codigo)}` : ''}</p>
    <h1>${esc(p.expediente.nombre)}</h1><p>${p.expediente.alta ? `Alta: ${fecha(p.expediente.alta)}` : 'Debify'}</p></div>
    ${portada ? `<div class="portada-etapa"><p class="eyebrow">Etapa actual</p><strong>${esc(fase)}</strong>${p.fase.actualizado && fecha(p.fase.actualizado) ? `<small>Actualizada el ${fecha(p.fase.actualizado)}</small>` : ''}</div>
    <section class="portada-documental" aria-labelledby="portada-documental-titulo"><div class="portada-documental-titulo"><h2 id="portada-documental-titulo">Progreso de Documental</h2>${total > 0 && Number(d.validadosObligatorios) === total ? '<span class="portada-completa">Documentación completa</span>' : ''}</div>
    ${total > 0 ? `<div class="portada-cifras">${pct('Aportado por ti',d.porcentajeAportado)}${pct('Validado por el equipo',d.porcentajeValidado,'validado')}</div><p class="portada-aclaracion">Cuenta los requisitos obligatorios del checklist.</p>` : '<p class="portada-aclaracion">Todavía no hay requisitos obligatorios para este expediente.</p>'}</section>` : ''}
    </header>
    <section class="seccion" aria-labelledby="titulo-seccion">${vistas[seccion](p)}</section>`;
}

async function cargar() {
  try {
    const res = await fetch('/api/portal/yo', { credentials:'same-origin', cache:'no-store' });
    if (res.status === 401) {
      mostrar('pantalla-acceso');
      if (new URLSearchParams(location.search).get('error') === 'enlace') mensajeAcceso('Ese enlace ya se usó o ha caducado. Pide uno nuevo.');
      return;
    }
    if (!res.ok) throw new Error();
    ({ expedientes } = await res.json());
    const selector = $('expediente-activo');
    expedientes.forEach((p, i) => {
      const option = document.createElement('option');
      option.value = String(i);
      option.textContent = [p.expediente.codigo, p.expediente.nombre].filter(Boolean).join(' · ');
      selector.append(option);
    });
    $('selector-etiqueta').classList.toggle('hidden', expedientes.length <= 1);
    history.replaceState({}, '', '/portal/');
    mostrar('app');
    render();
  } catch {
    mostrar('pantalla-acceso');
    mensajeAcceso('No hemos podido cargar el portal. Vuelve a intentarlo en unos minutos.');
  }
}
$('expediente-activo').addEventListener('change', (e) => { activo = Number(e.target.value); render(); });
$('menu-panel').addEventListener('click', (e) => {
  const b = e.target.closest('[data-seccion]');
  if (b && Object.hasOwn(vistas,b.dataset.seccion)) { seccion = b.dataset.seccion; render(); $('titulo-seccion')?.focus({preventScroll:true}); }
});
$('perfiles').addEventListener('click', async (e) => {
  const boton = e.target.closest('.abrir-presupuesto');
  if (!boton) return;
  const detalle = boton.parentElement.querySelector('.detalle-presupuesto');
  boton.disabled = true;
  try {
    const res = await fetch(`/api/portal/presupuesto/${Number(expedientes[activo].expediente.id)}/${Number(boton.dataset.propuesta)}`, {cache:'no-store'});
    if (!res.ok) throw new Error();
    const { propuesta } = await res.json();
    const info = document.createElement('p');
    info.textContent = `Aceptado online por ${propuesta.aceptada_nombre || 'el cliente'} el ${fecha(propuesta.aceptada_at)}.`;
    const texto = document.createElement('pre');
    texto.className = 'texto-presupuesto';
    texto.textContent = propuesta.texto;
    const resumen = window.resumenHonorarios(propuesta.texto);
    const nodos = [info];
    if (resumen) {
      const datos = document.createElement('p');
      datos.append(document.createTextNode(resumen.total), document.createElement('br'), document.createTextNode(resumen.pago));
      nodos.push(datos);
    }
    detalle.replaceChildren(...nodos, texto);
  } catch { detalle.textContent = 'No se ha podido abrir esta copia. Vuelve a intentarlo.'; }
  finally { boton.disabled = false; }
});
$('form-acceso').addEventListener('submit', async (e) => {
  e.preventDefault();
  const boton = e.currentTarget.querySelector('button');
  boton.disabled = true;
  try {
    const res = await fetch('/api/portal/acceso', { method:'POST', headers:H, credentials:'same-origin', body:JSON.stringify({ email:$('acceso-email').value.trim() }) });
    const data = await res.json().catch(() => ({}));
    mensajeAcceso(data.mensaje || data.error || 'No se ha podido enviar. Inténtalo más tarde.');
  } catch { mensajeAcceso('No se ha podido enviar. Inténtalo más tarde.'); }
  finally { boton.disabled = false; }
});
$('btn-salir').addEventListener('click', async () => {
  const res = await fetch('/api/portal/salir', { method:'POST', headers:H, credentials:'same-origin', body:'{}' });
  if (res.ok) location.href = '/portal/';
});
function prepararInvitacion() {
  const invitacion = new URLSearchParams(location.hash.slice(1)).get('invitacion');
  if (!invitacion) return false;
  history.replaceState({}, '', '/portal/');
  mostrar('pantalla-invitacion');
  const entrada = $('btn-invitacion');
  entrada.disabled = false;
  entrada.textContent = 'Entrar en mi expediente';
  entrada.onclick = async (e) => {
    const boton = e.currentTarget;
    boton.disabled = true;
    try {
      const r = await fetch('/api/portal/invitacion', { method:'POST', headers:H,
        credentials:'same-origin', body:JSON.stringify({token:invitacion}) });
      if (r.ok) return await cargar();
      if (r.status === 404) {
        mostrar('pantalla-acceso');
        mensajeAcceso('Ese enlace ya se usó, ha caducado o no es válido. Pide uno nuevo.');
        return;
      }
      throw new Error();
    } catch {
      boton.disabled = false;
      boton.textContent = 'Volver a intentar';
    }
  };
  return true;
}
window.addEventListener('hashchange', prepararInvitacion);
if (!prepararInvitacion()) cargar();
