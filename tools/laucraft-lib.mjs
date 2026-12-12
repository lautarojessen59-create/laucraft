// Funciones compartidas por la herramienta de publicación y sus pruebas.

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
} from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

export const CATEGORIAS = new Set(["app", "mod", "herramienta", "config"]);
export const TIPOS = new Set(["zip", "script", "config", "installer"]);

export const PATRONES_POR_DEFECTO = [
  ".git/",
  ".svn/",
  ".hg/",
  "node_modules/",
  "__pycache__/",
  ".venv/",
  "venv/",
  ".DS_Store",
  "Thumbs.db",
  "*.log",
  "laucraft.json",
  ".laucraftignore",
];

const CAMPOS_GENERADOS = ["download", "sha256", "size", "updated_at"];

export function ahoraIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function sha256Hex(datos) {
  return createHash("sha256").update(datos).digest("hex");
}

export function esRutaRelativaSegura(valor) {
  if (typeof valor !== "string") return false;
  const texto = valor.trim().replace(/\\/g, "/");
  if (!texto || texto.startsWith("/") || texto.includes(":") || texto.includes("\0")) {
    return false;
  }
  return texto
    .split("/")
    .every((parte) => parte.length > 0 && parte !== "." && parte !== "..");
}

export function compararVersiones(a, b) {
  const separar = (version) => {
    const limpia = String(version).trim().replace(/^v/i, "").split("+")[0];
    const [nucleo, pre] = limpia.split("-", 2);
    return {
      numeros: nucleo.split(".").map((p) => Number.parseInt(p, 10) || 0),
      pre: pre ? pre.split(".") : [],
    };
  };
  const compararPre = (x, y) => {
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) - Number(y);
    if (nx) return -1;
    if (ny) return 1;
    return x.localeCompare(y);
  };
  const pa = separar(a);
  const pb = separar(b);
  const largo = Math.max(pa.numeros.length, pb.numeros.length, 3);
  for (let i = 0; i < largo; i++) {
    const na = pa.numeros[i] ?? 0;
    const nb = pb.numeros[i] ?? 0;
    if (na < nb) return -1;
    if (na > nb) return 1;
  }
  if (!pa.pre.length && !pb.pre.length) return 0;
  if (!pa.pre.length) return 1;
  if (!pb.pre.length) return -1;
  const comun = Math.min(pa.pre.length, pb.pre.length);
  for (let i = 0; i < comun; i++) {
    const orden = compararPre(pa.pre[i], pb.pre[i]);
    if (orden !== 0) return orden < 0 ? -1 : 1;
  }
  if (pa.pre.length === pb.pre.length) return 0;
  return pa.pre.length < pb.pre.length ? -1 : 1;
}

export function leerJson(ruta) {
  const texto = readFileSync(ruta, "utf8").replace(/^\uFEFF/, "");
  try {
    return JSON.parse(texto);
  } catch (error) {
    throw new Error(`No se pudo leer ${ruta} como JSON: ${error.message}`);
  }
}

export function leerManifiesto(raiz) {
  const ruta = join(raiz, "laucraft.json");
  if (!existsSync(ruta)) {
    throw new Error(
      `Falta ${ruta}. Cada proyecto publicable necesita un laucraft.json con id, nombre, versión y categoría.`,
    );
  }
  const manifiesto = leerJson(ruta);
  if (!manifiesto || typeof manifiesto !== "object" || Array.isArray(manifiesto)) {
    throw new Error("laucraft.json debe contener un objeto.");
  }
  return manifiesto;
}

function exigirTexto(valor, campo, maximo, obligatorio = true) {
  if (valor === undefined || valor === null) {
    if (obligatorio) throw new Error(`Falta el campo «${campo}» en laucraft.json.`);
    return "";
  }
  if (typeof valor !== "string") throw new Error(`El campo «${campo}» debe ser texto.`);
  const texto = valor.trim();
  if (obligatorio && !texto) throw new Error(`El campo «${campo}» no puede quedar vacío.`);
  if (texto.length > maximo) {
    throw new Error(`El campo «${campo}» supera los ${maximo} caracteres.`);
  }
  return texto;
}

function listaDeTextos(valor, campo, maximoCantidad, maximoLargo) {
  if (valor === undefined) return [];
  if (!Array.isArray(valor)) throw new Error(`El campo «${campo}» debe ser una lista.`);
  if (valor.length > maximoCantidad) {
    throw new Error(`El campo «${campo}» tiene más de ${maximoCantidad} elementos.`);
  }
  return valor.map((elemento, indice) => {
    if (typeof elemento !== "string" || !elemento.trim()) {
      throw new Error(`El elemento ${indice + 1} de «${campo}» debe ser texto no vacío.`);
    }
    if (elemento.length > maximoLargo) {
      throw new Error(`Un elemento de «${campo}» supera los ${maximoLargo} caracteres.`);
    }
    return elemento.trim();
  });
}

function comprobarArchivo(raiz, valor, campo) {
  if (!esRutaRelativaSegura(valor)) {
    throw new Error(`La ruta de «${campo}» no es segura: ${valor}`);
  }
  const ruta = resolve(raiz, valor.replace(/\//g, sep));
  if (ruta !== raiz && !ruta.startsWith(raiz + sep)) {
    throw new Error(`La ruta de «${campo}» apunta fuera del proyecto: ${valor}`);
  }
  if (!existsSync(ruta) || !statSync(ruta).isFile()) {
    throw new Error(`No existe el archivo indicado en «${campo}»: ${valor}`);
  }
  return valor.replace(/\\/g, "/");
}

/**
 * Valida el manifiesto y devuelve los datos que irán al catálogo.
 * No agrega download, sha256, size ni updated_at: los calcula la publicación.
 */
export function validarManifiesto(manifiesto, raiz) {
  for (const campo of CAMPOS_GENERADOS) {
    if (campo in manifiesto) {
      throw new Error(
        `No pongas «${campo}» en laucraft.json: la publicación lo calcula automáticamente.`,
      );
    }
  }

  if (manifiesto.schema !== undefined && manifiesto.schema !== 1) {
    throw new Error("laucraft.json: la única versión de manifiesto soportada es schema 1.");
  }

  const id = exigirTexto(manifiesto.id, "id", 64).toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(id)) {
    throw new Error(
      "El «id» debe empezar con una letra o número y usar solo minúsculas, números, punto, guion o guion bajo.",
    );
  }

  const version = exigirTexto(manifiesto.version, "version", 64);
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`La versión «${version}» no tiene el formato esperado (por ejemplo 1.2.0).`);
  }

  const category = exigirTexto(manifiesto.category, "category", 20).toLowerCase();
  if (!CATEGORIAS.has(category)) {
    throw new Error(`Categoría no válida: ${category}. Usá app, mod, herramienta o config.`);
  }

  const installType = exigirTexto(manifiesto.install_type ?? "zip", "install_type", 20).toLowerCase();
  if (!TIPOS.has(installType)) {
    throw new Error(`Tipo de instalación no válido: ${installType}. Usá zip, script, config o installer.`);
  }

  const name = exigirTexto(manifiesto.name, "name", 100);
  const description = exigirTexto(manifiesto.description, "description", 2000, false);
  const changelog = exigirTexto(manifiesto.changelog, "changelog", 10000, false);
  const author = exigirTexto(manifiesto.author, "author", 100, false);
  const requirements = listaDeTextos(manifiesto.requirements, "requirements", 20, 200);

  let launch = null;
  if (manifiesto.launch !== undefined && manifiesto.launch !== null && manifiesto.launch !== "") {
    if (typeof manifiesto.launch !== "string") {
      throw new Error("El campo «launch» debe ser texto.");
    }
    launch = comprobarArchivo(raiz, manifiesto.launch.trim(), "launch");
  }

  const scripts = listaDeTextos(manifiesto.scripts, "scripts", 20, 300).map((script) =>
    comprobarArchivo(raiz, script, "scripts"),
  );
  if (installType === "script" && scripts.length === 0) {
    throw new Error("install_type es «script» pero no declaraste ningún archivo en «scripts».");
  }

  let icon = null;
  if (manifiesto.icon !== undefined && manifiesto.icon !== null && manifiesto.icon !== "") {
    const valor = exigirTexto(manifiesto.icon, "icon", 500);
    let url;
    try {
      url = new URL(valor);
    } catch {
      throw new Error("El campo «icon» debe ser una URL https o quedar vacío.");
    }
    if (url.protocol !== "https:") {
      throw new Error("El campo «icon» solo acepta URLs https.");
    }
    icon = valor;
  }

  const exclude = listaDeTextos(manifiesto.exclude, "exclude", 50, 300);

  const conocidos = new Set([
    "schema",
    "id",
    "name",
    "description",
    "version",
    "category",
    "install_type",
    "launch",
    "scripts",
    "requirements",
    "changelog",
    "author",
    "icon",
    "exclude",
  ]);
  const advertencias = Object.keys(manifiesto)
    .filter((campo) => !conocidos.has(campo))
    .map((campo) => `Campo desconocido en laucraft.json (se ignora): ${campo}`);

  return {
    item: {
      id,
      name,
      description,
      icon,
      category,
      version,
      install_type: installType,
      launch,
      requirements,
      changelog,
      author,
      scripts: scripts.length ? scripts : undefined,
    },
    exclude,
    advertencias,
  };
}

export function leerPatronesIgnore(raiz) {
  const ruta = join(raiz, ".laucraftignore");
  if (!existsSync(ruta)) return [];
  return readFileSync(ruta, "utf8")
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((linea) => linea.trim())
    .filter((linea) => linea && !linea.startsWith("#"));
}

function patronAGlob(patron) {
  let salida = "^";
  for (let i = 0; i < patron.length; i++) {
    const caracter = patron[i];
    if (caracter === "*") {
      if (patron[i + 1] === "*") {
        salida += ".*";
        i++;
        if (patron[i + 1] === "/") i++;
      } else {
        salida += "[^/]*";
      }
    } else if (caracter === "?") {
      salida += "[^/]";
    } else {
      salida += caracter.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`${salida}$`);
}

function compilarPatrones(patrones) {
  return patrones.map((original) => {
    let patron = String(original).trim().replace(/\\/g, "/").replace(/^\.?\//, "");
    if (!patron) return null;
    const soloCarpeta = patron.endsWith("/");
    if (soloCarpeta) patron = patron.slice(0, -1);
    if (patron.startsWith("!")) {
      throw new Error(`Los patrones negados no están soportados en .laucraftignore: ${original}`);
    }
    return {
      original,
      patron,
      soloCarpeta,
      conBarra: patron.includes("/"),
      regex: patronAGlob(patron),
    };
  }).filter(Boolean);
}

function coincidePatron(patron, relativo, partes) {
  if (!patron.conBarra) {
    return partes.some((parte) => patron.regex.test(parte));
  }
  if (patron.regex.test(relativo)) return true;
  if (patron.soloCarpeta) {
    for (let i = 1; i < partes.length; i++) {
      if (patron.regex.test(partes.slice(0, i).join("/"))) return true;
    }
  }
  return false;
}

export function listarArchivosProyecto(raiz, patronesIgnorados) {
  const compilados = compilarPatrones(patronesIgnorados);
  const raizReal = resolve(raiz);
  const archivos = [];

  const caminar = (carpeta, relativoCarpeta) => {
    const entradas = readdirSync(carpeta, { withFileTypes: true }).sort((a, b) =>
      Buffer.compare(Buffer.from(a.name, "utf8"), Buffer.from(b.name, "utf8")),
    );
    for (const entrada of entradas) {
      const relativo = relativoCarpeta ? `${relativoCarpeta}/${entrada.name}` : entrada.name;
      const partes = relativo.split("/");
      if (partes.some((parte) => parte === "" || parte === "." || parte === "..")) {
        throw new Error(`Nombre de archivo no válido: ${relativo}`);
      }
      if (compilados.some((patron) => coincidePatron(patron, relativo, partes))) {
        continue;
      }
      const ruta = join(carpeta, entrada.name);
      const info = lstatSync(ruta);
      if (info.isSymbolicLink()) {
        throw new Error(`No se pueden publicar enlaces simbólicos: ${relativo}`);
      }
      if (info.isDirectory()) {
        caminar(ruta, relativo);
      } else if (info.isFile()) {
        const rutaReal = resolve(ruta);
        if (!rutaReal.startsWith(raizReal + sep)) {
          throw new Error(`Archivo fuera del proyecto: ${relativo}`);
        }
        archivos.push({ nombre: relativo, ruta: rutaReal, tamano: info.size });
      } else {
        throw new Error(`Tipo de archivo no soportado: ${relativo}`);
      }
    }
  };

  caminar(raizReal, "");
  archivos.sort((a, b) =>
    Buffer.compare(Buffer.from(a.nombre, "utf8"), Buffer.from(b.nombre, "utf8")),
  );
  return archivos;
}

export function leerCatalogo(catalogoDir) {
  const ruta = join(catalogoDir, "catalog.json");
  if (!existsSync(ruta)) {
    return { schema: 1, updated_at: ahoraIso(), items: [] };
  }
  const catalogo = leerJson(ruta);
  if (catalogo.schema !== 1) {
    throw new Error(`El catálogo existente usa schema ${catalogo.schema}; esta herramienta solo entiende el 1.`);
  }
  if (!Array.isArray(catalogo.items)) {
    throw new Error("El catálogo existente no tiene una lista «items».");
  }
  const ids = new Set();
  for (const item of catalogo.items) {
    if (!item || typeof item !== "object" || typeof item.id !== "string") {
      throw new Error("El catálogo existente contiene un ítem sin id válido.");
    }
    if (ids.has(item.id)) throw new Error(`El catálogo existente repite el id «${item.id}».`);
    ids.add(item.id);
  }
  return catalogo;
}

function normalizarItem(item) {
  const salida = {
    id: item.id,
    name: item.name,
    description: item.description ?? "",
    icon: item.icon ?? null,
    category: item.category,
    version: item.version,
    download: item.download,
    sha256: item.sha256,
    install_type: item.install_type ?? "zip",
    launch: item.launch ?? null,
    requirements: Array.isArray(item.requirements) ? item.requirements : [],
    changelog: item.changelog ?? "",
    author: item.author ?? "",
    size: item.size ?? 0,
    updated_at: item.updated_at ?? ahoraIso(),
  };
  if (Array.isArray(item.scripts) && item.scripts.length) salida.scripts = item.scripts;
  return salida;
}

export function serializarCatalogo(catalogo) {
  const ordenado = {
    schema: 1,
    updated_at: catalogo.updated_at,
    items: catalogo.items.map(normalizarItem),
  };
  return Buffer.from(`${JSON.stringify(ordenado, null, 2)}\n`, "utf8");
}

/**
 * Inserta o actualiza el ítem. Devuelve una copia; no modifica el original.
 */
export function actualizarCatalogo(catalogo, item, opciones = {}) {
  const force = Boolean(opciones.force);
  const copia = structuredClone(catalogo);
  copia.items = Array.isArray(copia.items) ? copia.items : [];
  const indice = copia.items.findIndex((existente) => existente.id === item.id);
  let anterior = null;

  if (indice >= 0) {
    anterior = copia.items[indice].version;
    if (compararVersiones(anterior, item.version) === 0 && !force) {
      throw new Error(
        `Ya existe ${item.id} ${anterior}. Subí la versión o usá --force para reemplazarla.`,
      );
    }
    if (compararVersiones(anterior, item.version) > 0 && !force) {
      throw new Error(
        `La versión nueva ${item.version} es menor que la publicada ${anterior}. Usá --force si es intencional.`,
      );
    }
    copia.items[indice] = normalizarItem(item);
  } else {
    copia.items.push(normalizarItem(item));
  }

  copia.schema = 1;
  copia.updated_at = item.updated_at ?? ahoraIso();
  return { catalogo: copia, reemplazado: indice >= 0, anterior };
}

export function clavePublicaDesdePrivada(pem) {
  const privada = createPrivateKey(pem);
  if (privada.asymmetricKeyType !== "ed25519") {
    throw new Error("La clave privada no es Ed25519.");
  }
  const publica = createPublicKey(privada);
  const der = publica.export({ format: "der", type: "spki" });
  return {
    privada,
    publica,
    publicaRaw: Buffer.from(der.subarray(der.length - 32)).toString("base64"),
  };
}

export function firmarCatalogo(datos, pem, publicaEsperada = "") {
  const { privada, publica, publicaRaw } = clavePublicaDesdePrivada(pem);
  if (publicaEsperada && publicaRaw !== publicaEsperada.trim()) {
    throw new Error(
      "La clave privada indicada no corresponde a la clave pública que usa el launcher. No se firmó nada.",
    );
  }
  const firma = sign(null, datos, privada);
  if (!verify(null, datos, publica, firma)) {
    throw new Error("La firma recién creada no verifica.");
  }
  return { firma: firma.toString("base64"), publicaRaw };
}

function clavePublicaDesdeB64(publicaB64) {
  const raw = Buffer.from(publicaB64.trim(), "base64");
  if (raw.length !== 32) throw new Error("La clave pública no mide 32 bytes.");
  const prefijo = Buffer.from("302a300506032b6570032100", "hex");
  return createPublicKey({
    key: Buffer.concat([prefijo, raw]),
    format: "der",
    type: "spki",
  });
}

export function verificarFirma(datos, firmaB64, publicaB64) {
  const firma = Buffer.from(firmaB64.trim(), "base64");
  if (firma.length !== 64) throw new Error("La firma no mide 64 bytes.");
  return verify(null, datos, clavePublicaDesdeB64(publicaB64), firma);
}

export function escribirAtomico(ruta, datos) {
  mkdirSync(dirname(ruta), { recursive: true });
  const temporal = `${ruta}.tmp-${process.pid}`;
  writeFileSync(temporal, datos);
  if (existsSync(ruta)) {
    try {
      unlinkSync(ruta);
    } catch {
      // En Windows el renombrado puede reemplazar; se intenta igual.
    }
  }
  renameSync(temporal, ruta);
}

export function resolverGh() {
  const configurado = process.env.LAUCRAFT_GH;
  if (configurado) return configurado;
  if (process.platform === "win32") {
    const candidatos = [
      join(process.env.ProgramFiles ?? "C:\\Program Files", "GitHub CLI", "gh.exe"),
      join(process.env.LOCALAPPDATA ?? "", "Programs", "GitHub CLI", "gh.exe"),
    ];
    for (const candidato of candidatos) {
      if (candidato && existsSync(candidato)) return candidato;
    }
  }
  return "gh";
}

export function dentroDe(raiz, ruta) {
  const rel = relative(resolve(raiz), resolve(ruta));
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith(sep) && !rel.includes(`..${sep}`));
}

export function formatearBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
