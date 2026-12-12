import { defineConfig } from "vite";

// Tauri espera un puerto fijo y no debe limpiar la salida con mensajes raros.
export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: "127.0.0.1",
    watch: {
      // Los artefactos de Rust y las claves no se vigilan: bloquean el watcher.
      ignored: ["**/src-tauri/**", "**/referencia-artcraft/**", "**/fixtures/**"],
    },
  },
  envPrefix: ["VITE_", "TAURI_"],
  build: {
    target: "chrome105",
    minify: "esbuild",
    sourcemap: false,
  },
});
