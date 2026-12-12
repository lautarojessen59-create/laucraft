#!/usr/bin/env node
// Servidor estático mínimo para probar el catálogo local.
// Uso: node tools/dev-server.mjs [carpeta] [puerto]
// Por defecto sirve fixtures/ en http://127.0.0.1:8000

import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";

const raiz = resolve(process.argv[2] ?? "fixtures");
const puerto = Number(process.argv[3] ?? 8000);

const tipos = {
  ".json": "application/json; charset=utf-8",
  ".sig": "text/plain; charset=utf-8",
  ".zip": "application/zip",
  ".txt": "text/plain; charset=utf-8",
  ".html": "text/html; charset=utf-8",
};

const servidor = createServer((req, res) => {
  const ruta = decodeURIComponent((req.url ?? "/").split("?")[0]);
  const pedida = normalize(join(raiz, ruta));
  if (!pedida.startsWith(raiz + sep) && pedida !== raiz) {
    res.writeHead(403).end("prohibido");
    return;
  }
  if (!existsSync(pedida) || statSync(pedida).isDirectory()) {
    res.writeHead(404).end("no encontrado");
    return;
  }
  res.writeHead(200, {
    "Content-Type": tipos[extname(pedida).toLowerCase()] ?? "application/octet-stream",
    "Cache-Control": "no-store",
  });
  createReadStream(pedida).pipe(res);
});

servidor.listen(puerto, "127.0.0.1", () => {
  console.log(`Sirviendo ${raiz} en http://127.0.0.1:${puerto}`);
});
