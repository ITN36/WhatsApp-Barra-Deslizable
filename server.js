import express from 'express';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import {
  addMessage,
  clearStore,
  extractImageFromWAMessage,
  extractTextFromWAMessage,
  getChatMessages,
  getChats,
  getInitialState,
  mapWAStatusToAck,
  markChatAsRead,
  selectRecentHistoryMessages,
  updateMessageStatus,
  upsertChats,
  upsertContacts,
} from './store.js';
import {
  RESTART_EXIT_CODE,
  applyUpdate,
  checkForUpdates,
  getCurrentVersion,
} from './updater.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT) || 3000;
const AUTH_DIR = path.join(__dirname, 'auth_info_baileys');
const PUBLIC_DIR = path.join(__dirname, 'public');
const BASE_RECONNECT_DELAY_MS = 3000;
const MAX_RECONNECT_DELAY_MS = 30000;
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_HISTORY_IMAGE_DOWNLOADS = 25;
const baileysLogger = pino({ level: 'silent' });

// Soporta tanto export default ESM (Baileys v7+) como interop CJS (Baileys v6)
const createWASocket =
  typeof makeWASocket === 'function' ? makeWASocket : makeWASocket.default;

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  maxHttpBufferSize: 15 * 1024 * 1024,
});

app.use(express.static(PUBLIC_DIR));

const sessionState = {
  connectionState: 'connecting',
  connected: false,
  loggedOut: false,
  qrDataUrl: null,
};

let updateState = {
  currentVersion: getCurrentVersion(),
  latestVersion: getCurrentVersion(),
  updateAvailable: false,
  checkedAt: null,
};

let activeSocket = null;
let reconnectTimer = null;
let updateCheckInterval = null;
let reconnectAttempts = 0;
let isShuttingDown = false;
let isLoggingOut = false;

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    version: updateState.currentVersion,
    state: sessionState.connectionState,
    connected: sessionState.connected,
    loggedOut: sessionState.loggedOut,
    chatsCount: getChats().length,
  });
});

app.get('/api/version', (_req, res) => {
  res.json(updateState);
});

async function refreshUpdateState({ notifyClients = true } = {}) {
  const result = await checkForUpdates();
  updateState = {
    currentVersion: result.currentVersion,
    latestVersion: result.latestVersion,
    updateAvailable: Boolean(result.updateAvailable),
    checkedAt: result.checkedAt,
  };

  if (notifyClients) {
    io.emit('update:status', {
      stage: updateState.updateAvailable ? 'available' : 'up_to_date',
      ...updateState,
    });
  }

  return updateState;
}

function emitConnectionState(nextState, extra = {}, target = io) {
  sessionState.connectionState = nextState;
  target.emit('connection:state', {
    state: nextState,
    connected: nextState === 'open',
    ...extra,
  });
}

function clearClientActiveChats() {
  for (const connectedSocket of io.sockets.sockets.values()) {
    connectedSocket.data.activeChatId = null;
  }
}

function emitChatsInit(target = io) {
  target.emit('chats:init', getInitialState().chats);
}

function emitChatsUpdate(target = io) {
  target.emit('chats:update', getChats());
}

function isChatOpenInAnyClient(chatId) {
  for (const connectedSocket of io.sockets.sockets.values()) {
    if (connectedSocket.data?.activeChatId === chatId) {
      return true;
    }
  }
  return false;
}

function markMessagesReadSafely(keys = []) {
  if (!activeSocket || !sessionState.connected || keys.length === 0) {
    return;
  }
  activeSocket.readMessages(keys).catch(() => {
    // Ignorar errores no críticos al enviar confirmación de lectura
  });
}

function parseIncomingImagePayload(base64Data, fallbackMime = 'image/jpeg') {
  if (typeof base64Data !== 'string' || !base64Data.trim()) {
    return null;
  }

  let mimetype =
    typeof fallbackMime === 'string' && fallbackMime.startsWith('image/')
      ? fallbackMime
      : 'image/jpeg';
  let rawBase64 = base64Data.trim();

  const dataUrlMatch = rawBase64.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s);
  if (dataUrlMatch) {
    mimetype = dataUrlMatch[1];
    rawBase64 = dataUrlMatch[2];
  }

  if (!mimetype.startsWith('image/')) {
    return null;
  }

  const buffer = Buffer.from(rawBase64, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
    return null;
  }

  return {
    buffer,
    mimetype,
    mediaUrl: `data:${mimetype};base64,${buffer.toString('base64')}`,
  };
}

function emitOpenChatHistories() {
  for (const connectedSocket of io.sockets.sockets.values()) {
    const openChatId = connectedSocket.data?.activeChatId;
    if (openChatId) {
      connectedSocket.emit('chat:history', {
        chatId: openChatId,
        messages: getChatMessages(openChatId),
      });
    }
  }
}

async function handleIncomingWAMessages(
  messages = [],
  {
    emitRealtime = false,
    incrementUnread = false,
    downloadImages = true,
    maxImageDownloads = Number.POSITIVE_INFINITY,
  } = {}
) {
  let hasChanges = false;
  let downloadedImagesCount = 0;

  for (const msg of messages) {
    const chatId = msg?.key?.remoteJid;
    if (!chatId || !msg?.message) {
      continue;
    }

    const fromMe = Boolean(msg.key?.fromMe);
    const chatIsOpen = isChatOpenInAnyClient(chatId);
    const shouldCountUnread = incrementUnread && !fromMe && !chatIsOpen;
    const baseOptions = {
      pushName: msg.pushName,
      incrementUnread: shouldCountUnread,
      waKey: msg.key,
    };

    let result = { added: false, message: null, chat: null };
    const imageInfo = extractImageFromWAMessage(msg);

    if (imageInfo) {
      let storedAsImage = false;
      if (downloadImages && downloadedImagesCount < maxImageDownloads) {
        try {
          const buffer = await downloadMediaMessage(
            msg,
            'buffer',
            {},
            {
              logger: baileysLogger,
              reuploadRequest: activeSocket?.updateMediaMessage,
            }
          );

          if (Buffer.isBuffer(buffer) && buffer.length > 0 && buffer.length <= MAX_IMAGE_BYTES) {
            downloadedImagesCount += 1;
            const mediaUrl = `data:${imageInfo.mimetype};base64,${buffer.toString('base64')}`;
            result = addMessage(
              chatId,
              {
                id: msg.key?.id,
                fromMe,
                type: 'image',
                text: imageInfo.caption,
                mediaUrl,
                mimetype: imageInfo.mimetype,
                timestamp: msg.messageTimestamp,
                status: fromMe ? mapWAStatusToAck(msg.status) || 'sent' : undefined,
              },
              baseOptions
            );
            storedAsImage = true;
          }
        } catch (error) {
          if (emitRealtime) {
            console.error('[WhatsApp] Error al descargar imagen entrante:', error.message);
          }
        }
      }

      // En historial antiguo si no se pudo descargar la imagen, preserva caption/referencia
      if (!storedAsImage) {
        const fallbackLabel = imageInfo.caption
          ? `📷 ${imageInfo.caption}`
          : '📷 Imagen';
        result = addMessage(
          chatId,
          {
            id: msg.key?.id,
            fromMe,
            type: 'text',
            text: fallbackLabel,
            timestamp: msg.messageTimestamp,
            status: fromMe ? mapWAStatusToAck(msg.status) || 'sent' : undefined,
          },
          baseOptions
        );
      }
    } else {
      const text = extractTextFromWAMessage(msg);
      if (!text) {
        continue;
      }

      result = addMessage(
        chatId,
        {
          id: msg.key?.id,
          fromMe,
          type: 'text',
          text,
          timestamp: msg.messageTimestamp,
          status: fromMe ? mapWAStatusToAck(msg.status) || 'sent' : undefined,
        },
        baseOptions
      );
    }

    if (result.added) {
      hasChanges = true;
    }

    if (emitRealtime && !fromMe && chatIsOpen && msg.key) {
      markMessagesReadSafely([msg.key]);
    }

    if (emitRealtime && result.added) {
      io.emit('message:new', {
        chatId,
        message: result.message,
        chat: result.chat,
      });
    }
  }

  if (emitRealtime && hasChanges) {
    emitChatsUpdate();
  }
}

io.on('connection', (socket) => {
  socket.data.activeChatId = null;

  socket.emit('connection:state', {
    state: sessionState.connectionState,
    connected: sessionState.connected,
  });

  socket.emit('status', {
    connected: sessionState.connected,
    loggedOut: sessionState.loggedOut,
  });

  if (!sessionState.connected && sessionState.qrDataUrl) {
    socket.emit('qr', sessionState.qrDataUrl);
  }

  emitChatsInit(socket);

  socket.emit('update:status', {
    stage: updateState.updateAvailable ? 'available' : 'up_to_date',
    ...updateState,
  });

  socket.on('update:check', async () => {
    await refreshUpdateState({ notifyClients: true });
  });

  socket.on('update:apply', async () => {
    const result = await applyUpdate((progress) => {
      io.emit('update:status', {
        ...updateState,
        ...progress,
      });
    });

    if (result.ok) {
      setTimeout(() => {
        restartServerProcess();
      }, 600);
    }
  });

  socket.on('chat:select', (payload) => {
    const chatId = typeof payload === 'string' ? payload : payload?.chatId;
    if (typeof chatId !== 'string' || !chatId.trim()) {
      socket.data.activeChatId = null;
      return;
    }

    socket.data.activeChatId = chatId;
    const { chat, hadUnread, readKeys } = markChatAsRead(chatId);

    if (readKeys.length > 0) {
      markMessagesReadSafely(readKeys);
    }

    socket.emit('chat:history', {
      chatId,
      messages: getChatMessages(chatId),
    });

    if (chat && (hadUnread || readKeys.length > 0)) {
      emitChatsUpdate();
    }
  });

  socket.on('message:send', async (payload, ack) => {
    const chatId = typeof payload?.chatId === 'string' ? payload.chatId.trim() : '';
    const text = typeof payload?.text === 'string' ? payload.text.trim() : '';
    const clientTempId =
      typeof payload?.clientTempId === 'string' ? payload.clientTempId : null;

    const respond = (response) => {
      socket.emit('message:ack', response);
      socket.emit('message:sent', response);
      if (typeof ack === 'function') {
        ack(response);
      }
    };

    if (!chatId || !text) {
      respond({
        ok: false,
        clientTempId,
        chatId,
        status: 'error',
        error: 'Se requiere chatId y texto no vacío para enviar un mensaje.',
      });
      return;
    }

    if (!activeSocket || !sessionState.connected) {
      respond({
        ok: false,
        clientTempId,
        chatId,
        status: 'error',
        error: 'WhatsApp no está conectado actualmente.',
      });
      return;
    }

    try {
      const sentMsg = await activeSocket.sendMessage(chatId, { text });
      const saved = addMessage(chatId, {
        id: sentMsg?.key?.id,
        fromMe: true,
        text,
        timestamp: sentMsg?.messageTimestamp ?? Date.now(),
        status: 'sent',
      });

      const confirmation = {
        ok: true,
        clientTempId,
        chatId,
        messageId: saved.message?.id ?? null,
        status: 'sent',
        message: saved.message,
        chat: saved.chat,
      };
      respond(confirmation);

      if (saved.added) {
        io.emit('message:new', {
          chatId,
          message: saved.message,
          chat: saved.chat,
        });
      }
      emitChatsUpdate();
    } catch (error) {
      console.error('[WhatsApp] Error al enviar mensaje:', error.message);
      respond({
        ok: false,
        clientTempId,
        chatId,
        status: 'error',
        error: error.message || 'No se pudo enviar el mensaje.',
      });
    }
  });

  socket.on('message:send-image', async (payload, ack) => {
    const chatId = typeof payload?.chatId === 'string' ? payload.chatId.trim() : '';
    const caption = typeof payload?.caption === 'string' ? payload.caption.trim() : '';
    const clientTempId =
      typeof payload?.clientTempId === 'string' ? payload.clientTempId : null;

    const respond = (response) => {
      socket.emit('message:ack', response);
      socket.emit('message:sent', response);
      if (typeof ack === 'function') {
        ack(response);
      }
    };

    if (!chatId) {
      respond({
        ok: false,
        clientTempId,
        chatId,
        status: 'error',
        error: 'Se requiere chatId válido para enviar la imagen.',
      });
      return;
    }

    if (!activeSocket || !sessionState.connected) {
      respond({
        ok: false,
        clientTempId,
        chatId,
        status: 'error',
        error: 'WhatsApp no está conectado actualmente.',
      });
      return;
    }

    const parsed = parseIncomingImagePayload(payload?.base64Data, payload?.mimetype);
    if (!parsed) {
      respond({
        ok: false,
        clientTempId,
        chatId,
        status: 'error',
        error: 'Imagen inválida o supera el tamaño máximo permitido (12 MB).',
      });
      return;
    }

    try {
      const sentMsg = await activeSocket.sendMessage(chatId, {
        image: parsed.buffer,
        mimetype: parsed.mimetype,
        caption,
      });

      const saved = addMessage(chatId, {
        id: sentMsg?.key?.id,
        fromMe: true,
        type: 'image',
        text: caption,
        mediaUrl: parsed.mediaUrl,
        mimetype: parsed.mimetype,
        timestamp: sentMsg?.messageTimestamp ?? Date.now(),
        status: 'sent',
      });

      const confirmation = {
        ok: true,
        clientTempId,
        chatId,
        messageId: saved.message?.id ?? null,
        status: 'sent',
        message: saved.message,
        chat: saved.chat,
      };
      respond(confirmation);

      if (saved.added) {
        io.emit('message:new', {
          chatId,
          message: saved.message,
          chat: saved.chat,
        });
      }
      emitChatsUpdate();
    } catch (error) {
      console.error('[WhatsApp] Error al enviar imagen:', error.message);
      respond({
        ok: false,
        clientTempId,
        chatId,
        status: 'error',
        error: error.message || 'No se pudo enviar la imagen.',
      });
    }
  });

  socket.on('session:logout', async (ack) => {
    if (isLoggingOut || isShuttingDown) {
      if (typeof ack === 'function') {
        ack({ ok: false, error: 'Cierre de sesión ya en progreso.' });
      }
      return;
    }

    isLoggingOut = true;

    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    reconnectAttempts = 0;

    const previousSocket = activeSocket;
    activeSocket = null;

    try {
      if (previousSocket) {
        try {
          await previousSocket.logout();
        } catch {
          // El socket ya puede encontrarse cerrado al solicitar logout
        }
        try {
          previousSocket.ws?.close();
        } catch {
          // Ignorar errores al cerrar WebSocket residual
        }
      }

      clearStore();
      clearClientActiveChats();
      clearAuthState();

      sessionState.connected = false;
      sessionState.loggedOut = true;
      sessionState.qrDataUrl = null;

      emitChatsUpdate();
      emitChatsInit();
      emitConnectionState('logged_out', {
        relinking: true,
        message: 'Sesión cerrada. Generando un nuevo código QR...',
      });
      io.emit('status', {
        connected: false,
        loggedOut: true,
        relinking: true,
        message: 'Sesión cerrada. Generando un nuevo código QR...',
      });

      if (typeof ack === 'function') {
        ack({ ok: true });
      }
    } finally {
      isLoggingOut = false;
    }

    startWhatsApp().catch((error) => {
      console.error('[WhatsApp] Error al reiniciar flujo de QR:', error.message);
      scheduleReconnect('restart_error');
    });
  });
});

function getNextReconnectDelayMs(attempt) {
  const exponential = BASE_RECONNECT_DELAY_MS * Math.pow(2, attempt);
  return Math.min(MAX_RECONNECT_DELAY_MS, exponential);
}

function scheduleReconnect(reasonCode = null) {
  if (isShuttingDown || isLoggingOut || reconnectTimer) {
    return;
  }

  const delayMs = getNextReconnectDelayMs(reconnectAttempts);
  reconnectAttempts += 1;

  emitConnectionState('reconnecting', {
    attempt: reconnectAttempts,
    delayMs,
    reason: reasonCode,
  });

  console.log(
    `[WhatsApp] Reintentando conexión (#${reconnectAttempts}) en ${(delayMs / 1000).toFixed(0)}s...`
  );

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startWhatsApp().catch((error) => {
      console.error('[WhatsApp] Error al reconectar:', error.message);
      scheduleReconnect('reconnect_error');
    });
  }, delayMs);
}

function clearAuthState() {
  try {
    rmSync(AUTH_DIR, { recursive: true, force: true });
  } catch (error) {
    console.error('[WhatsApp] No se pudo eliminar auth_info_baileys/:', error.message);
  }
}

async function startWhatsApp() {
  if (sessionState.connectionState !== 'reconnecting') {
    emitConnectionState('connecting');
  }

  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);

  let version;
  try {
    const latest = await fetchLatestBaileysVersion();
    version = latest.version;
  } catch {
    // Usar la versión por defecto integrada en Baileys si falla la consulta remota
  }

  const sock = createWASocket({
    ...(version ? { version } : {}),
    auth: state,
    browser: Browsers.windows('Desktop'),
    syncFullHistory: true,
    shouldSyncHistoryMessage: () => true,
    logger: baileysLogger,
  });

  activeSocket = sock;

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on(
    'messaging-history.set',
    async ({ chats = [], contacts = [], messages = [], isLatest }) => {
      if (sock !== activeSocket) {
        return;
      }

      upsertContacts(contacts);
      upsertChats(chats);

      // Extrae también mensajes embebidos dentro de cada objeto chat si vienen en el lote
      const embeddedMessages = [];
      for (const chat of chats) {
        if (Array.isArray(chat?.messages)) {
          for (const entry of chat.messages) {
            if (entry?.message) {
              embeddedMessages.push(entry.message);
            }
          }
        }
      }

      const recentBatch = selectRecentHistoryMessages([
        ...embeddedMessages,
        ...messages,
      ]);

      await handleIncomingWAMessages(recentBatch, {
        emitRealtime: false,
        incrementUnread: false,
        downloadImages: true,
        maxImageDownloads: MAX_HISTORY_IMAGE_DOWNLOADS,
      });

      console.log(
        `[WhatsApp] Historial sincronizado (${chats.length} chats, ${recentBatch.length} mensajes recientes${
          isLatest ? ', lote final' : ''
        }).`
      );
      emitChatsInit();
      emitOpenChatHistories();
    }
  );

  sock.ev.on('chats.upsert', (chats = []) => {
    if (sock !== activeSocket) {
      return;
    }

    upsertChats(chats);
    emitChatsUpdate();
  });

  sock.ev.on('chats.update', (updates = []) => {
    if (sock !== activeSocket) {
      return;
    }

    upsertChats(updates);
    emitChatsUpdate();
  });

  sock.ev.on('contacts.upsert', (contacts = []) => {
    if (sock !== activeSocket) {
      return;
    }

    upsertContacts(contacts);
    emitChatsUpdate();
  });

  sock.ev.on('contacts.update', (contacts = []) => {
    if (sock !== activeSocket) {
      return;
    }

    upsertContacts(contacts);
    emitChatsUpdate();
  });

  sock.ev.on('messages.upsert', async ({ messages = [], type }) => {
    if (sock !== activeSocket) {
      return;
    }

    await handleIncomingWAMessages(messages, {
      emitRealtime: true,
      incrementUnread: type === 'notify',
      downloadImages: true,
    });
  });

  sock.ev.on('messages.update', (updates = []) => {
    if (sock !== activeSocket) {
      return;
    }

    for (const item of updates) {
      const chatId = item?.key?.remoteJid;
      const messageId = item?.key?.id;
      const ackStatus = mapWAStatusToAck(item?.update?.status);

      if (!chatId || !messageId || !ackStatus) {
        continue;
      }

      const updatedMsg = updateMessageStatus(chatId, messageId, ackStatus);
      if (updatedMsg) {
        io.emit('message:ack', {
          ok: ackStatus !== 'error',
          chatId,
          messageId,
          status: ackStatus,
          message: updatedMsg,
        });
      }
    }
  });

  sock.ev.on('connection.update', async (update) => {
    if (sock !== activeSocket) {
      return;
    }

    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      sessionState.connected = false;
      sessionState.loggedOut = false;

      try {
        const terminalQr = await QRCode.toString(qr, {
          type: 'terminal',
          small: true,
        });
        console.log('\n[WhatsApp] Escanea este código QR para vincular tu sesión:\n');
        console.log(terminalQr);

        const qrDataUrl = await QRCode.toDataURL(qr);
        sessionState.qrDataUrl = qrDataUrl;
        io.emit('qr', qrDataUrl);
      } catch (error) {
        console.error('[WhatsApp] Error al generar el código QR:', error.message);
      }
    }

    if (connection === 'open') {
      reconnectAttempts = 0;
      sessionState.connected = true;
      sessionState.loggedOut = false;
      sessionState.qrDataUrl = null;
      console.log('[WhatsApp] Conexión abierta y autenticada correctamente.');
      emitConnectionState('open');
      io.emit('status', { connected: true });
      emitChatsInit();

      // Sincroniza nombres reales de grupos participantes al abrir sesión
      sock
        .groupFetchAllParticipating()
        .then((groups) => {
          if (sock !== activeSocket || !groups) {
            return;
          }
          const groupEntries = Object.values(groups).map((group) => ({
            id: group.id,
            name: group.subject,
          }));
          if (groupEntries.length > 0) {
            upsertContacts(groupEntries);
            upsertChats(groupEntries);
            emitChatsInit();
          }
        })
        .catch(() => {
          // Ignorar si no hay grupos o falla la consulta inicial
        });
    }

    if (connection === 'close') {
      sessionState.connected = false;
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const isLoggedOut = statusCode === DisconnectReason.loggedOut;

      if (isLoggedOut) {
        reconnectAttempts = 0;
        sessionState.loggedOut = true;
        sessionState.qrDataUrl = null;
        clearStore();
        clearClientActiveChats();
        console.warn(
          '[WhatsApp] Sesión cerrada (loggedOut). Se requiere una nueva vinculación.'
        );
        clearAuthState();
        emitChatsUpdate();
        emitChatsInit();
        emitConnectionState('logged_out', {
          message: 'Sesión cerrada. Se requiere nueva vinculación.',
        });
        io.emit('status', {
          connected: false,
          loggedOut: true,
          message: 'Sesión cerrada. Se requiere nueva vinculación.',
        });
      } else {
        const isRecoverable =
          statusCode === DisconnectReason.connectionLost ||
          statusCode === DisconnectReason.restartRequired ||
          statusCode === DisconnectReason.connectionClosed ||
          statusCode === DisconnectReason.timedOut;

        console.warn(
          `[WhatsApp] Conexión cerrada (código: ${statusCode ?? 'desconocido'}${
            isRecoverable ? ', recuperable' : ''
          }). Manteniendo credenciales y reconectando...`
        );
        io.emit('status', { connected: false, reconnecting: true });
        scheduleReconnect(statusCode ?? null);
      }
    }
  });
}

function restartServerProcess() {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  console.log('[Actualizador] Reiniciando servidor con la nueva versión...');

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (updateCheckInterval) {
    clearInterval(updateCheckInterval);
    updateCheckInterval = null;
  }
  if (activeSocket?.ws) {
    try {
      activeSocket.ws.close();
    } catch {
      // Ignorar errores al cerrar WebSocket durante el reinicio
    }
  }

  const finishRestart = () => {
    if (process.env.LAUNCHED_BY_WRAPPER === '1') {
      process.exit(RESTART_EXIT_CODE);
      return;
    }

    const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
      cwd: __dirname,
      detached: true,
      stdio: 'inherit',
    });
    child.unref();
    process.exit(0);
  };

  io.close(() => {
    httpServer.close(finishRestart);
  });
  setTimeout(finishRestart, 2500).unref();
}

function shutdown(signal) {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  console.log(`\n[Servidor] Recibido ${signal}. Cerrando servidor local...`);

  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (updateCheckInterval) {
    clearInterval(updateCheckInterval);
    updateCheckInterval = null;
  }

  if (activeSocket?.ws) {
    try {
      activeSocket.ws.close();
    } catch {
      // Ignorar errores al cerrar WebSocket durante el apagado
    }
  }

  io.close(() => {
    httpServer.close(() => {
      process.exit(0);
    });
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

httpServer.listen(PORT, HOST, () => {
  console.log(
    `[Servidor] v${updateState.currentVersion} escuchando localmente en http://localhost:${PORT}`
  );
  startWhatsApp().catch((error) => {
    console.error('[WhatsApp] Error inicial al conectar:', error.message);
    scheduleReconnect();
  });

  setTimeout(() => {
    refreshUpdateState({ notifyClients: true }).catch(() => {});
  }, 3000);

  updateCheckInterval = setInterval(() => {
    refreshUpdateState({ notifyClients: true }).catch(() => {});
  }, 6 * 60 * 60 * 1000);
});
