#!/usr/bin/env node
// Servidor estático mínimo para probar el catálogo local.
// Uso: node tools/dev-server.mjs [carpeta] [puerto]
// Por defecto sirve fixtures/ en http://127.0.0.1:8000
//
// Responde ETag y Last-Modified y acepta If-None-Match / If-Modified-Since,
// para poder probar la consulta condicional del launcher igual que GitHub.

import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";

const raiz = resolve(process.argv[2] ?? "fixtures");
const puerto = Number(process.argv[3] ?? 8000);
// Retardo artificial para probar los estados de carga de la interfaz.
const retraso = Number(process.env.LAUCRAFT_DELAY_MS ?? 0);

const tipos = {
  ".json": "application/json; charset=utf-8",
  ".sig": "text/plain; charset=utf-8",
  ".zip": "application/zip",
  ".txt": "text/plain; charset=utf-8",
  ".html": "text/html; charset=utf-8",
};

const servidor = createServer(async (req, res) => {
  if (retraso > 0) await new Promise((r) => setTimeout(r, retraso));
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

  const info = statSync(pedida);
  const etag = `"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
  const lastModified = new Date(info.mtimeMs).toUTCString();
  const sinCambios =
    req.headers["if-none-match"] === etag ||
    (req.headers["if-modified-since"] &&
      new Date(req.headers["if-modified-since"]).getTime() >= Math.floor(info.mtimeMs / 1000) * 1000);

  if (sinCambios) {
    res.writeHead(304, { ETag: etag, "Last-Modified": lastModified }).end();
    return;
  }

  res.writeHead(200, {
    "Content-Type": tipos[extname(pedida).toLowerCase()] ?? "application/octet-stream",
    "Cache-Control": "no-cache",
    ETag: etag,
    "Last-Modified": lastModified,
    "Content-Length": info.size,
  });
  createReadStream(pedida).pipe(res);
});

servidor.listen(puerto, "127.0.0.1", () => {
  console.log(`Sirviendo ${raiz} en http://127.0.0.1:${puerto}`);
});
