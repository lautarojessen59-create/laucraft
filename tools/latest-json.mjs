#!/usr/bin/env node
// Genera dist/latest.json para el actualizador de Laucraft a partir del
// instalador NSIS y su firma. Uso:
//   node tools/latest-json.mjs [version] [tag] [owner] [repo]
// Por defecto toma la version de tauri.conf.json y la cuenta del launcher.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const raiz = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const conf = JSON.parse(readFileSync(join(raiz, "src-tauri", "tauri.conf.json"), "utf8"));
const version = (process.argv[2] ?? conf.version).replace(/^v/, "");
const tag = process.argv[3] ?? `v${version}`;
const owner = process.argv[4] ?? "lautarojessen59-create";
const repo = process.argv[5] ?? "laucraft";

const carpeta = join(raiz, "src-tauri", "target", "release", "bundle", "nsis");
const instalador = join(carpeta, `Laucraft_${version}_x64-setup.exe`);
const firma = `${instalador}.sig`;

for (const ruta of [instalador, firma]) {
  if (!existsSync(ruta)) {
    console.error(`Falta ${ruta}. Compilá el instalador con: npm run tauri build`);
    process.exit(1);
  }
}

const latest = {
  version,
  notes: process.env.LAUCRAFT_NOTES?.trim() || `Laucraft ${version}`,
  pub_date: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
  platforms: {
    "windows-x86_64": {
      signature: readFileSync(firma, "utf8").trim(),
      url: `https://github.com/${owner}/${repo}/releases/download/${tag}/${basename(instalador)}`,
    },
  },
};

mkdirSync(join(raiz, "dist"), { recursive: true });
const salida = join(raiz, "dist", "latest.json");
writeFileSync(salida, `${JSON.stringify(latest, null, 2)}\n`);
console.log(`latest.json: ${salida}`);
console.log(`version:     ${version}`);
console.log(`instalador:  ${basename(instalador)}`);
console.log(`url:         ${latest.platforms["windows-x86_64"].url}`);
