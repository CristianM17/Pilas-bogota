import { mountOphanim } from './ophanim.js';

const caja = document.getElementById('seraph');
const lienzo = document.getElementById('ojo');
const abrir = document.getElementById('ofanim');
const plegar = document.getElementById('plegar');
let motor;
let pulso = 0;
let actividadHasta = 0;

document.addEventListener('qp-herramienta', () => {
  actividadHasta = performance.now() + 360;
});

// Estados reales de SERAPH (Sección 19): IDLE, LISTENING, TRANSCRIBING, THINKING, SEARCHING, EXECUTING, SPEAKING, ERROR.
const MAPA_ESTADOS = {
  IDLE: 'reposo',
  LISTENING: 'escuchando',
  TRANSCRIBING: 'procesando',
  THINKING: 'procesando',
  SEARCHING: 'ejecutando',
  EXECUTING: 'ejecutando',
  SPEAKING: 'hablando',
  ERROR: 'error',
  reposo: 'reposo',
  escuchando: 'escuchando',
  transcribiendo: 'procesando',
  procesando: 'procesando',
  buscando: 'ejecutando',
  ejecutando: 'ejecutando',
  hablando: 'hablando',
  error: 'error'
};

const PESOS = {
  IDLE:         [.25, .25, .25, .25, .2,  .2,  .2,  .3,  .25],
  LISTENING:    [1.0, .55, .8,  .25, .2,  .2,  .3,  .5,  .6],
  TRANSCRIBING: [.95, .75, .95, .5,  .35, .3,  .3,  .4,  .65],
  THINKING:     [.45, .9,  .9,  1.0, .65, .5,  .35, .35, .75],
  SEARCHING:    [.8,  .7,  .6,  .9,  .95, 1.0, .7,  .4,  .9],
  EXECUTING:    [.6,  .5,  .35, 1.0, .8,  .9,  .75, .35, 1.0],
  SPEAKING:     [.3,  .5,  1.0, .3,  .3,  .4,  .65, 1.0, .85],
  ERROR:        [.9,  .3,  .3,  .9,  .3,  .3,  .3,  .9,  .9]
};

function iniciar() {
  if (motor || abrir.hidden) return;
  lienzo.hidden = false;
  const rs = document.getElementById('renderer-status');
  if (rs) rs.hidden = true;
  motor = mountOphanim(lienzo, () => {
    let raw = caja.dataset.estado || 'IDLE';
    if ((raw === 'IDLE' || raw === 'LISTENING' || raw === 'reposo' || raw === 'escuchando') && performance.now() < actividadHasta) {
      raw = 'EXECUTING';
    }
    const state = MAPA_ESTADOS[raw] || 'reposo';
    const key = raw in PESOS ? raw : (state === 'escuchando' ? 'LISTENING' : state === 'hablando' ? 'SPEAKING' : state === 'ejecutando' ? 'EXECUTING' : state === 'procesando' ? 'THINKING' : state === 'error' ? 'ERROR' : 'IDLE');
    return { state, ring_weights: PESOS[key] };
  }, () => .2 + .7 * Math.max(0, 1 - (performance.now() - pulso) / 220));
}

document.addEventListener('qp-palabra', () => { pulso = performance.now(); });
if (plegar) {
  plegar.addEventListener('click', () => {
    abrir.hidden = !abrir.hidden;
    plegar.setAttribute('aria-expanded', String(!abrir.hidden));
    plegar.setAttribute('aria-label', abrir.hidden ? 'Restaurar asistente' : 'Minimizar asistente');
    plegar.textContent = abrir.hidden ? 'SERAPH' : '−';
    if (!abrir.hidden) iniciar();
  });
}
iniciar();

let pendiente = false;
function colocar() {
  pendiente = false;
  if (caja.parentElement !== document.body || !caja.offsetWidth) return;
  const { width, height } = caja.getBoundingClientRect();
  const controles = [...document.querySelectorAll(
    '#reportar, #abrir-cuenta, .leaflet-control, .leaflet-marker-icon, .leaflet-popup, #filtros input, #filtros select, #filtros label, #sugerencias, main button, main a, main summary'
  )].map((el) => el.getBoundingClientRect()).filter((r) => r.width && r.bottom > 0 && r.top < innerHeight);
  const ancho = document.documentElement.clientWidth;
  const izquierda = 15;
  const derecha = ancho - width - 20;
  const bordes = ancho < 992 ? [izquierda, derecha] : [derecha, izquierda];
  const base = innerHeight - height - (ancho < 992 ? 12 : 83);
  const posiciones = [base, ...controles.map((r) => r.top - height - 10)].sort((a, b) => b - a);
  for (const y of posiciones) {
    if (y < 14 || y > base) continue;
    for (const x of bordes) {
      if (controles.some((r) => r.right > x - 6 && r.left < x + width + 10 &&
          r.bottom > y - 10 && r.top < y + height + 6)) continue;
      caja.classList.add('colocado');
      caja.style.setProperty('--x', x + 'px');
      caja.style.setProperty('--y', y + 'px');
      return;
    }
  }
}
function programar() {
  if (!pendiente) requestAnimationFrame(colocar);
  pendiente = true;
}
window.addEventListener('scroll', programar, { passive: true });
window.addEventListener('resize', programar);
const panel = document.getElementById('panel-asistente');
if (panel) {
  new MutationObserver(programar).observe(panel, { attributes: true, attributeFilter: ['hidden', 'class'] });
}
const cambios = new ResizeObserver(programar);
for (const el of [caja, document.body, document.getElementById('mapa')]) {
  if (el) cambios.observe(el);
}
const mapaEl = document.getElementById('mapa');
if (mapaEl) new MutationObserver(programar).observe(mapaEl, { childList: true, subtree: true });
programar();
