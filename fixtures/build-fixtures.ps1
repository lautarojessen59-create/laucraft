# Empaqueta los proyectos de prueba y genera un catálogo local con sus hashes.
# Uso: powershell -ExecutionPolicy Bypass -File fixtures\build-fixtures.ps1
$ErrorActionPreference = "Stop"
$raiz = Split-Path -Parent $PSScriptRoot
$src = Join-Path $PSScriptRoot "src"
$paquetes = Join-Path $PSScriptRoot "packages"
$baseUrl = "http://127.0.0.1:8000/packages"

if (Test-Path $paquetes) { Remove-Item $paquetes -Recurse -Force }
New-Item -ItemType Directory -Path $paquetes | Out-Null

function Crear-Paquete([string]$carpeta, [string]$salida) {
    $origen = Join-Path $src $carpeta
    if (-not (Test-Path $origen)) { throw "Falta la carpeta $origen" }
    $zip = Join-Path $paquetes $salida
    Compress-Archive -Path (Join-Path $origen "*") -DestinationPath $zip -CompressionLevel Optimal
    $bytes = [System.IO.File]::ReadAllBytes($zip)
    $sha = [System.Security.Cryptography.SHA256]::Create().ComputeHash($bytes)
    $hex = ($sha | ForEach-Object { $_.ToString("x2") }) -join ""
    [pscustomobject]@{
        archivo = $zip
        nombre = $salida
        sha256 = $hex
        size = $bytes.Length
    }
}

$hola = Crear-Paquete "hola-mundo" "hola-mundo-1.0.0.zip"
$mod = Crear-Paquete "mod-ejemplo" "mod-ejemplo-1.0.0.zip"
$app10 = Crear-Paquete "app-actualizable-1.0" "app-actualizable-1.0.0.zip"
$app11 = Crear-Paquete "app-actualizable-1.1" "app-actualizable-1.1.0.zip"
$config = Crear-Paquete "config-equipo" "config-equipo-1.0.0.zip"

$ahora = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")

$items = @(
    @{
        id = "hola-mundo"
        name = "Hola Mundo"
        description = "App de prueba mínima para validar el circuito de instalación y apertura."
        category = "app"
        version = "1.0.0"
        download = "$baseUrl/$($hola.nombre)"
        sha256 = $hola.sha256
        install_type = "zip"
        launch = "HolaMundo.bat"
        requirements = @("Windows 10 u 11", "Sin permisos de administrador")
        changelog = "- Primera versión de prueba.`n- Abre una ventana con un saludo."
        author = "Equipo Laucraft"
        size = $hola.size
        updated_at = $ahora
        icon = $null
    },
    @{
        id = "mod-ejemplo"
        name = "Mod Ejemplo"
        description = "Mod de muestra con archivos de configuración y una guía corta."
        category = "mod"
        version = "1.0.0"
        download = "$baseUrl/$($mod.nombre)"
        sha256 = $mod.sha256
        install_type = "zip"
        launch = $null
        requirements = @("El juego base instalado")
        changelog = "- Agrega una configuración de ejemplo.`n- Incluye LEEME.txt con instrucciones."
        author = "Equipo Laucraft"
        size = $mod.size
        updated_at = $ahora
        icon = $null
    },
    @{
        id = "app-actualizable"
        name = "App Actualizable"
        description = "Herramienta de prueba que ya tiene una versión nueva publicada."
        category = "herramienta"
        version = "1.0.0"
        download = "$baseUrl/$($app10.nombre)"
        sha256 = $app10.sha256
        install_type = "zip"
        launch = "AppActualizable.bat"
        requirements = @("Windows 10 u 11")
        changelog = "- Primera versión publicada."
        author = "Equipo Laucraft"
        size = $app10.size
        updated_at = $ahora
        icon = $null
    },
    @{
        id = "config-equipo"
        name = "Config Equipo"
        description = "Configuración compartida de ejemplo, sin ejecutable."
        category = "config"
        version = "1.0.0"
        download = "$baseUrl/$($config.nombre)"
        sha256 = $config.sha256
        install_type = "config"
        launch = $null
        requirements = @()
        changelog = "- Configuración inicial del equipo."
        author = "Equipo Laucraft"
        size = $config.size
        updated_at = $ahora
        icon = $null
    }
)

$catalogo = @{
    schema = 1
    updated_at = $ahora
    items = $items
}

$json = $catalogo | ConvertTo-Json -Depth 8
[System.IO.File]::WriteAllText((Join-Path $PSScriptRoot "catalog.unsigned.json"), $json, (New-Object System.Text.UTF8Encoding($false)))

Write-Output "Paquetes:"
Get-ChildItem $paquetes | ForEach-Object { Write-Output ("  {0}  {1} bytes" -f $_.Name, $_.Length) }
Write-Output ("Catalogo: {0}" -f (Join-Path $PSScriptRoot "catalog.unsigned.json"))
Write-Output ("Version nueva disponible para prueba: app-actualizable 1.1.0 ({0})" -f $app11.nombre)
