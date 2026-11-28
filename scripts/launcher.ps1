$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$ProjectDir = Split-Path -Parent $PSScriptRoot
$RuntimeDir = Join-Path $ProjectDir 'runtime'
$PortableNodeDir = Join-Path $RuntimeDir 'node'
$PortableNodeExe = Join-Path $PortableNodeDir 'node.exe'
$ShortcutMarker = Join-Path $ProjectDir '.shortcut_created'
$Port = if ($env:PORT) { $env:PORT } else { '3000' }
$AppUrl = "http://localhost:$Port"
$HealthUrl = "http://127.0.0.1:$Port/health"
$RestartExitCode = 75

Set-Location $ProjectDir

function Test-ServerRunning {
  try {
    $resp = Invoke-WebRequest -Uri $HealthUrl -UseBasicParsing -TimeoutSec 2
    return ($resp.StatusCode -eq 200)
  } catch {
    return $false
  }
}

function Open-AppWindow {
  $edgeCandidates = @(
    "$env:ProgramFiles (x86)\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
  )
  $chromeCandidates = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "$env:ProgramFiles (x86)\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
  )

  foreach ($browser in ($edgeCandidates + $chromeCandidates)) {
    if (Test-Path $browser) {
      Start-Process -FilePath $browser -ArgumentList "--app=$AppUrl" | Out-Null
      return
    }
  }

  Start-Process $AppUrl | Out-Null
}

function Ensure-DesktopShortcut {
  if (Test-Path $ShortcutMarker) {
    return
  }

  try {
    $desktop = [Environment]::GetFolderPath('Desktop')
    $lnkPath = Join-Path $desktop 'WhatsApp Barra Deslizable.lnk'
    $batPath = Join-Path $ProjectDir 'Iniciar WhatsApp.bat'

    if (-not (Test-Path $lnkPath)) {
      $shell = New-Object -ComObject WScript.Shell
      $shortcut = $shell.CreateShortcut($lnkPath)
      $shortcut.TargetPath = $batPath
      $shortcut.WorkingDirectory = $ProjectDir
      $shortcut.WindowStyle = 7
      $shortcut.Description = 'WhatsApp Barra Deslizable (local)'
      $shortcut.Save()
      Write-Host '[Lanzador] Acceso directo creado en el Escritorio.' -ForegroundColor Green
    }

    Set-Content -Path $ShortcutMarker -Value 'ok' -Encoding ASCII
  } catch {
    # No interrumpir el arranque si no se puede crear el acceso directo
  }
}

function Resolve-OrInstallPortableNode {
  if (Test-Path $PortableNodeExe) {
    return $PortableNodeExe
  }

  $systemNode = Join-Path $env:ProgramFiles 'nodejs\node.exe'
  if (Test-Path $systemNode) {
    return $systemNode
  }

  $pathNode = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($pathNode) {
    return $pathNode.Source
  }

  Write-Host '[Lanzador] Node.js no detectado. Descargando version portable (sin permisos de administrador)...' -ForegroundColor Cyan

  $nodeVersion = 'v22.14.0'
  try {
    $releases = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -TimeoutSec 10
    $lts = $releases | Where-Object { $_.lts -ne $false } | Select-Object -First 1
    if ($lts -and $lts.version) {
      $nodeVersion = $lts.version
    }
  } catch {
    # Usar version LTS de respaldo
  }

  $zipName = "node-$nodeVersion-win-x64.zip"
  $downloadUrl = "https://nodejs.org/dist/$nodeVersion/$zipName"
  $zipPath = Join-Path $RuntimeDir $zipName
  $extractTmp = Join-Path $RuntimeDir 'extract_tmp'

  New-Item -ItemType Directory -Force -Path $RuntimeDir | Out-Null
  if (Test-Path $extractTmp) {
    Remove-Item -Recurse -Force $extractTmp
  }

  Write-Host "[Lanzador] Descargando Node.js $nodeVersion portable..."
  Invoke-WebRequest -Uri $downloadUrl -OutFile $zipPath -UseBasicParsing

  Write-Host '[Lanzador] Descomprimiendo Node.js portable...'
  Expand-Archive -LiteralPath $zipPath -DestinationPath $extractTmp -Force

  $innerFolder = Get-ChildItem -Path $extractTmp -Directory | Select-Object -First 1
  if (-not $innerFolder) {
    throw 'No se pudo extraer Node.js portable.'
  }

  if (Test-Path $PortableNodeDir) {
    Remove-Item -Recurse -Force $PortableNodeDir
  }
  Move-Item -Path $innerFolder.FullName -Destination $PortableNodeDir
  Remove-Item -Force $zipPath -ErrorAction SilentlyContinue
  Remove-Item -Recurse -Force $extractTmp -ErrorAction SilentlyContinue

  Write-Host "[Lanzador] Node.js $nodeVersion portable instalado en runtime\node." -ForegroundColor Green
  return $PortableNodeExe
}

function Ensure-Dependencies($NodeExe) {
  $nodeModulesDir = Join-Path $ProjectDir 'node_modules'
  if (Test-Path $nodeModulesDir) {
    return
  }

  $nodeDir = Split-Path -Parent $NodeExe
  $npmCmd = Join-Path $nodeDir 'npm.cmd'
  $env:Path = "$nodeDir;$env:Path"

  Write-Host '[Lanzador] Instalando dependencias por primera vez (solo toma unos segundos)...' -ForegroundColor Cyan
  if (Test-Path $npmCmd) {
    & $npmCmd install --omit=dev --no-audit --no-fund
  } else {
    & npm.cmd install --omit=dev --no-audit --no-fund
  }

  if ($LASTEXITCODE -ne 0) {
    throw 'Error al instalar las dependencias del proyecto.'
  }
}

function Start-BrowserWhenReady {
  $waitScript = @"
for (`$i = 0; `$i -lt 30; `$i++) {
  try {
    `$r = Invoke-WebRequest -Uri '$HealthUrl' -UseBasicParsing -TimeoutSec 1
    if (`$r.StatusCode -eq 200) { break }
  } catch {}
  Start-Sleep -Milliseconds 500
}
`$candidates = @(
  "`$env:ProgramFiles (x86)\Microsoft\Edge\Application\msedge.exe",
  "`$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "`$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "`$env:ProgramFiles (x86)\Google\Chrome\Application\chrome.exe",
  "`$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
)
`$opened = `$false
foreach (`$b in `$candidates) {
  if (Test-Path `$b) {
    Start-Process -FilePath `$b -ArgumentList '--app=$AppUrl' | Out-Null
    `$opened = `$true
    break
  }
}
if (-not `$opened) { Start-Process '$AppUrl' | Out-Null }
"@

  Start-Process -FilePath 'powershell.exe' `
    -ArgumentList @('-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-Command', $waitScript) `
    -WindowStyle Hidden | Out-Null
}

try {
  Ensure-DesktopShortcut

  if (Test-ServerRunning) {
    Write-Host '[Lanzador] El servidor ya estaba activo. Abriendo ventana...' -ForegroundColor Green
    Open-AppWindow
    exit 0
  }

  $nodeExe = Resolve-OrInstallPortableNode
  $nodeDir = Split-Path -Parent $nodeExe
  $env:Path = "$nodeDir;$env:Path"

  Ensure-Dependencies -NodeExe $nodeExe
  Start-BrowserWhenReady

  $env:LAUNCHED_BY_WRAPPER = '1'

  while ($true) {
    & $nodeExe (Join-Path $ProjectDir 'server.js')
    $exitCode = $LASTEXITCODE

    if ($exitCode -eq $RestartExitCode) {
      Write-Host '[Lanzador] Actualizacion aplicada. Reiniciando aplicacion...' -ForegroundColor Green
      Start-Sleep -Seconds 1
      continue
    }

    if ($exitCode -ne 0) {
      Write-Host "[Lanzador] El servidor se detuvo con codigo $exitCode." -ForegroundColor Yellow
      Read-Host 'Presiona Enter para cerrar'
    }
    break
  }
} catch {
  Write-Host "[Lanzador] Error: $($_.Exception.Message)" -ForegroundColor Red
  Read-Host 'Presiona Enter para cerrar'
  exit 1
}
