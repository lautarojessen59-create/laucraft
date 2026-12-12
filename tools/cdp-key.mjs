#!/usr/bin/env node
// Envía una tecla real a la WebView de Laucraft por CDP y evalúa una expresión.
// Uso: node tools/cdp-key.mjs <key> <code> <vk> [expresión]
const key = process.argv[2];
const code = process.argv[3];
const vk = Number(process.argv[4] ?? 0);
const expresion = process.argv[5] ?? "document.activeElement?.outerHTML?.slice(0,200)";
const puerto = Number(process.env.CDP_PORT ?? 9223);

const paginas = await (await fetch(`http://127.0.0.1:${puerto}/json`)).json();
const pagina = paginas.find((p) => p.url.includes("tauri.localhost"));
if (!pagina) throw new Error("No hay pestaña de Laucraft");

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
const enviar = (method, params = {}) => {
  const id = siguiente++;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((r) => pendientes.set(id, r));
};

for (const type of ["keyDown", "keyUp"]) {
  await enviar("Input.dispatchKeyEvent", {
    type,
    key,
    code,
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
  });
}
await new Promise((r) => setTimeout(r, 350));
const respuesta = await enviar("Runtime.evaluate", {
  expression: expresion,
  awaitPromise: true,
  returnByValue: true,
});
const valor = respuesta.result?.result?.value;
console.log(typeof valor === "string" ? valor : JSON.stringify(valor, null, 2));
ws.close();
