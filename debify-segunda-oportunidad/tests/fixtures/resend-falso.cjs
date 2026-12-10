const fs = require('node:fs');
const fetchOriginal = global.fetch;
global.fetch = async (input, options) => {
  if (String(input) !== 'https://api.resend.com/emails') return fetchOriginal(input, options);
  // Esta captura solo existe en las pruebas. No llama nunca a Resend.
  fs.appendFileSync(process.env.BUZON_PRUEBA, JSON.stringify(JSON.parse(options.body)) + '\n');
  if (process.env.FORZAR_ERROR_RESEND === '1' || JSON.parse(options.body).to.includes(process.env.DESTINO_FALLIDO)) {
    return Response.json({ error: options.body }, { status: 400 });
  }
  return Response.json({ id: 'entrega-ficticia' });
};
