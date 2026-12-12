# Laucraft

Launcher de escritorio para Windows que instala, actualiza y abre los proyectos, mods y
herramientas del equipo desde un catálogo compartido y firmado.

- **Interfaz:** TypeScript + Vite, sin framework, tipografías Manrope y JetBrains Mono.
- **Aplicación:** Tauri 2 (Rust + WebView2).
- **Catálogo:** un `catalog.json` firmado con Ed25519 que se publica en GitHub.
- **Instalación:** descarga el ZIP, verifica SHA-256 y la firma del catálogo, y extrae en
  `%LOCALAPPDATA%\Laucraft\apps\<id>`.
- **Publicación:** `laucraft publish <carpeta>` empaqueta, calcula el hash, sube el Release,
  actualiza y firma el catálogo.

## Requisitos para desarrollar

- Windows 10 u 11.
- Node.js 20 o superior.
- Rust estable con el target `x86_64-pc-windows-msvc` y Visual Studio Build Tools (C++).

## Comandos

```powershell
npm install          # dependencias del frontend
npm run dev          # interfaz en el navegador (datos de prueba)
npm run build        # comprueba tipos y compila el frontend
npx tauri dev        # aplicación de escritorio en modo desarrollo
npx tauri build      # instalador NSIS de Windows
npm run test:publish # pruebas del empaquetado y la firma del catálogo
npm run fixtures     # regenera el catálogo local (requiere LAUCRAFT_CATALOG_KEY)
```

## Publicar un proyecto

La guía completa está en [`GUIA-PUBLICACION.md`](GUIA-PUBLICACION.md). El resumen:

1. Poné un `laucraft.json` en la carpeta del proyecto.
2. Autenticá GitHub una vez con `gh auth login`.
3. Probá con `node tools/laucraft.mjs publish <carpeta> --key <clave.pem> --dry-run`.
4. Publicá con `node tools/laucraft.mjs publish <carpeta> --key <clave.pem>`.
5. El launcher lo detecta solo al abrir o con «Buscar novedades»; no hace falta reinstalarlo.

La herramienta crea un ZIP determinista, verifica el SHA-256, sube el Release, actualiza
`catalog.json`, lo firma con Ed25519 y hace commit y push del repositorio del catálogo.

## Publicar el launcher

1. Subí el número de `version` en `package.json`, `src-tauri/Cargo.toml` y
   `src-tauri/tauri.conf.json`.
2. Compilá con `TAURI_SIGNING_PRIVATE_KEY` y `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
   apuntando a la clave del actualizador (fuera del repositorio).
3. Generá `dist/latest.json` con `npm run latest-json`.
4. Creá el Release `v<versión>` con el instalador NSIS, su archivo `.sig` y `latest.json`.

## Estructura

```
src/                 interfaz (vistas, componentes, i18n, estilos)
src-tauri/           aplicación Tauri y comandos de Rust
fixtures/            proyectos de prueba para el catálogo
tools/               utilidades de publicación
```

## Claves

Las claves privadas **no** viven en este repositorio. La clave pública del catálogo está en
`src-tauri/catalog_pubkey.txt` y la del actualizador en `src-tauri/tauri.conf.json`.
Quien no tenga las claves privadas no puede firmar catálogos ni actualizaciones.
