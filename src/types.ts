// Tipos compartidos entre la interfaz y el backend.

export type Categoria = "app" | "mod" | "herramienta" | "config";
export type TipoInstalacion = "zip" | "script" | "config" | "installer";

export interface ItemCatalogo {
  id: string;
  name: string;
  description: string;
  icon?: string | null;
  category: Categoria;
  version: string;
  download: string;
  sha256: string;
  install_type: TipoInstalacion;
  launch?: string | null;
  requirements: string[];
  changelog: string;
  author?: string | null;
  size?: number | null;
  updated_at?: string | null;
  scripts?: string[];
}

export interface Catalogo {
  schema: number;
  updated_at: string;
  items: ItemCatalogo[];
}

export interface RespuestaCatalogo {
  catalog: Catalogo;
  source: "remote" | "cache" | "mock";
  offline: boolean;
  fetched_at?: string | null;
  /** La consulta condicional respondió 304: no hubo cambios. */
  not_modified?: boolean;
  /** Última vez que se consultó el catálogo, aunque no haya cambiado. */
  checked_at?: string | null;
}

export interface Instalado {
  version: string;
  path: string;
  installed_at: string;
  install_type: TipoInstalacion;
  launch?: string | null;
  previous_version?: string | null;
  previous_path?: string | null;
}

export type MapaInstalados = Record<string, Instalado>;

export type EstadoTrabajo =
  | "starting"
  | "downloading"
  | "verifying"
  | "extracting"
  | "installing"
  | "done"
  | "error";

export interface Trabajo {
  id: string;
  status: EstadoTrabajo;
  progress: number;
  message: string;
}

export interface Ajustes {
  check_updates_on_start: boolean;
  auto_check_minutes: number;
  show_notifications: boolean;
  close_to_tray: boolean;
  check_in_background: boolean;
}

export interface Novedad {
  id: string;
  name: string;
  from?: string | null;
  to: string;
}

export interface Novedades {
  nuevos: Novedad[];
  actualizaciones: Novedad[];
  offline: boolean;
}

export interface InfoApp {
  version: string;
  catalog_url: string;
  install_root: string;
  data_dir: string;
}

export type Vista = "grid" | "list";
export type Pantalla = "biblioteca" | "catalogo";
export type Orden = "nombre" | "recientes" | "estado";

export interface EstadoApp {
  pantalla: Pantalla;
  vista: Vista;
  busqueda: string;
  categoria: Categoria | "todas";
  orden: Orden;
  catalogo: RespuestaCatalogo | null;
  instalados: MapaInstalados;
  trabajos: Record<string, Trabajo>;
  seleccionado: string | null;
  ajustes: Ajustes;
  info: InfoApp | null;
  cargando: boolean;
  chequeando: boolean;
  error: string | null;
  mostrarAjustes: boolean;
  actualizacionLauncher: { version: string } | null;
  confirmacion: Confirmacion | null;
  /** Proyectos marcados como NUEVOS hasta abrirlos o descartarlos. */
  nuevos: string[];
  /** Proyectos con actualización en la última revisión, para no repetir avisos. */
  actualizacionesAvisadas: string[];
}

export interface Confirmacion {
  titulo: string;
  texto: string;
  detalle?: string;
  boton: string;
  peligro?: boolean;
  alConfirmar: () => void | Promise<void>;
}
