# WhatsApp Barra Deslizable

Cliente web personal y ligero de WhatsApp para ejecución estrictamente local (`localhost`), diseñado específicamente para trabajar cómodamente en **modo pantalla dividida (Split Screen)** de Windows 11 (`360px` a `650px` de ancho).

## Características principales

- **Sin base de datos:** historial reciente (hasta 50 mensajes por chat) y lista de conversaciones sincronizados en memoria RAM (`store.js`).
- **Sincronización de historial estilo Desktop:** utiliza perfil de escritorio (`Browsers.windows('Desktop')`) con `syncFullHistory: true` para recibir conversaciones previas, contactos, nombres de grupos e historial reciente al vincular.
- **Texto e imágenes completas:** recibe y envía mensajes de texto e imágenes con o sin comentario (`caption`), adjunto desde archivo, pegado directo desde el portapapeles (`Ctrl + V`), vista previa y visor ampliado (*lightbox*).
- **Persistencia local mínima:** la vinculación se guarda únicamente en `auth_info_baileys/` (excluida de Git por privacidad).
- **Auto-actualización integrada desde GitHub:** detecta nuevas versiones publicadas en `main` y actualiza el código desde la interfaz sin borrar `auth_info_baileys/`.
- **Interfaz responsiva oscura:** CSS Grid nativo sin frameworks pesados ni CDNs externos, optimizada para ventanas de `360px` a `650px` sin scroll horizontal.

## Requisitos e instalación recomendada en Windows 11

> **Importante (Windows Smart App Control / MOTW):**  
> Este proyecto **no incluye archivos `.bat` ni `.cmd`** porque Windows 11 Smart App Control suele bloquear scripts descargados desde archivos `.zip` de internet (marca *Mark of the Web*).  
> Para evitar bloqueos, clona el repositorio con `git clone` y ejecuta directamente con **`npm start`** (que usa el binario oficial firmado de `node.exe`).

### Requisitos
- **Node.js** `>= 20.0.0` (LTS recomendado, binario oficial firmado)
- **Git**

### Instalación y arranque
1. Clona el repositorio:
   ```bash
   git clone https://github.com/ITN36/Whatsapp-Barra-Deslizable.git
   cd Whatsapp-Barra-Deslizable
   ```
2. Instala las dependencias:
   ```bash
   npm install
   ```
3. Inicia el servidor local:
   ```bash
   npm start
   ```
   *(Si PowerShell restringe `npm.ps1`, puedes ejecutar directamente `node server.js`.)*
4. Abre tu navegador en:
   ```text
   http://localhost:3000
   ```
   *(Opcional: para abrirlo como ventana limpia sin barra de direcciones ni pestañas en Edge/Chrome, ejecuta `msedge --app=http://localhost:3000` o `chrome --app=http://localhost:3000`.)*
5. Escanea el código QR mostrado en el navegador desde **WhatsApp → Dispositivos vinculados → Vincular un dispositivo**.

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
| **Cerrar sesión limpia** | Botón de salida en el panel lateral: desvincula el dispositivo, limpia memoria RAM y elimina `auth_info_baileys/` para generar un nuevo QR. |

## Actualización de versiones

Cuando se publique una nueva versión en `main`, aparecerá un aviso discreto dentro de la app (**`Nueva versión vX.Y.Z disponible — [Actualizar]`**). También puedes actualizar manualmente en cualquier momento desde la terminal con:

```bash
git pull origin main
npm install
npm start
```

## Estructura del proyecto

```text
├── server.js          # Servidor HTTP local (Express + Socket.io + Baileys)
├── store.js           # Almacén en memoria RAM para chats, contactos y últimos 50 mensajes
├── updater.js         # Auto-actualizador desde GitHub (protege auth_info_baileys/)
├── public/
│   ├── index.html     # Maquetación semántica, overlay QR, previsualización y lightbox
│   ├── styles.css     # Tema oscuro responsivo, drawer 60fps y ajustes <= 650px / <= 500px
│   └── app.js         # Cliente Socket.io, gestos Pointer Events, imágenes y atajos
├── package.json       # Configuración ESM y script npm start
└── .gitignore         # Excluye node_modules/, auth_info_baileys/ y .env
```
