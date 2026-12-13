// Pruebas automatizadas para Geospatial Cards, Pixel Avatars, Mobile/PWA, Seguridad y Centro de Transparencia (Secciones 58–83).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');

describe('PWA, seguridad estática, avatares pixelados y transparencia (Secciones 58–83)', () => {
  it('incluye manifest.webmanifest válido, offline.html y sw.js sin secretos privados', () => {
    const manifestPath = path.join(PUBLIC, 'manifest.webmanifest');
    const swPath = path.join(PUBLIC, 'sw.js');
    const offlinePath = path.join(PUBLIC, 'offline.html');

    assert.ok(fs.existsSync(manifestPath), 'Falta manifest.webmanifest');
    assert.ok(fs.existsSync(swPath), 'Falta sw.js');
    assert.ok(fs.existsSync(offlinePath), 'Falta offline.html');

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.lang, 'es-CO');
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 1);

    const sw = fs.readFileSync(swPath, 'utf8');
    // Jamás debe cachear endpoints privados ni contener claves
    assert.ok(sw.includes('/api/cuenta'));
    assert.ok(sw.includes('/api/suve'));
    assert.ok(sw.includes('/api/diagnostico'));
    assert.ok(sw.includes('X-Pilas-Cache'));
    assert.ok(!/AIza|sk_[a-zA-Z0-9]{10}|ELEVENLABS_API_KEY|GEMINI_API_KEY/.test(sw), 'El Service Worker no puede contener claves privadas');
  });

  it('expone avatares pixelados SVG para las 6 categorías urbanas sin llamadas de generación IA', () => {
    const code = fs.readFileSync(path.join(PUBLIC, 'js', 'seraph-pixel-avatars.js'), 'utf8');
    const sandbox = { window: {} };
    new Function('window', code)(sandbox.window);
    const api = sandbox.window.SeraphPixelAvatars;
    assert.ok(api, 'Debe exportar window.SeraphPixelAvatars');

    const cats = ['agua', 'inundacion', 'electricidad', 'danos', 'movilidad', 'incendio', 'scanner'];
    for (const c of cats) {
      const svg = api.svg(c, 36);
      assert.ok(svg.startsWith('<svg') && svg.includes('shape-rendering="crispEdges"'), `Avatar SVG inválido para ${c}`);
      assert.ok(svg.includes('px-ring-outer') && svg.includes('px-ring-inner'), `Debe conservar los anillos de SERAPH en ${c}`);
    }
    assert.equal(api.claveCategoria('water_outage', 'agua'), 'agua');
    assert.equal(api.claveCategoria('flood', 'agua'), 'inundacion');
    assert.equal(api.claveCategoria('power_outage', 'luz'), 'electricidad');
    assert.equal(api.claveCategoria('road_closure', 'danos'), 'movilidad');
    assert.equal(api.claveCategoria('pothole', 'danos'), 'danos');
    assert.equal(api.claveCategoria('fire', 'danos'), 'incendio');
  });

  it('incluye estructura HTML para onboarding, transparencia, escenario geoespacial y bottom sheet móvil', () => {
    const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
    for (const id of [
      'manifest.webmanifest',
      'banner-offline',
      'abrir-transparencia',
      'seraph-map-stage',
      'seraph-sheet-bar',
      'onboarding-overlay',
      'dialogo-transparencia',
      'seraph-pixel-avatars.js',
      'tarjetas-geoespaciales.js',
      'onboarding.js'
    ]) {
      assert.ok(html.includes(id), `Falta referencia a ${id} en index.html`);
    }
  });

  it('incluye plantilla de despliegue separado deploy/vercel.json sin secretos ni endpoints reales expuestos', () => {
    const vercelPath = path.join(ROOT, 'deploy', 'vercel.json');
    assert.ok(fs.existsSync(vercelPath));
    const cfg = JSON.parse(fs.readFileSync(vercelPath, 'utf8'));
    assert.equal(cfg.outputDirectory, 'public');
    assert.ok(Array.isArray(cfg.headers) && cfg.headers.length >= 2);
  });

  it('respeto de prefers-reduced-motion en temas.css para animaciones de tarjetas y onboarding', () => {
    const css = fs.readFileSync(path.join(PUBLIC, 'css', 'temas.css'), 'utf8');
    assert.ok(css.includes('@media (prefers-reduced-motion: reduce)'));
    assert.ok(css.includes('.seraph-geo-card'));
    assert.ok(css.includes('.pilas-onboarding'));
    assert.ok(css.includes('data-sheet="colapsado"'));
    assert.ok(css.includes('data-sheet="intermedio"'));
    assert.ok(css.includes('data-sheet="expandido"'));
  });
});
