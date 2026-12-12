# Guía de publicación

Esta guía es para quien quiera sumar un proyecto, mod o herramienta al catálogo de
Laucraft. La herramienta empaqueta la carpeta, calcula el hash, sube el ZIP a un Release
de GitHub y actualiza el catálogo firmado.

## Lo que hace falta una sola vez

- Tener `gh` (GitHub CLI) instalado y autenticado: `gh auth login`.
- Tener la clave privada del catálogo **fuera** de los repositorios. Por ejemplo:
  `C:\Users\<usuario>\Laucraft-keys\catalog-ed25519-private.pem`.
- Tener clonado el repositorio del catálogo al lado de este proyecto:
  `C:\Users\<usuario>\laucraft-catalog` (o indicar otra ruta con `--catalog-dir`).

## Publicar en cinco pasos

1. Creá un `laucraft.json` en la carpeta del proyecto (ejemplo abajo).
2. Probá el empaquetado sin subir nada:
   `node tools/laucraft.mjs publish C:\ruta\del\proyecto --key C:\ruta\clave.pem --dry-run`
3. Publicá de verdad:
   `node tools/laucraft.mjs publish C:\ruta\del\proyecto --key C:\ruta\clave.pem`
4. Esperá a que termine: crea el Release, firma el catálogo y hace commit y push.
5. Abrí Laucraft y pulsá «Actualizar catálogo». El proyecto aparece en el catálogo.

En PowerShell, si estás en la raíz de este repositorio, podés usar `.\laucraft publish ...`
en lugar de `node tools/laucraft.mjs publish ...`.

## Ejemplo de `laucraft.json`

```json
{
  "schema": 1,
  "id": "mi-herramienta",
  "name": "Mi Herramienta",
  "description": "Qué hace y para qué sirve, en una o dos frases.",
  "category": "herramienta",
  "version": "1.0.0",
  "install_type": "zip",
  "launch": "MiHerramienta.exe",
  "requirements": ["Windows 10 u 11"],
  "changelog": "- Primera versión publicada.",
  "author": "Equipo Laucraft",
  "icon": "https://ejemplo.com/icono.png"
}
```

Campos obligatorios: `id`, `name`, `version`, `category`. El resto es opcional, salvo que
uses scripts. `category` acepta `app`, `mod`, `herramienta` o `config`; `install_type`
acepta `zip`, `script`, `config` o `installer`.

- `id`: minúsculas, números, punto, guion o guion bajo. Es el nombre de la carpeta
  instalada y la clave del catálogo; no lo cambies entre versiones.
- `version`: formato `1.2.3`. Para publicar una actualización, subí este número.
- `launch`: archivo dentro del proyecto que se abre con el botón «Abrir». Si no hay,
  el launcher ofrece «Abrir carpeta».
- `scripts`: lista de scripts que se ejecutan al instalar, por ejemplo
  `["instalar.ps1"]`. El launcher siempre pide confirmación antes de ejecutarlos.
- `icon`: URL `https`; si se omite, la tarjeta usa el icono por defecto.
- `exclude`: rutas o patrones que no querés meter en el ZIP.
- No pongas `download`, `sha256`, `size` ni `updated_at`: los calcula la publicación.

## Iconos de proyecto (obligatorio para proyectos nuevos)

Todo proyecto que se agregue al catálogo tiene que traer su propio icono antes de
publicarse. No se aceptan proyectos nuevos con el icono de letra por defecto.

- Formato: PNG cuadrado, 256 x 256 px exportado desde un original de 1024 x 1024.
- Estilo: flat minimalista, formas geométricas simples, sin texto, sin letras, sin
  números, sin sombras, sin degradados y sin volumen.
- Paleta: fondo `#0f1410`, trazos en verde lima `#b7f03c` y blanco hueso `#f2f0e6`.
- Símbolo: uno solo, centrado, legible a 48 px y con aire alrededor.
- Archivo: `icons/<id>.png` dentro del repositorio del catálogo, donde `<id>` es el
  mismo `id` del `laucraft.json`.
- URL para el manifiesto:
  `https://raw.githubusercontent.com/lautarojessen59-create/laucraft-catalog/main/icons/<id>.png`

Prompt base para generar el icono (cambiar solo el nombre y el símbolo):

```text
Generá un ícono de aplicación cuadrado, estilo flat minimalista, para <NOMBRE>:
<QUÉ HACE EN UNA FRASE>. Símbolo central: <SÍMBOLO ÚNICO>. Paleta: fondo negro
carbón #0f1410, trazos en verde lima #b7f03c y blanco hueso #f2f0e6. Formas
geométricas simples, líneas gruesas, bordes redondeados, centrado, mucho aire,
sin texto, sin letras, sin sombras, sin degradados, sin volumen. Cuadrado 1024x1024.
```

Después se recorta a 256 px, se guarda como `icons/<id>.png`, se sube al repositorio
del catálogo y se re-firma el catálogo aunque solo cambie el icono.

## Qué incluye el ZIP

Se incluye todo el contenido de la carpeta, salvo:

- `laucraft.json` y `.laucraftignore`;
- `.git`, `.svn`, `.hg`, `node_modules`, `__pycache__`, `.venv`, `venv`;
- `.DS_Store`, `Thumbs.db` y archivos `*.log`;
- lo que agregues en `exclude` o en un archivo `.laucraftignore` (un patrón por línea,
  por ejemplo `node_modules/`, `dist/` o `*.tmp`).

El ZIP es determinista: la misma carpeta produce siempre el mismo SHA-256, aunque se
genere en otro momento. Eso permite comparar versiones y detectar paquetes alterados.

## Dónde queda cada cosa

- **ZIP y Release:** repositorio `laucraft-catalog`, etiqueta `<id>-v<version>`.
- **URL de descarga:** `https://github.com/<cuenta>/laucraft-catalog/releases/download/<id>-v<version>/<id>-<version>.zip`.
- **Catálogo:** `catalog.json` y `catalog.json.sig` en la raíz de `laucraft-catalog`.
- **Commit:** `Publicar <id> <version>`.

## Pruebas locales

Sin tocar GitHub:

```powershell
# Solo empaqueta, actualiza y firma en memoria. No escribe ni sube nada.
node tools/laucraft.mjs publish C:\ruta --key C:\ruta\clave.pem --dry-run

# Escribe el catálogo y la firma en una carpeta local, sin commit ni push.
node tools/laucraft.mjs publish C:\ruta --key C:\ruta\clave.pem `
  --catalog-dir C:\pruebas\catalogo --download-base http://127.0.0.1:8000/packages `
  --asset-dir C:\pruebas\paquetes --local
```

## Seguridad de las claves

- La clave privada **nunca** va al repositorio, al chat ni a una captura.
- La herramienta comprueba que la clave corresponda a la clave pública del launcher
  antes de firmar. Si no coincide, no genera nada.
- Si perdés la clave privada, los launchers instalados no podrán aceptar catálogos
  nuevos: habría que publicar una versión del launcher con otra clave pública.
- Guardá una copia de respaldo de `catalog-ed25519-private.pem` en un lugar seguro y
  fuera de esta computadora.
