import "@fontsource/manrope/400.css";
import "@fontsource/manrope/500.css";
import "@fontsource/manrope/600.css";
import "@fontsource/manrope/700.css";
import "@fontsource/manrope/800.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "./styles.css";

import { getCurrentWindow } from "@tauri-apps/api/window";
import * as api from "./api";
import { t } from "./i18n";
import { icon, marcaLaucraft } from "./icons";
import {
  ajustes as htmlAjustes,
  detalle as htmlDetalle,
  dialogoConfirmacion,
  filaTabla,
  tarjeta,
  type EstadoVista,
} from "./components";
import {
  colorCategoria,
  compararVersiones,
  fechaCorta,
  hayActualizacion,
} from "./format";
import type {
  Ajustes,
  Categoria,
  Confirmacion,
  EstadoApp,
  ItemCatalogo,
  Orden,
  Pantalla,
  Vista,
} from "./types";

// ---------------------------------------------------------------------------
// Estado
// ---------------------------------------------------------------------------

function leerVista(): Vista {
  try {
    return localStorage.getItem("laucraft.view") === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

const estado: EstadoApp = {
  pantalla: "biblioteca",
  vista: leerVista(),
  busqueda: "",
  categoria: "todas",
  orden: "nombre",
  catalogo: null,
  instalados: {},
  trabajos: {},
  seleccionado: null,
  ajustes: { check_updates_on_start: true },
  info: null,
  cargando: true,
  error: null,
  mostrarAjustes: false,
  actualizacionLauncher: null,
  confirmacion: null,
};

let actualizacionTauri: { version: string; downloadAndInstall: () => Promise<void> } | null = null;
let raiz: HTMLElement;
let contenido: HTMLElement;
let overlay: HTMLElement;
let toasts: HTMLElement;

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

function $(sel: string): HTMLElement {
  return document.querySelector(sel) as HTMLElement;
}

function errorTexto(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  return JSON.stringify(e);
}

function toast(mensaje: string, tipo: "info" | "ok" | "error" = "info"): void {
  const el = document.createElement("div");
  el.className = `toast toast-${tipo}`;
  el.textContent = mensaje;
  toasts.appendChild(el);
  while (toasts.children.length > 4) toasts.firstElementChild?.remove();
  setTimeout(() => el.remove(), 4500);
}

function itemPorId(id: string | null | undefined): ItemCatalogo | null {
  if (!id) return null;
  return estado.catalogo?.catalog.items.find((i) => i.id === id) ?? null;
}

function itemsVisibles(): ItemCatalogo[] {
  let lista = estado.catalogo?.catalog.items ?? [];
  if (estado.pantalla === "biblioteca") {
    lista = lista.filter((i) => !!estado.instalados[i.id]);
  }
  const q = estado.busqueda.trim().toLowerCase();
  if (q) {
    lista = lista.filter(
      (i) =>
        i.name.toLowerCase().includes(q) ||
        i.description.toLowerCase().includes(q) ||
        i.id.toLowerCase().includes(q),
    );
  }
  if (estado.categoria !== "todas") {
    lista = lista.filter((i) => i.category === estado.categoria);
  }

  const copia = [...lista];
  if (estado.orden === "nombre") {
    copia.sort((a, b) => a.name.localeCompare(b.name, "es"));
  } else if (estado.orden === "recientes") {
    copia.sort((a, b) => String(b.updated_at ?? "").localeCompare(String(a.updated_at ?? "")));
  } else {
    const rango = (i: ItemCatalogo): number => {
      if (hayActualizacion(i, estado.instalados)) return 0;
      if (estado.instalados[i.id]) return 1;
      return 2;
    };
    copia.sort((a, b) => rango(a) - rango(b) || a.name.localeCompare(b.name, "es"));
  }
  return copia;
}

function estadoDeItem(item: ItemCatalogo): EstadoVista {
  const job = estado.trabajos[item.id];
  if (job) {
    if (job.status === "error") {
      return { tipo: "error", etiqueta: t("status_error"), clase: "chip-bad", primaria: t("retry") };
    }
    if (job.status !== "done") {
      return {
        tipo: "instalando",
        etiqueta: t("status_installing"),
        clase: "chip-info",
        primaria: t("installing"),
        deshabilitado: true,
      };
    }
  }
  const inst = estado.instalados[item.id];
  if (inst && hayActualizacion(item, estado.instalados)) {
    return {
      tipo: "actualizar",
      etiqueta: t("status_update"),
      clase: "chip-warn",
      primaria: t("update"),
    };
  }
  if (inst) {
    return {
      tipo: "instalado",
      etiqueta: t("status_installed"),
      clase: "chip-good",
      primaria: item.launch ? t("open") : t("open_folder_short"),
    };
  }
  return {
    tipo: "disponible",
    etiqueta: t("status_available"),
    clase: "chip-info",
    primaria: t("install"),
  };
}

function actualizaciones(): ItemCatalogo[] {
  return (estado.catalogo?.catalog.items ?? []).filter((i) => hayActualizacion(i, estado.instalados));
}

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------

function crearShell(): void {
  raiz = document.getElementById("app") as HTMLElement;
  raiz.innerHTML = `<div class="window">
    <header class="topbar" data-tauri-drag-region>
      <div class="brand" data-tauri-drag-region>
        ${marcaLaucraft(26)}
        <span class="wordmark" data-tauri-drag-region>LAUCRAFT</span>
      </div>
      <span class="top-divider"></span>
      <span class="suite" data-tauri-drag-region>${t("app_suite")}</span>
      <div class="top-actions">
        <button class="iconbtn" data-action="refresh" title="${t("refresh")}" aria-label="${t("refresh")}">${icon("refresh")}</button>
        <button class="iconbtn" data-action="settings" title="${t("settings")}" aria-label="${t("settings")}">${icon("settings")}</button>
        <div class="wincontrols">
          <button data-action="win-min" title="${t("minimize")}" aria-label="${t("minimize")}">${icon("minimize")}</button>
          <button data-action="win-max" title="${t("maximize")}" aria-label="${t("maximize")}">${icon("maximize")}</button>
          <button class="win-close" data-action="win-close" title="${t("close")}" aria-label="${t("close")}">${icon("close")}</button>
        </div>
      </div>
    </header>

    <div class="toolbar">
      <div class="tabs" role="tablist">
        <button class="tab" role="tab" data-action="tab" data-screen="biblioteca">${t("tab_library")} <span class="tabcount" data-count="biblioteca">0</span></button>
        <button class="tab" role="tab" data-action="tab" data-screen="catalogo">${t("tab_catalog")} <span class="tabcount" data-count="catalogo">0</span></button>
      </div>
      <div class="toolbar-right">
        <button class="btn btn-outline update-all" data-action="update-all" hidden></button>
        <label class="control">
          <span>${t("sort_label")}</span>
          <select id="sort" aria-label="${t("sort_label")}">
            <option value="nombre">${t("sort_name")}</option>
            <option value="recientes">${t("sort_recent")}</option>
            <option value="estado">${t("sort_state")}</option>
          </select>
        </label>
        <label class="control">
          <span>${t("category_label")}</span>
          <select id="category" aria-label="${t("category_label")}">
            <option value="todas">${t("category_all")}</option>
            <option value="app">${t("category_app")}</option>
            <option value="mod">${t("category_mod")}</option>
            <option value="herramienta">${t("category_tool")}</option>
            <option value="config">${t("category_config")}</option>
          </select>
        </label>
        <div class="search">
          ${icon("search")}
          <input id="search" type="search" placeholder="${t("search_placeholder")}" autocomplete="off" spellcheck="false" />
        </div>
        <div class="viewtoggle" role="group">
          <button data-action="view" data-view="grid" title="${t("view_grid")}" aria-label="${t("view_grid")}">${icon("grid")}</button>
          <button data-action="view" data-view="list" title="${t("view_list")}" aria-label="${t("view_list")}">${icon("list")}</button>
        </div>
      </div>
    </div>

    <main class="content" id="content"></main>

    <footer class="statusbar">
      <span id="status-source"></span>
      <span class="status-sep">·</span>
      <span id="status-updated"></span>
      <span class="status-right" id="status-version"></span>
    </footer>
  </div>
  <div id="overlay"></div>
  <div id="toasts" aria-live="polite"></div>`;

  contenido = $("#content");
  overlay = $("#overlay");
  toasts = $("#toasts");

  $("#search").addEventListener("input", (e) => {
    estado.busqueda = (e.target as HTMLInputElement).value;
    renderContenido();
  });

  document.addEventListener(
    "change",
    (e) => {
      const el = e.target as HTMLInputElement | HTMLSelectElement;
      if (el.id === "sort") {
        estado.orden = el.value as Orden;
        renderContenido();
      } else if (el.id === "category") {
        estado.categoria = el.value as Categoria | "todas";
        renderContenido();
      } else if (el.dataset.setting === "check_updates_on_start") {
        estado.ajustes.check_updates_on_start = (el as HTMLInputElement).checked;
        void api.saveSettings(estado.ajustes).catch((err) => toast(errorTexto(err), "error"));
      }
    },
    true,
  );
}

// ---------------------------------------------------------------------------
// Render
// ---------------------------------------------------------------------------

function renderBarra(): void {
  const tabB = document.querySelector('[data-screen="biblioteca"]');
  const tabC = document.querySelector('[data-screen="catalogo"]');
  tabB?.classList.toggle("active", estado.pantalla === "biblioteca");
  tabC?.classList.toggle("active", estado.pantalla === "catalogo");
  tabB?.setAttribute("aria-selected", String(estado.pantalla === "biblioteca"));
  tabC?.setAttribute("aria-selected", String(estado.pantalla === "catalogo"));

  const countB = document.querySelector('[data-count="biblioteca"]');
  const countC = document.querySelector('[data-count="catalogo"]');
  if (countB) countB.textContent = String(Object.keys(estado.instalados).length);
  if (countC) countC.textContent = String(estado.catalogo?.catalog.items.length ?? 0);

  const btnTodo = document.querySelector(".update-all") as HTMLButtonElement | null;
  const n = actualizaciones().length;
  if (btnTodo) {
    btnTodo.hidden = n === 0;
    btnTodo.textContent = t("update_all", { n });
  }

  const sort = document.getElementById("sort") as HTMLSelectElement | null;
  if (sort && sort.value !== estado.orden) sort.value = estado.orden;
  const cat = document.getElementById("category") as HTMLSelectElement | null;
  if (cat && cat.value !== estado.categoria) cat.value = estado.categoria;

  document.querySelectorAll<HTMLElement>('[data-action="view"]').forEach((b) => {
    b.classList.toggle("active", b.dataset.view === estado.vista);
  });
}

function bannerHTML(): string {
  let html = "";
  if (estado.catalogo?.offline) {
    html += `<div class="banner banner-warn">${icon("alert", 14)}<span>${t("offline_banner")}</span></div>`;
  }
  if (estado.actualizacionLauncher) {
    html += `<div class="banner banner-accent">${icon("arrowup", 14)}<span>${t("launcher_update", { version: estado.actualizacionLauncher.version })}</span><button class="btn btn-accent btn-small" data-action="install-launcher">${t("launcher_update_action")}</button></div>`;
  }
  return html;
}

function vacio(titulo: string, texto: string, extra = ""): string {
  return `<div class="empty">
    <span class="empty-icon">${icon("package", 26)}</span>
    <h2>${titulo}</h2>
    <p>${texto}</p>
    ${extra}
  </div>`;
}

function renderContenido(): void {
  if (!contenido) return;
  const scroll = contenido.scrollTop;
  let html = bannerHTML();

  if (estado.cargando) {
    html += `<div class="loading">${icon("refresh", 18)} ${t("loading")}</div>`;
    contenido.innerHTML = html;
    return;
  }

  if (estado.error && !estado.catalogo) {
    html += `<div class="errorbox">
      <span class="empty-icon">${icon("alert", 24)}</span>
      <h2>${t("empty_catalog_offline_title")}</h2>
      <p>${t("empty_catalog_offline_text")}</p>
      <p class="mono-faint">${errorTexto(estado.error)}</p>
      <button class="btn btn-outline" data-action="retry-catalog">${t("retry_catalog")}</button>
    </div>`;
    contenido.innerHTML = html;
    return;
  }

  const items = itemsVisibles();
  if (!items.length) {
    const esBiblioteca = estado.pantalla === "biblioteca";
    const hayFiltro = estado.busqueda.trim() !== "" || estado.categoria !== "todas";
    if (esBiblioteca && !hayFiltro) {
      html += vacio(t("empty_library_title"), t("empty_library_text"), `<button class="btn btn-outline" data-action="tab" data-screen="catalogo">${t("tab_catalog")}</button>`);
    } else {
      html += vacio(t("empty_catalog_title"), t("empty_catalog_text"));
    }
    contenido.innerHTML = html;
    return;
  }

  if (estado.vista === "grid") {
    html += `<div class="grid">${items
      .map((i) => tarjeta(i, estado.instalados[i.id], estadoDeItem(i), estado.trabajos[i.id]))
      .join("")}</div>`;
  } else {
    html += `<div class="table">
      <div class="thead">
        <span>${t("table_project")}</span>
        <span>${t("sort_state")}</span>
        <span class="th-ver">${t("detail_version")}</span>
        <span class="th-cat">${t("category_label")}</span>
        <span class="th-actions"></span>
      </div>
      ${items.map((i) => filaTabla(i, estado.instalados[i.id], estadoDeItem(i), estado.trabajos[i.id])).join("")}
    </div>`;
  }

  contenido.innerHTML = html;
  contenido.scrollTop = scroll;
}

function renderOverlays(): void {
  if (!overlay) return;
  let html = "";
  const item = itemPorId(estado.seleccionado);
  if (item) {
    const lista = itemsVisibles();
    const indice = lista.findIndex((i) => i.id === item.id);
    html += htmlDetalle(
      item,
      estado.instalados[item.id],
      estadoDeItem(item),
      estado.trabajos[item.id],
      indice > 0,
      indice >= 0 && indice < lista.length - 1,
    );
  }
  if (estado.mostrarAjustes) {
    html += htmlAjustes(estado.ajustes, estado.info, estado.catalogo, estado.actualizacionLauncher);
  }
  if (estado.confirmacion) {
    html += dialogoConfirmacion(estado.confirmacion);
  }
  overlay.innerHTML = html;
}

function renderStatus(): void {
  const source = document.getElementById("status-source");
  const updated = document.getElementById("status-updated");
  const version = document.getElementById("status-version");
  if (source) {
    source.textContent =
      estado.catalogo?.source === "remote"
        ? t("status_bar_source_remote")
        : estado.catalogo?.source === "cache"
          ? t("status_bar_source_cache")
          : t("status_bar_source_mock");
  }
  if (updated) {
    updated.textContent = estado.catalogo?.fetched_at
      ? t("status_bar_checked", { date: fechaCorta(estado.catalogo.fetched_at) })
      : "";
  }
  if (version) version.textContent = t("status_bar_version", { version: estado.info?.version ?? "0.1.0" });
}

function renderTodo(): void {
  renderBarra();
  renderContenido();
  renderOverlays();
  renderStatus();
}

// ---------------------------------------------------------------------------
// Acciones
// ---------------------------------------------------------------------------

async function cargar(): Promise<void> {
  estado.cargando = true;
  estado.error = null;
  renderContenido();

  const [cat, inst, aj, info] = await Promise.allSettled([
    api.getCatalog(true),
    api.getInstalled(),
    api.getSettings(),
    api.getAppInfo(),
  ]);

  if (cat.status === "fulfilled") estado.catalogo = cat.value;
  else estado.error = errorTexto(cat.reason);
  if (inst.status === "fulfilled") estado.instalados = inst.value;
  if (aj.status === "fulfilled") estado.ajustes = aj.value;
  if (info.status === "fulfilled") estado.info = info.value;

  estado.cargando = false;
  renderTodo();

  if (estado.ajustes.check_updates_on_start) {
    setTimeout(() => void verificarLauncher(false), 1800);
  }
}

async function refrescarCatalogo(): Promise<void> {
  try {
    const respuesta = await api.getCatalog(true);
    estado.catalogo = respuesta;
    estado.error = null;
    toast(respuesta.offline ? t("offline_banner") : t("catalog_updated"), respuesta.offline ? "info" : "ok");
  } catch (e) {
    estado.error = errorTexto(e);
    toast(t("catalog_error", { error: estado.error }), "error");
  }
  renderTodo();
}

async function actualizarInstalados(): Promise<void> {
  try {
    estado.instalados = await api.getInstalled();
  } catch {
    // se mantiene la última copia conocida
  }
}

async function instalar(item: ItemCatalogo, confirmScripts = false, silencioso = false): Promise<void> {
  const yaEstaba = !!estado.instalados[item.id];
  const necesitaConfirmar = item.install_type === "script" || (item.scripts?.length ?? 0) > 0;
  if (necesitaConfirmar && !confirmScripts) {
    estado.confirmacion = {
      titulo: t("confirm_script_title"),
      texto: t("confirm_script_text", { name: item.name }),
      detalle: item.scripts?.join(", ") ?? "",
      boton: t("confirm_script_button"),
      peligro: true,
      alConfirmar: () => instalar(item, true, silencioso),
    };
    renderOverlays();
    return;
  }

  estado.trabajos[item.id] = {
    id: item.id,
    status: "starting",
    progress: 0,
    message: t("job_starting"),
  };
  renderContenido();

  try {
    await api.installItem(item.id, confirmScripts);
    await actualizarInstalados();
    if (!silencioso) {
      toast(yaEstaba ? t("updating_ok", { name: item.name }) : t("installing_ok", { name: item.name }), "ok");
    }
  } catch (e) {
    estado.trabajos[item.id] = {
      id: item.id,
      status: "error",
      progress: 0,
      message: errorTexto(e),
    };
    toast(t("install_error", { name: item.name, error: errorTexto(e) }), "error");
  }
  renderTodo();
}

async function abrir(item: ItemCatalogo): Promise<void> {
  try {
    await api.launchItem(item.id);
  } catch (e) {
    toast(t("launch_error", { name: item.name, error: errorTexto(e) }), "error");
  }
}

async function abrirCarpeta(item: ItemCatalogo): Promise<void> {
  try {
    await api.openItemFolder(item.id);
    if (api.usandoMock) toast(t("folder") + " (demo)", "info");
  } catch (e) {
    toast(errorTexto(e), "error");
  }
}

function pedirDesinstalar(item: ItemCatalogo): void {
  estado.confirmacion = {
    titulo: t("confirm_uninstall_title", { name: item.name }),
    texto: t("confirm_uninstall_text"),
    boton: t("confirm_uninstall_button"),
    peligro: true,
    alConfirmar: async () => {
      try {
        await api.uninstallItem(item.id);
        await actualizarInstalados();
        estado.seleccionado = null;
        toast(t("uninstalled_ok", { name: item.name }), "ok");
      } catch (e) {
        toast(t("uninstall_error", { name: item.name, error: errorTexto(e) }), "error");
      }
      renderTodo();
    },
  };
  renderOverlays();
}

function actualizarTodo(): void {
  const lista = actualizaciones();
  if (!lista.length) return;
  const conScripts = lista.filter(
    (i) => i.install_type === "script" || (i.scripts?.length ?? 0) > 0,
  );
  estado.confirmacion = {
    titulo: t("confirm_update_all_title", { n: lista.length }),
    texto: t("confirm_update_all_text"),
    detalle: conScripts.length
      ? t("confirm_script_text", { name: conScripts.map((i) => i.name).join(", ") })
      : undefined,
    boton: t("confirm_update_all_button"),
    alConfirmar: async () => {
      for (const item of lista) {
        const ejecutaScripts = conScripts.some((i) => i.id === item.id);
        await instalar(item, ejecutaScripts, true);
      }
      toast(t("catalog_updated"), "ok");
    },
  };
  renderOverlays();
}

async function accionVentana(accion: "min" | "max" | "close"): Promise<void> {
  try {
    const w = getCurrentWindow();
    if (accion === "min") await w.minimize();
    else if (accion === "max") await w.toggleMaximize();
    else await w.close();
  } catch {
    // En el navegador de demo no hay ventana nativa.
  }
}

async function verificarLauncher(manual: boolean): Promise<void> {
  if (api.usandoMock) {
    if (manual) toast(t("launcher_only_app"), "info");
    return;
  }
  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const upd = await check();
    if (upd) {
      actualizacionTauri = upd as unknown as typeof actualizacionTauri;
      estado.actualizacionLauncher = { version: upd.version };
    } else {
      actualizacionTauri = null;
      estado.actualizacionLauncher = null;
      if (manual) toast(t("settings_no_update"), "ok");
    }
    renderTodo();
  } catch (e) {
    if (manual) toast(t("launcher_check_error", { error: errorTexto(e) }), "error");
  }
}

async function instalarLauncher(): Promise<void> {
  if (api.usandoMock || !actualizacionTauri) {
    toast(t("launcher_only_app"), "info");
    return;
  }
  try {
    toast(t("launcher_updating"), "info");
    await actualizacionTauri.downloadAndInstall();
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
  } catch (e) {
    toast(t("launcher_install_error", { error: errorTexto(e) }), "error");
  }
}

// ---------------------------------------------------------------------------
// Eventos
// ---------------------------------------------------------------------------

function cerrarDetalle(): void {
  const id = estado.seleccionado;
  estado.seleccionado = null;
  renderOverlays();
  if (!id) return;
  requestAnimationFrame(() => {
    contenido
      .querySelector<HTMLElement>(`[data-action="detail"][data-id="${id}"]`)
      ?.focus();
  });
}

function navegarDetalle(dir: "prev" | "next"): void {
  const lista = itemsVisibles();
  const actual = lista.findIndex((i) => i.id === estado.seleccionado);
  const destino = dir === "prev" ? actual - 1 : actual + 1;
  if (actual < 0 || destino < 0 || destino >= lista.length) return;
  estado.seleccionado = lista[destino].id;
  renderOverlays();
  requestAnimationFrame(() => overlay.querySelector<HTMLElement>(".detail-close")?.focus());
}

function manejarClick(e: MouseEvent): void {
  const target = e.target as HTMLElement;

  // Clic en el fondo de un overlay: se cierra ese overlay.
  if (target.classList.contains("scrim-detail")) {
    cerrarDetalle();
    return;
  }
  if (target.classList.contains("scrim-settings")) {
    estado.mostrarAjustes = false;
    renderOverlays();
    return;
  }
  if (target.classList.contains("scrim-confirm")) {
    estado.confirmacion = null;
    renderOverlays();
    return;
  }

  const el = target.closest<HTMLElement>("[data-action]");
  if (!el) return;
  const accion = el.dataset.action;
  const id = el.dataset.id;
  const item = itemPorId(id);

  switch (accion) {
    case "tab": {
      const nueva = (el.dataset.screen as Pantalla) ?? "biblioteca";
      if (nueva !== estado.pantalla) {
        estado.pantalla = nueva;
        estado.seleccionado = null;
        if (contenido) contenido.scrollTop = 0;
      }
      renderTodo();
      break;
    }
    case "view": {
      estado.vista = (el.dataset.view as Vista) ?? "grid";
      try {
        localStorage.setItem("laucraft.view", estado.vista);
      } catch {
        // sin persistencia
      }
      renderBarra();
      renderContenido();
      break;
    }
    case "refresh":
      void refrescarCatalogo();
      break;
    case "retry-catalog":
      void cargar();
      break;
    case "settings":
      estado.mostrarAjustes = true;
      renderOverlays();
      requestAnimationFrame(() => overlay.querySelector<HTMLElement>(".modal-close")?.focus());
      break;
    case "close-settings":
      estado.mostrarAjustes = false;
      renderOverlays();
      break;
    case "open-apps-folder":
      void api.openAppsFolder().catch((err) => toast(errorTexto(err), "error"));
      break;
    case "check-launcher":
      void verificarLauncher(true);
      break;
    case "install-launcher":
      void instalarLauncher();
      break;
    case "detail":
      if (item) {
        estado.seleccionado = item.id;
        renderOverlays();
        requestAnimationFrame(() => overlay.querySelector<HTMLElement>(".detail-close")?.focus());
      }
      break;
    case "detail-nav":
      navegarDetalle(el.dataset.dir === "prev" ? "prev" : "next");
      break;
    case "close-detail":
      cerrarDetalle();
      break;
    case "primary": {
      if (!item) break;
      const est = estadoDeItem(item);
      if (est.tipo === "instalado") {
        if (item.launch) void abrir(item);
        else void abrirCarpeta(item);
      } else if (est.tipo !== "instalando") void instalar(item);
      break;
    }
    case "folder":
      if (item) void abrirCarpeta(item);
      break;
    case "uninstall":
      if (item) pedirDesinstalar(item);
      break;
    case "update-all":
      actualizarTodo();
      break;
    case "confirm-cancel":
      estado.confirmacion = null;
      renderOverlays();
      break;
    case "confirm-ok": {
      const fn = estado.confirmacion?.alConfirmar;
      estado.confirmacion = null;
      renderOverlays();
      if (fn) void Promise.resolve(fn()).catch((err) => toast(errorTexto(err), "error"));
      break;
    }
    case "win-min":
      void accionVentana("min");
      break;
    case "win-max":
      void accionVentana("max");
      break;
    case "win-close":
      void accionVentana("close");
      break;
  }
}

function manejarTeclado(e: KeyboardEvent): void {
  if (e.key === "Escape") {
    if (estado.confirmacion) {
      estado.confirmacion = null;
      renderOverlays();
    } else if (estado.mostrarAjustes) {
      estado.mostrarAjustes = false;
      renderOverlays();
    } else if (estado.seleccionado) {
      cerrarDetalle();
    }
    return;
  }

  if (estado.seleccionado && !estado.mostrarAjustes && !estado.confirmacion) {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      navegarDetalle("prev");
      return;
    }
    if (e.key === "ArrowRight") {
      e.preventDefault();
      navegarDetalle("next");
      return;
    }
  }

  // Enter o espacio sobre una tarjeta abre el detalle.
  if ((e.key === "Enter" || e.key === " ") && (e.target as HTMLElement)?.getAttribute("role") === "button") {
    e.preventDefault();
    (e.target as HTMLElement).click();
  }
}

// ---------------------------------------------------------------------------
// Arranque
// ---------------------------------------------------------------------------

crearShell();
document.addEventListener("click", manejarClick);
document.addEventListener("keydown", manejarTeclado);

api.subscribeJobs((job) => {
  estado.trabajos[job.id] = job;
  if (job.status === "done") {
    void actualizarInstalados().then(() => renderTodo());
    setTimeout(() => {
      if (estado.trabajos[job.id]?.status === "done") {
        delete estado.trabajos[job.id];
        renderContenido();
      }
    }, 2200);
  }
  renderContenido();
});

void cargar();
