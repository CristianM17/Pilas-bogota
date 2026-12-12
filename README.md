# Pilas-bogota

Pilas, Bogotá: mapa de cortes de agua y luz, huecos y otros daños por localidad y barrio, para saber qué pasa en una zona antes de ir.

Prototipo de hackatón. No es un canal oficial de la Alcaldía de Bogotá ni de ninguna entidad pública. Verifica la información en la fuente oficial.

## Cómo ejecutarlo

Requiere Node.js 18 o superior.

```
npm install
npm start
```

Abrir http://localhost:3000. La configuración (IA y base de datos) se describe en `.env.example`; sin ella la aplicación funciona, pero los reportes quedan en memoria y no hay resúmenes con IA.

## Pruebas

- `npm test`: reglas internas.
- `npm run verificar`: recorre la aplicación encendida. Más detalles en `PRUEBAS.md`.

## Fuentes

- Cortes de agua y luz: [Elsu](https://elsu.app), servicio no oficial.
- Localidades y sectores catastrales: Datos Abiertos Bogotá (CC BY 4.0).
- Mapa base: OpenStreetMap.

Los reportes de ejemplo están marcados como datos de prueba.
