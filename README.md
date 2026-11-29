# WhatsApp Barra Deslizable

Cliente web personal y ligero de WhatsApp para ejecución estrictamente local (`localhost`), diseñado específicamente para trabajar cómodamente en **modo pantalla dividida (Split Screen)** de Windows 11 (`360px` a `650px` de ancho).

## Características principales

- **Sin base de datos:** historial reciente en memoria RAM (hasta 200 mensajes activos por chat, paginados de 30 en 30, y lista de chats paginada de 15 en 15) con respaldo ligero en `session_cache.json` (últimos 50 mensajes por chat, sin guardar imágenes Base64 pesadas) para arrancar al instante tras reiniciar.
- **Sincronización de historial estilo WhatsApp Web:** utiliza perfil `['Windows', 'Chrome', ...]` (`Browsers.windows('Chrome')`) con `syncFullHistory: true` para recibir conversaciones previas, contactos, nombres de grupos e historial bajo demanda al hacer scroll hacia arriba.
- **Resolución inteligente de contactos (`@lid` + agenda):** cruza identificadores `@lid` y `@s.whatsapp.net`, priorizando siempre el nombre guardado en tu agenda sobre `verifiedName`, `pushName` o el número formateado limpio.
- **Buscador global y caché de sesión:** filtra chats directamente en memoria completa del backend (`chats:search`) sin limitarse a los primeros 15 chats visibles en pantalla.
- **Galería multimedia, álbumes y visor interactivo:** agrupa ráfagas de imágenes consecutivas en cuadrículas estilo álbum `2×2`, descarga imágenes bajo demanda con miniatura progresiva y ofrece un *lightbox* cronológico con **zoom interactivo (`1x`–`4x`, rueda del ratón, doble clic, controles `+` / `−` / `100%`)** y **arrastre (*pan*)**.
- **Persistencia local mínima y segura:** las credenciales (`auth_info_baileys/`) y el caché (`session_cache.json`) permanecen únicamente en tu equipo y están excluidos de Git.
- **Auto-actualización integrada desde GitHub:** detecta nuevas versiones publicadas en `main` y actualiza el código desde la interfaz sin borrar `auth_info_baileys/` ni `session_cache.json`.
- **Interfaz responsiva oscura:** CSS Grid nativo sin frameworks pesados ni CDNs externos, optimizada para ventanas de `360px` a `650px` sin scroll horizontal.

---

## Instalación rápida en Windows 11 (usuarios finales, sin Git)

Pensado para configurar la app en ~2 minutos desde **PowerShell** (por ejemplo, conectándote por AnyDesk / TeamViewer) en una PC sin Git ni Git Bash. Al terminar, el usuario solo hará doble clic en el ícono **WhatsApp** de su Escritorio.

> **Importante (Windows Smart App Control / MOTW):**  
> Este proyecto **no incluye archivos `.bat`, `.cmd` ni `.vbs`** descargados de internet para evitar bloqueos por *Mark of the Web*. Todo se ejecuta directamente con el binario oficial firmado de `node.exe` y Edge/Chrome.

### 1. Instalar Node.js LTS (si la PC aún no lo tiene)
Abre **PowerShell** (`Win + X` → *Terminal* o *Windows PowerShell*) y ejecuta:

```powershell
winget install -e --id OpenJS.NodeJS.LTS --accept-package-agreements --accept-source-agreements
```

*(No necesitas cerrar PowerShell; los siguientes pasos detectan automáticamente `C:\Program Files\nodejs`.)*

### 2. Descargar la app e instalar dependencias (todo en un bloque, sin permisos de Administrador)
Copia y pega este bloque completo en PowerShell para descargar `main`, instalar dependencias de producción, configurar el arranque automático oculto (en la carpeta **Inicio** del usuario, sin requerir Administrador), encender el servidor y crear el ícono **WhatsApp** en el Escritorio (compatible con Escritorio en OneDrive):

```powershell
$dest = "$env:LOCALAPPDATA\WhatsAppLocal"
$zip = "$env:TEMP\wa-barra-deslizable.zip"
$tmp = "$env:TEMP\wa-barra-extract"

# 1) Descargar la versión actual desde main (sin Git ni marca MOTW)
Invoke-WebRequest "https://github.com/ITN36/Whatsapp-Barra-Deslizable/archive/refs/heads/main.zip" -OutFile $zip
Expand-Archive -Path $zip -DestinationPath $tmp -Force
New-Item -ItemType Directory -Path $dest -Force | Out-Null
Get-ChildItem -Force "$tmp\Whatsapp-Barra-Deslizable-main" | Copy-Item -Destination $dest -Recurse -Force
Remove-Item $zip, $tmp -Recurse -Force

# 2) Detectar Node.js e instalar dependencias de producción
$nodeExe = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $nodeExe) { $nodeExe = "C:\Program Files\nodejs\node.exe" }
if (-not (Test-Path $nodeExe)) { throw "No se encontró node.exe. Verifica la instalación de Node.js." }
$npmCmd = Join-Path (Split-Path $nodeExe) "npm.cmd"

Set-Location $dest
& $npmCmd install --omit=dev --no-audit --no-fund

# 3) Configurar arranque automático en segundo plano (carpeta Inicio del usuario, sin Admin)
$shell = New-Object -ComObject WScript.Shell
$startup = $shell.SpecialFolders.Item("Startup")
if (-not $startup) { $startup = "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup" }
New-Item -ItemType Directory -Path $startup -Force | Out-Null

$safeNode = $nodeExe -replace "'", "''"
$safeDest = $dest -replace "'", "''"
$startupLink = $shell.CreateShortcut((Join-Path $startup "WhatsAppLocalServer.lnk"))
$startupLink.TargetPath = "C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"
$startupLink.Arguments = "-NoProfile -WindowStyle Hidden -Command `"Start-Process -FilePath '$safeNode' -ArgumentList 'server.js' -WorkingDirectory '$safeDest' -WindowStyle Hidden`""
$startupLink.WorkingDirectory = $dest
$startupLink.WindowStyle = 7
$startupLink.Save()

# 4) Crear acceso directo limpio en el Escritorio (modo ventana sin pestañas)
$desktop = $shell.SpecialFolders.Item("Desktop")
if (-not $desktop) { $desktop = [Environment]::GetFolderPath("Desktop") }
if (-not $desktop) { $desktop = "$env:USERPROFILE\Desktop" }

$edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
$chrome = "C:\Program Files\Google\Chrome\Application\chrome.exe"
$browser = if (Test-Path $edge) { $edge } elseif (Test-Path $chrome) { $chrome } else { $null }

$shortcut = $shell.CreateShortcut((Join-Path $desktop "WhatsApp.lnk"))
if ($browser) {
  $shortcut.TargetPath = $browser
  $shortcut.Arguments = "--app=http://localhost:3000"
  $shortcut.IconLocation = "$browser,0"
} else {
  $shortcut.TargetPath = "http://localhost:3000"
}
$shortcut.Save()

# 5) Iniciar servidor ahora en segundo plano y comprobar que responde
$serverUp = $false
try {
  $ping = Invoke-WebRequest -Uri "http://127.0.0.1:3000/health" -UseBasicParsing -TimeoutSec 2
  $serverUp = ($ping.StatusCode -eq 200)
} catch {}

if (-not $serverUp) {
  Start-Process -FilePath $nodeExe -ArgumentList "server.js" -WorkingDirectory $dest -WindowStyle Hidden
  Start-Sleep -Seconds 2
}

try {
  $health = Invoke-WebRequest -Uri "http://127.0.0.1:3000/health" -UseBasicParsing -TimeoutSec 5
  if ($health.StatusCode -eq 200) {
    Write-Host "`n[OK] Instalación completa y servidor activo en http://localhost:3000. Abre 'WhatsApp' en el Escritorio." -ForegroundColor Green
  }
} catch {
  Write-Warning "La app quedó instalada en $dest, pero el puerto 3000 no respondió aún. Ejecuta 'node server.js' dentro de $dest para revisar la salida."
}
```

### 3. Primer uso (usuario final)
1. Haz doble clic en **WhatsApp** en el Escritorio.
2. En **WhatsApp** del teléfono ve a **Dispositivos vinculados → Vincular un dispositivo** y escanea el QR que aparece en pantalla.
3. En los siguientes reinicios de la laptop el servidor arranca solo y el usuario únicamente abre el ícono **WhatsApp**.

### Desinstalación o limpieza rápida (útil tras pruebas)
Si probaste en otra laptop y quieres dejarla limpia, ejecuta en PowerShell:

```powershell
$shell = New-Object -ComObject WScript.Shell
$startup = $shell.SpecialFolders.Item("Startup")
if (-not $startup) { $startup = "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Startup" }
Remove-Item (Join-Path $startup "WhatsAppLocalServer.lnk") -Force -ErrorAction SilentlyContinue

Stop-ScheduledTask -TaskName "WhatsAppLocalServer" -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName "WhatsAppLocalServer" -Confirm:$false -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -like "*WhatsAppLocal*server.js*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }

$desktop = $shell.SpecialFolders.Item("Desktop")
if (-not $desktop) { $desktop = [Environment]::GetFolderPath("Desktop") }
if (-not $desktop) { $desktop = "$env:USERPROFILE\Desktop" }
Remove-Item (Join-Path $desktop "WhatsApp.lnk") -Force -ErrorAction SilentlyContinue
Remove-Item "$env:LOCALAPPDATA\WhatsAppLocal" -Recurse -Force -ErrorAction SilentlyContinue
```

---

## Instalación para desarrollo (con Git)

### Requisitos
- **Node.js** `>= 20.0.0` (LTS recomendado, binario oficial firmado)
- **Git**

### Pasos desde PowerShell
1. Clona el repositorio:
   ```powershell
   git clone https://github.com/ITN36/Whatsapp-Barra-Deslizable.git
   Set-Location Whatsapp-Barra-Deslizable
   ```
2. Instala las dependencias:
   ```powershell
   npm.cmd install
   ```
   *(En PowerShell, usar `npm.cmd` evita bloqueos si `ExecutionPolicy` restringe `npm.ps1`.)*
3. Inicia el servidor local:
   ```powershell
   node server.js
   ```
4. Abre tu navegador en `http://localhost:3000` (o en ventana limpia con `msedge --app=http://localhost:3000`).

---

## Interacciones y atajos de teclado

| Acción | Cómo usarla |
| --- | --- |
| **Ocultar barra de chats (*swipe*)** | Desliza hacia la izquierda (`> 60px`) con ratón, trackpad o pantalla táctil sobre el panel o el chat. |
| **Mostrar barra de chats (*swipe*)** | Desliza hacia la derecha (`> 60px`) desde el borde izquierdo (`< 45px`) o sobre el encabezado del chat. |
| **Alternar barra lateral** | Botón de panel en el encabezado superior o atajo `Ctrl + B` (`Cmd + B` en macOS). |
| **Cerrar conversación / visor** | Tecla `Escape`: cierra el visor de imagen si está abierto; si no, cierra el chat activo y despliega automáticamente la barra de chats en modo pantalla dividida (`<= 650px`). |
| **Auto-colapso inteligente** | En ventanas estrechas (`<= 650px`), al abrir una conversación la barra lateral se oculta automáticamente para dar el 100% del ancho al chat. |
| **Enviar mensaje / salto de línea** | `Enter` envía el mensaje (o la imagen en vista previa); `Shift + Enter` inserta un salto de línea. |
| **Enviar imágenes** | Botón de clip junto al cuadro de texto o pega cualquier captura/imagen con `Ctrl + V` directamente en el input. |
| **Visor de galería (Zoom / Pan)** | Haz clic en cualquier imagen para abrir el carrusel cronológico. Usa `←` / `→` para navegar, rueda del ratón o `+` / `−` / `0` para zoom (`1x`–`4x`), doble clic (`1x` ↔ `2.5x`) y arrastra con el cursor cuando esté ampliada. |
| **Cerrar sesión limpia** | Botón de salida en el panel lateral: desvincula el dispositivo, limpia memoria RAM y elimina `auth_info_baileys/` y `session_cache.json` para generar un nuevo QR. |

## Actualización de versiones

Cuando se publique una nueva versión en `main`, aparecerá un aviso discreto dentro de la app (**`Nueva versión vX.Y.Z disponible — [Actualizar]`**). También puedes buscar manualmente desde el botón **Buscar actualizaciones** en la parte inferior de la barra lateral. La actualización conserva automáticamente `auth_info_baileys/` y `session_cache.json`.

Si instalaste con Git manualmente:

```powershell
git pull origin main
npm.cmd install
node server.js
```

## Estructura del proyecto

```text
├── server.js          # Servidor HTTP local (Express + Socket.io + Baileys)
├── store.js           # Almacén en memoria RAM y caché session_cache.json
├── updater.js         # Auto-actualizador desde GitHub (protege auth_info_baileys/ y session_cache.json)
├── public/
│   ├── index.html     # Maquetación semántica, overlay QR, previsualización y visor con zoom
│   ├── styles.css     # Tema oscuro responsivo, álbumes 2×2, drawer 60fps y lightbox
│   └── app.js         # Cliente Socket.io, scroll infinito, búsqueda, gestos y visor interactivo
├── package.json       # Configuración ESM y script npm start
└── .gitignore         # Excluye node_modules/, auth_info_baileys/, session_cache.json y .env
```
