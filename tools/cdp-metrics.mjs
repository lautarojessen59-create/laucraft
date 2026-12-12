// Comprueba el diseño con distintas densidades de pantalla (100 %, 125 %, 150 %).
// Uso: node tools/cdp-metrics.mjs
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

const medir = `(() => {
  const desbordes = [...document.querySelectorAll("body *")].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && (r.right > window.innerWidth + 1 || r.left < -1);
  }).length;
  return {
    dpr: window.devicePixelRatio,
    ancho: window.innerWidth,
    alto: window.innerHeight,
    scrollW: document.documentElement.scrollWidth,
    clientW: document.documentElement.clientWidth,
    desbordes,
    bannerAlto: Math.round(document.querySelector(".banner")?.getBoundingClientRect().height ?? 0),
    toolbarAlto: Math.round(document.querySelector(".toolbar")?.getBoundingClientRect().height ?? 0),
    tarjetas: document.querySelectorAll(".card").length,
    estado: document.getElementById("status-source")?.textContent,
  };
})()`;

const resultados = {};
for (const dpr of [1, 1.25, 1.5]) {
  await enviar("Emulation.setDeviceMetricsOverride", {
    width: 760,
    height: 658,
    deviceScaleFactor: dpr,
    mobile: false,
  });
  await new Promise((r) => setTimeout(r, 350));
  const res = await enviar("Runtime.evaluate", { expression: medir, returnByValue: true });
  resultados[String(dpr)] = res.result?.result?.value;
}
await enviar("Emulation.clearDeviceMetricsOverride");
console.log(JSON.stringify(resultados, null, 2));
ws.close();
