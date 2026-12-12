// Captura la ventana justo después de una acción, usando el protocolo CDP.
// Uso: node tools/capture-after.mjs <idItem> <salida.png> [esperaMs] [puerto]
import { writeFileSync } from "node:fs";

const id = process.argv[2];
const salida = process.argv[3];
const espera = Number(process.argv[4] ?? 500);
const puerto = Number(process.argv[5] ?? 9223);

const paginas = await (await fetch(`http://127.0.0.1:${puerto}/json`)).json();
const pagina = paginas.find((p) => p.url.includes("localhost:1420"));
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

function enviar(method, params = {}) {
  const idMsg = siguiente++;
  ws.send(JSON.stringify({ id: idMsg, method, params }));
  return new Promise((r) => pendientes.set(idMsg, r));
}

await enviar("Runtime.evaluate", {
  expression: `(() => {
    const boton = [...document.querySelectorAll('[data-action="primary"]')]
      .find((b) => b.dataset.id === ${JSON.stringify(id)});
    if (!boton) return "sin boton";
    boton.click();
    return "ok";
  })()`,
  returnByValue: true,
});

await new Promise((r) => setTimeout(r, espera));
const captura = await enviar("Page.captureScreenshot", { format: "png" });
writeFileSync(salida, Buffer.from(captura.result.data, "base64"));
console.log(salida);
ws.close();
