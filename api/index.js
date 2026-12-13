// Entrypoint Vercel Serverless / Fluid Compute (Node.js 24 LTS) para Pilas Bogotá.
// Inicializa la app Express una sola vez por instancia caliente y sirve todas las rutas /api/*.
const { crearAplicacion } = require('../server');

let instanciaPromise = null;

module.exports = async function handler(req, res) {
  if (!instanciaPromise) {
    instanciaPromise = crearAplicacion().catch((err) => {
      instanciaPromise = null;
      throw err;
    });
  }
  const { app } = await instanciaPromise;
  return app(req, res);
};
