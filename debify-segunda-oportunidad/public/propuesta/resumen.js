'use strict';
// Resume únicamente las líneas literales de las plantillas conocidas.
// Si hay texto libre o la estructura se editó, se conserva el texto completo sin inferir importes.
(function (global) {
  function resumenHonorarios(texto) {
    const lineas = String(texto || '').split(/\r?\n/).map(x => x.trim());
    const inicio = lineas.indexOf('3. HONORARIOS');
    const fin = lineas.indexOf('3.2 Facturación y pago');
    if (inicio < 0 || fin <= inicio || lineas.lastIndexOf('3. HONORARIOS') !== inicio) return null;
    const seccion = lineas.slice(inicio, fin);
    const total = seccion.filter(x => /^Precio total(?: \(con pronto pago\)| fraccionado)?: (?:\d{1,3}(?:\.\d{3})+|\d+),\d{2} € \+IVA\.$/.test(x));
    const i = seccion.indexOf('Forma de pago:');
    const pago = seccion[i + 1];
    if (total.length !== 1 || i < 0 || seccion.lastIndexOf('Forma de pago:') !== i || !/^(?:CUOTA MENSUAL: [1-9]\d* cuotas de |OPCIÓN PRONTO PAGO: pago único de todo el procedimiento, con un importe de )(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2} € (?:al mes )?\(IVA incluido\)\.$/.test(pago)) return null;
    return {total: total[0], pago};
  }
  if (typeof module !== 'undefined') module.exports = resumenHonorarios;
  else global.resumenHonorarios = resumenHonorarios;
})(typeof window === 'undefined' ? null : window);
