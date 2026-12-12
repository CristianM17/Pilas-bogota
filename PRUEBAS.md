# Cómo probar Pilas, Bogotá

Todos los comandos se ejecutan en la carpeta `app`, en PowerShell.

## Encender

1. Abrir Docker Desktop.
2. `docker start qp-mysql`
3. `npm start` (debe decir `almacén: mysql`).
4. En otra ventana: `npm run verificar`
5. Abrir http://localhost:3000

Si cambia `.env`, hay que detener la app (Ctrl+C) y volver a encenderla.

## Activar la IA

`notepad .env`, pegar la clave después de `OPENAI_API_KEY=`, guardar y reiniciar.
La clave no va en el chat, en el código ni en capturas. `.env` no se sube.

## Pruebas automáticas

- `npm test`: reglas internas. No necesita la app encendida.
- `npm run verificar`: prueba la app encendida, de punta a punta.
- `npm run verificar -- https://enlace-publico`: después de publicar (solo lectura).

## Pruebas a mano

| Qué | Cómo | Debe pasar |
| --- | --- | --- |
| Aviso | Abrir la página | Se lee arriba el aviso de prototipo |
| Barrio | Escribir "chico" y elegir | El mapa se acerca y la lista se filtra |
| Categorías | Tocar Agua, Luz, Daños | Cambian el mapa y los acordeones |
| Reportar | "Reportar algo", tocar el mapa, describir, foto, Publicar | Aparece el canal oficial y el punto en el mapa |
| IA | Describir "el semáforo no enciende" y salir del campo | Dice "Sugerido por IA" |
| Duplicado | Repetir un reporte en el mismo punto | Pregunta si es el mismo |
| Actualizar | Abrir un evento, "Actualizar novedad" | Queda en el historial |
| Solucionar | En un reporte propio, "Ya se solucionó" | Queda "Solucionado" |
| Resumen | Elegir una localidad con datos | Aparece "Generado por IA" |
| Sin IA | Vaciar la clave y reiniciar | Se puede reportar igual |
| Persistencia | Reiniciar la app | Los reportes siguen |
| Celular | F12, vista de dispositivo | Nada se sale de la pantalla |
| Teclado | Recorrer con Tab | Se ve siempre dónde está el foco |

## Empezar de cero

Borra todos los reportes locales: `docker exec qp-mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" -e "DROP DATABASE qp; CREATE DATABASE qp"'`
y reiniciar la app.

## Cuando esté el proyecto en Think4ever

1. Subir los archivos por MCP (sin `.env`, `node_modules` ni `data/cortes-ultimo.json`).
2. Crear las variables secretas: `OPENAI_API_KEY` y `DEVICE_HASH_SALT`; confirmar los datos de la base.
3. Publicar, abrir en ventana privada y correr `npm run verificar -- https://enlace-publico`.
4. Capturas: `/mcp` con think4ever conectado y un cambio hecho por MCP en el proyecto.
