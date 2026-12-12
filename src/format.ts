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

function partesVersion(v: string): number[] {
  return v
    .replace(/^v/i, "")
    .split(/[.+-]/)
    .slice(0, 3)
    .map((p) => Number.parseInt(p, 10) || 0);
}

/** Compara versiones simples (1.2.3). Devuelve -1, 0 o 1. */
export function compararVersiones(a: string, b: string): number {
  const pa = partesVersion(a);
  const pb = partesVersion(b);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) < (pb[i] ?? 0)) return -1;
    if ((pa[i] ?? 0) > (pb[i] ?? 0)) return 1;
  }
  return 0;
}

export function hayActualizacion(item: ItemCatalogo, instalados: MapaInstalados): boolean {
  const inst = instalados[item.id];
  return !!inst && compararVersiones(inst.version, item.version) < 0;
}

export function estaInstalado(item: ItemCatalogo, instalados: MapaInstalados): boolean {
  return !!instalados[item.id];
}
