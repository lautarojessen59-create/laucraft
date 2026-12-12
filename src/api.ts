// Capa única de acceso a datos.
// En la app Tauri usa los comandos de Rust; en un navegador usa la demo local.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  Ajustes,
  InfoApp,
  MapaInstalados,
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

export async function getInstalled(): Promise<MapaInstalados> {
  if (usandoMock) return mock.getInstalled();
  return invoke<MapaInstalados>("get_installed");
}

export async function installItem(id: string, confirmScripts = false): Promise<void> {
  if (usandoMock) return mock.installItem(id, confirmScripts);
  await invoke("install_item", { id, confirmScripts });
}

export async function uninstallItem(id: string): Promise<void> {
  if (usandoMock) return mock.uninstallItem(id);
  await invoke("uninstall_item", { id });
}

export async function launchItem(id: string): Promise<void> {
  if (usandoMock) return mock.launchItem(id);
  await invoke("launch_item", { id });
}

export async function openItemFolder(id: string): Promise<void> {
  if (usandoMock) return mock.openItemFolder(id);
  await invoke("open_item_folder", { id });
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
