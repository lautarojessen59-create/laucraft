import es, { type Textos } from "./es";

// Punto único de traducción. Hoy solo hay español; el día que exista en.ts
// se elige el diccionario acá sin tocar las vistas.
const diccionarios: Record<string, Textos> = { es };
let actual: Textos = diccionarios.es;

export function setIdioma(codigo: string): void {
  actual = diccionarios[codigo] ?? diccionarios.es;
}

export function t(clave: keyof Textos, vars?: Record<string, string | number>): string {
  let texto: string = actual[clave] ?? String(clave);
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      texto = texto.replaceAll(`{${k}}`, String(v));
    }
  }
  return texto;
}
