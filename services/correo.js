const { AVISO } = require('./plantillas-correo');

// Envío de correos por la API HTTPS de Brevo. Las claves solo se leen del entorno.
// Sin proveedor la app sigue funcionando; CORREO_DEMO=1 es solo para pruebas locales.
function crearCorreo({ env = process.env, pedir = fetch, reloj = Date.now } = {}) {
  const real = Boolean(env.BREVO_API_KEY && env.CORREO_REMITENTE);
  const modo = real ? 'real' : env.CORREO_DEMO === '1' ? 'demo' : 'apagado';
  const limiteDiario = Number(env.CORREO_LIMITE_DIARIO || 200);
  let dia = '';
  let enviados = 0;

  async function enviar(para, asunto, texto, html) {
    if (modo === 'demo') return true;
    if (modo === 'apagado') return false;
    const hoy = new Date(reloj()).toISOString().slice(0, 10);
    if (hoy !== dia) { dia = hoy; enviados = 0; }
    if (enviados >= limiteDiario) return false;
    enviados += 1;
    try {
      const res = await pedir('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sender: { email: env.CORREO_REMITENTE, name: 'Pilas, Bogotá (prototipo)' },
          to: [{ email: para }],
          subject: asunto,
          // El texto plano queda como respaldo de la versión con diseño.
          textContent: `${texto}\n\n${AVISO}`,
          htmlContent: html
        }),
        signal: AbortSignal.timeout(10000)
      });
      if (!res.ok) {
        // El motivo del proveedor ayuda a corregir la configuración. No incluye la clave.
        const detalle = await res.json().catch(() => ({}));
        throw new Error(`el proveedor respondió ${res.status}: ${String(detalle.message || 'sin detalle').slice(0, 200)}`);
      }
      return true;
    } catch (error) {
      console.error('No se pudo enviar el correo:', error.message);
      return false;
    }
  }

  return { modo, enviar };
}

module.exports = { crearCorreo };
