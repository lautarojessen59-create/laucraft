// Bloques de HTML de la interfaz. Todo texto que viene del catálogo se escapa.

import type {
  Ajustes,
  Confirmacion,
  InfoApp,
  Instalado,
  ItemCatalogo,
  RespuestaCatalogo,
  Trabajo,
} from "./types";
import { t } from "./i18n";
import { colorCategoria, fechaCorta, nombreCategoria, tamano } from "./format";
import { icon, marcaLaucraft } from "./icons";

export function esc(s: unknown): string {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export interface EstadoVista {
  tipo: "instalado" | "actualizar" | "disponible" | "instalando" | "error";
  etiqueta: string;
  clase: string;
  primaria: string;
  deshabilitado?: boolean;
}

export function tile(item: ItemCatalogo, size: number): string {
  const color = colorCategoria(item.category);
  const inicial = esc(item.name.trim().charAt(0).toUpperCase() || "?");
  const img = item.icon
    ? `<img src="${esc(item.icon)}" alt="" loading="lazy" onerror="this.remove()">`
    : "";
  return `<div class="tile" style="--tile:${color};--tile-size:${size}px;width:${size}px;height:${size}px" aria-hidden="true"><span>${inicial}</span>${img}</div>`;
}

function chip(texto: string, clase: string): string {
  return `<span class="chip ${clase}">${esc(texto)}</span>`;
}

function badgeNuevo(id: string, clase = ""): string {
  return `<button class="badge-new ${clase}" data-action="dismiss-new" data-id="${esc(id)}" title="${esc(t("new_dismiss"))}" aria-label="${esc(t("new_dismiss"))}">${esc(t("new_badge"))} <span aria-hidden="true">×</span></button>`;
}

function barraTrabajo(job: Trabajo): string {
  const pct = Math.round(Math.max(0, Math.min(1, job.progress)) * 100);
  return `<div class="job" role="status" aria-live="polite">
    <div class="jobbar"><span style="width:${pct}%"></span></div>
    <div class="jobtext"><span>${esc(job.message)}</span><span>${pct}%</span></div>
  </div>`;
}

function versiones(item: ItemCatalogo, inst?: Instalado): string {
  if (inst && inst.version !== item.version) {
    return `<span class="v-old">${esc(inst.version)}</span><span class="v-arrow">→</span><span class="v-new">${esc(item.version)}</span>`;
  }
  return `<span class="v-current">v${esc(item.version)}</span>`;
}

function botonesItem(item: ItemCatalogo, inst: Instalado | undefined, estado: EstadoVista): string {
  const disabled = estado.deshabilitado ? " disabled" : "";
  const clasePrimaria =
    estado.tipo === "actualizar"
      ? "btn-outline btn-warn"
      : estado.tipo === "error"
        ? "btn-outline btn-danger"
        : "btn-outline";
  return `<div class="card-actions">
    <button class="btn ${clasePrimaria} btn-card-primary" data-action="primary" data-id="${esc(item.id)}"${disabled}>${esc(estado.primaria)}</button>
    ${
      inst
        ? `<button class="btn-square" data-action="folder" data-id="${esc(item.id)}" title="${esc(t("folder"))}" aria-label="${esc(t("folder"))}">${icon("folder")}</button>`
        : ""
    }
    <button class="btn-square" data-action="detail" data-id="${esc(item.id)}" title="${esc(t("details"))}" aria-label="${esc(t("details"))}">${icon("dots")}</button>
  </div>`;
}

export function tarjeta(
  item: ItemCatalogo,
  inst: Instalado | undefined,
  estado: EstadoVista,
  job?: Trabajo,
  nuevo = false,
): string {
  const accent = colorCategoria(item.category);
  const tieneJob = !!job && job.status !== "done" && job.status !== "error";
  return `<article class="card ${estado.tipo === "actualizar" ? "is-update" : ""} ${nuevo ? "is-new" : ""}" style="--item-accent:${accent}">
    <div class="card-top">
      <div class="versions">${versiones(item, inst)}</div>
      <div class="card-top-right">
        ${nuevo ? badgeNuevo(item.id) : ""}
        <span class="card-cat">${esc(nombreCategoria(item.category).toUpperCase())}</span>
      </div>
    </div>
    <div class="card-main" data-action="detail" data-id="${esc(item.id)}" tabindex="0" role="button" aria-label="${esc(t("details"))}: ${esc(item.name)}">
      <div class="card-body">
        <div class="card-head">
          ${tile(item, 56)}
          <div class="card-titles">
            <h3>${esc(item.name)}</h3>
            ${item.author ? `<span class="author">${esc(t("by_author", { author: item.author.toUpperCase() }))}</span>` : ""}
          </div>
        </div>
        <p class="card-desc">${esc(item.description)}</p>
        <div class="card-meta">
          ${chip(estado.etiqueta, estado.clase)}
          ${item.updated_at ? `<span class="meta-text">${esc(t("card_updated", { date: fechaCorta(item.updated_at) }))}</span>` : ""}
        </div>
      </div>
    </div>
    ${tieneJob ? barraTrabajo(job!) : ""}
    ${botonesItem(item, inst, estado)}
  </article>`;
}

export function filaTabla(
  item: ItemCatalogo,
  inst: Instalado | undefined,
  estado: EstadoVista,
  job?: Trabajo,
  nuevo = false,
): string {
  const accent = colorCategoria(item.category);
  const disabled = estado.deshabilitado ? " disabled" : "";
  const clasePrimaria = estado.tipo === "actualizar" ? "btn-outline btn-warn" : "btn-outline";
  const progreso =
    job && job.status !== "done"
      ? `<div class="rowjob"><span style="width:${Math.round(job.progress * 100)}%"></span></div>`
      : "";
  return `<div class="tr ${nuevo ? "is-new" : ""}" style="--item-accent:${accent}">
    <div class="td td-app td-detail" data-action="detail" data-id="${esc(item.id)}" tabindex="0" role="button" aria-label="${esc(t("details"))}: ${esc(item.name)}">
      ${tile(item, 32)}
      <div><div class="td-name">${esc(item.name)}</div><div class="td-desc">${esc(item.description)}</div></div>
    </div>
    <div class="td td-status">
      ${nuevo ? badgeNuevo(item.id, "badge-table") : ""}
      ${chip(estado.etiqueta, estado.clase)}
      ${progreso}
    </div>
    <div class="td td-version">${versiones(item, inst)}</div>
    <div class="td td-cat">${esc(nombreCategoria(item.category))}</div>
    <div class="td td-actions">
      <button class="btn ${clasePrimaria} btn-row" data-action="primary" data-id="${esc(item.id)}"${disabled}>${esc(estado.primaria)}</button>
      ${
        inst
          ? `<button class="btn-square" data-action="folder" data-id="${esc(item.id)}" title="${esc(t("folder"))}" aria-label="${esc(t("folder"))}">${icon("folder")}</button>`
          : ""
      }
    </div>
  </div>`;
}

function listaRequisitos(item: ItemCatalogo): string {
  if (!item.requirements?.length) return `<p class="muted-text">${esc(t("detail_no_requirements"))}</p>`;
  return `<ul class="req-list">${item.requirements.map((r) => `<li>${icon("check", 14)}<span>${esc(r)}</span></li>`).join("")}</ul>`;
}

export function detalle(
  item: ItemCatalogo,
  inst: Instalado | undefined,
  estado: EstadoVista,
  job?: Trabajo,
  hayAnterior = false,
  haySiguiente = false,
): string {
  const accent = colorCategoria(item.category);
  const disabled = estado.deshabilitado ? " disabled" : "";
  const clasePrimaria = estado.tipo === "actualizar" ? "btn-outline btn-warn" : "btn-outline";
  const changelog = (item.changelog || "").trim();
  const puedeVolver = !!inst?.previous_version;
  return `<div class="scrim scrim-detail">
    <section class="detail" role="dialog" aria-modal="true" aria-label="${esc(item.name)}" style="--item-accent:${accent}">
      <header class="detail-head">
        <div class="eyebrow">${esc(t("detail_eyebrow"))}</div>
        <div class="detail-nav">
          <button class="btn-square" data-action="detail-nav" data-dir="prev" title="${esc(t("detail_prev"))}" aria-label="${esc(t("detail_prev"))}"${hayAnterior ? "" : " disabled"}>${icon("left", 15)}</button>
          <button class="btn-square" data-action="detail-nav" data-dir="next" title="${esc(t("detail_next"))}" aria-label="${esc(t("detail_next"))}"${haySiguiente ? "" : " disabled"}>${icon("right", 15)}</button>
          <button class="btn-square detail-close" data-action="close-detail" title="${esc(t("close_detail"))}" aria-label="${esc(t("close_detail"))}">${icon("close")}</button>
        </div>
        <div class="detail-identity">
          ${tile(item, 88)}
          <div class="detail-titles">
            <h1>${esc(item.name)}</h1>
            <p class="detail-tagline">${esc(item.description)}</p>
            <p class="detail-meta">${esc(t("detail_version"))} ${esc(item.version)}${item.updated_at ? ` · ${esc(fechaCorta(item.updated_at))}` : ""}${
              inst && inst.version !== item.version
                ? ` · ${esc(t("detail_installed_version"))} ${esc(inst.version)}`
                : ""
            }</p>
          </div>
        </div>
        <div class="detail-actions">
          <button class="btn ${clasePrimaria} detail-primary" data-action="primary" data-id="${esc(item.id)}"${disabled}>${esc(estado.primaria)}</button>
          ${
            inst
              ? `<button class="btn-square btn-tall" data-action="folder" data-id="${esc(item.id)}" title="${esc(t("folder"))}" aria-label="${esc(t("folder"))}">${icon("folder")}</button>
                 <button class="btn-square btn-tall" data-action="open-data" data-id="${esc(item.id)}" title="${esc(t("detail_open_data"))}" aria-label="${esc(t("detail_open_data"))}">${icon("package")}</button>`
              : ""
          }
          ${
            puedeVolver
              ? `<button class="btn btn-outline btn-tall" data-action="rollback" data-id="${esc(item.id)}" title="${esc(t("detail_rollback_help", { version: inst!.previous_version! }))}">${esc(t("detail_rollback", { version: inst!.previous_version! }))}</button>`
              : ""
          }
          ${inst ? `<button class="btn btn-outline btn-danger btn-tall" data-action="uninstall" data-id="${esc(item.id)}">${esc(t("uninstall"))}</button>` : ""}
        </div>
        ${job && job.status !== "done" && job.status !== "error" ? barraTrabajo(job) : ""}
      </header>
      <div class="detail-body">
        <section class="detail-section">
          <h2 class="section-label">${esc(t("detail_changes"))}</h2>
          ${changelog ? `<pre class="changelog">${esc(changelog)}</pre>` : `<p class="muted-text">${esc(t("detail_no_changes"))}</p>`}
        </section>
        <section class="detail-section">
          <h2 class="section-label">${esc(t("detail_requirements"))}</h2>
          ${listaRequisitos(item)}
        </section>
        <section class="detail-section">
          <h2 class="section-label">${esc(t("detail_info"))}</h2>
          <div class="info-grid">
            <div><span>${esc(t("detail_category"))}</span><strong>${esc(nombreCategoria(item.category))}</strong></div>
            <div><span>${esc(t("detail_version"))}</span><strong>${esc(item.version)}</strong></div>
            <div><span>${esc(t("detail_installed_version"))}</span><strong>${esc(inst?.version ?? "—")}</strong></div>
            <div><span>${esc(t("detail_size"))}</span><strong>${esc(tamano(item.size))}</strong></div>
            <div><span>${esc(t("detail_author"))}</span><strong>${esc(item.author ?? "—")}</strong></div>
            <div><span>${esc(t("detail_updated"))}</span><strong>${esc(fechaCorta(item.updated_at))}</strong></div>
          </div>
        </section>
      </div>
    </section>
  </div>`;
}

function switchRow(clave: keyof Ajustes, titulo: string, ayuda: string, activo: boolean): string {
  return `<label class="switch-row">
    <span>
      <span class="field-label">${esc(titulo)}</span>
      <span class="help">${esc(ayuda)}</span>
    </span>
    <span class="switch">
      <input type="checkbox" data-setting="${esc(clave)}" ${activo ? "checked" : ""}>
      <span class="track"><span class="knob"></span></span>
    </span>
  </label>`;
}

export function ajustes(
  ajustes: Ajustes,
  info: InfoApp | null,
  catalogo: RespuestaCatalogo | null,
  actualizacion: { version: string } | null,
): string {
  const fuente =
    catalogo?.source === "remote"
      ? t("settings_catalog_remote")
      : catalogo?.source === "cache"
        ? t("settings_catalog_cache")
        : t("settings_catalog_mock");
  const revisado = catalogo?.checked_at ?? catalogo?.fetched_at;
  const opciones = [0, 15, 30, 60, 120]
    .map(
      (min) =>
        `<option value="${min}" ${ajustes.auto_check_minutes === min ? "selected" : ""}>${
          min === 0 ? esc(t("settings_auto_never")) : esc(t("settings_auto_every", { n: min }))
        }</option>`,
    )
    .join("");
  return `<div class="scrim scrim-settings">
    <section class="modal settings" role="dialog" aria-modal="true" aria-label="${esc(t("settings_title"))}">
      <header class="modal-head">
        <div class="settings-mark">${marcaLaucraft(40)}</div>
        <div>
          <h1>${esc(t("settings_title"))}</h1>
          <p class="eyebrow">${esc(t("settings_subtitle", { version: info?.version ?? "0.1.0" }))}</p>
        </div>
        <button class="btn-square modal-close" data-action="close-settings" aria-label="${esc(t("close"))}">${icon("close")}</button>
      </header>
      <div class="modal-body settings-grid">
        <section class="panel">
          <h2 class="section-label">${esc(t("settings_general"))}</h2>
          <div class="field-label">${esc(t("settings_install_folder"))}</div>
          <div class="path-box">${esc(info?.install_root ?? "%LOCALAPPDATA%\\Laucraft\\apps")}</div>
          <p class="help">${esc(t("settings_install_help"))}</p>
          <div class="panel-actions">
            <button class="btn btn-outline btn-small" data-action="open-apps-folder">${esc(t("settings_open_folder"))}</button>
            <button class="btn btn-outline btn-small" data-action="open-data-folder">${esc(t("settings_open_data"))}</button>
          </div>
        </section>

        <section class="panel">
          <h2 class="section-label">${esc(t("settings_updates"))}</h2>
          ${switchRow("check_updates_on_start", t("settings_check_start"), t("settings_check_start_help"), ajustes.check_updates_on_start)}
          <label class="field-inline">
            <span class="field-label">${esc(t("settings_auto_check"))}</span>
            <select data-setting="auto_check_minutes" aria-label="${esc(t("settings_auto_check"))}">${opciones}</select>
          </label>
          <p class="help">${esc(t("settings_auto_check_help"))}</p>
          ${switchRow("show_notifications", t("settings_notifications"), t("settings_notifications_help"), ajustes.show_notifications)}
          ${switchRow("check_in_background", t("settings_background"), t("settings_background_help"), ajustes.check_in_background)}
        </section>

        <section class="panel">
          <h2 class="section-label">${esc(t("settings_window"))}</h2>
          ${switchRow("close_to_tray", t("settings_tray"), t("settings_tray_help"), ajustes.close_to_tray)}
          <p class="help">${esc(t("settings_tray_note"))}</p>
        </section>

        <section class="panel">
          <h2 class="section-label">${esc(t("settings_catalog"))}</h2>
          <div class="field-label">${esc(t("settings_catalog_url"))}</div>
          <div class="path-box path-url">${esc(info?.catalog_url ?? "—")}</div>
          <div class="kv"><span>${esc(t("settings_catalog_status"))}</span><strong>${esc(fuente)}</strong></div>
          ${revisado ? `<div class="kv"><span>${esc(t("settings_last_check"))}</span><strong>${esc(fechaCorta(revisado))}</strong></div>` : ""}
          <button class="btn btn-outline btn-small" data-action="check-catalog">${esc(t("settings_check_catalog"))}</button>
        </section>

        <section class="panel">
          <h2 class="section-label">${esc(t("settings_launcher"))}</h2>
          <p class="help">${esc(t("settings_version"))}: <strong>${esc(info?.version ?? "0.1.0")}</strong></p>
          ${
            actualizacion
              ? `<p class="update-note">${esc(t("settings_update_found", { version: actualizacion.version }))}</p>
                 <button class="btn btn-accent btn-small" data-action="install-launcher">${esc(t("settings_update_button"))}</button>`
              : `<button class="btn btn-outline btn-small" data-action="check-launcher">${esc(t("settings_check_launcher"))}</button>`
          }
        </section>
      </div>
      <footer class="modal-foot">
        <span class="mono-faint">${esc(t("settings_saved_hint"))}</span>
        <button class="btn btn-solid" data-action="close-settings">${esc(t("settings_done"))}</button>
      </footer>
    </section>
  </div>`;
}

export function dialogoConfirmacion(c: Confirmacion): string {
  return `<div class="scrim scrim-confirm">
    <section class="modal confirm" role="alertdialog" aria-modal="true" aria-label="${esc(c.titulo)}">
      <header class="confirm-head">
        <span class="confirm-icon ${c.peligro ? "danger" : ""}">${icon(c.peligro ? "trash" : "alert", 18)}</span>
        <h2>${esc(c.titulo)}</h2>
      </header>
      <div class="confirm-body">
        <p>${esc(c.texto)}</p>
        ${c.detalle ? `<p class="help">${esc(c.detalle)}</p>` : ""}
      </div>
      <footer class="confirm-foot">
        <button class="btn btn-outline" data-action="confirm-cancel">${esc(t("cancel"))}</button>
        <button class="btn ${c.peligro ? "btn-danger-solid" : "btn-solid"}" data-action="confirm-ok">${esc(c.boton)}</button>
      </footer>
    </section>
  </div>`;
}
