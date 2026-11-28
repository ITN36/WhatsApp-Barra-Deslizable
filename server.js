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

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    connected: sessionState.connected,
    loggedOut: sessionState.loggedOut,
  });
});

io.on('connection', (socket) => {
  socket.emit('status', {
    connected: sessionState.connected,
    loggedOut: sessionState.loggedOut,
  });

  if (!sessionState.connected && sessionState.qrDataUrl) {
    socket.emit('qr', sessionState.qrDataUrl);
  }
});

function scheduleReconnect() {
  if (isShuttingDown || reconnectTimer) {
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

  sock.ev.on('connection.update', async (update) => {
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
    }

    if (connection === 'close') {
      sessionState.connected = false;
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const isLoggedOut = statusCode === DisconnectReason.loggedOut;

      if (isLoggedOut) {
        sessionState.loggedOut = true;
        sessionState.qrDataUrl = null;
        console.warn(
          '[WhatsApp] Sesión cerrada (loggedOut). Se requiere una nueva vinculación.'
        );
        await clearAuthState();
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
