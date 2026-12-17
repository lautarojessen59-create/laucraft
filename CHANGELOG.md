# Historial de cambios

## 0.2.3 — 17 de diciembre de 2026

- Corrige el botón «Abrir» de los proyectos que se inician con scripts `.bat`, `.cmd` o
  `.ps1` (por ejemplo OpenCode Dictado): Windows no aceptaba la ruta con prefijo `\\?\`
  que se le pasaba a `cmd.exe`, el proceso terminaba al instante y el launcher no mostraba
  nada. Ahora se lanza con la ruta normal y el script abre su ventana correctamente.

## 0.2.2 — 17 de diciembre de 2026

- Corrige las instalaciones, actualizaciones, vueltas atrás y desinstalaciones que fallaban
  con «El proceso no tiene acceso al archivo porque está siendo utilizado por otro proceso»
  (os error 32). Ahora también se detectan los procesos que tienen la carpeta del proyecto
  como directorio de trabajo (terminales, Node, Python y otras herramientas abiertas dentro),
  no solo los que ejecutan un programa desde ahí.
- Si la carpeta está en uso, el diálogo lista todos los procesos y, al confirmar, los cierra
  y espera a que Windows suelte la carpeta antes de reintentar. Desinstalar ahora usa el
  mismo diálogo de «cerrar y continuar».
- Los renombres y borrados reintentan unos segundos ante bloqueos transitorios (antivirus,
  indexador o procesos que acaban de terminar).
- La detección de procesos ya no depende de PowerShell: se hace de forma nativa, más rápido
  y sin ventanas ni políticas de scripts.
- Al desinstalar se comprueba primero si el proyecto está abierto para no dejar la
  instalación a medias.

## 0.2.1 — 16 de diciembre de 2026

- La barra lateral se puede colapsar con el botón de la esquina de la marca y volver a
  mostrar con el mismo botón. El estado queda recordado entre aperturas.
- Colapsada quedan el logo, un botón de búsqueda, los íconos de Biblioteca y Catálogo (con el
  activo resaltado), Ajustes y el punto de estado del catálogo.
- Al pasar el mouse por el punto de estado se ve el origen del catálogo.

## 0.2.0 — 16 de diciembre de 2026

- Rediseño visual completo: barra lateral de navegación, panel principal flotante y esquinas
  redondeadas (radios de 10 a 20 px) en tarjetas, botones, campos, modales y chips.
- Biblioteca, catálogo, tabla, detalle, ajustes y estados vacíos con la nueva estética; la
  lógica, las acciones y los datos no cambiaron.
- Subtítulo de cada pantalla en el encabezado y estado del catálogo en la barra lateral.

## 0.1.0 — 12 de diciembre de 2026

- Primera versión publicada del launcher.
