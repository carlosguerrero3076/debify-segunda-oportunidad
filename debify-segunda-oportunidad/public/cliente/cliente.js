// cliente.js — formulario público del cliente. Vanilla JS, sin frameworks.

const token = new URLSearchParams(location.search).get('token');
let cola = Promise.resolve();
let enviando = 0;
const pendientes = new Map();

if (!token) {
  mostrarError();
} else {
  cargar();
  inicializarConsultas();
}

function mostrarError() {
  document.getElementById('error-token').classList.remove('hidden');
  document.getElementById('app').classList.add('hidden');
}

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const VIDA_LABORAL = 'https://portal.seg-social.gob.es/wps/portal/importass/importass/Categorias/Vida%20laboral%20e%20informes/Informes%20sobre%20tu%20situacion%20laboral/Informe%20de%20tu%20vida%20laboral';
const SEPE_CERT = 'https://sede.sepe.gob.es/portalSede/procedimientos-y-servicios/personas/proteccion-por-desempleo/obtencion-de-certificados';
const SS_CERT = 'https://prestaciones.seg-social.es/certificados.html';
function enlaceAyuda(url, titulo) {
  try {
    const u = new URL(url); if (u.protocol !== 'https:' || u.username || u.password) return escapeHtml(titulo);
    return `<a href="${escapeHtml(u.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(titulo)} <span aria-hidden="true">↗</span><span class="visually-hidden"> (abre en otra pestaña)</span></a>`;
  } catch { return escapeHtml(titulo); }
}
function textoAyuda(str) {
  return String(str||'').split(/(https:\/\/[^\s<>"']+)/g).map((texto,i)=>{
    if(i%2===0) return escapeHtml(texto);
    const url=texto.replace(/[.,;:)]+$/,'');
    return enlaceAyuda(url,'Abrir el enlace indicado')+escapeHtml(texto.slice(url.length));
  }).join('');
}
// El checklist sigue siendo editable. Estas ayudas no cambian qué datos se solicitan.
const instruccionesDocumental = [
  [/^nombre completo/, 'Escribe tu nombre y apellidos tal como aparecen en tu documento de identidad.', 'Para identificar a la persona a la que corresponde el expediente.'],
  [/^dni \/ nie/, 'Escribe el número de DNI o NIE tal como aparece en tu documento.', 'Para que tus datos coincidan con los del expediente.'],
  [/^dni$/, 'Sube una copia legible de ambas caras del documento.', 'Para comprobar tu identidad.'],
  [/^número de teléfono/, 'Indica el número en el que podemos localizarte. Incluye el prefijo internacional si corresponde.', 'Para poder contactarte si falta algo o tenemos que aclarar un dato.'],
  [/^nacionalidad/, 'Indica tu nacionalidad tal como aparece en tu documentación.', 'Para preparar tus datos de identificación.'],
  [/^ciudad de nacimiento/, 'Indica la localidad en la que naciste. Si es fuera de España, añade el país.', 'Para completar tus datos de identificación.'],
  [/^certificado de nacimiento/, 'Sube el certificado de nacimiento que tienes disponible.', 'Para comprobar tus datos de nacimiento.', 'Solicítalo al Registro Civil desde la sede del Ministerio de Justicia.'],
  [/^certificado de antecedentes/, 'Sube el certificado de antecedentes penales vigente.', 'Para que el equipo jurídico pueda comprobar los requisitos del expediente.', 'Solicítalo desde la sede del Ministerio de Justicia.'],
  [/^estado civil/, 'Indica tu estado civil actual.', 'Para preparar la información sobre tu situación familiar.'],
  [/^certificado de matrimonio/, 'Si este requisito se aplica a tu caso, sube el certificado de matrimonio.', 'Para acreditar tu situación familiar cuando corresponda.', 'Puedes solicitarlo al Registro Civil desde la sede del Ministerio de Justicia.'],
  [/hijos o personas dependientes/, 'Indica si tienes personas a tu cargo y cuántas. Si no tienes, escribe «No».', 'Para entender las cargas de tu hogar.'],
  [/^domicilio actual/, 'Escribe la dirección en la que vives actualmente.', 'Para que conste tu domicilio actual en el expediente.'],
  [/^provincia/, 'Indica la provincia de tu domicilio actual.', 'Para situar tu domicilio en el expediente.'],
  [/^certificado de empadronamiento/, 'Sube el certificado de empadronamiento de tu domicilio actual.', 'Para acreditar dónde resides.'],
  [/cuenta.*bancaria.*titular|titularidad.*cuenta/, 'Indica si tienes cuentas. Si las tienes, escribe una por cada cuenta: entidad y si eres titular único o cotitular. Si no tienes, escribe «No tengo cuentas».', 'Para identificar las cuentas que deben cuadrar con tus certificados de saldo y movimientos.', 'Consulta el apartado de cuentas o titularidad en la app o web de tu banco. No incluyas claves, PIN ni números de tarjeta.'],
  [/^certificado de saldo/, 'Sube el certificado de saldo de las cuentas que has indicado, aunque el saldo sea negativo.', 'Para acreditar el saldo de cada cuenta en la fecha del certificado.', 'Busca «Certificados» o «Documentos» en tu banca en línea o pídelo a la entidad.'],
  [/^movimientos bancarios/, 'Sube los movimientos de los últimos 12 meses de cada una de las cuentas indicadas.', 'Para comprobar cómo han variado tus ingresos, gastos y saldos.', 'En tu banca en línea, elige la cuenta y el intervalo y descarga los extractos; si no aparecen, pídelos a tu entidad.'],
  [/participaciones.*acciones.*depósitos/, 'Indica qué tienes: participaciones, acciones, depósitos o pensión de jubilación. Si ninguna opción aplica, escribe «Ninguno».', 'Para distinguir los activos que tienes de los ingresos que recibes y reflejar tu situación económica.', 'Puedes consultar los extractos de tu entidad o el certificado de tu pensión. Este campo es de texto: no pegues claves ni adjuntes documentación aquí.'],
  [/^rentas de los/, 'Sube la declaración de la renta de cada ejercicio indicado, o el certificado de no presentación cuando corresponda.', 'Para comprobar los ingresos declarados de esos años.', 'Consulta tus declaraciones o certificados en la sede de la Agencia Tributaria.'],
  [/^hechos de los que deriva/, 'Describe en tus propias palabras los hechos que te impidieron seguir pagando. Puedes indicar varios, en orden aproximado.', 'Para que el equipo entienda cómo se produjo tu situación de insolvencia.'],
  [/^explicación detallada/, 'Explica para qué pediste los créditos, qué cambió y en qué situación estás ahora.', 'Para que el equipo jurídico pueda reconstruir lo ocurrido con los documentos del expediente.'],
  [/^certificado de deudas con la seguridad social/, 'Sube el certificado sobre tus deudas con la Seguridad Social.', 'Para comprobar si hay deudas con esa administración.', 'Puedes solicitarlo en Importass.'],
  [/^certificado de deudas con la agencia tributaria/, 'Sube el certificado sobre tus deudas con la Agencia Tributaria.', 'Para comprobar si hay deudas tributarias.', 'Busca los certificados tributarios en la sede de la Agencia Tributaria.'],
  [/^certificado de riesgos cirbe/, 'Sube el informe de riesgos a tu nombre.', 'Para contrastar los riesgos que han declarado las entidades financieras con tus demás documentos.'],
  [/^acreedores/, 'Indica a quién debes dinero. Escribe el nombre de cada acreedor por separado.', 'Para preparar la lista de acreedores sin duplicados ni omisiones.'],
  [/^documentos que justifiquen/, 'Sube justificantes en los que se identifiquen el acreedor y la deuda.', 'Para contrastar la lista de acreedores con el importe documentado.'],
  [/^contratos con los acreedores/, 'Si los tienes, sube las copias legibles de los contratos correspondientes a tus deudas.', 'Para que el equipo pueda comprobar el origen y las condiciones de las deudas.'],
  [/^importe aproximado adeudado/, 'Escribe por separado el acreedor, el importe aproximado pendiente y para qué se contrajo la deuda.', 'Para distinguir cada deuda y entender su origen.'],
  [/^¿dispone de vivienda/, 'Indica si tienes una vivienda en propiedad, también si compartes la titularidad.', 'Para identificar los inmuebles que forman parte de tu patrimonio.'],
  [/^¿ha vendido, donado/, 'Indica si transmitiste una vivienda en los últimos dos años. Si fue así, explica brevemente qué ocurrió y cuándo.', 'Para entender los cambios recientes en tu patrimonio.'],
  [/^nota de localización/, 'Sube la nota de localización de inmuebles a tu nombre.', 'Para contrastar los datos sobre tus inmuebles con el Registro.', 'Solicítala en la sede de Registradores.'],
  [/^¿dispone de vehículo/, 'Indica si tienes algún vehículo en propiedad.', 'Para reflejar los vehículos en tu patrimonio.'],
  [/^informe de vehículos/, 'Sube el informe de vehículos a tu nombre.', 'Para cotejar tu respuesta con los datos de la DGT.'],
  [/^otros bienes o activos/, 'Describe cada bien o activo que no hayas indicado antes y su valor de mercado aproximado.', 'Para que tu patrimonio no quede incompleto.'],
  [/^gastos fijos mensuales/, 'Separa tus gastos por concepto e indica el importe mensual de cada uno.', 'Para conocer tus gastos habituales y valorar con qué margen económico cuentas.'],
];

function ayudaRequisito(item) {
  const etiqueta=String(item.etiqueta||'').toLocaleLowerCase('es').trim();
  const info=instruccionesDocumental.find(([patron])=>patron.test(etiqueta));
  const habitual=ayudaExistente(item, etiqueta);
  const especiales=[
    [/^situación laboral$/, 'Escribe si trabajas por cuenta ajena, eres autónomo/a, estás en desempleo o jubilado/a. Si es otra situación, descríbela.'],
    [/^informe de vida laboral$/, 'Descarga tu informe en Importass («Consultar vida laboral») y sube el PDF.'],
    [/^ingresos mensuales/, 'Escribe cuánto ingresas al mes en euros. Si no tienes ingresos, indícalo.'],
    [/^documento que justifique ingresos$/, 'Sube justificantes de tus ingresos. Puedes obtenerlos de tu empresa, gestoría o del organismo que paga tu prestación o pensión.'],
  ];
  const especial=especiales.find(([p])=>p.test(etiqueta));
  if(info) return {principal:escapeHtml([info[1],info[3]].filter(Boolean).join(' ')),detalle:`<p><b>Por qué lo pedimos:</b> ${escapeHtml(info[2])}</p>${etiqueta.startsWith('movimientos bancarios') || etiqueta.startsWith('certificado de saldo') ? '' : habitual}`};
  const fallback=item.tipo==='campo'?'Escribe la respuesta a esta pregunta. Si no sabes qué dato poner, consulta con Debify.':'Sube una copia legible del documento indicado. Si no sabes cuál corresponde, consulta con Debify.';
  // En requisitos añadidos por el equipo, conservar la primera instrucción completa y los enlaces en el detalle.
  const ayuda=String(item.ayuda||'').trim();
  const intro=ayuda.split(/\r?\n/).map(t=>t.trim()).find(t=>t && !/^https:\/\//.test(t));
  const primera=intro?.match(/^.{12,220}?[.!?](?=\s|$)/)?.[0] || (intro && intro.length<=220 ? intro : '');
  if(especial) return {principal:escapeHtml(especial[1]),detalle:habitual};
  return {principal:primera?textoAyuda(primera):escapeHtml(fallback),detalle:ayuda&&ayuda!==primera?habitual:''};
}

function ayudaExistente(item, etiqueta) {
  if(etiqueta==='situación laboral') return '<p><b>Qué necesitamos:</b> cómo trabajas ahora o si no estás trabajando.</p><p><b>Cómo rellenarlo:</b> escribe, por ejemplo, «trabajo por cuenta ajena», «soy autónomo/a», «estoy en desempleo» o «estoy jubilado/a». Si tu situación es otra, descríbela brevemente.</p>';
  if(etiqueta==='informe de vida laboral') return '<p><b>Qué necesitamos:</b> el informe de tu vida laboral, donde aparecen tus altas y bajas en la Seguridad Social.</p><p><b>Cómo conseguirlo:</b> abre Importass, pulsa «Consultar vida laboral», identifícate y descarga el PDF. También puedes pedir el envío al domicilio registrado.</p>'+enlaceAyuda(VIDA_LABORAL,'Solicitar vida laboral en Importass');
  if(etiqueta.startsWith('ingresos mensuales')) return '<p><b>Qué necesitamos:</b> cuánto ingresas al mes, en euros.</p><p><b>Cómo calcularlo:</b> indica el salario neto o la pensión. Si eres autónomo/a, estima los ingresos mensuales descontando los gastos del negocio. Si actualmente no tienes ingresos, indícalo.</p>';
  if(etiqueta==='documento que justifique ingresos') return '<p><b>Qué necesitamos:</b> justificantes de los ingresos que has indicado.</p><ul><li><b>Por cuenta ajena:</b> últimas 3 nóminas, desde el portal de tu empresa o pidiéndolas a personal.</li><li><b>Autónomo/a:</b> modelos 303 (IVA) y 130 (IRPF) de los últimos 3 trimestres; usa tus copias presentadas o pídeselas a tu gestoría.</li><li><b>Desempleo o pensión:</b> descarga el certificado de tu prestación o de tu pensión.</li></ul><p>'+enlaceAyuda(SEPE_CERT,'Certificados de prestaciones del SEPE')+' · '+enlaceAyuda(SS_CERT,'Certificados de la Seguridad Social')+'</p>';
  return item.ayuda ? '<p>'+textoAyuda(item.ayuda)+'</p>' : '';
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

function inicializarConsultas() {
  const url = `/api/cliente/${encodeURIComponent(token)}/mensajes-documental`;
  const form = document.getElementById('doc-consulta-form');
  const campo = document.getElementById('doc-consulta');
  const boton = form.querySelector('button');
  const estado = document.getElementById('doc-consulta-estado');
  const historial = document.getElementById('doc-consulta-historial');
  const lista = document.getElementById('doc-consulta-lista');
  let revision = 0;
  async function cargarHistorial() {
    const turno = ++revision;
    lista.textContent = 'Cargando comentarios…';
    try {
      const res = await fetch(url, {cache:'no-store'});
      if (!res.ok) throw new Error();
      const { mensajes } = await res.json();
      if (turno !== revision) return;
      lista.innerHTML = mensajes.length ? `${mensajes.length === 100 ? '<p>Se muestran los 100 comentarios más recientes.</p>' : ''}<ul>${mensajes.map(m => `<li><time datetime="${escapeHtml(m.created_at)}">${escapeHtml(new Date(m.created_at).toLocaleString('es-ES', {dateStyle:'short', timeStyle:'short'}))}</time><p>${escapeHtml(m.texto)}</p></li>`).join('')}</ul>` : '<p>Todavía no has enviado comentarios.</p>';
    } catch {
      if (turno === revision) lista.textContent = 'No se han podido cargar los comentarios. Cierra y vuelve a abrir el historial para reintentar.';
    }
  }
  historial.addEventListener('toggle', () => { if (historial.open) cargarHistorial(); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (boton.disabled) return;
    const texto = campo.value.trim();
    estado.classList.remove('error');
    if (!texto) {
      estado.classList.add('error');
      estado.textContent = 'Escribe un comentario antes de enviarlo.';
      campo.focus();
      return;
    }
    boton.disabled = true;
    estado.textContent = 'Enviando…';
    try {
      const res = await fetch(url, {method:'POST', headers:{'Content-Type':'application/json','X-Requested-With':'debify'},body:JSON.stringify({texto})});
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'No se ha podido enviar.');
      if (campo.value.trim() === texto) campo.value = '';
      estado.textContent = 'Comentario enviado al equipo de Documental.';
      if (historial.open) cargarHistorial();
      else historial.open = true;
    } catch (err) {
      estado.classList.add('error');
      estado.textContent = err instanceof TypeError ? 'No hemos podido confirmar el envío. Comprueba el historial antes de volver a enviarlo.' : err.message;
    } finally {
      boton.disabled = false;
    }
  });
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
  saltar.innerHTML = siguiente ? `<div><p class="doc-kicker">${siguiente.i.respuesta?.estado==='rechazado' ? 'Primero, revisa esto' : 'Tu siguiente paso'}</p><h2>${escapeHtml(siguiente.i.etiqueta)}</h2><p>${escapeHtml(siguiente.b.nombre)} · ${siguiente.i.respuesta?.estado==='rechazado' ? 'Consulta el motivo y aporta la corrección.' : siguiente.i.tipo==='campo' ? 'Rellena y guarda el dato.' : 'Consulta «Más info» si no sabes qué documento subir.'}</p></div><button type="button" id="ir-siguiente">${siguiente.i.respuesta?.estado==='rechazado' ? 'Ver qué corregir' : siguiente.i.tipo==='campo' ? 'Rellenar el dato' : 'Ir al documento'}</button>` : '<div><p class="doc-kicker">Siguiente paso</p><h2>Debify revisará lo que has enviado</h2><p>Puedes consultar abajo el estado de cada apartado.</p></div>';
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
          if(fila.querySelector('.item-mas-info')?.open && reemplazo.querySelector('.item-mas-info')) reemplazo.querySelector('.item-mas-info').open=true;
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
  const ayuda = ayudaRequisito(item);
  return `<div class="item" id="item-${item.id}" data-resultado="${escapeHtml(JSON.stringify([estado,valor,r?.archivo_nombre,r?.updated_at,r?.motivo_rechazo]))}">
    <div class="item-cabecera"><div>${titulo}</div><span class="estado-pill ${estado}">${etiquetas[estado]}</span></div>
    <p class="item-instruccion" id="instruccion-${item.id}">${ayuda.principal}</p>
    ${ayuda.detalle ? `<details class="item-mas-info"><summary aria-label="Más info: ${escapeHtml(item.etiqueta)}">Más info <span class="ayuda-etiqueta">· Detalles</span></summary><div class="item-ayuda" id="ayuda-${item.id}">${ayuda.detalle}</div></details>` : ''}
    ${estado==='rechazado' ? `<div class="motivo-rechazo"><strong>Qué debes corregir:</strong> ${escapeHtml(r.motivo_rechazo || 'Aporta de nuevo este requisito.')}</div>` : ''}
    <div class="item-cuerpo">
      ${esCampo ? `<div class="fila-input"><input id="campo-${item.id}" type="text" aria-describedby="instruccion-${item.id}" data-item-id="${item.id}" data-valor-guardado="${escapeHtml(valor)}" class="input-campo" value="${escapeHtml(valor)}" placeholder="Escribe tu respuesta" />
        <button class="doc-guardar" type="button">Guardar</button></div><small>También se guarda al salir del campo.</small>` :
        `<input id="campo-${item.id}" type="file" data-item-id="${item.id}" class="input-archivo" aria-describedby="instruccion-${item.id} formato-${item.id}" accept=".pdf,.jpg,.jpeg,.png" />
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
