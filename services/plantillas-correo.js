// Plantillas HTML de los correos. Se usan tablas y estilos en línea porque los
// clientes de correo no admiten SVG ni hojas de estilo externas de forma fiable.
const { LOCALIDADES } = require('./localidades');

const AVISO = 'Prototipo de hackatón. No es un canal oficial de la Alcaldía de Bogotá ni de ninguna entidad pública. Verifica la información en la fuente oficial.';
const FUENTE = "font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;";
const CATEGORIAS = {
  agua: { nombre: 'Agua', color: '#0284c7', fondo: '#e0f2fe' },
  luz: { nombre: 'Luz', color: '#d97706', fondo: '#fef3c7' },
  danos: { nombre: 'Daños', color: '#9333ea', fondo: '#f3e8ff' }
};

// El texto de los reportes lo escriben personas: nunca entra al HTML sin escapar.
const escapar = (valor) => String(valor == null ? '' : valor)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function marco(titulo, adelanto, cuerpo) {
  return `<!doctype html>
<html lang="es-CO">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapar(titulo)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f1f5f9;">
<div style="display:none;max-height:0;overflow:hidden;">${escapar(adelanto)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e2e8f0;">
  <tr><td style="height:6px;background-color:#c8102e;font-size:0;line-height:0;">&nbsp;</td></tr>
  <tr><td style="padding:20px 24px;background-color:#fff7dd;">
    <table role="presentation" cellpadding="0" cellspacing="0"><tr>
      <td width="52" height="52" align="center" valign="middle" style="width:52px;height:52px;background-color:#c8102e;border-radius:26px;">
        <table role="presentation" cellpadding="0" cellspacing="0"><tr>
          <td width="34" height="34" align="center" valign="middle" style="width:34px;height:34px;background-color:#ffcd00;border-radius:17px;color:#7a0a1c;${FUENTE}font-size:24px;font-weight:800;line-height:34px;">!</td>
        </tr></table>
      </td>
      <td style="padding-left:14px;${FUENTE}">
        <div style="font-size:24px;font-weight:800;color:#0f172a;line-height:1.2;">Pilas, <span style="color:#c8102e;">Bogotá</span></div>
        <div style="font-size:13px;color:#475569;">Cortes de agua, luz y daños</div>
      </td>
    </tr></table>
  </td></tr>
  <tr><td style="height:4px;background-color:#990d24;font-size:0;line-height:0;">&nbsp;</td></tr>
  <tr><td style="padding:24px;${FUENTE}color:#0f172a;">
    <h1 style="margin:0 0 12px;font-size:19px;line-height:1.3;color:#0f172a;">${escapar(titulo)}</h1>
    ${cuerpo}
  </td></tr>
  <tr><td style="padding:16px 24px;background-color:#fffbeb;border-top:1px solid #fde68a;${FUENTE}font-size:12px;line-height:1.5;color:#78350f;">${escapar(AVISO)}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

function correoCodigo(codigo) {
  return marco('Tu código para entrar', 'Vence en 10 minutos.', `
    <p style="margin:0 0 16px;font-size:15px;line-height:1.5;color:#475569;">Escribe este código en la aplicación:</p>
    <div style="margin:0 0 16px;padding:18px;text-align:center;background-color:#f8fafc;border:2px dashed #c8102e;border-radius:12px;font-size:34px;font-weight:800;letter-spacing:8px;color:#c8102e;">${escapar(codigo)}</div>
    <p style="margin:0;font-size:13px;line-height:1.5;color:#475569;">Vence en 10 minutos. Si no lo pediste, ignora este mensaje.</p>`);
}

function tarjeta(evento) {
  const categoria = CATEGORIAS[evento.categoria] || CATEGORIAS.danos;
  const localidad = LOCALIDADES.find((l) => l.codigo === evento.localidad);
  const origen = evento.clave.startsWith('reporte-') ? 'Reporte de usuario' : 'Corte informado';
  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 12px;border:1px solid #e2e8f0;border-radius:10px;">
      <tr>
        <td width="6" style="width:6px;background-color:${categoria.color};border-radius:10px 0 0 10px;font-size:0;">&nbsp;</td>
        <td style="padding:12px 16px;">
          <span style="display:inline-block;padding:2px 10px;background-color:${categoria.fondo};color:${categoria.color};border-radius:999px;font-size:12px;font-weight:700;">${categoria.nombre}</span>
          <span style="font-size:12px;color:#64748b;">&nbsp;${origen}${localidad ? ` · ${escapar(localidad.nombre)}` : ''}</span>
          <div style="margin-top:8px;font-size:15px;line-height:1.45;color:#0f172a;">${escapar(evento.texto)}</div>
        </td>
      </tr>
    </table>`;
}

function correoNovedades(eventos) {
  const cuantas = eventos.length === 1 ? '1 novedad' : `${eventos.length} novedades`;
  return marco('Hay novedades en tus zonas', `${cuantas}: ${eventos[0].texto}`, `
    <p style="margin:0 0 16px;font-size:15px;color:#475569;">Encontramos ${cuantas} según tus alertas.</p>
    ${eventos.map(tarjeta).join('')}
    <p style="margin:12px 0 0;font-size:13px;line-height:1.5;color:#475569;">Puedes cambiar o quitar tus alertas en la aplicación, en "Mis alertas".</p>`);
}

module.exports = { AVISO, correoCodigo, correoNovedades };
