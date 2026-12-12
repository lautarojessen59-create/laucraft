// Descarga, verificación, extracción e instalación de paquetes.

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use tauri_plugin_opener::OpenerExt;
use tokio::io::AsyncWriteExt;

use crate::catalog::{self, ItemCatalogo};
use crate::paths;

const MAX_ENTRADAS: usize = 50_000;
const MAX_DESCOMPRIMIDO: u64 = 20 * 1024 * 1024 * 1024;
const TIMEOUT_SCRIPT: Duration = Duration::from_secs(300);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Instalado {
    pub version: String,
    pub path: String,
    pub installed_at: String,
    pub install_type: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub launch: Option<String>,
    /// Versión conservada en `previous/<id>` para poder volver atrás.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_path: Option<String>,
}

pub type MapaInstalados = BTreeMap<String, Instalado>;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Proceso {
    pub pid: u32,
    pub name: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
struct Trabajo {
    id: String,
    status: String,
    progress: f64,
    message: String,
}

fn emitir(app: &AppHandle, id: &str, status: &str, progress: f64, mensaje: impl Into<String>) {
    let trabajo = Trabajo {
        id: id.to_string(),
        status: status.to_string(),
        progress: progress.clamp(0.0, 1.0),
        message: mensaje.into(),
    };
    let _ = app.emit("job://status", trabajo);
}

pub fn leer_instalados() -> Result<MapaInstalados, String> {
    let ruta = paths::installed_file();
    if !ruta.exists() {
        return Ok(MapaInstalados::new());
    }
    let texto = std::fs::read_to_string(&ruta)
        .map_err(|e| format!("No se pudo leer {}: {e}", ruta.display()))?;
    serde_json::from_str(&texto).map_err(|e| format!("El registro de instalados está dañado: {e}"))
}

pub fn guardar_instalados(mapa: &MapaInstalados) -> Result<(), String> {
    paths::ensure_dirs()?;
    let texto = serde_json::to_vec_pretty(mapa)
        .map_err(|e| format!("No se pudo serializar el registro de instalados: {e}"))?;
    paths::write_atomic(&paths::installed_file(), &texto)
}

/// Lee el registro y descarta entradas cuya carpeta ya no existe.
pub fn leer_instalados_limpio() -> Result<MapaInstalados, String> {
    let mut mapa = leer_instalados()?;
    let antes = mapa.len();
    mapa.retain(|_, valor| Path::new(&valor.path).exists());
    if mapa.len() != antes {
        let _ = guardar_instalados(&mapa);
    }
    Ok(mapa)
}

pub async fn instalar(
    app: &AppHandle,
    cliente: &reqwest::Client,
    id: &str,
    version: Option<&str>,
    confirmar_scripts: bool,
) -> Result<(), String> {
    emitir(app, id, "starting", 0.02, "Preparando…");
    let resultado = instalar_pasos(app, cliente, id, version, confirmar_scripts).await;
    limpiar_descargas(id);
    match &resultado {
        Ok(()) => emitir(app, id, "done", 1.0, "Listo"),
        Err(e) => emitir(app, id, "error", 0.0, e.clone()),
    }
    resultado
}

async fn instalar_pasos(
    app: &AppHandle,
    cliente: &reqwest::Client,
    id: &str,
    version: Option<&str>,
    confirmar_scripts: bool,
) -> Result<(), String> {
    let item = catalog::item_para_instalar(cliente, id, version).await?;

    if item.install_type == "installer" {
        return Err(
            "Este proyecto se distribuye como instalador externo y Laucraft todavía no lo ejecuta. Pedile al autor que lo publique como ZIP."
                .to_string(),
        );
    }
    if !item.scripts.is_empty() && !confirmar_scripts {
        return Err("Este proyecto incluye scripts. Confirmá su ejecución para instalarlo.".to_string());
    }

    paths::ensure_dirs()?;
    let seguro = paths::safe_name(id);
    let zip = paths::downloads_dir().join(format!("{seguro}-{}.zip", paths::safe_name(&item.version)));
    let staging = paths::downloads_dir().join(format!(".stage-{seguro}"));
    let _ = std::fs::remove_dir_all(&staging);
    let _ = std::fs::remove_file(&zip);

    emitir(app, id, "downloading", 0.05, "Descargando…");
    let hash = descargar(app, cliente, &item, &zip, id).await?;

    emitir(app, id, "verifying", 0.6, "Verificando SHA-256…");
    if !hash.eq_ignore_ascii_case(&item.sha256) {
        let _ = std::fs::remove_file(&zip);
        return Err(format!(
            "La verificación SHA-256 falló: el archivo descargado no coincide con el catálogo (esperado {}, obtenido {}).",
            item.sha256, hash
        ));
    }

    emitir(app, id, "extracting", 0.68, "Descomprimiendo…");
    let zip_origen = zip.clone();
    let staging_destino = staging.clone();
    tokio::task::spawn_blocking(move || extraer_zip(&zip_origen, &staging_destino))
        .await
        .map_err(|e| format!("La extracción se interrumpió: {e}"))??;

    // Si la app está abierta, no se toca ningún archivo: se avisa y el usuario
    // decide cerrarla. El frontend reconoce el prefijo EN_USO:.
    let en_uso = procesos_de_item(id)?;
    if !en_uso.is_empty() {
        let _ = std::fs::remove_dir_all(&staging);
        let nombres = en_uso
            .iter()
            .map(|p| p.name.clone())
            .collect::<Vec<_>>()
            .join(", ");
        return Err(format!("EN_USO:{nombres}"));
    }

    emitir(app, id, "installing", 0.88, "Instalando…");
    let destino = if item.install_type == "config" {
        paths::configs_dir().join(&item.id)
    } else {
        paths::apps_dir().join(&item.id)
    };
    let respaldo = paths::previous_dir().join(&seguro);
    let mut mapa_previo = leer_instalados()?;
    let anterior = mapa_previo.get(&item.id).cloned();
    let version_anterior = anterior.as_ref().map(|i| i.version.clone());

    if destino.exists() {
        let _ = std::fs::remove_dir_all(&respaldo);
        std::fs::create_dir_all(paths::previous_dir())
            .map_err(|e| format!("No se pudo preparar la carpeta de respaldo: {e}"))?;
        std::fs::rename(&destino, &respaldo).map_err(|e| {
            format!(
                "No se pudo apartar la versión anterior en {}. Puede estar en uso: {e}",
                destino.display()
            )
        })?;
    }

    if let Err(e) = std::fs::rename(&staging, &destino) {
        if respaldo.exists() {
            let _ = std::fs::rename(&respaldo, &destino);
        }
        return Err(format!(
            "No se pudo mover el paquete a {}: {e}",
            destino.display()
        ));
    }

    if !item.scripts.is_empty() {
        if let Err(e) = ejecutar_scripts(app, id, &destino, &item).await {
            let _ = std::fs::remove_dir_all(&destino);
            if respaldo.exists() {
                let _ = std::fs::rename(&respaldo, &destino);
            }
            return Err(e);
        }
    }

    // La carpeta de datos del usuario es independiente de los binarios.
    let datos = paths::item_data_dir(&item.id);
    std::fs::create_dir_all(&datos)
        .map_err(|e| format!("No se pudo crear la carpeta de datos {}: {e}", datos.display()))?;

    let previous_path = if respaldo.exists() {
        Some(respaldo.to_string_lossy().to_string())
    } else {
        None
    };

    mapa_previo.insert(
        item.id.clone(),
        Instalado {
            version: item.version.clone(),
            path: destino.to_string_lossy().to_string(),
            installed_at: paths::now_iso(),
            install_type: item.install_type.clone(),
            launch: item.launch.clone(),
            previous_version: version_anterior,
            previous_path,
        },
    );
    guardar_instalados(&mapa_previo)?;

    Ok(())
}

async fn descargar(
    app: &AppHandle,
    cliente: &reqwest::Client,
    item: &ItemCatalogo,
    destino: &Path,
    id: &str,
) -> Result<String, String> {
    let url = reqwest::Url::parse(&item.download)
        .map_err(|e| format!("La URL de descarga no es válida: {e}"))?;
    let respuesta = cliente
        .get(url)
        .send()
        .await
        .map_err(|e| format!("No se pudo descargar el paquete: {e}"))?;
    if !respuesta.status().is_success() {
        return Err(format!(
            "El servidor respondió {} al descargar el paquete.",
            respuesta.status()
        ));
    }
    let total = respuesta.content_length();
    let mut archivo = tokio::fs::File::create(destino)
        .await
        .map_err(|e| format!("No se pudo crear {}: {e}", destino.display()))?;
    let mut flujo = respuesta.bytes_stream();
    let mut hasher = Sha256::new();
    let mut bajado: u64 = 0;
    let mut ultimo = Instant::now() - Duration::from_secs(1);

    while let Some(pedazo) = flujo.next().await {
        let pedazo = pedazo.map_err(|e| format!("Se cortó la descarga: {e}"))?;
        hasher.update(&pedazo);
        archivo
            .write_all(&pedazo)
            .await
            .map_err(|e| format!("No se pudo escribir el paquete: {e}"))?;
        bajado += pedazo.len() as u64;

        if ultimo.elapsed() >= Duration::from_millis(80) {
            let progreso = match total {
                Some(t) if t > 0 => 0.05 + 0.5 * (bajado as f64 / t as f64).min(1.0),
                _ => (0.05 + 0.45 * (1.0 - (-(bajado as f64) / 2_000_000.0).exp())).min(0.5),
            };
            let mb = bajado as f64 / (1024.0 * 1024.0);
            emitir(app, id, "downloading", progreso, format!("Descargando… {mb:.1} MB"));
            ultimo = Instant::now();
        }
    }

    archivo
        .flush()
        .await
        .map_err(|e| format!("No se pudo cerrar el paquete: {e}"))?;
    drop(archivo);

    if let Some(t) = total {
        if t > 0 && bajado != t {
            return Err(format!(
                "La descarga quedó incompleta ({bajado} de {t} bytes)."
            ));
        }
    }

    Ok(hex::encode(hasher.finalize()))
}

fn extraer_zip(origen: &Path, destino: &Path) -> Result<(), String> {
    let archivo = std::fs::File::open(origen)
        .map_err(|e| format!("No se pudo abrir {}: {e}", origen.display()))?;
    let mut zip = zip::ZipArchive::new(archivo)
        .map_err(|e| format!("El paquete no es un ZIP válido: {e}"))?;
    if zip.len() > MAX_ENTRADAS {
        return Err("El paquete tiene demasiados archivos.".to_string());
    }
    std::fs::create_dir_all(destino)
        .map_err(|e| format!("No se pudo crear {}: {e}", destino.display()))?;

    let mut total: u64 = 0;
    for i in 0..zip.len() {
        let mut entrada = zip
            .by_index(i)
            .map_err(|e| format!("No se pudo leer el archivo {i} del paquete: {e}"))?;
        let nombre = entrada.name().to_string();
        if nombre.contains('\\') || nombre.contains(':') {
            return Err(format!("El paquete contiene una ruta no segura: {nombre}"));
        }
        if let Some(modo) = entrada.unix_mode() {
            if modo & 0o170000 == 0o120000 {
                return Err(format!("El paquete contiene un enlace simbólico: {nombre}"));
            }
        }
        let relativa = entrada
            .enclosed_name()
            .ok_or_else(|| format!("El paquete contiene una ruta no segura: {nombre}"))?;
        total = total.saturating_add(entrada.size());
        if total > MAX_DESCOMPRIMIDO {
            return Err("El paquete descomprimido es demasiado grande.".to_string());
        }

        let salida = destino.join(&relativa);
        if entrada.is_dir() {
            std::fs::create_dir_all(&salida)
                .map_err(|e| format!("No se pudo crear {}: {e}", salida.display()))?;
            continue;
        }
        if let Some(padre) = salida.parent() {
            std::fs::create_dir_all(padre)
                .map_err(|e| format!("No se pudo crear {}: {e}", padre.display()))?;
        }
        let mut archivo_salida = std::fs::File::create(&salida)
            .map_err(|e| format!("No se pudo crear {}: {e}", salida.display()))?;
        std::io::copy(&mut entrada, &mut archivo_salida)
            .map_err(|e| format!("No se pudo extraer {}: {e}", salida.display()))?;
    }
    Ok(())
}

async fn ejecutar_scripts(
    app: &AppHandle,
    id: &str,
    destino: &Path,
    item: &ItemCatalogo,
) -> Result<(), String> {
    for script in &item.scripts {
        let relativa = paths::safe_relative(script)
            .ok_or_else(|| format!("El script «{script}» tiene una ruta no permitida."))?;
        let ruta = destino.join(&relativa);
        if !ruta.exists() {
            return Err(format!("El paquete no incluye el script «{script}»."));
        }
        emitir(app, id, "installing", 0.94, format!("Ejecutando {script}…"));

        let extension = ruta
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let mut comando = if extension == "ps1" {
            let mut c = tokio::process::Command::new("powershell");
            c.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
                .arg(&ruta);
            c
        } else {
            let mut c = tokio::process::Command::new("cmd");
            c.arg("/C").arg(&ruta);
            c
        };
        comando.current_dir(destino);
        comando.stdin(std::process::Stdio::null());

        let salida = match tokio::time::timeout(TIMEOUT_SCRIPT, comando.output()).await {
            Err(_) => return Err(format!("El script «{script}» tardó más de 5 minutos.")),
            Ok(Err(e)) => return Err(format!("No se pudo ejecutar «{script}»: {e}")),
            Ok(Ok(salida)) => salida,
        };
        if !salida.status.success() {
            let error = String::from_utf8_lossy(&salida.stderr);
            let detalle = error.trim();
            return Err(if detalle.is_empty() {
                format!("El script «{script}» terminó con error.")
            } else {
                format!("El script «{script}» falló: {detalle}")
            });
        }
    }
    Ok(())
}

fn limpiar_descargas(id: &str) {
    let seguro = paths::safe_name(id);
    let carpeta = paths::downloads_dir();
    let _ = std::fs::remove_dir_all(carpeta.join(format!(".stage-{seguro}")));
    if let Ok(entradas) = std::fs::read_dir(&carpeta) {
        for entrada in entradas.flatten() {
            let nombre = entrada.file_name().to_string_lossy().to_string();
            if nombre.starts_with(&format!("{seguro}-")) && nombre.ends_with(".zip") {
                let _ = std::fs::remove_file(entrada.path());
            }
        }
    }
}

/// Procesos cuya ejecutable o línea de comandos vive dentro de la carpeta del
/// proyecto. En Windows alcanza para detectar tanto .exe como .bat.
pub fn procesos_de_item(id: &str) -> Result<Vec<Proceso>, String> {
    let mapa = leer_instalados()?;
    let raiz = mapa
        .get(id)
        .map(|i| PathBuf::from(&i.path))
        .or_else(|| {
            let directo = paths::apps_dir().join(id);
            directo.exists().then_some(directo)
        })
        .or_else(|| {
            let directo = paths::configs_dir().join(id);
            directo.exists().then_some(directo)
        });
    let Some(raiz) = raiz else {
        return Ok(Vec::new());
    };
    procesos_bajo(&raiz)
}

#[cfg(windows)]
fn procesos_bajo(raiz: &Path) -> Result<Vec<Proceso>, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let script = r#"
$ErrorActionPreference = 'SilentlyContinue'
$root = $env:LAUCRAFT_CHECK_ROOT
$items = Get-CimInstance Win32_Process | Where-Object {
  ($_.ExecutablePath -and $_.ExecutablePath.StartsWith($root, 'OrdinalIgnoreCase')) -or
  ($_.CommandLine -and $_.CommandLine.IndexOf($root, 'OrdinalIgnoreCase') -ge 0)
} | ForEach-Object {
  [pscustomobject]@{ pid = [int]$_.ProcessId; name = [string]$_.Name; path = [string]$_.ExecutablePath }
}
$lista = @($items)
if ($lista.Count -gt 0) { '[' + (($lista | ForEach-Object { $_ | ConvertTo-Json -Compress }) -join ',') + ']' } else { '[]' }
"#;
    let salida = Command::new("powershell")
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .env("LAUCRAFT_CHECK_ROOT", raiz)
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("No se pudo comprobar si el proyecto está abierto: {e}"))?;
    if !salida.status.success() {
        return Err(format!(
            "No se pudo comprobar si el proyecto está abierto: {}",
            String::from_utf8_lossy(&salida.stderr).trim()
        ));
    }
    let texto = String::from_utf8_lossy(&salida.stdout);
    let texto = texto.trim();
    if texto.is_empty() {
        return Ok(Vec::new());
    }
    serde_json::from_str::<Vec<Proceso>>(texto)
        .map_err(|e| format!("No se pudo interpretar la lista de procesos: {e}"))
}

#[cfg(not(windows))]
fn procesos_bajo(_raiz: &Path) -> Result<Vec<Proceso>, String> {
    Ok(Vec::new())
}

pub fn cerrar_procesos(id: &str) -> Result<usize, String> {
    let procesos = procesos_de_item(id)?;
    let mut cerrados = 0;
    for proceso in procesos {
        let salida = Command::new("taskkill")
            .args(["/PID", &proceso.pid.to_string(), "/F"])
            .output()
            .map_err(|e| format!("No se pudo cerrar {}: {e}", proceso.name))?;
        if salida.status.success() {
            cerrados += 1;
        }
    }
    Ok(cerrados)
}

pub fn desinstalar(_app: &AppHandle, id: &str) -> Result<(), String> {
    let mut mapa = leer_instalados()?;
    if let Some(instalado) = mapa.get(id).cloned() {
        let ruta = PathBuf::from(&instalado.path);
        if ruta.exists() {
            let real = ruta
                .canonicalize()
                .map_err(|e| format!("No se pudo resolver {}: {e}", ruta.display()))?;
            if !dentro_de_datos(&real) {
                return Err("La carpeta registrada no está dentro de Laucraft; no se eliminó.".to_string());
            }
            std::fs::remove_dir_all(&real)
                .map_err(|e| format!("No se pudo borrar {}: {e}", real.display()))?;
        }
    }
    // La carpeta de datos del usuario se conserva a propósito: desinstalar no
    // debe borrar configuraciones sin avisar.
    let _ = std::fs::remove_dir_all(paths::previous_dir().join(paths::safe_name(id)));
    mapa.remove(id);
    guardar_instalados(&mapa)
}

fn dentro_de_datos(ruta: &Path) -> bool {
    for base in [paths::apps_dir(), paths::configs_dir()] {
        if let Ok(real) = base.canonicalize() {
            if ruta.starts_with(real) {
                return true;
            }
        }
    }
    false
}

/// Vuelve a la versión anterior conservada en `previous/<id>`.
pub fn volver_atras(id: &str) -> Result<String, String> {
    let mut mapa = leer_instalados()?;
    let instalado = mapa
        .get(id)
        .cloned()
        .ok_or_else(|| "El proyecto no está instalado.".to_string())?;
    let version_anterior = instalado
        .previous_version
        .clone()
        .ok_or_else(|| "No hay una versión anterior guardada para este proyecto.".to_string())?;
    let respaldo = instalado
        .previous_path
        .as_deref()
        .map(PathBuf::from)
        .ok_or_else(|| "No hay una copia anterior para restaurar.".to_string())?;
    if !respaldo.exists() {
        return Err("La copia de la versión anterior ya no está en disco.".to_string());
    }
    let destino = PathBuf::from(&instalado.path);
    let temporal = paths::downloads_dir().join(format!(".rollback-{}", paths::safe_name(id)));
    let _ = std::fs::remove_dir_all(&temporal);

    // Igual que al actualizar: si el proyecto está abierto, no se renombra su
    // carpeta. El frontend ofrece cerrarlo y reintentar.
    let en_uso = procesos_de_item(id)?;
    if !en_uso.is_empty() {
        let nombres = en_uso
            .iter()
            .map(|p| p.name.clone())
            .collect::<Vec<_>>()
            .join(", ");
        return Err(format!("EN_USO:{nombres}"));
    }

    if destino.exists() {
        std::fs::rename(&destino, &temporal)
            .map_err(|e| format!("No se pudo apartar la versión actual: {e}"))?;
    }
    if let Err(e) = std::fs::rename(&respaldo, &destino) {
        if temporal.exists() {
            let _ = std::fs::rename(&temporal, &destino);
        }
        return Err(format!("No se pudo restaurar la versión anterior: {e}"));
    }
    if temporal.exists() {
        let _ = std::fs::create_dir_all(paths::previous_dir());
        let _ = std::fs::rename(&temporal, &respaldo);
    }

    let version_actual = instalado.version.clone();
    if let Some(entrada) = mapa.get_mut(id) {
        entrada.version = version_anterior.clone();
        entrada.installed_at = paths::now_iso();
        entrada.previous_version = Some(version_actual);
        entrada.previous_path = Some(respaldo.to_string_lossy().to_string());
    }
    guardar_instalados(&mapa)?;
    Ok(version_anterior)
}

pub fn lanzar(app: &AppHandle, id: &str) -> Result<(), String> {
    let mapa = leer_instalados()?;
    let instalado = mapa
        .get(id)
        .ok_or_else(|| "El proyecto no está instalado.".to_string())?;
    let raiz = PathBuf::from(&instalado.path)
        .canonicalize()
        .map_err(|e| format!("No se encontró la carpeta instalada: {e}"))?;
    let lanzar = instalado.launch.as_deref().unwrap_or("").trim();
    if lanzar.is_empty() {
        return Err("Este proyecto no tiene un programa para abrir. Usá «Abrir carpeta».".to_string());
    }
    let relativa = paths::safe_relative(lanzar)
        .ok_or_else(|| "El comando de apertura no es válido.".to_string())?;
    let programa = raiz
        .join(&relativa)
        .canonicalize()
        .map_err(|_| "No se encontró el programa del proyecto. Probá reinstalarlo.".to_string())?;
    if !programa.starts_with(&raiz) {
        return Err("El programa del proyecto apunta fuera de su carpeta.".to_string());
    }

    let datos = paths::item_data_dir(id);
    std::fs::create_dir_all(&datos)
        .map_err(|e| format!("No se pudo preparar la carpeta de datos: {e}"))?;

    let extension = programa
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if matches!(extension.as_str(), "exe" | "bat" | "cmd" | "ps1") {
        let mut comando = if extension == "bat" || extension == "cmd" {
            let mut c = Command::new("cmd");
            c.arg("/C").arg(&programa);
            c
        } else if extension == "ps1" {
            let mut c = Command::new("powershell");
            c.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
                .arg(&programa);
            c
        } else {
            Command::new(&programa)
        };
        comando
            .current_dir(&raiz)
            .env("LAUCRAFT_DATA_DIR", &datos)
            .env("LAUCRAFT_ITEM_ID", id);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // El proyecto abre su propia ventana; no hace falta una consola.
            if extension == "exe" {
                comando.creation_flags(0x0800_0000);
            }
        }
        comando
            .spawn()
            .map_err(|e| format!("No se pudo abrir el proyecto: {e}"))?;
        return Ok(());
    }

    app.opener()
        .open_path(programa.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("No se pudo abrir el proyecto: {e}"))
}

pub fn abrir_carpeta(app: &AppHandle, id: &str) -> Result<(), String> {
    let mapa = leer_instalados()?;
    let instalado = mapa
        .get(id)
        .ok_or_else(|| "El proyecto no está instalado.".to_string())?;
    let ruta = PathBuf::from(&instalado.path);
    if !ruta.exists() {
        return Err("La carpeta del proyecto ya no existe.".to_string());
    }
    app.opener()
        .open_path(ruta.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("No se pudo abrir la carpeta: {e}"))
}

pub fn abrir_carpeta_apps(app: &AppHandle) -> Result<(), String> {
    paths::ensure_dirs()?;
    app.opener()
        .open_path(paths::apps_dir().to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("No se pudo abrir la carpeta de instalación: {e}"))
}

pub fn abrir_carpeta_configs(app: &AppHandle) -> Result<(), String> {
    paths::ensure_dirs()?;
    app.opener()
        .open_path(paths::configs_dir().to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("No se pudo abrir la carpeta de configuraciones: {e}"))
}

pub fn abrir_carpeta_datos(app: &AppHandle) -> Result<(), String> {
    paths::ensure_dirs()?;
    app.opener()
        .open_path(paths::items_data_dir().to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("No se pudo abrir la carpeta de datos: {e}"))
}

pub fn abrir_datos_item(app: &AppHandle, id: &str) -> Result<(), String> {
    let mapa = leer_instalados()?;
    if !mapa.contains_key(id) {
        return Err("El proyecto no está instalado.".to_string());
    }
    let ruta = paths::item_data_dir(id);
    std::fs::create_dir_all(&ruta)
        .map_err(|e| format!("No se pudo crear la carpeta de datos: {e}"))?;
    app.opener()
        .open_path(ruta.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("No se pudo abrir la carpeta de datos: {e}"))
}

/// Limpieza al arrancar: borra restos de extracciones y restaura la versión
/// anterior si una actualización se interrumpió a mitad de camino.
pub fn recuperar_instalaciones() {
    let _ = paths::ensure_dirs();
    if let Ok(entradas) = std::fs::read_dir(paths::downloads_dir()) {
        for entrada in entradas.flatten() {
            let nombre = entrada.file_name().to_string_lossy().to_string();
            if nombre.starts_with(".stage-") || nombre.starts_with(".rollback-") {
                let _ = std::fs::remove_dir_all(entrada.path());
            }
        }
    }

    let Ok(mut mapa) = leer_instalados() else {
        return;
    };
    let mut cambios = false;
    for (id, instalado) in mapa.clone() {
        let destino = PathBuf::from(&instalado.path);
        if destino.exists() {
            continue;
        }
        let respaldo = paths::previous_dir().join(paths::safe_name(&id));
        if respaldo.exists() {
            if std::fs::rename(&respaldo, &destino).is_ok() {
                if let Some(entrada) = mapa.get_mut(&id) {
                    entrada.version = instalado
                        .previous_version
                        .clone()
                        .unwrap_or_else(|| instalado.version.clone());
                    entrada.previous_version = None;
                    entrada.previous_path = None;
                }
                cambios = true;
            }
        }
    }
    if cambios {
        let _ = guardar_instalados(&mapa);
    }
}

/// Lectura auxiliar para pruebas y diagnóstico.
#[allow(dead_code)]
pub fn leer_archivo(ruta: &Path) -> std::io::Result<Vec<u8>> {
    let mut archivo = std::fs::File::open(ruta)?;
    let mut datos = Vec::new();
    archivo.read_to_end(&mut datos)?;
    Ok(datos)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rechaza_rutas_con_salto_de_carpeta() {
        assert!(paths::safe_relative("../fuera.txt").is_none());
        assert!(paths::safe_relative("C:\\Windows\\x.txt").is_none());
        assert!(paths::safe_relative("carpeta/ok.txt").is_some());
    }

    #[test]
    fn extrae_un_zip_normal() {
        let base = std::env::temp_dir().join(format!("laucraft-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let zip_ruta = base.join("paquete.zip");
        {
            use std::io::Write;
            let archivo = std::fs::File::create(&zip_ruta).unwrap();
            let mut escritor = zip::ZipWriter::new(archivo);
            let opciones: zip::write::SimpleFileOptions =
                zip::write::SimpleFileOptions::default();
            escritor.start_file("carpeta/hola.txt", opciones).unwrap();
            escritor.write_all(b"hola").unwrap();
            escritor.finish().unwrap();
        }
        let destino = base.join("salida");
        extraer_zip(&zip_ruta, &destino).unwrap();
        assert_eq!(
            std::fs::read_to_string(destino.join("carpeta").join("hola.txt")).unwrap(),
            "hola"
        );
        let _ = std::fs::remove_dir_all(&base);
    }
}
