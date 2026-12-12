#!/usr/bin/env node
// Publica un proyecto de Laucraft:
//   1. empaqueta la carpeta en un ZIP determinista;
//   2. calcula SHA-256 y tamaño;
//   3. sube el ZIP a un Release de GitHub;
//   4. actualiza, firma, commitea y empuja el catálogo.
//
// Uso:
//   node tools/laucraft.mjs publish <carpeta> --key <clave.pem>
//
// La clave privada nunca se imprime ni se copia dentro de los repositorios.

import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  actualizarCatalogo,
  ahoraIso,
  clavePublicaDesdePrivada,
  dentroDe,
  escribirAtomico,
  firmarCatalogo,
  formatearBytes,
  leerCatalogo,
  leerManifiesto,
  leerPatronesIgnore,
  listarArchivosProyecto,
  PATRONES_POR_DEFECTO,
  resolverGh,
  serializarCatalogo,
  sha256Hex,
  validarManifiesto,
  verificarFirma,
} from "./laucraft-lib.mjs";
import { crearZip } from "./laucraft-zip.mjs";

const RAIZ_LAUNCHER = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MAX_ARCHIVOS = 60_000;
const MAX_TOTAL = 3_500_000_000;

function uso(mensaje, codigo = 1) {
  const imprimir = codigo === 0 ? console.log : console.error;
  if (mensaje) imprimir(`\n${mensaje}\n`);
  imprimir(`Uso:
  node tools/laucraft.mjs publish <carpeta> --key <clave.pem> [opciones]

Obligatorio:
  <carpeta>              Proyecto con laucraft.json.
  --key <archivo>        Clave privada Ed25519 (o LAUCRAFT_CATALOG_KEY).
                         Debe estar fuera del repositorio.

Opciones:
  --catalog-dir <ruta>   Repositorio del catálogo (o LAUCRAFT_CATALOG_DIR).
  --owner <usuario>      Cuenta de GitHub (por defecto, la de gh).
  --repo <nombre>        Repositorio del catálogo (por defecto laucraft-catalog).
  --download-base <url>  Base de descarga alternativa (pruebas locales).
  --asset-dir <ruta>     Copia el ZIP a esa carpeta (modo local).
  --dry-run              Empaqueta y firma en memoria, sin escribir ni subir.
  --local                Escribe catálogo y firma, sin subir ni commitear.
  --no-push              Commitea el catálogo pero no lo empuja.
  --force                Reemplaza una versión ya publicada.
  --keep-zip             Deja una copia del ZIP en dist/publish.
  -h, --help             Muestra esta ayuda.`);
  process.exit(codigo);
}

function parsearArgs(argv) {
  const opciones = {
    comando: null,
    carpeta: null,
    key: null,
    catalogDir: null,
    owner: null,
    repo: null,
    downloadBase: null,
    assetDir: null,
    dryRun: false,
    local: false,
    noPush: false,
    force: false,
    keepZip: false,
    ayuda: false,
  };

  let i = 0;
  if (argv[i] === "publish") {
    opciones.comando = "publish";
    i++;
  } else if (argv[i] === "help" || argv[i] === "--help" || argv[i] === "-h") {
    opciones.ayuda = true;
    return opciones;
  }

  for (; i < argv.length; i++) {
    const arg = argv[i];
    const [clave, valorUnido] = arg.startsWith("--") ? arg.split(/=(.*)/s, 2) : [arg, undefined];
    const valor = () => {
      if (valorUnido !== undefined) return valorUnido;
      if (i + 1 >= argv.length) uso(`Falta el valor de ${clave}.`);
      return argv[++i];
    };

    switch (clave) {
      case "--key":
        opciones.key = valor();
        break;
      case "--catalog-dir":
        opciones.catalogDir = valor();
        break;
      case "--owner":
        opciones.owner = valor();
        break;
      case "--repo":
        opciones.repo = valor();
        break;
      case "--download-base":
        opciones.downloadBase = valor();
        break;
      case "--asset-dir":
        opciones.assetDir = valor();
        break;
      case "--dry-run":
        opciones.dryRun = true;
        break;
      case "--local":
        opciones.local = true;
        break;
      case "--no-push":
        opciones.noPush = true;
        break;
      case "--force":
        opciones.force = true;
        break;
      case "--keep-zip":
        opciones.keepZip = true;
        break;
      case "-h":
      case "--help":
        opciones.ayuda = true;
        return opciones;
      default:
        if (clave.startsWith("--")) uso(`Opción desconocida: ${clave}`);
        if (opciones.carpeta) uso(`Sobra un argumento: ${arg}`);
        opciones.carpeta = arg;
    }
  }

  if (!opciones.comando) uso("Falta el comando «publish».");
  if (!opciones.carpeta) uso("Falta la carpeta del proyecto.");
  if (opciones.dryRun && opciones.local) uso("--dry-run y --local no se pueden usar juntos.");
  return opciones;
}

function ejecutar(programa, args, opciones = {}) {
  const resultado = spawnSync(programa, args, {
    encoding: "utf8",
    windowsHide: true,
    ...opciones,
  });
  if (resultado.error) throw new Error(`No se pudo ejecutar ${programa}: ${resultado.error.message}`);
  return resultado;
}

function ghLogin() {
  const gh = resolverGh();
  const resultado = ejecutar(gh, ["api", "user", "--jq", ".login"]);
  if (resultado.status !== 0) {
    const detalle = (resultado.stderr || "").trim();
    throw new Error(
      `No se pudo obtener la cuenta de GitHub${detalle ? `: ${detalle}` : ""}. Autenticá con: gh auth login`,
    );
  }
  const login = resultado.stdout.trim();
  if (!login) throw new Error("GitHub no devolvió un nombre de usuario.");
  return login;
}

function comprobarClave(clavePath, catalogDir, raizProyecto) {
  if (!existsSync(clavePath)) {
    throw new Error(`No existe la clave privada: ${clavePath}`);
  }
  const raizClave = resolve(clavePath);
  for (const [nombre, raiz] of [
    ["el repositorio del launcher", RAIZ_LAUNCHER],
    ["el proyecto que se publica", raizProyecto],
    ["el repositorio del catálogo", catalogDir],
  ]) {
    if (dentroDe(raiz, raizClave)) {
      throw new Error(
        `La clave privada está dentro de ${nombre}. Movéla fuera de los repositorios antes de publicar.`,
      );
    }
  }
  return readFileSync(raizClave);
}

function subirRelease({ repoCompleto, tag, zipPath, titulo, changelog, asset, peso, tempDir }) {
  const gh = resolverGh();
  const notas = join(tempDir, "notas-release.md");
  writeFileSync(
    notas,
    `${changelog?.trim() || `Publicación de la versión ${tag}.`}\n`,
    "utf8",
  );

  const vista = ejecutar(gh, ["release", "view", tag, "--repo", repoCompleto]);
  if (vista.status !== 0) {
    console.log(`Creando Release ${tag}…`);
    const creado = ejecutar(
      gh,
      [
        "release",
        "create",
        tag,
        zipPath,
        "--repo",
        repoCompleto,
        "--title",
        titulo,
        "--notes-file",
        notas,
      ],
      { stdio: "inherit" },
    );
    if (creado.status !== 0) {
      throw new Error("GitHub rechazó la creación del Release. Revisá la cuenta, el repositorio y los permisos.");
    }
  } else {
    console.log(`El Release ${tag} ya existe; se reemplaza el archivo.`);
    const subido = ejecutar(
      gh,
      ["release", "upload", tag, zipPath, "--repo", repoCompleto, "--clobber"],
      { stdio: "inherit" },
    );
    if (subido.status !== 0) {
      throw new Error("GitHub rechazó la subida del archivo al Release.");
    }
  }

  const comprobacion = ejecutar(gh, ["release", "view", tag, "--repo", repoCompleto, "--json", "assets"]);
  if (comprobacion.status !== 0) {
    throw new Error("El Release se subió, pero no se pudo comprobar su contenido.");
  }
  let assets;
  try {
    assets = JSON.parse(comprobacion.stdout).assets;
  } catch {
    throw new Error("GitHub devolvió una respuesta inesperada al comprobar el Release.");
  }
  const archivo = Array.isArray(assets) ? assets.find((a) => a.name === asset) : null;
  if (!archivo) throw new Error(`El Release no contiene ${asset}.`);
  if (Number(archivo.size) !== peso) {
    throw new Error(
      `El archivo subido pesa ${archivo.size} bytes y el ZIP local ${peso}. Se canceló la actualización del catálogo.`,
    );
  }
}

function comprobarRepoGit(catalogDir) {
  const resultado = ejecutar("git", ["-C", catalogDir, "rev-parse", "--is-inside-work-tree"]);
  if (resultado.status !== 0 || resultado.stdout.trim() !== "true") {
    throw new Error(`La carpeta del catálogo no es un repositorio git: ${catalogDir}`);
  }
}

function estadoCatalogoGit(catalogDir) {
  const resultado = ejecutar("git", ["-C", catalogDir, "status", "--porcelain", "--", "catalog.json", "catalog.json.sig"]);
  if (resultado.status !== 0) {
    throw new Error("No se pudo leer el estado de git del catálogo.");
  }
  return resultado.stdout.trim();
}

function commitYEmpuje(catalogDir, mensaje, noPush) {
  const agregado = ejecutar("git", ["-C", catalogDir, "add", "catalog.json", "catalog.json.sig"], {
    stdio: "inherit",
  });
  if (agregado.status !== 0) throw new Error("No se pudo agregar el catálogo a git.");

  const commit = ejecutar("git", ["-C", catalogDir, "commit", "-m", mensaje], { stdio: "inherit" });
  if (commit.status !== 0) throw new Error("No se pudo commitear el catálogo.");

  if (!noPush) {
    console.log("Empujando el catálogo…");
    const push = ejecutar("git", ["-C", catalogDir, "push"], { stdio: "inherit" });
    if (push.status !== 0) {
      const hash = ejecutar("git", ["-C", catalogDir, "rev-parse", "--short", "HEAD"]);
      throw new Error(
        `El commit quedó local (${hash.stdout.trim()}), pero git push falló. Revisá el remoto y volvé a empujar.`,
      );
    }
  }
}

async function publicar(opciones) {
  const raizProyecto = resolve(opciones.carpeta);
  if (!existsSync(raizProyecto) || !statSync(raizProyecto).isDirectory()) {
    throw new Error(`No existe la carpeta del proyecto: ${raizProyecto}`);
  }

  const manifiesto = leerManifiesto(raizProyecto);
  const { item: base, exclude, advertencias } = validarManifiesto(manifiesto, raizProyecto);
  for (const advertencia of advertencias) console.warn(`Aviso: ${advertencia}`);

  const patrones = [...PATRONES_POR_DEFECTO, ...exclude, ...leerPatronesIgnore(raizProyecto)];
  const archivos = listarArchivosProyecto(raizProyecto, patrones);
  if (archivos.length === 0) throw new Error("La carpeta no tiene archivos publicables.");
  if (archivos.length > MAX_ARCHIVOS) {
    throw new Error(`El proyecto tiene ${archivos.length} archivos; el máximo es ${MAX_ARCHIVOS}.`);
  }
  const total = archivos.reduce((suma, archivo) => suma + archivo.tamano, 0);
  if (total > MAX_TOTAL) {
    throw new Error(`El proyecto pesa ${formatearBytes(total)}; el máximo es ${formatearBytes(MAX_TOTAL)}.`);
  }

  const catalogDir = resolve(
    opciones.catalogDir ?? process.env.LAUCRAFT_CATALOG_DIR ?? join(RAIZ_LAUNCHER, "..", "laucraft-catalog"),
  );
  const clavePath = opciones.key ?? process.env.LAUCRAFT_CATALOG_KEY;
  if (!clavePath) {
    throw new Error(
      "Falta la clave privada del catálogo. Pasá --key <archivo> o definí LAUCRAFT_CATALOG_KEY. Debe vivir fuera de los repositorios.",
    );
  }
  const clavePem = comprobarClave(resolve(clavePath), catalogDir, raizProyecto);
  const publicaEsperada = readFileSync(join(RAIZ_LAUNCHER, "src-tauri", "catalog_pubkey.txt"), "utf8").trim();
  const { publicaRaw } = clavePublicaDesdePrivada(clavePem);
  if (publicaRaw !== publicaEsperada) {
    throw new Error(
      "La clave privada no corresponde a la clave pública del launcher. No se generó ningún paquete.",
    );
  }

  const enSerio = !opciones.dryRun && !opciones.local;
  if (enSerio) {
    if (!existsSync(catalogDir)) {
      throw new Error(`No existe la carpeta del catálogo: ${catalogDir}`);
    }
    comprobarRepoGit(catalogDir);
  }

  console.log("Laucraft publish");
  console.log(`Proyecto:  ${base.name} (${base.id}) ${base.version}`);
  console.log(`Archivos:  ${archivos.length} · ${formatearBytes(total)}`);

  const zip = crearZip(
    archivos.map((archivo) => ({
      nombre: archivo.nombre,
      datos: readFileSync(archivo.ruta),
    })),
  );
  const sha256 = sha256Hex(zip);
  const asset = `${base.id}-${base.version}.zip`;
  console.log(`Paquete:   ${asset} · ${formatearBytes(zip.length)}`);
  console.log(`SHA-256:   ${sha256}`);

  const catalogo = leerCatalogo(catalogDir);
  const rutaCatalogo = join(catalogDir, "catalog.json");
  const catalogoExistia = existsSync(rutaCatalogo);
  const rutaFirma = join(catalogDir, "catalog.json.sig");
  if (existsSync(rutaCatalogo)) {
    if (!existsSync(rutaFirma)) {
      throw new Error(
        `El catálogo ${rutaCatalogo} no tiene firma. Restaurá catalog.json.sig o creá un catálogo nuevo desde cero.`,
      );
    }
    const firmaActual = readFileSync(rutaFirma, "utf8");
    let valida = false;
    try {
      valida = verificarFirma(readFileSync(rutaCatalogo), firmaActual, publicaEsperada);
    } catch (error) {
      throw new Error(`El catálogo actual no se pudo verificar: ${error.message}`);
    }
    if (!valida) {
      throw new Error("El catálogo actual tiene una firma que no corresponde. No se sobrescribió.");
    }
  }

  let owner = opciones.owner ?? process.env.LAUCRAFT_OWNER ?? "";
  let repo = opciones.repo ?? process.env.LAUCRAFT_REPO ?? "laucraft-catalog";
  let repoCompleto = repo.includes("/") ? repo : owner ? `${owner}/${repo}` : "";
  let downloadBase = opciones.downloadBase ?? process.env.LAUCRAFT_DOWNLOAD_BASE ?? "";
  const tag = `${base.id}-v${base.version}`;

  if (!downloadBase) {
    if (opciones.dryRun || opciones.local) {
      // Sin --download-base no hay nada que subir: no se consulta GitHub.
      repoCompleto = repoCompleto || `equipo/${repo}`;
      downloadBase = `https://example.com/laucraft/${tag}`;
      console.log(
        "Aviso: modo de prueba sin --download-base; la URL de descarga es solo un ejemplo.",
      );
    } else {
      if (!owner) {
        owner = ghLogin();
        repoCompleto = repo.includes("/") ? repo : `${owner}/${repo}`;
      }
      if (!repoCompleto) repoCompleto = `${owner}/${repo}`;
      downloadBase = `https://github.com/${repoCompleto}/releases/download/${tag}`;
    }
  }
  downloadBase = downloadBase.replace(/\/+$/, "");

  const item = {
    ...base,
    download: `${downloadBase}/${asset}`,
    sha256,
    size: zip.length,
    updated_at: ahoraIso(),
  };

  const actualizado = actualizarCatalogo(catalogo, item, { force: opciones.force });
  const bytesCatalogo = serializarCatalogo(actualizado.catalogo);
  const { firma } = firmarCatalogo(bytesCatalogo, clavePem, publicaEsperada);

  console.log(
    `Catálogo:  ${actualizado.reemplazado ? `actualiza ${base.id} ${actualizado.anterior} → ${base.version}` : `agrega ${base.id} ${base.version}`}`,
  );
  console.log("Firma:     verificada con la clave del launcher");
  console.log(`Descarga:  ${item.download}`);
  console.log(`Release:   ${repoCompleto || "(sin subir)"} · ${tag}`);

  if (opciones.dryRun) {
    console.log("\nDry-run: no se subió nada, no se escribió el catálogo y no se tocó git.");
    return;
  }

  if (enSerio) {
    if (!repoCompleto) {
      throw new Error("Falta la cuenta de GitHub. Pasá --owner o autenticá gh.");
    }
    if (catalogoExistia) {
      const sucio = estadoCatalogoGit(catalogDir);
      if (sucio && !opciones.force) {
        throw new Error(
          "El catálogo tiene cambios sin commitear en catalog.json o catalog.json.sig. Commitealos o usá --force.",
        );
      }
    }
  }

  const tempDir = mkdtempSync(join(tmpdir(), "laucraft-publish-"));
  const zipPath = join(tempDir, asset);
  writeFileSync(zipPath, zip);

  try {
    if (enSerio) {
      subirRelease({
        repoCompleto,
        tag,
        zipPath,
        titulo: `${base.name} ${base.version}`,
        changelog: base.changelog,
        asset,
        peso: zip.length,
        tempDir,
      });
    }

    if (opciones.assetDir) {
      const destino = resolve(opciones.assetDir);
      mkdirSync(destino, { recursive: true });
      copyFileSync(zipPath, join(destino, asset));
      console.log(`ZIP copiado: ${join(destino, asset)}`);
    }

    if (!opciones.local) {
      escribirAtomico(rutaCatalogo, bytesCatalogo);
      escribirAtomico(rutaFirma, `${firma}\n`);
      console.log(`Catálogo escrito: ${rutaCatalogo}`);
      if (enSerio) {
        commitYEmpuje(catalogDir, `Publicar ${base.id} ${base.version}`, opciones.noPush);
      }
    } else {
      mkdirSync(catalogDir, { recursive: true });
      escribirAtomico(rutaCatalogo, bytesCatalogo);
      escribirAtomico(rutaFirma, `${firma}\n`);
      console.log(`Catálogo local: ${rutaCatalogo} (sin commit ni push)`);
    }

    if (opciones.keepZip) {
      const salida = join(RAIZ_LAUNCHER, "dist", "publish");
      mkdirSync(salida, { recursive: true });
      copyFileSync(zipPath, join(salida, asset));
      console.log(`ZIP conservado: ${join(salida, asset)}`);
    }

    console.log("\nListo.");
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

try {
  const opciones = parsearArgs(process.argv.slice(2));
  if (opciones.ayuda) uso(null, 0);
  await publicar(opciones);
} catch (error) {
  console.error(`\nError: ${error.message}`);
  process.exitCode = 1;
}
