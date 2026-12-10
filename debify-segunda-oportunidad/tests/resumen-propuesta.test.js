const {test} = require('node:test');
const a = require('node:assert/strict');
const resumen = require('../public/propuesta/resumen.js');
const total='Precio total fraccionado: 1.234,50 € +IVA.';
const cuota='CUOTA MENSUAL: 12 cuotas de 124,48 € al mes (IVA incluido).';
const plantilla=(precio=total,pago=cuota)=>`PROPUESTA\r\n3. HONORARIOS\r\n3.1 General\r\n${precio}\r\nForma de pago:\r\n${pago}\r\nGastos aparte.\r\n3.2 Facturación y pago`;
test('resumen de honorarios conserva precio e IVA literales sin cambiar ni calcular condiciones',()=>{
  a.deepEqual(resumen(plantilla()),{total,pago:cuota});
  const contado='OPCIÓN PRONTO PAGO: pago único de todo el procedimiento, con un importe de 555,00 € (IVA incluido).';
  const otro='Precio total: 555,00 € +IVA.';
  a.deepEqual(resumen(plantilla(otro,contado)),{total:otro,pago:contado});
});
test('no infiere honorarios para texto libre, indefinido ni duplicados',()=>{
  a.equal(resumen('Precio a convenir, posible cuota de 55 €.'),null);
  a.equal(resumen(plantilla('Precio total: __ € +IVA.')),null);
  a.equal(resumen(plantilla(total+'\n'+total)),null);
  a.equal(resumen(plantilla(total,cuota.replace('12','__'))),null);
});
