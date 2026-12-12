#!/usr/bin/env node
// Firma un catálogo con la clave Ed25519 del proyecto.
// Uso:
//   node tools/sign-catalog.mjs <entrada.json> <salida.json> --key <clave.pem>
// La clave también se puede pasar en LAUCRAFT_CATALOG_KEY.
// Nunca se imprime ni se copia dentro del repositorio.

import { readFileSync, writeFileSync } from "node:fs";
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { basename } from "node:path";

function uso(mensaje) {
  if (mensaje) console.error(`\n${mensaje}\n`);
  console.error("Uso: node tools/sign-catalog.mjs <entrada.json> <salida.json> --key <clave.pem>");
  process.exit(1);
}

const args = process.argv.slice(2);
let entrada = args[0];
let salida = args[1];
let clave = process.env.LAUCRAFT_CATALOG_KEY ?? "";

for (let i = 0; i < args.length; i++) {
  if (args[i] === "--key") clave = args[i + 1] ?? "";
}

if (!entrada || !salida) uso("Faltan la entrada y la salida.");
if (!clave) uso("Falta la clave privada: usá --key o LAUCRAFT_CATALOG_KEY.");

const datos = readFileSync(entrada);
const privada = createPrivateKey(readFileSync(clave));
if (privada.asymmetricKeyType !== "ed25519") {
  uso("La clave no es Ed25519.");
}

const firma = sign(null, datos, privada);
const publica = createPublicKey(privada);
if (!verify(null, datos, publica, firma)) {
  uso("La firma recién creada no verifica.");
}

const publicaRaw = publica.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
writeFileSync(salida, datos);
writeFileSync(`${salida}.sig`, `${firma.toString("base64")}\n`, "utf8");

console.log(`Firmado: ${basename(salida)}`);
console.log(`Firma:   ${basename(salida)}.sig`);
console.log(`Clave pública: ${publicaRaw}`);
