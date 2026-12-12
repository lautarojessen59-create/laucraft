# Evalúa una expresión en la WebView de Laucraft a través del puerto de depuración.
# Uso: powershell -File tools\cdp-eval.ps1 -Expression "document.title" [-Port 9223]
param(
    [Parameter(Mandatory = $true)][string]$Expression,
    [int]$Port = 9223,
    [string]$Filtro = "localhost:1420"
)
$ErrorActionPreference = "Stop"
$paginas = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/json" -TimeoutSec 5
$pagina = $paginas | Where-Object { $_.url -like "*$Filtro*" } | Select-Object -First 1
if (-not $pagina) { throw "No hay una pestaña que coincida con $Filtro" }

$ws = New-Object System.Net.WebSockets.ClientWebSocket
$ct = [System.Threading.CancellationToken]::None
$ws.ConnectAsync([Uri]$pagina.webSocketDebuggerUrl, $ct).Wait(5000) | Out-Null

$mensaje = @{
    id = 1
    method = "Runtime.evaluate"
    params = @{
        expression = $Expression
        returnByValue = $true
        awaitPromise = $true
    }
} | ConvertTo-Json -Compress -Depth 8

$bytes = [System.Text.Encoding]::UTF8.GetBytes($mensaje)
$segmento = New-Object System.ArraySegment[byte] -ArgumentList @(,$bytes)
$ws.SendAsync($segmento, [System.Net.WebSockets.WebSocketMessageType]::Text, $true, $ct).Wait(5000) | Out-Null

$buffer = New-Object byte[] 65536
while ($true) {
    $recibir = $ws.ReceiveAsync((New-Object System.ArraySegment[byte] -ArgumentList @(,$buffer)), $ct)
    $recibir.Wait(10000) | Out-Null
    if ($recibir.Result.MessageType -eq [System.Net.WebSockets.WebSocketMessageType]::Close) { break }
    $texto = [System.Text.Encoding]::UTF8.GetString($buffer, 0, $recibir.Result.Count)
    $obj = $texto | ConvertFrom-Json
    if ($obj.id -eq 1) {
        if ($obj.result.exceptionDetails) {
            Write-Output ($obj.result.exceptionDetails | ConvertTo-Json -Depth 8)
        } else {
            $valor = $obj.result.result.value
            if ($null -eq $valor) { Write-Output "null" }
            else { Write-Output ($valor | ConvertTo-Json -Depth 20) }
        }
        break
    }
}
$ws.Dispose()
