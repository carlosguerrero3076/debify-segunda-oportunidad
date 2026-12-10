// propuesta.js — página pública donde el cliente lee y acepta la propuesta
// de honorarios. Aceptación sencilla (checkbox + nombre + botón), NO es una
// firma electrónica formal, pero deja constancia de fecha, hora, nombre e IP.

const token = new URLSearchParams(location.search).get('token');

if (!token) {
  mostrarError();
} else {
  cargar();
}

function mostrarError() {
  document.getElementById('error-token').classList.remove('hidden');
  document.getElementById('app').classList.add('hidden');
}

function fmtFechaHora(iso) {
  return new Date(iso).toLocaleString('es-ES', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

async function cargar() {
  try {
    const res = await fetch(`/api/propuesta/${encodeURIComponent(token)}`);
    if (!res.ok) return mostrarError();
    const data = await res.json();
    render(data);
  } catch (err) {
    mostrarError();
  }
}

function render({ propuesta, cliente }) {
  document.getElementById('app').classList.remove('hidden');
  document.getElementById('error-token').classList.add('hidden');

  document.getElementById('subtitulo').textContent = cliente.nombre ? `Para ${cliente.nombre}` : '';
  document.getElementById('texto-propuesta').textContent = propuesta.texto;
  const resumen = window.resumenHonorarios(propuesta.texto);
  document.getElementById('resumen-propuesta').classList.toggle('hidden', !resumen);
  document.getElementById('importe-propuesta').textContent = resumen?.total || '';
  document.getElementById('pago-propuesta').textContent = resumen?.pago || '';
  if (!['aceptada','enviada'].includes(propuesta.estado)) return mostrarError();
  document.getElementById('estado-propuesta').textContent = propuesta.estado === 'aceptada' ? 'Aceptación registrada' : 'Pendiente de aceptación';

  if (propuesta.estado === 'aceptada') {
    document.getElementById('zona-aceptacion').classList.add('hidden');
    document.getElementById('zona-aceptada').classList.remove('hidden');
    document.getElementById('detalle-aceptacion').textContent =
      `Aceptada por ${propuesta.aceptada_nombre} el ${fmtFechaHora(propuesta.aceptada_at)}.`;
    document.getElementById('btn-descargar').onclick = () => window.print();
    return;
  }

  document.getElementById('zona-aceptacion').classList.remove('hidden');
  document.getElementById('zona-aceptada').classList.add('hidden');

  const checkLeido = document.getElementById('check-leido');
  const inputNombre = document.getElementById('input-nombre');
  const btnAceptar = document.getElementById('btn-aceptar');

  function actualizarBoton() {
    btnAceptar.disabled = !(checkLeido.checked && inputNombre.value.trim().length > 2);
  }
  checkLeido.onchange = actualizarBoton;
  inputNombre.oninput = actualizarBoton;
  actualizarBoton();

  const feedback = document.getElementById('feedback-aceptacion');
  btnAceptar.onclick = async () => {
    const nombre = inputNombre.value.trim();
    if (!checkLeido.checked || nombre.length <= 2) return;
    btnAceptar.disabled = true;
    btnAceptar.textContent = 'Registrando…';
    feedback.classList.add('hidden');
    try {
      const res = await fetch(`/api/propuesta/${encodeURIComponent(token)}/aceptar`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nombre }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      render({ propuesta: data.propuesta, cliente });
      document.getElementById('tit-aceptada').focus();
    } catch (err) {
      feedback.textContent = 'No se pudo registrar la aceptación. Inténtalo de nuevo.';
      feedback.classList.remove('hidden');
      actualizarBoton();
      btnAceptar.textContent = 'Aceptar propuesta';
    }
  };
}
