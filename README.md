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
```

## Estructura

```
src/                 interfaz (vistas, componentes, i18n, estilos)
src-tauri/           aplicación Tauri y comandos de Rust
fixtures/            catálogo y paquetes de prueba
tools/               utilidades de publicación
referencia-artcraft/ guía de diseño y capturas de referencia
```

## Claves

Las claves privadas **no** viven en este repositorio. La clave pública del catálogo está en
`src-tauri/catalog_pubkey.txt` y la del actualizador en `src-tauri/tauri.conf.json`.
Quien no tenga las claves privadas no puede firmar catálogos ni actualizaciones.
