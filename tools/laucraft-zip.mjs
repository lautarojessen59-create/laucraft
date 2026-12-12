// ZIP determinista para Laucraft.
//
// Un mismo conjunto de archivos produce siempre el mismo ZIP: las entradas se
// ordenan por ruta, las fechas se fijan en 1980-01-01 y no se guardan atributos
// variables del sistema. Así el SHA-256 del paquete es reproducible.

import { deflateRawSync } from "node:zlib";

const FIRMA_LOCAL = 0x04034b50;
const FIRMA_CENTRAL = 0x02014b50;
const FIRMA_FIN = 0x06054b50;
const VERSION = 20;
const BANDERA_UTF8 = 0x0800;
const FECHA_FIJA = 0x0021; // 1980-01-01
const HORA_FIJA = 0;

const TABLA_CRC = (() => {
  const tabla = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    tabla[n] = c >>> 0;
  }
  return tabla;
})();

function crc32(datos) {
  let c = 0xffffffff;
  for (let i = 0; i < datos.length; i++) {
    c = TABLA_CRC[(c ^ datos[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function nombreSeguro(nombre) {
  const texto = String(nombre).replace(/\\/g, "/");
  if (!texto || texto.startsWith("/") || texto.includes(":") || texto.includes("\0")) {
    throw new Error(`Nombre de archivo no válido para el ZIP: ${nombre}`);
  }
  for (const parte of texto.split("/")) {
    if (!parte || parte === "." || parte === "..") {
      throw new Error(`Ruta no segura dentro del ZIP: ${nombre}`);
    }
  }
  return texto;
}

/**
 * Crea un ZIP a partir de una lista de archivos.
 * @param {Array<{nombre: string, datos: Buffer|Uint8Array|string}>} archivos
 * @returns {Buffer}
 */
export function crearZip(archivos) {
  if (!Array.isArray(archivos)) throw new Error("La lista de archivos no es válida.");

  const vistos = new Set();
  const entradas = archivos
    .map((archivo) => {
      const nombre = nombreSeguro(archivo.nombre);
      if (vistos.has(nombre)) throw new Error(`Archivo repetido en el ZIP: ${nombre}`);
      vistos.add(nombre);
      const datos = Buffer.isBuffer(archivo.datos)
        ? archivo.datos
        : Buffer.from(archivo.datos);
      return { nombre, datos };
    })
    .sort((a, b) => Buffer.compare(Buffer.from(a.nombre, "utf8"), Buffer.from(b.nombre, "utf8")));

  const locales = [];
  const centrales = [];
  let offset = 0;

  for (const { nombre, datos } of entradas) {
    const nombreBuf = Buffer.from(nombre, "utf8");
    const comprimido = deflateRawSync(datos, { level: 9 });
    const usarCompresion = comprimido.length < datos.length;
    const contenido = usarCompresion ? comprimido : datos;
    const metodo = usarCompresion ? 8 : 0;
    const crc = crc32(datos);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(FIRMA_LOCAL, 0);
    local.writeUInt16LE(VERSION, 4);
    local.writeUInt16LE(BANDERA_UTF8, 6);
    local.writeUInt16LE(metodo, 8);
    local.writeUInt16LE(HORA_FIJA, 10);
    local.writeUInt16LE(FECHA_FIJA, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(contenido.length, 18);
    local.writeUInt32LE(datos.length, 22);
    local.writeUInt16LE(nombreBuf.length, 26);
    local.writeUInt16LE(0, 28);

    locales.push(local, nombreBuf, contenido);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(FIRMA_CENTRAL, 0);
    central.writeUInt16LE(VERSION, 4);
    central.writeUInt16LE(VERSION, 6);
    central.writeUInt16LE(BANDERA_UTF8, 8);
    central.writeUInt16LE(metodo, 10);
    central.writeUInt16LE(HORA_FIJA, 12);
    central.writeUInt16LE(FECHA_FIJA, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(contenido.length, 20);
    central.writeUInt32LE(datos.length, 24);
    central.writeUInt16LE(nombreBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);

    centrales.push(central, nombreBuf);
    offset += local.length + nombreBuf.length + contenido.length;
  }

  const directorio = Buffer.concat(centrales);
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(FIRMA_FIN, 0);
  fin.writeUInt16LE(0, 4);
  fin.writeUInt16LE(0, 6);
  fin.writeUInt16LE(entradas.length, 8);
  fin.writeUInt16LE(entradas.length, 10);
  fin.writeUInt32LE(directorio.length, 12);
  fin.writeUInt32LE(offset, 16);
  fin.writeUInt16LE(0, 20);

  return Buffer.concat([...locales, directorio, fin]);
}

/**
 * Lee los nombres de archivo de un ZIP sin descomprimirlo. Se usa en pruebas.
 * @param {Buffer} zip
 * @returns {string[]}
 */
export function listarEntradas(zip) {
  let fin = -1;
  for (let i = zip.length - 22; i >= 0; i--) {
    if (zip.readUInt32LE(i) === FIRMA_FIN) {
      fin = i;
      break;
    }
  }
  if (fin < 0) throw new Error("El ZIP no tiene fin de directorio.");
  const total = zip.readUInt16LE(fin + 10);
  let puntero = zip.readUInt32LE(fin + 16);
  const nombres = [];
  for (let i = 0; i < total; i++) {
    if (zip.readUInt32LE(puntero) !== FIRMA_CENTRAL) {
      throw new Error("El directorio central del ZIP está dañado.");
    }
    const largoNombre = zip.readUInt16LE(puntero + 28);
    const largoExtra = zip.readUInt16LE(puntero + 30);
    const largoComentario = zip.readUInt16LE(puntero + 32);
    nombres.push(zip.subarray(puntero + 46, puntero + 46 + largoNombre).toString("utf8"));
    puntero += 46 + largoNombre + largoExtra + largoComentario;
  }
  return nombres;
}
