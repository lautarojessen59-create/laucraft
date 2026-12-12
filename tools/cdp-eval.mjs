#!/usr/bin/env node
// Evalúa una expresión de JavaScript en la WebView de Laucraft por CDP.
// Uso: node tools/cdp-eval.mjs <archivo.js> [puerto] [filtro]
// El archivo puede usar await: se evalúa con awaitPromise.
import { readFileSync } from "node:fs";

const archivo = process.argv[2];
const puerto = Number(process.argv[3] ?? 9223);
const filtro = process.argv[4] ?? "tauri.localhost";
if (!archivo) {
  console.error("Falta el archivo con la expresión.");
  process.exit(2);
}
const expresion = readFileSync(archivo, "utf8");

const paginas = await (await fetch(`http://127.0.0.1:${puerto}/json`)).json();
const pagina = paginas.find((p) => p.url.includes(filtro));
if (!pagina) {
  console.error(`No hay una pestaña que coincida con ${filtro}.`);
  process.exit(3);
}

const ws = new WebSocket(pagina.webSocketDebuggerUrl);
let siguiente = 1;
const pendientes = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pendientes.has(msg.id)) {
    pendientes.get(msg.id)(msg);
    pendientes.delete(msg.id);
  }
};
await new Promise((r, j) => {
  ws.onopen = r;
  ws.onerror = j;
});

function enviar(method, params = {}) {
  const idMsg = siguiente++;
  ws.send(JSON.stringify({ id: idMsg, method, params }));
  return new Promise((r) => pendientes.set(idMsg, r));
}

const respuesta = await enviar("Runtime.evaluate", {
  expression: expresion,
  awaitPromise: true,
  returnByValue: true,
});

if (respuesta.result?.exceptionDetails) {
  console.error(JSON.stringify(respuesta.result.exceptionDetails, null, 2));
  process.exitCode = 1;
} else {
  const valor = respuesta.result?.result?.value;
  console.log(typeof valor === "string" ? valor : JSON.stringify(valor, null, 2));
}
ws.close();
