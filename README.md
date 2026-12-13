# Pilas, Bogotá

**[Abrir Pilas, Bogotá en Vercel](https://pilas-bogota.vercel.app/)**

**Consulta qué está pasando en tu barrio antes de salir.** Pilas reúne cortes de agua y luz, cierres viales y reportes ciudadanos en un mapa de Bogotá. Puedes explorar las 20 localidades o preguntarle a **SERAPH** por voz o texto. El asistente ajusta el mapa y conserva la zona cuando cambias de tema.

![Vista de Pilas con el listado de novedades, los filtros de agua, luz y vías, y el mapa de localidades de Bogotá](docs/mapa-bogota.png)

*Captura de ejemplo. Los incidentes y los conteos cambian a medida que se actualizan las fuentes.*

> **Prototipo de hackatón.** Pilas no es un canal oficial de la Alcaldía de Bogotá ni de ninguna entidad pública. Verifica la información en la fuente oficial. Los reportes ciudadanos pueden estar pendientes de confirmación.

## Prueba una conversación

Abre SERAPH desde el mapa y haz estas preguntas seguidas.

| Tu mensaje | Qué puedes comprobar |
| --- | --- |
| «¿Qué está pasando en Suba?» | El mapa se centra en Suba y el asistente resume las novedades disponibles. |
| «Muéstrame únicamente los cortes de agua» | El filtro cambia y conserva la localidad. |
| «Acércame el mapa a Kennedy» | El mapa cambia de zona sin que tengas que buscarla de nuevo. |
| «Compara las novedades de Kennedy con las de Suba» | El asistente compara los registros de ambas localidades. |

También puedes buscar un barrio, consultar una vía entre dos cruces, marcar un daño con una foto o configurar alertas por zona. Al reportar una novedad, revisa el borrador antes de publicarlo. La aplicación indica el canal oficial donde puedes radicarla.

## Inicio rápido

Necesitas **Node.js 24.x**, npm y Git. El mapa y las fuentes externas requieren conexión a internet. Puedes probar el chat y las consultas básicas sin claves de IA.

```sh
git clone https://github.com/CristianM17/Pilas-bogota.git
cd Pilas-bogota
npm ci
npm start
```

Abre [Pilas en tu equipo](http://127.0.0.1:3000). Para usar el micrófono desde otro dispositivo, abre la aplicación por HTTPS y permite el acceso en el navegador.

### Voz y micrófono

- Si aparece **Activar mic**, púlsalo y concede el permiso. Usa **Apagar mic** o di «apaga el micrófono» para desactivarlo. La aplicación recuerda tu elección.
- Di «silencio» para interrumpir la respuesta y seguir conversando. Si el navegador bloquea el audio, pulsa **Repetir voz**.
- La voz predeterminada es **Lorenzo** (`es-CL-LorenzoNeural`). Puedes desactivar la síntesis de Edge con `VOZ_LORENZO=0`. Las frases breves de [public/voz](public/voz) se regeneran con `node scripts/preparar-lorenzo.js`.
- Para instalar el reconocimiento local opcional, ejecuta `npm run preparar-voz` con `bsdtar` disponible (`tar.exe` en Windows). Descarga y verifica el [modelo español 0.42 de Vosk](https://alphacephei.com/vosk/models), de unos 39 MB.

Evita dictar datos personales. Según el navegador y la configuración, los servicios de reconocimiento, síntesis e IA pueden recibir audio o texto de la consulta.

### Configuración opcional

Copia [`.env.example`](.env.example) a `.env` si aún no existe. Reinicia el servidor después de editarlo. Mantén las credenciales fuera del repositorio.

| Función | Configuración |
| --- | --- |
| Consultas con IA | Configura `GEMINI_API_KEY` u `OPENAI_API_KEY` y el modelo correspondiente. `IA_LIMITE_DIARIO` limita el uso por proceso. |
| Conversación con ElevenLabs | Activa `SERAPH_ELEVENLABS_ENABLED` y configura la clave y el identificador de voz. El transporte por WebSocket requiere un servidor compatible. |
| Cuentas, alertas y reportes | Sin MySQL se guardan en memoria y se pierden al reiniciar. Para conservarlos, configura la conexión a MySQL. |
| Correo de prueba | Solo en local, sin credenciales de Brevo, usa `CORREO_DEMO=1` para ver el código de acceso en pantalla. |
| Registro de incidentes | El servicio utiliza SQLite en `data/pilas_urban.db`. Puedes cambiar la ruta con `PAUDC_DB_PATH`. |

## Cómo se actualiza el mapa

El [recolector de datos](paudc/) consulta las fuentes, ubica los incidentes y agrupa duplicados. La disponibilidad y la cobertura varían. Si una fuente está desconectada, puede haber novedades que aún no aparezcan en el mapa. El **Modo demo** permite explorar registros de prueba.

El servidor local incluye un planificador. Para ejecutar el recolector como un proceso independiente, configura `PAUDC_EMBEDDED_SCHEDULER=0` en el servidor y ejecuta `npm run paudc` en otra terminal. Para una sola actualización usa `npm run paudc:once`.

La interfaz usa Leaflet y se comunica con el servidor Express. [SERAPH](services/asistente.js) recibe `mensajes` y `contexto` en `POST /api/asistente`. Devuelve la respuesta y las acciones del mapa en JSON. Con `Accept: application/x-ndjson` también envía el progreso de la consulta.

## Pruebas

Ejecuta `npm test` sin arrancar la aplicación. Con el servidor local activo, abre otra terminal y ejecuta `npm run verificar -- http://127.0.0.1:3000`. El verificador crea y oculta un reporte de prueba en local. Las integraciones opcionales sin configurar se indican como pendientes.

Consulta la [guía de pruebas](PRUEBAS.md) para comprobar el mapa, las interrupciones por voz y el filtro de eco en un dispositivo real.

## Fuentes y créditos

- Las novedades incluyen datos de movilidad y obras de Bogotá, cortes consultados a través de [Elsu](https://elsu.app), un servicio no oficial, y aportes ciudadanos. Consulta los [conectores](paudc/connectors.js) para revisar las fuentes.
- Los límites de localidades y sectores catastrales provienen de [Datos Abiertos Bogotá](https://datosabiertos.bogota.gov.co/) bajo licencia CC BY 4.0.
- El mapa utiliza [Leaflet](https://leafletjs.com/) y datos de los [colaboradores de OpenStreetMap](https://www.openstreetmap.org/copyright).
- La representación WebGL del Ofanim adapta elementos del [proyecto original de SERAPH](https://github.com/juangltesla-lab/SERAPH/tree/4f88c291572bfd23ac1b18f53c8a58483daddd6c/app/static).
