// Revisa el detalle y los ajustes en el ancho mínimo (760 px) y con escala del 125 %.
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
const evaluar = async (expression) => {
  const res = await enviar("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  return res.result?.result?.value;
};

await enviar("Emulation.setDeviceMetricsOverride", {
  width: 760,
  height: 658,
  deviceScaleFactor: 1.25,
  mobile: false,
});
await enviar("Runtime.evaluate", {
  expression: `document.querySelector('[role="tab"][data-screen="catalogo"]')?.click()`,
});
await new Promise((r) => setTimeout(r, 600));
await evaluar(`document.querySelector('[data-action="detail"][data-id="app-actualizable"]')?.click()`);
await new Promise((r) => setTimeout(r, 700));
const detalle = await evaluar(`(() => {
  const d = document.querySelector(".detail");
  const r = d?.getBoundingClientRect();
  return {
    ancho: Math.round(r?.width ?? 0),
    alto: Math.round(r?.height ?? 0),
    desbordes: [...document.querySelectorAll(".detail *")].filter((el) => {
      const x = el.getBoundingClientRect();
      return x.width > 0 && (x.right > window.innerWidth + 1 || x.left < -1);
    }).length,
    acciones: [...document.querySelectorAll(".detail-actions .btn")].map((b) => b.textContent.trim()),
    scrollW: document.documentElement.scrollWidth,
  };
})()`);
await evaluar(`document.querySelector('[data-action="close-detail"]')?.click()`);
await new Promise((r) => setTimeout(r, 500));
await evaluar(`document.querySelector('[data-action="settings"]')?.click()`);
await new Promise((r) => setTimeout(r, 700));
const ajustes = await evaluar(`(() => {
  const m = document.querySelector(".scrim-settings .modal");
  const r = m?.getBoundingClientRect();
  const panel = document.querySelector(".settings-grid")?.getBoundingClientRect();
  return {
    ancho: Math.round(r?.width ?? 0),
    alto: Math.round(r?.height ?? 0),
    desbordes: [...document.querySelectorAll(".scrim-settings *")].filter((el) => {
      const x = el.getBoundingClientRect();
      return x.width > 0 && (x.right > window.innerWidth + 1 || x.left < -1);
    }).length,
    scrollW: document.documentElement.scrollWidth,
    columnas: getComputedStyle(document.querySelector(".settings-grid")).gridTemplateColumns,
    anchoInterior: Math.round(panel?.width ?? 0),
  };
})()`);
await evaluar(`document.querySelector('[data-action="close-settings"]')?.click()`);
await enviar("Emulation.clearDeviceMetricsOverride");
console.log(JSON.stringify({ detalle, ajustes }, null, 2));
ws.close();
