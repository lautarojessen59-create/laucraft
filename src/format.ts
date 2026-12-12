import type { Categoria, ItemCatalogo, MapaInstalados } from "./types";
import { t } from "./i18n";

export function fechaCorta(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("es", { day: "2-digit", month: "short", year: "numeric" }).format(d);
}

export function tamano(n?: number | null): string {
  if (!n || n <= 0) return "—";
  if (n < 1024) return t("bytes_b", { n });
  if (n < 1024 * 1024) return t("bytes_kb", { n: (n / 1024).toFixed(1) });
  if (n < 1024 * 1024 * 1024) return t("bytes_mb", { n: (n / (1024 * 1024)).toFixed(1) });
  return t("bytes_gb", { n: (n / (1024 * 1024 * 1024)).toFixed(2) });
}

export function nombreCategoria(c: Categoria): string {
  return {
    app: t("category_app_singular"),
    mod: t("category_mod_singular"),
    herramienta: t("category_tool_singular"),
    config: t("category_config_singular"),
  }[c];
}

export function colorCategoria(c: Categoria): string {
  return {
    app: "#7FA9FF",
    mod: "#C79BFF",
    herramienta: "#FFC24B",
    config: "#5BE38A",
  }[c];
}

interface VersionPartes {
  numeros: number[];
  pre: string[];
}

function separarVersion(v: string): VersionPartes {
  const limpia = String(v ?? "").trim().replace(/^v/i, "").split("+")[0];
  const [nucleo, pre] = limpia.split("-", 2);
  return {
    numeros: nucleo.split(".").map((p) => Number.parseInt(p, 10) || 0),
    pre: pre ? pre.split(".") : [],
  };
}

function compararIdentificadorPre(a: string, b: string): number {
  const na = /^\d+$/.test(a);
  const nb = /^\d+$/.test(b);
  if (na && nb) return Number(a) - Number(b);
  if (na) return -1;
  if (nb) return 1;
  return a.localeCompare(b);
}

/**
 * Compara versiones con semver: 1.2.3, 1.2.3-beta.1, v1.2.3.
 * Devuelve -1, 0 o 1. Una versión con prerelease es menor que la estable.
 */
export function compararVersiones(a: string, b: string): number {
  const pa = separarVersion(a);
  const pb = separarVersion(b);
  const largo = Math.max(pa.numeros.length, pb.numeros.length, 3);
  for (let i = 0; i < largo; i++) {
    const na = pa.numeros[i] ?? 0;
    const nb = pb.numeros[i] ?? 0;
    if (na < nb) return -1;
    if (na > nb) return 1;
  }
  if (!pa.pre.length && !pb.pre.length) return 0;
  if (!pa.pre.length) return 1;
  if (!pb.pre.length) return -1;
  const comun = Math.min(pa.pre.length, pb.pre.length);
  for (let i = 0; i < comun; i++) {
    const orden = compararIdentificadorPre(pa.pre[i], pb.pre[i]);
    if (orden !== 0) return orden < 0 ? -1 : 1;
  }
  if (pa.pre.length === pb.pre.length) return 0;
  return pa.pre.length < pb.pre.length ? -1 : 1;
}

export function hayActualizacion(item: ItemCatalogo, instalados: MapaInstalados): boolean {
  const inst = instalados[item.id];
  return !!inst && compararVersiones(inst.version, item.version) < 0;
}

export function estaInstalado(item: ItemCatalogo, instalados: MapaInstalados): boolean {
  return !!instalados[item.id];
}
