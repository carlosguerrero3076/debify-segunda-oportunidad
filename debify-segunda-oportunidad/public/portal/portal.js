// portal.js — área privada del cliente. Solo muestra los expedientes de la
// sesión (cookie HttpOnly creada con el enlace de un solo uso).

const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'debify' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = (n) => (n == null || n === '' || Number.isNaN(Number(n)) ? '—' : Number(n).toLocaleString('es-ES', { style: 'currency', currency: 'EUR' }));
const fecha = (iso) => (iso ? new Date(iso).toLocaleDateString('es-ES') : '');

function mostrar(id) {
  ['pantalla-acceso', 'app'].forEach((x) => document.getElementById(x).classList.toggle('hidden', x !== id));
}

async function cargar() {
  const res = await fetch('/api/portal/yo', { credentials: 'same-origin' });
  if (res.status === 401) {
    mostrar('pantalla-acceso');
    if (new URLSearchParams(location.search).get('error') === 'enlace') {
      const m = document.getElementById('acceso-msg');
      m.textContent = 'Ese enlace ya se usó o ha caducado. Pide uno nuevo.';
      m.classList.remove('hidden');
    }
    return;
  }
  const { expedientes } = await res.json();
  history.replaceState({}, '', '/portal/');
  mostrar('app');
  document.getElementById('perfiles').innerHTML = expedientes.length
    ? expedientes.map(tarjeta).join('')
    : '<div class="resumen-card"><p>No encontramos ningún expediente asociado. Escríbenos y lo revisamos.</p></div>';
}

function lista(items, extra) {
  if (!items.length) return '<p class="muted">Nada por aquí.</p>';
  return `<ul class="lista">${items
    .map((i) => `<li>${esc(i.etiqueta)}<small>${esc(i.bloque)}${extra ? extra(i) : ''}</small></li>`)
    .join('')}</ul>`;
}

function tarjeta(p) {
  const d = p.documentacion;
  const pg = p.pagos;
  return `
  <div class="resumen-card">
    <h1>${esc(p.expediente.nombre)}</h1>
    <p class="muted">${p.expediente.codigo ? 'Expediente ' + esc(p.expediente.codigo) + ' · ' : ''}alta ${fecha(p.expediente.alta)}</p>
    <p>Fase actual: <span class="fase">${esc(p.fase.label)}</span></p>
  </div>

  <div class="resumen-card">
    <h2 style="margin-top:0">Próximos pasos</h2>
    <ol class="pasos">${p.proximosPasos.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>
    ${d.pendientes.length || d.aCorregir.length ? `<a class="btn-sec" href="${esc(p.enlaceDocumentacion)}">Ir a subir documentación →</a>` : ''}
  </div>

  <div class="resumen-card">
    <h2 style="margin-top:0">Documentación</h2>
    <div class="barras">
      <div><div class="etq"><span>Validada por el equipo</span><b>${d.porcentajeValidado}%</b></div><div class="barra val"><div style="width:${d.porcentajeValidado}%"></div></div></div>
      <div><div class="etq"><span>Aportada por ti</span><b>${d.porcentajeAportado}%</b></div><div class="barra apo"><div style="width:${d.porcentajeAportado}%"></div></div></div>
    </div>
    <p class="muted">${d.validadosObligatorios} de ${d.totalObligatorios} puntos obligatorios validados · ${d.aportados} aportados.</p>
    ${d.aCorregir.length ? `<h3 class="rojo">A corregir (${d.aCorregir.length})</h3>${lista(d.aCorregir, (i) => (i.motivo ? ' · Motivo: ' + esc(i.motivo) : ''))}` : ''}
    <details ${d.pendientes.length && d.pendientes.length <= 8 ? 'open' : ''}><summary>Pendientes (${d.pendientes.length})</summary>${lista(d.pendientes)}</details>
    <details><summary>En revisión (${d.enRevision.length})</summary>${lista(d.enRevision)}</details>
    <details><summary>Validados (${d.validados.length})</summary>${lista(d.validados, (i) => ' · ' + fecha(i.fecha))}</details>
  </div>

  <div class="resumen-card">
    <h2 style="margin-top:0">Pagos</h2>
    ${
      pg
        ? `<div class="cifras">
            <div class="cifra">Pagado<b>${eur(pg.pagado)}</b></div>
            <div class="cifra">Pendiente<b class="${Number(pg.pendiente) > 0 ? 'rojo' : ''}">${eur(pg.pendiente)}</b></div>
            ${pg.total != null ? `<div class="cifra">Total honorarios<b>${eur(pg.total)}</b></div>` : ''}
            ${pg.proximaCuota ? `<div class="cifra">Próxima cuota<b style="font-size:1rem">${esc(pg.proximaCuota)}</b></div>` : ''}
          </div>
          <p class="muted" style="font-size:.85rem">Datos actualizados el ${fecha(pg.actualizado)}. Si ves algo que no cuadra, escríbenos.</p>`
        : '<p class="muted">Todavía no tenemos tu resumen de pagos disponible aquí. Si tienes dudas, escríbenos.</p>'
    }
  </div>`;
}

document.getElementById('form-acceso').addEventListener('submit', async (e) => {
  e.preventDefault();
  const m = document.getElementById('acceso-msg');
  const res = await fetch('/api/portal/acceso', {
    method: 'POST', headers: H, credentials: 'same-origin',
    body: JSON.stringify({ email: document.getElementById('acceso-email').value.trim() }),
  });
  const data = await res.json().catch(() => ({}));
  m.textContent = data.mensaje || data.error || 'No se ha podido enviar. Inténtalo más tarde.';
  m.classList.remove('hidden');
});

document.getElementById('btn-salir').addEventListener('click', async () => {
  await fetch('/api/portal/salir', { method: 'POST', headers: H, credentials: 'same-origin', body: '{}' });
  location.href = '/portal/';
});

cargar();
