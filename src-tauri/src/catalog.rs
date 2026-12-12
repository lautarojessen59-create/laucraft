// Catálogo remoto firmado.
//
// Flujo:
//   1. Se consulta catalog.json con ETag / If-Modified-Since (consulta liviana).
//   2. Si cambió, se descarga también catalog.json.sig.
//   3. Se verifica la firma Ed25519 sobre los bytes exactos del catálogo.
//   4. Se valida el contenido y se guarda una copia local.
//   5. Si la red falla, se usa la copia local verificando la firma otra vez.

use base64::{engine::general_purpose::STANDARD, Engine};
use ed25519_dalek::{Signature, VerifyingKey};
use reqwest::header::{ETAG, IF_MODIFIED_SINCE, IF_NONE_MATCH, LAST_MODIFIED};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::time::Duration;

use crate::paths;

/// Catálogo oficial publicado en el repositorio `laucraft-catalog`.
pub const DEFAULT_CATALOG_URL: &str =
    "https://raw.githubusercontent.com/lautarojessen59-create/laucraft-catalog/main/catalog.json";

const PUBLIC_KEY_B64: &str = include_str!("../catalog_pubkey.txt");
const MAX_CATALOG_BYTES: usize = 8 * 1024 * 1024;
const MAX_SIG_BYTES: usize = 4096;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Catalogo {
    pub schema: u32,
    pub updated_at: String,
    pub items: Vec<ItemCatalogo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ItemCatalogo {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default = "categoria_por_defecto")]
    pub category: String,
    pub version: String,
    pub download: String,
    pub sha256: String,
    #[serde(default = "tipo_por_defecto")]
    pub install_type: String,
    #[serde(default)]
    pub launch: Option<String>,
    #[serde(default)]
    pub requirements: Vec<String>,
    #[serde(default)]
    pub changelog: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub size: Option<u64>,
    #[serde(default)]
    pub updated_at: Option<String>,
    #[serde(default)]
    pub scripts: Vec<String>,
}

fn categoria_por_defecto() -> String {
    "app".to_string()
}

fn tipo_por_defecto() -> String {
    "zip".to_string()
}

#[derive(Debug, Clone, Serialize)]
pub struct RespuestaCatalogo {
    pub catalog: Catalogo,
    pub source: String,
    pub offline: bool,
    pub fetched_at: Option<String>,
    /// La consulta condicional respondió 304: no hubo cambios.
    pub not_modified: bool,
    /// Última vez que se consultó el catálogo (aunque no haya cambiado).
    pub checked_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct CatalogMeta {
    #[serde(default)]
    pub etag: Option<String>,
    #[serde(default)]
    pub last_modified: Option<String>,
    #[serde(default)]
    pub checked_at: Option<String>,
}

pub fn catalog_url() -> String {
    std::env::var("LAUCRAFT_CATALOG_URL")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| DEFAULT_CATALOG_URL.to_string())
}

/// Sello único para pedir el catálogo sin la caché del CDN.
fn sello_cache() -> String {
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("t={ms}")
}

fn con_sello(url: &str, sello: Option<&str>) -> String {
    match sello {
        None => url.to_string(),
        Some(q) if url.contains('?') => format!("{url}&{q}"),
        Some(q) => format!("{url}?{q}"),
    }
}

/// Cliente para el catálogo: consultas chicas, con tiempo máximo acotado.
pub fn cliente_catalogo() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(concat!("Laucraft/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(|e| format!("No se pudo preparar la conexión: {e}"))
}

/// Cliente para descargar paquetes: sin tiempo total, porque un ZIP puede
/// tardar varios minutos. Solo se limita la conexión y la inactividad.
pub fn cliente_descarga() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(concat!("Laucraft/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| format!("No se pudo preparar la conexión de descarga: {e}"))
}

/// Descarga, verifica y valida el catálogo. Si no hay red, usa la copia local.
/// Con `forzar`, salta la consulta condicional y evita la caché del CDN.
pub async fn load(cliente: &reqwest::Client, forzar: bool) -> Result<RespuestaCatalogo, String> {
    let url = catalog_url();

    match descargar(cliente, &url, forzar).await {
        Ok(Descarga::Nuevo {
            bytes,
            firma,
            catalogo,
            etag,
            last_modified,
        }) => {
            if let Err(e) = guardar_copia(&bytes, &firma) {
                // La copia es una comodidad: no invalida el catálogo ya verificado.
                eprintln!("Aviso: no se pudo guardar la copia del catálogo: {e}");
            }
            let meta = CatalogMeta {
                etag,
                last_modified,
                checked_at: Some(paths::now_iso()),
            };
            let _ = guardar_meta(&meta);
            Ok(RespuestaCatalogo {
                catalog: catalogo,
                source: "remote".to_string(),
                offline: false,
                fetched_at: Some(paths::now_iso()),
                not_modified: false,
                checked_at: meta.checked_at,
            })
        }
        Ok(Descarga::SinCambios) => {
            let mut meta = leer_meta();
            meta.checked_at = Some(paths::now_iso());
            let _ = guardar_meta(&meta);
            match leer_copia() {
                Ok((catalogo, fecha)) => Ok(RespuestaCatalogo {
                    catalog: catalogo,
                    source: "cache".to_string(),
                    offline: false,
                    fetched_at: Some(fecha),
                    not_modified: true,
                    checked_at: meta.checked_at,
                }),
                Err(error_copia) => Err(format!(
                    "El catálogo no cambió, pero la copia local no es válida ({error_copia})."
                )),
            }
        }
        Err(error_remoto) => match leer_copia() {
            Ok((catalogo, fecha)) => Ok(RespuestaCatalogo {
                catalog: catalogo,
                source: "cache".to_string(),
                offline: true,
                fetched_at: Some(fecha.clone()),
                not_modified: false,
                checked_at: Some(fecha),
            }),
            Err(error_copia) => Err(format!(
                "No se pudo descargar el catálogo ({error_remoto}) y tampoco hay una copia guardada válida ({error_copia})."
            )),
        },
    }
}

/// Devuelve el ítem para instalar. Primero usa la copia verificada; si la
/// versión pedida no coincide, vuelve a descargar el catálogo.
pub async fn item_para_instalar(
    cliente: &reqwest::Client,
    id: &str,
    version: Option<&str>,
) -> Result<ItemCatalogo, String> {
    if let Ok((catalogo, _)) = leer_copia() {
        if let Some(item) = catalogo.items.into_iter().find(|i| i.id == id) {
            let coincide = version.map(|v| v == item.version).unwrap_or(true);
            if coincide {
                return Ok(item);
            }
        }
    }

    let url = catalog_url();
    let (bytes, firma, catalogo) = match descargar(cliente, &url, true).await? {
        Descarga::Nuevo {
            bytes,
            firma,
            catalogo,
            etag,
            last_modified,
        } => {
            let _ = guardar_meta(&CatalogMeta {
                etag,
                last_modified,
                checked_at: Some(paths::now_iso()),
            });
            (bytes, firma, catalogo)
        }
        Descarga::SinCambios => {
            let (catalogo, _) = leer_copia()?;
            let item = catalogo
                .items
                .into_iter()
                .find(|i| i.id == id)
                .ok_or_else(|| format!("El catálogo no contiene el proyecto «{id}»."))?;
            return Ok(item);
        }
    };
    let _ = guardar_copia(&bytes, &firma);
    let item = catalogo
        .items
        .into_iter()
        .find(|i| i.id == id)
        .ok_or_else(|| format!("El catálogo no contiene el proyecto «{id}»."))?;
    if let Some(v) = version {
        if item.version != v {
            return Err(format!(
                "La versión publicada de «{id}» cambió durante la instalación (se pidió {v}, el catálogo tiene {}). Volvé a intentarlo.",
                item.version
            ));
        }
    }
    Ok(item)
}

enum Descarga {
    Nuevo {
        bytes: Vec<u8>,
        firma: String,
        catalogo: Catalogo,
        etag: Option<String>,
        last_modified: Option<String>,
    },
    SinCambios,
}

async fn descargar(
    cliente: &reqwest::Client,
    url: &str,
    forzar: bool,
) -> Result<Descarga, String> {
    let meta = leer_meta();
    let sello = forzar.then(sello_cache);
    let mut pedido = cliente.get(con_sello(url, sello.as_deref()));

    // La consulta condicional solo tiene sentido sin sello: GitHub responde
    // 304 cuando el recurso no cambió.
    if !forzar {
        if let Some(etag) = meta.etag.as_deref() {
            pedido = pedido.header(IF_NONE_MATCH, etag);
        }
        if let Some(fecha) = meta.last_modified.as_deref() {
            pedido = pedido.header(IF_MODIFIED_SINCE, fecha);
        }
    }

    let respuesta = pedido
        .send()
        .await
        .map_err(|e| format!("error de red al pedir el catálogo: {e}"))?;

    if respuesta.status() == reqwest::StatusCode::NOT_MODIFIED {
        return Ok(Descarga::SinCambios);
    }
    if !respuesta.status().is_success() {
        return Err(format!(
            "el servidor respondió {} al pedir el catálogo",
            respuesta.status()
        ));
    }

    let etag = respuesta
        .headers()
        .get(ETAG)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let last_modified = respuesta
        .headers()
        .get(LAST_MODIFIED)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    if let Some(largo) = respuesta.content_length() {
        if largo as usize > MAX_CATALOG_BYTES {
            return Err("el catálogo remoto es demasiado grande".to_string());
        }
    }
    let bytes = respuesta
        .bytes()
        .await
        .map_err(|e| format!("error de red al leer el catálogo: {e}"))?
        .to_vec();
    if bytes.len() > MAX_CATALOG_BYTES {
        return Err("el catálogo remoto es demasiado grande".to_string());
    }

    let firma = descargar_firma(
        cliente,
        &con_sello(&format!("{url}.sig"), sello.as_deref()),
    )
    .await?;
    verificar_firma(&bytes, &firma)?;
    let catalogo = parsear_y_validar(&bytes)?;
    Ok(Descarga::Nuevo {
        bytes,
        firma,
        catalogo,
        etag,
        last_modified,
    })
}

async fn descargar_firma(cliente: &reqwest::Client, url: &str) -> Result<String, String> {
    let respuesta = cliente
        .get(url)
        .send()
        .await
        .map_err(|e| format!("error de red al pedir la firma: {e}"))?;
    if !respuesta.status().is_success() {
        return Err(format!(
            "el servidor respondió {} al pedir la firma",
            respuesta.status()
        ));
    }
    let bytes = respuesta
        .bytes()
        .await
        .map_err(|e| format!("error de red al leer la firma: {e}"))?;
    if bytes.len() > MAX_SIG_BYTES {
        return Err("la firma remota es demasiado grande".to_string());
    }
    String::from_utf8(bytes.to_vec()).map_err(|_| "la firma no es texto válido".to_string())
}

fn guardar_copia(bytes: &[u8], firma: &str) -> Result<(), String> {
    paths::ensure_dirs()?;
    paths::write_atomic(&paths::catalog_file(), bytes)?;
    paths::write_atomic(&paths::catalog_sig_file(), firma.trim().as_bytes())?;
    Ok(())
}

pub fn leer_meta() -> CatalogMeta {
    let ruta = paths::catalog_meta_file();
    std::fs::read_to_string(&ruta)
        .ok()
        .and_then(|texto| serde_json::from_str(&texto).ok())
        .unwrap_or_default()
}

fn guardar_meta(meta: &CatalogMeta) -> Result<(), String> {
    paths::ensure_dirs()?;
    let texto = serde_json::to_vec_pretty(meta)
        .map_err(|e| format!("No se pudo serializar la metadata del catálogo: {e}"))?;
    paths::write_atomic(&paths::catalog_meta_file(), &texto)
}

/// Copia verificada del catálogo, sin tocar la red. La usan las tareas en
/// segundo plano y el instalador.
pub fn leer_copia() -> Result<(Catalogo, String), String> {
    let ruta = paths::catalog_file();
    let ruta_firma = paths::catalog_sig_file();
    if !ruta.exists() || !ruta_firma.exists() {
        return Err("no hay copia guardada".to_string());
    }
    let bytes = std::fs::read(&ruta)
        .map_err(|e| format!("no se pudo leer {}: {e}", ruta.display()))?;
    let firma = std::fs::read_to_string(&ruta_firma)
        .map_err(|e| format!("no se pudo leer {}: {e}", ruta_firma.display()))?;
    verificar_firma(&bytes, &firma)?;
    let catalogo = parsear_y_validar(&bytes)?;
    let fecha = std::fs::metadata(&ruta)
        .and_then(|m| m.modified())
        .map(|t| {
            let dt: chrono::DateTime<chrono::Utc> = t.into();
            dt.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
        })
        .unwrap_or_else(|_| paths::now_iso());
    Ok((catalogo, fecha))
}

fn parsear_y_validar(bytes: &[u8]) -> Result<Catalogo, String> {
    let catalogo: Catalogo = serde_json::from_slice(bytes)
        .map_err(|e| format!("el catálogo no es JSON válido: {e}"))?;
    validar(&catalogo)?;
    Ok(catalogo)
}

fn validar(catalogo: &Catalogo) -> Result<(), String> {
    if catalogo.schema != 1 {
        return Err(format!(
            "versión de catálogo no soportada: {}",
            catalogo.schema
        ));
    }
    if catalogo.items.len() > 5000 {
        return Err("el catálogo tiene demasiados ítems".to_string());
    }

    let mut ids = HashSet::new();
    for item in &catalogo.items {
        if !id_valido(&item.id) {
            return Err(format!("identificador no válido en el catálogo: «{}»", item.id));
        }
        if !ids.insert(item.id.as_str()) {
            return Err(format!("identificador repetido en el catálogo: «{}»", item.id));
        }
        if item.name.trim().is_empty() || item.version.trim().is_empty() {
            return Err(format!("el ítem «{}» no tiene nombre o versión", item.id));
        }
        if !matches!(
            item.category.as_str(),
            "app" | "mod" | "herramienta" | "config"
        ) {
            return Err(format!(
                "categoría desconocida en «{}»: {}",
                item.id, item.category
            ));
        }
        if !matches!(
            item.install_type.as_str(),
            "zip" | "script" | "config" | "installer"
        ) {
            return Err(format!(
                "tipo de instalación desconocido en «{}»: {}",
                item.id, item.install_type
            ));
        }
        if !url_descarga_valida(&item.download) {
            return Err(format!(
                "URL de descarga no permitida en «{}»: {}",
                item.id, item.download
            ));
        }
        if item.sha256.len() != 64 || !item.sha256.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err(format!("hash SHA-256 inválido en «{}»", item.id));
        }
        if let Some(icono) = item.icon.as_deref() {
            if !icono.trim().is_empty() && !url_descarga_valida(icono) {
                return Err(format!("icono no permitido en «{}»: {icono}", item.id));
            }
        }
        if let Some(lanzar) = item.launch.as_deref() {
            if !lanzar.trim().is_empty() && paths::safe_relative(lanzar).is_none() {
                return Err(format!("comando de apertura no permitido en «{}»", item.id));
            }
        }
        for script in &item.scripts {
            if paths::safe_relative(script).is_none() {
                return Err(format!("script no permitido en «{}»: {script}", item.id));
            }
        }
    }
    Ok(())
}

fn id_valido(id: &str) -> bool {
    if id.is_empty() || id.len() > 64 || id.starts_with('.') {
        return false;
    }
    let mut caracteres = id.chars();
    let primero = caracteres.next().unwrap_or(' ');
    if !primero.is_ascii_alphanumeric() {
        return false;
    }
    id.chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

fn url_descarga_valida(valor: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(valor) else {
        return false;
    };
    match url.scheme() {
        "https" => true,
        "http" => matches!(
            url.host_str(),
            Some("127.0.0.1") | Some("localhost") | Some("[::1]")
        ),
        _ => false,
    }
}

pub fn verificar_firma(bytes: &[u8], firma_b64: &str) -> Result<(), String> {
    let clave_bytes = STANDARD
        .decode(PUBLIC_KEY_B64.trim())
        .map_err(|_| "la clave pública del catálogo no es base64 válido".to_string())?;
    let clave: [u8; 32] = clave_bytes
        .try_into()
        .map_err(|_| "la clave pública del catálogo no mide 32 bytes".to_string())?;
    let clave = VerifyingKey::from_bytes(&clave)
        .map_err(|_| "la clave pública del catálogo no es válida".to_string())?;
    verificar_con_clave(bytes, firma_b64, &clave)
}

fn verificar_con_clave(
    bytes: &[u8],
    firma_b64: &str,
    clave: &VerifyingKey,
) -> Result<(), String> {
    let firma_bytes = STANDARD
        .decode(firma_b64.trim())
        .map_err(|_| "la firma del catálogo no es base64 válido".to_string())?;
    let firma = Signature::from_slice(&firma_bytes)
        .map_err(|_| "la firma del catálogo no mide 64 bytes".to_string())?;
    clave
        .verify_strict(bytes, &firma)
        .map_err(|_| "LA FIRMA DEL CATÁLOGO NO ES VÁLIDA".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    #[test]
    fn firma_valida_y_detecta_manipulacion() {
        let clave = SigningKey::from_bytes(&[7u8; 32]);
        let publica = clave.verifying_key();
        let datos = br#"{"schema":1,"updated_at":"2026-01-01T00:00:00Z","items":[]}"#;
        let firma = STANDARD.encode(clave.sign(datos).to_bytes());

        assert!(verificar_con_clave(datos, &firma, &publica).is_ok());
        assert!(verificar_con_clave(br#"{"schema":1,"items":[]}"#, &firma, &publica).is_err());
    }

    #[test]
    fn valida_urls_descarga() {
        assert!(url_descarga_valida("https://github.com/a/b/releases/download/v1/x.zip"));
        assert!(url_descarga_valida("http://127.0.0.1:8000/catalog.json"));
        assert!(!url_descarga_valida("http://example.com/x.zip"));
        assert!(!url_descarga_valida("file:///C:/x.zip"));
        assert!(!url_descarga_valida("mock://x.zip"));
    }

    #[test]
    fn rechaza_ids_inseguros() {
        assert!(id_valido("hola-mundo"));
        assert!(id_valido("mod_ejemplo.1"));
        assert!(!id_valido("../fuera"));
        assert!(!id_valido(".oculto"));
        assert!(!id_valido("con espacio"));
    }

    #[test]
    fn agrega_el_sello_sin_romper_la_url() {
        let base = "https://raw.githubusercontent.com/a/b/main/catalog.json";
        assert_eq!(con_sello(base, None), base);
        assert_eq!(con_sello(base, Some("t=123")), format!("{base}?t=123"));
        assert_eq!(
            con_sello(&format!("{base}.sig"), Some("t=9")),
            format!("{base}.sig?t=9")
        );
        assert_eq!(
            con_sello("https://x/catalog.json?ref=main", Some("t=1")),
            "https://x/catalog.json?ref=main&t=1"
        );
    }
}
