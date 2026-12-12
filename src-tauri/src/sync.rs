// Revisión del catálogo en segundo plano y tarea programada de Windows.
//
// La app abierta revisa desde el frontend. Esta pieza cubre el caso de la app
// cerrada: una tarea programada ejecuta `Laucraft.exe --background-check`,
// actualiza la copia firmada del catálogo y deja anotadas las novedades para
// mostrarlas la próxima vez que se abra Laucraft. Nunca instala nada.

use std::collections::BTreeMap;
use std::process::Command;

use serde::{Deserialize, Serialize};

use crate::catalog::{self, Catalogo};
use crate::install;
use crate::paths;

const NOMBRE_TAREA: &str = "LaucraftCatalogo";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Novedad {
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    pub to: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct Novedades {
    #[serde(default)]
    pub nuevos: Vec<Novedad>,
    #[serde(default)]
    pub actualizaciones: Vec<Novedad>,
    #[serde(default)]
    pub offline: bool,
}

impl Novedades {
    pub fn hay(&self) -> bool {
        !self.nuevos.is_empty() || !self.actualizaciones.is_empty()
    }

    /// Une dos listas sin repetir proyectos. Si un proyecto aparece en ambas,
    /// gana la novedad más reciente.
    fn fusionar(&mut self, otra: Novedades) {
        for nuevo in otra.nuevos {
            if !self.nuevos.iter().any(|n| n.id == nuevo.id) {
                self.nuevos.push(nuevo);
            }
        }
        for actualizacion in otra.actualizaciones {
            self.actualizaciones.retain(|a| a.id != actualizacion.id);
            self.actualizaciones.push(actualizacion);
        }
    }
}

fn version_mayor(instalada: &str, publicada: &str) -> bool {
    match (
        semver::Version::parse(instalada.trim_start_matches('v')),
        semver::Version::parse(publicada.trim_start_matches('v')),
    ) {
        (Ok(a), Ok(b)) => b > a,
        _ => publicada != instalada,
    }
}

fn comparar(
    anterior: Option<&Catalogo>,
    nuevo: &Catalogo,
    instalados: &install::MapaInstalados,
) -> Novedades {
    let mut novedades = Novedades::default();
    let previos: BTreeMap<&str, &str> = anterior
        .map(|c| {
            c.items
                .iter()
                .map(|i| (i.id.as_str(), i.version.as_str()))
                .collect()
        })
        .unwrap_or_default();

    for item in &nuevo.items {
        match previos.get(item.id.as_str()) {
            None => {
                // Si no había catálogo anterior, es la primera ejecución: no se
                // avisa de todo el catálogo como si fuera nuevo.
                if anterior.is_some() {
                    novedades.nuevos.push(Novedad {
                        id: item.id.clone(),
                        name: item.name.clone(),
                        from: None,
                        to: item.version.clone(),
                    });
                }
            }
            Some(_) => {
                if let Some(inst) = instalados.get(&item.id) {
                    if version_mayor(&inst.version, &item.version) {
                        novedades.actualizaciones.push(Novedad {
                            id: item.id.clone(),
                            name: item.name.clone(),
                            from: Some(inst.version.clone()),
                            to: item.version.clone(),
                        });
                    }
                }
            }
        }
    }
    novedades
}

/// Revisa el catálogo sin abrir ninguna ventana y guarda las novedades.
/// La ejecuta la tarea programada de Windows con `--background-check`.
pub async fn revisar_en_segundo_plano() -> Result<(), String> {
    let anterior = catalog::leer_copia().ok().map(|(catalogo, _)| catalogo);
    let cliente = catalog::cliente_catalogo()?;
    let respuesta = catalog::load(&cliente, false).await?;
    if respuesta.offline || respuesta.not_modified {
        return Ok(());
    }
    let instalados = install::leer_instalados().unwrap_or_default();
    let novedades = comparar(anterior.as_ref(), &respuesta.catalog, &instalados);
    if novedades.hay() {
        guardar_pendientes(novedades)?;
    }
    Ok(())
}

fn guardar_pendientes(nuevas: Novedades) -> Result<(), String> {
    let mut acumuladas = leer_pendientes().unwrap_or_default();
    acumuladas.fusionar(nuevas);
    paths::ensure_dirs()?;
    let texto = serde_json::to_vec_pretty(&acumuladas)
        .map_err(|e| format!("No se pudieron guardar las novedades: {e}"))?;
    paths::write_atomic(&paths::pending_notices_file(), &texto)
}

fn leer_pendientes() -> Option<Novedades> {
    let texto = std::fs::read_to_string(paths::pending_notices_file()).ok()?;
    serde_json::from_str(&texto).ok()
}

/// Devuelve las novedades pendientes y borra el archivo para no repetirlas.
pub fn tomar_pendientes() -> Option<Novedades> {
    let pendientes = leer_pendientes()?;
    let _ = std::fs::remove_file(paths::pending_notices_file());
    Some(pendientes)
}

/// Crea o elimina la tarea programada que revisa el catálogo con la app cerrada.
#[cfg(windows)]
pub fn configurar_tarea(activar: bool) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    if !activar {
        let salida = Command::new("schtasks")
            .args(["/Delete", "/F", "/TN", NOMBRE_TAREA])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map_err(|e| format!("No se pudo consultar la tarea programada: {e}"))?;
        // Si no existía, no es un error para el usuario.
        if !salida.status.success() {
            let texto = String::from_utf8_lossy(&salida.stderr);
            if !texto.to_lowercase().contains("no existe")
                && !texto.to_lowercase().contains("cannot find")
            {
                return Err(format!(
                    "No se pudo quitar la revisión en segundo plano: {}",
                    texto.trim()
                ));
            }
        }
        return Ok(());
    }

    let exe = std::env::current_exe()
        .map_err(|e| format!("No se pudo ubicar Laucraft.exe: {e}"))?;
    let comando = format!("\"{}\" --background-check", exe.display());
    let salida = Command::new("schtasks")
        .args([
            "/Create",
            "/F",
            "/SC",
            "HOURLY",
            "/MO",
            "6",
            "/RL",
            "LIMITED",
            "/TN",
            NOMBRE_TAREA,
            "/TR",
            &comando,
        ])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .map_err(|e| format!("No se pudo crear la tarea programada: {e}"))?;
    if !salida.status.success() {
        return Err(format!(
            "Windows rechazó la tarea programada: {}",
            String::from_utf8_lossy(&salida.stderr).trim()
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn configurar_tarea(_activar: bool) -> Result<(), String> {
    Err("La revisión en segundo plano solo está disponible en Windows.".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::{Catalogo, ItemCatalogo};

    fn item(id: &str, version: &str) -> ItemCatalogo {
        ItemCatalogo {
            id: id.to_string(),
            name: id.to_string(),
            description: String::new(),
            icon: None,
            category: "app".to_string(),
            version: version.to_string(),
            download: "https://example.com/x.zip".to_string(),
            sha256: "0".repeat(64),
            install_type: "zip".to_string(),
            launch: None,
            requirements: vec![],
            changelog: String::new(),
            author: None,
            size: None,
            updated_at: None,
            scripts: vec![],
        }
    }

    fn catalogo(items: Vec<ItemCatalogo>) -> Catalogo {
        Catalogo {
            schema: 1,
            updated_at: "2026-01-01T00:00:00Z".to_string(),
            items,
        }
    }

    #[test]
    fn detecta_nuevos_y_actualizaciones() {
        let anterior = catalogo(vec![item("a", "1.0.0"), item("b", "1.0.0")]);
        let nuevo = catalogo(vec![item("a", "1.1.0"), item("b", "1.0.0"), item("c", "1.0.0")]);
        let mut instalados = install::MapaInstalados::new();
        instalados.insert(
            "a".to_string(),
            install::Instalado {
                version: "1.0.0".to_string(),
                path: "x".to_string(),
                installed_at: "x".to_string(),
                install_type: "zip".to_string(),
                launch: None,
                previous_version: None,
                previous_path: None,
            },
        );
        let n = comparar(Some(&anterior), &nuevo, &instalados);
        assert_eq!(n.nuevos.len(), 1);
        assert_eq!(n.nuevos[0].id, "c");
        assert_eq!(n.actualizaciones.len(), 1);
        assert_eq!(n.actualizaciones[0].to, "1.1.0");
    }

    #[test]
    fn primera_ejecucion_no_avisa_todo() {
        let nuevo = catalogo(vec![item("a", "1.0.0")]);
        let n = comparar(None, &nuevo, &install::MapaInstalados::new());
        assert!(!n.hay());
    }

    #[test]
    fn versiones_con_prerelease_se_ordenan() {
        assert!(version_mayor("1.0.0-beta", "1.0.0"));
        assert!(!version_mayor("1.0.0", "1.0.0-beta"));
        assert!(version_mayor("v1.2.3", "1.3.0"));
        assert!(!version_mayor("1.3.0", "1.3.0"));
    }

    #[test]
    fn fusiona_sin_repetir() {
        let mut a = Novedades {
            nuevos: vec![Novedad {
                id: "x".into(),
                name: "X".into(),
                from: None,
                to: "1.0.0".into(),
            }],
            ..Default::default()
        };
        let b = Novedades {
            nuevos: vec![
                Novedad {
                    id: "x".into(),
                    name: "X".into(),
                    from: None,
                    to: "1.0.0".into(),
                },
                Novedad {
                    id: "y".into(),
                    name: "Y".into(),
                    from: None,
                    to: "1.0.0".into(),
                },
            ],
            ..Default::default()
        };
        a.fusionar(b);
        assert_eq!(a.nuevos.len(), 2);
    }
}
