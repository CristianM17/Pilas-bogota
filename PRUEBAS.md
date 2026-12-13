# Cómo probar Pilas, Bogotá

Ejecuta los comandos en la raíz de Pilas con Node.js 24. Sigue [la guía de inicio](README.md) para arrancar en memoria. MySQL es opcional. Si editas el archivo local `.env`, reinicia el servidor. Mantén las claves fuera de las capturas y del repositorio.

## Aceptación local del asistente

Repite esta secuencia por texto y luego por voz con el micrófono activado. En el segundo recorrido, pulsa **Activar mic** si aparece y permite el acceso al micrófono. En el teléfono usa HTTPS. Si el navegador bloquea el audio, prueba **Repetir voz**. Interrumpe una respuesta en voz alta con la consulta siguiente. Cierra el chat, espera en silencio y prueba otra pregunta desde el mapa. Di «apaga el micrófono» y recarga para comprobar que la elección se conserva. Pulsa el control de micrófono para reactivarlo.

| Frase | Comprobación |
| --- | --- |
| ¿Qué está pasando en Suba? | La localidad cambia a Suba. Distingue Elsu, reportes sin verificar y ejemplos. |
| Muéstrame únicamente los cortes de agua | Conserva Suba y oculta reportes ciudadanos y otras categorías. |
| Acércame el mapa a Kennedy | Cambian el encuadre y la localidad. En móvil pulsa Ver el mapa. |
| Compara las novedades de Kennedy con las de Suba | Presenta ambas zonas con la misma consulta y excluye los ejemplos del cálculo. |
| Genera un informe de los incidentes registrados | Indica alcance, fecha, conteos disponibles y limitaciones de las fuentes. |
| Hay un hueco enorme en mi barrio | Prepara un borrador. Marca un punto, revisa los campos y cancela sin publicar. |
| Quiero recibir alertas de cortes de electricidad | Si pide una zona, responde Kennedy. Revisa la categoría Luz, entra en modo demo y confirma antes de guardar. |

Para comprobar el aislamiento, abre una sesión privada y revisa que el chat esté vacío y no se vean las alertas de la cuenta anterior. Si deniegas el micrófono, el envío de texto sigue disponible. Prueba también «Busca el barrio Castilla», «¿Cuál es el canal oficial para reportar un hueco?» y «Limpiar filtros».

## Pruebas automáticas

- `npm test` comprueba las reglas internas. No necesita la app encendida.
- `npm run verificar -- http://127.0.0.1:3000` comprueba la instancia local. Crea y oculta un reporte de prueba.

## Pruebas a mano

| Qué | Cómo | Debe pasar |
| --- | --- | --- |
| Aviso | Abrir la página | Se lee arriba el aviso de prototipo |
| Barrio | Escribir "chico" y elegir | El mapa se acerca y la lista se filtra |
| Categorías | Tocar Agua, Luz, Vial/Daños | Cambian el mapa y los acordeones |
| Reportar | "Reportar algo", tocar el mapa, describir, foto, Publicar | Aparece el canal oficial y el punto en el mapa |
| IA | Describir "el semáforo no enciende" y salir del campo | Dice "Sugerido por IA" |
| Duplicado | Repetir un reporte en el mismo punto | Pregunta si es el mismo |
| Actualizar | Abrir un evento, "Actualizar novedad" | Queda en el historial |
| Solucionar | En un reporte propio, "Ya se solucionó" | Queda "Solucionado" |
| Resumen | Elegir una localidad con datos | Aparece "Generado por IA" |
| Sin IA | Vaciar la clave y reiniciar | Se puede reportar igual |
| Persistencia | Reiniciar la app | Los reportes guardados en MySQL siguen disponibles. Los de memoria se pierden. |
| Celular | F12, vista de dispositivo | Nada se sale de la pantalla |
| Teclado | Recorrer con Tab | Se ve siempre dónde está el foco |

## Reiniciar el entorno de prueba

Para descartar reportes de prueba sin modificar una base compartida, ejecuta el servidor sin credenciales de MySQL y reinícialo al terminar. El registro de incidentes de SQLite es independiente.

## Pruebas opcionales en Think4ever

1. Subir los archivos por MCP (sin `.env`, `node_modules` ni `data/cortes-ultimo.json`).
2. Configurar los secretos `OPENAI_API_KEY` y `DEVICE_HASH_SALT` y confirmar los datos de la base.
3. Publicar, abrir en ventana privada y correr `npm run verificar -- https://enlace-publico`.
4. Capturar `/mcp` con think4ever conectado y un cambio hecho por MCP en el proyecto.

## Eco de Lorenzo

1. Con el micrófono encendido, escribe «Y tú qué bueno» y deja terminar la respuesta con los altavoces activos. Espera cinco segundos. No deben aparecer mensajes nuevos ni repetirse la locución.
2. Pregunta «¿Cómo estás?» y contesta «Muy bien, gracias». Comprueba que hay una sola respuesta a cada intervención.
3. Durante una respuesta larga di «Acércame a Kennedy». Comprueba que se corta la respuesta anterior y el mapa cambia una sola vez. Di «silencio» y comprueba que el micrófono sigue activo.
4. Ejecuta `node --test test/eco.test.js` para verificar fragmentos tardíos, errores de transcripción y órdenes mezcladas con el final de la respuesta.
