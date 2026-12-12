// Datos y acciones simuladas para la etapa 1 (y para abrir la UI en un navegador).
// La etapa 2 reemplaza esto por los comandos reales de Tauri cuando corre en la app.

import type {
  Ajustes,
  Catalogo,
  InfoApp,
  ItemCatalogo,
  MapaInstalados,
  RespuestaCatalogo,
  Trabajo,
} from "./types";

const CLAVE_INSTALADOS = "laucraft.mock.installed.v1";
const CLAVE_AJUSTES = "laucraft.mock.settings.v1";

const items: ItemCatalogo[] = [
  {
    id: "hola-mundo",
    name: "Hola Mundo",
    description: "App de prueba mínima para validar el circuito de instalación y apertura.",
    category: "app",
    version: "1.0.0",
    download: "mock://hola-mundo-1.0.0.zip",
    sha256: "0".repeat(64),
    install_type: "zip",
    launch: "HolaMundo.exe",
    requirements: ["Windows 10 u 11", "Sin permisos de administrador"],
    changelog: "- Primera versión de prueba.\n- Abre una ventana con un saludo.",
    author: "Equipo Laucraft",
    size: 4200000,
    updated_at: "2026-12-01T12:00:00Z",
  },
  {
    id: "mod-ejemplo",
    name: "Mod Ejemplo",
    description: "Mod de muestra con archivos de configuración y una guía corta.",
    category: "mod",
    version: "1.0.0",
    download: "mock://mod-ejemplo-1.0.0.zip",
    sha256: "1".repeat(64),
    install_type: "zip",
    launch: "LEEME.txt",
    requirements: ["El juego base instalado"],
    changelog: "- Agrega una configuración de ejemplo.\n- Incluye LEEME.txt con instrucciones.",
    author: "Equipo Laucraft",
    size: 850000,
    updated_at: "2026-12-03T12:00:00Z",
  },
  {
    id: "app-actualizable",
    name: "App Actualizable",
    description: "Herramienta de prueba que ya tiene una versión nueva publicada.",
    category: "herramienta",
    version: "1.1.0",
    download: "mock://app-actualizable-1.1.0.zip",
    sha256: "2".repeat(64),
    install_type: "zip",
    launch: "AppActualizable.exe",
    requirements: ["Windows 10 u 11"],
    changelog: "- Corrige el cierre inesperado.\n- Agrega un parámetro de ejemplo.",
    author: "Equipo Laucraft",
    size: 12800000,
    updated_at: "2026-12-10T12:00:00Z",
  },
  {
    id: "config-equipo",
    name: "Config Equipo",
    description: "Configuración compartida de ejemplo, sin ejecutable.",
    category: "config",
    version: "1.0.0",
    download: "mock://config-equipo-1.0.0.zip",
    sha256: "3".repeat(64),
    install_type: "config",
    launch: null,
    requirements: [],
    changelog: "- Configuración inicial del equipo.",
    author: "Equipo Laucraft",
    size: 12000,
    updated_at: "2026-11-28T12:00:00Z",
  },
];

const catalogo: Catalogo = {
  schema: 1,
  updated_at: "2026-12-11T12:00:00Z",
  items,
};

let oyentes: Array<(t: Trabajo) => void> = [];

function leerInstalados(): MapaInstalados {
  try {
    const raw = localStorage.getItem(CLAVE_INSTALADOS);
    if (raw) return JSON.parse(raw) as MapaInstalados;
  } catch {
    // Sin localStorage (por ejemplo un entorno raro): se usa la semilla.
  }
  return {
    "hola-mundo": {
      version: "1.0.0",
      path: "%LOCALAPPDATA%\\Laucraft\\apps\\hola-mundo",
      installed_at: "2026-12-05T10:00:00Z",
      install_type: "zip",
    },
    "app-actualizable": {
      version: "1.0.0",
      path: "%LOCALAPPDATA%\\Laucraft\\apps\\app-actualizable",
      installed_at: "2026-12-06T10:00:00Z",
      install_type: "zip",
    },
  };
}

let instalados = leerInstalados();

function guardarInstalados(): void {
  try {
    localStorage.setItem(CLAVE_INSTALADOS, JSON.stringify(instalados));
  } catch {
    // No es crítico para la demo.
  }
}

function emitir(t: Trabajo): void {
  for (const cb of oyentes) cb(t);
}

function dormir(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export async function getCatalog(_forzar = false): Promise<RespuestaCatalogo> {
  await dormir(180);
  return {
    catalog: catalogo,
    source: "mock",
    offline: false,
    fetched_at: catalogo.updated_at,
    not_modified: false,
    checked_at: catalogo.updated_at,
  };
}

export async function getInstalled(): Promise<MapaInstalados> {
  await dormir(30);
  return { ...instalados };
}

export async function installItem(id: string, confirmScripts = false): Promise<void> {
  const item = items.find((i) => i.id === id);
  if (!item) throw new Error(`No existe el ítem ${id}`);
  if (item.install_type === "script" && !confirmScripts) {
    throw new Error("Este ítem necesita confirmación para ejecutar scripts.");
  }

  emitir({ id, status: "starting", progress: 0, message: "Preparando…" });
  await dormir(150);
  emitir({ id, status: "downloading", progress: 0.25, message: "Descargando…" });
  await dormir(450);
  emitir({ id, status: "verifying", progress: 0.6, message: "Verificando SHA-256…" });
  await dormir(350);
  emitir({ id, status: "extracting", progress: 0.8, message: "Descomprimiendo…" });
  await dormir(300);
  emitir({ id, status: "installing", progress: 0.94, message: "Instalando…" });
  await dormir(250);

  instalados[id] = {
    version: item.version,
    path:
      item.install_type === "config"
        ? `%LOCALAPPDATA%\\Laucraft\\configs\\${id}`
        : `%LOCALAPPDATA%\\Laucraft\\apps\\${id}`,
    installed_at: new Date().toISOString(),
    install_type: item.install_type,
    launch: item.launch ?? null,
  };
  guardarInstalados();
  emitir({ id, status: "done", progress: 1, message: "Listo" });
}

export async function rollbackItem(id: string): Promise<string> {
  await dormir(150);
  const actual = instalados[id];
  if (!actual) throw new Error("El proyecto no está instalado.");
  const anterior = actual.previous_version ?? "1.0.0";
  instalados[id] = {
    ...actual,
    version: anterior,
    installed_at: new Date().toISOString(),
    previous_version: actual.version,
  };
  guardarInstalados();
  return anterior;
}

export async function uninstallItem(id: string): Promise<void> {
  await dormir(250);
  delete instalados[id];
  guardarInstalados();
}

export async function launchItem(id: string): Promise<void> {
  if (!instalados[id]) throw new Error("El proyecto no está instalado.");
  await dormir(80);
}

export async function openItemFolder(id: string): Promise<void> {
  if (!instalados[id]) throw new Error("El proyecto no está instalado.");
}

export async function openItemData(id: string): Promise<void> {
  if (!instalados[id]) throw new Error("El proyecto no está instalado.");
}

export async function getSettings(): Promise<Ajustes> {
  try {
    const raw = localStorage.getItem(CLAVE_AJUSTES);
    if (raw) return { ...ajustesPorDefecto(), ...(JSON.parse(raw) as Partial<Ajustes>) };
  } catch {
    // se usa el valor por defecto
  }
  return ajustesPorDefecto();
}

function ajustesPorDefecto(): Ajustes {
  return {
    check_updates_on_start: true,
    auto_check_minutes: 30,
    show_notifications: true,
    close_to_tray: false,
    check_in_background: false,
  };
}

export async function saveSettings(a: Ajustes): Promise<void> {
  try {
    localStorage.setItem(CLAVE_AJUSTES, JSON.stringify(a));
  } catch {
    // no crítico
  }
}

export async function getAppInfo(): Promise<InfoApp> {
  return {
    version: "0.1.0 · demo",
    catalog_url: "mock://catalog.json",
    install_root: "%LOCALAPPDATA%\\Laucraft\\apps",
    data_dir: "%LOCALAPPDATA%\\Laucraft",
  };
}

export function subscribeJobs(cb: (t: Trabajo) => void): () => void {
  oyentes.push(cb);
  return () => {
    oyentes = oyentes.filter((x) => x !== cb);
  };
}
