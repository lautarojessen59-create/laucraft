// Capa única de acceso a datos.
// En la app Tauri usa los comandos de Rust; en un navegador usa la demo local.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  Ajustes,
  InfoApp,
  MapaInstalados,
  Novedades,
  RespuestaCatalogo,
  Trabajo,
} from "./types";
import * as mock from "./mock";

const enTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
export const usandoMock = import.meta.env.VITE_MOCK === "1" || !enTauri;

export async function getCatalog(forzar = false): Promise<RespuestaCatalogo> {
  if (usandoMock) return mock.getCatalog(forzar);
  return invoke<RespuestaCatalogo>("get_catalog", { force: forzar });
}

/** Copia guardada, sin tocar la red. */
export async function getCachedCatalog(): Promise<RespuestaCatalogo> {
  if (usandoMock) return mock.getCatalog(false);
  return invoke<RespuestaCatalogo>("get_cached_catalog");
}

export async function getInstalled(): Promise<MapaInstalados> {
  if (usandoMock) return mock.getInstalled();
  return invoke<MapaInstalados>("get_installed");
}

export async function installItem(
  id: string,
  confirmScripts = false,
  version?: string,
): Promise<void> {
  if (usandoMock) return mock.installItem(id, confirmScripts);
  await invoke("install_item", { id, version: version ?? null, confirmScripts });
}

export async function uninstallItem(id: string): Promise<void> {
  if (usandoMock) return mock.uninstallItem(id);
  await invoke("uninstall_item", { id });
}

export async function launchItem(id: string): Promise<void> {
  if (usandoMock) return mock.launchItem(id);
  await invoke("launch_item", { id });
}

export async function closeItem(id: string): Promise<number> {
  if (usandoMock) return 0;
  return invoke<number>("close_item", { id });
}

export async function rollbackItem(id: string): Promise<string> {
  if (usandoMock) return mock.rollbackItem(id);
  return invoke<string>("rollback_item", { id });
}

export async function openItemFolder(id: string): Promise<void> {
  if (usandoMock) return mock.openItemFolder(id);
  await invoke("open_item_folder", { id });
}

export async function openItemData(id: string): Promise<void> {
  if (usandoMock) return mock.openItemData(id);
  await invoke("open_item_data", { id });
}

export async function getSettings(): Promise<Ajustes> {
  if (usandoMock) return mock.getSettings();
  return invoke<Ajustes>("get_settings");
}

export async function saveSettings(a: Ajustes): Promise<void> {
  if (usandoMock) return mock.saveSettings(a);
  await invoke("save_settings", { settings: a });
}

export async function getAppInfo(): Promise<InfoApp> {
  if (usandoMock) return mock.getAppInfo();
  return invoke<InfoApp>("get_app_info");
}

export async function openAppsFolder(): Promise<void> {
  if (usandoMock) return;
  await invoke("open_apps_folder");
}

export async function openDataFolder(): Promise<void> {
  if (usandoMock) return;
  await invoke("open_data_folder");
}

export async function getPendingNotices(): Promise<Novedades | null> {
  if (usandoMock) return null;
  return invoke<Novedades | null>("get_pending_notices");
}

export async function notify(title: string, body: string): Promise<void> {
  if (usandoMock) return;
  await invoke("notify", { title, body });
}

export function subscribeJobs(cb: (t: Trabajo) => void): () => void {
  if (usandoMock) return mock.subscribeJobs(cb);

  let cancelado = false;
  let desuscribir: UnlistenFn | null = null;
  listen<Trabajo>("job://status", (e) => cb(e.payload)).then((fn) => {
    if (cancelado) fn();
    else desuscribir = fn;
  });
  return () => {
    cancelado = true;
    desuscribir?.();
  };
}

/** La bandeja de Windows pide buscar novedades. */
export function subscribeTrayCheck(cb: () => void): () => void {
  if (usandoMock) return () => {};

  let cancelado = false;
  let desuscribir: UnlistenFn | null = null;
  listen("tray://check", () => cb()).then((fn) => {
    if (cancelado) fn();
    else desuscribir = fn;
  });
  return () => {
    cancelado = true;
    desuscribir?.();
  };
}
