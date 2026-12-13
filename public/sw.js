// Pilas, Bogotá — Service Worker PWA (Sección 64).
// Reglas estrictas de seguridad y transparencia:
// - Solo almacena en caché recursos estáticos públicos y la última instantánea pública de /api/incidentes.
// - JAMÁS almacena credenciales privadas, tokens SUVE, datos de /api/cuenta ni sesiones de diagnóstico.
// - Cuando sirve datos cacheados sin conexión, añade el encabezado `X-Pilas-Cache: stale` para que
//   la interfaz indique explícitamente al usuario que NO son datos en tiempo real.

const STATIC_CACHE = 'pilas-static-v6';
const DATA_CACHE = 'pilas-data-v3';

const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/offline.html',
  '/manifest.webmanifest',
  '/img/logo.svg',
  '/css/style.css',
  '/css/temas.css',
  '/js/spatial-state.js',
  '/js/seraph-pixel-avatars.js',
  '/js/tarjetas-geoespaciales.js',
  '/js/turn-intelligence.js',
  '/js/app.js',
  '/js/microfono.js',
  '/js/locucion.js',
  '/js/captura.js',
  '/js/asistente.js',
  '/js/onboarding.js'
];

const NEVER_CACHE_PREFIXES = [
  '/api/cuenta',
  '/api/suve',
  '/api/diagnostico',
  '/api/asistente',
  '/api/stt',
  '/api/voz',
  '/api/experimental',
  '/api/incidentes/stream'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE)
      .then((cache) => cache.addAll(STATIC_ASSETS).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys
          .filter((k) => k !== STATIC_CACHE && k !== DATA_CACHE)
          .map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (NEVER_CACHE_PREFIXES.some((p) => url.pathname.startsWith(p))) return;

  // Instantánea pública de incidentes / localidades / transparencia: red primero, caché con aviso explícito `stale`
  if (
    url.pathname === '/api/incidentes' ||
    url.pathname === '/api/localidades' ||
    url.pathname === '/api/localidades.geojson' ||
    url.pathname === '/api/transparencia'
  ) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(DATA_CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(async () => {
          const cached = await caches.match(req);
          if (!cached) {
            return new Response(JSON.stringify({ error: 'Sin conexión y sin instantánea guardada.' }), {
              status: 503,
              headers: { 'Content-Type': 'application/json', 'X-Pilas-Cache': 'miss' }
            });
          }
          const headers = new Headers(cached.headers);
          headers.set('X-Pilas-Cache', 'stale');
          return new Response(cached.body, {
            status: cached.status,
            statusText: cached.statusText,
            headers
          });
        })
    );
    return;
  }

  // Navegación HTML: red primero con fallback a /offline.html
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(async () => (await caches.match('/index.html')) || (await caches.match('/offline.html')))
    );
    return;
  }

  // Recursos estáticos propios: stale-while-revalidate ligero
  event.respondWith(
    caches.match(req).then((cached) => {
      const fetchPromise = fetch(req).then((res) => {
        if (res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(STATIC_CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      }).catch(() => cached);
      return cached || fetchPromise;
    })
  );
});
