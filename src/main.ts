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
  Instalado,
  ItemCatalogo,
  Orden,
  Pantalla,
  RespuestaCatalogo,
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

function leerLista(clave: string): string[] {
  try {
    const raw = localStorage.getItem(clave);
    const valor = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(valor) ? valor.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function guardarLista(clave: string, valores: string[]): void {
  try {
    localStorage.setItem(clave, JSON.stringify(valores));
  } catch {
    // sin persistencia: los avisos duran lo que dura la sesión
  }
}

const CLAVE_NUEVOS = "laucraft.new.v1";
const CLAVE_CONOCIDOS = "laucraft.known.v1";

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
  ajustes: {
    check_updates_on_start: true,
    auto_check_minutes: 30,
    show_notifications: true,
    close_to_tray: false,
    check_in_background: false,
  },
  info: null,
  cargando: true,
  chequeando: false,
  error: null,
  mostrarAjustes: false,
  actualizacionLauncher: null,
  confirmacion: null,
  nuevos: leerLista(CLAVE_NUEVOS),
  actualizacionesAvisadas: [],
};

let actualizacionTauri: { version: string; downloadAndInstall: () => Promise<void> } | null = null;
let raiz: HTMLElement;
let contenido: HTMLElement;
let overlay: HTMLElement;
let toasts: HTMLElement;
let intervaloSinTareas: number | null = null;
let offlineAvisado = false;
let actualizandoTodo = false;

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
  setTimeout(() => el.remove(), tipo === "error" ? 7000 : 4500);
}

/** Abre el diálogo de confirmación y deja el foco en Cancelar. */
function pedirConfirmacion(confirmacion: Confirmacion, render: "overlays" | "todo" = "overlays"): void {
  estado.confirmacion = confirmacion;
  if (render === "todo") renderTodo();
  else renderOverlays();
  requestAnimationFrame(() => {
    overlay.querySelector<HTMLElement>('[data-action="confirm-cancel"]')?.focus();
  });
}

function marcarVisto(id: string): void {
  if (!estado.nuevos.includes(id)) return;
  estado.nuevos = estado.nuevos.filter((x) => x !== id);
  guardarLista(CLAVE_NUEVOS, estado.nuevos);
}

function itemFantasma(id: string, inst: Instalado): ItemCatalogo {
  return {
    id,
    name: id,
    description: t("orphan_description"),
    icon: null,
    category: inst.install_type === "config" ? "config" : "app",
    version: inst.version,
    download: "",
    sha256: "",
    install_type: inst.install_type,
    launch: inst.launch ?? null,
    requirements: [],
    changelog: "",
    author: null,
    size: null,
    updated_at: inst.installed_at,
  };
}

function itemPorId(id: string | null | undefined): ItemCatalogo | null {
  if (!id) return null;
  const delCatalogo = estado.catalogo?.catalog.items.find((i) => i.id === id);
  if (delCatalogo) return delCatalogo;
  const instalado = estado.instalados[id];
  return instalado ? itemFantasma(id, instalado) : null;
}

function itemsVisibles(): ItemCatalogo[] {
  const catalogo = estado.catalogo?.catalog.items ?? [];
  let lista: ItemCatalogo[];
  if (estado.pantalla === "biblioteca") {
    lista = catalogo.filter((i) => !!estado.instalados[i.id]);
    const conocidos = new Set(catalogo.map((i) => i.id));
    for (const [id, inst] of Object.entries(estado.instalados)) {
      if (!conocidos.has(id)) lista.push(itemFantasma(id, inst));
    }
  } else {
    lista = [...catalogo];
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

/** Guarda los IDs nuevos desde la última revisión y devuelve los detectados. */
function sincronizarNuevos(items: ItemCatalogo[]): string[] {
  const ids = items.map((i) => i.id);
  const conocidos = new Set(leerLista(CLAVE_CONOCIDOS));
  const hayBase = localStorage.getItem(CLAVE_CONOCIDOS) !== null;
  const detectados = hayBase ? ids.filter((id) => !conocidos.has(id)) : [];
  if (detectados.length) {
    estado.nuevos = [...new Set([...estado.nuevos, ...detectados])];
  }
  const vigentes = new Set(ids);
  estado.nuevos = estado.nuevos.filter((id) => vigentes.has(id));
  guardarLista(CLAVE_NUEVOS, estado.nuevos);
  guardarLista(CLAVE_CONOCIDOS, ids);
  return detectados;
}

function resumenNovedades(nuevos: number, actualizaciones: number): string {
  const partes: string[] = [];
  if (nuevos > 0) partes.push(t("notify_new", { n: nuevos }));
  if (actualizaciones > 0) partes.push(t("notify_updates", { n: actualizaciones }));
  return partes.join(" ");
}

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------

function railGuardado(): boolean {
  try {
    return localStorage.getItem("laucraft.rail") === "1";
  } catch {
    return false;
  }
}

function aplicarRail(rail: boolean): void {
  raiz.classList.toggle("rail", rail);
  const boton = document.getElementById("rail-toggle");
  if (!boton) return;
  const etiqueta = rail ? t("sidebar_expand") : t("sidebar_collapse");
  boton.setAttribute("aria-expanded", String(!rail));
  boton.title = etiqueta;
  boton.setAttribute("aria-label", etiqueta);
  boton.innerHTML = icon(rail ? "right" : "left", 16);
}

function alternarRail(): void {
  const rail = !raiz.classList.contains("rail");
  aplicarRail(rail);
  try {
    localStorage.setItem("laucraft.rail", rail ? "1" : "0");
  } catch {
    // sin persistencia: se mantiene durante la sesión.
  }
  if (!rail) requestAnimationFrame(() => document.getElementById("search")?.focus());
}

function crearShell(): void {
  raiz = document.getElementById("app") as HTMLElement;
  raiz.innerHTML = `<div class="window">
    <aside class="sidebar" id="sidebar" data-tauri-drag-region>
      <div class="side-head">
        <div class="brand" data-tauri-drag-region>
          <span class="brand-mark">${marcaLaucraft(34)}</span>
          <span class="brand-text">
            <span class="wordmark" data-tauri-drag-region>${t("app_name")}</span>
            <span class="brand-sub" data-tauri-drag-region>${t("app_suite")}</span>
          </span>
        </div>
        <button class="railbtn" id="rail-toggle" data-action="toggle-sidebar" title="${t("sidebar_collapse")}" aria-label="${t("sidebar_collapse")}" aria-expanded="true" aria-controls="sidebar">${icon("left", 16)}</button>
      </div>

      <div class="search">
        ${icon("search")}
        <input id="search" type="search" placeholder="${t("search_placeholder")}" aria-label="${t("search_placeholder")}" autocomplete="off" spellcheck="false" />
      </div>

      <button class="railbtn railbtn-search" data-action="expand-search" title="${t("search_placeholder")}" aria-label="${t("search_placeholder")}">${icon("search", 17)}</button>

      <nav class="nav" role="tablist" aria-orientation="vertical" aria-label="${t("app_name")}">
        <button class="navbtn" role="tab" data-action="tab" data-screen="biblioteca" aria-label="${t("tab_library")}" title="${t("tab_library")}">
          ${icon("package", 17)}
          <span>${t("tab_library")}</span>
          <span class="nav-count" data-count="biblioteca">0</span>
        </button>
        <button class="navbtn" role="tab" data-action="tab" data-screen="catalogo" aria-label="${t("tab_catalog")}" title="${t("tab_catalog")}">
          ${icon("grid", 17)}
          <span>${t("tab_catalog")}</span>
          <span class="nav-count" data-count="catalogo">0</span>
        </button>
      </nav>

      <div class="sidebar-foot">
        <button class="navbtn navbtn-quiet" data-action="settings" title="${t("settings")}" aria-label="${t("settings")}">
          ${icon("settings", 17)}
          <span>${t("settings")}</span>
        </button>
        <div class="side-meta">
          <span class="side-status"><span class="dot" id="side-dot"></span><span id="status-source"></span></span>
        </div>
      </div>
    </aside>

    <div class="main">
      <header class="titlebar" data-tauri-drag-region>
        <h1 class="page-title" id="page-title" data-tauri-drag-region>${t("tab_library")}</h1>
        <div class="titlebar-actions">
          <button class="iconbtn" data-action="refresh" title="${t("refresh")}" aria-label="${t("refresh")}">${icon("refresh")}</button>
          <div class="wincontrols">
            <button data-action="win-min" title="${t("minimize")}" aria-label="${t("minimize")}">${icon("minimize")}</button>
            <button data-action="win-max" title="${t("maximize")}" aria-label="${t("maximize")}">${icon("maximize")}</button>
            <button class="win-close" data-action="win-close" title="${t("close")}" aria-label="${t("close")}">${icon("close")}</button>
          </div>
        </div>
      </header>

      <div class="pagebar">
        <p class="page-sub" id="page-sub"></p>
        <div class="pagebar-actions">
          <button class="btn btn-warn update-all" data-action="update-all" hidden></button>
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
          <div class="viewtoggle" role="group" aria-label="${t("view_grid")} / ${t("view_list")}">
            <button data-action="view" data-view="grid" title="${t("view_grid")}" aria-label="${t("view_grid")}">${icon("grid")}</button>
            <button data-action="view" data-view="list" title="${t("view_list")}" aria-label="${t("view_list")}">${icon("list")}</button>
          </div>
        </div>
      </div>

      <main class="content" id="content"></main>

      <footer class="statusbar">
        <span id="status-updated"></span>
        <span class="status-right" id="status-version"></span>
      </footer>
    </div>
  </div>
  <div id="overlay"></div>
  <div id="toasts" aria-live="polite"></div>`;

  contenido = $("#content");
  overlay = $("#overlay");
  toasts = $("#toasts");

  aplicarRail(railGuardado());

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
        return;
      }
      if (el.id === "category") {
        estado.categoria = el.value as Categoria | "todas";
        renderContenido();
        return;
      }
      const clave = el.dataset.setting as keyof Ajustes | undefined;
      if (!clave) return;
      const anterior = { ...estado.ajustes };
      if (clave === "auto_check_minutes" && el instanceof HTMLSelectElement) {
        estado.ajustes.auto_check_minutes = Number(el.value) || 0;
      } else if (clave === "check_updates_on_start") {
        estado.ajustes.check_updates_on_start = (el as HTMLInputElement).checked;
      } else if (clave === "show_notifications") {
        estado.ajustes.show_notifications = (el as HTMLInputElement).checked;
      } else if (clave === "close_to_tray") {
        estado.ajustes.close_to_tray = (el as HTMLInputElement).checked;
      } else if (clave === "check_in_background") {
        estado.ajustes.check_in_background = (el as HTMLInputElement).checked;
      }
      void api
        .saveSettings(estado.ajustes)
        .then(() => {
          if (clave === "auto_check_minutes") programarRevision();
          toast(t("settings_saved"), "ok");
        })
        .catch((err) => {
          estado.ajustes = anterior;
          renderOverlays();
          toast(errorTexto(err), "error");
        });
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

  const titulo = document.getElementById("page-title");
  if (titulo) {
    titulo.textContent = estado.pantalla === "biblioteca" ? t("tab_library") : t("tab_catalog");
  }

  const sub = document.getElementById("page-sub");
  if (sub) {
    sub.textContent =
      estado.pantalla === "biblioteca" ? t("page_sub_library") : t("page_sub_catalog");
  }

  const punto = document.getElementById("side-dot");
  if (punto) {
    punto.className = `dot ${
      estado.chequeando
        ? "dot-busy"
        : estado.catalogo?.offline
          ? "dot-warn"
          : estado.catalogo
            ? "dot-good"
            : ""
    }`;
  }

  const btnTodo = document.querySelector(".update-all") as HTMLButtonElement | null;
  const n = actualizaciones().length;
  if (btnTodo) {
    btnTodo.hidden = n === 0;
    btnTodo.disabled = actualizandoTodo || estado.chequeando;
    btnTodo.textContent = actualizandoTodo ? t("updating_all_button") : t("update_all", { n });
  }

  const refresh = document.querySelector('[data-action="refresh"]') as HTMLButtonElement | null;
  if (refresh) {
    refresh.disabled = estado.chequeando;
    refresh.classList.toggle("is-busy", estado.chequeando);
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
  if (estado.catalogo && estado.nuevos.length) {
    html += `<div class="banner banner-accent">${icon("package", 14)}<span>${t("banner_new", { n: estado.nuevos.length })}</span><button class="btn btn-accent btn-small" data-action="tab" data-screen="catalogo">${t("banner_see")}</button></div>`;
  }
  const ups = actualizaciones();
  if (ups.length === 1) {
    const item = ups[0];
    const inst = estado.instalados[item.id];
    html += `<div class="banner banner-update">${icon("arrowup", 14)}<span>${t("banner_update_one", { name: item.name, from: inst?.version ?? "—", to: item.version })}</span><button class="btn btn-small btn-outline" data-action="detail" data-id="${item.id}">${t("banner_changes")}</button></div>`;
  } else if (ups.length > 1) {
    html += `<div class="banner banner-update">${icon("arrowup", 14)}<span>${t("banner_update_many", { n: ups.length })}</span><button class="btn btn-small btn-outline" data-action="update-all">${t("update_all", { n: ups.length })}</button></div>`;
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
  contenido.setAttribute("aria-busy", String(estado.cargando || estado.chequeando));
  let html = bannerHTML();

  if (estado.cargando) {
    html += `<div class="loading" role="status" aria-live="polite">${icon("refresh", 18)} ${t("loading")}</div>`;
    contenido.innerHTML = html;
    return;
  }

  if (estado.error && !estado.catalogo && estado.pantalla === "catalogo") {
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
      .map((i) =>
        tarjeta(
          i,
          estado.instalados[i.id],
          estadoDeItem(i),
          estado.trabajos[i.id],
          estado.nuevos.includes(i.id),
        ),
      )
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
      ${items
        .map((i) =>
          filaTabla(
            i,
            estado.instalados[i.id],
            estadoDeItem(i),
            estado.trabajos[i.id],
            estado.nuevos.includes(i.id),
          ),
        )
        .join("")}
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
    const texto = !estado.catalogo
      ? ""
      : estado.catalogo.offline
        ? t("status_bar_source_offline")
        : estado.catalogo.source === "mock"
          ? t("status_bar_source_mock")
          : estado.catalogo.source === "cache"
            ? t("status_bar_source_cache")
            : t("status_bar_source_remote");
    source.textContent = texto;
    const contenedor = source.parentElement;
    if (contenedor) {
      if (texto) contenedor.title = texto;
      else contenedor.removeAttribute("title");
    }
  }
  if (updated) {
    const fecha = estado.catalogo?.checked_at ?? estado.catalogo?.fetched_at;
    updated.textContent = estado.chequeando
      ? t("checking_catalog")
      : fecha
        ? t("status_bar_checked", { date: fechaCorta(fecha) })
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
// Revisión automática
// ---------------------------------------------------------------------------

function programarRevision(): void {
  if (intervaloSinTareas !== null) {
    clearInterval(intervaloSinTareas);
    intervaloSinTareas = null;
  }
  const minutos = estado.ajustes.auto_check_minutes;
  if (minutos > 0) {
    intervaloSinTareas = window.setInterval(
      () => void refrescarCatalogo(false),
      Math.max(1, minutos) * 60_000,
    );
  }
}

// ---------------------------------------------------------------------------
// Acciones
// ---------------------------------------------------------------------------

async function cargar(): Promise<void> {
  estado.cargando = true;
  estado.error = null;
  renderContenido();

  const [inst, aj, info] = await Promise.allSettled([
    api.getInstalled(),
    api.getSettings(),
    api.getAppInfo(),
  ]);
  if (inst.status === "fulfilled") estado.instalados = inst.value;
  if (aj.status === "fulfilled") estado.ajustes = aj.value;
  if (info.status === "fulfilled") estado.info = info.value;

  try {
    let respuesta: RespuestaCatalogo;
    if (estado.ajustes.check_updates_on_start) {
      // Consulta condicional: si el catálogo no cambió, GitHub responde 304.
      respuesta = await api.getCatalog(false);
    } else {
      try {
        respuesta = await api.getCachedCatalog();
      } catch {
        respuesta = await api.getCatalog(false);
      }
    }
    sincronizarNuevos(respuesta.catalog.items);
    estado.catalogo = respuesta;
    estado.actualizacionesAvisadas = actualizaciones().map((i) => i.id);
  } catch (e) {
    estado.error = errorTexto(e);
  }

  estado.cargando = false;
  renderTodo();
  programarRevision();

  if (estado.ajustes.check_updates_on_start) {
    setTimeout(() => void verificarLauncher(false), 1800);
  }

  try {
    const pendientes = await api.getPendingNotices();
    if (pendientes) {
      const vigentes = new Set((estado.catalogo?.catalog.items ?? []).map((i) => i.id));
      const nuevos = pendientes.nuevos.map((n) => n.id).filter((id) => vigentes.has(id));
      if (nuevos.length) {
        estado.nuevos = [...new Set([...estado.nuevos, ...nuevos])];
        guardarLista(CLAVE_NUEVOS, estado.nuevos);
        renderContenido();
      }
      const total = pendientes.nuevos.length + pendientes.actualizaciones.length;
      if (total > 0 && estado.ajustes.show_notifications) {
        toast(t("background_notice", { n: total }), "info");
        void api
          .notify(t("notify_title"), resumenNovedades(pendientes.nuevos.length, pendientes.actualizaciones.length))
          .catch(() => {});
      }
    }
  } catch {
    // La revisión en segundo plano es opcional.
  }
}

async function refrescarCatalogo(manual: boolean): Promise<void> {
  if (estado.chequeando) return;
  const previas = new Set(actualizaciones().map((i) => i.id));
  estado.chequeando = true;
  renderTodo();

  try {
    const respuesta = await api.getCatalog(manual);
    const detectados = sincronizarNuevos(respuesta.catalog.items);
    estado.catalogo = respuesta;
    estado.error = null;
    await actualizarInstalados();

    const actuales = actualizaciones();
    const nuevasActualizaciones = actuales.filter((i) => !previas.has(i.id));
    estado.actualizacionesAvisadas = actuales.map((i) => i.id);
    const hay = detectados.length > 0 || nuevasActualizaciones.length > 0;

    if (hay) {
      const texto = resumenNovedades(detectados.length, nuevasActualizaciones.length);
      toast(texto, "ok");
      if (!respuesta.offline) {
        void api.notify(t("notify_title"), texto).catch(() => {});
      }
    } else if (manual) {
      toast(
        respuesta.offline ? t("offline_banner") : t("catalog_updated"),
        respuesta.offline ? "info" : "ok",
      );
    }

    if (respuesta.offline && !offlineAvisado) {
      offlineAvisado = true;
      if (!manual) toast(t("offline_banner"), "info");
    }
    if (!respuesta.offline) offlineAvisado = false;
  } catch (e) {
    estado.error = errorTexto(e);
    if (manual) toast(t("catalog_error", { error: estado.error }), "error");
  } finally {
    estado.chequeando = false;
    renderTodo();
  }
}

async function actualizarInstalados(): Promise<void> {
  try {
    estado.instalados = await api.getInstalled();
  } catch {
    // se mantiene la última copia conocida
  }
}

async function instalar(
  item: ItemCatalogo,
  confirmScripts = false,
  silencioso = false,
): Promise<"ok" | "error" | "in-use"> {
  const yaEstaba = !!estado.instalados[item.id];
  const necesitaConfirmar = item.install_type === "script" || (item.scripts?.length ?? 0) > 0;
  if (necesitaConfirmar && !confirmScripts) {
    pedirConfirmacion({
      titulo: t("confirm_script_title"),
      texto: t("confirm_script_text", { name: item.name }),
      detalle: item.scripts?.join(", ") ?? "",
      boton: t("confirm_script_button"),
      peligro: true,
      alConfirmar: async () => {
        await instalar(item, true, silencioso);
      },
    });
    return "error";
  }

  estado.trabajos[item.id] = {
    id: item.id,
    status: "starting",
    progress: 0,
    message: t("job_starting"),
  };
  renderContenido();

  try {
    await api.installItem(item.id, confirmScripts, item.version);
    marcarVisto(item.id);
    await actualizarInstalados();
    if (!silencioso) {
      toast(yaEstaba ? t("updating_ok", { name: item.name }) : t("installing_ok", { name: item.name }), "ok");
    }
    renderTodo();
    return "ok";
  } catch (e) {
    const mensaje = errorTexto(e);
    if (mensaje.startsWith("EN_USO:")) {
      const nombres = mensaje.slice("EN_USO:".length).split(",").filter(Boolean);
      delete estado.trabajos[item.id];
      estado.confirmacion = {
        titulo: t("in_use_title", { name: item.name }),
        texto: t("in_use_text", { apps: nombres.join(", ") }),
        detalle: t("in_use_detail"),
        boton: t("in_use_button"),
        peligro: true,
        alConfirmar: async () => {
          try {
            await api.closeItem(item.id);
            await new Promise((r) => setTimeout(r, 500));
            await instalar(item, confirmScripts, silencioso);
          } catch (err) {
            toast(t("in_use_error", { error: errorTexto(err) }), "error");
            renderTodo();
          }
        },
      };
      renderTodo();
      requestAnimationFrame(() => {
        overlay.querySelector<HTMLElement>('[data-action="confirm-cancel"]')?.focus();
      });
      return "in-use";
    }

    estado.trabajos[item.id] = {
      id: item.id,
      status: "error",
      progress: 0,
      message: mensaje,
    };
    if (!silencioso) {
      toast(t("install_error", { name: item.name, error: mensaje }), "error");
    }
    renderTodo();
    return "error";
  }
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

async function abrirDatos(item: ItemCatalogo): Promise<void> {
  try {
    await api.openItemData(item.id);
    if (api.usandoMock) toast(t("detail_open_data") + " (demo)", "info");
  } catch (e) {
    toast(errorTexto(e), "error");
  }
}

async function desinstalarAhora(item: ItemCatalogo): Promise<void> {
  try {
    await api.uninstallItem(item.id);
    await actualizarInstalados();
    estado.seleccionado = null;
    toast(t("uninstalled_ok", { name: item.name }), "ok");
    renderTodo();
  } catch (e) {
    const mensaje = errorTexto(e);
    if (mensaje.startsWith("EN_USO:")) {
      const nombres = mensaje.slice("EN_USO:".length).split(",").filter(Boolean);
      estado.confirmacion = {
        titulo: t("in_use_title", { name: item.name }),
        texto: t("in_use_delete_text", { apps: nombres.join(", ") }),
        detalle: t("in_use_detail"),
        boton: t("in_use_delete_button"),
        peligro: true,
        alConfirmar: async () => {
          try {
            await api.closeItem(item.id);
            await new Promise((r) => setTimeout(r, 500));
          } catch (err) {
            toast(t("in_use_error", { error: errorTexto(err) }), "error");
            renderTodo();
            return;
          }
          await desinstalarAhora(item);
        },
      };
      renderTodo();
      requestAnimationFrame(() => {
        overlay.querySelector<HTMLElement>('[data-action="confirm-cancel"]')?.focus();
      });
      return;
    }
    toast(t("uninstall_error", { name: item.name, error: mensaje }), "error");
    renderTodo();
  }
}

function pedirDesinstalar(item: ItemCatalogo): void {
  pedirConfirmacion({
    titulo: t("confirm_uninstall_title", { name: item.name }),
    texto: t("confirm_uninstall_text"),
    detalle: t("confirm_uninstall_data"),
    boton: t("confirm_uninstall_button"),
    peligro: true,
    alConfirmar: async () => {
      await desinstalarAhora(item);
    },
  });
}

function pedirVolver(item: ItemCatalogo): void {
  const inst = estado.instalados[item.id];
  if (!inst?.previous_version) return;
  pedirConfirmacion({
    titulo: t("confirm_rollback_title", { name: item.name }),
    texto: t("confirm_rollback_text", { version: inst.previous_version }),
    boton: t("confirm_rollback_button"),
    alConfirmar: async () => {
      try {
        const version = await api.rollbackItem(item.id);
        await actualizarInstalados();
        toast(t("rollback_ok", { name: item.name, version }), "ok");
      } catch (e) {
        const mensaje = errorTexto(e);
        if (mensaje.startsWith("EN_USO:")) {
          const nombres = mensaje.slice("EN_USO:".length).split(",").filter(Boolean);
          estado.confirmacion = {
            titulo: t("in_use_title", { name: item.name }),
            texto: t("in_use_text", { apps: nombres.join(", ") }),
            detalle: t("in_use_detail"),
            boton: t("in_use_button"),
            peligro: true,
            alConfirmar: async () => {
              try {
                await api.closeItem(item.id);
                await new Promise((r) => setTimeout(r, 500));
                const version = await api.rollbackItem(item.id);
                await actualizarInstalados();
                toast(t("rollback_ok", { name: item.name, version }), "ok");
              } catch (err) {
                toast(t("in_use_error", { error: errorTexto(err) }), "error");
              }
              renderTodo();
            },
          };
          renderTodo();
          requestAnimationFrame(() => {
            overlay.querySelector<HTMLElement>('[data-action="confirm-cancel"]')?.focus();
          });
          return;
        }
        toast(t("rollback_error", { error: mensaje }), "error");
      }
      renderTodo();
    },
  });
}

function actualizarTodo(): void {
  if (actualizandoTodo) return;
  const lista = actualizaciones();
  if (!lista.length) return;
  const conScripts = lista.filter(
    (i) => i.install_type === "script" || (i.scripts?.length ?? 0) > 0,
  );
  pedirConfirmacion({
    titulo: t("confirm_update_all_title", { n: lista.length }),
    texto: t("confirm_update_all_text"),
    detalle: conScripts.length
      ? t("confirm_script_text", { name: conScripts.map((i) => i.name).join(", ") })
      : undefined,
    boton: t("confirm_update_all_button"),
    alConfirmar: async () => {
      if (actualizandoTodo) return;
      actualizandoTodo = true;
      renderBarra();
      let ok = 0;
      const fallidos: string[] = [];
      let abierto: string | null = null;
      for (const item of lista) {
        const ejecutaScripts = conScripts.some((i) => i.id === item.id);
        const resultado = await instalar(item, ejecutaScripts, true);
        if (resultado === "ok") ok += 1;
        else {
          fallidos.push(item.name);
          if (resultado === "in-use") {
            abierto = item.name;
            break;
          }
        }
        renderBarra();
      }
      actualizandoTodo = false;
      if (abierto) {
        toast(t("update_all_in_use", { ok, total: lista.length, name: abierto }), "error");
      } else if (fallidos.length) {
        toast(
          t("update_all_partial", { ok, total: lista.length, names: fallidos.join(", ") }),
          "error",
        );
      } else {
        toast(t("update_all_ok", { n: ok }), "ok");
      }
      renderTodo();
    },
  });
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

function cerrarAjustes(): void {
  estado.mostrarAjustes = false;
  renderOverlays();
  requestAnimationFrame(() => {
    document.querySelector<HTMLElement>('[data-action="settings"]')?.focus();
  });
}

function navegarDetalle(dir: "prev" | "next"): void {
  const lista = itemsVisibles();
  const actual = lista.findIndex((i) => i.id === estado.seleccionado);
  const destino = dir === "prev" ? actual - 1 : actual + 1;
  if (actual < 0 || destino < 0 || destino >= lista.length) return;
  estado.seleccionado = lista[destino].id;
  marcarVisto(lista[destino].id);
  renderContenido();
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
    cerrarAjustes();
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
    case "toggle-sidebar":
      alternarRail();
      break;
    case "expand-search":
      if (raiz.classList.contains("rail")) alternarRail();
      requestAnimationFrame(() => document.getElementById("search")?.focus());
      break;
    case "refresh":
    case "check-catalog":
      void refrescarCatalogo(true);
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
      cerrarAjustes();
      break;
    case "open-apps-folder":
      void api.openAppsFolder().catch((err) => toast(errorTexto(err), "error"));
      break;
    case "open-data-folder":
      void api.openDataFolder().catch((err) => toast(errorTexto(err), "error"));
      break;
    case "check-launcher":
      void verificarLauncher(true);
      break;
    case "install-launcher":
      void instalarLauncher();
      break;
    case "dismiss-new":
      if (id) {
        marcarVisto(id);
        renderTodo();
        requestAnimationFrame(() => {
          contenido.querySelector<HTMLElement>(`[data-action="detail"][data-id="${id}"]`)?.focus();
        });
      }
      break;
    case "detail":
      if (item) {
        estado.seleccionado = item.id;
        marcarVisto(item.id);
        renderContenido();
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
    case "open-data":
      if (item) void abrirDatos(item);
      break;
    case "rollback":
      if (item) pedirVolver(item);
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

function trampaFoco(e: KeyboardEvent): boolean {
  const dialogos = overlay?.querySelectorAll<HTMLElement>('[role="alertdialog"], [role="dialog"]');
  if (!dialogos?.length) return false;
  const activo = dialogos[dialogos.length - 1];
  const focusables = Array.from(
    activo.querySelectorAll<HTMLElement>(
      'button:not([disabled]), select:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => el.offsetParent !== null);
  if (!focusables.length) {
    e.preventDefault();
    return true;
  }
  const primero = focusables[0];
  const ultimo = focusables[focusables.length - 1];
  if (!activo.contains(document.activeElement)) {
    e.preventDefault();
    primero.focus();
    return true;
  }
  if (e.shiftKey && document.activeElement === primero) {
    e.preventDefault();
    ultimo.focus();
    return true;
  }
  if (!e.shiftKey && document.activeElement === ultimo) {
    e.preventDefault();
    primero.focus();
    return true;
  }
  return true;
}

function manejarTeclado(e: KeyboardEvent): void {
  if (e.key === "Tab" && trampaFoco(e)) return;

  if (e.key === "Escape") {
    if (estado.confirmacion) {
      estado.confirmacion = null;
      renderOverlays();
    } else if (estado.mostrarAjustes) {
      cerrarAjustes();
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

  // Las pestañas se cambian con las flechas, como un tablist real.
  const pestana = (e.target as HTMLElement)?.closest<HTMLElement>('[role="tab"]');
  if (pestana && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
    e.preventDefault();
    const nueva: Pantalla = estado.pantalla === "biblioteca" ? "catalogo" : "biblioteca";
    estado.pantalla = nueva;
    estado.seleccionado = null;
    renderTodo();
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`[role="tab"][data-screen="${nueva}"]`)?.focus();
    });
    return;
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
  // El aviso de «está abierto» lo maneja el diálogo de instalación; si además
  // se pinta como error, la tarjeta queda en ERROR detrás del diálogo.
  if (job.status === "error" && job.message.startsWith("EN_USO:")) return;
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

api.subscribeTrayCheck(() => {
  void refrescarCatalogo(true);
});

void cargar();
