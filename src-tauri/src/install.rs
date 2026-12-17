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

    // Si la app está abierta (o alguna herramienta quedó con su carpeta como
    // directorio de trabajo), no se toca ningún archivo: se avisa y el usuario
    // decide cerrarla. El frontend reconoce el prefijo EN_USO:.
    let en_uso = procesos_de_item(id)?;
    if !en_uso.is_empty() {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(texto_en_uso(&en_uso));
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
        if respaldo.exists() {
            borrar_dir(&respaldo).map_err(|e| {
                error_de_bloqueo(&respaldo, || format!("No se pudo limpiar el respaldo anterior en {}", respaldo.display()), &e)
            })?;
        }
        std::fs::create_dir_all(paths::previous_dir())
            .map_err(|e| format!("No se pudo preparar la carpeta de respaldo: {e}"))?;
        renombrar(&destino, &respaldo).map_err(|e| {
            error_de_bloqueo(
                &destino,
                || format!("No se pudo apartar la versión anterior en {}", destino.display()),
                &e,
            )
        })?;
    }

    if let Err(e) = renombrar(&staging, &destino) {
        if respaldo.exists() {
            let _ = renombrar(&respaldo, &destino);
        }
        return Err(error_de_bloqueo(
            &staging,
            || format!("No se pudo mover el paquete a {}", destino.display()),
            &e,
        ));
    }

    if !item.scripts.is_empty() {
        if let Err(e) = ejecutar_scripts(app, id, &destino, &item).await {
            let _ = borrar_dir(&destino);
            if respaldo.exists() {
                let _ = renombrar(&respaldo, &destino);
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

/// Carpeta instalada del proyecto, si se conoce.
fn raiz_principal(id: &str) -> Result<Option<PathBuf>, String> {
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
    Ok(raiz)
}

/// Procesos que usan la carpeta del proyecto: porque su ejecutable o su línea
/// de comandos viven ahí, o porque tienen esa carpeta como directorio de
/// trabajo actual (CWD). En Windows el CWD mantiene un handle sobre la carpeta
/// y hace fallar renombres y borrados con "os error 32".
pub fn procesos_de_item(id: &str) -> Result<Vec<Proceso>, String> {
    let Some(raiz) = raiz_principal(id)? else {
        return Ok(Vec::new());
    };
    procesos_bajo(&raiz)
}

/// Nombres únicos de procesos para el prefijo EN_USO: que entiende el frontend.
fn texto_en_uso(procesos: &[Proceso]) -> String {
    let mut nombres: Vec<String> = Vec::new();
    for p in procesos {
        let nombre = if p.name.is_empty() {
            format!("PID {}", p.pid)
        } else {
            p.name.clone()
        };
        if !nombres.iter().any(|n| n.eq_ignore_ascii_case(&nombre)) {
            nombres.push(nombre);
        }
    }
    format!("EN_USO:{}", nombres.join(","))
}

#[cfg(windows)]
fn es_bloqueo(e: &std::io::Error) -> bool {
    // 32 = ERROR_SHARING_VIOLATION, 33 = ERROR_LOCK_VIOLATION,
    // 5 = ERROR_ACCESS_DENIED (a veces Windows lo devuelve para carpetas en uso).
    matches!(e.raw_os_error(), Some(5) | Some(32) | Some(33))
}

#[cfg(not(windows))]
fn es_bloqueo(_e: &std::io::Error) -> bool {
    false
}

/// Reintenta una operación de archivos cuando falla por bloqueo. Sirve para
/// antivirus, el indexador o procesos que acaban de cerrarse.
fn con_reintentos<T>(mut operacion: impl FnMut() -> std::io::Result<T>) -> std::io::Result<T> {
    const ESPERAS_MS: [u64; 7] = [40, 80, 150, 250, 400, 600, 900];
    let mut intento = 0usize;
    loop {
        match operacion() {
            Ok(valor) => return Ok(valor),
            Err(e) => {
                if !es_bloqueo(&e) || intento >= ESPERAS_MS.len() {
                    return Err(e);
                }
                std::thread::sleep(Duration::from_millis(ESPERAS_MS[intento]));
                intento += 1;
            }
        }
    }
}

fn renombrar(origen: &Path, destino: &Path) -> std::io::Result<()> {
    con_reintentos(|| std::fs::rename(origen, destino))
}

fn borrar_dir(ruta: &Path) -> std::io::Result<()> {
    if !ruta.exists() {
        return Ok(());
    }
    con_reintentos(|| match std::fs::remove_dir_all(ruta) {
        Ok(()) => Ok(()),
        Err(e) => {
            if ruta.exists() {
                Err(e)
            } else {
                Ok(())
            }
        }
    })
}

/// Convierte un error de archivos en un mensaje entendible. Si la causa es un
/// bloqueo y hay procesos usando la carpeta, devuelve EN_USO: para que la
/// interfaz ofrezca cerrarlos y reintentar.
fn error_de_bloqueo(
    raiz: &Path,
    contexto: impl FnOnce() -> String,
    e: &std::io::Error,
) -> String {
    if es_bloqueo(e) {
        if let Ok(procesos) = procesos_bajo(raiz) {
            if !procesos.is_empty() {
                return texto_en_uso(&procesos);
            }
        }
        return format!(
            "{}. La carpeta está en uso por otro programa (puede ser una terminal, el Explorador de Windows o un antivirus). Cerrá ese programa o esperá unos segundos y reintentá. Detalle: {e}",
            contexto()
        );
    }
    format!("{}: {e}", contexto())
}

#[cfg(windows)]
fn procesos_bajo(raiz: &Path) -> Result<Vec<Proceso>, String> {
    procesos_win::listar_bajo(raiz)
}

#[cfg(not(windows))]
fn procesos_bajo(_raiz: &Path) -> Result<Vec<Proceso>, String> {
    Ok(Vec::new())
}

#[cfg(windows)]
fn terminar_proceso(pid: u32) -> bool {
    procesos_win::terminar(pid)
}

#[cfg(not(windows))]
fn terminar_proceso(_pid: u32) -> bool {
    false
}

pub fn cerrar_procesos(id: &str) -> Result<usize, String> {
    let seguro = paths::safe_name(id);
    let mut raices: Vec<PathBuf> = Vec::new();
    if let Some(raiz) = raiz_principal(id)? {
        raices.push(raiz);
    }
    for extra in [
        paths::previous_dir().join(&seguro),
        paths::downloads_dir().join(format!(".stage-{seguro}")),
        paths::downloads_dir().join(format!(".rollback-{seguro}")),
    ] {
        if extra.exists() {
            raices.push(extra);
        }
    }
    if raices.is_empty() {
        return Ok(0);
    }

    let mut procesos: BTreeMap<u32, Proceso> = BTreeMap::new();
    for raiz in &raices {
        if let Ok(lista) = procesos_bajo(raiz) {
            for p in lista {
                procesos.entry(p.pid).or_insert(p);
            }
        }
    }

    let mut cerrados = 0;
    for p in procesos.values() {
        if terminar_proceso(p.pid) {
            cerrados += 1;
        }
    }

    // TerminateProcess es asíncrono: se espera a que Windows libere los
    // handles de las carpetas antes de devolver el control.
    let limite = Instant::now() + Duration::from_secs(6);
    loop {
        let mut restantes: BTreeMap<u32, Proceso> = BTreeMap::new();
        for raiz in &raices {
            if let Ok(lista) = procesos_bajo(raiz) {
                for p in lista {
                    restantes.entry(p.pid).or_insert(p);
                }
            }
        }
        if restantes.is_empty() {
            return Ok(cerrados);
        }
        if Instant::now() >= limite {
            let nombres = restantes
                .values()
                .map(|p| p.name.clone())
                .collect::<Vec<_>>()
                .join(", ");
            return Err(format!("No se pudieron cerrar: {nombres}"));
        }
        std::thread::sleep(Duration::from_millis(120));
    }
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
            // Comprobar antes de borrar: si la app está abierta, remove_dir_all
            // podría eliminar archivos sueltos y dejar la instalación a medias.
            let en_uso = procesos_bajo(&real)?;
            if !en_uso.is_empty() {
                return Err(texto_en_uso(&en_uso));
            }
            if let Err(e) = borrar_dir(&real) {
                return Err(error_de_bloqueo(
                    &real,
                    || format!("No se pudo borrar {}", real.display()),
                    &e,
                ));
            }
        }
    }
    // La carpeta de datos del usuario se conserva a propósito: desinstalar no
    // debe borrar configuraciones sin avisar.
    let _ = borrar_dir(&paths::previous_dir().join(paths::safe_name(id)));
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

    // Igual que al actualizar: si el proyecto está abierto (o hay procesos con
    // su carpeta como directorio de trabajo), no se renombra la carpeta. El
    // frontend ofrece cerrarlos y reintentar.
    let en_uso = procesos_bajo(&destino)?;
    if !en_uso.is_empty() {
        return Err(texto_en_uso(&en_uso));
    }

    if destino.exists() {
        renombrar(&destino, &temporal).map_err(|e| {
            error_de_bloqueo(&destino, || "No se pudo apartar la versión actual".to_string(), &e)
        })?;
    }
    if let Err(e) = renombrar(&respaldo, &destino) {
        if temporal.exists() {
            let _ = renombrar(&temporal, &destino);
        }
        return Err(error_de_bloqueo(
            &respaldo,
            || "No se pudo restaurar la versión anterior".to_string(),
            &e,
        ));
    }
    if temporal.exists() {
        let _ = std::fs::create_dir_all(paths::previous_dir());
        let _ = renombrar(&temporal, &respaldo);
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

/// `canonicalize()` devuelve rutas verbatim (`\\?\C:\...`) en Windows.
/// `cmd.exe` no entiende ese prefijo y falla sin mostrar nada; para lanzar
/// procesos hay que usar la ruta normal.
fn ruta_sin_verbatim(ruta: &Path) -> PathBuf {
    let texto = ruta.to_string_lossy();
    if let Some(resto) = texto.strip_prefix("\\\\?\\UNC\\") {
        PathBuf::from(format!("\\\\{resto}"))
    } else if let Some(resto) = texto.strip_prefix("\\\\?\\") {
        PathBuf::from(resto)
    } else {
        ruta.to_path_buf()
    }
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
    let raiz_real = ruta_sin_verbatim(&raiz);
    let programa_real = ruta_sin_verbatim(&programa);

    let datos = paths::item_data_dir(id);
    std::fs::create_dir_all(&datos)
        .map_err(|e| format!("No se pudo preparar la carpeta de datos: {e}"))?;

    let extension = programa_real
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if matches!(extension.as_str(), "exe" | "bat" | "cmd" | "ps1") {
        let mut comando = if extension == "bat" || extension == "cmd" {
            let mut c = Command::new("cmd");
            c.arg("/C").arg(&programa_real);
            c
        } else if extension == "ps1" {
            let mut c = Command::new("powershell");
            c.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
                .arg(&programa_real);
            c
        } else {
            Command::new(&programa_real)
        };
        comando
            .current_dir(&raiz_real)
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
            if renombrar(&respaldo, &destino).is_ok() {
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

/// Enumeración de procesos y lectura de su directorio de trabajo actual (CWD)
/// en Windows. El CWD de otro proceso solo se consigue leyendo su PEB, por eso
/// se usan NtQueryInformationProcess y ReadProcessMemory directamente.
#[cfg(windows)]
mod procesos_win {
    use super::Proceso;
    use std::ffi::c_void;
    use std::path::Path;

    type Handle = *mut c_void;

    const PROCESS_TERMINATE: u32 = 0x0001;
    const PROCESS_VM_READ: u32 = 0x0010;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const SYNCHRONIZE: u32 = 0x0010_0000;
    const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
    const INVALID_HANDLE_VALUE: Handle = -1isize as Handle;
    const WAIT_TIMEOUT: u32 = 0x102;

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        th32_process_id: u32,
        th32_default_heap_id: usize,
        th32_module_id: u32,
        cnt_threads: u32,
        th32_parent_process_id: u32,
        pc_pri_class_base: i32,
        dw_flags: u32,
        sz_exe_file: [u16; 260],
    }

    #[repr(C)]
    struct ProcessBasicInformation {
        exit_status: isize,
        peb_base_address: *mut c_void,
        affinity_mask: usize,
        base_priority: isize,
        unique_process_id: usize,
        inherited_from_unique_process_id: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateToolhelp32Snapshot(flags: u32, process_id: u32) -> Handle;
        fn Process32FirstW(snapshot: Handle, entry: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(snapshot: Handle, entry: *mut ProcessEntry32W) -> i32;
        fn OpenProcess(access: u32, inherit: i32, process_id: u32) -> Handle;
        fn CloseHandle(handle: Handle) -> i32;
        fn ReadProcessMemory(
            handle: Handle,
            base: *const c_void,
            buffer: *mut c_void,
            size: usize,
            read: *mut usize,
        ) -> i32;
        fn QueryFullProcessImageNameW(
            handle: Handle,
            flags: u32,
            buffer: *mut u16,
            size: *mut u32,
        ) -> i32;
        fn TerminateProcess(handle: Handle, exit_code: u32) -> i32;
        fn WaitForSingleObject(handle: Handle, ms: u32) -> u32;
        fn GetCurrentProcessId() -> u32;
    }

    #[link(name = "ntdll")]
    extern "system" {
        fn NtQueryInformationProcess(
            handle: Handle,
            info_class: u32,
            info: *mut c_void,
            len: u32,
            ret_len: *mut u32,
        ) -> i32;
    }

    unsafe fn leer(handle: Handle, direccion: usize, tam: usize) -> Option<Vec<u8>> {
        if direccion == 0 || tam == 0 {
            return None;
        }
        let mut datos = vec![0u8; tam];
        let mut leidos: usize = 0;
        let ok = ReadProcessMemory(
            handle,
            direccion as *const c_void,
            datos.as_mut_ptr() as *mut c_void,
            tam,
            &mut leidos,
        );
        if ok == 0 || leidos != tam {
            return None;
        }
        Some(datos)
    }

    unsafe fn leer_unico<T: Copy>(handle: Handle, direccion: usize) -> Option<T> {
        let datos = leer(handle, direccion, std::mem::size_of::<T>())?;
        Some(std::ptr::read_unaligned(datos.as_ptr() as *const T))
    }

    /// Lee una UNICODE_STRING (Length, MaximumLength, Buffer) de otro proceso.
    unsafe fn leer_unicode(handle: Handle, direccion: usize, wow64: bool) -> Option<String> {
        let tam_cabecera = if wow64 { 8 } else { 16 };
        let cabecera = leer(handle, direccion, tam_cabecera)?;
        let largo = u16::from_le_bytes([cabecera[0], cabecera[1]]) as usize;
        let buffer = if wow64 {
            u32::from_le_bytes([cabecera[4], cabecera[5], cabecera[6], cabecera[7]]) as usize
        } else {
            u64::from_le_bytes([
                cabecera[8], cabecera[9], cabecera[10], cabecera[11], cabecera[12], cabecera[13],
                cabecera[14], cabecera[15],
            ]) as usize
        };
        if largo == 0 || largo > 65_536 || buffer == 0 {
            return None;
        }
        let texto = leer(handle, buffer, largo)?;
        let unidades: Vec<u16> = texto
            .chunks_exact(2)
            .map(|par| u16::from_le_bytes([par[0], par[1]]))
            .collect();
        Some(String::from_utf16_lossy(&unidades))
    }

    unsafe fn ruta_ejecutable(handle: Handle) -> Option<String> {
        let mut buffer = vec![0u16; 1024];
        let mut tam = buffer.len() as u32;
        if QueryFullProcessImageNameW(handle, 0, buffer.as_mut_ptr(), &mut tam) == 0 {
            return None;
        }
        buffer.truncate(tam as usize);
        Some(String::from_utf16_lossy(&buffer))
    }

    struct DatosProceso {
        exe: Option<String>,
        cwd: Option<String>,
        cmd: Option<String>,
    }

    /// Devuelve ruta del ejecutable, directorio de trabajo y línea de comandos.
    unsafe fn leer_datos(pid: u32) -> DatosProceso {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, 0, pid);
        if handle.is_null() {
            // Sin permiso de lectura de memoria: al menos la ruta del .exe.
            let solo_consulta = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if solo_consulta.is_null() {
                return DatosProceso {
                    exe: None,
                    cwd: None,
                    cmd: None,
                };
            }
            let exe = ruta_ejecutable(solo_consulta);
            CloseHandle(solo_consulta);
            return DatosProceso {
                exe,
                cwd: None,
                cmd: None,
            };
        }

        let exe = ruta_ejecutable(handle);
        let mut datos = DatosProceso {
            exe,
            cwd: None,
            cmd: None,
        };

        let mut pbi: ProcessBasicInformation = std::mem::zeroed();
        let mut ret_len: u32 = 0;
        let estado = NtQueryInformationProcess(
            handle,
            0,
            &mut pbi as *mut _ as *mut c_void,
            std::mem::size_of::<ProcessBasicInformation>() as u32,
            &mut ret_len,
        );
        if estado == 0 && !pbi.peb_base_address.is_null() {
            // En procesos de 32 bits sobre Windows de 64 bits, ProcessWow64Information
            // (clase 26) devuelve la dirección del PEB de 32 bits; si es 0, el PEB
            // de ProcessBasicInformation tiene el formato nativo.
            let mut peb32: usize = 0;
            let mut ret32: u32 = 0;
            let st32 = NtQueryInformationProcess(
                handle,
                26,
                &mut peb32 as *mut usize as *mut c_void,
                std::mem::size_of::<usize>() as u32,
                &mut ret32,
            );
            let es_wow64 = st32 == 0 && peb32 != 0;
            let peb = if es_wow64 {
                peb32
            } else {
                pbi.peb_base_address as usize
            };
            // RTL_USER_PROCESS_PARAMETERS cambia de offset entre 64 y 32 bits:
            // ProcessParameters, CurrentDirectory y CommandLine respectivamente.
            let (off_pp, off_cwd, off_cmd) = if es_wow64 {
                (0x10usize, 0x24usize, 0x40usize)
            } else {
                (0x20usize, 0x38usize, 0x70usize)
            };
            let params = if es_wow64 {
                leer_unico::<u32>(handle, peb + off_pp).map(|v| v as usize)
            } else {
                leer_unico::<usize>(handle, peb + off_pp)
            };
            if let Some(params) = params {
                if params != 0 {
                    datos.cwd = leer_unicode(handle, params + off_cwd, es_wow64);
                    datos.cmd = leer_unicode(handle, params + off_cmd, es_wow64);
                }
            }
        }
        CloseHandle(handle);
        datos
    }

    fn nombre_desde_entrada(entrada: &ProcessEntry32W) -> String {
        let fin = entrada
            .sz_exe_file
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(entrada.sz_exe_file.len());
        String::from_utf16_lossy(&entrada.sz_exe_file[..fin])
    }

    fn normalizar(ruta: &str) -> String {
        let mut s = ruta.trim().trim_matches('"').replace('/', "\\");
        while s.ends_with('\\') && s.len() > 3 {
            s.pop();
        }
        s.to_lowercase()
    }

    /// `candidato` y `raiz` ya normalizados. Verdadero si es la misma carpeta o
    /// está dentro de ella (no confunde "app" con "app-vieja").
    fn dentro_de(candidato: &str, raiz: &str) -> bool {
        if candidato == raiz {
            return true;
        }
        candidato.len() > raiz.len()
            && candidato.starts_with(raiz)
            && (raiz.ends_with('\\') || candidato.as_bytes().get(raiz.len()) == Some(&b'\\'))
    }

    /// Procesos del sistema que nunca deben cerrarse aunque coincidan.
    fn es_critico(nombre: &str) -> bool {
        matches!(
            nombre.to_ascii_lowercase().as_str(),
            "system"
                | "system idle process"
                | "registry"
                | "memory compression"
                | "smss.exe"
                | "csrss.exe"
                | "wininit.exe"
                | "services.exe"
                | "lsass.exe"
                | "winlogon.exe"
                | "fontdrvhost.exe"
                | "dwm.exe"
                | "sihost.exe"
                | "explorer.exe"
        )
    }

    pub fn listar_bajo(raiz: &Path) -> Result<Vec<Proceso>, String> {
        let raiz_norm = normalizar(&raiz.to_string_lossy());
        if raiz_norm.is_empty() {
            return Ok(Vec::new());
        }
        let yo = unsafe { GetCurrentProcessId() };
        let mut lista = Vec::new();
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return Err(format!(
                    "No se pudo enumerar los procesos: {}",
                    std::io::Error::last_os_error()
                ));
            }
            let mut entrada: ProcessEntry32W = std::mem::zeroed();
            entrada.dw_size = std::mem::size_of::<ProcessEntry32W>() as u32;
            let mut hay = Process32FirstW(snapshot, &mut entrada);
            while hay != 0 {
                let pid = entrada.th32_process_id;
                if pid > 4 && pid != yo {
                    let nombre = nombre_desde_entrada(&entrada);
                    if !es_critico(&nombre) {
                        let datos = leer_datos(pid);
                        let por_exe = datos
                            .exe
                            .as_deref()
                            .map(|e| dentro_de(&normalizar(e), &raiz_norm))
                            .unwrap_or(false);
                        let por_cwd = datos
                            .cwd
                            .as_deref()
                            .map(|c| dentro_de(&normalizar(c), &raiz_norm))
                            .unwrap_or(false);
                        let por_cmd = datos
                            .cmd
                            .as_deref()
                            .map(|c| normalizar(c).contains(&raiz_norm))
                            .unwrap_or(false);
                        if por_exe || por_cwd || por_cmd {
                            lista.push(Proceso {
                                pid,
                                name: nombre,
                                path: datos.exe.unwrap_or_default(),
                            });
                        }
                    }
                }
                hay = Process32NextW(snapshot, &mut entrada);
            }
            CloseHandle(snapshot);
        }
        Ok(lista)
    }

    /// Termina el proceso y espera a que efectivamente salga.
    pub fn terminar(pid: u32) -> bool {
        unsafe {
            let handle = OpenProcess(PROCESS_TERMINATE | SYNCHRONIZE, 0, pid);
            if handle.is_null() {
                // Si ya no existe, se considera cerrado; si sigue vivo pero no
                // se pudo abrir, no.
                let existe = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                if existe.is_null() {
                    return true;
                }
                CloseHandle(existe);
                return false;
            }
            let mut salio = false;
            if TerminateProcess(handle, 1) != 0 {
                salio = WaitForSingleObject(handle, 5000) != WAIT_TIMEOUT;
            }
            CloseHandle(handle);
            salio
        }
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

    #[cfg(windows)]
    #[test]
    fn detecta_y_cierra_procesos_con_cwd_en_la_carpeta() {
        use std::process::{Command as Cmd, Stdio};
        // Se usa ping porque un .exe copiado no bloquearía la carpeta.
        let base = std::env::temp_dir().join(format!("laucraft-cwd-{}", std::process::id()));
        let carpeta = base.join("app");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&carpeta).unwrap();

        let mut hijos = Vec::new();
        let mut lanzar = |programa: &str| {
            let mut cmd = Cmd::new(programa);
            cmd.args(["/k", "ping -n 30 127.0.0.1 >nul"])
                .current_dir(&carpeta)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x0800_0000);
            }
            let hijo = cmd.spawn().unwrap();
            let pid = hijo.id();
            hijos.push(hijo);
            pid
        };
        let pid64 = lanzar("cmd.exe");
        let pid32 = if std::path::Path::new(r"C:\Windows\SysWOW64\cmd.exe").exists() {
            Some(lanzar(r"C:\Windows\SysWOW64\cmd.exe"))
        } else {
            None
        };

        // Dar tiempo a que el proceso arranque y fije su directorio.
        let mut encontrados = Vec::new();
        for _ in 0..20 {
            encontrados = procesos_bajo(&carpeta).unwrap_or_default();
            let tiene64 = encontrados.iter().any(|p| p.pid == pid64);
            let tiene32 = pid32
                .map(|pid| encontrados.iter().any(|p| p.pid == pid))
                .unwrap_or(true);
            if tiene64 && tiene32 {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        assert!(
            encontrados.iter().any(|p| p.pid == pid64),
            "no se detectó cmd.exe de 64 bits con CWD en la carpeta: {encontrados:?}"
        );
        if let Some(pid) = pid32 {
            assert!(
                encontrados.iter().any(|p| p.pid == pid),
                "no se detectó cmd.exe de 32 bits (WOW64) con CWD en la carpeta: {encontrados:?}"
            );
        }

        // Al terminar los procesos, la carpeta deja de estar en uso. Se repite
        // por si cmd alcanzó a lanzar un hijo (ping) con la carpeta como CWD.
        let mut restantes = Vec::new();
        for _ in 0..30 {
            restantes = procesos_bajo(&carpeta).unwrap_or_default();
            if restantes.is_empty() {
                break;
            }
            for p in &restantes {
                terminar_proceso(p.pid);
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        assert!(restantes.is_empty(), "quedaron procesos: {restantes:?}");
        std::fs::rename(&carpeta, base.join("app-renombrada"))
            .expect("la carpeta debería poder renombrarse tras cerrar los procesos");

        for mut h in hijos {
            let _ = h.kill();
            let _ = h.wait();
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn quita_el_prefijo_verbatim_de_windows() {
        assert_eq!(
            ruta_sin_verbatim(Path::new(r"\\?\C:\Users\Admin\Laucraft\apps\x.cmd")),
            PathBuf::from(r"C:\Users\Admin\Laucraft\apps\x.cmd")
        );
        assert_eq!(
            ruta_sin_verbatim(Path::new(r"\\?\UNC\servidor\recurso\x.cmd")),
            PathBuf::from(r"\\servidor\recurso\x.cmd")
        );
        assert_eq!(
            ruta_sin_verbatim(Path::new(r"C:\normal\x.cmd")),
            PathBuf::from(r"C:\normal\x.cmd")
        );
    }

    #[cfg(windows)]
    #[test]
    fn lanza_un_cmd_con_la_ruta_normal_y_espacios() {
        let base = std::env::temp_dir().join(format!("laucraft lanzar {}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(&base).unwrap();
        let script = base.join("hola.cmd");
        std::fs::write(
            &script,
            "@echo off\r\necho hola> \"%~dp0salida.txt\"\r\nexit /b 0\r\n",
        )
        .unwrap();
        let raiz = base.canonicalize().unwrap();
        let programa = script.canonicalize().unwrap();
        let estado = std::process::Command::new("cmd")
            .arg("/C")
            .arg(ruta_sin_verbatim(&programa))
            .current_dir(ruta_sin_verbatim(&raiz))
            .status()
            .unwrap();
        assert!(estado.success(), "cmd terminó con {estado:?}");
        assert_eq!(
            std::fs::read_to_string(base.join("salida.txt"))
                .unwrap()
                .trim(),
            "hola"
        );
        let _ = std::fs::remove_dir_all(&base);
    }
}
