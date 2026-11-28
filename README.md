# WhatsApp Barra Deslizable

Cliente web personal y ligero de WhatsApp para ejecución estrictamente local (`localhost`), diseñado específicamente para trabajar cómodamente en **modo pantalla dividida (Split Screen)** de Windows 11 (`360px` a `650px` de ancho).

## Características principales

- **Sin base de datos:** historial reciente (últimos 50 mensajes por chat) y lista de conversaciones gestionados íntegramente en memoria RAM (`store.js`).
- **Persistencia local mínima:** la vinculación de WhatsApp se guarda únicamente en archivos JSON dentro de `auth_info_baileys/` (excluida de Git por privacidad).
- **Tiempo real:** puente ligero entre `@whiskeysockets/baileys`, Express y Socket.io con reconexión automática progresiva (backoff de 3s a 30s), contadores de no leídos e indicadores de estado de envío (`✓` / `✓✓`).
- **Interfaz responsiva oscura:** CSS Grid nativo sin frameworks pesados ni CDNs externos, sin desbordamiento horizontal y optimizada para ventanas estrechas.

## Requisitos e instalación rápida

- **Node.js** `>= 20.0.0` (LTS recomendado)

1. Instala las dependencias:
   ```bash
   npm install
   ```
2. Inicia el servidor local:
   ```bash
   npm start
   ```
   *(En PowerShell de Windows, si `npm.ps1` está restringido por política de ejecución, usa `npm.cmd start` o `node server.js`.)*
3. Abre tu navegador en:
   ```text
   http://localhost:3000
   ```
4. Escanea el código QR con **WhatsApp → Dispositivos vinculados → Vincular un dispositivo**.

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
├── server.js          # Servidor HTTP local (Express + Socket.io + Baileys)
├── store.js           # Almacén en memoria RAM para chats y últimos 50 mensajes
├── public/
│   ├── index.html     # Maquetación semántica y pantalla de vinculación QR
│   ├── styles.css     # Tema oscuro responsivo, drawer 60fps y ajustes <= 650px / <= 500px
│   └── app.js         # Cliente Socket.io, gestos Pointer Events, auto-colapso y atajos
├── package.json       # Configuración ESM y scripts de ejecución
└── .gitignore         # Excluye node_modules/, auth_info_baileys/ y .env
```
