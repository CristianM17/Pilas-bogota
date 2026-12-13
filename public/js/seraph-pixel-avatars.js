// SERAPH Pixel Avatars (Secciones 59, 72 y 90).
// Variantes ligeras en pixel art SVG (anillos orbitales entrelazados estilo Ofanim + ojo central),
// cero generación por IA en tiempo de ejecución y totalmente respetuoso con prefers-reduced-motion.

window.SeraphPixelAvatars = (function () {
  const TEMAS = {
    agua: {
      accent: '#38bdf8',
      ring: '#0284c7',
      label: 'Agua',
      clase: 'px-agua',
      extras: `
        <g class="px-anim-drop">
          <rect x="24" y="22" width="2" height="2" fill="#bae6fd"/>
          <rect x="23" y="24" width="4" height="3" fill="#38bdf8"/>
          <rect x="24" y="27" width="2" height="1" fill="#0284c7"/>
        </g>`
    },
    inundacion: {
      accent: '#22c55e',
      ring: '#0ea5e9',
      label: 'Inundación',
      clase: 'px-inundacion',
      extras: `
        <g class="px-anim-rise">
          <rect x="4" y="25" width="7" height="2" fill="#22c55e"/>
          <rect x="13" y="24" width="6" height="2" fill="#38bdf8"/>
          <rect x="21" y="25" width="7" height="2" fill="#22c55e"/>
        </g>`
    },
    electricidad: {
      accent: '#facc15',
      ring: '#d97706',
      label: 'Electricidad',
      clase: 'px-electricidad',
      extras: `
        <g class="px-anim-spark">
          <rect x="24" y="20" width="3" height="2" fill="#fef08a"/>
          <rect x="23" y="22" width="4" height="2" fill="#facc15"/>
          <rect x="25" y="24" width="2" height="4" fill="#eab308"/>
        </g>`
    },
    danos: {
      accent: '#c084fc',
      ring: '#9333ea',
      label: 'Daños urbanos',
      clase: 'px-danos',
      extras: `
        <g class="px-anim-pulse">
          <rect x="22" y="23" width="7" height="2" fill="#c084fc"/>
          <rect x="23" y="25" width="2" height="3" fill="#9333ea"/>
          <rect x="26" y="25" width="2" height="3" fill="#9333ea"/>
        </g>`
    },
    movilidad: {
      accent: '#fb923c',
      ring: '#ea580c',
      label: 'Movilidad',
      clase: 'px-movilidad',
      extras: `
        <g class="px-anim-slide">
          <rect x="22" y="23" width="7" height="3" fill="#fb923c"/>
          <rect x="23" y="23" width="2" height="3" fill="#fef3c7"/>
          <rect x="26" y="23" width="2" height="3" fill="#fef3c7"/>
          <rect x="23" y="26" width="1" height="2" fill="#ea580c"/>
          <rect x="27" y="26" width="1" height="2" fill="#ea580c"/>
        </g>`
    },
    incendio: {
      accent: '#f87171',
      ring: '#dc2626',
      label: 'Emergencias',
      clase: 'px-incendio',
      extras: `
        <g class="px-anim-flame">
          <rect x="24" y="20" width="2" height="2" fill="#fde047"/>
          <rect x="23" y="22" width="4" height="4" fill="#f87171"/>
          <rect x="24" y="26" width="2" height="2" fill="#dc2626"/>
        </g>`
    },
    scanner: {
      accent: '#38bdf8',
      ring: '#facc15',
      label: 'SERAPH',
      clase: 'px-scanner',
      extras: `
        <rect x="4" y="15" width="2" height="2" fill="#38bdf8" class="px-anim-pulse"/>
        <rect x="26" y="15" width="2" height="2" fill="#38bdf8" class="px-anim-pulse"/>`
    }
  };

  function claveCategoria(category = '', uiCategory = '') {
    const c = String(category || '').toLowerCase();
    if (['flood', 'heavy_rain_alert', 'river_level_alert', 'wind_alert'].includes(c)) return 'inundacion';
    if (['water_outage', 'pipe_damage', 'water_leak', 'sewer_blocked'].includes(c) || uiCategory === 'agua') return 'agua';
    if (['power_outage', 'electrical_hazard', 'cable_down'].includes(c) || uiCategory === 'luz' || uiCategory === 'electricidad') return 'electricidad';
    if (['fire', 'gas_leak', 'emergency', 'landslide'].includes(c) || uiCategory === 'emergencias') return 'incendio';
    if (['road_closure', 'traffic_light', 'traffic_accident', 'transit_disruption'].includes(c) || uiCategory === 'movilidad') return 'movilidad';
    if (['pothole', 'road_damage', 'roadworks', 'infrastructure_damage', 'fallen_tree'].includes(c) || uiCategory === 'danos') return 'danos';
    return 'scanner';
  }

  function svg(temaClave = 'scanner', size = 34) {
    const t = TEMAS[temaClave] || TEMAS.scanner;
    return `<svg class="seraph-px-avatar ${t.clase}" width="${size}" height="${size}" viewBox="0 0 32 32" shape-rendering="crispEdges" role="img" aria-label="SERAPH ${t.label}">
      <rect x="0" y="0" width="32" height="32" rx="7" fill="#0b1220"/>
      <!-- Órbitas diagonales pixeladas entrelazadas (identidad Ofanim de SERAPH) -->
      <g class="px-ring-outer" fill="${t.ring}">
        <rect x="6" y="5" width="5" height="2"/>
        <rect x="21" y="5" width="5" height="2"/>
        <rect x="5" y="7" width="2" height="4"/>
        <rect x="25" y="7" width="2" height="4"/>
        <rect x="5" y="21" width="2" height="4"/>
        <rect x="25" y="21" width="2" height="4"/>
        <rect x="6" y="25" width="5" height="2"/>
        <rect x="21" y="25" width="5" height="2"/>
        <rect x="11" y="7" width="10" height="2"/>
        <rect x="11" y="23" width="10" height="2"/>
        <rect x="7" y="11" width="2" height="10"/>
        <rect x="23" y="11" width="2" height="10"/>
      </g>
      <!-- Anillo concéntrico luminoso -->
      <g class="px-ring-inner" fill="${t.accent}">
        <rect x="11" y="9" width="10" height="2"/>
        <rect x="11" y="21" width="10" height="2"/>
        <rect x="9" y="11" width="2" height="10"/>
        <rect x="21" y="11" width="2" height="10"/>
        <rect x="9" y="9" width="2" height="2"/>
        <rect x="21" y="9" width="2" height="2"/>
        <rect x="9" y="21" width="2" height="2"/>
        <rect x="21" y="21" width="2" height="2"/>
      </g>
      <!-- Ojo central de SERAPH -->
      <rect x="12" y="12" width="8" height="8" fill="#0b1220"/>
      <rect x="13" y="13" width="6" height="6" fill="${t.accent}"/>
      <rect x="14" y="14" width="4" height="4" fill="#ffffff"/>
      <rect x="15" y="15" width="2" height="2" fill="#0b1220"/>
      ${t.extras}
    </svg>`;
  }

  function temaDe(category, uiCategory) {
    const k = claveCategoria(category, uiCategory);
    return { key: k, ...(TEMAS[k] || TEMAS.scanner) };
  }

  return { TEMAS, claveCategoria, temaDe, svg };
})();
