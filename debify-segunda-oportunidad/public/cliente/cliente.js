// cliente.js — formulario público del cliente. Vanilla JS, sin frameworks.

const token = new URLSearchParams(location.search).get('token');
let cola = Promise.resolve();
let enviando = 0;
const pendientes = new Map();

if (!token) {
  mostrarError();
} else {
  cargar();
}

function mostrarError() {
  document.getElementById('error-token').classList.remove('hidden');
  document.getElementById('app').classList.add('hidden');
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

async function cargar() {
  try {
    const res = await fetch(`/api/cliente/${token}`);
    if (!res.ok) return mostrarError();
    const data = await res.json();
    render(data);
  } catch (err) {
    mostrarError();
  }
}

function anunciar(texto, error = false) {
  const e = document.getElementById('estado-documental');
  e.textContent = texto;
  e.classList.toggle('error',error);
}

function render({ expediente, progreso }) {
  const cont = document.getElementById('bloques');
  document.getElementById('app').classList.remove('hidden');
  document.getElementById('error-token').classList.add('hidden');
  document.getElementById('titulo-cliente').textContent = `Hola, ${expediente.nombre}`;
  document.getElementById('progreso-relleno').style.width = progreso.porcentajeTotal + '%';
  document.getElementById('progreso-num').textContent = progreso.porcentajeTotal;
  document.getElementById('progreso-accesible').setAttribute('aria-valuenow',progreso.porcentajeTotal);
  document.getElementById('progreso-detalle').textContent = `${progreso.completadosObligatorios} de ${progreso.totalObligatorios} requisitos obligatorios aportados · Debify ha validado ${progreso.validadosObligatorios}`;
  document.getElementById('mensaje-completo').classList.toggle('hidden', progreso.completadosObligatorios < progreso.totalObligatorios);
  const todos = progreso.bloques.flatMap(b => b.items.map(i=>({i,b})));
  const siguiente = todos.find(({i})=>i.respuesta?.estado==='rechazado') || todos.find(({i})=>i.obligatorio && i.respuesta?.estado!=='aportado');
  const saltar = document.getElementById('siguiente-documental');
  saltar.innerHTML = siguiente ? `<div><p class="doc-kicker">${siguiente.i.respuesta?.estado==='rechazado' ? 'Primero, revisa esto' : 'Tu siguiente paso'}</p><h2>${escapeHtml(siguiente.i.etiqueta)}</h2><p>${escapeHtml(siguiente.b.nombre)}</p></div><button type="button" id="ir-siguiente">Ir a este apartado</button>` : '<div><p class="doc-kicker">Siguiente paso</p><h2>Debify revisará lo que has enviado</h2><p>Puedes consultar abajo el estado de cada apartado.</p></div>';
  saltar.querySelector('button')?.addEventListener('click',()=>{
    const item = document.getElementById(`item-${siguiente.i.id}`);
    item.closest('details').open = true;
    item.querySelector('input')?.focus({preventScroll:true});
    item.scrollIntoView({block:'start'});
  });
  const primera = !cont.childElementCount;
  const vista = document.createElement('template');
  vista.innerHTML = progreso.bloques.map(b=>renderBloque(b,primera && siguiente?.b.id===b.id)).join('');
  if(primera) {
    cont.append(vista.content);
    bindEventos(cont);
  } else {
    for(const actual of cont.children) {
      const nuevo=vista.content.querySelector(`details[data-bloque="${actual.dataset.bloque}"]`);
      actual.querySelector('.bloque-progreso').textContent=nuevo.querySelector('.bloque-progreso').textContent;
      for(const fila of actual.querySelectorAll('.item')) {
        const reemplazo=vista.content.querySelector(`#${fila.id}`);
        if(fila.dataset.resultado===reemplazo.dataset.resultado) continue;
        const campo=fila.querySelector('.input-campo');
        const nuevoCampo=reemplazo.querySelector('.input-campo');
        if(campo && nuevoCampo) {
          if(campo.value.trim()===campo.dataset.valorGuardado) campo.value=nuevoCampo.value;
          campo.dataset.valorGuardado=nuevoCampo.dataset.valorGuardado;
          fila.querySelector('.estado-pill').replaceWith(reemplazo.querySelector('.estado-pill'));
          fila.querySelector('.motivo-rechazo')?.remove();
          if(reemplazo.querySelector('.motivo-rechazo')) fila.querySelector('.item-cuerpo').before(reemplazo.querySelector('.motivo-rechazo'));
          fila.dataset.resultado=reemplazo.dataset.resultado;
        } else {
          const teniaFoco=fila.contains(document.activeElement);
          fila.replaceWith(reemplazo);
          bindEventos(reemplazo);
          if(teniaFoco) reemplazo.querySelector('input')?.focus({preventScroll:true});
        }
      }
    }
  }
}

function renderBloque(bloque, abierto) {
  return `<details class="bloque-card doc-bloque" data-bloque="${bloque.id}" ${abierto ? 'open' : ''}>
    <summary><span>${escapeHtml(bloque.nombre)}</span><span class="bloque-progreso">${bloque.completados}/${bloque.total} obligatorios</span></summary>
    ${bloque.items.map(renderItem).join('')}
  </details>`;
}

function renderItem(item) {
  const r = item.respuesta;
  const estado = r?.estado === 'aportado' && r.validado_at ? 'validado' : r?.estado || 'pendiente';
  const esCampo = item.tipo === 'campo';
  const aportado = estado==='aportado' || estado==='validado';
  const etiquetas = { pendiente:'Pendiente', aportado:esCampo?'Guardado, pendiente de revisión':'Subido, pendiente de revisión', rechazado:'Debes corregirlo', validado:'Validado por Debify' };
  const titulo = `<label for="campo-${item.id}" id="titulo-${item.id}" class="item-titulo">${escapeHtml(item.etiqueta)}</label> <span class="item-opcional">${item.obligatorio?'Obligatorio':'Opcional'}</span>`;
  const valor = esCampo && r ? r.valor_texto || '' : '';
  return `<div class="item" id="item-${item.id}" data-resultado="${escapeHtml(JSON.stringify([estado,valor,r?.archivo_nombre,r?.updated_at,r?.motivo_rechazo]))}">
    <div class="item-cabecera"><div>${titulo}</div><span class="estado-pill ${estado}">${etiquetas[estado]}</span></div>
    <div class="item-ayuda" id="ayuda-${item.id}">${item.ayuda ? linkificar(item.ayuda) : esCampo ? 'Escribe el dato que se indica arriba.' : 'Elige un PDF o una foto legible del documento que se pide.'}</div>
    ${estado==='rechazado' ? `<div class="motivo-rechazo"><strong>Qué debes corregir:</strong> ${escapeHtml(r.motivo_rechazo || 'Aporta de nuevo este requisito.')}</div>` : ''}
    <div class="item-cuerpo">
      ${esCampo ? `<div class="fila-input"><input id="campo-${item.id}" type="text" aria-describedby="ayuda-${item.id}" data-item-id="${item.id}" data-valor-guardado="${escapeHtml(valor)}" class="input-campo" value="${escapeHtml(valor)}" placeholder="Escribe tu respuesta" />
        <button class="doc-guardar" type="button">Guardar</button></div><small>También se guarda al salir del campo.</small>` :
        `<input id="campo-${item.id}" type="file" data-item-id="${item.id}" class="input-archivo" aria-describedby="ayuda-${item.id} formato-${item.id}" accept=".pdf,.jpg,.jpeg,.png" />
        <label class="doc-elegir" for="campo-${item.id}" aria-hidden="true">${aportado ? 'Sustituir archivo' : 'Elegir archivo'}</label>
        <div class="doc-formato" id="formato-${item.id}">PDF, JPG o PNG · Máximo 20 MB ${aportado ? '· Elige otro archivo solo si quieres sustituirlo.' : ''}</div>
        ${aportado && r?.archivo_nombre ? `<div class="archivo-actual">Archivo recibido: ${escapeHtml(r.archivo_nombre)}</div>` : ''}`}
    </div>
  </div>`;
}

function colaCambio(trabajo) {
  enviando++;
  cola = cola.then(trabajo).catch(()=>{}).finally(()=>{enviando--;});
}

function bindEventos(raiz) {
  raiz.querySelectorAll('.input-campo').forEach(input=>{
    input.addEventListener('blur',()=>guardarCampo(input));
    input.addEventListener('keydown',e=>{if(e.key==='Enter'){ e.preventDefault(); guardarCampo(input); }});
    input.closest('.item').querySelector('.doc-guardar').addEventListener('click',()=>guardarCampo(input));
  });
  raiz.querySelectorAll('.input-archivo').forEach(input=>input.addEventListener('change',()=>{
    if(input.getAttribute('aria-busy')==='true') return;
    const file=input.files[0];
    if(!file) return;
    if(!/\.(pdf|jpe?g|png)$/i.test(file.name) || file.size>20*1024*1024 || !file.size){
      anunciar('Elige un archivo PDF, JPG o PNG que no supere 20 MB.',true); input.value=''; return;
    }
    const id=input.dataset.itemId;
    anunciar(`Subiendo ${file.name}…`);
    input.setAttribute('aria-busy','true');
    colaCambio(async()=>{
      try {
        const contenido_base64=await fileToBase64(file);
        const res=await fetch(`/api/cliente/${token}/item/${id}/archivo`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({nombre:file.name,contenido_base64})});
        const data=await res.json(); if(!res.ok) throw new Error(data.error);
        render(data); anunciar(`Archivo subido: ${file.name}. Debify lo revisará.`);
      } catch(err){ anunciar(`No se pudo subir el archivo. ${err.message || 'Vuelve a intentarlo.'}`,true); }
      finally { input.removeAttribute('aria-busy'); input.value=''; }
    });
  }));
}

function guardarCampo(input) {
  const itemId=input.dataset.itemId;
  const valor=input.value.trim();
  if(!valor || valor===(pendientes.get(itemId) ?? input.dataset.valorGuardado)) return;
  pendientes.set(itemId,valor);
  anunciar('Guardando…');
  colaCambio(async()=>{
    try {
      const r=await fetch(`/api/cliente/${token}/item/${itemId}/texto`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({valor})});
      const data=await r.json(); if(!r.ok)throw new Error(data.error);
      render(data); anunciar('Respuesta guardada.');
    } catch(err){ anunciar(`No se pudo guardar la respuesta. ${err.message || 'Vuelve a intentarlo.'}`,true); }
    finally { if(pendientes.get(itemId)===valor) pendientes.delete(itemId); }
  });
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const base64 = reader.result.split(',')[1];
      resolve(base64);
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// Enlace a la área privada (fase, documentos validados, pagos y próximos
// pasos): abre una sesión limitada a este expediente y va al portal.
document.getElementById('link-area-privada')?.addEventListener('click', async (e) => {
  e.preventDefault();
  if (enviando) { anunciar('Espera a que se termine de guardar antes de cambiar de pantalla.'); return; }
  const res = await fetch('/api/portal/desde-enlace', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'debify' },
    body: JSON.stringify({ token }),
  });
  if (res.ok) location.href = '/portal/';
});
