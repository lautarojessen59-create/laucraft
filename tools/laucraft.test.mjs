// Pruebas de la herramienta de publicación.
// Ejecutar con: node --test tools/laucraft.test.mjs

import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  actualizarCatalogo,
  clavePublicaDesdePrivada,
  escribirAtomico,
  firmarCatalogo,
  listarArchivosProyecto,
  PATRONES_POR_DEFECTO,
  serializarCatalogo,
  sha256Hex,
  validarManifiesto,
  verificarFirma,
} from "./laucraft-lib.mjs";
import { crearZip, listarEntradas } from "./laucraft-zip.mjs";

function crearProyecto() {
  const raiz = mkdtempSync(join(tmpdir(), "laucraft-test-"));
  mkdirSync(join(raiz, "datos"), { recursive: true });
  writeFileSync(join(raiz, "Iniciar.bat"), "@echo off\r\necho hola\r\n");
  writeFileSync(join(raiz, "instalar.ps1"), "Write-Host 'ok'\n");
  writeFileSync(join(raiz, "datos", "leeme.txt"), "contenido\n");
  writeFileSync(
    join(raiz, "laucraft.json"),
    JSON.stringify({
      id: "app-prueba",
      name: "App de prueba",
      description: "Proyecto de prueba.",
      category: "app",
      version: "1.2.3",
      install_type: "zip",
      launch: "Iniciar.bat",
      scripts: ["instalar.ps1"],
      requirements: ["Windows 10 u 11"],
      changelog: "- Primera versión.",
      author: "Equipo Laucraft",
      exclude: ["datos/temporal/"],
    }),
  );
  return raiz;
}

function manifiestoValido() {
  return {
    id: "app-prueba",
    name: "App de prueba",
    category: "app",
    version: "1.2.3",
    launch: "Iniciar.bat",
    scripts: ["instalar.ps1"],
  };
}

test("el ZIP es determinista y conserva los nombres", () => {
  const archivos = [
    { nombre: "z.txt", datos: "zeta\n" },
    { nombre: "a/b.txt", datos: "beta\n" },
    { nombre: "a/a.txt", datos: "alfa\n" },
    { nombre: "vacio.txt", datos: "" },
  ];
  const uno = crearZip(archivos);
  const dos = crearZip([...archivos].reverse());
  assert.equal(sha256Hex(uno), sha256Hex(dos));
  assert.deepEqual(listarEntradas(uno), ["a/a.txt", "a/b.txt", "vacio.txt", "z.txt"]);
  assert.ok(uno.length > 0);
});

test("el ZIP rechaza rutas inseguras", () => {
  assert.throws(() => crearZip([{ nombre: "../fuera.txt", datos: "x" }]), /no segura/);
  assert.throws(() => crearZip([{ nombre: "C:/Windows/x.txt", datos: "x" }]), /no segura|no válido/);
});

test("valida un manifiesto correcto y normaliza rutas", () => {
  const raiz = crearProyecto();
  try {
    const resultado = validarManifiesto(manifiestoValido(), raiz);
    assert.equal(resultado.item.id, "app-prueba");
    assert.equal(resultado.item.version, "1.2.3");
    assert.equal(resultado.item.launch, "Iniciar.bat");
    assert.deepEqual(resultado.item.scripts, ["instalar.ps1"]);
    assert.equal(resultado.item.install_type, "zip");
    assert.deepEqual(resultado.exclude, []);
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

test("rechaza manifiestos inseguros o incompletos", () => {
  const raiz = crearProyecto();
  try {
    assert.throws(
      () => validarManifiesto({ ...manifiestoValido(), launch: "../fuera.bat" }, raiz),
      /no es segura/,
    );
    assert.throws(
      () => validarManifiesto({ ...manifiestoValido(), category: "otra" }, raiz),
      /Categoría no válida/,
    );
    assert.throws(
      () => validarManifiesto({ ...manifiestoValido(), download: "https://x" }, raiz),
      /download/,
    );
    assert.throws(
      () => validarManifiesto({ ...manifiestoValido(), scripts: ["no-existe.ps1"] }, raiz),
      /No existe/,
    );
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

test("lista archivos y aplica las exclusiones", () => {
  const raiz = mkdtempSync(join(tmpdir(), "laucraft-lista-"));
  try {
    mkdirSync(join(raiz, ".git"), { recursive: true });
    mkdirSync(join(raiz, "node_modules"), { recursive: true });
    mkdirSync(join(raiz, "dist", "sub"), { recursive: true });
    mkdirSync(join(raiz, "datos"), { recursive: true });
    writeFileSync(join(raiz, ".git", "config"), "x");
    writeFileSync(join(raiz, "node_modules", "x.js"), "x");
    writeFileSync(join(raiz, "dist", "sub", "x.js"), "x");
    writeFileSync(join(raiz, "datos", "a.log"), "x");
    writeFileSync(join(raiz, "datos", "b.txt"), "x");
    writeFileSync(join(raiz, "raiz.txt"), "x");
    const archivos = listarArchivosProyecto(raiz, [...PATRONES_POR_DEFECTO, "dist/"]);
    assert.deepEqual(
      archivos.map((a) => a.nombre),
      ["datos/b.txt", "raiz.txt"],
    );
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

test("actualiza el catálogo sin perder otros ítems", () => {
  const base = {
    schema: 1,
    updated_at: "2026-01-01T00:00:00Z",
    items: [
      { id: "otro", name: "Otro", category: "mod", version: "1.0.0", download: "https://x/o.zip", sha256: "a".repeat(64), install_type: "zip" },
      { id: "app-prueba", name: "App", category: "app", version: "1.0.0", download: "https://x/a.zip", sha256: "b".repeat(64), install_type: "zip" },
    ],
  };
  const nuevo = {
    id: "app-prueba",
    name: "App",
    category: "app",
    version: "1.1.0",
    download: "https://x/a11.zip",
    sha256: "c".repeat(64),
    install_type: "zip",
    updated_at: "2026-02-01T00:00:00Z",
  };
  const resultado = actualizarCatalogo(base, nuevo);
  assert.equal(resultado.reemplazado, true);
  assert.equal(resultado.anterior, "1.0.0");
  assert.equal(resultado.catalogo.items.length, 2);
  assert.equal(resultado.catalogo.items[1].version, "1.1.0");
  assert.equal(resultado.catalogo.updated_at, "2026-02-01T00:00:00Z");
  assert.equal(base.items[1].version, "1.0.0", "no debe mutar la entrada original");
});

test("impide repetir o bajar una versión sin --force", () => {
  const base = {
    schema: 1,
    updated_at: "2026-01-01T00:00:00Z",
    items: [
      { id: "app", name: "App", category: "app", version: "1.1.0", download: "https://x/a.zip", sha256: "a".repeat(64) },
    ],
  };
  const item = {
    id: "app",
    name: "App",
    category: "app",
    version: "1.0.0",
    download: "https://x/a.zip",
    sha256: "b".repeat(64),
    updated_at: "2026-02-01T00:00:00Z",
  };
  assert.throws(() => actualizarCatalogo(base, item), /menor/);
  assert.equal(actualizarCatalogo(base, { ...item, version: "1.1.0" }, { force: true }).reemplazado, true);
  assert.equal(actualizarCatalogo(base, { ...item, version: "1.2.0" }).catalogo.items[0].version, "1.2.0");
});

test("serializa el catálogo de forma estable", () => {
  const catalogo = {
    schema: 1,
    updated_at: "2026-01-01T00:00:00Z",
    items: [
      {
        id: "a",
        name: "A",
        category: "app",
        version: "1.0.0",
        download: "https://x/a.zip",
        sha256: "a".repeat(64),
        extra: "se descarta",
      },
    ],
  };
  const texto = serializarCatalogo(catalogo).toString("utf8");
  assert.ok(texto.endsWith("\n"));
  assert.ok(texto.includes('"schema": 1'));
  assert.ok(!texto.includes("extra"));
  assert.deepEqual(JSON.parse(texto).items[0].requirements, []);
});

test("firma Ed25519 y detecta manipulación", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ format: "pem", type: "pkcs8" });
  const publicaRaw = Buffer.from(
    publicKey.export({ format: "der", type: "spki" }).subarray(-32),
  ).toString("base64");
  const datos = Buffer.from('{"schema":1,"items":[]}\n');
  const { firma, publicaRaw: derivada } = firmarCatalogo(datos, pem, publicaRaw);
  assert.equal(derivada, publicaRaw);
  assert.equal(verificarFirma(datos, firma, publicaRaw), true);
  assert.equal(verificarFirma(Buffer.from('{"schema":1,"items":[]}'), firma, publicaRaw), false);
  assert.throws(() => firmarCatalogo(datos, pem, "otraClave"), /no corresponde/);
});

test("la clave pública derivada coincide con el formato SPKI", () => {
  const { privateKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ format: "pem", type: "pkcs8" });
  const { publica, publicaRaw } = clavePublicaDesdePrivada(pem);
  const der = publica.export({ format: "der", type: "spki" });
  assert.equal(Buffer.from(der.subarray(-32)).toString("base64"), publicaRaw);
  assert.equal(createPublicKey(privateKey).asymmetricKeyType, "ed25519");
  assert.equal(createPrivateKey(pem).asymmetricKeyType, "ed25519");
});

test("escribe archivos de forma atómica", () => {
  const raiz = mkdtempSync(join(tmpdir(), "laucraft-escritura-"));
  try {
    const ruta = join(raiz, "sub", "catalogo.json");
    escribirAtomico(ruta, Buffer.from("uno"));
    escribirAtomico(ruta, Buffer.from("dos"));
    assert.equal(readFileSync(ruta, "utf8"), "dos");
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});
