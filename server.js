import express from 'express';
import { createServer } from 'node:http';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import {
  addMessage,
  clearStore,
  extractTextFromWAMessage,
  getChatMessages,
  getChats,
  getInitialState,
  markChatAsRead,
  upsertChats,
  upsertContacts,
} from './store.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT) || 3000;
const AUTH_DIR = path.join(__dirname, 'auth_info_baileys');
const PUBLIC_DIR = path.join(__dirname, 'public');
const RECONNECT_DELAY_MS = 3000;

// Soporta tanto export default ESM (Baileys v7+) como interop CJS (Baileys v6)
const createWASocket =
  typeof makeWASocket === 'function' ? makeWASocket : makeWASocket.default;

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer);

app.use(express.static(PUBLIC_DIR));

const sessionState = {
  connected: false,
  loggedOut: false,
  qrDataUrl: null,
};

let activeSocket = null;
let reconnectTimer = null;
let isShuttingDown = false;
let isLoggingOut = false;

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    connected: sessionState.connected,
    loggedOut: sessionState.loggedOut,
    chatsCount: getChats().length,
  });
});

function emitChatsInit(target = io) {
  target.emit('chats:init', getInitialState().chats);
}

function handleIncomingWAMessages(messages = [], { emitRealtime = false, incrementUnread = false } = {}) {
  for (const msg of messages) {
    const chatId = msg?.key?.remoteJid;
    const text = extractTextFromWAMessage(msg);

    if (!chatId || !text) {
      continue;
    }

    const fromMe = Boolean(msg.key?.fromMe);
    const result = addMessage(
      chatId,
      {
        id: msg.key?.id,
        fromMe,
        text,
        timestamp: msg.messageTimestamp,
      },
      {
        pushName: msg.pushName,
        incrementUnread: incrementUnread && !fromMe,
      }
    );

    if (emitRealtime && result.added) {
      io.emit('message:new', {
        chatId,
        message: result.message,
        chat: result.chat,
      });
    }
  }
}

io.on('connection', (socket) => {
  socket.emit('status', {
    connected: sessionState.connected,
    loggedOut: sessionState.loggedOut,
  });

  if (!sessionState.connected && sessionState.qrDataUrl) {
    socket.emit('qr', sessionState.qrDataUrl);
  }

  emitChatsInit(socket);

  socket.on('chat:select', (payload) => {
    const chatId = typeof payload === 'string' ? payload : payload?.chatId;
    if (typeof chatId !== 'string' || !chatId.trim()) {
      return;
    }

    const updatedChat = markChatAsRead(chatId);
    socket.emit('chat:history', {
      chatId,
      messages: getChatMessages(chatId),
    });

    if (updatedChat) {
      emitChatsInit();
    }
  });

  socket.on('message:send', async (payload, ack) => {
    const chatId = typeof payload?.chatId === 'string' ? payload.chatId.trim() : '';
    const text = typeof payload?.text === 'string' ? payload.text.trim() : '';

    const respond = (response) => {
      socket.emit('message:sent', response);
      if (typeof ack === 'function') {
        ack(response);
      }
    };

    if (!chatId || !text) {
      respond({
        ok: false,
        chatId,
        error: 'Se requiere chatId y texto no vacío para enviar un mensaje.',
      });
      return;
    }

    if (!activeSocket || !sessionState.connected) {
      respond({
        ok: false,
        chatId,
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
      });

      const confirmation = {
        ok: true,
        chatId,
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
    } catch (error) {
      console.error('[WhatsApp] Error al enviar mensaje:', error.message);
      respond({
        ok: false,
        chatId,
        error: error.message || 'No se pudo enviar el mensaje.',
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
    console.log('[WhatsApp] Cierre de sesión solicitado desde el cliente...');

    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    const previousSocket = activeSocket;
    activeSocket = null;

    try {
      if (previousSocket) {
        try {
          await previousSocket.logout();
        } catch (error) {
          console.warn(
            '[WhatsApp] Aviso al invocar sock.logout():',
            error.message
          );
        }
        try {
          previousSocket.ws?.close();
        } catch {
          // Ignorar errores al cerrar WebSocket residual
        }
      }

      clearStore();
      await clearAuthState();

      sessionState.connected = false;
      sessionState.loggedOut = false;
      sessionState.qrDataUrl = null;

      emitChatsInit();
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
      scheduleReconnect();
    });
  });
});

function scheduleReconnect() {
  if (isShuttingDown || isLoggingOut || reconnectTimer) {
    return;
  }

  console.log(
    `[WhatsApp] Reintentando conexión en ${RECONNECT_DELAY_MS / 1000}s...`
  );
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    startWhatsApp().catch((error) => {
      console.error('[WhatsApp] Error al reconectar:', error.message);
      scheduleReconnect();
    });
  }, RECONNECT_DELAY_MS);
}

async function clearAuthState() {
  try {
    await rm(AUTH_DIR, { recursive: true, force: true });
    console.log('[WhatsApp] Carpeta de credenciales auth_info_baileys/ eliminada.');
  } catch (error) {
    console.error('[WhatsApp] No se pudo eliminar auth_info_baileys/:', error.message);
  }
}

async function startWhatsApp() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);

  let version;
  try {
    const latest = await fetchLatestBaileysVersion();
    version = latest.version;
  } catch (error) {
    console.warn(
      '[WhatsApp] No se pudo obtener la versión más reciente de WA Web; usando versión por defecto.',
      error.message
    );
  }

  const sock = createWASocket({
    ...(version ? { version } : {}),
    auth: state,
    logger: pino({ level: 'silent' }),
  });

  activeSocket = sock;

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('messaging-history.set', ({ chats = [], contacts = [], messages = [] }) => {
    if (sock !== activeSocket) {
      return;
    }

    upsertContacts(contacts);
    upsertChats(chats);
    handleIncomingWAMessages(messages, {
      emitRealtime: false,
      incrementUnread: false,
    });
    emitChatsInit();
  });

  sock.ev.on('chats.upsert', (chats = []) => {
    if (sock !== activeSocket) {
      return;
    }

    upsertChats(chats);
    emitChatsInit();
  });

  sock.ev.on('chats.update', (updates = []) => {
    if (sock !== activeSocket) {
      return;
    }

    upsertChats(updates);
    emitChatsInit();
  });

  sock.ev.on('contacts.upsert', (contacts = []) => {
    if (sock !== activeSocket) {
      return;
    }

    upsertContacts(contacts);
    emitChatsInit();
  });

  sock.ev.on('contacts.update', (contacts = []) => {
    if (sock !== activeSocket) {
      return;
    }

    upsertContacts(contacts);
    emitChatsInit();
  });

  sock.ev.on('messages.upsert', ({ messages = [], type }) => {
    if (sock !== activeSocket) {
      return;
    }

    handleIncomingWAMessages(messages, {
      emitRealtime: true,
      incrementUnread: type === 'notify',
    });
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
      sessionState.connected = true;
      sessionState.loggedOut = false;
      sessionState.qrDataUrl = null;
      console.log('[WhatsApp] Conexión abierta y autenticada correctamente.');
      io.emit('status', { connected: true });
      emitChatsInit();
    }

    if (connection === 'close') {
      sessionState.connected = false;
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const isLoggedOut = statusCode === DisconnectReason.loggedOut;

      if (isLoggedOut) {
        sessionState.loggedOut = true;
        sessionState.qrDataUrl = null;
        clearStore();
        console.warn(
          '[WhatsApp] Sesión cerrada (loggedOut). Se requiere una nueva vinculación.'
        );
        await clearAuthState();
        emitChatsInit();
        io.emit('status', {
          connected: false,
          loggedOut: true,
          message: 'Sesión cerrada. Se requiere nueva vinculación.',
        });
      } else {
        console.warn(
          `[WhatsApp] Conexión cerrada (código: ${statusCode ?? 'desconocido'}). Reconectando...`
        );
        io.emit('status', { connected: false });
        scheduleReconnect();
      }
    }
  });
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
  console.log(`[Servidor] Escuchando localmente en http://localhost:${PORT}`);
  startWhatsApp().catch((error) => {
    console.error('[WhatsApp] Error inicial al conectar:', error.message);
    scheduleReconnect();
  });
});
