# WhatsApp Barra Deslizable

Cliente web personal y ligero de WhatsApp para ejecución estrictamente local (`localhost`), diseñado específicamente para trabajar cómodamente en **modo pantalla dividida (Split Screen)** de Windows 11 (`360px` a `650px` de ancho).

## Características principales

- **Sin base de datos:** historial reciente (últimos 50 mensajes por chat) y lista de conversaciones gestionados íntegramente en memoria RAM (`store.js`).
- **Persistencia local mínima:** la vinculación de WhatsApp se guarda únicamente en archivos JSON dentro de `auth_info_baileys/` (excluida de Git por privacidad).
- **Lanzador portable de doble clic (0 permisos de administrador):** `Iniciar WhatsApp.bat` descarga Node.js portable si el equipo no lo tiene, instala dependencias la primera vez, crea un acceso directo en el Escritorio y abre la app en ventana limpia sin pestañas.
- **Auto-actualización integrada desde GitHub:** detecta nuevas versiones publicadas en `main` y permite actualizar con 1 clic desde la propia interfaz **sin perder la sesión (`auth_info_baileys/`)** ni volver a descargar el repositorio.
- **Interfaz responsiva oscura:** CSS Grid nativo sin frameworks pesados ni CDNs externos, sin desbordamiento horizontal y optimizada para ventanas estrechas.

## Uso rápido para cualquier persona (Windows 11, sin conocimientos técnicos)

1. Descarga el proyecto una única vez desde GitHub (**Code → Download ZIP**) y descomprímelo en una carpeta (por ejemplo en *Documentos*).
2. Haz **doble clic** en **`Iniciar WhatsApp.bat`**.
   - *(Si Windows SmartScreen muestra un aviso la primera vez, pulsa **Más información → Ejecutar de todas formas**. No pide permisos de administrador.)*
   - La primera vez preparará todo automáticamente y creará un acceso directo **WhatsApp Barra Deslizable** en tu Escritorio.
3. Escanea el código QR que aparece en la ventana con **WhatsApp → Dispositivos vinculados → Vincular un dispositivo**.

### Cómo actualizar cuando haya mejoras nuevas
- Cuando se publique una nueva versión en `main`, aparecerá un aviso discreto arriba dentro de la app: **`Nueva versión vX.Y.Z disponible — [Actualizar]`** (también puedes pulsar **Buscar actualizaciones** al pie del panel de chats).
- Al pulsar **Actualizar**, la app descarga los cambios nuevos, conserva intacta tu sesión en `auth_info_baileys/`, reinicia el servidor y recarga la ventana automáticamente.

## Uso para desarrolladores (terminal)

Requisitos: **Node.js** `>= 20.0.0` (LTS recomendado).

```bash
npm install
npm start
```
*(En PowerShell de Windows, si `npm.ps1` está restringido, usa `npm.cmd start` o `node server.js`.)*  
Abre `http://localhost:3000` en tu navegador.

Para publicar una nueva versión a los usuarios, incrementa `"version"` en `package.json` (por ejemplo `1.0.0` → `1.1.0`) y haz `git push` a `main`.

## Interacciones y atajos de teclado

| Acción | Cómo usarla |
| --- | --- |
| **Ocultar barra de chats (*swipe*)** | Desliza hacia la izquierda (`> 60px`) con ratón, trackpad o pantalla táctil sobre el panel o el chat. |
| **Mostrar barra de chats (*swipe*)** | Desliza hacia la derecha (`> 60px`) desde el borde izquierdo (`< 45px`) o sobre el encabezado del chat. |
| **Alternar barra lateral** | Botón de panel en el encabezado superior o atajo `Ctrl + B` (`Cmd + B` en macOS). |
| **Cerrar barra en modo compacto** | Tecla `Escape` cuando la ventana está en pantalla dividida (`<= 650px`). |
| **Auto-colapso inteligente** | En ventanas estrechas (`<= 650px`), al abrir cualquier conversación la barra lateral se oculta automáticamente para dar el 100% del ancho al chat. |
| **Enviar mensaje / salto de línea** | `Enter` envía el mensaje; `Shift + Enter` inserta un salto de línea. |
| **Preferencia de sesión** | El estado manual de la barra (`collapsed` / `expanded`) se recuerda en `sessionStorage` durante la sesión del navegador. |
| **Cerrar sesión limpia** | Botón de cierre de sesión en el panel lateral: desvincula el dispositivo, limpia la memoria RAM y elimina `auth_info_baileys/` para generar un nuevo QR. |

## Estructura del proyecto

```text
├── Iniciar WhatsApp.bat   # Lanzador de doble clic para Windows (sin permisos de admin)
├── scripts/
│   └── launcher.ps1       # Runtime Node portable, acceso directo y reinicio automático
├── updater.js             # Auto-actualizador desde GitHub (protege auth_info_baileys/)
├── server.js              # Servidor HTTP local (Express + Socket.io + Baileys)
├── store.js               # Almacén en memoria RAM para chats y últimos 50 mensajes
├── public/
│   ├── index.html         # Maquetación semántica, overlay QR y banner de actualización
│   ├── styles.css         # Tema oscuro responsivo, drawer 60fps y ajustes <= 650px / <= 500px
│   └── app.js             # Cliente Socket.io, gestos Pointer Events, auto-colapso y updater UI
├── package.json           # Configuración ESM, versión actual y scripts
└── .gitignore             # Excluye node_modules/, auth_info_baileys/, runtime/ y .env
```
