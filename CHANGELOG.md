# Historial de cambios (Changelog)

Todos los cambios relevantes de **WhatsApp Barra Deslizable** se documentan en este archivo.

## [1.3.0] - 2026-11-29

### Agregado
- **Responder / citar mensajes:** botón `↩` al pasar el cursor sobre cualquier burbuja, barra de vista previa sobre el input (con `Escape` / `✕` para cancelar), tarjeta `.quoted-message` con salto suave y resaltado al mensaje original, y envío con `{ quoted }` hacia WhatsApp móvil (con reconstrucción de respaldo si falta `rawMsg`).
- **Transcodificación portátil a Ogg/Opus (`ffmpeg-static`):** las notas de voz grabadas en Chrome/Brave (`audio/webm; codecs=opus`) se convierten automáticamente a contenedor Ogg/Opus real (`OggS`) antes de enviarse, garantizando reproducción en WhatsApp Android/iOS sin requerir FFmpeg instalado en el sistema.
- **Sonido de notificación (Web Audio API):** doble chime suave al recibir mensajes entrantes en segundo plano o en otro chat, con botón `🔔` / `🔕` en la cabecera lateral y preferencia persistida en `localStorage`.
- **Reinicio seguro en caliente (`🔄`):** botón en la cabecera lateral que guarda `session_cache.json`, cierra limpiamente el socket de Baileys, recarga el caché en memoria y reconecta sin matar el proceso de Node.

### Corregido
- **Progresión monotónica de estados ACK:** rango estricto `{ error: 0, pending: 1, sent: 2, delivered: 3, read: 4 }` en `store.js` y `public/app.js` para evitar que ecos `append` o `messages.update` regresen una palomita `✓` a `⏳`.

## [1.2.0] - 2026-11-29

### Agregado
- **Notas de voz y audios (`MediaRecorder`):** grabación directa desde el micrófono con temporizador, botón cancelar/enviar, reproductor oscuro compacto en burbujas, soporte de recepción (`audioMessage`) y reconciliación inmediata por ACK/eco (`⏳` → `✓` o aviso de error tras 20s).
- **Soporte completo para videos y GIFs:** extracción de `videoMessage` (incluyendo `gifPlayback`), descarga bajo demanda al pulsar `▶ Cargar video` con vista previa de miniatura y duración, reproducción en `<video controls>` y envío con texto (`caption`) de hasta 45 MB en cliente / 50 MB en servidor, sin requerir `ffmpeg`.
- **Arrastrar y soltar (Drag & Drop):** overlay dedicado sobre la conversación para soltar imágenes o videos desde el explorador de archivos con vista previa y comentario opcional.
- **Nombres de remitentes en grupos (`@g.us`):** muestra el nombre del contacto o `~pushName` / teléfono con color determinístico sobre las burbujas recibidas en grupo, priorizando `participantPn`/`participantAlt` cuando llega un `@lid`.
- **Caché multimedia persistente en disco (`media_cache/`):** los medios descargados o enviados se almacenan en archivos locales ligeros (`/media-cache/...`) y `session_cache.json` se escribe de forma atómica con `BufferJSON` para conservar intactas las llaves binarias.
- **Notas de versión en el auto-actualizador:** el banner de actualización muestra un botón **Ver novedades** antes de actualizar y un resumen de los cambios instalados tras reiniciar a la nueva versión.

### Corregido
- **Resolución de contactos de agenda:** normalización consistente con `jidNormalizedUser`, cruce de variantes `521` ↔ `52` y limpieza de números enmascarados (`+52∙∙∙∙∙∙∙∙∙XX`) para conservar siempre `contact.name`.
- **Carga instantánea (*text-first*) y ciclo de sesión único:** `'chat:select'` entrega texto, miniaturas y medios ya cacheados al instante sin esperar lotes de red, manteniendo un único socket de Baileys con reconexión progresiva para evitar bucles de QR.
- **Descargas y falsos expirados:** `mediaExpired` solo se marca ante errores `404`/`410` confirmados donde `updateMediaMessage` también falla por recurso expirado/no encontrado; los errores de red transitorios nunca bloquean el mensaje, los medios recientes (< 14 días) con `rawMsg` se rescatan automáticamente al iniciar y los placeholders expirados incluyen botón manual `↻ Reintentar`.

## [1.1.0] - 2026-11-28

### Agregado
- Auto-actualizador integrado desde `main` en GitHub ([updater.js](updater.js)) con botón manual **Buscar actualizaciones** y protección de `auth_info_baileys/` y `session_cache.json`.
- Instalación en Windows 11 sin Git ni archivos `.bat`/`.cmd` descargados (compatible con Smart App Control y Escritorio en OneDrive).
- Galería multimedia con álbumes `2×2`, *lightbox* cronológico con zoom (`1x`–`4x`) y arrastre (*pan*), buscador global en memoria RAM y soporte responsive para pantalla dividida (`360px`–`650px`).
