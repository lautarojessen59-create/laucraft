#!/usr/bin/env node
// Regenera los paquetes y el catálogo de prueba con la herramienta de publicación.
// Uso: npm run fixtures
// Requiere LAUCRAFT_CATALOG_KEY con la ruta de la clave privada, fuera del repositorio.

import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const aqui = dirname(fileURLToPath(import.meta.url));
const raiz = resolve(aqui, "..");
const clave = process.env.LAUCRAFT_CATALOG_KEY;

if (!clave) {
  console.error("Falta LAUCRAFT_CATALOG_KEY con la ruta de la clave privada del catálogo.");
  process.exit(1);
}

const proyectos = ["hola-mundo", "mod-ejemplo", "app-actualizable-1.1", "config-equipo"];

for (const archivo of ["packages", "catalog.json", "catalog.json.sig", "catalog.unsigned.json"]) {
  rmSync(join(aqui, archivo), { recursive: true, force: true });
}

for (const proyecto of proyectos) {
  console.log(`\n== ${proyecto} ==`);
  const resultado = spawnSync(
    process.execPath,
    [
      join(raiz, "tools", "laucraft.mjs"),
      "publish",
      join(aqui, "src", proyecto),
      "--key",
      clave,
      "--catalog-dir",
      aqui,
      "--download-base",
      "http://127.0.0.1:8000/packages",
      "--asset-dir",
      join(aqui, "packages"),
      "--local",
    ],
    { stdio: "inherit", cwd: raiz },
  );
  if (resultado.status !== 0) process.exit(resultado.status ?? 1);
}

console.log("\nCatálogo de prueba regenerado en fixtures/catalog.json");
